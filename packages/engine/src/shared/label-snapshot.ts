// The 32-byte header and 64-byte records of a full-state label snapshot, shared by the TypeScript
// writer and parsers. Each record holds a handle, a kind and either a screen position or the nine
// entries of an anchor-relative 3x3 homography. The byte layout is little-endian.

export const LABEL_SNAPSHOT_MAGIC = Object.freeze([0x4e, 0x33, 0x4c, 0x42]); // "N3LB"
export const LABEL_SNAPSHOT_VERSION = 1;
export const LABEL_SNAPSHOT_HEADER_BYTES = 32;
export const LABEL_SNAPSHOT_RECORD_BYTES = 64;
export const MAX_LABEL_BINDINGS = 1024;

export const LABEL_KIND_HIDDEN = 0;
export const LABEL_KIND_SCREEN = 1;
export const LABEL_KIND_3D = 2;

export const LABEL_FLAG_SHOWN = 0x01;
export const LABEL_FLAG_MATRIX_VALID = 0x02;

export interface LabelSnapshotHeader {
	readonly viewToken: number;
	readonly bindingEpoch: number;
	readonly presentedFrame: number;
	readonly recordCount: number;
}

export interface LabelSnapshotRecord {
	readonly handle: number;
	readonly kind: 0 | 1 | 2;
	readonly shown: boolean;
	readonly x?: number;
	readonly y?: number;
	readonly matrix?: readonly number[];
}

export interface ParsedLabelSnapshot {
	readonly header: LabelSnapshotHeader;
	readonly records: readonly LabelSnapshotRecord[];
}

function allZero(view: DataView, start: number, end: number): boolean {
	for (let offset = start; offset < end; offset++) if (view.getUint8(offset) !== 0) return false;
	return true;
}

function finiteFloat(view: DataView, offset: number): boolean {
	return Number.isFinite(view.getFloat32(offset, true));
}

function finiteFloat32(value: number): number {
	if (!Number.isFinite(value)) throw new RangeError('a label snapshot value must be finite.');
	const rounded = Math.fround(value);
	if (!Number.isFinite(rounded)) throw new RangeError('a label snapshot value exceeds float32.');
	return rounded;
}

/** Validates the full header and record table and returns the header. */
export function validateLabelSnapshot(snapshot: ArrayBuffer): LabelSnapshotHeader {
	if (!(snapshot instanceof ArrayBuffer))
		throw new TypeError('a label snapshot must be an ArrayBuffer.');
	if (snapshot.byteLength < LABEL_SNAPSHOT_HEADER_BYTES)
		throw new RangeError(`a label snapshot needs a ${LABEL_SNAPSHOT_HEADER_BYTES}-byte header.`);
	const view = new DataView(snapshot);
	for (let i = 0; i < LABEL_SNAPSHOT_MAGIC.length; i++)
		if (view.getUint8(i) !== LABEL_SNAPSHOT_MAGIC[i])
			throw new RangeError('the label snapshot magic is not N3LB.');
	const version = view.getUint16(4, true);
	if (version !== LABEL_SNAPSHOT_VERSION)
		throw new RangeError(`unsupported label snapshot version ${version}.`);
	const flags = view.getUint16(6, true);
	if (flags !== 0) throw new RangeError('label snapshot header flags must be zero.');
	const viewToken = view.getUint32(8, true);
	const bindingEpoch = view.getUint32(12, true);
	const presentedFrame = view.getUint32(16, true);
	const recordCount = view.getUint32(20, true);
	const recordBytes = view.getUint32(24, true);
	const reserved = view.getUint32(28, true);
	if (recordBytes !== LABEL_SNAPSHOT_RECORD_BYTES)
		throw new RangeError(`label snapshot records must be ${LABEL_SNAPSHOT_RECORD_BYTES} bytes.`);
	if (reserved !== 0) throw new RangeError('label snapshot header reserved field must be zero.');
	if (recordCount > MAX_LABEL_BINDINGS)
		throw new RangeError(`label snapshot has more than ${MAX_LABEL_BINDINGS} records.`);
	if (
		snapshot.byteLength !==
		LABEL_SNAPSHOT_HEADER_BYTES + recordCount * LABEL_SNAPSHOT_RECORD_BYTES
	)
		throw new RangeError('label snapshot byte length does not match its record count.');
	const handles = new Set<number>();
	for (let i = 0; i < recordCount; i++) {
		const base = LABEL_SNAPSHOT_HEADER_BYTES + i * LABEL_SNAPSHOT_RECORD_BYTES;
		const handle = view.getUint32(base, true);
		if (handle === 0) throw new RangeError(`label record ${i} has handle 0.`);
		if (handles.has(handle)) throw new RangeError(`label record ${i} repeats handle ${handle}.`);
		handles.add(handle);
		const kind = view.getUint8(base + 4);
		const recordFlags = view.getUint8(base + 5);
		if (view.getUint16(base + 6, true) !== 0)
			throw new RangeError(`label record ${i} reserved field must be zero.`);
		if (kind !== LABEL_KIND_HIDDEN && kind !== LABEL_KIND_SCREEN && kind !== LABEL_KIND_3D)
			throw new RangeError(`label record ${i} has unknown kind ${kind}.`);
		if ((recordFlags & ~0x03) !== 0)
			throw new RangeError(`label record ${i} has invalid flags ${recordFlags}.`);
		if (kind === LABEL_KIND_HIDDEN) {
			if (recordFlags !== 0) throw new RangeError(`hidden label record ${i} must have zero flags.`);
			if (!allZero(view, base + 8, base + LABEL_SNAPSHOT_RECORD_BYTES))
				throw new RangeError(`hidden label record ${i} must have zero payload.`);
			continue;
		}
		if (kind === LABEL_KIND_SCREEN) {
			if ((recordFlags & LABEL_FLAG_MATRIX_VALID) !== 0)
				throw new RangeError(`screen label record ${i} must not set matrix valid.`);
			if (!finiteFloat(view, base + 8) || !finiteFloat(view, base + 12))
				throw new RangeError(`screen label record ${i} has a non-finite position.`);
			if (!allZero(view, base + 16, base + LABEL_SNAPSHOT_RECORD_BYTES))
				throw new RangeError(`screen label record ${i} has non-zero padding.`);
			continue;
		}
		if ((recordFlags & LABEL_FLAG_MATRIX_VALID) === 0)
			throw new RangeError(`3D label record ${i} must set matrix valid.`);
		for (let k = 0; k < 9; k++)
			if (!finiteFloat(view, base + 8 + k * 4))
				throw new RangeError(`3D label record ${i} has a non-finite matrix.`);
		if (!allZero(view, base + 44, base + LABEL_SNAPSHOT_RECORD_BYTES))
			throw new RangeError(`3D label record ${i} has non-zero padding.`);
	}
	return { viewToken, bindingEpoch, presentedFrame, recordCount };
}

