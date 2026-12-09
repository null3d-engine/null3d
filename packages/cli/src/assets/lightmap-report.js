// null3d assets lightmap-report: reads a light map as the engine's loader reads it and prints the
// loader's report: the zero and near-black texels of the files and of the padded levels, the holes
// that lit texels enclose, the direction's faults and the memory of the load. With models, it
// samples the map at each node's light map coordinates as the GPU does, and prints per model and per
// node the shares of samples that are exactly zero and near-black, the shares whose direction
// points below the surface, the samples outside 0 to 1, the meshes without the set, and the holes
// that each node samples. Nothing is written but the report.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, parse, relative, resolve, sep } from 'node:path';
import { needleLightMap, needlePlacement } from '@null3d/engine/light-map-placement';
import {
	bilinearTexelsAt,
	DEFAULT_LIGHT_MAP_PADDING,
	directionLevelSize,
	directionWeight,
	lightMapFindings,
	lightMapReport,
	lightMapShape,
	NEAR_BLACK_RADIANCE,
	nearBlack,
	payloadAddress,
	readLightMap,
	readLightMapPayloads,
	SHORT_DIRECTION,
	sampleDirectionAt,
	sampleRadianceAt,
	zeroRegions,
} from '@null3d/engine/light-map-stats';
import { readArguments, UsageError } from '../args.js';
import { counted, shownPath } from '../text.js';
import { hasOwnAddress, lightMapText, pagePlace, shownPageName, withShownNames } from './audit.js';
import {
	areaCorners,
	drawnPrimitives,
	TRIANGLE_MODES,
	vertexUvs,
	worldNormals,
} from './mesh-reader.js';
import { glTFIO, modelJson, readModelToInspect } from './pipeline.js';
import { shownBytes } from './report.js';

/** @import { Document, Node } from '@gltf-transform/core' */
/** @import { DirectionPayload, LightMapFile, LightMapReport, LightMapStats, RadiancePayload, ZeroRegion } from '@null3d/engine/light-map-stats' */

const OPTIONS = /** @type {const} */ ({
	map: { type: 'string' },
	'map-index': { type: 'string', default: '0' },
	mesh: { type: 'string', multiple: true },
	uv: { type: 'string', default: '1' },
	threshold: { type: 'string', default: '0.001' },
	'min-radiance': { type: 'string' },
	padding: { type: 'string', default: String(DEFAULT_LIGHT_MAP_PADDING) },
	scale: { type: 'string', default: '1,1' },
	offset: { type: 'string', default: '0,0' },
	root: { type: 'string' },
	report: { type: 'string' },
	help: { type: 'boolean', short: 'h', default: false },
});

/** The holes that the report lists, in print and in JSON, and the holes listed under each node. */
export const LISTED_HOLES = 20;

/** The nodes that the report names for each light map index that it leaves out. */
export const LISTED_NODES = 20;

export const HELP = `Usage: bunx @null3d/cli assets lightmap-report --map <map.json> [--mesh <model.glb>]... [options]

Reads a light map in the engine's baked-light format as assets.loadLightMap reads it, and prints
the load's report: the radiance texels that are exactly zero and those that are near-black, in the
files and after the load's padding; the texels with a channel that is not finite; the holes that
lit texels enclose after the padding (W1440); the direction's faults (W1441, W1442); and the GPU,
engine and heap memory that the load takes.

A texel or a sample is near-black when its largest channel, in linear light after the file's
scale, is below --min-radiance. The default lies midway between the decodes of sRGB bytes 7 and 8
at scale 1, about ${NEAR_BLACK_RADIANCE.toPrecision(2)}, for both encodings, so byte 7 is near-black and byte 8 is not. The
compare is strict: at a line above 0 the exact zeros are near-black too, and at --min-radiance 0
nothing is. The exact zeros keep their own figure.

With models, it samples the map where each node of each model reads it, as the GPU does: the
radiance with the bilinear filter at level 0 after the padding, and the direction at the level
that the load makes, decoded as the engine decodes its encoding. The samples are the centers of
the map's texels that lie inside each triangle, with a center on an edge that two triangles share
counted once, and each triangle's centroid. A sample at a texel's center reads that texel alone.
The shares count texels of the map, not area on the screen. For each model and node it gives:
  - the share of samples whose radiance is exactly (0, 0, 0), and the share that are near-black;
  - the least direction length over the near-black samples, as a share of a unit vector, which
    reads against the shader's quarter length below which it leans a direction to the normal;
  - the share whose stored direction, made unit length, has a negative cosine with the mesh's
    interpolated normal, and the share whose cosine is below -0.5;
  - the samples that the shader's guard turns: a direction below the surface, which it mirrors,
    and one shorter than a quarter of a unit vector, which it leans toward the normal;
  - the samples outside 0 to 1, which read the map's edge, and the triangles with such a corner;
  - the meshes without the set, as W1443 names them;
  - each hole of W1440 that the node's samples touch: a texel touches a sample when the filter
    gives it a weight above zero.
The direction is in world space, so the cosines assume that the sketch places each model as the
bake did. Without a normal map the shader gives the direction no weight, so a direction below the
surface changes nothing there. Points and lines are left out, and so are texel centers more than
one map's width or height beyond its edge.

The holes are listed worst first, in print and in the JSON report alike: the holes that samples
touch first, then the larger, at most ${LISTED_HOLES}, with a count of the rest.

A node's light map placement comes from its NEEDLE_components MeshRenderer, as the engine reads
it. A node whose MeshRenderer names another light map index than --map-index is left out, and so
is one whose index draws no map, such as -1, 1.5 or "0". The report lists the nodes left out by
index, with a count. --scale and --offset place the coordinates of the nodes whose Needle data
names no light map index, as the material's lightMapRepeat and lightMapOffset do. The report names
each node's placement.

A page whose name is an address of its own, such as https://cdn.example/page.bin, //cdn.example/
page.bin or https:page.bin, is another site's, which the command cannot read. An inline page, a
data: address, is read from its name as a download reads it.

It exits with 1 when:
  - the engine refuses the map, a page cannot be read, its radiance holds a texel with a channel
    that is not finite, or the direction has a W1441 or W1442 fault, which the loader's
    directionCheck 'error' refuses;
  - a model cannot be read;
  - no node of the models reads --map, while some name a light map index: the message names the
    indexes that they name;
  - a node's mesh lacks the set that --uv names (W1443): it draws the wrong light, and the
    scene's strict lighting check refuses it; --uv 0 names the first set;
  - a node's share of exact-zero, near-black or below -0.5 samples is more than --threshold.
W1440 and W1444 are warnings, which do not change the exit code. The command does not raise
W1445: it prints the map's memory, and assets budget judges it against the page's. It does not
raise W1446, which needs the scene's lights: the page's lighting check raises it.

Options:
  --map <map.json>        The light map's metadata file
  --map-index <n>         The index of --map among the light maps that the models' Needle data
                          names (0)
  --mesh <model>          A .glb or .gltf model that the map lights; give it once for each model
  --uv <0|1>              The set of texture coordinates that the load's uvSet names (1)
  --threshold <share>     The largest share of a node's samples, from 0 to 1, that may be exactly
                          zero, near-black, or below -0.5 (0.001)
  --min-radiance <linear> The near-black line, in linear light after the file's scale (midway
                          between the decodes of sRGB bytes 7 and 8)
  --padding <texels>      The load's padding, as assets.loadLightMap takes it (${DEFAULT_LIGHT_MAP_PADDING})
  --scale <u,v>           The coordinates' scale for nodes without a Needle placement (1,1)
  --offset <u,v>          The coordinates' offset for nodes without a Needle placement (0,0)
  --root <folder>         The folder that stands for the site's root; it must hold the map. Without
                          it, a page named from the root, such as /light/page.bin, fails, and any
                          other name is read from the map's folder on disk, where a name that
                          climbs above the site's root cannot be detected
  --report <file.json>    Also write the report as a JSON file`;

