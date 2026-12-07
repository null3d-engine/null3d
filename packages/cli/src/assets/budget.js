// null3d assets budget: what a scene costs to load, by class and for its first view. It reads a
// scene file that lists the models with their placements, and the light maps and other textures,
// and reports what each class downloads, what its textures hold on each GPU path, the pipelines
// its draws need and the triangles and draws it places. It checks them against the load limits of
// a budget file. Nothing is written but the report.
//
// The texture figures follow the engine's own rules (`@null3d/engine/texture-memory`): the GPU
// format that each KTX2 file becomes on each path, its stored mip levels, the full chain that the
// engine makes for an image, and the copy that a phone keeps. The pipeline keys follow the
// engine's core, as `shaders.js` builds them, with the depth prepass that the engine's preset
// table (`@null3d/engine/quality-presets`) draws on each graphics API.
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { DEFAULT_LIGHT_MAP_PADDING, lightMapMemory } from '@null3d/engine/light-map-stats';
import { QUALITY_PRESETS, SHARED_SETTINGS, settingValue } from '@null3d/engine/quality-presets';
import { fullChain, ktx2Format, readKtx2Header, textureBytes } from '@null3d/engine/texture-memory';
import { readArguments, UsageError } from '../args.js';
import { counted, shownPath } from '../text.js';
import { namedLightMap } from './audit.js';
import { headerSize } from './audit-image.js';
import {
	classOf,
	DEVICE_CLASSES,
	GPU_PATHS,
	keepsCopies,
	LOAD_LIMITS,
	LOAD_PARTS,
	PATH_LIMITS,
	readBudgetFile,
} from './budget-file.js';
import { imageOf, readGltfFile } from './glb-patch.js';
import { lodOf } from './lod-extension.js';
import { glTFIO, readModelToInspect } from './pipeline.js';
import { budgetWarnings, shownBytes } from './report.js';
import { drawsOf, pipelineKeysOf } from './shaders.js';

/** @import { Budget, DeviceClass, GpuPath, LoadLimit, LoadLimits, LoadLimitSet } from './budget-file.js' */
/** @import { OnPresets, QualityPreset } from '@null3d/engine/quality-presets' */

const OPTIONS = /** @type {const} */ ({
	budget: { type: 'string' },
	preset: { type: 'string' },
	report: { type: 'string' },
	root: { type: 'string' },
	help: { type: 'boolean', short: 'h', default: false },
});

/**
 * The graphics APIs that the pipeline estimate counts, with the depth prepass that each draws, and
 * whether it runs occlusion culling where the preset table turns it on: WebGPU does on desktops
 * and laptops, and WebGL2 never does.
 */
export const APIS = /** @type {const} */ ({
	webgpu: { name: 'WebGPU', prepass: 'depth-template', webgl2: false, culls: true },
	webgl2: { name: 'WebGL2', prepass: 'own-vertex-shader', webgl2: true, culls: false },
});

/** @typedef {keyof typeof APIS} Api */

/** The graphics APIs by name, in the order that reports list them. */
const API_NAMES = /** @type {Api[]} */ (Object.keys(APIS));

/**
 * What makes a frame draw a depth prepass, in the engine's order (`depth_prepass` and
 * `screen_steps` of `FrameGraph` in `crates/null3d-render/src/frame_graph.rs`): the preset's own
 * prepass; ambient occlusion, which the page turns on; the sun's contact shadows; the bounce light,
 * which a probe grid turns off (`bounce` in `frame.rs`); and screen-space reflections, which the
 * page turns on. Each draws where its row of the preset table is above 0 or true, and where the
 * scene's fact holds.
 */
const PREPASS_CAUSES = /** @type {const} */ ([
	{ name: "the preset's own prepass", row: 'depthPrepass', when: '', needs: () => true },
	{
		name: 'ambient occlusion',
		row: 'aoScale',
		when: 'with "ao" in post',
		needs: (/** @type {PrepassFacts} */ scene) => scene.post.includes('ao'),
	},
	{
		name: 'contact shadows',
		row: 'contactShadowSteps',
		when: 'with sunShadows',
		needs: (/** @type {PrepassFacts} */ scene) => scene.sunShadows,
	},
	{
		name: 'bounce light',
		row: 'bounceRays',
		when: 'without probeGrid',
		needs: (/** @type {PrepassFacts} */ scene) => !scene.probeGrid,
	},
	{
		name: 'screen-space reflections',
		row: 'ssrScale',
		when: 'with "ssr" in post',
		needs: (/** @type {PrepassFacts} */ scene) => scene.post.includes('ssr'),
	},
]);

/** @typedef {Pick<Scene, 'probeGrid' | 'sunShadows' | 'post'>} PrepassFacts */

/**
 * True where a row of the preset table turns its cause on: above 0, or true.
 *
 * @param {(typeof PREPASS_CAUSES)[number]['row']} row
 * @param {QualityPreset} preset
 * @param {Api} api
 */
function rowDraws(row, preset, api) {
	/** @type {{ readonly presets: OnPresets<unknown>, readonly webgl2?: OnPresets<unknown> }} */
	const setting = SHARED_SETTINGS[row];
	return Boolean(settingValue(setting, preset, APIS[api].webgl2));
}

/**
 * The causes of the depth prepass that a scene draws on an API at a preset, by their names: none
 * where it draws none.
 *
 * @param {PrepassFacts} scene
 * @param {QualityPreset} preset
 * @param {Api} api
 * @returns {string[]}
 */
export function prepassCauses(scene, preset, api) {
	return PREPASS_CAUSES.filter(
		(cause) => rowDraws(cause.row, preset, api) && cause.needs(scene),
	).map((cause) => cause.name);
}

/** A preset's name as the report shows it. */
const presetName = (/** @type {QualityPreset} */ preset) =>
	preset[0]?.toUpperCase() + preset.slice(1);

/**
 * The lines that say on which presets each API draws a depth prepass, and what it needs there, from
 * the engine's preset table.
 *
 * @returns {string[]}
 */
export function prepassRuleLines() {
	return API_NAMES.flatMap((api) => {
		const rules = PREPASS_CAUSES.flatMap((cause) => {
			const presets = QUALITY_PRESETS.filter((preset) => rowDraws(cause.row, preset, api));
			if (presets.length === 0) return [];
			const where =
				presets.length === QUALITY_PRESETS.length
					? 'every preset'
					: presets.map(presetName).join(', ');
			return [`${where}${cause.when ? `, ${cause.when}` : ''} (${cause.name})`];
		});
		// Where the preset's own prepass draws on every preset, the other causes change nothing.
		const always = rules[0]?.startsWith('every preset (') ? rules.slice(0, 1) : rules;
		return always.map((rule, k) => `${k === 0 ? APIS[api].name.padEnd(9) : ' '.repeat(9)}${rule}`);
	});
}

/**
 * True where an API runs occlusion culling on desktops and laptops at a preset, from the preset
 * table's row. Phones and tablets keep it off, so they draw no occluders.
 *
 * @param {QualityPreset} preset
 * @param {Api} api
 */
function occlusionRuns(preset, api) {
	return APIS[api].culls && settingValue(SHARED_SETTINGS.gpuOcclusion, preset, false);
}

/**
 * The rule of occlusion culling's pipelines, from the engine's preset table.
 *
 * @returns {string}
 */
export function occlusionRule() {
	const presets = QUALITY_PRESETS.filter((preset) => occlusionRuns(preset, 'webgpu')).map(
		presetName,
	);
	const last = presets.pop();
	const named = presets.length > 0 ? `${presets.join(', ')} and ${last}` : last;
	return `On desktops and laptops, WebGPU also runs occlusion culling on ${named}. It draws the occluders' depth with the keys of the depth template's prepass, in pipelines of its own.`;
}

