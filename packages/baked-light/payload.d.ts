// The types of the parts of the light-map module that the engine's light-map reader needs on every
// load (payload.js), which is plain JavaScript, so that Node runs it as it stands in the asset tool.
// The figures module (stats.js) gives the public ones; the rest serve the engine's reader and the
// figures module alone.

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

/** A light map's metadata, as `readLightMap` reads it. */
export interface LightMapFile {
	readonly kind: 'light-map';
	/** The file's JSON as it holds it, with the members that the engine does not read, frozen. */
	readonly metadata: { readonly [member: string]: unknown };
	readonly width: number;
	readonly height: number;
	readonly encoding: LightMapEncoding;
	/**
	 * The factor of the radiance's linear values. An `rgb8` map keeps its bytes and applies the
	 * factor where materials sample it. An `rgba16float` map stores its values times the factor.
	 */
	readonly scale: number;
	/** The texels across and down of the direction payload. */
	readonly directionWidth: number;
	readonly directionHeight: number;
	/** The name of the radiance file, relative to the metadata file's address. */
	readonly radianceFile: string;
	/** The name of the direction file, or undefined for a light map without a direction. */
	readonly directionFile: string | undefined;
}

/** A light map's payloads as the engine's loader uploads them, from `readLightMapPayloads`. */
export interface LightMapLevels {
	readonly width: number;
	readonly height: number;
	readonly encoding: LightMapEncoding;
	readonly scale: number;
	/**
	 * The radiance bytes, as the file holds them, with each lit island extended into the unlit
	 * space by the load's padding ring: three bytes per texel for `rgb8`, in sRGB, and eight bytes
	 * per texel for `rgba16float`, as little-endian half floats. A map without an unlit texel, or
	 * without a lit one, keeps the file's bytes. Row 0 is the row a mesh samples where its v = 0.
	 * glTF models count v from the top of a texture image, so for them row 0 is the map's top row.
	 */
	readonly radiance: Uint8Array;
	/**
	 * Three signed bytes per texel at the direction level's size: half the radiance's sides, or 1
	 * where a side is 1, when the call asks for that size. Each lit direction is repeated into the
	 * unlit space by the load's padding ring for the direction. It is undefined for a light map
	 * without a direction.
	 */
	readonly direction: Int8Array | undefined;
	/** The texels across and down of `direction`, or 0 without one. */
	readonly directionWidth: number;
	readonly directionHeight: number;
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

/**
 * The shape of a light map's load, from its metadata and the load's padding, and whether the load
 * measures its payloads: what `lightMapMemory` and `lightMapReport` take.
 */
export declare function lightMapShape(
	file: LightMapFile,
	padding: number,
	measures: boolean,
): LightMapShape;

/** The bytes of one direction texel: three signed bytes. */
export declare const DIRECTION_BYTES: 3;

/** The ring of texels that the engine's loader pads each lit island by when a load names none. */
export declare const DEFAULT_LIGHT_MAP_PADDING: 8;

/** The marker that every baked light file carries. */
export declare const BAKED_LIGHT_FORMAT: 'null3d.baked-light';

/** The version of a light-map file, whose payloads are binary files beside the metadata. */
export declare const LIGHT_MAP_VERSION: 2;

/** The longest side of a light map's payloads: the engine's largest texture. */
export declare const LIGHT_MAP_LONGEST_SIDE: 4096;

/**
 * The JSON object of a baked light file's text. Throws an `Error` that names the fault: text that
 * is not JSON or that a download cut short, a value that is not an object, or a wrong marker.
 */
export declare function bakedLightObject(text: string): Record<string, unknown>;

/**
 * The kind of a baked light file's object. Throws an `Error` for a kind that no reader takes, or
 * one other than `wanted`.
 */
export declare function bakedLightKind(
	file: Record<string, unknown>,
	wanted?: 'probe-grid' | 'light-map',
): 'probe-grid' | 'light-map';

/**
 * Throws when a file's version lies outside the window that its kind reads: `current` is the
 * present major version, and `oldest` the oldest one that the reader still takes.
 */
export declare function requireVersion(
	file: Record<string, unknown>,
	kind: string,
	current: number,
	oldest?: number,
): void;

/** The features that a file may require a reader to understand. */
export declare const KNOWN_FEATURES: Set<string>;

/**
 * Throws when a file names a required feature that this reader does not understand, as glTF's
 * `extensionsRequired` refuses an extension that a reader lacks.
 */
export declare function requireFeatures(
	file: Record<string, unknown>,
	known?: ReadonlySet<string>,
): void;

/**
 * Reads a light map's metadata from its file's text, as the engine's `assets.loadLightMap` reads
 * it. Throws an `Error` whose message names the first fault.
 */
export declare function readLightMap(text: string): LightMapFile;

/**
 * Reads the members of a light map's metadata object, whose marker and kind the caller checked.
 * Throws an `Error` whose message names the first fault.
 */
export declare function readLightMapObject(file: Record<string, unknown>): LightMapFile;

/**
 * Reads a light map's payloads as the engine's loader uploads them: the radiance with each lit
 * island extended by `padding` texels, and the direction padded and then sampled at
 * `directionSize`, which defaults to the radiance's size. Throws an `Error` that names the first
 * fault, such as a payload whose bytes do not match the metadata's size.
 */
export declare function readLightMapPayloads(
	file: LightMapFile,
	radiance: ArrayBuffer,
	direction?: ArrayBuffer,
	directionSize?: readonly [number, number],
	padding?: number,
): LightMapLevels;

/**
 * The address of a payload that a light map's metadata names: the name read from the metadata's
 * address, as a page reads a link, so a name may hold folders, a query, escapes or a whole address.
 * Throws an `Error` that names the fault for a name that is not an address.
 */
export declare function payloadAddress(name: string, metadata: string | URL): URL;

/**
 * Throws an `Error` that names the payload when a light map's radiance or direction file holds
 * `bytes` bytes, and the texels that its metadata gives need another count.
 */
export declare function requirePayloadSize(
	file: LightMapFile,
	payload: 'radiance' | 'direction',
	bytes: number,
): void;

/** A half float's full 16 bits, sign included, at a byte index of little-endian data. */
export declare function halfWord(bytes: Uint8Array, at: number): number;

/** `value` kept between `least` and `most`. */
export declare function clamp(value: number, least: number, most: number): number;

/** The value at `at` of an array of signed bytes whose length the caller has checked. */
export declare function signedByte(values: Int8Array, at: number): number;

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
