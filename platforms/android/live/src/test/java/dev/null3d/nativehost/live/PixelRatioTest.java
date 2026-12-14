package dev.null3d.nativehost.live;

import static org.junit.Assert.assertEquals;

import dev.null3d.nativehost.DevicePixelRatio;
import org.junit.Test;

/** Checks the capture pixel ratio override and the display-density fallback. */
public final class PixelRatioTest {
    private static final float DISPLAY_DENSITY = 2.625f;

    @Test
    public void keepsFinitePositiveOverride() {
        assertEquals(1f, DevicePixelRatio.resolve(1f, DISPLAY_DENSITY), 0f);
        assertEquals(2.5f, DevicePixelRatio.resolve(2.5f, DISPLAY_DENSITY), 0f);
    }

    @Test
    public void fallsBackToDisplayDensity() {
        assertEquals(DISPLAY_DENSITY, DevicePixelRatio.resolve(0f, DISPLAY_DENSITY), 0f);
        assertEquals(DISPLAY_DENSITY, DevicePixelRatio.resolve(-1f, DISPLAY_DENSITY), 0f);
        assertEquals(DISPLAY_DENSITY, DevicePixelRatio.resolve(Float.NaN, DISPLAY_DENSITY), 0f);
        assertEquals(
                DISPLAY_DENSITY,
                DevicePixelRatio.resolve(Float.POSITIVE_INFINITY, DISPLAY_DENSITY),
                0f);
        assertEquals(
                DISPLAY_DENSITY,
                DevicePixelRatio.resolve(Float.NEGATIVE_INFINITY, DISPLAY_DENSITY),
                0f);
    }

    @Test
    public void givesFixedRatioOnlyInCaptureMode() {
        assertEquals(1f, CapturePixelRatio.hostOverride(true), 0f);
        assertEquals(0f, CapturePixelRatio.hostOverride(false), 0f);
        assertEquals(
                1f,
                DevicePixelRatio.resolve(CapturePixelRatio.hostOverride(true), DISPLAY_DENSITY),
                0f);
        assertEquals(
                DISPLAY_DENSITY,
                DevicePixelRatio.resolve(CapturePixelRatio.hostOverride(false), DISPLAY_DENSITY),
                0f);
    }
}
