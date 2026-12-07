// The types of the light-map figures that the engine and the asset tool share (stats.js), which is
// plain JavaScript, so that Node runs it as it stands in the asset tool. The parts that every load
// of the engine needs come from payload.js, and this module gives them too.

import type { LightMapEncoding, LightMapMemory, LightMapShape, RadiancePayload } from './payload';

export type {
	LightMapEncoding,
	LightMapFile,
	LightMapLevels,
	LightMapMemory,
	LightMapShape,
	RadiancePayload,
} from './payload';
export {
	BAKED_LIGHT_FORMAT,
	DEFAULT_LIGHT_MAP_PADDING,
	directionLevelSize,
	directionSrgbBytes,
	lightMapMemory,
	markZeroRadiance,
	payloadAddress,
	radianceTexelBytes,
	readLightMap,
	readLightMapPayloads,
	requirePayloadSize,
} from './payload';

/** An array of three numbers that a call writes into. */
export type Vec3Out = { [index: number]: number; readonly length: number };

/** A direction payload: three signed bytes per texel, each axis of the unit direction times 127. */
export interface DirectionPayload {
	readonly bytes: Int8Array;
	readonly width: number;
	readonly height: number;
}

/** The zero texels of a radiance payload. */
export interface RadianceStats {
	readonly width: number;
	readonly height: number;
	readonly texels: number;
	/** The texels whose three color channels are exactly zero. */
	readonly zero: number;
	/** `zero` as a share of `texels`, from 0 to 1. */
	readonly zeroShare: number;
	/**
	 * The zero texels whose zero region touches no edge of the page, through the texels beside
	 * each other across and down: holes that lit texels enclose, rather than gutter.
	 */
	readonly enclosed: number;
}

/** One enclosed zero region of a radiance payload: a hole that lit texels enclose. */
export interface ZeroRegion {
	/** Its zero texels. */
	readonly texels: number;
	/** The first and the last column, and the first and the last row, that hold its texels. */
	readonly left: number;
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
}

/** The enclosed zero regions of a radiance payload, with the region of each texel. */
export interface ZeroRegions {
	/** Their zero texels: `RadianceStats.enclosed` of the same payload. */
	readonly enclosed: number;
	/** The regions, in the order in which a walk down the rows closes them. */
	readonly regions: readonly ZeroRegion[];
	/** For each texel, row by row, its region's place in `regions`, or -1 for a texel in none. */
	readonly labels: Int32Array;
}

/** The least, the largest and the mean value of one axis, in the payload's steps. */
export interface AxisStats {
	readonly min: number;
	readonly max: number;
	readonly mean: number;
}

/**
 * The figures of a direction payload. Lengths and axes are in the payload's steps, where 127 is a
 * unit vector, and leave the zero-length texels out.
 */
export interface DirectionStats {
	readonly width: number;
	readonly height: number;
	readonly texels: number;
	/** The texels whose three axes are zero. */
	readonly zero: number;
	/** The zero texels that any part of a radiance texel that is not zero overlaps. */
	readonly zeroUnderLit: number;
	/** The texels whose y axis is below zero. */
	readonly down: number;
	/** The texels whose length lies more than `DIRECTION_TOLERANCE` steps from 127. */
	readonly offUnit: number;
	/** The shortest length, or 0 when every texel is zero. */
	readonly lengthMin: number;
	/** The longest length, or 0 when every texel is zero. */
	readonly lengthMax: number;
	readonly x: AxisStats;
	readonly y: AxisStats;
	readonly z: AxisStats;
}

/** The figures of a radiance payload and of its direction payload, if it has one. */
export interface LightMapStats {
	readonly radiance: RadianceStats;
	readonly direction: DirectionStats | undefined;
}

/** A light map's payloads: its radiance, and its direction when it has one. */
export interface LightMapPayloads {
	readonly radiance: RadiancePayload;
	readonly direction?: DirectionPayload;
}

/** A light map load's report, as the engine's loader gives it with `report: true`. */
export interface LightMapReport {
	/** The payloads as the bake wrote them. */
	readonly file: LightMapStats;
	/** The payloads after the load's padding and the direction's resample. */
	readonly loaded: LightMapStats;
	readonly memory: LightMapMemory;
}

/** How the radiance of two maps of one size differs. */
export interface RadianceDiff {
	readonly texels: number;
	/** The texels with a channel that moved by more than the threshold. */
	readonly changed: number;
	readonly changedShare: number;
	/** The mean signed change of the changed texels, in linear light. Below 0 is darker. */
	readonly meanChange: number;
}

