package dev.null3d.nativehost.live;

import android.app.Activity;
import android.app.Dialog;
import android.content.pm.ActivityInfo;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.widget.SeekBar;

import dev.null3d.nativehost.NativeHost;
import dev.null3d.nativehost.Null3dSceneView;

import java.util.List;
import java.util.Locale;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Drives the live Creek activity through the controls, scene input, rotation and activity
 * lifecycle with synthetic events and checks the observable results. The probe runs only when the
 * interaction_probe intent extra is set.
 */
final class CreekInteractionProbe {
    private static final String TAG = "Null3DCreekProbe";
    private static final long UI_TIMEOUT_MS = 10_000;
    private static final long JS_TIMEOUT_MS = 30_000;
    private static final long FINGER_TIMEOUT_MS = 60_000;
    private static final double STILL_POSE_EPSILON = 0.01;
    private static final double MOVED_POSE_EPSILON = 0.02;

    private final Activity activity;
    private final NativeHost host;
    private final Null3dSceneView sceneView;
    private final CreekControlsView controls;
    private final boolean waitsForFinger;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final AtomicInteger pauseCount = new AtomicInteger();
    private final AtomicInteger resumeCount = new AtomicInteger();
    private final AtomicInteger focusLossCount = new AtomicInteger();
    private final AtomicInteger focusGainCount = new AtomicInteger();

    CreekInteractionProbe(
            Activity activity,
            NativeHost host,
            Null3dSceneView sceneView,
            CreekControlsView controls,
            boolean waitsForFinger) {
        this.activity = activity;
        this.host = host;
        this.sceneView = sceneView;
        this.controls = controls;
        this.waitsForFinger = waitsForFinger;
    }

    void start() {
        new Thread(this::runProbe, "null3d-creek-interaction").start();
    }

    void onPaused() {
        final int count = pauseCount.incrementAndGet();
        Log.i(TAG, "NULL3D_CREEK_PROBE_LIFECYCLE paused count=" + count);
    }

    void onResumed() {
        final int count = resumeCount.incrementAndGet();
        Log.i(TAG, "NULL3D_CREEK_PROBE_LIFECYCLE resumed count=" + count);
    }

    void onWindowFocus(boolean hasFocus) {
        if (hasFocus) {
            final int count = focusGainCount.incrementAndGet();
            Log.i(TAG, "NULL3D_CREEK_PROBE_FOCUS gained count=" + count);
        } else {
            final int count = focusLossCount.incrementAndGet();
            Log.i(TAG, "NULL3D_CREEK_PROBE_FOCUS lost count=" + count);
        }
    }

    private void runProbe() {
        try {
            logStage("start");
            waitForControlsModel();
            checkModelCoverage();

            tapView(controls.toggleView());
            waitForUi(() -> controls.isPanelOpen(), "the control panel did not open");
            sleep(150);

            tapButton("camera", "Manual", false);
            waitForButton("camera", "Manual", false, true, "the camera did not switch to Manual");
            check("camera", true);
            tapButton("camera", "Reset", false);
            waitForButton("camera", "Auto", false, true, "Reset did not return the camera to Auto");
            check("reset", true);
            tapButton("camera", "Manual", false);
            waitForButton("camera", "Manual", false, true, "the camera did not return to Manual");
            check("camera-after-reset", true);

            exerciseHourSlider();
            exerciseMoodButton();
            exerciseEffects();
            exerciseQuality();
            clickTab("camera");
            waitForButton("camera", "Manual", false, true, "the camera tab lost Manual");

            sleep(500);
            settleStill("before-touch");
            saveFrame("before");
            dragScene(0.18f, 0.35f, 0.22f, 0.32f, 4, 45);
            sleep(120);
            saveFrame("after");
            checkSaved("touch-drag", true);
            check("touch-drag", true);

            settleStill("before-pinch");
            saveFrame("before");
            pinchScene(0.28f, 0.40f, 0.10f, 0.08f, 4, 45);
            sleep(120);
            saveFrame("after");
            checkSaved("pinch", true);
            check("pinch", true);

            settleStill("before-wheel");
            saveFrame("before");
            dispatchWheel(0.22f, 0.35f);
            sleep(120);
            saveFrame("after");
            checkSaved("wheel", true);
            check("wheel", true);

            settleStill("before-key");
            focusScene();
            saveFrame("before");
            dispatchKey(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_W);
            sleep(180);
            saveFrame("after");
            checkSaved("key-w", true);
            dispatchKey(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_W);
            check("key-w", true);

            settleStill("before-gamepad");
            saveFrame("before");
            setGamepad(true);
            sleep(220);
            saveFrame("after");
            checkSaved("gamepad", true);
            setGamepad(false);
            sleep(500);
            check("gamepad", true);

            settleStill("before-panel-drag");
            dragPanelBackground();
            sleep(150);
            checkStill("panel-drag");
            waitForUi(() -> controls.isPanelOpen(), "the panel closed during its own drag");
            tapButton("camera", "Manual", false);
            waitForButton("camera", "Manual", false, true, "Manual state changed on a panel drag");
            check("panel-drag", true);

            settleStill("before-scene-over-hud");
            saveFrame("before");
            dragScene(0.63f, 0.47f, 0.68f, 0.47f, 4, 45);
            sleep(120);
            saveFrame("after");
            checkSaved("scene-drag-crossing-hud", true);
            waitForUi(() -> controls.isPanelOpen(), "the panel closed during a scene drag");
            check("scene-drag-crossing-hud", true);

            settleStill("before-split");
            saveFrame("before");
            multiTouchSplit();
            sleep(120);
            saveFrame("after");
            checkSaved("multitouch-split", true);
            waitForUi(() -> controls.isPanelOpen(), "the panel closed during a multi-touch split");
            check("multitouch-split", true);

            if (waitsForFinger) exerciseFinger();

            settleStill("before-rotation");
            exerciseRotation();
            exerciseHomeResume();
            exerciseFocusLoss();

            readUiStats();
            Log.i(
                    TAG,
                    "NULL3D_CREEK_INTERACTION_OK {"
                            + "\"controls\":true,"
                            + "\"touch\":true,"
                            + "\"pinch\":true,"
                            + "\"wheel\":true,"
                            + "\"keys\":true,"
                            + "\"gamepad\":true,"
                            + "\"multiTouchSplit\":true,"
                            + "\"rotation\":true,"
                            + "\"pauseResume\":true,"
                            + "\"focusLoss\":true,"
                            + "\"heldTouchPause\":true,"
                            + "\"heldTouchFocus\":true,"
                            + "\"pauseCount\":"
                            + pauseCount.get()
                            + ",\"resumeCount\":"
                            + resumeCount.get()
                            + ",\"focusLossCount\":"
                            + focusLossCount.get()
                            + ",\"focusGainCount\":"
                            + focusGainCount.get()
                            + "}");
        } catch (Throwable failure) {
            Log.e(TAG, "NULL3D_CREEK_INTERACTION_FAIL " + singleLine(failure));
            Log.e(TAG, Log.getStackTraceString(failure));
        }
    }

