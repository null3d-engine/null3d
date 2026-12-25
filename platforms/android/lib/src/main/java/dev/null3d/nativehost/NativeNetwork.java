package dev.null3d.nativehost;

import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import okhttp3.Call;
import okhttp3.CookieJar;
import okhttp3.Headers;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;
import okio.BufferedSink;

/**
 * Runs buffered HTTP and HTTPS requests on worker threads, away from the UI and JavaScript
 * threads. Methods, bodies, headers, redirects, cancellation and the body limits are handled here;
 * completions are called once per request with the response fields and bytes.
 */
public final class NativeNetwork {
    /** The largest buffered response body; larger responses fail instead of truncating. */
    public static final long MAX_BODY_BYTES = 64L * 1024L * 1024L;

    /** The largest request body accepted from the native host; larger bodies fail at the call. */
    public static final long MAX_REQUEST_BODY_BYTES = 64L * 1024L * 1024L;

    static final int MAX_REDIRECTS = 20;
    static final int WORKER_COUNT = 4;
    private static final int CONNECT_TIMEOUT_MS = 30_000;
    private static final int READ_TIMEOUT_MS = 60_000;
    private static final int WRITE_TIMEOUT_MS = 60_000;
    private static final int READ_BUFFER_BYTES = 16 * 1024;
    private static final String[] NO_HEADERS = new String[0];
    private static final byte[] NO_BODY = new byte[0];

    private static final String[] BODY_HEADER_NAMES = {
        "content-type",
        "content-language",
        "content-encoding",
        "content-location",
        "content-length",
    };

    /** Receives one completion for each request. */
    interface OutcomeSink {
        void complete(Outcome outcome);
    }

    /** The result of one request, as passed to the native host. */
    static final class Outcome {
        final long id;
        final boolean ok;
        final boolean cancelled;
        final boolean redirected;
        final int status;
        final String statusText;
        final String finalUrl;
        final String[] headers;
        final byte[] body;
        final String error;

        private Outcome(
                long id,
                boolean ok,
                boolean cancelled,
                boolean redirected,
                int status,
                String statusText,
                String finalUrl,
                String[] headers,
                byte[] body,
                String error) {
            this.id = id;
            this.ok = ok;
            this.cancelled = cancelled;
            this.redirected = redirected;
            this.status = status;
            this.statusText = statusText;
            this.finalUrl = finalUrl;
            this.headers = headers;
            this.body = body;
            this.error = error;
        }

        static Outcome success(
                long id,
                int status,
                String statusText,
                String finalUrl,
                boolean redirected,
                String[] headers,
                byte[] body) {
            return new Outcome(
                    id,
                    true,
                    false,
                    redirected,
                    status,
                    statusText == null ? "" : statusText,
                    finalUrl == null ? "" : finalUrl,
                    headers == null ? NO_HEADERS : headers,
                    body == null ? NO_BODY : body,
                    "");
        }

        static Outcome cancelled(long id) {
            return new Outcome(
                    id,
                    false,
                    true,
                    false,
                    0,
                    "",
                    "",
                    NO_HEADERS,
                    NO_BODY,
                    "request was cancelled");
        }

        static Outcome error(long id, String error) {
            return new Outcome(
                    id,
                    false,
                    false,
                    false,
                    0,
                    "",
                    "",
                    NO_HEADERS,
                    NO_BODY,
                    error == null || error.isEmpty() ? "network request failed" : error);
        }
    }

    // Holds a response body in memory up to a threshold and spills larger bodies to a temporary
    // file so the size check can run without a large heap allocation.
    private static final class BodyStore {
        private static final int MEMORY_BYTES = 4 * 1024 * 1024;
        private ByteArrayOutputStream memory = new ByteArrayOutputStream();
        private File file;
        private BufferedOutputStream output;
        private long size;

