// The reader and the writer of baked light files: one documented format for probe grids and light
// maps that a tool outside the engine baked (decision record D-243, and hook H6 of D-418, with the
// split light map of D-412). A file is JSON with a marker, a version and a kind. A probe grid is
// version 1, and its large numbers travel as base64 so that a reader sees one value per element
// rather than a JSON number array. A light map is version 2: its metadata names binary files beside
// it, which a download gives whole, so the reader never parses or base64-decodes a texture.
//
// A probe-grid file holds the four values of `LightProbeGridData`, so a grid that `bakeProbes` made
// in the browser writes the same format that a bake in another tool writes. A light-map file names
// a radiance payload and, for a directional light map, the light's direction at each texel.
//
// Every fault names itself: a wrong marker, a version that this engine does not read, a kind that
// the call does not take, an element count that does not match the file's own size, and text that
// stops before its JSON is complete. A light map's metadata and payloads are read, padded and
// resampled by the light-map module that the engine shares with the asset tool, so the tool refuses
// what the engine refuses and samples the levels that the engine uploads.
//
// This module loads on first use, so a page that reads no baked light file downloads none of it.

import {
	BAKED_LIGHT_FORMAT,
	bakedLightKind,
	bakedLightObject,
	directionSrgbTable,
	type LightMapFile,
	type LightMapLevels,
	lightMapMemory,
	lightMapShape,
	readLightMapObject,
	requireFeatures,
	requireVersion,
} from '@null3d/baked-light/payload';
import type { CheckMode } from '../errors/checks';
import type { EngineWarning, WarningCode } from '../errors/warnings';
import { FILE_LIMITS } from './file-limits';
import { halfToFloat, toHalfFloat } from './half-float';
import { FEWEST_PROBES, LightProbeGridData, PROBE_FLOATS, skyFloats } from './light-probes';
import { MOST_PROBES, type ProbeCounts } from './probe-grid';
import type { Texture, Textures } from './textures';

export {
	BAKED_LIGHT_FORMAT,
	DEFAULT_LIGHT_MAP_PADDING,
	directionLevelSize,
	LIGHT_MAP_VERSION,
	lightMapShape,
	payloadAddress,
	readLightMapPayloads,
} from '@null3d/baked-light/payload';

/**
 * The feature of a probe grid whose coefficients hold the bounce of a white sky, which the live sky
 * and the sun light. A reader that does not know it would draw the grid far too bright.
 */
const LIVE_BOUNCE_FEATURE = 'live-bounce';
/**
 * The feature of a probe grid whose `fixedCoefficients` hold the fixed bounce of lamps and glowing
 * surfaces beside the live sky and sun bounce.
 */
const FIXED_BOUNCE_FEATURE = 'fixed-bounce';
/**
 * The feature of a probe grid whose base64 members hold 16-bit floats in place of 32-bit ones. The
 * GPU keeps a grid as such floats, so the file is half the size and the grid draws the same.
 */
const HALF_FLOAT_FEATURE = 'half-float';
/**
 * The feature of a probe grid that holds the light of more than one bounce. A reader that does not
 * know it would brighten the pale corners a second time.
 */
const LATER_BOUNCES_FEATURE = 'later-bounces';
/** The features that a probe-grid file may require. */
const PROBE_GRID_FEATURES: ReadonlySet<string> = new Set([
	LIVE_BOUNCE_FEATURE,
	FIXED_BOUNCE_FEATURE,
	LATER_BOUNCES_FEATURE,
	HALF_FLOAT_FEATURE,
]);

/** The version of a probe-grid file, whose payloads are base64 in the JSON. */
export const PROBE_GRID_VERSION = 1;

/**
 * How a light map's file encodes its radiance.
 *
 * @category api/assets
 */
export type LightMapEncoding = 'rgb8' | 'rgba16float';

/** A probe grid baked outside the engine: its placement and its probes' coefficients. */
export interface BakedProbeGrid {
	readonly kind: 'probe-grid';
	readonly grid: LightProbeGridData;
}

/** The metadata of a split light map: where its binary payloads lie and how to read them. */
export interface BakedLightMapFile extends LightMapFile {
	/** The file's JSON as it holds it, with the members that the engine does not read, frozen. */
	readonly metadata: LightMapMetadata;
}

/** A baked light file that this engine reads. */
export type BakedLight = BakedProbeGrid | BakedLightMapFile;

/** A light map's payloads, with its direction at the size of the light map's second mip level. */
export type BakedLightMapData = LightMapLevels;

/**
 * A light map file's metadata as the file holds it: the engine's own members, which the load
 * checked, and every member that the engine does not read, such as a bake tool's record of the
 * scene it baked. A page or a test can read such a member to refuse a stale bake. `proofOnly: true`
 * marks a map that a bake made to check its pipeline, and the load logs W1444 for it in every
 * build. The object and every object in it are frozen.
 *
 * @category api/assets
 */
