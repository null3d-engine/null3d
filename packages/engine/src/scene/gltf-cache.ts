// The cache of parsed glTF files, a namespace of the cache of derived data (derived-cache.ts).
// The glTF worker keeps each file's parsed data, its vertex arrays included, so a later load of
// the same file, on this visit or a later one, reads it back instead of parsing, converting the
// accessors and decoding its meshopt and Draco data. The images still decode: the worker makes an
// ImageBitmap from their bytes on every load, because a bitmap cannot be stored.
//
// An entry's key names every input that the parse depends on: the SHA-256 of the file's bytes, the
// hash of each buffer that the file names by address, in the order the file's buffers list them,
// and the file's address, the registered extension names and the decoded memory cap, which the
// parser reads too. The file's address is an input because the parsed data holds the absolute
// addresses of its images and buffers. So a cached entry never mixes two files, or one file read
// at two addresses.
//
// The namespace's version holds the engine's version and a layout constant. An engine upgrade
// therefore starts from no entries, even when its parser changes without a layout bump: a reader
// adds the version to the namespace, and the cache deletes the entries of another version. Bump the
// layout when the entry layout or the shape of the parsed data changes, so a development build
// that edits either starts clean without a release.
//
// The entry starts with a mark and a layout word, and holds the parsed tree in a tag-based format:
// null, undefined, a boolean, a number, a string, an array, an object and a typed array, each with
// its constructor kind. The tree is measured first, so the entry takes exactly the bytes it needs,
// and a large model's arrays are copied once. A decode that meets another mark or layout, a cut
// entry or an unknown tag is a miss.
//
// This module imports no engine module but types, so the worker that uses it holds no engine code.

import { utf8Encode } from '../host/services/text';
import type { DerivedCache } from './derived-cache';
import type { GltfData } from './gltf-parse';

/** The namespace of parsed glTF files in the cache of derived data. */
export const GLTF_CACHE_NAME = 'null3d-gltf-parse';

/**
 * The layout of an entry. A change to the format or to the shape of the parsed data bumps it, so
 * a development build starts clean.
 */
export const GLTF_CACHE_LAYOUT = 3;

/**
 * The namespace's version, from the engine's version and the layout. The version carries the
 * engine's version so that an engine upgrade starts with no entries, even when the parser changes
 * without a layout bump.
 */
export function gltfCacheVersion(engineVersion: string): string {
	return `${engineVersion}-${GLTF_CACHE_LAYOUT}`;
}

/** SHA-256. */
export type Digest = (data: BufferSource) => Promise<ArrayBuffer>;

/** SHA-256, where the page is a secure context that has it. */
export function browserDigest(): Digest | undefined {
	const subtle = globalThis.crypto?.subtle;
	return subtle && ((data) => subtle.digest('SHA-256', data));
}

const HEX = '0123456789abcdef';

/** Bytes as lowercase hex digits. */
function hexOf(bytes: Uint8Array): string {
	let out = '';
	for (const byte of bytes) out += HEX.charAt(byte >>> 4) + HEX.charAt(byte & 15);
	return out;
}

/** The SHA-256 of `bytes`, as lowercase hex digits. */
export async function sha256Hex(bytes: Uint8Array, digest: Digest): Promise<string> {
	return hexOf(new Uint8Array(await digest(bytes as Uint8Array<ArrayBuffer>)));
}

/** The inputs of a parsed file's key. */
export interface GltfKeyFacts {
	/** The SHA-256 of the file's bytes, as hex digits. */
	fileHash: string;
	/** The bytes of each buffer that the file names by address, by the buffer's index. */
	external: ReadonlyMap<number, Uint8Array>;
	/** The file's absolute address, which its parsed data holds for its images and buffers. */
	url: string;
	/** The extensions that the add-ons' handlers read, in the order the parser walks them. */
	extensions: readonly string[];
	/** The cap on what the file may decode to, in MiB, which its parse checks against. */
	decodedMemoryMiB?: number;
	/** True when the parse counts the triangles whose second coordinates have no area. */
	lightMapUv?: boolean;
}

/**
 * The cache's key of a parsed file: its hash, each external buffer's hash in buffer order, and a
 * hash of the address, the registered extension names in handler order, the decoded memory cap
 * and whether the parse counts collapsed light map coordinates. The parser keeps each handled
 * extension in the order of its list, so the order is an input.
 */
