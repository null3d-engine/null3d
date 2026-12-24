package dev.null3d.nativehost;

import android.content.Context;
import java.io.File;

/**
 * The folders in which a game's stores keep their values and scratch files. Values live in the app's
 * files folder, which Android backs up under the app's backup rules; part files live in the no-backup
 * folder on the same disk, so a rename into place is atomic and no part file enters a backup.
 */
public final class SavedGames {
    private static final String FOLDER = "null3d-store";

    private SavedGames() {}

    /** The values and scratch folders of one app context. */
    public static final class Folders {
        public final String values;
        public final String scratch;

        Folders(String values, String scratch) {
            this.values = values;
            this.scratch = scratch;
        }
    }

    /** Names the two private folders for the native writer. */
    public static Folders folders(Context context) {
        Context app = context.getApplicationContext();
        Context owner = app != null ? app : context;
        return new Folders(
                new File(owner.getFilesDir(), FOLDER).getPath(),
                new File(owner.getNoBackupFilesDir(), FOLDER).getPath());
    }
}
