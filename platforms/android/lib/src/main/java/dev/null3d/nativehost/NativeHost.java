package dev.null3d.nativehost;

import android.app.ActivityManager;
import android.content.Context;
import android.content.res.AssetManager;
import android.content.res.Configuration;
import android.content.res.Resources;
import android.hardware.display.DisplayManager;
import android.os.Build;
import android.os.Looper;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.Display;
import android.view.Surface;

import java.io.IOException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.IntSupplier;

/**
 * The Java side of the shared native host. It owns one AndroidPlatform and one JavaScriptCore
 * context. A process holds one open host at a time and may open a new one after each close, so a
 * player can leave a game and open it again.
 *
 * <p>The constructor waits for the host that came before to close, because Android can create a new
 * activity before it destroys the old one. It waits for as long as that host closes, and for up to 15
 * seconds when nothing closes it. It belongs on a worker thread. An interrupt of that thread ends the
 * wait, for a player who leaves before the game has opened. On the UI thread, which must be free to
 * close the old host, the constructor throws at once when a host is still open.
 *
 * <p>The host reads the app's files through the application's AssetManager, which it keeps until
 * close() and which lives as long as the process. When the constructor gives an asset directory, a
 * file under that directory shadows the package's asset of the same path, so a development run can
 * push a new sketch without installing the app again.
 *
 * <p>The UI thread may send surface, pause, input, view, message and sound calls at any time. They
 * only queue their work, keep their order, and do nothing after close(). A call that runs a script,
 * restarts the script context, reads an asset or checks the platform waits for the JavaScript
 * thread, so it belongs on a worker thread. After close() it returns an error text, or throws an
 * IOException for a read. {@link HostHandle} keeps these rules.
 */
public final class NativeHost implements AutoCloseable {
    static {
        System.loadLibrary("native_host");
    }

    /** Receives pointer capture requests from the host and settles them on the UI thread. */
    public interface PointerLockHandler {
        /** Returns false when the view could not post the request to its UI thread. */
        boolean onPointerLockRequest(boolean locked, boolean unadjustedMovement, long requestId);
    }

    /** Lifecycle event kinds that the native host accepts from the view or activity. */
    public static final int LIFECYCLE_HIDDEN = 0;
    public static final int LIFECYCLE_SHOWN = 1;
    public static final int LIFECYCLE_SURFACE_LOST = 2;
    public static final int LIFECYCLE_SURFACE_RESTORED = 3;
    public static final int LIFECYCLE_MEMORY_WARNING = 4;
    public static final int LIFECYCLE_FOCUS_LOST = 5;
    public static final int LIFECYCLE_FOCUS_GAINED = 6;

    /** The script is about to end. Only the host itself sends this. */
    private static final int LIFECYCLE_CLOSING = 7;

    private static final String CLOSED = "the native host is closed";

    private static final String TAG = "null3d";
    /** Covers the ten seconds after which Android can destroy an activity, and a close after that. */
    private static final long PLACE_LIMIT_MS = 15_000;
    /** The time that a close should take at most. */
    private static final long CLOSE_LIMIT_MS = 5_000;
    private static final HostPlace PLACE = new HostPlace(CLOSE_LIMIT_MS, line -> Log.e(TAG, line));

    private final AssetManager assets;
    private final AtomicBoolean closing = new AtomicBoolean();
    private final AtomicLong leftAt = new AtomicLong();
    private final float devicePixelRatioOverride;
    private final float initialDevicePixelRatio;
    private final HostHandle handle;
    /** The app's network client, or null when the app packages no OkHttp. */
    private final Object network;
    private volatile int activeViewToken;

    public NativeHost(Context context) {
        this(context, 0f, null);
    }

    /**
     * Starts the host with a device pixel ratio override, such as 1 for a fixed-size capture. A
     * non-positive or non-finite value keeps the display's density.
     */
    public NativeHost(Context context, float devicePixelRatio) {
        this(context, devicePixelRatio, null);
    }

