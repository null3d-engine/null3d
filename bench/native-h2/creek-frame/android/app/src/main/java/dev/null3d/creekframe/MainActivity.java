package dev.null3d.creekframe;

import android.app.Activity;
import android.content.res.AssetManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.PixelFormat;
import android.os.Bundle;
import android.util.Log;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.WindowManager;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;

/**
 * Replays the packed record once on the phone's GPU, shows the picture and saves it. The result
 * goes to the log as one line of JSON.
 */
public final class MainActivity extends Activity implements SurfaceHolder.Callback {
    private static final String TAG = "CREEK";

    static {
        System.loadLibrary("creekframe");
    }

    private Thread worker;

    /**
     * Replays the record in `folder` of the assets, draws its picture on the surface and gives it
     * back as RGBA bytes, or null when the replay failed. `reference` is the web's picture.
     */
    private static native byte[] replay(
            AssetManager assets, String folder, Surface surface, int width, int height,
            ByteBuffer reference, int referenceWidth, int referenceHeight, String output,
            boolean passes);

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        SurfaceView view = new SurfaceView(this);
        view.getHolder().setFormat(PixelFormat.RGBA_8888);
        view.getHolder().addCallback(this);
        setContentView(view);
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {}

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        // Android first lays the window out upright on some phones, then turns it.
        if (worker != null || width < height) return;
        worker = new Thread(() -> run(holder.getSurface(), width, height), "replay");
        worker.start();
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        if (worker == null) return;
        try {
            worker.join();
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
        }
    }

    private void run(Surface surface, int width, int height) {
        String output = getExternalFilesDir(null).getPath();
        String only = getIntent().getStringExtra("record");
        boolean passes = getIntent().getBooleanExtra("passes", false);
        try {
            String[] records = only != null ? new String[] {only} : getAssets().list("records");
            for (String record : records)
                runRecord("records/" + record, surface, width, height, output, passes);
            Log.i(TAG, "CREEK_DONE: " + records.length);
        } catch (IOException error) {
            Log.e(TAG, "CREEK_ERROR: " + error);
        }
    }

    private void runRecord(
            String folder, Surface surface, int width, int height, String output, boolean passes)
            throws IOException {
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inScaled = false;
        Bitmap web;
        try (InputStream file = getAssets().open(folder + "/web.png")) {
            web = BitmapFactory.decodeStream(file, null, options);
        }
        ByteBuffer reference = ByteBuffer.allocateDirect(web.getByteCount());
        web.copyPixelsToBuffer(reference);
        byte[] picture =
                replay(getAssets(), folder, surface, width, height, reference, web.getWidth(),
                        web.getHeight(), output, passes);
        if (picture == null) return;
        // The canvas is opaque, whatever its alpha channel holds.
        for (int i = 3; i < picture.length; i += 4) picture[i] = (byte) 255;
        Bitmap bitmap =
                Bitmap.createBitmap(web.getWidth(), web.getHeight(), Bitmap.Config.ARGB_8888);
        bitmap.copyPixelsFromBuffer(ByteBuffer.wrap(picture));
        File file = new File(output, new File(folder).getName() + ".png");
        try (OutputStream out = new FileOutputStream(file)) {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, out);
        }
        Log.i(TAG, "CREEK_PICTURE: " + file);
    }
}