export const HELP = `Usage: bunx @null3d/cli assets budget <scene.json> [options]

Reports what a scene costs to load, for each class of its models and for the whole scene, in its
first view and in all. The scene file is JSON:

  preset         the quality preset that the page runs: "low", "medium", "high" or "ultra";
                 "medium" by default, and --preset wins over it
  probeGrid      true when a light probe grid lights the scene
  sunShadows     true when the sun, the scene's first directional light, casts shadows; false by
                 default, as for the engine's lights. Its contact shadows also need its
                 contactDistance above 0, which it is by default
  shadowLights   true when a light of the scene casts shadows; sunShadows by default
  post           the effects that the page turns on and that read the depth prepass: "ao" for
                 ambient occlusion and "ssr" for screen-space reflections; none by default
  models         each model file, with the copies that the scene places, whether the first view
                 draws it, whether it casts and receives shadows, the materials it draws with,
                 and its class when the budget file's globs do not give it:
                 { "file": "props/lamp.glb", "placements": 4, "firstView": true,
                   "castShadows": true, "receiveShadows": true, "materials": "file" }
                 The materials are "file", the file's own; "light-mapped", standard materials
                 that the page builds of the file's maps and values with a baked light map; or
                 "unlit", plain unlit materials that the page builds of the base color maps.
                 "fileMaterials" names the file's materials that the page leaves as they are.
  lightMaps      each light map in the engine's baked-light format: { "file", "firstView" }
  generated      each texture that the scene makes as it runs, with its GPU bytes:
                 { "name", "bytes", "firstView" }, in the class "generated" by default

For each class it gives the files that the scene downloads, each once, and their bytes. It gives
the GPU memory of the textures on each GPU path, the format sets of devices: bc7 for desktop GPUs,
astc for phones and tablets with ASTC and for Macs on WebGPU, etc2 for phones with ETC2 alone, and
rgba8 for devices without compressed formats. That counts each texture's mip levels. It gives the texture
data that waits in engine memory until it reaches the GPU, the copies of the textures' texels
that phones and tablets keep after the upload, and the meshes' vertex and index data.

Engine memory: the scene loads its files before its first frame, so its peak holds the texture
data, the meshes and the engine's own base at once. The command checks that sum for each kind of
device on each GPU path that it takes, against the page's maximum: the budget file's
load.memoryMaximumMiB, or the preset's value. A first view over it fails, as the engine stops with
E1109. So does a whole scene on phones and tablets, which keep the data as copies. A whole scene
over it on desktops and laptops warns, as a page can load the later models after the first view's
data is on the GPU. The sum leaves out the buffers of loading and the page's own data, which took
139 to 218 MiB more in a measured game scene. So a margin under the maximum that is smaller than
that allowance of 218 MiB warns, and is never shown as a pass.

Light maps: a light map's texture counts in the textures' GPU memory and its levels in the
engine memory, from the same memory figure that the engine's W1445 reads. The report also gives
the light maps' totals and their JavaScript heap: each load makes up to that much in arrays, which
the engine memory figures leave out. The figures assume a production load without a report at the
load's default padding; a development build or a load with a report measures the payloads and
keeps more arrays.

Pipelines: it counts the pipelines that the models' draws need in the main pass, the shadow pass,
the depth prepass and occlusion culling's occluders, by the engine's own keys, at the preset on
WebGPU and on WebGL2. The engine's other pipelines, such as compute, post effects and the sky, are
not counted. Each API draws a depth prepass where the engine's preset table and the scene's facts
turn one on:

${prepassRuleLines()
	.map((line) => `  ${line}`)
	.join('\n')}

On desktops and laptops, WebGPU also runs occlusion culling on High and Ultra. It draws the
occluders' depth with the keys of the depth template's prepass, in pipelines of its own. The WebGPU
count holds them there, and phones and tablets draw that many fewer.

It counts the triangles and draws of each file's placed scene, and of every level of detail in
each file.

Without a budget file the command reports only: it prints the engine memory lines, rgba8
included, and nothing fails. A budget file's load limits are checked for each class and for the
scene, a pipelines limit on each API. Its load.gpuPaths names the GPU paths that the project
supports: a check on another path is reported, and cannot fail. A budget file without
load.gpuPaths supports every path. The command exits with 1 when a limit or a load's engine memory
fails on a supported path, or when a file cannot be read.

Options:
  --budget <file.json>   The classes and load limits to check
  --preset <name>        The quality preset: low, medium, high or ultra
  --report <file.json>   Also write the report as a JSON file
  --root <folder>        The folder that the scene file's paths start from. Without it, the
                         scene file's folder`;

/**
 * @typedef {object} BudgetArgs
 * @property {string} scene
 * @property {string} [budget]
 * @property {QualityPreset} [preset]
 * @property {string} [report]
 * @property {string} [root]
 * @property {boolean} help
 */

/**
 * The arguments that `args` gives the command.
 *
 * @param {readonly string[]} args
 * @returns {BudgetArgs}
 */
export function parseBudgetArgs(args) {
	const { values, positionals } = readArguments(args, OPTIONS, true);
	if (values.help) return { scene: '', help: true };
	if (positionals.length !== 1)
		throw new UsageError(`it takes one scene file, not ${counted(positionals.length, 'argument')}`);
	const scene = /** @type {string} */ (positionals[0]);
	for (const [option, value] of /** @type {const} */ ([
		['scene file', scene],
		['--budget', values.budget],
		['--report', values.report],
	]))
		if (value !== undefined && !/\.json$/i.test(value))
			throw new UsageError(`its ${option} must be a .json file, not "${value}"`);
	const preset = values.preset;
	if (preset !== undefined && !QUALITY_PRESETS.includes(/** @type {any} */ (preset)))
		throw new UsageError(`its --preset takes ${QUALITY_PRESETS.join(', ')}, not "${preset}"`);
	return {
		scene: resolve(scene),
		...(values.budget !== undefined && { budget: resolve(values.budget) }),
		...(preset !== undefined && { preset: /** @type {QualityPreset} */ (preset) }),
		...(values.report !== undefined && { report: resolve(values.report) }),
		...(values.root !== undefined && { root: resolve(values.root) }),
		help: false,
	};
}

/**
 * A model that the scene places.
 *
 * @typedef {object} SceneModel
 * @property {string} file Its path from the root folder.
 * @property {number} placements The copies of the model that the scene places.
 * @property {boolean} firstView True when the first view draws it.
 * @property {boolean} castShadows True when its copies cast the shadow lights' shadows.
 * @property {boolean} receiveShadows True when the shadow lights' shadows fall on its copies.
 * @property {import('./shaders.js').SceneMaterials} materials The materials that it draws with:
 *   the file's own, the standard materials that the page builds of the file's maps and values
 *   with a baked light map, or the plain unlit materials that the page builds of its base color
 *   maps.
 * @property {string[]} fileMaterials The names of the file's materials that the page leaves as
 *   they are, whatever its other materials draw with.
 * @property {string} [class] Its class, in place of the budget file's.
 */

/**
 * A light map in the engine's baked-light format.
 *
 * @typedef {object} SceneLightMap
 * @property {string} file
 * @property {boolean} firstView
 * @property {string} [class]
 */

/**
 * A texture that the scene makes as it runs, which no file gives.
 *
 * @typedef {object} SceneTexture
 * @property {string} name
 * @property {number} bytes Its GPU bytes, the same on every path.
 * @property {boolean} firstView
 * @property {string} class
 */

/**
 * A scene file as the command reads it.
 *
 * @typedef {object} Scene
 * @property {QualityPreset} preset
 * @property {boolean} probeGrid
 * @property {boolean} sunShadows True when the sun, the first directional light, casts shadows.
 * @property {boolean} shadowLights
 * @property {SceneEffect[]} post The effects that the page turns on and that read the prepass.
 * @property {SceneModel[]} models
 * @property {SceneLightMap[]} lightMaps
 * @property {SceneTexture[]} generated
 */

/** The materials that a model of the scene may draw with. */
const SCENE_MATERIALS = /** @type {const} */ (['file', 'light-mapped', 'unlit']);

/**
 * The effects that a page turns on, of those that read the depth prepass: ambient occlusion and
 * screen-space reflections.
 */
const SCENE_EFFECTS = /** @type {const} */ (['ao', 'ssr']);

/** @typedef {(typeof SCENE_EFFECTS)[number]} SceneEffect */

/** The preset of a scene file that names none and a command that is given none. */
export const DEFAULT_PRESET = 'medium';

/**
 * The engine memory that a page takes before it loads a model: the size of its WebAssembly memory
 * after the first frame of a page with no models. The figure is the larger of the two that D-442
 * records, on WebGPU and on WebGL2.
 */
export const ENGINE_BASE_BYTES = 10_682_368;

/**
 * The engine memory that the sum leaves out, as measured: the most that a page took above the sum
 * when it loaded a game's whole scene at once (D-442). A margin under the maximum that is smaller
 * than this warns, as the load may still pass the maximum.
 */
export const UNCOUNTED_ALLOWANCE_BYTES = 218 * 2 ** 20;

/** The class of a texture that the scene makes, when its entry names none. */
export const GENERATED_CLASS = 'generated';

/**
 * Reads a scene file. Throws a UsageError that names the file and the key for a file that cannot be
 * read, is not JSON, or holds a key or a value that the format does not have.
 *
 * @param {string} path
 * @returns {Scene}
 */
export function readSceneFile(path) {
	let json;
	try {
		json = JSON.parse(readFileSync(path, 'utf8'));
	} catch (error) {
		throw new UsageError(
			`its scene file ${shownPath(path)} cannot be read as JSON (${error instanceof Error ? error.message : String(error)})`,
		);
	}
	return sceneOf(json, path);
}

/**
 * A scene from the parsed JSON of a scene file.
 *
 * @param {unknown} json
 * @param {string} path The file, for messages.
 * @returns {Scene}
 */
