package dev.null3d.nativehost;

import android.content.res.AssetManager;
import android.content.res.Resources;
import android.os.Build;
import android.util.DisplayMetrics;
import android.view.Surface;

import java.io.IOException;

/**
 * The Java side of the shared native host. It owns one AndroidPlatform and JavaScriptCore context
 * for the process. A second NativeHost cannot start after this one is created or closed, because the
 * core keeps its host callbacks for the life of the process.
 */
public final class NativeHost implements AutoCloseable {
    static {
        System.loadLibrary("native_host");
    }

    private long handle;

    public NativeHost(AssetManager assets) {
        if (assets == null) throw new IllegalArgumentException("assets is null");
        final DisplayMetrics metrics = Resources.getSystem().getDisplayMetrics();
        final String userAgent =
                "Mozilla/5.0 (Linux; Android " + Build.VERSION.RELEASE + "; " + Build.MODEL + ") null3D";
        final int cores = Math.max(1, Runtime.getRuntime().availableProcessors());
        handle = nativeCreate(
                assets,
                userAgent,
                cores,
                metrics.density,
                metrics.widthPixels,
                metrics.heightPixels);
        if (handle == 0) throw new IllegalStateException("the null3D native host did not start");
    }

    /** Takes a reference to the Android surface for the native window and clears its configuration. */
    public boolean attachSurface(Surface surface) {
        requireOpen();
        if (surface == null) return false;
        return nativeAttachSurface(handle, surface);
    }

    /** Chooses and applies a surface configuration from the platform's offers. */
    public boolean configureSurface(int width, int height, boolean transparent) {
        requireOpen();
        return nativeConfigureSurface(handle, width, height, transparent);
    }

    public void releaseSurface() {
        requireOpen();
        nativeReleaseSurface(handle);
    }

    public void pause() {
        requireOpen();
        nativePause(handle);
    }

    public void resume() {
        requireOpen();
        nativeResume(handle);
    }

    /** Runs a classic script. Returns null on success, or the error text. */
    public String runScript(String source, String name) {
        requireOpen();
        return nativeRunScript(
                handle, source == null ? "" : source, name == null ? "<script>" : name);
    }

    /** Reads an asset through the Android platform's asset service and runs it as a script. */
    public String runAssetScript(String path) {
        requireOpen();
        return nativeRunAssetScript(handle, path);
    }

    public byte[] readAsset(String path) throws IOException {
        requireOpen();
        return nativeReadAsset(handle, path);
    }

    public byte[] readAssetRange(String path, long offset, long length) throws IOException {
        requireOpen();
        return nativeReadAssetRange(handle, path, offset, length);
    }

    /** Queues one input event with the control block's kind and fields. */
    public void sendInput(
            int type, float x, float y, int code, int id, int buttons, int flags, int frame) {
        requireOpen();
        nativeSendInput(handle, type, x, y, code, id, buttons, flags, frame);
    }

    /**
     * Exercises the native platform services on the device: surface handle and configuration,
     * input queue, Choreographer frame clock, helper thread, asset path checks, and the image and
     * audio stubs. Returns null on success, or the first failure.
     */
    public String runPlatformSelfCheck() {
        requireOpen();
        return nativeSelfCheck(handle);
    }

    @Override
    public void close() {
        final long current = handle;
        handle = 0;
        if (current != 0) nativeDestroy(current);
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
            int screenHeight);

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

    private static native void nativeDestroy(long handle);
}
