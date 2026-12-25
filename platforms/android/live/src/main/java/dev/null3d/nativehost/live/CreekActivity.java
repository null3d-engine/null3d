package dev.null3d.nativehost.live;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.Intent;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;
import android.view.Gravity;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.FrameLayout;

import dev.null3d.nativehost.NativeHost;
import dev.null3d.nativehost.Null3dSceneView;
import dev.null3d.nativehost.SceneSurfaceView;
import dev.null3d.nativehost.ShaderStore;

import java.io.IOException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Runs the built Creek sketch in the native host on the window's surface. The shared native page
 * bootstrap runs as the sketch script loads. The activity forwards surface and lifecycle changes to
 * the host, waits for the first frame and then for the garden and plant loads to settle, and leaves
 * the running engine alive until the activity is destroyed. With the capture extra, it holds
 * the frame at one second, or at the whole second of the hold_seconds extra, on a 960 x 540 canvas
 * and copies the SurfaceView's queued canvas buffer into a PNG with PixelCopy, without window
 * chrome. With the invalid_call extra it then makes one
 * invalid WebGPU call and requires a validation error count above zero. With the load_probe extra
 * it records frame intervals and an engine measurement during engine start and scene loading. With
 * the inline_workers extra it sets the test-only native switch that runs helper workers on the main
 * event loop thread. With the ts_replay extra it keeps the TypeScript replay instead of the native
 * replay for parity runs. With the steady_probe extra it lays out a fixed 960 x 540 surface at
 * pixel ratio 1, pins the render scale and camera route through the sketch start options, and
 * measures a fixed window after the scene settles. With the interaction_probe extra it drives and
 * checks the live controls, scene input, rotation and lifecycle.
 */
public final class CreekActivity extends Activity implements SurfaceHolder.Callback {
    private static final String TAG = "Null3DCreek";
    private static final long FIRST_FRAME_TIMEOUT_MS = 300_000;
    private static final long SETTLED_TIMEOUT_MS = 600_000;
    private static final long REST_AFTER_CLOSE_MS = 20_000;
    private static final int CAPTURE_WIDTH = 960;
    private static final int CAPTURE_HEIGHT = 540;
    private static final int CAPTURE_HOLD_SECONDS = 1;
    private static final String CAPTURE_FILE = "creek-live.png";
    private static final String STEADY_URL_OPTIONS = "render-scale=1&still-route";
    /** The preset that leaves the choice to the engine, as a game does. */
    private static final String ENGINE_CHOICE = "auto";
    /** How often a run at the engine's choice logs the memory of the process. */
    private static final long MEMORY_INTERVAL_MS = 10_000;
    /** How often such a run logs the memory while the game loads, when it changes fast. */
    private static final long LOAD_MEMORY_INTERVAL_MS = 1_000;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Object hostLock = new Object();
    private NativeHost host;
    private Null3dSceneView sceneView;
    private SceneSurfaceView view;
    private Surface surface;
    private int surfaceWidth;
    private int surfaceHeight;
    private boolean activityPaused;
    private boolean destroyed;
    /** Whether this activity has started its scene, which it does once. */
    private boolean sceneStarted;
    /** The thread that opens the host and starts the scene. */
    private Thread starting;
    private boolean hostPaused;
    private boolean surfaceAttached;
    private volatile boolean stopping;
    /** Whether the game still loads, from the activity's start to the start of the measured time. */
    private volatile boolean loading = true;
    private boolean captureMode;
    private int holdSeconds;
    private boolean invalidCallControl;
    private boolean loadProbe;
    private boolean inlineWorkers;
    private boolean tsReplay;
    private boolean steadyProbe;
    private int steadySeconds = 10;
    private String steadyPreset = "low";
    private String steadyOptions = STEADY_URL_OPTIONS;
    private boolean inputProbe;
    private boolean interactionProbe;
    private boolean fingerProbe;
    private boolean interactive;
    private CreekControlsView controlsView;
    private volatile CreekInteractionProbe probe;
    private Runnable removeMessageListener;
    private boolean controlSendFailureLogged;
    private final Runnable startLive = this::startPendingLive;

