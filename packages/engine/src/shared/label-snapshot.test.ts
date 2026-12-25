import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
	encodeLabelSnapshot,
	LABEL_KIND_3D,
	LABEL_KIND_HIDDEN,
	LABEL_KIND_SCREEN,
	LABEL_SNAPSHOT_HEADER_BYTES,
	LABEL_SNAPSHOT_MAGIC,
	LABEL_SNAPSHOT_RECORD_BYTES,
	type LabelSnapshotRecord,
	LabelSnapshotWriter,
	MAX_LABEL_BINDINGS,
	parseLabelSnapshot,
	validateLabelSnapshot,
} from './label-snapshot.ts';

const FIXTURE = resolve(import.meta.dir, '../../../../tests/native/fixtures/label-snapshot-v1.bin');

const HIDDEN_RECORD: LabelSnapshotRecord = { handle: 256, kind: LABEL_KIND_HIDDEN, shown: false };
const SCREEN_RECORD: LabelSnapshotRecord = {
	handle: 257,
	kind: LABEL_KIND_SCREEN,
	shown: true,
	x: 320.5,
	y: -12.25,
};
const SCREEN2_RECORD: LabelSnapshotRecord = {
	handle: 258,
	kind: LABEL_KIND_SCREEN,
	shown: true,
	x: 0.125,
	y: 599.875,
};
const THREE_RECORD: LabelSnapshotRecord = {
	handle: 259,
	kind: LABEL_KIND_3D,
	shown: true,
	matrix: [0.75, -0.25, 12.5, 0.125, 1.5, -3.75, 0.0625, -0.125, 1],
};
const RECORDS: LabelSnapshotRecord[] = [HIDDEN_RECORD, SCREEN_RECORD, SCREEN2_RECORD, THREE_RECORD];

function bytesOf(buffer: ArrayBuffer): Uint8Array {
	return new Uint8Array(buffer);
}

function recordAt(buffer: ArrayBuffer, index: number): DataView {
	return new DataView(
		buffer,
		LABEL_SNAPSHOT_HEADER_BYTES + index * LABEL_SNAPSHOT_RECORD_BYTES,
		LABEL_SNAPSHOT_RECORD_BYTES,
	);
}

