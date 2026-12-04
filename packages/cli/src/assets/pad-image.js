// One image of a model with the gutter between its UV islands filled, kept in its own format and
// at its own size: a PNG stays a lossless PNG with its bit depth and channels, a JPEG stays a JPEG,
// and a KTX2 file of Basis Universal data encodes again in its own format with its own level
// count. An image whose gutter the fill would barely change keeps its bytes. The island texels of
// a PNG keep their values exactly, so only the gutter's texels change.
import { encode as encodePng } from 'fast-png';
import jpeg from 'jpeg-js';
import { decodePngFile } from '../png.js';
import { BAKE_KEY, decodeKtx2, encodeTexture, keyValue, paddingMark } from './encoder.js';
import { decodeImage, MAX_TEXTURE_SIDE, pngPixels, textureSize } from './images.js';
import { coverageMask, gutterChanged, padImage, pureBlackShare } from './padding.js';
import { basisCodec } from './textures.js';

/** @import { TextureKind } from './encoder.js' */
/** @import { Pixels } from './images.js' */
/** @import { CoverageGroup } from './padding.js' */

/**
 * An image to pad.
 *
 * @typedef {object} PadJob
 * @property {Uint8Array} bytes The image file.
 * @property {string} mimeType `image/png`, `image/jpeg` or `image/ktx2`.
 * @property {TextureKind} kind What the slots that read it hold, which sets how the fill averages.
 * @property {number} padding The texels of ring that each UV island gets, from 1.
 * @property {CoverageGroup[]} coverage The triangles that read the image, which mark its islands.
 */

/**
 * The share of texels whose red, green and blue are all 0, before and after the fill.
 *
 * @typedef {object} BlackShares
 * @property {number} before
 * @property {number} after
 */

/**
 * A padded image, or why it keeps its bytes.
 *
 * @typedef {object} PaddedImage
 * @property {Uint8Array | null} bytes The new file, or null when the image keeps its bytes.
 * @property {string} [kept] Why the image keeps its bytes.
 * @property {number} width
 * @property {number} height
 * @property {number | null} gutter The share of the image's texels outside every UV island, or
 *   null when no island texel lies in it.
 * @property {BlackShares | null} black The share of pure black texels in the whole image, or null
 *   when the tool could not read its pixels.
 * @property {BlackShares | null} gutterBlack The same share among the gutter's texels alone.
 * @property {{ mean: number, max: number } | null} islandChange For a JPEG that encodes again, the
 *   mean and the largest change of a red, green or blue value of the island texels, out of 255.
 */

/** The quality of a JPEG that encodes again, from 1 to 100. */
export const JPEG_QUALITY = 95;

/**
 * The record of an image that keeps its bytes, with its pixels measured once.
 *
 * @param {Pixels | null} pixels
 * @param {Uint8Array | null} mask
 * @param {string} kept
 * @returns {PaddedImage}
 */
function keptImage(pixels, mask, kept) {
	const shares = pixels && sameShares(pixels, mask);
	return {
		bytes: null,
		kept,
		width: pixels?.width ?? 0,
		height: pixels?.height ?? 0,
		gutter: mask && gutterShare(mask),
		black: shares?.black ?? null,
		gutterBlack: shares?.gutterBlack ?? null,
		islandChange: null,
	};
}

/**
 * The black shares of an image that does not change.
 *
 * @param {Pixels} pixels
 * @param {Uint8Array | null} mask
 */
function sameShares(pixels, mask) {
	const all = pureBlackShare(pixels);
	const gutter = mask ? pureBlackShare(pixels, mask) : all;
	return {
		black: { before: all, after: all },
		gutterBlack: { before: gutter, after: gutter },
	};
}

/**
 * The share of a mask's texels that are gutter, or null when none is island.
 *
 * @param {Uint8Array} mask
 */
function gutterShare(mask) {
	let island = 0;
	for (let i = 0; i < mask.length; i++) island += /** @type {number} */ (mask[i]);
	return island === 0 ? null : 1 - island / mask.length;
}