    private void waitForControlsModel() throws Exception {
        waitForUi(
                () -> {
                    final CreekHud.Model current = controls.currentModel();
                    return current != null && !current.groups.isEmpty() && controls.getVisibility() == View.VISIBLE;
                },
                "the hud control model did not arrive");
        check("model", true);
    }

    private void checkModelCoverage() throws Exception {
        final CreekHud.Model model = currentModel();
        final CreekHud.Group camera = group(model, "camera");
        final CreekHud.Group hour = group(model, "hour");
        final CreekHud.Group atmosphere = group(model, "atmosphere");
        final CreekHud.Group lighting = group(model, "lighting");
        final CreekHud.Group post = group(model, "post");
        final CreekHud.Group quality = group(model, "quality");
        check(camera != null && camera.radio, "the camera control group is missing");
        check(button(camera, "Auto", false) != null, "the Auto camera control is missing");
        check(button(camera, "Manual", false) != null, "the Manual camera control is missing");
        check(button(camera, "Reset", false) != null, "the Reset camera control is missing");
        check(hour != null && hour.slider != null, "the time of day controls are missing");
        check(button(hour, "Auto", false) != null, "the mood Auto control is missing");
        check(button(hour, "Studio", false) != null, "the mood Studio control is missing");
        check(atmosphere != null && !atmosphere.buttons.isEmpty(), "the atmosphere controls are missing");
        check(lighting != null && !lighting.buttons.isEmpty(), "the lighting controls are missing");
        check(post != null && !post.buttons.isEmpty(), "the post controls are missing");
        check(quality != null && !quality.buttons.isEmpty(), "the quality controls are missing");
        check(button(quality, "lod", true) != null, "the LOD quality control is missing");
        Log.i(
                TAG,
                "NULL3D_CREEK_PROBE_MODEL {"
                        + "\"groups\":"
                        + model.groups.size()
                        + ",\"cameraButtons\":"
                        + camera.buttons.size()
                        + ",\"atmosphereButtons\":"
                        + atmosphere.buttons.size()
                        + ",\"qualityButtons\":"
                        + quality.buttons.size()
                        + "}");
    }

    private void exerciseHourSlider() throws Exception {
        clickTab("hour");
        sleep(200);
        final CreekHud.Slider before = group(currentModel(), "hour").slider;
        check(before != null, "the hour slider is missing");
        final SeekBar slider = ui(() -> controls.sliderView("hour"));
        check(slider != null, "the hour slider view is missing");
        dragViewFraction(slider, 0.25f, 0.75f, 5, 45);
        final double startValue = before.value;
        waitForUi(
                () -> {
                    final CreekHud.Group hour = group(controls.currentModel(), "hour");
                    return hour != null
                            && hour.slider != null
                            && Math.abs(hour.slider.value - startValue) > 0.25;
                },
                "the hour slider did not reach the sketch");
        check("hour-slider", true);
    }

    private void exerciseMoodButton() throws Exception {
        tapButton("hour", "Studio", false);
        waitForButton("hour", "Studio", false, true, "the Studio mood did not turn on");
        tapButton("hour", "Studio", false);
        waitForButton("hour", "Studio", false, false, "the Studio mood did not turn off");
        check("mood", true);
    }

    private void exerciseEffects() throws Exception {
        clickTab("atmosphere");
        sleep(200);
        final CreekHud.Button fog = ui(() -> button(group(controls.currentModel(), "atmosphere"), "fog", false));
        check(fog != null, "the fog effect control is missing");
        final boolean before = fog.active;
        tapButton("atmosphere", "fog", false);
        waitForButton("atmosphere", "fog", false, !before, "the fog switch did not change");
        tapButton("atmosphere", "fog", false);
        waitForButton("atmosphere", "fog", false, before, "the fog switch did not change back");
        check("effects", true);
    }