export interface LightMapMetadata {
	/** The format's marker. */
	readonly format: 'null3d.baked-light';
	/** The format's version for a light map. */
	readonly version: 2;
	/** The file's kind. */
	readonly kind: 'light-map';
	/** The radiance's texels across. */
	readonly width: number;
	/** The radiance's texels down. */
	readonly height: number;
	/** How the radiance file encodes its texels. */
	readonly encoding: LightMapEncoding;
	/** The radiance file's name. */
	readonly radianceFile: string;
	/** Every other member, as the file holds it. */
	readonly [member: string]: unknown;
}

/**
 * The zero and near-black texels of a light map's radiance.
 *
 * @category api/assets
 */
export interface LightMapRadianceStats {
	/** The texels across. */
	readonly width: number;
	/** The texels down. */
	readonly height: number;
	/** The texels in all. */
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
	/**
	 * The near-black line, in linear light after the map's scale: the midpoint between the decodes
	 * of sRGB bytes 7 and 8 at scale 1, the same for both encodings.
	 */
	readonly minRadiance: number;
	/**
	 * The texels whose largest channel, in linear light after the map's scale, is below
	 * `minRadiance`. The compare is strict, so at a line above 0 the zero texels count too. A dark
	 * bake is no fault, so no warning reads this figure.
	 */
	readonly nearBlack: number;
	/** `nearBlack` as a share of `texels`, from 0 to 1. */
	readonly nearBlackShare: number;
	/**
	 * The texels whose largest channel, decoded from the stored code at scale 1, is at or below the
	 * light of sRGB byte 8: the file's dimmest step that the encoder writes as light. The map's
	 * scale multiplies both values, so the count is of the stored step. At a dim exposure these
	 * texels can draw black, so the report counts them apart from the near-black ones. The zero
	 * texels and the near-black ones count too, and at scale 0 every finite texel counts.
	 */
	readonly dimmest: number;
	/** `dimmest` as a share of `texels`, from 0 to 1. */
	readonly dimmestShare: number;
	/**
	 * The texels with a channel that is not finite, such as a half float's NaN or infinity. Only a
	 * half-float payload holds one, and no warning reads the count.
	 */
	readonly nonFinite: number;
}

/**
 * The least, the largest and the mean value of one axis of a light map's direction, in the
 * payload's steps, where 127 is a unit vector.
 *
 * @category api/assets
 */
export interface LightMapAxisStats {
	/** The least value. */
	readonly min: number;
	/** The largest value. */
	readonly max: number;
	/** The mean value. */
	readonly mean: number;
}

/**
 * The figures of a light map's direction. Lengths and axes are in the payload's steps, where 127
 * is a unit vector, and leave the zero-length texels out.
 *
 * @category api/assets
 */
export interface LightMapDirectionStats {
	/** The texels across. */
	readonly width: number;
	/** The texels down. */
	readonly height: number;
	/** The texels in all. */
	readonly texels: number;
	/** The texels whose three axes are zero. */
	readonly zero: number;
	/**
	 * The zero texels that any part of a lit radiance texel overlaps. For the loaded direction, the
	 * file's own radiance decides which texels are lit, so the padding's ring does not count.
	 */
	readonly zeroUnderLit: number;
	/** The texels whose y axis is below zero. */
	readonly down: number;
	/** The texels whose length lies more than 2 steps from 127. */
	readonly offUnit: number;
	/** The shortest length, or 0 when every texel is zero. */
	readonly lengthMin: number;
	/** The longest length, or 0 when every texel is zero. */
	readonly lengthMax: number;
	/** The x axis. */
	readonly x: LightMapAxisStats;
	/** The y axis. */
	readonly y: LightMapAxisStats;
	/** The z axis. */
	readonly z: LightMapAxisStats;
}

/**
 * The figures of a light map's radiance and of its direction, if it has one.
 *
 * @category api/assets
 */
export interface LightMapPayloadStats {
	/** The radiance's figures. */
	readonly radiance: LightMapRadianceStats;
	/** The direction's figures, or undefined for a map without a direction. */
	readonly direction: LightMapDirectionStats | undefined;
}

/**
 * The memory that a light map takes as it loads, in bytes.
 *
 * @category api/assets
 */
export interface LightMapMemory {
	/** The GPU bytes of the radiance level. */
	readonly radianceLevelBytes: number;
	/** The GPU bytes of the direction level, or 0 for a map without a direction. */
	readonly directionLevelBytes: number;
	/** The GPU bytes of both levels. */
	readonly gpuBytes: number;
	/** The bytes of the engine's memory that hold both levels until their upload ends. */
	readonly engineBytes: number;
	/**
	 * The bytes of every array that the load makes on the page's JavaScript heap, at the most that
	 * each can take: the downloaded payloads; while padding is on, the padding's mask, padded copy
	 * and list of unlit texels for each payload; the direction resampled to its level when the file
	 * holds another size; the buffer of both levels; and, for a load that measures its payloads, the
	 * measure's masks and working arrays. A map with fewer unlit texels takes less.
	 */
	readonly hostBytes: number;
	/** `engineBytes` and `hostBytes` together. */
	readonly peakBytes: number;
}