        void write(byte[] buffer, int offset, int length) throws IOException {
            if (file == null && size + length > MEMORY_BYTES) {
                file = File.createTempFile("null3d-network-", ".body");
                output = new BufferedOutputStream(new FileOutputStream(file));
                memory.writeTo(output);
                memory = null;
            }
            if (file == null) {
                memory.write(buffer, offset, length);
            } else {
                output.write(buffer, offset, length);
            }
            size += length;
        }

        byte[] toByteArray() throws IOException {
            if (size > Integer.MAX_VALUE) {
                throw new IOException("the response body is too large for a Java array");
            }
            if (file == null) return memory.toByteArray();
            closeOutput();
            final byte[] bytes = new byte[(int) size];
            int at = 0;
            try (FileInputStream input = new FileInputStream(file)) {
                while (at < bytes.length) {
                    final int read = input.read(bytes, at, bytes.length - at);
                    if (read < 0) break;
                    at += read;
                }
            }
            if (at != bytes.length) throw new IOException("the response body file is incomplete");
            return bytes;
        }

        void close() {
            try {
                closeOutput();
            } catch (IOException ignored) {
            }
            if (file != null) {
                if (!file.delete()) {
                    file.deleteOnExit();
                }
                file = null;
            }
        }

        private void closeOutput() throws IOException {
            if (output != null) {
                output.close();
                output = null;
            }
        }
    }

    private static final class Header {
        final String name;
        final String value;

        Header(String name, String value) {
            this.name = name;
            this.value = value;
        }
    }

    private static final class NetworkFailure extends Exception {
        private static final long serialVersionUID = 1L;

        NetworkFailure(String message) {
            super(message);
        }
    }

    private static final class RequestState {
        final long id;
        final String method;
        final String url;
        final String[] headers;
        final byte[] body;
        final boolean hasBody;
        final boolean bodyTooLarge;
        final boolean followRedirects;
        boolean started;
        boolean finished;
        boolean cancelled;
        Call call;
        Future<?> future;
        Thread worker;

        RequestState(
                long id,
                String method,
                String url,
                String[] headers,
                byte[] body,
                boolean hasBody,
                boolean bodyTooLarge,
                boolean followRedirects) {
            this.id = id;
            this.method = method;
            this.url = url;
            this.headers = headers;
            this.body = body;
            this.hasBody = hasBody;
            this.bodyTooLarge = bodyTooLarge;
            this.followRedirects = followRedirects;
        }
    }

    /** The method, URL, headers and body of one redirect hop. */
    private static final class Hop {
        HttpUrl url;
        String method;
        boolean hasBody;
        byte[] body;
        List<Header> headers;

        Hop(HttpUrl url, String method, boolean hasBody, byte[] body, List<Header> headers) {
            this.url = url;
            this.method = method;
            this.hasBody = hasBody;
            this.body = body;
            this.headers = headers;
        }
    }

    /** Sends raw request bytes with no content type so OkHttp never invents one. */
    private static final class ByteBody extends RequestBody {
        private final byte[] bytes;

        ByteBody(byte[] bytes) {
            this.bytes = bytes;
        }

        @Override
        public MediaType contentType() {
            return null;
        }

        @Override
        public long contentLength() {
            return bytes.length;
        }

        @Override
        public void writeTo(BufferedSink sink) throws IOException {
            sink.write(bytes);
        }
    }

    private final OutcomeSink sink;
    private final long maxBodyBytes;
    private final int maxRedirects;
    private final OkHttpClient client;
    private final Object lock = new Object();
    private final Object sinkGuard = new Object();
    private final Map<Long, RequestState> active = new HashMap<>();
    private final Map<Long, Boolean> pendingFollowRedirects = new HashMap<>();
    private final ExecutorService workers;
    private final ExecutorService cancellations;
    private boolean closed;
    private int sinkCalls;
    private boolean sinkClosed;