export function sceneOf(json, path) {
	const file = `its scene file ${shownPath(path)}`;
	/** @param {string} where @param {string} what @param {unknown} value @returns {never} */
	const fail = (where, what, value) => {
		throw new UsageError(`${file}: ${where} takes ${what}, not ${JSON.stringify(value)}`);
	};
	/** @param {string} where @param {unknown} value @param {readonly string[]} keys */
	const object = (where, value, keys) => {
		if (typeof value !== 'object' || value === null || Array.isArray(value))
			fail(where, 'an object', value);
		const entries = /** @type {Record<string, unknown>} */ (value);
		for (const key of Object.keys(entries))
			if (!keys.includes(key))
				throw new UsageError(
					`${file}: ${where} has "${key}", which is not one of its keys: ${keys.join(', ')}`,
				);
		return entries;
	};
	/** @param {string} where @param {unknown} value */
	const list = (where, value) => {
		if (value === undefined) return [];
		if (!Array.isArray(value)) fail(where, 'a list', value);
		return /** @type {unknown[]} */ (value);
	};
	/** @param {string} where @param {unknown} value */
	const text = (where, value) => {
		if (typeof value !== 'string' || value.trim() === '') fail(where, 'some text', value);
		return /** @type {string} */ (value);
	};
	/** @param {string} where @param {unknown} value */
	const flag = (where, value) => {
		if (value !== undefined && typeof value !== 'boolean') fail(where, 'true or false', value);
		return value === true;
	};
	/** @param {string} where @param {unknown} value */
	const whole = (where, value) => {
		if (!Number.isSafeInteger(value) || /** @type {number} */ (value) < 0)
			fail(where, 'a whole number from 0', value);
		return /** @type {number} */ (value);
	};
	/** @param {string} where @param {unknown} value */
	const materialsOf = (where, value) => {
		if (value === undefined) return 'file';
		if (!SCENE_MATERIALS.includes(/** @type {any} */ (value)))
			fail(where, SCENE_MATERIALS.map((name) => `"${name}"`).join(', or '), value);
		return /** @type {import('./shaders.js').SceneMaterials} */ (value);
	};
	/** @param {string} where @param {Record<string, unknown>} entry */
	const classIn = (where, entry) =>
		entry.class === undefined ? {} : { class: text(`${where}.class`, entry.class) };
	const top = object('the file', json, [
		'preset',
		'probeGrid',
		'sunShadows',
		'shadowLights',
		'post',
		'models',
		'lightMaps',
		'generated',
	]);
	const models = list('models', top.models).map((value, k) => {
		const where = `models[${k}]`;
		const entry = object(where, value, [
			'file',
			'placements',
			'firstView',
			'castShadows',
			'receiveShadows',
			'materials',
			'fileMaterials',
			'class',
		]);
		return {
			file: text(`${where}.file`, entry.file),
			placements:
				entry.placements === undefined ? 1 : whole(`${where}.placements`, entry.placements),
			firstView: flag(`${where}.firstView`, entry.firstView),
			castShadows: flag(`${where}.castShadows`, entry.castShadows),
			receiveShadows: flag(`${where}.receiveShadows`, entry.receiveShadows),
			materials: materialsOf(`${where}.materials`, entry.materials),
			fileMaterials: list(`${where}.fileMaterials`, entry.fileMaterials).map((name, n) =>
				text(`${where}.fileMaterials[${n}]`, name),
			),
			...classIn(where, entry),
		};
	});
	const lightMaps = list('lightMaps', top.lightMaps).map((value, k) => {
		const where = `lightMaps[${k}]`;
		const entry = object(where, value, ['file', 'firstView', 'class']);
		return {
			file: text(`${where}.file`, entry.file),
			firstView: flag(`${where}.firstView`, entry.firstView),
			...classIn(where, entry),
		};
	});
	const generated = list('generated', top.generated).map((value, k) => {
		const where = `generated[${k}]`;
		const entry = object(where, value, ['name', 'bytes', 'firstView', 'class']);
		return {
			name: text(`${where}.name`, entry.name),
			bytes: whole(`${where}.bytes`, entry.bytes),
			firstView: flag(`${where}.firstView`, entry.firstView),
			class: entry.class === undefined ? GENERATED_CLASS : text(`${where}.class`, entry.class),
		};
	});
	/** @template {string} T @param {string} where @param {unknown} value @param {readonly T[]} names */
	const oneOf = (where, value, names) => {
		if (!names.includes(/** @type {T} */ (value)))
			fail(where, names.map((name) => `"${name}"`).join(', or '), value);
		return /** @type {T} */ (value);
	};
	const sunShadows = flag('sunShadows', top.sunShadows);
	const shadowLights =
		top.shadowLights === undefined ? sunShadows : flag('shadowLights', top.shadowLights);
	if (sunShadows && !shadowLights)
		throw new UsageError(
			`${file}: sunShadows is true, so a light casts shadows, and shadowLights cannot be false`,
		);
	return {
		preset:
			top.preset === undefined ? DEFAULT_PRESET : oneOf('preset', top.preset, QUALITY_PRESETS),
		probeGrid: flag('probeGrid', top.probeGrid),
		sunShadows,
		shadowLights,
		post: [
			...new Set(list('post', top.post).map((name, k) => oneOf(`post[${k}]`, name, SCENE_EFFECTS))),
		],
		models,
		lightMaps,
		generated,
	};
}

/** The name of the group of files that no class takes. */
export const NO_CLASS = '(no class)';

/** The GPU paths by name, in the order that reports list them. */
const PATHS = /** @type {GpuPath[]} */ (Object.keys(GPU_PATHS));

/** The kinds of device, phones and tablets first. */
const DEVICE_KINDS = /** @type {DeviceClass[]} */ (Object.keys(DEVICE_CLASSES));

/** @typedef {Record<GpuPath, number>} PathBytes Bytes on each GPU path. */

/**
 * A figure for each GPU path.
 *
 * @template T
 * @param {(path: GpuPath) => T} of
 * @returns {Record<GpuPath, T>}
 */
const perPath = (of) =>
	/** @type {Record<GpuPath, T>} */ (Object.fromEntries(PATHS.map((path) => [path, of(path)])));

/**
 * An object with a value for each graphics API.
 *
 * @template T
 * @param {(api: Api) => T} of
 * @returns {Record<Api, T>}
 */
const perApi = (of) =>
	/** @type {Record<Api, T>} */ (Object.fromEntries(API_NAMES.map((api) => [api, of(api)])));

/**
 * One texture that the engine makes for the scene.
 *
 * @typedef {object} TextureRecord
 * @property {string} name Its image's file, or the model and the image's index for an image that a
 *   model holds, or a light map's file.
 * @property {string} class
 * @property {boolean} firstView
 * @property {number} width 0 for a texture that the scene makes.
 * @property {number} height
 * @property {number} levels The mip levels that it takes on the GPU.
 * @property {Record<GpuPath, string>} formats
 * @property {PathBytes} gpuBytes
 * @property {PathBytes} engineBytes The bytes that wait in engine memory until the upload: a KTX2
 *   file's levels in the path's format, and a light map's texels. An image waits as the browser's
 *   decoded image, outside engine memory.
 * @property {PathBytes} copyBytes The bytes that the phones and tablets of each path keep after
 *   the upload: none on a path that they do not take. A copy stays where the texels waited.
 */

/** @typedef {Omit<TextureRecord, 'name' | 'class' | 'firstView'>} TextureSize */

/**
 * A texture's record from its size and its format on each path. Data, such as a KTX2 file's levels,
 * waits in engine memory as the GPU will hold it, and a phone's copy keeps all of it there. An image
 * waits as the browser's decoded image, and a phone's copy is that image: `imageBytes`.
 *
 * @param {number} width
 * @param {number} height
 * @param {number} layers
 * @param {number} levels
 * @param {(path: GpuPath) => string} formatOf
 * @param {number | null} imageBytes The bytes of an image's decoded top level, or null for data.
 * @returns {TextureSize}
 */
function sized(width, height, layers, levels, formatOf, imageBytes) {
	const formats = perPath(formatOf);
	const gpuBytes = perPath((path) =>
		textureBytes(/** @type {any} */ (formats[path]), width, height, layers, levels),
	);
	return {
		width,
		height,
		levels,
		formats,
		gpuBytes,
		engineBytes: perPath((path) => (imageBytes === null ? gpuBytes[path] : 0)),
		copyBytes: perPath((path) => (keepsCopies(path) ? (imageBytes ?? gpuBytes[path]) : 0)),
	};
}

/**
 * A downloaded file.
 *
 * @typedef {object} FileRecord
 * @property {string} path Its path from the root folder.
 * @property {number} bytes
 * @property {string} class The class of the first entry that names it.
 * @property {boolean} firstView True when an entry of the first view names it.
 * @property {number} meshBytes The vertex and index data of its meshes in engine memory: 0 for a
 *   file that is not a model.
 */

/**
 * Triangles and draws.
 *
 * @typedef {object} Geometry
 * @property {number} triangles
 * @property {number} draws
 */

/**
 * What one model of the scene costs.
 *
 * @typedef {object} ModelRecord
 * @property {string} path
 * @property {string} class
 * @property {number} placements
 * @property {boolean} firstView
 * @property {string[]} files The files that it downloads, itself first.
 * @property {number} textures The textures of its own load.
 * @property {Geometry} placed The triangles and draws of one copy: each triangle primitive of
 *   each node that its scene places, at full detail, and each instance of an instancing node.
 * @property {Geometry} allLevels The triangles and draws of every mesh in the file, each once,
 *   lower levels of detail included.
 * @property {Record<Api, PassKeys>} pipelines Its pipeline keys in each pass, on each API.
 */

/**
 * The pipeline keys of each pass.
 *
 * @typedef {{ main: string[], shadow: string[], prepass: string[], occluders: string[] }} PassKeys
 */