/**
 * What a light map's load measured, with the `report` option of `assets.loadLightMap`. `file`
 * describes the payloads as the bake wrote them. `loaded` describes the textures that the GPU
 * reads: the radiance after the load's padding, and the direction at its level after the padding
 * and the resample. The two agree for a map loaded with `padding: 0` whose direction file is at
 * half the radiance's sides.
 *
 * @category api/assets
 */
export interface LightMapReport {
	/** The payloads as the files hold them. */
	readonly file: LightMapPayloadStats;
	/** The payloads as the textures hold them. */
	readonly loaded: LightMapPayloadStats;
	/** The memory that the load takes. */
	readonly memory: LightMapMemory;
}

/**
 * A light map from `assets.loadLightMap`: its radiance texture, ready for a material's `lightMap`,
 * and the light's direction at each texel for a directional light map.
 *
 * @category api/assets
 */
export interface LightMapData {
	/** The texels across. */
	readonly width: number;
	/** The texels down. */
	readonly height: number;
	/**
	 * The file's `scale`: the factor of the radiance's linear values. An `rgb8` map keeps its 8-bit
	 * texture. Each material that takes it as `lightMap` multiplies its `lightMapIntensity` by this
	 * factor where it samples the map. An `rgba16float` map holds its values already scaled.
	 */
	readonly scale: number;
	/** The radiance, as a texture that a material takes as `lightMap`. */
	readonly texture: Texture;
	/**
	 * Three signed bytes per texel, from -127 to 127: each axis of the direction times 127. It
	 * starts at the same row as the radiance: the row a mesh samples where its v = 0, which for
	 * glTF models is the map's top row. It is at the direction level's size: half the radiance's
	 * sides, or 1 where a side is 1. It is undefined for a light map without a direction.
	 */
	readonly direction: Int8Array | undefined;
	/**
	 * The direction's texture: the light map's own texture when its direction lies in its second
	 * mip level, or a texture of its own for a 1 x 1 map, which has no second level. Give it to a
	 * material beside the radiance as `lightMapDirection`. It is undefined for a light map without
	 * a direction.
	 */
	readonly directionTexture: Texture | undefined;
	/**
	 * The metadata file's JSON as it holds it, frozen, with every member that the engine does not
	 * read, such as a bake tool's record of the scene it baked.
	 */
	readonly metadata: LightMapMetadata;
	/** What the load measured, with the load's `report` option, or undefined without it. */
	readonly report: LightMapReport | undefined;
	/** The warnings that the load raised, which the console shows too. */
	readonly warnings: readonly EngineWarning[];
	/** @internal How the radiance file encodes its texels, which the pixel probe reads. */
	readonly encoding?: 'rgb8' | 'rgba16float';
	/**
	 * @internal The radiance payload as the load's padding left it, which the pixel probe samples.
	 * A development build keeps it: a texel takes three bytes in an `rgb8` map and eight in an
	 * `rgba16float` one.
	 */
	readonly radiance?: Uint8Array;
}

/** The characters of base64, with the one or two padding characters at its end. */
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * Reads a baked light file's text, or throws an `Error` whose message names the fault. `wanted`
 * names the kind that the call reads, so a file of the other kind reports it before its version.
 *
 * @internal
 */
export function readBakedLight(text: string, wanted?: 'probe-grid' | 'light-map'): BakedLight {
	const file = bakedLightObject(text);
	if (bakedLightKind(file, wanted) === 'light-map')
		return readLightMapObject(file) as BakedLightMapFile;
	requireVersion(file, 'a probe grid', PROBE_GRID_VERSION);
	requireFeatures(file, PROBE_GRID_FEATURES);
	return readProbeGrid(file);
}

/**
 * Makes a baked light file's text from a probe grid, in the format that this engine reads.
 *
 * @internal
 */
