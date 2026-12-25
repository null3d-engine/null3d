package dev.null3d.app;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Gravity;
import android.view.Surface;
import android.view.PixelCopy;
import android.view.SurfaceHolder;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.TextView;

import dev.null3d.nativehost.DebugAssets;
import dev.null3d.nativehost.NativeHost;
import dev.null3d.nativehost.Null3dSceneView;
import dev.null3d.nativehost.SceneSurfaceView;

import org.json.JSONTokener;

import java.io.File;
import java.io.FileOutputStream;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Runs the project's sketch in the native host. The scene fills the window, and a native view can
 * sit above it. The app's own assets hold the built sketch; a debug run can also read a newer sketch
 * from the app's files folder and reload without another install.
 */
public final class MainActivity extends Activity implements SurfaceHolder.Callback {
    private static final String TAG = "Null3D";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Object hostLock = new Object();
    private Null3dSceneView sceneView;
    private SceneSurfaceView view;
    private NativeHost host;
    private Surface surface;
    private int surfaceWidth;
    private int surfaceHeight;
    private boolean activityPaused;
    private boolean hostPaused;
    private boolean surfaceAttached;
    private boolean destroyed;
    private boolean sceneStarted;
    private boolean sketchReady;
    private boolean reloading;
    private boolean reloadPending;
    private Thread starting;
    private TextView scoreView;
    private Runnable removeMessageListener;
    private File captureFile;
    private boolean captureDone;
    private final Runnable startApp = this::startPending;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        sceneView = new Null3dSceneView(this);
        view = sceneView.surfaceView();
        final File external = getExternalFilesDir(null);
        captureFile =
                DebugAssets.captureFile(
                        getApplicationInfo().flags,
                        external != null ? external : getFilesDir(),
                        getIntent().getStringExtra("null3d_capture"));
        setupNativeUi();
        view.getHolder().addCallback(this);
        setContentView(sceneView);
        Log.i(TAG, "NULL3D_APP_OPEN");
    }

    private void setupNativeUi() {
{{nativeUiSetup}}
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent.getBooleanExtra("null3d_reload", false)) reloadSketch();
    }

    @Override
    protected void onPause() {
        if (sceneView != null) sceneView.onActivityPaused();
        synchronized (hostLock) {
            activityPaused = true;
            handler.removeCallbacks(startApp);
            final NativeHost current = host;
            if (current != null && !hostPaused) {
                current.pause();
                hostPaused = true;
                surfaceAttached = false;
            }
        }
        super.onPause();
        if (isFinishing()) closeScene();
    }

    @Override
    protected void onResume() {
        super.onResume();
        boolean pausedHere = false;
        final SceneSurfaceView.ResumeAction action;
        synchronized (hostLock) {
            activityPaused = false;
            if (!destroyed) {
                final NativeHost current = host;
                if (current == null) {
                    if (surface != null && surface.isValid()) {
                        handler.removeCallbacks(startApp);
                        handler.post(startApp);
                    }
                } else if (surface != null && surface.isValid()) {
                    if (hostPaused) {
                        current.resume();
                        hostPaused = false;
                    }
                    if (!surfaceAttached) {
                        surfaceAttached = attachAndConfigureLocked(
                                current, surface, surfaceWidth, surfaceHeight);
                    }
                } else if (!hostPaused) {
                    current.pause();
                    hostPaused = true;
                    surfaceAttached = false;
                    pausedHere = true;
                }
            }
            action = SceneSurfaceView.resumeAction(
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
        if (removeMessageListener != null) {
            removeMessageListener.run();
            removeMessageListener = null;
        }
        closeScene();
        super.onDestroy();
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
            surfaceWidth = width;
            surfaceHeight = height;
            final NativeHost current = host;
            if (current == null) {
                if (!activityPaused) {
                    handler.removeCallbacks(startApp);
                    handler.postDelayed(startApp, 200);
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
                if (!current.configureSurface(width, height, false)) {
                    Log.w(TAG, "NULL3D_APP_CONFIGURE_FAIL width=" + width + " height=" + height);
                    surfaceAttached = attachAndConfigureLocked(current, changed, width, height);
                }
            } else {
                surfaceAttached = attachAndConfigureLocked(current, changed, width, height);
            }
            showView = !wasAttached && surfaceAttached;
        }
        if (showView && sceneView != null) sceneView.onActivityResumed();
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        synchronized (hostLock) {
            surface = null;
            handler.removeCallbacks(startApp);
            final NativeHost current = host;
            if (current != null) {
                if (!hostPaused) {
                    current.pause();
                    hostPaused = true;
                }
                current.releaseSurface();
            }
            surfaceAttached = false;
        }
    }

    private boolean attachAndConfigureLocked(
            NativeHost current, Surface target, int width, int height) {
        if (target == null || !target.isValid()) return false;
        try {
            if (!current.attachSurface(target)) {
                Log.w(TAG, "NULL3D_APP_ATTACH_FAIL");
                return false;
            }
            if (!current.configureSurface(width, height, false)) {
                Log.w(TAG, "NULL3D_APP_CONFIGURE_FAIL width=" + width + " height=" + height);
                return false;
            }
            return true;
        } catch (Throwable failure) {
            Log.w(TAG, "NULL3D_APP_SURFACE_FAIL: " + Log.getStackTraceString(failure));
            return false;
        }
    }

    private void closeScene() {
        final NativeHost closing;
        synchronized (hostLock) {
            if (destroyed) return;
            destroyed = true;
            handler.removeCallbacks(startApp);
            closing = host;
            host = null;
            surface = null;
            hostPaused = true;
            surfaceAttached = false;
        }
        if (closing == null && starting != null) starting.interrupt();
        if (closing != null) {
            sceneView.closeHost(closing, () -> Log.i(TAG, "NULL3D_APP_CLOSED"));
        }
    }

    private void startPending() {
        synchronized (hostLock) {
            if (destroyed || activityPaused || surface == null || !surface.isValid()
                    || surfaceWidth <= 0 || surfaceHeight <= 0) {
                return;
            }
            if (sceneStarted) return;
            sceneStarted = true;
        }
        starting = new Thread(this::runHost, "null3d-app");
        starting.start();
    }

    private void runHost() {
        NativeHost created = null;
        boolean assigned = false;
        boolean succeeded = false;
        try {
            final String assetDirectory =
                    DebugAssets.directory(getApplicationInfo().flags, getFilesDir());
            created = new NativeHost(this, captureFile != null ? 1.5f : 0f, assetDirectory);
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
            bindSceneView(created);
            final String setup =
                    "globalThis.__null3dSurface = { width: " + width + ", height: " + height + " };";
            final String error = created.runScript(setup, "app-surface.js");
            if (error != null) Log.w(TAG, "NULL3D_APP_SURFACE_SCRIPT_FAIL: " + error);
            startSketchOnUi(created);
            succeeded = true;
        } catch (Throwable failure) {
            Log.e(TAG, "NULL3D_APP_FAIL: " + Log.getStackTraceString(failure));
            synchronized (hostLock) {
                sceneStarted = false;
            }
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
                        Log.w(TAG, "NULL3D_APP_CLOSE_FAIL: " + Log.getStackTraceString(failure));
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

    private Null3dSceneView.StartOptions startOptions() {
        final Null3dSceneView.StartOptions options = new Null3dSceneView.StartOptions();
        options.entry = "sketch.js";
        options.preset = getIntent().getStringExtra("null3d_preset") == null
                ? ""
                : getIntent().getStringExtra("null3d_preset");
        options.urlOptions = getIntent().getStringExtra("null3d_options") == null
                ? ""
                : getIntent().getStringExtra("null3d_options");
        options.input = true;
        return options;
    }

    private void startSketchOnUi(final NativeHost targetHost) {
        handler.post(() -> {
            if (destroyed || host != targetHost || sceneView == null) return;
            sceneView.start(
                    startOptions(),
                    new Null3dSceneView.StartCallback() {
                        @Override
                        public void onReady() {
                            sketchReady = true;
                            reloading = false;
                            Log.i(TAG, "NULL3D_APP_READY");
                            if (captureFile != null && !captureDone) {
                                captureDone = true;
                                captureScene();
                            }
                            if (reloadPending) {
                                reloadPending = false;
                                reloadSketch();
                            }
                        }

                        @Override
                        public void onError(String message) {
                            sketchReady = false;
                            reloading = false;
                            Log.e(TAG, "NULL3D_APP_START_FAILED: " + message);
                            if (reloadPending) {
                                reloadPending = false;
                                reloadSketch();
                            }
                        }
                    });
        });
    }

    /** Saves the scene surface's own picture to the debug capture file, without overlays. */
    private void captureScene() {
        handler.postDelayed(
                () -> {
                    final SceneSurfaceView frame = view;
                    final File file = captureFile;
                    final int width = surfaceWidth;
                    final int height = surfaceHeight;
                    if (destroyed || frame == null || file == null || width <= 0 || height <= 0) {
                        return;
                    }
                    try {
                        final Bitmap bitmap =
                                Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
                        PixelCopy.request(
                                frame,
                                bitmap,
                                result -> {
                                    if (result != PixelCopy.SUCCESS) {
                                        bitmap.recycle();
                                        Log.w(TAG, "NULL3D_APP_CAPTURE_FAIL PixelCopy " + result);
                                        return;
                                    }
                                    final Thread writer =
                                            new Thread(
                                                    () -> {
                                                        try (FileOutputStream out =
                                                                new FileOutputStream(file)) {
                                                            bitmap.compress(
                                                                    Bitmap.CompressFormat.PNG,
                                                                    100,
                                                                    out);
                                                            out.flush();
                                                            Log.i(
                                                                    TAG,
                                                                    "NULL3D_APP_CAPTURE "
                                                                            + file
                                                                                    .getAbsolutePath()
                                                                            + " "
                                                                            + bitmap.getWidth()
                                                                            + "x"
                                                                            + bitmap.getHeight());
                                                        } catch (Throwable failure) {
                                                            Log.w(
                                                                    TAG,
                                                                    "NULL3D_APP_CAPTURE_FAIL "
                                                                            + Log.getStackTraceString(
                                                                                    failure));
                                                        } finally {
                                                            bitmap.recycle();
                                                        }
                                                    },
                                                    "null3d-capture");
                                    writer.start();
                                },
                                handler);
                    } catch (Throwable failure) {
                        Log.w(
                                TAG,
                                "NULL3D_APP_CAPTURE_FAIL " + Log.getStackTraceString(failure));
                    }
                },
                1000);
    }

    private void reloadSketch() {
        runOnUiThread(() -> {
            if (destroyed || sceneView == null) return;
            if (!sketchReady || reloading || host == null) {
                reloadPending = true;
                return;
            }
            reloading = true;
            reloadPending = false;
            Log.i(TAG, "NULL3D_APP_RELOAD");
            final NativeHost targetHost = host;
            sceneView.stopSketch(new Null3dSceneView.StopCallback() {
                @Override
                public void onStopped() {
                    sketchReady = false;
                    reloading = false;
                    startSketchOnUi(targetHost);
                }

                @Override
                public void onError(String message) {
                    sketchReady = false;
                    reloading = false;
                    Log.w(TAG, "NULL3D_APP_STOP_FAILED: " + message);
                    startSketchOnUi(targetHost);
                }
            });
        });
    }
}
