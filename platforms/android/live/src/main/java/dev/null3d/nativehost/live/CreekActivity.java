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
 * Runs the built Creek sketch in the native host on the window's surface. The shared native page
 * bootstrap runs as the sketch script loads. The activity forwards surface and lifecycle changes to
 * the host, waits for the first frame and then for the garden and plant loads to settle, and leaves
 * the running engine alive until the activity is destroyed.
 */
public final class CreekActivity extends Activity implements SurfaceHolder.Callback {
    private static final String TAG = "Null3DCreek";
    private static final long FIRST_FRAME_TIMEOUT_MS = 300_000;
    private static final long SETTLED_TIMEOUT_MS = 600_000;
    private static final AtomicBoolean STARTED = new AtomicBoolean();

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Object hostLock = new Object();
    private NativeHost host;
    private Surface surface;
    private int surfaceWidth;
    private int surfaceHeight;
    private boolean hostPaused;
    private boolean surfaceAttached;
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
    protected void onPause() {
        synchronized (hostLock) {
            final NativeHost current = host;
            if (current != null && !hostPaused) {
                current.pause();
                hostPaused = true;
                surfaceAttached = false;
            }
        }
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        synchronized (hostLock) {
            final NativeHost current = host;
            if (current != null) {
                if (hostPaused) {
                    current.resume();
                    hostPaused = false;
                }
                if (!surfaceAttached && surface != null && surface.isValid()) {
                    surfaceAttached =
                            attachAndConfigureLocked(current, surface, surfaceWidth, surfaceHeight);
                }
            }
        }
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacks(startLive);
        synchronized (hostLock) {
            final NativeHost current = host;
            host = null;
            surface = null;
            if (current != null) {
                try {
                    current.close();
                } catch (Throwable failure) {
                    Log.w(TAG, "NULL3D_CREEK_CLOSE_FAIL: " + Log.getStackTraceString(failure));
                }
            }
        }
        super.onDestroy();
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {}

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        if (width <= 0 || height <= 0) return;
        final Surface changed = holder.getSurface();
        if (changed == null) return;
        synchronized (hostLock) {
            surface = changed;
            surfaceWidth = width;
            surfaceHeight = height;
            final NativeHost current = host;
            if (current == null) {
                handler.removeCallbacks(startLive);
                handler.postDelayed(startLive, 400);
                return;
            }
            if (hostPaused) {
                current.resume();
                hostPaused = false;
            }
            if (surfaceAttached) {
                current.configureSurface(width, height, false);
            } else {
                surfaceAttached = attachAndConfigureLocked(current, changed, width, height);
            }
        }
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        synchronized (hostLock) {
            surface = null;
            final NativeHost current = host;
            if (current != null && !hostPaused) {
                current.pause();
                hostPaused = true;
                surfaceAttached = false;
            }
        }
    }

    private boolean attachAndConfigureLocked(
            NativeHost current, Surface target, int width, int height) {
        if (target == null || !target.isValid()) return false;
        try {
            if (!current.attachSurface(target)) {
                Log.w(TAG, "NULL3D_CREEK_ATTACH_FAIL");
                return false;
            }
            if (!current.configureSurface(width, height, false)) {
                Log.w(TAG, "NULL3D_CREEK_CONFIGURE_FAIL width=" + width + " height=" + height);
                return false;
            }
            return true;
        } catch (Throwable failure) {
            Log.w(TAG, "NULL3D_CREEK_SURFACE_FAIL: " + Log.getStackTraceString(failure));
            return false;
        }
    }

    private void startPendingLive() {
        final Surface target;
        final int width;
        final int height;
        synchronized (hostLock) {
            target = surface;
            width = surfaceWidth;
            height = surfaceHeight;
        }
        if (target == null || width <= 0 || height <= 0 || !target.isValid()) return;
        if (!STARTED.compareAndSet(false, true)) return;
        new Thread(() -> runLive(target, width, height), "null3d-live").start();
    }

    private void runLive(Surface target, int width, int height) {
        NativeHost created = null;
        boolean succeeded = false;
        try {
            created = new NativeHost(getApplicationContext().getAssets());
            synchronized (hostLock) {
                host = created;
                if (surface == null) surface = target;
                if (surfaceWidth <= 0) surfaceWidth = width;
                if (surfaceHeight <= 0) surfaceHeight = height;
                if (!attachAndConfigureLocked(created, surface, surfaceWidth, surfaceHeight)) {
                    throw new IllegalStateException("cannot attach or configure the surface");
                }
            }
            String error = created.runScript(
                    "globalThis.__null3dSurface = { width: " + surfaceWidth + ", height: "
                            + surfaceHeight + " };",
                    "creek-surface.js");
            check(error == null, "the surface size script failed: " + error);

            error = created.runAssetScript("sketch.js");
            check(error == null, "the sketch script failed: " + error);
            Log.i(TAG, "NULL3D_CREEK_SKETCH_SCRIPT_OK");

            error = created.runAssetScript("boot.js");
            check(error == null, "the boot script failed: " + error);
            Log.i(TAG, "NULL3D_CREEK_BOOT_SCRIPT_OK");

            waitForFlag(
                    created,
                    "if (globalThis.__creekError) throw new Error('CREEKERR: ' + globalThis.__creekError);\n"
                            + "if (globalThis.__creekFirstFrame !== true) throw new Error('PENDING');",
                    FIRST_FRAME_TIMEOUT_MS,
                    "Creek drew no first frame");
            Log.i(TAG, "NULL3D_CREEK_FRAME_OK width=" + width + " height=" + height);

            waitForFlag(
                    created,
                    "if (globalThis.__creekError) throw new Error('CREEKERR: ' + globalThis.__creekError);\n"
                            + "if (globalThis.__creekReady !== true) throw new Error('PENDING');",
                    SETTLED_TIMEOUT_MS,
                    "Creek did not settle");
            Log.i(TAG, "NULL3D_CREEK_SCENE_OK");
            succeeded = true;
        } catch (Throwable failure) {
            Log.e(TAG, "NULL3D_CREEK_FAIL: " + Log.getStackTraceString(failure));
        } finally {
            if (!succeeded) {
                synchronized (hostLock) {
                    if (host == created) host = null;
                }
                if (created != null) {
                    try {
                        created.close();
                    } catch (Throwable failure) {
                        Log.w(TAG, "NULL3D_CREEK_CLOSE_FAIL: " + Log.getStackTraceString(failure));
                    }
                }
            }
        }
    }

    private static void waitForFlag(
            NativeHost host, String script, long timeoutMs, String timeoutMessage)
            throws InterruptedException {
        final long deadline = System.currentTimeMillis() + timeoutMs;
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
        throw new IllegalStateException(timeoutMessage + ": " + error);
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new IllegalStateException(message);
    }
}
