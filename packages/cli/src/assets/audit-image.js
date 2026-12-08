// What the audit reads of one image: its size and, for a KTX2 file, its level count and Basis
// Universal format, all from the file's header; and, for a base color map, the share of its texels
// between UV islands and the share of pure black texels, from its decoded pixels.
import { decodeKtx2, ktx2Size, paddingMark } from './encoder.js';
import { decodeImage, JPEG_FRAMES } from './images.js';
import { fullLevels } from './pad-image.js';
import {
	centerMask,
	DEFAULT_TEXTURE_PADDING,
	gutterShare,
	islandMasks,
	padIslands,
	paintedDarkShare,
	pureBlackShare,
} from './padding.js';
import { seamMeasure, wrapOf } from './seams.js';
import { basisCodec } from './textures.js';

/** @import { Codec, TextureKind } from './encoder.js' */
/** @import { AlphaRule, CoverageGroup } from './padding.js' */

/**
 * What an image's header gives.
 *
 * @typedef {object} ImageHeader
 * @property {number} width 0 when the header gives no size.
 * @property {number} height
 * @property {number} levels The mip levels that the file stores: 1 for a PNG, JPEG, WebP or AVIF.
 * @property {Codec} [codec] A KTX2 file's Basis Universal format.
 */

/**
 * The width and height that a PNG, JPEG, WebP or AVIF file's header gives, or undefined for
 * another format or a header that is cut short. The engine reads the same fields before it decodes
 * an image (`imageSize` in `packages/engine/src/scene/file-limits.ts`), and a test checks that the
 * two agree.
 *
 * @param {Uint8Array} bytes
 * @returns {[number, number] | undefined}
 */
export function headerSize(bytes) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const word = (/** @type {number} */ at) => (at + 4 <= bytes.length ? view.getUint32(at) : -1);
	const half = (/** @type {number} */ at) => (at + 2 <= bytes.length ? view.getUint16(at) : -1);
	if (word(0) === RIFF && word(8) === WEBP) return webpSize(bytes, view);
	if (word(4) === FTYP) return avifSize(bytes, view);
	if (word(0) === PNG_SIGNATURE[0] && word(4) === PNG_SIGNATURE[1]) {
		if (word(12) !== IHDR) return undefined;
		const [width, height] = [word(16), word(20)];
		return width < 0 || height < 0 ? undefined : [width, height];
	}
	if (half(0) !== JPEG_START) return undefined;
	// Each segment after the start: a marker of 0xFF and its kind, then its length, which counts
	// the two length bytes and not the marker.
	for (let at = 2; at + 4 <= bytes.length; ) {
		if (bytes[at] !== 0xff) return undefined;
		const kind = /** @type {number} */ (bytes[at + 1]);
		if (kind === 0xff) {
			at++;
			continue;
		}
		if (JPEG_FRAMES.has(kind)) {
			const [height, width] = [half(at + 5), half(at + 7)];
			return width < 0 || height < 0 ? undefined : [width, height];
		}
		const length = half(at + 2);
		if (length < 2) return undefined;
		at += 2 + length;
	}
	return undefined;
}

/**
 * The size of a WebP file: from the frame header of lossy data (`VP8 `), the header of lossless
 * data (`VP8L`), or the canvas of the extended format (`VP8X`).
 *
 * @param {Uint8Array} bytes
 * @param {DataView} view
 * @returns {[number, number] | undefined}
 */
function webpSize(bytes, view) {
	const kind = bytes.length >= 30 ? view.getUint32(12) : -1;
	if (kind === VP8 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a)
		return [view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff];
	if (kind === VP8L && bytes[20] === 0x2f) {
		const bits = view.getUint32(21, true);
		return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
	}
	if (kind === VP8X) {
		// Each side less one, in three little-endian bytes.
		const side = (/** @type {number} */ at) =>
			(view.getUint16(at, true) | (view.getUint8(at + 2) << 16)) + 1;
		return [side(24), side(27)];
	}
	return undefined;
}

/**
 * The size of an AVIF file: the largest width and the largest height of the image spatial extents
 * in its item properties (`meta`, `iprp`, `ipco`, then `ispe`). A file has one for each image it
 * holds, such as an alpha plane or the tiles of a grid, and the largest is the image that shows.
 * Undefined for a file of another brand, or one whose boxes give no size.
 *
 * @param {Uint8Array} bytes
 * @param {DataView} view
 * @returns {[number, number] | undefined}
 */