    /**
     * Starts the host with a directory that can shadow app assets, for a development build that
     * pushes a new sketch without installing the app again. A null or empty directory reads assets
     * from the package alone.
     */
    public NativeHost(Context context, String assetDirectory) {
        this(context, 0f, assetDirectory);
    }

    /** Starts the host with a pixel ratio override and an optional asset directory. */
    public NativeHost(Context context, float devicePixelRatio, String assetDirectory) {
        if (context == null) throw new IllegalArgumentException("context is null");
        final Context application = context.getApplicationContext();
        this.assets = application.getAssets();
        final DisplayMetrics metrics = displayMetrics(application);
        final float density = Resources.getSystem().getDisplayMetrics().density;
        final float ratio = DevicePixelRatio.resolve(devicePixelRatio, density);
        this.devicePixelRatioOverride = devicePixelRatio;
        this.initialDevicePixelRatio = ratio;
        final String userAgent =
                "Mozilla/5.0 (Linux; Android " + Build.VERSION.RELEASE + "; " + Build.MODEL + ") null3D";
        final int cores = Math.max(1, Runtime.getRuntime().availableProcessors());
        final Configuration configuration = Resources.getSystem().getConfiguration();
        final boolean pointerCoarse = configuration.touchscreen != Configuration.TOUCHSCREEN_NOTOUCH;
        final boolean prefersReducedMotion = false;
        final String colorScheme =
                (configuration.uiMode & Configuration.UI_MODE_NIGHT_MASK) ==
                                Configuration.UI_MODE_NIGHT_YES
                        ? "dark"
                        : "light";
        PLACE.take(Looper.getMainLooper().isCurrentThread() ? 0 : PLACE_LIMIT_MS);
        long created = 0;
        final SavedGames.Folders savedGames = SavedGames.folders(application);
        try {
            created = nativeCreate(
                    assets,
                    userAgent,
                    cores,
                    ratio,
                    ScreenFacts.cssPixels(metrics.widthPixels, metrics.density),
                    ScreenFacts.cssPixels(metrics.heightPixels, metrics.density),
                    ScreenFacts.deviceMemoryGb(totalMemoryBytes(application)),
                    pointerCoarse,
                    prefersReducedMotion,
                    colorScheme,
                    ShaderStore.mode(),
                    ShaderStore.folder(application),
                    application.getNoBackupFilesDir().getAbsolutePath(),
                    savedGames.values,
                    savedGames.scratch,
                    Build.FINGERPRINT,
                    assetDirectory == null ? "" : assetDirectory,
                    ShaderStore.processRecords(application));
        } finally {
            if (created == 0) PLACE.leave();
        }
        if (created == 0) throw new IllegalStateException("the null3D native host did not start");
        handle = new HostHandle(created);
        network = openNetwork(created);
        if (network != null) {
            try {
                nativeSetNetworkBridge(created, network);
            } catch (RuntimeException failure) {
                close();
                throw failure;
            }
        }
    }

    /**
     * Opens the app's network client when it packages OkHttp, and returns null when it does not.
     * NativeHost names no OkHttp or NativeNetwork type, so an offline app starts without them.
     */
    private static Object openNetwork(long handle) {
        try {
            final Class<?> type = Class.forName("dev.null3d.nativehost.NativeNetwork");
            return type.getConstructor(long.class).newInstance(handle);
        } catch (ReflectiveOperationException | LinkageError absent) {
            Log.i(TAG, "network is not available in this app: " + absent);
            return null;
        }
    }

    /** Closes the network client if the app has one. */
    private static void closeNetwork(Object network) {
        if (network == null) return;
        try {
            network.getClass().getMethod("close").invoke(network);
        } catch (ReflectiveOperationException | LinkageError failure) {
            Log.w(TAG, "closing the network failed", failure);
        }
    }

    /** The whole display, with the space that the system bars take, as `screen` covers it. */
    @SuppressWarnings("deprecation")
    private static DisplayMetrics displayMetrics(Context application) {
        final DisplayManager displays = application.getSystemService(DisplayManager.class);
        final Display display = displays == null ? null : displays.getDisplay(Display.DEFAULT_DISPLAY);
        if (display == null) return Resources.getSystem().getDisplayMetrics();
        final DisplayMetrics metrics = new DisplayMetrics();
        display.getRealMetrics(metrics);
        return metrics;
    }

