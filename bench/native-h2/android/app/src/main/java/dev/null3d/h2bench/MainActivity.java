package dev.null3d.h2bench;

import android.app.Activity;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import android.view.WindowManager;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {

    private static final String LOG_TAG = "H2RESULT";
    private static final String LOG_PREFIX = "H2RESULT:";
    private static final int LOG_CHUNK = 3000;

    static {
        System.loadLibrary("h2jsc");
    }

    private static native long nativeCreateContext(boolean useJit, boolean scene);

    private static native String nativeEvaluate(long handle, String source, String sourceName);

    private static native void nativeDispose(long handle);

    private static native long nativeNativeCallCount();

    private static native long nativePackedMismatchCount();

    private static native long nativePackedHeaderMismatchCount();

    private static native void nativeResetNativeCalls();

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private TextView output;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        ScrollView scroll = new ScrollView(this);
        output = new TextView(this);
        output.setTextSize(11);
        output.setPadding(32, 32, 32, 32);
        output.setTextIsSelectable(true);
        scroll.addView(output);
        setContentView(scroll);

        output.setText("H2 replay benchmark is starting.\n");

        final boolean useJit = getIntent().getBooleanExtra("jit", false);
        final boolean scene = getIntent().getBooleanExtra("scene", false);
        final String options = getIntent().getStringExtra("options");

        worker.execute(() -> runBenchmark(useJit, scene, options));
    }

    @Override
    protected void onDestroy() {
        worker.shutdownNow();
        super.onDestroy();
    }

    private void runBenchmark(boolean useJit, boolean scene, String options) {
        logLine("H2META:" + metadata(useJit, scene));

        long handle = 0;
        try {
            final String runtime = useJit ? "android-jsc-jit" : "android-jsc-nojit";

            nativeResetNativeCalls();
            handle = nativeCreateContext(useJit, scene);
            if (handle == 0) {
                throw new IllegalStateException("JavaScriptCore context creation failed");
            }

            if (scene) {
                runScene(handle, options, runtime);
                return;
            }

            final String benchmark = readAsset("replay-bench.js");
            final String driver = readAsset("driver.js");
            final String probe = readAsset("jit-probe.js");

            nativeEvaluate(handle, benchmark, "replay-bench.js");
            final String resultText =
                runDriver(handle, injectOptions(options, runtime) + "\n" + driver);
            final long nativeCallTotal = nativeNativeCallCount();

            final JSONObject combined = new JSONObject(resultText);
            final JSONObject js = combined.optJSONObject("js");
            final JSONObject nativeHook = combined.optJSONObject("nativeHook");
            if (js == null || nativeHook == null) {
                throw new IllegalStateException("The benchmark did not return both modes");
            }
            annotateMode(nativeHook, js);
            nativeHook.put("nativeCallTotal", nativeCallTotal);
            annotateMode(combined.optJSONObject("nativeObjects"), js);
            annotateMode(combined.optJSONObject("nativePacked"), js);
            combined.put("packedFieldMismatches", nativePackedMismatchCount());
            combined.put("packedHeaderMismatches", nativePackedHeaderMismatchCount());

            final String result = combined.toString();
            logLine(LOG_PREFIX + result);
            saveFile("h2-result.json", result);

            final String probeResult = nativeEvaluate(handle, probe, "jit-probe.js");
            logLine("H2PROBE:" + probeResult);
            saveFile("h2-probe.json", probeResult);
            show(result + "\n\nJIT probe: " + probeResult);
        } catch (Throwable error) {
            final String message = Log.getStackTraceString(error);
            logLine("H2ERROR:" + message);
            show("ERROR\n\n" + message);
        } finally {
            if (handle != 0) {
                nativeDispose(handle);
            }
        }
    }

    private void runScene(long handle, String options, String runtime) throws IOException, JSONException {
        final String bundle = readAsset("scene-bench.js");
        nativeEvaluate(handle, bundle, "scene-bench.js");

        final JSONObject settings = sceneOptions(options, runtime);
        final String resultText = nativeEvaluate(handle,
            "globalThis.Null3DSceneBench.run(" + settings + ")", "scene-run.js");
        final JSONObject result = new JSONObject(resultText);

        final String text = result.toString();
        logLine("H2SCENE:" + text);
        saveFile("h2-scene-result.json", text);
        show("Scene benchmark complete.\n" + result.optString("label") + "\n" + runtime);
    }

    /** Fills the scene benchmark defaults and keeps the options extra as an override. */
    private JSONObject sceneOptions(String options, String runtime) throws JSONException {
        JSONObject parsed = options == null || options.trim().isEmpty()
            ? new JSONObject()
            : new JSONObject(options);
        if (!parsed.has("frames")) {
            parsed.put("frames", 180);
        }
        if (!parsed.has("warmup")) {
            parsed.put("warmup", 45);
        }
        if (!parsed.has("repeats")) {
            parsed.put("repeats", 3);
        }
        if (!parsed.has("n")) {
            parsed.put("n", 1000);
        }
        if (!parsed.has("m")) {
            parsed.put("m", 4096);
        }
        parsed.put("runtime", runtime);
        return parsed;
    }

    private String injectOptions(String options, String runtime) {
        try {
            JSONObject parsed = options == null || options.trim().isEmpty()
                ? new JSONObject()
                : new JSONObject(options);
            parsed.remove("native");
            parsed.put("runtime", runtime);
            return "globalThis.__h2Options = " + parsed + ";";
        } catch (JSONException error) {
            throw new IllegalArgumentException("The options extra is not a JSON object", error);
        }
    }

    private static double round(double value) {
        return Math.round(value * 1000.0) / 1000.0;
    }

    /** Adds the paired JavaScript baseline and the per-call cost to one native mode. */
    private static void annotateMode(JSONObject mode, JSONObject js) {
        if (mode == null) {
            return;
        }
        try {
            final double baseline = js.optDouble("medianMs");
            final double delta = mode.optDouble("medianMs") - baseline;
            mode.put("jsMedianMs", round(baseline));
            mode.put("deltaMedianMs", round(delta));
            final double callsPerFrame = mode.optDouble("nativeCallsPerFrame", 0);
            if (callsPerFrame > 0) {
                mode.put("nativeNanosPerCall",
                    round(delta * 1_000_000.0 / callsPerFrame));
            }
        } catch (JSONException error) {
            // A mode that cannot carry its extra fields keeps the result it returned.
        }
    }

    private String runDriver(long handle, String source) throws JSONException {
        final String dispatch = nativeEvaluate(handle, source, "driver.js");
        if (!"__H2_PENDING__".equals(dispatch)) {
            return dispatch;
        }

        final long deadline = SystemClock.uptimeMillis() + 180_000;
        final int pumpLimit = 5000;
        int pumps = 0;
        while (pumps < pumpLimit && SystemClock.uptimeMillis() < deadline) {
            final JSONObject state =
                new JSONObject(nativeEvaluate(handle, "globalThis.__h2Pump()", "pump.js"));
            pumps++;
            if (state.optBoolean("done", false)) {
                if (state.has("error")) {
                    throw new IllegalStateException("Benchmark failed: " + state.optString("error"));
                }
                final String value = state.optString("value", null);
                if (value == null) {
                    throw new IllegalStateException("Benchmark finished without a result");
                }
                logLine("H2PUMPS:" + pumps);
                return value;
            }
        }
        throw new IllegalStateException("Benchmark did not settle after " + pumps + " pumps");
    }

    private JSONObject metadata(boolean useJit, boolean scene) {
        try {
            JSONObject meta = new JSONObject();
            meta.put("engine", "JavaScriptCore r294992 (org.webkit:android-jsc-intl)");
            meta.put("jit", useJit);
            if (scene) {
                meta.put("scene", true);
            }
            meta.put("manufacturer", Build.MANUFACTURER);
            meta.put("model", Build.MODEL);
            meta.put("device", Build.DEVICE);
            meta.put("androidRelease", Build.VERSION.RELEASE);
            meta.put("sdk", Build.VERSION.SDK_INT);
            meta.put("abi", Build.SUPPORTED_ABIS.length > 0 ? Build.SUPPORTED_ABIS[0] : "unknown");
            meta.put("heapMaxBytes", Runtime.getRuntime().maxMemory());
            return meta;
        } catch (JSONException error) {
            return new JSONObject();
        }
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

    private void saveFile(String name, String contents) {
        File directory = getExternalFilesDir(null);
        if (directory == null) {
            directory = getFilesDir();
        }
        File file = new File(directory, name);
        try (FileOutputStream stream = new FileOutputStream(file)) {
            stream.write(contents.getBytes(StandardCharsets.UTF_8));
            logLine("H2FILE:" + file.getAbsolutePath());
        } catch (IOException error) {
            logLine("H2ERROR: could not write " + file.getAbsolutePath() + ": " + error);
        }
    }

    private void logLine(String line) {
        if (line == null) {
            return;
        }
        for (int start = 0; start < line.length(); start += LOG_CHUNK) {
            Log.i(LOG_TAG, line.substring(start, Math.min(line.length(), start + LOG_CHUNK)));
        }
    }

    private void show(String text) {
        runOnUiThread(() -> output.setText(text));
    }
}