/**
 * Fills the gutter of an image in place and says whether the fill changed enough of it to write
 * the image again.
 *
 * @param {Pixels} pixels
 * @param {Uint8Array} mask
 * @param {PadJob} job
 * @returns {string | undefined} Why the image keeps its bytes, or undefined when it changed.
 */
function fill(pixels, mask, job) {
	const before = pixels.data.slice();
	const gutter = padImage(pixels, mask, job.padding, job.kind);
	if (gutter === null) return 'no island texel lies in it';
	if (gutter === 0) return 'its UV islands cover every texel';
	if (!gutterChanged(before, pixels.data, mask, pixels.width))
		return 'padding changes too little of it';
	return undefined;
}

/**
 * The black shares of an image before and after its fill.
 *
 * @param {Pixels} before
 * @param {Pixels} after
 * @param {Uint8Array} mask
 */
function shares(before, after, mask) {
	return {
		black: { before: pureBlackShare(before), after: pureBlackShare(after) },
		gutterBlack: { before: pureBlackShare(before, mask), after: pureBlackShare(after, mask) },
	};
}

/**
 * A PNG image with its gutter filled, written with the bit depth and channels of its source. A
 * palette image, or one of fewer than 8 bits a sample, takes 8 bits, since the fill makes colors
 * that its palette or depth may not hold. A 16-bit image keeps the full values of its islands, and
 * its gutter takes the fill's 8-bit values at 16 bits.
 *
 * @param {PadJob} job
 * @returns {PaddedImage}
 */
function padPng(job) {
	const png = decodePngFile(job.bytes);
	const pixels = pngPixels(png);
	const source = { ...pixels, data: pixels.data.slice() };
	const mask = coverageMask(job.coverage, pixels.width, pixels.height);
	const kept = fill(pixels, mask, job);
	if (kept) return keptImage(source, mask, kept);
	const keyed = !png.palette && png.transparency !== undefined && png.transparency.length > 0;
	const alpha = png.palette
		? pixels.data.some((value, i) => i % 4 === 3 && value !== 255)
		: keyed || png.channels === 2 || png.channels === 4;
	const gray = !png.palette && png.channels < 3;
	const channels = (gray ? 1 : 3) + (alpha ? 1 : 0);
	const wide = !png.palette && png.depth === 16 && !keyed;
	const count = pixels.width * pixels.height;
	const data = wide ? new Uint16Array(count * channels) : new Uint8Array(count * channels);
	const sourceData = /** @type {Uint16Array} */ (png.data);
	const picks = gray ? [0] : [0, 1, 2];
	if (alpha) picks.push(3);
	for (let t = 0; t < count; t++) {
		const at = t * channels;
		if (wide && mask[t] === 1) {
			for (let c = 0; c < channels; c++) data[at + c] = /** @type {number} */ (sourceData[at + c]);
			continue;
		}
		const scale = wide ? 257 : 1;
		picks.forEach((channel, c) => {
			data[at + c] = /** @type {number} */ (pixels.data[t * 4 + channel]) * scale;
		});
	}
	const bytes = encodePng({
		width: pixels.width,
		height: pixels.height,
		data,
		depth: wide ? 16 : 8,
		channels,
	});
	return {
		bytes,
		width: pixels.width,
		height: pixels.height,
		gutter: gutterShare(mask),
		...shares(source, pixels, mask),
		islandChange: null,
	};
}

/**
 * A JPEG image with its gutter filled, encoded again as a JPEG. The encode loses a little detail
 * on the islands too, which the result's island change measures from the new file.
 *
 * @param {PadJob} job
 * @returns {PaddedImage}
 */
