// null3d assets lightmap direction: traces each texel's main light direction from a model's light
// map coordinates and the lights that reach it. It casts one shadow ray for each light at each
// covered texel, through the engine core's mesh tree, and sums the unit vectors toward the lights
// that reach the texel, weighed by luminance, the Lambert cosine, distance, the spot cone and the
// light's area. A light's range cuts its effect off, as the engine's live lights do; --no-range-cut
// reads every light as unbounded. The output is the metadata file that `assets lightmap encode`
// takes with --direction, and its raw payload.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { readArguments, UsageError } from '../args.js';
import { counted, shownPath } from '../text.js';
import { lightmapDirection } from './formats.js';
import {
	bytesText,
	DEFAULT_DIRECTION_SIZE,
	DIRECTION_FORMAT,
	DIRECTION_VERSION,
	directionStats,
	extension,
	lightList,
	line,
	modelLights,
	modelMesh,
	numberOption,
	recordedName,
	sha256,
	skippedText,
	stem,
	uvSet,
} from './lightmap.js';
import { GENERATOR, glTFIO, modelJson, readModelToInspect } from './pipeline.js';

const OPTIONS = /** @type {const} */ ({
	uv: { type: 'string', default: '1' },
	size: { type: 'string', default: String(DEFAULT_DIRECTION_SIZE) },
	lights: { type: 'string' },
	'lights-axis': { type: 'string' },
	'no-range-cut': { type: 'boolean', default: false },
	help: { type: 'boolean', short: 'h', default: false },
});

export const HELP = `Usage: bunx @null3d/cli assets lightmap direction <model.glb> <output.json> [options]

Traces each texel's main light direction from the model's light map coordinates and the lights that
reach it, through the renderer's own tree. The result feeds assets lightmap encode --direction.

With no --lights, the command reads the model's KHR_lights_punctual lights, placed by the nodes that
name them; a light's direction is its node's forward, which glTF defines as the node's -Z axis. With
--lights, it reads a small JSON file: { "lights": [...] }, with each light's place and direction in
the scene's frame, which is glTF's y-up frame unless --lights-axis names another. A light list may
name an area light, which glTF's extension has no type for. A z-up list is turned into the scene's
frame, as a direction EXR is with --direction-axis z-up.

The tool traces the model's bind pose. A light's range cuts its effect off, as the engine's live
lights do. A texel outside every chart, or with no light that reaches it, is zero.

The output is a metadata file and a payload beside it: three signed bytes for each texel, each axis
of the unit direction toward the light times 127, in the frame that glTF uses.

Options:
  --uv <0|1>       The set of coordinates that the bake placed the map on (1)
  --size <texels>  The direction map's width and height, from 1 to 4096 (${DEFAULT_DIRECTION_SIZE})
  --lights <file>  A light-list JSON file, in place of the model's KHR_lights_punctual lights
  --lights-axis <frame>  y-up or z-up: the frame that a --lights file's axes use (y-up)
  --no-range-cut   Ignores each light's range, so every light reaches as far as its falloff allows`;

/**
 * The arguments that `args` gives the command.
 *
 * @param {readonly string[]} args
 */
export function parseDirectionArgs(args) {
	const { values, positionals } = readArguments(args, OPTIONS, true);
	if (values.help)
		return {
			help: true,
			model: '',
			output: '',
			uv: /** @type {0 | 1} */ (0),
			size: DEFAULT_DIRECTION_SIZE,
			lights: undefined,
			lightsAxis: /** @type {'y-up' | 'z-up'} */ ('y-up'),
			rangeCut: true,
		};
	if (positionals.length !== 2)
		throw new UsageError(
			`it takes a model and an output .json file, not ${counted(positionals.length, 'argument')}`,
		);
	const model = resolve(/** @type {string} */ (positionals[0]));
	const output = resolve(/** @type {string} */ (positionals[1]));
	if (extension(model) !== '.glb' && extension(model) !== '.gltf')
		throw new UsageError(`its model must be a .glb or .gltf file, not ${shownPath(model)}`);
	if (extension(output) !== '.json')
		throw new UsageError(`its output must be a .json file, not ${shownPath(output)}`);
	const size = numberOption(values.size, '--size', 1, 4096);
	if (!Number.isInteger(size))
		throw new UsageError(`--size takes a whole number, not "${values.size}"`);
	const lights = values.lights ? resolve(/** @type {string} */ (values.lights)) : undefined;
	const axis = values['lights-axis'];
	if (axis !== undefined && axis !== 'y-up' && axis !== 'z-up')
		throw new UsageError(`--lights-axis takes y-up or z-up, not "${axis}"`);
	if (axis !== undefined && lights === undefined)
		throw new UsageError('--lights-axis takes --lights, which its frame describes');
	return {
		help: false,
		model,
		output,
		uv: uvSet(/** @type {string} */ (values.uv)),
		size: numberOption(/** @type {string} */ (values.size), '--size', 1, 4096),
		lights,
		lightsAxis: /** @type {'y-up' | 'z-up'} */ (axis ?? 'y-up'),
		rangeCut: !values['no-range-cut'],
	};
}