/**
 * The figures of a part of a scene's load.
 *
 * @typedef {object} Figures
 * @property {number} files
 * @property {number} downloadBytes
 * @property {PathBytes} residentBytes The textures' GPU bytes on each path.
 * @property {{ upload: PathBytes, copies: PathBytes }} engineBytes The engine memory that the
 *   textures take on each path: their data that waits for the upload, and the copies that stay there
 *   after it on the paths whose devices keep copies.
 * @property {PathBytes} copyBytes The copies that the phones and tablets of each path keep, in
 *   engine memory and as the browser's decoded images.
 * @property {number} meshBytes The vertex and index data of the meshes in engine memory.
 * @property {Record<Api, { main: number, shadow: number, prepass: number, occluders: number, total: number }>} pipelines
 *   The distinct keys of each pass, on each API. The total counts the prepass only where the API
 *   draws one, and the occluders only where it runs occlusion culling, on desktops and laptops.
 * @property {number} triangles The placed triangles, at full detail.
 * @property {number} draws The placed draws.
 * @property {Geometry} allLevels Every level of detail of each file, times its placements.
 */

/**
 * The word of a check's line. `FAIL` fails the run: a check over its limit on a GPU path that a
 * budget file supports, and for engine memory, a load that no order of loading avoids. `over` is
 * a check over its limit that does not fail the run, as engine memory is without a budget file.
 * `warn` is engine memory under the maximum by less than the uncounted allowance.
 *
 * @typedef {'pass' | 'warn' | 'over' | 'FAIL'} Verdict
 */

/**
 * A load limit as checked.
 *
 * @typedef {object} Check
 * @property {string} scope `scene`, or a class's name.
 * @property {'firstView' | 'scene'} part
 * @property {LoadLimit} limit
 * @property {GpuPath | Api} [path] The GPU path of a limit of bytes on each path, or the API of a
 *   limit of pipelines.
 * @property {boolean} supported False on a GPU path that the budget file leaves out, where the
 *   check cannot fail the run.
 * @property {number} value
 * @property {number} max
 * @property {boolean} pass
 * @property {Verdict} verdict
 */

/**
 * The engine memory of a part of the scene's load on a kind of device and a GPU path that it
 * takes, as checked against the page's maximum: its texture data, its meshes and the engine's
 * base, which its load holds at once.
 *
 * @typedef {object} EngineCheck
 * @property {'firstView' | 'scene'} part
 * @property {DeviceClass} devices
 * @property {GpuPath} path
 * @property {boolean} supported False on a GPU path that the budget file leaves out, where the
 *   check cannot fail the run.
 * @property {number} textures
 * @property {number} meshes
 * @property {number} base
 * @property {number} value The sum.
 * @property {number} max
 * @property {boolean} pass True where the sum is within the maximum.
 * @property {Verdict} verdict
 */

/**
 * A light map's memory, from the shared figure: its GPU and engine bytes, and the JavaScript heap
 * that its load makes.
 *
 * @typedef {object} LightMapRecord
 * @property {string} path Its metadata file's path from the root.
 * @property {import('@null3d/engine/light-map-stats').LightMapMemory} memory
 */

/**
 * The report of a scene.
 *
 * @typedef {object} BudgetReport
 * @property {string} scene
 * @property {string | null} budget
 * @property {string} root
 * @property {{ preset: QualityPreset, probeGrid: boolean, sunShadows: boolean, shadowLights: boolean, post: SceneEffect[], memoryMaximumMiB: number, memoryFrom: 'budget' | 'preset' }} choices
 *   The facts that the figures take, and the engine memory's maximum with where it comes from.
 * @property {Record<Api, { prepass: import('./shaders.js').Prepass, causes: string[], occlusion: boolean }>} apis
 *   The depth prepass that each API draws, with its causes, and whether it runs occlusion culling
 *   on desktops and laptops.
 * @property {Record<GpuPath, { devices: string, copies: boolean, supported: boolean }>} paths
 *   Each GPU path's devices, whether some keep copies, and whether the budget file supports it.
 * @property {{ name: string, firstView: Figures, scene: Figures }[]} classes
 * @property {{ firstView: Figures, scene: Figures }} total
 * @property {ModelRecord[]} models
 * @property {FileRecord[]} files
 * @property {TextureRecord[]} textures
 * @property {LightMapRecord[]} lightMaps Each light map's memory figures, whose GPU and engine bytes
 *   the scene's totals already count.
 * @property {Check[]} checks
 * @property {EngineCheck[]} engineChecks The scene's engine memory against the page's maximum. With a
 *   budget file, a first view over it fails, and so does a whole scene on phones and tablets,
 *   which keep copies; a whole scene over it on other devices warns. A margin under the uncounted
 *   allowance warns.
 * @property {string[]} warnings
 * @property {string[]} errors
 * @property {boolean} pass
 */

/** A path with `/` between its folders. */
const posix = (/** @type {string} */ path) => path.split(sep).join('/');

/** The message of a thrown value. */
const reasonOf = (/** @type {unknown} */ error) =>
	error instanceof Error ? error.message : String(error);

/** The first bytes of every KTX2 file. */
const KTX2_IDENTIFIER = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

const isKtx2 = (/** @type {Uint8Array} */ bytes) =>
	KTX2_IDENTIFIER.every((byte, k) => bytes[k] === byte);

/** The glTF texture extensions whose image the engine takes before the texture's own, in order. */
const IMAGE_EXTENSIONS = ['KHR_texture_basisu', 'EXT_texture_webp', 'EXT_texture_avif'];

/** The sampler filters of glTF that the engine reads. */
const NEAREST = 9728;
const NEAREST_MIPMAP_NEAREST = 9984;

/** The wrap of a glTF sampler's mode, as the engine names it. */
const wrapOf = (/** @type {unknown} */ mode) =>
	mode === 33071 ? 'clamp' : mode === 33648 ? 'mirror' : 'repeat';

/**
 * A texture as one slot uses it, as the engine's glTF reader makes it (`useTexture` in
 * `packages/engine/src/scene/gltf-parse.ts`): one texture for each set of image, color space,
 * coordinates and sampler. A test compares these with the engine's own.
 *
 * @typedef {object} TextureUse
 * @property {number} image
 * @property {'srgb' | 'linear'} colorSpace
 * @property {0 | 1} uvSet
 * @property {[string, string]} wrap
 * @property {'linear' | 'nearest'} filter
 * @property {boolean} mipmaps
 */

/**
 * The texture uses of a glTF file, in the engine's order: each material's slots, then each light
 * map that `NEEDLE_lightmaps` lists. The slots and their color spaces follow the engine's reader:
 * a layered material, with a clear coat, a sheen, iridescence or anisotropy, takes no specular or
 * diffuse transmission maps, and the coat's and the sheen's pairs of two textures keep the first.
 * A texture with no image, or coordinates past set 1, fails the engine's load, and is an error.
 *
 * @param {any} json
 * @param {string[]} errors
 * @returns {TextureUse[]}
 */
