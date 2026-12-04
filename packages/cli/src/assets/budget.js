// null3d assets budget: what a scene costs to load, by class and for its first view. It reads a
// scene file that lists the models with their placements, and the light maps and other textures,
// and reports what each class downloads, what its textures hold on each GPU path, the pipelines
// its draws need and the triangles and draws it places. It checks them against the load limits of
// a budget file. Nothing is written but the report.
//
// The texture figures follow the engine's own rules (`@null3d/engine/texture-memory`): the GPU
// format that each KTX2 file becomes on each path, its stored mip levels, the full chain that the
// engine makes for an image, and the copy that a phone keeps. The pipeline keys follow the
// engine's core, as `shaders.js` builds them.
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fullChain, ktx2Format, readKtx2Header, textureBytes } from '@null3d/engine/texture-memory';
import { readArguments, UsageError } from '../args.js';
import { counted, shownPath } from '../text.js';
import { lightMapOf } from './audit.js';
import { headerSize } from './audit-image.js';
import {
	classOf,
	GPU_PATHS,
	LOAD_LIMITS,
	LOAD_PARTS,
	PATH_LIMITS,
	readBudgetFile,
} from './budget-file.js';
import { imageOf, readGltfFile } from './glb-patch.js';
import { lodOf } from './lod-extension.js';
import { glTFIO } from './pipeline.js';
import { budgetWarnings } from './report.js';
import { drawsOf, pipelineKeysOf } from './shaders.js';

/** @import { Budget, GpuPath, LoadLimit, LoadLimits, LoadLimitSet } from './budget-file.js' */

const OPTIONS = /** @type {const} */ ({
	budget: { type: 'string' },
	report: { type: 'string' },
	root: { type: 'string' },
	help: { type: 'boolean', short: 'h', default: false },
});

export const HELP = `Usage: bunx @null3d/cli assets budget <scene.json> [options]

Reports what a scene costs to load, for each class of its models and for the whole scene, in its
first view and in all. The scene file is JSON:

  probeGrid      true when a light probe grid lights the scene
  shadowLights   true when a light of the scene casts shadows
  depthPrepass   true when the scene draws a depth prepass, as WebGL2 does on every preset
  memoryMaximumMiB
                 the engine memory that the page asks for with createEngine's memory option,
                 1024 by default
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
astc for phones and tablets with ASTC and ETC2, etc2 for those with ETC2 alone, and rgba8 for
devices without compressed formats. That counts each texture's mip levels. It gives the texture
data that waits in engine memory until it reaches the GPU, and the copies of the textures' texels
that phones and tablets keep after the upload. It checks the scene's texture data and the copies
in engine memory against the page's maximum, which warns and does not fail. It counts the
pipelines that the models' draws need in the main pass, the shadow pass and the depth prepass, by
the engine's own keys; the engine's other pipelines, such as compute, post effects and the sky,
are not counted. It counts the triangles and draws of each file's placed scene, and of every
level of detail in each file.

A budget file's load limits are checked for each class and for the scene. The command exits with
1 when a limit fails or a file cannot be read.

Options:
  --budget <file.json>   The classes and load limits to check
  --report <file.json>   Also write the report as a JSON file
  --root <folder>        The folder that the scene file's paths start from. Without it, the
                         scene file's folder`;

/**
 * @typedef {object} BudgetArgs
 * @property {string} scene
 * @property {string} [budget]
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
	return {
		scene: resolve(scene),
		...(values.budget !== undefined && { budget: resolve(values.budget) }),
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
 * @property {boolean} probeGrid
 * @property {boolean} shadowLights
 * @property {boolean} depthPrepass
 * @property {number} memoryMaximumMiB The most memory that the page gives the engine.
 * @property {SceneModel[]} models
 * @property {SceneLightMap[]} lightMaps
 * @property {SceneTexture[]} generated
 */

/** The materials that a model of the scene may draw with. */
const SCENE_MATERIALS = /** @type {const} */ (['file', 'light-mapped', 'unlit']);

/**
 * The engine memory in MiB that a page gets without the `memory` option of `createEngine()`: each
 * quality preset's `memoryMaximumMiB` (`packages/engine/src/quality/presets.ts`). A test keeps the
 * two equal.
 */
