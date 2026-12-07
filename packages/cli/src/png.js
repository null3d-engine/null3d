// PNG files of RGBA8 images: the frames that the engine reads back in hold mode, and the reference
// images and diffs of image tests.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { decode, encode } from 'fast-png';

/** The most bytes of image data in each chunk of a file that the decoder takes. */
const DATA_PIECE = 65536;

/**
 * The longest side of an image that the tools decode: browsers' largest canvas, which the engine's
 * own image readers keep to as well.
 */
export const MAX_IMAGE_SIDE = 16384;

/** The most bytes that deflate makes from one byte of compressed data. */
const DEFLATE_MOST_RATIO = 1032;

/** The channels of each PNG color type: gray, RGB, palette, gray with alpha, and RGBA. */
const PNG_CHANNELS = /** @type {Record<number, number>} */ ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 });

/**
 * The same PNG file with its image data as stored deflate blocks, which hold the rows as they are,
 * in chunks of at most 64 KiB. fast-png's inflater checks its output room only at the start of a
 * block and before each copy of earlier bytes, so a block with a long run of literal bytes, as some
 * encoders write, loses the bytes past that room, and the image decodes with wrong rows or not at
 * all. A stored block's bytes are copied with room checked first.
 *
 * @param {Uint8Array} bytes
 * @param {Uint8Array} rows The image data inflated: each row's filter byte and its pixels.
 * @returns {Uint8Array}
 */
export function storedImageData(bytes, rows) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const stored = deflateSync(rows, { level: 0 });
	/** @type {Uint8Array[]} */
	const parts = [bytes.subarray(0, 8)];
	let written = false;
	for (let at = 8; at + 12 <= bytes.length; at += 12 + view.getUint32(at)) {
		const end = at + 12 + view.getUint32(at);
		if (view.getUint32(at + 4) !== 0x49444154) parts.push(bytes.subarray(at, end));
		else if (!written) {
			written = true;
			for (let from = 0; from < stored.length; from += DATA_PIECE) {
				const piece = stored.subarray(from, Math.min(stored.length, from + DATA_PIECE));
				const chunk = new Uint8Array(piece.length + 12);
				const out = new DataView(chunk.buffer);
				out.setUint32(0, piece.length);
				out.setUint32(4, 0x49444154);
				chunk.set(piece, 8);
				out.setUint32(8 + piece.length, crc32(chunk.subarray(4, 8 + piece.length)));
				parts.push(chunk);
			}
		}
	}
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

/**
 * Decodes a PNG file with fast-png. The image data inflates here first, and fast-png takes it as
 * stored blocks, so that every row decodes right.
 *
 * @param {Uint8Array} bytes
 * @returns {import('fast-png').DecodedPng}
 */
export function decodePngFile(bytes) {
	const rows = inflatedRows(bytes);
	try {
		return decode(storedImageData(bytes, rows));
	} catch (error) {
		throw new Error(
			`the PNG file is damaged or cut short (${error instanceof Error ? error.message : String(error)}); save or download it again`,
		);
	}
}

/** The passes of an interlaced PNG image: each one's first column and row, and its steps. */
const ADAM7 = [
	[0, 0, 8, 8],
	[4, 0, 8, 8],
	[0, 4, 4, 8],
	[2, 0, 4, 4],
	[0, 2, 2, 4],
	[1, 0, 2, 2],
	[0, 1, 1, 2],
];

/**
 * The bytes of a PNG image's rows after inflation: each row's filter byte and its pixels, for
 * every pass of an interlaced image.
 *
 * @param {number} width
 * @param {number} height
 * @param {number} pixelBits
 * @param {boolean} interlaced
 */
function plainBytes(width, height, pixelBits, interlaced) {
	const rows = (/** @type {number} */ w, /** @type {number} */ h) =>
		w > 0 && h > 0 ? h * (1 + Math.ceil((w * pixelBits) / 8)) : 0;
	if (!interlaced) return rows(width, height);
	return ADAM7.reduce(
		(sum, [x, y, dx, dy]) =>
			sum +
			rows(
				Math.ceil((width - /** @type {number} */ (x)) / /** @type {number} */ (dx)),
				Math.ceil((height - /** @type {number} */ (y)) / /** @type {number} */ (dy)),
			),
		0,
	);
}