export function textureUsesOf(json, errors) {
	/** @type {TextureUse[]} */
	const uses = [];
	const keys = new Set();
	/** @param {any} info @param {'srgb' | 'linear'} colorSpace @param {string} what */
	const use = (info, colorSpace, what) => {
		if (info === undefined || info === null) return;
		const texture = json.textures?.[info.index];
		if (texture === undefined) {
			errors.push(`${what} names texture ${info.index}, which the file does not have`);
			return;
		}
		let source = texture.source;
		for (const name of IMAGE_EXTENSIONS) {
			const given = texture.extensions?.[name]?.source;
			if (given !== undefined) {
				source = given;
				break;
			}
		}
		if (!Number.isInteger(source) || json.images?.[source] === undefined) {
			errors.push(`texture ${info.index} has no image`);
			return;
		}
		const coordinates = Number(
			info.extensions?.KHR_texture_transform?.texCoord ?? info.texCoord ?? 0,
		);
		if (coordinates !== 0 && coordinates !== 1) {
			errors.push(`${what} reads texture coordinates ${coordinates}, past sets 0 and 1`);
			return;
		}
		const sampler = texture.sampler === undefined ? {} : (json.samplers?.[texture.sampler] ?? {});
		/** @type {TextureUse} */
		const made = {
			image: source,
			colorSpace,
			uvSet: /** @type {0 | 1} */ (coordinates),
			wrap: [wrapOf(sampler.wrapS), wrapOf(sampler.wrapT)],
			filter: sampler.magFilter === NEAREST ? 'nearest' : 'linear',
			mipmaps:
				sampler.minFilter === undefined || Number(sampler.minFilter) >= NEAREST_MIPMAP_NEAREST,
		};
		const key = JSON.stringify(made);
		if (keys.has(key)) return;
		keys.add(key);
		uses.push(made);
	};
	/** @param {any} a @param {any} b */
	const same = (a, b) =>
		a.index === b.index &&
		(a.texCoord ?? 0) === (b.texCoord ?? 0) &&
		JSON.stringify(a.extensions ?? {}) === JSON.stringify(b.extensions ?? {});
	/** @param {any} first @param {any} second */
	const pair = (first, second) =>
		first === undefined || second === undefined || same(first, second)
			? [first, second]
			: [first, undefined];
	(json.materials ?? []).forEach((/** @type {any} */ material, /** @type {number} */ k) => {
		const what = `material ${k}`;
		const ext = material.extensions ?? {};
		const pbr = material.pbrMetallicRoughness ?? {};
		const specular = ext.KHR_materials_specular ?? {};
		const coat = ext.KHR_materials_clearcoat;
		const sheen = ext.KHR_materials_sheen;
		const film = ext.KHR_materials_iridescence;
		const anisotropy = ext.KHR_materials_anisotropy;
		const layered = [coat, sheen, film, anisotropy].some((layer) => layer !== undefined);
		const [coatMap, coatRoughness] = pair(coat?.clearcoatTexture, coat?.clearcoatRoughnessTexture);
		const [sheenColor, sheenRoughness] = pair(
			sheen?.sheenColorTexture,
			sheen?.sheenRoughnessTexture,
		);
		const coatNormal = coat?.clearcoatNormalTexture;
		const coatSheen = [coatMap, coatRoughness, coatNormal, sheenColor, sheenRoughness].some(
			(texture) => texture !== undefined,
		);
		const iridescence = coatSheen ? undefined : film?.iridescenceTexture;
		const iridescenceThickness = coatSheen ? undefined : film?.iridescenceThicknessTexture;
		const anisotropyMap = coatSheen ? undefined : anisotropy?.anisotropyTexture;
		// The transmission and thickness maps keep slots of their own unless a layer map takes the
		// slot whose texture array they share.
		const transmission = ext.KHR_materials_transmission;
		const transmits = transmission !== undefined && (transmission.transmissionFactor ?? 0) > 0;
		const intensityTaken = layered && (coatNormal ?? iridescenceThickness) !== undefined;
		const colorTaken = layered && (sheenColor ?? sheenRoughness ?? anisotropyMap) !== undefined;
		const colorTexture = !layered && specular.specularColorTexture !== undefined;
		const diffuse = ext.KHR_materials_diffuse_transmission;
		use(pbr.baseColorTexture, 'srgb', `${what}'s baseColorTexture`);
		use(pbr.metallicRoughnessTexture, 'linear', `${what}'s metallicRoughnessTexture`);
		use(material.normalTexture, 'linear', `${what}'s normalTexture`);
		use(material.occlusionTexture, 'linear', `${what}'s occlusionTexture`);
		use(material.emissiveTexture, 'srgb', `${what}'s emissiveTexture`);
		if (!layered) {
			use(specular.specularTexture, 'linear', `${what}'s specularTexture`);
			use(specular.specularColorTexture, 'srgb', `${what}'s specularColorTexture`);
		}
		if (transmits && !intensityTaken)
			use(transmission.transmissionTexture, 'linear', `${what}'s transmissionTexture`);
		if (transmits && !colorTaken && !colorTexture)
			use(ext.KHR_materials_volume?.thicknessTexture, 'linear', `${what}'s thicknessTexture`);
		use(coatMap, 'linear', `${what}'s clearcoatTexture`);
		use(coatRoughness, 'linear', `${what}'s clearcoatRoughnessTexture`);
		use(coatNormal, 'linear', `${what}'s clearcoatNormalTexture`);
		use(sheenColor, 'srgb', `${what}'s sheenColorTexture`);
		// An sRGB texture keeps its alpha linear, so the sheen's roughness shares the color's.
		use(sheenRoughness, 'srgb', `${what}'s sheenRoughnessTexture`);
		use(iridescence, 'linear', `${what}'s iridescenceTexture`);
		use(iridescenceThickness, 'linear', `${what}'s iridescenceThicknessTexture`);
		use(anisotropyMap, 'linear', `${what}'s anisotropyTexture`);
		if (!layered) {
			use(diffuse?.diffuseTransmissionTexture, 'linear', `${what}'s diffuseTransmissionTexture`);
			use(
				diffuse?.diffuseTransmissionColorTexture,
				'srgb',
				`${what}'s diffuseTransmissionColorTexture`,
			);
		}
	});
	const entries = json.extensions?.NEEDLE_lightmaps?.textures;
	if (Array.isArray(entries))
		entries.forEach((/** @type {any} */ entry, /** @type {number} */ k) => {
			// Type 0 is a light map; a skybox or a reflection map is no material's.
			if (typeof entry !== 'object' || entry === null || (entry.type ?? 0) !== 0) return;
			if (!Number.isInteger(entry.index) || entry.index < 0 || entry.index >= entries.length)
				return;
			const match =
				typeof entry.pointer === 'string' ? /^\/?textures\/(\d+)$/.exec(entry.pointer) : null;
			if (match)
				use({ index: Number(match[1]), texCoord: 1 }, 'linear', `NEEDLE_lightmaps entry ${k}`);
		});
	return uses;
}

/**
 * What the engine makes of an image's bytes on each path. A KTX2 file keeps its stored levels, or
 * its top level alone when the use takes no mipmaps, in the format of each path, and its copy holds
 * the same transcoded texels. Another image becomes RGBA8, with the full chain that the GPU makes
 * when the use takes mipmaps, and its copy is the decoded top level. Throws for a KTX2 file that
 * the engine refuses, and for an image whose header gives no size.
 *
 * @param {Uint8Array} bytes
 * @param {boolean} mipmaps
 * @returns {TextureSize}
 */
export function textureOf(bytes, mipmaps) {
	if (isKtx2(bytes)) {
		// The engine also refuses a level past the most bytes that one texture may hold, a size far
		// past any budget, so the tool reads files of any size.
		const header = readKtx2Header(bytes, Number.MAX_SAFE_INTEGER);
		return sized(
			header.width,
			header.height,
			header.layers,
			mipmaps ? header.levels : 1,
			(path) => ktx2Format(GPU_PATHS[path].families, header),
			null,
		);
	}
	const size = headerSize(bytes);
	if (!size) throw new Error('its header gives no size');
	const [width, height] = size;
	return sized(
		width,
		height,
		1,
		mipmaps ? fullChain(width, height) : 1,
		() => 'rgba8unorm',
		textureBytes('rgba8unorm', width, height, 1, 1),
	);
}

/**
 * The texture of a light map, as the engine's loader makes it (`assets.loadLightMap`): with a
 * direction page, one texture of two levels, the light at level 0 and the direction at level 1, in
 * 8-bit sRGB color for an `rgb8` map or half floats for an `rgba16float` one. A map of one texel
 * has no second level, so its direction takes a texture of its own, of one texel too. Its texels
 * are data, which wait in engine memory, and which a phone keeps there as the GPU holds them. The
 * bytes come from the shared memory figure, so the command and the engine's W1445 agree.
 *
 * @param {{ format?: string, width: number, height: number }} radiance
 * @param {boolean} direction
 * @returns {TextureSize}
 */
export function lightMapTexture(radiance, direction) {
	const half = radiance.format === 'rgba16float';
	const format = half ? 'rgba16float' : 'rgba8unorm';
	const { width, height } = radiance;
	const mipDirection = direction && (width > 1 || height > 1);
	const memory = lightMapMemory({
		width,
		height,
		encoding: half ? 'rgba16float' : 'rgb8',
		direction,
		padding: 0,
	});
	return {
		width,
		height,
		levels: mipDirection ? 2 : 1,
		formats: perPath(() => format),
		gpuBytes: perPath(() => memory.gpuBytes),
		engineBytes: perPath(() => memory.engineBytes),
		copyBytes: perPath((path) => (keepsCopies(path) ? memory.engineBytes : 0)),
	};
}

/**
 * The triangles of a primitive: a third of a list's indices, or two fewer than a strip's or a fan's.
 *
 * @param {import('@gltf-transform/core').Primitive} prim
 */
function trianglesOf(prim) {
	const count = prim.getIndices()?.getCount() ?? prim.getAttribute('POSITION')?.getCount() ?? 0;
	return prim.getMode() === 4 ? Math.floor(count / 3) : Math.max(0, count - 2);
}

/**
 * The bytes of a file's meshes in engine memory: each vertex attribute, morph target and index list
 * that its meshes read, once, as the engine holds it after decompression.
 *
 * @param {import('@gltf-transform/core').Document} doc
 */
function meshBytesOf(doc) {
	/** @type {Set<import('@gltf-transform/core').Accessor>} */
	const accessors = new Set();
	for (const mesh of doc.getRoot().listMeshes())
		for (const prim of mesh.listPrimitives()) {
			for (const attribute of prim.listAttributes()) accessors.add(attribute);
			const indices = prim.getIndices();
			if (indices) accessors.add(indices);
			for (const target of prim.listTargets())
				for (const attribute of target.listAttributes()) accessors.add(attribute);
		}
	let bytes = 0;
	for (const accessor of accessors) bytes += accessor.getByteLength();
	return bytes;
}

/** The primitive modes that draw triangles: lists, strips and fans. */
const TRIANGLE_MODES = new Set([4, 5, 6]);

/**
 * The scene's figures, from the scene file and a budget file's classes and limits.
 *
 * @param {string} scenePath
 * @param {Scene} scene
 * @param {Budget | undefined} budget
 * @param {string} [rootFolder] The folder that the scene's paths start from: the scene file's
 *   folder without it.
 * @returns {Promise<BudgetReport>}
 */