export const DEFAULT_MEMORY_MAXIMUM_MIB = 1024;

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
		'probeGrid',
		'shadowLights',
		'depthPrepass',
		'memoryMaximumMiB',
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
	return {
		probeGrid: flag('probeGrid', top.probeGrid),
		shadowLights: flag('shadowLights', top.shadowLights),
		depthPrepass: flag('depthPrepass', top.depthPrepass),
		memoryMaximumMiB:
			top.memoryMaximumMiB === undefined
				? DEFAULT_MEMORY_MAXIMUM_MIB
				: whole('memoryMaximumMiB', top.memoryMaximumMiB),
		models,
		lightMaps,
		generated,
	};
}

/** The name of the group of files that no class takes. */
export const NO_CLASS = '(no class)';

/** The GPU paths by name, in the order that reports list them. */
const PATHS = /** @type {GpuPath[]} */ (Object.keys(GPU_PATHS));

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
 * @property {PathBytes} copyBytes The bytes that the devices of each path keep after the upload:
 *   none where they keep no copies. A copy stays where the texels waited.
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
		copyBytes: perPath((path) => (GPU_PATHS[path].copies ? (imageBytes ?? gpuBytes[path]) : 0)),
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
 * @property {{ main: string[], shadow: string[], prepass: string[] }} pipelines Its pipeline keys
 *   in each pass.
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
 * @property {PathBytes} copyBytes The copies that the devices of each path keep, in engine memory and
 *   as the browser's decoded images.
 * @property {{ main: number, shadow: number, prepass: number, total: number }} pipelines The
 *   distinct keys of each pass. The total counts the prepass only where the scene draws one.
 * @property {number} triangles The placed triangles, at full detail.
 * @property {number} draws The placed draws.
 * @property {Geometry} allLevels Every level of detail of each file, times its placements.
 */

/**
 * A load limit as checked.
 *
 * @typedef {object} Check
 * @property {string} scope `scene`, or a class's name.
 * @property {'firstView' | 'scene'} part
 * @property {LoadLimit} limit
 * @property {GpuPath} [path] The GPU path of a limit of bytes on each path.
 * @property {number} value
 * @property {number} max
 * @property {boolean} pass
 */

/**
 * A figure of engine memory as checked against the page's maximum.
 *
 * @typedef {object} EngineCheck
 * @property {'firstView' | 'scene'} part
 * @property {'upload' | 'copies'} figure The texture data that waits for the upload, or the copies
 *   that stay after it.
 * @property {GpuPath} path
 * @property {number} value
 * @property {number} max
 * @property {boolean} pass
 */

/**
 * The report of a scene.
 *
 * @typedef {object} BudgetReport
 * @property {string} scene
 * @property {string | null} budget
 * @property {string} root
 * @property {{ probeGrid: boolean, shadowLights: boolean, depthPrepass: boolean, memoryMaximumMiB: number }} choices
 * @property {Record<GpuPath, { devices: string, copies: boolean }>} paths
 * @property {{ name: string, firstView: Figures, scene: Figures }[]} classes
 * @property {{ firstView: Figures, scene: Figures }} total
 * @property {ModelRecord[]} models
 * @property {FileRecord[]} files
 * @property {TextureRecord[]} textures
 * @property {Check[]} checks
 * @property {EngineCheck[]} engineChecks The scene's engine memory against the page's maximum,
 *   which warns and does not fail the command.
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
 * are data, which wait in engine memory, and which a phone keeps there as the GPU holds them.
 *
 * @param {{ format?: string, width: number, height: number }} radiance
 * @param {boolean} direction
 * @returns {TextureSize}
 */
