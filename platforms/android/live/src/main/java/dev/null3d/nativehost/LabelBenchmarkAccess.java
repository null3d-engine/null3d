package dev.null3d.nativehost;

/** Direct access for the live app's label benchmark, with no per-frame reflection. */
public final class LabelBenchmarkAccess {
    private LabelBenchmarkAccess() {}

    /** Parses and applies one already decoded label snapshot on the UI thread. */
    public static void applyParsedLabelSnapshot(
            Null3dSceneView view, LabelSnapshot.Reader reader) {
        view.applyParsedLabelSnapshot(reader);
    }

    /** Returns the presented frame number of the last applied label snapshot. */
    public static int lastAppliedFrame(Null3dSceneView view) {
        return view.lastAppliedFrame;
    }
}
