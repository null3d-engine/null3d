package dev.null3d.creekframe;

import android.app.Activity;
import android.content.res.AssetManager;
import android.graphics.Bitmap;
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
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.BitSet;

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
     * back as RGBA bytes with its width and height in `size`, or null when the replay failed.
     */
    private static native byte[] replay(
            AssetManager assets, String folder, Surface surface, int width, int height,
            String output, boolean passes, int[] size);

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
        clear(new File(output));
        clear(getFilesDir());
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
        int[] size = new int[2];
        byte[] picture =
                replay(getAssets(), folder, surface, width, height, output, passes, size);
        if (picture == null) return;
        // The canvas is opaque, whatever its alpha channel holds.
        for (int i = 3; i < picture.length; i += 4) picture[i] = (byte) 255;
        Bitmap bitmap = Bitmap.createBitmap(size[0], size[1], Bitmap.Config.ARGB_8888);
        bitmap.copyPixelsFromBuffer(ByteBuffer.wrap(picture));
        String name = new File(folder).getName();
        File file = new File(output, name + ".png");
        // Some phones let no tool read the shared folder, so a copy stays in the app's own one.
        File copy = new File(getFilesDir(), name + ".png");
        for (File each : new File[] {file, copy}) {
            try (OutputStream out = new FileOutputStream(each)) {
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, out);
            }
        }
        Log.i(TAG, "CREEK_PICTURE: {\"record\":\"" + name + "\",\"path\":\"" + file
                + "\",\"sha256\":\"" + sha256(picture) + "\",\"colors\":" + colors(picture) + "}");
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

    /** Removes what an earlier run left, so that no old picture can pass for a new one. */
    private static void clear(File folder) {
        File[] files = folder.listFiles();
        if (files == null) return;
        for (File file : files)
            if (!file.delete()) Log.w(TAG, "cannot delete " + file);
    }
}
