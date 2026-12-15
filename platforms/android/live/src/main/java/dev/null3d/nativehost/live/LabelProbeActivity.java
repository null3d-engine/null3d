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

import dev.null3d.nativehost.NativeHost;
import dev.null3d.nativehost.Null3dSceneView;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Drives Null3dSceneView on a device: label binding, full-state snapshot application, crossing
 * hiding, depth order, touchable label dispatch, stale frame rejection, clearing, and the
 * asynchronous start/stop state machine. Logs NULL3D_LABEL_PROBE_OK or NULL3D_LABEL_PROBE_FAIL.
 */
public final class LabelProbeActivity extends Activity {
    private static final String TAG = "Null3DLabelProbe";

    private final Handler main = new Handler(Looper.getMainLooper());
    private Null3dSceneView scene;
    private NativeHost host;
    private View screenView;
    private View threeDView;
    private View crossingView;
    private View orthoOldView;
    private View orthoNewView;
    private View touchView;
    private int screenHandle;
    private int threeDHandle;
    private int crossingHandle;
    private int orthoOldHandle;
    private int orthoNewHandle;
    private int touchHandle;
    private final AtomicBoolean touched = new AtomicBoolean();

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        scene = new Null3dSceneView(this);
        setContentView(scene);
        new Thread(
                        () -> {
                            try {
                                final NativeHost created = new NativeHost(getAssets());
                                main.post(
                                        () -> {
                                            host = created;
                                            scene.bindHost(created);
                                            main.postDelayed(this::bindLabels, 500);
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

    private void bindLabels() {
        try {
            if (!scene.isAttachedToWindow()) {
                fail("scene view is not attached");
                return;
            }
            // Replacement and unbind semantics first.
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
            crossingView = makeView(80, 40, false);
            orthoOldView = makeView(60, 30, false);
            orthoNewView = makeView(60, 30, false);
            touchView = makeView(60, 30, true);
            final Null3dSceneView.LabelBinding screen = scene.bindLabel("screen", screenView);
            final Null3dSceneView.LabelBinding world = scene.bindLabel("world", threeDView);
            final Null3dSceneView.LabelBinding crossing =
                    scene.bindLabel("crossing", crossingView);
            final Null3dSceneView.LabelBinding orthoOld =
                    scene.bindLabel("orthoOld", orthoOldView);
            final Null3dSceneView.LabelBinding orthoNew =
                    scene.bindLabel("orthoNew", orthoNewView);
            final Null3dSceneView.LabelBinding touch =
                    scene.bindLabel(
                            "touch", touchView, new Null3dSceneView.LabelOptions(true));
            check(screen != null && world != null && crossing != null && orthoOld != null
                    && orthoNew != null && touch != null, "a label bind returned null");
            screenHandle = screen.handle();
            threeDHandle = world.handle();
            crossingHandle = crossing.handle();
            orthoOldHandle = orthoOld.handle();
            orthoNewHandle = orthoNew.handle();
            touchHandle = touch.handle();
            main.postDelayed(this::sendFirstSnapshot, 400);
        } catch (Throwable failure) {
            fail("bind: " + Log.getStackTraceString(failure));
        }
    }

    private void sendFirstSnapshot() {
        try {
            check(screenView.getWidth() == 100, "screen view width " + screenView.getWidth());
            check(touchView.getWidth() == 60, "touch view width " + touchView.getWidth());
            final int token = scene.viewToken();
            final ByteBuffer out = ByteBuffer.allocate(32 + 6 * 64).order(ByteOrder.LITTLE_ENDIAN);
            out.put((byte) 'N').put((byte) '3').put((byte) 'L').put((byte) 'B');
            out.putShort((short) 1).putShort((short) 0);
            out.putInt(token).putInt(100).putInt(10).putInt(6).putInt(64).putInt(0);
            putScreen(out, screenHandle, 100.5f, 60.25f);
            put3d(out, threeDHandle, new float[] {
                0.75f, -0.25f, 12.5f, 0.125f, 1.5f, -3.75f, 0.0005f, -0.001f, 1f
            });
            put3d(out, crossingHandle, new float[] {1, 0, 0, 0, 1, 0, 0, 0, 0f});
            put3d(out, orthoOldHandle, new float[] {1, 0, 100, 0, 1, 100, 0, 0, 1});
            put3d(out, orthoNewHandle, new float[] {1, 0, 200, 0, 1, 200, 0, 0, 1});
            putScreen(out, touchHandle, 300f, 200f);
            scene.onLabelFrame(token, 100, 10, out.array());
            main.postDelayed(this::checkFirstSnapshot, 300);
        } catch (Throwable failure) {
            fail("snapshot: " + Log.getStackTraceString(failure));
        }
    }

    private void checkFirstSnapshot() {
        try {
            final float density = host.devicePixelRatio();
            check(screenView.getVisibility() == View.VISIBLE, "screen label is hidden");
            final float expectedX = 100.5f * density - screenView.getWidth() / 2f - screenView.getLeft();
            final float expectedY = 60.25f * density - screenView.getHeight() / 2f - screenView.getTop();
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
            check(touchView.getVisibility() == View.VISIBLE, "touch label is hidden");
            final float touchX = 300f * density;
            final float touchY = 200f * density;
            final MotionEvent down = MotionEvent.obtain(0, 0, MotionEvent.ACTION_DOWN, touchX, touchY, 0);
            final MotionEvent up = MotionEvent.obtain(0, 10, MotionEvent.ACTION_UP, touchX, touchY, 0);
            scene.dispatchTouchEvent(down);
            scene.dispatchTouchEvent(up);
            down.recycle();
            up.recycle();
            check(touched.get(), "touchable label did not receive the touch");
            final float before = screenView.getTranslationX();
            final ByteBuffer stale = ByteBuffer.allocate(32 + 64).order(ByteOrder.LITTLE_ENDIAN);
            stale.put((byte) 'N').put((byte) '3').put((byte) 'L').put((byte) 'B');
            stale.putShort((short) 1).putShort((short) 0);
            stale.putInt(scene.viewToken()).putInt(100).putInt(9).putInt(1).putInt(64).putInt(0);
            putScreen(stale, screenHandle, 500f, 60f);
            scene.onLabelFrame(scene.viewToken(), 100, 9, stale.array());
            main.postDelayed(() -> {
                try {
                    check(Math.abs(screenView.getTranslationX() - before) < 0.001f,
                            "a stale frame moved the label");
                    final ByteBuffer newer = ByteBuffer.allocate(32 + 64).order(ByteOrder.LITTLE_ENDIAN);
                    newer.put((byte) 'N').put((byte) '3').put((byte) 'L').put((byte) 'B');
                    newer.putShort((short) 1).putShort((short) 0);
                    newer.putInt(scene.viewToken()).putInt(100).putInt(11).putInt(1).putInt(64).putInt(0);
                    putScreen(newer, screenHandle, 500f, 60f);
                    scene.onLabelFrame(scene.viewToken(), 100, 11, newer.array());
                    main.postDelayed(this::checkNewerAndClear, 300);
                } catch (Throwable failure) {
                    fail("stale check: " + Log.getStackTraceString(failure));
                }
            }, 300);
        } catch (Throwable failure) {
            fail("check snapshot: " + Log.getStackTraceString(failure));
        }
    }

    private void checkNewerAndClear() {
        try {
            final float density = host.devicePixelRatio();
            final float expectedX = 500f * density - screenView.getWidth() / 2f - screenView.getLeft();
            check(Math.abs(screenView.getTranslationX() - expectedX) < 0.05f,
                    "newer frame did not move the label");
            scene.clearLabels(scene.viewToken());
            main.postDelayed(this::checkClearedAndStart, 200);
        } catch (Throwable failure) {
            fail("newer check: " + Log.getStackTraceString(failure));
        }
    }

    private void checkClearedAndStart() {
        try {
            check(screenView.getParent() == null && threeDView.getParent() == null,
                    "clearLabels left bound views attached");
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
                host.emitLabelBinding(scene.viewToken(), 9999, 1, 0, "\uD800");
            } catch (IllegalArgumentException expected) {
                invalidRejected = true;
            }
            check(invalidRejected, "JNI accepted an unpaired surrogate label id");
            scene.setSketchStopped(false);
            final Null3dSceneView.StartOptions options = new Null3dSceneView.StartOptions();
            options.entry = "label-probe-entry.js";
            options.preset = "";
            options.input = false;
            final AtomicBoolean busyRejected = new AtomicBoolean();
            scene.start(options, new Null3dSceneView.StartCallback() {
                @Override
                public void onReady() {
                    main.postDelayed(() -> startStop(), 100);
                }

                @Override
                public void onError(String message) {
                    fail("start error: " + message);
                }
            });
            scene.start(options, new Null3dSceneView.StartCallback() {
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
        } catch (Throwable failure) {
            fail("start: " + Log.getStackTraceString(failure));
        }
    }

    private void startStop() {
        scene.stopSketch(new Null3dSceneView.StopCallback() {
            @Override
            public void onStopped() {
                Log.i(TAG, "NULL3D_LABEL_PROBE_OK");
                finish();
            }

            @Override
            public void onError(String message) {
                fail("stop error: " + message);
            }
        });
    }

    private static void putScreen(ByteBuffer out, int handle, float x, float y) {
        out.putInt(handle).put((byte) 1).put((byte) 1).putShort((short) 0);
        out.putFloat(x).putFloat(y);
        for (int i = 0; i < 48; i++) out.put((byte) 0);
    }

    private static void put3d(ByteBuffer out, int handle, float[] matrix) {
        out.putInt(handle).put((byte) 2).put((byte) 3).putShort((short) 0);
        for (int i = 0; i < 9; i++) out.putFloat(matrix[i]);
        for (int i = 0; i < 20; i++) out.put((byte) 0);
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new IllegalStateException(message);
    }

    private void fail(String message) {
        Log.e(TAG, "NULL3D_LABEL_PROBE_FAIL: " + message);
        main.post(this::finish);
    }
}
