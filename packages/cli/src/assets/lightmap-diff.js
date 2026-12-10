// null3d assets lightmap-diff: compares two light maps as the engine's loader reads them, so a
// re-bake can be reviewed without a renderer. It prints each map's sizes, encoding, payload bytes,
// and zero and near-black shares; the radiance texels that changed, with their signed mean change,
// so a page that got darker or lighter shows; and the direction texels that turned, or became or
// stopped being zero, with each map's direction length range. Nothing is written but the report.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
	DEFAULT_LIGHT_MAP_PADDING,
	DIRECTION_UNIT,
	directionDiff,
	radianceDiff,
} from '@null3d/baked-light/stats';
import { readArguments, UsageError } from '../args.js';
import { counted, shownPath, whole } from '../text.js';
import { figure, mapOptions, readMap, significantPercent } from './light-map-file.js';

/** @import { DirectionDiff, RadianceDiff } from '@null3d/baked-light/stats' */
/** @import { MapNote, MapReport, ReadMap } from './light-map-file.js' */

/** The default radiance threshold, in steps of the sRGB curve. */
const THRESHOLD_STEPS = '0.5';

/** The default direction threshold, in degrees. */
const THRESHOLD_DEGREES = '5';

const OPTIONS = /** @type {const} */ ({
	threshold: { type: 'string', default: THRESHOLD_STEPS },
	angle: { type: 'string', default: THRESHOLD_DEGREES },
	'min-radiance': { type: 'string' },
	padding: { type: 'string', default: String(DEFAULT_LIGHT_MAP_PADDING) },
	root: { type: 'string' },
	report: { type: 'string' },
	help: { type: 'boolean', short: 'h', default: false },
});

export const HELP = `Usage: bunx @null3d/cli assets lightmap-diff <old.json> <new.json> [options]

Compares two light maps in the engine's baked-light format, each read as assets.loadLightMap
reads it, so a re-bake can be reviewed without a renderer. For each map it prints the sizes, the
encoding, the scale, the bytes of each payload, the shares of radiance texels that are exactly
zero and near-black, and the direction's length range as a share of a unit vector.

The maps compare as the engine draws them, on the old map's grid. Each map's radiance is its
level after the load's padding, in linear light times its file's scale, so two encodings and two
scales compare. When the new map has another size, it is read through the bilinear filter at the
old map's texel centers, after its padding, and the report says so. The texels that a lit texel
of either file overlaps compare; a texel that both files leave black is gutter, and does not. A
small hole that the padding fills reads as its fill, as it draws: each map's zero share and
W1440 still count it.

A radiance texel changed when one of its channels moved by more than --threshold steps of the
sRGB curve, after each channel is decoded to linear light and multiplied by its file's scale.
The steps are steps of the curve at the larger of the two maps' scales, so one byte of the coarser
map is one step at every scale, and the curve goes on above 1 for a half-float or a scaled map.
Steps read alike near black and in the light, where linear light would not: a texel that goes
from byte 6 to 0 moves by about 0.002 in linear light, and by six steps. The default, half a
step, counts any change of a byte of the coarser map, and leaves out the rounding of a re-encode
between rgb8 and rgba16float, which moves a channel by less than half a step. A texel with a
channel that is not finite does not compare, and the report gives each map's count. For the
radiance it prints the compared texels, those that changed, how many got darker and how many
lighter, and the mean signed change in linear light, over the changed texels and over every
compared texel. Below 0 the page got darker.

The directions compare as their files hold them, on the old direction file's grid, over the
texels that a lit radiance texel of either file overlaps. The load's padding fills a zero-length
texel with a neighbor's direction, so the files keep the texels that became or stopped being
zero. A direction of another size is read through the bilinear filter at the old file's texel
centers, and the report says so; a zero texel in the blend shortens it, and leaves its direction
as it is. A direction texel changed when it turned by more than --angle degrees, or became or
stopped being zero. The rounding of a direction's bytes turns it by less than half a degree, so
two roundings of one direction differ by less than a degree; the default of ${THRESHOLD_DEGREES} degrees leaves
them out.

It exits with 1 when a map cannot be read: the engine refuses it, or a page cannot be read. Each
map's faults and warnings are printed, and they do not change the exit code.

Options:
  --threshold <steps>     The steps of the sRGB curve that a radiance channel must pass to count as
                          changed (${THRESHOLD_STEPS})
  --angle <degrees>       The turn that a direction must pass to count as changed, in degrees
                          (${THRESHOLD_DEGREES})
  --min-radiance <linear> The near-black line, in linear light after the file's scale (midway
                          between the decodes of sRGB bytes 7 and 8)
  --padding <texels>      The load's padding, as assets.loadLightMap takes it (${DEFAULT_LIGHT_MAP_PADDING})
  --root <folder>         The folder that stands for the site's root; it must hold both maps.
                          Without it, a page named from the root, such as /light/page.bin, fails,
                          and any other name is read from its map's folder on disk, where a name
                          that climbs above the site's root cannot be detected
  --report <file.json>    Also write the report as a JSON file`;

