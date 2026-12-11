// null3d assets lightmap encode: turns a linear radiance EXR, and an optional direction, into the
// engine's version 2 light map. The model's light map coordinates give the chart mask, so texels
// outside a chart stay exactly zero and the loader's padding fills the gutter. The atlas is
// normalised once: the chosen percentile of each texel's brightest channel maps to the target, and
// the scale that the file carries gives the EXR's linear value back. Every covered texel keeps at
// least the light of sRGB byte 8, above the engine's near-black line.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readArguments, UsageError } from '../args.js';
import { counted, shownPath } from '../text.js';
import { lightmapEncode } from './formats.js';
import {
	bytesText,
	chartMesh,
	extension,
	line,
	modelMesh,
	numberOption,
	readDirectionTool,
	recordedName,
	sha256,
	skippedText,
	stem,
	uvSet,
	writeLightMap,
} from './lightmap.js';
import { GENERATOR, glTFIO, readModelToInspect } from './pipeline.js';
import { uniqueUvFaults } from './uv-overlap.js';

const OPTIONS = /** @type {const} */ ({
	direction: { type: 'string' },
	'direction-axis': { type: 'string' },
	gltf: { type: 'string' },
	'page-mask': { type: 'string', multiple: true },
	uv: { type: 'string', default: '1' },
	encoding: { type: 'string', default: 'rgb8' },
	percentile: { type: 'string', default: '99.9' },
	target: { type: 'string', default: '0.9' },
	'min-radiance': { type: 'string', default: '0' },
	'require-unique-uvs': { type: 'boolean', default: false },
	scale: { type: 'string' },
	'radiance-file': { type: 'string' },
	'direction-file': { type: 'string' },
	include: { type: 'string', multiple: true },
	help: { type: 'boolean', short: 'h', default: false },
});

export const HELP = `Usage: bunx @null3d/cli assets lightmap encode <radiance.exr> <output.json> --gltf <model> [options]

Makes a version 2 light map from a linear radiance EXR. The EXR must hold scene-linear radiance:
its values are taken as linear light, so a display-encoded file, such as a PNG-like sRGB save,
encodes every texel too dark. The model's light map coordinates give the chart mask, so texels
outside a chart stay zero and the loader's padding fills the gutter. Every visible node that
carries the chosen set contributes to the mask; give --include to restrict it to the named scene
nodes, so a chart that the game does not target stays out of the mask, the percentile and the zero
fill. The atlas is normalised once:
the percentile of each texel's brightest channel maps to the target, and the file's scale gives the
EXR's value back when the engine multiplies it. When the percentile's mapping would leave the
atlas's peak above 1, the peak sets the scale instead, and the percentile then maps below the
target. An atlas with no lit texel takes the floor as its scale, so its file decodes to the floor.
Every covered texel keeps at least the light of sRGB byte 8, above the engine's near-black line, or
the --min-radiance floor when that is higher. A floor at or above the atlas's brightest texel is
refused, because it would flatten every texel to one value.

A physical map with a caustic tail takes an explicit scale from the body of the map, so the typical
light keeps the byte range and the caustic clips. The atlas's peak bounds the percentile's scale, so
a robust percentile does not escape the tail.

The output is a metadata file, a radiance payload and, with a direction, a direction payload. The
tool writes payload names beside the metadata and records the source files' SHA-256 under extras.
The metadata records the file's effective floor as minRadiance, in the decoded units that the
loader's lightMapMinRadiance takes.

A page that several models share masks from every chart owner: give --page-mask once for each
model, and the atlas keeps a texel only where one of their charts covers it. The occluder scene
stays separate for assets lightmap direction.

Options:
  --gltf <model>            The .glb or .gltf model whose light map coordinates mask the atlas
  --page-mask <model>       A model whose meshes are chart owners on a shared page; give it once
                            for each model. It replaces --gltf as the mask, and --gltf may be left out
  --include <node>          Only the named scene nodes contribute to the chart mask; repeat it
  --min-radiance <linear>   The least light that a covered texel decodes to, in linear light after
                            the file's scale, above 0 (0, which leaves the near-black floor)
  --require-unique-uvs      Refuse a page whose charts overlap or have no area
  --direction <file>        A direction EXR, or the metadata file that assets lightmap direction wrote
  --direction-axis <frame>  y-up or z-up: the frame that a direction EXR's axes use (required with an EXR)
  --uv <0|1>                The set of coordinates that the bake placed the map on (1)
  --encoding <encoding>     rgb8, three sRGB bytes for each texel, or rgba16float, four half floats (rgb8)
  --percentile <percent>    The percentile of the atlas's brightest channel that maps to --target (99.9)
  --target <value>          The normalised value that the percentile maps to, above 0 and at most 1 (0.9)
  --scale <value>           The factor that a decoded value multiplies by to give the EXR's value,
                            in place of the percentile and peak bound
  --radiance-file <name>    The radiance payload's name, beside the metadata (<output>-radiance.bin)
  --direction-file <name>   The direction payload's name, beside the metadata (<output>-direction.bin)`;