export function writeBakedProbeGrid(grid: LightProbeGridData): string {
	const counts = grid.counts;
	const probes = counts[0] * counts[1] * counts[2];
	if (grid.coefficients.length !== probes * PROBE_FLOATS)
		throw new Error(
			`a grid whose coefficients hold ${grid.coefficients.length} numbers, and ${probes} probes of ${PROBE_FLOATS} need ${probes * PROBE_FLOATS}`,
		);
	const fixed = grid.fixedCoefficients;
	if (fixed && !grid.liveBounce)
		throw new Error('a plain grid has no fixed coefficients; fixed bounce needs live-bounce');
	const sky = probes * skyFloats(grid.liveBounce);
	if (grid.validity.length !== probes || grid.skyVisibility.length !== sky)
		throw new Error(
			`a grid whose masks hold ${grid.validity.length} and ${grid.skyVisibility.length} numbers, and ${probes} probes need ${probes} and ${sky}`,
		);
	if (fixed && fixed.length !== probes * PROBE_FLOATS)
		throw new Error(
			`a grid whose fixed coefficients hold ${fixed.length} numbers, and ${probes} probes of ${PROBE_FLOATS} need ${probes * PROBE_FLOATS}`,
		);
	// The text is written out, so the three-number members stay on one line and a reader sees the
	// file's shape at a glance. The members hold only numbers and base64, which need no escaping.
	const encode = grid.liveBounce ? halfText : floatText;
	const features: string[] = [];
	if (grid.liveBounce) features.push(LIVE_BOUNCE_FEATURE);
	if (fixed) features.push(FIXED_BOUNCE_FEATURE);
	if (grid.laterBounces) features.push(LATER_BOUNCES_FEATURE);
	if (grid.liveBounce) features.push(HALF_FLOAT_FEATURE);
	const three = (values: ArrayLike<number>) =>
		`[${values[0] as number}, ${values[1] as number}, ${values[2] as number}]`;
	return `{
\t"format": "${BAKED_LIGHT_FORMAT}",
\t"version": ${PROBE_GRID_VERSION},
\t"kind": "probe-grid",${features.length > 0 ? `\n\t"requires": ${JSON.stringify(features)},` : ''}${grid.closed ? '\n\t"closed": true,' : ''}
\t"origin": ${three(grid.origin)},
\t"spacing": ${three(grid.spacing)},
\t"counts": ${three(counts)},
\t"coefficients": "${encode(grid.coefficients)}",
\t"validity": "${encode(grid.validity)}",
\t"skyVisibility": "${encode(grid.skyVisibility)}"${fixed ? `,\n\t"fixedCoefficients": "${encode(fixed)}"` : ''}
}
`;
}

/** A float array's little-endian bytes as base64. */
function floatText(values: Float32Array): string {
	const bytes = new Uint8Array(values.length * 4);
	const view = new DataView(bytes.buffer);
	for (let at = 0; at < values.length; at++) view.setFloat32(at * 4, values[at] as number, true);
	return encodeBase64(bytes);
}

/** A float array's values as little-endian 16-bit floats, as base64. */
function halfText(values: Float32Array): string {
	const bytes = new Uint8Array(values.length * 2);
	const view = new DataView(bytes.buffer);
	for (let at = 0; at < values.length; at++)
		view.setUint16(at * 2, toHalfFloat(values[at] as number), true);
	return encodeBase64(bytes);
}

/**
 * Reads the base64 floats of a probe-grid file's member: 16-bit ones where the file says so, else
 * 32-bit ones. `wanted` is how many it needs, and `verb` and `need` word the fault.
 */
function floats(
	value: unknown,
	name: string,
	half: boolean,
	wanted: number,
	[verb, need]: readonly [string, string],
): Float32Array {
	const width = half ? 2 : 4;
	const encoded = base64Text(value, name);
	const size = base64Bytes(encoded);
	takeBytes(size, name);
	if (size % width !== 0)
		throw new Error(
			`its ${name} ${verb} ${size} bytes, not a whole number of ${width}-byte floats`,
		);
	if (size / width !== wanted)
		throw new Error(`its ${name} ${verb} ${size / width} floats, and ${need} need ${wanted}`);
	const view = new DataView(decodeBase64(encoded, name).buffer);
	const out = new Float32Array(wanted);
	for (let at = 0; at < wanted; at++) {
		const number = half ? halfToFloat(view.getUint16(at * 2, true)) : view.getFloat32(at * 4, true);
		if (!Number.isFinite(number))
			throw new Error(`its ${name} ${verb} a number that is not finite at index ${at}`);
		out[at] = number;
	}
	return out;
}

