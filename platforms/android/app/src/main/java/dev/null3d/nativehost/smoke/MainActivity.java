package dev.null3d.nativehost.smoke;

import android.app.Activity;
import android.graphics.PixelFormat;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.MotionEvent;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.WindowManager;

import dev.null3d.nativehost.NativeHost;
import dev.null3d.nativehost.SceneInput;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Runs the Android platform smoke test once the window has a surface: loads the native host through
 * JNI, configures the surface, reads assets, starts an engine in JavaScriptCore, pauses and resumes,
 * checks that the core memory survived, and destroys the engine.
 */
public final class MainActivity extends Activity implements SurfaceHolder.Callback {
    private static final String TAG = "Null3DSmoke";
    private static final AtomicBoolean STARTED = new AtomicBoolean();

    private final Handler handler = new Handler(Looper.getMainLooper());
    private Surface pendingSurface;
    private int pendingWidth;
    private int pendingHeight;
    private final Runnable startSmoke = this::startPendingSmoke;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        SurfaceView view = new SurfaceView(this);
        view.getHolder().setFormat(PixelFormat.RGBA_8888);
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
        if (!STARTED.compareAndSet(false, true)) return;
        new Thread(() -> runSmoke(surface, width, height), "null3d-smoke").start();
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {}

    private void runSmoke(Surface surface, int width, int height) {
        NativeHost host = null;
        try {
            host = new NativeHost(getApplicationContext().getAssets());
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
            waitFor(
                    host,
                    "globalThis.__smokeMicrotask === true && globalThis.__smokeTimer === true && "
                            + "globalThis.__smokeFrame === true && globalThis.__smokeWorkerReady === true && "
                            + "globalThis.__smokeWorkerEcho === true && globalThis.__smokeWorkerBuffer === '1,2,3,4' && "
                            + "globalThis.__smokeImageReady === true && "
                            + "globalThis.__smokeGpuReady === true",
                    3000);

            String hookSetup =
                    "globalThis.__smokeViewEvents = [];\n"
                            + "globalThis.__smokeViewOff = __null3dHost.view.observe(1, (event) => { __smokeViewEvents.push(event); });\n"
                            + "globalThis.__smokeLifecycle = [];\n"
                            + "__null3dHost.lifecycle.observe((event) => { __smokeLifecycle.push(event); });\n"
                            + "globalThis.__smokeInput = [];\n"
                            + "__null3dHost.input.observeScene(1, (event) => { __smokeInput.push(event); });\n"
                            + "globalThis.__smokeGamepadChanges = 0;\n"
                            + "__null3dHost.input.observeGamepads(1, () => { __smokeGamepadChanges++; });\n"
                            + "globalThis.__smokeCheckHooks = () => {\n"
                            + "  if (__smokeViewEvents.length < 2 || __smokeLifecycle.length !== 1 || "
                            + "__smokeGamepadChanges !== 1 || __smokeInput.length !== 1) return false;\n"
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
            waitFor(host, "globalThis.__smokeCheckHooks()", 3000);
            host.emitLifecycle(NativeHost.LIFECYCLE_SHOWN);
            waitFor(
                    host,
                    "globalThis.__smokeLifecycle.length === 2 && "
                            + "__smokeLifecycle[1] === 'shown' && "
                            + "__null3dHost.lifecycle.hidden() === false",
                    3000);
            SceneInput sceneInput = new SceneInput(host, 2.0f);
            final long now = SystemClock.uptimeMillis();
            MotionEvent downEvent =
                    MotionEvent.obtain(now, now, MotionEvent.ACTION_DOWN, 20f, 40f, 0);
            MotionEvent moveEvent =
                    MotionEvent.obtain(now, now + 1, MotionEvent.ACTION_MOVE, 30f, 50f, 0);
            MotionEvent upEvent =
                    MotionEvent.obtain(now, now + 2, MotionEvent.ACTION_UP, 30f, 50f, 0);
            check(sceneInput.onTouchEvent(downEvent), "the scene input refused pointer down");
            check(sceneInput.onTouchEvent(moveEvent), "the scene input refused pointer move");
            check(sceneInput.onTouchEvent(upEvent), "the scene input refused pointer up");
            downEvent.recycle();
            moveEvent.recycle();
            upEvent.recycle();
            waitFor(
                    host,
                    "globalThis.__smokeInput.length === 4 && "
                            + "__smokeInput[1].kind === 'pointerdown' && "
                            + "__smokeInput[1].pointerType === 'touch' && "
                            + "__smokeInput[1].x === 10 && __smokeInput[1].y === 20 && "
                            + "__smokeInput[2].kind === 'pointermove' && "
                            + "__smokeInput[2].x === 15 && __smokeInput[2].y === 25 && "
                            + "__smokeInput[3].kind === 'pointerup'",
                    3000);
            error = host.runPlatformSelfCheck();
            check(error == null, "the platform self check failed: " + error);

            host.pause();
            error = host.runPlatformPausedCheck();
            check(error == null, "the paused lifecycle check failed: " + error);
            check(!host.configureSurface(width, height, false),
                    "configure succeeded while paused");
            error = host.runAssetScript("smoke-paused.js");
            check(error == null, "the paused canvas script failed: " + error);
            waitFor(host, "globalThis.__smokePausedReady === true", 3000);
            host.resume();
            check(!host.configureSurface(width, height, false),
                    "configure succeeded after resume before attaching a surface");
            check(host.attachSurface(surface), "reattachSurface failed");
            check(host.configureSurface(width, height, false), "reconfigure after resume failed");

            error = host.runPlatformSelfCheck();
            check(error == null, "the platform self check after resume failed: " + error);

            error = host.runAssetScript("smoke-finish.js");
            check(error == null, "the finish script failed: " + error);
            waitFor(host, "globalThis.__smokeAfterResumeReady === true", 3000);

            Log.i(TAG, "NULL3D_ANDROID_SMOKE_OK width=" + width + " height=" + height);
        } catch (Throwable failure) {
            Log.e(TAG, "NULL3D_ANDROID_SMOKE_FAIL: " + Log.getStackTraceString(failure));
        } finally {
            if (host != null) host.close();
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
