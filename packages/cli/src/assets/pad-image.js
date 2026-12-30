// One image of a model with the gutter between its UV islands filled, kept in its own format and
// at its own size: a PNG stays a lossless PNG with its color type, bit depth, transparency key and
// ancillary chunks, a JPEG stays a JPEG, and a KTX2 file of Basis Universal data encodes again in
// its own format with its own level count. The island texels of a PNG keep their values exactly,
// so a PNG is written again when the fill changes any texel of its gutter. A JPEG or KTX2 file
// loses a little detail on its islands in a second encode, so it is written again only when the
// fill leaves a texel between islands that a mip level would show as another color.
//
// An island is the texels whose centers the triangles cover, and they keep their values. The fill
// copies outward every texel that a triangle touches, except a pure black one that the triangles
// cover only in part: that is the black space at an island's edge, which quantized texture
// coordinates and edges inside texels mark, and the fill would carry it into the gutter.
import { encode as encodePng } from 'fast-png';
import jpeg from 'jpeg-js';
import { decodePngFile } from '../png.js';
import { imageHeader } from './audit-image.js';
import {
	BAKE_KEY,
	cutoffMarks,
	decodeKtx2,
	encodePixels,
	keyValue,
	PADDING_KEY,
	withKeyValue,
} from './encoder.js';
import { decodeImage, MAX_TEXTURE_SIDE, pngPixels, textureSize } from './images.js';
import { DARK_LIMIT, gutterShare, islandMasks, padIslands, pureBlackShare } from './padding.js';
import { seamMeasure, wrapOf } from './seams.js';
import { basisCodec } from './textures.js';

/** @import { Codec, TextureKind } from './encoder.js' */
/** @import { Pixels } from './images.js' */
/** @import { CoverageGroup, ImageFormat, IslandMasks } from './padding.js' */
/** @import { SeamMeasure } from './seams.js' */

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
 * @property {BlackShares | null} gutterNearBlack The share of the gutter's texels whose red,
 *   green and blue all lie at or below the format's dark limit.
 * @property {{ mean: number, max: number } | null} islandChange For a JPEG that encodes again, the
 *   mean and the largest change of a red, green or blue value of the island texels, out of 255.
 * @property {number | null} gutterSeam The share of the gutter that the fill would show beside an
 *   island and that is dark: the black a correct padding removes, or null when the pixels were not
 *   read.
 */

/** The quality of a JPEG that encodes again, from 1 to 100. */
export const JPEG_QUALITY = 95;

/**
 * An image's pixels as the fill reads them.
 *
 * @typedef {object} FillSource
 * @property {Pixels} pixels The top level as 8-bit RGBA.
 * @property {ImageFormat} format PNG, JPEG, or the codec of a KTX2 file.
 * @property {TextureKind} kind How the fill averages: a KTX2 file of sRGB values fills as color,
 *   and a linear one as the normals or data that its slots read.
 * @property {number} levels The mip levels that the engine samples: a KTX2 file's own, and every
 *   level down to one texel for an image that the engine makes the levels of.
 * @property {import('../png.js').PngImage} [png] A PNG file as its decoder gives it.
 */

/**
 * The mip levels of a full chain for an image of a size, down to one texel.
 *
 * @param {number} width
 * @param {number} height
 */
export const fullLevels = (width, height) => Math.floor(Math.log2(Math.max(width, height, 1))) + 1;

/**
 * Reads an image as the fill does: a PNG and a JPEG with the tool's decoders, and the top level of
 * a KTX2 file of Basis Universal data with the engine's transcoder. Gives why it cannot, for a KTX2
 * file of other data, one that the transcoder refuses, and any other type. A damaged PNG or JPEG
 * throws its decoder's message.
 *
 * @param {Uint8Array} bytes
 * @param {string} mimeType
 * @param {TextureKind} kind What the slots that read it hold.
 * @returns {Promise<FillSource | string>}
 */