    private void exerciseQuality() throws Exception {
        clickTab("quality");
        sleep(200);
        tapButton("quality", "low", false);
        waitForButton("quality", "low", false, true, "the Low quality control is not active");
        final CreekHud.Button lod = ui(() -> button(group(controls.currentModel(), "quality"), "lod", true));
        check(lod != null, "the LOD control is missing");
        final boolean before = lod.active;
        performClick("quality", "lod", true);
        waitForButton("quality", "lod", true, !before, "the LOD switch did not change");
        performClick("quality", "lod", true);
        waitForButton("quality", "lod", true, before, "the LOD switch did not change back");
        check("quality", true);
    }

    private void performClick(String groupName, String id, boolean extra) throws Exception {
        ui(
                () -> {
                    final View view = controls.buttonView(groupName, id, extra);
                    check(view != null, "missing control view " + groupName + "/" + id);
                    view.performClick();
                    return null;
                });
        sleep(80);
    }

    /**
     * Waits for a touch that comes through the phone's own input system, as a finger's does. The
     * test runner drags over the scene once the log says that the probe is ready.
     */
    private void exerciseFinger() throws Exception {
        settleStill("before-finger");
        saveFrame("before");
        logStage("finger-ready");
        runJsTask(
                "const deadline = Date.now() + "
                        + FINGER_TIMEOUT_MS
                        + ";\n"
                        + "for (;;) {\n"
                        + "  await __null3dCreekProbeKit.saveFrame('after');\n"
                        + "  const result = __null3dCreekProbeKit.compareFrames('before', 'after');\n"
                        + "  if (result.poseDelta >= " + MOVED_POSE_EPSILON + ") {\n"
                        + "    __null3dHost.log('info', 'NULL3D_CREEK_PROBE_MOVED \"finger\" ' + JSON.stringify(result));\n"
                        + "    break;\n"
                        + "  }\n"
                        + "  if (Date.now() >= deadline) throw new Error('no finger moved the camera: ' + JSON.stringify(result));\n"
                        + "  await __null3dCreekProbeKit.waitFrames(10);\n"
                        + "}",
                "finger",
                FINGER_TIMEOUT_MS + JS_TIMEOUT_MS);
        check("finger", true);
    }

    private void exerciseRotation() throws Exception {
        logStage("rotation-start");
        final int token = ui(sceneView::viewToken);
        final boolean startLandscape = ui(() -> sceneView.getWidth() > sceneView.getHeight());
        final boolean firstLandscape = !startLandscape;
        final String firstLabel = firstLandscape ? "landscape" : "portrait";
        final int firstOrientation =
                firstLandscape
                        ? ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
                        : ActivityInfo.SCREEN_ORIENTATION_PORTRAIT;
        final int restoreOrientation =
                startLandscape
                        ? ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
                        : ActivityInfo.SCREEN_ORIENTATION_PORTRAIT;
        final String restoreLabel = startLandscape ? "landscape" : "portrait";
        setOrientation(firstOrientation);
        waitForUi(
                () -> (sceneView.getWidth() > sceneView.getHeight()) == firstLandscape,
                "the view did not rotate to " + firstLabel);
        sleep(500);
        check(ui(sceneView::viewToken) == token, "rotation replaced the scene view");
        checkButtonStill("camera", "Manual", false, true, "the camera mode did not survive rotation");
        checkPanelStillOpen("rotation to " + firstLabel);
        checkMovementState("rotation-" + firstLabel);
        settleStill("before-" + firstLabel + "-drag");
        saveFrame("before");
        dragScene(0.16f, 0.26f, 0.22f, 0.24f, 4, 45);
        sleep(120);
        saveFrame("after");
        checkSaved("rotation-" + firstLabel + "-drag", true);
        settleStill("after-" + firstLabel + "-drag");
        check("rotation-" + firstLabel, true);

        setOrientation(restoreOrientation);
        waitForUi(
                () -> (sceneView.getWidth() > sceneView.getHeight()) == startLandscape,
                "the view did not rotate back to " + restoreLabel);
        sleep(500);
        check(ui(sceneView::viewToken) == token, "rotation back replaced the scene view");
        checkButtonStill("camera", "Manual", false, true, "the camera mode did not survive rotation back");
        checkPanelStillOpen("rotation to " + restoreLabel);
        settleStill("before-" + restoreLabel + "-drag");
        saveFrame("before");
        dragScene(0.16f, 0.26f, 0.20f, 0.24f, 4, 45);
        sleep(120);
        saveFrame("after");
        checkSaved("rotation-" + restoreLabel + "-drag", true);
        settleStill("after-" + restoreLabel + "-drag");
        check("rotation-" + restoreLabel, true);
    }

    private void checkMovementState(String label) throws Exception {
        waitForUi(
                () -> {
                    final CreekHud.Group camera = group(controls.currentModel(), "camera");
                    final CreekHud.Button manual = button(camera, "Manual", false);
                    return manual != null && manual.active;
                },
                "the camera left Manual at " + label);
        waitForUi(() -> sceneView.getWidth() > 0 && sceneView.getHeight() > 0, "the view has no size");
    }

    private void checkPanelStillOpen(String label) throws Exception {
        waitForUi(() -> controls.isPanelOpen(), "the control panel closed at " + label);
        waitForUi(
                () -> controls.getVisibility() == View.VISIBLE && controls.panelView().isShown(),
                "the control panel is hidden at " + label);
    }

