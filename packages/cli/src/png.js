// PNG files of RGBA8 images: the frames that the engine reads back in hold mode, and the reference
// images and diffs of image tests.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { encode } from 'fast-png';

/**
 * The longest side of an image that the tools decode: browsers' largest canvas, which the engine's
 * own image readers keep to as well.
 */
export const MAX_IMAGE_SIDE = 16384;

/** The most bytes that deflate makes from one byte of compressed data. */
const DEFLATE_MOST_RATIO = 1032;

/** The channels of each PNG color type: gray, RGB, palette, gray with alpha, and RGBA. */
const PNG_CHANNELS = /** @type {Record<number, number>} */ ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 });

/** The bits of a sample that each PNG color type allows. */
const SAMPLE_BITS = /** @type {Record<number, number[]>} */ ({
	0: [1, 2, 4, 8, 16],
	2: [8, 16],
	3: [1, 2, 4, 8],
	4: [8, 16],
	6: [8, 16],
});

/** The first bytes of every PNG file. */
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The color type of an image whose texels index a palette. */
const INDEXED = 3;

/**
 * A PNG image as its file stores it: the samples of each texel in turn, rows top first. Samples of
 * 8 bits are bytes and samples of 16 bits are 16-bit integers. Samples of fewer bits stay packed,
 * high bits first, and each row starts on a new byte.
 *
 * @typedef {object} PngImage
 * @property {number} width
 * @property {number} height
 * @property {1 | 2 | 4 | 8 | 16} depth The bits of each sample.
 * @property {number} channels The samples of each texel: 1 for gray or a palette index, 2 for gray
 *   and alpha, 3 for RGB and 4 for RGBA.
 * @property {Uint8Array | Uint16Array} data
 * @property {number[][]} [palette] Each palette color's red, green and blue, for an image of palette
 *   indices. Each color has its alpha as well when the file gives alphas.
 * @property {Uint16Array} [transparency] The gray value, or the red, green and blue, that marks a
 *   transparent texel of a gray or RGB image.
 */

/**
 * The parts of a PNG file that its image needs.
 *
 * @typedef {object} PngParts
 * @property {number} width
 * @property {number} height
 * @property {1 | 2 | 4 | 8 | 16} depth
 * @property {number} type The color type.
 * @property {number} channels
 * @property {boolean} interlaced
 * @property {Uint8Array[]} data The image data chunks' contents, in order.
 * @property {Uint8Array} [palette] The palette chunk's contents.
 * @property {Uint8Array} [alphas] The transparency chunk's contents.
 */

/**
 * The byte of an array at an index that the caller knows lies inside it.
 *
 * @param {Uint8Array} bytes
 * @param {number} i
 */
const byteAt = (bytes, i) => /** @type {number} */ (bytes[i]);

/** @param {string} reason */
const damaged = (reason) =>
	new Error(`the PNG file is damaged or cut short (${reason}); save or download it again`);

/**
 * Reads the chunks of a PNG file up to its end chunk. Throws for a file that the decoder must not
 * take: no header chunk as its first chunk, a header that no PNG decoder reads, or an image larger
 * than the tools decode.
 *
 * @param {Uint8Array} bytes
 * @returns {PngParts}
 */