    /** The phone's memory in bytes, or 0 when the system does not say. */
    private static long totalMemoryBytes(Context application) {
        final ActivityManager activities = application.getSystemService(ActivityManager.class);
        if (activities == null) return 0;
        final ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
        activities.getMemoryInfo(memory);
        return memory.totalMem;
    }

    /** True when the host uses a fixed pixel ratio instead of the display density. */
    public boolean hasDevicePixelRatioOverride() {
        return Float.isFinite(devicePixelRatioOverride) && devicePixelRatioOverride > 0f;
    }

    /** The device pixel ratio for the current display or the fixed override. */
    public float devicePixelRatio() {
        if (Float.isFinite(devicePixelRatioOverride) && devicePixelRatioOverride > 0f) {
            return devicePixelRatioOverride;
        }
        final float density = Resources.getSystem().getDisplayMetrics().density;
        if (Float.isFinite(density) && density > 0f) return density;
        return initialDevicePixelRatio > 0f && Float.isFinite(initialDevicePixelRatio)
                ? initialDevicePixelRatio
                : 1f;
    }

    /**
     * Takes a reference to the Android surface for the native window. The surface that is already
     * attached keeps its configuration. The window stays through a pause, so the caller must call
     * releaseSurface() from surfaceDestroyed().
     */
    public boolean attachSurface(Surface surface) {
        if (surface == null) return false;
        return handle.offer(open -> nativeAttachSurface(open, surface));
    }

    /** Chooses and applies a surface configuration from the platform's offers. */
    public boolean configureSurface(int width, int height, boolean transparent) {
        return handle.offer(open -> nativeConfigureSurface(open, width, height, transparent));
    }

    /**
     * Lets go of the window at once. No graphics call starts on the old window after this returns. A
     * call that already runs keeps its own reference to the window until it ends, and the reference
     * that the platform holds goes then. The caller does not wait.
     */
    public void releaseSurface() {
        handle.send(open -> nativeReleaseSurface(open));
    }

    public void pause() {
        handle.send(open -> nativePause(open));
    }

    public void resume() {
        handle.send(open -> nativeResume(open));
    }

    /** Tells the host that the app's window is out of sight, so the system may stop the app soon. */
    void leftScreen() {
        handle.send(open -> nativeLeftScreen(open));
    }

    /**
     * Mutes or unmutes every sound of the sketch, with a short fade. Call it for the app's own sound
     * button, and when another app takes the audio focus. The choice holds after a script restart.
     */
    public void setSoundMuted(boolean muted) {
        handle.send(open -> nativeSetSoundMuted(open, muted));
    }

    /**
     * Starts a fresh script context and scene canvas token. Returns null on success, or the error
     * text. The old script first has the same time to save as in {@link #close}. Then it is broken off at
     * its next call into the host.
     */
    public String restartScriptContext() {
        final long start = SystemClock.elapsedRealtime();
        tellOfTheEnd(false);
        letScriptSave(start);
        handle.send(open -> nativeEndScripts(open));
        return handle.runScript(open -> nativeRestartScriptContext(open), CLOSED);
    }

    /**
     * Starts the built sketch entry asynchronously on the host loop. Returns false when the task
     * could not be posted; the result arrives later through the view's UI bridge.
     */
    public boolean startSketch(
            int token, String entry, String urlOptions, String preset, boolean input) {
        return startSketch(token, entry, urlOptions, preset, input, "");
    }

    /** Starts the sketch and runs an optional asset script instead of the built-in start call. */
    public boolean startSketch(
            int token,
            String entry,
            String urlOptions,
            String preset,
            boolean input,
            String startScript) {
        if (token < 0) throw new IllegalArgumentException("the start token must be non-negative");
        return handle.offer(
                open -> nativeStartSketch(
                        open,
                        token,
                        entry == null ? "" : entry,
                        urlOptions == null ? "" : urlOptions,
                        preset == null ? "" : preset,
                        input,
                        startScript == null ? "" : startScript));
    }

