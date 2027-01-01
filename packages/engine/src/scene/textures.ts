// Textures as a sketch makes them: from decoded images, from data, and through the loading calls
// of assets.ts. The engine core gives each texture a layer of a texture array that textures of
// its size, format and mip levels share, and a sampler. An image travels to the thread that
// draws; data goes into engine memory. Either uploads in its turn, a band of rows per frame
// within the frame's upload budget, and then makes its mip levels on the GPU. Texels from a KTX2
// file (ktx2.ts) go into engine memory with every mip level, often in a compressed format. Until
// its texels are on the GPU, a material draws as without the map.

import { fullChain, textureBytes } from '../../textures/memory.js';
import { DEV } from '../errors/checks';
import { EngineError } from '../errors/engine-error';
import {
	BACKGROUND_VALUE_COUNT,
	TEXTURE_FILTER_LINEAR,
	TEXTURE_FILTER_NEAREST,
	TEXTURE_FORMAT_ASTC,
	TEXTURE_FORMAT_ASTC_SRGB,
	TEXTURE_FORMAT_BC6H,
	TEXTURE_FORMAT_BC7,
	TEXTURE_FORMAT_BC7_SRGB,
	TEXTURE_FORMAT_ETC2_RGB,
	TEXTURE_FORMAT_ETC2_RGB_SRGB,
	TEXTURE_FORMAT_ETC2_RGBA,
	TEXTURE_FORMAT_ETC2_RGBA_SRGB,
	TEXTURE_FORMAT_HALF_FLOAT,
	TEXTURE_FORMAT_LINEAR,
	TEXTURE_FORMAT_SHARED_EXPONENT,
	TEXTURE_FORMAT_SRGB,
	TEXTURE_MAX_DEPTH,
	TEXTURE_OPTION_MAX_ANISOTROPY,
	TEXTURE_OPTION_MEMORY_BUDGET_KIB,
	TEXTURE_OPTION_READ_AS_ARRAY,
	TEXTURE_OPTION_UPLOAD_BUDGET,
	TEXTURE_PREMULTIPLIED_ALPHA,
	TEXTURE_STAT_BUDGET_EPOCH,
	TEXTURE_STAT_DROPPED_LEVELS,
	TEXTURE_STAT_DROPPED_TEXTURES,
	TEXTURE_STAT_DROPPED_TOTAL,
	TEXTURE_STAT_EMPTY,
	TEXTURE_STAT_HELD_BACK_LEVELS,
	TEXTURE_STAT_IMAGES_SENT,
	TEXTURE_STAT_LARGEST_FRAME_BYTES,
	TEXTURE_STAT_LAST_FRAME_BYTES,
	TEXTURE_STAT_MAX_ANISOTROPY,
	TEXTURE_STAT_MAX_SIZE,
	TEXTURE_STAT_MEMORY_BUDGET,
	TEXTURE_STAT_MEMORY_BYTES,
	TEXTURE_STAT_MEMORY_FLOOR,
	TEXTURE_STAT_RELOAD_LEVEL,
	TEXTURE_STAT_RELOAD_TEXTURE,
	TEXTURE_STAT_TEXTURE_BYTES,
	TEXTURE_STAT_UPLOAD_BUDGET,
	TEXTURE_STAT_UPLOADING,
	TEXTURE_STAT_WAITING,
	TEXTURE_STAT_WAITING_FULL_GROUPS,
	TEXTURE_STAT_WAITING_GROUPS,
	TEXTURE_WRAP_CLAMP,
	TEXTURE_WRAP_MIRROR,
	TEXTURE_WRAP_REPEAT,
} from '../generated/core';
import {
	limitBytes,
	limitKiB,
	type QualitySettingName,
	type QualitySettings,
} from '../quality/presets';
import type { GeneratorSource, ImageSender } from '../shared/images';
import { VIDEO_FOLLOW, type VideoFollowMessage, type VideoFrameMessage } from '../shared/videos';
import type { CacheStore, DerivedCache } from './derived-cache';
import type { EnvironmentFormat } from './environment';
import { toHalfFloats } from './half-float';
import type { CoreMemory } from './memory';
import { checkPass, type RenderPass } from './render';
import { ResidencyGroups } from './residency';

/**
 * What texture coordinates outside 0 to 1 read. `clamp` reads the texel at the edge, `repeat`
 * repeats the texture, and `mirror` repeats it with every other copy mirrored.
 *
 * @category api/textures
 */
export type TextureWrap = 'clamp' | 'repeat' | 'mirror';

/**
 * How texels are read between their centers and between mip levels: blended (`linear`), or the
 * nearest one (`nearest`), which keeps pixel art sharp.
 *
 * @category api/textures
 */
export type TextureFilter = 'linear' | 'nearest';

/**
 * `srgb` for colors, which sampling turns into linear values, or `linear` for data such as
 * normals, roughness and metalness, which sampling reads as they are.
 *
 * @category api/textures
 */
export type TextureColorSpace = 'srgb' | 'linear';

/**
 * How a texture stores its texels on the GPU: `rgba8unorm`, four 8-bit channels, or
 * `rgba16float`, four 16-bit floats for values outside 0 to 1.
 *
 * @category api/textures
 */
export type TextureFormat = 'rgba8unorm' | 'rgba16float';

/**
 * A compressed format, which stores blocks of 4 x 4 texels in a quarter or an eighth of the GPU
 * memory of `rgba8unorm`. A texture from a KTX2 file takes the one that the device supports:
 * `astc-4x4-unorm`, `bc7-rgba-unorm`, `etc2-rgb8unorm` without alpha or `etc2-rgba8unorm` with
 * it. A KTX2 file of high dynamic range data becomes `bc6h-rgb-ufloat`, which holds three half
 * floats per texel and no alpha, where the device has BC formats. The names are WebGPU's, and a
 * texture's `colorSpace` says whether sampling decodes sRGB.
 *
 * @category api/textures
 */
export type CompressedTextureFormat =
	| 'astc-4x4-unorm'
	| 'bc6h-rgb-ufloat'
	| 'bc7-rgba-unorm'
	| 'etc2-rgb8unorm'
	| 'etc2-rgba8unorm';

/**
 * Texel data: bytes for `rgba8unorm`, and for `rgba16float` either half floats as 16-bit words or
 * 32-bit floats, which the engine turns into half floats. A 32-bit float outside the half float range
 * of -65,504 to 65,504 takes the nearer end of it, because an infinite texel would draw black.
 *
 * @category api/textures
 */
export type TextureDataArray = Uint8Array | Uint8ClampedArray | Uint16Array | Float32Array;

/**
 * The order that a load's textures take among their residency group's own. A higher priority
 * uploads earlier, before lower-priority textures of the same group and stage.
 *
 * @category api/textures
 */
export interface UploadOrderOptions {
	/**
	 * A whole number from -128 to 127, higher first. The default is 0. The queue keeps the first
	 * view's first maps before later groups and full chains whatever the priority; among the
	 * textures that share a group and stage, it orders by this number. Throws E1208 for a value out
	 * of range.
	 */
	priority?: number;
}

/**
 * How a texture's first map uploads before its full chain, so the first frame draws reduced
 * detail.
 *
 * @category api/textures
 */
export interface ProgressiveOptions {
	/**
	 * True to upload a chain without its largest levels first, and the full chain behind it: the
	 * first frame draws the reduced detail, and `engine.resident(group, { full: true })` resolves
	 * once every full chain is up. The default is false. It acts on textures loaded from a file,
	 * through `assets.loadTexture` and `assets.loadGltf`, and a KTX2 file's data counts as a file.
	 * `textures.fromData` brings one level, and `textures.fromImageBitmap`, `fromCanvas` and
	 * `fromVideo` make one whole image or follow a live source: there it uploads whole, and the
	 * option does nothing. A texture of one mip level, or an image with `mipmaps: false`, holds back
	 * nothing.
	 */
	progressive?: boolean;
	/**
	 * The largest mip levels that the first map leaves out: a whole number from 1 to 3, or 1 by
	 * default. `2` holds back levels 0 and 1, so the first map is a quarter of the size each way.
	 * A small texture holds back what it can. Throws E1208 for a value out of range, and for this
	 * option without `progressive: true`.
	 */
	holdBackLevels?: number;
}

/**
 * How a texture stores and samples its texels. Every call that makes a texture takes them.
 *
 * @category api/textures
 */
export interface TextureOptions extends UploadOrderOptions, ProgressiveOptions {
	/**
	 * `srgb` for color maps, such as a base color, and `linear` for data maps, such as normal,
	 * roughness, metalness and occlusion maps. The default is `srgb` for images and `linear` for
	 * data.
	 */
	colorSpace?: TextureColorSpace;
	/** Along u, then v, or one value for both. The default is `clamp`. */
	wrap?: TextureWrap | readonly [TextureWrap, TextureWrap];
	/** The filter of magnified and minified texels and between mip levels. The default is `linear`. */
	filter?: TextureFilter;
	/**
	 * True to make mip levels on the GPU after each upload, so the texture does not shimmer where
	 * it covers few pixels. The default is true for images and false for data. `rgba16float`
	 * textures have no mip levels.
	 */
	mipmaps?: boolean;
	/**
	 * Samples along the direction of steepest change, a whole number from 1 to 16, which keeps a
	 * texture sharp on a surface seen at a slant. The quality preset caps it, and a `nearest`
	 * filter turns it off. The default is 1, which is off.
	 */
	anisotropy?: number;
	/**
	 * The set of texture coordinates that materials read the texture at: 0 for the first, 1 for
	 * the second. The default is 0.
	 */
	uvSet?: 0 | 1;
	/**
	 * The residency group that the texture belongs to, a name of your choice. The first frame waits
	 * only for the textures of `'first-view'`, the default. A later group's textures upload after
	 * those of each group that the scene named before it, and `engine.resident(group)` resolves once
	 * they are on the GPU. A scene names at most 30 groups, the first view among them. Throws E1226
	 * for a name that is not a non-empty string, and for a 31st group.
	 */
	group?: string;
}

/**
 * A rectangle of a canvas: the column and row of its top-left texel, counted from the canvas's
 * top-left corner, and how many texels it spans.
 *
 * @category api/textures
 */
export interface CanvasRect {
	/** The left column of the rectangle, from 0 to the canvas's width less one. */
	x: number;
	/** The top row of the rectangle, from 0 to the canvas's height less one. */
	y: number;
	/** Texels across, at least 1 and at most the canvas's width less `x`. */
	width: number;
	/** Texels down, at least 1 and at most the canvas's height less `y`. */
	height: number;
}

/**
 * What `textures.fromCanvas` takes: the options of every texture, and how often the engine reads
 * the canvas.
 *
 * @category api/textures
 */
export interface CanvasTextureOptions extends TextureOptions {
	/**
	 * The most times per second that `texture.refresh` reads the canvas. A refresh that comes
	 * sooner does not read it: the next refresh covers its rectangle too. The default is 0, which
	 * reads the canvas at every call.
	 */
	refreshHz?: number;
}

/**
 * A texture's link to a canvas: where it reads pixels, and the rectangles that still have to
 * upload.
 */
