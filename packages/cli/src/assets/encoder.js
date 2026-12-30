// The KTX2 encoder: the official Basis Universal 2.50 encoder for JavaScript, from the same
// release as the transcoder that the engine ships, kept unchanged in vendor/basis with its
// licence and notice. It is the single-threaded 32-bit WebAssembly build, so every machine encodes
// a texture to the same bytes. The tool runs one copy on each worker thread, one texture at a time.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cutCover, cutLevels } from './cut-levels.js';
import { decodeImage, hasAlpha, resizeImage, resizeIslands, textureSize } from './images.js';
import { centerMask, gutterShare, islandMasks, padIslands } from './padding.js';
import { bakeLevels } from './roughness.js';
import { seamMeasure, wrapOf } from './seams.js';

/** @import { Pixels } from './images.js' */
/** @import { CoverageGroup } from './padding.js' */
/** @import { RoughnessBake } from './roughness.js' */

/** The encoder's files: its JavaScript glue and its WebAssembly module. */
export const ENCODER_FILES = {
	glue: fileURLToPath(new URL('../../vendor/basis/basis_encoder.js', import.meta.url)),
	wasm: fileURLToPath(new URL('../../vendor/basis/basis_encoder.wasm', import.meta.url)),
};

/**
 * What a texture holds, which sets how it encodes: `color` for sRGB colors, such as base color
 * and emissive maps; `data` for linear values, such as roughness, metalness and occlusion; and
 * `normal` for normal maps.
 *
 * @typedef {'color' | 'data' | 'normal'} TextureKind
 */

/**
 * The texture format: `etc1s`, small with some loss, or `uastc`, several times larger with
 * little loss.
 *
 * @typedef {'etc1s' | 'uastc'} Codec
 */

/**
 * A texture to encode.
 *
 * @typedef {object} TextureJob
 * @property {Uint8Array} bytes The source image file.
 * @property {string} mimeType `image/png`, `image/jpeg`, or `image/ktx2` for a KTX2 file of Basis
 *   Universal data to encode again with its gutter filled. Such a file comes back unchanged when
 *   the tool padded it before, the fill barely changes its gutter, its color space differs from
 *   its slot's, or the transcoder cannot read it.
 * @property {TextureKind} kind
 * @property {Codec} codec
 * @property {number} maxSide The largest side, a power of two up to 4096.
 * @property {RoughnessBake} [bake] For a metal-rough map, the normal map whose detail its
 *   roughness levels take. A baked map takes UASTC.
 * @property {Codec} [unbakedCodec] The codec of a metal-rough map whose bake falls back, since
 *   the transcoder cannot read its KTX2 normal map.
 * @property {number} [padding] The texels of ring that each UV island gets in the texture. With
 *   0, or with no coverage, the gutter keeps its texels.
 * @property {CoverageGroup[]} [coverage] The triangles that read the texture, which mark its UV
 *   islands. A bake's normal map reads the same triangles.
 * @property {readonly number[]} [cutoffs] The map's alphas from which the masked materials that read
 *   a color map show it. Its mip levels then keep the share of the source that each cut keeps.
 * @property {string} [imageKey] A key of the image's content, which images of equal pixels share,
 *   so the encode of one serves the others.
 */

/**
 * An encoded texture.
 *
 * @typedef {object} EncodedTexture
 * @property {Uint8Array} ktx2 The KTX2 file.
 * @property {number} width The texture's width, a power of two.
 * @property {number} height The texture's height, a power of two.
 * @property {number} sourceWidth The source image's width.
 * @property {number} sourceHeight The source image's height.
 * @property {boolean} alpha True when the texture keeps an alpha channel.
 * @property {number} ms The time the encode took, in milliseconds.
 * @property {number} padding The texels of ring that the islands got, or 0 when the gutter kept
 *   its texels.
 * @property {number | null} gutter The share of the source image's texels outside every UV
 *   island, or null when no triangle marked the islands.
 * @property {string | false} kept Why a KTX2 input came back unchanged, or false when the
 *   texture was encoded.
 * @property {string} [unbaked] Why a metal-rough map with a planned bake encoded without it.
 */

/** ETC1S's quality, from 1 to 255: the default of the basisu command. */
const ETC1S_QUALITY = 128;

/** ETC1S's effort, from 0 to 6: the default of the basisu command. */
const ETC1S_EFFORT = 2;

/** @type {Promise<any> | undefined} */
let module;

/**
 * The encoder's module, loaded on the first call. Its messages go nowhere: it prints its progress
 * and its errors itself, and the tool reports failures by the encode's result.
 *
 * @returns {Promise<any>}
 */