/**
 * @typedef {object} LightmapReportArgs
 * @property {string} map
 * @property {number} mapIndex The index of the map among the light maps that the models' Needle
 *   data names.
 * @property {string[]} meshes
 * @property {0 | 1} uv
 * @property {number} threshold
 * @property {number} minRadiance
 * @property {number} padding
 * @property {[number, number]} scale
 * @property {[number, number]} offset
 * @property {string} [root] The folder that stands for the site's root, when the user names it.
 * @property {string} [report]
 * @property {boolean} help
 */

/**
 * Two numbers written `u,v`, or a UsageError that names the option.
 *
 * @param {string} text
 * @param {string} option
 * @returns {[number, number]}
 */
function pair(text, option) {
	const parts = text.split(',').map((part) => part.trim());
	const values = parts.map(Number);
	if (parts.length !== 2 || parts.some((part) => part === '') || !values.every(Number.isFinite))
		throw new UsageError(`${option} takes two numbers written u,v, not "${text}"`);
	return [/** @type {number} */ (values[0]), /** @type {number} */ (values[1])];
}

/**
 * The arguments that `args` gives the command.
 *
 * @param {readonly string[]} args
 * @returns {LightmapReportArgs}
 */
export function parseLightmapReportArgs(args) {
	const { values } = readArguments(args, OPTIONS, false);
	const parsed = {
		map: '',
		mapIndex: 0,
		meshes: /** @type {string[]} */ ([]),
		uv: /** @type {0 | 1} */ (1),
		threshold: 0.001,
		minRadiance: NEAR_BLACK_RADIANCE,
		padding: DEFAULT_LIGHT_MAP_PADDING,
		scale: /** @type {[number, number]} */ ([1, 1]),
		offset: /** @type {[number, number]} */ ([0, 0]),
		help: values.help,
	};
	if (values.help) return parsed;
	if (values.map === undefined)
		throw new UsageError("it needs --map <map.json>, the light map's metadata file");
	if (!/\.json$/i.test(values.map))
		throw new UsageError(`--map must name a light map's .json metadata file, not "${values.map}"`);
	const meshes = values.mesh ?? [];
	for (const mesh of meshes) {
		const ext = extname(mesh).toLowerCase();
		if (ext !== '.glb' && ext !== '.gltf')
			throw new UsageError(
				`--mesh reads .glb and .gltf models, not "${basename(mesh)}". Run bunx @null3d/cli assets convert first`,
			);
	}
	const mapIndex = Number(values['map-index']);
	if (!/^[0-9]+$/.test(values['map-index']) || !Number.isSafeInteger(mapIndex))
		throw new UsageError(
			`--map-index takes a whole number of 0 or more, not "${values['map-index']}"`,
		);
	if (values.uv !== '0' && values.uv !== '1')
		throw new UsageError(`--uv takes 0 or 1, not "${values.uv}"`);
	const threshold = Number(values.threshold);
	if (values.threshold.trim() === '' || !(threshold >= 0 && threshold <= 1))
		throw new UsageError(`--threshold takes a share from 0 to 1, not "${values.threshold}"`);
	const map = resolve(values.map);
	return {
		...parsed,
		map,
		mapIndex,
		meshes: meshes.map((mesh) => resolve(mesh)),
		uv: values.uv === '0' ? 0 : 1,
		threshold,
		scale: pair(values.scale, '--scale'),
		offset: pair(values.offset, '--offset'),
		...mapOptions(values, [map]),
	};
}

/**
 * The options that the light-map commands share: the near-black line, the load's padding, the
 * folder that stands for the site's root, which must hold each map, and the JSON report's file.
 *
 * @param {{ 'min-radiance'?: string, padding: string, root?: string, report?: string }} values
 * @param {readonly string[]} maps The metadata files, as absolute paths.
 * @returns {{ minRadiance: number, padding: number, root?: string, report?: string }}
 */
export function mapOptions(values, maps) {
	const given = values['min-radiance'];
	const minRadiance = given === undefined ? NEAR_BLACK_RADIANCE : Number(given);
	if (given !== undefined && (given.trim() === '' || !(minRadiance >= 0 && minRadiance < Infinity)))
		throw new UsageError(
			`--min-radiance takes linear radiance, a finite number of 0 or more, not "${given}"`,
		);
	const padding = Number(values.padding);
	if (values.padding.trim() === '' || !Number.isInteger(padding) || padding < 0)
		throw new UsageError(`--padding takes a whole number of 0 or more, not "${values.padding}"`);
	if (values.report !== undefined && !/\.json$/i.test(values.report))
		throw new UsageError(`--report must name a .json file, not "${values.report}"`);
	const root = values.root === undefined ? undefined : resolve(values.root);
	for (const map of root === undefined ? [] : maps) {
		const fromRoot = relative(/** @type {string} */ (root), map);
		if (fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot))
			throw new UsageError(
				`--root must name a folder that holds ${maps.length === 1 ? 'the map' : 'both maps'}, not "${values.root}"`,
			);
	}
	return {
		minRadiance,
		padding,
		...(root !== undefined && { root }),
		...(values.report !== undefined && { report: resolve(values.report) }),
	};
}

/**
 * A hole of W1440, an enclosed zero region of the loaded radiance, by its place in the walk's list,
 * with the samples that touch it and the nodes whose samples do.
 *
 * @typedef {ZeroRegion & { hole: number, samples: number, nodes: string[] }} Hole
 */

/**
 * A fault or a warning of the map.
 *
 * @typedef {object} MapNote
 * @property {string | null} code The engine's warning code, or null for a file that it refuses.
 * @property {string} message
 */

/**
 * The map's part of the report.
 *
 * @typedef {object} MapReport
 * @property {string} path
 * @property {{ width: number, height: number, encoding: string, scale: number, directionWidth: number, directionHeight: number, radianceFile: string, directionFile: string | null } | null} file
 *   The metadata, or null for a file that the engine refuses. A page's name longer than a message
 *   shows, such as an inline page's, is cut to its start and its length.
 * @property {number} padding
 * @property {number} minRadiance The near-black line, in linear light after the file's scale.
 * @property {[number, number] | null} directionLevel The sides of the direction level that the
 *   load makes, or null without a direction.
 * @property {LightMapReport | null} figures The load's report, as `report: true` gives it, at the
 *   near-black line of the command.
 * @property {{ count: number, texels: number, listed: Hole[], more: number, cut: boolean }} holes
 *   W1440's holes: how many, their texels, those listed worst first, the count of the rest, and
 *   whether the list leaves any out.
 * @property {MapNote[]} faults What makes the map fail: a refusal, an unreadable page, W1441 or
 *   W1442.
 * @property {MapNote[]} warnings W1440 and W1444, which do not fail it.
 */