    /** Runs a classic script. Returns null on success, or the error text. */
    public String runScript(String source, String name) {
        return handle.runScript(
                open -> nativeRunScript(
                        open,
                        source == null ? "" : source,
                        name == null ? "<script>" : name),
                CLOSED);
    }

    /** Reads an asset through the Android platform's asset service and runs it as a script. */
    public String runAssetScript(String path) {
        return handle.runScript(open -> nativeRunAssetScript(open, path), CLOSED);
    }

    public byte[] readAsset(String path) throws IOException {
        return requireRead(handle.runScript(open -> nativeReadAsset(open, path), null));
    }

    public byte[] readAssetRange(String path, long offset, long length) throws IOException {
        return requireRead(
                handle.runScript(
                        open -> nativeReadAssetRange(open, path, offset, length), null));
    }

    /** Queues one test input event with the control block's kind and pointer fields. */
    public void sendInput(
            int type,
            float x,
            float y,
            int button,
            int pointerId,
            int buttons,
            int modifiers) {
        handle.send(
                open -> nativeSendInput(open, type, x, y, button, pointerId, buttons, modifiers));
    }

    /** Queues one scene input event from the Android view producer. */
    public void sendInputEvent(
            int type,
            float x,
            float y,
            int pointerId,
            int button,
            int buttons,
            int modifiers,
            int pointerKind,
            boolean primary,
            boolean locked,
            String key,
            boolean repeat,
            float wheelX,
            float wheelY) {
        sendInputEvent(
                type,
                x,
                y,
                pointerId,
                button,
                buttons,
                modifiers,
                pointerKind,
                primary,
                locked,
                key,
                repeat,
                wheelX,
                wheelY,
                0f,
                0f);
    }

    /** Queues one scene input event with pointer movement for a captured pointer. */
    public void sendInputEvent(
            int type,
            float x,
            float y,
            int pointerId,
            int button,
            int buttons,
            int modifiers,
            int pointerKind,
            boolean primary,
            boolean locked,
            String key,
            boolean repeat,
            float wheelX,
            float wheelY,
            float movementX,
            float movementY) {
        handle.send(
                open -> nativeSendInputEvent(
                        open,
                        type,
                        x,
                        y,
                        pointerId,
                        button,
                        buttons,
                        modifiers,
                        pointerKind,
                        primary,
                        locked,
                        key == null ? "" : key,
                        repeat,
                        wheelX,
                        wheelY,
                        movementX,
                        movementY));
    }

    /** Reports a pointer capture change made outside a lock request, such as focus loss. */
    public void sendPointerLockChange(boolean locked) {
        sendInputEvent(
                10,
                0f,
                0f,
                0,
                0,
                0,
                0,
                0,
                false,
                locked,
                "",
                false,
                0f,
                0f,
                0f,
                0f);
    }

    /**
     * Registers the view that answers pointer capture requests. The handler is called from a host
     * thread and must post work to the UI thread, then call finishPointerLock.
     */
    public void setPointerLockHandler(PointerLockHandler handler) {
        handle.send(open -> nativeSetPointerLockHandler(open, handler));
    }

    /** Settles a pointer capture request started by the registered handler. */
    public void finishPointerLock(long requestId, boolean ok, String reason) {
        handle.send(
                open -> nativeFinishPointerLock(open, requestId, ok, reason == null ? "" : reason));
    }

    /** Registers the UI bridge that receives messages and label frames from JavaScript. */
    public void setUiBridge(NativeUiBridge bridge) {
        handle.send(open -> nativeSetUiBridge(open, bridge));
    }

    /** Sends one validated UI message from native code to the sketch's UI bridge. */
    public void sendUiMessage(String name, String json) {
        sendUiMessage(activeViewToken, name, json);
    }