/**
 * The arguments that `args` gives the command.
 *
 * @param {readonly string[]} args
 */
export function parseEncodeArgs(args) {
	const { values, positionals } = readArguments(args, OPTIONS, true);
	if (values.help)
		return {
			help: true,
			radiance: '',
			output: '',
			gltf: undefined,
			pageMasks: /** @type {string[]} */ ([]),
			uv: /** @type {0 | 1} */ (0),
			encoding: /** @type {'rgb8' | 'rgba16float'} */ ('rgb8'),
			percentile: 0,
			target: 0,
			minRadiance: 0,
			requireUnique: false,
			scale: undefined,
			direction: undefined,
			axis: undefined,
			radianceFile: undefined,
			directionFile: undefined,
			include: [],
		};
	if (positionals.length !== 2)
		throw new UsageError(
			`it takes a radiance .exr file and an output .json file, not ${counted(positionals.length, 'argument')}`,
		);
	const radiance = resolve(/** @type {string} */ (positionals[0]));
	const output = resolve(/** @type {string} */ (positionals[1]));
	if (extension(radiance) !== '.exr')
		throw new UsageError(`its radiance must be an .exr file, not ${shownPath(radiance)}`);
	if (extension(output) !== '.json')
		throw new UsageError(`its output must be a .json file, not ${shownPath(output)}`);
	const pageMasks = (values['page-mask'] ?? []).map((mask) => resolve(mask));
	const gltf = values.gltf ? resolve(values.gltf) : undefined;
	if (!gltf && pageMasks.length === 0)
		throw new UsageError(
			'it needs --gltf <model> or --page-mask <model>, which gives the chart mask',
		);
	const include = values.include ?? [];
	if (include.length > 0 && pageMasks.length > 0)
		throw new UsageError(
			'--include takes --gltf, not --page-mask: the page masks select the models',
		);
	const encoding = values.encoding;
	if (encoding !== 'rgb8' && encoding !== 'rgba16float')
		throw new UsageError(`--encoding takes rgb8 or rgba16float, not "${encoding}"`);
	const percentile = numberOption(values.percentile, '--percentile', 0, 100);
	const target = numberOption(values.target, '--target', 1e-6, 1);
	const minRadiance = numberOption(values['min-radiance'], '--min-radiance', 0, Number.MAX_VALUE);
	let scale;
	if (values.scale !== undefined) {
		scale = Number(values.scale);
		if (!Number.isFinite(scale) || scale <= 0)
			throw new UsageError(`--scale takes a finite number above 0, not "${values.scale}"`);
	}
	const direction = values.direction ? resolve(values.direction) : undefined;
	const axis = values['direction-axis'];
	if (axis !== undefined && axis !== 'y-up' && axis !== 'z-up')
		throw new UsageError(`--direction-axis takes y-up or z-up, not "${axis}"`);
	return {
		help: false,
		radiance,
		output,
		gltf,
		pageMasks,
		uv: uvSet(values.uv),
		encoding: /** @type {'rgb8' | 'rgba16float'} */ (encoding),
		percentile,
		target,
		minRadiance,
		requireUnique: values['require-unique-uvs'],
		scale,
		direction,
		axis: /** @type {'y-up' | 'z-up' | undefined} */ (axis),
		radianceFile: values['radiance-file'],
		directionFile: values['direction-file'],
		include,
	};
}

/**
 * Combines the masks of several models into one page: every chart owner contributes its vertices
 * and triangles, and each model's indices move past the vertices before it, so a shared page masks
 * from all of them.
 *
 * @param {(import('./formats.js').LightMapMesh & { skipped: string[] })[]} pieces
 * @returns {import('./formats.js').LightMapMesh & { skipped: string[] }}
 */
