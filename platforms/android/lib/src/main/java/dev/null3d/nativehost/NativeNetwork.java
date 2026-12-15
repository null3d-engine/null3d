package dev.null3d.nativehost;

import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URL;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Runs buffered HTTP and HTTPS GET and HEAD requests on worker threads, away from the UI and
 * JavaScript threads. Redirects, cancellation and the body limit are handled here; completions are
 * called once per request with the response fields and bytes.
 */
public final class NativeNetwork {
    /** The largest buffered response body; larger responses fail instead of truncating. */
    public static final long MAX_BODY_BYTES = 64L * 1024L * 1024L;

    static final int MAX_REDIRECTS = 5;
    static final int WORKER_COUNT = 4;
    private static final int CONNECT_TIMEOUT_MS = 30_000;
    private static final int READ_TIMEOUT_MS = 60_000;
    private static final int READ_BUFFER_BYTES = 16 * 1024;
    private static final String[] NO_HEADERS = new String[0];
    private static final byte[] NO_BODY = new byte[0];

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
        boolean started;
        boolean finished;
        boolean cancelled;
        HttpURLConnection connection;
        InputStream stream;
        Future<?> future;
        Thread worker;

        RequestState(long id, String method, String url, String[] headers) {
            this.id = id;
            this.method = method;
            this.url = url;
            this.headers = headers;
        }
    }

    private final OutcomeSink sink;
    private final long maxBodyBytes;
    private final int maxRedirects;
    private final Object lock = new Object();
    private final Object sinkGuard = new Object();
    private final Map<Long, RequestState> active = new HashMap<>();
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
                MAX_REDIRECTS);
    }

    NativeNetwork(OutcomeSink sink) {
        this(sink, MAX_BODY_BYTES, MAX_REDIRECTS);
    }

    NativeNetwork(OutcomeSink sink, long maxBodyBytes, int maxRedirects) {
        if (sink == null) throw new IllegalArgumentException("the outcome sink is null");
        if (maxBodyBytes <= 0) throw new IllegalArgumentException("the body limit must be positive");
        if (maxRedirects < 0) throw new IllegalArgumentException("the redirect limit must not be negative");
        this.sink = sink;
        this.maxBodyBytes = maxBodyBytes;
        this.maxRedirects = maxRedirects;
        this.workers = Executors.newFixedThreadPool(WORKER_COUNT, daemonFactory("null3d-network-"));
        this.cancellations = Executors.newCachedThreadPool(daemonFactory("null3d-network-cancel-"));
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
     * Starts one request. The method, URL and headers come from the native host; headers hold
     * alternating names and values.
     */
    public void fetch(long id, String method, String url, String[] headers) {
        final String[] copiedHeaders = headers == null ? NO_HEADERS : headers.clone();
        final RequestState state;
        final boolean duplicate;
        synchronized (lock) {
            if (closed) return;
            if (active.containsKey(id)) {
                state = null;
                duplicate = true;
            } else {
                state = new RequestState(id, method, url, copiedHeaders);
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
        final HttpURLConnection connection;
        final Future<?> future;
        final Thread worker;
        final boolean deliver;
        synchronized (lock) {
            state = active.get(id);
            if (state == null || state.finished || state.cancelled) return;
            state.cancelled = true;
            state.finished = true;
            active.remove(id);
            connection = state.connection;
            future = state.future;
            worker = state.worker;
            state.connection = null;
            state.future = null;
            state.worker = null;
            deliver = !closed;
        }
        if (deliver) callSink(Outcome.cancelled(state.id));
        if (connection != null) connection.disconnect();
        if (future != null) future.cancel(true);
        if (worker != null && worker != Thread.currentThread()) worker.interrupt();
    }

    /**
     * Stops the worker threads and suppresses any result that has not yet been delivered. It waits
     * briefly for the workers to stop, so call it off the UI thread when requests may be active.
     */
    public void close() {
        final List<HttpURLConnection> connections = new ArrayList<>();
        final List<Future<?>> futures = new ArrayList<>();
        final List<Thread> threads = new ArrayList<>();
        synchronized (lock) {
            if (closed) return;
            closed = true;
            for (RequestState state : active.values()) {
                state.cancelled = true;
                state.finished = true;
                if (state.connection != null) connections.add(state.connection);
                if (state.future != null) futures.add(state.future);
                if (state.worker != null) threads.add(state.worker);
                state.connection = null;
                state.stream = null;
                state.future = null;
                state.worker = null;
            }
            active.clear();
        }
        closeSink();
        for (HttpURLConnection connection : connections) connection.disconnect();
        for (Future<?> future : futures) future.cancel(true);
        for (Thread thread : threads) {
            if (thread != Thread.currentThread()) thread.interrupt();
        }
        workers.shutdownNow();
        cancellations.shutdownNow();
        awaitExecutor(workers, cancellations);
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

    private static void awaitExecutor(ExecutorService... executors) {
        final long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        boolean interrupted = false;
        for (ExecutorService executor : executors) {
            final long remaining = deadline - System.nanoTime();
            if (remaining <= 0) break;
            try {
                if (executor.awaitTermination(remaining, TimeUnit.NANOSECONDS)) continue;
            } catch (InterruptedException failure) {
                interrupted = true;
            }
        }
        if (interrupted) Thread.currentThread().interrupt();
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
        final String method =
                state.method == null ? "" : state.method.trim().toUpperCase(Locale.ROOT);
        if (!"GET".equals(method) && !"HEAD".equals(method)) {
            throw new NetworkFailure("network fetch supports only GET and HEAD");
        }
        URI current = parseInitialUri(state.url);
        List<Header> headers = parseHeaders(state.headers);
        final Set<String> visited = new HashSet<>();
        visited.add(normalizeKey(current));
        int redirects = 0;
        boolean redirected = false;
        for (;;) {
            if (isFinished(state)) return null;
            final URI uri = current;
            HttpURLConnection connection = null;
            InputStream stream = null;
            try {
                try {
                    final URL url = uri.toURL();
                    connection = (HttpURLConnection) url.openConnection();
                } catch (IllegalArgumentException failure) {
                    throw new NetworkFailure("invalid network URL: " + state.url);
                } catch (ClassCastException failure) {
                    throw new NetworkFailure("invalid network URL: " + state.url);
                }
                connection.setInstanceFollowRedirects(false);
                connection.setUseCaches(false);
                connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
                connection.setReadTimeout(READ_TIMEOUT_MS);
                connection.setDoInput(true);
                connection.setDoOutput(false);
                connection.setRequestMethod(method);
                for (Header header : headers) {
                    connection.addRequestProperty(header.name, header.value);
                }
                synchronized (lock) {
                    if (state.finished || state.cancelled) return null;
                    state.connection = connection;
                }
                final int status = connection.getResponseCode();
                if (isFinished(state)) return null;
                if (isRedirectStatus(status)) {
                    if (redirects >= maxRedirects) {
                        throw new NetworkFailure(
                                "too many redirects from "
                                        + state.url
                                        + " (limit "
                                        + maxRedirects
                                        + ")");
                    }
                    final String location = connection.getHeaderField("Location");
                    if (location == null || location.isEmpty()) {
                        throw new NetworkFailure(
                                "redirect response from " + uri + " has no location header");
                    }
                    final URI next = resolveRedirect(uri, location);
                    final String nextKey = normalizeKey(next);
                    if (!visited.add(nextKey)) {
                        throw new NetworkFailure("redirect loop at " + next);
                    }
                    if (!sameOrigin(uri, next)) headers = stripSensitiveHeaders(headers);
                    redirects++;
                    redirected = true;
                    current = next;
                    continue;
                }
                final String responseMessage = connection.getResponseMessage();
                final String statusText = responseMessage == null ? "" : responseMessage;
                final List<Header> responseHeaders = readResponseHeaders(connection);
                final long declaredLength = connection.getContentLengthLong();
                if ("GET".equals(method) && declaredLength > maxBodyBytes) {
                    throw new NetworkFailure(oversizeMessage(uri));
                }
                byte[] body = NO_BODY;
                if ("GET".equals(method)) {
                    final InputStream input =
                            status >= 400 ? connection.getErrorStream() : connection.getInputStream();
                    if (input != null) {
                        stream = input;
                        synchronized (lock) {
                            if (state.finished || state.cancelled) return null;
                            state.stream = stream;
                        }
                        final BodyStore output = new BodyStore();
                        final byte[] buffer = new byte[READ_BUFFER_BYTES];
                        long total = 0;
                        try {
                            for (;;) {
                                if (isFinished(state)) return null;
                                final int read = stream.read(buffer);
                                if (read < 0) break;
                                if (read == 0) continue;
                                total += read;
                                if (total > maxBodyBytes) {
                                    throw new NetworkFailure(oversizeMessage(uri));
                                }
                                output.write(buffer, 0, read);
                            }
                            try {
                                body = output.toByteArray();
                            } catch (OutOfMemoryError failure) {
                                throw new NetworkFailure(
                                        "response body from " + uri + " does not fit in the Java heap");
                            }
                        } finally {
                            output.close();
                        }
                    }
                }
                if (isFinished(state)) return null;
                return Outcome.success(
                        state.id,
                        status,
                        statusText,
                        uri.toString(),
                        redirected,
                        encodeHeaders(responseHeaders),
                        body);
            } finally {
                closeQuietly(stream);
                if (connection != null) connection.disconnect();
                synchronized (lock) {
                    if (state.connection == connection) state.connection = null;
                    if (state.stream == stream) state.stream = null;
                }
            }
        }
    }

    private static URI parseInitialUri(String url) throws NetworkFailure {
        if (url == null || url.isEmpty()) throw new NetworkFailure("network URL is empty");
        final URI uri;
        try {
            uri = new URI(url);
        } catch (URISyntaxException failure) {
            throw new NetworkFailure("invalid network URL: " + url);
        }
        if (uri.getScheme() == null || uri.getHost() == null || uri.getHost().isEmpty()) {
            throw new NetworkFailure("invalid network URL: " + url);
        }
        final String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
        if (!"http".equals(scheme) && !"https".equals(scheme)) {
            throw new NetworkFailure(
                    "network fetch supports only http and https URLs, not " + uri.getScheme());
        }
        return uri.normalize();
    }

    private static URI resolveRedirect(URI base, String location) throws NetworkFailure {
        final URI resolved;
        try {
            resolved = base.resolve(location).normalize();
        } catch (IllegalArgumentException failure) {
            throw new NetworkFailure("invalid redirect URL from " + base + ": " + location);
        }
        if (resolved.getScheme() == null
                || resolved.getHost() == null
                || resolved.getHost().isEmpty()) {
            throw new NetworkFailure("invalid redirect URL from " + base + ": " + location);
        }
        final String scheme = resolved.getScheme().toLowerCase(Locale.ROOT);
        if (!"http".equals(scheme) && !"https".equals(scheme)) {
            throw new NetworkFailure("redirect to unsupported URL scheme: " + resolved.getScheme());
        }
        return resolved;
    }

    private static boolean isRedirectStatus(int status) {
        return status == 301
                || status == 302
                || status == 303
                || status == 307
                || status == 308;
    }

    private static boolean sameOrigin(URI first, URI second) {
        return first.getScheme() != null
                && second.getScheme() != null
                && first.getScheme().equalsIgnoreCase(second.getScheme())
                && first.getHost() != null
                && second.getHost() != null
                && first.getHost().equalsIgnoreCase(second.getHost())
                && effectivePort(first) == effectivePort(second);
    }

    private static int effectivePort(URI uri) {
        if (uri.getPort() != -1) return uri.getPort();
        final String scheme = uri.getScheme();
        if ("https".equalsIgnoreCase(scheme)) return 443;
        if ("http".equalsIgnoreCase(scheme)) return 80;
        return -1;
    }

    private static String normalizeKey(URI uri) {
        final String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        final String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        final String path = uri.getRawPath() == null || uri.getRawPath().isEmpty()
                ? "/"
                : uri.getRawPath();
        final String query = uri.getRawQuery();
        return scheme
                + "://"
                + host
                + ":"
                + effectivePort(uri)
                + path
                + (query == null ? "" : "?" + query);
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
            headers.add(new Header(name, value));
        }
        return headers;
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

    private static List<Header> readResponseHeaders(HttpURLConnection connection) {
        final List<Header> headers = new ArrayList<>();
        final Map<String, List<String>> fields = connection.getHeaderFields();
        if (fields == null) return headers;
        for (Map.Entry<String, List<String>> entry : fields.entrySet()) {
            final String name = entry.getKey();
            if (name == null) continue;
            final List<String> values = entry.getValue();
            if (values == null) continue;
            for (String value : values) {
                if (value == null) continue;
                headers.add(new Header(name, value));
            }
        }
        return headers;
    }

    private static String[] encodeHeaders(List<Header> headers) {
        final String[] flat = new String[headers.size() * 2];
        for (int index = 0; index < headers.size(); index++) {
            flat[index * 2] = headers.get(index).name;
            flat[index * 2 + 1] = headers.get(index).value;
        }
        return flat;
    }

    private String oversizeMessage(URI uri) {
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

    private static void closeQuietly(InputStream stream) {
        if (stream == null) return;
        try {
            stream.close();
        } catch (IOException ignored) {
        }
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