function pngParts(bytes) {
	if (bytes.length < 8 || SIGNATURE.some((value, i) => bytes[i] !== value))
		throw damaged('it does not start as a PNG file does');
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	/** @type {Uint8Array[]} */
	const data = [];
	/** @type {Uint8Array | undefined} */
	let palette;
	/** @type {Uint8Array | undefined} */
	let alphas;
	let headers = 0;
	for (let at = 8; at + 12 <= bytes.length; at += 12 + view.getUint32(at)) {
		const type = view.getUint32(at + 4);
		const body = bytes.subarray(at + 8, Math.min(bytes.length, at + 8 + view.getUint32(at)));
		if (type === 0x49484452) headers++;
		if (type === 0x49484452 && at !== 8)
			throw new Error('the PNG file has a header chunk after its first chunk');
		if (type === 0x49444154) data.push(body);
		else if (type === 0x504c5445) palette = body;
		else if (type === 0x74524e53) alphas = body;
		else if (type === 0x49454e44) break;
	}
	if (headers !== 1 || bytes.length < 33) throw new Error('the PNG file has no header chunk');
	const [width, height] = [view.getUint32(16), view.getUint32(20)];
	if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE)
		throw new Error(
			`the PNG file gives ${width} x ${height} pixels, larger than the ${MAX_IMAGE_SIDE} a side that the tools decode`,
		);
	const depth = /** @type {1 | 2 | 4 | 8 | 16} */ (bytes[24] ?? 0);
	const type = bytes[25] ?? 0;
	const channels = PNG_CHANNELS[type];
	if (
		!SAMPLE_BITS[type]?.includes(depth) ||
		channels === undefined ||
		bytes[26] !== 0 ||
		bytes[27] !== 0
	)
		throw damaged(`its header gives color type ${type} at ${depth} bits, a form no PNG holds`);
	if (bytes[28] !== 0 && bytes[28] !== 1)
		throw damaged(`its header gives interlace method ${bytes[28]}, which no PNG uses`);
	if (type === INDEXED && !palette) throw damaged('it holds palette indices and no palette');
	return {
		width,
		height,
		depth,
		type,
		channels,
		interlaced: bytes[28] === 1,
		data,
		...(palette && { palette }),
		...(alphas && { alphas }),
	};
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
 * The columns and rows of each pass of an image, one pass for an image that is not interlaced.
 *
 * @param {PngParts} png
 * @returns {{ x: number, y: number, dx: number, dy: number, width: number, height: number }[]}
 */
function passesOf({ width, height, interlaced }) {
	if (!interlaced) return [{ x: 0, y: 0, dx: 1, dy: 1, width, height }];
	return ADAM7.map(([x = 0, y = 0, dx = 1, dy = 1]) => ({
		x,
		y,
		dx,
		dy,
		width: Math.max(0, Math.ceil((width - x) / dx)),
		height: Math.max(0, Math.ceil((height - y) / dy)),
	}));
}

/**
 * The bytes of a row of a PNG image after its filter byte.
 *
 * @param {number} width
 * @param {number} pixelBits
 */
const rowBytes = (width, pixelBits) => Math.ceil((width * pixelBits) / 8);

/**
 * The image data of a PNG file, inflated: each row's filter byte and its pixels, for every pass of
 * an interlaced image. Throws for image data that does not inflate to the bytes of the header's
 * rows. The decoder makes the image's array from the header, so a small file could otherwise ask
 * for gigabytes. The image data never inflates past the rows' bytes.
 *
 * @param {PngParts} png
 * @returns {Uint8Array}
 */
function inflatedRows(png) {
	const pixelBits = png.depth * png.channels;
	const plain = passesOf(png).reduce(
		(sum, pass) => sum + (pass.width > 0 ? pass.height * (1 + rowBytes(pass.width, pixelBits)) : 0),
		0,
	);
	const compressed = png.data.reduce((sum, part) => sum + part.length, 0);
	const broken = `the PNG file gives ${png.width} x ${png.height} pixels, and its ${compressed} bytes of image data do not hold them; save or download it again`;
	if (plain > DEFLATE_MOST_RATIO * compressed) throw new Error(broken);
	let inflated;
	try {
		const data = png.data.length === 1 ? png.data[0] : Buffer.concat(png.data);
		inflated = inflateSync(/** @type {Uint8Array} */ (data), {
			maxOutputLength: Math.max(1, plain),
		});
	} catch {
		throw new Error(broken);
	}
	if (inflated.length < plain) throw new Error(broken);
	return inflated;
}

/**
 * The neighbour byte that PNG's Paeth filter reads: the one nearest to left plus above less corner.
 *
 * @param {number} left
 * @param {number} above
 * @param {number} corner
 */
function paeth(left, above, corner) {
	const p = left + above - corner;
	const pa = Math.abs(p - left);
	const pb = Math.abs(p - above);
	const pc = Math.abs(p - corner);
	return pa <= pb && pa <= pc ? left : pb <= pc ? above : corner;
}

/**
 * Undoes the filters of the rows of one pass in place, and packs the rows together at the pass's
 * start, without their filter bytes. Each byte reads the bytes before it in its row and the row
 * above, which the loop has already undone, and a packed row ends before the next row's bytes.
 *
 * @param {Uint8Array} bytes
 * @param {number} from Where the pass's first filter byte lies.
 * @param {number} rows
 * @param {number} size The bytes of each row after its filter byte.
 * @param {number} step The bytes of a texel, at least 1: the distance that the filters read back.
 */