/** Validates and decodes every record of one snapshot. */
export function parseLabelSnapshot(snapshot: ArrayBuffer): ParsedLabelSnapshot {
	const header = validateLabelSnapshot(snapshot);
	const view = new DataView(snapshot);
	const records: LabelSnapshotRecord[] = [];
	for (let i = 0; i < header.recordCount; i++) {
		const base = LABEL_SNAPSHOT_HEADER_BYTES + i * LABEL_SNAPSHOT_RECORD_BYTES;
		const handle = view.getUint32(base, true);
		const kind = view.getUint8(base + 4) as 0 | 1 | 2;
		const flags = view.getUint8(base + 5);
		if (kind === LABEL_KIND_HIDDEN) {
			records.push({ handle, kind, shown: false });
		} else if (kind === LABEL_KIND_SCREEN) {
			records.push({
				handle,
				kind,
				shown: (flags & LABEL_FLAG_SHOWN) !== 0,
				x: view.getFloat32(base + 8, true),
				y: view.getFloat32(base + 12, true),
			});
		} else {
			const matrix: number[] = [];
			for (let k = 0; k < 9; k++) matrix.push(view.getFloat32(base + 8 + k * 4, true));
			records.push({
				handle,
				kind,
				shown: (flags & LABEL_FLAG_SHOWN) !== 0,
				matrix,
			});
		}
	}
	return { header, records };
}

/**
 * Encodes full-state snapshots into one reusable scratch buffer. The caller begins a snapshot
 * with its header and record count, adds each record, and calls finish for the owned bytes. The
 * next begin overwrites the same buffer when the byte length is unchanged.
 */
export class LabelSnapshotWriter {
	private buffer = new ArrayBuffer(0);
	private view = new DataView(this.buffer);
	private recordCount = 0;
	private index = 0;
	private finished = false;

