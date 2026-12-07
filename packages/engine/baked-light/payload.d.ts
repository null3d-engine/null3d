// The types of the parts of the light-map module that the engine's light-map reader needs on every
// load (payload.js), which is plain JavaScript, so that Node runs it as it stands in the asset tool.
// The figures module (stats.js) gives the public ones; the rest serve the figures module alone.

/** How a light map's file encodes its radiance. */
export type LightMapEncoding = 'rgb8' | 'rgba16float';

/**
 * A radiance payload: three sRGB bytes per texel for `rgb8`, or four little-endian half floats per
 * texel for `rgba16float`, from the row that a mesh samples where its v = 0.
 */
export interface RadiancePayload {
	readonly bytes: Uint8Array;
	readonly width: number;
	readonly height: number;
	readonly encoding: LightMapEncoding;
	/** The factor of the radiance's linear values. The default is 1. */
	readonly scale?: number;
}

/** What a light map's metadata and load give its memory: its sizes, encoding and padding. */
export interface LightMapShape {
	readonly width: number;
	readonly height: number;
	readonly encoding: LightMapEncoding;
	/** The radiance's scale. The default is 1. */
	readonly scale?: number;
	/** True for a map with a direction payload. */
	readonly direction: boolean;
	/** The direction file's sides. The default is the radiance's. */
	readonly directionWidth?: number;
	readonly directionHeight?: number;
	/** The load's padding ring in texels. The default is 8, and 0 turns the padding off. */
	readonly padding?: number;
	/**
	 * True for a load that measures its payloads: one that gives a report, one in a development
	 * build, or one whose direction check refuses a fault. The default is false.
	 */
	readonly measures?: boolean;
}

/** The memory that a light map takes as the engine's loader builds it, in bytes. */
export interface LightMapMemory {
	/** The GPU bytes of the radiance level. */
	readonly radianceLevelBytes: number;
	/** The GPU bytes of the direction level, or 0 for a map without a direction. */
	readonly directionLevelBytes: number;
	/** The GPU bytes of both levels. */
	readonly gpuBytes: number;
	/** The bytes of the engine's memory that hold the levels until their upload ends. */
	readonly engineBytes: number;
	/**
	 * The bytes of every array that the load makes on the page's JavaScript heap, at the most that
	 * each can take: the downloaded payloads, the padding's copies and working arrays, the
	 * resampled direction, the levels' buffer, and the measure's arrays for a load that measures.
	 */
	readonly hostBytes: number;
	/** `engineBytes` and `hostBytes` together. */
	readonly peakBytes: number;
}

/** The bytes of one direction texel: three signed bytes. */
export declare const DIRECTION_BYTES: 3;

/** The bytes of one radiance texel of a payload in `encoding`. Throws for another encoding. */
export declare function radianceTexelBytes(encoding: LightMapEncoding): 3 | 8;

/** The sides of a light map's direction level: half the radiance's, or 1 where a side is 1. */
export declare function directionLevelSize(width: number, height: number): [number, number];

/**
 * Marks each zero texel of a radiance payload with 1 in `zeros`, one byte for each texel, and gives
 * their count. The engine's padding fills exactly these texels. Throws an `Error` when the payload
 * or the mask does not match the payload's size.
 */
export declare function markZeroRadiance(radiance: RadiancePayload, zeros: Uint8Array): number;

/** The most runs of zero texels that one row of a page `width` texels wide holds. */
export declare function runsInRow(width: number): number;

/** The bytes that the count of enclosed zero texels takes for a page `width` texels wide. */
export declare function enclosedCountBytes(width: number): number;

/** The memory that a light map takes as the engine's loader builds it. */
export declare function lightMapMemory(map: LightMapShape): LightMapMemory;

/** The linear value of each sRGB byte. */
export declare function srgbLinearTable(): Float64Array;

/**
 * The sRGB byte that an `rgb8` map's texture holds for each value of a direction axis, indexed by
 * the file's signed byte plus 127, with the byte below -127 at the first entry. Each call gives a
 * copy of its own, so a caller's write changes no level that the engine writes.
 */
export declare function directionSrgbBytes(): Uint8Array;

/**
 * The table of `directionSrgbBytes` that the engine writes direction levels with and the samplers
 * read: the module's one copy, which no caller may change.
 */
export declare function directionSrgbTable(): Uint8Array;

/** The value at `at` of an array of bytes whose length the caller has checked. */
export declare function u8(values: Uint8Array, at: number): number;

/** The value at `at` of an array of numbers whose length the caller has checked. */
export declare function number(values: ArrayLike<number>, at: number): number;

/**
 * Throws when the size is not two whole numbers of 1 or more, or when `bytes` does not hold
 * `width` x `height` texels of `size` bytes.
 */
export declare function requireSize(
	bytes: ArrayLike<number>,
	width: number,
	height: number,
	size: number,
	name: string,
): void;