/**
 * The image data of a PNG file, inflated: the bytes of the header's rows. Throws for a file that
 * the decoder must not take: no header chunk as its first chunk, an image larger than the tools
 * decode, or image data that does not inflate to the bytes of the header's rows. The decoder makes
 * the image's array from the header, so a small file could otherwise ask for gigabytes. The image
 * data never inflates past the rows' bytes.
 *
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
function inflatedRows(bytes) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	/** @type {Uint8Array[]} */
	const data = [];
	let headers = 0;
	for (let at = 8; at + 12 <= bytes.length; at += 12 + view.getUint32(at)) {
		const type = view.getUint32(at + 4);
		if (type === 0x49484452) headers++;
		if (type === 0x49484452 && at !== 8)
			throw new Error('the PNG file has a header chunk after its first chunk');
		if (type === 0x49444154)
			data.push(bytes.subarray(at + 8, Math.min(bytes.length, at + 8 + view.getUint32(at))));
	}
	if (headers !== 1 || bytes.length < 33) throw new Error('the PNG file has no header chunk');
	const [width, height] = [view.getUint32(16), view.getUint32(20)];
	if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE)
		throw new Error(
			`the PNG file gives ${width} x ${height} pixels, larger than the ${MAX_IMAGE_SIDE} a side that the tools decode`,
		);
	const pixelBits = (bytes[24] ?? 8) * (PNG_CHANNELS[bytes[25] ?? 6] ?? 4);
	const plain = plainBytes(width, height, pixelBits, bytes[28] === 1);
	const compressed = data.reduce((sum, part) => sum + part.length, 0);
	const broken = `the PNG file gives ${width} x ${height} pixels, and its ${compressed} bytes of image data do not hold them; save or download it again`;
	if (plain > DEFLATE_MOST_RATIO * compressed) throw new Error(broken);
	let inflated;
	try {
		inflated = inflateSync(Buffer.concat(data), { maxOutputLength: Math.max(1, plain) });
	} catch {
		throw new Error(broken);
	}
	if (inflated.length < plain) throw new Error(broken);
	return inflated;
}

/**
 * RGBA8 pixels, rows tightly packed, top row first.
 *
 * @typedef {object} RgbaImage
 * @property {number} width
 * @property {number} height
 * @property {Uint8Array} data
 */

/**
 * An image as a PNG file's bytes.
 *
 * @param {RgbaImage} image
 * @returns {Uint8Array}
 */
export function encodePng({ width, height, data }) {
	return encode({ width, height, data, channels: 4, depth: 8 });
}

/**
 * Writes an image as a PNG file, and makes the file's folder when it is missing.
 *
 * @param {string} path
 * @param {RgbaImage} image
 */
export function writePng(path, image) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, encodePng(image));
}

/**
 * Decodes a PNG file's bytes as 8-bit RGBA pixels, and throws for any other kind of PNG.
 *
 * @param {Uint8Array} bytes
 * @param {string} name The file's name, for the error.
 * @returns {RgbaImage}
 */
export function decodePng(bytes, name) {
	const { width, height, data, channels } = decodePngFile(bytes);
	if (channels !== 4 || !(data instanceof Uint8Array))
		throw new Error(`${name} is not an 8-bit RGBA image`);
	return { width, height, data };
}

/**
 * Decodes a PNG file's bytes as 8-bit RGBA pixels, widening a grey, grey-alpha or RGB image. A
 * browser's screenshot is often RGB, which `decodePng` refuses. Throws for any deeper image.
 *
 * @param {Uint8Array} bytes
 * @param {string} name The file's name, for the error.
 * @returns {RgbaImage}
 */
export function decodePngRgba(bytes, name) {
	const { width, height, data, channels, depth } = decodePngFile(bytes);
	if (depth !== 8 || !(data instanceof Uint8Array) || channels < 1 || channels > 4)
		throw new Error(`${name} is not an 8-bit image`);
	if (channels === 4) return { width, height, data };
	const pixels = width * height;
	const wide = new Uint8Array(pixels * 4);
	for (let i = 0; i < pixels; i++) {
		const from = i * channels;
		const to = i * 4;
		const grey = channels < 3;
		const first = data[from] ?? 0;
		const second = data[from + 1] ?? 0;
		const third = data[from + 2] ?? 0;
		wide[to] = first;
		wide[to + 1] = grey ? first : second;
		wide[to + 2] = grey ? first : third;
		wide[to + 3] = channels === 2 ? second : 255;
	}
	return { width, height, data: wide };
}

/**
 * Reads a PNG file of 8-bit RGBA pixels, and throws for any other kind of PNG.
 *
 * @param {string} path
 * @returns {RgbaImage}
 */
export function readPng(path) {
	return decodePng(readFileSync(path), path);
}
