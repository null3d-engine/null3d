// Reads a glTF file's images, and writes the file again with new bytes for some of them and every
// other byte kept. A binary glTF file keeps the bytes of each buffer view in their order, and only
// the views of the new images change their contents; the views after them move by whole steps of
// four bytes, so every accessor keeps its alignment. The JSON changes only in the offsets and
// lengths that the moves change, and in the address of an image held as a data address. Node
// names, accessors, texture coordinate sets and vertex order stay as they are. Nothing passes
// through a glTF library's writer, which would write the meshes, the extensions and the buffers
// its own way.
import { readFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';

/**
 * A glTF file as it is on disk.
 *
 * @typedef {object} GltfFile
 * @property {string} path
 * @property {'glb' | 'gltf'} format
 * @property {any} json The parsed JSON.
 * @property {Uint8Array} source The file's bytes.
 * @property {Uint8Array | undefined} bin The data of a binary file's BIN chunk, padding included.
 * @property {Uint8Array} rest The bytes of a binary file's chunks after its BIN chunk.
 * @property {Map<number, Uint8Array>} buffers The buffers read so far, by index.
 */

/**
 * Where an image's bytes live: in a buffer view, in a data address, or in a file of its own,
 * named by its address from the model.
 *
 * @typedef {{ in: 'view', view: number } | { in: 'data' } | { in: 'file', uri: string }} ImagePlace
 */

/** The magic number of a binary glTF file, `glTF`. */
const GLB_MAGIC = 0x46546c67;

/** The type of a binary glTF file's JSON chunk, `JSON`. */
const CHUNK_JSON = 0x4e4f534a;

/** The type of a binary glTF file's binary chunk, `BIN`. */
const CHUNK_BIN = 0x004e4942;

/**
 * The step of every move of the data after a new image: accessors and the compressed views of
 * meshopt's extensions start at multiples of four bytes.
 */
const ALIGN = 4;

/**
 * The names of meshopt's extension, newer first, whose buffer views point at compressed data of
 * their own.
 */
export const MESHOPT = /** @type {const} */ ([
	'KHR_meshopt_compression',
	'EXT_meshopt_compression',
]);

/** The image types by the extensions of their file names. */
const IMAGE_TYPES = new Map([
	['.png', 'image/png'],
	['.jpg', 'image/jpeg'],
	['.jpeg', 'image/jpeg'],
	['.ktx2', 'image/ktx2'],
	['.webp', 'image/webp'],
]);

/**
 * Reads a `.glb` or `.gltf` file. Throws when a binary file's chunks do not add up.
 *
 * @param {string} path
 * @returns {GltfFile}
 */
export function readGltfFile(path) {
	const source = new Uint8Array(readFileSync(path));
	if (extname(path).toLowerCase() === '.gltf')
		return {
			path,
			format: 'gltf',
			json: JSON.parse(new TextDecoder().decode(source)),
			source,
			bin: undefined,
			rest: new Uint8Array(0),
			buffers: new Map(),
		};
	const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
	const damaged = 'its binary glTF chunks do not add up';
	if (source.byteLength < 20 || view.getUint32(0, true) !== GLB_MAGIC) throw new Error(damaged);
	const jsonLength = view.getUint32(12, true);
	if (view.getUint32(16, true) !== CHUNK_JSON || 20 + jsonLength > source.byteLength)
		throw new Error(damaged);
	const json = JSON.parse(new TextDecoder().decode(source.subarray(20, 20 + jsonLength)));
	let at = 20 + jsonLength;
	let bin;
	if (at + 8 <= source.byteLength && view.getUint32(at + 4, true) === CHUNK_BIN) {
		const length = view.getUint32(at, true);
		if (at + 8 + length > source.byteLength) throw new Error(damaged);
		bin = source.subarray(at + 8, at + 8 + length);
		at += 8 + length;
	}
	return { path, format: 'glb', json, source, bin, rest: source.subarray(at), buffers: new Map() };
}

/**
 * The bytes of a data address.
 *
 * @param {string} uri
 */
const dataBytes = (uri) => new Uint8Array(Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64'));

/**
 * The bytes of a buffer: a binary file's BIN chunk, a data address, or a file beside the model.
 *
 * @param {GltfFile} file
 * @param {number} index
 * @returns {Uint8Array}
 */
function bufferBytes(file, index) {
	const kept = file.buffers.get(index);
	if (kept) return kept;
	const uri = file.json.buffers?.[index]?.uri;
	let bytes;
	if (uri === undefined) {
		if (file.format !== 'glb' || index !== 0 || !file.bin)
			throw new Error(`buffer ${index} has no data`);
		bytes = file.bin;
	} else if (uri.startsWith('data:')) bytes = dataBytes(uri);
	else bytes = new Uint8Array(readFileSync(resolve(dirname(file.path), decodeURIComponent(uri))));
	file.buffers.set(index, bytes);
	return bytes;
}

/**
 * The places in buffer `index` that the JSON points at: each buffer view's bytes, and each meshopt
 * view's compressed bytes.
 *
 * @param {any} json
 * @param {number} index
 * @returns {{ owner: any, view?: number, start: number, end: number }[]}
 */
function bufferRanges(json, index) {
	/** @type {{ owner: any, view?: number, start: number, end: number }[]} */
	const ranges = [];
	(json.bufferViews ?? []).forEach((/** @type {any} */ view, /** @type {number} */ v) => {
		if (view.buffer === index) {
			const start = view.byteOffset ?? 0;
			ranges.push({ owner: view, view: v, start, end: start + view.byteLength });
		}
		for (const name of MESHOPT) {
			const meshopt = view.extensions?.[name];
			if (meshopt?.buffer !== index) continue;
			const start = meshopt.byteOffset ?? 0;
			ranges.push({ owner: meshopt, start, end: start + meshopt.byteLength });
		}
	});
	return ranges;
}

/**
 * Where an image's bytes live.
 *
 * @param {any} json
 * @param {number} index
 * @returns {ImagePlace}
 */
function placeOf(json, index) {
	const image = json.images[index];
	if (image.bufferView !== undefined) return { in: 'view', view: image.bufferView };
	const uri = /** @type {string} */ (image.uri ?? '');
	return uri.startsWith('data:') ? { in: 'data' } : { in: 'file', uri: decodeURIComponent(uri) };
}

/**
 * The type of an image: its own `mimeType`, or the type that its data address or its file name
 * gives.
 *
 * @param {any} image
 * @returns {string}
 */
function typeOf(image) {
	if (image.mimeType) return image.mimeType;
	const uri = /** @type {string} */ (image.uri ?? '');
	if (uri.startsWith('data:')) return /^data:([^;,]*)/.exec(uri)?.[1] ?? '';
	return IMAGE_TYPES.get(extname(decodeURIComponent(uri)).toLowerCase()) ?? '';
}

/**
 * An image's bytes, its type and where they live, and why the tool cannot write it again when it
 * cannot: its buffer view shares bytes with other data.
 *
 * @param {GltfFile} file
 * @param {number} index
 * @returns {{ bytes: Uint8Array, mimeType: string, place: ImagePlace, fixed?: string }}
 */
export function imageOf(file, index) {
	const image = file.json.images[index];
	const place = placeOf(file.json, index);
	const mimeType = typeOf(image);
	if (place.in === 'data') return { bytes: dataBytes(image.uri), mimeType, place };
	if (place.in === 'file')
		return {
			bytes: new Uint8Array(readFileSync(resolve(dirname(file.path), place.uri))),
			mimeType,
			place,
		};
	const view = file.json.bufferViews[place.view];
	const start = view.byteOffset ?? 0;
	const end = start + view.byteLength;
	const shared = bufferRanges(file.json, view.buffer).some(
		(range) => range.view !== place.view && range.start < end && range.end > start,
	);
	return {
		bytes: bufferBytes(file, view.buffer).subarray(start, end),
		mimeType,
		place,
		...(shared && { fixed: 'its buffer view shares bytes with other data' }),
	};
}

/**
 * A buffer with new bytes for some of its views, and every other byte kept. The data after each
 * new view moves by a multiple of four bytes, which zero bytes after the view make up. The views
 * and the meshopt views of the JSON take their new offsets and lengths, and the buffer its new
 * length.
 *
 * @param {any} json The JSON to update.
 * @param {number} index The buffer.
 * @param {Uint8Array} data The buffer's bytes.
 * @param {Map<number, Uint8Array>} views New bytes by buffer view.
 * @returns {Uint8Array}
 */
function spliceBuffer(json, index, data, views) {
	const ranges = bufferRanges(json, index);
	const replaced = ranges
		.filter((range) => range.view !== undefined && views.has(range.view))
		.sort((a, b) => a.start - b.start);
	/** @type {Uint8Array[]} */
	const parts = [];
	/** Each new view's range, and the move of the data after it, all new views before it added. */
	const moves = replaced.map(() => ({ end: 0, shift: 0 }));
	let cursor = 0;
	let shift = 0;
	replaced.forEach((range, k) => {
		const bytes = /** @type {Uint8Array} */ (views.get(/** @type {number} */ (range.view)));
		const change = bytes.byteLength - (range.end - range.start);
		const fill = ((-change % ALIGN) + ALIGN) % ALIGN;
		parts.push(data.subarray(cursor, range.start), bytes, new Uint8Array(fill));
		shift += change + fill;
		moves[k] = { end: range.end, shift };
		cursor = range.end;
	});
	parts.push(data.subarray(cursor));
	for (const range of ranges) {
		let by = 0;
		for (const move of moves) if (move.end <= range.start) by = move.shift;
		const own = range.view !== undefined ? views.get(range.view) : undefined;
		if (by !== 0) range.owner.byteOffset = range.start + by;
		if (own) range.owner.byteLength = own.byteLength;
	}
	json.buffers[index].byteLength += shift;
	return joined(parts);
}

/**
 * Byte arrays one after another in one array.
 *
 * @param {Uint8Array[]} parts
 */
function joined(parts) {
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.byteLength;
	}
	return out;
}

/**
 * A data address of bytes of a type.
 *
 * @param {string} mimeType
 * @param {Uint8Array} bytes
 */
const dataUri = (mimeType, bytes) =>
	`data:${mimeType};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}`;

/**
 * Bytes of a chunk's data with the padding that the format asks for after it.
 *
 * @param {Uint8Array} data
 * @param {number} pad The byte that fills the padding: a space after JSON, zero after binary data.
 */
function padded(data, pad) {
	const length = Math.ceil(data.byteLength / 4) * 4;
	if (length === data.byteLength) return data;
	const out = new Uint8Array(length).fill(pad);
	out.set(data);
	return out;
}

/**
 * A binary glTF file of a JSON, a BIN chunk's data and the chunks that followed it.
 *
 * @param {any} json
 * @param {Uint8Array | undefined} bin
 * @param {Uint8Array} rest
 */
export function glbBytes(json, bin, rest) {
	const text = padded(new TextEncoder().encode(JSON.stringify(json)), 0x20);
	const data = bin && padded(bin, 0);
	const length = 12 + 8 + text.byteLength + (data ? 8 + data.byteLength : 0) + rest.byteLength;
	const out = new Uint8Array(length);
	const view = new DataView(out.buffer);
	view.setUint32(0, GLB_MAGIC, true);
	view.setUint32(4, 2, true);
	view.setUint32(8, length, true);
	view.setUint32(12, text.byteLength, true);
	view.setUint32(16, CHUNK_JSON, true);
	out.set(text, 20);
	let at = 20 + text.byteLength;
	if (data) {
		view.setUint32(at, data.byteLength, true);
		view.setUint32(at + 4, CHUNK_BIN, true);
		out.set(data, at + 8);
		at += 8 + data.byteLength;
	}
	out.set(rest, at);
	return out;
}

/**
 * The indent of a JSON text's first indented line, so a `.gltf` file that changes keeps its
 * layout, or none for JSON on one line.
 *
 * @param {Uint8Array} source
 */
function indentOf(source) {
	const text = new TextDecoder().decode(source.subarray(0, 4096));
	return /\n([ \t]+)\S/.exec(text)?.[1] ?? '';
}

/**
 * The file with new bytes for some of its images, and every other byte kept. An image in a
 * buffer view takes its new bytes there, an image in a data address takes a new address, and an
 * image in a file of its own comes back as a file to write. A buffer of a file of its own that
 * holds a new image comes back as a file to write too. A file whose images all keep their bytes
 * comes back as it was.
 *
 * @param {GltfFile} file
 * @param {Map<number, Uint8Array>} images New bytes by image index.
 * @returns {{ model: Uint8Array, files: Map<string, Uint8Array> }} The model file's bytes, and the
 *   other files to write by their paths from the model's folder.
 */
export function patchGltf(file, images) {
	/** @type {Map<string, Uint8Array>} */
	const files = new Map();
	if (images.size === 0) return { model: file.source, files };
	const json = structuredClone(file.json);
	let changed = false;
	let bin = file.bin;
	/** @type {Map<number, Map<number, Uint8Array>>} */
	const byBuffer = new Map();
	for (const [index, bytes] of images) {
		const image = json.images[index];
		const place = placeOf(json, index);
		if (place.in === 'file') files.set(place.uri, bytes);
		else if (place.in === 'data') {
			image.uri = dataUri(typeOf(image), bytes);
			changed = true;
		} else {
			const buffer = json.bufferViews[place.view].buffer;
			const views = byBuffer.get(buffer) ?? new Map();
			byBuffer.set(buffer, views);
			views.set(place.view, bytes);
		}
	}
	for (const [index, views] of byBuffer) {
		const data = spliceBuffer(json, index, bufferBytes(file, index), views);
		changed = true;
		const uri = file.json.buffers[index].uri;
		if (uri === undefined) bin = data;
		else if (uri.startsWith('data:'))
			json.buffers[index].uri = dataUri(
				'application/octet-stream',
				data.subarray(0, json.buffers[index].byteLength),
			);
		else files.set(decodeURIComponent(uri), data);
	}
	if (!changed) return { model: file.source, files };
	if (file.format === 'glb') return { model: glbBytes(json, bin, file.rest), files };
	const text = JSON.stringify(json, null, indentOf(file.source));
	return { model: new TextEncoder().encode(text), files };
}