export async function gltfCacheKey(facts: GltfKeyFacts, digest: Digest): Promise<string> {
	const indexes = [...facts.external.keys()].sort((a, b) => a - b);
	const buffers = await Promise.all(
		indexes.map(async (index) => {
			const bytes = facts.external.get(index) as Uint8Array;
			return `${index}:${hexOf(new Uint8Array(await digest(bytes as Uint8Array<ArrayBuffer>)))}`;
		}),
	);
	const names = [...new Set(facts.extensions)];
	const rules = utf8Encode(
		JSON.stringify([facts.url, names, facts.decodedMemoryMiB ?? null, facts.lightMapUv === true]),
	);
	return `${facts.fileHash}/${buffers.join(',')}/${hexOf(new Uint8Array(await digest(rules)))}`;
}

/**
 * The key of a file whose bytes and buffers arrive apart: its own bytes, the bytes of each buffer
 * that it names by address, and the facts that its parse reads. A buffer that did not arrive
 * rejects, which the load treats as a miss.
 */
export interface GltfFileKeyFacts {
	file: Uint8Array;
	/** The address of each buffer that the file names, by the buffer's index. */
	external: ReadonlyMap<number, string>;
	/** The bytes of each buffer that arrived, by the buffer's index. */
	buffers: ReadonlyMap<number, Uint8Array>;
	url: string;
	extensions: readonly string[];
	decodedMemoryMiB?: number;
	/** True when the parse counts the triangles whose second coordinates have no area. */
	lightMapUv?: boolean;
}

/** The key of a file, from its bytes and the buffers that arrived for it. */
export async function gltfFileCacheKey(facts: GltfFileKeyFacts, digest: Digest): Promise<string> {
	const external = new Map<number, Uint8Array>();
	for (const index of facts.external.keys()) {
		const bytes = facts.buffers.get(index);
		if (!bytes) throw new Error(`buffer ${index} did not arrive`);
		external.set(index, bytes);
	}
	return gltfCacheKey(
		{
			fileHash: await sha256Hex(facts.file, digest),
			external,
			url: facts.url,
			extensions: facts.extensions,
			decodedMemoryMiB: facts.decodedMemoryMiB,
			lightMapUv: facts.lightMapUv,
		},
		digest,
	);
}

/**
 * The parsed data of a file, when the cache holds it under `key`, or from `parse` on a miss. A
 * failed read, a decode that refuses the entry and a failed write all count as a miss, so the load
 * proceeds as without the cache. The write starts after `parse` answers, and does not wait for it.
 */
export async function cachedGltfData(
	cache: DerivedCache | undefined,
	key: Promise<string | undefined> | string | undefined,
	parse: () => GltfData | Promise<GltfData>,
): Promise<GltfData> {
	if (!cache || key === undefined) return parse();
	let name: string | undefined;
	try {
		name = typeof key === 'string' ? key : await key;
	} catch {
		name = undefined;
	}
	if (name !== undefined) {
		let stored: Uint8Array | undefined;
		try {
			stored = await cache.get(name);
		} catch {
			stored = undefined;
		}
		if (stored !== undefined) {
			try {
				return decodeGltfData(stored);
			} catch {
				// A damaged or old entry: parse the file and write a fresh one.
			}
		}
		const data = await parse();
		try {
			void cache.put(name, encodeGltfData(data)).catch(() => {});
		} catch {
			// A tree that the format does not hold: the next load parses it again.
		}
		return data;
	}
	return parse();
}

/** The first word of every entry. */
const ENTRY_MARK = 0x4e334750;
/** The bytes before the tree: the mark and the layout, which is `GLTF_CACHE_LAYOUT`. */
const ENTRY_HEAD = 8;

const NULL = 0;
const FALSE = 1;
const TRUE = 2;
const NUMBER = 3;
const STRING = 4;
const ARRAY = 5;
const OBJECT = 6;
const TYPED_ARRAY = 7;
const UNDEFINED = 8;

/** One typed array kind: how to recognize it, and how to make it from its bytes. */
interface TypedKind {
	is(value: object): boolean;
	make(bytes: Uint8Array): object;
}

/** A fresh array buffer that holds exactly `bytes`. */
function ownBuffer(bytes: Uint8Array): ArrayBuffer {
	const copy = new Uint8Array(bytes.length);
	copy.set(bytes);
	return copy.buffer;
}