export async function sceneBudget(scenePath, scene, budget, rootFolder) {
	const root = rootFolder ?? dirname(scenePath);
	/** @type {string[]} */
	const errors = [];
	/** What the figures leave out, such as a light map's page that another site serves. */
	/** @type {string[]} */
	const notes = [];
	/** @type {Map<string, FileRecord>} */
	const files = new Map();
	/** @type {Map<string, TextureRecord>} */
	const textures = new Map();
	/** @type {ModelRecord[]} */
	const models = [];
	/** The light maps' own memory figures, beyond the texture and engine bytes that they add. */
	/** @type {Map<string, LightMapRecord>} */
	const lightMaps = new Map();
	/** @param {string} path @param {string | undefined} given */
	const classFor = (path, given) => given ?? (budget && classOf(budget, path)?.name) ?? NO_CLASS;
	/** @param {string} file */
	const pathOf = (file) => (isAbsolute(file) ? file : resolve(root, file));
	/** @param {string} at */
	const shown = (at) => posix(relative(root, at));
	/**
	 * Gives an item that an earlier entry named to a later entry that names it too, when the later
	 * entry is in the first view and the earlier one is not: the first view counts an item that any
	 * of its entries names, and the class of its first such entry takes it.
	 *
	 * @param {{ class: string, firstView: boolean }} known
	 * @param {string} className
	 * @param {boolean} firstView
	 */
	const claim = (known, className, firstView) => {
		if (firstView && !known.firstView) Object.assign(known, { class: className, firstView });
	};
	/**
	 * Counts a file that an entry downloads, once, and returns its path from the root.
	 *
	 * @param {string} at
	 * @param {string} className
	 * @param {boolean} firstView
	 */
	const download = (at, className, firstView) => {
		const path = shown(at);
		const known = files.get(path);
		if (known) claim(known, className, firstView);
		else {
			let bytes = 0;
			try {
				bytes = statSync(at).size;
			} catch {
				errors.push(`${path} cannot be read`);
			}
			files.set(path, { path, bytes, class: className, firstView, meshBytes: 0 });
		}
		return path;
	};
	/**
	 * Counts a texture, once for its key.
	 *
	 * @param {string} key
	 * @param {string} name
	 * @param {string} className
	 * @param {boolean} firstView
	 * @param {() => TextureSize} make
	 */
	const texture = (key, name, className, firstView, make) => {
		const known = textures.get(key);
		if (known) claim(known, className, firstView);
		else textures.set(key, { name, class: className, firstView, ...make() });
	};
	const apis = perApi((api) => ({
		prepass: APIS[api].prepass,
		causes: prepassCauses(scene, scene.preset, api),
		occlusion: occlusionRuns(scene.preset, api),
	}));
	const io = await glTFIO();
	for (const entry of scene.models) {
		const at = pathOf(entry.file);
		const path = shown(at);
		const className = classFor(path, entry.class);
		const { firstView } = entry;
		/** @type {ModelRecord} */
		const record = {
			path,
			class: className,
			placements: entry.placements,
			firstView,
			files: [download(at, className, firstView)],
			textures: 0,
			placed: { triangles: 0, draws: 0 },
			allLevels: { triangles: 0, draws: 0 },
			pipelines: perApi(() => ({ main: [], shadow: [], prepass: [], occluders: [] })),
		};
		models.push(record);
		let gltf;
		try {
			gltf = readGltfFile(at);
		} catch (error) {
			errors.push(`${path} cannot be read: ${reasonOf(error)}`);
			continue;
		}
		const { json } = gltf;
		for (const buffer of json.buffers ?? [])
			if (typeof buffer.uri === 'string' && !buffer.uri.startsWith('data:'))
				record.files.push(
					download(resolve(dirname(at), decodeURIComponent(buffer.uri)), className, firstView),
				);
		/** @type {string[]} */
		const useErrors = [];
		for (const use of textureUsesOf(json, useErrors)) {
			const image = json.images[use.image];
			const uri = typeof image.uri === 'string' && !image.uri.startsWith('data:') ? image.uri : '';
			const file = uri ? resolve(dirname(at), decodeURIComponent(uri)) : '';
			const name = file ? shown(file) : `${path} image ${use.image}`;
			if (file) record.files.push(download(file, className, firstView));
			// Models that name one image file with the same options share its texture, as the
			// engine's texture share keys it; an image that a model holds is the model's own.
			const key = file
				? `${use.colorSpace} ${use.uvSet} ${use.wrap[0]} ${use.wrap[1]} ${use.filter} ${use.mipmaps} ${name}`
				: `${path} ${JSON.stringify(use)}`;
			try {
				texture(key, name, className, firstView, () =>
					textureOf(imageOf(gltf, use.image).bytes, use.mipmaps),
				);
				record.textures++;
			} catch (error) {
				errors.push(`${name} does not load as a texture: ${reasonOf(error)}`);
			}
		}
		for (const message of useErrors) errors.push(`${path}: ${message}`);
		let doc;
		try {
			doc = await readModelToInspect(io, at);
		} catch (error) {
			// The read names the file by its own name, and the report names it by its path once.
			const reason = error instanceof Error && error.cause !== undefined ? error.cause : error;
			errors.push(`${path} cannot be read: ${reasonOf(reason)}`);
			continue;
		}
		/** @type {FileRecord} */ (files.get(path)).meshBytes = meshBytesOf(doc);
		const receiveShadows = scene.shadowLights && entry.receiveShadows;
		const kept = new Set(entry.fileMaterials);
		const keys = perApi(() => ({
			main: new Set(),
			shadow: new Set(),
			prepass: new Set(),
			occluders: new Set(),
		}));
		for (const draw of drawsOf(doc, { lodOf })) {
			record.placed.triangles += trianglesOf(draw.prim) * draw.objects;
			record.placed.draws += draw.objects;
			for (const api of API_NAMES) {
				const own = pipelineKeysOf(draw, {
					receiveShadows,
					probeGrid: scene.probeGrid,
					materials: kept.has(draw.material?.getName() ?? '') ? 'file' : entry.materials,
					prepass: apis[api].causes.length > 0 ? apis[api].prepass : 'off',
					surfaceMask: apis[api].causes.includes('bounce light'),
				});
				for (const key of own.main) keys[api].main.add(key);
				if (scene.shadowLights && entry.castShadows)
					for (const key of own.shadow) keys[api].shadow.add(key);
				for (const key of own.prepass) keys[api].prepass.add(key);
				if (APIS[api].culls) for (const key of own.occluders) keys[api].occluders.add(key);
			}
		}
		for (const mesh of doc.getRoot().listMeshes())
			for (const prim of mesh.listPrimitives())
				if (TRIANGLE_MODES.has(prim.getMode())) {
					record.allLevels.triangles += trianglesOf(prim);
					record.allLevels.draws++;
				}
		record.pipelines = perApi((api) => ({
			main: [...keys[api].main].sort(),
			shadow: [...keys[api].shadow].sort(),
			prepass: [...keys[api].prepass].sort(),
			occluders: [...keys[api].occluders].sort(),
		}));
	}
	for (const entry of scene.lightMaps) {
		const at = pathOf(entry.file);
		const path = shown(at);
		const className = classFor(path, entry.class);
		download(at, className, entry.firstView);
		const { record: map, file } = namedLightMap(at, root);
		for (const message of map.errors) errors.push(`${path}: ${message}`);
		for (const note of map.notes) notes.push(`${path}: ${note}, so its download is not counted`);
		for (const page of map.images)
			if (page.file) download(resolve(root, page.file), className, entry.firstView);
		// The texture's size comes from the metadata, so a page that the tool cannot read still
		// counts on the GPU.
		if (file) {
			lightMaps.set(path, {
				path,
				memory: lightMapMemory({
					width: file.width,
					height: file.height,
					encoding: file.encoding,
					scale: file.scale,
					direction: file.directionFile !== undefined,
					directionWidth: file.directionWidth,
					directionHeight: file.directionHeight,
					padding: DEFAULT_LIGHT_MAP_PADDING,
				}),
			});
			texture(path, path, className, entry.firstView, () =>
				lightMapTexture(
					{ format: file.encoding, width: file.width, height: file.height },
					file.directionFile !== undefined,
				),
			);
		}
	}
	scene.generated.forEach((entry, k) => {
		texture(`generated ${k}`, entry.name, entry.class, entry.firstView, () => ({
			width: 0,
			height: 0,
			levels: 0,
			formats: perPath(() => 'stated'),
			gpuBytes: perPath(() => entry.bytes),
			engineBytes: perPath(() => 0),
			copyBytes: perPath(() => 0),
		}));
	});
	const fileList = [...files.values()];
	const textureList = [...textures.values()];
	/**
	 * The figures of the entries that `take` takes.
	 *
	 * @param {(item: { class: string, firstView: boolean }) => boolean} take
	 * @returns {Figures}
	 */
	const figuresOf = (take) => {
		const taken = fileList.filter(take);
		const made = textureList.filter(take);
		/** @param {'gpuBytes' | 'engineBytes' | 'copyBytes'} field */
		const sum = (field) =>
			perPath((path) => made.reduce((total, one) => total + one[field][path], 0));
		const upload = sum('engineBytes');
		const placed = models.filter((model) => take(model) && model.placements > 0);
		/** @param {Api} api @param {keyof PassKeys} pass */
		const keys = (api, pass) => new Set(placed.flatMap((model) => model.pipelines[api][pass])).size;
		/** @param {(model: ModelRecord) => number} of */
		const placedSum = (of) =>
			placed.reduce((total, model) => total + of(model) * model.placements, 0);
		return {
			files: taken.length,
			downloadBytes: taken.reduce((total, file) => total + file.bytes, 0),
			residentBytes: sum('gpuBytes'),
			engineBytes: {
				upload,
				copies: perPath((path) => (keepsCopies(path) ? upload[path] : 0)),
			},
			copyBytes: sum('copyBytes'),
			meshBytes: taken.reduce((total, file) => total + file.meshBytes, 0),
			pipelines: perApi((api) => {
				const main = keys(api, 'main');
				const shadow = keys(api, 'shadow');
				const prepass = keys(api, 'prepass');
				const occluders = keys(api, 'occluders');
				const drawn = apis[api].causes.length > 0;
				return {
					main,
					shadow,
					prepass,
					occluders,
					total: main + shadow + (drawn ? prepass : 0) + (apis[api].occlusion ? occluders : 0),
				};
			}),
			triangles: placedSum((model) => model.placed.triangles),
			draws: placedSum((model) => model.placed.draws),
			allLevels: {
				triangles: placedSum((model) => model.allLevels.triangles),
				draws: placedSum((model) => model.allLevels.draws),
			},
		};
	};
	const items = [...fileList, ...textureList, ...models];
	const used = new Set(items.map((item) => item.class));
	const classes = [...(budget?.classes.map((budgetClass) => budgetClass.name) ?? []), ...used]
		.filter((name, k, all) => used.has(name) && all.indexOf(name) === k)
		.map((name) => ({
			name,
			firstView: figuresOf((item) => item.class === name && item.firstView),
			scene: figuresOf((item) => item.class === name),
		}));
	const total = {
		firstView: figuresOf((item) => item.firstView),
		scene: figuresOf(() => true),
	};
	const supported = new Set(budget?.load.gpuPaths ?? PATHS);
	/** @type {Check[]} */
	const checks = [];
	/**
	 * A limit's check with its verdict: a limit over its maximum fails where the path is supported.
	 *
	 * @param {Omit<Check, 'pass' | 'verdict'>} entry
	 * @returns {Check}
	 */
	const judged = (entry) => {
		const pass = entry.value <= entry.max;
		return { ...entry, pass, verdict: pass ? 'pass' : entry.supported ? 'FAIL' : 'over' };
	};
	/**
	 * @param {string} scope
	 * @param {LoadLimits} load
	 * @param {{ firstView: Figures, scene: Figures }} figures
	 */
	const check = (scope, load, figures) => {
		for (const part of LOAD_PARTS) {
			const limits = /** @type {LoadLimitSet | undefined} */ (load[part]);
			if (!limits) continue;
			const own = figures[part];
			for (const limit of LOAD_LIMITS) {
				const max = limits[limit];
				if (max === undefined) continue;
				if (typeof max === 'object') {
					const values = own[/** @type {(typeof PATH_LIMITS)[number]} */ (limit)];
					for (const path of PATHS) {
						const most = max[path];
						if (most === undefined) continue;
						checks.push(
							judged({
								scope,
								part,
								limit,
								path,
								supported: supported.has(path),
								value: values[path],
								max: most,
							}),
						);
					}
					continue;
				}
				if (limit === 'pipelines') {
					for (const api of API_NAMES)
						checks.push(
							judged({
								scope,
								part,
								limit,
								path: api,
								supported: true,
								value: own.pipelines[api].total,
								max,
							}),
						);
					continue;
				}
				const value = /** @type {number} */ (own[/** @type {'downloadBytes'} */ (limit)]);
				checks.push(judged({ scope, part, limit, supported: true, value, max }));
			}
		}
	};
	if (budget) {
		for (const budgetClass of budget.classes) {
			const figures = classes.find((entry) => entry.name === budgetClass.name);
			if (figures) check(budgetClass.name, budgetClass.load, figures);
		}
		check('scene', budget.load, total);
	}
	const gpu = total.scene.residentBytes;
	const warnings = [
		...notes,
		...budgetWarnings({ etc2: gpu.astc, bc7: gpu.bc7, rgba8: gpu.rgba8 }).map(
			({ preset, limitMiB, bytes, figure }) =>
				`the scene's textures take ${shownMiB(bytes)} of GPU memory on ${figure === 'etc2' ? 'a phone' : 'a desktop GPU'}, past the ${limitMiB} MiB that the ${preset} preset gives textures, so the engine drops their top mip levels there`,
		),
	];
	const memoryFrom = budget?.load.memoryMaximumMiB === undefined ? 'preset' : 'budget';
	const memoryMaximumMiB =
		budget?.load.memoryMaximumMiB ??
		settingValue(SHARED_SETTINGS.memoryMaximumMiB, scene.preset, false);
	const max = memoryMaximumMiB * 2 ** 20;
	/** @type {EngineCheck[]} */
	const engineChecks = LOAD_PARTS.flatMap((part) =>
		PATHS.flatMap((path) => {
			const textures = total[part].engineBytes.upload[path];
			const meshes = total[part].meshBytes;
			const value = textures + meshes + ENGINE_BASE_BYTES;
			const pass = value <= max;
			return DEVICE_KINDS.filter((devices) => DEVICE_CLASSES[devices].paths.includes(path)).map(
				(devices) => ({
					part,
					devices,
					path,
					supported: supported.has(path),
					textures,
					meshes,
					base: ENGINE_BASE_BYTES,
					value,
					max,
					pass,
					verdict: /** @type {Verdict} */ (
						pass
							? max - value < UNCOUNTED_ALLOWANCE_BYTES
								? 'warn'
								: 'pass'
							: budget && supported.has(path) && failsLoad(part, devices)
								? 'FAIL'
								: 'over'
					),
				}),
			);
		}),
	);
	for (const entry of engineChecks)
		if (!entry.pass && entry.supported && !failsLoad(entry.part, entry.devices))
			warnings.push(
				`the whole scene takes ${shownMiB(entry.value)} of engine memory for ${DEVICE_CLASSES[entry.devices].name} on ${entry.path} if it loads at once, ${shownExcess(entry.value - entry.max)} past the page's maximum of ${memoryMaximumMiB} MiB, where the engine stops with E1109; load it in steps, after the first view's data is on the GPU`,
			);
	return {
		scene: shownPath(scenePath),
		budget: budget ? shownPath(budget.path) : null,
		root: shownPath(root),
		choices: {
			preset: scene.preset,
			probeGrid: scene.probeGrid,
			sunShadows: scene.sunShadows,
			shadowLights: scene.shadowLights,
			post: scene.post,
			memoryMaximumMiB,
			memoryFrom,
		},
		apis,
		paths: perPath((path) => ({
			devices: GPU_PATHS[path].devices,
			copies: keepsCopies(path),
			supported: supported.has(path),
		})),
		classes,
		total,
		models,
		files: fileList,
		textures: textureList,
		lightMaps: [...lightMaps.values()],
		checks,
		engineChecks,
		warnings,
		errors,
		pass:
			errors.length === 0 &&
			[...checks, ...engineChecks].every((entry) => entry.verdict !== 'FAIL'),
	};
}