/** Reads a probe-grid file's members, or throws an `Error` that names the first fault. */
function readProbeGrid(file: Record<string, unknown>): BakedProbeGrid {
	const origin = triple(file.origin, 'origin', 'finite numbers');
	const spacing = triple(file.spacing, 'spacing', 'numbers above 0');
	for (let k = 0; k < 3; k++)
		if ((spacing[k] as number) <= 0)
			throw new Error(
				`its spacing along ${'xyz'[k]} is ${spacing[k] as number}, and it takes a number above 0`,
			);
	const counts = probeCounts(file.counts);
	const probes = counts[0] * counts[1] * counts[2];
	const requires = Array.isArray(file.requires) ? file.requires : [];
	const live = requires.includes(LIVE_BOUNCE_FEATURE);
	const fixedBounce = requires.includes(FIXED_BOUNCE_FEATURE);
	const half = requires.includes(HALF_FLOAT_FEATURE);
	if (fixedBounce && !live)
		throw new Error('it requires the "fixed-bounce" feature without "live-bounce"');
	const coefficients = floats(file.coefficients, 'coefficients', half, probes * PROBE_FLOATS, [
		'hold',
		`${counts[0]} x ${counts[1]} x ${counts[2]} probes of ${PROBE_FLOATS}`,
	]);
	// Each mask is optional, so a file that a bake wrote before the masks existed still reads.
	// Such a file counted the sky in its coefficients, so it reads with no sky term beside them,
	// and every probe is valid.
	const validity = mask(file.validity, 'validity', half, probes, 1, 1);
	const skyVisibility = mask(file.skyVisibility, 'skyVisibility', half, probes, skyFloats(live), 0);
	let fixedCoefficients: Float32Array | undefined;
	if (fixedBounce) {
		if (file.fixedCoefficients === undefined)
			throw new Error('it requires the "fixed-bounce" feature and has no fixedCoefficients');
		fixedCoefficients = floats(
			file.fixedCoefficients,
			'fixedCoefficients',
			half,
			probes * PROBE_FLOATS,
			['hold', `${counts[0]} x ${counts[1]} x ${counts[2]} probes of ${PROBE_FLOATS}`],
		);
	} else if (file.fixedCoefficients !== undefined) {
		throw new Error('its fixedCoefficients needs the "fixed-bounce" feature in requires');
	}
	const grid = new LightProbeGridData(
		origin,
		spacing,
		counts,
		coefficients,
		validity,
		skyVisibility,
		live,
		fixedCoefficients,
	);
	grid.closed = file.closed === true;
	grid.laterBounces = requires.includes(LATER_BOUNCES_FEATURE);
	return { kind: 'probe-grid', grid };
}

/**
 * Reads a probe-grid file's mask member: `each` floats per probe, the first from 0 to 1 and any
 * other from -1 to 1, or `missing` for each when the file leaves the member out.
 */
function mask(
	value: unknown,
	name: string,
	half: boolean,
	probes: number,
	each: number,
	missing: number,
): Float32Array {
	const wanted = probes * each;
	if (value === undefined) return new Float32Array(wanted).fill(missing);
	const out = floats(value, name, half, wanted, ['holds', `${probes} probes`]);
	out.forEach((number, at) => {
		const least = at % each === 0 ? 0 : -1;
		if (number < least || number > 1)
			throw new Error(
				`its ${name} holds ${number} at index ${at}, and it takes a number from ${least} to 1`,
			);
	});
	return out;
}

/**
 * What a light map's load checks in its payloads: whether it gives a report, whether the build is
 * a development build, what a direction fault does, and the load's padding ring.
 *
 * @internal
 */
export interface LightMapChecks {
	/** True to give the report; the payload warnings are raised in every build then. */
	readonly report: boolean;
	/** True in a development build, which raises the payload warnings. */
	readonly dev: boolean;
	/** `'error'` refuses a direction fault in every build, and `'off'` skips the direction checks. */
	readonly directionCheck: CheckMode;
	/** The load's padding ring in texels. */
	readonly padding: number;
}

/**
 * Whether a light map's load measures its payloads: for a report, in a development build, or for a
 * direction check that refuses a fault in a map with a direction. Only such a load loads the
 * checks.
 *
 * @internal
 */
export function measuresPayloads(file: BakedLightMapFile, checks: LightMapChecks): boolean {
	return (
		checks.report ||
		checks.dev ||
		(checks.directionCheck === 'error' && file.directionFile !== undefined)
	);
}

/**
 * The memory that a light map's load takes, from its metadata and padding, and whether it
 * measures its payloads.
 *
 * @internal
 */
export function lightMapFileMemory(
	file: BakedLightMapFile,
	padding: number,
	measures: boolean,
): LightMapMemory {
	return lightMapMemory(lightMapShape(file, padding, measures));
}

/**
 * @internal What a light map's load projects its own memory against: the bytes that the engine
 * memory can still give a large request under its maximum, or -1 for a memory without one, and the
 * texture memory budget, or 0 for none.
 */
export interface LightMapRoom {
	readonly engineRoomBytes: number;
	readonly textureBudgetBytes: number;
}

/**
 * @internal What the engine holds besides a light map's load: the engine memory that the other
 * light-map loads in progress hold until their uploads end, and the GPU bytes of the textures that
 * the engine holds, at the fewest levels that the texture memory budget can leave them, with those
 * of the light-map loads in progress.
 */
export interface OtherMemory {
	readonly engineBytes: number;
	readonly gpuBytes: number;
}