/**
 * Where a node reads the map.
 *
 * @typedef {object} Placement
 * @property {'NEEDLE_components' | 'options'} source
 * @property {number | null} index The Needle map index, or null.
 * @property {[number, number]} repeat
 * @property {[number, number]} offset
 */

/**
 * A node's samples.
 *
 * @typedef {object} NodeReport
 * @property {string} name The node's name, or `node <index>`.
 * @property {number} index The node's index in the file.
 * @property {string} mesh The mesh's name, or `mesh <index>`.
 * @property {boolean} hidden True when KHR_node_visibility hides it.
 * @property {number} copies The copies that it draws: more than 1 with EXT_mesh_gpu_instancing.
 * @property {Placement} placement
 * @property {number} triangles The triangles of all its copies.
 * @property {number} samples
 * @property {number} zero The samples whose radiance is exactly zero.
 * @property {number} zeroShare
 * @property {number} nearBlack The samples below the near-black line.
 * @property {number} nearBlackShare
 * @property {number | null} leastLength The least direction length over the near-black samples, as
 *   a share of a unit vector, or null for a node without one or a map without a direction.
 * @property {number} judged The samples whose direction it judges: those with a normal on a map with
 *   a direction.
 * @property {number} short The judged samples whose stored direction is shorter than the shader's
 *   quarter length, zero length included.
 * @property {number} below The judged samples whose cosine with the normal is below 0.
 * @property {number} belowShare `below` as a share of `judged`.
 * @property {number} belowHalf The judged samples whose cosine is below -0.5.
 * @property {number} belowHalfShare
 * @property {number} turned The judged samples whose direction the shader's guard turns.
 * @property {boolean} normalMap True when a material of its mesh has a normal map.
 * @property {number} outside The samples outside 0 to 1.
 * @property {number} outsideTriangles The triangles with a corner outside 0 to 1.
 * @property {number} fallback The primitives that read their first set, as they lack the one named.
 * @property {number} unplaced The primitives with neither set, which it does not sample.
 * @property {number} withoutNormals The samples of primitives without normals.
 * @property {{ hole: number, samples: number }[]} holes The holes that its samples touch, the
 *   largest first, at most the report's list, with the samples that touch each.
 * @property {number} holesTouched All the holes that its samples touch, listed or not.
 * @property {string[]} fails Why it fails, or none.
 */

/**
 * A model's samples.
 *
 * @typedef {object} ModelReport
 * @property {string} path
 * @property {string | null} error Why it could not be read, or null.
 * @property {NodeReport[]} nodes
 * @property {{ samples: number, zero: number, nearBlack: number, judged: number, below: number, belowHalf: number, outside: number }} totals
 * @property {string[]} fallbackMeshes The meshes that lack the set and read their first one.
 * @property {string[]} missingMeshes The meshes that have neither set.
 * @property {LeftOut[]} leftOut The nodes that it leaves out, by the light map index that they name.
 */

/**
 * The nodes of a model that name one light map index other than the map's, which the command leaves
 * out.
 *
 * @typedef {object} LeftOut
 * @property {unknown} index The index as the node's MeshRenderer gives it.
 * @property {boolean} draws False for an index that draws no map: one that is not a whole number of
 *   0 or more, such as Unity's -1 for a renderer without a light map.
 * @property {number} nodes
 * @property {string[]} names The first of their names, at most the report's list.
 */

/**
 * The command's report.
 *
 * @typedef {object} LightmapReport
 * @property {MapReport} map
 * @property {number} mapIndex The index of the map among the light maps that the models' Needle
 *   data names.
 * @property {0 | 1} uv
 * @property {number} threshold
 * @property {ModelReport[]} models
 * @property {string[]} failures
 * @property {boolean} pass
 */

/**
 * A light map read as the engine's loader reads it, with what sampling needs.
 *
 * @typedef {object} ReadMap
 * @property {MapReport} report
 * @property {RadiancePayload} [fileRadiance] The radiance file.
 * @property {DirectionPayload} [fileDirection] The direction file.
 * @property {RadiancePayload} [radiance] The loaded radiance level.
 * @property {DirectionPayload} [direction] The loaded direction level.
 * @property {Int32Array} [labels] The hole of each loaded radiance texel, or -1.
 * @property {readonly ZeroRegion[]} regions
 * @property {{ radiance: number, direction: number | null }} [payloadBytes] The bytes of the
 *   radiance file and of the direction file, or null without one.
 */

/** @param {unknown} error */
const reasonOf = (error) => (error instanceof Error ? error.message : String(error));

/** The site whose addresses `fromSiteRoot` reads a page's name against. */
const PLACEHOLDER_SITE = 'https://root.invalid';

/**
 * True when a page's name starts at its site's root, such as `/light/page.bin`: where it lands
 * depends on the root, which the map's own folder does not give. A name with an address of its own
 * is another site's, never the root's. Any other name is read from two folders of different names,
 * each deeper than the name can climb, so a name from the root lands at one place from both, and
 * any other name of the site lands inside each folder.
 *
 * @param {string} name
 */
function fromSiteRoot(name) {
	if (hasOwnAddress(name)) return false;
	const [first, second] = ['a', 'b'].map(
		(folder) =>
			payloadAddress(name, `${PLACEHOLDER_SITE}/${`${folder}/`.repeat(name.length + 1)}map.json`)
				.pathname,
	);
	return first === second;
}

/**
 * The bytes of a light map's page, found by the engine's rule from the metadata's address, or read
 * from an inline page's name.
 *
 * @param {string} name
 * @param {string} path The metadata file.
 * @param {string | undefined} root The folder that stands for the site's root, when known. Without
 *   it, a name from the root is a fault, and any other name is read from the map's own folder.
 * @param {string} key The metadata member that names it.
 * @returns {ArrayBuffer}
 */
function pageBytes(name, path, root, key) {
	if (root === undefined && fromSiteRoot(name))
		throw new Error(
			`its ${key} ${name} is named from the site's root; give --root, the folder that stands for the site's root`,
		);
	const place = pagePlace(name, path, root ?? parse(path).root);
	if ('address' in place)
		throw new Error(
			`its ${key} is served from another site, at ${shownPageName(name)}, so the command cannot read it`,
		);
	let bytes;
	if ('bytes' in place) bytes = place.bytes;
	else
		try {
			bytes = readFileSync(place.file);
		} catch (error) {
			throw new Error(`its ${key} ${name} cannot be read: ${reasonOf(error)}`);
		}
	return /** @type {ArrayBuffer} */ (
		bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
	);
}

/**
 * Reads a light map as the engine's loader does, and measures it at the near-black line
 * `minRadiance`. Each fault that the loader refuses becomes a fault of the report, never a throw.
 *
 * @param {string} path
 * @param {number} padding
 * @param {number} [minRadiance]
 * @param {string} [root] The folder that stands for the site's root. Without it, a page named from
 *   the root is a fault, and any other name is read from the map's own folder.
 * @returns {ReadMap}
 */