export async function fillSource(bytes, mimeType, kind) {
	if (mimeType === 'image/png') {
		const png = decodePngFile(bytes);
		const pixels = pngPixels(png);
		return { pixels, format: 'png', kind, levels: fullLevels(pixels.width, pixels.height), png };
	}
	if (mimeType === 'image/jpeg') {
		const pixels = decodeImage(bytes, 'image/jpeg');
		return { pixels, format: 'jpeg', kind, levels: fullLevels(pixels.width, pixels.height) };
	}
	if (mimeType !== 'image/ktx2')
		return `the tool reads PNG, JPEG and Basis Universal KTX2 images, not ${mimeType || 'an image of no type'}`;
	const codec = basisCodec(bytes);
	if (!codec) return 'it holds no Basis Universal data';
	let decoded;
	try {
		decoded = await decodeKtx2(bytes);
	} catch {
		return 'the transcoder cannot read it';
	}
	const { width, height, data, srgb } = decoded;
	return {
		pixels: { width, height, data },
		format: codec,
		kind: srgb ? 'color' : kind === 'normal' ? 'normal' : 'data',
		levels: imageHeader(bytes, mimeType).levels,
	};
}

/**
 * The record of an image that keeps its bytes, with its pixels measured once.
 *
 * @param {Pixels | null} pixels
 * @param {Uint8Array | null} mask
 * @param {string} kept
 * @param {ImageFormat | null} format The image's format, which sets what counts as near black;
 *   null with no pixels.
 * @param {number | null} gutterSeam The share of the gutter that a fill would show as dark black.
 * @returns {PaddedImage}
 */
function keptImage(pixels, mask, kept, format, gutterSeam = null) {
	const shares = pixels && format && sameShares(pixels, mask, DARK_LIMIT[format]);
	return {
		bytes: null,
		kept,
		width: pixels?.width ?? 0,
		height: pixels?.height ?? 0,
		gutter: mask && gutterShare(mask),
		black: shares?.black ?? null,
		gutterBlack: shares?.gutterBlack ?? null,
		gutterNearBlack: shares?.gutterNearBlack ?? null,
		islandChange: null,
		gutterSeam,
	};
}

/**
 * The black shares of an image that does not change.
 *
 * @param {Pixels} pixels
 * @param {Uint8Array | null} mask
 * @param {number} darkest The format's dark limit, the largest channel of a near-black texel.
 */
function sameShares(pixels, mask, darkest) {
	const all = pureBlackShare(pixels);
	const gutter = mask ? pureBlackShare(pixels, mask) : all;
	const near = pureBlackShare(pixels, mask ?? undefined, darkest);
	return {
		black: { before: all, after: all },
		gutterBlack: { before: gutter, after: gutter },
		gutterNearBlack: { before: near, after: near },
	};
}

/**
 * True when any texel outside the UV islands differs between two images of one size.
 *
 * @param {Uint8Array} before
 * @param {Uint8Array} after
 * @param {Uint8Array} mask
 */
function gutterDiffers(before, after, mask) {
	for (let t = 0, i = 0; t < mask.length; t++, i += 4)
		if (
			mask[t] !== 1 &&
			(before[i] !== after[i] ||
				before[i + 1] !== after[i + 1] ||
				before[i + 2] !== after[i + 2] ||
				before[i + 3] !== after[i + 3])
		)
			return true;
	return false;
}

/**
 * Fills the gutter of an image in place, from the texels of the fill's mask, and puts back every
 * island texel that the fill took as gutter. Then says whether the image should be written again.
 * A lossless image is written for any change of its gutter. A lossy one is written only when the
 * fill leaves a stray texel that its next mip levels would show beside an island: a second encode
 * of its islands loses detail, so a page with no such texel keeps its bytes.
 *
 * @param {Pixels} pixels The image, which the fill changes.
 * @param {Pixels} source A copy of the image before the fill.
 * @param {IslandMasks} masks
 * @param {PadJob} job
 * @param {ImageFormat} format
 * @param {number} levels The mip levels that the engine samples.
 * @param {boolean} lossy True when a second encode loses detail.
 * @returns {{ kept: string | undefined, seam: SeamMeasure }}
 */