export function loadEncoder() {
	module ??= (async () => {
		const require = createRequire(import.meta.url);
		const BASIS = require(ENCODER_FILES.glue);
		const basis = await BASIS({
			wasmBinary: readFileSync(ENCODER_FILES.wasm),
			print: () => {},
			printErr: () => {},
		});
		basis.initializeBasis();
		return basis;
	})();
	return module;
}

/**
 * The strength of UASTC's rate-distortion step on baked metal-rough maps: the encoder's default,
 * which halves such a map after Zstandard and moves roughness by about one step of 255.
 */
const BAKED_RDO_QUALITY = 1;

/**
 * Sets the encoder up for a texture: its format, color space, mip levels and supercompression.
 * A level of a baked map encodes alone, with no mip levels of its own, and with UASTC's
 * rate-distortion step, which shapes its blocks for Zstandard.
 *
 * @param {any} basis The encoder's module.
 * @param {any} encoder A `BasisEncoder`.
 * @param {TextureKind} kind
 * @param {Codec} codec
 * @param {boolean} baked
 * @param {boolean} mips True to make every mip level from the image.
 */
function configure(basis, encoder, kind, codec, baked, mips) {
	encoder.setCreateKTX2File(true);
	encoder.setDebug(false);
	if (codec === 'uastc') {
		encoder.setFormatMode(basis.basis_tex_format.cUASTC_LDR_4x4.value);
		encoder.setPackUASTCFlags(basis.cPackUASTCLevelDefault);
		encoder.setRDOUASTC(baked);
		if (baked) encoder.setRDOUASTCQualityScalar(BAKED_RDO_QUALITY);
		encoder.setKTX2UASTCSupercompression(true);
	} else {
		encoder.setFormatMode(basis.basis_tex_format.cETC1S.value);
		encoder.setQualityLevel(ETC1S_QUALITY);
		encoder.setETC1SCompressionLevel(ETC1S_EFFORT);
	}
	if (kind === 'normal') {
		encoder.setNormalMapPreset();
		encoder.setRenormalize(true);
		encoder.setMipRenormalize(true);
	} else {
		encoder.setSRGBOptions(kind === 'color');
	}
	encoder.setMipGen(mips);
	encoder.setCheckForAlpha(true);
}

/** The folder of the engine's Basis Universal transcoder, which the engine package ships. */
function transcoderFolder() {
	const engine = createRequire(import.meta.url).resolve('@null3d/engine/package.json');
	return join(dirname(engine), 'vendor/basis');
}

/** The bytes of a KTX2 file's header up to its height. */
const KTX2_SIZE_END = 28;

/** The bytes of a KTX2 file's header up to its level count. */
const KTX2_LEVELS_END = 44;

/**
 * The mip levels that a KTX2 file stores, at least one: a count of 0 asks the reader to make them.
 *
 * @param {Uint8Array} ktx2
 */
function storedLevels(ktx2) {
	if (ktx2.byteLength < KTX2_LEVELS_END) return 1;
	const view = new DataView(ktx2.buffer, ktx2.byteOffset, ktx2.byteLength);
	return Math.max(1, view.getUint32(40, true));
}

/**
 * The width and height of a KTX2 file's top level, from its header, or 0 x 0 for a file too short
 * to hold them.
 *
 * @param {Uint8Array} ktx2
 * @returns {[number, number]}
 */
export function ktx2Size(ktx2) {
	if (ktx2.byteLength < KTX2_SIZE_END) return [0, 0];
	const view = new DataView(ktx2.buffer, ktx2.byteOffset, ktx2.byteLength);
	return [view.getUint32(20, true), view.getUint32(24, true)];
}

/** @type {Promise<any> | undefined} */
let transcoder;

/**
 * The engine's transcoder, loaded on the first call: the same build that reads the tool's KTX2
 * files in the browser.
 *
 * @returns {Promise<any>}
 */
export function loadTranscoder() {
	transcoder ??= (async () => {
		const folder = transcoderFolder();
		const { default: start } = await import(
			pathToFileURL(join(folder, 'basis_transcoder.mjs')).href
		);
		const basis = await start({ wasmBinary: readFileSync(join(folder, 'basis_transcoder.wasm')) });
		basis.initializeBasis();
		return basis;
	})();
	return transcoder;
}

/**
 * A level of a KTX2 file of Basis Universal data as RGBA8 pixels, the values that the file
 * stores, and whether those values are sRGB colors. Throws when the transcoder cannot read it.
 *
 * @param {Uint8Array} ktx2
 * @param {number} [level]
 * @returns {Promise<Pixels & { srgb: boolean }>}
 */
