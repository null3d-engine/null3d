package dev.null3d.nativehost;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.junit.Test;

public final class HostHandleTest {
    private static final long ADDRESS = 41;

    private final List<String> calls = new ArrayList<>();
    private final HostHandle handle = new HostHandle(ADDRESS);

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

    private void close() {
        handle.close(open -> calls.add("release"), open -> calls.add("destroy"));
    }
}
