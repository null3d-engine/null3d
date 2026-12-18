package dev.null3d.nativehost.live;

import android.content.Context;
import android.graphics.Bitmap;
import android.os.Handler;
import android.util.Log;
import android.view.PixelCopy;
import android.view.SurfaceView;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** Copies a live SurfaceView picture into an opaque RGB PNG and its facts. */
final class LiveCapture {
    private static final String TAG = "Null3DLiveCapture";
    private static final int PIXEL_COPY_TIMEOUT_SECONDS = 30;

    private LiveCapture() {}

    /** One captured picture's facts, as the JSON marker holds them. */
    static final class Result {
        final int width;
        final int height;
        final String path;
        final String method;
        final String sha256;
        final String pngSha256;
        final int colors;

        Result(
                int width,
                int height,
                String path,
                String method,
                String sha256,
                String pngSha256,
                int colors) {
            this.width = width;
            this.height = height;
            this.path = path;
            this.method = method;
            this.sha256 = sha256;
            this.pngSha256 = pngSha256;
            this.colors = colors;
        }

        /** The marker payload as one JSON object. */
        String toJson() {
            return "{"
                    + "\"width\":"
                    + width
                    + ",\"height\":"
                    + height
                    + ",\"path\":\""
                    + path
                    + "\",\"method\":\""
                    + method
                    + "\",\"sha256\":\""
                    + sha256
                    + "\",\"pngSha256\":\""
                    + pngSha256
                    + "\",\"colors\":"
                    + colors
                    + "}";
        }
    }

    /**
     * Copies the view's latest queued canvas buffer into a bitmap of the named size, makes alpha
     * opaque, hashes those RGBA bytes, and writes the same buffer as an RGB PNG to the app's
     * external and internal files folders.
     */
    static Result capture(
            Context context,
            SurfaceView target,
            Handler handler,
            int width,
            int height,
            String fileName)
            throws IOException, InterruptedException {
        if (target == null || !target.getHolder().getSurface().isValid()) {
            throw new IllegalStateException("the capture SurfaceView has no valid surface");
        }
        Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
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
            if (!done.await(PIXEL_COPY_TIMEOUT_SECONDS, TimeUnit.SECONDS)) {
                throw new IllegalStateException(
                        "PixelCopy did not finish within " + PIXEL_COPY_TIMEOUT_SECONDS + " s");
            }
            if (result[0] != PixelCopy.SUCCESS) {
                throw new IllegalStateException("PixelCopy failed with code " + result[0]);
            }
            byte[] rgba = new byte[width * height * 4];
            bitmap.copyPixelsToBuffer(ByteBuffer.wrap(rgba));
            CapturePicture.forceOpaque(rgba);
            String blankReason = CapturePicture.blankReason(rgba);
            if (blankReason != null) {
                throw new IllegalStateException(
                        "the captured live picture is blank: " + blankReason);
            }
            byte[] png = CapturePicture.encodePng(rgba, width, height);
            File externalDir = context.getExternalFilesDir(null);
            if (externalDir == null) throw new IOException("no external files folder for capture");
            File external = new File(externalDir, fileName);
            File internal = new File(context.getFilesDir(), fileName);
            for (File file : new File[] {external, internal}) {
                try (OutputStream out = new FileOutputStream(file)) {
                    out.write(png);
                }
            }
            return new Result(
                    width,
                    height,
                    external.getPath(),
                    "PixelCopy SurfaceView",
                    CapturePicture.sha256(rgba),
                    CapturePicture.sha256(png),
                    CapturePicture.colors(rgba));
        } finally {
            bitmap.recycle();
        }
    }

    /** Deletes earlier capture files from the app's external and internal folders. */
    static void clearFiles(Context context, String fileName) {
        for (File folder : new File[] {context.getExternalFilesDir(null), context.getFilesDir()}) {
            if (folder == null) continue;
            File file = new File(folder, fileName);
            if (file.exists() && !file.delete()) Log.w(TAG, "cannot delete " + file);
        }
    }
}
