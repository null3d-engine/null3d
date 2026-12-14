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

    private final AssetManager assets;
    private long handle;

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
        final float ratio =
                Float.isFinite(devicePixelRatio) && devicePixelRatio > 0
                        ? devicePixelRatio
                        : metrics.density;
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
    }

    /** Takes a reference to the Android surface for the native window and clears its configuration. */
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

    /** Queues one input event with the control block's kind and fields. */
    public synchronized void sendInput(
            int type, float x, float y, int code, int id, int buttons, int flags, int frame) {
        requireOpen();
        nativeSendInput(handle, type, x, y, code, id, buttons, flags, frame);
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
            int inputCode,
            int inputId,
            int inputButtons,
            int inputFlags,
            int inputFrame) {
        requireOpen();
        return nativeSelfCheckInput(
                handle,
                inputType,
                inputX,
                inputY,
                inputCode,
                inputId,
                inputButtons,
                inputFlags,
                inputFrame);
    }

    /**
     * Checks the paused lifecycle state: the surface and its native handle are gone, and the frame
     * clock delivers no frame while paused. Returns null on success, or the first failure.
     */
    public synchronized String runPlatformPausedCheck() {
        requireOpen();
        return nativePausedCheck(handle);
    }

    @Override
    public synchronized void close() {
        final long current = handle;
        handle = 0;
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
            int code,
            int id,
            int buttons,
            int flags,
            int frame);

    private static native String nativeSelfCheck(long handle);

    private static native String nativeSelfCheckInput(
            long handle,
            int inputType,
            float inputX,
            float inputY,
            int inputCode,
            int inputId,
            int inputButtons,
            int inputFlags,
            int inputFrame);

    private static native String nativePausedCheck(long handle);

    private static native void nativeDestroy(long handle);
}
