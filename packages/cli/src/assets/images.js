// Images for the texture encoder: PNG and JPEG files decoded to 8-bit RGBA pixels, and resized to
// sizes whose sides are powers of two. Every step uses only additions, multiplications, divisions
// and rounding, which give the same result in every JavaScript engine on every CPU. So the same
// file gives the same pixels on every machine, and then the same encoded texture.
import { createHash } from 'node:crypto';
import { BLOCK as ENGINE_BLOCK } from '@null3d/engine/texture-memory';
import jpeg from 'jpeg-js';
import { decodePngFile } from '../png.js';
import { imageAllowance } from './image-allowance.js';

/**
 * RGBA8 pixels, rows tightly packed, top row first.
 *
 * @typedef {object} Pixels
 * @property {number} width
 * @property {number} height
 * @property {Uint8Array} data
 */

/**
 * The largest side that the encoder takes: the engine's largest texture, which both GPU paths
 * hold. A scene of scanned materials at physical scale may need all of it.
 */
export const MAX_TEXTURE_SIDE = 4096;

/** The side that the tool takes when a command asks for none: four times the memory of 2048. */
export const DEFAULT_TEXTURE_SIDE = 2048;

/**
 * Each 8-bit sRGB value as linear light, scaled to 0 to 65535. The values are written out, not
 * computed with `Math.pow`, whose last digit may differ between JavaScript engines.
 */
const SRGB_TO_LINEAR = Uint16Array.from([
	0, 20, 40, 60, 80, 99, 119, 139, 159, 179, 199, 219, 241, 264, 288, 313, 340, 367, 396, 427, 458,
	491, 526, 562, 599, 637, 677, 718, 761, 805, 851, 898, 947, 997, 1048, 1101, 1156, 1212, 1270,
	1330, 1391, 1453, 1517, 1583, 1651, 1720, 1790, 1863, 1937, 2013, 2090, 2170, 2250, 2333, 2418,
	2504, 2592, 2681, 2773, 2866, 2961, 3058, 3157, 3258, 3360, 3464, 3570, 3678, 3788, 3900, 4014,
	4129, 4247, 4366, 4488, 4611, 4736, 4864, 4993, 5124, 5257, 5392, 5530, 5669, 5810, 5953, 6099,
	6246, 6395, 6547, 6700, 6856, 7014, 7174, 7335, 7500, 7666, 7834, 8004, 8177, 8352, 8528, 8708,
	8889, 9072, 9258, 9445, 9635, 9828, 10022, 10219, 10417, 10619, 10822, 11028, 11235, 11446, 11658,
	11873, 12090, 12309, 12530, 12754, 12980, 13209, 13440, 13673, 13909, 14146, 14387, 14629, 14874,
	15122, 15371, 15623, 15878, 16135, 16394, 16656, 16920, 17187, 17456, 17727, 18001, 18277, 18556,
	18837, 19121, 19407, 19696, 19987, 20281, 20577, 20876, 21177, 21481, 21787, 22096, 22407, 22721,
	23038, 23357, 23678, 24002, 24329, 24658, 24990, 25325, 25662, 26001, 26344, 26688, 27036, 27386,
	27739, 28094, 28452, 28813, 29176, 29542, 29911, 30282, 30656, 31033, 31412, 31794, 32179, 32567,
	32957, 33350, 33745, 34143, 34544, 34948, 35355, 35764, 36176, 36591, 37008, 37429, 37852, 38278,
	38706, 39138, 39572, 40009, 40449, 40891, 41337, 41785, 42236, 42690, 43147, 43606, 44069, 44534,
	45002, 45473, 45947, 46423, 46903, 47385, 47871, 48359, 48850, 49344, 49841, 50341, 50844, 51349,
	51858, 52369, 52884, 53401, 53921, 54445, 54971, 55500, 56032, 56567, 57105, 57646, 58190, 58737,
	59287, 59840, 60396, 60955, 61517, 62082, 62650, 63221, 63795, 64372, 64952, 65535,
]);

/** The points halfway between neighboring entries of the table: the bounds of each sRGB value. */
const SRGB_BOUNDS = Float64Array.from({ length: 255 }, (_, i) => {
	const a = /** @type {number} */ (SRGB_TO_LINEAR[i]);
	const b = /** @type {number} */ (SRGB_TO_LINEAR[i + 1]);
	return (a + b) / 2;
});

