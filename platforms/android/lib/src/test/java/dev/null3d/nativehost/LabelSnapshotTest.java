package dev.null3d.nativehost;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import org.junit.Test;

public final class LabelSnapshotTest {
    private static byte[] fixture() throws IOException {
        return Files.readAllBytes(Path.of("tests/native/fixtures/label-snapshot-v1.bin"));
    }

    private static void expectRejected(byte[] bytes, String pattern) {
        try {
            LabelSnapshot.parse(bytes);
            fail("accepted malformed snapshot for " + pattern);
        } catch (IllegalArgumentException expected) {
            assertTrue(
                    "message was " + expected.getMessage(),
                    expected.getMessage().contains(pattern));
        }
    }

    @Test
    public void parsesTheGoldenFixtureFields() throws IOException {
        final byte[] bytes = fixture();
        assertEquals(32 + 4 * 64, bytes.length);
        final LabelSnapshot.Snapshot snapshot = LabelSnapshot.parse(bytes);
        assertEquals(7, snapshot.header.viewToken);
        assertEquals(42, snapshot.header.bindingEpoch);
        assertEquals(1234, snapshot.header.presentedFrame);
        assertEquals(4, snapshot.header.recordCount);
        assertEquals(4, snapshot.records.size());

        final LabelSnapshot.Record hidden = snapshot.records.get(0);
        assertEquals(256, hidden.handle);
        assertEquals(LabelSnapshot.KIND_HIDDEN, hidden.kind);
        assertEquals(0, hidden.flags);
        assertEquals(0.0f, hidden.x, 0.0f);
        assertEquals(0.0f, hidden.y, 0.0f);

        final LabelSnapshot.Record first = snapshot.records.get(1);
        assertEquals(257, first.handle);
        assertEquals(LabelSnapshot.KIND_SCREEN, first.kind);
        assertEquals(LabelSnapshot.FLAG_SHOWN, first.flags);
        assertEquals(320.5f, first.x, 0.0f);
        assertEquals(-12.25f, first.y, 0.0f);
        assertTrue(first.shown());

        final LabelSnapshot.Record second = snapshot.records.get(2);
        assertEquals(258, second.handle);
        assertEquals(LabelSnapshot.KIND_SCREEN, second.kind);
        assertEquals(0.125f, second.x, 0.0f);
        assertEquals(599.875f, second.y, 0.0f);

        final LabelSnapshot.Record threeD = snapshot.records.get(3);
        assertEquals(259, threeD.handle);
        assertEquals(LabelSnapshot.KIND_3D, threeD.kind);
        assertEquals(LabelSnapshot.FLAG_SHOWN | LabelSnapshot.FLAG_MATRIX_VALID, threeD.flags);
        final float[] expected = {
            0.75f, -0.25f, 12.5f, 0.125f, 1.5f, -3.75f, 0.0625f, -0.125f, 1.0f
        };
        assertEquals(9, threeD.matrix.length);
        for (int i = 0; i < expected.length; i++) {
            assertEquals(expected[i], threeD.matrix[i], 0.0f);
        }
    }

    @Test
    public void reusesReaderStorageAcrossFrames() throws IOException {
        final byte[] bytes = fixture();
        final LabelSnapshot.Reader reader = new LabelSnapshot.Reader();
        reader.parse(bytes);
        assertEquals(7, reader.viewToken);
        assertEquals(42, reader.bindingEpoch);
        assertEquals(1234, reader.presentedFrame);
        assertEquals(4, reader.recordCount);
        assertEquals(256, reader.handles[0]);
        assertEquals(LabelSnapshot.KIND_HIDDEN, reader.kinds[0] & 0xff);
        assertEquals(259, reader.handles[3]);
        assertEquals(LabelSnapshot.KIND_3D, reader.kinds[3] & 0xff);
        assertEquals(0.125f, reader.matrices[3 * 9 + 3], 0f);
        reader.parse(bytes);
        assertEquals(4, reader.recordCount);
        assertEquals(0.75f, reader.matrices[3 * 9], 0f);
    }

    @Test
    public void rejectsMalformedHeadersAndBounds() throws IOException {
        final byte[] bytes = fixture();
        expectRejected(new byte[31], "32-byte header");
        byte[] bad = bytes.clone();
        bad[0] = 'X';
        expectRejected(bad, "magic");
        bad = bytes.clone();
        bad[4] = 2;
        expectRejected(bad, "version");
        bad = bytes.clone();
        bad[6] = 1;
        expectRejected(bad, "header flags");
        bad = bytes.clone();
        bad[24] = 32;
        expectRejected(bad, "64 bytes");
        bad = bytes.clone();
        bad[28] = 1;
        expectRejected(bad, "reserved field");
        bad = bytes.clone();
        bad[20] = 1;
        bad[21] = 4;
        expectRejected(bad, "more than 1024 records");
        bad = bytes.clone();
        bad[20] = 3;
        expectRejected(bad, "byte length");
        bad = Arrays.copyOf(bytes, bytes.length + 1);
        expectRejected(bad, "byte length");
        expectRejected(null, "bytes");
    }

    @Test
    public void rejectsMalformedRecords() throws IOException {
        final byte[] bytes = fixture();
        byte[] bad = bytes.clone();
        Arrays.fill(bad, 32, 36, (byte) 0);
        expectRejected(bad, "handle 0");
        bad = bytes.clone();
        Arrays.fill(bad, 32 + 64, 32 + 68, (byte) 0);
        bad[32 + 64] = 0;
        bad[32 + 65] = 1;
        bad[32 + 66] = 0;
        bad[32 + 67] = 0;
        expectRejected(bad, "repeats handle");
        bad = bytes.clone();
        bad[32 + 6] = 1;
        expectRejected(bad, "reserved field");
        bad = bytes.clone();
        bad[32 + 64 + 4] = 3;
        expectRejected(bad, "unknown kind");
        bad = bytes.clone();
        bad[32 + 64 + 5] = (byte) 0x80;
        expectRejected(bad, "invalid flags");
        bad = bytes.clone();
        bad[32 + 5] = 1;
        expectRejected(bad, "hidden label record 0 must have zero flags");
        bad = bytes.clone();
        bad[32 + 8] = 1;
        expectRejected(bad, "zero payload");
        bad = bytes.clone();
        bad[32 + 64 + 5] = 3;
        expectRejected(bad, "must not set matrix valid");
        bad = bytes.clone();
        bad[32 + 64 + 8] = 0;
        bad[32 + 64 + 9] = 0;
        bad[32 + 64 + 10] = (byte) 0xc0;
        bad[32 + 64 + 11] = 0x7f;
        expectRejected(bad, "non-finite position");
        bad = bytes.clone();
        bad[32 + 64 + 16] = 1;
        expectRejected(bad, "non-zero padding");
        bad = bytes.clone();
        bad[32 + 3 * 64 + 5] = 1;
        expectRejected(bad, "3D label record 3 must set matrix valid");
        bad = bytes.clone();
        bad[32 + 3 * 64 + 8] = 0;
        bad[32 + 3 * 64 + 9] = 0;
        bad[32 + 3 * 64 + 10] = (byte) 0x80;
        bad[32 + 3 * 64 + 11] = 0x7f;
        expectRejected(bad, "non-finite matrix");
        bad = bytes.clone();
        bad[32 + 3 * 64 + 44] = 1;
        expectRejected(bad, "non-zero padding");
    }
}
