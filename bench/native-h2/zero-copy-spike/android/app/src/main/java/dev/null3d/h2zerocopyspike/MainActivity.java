package dev.null3d.h2zerocopyspike;

import android.app.Activity;
import android.content.res.AssetManager;
import android.os.Bundle;
import android.util.Log;
import android.widget.TextView;

import java.io.File;

public class MainActivity extends Activity {
    static {
        System.loadLibrary("zcbridge");
    }

    private static native String nativeRun(
            AssetManager assets, String outputPath, String platform, boolean useJit);

    private static final String TAG = "ZCSPIKE";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        TextView view = new TextView(this);
        view.setText("running the zero-copy bridge proof");
        setContentView(view);

        boolean useJit = getIntent().getBooleanExtra("jit", true);
        File directory = getExternalFilesDir(null);
        File result = new File(directory, "zero-copy-result.json");
        String platform = useJit ? "android-jit" : "android-no-jit";

        new Thread(() -> {
            String status = nativeRun(getAssets(), result.getAbsolutePath(), platform, useJit);
            Log.i(TAG, "ZC_ACTIVITY_DONE " + status);
            runOnUiThread(() -> view.setText(status));
        }, "zero-copy-proof").start();
    }
}