    /** Sends one UI message tagged with the view token that queued it. */
    public void sendUiMessage(int viewToken, String name, String json) {
        if (viewToken < 0) throw new IllegalArgumentException("the view token must be non-negative");
        handle.send(
                open -> nativeSendUiMessage(
                        open,
                        viewToken,
                        name == null ? "" : name,
                        json == null ? "" : json));
    }

    /**
     * Posts one label bind command to the JavaScript label presenter. Returns false when the host
     * rejects the command, such as a full early queue or a stale view token.
     */
    public boolean emitLabelBinding(
            int viewToken, int bindingHandle, int bindingEpoch, int op, String id) {
        return handle.offer(
                open -> nativeEmitLabelBinding(
                        open,
                        viewToken,
                        bindingHandle,
                        bindingEpoch,
                        op,
                        id == null ? "" : id));
    }

    /** Counts an invalid UI message in host.ui.stats(). */
    public void recordUiMessageError() {
        handle.send(open -> nativeRecordUiMessageError(open));
    }

    /** Counts sketch messages dropped because no native listener was attached. */
    public void recordMessageDroppedPreStart(int count) {
        if (count <= 0) return;
        handle.send(open -> nativeRecordMessageDroppedPreStart(open, count));
    }

    /** Counts a label frame that the Java parser rejected. */
    public void recordLabelMalformed(int count) {
        if (count <= 0) return;
        handle.send(open -> nativeRecordLabelMalformed(open, count));
    }

    /** Counts labels hidden because their plane crosses behind the camera. */
    public void recordLabelCrossingHidden(int count) {
        if (count <= 0) return;
        handle.send(open -> nativeRecordLabelCrossingHidden(open, count));
    }

    /** Counts snapshots dropped as stale by the UI label sink. */
    public void recordLabelStaleDropped(int count) {
        if (count <= 0) return;
        handle.send(open -> nativeRecordLabelStaleDropped(open, count));
    }

    /** Counts snapshots replaced by a newer pending snapshot before UI application. */
    public void recordLabelSnapshotsDropped(int count) {
        if (count <= 0) return;
        handle.send(open -> nativeRecordLabelSnapshotsDropped(open, count));
    }

    /** Counts a label bind rejected because the view reached its binding limit. */
    public void recordLabelBindingCapacityDropped(int count) {
        if (count <= 0) return;
        handle.send(open -> nativeRecordLabelBindingCapacityDropped(open, count));
    }

    /** Enables diagnostic timing of label frame copies across the JNI boundary. */
    public static void setLabelFrameTimingEnabled(boolean enabled) {
        nativeSetLabelFrameTiming(enabled);
    }

    /** Clears the accumulated label frame delivery timings and count. */
    public static void resetLabelFrameTiming() {
        nativeResetLabelFrameTiming();
    }

    /**
     * Returns the label frame delivery timings since the last reset, as
     * {count, copyTotalNanos, copyMaxNanos, callTotalNanos, callMaxNanos}.
     */
    public static long[] labelFrameTiming() {
        return nativeLabelFrameTiming();
    }

    /**
     * Exercises the native platform services on the device: surface handle and configuration,
     * input queue, Choreographer frame clock, helper thread, asset path checks, the image
     * decoder and the audio stub. Returns null on success, or the first failure.
     */
    public String runPlatformSelfCheck() {
        return handle.runScript(open -> nativeSelfCheck(open), CLOSED);
    }

    /** Runs the platform self check after checking one queued Java input event. */
    public String runPlatformSelfCheck(
            int inputType,
            float inputX,
            float inputY,
            int inputButton,
            int inputPointerId,
            int inputButtons,
            int inputModifiers) {
        return handle.runScript(
                open -> nativeSelfCheckInput(
                        open,
                        inputType,
                        inputX,
                        inputY,
                        inputButton,
                        inputPointerId,
                        inputButtons,
                        inputModifiers),
                CLOSED);
    }