export async function decodeKtx2(ktx2, level = 0) {
	const basis = await loadTranscoder();
	const [top, side] = ktx2Size(ktx2);
	const width = Math.max(1, top >> level);
	const height = Math.max(1, side >> level);
	const file = new basis.KTX2File(ktx2);
	try {
		if (!file.isValid() || !file.startTranscoding())
			throw new Error('the transcoder could not read the KTX2 file');
		const format = basis.transcoder_texture_format.cTFRGBA32.value;
		const data = new Uint8Array(file.getImageTranscodedSizeInBytes(level, 0, 0, format));
		if (
			data.byteLength !== width * height * 4 ||
			!file.transcodeImage(data, level, 0, 0, format, 0, -1, -1)
		)
			throw new Error(`the transcoder could not read level ${level} of the KTX2 file`);
		return { width, height, data, srgb: Boolean(file.isSRGB()) };
	} finally {
		file.close();
		file.delete();
	}
}

/**
 * The pixels of an image file: PNG and JPEG files decoded, and the top level of a KTX2 file.
 *
 * @param {Uint8Array} bytes
 * @param {string} mimeType
 * @returns {Promise<Pixels>}
 */
async function sourcePixels(bytes, mimeType) {
	if (mimeType !== 'image/ktx2') return decodeImage(bytes, mimeType);
	const { width, height, data } = await decodeKtx2(bytes);
	return { width, height, data };
}

/**
 * A source image at a texture's size with its gutter filled. The shrink mixes only the texels
 * that the fill copies outward, so no gutter texel darkens an island's edge, and the fill then
 * works at the texture's size, which costs far less memory than at a large source's. The share of
 * gutter counts the texels whose centers no triangle covers.
 *
 * @param {Pixels} image The source image, which the fill may change.
 * @param {TextureJob} job
 * @param {TextureKind} kind
 * @param {number} width The texture's width.
 * @param {number} height The texture's height.
 * @returns {{ pixels: Pixels, gutter: number | null, mask?: Uint8Array, islands?: Uint8Array }}
 *   The texture's pixels, the share of the source's texels that are gutter, and the texture's
 *   fill and island masks; the share is null with no triangles or no island texel.
 */
function paddedPixels(image, job, kind, width, height) {
	const srgb = kind === 'color';
	if (!job.padding || !job.coverage || job.coverage.length === 0)
		return { pixels: resizeImage(image, width, height, srgb), gutter: null };
	const { islands, mask, first } = islandMasks(job.coverage, image, job.codec);
	if (!mask.includes(1)) return { pixels: resizeImage(image, width, height, srgb), gutter: null };
	const shrunk = resizeIslands(image, mask, width, height, srgb);
	// Island texels that the fill does not copy keep their colors: at the source's size from the
	// source, and at another size from the island texels under them. At another size, only the
	// texels whose centers the triangles cover there count as island, and the shrink has left out
	// the dark texels that the fill would give the island's colors first.
	const same = shrunk.image === image;
	let keep = same ? islands : shrunk.mask;
	let from = shrunk.image;
	if (!same && islands.some((island, t) => island === 1 && mask[t] === 0)) {
		const whole = resizeIslands(image, islands, width, height, srgb);
		const centers = centerMask(job.coverage, width, height);
		keep = whole.mask.map((island, t) => island & /** @type {number} */ (centers[t]));
		from = whole.image;
	}
	const masks = { islands: keep, mask: shrunk.mask, first: same ? first : undefined };
	padIslands(shrunk.image, masks, job.padding, kind, from);
	return {
		pixels: shrunk.image,
		gutter: gutterShare(islands) ?? 1,
		mask: shrunk.mask,
		islands: keep,
	};
}

/**
 * The pixels of a texture from its source: the source with its gutter filled, at the texture's
 * size.
 *
 * @param {Pixels} source
 * @param {TextureJob} job
 */
function textureFrom(source, job) {
	const [width, height] = textureSize(source.width, source.height, job.maxSide);
	const goals =
		job.kind === 'color' && job.cutoffs && (width < source.width || height < source.height)
			? job.cutoffs.map((cutoff) => cutCover(source, cutoff))
			: undefined;
	return {
		...paddedPixels(source, job, job.kind, width, height),
		...(goals && { goals }),
		sourceWidth: source.width,
		sourceHeight: source.height,
	};
}

/**
 * The pixels of a texture: the source image with its gutter filled, at the texture's size.
 *
 * @param {TextureJob} job
 * @returns {Promise<{ pixels: Pixels, sourceWidth: number, sourceHeight: number, gutter: number | null, mask?: Uint8Array, goals?: number[] }>}
 */
export async function texturePixels(job) {
	return textureFrom(await sourcePixels(job.bytes, job.mimeType), job);
}

/**
 * The top level of a KTX2 input with its gutter filled, at the texture's size, or why the input
 * should stay as it is: the transcoder cannot read it, it holds sRGB colors where the slot reads
 * linear values or the other way round, or its fill leaves no texel that a mip level would show
 * beside an island. A padding mark in the file never decides; the pixels do.
 *
 * @param {TextureJob} job
 * @returns {Promise<ReturnType<typeof textureFrom> | string>}
 */