interface CanvasSource {
	readonly context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
	readonly width: number;
	readonly height: number;
	readonly refreshHz: number;
	/** The sketch time of the last refresh that read the canvas. */
	lastRefresh: number;
	/** True while a change waits for the next refresh to read the canvas. */
	dirty: boolean;
	/** The change's rectangle in the canvas's coordinates, while `dirty` is true. */
	dirtyLeft: number;
	dirtyTop: number;
	dirtyRight: number;
	dirtyBottom: number;
	/** True while the last read may still wait to upload, with its rectangle. */
	sent: boolean;
	sentLeft: number;
	sentTop: number;
	sentRight: number;
	sentBottom: number;
	/**
	 * A one-texel `ImageData`, kept while the texture follows the canvas. Each refresh reads the
	 * canvas into a new `ImageData`, whose hidden class V8 holds only weakly. With no `ImageData`
	 * alive, a full garbage collection frees the class, and V8 discards the optimized code of the
	 * refresh, which then compiles again over the next seconds. Any live `ImageData` keeps the
	 * class, so this one is made without a read of the canvas.
	 */
	readonly keeper: ImageData;
}

/**
 * A texture's link to a video on the page, which `engine.registerVideo` registered under its name.
 */
interface VideoSource {
	readonly name: string;
}

/**
 * The numbers in each texel of `textures.fromData`'s data: four, red, green, blue and alpha, or
 * three, red, green and blue, which the engine gives an alpha of 255.
 *
 * @category api/textures
 */
export type TextureSourceFormat = 'rgb8' | 'rgba8';

/**
 * A texture's size and texels for `textures.fromData`, with its options.
 *
 * @category api/textures
 */
export interface TextureData extends TextureOptions {
	/** Texels in each row, from 1 up to `textures.maxSize`. */
	width: number;
	/** Rows in each layer, from 1 up to `textures.maxSize`. */
	height: number;
	/** Layers, from 1 to 256. The default is 1. */
	depth?: number;
	/** The default is `rgba8unorm`. */
	format?: TextureFormat;
	/**
	 * The numbers in each texel of `data`: `'rgba8'`, the default, or `'rgb8'`, which needs a
	 * `Uint8Array` or a `Uint8ClampedArray` and gives every texel an alpha of 255. An `rgb8`
	 * source takes no `rgba16float` texture.
	 */
	sourceFormat?: TextureSourceFormat;
	/**
	 * True to read the rows of `data` from the top down, so its first row is the top of a plane.
	 * The default is false, which puts the first row at v = 0. The engine turns the rows over as
	 * it writes them into engine memory.
	 */
	flipY?: boolean;
	/**
	 * Four numbers per texel, from the first row to the last, layer after layer, or three for an
	 * `rgb8` source. The first row is at v = 0 unless `flipY` is true. A plane whose texture
	 * coordinates count v upward from its bottom shows that row at the bottom; a glTF mesh counts
	 * v from the top of its image, so it reads that row at the top.
	 */
	data: TextureDataArray;
	/**
	 * Makes the texels again, in the size, format and row order of `data`. The engine calls it once
	 * after the browser takes the GPU away, before the first frame on the new device, and only
	 * where it kept no copy of the texels. Without it, such a texture draws without its map until
	 * `texture.update` gives it texels. Return the texels that the texture should hold at that
	 * time, and read no large arrays of your own, which would stay in memory for it. The first
	 * frame after the loss waits for the function, so a slow one delays the picture. When it
	 * throws, or returns data that does not fit the texture, `onSketchError` receives E1208, and
	 * the texture draws without its map.
	 */
	remake?: () => TextureDataArray;
}

/**
 * The GPU memory that textures take, against the quality setting `textureMemoryMiB`, and the mip
 * levels that the engine dropped to stay under it, as `quality.textureMemory` reports them.
 *
 * @category api/quality
 */
export interface TextureMemory {
	/** The GPU bytes that every texture takes now, with the free layers of their texture arrays. */
	readonly bytes: number;
	/**
	 * The GPU bytes that textures may take: `textureMemoryMiB` in bytes, or `Infinity` for no limit.
	 */
	readonly budgetBytes: number;
	/** The largest mip levels that the engine dropped, over every texture. */
	readonly droppedLevels: number;
	/** The textures that hold fewer mip levels than their own. */
	readonly droppedTextures: number;
}

/**
 * @internal Loads a texture's texels again from its file without the largest `level` mip levels,
 * and gives them to `target`, a hidden texture of that size.
 */
export type TextureReloader = (level: number, target: Texture) => Promise<void>;

/** Sends a message from the sketch to the page, as the sketch's `page.post` does. */
export type PageSender = (type: string, data?: unknown) => void;

/** The loads again that run at once, at most, so a burst of them does not crowd the network. */
const RELOADS_AT_ONCE = 2;
/** The waits before a file that did not load again is asked for once more, in milliseconds. */
const RELOAD_WAITS_MS = [1000, 4000, 16_000];

/** Numbers of the texture uploads. */
export interface TextureUploads {
	/** Texel bytes that the last recorded frame uploads. */
	lastFrameBytes: number;
	/** The most texel bytes that any frame uploaded. */
	largestFrameBytes: number;
	/** Textures whose texels are not on the GPU yet. */
	waiting: number;
}

const WRAPS: Record<TextureWrap, number> = {
	clamp: TEXTURE_WRAP_CLAMP,
	repeat: TEXTURE_WRAP_REPEAT,
	mirror: TEXTURE_WRAP_MIRROR,
};

const FILTERS: Record<TextureFilter, number> = {
	linear: TEXTURE_FILTER_LINEAR,
	nearest: TEXTURE_FILTER_NEAREST,
};

const COLOR_SPACES: Record<TextureColorSpace, true> = { srgb: true, linear: true };

const FORMATS: Record<TextureFormat, true> = { rgba8unorm: true, rgba16float: true };

/** Every format that a texture stores its texels in. */
type AnyTextureFormat = TextureFormat | CompressedTextureFormat | EnvironmentFormat;

/** The formats of high dynamic range texels, which hold linear values alone. */
const HDR_FORMATS: ReadonlySet<AnyTextureFormat> = new Set([
	'rgba16float',
	'rgb9e5ufloat',
	'bc6h-rgb-ufloat',
]);

/** The core's code of each format, in linear values and in sRGB. */
const FORMAT_CODES: Record<AnyTextureFormat, readonly [number, number]> = {
	rgba8unorm: [TEXTURE_FORMAT_LINEAR, TEXTURE_FORMAT_SRGB],
	rgba16float: [TEXTURE_FORMAT_HALF_FLOAT, TEXTURE_FORMAT_HALF_FLOAT],
	rgb9e5ufloat: [TEXTURE_FORMAT_SHARED_EXPONENT, TEXTURE_FORMAT_SHARED_EXPONENT],
	'astc-4x4-unorm': [TEXTURE_FORMAT_ASTC, TEXTURE_FORMAT_ASTC_SRGB],
	'bc6h-rgb-ufloat': [TEXTURE_FORMAT_BC6H, TEXTURE_FORMAT_BC6H],
	'bc7-rgba-unorm': [TEXTURE_FORMAT_BC7, TEXTURE_FORMAT_BC7_SRGB],
	'etc2-rgb8unorm': [TEXTURE_FORMAT_ETC2_RGB, TEXTURE_FORMAT_ETC2_RGB_SRGB],
	'etc2-rgba8unorm': [TEXTURE_FORMAT_ETC2_RGBA, TEXTURE_FORMAT_ETC2_RGBA_SRGB],
};

/** @internal Texels from a file, with the mip levels that it holds. */
export interface FileTexels {
	width: number;
	height: number;
	/** Layers: 1, or more for an array texture. */
	depth: number;
	/** Mip levels, from level 0: all that the file holds, or 1. */
	levels: number;
	format: AnyTextureFormat;
	/** The color space that the file names, which the options can change. */
	colorSpace: TextureColorSpace;
	/** Tightly packed rows, of blocks in a compressed format: each level's layers in turn. */
	texels: Uint8Array;
}

/**
 * @internal Texels that a data texture brings, level 0 first and then each higher level. The
 * texture holds every level, and the memory budget keeps them, because its texels come from no
 * file that could load them again.
 */
export interface DataTexels {
	width: number;
	height: number;
	/** Layers: 1, or more for an array texture. */
	depth: number;
	/** Mip levels, from level 0. */
	levels: number;
	format: TextureFormat;
	colorSpace: TextureColorSpace;
	/** Tightly packed rows, level after level. */
	texels: Uint8Array;
}

/** The mip levels that a progressive first map leaves out, as the core clamps them. */
function heldBackLevels(
	width: number,
	height: number,
	mipmapped: boolean,
	requested: number,
): number {
	const chain = mipmapped ? fullChain(width, height) : 1;
	if (chain < 2) return 0;
	return Math.min(requested, 3, chain - 1);
}

/** The held-back levels that the options ask for: none unless progressive, and 1 by default. */
function requestedHoldBack(options: ProgressiveOptions): number {
	return options.progressive ? (options.holdBackLevels ?? 1) : 0;
}

/**
 * @internal Refuses an anisotropy that is not a whole number from 1 to 16. A texture checks it as
 * it is made, in development builds; a model's load checks it in every build, before it downloads.
 */
export function checkAnisotropy(anisotropy: unknown, call: string): void {
	const value = anisotropy as number;
	if (!(Number.isInteger(value) && value >= 1 && value <= 16))
		throw invalid(call, `got the anisotropy ${quote(value)}: give a whole number from 1 to 16.`);
}

/**
 * @internal Refuses a progressive option that the engine cannot use, in every build. A texture
 * checks it as it is made; a model's load checks it too, because a model with no texture makes no
 * texture to check.
 */
export function checkProgressiveOptions(options: ProgressiveOptions, call: string): void {
	if (options.progressive !== undefined && typeof options.progressive !== 'boolean')
		throw invalid(call, `got progressive ${quote(options.progressive)}: give true or false.`);
	if (options.holdBackLevels !== undefined) {
		if (!options.progressive)
			throw invalid(
				call,
				`got holdBackLevels ${options.holdBackLevels} without progressive: true. Give progressive: true with it, or leave it out.`,
			);
		if (
			!(
				Number.isInteger(options.holdBackLevels) &&
				options.holdBackLevels >= 1 &&
				options.holdBackLevels <= 3
			)
		)
			throw invalid(
				call,
				`got the holdBackLevels ${options.holdBackLevels}: give a whole number from 1 to 3.`,
			);
	}
}

/** The size of a mip level's side, from the size of level 0. */
function levelSide(size: number, level: number): number {
	return Math.max(1, size >> level);
}

/**
 * @internal A smaller copy of a decoded image for a progressive texture's first map, with the
 * levels it holds back, or undefined when the image holds back none. The copy is made while the
 * load runs, never in a frame.
 */
export async function reduceImageForFirstMap(
	image: ImageBitmap,
	requested: number,
): Promise<{ held: number; reduced: ImageBitmap } | undefined> {
	const held = heldBackLevels(image.width, image.height, true, requested);
	if (held === 0) return undefined;
	const reduced = await createImageBitmap(image, {
		resizeWidth: levelSide(image.width, held),
		resizeHeight: levelSide(image.height, held),
		resizeQuality: 'high',
	});
	return { held, reduced };
}
/**
 * A texture: an image or data on the GPU, which materials sample. Its texels upload in the
 * frames after the call that makes it, a band of rows per frame. A material draws with its color
 * alone until they are on the GPU.
 *
 * @category api/textures
 */
