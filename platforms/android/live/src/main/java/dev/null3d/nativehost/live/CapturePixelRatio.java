package dev.null3d.nativehost.live;

/** Chooses the host pixel ratio override for the live activity. */
final class CapturePixelRatio {
    private CapturePixelRatio() {}

    /**
     * Returns ratio 1 for a surface whose size in pixels is fixed, or the display-density fallback
     * otherwise. A preset caps the pixel ratio, so on a dense display a fixed surface would draw
     * fewer pixels than it has.
     */
    static float hostOverride(boolean fixedSurface) {
        return fixedSurface ? 1f : 0f;
    }
}