/**
 * The warnings that a light map's metadata raises in every build, before its payloads download:
 * W1444 for a proof-only map, and W1445 when the map would not fit. `memory` is what the load
 * takes, and `others` what the engine holds besides. The engine memory fails the load when this
 * load's levels and those of the loads in progress pass the room it has left. The texture budget
 * drops no level of a light map, so the textures pass it when this map's levels, those of the
 * loads in progress and the textures that the engine holds, at the fewest levels that the budget
 * can leave them, pass it together.
 *
 * @internal
 */
export function metadataWarnings(
	file: BakedLightMapFile,
	address: string,
	memory: LightMapMemory,
	room: LightMapRoom,
	others: OtherMemory,
): EngineWarning[] {
	const warnings: EngineWarning[] = [];
	if (file.metadata.proofOnly === true)
		warnings.push({
			code: 'W1444',
			message: `proof-only light map; do not judge the venue: ${address}. Its metadata sets proofOnly to true, which a bake leaves out of its final maps.`,
		});
	const passes: string[] = [];
	const engineTotal = memory.engineBytes + others.engineBytes;
	if (room.engineRoomBytes >= 0 && engineTotal > room.engineRoomBytes) {
		const loading =
			others.engineBytes > 0
				? `, and other light-map loads hold ${amount(others.engineBytes)} more until their uploads end, ${amount(engineTotal)} in all`
				: '';
		passes.push(
			`its two levels need ${amount(memory.engineBytes)} of engine memory${loading}, past the ${amount(room.engineRoomBytes)} that the memory has left under its maximum, so the load can fail for lack of memory`,
		);
	}
	const gpuTotal = memory.gpuBytes + others.gpuBytes;
	if (room.textureBudgetBytes > 0 && gpuTotal > room.textureBudgetBytes) {
		const held =
			others.gpuBytes > 0
				? `, and the textures that the engine holds, at the fewest levels that the budget can leave them, and the light maps that it is loading take ${amount(others.gpuBytes)} more, ${amount(gpuTotal)} in all`
				: '';
		passes.push(
			`its levels take ${amount(memory.gpuBytes)} of GPU memory${held}, past the texture memory budget of ${amount(room.textureBudgetBytes)}, which drops no level of a light map`,
		);
	}
	if (passes.length > 0)
		warnings.push(
			mapWarning(
				'W1445',
				address,
				`${passes.join('; ')}. The load also makes up to ${amount(memory.hostBytes)} of arrays on the page's JavaScript heap: the downloaded files, the padding's copies and working arrays, the levels' buffer, and the checks' masks for a load that measures its payloads. Use a smaller map or the rgb8 encoding, destroy the light maps and data textures that the scene no longer draws, or raise the limit after a measurement on the device`,
			),
		);
	return warnings;
}

/**
 * A warning about the light map at `address`, as the load raises it.
 *
 * @internal
 */
export function mapWarning(code: WarningCode, address: string, detail: string): EngineWarning {
	return { code, message: `light map ${address}: ${detail}.` };
}

/** Bytes in MiB or KiB to one decimal, or in bytes below a KiB. */
function amount(bytes: number): string {
	if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
	if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	return `${bytes} bytes`;
}

/** Reads a member of three numbers, or throws an `Error` that names it and what it takes. */
function triple(value: unknown, name: string, takes: string): Float32Array {
	if (
		!Array.isArray(value) ||
		value.length !== 3 ||
		!value.every((number) => typeof number === 'number' && Number.isFinite(number))
	)
		throw new Error(`its ${name} is not three ${takes}`);
	const out = new Float32Array(3);
	for (let k = 0; k < 3; k++) out[k] = value[k] as number;
	return out;
}

/** Reads a member of three whole probe counts within the grid's limits. */
function probeCounts(value: unknown): ProbeCounts {
	if (
		!Array.isArray(value) ||
		value.length !== 3 ||
		!value.every((number) => typeof number === 'number' && Number.isInteger(number))
	)
		throw new Error('its counts are not three whole numbers');
	for (let k = 0; k < 3; k++) {
		const count = value[k] as number;
		if (count < FEWEST_PROBES)
			throw new Error(
				`its counts give ${count} ${count === 1 ? 'probe' : 'probes'} along ${'xyz'[k]}, and a grid takes ${FEWEST_PROBES} or more`,
			);
		if (count > (MOST_PROBES[k] as number))
			throw new Error(
				`its counts give ${count} probes along ${'xyz'[k]}, more than the ${MOST_PROBES[k]} that a grid holds`,
			);
	}
	return [value[0] as number, value[1] as number, value[2] as number];
}

/** A base64 member's text, or a refusal that names the member. */
function base64Text(value: unknown, name: string): string {
	if (typeof value !== 'string')
		throw new Error(`its ${name} is ${value === undefined ? 'missing' : 'not base64'}`);
	if (value.length % 4 !== 0 || !BASE64.test(value)) throw new Error(`its ${name} is not base64`);
	return value;
}