export class Texture {
	/**
	 * @internal The textures destroyed so far in this thread, which the scene's lighting check
	 * compares to find a frame where a light map may have gone.
	 */
	static destroys = 0;
	private size: [number, number];
	private destroyed = false;
	/** @internal How the texture follows a canvas, for a texture that `textures.fromCanvas` made. */
	canvas?: CanvasSource;
	/** @internal What the texture's layers are. A cube's and a volume's are no layers of an array. */
	layout: 'layers' | 'cube' | 'volume' = 'layers';
	/** @internal The video that the page sends frames of, for a texture that `textures.fromVideo` made. */
	video?: VideoSource;
	/**
	 * @internal The factor that a material's light map intensity takes where the material maps
	 * this texture as its light map: an 8-bit baked light map's scale, or 1. It is not a light
	 * map's repeat, which stretches its texture coordinates.
	 */
	bakeScale = 1;
	/**
	 * @internal The loaded light map that this texture draws, which the pixel probe samples in a
	 * development build. A release build keeps none.
	 */
	lightMapData?: unknown;
	/** @internal The id of the residency group that the texture belongs to: 0 for the first view. */
	residency = 0;
	/**
	 * @internal The address of the file that the texture was loaded from, which the scene's
	 * lighting report names for a light map, or empty for a texture that no load of a file made.
	 */
	source = '';
	/**
	 * @internal True for the texels of a light probe grid with a live bounce, whose numbers mean
	 * something else than a plain grid's. The texture carries it, so no caller has to say it.
	 */
	liveBounce = false;
	/** @internal True for the texels of a light probe grid that holds the light of later bounces. */
	laterBounces = false;
	/**
	 * @internal True for the texels of a light probe grid whose probes see some of the sky, so the
	 * environment lights what lies past the grid's box.
	 */
	seesSky = false;

	/** @internal */
	constructor(
		/** @internal The engine core's handle. */
		readonly handle: number,
		width: number,
		height: number,
		/** Layers: 1, or more for a texture from data with a depth or a KTX2 file of layers. */
		readonly depth: number,
		/**
		 * How the texture stores its texels on the GPU. A texture from a KTX2 file has the
		 * compressed format that the device supports, or `rgba8unorm` where it supports none.
		 */
		readonly format: TextureFormat | CompressedTextureFormat | EnvironmentFormat,
		/** Whether sampling turns the texels from sRGB into linear values, or reads them as they are. */
		readonly colorSpace: TextureColorSpace,
		/** The set of texture coordinates that materials read the texture at. */
		readonly uvSet: 0 | 1,
		private readonly textures: Textures,
		/** @internal True for a texture from a file, whose texels come from the file alone. */
		readonly fromFile = false,
		/** @internal The render pass whose texture this is, whose texels come from the pass alone. */
		readonly pass?: RenderPass,
		/** @internal The mip levels that the texels bring, or 1. A GPU-made chain ignores it. */
		private readonly levelCount = 1,
		/** @internal True when the GPU makes a full mip chain, as for an image. */
		private readonly makeMips = false,
	) {
		this.size = [width, height];
	}

	/** Texels in each row. An update with an image of another size changes it. */
	get width(): number {
		return this.size[0];
	}

	/** Rows in each layer. An update with an image of another size changes it. */
	get height(): number {
		return this.size[1];
	}

	/**
	 * The GPU bytes of the texture: its layers, with every mip level that the GPU holds. A texture
	 * whose largest levels the memory budget dropped takes less.
	 */
	get bytes(): number {
		return this.textures.bytesOf(this);
	}

	/**
	 * The GPU bytes that the texture's texels take when the GPU holds every level, which the
	 * engine estimates from its format, size and levels. The memory budget may drop the largest
	 * levels, so `bytes` can be less. For a texture with no drops, the two are equal.
	 */
	get decodedBytes(): number {
		const levels = this.makeMips ? fullChain(this.width, this.height) : this.levelCount;
		return textureBytes(this.format, this.width, this.height, this.depth, levels);
	}

	/**
	 * The largest mip levels that the GPU does not hold, which the texture memory budget dropped:
	 * 0 to 3. A progressive texture's held-back levels are not these: `heldBackLevels` gives
	 * them. `width` and `height` stay the texture's own size.
	 */
	get droppedLevels(): number {
		return this.textures.droppedLevelsOf(this);
	}

	/**
	 * The largest mip levels that a progressive first map leaves out: 0 to 3. The full chain's
	 * swap brings them back, so this is 0 once it is up, and on a texture that is not progressive.
	 * `width` and `height` stay the texture's own size.
	 */
	get heldBackLevels(): number {
		return this.textures.heldBackLevelsOf(this);
	}

	/**
	 * True once the texture's texels are on the GPU, so its materials sample it. False while they
	 * wait their turn within the frame upload budget, which a large texture may take several
	 * frames to pass. A page that shows progress reads this as its upload phase.
	 */
	get uploaded(): boolean {
		return !this.destroyed && !this.textures.uploading(this);
	}

	/**
	 * The array layer that a map of the texture samples now. A pass that keeps two states samples
	 * the state that its last run wrote, so this is that state's first layer; another texture
	 * gives 0. A reader that names layers of a texture array reads this layer for the newest state.
	 */
	get layer(): number {
		return this.textures.layerOf(this);
	}

	/**
	 * @internal The layers that a map picks from: a pass that keeps two states gives a map the state
	 * that its last run wrote, so that state's layers alone count.
	 */
	get mapLayers(): number {
		return this.pass?.history ? this.pass.arrayLayers : this.depth;
	}

	/** @internal Gives the texture storage of its own, for a shader that names its layer. */
	readAsArray(call: string): void {
		this.textures.readsAsArray(this, call);
	}

	/**
	 * Gives the texture new texels, which upload in their turn. An image may have another size,
	 * and the texture then takes that size; the image moves to the thread that draws, so this
	 * thread can use it no more. Data must fit the texture's size and format. Until the new texels
	 * are on the GPU, materials draw with their colors alone. A texture from a KTX2 file takes no
	 * updates, and throws E1208: load the file again. A texture that several models share, because
	 * each names its image file, throws E1208 too. A model's texture that it holds alone takes the
	 * update and leaves the share, so a later load of the file makes the file's texture again.
	 */
	update(source: ImageBitmap | TextureDataArray): void {
		const call = 'texture.update';
		if (this.pass)
			throw invalid(
				call,
				`got the texture of the pass "${this.pass.name}", whose texels come from the pass alone.`,
			);
		// Release builds refuse too: the texture's memory holds its file's blocks, not RGBA texels.
		if (this.fromFile)
			throw invalid(
				call,
				'got a texture from a KTX2 file, whose texels come from the file alone. Load the file again, or make the texture with fromImageBitmap or fromData.',
			);
		const holders = this.textures.share.holders(this);
		if (holders > 1)
			throw invalid(
				call,
				`got a texture that ${holders} models share, because each names its image file. Make a texture of your own with fromImageBitmap or fromData, and set it on the material that should change.`,
			);
		this.textures.share.forget(this);
		this.textures.forgetFile(this);
		if (ArrayBuffer.isView(source)) this.textures.setData(this, source, call);
		else this.textures.setImage(this, source, 0, call);
	}

	/**
	 * Reads the canvas again and gives the texture its pixels, in the rectangle `rect` or in the
	 * whole canvas. Only the rectangle uploads, in the texture's turn and within the frame's
	 * upload budget, and the rest of the texture keeps its texels. The last row of the canvas is
	 * the texture's first, so the canvas stands upright on a plane as on a page. A refresh that
	 * comes within the texture's `refreshHz` reads nothing: the next one covers its rectangle too.
	 * Returns true when it read the canvas, and false when the refresh rate skipped it or a read
	 * before it still waits to upload. In development builds, throws E1208 for a rectangle outside
	 * the canvas. Throws E1208 for a texture that does not follow a canvas, and E1101 after
	 * `destroy`.
	 */
	refresh(rect?: CanvasRect): boolean {
		if (this.destroyed)
			throw new EngineError(
				'E1101',
				'texture.refresh() was called on a texture that texture.destroy() destroyed.',
			);
		return this.textures.refresh(this, rect);
	}

	/** @internal Takes the size that an image of another size gave the texture. */
	resize(width: number, height: number): void {
		const before = this.decodedBytes;
		this.size = [width, height];
		this.textures.resizedDecoded(this, before);
	}

	/**
	 * Frees the texture's GPU memory. Materials that map it draw with their colors alone. Calls on
	 * the texture after this throw E1101.
	 */
	destroy(): void {
		this.textures.destroy(this);
		this.destroyed = true;
		Texture.destroys++;
		this.canvas = undefined;
		this.video = undefined;
	}

	/** @internal True until `destroy` runs. */
	get live(): boolean {
		return !this.destroyed;
	}

	/** @internal True for a texture that the engine of `core` made. */
	isOf(core: CoreMemory): boolean {
		return this.textures.isOf(core);
	}

	/**
	 * @internal Gives back a model's hold on the texture: a texture that models share frees with
	 * the last model that holds it, and any other frees at once.
	 */
	release(): void {
		this.textures.share.release(this);
	}
}

/**
 * @internal A load's hold on a texture that loads share by key: the texture that an earlier load
 * makes, or undefined when that load failed, or the duty to make it and give it to the others.
 */
export type SharedTextureClaim =
	| { readonly made: Promise<Texture | undefined>; readonly give?: undefined }
	| { readonly made?: undefined; give(texture: Texture | undefined): void };

/**
 * @internal The textures that models share, by a key of the image file's address and every option
 * that shapes the texture. Each load that holds one counts once, and the texture frees with the
 * last of them. A texture keeps its one handle, so the memory budget and its reloads see one
 * texture.
 */
export class TextureShare {
	/**
	 * The holders of each key's texture, the texture once a load made it, and what its maker runs
	 * when a second load first waits for it.
	 */
	private readonly byKey = new Map<
		string,
		{
			made: Promise<Texture | undefined>;
			texture?: Texture;
			holders: number;
			waited?: () => void;
		}
	>();
	/** The key of each shared texture. */
	private readonly keys = new Map<Texture, string>();

	/**
	 * Takes a hold on the texture of a key. The first load of a key gets the duty to make it, and
	 * gives it, or undefined when it fails, which leaves the key free. Every later load waits for
	 * that texture.
	 */
	claim(key: string): SharedTextureClaim {
		const held = this.byKey.get(key);
		if (held) {
			held.holders++;
			const wake = held.waited;
			held.waited = undefined;
			if (wake) queueMicrotask(wake);
			return { made: held.made };
		}
		let resolve: (texture: Texture | undefined) => void = () => {};
		const entry = {
			made: new Promise<Texture | undefined>((done) => {
				resolve = done;
			}),
			texture: undefined as Texture | undefined,
			holders: 1,
			waited: undefined as (() => void) | undefined,
		};
		this.byKey.set(key, entry);
		return {
			give: (texture) => {
				entry.waited = undefined;
				if (texture) {
					entry.texture = texture;
					this.keys.set(texture, key);
				} else if (this.byKey.get(key) === entry) this.byKey.delete(key);
				resolve(texture);
			},
		};
	}

