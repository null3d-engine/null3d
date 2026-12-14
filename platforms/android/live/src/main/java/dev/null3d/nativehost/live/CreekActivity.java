package dev.null3d.nativehost.live;

import android.app.Activity;
import android.graphics.PixelFormat;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.WindowManager;

import dev.null3d.nativehost.NativeHost;

import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Runs the built Creek sketch in the native host on the window's surface: loads the environment
 * prelude, the sketch script and the boot script, then waits for the engine's first frame or the
 * first error.
 */
public final class CreekActivity extends Activity implements SurfaceHolder.Callback {
    private static final String TAG = "Null3DCreek";
    private static final long FRAME_TIMEOUT_MS = 240_000;
    private static final AtomicBoolean STARTED = new AtomicBoolean();

    private final Handler handler = new Handler(Looper.getMainLooper());
    private Surface pendingSurface;
    private int pendingWidth;
    private int pendingHeight;
    private final Runnable startLive = this::startPendingLive;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        SurfaceView view = new SurfaceView(this);
        view.getHolder().setFormat(PixelFormat.RGBA_8888);
        view.getHolder().addCallback(this);
        setContentView(view);
        Log.i(TAG, "NULL3D_CREEK_START");
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {}

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        if (width <= 0 || height <= 0) return;
        pendingSurface = holder.getSurface();
        pendingWidth = width;
        pendingHeight = height;
        handler.removeCallbacks(startLive);
        handler.postDelayed(startLive, 400);
    }

    private void startPendingLive() {
        final Surface surface = pendingSurface;
        final int width = pendingWidth;
        final int height = pendingHeight;
        if (surface == null || width <= 0 || height <= 0 || !surface.isValid()) return;
        if (!STARTED.compareAndSet(false, true)) return;
        new Thread(() -> runLive(surface, width, height), "null3d-live").start();
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {}

    private void runLive(Surface surface, int width, int height) {
        NativeHost host = null;
        try {
            host = new NativeHost(getApplicationContext().getAssets());
            check(host.attachSurface(surface), "attachSurface failed");
            check(host.configureSurface(width, height, false), "configureSurface failed");
            String error = host.runScript(
                    "globalThis.__creekSurface = { width: " + width + ", height: " + height + " };",
                    "creek-surface.js");
            check(error == null, "the surface size script failed: " + error);

            error = host.runAssetScript("prelude.js");
            check(error == null, "the prelude failed: " + error);
            Log.i(TAG, "NULL3D_CREEK_PRELUDE_OK");

            error = host.runAssetScript("sketch.js");
            check(error == null, "the sketch script failed: " + error);
            Log.i(TAG, "NULL3D_CREEK_SKETCH_SCRIPT_OK");

            error = host.runAssetScript("boot.js");
            check(error == null, "the boot script failed: " + error);
            Log.i(TAG, "NULL3D_CREEK_BOOT_SCRIPT_OK");

            waitForResult(host, FRAME_TIMEOUT_MS);
            Log.i(TAG, "NULL3D_CREEK_FRAME_OK width=" + width + " height=" + height);
        } catch (Throwable failure) {
            Log.e(TAG, "NULL3D_CREEK_FAIL: " + Log.getStackTraceString(failure));
        } finally {
            if (host != null) host.close();
        }
    }

    private static void waitForResult(NativeHost host, long timeoutMs)
            throws InterruptedException {
        final long deadline = System.currentTimeMillis() + timeoutMs;
        final String script =
                "if (globalThis.__creekError) throw new Error('CREEKERR: ' + globalThis.__creekError);\n"
                        + "if (globalThis.__creekReady !== true) throw new Error('PENDING');";
        String error = "pending";
        while (System.currentTimeMillis() < deadline) {
            error = host.runScript(script, "creek-wait.js");
            if (error == null) return;
            if (error.contains("CREEKERR:")) {
                throw new IllegalStateException("the page reported: " + error);
            }
            if (!error.contains("PENDING")) {
                throw new IllegalStateException("the wait check failed: " + error);
            }
            Thread.sleep(50);
        }
        throw new IllegalStateException("Creek drew no first frame within the timeout: " + error);
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new IllegalStateException(message);
    }
}