export function readMap(path, padding, minRadiance = NEAR_BLACK_RADIANCE, root = undefined) {
	/** @type {MapReport} */
	const report = {
		path,
		file: null,
		padding,
		minRadiance,
		directionLevel: null,
		figures: null,
		holes: { count: 0, texels: 0, listed: [], more: 0, cut: false },
		faults: [],
		warnings: [],
	};
	/** @type {ReadMap} */
	const read = { report, regions: [] };
	/** @param {string} message */
	const refuse = (message) => {
		report.faults.push({ code: null, message });
		return read;
	};
	/** @type {LightMapFile} */
	let file;
	try {
		file = readLightMap(lightMapText(readFileSync(path)));
	} catch (error) {
		return refuse(reasonOf(error));
	}
	report.file = {
		width: file.width,
		height: file.height,
		encoding: file.encoding,
		scale: file.scale,
		directionWidth: file.directionWidth,
		directionHeight: file.directionHeight,
		radianceFile: shownPageName(file.radianceFile),
		directionFile: file.directionFile === undefined ? null : shownPageName(file.directionFile),
	};
	if (file.metadata.proofOnly === true)
		report.warnings.push({
			code: 'W1444',
			message: 'its metadata marks it proofOnly: a proof bake, whose light is not the final one',
		});
	let radianceBytes;
	let directionBytes;
	try {
		radianceBytes = pageBytes(file.radianceFile, path, root, 'radianceFile');
		if (file.directionFile !== undefined)
			directionBytes = pageBytes(file.directionFile, path, root, 'directionFile');
	} catch (error) {
		return refuse(reasonOf(error));
	}
	const level = directionLevelSize(file.width, file.height);
	let levels;
	try {
		levels = readLightMapPayloads(file, radianceBytes, directionBytes, level, padding);
	} catch (error) {
		return refuse(withShownNames(reasonOf(error), [file.radianceFile, file.directionFile]));
	}
	const { width, height, encoding, scale } = file;
	const fileRadiance = { bytes: new Uint8Array(radianceBytes), width, height, encoding, scale };
	const fileDirection = directionBytes && {
		bytes: new Int8Array(directionBytes),
		width: file.directionWidth,
		height: file.directionHeight,
	};
	read.fileRadiance = fileRadiance;
	if (fileDirection) read.fileDirection = fileDirection;
	read.payloadBytes = {
		radiance: radianceBytes.byteLength,
		direction: directionBytes ? directionBytes.byteLength : null,
	};
	read.radiance = { bytes: levels.radiance, width, height, encoding, scale };
	if (levels.direction) {
		read.direction = {
			bytes: levels.direction,
			width: levels.directionWidth,
			height: levels.directionHeight,
		};
		report.directionLevel = [levels.directionWidth, levels.directionHeight];
	}
	const figures = lightMapReport(
		lightMapShape(file, padding, true),
		{ radiance: fileRadiance, ...(fileDirection && { direction: fileDirection }) },
		{ radiance: read.radiance, ...(read.direction && { direction: read.direction }) },
		minRadiance,
	);
	report.figures = figures;
	if (figures.file.radiance.nonFinite > 0)
		report.faults.push({
			code: null,
			message: `its radiance page holds ${whole(figures.file.radiance.nonFinite)} of ${whole(figures.file.radiance.texels)} texels with a channel that is not finite, such as a NaN or an infinity`,
		});
	const found = zeroRegions(read.radiance);
	read.labels = found.labels;
	read.regions = found.regions;
	report.holes.count = found.regions.length;
	report.holes.texels = found.enclosed;
	for (const finding of lightMapFindings({
		loadedRadiance: figures.loaded.radiance,
		...(figures.file.direction && { fileDirection: figures.file.direction }),
		...(figures.loaded.direction && { loadedDirection: figures.loaded.direction }),
	})) {
		const part = `${whole(finding.texels)} of ${whole(finding.of)}`;
		if (finding.code === 'W1440')
			report.warnings.push({
				code: finding.code,
				message: `${part} radiance texels are exactly zero in ${counted(found.regions.length, 'hole')} that lit texels enclose after the padding`,
			});
		else if (finding.code === 'W1441')
			report.faults.push({
				code: finding.code,
				message: finding.all
					? 'its direction file holds only zero-length texels'
					: `${part} texels of the direction level have zero length where the file's radiance is lit`,
			});
		else
			report.faults.push({
				code: finding.code,
				message: `${part} texels of the direction file are not unit vectors: lengths ${steps(figures.file.direction?.lengthMin ?? 0)} to ${steps(figures.file.direction?.lengthMax ?? 0)} steps`,
			});
	}
	return read;
}

/**
 * A node's state while its samples are counted.
 *
 * @typedef {NodeReport & { touched: Map<number, number>, copyCount: number }} NodeState
 */

/**
 * Calls `visit` for each sample of one triangle, whose corners lie at texel units of a map
 * `width` x `height` texels: each texel centre inside it, then its centroid. A centre on an edge
 * counts for the triangle on the edge's top or left, so two triangles that share the edge count
 * it once, as the GPU's top-left rule gives it. `visit` takes the sample's place in texel units
 * and the weights of the three corners. Centres more than one map's width or height beyond its
 * edge are left out.
 *
 * @param {number} ax
 * @param {number} ay
 * @param {number} bx
 * @param {number} by
 * @param {number} cx
 * @param {number} cy
 * @param {number} width
 * @param {number} height
 * @param {(x: number, y: number, wa: number, wb: number, wc: number) => void} visit
 */
export function triangleSamples(ax, ay, bx, by, cx, cy, width, height, visit) {
	const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
	if (area !== 0) {
		// Ordered so the area is positive: p and q are b and c, swapped for a negative area.
		const flip = area < 0;
		const px = flip ? cx : bx;
		const py = flip ? cy : by;
		const qx = flip ? bx : cx;
		const qy = flip ? by : cy;
		const total = Math.abs(area);
		const edgeA = edgeOf(px, py, qx, qy);
		const edgeP = edgeOf(qx, qy, ax, ay);
		const edgeQ = edgeOf(ax, ay, px, py);
		const left = Math.max(Math.floor(Math.min(ax, px, qx) - 0.5), -width);
		const right = Math.min(Math.ceil(Math.max(ax, px, qx) - 0.5), 2 * width - 1);
		const top = Math.max(Math.floor(Math.min(ay, py, qy) - 0.5), -height);
		const bottom = Math.min(Math.ceil(Math.max(ay, py, qy) - 0.5), 2 * height - 1);
		for (let j = top; j <= bottom; j++) {
			const y = j + 0.5;
			for (let i = left; i <= right; i++) {
				const x = i + 0.5;
				const wa = edgeValue(edgeA, x, y);
				if (wa < 0 || (wa === 0 && !edgeA.keep)) continue;
				const wp = edgeValue(edgeP, x, y);
				if (wp < 0 || (wp === 0 && !edgeP.keep)) continue;
				const wq = edgeValue(edgeQ, x, y);
				if (wq < 0 || (wq === 0 && !edgeQ.keep)) continue;
				visit(x, y, wa / total, (flip ? wq : wp) / total, (flip ? wp : wq) / total);
			}
		}
	}
	visit((ax + bx + cx) / 3, (ay + by + cy) / 3, 1 / 3, 1 / 3, 1 / 3);
}

/**
 * An edge of a triangle wound with positive area, from (sx, sy) to (ex, ey), as `edgeValue` reads
 * it. The value is taken from the edge's lesser end, by y and then x, and negated for an edge that
 * runs the other way, so the two triangles that share an edge get exact negatives of one value, and
 * a point on the edge is on it for both. `keep` is true for an edge whose points count for its
 * triangle: a consistent half of the directions, so an edge and its reverse never both count.
 *
 * @param {number} sx
 * @param {number} sy
 * @param {number} ex
 * @param {number} ey
 */
