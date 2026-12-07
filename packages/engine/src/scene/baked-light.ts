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
// stops before its JSON is complete.
//
// This module loads on first use, so a page that reads no baked light file downloads none of it.

import {
	DIRECTION_TOLERANCE,
	DIRECTION_UNIT,
	type DirectionStats,
	directionSrgbBytes,
	directionStats,
	type LightMapShape,
	lightMapMemory,
	lightMapReport,
	markZeroRadiance,
	radianceStats,
} from '../../baked-light/stats.js';
import type { EngineWarning, WarningCode } from '../errors/warnings';
import { FILE_LIMITS } from './file-limits';
import { halfToFloat, toHalfFloat } from './half-float';
import {
	FEWEST_PROBES,
	LightProbeGridData,
	MOST_PROBES,
	PROBE_FLOATS,
	type ProbeCounts,
} from './light-probes';
import type { Texture, Textures } from './textures';

export { directionLevelSize } from '../../baked-light/stats.js';

/** The marker that every baked light file carries. */
export const BAKED_LIGHT_FORMAT = 'null3d.baked-light';

/** The version of a probe-grid file, whose payloads are base64 in the JSON. */
export const PROBE_GRID_VERSION = 1;

/** The version of a light-map file, whose payloads are binary files beside the metadata. */
export const LIGHT_MAP_VERSION = 2;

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
export interface BakedLightMapFile {
	readonly kind: 'light-map';
	/** The file's JSON as it holds it, with the members that the engine does not read, frozen. */
	readonly metadata: LightMapMetadata;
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

/** A baked light file that this engine reads. */
export type BakedLight = BakedProbeGrid | BakedLightMapFile;

/** A light map's payloads, with its direction at the size of the light map's second mip level. */
export interface BakedLightMapData {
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
	 * where a side is 1. Each lit direction is repeated into the unlit space by the load's padding
	 * ring for the direction. It is undefined for a light map without a direction.
	 */
	readonly direction: Int8Array | undefined;
	/** The texels across and down of `direction`, or 0 without one. */
	readonly directionWidth: number;
	readonly directionHeight: number;
}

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
 * The zero texels of a light map's radiance.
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
	 * The zero texels that lie under lit radiance. For the loaded direction, the file's own
	 * radiance decides which texels are lit, so the padding's ring does not count.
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
	 * The bytes of the copies of the payloads and levels that the load makes on the page's
	 * JavaScript heap: the downloaded payloads, a padded copy of each while padding is on, the
	 * direction resampled to its level when the file holds another size, and the buffer of both
	 * levels. The padding's and the measure's working arrays come on top.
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
}

/** The bytes of each texel of a light map's radiance, by encoding. */
const RADIANCE_BYTES: Record<LightMapEncoding, number> = { rgb8: 3, rgba16float: 8 };

/** The bytes of each texel of a light map's direction: three signed bytes. */
const DIRECTION_BYTES = 3;

/**
 * The ring of texels that a light map's padding extends each lit island by, at the radiance's
 * stored resolution, when the load gives no other setting.
 *
 * @internal
 */
export const DEFAULT_LIGHT_MAP_PADDING = 8;

/** The characters of base64, with the one or two padding characters at its end. */
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * Reads a baked light file's text, or throws an `Error` whose message names the fault. `wanted`
 * names the kind that the call reads, so a file of the other kind reports it before its version.
 *
 * @internal
 */
export function readBakedLight(text: string, wanted?: 'probe-grid' | 'light-map'): BakedLight {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch (error) {
		throw new Error(jsonReason(error, text));
	}
	if (typeof value !== 'object' || value === null || Array.isArray(value))
		throw new Error('it does not hold a JSON object');
	const file = value as Record<string, unknown>;
	if (file.format !== BAKED_LIGHT_FORMAT)
		throw new Error(
			file.format === undefined
				? 'it has no format member'
				: `it is not a null3D baked light file: its format is ${quote(file.format)}, not "${BAKED_LIGHT_FORMAT}"`,
		);
	if (file.kind === 'probe-grid') {
		if (wanted !== undefined && wanted !== 'probe-grid')
			throw new Error(`its kind is "probe-grid", and this call reads a "light-map" file`);
		requireVersion(file, PROBE_GRID_VERSION, 'a probe grid');
		return readProbeGrid(file);
	}
	if (file.kind === 'light-map') {
		if (wanted !== undefined && wanted !== 'light-map')
			throw new Error(`its kind is "light-map", and this call reads a "probe-grid" file`);
		requireVersion(file, LIGHT_MAP_VERSION, 'a light map');
		return readLightMapFile(file);
	}
	throw new Error(`its kind is ${quote(file.kind)}; it takes "probe-grid" or "light-map"`);
}

