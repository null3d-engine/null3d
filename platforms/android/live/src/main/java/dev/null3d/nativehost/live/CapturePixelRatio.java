package dev.null3d.nativehost.live;

/** Chooses the host pixel ratio override for the live activity. */
final class CapturePixelRatio {
    private CapturePixelRatio() {}

    /** Returns the fixed capture ratio in capture mode, or the display-density fallback otherwise. */
    static float hostOverride(boolean captureMode) {
        return captureMode ? 1f : 0f;
    }
}
