package dev.null3d.h2dawnspike;

import android.app.Activity;
import android.graphics.PixelFormat;
import android.os.Bundle;
import android.util.Log;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.WindowManager;
import android.widget.FrameLayout;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

public final class MainActivity extends Activity implements SurfaceHolder.Callback {

    private static final String TAG = "H2DAWN";

    static {
        System.loadLibrary("h2dawn");
    }

    private static native void nativeStart(Surface surface, int width, int height,
                                           String script, String tracePath, String shadersPath,
                                           String evidenceDirectory, boolean optimize,
                                           boolean analysis, boolean bundles);

    private static native void nativeStop();

    private SurfaceView surfaceView;
    private boolean started;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        surfaceView = new SurfaceView(this);
        surfaceView.getHolder().setFormat(PixelFormat.RGBA_8888);
        surfaceView.getHolder().addCallback(this);

        FrameLayout root = new FrameLayout(this);
        root.addView(surfaceView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {
        Log.i(TAG, "H2DAWN_SURFACE: created");
    }

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        Log.i(TAG, "H2DAWN_SURFACE: changed width=" + width + " height=" + height
                + " format=" + format);
        if (started) {
            return;
        }
        File evidence = getExternalFilesDir(null);
        if (evidence == null) {
            evidence = getFilesDir();
        }
        if (!evidence.exists() && !evidence.mkdirs()) {
            Log.e(TAG, "H2DAWN_ERROR: could not create the evidence directory");
        }
        try {
            String script = readAsset("triangle.js");
            String tracePath = copyAsset("h2-steady-frame.trace");
            String shadersPath = copyAsset("h2-shaders.json");
            boolean optimize = getIntent().getBooleanExtra("optimize", false);
            boolean analysis = getIntent().getBooleanExtra("analysis", false);
            boolean bundles = getIntent().getBooleanExtra("bundles", false);
            nativeStart(holder.getSurface(), width, height, script, tracePath, shadersPath,
                    evidence.getAbsolutePath(), optimize, analysis, bundles);
            started = true;
        } catch (IOException error) {
            Log.e(TAG, "H2DAWN_ERROR: could not read the app assets: " + error.getMessage());
        }
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        Log.i(TAG, "H2DAWN_SURFACE: destroyed");
        if (started) {
            nativeStop();
            started = false;
        }
    }

    @Override
    protected void onDestroy() {
        if (started) {
            nativeStop();
            started = false;
        }
        super.onDestroy();
    }

    private String readAsset(String name) throws IOException {
        try (InputStream input = getAssets().open(name);
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = input.read(buffer)) != -1) {
                output.write(buffer, 0, read);
            }
            return output.toString(StandardCharsets.UTF_8.name());
        }
    }

    private String copyAsset(String name) throws IOException {
        File target = new File(getFilesDir(), name);
        try (InputStream input = getAssets().open(name);
             FileOutputStream output = new FileOutputStream(target)) {
            byte[] buffer = new byte[65536];
            int read;
            while ((read = input.read(buffer)) != -1) {
                output.write(buffer, 0, read);
            }
        }
        return target.getAbsolutePath();
    }
}