/** Throws when a file's version is not `version`, which `kind` names. */
function requireVersion(file: Record<string, unknown>, version: number, kind: string): void {
	if (file.version === version) return;
	if (file.version === undefined) throw new Error('it has no version');
	throw new Error(`its version is ${quote(file.version)}, and ${kind} takes version ${version}.`);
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
	if (grid.validity.length !== probes || grid.skyVisibility.length !== probes)
		throw new Error(
			`a grid whose masks hold ${grid.validity.length} and ${grid.skyVisibility.length} numbers, and ${probes} probes need ${probes} each`,
		);
	// The text is written out, so the three-number members stay on one line and a reader sees the
	// file's shape at a glance. The members hold only numbers and base64, which need no escaping.
	const three = (values: ArrayLike<number>) =>
		`[${values[0] as number}, ${values[1] as number}, ${values[2] as number}]`;
	return `{
\t"format": "${BAKED_LIGHT_FORMAT}",
\t"version": ${PROBE_GRID_VERSION},
\t"kind": "probe-grid",
\t"origin": ${three(grid.origin)},
\t"spacing": ${three(grid.spacing)},
\t"counts": ${three(counts)},
\t"coefficients": "${floatText(grid.coefficients)}",
\t"validity": "${floatText(grid.validity)}",
\t"skyVisibility": "${floatText(grid.skyVisibility)}"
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
	const encoded = base64Text(file.coefficients, 'coefficients');
	const size = base64Bytes(encoded);
	takeBytes(size, 'coefficients');
	if (size % 4 !== 0)
		throw new Error(`its coefficients hold ${size} bytes, not a whole number of 4-byte floats`);
	const values = size / 4;
	if (values !== probes * PROBE_FLOATS)
		throw new Error(
			`its coefficients hold ${values} floats, and ${counts[0]} x ${counts[1]} x ${counts[2]} probes of ${PROBE_FLOATS} need ${probes * PROBE_FLOATS}`,
		);
	const bytes = decodeBase64(encoded, 'coefficients');
	const coefficients = new Float32Array(values);
	const view = new DataView(bytes.buffer);
	for (let at = 0; at < values; at++) {
		const value = view.getFloat32(at * 4, true);
		if (!Number.isFinite(value))
			throw new Error(`its coefficients hold a number that is not finite at index ${at}`);
		coefficients[at] = value;
	}
	// Each mask is optional, so a file that a bake wrote before the masks existed still reads.
	// Such a file counted the sky in its coefficients, so it reads with no sky term beside them,
	// and every probe is valid.
	const validity = mask(file.validity, 'validity', probes, 1);
	const skyVisibility = mask(file.skyVisibility, 'skyVisibility', probes, 0);
	return {
		kind: 'probe-grid',
		grid: new LightProbeGridData(origin, spacing, counts, coefficients, validity, skyVisibility),
	};
}

/**
 * Reads a probe-grid file's mask member: one float from 0 to 1 per probe, or `missing` for each
 * probe when the file leaves the member out.
 */
function mask(value: unknown, name: string, probes: number, missing: number): Float32Array {
	const out = new Float32Array(probes).fill(missing);
	if (value === undefined) return out;
	const encoded = base64Text(value, name);
	const size = base64Bytes(encoded);
	takeBytes(size, name);
	if (size % 4 !== 0)
		throw new Error(`its ${name} holds ${size} bytes, not a whole number of 4-byte floats`);
	const values = size / 4;
	if (values !== probes)
		throw new Error(`its ${name} holds ${values} floats, and ${probes} probes need ${probes}`);
	const bytes = decodeBase64(encoded, name);
	const view = new DataView(bytes.buffer);
	for (let at = 0; at < values; at++) {
		const number = view.getFloat32(at * 4, true);
		if (!Number.isFinite(number))
			throw new Error(`its ${name} holds a number that is not finite at index ${at}`);
		if (number < 0 || number > 1)
			throw new Error(
				`its ${name} holds ${number} at index ${at}, and it takes a number from 0 to 1`,
			);
		out[at] = number;
	}
	return out;
}

/** Reads a light-map file's metadata, or throws an `Error` that names the first fault. */
function readLightMapFile(file: Record<string, unknown>): BakedLightMapFile {
	const width = side(file.width, 'width');
	const height = side(file.height, 'height');
	const encoding = file.encoding;
	if (encoding !== 'rgb8' && encoding !== 'rgba16float')
		throw new Error(`its encoding is ${quote(encoding)}; it takes "rgb8" or "rgba16float"`);
	const scale = file.scale === undefined ? 1 : file.scale;
	if (typeof scale !== 'number' || !Number.isFinite(scale) || scale < 0)
		throw new Error(`its scale is ${quote(scale)}, and it takes a finite number of 0 or more`);
	const directionWidth = optionalSide(file.directionWidth, width, 'directionWidth');
	const directionHeight = optionalSide(file.directionHeight, height, 'directionHeight');
	const radianceFile = fileName(file.radianceFile, 'radianceFile');
	const directionFile =
		file.directionFile === undefined ? undefined : fileName(file.directionFile, 'directionFile');
	return {
		kind: 'light-map',
		metadata: freezeAll(file) as unknown as LightMapMetadata,
		width,
		height,
		encoding,
		scale,
		directionWidth,
		directionHeight,
		radianceFile,
		directionFile,
	};
}

/**
 * Reads a split light map's payloads. `radiance` and `direction` are the bytes of the files that
 * its metadata names. The direction comes back at `directionSize`, the light map's direction level,
 * sampled bilinearly where the file gives it another size. It keeps the file's own texels where the
 * size matches. It defaults to the radiance's size. Throws an `Error` that names the first fault.
 *
 * `padding` is the ring of texels, at the radiance's stored resolution, that extends each lit
 * island's edge into the unlit space around it. The direction takes a ring of half as many texels
 * at the direction level, scaled to a payload of another size. Padding changes the downloaded
 * bytes in memory alone: the payloads and their format stay as they are. A ring of 0 leaves both
 * payloads as the files hold them.
 *
 * @internal
 */
export function readLightMapPayloads(
	file: BakedLightMapFile,
	radiance: ArrayBuffer,
	direction?: ArrayBuffer,
	directionSize?: readonly [number, number],
	padding = DEFAULT_LIGHT_MAP_PADDING,
): BakedLightMapData {
	const { width, height, encoding, scale } = file;
	const texels = width * height;
	const expected = texels * (RADIANCE_BYTES[encoding] as number);
	if (radiance.byteLength !== expected)
		throw new Error(
			`its ${quote(file.radianceFile)} holds ${radiance.byteLength} bytes, and ${width} x ${height} texels of ${RADIANCE_BYTES[encoding]} bytes need ${expected}`,
		);
	const bytes = new Uint8Array(radiance);
	let signed: Int8Array | undefined;
	let directionWidth = 0;
	let directionHeight = 0;
	if (file.directionFile !== undefined) {
		if (!direction) throw new Error(`its ${quote(file.directionFile)} was not downloaded`);
		const directionTexels = file.directionWidth * file.directionHeight;
		const wanted = directionTexels * DIRECTION_BYTES;
		if (direction.byteLength !== wanted)
			throw new Error(
				`its ${quote(file.directionFile)} holds ${direction.byteLength} bytes, and ${file.directionWidth} x ${file.directionHeight} texels of ${DIRECTION_BYTES} bytes need ${wanted}`,
			);
		const raw = new Int8Array(direction);
		const [targetWidth, targetHeight] = directionSize ?? [width, height];
		// Pad at the payload's own size, so a resample keeps the ring's lit edge beside each
		// island instead of blending the black gutter into it. The ring is half the radiance's at
		// the direction level, so a payload of another size takes a ring scaled to it. The larger
		// of the two sides' scales covers whichever axis the level stretches further.
		const scale = Math.max(file.directionWidth / targetWidth, file.directionHeight / targetHeight);
		const rings = padding > 0 ? Math.max(1, Math.ceil((padding * scale) / 2)) : 0;
		const padded =
			rings > 0 ? padDirection(raw, file.directionWidth, file.directionHeight, rings) : raw;
		signed =
			file.directionWidth === targetWidth && file.directionHeight === targetHeight
				? padded
				: resampleDirection(
						padded,
						file.directionWidth,
						file.directionHeight,
						targetWidth,
						targetHeight,
					);
		directionWidth = targetWidth;
		directionHeight = targetHeight;
	}
	const paddedRadiance = padding > 0 ? padRadiance(bytes, width, height, encoding, padding) : bytes;
	return {
		width,
		height,
		encoding,
		scale,
		radiance: paddedRadiance,
		direction: signed,
		directionWidth,
		directionHeight,
	};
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
	readonly directionCheck: 'warn' | 'error' | 'off';
	/** The load's padding ring in texels. */
	readonly padding: number;
}

/**
 * The memory that a light map's load takes, from its metadata and padding.
 *
 * @internal
 */
export function lightMapFileMemory(file: BakedLightMapFile, padding: number): LightMapMemory {
	return lightMapMemory(lightMapShape(file, padding));
}

/** The shape of a light map's load, from its metadata and padding. */
function lightMapShape(file: BakedLightMapFile, padding: number): LightMapShape {
	return {
		width: file.width,
		height: file.height,
		encoding: file.encoding,
		scale: file.scale,
		direction: file.directionFile !== undefined,
		directionWidth: file.directionWidth,
		directionHeight: file.directionHeight,
		padding,
	};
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
 * The warnings that a light map's metadata raises in every build, before its payloads download:
 * W1444 for a proof-only map, and W1445 when the map would not fit. `memory` is what the load
 * takes, and `inFlight` the engine memory that other light-map loads hold until their uploads end.
 * The engine memory fails the load when this load's levels and those in flight pass the room it has
 * left. The texture budget cannot hold a map whose own levels pass it, since a light map has no
 * levels that the budget can drop.
 *
 * @internal
 */
export function metadataWarnings(
	file: BakedLightMapFile,
	address: string,
	memory: LightMapMemory,
	room: LightMapRoom,
	inFlight: number,
): EngineWarning[] {
	const warnings: EngineWarning[] = [];
	if (file.metadata.proofOnly === true)
		warnings.push({
			code: 'W1444',
			message: `proof-only light map; do not judge the venue: ${address}. Its metadata sets proofOnly to true, which a bake leaves out of its final maps.`,
		});
	const passes: string[] = [];
	const engineTotal = memory.engineBytes + inFlight;
	if (room.engineRoomBytes >= 0 && engineTotal > room.engineRoomBytes) {
		const others =
			inFlight > 0
				? `, and other light-map loads hold ${amount(inFlight)} more until their uploads end, ${amount(engineTotal)} in all`
				: '';
		passes.push(
			`its two levels need ${amount(memory.engineBytes)} of engine memory${others}, past the ${amount(room.engineRoomBytes)} that the memory has left under its maximum, so the load can fail for lack of memory`,
		);
	}
	if (room.textureBudgetBytes > 0 && memory.gpuBytes > room.textureBudgetBytes)
		passes.push(
			`its levels take ${amount(memory.gpuBytes)} of GPU memory, past the texture memory budget of ${amount(room.textureBudgetBytes)} on their own`,
		);
	if (passes.length > 0)
		warnings.push(
			mapWarning(
				'W1445',
				address,
				`${passes.join('; ')}. Use a smaller map, the rgb8 encoding or a map for each part of the scene, or raise the limit after a measurement on the device`,
			),
		);
	return warnings;
}

/**
 * Measures a light map's payloads, and gives the report that the load asked for and the warnings
 * that the payloads raise. `radiance` and `direction` are the downloaded files, and `map` is what
 * `readLightMapPayloads` made of them. W1440 counts the zero radiance texels that lit texels
 * enclose after the padding: holes that the padding could not fill, while zero texels joined to the
 * page's edge are gutter. W1441 counts the zero-length direction texels at the direction level,
 * after the padding and the resample, which can blend opposing directions to zero, whose radiance
 * in the file is lit; an all-zero direction file raises it too. W1442 counts the texels of the
 * direction file that are not unit vectors, before the resample shortens blended ones. With
 * `directionCheck: 'error'`, a W1441 or W1442 fault throws an `Error` that names it.
 *
 * @internal
 */
export function checkLightMapPayloads(
	file: BakedLightMapFile,
	radiance: ArrayBuffer,
	direction: ArrayBuffer | undefined,
	map: BakedLightMapData,
	address: string,
	checks: LightMapChecks,
): { report: LightMapReport | undefined; warnings: EngineWarning[] } {
	const warnings: EngineWarning[] = [];
	const hasDirection = file.directionFile !== undefined && direction !== undefined;
	const raise = checks.report || checks.dev;
	const directionChecks =
		hasDirection && checks.directionCheck !== 'off' && (raise || checks.directionCheck === 'error');
	if (!raise && !directionChecks) return { report: undefined, warnings };
	const { width, height, encoding, scale } = file;
	const fileRadiance = { bytes: new Uint8Array(radiance), width, height, encoding, scale };
	const fileDirection = hasDirection
		? { bytes: new Int8Array(direction), width: file.directionWidth, height: file.directionHeight }
		: undefined;
	const loadedRadiance = { bytes: map.radiance, width, height, encoding, scale };
	const loadedDirection = map.direction && {
		bytes: map.direction,
		width: map.directionWidth,
		height: map.directionHeight,
	};
	// A load that neither padded nor resampled keeps the files' own bytes, so their figures serve.
	const unchanged =
		map.radiance.buffer === radiance &&
		(map.direction === undefined ||
			(map.direction.buffer === direction &&
				map.directionWidth === file.directionWidth &&
				map.directionHeight === file.directionHeight));
	const report = checks.report
		? lightMapReport(
				lightMapShape(file, checks.padding),
				{ radiance: fileRadiance, direction: fileDirection },
				unchanged ? undefined : { radiance: loadedRadiance, direction: loadedDirection },
			)
		: undefined;
	// Without a report, each check measures only what its warning needs.
	const loaded = report
		? report.loaded.radiance
		: raise
			? radianceStats(loadedRadiance)
			: undefined;
	if (loaded && loaded.enclosed > 0)
		warnings.push(
			mapWarning(
				'W1440',
				address,
				`${count(loaded.enclosed, loaded.texels)} radiance texels are exactly zero in holes that lit texels enclose after the load's padding, so a surface whose light map coordinates land on them draws no baked light. Re-bake the charts that hold them. Zero texels joined to the page's edge are gutter, which raises nothing`,
			),
		);
	if (directionChecks && fileDirection && loadedDirection) {
		const faults = directionFaults(
			report?.file.direction ?? directionStats(fileDirection),
			report?.loaded.direction ?? directionStats(loadedDirection, fileRadiance),
			address,
		);
		const first = faults[0];
		if (checks.directionCheck === 'error' && first)
			throw new Error(`directionCheck 'error' refused it for ${first.code}: ${first.detail}`);
		if (raise) for (const fault of faults) warnings.push(fault.warning);
	}
	return { report, warnings };
}

/** The W1441 and W1442 faults of a light map's direction, each as a warning and as its detail. */
function directionFaults(
	inFile: DirectionStats,
	loaded: DirectionStats,
	address: string,
): { code: WarningCode; detail: string; warning: EngineWarning }[] {
	const faults: { code: WarningCode; detail: string }[] = [];
	if (inFile.zero === inFile.texels)
		faults.push({
			code: 'W1441',
			detail:
				'its direction file holds only zero-length texels, so no surface gets a direction. Re-bake the direction, or leave directionFile out of the metadata for a map without one',
		});
	else if (loaded.zeroUnderLit > 0)
		faults.push({
			code: 'W1441',
			detail: `${count(loaded.zeroUnderLit, loaded.texels)} texels of its ${loaded.width} x ${loaded.height} direction level have zero length after the load's padding and resample, where the file's radiance is lit. Re-bake the direction for every lit texel, and write the direction file at half the radiance's sides so the load does not resample it`,
		});
	if (inFile.offUnit > 0)
		faults.push({
			code: 'W1442',
			detail: `${count(inFile.offUnit, inFile.texels)} texels of its direction file are not unit vectors: their lengths run from ${steps(inFile.lengthMin)} to ${steps(inFile.lengthMax)} steps, and a unit vector is ${DIRECTION_UNIT} within ${DIRECTION_TOLERANCE}. Write each direction as its unit vector times ${DIRECTION_UNIT}`,
		});
	return faults.map((fault) => ({
		...fault,
		warning: mapWarning(fault.code, address, fault.detail),
	}));
}