async function ktx2Texture(job) {
	let decoded;
	try {
		decoded = await decodeKtx2(job.bytes);
	} catch {
		return 'the transcoder cannot read it';
	}
	const srgb = job.kind === 'color';
	if (decoded.srgb !== srgb) return 'its color space differs from the one its slot reads';
	const source = { width: decoded.width, height: decoded.height, data: decoded.data };
	const [width, height] = textureSize(source.width, source.height, job.maxSide);
	const before =
		width === source.width && height === source.height
			? source.data.slice()
			: resizeImage(source, width, height, srgb).data;
	const texture = textureFrom(source, job);
	if (!texture.mask || !texture.islands) return 'no triangle reads it, or texture padding is off';
	const seam = seamMeasure(
		{ width, height, data: before },
		texture.pixels,
		texture.islands,
		job.padding ?? 0,
		/** @type {import('./padding.js').ImageFormat} */ (job.unbakedCodec ?? job.codec),
		storedLevels(job.bytes),
		wrapOf(/** @type {CoverageGroup[]} */ (job.coverage)),
		job.kind,
	);
	return seam.dark > 0 ? texture : 'no dark texel between its islands needs a second encode';
}

/**
 * One image as a KTX2 file: with every mip level that the encoder makes from it, or, for a level
 * of a baked map or with `mips` false, with the image alone as its only level.
 *
 * @param {any} basis The encoder's module.
 * @param {Pixels} pixels
 * @param {TextureKind} kind
 * @param {Codec} codec
 * @param {boolean} baked
 * @param {boolean} [mips]
 */
function encodeImage(basis, pixels, kind, codec, baked, mips = !baked) {
	const encoder = new basis.BasisEncoder();
	try {
		configure(basis, encoder, kind, codec, baked, mips);
		encoder.setSliceSourceImage(
			0,
			pixels.data,
			pixels.width,
			pixels.height,
			basis.ldr_image_type.cRGBA32.value,
		);
		// Mip levels add a third to the top level. A UASTC block takes 16 bytes for 16 texels, and
		// the room left over covers the file's header, key-value data and a level under one block.
		const out = new Uint8Array(Math.ceil(pixels.width * pixels.height * 2) + 65536);
		const length = encoder.encode(out);
		if (!length) throw new Error('the Basis Universal encoder could not encode the image');
		return out.slice(0, length);
	} finally {
		encoder.delete();
	}
}

/** Where a Basis file's header keeps what a KTX2 file of the same data needs, in bytes. */
const BASIS_HEADER = {
	slices: 14,
	endpoints: 39,
	endpointsAt: 41,
	endpointsLength: 45,
	selectors: 48,
	selectorsAt: 50,
	selectorsLength: 54,
	tablesAt: 57,
	tablesLength: 61,
	slicesAt: 65,
};

/** The bytes of a slice's description in a Basis file, and of an image's in a KTX2 file. */
const BASIS_SLICE = 23;
const KTX2_IMAGE = 20;

/** The bytes at the start of a KTX2 file's ETC1S data, before the descriptions of its images. */
const KTX2_ETC1S_HEAD = 20;

/**
 * A KTX2 file of ETC1S colors with alpha, from levels that the caller made. All the levels share one
 * set of codebooks, which files of one level each could not. The encoder makes a KTX2 file's levels
 * only from the top one, so it writes the levels here as the separate pictures of a Basis file,
 * whose data takes a KTX2 file's places unchanged.
 *
 * @param {any} basis The encoder's module.
 * @param {Pixels[]} levels From the full size down, at least one of them with alpha.
 */
function encodeEtc1sLevels(basis, levels) {
	const top = /** @type {Pixels} */ (levels[0]);
	const encoder = new basis.BasisEncoder();
	/** @type {Uint8Array} */
	let file;
	try {
		configure(basis, encoder, 'color', 'etc1s', false, false);
		encoder.setCreateKTX2File(false);
		encoder.setTexType(basis.basis_texture_type.cBASISTexType2D);
		encoder.setForceAlpha(true);
		levels.forEach((level, k) => {
			encoder.setSliceSourceImage(
				k,
				level.data,
				level.width,
				level.height,
				basis.ldr_image_type.cRGBA32.value,
			);
		});
		const out = new Uint8Array(top.width * top.height * 3 + 65536);
		const length = encoder.encode(out);
		if (!length) throw new Error('the Basis Universal encoder could not encode the levels');
		file = out.slice(0, length);
	} finally {
		encoder.delete();
	}
	// A small KTX2 file with alpha gives the header, the format descriptor and the key-value data.
	const model = encodeImage(
		basis,
		{ width: 4, height: 4, data: new Uint8Array(64) },
		'color',
		'etc1s',
		false,
		false,
	);
	return etc1sKtx2(file, model, levels);
}

