package dev.null3d.nativehost;

/**
 * Guards the address of the native host, so that no call uses it after the host is destroyed.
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
    synchronized <T, E extends Exception> T runScript(ScriptCall<T, E> call, T closed) throws E {
        return handle == 0 ? closed : call.run(handle);
    }

    /** Sends a last event, turns away every later call, and destroys the host. Works once. */
    synchronized void close(Event last, Event destroy) {
        if (handle == 0) return;
        final long closing = handle;
        handle = 0;
        last.send(closing);
        destroy.send(closing);
    }
}