function combinedMask(pieces) {
	const positions = [];
	const normals = [];
	const uvs = [];
	const indices = [];
	const skipped = [];
	let base = 0;
	for (const piece of pieces) {
		for (const value of piece.positions) positions.push(value);
		for (const value of piece.normals) normals.push(value);
		for (const value of piece.uvs) uvs.push(value);
		for (const index of piece.indices) indices.push(base + index);
		base += piece.positions.length / 3;
		for (const name of piece.skipped) skipped.push(name);
	}
	if (indices.length === 0)
		throw new UsageError('the page masks draw no triangle with the light map coordinates');
	return {
		positions: Float32Array.from(positions),
		normals: Float32Array.from(normals),
		uvs: Float32Array.from(uvs),
		indices: Uint32Array.from(indices),
		skipped,
	};
}

/**
 * The clause that says how the percentile maps, or which bound set the scale. The value is the one
 * the payload stores: a percentile below the floor is lifted to it first. An atlas whose peak is 0
 * holds no lit texel.
 *
 * @param {{ percentile: number, floor: number, scale: number, peak: number }} result
 * @param {number} target
 * @param {number} percentile
 */
export function mappingText(result, target, percentile) {
	// The percentile's texels may be lifted to the floor before they are written, so the printed
	// value is the one the payload stores, not the pre-lift normalised value. The lift applies even
	// when the percentile drove the scale: the scale keeps the target mapping, but the floor lifts
	// every texel below it.
	const targetScale = result.percentile / target;
	const stored = Math.max(result.percentile, result.floor) / result.scale;
	const drove = targetScale >= result.peak && targetScale >= result.floor;
	const scaleSetter =
		result.floor > result.peak && result.floor > targetScale ? 'the floor' : 'the peak';
	const lifted = result.percentile < result.floor;
	if (result.peak === 0)
		return `the covered atlas holds no lit texel, so the floor at ${result.floor.toPrecision(4)} linear set the scale`;
	const at = `the ${percentile} percentile at ${result.percentile.toPrecision(4)}`;
	const storedText = `${lifted ? 'is lifted to the floor and maps to' : 'maps to'} ${Number(stored.toPrecision(4))}`;
	if (drove)
		return lifted ? `${at} ${storedText}, not the ${target} target` : `${at} maps to ${target}`;
	return `${scaleSetter} set the scale, so ${at} ${storedText}, not the ${target} target`;
}

