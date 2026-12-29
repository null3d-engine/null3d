// null3d assets: the asset pipeline's commands. Each loads only when it runs.
import { runSubcommand } from './subcommands.js';

/** @import { Subcommands } from './subcommands.js' */

/**
 * The asset commands, each with its summary and its module.
 *
 * @type {Subcommands}
 */
const COMMANDS = {
	optimize: {
		summary:
			'Makes glTF models load and draw faster: quantized, compressed meshes and KTX2 textures',
		load: () => import('./assets/optimize.js'),
	},
	convert: {
		summary: 'Converts .gltf, OBJ, FBX, STL and PLY models, and Draco-compressed ones, to .glb',
		load: () => import('./assets/convert.js'),
	},
	pad: {
		summary:
			"Fills the space between a model's UV islands in its textures, and keeps its geometry as it is",
		load: () => import('./assets/pad.js'),
	},
	audit: {
		summary:
			"Lists the images of models, with their sizes and bytes, and checks them against a budget file's classes",
		load: () => import('./assets/audit.js'),
	},
	'uv-audit': {
		summary:
			"Measures a model's or a page's light map UVs: bounds, triangles outside 0 to 1, without area or overlapping, the overlapping pairs, the gaps between charts and the welded corners",
		load: () => import('./assets/uv-audit.js'),
	},
	'lightmap-report': {
		summary:
			'Reads a light map as the engine loads it, and samples it at each node of the models that it lights: zero light, directions below the surface, holes',
		load: () => import('./assets/lightmap-report.js'),
	},
	'lightmap-diff': {
		summary:
			'Compares two light maps as the engine draws them: payload sizes, zero shares, the radiance texels that got darker or lighter, the directions that turned',
		load: () => import('./assets/lightmap-diff.js'),
	},
	lightmap: {
		summary:
			'Encodes a baked light map from a linear EXR, and traces its main light direction from the light map coordinates and the lights',
		load: () => import('./assets/lightmap.js'),
	},
	'texture-audit': {
		summary:
			"Measures the space between a model's UV islands in each texture, and names the islands that its black would give dark seams",
		load: () => import('./assets/texture-audit.js'),
	},
	budget: {
		summary:
			"Reports a scene's load by class and for its first view: downloads, texture memory, pipelines, triangles and draws",
		load: () => import('./assets/budget.js'),
	},
	'pack-orm': {
		summary: 'Packs occlusion, roughness and metalness maps into one texture',
		load: () => import('./assets/pack-orm.js'),
	},
	masks: {
		summary:
			'Bakes the shared surface masks (occlusion, curvature, porosity and lowness) for a model into RGBA8 images',
		load: () => import('./assets/masks.js'),
	},
	'normal-from-bump': {
		summary: 'Makes a normal map from a height map, such as a bump map',
		load: () => import('./assets/normal-from-bump.js'),
	},
	impostor: {
		summary:
			"Bakes a model's impostor atlases ahead of time, for the @null3d/impostors add-on's cards",
		load: () => import('./assets/impostor.js'),
	},
	env: {
		summary:
			'Makes an environment map from an HDR image: a prefiltered cube map and its diffuse light',
		load: () => import('./assets/env.js'),
	},
};

/**
 * Runs the asset command that `args` names.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export function run(args) {
	return runSubcommand('assets', COMMANDS, args);
}