/**
 * The ETC1S data of a Basis file, whose pictures are the levels of one texture, as a KTX2 file.
 *
 * @param {Uint8Array} file The Basis file.
 * @param {Uint8Array} model A KTX2 file of the same format, whose header the result takes.
 * @param {Pixels[]} levels
 */
function etc1sKtx2(file, model, levels) {
	const from = new DataView(file.buffer, file.byteOffset, file.byteLength);
	const u16 = (/** @type {number} */ at) => from.getUint16(at, true);
	const u24 = (/** @type {number} */ at) => u16(at) | (from.getUint8(at + 2) << 16);
	const u32 = (/** @type {number} */ at) => from.getUint32(at, true);
	const H = BASIS_HEADER;
	const codebooks = [
		file.subarray(u32(H.endpointsAt), u32(H.endpointsAt) + u24(H.endpointsLength)),
		file.subarray(u32(H.selectorsAt), u32(H.selectorsAt) + u24(H.selectorsLength)),
		file.subarray(u32(H.tablesAt), u32(H.tablesAt) + u32(H.tablesLength)),
	];
	/** @type {{ color: Uint8Array, alpha: Uint8Array }[]} */
	const slices = levels.map(() => ({ color: new Uint8Array(0), alpha: new Uint8Array(0) }));
	for (let k = 0; k < u24(H.slices); k++) {
		const at = u32(H.slicesAt) + k * BASIS_SLICE;
		const data = file.subarray(u32(at + 13), u32(at + 13) + u32(at + 17));
		const level = /** @type {(typeof slices)[number]} */ (slices[u24(at)]);
		if ((from.getUint8(at + 4) & 1) !== 0) level.alpha = data;
		else level.color = data;
	}
	const head = new DataView(model.buffer, model.byteOffset, model.byteLength);
	const descriptors = model.subarray(
		head.getUint32(48, true),
		head.getUint32(56, true) + head.getUint32(60, true),
	);
	const descriptorsAt = KTX2_INDEX_END + levels.length * KTX2_LEVEL_ENTRY;
	const descriptorsEnd = descriptorsAt + descriptors.byteLength;
	const sharedAt = Math.ceil(descriptorsEnd / KTX2_SGD_ALIGN) * KTX2_SGD_ALIGN;
	const imagesEnd = KTX2_ETC1S_HEAD + levels.length * KTX2_IMAGE;
	const shared = codebooks.reduce((sum, part) => sum + part.byteLength, imagesEnd);
	let end = sharedAt + shared;
	const starts = levels.map(() => 0);
	for (let level = levels.length - 1; level >= 0; level--) {
		const { color, alpha } = /** @type {(typeof slices)[number]} */ (slices[level]);
		starts[level] = end;
		end += color.byteLength + alpha.byteLength;
	}
	const out = new Uint8Array(end);
	const view = new DataView(out.buffer);
	const top = /** @type {Pixels} */ (levels[0]);
	out.set(model.subarray(0, 48));
	view.setUint32(20, top.width, true);
	view.setUint32(24, top.height, true);
	view.setUint32(40, levels.length, true);
	view.setUint32(48, descriptorsAt, true);
	view.setUint32(52, head.getUint32(52, true), true);
	view.setUint32(56, descriptorsAt + head.getUint32(56, true) - head.getUint32(48, true), true);
	view.setUint32(60, head.getUint32(60, true), true);
	view.setBigUint64(64, BigInt(sharedAt), true);
	view.setBigUint64(72, BigInt(shared), true);
	out.set(descriptors, descriptorsAt);
	view.setUint16(sharedAt, u16(H.endpoints), true);
	view.setUint16(sharedAt + 2, u16(H.selectors), true);
	let at = sharedAt + imagesEnd;
	codebooks.forEach((part, k) => {
		view.setUint32(sharedAt + 4 + k * 4, part.byteLength, true);
		out.set(part, at);
		at += part.byteLength;
	});
	slices.forEach(({ color, alpha }, level) => {
		const start = /** @type {number} */ (starts[level]);
		const entry = KTX2_INDEX_END + level * KTX2_LEVEL_ENTRY;
		view.setBigUint64(entry, BigInt(start), true);
		view.setBigUint64(entry + 8, BigInt(color.byteLength + alpha.byteLength), true);
		out.set(color, start);
		out.set(alpha, start + color.byteLength);
		// The image's flags and the color's offset stay 0.
		const image = sharedAt + KTX2_ETC1S_HEAD + level * KTX2_IMAGE;
		view.setUint32(image + 8, color.byteLength, true);
		view.setUint32(image + 12, color.byteLength, true);
		view.setUint32(image + 16, alpha.byteLength, true);
	});
	return out;
}