function fill(pixels, source, masks, job, format, levels, lossy) {
	const { mask } = masks;
	const gutter = padIslands(pixels, masks, job.padding, job.kind);
	const seam = seamMeasure(
		source,
		pixels,
		masks.islands,
		job.padding,
		format,
		levels,
		wrapOf(job.coverage),
		job.kind,
	);
	if (gutter === null) return { kept: 'no island texel lies in it', seam };
	if (gutter === 0) return { kept: 'its UV islands cover every texel', seam };
	if (!lossy)
		return {
			kept: gutterDiffers(source.data, pixels.data, mask)
				? undefined
				: 'padding changes none of it',
			seam,
		};
	// Only dark texels that a fill would move are a seam this command repairs. A bright texel of
	// another color shows too, but a second encode would move it no closer to the island.
	return {
		kept: seam.dark > 0 ? undefined : 'no dark texel between its islands needs a second encode',
		seam,
	};
}

/**
 * The black shares of an image before and after its fill.
 *
 * @param {Pixels} before
 * @param {Pixels} after
 * @param {Uint8Array} mask
 * @param {ImageFormat} format
 */
function shares(before, after, mask, format) {
	const darkest = DARK_LIMIT[format];
	return {
		black: { before: pureBlackShare(before), after: pureBlackShare(after) },
		gutterBlack: { before: pureBlackShare(before, mask), after: pureBlackShare(after, mask) },
		gutterNearBlack: {
			before: pureBlackShare(before, mask, darkest),
			after: pureBlackShare(after, mask, darkest),
		},
	};
}

/**
 * The chunks of a PNG file: each one's four-character type, and its bytes from its length field
 * to its check value.
 *
 * @param {Uint8Array} png
 * @returns {{ type: string, start: number, end: number }[]}
 */
function pngChunks(png) {
	const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
	const chunks = [];
	for (let at = 8; at + 12 <= png.byteLength; ) {
		const end = at + 12 + view.getUint32(at);
		chunks.push({ type: String.fromCharCode(...png.subarray(at + 4, at + 8)), start: at, end });
		at = end;
	}
	return chunks;
}

/**
 * The ancillary chunks whose contents depend on a PNG's color type or bit depth, which an image
 * that changes its layout cannot keep.
 */
const LAYOUT_CHUNKS = new Set(['tRNS', 'bKGD', 'sBIT', 'hIST', 'sPLT']);

/**
 * A new PNG file with the ancillary chunks of its source, in their places before or after the
 * image data, such as its gamma, color profile, text and transparency key.
 *
 * @param {Uint8Array} written The new file, which holds critical chunks alone.
 * @param {Uint8Array} source
 * @param {boolean} sameLayout True when the new file keeps the source's color type and depth.
 */
function withSourceChunks(written, source, sameLayout) {
	const kept = pngChunks(source);
	const firstData = kept.findIndex((chunk) => chunk.type === 'IDAT');
	const copied = kept
		.map((chunk, k) => ({ ...chunk, before: k < firstData }))
		.filter(({ type }) => type.charCodeAt(0) >= 0x61 && (sameLayout || !LAYOUT_CHUNKS.has(type)));
	if (copied.length === 0) return written;
	const own = pngChunks(written);
	const data = /** @type {{ start: number }} */ (own.find((chunk) => chunk.type === 'IDAT')).start;
	const end = /** @type {{ start: number }} */ (own.find((chunk) => chunk.type === 'IEND')).start;
	/** @param {boolean} before */
	const chunks = (before) =>
		copied
			.filter((chunk) => chunk.before === before)
			.map((chunk) => source.subarray(chunk.start, chunk.end));
	return new Uint8Array(
		Buffer.concat([
			written.subarray(0, data),
			...chunks(true),
			written.subarray(data, end),
			...chunks(false),
			written.subarray(end),
		]),
	);
}