    private void exerciseHomeResume() throws Exception {
        clickTab("camera");
        setPanelOpen(true);
        sleep(150);
        focusScene();
        dispatchKey(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_W);
        sleep(180);
        checkMovement("before-home-key");
        final View reset = controlButton("camera", "Reset", false);
        final float[] resetCenter = centerInScene(reset);
        final long touchDownTime = SystemClock.uptimeMillis();
        dispatchTouch(
                MotionEvent.ACTION_DOWN, 0, resetCenter[0], resetCenter[1], touchDownTime);
        sleep(250);
        check(ui(reset::isPressed), "the held control did not press before Home");
        final int pauseBefore = pauseCount.get();
        final int resumeBefore = resumeCount.get();
        logStage("home-ready");
        waitForCounter(pauseCount, pauseBefore, 20_000, "the activity did not pause on Home");
        logStage("home-paused");
        waitForCounter(resumeCount, resumeBefore, 30_000, "the activity did not resume");
        logStage("home-resumed");
        check(!ui(reset::isPressed), "the held control stayed pressed across pause");
        settleStillAfterResume("after-home-resume");
        dispatchTouch(
                MotionEvent.ACTION_UP, 0, resetCenter[0], resetCenter[1], touchDownTime);
        sleep(100);
        dispatchKey(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_W);
        checkButtonStill("camera", "Manual", false, true, "the camera mode did not survive Home");
        checkPanelStillOpen("Home resume");
        check("held-touch-pause", true);
        check("home-resume", true);
    }

    private void exerciseFocusLoss() throws Exception {
        settleStill("before-focus-key");
        focusScene();
        dispatchKey(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_W);
        sleep(180);
        checkMovement("before-focus-key");
        final View reset = controlButton("camera", "Reset", false);
        final float[] resetCenter = centerInScene(reset);
        final long touchDownTime = SystemClock.uptimeMillis();
        dispatchTouch(
                MotionEvent.ACTION_DOWN, 0, resetCenter[0], resetCenter[1], touchDownTime);
        sleep(250);
        check(ui(reset::isPressed), "the held control did not press before focus loss");
        final int lossBefore = focusLossCount.get();
        final int gainBefore = focusGainCount.get();
        final int pauseBefore = pauseCount.get();
        final Dialog dialog = ui(this::showFocusDialog);
        try {
            waitForCounter(focusLossCount, lossBefore, 5000, "the window did not lose focus");
            sleep(120);
            check(!ui(reset::isPressed), "the held control stayed pressed at focus loss");
            sleep(130);
        } finally {
            ui(
                    () -> {
                        dialog.dismiss();
                        return null;
                    });
        }
        waitForCounter(focusGainCount, gainBefore, 5000, "the window did not regain focus");
        check(pauseCount.get() == pauseBefore, "the focus dialog paused the activity");
        settleStillAfterResume("after-focus-loss");
        dispatchTouch(
                MotionEvent.ACTION_UP, 0, resetCenter[0], resetCenter[1], touchDownTime);
        sleep(100);
        dispatchKey(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_W);
        checkButtonStill("camera", "Manual", false, true, "the camera mode changed at focus loss");
        check("held-touch-focus", true);
        check("focus-loss", true);
    }

    private View controlButton(String groupName, String id, boolean extra) throws Exception {
        return ui(
                () -> {
                    final View view = controls.buttonView(groupName, id, extra);
                    check(view != null, "missing control " + groupName + "/" + id);
                    return view;
                });
    }

    private Dialog showFocusDialog() {
        final Dialog dialog = new Dialog(activity);
        dialog.setTitle("Interaction probe");
        dialog.setContentView(new View(activity));
        dialog.show();
        return dialog;
    }

    private void settleStillAfterResume(String label) throws Exception {
        settleStill(label);
        checkMovementState(label);
    }

    private void settleStill(String label) throws Exception {
        final String body =
                "const deadline = Date.now() + 15000;\n"
                        + "for (;;) {\n"
                        + "  const result = await __null3dCreekProbeKit.frameDifference(140);\n"
                        + "  __null3dHost.log('info', 'NULL3D_CREEK_PROBE_STILL " + CreekHud.stringJson(label) + " ' + JSON.stringify(result));\n"
                        + "  if (!(result.frameB > result.frameA)) throw new Error('frames did not advance: ' + JSON.stringify(result));\n"
                        + "  if (result.poseDelta === null) throw new Error('the camera pose is missing: ' + JSON.stringify(result));\n"
                        + "  if (result.poseDelta <= " + STILL_POSE_EPSILON + ") break;\n"
                        + "  if (Date.now() >= deadline) throw new Error('the camera moved while expected still: ' + JSON.stringify(result));\n"
                        + "}";
        runJsTask(body, "still-" + label, JS_TIMEOUT_MS);
    }

    private void checkStill(String label) throws Exception {
        final String body =
                "const result = await __null3dCreekProbeKit.frameDifference(140);\n"
                        + "__null3dHost.log('info', 'NULL3D_CREEK_PROBE_STILL " + CreekHud.stringJson(label) + " ' + JSON.stringify(result));\n"
                        + "if (!(result.frameB > result.frameA)) throw new Error('frames did not advance: ' + JSON.stringify(result));\n"
                        + "if (result.poseDelta === null) throw new Error('the camera pose is missing: ' + JSON.stringify(result));\n"
                        + "if (!(result.poseDelta <= " + STILL_POSE_EPSILON + ")) "
                        + "throw new Error('the camera moved while expected still: ' + JSON.stringify(result));";
        runJsTask(body, "still-" + label, JS_TIMEOUT_MS);
    }

