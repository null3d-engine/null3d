package dev.null3d.nativehost;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import android.content.pm.ApplicationInfo;
import java.io.File;
import org.junit.Test;

public final class DebugAssetsTest {
    private static final File FILES = new File("/data/data/dev.null3d.app/files");

    /** A release app reads its packaged assets alone, even when a pushed folder is there. */
    @Test
    public void aNonDebuggableAppGetsNoDirectory() {
        assertNull(DebugAssets.directory(0, FILES));
        assertNull(DebugAssets.directory(ApplicationInfo.FLAG_SYSTEM, FILES));
    }

    /** A debug app reads a pushed sketch from its own files folder before the packaged assets. */
    @Test
    public void aDebuggableAppGetsItsFilesFolder() {
        assertEquals(
                "/data/data/dev.null3d.app/files/null3d",
                DebugAssets.directory(ApplicationInfo.FLAG_DEBUGGABLE, FILES));
        assertEquals(
                "/data/data/dev.null3d.app/files/null3d",
                DebugAssets.directory(
                        ApplicationInfo.FLAG_DEBUGGABLE | ApplicationInfo.FLAG_ALLOW_BACKUP, FILES));
    }

    @Test
    public void aMissingFilesFolderGivesNoDirectory() {
        assertNull(DebugAssets.directory(ApplicationInfo.FLAG_DEBUGGABLE, null));
    }
}