describe('label snapshot', () => {
	test('the committed golden fixture matches the writer and every field', () => {
		const fixture = readFileSync(FIXTURE);
		const buffer = fixture.buffer.slice(
			fixture.byteOffset,
			fixture.byteOffset + fixture.byteLength,
		) as ArrayBuffer;
		expect(fixture.byteLength).toBe(
			LABEL_SNAPSHOT_HEADER_BYTES + RECORDS.length * LABEL_SNAPSHOT_RECORD_BYTES,
		);
		const view = new DataView(buffer);
		for (let i = 0; i < LABEL_SNAPSHOT_MAGIC.length; i++)
			expect(view.getUint8(i)).toBe(LABEL_SNAPSHOT_MAGIC[i] as number);
		expect(view.getUint16(4, true)).toBe(1);
		expect(view.getUint16(6, true)).toBe(0);
		expect(view.getUint32(8, true)).toBe(7);
		expect(view.getUint32(12, true)).toBe(42);
		expect(view.getUint32(16, true)).toBe(1234);
		expect(view.getUint32(20, true)).toBe(4);
		expect(view.getUint32(24, true)).toBe(64);
		expect(view.getUint32(28, true)).toBe(0);
		expect(parseLabelSnapshot(buffer)).toEqual({
			header: { viewToken: 7, bindingEpoch: 42, presentedFrame: 1234, recordCount: 4 },
			records: RECORDS,
		});
		const encoded = encodeLabelSnapshot(7, 42, 1234, RECORDS);
		expect(bytesOf(encoded)).toEqual(fixture);
	});

	test('the writer reuses its scratch buffer and clears padding between snapshots', () => {
		const writer = new LabelSnapshotWriter();
		const first = writer
			.begin(1, 2, 3, 2)
			.screen(10, 1, 2)
			.threeD(11, new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]))
			.finish();
		const firstBytes = bytesOf(first).slice();
		const second = writer.begin(4, 5, 6, 2).hidden(12).hidden(13).finish();
		expect(second).toBe(first);
		expect(validateLabelSnapshot(second)).toEqual({
			viewToken: 4,
			bindingEpoch: 5,
			presentedFrame: 6,
			recordCount: 2,
		});
		expect(parseLabelSnapshot(second).records).toEqual([
			{ handle: 12, kind: 0, shown: false },
			{ handle: 13, kind: 0, shown: false },
		]);
		// The bytes saved before the next begin still parse.
		expect(validateLabelSnapshot(firstBytes.buffer as ArrayBuffer)).toEqual({
			viewToken: 1,
			bindingEpoch: 2,
			presentedFrame: 3,
			recordCount: 2,
		});
		// A change of record count gets a new buffer, and the next snapshot of that size reuses it.
		const third = writer.begin(7, 8, 9, 1).hidden(20).finish();
		expect(third).not.toBe(first);
		const fourth = writer.begin(7, 8, 9, 1).hidden(21).finish();
		expect(fourth).toBe(third);
		const fifth = writer.begin(7, 8, 9, 2).hidden(22).hidden(23).finish();
		expect(fifth).not.toBe(third);
		const empty = writer.begin(1, 1, 1, 0).finish();
		expect(empty).not.toBe(fifth);
		expect(empty.byteLength).toBe(LABEL_SNAPSHOT_HEADER_BYTES);
		expect(parseLabelSnapshot(empty).records).toEqual([]);
		expect(() => writer.begin(1, 1, 1, 0).hidden(1)).toThrow(/too many/);
	});

	test('the writer rejects bad headers, handles and record counts', () => {
		const writer = new LabelSnapshotWriter();
		expect(() => writer.begin(1, 2, 3, -1)).toThrow(/0 to 1024/);
		expect(() => writer.begin(1, 2, 3, MAX_LABEL_BINDINGS + 1)).toThrow(/0 to 1024/);
		expect(() => writer.begin(1, 2, 3, 1.5)).toThrow(/0 to 1024/);
		expect(() => writer.begin(-1, 2, 3, 0)).toThrow(/out of range/);
		expect(() => writer.begin(0x1_0000_0000, 2, 3, 0)).toThrow(/out of range/);
		expect(() => writer.begin(1, 2, 3, 1).hidden(0)).toThrow(/32-bit handle/);
		expect(() => writer.begin(1, 2, 3, 1).hidden(-1)).toThrow(/32-bit handle/);
		expect(() => writer.begin(1, 2, 3, 1).hidden(1.5)).toThrow(/32-bit handle/);
		const started = writer.begin(1, 2, 3, 2);
		expect(() => started.finish()).toThrow(/wrote 0 of 2/);
		started.hidden(1).hidden(2).finish();
		expect(() => started.hidden(3)).toThrow(/already finished/);
		expect(() => started.finish()).toThrow(/already finished/);
		expect(() => writer.begin(1, 2, 3, 1).screen(4, Number.NaN, 0)).toThrow(/finite/);
		expect(() => writer.begin(1, 2, 3, 1).threeD(4, [1, 2])).toThrow(/nine values/);
		expect(() =>
			writer.begin(1, 2, 3, 1).threeD(4, [1, 0, 0, 0, 1, 0, 0, 0, Number.POSITIVE_INFINITY]),
		).toThrow(/finite/);
		expect(() => encodeLabelSnapshot(1, 1, 1, [{ handle: 1, kind: 1, shown: true, x: 0 }])).toThrow(
			/needs x and y/,
		);
		expect(() => encodeLabelSnapshot(1, 1, 1, [{ handle: 1, kind: 2, shown: true }])).toThrow(
			/needs a matrix/,
		);
	});

	test('the validator rejects every malformed header and record rule', () => {
		const fresh = () => encodeLabelSnapshot(3, 4, 5, [SCREEN_RECORD, THREE_RECORD]);
		const invalid: [string, () => ArrayBuffer, RegExp][] = [
			['not a buffer', () => new Uint8Array(32) as unknown as ArrayBuffer, /ArrayBuffer/],
			['short header', () => new ArrayBuffer(31), /32-byte header/],
			[
				'magic',
				() => {
					const b = fresh();
					new Uint8Array(b)[0] = 0;
					return b;
				},
				/magic/,
			],
			[
				'version',
				() => {
					const b = fresh();
					new DataView(b).setUint16(4, 2, true);
					return b;
				},
				/version/,
			],
			[
				'header flags',
				() => {
					const b = fresh();
					new DataView(b).setUint16(6, 1, true);
					return b;
				},
				/flags must be zero/,
			],
			[
				'record bytes',
				() => {
					const b = fresh();
					new DataView(b).setUint32(24, 32, true);
					return b;
				},
				/64 bytes/,
			],
			[
				'header reserved',
				() => {
					const b = fresh();
					new DataView(b).setUint32(28, 1, true);
					return b;
				},
				/reserved field/,
			],
			[
				'count over limit',
				() => {
					const b = fresh();
					new DataView(b).setUint32(20, MAX_LABEL_BINDINGS + 1, true);
					return b;
				},
				/more than 1024/,
			],
			['length mismatch', () => fresh().slice(0, 40), /byte length/],
			[
				'trailing bytes',
				() => {
					const b = fresh();
					const larger = new Uint8Array(b.byteLength + 1);
					larger.set(new Uint8Array(b));
					return larger.buffer;
				},
				/byte length/,
			],
			[
				'handle 0',
				() => {
					const b = fresh();
					recordAt(b, 0).setUint32(0, 0, true);
					return b;
				},
				/handle 0/,
			],
			[
				'duplicate handle',
				() =>
					encodeLabelSnapshot(3, 4, 5, [
						{ handle: 9, kind: 0, shown: false },
						{ handle: 9, kind: 0, shown: false },
					]),
				/repeats handle/,
			],
			[
				'record reserved',
				() => {
					const b = fresh();
					recordAt(b, 0).setUint16(6, 1, true);
					return b;
				},
				/reserved field/,
			],
			[
				'unknown kind',
				() => {
					const b = fresh();
					recordAt(b, 0).setUint8(4, 3);
					return b;
				},
				/unknown kind/,
			],
			[
				'invalid flags',
				() => {
					const b = fresh();
					recordAt(b, 0).setUint8(5, 0x80);
					return b;
				},
				/invalid flags/,
			],
			[
				'hidden flags',
				() => {
					const b = fresh();
					recordAt(b, 0).setUint8(4, 0);
					recordAt(b, 0).setUint8(5, 1);
					return b;
				},
				/hidden label record 0 must have zero flags/,
			],
			[
				'hidden payload',
				() => {
					const b = fresh();
					recordAt(b, 0).setUint8(4, 0);
					recordAt(b, 0).setUint8(5, 0);
					recordAt(b, 0).setUint8(8, 1);
					return b;
				},
				/zero payload/,
			],
			[
				'screen matrix flag',
				() => {
					const b = fresh();
					recordAt(b, 0).setUint8(5, 3);
					return b;
				},
				/must not set matrix valid/,
			],
			[
				'screen NaN',
				() => {
					const b = fresh();
					recordAt(b, 0).setFloat32(8, Number.NaN, true);
					return b;
				},
				/non-finite position/,
			],
			[
				'screen Infinity',
				() => {
					const b = fresh();
					recordAt(b, 0).setFloat32(12, Number.POSITIVE_INFINITY, true);
					return b;
				},
				/non-finite position/,
			],
			[
				'screen padding',
				() => {
					const b = fresh();
					recordAt(b, 0).setUint8(16, 1);
					return b;
				},
				/non-zero padding/,
			],
			[
				'3D missing matrix flag',
				() => {
					const b = fresh();
					recordAt(b, 1).setUint8(5, 1);
					return b;
				},
				/3D label record 1 must set matrix valid/,
			],
			[
				'3D non-finite matrix',
				() => {
					const b = fresh();
					recordAt(b, 1).setFloat32(8 + 8 * 4, Number.NEGATIVE_INFINITY, true);
					return b;
				},
				/non-finite matrix/,
			],
			[
				'3D padding',
				() => {
					const b = fresh();
					recordAt(b, 1).setUint8(44, 1);
					return b;
				},
				/non-zero padding/,
			],
		];
		for (const [name, make, pattern] of invalid) {
			expect(() => validateLabelSnapshot(make()), name).toThrow(pattern);
		}
	});

	test('accepts a hidden record with zero flags and a maximum-sized snapshot', () => {
		const hidden = encodeLabelSnapshot(0, 0, 0, [HIDDEN_RECORD]);
		expect(parseLabelSnapshot(hidden).records).toEqual([HIDDEN_RECORD]);
		const records: LabelSnapshotRecord[] = Array.from({ length: MAX_LABEL_BINDINGS }, (_, i) => ({
			handle: i + 1,
			kind: LABEL_KIND_HIDDEN,
			shown: false,
		}));
		const full = encodeLabelSnapshot(1, 2, 3, records);
		expect(full.byteLength).toBe(
			LABEL_SNAPSHOT_HEADER_BYTES + MAX_LABEL_BINDINGS * LABEL_SNAPSHOT_RECORD_BYTES,
		);
		expect(validateLabelSnapshot(full).recordCount).toBe(MAX_LABEL_BINDINGS);
	});
});