    @Override
    protected void onCreate(Bundle state) {
        Log.i(TAG, "NULL3D_CREEK_OPEN");
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        captureMode = getIntent().getBooleanExtra("capture", false);
        holdSeconds = getIntent().getIntExtra("hold_seconds", CAPTURE_HOLD_SECONDS);
        invalidCallControl = captureMode && getIntent().getBooleanExtra("invalid_call", false);
        loadProbe = getIntent().getBooleanExtra("load_probe", false);
        inlineWorkers = getIntent().getBooleanExtra("inline_workers", false);
        tsReplay = getIntent().getBooleanExtra("ts_replay", false);
        steadyProbe = getIntent().getBooleanExtra("steady_probe", false);
        steadySeconds = getIntent().getIntExtra("steady_seconds", 10);
        if (steadySeconds <= 0) steadySeconds = 10;
        if (steadyProbe) {
            final String given = getIntent().getStringExtra("url_options");
            if (given != null) steadyOptions = given;
            final String requested = getIntent().getStringExtra("preset");
            if (ENGINE_CHOICE.equals(requested)
                    || "low".equals(requested)
                    || "medium".equals(requested)
                    || "high".equals(requested)
                    || "ultra".equals(requested)) {
                steadyPreset = requested;
            }
        }
        if (engineChoice()) new Thread(this::logLoadMemory, "null3d-load-memory").start();
        inputProbe = getIntent().getBooleanExtra("input_probe", false);
        interactionProbe = getIntent().getBooleanExtra("interaction_probe", false);
        fingerProbe = interactionProbe && getIntent().getBooleanExtra("finger_probe", false);
        interactive = !captureMode && !loadProbe && !steadyProbe && !tsReplay;
        // A test start runs with the store off unless it asks for it by name; a plain hand launch
        // keeps the store on, as the app does.
        final android.os.Bundle extras = getIntent().getExtras();
        ShaderStore.use(
                StoreChoice.choose(
                        getIntent().getStringExtra(StoreChoice.EXTRA),
                        extras == null
                                        ? java.util.Collections.emptySet()
                                        : extras.keySet()));
        sceneView = new Null3dSceneView(this);
        view = sceneView.surfaceView();
        view.getHolder().addCallback(this);
        if (interactive) {
            controlsView = new CreekControlsView(this);
            controlsView.setSender(this::sendControlMessage);
            sceneView.addOverlayView(
                    controlsView,
                    new FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.WRAP_CONTENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT,
                            Gravity.BOTTOM | Gravity.END),
                    true);
            removeMessageListener =
                    sceneView.addMessageListener(
                            (name, json) -> {
                                if ("hud".equals(name) && controlsView != null) {
                                    controlsView.onHud(json);
                                }
                                if ("too-heavy".equals(name)) showTooHeavy();
                            });
        }
        if (fixedSize()) {
            if (captureMode) clearCaptureFiles();
            setContentView(sceneView, new ViewGroup.LayoutParams(CAPTURE_WIDTH, CAPTURE_HEIGHT));
            Log.i(
                    TAG,
                    "NULL3D_CREEK_CAPTURE hold="
                            + holdSeconds
                            + " width="
                            + CAPTURE_WIDTH
                            + " height="
                            + CAPTURE_HEIGHT
                            + (invalidCallControl ? " invalid_call=invalid-gpu-call" : ""));
        } else {
            setContentView(sceneView);
        }
        Log.i(TAG, "NULL3D_CREEK_START");
    }

    /** Hears of a start from outside while the game is open. The game comes to the front as it is. */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent.getData() != null || intent.getExtras() != null) {
            Log.w(
                    TAG,
                    "NULL3D_CREEK_OPTIONS_IGNORED: the game is already open, so it does not get the"
                            + " options of this new start");
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (sceneView != null) sceneView.onActivityConfigurationChanged();
    }

    private void sendControlMessage(String name, String json) {
        try {
            sceneView.sendMessage(name, json);
        } catch (RuntimeException error) {
            if (!controlSendFailureLogged) {
                controlSendFailureLogged = true;
                Log.w(TAG, "NULL3D_CREEK_CONTROL_FAIL: " + error.getMessage());
            }
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        final CreekInteractionProbe current = probe;
        if (current != null) current.onWindowFocus(hasFocus);
    }

    @Override
    protected void onPause() {
        if (sceneView != null) sceneView.onActivityPaused();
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
        final CreekInteractionProbe current = probe;
        if (current != null) current.onPaused();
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
                        handler.removeCallbacks(startLive);
                        handler.post(startLive);
                    }
                } else if (surface != null && surface.isValid()) {
                    if (hostPaused) {
                        current.resume();
                        hostPaused = false;
                    }
                    if (!surfaceAttached) {
                        surfaceAttached =
                                attachAndConfigureLocked(
                                        current, surface, surfaceWidth, surfaceHeight);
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
        final CreekInteractionProbe current = probe;
        if (current != null) current.onResumed();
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

    /**
     * Ends the sketch and closes its host, once. An activity that finishes calls this from its last
     * pause, because Android can send onDestroy ten seconds later. Until the host has closed, a new
     * opening of the game waits, and Android may stop the process in the background.
     */
    private void closeScene() {
        final NativeHost closing;
        synchronized (hostLock) {
            if (destroyed) return;
            destroyed = true;
            stopping = true;
            handler.removeCallbacks(startLive);
            closing = host;
            host = null;
            surface = null;
            hostPaused = true;
            surfaceAttached = false;
        }
        Log.i(TAG, "NULL3D_CREEK_LEAVE");
        // A start that still waits for the last game ends here.
        if (closing == null && starting != null) starting.interrupt();
        if (closing != null) {
            sceneView.closeHost(closing, () -> {
                Log.i(TAG, "NULL3D_CREEK_CLOSED");
                Log.i(TAG, "NULL3D_CREEK_HOLDS closed " + ProcessMetrics.holdings());
                // What the process still holds once everything of the closed game had time to end.
                handler.postDelayed(
                        () -> Log.i(TAG, "NULL3D_CREEK_HOLDS rested " + ProcessMetrics.holdings()),
                        REST_AFTER_CLOSE_MS);
            });
        }
    }

    /** Takes the panel away and tells the player that this device is too weak for Creek. */
    private void showTooHeavy() {
        if (controlsView != null) controlsView.setVisibility(View.GONE);
        sceneView.showTooHeavy();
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
            final boolean wasAttached = surfaceAttached;
            if (wasAttached) {
                if (!current.configureSurface(width, height, false)) {
                    Log.w(TAG, "NULL3D_CREEK_CONFIGURE_FAIL width=" + width + " height=" + height);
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
            handler.removeCallbacks(startLive);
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
            if (sceneStarted) return;
            sceneStarted = true;
        }
        starting = new Thread(this::runLive, "null3d-live");
        starting.start();
    }

    private void runLive() {
        NativeHost created = null;
        boolean assigned = false;
        boolean succeeded = false;
        try {
            synchronized (hostLock) {
                if (destroyed || activityPaused || surface == null || !surface.isValid()
                        || surfaceWidth <= 0 || surfaceHeight <= 0) {
                    sceneStarted = false;
                    return;
                }
            }
            created =
                    new NativeHost(this, CapturePixelRatio.hostOverride(fixedSize()));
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
            if (fixedSize()
                    && (width != CAPTURE_WIDTH || height != CAPTURE_HEIGHT)) {
                throw new IllegalStateException(
                        "the fixed surface is " + width + "x" + height + ", not 960x540");
            }
            String setup =
                    "globalThis.__null3dSurface = { width: "
                            + width
                            + ", height: "
                            + height
                            + " };\n"
                            + "globalThis.__null3dCreekInput = "
                            + interactive
                            + ";";
            if (captureMode) {
                setup +=
                        "\nglobalThis.__null3dCapture = { hold: "
                                + holdSeconds
                                + ", width: "
                                + CAPTURE_WIDTH
                                + ", height: "
                                + CAPTURE_HEIGHT
                                + (invalidCallControl ? ", control: 'invalid-gpu-call'" : "")
                                + " };";
            }
            if (loadProbe) {
                setup +=
                        "\nglobalThis.__null3dLoadProbe = { enabled: true, inlineWorkers: "
                                + inlineWorkers
                                + " };";
            }
            if (inlineWorkers) setup += "\nglobalThis.__null3dTestInlineWorkers = true;";
            if (tsReplay) setup += "\nglobalThis.__null3dGpuReplay = 'ts';";
            Log.i(TAG, "NULL3D_CREEK_REPLAY " + (tsReplay ? "ts" : "native"));
            if (steadyProbe) {
                setup +=
                        "\nglobalThis.__null3dSteadyProbe = { enabled: true, inlineWorkers: "
                                + inlineWorkers
                                + ", seconds: "
                                + steadySeconds
                                + ", inputProbe: "
                                + inputProbe
                                + ", preset: \""
                                + steadyPreset
                                + "\" };";
            }
            if (interactionProbe || steadyProbe)
                setup += "\nglobalThis.__null3dCreekProbe = { enabled: true };";
            String error = created.runScript(setup, "creek-surface.js");
            check(error == null, "the surface size script failed: " + error);

            final NativeHost targetHost = created;
            final CountDownLatch startDone = new CountDownLatch(1);
            final java.util.concurrent.atomic.AtomicReference<String> startError =
                    new java.util.concurrent.atomic.AtomicReference<>();
            handler.post(() -> {
                if (destroyed || host != targetHost || sceneView == null) {
                    startDone.countDown();
                    return;
                }
                final Null3dSceneView.StartOptions options = new Null3dSceneView.StartOptions();
                options.entry = "sketch.js";
                options.preset = steadyPreset;
                options.input = interactive;
                options.startScript = "boot.js";
                if (steadyProbe && !engineChoice()) options.urlOptions = steadyOptions;
                // A game can start the scene before its view is on the screen. The view then starts
                // it inside its first layout.
                final boolean startOffScreen =
                        getIntent().getBooleanExtra("start_off_screen", false);
                if (startOffScreen) {
                    ((ViewGroup) sceneView.getParent()).removeView(sceneView);
                    sceneView.layout(0, 0, 0, 0);
                }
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
                if (startOffScreen) setContentView(sceneView);
            });
            check(startDone.await(FIRST_FRAME_TIMEOUT_MS, TimeUnit.MILLISECONDS),
                    "Creek did not start");
            if (startError.get() != null) throw new IllegalStateException(startError.get());
            Log.i(TAG, "NULL3D_CREEK_SKETCH_SCRIPT_OK");
            Log.i(TAG, "NULL3D_CREEK_BOOT_SCRIPT_OK");

            waitForFlag(
                    created,
                    "if (globalThis.__creekError) throw new Error('CREEKERR: ' + globalThis.__creekError);\n"
                            + "if (globalThis.__creekFirstFrame !== true) throw new Error('PENDING');",
                    5000,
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
            Log.i(TAG, "NULL3D_CREEK_HOLDS ready " + ProcessMetrics.holdings() + heat());
            final boolean tooHeavy = getIntent().getBooleanExtra("too_heavy", false);
            if (getIntent().getBooleanExtra("scene_stopped", false)) {
                created.runScript(
                        "__null3dHost.reportSketchStopped('E1302: the GPU did not come back', "
                                + tooHeavy
                                + ");",
                        "scene-stopped.js");
            } else if (tooHeavy) {
                runOnUiThread(this::showTooHeavy);
            }
            if (steadyProbe) runSteadyProbe(created);
            if (interactionProbe && interactive && controlsView != null) {
                final CreekInteractionProbe started =
                        new CreekInteractionProbe(
                                this, created, sceneView, controlsView, fingerProbe);
                probe = started;
                started.start();
            }
            if (captureMode) captureLiveFrame();
            if (invalidCallControl) runInvalidCallControl(created);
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

    private void captureLiveFrame() throws IOException, InterruptedException {
        final LiveCapture.Result picture =
                LiveCapture.capture(this, view, handler, CAPTURE_WIDTH, CAPTURE_HEIGHT, CAPTURE_FILE);
        Log.i(TAG, "NULL3D_CREEK_CAPTURE_PICTURE: " + picture.toJson());
    }

    private void runInvalidCallControl(NativeHost host) throws InterruptedException {
        String error = host.runScript(
                "if (typeof globalThis.__creekRunInvalidCallControl !== 'function') {\n"
                        + "  throw new Error('the invalid GPU call control is missing');\n"
                        + "}\n"
                        + "globalThis.__creekRunInvalidCallControl();\n",
                "creek-invalid-call.js");
        check(error == null, "the invalid GPU call control did not start: " + error);
        waitForFlag(
                host,
                "if (globalThis.__creekControlError) {\n"
                        + "  throw new Error('CREEKERR: ' + globalThis.__creekControlError);\n"
                        + "}\n"
                        + "if (!globalThis.__creekControl) throw new Error('PENDING');\n"
                        + "if (!(globalThis.__creekControl.validationErrors > 0) ||\n"
                        + "    globalThis.__creekControl.detected !== true) {\n"
                        + "  throw new Error('CREEKERR: the invalid GPU call control reported ' +\n"
                        + "    JSON.stringify(globalThis.__creekControl));\n"
                        + "}\n"
                        + "if (globalThis.__creekControlReady !== true) throw new Error('PENDING');\n",
                30_000,
                "the invalid GPU call control did not finish");
        Log.i(TAG, "NULL3D_CREEK_CONTROL_OK control=invalid-gpu-call");
    }

    private void runSteadyProbe(NativeHost host) throws InterruptedException {
        waitForFlag(
                host,
                steadyPendingScript("globalThis.__creekSteadyStarted !== true"),
                60_000,
                "the steady probe did not start");
        loading = false;
        final long pssBefore = ProcessMetrics.pssKb();
        final long rssBefore = ProcessMetrics.rssKb();
        final long nativeHeapBefore = ProcessMetrics.nativeHeapAllocatedBytes();
        final long gcCountBefore = ProcessMetrics.runtimeStatLong("art.gc.gc-count");
        final long gcTimeBefore = ProcessMetrics.runtimeStatLong("art.gc.gc-time");
        final long allocatedBefore = ProcessMetrics.runtimeStatLong("art.gc.bytes-allocated");
        final long freedBefore = ProcessMetrics.runtimeStatLong("art.gc.bytes-freed");
        final long startedAt = System.currentTimeMillis();
        setProbeFlag(
                host,
                "globalThis.__creekSteadyStartCaptured = true;",
                "creek-steady-start-captured.js");
        if (engineChoice()) logMemoryFor(steadySeconds * 1000L);
        else Thread.sleep(steadySeconds * 1000L);
        waitForFlag(
                host,
                steadyPendingScript("globalThis.__creekSteadyMeasured !== true"),
                (steadySeconds + 60) * 1000L,
                "the steady probe measurement did not finish");
        final long pssAfter = ProcessMetrics.pssKb();
        final long rssAfter = ProcessMetrics.rssKb();
        final long nativeHeapAfter = ProcessMetrics.nativeHeapAllocatedBytes();
        final long gcCountAfter = ProcessMetrics.runtimeStatLong("art.gc.gc-count");
        final long gcTimeAfter = ProcessMetrics.runtimeStatLong("art.gc.gc-time");
        final long allocatedAfter = ProcessMetrics.runtimeStatLong("art.gc.bytes-allocated");
        final long freedAfter = ProcessMetrics.runtimeStatLong("art.gc.bytes-freed");
        final long elapsedMs = System.currentTimeMillis() - startedAt;
        setProbeFlag(
                host,
                "globalThis.__creekSteadyEndCaptured = true;",
                "creek-steady-end-captured.js");
        waitForFlag(
                host,
                steadyPendingScript("globalThis.__creekSteadyDone !== true"),
                60_000,
                "the steady probe did not finish");
        Log.i(
                TAG,
                "NULL3D_CREEK_PROBE_MEMORY {"
                        + "\"steadySeconds\":"
                        + steadySeconds
                        + ",\"elapsedMs\":"
                        + elapsedMs
                        + ",\"inputProbe\":"
                        + inputProbe
                        + ",\"pssBeforeKb\":"
                        + pssBefore
                        + ",\"pssAfterKb\":"
                        + pssAfter
                        + ",\"rssBeforeKb\":"
                        + rssBefore
                        + ",\"rssAfterKb\":"
                        + rssAfter
                        + ",\"nativeHeapBeforeBytes\":"
                        + nativeHeapBefore
                        + ",\"nativeHeapAfterBytes\":"
                        + nativeHeapAfter
                        + ",\"gcCountDelta\":"
                        + ProcessMetrics.delta(gcCountBefore, gcCountAfter)
                        + ",\"gcTimeMsDelta\":"
                        + ProcessMetrics.delta(gcTimeBefore, gcTimeAfter)
                        + ",\"javaAllocatedBytesDelta\":"
                        + ProcessMetrics.delta(allocatedBefore, allocatedAfter)
                        + ",\"javaFreedBytesDelta\":"
                        + ProcessMetrics.delta(freedBefore, freedAfter)
                        + "}");
        Log.i(TAG, "NULL3D_CREEK_STEADY_PROBE_OK");
    }

    /** Whether the measured run draws as a game does: the engine's preset on the whole screen. */
    private boolean engineChoice() {
        return steadyProbe && ENGINE_CHOICE.equals(steadyPreset);
    }

    /** Whether the scene draws in a surface of the test's own size, and not on the whole screen. */
    private boolean fixedSize() {
        return captureMode || (steadyProbe && !engineChoice());
    }

    /** Logs the memory of the process and of the phone at a steady pace for a time. */
    private void logMemoryFor(long durationMs) throws InterruptedException {
        final long startedAt = SystemClock.elapsedRealtime();
        for (long at = 0; at <= durationMs; at += MEMORY_INTERVAL_MS) {
            sleepUntil(startedAt + at);
            logMemory("NULL3D_CREEK_MEMORY", at / 1000);
        }
    }

    /**
     * Logs the memory from the start of the activity until the measured time begins. Its lines have a
     * name of their own, because only the measured time is judged.
     */
    private void logLoadMemory() {
        final long startedAt = SystemClock.elapsedRealtime();
        try {
            for (long at = 0; loading && !stopping; at += LOAD_MEMORY_INTERVAL_MS) {
                sleepUntil(startedAt + at);
                logMemory("NULL3D_CREEK_LOAD_MEMORY", (SystemClock.elapsedRealtime() - startedAt) / 1000);
            }
        } catch (InterruptedException stopped) {
            Thread.currentThread().interrupt();
        }
    }

    private static void sleepUntil(long elapsedRealtimeMs) throws InterruptedException {
        final long wait = elapsedRealtimeMs - SystemClock.elapsedRealtime();
        if (wait > 0) Thread.sleep(wait);
    }

    /** Returns how hot the phone is, as Android tells every app: 0 is no heat, and a headroom of 1 slows it. */
    private String heat() {
        final PowerManager power = getSystemService(PowerManager.class);
        return " heat="
                + power.getCurrentThermalStatus()
                + (Build.VERSION.SDK_INT >= 30 ? " headroom=" + power.getThermalHeadroom(0) : "");
    }

    private void logMemory(String marker, long second) {
        final ActivityManager.MemoryInfo phone = new ActivityManager.MemoryInfo();
        getSystemService(ActivityManager.class).getMemoryInfo(phone);
        Log.i(
                TAG,
                marker
                        + " {\"second\":"
                        + second
                        + ",\"anonymousAndSwapKb\":"
                        + ProcessMetrics.anonymousAndSwapKb()
                        + ",\"rssKb\":"
                        + ProcessMetrics.rssKb()
                        + ",\"nativeHeapKb\":"
                        + ProcessMetrics.nativeHeapAllocatedBytes() / 1024
                        + ",\"phoneTotalKb\":"
                        + phone.totalMem / 1024
                        + ",\"phoneFreeKb\":"
                        + phone.availMem / 1024
                        + "}");
    }

    private static String steadyPendingScript(String pendingCheck) {
        return "if (globalThis.__creekError) throw new Error('CREEKERR: ' + globalThis.__creekError);\n"
                + "if (globalThis.__creekSteadyError) throw new Error('CREEKERR: ' + globalThis.__creekSteadyError);\n"
                + "if ("
                + pendingCheck
                + ") throw new Error('PENDING');";
    }

    private static void setProbeFlag(NativeHost host, String script, String name) {
        final String error = host.runScript(script, name);
        if (error != null) {
            throw new IllegalStateException("the steady probe flag failed: " + error);
        }
    }

    private void clearCaptureFiles() {
        LiveCapture.clearFiles(this, CAPTURE_FILE);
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