    /** Makes the network service that reports completions to the native host for this handle. */
    public NativeNetwork(long nativeHandle) {
        this(
                outcome ->
                        nativeComplete(
                                nativeHandle,
                                outcome.id,
                                outcome.ok,
                                outcome.cancelled,
                                outcome.redirected,
                                outcome.status,
                                outcome.statusText,
                                outcome.finalUrl,
                                outcome.headers,
                                outcome.body,
                                outcome.error),
                MAX_BODY_BYTES,
                MAX_REDIRECTS,
                CONNECT_TIMEOUT_MS,
                READ_TIMEOUT_MS,
                WRITE_TIMEOUT_MS);
    }

    NativeNetwork(OutcomeSink sink) {
        this(
                sink,
                MAX_BODY_BYTES,
                MAX_REDIRECTS,
                CONNECT_TIMEOUT_MS,
                READ_TIMEOUT_MS,
                WRITE_TIMEOUT_MS);
    }

    NativeNetwork(OutcomeSink sink, long maxBodyBytes, int maxRedirects) {
        this(
                sink,
                maxBodyBytes,
                maxRedirects,
                CONNECT_TIMEOUT_MS,
                READ_TIMEOUT_MS,
                WRITE_TIMEOUT_MS);
    }

    NativeNetwork(
            OutcomeSink sink,
            long maxBodyBytes,
            int maxRedirects,
            int connectTimeoutMs,
            int readTimeoutMs,
            int writeTimeoutMs) {
        if (sink == null) throw new IllegalArgumentException("the outcome sink is null");
        if (maxBodyBytes <= 0) throw new IllegalArgumentException("the body limit must be positive");
        if (maxRedirects < 0) throw new IllegalArgumentException("the redirect limit must not be negative");
        if (connectTimeoutMs <= 0 || readTimeoutMs <= 0 || writeTimeoutMs <= 0) {
            throw new IllegalArgumentException("the timeouts must be positive");
        }
        this.sink = sink;
        this.maxBodyBytes = maxBodyBytes;
        this.maxRedirects = maxRedirects;
        this.client = buildClient(connectTimeoutMs, readTimeoutMs, writeTimeoutMs);
        this.workers = Executors.newFixedThreadPool(WORKER_COUNT, daemonFactory("null3d-network-"));
        this.cancellations = Executors.newCachedThreadPool(daemonFactory("null3d-network-cancel-"));
    }

    private static OkHttpClient buildClient(
            int connectTimeoutMs, int readTimeoutMs, int writeTimeoutMs) {
        return new OkHttpClient.Builder()
                .followRedirects(false)
                .followSslRedirects(false)
                .retryOnConnectionFailure(false)
                .cookieJar(CookieJar.NO_COOKIES)
                .connectTimeout(connectTimeoutMs, TimeUnit.MILLISECONDS)
                .readTimeout(readTimeoutMs, TimeUnit.MILLISECONDS)
                .writeTimeout(writeTimeoutMs, TimeUnit.MILLISECONDS)
                .addNetworkInterceptor(
                        chain -> {
                            final Response response = chain.proceed(chain.request());
                            if (response.code() == 503
                                    && "0".equals(trimmed(response.header("Retry-After")))) {
                                return response.newBuilder().removeHeader("Retry-After").build();
                            }
                            return response;
                        })
                .build();
    }

    private static String trimmed(String value) {
        return value == null ? null : value.trim();
    }

    private static ThreadFactory daemonFactory(String prefix) {
        final AtomicInteger threadNumber = new AtomicInteger();
        return runnable -> {
            final Thread thread = new Thread(runnable, prefix + threadNumber.incrementAndGet());
            thread.setDaemon(true);
            return thread;
        };
    }

    /**
     * Sets whether the request with this id follows redirects. The mode is consumed by the next
     * fetch for the same id; a request without a stored mode follows redirects.
     */
    public void setFollowRedirects(long id, boolean follow) {
        synchronized (lock) {
            if (closed) return;
            pendingFollowRedirects.put(id, follow);
        }
    }