    private String runFrameCheck(String label, boolean movement) throws Exception {
        final String action = movement ? "MOVED" : "RESUMED";
        final String body =
                "const result = await __null3dCreekProbeKit.frameDifference(140);\n"
                        + "__null3dHost.log('info', 'NULL3D_CREEK_PROBE_" + action + " " + CreekHud.stringJson(label) + " ' + JSON.stringify(result));\n"
                        + "if (!(result.frameB > result.frameA)) throw new Error('frames did not advance: ' + JSON.stringify(result));\n"
                        + "if (result.poseDelta === null) throw new Error('the camera pose is missing: ' + JSON.stringify(result));\n"
                        + (movement
                                ? "if (!(result.poseDelta >= " + MOVED_POSE_EPSILON + ")) "
                                        + "throw new Error('the camera did not move enough: ' + JSON.stringify(result));"
                                : "if (!(result.poseDelta <= " + STILL_POSE_EPSILON + ")) "
                                        + "throw new Error('the camera kept moving after resume: ' + JSON.stringify(result));");
        runJsTask(body, (movement ? "move-" : "still-") + label, JS_TIMEOUT_MS);
        return "OK";
    }

    private void checkMovement(String label) throws Exception {
        runFrameCheck(label, true);
    }

    private void saveFrame(String slot) throws Exception {
        final double density = host.devicePixelRatio();
        final int viewWidth = ui(sceneView::getWidth);
        final int viewHeight = ui(sceneView::getHeight);
        final double cssWidth = viewWidth / density;
        final double cssHeight = viewHeight / density;
        final double aspect = (double) viewWidth / viewHeight;
        runJsTask(
                "const result = await __null3dCreekProbeKit.saveFrame(" + CreekHud.stringJson(slot) + ");\n"
                        + "__null3dHost.log('info', 'NULL3D_CREEK_PROBE_SAVE " + slot + " ' + JSON.stringify(result));\n"
                        + "if (Math.abs(result.cssWidth - " + cssWidth + ") > 0.01 "
                        + "|| Math.abs(result.cssHeight - " + cssHeight + ") > 0.01) "
                        + "throw new Error('the canvas CSS size ' + result.cssWidth + 'x' + result.cssHeight + "
                        + "' differs from the view CSS size " + cssWidth + "x" + cssHeight + "' + "
                        + "' at pixel ratio ' + result.pixelRatio);\n"
                        + "if (result.width !== result.canvasWidth || result.height !== result.canvasHeight) "
                        + "throw new Error('the captured frame size ' + result.width + 'x' + result.height + "
                        + "' differs from the canvas size ' + result.canvasWidth + 'x' + result.canvasHeight);\n"
                        + "if (Math.abs(result.canvasWidth / result.canvasHeight - " + aspect + ") > 0.01) "
                        + "throw new Error('the canvas aspect ratio differs from the view: ' + JSON.stringify(result));",
                "save-" + slot,
                JS_TIMEOUT_MS);
    }

    private void checkSaved(String label, boolean movement) throws Exception {
        final String action = movement ? "MOVED" : "STILL";
        final String body =
                "const result = __null3dCreekProbeKit.compareFrames('before', 'after');\n"
                        + "__null3dHost.log('info', 'NULL3D_CREEK_PROBE_" + action + " " + CreekHud.stringJson(label) + " ' + JSON.stringify(result));\n"
                        + "if (!(result.frameB > result.frameA)) throw new Error('frames did not advance: ' + JSON.stringify(result));\n"
                        + "if (result.poseDelta === null) throw new Error('the camera pose is missing: ' + JSON.stringify(result));\n"
                        + (movement
                                ? "if (!(result.poseDelta >= " + MOVED_POSE_EPSILON + ")) "
                                        + "throw new Error('the camera did not move enough: ' + JSON.stringify(result));"
                                : "if (!(result.poseDelta <= " + STILL_POSE_EPSILON + ")) "
                                        + "throw new Error('the camera moved while expected still: ' + JSON.stringify(result));");
        runJsTask(body, (movement ? "saved-move-" : "saved-still-") + label, JS_TIMEOUT_MS);
    }

    private void readUiStats() throws Exception {
        runJsTask(
                "const stats = __null3dHost.ui.stats();\n"
                        + "__null3dHost.log('info', 'NULL3D_CREEK_PROBE_UI_STATS ' + JSON.stringify(stats));\n"
                        + "if (stats.messageErrors !== 0) throw new Error('the ui message bridge counted errors: ' + JSON.stringify(stats));",
                "ui-stats",
                JS_TIMEOUT_MS);
    }

    private void runJsTask(String body, String label, long timeoutMs) throws Exception {
        final String script =
                "globalThis.__probeTaskDone = false;\n"
                        + "globalThis.__probeTaskError = null;\n"
                        + "(async () => {\n"
                        + "  try {\n"
                        + body
                        + "\n    globalThis.__probeTaskDone = true;\n"
                        + "  } catch (error) {\n"
                        + "    const detail = error && error.message ? String(error.message) : String(error);\n"
                        + "    const stack = error && error.stack ? String(error.stack) : '';\n"
                        + "    globalThis.__probeTaskError = stack && stack !== detail ? detail + ' | ' + stack : detail;\n"
                        + "  }\n"
                        + "})();\n";
        final String error = host.runScript(script, "creek-probe-" + label + ".js");
        if (error != null) throw new IllegalStateException(label + " script failed: " + error);
        final long deadline = System.currentTimeMillis() + timeoutMs;
        String result;
        while (true) {
            result =
                    host.runScript(
                            "if (globalThis.__probeTaskError) throw new Error('CREEKERR: ' + globalThis.__probeTaskError);\n"
                                    + "if (!globalThis.__probeTaskDone) throw new Error('PENDING');",
                            "creek-probe-wait.js");
            if (result == null) return;
            if (!result.contains("PENDING")) {
                throw new IllegalStateException(label + ": " + result);
            }
            if (System.currentTimeMillis() >= deadline) {
                throw new IllegalStateException(label + " timed out after " + timeoutMs + " ms");
            }
            sleep(50);
        }
    }

