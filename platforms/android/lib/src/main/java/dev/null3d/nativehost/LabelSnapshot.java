package dev.null3d.nativehost;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * The little-endian full-state label snapshot shared with the TypeScript writer and the C++ host.
 * The header is 32 bytes and every record is 64 bytes.
 */
public final class LabelSnapshot {
    public static final int HEADER_BYTES = 32;
    public static final int RECORD_BYTES = 64;
    public static final int MAX_LABEL_BINDINGS = 1024;
    public static final int VERSION = 1;

    public static final int KIND_HIDDEN = 0;
    public static final int KIND_SCREEN = 1;
    public static final int KIND_3D = 2;
    public static final int FLAG_SHOWN = 0x01;
    public static final int FLAG_MATRIX_VALID = 0x02;

    private LabelSnapshot() {}

    public static final class Header {
        public final int viewToken;
        public final int bindingEpoch;
        public final int presentedFrame;
        public final int recordCount;

        Header(int viewToken, int bindingEpoch, int presentedFrame, int recordCount) {
            this.viewToken = viewToken;
            this.bindingEpoch = bindingEpoch;
            this.presentedFrame = presentedFrame;
            this.recordCount = recordCount;
        }
    }

    public static final class Record {
        public final int handle;
        public final int kind;
        public final int flags;
        public final float x;
        public final float y;
        public final float[] matrix;

        Record(int handle, int kind, int flags, float x, float y, float[] matrix) {
            this.handle = handle;
            this.kind = kind;
            this.flags = flags;
            this.x = x;
            this.y = y;
            this.matrix = matrix;
        }

        public boolean shown() {
            return kind != KIND_HIDDEN && (flags & FLAG_SHOWN) != 0;
        }
    }

    public static final class Snapshot {
        public final Header header;
        public final List<Record> records;

        Snapshot(Header header, List<Record> records) {
            this.header = header;
            this.records = records;
        }
    }

