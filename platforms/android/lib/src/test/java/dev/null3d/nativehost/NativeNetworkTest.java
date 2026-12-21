package dev.null3d.nativehost;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.Test;

/** Tests the Android HTTP worker against local loopback servers. */
public final class NativeNetworkTest {
    private interface Handler {
        void handle(String request, Socket socket) throws Exception;
    }

    private static final class TestHttpServer implements AutoCloseable {
        private final ServerSocket server;
        private final Thread thread;
        private final Set<Socket> sockets = Collections.synchronizedSet(new HashSet<>());
        private volatile boolean closed;

        TestHttpServer(Handler handler) throws IOException {
            server = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
            thread =
                    new Thread(
                            () -> {
                                while (!closed) {
                                    try {
                                        final Socket socket = server.accept();
                                        sockets.add(socket);
                                        final Thread client =
                                                new Thread(
                                                        () -> {
                                                            try (Socket owned = socket) {
                                                                final String request =
                                                                        readRequest(owned);
                                                                handler.handle(request, owned);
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
            final NativeNetwork.Outcome outcome = outcomes.poll(3, TimeUnit.SECONDS);
            assertNotNull("the network worker did not complete the request", outcome);
            return outcome;
        }

        NativeNetwork.Outcome poll(long millis) throws InterruptedException {
            return outcomes.poll(millis, TimeUnit.MILLISECONDS);
        }

        String threadFor(long id) {
            return threads.get(id);
        }
    }

    private static String readRequest(Socket socket) throws IOException {
        final InputStream input = socket.getInputStream();
        final ByteArrayOutputStream out = new ByteArrayOutputStream();
        int first = -1;
        int second = -1;
        int third = -1;
        int fourth = -1;
        while (true) {
            final int value = input.read();
            if (value < 0) break;
            out.write(value);
            first = second;
            second = third;
            third = fourth;
            fourth = value;
            if (first == '\r' && second == '\n' && third == '\r' && fourth == '\n') break;
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String requestTarget(String request) {
        final int first = request.indexOf(' ');
        final int second = request.indexOf(' ', first + 1);
        return first < 0 || second < 0 ? "" : request.substring(first + 1, second);
    }

    private static String requestMethod(String request) {
        final int first = request.indexOf(' ');
        return first < 0 ? "" : request.substring(0, first);
    }

    private static Map<String, String> requestHeaders(String request) {
        final Map<String, String> headers = new HashMap<>();
        final String[] lines = request.split("\r\n");
        for (int index = 1; index < lines.length; index++) {
            final int colon = lines[index].indexOf(':');
            if (colon > 0) {
                headers.put(
                        lines[index].substring(0, colon).trim().toLowerCase(Locale.ROOT),
                        lines[index].substring(colon + 1).trim());
            }
        }
        return headers;
    }

    private static void respond(
            Socket socket, String statusLine, String headers, byte[] body) throws IOException {
        final OutputStream out = socket.getOutputStream();
        final StringBuilder head = new StringBuilder();
        head.append("HTTP/1.1 ").append(statusLine).append("\r\n");
        if (headers != null) head.append(headers);
        if (headers == null || !headers.toLowerCase(Locale.ROOT).contains("content-length:")) {
            head.append("Content-Length: ").append(body.length).append("\r\n");
        }
        head.append("Connection: close\r\n\r\n");
        out.write(head.toString().getBytes(StandardCharsets.UTF_8));
        out.write(body);
        out.flush();
    }

    private static void respond(
            Socket socket, String statusLine, String headers, String body) throws IOException {
        respond(socket, statusLine, headers, body.getBytes(StandardCharsets.UTF_8));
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

    private static void echo(Socket socket, String request) throws IOException {
        final Map<String, String> headers = requestHeaders(request);
        final String body =
                "authorization="
                        + headers.getOrDefault("authorization", "")
                        + "\ncookie="
                        + headers.getOrDefault("cookie", "")
                        + "\nrange="
                        + headers.getOrDefault("range", "")
                        + "\nx-probe="
                        + headers.getOrDefault("x-probe", "");
        respond(socket, "200 OK", "Content-Type: text/plain\r\n", body);
    }

    @Test
    public void fetchesGetHeadRangeAndErrorStatuses() throws Exception {
        final String[] seenProbe = new String[1];
        try (TestHttpServer server =
                new TestHttpServer(
                        (request, socket) -> {
                            final String target = requestTarget(request);
                            final Map<String, String> headers = requestHeaders(request);
                            if (target.equals("/data")) {
                                if (requestMethod(request).equals("HEAD")) {
                                    respond(
                                            socket,
                                            "200 OK",
                                            "Content-Type: text/plain\r\nContent-Length: 5\r\n",
                                            new byte[0]);
                                } else {
                                    seenProbe[0] = headers.get("x-probe");
                                    respond(
                                            socket,
                                            "200 OK",
                                            "Content-Type: text/plain\r\nX-Test: yes\r\n",
                                            "hello");
                                }
                            } else if (target.equals("/range")) {
                                final byte[] body =
                                        "el".getBytes(StandardCharsets.UTF_8);
                                respond(
                                        socket,
                                        "206 Partial Content",
                                        "Content-Range: bytes 1-2/5\r\n"
                                                + "Accept-Ranges: bytes\r\n"
                                                + "Content-Length: 2\r\n",
                                        body);
                            } else if (target.equals("/missing")) {
                                respond(socket, "404 Not Found", "Content-Type: text/plain\r\n", "gone");
                            } else if (target.equals("/range416")) {
                                respond(
                                        socket,
                                        "416 Range Not Satisfiable",
                                        "Content-Range: bytes */5\r\n",
                                        new byte[0]);
                            } else {
                                respond(socket, "500 Internal Server Error", "", "");
                            }
                        })) {
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                network.fetch(1, "GET", server.url("/data"), new String[] {"x-probe", "yes"});
                final NativeNetwork.Outcome get = sink.next();
                assertTrue(get.error, get.ok);
                assertEquals(200, get.status);
                assertEquals("OK", get.statusText);
                assertEquals(server.url("/data"), get.finalUrl);
                assertFalse(get.redirected);
                assertEquals("yes", seenProbe[0]);
                assertEquals("hello", new String(get.body, StandardCharsets.UTF_8));
                final Map<String, List<String>> getHeaders = responseHeaders(get);
                assertEquals("text/plain", getHeaders.get("content-type").get(0));
                assertEquals("yes", getHeaders.get("x-test").get(0));

                network.fetch(2, "HEAD", server.url("/data"), null);
                final NativeNetwork.Outcome head = sink.next();
                assertTrue(head.error, head.ok);
                assertEquals(200, head.status);
                assertEquals(0, head.body.length);
                assertEquals(
                        "5",
                        responseHeaders(head).get("content-length").get(0));

                network.fetch(
                        3,
                        "GET",
                        server.url("/range"),
                        new String[] {"range", "bytes=1-2"});
                final NativeNetwork.Outcome range = sink.next();
                assertTrue(range.error, range.ok);
                assertEquals(206, range.status);
                assertEquals("el", new String(range.body, StandardCharsets.UTF_8));
                assertEquals(
                        "bytes 1-2/5",
                        responseHeaders(range).get("content-range").get(0));

                network.fetch(4, "GET", server.url("/missing"), null);
                final NativeNetwork.Outcome missing = sink.next();
                assertTrue(missing.error, missing.ok);
                assertEquals(404, missing.status);
                assertEquals("gone", new String(missing.body, StandardCharsets.UTF_8));

                network.fetch(5, "GET", server.url("/range416"), null);
                final NativeNetwork.Outcome range416 = sink.next();
                assertTrue(range416.error, range416.ok);
                assertEquals(416, range416.status);
                assertEquals(
                        "bytes */5",
                        responseHeaders(range416).get("content-range").get(0));
            } finally {
                network.close();
            }
        }
    }

    @Test
    public void followsRedirectsAndStripsSensitiveHeadersCrossOrigin() throws Exception {
        try (TestHttpServer secondary = new TestHttpServer((request, socket) -> echo(socket, request));
                TestHttpServer primary =
                        new TestHttpServer(
                                (request, socket) -> {
                                    final String target = requestTarget(request);
                                    if (target.equals("/echo")) {
                                        echo(socket, request);
                                    } else if (target.equals("/same")) {
                                        respond(
                                                socket,
                                                "302 Found",
                                                "Location: /echo\r\n",
                                                new byte[0]);
                                    } else if (target.equals("/cross")) {
                                        respond(
                                                socket,
                                                "302 Found",
                                                "Location: "
                                                        + secondary.url("/echo")
                                                        + "\r\n",
                                                new byte[0]);
                                    } else if (target.equals("/range")) {
                                        respond(
                                                socket,
                                                "302 Found",
                                                "Location: /range-target\r\n",
                                                new byte[0]);
                                    } else if (target.equals("/range-target")) {
                                        final Map<String, String> headers =
                                                requestHeaders(request);
                                        if (!"bytes=1-2".equals(headers.get("range"))) {
                                            respond(socket, "400 Bad Request", "", "missing range");
                                            return;
                                        }
                                        respond(
                                                socket,
                                                "206 Partial Content",
                                                "Content-Range: bytes 1-2/5\r\n"
                                                        + "Content-Length: 2\r\n",
                                                "el");
                                    } else if (target.startsWith("/chain")) {
                                        final int n =
                                                target.contains("n=")
                                                        ? Integer.parseInt(
                                                                target.substring(
                                                                        target.indexOf("n=") + 2))
                                                        : 0;
                                        if (n > 0) {
                                            respond(
                                                    socket,
                                                    "302 Found",
                                                    "Location: /chain?n="
                                                            + (n - 1)
                                                            + "\r\n",
                                                    new byte[0]);
                                        } else {
                                            respond(socket, "200 OK", "", "done");
                                        }
                                    } else if (target.equals("/loop-a")) {
                                        respond(
                                                socket,
                                                "302 Found",
                                                "Location: /loop-b\r\n",
                                                new byte[0]);
                                    } else if (target.equals("/loop-b")) {
                                        respond(
                                                socket,
                                                "302 Found",
                                                "Location: /loop-a\r\n",
                                                new byte[0]);
                                    } else if (target.equals("/no-location")) {
                                        respond(socket, "302 Found", "", new byte[0]);
                                    } else if (target.equals("/bad-scheme")) {
                                        respond(
                                                socket,
                                                "302 Found",
                                                "Location: ftp://127.0.0.1/x\r\n",
                                                new byte[0]);
                                    } else {
                                        respond(socket, "404 Not Found", "", "");
                                    }
                                })) {
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                final String[] sensitiveHeaders = {
                    "Authorization", "Bearer token",
                    "Cookie", "sid=abc",
                    "Range", "bytes=0-1",
                    "X-Probe", "keep",
                };
                network.fetch(1, "GET", primary.url("/same"), sensitiveHeaders);
                final NativeNetwork.Outcome same = sink.next();
                assertTrue(same.error, same.ok);
                assertTrue(same.redirected);
                assertEquals(primary.url("/echo"), same.finalUrl);
                final String sameBody = new String(same.body, StandardCharsets.UTF_8);
                assertTrue(sameBody, sameBody.contains("authorization=Bearer token"));
                assertTrue(sameBody, sameBody.contains("cookie=sid=abc"));
                assertTrue(sameBody, sameBody.contains("range=bytes=0-1"));
                assertTrue(sameBody, sameBody.contains("x-probe=keep"));

                network.fetch(2, "GET", primary.url("/cross"), sensitiveHeaders);
                final NativeNetwork.Outcome cross = sink.next();
                assertTrue(cross.error, cross.ok);
                assertTrue(cross.redirected);
                assertEquals(secondary.url("/echo"), cross.finalUrl);
                final String crossBody = new String(cross.body, StandardCharsets.UTF_8);
                assertTrue(crossBody, crossBody.contains("authorization=\n"));
                assertTrue(crossBody, crossBody.contains("cookie=\n"));
                assertTrue(crossBody, crossBody.contains("range=bytes=0-1"));
                assertTrue(crossBody, crossBody.contains("x-probe=keep"));

                network.fetch(
                        3,
                        "GET",
                        primary.url("/range"),
                        new String[] {"Range", "bytes=1-2"});
                final NativeNetwork.Outcome range = sink.next();
                assertTrue(range.error, range.ok);
                assertEquals(206, range.status);
                assertTrue(range.redirected);
                assertEquals("el", new String(range.body, StandardCharsets.UTF_8));

                network.fetch(4, "GET", primary.url("/chain?n=5"), null);
                final NativeNetwork.Outcome chain = sink.next();
                assertTrue(chain.error, chain.ok);
                assertTrue(chain.redirected);
                assertEquals(primary.url("/chain?n=0"), chain.finalUrl);
                assertEquals("done", new String(chain.body, StandardCharsets.UTF_8));

                network.fetch(5, "GET", primary.url("/chain?n=6"), null);
                final NativeNetwork.Outcome tooMany = sink.next();
                assertFalse(tooMany.ok);
                assertTrue(tooMany.error, tooMany.error.contains("too many redirects"));

                network.fetch(6, "GET", primary.url("/loop-a"), null);
                final NativeNetwork.Outcome loop = sink.next();
                assertFalse(loop.ok);
                assertTrue(loop.error, loop.error.contains("redirect loop"));

                network.fetch(7, "GET", primary.url("/no-location"), null);
                final NativeNetwork.Outcome missing = sink.next();
                assertFalse(missing.ok);
                assertTrue(missing.error, missing.error.contains("location"));

                network.fetch(8, "GET", primary.url("/bad-scheme"), null);
                final NativeNetwork.Outcome scheme = sink.next();
                assertFalse(scheme.ok);
                assertTrue(scheme.error, scheme.error.contains("scheme"));
            } finally {
                network.close();
            }
        }
    }

    @Test
    public void enforcesBodyLimitAndCancelsRunningRequests() throws Exception {
        assertEquals(64L * 1024L * 1024L, NativeNetwork.MAX_BODY_BYTES);
        final CountDownLatch slowSeen = new CountDownLatch(1);
        try (TestHttpServer server =
                new TestHttpServer(
                        (request, socket) -> {
                            final String target = requestTarget(request);
                            if (target.equals("/declared")) {
                                final OutputStream out = socket.getOutputStream();
                                out.write(
                                        ("HTTP/1.1 200 OK\r\nContent-Length: 17\r\n"
                                                        + "Connection: close\r\n\r\n")
                                                .getBytes(StandardCharsets.UTF_8));
                                out.flush();
                            } else if (target.equals("/streamed")) {
                                final OutputStream out = socket.getOutputStream();
                                out.write(
                                        ("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n")
                                                .getBytes(StandardCharsets.UTF_8));
                                out.write(new byte[32]);
                                out.flush();
                            } else if (target.equals("/exact")) {
                                respond(
                                        socket,
                                        "200 OK",
                                        "Content-Length: 16\r\n",
                                        new byte[16]);
                            } else if (target.equals("/slow")) {
                                final OutputStream out = socket.getOutputStream();
                                out.write(
                                        ("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n"
                                                        + "Connection: close\r\n\r\npartial")
                                                .getBytes(StandardCharsets.UTF_8));
                                out.flush();
                                slowSeen.countDown();
                                Thread.sleep(5000);
                            } else {
                                respond(socket, "404 Not Found", "", "");
                            }
                        })) {
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork limited = new NativeNetwork(sink, 16, 2);
            try {
                limited.fetch(1, "GET", server.url("/declared"), null);
                final NativeNetwork.Outcome declared = sink.next();
                assertFalse(declared.ok);
                assertTrue(declared.error, declared.error.contains("exceeds"));

                limited.fetch(2, "GET", server.url("/streamed"), null);
                final NativeNetwork.Outcome streamed = sink.next();
                assertFalse(streamed.ok);
                assertTrue(streamed.error, streamed.error.contains("exceeds"));

                limited.fetch(3, "GET", server.url("/exact"), null);
                final NativeNetwork.Outcome exact = sink.next();
                assertTrue(exact.error, exact.ok);
                assertEquals(16, exact.body.length);
            } finally {
                limited.close();
            }

            final NativeNetwork network = new NativeNetwork(sink);
            try {
                network.fetch(4, "GET", server.url("/slow"), null);
                assertTrue(slowSeen.await(3, TimeUnit.SECONDS));
                final long callStarted = System.nanoTime();
                network.cancel(4);
                final long callMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - callStarted);
                assertTrue("cancel blocked the caller for " + callMs + " ms", callMs < 1000);
                final long started = System.nanoTime();
                final NativeNetwork.Outcome cancelled = sink.next();
                final long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
                assertFalse(cancelled.ok);
                assertTrue(cancelled.cancelled);
                assertFalse(cancelled.error.isEmpty());
                assertTrue("cancellation took " + elapsedMs + " ms", elapsedMs < 2000);
                final String cancelThread = sink.threadFor(4);
                assertTrue("cancel completed on " + cancelThread, cancelThread.startsWith("null3d-network-cancel-"));
                network.cancel(4);
                assertEquals(null, sink.poll(100));
            } finally {
                server.close();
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
                        (request, socket) -> {
                            final String target = requestTarget(request);
                            if (target.equals("/slow")) {
                                final OutputStream out = socket.getOutputStream();
                                out.write(
                                        ("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n"
                                                        + "Connection: close\r\n\r\npartial")
                                                .getBytes(StandardCharsets.UTF_8));
                                out.flush();
                                slowSeen.countDown();
                                Thread.sleep(5000);
                            } else if (target.equals("/queued")) {
                                queuedSeen.set(true);
                                respond(socket, "200 OK", "", "queued");
                            } else {
                                respond(socket, "404 Not Found", "", "");
                            }
                        })) {
            final OutcomeQueue sink = new OutcomeQueue();
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                for (int index = 0; index < NativeNetwork.WORKER_COUNT; index++) {
                    network.fetch(index + 1, "GET", server.url("/slow"), null);
                }
                assertTrue(slowSeen.await(3, TimeUnit.SECONDS));
                network.fetch(10, "GET", server.url("/queued"), null);
                network.cancel(10);
                final NativeNetwork.Outcome cancelled = sink.next();
                assertFalse(cancelled.ok);
                assertTrue(cancelled.cancelled);
                assertEquals(10, cancelled.id);
                final String cancelThread = sink.threadFor(10);
                assertTrue("queued cancel completed on " + cancelThread, cancelThread.startsWith("null3d-network-cancel-"));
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
                        (request, socket) -> respond(socket, "200 OK", "", "ok"))) {
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                network.fetch(1, "GET", server.url("/data"), null);
                assertTrue(entered.await(3, TimeUnit.SECONDS));
                final long started = System.nanoTime();
                network.fetch(2, "GET", server.url("/data"), null);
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
                        (request, socket) -> {
                            serverSeen.countDown();
                            releaseServer.await(3, TimeUnit.SECONDS);
                            respond(socket, "200 OK", "", "ok");
                        })) {
            final NativeNetwork network = new NativeNetwork(sink);
            try {
                network.fetch(1, "GET", server.url("/slow"), null);
                assertTrue(serverSeen.await(3, TimeUnit.SECONDS));
                network.fetch(1, "GET", server.url("/slow"), null);
                assertTrue(entered.await(3, TimeUnit.SECONDS));
                final long started = System.nanoTime();
                network.fetch(2, "GET", server.url("/slow"), null);
                final long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
                assertTrue(
                        "fetch held the request lock for " + elapsedMs + " ms while a transient sink ran",
                        elapsedMs < 1000);
                release.countDown();
                final NativeNetwork.Outcome duplicate = outcomes.poll(3, TimeUnit.SECONDS);
                assertNotNull("the duplicate request did not complete", duplicate);
                assertEquals(1, duplicate.id);
                assertFalse(duplicate.ok);
                assertTrue(duplicate.error.contains("already active"));
                final String thread = threads.get(1L);
                assertTrue("transient completion ran on " + thread, thread.startsWith("null3d-network-cancel-"));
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
                        (request, socket) -> {
                            final OutputStream out = socket.getOutputStream();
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
                network.fetch(1, "GET", server.url("/large"), null);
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
        final List<NativeNetwork.Outcome> outcomes = Collections.synchronizedList(new ArrayList<>());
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
                    1, "GET", "http://127.0.0.1:" + server.getLocalPort() + "/", new String[0]);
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
            network.fetch(1, "POST", "http://127.0.0.1:1/", null);
            final NativeNetwork.Outcome method = sink.next();
            assertFalse(method.ok);
            assertTrue(method.error, method.error.contains("GET and HEAD"));

            network.fetch(2, "GET", "http://[", null);
            final NativeNetwork.Outcome malformed = sink.next();
            assertFalse(malformed.ok);
            assertTrue(malformed.error, malformed.error.contains("invalid network URL"));

            network.fetch(3, "GET", "ftp://127.0.0.1/x", null);
            final NativeNetwork.Outcome scheme = sink.next();
            assertFalse(scheme.ok);
            assertTrue(scheme.error, scheme.error.contains("http and https"));

            network.fetch(
                    4,
                    "GET",
                    "http://127.0.0.1:1/",
                    new String[] {"bad\nname", "x"});
            final NativeNetwork.Outcome header = sink.next();
            assertFalse(header.ok);
            assertTrue(header.error, header.error.contains("control"));

            network.fetch(5, "GET", "http://127.0.0.1:1/", new String[] {"only-one"});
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
                network.fetch(6, "GET", "https://127.0.0.1:" + port + "/", null);
                final NativeNetwork.Outcome tls = sink.next();
                assertFalse(tls.ok);
                assertFalse(tls.error.isEmpty());
            }
        } finally {
            network.close();
        }
    }
}