    private void dragScene(
            float fromX, float fromY, float toX, float toY, int steps, long stepMs) throws Exception {
        final float width = ui(sceneView::getWidth);
        final float height = ui(sceneView::getHeight);
        final float startX = fromX * width;
        final float startY = fromY * height;
        final float endX = toX * width;
        final float endY = toY * height;
        final long downTime = SystemClock.uptimeMillis();
        dispatchTouch(
                MotionEvent.ACTION_DOWN,
                0,
                startX,
                startY,
                downTime);
        for (int step = 1; step <= steps; step++) {
            final float t = step / (float) steps;
            sleep(stepMs);
            dispatchTouch(
                    MotionEvent.ACTION_MOVE,
                    0,
                    startX + (endX - startX) * t,
                    startY + (endY - startY) * t,
                    downTime);
        }
        sleep(stepMs);
        dispatchTouch(MotionEvent.ACTION_UP, 0, endX, endY, downTime);
    }

    private void pinchScene(
            float centerX,
            float centerY,
            float halfStart,
            float halfEnd,
            int steps,
            long stepMs)
            throws Exception {
        final float width = ui(sceneView::getWidth);
        final float height = ui(sceneView::getHeight);
        final float cx = centerX * width;
        final float cy = centerY * height;
        final float startHalf = halfStart * width;
        final float endHalf = halfEnd * width;
        final long downTime = SystemClock.uptimeMillis();
        dispatchMultiTouch(
                MotionEvent.ACTION_DOWN,
                new int[] {0},
                new float[] {cx - startHalf},
                new float[] {cy},
                downTime);
        dispatchMultiTouch(
                MotionEvent.ACTION_POINTER_DOWN
                        | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT),
                new int[] {0, 1},
                new float[] {cx - startHalf, cx + startHalf},
                new float[] {cy, cy},
                downTime);
        waitFrames(1);
        for (int step = 1; step <= steps; step++) {
            final float t = step / (float) steps;
            final float half = startHalf + (endHalf - startHalf) * t;
            sleep(stepMs);
            dispatchMultiTouch(
                    MotionEvent.ACTION_MOVE,
                    new int[] {0, 1},
                    new float[] {cx - half, cx + half},
                    new float[] {cy, cy},
                    downTime);
            waitFrames(1);
        }
        sleep(stepMs);
        waitFrames(1);
        dispatchMultiTouch(
                MotionEvent.ACTION_POINTER_UP
                        | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT),
                new int[] {0, 1},
                new float[] {cx - endHalf, cx + endHalf},
                new float[] {cy, cy},
                downTime);
        dispatchMultiTouch(
                MotionEvent.ACTION_UP,
                new int[] {0},
                new float[] {cx - endHalf},
                new float[] {cy},
                downTime);
    }

    private void multiTouchSplit() throws Exception {
        final float width = ui(sceneView::getWidth);
        final float height = ui(sceneView::getHeight);
        final float[] panelPoint = panelBackgroundPoint();
        final float sceneStartX = 0.18f * width;
        final float sceneStartY = 0.32f * height;
        final float sceneEndX = 0.22f * width;
        final float sceneEndY = 0.29f * height;
        final long downTime = SystemClock.uptimeMillis();
        dispatchMultiTouch(
                MotionEvent.ACTION_DOWN,
                new int[] {0},
                new float[] {panelPoint[0]},
                new float[] {panelPoint[1]},
                downTime);
        dispatchMultiTouch(
                MotionEvent.ACTION_POINTER_DOWN
                        | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT),
                new int[] {0, 1},
                new float[] {panelPoint[0], sceneStartX},
                new float[] {panelPoint[1], sceneStartY},
                downTime);
        waitFrames(1);
        for (int step = 1; step <= 5; step++) {
            final float t = step / 5f;
            sleep(45);
            dispatchMultiTouch(
                    MotionEvent.ACTION_MOVE,
                    new int[] {0, 1},
                    new float[] {
                        panelPoint[0], sceneStartX + (sceneEndX - sceneStartX) * t
                    },
                    new float[] {
                        panelPoint[1], sceneStartY + (sceneEndY - sceneStartY) * t
                    },
                    downTime);
            waitFrames(1);
        }
        sleep(45);
        waitFrames(1);
        dispatchMultiTouch(
                MotionEvent.ACTION_POINTER_UP
                        | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT),
                new int[] {0, 1},
                new float[] {panelPoint[0], sceneEndX},
                new float[] {panelPoint[1], sceneEndY},
                downTime);
        dispatchMultiTouch(
                MotionEvent.ACTION_UP,
                new int[] {0},
                new float[] {panelPoint[0]},
                new float[] {panelPoint[1]},
                downTime);
    }

    private void dragPanelBackground() throws Exception {
        final float[] point = panelBackgroundPoint();
        final long downTime = SystemClock.uptimeMillis();
        dispatchTouch(MotionEvent.ACTION_DOWN, 0, point[0], point[1], downTime);
        for (int step = 1; step <= 4; step++) {
            sleep(45);
            dispatchTouch(
                    MotionEvent.ACTION_MOVE,
                    0,
                    point[0] + step * 8f,
                    point[1] + step * 2f,
                    downTime);
        }
        sleep(45);
        dispatchTouch(MotionEvent.ACTION_UP, 0, point[0] + 32f, point[1] + 8f, downTime);
    }

    private float[] panelBackgroundPoint() throws Exception {
        return ui(
                () -> {
                    final View panel = controls.panelView();
                    final int[] sceneLoc = new int[2];
                    final int[] panelLoc = new int[2];
                    sceneView.getLocationOnScreen(sceneLoc);
                    panel.getLocationOnScreen(panelLoc);
                    return new float[] {
                        panelLoc[0] - sceneLoc[0] + 3f,
                        panelLoc[1] - sceneLoc[1] + 3f
                    };
                });
    }

    private void waitFrames(int count) throws Exception {
        runJsTask(
                "await __null3dCreekProbeKit.waitFrames(" + count + ");",
                "frames-" + count,
                JS_TIMEOUT_MS);
    }

    private void dispatchTouch(int action, int pointerId, float x, float y, long downTime)
            throws Exception {
        ui(
                () -> {
                    final long now = SystemClock.uptimeMillis();
                    final MotionEvent event =
                            MotionEvent.obtain(downTime, now, action, x, y, 0);
                    event.setSource(InputDevice.SOURCE_TOUCHSCREEN);
                    try {
                        return sceneView.dispatchTouchEvent(event);
                    } finally {
                        event.recycle();
                    }
                });
    }

    private void dispatchMultiTouch(
            int action, int[] ids, float[] xs, float[] ys, long downTime) throws Exception {
        ui(
                () -> {
                    final long now = SystemClock.uptimeMillis();
                    final MotionEvent.PointerProperties[] properties =
                            new MotionEvent.PointerProperties[ids.length];
                    final MotionEvent.PointerCoords[] coords =
                            new MotionEvent.PointerCoords[ids.length];
                    for (int index = 0; index < ids.length; index++) {
                        properties[index] = new MotionEvent.PointerProperties();
                        properties[index].id = ids[index];
                        properties[index].toolType = MotionEvent.TOOL_TYPE_FINGER;
                        coords[index] = new MotionEvent.PointerCoords();
                        coords[index].x = xs[index];
                        coords[index].y = ys[index];
                    }
                    final MotionEvent event =
                            MotionEvent.obtain(
                                    downTime,
                                    now,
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
                                    InputDevice.SOURCE_TOUCHSCREEN,
                                    0);
                    try {
                        return sceneView.dispatchTouchEvent(event);
                    } finally {
                        event.recycle();
                    }
                });
    }

    private void dispatchWheel(float xFraction, float yFraction) throws Exception {
        final float x = xFraction * ui(sceneView::getWidth);
        final float y = yFraction * ui(sceneView::getHeight);
        ui(
                () -> {
                    final long now = SystemClock.uptimeMillis();
                    final MotionEvent.PointerProperties property = new MotionEvent.PointerProperties();
                    property.id = 0;
                    property.toolType = MotionEvent.TOOL_TYPE_MOUSE;
                    final MotionEvent.PointerCoords coords = new MotionEvent.PointerCoords();
                    coords.x = x;
                    coords.y = y;
                    coords.setAxisValue(MotionEvent.AXIS_VSCROLL, -1f);
                    final MotionEvent event =
                            MotionEvent.obtain(
                                    now,
                                    now,
                                    MotionEvent.ACTION_SCROLL,
                                    1,
                                    new MotionEvent.PointerProperties[] {property},
                                    new MotionEvent.PointerCoords[] {coords},
                                    0,
                                    0,
                                    1f,
                                    1f,
                                    0,
                                    0,
                                    InputDevice.SOURCE_MOUSE,
                                    0);
                    try {
                        return sceneView.dispatchGenericMotionEvent(event);
                    } finally {
                        event.recycle();
                    }
                });
    }

    private void focusScene() throws Exception {
        ui(
                () -> {
                    sceneView.surfaceView().requestFocus();
                    return sceneView.surfaceView().isFocused();
                });
    }

    private void dispatchKey(int action, int keyCode) throws Exception {
        ui(
                () -> {
                    final long now = SystemClock.uptimeMillis();
                    final KeyEvent event = new KeyEvent(now, now, action, keyCode, 0);
                    return sceneView.surfaceView().dispatchKeyEvent(event);
                });
    }

    private void setGamepad(boolean active) {
        final float[] buttons = new float[17];
        final float[] axes = new float[4];
        if (active) {
            axes[0] = 0.85f;
            axes[1] = -0.85f;
            axes[2] = 0.85f;
        }
        host.setGamepad(0, active, buttons, axes);
        host.emitGamepadChange();
    }

    private void tapButton(String groupName, String id, boolean extra) throws Exception {
        final View button =
                ui(
                        () -> {
                            final View view = controls.buttonView(groupName, id, extra);
                            check(view != null, "missing control " + groupName + "/" + id);
                            return view;
                        });
        tapView(button);
    }

    private void tapView(View target) throws Exception {
        final float[] center = centerInScene(target);
        final long downTime = SystemClock.uptimeMillis();
        dispatchTouch(MotionEvent.ACTION_DOWN, 0, center[0], center[1], downTime);
        sleep(45);
        dispatchTouch(MotionEvent.ACTION_UP, 0, center[0], center[1], downTime);
        sleep(80);
    }

    private float[] centerInScene(View target) throws Exception {
        return ui(
                () -> {
                    check(target.getWidth() > 0 && target.getHeight() > 0, "control has no size");
                    final int[] sceneLoc = new int[2];
                    final int[] targetLoc = new int[2];
                    sceneView.getLocationOnScreen(sceneLoc);
                    target.getLocationOnScreen(targetLoc);
                    return new float[] {
                        targetLoc[0] - sceneLoc[0] + target.getWidth() / 2f,
                        targetLoc[1] - sceneLoc[1] + target.getHeight() / 2f
                    };
                });
    }

    private void dragViewFraction(
            View target, float fromFraction, float toFraction, int steps, long stepMs)
            throws Exception {
        final float[] bounds =
                ui(
                        () -> {
                            final int[] sceneLoc = new int[2];
                            final int[] targetLoc = new int[2];
                            sceneView.getLocationOnScreen(sceneLoc);
                            target.getLocationOnScreen(targetLoc);
                            return new float[] {
                                targetLoc[0] - sceneLoc[0],
                                targetLoc[1] - sceneLoc[1],
                                target.getWidth(),
                                target.getHeight()
                            };
                        });
        final float y = bounds[1] + bounds[3] / 2f;
        final float startX = bounds[0] + bounds[2] * fromFraction;
        final float endX = bounds[0] + bounds[2] * toFraction;
        final long downTime = SystemClock.uptimeMillis();
        dispatchTouch(MotionEvent.ACTION_DOWN, 0, startX, y, downTime);
        for (int step = 1; step <= steps; step++) {
            final float t = step / (float) steps;
            sleep(stepMs);
            dispatchTouch(
                    MotionEvent.ACTION_MOVE,
                    0,
                    startX + (endX - startX) * t,
                    y,
                    downTime);
        }
        sleep(stepMs);
        dispatchTouch(MotionEvent.ACTION_UP, 0, endX, y, downTime);
    }

    private void clickTab(String groupName) throws Exception {
        ui(
                () -> {
                    final View tab = controls.tabView(groupName);
                    check(tab != null, "missing control tab " + groupName);
                    tab.performClick();
                    return null;
                });
        sleep(180);
    }

    private void waitForButton(
            String groupName,
            String id,
            boolean extra,
            boolean active,
            String failure)
            throws Exception {
        waitForUi(
                () -> {
                    final CreekHud.Model model = controls.currentModel();
                    final CreekHud.Button button = button(group(model, groupName), id, extra);
                    return button != null && button.active == active;
                },
                failure);
        Log.i(TAG, "NULL3D_CREEK_PROBE_CONTROL " + groupName + "/" + id + "=" + active);
    }

    private void checkButtonStill(
            String groupName,
            String id,
            boolean extra,
            boolean active,
            String failure)
            throws Exception {
        final CreekHud.Button button =
                ui(() -> button(group(controls.currentModel(), groupName), id, extra));
        check(button != null && button.active == active, failure);
    }

    private CreekHud.Model currentModel() throws Exception {
        return ui(controls::currentModel);
    }

    private void setPanelOpen(boolean open) throws Exception {
        ui(
                () -> {
                    controls.setPanelOpen(open);
                    return null;
                });
    }

    private static CreekHud.Group group(CreekHud.Model model, String name) {
        if (model == null) return null;
        for (CreekHud.Group group : model.groups) {
            if (group.name.equals(name)) return group;
        }
        return null;
    }

    private static CreekHud.Button button(CreekHud.Group group, String id, boolean extra) {
        if (group == null) return null;
        final List<CreekHud.Button> list = extra ? group.extras : group.buttons;
        for (CreekHud.Button button : list) {
            if (button.id.equals(id)) return button;
        }
        return null;
    }

    private void setOrientation(int requested) throws Exception {
        ui(
                () -> {
                    activity.setRequestedOrientation(requested);
                    return null;
                });
    }

    private void waitForCounter(
            AtomicInteger counter, int before, long timeoutMs, String failure)
            throws Exception {
        final long deadline = System.currentTimeMillis() + timeoutMs;
        while (counter.get() <= before) {
            if (System.currentTimeMillis() >= deadline) throw new IllegalStateException(failure);
            sleep(50);
        }
    }

    private void waitForUi(Check condition, String failure) throws Exception {
        final long deadline = System.currentTimeMillis() + UI_TIMEOUT_MS;
        while (true) {
            if (ui(condition::ok)) return;
            if (System.currentTimeMillis() >= deadline) throw new IllegalStateException(failure);
            sleep(50);
        }
    }

    private void logStage(String stage) {
        Log.i(TAG, "NULL3D_CREEK_PROBE_STAGE " + stage);
    }

    private void check(String label, boolean passed) {
        if (!passed) throw new IllegalStateException("check failed: " + label);
        Log.i(TAG, "NULL3D_CREEK_PROBE_CHECK " + label);
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new IllegalStateException(message);
    }

    private <T> T ui(Callable<T> action) throws Exception {
        if (Looper.myLooper() == Looper.getMainLooper()) return action.call();
        final CountDownLatch done = new CountDownLatch(1);
        final Object[] result = new Object[2];
        main.post(
                () -> {
                    try {
                        result[0] = action.call();
                    } catch (Throwable failure) {
                        result[1] = failure;
                    } finally {
                        done.countDown();
                    }
                });
        if (!done.await(UI_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
            throw new IllegalStateException("the UI action timed out");
        }
        if (result[1] != null) {
            final Throwable failure = (Throwable) result[1];
            if (failure instanceof Exception) throw (Exception) failure;
            throw new IllegalStateException(failure);
        }
        @SuppressWarnings("unchecked")
        final T value = (T) result[0];
        return value;
    }

    private void sleep(long milliseconds) throws InterruptedException {
        Thread.sleep(milliseconds);
    }

    private static String singleLine(Throwable failure) {
        final String message = failure.getMessage();
        final String text = message == null ? failure.toString() : message;
        return text.replace('\n', ' ').replace('\r', ' ');
    }

    private interface Check {
        boolean ok() throws Exception;
    }
}
