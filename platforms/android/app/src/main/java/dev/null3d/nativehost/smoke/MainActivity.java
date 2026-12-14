package dev.null3d.nativehost.smoke;

import android.app.Activity;
import android.graphics.PixelFormat;
import android.os.Bundle;
import android.util.Log;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.WindowManager;

import dev.null3d.nativehost.NativeHost;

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
        if (width <= 0 || height <= 0 || !STARTED.compareAndSet(false, true)) return;
        final Surface surface = holder.getSurface();
        new Thread(() -> runSmoke(surface, width, height), "null3d-smoke").start();
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {}

    private void runSmoke(Surface surface, int width, int height) {
        NativeHost host = null;
        try {
            host = new NativeHost(getAssets());
            check(!host.configureSurface(width, height, false), "configure succeeded before attach");
            check(!host.attachSurface(null), "attach accepted a null surface");
            check(host.attachSurface(surface), "attachSurface failed");
            check(host.configureSurface(width, height, false), "configureSurface failed");
            check(!host.configureSurface(0, height, false), "configure accepted zero width");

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
            expectIoFailure(host, startScript, source.length + 1, 1);
            expectIoFailure(host, "missing-file.js", 0, 1);

            String error = host.runAssetScript(startScript);
            check(error == null, "the start script failed: " + error);
            waitFor(
                    host,
                    "globalThis.__smokeMicrotask === true && globalThis.__smokeTimer === true && "
                            + "globalThis.__smokeFrame === true && globalThis.__smokeWorkerReady === true && "
                            + "globalThis.__smokeWorkerEcho === true && globalThis.__smokeWorkerBuffer === '1,2,3,4'",
                    3000);

            host.sendInput(2, 12.5f, 34.5f, 1, 1, 1, 0, 0);
            error = host.runPlatformSelfCheck();
            check(error == null, "the platform self check failed: " + error);

            host.pause();
            check(!host.configureSurface(width, height, false),
                    "configure succeeded while paused");
            host.resume();
            check(host.attachSurface(surface), "reattachSurface failed");
            check(host.configureSurface(width, height, false), "reconfigure after resume failed");

            error = host.runPlatformSelfCheck();
            check(error == null, "the platform self check after resume failed: " + error);

            error = host.runAssetScript("smoke-finish.js");
            check(error == null, "the finish script failed: " + error);

            Log.i(TAG, "NULL3D_ANDROID_SMOKE_OK width=" + width + " height=" + height);
        } catch (Throwable failure) {
            Log.e(TAG, "NULL3D_ANDROID_SMOKE_FAIL: " + Log.getStackTraceString(failure));
        } finally {
            if (host != null) host.close();
        }
    }

    private static void waitFor(NativeHost host, String condition, long timeoutMs)
            throws InterruptedException {
        final long deadline = System.currentTimeMillis() + timeoutMs;
        String error = "pending";
        final String script =
                "if (globalThis.__smokeWorkerError) throw new Error(globalThis.__smokeWorkerError);\n"
                        + "if (!(" + condition + ")) throw new Error('pending');";
        while (System.currentTimeMillis() < deadline) {
            error = host.runScript(script, "smoke-wait.js");
            if (error == null) return;
            Thread.sleep(10);
        }
        throw new IllegalStateException("the JS smoke checks timed out: " + error);
    }

    private static void expectIoFailure(NativeHost host, String path, long offset, long length) {
        try {
            host.readAssetRange(path, offset, length);
        } catch (IOException expected) {
            return;
        }
        throw new IllegalStateException("the asset range read should have failed: " + path);
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new IllegalStateException(message);
    }
}