export function lightMapTexture(radiance, direction) {
	const format = radiance.format === 'rgba16float' ? 'rgba16float' : 'rgba8unorm';
	const { width, height } = radiance;
	const mipDirection = direction && (width > 1 || height > 1);
	return sized(
		width,
		height,
		direction && !mipDirection ? 2 : 1,
		mipDirection ? 2 : 1,
		() => format,
		null,
	);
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
	/** @type {Map<string, FileRecord>} */
	const files = new Map();
	/** @type {Map<string, TextureRecord>} */
	const textures = new Map();
	/** @type {ModelRecord[]} */
	const models = [];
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
			files.set(path, { path, bytes, class: className, firstView });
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
			pipelines: { main: [], shadow: [], prepass: [] },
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
			doc = await io.read(at);
		} catch (error) {
			errors.push(`${path} cannot be read: ${reasonOf(error)}`);
			continue;
		}
		const receiveShadows = scene.shadowLights && entry.receiveShadows;
		const kept = new Set(entry.fileMaterials);
		const keys = { main: new Set(), shadow: new Set(), prepass: new Set() };
		for (const draw of drawsOf(doc, { lodOf })) {
			record.placed.triangles += trianglesOf(draw.prim) * draw.objects;
			record.placed.draws += draw.objects;
			const own = pipelineKeysOf(draw, {
				receiveShadows,
				probeGrid: scene.probeGrid,
				depthPrepass: scene.depthPrepass,
				materials: kept.has(draw.material?.getName() ?? '') ? 'file' : entry.materials,
			});
			for (const key of own.main) keys.main.add(key);
			if (scene.shadowLights && entry.castShadows)
				for (const key of own.shadow) keys.shadow.add(key);
			for (const key of own.prepass) keys.prepass.add(key);
		}
		for (const mesh of doc.getRoot().listMeshes())
			for (const prim of mesh.listPrimitives())
				if (TRIANGLE_MODES.has(prim.getMode())) {
					record.allLevels.triangles += trianglesOf(prim);
					record.allLevels.draws++;
				}
		record.pipelines = {
			main: [...keys.main].sort(),
			shadow: [...keys.shadow].sort(),
			prepass: [...keys.prepass].sort(),
		};
	}
	for (const entry of scene.lightMaps) {
		const at = pathOf(entry.file);
		const path = shown(at);
		const className = classFor(path, entry.class);
		download(at, className, entry.firstView);
		const map = lightMapOf(at, root);
		if (!map) {
			errors.push(`${path} is not a light map in the engine's baked-light format`);
			continue;
		}
		for (const message of map.errors) errors.push(`${path}: ${message}`);
		for (const page of map.images)
			if (page.file) download(resolve(root, page.file), className, entry.firstView);
		const radiance = map.images.find((page) => page.uses[0]?.role === 'lightMap');
		const direction = map.images.some((page) => page.uses[0]?.role === 'lightMapDirection');
		if (radiance)
			texture(path, path, className, entry.firstView, () => lightMapTexture(radiance, direction));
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
		/** @param {'main' | 'shadow' | 'prepass'} pass */
		const keys = (pass) => new Set(placed.flatMap((model) => model.pipelines[pass])).size;
		const main = keys('main');
		const shadow = keys('shadow');
		const prepass = keys('prepass');
		/** @param {(model: ModelRecord) => number} of */
		const placedSum = (of) =>
			placed.reduce((total, model) => total + of(model) * model.placements, 0);
		return {
			files: taken.length,
			downloadBytes: taken.reduce((total, file) => total + file.bytes, 0),
			residentBytes: sum('gpuBytes'),
			engineBytes: {
				upload,
				copies: perPath((path) => (GPU_PATHS[path].copies ? upload[path] : 0)),
			},
			copyBytes: sum('copyBytes'),
			pipelines: {
				main,
				shadow,
				prepass,
				total: main + shadow + (scene.depthPrepass ? prepass : 0),
			},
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
	/** @type {Check[]} */
	const checks = [];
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
						const value = values[path];
						checks.push({ scope, part, limit, path, value, max: most, pass: value <= most });
					}
					continue;
				}
				const value =
					limit === 'pipelines'
						? own.pipelines.total
						: /** @type {number} */ (own[/** @type {'downloadBytes'} */ (limit)]);
				checks.push({ scope, part, limit, value, max, pass: value <= max });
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
	const warnings = budgetWarnings({ etc2: gpu.astc, bc7: gpu.bc7, rgba8: gpu.rgba8 }).map(
		({ preset, limitMiB, bytes, figure }) =>
			`the scene's textures take ${shownMiB(bytes)} of GPU memory on ${figure === 'etc2' ? 'a phone' : 'a desktop GPU'}, past the ${limitMiB} MiB that the ${preset} preset gives textures, so the engine drops their top mip levels there`,
	);
	const maxEngineBytes = scene.memoryMaximumMiB * 2 ** 20;
	/** @type {EngineCheck[]} */
	const engineChecks = LOAD_PARTS.flatMap((part) =>
		ENGINE_FIGURES.flatMap((figure) =>
			PATHS.filter((path) => figure === 'upload' || GPU_PATHS[path].copies).map((path) => {
				const value = total[part].engineBytes[figure][path];
				return { part, figure, path, value, max: maxEngineBytes, pass: value <= maxEngineBytes };
			}),
		),
	);
	for (const entry of engineChecks)
		if (!entry.pass)
			warnings.push(
				`${entry.figure === 'upload' ? `the ${PART_NAMES[entry.part]}'s texture data takes` : `the copies that phones keep of the ${PART_NAMES[entry.part]}'s textures take`} ${shownMiB(entry.value)} of engine memory on ${entry.path}, ${shownExcess(entry.value - entry.max)} past the page's maximum of ${scene.memoryMaximumMiB} MiB, where the engine stops with E1109`,
			);
	return {
		scene: shownPath(scenePath),
		budget: budget ? shownPath(budget.path) : null,
		root: shownPath(root),
		choices: {
			probeGrid: scene.probeGrid,
			shadowLights: scene.shadowLights,
			depthPrepass: scene.depthPrepass,
			memoryMaximumMiB: scene.memoryMaximumMiB,
		},
		paths: perPath((path) => ({
			devices: GPU_PATHS[path].devices,
			copies: GPU_PATHS[path].copies,
		})),
		classes,
		total,
		models,
		files: fileList,
		textures: textureList,
		checks,
		engineChecks,
		warnings,
		errors,
		pass: errors.length === 0 && checks.every((entry) => entry.pass),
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

/** The name of a part of the load in the report. */
const PART_NAMES = { firstView: 'first view', scene: 'whole scene' };

/** The figures of engine memory that the report checks against the page's maximum. */
const ENGINE_FIGURES = /** @type {const} */ (['upload', 'copies']);

/** The name of each figure of engine memory in the report. */
const ENGINE_FIGURE_NAMES = {
	upload: 'the texture data that waits for the upload',
	copies: 'the copies that phones keep',
};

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
 * The lines of one part's figures.
 *
 * @param {string} label
 * @param {Figures} figures
 */
function figureLines(label, figures) {
	/** @param {PathBytes} bytes @param {boolean} [copying] */
	const byPath = (bytes, copying = false) =>
		PATHS.filter((path) => !copying || GPU_PATHS[path].copies)
			.map((path) => `${path} ${shownMiB(bytes[path])}`)
			.join(', ');
	const { main, shadow, prepass, total } = figures.pipelines;
	return [
		`  ${label}: ${counted(figures.files, 'file')}, ${shownMiB(figures.downloadBytes)} to download`,
		`    textures in GPU memory: ${byPath(figures.residentBytes)}`,
		`    texture data in engine memory until the upload: ${byPath(figures.engineBytes.upload)}`,
		`    copies kept after the upload: ${byPath(figures.copyBytes, true)}; in engine memory: ${byPath(figures.engineBytes.copies, true)}`,
		`    pipelines: ${total} (${main} main, ${shadow} shadow, ${prepass} prepass)`,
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
	const { probeGrid, shadowLights, depthPrepass } = report.choices;
	lines.push(
		'',
		`GPU paths: ${PATHS.map((path) => `${path} for ${report.paths[path].devices}`).join('; ')}.`,
		`Pipelines count the keys of the models' own draws: the main pass${probeGrid ? ' with the probe grid' : ''}, the shadow pass${shadowLights ? '' : ', which no light draws here'}, and the depth prepass, ${depthPrepass ? "which counts in the total: WebGL2's, with each draw's own build, and the main pass's keys after it" : "which counts in the total only where the scene draws it: the depth template's keys, as a WebGPU prepass draws them"}. Compute, post effects, the sky, lines, particles, copies and custom materials are not counted.`,
	);
	lines.push(
		'',
		`engine memory of the textures, against the page's maximum of ${report.choices.memoryMaximumMiB} MiB, which the meshes and the engine's own data share`,
	);
	for (const part of LOAD_PARTS)
		for (const figure of ENGINE_FIGURES) {
			const own = report.engineChecks.filter(
				(entry) => entry.part === part && entry.figure === figure,
			);
			const shown = own.map(
				(entry) =>
					`${entry.path} ${shownMiB(entry.value)} (${entry.pass ? `${shownMiB(entry.max - entry.value)} left for the rest` : `${shownExcess(entry.value - entry.max)} over`})`,
			);
			lines.push(`  ${PART_NAMES[part]}, ${ENGINE_FIGURE_NAMES[figure]}: ${shown.join(', ')}`);
		}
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
				`  ${entry.pass ? 'pass' : 'FAIL'}  ${entry.scope}, ${PART_NAMES[entry.part]}, ${LIMIT_NAMES[entry.limit]}${entry.path ? ` on ${entry.path}` : ''}: ${result}`,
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
	const { scene, budget, report, root, help } = parseBudgetArgs(args);
	if (help) {
		console.log(HELP);
		return 0;
	}
	const result = await sceneBudget(
		scene,
		readSceneFile(scene),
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
