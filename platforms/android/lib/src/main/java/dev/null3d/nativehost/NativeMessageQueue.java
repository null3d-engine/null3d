package dev.null3d.nativehost;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

/**
 * Listener and pending-message state for one scene view. Messages from the sketch wait in a
 * bounded FIFO until the first native listener attaches, then later listeners receive only live
 * messages. All calls run on the UI thread.
 */
public final class NativeMessageQueue {
    public static final int MAX_PENDING = 256;

    public interface Listener {
        void onMessage(String name, String json);
    }

    private static final class Registration {
        final Listener listener;
        boolean active = true;

        Registration(Listener listener) {
            this.listener = listener;
        }
    }

    private final int capacity;
    private final List<Registration> listeners = new ArrayList<>();
    private final ArrayDeque<String[]> pending = new ArrayDeque<>();

    public NativeMessageQueue() {
        this(MAX_PENDING);
    }

    public NativeMessageQueue(int capacity) {
        if (capacity <= 0) throw new IllegalArgumentException("the message queue capacity must be positive");
        this.capacity = capacity;
    }

    /** Adds an independent listener; the first listener receives any queued messages in order. */
    public Runnable addListener(Listener listener) {
        if (listener == null) throw new IllegalArgumentException("a message listener is required");
        final boolean first = listeners.isEmpty();
        final Registration registration = new Registration(listener);
        listeners.add(registration);
        if (first) flushTo(listener);
        return () -> {
            if (!registration.active) return;
            registration.active = false;
            listeners.remove(registration);
        };
    }

    /** Replaces every previous listener; queued messages go to the replacement. */
    public Runnable setListener(Listener listener) {
        for (Registration registration : listeners) registration.active = false;
        listeners.clear();
        if (listener == null) return () -> {};
        final Registration registration = new Registration(listener);
        listeners.add(registration);
        flushTo(listener);
        return () -> {
            if (!registration.active) return;
            registration.active = false;
            listeners.remove(registration);
        };
    }

    /**
     * Delivers one validated sketch message to each live listener, or queues it while no listener
     * exists. Returns true when the oldest queued message was dropped to make room.
     */
    public boolean deliver(String name, String json) {
        boolean dropped = false;
        if (listeners.isEmpty()) {
            if (pending.size() >= capacity) {
                pending.removeFirst();
                dropped = true;
            }
            pending.addLast(new String[] {name, json});
            return dropped;
        }
        for (Registration registration : new ArrayList<>(listeners)) {
            if (registration.active) registration.listener.onMessage(name, json);
        }
        return false;
    }

    /** Clears all listeners and queued messages and returns the number of queued messages dropped. */
    public int clear() {
        for (Registration registration : listeners) registration.active = false;
        listeners.clear();
        final int dropped = pending.size();
        pending.clear();
        return dropped;
    }

    public int listenerCount() {
        return listeners.size();
    }

    public int pendingCount() {
        return pending.size();
    }

    private void flushTo(Listener listener) {
        while (!pending.isEmpty()) {
            final String[] message = pending.removeFirst();
            listener.onMessage(message[0], message[1]);
        }
    }
}