function edgeOf(sx, sy, ex, ey) {
	const forward = sy < ey || (sy === ey && sx < ex);
	const dy = ey - sy;
	return {
		x: forward ? sx : ex,
		y: forward ? sy : ey,
		dx: forward ? ex - sx : sx - ex,
		dy: forward ? dy : sy - ey,
		sign: forward ? 1 : -1,
		keep: dy > 0 || (dy === 0 && ex - sx < 0),
	};
}

/**
 * Twice the signed area that an edge from `edgeOf` makes with the point (x, y): positive inside a
 * triangle wound with positive area, and 0 on the edge.
 *
 * @param {ReturnType<typeof edgeOf>} edge
 * @param {number} x
 * @param {number} y
 */
const edgeValue = (edge, x, y) => edge.sign * (edge.dx * (y - edge.y) - edge.dy * (x - edge.x));

/**
 * How a node reads the map. A node whose Needle MeshRenderer names the map's index reads it at the
 * placement that the engine reads, and a node whose Needle data names no index reads it at the
 * options' placement. A node that names another index reads another map, and one whose index the
 * engine's reader refuses, such as -1, draws no map: each gives the index as it stands.
 *
 * @param {any} jsonNode The node's JSON.
 * @param {LightmapReportArgs} args
 * @returns {{ placement: Placement } | { index: unknown, draws: boolean }}
 */
function nodeMap(jsonNode, args) {
	const extension = jsonNode?.extensions?.NEEDLE_components;
	const needle = needleLightMap(extension);
	if (needle) {
		if (needle.index !== args.mapIndex) return { index: needle.index, draws: true };
		const placed = needlePlacement(needle);
		return {
			placement: {
				source: 'NEEDLE_components',
				index: needle.index,
				repeat: [placed.repeat[0], placed.repeat[1]],
				offset: [placed.offset[0], placed.offset[1]],
			},
		};
	}
	// The engine's reader takes the first MeshRenderer, so its index alone decides.
	const components = extension?.builtin_components;
	const renderer = Array.isArray(components)
		? components.find((component) => component?.name === 'MeshRenderer')
		: undefined;
	if (renderer?.lightmapIndex !== undefined) return { index: renderer.lightmapIndex, draws: false };
	return { placement: { source: 'options', index: null, repeat: args.scale, offset: args.offset } };
}

/**
 * The length of the first three values of `values`.
 *
 * @param {Float64Array} values
 */
const lengthOf = (values) => Math.hypot(values[0] ?? 0, values[1] ?? 0, values[2] ?? 0);

/**
 * The dot product of the first three values of two arrays.
 *
 * @param {Float64Array} a
 * @param {Float64Array} b
 */
const dotOf = (a, b) =>
	(a[0] ?? 0) * (b[0] ?? 0) + (a[1] ?? 0) * (b[1] ?? 0) + (a[2] ?? 0) * (b[2] ?? 0);

/**
 * Samples the map at each node of a model, and counts each node's figures.
 *
 * @param {Document} doc
 * @param {any} json The model's JSON, for the placement that the reader drops.
 * @param {ReadMap} map
 * @param {LightmapReportArgs} args
 * @returns {{ nodes: NodeState[], fallbackMeshes: string[], missingMeshes: string[], leftOut: LeftOut[] }}
 */
