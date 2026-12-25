package dev.null3d.nativehost;

import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;

/**
 * The one place for an open host. Android can create a new activity before it destroys the old one,
 * so a player who leaves a game and opens it again can ask for a new host while the old one closes.
 * The new host then waits for the place, and two hosts never run at the same time.
 */
final class HostPlace {
    /** How often a waiting host looks whether the host with the place has begun to close. */
    private static final long CHECK_MS = 100;

    private final Semaphore free = new Semaphore(1, true);
    private final long longCloseMs;
    private final Consumer<String> log;
    private final AtomicInteger holders = new AtomicInteger();
    private volatile boolean closing;

    /** Once a host has waited so long for one that closes, the log says why it does not open yet. */
    HostPlace(long longCloseMs, Consumer<String> log) {
        this.longCloseMs = longCloseMs;
        this.log = log;
    }

    /**
     * Takes the place. A host that closes gives it back at its end, so the caller waits for that without
     * a limit: the game of a player who returns then opens late, and does not fail. Throws when a host
     * has the place for the whole limit and has not begun to close, and when the thread is interrupted.
     */
    void take(long limitMs) {
        int holder = holders.get();
        boolean closes = closing;
        boolean named = false;
        long since = System.nanoTime();
        try {
            while (!free.tryAcquire(Math.min(limitMs, CHECK_MS), TimeUnit.MILLISECONDS)) {
                if (limitMs == 0) throw refusal();
                // Another host with the place, or the begin of its close, starts a wait of its own.
                if (holder != holders.get() || closes != closing) {
                    holder = holders.get();
                    closes = closing;
                    named = false;
                    since = System.nanoTime();
                }
                final long waited = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - since);
                if (!closes && waited >= limitMs) throw refusal();
                if (closes && !named && waited >= longCloseMs) {
                    named = true;
                    log.accept(
                            "a new game waits for the last one, which has not closed yet: a script that"
                                    + " makes no call into the host still runs, or the GPU has not"
                                    + " finished its work");
                }
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(
                    "the thread was interrupted while it waited for another null3D host to close");
        }
        holders.incrementAndGet();
    }

    private IllegalStateException refusal() {
        return new IllegalStateException(
                closing
                        ? "the last null3D host has not closed yet: create a new one on a worker thread,"
                                + " which can wait for that"
                        : "another null3D host is open in this process: close it before you create a new"
                                + " one");
    }

    /** Notes that the host with the place has begun to close. */
    void closing() {
        closing = true;
    }

    /** Gives the place back. Only the host that has it may call this, once. */
    void leave() {
        closing = false;
        free.release();
    }
}
