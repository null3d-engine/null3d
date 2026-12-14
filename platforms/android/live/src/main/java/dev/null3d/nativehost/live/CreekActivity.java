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
    private boolean activityPaused;
    private boolean destroyed;
    private boolean hostPaused;
    private boolean surfaceAttached;
    private volatile boolean stopping;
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
            activityPaused = true;
            handler.removeCallbacks(startLive);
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
            activityPaused = false;
            if (destroyed) return;
            final NativeHost current = host;
            if (current == null) {
                if (surface != null && surface.isValid()) {
                    handler.removeCallbacks(startLive);
                    handler.post(startLive);
                }
                return;
            }
            if (surface != null && surface.isValid()) {
                if (hostPaused) {
                    current.resume();
                    hostPaused = false;
                }
                if (!surfaceAttached) {
                    surfaceAttached =
                            attachAndConfigureLocked(current, surface, surfaceWidth, surfaceHeight);
                }
            } else if (!hostPaused) {
                current.pause();
                hostPaused = true;
                surfaceAttached = false;
            }
        }
    }

    @Override
    protected void onDestroy() {
        final NativeHost closing;
        synchronized (hostLock) {
            destroyed = true;
            stopping = true;
            handler.removeCallbacks(startLive);
            closing = host;
            host = null;
            surface = null;
            hostPaused = true;
            surfaceAttached = false;
        }
        super.onDestroy();
        if (closing != null) {
            new Thread(() -> {
                try {
                    closing.close();
                } catch (Throwable failure) {
                    Log.w(TAG, "NULL3D_CREEK_CLOSE_FAIL: " + Log.getStackTraceString(failure));
                }
            }, "null3d-live-close").start();
        }
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {}

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        if (width <= 0 || height <= 0) return;
        final Surface changed = holder.getSurface();
        if (changed == null) return;
        synchronized (hostLock) {
            if (destroyed) return;
            surface = changed;
            surfaceWidth = width;
            surfaceHeight = height;
            final NativeHost current = host;
            if (current == null) {
                if (!activityPaused) {
                    handler.removeCallbacks(startLive);
                    handler.postDelayed(startLive, 400);
                }
                return;
            }
            if (activityPaused) {
                if (!hostPaused) {
                    current.pause();
                    hostPaused = true;
                }
                surfaceAttached = false;
                return;
            }
            if (hostPaused) {
                current.resume();
                hostPaused = false;
            }
            if (surfaceAttached) {
                if (!current.configureSurface(width, height, false)) {
                    Log.w(TAG, "NULL3D_CREEK_CONFIGURE_FAIL width=" + width + " height=" + height);
                    surfaceAttached = attachAndConfigureLocked(current, changed, width, height);
                }
            } else {
                surfaceAttached = attachAndConfigureLocked(current, changed, width, height);
            }
        }
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        synchronized (hostLock) {
            surface = null;
            handler.removeCallbacks(startLive);
            final NativeHost current = host;
            if (current != null && !hostPaused) {
                current.pause();
                hostPaused = true;
            }
            surfaceAttached = false;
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
        synchronized (hostLock) {
            if (destroyed || activityPaused || surface == null || !surface.isValid()
                    || surfaceWidth <= 0 || surfaceHeight <= 0) {
                return;
            }
            if (!STARTED.compareAndSet(false, true)) return;
        }
        new Thread(this::runLive, "null3d-live").start();
    }

    private void runLive() {
        NativeHost created = null;
        boolean assigned = false;
        boolean succeeded = false;
        try {
            synchronized (hostLock) {
                if (destroyed || activityPaused || surface == null || !surface.isValid()
                        || surfaceWidth <= 0 || surfaceHeight <= 0) {
                    if (!destroyed) STARTED.compareAndSet(true, false);
                    return;
                }
            }
            created = new NativeHost(getApplicationContext().getAssets());
            int width;
            int height;
            synchronized (hostLock) {
                if (destroyed) return;
                host = created;
                assigned = true;
                width = surfaceWidth;
                height = surfaceHeight;
                if (activityPaused || surface == null || !surface.isValid()) {
                    created.pause();
                    hostPaused = true;
                    surfaceAttached = false;
                } else {
                    if (!attachAndConfigureLocked(created, surface, width, height)) {
                        throw new IllegalStateException("cannot attach or configure the surface");
                    }
                    hostPaused = false;
                    surfaceAttached = true;
                }
            }
            String error = created.runScript(
                    "globalThis.__null3dSurface = { width: " + width + ", height: "
                            + height + " };",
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
            synchronized (hostLock) {
                width = surfaceWidth;
                height = surfaceHeight;
            }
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
            if (!stopping) Log.e(TAG, "NULL3D_CREEK_FAIL: " + Log.getStackTraceString(failure));
        } finally {
            if (!succeeded && created != null) {
                boolean closeHere = false;
                synchronized (hostLock) {
                    if (assigned) {
                        if (host == created) {
                            host = null;
                            closeHere = true;
                        }
                    } else {
                        closeHere = true;
                    }
                }
                if (closeHere) {
                    try {
                        created.close();
                    } catch (Throwable failure) {
                        Log.w(TAG, "NULL3D_CREEK_CLOSE_FAIL: " + Log.getStackTraceString(failure));
                    }
                }
            }
        }
    }

    private void waitForFlag(
            NativeHost host, String script, long timeoutMs, String timeoutMessage)
            throws InterruptedException {
        final long deadline = System.currentTimeMillis() + timeoutMs;
        String error = "pending";
        while (System.currentTimeMillis() < deadline) {
            if (stopping) throw new InterruptedException("the activity is stopping");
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
