package dev.null3d.nativehost;

/** Turns the display and memory figures of Android into those that Chrome gives a page on it. */
public final class ScreenFacts {
    private static final long BYTES_PER_MIB = 1024 * 1024;
    private static final double MIB_PER_GB = 1024;
    private static final double LEAST_MEMORY_GB = 1;
    private static final double MOST_MEMORY_GB = 8;

    private ScreenFacts() {}

    /**
     * The length of a display edge in CSS pixels, from its hardware pixels and the display's
     * density. It rounds up, as Chrome does for `screen.width`.
     */
    public static int cssPixels(int hardwarePixels, float density) {
        if (hardwarePixels <= 0) return 0;
        if (!(density > 0f) || !Float.isFinite(density)) return hardwarePixels;
        return (int) Math.ceil(hardwarePixels / density);
    }

    /**
     * The memory in GB that Chrome gives as `navigator.deviceMemory` on Android: the nearest power
     * of two, the lower one when both are as near, from 1 to 8. It is 0 when the total is unknown.
     */
    public static double deviceMemoryGb(long totalBytes) {
        final long mib = totalBytes / BYTES_PER_MIB;
        if (mib <= 0) return 0;
        final long lower = Long.highestOneBit(mib);
        final long upper = lower * 2;
        final long nearest = mib - lower <= upper - mib ? lower : upper;
        return Math.max(LEAST_MEMORY_GB, Math.min(MOST_MEMORY_GB, nearest / MIB_PER_GB));
    }
}