/**
 * The 8-bit sRGB value nearest to a linear value from 0 to 65535.
 *
 * @param {number} linear
 */
export function linearToSrgb(linear) {
	let low = 0;
	let high = 255;
	while (low < high) {
		const mid = (low + high) >> 1;
		if (linear < /** @type {number} */ (SRGB_BOUNDS[mid])) high = mid;
		else low = mid + 1;
	}
	return low;
}

/**
 * The linear value, from 0 to 65535, of an 8-bit sRGB value.
 *
 * @param {number} srgb
 */
export const srgbToLinear = (srgb) => /** @type {number} */ (SRGB_TO_LINEAR[srgb]);

/** The JPEG markers of a frame header (SOF0 to SOF15, less DHT, JPG and DAC), which give the size. */
export const JPEG_FRAMES = new Set([
	0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

/**
 * The most pixels that a JPEG file of a byte may hold. A JPEG's blocks code each group of pixels in
 * at least a few bits: 4:4:4 color takes at least 28 pixels a byte, and 4:2:0 more. The reader's
 * limit leaves many times that room, so a small file cannot ask for a vast image's arrays.
 */
const JPEG_MOST_PIXELS_PER_BYTE = 256;

/**
 * Throws for a JPEG file whose frame header is missing, or whose frames claim more pixels than its
 * bytes can hold. The decoder makes its arrays from a frame header alone, so a small file that
 * names a vast image, or one whose header hides the size from this check, would otherwise allocate
 * hundreds of megabytes.
 *
 * A file may hold more than one frame header, and the decoder allocates for each as it meets it,
 * before it refuses the file. So every header is checked. The walk follows the decoder: a frame
 * header's own length field is not trusted, because the decoder reads its fields directly, and the
 * scan data between one marker and the next is walked byte by byte.
 *
 * @param {Uint8Array} bytes
 */
function checkJpegPixels(bytes) {
	const damaged =
		'the JPEG file is damaged or too large (its frame header could not be read); save or download it again';
	if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error(damaged);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let frames = 0;
	let scanning = false;
	for (let at = 2; at + 2 <= bytes.length; ) {
		if (scanning) {
			// The entropy-coded data runs to the next marker. A 0xFF followed by 0x00 is a literal
			// byte, one followed by 0xFF is fill, and one followed by a restart marker is scan data.
			if (bytes[at] !== 0xff) {
				at++;
				continue;
			}
			const next = /** @type {number} */ (bytes[at + 1]);
			if (next === 0xff) {
				at++;
				continue;
			}
			if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
				at += 2;
				continue;
			}
			scanning = false;
		}
		if (bytes[at] !== 0xff) break;
		const kind = /** @type {number} */ (bytes[at + 1]);
		if (kind === 0xff) {
			at++;
			continue;
		}
		// Markers without a segment: the temporary marker, a literal byte, the start and end of the
		// image, and the restart markers.
		if (
			kind === 0x01 ||
			kind === 0x00 ||
			kind === 0xd8 ||
			kind === 0xd9 ||
			(kind >= 0xd0 && kind <= 0xd7)
		) {
			if (kind === 0xd9) break;
			at += 2;
			continue;
		}
		if (at + 4 > bytes.length) throw new Error(damaged);
		const length = view.getUint16(at + 2);
		if (length < 2) break;
		if (JPEG_FRAMES.has(kind)) {
			// The decoder reads the frame's fields directly and ignores the length field.
			if (at + 10 > bytes.length) throw new Error(damaged);
			frames++;
			const width = view.getUint16(at + 7);
			const height = view.getUint16(at + 5);
			if (width * height > JPEG_MOST_PIXELS_PER_BYTE * bytes.length)
				throw new Error(
					`the JPEG file gives ${width} x ${height} pixels, more than its ${bytes.length} bytes can hold; save or download it again`,
				);
			at += 10 + 3 * /** @type {number} */ (bytes[at + 9]);
			continue;
		}
		at += 2 + length;
		if (kind === 0xda) scanning = true;
	}
	if (frames === 0) throw new Error(damaged);
}

/**
 * The image in a PNG or JPEG file, as 8-bit RGBA pixels. A PNG of 16 bits per channel keeps the
 * high byte of each value. Throws for any other kind of file.
 *
 * @param {Uint8Array} bytes
 * @param {string} mimeType `image/png` or `image/jpeg`.
 * @returns {Pixels}
 */
export function decodeImage(bytes, mimeType) {
	if (mimeType === 'image/jpeg') {
		checkJpegPixels(bytes);
		let decoded;
		try {
			decoded = jpeg.decode(bytes, {
				useTArray: true,
				formatAsRGBA: true,
				// The decoder checks each frame header against these before it allocates, so a frame
				// hidden behind a segment whose length it reads otherwise still meets the bound.
				maxMemoryUsageInMB: imageAllowance(bytes.length) / (1024 * 1024),
				maxResolutionInMP: (JPEG_MOST_PIXELS_PER_BYTE * bytes.length) / 1e6,
			});
		} catch (error) {
			throw new Error(
				`the JPEG file is damaged or too large (${error instanceof Error ? error.message : String(error)}); save or download it again`,
			);
		}
		const { width, height, data } = decoded;
		return { width, height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
	}
	if (mimeType === 'image/png') return pngPixels(decodePngFile(bytes));
	throw new Error(`the encoder reads PNG and JPEG images, not ${mimeType}`);
}

/**
 * A decoded PNG image as RGBA8 pixels.
 *
 * @param {import('../png.js').PngImage} png
 * @returns {Pixels}
 */
export function pngPixels(png) {
	const { width, height, channels, depth, palette } = png;
	const count = width * height;
	const out = new Uint8Array(count * 4);
	const values = unpacked(png.data, width * channels, height, depth);
	if (palette) {
		const colors = new Uint8Array(palette.length * 4);
		for (const [k, color] of palette.entries())
			colors.set(color.length === 4 ? color : [...color, 255], k * 4);
		for (let i = 0; i < count; i++) {
			const k = /** @type {number} */ (values[i]);
			if (k >= palette.length)
				throw new Error('the PNG file names a palette color that its palette lacks');
			out.set(colors.subarray(k * 4, k * 4 + 4), i * 4);
		}
		return { width, height, data: out };
	}
	const max = 2 ** depth - 1;
	/** @param {number} v */
	const byte = (v) => (depth === 8 ? v : depth === 16 ? v >> 8 : Math.round((v * 255) / max));
	const key = png.transparency;
	for (let i = 0; i < count; i++) {
		const at = i * channels;
		const v = (/** @type {number} */ k) => /** @type {number} */ (values[at + k]);
		const gray = channels < 3;
		const r = v(0);
		const g = gray ? r : v(1);
		const b = gray ? r : v(2);
		let a = channels === 2 ? byte(v(1)) : channels === 4 ? byte(v(3)) : 255;
		if (
			key &&
			key.length > 0 &&
			(gray ? r === key[0] : r === key[0] && g === key[1] && b === key[2])
		)
			a = 0;
		out[i * 4] = byte(r);
		out[i * 4 + 1] = byte(g);
		out[i * 4 + 2] = byte(b);
		out[i * 4 + 3] = a;
	}
	return { width, height, data: out };
}

/**
 * The samples of a PNG's rows, one array element each, from rows packed at fewer than 8 bits.
 *
 * @param {Uint8Array | Uint16Array} data
 * @param {number} perRow The samples in a row.
 * @param {number} rows
 * @param {number} depth The bits per sample.
 * @returns {ArrayLike<number>}
 */
function unpacked(data, perRow, rows, depth) {
	if (depth >= 8) return data;
	const out = new Uint8Array(perRow * rows);
	const rowBytes = Math.ceil((perRow * depth) / 8);
	const mask = (1 << depth) - 1;
	for (let y = 0; y < rows; y++)
		for (let x = 0; x < perRow; x++) {
			const bit = x * depth;
			const byte = /** @type {number} */ (data[y * rowBytes + (bit >> 3)]);
			out[y * perRow + x] = (byte >> (8 - depth - (bit & 7))) & mask;
		}
	return out;
}

/**
 * The power of two nearest to a length, ties up: 600 gives 512, and 768 gives 1024.
 *
 * @param {number} length At least 1.
 */
export function nearestPowerOfTwo(length) {
	let power = 1;
	while (power * 2 <= length) power *= 2;
	return length - power < power * 2 - length ? power : power * 2;
}

/**
 * Texels on each side of a block of the compressed formats that KTX2 textures become, from the
 * engine's texture memory rules. A side that is not a whole number of blocks makes the engine load
 * the texture uncompressed.
 */
export const BLOCK = ENGINE_BLOCK;

/**
 * The size that a texture takes. With the default cap, each side takes its nearest power of two,
 * and both halve together until the longer side fits `maxSide`. A cap above the default keeps a
 * source that fits at its own size, in whole blocks, so the larger cap never enlarges a source.
 * Each side is at least one block.
 *
 * @param {number} width
 * @param {number} height
 * @param {number} maxSide A power of two.
 * @returns {[number, number]}
 */
export function textureSize(width, height, maxSide) {
	// A cap above the default lets a source that fits keep its own size, in whole blocks. So the
	// larger cap never enlarges a source, and a photo of 3840 x 2160 texels keeps that size.
	if (maxSide > DEFAULT_TEXTURE_SIDE && width <= maxSide && height <= maxSide) {
		const blocks = (/** @type {number} */ length) => Math.max(BLOCK, length - (length % BLOCK));
		return [blocks(width), blocks(height)];
	}
	let w = nearestPowerOfTwo(width);
	let h = nearestPowerOfTwo(height);
	while (w > maxSide || h > maxSide) {
		w = Math.max(1, w / 2);
		h = Math.max(1, h / 2);
	}
	return [Math.max(BLOCK, w), Math.max(BLOCK, h)];
}

/**
 * The source pixels and weights of each output pixel along one axis: a tent filter as wide as one
 * source pixel when the image grows, and as one output pixel when it shrinks.
 *
 * @param {number} from The source length.
 * @param {number} to The output length.
 * @returns {{ start: Int32Array, count: Int32Array, weights: Float64Array, width: number }}
 */
function axisWeights(from, to) {
	const scale = from / to;
	const radius = scale > 1 ? scale : 1;
	const width = Math.ceil(radius) * 2 + 1;
	const start = new Int32Array(to);
	const count = new Int32Array(to);
	const weights = new Float64Array(to * width);
	for (let i = 0; i < to; i++) {
		const center = (i + 0.5) * scale - 0.5;
		const first = Math.max(0, Math.ceil(center - radius));
		const last = Math.min(from - 1, Math.floor(center + radius));
		let sum = 0;
		let n = 0;
		for (let s = first; s <= last; s++, n++) {
			const d = center - s;
			const w = 1 - (d < 0 ? -d : d) / radius;
			weights[i * width + n] = w > 0 ? w : 0;
			sum += weights[i * width + n] ?? 0;
		}
		if (sum === 0) {
			const nearest = Math.min(from - 1, Math.max(0, Math.round(center)));
			start[i] = nearest;
			count[i] = 1;
			weights[i * width] = 1;
			continue;
		}
		for (let k = 0; k < n; k++) weights[i * width + k] = (weights[i * width + k] ?? 0) / sum;
		start[i] = first;
		count[i] = n;
	}
	return { start, count, weights, width };
}

/**
 * The image at another size. Colors of an sRGB image mix as linear light. Each color mixes by its
 * pixel's alpha, so the colors of see-through pixels do not bleed into their neighbors.
 *
 * @param {Pixels} image
 * @param {number} width
 * @param {number} height
 * @param {boolean} srgb True when the colors are sRGB, as in color maps.
 * @returns {Pixels}
 */
export function resizeImage(image, width, height, srgb) {
	if (image.width === width && image.height === height) return image;
	return resample(image, width, height, srgb).image;
}

/**
 * The image at another size from its UV islands alone: each texel of the result mixes only the
 * island texels under it, so no texel between the islands darkens an island's edge. A texel of
 * the result with no island texel under it is gutter, and stays empty for the fill.
 *
 * @param {Pixels} image
 * @param {Uint8Array} mask 1 for each island texel of the image.
 * @param {number} width
 * @param {number} height
 * @param {boolean} srgb True when the colors are sRGB, as in color maps.
 * @returns {{ image: Pixels, mask: Uint8Array }} The result, and its island texels.
 */
export function resizeIslands(image, mask, width, height, srgb) {
	if (image.width === width && image.height === height) return { image, mask };
	const { image: resized, mask: islands } = resample(image, width, height, srgb, mask);
	return { image: resized, mask: /** @type {Uint8Array} */ (islands) };
}

/**
 * Resamples an image with a tent filter, whose weights are never negative, so each texel of the
 * result is an average of the texels under it. With a mask, only the mask's texels count.
 *
 * @param {Pixels} image
 * @param {number} width
 * @param {number} height
 * @param {boolean} srgb
 * @param {Uint8Array} [mask]
 */
function resample(image, width, height, srgb, mask) {
	const toLinear = srgb ? srgbToLinear : (/** @type {number} */ v) => v * 257;
	// Three premultiplied colors and alpha, and with a mask the weight of island texels.
	const channels = mask ? 5 : 4;
	const source = new Float64Array(image.width * image.height * channels);
	for (let i = 0; i < image.width * image.height; i++) {
		const m = mask ? /** @type {number} */ (mask[i]) : 1;
		const alpha = /** @type {number} */ (image.data[i * 4 + 3]);
		const a = (alpha / 255) * m;
		for (let c = 0; c < 3; c++)
			source[i * channels + c] = toLinear(/** @type {number} */ (image.data[i * 4 + c])) * a;
		source[i * channels + 3] = a;
		if (mask) source[i * channels + 4] = m;
	}
	const across = filterRows(source, image.width, image.height, width, channels);
	const done = filterColumns(across, width, image.height, height, channels);
	const out = new Uint8Array(width * height * 4);
	const islands = mask && new Uint8Array(width * height);
	for (let i = 0; i < width * height; i++) {
		const weight = mask ? /** @type {number} */ (done[i * channels + 4]) : 1;
		if (weight <= 0) continue;
		if (islands) islands[i] = 1;
		const a = /** @type {number} */ (done[i * channels + 3]);
		for (let c = 0; c < 3; c++) {
			const linear = a > 0 ? /** @type {number} */ (done[i * channels + c]) / a : 0;
			const clamped = linear < 0 ? 0 : linear > 65535 ? 65535 : linear;
			out[i * 4 + c] = srgb ? linearToSrgb(clamped) : Math.round(clamped / 257);
		}
		const alpha = a / weight;
		out[i * 4 + 3] = Math.round((alpha < 0 ? 0 : alpha > 1 ? 1 : alpha) * 255);
	}
	return { image: { width, height, data: out }, mask: islands };
}

/**
 * Resamples each row of samples of `channels` values to a new width.
 *
 * @param {Float64Array} source
 * @param {number} width
 * @param {number} height
 * @param {number} to
 * @param {number} channels
 */
function filterRows(source, width, height, to, channels) {
	const { start, count, weights, width: span } = axisWeights(width, to);
	const out = new Float64Array(to * height * channels);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < to; x++) {
			const first = /** @type {number} */ (start[x]);
			for (let k = 0; k < /** @type {number} */ (count[x]); k++) {
				const w = /** @type {number} */ (weights[x * span + k]);
				const from = (y * width + first + k) * channels;
				const at = (y * to + x) * channels;
				for (let c = 0; c < channels; c++)
					out[at + c] =
						/** @type {number} */ (out[at + c]) + w * /** @type {number} */ (source[from + c]);
			}
		}
	return out;
}

/**
 * Resamples each column of samples of `channels` values to a new height.
 *
 * @param {Float64Array} source
 * @param {number} width
 * @param {number} height
 * @param {number} to
 * @param {number} channels
 */
function filterColumns(source, width, height, to, channels) {
	const { start, count, weights, width: span } = axisWeights(height, to);
	const out = new Float64Array(width * to * channels);
	const stride = width * channels;
	for (let y = 0; y < to; y++) {
		const first = /** @type {number} */ (start[y]);
		for (let k = 0; k < /** @type {number} */ (count[y]); k++) {
			const w = /** @type {number} */ (weights[y * span + k]);
			const row = (first + k) * stride;
			const at = y * stride;
			for (let i = 0; i < stride; i++)
				out[at + i] =
					/** @type {number} */ (out[at + i]) + w * /** @type {number} */ (source[row + i]);
		}
	}
	return out;
}

/**
 * True when some pixel is not fully opaque.
 *
 * @param {Pixels} image
 */
export function hasAlpha(image) {
	for (let i = 3; i < image.data.length; i += 4) if (image.data[i] !== 255) return true;
	return false;
}

/**
 * The key of a PNG file's picture: a hash of its size and decoded pixels, so two files of one
 * picture share it. Throws for a file that does not decode.
 *
 * @param {Uint8Array} png
 * @returns {string}
 */
export function pixelsKey(png) {
	const { width, height, data } = decodeImage(png, 'image/png');
	return createHash('sha256').update(`${width} ${height} `).update(data).digest('hex');
}