    /**
     * Starts one request. A null body means no body; a non-null body, including an empty array, is
     * sent as the request body. The method, URL and headers come from the native host; headers hold
     * alternating names and values.
     */
    public void fetch(long id, String method, String url, String[] headers, byte[] body) {
        final String[] copiedHeaders = headers == null ? NO_HEADERS : headers.clone();
        final boolean hasBody = body != null;
        final boolean bodyTooLarge = hasBody && body.length > MAX_REQUEST_BODY_BYTES;
        final byte[] copiedBody = hasBody && !bodyTooLarge ? body.clone() : null;
        final RequestState state;
        final boolean duplicate;
        synchronized (lock) {
            final Boolean pending = pendingFollowRedirects.remove(id);
            if (closed) return;
            if (active.containsKey(id)) {
                state = null;
                duplicate = true;
            } else {
                state =
                        new RequestState(
                                id,
                                method,
                                url,
                                copiedHeaders,
                                copiedBody,
                                hasBody,
                                bodyTooLarge,
                                pending == null || pending);
                active.put(id, state);
                duplicate = false;
            }
        }
        if (duplicate) {
            completeTransient(Outcome.error(id, "a network request with this id is already active"));
            return;
        }
        try {
            final Future<?> future = workers.submit(() -> run(state));
            synchronized (lock) {
                state.future = future;
                if (state.finished) future.cancel(false);
            }
        } catch (RejectedExecutionException failure) {
            synchronized (lock) {
                state.finished = true;
                if (active.get(id) == state) active.remove(id);
            }
            completeTransient(Outcome.error(id, "the network worker is not available"));
        }
    }

    /** Posts cancellation of one active request to the cancellation worker. */
    public void cancel(long id) {
        try {
            cancellations.execute(() -> cancelRequest(id));
        } catch (RejectedExecutionException ignored) {
        }
    }

    private void cancelRequest(long id) {
        final RequestState state;
        final Call call;
        final Future<?> future;
        final Thread worker;
        final boolean deliver;
        synchronized (lock) {
            state = active.get(id);
            if (state == null || state.finished || state.cancelled) return;
            state.cancelled = true;
            state.finished = true;
            active.remove(id);
            call = state.call;
            future = state.future;
            worker = state.worker;
            state.call = null;
            state.future = null;
            state.worker = null;
            deliver = !closed;
        }
        if (deliver) callSink(Outcome.cancelled(state.id));
        if (call != null) call.cancel();
        if (future != null) future.cancel(true);
        if (worker != null && worker != Thread.currentThread()) worker.interrupt();
    }

    /**
     * Ends every request, and no result reaches the host after this returns. A worker that still looks
     * for its server cannot be woken. It ends by itself, and the close of the game does not wait for it.
     */
    public void close() {
        final List<Call> calls = new ArrayList<>();
        final List<Future<?>> futures = new ArrayList<>();
        final List<Thread> threads = new ArrayList<>();
        synchronized (lock) {
            if (closed) return;
            closed = true;
            for (RequestState state : active.values()) {
                state.cancelled = true;
                state.finished = true;
                if (state.call != null) calls.add(state.call);
                if (state.future != null) futures.add(state.future);
                if (state.worker != null) threads.add(state.worker);
                state.call = null;
                state.future = null;
                state.worker = null;
            }
            active.clear();
            pendingFollowRedirects.clear();
        }
        closeSink();
        for (Call call : calls) call.cancel();
        for (Future<?> future : futures) future.cancel(true);
        for (Thread thread : threads) {
            if (thread != Thread.currentThread()) thread.interrupt();
        }
        workers.shutdownNow();
        cancellations.shutdownNow();
    }

    private void completeTransient(Outcome outcome) {
        synchronized (lock) {
            if (closed) return;
        }
        try {
            cancellations.execute(() -> callSink(outcome));
        } catch (RejectedExecutionException ignored) {
        }
    }

