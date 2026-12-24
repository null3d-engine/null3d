package dev.null3d.nativehost;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.zip.GZIPOutputStream;
import okhttp3.HttpUrl;
import org.junit.Test;

/** Tests the Android HTTP worker against local loopback servers. */
public final class NativeNetworkTest {
    private interface Handler {
        void handle(TestRequest request, Connection connection) throws Exception;
    }

    private static final class TestRequest {
        final String method;
        final String target;
        final String path;
        final String rawHead;
        final Map<String, String> headers = new HashMap<>();
        final List<String[]> headerList = new ArrayList<>();
        final byte[] body;

        TestRequest(
                String method,
                String target,
                String rawHead,
                Map<String, String> headers,
                List<String[]> headerList,
                byte[] body) {
            this.method = method;
            this.target = target;
            final int query = target.indexOf('?');
            this.path = query < 0 ? target : target.substring(0, query);
            this.rawHead = rawHead;
            this.headers.putAll(headers);
            this.headerList.addAll(headerList);
            this.body = body;
        }

        String header(String name) {
            return headers.get(name.toLowerCase(Locale.ROOT));
        }

        List<String> headerValues(String name) {
            final String lower = name.toLowerCase(Locale.ROOT);
            final List<String> values = new ArrayList<>();
            for (String[] header : headerList) {
                if (header[0].toLowerCase(Locale.ROOT).equals(lower)) values.add(header[1]);
            }
            return values;
        }

        String bodyText() {
            return new String(body, StandardCharsets.UTF_8);
        }
    }

    private static final class Connection {
        final Socket socket;
        boolean keepAlive;

        Connection(Socket socket) {
            this.socket = socket;
        }
    }

    private static final class TestHttpServer implements AutoCloseable {
        private final ServerSocket server;
        private final Thread thread;
        private final Set<Socket> sockets = Collections.synchronizedSet(new HashSet<>());
        private final AtomicInteger accepted = new AtomicInteger();
        private final AtomicInteger requests = new AtomicInteger();
        private volatile boolean closed;

        TestHttpServer(Handler handler) throws IOException {
            server = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
            thread =
                    new Thread(
                            () -> {
                                while (!closed) {
                                    try {
                                        final Socket socket = server.accept();
                                        accepted.incrementAndGet();
                                        sockets.add(socket);
                                        final Thread client =
                                                new Thread(
                                                        () -> {
                                                            try (Socket owned = socket) {
                                                                final Connection connection =
                                                                        new Connection(owned);
                                                                for (;;) {
                                                                    final TestRequest request =
                                                                            readRequest(
                                                                                    owned
                                                                                            .getInputStream());
                                                                    if (request == null) break;
                                                                    requests.incrementAndGet();
                                                                    connection.keepAlive = false;
                                                                    handler.handle(
                                                                            request, connection);
                                                                    if (!connection.keepAlive)
                                                                        break;
                                                                }
                                                            } catch (Exception ignored) {
                                                            } finally {
                                                                sockets.remove(socket);
                                                            }
                                                        });
                                        client.setDaemon(true);
                                        client.start();
                                    } catch (IOException ignored) {
                                        if (closed) break;
                                    }
                                }
                            });
            thread.setDaemon(true);
            thread.start();
        }

        String url(String path) {
            return "http://127.0.0.1:" + server.getLocalPort() + path;
        }

        int port() {
            return server.getLocalPort();
        }

        int acceptedCount() {
            return accepted.get();
        }

        int requestCount() {
            return requests.get();
        }

        Set<Socket> openSockets() {
            return sockets;
        }

        @Override
        public void close() throws IOException {
            closed = true;
            server.close();
            synchronized (sockets) {
                for (Socket socket : sockets) {
                    try {
                        socket.close();
                    } catch (IOException ignored) {
                    }
                }
                sockets.clear();
            }
        }
    }

    private static final class OutcomeQueue implements NativeNetwork.OutcomeSink {
        private final BlockingQueue<NativeNetwork.Outcome> outcomes = new LinkedBlockingQueue<>();
        private final Map<Long, String> threads = new ConcurrentHashMap<>();

        @Override
        public void complete(NativeNetwork.Outcome outcome) {
            threads.put(outcome.id, Thread.currentThread().getName());
            outcomes.add(outcome);
        }

        NativeNetwork.Outcome next() throws InterruptedException {
            final NativeNetwork.Outcome outcome = outcomes.poll(5, TimeUnit.SECONDS);
            assertNotNull("the network worker did not complete the request", outcome);
            return outcome;
        }

        NativeNetwork.Outcome poll(long millis) throws InterruptedException {
            return outcomes.poll(millis, TimeUnit.MILLISECONDS);
        }

        NativeNetwork.Outcome awaitId(long id) throws InterruptedException {
            final long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
            for (;;) {
                final long left = deadline - System.nanoTime();
                if (left <= 0) break;
                final NativeNetwork.Outcome outcome = outcomes.poll(left, TimeUnit.NANOSECONDS);
                if (outcome == null) break;
                if (outcome.id == id) return outcome;
            }
            fail("the network worker did not complete request " + id);
            return null;
        }

        String threadFor(long id) {
            return threads.get(id);
        }
    }