/** A warning about the light map at `address`, as the load raises it. */
function mapWarning(code: WarningCode, address: string, detail: string): EngineWarning {
	return { code, message: `light map ${address}: ${detail}.` };
}

/** `part` of `whole`, as a message gives it. */
function count(part: number, whole: number): string {
	return `${part.toLocaleString('en-US')} of ${whole.toLocaleString('en-US')}`;
}

/** A length in a direction payload's steps, to one decimal. */
function steps(length: number): string {
	return length.toFixed(1);
}

/** Bytes in MiB or KiB to one decimal, or in bytes below a KiB. */
function amount(bytes: number): string {
	if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
	if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	return `${bytes} bytes`;
}

/**
 * Freezes a parsed JSON value and every object and array in it. The walk keeps its own stack, so
 * a file nested deeper than the call stack still freezes.
 */
function freezeAll<T>(value: T): T {
	const stack: unknown[] = [value];
	while (stack.length > 0) {
		const item = stack.pop();
		if (typeof item !== 'object' || item === null) continue;
		Object.freeze(item);
		if (Array.isArray(item)) for (const element of item) stack.push(element);
		else for (const key of Object.keys(item)) stack.push((item as Record<string, unknown>)[key]);
	}
	return value;
}

/**
 * The radiance bytes with each lit island extended by `rings` rings into the unlit space. A texel
 * is unlit when the shared figures count it as zero, so the padding fills the texels that the
 * figures count. A texel of a ring takes the rounded average of
 * its eight filled neighbors, in the payload's own storage. The pass reads only the bytes and
 * writes only the unlit texels, so the same payload and setting give the same bytes on every
 * machine. A map with no unlit texel, or with no lit one, comes back as it was.
 */