function avifSize(bytes, view) {
	const end = bytes.length;
	const word = (/** @type {number} */ at) => (at + 4 <= end ? view.getUint32(at) : -1);
	// The file type box lists its major brand, a version, then its compatible brands.
	const ftypEnd = Math.min(end, word(0));
	let avif = false;
	for (let at = 8; at + 4 <= ftypEnd; at += at === 8 ? 8 : 4)
		if (word(at) === AVIF || word(at) === AVIS) avif = true;
	if (!avif) return undefined;
	let width = 0;
	let height = 0;
	/**
	 * Walks the boxes from `from` to `to`, and goes into each that `path` names in turn.
	 *
	 * @param {number} from
	 * @param {number} to
	 * @param {readonly number[]} path
	 */
	const walk = (from, to, path) => {
		for (let at = from; at + 8 <= to; ) {
			let size = word(at);
			const type = word(at + 4);
			let header = 8;
			if (size === 1) {
				// A 64-bit size, which no image header needs past 4 GiB.
				if (word(at + 8) !== 0) return;
				size = word(at + 12);
				header = 16;
			} else if (size === 0) size = to - at;
			if (size < header || at + size > to) size = to - at;
			if (type === ISPE && path.length === 0 && size >= header + 12) {
				width = Math.max(width, word(at + header + 4));
				height = Math.max(height, word(at + header + 8));
			} else if (type === path[0]) {
				// The meta box is a full box, with four bytes of version and flags first.
				const skip = type === META ? 4 : 0;
				walk(at + header + skip, at + size, path.slice(1));
			}
			if (size <= 0) return;
			at += size;
		}
	};
	walk(ftypEnd > 0 ? ftypEnd : end, end, [META, IPRP, IPCO]);
	return width > 0 && height > 0 ? [width, height] : undefined;
}

// The four-character codes of the WebP and AVIF headers, as big-endian words.
const RIFF = 0x52494646;
const WEBP = 0x57454250;
const VP8 = 0x56503820;
const VP8L = 0x5650384c;
const VP8X = 0x56503858;
const FTYP = 0x66747970;
const AVIF = 0x61766966;
const AVIS = 0x61766973;
const META = 0x6d657461;
const IPRP = 0x69707270;
const IPCO = 0x6970636f;
const ISPE = 0x69737065;

/** The eight bytes that start every PNG file, as two big-endian words. */
const PNG_SIGNATURE = /** @type {const} */ ([0x89504e47, 0x0d0a1a0a]);
/** The type of a PNG's first chunk, which holds its size. */
const IHDR = 0x49484452;
/** The marker that starts every JPEG file. */
const JPEG_START = 0xffd8;

/** The bytes of a KTX2 file's header up to its level count. */
const KTX2_LEVELS_END = 44;

/**
 * What an image's header gives: its size, and for a KTX2 file its stored level count and Basis
 * Universal format. A level count of 0 asks the reader to make the levels, and the file holds one.
 *
 * @param {Uint8Array} bytes
 * @param {string} mimeType
 * @returns {ImageHeader}
 */
export function imageHeader(bytes, mimeType) {
	if (mimeType === 'image/ktx2') {
		const [width, height] = ktx2Size(bytes);
		const levels =
			bytes.byteLength < KTX2_LEVELS_END
				? 1
				: Math.max(1, new DataView(bytes.buffer, bytes.byteOffset).getUint32(40, true));
		const codec = basisCodec(bytes);
		return { width, height, levels, ...(codec && { codec }) };
	}
	const [width, height] = headerSize(bytes) ?? [0, 0];
	return { width, height, levels: 1 };
}

/**
 * An image to measure: its file, the triangles that read it in each model that reads it, and the
 * alpha rules of the base color readers.
 *
 * @typedef {object} MeasureJob
 * @property {Uint8Array} bytes
 * @property {string} mimeType
 * @property {number} width
 * @property {number} height
 * @property {number} [levels] The mip levels that the file stores.
 * @property {TextureKind} [kind] How the fill averages.
 * @property {number} [padding] The ring of texels that the fill copies an island's edge into.
 * @property {(CoverageGroup[] | null)[]} coverages One entry for each model that reads the image,
 *   null when the triangles could not be read.
 * @property {(AlphaRule[] | null)[]} [alpha] One entry for each model: the alpha rules of its
 *   base color readers, or null when the image is not a base color map of that model.
 */

