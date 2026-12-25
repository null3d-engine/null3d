package dev.null3d.nativehost.live;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.BitSet;
import java.util.zip.CRC32;
import java.util.zip.Deflater;

/** What the live capture writes and reports: opaque RGBA pixels, their hash and an RGB PNG. */
final class CapturePicture {
    private static final byte[] PNG_SIGNATURE = {
        (byte) 137, 80, 78, 71, 13, 10, 26, 10
    };

    private CapturePicture() {}

    /** Makes every pixel opaque in place, keeping its color. */
    static void forceOpaque(byte[] rgba) {
        if (rgba.length % 4 != 0) {
            throw new IllegalArgumentException("RGBA bytes must be a whole number of pixels");
        }
        for (int i = 3; i < rgba.length; i += 4) rgba[i] = (byte) 255;
    }

    /** The hash of the bytes, which tells whether a copy of the saved picture is whole. */
    static String sha256(byte[] bytes) {
        try {
            StringBuilder text = new StringBuilder();
            for (byte b : MessageDigest.getInstance("SHA-256").digest(bytes))
                text.append(String.format("%02x", b));
            return text.toString();
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException(error);
        }
    }

    /** How many colors the picture has, ignoring alpha. A blank one has few. */
    static int colors(byte[] rgba) {
        if (rgba.length % 4 != 0) {
            throw new IllegalArgumentException("RGBA bytes must be a whole number of pixels");
        }
        BitSet seen = new BitSet(1 << 24);
        for (int i = 0; i < rgba.length; i += 4)
            seen.set((rgba[i] & 255) << 16 | (rgba[i + 1] & 255) << 8 | rgba[i + 2] & 255);
        return seen.cardinality();
    }

    /**
     * Returns why a picture is blank or one solid colour, or null when it has a scene. The caller
     * refuses the picture so a black or solid capture cannot pass as a real one.
     */
    static String blankReason(byte[] rgba) {
        if (rgba.length % 4 != 0) {
            throw new IllegalArgumentException("RGBA bytes must be a whole number of pixels");
        }
        int nonzero = 0;
        int first = -1;
        boolean distinct = false;
        for (int i = 0; i < rgba.length; i += 4) {
            int r = rgba[i] & 255;
            int g = rgba[i + 1] & 255;
            int b = rgba[i + 2] & 255;
            int color = r << 16 | g << 8 | b;
            if (color != 0) nonzero++;
            if (first == -1) first = color;
            else if (color != first) distinct = true;
        }
        int pixels = rgba.length / 4;
        if (nonzero == 0) return "every pixel is black (" + pixels + " pixels)";
        if (!distinct) {
            int r = first >> 16 & 255;
            int g = first >> 8 & 255;
            int b = first & 255;
            return "one solid colour [" + r + "," + g + "," + b + "] (" + pixels + " pixels)";
        }
        return null;
    }

    /**
     * Encodes opaque RGBA pixels as an 8-bit RGB PNG. The color channels come from the same buffer
     * that {@link #sha256} hashes, so the saved pixels and the logged hash describe one buffer.
     */
    static byte[] encodePng(byte[] rgba, int width, int height) throws IOException {
        if (width <= 0 || height <= 0) {
            throw new IllegalArgumentException("PNG size must be positive");
        }
        if (rgba.length != width * height * 4) {
            throw new IllegalArgumentException("RGBA bytes do not match the PNG size");
        }
        final int rowBytes = width * 3 + 1;
        byte[] rows = new byte[rowBytes * height];
        for (int y = 0, from = 0, to = 0; y < height; y++) {
            rows[to++] = 0;
            for (int x = 0; x < width; x++, from += 4) {
                rows[to++] = rgba[from];
                rows[to++] = rgba[from + 1];
                rows[to++] = rgba[from + 2];
            }
        }
        Deflater deflater = new Deflater(Deflater.BEST_COMPRESSION);
        ByteArrayOutputStream compressed = new ByteArrayOutputStream();
        try {
            deflater.setInput(rows);
            deflater.finish();
            byte[] chunk = new byte[8192];
            while (!deflater.finished()) {
                int length = deflater.deflate(chunk);
                compressed.write(chunk, 0, length);
            }
        } finally {
            deflater.end();
        }
        ByteArrayOutputStream png = new ByteArrayOutputStream();
        png.write(PNG_SIGNATURE, 0, PNG_SIGNATURE.length);
        ByteArrayOutputStream header = new ByteArrayOutputStream();
        writeInt(header, width);
        writeInt(header, height);
        header.write(8);
        header.write(2);
        header.write(0);
        header.write(0);
        header.write(0);
        writeChunk(png, "IHDR", header.toByteArray());
        writeChunk(png, "IDAT", compressed.toByteArray());
        writeChunk(png, "IEND", new byte[0]);
        return png.toByteArray();
    }

    private static void writeChunk(ByteArrayOutputStream out, String type, byte[] body)
            throws IOException {
        byte[] kind = type.getBytes(StandardCharsets.US_ASCII);
        writeInt(out, body.length);
        out.write(kind, 0, kind.length);
        out.write(body, 0, body.length);
        CRC32 crc = new CRC32();
        crc.update(kind, 0, kind.length);
        crc.update(body, 0, body.length);
        writeInt(out, (int) crc.getValue());
    }

    private static void writeInt(ByteArrayOutputStream out, int value) {
        out.write((value >>> 24) & 255);
        out.write((value >>> 16) & 255);
        out.write((value >>> 8) & 255);
        out.write(value & 255);
    }
}
