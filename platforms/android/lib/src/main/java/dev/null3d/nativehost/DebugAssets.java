package dev.null3d.nativehost;

import android.content.pm.ApplicationInfo;
import java.io.File;

/**
 * What a debug app may add to a development run: the folder that holds a pushed sketch, and the file
 * of a saved scene picture. A release app gets neither, so it reads its packaged assets alone.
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

    /**
     * The file that a debug app saves its scene picture to, or null for a release app, a missing
     * files folder, or a name that would leave the folder.
     */
    public static File captureFile(int applicationFlags, File filesDir, String name) {
        if (filesDir == null || name == null) return null;
        if ((applicationFlags & ApplicationInfo.FLAG_DEBUGGABLE) == 0) return null;
        final String trimmed = name.trim();
        if (trimmed.isEmpty()
                || trimmed.equals(".")
                || trimmed.equals("..")
                || trimmed.indexOf('/') >= 0
                || trimmed.indexOf('\\') >= 0
                || trimmed.indexOf('\0') >= 0) {
            return null;
        }
        return new File(filesDir, trimmed);
    }
}