function padJpeg(job) {
	const pixels = decodeImage(job.bytes, 'image/jpeg');
	const source = { ...pixels, data: pixels.data.slice() };
	const mask = coverageMask(job.coverage, pixels.width, pixels.height);
	const kept = fill(pixels, mask, job);
	if (kept) return keptImage(source, mask, kept);
	const encoded = jpeg.encode(
		{ width: pixels.width, height: pixels.height, data: pixels.data },
		JPEG_QUALITY,
	).data;
	// A copy of its own, since the encoder's buffer may sit in a pool that cannot move to another
	// thread.
	const bytes = new Uint8Array(encoded);
	const written = decodeImage(bytes, 'image/jpeg');
	let sum = 0;
	let max = 0;
	let values = 0;
	for (let t = 0; t < mask.length; t++) {
		if (mask[t] !== 1) continue;
		for (let c = 0; c < 3; c++) {
			const change = Math.abs(
				/** @type {number} */ (written.data[t * 4 + c]) -
					/** @type {number} */ (source.data[t * 4 + c]),
			);
			sum += change;
			if (change > max) max = change;
		}
		values += 3;
	}
	return {
		bytes,
		width: pixels.width,
		height: pixels.height,
		gutter: gutterShare(mask),
		...shares(source, written, mask),
		islandChange: { mean: values === 0 ? 0 : sum / values, max },
	};
}

/**
 * The levels of a KTX2 file, from its header: a level count of 0 asks the reader to make the
 * levels, and the file holds one.
 *
 * @param {Uint8Array} ktx2
 */
function ktx2Levels(ktx2) {
	const view = new DataView(ktx2.buffer, ktx2.byteOffset, ktx2.byteLength);
	return Math.max(1, view.getUint32(40, true));
}

/**
 * A KTX2 file of Basis Universal data with its gutter filled, encoded again from its top level in
 * its own format, at its own size and with its own level count: one level, or every level down to
 * one texel.
 *
 * @param {PadJob} job
 * @returns {Promise<PaddedImage>}
 */
async function padKtx2(job) {
	const codec = basisCodec(job.bytes);
	if (!codec) return keptImage(null, null, 'it holds no Basis Universal data');
	let source;
	try {
		source = await decodeKtx2(job.bytes);
	} catch {
		return keptImage(null, null, 'the transcoder cannot read it');
	}
	const { width, height } = source;
	const mask = coverageMask(job.coverage, width, height);
	const marked = paddingMark(job.bytes);
	if (marked > 0 && marked >= job.padding)
		return keptImage(source, mask, 'the tool padded it before');
	if (keyValue(job.bytes, BAKE_KEY) === '1')
		return keptImage(
			source,
			mask,
			'its mip levels carry the roughness bake, which an encode from its top level would lose',
		);
	const [w, h] = textureSize(width, height, MAX_TEXTURE_SIDE);
	if (w !== width || h !== height)
		return keptImage(
			source,
			mask,
			`the encoder would change its size of ${width} x ${height} texels to ${w} x ${h}`,
		);
	const levels = ktx2Levels(job.bytes);
	const full = Math.floor(Math.log2(Math.max(width, height))) + 1;
	if (levels !== 1 && levels !== full)
		return keptImage(
			source,
			mask,
			`it holds ${levels} of its ${full} mip levels, and the encoder makes one level or all of them`,
		);
	const encoded = await encodeTexture({
		bytes: job.bytes,
		mimeType: 'image/ktx2',
		kind: job.kind,
		codec,
		maxSide: MAX_TEXTURE_SIDE,
		padding: job.padding,
		coverage: job.coverage,
		topLevelOnly: levels === 1,
	});
	if (encoded.kept) return keptImage(source, mask, encoded.kept);
	const written = await decodeKtx2(encoded.ktx2);
	return {
		bytes: encoded.ktx2,
		width,
		height,
		gutter: encoded.gutter,
		...shares(source, written, mask),
		islandChange: null,
	};
}

/**
 * Pads one image of a model in its own format. An image that the tool cannot decode keeps its
 * bytes, with the decoder's reason, so the model's other images still pad.
 *
 * @param {PadJob} job
 * @returns {Promise<PaddedImage>}
 */
export async function padImageFile(job) {
	try {
		if (job.mimeType === 'image/png') return padPng(job);
		if (job.mimeType === 'image/jpeg') return padJpeg(job);
		if (job.mimeType === 'image/ktx2') return await padKtx2(job);
	} catch (error) {
		return keptImage(
			null,
			null,
			`the tool cannot read it: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	return keptImage(
		null,
		null,
		`the tool reads PNG, JPEG and Basis Universal KTX2 images, not ${job.mimeType}`,
	);
}