/**
 * True when the texel at an index holds a PNG's transparency key, whose samples match the
 * texel's channels.
 *
 * @param {Uint8Array | Uint16Array} data
 * @param {number} at
 * @param {Uint16Array} key
 */
function holdsKey(data, at, key) {
	for (let c = 0; c < key.length; c++) if (data[at + c] !== key[c]) return false;
	return true;
}

/**
 * True when any texel of RGBA pixels is not opaque.
 *
 * @param {Uint8Array} data
 */
function seeThrough(data) {
	for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return true;
	return false;
}

/**
 * A PNG image with its gutter filled. An image of 8 or 16 bits a sample keeps its color type, bit
 * depth and transparency key, and its island texels keep their stored values. A gutter texel that
 * the fill gives the key's color moves one step off it, so it stays opaque. A palette image, or
 * one of fewer than 8 bits a sample, takes 8 bits, since the fill makes colors that its palette
 * or depth may not hold, and holds its transparency in an alpha channel. Every ancillary chunk
 * that does not depend on the layout comes along.
 *
 * @param {PadJob} job
 * @param {FillSource} read The image as the fill reads it.
 * @returns {PaddedImage}
 */
function padPng(job, read) {
	const { pixels } = read;
	const png = /** @type {import('../png.js').PngImage} */ (read.png);
	const source = { ...pixels, data: pixels.data.slice() };
	const masks = islandMasks(job.coverage, source, 'png');
	const { islands, mask } = masks;
	const { kept, seam } = fill(pixels, source, masks, job, 'png', read.levels, false);
	if (kept) return keptImage(source, islands, kept, 'png', seam.share);
	const sameLayout = !png.palette && png.depth >= 8;
	const gray = !png.palette && png.channels < 3;
	const channels = sameLayout ? png.channels : (gray ? 1 : 3) + (seeThrough(pixels.data) ? 1 : 0);
	const wide = sameLayout && png.depth === 16;
	const scale = wide ? 257 : 1;
	const key = sameLayout && png.transparency?.length ? png.transparency : undefined;
	const picks = [[0], [0, 3], [0, 1, 2], [0, 1, 2, 3]][channels - 1] ?? [];
	const count = pixels.width * pixels.height;
	const data = wide ? new Uint16Array(count * channels) : new Uint8Array(count * channels);
	const stored = /** @type {Uint8Array | Uint16Array} */ (png.data);
	for (let t = 0; t < count; t++) {
		const at = t * channels;
		if (sameLayout && (mask[t] === 1 || islands[t] === 1)) {
			for (let c = 0; c < channels; c++) data[at + c] = /** @type {number} */ (stored[at + c]);
			continue;
		}
		for (let c = 0; c < channels; c++)
			data[at + c] =
				/** @type {number} */ (pixels.data[t * 4 + /** @type {number} */ (picks[c])]) * scale;
		if (key && holdsKey(data, at, key))
			data[at] = data[at] === 0 ? scale : /** @type {number} */ (data[at]) - scale;
	}
	const bytes = withSourceChunks(
		encodePng({ width: pixels.width, height: pixels.height, data, depth: wide ? 16 : 8, channels }),
		job.bytes,
		sameLayout,
	);
	return {
		bytes,
		width: pixels.width,
		height: pixels.height,
		gutter: gutterShare(islands),
		...shares(source, pixels, islands, 'png'),
		islandChange: null,
		// The fill took every texel beside an island, and a second fill of it changes nothing.
		gutterSeam: 0,
	};
}

/**
 * A JPEG image with its gutter filled, encoded again as a JPEG. The encode loses a little detail
 * on the islands too, which the result's island change measures from the new file.
 *
 * @param {PadJob} job
 * @param {FillSource} read The image as the fill reads it.
 * @returns {PaddedImage}
 */
