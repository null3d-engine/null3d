package dev.null3d.nativehost;

import java.util.function.IntSupplier;
import java.util.function.LongSupplier;

/**
 * The wait of a close for the script's saves. Each limit counts from the moment in which the player
 * leaves. A script in a long step cannot hear of the close, so it has a longer time for that. Once it
 * has heard, it has up to a second for its save, and the close keeps the rest of its time to clean up.
 */
final class SaveWait {
    /** What the host says about the script, in this order. */
    static final int DEAF = 0;
    static final int SAVING = 1;
    static final int ENDED = 2;

    /** Pauses the calling thread. */
    interface Pause {
        void sleep(long ms) throws InterruptedException;
    }

    /**
     * Longer than the long steps of a game that plays on a slow phone. The close waits for such a step
     * in any case, unless the step calls the host.
     */
    static final long HEAR_LIMIT_MS = 4_000;

    /** Long enough for a message to the app or a short request, and short for a player who returns. */
    static final long SAVE_LIMIT_MS = 1_000;

    /** The end of every save. The rest of the five seconds of a close belongs to the clean-up. */
    static final long SAVE_END_MS = 4_250;

    /** How often the wait asks the host. */
    static final long CHECK_MS = 10;

    private final IntSupplier script;
    private final LongSupplier clock;
    private final Pause pause;

    SaveWait(IntSupplier script, LongSupplier clock, Pause pause) {
        this.script = script;
        this.clock = clock;
        this.pause = pause;
    }

    /**
     * Waits, and returns a line for the log with the times since the player left. An interrupt ends the
     * wait and stays set.
     */
    String run(long leftAt) {
        int state = script.getAsInt();
        long now = clock.getAsLong() - leftAt;
        long heardAt = now;
        boolean heard = state != DEAF;
        long end = heard ? saveEnd(now) : HEAR_LIMIT_MS;
        try {
            while (state != ENDED && now < end) {
                pause.sleep(Math.min(CHECK_MS, end - now));
                state = script.getAsInt();
                now = clock.getAsLong() - leftAt;
                if (!heard && state != DEAF) {
                    heard = true;
                    heardAt = now;
                    end = saveEnd(now);
                }
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
        if (!heard) return "close: the script had not heard of its end after " + now + " ms";
        return "close: the script heard of its end after "
                + heardAt
                + " ms, and its save had "
                + (state == ENDED ? "" : "not ")
                + "ended after "
                + now
                + " ms";
    }

    /** When a save must end that can begin at this time. */
    private static long saveEnd(long heardAt) {
        return Math.min(heardAt + SAVE_LIMIT_MS, SAVE_END_MS);
    }
}
