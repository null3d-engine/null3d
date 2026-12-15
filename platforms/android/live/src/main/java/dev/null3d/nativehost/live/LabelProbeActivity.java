package dev.null3d.nativehost.live;

import android.app.Activity;
import android.graphics.Matrix;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.MotionEvent;
import android.view.View;
import android.widget.FrameLayout;

import dev.null3d.nativehost.LabelTransform;
import dev.null3d.nativehost.NativeHost;
import dev.null3d.nativehost.Null3dSceneView;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Drives Null3dSceneView on a device through the production host UI bridge: label binding,
 * coalesced full-state snapshots, crossing hiding, depth order, touchable labels, stale frames,
 * clearing, binding capacity, the internal stop hook and the asynchronous start/stop state machine.
 * Logs NULL3D_LABEL_PROBE_OK or NULL3D_LABEL_PROBE_FAIL.
 */
public final class LabelProbeActivity extends Activity {
    private static final String TAG = "Null3DLabelProbe";
    private static final long PROBE_TIMEOUT_MS = 120_000;
    private static final int MAX_BINDINGS = Null3dSceneView.MAX_LABEL_BINDINGS;

    private final Handler main = new Handler(Looper.getMainLooper());
    private Null3dSceneView scene;
    private NativeHost host;
    private View screenView;
    private View threeDView;
    private View crossingView;
    private View orthoOldView;
    private View orthoNewView;
    private View touchView;
    private Null3dSceneView.LabelBinding screenBinding;
    private Null3dSceneView.LabelBinding threeDBinding;
    private int screenHandle;
    private int threeDHandle;
    private int crossingHandle;
    private int orthoOldHandle;
    private int orthoNewHandle;
    private int touchHandle;
    private final AtomicBoolean touched = new AtomicBoolean();
    private final AtomicBoolean touched3D = new AtomicBoolean();
    private float[] threeDMatrix;
    private boolean finished;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        scene = new Null3dSceneView(this);
        setContentView(scene);
        main.postDelayed(() -> {
            if (!finished) fail("the probe did not finish in time");
        }, PROBE_TIMEOUT_MS);
        new Thread(
                        () -> {
                            try {
                                final NativeHost created = new NativeHost(getAssets());
                                main.post(
                                        () -> {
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
        if (current != null) new Thread(current::close, "label-probe-close").start();
        super.onDestroy();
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
        options.entry = "label-probe-entry.js";
        options.preset = "";
        options.input = false;
        return options;
    }

    private void startProbeSketch() {
        if (finished) return;
        try {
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
            threeDMatrix =
                    new float[] {
                        0.75f, -0.25f, 200f, 0.125f, 1.5f, 300f, 0.01f, -0.02f, 1f
                    };
            threeDView.setOnTouchListener(
                    (v, event) -> {
                        if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
                            touched3D.set(true);
                        }
                        return true;
                    });
            crossingView = makeView(80, 40, false);
            orthoOldView = makeView(60, 30, false);
            orthoNewView = makeView(60, 30, false);
            touchView = makeView(60, 30, true);
            screenBinding = scene.bindLabel("screen", screenView);
            threeDBinding =
                    scene.bindLabel(
                            "world", threeDView, new Null3dSceneView.LabelOptions(true));
            final Null3dSceneView.LabelBinding crossing = scene.bindLabel("crossing", crossingView);
            final Null3dSceneView.LabelBinding orthoOld =
                    scene.bindLabel("orthoOld", orthoOldView);
            final Null3dSceneView.LabelBinding orthoNew =
                    scene.bindLabel("orthoNew", orthoNewView);
            final Null3dSceneView.LabelBinding touch =
                    scene.bindLabel("touch", touchView, new Null3dSceneView.LabelOptions(true));
            check(screenBinding != null && threeDBinding != null && crossing != null
                    && orthoOld != null && orthoNew != null && touch != null,
                    "a label bind returned null");
            screenHandle = screenBinding.handle();
            threeDHandle = threeDBinding.handle();
            crossingHandle = crossing.handle();
            orthoOldHandle = orthoOld.handle();
            orthoNewHandle = orthoNew.handle();
            touchHandle = touch.handle();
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
                        "globalThis.__probeBinds = [];\n"
                                + "globalThis.__probeMessages = [];\n"
                                + "globalThis.__probeBindOff = __null3dHost.ui.observeLabelBindings((change) => {\n"
                                + "  __probeBinds.push(change);\n"
                                + "});\n"
                                + "globalThis.__probeMessageOff = __null3dHost.ui.onMessage((name, json) => {\n"
                                + "  __probeMessages.push([name, json]);\n"
                                + "});\n"
                                + "globalThis.__probeMakeSnapshot = function (token, epoch, frame, entries) {\n"
                                + "  const buffer = new ArrayBuffer(32 + entries.length * 64);\n"
                                + "  const bytes = new Uint8Array(buffer);\n"
                                + "  bytes.set([78, 51, 76, 66], 0);\n"
                                + "  const view = new DataView(buffer);\n"
                                + "  view.setUint16(4, 1, true);\n"
                                + "  view.setUint16(6, 0, true);\n"
                                + "  view.setUint32(8, token, true);\n"
                                + "  view.setUint32(12, epoch, true);\n"
                                + "  view.setUint32(16, frame, true);\n"
                                + "  view.setUint32(20, entries.length, true);\n"
                                + "  view.setUint32(24, 64, true);\n"
                                + "  view.setUint32(28, 0, true);\n"
                                + "  entries.forEach((entry, index) => {\n"
                                + "    const at = 32 + index * 64;\n"
                                + "    view.setUint32(at, entry.handle, true);\n"
                                + "    view.setUint8(at + 4, entry.kind);\n"
                                + "    view.setUint8(at + 5, entry.kind === 1 ? 1 : 3);\n"
                                + "    if (entry.kind === 1) {\n"
                                + "      view.setFloat32(at + 8, entry.x, true);\n"
                                + "      view.setFloat32(at + 12, entry.y, true);\n"
                                + "    } else {\n"
                                + "      for (let k = 0; k < 9; k++) view.setFloat32(at + 8 + k * 4, entry.matrix[k], true);\n"
                                + "    }\n"
                                + "  });\n"
                                + "  return buffer;\n"
                                + "};\n",
                        "label-probe-observers.js");
        check(error == null, "observer setup failed: " + error);
        waitForScript(
                "if (__probeBinds.length < 9) throw new Error('PENDING');\n"
                        + "const ids = __probeBinds.map((change) => change.id + ':' + change.op);\n"
                        + "for (const want of ['replace:bind', 'replace:unbind', 'screen:bind', "
                        + "'world:bind', 'crossing:bind', 'orthoOld:bind', 'orthoNew:bind', 'touch:bind']) "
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
            final String frame9 = "[" + screenRecord(screenHandle, 150f, 60f) + "]";
            final String frame10 =
                    "["
                            + screenRecord(screenHandle, 100.5f, 60.25f)
                            + ","
                            + matrixRecord(threeDHandle, threeDMatrix)
                            + ","
                            + matrixRecord(
                                    crossingHandle, new float[] {1, 0, 0, 0, 1, 0, 0, 0, 0f})
                            + ","
                            + matrixRecord(
                                    orthoOldHandle,
                                    new float[] {1, 0, 100, 0, 1, 100, 0, 0, 1})
                            + ","
                            + matrixRecord(
                                    orthoNewHandle,
                                    new float[] {1, 0, 200, 0, 1, 200, 0, 0, 1})
                            + ","
                            + screenRecord(touchHandle, 300f, 200f)
                            + "]";
            final String script =
                    "__probeStatsBefore = __null3dHost.ui.stats();\n"
                            + "__null3dHost.ui.sendLabelFrame(__probeMakeSnapshot("
                            + token + ",100,9," + frame9 + "));\n"
                            + "__null3dHost.ui.sendLabelFrame(__probeMakeSnapshot("
                            + token + ",100,10," + frame10 + "));\n";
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
            check(crossingView.getVisibility() == View.INVISIBLE, "crossing label stayed visible");
            check(orthoOldView.getVisibility() == View.VISIBLE
                    && orthoNewView.getVisibility() == View.VISIBLE, "orthographic labels hidden");
            check(orthoNewView.getTranslationZ() > orthoOldView.getTranslationZ(),
                    "newer orthographic label is not above the older one");
            final float[] pixelMatrix =
                    LabelTransform.pixelHomography(
                            threeDMatrix,
                            threeDView.getWidth(),
                            threeDView.getHeight(),
                            density);
            check(pixelMatrix != null, "3D label pixel homography is invalid");
            final float localX = threeDView.getWidth() / 2f;
            final float localY = threeDView.getHeight() / 2f;
            final float w = pixelMatrix[6] * localX + pixelMatrix[7] * localY + pixelMatrix[8];
            final float touch3DX =
                    (pixelMatrix[0] * localX + pixelMatrix[1] * localY + pixelMatrix[2]) / w;
            final float touch3DY =
                    (pixelMatrix[3] * localX + pixelMatrix[4] * localY + pixelMatrix[5]) / w;
            final MotionEvent threeDDown =
                    MotionEvent.obtain(
                            0, 0, MotionEvent.ACTION_DOWN, touch3DX, touch3DY, 0);
            final MotionEvent threeDUp =
                    MotionEvent.obtain(0, 10, MotionEvent.ACTION_UP, touch3DX, touch3DY, 0);
            scene.dispatchTouchEvent(threeDDown);
            scene.dispatchTouchEvent(threeDUp);
            threeDDown.recycle();
            threeDUp.recycle();
            check(touched3D.get(), "touchable 3D label did not receive the touch");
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
            final String statsError =
                    host.runScript(
                            "if ((__null3dHost.ui.stats().labelSnapshotsDropped "
                                    + "- __probeStatsBefore.labelSnapshotsDropped) < 1) "
                                    + "throw new Error('coalesced frames were not counted');",
                            "label-probe-coalesce.js");
            check(statsError == null, "coalescing check failed: " + statsError);
            final float before = screenView.getTranslationX();
            final int token = scene.viewToken();
            final String error =
                    host.runScript(
                            "__probeStaleBefore = __null3dHost.ui.stats().labelSnapshotsStale;\n"
                                    + "__null3dHost.ui.sendLabelFrame(__probeMakeSnapshot("
                                    + token + ",100,9," + "[" + screenRecord(screenHandle, 150f, 60f) + "]"
                                    + "));\n",
                            "label-probe-stale-frame.js");
            check(error == null, "stale frame send failed: " + error);
            main.postDelayed(() -> checkStaleFrame(before), 400);
        } catch (Throwable failure) {
            fail("check snapshot: " + Log.getStackTraceString(failure));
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
            final int token = scene.viewToken();
            final String newer =
                    "__probeStaleBefore = null;\n"
                            + "__null3dHost.ui.sendLabelFrame(__probeMakeSnapshot("
                            + token + ",100,11,[" + screenRecord(screenHandle, 500f, 60f) + "]));\n";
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
            final String error =
                    host.runScript(
                            "__null3dHost.ui.clearLabels(" + scene.viewToken() + ");",
                            "label-probe-clear.js");
            check(error == null, "clear labels send failed: " + error);
            main.postDelayed(this::checkClearedAndCapacity, 400);
        } catch (Throwable failure) {
            fail("newer check: " + Log.getStackTraceString(failure));
        }
    }

    private void checkClearedAndCapacity() {
        try {
            check(screenView.getParent() == null && threeDView.getParent() == null
                    && touchView.getParent() == null, "clearLabels left bound views attached");
            check(!screenBinding.isActive() && !threeDBinding.isActive(),
                    "clearLabels left a binding handle active");
            final String unsubscribe =
                    host.runScript(
                            "__probeBindOff(); __probeMessageOff();",
                            "label-probe-unsubscribe.js");
            check(unsubscribe == null, "observer unsubscribe failed: " + unsubscribe);
            final List<Null3dSceneView.LabelBinding> bindings = new ArrayList<>(MAX_BINDINGS);
            for (int index = 0; index < MAX_BINDINGS; index++) {
                final View view = makeView(4, 4, false);
                final Null3dSceneView.LabelBinding binding = scene.bindLabel("cap" + index, view);
                check(binding != null, "binding " + index + " below capacity returned null");
                bindings.add(binding);
            }
            check(bindings.get(0).isActive(), "the first capacity binding is not active");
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

    private static String screenRecord(int handle, float x, float y) {
        return "{handle:" + handle + ",kind:1,x:" + x + ",y:" + y + "}";
    }

    private static String matrixRecord(int handle, float[] matrix) {
        final StringBuilder out = new StringBuilder("{handle:").append(handle).append(",kind:2,matrix:[");
        for (int index = 0; index < matrix.length; index++) {
            if (index > 0) out.append(',');
            out.append(matrix[index]);
        }
        return out.append("]}").toString();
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