function padRadiance(
	bytes: Uint8Array,
	width: number,
	height: number,
	encoding: LightMapEncoding,
	rings: number,
): Uint8Array {
	const texels = width * height;
	const size = RADIANCE_BYTES[encoding] as number;
	const empty = new Uint8Array(texels);
	const emptyCount = markZeroRadiance({ bytes, width, height, encoding }, empty);
	if (emptyCount === 0 || emptyCount === texels) return bytes;
	const out = new Uint8Array(bytes.length);
	out.set(bytes);
	growRings(empty, width, height, rings, emptyCount, (texel) => {
		averageRadiance(out, texel, width, height, encoding, size, empty);
	});
	return out;
}

/**
 * The direction bytes with each lit direction repeated into the unlit space by `rings` rings. A
 * direction texel is unlit when its three axes are zero, which no unit vector gives. A ring texel
 * repeats the first filled neighbor in row-major order, so the bytes are a copy of a payload's
 * own and the same payload gives the same bytes on every machine.
 */
function padDirection(raw: Int8Array, width: number, height: number, rings: number): Int8Array {
	const texels = width * height;
	const empty = new Uint8Array(texels);
	let emptyCount = 0;
	for (let texel = 0; texel < texels; texel++) {
		const at = texel * DIRECTION_BYTES;
		if (raw[at] === 0 && raw[at + 1] === 0 && raw[at + 2] === 0) {
			empty[texel] = 1;
			emptyCount++;
		}
	}
	if (emptyCount === 0 || emptyCount === texels) return raw;
	const out = new Int8Array(raw.length);
	out.set(raw);
	growRings(empty, width, height, rings, emptyCount, (texel) => {
		const x = texel % width;
		const y = (texel - x) / width;
		const to = texel * DIRECTION_BYTES;
		for (let dy = -1; dy <= 1; dy++)
			for (let dx = -1; dx <= 1; dx++) {
				const nx = x + dx;
				const ny = y + dy;
				if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
				const neighbor = ny * width + nx;
				if (empty[neighbor] === 1) continue;
				const from = neighbor * DIRECTION_BYTES;
				out[to] = out[from] as number;
				out[to + 1] = out[from + 1] as number;
				out[to + 2] = out[from + 2] as number;
				return;
			}
	});
	return out;
}