export function sampleModel(doc, json, map, args) {
	const radiance = /** @type {RadiancePayload} */ (map.radiance);
	const { direction, labels } = map;
	const encoding = radiance.encoding;
	const { width, height } = radiance;
	// A place in the radiance's texels, times these, is the same place in the direction level's.
	const acrossDirection = direction ? direction.width / width : 1;
	const downDirection = direction ? direction.height / height : 1;
	const minRadiance = map.report.minRadiance;
	const root = doc.getRoot();
	/** @type {Map<Node, number>} */
	const nodeIndex = new Map(root.listNodes().map((node, index) => [node, index]));
	const meshIndex = new Map(root.listMeshes().map((mesh, index) => [mesh, index]));
	const jsonNodes = Array.isArray(json?.nodes) ? json.nodes : [];
	/** @type {Map<Node, NodeState>} */
	const states = new Map();
	/** @type {Map<Node, ReturnType<typeof nodeMap>>} */
	const reads = new Map();
	/** @type {Map<string, LeftOut>} */
	const leftOut = new Map();
	/** @type {Set<string>} */
	const fallbackMeshes = new Set();
	/** @type {Set<string>} */
	const missingMeshes = new Set();
	const rgb = new Float64Array(3);
	const stored = new Float64Array(3);
	const turned = new Float64Array(3);
	const normal = new Float64Array(3);
	/** @type {Set<number>} */
	const touchedBySample = new Set();
	/**
	 * Adds the hole of a texel that a sample's filter weighs above zero.
	 *
	 * @param {number} texel
	 * @param {number} weight
	 */
	const touch = (texel, weight) => {
		if (weight <= 0 || !labels) return;
		const hole = /** @type {number} */ (labels[texel]);
		if (hole >= 0) touchedBySample.add(hole);
	};
	for (const drawn of drawnPrimitives(doc)) {
		const { node, mesh, primitive, matrix, copy, hidden } = drawn;
		if (!TRIANGLE_MODES.has(primitive.getMode())) continue;
		const index = nodeIndex.get(node) ?? -1;
		let read = reads.get(node);
		if (!read) {
			read = nodeMap(jsonNodes[index], args);
			reads.set(node, read);
			if ('index' in read) {
				const key = indexText(read.index);
				const group = leftOut.get(key) ?? { ...read, nodes: 0, names: [] };
				leftOut.set(key, group);
				group.nodes++;
				if (group.names.length < LISTED_NODES) group.names.push(node.getName() || `node ${index}`);
			}
		}
		if (!('placement' in read)) continue;
		let state = states.get(node);
		if (!state) {
			state = {
				name: node.getName() || `node ${index}`,
				index,
				mesh: mesh.getName() || `mesh ${meshIndex.get(mesh) ?? -1}`,
				hidden,
				copies: 0,
				placement: read.placement,
				triangles: 0,
				samples: 0,
				zero: 0,
				zeroShare: 0,
				nearBlack: 0,
				nearBlackShare: 0,
				leastLength: null,
				judged: 0,
				short: 0,
				below: 0,
				belowShare: 0,
				belowHalf: 0,
				belowHalfShare: 0,
				turned: 0,
				normalMap: false,
				outside: 0,
				outsideTriangles: 0,
				fallback: 0,
				unplaced: 0,
				withoutNormals: 0,
				holes: [],
				holesTouched: 0,
				fails: [],
				touched: new Map(),
				copyCount: 0,
			};
			states.set(node, state);
		}
		const record = state;
		record.copyCount = Math.max(record.copyCount, copy + 1);
		if (primitive.getMaterial()?.getNormalTexture()) record.normalMap = true;
		let uvs = vertexUvs(primitive, args.uv);
		if (!uvs && args.uv === 1) {
			uvs = vertexUvs(primitive, 0);
			if (uvs) {
				if (copy === 0) record.fallback++;
				fallbackMeshes.add(record.mesh);
			}
		}
		if (!uvs) {
			if (copy === 0) record.unplaced++;
			missingMeshes.add(record.mesh);
			continue;
		}
		const coordinates = uvs;
		const normals = direction ? worldNormals(primitive, matrix) : null;
		const corners = areaCorners(primitive);
		const [sx, sy] = record.placement.repeat;
		const [ox, oy] = record.placement.offset;
		/** The placed coordinate of a vertex, in texel units across or down. */
		const at = (/** @type {number} */ vertex, /** @type {0 | 1} */ axis) => {
			const value = /** @type {number} */ (coordinates[vertex * 2 + axis]);
			return axis === 0 ? (value * sx + ox) * width : (value * sy + oy) * height;
		};
		for (let t = 0; t + 2 < corners.length; t += 3) {
			const a = /** @type {number} */ (corners[t]);
			const b = /** @type {number} */ (corners[t + 1]);
			const c = /** @type {number} */ (corners[t + 2]);
			record.triangles++;
			const ax = at(a, 0);
			const ay = at(a, 1);
			const bx = at(b, 0);
			const by = at(b, 1);
			const cx = at(c, 0);
			const cy = at(c, 1);
			const beyond = (/** @type {number} */ x, /** @type {number} */ side) => x < 0 || x > side;
			if (
				beyond(ax, width) ||
				beyond(bx, width) ||
				beyond(cx, width) ||
				beyond(ay, height) ||
				beyond(by, height) ||
				beyond(cy, height)
			)
				record.outsideTriangles++;
			// Each sample reads the map at its place in texels, so a texel's centre reads that texel
			// alone, as the GPU's filter does.
			triangleSamples(ax, ay, bx, by, cx, cy, width, height, (x, y, wa, wb, wc) => {
				record.samples++;
				if (x < 0 || x > width || y < 0 || y > height) record.outside++;
				sampleRadianceAt(rgb, radiance, x, y);
				const red = rgb[0] ?? 0;
				const green = rgb[1] ?? 0;
				const blue = rgb[2] ?? 0;
				if (red === 0 && green === 0 && blue === 0) record.zero++;
				const black = nearBlack(red, green, blue, minRadiance);
				if (black) record.nearBlack++;
				if (labels) {
					const [tl, tr, bl, br, across, down] = bilinearTexelsAt(width, height, x, y);
					touchedBySample.clear();
					touch(tl, (1 - across) * (1 - down));
					touch(tr, across * (1 - down));
					touch(bl, (1 - across) * down);
					touch(br, across * down);
					for (const hole of touchedBySample)
						record.touched.set(hole, (record.touched.get(hole) ?? 0) + 1);
				}
				if (!direction) return;
				sampleDirectionAt(stored, direction, x * acrossDirection, y * downDirection, encoding);
				const length = lengthOf(stored);
				if (black && (record.leastLength === null || length < record.leastLength))
					record.leastLength = length;
				if (!normals) {
					record.withoutNormals++;
					return;
				}
				for (let k = 0; k < 3; k++)
					normal[k] =
						wa * /** @type {number} */ (normals[a * 3 + k]) +
						wb * /** @type {number} */ (normals[b * 3 + k]) +
						wc * /** @type {number} */ (normals[c * 3 + k]);
				const normalLength = lengthOf(normal);
				if (normalLength === 0) {
					record.withoutNormals++;
					return;
				}
				for (let k = 0; k < 3; k++) normal[k] = /** @type {number} */ (normal[k]) / normalLength;
				record.judged++;
				if (length < SHORT_DIRECTION) record.short++;
				// Without a normal map the shading normal is the mesh's, so the guard's weight is 1
				// and only the direction that it gives tells whether it turned the stored one.
				directionWeight(turned, stored, normal, normal);
				if (length === 0) {
					record.turned++;
					return;
				}
				const cosine = dotOf(stored, normal) / length;
				if (cosine < 0) record.below++;
				if (cosine < -0.5) record.belowHalf++;
				if (dotOf(turned, stored) / length < 1 - 1e-9) record.turned++;
			});
		}
	}
	return {
		nodes: [...states.values()],
		fallbackMeshes: [...fallbackMeshes].sort(),
		missingMeshes: [...missingMeshes].sort(),
		leftOut: [...leftOut.values()],
	};
}

/**
 * The share of `part` in `whole`, or 0 for none.
 *
 * @param {number} part
 * @param {number} whole
 */
const share = (part, whole) => (whole === 0 ? 0 : part / whole);

/**
 * Samples each model, and judges each node against the threshold.
 *
 * @param {ReadMap} map
 * @param {LightmapReportArgs} args
 * @returns {Promise<ModelReport[]>}
 */
async function sampleModels(map, args) {
	/** @type {ModelReport[]} */
	const models = [];
	if (args.meshes.length === 0) return models;
	const io = await glTFIO();
	const set = `TEXCOORD_${args.uv}`;
	const line = `the threshold of ${exactPercent(args.threshold)}`;
	for (const path of args.meshes) {
		/** @type {ModelReport} */
		const model = {
			path,
			error: null,
			nodes: [],
			totals: { samples: 0, zero: 0, nearBlack: 0, judged: 0, below: 0, belowHalf: 0, outside: 0 },
			fallbackMeshes: [],
			missingMeshes: [],
			leftOut: [],
		};
		models.push(model);
		let doc;
		try {
			doc = await readModelToInspect(io, path);
		} catch (error) {
			model.error = reasonOf(error);
			continue;
		}
		if (!map.radiance) continue;
		let sampled;
		try {
			sampled = sampleModel(doc, modelJson(path), map, args);
		} catch (error) {
			model.error = reasonOf(error);
			continue;
		}
		model.fallbackMeshes = sampled.fallbackMeshes;
		model.missingMeshes = sampled.missingMeshes;
		model.leftOut = sampled.leftOut;
		for (const state of sampled.nodes) {
			const { touched, copyCount, ...node } = state;
			node.copies = copyCount;
			node.zeroShare = share(node.zero, node.samples);
			node.nearBlackShare = share(node.nearBlack, node.samples);
			node.belowShare = share(node.below, node.judged);
			node.belowHalfShare = share(node.belowHalf, node.judged);
			node.holesTouched = touched.size;
			node.holes = worstHoles(touched.keys(), map.regions, () => true, LISTED_HOLES).map(
				(hole) => ({ hole, samples: /** @type {number} */ (touched.get(hole)) }),
			);
			if (node.fallback > 0)
				node.fails.push(
					`W1443: its mesh has no ${set} and reads TEXCOORD_0 in its place, so the light lands in the wrong place`,
				);
			if (node.unplaced > 0)
				node.fails.push(
					`W1443: ${counted(node.unplaced, 'primitive')} of its mesh ${node.unplaced === 1 ? 'has' : 'have'} no ${set}${args.uv === 1 ? ' and no TEXCOORD_0' : ''}, so the light map has no place there`,
				);
			if (node.zeroShare > args.threshold)
				node.fails.push(
					`${whole(node.zero)} of its ${whole(node.samples)} samples (${percent(node.zeroShare)}) are exactly zero, more than ${line}`,
				);
			if (node.nearBlackShare > args.threshold)
				node.fails.push(
					`${whole(node.nearBlack)} of its ${whole(node.samples)} samples (${percent(node.nearBlackShare)}) are near-black, more than ${line}`,
				);
			if (node.belowHalfShare > args.threshold)
				node.fails.push(
					`${whole(node.belowHalf)} of its ${whole(node.judged)} samples with a direction (${percent(node.belowHalfShare)}) are below -0.5, more than ${line}`,
				);
			model.nodes.push(node);
			for (const key of /** @type {const} */ ([
				'samples',
				'zero',
				'nearBlack',
				'judged',
				'below',
				'belowHalf',
				'outside',
			]))
				model.totals[key] += node[key];
		}
	}
	return models;
}