	/**
	 * Runs `wake` once another load waits for the texture of a key that is still to be made: now,
	 * when one waits already, or at the next claim.
	 */
	whenWaited(key: string, wake: () => void): void {
		const entry = this.byKey.get(key);
		if (!entry || entry.texture) return;
		if (entry.holders > 1) queueMicrotask(wake);
		else entry.waited = wake;
	}

	/**
	 * Shares a texture that a load made for a key whose maker failed, unless another load has
	 * claimed the key since. The load then holds it as the key's first holder.
	 */
	adopt(key: string, texture: Texture): void {
		if (this.byKey.has(key)) return;
		this.byKey.set(key, { made: Promise.resolve(texture), texture, holders: 1 });
		this.keys.set(texture, key);
	}

	/** Gives back one hold. A shared texture frees with its last holder, and any other at once. */
	release(texture: Texture): void {
		if (!texture.live) return;
		const key = this.keys.get(texture);
		const entry = key === undefined ? undefined : this.byKey.get(key);
		if (entry && --entry.holders > 0) return;
		texture.destroy();
	}

	/** The models that hold a shared texture, or 0 for a texture that the share does not hold. */
	holders(texture: Texture): number {
		const key = this.keys.get(texture);
		return key === undefined ? 0 : (this.byKey.get(key)?.holders ?? 0);
	}

	/**
	 * Forgets a texture that a destroy freed or an update changed, so the next load of its key
	 * makes it again.
	 */
	forget(texture: Texture): void {
		const key = this.keys.get(texture);
		if (key === undefined) return;
		this.keys.delete(texture);
		if (this.byKey.get(key)?.texture === texture) this.byKey.delete(key);
	}
}

/** A texture from a file, and the function that loads the file again. */
interface TextureFile {
	texture: Texture;
	reload: TextureReloader;
}

/** A load of a file again, without the texture's largest `level` levels, into a hidden texture. */
interface Reload {
	file: TextureFile;
	level: number;
	target: Texture;
	/** How many times it failed so far. */
	failures: number;
}

/**
 * Makes textures from decoded images and from data, and reads what the GPU holds. A sketch finds
 * it as `ctx.textures`. `ctx.assets.loadTexture` loads and decodes image files into textures.
 *
 * @category api/textures
 */
export class Textures {
	/** The setting `textureMemoryMiB` in KiB, or 0 for no limit. */
	private memoryKiB = 0;
	/** The function that loads each texture from a file again, by the texture's handle. */
	private readonly reloaders = new Map<number, TextureFile>();
	/** How each texture that can make its texels again does so after a GPU loss. */
	private readonly remakes = new Map<Texture, () => void>();
	/** The budget's number of changes when this thread last looked. */
	private budgetEpoch = 0;
	/** Loads again under way. */
	private reloading = 0;
	/** Loads that failed, and whose wait for the next try is over. */
	private readonly retries: Reload[] = [];
	/** The texture that follows each video on the page, by the video's name. */
	private readonly videos = new Map<string, Texture>();
	/** The textures made from images, data or files, whose estimates `decodedTotal` counts. */
	private readonly counted = new Set<Texture>();
	/** The full-level bytes that those textures take, which `decodedBytes` reports. */
	private decodedTotal = 0;
	/**
	 * The store that loads keep derived data in: undefined for the engine's own store, false for
	 * none, or the store that a sketch passed to `defineSketch`.
	 */
	private cacheStore: CacheStore | false | undefined;
	/** The engine's own store, once the assets loader gave it, for a later sketch that names none. */
	private defaultCacheStore: CacheStore | undefined;
	/** True when the store is the engine's own, which the glTF worker may use too. */
	private usingDefaultCache = false;
	/** The textures that this made and that a destroy has not freed. */
	private readonly made = new Set<Texture>();

	/** @internal The texture memory, as `quality.textureMemory` reports it. */
	readonly memory: TextureMemory;

	/** @internal The textures that models which name one image file share. */
	readonly share = new TextureShare();

	/**
	 * @internal Hears of texels that get their place in engine memory, while the setup runs. The
	 * caller fills the place before any promise resolves, so the listener reads it no sooner.
	 */
	landed: (() => void) | undefined;

	/** @internal */
	constructor(
		private readonly core: CoreMemory,
		private readonly send: ImageSender,
		private readonly time: { readonly frame: number; readonly now: number },
		/** @internal The device's capability flags, which say what compressed formats it has. */
		readonly capabilities: number,
		private readonly ownBudget: () => void = () => {},
		/** Resolves once the thread that draws holds every image and generator up to an id. */
		private readonly arrived: (id: number) => Promise<void> = async () => {},
		/** @internal True when the engine draws with WebGL2. */
		readonly webgl2 = false,
		/**
		 * @internal True unless the page switch turns the cache of derived data off: loads then keep
		 * what they make, such as transcoded KTX2 textures, in the browser's storage across visits.
		 */
		derivedCache = false,
		private readonly ownMemory: () => void = () => {},
		/** @internal Sends a message from the sketch to the page, as `ctx.page.post` does. */
		private readonly page: PageSender = () => {},
		/**
		 * @internal The scene's residency groups: their names, their loads and their texture
		 * progress, whose uploads it counts each frame.
		 */
		readonly residency = new ResidencyGroups(),
	) {
		this.residency.textures = this;
		this.cacheStore = derivedCache ? undefined : false;
		const stat = (field: number) => this.stat(field);
		this.memory = {
			get bytes() {
				return stat(TEXTURE_STAT_MEMORY_BYTES);
			},
			get budgetBytes() {
				return limitBytes(stat(TEXTURE_STAT_MEMORY_BUDGET));
			},
			get droppedLevels() {
				return stat(TEXTURE_STAT_DROPPED_TOTAL);
			},
			get droppedTextures() {
				return stat(TEXTURE_STAT_DROPPED_TEXTURES);
			},
		};
	}

	/**
	 * @internal Sets where loads keep derived data: a store, false for none, or undefined for the
	 * engine's own store. The loader gives that store once, so a scene swap finds it here again.
	 */
	setCacheStore(store: CacheStore | false | undefined): void {
		this.cacheStore = store ?? this.defaultCacheStore;
		this.usingDefaultCache = store === undefined && this.defaultCacheStore !== undefined;
	}

	/**
	 * @internal True when loads keep derived data in the engine's own store, which a worker may use
	 * too. False for a store that a sketch named, for none, and when the page's switch turns the
	 * cache off.
	 */
	get usesDefaultCacheStore(): boolean {
		return this.usingDefaultCache;
	}

	/**
	 * @internal Gives the engine's own store to loads when the sketch named none and the page's
	 * switch allows the cache. The assets loader calls this as it loads, so a page that loads no
	 * file downloads none of the cache's code.
	 */
	useDefaultCacheStore(store: CacheStore): void {
		this.defaultCacheStore = store;
		if (this.cacheStore === undefined) {
			this.cacheStore = store;
			this.usingDefaultCache = true;
		}
	}

	/**
	 * @internal The namespace `name` at `version` of the cache of derived data that loads use, or
	 * undefined when the page's switch or the sketch turns the cache off.
	 */
	async cacheNamespace(name: string, version: string): Promise<DerivedCache | undefined> {
		if (this.cacheStore === undefined || this.cacheStore === false) return undefined;
		return this.cacheStore.namespace(name, version);
	}

	/**
	 * @internal Frees every live texture, as a scene's teardown does before it builds another. A
	 * render pass's texture goes too; its pass then draws into a target without a reader.
	 */
	destroyAll(): void {
		for (const texture of [...this.made]) if (texture.live) texture.destroy();
		this.made.clear();
	}

	/**
	 * @internal Counts the uploads of each group's textures that finished since the last call, and
	 * reports them. A frame calls it.
	 */
	pollProgress(): void {
		this.residency.poll();
	}

	/** @internal Puts a texture into residency group `id`. */
	setGroup(texture: Texture, id: number, call: string): void {
		if (texture.residency === id || !texture.live) return;
		this.core.check(this.core.glue.setTextureGroup(texture.handle, id), call, 'a texture', true);
		texture.residency = id;
	}

	/**
	 * @internal Puts a texture into residency group `id` when that group comes before its own, as a
	 * load that shares a texture with a load of a later group does.
	 */
	joinGroup(texture: Texture, id: number, call: string): void {
		if (id < texture.residency) this.setGroup(texture, id, call);
	}

	/** @internal Sets a texture's order among its group's own: higher uploads earlier. */
	setPriority(texture: Texture, priority: number, call: string): void {
		this.core.check(
			this.core.glue.setTexturePriority(texture.handle, priority),
			call,
			'a texture',
			true,
		);
	}

	/**
	 * @internal Makes a texture's first upload progressive, and returns the levels held back: 0
	 * for a texture that holds back none, which then uploads as it was.
	 */
	setProgressive(texture: Texture, requested: number, call: string): number {
		if (requested <= 0) return 0;
		this.core.check(
			this.core.glue.setTextureProgressive(texture.handle, requested),
			call,
			'a texture',
			true,
		);
		return this.heldBackLevelsOf(texture);
	}

	/**
	 * @internal The residency groups that hold a texture whose texels are not on the GPU yet, with
	 * bit `n` for group `n`.
	 */
	get waitingGroups(): number {
		return this.stat(TEXTURE_STAT_WAITING_GROUPS);
	}

	/**
	 * @internal The residency groups that hold a texture whose full chain is not on the GPU yet,
	 * with bit `n` for group `n`: those whose first map waits, and those that still draw a reduced
	 * chain while their hidden full chain uploads.
	 */
	get waitingFullGroups(): number {
		return this.stat(TEXTURE_STAT_WAITING_FULL_GROUPS);
	}

	/**
	 * The texture that a render pass draws into, which materials and sprites take as a map. It
	 * holds linear color, after the exposure and before the tone curve: high dynamic range color
	 * where the device draws it. The image stands upright on a plane, with v = 0 at its bottom row.
	 * A reflection pass's texture on the HDR WebGPU path is the one exception: its rows start at
	 * the top, so read it with `reflection_uv`. It samples as no texture until the pass first
	 * draws, and keeps the last image while the pass is switched off. `render.removePass` destroys
	 * it. Throws E1101 for a pass that was removed.
	 */
	fromPass(pass: RenderPass): Texture {
		const call = 'textures.fromPass';
		checkPass(pass, call);
		const handle = this.core.check(
			this.core.glue.createPassTexture(pass.place, pass.width, pass.height),
			call,
		);
		const texture = new Texture(
			handle,
			pass.width,
			pass.height,
			pass.arrayLayers * (pass.history ? 2 : 1),
			this.passFormat,
			'linear',
			0,
			this,
			false,
			pass,
		);
		pass.textures.push(texture);
		this.made.add(texture);
		return texture;
	}

	/** @internal How the targets of render passes store their texels: the scene color's format. */
	passFormat: TextureFormat = 'rgba16float';

	/**
	 * A texture from a decoded image. The image's first row goes to v = 0, the bottom of a plane.
	 * Decode images with `imageOrientation: 'flipY'`, as `assets.loadImageBitmap` does by default,
	 * so that they stand upright on a plane. The image moves to the thread that draws, so this
	 * thread can use it no more. In development builds, throws E1208 for an image without pixels,
	 * one larger than `maxSize`, and options the engine does not know.
	 */
	fromImageBitmap(image: ImageBitmap, options: TextureOptions = {}): Texture {
		return this.fromImage(image, options, 0, 'textures.fromImageBitmap');
	}

