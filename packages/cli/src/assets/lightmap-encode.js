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

const OPTIONS = /** @type {const} */ ({
	direction: { type: 'string' },
	'direction-axis': { type: 'string' },
	gltf: { type: 'string' },
	uv: { type: 'string', default: '1' },
	encoding: { type: 'string', default: 'rgb8' },
	percentile: { type: 'string', default: '99.9' },
	target: { type: 'string', default: '0.9' },
	'radiance-file': { type: 'string' },
	'direction-file': { type: 'string' },
	help: { type: 'boolean', short: 'h', default: false },
});

export const HELP = `Usage: bunx @null3d/cli assets lightmap encode <radiance.exr> <output.json> --gltf <model> [options]

Makes a version 2 light map from a linear radiance EXR. The model's light map coordinates give the
chart mask, so texels outside a chart stay zero and the loader's padding fills the gutter. The
atlas is normalised once: the percentile of each texel's brightest channel maps to the target, and
the file's scale gives the EXR's value back when the engine multiplies it. Every covered texel keeps
at least the light of sRGB byte 8, above the engine's near-black line.

The output is a metadata file, a radiance payload and, with a direction, a direction payload. The
tool writes payload names beside the metadata and records the source files' SHA-256 under extras.

Options:
  --gltf <model>            The .glb or .gltf model whose light map coordinates mask the atlas
  --direction <file>        A direction EXR, or the metadata file that assets lightmap direction wrote
  --direction-axis <frame>  y-up or z-up: the frame that a direction EXR's axes use (required with an EXR)
  --uv <0|1>                The set of coordinates that the bake placed the map on (1)
  --encoding <encoding>     rgb8, three sRGB bytes for each texel, or rgba16float, four half floats (rgb8)
  --percentile <percent>    The percentile of the atlas's brightest channel that maps to --target (99.9)
  --target <value>          The normalised value that the percentile maps to, above 0 and at most 1 (0.9)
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
			gltf: '',
			uv: /** @type {0 | 1} */ (0),
			encoding: /** @type {'rgb8' | 'rgba16float'} */ ('rgb8'),
			percentile: 0,
			target: 0,
			direction: undefined,
			axis: undefined,
			radianceFile: undefined,
			directionFile: undefined,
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
	const gltf = values.gltf;
	if (!gltf) throw new UsageError('it needs --gltf <model>, which gives the chart mask');
	const encoding = values.encoding;
	if (encoding !== 'rgb8' && encoding !== 'rgba16float')
		throw new UsageError(`--encoding takes rgb8 or rgba16float, not "${encoding}"`);
	const percentile = numberOption(values.percentile, '--percentile', 0, 100);
	const target = numberOption(values.target, '--target', 1e-6, 1);
	const direction = values.direction ? resolve(values.direction) : undefined;
	const axis = values['direction-axis'];
	if (axis !== undefined && axis !== 'y-up' && axis !== 'z-up')
		throw new UsageError(`--direction-axis takes y-up or z-up, not "${axis}"`);
	return {
		help: false,
		radiance,
		output,
		gltf: resolve(gltf),
		uv: uvSet(values.uv),
		encoding: /** @type {'rgb8' | 'rgba16float'} */ (encoding),
		percentile,
		target,
		direction,
		axis: /** @type {'y-up' | 'z-up' | undefined} */ (axis),
		radianceFile: values['radiance-file'],
		directionFile: values['direction-file'],
	};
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
	const { radiance, output, gltf, uv, encoding, percentile, target, direction } = parsed;
	const start = performance.now();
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
	const doc = await readModelToInspect(io, gltf);
	const mesh = modelMesh(doc, uv);
	let result;
	try {
		result = lightmapEncode(radianceBytes, directionBytes, mesh, {
			encoding,
			percentile,
			target,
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
	/** @type {Record<string, { file: string, sha256: string }>} */
	const records = {
		radiance: {
			file: recordedName(radiance),
			sha256: sha256(radianceBytes),
		},
		gltf: {
			file: recordedName(gltf),
			sha256: sha256(readFileSync(gltf)),
		},
	};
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
	line(
		`  radiance: ${result.width} x ${result.height} texels, ${encoding}, scale ${result.scale.toPrecision(6)}; the ${percentile} percentile at ${result.percentile.toPrecision(4)} maps to ${target}`,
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
