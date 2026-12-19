package dev.null3d.nativehost;

import android.content.res.AssetManager;
import android.content.res.Configuration;
import android.content.res.Resources;
import android.os.Build;
import android.util.DisplayMetrics;
import android.view.Surface;

import java.io.IOException;

/**
 * The Java side of the shared native host. It owns one AndroidPlatform and JavaScriptCore context
 * for the process. A second NativeHost cannot start after this one is created or closed, because the
 * core keeps its host callbacks for the life of the process.
 *
 * <p>The host reads the app's files through the given AssetManager, which it keeps until close().
 * The caller must not close that AssetManager while the host is open. Prefer the application
 * context's AssetManager, which lives as long as the process.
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

    private final AssetManager assets;
    private final float devicePixelRatioOverride;
    private final float initialDevicePixelRatio;
    private long handle;
    private int activeViewToken;
    private NativeNetwork network;

    public NativeHost(AssetManager assets) {
        this(assets, 0f);
    }

    /**
     * Starts the host with a device pixel ratio override, such as 1 for a fixed-size capture. A
     * non-positive or non-finite value keeps the display's density.
     */
    public NativeHost(AssetManager assets, float devicePixelRatio) {
        if (assets == null) throw new IllegalArgumentException("assets is null");
        this.assets = assets;
        final DisplayMetrics metrics = Resources.getSystem().getDisplayMetrics();
        final float ratio = DevicePixelRatio.resolve(devicePixelRatio, metrics.density);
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
        handle = nativeCreate(
                assets,
                userAgent,
                cores,
                ratio,
                metrics.widthPixels,
                metrics.heightPixels,
                pointerCoarse,
                prefersReducedMotion,
                colorScheme);
        if (handle == 0) throw new IllegalStateException("the null3D native host did not start");
        final NativeNetwork createdNetwork = new NativeNetwork(handle);
        network = createdNetwork;
        try {
            nativeSetNetworkBridge(handle, createdNetwork);
        } catch (RuntimeException failure) {
            network = null;
            createdNetwork.close();
            nativeDestroy(handle);
            handle = 0;
            throw failure;
        }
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
    public synchronized boolean attachSurface(Surface surface) {
        requireOpen();
        if (surface == null) return false;
        return nativeAttachSurface(handle, surface);
    }

    /** Chooses and applies a surface configuration from the platform's offers. */
    public synchronized boolean configureSurface(int width, int height, boolean transparent) {
        requireOpen();
        return nativeConfigureSurface(handle, width, height, transparent);
    }

    /**
     * Lets go of the window. No graphics call uses the window after this returns. The wait for a call
     * that already runs has a limit of half a second.
     */
    public synchronized void releaseSurface() {
        requireOpen();
        nativeReleaseSurface(handle);
    }

    public synchronized void pause() {
        requireOpen();
        nativePause(handle);
    }

    public synchronized void resume() {
        requireOpen();
        nativeResume(handle);
    }

    /**
     * Mutes or unmutes every sound of the sketch, with a short fade. Call it for the app's own sound
     * button, and when another app takes the audio focus. The choice holds after a script restart.
     */
    public synchronized void setSoundMuted(boolean muted) {
        requireOpen();
        nativeSetSoundMuted(handle, muted);
    }

    /** Starts a fresh script context and scene canvas token. Returns null on success, or the error text. */
    public synchronized String restartScriptContext() {
        requireOpen();
        return nativeRestartScriptContext(handle);
    }

    /**
     * Starts the built sketch entry asynchronously on the host loop. Returns false when the task
     * could not be posted; the result arrives later through the view's UI bridge.
     */
    public synchronized boolean startSketch(
            int token, String entry, String urlOptions, String preset, boolean input) {
        return startSketch(token, entry, urlOptions, preset, input, "");
    }

    /** Starts the sketch and runs an optional asset script instead of the built-in start call. */
    public synchronized boolean startSketch(
            int token,
            String entry,
            String urlOptions,
            String preset,
            boolean input,
            String startScript) {
        requireOpen();
        if (token < 0) throw new IllegalArgumentException("the start token must be non-negative");
        return nativeStartSketch(
                handle,
                token,
                entry == null ? "" : entry,
                urlOptions == null ? "" : urlOptions,
                preset == null ? "" : preset,
                input,
                startScript == null ? "" : startScript);
    }

    /** Runs a classic script. Returns null on success, or the error text. */
    public synchronized String runScript(String source, String name) {
        requireOpen();
        return nativeRunScript(
                handle, source == null ? "" : source, name == null ? "<script>" : name);
    }

    /** Reads an asset through the Android platform's asset service and runs it as a script. */
    public synchronized String runAssetScript(String path) {
        requireOpen();
        return nativeRunAssetScript(handle, path);
    }

    public synchronized byte[] readAsset(String path) throws IOException {
        requireOpen();
        return nativeReadAsset(handle, path);
    }

    public synchronized byte[] readAssetRange(String path, long offset, long length) throws IOException {
        requireOpen();
        return nativeReadAssetRange(handle, path, offset, length);
    }

    /** Queues one test input event with the control block's kind and pointer fields. */
    public synchronized void sendInput(
            int type,
            float x,
            float y,
            int button,
            int pointerId,
            int buttons,
            int modifiers) {
        requireOpen();
        nativeSendInput(handle, type, x, y, button, pointerId, buttons, modifiers);
    }

    /** Queues one scene input event from the Android view producer. */
    public synchronized void sendInputEvent(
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
    public synchronized void sendInputEvent(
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
        requireOpen();
        nativeSendInputEvent(
                handle,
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
                movementY);
    }

    /** Reports a pointer capture change made outside a lock request, such as focus loss. */
    public synchronized void sendPointerLockChange(boolean locked) {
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
    public synchronized void setPointerLockHandler(PointerLockHandler handler) {
        requireOpen();
        nativeSetPointerLockHandler(handle, handler);
    }

    /** Settles a pointer capture request started by the registered handler. */
    public synchronized void finishPointerLock(long requestId, boolean ok, String reason) {
        requireOpen();
        nativeFinishPointerLock(handle, requestId, ok, reason == null ? "" : reason);
    }

    /** Registers the UI bridge that receives messages and label frames from JavaScript. */
    public synchronized void setUiBridge(NativeUiBridge bridge) {
        requireOpen();
        nativeSetUiBridge(handle, bridge);
    }

    /** Sends one validated UI message from native code to the sketch's UI bridge. */
    public synchronized void sendUiMessage(String name, String json) {
        sendUiMessage(activeViewToken, name, json);
    }

    /** Sends one UI message tagged with the view token that queued it. */
    public synchronized void sendUiMessage(int viewToken, String name, String json) {
        requireOpen();
        if (viewToken < 0) throw new IllegalArgumentException("the view token must be non-negative");
        nativeSendUiMessage(
                handle,
                viewToken,
                name == null ? "" : name,
                json == null ? "" : json);
    }

    /**
     * Posts one label bind command to the JavaScript label presenter. Returns false when the host
     * rejects the command, such as a full early queue or a stale view token.
     */
    public synchronized boolean emitLabelBinding(
            int viewToken, int bindingHandle, int bindingEpoch, int op, String id) {
        requireOpen();
        return nativeEmitLabelBinding(
                handle,
                viewToken,
                bindingHandle,
                bindingEpoch,
                op,
                id == null ? "" : id);
    }

    /** Counts an invalid UI message in host.ui.stats(). */
    public synchronized void recordUiMessageError() {
        if (handle == 0) return;
        nativeRecordUiMessageError(handle);
    }

    /** Counts sketch messages dropped because no native listener was attached. */
    public synchronized void recordMessageDroppedPreStart(int count) {
        if (handle == 0 || count <= 0) return;
        nativeRecordMessageDroppedPreStart(handle, count);
    }

    /** Counts a label frame that the Java parser rejected. */
    public synchronized void recordLabelMalformed(int count) {
        if (handle == 0 || count <= 0) return;
        nativeRecordLabelMalformed(handle, count);
    }

    /** Counts labels hidden because their plane crosses behind the camera. */
    public synchronized void recordLabelCrossingHidden(int count) {
        if (handle == 0 || count <= 0) return;
        nativeRecordLabelCrossingHidden(handle, count);
    }

    /** Counts snapshots dropped as stale by the UI label sink. */
    public synchronized void recordLabelStaleDropped(int count) {
        if (handle == 0 || count <= 0) return;
        nativeRecordLabelStaleDropped(handle, count);
    }

    /** Counts snapshots replaced by a newer pending snapshot before UI application. */
    public synchronized void recordLabelSnapshotsDropped(int count) {
        if (handle == 0 || count <= 0) return;
        nativeRecordLabelSnapshotsDropped(handle, count);
    }

    /** Counts a label bind rejected because the view reached its binding limit. */
    public synchronized void recordLabelBindingCapacityDropped(int count) {
        if (handle == 0 || count <= 0) return;
        nativeRecordLabelBindingCapacityDropped(handle, count);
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
    public synchronized String runPlatformSelfCheck() {
        requireOpen();
        return nativeSelfCheck(handle);
    }

    /** Runs the platform self check after checking one queued Java input event. */
    public synchronized String runPlatformSelfCheck(
            int inputType,
            float inputX,
            float inputY,
            int inputButton,
            int inputPointerId,
            int inputButtons,
            int inputModifiers) {
        requireOpen();
        return nativeSelfCheckInput(
                handle,
                inputType,
                inputX,
                inputY,
                inputButton,
                inputPointerId,
                inputButtons,
                inputModifiers);
    }

    /** Reports the attached scene view's metrics, in CSS pixels. */
    public synchronized void setViewMetrics(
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
        requireOpen();
        activeViewToken = viewToken > 0 ? viewToken : 0;
        nativeSetViewMetrics(
                handle,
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
                focused);
    }

    /** Sends one lifecycle event to the view and engine observers. */
    public synchronized void emitLifecycle(int event) {
        requireOpen();
        nativeEmitLifecycle(handle, event);
    }

    /** Stores one gamepad slot snapshot, with 17 buttons and 4 axes. */
    public synchronized void setGamepad(
            int slot, boolean connected, float[] buttons, float[] axes) {
        requireOpen();
        nativeSetGamepad(handle, slot, connected, buttons, axes);
    }

    /** Wakes gamepad observers after a connect, disconnect or poll change. */
    public synchronized void emitGamepadChange() {
        requireOpen();
        nativeEmitGamepadChange(handle);
    }

    /**
     * Checks the paused lifecycle state: the window stays attached, and the frame clock delivers no
     * frame while paused. Returns null on success, or the first failure.
     */
    public synchronized String runPlatformPausedCheck() {
        requireOpen();
        return nativePausedCheck(handle);
    }

    /**
     * Checks that a frame callback posted before a pause is discarded after a quick resume.
     * Returns null on success, or the first failure.
     */
    public synchronized String runPlatformPauseRaceCheck() {
        requireOpen();
        return nativePauseRaceCheck(handle);
    }

    @Override
    public synchronized void close() {
        final long current = handle;
        handle = 0;
        final NativeNetwork closing = network;
        network = null;
        if (closing != null) closing.close();
        if (current != 0) nativeDestroy(current);
        // assets stays strongly referenced until the native host has released it.
    }

    private void requireOpen() {
        if (handle == 0) throw new IllegalStateException("the native host is closed");
    }

    private static native long nativeCreate(
            AssetManager assets,
            String userAgent,
            int hardwareConcurrency,
            float devicePixelRatio,
            int screenWidth,
            int screenHeight,
            boolean pointerCoarse,
            boolean prefersReducedMotion,
            String colorScheme);

    private static native boolean nativeAttachSurface(long handle, Surface surface);

    private static native boolean nativeConfigureSurface(
            long handle, int width, int height, boolean transparent);

    private static native void nativeReleaseSurface(long handle);

    private static native void nativePause(long handle);

    private static native void nativeResume(long handle);

    private static native void nativeSetSoundMuted(long handle, boolean muted);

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

    private static native void nativeSetNetworkBridge(long handle, NativeNetwork network);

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
