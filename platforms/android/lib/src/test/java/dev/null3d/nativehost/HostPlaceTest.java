package dev.null3d.nativehost;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.After;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.Timeout;

public final class HostPlaceTest {
    private static final long LONG_WAIT_MS = 10_000;
    private static final long SHORT_WAIT_MS = 50;

    @Rule public final Timeout limit = Timeout.seconds(20);

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final List<String> log = new CopyOnWriteArrayList<>();
    private final HostPlace place = new HostPlace(SHORT_WAIT_MS, log::add);

    @After
    public void stopWorker() {
        worker.shutdownNow();
    }

    @Test
    public void aLaterHostTakesThePlaceOfAClosedOne() {
        for (int opening = 0; opening < 10; opening++) {
            place.take(0);
            place.leave();
        }
    }

    @Test
    public void aHostWaitsUntilTheOldOneHasClosed() throws Exception {
        place.take(0);
        final AtomicBoolean closed = new AtomicBoolean();
        final Future<Boolean> next = worker.submit(() -> {
            place.take(LONG_WAIT_MS);
            return closed.get();
        });
        Thread.sleep(100);
        assertFalse(next.isDone());
        closed.set(true);
        place.leave();
        assertTrue(next.get());
    }

    @Test
    public void anOpenHostRefusesAnotherAfterTheLimit() {
        place.take(0);
        final IllegalStateException refusal =
                assertThrows(IllegalStateException.class, () -> place.take(20));
        assertTrue(refusal.getMessage().contains("another null3D host is open"));
        place.closing();
        final IllegalStateException busy =
                assertThrows(IllegalStateException.class, () -> place.take(0));
        assertTrue(busy.getMessage().contains("has not closed yet"));
        place.leave();
        place.take(0);
    }

    @Test
    public void aHostThatClosesForLongDelaysTheNextOneAndDoesNotFailIt() throws Exception {
        place.take(0);
        place.closing();
        final Future<?> next = worker.submit(() -> place.take(SHORT_WAIT_MS));
        Thread.sleep(10 * SHORT_WAIT_MS);
        assertFalse(next.isDone());
        assertEquals(log.toString(), 1, log.size());
        place.leave();
        next.get();
    }

    @Test
    public void aHostThatBeginsToCloseLateHoldsTheNextOneWithoutALimit() throws Exception {
        place.take(0);
        final Future<?> next = worker.submit(() -> place.take(6 * SHORT_WAIT_MS));
        Thread.sleep(3 * SHORT_WAIT_MS);
        place.closing();
        Thread.sleep(10 * SHORT_WAIT_MS);
        assertFalse(next.isDone());
        place.leave();
        next.get();
    }

    @Test
    public void theLimitStartsAgainWithAnotherHost() throws Exception {
        final long limitMs = 20 * SHORT_WAIT_MS;
        place.take(0);
        // Two hosts wait. One of them then has the place, so the other waits for longer than the limit.
        final Callable<Boolean> shortGame = () -> {
            place.take(limitMs);
            Thread.sleep(limitMs * 3 / 4);
            place.leave();
            return true;
        };
        final ExecutorService two = Executors.newFixedThreadPool(2);
        try {
            final Future<Boolean> one = two.submit(shortGame);
            final Future<Boolean> other = two.submit(shortGame);
            Thread.sleep(limitMs * 3 / 4);
            place.leave();
            assertTrue(one.get());
            assertTrue(other.get());
        } finally {
            two.shutdownNow();
        }
    }

    @Test
    public void aPlayerWhoLeavesEndsTheWait() throws Exception {
        place.take(0);
        place.closing();
        final Thread waiting = new Thread(() ->
                assertThrows(IllegalStateException.class, () -> place.take(LONG_WAIT_MS)));
        waiting.start();
        Thread.sleep(SHORT_WAIT_MS);
        waiting.interrupt();
        waiting.join();
        place.leave();
        place.take(0);
    }
}