    private void deliver(RequestState state, Outcome outcome) {
        synchronized (lock) {
            if (state.finished) return;
            state.finished = true;
            if (active.get(state.id) == state) active.remove(state.id);
            if (closed) return;
        }
        callSink(outcome);
    }

    private void callSink(Outcome outcome) {
        synchronized (sinkGuard) {
            if (sinkClosed) return;
            sinkCalls++;
        }
        try {
            sink.complete(outcome);
        } finally {
            synchronized (sinkGuard) {
                sinkCalls--;
                if (sinkCalls == 0) sinkGuard.notifyAll();
            }
        }
    }

    private void closeSink() {
        synchronized (sinkGuard) {
            sinkClosed = true;
            boolean interrupted = false;
            while (sinkCalls > 0) {
                try {
                    sinkGuard.wait();
                } catch (InterruptedException failure) {
                    interrupted = true;
                }
            }
            if (interrupted) Thread.currentThread().interrupt();
        }
    }

    private boolean isFinished(RequestState state) {
        synchronized (lock) {
            return closed || state.finished || state.cancelled;
        }
    }

    private void run(RequestState state) {
        try {
            synchronized (lock) {
                if (closed || state.finished || state.cancelled) return;
                state.started = true;
                state.worker = Thread.currentThread();
            }
            final Outcome outcome = perform(state);
            if (outcome != null) deliver(state, outcome);
        } catch (NetworkFailure failure) {
            if (!isFinished(state)) deliver(state, Outcome.error(state.id, failure.getMessage()));
        } catch (Throwable failure) {
            if (!isFinished(state)) deliver(state, Outcome.error(state.id, describeError(failure)));
        }
    }

    private Outcome perform(RequestState state) throws Exception {
        final String method = normalizeMethod(state.method);
        if (("GET".equals(method) || "HEAD".equals(method)) && state.hasBody) {
            throw new NetworkFailure("network fetch cannot send a request body with GET or HEAD");
        }
        if (state.bodyTooLarge) {
            throw new NetworkFailure(
                    "request body exceeds the " + MAX_REQUEST_BODY_BYTES + "-byte limit");
        }
        final HttpUrl initial = parseInitialUrl(state.url);
        final List<Header> headers = parseHeaders(state.headers);
        final Hop hop =
                new Hop(
                        initial,
                        method,
                        state.hasBody,
                        state.hasBody ? state.body : null,
                        headers);
        int redirects = 0;
        boolean redirected = false;
        for (;;) {
            if (isFinished(state)) return null;
            final Request request;
            try {
                request = buildRequest(hop);
            } catch (IllegalArgumentException failure) {
                throw new NetworkFailure(
                        failure.getMessage() == null
                                ? "invalid network request"
                                : failure.getMessage());
            }
            final Call call = client.newCall(request);
            synchronized (lock) {
                if (closed || state.finished || state.cancelled) return null;
                state.call = call;
            }
            Response response = null;
            try {
                try {
                    response = call.execute();
                } catch (IOException failure) {
                    if (isFinished(state)) return null;
                    throw failure;
                } catch (RuntimeException failure) {
                    if (isFinished(state)) return null;
                    throw failure;
                }
                if (isFinished(state)) return null;
                final int status = response.code();
                final String statusText = response.message() == null ? "" : response.message();
                final String location =
                        isRedirectStatus(status) ? response.header("Location") : null;
                if (state.followRedirects
                        && isRedirectStatus(status)
                        && location != null) {
                    if (redirects >= maxRedirects) {
                        throw new NetworkFailure(
                                "too many redirects from "
                                        + state.url
                                        + " (limit "
                                        + maxRedirects
                                        + ")");
                    }
                    final HttpUrl next = resolveRedirect(hop.url, location);
                    applyRedirect(hop, status, next);
                    redirects++;
                    redirected = true;
                    continue;
                }
                final List<Header> responseHeaders = readResponseHeaders(response.headers());
                final byte[] body = readResponseBody(state, response, hop);
                if (isFinished(state)) return null;
                return Outcome.success(
                        state.id,
                        status,
                        statusText,
                        hop.url.toString(),
                        redirected,
                        encodeHeaders(responseHeaders),
                        body);
            } finally {
                if (response != null) response.close();
                synchronized (lock) {
                    if (state.call == call) state.call = null;
                }
            }
        }
    }

