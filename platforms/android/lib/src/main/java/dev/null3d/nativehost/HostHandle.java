package dev.null3d.nativehost;

/**
 * Guards the address of the native host. It keeps two rules for the calls that use the address.
 *
 * <p>An event, such as a touch or a pause, only queues its work in the native host. Events pass one
 * at a time, in the order of the calls, and never wait for a script, so the UI thread may send them
 * at any time.
 *
 * <p>A script call waits until the JavaScript thread has done its work, which can take as long as a
 * scene load. Script calls wait for each other, so they belong on a worker thread.
 *
 * <p>After close() an event does nothing and a script call returns the caller's answer for a closed
 * host. Android still sends events to a view whose scene has failed.
 */
final class HostHandle {
    /** An event that gives no answer. */
    interface Event {
        void send(long handle);
    }

    /** An event that says whether the native host took it. */
    interface Offer {
        boolean send(long handle);
    }

    /** A call that waits for the JavaScript thread. */
    interface ScriptCall<T, E extends Exception> {
        T run(long handle) throws E;
    }

    /** Held for a whole script call. A thread takes it before the event lock, never after it. */
    private final Object scripts = new Object();

    private long handle;

    HostHandle(long handle) {
        this.handle = handle;
    }

    synchronized void send(Event event) {
        if (handle != 0) event.send(handle);
    }

    /** Returns false when the host is closed. */
    synchronized boolean offer(Offer event) {
        return handle != 0 && event.send(handle);
    }

    /** Runs the call, or returns the given answer when the host is closed. */
    <T, E extends Exception> T runScript(ScriptCall<T, E> call, T closed) throws E {
        synchronized (scripts) {
            final long current = current();
            return current == 0 ? closed : call.run(current);
        }
    }

    /**
     * Sends a last event and turns away every later call. Then it waits for the script call that
     * runs, and destroys the host. Only the first call does this.
     */
    void close(Event last, Event destroy) {
        final long closing;
        synchronized (this) {
            closing = handle;
            if (closing == 0) return;
            try {
                last.send(closing);
            } finally {
                handle = 0;
            }
        }
        synchronized (scripts) {
            destroy.send(closing);
        }
    }

    private synchronized long current() {
        return handle;
    }
}
