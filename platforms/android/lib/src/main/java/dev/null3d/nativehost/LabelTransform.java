package dev.null3d.nativehost;

/**
 * Pure geometry for applying native label records on the UI thread. It converts a record's
 * scene-view CSS placement into Android pixel space, detects planes that cross behind the
 * camera, and wraps the circular frame comparison used to drop older snapshots.
 */
public final class LabelTransform {
    /** Points with a homogeneous denominator at or below this value sit behind the camera plane. */
    public static final float PLANE_EPSILON = 1e-6f;

    private LabelTransform() {}

    /** True when frame a comes after frame b in the engine's circular frame numbering. */
    public static boolean frameAfter(int a, int b) {
        return (a - b) > 0;
    }

    /** The translation that centers a view of the given pixel size at a scene CSS point. */
    public static float[] screenTranslation(
            float xCss, float yCss, float density, int widthPx, int heightPx) {
        final float safeDensity = density > 0f && Float.isFinite(density) ? density : 1f;
        return new float[] {
            xCss * safeDensity - widthPx / 2f, yCss * safeDensity - heightPx / 2f
        };
    }

    /**
     * True when the anchor or any corner of the bound view's box has a homogeneous denominator at
     * or below the plane epsilon. Width and height are the view's border-box CSS size.
     */
    public static boolean crossesBehind(
            float[] h, float widthCss, float heightCss) {
        if (h == null || h.length != 9) throw new IllegalArgumentException("a 3x3 matrix is required");
        final float halfW = widthCss / 2f;
        final float halfH = heightCss / 2f;
        if (behind(h, 0f, 0f)) return true;
        return behind(h, -halfW, -halfH)
                || behind(h, halfW, -halfH)
                || behind(h, -halfW, halfH)
                || behind(h, halfW, halfH);
    }

    private static boolean behind(float[] h, float dx, float dy) {
        return h[6] * dx + h[7] * dy + h[8] <= PLANE_EPSILON;
    }

    /**
     * Converts a record's scene-view CSS homography into the row-major pixel homography that maps
     * the bound view's local pixel point (px, py) to overlay parent pixels. Returns null for an
     * invalid matrix or density.
     */
    public static float[] pixelHomography(
            float[] h, int widthPx, int heightPx, float density) {
        if (h == null || h.length != 9) throw new IllegalArgumentException("a 3x3 matrix is required");
        if (!(density > 0f) || !Float.isFinite(density)) return null;
        for (int i = 0; i < 9; i++) if (!Float.isFinite(h[i])) return null;
        final float halfW = widthPx / 2f;
        final float halfH = heightPx / 2f;
        final float h0 = h[0];
        final float h1 = h[1];
        final float h2 = h[2];
        final float h3 = h[3];
        final float h4 = h[4];
        final float h5 = h[5];
        final float h6 = h[6];
        final float h7 = h[7];
        final float h8 = h[8];
        final float out0 = h0;
        final float out1 = h1;
        final float out2 = density * h2 - h0 * halfW - h1 * halfH;
        final float out3 = h3;
        final float out4 = h4;
        final float out5 = density * h5 - h3 * halfW - h4 * halfH;
        final float out6 = h6 / density;
        final float out7 = h7 / density;
        final float out8 = h8 - (h6 * halfW + h7 * halfH) / density;
        return new float[] {
            out0, out1, out2, out3, out4, out5, out6, out7, out8
        };
    }
    /**
     * Orders 3D labels so nearer labels get higher Z ranks. Orthographic projections give every
     * label the same depth; the newer binding stays above the older one in that case.
     */
    public static int compareDepth(float depthA, int orderA, float depthB, int orderB) {
        final int depth = Float.compare(depthA, depthB);
        return depth != 0 ? depth : Integer.compare(orderB, orderA);
    }

    /**
     * Maps one overlay-parent point through the inverse of a row-major 3x3 homography. Returns
     * false for a singular matrix or a non-finite result.
     */
    public static boolean inverseHomographyPoint(
            float[] h, float x, float y, float[] out) {
        if (h == null || h.length != 9) throw new IllegalArgumentException("a 3x3 matrix is required");
        if (out == null || out.length < 2) throw new IllegalArgumentException("two outputs are required");
        final float a = h[0], b = h[1], c = h[2];
        final float d = h[3], e = h[4], f = h[5];
        final float g = h[6], i = h[7], j = h[8];
        final float c00 = e * j - f * i;
        final float c01 = -(d * j - f * g);
        final float c02 = d * i - e * g;
        final double det =
            (double) a * c00 + (double) b * c01 + (double) c * c02;
        if (!(Math.abs(det) > 1e-12)) return false;
        final double invDet = 1.0 / det;
        final double m0 = c00 * invDet;
        final double m1 = -(b * j - c * i) * invDet;
        final double m2 = (b * f - c * e) * invDet;
        final double m3 = c01 * invDet;
        final double m4 = (a * j - c * g) * invDet;
        final double m5 = -(a * f - c * d) * invDet;
        final double m6 = c02 * invDet;
        final double m7 = -(a * i - b * g) * invDet;
        final double m8 = (a * e - b * d) * invDet;
        final double w = m6 * x + m7 * y + m8;
        if (!(Math.abs(w) > 1e-12)) return false;
        final double localX = (m0 * x + m1 * y + m2) / w;
        final double localY = (m3 * x + m4 * y + m5) / w;
        if (!Double.isFinite(localX) || !Double.isFinite(localY)) return false;
        out[0] = (float) localX;
        out[1] = (float) localY;
        return true;
    }
}