/**
 * @typedef {object} LightmapDiffArgs
 * @property {string} old
 * @property {string} new
 * @property {number} thresholdSteps
 * @property {number} angle
 * @property {number} minRadiance
 * @property {number} padding
 * @property {string} [root]
 * @property {string} [report]
 * @property {boolean} help
 */

/**
 * The arguments that `args` gives the command.
 *
 * @param {readonly string[]} args
 * @returns {LightmapDiffArgs}
 */
export function parseLightmapDiffArgs(args) {
	const { values, positionals } = readArguments(args, OPTIONS, true);
	if (values.help)
		return {
			old: '',
			new: '',
			thresholdSteps: Number(THRESHOLD_STEPS),
			angle: Number(THRESHOLD_DEGREES),
			minRadiance: 0,
			padding: DEFAULT_LIGHT_MAP_PADDING,
			help: true,
		};
	if (positionals.length !== 2)
		throw new UsageError(
			`it takes two light maps' metadata files, the old and the new, not ${counted(positionals.length, 'argument')}`,
		);
	for (const map of positionals)
		if (!/\.json$/i.test(map))
			throw new UsageError(`it compares light maps' .json metadata files, not "${map}"`);
	const thresholdSteps = finite(values.threshold, '--threshold', 'steps of the sRGB curve');
	const angle = finite(values.angle, '--angle', 'degrees');
	const [old, next] = positionals.map((map) => resolve(map));
	return {
		old: /** @type {string} */ (old),
		new: /** @type {string} */ (next),
		thresholdSteps,
		angle,
		...mapOptions(values, [/** @type {string} */ (old), /** @type {string} */ (next)]),
		help: false,
	};
}

/**
 * A finite number of 0 or more, or a UsageError that names the option and its unit.
 *
 * @param {string} text
 * @param {string} option
 * @param {string} unit
 */
function finite(text, option, unit) {
	const value = Number(text);
	if (text.trim() === '' || !(value >= 0 && value < Infinity))
		throw new UsageError(`${option} takes ${unit}, a finite number of 0 or more, not "${text}"`);
	return value;
}

/**
 * One map of the diff, as the report gives it.
 *
 * @typedef {object} DiffMap
 * @property {string} path
 * @property {MapReport['file']} file The metadata, or null for a file that the engine refuses.
 * @property {number | null} radianceBytes The radiance file's bytes, or null when it was not read.
 * @property {number | null} directionBytes The direction file's bytes, or null without one.
 * @property {[number, number] | null} directionLevel The sides of the direction level that the
 *   load makes, or null without a direction.
 * @property {number | null} zeroShare The share of the radiance file's texels that are exactly
 *   zero, or null when it was not read.
 * @property {number | null} nearBlackShare The share that are near-black.
 * @property {number | null} nonFinite The texels with a channel that is not finite, or null when it
 *   was not read.
 * @property {{ min: number, max: number } | null} directionLength The direction file's shortest
 *   and longest length, as a share of a unit vector, without the zero-length texels; null without
 *   a direction, or when every texel is zero.
 * @property {MapNote[]} faults
 * @property {MapNote[]} warnings
 */