    private Request buildRequest(Hop hop) {
        final Request.Builder builder = new Request.Builder().url(hop.url);
        for (Header header : hop.headers) builder.addHeader(header.name, header.value);
        RequestBody body = null;
        if (hop.hasBody) {
            body = new ByteBody(hop.body == null ? NO_BODY : hop.body);
        } else if (requiresRequestBody(hop.method)) {
            body = new ByteBody(NO_BODY);
        }
        builder.method(hop.method, body);
        return builder.build();
    }

    private static boolean requiresRequestBody(String method) {
        return "POST".equals(method)
                || "PUT".equals(method)
                || "PATCH".equals(method)
                || "PROPPATCH".equals(method)
                || "REPORT".equals(method);
    }

    private byte[] readResponseBody(RequestState state, Response response, Hop hop)
            throws Exception {
        if ("HEAD".equals(hop.method)) return NO_BODY;
        final int status = response.code();
        if (status == 204 || status == 304) return NO_BODY;
        final ResponseBody responseBody = response.body();
        if (responseBody == null) return NO_BODY;
        final long declaredLength = responseBody.contentLength();
        if (declaredLength > maxBodyBytes) {
            throw new NetworkFailure(oversizeMessage(hop.url));
        }
        final BodyStore output = new BodyStore();
        try (InputStream input = responseBody.byteStream()) {
            final byte[] buffer = new byte[READ_BUFFER_BYTES];
            long total = 0;
            for (;;) {
                if (isFinished(state)) return null;
                final int read = input.read(buffer);
                if (read < 0) break;
                if (read == 0) continue;
                total += read;
                if (total > maxBodyBytes) {
                    throw new NetworkFailure(oversizeMessage(hop.url));
                }
                output.write(buffer, 0, read);
            }
            try {
                return output.toByteArray();
            } catch (OutOfMemoryError failure) {
                throw new NetworkFailure(
                        "response body from " + hop.url + " does not fit in the Java heap");
            }
        } finally {
            output.close();
        }
    }

    private static void applyRedirect(Hop hop, int status, HttpUrl next) {
        boolean dropBody = false;
        if (status == 301 || status == 302) {
            if ("POST".equals(hop.method)) {
                hop.method = "GET";
                dropBody = true;
            }
        } else if (status == 303) {
            if (!"GET".equals(hop.method) && !"HEAD".equals(hop.method)) {
                hop.method = "GET";
                dropBody = true;
            }
        }
        if (!sameOrigin(hop.url, next)) hop.headers = stripSensitiveHeaders(hop.headers);
        if (dropBody) {
            hop.hasBody = false;
            hop.body = null;
            hop.headers = dropBodyHeaders(hop.headers);
        }
        hop.url = next;
    }

    private static HttpUrl parseInitialUrl(String url) throws NetworkFailure {
        if (url == null || url.isEmpty()) throw new NetworkFailure("network URL is empty");
        final String scheme = absoluteScheme(url);
        if (scheme == null) throw new NetworkFailure("invalid network URL: " + url);
        if (!isHttpScheme(scheme)) {
            throw new NetworkFailure(
                    "network fetch supports only http and https URLs, not " + scheme);
        }
        final HttpUrl parsed;
        try {
            parsed = HttpUrl.parse(url);
        } catch (IllegalArgumentException failure) {
            throw new NetworkFailure("invalid network URL: " + url);
        }
        if (parsed == null || parsed.host().isEmpty()) {
            throw new NetworkFailure("invalid network URL: " + url);
        }
        return stripFragment(parsed);
    }