/** The name of a load limit in the report. */
const LIMIT_NAMES = /** @type {Record<LoadLimit, string>} */ ({
	downloadBytes: 'download',
	residentBytes: 'textures in GPU memory',
	copyBytes: 'texture copies',
	pipelines: 'pipelines',
	triangles: 'placed triangles',
	draws: 'placed draws',
});

/**
 * True for engine memory past the maximum that no order of loading avoids: the first view, which
 * loads before the first frame, and the whole scene on devices that keep copies, where the texture
 * data stays after the upload. A whole scene elsewhere can load in steps, as the engine frees each
 * step's data once it reaches the GPU.
 *
 * @param {'firstView' | 'scene'} part
 * @param {DeviceClass} devices
 */
const failsLoad = (part, devices) => part === 'firstView' || DEVICE_CLASSES[devices].copies;

/**
 * The end of the line of a check on a GPU path that the budget file leaves out.
 *
 * @param {Check | EngineCheck} entry
 */
const leftOut = (entry) => (entry.supported ? '' : `; the budget file leaves ${entry.path} out`);

/** The name of a part of the load in the report. */
const PART_NAMES = { firstView: 'first view', scene: 'whole scene' };

/** A count with its thousands marked. */
const shownCount = (/** @type {number} */ count) => count.toLocaleString('en-US');

/** Bytes in MiB, to one decimal place, as the plans give them. */
const shownMiB = (/** @type {number} */ bytes) => `${(bytes / 2 ** 20).toFixed(1)} MiB`;

/**
 * Bytes past a limit: in MiB, or in bytes below one MiB, which a tenth of a MiB would round away.
 */
