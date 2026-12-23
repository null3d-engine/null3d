package dev.null3d.nativehost;

import android.content.pm.ApplicationInfo;
import java.io.File;

/**
 * Where a debug app reads a sketch that a development run pushed into the app's files folder. A
 * release app reads its packaged assets alone, so it gets no directory even when one is present.
 */
public final class DebugAssets {
    private DebugAssets() {}

    /**
     * The pushed-sketch directory for an app with the given application flags, or null when the app
     * is not debuggable or has no files folder.
     */
    public static String directory(int applicationFlags, File filesDir) {
        if (filesDir == null) return null;
        if ((applicationFlags & ApplicationInfo.FLAG_DEBUGGABLE) == 0) return null;
        return new File(filesDir, "null3d").getAbsolutePath();
    }
}