const TYPED_KINDS: readonly TypedKind[] = [
	{ is: (v) => v instanceof Int8Array, make: (b) => new Int8Array(ownBuffer(b)) },
	{ is: (v) => v instanceof Uint8Array, make: (b) => new Uint8Array(ownBuffer(b)) },
	{ is: (v) => v instanceof Uint8ClampedArray, make: (b) => new Uint8ClampedArray(ownBuffer(b)) },
	{ is: (v) => v instanceof Int16Array, make: (b) => new Int16Array(ownBuffer(b)) },
	{ is: (v) => v instanceof Uint16Array, make: (b) => new Uint16Array(ownBuffer(b)) },
	{ is: (v) => v instanceof Int32Array, make: (b) => new Int32Array(ownBuffer(b)) },
	{ is: (v) => v instanceof Uint32Array, make: (b) => new Uint32Array(ownBuffer(b)) },
	{ is: (v) => v instanceof Float32Array, make: (b) => new Float32Array(ownBuffer(b)) },
	{ is: (v) => v instanceof Float64Array, make: (b) => new Float64Array(ownBuffer(b)) },
	{
		is: (v) => typeof BigInt64Array === 'function' && v instanceof BigInt64Array,
		make: (b) => new BigInt64Array(ownBuffer(b)),
	},
	{
		is: (v) => typeof BigUint64Array === 'function' && v instanceof BigUint64Array,
		make: (b) => new BigUint64Array(ownBuffer(b)),
	},
];

/** True when `value` is a typed array, not another view such as a DataView. */
function isTypedArray(value: object): boolean {
	return ArrayBuffer.isView(value) && !(value instanceof DataView);
}

/** The kind's index in `TYPED_KINDS`, or a throw for a view that the format does not hold. */
function kindOf(value: object): number {
	const kind = TYPED_KINDS.findIndex((entry) => entry.is(value));
	if (kind < 0) throw new Error('the glTF cache holds no such typed array');
	return kind;
}

/** The bytes that `value` takes in an entry. */
function measure(value: unknown): number {
	if (value === null || value === undefined) return 1;
	switch (typeof value) {
		case 'boolean':
			return 1;
		case 'number':
			return 9;
		case 'string':
			return 5 + value.length * 2;
		case 'object': {
			if (Array.isArray(value)) {
				let size = 5;
				for (const item of value) size += measure(item);
				return size;
			}
			if (isTypedArray(value)) return 6 + (value as { byteLength: number }).byteLength;
			let size = 5;
			for (const [name, item] of Object.entries(value)) size += 4 + name.length * 2 + measure(item);
			return size;
		}
		default:
			throw new Error(`the glTF cache does not hold a ${typeof value}`);
	}
}

/** Writes a measured tree into an entry. */
class Writer {
	at: number;
	private readonly view: DataView;

	constructor(
		private readonly bytes: Uint8Array,
		start: number,
	) {
		this.at = start;
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	}

	private u8(value: number): void {
		this.bytes[this.at++] = value;
	}

	private u32(value: number): void {
		this.view.setUint32(this.at, value, true);
		this.at += 4;
	}

	private f64(value: number): void {
		this.view.setFloat64(this.at, value, true);
		this.at += 8;
	}

	private text(value: string): void {
		this.u32(value.length);
		for (let k = 0; k < value.length; k++) {
			this.view.setUint16(this.at, value.charCodeAt(k), true);
			this.at += 2;
		}
	}

	value(value: unknown): void {
		if (value === null) {
			this.u8(NULL);
			return;
		}
		if (value === undefined) {
			this.u8(UNDEFINED);
			return;
		}
		switch (typeof value) {
			case 'boolean':
				this.u8(value ? TRUE : FALSE);
				return;
			case 'number':
				this.u8(NUMBER);
				this.f64(value);
				return;
			case 'string':
				this.u8(STRING);
				this.text(value);
				return;
			case 'object': {
				if (Array.isArray(value)) {
					this.u8(ARRAY);
					this.u32(value.length);
					for (const item of value) this.value(item);
					return;
				}
				if (isTypedArray(value)) {
					const view = value as { buffer: ArrayBufferLike; byteOffset: number; byteLength: number };
					this.u8(TYPED_ARRAY);
					this.u8(kindOf(value));
					this.u32(view.byteLength);
					this.bytes.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength), this.at);
					this.at += view.byteLength;
					return;
				}
				const entries = Object.entries(value);
				this.u8(OBJECT);
				this.u32(entries.length);
				for (const [name, item] of entries) {
					this.text(name);
					this.value(item);
				}
				return;
			}
			default:
				throw new Error(`the glTF cache does not hold a ${typeof value}`);
		}
	}
}