/** How the direction of two maps of one size differs. */
export interface DirectionDiff {
	readonly texels: number;
	/** The texels whose angle passed the threshold, or whose length became or stopped being zero. */
	readonly changed: number;
	readonly changedShare: number;
	/** The texels of zero length in one map and not in the other. */
	readonly zeroChanged: number;
	/** The largest angle between two texels that are not zero, in degrees. */
	readonly maxAngle: number;
}

/** The length of a unit direction in a direction payload's steps. */
export declare const DIRECTION_UNIT: 127;

/** How far a direction's length may lie from a unit vector, in steps, and still count as one. */
export declare const DIRECTION_TOLERANCE: 2;

/** The length below which a stored direction leans toward the mesh's normal, as a share of one. */
export declare const SHORT_DIRECTION: 0.25;

/**
 * The zero texels of a radiance payload, and those in holes that lit texels enclose. Throws an
 * `Error` when the payload's bytes do not match its size.
 */
export declare function radianceStats(radiance: RadiancePayload): RadianceStats;

/**
 * The enclosed zero regions of a radiance payload, which the walk of `radianceStats` counts, with
 * the region of each texel. Throws an `Error` when the payload's bytes do not match its size.
 */
export declare function zeroRegions(radiance: RadiancePayload): ZeroRegions;

/**
 * The figures of a direction payload. `litRadiance`, of any size, decides which texels lie under
 * lit radiance: those that any part of a lit texel of it overlaps. Without it, none does. Throws an
 * `Error` when a payload's bytes do not match its size.
 */
export declare function directionStats(
	direction: DirectionPayload,
	litRadiance?: RadiancePayload,
): DirectionStats;

/**
 * The figures of a radiance payload and of a direction payload of any size, in one pass over the
 * radiance. `litRadiance`, when given, decides which direction texels lie under lit radiance in
 * place of `radiance`. Throws an `Error` when a payload's bytes do not match its size.
 */
export declare function lightMapStats(
	radiance: RadiancePayload,
	direction?: DirectionPayload,
	litRadiance?: RadiancePayload,
): LightMapStats;

/**
 * A load's report: the figures of the files, those of what the load made of them (the files' own
 * when `loaded` is left out), and the memory that a load of `shape` takes as it measures its
 * payloads. The loaded direction lies under lit radiance where the file's radiance is lit.
 */
export declare function lightMapReport(
	shape: LightMapShape,
	file: LightMapPayloads,
	loaded?: LightMapPayloads,
): LightMapReport;

/**
 * Samples a radiance payload at a texture coordinate with a bilinear filter that clamps at the
 * edges, and writes its linear light, times the payload's scale, into `out`.
 */
export declare function sampleRadiance<T extends Vec3Out>(
	out: T,
	radiance: RadiancePayload,
	u: number,
	v: number,
): T;

/**
 * Samples a direction payload at a texture coordinate with a bilinear filter that clamps at the
 * edges, and writes the blended direction, as a share of a unit vector on each axis, into `out`.
 * With the map's `encoding`, each axis is the value that the engine's texture holds for it, as a
 * shader reads it; without it, the file's byte over 127.
 */
export declare function sampleDirection<T extends Vec3Out>(
	out: T,
	direction: DirectionPayload,
	u: number,
	v: number,
	encoding?: LightMapEncoding,
): T;

/**
 * The weight that the lit shader gives a directional light map, from a stored direction, the mesh's
 * unit normal and the shading normal after a normal map. The direction is mirrored into the
 * surface's hemisphere and a short one leans toward the normal; the guarded direction goes into
 * `out`. The weight is 1 without a normal map, and lies between 0 and 2 with one.
 */
export declare function directionWeight(
	out: Vec3Out,
	stored: ArrayLike<number>,
	normal: ArrayLike<number>,
	shading: ArrayLike<number>,
): number;

/**
 * How the radiance of two maps of one size differs, in linear light. Throws an `Error` for maps of
 * two sizes.
 */
export declare function radianceDiff(
	before: RadiancePayload,
	after: RadiancePayload,
	threshold: number,
): RadianceDiff;

/** How the direction of two maps of one size differs. Throws an `Error` for maps of two sizes. */
export declare function directionDiff(
	before: DirectionPayload,
	after: DirectionPayload,
	thresholdDegrees: number,
): DirectionDiff;