/**
 * The shares of an image.
 *
 * @typedef {object} Measures
 * @property {number | null} black The share of the image's texels that are pure black and not
 *   fully transparent, or null when the tool cannot decode the image.
 * @property {string} [unmeasured] Why the black share is null.
 * @property {(number | null)[]} gutters For each entry of the job's coverages, the share of the
 *   image's texels whose centers no triangle covers, or null when no triangle reads it.
 * @property {(number | null)[]} seams For each entry of the job's coverages, the share of the
 *   gutter that the fill would show beside an island and that is dark.
 * @property {(number | null)[]} dark For each entry whose image is a base color map, the share of
 *   its island texels whose brightest channel is dark.
 * @property {boolean} marked True when a KTX2 file carries the tool's padding mark.
 */

/**
 * The shares of an image. A PNG and a JPEG decode with the tool's readers, and a KTX2 file's top
 * level with the engine's Basis Universal transcoder. A WebP or AVIF image is not decoded, so its
 * black share is null. A fully transparent texel does not count as black, as in the game's rule: a
 * cut-out map holds such texels inside its UV islands by design. The pad command's figures count
 * them, since mip levels blend their color into the visible edge.
 *
 * @param {MeasureJob} job
 * @returns {Promise<Measures>}
 */
export async function measureImage(job) {
	const { width, height } = job;
	const padding = job.padding ?? DEFAULT_TEXTURE_PADDING;
	// The engine makes every level down to one texel for a PNG or JPEG, as `assets pad` and the
	// texture audit read them; a KTX2 file stores its own count.
	const levels = job.mimeType === 'image/ktx2' ? (job.levels ?? 1) : fullLevels(width, height);
	const kind = job.kind ?? 'data';
	const rules = job.alpha ?? job.coverages.map(() => null);
	const gutters = job.coverages.map((coverage) =>
		coverage && width > 0 && height > 0 ? gutterShare(centerMask(coverage, width, height)) : null,
	);
	/** @type {(number | null)[]} */
	const seams = job.coverages.map(() => null);
	/** @type {(number | null)[]} */
	const dark = rules.map(() => null);
	const marked = job.mimeType === 'image/ktx2' && paddingMark(job.bytes) > 0;
	let pixels;
	/** @type {import('./padding.js').ImageFormat} */
	let format;
	try {
		if (job.mimeType === 'image/ktx2') {
			const codec = basisCodec(job.bytes);
			if (!codec)
				return {
					black: null,
					unmeasured: 'it holds no Basis Universal data',
					gutters,
					seams,
					dark,
					marked,
				};
			format = codec;
			pixels = await decodeKtx2(job.bytes);
		} else if (job.mimeType === 'image/png' || job.mimeType === 'image/jpeg') {
			format = job.mimeType === 'image/png' ? 'png' : 'jpeg';
			pixels = decodeImage(job.bytes, job.mimeType);
		} else
			return {
				black: null,
				unmeasured: `the tool decodes PNG, JPEG and KTX2 images, not ${job.mimeType || 'an image of no type'}`,
				gutters,
				seams,
				dark,
				marked,
			};
	} catch (error) {
		return {
			black: null,
			unmeasured: `it cannot be decoded: ${error instanceof Error ? error.message : String(error)}`,
			gutters,
			seams,
			dark,
			marked,
		};
	}
	job.coverages.forEach((coverage, k) => {
		if (!coverage || width === 0 || height === 0) return;
		const masks = islandMasks(coverage, pixels, format);
		const filled = { ...pixels, data: pixels.data.slice() };
		padIslands(filled, masks, padding, kind);
		seams[k] = seamMeasure(
			pixels,
			filled,
			masks.islands,
			padding,
			format,
			levels,
			wrapOf(coverage),
			kind,
		).share;
		const held = rules[k];
		if (held) dark[k] = paintedDarkShare(pixels.data, masks.islands, held);
	});
	return { black: pureBlackShare(pixels, undefined, 0, true), gutters, seams, dark, marked };
}