/**
 * @typedef {object} LightmapDiffReport
 * @property {DiffMap} old
 * @property {DiffMap} new
 * @property {number} padding
 * @property {number} minRadiance
 * @property {number} thresholdSteps
 * @property {number} angle
 * @property {RadianceDiff | null} radiance How the radiance changed, or null when a map was not
 *   read.
 * @property {DirectionDiff | null} direction How the direction changed, or null when a map was not
 *   read or has no direction.
 * @property {boolean} pass False when a map could not be read.
 */

/**
 * One map of the diff, from what `readMap` read.
 *
 * @param {ReadMap} read
 * @returns {DiffMap}
 */
function diffMap(read) {
	const { report } = read;
	const figures = report.figures?.file;
	const direction = figures?.direction;
	return {
		path: report.path,
		file: report.file,
		radianceBytes: read.payloadBytes?.radiance ?? null,
		directionBytes: read.payloadBytes?.direction ?? null,
		directionLevel: report.directionLevel,
		zeroShare: figures ? figures.radiance.zeroShare : null,
		nearBlackShare: figures ? figures.radiance.nearBlackShare : null,
		nonFinite: figures ? figures.radiance.nonFinite : null,
		directionLength:
			direction && direction.zero < direction.texels
				? {
						min: direction.lengthMin / DIRECTION_UNIT,
						max: direction.lengthMax / DIRECTION_UNIT,
					}
				: null,
		faults: report.faults,
		warnings: report.warnings,
	};
}

/**
 * Compares two light maps.
 *
 * @param {LightmapDiffArgs} args
 * @returns {LightmapDiffReport}
 */
export function lightmapDiff(args) {
	const old = readMap(args.old, args.padding, args.minRadiance, args.root);
	const next = readMap(args.new, args.padding, args.minRadiance, args.root);
	const radiance =
		old.fileRadiance && next.fileRadiance && old.radiance && next.radiance
			? radianceDiff(
					{ file: old.fileRadiance, loaded: old.radiance },
					{ file: next.fileRadiance, loaded: next.radiance },
					args.thresholdSteps,
				)
			: null;
	const direction =
		old.fileRadiance && next.fileRadiance && old.fileDirection && next.fileDirection
			? directionDiff(
					{ direction: old.fileDirection, radiance: old.fileRadiance },
					{ direction: next.fileDirection, radiance: next.fileRadiance },
					args.angle,
				)
			: null;
	return {
		old: diffMap(old),
		new: diffMap(next),
		padding: args.padding,
		minRadiance: args.minRadiance,
		thresholdSteps: args.thresholdSteps,
		angle: args.angle,
		radiance,
		direction,
		pass: radiance !== null,
	};
}

/**
 * A signed linear change, with its sign.
 *
 * @param {number} value
 */
const signed = (value) => (value > 0 ? `+${figure(value)}` : figure(value));

/**
 * The lines that print one map of the diff.
 *
 * @param {'old' | 'new'} name
 * @param {DiffMap} map
 * @returns {string[]}
 */
function mapLines(name, map) {
	const { file } = map;
	if (!file || map.radianceBytes === null) {
		const lines = [`${name} ${shownPath(map.path)}: not read`];
		for (const note of map.faults)
			lines.push(`  fault${note.code ? ` ${note.code}` : ''}: ${note.message}`);
		return lines;
	}
	const direction =
		file.directionFile && map.directionBytes !== null
			? `, direction ${file.directionWidth} x ${file.directionHeight} of ${whole(map.directionBytes)} bytes${map.directionLevel ? ` (loaded at ${map.directionLevel[0]} x ${map.directionLevel[1]})` : ''}`
			: ', no direction';
	const lines = [
		`${name} ${shownPath(map.path)}: ${file.encoding} ${file.width} x ${file.height} of ${whole(map.radianceBytes)} bytes, scale ${file.scale}${direction}`,
		`  ${significantPercent(map.zeroShare ?? 0)} of ${whole(file.width * file.height)} radiance texels exactly zero, ${significantPercent(map.nearBlackShare ?? 0)} near-black${map.directionLength ? `; direction lengths ${figure(map.directionLength.min)} to ${figure(map.directionLength.max)} of a unit vector` : ''}`,
	];
	if (map.nonFinite) lines.push(`  ${whole(map.nonFinite)} of its radiance texels are not finite`);
	for (const note of map.faults)
		lines.push(`  fault${note.code ? ` ${note.code}` : ''}: ${note.message}`);
	for (const note of map.warnings) lines.push(`  warning ${note.code}: ${note.message}`);
	return lines;
}