    /** Validates and decodes one snapshot, throwing IllegalArgumentException on every bad field. */
    public static Snapshot parse(byte[] bytes) {
        if (bytes == null) throw new IllegalArgumentException("a label snapshot must have bytes.");
        if (bytes.length < HEADER_BYTES) {
            throw new IllegalArgumentException("a label snapshot needs a 32-byte header.");
        }
        if (bytes[0] != 'N' || bytes[1] != '3' || bytes[2] != 'L' || bytes[3] != 'B') {
            throw new IllegalArgumentException("the label snapshot magic is not N3LB.");
        }
        final int version = readU16(bytes, 4);
        if (version != VERSION) {
            throw new IllegalArgumentException("unsupported label snapshot version " + version + ".");
        }
        final int headerFlags = readU16(bytes, 6);
        if (headerFlags != 0) {
            throw new IllegalArgumentException("label snapshot header flags must be zero.");
        }
        final long viewToken = readU32(bytes, 8);
        final long bindingEpoch = readU32(bytes, 12);
        final long presentedFrame = readU32(bytes, 16);
        final long recordCount = readU32(bytes, 20);
        final long recordBytes = readU32(bytes, 24);
        final long reserved = readU32(bytes, 28);
        if (recordBytes != RECORD_BYTES) {
            throw new IllegalArgumentException("label snapshot records must be 64 bytes.");
        }
        if (reserved != 0) {
            throw new IllegalArgumentException("label snapshot header reserved field must be zero.");
        }
        if (recordCount > MAX_LABEL_BINDINGS) {
            throw new IllegalArgumentException("label snapshot has more than 1024 records.");
        }
        final long expectedLength = HEADER_BYTES + recordCount * RECORD_BYTES;
        if (bytes.length != expectedLength) {
            throw new IllegalArgumentException(
                    "label snapshot byte length does not match its record count.");
        }
        final List<Record> records = new ArrayList<>((int) recordCount);
        final Set<Long> handles = new HashSet<>();
        for (int index = 0; index < recordCount; index++) {
            final int base = HEADER_BYTES + index * RECORD_BYTES;
            final long handleLong = readU32(bytes, base);
            if (handleLong == 0) {
                throw new IllegalArgumentException("label record " + index + " has handle 0.");
            }
            if (!handles.add(handleLong)) {
                throw new IllegalArgumentException(
                        "label record " + index + " repeats handle " + handleLong + ".");
            }
            final int handle = (int) handleLong;
            final int kind = bytes[base + 4] & 0xff;
            final int flags = bytes[base + 5] & 0xff;
            if (readU16(bytes, base + 6) != 0) {
                throw new IllegalArgumentException(
                        "label record " + index + " reserved field must be zero.");
            }
            if (kind != KIND_HIDDEN && kind != KIND_SCREEN && kind != KIND_3D) {
                throw new IllegalArgumentException(
                        "label record " + index + " has unknown kind " + kind + ".");
            }
            if ((flags & ~0x03) != 0) {
                throw new IllegalArgumentException(
                        "label record " + index + " has invalid flags " + flags + ".");
            }
            if (kind == KIND_HIDDEN) {
                if (flags != 0) {
                    throw new IllegalArgumentException(
                            "hidden label record " + index + " must have zero flags.");
                }
                if (!allZero(bytes, base + 8, base + RECORD_BYTES)) {
                    throw new IllegalArgumentException(
                            "hidden label record " + index + " must have zero payload.");
                }
                records.add(new Record(handle, kind, flags, 0f, 0f, new float[0]));
                continue;
            }
            if (kind == KIND_SCREEN) {
                if ((flags & FLAG_MATRIX_VALID) != 0) {
                    throw new IllegalArgumentException(
                            "screen label record " + index + " must not set matrix valid.");
                }
                final float x = readF32(bytes, base + 8);
                final float y = readF32(bytes, base + 12);
                if (!Float.isFinite(x) || !Float.isFinite(y)) {
                    throw new IllegalArgumentException(
                            "screen label record " + index + " has a non-finite position.");
                }
                if (!allZero(bytes, base + 16, base + RECORD_BYTES)) {
                    throw new IllegalArgumentException(
                            "screen label record " + index + " has non-zero padding.");
                }
                records.add(new Record(handle, kind, flags, x, y, new float[0]));
                continue;
            }
            if ((flags & FLAG_MATRIX_VALID) == 0) {
                throw new IllegalArgumentException(
                        "3D label record " + index + " must set matrix valid.");
            }
            final float[] matrix = new float[9];
            for (int k = 0; k < 9; k++) {
                matrix[k] = readF32(bytes, base + 8 + k * 4);
                if (!Float.isFinite(matrix[k])) {
                    throw new IllegalArgumentException(
                            "3D label record " + index + " has a non-finite matrix.");
                }
            }
            if (!allZero(bytes, base + 44, base + RECORD_BYTES)) {
                throw new IllegalArgumentException(
                        "3D label record " + index + " has non-zero padding.");
            }
            records.add(new Record(handle, kind, flags, 0f, 0f, matrix));
        }
        return new Snapshot(
                new Header(
                        (int) viewToken,
                        (int) bindingEpoch,
                        (int) presentedFrame,
                        (int) recordCount),
                records);
    }

    /** Validates a snapshot without retaining its records. */
    public static void validate(byte[] bytes) {
        parse(bytes);
    }

    private static int readU16(byte[] bytes, int offset) {
        return (bytes[offset] & 0xff) | ((bytes[offset + 1] & 0xff) << 8);
    }

    private static long readU32(byte[] bytes, int offset) {
        return (bytes[offset] & 0xffL)
                | ((bytes[offset + 1] & 0xffL) << 8)
                | ((bytes[offset + 2] & 0xffL) << 16)
                | ((bytes[offset + 3] & 0xffL) << 24);
    }

    private static float readF32(byte[] bytes, int offset) {
        return Float.intBitsToFloat((int) readU32(bytes, offset));
    }

    private static boolean allZero(byte[] bytes, int start, int end) {
        for (int at = start; at < end; at++) {
            if (bytes[at] != 0) return false;
        }
        return true;
    }
}