/**
 * A light of a z-up list turned into the scene's y-up frame: each place and direction takes the
 * axes [x, z, -y], as a direction EXR's z-up frame turns.
 *
 * @param {import('./formats.js').LightMapLight} light
 * @returns {import('./formats.js').LightMapLight}
 */
function zUpToScene(light) {
	return {
		...light,
		position: [light.position[0], light.position[2], -light.position[1]],
		direction: [light.direction[0], light.direction[2], -light.direction[1]],
	};
}

/**
 * Runs the command, and returns its exit code.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export async function run(args) {
	const parsed = parseDirectionArgs(args);
	if (parsed.help) {
		console.log(HELP);
		return 0;
	}
	const { model, output, uv, size, lights: lightsFile, lightsAxis, rangeCut } = parsed;
	const start = performance.now();
	const io = await glTFIO();
	const doc = await readModelToInspect(io, model);
	const mesh = modelMesh(doc, uv);
	const listed = lightsFile ? lightList(lightsFile) : modelLights(doc, modelJson(model));
	const lights = lightsAxis === 'z-up' ? listed.map(zUpToScene) : listed;
	if (lights.length === 0)
		throw new UsageError(
			lightsFile
				? `--lights ${shownPath(lightsFile)} names no light`
				: 'the model names no KHR_lights_punctual light; give a light list with --lights',
		);
	const traced = rangeCut ? lights : lights.map((light) => ({ ...light, range: 0 }));
	let bytes;
	try {
		bytes = lightmapDirection(mesh, traced, size, size);
	} catch (error) {
		console.error(`${shownPath(model)}: ${error instanceof Error ? error.message : String(error)}`);
		return 1;
	}
	const payloadName = `${stem(output)}.bin`;
	/** @type {Record<string, { file: string, sha256: string }>} */
	const records = {
		gltf: { file: recordedName(model), sha256: sha256(readFileSync(model)) },
	};
	if (lightsFile)
		records.lights = {
			file: recordedName(lightsFile),
			sha256: sha256(readFileSync(lightsFile)),
		};
	const metadata = {
		format: DIRECTION_FORMAT,
		version: DIRECTION_VERSION,
		width: size,
		height: size,
		axis: 'y-up',
		file: payloadName,
		generator: `${GENERATOR} lightmap direction`,
		extras: { sources: records, rangeCut, lights: lights.length, lightsAxis },
	};
	mkdirSync(dirname(output), { recursive: true });
	writeFileSync(resolve(dirname(output), payloadName), bytes);
	writeFileSync(output, `${JSON.stringify(metadata, null, '\t')}\n`);
	const stats = directionStats(bytes);
	const seconds = ((performance.now() - start) / 1000).toFixed(1);
	line(`${shownPath(model)} to ${shownPath(output)}, in ${seconds} s`);
	line(
		`  direction: ${size} x ${size} texels, ${counted(lights.length, 'light')}${
			rangeCut ? ' with their ranges' : ' without their ranges'
		}`,
	);
	line(
		`  texels: ${(100 * (1 - stats.zeroShare)).toFixed(1)}% of all texels point at a light${skippedText(mesh.skipped)}`,
	);
	line(`  files: ${shownPath(output)} and ${bytesText(bytes)} of direction`);
	return 0;
}