/**
 * The holes of `holes` that rank worst, worst first, at most `count`: a hole that a sample touches
 * before one that none does, then the larger, then the first found. It keeps a short list, so a
 * page of many holes takes no sort of them all.
 *
 * @param {Iterable<number>} holes
 * @param {readonly ZeroRegion[]} regions
 * @param {(hole: number) => boolean} touched
 * @param {number} count
 * @returns {number[]}
 */
export function worstHoles(holes, regions, touched, count) {
	const size = (/** @type {number} */ hole) => /** @type {ZeroRegion} */ (regions[hole]).texels;
	/** True when hole `a` ranks before hole `b`. */
	const worse = (/** @type {number} */ a, /** @type {number} */ b) =>
		touched(a) !== touched(b) ? touched(a) : size(a) !== size(b) ? size(a) > size(b) : a < b;
	/** @type {number[]} */
	const listed = [];
	if (count <= 0) return listed;
	for (const hole of holes) {
		const full = listed.length === count;
		if (full && !worse(hole, /** @type {number} */ (listed[count - 1]))) continue;
		let at = full ? count - 1 : listed.length;
		while (at > 0 && worse(hole, /** @type {number} */ (listed[at - 1]))) {
			listed[at] = /** @type {number} */ (listed[at - 1]);
			at--;
		}
		listed[at] = hole;
	}
	return listed;
}

/**
 * Lists the map's holes worst first, at most the report's list, with the count of the rest, and
 * the samples and nodes that touch each.
 *
 * @param {ReadMap} map
 * @param {readonly ModelReport[]} models
 */
function listHoles(map, models) {
	/** @type {Map<number, { samples: number, nodes: string[] }>} */
	const touches = new Map();
	for (const model of models)
		for (const node of model.nodes)
			for (const { hole, samples } of node.holes) {
				const entry = touches.get(hole) ?? { samples: 0, nodes: [] };
				entry.samples += samples;
				entry.nodes.push(`${shownPath(model.path)} ${node.name}`);
				touches.set(hole, entry);
			}
	const listed = worstHoles(
		map.regions.keys(),
		map.regions,
		(hole) => touches.has(hole),
		LISTED_HOLES,
	).map((hole) => ({
		hole,
		.../** @type {ZeroRegion} */ (map.regions[hole]),
		samples: touches.get(hole)?.samples ?? 0,
		nodes: touches.get(hole)?.nodes ?? [],
	}));
	map.report.holes.listed = listed;
	map.report.holes.more = map.regions.length - listed.length;
	map.report.holes.cut = map.report.holes.more > 0;
}

/**
 * Makes the report: the map's, then each model's.
 *
 * @param {LightmapReportArgs} args
 * @returns {Promise<LightmapReport>}
 */
export async function lightmapReport(args) {
	const map = readMap(args.map, args.padding, args.minRadiance, args.root);
	const models = await sampleModels(map, args);
	listHoles(map, models);
	/** @type {string[]} */
	const failures = [];
	for (const fault of map.report.faults)
		failures.push(`${shownPath(args.map)}: ${fault.code ? `${fault.code}: ` : ''}${fault.message}`);
	for (const model of models) {
		if (model.error) failures.push(`${shownPath(model.path)}: ${model.error}`);
		for (const node of model.nodes)
			for (const reason of node.fails)
				failures.push(`${shownPath(model.path)} ${node.name}: ${reason}`);
	}
	if (models.every((model) => model.nodes.length === 0)) {
		const named = namedIndexes(models.flatMap((model) => model.leftOut));
		if (named.length > 0)
			failures.push(
				`no node of the models reads light map ${args.mapIndex}, and their nodes name ${named.join(', ')}; give --map-index the index of --map among the models' light maps`,
			);
	}
	return {
		map: map.report,
		mapIndex: args.mapIndex,
		uv: args.uv,
		threshold: args.threshold,
		models,
		failures,
		pass: failures.length === 0,
	};
}

/**
 * The light map indexes that groups of left-out nodes name, with the nodes that name each over all
 * the groups, in the order first named.
 *
 * @param {readonly LeftOut[]} groups
 * @returns {string[]}
 */
function namedIndexes(groups) {
	/** @type {Map<string, { draws: boolean, nodes: number }>} */
	const byIndex = new Map();
	for (const group of groups) {
		const key = indexText(group.index);
		const known = byIndex.get(key) ?? { draws: group.draws, nodes: 0 };
		known.nodes += group.nodes;
		byIndex.set(key, known);
	}
	return [...byIndex].map(
		([index, { draws, nodes }]) =>
			`${draws ? 'light map' : 'index'} ${index} (${counted(nodes, 'node')}${draws ? '' : ', which draws no map'})`,
	);
}

/**
 * A light map index as a node's MeshRenderer gives it, in JSON, so a text such as "0" keeps its
 * quotes.
 *
 * @param {unknown} index
 */
const indexText = (index) => JSON.stringify(index) ?? String(index);

/** @param {number} n */
export const whole = (n) => n.toLocaleString('en-US');

/**
 * A share as a percentage, with three significant digits.
 *
 * @param {number} value
 */
export const percent = (value) => `${value === 0 ? '0' : Number((value * 100).toPrecision(3))}%`;

/**
 * A share as a percentage with every digit that it holds, for a threshold that the user gave.
 *
 * @param {number} value
 */
const exactPercent = (value) => `${Number((value * 100).toPrecision(12))}%`;

/** @param {number} length */
const steps = (length) => length.toFixed(1);

/** @param {number} value A radiance or a length, shown with three significant digits. */
export const figure = (value) => `${Number(value.toPrecision(3))}`;

/** @param {[number, number]} values */
const shownPair = (values) =>
	`${Number(values[0].toPrecision(6))} ${Number(values[1].toPrecision(6))}`;

/**
 * A hole as the report names it.
 *
 * @param {Hole} hole
 */
const holeText = (hole) =>
	`hole ${hole.hole}: ${counted(hole.texels, 'texel')}, columns ${hole.left} to ${hole.right}, rows ${hole.top} to ${hole.bottom}`;

/**
 * The printed lines of the report.
 *
 * @param {LightmapReport} report
 * @returns {string[]}
 */
