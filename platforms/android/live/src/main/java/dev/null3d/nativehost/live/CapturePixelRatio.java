package dev.null3d.nativehost.live;

/** Chooses the host pixel ratio override for the live activity. */
final class CapturePixelRatio {
    private CapturePixelRatio() {}

    /** Returns ratio 1 for a fixed 960 x 540 surface, or the display-density fallback otherwise. */
    static float hostOverride(boolean fixedSurface) {
        return fixedSurface ? 1f : 0f;
    }
}
