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
	lightMapShape,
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

/** The zero texels of a radiance payload: the figures that W1440 reads. */
export interface RadianceZeros {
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

/** The zero and near-black texels of a radiance payload. */
export interface RadianceStats extends RadianceZeros {
	/**
	 * The near-black line that `nearBlack` used, in linear light after the map's scale: by default
	 * `NEAR_BLACK_RADIANCE`.
	 */
	readonly minRadiance: number;
	/**
	 * The texels whose largest channel, in linear light after the map's scale, is below
	 * `minRadiance`. The compare is strict. The zero texels count too whenever the line is above 0.
	 */
	readonly nearBlack: number;
	/** `nearBlack` as a share of `texels`, from 0 to 1. */
	readonly nearBlackShare: number;
	/**
	 * The texels whose largest channel, decoded from the stored code at scale 1, is at or below the
	 * light of sRGB byte 8: the file's dimmest step that the encoder writes as light. The map's
	 * scale multiplies both values, so the count is of the stored step. At a dim exposure these
	 * texels can draw black, so a report counts them apart from the near-black ones. The zero
	 * texels and the near-black ones count too, and at scale 0 every finite texel counts.
	 */
	readonly dimmest: number;
	/** `dimmest` as a share of `texels`, from 0 to 1. */
	readonly dimmestShare: number;
	/**
	 * The texels with a channel that is not finite, such as a half float's NaN or infinity. Only a
	 * half-float payload holds one.
	 */
	readonly nonFinite: number;
}

/** The figures that `lightMapFindings` judges; it judges a warning only with its figures. */
export interface LightMapFindingFigures {
	/** The radiance as the load made it, padded: W1440 reads its enclosed texels. */
	readonly loadedRadiance?: RadianceZeros;
	/** The direction file: W1441 reads its zero texels, and W1442 its texels off unit length. */
	readonly fileDirection?: DirectionStats;
	/** The direction level as the load made it: W1441 reads its zero texels under lit radiance. */
	readonly loadedDirection?: DirectionStats;
}

/** A warning that a light map's figures raise, as the engine's loader raises it. */
export interface LightMapFinding {
	readonly code: 'W1440' | 'W1441' | 'W1442';
	/** The texels at fault. */
	readonly texels: number;
	/** The texels of the payload that holds them. */
	readonly of: number;
	/** For W1441, true when the direction file holds only zero-length texels. */
	readonly all?: boolean;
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

/**
 * One light map's radiance, as a diff reads it: its file, which decides the texels that it lights,
 * and its loaded level, after the load's padding, which gives the light that the engine draws.
 */
export interface RadianceDiffMap {
	readonly file: RadiancePayload;
	/** The level that the load makes, at the file's size. Without it, the file gives the light. */
	readonly loaded?: RadiancePayload;
}

/**
 * One light map's direction, as a diff reads it: its direction file, and its radiance file, which
 * decides the texels under lit radiance.
 */
export interface DirectionDiffMap {
	readonly direction: DirectionPayload;
	readonly radiance: RadiancePayload;
}

/** How the radiance of two light maps differs, on the grid of the first. */
export interface RadianceDiff {
	/** The texels of the first map's grid. */
	readonly texels: number;
	/** True when the second map has another size, and is read at the first map's texel centres. */
	readonly resampled: boolean;
	/** The texels that compare: those that a lit texel of either file overlaps, and that hold only
	 * finite values in both maps. */
	readonly compared: number;
	/**
	 * The texels with a channel that is not finite, among those that a lit texel of either file
	 * overlaps: each map's own count. Such a texel does not compare.
	 */
	readonly nonFinite: { readonly before: number; readonly after: number };
	/** The compared texels with a channel that moved by more than the threshold. */
	readonly changed: number;
	/** `changed` as a share of `compared`, or 0 when no texel compares. */
	readonly changedShare: number;
	/** The changed texels whose signed change is below 0, and those whose change is above it. */
	readonly darker: number;
	readonly lighter: number;
	/** The mean signed change of the changed texels, in linear light, or 0 without one. */
	readonly meanChange: number;
	/** The mean signed change of every compared texel, in linear light: the page's change. */
	readonly comparedMeanChange: number;
}

/** How the direction of two light maps differs, on the grid of the first map's direction file. */
export interface DirectionDiff {
	/** The texels of the first map's direction file. */
	readonly texels: number;
	/** True when the second direction has another size, and is read at the first one's texel centres. */
	readonly resampled: boolean;
	/** The texels that compare: those that a lit texel of either radiance file overlaps. */
	readonly compared: number;
	/** The compared texels whose angle passed the threshold, or whose length became or stopped being zero. */
	readonly changed: number;
	/** `changed` as a share of `compared`, or 0 when no texel compares. */
	readonly changedShare: number;
	/** The compared texels of zero length in the second map and not in the first. */
	readonly becameZero: number;
	/** The compared texels of zero length in the first map and not in the second. */
	readonly stoppedZero: number;
	/** The largest angle between two compared texels that are not zero, in degrees. */
	readonly maxAngle: number;
}

/** The length of a unit direction in a direction payload's steps. */
export declare const DIRECTION_UNIT: 127;

/** How far a direction's length may lie from a unit vector, in steps, and still count as one. */
export declare const DIRECTION_TOLERANCE: 2;

/** The length below which a stored direction leans toward the mesh's normal, as a share of one. */
export declare const SHORT_DIRECTION: 0.25;

/**
 * The default near-black line, in linear light at scale 1: the midpoint between the module's own
 * sRGB decodes of bytes 7 and 8, about 0.0023. Byte 7 lies below it and byte 8 above it, in an
 * `rgb8` map and as the nearest half float alike.
 */
export declare const NEAR_BLACK_RADIANCE: number;

/**
 * The light of an sRGB byte 8 texel at scale 1, in linear light, about 0.0024: the dimmest step
 * that clears the default near-black line. At a dim exposure this step and everything below it can
 * still draw black, so `RadianceStats.dimmest` counts them.
 */
export declare const BYTE8_RADIANCE: number;

/**
 * True when a decoded radiance is near-black: its largest channel, in linear light after the map's
 * scale, is below `minRadiance` (by default `NEAR_BLACK_RADIANCE`). The compare is strict, so a
 * value on the line is not black, and at a line of 0 nothing is.
 */
export declare function nearBlack(
	red: number,
	green: number,
	blue: number,
	minRadiance?: number,
): boolean;

/**
 * The zero texels of a radiance payload and those in holes that lit texels enclose: the figures of
 * `radianceStats` without the near-black count. Throws an `Error` when the payload's bytes do not
 * match its size.
 */
export declare function radianceZeros(radiance: RadiancePayload): RadianceZeros;

/**
 * The zero texels of a radiance payload, those in holes that lit texels enclose, and the texels
 * below the near-black line `minRadiance`. Throws an `Error` when the payload's bytes do not match
 * its size, or for a line that is not a finite number of 0 or more.
 */
export declare function radianceStats(
	radiance: RadiancePayload,
	minRadiance?: number,
): RadianceStats;

/**
 * The warnings W1440, W1441 and W1442 that a light map's figures raise, by the rules of the
 * engine's loader. A warning whose figures are not given is not judged.
 */
export declare function lightMapFindings(figures: LightMapFindingFigures): LightMapFinding[];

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
	minRadiance?: number,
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
	minRadiance?: number,
): LightMapReport;

/**
 * The four texels around a texture coordinate and their weights: `bilinearTexelsAt` at the
 * coordinate times each side.
 */
export declare function bilinearTexels(
	width: number,
	height: number,
	u: number,
	v: number,
): [number, number, number, number, number, number];

/**
 * The four texels around a place in texel units and their weights, as the bilinear filter of
 * `sampleRadianceAt` and `sampleDirectionAt` reads them, clamped at the edges: the texels at the top
 * left, top right, bottom left and bottom right, as indices row by row, then the weights across and
 * down of the right and bottom texels. Texel `i` spans `i` to `i + 1`, so its centre is at
 * `i + 0.5`, and a place on it gives that texel all the weight, exactly.
 */
export declare function bilinearTexelsAt(
	width: number,
	height: number,
	x: number,
	y: number,
): [number, number, number, number, number, number];

/**
 * Samples a radiance payload at a texture coordinate: `sampleRadianceAt` at the coordinate times
 * each side.
 */
export declare function sampleRadiance<T extends Vec3Out>(
	out: T,
	radiance: RadiancePayload,
	u: number,
	v: number,
): T;

/**
 * Samples a radiance payload at a place in texel units, as `bilinearTexelsAt` reads it, with a
 * bilinear filter that clamps at the edges, and writes its linear light, times the payload's scale,
 * into `out`. A place on a texel's centre reads that texel exactly.
 */
export declare function sampleRadianceAt<T extends Vec3Out>(
	out: T,
	radiance: RadiancePayload,
	x: number,
	y: number,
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
 * Samples a direction payload at a place in texel units, as `bilinearTexelsAt` reads it, as
 * `sampleDirection` does at a texture coordinate.
 */
export declare function sampleDirectionAt<T extends Vec3Out>(
	out: T,
	direction: DirectionPayload,
	x: number,
	y: number,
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
 * How the radiance of two light maps differs as the engine draws them, on the grid of `before`.
 * The texels that a lit texel of either file overlaps compare, and `after` is read through the
 * bilinear filter at the texel centres of `before` when its size differs. A texel changes when a
 * channel moves by more than `thresholdSteps` steps of the sRGB curve, in linear light times each
 * map's scale; the curve's scale is the larger of the two maps', so one byte of the coarser map is
 * one step. A texel with a channel that is not finite does not compare, and each map's count of
 * such texels is given. Throws an `Error` when a payload's bytes do not match its size, a loaded
 * level's size is not its file's, or the threshold is not a finite number of 0 or more.
 */
export declare function radianceDiff(
	before: RadianceDiffMap,
	after: RadianceDiffMap,
	thresholdSteps: number,
): RadianceDiff;

/**
 * How the direction of two light maps differs, on the grid of the direction file of `before`. The
 * texels that a lit texel of either radiance file overlaps compare, and the direction of `after` is
 * read through the bilinear filter at the texel centres of `before` when its size differs. Throws an `Error` when a payload's bytes do not match its size, or the threshold is
 * not a finite number of 0 or more.
 */
export declare function directionDiff(
	before: DirectionDiffMap,
	after: DirectionDiffMap,
	thresholdDegrees: number,
): DirectionDiff;