/**
 * Runs the command, and returns its exit code.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export async function run(args) {
	const parsed = parseEncodeArgs(args);
	if (parsed.help) {
		console.log(HELP);
		return 0;
	}
	const {
		radiance,
		output,
		gltf,
		pageMasks,
		uv,
		encoding,
		percentile,
		target,
		minRadiance,
		requireUnique,
		scale,
		direction,
		include,
	} = parsed;
	const start = performance.now();
	// A page mask given twice is one chart owner, not two: reading the file twice would make two
	// primitive objects that the uniqueness check then reports as overlapping.
	const masks = [...new Set(pageMasks)];
	const radianceBytes = new Uint8Array(readFileSync(radiance));
	let directionBytes;
	let rawDirection;
	let directionAxis = parsed.axis;
	if (direction !== undefined) {
		const kind = extension(direction);
		if (kind === '.json') {
			const tool = readDirectionTool(direction);
			directionBytes = tool.bytes;
			rawDirection = { width: tool.width, height: tool.height };
			directionAxis = 'y-up';
		} else if (kind === '.exr') {
			if (directionAxis === undefined)
				throw new UsageError(
					'a direction EXR does not name its axis frame: pass --direction-axis y-up or z-up',
				);
			directionBytes = new Uint8Array(readFileSync(direction));
		} else {
			throw new UsageError(
				`--direction takes an .exr file or the .json metadata that assets lightmap direction wrote, not ${shownPath(direction)}`,
			);
		}
	}
	const io = await glTFIO();
	const documents =
		masks.length > 0
			? await Promise.all(masks.map(async (mask) => readModelToInspect(io, mask)))
			: [await readModelToInspect(io, /** @type {string} */ (gltf))];
	const mesh =
		masks.length > 0
			? combinedMask(documents.map((doc) => modelMesh(doc, uv, { includeHidden: true, include })))
			: modelMesh(/** @type {import('@gltf-transform/core').Document} */ (documents[0]), uv, {
					includeHidden: true,
					include,
				});
	if (requireUnique) {
		// The check judges chart owners, not drawn copies or occluders: an instanced mesh is one
		// chart, and a primitive without the set is no chart at all.
		const faults = uniqueUvFaults(chartMesh(documents, uv, include));
		if (faults.overlapping > 0 || faults.collapsed > 0) {
			const problems = [
				faults.overlapping > 0 &&
					`${faults.overlapping} triangle${faults.overlapping === 1 ? '' : 's'} overlaps another`,
				faults.collapsed > 0 &&
					`${faults.collapsed} triangle${faults.collapsed === 1 ? '' : 's'} has no area`,
			].filter(Boolean);
			const pairs = faults.pairs
				.map(
					(pair) =>
						`triangles ${pair.a} and ${pair.b} share ${Number(pair.area.toPrecision(3))} of the unit square`,
				)
				.join('; ');
			const chartSource =
				masks.length > 0
					? `the page masks ${masks.map((mask) => shownPath(mask)).join(', ')}`
					: shownPath(/** @type {string} */ (gltf));
			console.error(
				`${chartSource}: the charts are not unique, so a face would sample another face's light: ${problems.join(', ')}${pairs ? `; ${pairs}${faults.pairsTotal > faults.pairs.length ? `, and ${faults.pairsTotal - faults.pairs.length} more pairs` : ''}` : ''}`,
			);
			return 1;
		}
	}
	let result;
	try {
		result = lightmapEncode(radianceBytes, directionBytes, mesh, {
			encoding,
			percentile,
			target,
			minRadiance,
			scale,
			directionAxis,
			rawDirection,
		});
	} catch (error) {
		console.error(
			`${shownPath(radiance)}: ${error instanceof Error ? error.message : String(error)}`,
		);
		return 1;
	}
	const stemName = stem(output);
	const radianceName = parsed.radianceFile ?? `${stemName}-radiance.bin`;
	const directionName = parsed.directionFile ?? `${stemName}-direction.bin`;
	/** @type {Record<string, unknown>} */
	const records = {
		radiance: {
			file: recordedName(radiance),
			sha256: sha256(radianceBytes),
		},
	};
	if (gltf !== undefined)
		records.gltf = {
			file: recordedName(gltf),
			sha256: sha256(readFileSync(gltf)),
		};
	if (masks.length > 0)
		records.pageMask = masks.map((mask) => ({
			file: recordedName(mask),
			sha256: sha256(readFileSync(mask)),
		}));
	if (direction !== undefined)
		records.direction = {
			file: recordedName(direction),
			sha256: sha256(readFileSync(direction)),
		};
	/** @type {Record<string, unknown>} */
	const metadata = {
		format: 'null3d.baked-light',
		version: 2,
		kind: 'light-map',
		width: result.width,
		height: result.height,
		encoding,
		scale: result.scale,
		minRadiance: result.floor,
	};
	if (result.directionWidth > 0) {
		metadata.directionWidth = result.directionWidth;
		metadata.directionHeight = result.directionHeight;
	}
	metadata.radianceFile = radianceName;
	if (result.directionWidth > 0) metadata.directionFile = directionName;
	metadata.generator = `${GENERATOR} lightmap encode`;
	metadata.extras = { sources: records };
	writeLightMap(
		output,
		metadata,
		result.radiance,
		result.directionWidth > 0 ? result.direction : undefined,
		radianceName,
		directionName,
	);
	const seconds = ((performance.now() - start) / 1000).toFixed(1);
	line(`${shownPath(radiance)} to ${shownPath(output)}, in ${seconds} s`);
	const mapping =
		scale === undefined
			? mappingText(result, target, percentile)
			: "the explicit scale sets the EXR's units";
	line(
		`  radiance: ${result.width} x ${result.height} texels, ${encoding}, scale ${result.scale.toPrecision(6)}, floor ${result.floor.toPrecision(4)} linear; ${mapping}`,
	);
	line(
		result.directionWidth > 0
			? `  direction: ${result.directionWidth} x ${result.directionHeight} texels`
			: '  direction: none',
	);
	line(
		`  files: ${shownPath(output)}, ${bytesText(result.radiance)} radiance${
			result.directionWidth > 0 ? ` and ${bytesText(result.direction)} direction` : ''
		}${skippedText(mesh.skipped)}`,
	);
	return 0;
}