	/** Starts a snapshot with its header and expected record count. */
	begin(
		viewToken: number,
		bindingEpoch: number,
		presentedFrame: number,
		recordCount: number,
	): this {
		if (!Number.isInteger(recordCount) || recordCount < 0 || recordCount > MAX_LABEL_BINDINGS)
			throw new RangeError(`a label snapshot holds 0 to ${MAX_LABEL_BINDINGS} records.`);
		if (
			!Number.isInteger(viewToken) ||
			viewToken < 0 ||
			viewToken > 0xffff_ffff ||
			!Number.isInteger(bindingEpoch) ||
			bindingEpoch < 0 ||
			bindingEpoch > 0xffff_ffff ||
			!Number.isInteger(presentedFrame) ||
			presentedFrame < 0 ||
			presentedFrame > 0xffff_ffff
		) {
			throw new RangeError('a label snapshot header field is out of range.');
		}
		const bytes = LABEL_SNAPSHOT_HEADER_BYTES + recordCount * LABEL_SNAPSHOT_RECORD_BYTES;
		if (this.buffer.byteLength !== bytes) {
			this.buffer = new ArrayBuffer(bytes);
			this.view = new DataView(this.buffer);
		}
		new Uint8Array(this.buffer).fill(0);
		for (let i = 0; i < LABEL_SNAPSHOT_MAGIC.length; i++)
			this.view.setUint8(i, LABEL_SNAPSHOT_MAGIC[i] as number);
		this.view.setUint16(4, LABEL_SNAPSHOT_VERSION, true);
		this.view.setUint16(6, 0, true);
		this.view.setUint32(8, viewToken, true);
		this.view.setUint32(12, bindingEpoch, true);
		this.view.setUint32(16, presentedFrame, true);
		this.view.setUint32(20, recordCount, true);
		this.view.setUint32(24, LABEL_SNAPSHOT_RECORD_BYTES, true);
		this.view.setUint32(28, 0, true);
		this.recordCount = recordCount;
		this.index = 0;
		this.finished = false;
		return this;
	}

	/** Adds one hidden record. */
	hidden(handle: number): this {
		const base = this.nextRecord(handle, LABEL_KIND_HIDDEN, 0);
		if (base >= 0) this.view.setUint32(base, handle, true);
		return this;
	}

	/** Adds one shown screen-space record at `x`, `y` in scene CSS pixels. */
	screen(handle: number, x: number, y: number): this {
		const base = this.nextRecord(handle, LABEL_KIND_SCREEN, LABEL_FLAG_SHOWN);
		if (base < 0) return this;
		this.view.setUint32(base, handle, true);
		this.view.setFloat32(base + 8, finiteFloat32(x), true);
		this.view.setFloat32(base + 12, finiteFloat32(y), true);
		return this;
	}

	/** Adds one shown 3D record with a row-major 3x3 homography. */
	threeD(handle: number, h: ArrayLike<number>): this {
		if (h.length < 9) throw new RangeError('a 3D label homography needs nine values.');
		const base = this.nextRecord(handle, LABEL_KIND_3D, LABEL_FLAG_SHOWN | LABEL_FLAG_MATRIX_VALID);
		if (base < 0) return this;
		this.view.setUint32(base, handle, true);
		for (let k = 0; k < 9; k++)
			this.view.setFloat32(base + 8 + k * 4, finiteFloat32(Number(h[k])), true);
		return this;
	}

	/** Finishes and returns the scratch buffer; the next begin overwrites it. */
	finish(): ArrayBuffer {
		if (this.finished) throw new Error('the label snapshot has already finished.');
		if (this.index !== this.recordCount)
			throw new Error(`label snapshot wrote ${this.index} of ${this.recordCount} records.`);
		this.finished = true;
		return this.buffer;
	}

	private nextRecord(handle: number, kind: number, flags: number): number {
		if (this.finished) throw new Error('the label snapshot has already finished.');
		if (!Number.isInteger(handle) || handle <= 0 || handle > 0xffff_ffff)
			throw new RangeError('a label record needs a non-zero 32-bit handle.');
		if (this.index >= this.recordCount)
			throw new RangeError('too many label records for the snapshot header.');
		const base = LABEL_SNAPSHOT_HEADER_BYTES + this.index * LABEL_SNAPSHOT_RECORD_BYTES;
		this.index++;
		this.view.setUint8(base + 4, kind);
		this.view.setUint8(base + 5, flags);
		return base;
	}
}

/** Encodes one full snapshot from plain records. */
export function encodeLabelSnapshot(
	viewToken: number,
	bindingEpoch: number,
	presentedFrame: number,
	records: readonly LabelSnapshotRecord[],
	writer = new LabelSnapshotWriter(),
): ArrayBuffer {
	writer.begin(viewToken, bindingEpoch, presentedFrame, records.length);
	for (const record of records) {
		if (record.kind === LABEL_KIND_HIDDEN) writer.hidden(record.handle);
		else if (record.kind === LABEL_KIND_SCREEN) {
			if (record.x === undefined || record.y === undefined)
				throw new TypeError('a screen label record needs x and y.');
			writer.screen(record.handle, record.x, record.y);
		} else {
			if (record.matrix === undefined) throw new TypeError('a 3D label record needs a matrix.');
			writer.threeD(record.handle, record.matrix);
		}
	}
	return writer.finish();
}