    private static String readHead(InputStream input) throws IOException {
        final ByteArrayOutputStream out = new ByteArrayOutputStream();
        int first = -1;
        int second = -1;
        int third = -1;
        int fourth = -1;
        while (true) {
            final int value = input.read();
            if (value < 0) {
                if (out.size() == 0) return null;
                throw new EOFException("the connection closed inside a request head");
            }
            out.write(value);
            first = second;
            second = third;
            third = fourth;
            fourth = value;
            if (first == '\r' && second == '\n' && third == '\r' && fourth == '\n') break;
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    private static TestRequest parseRequest(String head, InputStream input) throws IOException {
        final String[] lines = head.split("\r\n");
        final String[] requestLine = lines[0].split(" ", 3);
        final String method = requestLine.length > 0 ? requestLine[0] : "";
        final String target = requestLine.length > 1 ? requestLine[1] : "";
        final Map<String, String> headers = new HashMap<>();
        final List<String[]> headerList = new ArrayList<>();
        for (int index = 1; index < lines.length; index++) {
            final int colon = lines[index].indexOf(':');
            if (colon <= 0) continue;
            final String name = lines[index].substring(0, colon).trim();
            final String value = lines[index].substring(colon + 1).trim();
            headers.put(name.toLowerCase(Locale.ROOT), value);
            headerList.add(new String[] {name, value});
        }
        byte[] body = new byte[0];
        final String contentLength = headers.get("content-length");
        if (contentLength != null) {
            final long length;
            try {
                length = Long.parseLong(contentLength.trim());
            } catch (NumberFormatException failure) {
                throw new IOException("invalid content length " + contentLength);
            }
            if (length > 0) {
                if (length > Integer.MAX_VALUE) throw new IOException("test request body too large");
                body = new byte[(int) length];
                int at = 0;
                while (at < body.length) {
                    final int read = input.read(body, at, body.length - at);
                    if (read < 0) throw new EOFException("the connection closed inside a request body");
                    at += read;
                }
            }
        }
        return new TestRequest(method, target, head, headers, headerList, body);
    }

    private static TestRequest readRequest(InputStream input) throws IOException {
        final String head = readHead(input);
        if (head == null) return null;
        return parseRequest(head, input);
    }

    private static void respond(
            Connection connection, String statusLine, String headers, byte[] body)
            throws IOException {
        writeResponse(connection, statusLine, headers, body, false);
    }

    private static void respond(
            Connection connection, String statusLine, String headers, String body)
            throws IOException {
        respond(connection, statusLine, headers, body.getBytes(StandardCharsets.UTF_8));
    }

    private static void respondKeepAlive(
            Connection connection, String statusLine, String headers, byte[] body)
            throws IOException {
        writeResponse(connection, statusLine, headers, body, true);
    }

    private static void respondKeepAlive(
            Connection connection, String statusLine, String headers, String body)
            throws IOException {
        respondKeepAlive(connection, statusLine, headers, body.getBytes(StandardCharsets.UTF_8));
    }

    private static void writeResponse(
            Connection connection, String statusLine, String headers, byte[] body, boolean keepAlive)
            throws IOException {
        final OutputStream out = connection.socket.getOutputStream();
        final StringBuilder head = new StringBuilder();
        head.append("HTTP/1.1 ").append(statusLine).append("\r\n");
        if (headers != null) head.append(headers);
        final String lowerHeaders =
                headers == null ? "" : headers.toLowerCase(Locale.ROOT);
        if (!lowerHeaders.contains("content-length:")) {
            head.append("Content-Length: ").append(body.length).append("\r\n");
        }
        if (!lowerHeaders.contains("connection:")) {
            head.append("Connection: ").append(keepAlive ? "keep-alive" : "close").append("\r\n");
        }
        head.append("\r\n");
        connection.keepAlive = keepAlive;
        out.write(head.toString().getBytes(StandardCharsets.UTF_8));
        out.write(body);
        out.flush();
    }

    private static Map<String, List<String>> responseHeaders(NativeNetwork.Outcome outcome) {
        final Map<String, List<String>> headers = new HashMap<>();
        for (int index = 0; index + 1 < outcome.headers.length; index += 2) {
            final String name = outcome.headers[index].toLowerCase(Locale.ROOT);
            List<String> values = headers.get(name);
            if (values == null) {
                values = new ArrayList<>();
                headers.put(name, values);
            }
            values.add(outcome.headers[index + 1]);
        }
        return headers;
    }

    private static String headerValue(NativeNetwork.Outcome outcome, String name) {
        final List<String> values = responseHeaders(outcome).get(name.toLowerCase(Locale.ROOT));
        return values == null || values.isEmpty() ? null : values.get(0);
    }

    private static String queryParam(String target, String name) {
        final int query = target.indexOf('?');
        if (query < 0) return "";
        for (String part : target.substring(query + 1).split("&")) {
            final int equals = part.indexOf('=');
            final String key = equals < 0 ? part : part.substring(0, equals);
            if (key.equals(name)) return equals < 0 ? "" : part.substring(equals + 1);
        }
        return "";
    }

    private static String reason(int code) {
        switch (code) {
            case 301:
                return "Moved Permanently";
            case 302:
                return "Found";
            case 303:
                return "See Other";
            case 307:
                return "Temporary Redirect";
            case 308:
                return "Permanent Redirect";
            default:
                return "Status";
        }
    }

    private static byte[] gzip(byte[] input) throws IOException {
        final ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (GZIPOutputStream zip = new GZIPOutputStream(out)) {
            zip.write(input);
        }
        return out.toByteArray();
    }

    @Test
    public void fetchesGetHeadRangeAndErrorStatuses() throws Exception {
        final List<TestRequest> seen = new CopyOnWriteArrayList<>();
        try (TestHttpServer server =
                new TestHttpServer(
                        (request, connection) -> {
                            seen.add(request);
                            if (request.path.equals("/data")) {
                                if (request.method.equals("HEAD")) {
                                    respond(
                                            connection,
                                            "200 OK",
                                            "Content-Type: text/plain\r\nContent-Length: 5\r\n",
                                            new byte[0]);
                                } else {
                                    respond(
                                            connection,
                                            "200 OK",
                                            "Content-Type: text/plain\r\nX-Test: yes\r\n",
                                            "hello");
                                }
                            } else if (request.path.equals("/range")) {
                                final byte[] body = "el".getBytes(StandardCharsets.UTF_8);
                                respond(
                                        connection,
                                        "206 Partial Content",
                                        "Content-Range: bytes 1-2/5\r\n"
                                                + "Accept-Ranges: bytes\r\n"
                                                + "Content-Length: 2\r\n",
                                        body);
                            } else if (request.path.equals("/missing")) {
                                respond(
                                        connection,
                                        "404 Not Found",
                                        "Content-Type: text/plain\r\n",
                                        "gone");
                            } else if (request.path.equals("/range416")) {
                                respond(
                                        connection,
                                        "416 Range Not Satisfiable",
                                        "Content-Range: bytes */5\r\n",
                                        new byte[0]);
                            } else if (request.path.equals("/multi")) {
                                respond(
                                        connection,
                                        "200 OK",
                                        "X-Multi: one\r\nX-Multi: two\r\n"
                                                + "Set-Cookie: a=1\r\nSet-Cookie: b=2\r\n"
                                                + "Access-Control-Allow-Origin: https://game.example\r\n"
                                                + "Access-Control-Expose-Headers: X-Multi\r\n",
                                        "multi");
                            } else {
                                respond(connection, "500 Internal Server Error", "", "");
                            }
                        })) {
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                network.fetch(
                        1,
                        "GET",
                        server.url("/data"),
                        new String[] {"x-probe", "yes"},
                        null);
                final NativeNetwork.Outcome get = sink.next();
                assertTrue(get.error, get.ok);
                assertEquals(200, get.status);
                assertEquals("OK", get.statusText);
                assertEquals(server.url("/data"), get.finalUrl);
                assertFalse(get.redirected);
                assertEquals("yes", seen.get(0).header("x-probe"));
                assertEquals("hello", new String(get.body, StandardCharsets.UTF_8));
                assertEquals("text/plain", headerValue(get, "content-type"));
                assertEquals("yes", headerValue(get, "x-test"));

                network.fetch(2, "HEAD", server.url("/data"), null, null);
                final NativeNetwork.Outcome head = sink.next();
                assertTrue(head.error, head.ok);
                assertEquals(200, head.status);
                assertEquals(0, head.body.length);
                assertEquals("5", headerValue(head, "content-length"));

                network.fetch(
                        3,
                        "GET",
                        server.url("/range"),
                        new String[] {"range", "bytes=1-2"},
                        null);
                final NativeNetwork.Outcome range = sink.next();
                assertTrue(range.error, range.ok);
                assertEquals(206, range.status);
                assertEquals("el", new String(range.body, StandardCharsets.UTF_8));
                assertEquals("bytes 1-2/5", headerValue(range, "content-range"));

                network.fetch(4, "GET", server.url("/missing"), null, null);
                final NativeNetwork.Outcome missing = sink.next();
                assertTrue(missing.error, missing.ok);
                assertEquals(404, missing.status);
                assertEquals("gone", new String(missing.body, StandardCharsets.UTF_8));

                network.fetch(5, "GET", server.url("/range416"), null, null);
                final NativeNetwork.Outcome range416 = sink.next();
                assertTrue(range416.error, range416.ok);
                assertEquals(416, range416.status);
                assertEquals("bytes */5", headerValue(range416, "content-range"));

                network.fetch(6, "GET", server.url("/multi"), null, null);
                final NativeNetwork.Outcome multi = sink.next();
                assertTrue(multi.error, multi.ok);
                final Map<String, List<String>> multiHeaders = responseHeaders(multi);
                assertEquals(Arrays.asList("one", "two"), multiHeaders.get("x-multi"));
                assertEquals(Arrays.asList("a=1", "b=2"), multiHeaders.get("set-cookie"));
                assertEquals(
                        Arrays.asList("https://game.example"),
                        multiHeaders.get("access-control-allow-origin"));
                assertEquals(
                        Arrays.asList("X-Multi"),
                        multiHeaders.get("access-control-expose-headers"));
            } finally {
                network.close();
            }
        }
    }

    @Test
    public void sendsRequestBodiesWithExactBytesAndContentTypes() throws Exception {
        final List<TestRequest> seen = new CopyOnWriteArrayList<>();
        try (TestHttpServer server =
                new TestHttpServer(
                        (request, connection) -> {
                            seen.add(request);
                            respond(
                                    connection,
                                    "200 OK",
                                    "Content-Type: application/octet-stream\r\n",
                                    request.body);
                        })) {
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                final byte[] binary = {0, -1, 1, 127, -128, 65, 66, 67, 10, 13};
                network.fetch(
                        1,
                        "POST",
                        server.url("/binary"),
                        new String[] {
                            "Content-Type", "application/octet-stream", "X-Test", "a"
                        },
                        binary);
                final NativeNetwork.Outcome post = sink.next();
                assertTrue(post.error, post.ok);
                assertArrayEquals(binary, post.body);
                final TestRequest first = seen.get(0);
                assertEquals("POST", first.method);
                assertArrayEquals(binary, first.body);
                assertEquals(String.valueOf(binary.length), first.header("content-length"));
                assertEquals("application/octet-stream", first.header("content-type"));
                assertEquals("a", first.header("x-test"));

                final byte[] plainBytes = {1, 2, 3};
                network.fetch(2, "PUT", server.url("/put"), null, plainBytes);
                final NativeNetwork.Outcome put = sink.next();
                assertTrue(put.error, put.ok);
                assertArrayEquals(plainBytes, put.body);
                final TestRequest second = seen.get(1);
                assertEquals("PUT", second.method);
                assertArrayEquals(plainBytes, second.body);
                assertNull(second.header("content-type"));
                assertEquals("3", second.header("content-length"));

                network.fetch(
                        3,
                        "PATCH",
                        server.url("/patch"),
                        new String[] {"Content-Type", "application/json; charset=utf-8"},
                        "{\"x\":1}".getBytes(StandardCharsets.UTF_8));
                final NativeNetwork.Outcome patch = sink.next();
                assertTrue(patch.error, patch.ok);
                assertEquals("{\"x\":1}", new String(patch.body, StandardCharsets.UTF_8));
                assertEquals("PATCH", seen.get(2).method);
                assertEquals("application/json; charset=utf-8", seen.get(2).header("content-type"));

                network.fetch(4, "DELETE", server.url("/delete-absent"), null, null);
                final NativeNetwork.Outcome deleteAbsent = sink.next();
                assertTrue(deleteAbsent.error, deleteAbsent.ok);
                assertEquals("DELETE", seen.get(3).method);
                assertNull(seen.get(3).header("content-length"));
                assertEquals(0, seen.get(3).body.length);

                network.fetch(5, "DELETE", server.url("/delete-empty"), null, new byte[0]);
                final NativeNetwork.Outcome deleteEmpty = sink.next();
                assertTrue(deleteEmpty.error, deleteEmpty.ok);
                assertEquals("DELETE", seen.get(4).method);
                assertEquals("0", seen.get(4).header("content-length"));
                assertEquals(0, seen.get(4).body.length);

                network.fetch(6, "OPTIONS", server.url("/options"), null, new byte[0]);
                final NativeNetwork.Outcome options = sink.next();
                assertTrue(options.error, options.ok);
                assertEquals("OPTIONS", seen.get(5).method);
                assertEquals("0", seen.get(5).header("content-length"));

                network.fetch(7, "POST", server.url("/post-absent"), null, null);
                final NativeNetwork.Outcome postAbsent = sink.next();
                assertTrue(postAbsent.error, postAbsent.ok);
                assertEquals("POST", seen.get(6).method);
                assertEquals("0", seen.get(6).header("content-length"));
                assertEquals(0, seen.get(6).body.length);

                network.fetch(
                        8,
                        "PROPFIND",
                        server.url("/custom"),
                        null,
                        "custom-body".getBytes(StandardCharsets.UTF_8));
                final NativeNetwork.Outcome custom = sink.next();
                assertTrue(custom.error, custom.ok);
                assertEquals("PROPFIND", seen.get(7).method);
                assertEquals("custom-body", seen.get(7).bodyText());
                assertEquals("11", seen.get(7).header("content-length"));
            } finally {
                network.close();
            }
        }
    }

