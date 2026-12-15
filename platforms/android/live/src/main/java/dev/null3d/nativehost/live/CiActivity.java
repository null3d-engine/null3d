package dev.null3d.nativehost.live;

import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.ViewGroup;
import android.view.WindowManager;

import dev.null3d.nativehost.NativeHost;
import dev.null3d.nativehost.Null3dSceneView;
import dev.null3d.nativehost.SceneSurfaceView;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Runs the small CI sketch at 320 x 180 on the window's surface, waits for its first frame and logs
 * its elapsed time. The activity is the emulator job's test target.
 */
public final class CiActivity extends Activity implements SurfaceHolder.Callback {
    private static final String TAG = "Null3DCi";
    private static final int WIDTH = 320;
    private static final int HEIGHT = 180;
    private static final long TIMEOUT_MS = 90_000;
    private static final AtomicBoolean STARTED = new AtomicBoolean();

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Object hostLock = new Object();
    private NativeHost host;
    private Null3dSceneView sceneView;
    private SceneSurfaceView view;
    private Surface surface;
    private boolean destroyed;
    private boolean activityPaused;
    private boolean hostPaused;
    private boolean surfaceAttached;
    private volatile boolean stopping;
    private boolean lifecycleProbe;
    private final Runnable startCi = this::startPendingCi;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        sceneView = new Null3dSceneView(this);
        view = sceneView.surfaceView();
        lifecycleProbe = getIntent().getBooleanExtra("lifecycle_probe", false);
        if (lifecycleProbe) {
            Log.i(TAG, "NULL3D_CI_LIFECYCLE_START");
            new Thread(this::runLifecycleProbe, "null3d-ci-lifecycle").start();
            return;
        }
        view.getHolder().addCallback(this);
        setContentView(sceneView, new ViewGroup.LayoutParams(WIDTH, HEIGHT));
        Log.i(TAG, "NULL3D_CI_START width=" + WIDTH + " height=" + HEIGHT);
    }

    @Override
    protected void onPause() {
        handlePause();
        super.onPause();
    }

    private void handlePause() {
        if (sceneView != null) sceneView.onActivityPaused();
        synchronized (hostLock) {
            activityPaused = true;
            handler.removeCallbacks(startCi);
            final NativeHost current = host;
            if (current != null && !hostPaused) {
                current.pause();
                hostPaused = true;
            }
            surfaceAttached = false;
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        handleResume();
    }

    private void handleResume() {
        boolean pausedHere = false;
        final SceneSurfaceView.ResumeAction action;
        synchronized (hostLock) {
            activityPaused = false;
            if (!destroyed) {
                final NativeHost current = host;
                if (current == null) {
                    if (surface != null && surface.isValid()) {
                        handler.removeCallbacks(startCi);
                        handler.post(startCi);
                    }
                } else if (surface != null && surface.isValid()) {
                    if (hostPaused) {
                        current.resume();
                        hostPaused = false;
                    }
                    if (!surfaceAttached) {
                        surfaceAttached = attachAndConfigureLocked(current, surface);
                    }
                } else if (!hostPaused) {
                    current.pause();
                    hostPaused = true;
                    surfaceAttached = false;
                    pausedHere = true;
                }
            }
            action =
                    SceneSurfaceView.resumeAction(
                            destroyed,
                            host != null,
                            surface != null && surface.isValid(),
                            pausedHere);
        }
        if (view != null) {
            if (action == SceneSurfaceView.ResumeAction.SHOW) sceneView.onActivityResumed();
            else if (action == SceneSurfaceView.ResumeAction.PAUSE) sceneView.onActivityPaused();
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
            surfaceAttached = false;
        }
        super.onDestroy();
        if (sceneView != null && closing != null) {
            sceneView.stopSketch(new Null3dSceneView.StopCallback() {
                @Override
                public void onStopped() {
                    finishDestroy(closing);
                }

                @Override
                public void onError(String message) {
                    finishDestroy(closing);
                }
            });
        } else {
            finishDestroy(closing);
        }
    }

    private void finishDestroy(NativeHost closing) {
        if (sceneView != null) sceneView.unbindHost();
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
        if (width <= 0 || height <= 0) return;
        final Surface changed = holder.getSurface();
        if (changed == null) return;
        boolean showView = false;
        synchronized (hostLock) {
            if (destroyed) return;
            surface = changed;
            final NativeHost current = host;
            if (current == null) {
                if (!activityPaused) {
                    handler.removeCallbacks(startCi);
                    handler.postDelayed(startCi, 200);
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
            final boolean wasAttached = surfaceAttached;
            if (wasAttached) {
                if (!current.configureSurface(WIDTH, HEIGHT, false)) {
                    Log.w(TAG, "NULL3D_CI_CONFIGURE_FAIL width=" + WIDTH + " height=" + HEIGHT);
                    surfaceAttached = attachAndConfigureLocked(current, changed);
                }
            } else {
                surfaceAttached = attachAndConfigureLocked(current, changed);
            }
            showView = !wasAttached && surfaceAttached;
        }
        if (showView && sceneView != null) sceneView.onActivityResumed();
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
            surfaceAttached = false;
        }
    }

    private boolean attachAndConfigureLocked(NativeHost current, Surface target) {
        if (target == null || !target.isValid()) return false;
        try {
            if (!current.attachSurface(target)) {
                Log.w(TAG, "NULL3D_CI_ATTACH_FAIL");
                return false;
            }
            if (!current.configureSurface(WIDTH, HEIGHT, false)) {
                Log.w(TAG, "NULL3D_CI_CONFIGURE_FAIL width=" + WIDTH + " height=" + HEIGHT);
                return false;
            }
            return true;
        } catch (Throwable failure) {
            Log.w(TAG, "NULL3D_CI_SURFACE_FAIL: " + Log.getStackTraceString(failure));
            return false;
        }
    }

    private void runLifecycleProbe() {
        NativeHost created = null;
        try {
            created = new NativeHost(getApplicationContext().getAssets());
            final NativeHost target = created;
            final CountDownLatch bound = new CountDownLatch(1);
            final AtomicReference<Throwable> bindError = new AtomicReference<>();
            handler.post(() -> {
                try {
                    synchronized (hostLock) {
                        if (destroyed) return;
                        host = target;
                    }
                    sceneView.bindHost(target);
                } catch (Throwable failure) {
                    bindError.set(failure);
                } finally {
                    bound.countDown();
                }
            });
            check(bound.await(5, TimeUnit.SECONDS), "lifecycle probe bind timed out");
            if (bindError.get() != null) throw new IllegalStateException(bindError.get());
            String error = created.runScript(
                    "globalThis.__ciLifecycleEvents = [];\n"
                            + "__null3dHost.lifecycle.observe((event) => { __ciLifecycleEvents.push(event); });",
                    "ci-lifecycle-setup.js");
            check(error == null, "lifecycle probe setup failed: " + error);
            final CountDownLatch cycled = new CountDownLatch(1);
            final AtomicReference<Throwable> cycleError = new AtomicReference<>();
            handler.post(() -> {
                try {
                    handlePause();
                    handleResume();
                } catch (Throwable failure) {
                    cycleError.set(failure);
                } finally {
                    cycled.countDown();
                }
            });
            check(cycled.await(5, TimeUnit.SECONDS), "lifecycle probe cycle timed out");
            if (cycleError.get() != null) throw new IllegalStateException(cycleError.get());
            final String verify =
                    "if (__ciLifecycleEvents.length !== 1 || __ciLifecycleEvents[0] !== 'hidden') "
                            + "throw new Error('lifecycle events: ' + JSON.stringify(__ciLifecycleEvents));\n"
                            + "if (__null3dHost.lifecycle.hidden() !== true) "
                            + "throw new Error('lifecycle not hidden after no-surface resume');";
            final long deadline = SystemClock.elapsedRealtime() + 3000;
            String lastError = "pending";
            while (SystemClock.elapsedRealtime() < deadline) {
                lastError = created.runScript(verify, "ci-lifecycle-check.js");
                if (lastError == null) break;
                Thread.sleep(10);
            }
            check(lastError == null, "no-surface resume check failed: " + lastError);
            Log.i(TAG, "NULL3D_CI_LIFECYCLE_OK");
        } catch (Throwable failure) {
            Log.e(TAG, "NULL3D_CI_LIFECYCLE_FAIL: " + Log.getStackTraceString(failure));
        } finally {
            handler.post(this::finish);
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
        boolean assigned = false;
        final long started = SystemClock.elapsedRealtime();
        try {
            synchronized (hostLock) {
                if (destroyed || activityPaused || surface == null || !surface.isValid()) {
                    if (!destroyed) STARTED.compareAndSet(true, false);
                    return;
                }
            }
            Log.i(TAG, "NULL3D_CI_RUN_START");
            created = new NativeHost(getApplicationContext().getAssets(), 1f);
            synchronized (hostLock) {
                if (destroyed) return;
                host = created;
                assigned = true;
                if (activityPaused || surface == null || !surface.isValid()) {
                    created.pause();
                    hostPaused = true;
                    surfaceAttached = false;
                } else {
                    if (!attachAndConfigureLocked(created, surface)) {
                        throw new IllegalStateException("cannot attach or configure the surface");
                    }
                    hostPaused = false;
                    surfaceAttached = true;
                }
            }
            bindSceneView(created);
            String error = created.runScript(
                    "globalThis.__null3dSurface = { width: " + WIDTH + ", height: " + HEIGHT + " };",
                    "ci-surface.js");
            check(error == null, "the surface size script failed: " + error);
            final NativeHost targetHost = created;
            final CountDownLatch startDone = new CountDownLatch(1);
            final AtomicReference<String> startError = new AtomicReference<>();
            handler.post(() -> {
                if (destroyed || host != targetHost || sceneView == null) {
                    startDone.countDown();
                    return;
                }
                final Null3dSceneView.StartOptions options = new Null3dSceneView.StartOptions();
                options.entry = "sketch.js";
                options.preset = "low";
                options.input = false;
                options.startScript = "ci-boot.js";
                sceneView.start(options, new Null3dSceneView.StartCallback() {
                    @Override
                    public void onReady() {
                        startDone.countDown();
                    }

                    @Override
                    public void onError(String message) {
                        startError.set(message);
                        startDone.countDown();
                    }
                });
            });
            check(startDone.await(TIMEOUT_MS, TimeUnit.MILLISECONDS), "the CI sketch did not start");
            if (startError.get() != null) {
                throw new IllegalStateException("CIERR: " + startError.get());
            }
            waitForFlag(
                    created,
                    "if (globalThis.__null3dCiError) throw new Error('CIERR: ' + globalThis.__null3dCiError);\n"
                            + "var ci = globalThis.__null3dCiFrame;\n"
                            + "if (!ci) throw new Error('PENDING');\n"
                            + "if (ci.width !== " + WIDTH + " || ci.height !== " + HEIGHT
                            + ") throw new Error('CIERR: canvas ' + ci.width + 'x' + ci.height + ' does not match " + WIDTH + "x" + HEIGHT + "');\n"
                            + "if (ci.tier !== 'webgpu' && ci.tier !== 'webgpu-compat') throw new Error('CIERR: tier ' + ci.tier + ' is not WebGPU');",
                    5000,
                    "the CI sketch drew no first frame");
            final long elapsed = SystemClock.elapsedRealtime() - started;
            Log.i(TAG, "NULL3D_CI_FRAME_OK ms=" + elapsed);
        } catch (Throwable failure) {
            if (!stopping) Log.e(TAG, "NULL3D_CI_FAIL: " + Log.getStackTraceString(failure));
        } finally {
            if (created != null) {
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
                        Log.w(TAG, "NULL3D_CI_CLOSE_FAIL: " + Log.getStackTraceString(failure));
                    }
                }
            }
        }
    }

    private void bindSceneView(NativeHost target) {
        final CountDownLatch bound = new CountDownLatch(1);
        handler.post(() -> {
            if (!destroyed && host == target && view != null) {
                sceneView.bindHost(target);
                if (activityPaused) sceneView.onActivityPaused();
            }
            bound.countDown();
        });
        try {
            bound.await(1, TimeUnit.SECONDS);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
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
