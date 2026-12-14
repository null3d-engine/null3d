package dev.null3d.nativehost.live;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.PixelCopy;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.ViewGroup;
import android.view.WindowManager;

import dev.null3d.nativehost.NativeHost;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.BitSet;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Runs the built Creek sketch in the native host on the window's surface. The shared native page
 * bootstrap runs as the sketch script loads. The activity forwards surface and lifecycle changes to
 * the host, waits for the first frame and then for the garden and plant loads to settle, and leaves
 * the running engine alive until the activity is destroyed. With the capture extra, it runs the
 * held frame at one second on a 960 x 540 canvas and copies the SurfaceView's queued canvas buffer
 * into a PNG with PixelCopy, without window chrome.
 */
public final class CreekActivity extends Activity implements SurfaceHolder.Callback {
    private static final String TAG = "Null3DCreek";
    private static final long FIRST_FRAME_TIMEOUT_MS = 300_000;
    private static final long SETTLED_TIMEOUT_MS = 600_000;
    private static final int CAPTURE_WIDTH = 960;
    private static final int CAPTURE_HEIGHT = 540;
    private static final int CAPTURE_HOLD_SECONDS = 1;
    private static final String CAPTURE_FILE = "creek-live.png";
    private static final AtomicBoolean STARTED = new AtomicBoolean();

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Object hostLock = new Object();
    private NativeHost host;
    private SurfaceView view;
    private Surface surface;
    private int surfaceWidth;
    private int surfaceHeight;
    private boolean activityPaused;
    private boolean destroyed;
    private boolean hostPaused;
    private boolean surfaceAttached;
    private volatile boolean stopping;
    private boolean captureMode;
    private final Runnable startLive = this::startPendingLive;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        captureMode = getIntent().getBooleanExtra("capture", false);
        view = new SurfaceView(this);
        view.getHolder().setFormat(PixelFormat.RGBA_8888);
        view.getHolder().addCallback(this);
        if (captureMode) {
            clearCaptureFiles();
            setContentView(view, new ViewGroup.LayoutParams(CAPTURE_WIDTH, CAPTURE_HEIGHT));
            Log.i(
                    TAG,
                    "NULL3D_CREEK_CAPTURE hold="
                            + CAPTURE_HOLD_SECONDS
                            + " width="
                            + CAPTURE_WIDTH
                            + " height="
                            + CAPTURE_HEIGHT);
        } else {
            setContentView(view);
        }
        Log.i(TAG, "NULL3D_CREEK_START");
    }

    @Override
    protected void onPause() {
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
    }

    @Override
    protected void onResume() {
        super.onResume();
        synchronized (hostLock) {
            activityPaused = false;
            if (destroyed) return;
            final NativeHost current = host;
            if (current == null) {
                if (surface != null && surface.isValid()) {
                    handler.removeCallbacks(startLive);
                    handler.post(startLive);
                }
                return;
            }
            if (surface != null && surface.isValid()) {
                if (hostPaused) {
                    current.resume();
                    hostPaused = false;
                }
                if (!surfaceAttached) {
                    surfaceAttached =
                            attachAndConfigureLocked(current, surface, surfaceWidth, surfaceHeight);
                }
            } else if (!hostPaused) {
                current.pause();
                hostPaused = true;
                surfaceAttached = false;
            }
        }
    }

    @Override
    protected void onDestroy() {
        final NativeHost closing;
        synchronized (hostLock) {
            destroyed = true;
            stopping = true;
            handler.removeCallbacks(startLive);
            closing = host;
            host = null;
            surface = null;
            hostPaused = true;
            surfaceAttached = false;
        }
        super.onDestroy();
        if (closing != null) {
            new Thread(() -> {
                try {
                    closing.close();
                } catch (Throwable failure) {
                    Log.w(TAG, "NULL3D_CREEK_CLOSE_FAIL: " + Log.getStackTraceString(failure));
                }
            }, "null3d-live-close").start();
        }
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {}

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        if (width <= 0 || height <= 0) return;
        final Surface changed = holder.getSurface();
        if (changed == null) return;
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
            if (surfaceAttached) {
                if (!current.configureSurface(width, height, false)) {
                    Log.w(TAG, "NULL3D_CREEK_CONFIGURE_FAIL width=" + width + " height=" + height);
                    surfaceAttached = attachAndConfigureLocked(current, changed, width, height);
                }
            } else {
                surfaceAttached = attachAndConfigureLocked(current, changed, width, height);
            }
        }
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        synchronized (hostLock) {
            surface = null;
            handler.removeCallbacks(startLive);
            final NativeHost current = host;
            if (current != null && !hostPaused) {
                current.pause();
                hostPaused = true;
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
            if (!STARTED.compareAndSet(false, true)) return;
        }
        new Thread(this::runLive, "null3d-live").start();
    }

    private void runLive() {
        NativeHost created = null;
        boolean assigned = false;
        boolean succeeded = false;
        try {
            synchronized (hostLock) {
                if (destroyed || activityPaused || surface == null || !surface.isValid()
                        || surfaceWidth <= 0 || surfaceHeight <= 0) {
                    if (!destroyed) STARTED.compareAndSet(true, false);
                    return;
                }
            }
            created = new NativeHost(getApplicationContext().getAssets());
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
            if (captureMode && (width != CAPTURE_WIDTH || height != CAPTURE_HEIGHT)) {
                throw new IllegalStateException(
                        "the capture surface is " + width + "x" + height + ", not 960x540");
            }
            String setup =
                    "globalThis.__null3dSurface = { width: "
                            + (captureMode ? CAPTURE_WIDTH : width)
                            + ", height: "
                            + (captureMode ? CAPTURE_HEIGHT : height)
                            + " };";
            if (captureMode) {
                setup +=
                        "\nglobalThis.__null3dCapture = { hold: "
                                + CAPTURE_HOLD_SECONDS
                                + ", width: "
                                + CAPTURE_WIDTH
                                + ", height: "
                                + CAPTURE_HEIGHT
                                + " };";
            }
            String error = created.runScript(setup, "creek-surface.js");
            check(error == null, "the surface size script failed: " + error);

            error = created.runAssetScript("sketch.js");
            check(error == null, "the sketch script failed: " + error);
            Log.i(TAG, "NULL3D_CREEK_SKETCH_SCRIPT_OK");

            error = created.runAssetScript("boot.js");
            check(error == null, "the boot script failed: " + error);
            Log.i(TAG, "NULL3D_CREEK_BOOT_SCRIPT_OK");

            waitForFlag(
                    created,
                    "if (globalThis.__creekError) throw new Error('CREEKERR: ' + globalThis.__creekError);\n"
                            + "if (globalThis.__creekFirstFrame !== true) throw new Error('PENDING');",
                    FIRST_FRAME_TIMEOUT_MS,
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
            if (captureMode) captureLiveFrame();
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

    private void captureLiveFrame() throws IOException, InterruptedException {
        final SurfaceView target = view;
        if (target == null || !target.getHolder().getSurface().isValid()) {
            throw new IllegalStateException("the capture SurfaceView has no valid surface");
        }
        Bitmap bitmap = Bitmap.createBitmap(CAPTURE_WIDTH, CAPTURE_HEIGHT, Bitmap.Config.ARGB_8888);
        try {
            final CountDownLatch done = new CountDownLatch(1);
            final int[] result = {PixelCopy.ERROR_UNKNOWN};
            PixelCopy.request(
                    target,
                    bitmap,
                    code -> {
                        result[0] = code;
                        done.countDown();
                    },
                    handler);
            if (!done.await(30, TimeUnit.SECONDS)) {
                throw new IllegalStateException("PixelCopy did not finish within 30 s");
            }
            if (result[0] != PixelCopy.SUCCESS) {
                throw new IllegalStateException("PixelCopy failed with code " + result[0]);
            }
            bitmap.setHasAlpha(false);
            byte[] rgba = new byte[CAPTURE_WIDTH * CAPTURE_HEIGHT * 4];
            bitmap.copyPixelsToBuffer(ByteBuffer.wrap(rgba));
            for (int i = 3; i < rgba.length; i += 4) rgba[i] = (byte) 255;
            File externalDir = getExternalFilesDir(null);
            if (externalDir == null) throw new IOException("no external files folder for capture");
            File external = new File(externalDir, CAPTURE_FILE);
            File internal = new File(getFilesDir(), CAPTURE_FILE);
            for (File file : new File[] {external, internal}) {
                try (OutputStream out = new FileOutputStream(file)) {
                    if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)) {
                        throw new IOException("cannot encode the captured picture to " + file);
                    }
                }
            }
            Log.i(
                    TAG,
                    "NULL3D_CREEK_CAPTURE_PICTURE: "
                            + "{\"width\":"
                            + CAPTURE_WIDTH
                            + ",\"height\":"
                            + CAPTURE_HEIGHT
                            + ",\"path\":\""
                            + external
                            + "\",\"method\":\"PixelCopy SurfaceView\",\"sha256\":\""
                            + sha256(rgba)
                            + "\",\"colors\":"
                            + colors(rgba)
                            + "}");
        } finally {
            bitmap.recycle();
        }
    }

    private void clearCaptureFiles() {
        for (File folder : new File[] {getExternalFilesDir(null), getFilesDir()}) {
            if (folder == null) continue;
            File file = new File(folder, CAPTURE_FILE);
            if (file.exists() && !file.delete()) Log.w(TAG, "cannot delete " + file);
        }
    }

    /** The hash of the RGBA bytes, which tells whether a copy of the saved file is whole. */
    private static String sha256(byte[] bytes) {
        try {
            StringBuilder text = new StringBuilder();
            for (byte b : MessageDigest.getInstance("SHA-256").digest(bytes))
                text.append(String.format("%02x", b));
            return text.toString();
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException(error);
        }
    }

    /** How many colors the picture has. A blank one has few. */
    private static int colors(byte[] rgba) {
        BitSet seen = new BitSet(1 << 24);
        for (int i = 0; i < rgba.length; i += 4)
            seen.set((rgba[i] & 255) << 16 | (rgba[i + 1] & 255) << 8 | rgba[i + 2] & 255);
        return seen.cardinality();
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
