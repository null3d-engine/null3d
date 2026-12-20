package dev.null3d.nativehost;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public final class ScreenFactsTest {
    private static final long KIB = 1024;

    /** The memory that a page reads on a device whose kernel counts this total. */
    private static double memory(long totalKib) {
        return ScreenFacts.deviceMemoryGb(totalKib * KIB);
    }

    private static void assertScreen(
            String device, int width, int height, float density, int cssWidth, int cssHeight) {
        assertEquals(device, cssWidth, ScreenFacts.cssPixels(width, density));
        assertEquals(device, cssHeight, ScreenFacts.cssPixels(height, density));
    }

    @Test
    public void givesTheScreenOfRealDevicesInCssPixelsAsChromeDoes() {
        assertScreen("Vivo Y22", 720, 1612, 1.875f, 384, 860);
        assertScreen("Pixel 9", 1080, 2424, 2.625f, 412, 924);
        assertScreen("Galaxy S24", 1080, 2340, 3f, 360, 780);
        assertScreen("Galaxy Z Fold5, closed", 904, 2316, 2.625f, 345, 883);
        assertScreen("Galaxy Z Fold5, open", 1812, 2176, 2.625f, 691, 829);
        assertScreen("Galaxy Tab A9 Plus", 1200, 1920, 1.5f, 800, 1280);
        assertScreen("Galaxy Tab S8", 1600, 2560, 2.125f, 753, 1205);
    }

    @Test
    public void keepsHardwarePixelsWhenTheDensityIsUnknown() {
        assertEquals(720, ScreenFacts.cssPixels(720, 0f));
        assertEquals(720, ScreenFacts.cssPixels(720, Float.NaN));
        assertEquals(720, ScreenFacts.cssPixels(720, Float.POSITIVE_INFINITY));
        assertEquals(0, ScreenFacts.cssPixels(0, 2f));
    }

    @Test
    public void givesTheMemoryInTheStepsAndLimitsOfChrome() {
        assertEquals("Vivo Y22", 4, memory(5_912_024), 0);
        assertEquals("a quarter over the step", 4, memory(5 * KIB * KIB), 0);
        assertEquals("halfway goes to the lower step", 4, memory(6 * KIB * KIB), 0);
        assertEquals("over halfway goes to the upper step", 8, memory(6 * KIB * KIB + KIB), 0);
        assertEquals("a phone of 4 GB", 4, memory(3_700_000), 0);
        assertEquals("a phone of 3 GB", 2, memory(2_900_000), 0);
        assertEquals("the upper limit", 8, memory(16 * KIB * KIB), 0);
        assertEquals("the lower limit", 1, memory(400_000), 0);
        assertEquals("an unknown total", 0, memory(0), 0);
    }
}
