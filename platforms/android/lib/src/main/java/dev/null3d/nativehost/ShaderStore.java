package dev.null3d.nativehost;

import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.Context;
import android.os.Build;

import java.io.File;
import java.util.List;

/**
 * Keeps the shaders that the phone's graphics driver compiled, so that the next start of the app
 * does not compile them again. It is on by default, in the app's cache folder.
 *
 * <p>The host stops using the kept shaders by itself when the driver fails on them. A game that meets
 * a driver with another fault can switch the store off, before it makes its first scene view.
 */
public enum ShaderStore {
    ON,
    /** Deletes the kept shaders once, at the start of this process, and then keeps new ones. */
    EMPTY,
    /** Deletes the kept shaders and keeps none. */
    OFF;

    private static final int RECORD_FIELDS = 4;
    private static volatile ShaderStore chosen = ON;

    /** Sets the store for the whole process. A call after the first scene view changes nothing. */
    public static void use(ShaderStore store) {
        if (store == null) throw new IllegalArgumentException("a shader store setting is required");
        chosen = store;
    }

    static int mode() {
        return chosen.ordinal();
    }

    static String folder(Context application) {
        return new File(application.getCacheDir(), "null3d-shaders").getPath();
    }

    /**
     * How the last processes of this app ended: for each one its number, its end in milliseconds
     * since 1970, the reason and the status. Null where the system keeps no such records.
     */
    static long[] processRecords(Context application) {
        if (chosen == OFF || Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null;
        final ActivityManager activities = application.getSystemService(ActivityManager.class);
        if (activities == null) return null;
        final List<ApplicationExitInfo> ends = activities.getHistoricalProcessExitReasons(null, 0, 0);
        final long[] records = new long[ends.size() * RECORD_FIELDS];
        int at = 0;
        for (ApplicationExitInfo end : ends) {
            records[at++] = end.getPid();
            records[at++] = end.getTimestamp();
            records[at++] = end.getReason();
            records[at++] = end.getStatus();
        }
        return records;
    }
}