export function lightmapReportLines(report) {
	const { map } = report;
	const lines = [];
	const file = map.file;
	if (!file) lines.push(`${shownPath(map.path)}: not read`);
	else {
		const direction = file.directionFile
			? `, direction ${file.directionWidth} x ${file.directionHeight}${map.directionLevel ? ` (loaded at ${map.directionLevel[0]} x ${map.directionLevel[1]})` : ''}`
			: ', no direction';
		lines.push(
			`${shownPath(map.path)}: ${file.encoding} ${file.width} x ${file.height}, scale ${file.scale}${direction}, padding ${map.padding}, near-black below ${figure(map.minRadiance)} linear`,
		);
	}
	const figures = map.figures;
	if (figures) {
		const { file: inFile, loaded, memory } = figures;
		/** @param {LightMapStats} stats */
		const directionText = (stats) =>
			stats.direction
				? `; direction: ${whole(stats.direction.zero)} zero-length texels, ${whole(stats.direction.zeroUnderLit)} of them under lit radiance, ${whole(stats.direction.offUnit)} not unit length`
				: '';
		/** @param {LightMapStats} stats */
		const radianceText = (stats) =>
			`${percent(stats.radiance.zeroShare)} of ${whole(stats.radiance.texels)} radiance texels exactly zero, ${percent(stats.radiance.nearBlackShare)} near-black${stats.radiance.nonFinite > 0 ? `, ${whole(stats.radiance.nonFinite)} not finite` : ''}`;
		lines.push(
			`  file: ${radianceText(inFile)}, ${whole(inFile.radiance.enclosed)} zero texels enclosed${directionText(inFile)}`,
			`  loaded: ${radianceText(loaded)}, ${whole(loaded.radiance.enclosed)} zero texels enclosed in ${counted(map.holes.count, 'hole')}${directionText(loaded)}`,
			`  memory: ${shownBytes(memory.gpuBytes)} on the GPU, ${shownBytes(memory.engineBytes)} of engine memory and at most ${shownBytes(memory.hostBytes)} of JavaScript heap while it loads and measures`,
		);
	}
	for (const note of map.faults)
		lines.push(`  fault${note.code ? ` ${note.code}` : ''}: ${note.message}`);
	for (const note of map.warnings) lines.push(`  warning ${note.code}: ${note.message}`);
	if (map.holes.listed.length > 0) {
		lines.push(
			`  holes, worst first: ${map.holes.listed.length} of ${whole(map.holes.count)}${map.holes.more > 0 ? `, and ${whole(map.holes.more)} more not listed` : ''}${report.models.length === 0 ? '; give --mesh to find those that a mesh samples' : ''}`,
		);
		for (const hole of map.holes.listed)
			lines.push(
				`    ${holeText(hole)}${hole.samples > 0 ? `; ${counted(hole.samples, 'sample')} from ${hole.nodes.join(', ')}` : ''}`,
			);
	}
	const set = `TEXCOORD_${report.uv}`;
	for (const model of report.models) {
		if (model.error) {
			lines.push(`${shownPath(model.path)}: ${model.error}`);
			continue;
		}
		const t = model.totals;
		lines.push(
			`${shownPath(model.path)}: ${set}, ${counted(model.nodes.length, 'node')}, ${whole(t.samples)} samples: ${percent(share(t.zero, t.samples))} exactly zero, ${percent(share(t.nearBlack, t.samples))} near-black; of ${whole(t.judged)} with a direction, ${percent(share(t.below, t.judged))} below the surface and ${percent(share(t.belowHalf, t.judged))} below -0.5; ${whole(t.outside)} outside 0 to 1`,
		);
		if (model.fallbackMeshes.length > 0)
			lines.push(
				`  W1443: ${model.fallbackMeshes.join(', ')} ${model.fallbackMeshes.length === 1 ? 'has' : 'have'} no ${set} and ${model.fallbackMeshes.length === 1 ? 'reads' : 'read'} TEXCOORD_0 in its place, as the engine does`,
			);
		if (model.missingMeshes.length > 0)
			lines.push(
				`  W1443: ${model.missingMeshes.join(', ')} ${model.missingMeshes.length === 1 ? 'has' : 'have'} no ${set}${report.uv === 1 ? ' and no TEXCOORD_0' : ''}, so the light map has no place there`,
			);
		for (const group of model.leftOut)
			lines.push(
				`  left out: ${counted(group.nodes, 'node')} that ${group.nodes === 1 ? 'names' : 'name'} ${group.draws ? `light map ${indexText(group.index)}, not ${report.mapIndex}` : `index ${indexText(group.index)}, which draws no map`}: ${group.names.join(', ')}${group.nodes > group.names.length ? `, and ${whole(group.nodes - group.names.length)} more` : ''}`,
			);
		for (const node of model.nodes) {
			const { placement } = node;
			const placed =
				placement.source === 'NEEDLE_components'
					? `NEEDLE_components light map ${placement.index}, scale ${shownPair(placement.repeat)}, offset ${shownPair(placement.offset)}`
					: `the options' scale ${shownPair(placement.repeat)}, offset ${shownPair(placement.offset)}`;
			const marks = [
				node.hidden && 'hidden',
				node.copies > 1 && `${whole(node.copies)} copies`,
				node.normalMap && 'normal map',
			].filter(Boolean);
			lines.push(
				`  ${node.name} (mesh ${node.mesh}${marks.length > 0 ? `, ${marks.join(', ')}` : ''}): placed by ${placed}; ${whole(node.samples)} samples of ${counted(node.triangles, 'triangle')}`,
			);
			const parts = [
				`${percent(node.zeroShare)} exactly zero (${whole(node.zero)})`,
				`${percent(node.nearBlackShare)} near-black (${whole(node.nearBlack)})${node.leastLength === null ? '' : `, whose least direction length is ${figure(node.leastLength)}`}`,
			];
			if (node.judged > 0)
				parts.push(
					`${percent(node.belowShare)} below the surface (${whole(node.below)}), ${percent(node.belowHalfShare)} below -0.5 (${whole(node.belowHalf)}), ${whole(node.short)} shorter than ${SHORT_DIRECTION} of a unit vector, ${whole(node.turned)} turned by the guard`,
				);
			if (node.outside > 0 || node.outsideTriangles > 0)
				parts.push(
					`${whole(node.outside)} outside 0 to 1, from ${counted(node.outsideTriangles, 'triangle')} with a corner outside`,
				);
			if (node.withoutNormals > 0)
				parts.push(`${whole(node.withoutNormals)} without a normal, whose direction is not judged`);
			lines.push(`    ${parts.join('; ')}`);
			if (node.holesTouched > 0)
				lines.push(
					`    samples ${counted(node.holesTouched, 'hole')}: ${node.holes.map((touch) => `hole ${touch.hole} (${counted(touch.samples, 'sample')})`).join(', ')}${node.holesTouched > node.holes.length ? `, and ${whole(node.holesTouched - node.holes.length)} more` : ''}`,
				);
			for (const reason of node.fails) lines.push(`    fails: ${reason}`);
		}
	}
	if (report.models.length > 0)
		lines.push(
			'The shares count texels of the map, not area on the screen. The direction is in world space: the cosines assume that the sketch places each model as the bake did.',
		);
	lines.push(
		report.pass
			? `passes: no fault, and no node over the threshold of ${exactPercent(report.threshold)}`
			: `fails: ${report.failures.length === 1 ? report.failures[0] : `${counted(report.failures.length, 'failure')}:\n  ${report.failures.join('\n  ')}`}`,
	);
	return lines;
}

/**
 * Runs the command, and returns its exit code.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export async function run(args) {
	const parsed = parseLightmapReportArgs(args);
	if (parsed.help) {
		console.log(HELP);
		return 0;
	}
	const result = await lightmapReport(parsed);
	console.log(lightmapReportLines(result).join('\n'));
	if (parsed.report) {
		mkdirSync(dirname(parsed.report), { recursive: true });
		writeFileSync(parsed.report, `${JSON.stringify(result, null, '\t')}\n`);
		console.log(`report written to ${shownPath(parsed.report)}`);
	}
	return result.pass ? 0 : 1;
}
