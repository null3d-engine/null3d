package dev.null3d.nativehost.smoke;

import android.app.Activity;
import android.content.res.Configuration;
import android.graphics.Insets;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.system.ErrnoException;
import android.system.Os;
import android.util.Log;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.WindowInsets;
import android.view.WindowManager;

import dev.null3d.nativehost.NativeHost;
import dev.null3d.nativehost.NativeUiBridge;
import dev.null3d.nativehost.SceneInput;
import dev.null3d.nativehost.SceneSurfaceView;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileReader;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Runs the Android platform smoke test once the window has a surface: loads the native host through
 * JNI, configures the surface, reads assets, starts an engine in JavaScriptCore, pauses and resumes,
 * checks that the core memory survived, and destroys the engine.
 */
public final class MainActivity extends Activity implements SurfaceHolder.Callback {
    /** The most that the bars at two edges of the screen take, in dp. */
    private static final int SYSTEM_BARS_DP = 130;
    private static final String TAG = "Null3DSmoke";
    /** The native input queue's numbers for a touch. */
    private static final int TOUCH_DOWN = 2;
    private static final int TOUCH_UP = 3;
    private static final int TOUCH_POINTER = 2;
    /** The longest wait for one step, which a busy machine can stretch far beyond its usual time. */
    private static final long WAIT_LIMIT_MS = 20_000;
    /** What the start script sets once each service of the host has answered. */
    private static final String STARTED_CONDITION =
            "globalThis.__smokeMicrotask === true && globalThis.__smokeTimer === true && "
                    + "globalThis.__smokeFrame === true && globalThis.__smokeWorkerReady === true && "
                    + "globalThis.__smokeWorkerEcho === true && globalThis.__smokeWorkerBuffer === '1,2,3,4' && "
                    + "globalThis.__smokeImageReady === true && "
                    + "globalThis.__smokeGpuReady === true";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private SceneSurfaceView view;
    private Surface pendingSurface;
    private int pendingWidth;
    private int pendingHeight;
    /** Whether this activity has started its test, which it does once. */
    private boolean testStarted;
    private final Runnable startSmoke = this::startPendingSmoke;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        view = new SceneSurfaceView(this);
        view.getHolder().addCallback(this);
        setContentView(view);
        Log.i(TAG, "NULL3D_ANDROID_SMOKE_START");
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {}

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        if (width <= 0 || height <= 0) return;
        pendingSurface = holder.getSurface();
        pendingWidth = width;
        pendingHeight = height;
        handler.removeCallbacks(startSmoke);
        handler.postDelayed(startSmoke, 400);
    }

    private void startPendingSmoke() {
        final Surface surface = pendingSurface;
        final int width = pendingWidth;
        final int height = pendingHeight;
        if (surface == null || width <= 0 || height <= 0 || !surface.isValid()) return;
        if (testStarted) return;
        testStarted = true;
        new Thread(() -> runSmoke(surface, width, height), "null3d-smoke").start();
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {}

    /**
     * Compares the screen and the memory that a sketch reads with a second source: the dp sizes that
     * Android gives this activity and the kernel's count of the memory. The dp sizes can leave out
     * the system bars, so the screen may be larger by those.
     */
    private void checkDeviceFacts(NativeHost host) throws IOException {
        final Configuration sizes = getResources().getConfiguration();
        final int shortDp = Math.min(sizes.screenWidthDp, sizes.screenHeightDp);
        final int longDp = Math.max(sizes.screenWidthDp, sizes.screenHeightDp);
        final String error = host.runScript(
                "(() => {\n"
                        + "  const facts = __null3dHost.deviceFacts();\n"
                        + "  const text = JSON.stringify(facts);\n"
                        + "  const near = (edge, dp) => edge >= dp && edge <= dp + " + SYSTEM_BARS_DP + ";\n"
                        + "  if (!near(Math.min(facts.screenWidth, facts.screenHeight), " + shortDp + ") || "
                        + "!near(Math.max(facts.screenWidth, facts.screenHeight), " + longDp + "))\n"
                        + "    throw new Error('the screen is not " + shortDp + " x " + longDp + " dp: ' + text);\n"
                        + "  const gb = Math.min(8, Math.max(1, " + kernelMemoryKb() + " / 1048576));\n"
                        + "  if (![1, 2, 4, 8].includes(facts.deviceMemory) || facts.deviceMemory > gb * 1.5 || "
                        + "facts.deviceMemory < gb / 1.6)\n"
                        + "    throw new Error('the memory is not near ' + gb + ' GB: ' + text);\n"
                        + "  __null3dHost.log('info', 'Android device facts ' + text);\n"
                        + "})();",
                "smoke-device-facts.js");
        check(error == null, "the device facts are wrong: " + error);
    }

    private static long kernelMemoryKb() throws IOException {
        try (BufferedReader reader = new BufferedReader(new FileReader("/proc/meminfo"))) {
            for (String line = reader.readLine(); line != null; line = reader.readLine()) {
                if (line.startsWith("MemTotal:")) return Long.parseLong(line.replaceAll("\\D", ""));
            }
        }
        throw new IOException("the kernel gives no total memory");
    }

    private void runSmoke(Surface surface, int width, int height) {
        NativeHost host = null;
        try {
            host = newHost();
            checkJniText(host);
            check(!host.configureSurface(width, height, false), "configure succeeded before attach");
            check(!host.attachSurface(null), "attach accepted a null surface");
            check(host.attachSurface(surface), "attachSurface failed");
            check(host.configureSurface(width, height, false), "configureSurface failed");
            check(!host.configureSurface(0, height, false), "configure accepted zero width");

            host.releaseSurface();
            check(!host.configureSurface(width, height, false),
                    "configure succeeded after releaseSurface");
            check(host.attachSurface(surface), "attach after releaseSurface failed");
            check(host.configureSurface(width, height, false),
                    "configure after releaseSurface failed");
            check(host.configureSurface(width, height, true), "transparent configure failed");
            check(host.configureSurface(width, height, false),
                    "opaque configure after transparent failed");
            final NativeHost created = host;
            onMain(() -> {
                view.bindHost(created);
                view.requestFocus();
            });
            waitForMain(
                    () -> view.hasWindowFocus() && view.isFocused(),
                    "the scene view did not gain window and view focus");

            final String startScript = "smoke-start.js";
            byte[] source = host.readAsset(startScript);
            check(source.length > 0, "the start script is empty");
            String text = new String(source, StandardCharsets.UTF_8);
            byte[] middle = host.readAssetRange(startScript, 7, 11);
            check(
                    new String(middle, StandardCharsets.UTF_8).equals(text.substring(7, 18)),
                    "the asset range read differs from the whole file");
            check(host.readAssetRange(startScript, source.length, 4).length == 0,
                    "an asset range at the end was not empty");
            expectIoFailure(host, startScript, source.length + 1, 1, "past the end");
            expectIoFailure(host, "missing-file.js", 0, 1, "cannot open asset");
            expectIoFailure(host, startScript, -1, 1, "must not be negative");
            expectIoFailure(host, startScript, 0, -1, "must not be negative");
            expectReadFailure(host, "../outside", "leave the asset root");
            expectReadFailure(host, "missing-file.js", "cannot open asset");

            String error = host.runAssetScript(startScript);
            check(error == null, "the start script failed: " + error);
            checkDeviceFacts(host);
            waitFor(host, STARTED_CONDITION, WAIT_LIMIT_MS);

            String hookSetup =
                    "globalThis.__smokeViewEvents = [];\n"
                            + "globalThis.__smokeViewOff = __null3dHost.view.observe(1, (event) => { __smokeViewEvents.push(event); });\n"
                            + "globalThis.__smokeLifecycle = [];\n"
                            + "__null3dHost.lifecycle.observe((event) => { __smokeLifecycle.push(event); });\n"
                            + "globalThis.__smokeInput = [];\n"
                            + "__null3dHost.input.observeScene(1, (event) => { __smokeInput.push(event); });\n"
                            + "globalThis.__smokeGamepadChanges = 0;\n"
                            + "__null3dHost.input.observeGamepads(1, () => { __smokeGamepadChanges++; });\n"
                            + "globalThis.__smokePad0 = () => __null3dHost.input.gamepads()[0];\n"
                            + "globalThis.__smokeCheckHooks = () => {\n"
                            + "  if (__smokeViewEvents.length < 2 || __smokeLifecycle.length !== 1 || "
                            + "__smokeGamepadChanges !== 1 || __smokeInput.length !== 1) return false;\n"
                            + "  const initialView = __smokeViewEvents[0];\n"
                            + "  if (!(initialView.viewToken >= 1) || !(initialView.width > 0) || "
                            + "!(initialView.height > 0) || Math.abs(initialView.pixelRatio - 1.5) > 0.001 || "
                            + "initialView.visible !== true) throw new Error('REALVIEWERR ' + JSON.stringify(initialView));\n"
                            + "  const view = __smokeViewEvents[__smokeViewEvents.length - 1];\n"
                            + "  if (view.viewToken !== 7 || view.width !== 320 || view.height !== 180 || "
                            + "view.pixelRatio !== 2 || view.insets.top !== 10 || view.insets.right !== 20 || "
                            + "view.insets.bottom !== 30 || view.insets.left !== 40 || "
                            + "view.orientation !== 'landscape' || view.visible !== true || view.focused !== true) "
                            + "throw new Error('VIEWERR ' + JSON.stringify(view));\n"
                            + "  if (__smokeLifecycle[0] !== 'hidden' || __null3dHost.lifecycle.hidden() !== true) "
                            + "throw new Error('LIFEERR ' + JSON.stringify(__smokeLifecycle));\n"
                            + "  const pads = __null3dHost.input.gamepads();\n"
                            + "  if (!pads[2].connected || pads[2].buttons[0] !== 1 || pads[2].axes[0] !== 0.5 || "
                            + "pads[2].axes[3] !== -0.25) throw new Error('PADERR ' + JSON.stringify(pads[2]));\n"
                            + "  const input = __smokeInput[0];\n"
                            + "  if (input.kind !== 'pointerdown' || input.x !== 12.5 || input.y !== 34.5 || "
                            + "input.pointerId !== 2 || input.button !== 1 || input.buttons !== 3 || input.modifiers !== 4) "
                            + "throw new Error('INPUTERR ' + JSON.stringify(input));\n"
                            + "  return true;\n"
                            + "};\n"
                            + "globalThis.__smokePointerLock = 'idle';\n"
                            + "globalThis.__smokePointerLockError = '';\n"
                            + "globalThis.__smokeRequestPointerLock = () => {\n"
                            + "  __smokePointerLock = 'pending';\n"
                            + "  __null3dHost.input.requestPointerLock(1, undefined, () => {\n"
                            + "    __smokePointerLock = 'locked';\n"
                            + "  }, (error) => {\n"
                            + "    __smokePointerLock = 'failed';\n"
                            + "    __smokePointerLockError = String(error);\n"
                            + "  });\n"
                            + "};\n"
                            + "globalThis.__smokeExitPointerLock = () => {\n"
                            + "  __null3dHost.input.exitPointerLock(1);\n"
                            + "};\n"
                            + "globalThis.__smokeRequestUnadjusted = () => {\n"
                            + "  __smokePointerLock = 'pending';\n"
                            + "  __null3dHost.input.requestPointerLock(1, { unadjustedMovement: true }, () => {\n"
                            + "    __smokePointerLock = 'locked-unadjusted';\n"
                            + "  }, (error) => {\n"
                            + "    __smokePointerLock = 'refused';\n"
                            + "    __smokePointerLockError = String(error);\n"
                            + "  });\n"
                            + "};\n";
            error = host.runScript(hookSetup, "smoke-hooks-setup.js");
            check(error == null, "the hook setup script failed: " + error);
            host.setViewMetrics(7, 320.0, 180.0, 2.0, 10.0, 20.0, 30.0, 40.0, true, true, true);
            host.emitLifecycle(NativeHost.LIFECYCLE_HIDDEN);
            host.setGamepad(
                    2,
                    true,
                    new float[] {1f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f},
                    new float[] {0.5f, 0f, 0f, -0.25f});
            host.emitGamepadChange();
            host.sendInput(2, 12.5f, 34.5f, 1, 2, 3, 4);
            waitFor(host, "globalThis.__smokeCheckHooks()", WAIT_LIMIT_MS);
            host.emitLifecycle(NativeHost.LIFECYCLE_SHOWN);
            waitFor(
                    host,
                    "globalThis.__smokeLifecycle.length === 2 && "
                            + "__smokeLifecycle[1] === 'shown' && "
                            + "__null3dHost.lifecycle.hidden() === false",
                    WAIT_LIMIT_MS);
            final float density = host.devicePixelRatio();
            final long now = SystemClock.uptimeMillis();
            final MotionEvent downEvent =
                    MotionEvent.obtain(
                            now, now, MotionEvent.ACTION_DOWN, 10f * density, 20f * density, 0);
            final MotionEvent moveEvent =
                    MotionEvent.obtain(
                            now, now + 1, MotionEvent.ACTION_MOVE, 15f * density, 25f * density, 0);
            final MotionEvent upEvent =
                    MotionEvent.obtain(
                            now, now + 2, MotionEvent.ACTION_UP, 15f * density, 25f * density, 0);
            downEvent.setSource(InputDevice.SOURCE_TOUCHSCREEN);
            moveEvent.setSource(InputDevice.SOURCE_TOUCHSCREEN);
            upEvent.setSource(InputDevice.SOURCE_TOUCHSCREEN);
            onMain(() -> {
                check(view.dispatchTouchEvent(downEvent), "the view refused pointer down");
                check(view.dispatchTouchEvent(moveEvent), "the view refused pointer move");
                check(view.dispatchTouchEvent(upEvent), "the view refused pointer up");
            });
            downEvent.recycle();
            moveEvent.recycle();
            upEvent.recycle();
            waitFor(
                    host,
                    "globalThis.__smokeInput.length === 4 && "
                            + "__smokeInput[1].kind === 'pointerdown' && "
                            + "__smokeInput[1].pointerType === 'touch' && "
                            + "Math.abs(__smokeInput[1].x - 10) < 0.001 && "
                            + "Math.abs(__smokeInput[1].y - 20) < 0.001 && "
                            + "__smokeInput[2].kind === 'pointermove' && "
                            + "Math.abs(__smokeInput[2].x - 15) < 0.001 && "
                            + "Math.abs(__smokeInput[2].y - 25) < 0.001 && "
                            + "__smokeInput[3].kind === 'pointerup'",
                    WAIT_LIMIT_MS);
            error = host.runScript("globalThis.__smokeRequestPointerLock();", "smoke-lock.js");
            check(error == null, "the pointer lock request script failed: " + error);
            waitFor(
                    host,
                    "globalThis.__smokePointerLock === 'locked' && "
                            + "__null3dHost.input.pointerLocked(1) === true",
                    WAIT_LIMIT_MS);
            waitForMain(
                    () -> view.hasPointerCapture(),
                    "the view did not hold pointer capture after the lock grant");
            error = host.runScript("globalThis.__smokeExitPointerLock();", "smoke-unlock.js");
            check(error == null, "the pointer lock exit script failed: " + error);
            waitFor(host, "__null3dHost.input.pointerLocked(1) === false", WAIT_LIMIT_MS);
            waitForMain(
                    () -> !view.hasPointerCapture(),
                    "the view did not release pointer capture after exit");
            error = host.runScript("globalThis.__smokeRequestPointerLock();", "smoke-relock.js");
            check(error == null, "the relock script failed: " + error);
            waitFor(
                    host,
                    "globalThis.__smokePointerLock === 'locked' && "
                            + "__null3dHost.input.pointerLocked(1) === true",
                    WAIT_LIMIT_MS);
            waitForMain(
                    () -> view.hasPointerCapture(),
                    "the view did not relock pointer capture");
            error = host.runScript(
                    "globalThis.__smokeRace = 'pending';\n"
                            + "globalThis.__smokeRaceError = '';\n"
                            + "__null3dHost.input.exitPointerLock(1);\n"
                            + "__null3dHost.input.requestPointerLock(1, undefined, () => {\n"
                            + "  __smokeRace = 'granted';\n"
                            + "}, (error) => {\n"
                            + "  __smokeRace = 'refused';\n"
                            + "  __smokeRaceError = String(error);\n"
                            + "});",
                    "smoke-lock-race.js");
            check(error == null, "the pointer lock race script failed: " + error);
            waitFor(host, "globalThis.__smokeRace !== 'pending'", WAIT_LIMIT_MS);
            error = host.runScript(
                    "if (__smokeRace === 'granted') {\n"
                            + "  if (!__null3dHost.input.pointerLocked(1)) throw new Error('granted race lost lock');\n"
                            + "} else if (__smokeRace === 'refused') {\n"
                            + "  if (__null3dHost.input.pointerLocked(1)) throw new Error('refused race kept lock');\n"
                            + "  if (!__smokeRaceError.includes('still releasing')) throw new Error('race refusal differs: ' + __smokeRaceError);\n"
                            + "} else { throw new Error('race outcome differs: ' + __smokeRace); }",
                    "smoke-lock-race-check.js");
            check(error == null, "the pointer lock race check failed: " + error);
            final boolean raceGranted =
                    host.runScript(
                                    "if (__smokeRace !== 'granted') throw new Error('not granted');",
                                    "smoke-lock-race-state.js")
                            == null;
            waitForMain(
                    () -> view.hasPointerCapture() == raceGranted,
                    "the view capture state differs from the pointer lock race outcome");
            if (raceGranted) {
                error = host.runScript("globalThis.__smokeExitPointerLock();", "smoke-race-unlock.js");
                check(error == null, "the race exit script failed: " + error);
                waitFor(host, "__null3dHost.input.pointerLocked(1) === false", WAIT_LIMIT_MS);
                waitForMain(
                        () -> !view.hasPointerCapture(),
                        "the view did not release capture after the race exit");
            } else {
                waitFor(host, "__null3dHost.input.pointerLocked(1) === false", WAIT_LIMIT_MS);
            }
            error = host.runScript("globalThis.__smokeRequestPointerLock();", "smoke-post-race.js");
            check(error == null, "the post-race lock script failed: " + error);
            waitFor(
                    host,
                    "globalThis.__smokePointerLock === 'locked' && "
                            + "__null3dHost.input.pointerLocked(1) === true",
                    WAIT_LIMIT_MS);
            waitForMain(
                    () -> view.hasPointerCapture(),
                    "the view did not capture after the race settled");
            error = host.runScript("globalThis.__smokeExitPointerLock();", "smoke-reunlock.js");
            check(error == null, "the second pointer lock exit script failed: " + error);
            waitFor(host, "__null3dHost.input.pointerLocked(1) === false", WAIT_LIMIT_MS);
            waitForMain(
                    () -> !view.hasPointerCapture(),
                    "the view did not release pointer capture after the second exit");
            error = host.runScript("globalThis.__smokeRequestPointerLock();", "smoke-rebind-lock.js");
            check(error == null, "the rebind lock script failed: " + error);
            waitFor(
                    host,
                    "globalThis.__smokePointerLock === 'locked' && "
                            + "__null3dHost.input.pointerLocked(1) === true",
                    WAIT_LIMIT_MS);
            waitForMain(
                    () -> view.hasPointerCapture(),
                    "the view did not capture before the rebind test");
            final NativeHost rebindHost = host;
            onMain(() -> {
                view.unbindHost();
                check(view.pointerCaptureReleasePending(),
                        "unbind did not start a pointer capture release");
                view.bindHost(rebindHost);
                check(view.pointerCaptureReleasePending(),
                        "rebind cleared an in-flight pointer capture release");
            });
            waitFor(host, "__null3dHost.input.pointerLocked(1) === false", WAIT_LIMIT_MS);
            waitForMain(
                    () -> !view.pointerCaptureReleasePending() && !view.hasPointerCapture(),
                    "the in-flight pointer capture release did not settle after rebind");
            error = host.runScript("globalThis.__smokeRequestPointerLock();", "smoke-rebind-relock.js");
            check(error == null, "the rebind relock script failed: " + error);
            waitFor(
                    host,
                    "globalThis.__smokePointerLock === 'locked' && "
                            + "__null3dHost.input.pointerLocked(1) === true",
                    WAIT_LIMIT_MS);
            waitForMain(
                    () -> view.hasPointerCapture(),
                    "the view did not recapture after the rebind release settled");
            error = host.runScript("globalThis.__smokeExitPointerLock();", "smoke-rebind-unlock.js");
            check(error == null, "the rebind unlock script failed: " + error);
            waitFor(host, "__null3dHost.input.pointerLocked(1) === false", WAIT_LIMIT_MS);
            waitForMain(
                    () -> !view.hasPointerCapture() && !view.pointerCaptureReleasePending(),
                    "the view did not release capture after the rebind relock");
            error = host.runScript("globalThis.__smokeRequestUnadjusted();", "smoke-lock-raw.js");
            check(error == null, "the raw pointer lock script failed: " + error);
            waitFor(
                    host,
                    "globalThis.__smokePointerLock === 'refused' && "
                            + "__smokePointerLockError.includes('unadjusted')",
                    WAIT_LIMIT_MS);
            final int releasesBefore = onMainValue(() -> view.unexpectedCaptureReleases());
            onMain(() -> {
                check(!view.hasPointerCapture(), "view unexpectedly holds pointer capture");
                view.requestFocus();
                view.requestPointerCapture();
            });
            waitForMain(
                    () -> view.unexpectedCaptureReleases() == releasesBefore + 1,
                    "an unexpected pointer capture grant was not observed and released");
            waitForMain(
                    () -> !view.hasPointerCapture() && !view.pointerCaptureReleasePending(),
                    "an unexpected pointer capture grant stayed active");
            waitFor(host, "__null3dHost.input.pointerLocked(1) === false", WAIT_LIMIT_MS);
            final long viewTime = SystemClock.uptimeMillis();
            final MotionEvent viewScroll =
                    axisEvent(
                            viewTime,
                            viewTime,
                            MotionEvent.ACTION_SCROLL,
                            4,
                            MotionEvent.TOOL_TYPE_MOUSE,
                            100f,
                            200f,
                            new int[] {MotionEvent.AXIS_HSCROLL, MotionEvent.AXIS_VSCROLL},
                            new float[] {1f, -1f});
            onMain(() -> check(view.dispatchGenericMotionEvent(viewScroll), "view refused scroll"));
            viewScroll.recycle();
            waitFor(
                    host,
                    "__smokeInput.some((event) => event.kind === 'wheel' && "
                            + "Math.abs(event.wheelDeltaX - 100) < 0.001 && "
                            + "Math.abs(event.wheelDeltaY - 100) < 0.001)",
                    WAIT_LIMIT_MS);
            final MotionEvent viewCaptured =
                    axisEvent(
                            viewTime,
                            viewTime + 1,
                            MotionEvent.ACTION_MOVE,
                            0,
                            MotionEvent.TOOL_TYPE_MOUSE,
                            0f,
                            0f,
                            new int[] {
                                MotionEvent.AXIS_RELATIVE_X, MotionEvent.AXIS_RELATIVE_Y
                            },
                            new float[] {3f * density, 4f * density});
            onMain(() -> check(view.onCapturedPointer(view, viewCaptured),
                    "view refused captured motion"));
            viewCaptured.recycle();
            waitFor(
                    host,
                    "__smokeInput.some((event) => event.kind === 'pointermove' && event.locked === true && "
                            + "Math.abs(event.x - 3) < 0.001 && Math.abs(event.y - 4) < 0.001 && "
                            + "Math.abs(event.movementX - 3) < 0.001 && Math.abs(event.movementY - 4) < 0.001)",
                    WAIT_LIMIT_MS);
            final MotionEvent viewGamepad =
                    axisEvent(
                            viewTime,
                            viewTime + 2,
                            MotionEvent.ACTION_MOVE,
                            0,
                            MotionEvent.TOOL_TYPE_UNKNOWN,
                            0f,
                            0f,
                            new int[] {
                                MotionEvent.AXIS_X,
                                MotionEvent.AXIS_Y,
                                MotionEvent.AXIS_RX,
                                MotionEvent.AXIS_RY,
                                MotionEvent.AXIS_HAT_X,
                                MotionEvent.AXIS_LTRIGGER
                            },
                            new float[] {0.5f, -0.25f, 0.75f, -0.5f, 1f, 0.6f},
                            InputDevice.SOURCE_JOYSTICK);
            onMain(() -> check(view.dispatchGenericMotionEvent(viewGamepad),
                    "view refused gamepad motion"));
            viewGamepad.recycle();
            waitFor(
                    host,
                    "(() => { const pad = __smokePad0(); return pad.connected === true && "
                            + "Math.abs(pad.axes[0] - 0.5) < 0.001 && Math.abs(pad.axes[1] + 0.25) < 0.001 && "
                            + "Math.abs(pad.axes[2] - 0.75) < 0.001 && Math.abs(pad.axes[3] + 0.5) < 0.001 && "
                            + "pad.buttons[15] === 1 && Math.abs(pad.buttons[6] - 0.6) < 0.001; })()",
                    WAIT_LIMIT_MS);
            Recorder recorder = new Recorder();
            SceneInput extraInput = new SceneInput(recorder, 2.0f);
            final long downTime = SystemClock.uptimeMillis();
            MotionEvent down0 =
                    pointerEvent(
                            downTime,
                            downTime,
                            MotionEvent.ACTION_DOWN,
                            new int[] {0},
                            new int[] {MotionEvent.TOOL_TYPE_FINGER},
                            new float[] {20f},
                            new float[] {40f});
            MotionEvent down1 =
                    pointerEvent(
                            downTime,
                            downTime + 1,
                            MotionEvent.ACTION_POINTER_DOWN
                                    | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT),
                            new int[] {0, 1},
                            new int[] {MotionEvent.TOOL_TYPE_FINGER, MotionEvent.TOOL_TYPE_FINGER},
                            new float[] {20f, 60f},
                            new float[] {40f, 80f});
            MotionEvent history =
                    pointerEvent(
                            downTime,
                            downTime + 1,
                            MotionEvent.ACTION_MOVE,
                            new int[] {0, 1},
                            new int[] {MotionEvent.TOOL_TYPE_FINGER, MotionEvent.TOOL_TYPE_FINGER},
                            new float[] {30f, 70f},
                            new float[] {50f, 90f});
            MotionEvent.PointerCoords[] currentCoords = new MotionEvent.PointerCoords[2];
            currentCoords[0] = new MotionEvent.PointerCoords();
            currentCoords[0].x = 40f;
            currentCoords[0].y = 60f;
            currentCoords[1] = new MotionEvent.PointerCoords();
            currentCoords[1].x = 80f;
            currentCoords[1].y = 100f;
            history.addBatch(downTime + 2, currentCoords, 0);
            MotionEvent cancel =
                    pointerEvent(
                            downTime,
                            downTime + 3,
                            MotionEvent.ACTION_CANCEL,
                            new int[] {0, 1},
                            new int[] {MotionEvent.TOOL_TYPE_FINGER, MotionEvent.TOOL_TYPE_FINGER},
                            new float[] {40f, 80f},
                            new float[] {60f, 100f});
            check(extraInput.onTouchEvent(down0), "extra touch down0 was refused");
            check(extraInput.onTouchEvent(down1), "extra touch down1 was refused");
            check(extraInput.onTouchEvent(history), "extra touch history was refused");
            check(extraInput.onTouchEvent(cancel), "extra touch cancel was refused");
            down0.recycle();
            down1.recycle();
            history.recycle();
            cancel.recycle();

            MotionEvent hover =
                    pointerEvent(
                            downTime,
                            downTime + 4,
                            MotionEvent.ACTION_HOVER_MOVE,
                            new int[] {3},
                            new int[] {MotionEvent.TOOL_TYPE_MOUSE},
                            new float[] {100f},
                            new float[] {200f});
            MotionEvent leave =
                    pointerEvent(
                            downTime,
                            downTime + 5,
                            MotionEvent.ACTION_HOVER_EXIT,
                            new int[] {3},
                            new int[] {MotionEvent.TOOL_TYPE_MOUSE},
                            new float[] {100f},
                            new float[] {200f});
            check(extraInput.onHoverEvent(hover), "extra hover was refused");
            check(extraInput.onHoverEvent(leave), "extra hover leave was refused");
            hover.recycle();
            leave.recycle();

            MotionEvent scroll =
                    axisEvent(
                            downTime,
                            downTime + 6,
                            MotionEvent.ACTION_SCROLL,
                            4,
                            MotionEvent.TOOL_TYPE_MOUSE,
                            100f,
                            200f,
                            new int[] {MotionEvent.AXIS_HSCROLL, MotionEvent.AXIS_VSCROLL},
                            new float[] {1f, -1f});
            check(extraInput.onGenericMotionEvent(scroll), "extra scroll was refused");
            scroll.recycle();

            KeyEvent keyDown =
                    new KeyEvent(
                            downTime,
                            downTime + 7,
                            KeyEvent.ACTION_DOWN,
                            KeyEvent.KEYCODE_A,
                            0,
                            KeyEvent.META_SHIFT_ON);
            KeyEvent keyRepeat =
                    new KeyEvent(
                            downTime,
                            downTime + 8,
                            KeyEvent.ACTION_DOWN,
                            KeyEvent.KEYCODE_A,
                            1,
                            KeyEvent.META_SHIFT_ON);
            KeyEvent keyUp =
                    new KeyEvent(
                            downTime,
                            downTime + 9,
                            KeyEvent.ACTION_UP,
                            KeyEvent.KEYCODE_A,
                            0,
                            KeyEvent.META_SHIFT_ON);
            KeyEvent keyB =
                    new KeyEvent(
                            downTime,
                            downTime + 10,
                            KeyEvent.ACTION_DOWN,
                            KeyEvent.KEYCODE_B,
                            0);
            check(extraInput.onKeyEvent(keyDown), "extra key down was refused");
            check(extraInput.onKeyEvent(keyRepeat), "extra key repeat was refused");
            check(extraInput.onKeyEvent(keyUp), "extra key up was refused");
            check(extraInput.onKeyEvent(keyB), "extra key B was refused");
            extraInput.releaseAll();

            MotionEvent captured =
                    axisEvent(
                            downTime,
                            downTime + 11,
                            MotionEvent.ACTION_MOVE,
                            0,
                            MotionEvent.TOOL_TYPE_MOUSE,
                            0f,
                            0f,
                            new int[] {
                                MotionEvent.AXIS_RELATIVE_X, MotionEvent.AXIS_RELATIVE_Y
                            },
                            new float[] {6f, 8f});
            check(extraInput.onCapturedPointerEvent(captured), "extra captured move was refused");
            captured.recycle();

            checkRecords(recorder);
            checkCancelReleasesKeys(downTime);
            final NativeHost inputHost = host;
            expectIllegalArgument(
                    () -> inputHost.sendInputEvent(
                            1, Float.NaN, 0f, 0, 0, 0, 0, 0, false, false, "", false, 0f, 0f, 0f, 0f),
                    "NaN input x was accepted");
            expectIllegalArgument(
                    () -> inputHost.sendInputEvent(
                            1, 0f, Float.POSITIVE_INFINITY, 0, 0, 0, 0, 0, false, false, "", false, 0f, 0f, 0f, 0f),
                    "infinite input y was accepted");
            expectIllegalArgument(
                    () -> inputHost.sendInputEvent(
                            6, 0f, 0f, 0, 0, 0, 0, 0, false, false, "", false, Float.NaN, 0f, 0f, 0f),
                    "NaN input wheel x was accepted");
            expectIllegalArgument(
                    () -> inputHost.sendInputEvent(
                            6, 0f, 0f, 0, 0, 0, 0, 0, false, false, "", false, 0f, Float.POSITIVE_INFINITY, 0f, 0f),
                    "infinite input wheel y was accepted");
            expectIllegalArgument(
                    () -> inputHost.sendInputEvent(
                            1, 0f, 0f, 0, 0, 0, 0, 0, false, false, "", false, 0f, 0f, Float.NaN, 0f),
                    "NaN input movement x was accepted");
            expectIllegalArgument(
                    () -> inputHost.sendInputEvent(
                            1, 0f, 0f, 0, 0, 0, 0, 0, false, false, "", false, 0f, 0f, 0f, Float.POSITIVE_INFINITY),
                    "infinite input movement y was accepted");

            error = host.runScript("globalThis.__smokeLifecycle.length = 0;", "smoke-view-life.js");
            check(error == null, "the view lifecycle reset failed: " + error);
            onMain(() -> view.onActivityPaused());
            waitFor(host, "globalThis.__smokeLifecycle.length === 1 && __smokeLifecycle[0] === 'hidden'", WAIT_LIMIT_MS);
            onMain(() -> view.onActivityResumed());
            waitFor(
                    host,
                    "globalThis.__smokeLifecycle.length === 2 && __smokeLifecycle[1] === 'shown'",
                    WAIT_LIMIT_MS);

            error = host.runScript(
                    "globalThis.__smokePadKey = () => { const p = __null3dHost.input.gamepads()[0]; return [p.connected, p.buttons[0]]; };",
                    "smoke-view-pad.js");
            check(error == null, "the view gamepad setup failed: " + error);
            onMain(() -> {
                KeyEvent padDown =
                        new KeyEvent(
                                downTime,
                                downTime + 12,
                                KeyEvent.ACTION_DOWN,
                                KeyEvent.KEYCODE_BUTTON_A,
                                0,
                                0,
                                0,
                                0,
                                0,
                                InputDevice.SOURCE_GAMEPAD);
                check(view.onKeyDown(KeyEvent.KEYCODE_BUTTON_A, padDown),
                        "the view refused the gamepad button");
            });
            waitFor(
                    host,
                    "(() => { const pad = __smokePadKey(); return pad[0] === true && pad[1] === 1; })()",
                    WAIT_LIMIT_MS);
            onMain(() -> {
                KeyEvent padUp =
                        new KeyEvent(
                                downTime,
                                downTime + 13,
                                KeyEvent.ACTION_UP,
                                KeyEvent.KEYCODE_BUTTON_A,
                                0,
                                0,
                                0,
                                0,
                                0,
                                InputDevice.SOURCE_GAMEPAD);
                check(view.onKeyUp(KeyEvent.KEYCODE_BUTTON_A, padUp),
                        "the view refused the gamepad release");
            });
            waitFor(
                    host,
                    "(() => { const pad = __smokePadKey(); return pad[0] === true && pad[1] === 0; })()",
                    WAIT_LIMIT_MS);
            final MotionEvent focusPad =
                    axisEvent(
                            downTime,
                            downTime + 14,
                            MotionEvent.ACTION_MOVE,
                            0,
                            MotionEvent.TOOL_TYPE_UNKNOWN,
                            0f,
                            0f,
                            new int[] {MotionEvent.AXIS_X, MotionEvent.AXIS_Y},
                            new float[] {0.25f, -0.5f},
                            InputDevice.SOURCE_JOYSTICK);
            onMain(() -> check(view.dispatchGenericMotionEvent(focusPad),
                    "view refused focus gamepad motion"));
            focusPad.recycle();
            waitFor(
                    host,
                    "(() => { const pad = __smokePad0(); return pad.connected === true && "
                            + "Math.abs(pad.axes[0] - 0.25) < 0.001; })()",
                    WAIT_LIMIT_MS);
            onMain(() -> view.onWindowFocusChanged(false));
            waitFor(
                    host,
                    "(() => { const pad = __smokePad0(); return pad.connected === true && "
                            + "pad.axes.every((value) => value === 0) && "
                            + "pad.buttons.every((value) => value === 0); })()",
                    WAIT_LIMIT_MS);
            onMain(() -> view.onWindowFocusChanged(true));
            onMain(() -> view.onInputDeviceRemoved(0));
            waitFor(
                    host,
                    "(() => { const pad = __smokePad0(); return pad.connected === false && "
                            + "pad.axes.every((value) => value === 0) && "
                            + "pad.buttons.every((value) => value === 0); })()",
                    WAIT_LIMIT_MS);

            error = host.runPlatformSelfCheck();
            check(error == null, "the platform self check failed: " + error);
            error = host.runPlatformPauseRaceCheck();
            check(error == null, "the platform pause race check failed: " + error);

            host.pause();
            error = host.runScript(
                    "if (__null3dHost.lifecycle.hidden() !== true) throw new Error('host pause did not hide');",
                    "smoke-pause-hidden.js");
            check(error == null, "the host pause hidden check failed: " + error);
            error = host.runPlatformPausedCheck();
            check(error == null, "the paused lifecycle check failed: " + error);
            check(!host.configureSurface(width, height, false),
                    "configure succeeded while paused");
            error = host.runAssetScript("smoke-paused.js");
            check(error == null, "the paused canvas script failed: " + error);
            waitFor(host, "globalThis.__smokePausedReady === true", WAIT_LIMIT_MS);
            host.resume();
            error = host.runScript(
                    "if (__null3dHost.lifecycle.hidden() !== false) throw new Error('host resume did not show');",
                    "smoke-resume-shown.js");
            check(error == null, "the host resume shown check failed: " + error);
            check(host.configureSurface(width, height, false),
                    "the window did not stay attached through a pause");
            check(host.attachSurface(surface), "attaching the same window again failed");
            check(host.configureSurface(width, height, false), "reconfigure after resume failed");
            // The finish script draws to the window again, so its first surface must be gone by then.
            host.releaseSurface();
            check(!host.configureSurface(width, height, false),
                    "configure succeeded after the window was released");
            check(host.attachSurface(surface), "attaching the released window again failed");
            check(host.configureSurface(width, height, false),
                    "reconfigure after the release failed");

            error = host.runPlatformSelfCheck();
            check(error == null, "the platform self check after resume failed: " + error);

            error = host.runAssetScript("smoke-finish.js");
            check(error == null, "the finish script failed: " + error);
            waitFor(host, "globalThis.__smokeAfterResumeReady === true", WAIT_LIMIT_MS);
            error = host.runScript(
                    "globalThis.__smokeRestartLock = 'pending';\n"
                            + "__null3dHost.input.requestPointerLock(1, undefined, () => {\n"
                            + "  __smokeRestartLock = 'locked';\n"
                            + "}, (error) => { __smokeRestartLock = 'failed:' + String(error); });",
                    "smoke-restart-lock.js");
            check(error == null, "the pre-restart lock script failed: " + error);
            waitFor(
                    host,
                    "globalThis.__smokeRestartLock === 'locked' && "
                            + "__null3dHost.input.pointerLocked(1) === true",
                    WAIT_LIMIT_MS);
            waitForMain(
                    () -> view.hasPointerCapture(),
                    "the view did not hold capture before restart");

            error = host.restartScriptContext();
            check(error == null, "the script context restart failed: " + error);
            error = host.runScript(
                    "const hooks = __null3dHost;\n"
                            + "if (hooks.sceneCanvasToken() !== 2) throw new Error('restart token ' + hooks.sceneCanvasToken());\n"
                            + "if (hooks.input.pointerLocked(2)) throw new Error('restart kept pointer lock');\n"
                            + "if (typeof globalThis.__smokeInput !== 'undefined') throw new Error('old global stayed');\n"
                            + "let rejected = false;\n"
                            + "try { hooks.view.info(1); } catch (error) { rejected = true; }\n"
                            + "if (!rejected) throw new Error('old scene token stayed accepted');\n"
                            + "if (!(hooks.view.info(2).width > 0)) throw new Error('new scene token has no view');",
                    "smoke-restart-check.js");
            check(error == null, "the restarted context check failed: " + error);
            waitForMain(
                    () -> !view.hasPointerCapture(),
                    "restart left the view holding pointer capture");
            error = host.runScript(
                    "globalThis.__smokeRestartView = [];\n"
                            + "__null3dHost.view.observe(2, (event) => { __smokeRestartView.push(event); });",
                    "smoke-restart-view.js");
            check(error == null, "the restarted view setup failed: " + error);
            onMain(() -> view.layout(0, 0, 1200, 600));
            waitFor(
                    host,
                    "(() => { const list = __smokeRestartView; if (list.length < 2) return false; "
                            + "const view = list[list.length - 1]; return view.orientation === 'landscape' && "
                            + "Math.abs(view.width - 800) < 0.01 && Math.abs(view.height - 400) < 0.01; })()",
                    WAIT_LIMIT_MS);
            onMain(() -> view.layout(0, 0, width, height));
            waitFor(
                    host,
                    "(() => { const view = __smokeRestartView[__smokeRestartView.length - 1]; "
                            + "return view.orientation === 'portrait' && "
                            + "Math.abs(view.width - " + (width / 1.5f) + ") < 0.01; })()",
                    WAIT_LIMIT_MS);
            onMain(() -> {
                WindowInsets custom =
                        new WindowInsets.Builder()
                                .setSystemWindowInsets(Insets.of(12, 24, 36, 48))
                                .build();
                check(view.dispatchApplyWindowInsets(custom) != null,
                        "view refused the window insets");
            });
            waitFor(
                    host,
                    "(() => { const view = __smokeRestartView[__smokeRestartView.length - 1]; "
                            + "return Math.abs(view.insets.left - 8) < 0.01 && "
                            + "Math.abs(view.insets.top - 16) < 0.01 && "
                            + "Math.abs(view.insets.right - 24) < 0.01 && "
                            + "Math.abs(view.insets.bottom - 32) < 0.01; })()",
                    WAIT_LIMIT_MS);
            final NativeHost failingRestartHost = host;
            onMain(() -> failingRestartHost.setPointerLockHandler(
                    (locked, unadjustedMovement, requestId) -> false));
            error = host.restartScriptContext();
            check(error == null, "the restart with failing capture handler failed: " + error);
            error = host.runScript(
                    "globalThis.__smokeRestartRefusal = 'pending';\n"
                            + "__null3dHost.input.requestPointerLock(3, undefined, () => {\n"
                            + "  __smokeRestartRefusal = 'resolved';\n"
                            + "}, (error) => {\n"
                            + "  __smokeRestartRefusal = 'rejected:' + String(error);\n"
                            + "});",
                    "smoke-restart-refusal.js");
            check(error == null, "the restart refusal script failed: " + error);
            waitFor(
                    host,
                    "__smokeRestartRefusal.includes('pointer capture is not available') && "
                            + "__null3dHost.input.pointerLocked(3) === false",
                    WAIT_LIMIT_MS);

            checkEventsDuringScript(host, surface, width, height);
            checkNextHost(host, surface, width, height);
            checkTimeToSave(surface, width, height);
            checkClosedHostsLeaveNothing(surface, width, height);

            Log.i(TAG, "NULL3D_ANDROID_SMOKE_OK width=" + width + " height=" + height);
        } catch (Throwable failure) {
            Log.e(TAG, "NULL3D_ANDROID_SMOKE_FAIL: " + Log.getStackTraceString(failure));
        } finally {
            if (host != null) {
                final NativeHost closing = host;
                try {
                    onMain(() -> view.unbindHost());
                } catch (Throwable ignored) {
                }
                closing.close();
            }
        }
    }

    /**
     * Sends the events of a pause, a lost window, a return and a touch while a script holds the
     * JavaScript thread. The UI thread must not wait for the script, and the script must then see
     * the events in their order.
     */
    private void checkEventsDuringScript(
            NativeHost host, Surface surface, int width, int height) throws Exception {
        String error = host.runScript(
                "globalThis.__smokeOrder = [];\n"
                        + "const order = (name) => { __smokeOrder.push(name); };\n"
                        + "__null3dHost.lifecycle.observe(order);\n"
                        + "__null3dHost.input.observeScene(3, (event) => order(event.kind));",
                "smoke-order-setup.js");
        check(error == null, "the event order setup failed: " + error);
        final long scriptMs = 3000;
        final AtomicBoolean ended = new AtomicBoolean();
        final Thread script = new Thread(() -> {
            host.runScript(
                    "const end = Date.now() + " + scriptMs + "; while (Date.now() < end);",
                    "smoke-busy.js");
            ended.set(true);
        }, "null3d-smoke-script");
        script.start();
        Thread.sleep(scriptMs / 6);
        final long[] waitedMs = {0};
        onMain(() -> {
            final long started = SystemClock.uptimeMillis();
            sendTouch(host, TOUCH_DOWN);
            host.pause();
            host.releaseSurface();
            check(host.attachSurface(surface), "attaching during a script failed");
            host.resume();
            check(host.configureSurface(width, height, false), "configure during a script failed");
            sendTouch(host, TOUCH_UP);
            host.emitLifecycle(NativeHost.LIFECYCLE_FOCUS_LOST);
            host.setSoundMuted(false);
            waitedMs[0] = SystemClock.uptimeMillis() - started;
        });
        final boolean waited = ended.get();
        script.join();
        check(!waited, "the UI thread waited for a script");
        check(waitedMs[0] < scriptMs / 3, "the UI thread waited " + waitedMs[0] + " ms");
        waitFor(
                host,
                "__smokeOrder.join() === 'pointerdown,hidden,shown,pointerup,hidden'",
                WAIT_LIMIT_MS);
        Log.i(TAG, "NULL3D_ANDROID_SMOKE_UI_WAIT_MS " + waitedMs[0]);
    }

    private static void sendTouch(NativeHost host, int type) {
        host.sendInputEvent(
                type,
                10f,
                10f,
                1,
                0,
                type == TOUCH_DOWN ? 1 : 0,
                0,
                TOUCH_POINTER,
                true,
                false,
                "",
                false,
                0f,
                0f);
    }

    /** Android still sends events to a view whose scene has ended. None of them may throw. */
    private void checkEventsAfterClose(
            NativeHost host, Surface surface, int width, int height) throws Exception {
        host.close();
        onMain(() -> {
            view.onWindowFocusChanged(false);
            view.onActivityPaused();
            view.onActivityResumed();
            view.onWindowFocusChanged(true);
            view.layout(0, 0, height, width);
            view.layout(0, 0, width, height);
            final long now = SystemClock.uptimeMillis();
            for (final int action : new int[] {MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP}) {
                final MotionEvent touch = MotionEvent.obtain(now, now, action, 10f, 10f, 0);
                touch.setSource(InputDevice.SOURCE_TOUCHSCREEN);
                view.dispatchTouchEvent(touch);
                touch.recycle();
            }
            view.onKeyDown(KeyEvent.KEYCODE_W, new KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_W));
            view.onKeyUp(KeyEvent.KEYCODE_W, new KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_W));
            host.pause();
            host.resume();
            host.releaseSurface();
            host.setSoundMuted(true);
            host.sendUiMessage("late", "{}");
            check(!host.attachSurface(surface), "a closed host took a window");
            check(!host.configureSurface(width, height, false), "a closed host took a size");
            check(!host.startSketch(1, "late.js", "", "", false), "a closed host took a sketch");
        });
        check("the native host is closed".equals(host.runScript("1", "smoke-late.js")),
                "a closed host did not refuse a script");
        check("the native host is closed".equals(host.restartScriptContext()),
                "a closed host did not refuse a restart");
        try {
            host.readAsset("smoke-finish.js");
        } catch (IOException expected) {
            return;
        }
        throw new IllegalStateException("a closed host read an asset");
    }

    /**
     * Asks for the next host while the first one is open, as a new activity does when a player leaves
     * a game and opens it again. The next host must wait for the first to close, and then work.
     */
    private void checkNextHost(
            NativeHost first, Surface surface, int width, int height) throws Exception {
        onMain(() -> {
            try {
                newHost().close();
            } catch (IllegalStateException expected) {
                return;
            }
            throw new IllegalStateException("two hosts were open at once");
        });
        final ExecutorService worker = Executors.newSingleThreadExecutor();
        try {
            final Future<NativeHost> opening = worker.submit(this::newHost);
            Thread.sleep(300);
            check(!opening.isDone(), "the next host did not wait for the open one");
            checkEventsAfterClose(first, surface, width, height);
            useAndClose(opening.get(WAIT_LIMIT_MS, TimeUnit.MILLISECONDS), surface, width, height);
        } finally {
            worker.shutdown();
        }
    }

    /**
     * A script saves in several steps when the app pauses, and the host closes at once. The steps
     * that fit in the time to save must reach the app, and a step that comes too late must not hold
     * the close.
     */
    private void checkTimeToSave(Surface surface, int width, int height) throws Exception {
        final long lateMs = 15_000;
        final Queue<String> messages = new ConcurrentLinkedQueue<>();
        final NativeHost host = newHost();
        final long start;
        try (host) {
            check(host.attachSurface(surface), "the saving host took no window");
            check(host.configureSurface(width, height, false), "the saving host took no size");
            host.setUiBridge(new NativeUiBridge() {
                @Override
                public void onUiMessage(String name, String json) {
                    messages.add(name);
                }

                @Override
                public void onLabelFrame(
                        int viewToken, int bindingEpoch, int presentedFrame, byte[] bytes) {}

                @Override
                public void clearLabels(int viewToken) {}

                @Override
                public void onStartResult(int token, boolean ok, String error) {}

                @Override
                public void onSketchStopped(String failure, boolean tooHeavy) {}
            });
            final String error = host.runScript(
                    "const send = (name) => __null3dHost.ui.sendMessage(name, '{}');\n"
                            + "const wait = (ms) =>\n"
                            + "  new Promise((done) => { __null3dHost.setTimeout(done, ms); });\n"
                            + "__null3dHost.lifecycle.observe(async (event) => {\n"
                            + "  if (event === 'closing') send('closing');\n"
                            + "  if (event !== 'hidden') return;\n"
                            + "  __null3dHost.lifecycle.beginSave();\n"
                            + "  send('begun');\n"
                            + "  await wait(300);\n"
                            + "  send('saved');\n"
                            + "  await wait(" + lateMs + ");\n"
                            + "  send('late');\n"
                            + "});",
                    "save.js");
            check(error == null, "the saving script failed: " + error);
            host.pause();
            start = SystemClock.elapsedRealtime();
        }
        final long closeMs = SystemClock.elapsedRealtime() - start;
        Log.i(TAG, "NULL3D_ANDROID_SMOKE_SAVE " + messages + ", closed after " + closeMs + " ms");
        check(messages.toString().equals("[begun, closing, saved]"), "the save ended wrongly: " + messages);
        check(closeMs < lateMs, "a late save held the close for " + closeMs + " ms");

        // No save, one that ends at once, one of half a second, and one that never ends.
        final long[] saves = {-1, 0, 500, 60_000};
        final StringBuilder times = new StringBuilder();
        for (final long saveMs : saves) {
            final NativeHost saving = newHost();
            final long left;
            try (saving) {
                final String failure = saving.runScript(
                        "const life = __null3dHost.lifecycle;\n"
                                + "life.observe((event) => {\n"
                                + "  if (event !== 'closing' || " + saveMs + " < 0) return;\n"
                                + "  life.beginSave();\n"
                                + "  if (" + saveMs + " === 0) life.endSave();\n"
                                + "  else __null3dHost.setTimeout(() => life.endSave(), " + saveMs + ");\n"
                                + "});",
                        "timed-save.js");
                check(failure == null, "the timed save failed: " + failure);
                saving.pause();
                left = SystemClock.elapsedRealtime();
            }
            final long closed = SystemClock.elapsedRealtime() - left;
            times.append(' ').append(saveMs).append(':').append(closed);
            final long least = Math.min(Math.max(saveMs, 0), 1_000);
            check(
                    closed >= least && closed < least + 500,
                    "a close with a save of " + saveMs + " ms took " + closed + " ms");
        }
        Log.i(TAG, "NULL3D_ANDROID_SMOKE_SAVE_TIMES" + times);
        checkTimeToSaveWhenBusy(1_500, false, "closing", 500, false, true);
        checkTimeToSaveWhenBusy(1_500, false, "closing", 300, true, true);
        checkTimeToSaveWhenBusy(1_500, false, "closing", 700, true, true);
        checkTimeToSaveWhenBusy(3_000, false, "hidden", 700, true, true);
        checkTimeToSaveWhenBusy(3_700, false, "closing", 200, false, true);
        checkTimeToSaveWhenBusy(1_000, false, "closing", 2_000, false, false);
        checkTimeToSaveWhenBusy(3_600, false, "closing", 2_000, false, false);
        checkTimeToSaveWhenBusy(10_000, true, "closing", 0, true, false);
    }

    /**
     * A script in a long step hears late that the player leaves. It must still have its time to save,
     * also when its listener for the event does the work of the save before it returns. A save that takes
     * too long must not hold the close, and neither must a step that calls the host. Such a step is
     * broken off, and the script may not save after that, also when it catches the error: its state can
     * be half changed.
     */
    private void checkTimeToSaveWhenBusy(
            long busyMs, boolean calls, String event, long saveMs, boolean inListener, boolean saves)
            throws Exception {
        final String save =
                "ui.sendMessage('saved', '{}');\n"
                        + "lifecycle.endSave();\n";
        final CountDownLatch busy = new CountDownLatch(1);
        final AtomicBoolean saved = new AtomicBoolean();
        final NativeHost host = newHost();
        final long left;
        try (host) {
            host.setUiBridge(new NativeUiBridge() {
                @Override
                public void onUiMessage(String name, String json) {
                    if ("busy".equals(name)) busy.countDown();
                    else saved.set(true);
                }

                @Override
                public void onLabelFrame(
                        int viewToken, int bindingEpoch, int presentedFrame, byte[] bytes) {}

                @Override
                public void clearLabels(int viewToken) {}

                @Override
                public void onStartResult(int token, boolean ok, String error) {}

                @Override
                public void onSketchStopped(String failure, boolean tooHeavy) {}
            });
            final String failure = host.runScript(
                    "const { lifecycle, setTimeout, ui } = __null3dHost;\n"
                            + "const work = (ms) => {\n"
                            + "  const end = Date.now() + ms;\n"
                            + "  while (Date.now() < end);\n"
                            + "};\n"
                            + "const call = (ms) => {\n"
                            + "  const end = Date.now() + ms;\n"
                            + "  try { while (Date.now() < end) lifecycle.hidden(); } catch {}\n"
                            + "};\n"
                            + "lifecycle.observe((event) => {\n"
                            + "  if (event !== '" + event + "') return;\n"
                            + "  lifecycle.beginSave();\n"
                            + (inListener
                                    ? "  work(" + saveMs + ");\n" + save
                                    : "  setTimeout(() => {\n" + save + "}, " + saveMs + ");\n")
                            + "});\n"
                            + "setTimeout(() => {\n"
                            + "  ui.sendMessage('busy', '{}');\n"
                            + "  " + (calls ? "call" : "work") + "(" + busyMs + ");\n"
                            + "}, 0);",
                    "busy-save.js");
            check(failure == null, "the busy script failed: " + failure);
            check(busy.await(10, TimeUnit.SECONDS), "the busy script did not start");
            left = SystemClock.elapsedRealtime();
            host.pause();
        }
        final long closed = SystemClock.elapsedRealtime() - left;
        final String kind =
                "busy " + busyMs + " ms" + (calls ? " with calls" : "") + ", " + event + " " + saveMs
                        + " ms" + (inListener ? " in the listener" : "");
        Log.i(
                TAG,
                "NULL3D_ANDROID_SMOKE_SAVE_BUSY " + kind + ": " + saved.get() + " after " + closed + " ms");
        check(saved.get() == saves, "a script that was busy when the player left saved wrongly: " + kind);
        check(closed < 5_000, "a close with a busy script took " + closed + " ms: " + kind);
    }

    /** Runs every service of a host once, with a worker, an image and the GPU, and closes the host. */
    private void useAndClose(
            NativeHost host, Surface surface, int width, int height) throws Exception {
        try (host) {
            check(host.attachSurface(surface), "a later host took no window");
            check(host.configureSurface(width, height, false), "a later host took no size");
            final String error = host.runAssetScript("smoke-start.js");
            check(error == null, "the start script failed in a later host: " + error);
            waitFor(host, STARTED_CONDITION, WAIT_LIMIT_MS);
        }
    }

    /**
     * Opens and closes hosts, and counts the threads and the open files of the process after some of
     * them. The first hosts fill pools that the system keeps. After that, the allowance is smaller
     * than the number of hosts, so one file or thread left by each host fails the test.
     */
    private void checkClosedHostsLeaveNothing(
            Surface surface, int width, int height) throws Exception {
        final int hosts = 10;
        final int allowance = 5;
        for (int opening = 0; opening < 3; opening++) useAndClose(newHost(), surface, width, height);
        final int threads = settledCount("task");
        final int files = settledCount("fd");
        for (int opening = 0; opening < hosts; opening++) {
            useAndClose(newHost(), surface, width, height);
        }
        final int lastThreads = settledCount("task");
        final int lastFiles = settledCount("fd");
        final String counts =
                "threads " + threads + " to " + lastThreads + ", files " + files + " to " + lastFiles;
        Log.i(TAG, "NULL3D_ANDROID_SMOKE_HOSTS " + hosts + ": " + counts);
        check(
                lastThreads <= threads + allowance && lastFiles <= files + allowance,
                "closed hosts left something open: " + counts);
    }

    /**
     * The fewest entries of a folder of this process in one second, as short work comes and goes. Two
     * kinds of files do not count: the fences of the last frames, which Android keeps with the window
     * up to a fixed number, and the pipes of the emulator's graphics driver.
     */
    private static int settledCount(String folder) throws InterruptedException {
        int fewest = Integer.MAX_VALUE;
        for (int look = 0; look < 10; look++) {
            final File[] entries = new File("/proc/self/" + folder).listFiles();
            check(entries != null, "cannot list /proc/self/" + folder);
            int count = 0;
            for (final File entry : entries) {
                String target = "";
                try {
                    target = Os.readlink(entry.getPath());
                } catch (ErrnoException notALink) {
                    // A thread has no target, and a file can close between the list and this look.
                }
                if (!target.contains("sync_file") && !target.contains("goldfish_pipe")) count++;
            }
            fewest = Math.min(fewest, count);
            Thread.sleep(100);
        }
        return fewest;
    }

    private NativeHost newHost() {
        return new NativeHost(this, 1.5f);
    }

    private static final class Record {
        int type;
        float x;
        float y;
        int pointerId;
        int button;
        int buttons;
        int modifiers;
        int pointerKind;
        boolean primary;
        boolean locked;
        String key;
        boolean repeat;
        float wheelX;
        float wheelY;
        float movementX;
        float movementY;
    }

    private static final class Recorder implements SceneInput.Sink {
        final java.util.List<Record> events = new java.util.ArrayList<>();

        @Override
        public void sendInputEvent(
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
            final Record record = new Record();
            record.type = type;
            record.x = x;
            record.y = y;
            record.pointerId = pointerId;
            record.button = button;
            record.buttons = buttons;
            record.modifiers = modifiers;
            record.pointerKind = pointerKind;
            record.primary = primary;
            record.locked = locked;
            record.key = key;
            record.repeat = repeat;
            record.wheelX = wheelX;
            record.wheelY = wheelY;
            record.movementX = movementX;
            record.movementY = movementY;
            events.add(record);
        }
    }

    private static String describe(Record event) {
        return "type=" + event.type + " x=" + event.x + " y=" + event.y
                + " id=" + event.pointerId + " button=" + event.button
                + " buttons=" + event.buttons + " modifiers=" + event.modifiers
                + " kind=" + event.pointerKind + " primary=" + event.primary
                + " locked=" + event.locked + " key=" + event.key
                + " repeat=" + event.repeat + " wheel=" + event.wheelX + "," + event.wheelY
                + " movement=" + event.movementX + "," + event.movementY;
    }

    private static void checkRecords(Recorder recorder) {
        final java.util.List<Record> events = recorder.events;
        check(events.size() == 17, "scene input record count is " + events.size());
        Record event = events.get(0);
        check(event.type == 2 && event.pointerId == 0 && event.pointerKind == 2 && event.primary,
                "pointer down 0 record differs");
        check(event.x == 10f && event.y == 20f && event.buttons == 1, "pointer down 0 coords differ");
        event = events.get(1);
        check(event.type == 2 && event.pointerId == 1 && !event.primary
                        && event.x == 30f && event.y == 40f && event.buttons == 1,
                "pointer down 1 record differs");
        event = events.get(2);
        check(event.type == 1 && event.pointerId == 0 && event.x == 15f && event.y == 25f,
                "historical move 0 record differs: " + describe(event));
        event = events.get(3);
        check(event.type == 1 && event.pointerId == 1 && event.x == 35f && event.y == 45f,
                "historical move 1 record differs: " + describe(event));
        event = events.get(4);
        check(event.type == 1 && event.pointerId == 0 && event.x == 20f && event.y == 30f,
                "current move 0 record differs: " + describe(event));
        event = events.get(5);
        check(event.type == 1 && event.pointerId == 1 && event.x == 40f && event.y == 50f,
                "current move 1 record differs: " + describe(event));
        int pointerUps = 0;
        boolean up0 = false;
        boolean up1 = false;
        for (int index = 6; index < 8; index++) {
            event = events.get(index);
            if (event.type != 3 || event.buttons != 0 || event.pointerKind != 2) continue;
            pointerUps++;
            if (event.pointerId == 0 && event.primary
                    && event.x == 20f && event.y == 30f) up0 = true;
            if (event.pointerId == 1 && !event.primary
                    && event.x == 40f && event.y == 50f) up1 = true;
        }
        check(pointerUps == 2 && up0 && up1, "cancel pointer up records differ");
        event = events.get(8);
        check(event.type == 1 && event.pointerId == 3 && event.pointerKind == 0
                        && event.x == 50f && event.y == 100f,
                "hover move record differs");
        event = events.get(9);
        check(event.type == 9 && event.pointerId == 3 && event.x == 50f && event.y == 100f,
                "hover leave record differs");
        event = events.get(10);
        check(event.type == 6 && event.wheelX == 100f && event.wheelY == 100f,
                "wheel record differs");
        event = events.get(11);
        check(event.type == 4 && "KeyA".equals(event.key) && event.modifiers == 1 && !event.repeat,
                "key down record differs");
        event = events.get(12);
        check(event.type == 4 && "KeyA".equals(event.key) && event.repeat,
                "key repeat record differs");
        event = events.get(13);
        check(event.type == 5 && "KeyA".equals(event.key) && event.modifiers == 1,
                "key up record differs");
        event = events.get(14);
        check(event.type == 4 && "KeyB".equals(event.key) && !event.repeat,
                "held key down record differs");
        event = events.get(15);
        check(event.type == 5 && "KeyB".equals(event.key), "released held key record differs");
        event = events.get(16);
        check(event.type == 1 && event.locked && event.x == 0f && event.y == 0f
                        && event.movementX == 3f && event.movementY == 4f,
                "captured pointer move record differs: " + describe(event));
    }

    private static MotionEvent pointerEvent(
            long downTime,
            long eventTime,
            int action,
            int[] ids,
            int[] tools,
            float[] xs,
            float[] ys) {
        final MotionEvent.PointerProperties[] properties =
                new MotionEvent.PointerProperties[ids.length];
        final MotionEvent.PointerCoords[] coords = new MotionEvent.PointerCoords[ids.length];
        for (int index = 0; index < ids.length; index++) {
            properties[index] = new MotionEvent.PointerProperties();
            properties[index].id = ids[index];
            properties[index].toolType = tools[index];
            coords[index] = new MotionEvent.PointerCoords();
            coords[index].x = xs[index];
            coords[index].y = ys[index];
        }
        final int source =
                tools[0] == MotionEvent.TOOL_TYPE_MOUSE
                        ? InputDevice.SOURCE_MOUSE
                        : InputDevice.SOURCE_TOUCHSCREEN;
        return MotionEvent.obtain(
                downTime,
                eventTime,
                action,
                ids.length,
                properties,
                coords,
                0,
                0,
                1f,
                1f,
                0,
                0,
                source,
                0);
    }

    private static MotionEvent axisEvent(
            long downTime,
            long eventTime,
            int action,
            int id,
            int tool,
            float x,
            float y,
            int[] axes,
            float[] values) {
        return axisEvent(
                downTime,
                eventTime,
                action,
                id,
                tool,
                x,
                y,
                axes,
                values,
                InputDevice.SOURCE_MOUSE);
    }

    private static MotionEvent axisEvent(
            long downTime,
            long eventTime,
            int action,
            int id,
            int tool,
            float x,
            float y,
            int[] axes,
            float[] values,
            int source) {
        final MotionEvent.PointerProperties property = new MotionEvent.PointerProperties();
        property.id = id;
        property.toolType = tool;
        final MotionEvent.PointerCoords coords = new MotionEvent.PointerCoords();
        coords.x = x;
        coords.y = y;
        for (int index = 0; index < axes.length; index++) {
            coords.setAxisValue(axes[index], values[index]);
        }
        return MotionEvent.obtain(
                downTime,
                eventTime,
                action,
                1,
                new MotionEvent.PointerProperties[] {property},
                new MotionEvent.PointerCoords[] {coords},
                0,
                0,
                1f,
                1f,
                0,
                0,
                source,
                0);
    }

    private static void checkCancelReleasesKeys(long now) {
        final Recorder recorder = new Recorder();
        final SceneInput input = new SceneInput(recorder, 2.0f);
        final MotionEvent down =
                pointerEvent(
                        now,
                        now,
                        MotionEvent.ACTION_DOWN,
                        new int[] {5},
                        new int[] {MotionEvent.TOOL_TYPE_FINGER},
                        new float[] {20f},
                        new float[] {40f});
        check(input.onTouchEvent(down), "cancel setup pointer down was refused");
        down.recycle();
        final KeyEvent key =
                new KeyEvent(now, now + 1, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_C, 0);
        check(input.onKeyEvent(key), "cancel setup key down was refused");
        final MotionEvent cancel =
                pointerEvent(
                        now,
                        now + 2,
                        MotionEvent.ACTION_CANCEL,
                        new int[] {5},
                        new int[] {MotionEvent.TOOL_TYPE_FINGER},
                        new float[] {20f},
                        new float[] {40f});
        check(input.onTouchEvent(cancel), "cancel was refused");
        cancel.recycle();
        check(recorder.events.size() == 4, "cancel event count is " + recorder.events.size());
        check(recorder.events.get(0).type == 2 && recorder.events.get(1).type == 4
                        && "KeyC".equals(recorder.events.get(1).key)
                        && recorder.events.get(2).type == 3 && recorder.events.get(3).type == 5
                        && "KeyC".equals(recorder.events.get(3).key),
                "cancel did not release the held key");
    }

    private interface ThrowingAction {
        void run();
    }

    private static void expectIllegalArgument(ThrowingAction action, String message) {
        try {
            action.run();
        } catch (IllegalArgumentException expected) {
            return;
        }
        throw new IllegalStateException(message);
    }

    private interface MainAction {
        void run() throws Exception;
    }

    private <T> T onMainValue(java.util.function.Supplier<T> supplier) throws Exception {
        final AtomicReference<T> value = new AtomicReference<>();
        onMain(() -> value.set(supplier.get()));
        return value.get();
    }

    private void waitForMain(java.util.function.BooleanSupplier condition, String message)
            throws Exception {
        final long deadline = System.currentTimeMillis() + WAIT_LIMIT_MS;
        final boolean[] satisfied = {false};
        while (System.currentTimeMillis() < deadline) {
            onMain(() -> satisfied[0] = condition.getAsBoolean());
            if (satisfied[0]) return;
            Thread.sleep(20);
        }
        throw new IllegalStateException(message);
    }

    private void onMain(MainAction action) throws Exception {
        final CountDownLatch done = new CountDownLatch(1);
        final AtomicReference<Throwable> failure = new AtomicReference<>();
        handler.post(() -> {
            try {
                action.run();
            } catch (Throwable error) {
                failure.set(error);
            } finally {
                done.countDown();
            }
        });
        check(done.await(WAIT_LIMIT_MS, TimeUnit.MILLISECONDS), "the main thread action timed out");
        final Throwable error = failure.get();
        if (error != null) {
            if (error instanceof Exception) throw (Exception) error;
            throw new IllegalStateException(error);
        }
    }

    private static void checkJniText(NativeHost host) {
        final String literal = "héllo 😀 \u0000 end";
        String error = host.runScript("globalThis.__smokeJniText = '" + literal + "';", "jni-source.js");
        check(error == null, "runScript failed for Unicode source: " + error);
        error = host.runScript("throw new Error(globalThis.__smokeJniText);", "jni-error.js");
        check(error != null, "runScript did not return the thrown error");
        check(error.equals("jni-error.js: Error: " + literal),
                "runScript error text differs: " + error);
        error = host.runScript("function (", "jni-syntax.js");
        check(error != null && error.contains("jni-syntax.js"),
                "runScript did not report a syntax error: " + error);
    }

    private static void waitFor(NativeHost host, String condition, long timeoutMs)
            throws InterruptedException {
        final long deadline = System.currentTimeMillis() + timeoutMs;
        String error = "pending";
        final String script =
                "if (globalThis.__smokeWorkerError) throw new Error(globalThis.__smokeWorkerError);\n"
                        + "if (globalThis.__smokeImageError) throw new Error(globalThis.__smokeImageError);\n"
                        + "if (globalThis.__smokeGpuError) throw new Error(globalThis.__smokeGpuError);\n"
                        + "if (globalThis.__smokePausedError) throw new Error(globalThis.__smokePausedError);\n"
                        + "if (globalThis.__smokePointerLock === 'failed') "
                        + "throw new Error('pointer lock request failed: ' + globalThis.__smokePointerLockError);\n"
                        + "if (!(" + condition + ")) throw new Error('pending');";
        while (System.currentTimeMillis() < deadline) {
            error = host.runScript(script, "smoke-wait.js");
            if (error == null) return;
            Thread.sleep(10);
        }
        throw new IllegalStateException("the JS smoke checks timed out: " + error);
    }

    private static void expectIoFailure(
            NativeHost host, String path, long offset, long length, String contains) {
        try {
            host.readAssetRange(path, offset, length);
        } catch (IOException expected) {
            final String message = String.valueOf(expected.getMessage());
            check(message.contains(contains),
                    "the asset range error differs: expected \"" + contains + "\", got " + message);
            return;
        }
        throw new IllegalStateException("the asset range read should have failed: " + path);
    }

    private static void expectReadFailure(NativeHost host, String path, String contains) {
        try {
            host.readAsset(path);
        } catch (IOException expected) {
            final String message = String.valueOf(expected.getMessage());
            check(message.contains(contains),
                    "the asset error differs: expected \"" + contains + "\", got " + message);
            return;
        }
        throw new IllegalStateException("the asset read should have failed: " + path);
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new IllegalStateException(message);
    }
}