function unfilter(bytes, from, rows, size, step) {
	const at = (/** @type {number} */ i) => byteAt(bytes, i);
	for (let y = 0; y < rows; y++) {
		const read = from + y * (size + 1) + 1;
		const write = from + y * size;
		const up = write - size;
		const filter = at(read - 1);
		if (filter === 0 || (filter === 2 && y === 0)) bytes.copyWithin(write, read, read + size);
		else if (filter === 1)
			for (let i = 0; i < size; i++)
				bytes[write + i] = at(read + i) + (i < step ? 0 : at(write + i - step));
		else if (filter === 2)
			for (let i = 0; i < size; i++) bytes[write + i] = at(read + i) + at(up + i);
		else if (filter === 3)
			for (let i = 0; i < size; i++) {
				const left = i < step ? 0 : at(write + i - step);
				const above = y === 0 ? 0 : at(up + i);
				bytes[write + i] = at(read + i) + ((left + above) >> 1);
			}
		else if (filter === 4)
			for (let i = 0; i < size; i++) {
				const left = i < step ? 0 : at(write + i - step);
				const above = y === 0 ? 0 : at(up + i);
				const corner = y === 0 || i < step ? 0 : at(up + i - step);
				bytes[write + i] = at(read + i) + paeth(left, above, corner);
			}
		else throw damaged(`a row gives filter type ${filter}, which no PNG uses`);
	}
}

/**
 * The samples of a PNG file's image, with its rows' filters undone. A file that is not interlaced
 * keeps its samples in the inflated bytes, packed to their start. The passes of an interlaced one
 * take their places in an image of their own.
 *
 * @param {Uint8Array} bytes The inflated image data.
 * @param {PngParts} png
 * @returns {Uint8Array}
 */
function samples(bytes, png) {
	const pixelBits = png.depth * png.channels;
	const step = Math.max(1, pixelBits >> 3);
	const line = rowBytes(png.width, pixelBits);
	if (!png.interlaced) {
		unfilter(bytes, 0, png.height, line, step);
		return bytes.subarray(0, png.height * line);
	}
	const image = new Uint8Array(png.height * line);
	const mask = (1 << pixelBits) - 1;
	let from = 0;
	for (const pass of passesOf(png)) {
		if (pass.width === 0 || pass.height === 0) continue;
		const size = rowBytes(pass.width, pixelBits);
		unfilter(bytes, from, pass.height, size, step);
		for (let py = 0; py < pass.height; py++) {
			const row = (pass.y + py * pass.dy) * line;
			const packed = from + py * size;
			for (let px = 0; px < pass.width; px++) {
				const x = pass.x + px * pass.dx;
				if (pixelBits >= 8)
					image.set(bytes.subarray(packed + px * step, packed + (px + 1) * step), row + x * step);
				else {
					// A sample of fewer bits keeps its place in its byte, high bits first.
					const bit = px * pixelBits;
					const value = (byteAt(bytes, packed + (bit >> 3)) >> (8 - pixelBits - (bit & 7))) & mask;
					const to = row + ((x * pixelBits) >> 3);
					image[to] = byteAt(image, to) | (value << (8 - pixelBits - ((x * pixelBits) & 7)));
				}
			}
		}
		from += pass.height * (size + 1);
	}
	return image;
}

/**
 * 16-bit samples, which a PNG file stores high byte first, as integers. They take the bytes' place
 * when the bytes start on an even address.
 *
 * @param {Uint8Array} bytes
 * @returns {Uint16Array}
 */
function wideSamples(bytes) {
	const count = bytes.length >> 1;
	const out =
		bytes.byteOffset % 2 === 0
			? new Uint16Array(bytes.buffer, bytes.byteOffset, count)
			: new Uint16Array(count);
	for (let k = 0; k < count; k++) out[k] = (byteAt(bytes, k * 2) << 8) | byteAt(bytes, k * 2 + 1);
	return out;
}

/**
 * Decodes a PNG file's image as the file stores it, at its own depth and color type. The image
 * data inflates through zlib, and its rows' filters are undone in place, so a decode holds the
 * image's bytes once, or twice for an interlaced file.
 *
 * Throws for a file that the decoder must not take: no header chunk as its first chunk, an image
 * larger than the tools decode, or image data that does not inflate to the bytes of the header's
 * rows.
 *
 * @param {Uint8Array} bytes
 * @returns {PngImage}
 */