    private static HttpUrl resolveRedirect(HttpUrl base, String location) throws NetworkFailure {
        final HttpUrl resolved;
        try {
            resolved = base.resolve(location);
        } catch (IllegalArgumentException failure) {
            throw new NetworkFailure("invalid redirect URL from " + base + ": " + location);
        }
        if (resolved == null || resolved.host().isEmpty()) {
            final String scheme = absoluteScheme(location);
            if (scheme != null && !isHttpScheme(scheme)) {
                throw new NetworkFailure("redirect to unsupported URL scheme: " + scheme);
            }
            throw new NetworkFailure("invalid redirect URL from " + base + ": " + location);
        }
        if (!isHttpScheme(resolved.scheme())) {
            throw new NetworkFailure("redirect to unsupported URL scheme: " + resolved.scheme());
        }
        return stripFragment(resolved);
    }

    private static HttpUrl stripFragment(HttpUrl url) {
        return url.fragment() == null ? url : url.newBuilder().fragment(null).build();
    }

    private static String absoluteScheme(String url) {
        if (url == null || url.isEmpty()) return null;
        final char first = url.charAt(0);
        if (!((first >= 'a' && first <= 'z') || (first >= 'A' && first <= 'Z'))) return null;
        for (int index = 1; index < url.length(); index++) {
            final char c = url.charAt(index);
            if (c == ':') return url.substring(0, index).toLowerCase(Locale.ROOT);
            if (!((c >= 'a' && c <= 'z')
                    || (c >= 'A' && c <= 'Z')
                    || (c >= '0' && c <= '9')
                    || c == '+'
                    || c == '-'
                    || c == '.')) {
                return null;
            }
        }
        return null;
    }

    private static boolean isHttpScheme(String scheme) {
        return "http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme);
    }

    private static boolean isRedirectStatus(int status) {
        return status == 301
                || status == 302
                || status == 303
                || status == 307
                || status == 308;
    }

    static boolean sameOrigin(HttpUrl first, HttpUrl second) {
        return first.scheme().equalsIgnoreCase(second.scheme())
                && first.host().equalsIgnoreCase(second.host())
                && first.port() == second.port();
    }

    private static String normalizeMethod(String method) throws NetworkFailure {
        if (method == null || method.isEmpty()) {
            throw new NetworkFailure("network fetch method is empty");
        }
        if (!isToken(method)) {
            throw new NetworkFailure("invalid network fetch method: " + method);
        }
        final String upper = method.toUpperCase(Locale.ROOT);
        if ("TRACE".equals(upper) || "CONNECT".equals(upper) || "TRACK".equals(upper)) {
            throw new NetworkFailure("network fetch method " + method + " is forbidden");
        }
        if ("GET".equals(upper)
                || "HEAD".equals(upper)
                || "POST".equals(upper)
                || "PUT".equals(upper)
                || "DELETE".equals(upper)
                || "OPTIONS".equals(upper)) {
            return upper;
        }
        return method;
    }

    private static boolean isToken(String text) {
        if (text.isEmpty()) return false;
        for (int index = 0; index < text.length(); index++) {
            final char c = text.charAt(index);
            if ((c >= 'a' && c <= 'z')
                    || (c >= 'A' && c <= 'Z')
                    || (c >= '0' && c <= '9')) {
                continue;
            }
            switch (c) {
                case '!':
                case '#':
                case '$':
                case '%':
                case '&':
                case '\'':
                case '*':
                case '+':
                case '-':
                case '.':
                case '^':
                case '_':
                case '`':
                case '|':
                case '~':
                    continue;
                default:
                    return false;
            }
        }
        return true;
    }