	/**
	 * A texture that follows a canvas, such as the `OffscreenCanvas` that the sketch draws a score,
	 * a map or a video frame on. The canvas's last row goes to v = 0, the bottom of a plane, so the
	 * canvas stands upright on a plane as on a page. Its texels upload as any image's do.
	 * `texture.refresh` then gives the texture the canvas's new pixels, and only those of the
	 * rectangle that changed. Throws E1208 for a canvas without a 2D context, or with no pixels.
	 * Call `getContext('2d', { willReadFrequently: true })` on the canvas, so the browser keeps its
	 * pixels where the engine reads them.
	 */
	fromCanvas(
		canvas: OffscreenCanvas | HTMLCanvasElement,
		options: CanvasTextureOptions = {},
	): Texture {
		const call = 'textures.fromCanvas';
		const { refreshHz = 0 } = options;
		if (DEV) {
			if (!canvas || !(canvas.width >= 1) || !(canvas.height >= 1))
				throw invalid(call, 'got a canvas with no pixels. Give it a width and a height first.');
			if (!(Number.isFinite(refreshHz) && refreshHz >= 0))
				throw invalid(call, `got the refreshHz ${refreshHz}: give 0 or a positive number.`);
		}
		const context = canvas.getContext('2d') as
			| CanvasRenderingContext2D
			| OffscreenCanvasRenderingContext2D
			| null;
		if (!context)
			throw invalid(
				call,
				'got a canvas without a 2D context. Call getContext("2d") on the canvas and draw into it first.',
			);
		const { width, height } = canvas;
		const texture = this.create(width, height, 1, 'rgba8unorm', options, 'image', call);
		texture.canvas = {
			context,
			width,
			height,
			refreshHz: refreshHz > 0 ? refreshHz : 0,
			lastRefresh: Number.NEGATIVE_INFINITY,
			dirty: false,
			dirtyLeft: 0,
			dirtyTop: 0,
			dirtyRight: 0,
			dirtyBottom: 0,
			sent: false,
			sentLeft: 0,
			sentTop: 0,
			sentRight: 0,
			sentBottom: 0,
			keeper: new ImageData(1, 1),
		};
		this.setData(texture, this.canvasRows(context, 0, 0, width, height), call, true);
		// A rectangle cannot fill the texture once a lost GPU held the rest, but the canvas can. A held
		// frame starts its GPU objects again too, so it needs this for each rectangle that came before.
		this.remakesWith(texture, () =>
			this.setData(texture, this.canvasRows(context, 0, 0, width, height), call, true),
		);
		return texture;
	}

	/**
	 * A texture that follows a video on the page, which `engine.registerVideo` registered under
	 * `name`. The page sends the image of each frame that the video presents, and the texture
	 * uploads the newest one in its turn, within the frame's upload budget. A paused video presents
	 * no frames, so its texture costs nothing then. The image stands upright on a plane, with v = 0
	 * at its bottom row, as an image that
	 * `textures.fromImageBitmap` takes, and the first frame gives the texture its size. Until a
	 * frame is on the GPU, materials draw with their colors alone. Call this once for each video,
	 * and `texture.destroy` to stop the page's frames. Throws E1208 for a name that is not a string
	 * with at least one character, or that another texture follows.
	 */
	fromVideo(name: string, options: TextureOptions = {}): Texture {
		const call = 'textures.fromVideo';
		if (DEV) {
			if (typeof name !== 'string' || name.length === 0)
				throw invalid(
					call,
					`got ${quote(name)} as the video's name. Give the name that engine.registerVideo() gave the video on the page.`,
				);
			if (this.videos.has(name))
				throw invalid(
					call,
					`got the name "${name}", which a texture follows already. Follow each video with one texture.`,
				);
		}
		const texture = this.create(1, 1, 1, 'rgba8unorm', options, 'image', call);
		texture.video = { name };
		this.videos.set(name, texture);
		// The page sends the frame that the video shows now, which a video that is paused at this
		// call has too. The frames after it come as the video presents them.
		this.page(VIDEO_FOLLOW, { name, follow: true } satisfies VideoFollowMessage);
		return texture;
	}

	/**
	 * @internal Gives the texture that follows the video under the frame's name the frame's image.
	 * A frame that comes while the one before it still uploads is dropped, so a frame larger than
	 * the upload budget shows fewer frames a second rather than starting its upload again. A frame
	 * for a video that no texture follows here is closed.
	 */
	receiveVideoFrame(frame: VideoFrameMessage): void {
		const image = frame?.[1];
		if (!image) return;
		const texture = this.videos.get(frame[0]);
		if (!texture?.live || this.uploading(texture)) {
			image.close();
			return;
		}
		this.setImage(texture, image, 0, 'textures.fromVideo');
	}

	/** @internal Reads a canvas's rectangle, with its rows turned over so that the last comes first. */
	private canvasRows(
		context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
		x: number,
		y: number,
		width: number,
		height: number,
	): Uint8Array {
		const image = context.getImageData(x, y, width, height);
		const rows = new Uint8Array(width * 4 * height);
		rows.set(image.data);
		return rows;
	}

	/**
	 * @internal Gives a canvas texture the pixels of the rectangle that changed, or of the whole
	 * canvas when the texture holds no texels yet. The rectangle's upload covers the changes of
	 * every refresh that did not read the canvas, and of the last one while it still waits.
	 */
	refresh(texture: Texture, rect?: CanvasRect): boolean {
		const call = 'texture.refresh';
		const source = texture.canvas;
		if (!source)
			throw invalid(
				call,
				'got a texture that does not follow a canvas. Make it with textures.fromCanvas.',
			);
		// The rectangle of the canvas that changed, in the canvas's coordinates, as four numbers: a
		// refresh in every frame makes no array for them.
		let left: number;
		let top: number;
		let right: number;
		let bottom: number;
		if (rect) {
			left = rect.x;
			top = rect.y;
			right = rect.x + rect.width;
			bottom = rect.y + rect.height;
		} else {
			left = 0;
			top = 0;
			right = source.width;
			bottom = source.height;
		}
		if (DEV) {
			const whole =
				Number.isInteger(left) &&
				Number.isInteger(top) &&
				Number.isInteger(right) &&
				Number.isInteger(bottom) &&
				left >= 0 &&
				top >= 0 &&
				right > left &&
				bottom > top &&
				right <= source.width &&
				bottom <= source.height;
			if (!whole)
				throw invalid(
					call,
					`got the rectangle ${left}, ${top}, ${right - left} x ${bottom - top}. Give whole numbers inside the canvas's ${source.width} x ${source.height} texels.`,
				);
		} else {
			// A release build reads the part of the rectangle that the canvas holds.
			left = Math.max(0, Math.min(source.width, Math.trunc(left)));
			top = Math.max(0, Math.min(source.height, Math.trunc(top)));
			right = Math.max(left, Math.min(source.width, Math.trunc(right)));
			bottom = Math.max(top, Math.min(source.height, Math.trunc(bottom)));
			if (right === left || bottom === top) return false;
		}
		// Every change joins the rectangle of the next read, so none is lost.
		if (source.dirty) {
			source.dirtyLeft = Math.min(source.dirtyLeft, left);
			source.dirtyTop = Math.min(source.dirtyTop, top);
			source.dirtyRight = Math.max(source.dirtyRight, right);
			source.dirtyBottom = Math.max(source.dirtyBottom, bottom);
		} else {
			source.dirty = true;
			source.dirtyLeft = left;
			source.dirtyTop = top;
			source.dirtyRight = right;
			source.dirtyBottom = bottom;
		}
		const now = this.time.now;
		if (source.refreshHz > 0 && now - source.lastRefresh < 1 / source.refreshHz) return false;
		if (source.sent && !this.uploading(texture)) source.sent = false;
		// True while the texture still waits for a rectangle that a read before this one sent.
		// Another rectangle cannot join it, so this read waits and the next one covers both.
		const pending = source.sent;
		// The read covers every change since the last read, and a read still waiting to upload
		// keeps its rectangle in the next read.
		left = source.dirtyLeft;
		top = source.dirtyTop;
		right = source.dirtyRight;
		bottom = source.dirtyBottom;
		if (source.sent) {
			left = Math.min(left, source.sentLeft);
			top = Math.min(top, source.sentTop);
			right = Math.max(right, source.sentRight);
			bottom = Math.max(bottom, source.sentBottom);
		}
		source.lastRefresh = now;
		source.dirty = false;
		source.sent = false;
		const width = right - left;
		const height = bottom - top;
		// A whole canvas fills a texture that waits for all its texels too. The test reads all four
		// edges at every refresh, with no comparison skipped. V8's optimized code throws itself away
		// the first time it meets a comparison that it has never seen run, as when a rectangle
		// first touches the canvas's edge, and V8 then takes many seconds to optimize it again.
		if ((left | top | (width ^ source.width) | (height ^ source.height)) === 0) {
			this.setData(texture, this.canvasRows(source.context, left, top, width, height), call, true);
			return true;
		}
		if (this.setRegion(texture, source, left, top, width, height, call)) {
			source.sent = true;
			source.sentLeft = left;
			source.sentTop = top;
			source.sentRight = right;
			source.sentBottom = bottom;
		} else if (pending) {
			// The texture still waits for the rectangle read before this one, so it cannot take
			// another yet. Both rectangles stay for the next read, rather than the whole canvas
			// going in place of a rectangle that is already on its way.
			source.dirty = true;
			source.dirtyLeft = left;
			source.dirtyTop = top;
			source.dirtyRight = right;
			source.dirtyBottom = bottom;
			source.sent = true;
			source.sentLeft = left;
			source.sentTop = top;
			source.sentRight = right;
			source.sentBottom = bottom;
			return false;
		} else {
			// The rectangle cannot fill the rest of the texture, so the whole canvas does.
			this.setData(
				texture,
				this.canvasRows(source.context, 0, 0, source.width, source.height),
				call,
				true,
			);
		}
		return true;
	}

	/**
	 * @internal Copies a rectangle of the canvas into engine memory for a partial upload. Returns
	 * false when the texture still waits for all its texels: the rectangle cannot fill the rest, so
	 * the caller sends the whole canvas instead.
	 */
	private setRegion(
		texture: Texture,
		source: CanvasSource,
		x: number,
		top: number,
		width: number,
		height: number,
		call: string,
	): boolean {
		// An update of another size left the texture with a size that the canvas's rectangle does
		// not fit, so the whole canvas fills it again.
		if (texture.width !== source.width || texture.height !== source.height) return false;
		const { core } = this;
		// The texture's rows count from the bottom, and the canvas's from the top.
		const y = source.height - top - height;
		const address = core.glue.setTextureRegion(texture.handle, x, y, width, height);
		if (address === 0) {
			if (core.glue.lastErrorCode() !== 0) core.fail(call, 'a texture');
			return false;
		}
		core.refresh();
		const row = width * 4;
		// A view of the whole memory, which the engine makes again when the memory grows: a refresh
		// in every frame writes through the same view, so the copy allocates none of its own.
		const view = core.heap(Uint8Array);
		const image = source.context.getImageData(x, top, width, height);
		view.set(image.data, address);
		core.glue.turnRows(address, row, height);
		return true;
	}

