package dev.null3d.nativehost.live;

import android.app.Activity;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.WindowManager;

import dev.null3d.nativehost.NativeHost;
import dev.null3d.nativehost.Null3dSceneView;

import org.json.JSONObject;

/**
 * Plays the staged sketch with its sounds until the person leaves the screen, for the sound check on
 * a phone and for a person's listen. The sketch logs what the audio output took. The boolean extra
 * "silent" tells the sketch to play only the non-positional rain loop at level zero, with no sound
 * from a place, which the check must refuse. The text extra "plan" tells a sketch that has several
 * tests which one this start runs.
 */
public final class SoundActivity extends Activity implements SurfaceHolder.Callback {
    private static final String TAG = "Null3DSound";

    private Null3dSceneView scene;
    private NativeHost host;
    /** The thread that opens the host. */
    private Thread starting;
    private Surface surface;
    private int width;
    private int height;
    private boolean resumed;
    private boolean started;
    private boolean shown;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        scene = new Null3dSceneView(this);
        scene.surfaceView().getHolder().addCallback(this);
        setContentView(scene);
        Log.i(TAG, "NULL3D_SOUND_DEVICE " + Build.MODEL + ", API " + Build.VERSION.SDK_INT);
        final boolean silent = getIntent().getBooleanExtra("silent", false);
        final String plan = getIntent().getStringExtra("plan");
        starting = new Thread(() -> createHost(silent, plan), "null3d-sound-start");
        starting.start();
    }

    private void createHost(boolean silent, String plan) {
        NativeHost created = null;
        try {
            created = new NativeHost(this);
            final String error =
                    created.runScript(
                            "globalThis.__null3dSoundSilent = "
                                    + silent
                                    + "; globalThis.__null3dTestPlan = "
                                    + JSONObject.quote(plan)
                                    + ";",
                            "sound-setup.js");
            if (error != null) throw new IllegalStateException(error);
            final NativeHost ready = created;
            runOnUiThread(() -> bind(ready));
        } catch (RuntimeException failure) {
            if (created != null) created.close();
            if (!isDestroyed()) fail(Log.getStackTraceString(failure));
        }
    }

    private void bind(NativeHost created) {
        if (isDestroyed()) {
            close(created);
            return;
        }
        host = created;
        scene.bindHost(created);
        show();
    }

    /** Draws and plays once the host, the screen and its surface are all there. */
    private void show() {
        if (host == null || surface == null || !resumed) return;
        if (!shown && started) host.resume();
        if ((!shown && !host.attachSurface(surface))
                || !host.configureSurface(width, height, false)) {
            fail("the host did not take the surface");
            return;
        }
        if (shown) return;
        shown = true;
        if (started) {
            scene.onActivityResumed();
            return;
        }
        started = true;
        scene.start(new Null3dSceneView.StartOptions(), new Null3dSceneView.StartCallback() {
            @Override
            public void onReady() {
                Log.i(TAG, "NULL3D_SOUND_READY");
            }

            @Override
            public void onError(String message) {
                fail(message);
            }
        });
    }

    /** Stops the frames, and with them the sound. */
    private void hide() {
        if (!shown) return;
        shown = false;
        scene.onActivityPaused();
        host.pause();
    }

    private static void fail(String message) {
        Log.e(TAG, "NULL3D_SOUND_FAIL: " + message);
    }

    private static void close(NativeHost closing) {
        new Thread(closing::close, "null3d-sound-close").start();
    }

    /** Ends the sketch once. A screen that finishes calls this from its last pause, as a game does. */
    private void closeScene() {
        final NativeHost closing = host;
        host = null;
        if (closing != null) scene.closeHost(closing, () -> Log.i(TAG, "NULL3D_SOUND_CLOSED"));
        // A start that still waits for the last game ends here.
        else starting.interrupt();
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        show();
    }

    @Override
    protected void onPause() {
        resumed = false;
        hide();
        super.onPause();
        if (isFinishing()) closeScene();
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {}

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int newWidth, int newHeight) {
        surface = holder.getSurface();
        width = newWidth;
        height = newHeight;
        show();
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        surface = null;
        hide();
        if (host != null) host.releaseSurface();
    }

    @Override
    protected void onDestroy() {
        closeScene();
        super.onDestroy();
    }
}
