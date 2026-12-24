package dev.null3d.nativehost.live;

import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.widget.FrameLayout;
import android.widget.TextView;

import dev.null3d.nativehost.NativeHost;

/**
 * Exercises the native network and range service against a local probe server forwarded to the
 * device. The activity loads the native page bootstrap so the probe runs through the same fetch
 * path as a sketch, then logs the probe result and finishes.
 */
public final class NetworkProbeActivity extends Activity {
    private static final String TAG = "Null3DNetworkProbe";
    private static final long PROBE_TIMEOUT_MS = 120_000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile NativeHost host;
    private volatile boolean finished;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        final TextView label = new TextView(this);
        label.setText("native network probe");
        setContentView(label, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT));
        final int primaryPort = getIntent().getIntExtra("primary_port", 0);
        final int secondaryPort = getIntent().getIntExtra("secondary_port", 0);
        final int tlsPort = getIntent().getIntExtra("tls_port", 0);
        final int keepalivePort = getIntent().getIntExtra("keepalive_port", 0);
        final String probeHost = getIntent().getStringExtra("probe_host");
        final String probeHostName = probeHost == null || probeHost.isEmpty() ? "127.0.0.1" : probeHost;
        final boolean skipHostRedirect = getIntent().getBooleanExtra("skip_host_redirect", false);
        if (primaryPort <= 0 || secondaryPort <= 0 || tlsPort <= 0 || keepalivePort <= 0) {
            fail("the probe needs primary_port, secondary_port, tls_port and keepalive_port");
            return;
        }
        new Thread(
                        () -> runProbe(
                                primaryPort,
                                secondaryPort,
                                tlsPort,
                                keepalivePort,
                                probeHostName,
                                skipHostRedirect),
                        "network-probe")
                .start();
    }

    private void runProbe(
            int primaryPort,
            int secondaryPort,
            int tlsPort,
            int keepalivePort,
            String probeHostName,
            boolean skipHostRedirect) {
        try {
            final NativeHost created = new NativeHost(NetworkProbeActivity.this);
            host = created;
            final String setup =
                    "globalThis.__networkProbeConfig = { primary: 'http://"
                            + probeHostName
                            + ":"
                            + primaryPort
                            + "', secondary: 'http://"
                            + probeHostName
                            + ":"
                            + secondaryPort
                            + "', tls: 'https://"
                            + probeHostName
                            + ":"
                            + tlsPort
                            + "', keepalive: 'http://"
                            + probeHostName
                            + ":"
                            + keepalivePort
                            + "', skipHostRedirect: "
                            + Boolean.toString(skipHostRedirect)
                            + " };";
            String error = created.runScript(setup, "network-probe-config.js");
            check(error == null, "config script failed: " + error);
            error = created.runAssetScript("sketch.js");
            check(error == null, "sketch.js failed to load the native page scope: " + error);
            error =
                    created.runScript(
                            "if (typeof fetch !== 'function' || typeof Response !== 'function'\n"
                                    + "  || typeof AbortController !== 'function'\n"
                                    + "  || !__null3dHost.network\n"
                                    + "  || typeof __null3dHost.network.networkFetch !== 'function')\n"
                                    + "  throw new Error('the native page fetch globals are missing');",
                            "network-probe-scope.js");
            check(error == null, "page scope check failed: " + error);
            error = created.runAssetScript("network-probe.js");
            check(error == null, "network-probe.js failed: " + error);

            final long deadline = System.currentTimeMillis() + PROBE_TIMEOUT_MS;
            String last = "PENDING";
            while (System.currentTimeMillis() < deadline) {
                last =
                        created.runScript(
                                "if (!globalThis.__networkProbe || !globalThis.__networkProbe.done)\n"
                                        + "  throw new Error('PENDING');\n"
                                        + "if (!globalThis.__networkProbe.ok)\n"
                                        + "  throw new Error(JSON.stringify(globalThis.__networkProbe.failures));",
                                "network-probe-wait.js");
                if (last == null) break;
                if (!last.contains("PENDING")) {
                    throw new IllegalStateException("network probe failed: " + last);
                }
                Thread.sleep(50);
            }
            check(last == null, "network probe timed out: " + last);
            host = null;
            created.close();
            finished = true;
            main.post(this::finish);
        } catch (Throwable failure) {
            fail(Log.getStackTraceString(failure));
        }
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new IllegalStateException(message);
    }

    private void fail(String message) {
        if (finished) return;
        finished = true;
        Log.e(TAG, "NULL3D_NETWORK_PROBE_FAIL: " + message);
        final NativeHost closing = host;
        host = null;
        if (closing != null) new Thread(closing::close, "network-probe-close").start();
        main.post(this::finish);
    }

    @Override
    protected void onDestroy() {
        final NativeHost closing = host;
        host = null;
        if (closing != null) new Thread(closing::close, "network-probe-close").start();
        super.onDestroy();
    }
}