	/** @internal True while a texture waits for texels to upload. */
	uploading(texture: Texture): boolean {
		return this.core.glue.textureStat(TEXTURE_STAT_UPLOADING, texture.handle) !== 0;
	}

	/**
	 * @internal A texture from a decoded image that holds colors multiplied by alpha when
	 * `premultiplied` is true, as `assets.loadTexture` decodes them.
	 */
	fromImage(
		image: ImageBitmap,
		options: TextureOptions,
		premultiplied: 0 | 1,
		call: string,
	): Texture {
		if (DEV) checkImage(image, call);
		const texture = this.create(image.width, image.height, 1, 'rgba8unorm', options, 'image', call);
		this.setImage(texture, image, premultiplied, call);
		return texture;
	}

	/**
	 * @internal A texture from a decoded image and a smaller copy of it for the first map. The
	 * image uploads the full chain into a hidden texture; `reduced`, made at the held levels'
	 * size, uploads first, and the two swap once the full chain is up. A texture that holds back
	 * no level takes the full image alone, and `reduced` is closed.
	 */
	fromImageProgressive(
		image: ImageBitmap,
		reduced: ImageBitmap,
		heldBack: number,
		options: TextureOptions,
		premultiplied: 0 | 1,
		call: string,
	): Texture {
		if (DEV) {
			checkImage(image, call);
			checkImage(reduced, call);
		}
		const texture = this.create(image.width, image.height, 1, 'rgba8unorm', options, 'image', call);
		this.setImage(texture, image, premultiplied, call);
		const held = this.setProgressive(texture, heldBack, call);
		if (held === 0) {
			reduced.close();
			return texture;
		}
		this.setProgressiveImage(texture, reduced, premultiplied, call);
		return texture;
	}

	/**
	 * @internal A texture from a decoded image, progressive when the options ask. The reduced copy
	 * of the first map is made here, while the load runs, never in a frame: one decode of the
	 * file, and one resize of the decoded image.
	 */
	async fromImageLoaded(
		image: ImageBitmap,
		options: TextureOptions,
		premultiplied: 0 | 1,
		call: string,
	): Promise<Texture> {
		const requested = requestedHoldBack(options);
		if (requested > 0 && options.mipmaps !== false) {
			const reduced = await reduceImageForFirstMap(image, requested);
			if (reduced)
				return this.fromImageProgressive(
					image,
					reduced.reduced,
					reduced.held,
					options,
					premultiplied,
					call,
				);
		}
		return this.fromImage(image, options, premultiplied, call);
	}

	/**
	 * @internal Gives a progressive texture the image of its first map, which is smaller than the
	 * texture's own size. The texture's size and full chain stay as they were.
	 */
	private setProgressiveImage(
		texture: Texture,
		image: ImageBitmap,
		premultiplied: 0 | 1,
		call: string,
	): void {
		const id = this.core.checkGrowth(
			this.core.glue.setTextureImage(
				texture.handle,
				image.width,
				image.height,
				premultiplied * TEXTURE_PREMULTIPLIED_ALPHA,
			),
			call,
			'a texture',
		);
		this.send(id, image);
	}

	/**
	 * @internal A texture from texels that a file brought, with their mip levels, such as a KTX2
	 * file's once transcoded. The texels move into engine memory at once.
	 */
	fromTexels(file: FileTexels, options: TextureOptions, call: string): Texture {
		const { width, height, depth, levels, format, colorSpace, texels } = file;
		const texture = this.create(
			width,
			height,
			depth,
			format,
			{ colorSpace, ...options, mipmaps: false },
			'file',
			call,
			levels,
		);
		const address = this.texelAddress(texture, width, height, call);
		this.core.view(Uint8Array, address, texels.length).set(texels);
		this.setProgressive(texture, requestedHoldBack(options), call);
		return texture;
	}

	/**
	 * Where the texture's new texels go in engine memory. The core makes room for them there, which
	 * can grow the memory.
	 */
	private texelAddress(texture: Texture, width: number, height: number, call: string): number {
		const { core } = this;
		const address = core.checkGrowth(
			core.glue.setTextureData(texture.handle, width, height),
			call,
			'a texture',
		);
		this.landed?.();
		return address;
	}

	/**
	 * A texture from data: four numbers per texel, or three for an `rgb8` source, in rows from v = 0
	 * unless `flipY` is true, layer after layer. A texture of several layers is a texture
	 * array of its own. Throws E1208 in every build when the data holds the wrong number of values
	 * for the size and format. In development builds, also throws E1208 for data of the wrong type,
	 * and for options the engine does not know.
	 */
	fromData(texture: TextureData): Texture {
		const call = 'textures.fromData';
		const {
			width,
			height,
			depth = 1,
			format = 'rgba8unorm',
			data,
			flipY = false,
			sourceFormat = 'rgba8',
			remake,
		} = texture;
		if (DEV) {
			if (!FORMATS[format as TextureFormat])
				throw invalid(call, `got the format ${quote(format)}. Use 'rgba8unorm' or 'rgba16float'.`);
			if (sourceFormat !== 'rgba8' && sourceFormat !== 'rgb8')
				throw invalid(call, `got the sourceFormat ${quote(sourceFormat)}. Use 'rgba8' or 'rgb8'.`);
			for (const [name, value, max] of [
				['width', width, this.maxSize],
				['height', height, this.maxSize],
				['depth', depth, TEXTURE_MAX_DEPTH],
			] as const)
				if (!(Number.isInteger(value) && value >= 1 && value <= max))
					throw invalid(call, `got the ${name} ${value}: give a whole number from 1 to ${max}.`);
		}
		if (sourceFormat === 'rgb8' && format !== 'rgba8unorm')
			throw invalid(call, `got sourceFormat 'rgb8' for ${format} texels. Give rgba8unorm texels.`);
		const made = this.create(width, height, depth, format, texture, 'data', call);
		try {
			this.setData(made, data, call, false, flipY, sourceFormat);
			// One level of data holds no level back, so this leaves an ordinary texture. The
			// option acts on data that brings its levels, through fromDataLevels.
			this.setProgressive(made, requestedHoldBack(texture), call);
		} catch (error) {
			made.destroy();
			throw error;
		}
		if (remake)
			this.remakesWith(made, () =>
				this.setData(made, remake(), REMAKE, false, flipY, sourceFormat),
			);
		return made;
	}

	/** @internal Fills a texture with `remake` once a lost GPU held the only copy of its texels. */
	remakesWith(texture: Texture, remake: () => void): void {
		this.remakes.set(texture, remake);
	}

	/**
	 * @internal Gives texels again to each texture that a lost GPU held alone and that can make
	 * them, once the core has started its GPU objects again. `failed` hears of each one that could
	 * not, which draws without its map.
	 */
	remakeLost(failed: (error: EngineError) => void): void {
		for (const [texture, remake] of this.remakes) {
			if (this.stat(TEXTURE_STAT_EMPTY, texture.handle) === 0) continue;
			try {
				remake();
			} catch (error) {
				failed(
					error instanceof EngineError && error.message.includes(REMAKE)
						? error
						: invalid(
								REMAKE,
								`failed, so the texture draws without its map: ${error instanceof Error ? error.message : String(error)}`,
							),
				);
			}
		}
	}

	/**
	 * @internal A texture from data that brings every mip level, level 0 first. It is a data
	 * texture, so the memory budget keeps its levels: its texels come from no file that could load
	 * one again.
	 */
	fromDataLevels(file: DataTexels, options: TextureOptions, call: string): Texture {
		const { width, height, depth, levels, format, colorSpace, texels } = file;
		if (DEV) {
			if (!(Number.isInteger(levels) && levels >= 1))
				throw invalid(call, `got the levels ${levels}: give a whole number of 1 or more.`);
			const bytes = textureBytes(format, width, height, depth, levels);
			if (texels.length !== bytes)
				throw invalid(
					call,
					`got ${texels.length} bytes for ${width} x ${height} x ${depth} texels of ${levels} levels in ${format}, not ${bytes}.`,
				);
		}
		const made = this.create(
			width,
			height,
			depth,
			format,
			{ colorSpace, ...options, mipmaps: false },
			'data',
			call,
			levels,
		);
		try {
			const address = this.texelAddress(made, width, height, call);
			this.core.view(Uint8Array, address, texels.length).set(texels);
		} catch (error) {
			made.destroy();
			throw error;
		}
		this.setProgressive(made, requestedHoldBack(options), call);
		return made;
	}

	/**
	 * @internal A 3D texture of `size` texels along each side, read with a linear filter and
	 * clamped at its edges, filled with `texels`: four bytes per texel of linear 8-bit color, red
	 * fastest, then green, then blue. Color grading tables are such textures.
	 */
	fromVolume(size: number, texels: Uint8Array, call: string): Texture {
		return this.fromVolumeData(size, size, size, 'rgba8unorm', texels, call);
	}

	/**
	 * @internal A 3D texture of `width` x `height` x `depth` texels in `format`, read with a linear
	 * filter and clamped at its edges, filled with `texels`: four numbers per texel, in rows from
	 * the bottom up, slice after slice. Light probe grids are such textures.
	 */
	fromVolumeData(
		width: number,
		height: number,
		depth: number,
		format: TextureFormat,
		texels: TextureDataArray,
		call: string,
	): Texture {
		const { core } = this;
		const handle = core.checkGrowth(
			core.glue.createVolumeTexture(width, height, depth, FORMAT_CODES[format][0]),
			call,
		);
		const texture = new Texture(handle, width, height, depth, format, 'linear', 0, this);
		texture.layout = 'volume';
		this.made.add(texture);
		try {
			this.setData(texture, texels, call);
		} catch (error) {
			texture.destroy();
			throw error;
		}
		return texture;
	}

	/**
	 * @internal A cube texture with faces of `size` texels a side and `levels` mip levels, read
	 * with linear filters within and between levels, filled with `texels`: each level's six faces,
	 * from the largest level, as an environment map's file holds them.
	 */
	fromCube(
		size: number,
		levels: number,
		format: EnvironmentFormat,
		texels: readonly Uint8Array[],
		call: string,
	): Texture {
		const { core } = this;
		const code =
			format === 'rgb9e5ufloat' ? TEXTURE_FORMAT_SHARED_EXPONENT : TEXTURE_FORMAT_HALF_FLOAT;
		const handle = core.checkGrowth(core.glue.createCubeTexture(size, levels, code), call);
		const texture = new Texture(handle, size, size, 6, format, 'linear', 0, this, true);
		texture.layout = 'cube';
		this.made.add(texture);
		try {
			this.setTexels(texture, texels, call);
		} catch (error) {
			texture.destroy();
			throw error;
		}
		return texture;
	}

	/**
	 * @internal A cube texture of 8-bit sRGB texels and one level, whose faces come from six
	 * square images of one size, from +X to -Z, each with its first row at the top of its face.
	 * The images upload in the frames after the call.
	 */
	fromCubeImages(faces: readonly ImageBitmap[], call: string): Texture {
		const { core } = this;
		const size = (faces[0] as ImageBitmap).width;
		const handle = core.checkGrowth(
			core.glue.createCubeTexture(size, 1, TEXTURE_FORMAT_SRGB),
			call,
		);
		const texture = new Texture(handle, size, size, 6, 'rgba8unorm', 'srgb', 0, this, true);
		texture.layout = 'cube';
		this.made.add(texture);
		try {
			this.setFaces(texture, faces, call);
		} catch (error) {
			texture.destroy();
			throw error;
		}
		return texture;
	}