/**
 * Fills the unlit texels that lie within `rings` rings of a lit one, one ring at a time. `mask` is
 * 1 for each unlit texel, and `unlit` counts them. `fill` writes one ring texel from the texels
 * that are lit now, and the walk clears its mark after its whole ring is written. So the order of
 * the texels inside a ring changes nothing, and every ring sees the ring before it. The walk
 * starts from the smaller side of the mask, so a map with few lit texels pays for them rather than
 * for the unlit ones.
 */
function growRings(
	mask: Uint8Array,
	width: number,
	height: number,
	rings: number,
	unlit: number,
	fill: (texel: number) => void,
): void {
	const texels = width * height;
	const queued = new Uint8Array(texels);
	let ring: number[] = [];
	const touch = (texel: number) => {
		const x = texel % width;
		const y = (texel - x) / width;
		for (let dy = -1; dy <= 1; dy++)
			for (let dx = -1; dx <= 1; dx++) {
				const nx = x + dx;
				const ny = y + dy;
				if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
				const neighbor = ny * width + nx;
				if (mask[neighbor] === 1 && queued[neighbor] === 0) {
					queued[neighbor] = 1;
					ring.push(neighbor);
				}
			}
	};
	if (unlit <= texels - unlit) {
		// The unlit texels are the smaller side: find the ones beside a lit texel.
		for (let texel = 0; texel < texels; texel++) {
			if (mask[texel] === 0) continue;
			const x = texel % width;
			const y = (texel - x) / width;
			for (let dy = -1; dy <= 1; dy++) {
				let edge = false;
				for (let dx = -1; dx <= 1; dx++) {
					const nx = x + dx;
					const ny = y + dy;
					if (nx >= 0 && ny >= 0 && nx < width && ny < height && mask[ny * width + nx] === 0) {
						edge = true;
						break;
					}
				}
				if (edge) {
					queued[texel] = 1;
					ring.push(texel);
					break;
				}
			}
		}
	} else {
		// The lit texels are the smaller side: each one queues the unlit texels beside it.
		for (let texel = 0; texel < texels; texel++) if (mask[texel] === 0) touch(texel);
	}
	for (let r = 0; r < rings && ring.length > 0; r++) {
		const done = ring;
		ring = [];
		for (const texel of done) fill(texel);
		for (const texel of done) mask[texel] = 0;
		for (const texel of done) touch(texel);
	}
}