function padJpeg(job, read) {
	const { pixels } = read;
	const source = { ...pixels, data: pixels.data.slice() };
	const masks = islandMasks(job.coverage, source, 'jpeg');
	const { islands } = masks;
	const { kept, seam } = fill(pixels, source, masks, job, 'jpeg', read.levels, true);
	if (kept) return keptImage(source, islands, kept, 'jpeg', seam.share);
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
	for (let t = 0; t < islands.length; t++) {
		if (islands[t] !== 1) continue;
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
		gutter: gutterShare(islands),
		...shares(source, written, islands, 'jpeg'),
		islandChange: { mean: values === 0 ? 0 : sum / values, max },
		// The fill took every texel beside an island, and a second fill of it changes nothing.
		gutterSeam: 0,
	};
}

/**
 * A KTX2 file of Basis Universal data with its gutter filled, encoded again from its top level in
 * its own format, color space and size, with its own level count: one level, or every level down
 * to one texel. The fill averages as the file stores its values, so an sRGB file fills as color
 * and a linear one as the data or normals that its slots read.
 *
 * @param {PadJob} job
 * @param {FillSource} read The image as the fill reads it.
 * @returns {Promise<PaddedImage>}
 */
async function padKtx2(job, { pixels, kind, levels, format }) {
	const { width, height } = pixels;
	const source = { width, height, data: pixels.data.slice() };
	const masks = islandMasks(job.coverage, source, format);
	const { islands } = masks;
	// The file's padding mark records what an earlier run did, but the pixels decide: a marked
	// page whose space still holds black that a fill would show is encoded again.
	const seamIfFilled = () => {
		const filled = { width, height, data: source.data.slice() };
		padIslands(filled, masks, job.padding, job.kind);
		return seamMeasure(
			source,
			filled,
			islands,
			job.padding,
			format,
			levels,
			wrapOf(job.coverage),
			job.kind,
		);
	};
	if (keyValue(job.bytes, BAKE_KEY) === '1') {
		const seam = seamIfFilled();
		return keptImage(
			source,
			islands,
			'its mip levels carry the roughness bake, which an encode from its top level would lose',
			format,
			seam.share,
		);
	}
	const [w, h] = textureSize(width, height, MAX_TEXTURE_SIDE);
	if (w !== width || h !== height) {
		const seam = seamIfFilled();
		return keptImage(
			source,
			islands,
			`the encoder would change its size of ${width} x ${height} texels to ${w} x ${h}`,
			format,
			seam.share,
		);
	}
	const full = fullLevels(width, height);
	if (levels !== 1 && levels !== full) {
		const seam = seamIfFilled();
		return keptImage(
			source,
			islands,
			`it holds ${levels} of its ${full} mip levels, and the encoder makes one level or all of them`,
			format,
			seam.share,
		);
	}
	const { kept, seam } = fill(pixels, source, masks, job, format, levels, true);
	if (kept) return keptImage(source, islands, kept, format, seam.share);
	const bytes = withKeyValue(
		await encodePixels(
			pixels,
			kind,
			/** @type {Codec} */ (format),
			levels !== 1,
			cutoffMarks(job.bytes),
		),
		PADDING_KEY,
		String(job.padding),
	);
	const written = await decodeKtx2(bytes);
	return {
		bytes,
		width,
		height,
		gutter: gutterShare(islands),
		...shares(source, written, islands, format),
		islandChange: null,
		// The fill took every texel beside an island, and a second fill of it changes nothing.
		gutterSeam: 0,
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
		const read = await fillSource(job.bytes, job.mimeType, job.kind);
		if (typeof read === 'string') return keptImage(null, null, read, null);
		if (job.mimeType === 'image/png') return padPng(job, read);
		if (job.mimeType === 'image/jpeg') return padJpeg(job, read);
		return await padKtx2(job, read);
	} catch (error) {
		return keptImage(
			null,
			null,
			`the tool cannot read it: ${error instanceof Error ? error.message : String(error)}`,
			null,
		);
	}
}