	/** @internal Gives a cube texture its six images, which move to the thread that draws. */
	setFaces(texture: Texture, faces: readonly ImageBitmap[], call: string): void {
		const { core } = this;
		const first = core.checkGrowth(core.glue.setCubeImages(texture.handle, 0), call, 'a texture');
		for (let face = 0; face < faces.length; face++)
			this.send(first + face, faces[face] as ImageBitmap);
	}

	/**
	 * @internal A cube texture of shared-exponent floats with faces of `size` texels a side and
	 * `levels` mip levels, read with linear filters within and between levels, whose texels a
	 * generator makes on the GPU from `source`: the built-in room, or a panorama, whose texels move
	 * to the thread that draws. It resolves once that thread has loaded the generator's code and
	 * built its pipelines. The next frame then makes every texel in one submit, before it draws, so
	 * no frame draws with the texture before its texels are made.
	 */
	async fromGenerator(
		source: GeneratorSource,
		size: number,
		levels: number,
		call: string,
	): Promise<Texture> {
		const { core } = this;
		const format = TEXTURE_FORMAT_SHARED_EXPONENT;
		const handle = core.checkGrowth(core.glue.createCubeTexture(size, levels, format), call);
		const texture = new Texture(handle, size, size, 6, 'rgb9e5ufloat', 'linear', 0, this, true);
		texture.layout = 'cube';
		this.made.add(texture);
		let id: number;
		try {
			id = core.checkGrowth(core.glue.generateTexture(handle), call, 'a texture');
			this.send(id, source);
		} catch (error) {
			texture.destroy();
			throw error;
		}
		await this.arrived(id);
		return texture;
	}

	/**
	 * @internal Sends the generator that runs reflection probes' filters under image id `id`, which
	 * the engine core gave, so the thread that draws loads the generators' code.
	 */
	sendProbeGenerator(id: number): void {
		this.send(id, 'probes');
	}

	/**
	 * @internal Makes a cube texture that `fromGenerator` made for the sky a map of the scene's
	 * sky, which refreshes in `stages` stages, after `defaults` wrote the sky's defaults into the
	 * background's block of values where no sky background wrote its own.
	 */
	addSkyMap(
		texture: Texture,
		stages: number,
		capture: number,
		call: string,
		defaults: (values: Float32Array) => void,
	): void {
		const { core } = this;
		defaults(core.f32(core.glue.backgroundValues(), BACKGROUND_VALUE_COUNT));
		core.check(core.glue.addSkyMap(texture.handle, stages, capture), call, 'a texture', true);
	}

	/**
	 * Checks the options and makes a texture with no texels yet. `source` says where its texels
	 * come from: images and data have their own defaults, and a file brings `levels` mip levels,
	 * which the GPU never makes.
	 */
	private create(
		width: number,
		height: number,
		depth: number,
		format: AnyTextureFormat,
		options: TextureOptions,
		source: 'image' | 'data' | 'file',
		call: string,
		levels = 1,
	): Texture {
		const image = source === 'image';
		const {
			colorSpace = image ? 'srgb' : 'linear',
			wrap = 'clamp',
			filter = 'linear',
			mipmaps = image,
			anisotropy = 1,
			uvSet = 0,
			group,
			priority,
			progressive,
		} = options;
		const residency = this.residency.id(group, call);
		const [wrapU, wrapV] = typeof wrap === 'string' ? [wrap, wrap] : wrap;
		// These carry no development-only cost, so every build refuses a value it cannot use.
		if (
			priority !== undefined &&
			!(Number.isInteger(priority) && priority >= -128 && priority <= 127)
		)
			throw invalid(call, `got the priority ${priority}: give a whole number from -128 to 127.`);
		checkProgressiveOptions(options, call);
		if (requestedHoldBack(options) > 0 && depth > 1)
			throw invalid(
				call,
				`got progressive: true for a texture of ${depth} layers. Give it to a texture of one layer.`,
			);
		if (DEV) {
			if (!COLOR_SPACES[colorSpace as TextureColorSpace])
				throw invalid(call, `got the colorSpace ${quote(colorSpace)}. Use 'srgb' or 'linear'.`);
			if (HDR_FORMATS.has(format) && colorSpace === 'srgb')
				throw invalid(call, `got colorSpace 'srgb' for ${format} texels, which are linear.`);
			if (format === 'rgba16float' && mipmaps)
				throw invalid(call, 'got mipmaps: true for rgba16float data, which has no mip levels.');
			checkAnisotropy(anisotropy, call);
			if (uvSet !== 0 && uvSet !== 1) throw invalid(call, `got the uvSet ${uvSet}: give 0 or 1.`);
			checkName(WRAPS, wrapU, 'wrap', call);
			checkName(WRAPS, wrapV, 'wrap', call);
			checkName(FILTERS, filter, 'filter', call);
			const max = this.maxSize;
			if (width > max || height > max)
				throw invalid(
					call,
					`got ${width} x ${height} texels, larger than the ${max} a side that this device's textures hold. Use a smaller image.`,
				);
		}
		const filterCode = FILTERS[filter];
		const { core } = this;
		const handle = core.checkGrowth(
			core.glue.createTexture(
				width,
				height,
				depth,
				FORMAT_CODES[format][colorSpace === 'srgb' ? 1 : 0],
				mipmaps === true,
				levels,
				WRAPS[wrapU],
				WRAPS[wrapV],
				filterCode,
				filterCode,
				filterCode,
				anisotropy,
			),
			call,
		);
		const texture = new Texture(
			handle,
			width,
			height,
			depth,
			format,
			colorSpace,
			uvSet,
			this,
			source === 'file',
			undefined,
			levels,
			mipmaps === true,
		);
		this.counted.add(texture);
		this.decodedTotal += texture.decodedBytes;
		this.made.add(texture);
		if (residency !== 0) this.setGroup(texture, residency, call);
		if (priority !== undefined) this.setPriority(texture, priority, call);
		return texture;
	}

	/**
	 * @internal Gives a texture an image, and sends the image under the id the core gave it. An
	 * image of another size gives the texture that size.
	 */
	setImage(texture: Texture, image: ImageBitmap, premultiplied: 0 | 1, call: string): void {
		if (DEV) {
			checkImage(image, call);
			if (texture.depth > 1 || texture.format !== 'rgba8unorm')
				throw invalid(
					call,
					`got an image for a texture of ${texture.depth} layers in ${texture.format}. Images fill textures of one layer in rgba8unorm: update this one with data.`,
				);
		}
		const { width, height } = image;
		const id = this.core.checkGrowth(
			this.core.glue.setTextureImage(
				texture.handle,
				width,
				height,
				premultiplied * TEXTURE_PREMULTIPLIED_ALPHA,
			),
			call,
			'a texture',
		);
		texture.resize(width, height);
		this.send(id, image);
	}

	/**
	 * @internal Copies data of the texture's size and format into engine memory for its upload.
	 * `fromCanvas` turns the rows over once they arrive, because a canvas counts them from its top
	 * and a texture from the bottom. `flipY` does the same for a source that counts its rows from
	 * the top. An `rgb8` source gains an alpha of 255 as it copies. The turns run in the core,
	 * where the work over a texture's pixels belongs.
	 */
	setData(
		texture: Texture,
		data: TextureDataArray,
		call: string,
		fromCanvas = false,
		flipY = false,
		sourceFormat: TextureSourceFormat = 'rgba8',
	): void {
		const { width, height, depth, format } = texture;
		const texels = width * height * depth;
		const values = texels * 4;
		const sourceValues = sourceFormat === 'rgb8' ? texels * 3 : values;
		const half = format === 'rgba16float';
		if (DEV) {
			const fits = half
				? data instanceof Uint16Array || data instanceof Float32Array
				: data instanceof Uint8Array || data instanceof Uint8ClampedArray;
			if (!fits)
				throw invalid(
					call,
					`got a ${data?.constructor?.name ?? typeof data} for ${format} data. Give ${half ? 'a Uint16Array of half floats or a Float32Array' : 'a Uint8Array or a Uint8ClampedArray'}.`,
				);
		}
		// Every build checks the count, because the copy below writes into the core's memory with
		// no bound of its own: data that is too long would overwrite whatever follows the texels.
		if (data.length !== sourceValues)
			throw invalid(
				call,
				`got ${data.length} numbers for ${width} x ${height} x ${depth} texels, not ${sourceValues}: give ${sourceFormat === 'rgb8' ? 'three' : 'four'} per texel.`,
			);
		const address = this.texelAddress(texture, width, height, call);
		const { core } = this;
		// The whole memory's views take the texels, so a texture that changes in every frame
		// allocates nothing for its copy. The texture's format picks the view, so data of another
		// type, which only a development build refuses, still writes no more than the texels' bytes.
		if (half) {
			const out = core.heap(Uint16Array);
			if (data instanceof Float32Array) toHalfFloats(data, out, address / 2);
			else out.set(data, address / 2);
		} else if (sourceFormat === 'rgb8') {
			const out = core.heap(Uint8Array);
			for (let texel = 0, from = 0, at = address; texel < texels; texel++, from += 3, at += 4) {
				out[at] = data[from] as number;
				out[at + 1] = data[from + 1] as number;
				out[at + 2] = data[from + 2] as number;
				out[at + 3] = 255;
			}
		} else core.heap(Uint8Array).set(data, address);
		if (fromCanvas || flipY) {
			// Each layer turns over on its own, so a texture array keeps its layers in order.
			const row = width * (format === 'rgba16float' ? 8 : 4);
			for (let layer = 0; layer < depth; layer++)
				core.glue.turnRows(address + layer * row * height, row, height);
		}
	}

	/**
	 * The GPU bytes that textures from images, data and files take when the GPU holds every level,
	 * which the engine estimates from each texture's format, size and levels. The memory budget may
	 * drop levels, so `memoryBytes` can be less. A texture's own `decodedBytes` gives its share.
	 */
	get decodedBytes(): number {
		return this.decodedTotal;
	}

	/** @internal Keeps `decodedBytes` right when an image of another size gives a texture its size. */
	resizedDecoded(texture: Texture, before: number): void {
		if (this.counted.has(texture)) this.decodedTotal += texture.decodedBytes - before;
	}

	/** @internal */
	bytesOf(texture: Texture): number {
		return this.stat(TEXTURE_STAT_TEXTURE_BYTES, texture.handle);
	}

	/** @internal */
	droppedLevelsOf(texture: Texture): number {
		return this.stat(TEXTURE_STAT_DROPPED_LEVELS, texture.handle);
	}

	/** @internal */
	heldBackLevelsOf(texture: Texture): number {
		return this.stat(TEXTURE_STAT_HELD_BACK_LEVELS, texture.handle);
	}

	/**
	 * @internal Gives a texture of one layer storage of its own, for a shader that reads it as a
	 * texture array and so names its layer.
	 */
	readsAsArray(texture: Texture, call: string): void {
		const { core } = this;
		core.check(
			core.glue.setTextureOption(TEXTURE_OPTION_READ_AS_ARRAY, texture.handle),
			call,
			undefined,
			true,
		);
	}

	/** @internal True for the textures of the engine of `core`. */
	isOf(core: CoreMemory): boolean {
		return this.core === core;
	}