/** A half float's full 16 bits, sign included, at a byte index of little-endian data. */
function halfWord(bytes: Uint8Array, at: number): number {
	return (bytes[at] as number) | ((bytes[at + 1] as number) << 8);
}

/**
 * Writes the rounded average of a radiance texel's eight filled neighbors into `out`. An `rgb8`
 * map averages its bytes. An `rgba16float` map averages its half floats, alpha included, through
 * the float that each bits value gives.
 */
function averageRadiance(
	out: Uint8Array,
	texel: number,
	width: number,
	height: number,
	encoding: LightMapEncoding,
	size: number,
	empty: Uint8Array,
): void {
	const x = texel % width;
	const y = (texel - x) / width;
	const to = texel * size;
	let count = 0;
	if (encoding === 'rgb8') {
		let r = 0;
		let g = 0;
		let b = 0;
		for (let dy = -1; dy <= 1; dy++)
			for (let dx = -1; dx <= 1; dx++) {
				const nx = x + dx;
				const ny = y + dy;
				if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
				const neighbor = ny * width + nx;
				if (empty[neighbor] === 1) continue;
				const from = neighbor * size;
				r += out[from] as number;
				g += out[from + 1] as number;
				b += out[from + 2] as number;
				count++;
			}
		out[to] = Math.floor((r + (count >> 1)) / count);
		out[to + 1] = Math.floor((g + (count >> 1)) / count);
		out[to + 2] = Math.floor((b + (count >> 1)) / count);
		return;
	}
	const sums = [0, 0, 0, 0];
	for (let dy = -1; dy <= 1; dy++)
		for (let dx = -1; dx <= 1; dx++) {
			const nx = x + dx;
			const ny = y + dy;
			if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
			const neighbor = ny * width + nx;
			if (empty[neighbor] === 1) continue;
			const from = neighbor * size;
			for (let c = 0; c < 4; c++)
				sums[c] = (sums[c] as number) + halfToFloat(halfWord(out, from + c * 2));
			count++;
		}
	for (let c = 0; c < 4; c++) {
		const half = toHalfFloat((sums[c] as number) / count);
		out[to + c * 2] = half & 0xff;
		out[to + c * 2 + 1] = half >> 8;
	}
}