    /** Reports the attached scene view's metrics, in CSS pixels. */
    public void setViewMetrics(
            int viewToken,
            double width,
            double height,
            double pixelRatio,
            double insetTop,
            double insetRight,
            double insetBottom,
            double insetLeft,
            boolean landscape,
            boolean visible,
            boolean focused) {
        activeViewToken = viewToken > 0 ? viewToken : 0;
        handle.send(
                open -> nativeSetViewMetrics(
                        open,
                        viewToken,
                        width,
                        height,
                        pixelRatio,
                        insetTop,
                        insetRight,
                        insetBottom,
                        insetLeft,
                        landscape,
                        visible,
                        focused));
    }

    /** Sends one lifecycle event to the view and engine observers. */
    public void emitLifecycle(int event) {
        handle.send(open -> nativeEmitLifecycle(open, event));
    }

    /** Stores one gamepad slot snapshot, with 17 buttons and 4 axes. */
    public void setGamepad(
            int slot, boolean connected, float[] buttons, float[] axes) {
        handle.send(open -> nativeSetGamepad(open, slot, connected, buttons, axes));
    }

    /** Wakes gamepad observers after a connect, disconnect or poll change. */
    public void emitGamepadChange() {
        handle.send(open -> nativeEmitGamepadChange(open));
    }

    /**
     * Checks the paused lifecycle state: the window stays attached, and the frame clock delivers no
     * frame while paused. Returns null on success, or the first failure.
     */
    public String runPlatformPausedCheck() {
        return handle.runScript(open -> nativePausedCheck(open), CLOSED);
    }

    /**
     * Checks that a frame callback posted before a pause is discarded after a quick resume.
     * Returns null on success, or the first failure.
     */
    public String runPlatformPauseRaceCheck() {
        return handle.runScript(open -> nativePauseRaceCheck(open), CLOSED);
    }

    /**
     * Says that the player leaves the game, before the close. The clock of the close starts here, the
     * engine stops its own work, and the script hears that it ends. A later host waits until this one has
     * closed. The UI thread may call this. Later calls do nothing.
     */
    void leave() {
        if (!leftAt.compareAndSet(0, SystemClock.elapsedRealtime())) return;
        PLACE.closing();
        tellOfTheEnd(true);
    }

    /** Stops the engine's own work, and lets the script hear that it ends. This waits for nothing. */
    private void tellOfTheEnd(boolean closes) {
        handle.send(open -> nativeLeave(open, closes));
        emitLifecycle(LIFECYCLE_CLOSING);
    }

    /**
     * Lets go of the window, ends the sketch and frees the native host. The script first hears that
     * it ends and can save, as {@link SaveWait} says. Then a script that still runs is broken off at
     * its next call into the host. The wait lasts until then, so call this from a worker thread. The
     * script gets no time to save on the UI thread, or once the calling thread has an interrupt. Later
     * calls do nothing.
     */
    @Override
    public void close() {
        if (!closing.compareAndSet(false, true)) return;
        leave();
        releaseSurface();
        letScriptSave(leftAt.get());
        closeNetwork(network);
        handle.close(
                NativeHost::nativeEndScripts,
                open -> {
                    nativeDestroy(open);
                    PLACE.leave();
                });
        // assets stays strongly referenced until the native host has released it.
    }

    /** Waits until the script has saved, as SaveWait says. The log gives the times since the start. */
    private void letScriptSave(long start) {
        if (Looper.getMainLooper().isCurrentThread()) return;
        final IntSupplier script =
                () -> {
                    final int[] state = {SaveWait.ENDED};
                    handle.send(open -> state[0] = nativeSaveState(open));
                    return state[0];
                };
        Log.i(TAG, new SaveWait(script, SystemClock::elapsedRealtime, Thread::sleep).run(start));
    }

    /** Turns the missing answer of a closed host into the error that callers of a read expect. */
    private static byte[] requireRead(byte[] bytes) throws IOException {
        if (bytes == null) throw new IOException(CLOSED);
        return bytes;
    }

    private static native long nativeCreate(
            AssetManager assets,
            String userAgent,
            int hardwareConcurrency,
            float devicePixelRatio,
            int screenWidth,
            int screenHeight,
            double deviceMemoryGb,
            boolean pointerCoarse,
            boolean prefersReducedMotion,
            String colorScheme,
            int shaderStore,
            String shaderFolder,
            String storageFolder,
            String saveValuesFolder,
            String saveScratchFolder,
            String system,
            String assetDirectory,
            long[] processRecords);

