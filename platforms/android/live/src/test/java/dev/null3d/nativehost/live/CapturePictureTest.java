package dev.null3d.nativehost.live;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.zip.CRC32;
import java.util.zip.Inflater;
import org.junit.Test;

/**
 * Exercises the pixel normalization, hash, color count and PNG encoding of a live capture.
 * PixelCopy and the SurfaceView present need an Android device and are not covered here.
 */
public final class CapturePictureTest {
    @Test
    public void normalizesAlphaToOpaqueWithoutChangingColor() {
        byte[] pixels = {10, 20, 30, 0, 40, 50, 60, (byte) 128};
        CapturePicture.forceOpaque(pixels);
        assertArrayEquals(
                new byte[] {10, 20, 30, (byte) 255, 40, 50, 60, (byte) 255}, pixels);
        assertThrows(IllegalArgumentException.class, () -> CapturePicture.forceOpaque(new byte[3]));
    }

    @Test
    public void hashesThePixelBuffer() {
        assertEquals(
                "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
                CapturePicture.sha256("abc".getBytes(StandardCharsets.US_ASCII)));
    }

    @Test
    public void countsColorsIgnoringAlpha() {
        byte[] pixels = {1, 2, 3, 0, 1, 2, 3, (byte) 255, 4, 5, 6, 7};
        assertEquals(2, CapturePicture.colors(pixels));
    }

    @Test
    public void refusesBlankAndSolidColourPictures() {
        byte[] black = new byte[4 * 4];
        assertEquals(
                "every pixel is black (4 pixels)", CapturePicture.blankReason(black));
        byte[] solid = {1, 2, 3, (byte) 255, 1, 2, 3, 0, 1, 2, 3, 9, 1, 2, 3, 7};
        assertEquals(
                "one solid colour [1,2,3] (4 pixels)", CapturePicture.blankReason(solid));
        byte[] scene = {0, 0, 0, (byte) 255, 10, 20, 30, (byte) 255, 0, 0, 0, 0, 40, 50, 60, 0};
        assertEquals(null, CapturePicture.blankReason(scene));
        assertEquals(null, CapturePicture.blankReason(new byte[] {0, 0, 0, 0, 1, 0, 0, 0}));
        assertThrows(
                IllegalArgumentException.class, () -> CapturePicture.blankReason(new byte[3]));
    }

    @Test
    public void encodesTheOpaquePixelsAsRgbPng() throws Exception {
        byte[] pixels = {10, 20, 30, 0, 40, 50, 60, (byte) 200};
        CapturePicture.forceOpaque(pixels);
        byte[] png = CapturePicture.encodePng(pixels, 2, 1);

        ByteBuffer buffer = ByteBuffer.wrap(png).order(ByteOrder.BIG_ENDIAN);
        byte[] signature = new byte[8];
        buffer.get(signature);
        assertArrayEquals(
                new byte[] {(byte) 137, 80, 78, 71, 13, 10, 26, 10}, signature);
        int width = -1;
        int height = -1;
        int bitDepth = -1;
        int colorType = -1;
        ByteArrayOutputStream idat = new ByteArrayOutputStream();
        while (buffer.hasRemaining()) {
            int length = buffer.getInt();
            byte[] kind = new byte[4];
            buffer.get(kind);
            byte[] body = new byte[length];
            buffer.get(body);
            int checksum = buffer.getInt();
            CRC32 crc = new CRC32();
            crc.update(kind, 0, kind.length);
            crc.update(body, 0, body.length);
            assertEquals((int) crc.getValue(), checksum);
            String type = new String(kind, StandardCharsets.US_ASCII);
            if (type.equals("IHDR")) {
                ByteBuffer header = ByteBuffer.wrap(body).order(ByteOrder.BIG_ENDIAN);
                width = header.getInt();
                height = header.getInt();
                bitDepth = header.get() & 255;
                colorType = header.get() & 255;
            } else if (type.equals("IDAT")) {
                idat.write(body, 0, body.length);
            } else if (type.equals("IEND")) {
                assertEquals(0, length);
            }
        }
        assertEquals(2, width);
        assertEquals(1, height);
        assertEquals(8, bitDepth);
        assertEquals(2, colorType);
        Inflater inflater = new Inflater();
        byte[] rows = new byte[7];
        try {
            inflater.setInput(idat.toByteArray());
            assertEquals(7, inflater.inflate(rows));
            assertEquals(0, inflater.getRemaining());
        } finally {
            inflater.end();
        }
        assertArrayEquals(new byte[] {0, 10, 20, 30, 40, 50, 60}, rows);
        assertThrows(
                IllegalArgumentException.class,
                () -> CapturePicture.encodePng(new byte[4], 2, 1));
    }
}
