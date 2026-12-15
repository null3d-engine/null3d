package dev.null3d.nativehost;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.List;
import org.junit.Test;

public final class NativeMessageQueueTest {
    @Test
    public void queuesBeforeTheFirstListenerAndDeliversInOrder() {
        final NativeMessageQueue queue = new NativeMessageQueue(3);
        assertFalse(queue.deliver("one", "1"));
        assertFalse(queue.deliver("two", "2"));
        assertEquals(2, queue.pendingCount());
        final List<String> seen = new ArrayList<>();
        final Runnable off = queue.addListener((name, json) -> seen.add(name + "=" + json));
        assertEquals(2, seen.size());
        assertEquals("one=1", seen.get(0));
        assertEquals("two=2", seen.get(1));
        assertEquals(0, queue.pendingCount());
        assertFalse(queue.deliver("three", "3"));
        assertEquals("three=3", seen.get(2));
        off.run();
        off.run();
        assertEquals(0, queue.listenerCount());
        assertFalse(queue.deliver("four", "4"));
        assertEquals(1, queue.pendingCount());
    }

    @Test
    public void laterListenersReceiveOnlyLiveMessages() {
        final NativeMessageQueue queue = new NativeMessageQueue();
        queue.deliver("early", "0");
        final List<String> first = new ArrayList<>();
        final List<String> second = new ArrayList<>();
        queue.addListener((name, json) -> first.add(name + "=" + json));
        queue.addListener((name, json) -> second.add(name + "=" + json));
        assertEquals(List.of("early=0"), first);
        assertEquals(0, second.size());
        queue.deliver("live", "1");
        assertEquals(List.of("early=0", "live=1"), first);
        assertEquals(List.of("live=1"), second);
    }

    @Test
    public void dropsTheOldestMessageOnOverflowAndCountsIt() {
        final NativeMessageQueue queue = new NativeMessageQueue(3);
        for (int i = 1; i <= 5; i++) {
            final boolean dropped = queue.deliver("n", Integer.toString(i));
            assertEquals(i > 3, dropped);
        }
        assertEquals(3, queue.pendingCount());
        final List<String> seen = new ArrayList<>();
        queue.addListener((name, json) -> seen.add(json));
        assertEquals(List.of("3", "4", "5"), seen);
    }

    @Test
    public void replacesListenersAndClearsPendingState() {
        final NativeMessageQueue queue = new NativeMessageQueue();
        queue.deliver("a", "1");
        final List<String> old = new ArrayList<>();
        final Runnable oldOff = queue.addListener((name, json) -> old.add(json));
        assertEquals(1, old.size());
        final List<String> replaced = new ArrayList<>();
        final Runnable newOff = queue.setListener((name, json) -> replaced.add(json));
        final List<String> live = new ArrayList<>();
        queue.addListener((name, json) -> live.add(json));
        final Runnable secondOff = queue.setListener((name, json) -> live.add("second:" + name));
        queue.deliver("b", "2");
        assertEquals(0, replaced.size());
        assertEquals(1, old.size());
        assertEquals(List.of("second:b"), live);
        oldOff.run();
        newOff.run();
        secondOff.run();
        assertFalse(queue.deliver("c", "3"));
        assertEquals(1, queue.pendingCount());
        assertEquals(1, queue.clear());
        assertEquals(0, queue.listenerCount());
        assertEquals(0, queue.pendingCount());
        assertFalse(queue.deliver("d", "4"));
        assertTrue(queue.pendingCount() == 1);
    }
}