    private static native boolean nativeAttachSurface(long handle, Surface surface);

    private static native boolean nativeConfigureSurface(
            long handle, int width, int height, boolean transparent);

    private static native void nativeReleaseSurface(long handle);

    private static native void nativePause(long handle);

    private static native void nativeResume(long handle);

    private static native void nativeLeftScreen(long handle);

    private static native void nativeSetSoundMuted(long handle, boolean muted);

    private static native int nativeSaveState(long handle);

    private static native void nativeLeave(long handle, boolean closes);

    private static native void nativeEndScripts(long handle);

    private static native String nativeRestartScriptContext(long handle);

    private static native boolean nativeStartSketch(
            long handle,
            int token,
            String entry,
            String urlOptions,
            String preset,
            boolean input,
            String startScript);

    private static native String nativeRunScript(long handle, String source, String name);

    private static native String nativeRunAssetScript(long handle, String path);

    private static native byte[] nativeReadAsset(long handle, String path) throws IOException;

    private static native byte[] nativeReadAssetRange(
            long handle, String path, long offset, long length) throws IOException;

    private static native void nativeSendInput(
            long handle,
            int type,
            float x,
            float y,
            int button,
            int pointerId,
            int buttons,
            int modifiers);

    private static native void nativeSendInputEvent(
            long handle,
            int type,
            float x,
            float y,
            int pointerId,
            int button,
            int buttons,
            int modifiers,
            int pointerKind,
            boolean primary,
            boolean locked,
            String key,
            boolean repeat,
            float wheelX,
            float wheelY,
            float movementX,
            float movementY);

    private static native String nativeSelfCheck(long handle);

    private static native String nativeSelfCheckInput(
            long handle,
            int inputType,
            float inputX,
            float inputY,
            int inputButton,
            int inputPointerId,
            int inputButtons,
            int inputModifiers);

    private static native void nativeSetViewMetrics(
            long handle,
            int viewToken,
            double width,
            double height,
            double pixelRatio,
            double insetTop,
            double insetRight,
            double insetBottom,
            double insetLeft,
            boolean landscape,
            boolean visible,
            boolean focused);

    private static native void nativeEmitLifecycle(long handle, int event);

    private static native void nativeSetGamepad(
            long handle, int slot, boolean connected, float[] buttons, float[] axes);

    private static native void nativeEmitGamepadChange(long handle);

    private static native void nativeSetPointerLockHandler(long handle, PointerLockHandler handler);

    private static native void nativeFinishPointerLock(
            long handle, long requestId, boolean ok, String reason);

    private static native String nativePausedCheck(long handle);
    private static native String nativePauseRaceCheck(long handle);

    private static native void nativeSetLabelFrameTiming(boolean enabled);

    private static native void nativeResetLabelFrameTiming();

    private static native long[] nativeLabelFrameTiming();

    private static native void nativeSetNetworkBridge(long handle, Object network);

    private static native void nativeSetUiBridge(long handle, NativeUiBridge bridge);

    private static native void nativeSendUiMessage(
            long handle, int viewToken, String name, String json);

    private static native boolean nativeEmitLabelBinding(
            long handle,
            int viewToken,
            int bindingHandle,
            int bindingEpoch,
            int op,
            String id);

    private static native void nativeRecordUiMessageError(long handle);

    private static native void nativeRecordMessageDroppedPreStart(long handle, int count);

    private static native void nativeRecordLabelMalformed(long handle, int count);

    private static native void nativeRecordLabelCrossingHidden(long handle, int count);

    private static native void nativeRecordLabelStaleDropped(long handle, int count);

    private static native void nativeRecordLabelSnapshotsDropped(long handle, int count);

    private static native void nativeRecordLabelBindingCapacityDropped(long handle, int count);

    private static native void nativeDestroy(long handle);
}
