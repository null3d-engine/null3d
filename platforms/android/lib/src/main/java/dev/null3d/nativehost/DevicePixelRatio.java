package dev.null3d.nativehost;

/** Chooses the page pixel ratio from an override and the display density. */
public final class DevicePixelRatio {
    private DevicePixelRatio() {}

    /** Returns the override when it is finite and positive, or the display density otherwise. */
    public static float resolve(float override, float displayDensity) {
        return Float.isFinite(override) && override > 0f ? override : displayDensity;
    }
}