/**
 * Samples signed direction bytes at `width` x `height` texels from a grid of another size, by the
 * bilinear weight of each output texel's center. A direction is a smooth field, so the samples
 * between its texels blend their axes.
 */
function resampleDirection(
	raw: Int8Array,
	fromWidth: number,
	fromHeight: number,
	width: number,
	height: number,
): Int8Array {
	const out = new Int8Array(width * height * DIRECTION_BYTES);
	for (let y = 0; y < height; y++) {
		const at = clamp(((y + 0.5) * fromHeight) / height - 0.5, 0, fromHeight - 1);
		const top = Math.floor(at);
		const bottom = Math.min(top + 1, fromHeight - 1);
		const down = at - top;
		for (let x = 0; x < width; x++) {
			const along = clamp(((x + 0.5) * fromWidth) / width - 0.5, 0, fromWidth - 1);
			const left = Math.floor(along);
			const right = Math.min(left + 1, fromWidth - 1);
			const across = along - left;
			const topLeft = (top * fromWidth + left) * DIRECTION_BYTES;
			const topRight = (top * fromWidth + right) * DIRECTION_BYTES;
			const bottomLeft = (bottom * fromWidth + left) * DIRECTION_BYTES;
			const bottomRight = (bottom * fromWidth + right) * DIRECTION_BYTES;
			const to = (y * width + x) * DIRECTION_BYTES;
			for (let c = 0; c < DIRECTION_BYTES; c++) {
				const upper =
					(raw[topLeft + c] as number) * (1 - across) + (raw[topRight + c] as number) * across;
				const lower =
					(raw[bottomLeft + c] as number) * (1 - across) +
					(raw[bottomRight + c] as number) * across;
				out[to + c] = Math.round(upper * (1 - down) + lower * down);
			}
		}
	}
	return out;
}