/** The bytes that a valid base64 text holds, from its length and its padding. */
function base64Bytes(text: string): number {
	const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
	return (text.length / 4) * 3 - padding;
}

/** Decodes a checked base64 member into bytes. */
function decodeBase64(text: string, name: string): Uint8Array {
	let binary: string;
	try {
		binary = atob(text);
	} catch {
		throw new Error(`its ${name} is not base64`);
	}
	const bytes = new Uint8Array(binary.length);
	for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at);
	return bytes;
}

/** Throws when `bytes` of one decoded member is more than a file may hold. */
function takeBytes(bytes: number, name: string): void {
	if (bytes <= FILE_LIMITS.itemBytes) return;
	const mib = FILE_LIMITS.itemBytes / (1024 * 1024);
	throw new Error(
		`its ${name} decodes to ${Math.round(bytes / (1024 * 1024)).toLocaleString('en-US')} MiB, more than the ${mib.toLocaleString('en-US')} MiB that one file may hold`,
	);
}

/** A member's bytes as base64. */
function encodeBase64(bytes: Uint8Array): string {
	let text = '';
	// A chunk keeps the spread below the limit on the arguments of one call.
	const chunk = 0x8000;
	for (let at = 0; at < bytes.length; at += chunk)
		text += String.fromCharCode(...bytes.subarray(at, at + chunk));
	return btoa(text);
}

/**
 * The textures of a light map that `readLightMapPayloads` read: one texture of two levels for a
 * map with a direction, or the radiance alone. A 1 x 1 map has no second mip level on either GPU
 * path, so its direction takes a texture of its own, which the material reads through the light
 * map's array. `directionWidth` and `directionHeight` give the direction level's size.
 *
 * @internal
 */
export function lightMapTextures(
	textures: Textures,
	map: BakedLightMapData,
	directionWidth: number,
	directionHeight: number,
	uvSet: 0 | 1,
	call: string,
): { texture: Texture; directionTexture: Texture | undefined } {
	if (map.direction && (map.width > 1 || map.height > 1)) {
		const texture = lightMapWithDirection(
			textures,
			map,
			directionWidth,
			directionHeight,
			uvSet,
			call,
		);
		return { texture, directionTexture: texture };
	}
	const texture = radianceTexture(textures, map, uvSet);
	const directionTexture = map.direction
		? separateDirectionTexture(textures, map, directionWidth, directionHeight, uvSet)
		: undefined;
	return { texture, directionTexture };
}

/**
 * The radiance texture of a light map without a direction. An rgb8 file keeps its sRGB bytes, so
 * it needs no per-texel work beyond the source's expansion, and an rgba16float file stores its
 * scaled half floats.
 */
function radianceTexture(textures: Textures, map: BakedLightMapData, uvSet: 0 | 1): Texture {
	const { width, height, encoding, radiance } = map;
	if (encoding === 'rgb8')
		return textures.fromData({
			width,
			height,
			colorSpace: 'srgb',
			sourceFormat: 'rgb8',
			data: radiance,
			uvSet,
		});
	const bytes = radianceLevelBytes(map);
	return textures.fromData({
		width,
		height,
		format: 'rgba16float',
		colorSpace: 'linear',
		data: new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2),
		uvSet,
	});
}

/**
 * The radiance's texels in the light map's storage, level 0 at the radiance's size: four half
 * floats per texel, scaled by the file's scale. A file at a scale of 1 already holds them, so the
 * level comes back as a view of the file.
 */
function radianceLevelBytes(map: BakedLightMapData): Uint8Array {
	const { radiance } = map;
	if (map.scale === 1)
		return new Uint8Array(radiance.buffer, radiance.byteOffset, radiance.byteLength);
	return writeRadianceLevel(map, new Uint8Array(map.width * map.height * 8));
}

/**
 * Writes the radiance's level 0 into `out`: four sRGB bytes per texel for an rgb8 map, or four
 * half floats per texel for an rgba16float map, scaled by the file's scale.
 */
function writeRadianceLevel(map: BakedLightMapData, out: Uint8Array): Uint8Array {
	const { width, height, encoding, scale, radiance } = map;
	const texels = width * height;
	if (encoding === 'rgb8') {
		for (let from = 0, at = 0; at < texels * 4; at += 4, from += 3) {
			out[at] = radiance[from] as number;
			out[at + 1] = radiance[from + 1] as number;
			out[at + 2] = radiance[from + 2] as number;
			out[at + 3] = 255;
		}
		return out;
	}
	if (scale === 1) {
		out.set(radiance);
		return out;
	}
	const halves = new Uint16Array(out.buffer, out.byteOffset, texels * 4);
	const source = new Uint16Array(radiance.buffer, radiance.byteOffset, texels * 4);
	for (let at = 0; at < texels * 4; at += 4) {
		halves[at] = toHalfFloat(halfToFloat(source[at] as number) * scale);
		halves[at + 1] = toHalfFloat(halfToFloat(source[at + 1] as number) * scale);
		halves[at + 2] = toHalfFloat(halfToFloat(source[at + 2] as number) * scale);
		halves[at + 3] = source[at + 3] as number;
	}
	return out;
}

