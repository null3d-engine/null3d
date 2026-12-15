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
        final float[] out = new float[2];
        screenTranslation(xCss, yCss, density, widthPx, heightPx, out);
        return out;
    }

    /** Writes the screen translation into a caller-owned two-element array. */
    public static void screenTranslation(
            float xCss,
            float yCss,
            float density,
            int widthPx,
            int heightPx,
            float[] out) {
        if (out == null || out.length < 2) {
            throw new IllegalArgumentException("two outputs are required");
        }
        final float safeDensity = density > 0f && Float.isFinite(density) ? density : 1f;
        out[0] = xCss * safeDensity - widthPx / 2f;
        out[1] = yCss * safeDensity - heightPx / 2f;
    }

    /**
     * True when the anchor or any corner of the bound view's box has a homogeneous denominator at
     * or below the plane epsilon. Width and height are the view's border-box CSS size.
     */
    public static boolean crossesBehind(
            float[] h, float widthCss, float heightCss) {
        if (h == null || h.length != 9) throw new IllegalArgumentException("a 3x3 matrix is required");
        return crossesBehind(h, 0, widthCss, heightCss);
    }

    /** Like {@link #crossesBehind(float[], float, float)} for one matrix inside a flat array. */
    public static boolean crossesBehind(
            float[] h, int offset, float widthCss, float heightCss) {
        if (h == null || offset < 0 || offset + 9 > h.length) {
            throw new IllegalArgumentException("a 3x3 matrix is required");
        }
        final float halfW = widthCss / 2f;
        final float halfH = heightCss / 2f;
        if (behind(h, offset, 0f, 0f)) return true;
        return behind(h, offset, -halfW, -halfH)
                || behind(h, offset, halfW, -halfH)
                || behind(h, offset, -halfW, halfH)
                || behind(h, offset, halfW, halfH);
    }

    private static boolean behind(float[] h, int offset, float dx, float dy) {
        return h[offset + 6] * dx + h[offset + 7] * dy + h[offset + 8] <= PLANE_EPSILON;
    }

    /**
     * Converts a record's scene-view CSS homography into the row-major pixel homography that maps
     * the bound view's local pixel point (px, py) to overlay parent pixels. Returns null for an
     * invalid matrix or density.
     */
    public static float[] pixelHomography(
            float[] h, int widthPx, int heightPx, float density) {
        if (h == null || h.length != 9) throw new IllegalArgumentException("a 3x3 matrix is required");
        final float[] out = new float[9];
        if (!pixelHomography(h, 0, widthPx, heightPx, density, out)) return null;
        return out;
    }

    /**
     * Writes the pixel homography for one matrix inside a flat array into a caller-owned
     * nine-element array. Returns false for an invalid matrix or density.
     */
    public static boolean pixelHomography(
            float[] h,
            int offset,
            int widthPx,
            int heightPx,
            float density,
            float[] out) {
        if (h == null || offset < 0 || offset + 9 > h.length) {
            throw new IllegalArgumentException("a 3x3 matrix is required");
        }
        if (out == null || out.length < 9) {
            throw new IllegalArgumentException("nine outputs are required");
        }
        if (!(density > 0f) || !Float.isFinite(density)) return false;
        for (int i = 0; i < 9; i++) {
            if (!Float.isFinite(h[offset + i])) return false;
        }
        final float halfW = widthPx / 2f;
        final float halfH = heightPx / 2f;
        final float h0 = h[offset];
        final float h1 = h[offset + 1];
        final float h2 = h[offset + 2];
        final float h3 = h[offset + 3];
        final float h4 = h[offset + 4];
        final float h5 = h[offset + 5];
        final float h6 = h[offset + 6];
        final float h7 = h[offset + 7];
        final float h8 = h[offset + 8];
        out[0] = h0;
        out[1] = h1;
        out[2] = density * h2 - h0 * halfW - h1 * halfH;
        out[3] = h3;
        out[4] = h4;
        out[5] = density * h5 - h3 * halfW - h4 * halfH;
        out[6] = h6 / density;
        out[7] = h7 / density;
        out[8] = h8 - (h6 * halfW + h7 * halfH) / density;
        return true;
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