	/** @internal */
	layerOf(texture: Texture): number {
		return this.core.glue.textureLayer(texture.handle);
	}

	/**
	 * @internal Loads a texture's texels again with `reload` once a lost GPU held the only copy, and
	 * lets the texture memory budget drop its largest mip levels, which `reload` leaves out. With
	 * `whole`, `reload` gives every level, and the budget drops none.
	 */
	reloadsFrom(texture: Texture, reload: TextureReloader, whole = false): void {
		this.remakes.delete(texture);
		if (this.core.glue.setTextureReloadable(texture.handle, whole) === 0)
			this.reloaders.set(texture.handle, { texture, reload });
	}

	/** @internal Forgets a texture's file once the sketch gives it texels of its own. */
	forgetFile(texture: Texture): void {
		this.reloaders.delete(texture.handle);
	}

	/**
	 * @internal Writes texels that bring their own mip levels into a texture, as a load again of a
	 * file without its largest levels does.
	 */
	setTexels(texture: Texture, texels: Uint8Array | readonly Uint8Array[], call: string): void {
		let address = this.texelAddress(texture, texture.width, texture.height, call);
		for (const level of texels instanceof Uint8Array ? [texels] : texels) {
			this.core.view(Uint8Array, address, level.length).set(level);
			address += level.length;
		}
	}

	/**
	 * @internal Looks for a change of the texture memory budget's work once per frame, and starts
	 * the loads again that the engine asks for. Returns true when levels dropped or came back,
	 * or a load again started, so the quality change handlers run.
	 */
	pollBudget(): boolean {
		const epoch = this.stat(TEXTURE_STAT_BUDGET_EPOCH);
		if (epoch === this.budgetEpoch) return false;
		this.budgetEpoch = epoch;
		this.startReloads();
		return true;
	}

	/** Starts the loads again that wait for their turn, up to `RELOADS_AT_ONCE` at a time. */
	private startReloads(): void {
		while (this.reloading < RELOADS_AT_ONCE) {
			const load = this.retries.shift() ?? this.askedReload();
			if (!load) return;
			if (this.wanted(load)) this.runReload(load);
		}
	}

	/** The next load again that the engine asks for, or undefined without one. */
	private askedReload(): Reload | undefined {
		const { glue } = this.core;
		for (let handle = glue.takeTextureReload(); handle !== 0; handle = glue.takeTextureReload()) {
			const file = this.reloaders.get(handle);
			if (!file) {
				glue.failTextureReload(handle);
				continue;
			}
			const level = this.stat(TEXTURE_STAT_RELOAD_LEVEL, handle);
			const { texture } = file;
			const target = new Texture(
				this.stat(TEXTURE_STAT_RELOAD_TEXTURE, handle),
				Math.max(1, texture.width >> level),
				Math.max(1, texture.height >> level),
				texture.depth,
				texture.format,
				texture.colorSpace,
				texture.uvSet,
				this,
				texture.fromFile,
			);
			target.layout = texture.layout;
			return { file, level, target, failures: 0 };
		}
		return undefined;
	}

	/**
	 * True while the engine still waits for a load. A texture destroyed meanwhile took its hidden
	 * texture with it, and an engine that stopped meanwhile took every texture: its core belongs to
	 * no sketch any more. A GPU lost meanwhile took the hidden texture too, and the engine asks for
	 * the file again, so this load's failure says nothing about the file.
	 */
	private wanted({ file, target }: Reload): boolean {
		const { handle } = file.texture;
		return (
			!this.core.stopped &&
			this.reloaders.get(handle) === file &&
			this.stat(TEXTURE_STAT_RELOAD_TEXTURE, handle) === target.handle
		);
	}

	/** Runs a load, and tries a failed one again after a wait that grows with each failure. */
	private runReload(load: Reload): void {
		const { file, level, target } = load;
		this.reloading++;
		file.reload(level, target).then(
			() => this.finishReload(),
			(error: unknown) => {
				const wait = RELOAD_WAITS_MS[load.failures++];
				if (this.wanted(load)) {
					if (wait === undefined) this.giveUpReload(load, error);
					else
						setTimeout(() => {
							this.retries.push(load);
							if (!this.core.stopped) this.startReloads();
						}, wait);
				}
				this.finishReload();
			},
		);
	}

	/** Leaves a texture as it is, until the next loss of the GPU asks for its file once more. */
	private giveUpReload({ file }: Reload, error: unknown): void {
		this.core.glue.failTextureReload(file.texture.handle);
		if (DEV)
			console.warn(
				`The engine could not load a texture's file again, so the texture draws without the mip levels that it lacks: ${error instanceof Error ? error.message : String(error)}`,
			);
	}

	private finishReload(): void {
		this.reloading--;
		if (!this.core.stopped) this.startReloads();
	}

	/** @internal */
	destroy(texture: Texture): void {
		// The page stops sending a video's frames once no texture shows them.
		if (texture.video) {
			this.videos.delete(texture.video.name);
			this.page(VIDEO_FOLLOW, {
				name: texture.video.name,
				follow: false,
			} satisfies VideoFollowMessage);
			texture.video = undefined;
		}
		this.reloaders.delete(texture.handle);
		this.remakes.delete(texture);
		this.share.forget(texture);
		this.made.delete(texture);
		if (this.counted.delete(texture)) this.decodedTotal -= texture.decodedBytes;
		this.core.checkGrowth(
			this.core.glue.destroyTexture(texture.handle, this.time.frame),
			'texture.destroy',
			'a texture',
			true,
		);
	}

	private stat(field: number, texture = 0): number {
		return this.core.glue.textureStat(field, texture);
	}

	/**
	 * @internal The GPU bytes that the textures take once the memory budget has dropped every
	 * level that it can: a texture that the page cannot load again, such as a light map or one
	 * made from data, whole, and one from a file at the fewest levels that the budget leaves it.
	 */
	memoryFloorBytes(): number {
		return this.stat(TEXTURE_STAT_MEMORY_FLOOR);
	}

	/**
	 * @internal The `count` textures that take the most GPU memory now, in words. Only a development
	 * build's warning asks.
	 */
	largest(count: number): string[] {
		return [...this.made]
			.filter((texture) => texture.live)
			.map((texture) => ({ texture, bytes: this.bytesOf(texture) }))
			.sort((a, b) => b.bytes - a.bytes)
			.slice(0, count)
			.map(({ texture }) => {
				const { width, height, depth, fromFile } = texture;
				const size = `${width} x ${height}${depth > 1 ? ` x ${depth}` : ''}`;
				return `a texture of ${size} texels ${fromFile ? 'from a file' : 'made from data'}`;
			});
	}

	/**
	 * The GPU bytes that every texture holds, with the free layers of their texture arrays. It
	 * counts what the GPU holds already, so it grows as uploads finish.
	 */
	get memoryBytes(): number {
		return this.stat(TEXTURE_STAT_MEMORY_BYTES);
	}

	/**
	 * The widest and tallest texture this device takes: 4096 texels, or less on a WebGL2 device
	 * that allows less.
	 */
	get maxSize(): number {
		return this.stat(TEXTURE_STAT_MAX_SIZE);
	}

	/** @internal The last image id sent to the thread that draws, or 0 before the first. */
	get imagesSent(): number {
		return this.stat(TEXTURE_STAT_IMAGES_SENT);
	}

	/**
	 * The textures whose texels still wait to upload. A load finishes when its texels reach engine
	 * memory; the GPU takes them over the frames that follow, within the upload budget. A page that shows
	 * progress reads this as its upload phase.
	 */
	get pendingUploads(): number {
		return this.stat(TEXTURE_STAT_WAITING);
	}

	/** @internal */
	uploads(): TextureUploads {
		return {
			lastFrameBytes: this.stat(TEXTURE_STAT_LAST_FRAME_BYTES),
			largestFrameBytes: this.stat(TEXTURE_STAT_LARGEST_FRAME_BYTES),
			waiting: this.stat(TEXTURE_STAT_WAITING),
		};
	}

	/**
	 * @internal Sets the texel bytes that one frame may upload, in place of the quality setting's
	 * value until the sketch changes the setting or the preset. Tests take budgets below the
	 * setting's range.
	 */
	setUploadBudget(bytes: number): void {
		this.core.glue.setTextureOption(TEXTURE_OPTION_UPLOAD_BUDGET, bytes);
		this.ownBudget();
	}

	/**
	 * @internal Sets the GPU bytes that textures may take, rounded up to whole KiB, in place of the
	 * quality setting's value until the sketch changes the setting or the preset. Tests take budgets
	 * below the setting's range. A value above the setting's counts as the setting's.
	 */
	setMemoryBudget(bytes: number): void {
		const kib = Math.max(1, Math.ceil(bytes / 1024));
		this.core.glue.setTextureOption(
			TEXTURE_OPTION_MEMORY_BUDGET_KIB,
			this.memoryKiB === 0 ? kib : Math.min(kib, this.memoryKiB),
		);
		this.ownMemory();
	}

	/** @internal The texel bytes that one frame may upload, as the core holds it. */
	get uploadBudget(): number {
		return this.stat(TEXTURE_STAT_UPLOAD_BUDGET);
	}

	/** @internal The anisotropy cap of every texture's sampler, as the core holds it. */
	get maxAnisotropy(): number {
		return this.stat(TEXTURE_STAT_MAX_ANISOTROPY);
	}

	/**
	 * @internal Gives the core the texture settings among `names`: the upload budget, the
	 * anisotropy cap and the memory budget. The others belong to other parts of the engine.
	 */
	applyQuality(settings: QualitySettings, names: readonly QualitySettingName[]): void {
		const { glue } = this.core;
		if (names.includes('uploadBytesPerFrame'))
			glue.setTextureOption(TEXTURE_OPTION_UPLOAD_BUDGET, settings.uploadBytesPerFrame);
		if (names.includes('maxAnisotropy'))
			glue.setTextureOption(TEXTURE_OPTION_MAX_ANISOTROPY, settings.maxAnisotropy);
		if (names.includes('textureMemoryMiB')) {
			this.memoryKiB = limitKiB(settings.textureMemoryMiB);
			glue.setTextureOption(TEXTURE_OPTION_MEMORY_BUDGET_KIB, this.memoryKiB);
		}
	}
}

/** E1208 from a call, with the details of what it got. */
function invalid(call: string, detail: string): EngineError {
	return new EngineError('E1208', `${call}() ${detail}`);
}

/** The call that an error names when a texture could not make its texels again. */
const REMAKE = 'textures.fromData remake';

const quote = (value: unknown) => (typeof value === 'string' ? `'${value}'` : String(value));

/**
 * Throws E1208 unless the image holds pixels: a closed image, or one sent away already, has none.
 * Call it inside `if (DEV)`.
 */
function checkImage(image: ImageBitmap, call: string): void {
	if (!image || image.width === 0 || image.height === 0)
		throw invalid(
			call,
			'got an image without pixels: it was closed, or it went to the GPU already. Decode the image again.',
		);
}

/** Throws E1208 that lists the values when an option names none of them. Call it inside `if (DEV)`. */
function checkName(
	codes: Record<string, number>,
	value: string,
	option: string,
	call: string,
): void {
	if (codes[value] === undefined)
		throw invalid(
			call,
			`got the ${option} ${quote(value)}. Use ${Object.keys(codes).map(quote).join(' or ')}.`,
		);
}
