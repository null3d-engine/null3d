package dev.null3d.nativehost;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.After;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.Timeout;

public final class HostHandleTest {
    private static final long ADDRESS = 41;

    @Rule public final Timeout limit = Timeout.seconds(20);

    private final ExecutorService worker = Executors.newCachedThreadPool();
    private final List<String> calls = Collections.synchronizedList(new ArrayList<>());
    private final HostHandle handle = new HostHandle(ADDRESS);

    @After
    public void stopWorkers() {
        worker.shutdownNow();
    }

    @Test
    public void everyCallGetsTheAddress() {
        handle.send(open -> calls.add("event " + open));
        assertTrue(handle.offer(open -> open == ADDRESS));
        assertFalse(handle.offer(open -> false));
        assertEquals("script 41", handle.runScript(open -> "script " + open, "closed"));
        assertNull(handle.runScript(open -> null, "closed"));
        assertEquals(Arrays.asList("event 41"), calls);
    }

    @Test
    public void callsAfterCloseDoNothing() {
        close();
        handle.send(open -> calls.add("late event"));
        assertFalse(handle.offer(open -> calls.add("late offer")));
        assertEquals("closed", handle.runScript(open -> "ran", "closed"));
        close();
        assertEquals(Arrays.asList("release", "destroy"), calls);
    }

    @Test
    public void eventsPassWhileAScriptRuns() throws Exception {
        final RunningScript script = new RunningScript();
        final Future<?> events = worker.submit(() -> {
            handle.send(open -> calls.add("pause"));
            handle.send(open -> calls.add("resume"));
            handle.offer(open -> calls.add("touch"));
        });
        events.get(5, TimeUnit.SECONDS);
        assertFalse(script.result.isDone());
        assertEquals(Arrays.asList("pause", "resume", "touch"), calls);
        script.finish();
    }

    @Test
    public void aScriptMaySendEventsWhileAnotherThreadWaitsToRunOne() throws Exception {
        final RunningScript script = new RunningScript();
        final Future<String> second =
                worker.submit(() -> handle.runScript(open -> "second", "closed"));
        // The JavaScript thread reports to the host while the caller of the script waits for it.
        worker.submit(() -> handle.send(open -> calls.add("report"))).get(5, TimeUnit.SECONDS);
        script.finish();
        assertEquals("second", second.get(5, TimeUnit.SECONDS));
    }

    @Test
    public void closeLetsGoOfTheWindowAtOnceAndDestroysAfterTheScript() throws Exception {
        final RunningScript script = new RunningScript();
        final CountDownLatch released = new CountDownLatch(1);
        final Future<?> closing = worker.submit(() -> handle.close(
                open -> {
                    calls.add("release");
                    released.countDown();
                },
                open -> calls.add("destroy")));
        assertTrue(released.await(5, TimeUnit.SECONDS));
        handle.send(open -> calls.add("late event"));
        assertFalse(closing.isDone());
        assertEquals(Arrays.asList("release"), calls);
        script.finish();
        closing.get(5, TimeUnit.SECONDS);
        assertEquals(Arrays.asList("release", "destroy"), calls);
    }

    private void close() {
        handle.close(open -> calls.add("release"), open -> calls.add("destroy"));
    }

    /** A script call that holds the script lock until the test ends it. */
    private final class RunningScript {
        private final CountDownLatch end = new CountDownLatch(1);
        final Future<String> result;

        RunningScript() throws InterruptedException {
            final CountDownLatch started = new CountDownLatch(1);
            result = worker.submit(() -> handle.runScript(open -> {
                started.countDown();
                end.await();
                return "first";
            }, "closed"));
            assertTrue(started.await(5, TimeUnit.SECONDS));
        }

        void finish() throws Exception {
            end.countDown();
            assertEquals("first", result.get(5, TimeUnit.SECONDS));
        }
    }
}