/**
 * Encodes a texture as a KTX2 file with every mip level. A baked metal-rough map encodes each of
 * its own levels alone, then joins them, since the encoder makes levels only from the top one.
 * A KTX2 input that the fill would barely change, or that the transcoder cannot read, comes
 * back unchanged, so it does not lose detail to a second encode.
 *
 * @param {TextureJob} job
 * @returns {Promise<EncodedTexture>}
 */
export async function encodeTexture(job) {
	const basis = await loadEncoder();
	const start = performance.now();
	const prepared =
		job.mimeType === 'image/ktx2' ? await ktx2Texture(job) : await texturePixels(job);
	if (typeof prepared === 'string') {
		const [width, height] = ktx2Size(job.bytes);
		return {
			ktx2: job.bytes,
			width,
			height,
			sourceWidth: width,
			sourceHeight: height,
			alpha: false,
			ms: performance.now() - start,
			padding: 0,
			gutter: null,
			kept: prepared,
		};
	}
	const { pixels, sourceWidth, sourceHeight, gutter, goals } = prepared;
	const bake = job.bake;
	const normal = bake && (await bakeNormal(bake));
	let ktx2;
	if (bake && normal) {
		const [width, height] = textureSize(normal.width, normal.height, job.maxSide);
		const normals = paddedPixels(normal, job, 'normal', width, height).pixels;
		const levels = bakeLevels(pixels, normals, bake.scale, bake.factor);
		ktx2 = joinLevels(levels.map((level) => encodeImage(basis, level, job.kind, job.codec, true)));
	} else if (job.cutoffs && job.kind === 'color' && hasAlpha(pixels))
		ktx2 = encodeCut(basis, pixels, job.codec, job.cutoffs, goals);
	else ktx2 = encodeImage(basis, pixels, job.kind, (bake && job.unbakedCodec) || job.codec, false);
	const padded = gutter !== null && gutter > 0;
	if (padded) ktx2 = withKeyValue(ktx2, PADDING_KEY, String(job.padding));
	if (bake && normal) ktx2 = withKeyValue(ktx2, BAKE_KEY, '1');
	return {
		ktx2,
		width: pixels.width,
		height: pixels.height,
		sourceWidth,
		sourceHeight,
		alpha: hasAlpha(pixels),
		ms: performance.now() - start,
		padding: padded ? /** @type {number} */ (job.padding) : 0,
		gutter,
		kept: false,
		...(bake && !normal && { unbaked: 'the transcoder cannot read its KTX2 normal map' }),
	};
}

/**
 * The pixels of a bake's normal map, or undefined for a KTX2 file that the transcoder cannot
 * read, so the metal-rough map encodes without the bake.
 *
 * @param {NonNullable<TextureJob['bake']>} bake
 */
async function bakeNormal(bake) {
	if (bake.mimeType !== 'image/ktx2') return sourcePixels(bake.bytes, bake.mimeType);
	try {
		return await sourcePixels(bake.bytes, bake.mimeType);
	} catch {
		return undefined;
	}
}

/**
 * Encodes pixels as a KTX2 file, on this thread: with every mip level, or with the image alone as
 * its only level.
 *
 * @param {Pixels} pixels
 * @param {TextureKind} kind
 * @param {Codec} codec
 * @param {boolean} [mips] True to make every mip level from the image.
 * @param {readonly number[]} [cutoffs] The alpha cutoffs whose shares of a color map every mip level
 *   keeps.
 */
export async function encodePixels(pixels, kind, codec, mips = true, cutoffs) {
	const basis = await loadEncoder();
	if (mips && cutoffs && kind === 'color' && hasAlpha(pixels))
		return encodeCut(basis, pixels, codec, cutoffs);
	return encodeImage(basis, pixels, kind, codec, false, mips);
}

/**
 * A color map that materials cut at `cutoffs`, as a KTX2 file whose mip levels each keep the share
 * that the cuts keep at the full size, or of a larger source, with the mark that says so.
 *
 * @param {any} basis The encoder's module.
 * @param {Pixels} pixels
 * @param {Codec} codec
 * @param {readonly number[]} cutoffs
 * @param {readonly number[]} [goals] The share that each cut keeps of the larger source.
 */
function encodeCut(basis, pixels, codec, cutoffs, goals) {
	const levels = cutLevels(pixels, cutoffs, goals);
	const ktx2 =
		codec === 'etc1s'
			? encodeEtc1sLevels(basis, levels)
			: joinLevels(levels.map((level) => encodeImage(basis, level, 'color', codec, true)));
	return withKeyValue(ktx2, CUTOFF_KEY, cutoffs.join(' '));
}