/**
 * The texels of a light map's own texture, for its upload and for a load of them again: the
 * radiance, and after it the direction where the two share one texture.
 *
 * @internal
 */
export function lightMapTexels(
	map: BakedLightMapData,
	directionWidth: number,
	directionHeight: number,
): Uint8Array {
	const texelBytes = map.encoding === 'rgb8' ? 4 : 8;
	const radianceBytes = map.width * map.height * texelBytes;
	const shared = map.direction && (map.width > 1 || map.height > 1);
	const directionBytes = shared ? directionWidth * directionHeight * texelBytes : 0;
	const texels = new Uint8Array(radianceBytes + directionBytes);
	writeRadianceLevel(map, texels.subarray(0, radianceBytes));
	if (shared)
		writeDirectionLevel(map, directionWidth, directionHeight, texels.subarray(radianceBytes));
	return texels;
}

/**
 * The texels of the direction's own texture, which only a map of one texel has.
 *
 * @internal
 */
export function lightMapDirectionTexels(
	map: BakedLightMapData,
	width: number,
	height: number,
): Uint8Array {
	return writeDirectionLevel(
		map,
		width,
		height,
		new Uint8Array(width * height * (map.encoding === 'rgb8' ? 4 : 8)),
	);
}

/**
 * The two-level texture of a split light map: the radiance at level 0, and the direction at level
 * 1 at half the radiance's sides. Both levels take the map's format and color space, so a shader
 * reads the direction through the light map's own binding at level 1. The two levels are written
 * straight into the one buffer that the upload takes. The texture is a data texture, so the memory
 * budget keeps its levels.
 */
function lightMapWithDirection(
	textures: Textures,
	map: BakedLightMapData,
	directionWidth: number,
	directionHeight: number,
	uvSet: 0 | 1,
	call: string,
): Texture {
	const srgb = map.encoding === 'rgb8';
	const texels = lightMapTexels(map, directionWidth, directionHeight);
	return textures.fromDataLevels(
		{
			width: map.width,
			height: map.height,
			depth: 1,
			levels: 2,
			format: srgb ? 'rgba8unorm' : 'rgba16float',
			colorSpace: srgb ? 'srgb' : 'linear',
			texels,
		},
		{ uvSet },
		call,
	);
}

/**
 * Writes the direction's texels at the direction level's size into `out`, in the light map's
 * format and color space. An sRGB texture holds the byte whose decoded value comes closest to each
 * axis's value, and a linear texture keeps each axis at half precision.
 */
function writeDirectionLevel(
	map: BakedLightMapData,
	width: number,
	height: number,
	out: Uint8Array,
): Uint8Array {
	const { direction, encoding } = map;
	if (!direction) throw new Error('the light map has no direction');
	const texels = width * height;
	if (encoding === 'rgb8') {
		const closest = directionSrgbTable();
		for (let from = 0, at = 0; at < texels * 4; at += 4, from += 3) {
			for (let c = 0; c < 3; c++) {
				// A file may hold the one signed byte past -1, which the table's first entry takes.
				const entry = Math.max(0, Math.min(254, (direction[from + c] as number) + 127));
				out[at + c] = closest[entry] as number;
			}
			out[at + 3] = 255;
		}
		return out;
	}
	const halves = new Uint16Array(out.buffer, out.byteOffset, texels * 4);
	for (let from = 0, at = 0; at < texels * 4; at += 4, from += 3) {
		for (let c = 0; c < 3; c++)
			halves[at + c] = toHalfFloat((direction[from + c] as number) / 127 / 2 + 0.5);
		halves[at + 3] = toHalfFloat(1);
	}
	return out;
}

/**
 * The direction texture of a 1 x 1 light map, whose second mip level the GPU cannot hold. It sits
 * in the light map's own texture array, so the material reads it through the light map's binding
 * as it reads a distinct direction texture.
 */
function separateDirectionTexture(
	textures: Textures,
	map: BakedLightMapData,
	width: number,
	height: number,
	uvSet: 0 | 1,
): Texture {
	const srgb = map.encoding === 'rgb8';
	const texels = lightMapDirectionTexels(map, width, height);
	return textures.fromData({
		width,
		height,
		format: srgb ? 'rgba8unorm' : 'rgba16float',
		colorSpace: srgb ? 'srgb' : 'linear',
		data: srgb ? texels : new Uint16Array(texels.buffer, texels.byteOffset, texels.length / 2),
		uvSet,
	});
}