const shownExcess = (/** @type {number} */ bytes) =>
	bytes < 2 ** 20 ? `${shownCount(bytes)} ${bytes === 1 ? 'byte' : 'bytes'}` : shownMiB(bytes);

/**
 * What the engine memory sum leaves out, with the figures that pages measured on WebGPU and WebGL2
 * (D-442). It grows with the model files' bytes but follows no rule that the command could count,
 * so the report prints it beside the margins, which are not free room, and warns of a margin
 * smaller than the largest figure.
 */
const NOT_COUNTED = `the buffers of loading, the page's own data and the gaps between what the engine holds. A game's scene of 466.9 MiB, loaded at once, peaked 139 to 218 MiB above its sum. A margin smaller than ${shownMiB(UNCOUNTED_ALLOWANCE_BYTES)}, the uncounted allowance, warns.`;

/**
 * The lines of the light maps' own memory: their GPU and engine bytes, which the scene's totals
 * already count, and the JavaScript heap that each load makes.
 *
 * @param {readonly LightMapRecord[]} lightMaps
 * @returns {string[]}
 */
function lightMapLines(lightMaps) {
	if (lightMaps.length === 0) return [];
	/** @param {'gpuBytes' | 'engineBytes' | 'hostBytes'} field */
	const total = (field) => lightMaps.reduce((sum, map) => sum + map.memory[field], 0);
	const worst = lightMaps.reduce((one, other) =>
		other.memory.hostBytes > one.memory.hostBytes ? other : one,
	);
	return [
		`light maps: ${counted(lightMaps.length, 'map')}, ${shownBytes(total('gpuBytes'))} of GPU memory and ${shownBytes(total('engineBytes'))} of engine memory, inside the totals above; each load also makes up to ${shownBytes(total('hostBytes'))} of JavaScript heap, the most for one map ${shownBytes(worst.memory.hostBytes)} (${worst.path})`,
		`  the figures assume a production load without a report, at the load's default padding of ${DEFAULT_LIGHT_MAP_PADDING} texels; a development build or a load with a report measures the payloads and keeps more arrays, as W1445 states. The core's own floor, its reserve and its other use are not known at build time.`,
	];
}

/**
 * The lines of one part's figures.
 *
 * @param {string} label
 * @param {Figures} figures
 */
function figureLines(label, figures) {
	/** @param {PathBytes} bytes @param {boolean} [copying] */
	const byPath = (bytes, copying = false) =>
		PATHS.filter((path) => !copying || keepsCopies(path))
			.map((path) => `${path} ${shownMiB(bytes[path])}`)
			.join(', ');
	const pipelines = API_NAMES.map((api) => {
		const { main, shadow, prepass, occluders, total } = figures.pipelines[api];
		const occluding = APIS[api].culls ? `, ${counted(occluders, 'occluder')}` : '';
		return `${APIS[api].name} ${total} (${main} main, ${shadow} shadow, ${prepass} prepass${occluding})`;
	});
	return [
		`  ${label}: ${counted(figures.files, 'file')}, ${shownMiB(figures.downloadBytes)} to download`,
		`    textures in GPU memory: ${byPath(figures.residentBytes)}`,
		`    texture data in engine memory until the upload: ${byPath(figures.engineBytes.upload)}`,
		`    copies kept after the upload: ${byPath(figures.copyBytes, true)}; in engine memory: ${byPath(figures.engineBytes.copies, true)}`,
		`    meshes in engine memory: ${shownMiB(figures.meshBytes)}`,
		`    pipelines: ${pipelines.join('; ')}`,
		`    placed: ${shownCount(figures.triangles)} triangles in ${shownCount(figures.draws)} draws; every level: ${shownCount(figures.allLevels.triangles)} triangles in ${shownCount(figures.allLevels.draws)} draws`,
	];
}

/**
 * The report's lines: each class's figures for the first view and the whole scene, the scene's
 * totals, what the figures count, each checked limit, then the warnings and the errors.
 *
 * @param {BudgetReport} report
 * @returns {string[]}
 */
export function budgetLines(report) {
	const lines = [`scene ${report.scene}${report.budget ? `, budget ${report.budget}` : ''}`];
	for (const entry of report.classes)
		lines.push(
			'',
			`class ${entry.name}`,
			...figureLines('first view', entry.firstView),
			...figureLines('whole scene', entry.scene),
		);
	lines.push(
		'',
		'scene',
		...figureLines('first view', report.total.firstView),
		...figureLines('whole scene', report.total.scene),
	);
	const { preset, probeGrid, sunShadows, shadowLights, post } = report.choices;
	const facts = [
		probeGrid ? 'a probe grid' : 'no probe grid',
		sunShadows ? 'the sun casts shadows' : 'the sun casts no shadows',
		shadowLights ? 'shadow lights' : 'no shadow lights',
		post.length > 0
			? `the page turns on ${post.join(' and ')}`
			: 'no effect that the page turns on',
	];
	lines.push(
		'',
		`GPU paths: ${PATHS.map((path) => `${path} for ${report.paths[path].devices}`).join('; ')}.`,
		...(PATHS.every((path) => report.paths[path].supported)
			? []
			: [
					`GPU paths that the budget file supports: ${PATHS.filter((path) => report.paths[path].supported).join(', ')}. A check on another path is reported, and cannot fail the run.`,
				]),
		`Pipelines at the ${presetName(preset)} preset, with ${facts.join(', ')}. They count the keys of the models' own draws: the main pass, the shadow pass${shadowLights ? '' : ', which no light draws here'}, the depth prepass where the API draws one, and the occluders where WebGPU runs occlusion culling, on desktops and laptops. Compute, post effects, the sky, lines, particles, copies and custom materials are not counted.`,
		...API_NAMES.map((api) => {
			const { causes, occlusion } = report.apis[api];
			const prepass =
				causes.length > 0 ? `a depth prepass for ${causes.join(', ')}` : 'no depth prepass';
			const culling = !APIS[api].culls
				? ''
				: occlusion
					? '; occlusion culling on desktops and laptops'
					: ', no occlusion culling';
			return `  ${APIS[api].name} ${presetName(preset)}: ${prepass}${culling}`;
		}),
	);
	lines.push(
		'',
		`engine memory as the scene loads: texture data, meshes and the engine's base of ${shownMiB(ENGINE_BASE_BYTES)}, against the page's maximum of ${report.choices.memoryMaximumMiB} MiB${report.choices.memoryFrom === 'budget' ? ', from the budget file' : `, the ${presetName(preset)} preset's`}`,
	);
	if (!report.budget)
		lines.push('  Without a budget file nothing fails, and a load over the maximum shows as over.');
	for (const entry of report.engineChecks) {
		const margin = `${shownMiB(entry.max - entry.value)} below the maximum, before what is not counted${entry.verdict === 'warn' ? ', within the uncounted allowance' : ''}`;
		lines.push(
			`  ${entry.verdict}  ${PART_NAMES[entry.part]}, ${DEVICE_CLASSES[entry.devices].name} on ${entry.path}: ${shownMiB(entry.textures)} + ${shownMiB(entry.meshes)} + ${shownMiB(entry.base)} = ${shownMiB(entry.value)}, ${entry.pass ? margin : `${shownExcess(entry.value - entry.max)} over`}${leftOut(entry)}`,
		);
	}
	lines.push(`  not counted: ${NOT_COUNTED}`);
	const lights = lightMapLines(report.lightMaps);
	if (lights.length > 0) lines.push('', ...lights);
	if (report.checks.length > 0) {
		lines.push('', 'limits');
		for (const entry of report.checks) {
			const bytes =
				PATH_LIMITS.includes(/** @type {any} */ (entry.limit)) || entry.limit === 'downloadBytes';
			const shown = (/** @type {number} */ value) => (bytes ? shownMiB(value) : shownCount(value));
			const excess = entry.value - entry.max;
			const result = entry.pass
				? `${shown(entry.value)} within ${shown(entry.max)}`
				: `${shown(entry.value)} over ${shown(entry.max)} by ${bytes ? shownExcess(excess) : shownCount(excess)}`;
			lines.push(
				`  ${entry.verdict}  ${entry.scope}, ${PART_NAMES[entry.part]}, ${LIMIT_NAMES[entry.limit]}${entry.path ? ` on ${entry.path}` : ''}: ${result}${leftOut(entry)}`,
			);
		}
	}
	for (const warning of report.warnings) lines.push(`warning: ${warning}`);
	for (const error of report.errors) lines.push(`error: ${error}`);
	return lines;
}

/**
 * Runs the command.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>} The exit code.
 */
export async function run(args) {
	const { scene, budget, preset, report, root, help } = parseBudgetArgs(args);
	if (help) {
		console.log(HELP);
		return 0;
	}
	const read = readSceneFile(scene);
	const result = await sceneBudget(
		scene,
		preset === undefined ? read : { ...read, preset },
		budget === undefined ? undefined : readBudgetFile(budget),
		root,
	);
	console.log(budgetLines(result).join('\n'));
	if (report) {
		mkdirSync(dirname(report), { recursive: true });
		writeFileSync(report, `${JSON.stringify(result, null, '\t')}\n`);
		console.log(`report written to ${shownPath(report)}`);
	}
	return result.pass ? 0 : 1;
}