/** The bytes of a KTX2 file before its level index: its identifier, header and data index. */
const KTX2_INDEX_END = 80;

/** The bytes of each entry of a KTX2 file's level index. */
const KTX2_LEVEL_ENTRY = 24;

/**
 * One KTX2 file from files of one level each, the full size first, all with the same format
 * and supercompression that keeps each level apart, as UASTC with Zstandard does. The file takes
 * the first file's header, format descriptor and key-value data, and stores the levels from the
 * smallest up, packed with no padding, as the encoder lays out its own levels.
 *
 * @param {Uint8Array[]} files
 * @returns {Uint8Array}
 */
export function joinLevels(files) {
	const parts = files.map((file) => {
		const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
		const u32 = (/** @type {number} */ at) => view.getUint32(at, true);
		const u64 = (/** @type {number} */ at) => Number(view.getBigUint64(at, true));
		if (u32(40) !== 1) throw new Error('each KTX2 file to join must hold one level');
		if (u64(64) !== 0) throw new Error('KTX2 levels that share supercompression data cannot join');
		const offset = u64(KTX2_INDEX_END);
		const length = u64(KTX2_INDEX_END + 8);
		return {
			view,
			data: file.subarray(offset, offset + length),
			uncompressed: u64(KTX2_INDEX_END + 16),
		};
	});
	const first = /** @type {(typeof parts)[number]} */ (parts[0]);
	const head = first.view;
	const source = new Uint8Array(head.buffer, head.byteOffset, head.byteLength);
	const dfd = head.getUint32(48, true);
	const kvd = head.getUint32(56, true);
	const kvdLength = head.getUint32(60, true);
	const descriptors = source.subarray(dfd, kvd + kvdLength);
	const dfdAt = KTX2_INDEX_END + parts.length * KTX2_LEVEL_ENTRY;
	let end = dfdAt + descriptors.byteLength;
	const offsets = parts.map(() => 0);
	for (let level = parts.length - 1; level >= 0; level--) {
		offsets[level] = end;
		end += /** @type {(typeof parts)[number]} */ (parts[level]).data.byteLength;
	}
	const out = new Uint8Array(end);
	const view = new DataView(out.buffer);
	out.set(source.subarray(0, 48));
	view.setUint32(40, parts.length, true);
	view.setUint32(48, dfdAt, true);
	view.setUint32(52, head.getUint32(52, true), true);
	view.setUint32(56, dfdAt + (kvd - dfd), true);
	view.setUint32(60, kvdLength, true);
	out.set(descriptors, dfdAt);
	parts.forEach((part, level) => {
		const entry = KTX2_INDEX_END + level * KTX2_LEVEL_ENTRY;
		const at = /** @type {number} */ (offsets[level]);
		view.setBigUint64(entry, BigInt(at), true);
		view.setBigUint64(entry + 8, BigInt(part.data.byteLength), true);
		view.setBigUint64(entry + 16, BigInt(part.uncompressed), true);
		out.set(part.data, at);
	});
	return out;
}

/**
 * The key of the KTX2 key-value entry that marks a texture whose gutter the tool filled: its
 * value is the ring, in texels. A later run keeps such a file as it is, since a second encode
 * would only lose detail.
 */
export const PADDING_KEY = 'null3d.texturePadding';

/**
 * The key of the KTX2 key-value entry that marks a metal-rough map whose levels took the
 * roughness bake, so a later run that keeps the file still counts it as baked.
 */
export const BAKE_KEY = 'null3d.roughnessBake';

/**
 * The key of the KTX2 key-value entry that marks a color map whose mip levels keep the share of
 * the map that a cut keeps at the full size: its value is the map's alpha at each cut, split by
 * spaces. A later encode of
 * the file, which starts from its top level, reads it to make such levels again.
 */
export const CUTOFF_KEY = 'null3d.alphaCutoff';

/**
 * The alpha cutoffs that a KTX2 file's levels were made for, or undefined for a file without the
 * mark or with a value outside 0 to 1.
 *
 * @param {Uint8Array} ktx2
 */
export function cutoffMarks(ktx2) {
	const values = (keyValue(ktx2, CUTOFF_KEY) ?? '').split(' ').map(Number);
	return values.every((value) => value > 0 && value <= 1) ? values : undefined;
}

/**
 * The ring that a KTX2 file's padding mark gives, or 0 when it has none or its value is not a
 * whole number from 1 up.
 *
 * @param {Uint8Array} ktx2
 */
export function paddingMark(ktx2) {
	const value = keyValue(ktx2, PADDING_KEY);
	return value && /^[1-9][0-9]*$/.test(value) ? Number(value) : 0;
}

