package dev.null3d.nativehost.live;

import android.app.Activity;
import android.graphics.PixelFormat;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.WindowManager;

import dev.null3d.nativehost.NativeHost;

import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Runs the small CI sketch at 320 x 180 on the window's surface, waits for its first frame and logs
 * its elapsed time. The activity is the emulator job's test target.
 */
public final class CiActivity extends Activity implements SurfaceHolder.Callback {
    private static final String TAG = "Null3DCi";
    private static final int WIDTH = 320;
    private static final int HEIGHT = 180;
    private static final long TIMEOUT_MS = 120_000;
    private static final AtomicBoolean STARTED = new AtomicBoolean();

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Object hostLock = new Object();
    private NativeHost host;
    private Surface surface;
    private boolean destroyed;
    private boolean activityPaused;
    private boolean hostPaused;
    private volatile boolean stopping;
    private final Runnable startCi = this::startPendingCi;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        SurfaceView view = new SurfaceView(this);
        view.getHolder().setFormat(PixelFormat.RGBA_8888);
        view.getHolder().addCallback(this);
        setContentView(view);
        Log.i(TAG, "NULL3D_CI_START width=" + WIDTH + " height=" + HEIGHT);
    }

    @Override
    protected void onPause() {
        synchronized (hostLock) {
            activityPaused = true;
            handler.removeCallbacks(startCi);
            final NativeHost current = host;
            if (current != null && !hostPaused) {
                current.pause();
                hostPaused = true;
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
            if (current != null && surface != null && surface.isValid() && hostPaused) {
                current.resume();
                hostPaused = false;
            }
        }
    }

    @Override
    protected void onDestroy() {
        final NativeHost closing;
        synchronized (hostLock) {
            destroyed = true;
            stopping = true;
            handler.removeCallbacks(startCi);
            closing = host;
            host = null;
            surface = null;
            hostPaused = true;
        }
        super.onDestroy();
        if (closing != null) {
            new Thread(() -> {
                try {
                    closing.close();
                } catch (Throwable failure) {
                    Log.w(TAG, "NULL3D_CI_CLOSE_FAIL: " + Log.getStackTraceString(failure));
                }
            }, "null3d-ci-close").start();
        }
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {}

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        final Surface changed = holder.getSurface();
        if (changed == null || !changed.isValid()) return;
        synchronized (hostLock) {
            if (destroyed) return;
            if (host == null) {
                surface = changed;
                if (!activityPaused) {
                    handler.removeCallbacks(startCi);
                    handler.postDelayed(startCi, 200);
                }
                return;
            }
            if (activityPaused) return;
            if (!host.configureSurface(WIDTH, HEIGHT, false)) {
                Log.w(TAG, "NULL3D_CI_CONFIGURE_FAIL width=" + WIDTH + " height=" + HEIGHT);
            }
        }
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        synchronized (hostLock) {
            surface = null;
            handler.removeCallbacks(startCi);
            final NativeHost current = host;
            if (current != null && !hostPaused) {
                current.pause();
                hostPaused = true;
            }
        }
    }

    private void startPendingCi() {
        synchronized (hostLock) {
            if (destroyed || activityPaused || surface == null || !surface.isValid()) return;
            if (!STARTED.compareAndSet(false, true)) return;
        }
        new Thread(this::runCi, "null3d-ci").start();
    }

    private void runCi() {
        NativeHost created = null;
        final long started = SystemClock.elapsedRealtime();
        try {
            synchronized (hostLock) {
                if (destroyed || surface == null || !surface.isValid()) {
                    STARTED.compareAndSet(true, false);
                    return;
                }
            }
            created = new NativeHost(getApplicationContext().getAssets());
            synchronized (hostLock) {
                if (destroyed) return;
                host = created;
                if (activityPaused || surface == null || !surface.isValid()) {
                    created.pause();
                    hostPaused = true;
                    return;
                }
                check(created.attachSurface(surface), "attachSurface failed");
                check(created.configureSurface(WIDTH, HEIGHT, false), "configureSurface failed");
            }
            String error = created.runScript(
                    "globalThis.__null3dSurface = { width: " + WIDTH + ", height: " + HEIGHT + " };",
                    "ci-surface.js");
            check(error == null, "the surface size script failed: " + error);
            error = created.runAssetScript("sketch.js");
            check(error == null, "the sketch script failed: " + error);
            error = created.runAssetScript("ci-boot.js");
            check(error == null, "the boot script failed: " + error);
            waitForFlag(
                    created,
                    "if (globalThis.__null3dCiError) throw new Error('CIERR: ' + globalThis.__null3dCiError);\n"
                            + "if (globalThis.__null3dCiFrame !== true) throw new Error('PENDING');",
                    TIMEOUT_MS,
                    "the CI sketch drew no first frame");
            final long elapsed = SystemClock.elapsedRealtime() - started;
            Log.i(TAG, "NULL3D_CI_FRAME_OK width=" + WIDTH + " height=" + HEIGHT + " ms=" + elapsed);
        } catch (Throwable failure) {
            if (!stopping) Log.e(TAG, "NULL3D_CI_FAIL: " + Log.getStackTraceString(failure));
        } finally {
            if (created != null) {
                boolean closeHere;
                synchronized (hostLock) {
                    if (host == created) {
                        host = null;
                        closeHere = true;
                    } else {
                        closeHere = host == null;
                    }
                }
                if (closeHere) {
                    try {
                        created.close();
                    } catch (Throwable failure) {
                        Log.w(TAG, "NULL3D_CI_CLOSE_FAIL: " + Log.getStackTraceString(failure));
                    }
                }
            }
        }
    }

    private void waitForFlag(NativeHost host, String script, long timeoutMs, String timeoutMessage)
            throws InterruptedException {
        final long deadline = SystemClock.elapsedRealtime() + timeoutMs;
        String error = "pending";
        while (SystemClock.elapsedRealtime() < deadline) {
            if (stopping) throw new InterruptedException("the activity is stopping");
            error = host.runScript(script, "ci-wait.js");
            if (error == null) return;
            if (error.contains("CIERR:")) {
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