export function decodePngFile(bytes) {
	const png = pngParts(bytes);
	const { width, height, depth, channels } = png;
	const data = samples(inflatedRows(png), png);
	/** @type {PngImage} */
	const image = { width, height, depth, channels, data: depth === 16 ? wideSamples(data) : data };
	if (png.type === INDEXED && png.palette) {
		const colors = png.palette;
		if (colors.length % 3 !== 0) throw damaged('its palette holds part of a color');
		const alphas = png.alphas ?? new Uint8Array(0);
		if (alphas.length > colors.length / 3)
			throw damaged('it gives more alphas than its palette has colors');
		image.palette = Array.from({ length: colors.length / 3 }, (_, i) => {
			const color = [...colors.subarray(i * 3, i * 3 + 3)];
			if (png.alphas) color.push(alphas[i] ?? 255);
			return color;
		});
	} else if (png.alphas && (png.type === 0 || png.type === 2)) {
		const alphas = png.alphas;
		const values = new Uint16Array(alphas.length >> 1);
		for (let k = 0; k < values.length; k++)
			values[k] = (byteAt(alphas, k * 2) << 8) | byteAt(alphas, k * 2 + 1);
		image.transparency = values;
	}
	return image;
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

/** How many row filters PNG has. Their types count from 0. */
const ROW_FILTERS = 5;

/**
 * An image's rows with one filter on every row, each row after its filter's byte.
 *
 * @param {RgbaImage} image
 * @param {number} filter
 */
function filteredRows({ width, height, data }, filter) {
	const size = width * 4;
	const out = new Uint8Array((size + 1) * height);
	for (let y = 0; y < height; y++) {
		const row = y * size;
		const to = row + y + 1;
		out[to - 1] = filter;
		for (let i = 0; i < size; i++) {
			const left = i < 4 ? 0 : byteAt(data, row + i - 4);
			const above = y === 0 ? 0 : byteAt(data, row + i - size);
			const corner = y === 0 || i < 4 ? 0 : byteAt(data, row + i - size - 4);
			const guess =
				filter === 0
					? 0
					: filter === 1
						? left
						: filter === 2
							? above
							: filter === 3
								? (left + above) >> 1
								: paeth(left, above, corner);
			out[to + i] = byteAt(data, row + i) - guess;
		}
	}
	return out;
}

/**
 * One chunk of a PNG file: its length, its type, its contents and their check sum.
 *
 * @param {string} type
 * @param {Uint8Array} contents
 */
function pngChunk(type, contents) {
	const chunk = Buffer.alloc(contents.length + 12);
	chunk.writeUInt32BE(contents.length, 0);
	chunk.write(type, 4, 'latin1');
	chunk.set(contents, 8);
	chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + contents.length)), 8 + contents.length);
	return chunk;
}

/**
 * An image as the bytes of a small PNG file with the same pixels, for files that a page downloads.
 * It packs the whole image with each row filter in turn and keeps the smallest result, so it takes
 * several times as long as `encodePng`.
 *
 * @param {RgbaImage} image
 * @returns {Uint8Array}
 */
export function encodeSmallPng(image) {
	const header = Buffer.alloc(13);
	header.writeUInt32BE(image.width, 0);
	header.writeUInt32BE(image.height, 4);
	// Eight bits a sample, in RGBA. The rest stays at zero: deflate, row filters, no interlacing.
	header.set([8, 6], 8);
	const packed = Array.from({ length: ROW_FILTERS }, (_, filter) =>
		deflateSync(filteredRows(image, filter), { level: 9, memLevel: 9 }),
	).reduce((best, next) => (next.length < best.length ? next : best));
	return Buffer.concat([
		Uint8Array.from(SIGNATURE),
		pngChunk('IHDR', header),
		pngChunk('IDAT', packed),
		pngChunk('IEND', new Uint8Array(0)),
	]);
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
 * browser's screenshot is often RGB, which `decodePng` refuses. Throws for any deeper image, and for
 * one whose pixels are places in a palette.
 *
 * @param {Uint8Array} bytes
 * @param {string} name The file's name, for the error.
 * @returns {RgbaImage}
 */
export function decodePngRgba(bytes, name) {
	const { width, height, data, channels, depth, palette } = decodePngFile(bytes);
	if (palette) throw new Error(`${name} has a palette, which this reader does not take`);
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