    @Test
    public void copiesTheRequestBodyAtTheCallBeforeTheWorkerRuns() throws Exception {
        final CountDownLatch slowSeen = new CountDownLatch(NativeNetwork.WORKER_COUNT);
        final CountDownLatch release = new CountDownLatch(1);
        final AtomicReference<TestRequest> captured = new AtomicReference<>();
        try (TestHttpServer server =
                new TestHttpServer(
                        (request, connection) -> {
                            if (request.path.equals("/slow")) {
                                slowSeen.countDown();
                                release.await(3, TimeUnit.SECONDS);
                                respond(connection, "200 OK", "", "slow");
                            } else {
                                captured.set(request);
                                respond(connection, "200 OK", "", "posted");
                            }
                        })) {
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                for (int index = 0; index < NativeNetwork.WORKER_COUNT; index++) {
                    network.fetch(index + 1, "GET", server.url("/slow"), null, null);
                }
                assertTrue(slowSeen.await(3, TimeUnit.SECONDS));
                final byte[] body = {1, 2, 3, 4};
                network.fetch(
                        NativeNetwork.WORKER_COUNT + 1,
                        "POST",
                        server.url("/posted"),
                        null,
                        body);
                Arrays.fill(body, (byte) 9);
                release.countDown();
                final NativeNetwork.Outcome posted =
                        sink.awaitId(NativeNetwork.WORKER_COUNT + 1);
                assertTrue(posted.error, posted.ok);
                final TestRequest request = captured.get();
                assertNotNull(request);
                assertArrayEquals(new byte[] {1, 2, 3, 4}, request.body);
            } finally {
                release.countDown();
                network.close();
            }
        }
    }

    @Test
    public void enforcesMethodAndBodyRules() throws Exception {
        assertEquals(64L * 1024L * 1024L, NativeNetwork.MAX_REQUEST_BODY_BYTES);
        assertEquals(64L * 1024L * 1024L, NativeNetwork.MAX_BODY_BYTES);
        assertEquals(20, NativeNetwork.MAX_REDIRECTS);
        assertEquals(4, NativeNetwork.WORKER_COUNT);

        final List<TestRequest> seen = new CopyOnWriteArrayList<>();
        try (TestHttpServer server =
                new TestHttpServer(
                        (request, connection) -> {
                            seen.add(request);
                            respond(connection, "200 OK", "Content-Type: application/json\r\n", "{}");
                        })) {
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                long id = 1;
                network.fetch(id++, "GET", server.url("/x"), null, new byte[0]);
                NativeNetwork.Outcome outcome = sink.next();
                assertFalse(outcome.ok);
                assertTrue(outcome.error, outcome.error.contains("GET or HEAD"));

                network.fetch(id++, "HEAD", server.url("/x"), null, new byte[] {1});
                outcome = sink.next();
                assertFalse(outcome.ok);
                assertTrue(outcome.error, outcome.error.contains("GET or HEAD"));

                for (String method : new String[] {"TRACE", "trace", "CONNECT", "Track"}) {
                    network.fetch(id++, method, server.url("/x"), null, null);
                    outcome = sink.next();
                    assertFalse(outcome.ok);
                    assertTrue(method + ": " + outcome.error, outcome.error.contains("forbidden"));
                }

                network.fetch(id++, "BAD METHOD", server.url("/x"), null, null);
                outcome = sink.next();
                assertFalse(outcome.ok);
                assertTrue(outcome.error, outcome.error.contains("invalid"));

                network.fetch(id++, "", server.url("/x"), null, null);
                outcome = sink.next();
                assertFalse(outcome.ok);
                assertTrue(outcome.error, outcome.error.contains("empty"));

                final byte[] tooLarge =
                        new byte[(int) NativeNetwork.MAX_REQUEST_BODY_BYTES + 1];
                network.fetch(id++, "POST", server.url("/x"), null, tooLarge);
                outcome = sink.next();
                assertFalse(outcome.ok);
                assertTrue(outcome.error, outcome.error.contains("exceeds"));

                network.fetch(
                        id++,
                        "GET",
                        server.url("/x"),
                        new String[] {"X-Test", "bad\rvalue"},
                        null);
                outcome = sink.next();
                assertFalse(outcome.ok);
                assertTrue(outcome.error, outcome.error.contains("control"));

                network.fetch(id++, "GET", server.url("/x"), new String[] {"only-one"}, null);
                outcome = sink.next();
                assertFalse(outcome.ok);
                assertTrue(outcome.error, outcome.error.contains("pairs"));

                network.fetch(
                        id++,
                        "GET",
                        server.url("/x"),
                        new String[] {"bad name", "value"},
                        null);
                outcome = sink.next();
                assertFalse(outcome.ok);
                assertTrue(outcome.error, outcome.error.contains("header name"));

                final String[] headers = {
                    "Cookie",
                    "sid=abc",
                    "Host",
                    "evil.test",
                    "Content-Length",
                    "999",
                    "Connection",
                    "close",
                    "Transfer-Encoding",
                    "chunked",
                    "Upgrade",
                    "websocket",
                    "Proxy-Authorization",
                    "Basic x",
                    "Sec-Fetch-Site",
                    "cross-site",
                    "Expect",
                    "100-continue",
                    "Accept-Charset",
                    "utf-8",
                    "Cookie2",
                    "old",
                    "Date",
                    "today",
                    "DNT",
                    "1",
                    "Keep-Alive",
                    "timeout=5",
                    "TE",
                    "trailers",
                    "Trailer",
                    "X-Foo",
                    "Via",
                    "1.1 proxy",
                    "Referer",
                    "https://ref.example",
                    "Access-Control-Request-Headers",
                    "x-a",
                    "Access-Control-Request-Method",
                    "POST",
                    "Authorization",
                    "Bearer token",
                    "Origin",
                    "https://game.example",
                    "Accept-Encoding",
                    "identity",
                    "X-Probe",
                    "yes",
                };
                network.fetch(
                        id++,
                        "POST",
                        server.url("/headers"),
                        headers,
                        "hi".getBytes(StandardCharsets.UTF_8));
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                final TestRequest request = seen.get(seen.size() - 1);
                assertEquals("POST", request.method);
                assertEquals("hi", request.bodyText());
                assertEquals("2", request.header("content-length"));
                assertNull(request.header("content-type"));
                assertNull(request.header("cookie"));
                assertNull(request.header("cookie2"));
                assertFalse("evil.test".equals(request.header("host")));
                assertFalse("close".equals(request.header("connection")));
                assertNull(request.header("transfer-encoding"));
                assertNull(request.header("upgrade"));
                assertNull(request.header("proxy-authorization"));
                assertNull(request.header("sec-fetch-site"));
                assertNull(request.header("expect"));
                assertNull(request.header("accept-charset"));
                assertNull(request.header("date"));
                assertNull(request.header("dnt"));
                assertNull(request.header("keep-alive"));
                assertNull(request.header("te"));
                assertNull(request.header("trailer"));
                assertNull(request.header("via"));
                assertNull(request.header("referer"));
                assertNull(request.header("access-control-request-headers"));
                assertNull(request.header("access-control-request-method"));
                assertEquals("Bearer token", request.header("authorization"));
                assertEquals("https://game.example", request.header("origin"));
                assertEquals("identity", request.header("accept-encoding"));
                assertEquals("yes", request.header("x-probe"));
                assertEquals(1, seen.size());
            } finally {
                network.close();
            }
        }
    }

    @Test
    public void followsTheRedirectMatrixAndLimits() throws Exception {
        final List<TestRequest> echoSeen = new CopyOnWriteArrayList<>();
        final List<TestRequest> selfSeen = new CopyOnWriteArrayList<>();
        final AtomicInteger chainRequests = new AtomicInteger();
        final AtomicInteger loopRequests = new AtomicInteger();
        final AtomicInteger redirectRequests = new AtomicInteger();
        try (TestHttpServer secondary =
                        new TestHttpServer(
                                (request, connection) -> {
                                    if (request.path.equals("/echo")) {
                                        echoSeen.add(request);
                                        respond(
                                                connection,
                                                "200 OK",
                                                "Content-Type: text/plain\r\n",
                                                "final:" + request.method);
                                    } else {
                                        respond(connection, "404 Not Found", "", "");
                                    }
                                });
                TestHttpServer server =
                        new TestHttpServer(
                                (request, connection) -> {
                                    if (request.path.equals("/redirect")) {
                                        redirectRequests.incrementAndGet();
                                        final int code =
                                                Integer.parseInt(
                                                        queryParam(request.target, "code"));
                                        final String to = queryParam(request.target, "to");
                                        respond(
                                                connection,
                                                code + " " + reason(code),
                                                "Location: " + to + "\r\n"
                                                        + "Content-Type: text/plain\r\n",
                                                "redirect-body");
                                    } else if (request.path.equals("/no-location")) {
                                        respond(
                                                connection,
                                                "302 Found",
                                                "Content-Type: text/plain\r\n",
                                                "ordinary");
                                    } else if (request.path.equals("/redirect-to-secondary")) {
                                        respond(
                                                connection,
                                                "302 Found",
                                                "Location: " + secondary.url("/echo") + "\r\n",
                                                "");
                                    } else if (request.path.equals("/chain")) {
                                        chainRequests.incrementAndGet();
                                        final int n =
                                                Integer.parseInt(
                                                        queryParam(request.target, "n"));
                                        if (n > 0) {
                                            respond(
                                                    connection,
                                                    "302 Found",
                                                    "Location: /chain?n=" + (n - 1) + "\r\n",
                                                    "");
                                        } else {
                                            respond(connection, "200 OK", "", "done");
                                        }
                                    } else if (request.path.equals("/loop-a")) {
                                        loopRequests.incrementAndGet();
                                        respond(
                                                connection,
                                                "302 Found",
                                                "Location: /loop-b\r\n",
                                                "");
                                    } else if (request.path.equals("/loop-b")) {
                                        loopRequests.incrementAndGet();
                                        respond(
                                                connection,
                                                "302 Found",
                                                "Location: /loop-a\r\n",
                                                "");
                                    } else if (request.path.equals("/self")) {
                                        selfSeen.add(request);
                                        if (request.method.equals("POST")) {
                                            respond(
                                                    connection,
                                                    "303 See Other",
                                                    "Location: /self\r\n",
                                                    "redirect-body");
                                        } else {
                                            respond(connection, "200 OK", "", "self-get");
                                        }
                                    } else if (request.path.equals("/bad-scheme")) {
                                        respond(
                                                connection,
                                                "302 Found",
                                                "Location: ftp://127.0.0.1/x\r\n",
                                                "");
                                    } else if (request.path.equals("/double")) {
                                        respond(
                                                connection,
                                                "302 Found",
                                                "Location: /a//b\r\n",
                                                "");
                                    } else if (request.path.equals("/hash")) {
                                        respond(
                                                connection,
                                                "302 Found",
                                                "Location: /echo#part\r\n",
                                                "");
                                    } else if (request.path.equals("/a//b")
                                            || request.path.equals("/echo")) {
                                        echoSeen.add(request);
                                        respond(
                                                connection,
                                                "200 OK",
                                                "Content-Type: text/plain\r\n",
                                                "final:" + request.method);
                                    } else {
                                        respond(connection, "404 Not Found", "", "");
                                    }
                                })) {
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                final String[] bodyHeaders = {
                    "Content-Type", "text/plain;charset=UTF-8",
                    "Content-Language", "en",
                    "Content-Encoding", "identity",
                    "Content-Location", "/x",
                    "X-Keep", "yes",
                };
                final byte[] body = "hello".getBytes(StandardCharsets.UTF_8);

                echoSeen.clear();
                network.fetch(
                        1,
                        "POST",
                        server.url("/redirect?code=301&to=/echo"),
                        bodyHeaders,
                        body);
                NativeNetwork.Outcome outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals(200, outcome.status);
                assertTrue(outcome.redirected);
                assertEquals(server.url("/echo"), outcome.finalUrl);
                assertEquals("final:GET", new String(outcome.body, StandardCharsets.UTF_8));
                assertEquals(1, echoSeen.size());
                TestRequest echo = echoSeen.get(0);
                assertEquals("GET", echo.method);
                assertEquals(0, echo.body.length);
                assertNull(echo.header("content-type"));
                assertNull(echo.header("content-language"));
                assertNull(echo.header("content-encoding"));
                assertNull(echo.header("content-location"));
                assertNull(echo.header("content-length"));
                assertEquals("yes", echo.header("x-keep"));

                echoSeen.clear();
                network.fetch(
                        2,
                        "POST",
                        server.url("/redirect?code=302&to=/echo"),
                        bodyHeaders,
                        body);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                echo = echoSeen.get(0);
                assertEquals("GET", echo.method);
                assertEquals(0, echo.body.length);
                assertNull(echo.header("content-type"));
                assertNull(echo.header("content-language"));
                assertNull(echo.header("content-encoding"));
                assertNull(echo.header("content-location"));
                assertEquals("yes", echo.header("x-keep"));

                for (int code : new int[] {301, 302}) {
                    echoSeen.clear();
                    network.fetch(
                            10 + code,
                            "PUT",
                            server.url("/redirect?code=" + code + "&to=/echo"),
                            bodyHeaders,
                            body);
                    outcome = sink.next();
                    assertTrue(outcome.error, outcome.ok);
                    echo = echoSeen.get(0);
                    assertEquals("PUT", echo.method);
                    assertArrayEquals(body, echo.body);
                    assertEquals("text/plain;charset=UTF-8", echo.header("content-type"));
                    assertEquals("yes", echo.header("x-keep"));
                }

                echoSeen.clear();
                network.fetch(
                        20,
                        "POST",
                        server.url("/redirect?code=303&to=/echo"),
                        bodyHeaders,
                        body);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                echo = echoSeen.get(0);
                assertEquals("GET", echo.method);
                assertEquals(0, echo.body.length);
                assertNull(echo.header("content-type"));
                assertNull(echo.header("content-language"));
                assertNull(echo.header("content-encoding"));
                assertNull(echo.header("content-location"));
                assertNull(echo.header("content-length"));
                assertEquals("yes", echo.header("x-keep"));

                echoSeen.clear();
                network.fetch(
                        21,
                        "HEAD",
                        server.url("/redirect?code=303&to=/echo"),
                        null,
                        null);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals(0, outcome.body.length);
                echo = echoSeen.get(0);
                assertEquals("HEAD", echo.method);

                for (int code : new int[] {307, 308}) {
                    echoSeen.clear();
                    network.fetch(
                            30 + code,
                            "POST",
                            server.url("/redirect?code=" + code + "&to=/echo"),
                            bodyHeaders,
                            body);
                    outcome = sink.next();
                    assertTrue(outcome.error, outcome.ok);
                    echo = echoSeen.get(0);
                    assertEquals("POST", echo.method);
                    assertArrayEquals(body, echo.body);
                    assertEquals("text/plain;charset=UTF-8", echo.header("content-type"));
                    assertEquals("en", echo.header("content-language"));
                    assertEquals("yes", echo.header("x-keep"));
                }

                selfSeen.clear();
                network.fetch(
                        40,
                        "POST",
                        server.url("/self"),
                        new String[] {"Content-Type", "text/plain"},
                        "self-body".getBytes(StandardCharsets.UTF_8));
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals(200, outcome.status);
                assertEquals("self-get", new String(outcome.body, StandardCharsets.UTF_8));
                assertTrue(outcome.redirected);
                assertEquals(server.url("/self"), outcome.finalUrl);
                assertEquals(2, selfSeen.size());
                assertEquals("POST", selfSeen.get(0).method);
                assertEquals("self-body", selfSeen.get(0).bodyText());
                assertEquals("GET", selfSeen.get(1).method);
                assertEquals(0, selfSeen.get(1).body.length);
                assertNull(selfSeen.get(1).header("content-type"));

                network.fetch(41, "GET", server.url("/no-location"), null, null);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals(302, outcome.status);
                assertEquals("Found", outcome.statusText);
                assertEquals(server.url("/no-location"), outcome.finalUrl);
                assertFalse(outcome.redirected);
                assertEquals("ordinary", new String(outcome.body, StandardCharsets.UTF_8));

                chainRequests.set(0);
                network.fetch(42, "GET", server.url("/chain?n=20"), null, null);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertTrue(outcome.redirected);
                assertEquals("done", new String(outcome.body, StandardCharsets.UTF_8));
                assertEquals(server.url("/chain?n=0"), outcome.finalUrl);
                assertEquals(21, chainRequests.get());

                chainRequests.set(0);
                network.fetch(43, "GET", server.url("/chain?n=21"), null, null);
                outcome = sink.next();
                assertFalse(outcome.ok);
                assertTrue(outcome.error, outcome.error.contains("too many redirects"));
                assertEquals(21, chainRequests.get());

                loopRequests.set(0);
                network.fetch(44, "GET", server.url("/loop-a"), null, null);
                outcome = sink.next();
                assertFalse(outcome.ok);
                assertTrue(outcome.error, outcome.error.contains("too many redirects"));
                assertFalse(outcome.error.contains("redirect loop"));
                assertEquals(21, loopRequests.get());

                echoSeen.clear();
                network.fetch(
                        45,
                        "GET",
                        server.url("/redirect?code=302&to=/echo"),
                        new String[] {"Authorization", "Bearer token", "X-Keep", "yes"},
                        null);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals("Bearer token", echoSeen.get(0).header("authorization"));

                echoSeen.clear();
                network.fetch(
                        46,
                        "GET",
                        server.url("/redirect?code=302&to=/echo"),
                        new String[] {"Cookie", "sid=abc", "X-Keep", "yes"},
                        null);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertNull(echoSeen.get(0).header("cookie"));

                echoSeen.clear();
                network.fetch(
                        47,
                        "GET",
                        server.url("/redirect-to-secondary"),
                        new String[] {"Authorization", "Bearer token", "X-Keep", "yes"},
                        null);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals(secondary.url("/echo"), outcome.finalUrl);
                assertTrue(outcome.redirected);
                final TestRequest crossEcho = echoSeen.get(0);
                assertNull(crossEcho.header("authorization"));
                assertEquals("yes", crossEcho.header("x-keep"));

                assertTrue(
                        NativeNetwork.sameOrigin(
                                HttpUrl.parse("http://127.0.0.1:8080/a"),
                                HttpUrl.parse("http://127.0.0.1:8080/b")));
                assertFalse(
                        NativeNetwork.sameOrigin(
                                HttpUrl.parse("http://127.0.0.1:8080/"),
                                HttpUrl.parse("http://127.0.0.1:8081/")));
                assertFalse(
                        NativeNetwork.sameOrigin(
                                HttpUrl.parse("http://game.test/"),
                                HttpUrl.parse("http://other.test/")));
                assertFalse(
                        NativeNetwork.sameOrigin(
                                HttpUrl.parse("http://game.test/"),
                                HttpUrl.parse("https://game.test/")));
                assertFalse(
                        NativeNetwork.sameOrigin(
                                HttpUrl.parse("http://game.test:80/"),
                                HttpUrl.parse("https://game.test:80/")));

                network.fetch(48, "GET", server.url("/bad-scheme"), null, null);
                outcome = sink.next();
                assertFalse(outcome.ok);
                assertTrue(outcome.error, outcome.error.contains("scheme"));

                echoSeen.clear();
                network.fetch(49, "GET", server.url("/double"), null, null);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals(server.url("/a//b"), outcome.finalUrl);
                assertEquals("/a//b", echoSeen.get(0).target);

                echoSeen.clear();
                network.fetch(50, "GET", server.url("/hash"), null, null);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals(server.url("/echo"), outcome.finalUrl);
                assertFalse(outcome.finalUrl.contains("#"));
                assertEquals("/echo", echoSeen.get(0).target);

                echoSeen.clear();
                network.fetch(51, "GET", server.url("/echo#fragment"), null, null);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals(server.url("/echo"), outcome.finalUrl);
                assertFalse(outcome.finalUrl.contains("#"));
                assertEquals("/echo", echoSeen.get(0).target);

                for (int code : new int[] {301, 302, 303, 307, 308}) {
                    echoSeen.clear();
                    final long id = 100 + code;
                    final String target = server.url("/redirect?code=" + code + "&to=/echo");
                    final int before = server.requestCount();
                    network.setFollowRedirects(id, false);
                    network.fetch(id, "POST", target, bodyHeaders, body);
                    outcome = sink.next();
                    assertTrue(outcome.error, outcome.ok);
                    assertEquals(code, outcome.status);
                    assertFalse(outcome.redirected);
                    assertEquals(target, outcome.finalUrl);
                    assertEquals("/echo", headerValue(outcome, "location"));
                    assertEquals("redirect-body", new String(outcome.body, StandardCharsets.UTF_8));
                    assertEquals(before + 1, server.requestCount());
                    assertTrue(echoSeen.isEmpty());
                }

                network.setFollowRedirects(200, false);
                network.fetch(200, "GET", server.url("/no-location"), null, null);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals(302, outcome.status);
                assertEquals("ordinary", new String(outcome.body, StandardCharsets.UTF_8));

                network.setFollowRedirects(201, false);
                network.fetch(
                        201,
                        "GET",
                        server.url("/redirect?code=302&to=/echo"),
                        null,
                        null);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertFalse(outcome.redirected);
                network.fetch(
                        201,
                        "GET",
                        server.url("/redirect?code=302&to=/echo"),
                        null,
                        null);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertTrue(outcome.redirected);
            } finally {
                network.close();
            }
        }
    }

    @Test
    public void handlesGzipDefaultsAndForwardedHeaders() throws Exception {
        final List<TestRequest> seen = new CopyOnWriteArrayList<>();
        final String plainText = "gzip-plain-body";
        final byte[] plainBytes = plainText.getBytes(StandardCharsets.UTF_8);
        final byte[] compressed = gzip(plainBytes);
        try (TestHttpServer server =
                new TestHttpServer(
                        (request, connection) -> {
                            seen.add(request);
                            if (request.path.equals("/gzip")) {
                                respond(
                                        connection,
                                        "200 OK",
                                        "Content-Type: text/plain\r\n"
                                                + "Content-Encoding: gzip\r\n"
                                                + "Content-Length: "
                                                + compressed.length
                                                + "\r\n",
                                        compressed);
                            } else {
                                respond(connection, "200 OK", "X-Probe: ok\r\n", "ok");
                            }
                        })) {
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                network.fetch(1, "GET", server.url("/inspect"), null, null);
                NativeNetwork.Outcome outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                TestRequest request = seen.get(0);
                assertTrue(
                        "Accept-Encoding was " + request.header("accept-encoding"),
                        request.header("accept-encoding") != null
                                && request.header("accept-encoding").contains("gzip"));
                assertEquals("127.0.0.1:" + server.port(), request.header("host"));
                assertNotNull(request.header("connection"));
                assertNotNull(request.header("user-agent"));
                assertNull(request.header("origin"));
                assertNull(request.header("cookie"));
                assertNull(request.header("content-type"));

                network.fetch(2, "GET", server.url("/gzip"), null, null);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals(plainText, new String(outcome.body, StandardCharsets.UTF_8));
                assertNull(headerValue(outcome, "content-encoding"));
                assertNull(headerValue(outcome, "content-length"));
                assertTrue(seen.get(1).header("accept-encoding").contains("gzip"));

                network.fetch(
                        3,
                        "GET",
                        server.url("/gzip"),
                        new String[] {"Accept-Encoding", "gzip"},
                        null);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertArrayEquals(compressed, outcome.body);
                assertEquals("gzip", headerValue(outcome, "content-encoding"));
                assertEquals(String.valueOf(compressed.length), headerValue(outcome, "content-length"));
                assertEquals("gzip", seen.get(2).header("accept-encoding"));

                network.fetch(
                        4,
                        "GET",
                        server.url("/inspect"),
                        new String[] {
                            "Origin",
                            "https://game.example",
                            "User-Agent",
                            "Game/1.0",
                            "Accept-Encoding",
                            "identity"
                        },
                        null);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                request = seen.get(3);
                assertEquals("https://game.example", request.header("origin"));
                assertEquals("Game/1.0", request.header("user-agent"));
                assertEquals("identity", request.header("accept-encoding"));
            } finally {
                network.close();
            }
        }
    }

    @Test
    public void doesNotRepeatRequestsAutomatically() throws Exception {
        final Map<String, AtomicInteger> counts = new ConcurrentHashMap<>();
        try (TestHttpServer server =
                new TestHttpServer(
                        (request, connection) -> {
                            counts.computeIfAbsent(
                                            request.path, key -> new AtomicInteger())
                                    .incrementAndGet();
                            if (request.path.startsWith("/408")) {
                                respond(
                                        connection,
                                        "408 Request Timeout",
                                        "Content-Type: text/plain\r\n",
                                        "timeout");
                            } else if (request.path.equals("/503-one")) {
                                respond(
                                        connection,
                                        "503 Service Unavailable",
                                        "Retry-After: 1\r\nContent-Type: text/plain\r\n",
                                        "busy");
                            } else if (request.path.startsWith("/503")) {
                                respond(
                                        connection,
                                        "503 Service Unavailable",
                                        "Retry-After: 0\r\nContent-Type: text/plain\r\n",
                                        "busy");
                            } else {
                                respond(connection, "200 OK", "", "ok");
                            }
                        })) {
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                final byte[] body = "payload".getBytes(StandardCharsets.UTF_8);
                network.fetch(1, "POST", server.url("/408-body"), null, body);
                NativeNetwork.Outcome outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals(408, outcome.status);
                assertEquals("timeout", new String(outcome.body, StandardCharsets.UTF_8));
                assertEquals(1, counts.get("/408-body").get());

                network.fetch(2, "GET", server.url("/408-get"), null, null);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals(408, outcome.status);
                assertEquals(1, counts.get("/408-get").get());

                network.fetch(3, "POST", server.url("/503-body"), null, body);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals(503, outcome.status);
                assertEquals("busy", new String(outcome.body, StandardCharsets.UTF_8));
                assertNull(headerValue(outcome, "retry-after"));
                assertEquals(1, counts.get("/503-body").get());

                network.fetch(4, "GET", server.url("/503-get"), null, null);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals(503, outcome.status);
                assertNull(headerValue(outcome, "retry-after"));
                assertEquals(1, counts.get("/503-get").get());

                network.fetch(5, "POST", server.url("/503-one"), null, body);
                outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals(503, outcome.status);
                assertEquals("1", headerValue(outcome, "retry-after"));
                assertEquals(1, counts.get("/503-one").get());
            } finally {
                network.close();
            }
        }

        assertBrokenKeptConnectionNotRepeated("POST", new byte[] {1, 2, 3, 4}, false, false);
        assertBrokenKeptConnectionNotRepeated("POST", new byte[] {1, 2, 3, 4}, true, true);
        assertBrokenKeptConnectionNotRepeated("GET", null, true, false);
    }

    private static void assertBrokenKeptConnectionNotRepeated(
            String secondMethod,
            byte[] secondBody,
            boolean readBodyBeforeClose,
            boolean checkBody)
            throws Exception {
        final ServerSocket server =
                new ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"));
        final Set<Socket> sockets = Collections.synchronizedSet(new HashSet<>());
        final AtomicInteger connections = new AtomicInteger();
        final AtomicInteger requests = new AtomicInteger();
        final CountDownLatch secondSeen = new CountDownLatch(1);
        final AtomicReference<byte[]> capturedBody = new AtomicReference<>();
        final AtomicBoolean closed = new AtomicBoolean(false);
        final Thread accept =
                new Thread(
                        () -> {
                            while (!closed.get()) {
                                try {
                                    final Socket socket = server.accept();
                                    connections.incrementAndGet();
                                    sockets.add(socket);
                                    final Thread client =
                                            new Thread(
                                                    () -> {
                                                        try (Socket owned = socket) {
                                                            final InputStream input =
                                                                    owned.getInputStream();
                                                            final OutputStream output =
                                                                    owned.getOutputStream();
                                                            final TestRequest first =
                                                                    readRequest(input);
                                                            if (first == null) return;
                                                            requests.incrementAndGet();
                                                            output.write(
                                                                    ("HTTP/1.1 200 OK\r\n"
                                                                                    + "Content-Length: 0\r\n"
                                                                                    + "Connection: keep-alive\r\n\r\n")
                                                                            .getBytes(
                                                                                    StandardCharsets
                                                                                            .UTF_8));
                                                            output.flush();
                                                            if (readBodyBeforeClose) {
                                                                final TestRequest second =
                                                                        readRequest(input);
                                                                if (second == null) return;
                                                                requests.incrementAndGet();
                                                                capturedBody.set(second.body);
                                                                secondSeen.countDown();
                                                            } else {
                                                                final String head = readHead(input);
                                                                if (head == null) return;
                                                                requests.incrementAndGet();
                                                                secondSeen.countDown();
                                                            }
                                                        } catch (Exception ignored) {
                                                        } finally {
                                                            sockets.remove(socket);
                                                        }
                                                    });
                                    client.setDaemon(true);
                                    client.start();
                                } catch (IOException ignored) {
                                    if (closed.get()) break;
                                }
                            }
                        });
        accept.setDaemon(true);
        accept.start();
        final OutcomeQueue sink = new OutcomeQueue();
        final NativeNetwork network = new NativeNetwork(sink);
        try {
            final String base = "http://127.0.0.1:" + server.getLocalPort();
            network.fetch(1, "GET", base + "/warm", null, null);
            final NativeNetwork.Outcome warm = sink.next();
            assertTrue(warm.error, warm.ok);
            network.fetch(2, secondMethod, base + "/second", null, secondBody);
            final NativeNetwork.Outcome second = sink.next();
            assertFalse(second.ok);
            assertFalse(second.cancelled);
            assertTrue(secondSeen.await(2, TimeUnit.SECONDS));
            Thread.sleep(100);
            assertEquals("the client opened another connection", 1, connections.get());
            assertEquals("the client sent another request", 2, requests.get());
            if (checkBody) {
                assertArrayEquals(secondBody, capturedBody.get());
            }
        } finally {
            closed.set(true);
            server.close();
            synchronized (sockets) {
                for (Socket socket : sockets) {
                    try {
                        socket.close();
                    } catch (IOException ignored) {
                    }
                }
                sockets.clear();
            }
            network.close();
        }
    }

    @Test
    public void enforcesBodyLimitAndCancelsRunningRequests() throws Exception {
        final CountDownLatch slowSeen = new CountDownLatch(1);
        try (TestHttpServer server =
                new TestHttpServer(
                        (request, connection) -> {
                            if (request.path.equals("/declared")) {
                                respond(
                                        connection,
                                        "200 OK",
                                        "Content-Length: 17\r\n",
                                        new byte[0]);
                            } else if (request.path.equals("/streamed")) {
                                final OutputStream out = connection.socket.getOutputStream();
                                out.write(
                                        ("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n")
                                                .getBytes(StandardCharsets.UTF_8));
                                out.write(new byte[32]);
                                out.flush();
                            } else if (request.path.equals("/exact")) {
                                respond(
                                        connection,
                                        "200 OK",
                                        "Content-Length: 16\r\n",
                                        new byte[16]);
                            } else if (request.path.equals("/no-content")) {
                                respond(connection, "204 No Content", "", new byte[0]);
                            } else if (request.path.equals("/slow")) {
                                final OutputStream out = connection.socket.getOutputStream();
                                out.write(
                                        ("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n"
                                                        + "Connection: close\r\n\r\npartial")
                                                .getBytes(StandardCharsets.UTF_8));
                                out.flush();
                                slowSeen.countDown();
                                Thread.sleep(5000);
                            } else {
                                respond(connection, "404 Not Found", "", "");
                            }
                        })) {
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork limited = new NativeNetwork(sink, 16, 2);
            try {
                limited.fetch(1, "GET", server.url("/declared"), null, null);
                final NativeNetwork.Outcome declared = sink.next();
                assertFalse(declared.ok);
                assertTrue(declared.error, declared.error.contains("exceeds"));

                limited.fetch(2, "GET", server.url("/streamed"), null, null);
                final NativeNetwork.Outcome streamed = sink.next();
                assertFalse(streamed.ok);
                assertTrue(streamed.error, streamed.error.contains("exceeds"));

                limited.fetch(3, "GET", server.url("/exact"), null, null);
                final NativeNetwork.Outcome exact = sink.next();
                assertTrue(exact.error, exact.ok);
                assertEquals(16, exact.body.length);

                limited.fetch(4, "HEAD", server.url("/declared"), null, null);
                final NativeNetwork.Outcome head = sink.next();
                assertTrue(head.error, head.ok);
                assertEquals(0, head.body.length);

                limited.fetch(5, "GET", server.url("/no-content"), null, null);
                final NativeNetwork.Outcome noContent = sink.next();
                assertTrue(noContent.error, noContent.ok);
                assertEquals(204, noContent.status);
                assertEquals(0, noContent.body.length);
            } finally {
                limited.close();
            }

            final NativeNetwork network = new NativeNetwork(sink);
            try {
                network.fetch(6, "GET", server.url("/slow"), null, null);
                assertTrue(slowSeen.await(3, TimeUnit.SECONDS));
                final long callStarted = System.nanoTime();
                network.cancel(6);
                final long callMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - callStarted);
                assertTrue("cancel blocked the caller for " + callMs + " ms", callMs < 1000);
                final long started = System.nanoTime();
                final NativeNetwork.Outcome cancelled = sink.next();
                final long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
                assertFalse(cancelled.ok);
                assertTrue(cancelled.cancelled);
                assertFalse(cancelled.error.isEmpty());
                assertTrue("cancellation took " + elapsedMs + " ms", elapsedMs < 2000);
                final String cancelThread = sink.threadFor(6);
                assertTrue(
                        "cancel completed on " + cancelThread,
                        cancelThread.startsWith("null3d-network-cancel-"));
                network.cancel(6);
                assertEquals(null, sink.poll(100));
            } finally {
                server.close();
                network.close();
            }
        }
    }

    @Test
    public void cancelsDuringBodyUpload() throws Exception {
        try (ServerSocket server =
                new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            server.setReceiveBufferSize(4096);
            final CountDownLatch headSeen = new CountDownLatch(1);
            final CountDownLatch cancelIssued = new CountDownLatch(1);
            final CountDownLatch closedSeen = new CountDownLatch(1);
            final Thread worker =
                    new Thread(
                            () -> {
                                try (Socket socket = server.accept()) {
                                    socket.setSoTimeout(5000);
                                    readHead(socket.getInputStream());
                                    headSeen.countDown();
                                    cancelIssued.await(3, TimeUnit.SECONDS);
                                    final InputStream input = socket.getInputStream();
                                    final byte[] buffer = new byte[65536];
                                    try {
                                        while (input.read(buffer) >= 0) {
                                            // Drain until the closed client connection ends.
                                        }
                                    } catch (IOException ignored) {
                                    }
                                    closedSeen.countDown();
                                } catch (Exception ignored) {
                                    closedSeen.countDown();
                                }
                            });
            worker.setDaemon(true);
            worker.start();
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                final byte[] body = new byte[8 * 1024 * 1024];
                network.fetch(
                        1,
                        "POST",
                        "http://127.0.0.1:" + server.getLocalPort() + "/upload",
                        null,
                        body);
                assertTrue(headSeen.await(3, TimeUnit.SECONDS));
                final long started = System.nanoTime();
                network.cancel(1);
                final NativeNetwork.Outcome outcome = sink.next();
                final long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
                assertFalse(outcome.ok);
                assertTrue(outcome.cancelled);
                assertTrue("cancellation took " + elapsedMs + " ms", elapsedMs < 2000);
                cancelIssued.countDown();
                assertTrue(
                        "the server did not see the upload connection close",
                        closedSeen.await(2, TimeUnit.SECONDS));
                assertEquals(null, sink.poll(100));
            } finally {
                cancelIssued.countDown();
                network.close();
            }
        }
    }

    @Test
    public void cancelsDuringRedirectHopAndClosesRedirectResponses() throws Exception {
        final CountDownLatch targetSeen = new CountDownLatch(1);
        final CountDownLatch targetClosed = new CountDownLatch(1);
        try (TestHttpServer server =
                new TestHttpServer(
                        (request, connection) -> {
                            if (request.path.equals("/redirect-slow")) {
                                respond(
                                        connection,
                                        "302 Found",
                                        "Location: /slow-target\r\n",
                                        "");
                            } else if (request.path.equals("/slow-target")) {
                                targetSeen.countDown();
                                final Socket socket = connection.socket;
                                socket.setSoTimeout(5000);
                                final OutputStream out = socket.getOutputStream();
                                out.write(
                                        ("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n"
                                                        + "Connection: close\r\n\r\npartial")
                                                .getBytes(StandardCharsets.UTF_8));
                                out.flush();
                                try {
                                    while (socket.getInputStream().read() >= 0) {
                                        // Wait for the cancelled client to close the connection.
                                    }
                                } catch (IOException ignored) {
                                }
                                targetClosed.countDown();
                            } else {
                                respond(connection, "404 Not Found", "", "");
                            }
                        })) {
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                network.fetch(1, "GET", server.url("/redirect-slow"), null, null);
                assertTrue(targetSeen.await(3, TimeUnit.SECONDS));
                final long started = System.nanoTime();
                network.cancel(1);
                final NativeNetwork.Outcome outcome = sink.next();
                final long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
                assertFalse(outcome.ok);
                assertTrue(outcome.cancelled);
                assertTrue("cancellation took " + elapsedMs + " ms", elapsedMs < 2000);
                assertTrue(
                        "the cancelled redirect hop connection stayed open",
                        targetClosed.await(2, TimeUnit.SECONDS));
            } finally {
                network.close();
            }
        }

        try (TestHttpServer server =
                new TestHttpServer(
                        (request, connection) -> {
                            if (request.path.equals("/redirect-keepalive")) {
                                respondKeepAlive(
                                        connection,
                                        "302 Found",
                                        "Location: /done\r\n"
                                                + "Content-Type: text/plain\r\n"
                                                + "Content-Length: 5\r\n",
                                        "hello");
                            } else if (request.path.equals("/done")) {
                                respond(
                                        connection,
                                        "200 OK",
                                        "Content-Type: text/plain\r\n",
                                        "done");
                            } else {
                                respond(connection, "404 Not Found", "", "");
                            }
                        })) {
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                network.fetch(1, "GET", server.url("/redirect-keepalive"), null, null);
                final NativeNetwork.Outcome outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals(200, outcome.status);
                assertEquals(server.url("/done"), outcome.finalUrl);
                assertEquals("done", new String(outcome.body, StandardCharsets.UTF_8));
                assertTrue(outcome.redirected);
                final long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(2);
                while (!server.openSockets().isEmpty() && System.nanoTime() < deadline) {
                    Thread.sleep(10);
                }
                assertTrue(
                        "a redirect response body stayed open",
                        server.openSockets().isEmpty());
            } finally {
                network.close();
            }
        }
    }

    @Test
    public void timesOutAStalledResponseBody() throws Exception {
        try (TestHttpServer server =
                new TestHttpServer(
                        (request, connection) -> {
                            final OutputStream out = connection.socket.getOutputStream();
                            out.write(
                                    ("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n"
                                                    + "Connection: close\r\n\r\npartial")
                                            .getBytes(StandardCharsets.UTF_8));
                            out.flush();
                            Thread.sleep(2000);
                        })) {
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork network =
                    new NativeNetwork(sink, NativeNetwork.MAX_BODY_BYTES, 20, 1000, 250, 1000);
            try {
                final long started = System.nanoTime();
                network.fetch(1, "GET", server.url("/timeout"), null, null);
                final NativeNetwork.Outcome outcome = sink.next();
                final long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
                assertFalse(outcome.ok);
                assertFalse(outcome.cancelled);
                assertTrue("timed out in " + elapsedMs + " ms", elapsedMs < 1800);
                assertFalse(outcome.error.isEmpty());
            } finally {
                network.close();
            }
        }
    }

    @Test
    public void cancelsQueuedRequestsBeforeTheyStart() throws Exception {
        final CountDownLatch slowSeen = new CountDownLatch(NativeNetwork.WORKER_COUNT);
        final AtomicBoolean queuedSeen = new AtomicBoolean(false);
        try (TestHttpServer server =
                new TestHttpServer(
                        (request, connection) -> {
                            if (request.path.equals("/slow")) {
                                final OutputStream out = connection.socket.getOutputStream();
                                out.write(
                                        ("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n"
                                                        + "Connection: close\r\n\r\npartial")
                                                .getBytes(StandardCharsets.UTF_8));
                                out.flush();
                                slowSeen.countDown();
                                Thread.sleep(5000);
                            } else if (request.path.equals("/queued")) {
                                queuedSeen.set(true);
                                respond(connection, "200 OK", "", "queued");
                            } else {
                                respond(connection, "404 Not Found", "", "");
                            }
                        })) {
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                for (int index = 0; index < NativeNetwork.WORKER_COUNT; index++) {
                    network.fetch(index + 1, "GET", server.url("/slow"), null, null);
                }
                assertTrue(slowSeen.await(3, TimeUnit.SECONDS));
                network.fetch(10, "GET", server.url("/queued"), null, null);
                network.cancel(10);
                final NativeNetwork.Outcome cancelled = sink.next();
                assertFalse(cancelled.ok);
                assertTrue(cancelled.cancelled);
                assertEquals(10, cancelled.id);
                final String cancelThread = sink.threadFor(10);
                assertTrue(
                        "queued cancel completed on " + cancelThread,
                        cancelThread.startsWith("null3d-network-cancel-"));
                assertEquals(null, sink.poll(100));
                assertFalse(queuedSeen.get());
            } finally {
                server.close();
                network.close();
            }
        }
    }

    @Test
    public void deliversCompletionsOutsideTheRequestLock() throws Exception {
        final CountDownLatch entered = new CountDownLatch(1);
        final CountDownLatch release = new CountDownLatch(1);
        final AtomicBoolean first = new AtomicBoolean(true);
        final BlockingQueue<NativeNetwork.Outcome> outcomes = new LinkedBlockingQueue<>();
        final Map<Long, String> threads = new ConcurrentHashMap<>();
        final NativeNetwork.OutcomeSink sink =
                outcome -> {
                    threads.put(outcome.id, Thread.currentThread().getName());
                    if (first.compareAndSet(true, false)) {
                        entered.countDown();
                        try {
                            release.await(3, TimeUnit.SECONDS);
                        } catch (InterruptedException interrupted) {
                            Thread.currentThread().interrupt();
                        }
                    }
                    outcomes.add(outcome);
                };
        try (TestHttpServer server =
                new TestHttpServer(
                        (request, connection) -> respond(connection, "200 OK", "", "ok"))) {
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                network.fetch(1, "GET", server.url("/data"), null, null);
                assertTrue(entered.await(3, TimeUnit.SECONDS));
                final long started = System.nanoTime();
                network.fetch(2, "GET", server.url("/data"), null, null);
                final long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
                assertTrue(
                        "fetch held the request lock for " + elapsedMs + " ms while a completion ran",
                        elapsedMs < 1000);
                final NativeNetwork.Outcome second = outcomes.poll(3, TimeUnit.SECONDS);
                assertNotNull("the second request did not complete while the sink blocked", second);
                assertEquals(2, second.id);
                assertTrue(second.ok);
                final String firstThread = threads.get(1L);
                assertNotNull(firstThread);
                assertTrue(firstThread, firstThread.startsWith("null3d-network-"));
            } finally {
                release.countDown();
                network.close();
            }
        }
    }

    @Test
    public void deliversTransientCompletionsOutsideTheRequestLock() throws Exception {
        final CountDownLatch serverSeen = new CountDownLatch(1);
        final CountDownLatch releaseServer = new CountDownLatch(1);
        final CountDownLatch entered = new CountDownLatch(1);
        final CountDownLatch release = new CountDownLatch(1);
        final AtomicBoolean first = new AtomicBoolean(true);
        final BlockingQueue<NativeNetwork.Outcome> outcomes = new LinkedBlockingQueue<>();
        final Map<Long, String> threads = new ConcurrentHashMap<>();
        final NativeNetwork.OutcomeSink sink =
                outcome -> {
                    threads.put(outcome.id, Thread.currentThread().getName());
                    if (first.compareAndSet(true, false)) {
                        entered.countDown();
                        try {
                            release.await(3, TimeUnit.SECONDS);
                        } catch (InterruptedException interrupted) {
                            Thread.currentThread().interrupt();
                        }
                    }
                    outcomes.add(outcome);
                };
        try (TestHttpServer server =
                new TestHttpServer(
                        (request, connection) -> {
                            serverSeen.countDown();
                            releaseServer.await(3, TimeUnit.SECONDS);
                            respond(connection, "200 OK", "", "ok");
                        })) {
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                network.fetch(1, "GET", server.url("/slow"), null, null);
                assertTrue(serverSeen.await(3, TimeUnit.SECONDS));
                network.fetch(1, "GET", server.url("/slow"), null, null);
                assertTrue(entered.await(3, TimeUnit.SECONDS));
                final long started = System.nanoTime();
                network.fetch(2, "GET", server.url("/slow"), null, null);
                final long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
                assertTrue(
                        "fetch held the request lock for "
                                + elapsedMs
                                + " ms while a transient sink ran",
                        elapsedMs < 1000);
                release.countDown();
                final NativeNetwork.Outcome duplicate = outcomes.poll(3, TimeUnit.SECONDS);
                assertNotNull("the duplicate request did not complete", duplicate);
                assertEquals(1, duplicate.id);
                assertFalse(duplicate.ok);
                assertTrue(duplicate.error.contains("already active"));
                final String thread = threads.get(1L);
                assertTrue(
                        "transient completion ran on " + thread,
                        thread.startsWith("null3d-network-cancel-"));
            } finally {
                release.countDown();
                releaseServer.countDown();
                network.close();
            }
        }
    }

    @Test
    public void servesBodiesLargerThanTheMemoryThreshold() throws Exception {
        final int size = 5 * 1024 * 1024;
        final byte[] body = new byte[size];
        for (int index = 0; index < size; index++) {
            body[index] = (byte) (index * 3 + 7);
        }
        try (TestHttpServer server =
                new TestHttpServer(
                        (request, connection) -> {
                            final OutputStream out = connection.socket.getOutputStream();
                            out.write(
                                    ("HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\n"
                                                    + "Content-Length: "
                                                    + size
                                                    + "\r\nConnection: close\r\n\r\n")
                                            .getBytes(StandardCharsets.UTF_8));
                            out.write(body);
                            out.flush();
                        })) {
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                network.fetch(1, "GET", server.url("/large"), null, null);
                final NativeNetwork.Outcome outcome = sink.next();
                assertTrue(outcome.error, outcome.ok);
                assertEquals(size, outcome.body.length);
                assertEquals(body[0], outcome.body[0]);
                assertEquals(body[size - 1], outcome.body[size - 1]);
            } finally {
                network.close();
            }
        }
    }

    @Test
    public void closesAtOnceWhileARequestWaitsForItsConnection() throws Exception {
        final List<NativeNetwork.Outcome> outcomes =
                Collections.synchronizedList(new ArrayList<>());
        final List<Socket> held = new ArrayList<>();
        try (ServerSocket server = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            // A server whose queue is full leaves the next connection without an answer.
            for (boolean full = false; !full; ) {
                final Socket socket = new Socket();
                held.add(socket);
                try {
                    socket.connect(server.getLocalSocketAddress(), 200);
                } catch (IOException failure) {
                    full = true;
                }
            }
            final NativeNetwork network = new NativeNetwork(outcomes::add);
            network.fetch(
                    1,
                    "GET",
                    "http://127.0.0.1:" + server.getLocalPort() + "/",
                    new String[0],
                    null);
            Thread.sleep(300);
            assertTrue("the request must still be open", outcomes.isEmpty());
            final long start = System.nanoTime();
            network.close();
            final long took = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
            assertTrue("the close took " + took + " ms", took < 500);
        } finally {
            for (Socket socket : held) socket.close();
        }
        Thread.sleep(300);
        assertTrue("an answer came after the close", outcomes.isEmpty());
    }

    @Test
    public void rejectsInvalidRequestsAndTlsFailures() throws Exception {
        final OutcomeQueue sink = new OutcomeQueue();
        final NativeNetwork network = new NativeNetwork(sink);
        try {
            network.fetch(1, "GET", "http://[", null, null);
            final NativeNetwork.Outcome malformed = sink.next();
            assertFalse(malformed.ok);
            assertTrue(malformed.error, malformed.error.contains("invalid network URL"));

            network.fetch(2, "GET", "ftp://127.0.0.1/x", null, null);
            final NativeNetwork.Outcome scheme = sink.next();
            assertFalse(scheme.ok);
            assertTrue(scheme.error, scheme.error.contains("http and https"));

            network.fetch(
                    3,
                    "GET",
                    "http://127.0.0.1:1/",
                    new String[] {"bad\nname", "x"},
                    null);
            final NativeNetwork.Outcome header = sink.next();
            assertFalse(header.ok);
            assertTrue(header.error, header.error.contains("control"));

            network.fetch(4, "GET", "http://127.0.0.1:1/", new String[] {"only-one"}, null);
            final NativeNetwork.Outcome pairs = sink.next();
            assertFalse(pairs.ok);
            assertTrue(pairs.error, pairs.error.contains("pairs"));

            try (ServerSocket tlsSocket =
                    new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
                final int port = tlsSocket.getLocalPort();
                final Thread accept =
                        new Thread(
                                () -> {
                                    try (Socket client = tlsSocket.accept()) {
                                        client.getOutputStream().write(0);
                                        client.getOutputStream().flush();
                                    } catch (IOException ignored) {
                                    }
                                });
                accept.setDaemon(true);
                accept.start();
                network.fetch(5, "GET", "https://127.0.0.1:" + port + "/", null, null);
                final NativeNetwork.Outcome tls = sink.next();
                assertFalse(tls.ok);
                assertFalse(tls.error.isEmpty());
            }
        } finally {
            network.close();
        }
    }
}
