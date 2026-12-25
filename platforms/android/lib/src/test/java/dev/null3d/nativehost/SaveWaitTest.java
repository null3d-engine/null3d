package dev.null3d.nativehost;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public final class SaveWaitTest {
    private static final long NEVER = 1_000_000;

    private long now;

    /**
     * Runs the wait for a script that hears of the close and ends its save at these times since the
     * player left. The wait itself begins a little later.
     */
    private String waitFor(long hearsAt, long endsAt) {
        final long leftAt = 70_000;
        now = leftAt + 5;
        return new SaveWait(
                        () -> {
                            if (now >= leftAt + endsAt) return SaveWait.ENDED;
                            return now >= leftAt + hearsAt ? SaveWait.SAVING : SaveWait.DEAF;
                        },
                        () -> now,
                        ms -> now += ms)
                .run(leftAt);
    }

    private static String heard(long at, String saved, long end) {
        return "close: the script heard of its end after "
                + at
                + " ms, and its save had "
                + saved
                + " after "
                + end
                + " ms";
    }

    @Test
    public void aScriptWithNothingToSaveNeedsNoTime() {
        assertEquals(heard(5, "ended", 5), waitFor(0, 0));
    }

    @Test
    public void aSaveEndsTheWait() {
        assertEquals(heard(5, "ended", 505), waitFor(0, 505));
        assertEquals(heard(1_005, "ended", 1_805), waitFor(1_005, 1_805));
        assertEquals(heard(3_955, "ended", 4_155), waitFor(3_955, 4_155));
    }

    @Test
    public void aSaveThatDoesNotEndHoldsTheCloseUpToItsLimit() {
        assertEquals(heard(1_005, "not ended", 2_005), waitFor(1_005, 3_005));
    }

    @Test
    public void aLateSaveLeavesTheCloseTimeToCleanUp() {
        assertEquals(heard(3_605, "not ended", 4_250), waitFor(3_605, 5_605));
        assertEquals(heard(4_000, "ended", 4_210), waitFor(4_000, 4_205));
    }

    @Test
    public void aScriptThatHearsNothingHoldsTheCloseUpToItsLimit() {
        assertEquals(
                "close: the script had not heard of its end after 4000 ms", waitFor(NEVER, NEVER));
    }

    @Test
    public void anInterruptEndsTheWaitAndStaysSet() {
        new SaveWait(
                        () -> SaveWait.DEAF,
                        () -> 0,
                        ms -> {
                            throw new InterruptedException();
                        })
                .run(0);
        assertTrue(Thread.interrupted());
    }
}