/** Reads a measured tree from an entry. */
class Reader {
	at: number;
	private readonly view: DataView;

	constructor(
		private readonly bytes: Uint8Array,
		start: number,
	) {
		this.at = start;
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	}

	private u8(): number {
		if (this.at + 1 > this.bytes.byteLength) throw new Error('the glTF cache entry is cut short');
		return this.bytes[this.at++] as number;
	}

	private u32(): number {
		if (this.at + 4 > this.bytes.byteLength) throw new Error('the glTF cache entry is cut short');
		const value = this.view.getUint32(this.at, true);
		this.at += 4;
		return value;
	}

	private f64(): number {
		if (this.at + 8 > this.bytes.byteLength) throw new Error('the glTF cache entry is cut short');
		const value = this.view.getFloat64(this.at, true);
		this.at += 8;
		return value;
	}

	private bytesOf(length: number): Uint8Array {
		if (this.at + length > this.bytes.byteLength)
			throw new Error('the glTF cache entry is cut short');
		const view = this.bytes.subarray(this.at, this.at + length);
		this.at += length;
		return view;
	}

	private text(): string {
		const length = this.u32();
		const end = this.at + length * 2;
		if (end > this.bytes.byteLength) throw new Error('the glTF cache entry is cut short');
		let text = '';
		for (let at = this.at; at < end; at += 8192) {
			const stop = Math.min(end, at + 8192);
			const codes: number[] = [];
			for (let k = at; k < stop; k += 2) codes.push(this.view.getUint16(k, true));
			text += String.fromCharCode(...codes);
		}
		this.at = end;
		return text;
	}

	value(): unknown {
		switch (this.u8()) {
			case NULL:
				return null;
			case UNDEFINED:
				return undefined;
			case FALSE:
				return false;
			case TRUE:
				return true;
			case NUMBER:
				return this.f64();
			case STRING:
				return this.text();
			case ARRAY: {
				const length = this.u32();
				const out: unknown[] = [];
				for (let k = 0; k < length; k++) out.push(this.value());
				return out;
			}
			case OBJECT: {
				const length = this.u32();
				const out: Record<string, unknown> = {};
				for (let k = 0; k < length; k++) {
					const name = this.text();
					// A file's own names may be "__proto__", which an assignment would not keep.
					Object.defineProperty(out, name, {
						value: this.value(),
						enumerable: true,
						writable: true,
						configurable: true,
					});
				}
				return out;
			}
			case TYPED_ARRAY: {
				const kind = this.u8();
				const length = this.u32();
				const typed = TYPED_KINDS[kind];
				if (!typed) throw new Error('the glTF cache entry has an unknown typed array');
				return typed.make(this.bytesOf(length));
			}
			default:
				throw new Error('the glTF cache entry has an unknown value');
		}
	}
}

/**
 * The bytes of a parsed file, for the cache: a mark, the layout, then the tree with its typed
 * arrays. Throws for a value that the format does not hold.
 */
export function encodeGltfData(data: GltfData): Uint8Array {
	const bytes = new Uint8Array(ENTRY_HEAD + measure(data));
	const head = new DataView(bytes.buffer);
	head.setUint32(0, ENTRY_MARK, true);
	head.setUint32(4, GLTF_CACHE_LAYOUT, true);
	const writer = new Writer(bytes, ENTRY_HEAD);
	writer.value(data);
	return bytes;
}

/**
 * The parsed file that an entry holds. Throws for an entry of another mark or layout, a cut entry
 * and one that holds a value that the format does not know.
 */
export function decodeGltfData(bytes: Uint8Array): GltfData {
	if (bytes.byteLength < ENTRY_HEAD) throw new Error('the glTF cache entry is cut short');
	const head = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (head.getUint32(0, true) !== ENTRY_MARK)
		throw new Error('the glTF cache entry is not a parsed file');
	if (head.getUint32(4, true) !== GLTF_CACHE_LAYOUT)
		throw new Error('the glTF cache entry has another layout');
	const reader = new Reader(bytes, ENTRY_HEAD);
	const data = reader.value();
	if (reader.at !== bytes.byteLength) throw new Error('the glTF cache entry has trailing bytes');
	return data as GltfData;
}