/**
 * The key-value entries of a KTX2 file, in their order.
 *
 * @param {Uint8Array} ktx2
 * @returns {[string, Uint8Array][]}
 */
function keyValues(ktx2) {
	if (ktx2.byteLength < KTX2_INDEX_END) return [];
	const view = new DataView(ktx2.buffer, ktx2.byteOffset, ktx2.byteLength);
	const start = view.getUint32(56, true);
	const end = start + view.getUint32(60, true);
	/** @type {[string, Uint8Array][]} */
	const entries = [];
	for (let at = start; at + 4 <= end && end <= ktx2.byteLength; ) {
		const length = view.getUint32(at, true);
		const entry = ktx2.subarray(at + 4, at + 4 + length);
		const split = entry.indexOf(0);
		if (split < 0) break;
		entries.push([new TextDecoder().decode(entry.subarray(0, split)), entry.subarray(split + 1)]);
		at += 4 + length + ((4 - (length % 4)) % 4);
	}
	return entries;
}

/**
 * The value of a KTX2 file's key-value entry as text, without its closing zero, or undefined
 * when the file has no such entry.
 *
 * @param {Uint8Array} ktx2
 * @param {string} key
 */
export function keyValue(ktx2, key) {
	const value = keyValues(ktx2).find(([k]) => k === key)?.[1];
	if (!value) return undefined;
	const text = value.at(-1) === 0 ? value.subarray(0, -1) : value;
	return new TextDecoder().decode(text);
}

/** The alignment of KTX2 supercompression data. */
const KTX2_SGD_ALIGN = 8;

/** The alignment of the levels of a KTX2 file of Basis Universal data with no supercompression. */
const KTX2_LEVEL_ALIGN = 16;

/**
 * A KTX2 file with one key-value entry set to a text value, the entries sorted by key as the
 * format asks. The format descriptor, supercompression data and levels keep their bytes. The data
 * after the entries starts at the first place the format allows: the next multiple of 8 for
 * supercompression data, the next multiple of 16 for levels with no supercompression, or right
 * after the entries for supercompressed levels.
 *
 * @param {Uint8Array} ktx2
 * @param {string} key
 * @param {string} value
 * @returns {Uint8Array}
 */
export function withKeyValue(ktx2, key, value) {
	const text = new TextEncoder();
	const entries = keyValues(ktx2).filter(([k]) => k !== key);
	entries.push([key, text.encode(`${value}\0`)]);
	entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	const blocks = entries.map(([k, v]) => {
		const body = new Uint8Array([...text.encode(k), 0, ...v]);
		const block = new Uint8Array(4 + body.byteLength + ((4 - (body.byteLength % 4)) % 4));
		new DataView(block.buffer).setUint32(0, body.byteLength, true);
		block.set(body, 4);
		return block;
	});
	const kvdLength = blocks.reduce((sum, block) => sum + block.byteLength, 0);
	const view = new DataView(ktx2.buffer, ktx2.byteOffset, ktx2.byteLength);
	const levels = Math.max(1, view.getUint32(40, true));
	const supercompressed = view.getUint32(44, true) !== 0;
	const dfd = view.getUint32(48, true);
	const dfdLength = view.getUint32(52, true);
	const sgd = Number(view.getBigUint64(64, true));
	const sgdLength = Number(view.getBigUint64(72, true));
	const offsets = Array.from({ length: levels }, (_, l) =>
		Number(view.getBigUint64(KTX2_INDEX_END + l * KTX2_LEVEL_ENTRY, true)),
	);
	// Everything from the supercompression data, or the first level, to the end moves as one.
	const tail = sgdLength > 0 ? sgd : Math.min(...offsets);
	const kvdAt = dfd + dfdLength;
	const kvdEnd = kvdAt + kvdLength;
	const align = sgdLength > 0 ? KTX2_SGD_ALIGN : supercompressed ? 1 : KTX2_LEVEL_ALIGN;
	const shift = Math.ceil(kvdEnd / align) * align - tail;
	const out = new Uint8Array(ktx2.byteLength + shift);
	const outView = new DataView(out.buffer);
	out.set(ktx2.subarray(0, kvdAt));
	outView.setUint32(56, kvdLength > 0 ? kvdAt : 0, true);
	outView.setUint32(60, kvdLength, true);
	if (sgdLength > 0) outView.setBigUint64(64, BigInt(sgd + shift), true);
	offsets.forEach((offset, l) => {
		outView.setBigUint64(KTX2_INDEX_END + l * KTX2_LEVEL_ENTRY, BigInt(offset + shift), true);
	});
	let at = kvdAt;
	for (const block of blocks) {
		out.set(block, at);
		at += block.byteLength;
	}
	out.set(ktx2.subarray(tail), tail + shift);
	return out;
}