    private static List<Header> parseHeaders(String[] flat) throws NetworkFailure {
        if (flat == null || flat.length == 0) return new ArrayList<>();
        if ((flat.length & 1) != 0) {
            throw new NetworkFailure("network request headers are not name and value pairs");
        }
        final List<Header> headers = new ArrayList<>(flat.length / 2);
        for (int index = 0; index < flat.length; index += 2) {
            final String name = flat[index];
            final String value = flat[index + 1];
            if (name == null || name.isEmpty() || value == null) {
                throw new NetworkFailure("network request header names and values must be strings");
            }
            if (hasHeaderBreak(name) || hasHeaderBreak(value)) {
                throw new NetworkFailure("network request headers cannot contain control characters");
            }
            if (isForbiddenHeader(name)) continue;
            if (!isToken(name)) {
                throw new NetworkFailure("invalid network request header name: " + name);
            }
            headers.add(new Header(name, value));
        }
        return headers;
    }

    private static boolean isForbiddenHeader(String name) {
        final String lower = name.toLowerCase(Locale.ROOT);
        if (lower.startsWith("proxy-") || lower.startsWith("sec-")) return true;
        switch (lower) {
            case "accept-charset":
            case "access-control-request-headers":
            case "access-control-request-method":
            case "connection":
            case "content-length":
            case "cookie":
            case "cookie2":
            case "date":
            case "dnt":
            case "expect":
            case "host":
            case "keep-alive":
            case "referer":
            case "te":
            case "trailer":
            case "transfer-encoding":
            case "upgrade":
            case "via":
                return true;
            default:
                return false;
        }
    }

    private static boolean hasHeaderBreak(String text) {
        for (int index = 0; index < text.length(); index++) {
            final char c = text.charAt(index);
            if (c == '\r' || c == '\n' || c == '\0') return true;
        }
        return false;
    }

    private static List<Header> stripSensitiveHeaders(List<Header> headers) {
        final List<Header> kept = new ArrayList<>(headers.size());
        for (Header header : headers) {
            final String lower = header.name.toLowerCase(Locale.ROOT);
            if ("authorization".equals(lower) || "cookie".equals(lower)) continue;
            kept.add(header);
        }
        return kept;
    }

    private static List<Header> dropBodyHeaders(List<Header> headers) {
        final List<Header> kept = new ArrayList<>(headers.size());
        for (Header header : headers) {
            final String lower = header.name.toLowerCase(Locale.ROOT);
            boolean drop = false;
            for (String name : BODY_HEADER_NAMES) {
                if (name.equals(lower)) {
                    drop = true;
                    break;
                }
            }
            if (!drop) kept.add(header);
        }
        return kept;
    }

    private static List<Header> readResponseHeaders(Headers headers) {
        final List<Header> result = new ArrayList<>(headers.size());
        for (int index = 0; index < headers.size(); index++) {
            result.add(new Header(headers.name(index), headers.value(index)));
        }
        return result;
    }

    private static String[] encodeHeaders(List<Header> headers) {
        final String[] flat = new String[headers.size() * 2];
        for (int index = 0; index < headers.size(); index++) {
            flat[index * 2] = headers.get(index).name;
            flat[index * 2 + 1] = headers.get(index).value;
        }
        return flat;
    }

    private String oversizeMessage(HttpUrl uri) {
        return "response body from "
                + uri
                + " exceeds the "
                + maxBodyBytes
                + "-byte limit";
    }

    private static String describeError(Throwable failure) {
        if (failure == null) return "network request failed";
        final String message = failure.getMessage();
        final String type = failure.getClass().getSimpleName();
        if (message == null || message.isEmpty()) {
            return type.isEmpty() ? "network request failed" : type;
        }
        return type.isEmpty() ? message : type + ": " + message;
    }

    private static native void nativeComplete(
            long handle,
            long id,
            boolean ok,
            boolean cancelled,
            boolean redirected,
            int status,
            String statusText,
            String finalUrl,
            String[] headers,
            byte[] body,
            String error);
}