/** `value` kept between `least` and `most`. */
function clamp(value: number, least: number, most: number): number {
	return value < least ? least : value > most ? most : value;
}

/** Reads a light map's width, height or direction side. */
function optionalSide(value: unknown, missing: number, name: string): number {
	return value === undefined ? missing : side(value, name);
}

/** Reads a payload's file name, or throws an `Error` that names it. */
function fileName(value: unknown, name: string): string {
	if (typeof value !== 'string' || value.length === 0)
		throw new Error(`its ${name} is ${quote(value)}, and it takes a file name`);
	return value;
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

/** Reads a light map's width or height: a whole number from 1 to the longest texture side. */
function side(value: unknown, name: string): number {
	if (typeof value !== 'number' || !Number.isInteger(value) || value < 1)
		throw new Error(`its ${name} is ${quote(value)}, and it takes a whole number of 1 or more`);
	if (value > FILE_LIMITS.textureSide)
		throw new Error(
			`its ${name} is ${value}, more than the ${FILE_LIMITS.textureSide} texels that a texture may have`,
		);
	return value;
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

/** Why the text is not JSON: a file whose structures never close is cut short. */
function jsonReason(error: unknown, text: string): string {
	if (isCutShort(text))
		return 'its text stops before its JSON is complete, so the file is cut short';
	const reason = error instanceof Error ? error.message : String(error);
	return `it is not JSON (${reason})`;
}

/**
 * True when the text ends inside a string or with a bracket or a brace still open, which is what a
 * file that a download cut short looks like. A parser's own reason for such a file names a token it
 * expected, which says nothing to the reader.
 */
function isCutShort(text: string): boolean {
	let depth = 0;
	let inString = false;
	let escaped = false;
	for (let at = 0; at < text.length; at++) {
		const character = text[at];
		if (inString) {
			if (escaped) escaped = false;
			else if (character === '\\') escaped = true;
			else if (character === '"') inString = false;
		} else if (character === '"') inString = true;
		else if (character === '{' || character === '[') depth++;
		else if (character === '}' || character === ']') depth--;
	}
	return inString || depth > 0;
}

/** A member's value as a message names it: a string in quotes, or the value itself. */
function quote(value: unknown): string {
	return typeof value === 'string' ? `"${value}"` : String(value);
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
	const texelBytes = srgb ? 4 : 8;
	const radianceBytes = map.width * map.height * texelBytes;
	const texels = new Uint8Array(radianceBytes + directionWidth * directionHeight * texelBytes);
	writeRadianceLevel(map, texels.subarray(0, radianceBytes));
	writeDirectionLevel(map, directionWidth, directionHeight, texels.subarray(radianceBytes));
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
		const closest = directionSrgbBytes();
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
	const texels = writeDirectionLevel(
		map,
		width,
		height,
		new Uint8Array(width * height * (srgb ? 4 : 8)),
	);
	return textures.fromData({
		width,
		height,
		format: srgb ? 'rgba8unorm' : 'rgba16float',
		colorSpace: srgb ? 'srgb' : 'linear',
		data: srgb ? texels : new Uint16Array(texels.buffer, texels.byteOffset, texels.length / 2),
		uvSet,
	});
}
