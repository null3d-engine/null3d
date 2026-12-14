package dev.null3d.jscprobe;

import android.app.Activity;
import android.os.Bundle;
import android.util.Log;
import android.widget.TextView;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/** Runs the engine probe once and writes its JSON result to the app's external files folder. */
public final class MainActivity extends Activity {

    private static final String TAG = "JSCPROBE";

    private static native String nativeRun(String source, boolean useJit);

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        TextView view = new TextView(this);
        view.setText("probing the JavaScript engine");
        setContentView(view);

        boolean useJit = getIntent().getBooleanExtra("jit", true);
        new Thread(() -> {
            try {
                System.loadLibrary("jscprobe");
                String result = nativeRun(readAsset("probe.js"), useJit);
                File file = new File(getExternalFilesDir(null), "probe-result.json");
                try (FileOutputStream stream = new FileOutputStream(file)) {
                    stream.write(result.getBytes(StandardCharsets.UTF_8));
                }
                Log.i(TAG, "PROBE_DONE");
            } catch (Throwable error) {
                Log.e(TAG, "PROBE_ERROR " + Log.getStackTraceString(error));
            }
            runOnUiThread(() -> view.setText("done"));
        }, "jsc-probe").start();
    }

    private String readAsset(String name) throws IOException {
        try (InputStream input = getAssets().open(name)) {
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            byte[] chunk = new byte[8192];
            int read;
            while ((read = input.read(chunk)) != -1) {
                buffer.write(chunk, 0, read);
            }
            return buffer.toString(StandardCharsets.UTF_8.name());
        }
    }
}