/**
 * The lines that print a diff.
 *
 * @param {LightmapDiffReport} report
 * @returns {string[]}
 */
export function lightmapDiffLines(report) {
	const lines = [
		...mapLines('old', report.old),
		...mapLines('new', report.new),
		`padding ${report.padding}, near-black below ${figure(report.minRadiance)} linear`,
	];
	const { radiance, direction } = report;
	if (!radiance) {
		lines.push('the maps do not compare: a map was not read');
		return lines;
	}
	const oldFile = /** @type {NonNullable<MapReport['file']>} */ (report.old.file);
	const newFile = /** @type {NonNullable<MapReport['file']>} */ (report.new.file);
	if (radiance.resampled)
		lines.push(
			`the new map's radiance is ${newFile.width} x ${newFile.height} and the old ${oldFile.width} x ${oldFile.height}: it is read at the old map's texel centers, after its padding. A hole that the padding fills reads as its fill, as it draws: each map's zero share and W1440 count still show it`,
		);
	lines.push(
		`radiance, a change past ${figure(report.thresholdSteps)} steps of the sRGB curve: ${significantPercent(radiance.changedShare)} of ${whole(radiance.compared)} compared texels changed (${whole(radiance.changed)}), ${whole(radiance.darker)} darker and ${whole(radiance.lighter)} lighter`,
		`  mean change in linear light: ${signed(radiance.meanChange)} over the changed texels, ${signed(radiance.comparedMeanChange)} over every compared texel`,
	);
	if (radiance.nonFinite.before > 0 || radiance.nonFinite.after > 0)
		lines.push(
			`  not finite, so not compared: ${whole(radiance.nonFinite.before)} texels of the old map and ${whole(radiance.nonFinite.after)} of the new`,
		);
	const oldHas = report.old.directionBytes !== null;
	const newHas = report.new.directionBytes !== null;
	if (!direction) {
		if (oldHas !== newHas)
			lines.push(
				`direction: only the ${oldHas ? 'old' : 'new'} map has one, so the directions do not compare`,
			);
		return lines;
	}
	if (direction.resampled)
		lines.push(
			`the new map's direction is ${newFile.directionWidth} x ${newFile.directionHeight} and the old ${oldFile.directionWidth} x ${oldFile.directionHeight}: it is read at the old direction's texel centers`,
		);
	lines.push(
		`direction, a turn past ${figure(report.angle)} degrees: ${significantPercent(direction.changedShare)} of ${whole(direction.compared)} compared texels changed (${whole(direction.changed)}), of which ${whole(direction.becameZero)} became zero and ${whole(direction.stoppedZero)} stopped being zero; the largest turn ${figure(direction.maxAngle)} degrees`,
	);
	return lines;
}

/**
 * Runs the command.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>} The exit code.
 */
export async function run(args) {
	const parsed = parseLightmapDiffArgs(args);
	if (parsed.help) {
		console.log(HELP);
		return 0;
	}
	const result = lightmapDiff(parsed);
	console.log(lightmapDiffLines(result).join('\n'));
	if (parsed.report) {
		mkdirSync(dirname(parsed.report), { recursive: true });
		writeFileSync(parsed.report, `${JSON.stringify(result, null, '\t')}\n`);
		console.log(`report written to ${shownPath(parsed.report)}`);
	}
	return result.pass ? 0 : 1;
}
