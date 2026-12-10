// null3d assets light-map-file: reads a light map's metadata and pages as the engine's loader does,
// parses the options that the light-map commands share, and gives the figures that their reports
// print. Nothing here writes a file.
import { readFileSync } from 'node:fs';
import { isAbsolute, parse, relative, resolve, sep } from 'node:path';
import {
	directionLevelSize,
	lightMapFindings,
	lightMapReport,
	lightMapShape,
	NEAR_BLACK_RADIANCE,
	payloadAddress,
	readLightMap,
	readLightMapPayloads,
	zeroRegions,
} from '@null3d/baked-light/stats';
import { UsageError } from '../args.js';
import { counted, whole } from '../text.js';
import { hasOwnAddress, lightMapText, pagePlace, shownPageName, withShownNames } from './audit.js';

/** @import { DirectionPayload, LightMapFile, LightMapReport, RadiancePayload, ZeroRegion } from '@null3d/baked-light/stats' */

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
 * @property {{ width: number, height: number, encoding: string, scale: number, directionWidth: number, directionHeight: number, radianceFile: string, directionFile: string | null, minRadiance: number | null } | null} file
 *   The metadata, or null for a file that the engine refuses. `minRadiance` is the floor that the
 *   encoder recorded, in linear light after the file's scale, or null when it recorded none. A
 *   page's name longer than a message shows, such as an inline page's, is cut to its start and its
 *   length.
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
/**
 * An error's message, or the value itself when it is not an error.
 *
 * @param {unknown} error
 */
export const reasonOf = (error) => (error instanceof Error ? error.message : String(error));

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
	const recordedFloor = file.metadata.minRadiance;
	report.file = {
		width: file.width,
		height: file.height,
		encoding: file.encoding,
		scale: file.scale,
		directionWidth: file.directionWidth,
		directionHeight: file.directionHeight,
		radianceFile: shownPageName(file.radianceFile),
		directionFile: file.directionFile === undefined ? null : shownPageName(file.directionFile),
		minRadiance:
			typeof recordedFloor === 'number' && Number.isFinite(recordedFloor) ? recordedFloor : null,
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

/** @param {number} length */
const steps = (length) => length.toFixed(1);

/** @param {number} value A radiance or a length, shown with three significant digits. */
export const figure = (value) => `${Number(value.toPrecision(3))}`;

/**
 * A share as a percentage, with three significant digits.
 *
 * @param {number} value
 */
export const significantPercent = (value) =>
	`${value === 0 ? '0' : Number((value * 100).toPrecision(3))}%`;
