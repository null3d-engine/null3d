package dev.null3d.nativehost.live;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Matrix;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.MotionEvent;
import android.view.PixelCopy;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;

import dev.null3d.nativehost.NativeHost;
import dev.null3d.nativehost.Null3dSceneView;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Drives Null3dSceneView on a device through the production host UI bridge: label binding,
 * coalesced full-state snapshots, crossing hiding, depth order, touchable labels including two
 * simultaneous label pointers and a label hidden mid-gesture, stale frames,
 * clearing, binding capacity, the internal stop hook and the asynchronous start/stop state machine.
 * Logs NULL3D_LABEL_PROBE_OK or NULL3D_LABEL_PROBE_FAIL.
 */
public final class LabelProbeActivity extends Activity {
    private static final String TAG = "Null3DLabelProbe";
    private static final long PROBE_TIMEOUT_MS = 120_000;
    private static final int MAX_BINDINGS = Null3dSceneView.MAX_LABEL_BINDINGS;
    private static final int SCENE_WIDTH = 900;
    private static final int SCENE_HEIGHT = 800;

    private final Handler main = new Handler(Looper.getMainLooper());
    private Null3dSceneView scene;
    private NativeHost host;
    private View screenView;
    private View threeDView;
    private View crossingView;
    private View orthoOldView;
    private View orthoNewView;
    private View touchView;
    private View clipView;
    private Null3dSceneView.LabelBinding screenBinding;
    private Null3dSceneView.LabelBinding threeDBinding;
    private List<Null3dSceneView.LabelBinding> capacityBindings = new ArrayList<>();
    private List<View> capacityViews = new ArrayList<>();
    private final AtomicBoolean touched = new AtomicBoolean();
    private final AtomicBoolean touched3D = new AtomicBoolean();
    private final AtomicBoolean touchedOrthoOld = new AtomicBoolean();
    private final AtomicBoolean touchedOrthoNew = new AtomicBoolean();
    private final AtomicBoolean touchMoved = new AtomicBoolean();
    private final AtomicBoolean threeDMoved = new AtomicBoolean();
    private final AtomicBoolean touchSawForeignPointer = new AtomicBoolean();
    private final AtomicBoolean threeDSawForeignPointer = new AtomicBoolean();
    private final AtomicBoolean touchCancelled = new AtomicBoolean();
    private boolean finished;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        scene = new Null3dSceneView(this);
        setContentView(scene, new ViewGroup.LayoutParams(SCENE_WIDTH, SCENE_HEIGHT));
        main.postDelayed(() -> {
            if (!finished) fail("the probe did not finish in time");
        }, PROBE_TIMEOUT_MS);
        new Thread(
                        () -> {
                            try {
                                final NativeHost created = new NativeHost(LabelProbeActivity.this);
                                main.post(
                                        () -> {
                                            if (finished || isDestroyed()) {
                                                close(created);
                                                return;
                                            }
                                            host = created;
                                            scene.bindHost(created);
                                            main.postDelayed(this::startProbeSketch, 500);
                                        });
                            } catch (Throwable failure) {
                                fail("host create: " + Log.getStackTraceString(failure));
                            }
                        },
                        "label-probe-host")
                .start();
    }

    @Override
    protected void onDestroy() {
        if (scene != null) scene.unbindHost();
        final NativeHost current = host;
        host = null;
        if (current != null) close(current);
        super.onDestroy();
    }

    private static void close(NativeHost closing) {
        new Thread(closing::close, "label-probe-close").start();
    }

    private View makeView(int width, int height, boolean touchable) {
        final View view = new View(this);
        view.setLayoutParams(new FrameLayout.LayoutParams(width, height));
        if (touchable) {
            view.setOnTouchListener(
                    (v, event) -> {
                        if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
                            touched.set(true);
                            return true;
                        }
                        return true;
                    });
        }
        return view;
    }

    private Null3dSceneView.StartOptions probeOptions() {
        final Null3dSceneView.StartOptions options = new Null3dSceneView.StartOptions();
        options.entry = "sketch.js";
        options.startScript = "label-probe-entry.js";
        options.preset = "";
        options.input = false;
        return options;
    }

    private void installPresenterHook() throws Exception {
        final String error =
                host.runScript(
                        "globalThis.__null3dLabelProbeKit = null;\n"
                                + "globalThis.__null3dLabelHostProbe = (kit) => {\n"
                                + "  globalThis.__null3dLabelProbeKit = kit;\n"
                                + "};\n",
                        "label-probe-setup.js");
        check(error == null, "presenter probe setup failed: " + error);
    }

    private void startProbeSketch() {
        if (finished) return;
        try {
            installPresenterHook();
            scene.start(
                    probeOptions(),
                    new Null3dSceneView.StartCallback() {
                        @Override
                        public void onReady() {
                            bindLabels();
                        }

                        @Override
                        public void onError(String message) {
                            fail("start error: " + message);
                        }
                    });
        } catch (Throwable failure) {
            fail("start: " + Log.getStackTraceString(failure));
        }
    }

    private void bindLabels() {
        try {
            if (!scene.isAttachedToWindow()) {
                fail("scene view is not attached");
                return;
            }
            // Replacement and unbind semantics first. These run before a JS observer is installed so
            // the host buffers them in the early binding queue.
            final View oldReplace = makeView(20, 20, false);
            final View newReplace = makeView(20, 20, false);
            final Null3dSceneView.LabelBinding first = scene.bindLabel("replace", oldReplace);
            final Null3dSceneView.LabelBinding second = scene.bindLabel("replace", newReplace);
            check(first != null && second != null, "replace bind returned null");
            check(first != null && !first.isActive(), "replaced handle stayed active");
            check(second != null && second.isActive(), "replacement handle is not active");
            if (second != null) {
                second.unbind();
                second.unbind();
                check(!second.isActive(), "unbundled handle stayed active");
            }
            // The views checked in the snapshot.
            screenView = makeView(100, 40, false);
            threeDView = makeView(80, 40, false);
            threeDView.setBackgroundColor(Color.GREEN);
            threeDView.setOnTouchListener(
                    (v, event) -> {
                        if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
                            touched3D.set(true);
                        }
                        if (event.getActionMasked() == MotionEvent.ACTION_MOVE) {
                            threeDMoved.set(true);
                        }
                        for (int index = 0; index < event.getPointerCount(); index++) {
                            if (event.getPointerId(index) == 0) {
                                threeDSawForeignPointer.set(true);
                            }
                        }
                        return true;
                    });
            crossingView = makeView(80, 40, false);
            orthoOldView = makeView(60, 30, false);
            orthoOldView.setBackgroundColor(Color.RED);
            orthoOldView.setOnTouchListener(
                    (v, event) -> {
                        if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
                            touchedOrthoOld.set(true);
                        }
                        return true;
                    });
            orthoNewView = makeView(60, 30, false);
            orthoNewView.setBackgroundColor(Color.BLUE);
            orthoNewView.setOnTouchListener(
                    (v, event) -> {
                        if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
                            touchedOrthoNew.set(true);
                        }
                        return true;
                    });
            touchView = makeView(60, 30, true);
            touchView.setOnTouchListener(
                    (v, event) -> {
                        if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
                            touched.set(true);
                        }
                        if (event.getActionMasked() == MotionEvent.ACTION_MOVE) {
                            touchMoved.set(true);
                        }
                        if (event.getActionMasked() == MotionEvent.ACTION_CANCEL) {
                            touchCancelled.set(true);
                        }
                        for (int index = 0; index < event.getPointerCount(); index++) {
                            if (event.getPointerId(index) == 1) {
                                touchSawForeignPointer.set(true);
                            }
                        }
                        return true;
                    });
            clipView = makeView(60, 30, false);
            clipView.setBackgroundColor(Color.MAGENTA);
            screenBinding = scene.bindLabel("screen", screenView);
            threeDBinding =
                    scene.bindLabel(
                            "world", threeDView, new Null3dSceneView.LabelOptions(true));
            final Null3dSceneView.LabelBinding crossing = scene.bindLabel("crossing", crossingView);
            final Null3dSceneView.LabelBinding orthoOld =
                    scene.bindLabel(
                            "orthoOld",
                            orthoOldView,
                            new Null3dSceneView.LabelOptions(true));
            final Null3dSceneView.LabelBinding orthoNew =
                    scene.bindLabel(
                            "orthoNew",
                            orthoNewView,
                            new Null3dSceneView.LabelOptions(true));
            final Null3dSceneView.LabelBinding touch =
                    scene.bindLabel("touch", touchView, new Null3dSceneView.LabelOptions(true));
            final Null3dSceneView.LabelBinding clip = scene.bindLabel("clip", clipView);
            check(screenBinding != null && threeDBinding != null && crossing != null
                    && orthoOld != null && orthoNew != null && touch != null && clip != null,
                    "a label bind returned null");
            main.postDelayed(
                    () -> {
                        try {
                            installObservers();
                        } catch (Throwable failure) {
                            fail("observer: " + Log.getStackTraceString(failure));
                        }
                    },
                    150);
        } catch (Throwable failure) {
            fail("bind: " + Log.getStackTraceString(failure));
        }
    }

    private void installObservers() throws Exception {
        final String error =
                host.runScript(
                        "const kit = globalThis.__null3dLabelProbeKit;\n"
                                + "if (!kit) throw new Error('the label presenter kit is missing');\n"
                                + "const t = kit.labels;\n"
                                + "globalThis.__probeBinds = [];\n"
                                + "globalThis.__probeMessages = [];\n"
                                + "const info = __null3dHost.view.info();\n"
                                + "const W = info.width;\n"
                                + "const H = info.height;\n"
                                + "const slots = new kit.LabelSlots();\n"
                                + "slots.set('screen', 0, 0, 1);\n"
                                + "slots.set('touch', 0, 1, 1);\n"
                                + "slots.set('clip', 0, 2, 1);\n"
                                + "slots.set('world', 1, 0, 1);\n"
                                + "slots.set('crossing', 1, 1, 1);\n"
                                + "slots.set('orthoOld', 1, 2, 1);\n"
                                + "slots.set('orthoNew', 1, 3, 1);\n"
                                + "const buffer = kit.createControlBuffer(false, 8, 8);\n"
                                + "const region = kit.controlLabels(buffer);\n"
                                + "if (!region) throw new Error('the synthetic label region is missing');\n"
                                + "const presenter = new kit.NativeLabelPresenter({\n"
                                + "  slots,\n"
                                + "  labelRegion: () => region,\n"
                                + "  sendLabelFrame: (snapshot) => __null3dHost.ui.sendLabelFrame(snapshot),\n"
                                + "  clearLabels: (token) => __null3dHost.ui.clearLabels(token),\n"
                                + "});\n"
                                + "presenter.setView({ viewToken: info.viewToken, width: W, height: H });\n"
                                + "const state = (t.LABEL_SHOWN | ((1 << t.GENERATION_SHIFT) >>> 0)) >>> 0;\n"
                                + "const worldAt = (x, y, tz, gx, gy) => {\n"
                                + "  const h8 = -tz / 15;\n"
                                + "  const dx = x - W / 2;\n"
                                + "  const dy = y - H / 2;\n"
                                + "  return [1, 0, 0, dx * h8, 0, 1, 0, -dy * h8, gx, gy, 1, tz];\n"
                                + "};\n"
                                + "const crossingWorld = [\n"
                                + "  1, 0, 0, 100,\n"
                                + "  0, Math.cos(0.5), -Math.sin(0.5), 80,\n"
                                + "  0, Math.sin(0.5), Math.cos(0.5), -3,\n"
                                + "];\n"
                                + "const worldLabel = worldAt(W * 0.72, H * 0.3, -20, 0.5, 0.3);\n"
                                + "const oldLabel = worldAt(W * 0.41, H * 0.56, -10, 0, 0);\n"
                                + "const newLabel = worldAt(W * 0.41, H * 0.56, -20, 0, 0);\n"
                                + "const putScreen = (parity, slot, x, y) => {\n"
                                + "  const at = kit.parityTable(region, parity) + slot * t.LABEL_WORDS;\n"
                                + "  region.floats[at + t.LABEL_X] = (x / W) * 2 - 1;\n"
                                + "  region.floats[at + t.LABEL_Y] = 1 - (y / H) * 2;\n"
                                + "  region.floats[at + t.LABEL_DEPTH] = 0;\n"
                                + "  region.ints[at + t.LABEL_STATE] = state;\n"
                                + "};\n"
                                + "const put3d = (parity, slot, matrix) => {\n"
                                + "  const at = kit.parityTable3d(region, parity) + slot * t.LABEL3D_WORDS;\n"
                                + "  for (let k = 0; k < 12; k++) region.floats[at + t.LABEL3D_MATRIX + k] = matrix[k];\n"
                                + "  region.ints[at + t.LABEL3D_STATE] = state;\n"
                                + "};\n"
                                + "const writeFrame = (frame, screenX, screenY) => {\n"
                                + "  const parity = frame & 1;\n"
                                + "  putScreen(parity, 0, screenX, screenY);\n"
                                + "  putScreen(parity, 1, 300, 200);\n"
                                + "  putScreen(parity, 2, W - 5, H / 2);\n"
                                + "  put3d(parity, 0, worldLabel);\n"
                                + "  put3d(parity, 1, crossingWorld);\n"
                                + "  put3d(parity, 2, oldLabel);\n"
                                + "  put3d(parity, 3, newLabel);\n"
                                + "  kit.setParityCount(region, parity, 3);\n"
                                + "  kit.setParityCount3d(region, parity, 4);\n"
                                + "  const camera = region.parityCameras[parity];\n"
                                + "  camera.fill(0);\n"
                                + "  camera[0] = 1; camera[4] = 1; camera[8] = 1;\n"
                                + "  camera[t.CAMERA_HALF_HEIGHT] = H / 30;\n"
                                + "  camera[t.CAMERA_ORTHO] = 0;\n"
                                + "  camera[t.CAMERA_CENTER_X] = 0;\n"
                                + "  camera[t.CAMERA_CENTER_Y] = 0;\n"
                                + "  camera[t.CAMERA_SHIFT_X] = 0;\n"
                                + "  camera[t.CAMERA_SHIFT_Y] = 0;\n"
                                + "  kit.presentLabels(region, frame);\n"
                                + "};\n"
                                + "globalThis.__probePresenter = presenter;\n"
                                + "globalThis.__probeWriteFrame = writeFrame;\n"
                                + "globalThis.__probeViewToken = info.viewToken;\n"
                                + "globalThis.__probeBindOff = __null3dHost.ui.observeLabelBindings((change) => {\n"
                                + "  __probeBinds.push(change);\n"
                                + "  presenter.applyBinding(change);\n"
                                + "});\n"
                                + "globalThis.__probeMessageOff = __null3dHost.ui.onMessage((name, json) => {\n"
                                + "  __probeMessages.push([name, json]);\n"
                                + "});\n",
                        "label-probe-observers.js");
        check(error == null, "observer setup failed: " + error);
        waitForScript(
                "if (__probeBinds.length < 10) throw new Error('PENDING');\n"
                        + "const ids = __probeBinds.map((change) => change.id + ':' + change.op);\n"
                        + "for (const want of ['replace:bind', 'replace:unbind', 'screen:bind', "
                        + "'world:bind', 'crossing:bind', 'orthoOld:bind', 'orthoNew:bind', 'touch:bind', "
                        + "'clip:bind']) "
                        + "if (!ids.includes(want)) throw new Error('early bind event missing ' + want + ': ' + JSON.stringify(ids));",
                4000,
                "early label bind queue");
        // The legacy two-argument send uses the active view token reported by the scene surface.
        host.sendUiMessage("legacy", "{\"ok\":true}");
        waitForScript(
                "if (__probeMessages.length < 1) throw new Error('PENDING');\n"
                        + "const message = __probeMessages[0];\n"
                        + "if (message[0] !== 'legacy' || message[1] !== '{\"ok\":true}') "
                        + "throw new Error('legacy UI message differs: ' + JSON.stringify(message));",
                3000,
                "legacy UI message");
        sendFirstSnapshots();
    }

    private void sendFirstSnapshots() {
        try {
            check(screenView.getWidth() == 100, "screen view width " + screenView.getWidth());
            check(touchView.getWidth() == 60, "touch view width " + touchView.getWidth());
            final int token = scene.viewToken();
            check(token > 0, "scene view token is not active");
            final String script =
                    "__probeStatsBefore = __null3dHost.ui.stats();\n"
                            + "__probeWriteFrame(9, 150, 60);\n"
                            + "__probePresenter.update();\n"
                            + "__probeWriteFrame(10, 100.5, 60.25);\n"
                            + "__probePresenter.update();\n";
            final String error = host.runScript(script, "label-probe-frames.js");
            check(error == null, "snapshot send failed: " + error);
            main.postDelayed(this::checkFirstSnapshot, 400);
        } catch (Throwable failure) {
            fail("snapshot: " + Log.getStackTraceString(failure));
        }
    }

    private void checkFirstSnapshot() {
        try {
            final float density = host.devicePixelRatio();
            check(screenView.getVisibility() == View.VISIBLE, "screen label is hidden");
            final float expectedX =
                    100.5f * density - screenView.getWidth() / 2f - screenView.getLeft();
            final float expectedY =
                    60.25f * density - screenView.getHeight() / 2f - screenView.getTop();
            check(Math.abs(screenView.getTranslationX() - expectedX) < 0.05f,
                    "screen translation X " + screenView.getTranslationX() + " != " + expectedX);
            check(Math.abs(screenView.getTranslationY() - expectedY) < 0.05f,
                    "screen translation Y " + screenView.getTranslationY() + " != " + expectedY);
            check(threeDView.getVisibility() == View.VISIBLE, "3D label is hidden");
            final Matrix matrix = threeDView.getAnimationMatrix();
            check(matrix != null && !matrix.isIdentity(), "3D label has no animation matrix");
            final float[] threeDValues = matrixValues(matrix);
            check(Math.abs(threeDValues[6]) > 1e-4f || Math.abs(threeDValues[7]) > 1e-4f,
                    "3D label animation matrix has no perspective terms");
            check(crossingView.getVisibility() == View.INVISIBLE, "crossing label stayed visible");
            check(orthoOldView.getVisibility() == View.VISIBLE
                    && orthoNewView.getVisibility() == View.VISIBLE, "orthographic labels hidden");
            check(orthoOldView.getTranslationZ() > orthoNewView.getTranslationZ(),
                    "nearer older label is not above the farther newer label");
            final float localX = threeDView.getWidth() / 2f;
            final float localY = threeDView.getHeight() / 2f;
            final float[] touch3D = mapPoint(threeDValues, localX, localY);
            final MotionEvent threeDDown =
                    MotionEvent.obtain(0, 0, MotionEvent.ACTION_DOWN, touch3D[0], touch3D[1], 0);
            final MotionEvent threeDUp =
                    MotionEvent.obtain(0, 10, MotionEvent.ACTION_UP, touch3D[0], touch3D[1], 0);
            scene.dispatchTouchEvent(threeDDown);
            scene.dispatchTouchEvent(threeDUp);
            threeDDown.recycle();
            threeDUp.recycle();
            check(touched3D.get(), "touchable 3D label did not receive the touch");
            final float[] touchOrtho =
                    mapPoint(
                            matrixValues(orthoOldView.getAnimationMatrix()),
                            orthoOldView.getWidth() / 2f,
                            orthoOldView.getHeight() / 2f);
            final MotionEvent orthoDown =
                    MotionEvent.obtain(0, 0, MotionEvent.ACTION_DOWN, touchOrtho[0], touchOrtho[1], 0);
            final MotionEvent orthoUp =
                    MotionEvent.obtain(0, 10, MotionEvent.ACTION_UP, touchOrtho[0], touchOrtho[1], 0);
            scene.dispatchTouchEvent(orthoDown);
            scene.dispatchTouchEvent(orthoUp);
            orthoDown.recycle();
            orthoUp.recycle();
            check(touchedOrthoOld.get() && !touchedOrthoNew.get(),
                    "depth order did not route the touch to the nearer label");
            check(touchView.getVisibility() == View.VISIBLE, "touch label is hidden");
            final float touchX = 300f * density;
            final float touchY = 200f * density;
            final MotionEvent down =
                    MotionEvent.obtain(0, 0, MotionEvent.ACTION_DOWN, touchX, touchY, 0);
            final MotionEvent up =
                    MotionEvent.obtain(0, 10, MotionEvent.ACTION_UP, touchX, touchY, 0);
            scene.dispatchTouchEvent(down);
            scene.dispatchTouchEvent(up);
            down.recycle();
            up.recycle();
            check(touched.get(), "touchable label did not receive the touch");
            touched.set(false);
            touched3D.set(false);
            touchMoved.set(false);
            threeDMoved.set(false);
            touchSawForeignPointer.set(false);
            threeDSawForeignPointer.set(false);
            final long multiDownTime = android.os.SystemClock.uptimeMillis();
            final MotionEvent firstDown =
                    MotionEvent.obtain(
                            multiDownTime,
                            multiDownTime,
                            MotionEvent.ACTION_DOWN,
                            touchX,
                            touchY,
                            0);
            scene.dispatchTouchEvent(firstDown);
            firstDown.recycle();
            final MotionEvent secondDown =
                    multiTouch(
                            multiDownTime,
                            multiDownTime + 5,
                            MotionEvent.ACTION_POINTER_DOWN
                                    | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT),
                            new int[] {0, 1},
                            new float[] {touchX, touch3D[0]},
                            new float[] {touchY, touch3D[1]});
            scene.dispatchTouchEvent(secondDown);
            secondDown.recycle();
            final MotionEvent bothMove =
                    multiTouch(
                            multiDownTime,
                            multiDownTime + 10,
                            MotionEvent.ACTION_MOVE,
                            new int[] {0, 1},
                            new float[] {touchX + 4f, touch3D[0] + 5f},
                            new float[] {touchY + 2f, touch3D[1] - 3f});
            scene.dispatchTouchEvent(bothMove);
            bothMove.recycle();
            final MotionEvent secondUp =
                    multiTouch(
                            multiDownTime,
                            multiDownTime + 15,
                            MotionEvent.ACTION_POINTER_UP
                                    | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT),
                            new int[] {0, 1},
                            new float[] {touchX + 4f, touch3D[0] + 5f},
                            new float[] {touchY + 2f, touch3D[1] - 3f});
            scene.dispatchTouchEvent(secondUp);
            secondUp.recycle();
            final MotionEvent firstUp =
                    MotionEvent.obtain(
                            multiDownTime,
                            multiDownTime + 20,
                            MotionEvent.ACTION_UP,
                            touchX + 4f,
                            touchY + 2f,
                            0);
            scene.dispatchTouchEvent(firstUp);
            firstUp.recycle();
            check(touched.get() && touched3D.get(),
                    "two label pointers did not reach both touchable labels");
            check(touchMoved.get() && threeDMoved.get(),
                    "two label pointers did not move both touchable labels");
            check(!touchSawForeignPointer.get() && !threeDSawForeignPointer.get(),
                    "a touchable label received another label's pointer");
            touched.set(false);
            touchCancelled.set(false);
            final long hideDownTime = android.os.SystemClock.uptimeMillis();
            final MotionEvent hideDown =
                    MotionEvent.obtain(
                            hideDownTime,
                            hideDownTime,
                            MotionEvent.ACTION_DOWN,
                            touchX,
                            touchY,
                            0);
            scene.dispatchTouchEvent(hideDown);
            hideDown.recycle();
            check(touched.get(), "the hidden-target test did not press the label");
            touchView.setVisibility(View.INVISIBLE);
            final MotionEvent hideMove =
                    MotionEvent.obtain(
                            hideDownTime,
                            hideDownTime + 5,
                            MotionEvent.ACTION_MOVE,
                            touchX + 3f,
                            touchY + 2f,
                            0);
            scene.dispatchTouchEvent(hideMove);
            hideMove.recycle();
            check(touchCancelled.get(), "a label hidden mid-gesture did not receive cancel");
            final MotionEvent hideUp =
                    MotionEvent.obtain(
                            hideDownTime,
                            hideDownTime + 10,
                            MotionEvent.ACTION_UP,
                            touchX + 3f,
                            touchY + 2f,
                            0);
            scene.dispatchTouchEvent(hideUp);
            hideUp.recycle();
            touchView.setVisibility(View.VISIBLE);
            final String statsError =
                    host.runScript(
                            "if ((__null3dHost.ui.stats().labelSnapshotsDropped "
                                    + "- __probeStatsBefore.labelSnapshotsDropped) < 1) "
                                    + "throw new Error('coalesced frames were not counted');",
                            "label-probe-coalesce.js");
            check(statsError == null, "coalescing check failed: " + statsError);
            final float before = screenView.getTranslationX();
            verifyWindowPixels(() -> sendStaleFrame(before));
        } catch (Throwable failure) {
            fail("check snapshot: " + Log.getStackTraceString(failure));
        }
    }

    private void sendStaleFrame(float before) {
        try {
            final String error =
                    host.runScript(
                            "__probeStaleBefore = __null3dHost.ui.stats().labelSnapshotsStale;\n"
                                    + "__probeWriteFrame(9, 150, 60);\n"
                                    + "__probePresenter.update();\n",
                            "label-probe-stale-frame.js");
            check(error == null, "stale frame send failed: " + error);
            main.postDelayed(() -> checkStaleFrame(before), 400);
        } catch (Throwable failure) {
            fail("stale send: " + Log.getStackTraceString(failure));
        }
    }

    private void checkStaleFrame(float before) {
        try {
            check(Math.abs(screenView.getTranslationX() - before) < 0.001f,
                    "a stale frame moved the label");
            final String error =
                    host.runScript(
                            "if ((__null3dHost.ui.stats().labelSnapshotsStale "
                                    + "- __probeStaleBefore.labelSnapshotsStale) < 1) "
                                    + "throw new Error('the stale frame was not counted');",
                            "label-probe-stale-check.js");
            check(error == null, "stale check failed: " + error);
            final String newer =
                    "__probeStaleBefore = null;\n"
                            + "__probeWriteFrame(11, 500, 60);\n"
                            + "__probePresenter.update();\n";
            final String sendError = host.runScript(newer, "label-probe-newer-frame.js");
            check(sendError == null, "newer frame send failed: " + sendError);
            main.postDelayed(this::checkNewerAndClear, 400);
        } catch (Throwable failure) {
            fail("stale check: " + Log.getStackTraceString(failure));
        }
    }

    private void checkNewerAndClear() {
        try {
            final float density = host.devicePixelRatio();
            final float expectedX =
                    500f * density - screenView.getWidth() / 2f - screenView.getLeft();
            check(Math.abs(screenView.getTranslationX() - expectedX) < 0.05f,
                    "newer frame did not move the label");
            final String error = host.runScript("__probePresenter.stop();", "label-probe-clear.js");
            check(error == null, "presenter stop failed: " + error);
            main.postDelayed(this::checkClearedAndCapacity, 400);
        } catch (Throwable failure) {
            fail("newer check: " + Log.getStackTraceString(failure));
        }
    }

    private void verifyWindowPixels(Runnable next) {
        main.postDelayed(
                () -> {
                    if (finished) return;
                    final View decor = getWindow().getDecorView();
                    final int width = decor.getWidth();
                    final int height = decor.getHeight();
                    if (width <= 0 || height <= 0) {
                        fail("the window has no size for PixelCopy");
                        return;
                    }
                    final Bitmap bitmap =
                            Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
                    PixelCopy.request(
                            getWindow(),
                            bitmap,
                            result -> {
                                if (finished) {
                                    bitmap.recycle();
                                    return;
                                }
                                try {
                                    if (result != PixelCopy.SUCCESS) {
                                        throw new IllegalStateException(
                                                "PixelCopy failed with result " + result);
                                    }
                                    checkWindowPixels(bitmap);
                                    bitmap.recycle();
                                    next.run();
                                } catch (Throwable failure) {
                                    bitmap.recycle();
                                    fail("rendered pixels: " + Log.getStackTraceString(failure));
                                }
                            },
                            main);
                },
                150);
    }

    private void checkWindowPixels(Bitmap bitmap) throws Exception {
        final int[] location = new int[2];
        scene.getLocationInWindow(location);
        final float[] worldMatrix = matrixValues(threeDView.getAnimationMatrix());
        final float[] worldCenter =
                mapPoint(worldMatrix, threeDView.getWidth() / 2f, threeDView.getHeight() / 2f);
        final int worldPixel = samplePixel(bitmap, location, worldCenter[0], worldCenter[1]);
        check(isNear(worldPixel, 0, 255, 0),
                "perspective 3D label did not draw at its homography center: "
                        + hex(worldPixel));
        final float[] worldCorner =
                mapPoint(
                        worldMatrix,
                        threeDView.getWidth() - 2f,
                        threeDView.getHeight() - 2f);
        final int cornerPixel = samplePixel(bitmap, location, worldCorner[0], worldCorner[1]);
        check(isNear(cornerPixel, 0, 255, 0),
                "perspective 3D label did not draw its projected corner: " + hex(cornerPixel));
        final float[] orthoCenter =
                mapPoint(
                        matrixValues(orthoOldView.getAnimationMatrix()),
                        orthoOldView.getWidth() / 2f,
                        orthoOldView.getHeight() / 2f);
        final int orthoPixel =
                samplePixel(bitmap, location, orthoCenter[0], orthoCenter[1]);
        check(isNear(orthoPixel, 255, 0, 0),
                "depth draw order did not put the nearer label on top: " + hex(orthoPixel));
        final int clipInside =
                samplePixel(
                        bitmap,
                        location,
                        SCENE_WIDTH - 10f,
                        SCENE_HEIGHT / 2f);
        check(isNear(clipInside, 255, 0, 255),
                "edge label was not drawn inside the scene box: " + hex(clipInside));
        final int clipOutside =
                samplePixel(
                        bitmap,
                        location,
                        SCENE_WIDTH + 8f,
                        SCENE_HEIGHT / 2f);
        check(!isNear(clipOutside, 255, 0, 255),
                "edge label drew outside the scene box: " + hex(clipOutside));
    }

    private static MotionEvent multiTouch(
            long downTime,
            long eventTime,
            int action,
            int[] ids,
            float[] xs,
            float[] ys) {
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
                0,
                0);
    }

    private static float[] matrixValues(Matrix matrix) {
        final float[] values = new float[9];
        matrix.getValues(values);
        return values;
    }

    private static float[] mapPoint(float[] matrix, float x, float y) {
        final float w = matrix[6] * x + matrix[7] * y + matrix[8];
        if (Math.abs(w) < 1e-6f) throw new IllegalStateException("the label matrix is singular");
        return new float[] {
            (matrix[0] * x + matrix[1] * y + matrix[2]) / w,
            (matrix[3] * x + matrix[4] * y + matrix[5]) / w
        };
    }

    private static int samplePixel(Bitmap bitmap, int[] location, float x, float y) {
        final int px = location[0] + Math.round(x);
        final int py = location[1] + Math.round(y);
        check(px >= 0 && py >= 0 && px < bitmap.getWidth() && py < bitmap.getHeight(),
                "sample (" + px + "," + py + ") is outside the window bitmap");
        return bitmap.getPixel(px, py);
    }

    private static boolean isNear(int pixel, int red, int green, int blue) {
        return Math.abs(Color.red(pixel) - red) <= 60
                && Math.abs(Color.green(pixel) - green) <= 60
                && Math.abs(Color.blue(pixel) - blue) <= 60;
    }

    private static String hex(int pixel) {
        return "#" + Integer.toHexString(pixel);
    }

    private void checkClearedAndCapacity() {
        try {
            check(screenView.getParent() == null && threeDView.getParent() == null
                    && crossingView.getParent() == null && orthoOldView.getParent() == null
                    && orthoNewView.getParent() == null && touchView.getParent() == null
                    && clipView.getParent() == null, "clearLabels left bound views attached");
            check(!screenBinding.isActive() && !threeDBinding.isActive(),
                    "clearLabels left a binding handle active");
            final String unsubscribe =
                    host.runScript(
                            "__probeBindOff(); __probeMessageOff();",
                            "label-probe-unsubscribe.js");
            check(unsubscribe == null, "observer unsubscribe failed: " + unsubscribe);
            capacityBindings = new ArrayList<>(MAX_BINDINGS);
            capacityViews = new ArrayList<>(MAX_BINDINGS);
            for (int index = 0; index < MAX_BINDINGS; index++) {
                final View view = makeView(4, 4, false);
                final Null3dSceneView.LabelBinding binding = scene.bindLabel("cap" + index, view);
                check(binding != null, "binding " + index + " below capacity returned null");
                capacityBindings.add(binding);
                capacityViews.add(view);
            }
            check(capacityBindings.get(0).isActive(), "the first capacity binding is not active");
            final View overflowView = makeView(4, 4, false);
            final Null3dSceneView.LabelBinding overflow =
                    scene.bindLabel("capOverflow", overflowView);
            check(overflow == null, "a bind past the label capacity was accepted");
            check(overflowView.getParent() == null, "a rejected capacity view was attached");
            final String capacityError =
                    host.runScript(
                            "if (__null3dHost.ui.stats().labelBindingsCapacityDropped < 1) "
                                    + "throw new Error('capacity rejection was not counted');",
                            "label-probe-capacity.js");
            check(capacityError == null, "capacity check failed: " + capacityError);
            final String stopError =
                    host.runScript("__null3dHost.reportSketchStopped();", "label-probe-stop.js");
            check(stopError == null, "internal stop hook failed: " + stopError);
            main.postDelayed(this::checkInternalStop, 400);
        } catch (Throwable failure) {
            fail("clear/capacity: " + Log.getStackTraceString(failure));
        }
    }

    private void checkInternalStop() {
        try {
            check(!screenBinding.isActive() && !threeDBinding.isActive(),
                    "the internal stop hook kept bindings active");
            check(screenView.getParent() == null, "the internal stop hook kept label views attached");
            check(capacityBindings.size() == MAX_BINDINGS && capacityViews.size() == MAX_BINDINGS,
                    "the capacity set was not built");
            for (int index = 0; index < MAX_BINDINGS; index++) {
                check(!capacityBindings.get(index).isActive(),
                        "the internal stop hook kept capacity binding " + index + " active");
                check(capacityViews.get(index).getParent() == null,
                        "the internal stop hook kept capacity view " + index + " attached");
            }
            final AtomicBoolean rejected = new AtomicBoolean();
            scene.start(
                    probeOptions(),
                    new Null3dSceneView.StartCallback() {
                        @Override
                        public void onReady() {
                            fail("a start after the internal stop hook was accepted");
                        }

                        @Override
                        public void onError(String message) {
                            rejected.set(message != null && message.contains("stop the sketch"));
                        }
                    });
            check(rejected.get(), "a start after internal stop was not rejected");
            checkStrictJniErrors();
            scene.stopSketch(new Null3dSceneView.StopCallback() {
                @Override
                public void onStopped() {
                    startStopTest();
                }

                @Override
                public void onError(String message) {
                    fail("stop error after internal stop: " + message);
                }
            });
        } catch (Throwable failure) {
            fail("internal stop: " + Log.getStackTraceString(failure));
        }
    }

    private void checkStrictJniErrors() {
        boolean invalidRejected = false;
        try {
            host.sendUiMessage(scene.viewToken(), "\uD800", "null");
        } catch (IllegalArgumentException expected) {
            invalidRejected = true;
        }
        check(invalidRejected, "JNI accepted an unpaired surrogate message name");
        invalidRejected = false;
        try {
            host.startSketch(9999, "\uD800", "", "", false);
        } catch (IllegalArgumentException expected) {
            invalidRejected = true;
        }
        check(invalidRejected, "JNI accepted an unpaired surrogate start entry");
        invalidRejected = false;
        try {
            host.startSketch(9999, "label-probe-entry.js", "", "", false, "\uD800");
        } catch (IllegalArgumentException expected) {
            invalidRejected = true;
        }
        check(invalidRejected, "JNI accepted an unpaired surrogate start script");
        invalidRejected = false;
        try {
            host.emitLabelBinding(scene.viewToken(), 9999, 1, 0, "\uD800");
        } catch (IllegalArgumentException expected) {
            invalidRejected = true;
        }
        check(invalidRejected, "JNI accepted an unpaired surrogate label id");
        invalidRejected = false;
        try {
            host.runScript("\uD800", "probe-bad-script.js");
        } catch (IllegalArgumentException expected) {
            invalidRejected = true;
        }
        check(invalidRejected, "JNI script source did not reject an unpaired surrogate");
        invalidRejected = false;
        try {
            host.runAssetScript("\uD800");
        } catch (IllegalArgumentException expected) {
            invalidRejected = true;
        }
        check(invalidRejected, "JNI asset script did not reject an unpaired surrogate");
        invalidRejected = false;
        try {
            host.readAsset("\uD800");
        } catch (IllegalArgumentException expected) {
            invalidRejected = true;
        } catch (java.io.IOException expected) {
            invalidRejected = false;
        }
        check(invalidRejected, "JNI asset path did not reject an unpaired surrogate");
    }

    private void startStopTest() {
        try {
            installPresenterHook();
        } catch (Throwable failure) {
            fail("presenter hook after restart: " + Log.getStackTraceString(failure));
            return;
        }
        final AtomicBoolean busyRejected = new AtomicBoolean();
        final Null3dSceneView.StartOptions options = probeOptions();
        scene.start(
                options,
                new Null3dSceneView.StartCallback() {
                    @Override
                    public void onReady() {
                        main.postDelayed(() -> stopAndFinish(), 100);
                    }

                    @Override
                    public void onError(String message) {
                        fail("start error: " + message);
                    }
                });
        scene.start(
                options,
                new Null3dSceneView.StartCallback() {
                    @Override
                    public void onReady() {
                        fail("a second concurrent start was accepted");
                    }

                    @Override
                    public void onError(String message) {
                        busyRejected.set(true);
                    }
                });
        check(busyRejected.get(), "a second concurrent start was not rejected as busy");
    }

    private void stopAndFinish() {
        scene.stopSketch(new Null3dSceneView.StopCallback() {
            @Override
            public void onStopped() {
                finishProbe();
            }

            @Override
            public void onError(String message) {
                fail("stop error: " + message);
            }
        });
    }

    private void finishProbe() {
        try {
            final String beforeError =
                    host.runScript(
                            "globalThis.__probeDropBefore = __null3dHost.ui.stats().messageDroppedPreStart;",
                            "label-probe-drop-before.js");
            check(beforeError == null, "drop counter setup failed: " + beforeError);
            scene.bindHost(null);
            scene.onUiMessage("late", "1");
            final String dropError =
                    host.runScript(
                            "if (__null3dHost.ui.stats().messageDroppedPreStart "
                                    + "!== __probeDropBefore + 1) "
                                    + "throw new Error('a late callback after bindHost(null) was not dropped');",
                            "label-probe-drop-after.js");
            check(dropError == null, "bindHost(null) check failed: " + dropError);
            finished = true;
            Log.i(TAG, "NULL3D_LABEL_PROBE_OK");
            finish();
        } catch (Throwable failure) {
            fail("finish: " + Log.getStackTraceString(failure));
        }
    }

    private void waitForScript(String script, long timeoutMs, String message)
            throws InterruptedException {
        final long deadline = System.currentTimeMillis() + timeoutMs;
        String error = "PENDING";
        while (System.currentTimeMillis() < deadline) {
            error = host.runScript(script, "label-probe-wait.js");
            if (error == null) return;
            if (!error.contains("PENDING")) {
                throw new IllegalStateException(message + ": " + error);
            }
            Thread.sleep(10);
        }
        throw new IllegalStateException(message + " timed out: " + error);
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new IllegalStateException(message);
    }

    private void fail(String message) {
        if (finished) return;
        finished = true;
        Log.e(TAG, "NULL3D_LABEL_PROBE_FAIL: " + message);
        main.post(this::finish);
    }
}
