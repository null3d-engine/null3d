package dev.null3d.nativehost;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public final class LabelTransformTest {
    private static final float[] FIXTURE_MATRIX = {
        0.75f, -0.25f, 12.5f, 0.125f, 1.5f, -3.75f, 0.0625f, -0.125f, 1.0f
    };

    @Test
    public void comparesFramesWithCircularWrap() {
        assertTrue(LabelTransform.frameAfter(2, 1));
        assertFalse(LabelTransform.frameAfter(1, 1));
        assertFalse(LabelTransform.frameAfter(1, 2));
        assertTrue(LabelTransform.frameAfter(1, -1));
        assertTrue(LabelTransform.frameAfter(Integer.MIN_VALUE, Integer.MAX_VALUE));
        assertFalse(LabelTransform.frameAfter(Integer.MAX_VALUE, Integer.MIN_VALUE));
    }

    @Test
    public void centersScreenLabelsAtTheCssPositionInPixels() {
        assertArrayEquals(
                new float[] {591f, -44.5f},
                LabelTransform.screenTranslation(320.5f, -12.25f, 2f, 100, 40),
                0.0001f);
        assertArrayEquals(
                new float[] {10f, 20f},
                LabelTransform.screenTranslation(10f, 20f, 0f, 0, 0),
                0.0001f);
    }

    @Test
    public void offsetOverloadsMatchTheDirectTransforms() {
        final float[] flat = new float[11];
        System.arraycopy(FIXTURE_MATRIX, 0, flat, 2, 9);
        final float[] direct = LabelTransform.pixelHomography(FIXTURE_MATRIX, 80, 40, 2f);
        final float[] written = new float[9];
        assertTrue(LabelTransform.pixelHomography(flat, 2, 80, 40, 2f, written));
        for (int i = 0; i < 9; i++) assertEquals(direct[i], written[i], 0f);
        assertEquals(
                LabelTransform.crossesBehind(FIXTURE_MATRIX, 100f, 40f),
                LabelTransform.crossesBehind(flat, 2, 100f, 40f));
        final float[] translation = new float[2];
        LabelTransform.screenTranslation(10f, 20f, 0f, 0, 0, translation);
        assertEquals(10f, translation[0], 0f);
        assertEquals(20f, translation[1], 0f);
    }

    @Test
    public void convertsTheFixtureHomographyToPixelSpace() {
        final float[] px = LabelTransform.pixelHomography(FIXTURE_MATRIX, 80, 40, 2f);
        final float[] points = {0f, 0f, 80f, 0f, 0f, 40f, 80f, 40f, 40f, 20f};
        for (int i = 0; i < points.length; i += 2) {
            final float localX = points[i];
            final float localY = points[i + 1];
            final float dxCss = (localX - 40f) / 2f;
            final float dyCss = (localY - 20f) / 2f;
            final float w = FIXTURE_MATRIX[6] * dxCss + FIXTURE_MATRIX[7] * dyCss + FIXTURE_MATRIX[8];
            final float expectedX =
                    2f * (FIXTURE_MATRIX[0] * dxCss + FIXTURE_MATRIX[1] * dyCss + FIXTURE_MATRIX[2]) / w;
            final float expectedY =
                    2f * (FIXTURE_MATRIX[3] * dxCss + FIXTURE_MATRIX[4] * dyCss + FIXTURE_MATRIX[5]) / w;
            final float mappedW = px[6] * localX + px[7] * localY + px[8];
            final float mappedX = (px[0] * localX + px[1] * localY + px[2]) / mappedW;
            final float mappedY = (px[3] * localX + px[4] * localY + px[5]) / mappedW;
            assertEquals(expectedX, mappedX, 0.001f);
            assertEquals(expectedY, mappedY, 0.001f);
        }
    }

    @Test
    public void findsPlanesThatCrossBehindTheCameraAtTheAnchorOrACorner() {
        final float[] identity = {1, 0, 0, 0, 1, 0, 0, 0, 1};
        assertFalse(LabelTransform.crossesBehind(identity, 100f, 40f));
        final float[] behindAnchor = {1, 0, 0, 0, 1, 0, 0, 0, 0f};
        assertTrue(LabelTransform.crossesBehind(behindAnchor, 100f, 40f));
        final float[] crossingCorner = {1, 0, 0, 0, 1, 0, 1f, 0f, 0.5f};
        assertFalse(LabelTransform.crossesBehind(crossingCorner, 0.4f, 0.4f));
        assertTrue(LabelTransform.crossesBehind(crossingCorner, 2f, 0.4f));
    }
    @Test
    public void ordersEqualDepthOrthographicLabelsByNewerBinding() {
        assertEquals(0, LabelTransform.compareDepth(1f, 3, 1f, 3));
        assertTrue(LabelTransform.compareDepth(0.5f, 1, 1f, 2) < 0);
        assertTrue(LabelTransform.compareDepth(1f, 2, 1f, 3) > 0);
        assertTrue(LabelTransform.compareDepth(1f, 3, 1f, 2) < 0);
    }

    @Test
    public void inverseHomographyMapsParentPointsBackIntoTheLabelBox() {
        final float[] px = LabelTransform.pixelHomography(FIXTURE_MATRIX, 80, 40, 2f);
        final float[] local = {20f, 10f};
        final float w = px[6] * local[0] + px[7] * local[1] + px[8];
        final float x = (px[0] * local[0] + px[1] * local[1] + px[2]) / w;
        final float y = (px[3] * local[0] + px[4] * local[1] + px[5]) / w;
        final float[] back = new float[2];
        assertTrue(LabelTransform.inverseHomographyPoint(px, x, y, back));
        assertEquals(local[0], back[0], 0.01f);
        assertEquals(local[1], back[1], 0.01f);
        final float[] singular = {1, 0, 0, 0, 0, 0, 0, 0, 0};
        assertFalse(LabelTransform.inverseHomographyPoint(singular, x, y, back));
    }
}
