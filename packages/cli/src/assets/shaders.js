// The shader list of an optimized model: the permutation bits and the first-use shader files that
// the model's draws need. The tool records the list with the file, so the engine downloads exactly
// those shader files while it loads and builds only those pipelines. The engine compares every
// name against its own tables, so a name that this file names wrongly shows there.
//
// The bits are the ones an asset itself turns on. Bits that a device fixes (DRAW_INDEX, TONE_MAP
// and HALF) and bits that the scene decides during play (RECEIVE_SHADOWS, PREPASS, FXAA, BLOOM
// and the rest) are not part of a file's list.
import {
	KHRMaterialsAnisotropy,
	KHRMaterialsClearcoat,
	KHRMaterialsIridescence,
	KHRMaterialsSheen,
	KHRMaterialsTransmission,
} from '@gltf-transform/extensions';

/**
 * The vertex attribute that holds each vertex's card record in a list of leaf cards: the anchor
 * that its card grows and shrinks about, in the units of the positions, then its card's rank. The
 * engine reads it as the vertex record.
 */
export const CARD_ATTRIBUTE = '_CARD';

/** The asset field that holds the list, beside the engine's other fields in `asset.extras`. */
export const NULL3D_SHADERS = 'NULL3D_shaders';

/**
 * The permutation bits that an asset can turn on, in the engine's bit order, as
 * `permutation::NAMES` of `crates/null3d-gpu/src/drawlist.rs` gives them. A test keeps this list
 * a subset of the engine's names. A bit that no glTF file decides, such as ROW_VALUES, is not
 * here.
 */
export const ASSET_PERMUTATIONS = /** @type {const} */ ([
	'VERTEX_COLOR',
	'ALPHA_MASK',
	'VERTEX_TANGENT',
	'SKIN',
	'MORPH',
	'CARDS',
	'TRANSMISSION',
	'LOD_FADE',
	'COAT_SHEEN',
]);

/**
 * The first-use shader files that an asset can need, as the `[first_use.<feature>]` tables of
 * `crates/null3d-shaders/shaders.toml` name them. A test keeps this list a subset of the engine's
 * features. A feature that no glTF file decides, such as `bloom`, is not here.
 */
export const ASSET_SHADER_FILES = /** @type {const} */ ([
	'cutout',
	'coverage',
	'lod_fade',
	'morph',
	'skinning',
	'cards',
	'transmission',
	'coat_sheen',
]);

/**
 * The mesh templates an asset's draws use, as the shaders of `shaders.toml` name them. A test
 * keeps each name a template the engine builds.
 */
export const ASSET_TEMPLATES = /** @type {const} */ ([
	'lit',
	'standard_maps',
	'unlit',
	'unlit_map',
]);

/**
 * @typedef {object} DrawBucket One pipeline key that the model's draws need: the template, the
 *   mesh's vertex format and the permutation bits the material turns on. Every object that draws
 *   with the key shares one pipeline.
 * @property {string} template
 * @property {string} format The vertex format, such as `uv0+color`, or `position` with none.
 * @property {string[]} permutations
 * @property {string} key The three above as one name for the report.
 * @property {number} objects The objects, instances included, that draw with the key.
 */

/**
 * @typedef {object} ShaderList The list the tool records with a model.
 * @property {string[]} permutations The permutation bits, in the engine's bit order.
 * @property {string[]} features The first-use shader files, in name order.
 * @property {DrawBucket[]} buckets The pipeline keys, most objects first.
 */

/** The maps whose presence makes a lit material use the template with maps. */
const MAP_SLOTS = /** @type {const} */ ([
	'getBaseColorTexture',
	'getMetallicRoughnessTexture',
	'getNormalTexture',
	'getOcclusionTexture',
	'getEmissiveTexture',
]);

/**
 * The material's maps that the file holds, as glTF-Transform's material gives them.
 *
 * @param {import('@gltf-transform/core').Material | null} material
 */
function hasMap(material, /** @type {(typeof MAP_SLOTS)[number]} */ slot) {
	return material !== null && material[slot]() !== null;
}

/**
 * True when the material lets light through: KHR_materials_transmission's factor is above 0.
 *
 * @param {import('@gltf-transform/core').Material | null} material
 */
function transmits(material) {
	const extension = /** @type {{ getTransmissionFactor(): number } | null} */ (
		material?.getExtension(KHRMaterialsTransmission.EXTENSION_NAME) ?? null
	);
	return extension !== null && extension.getTransmissionFactor() > 0;
}

/**
 * True when the material has a clear coat or a sheen: it holds KHR_materials_clearcoat or
 * KHR_materials_sheen, as the engine's glTF reader gives the material the layers then.
 *
 * @param {import('@gltf-transform/core').Material | null} material
 */
function layered(material) {
	const coat = material?.getExtension(KHRMaterialsClearcoat.EXTENSION_NAME) ?? null;
	const sheen = material?.getExtension(KHRMaterialsSheen.EXTENSION_NAME) ?? null;
	const film = material?.getExtension(KHRMaterialsIridescence.EXTENSION_NAME) ?? null;
	const stretch = material?.getExtension(KHRMaterialsAnisotropy.EXTENSION_NAME) ?? null;
	return coat !== null || sheen !== null || film !== null || stretch !== null;
}

/**
 * True when the material's layers above the base have a map. Those maps take the light map's and
 * the specular maps' places, which the engine's map slots include, so a material with one draws
 * with the standard material's maps template.
 *
 * @param {import('@gltf-transform/core').Material | null} material
 */
function hasLayerMap(material) {
	if (material === null) return false;
	/**
	 * @param {string} name
	 * @param {string[]} getters
	 */
	const any = (name, getters) => {
		const extension = /** @type {Record<string, () => unknown> | null} */ (
			material.getExtension(name)
		);
		return extension !== null && getters.some((getter) => extension[getter]?.() != null);
	};
	return (
		any(KHRMaterialsClearcoat.EXTENSION_NAME, [
			'getClearcoatTexture',
			'getClearcoatRoughnessTexture',
			'getClearcoatNormalTexture',
		]) ||
		any(KHRMaterialsSheen.EXTENSION_NAME, ['getSheenColorTexture', 'getSheenRoughnessTexture']) ||
		any(KHRMaterialsIridescence.EXTENSION_NAME, [
			'getIridescenceTexture',
			'getIridescenceThicknessTexture',
		]) ||
		any(KHRMaterialsAnisotropy.EXTENSION_NAME, ['getAnisotropyTexture'])
	);
}

/**
 * The mesh's vertex format, as a name of the attributes that it holds, in the engine's order.
 *
 * @param {import('@gltf-transform/core').Primitive} prim
 * @param {boolean} morph
 */
function formatOf(prim, morph) {
	const names = /** @type {const} */ ([
		['TEXCOORD_0', 'uv0'],
		['TEXCOORD_1', 'uv1'],
		['TANGENT', 'tangent'],
		['COLOR_0', 'color'],
		['JOINTS_0', 'joints'],
		['WEIGHTS_0', 'weights'],
	]);
	/** @type {string[]} */
	const held = names
		.filter(([attribute]) => prim.getAttribute(attribute) !== null)
		.map(([, name]) => name);
	if (morph) held.push('morph');
	if (holdsCards(prim)) held.push('cards');
	return held.join('+');
}

/**
 * True for a primitive whose vertices hold their leaf cards' records, which the engine's mesh
 * shaders thin the cards by.
 *
 * @param {import('@gltf-transform/core').Primitive} prim
 */
const holdsCards = (prim) => prim.getAttribute(CARD_ATTRIBUTE) !== null;

/**
 * True for a primitive whose cards the engine thins: one with card records whose material does
 * not blend. The engine sorts blended draws on the CPU and draws their cards whole.
 *
 * @param {import('@gltf-transform/core').Primitive} prim
 * @param {import('@gltf-transform/core').Material | null} material
 */
const thinsCards = (prim, material) => holdsCards(prim) && material?.getAlphaMode() !== 'BLEND';

/**
 * The template that draws a primitive, as the engine picks it from the material and the mesh:
 * an unlit material with its base color map draws with `unlit_map`, any other lit material with a
 * map and texture coordinates with `standard_maps`, and the rest with `lit` or `unlit`.
 *
 * @param {import('@gltf-transform/core').Primitive} prim
 * @param {import('@gltf-transform/core').Material | null} material
 */
function templateOf(prim, material) {
	const unlit = material !== null && material.getExtension('KHR_materials_unlit') !== null;
	const uvs = prim.getAttribute('TEXCOORD_0') !== null;
	if (unlit) return uvs && hasMap(material, 'getBaseColorTexture') ? 'unlit_map' : 'unlit';
	if (!uvs) return 'lit';
	return MAP_SLOTS.some((slot) => hasMap(material, slot)) || hasLayerMap(material)
		? 'standard_maps'
		: 'lit';
}

/**
 * The permutation bits and shader files that one drawn primitive needs.
 *
 * @param {object} draw
 * @param {import('@gltf-transform/core').Primitive} draw.prim
 * @param {import('@gltf-transform/core').Material | null} draw.material
 * @param {boolean} draw.skinned
 * @param {boolean} draw.fades True when the node's levels hand over in a fading band.
 * @returns {{ bits: string[], files: string[] }}
 */
function needsOf({ prim, material, skinned, fades }) {
	const bits = [];
	const files = [];
	const morph = prim.listTargets().length > 0;
	const masked = material?.getAlphaMode() === 'MASK';
	const cards = thinsCards(prim, material);
	if (prim.getAttribute('COLOR_0') !== null) bits.push('VERTEX_COLOR');
	if (masked) bits.push('ALPHA_MASK');
	// The core reads the mesh's tangents in the maps template alone, where a normal map draws.
	if (
		templateOf(prim, material) === 'standard_maps' &&
		hasMap(material, 'getNormalTexture') &&
		prim.getAttribute('TANGENT') !== null
	)
		bits.push('VERTEX_TANGENT');
	if (skinned) bits.push('SKIN');
	if (morph) bits.push('MORPH');
	if (cards) bits.push('CARDS');
	if (transmits(material)) bits.push('TRANSMISSION');
	if (fades) bits.push('LOD_FADE');
	if (layered(material)) bits.push('COAT_SHEEN');
	if (skinned) files.push('skinning');
	if (morph) files.push('morph');
	if (cards) files.push('cards');
	// A masked material's edges fade by alpha to coverage on a page that draws with MSAA, as the
	// engine's materials from glTF files do by default.
	if (masked) files.push('cutout', 'coverage');
	if (transmits(material)) files.push('transmission');
	if (fades) files.push('lod_fade');
	if (layered(material)) files.push('coat_sheen');
	return { bits, files };
}

/**
 * True when a node's levels of detail hand over in a fading band. A file that gives a level both
 * its measured error and the screen coverage that follows from it switches at once, since the
 * change is under a pixel at the switch. A hand-set error, or a coverage alone, keeps the band.
 * The engine's glTF loader reads a file's levels by this rule, so this reads the same shapes: it
 * counts the level nodes up to the first one without a mesh, takes a list only where it reaches
 * that count and holds numbers throughout, and gives a node with no measure no levels at all.
 *
 * @param {any} lod
 */
function levelsFade(lod) {
	const levelNodes = lod.listLevels?.() ?? [];
	let count = 0;
	for (const level of levelNodes) {
		if (!level.getMesh?.()) break;
		count++;
	}
	// A node whose levels carry no measure draws its base mesh alone: the loader gives it no levels,
	// so no band ever runs.
	if (count === 0) return false;
	/** @param {number[]} list */
	const reaches = (list) =>
		list.length >= count && list.every((value) => typeof value === 'number');
	const errors = reaches(lod.getErrors?.() ?? []);
	const coverage = reaches(lod.getCoverage?.() ?? []);
	if (!errors && !coverage) return false;
	return !(errors && coverage);
}

/**
 * One primitive that a node draws: its material, whether its node is skinned and whether its levels
 * fade, and the objects that draw it, instances included.
 *
 * @typedef {object} Draw
 * @property {import('@gltf-transform/core').Node} node
 * @property {import('@gltf-transform/core').Primitive} prim
 * @property {import('@gltf-transform/core').Material | null} material
 * @property {boolean} skinned
 * @property {boolean} fades
 * @property {number} objects
 */

/**
 * Every triangle primitive that the document's scenes draw, once per node, with the objects that
 * draw it: the instances of an instancing node, or one. The engine draws points and lines from no
 * glTF file, and a node's lower levels of detail take its place only at a distance.
 *
 * @param {import('@gltf-transform/core').Document} doc
 * @param {{ lodOf: (node: import('@gltf-transform/core').Node) => unknown }} levels `lodOf` of
 *   `lod-extension.js`, which gives a node's levels of detail.
 * @returns {Draw[]}
 */
export function drawsOf(doc, { lodOf }) {
	/** @type {Draw[]} */
	const draws = [];
	/** @param {import('@gltf-transform/core').Node} node */
	const visit = (node) => {
		const mesh = node.getMesh();
		if (mesh) {
			const skinned = node.getSkin() !== null;
			const lod = lodOf(node);
			const fades = lod !== null && levelsFade(lod);
			const instancing = /** @type {any} */ (node.getExtension('EXT_mesh_gpu_instancing'));
			const objects = instancing ? (instancing.listAttributes()[0]?.getCount() ?? 0) : 1;
			for (const prim of mesh.listPrimitives())
				if (TRIANGLE_MODES.has(prim.getMode()))
					draws.push({ node, prim, material: prim.getMaterial(), skinned, fades, objects });
		}
		for (const child of node.listChildren()) visit(child);
	};
	for (const scene of doc.getRoot().listScenes())
		for (const node of scene.listChildren()) visit(node);
	return draws;
}

/** The primitive modes that draw triangles: lists, strips and fans. */
const TRIANGLE_MODES = new Set([4, 5, 6]);

/**
 * The shader list of a document, after every step that changes what it draws: the permutation
 * bits, the first-use shader files and the pipeline keys of its draws.
 *
 * @param {import('@gltf-transform/core').Document} doc
 * @param {{ lodOf: (node: import('@gltf-transform/core').Node) => unknown }} levels `lodOf` of
 *   `lod-extension.js`, which gives a node's levels of detail.
 * @returns {ShaderList}
 */
export function shaderList(doc, levels) {
	const bits = new Set();
	const files = new Set();
	/** @type {Map<string, DrawBucket>} */
	const buckets = new Map();
	for (const { prim, material, skinned, fades, objects } of drawsOf(doc, levels)) {
		const { bits: own, files: needed } = needsOf({ prim, material, skinned, fades });
		const template = templateOf(prim, material);
		const format = formatOf(prim, prim.listTargets().length > 0);
		const key = `${template} ${format || 'position'} ${
			ASSET_PERMUTATIONS.filter((bit) => own.includes(bit)).join('+') || 'plain'
		}`;
		const bucket = buckets.get(key) ?? { template, format, permutations: own, key, objects: 0 };
		bucket.objects += objects;
		buckets.set(key, bucket);
		for (const bit of own) bits.add(bit);
		for (const file of needed) files.add(file);
	}
	return {
		permutations: ASSET_PERMUTATIONS.filter((bit) => bits.has(bit)),
		features: ASSET_SHADER_FILES.filter((file) => files.has(file)),
		buckets: [...buckets.values()].sort(
			(a, b) => b.objects - a.objects || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
		),
	};
}

/**
 * The value of each permutation bit that an asset turns on, as `permutation` of
 * `crates/null3d-gpu/src/drawlist.rs` gives it, with the bits that the passes add. A test keeps
 * each value the engine's.
 */
export const PERMUTATION_BITS = /** @type {const} */ ({
	VERTEX_COLOR: 4,
	ALPHA_MASK: 16,
	RECEIVE_SHADOWS: 32,
	SKIN: 64,
	MORPH: 128,
	VERTEX_TANGENT: 512,
	CARDS: 1 << 18,
	PREPASS: 4096,
	CASTER_OFFSET: 16384,
	LOD_FADE: 1 << 19,
	TRANSMISSION: 1 << 23,
	COAT_SHEEN: 1 << 30,
});

/**
 * The draw state bits that a material from a glTF file sets, as `state_flags` of
 * `crates/null3d-gpu/src/drawlist.rs` gives them. A test keeps each value the engine's.
 */
export const STATE_BITS = /** @type {const} */ ({
	CULL_NONE: 1,
	CULL_FRONT: 4,
	NO_DEPTH_WRITE: 8,
	BLEND_NORMAL: 32,
	DEPTH_EQUAL: 128,
	NO_COLOR_WRITE: 256,
	ALPHA_TO_COVERAGE: 512,
});

/** The format bit of the vertex record: a mesh's morph data, or its leaf cards' records. */
export const MORPH_FORMAT_BIT = 1 << 27;

/** The format bit that marks a vertex record as the records of leaf cards. */
export const CARDS_FORMAT_BIT = 1 << 29;

/**
 * Each vertex attribute in vertex order, as `vertex::ATTRIBUTES` of
 * `crates/null3d-gpu/src/drawlist.rs` gives it: its glTF name, its format bit (0 for one that
 * every format has), the first bit of its type field, and its types by the field's value. A test
 * keeps each the engine's. The last is the vertex record, which a list of leaf cards fills with
 * its card records, as floats or plain 16-bit integers.
 */
export const VERTEX_ATTRIBUTES = /** @type {const} */ ([
	['POSITION', 0, 6, [0, 1, 2, 3, 4, 5, 6, 7, 8]],
	['NORMAL', 0, 10, [0, 2, 4]],
	['TEXCOORD_0', 1, 12, [0, 1, 2, 3, 4, 5, 6, 7, 8]],
	['TEXCOORD_1', 2, 16, [0, 1, 2, 3, 4, 5, 6, 7, 8]],
	['TANGENT', 4, 20, [0, 2, 4]],
	['COLOR_0', 8, 22, [0, 1, 3]],
	['JOINTS_0', 16, 24, [5, 7]],
	['WEIGHTS_0', 32, 25, [0, 1, 3]],
	[CARD_ATTRIBUTE, MORPH_FORMAT_BIT, 28, [0, 7]],
]);

/**
 * The vertex type of each glTF component type, as `vertex::Type` of
 * `crates/null3d-gpu/src/drawlist.rs` codes it: read as fractions, and read as whole numbers. A
 * test keeps each the engine's.
 */
export const VERTEX_TYPES = /** @type {const} */ ({
	5126: { fraction: 0, whole: 0 },
	5121: { fraction: 1, whole: 5 },
	5120: { fraction: 2, whole: 6 },
	5123: { fraction: 3, whole: 7 },
	5122: { fraction: 4, whole: 8 },
});

/**
 * A primitive's vertex format as the engine's core builds it: the bit of each attribute it holds,
 * and the type field of each attribute's stored type. The engine keeps a glTF file's component
 * types, so a quantized mesh draws with another pipeline than a float one. An integer attribute
 * reads as fractions where its accessor is normalized, which glTF demands of the attributes that
 * the engine always reads so: the normals, tangents, colors and weights. A list of leaf cards
 * holds its records in the vertex record, as floats or plain 16-bit integers.
 *
 * @param {import('@gltf-transform/core').Primitive} prim
 */
export function vertexFormatOf(prim) {
	let format = prim.listTargets().length > 0 ? MORPH_FORMAT_BIT : 0;
	if (prim.getAttribute(CARD_ATTRIBUTE) !== null) format |= CARDS_FORMAT_BIT;
	for (const [name, bit, shift, types] of VERTEX_ATTRIBUTES) {
		const accessor = prim.getAttribute(name);
		if (accessor === null) continue;
		format |= bit;
		const type =
			VERTEX_TYPES[/** @type {keyof typeof VERTEX_TYPES} */ (accessor.getComponentType())];
		if (!type) continue;
		const field = /** @type {readonly number[]} */ (types).indexOf(
			accessor.getNormalized() ? type.fraction : type.whole,
		);
		if (field > 0) format |= field << shift;
	}
	return format;
}

/** The permutation bits whose builds have no fading level: their levels switch at once. */
const NO_FADE = PERMUTATION_BITS.SKIN | PERMUTATION_BITS.MORPH | PERMUTATION_BITS.TRANSMISSION;

/**
 * A pipeline key as the engine's pipeline list prints it: the template's name, then the
 * permutation and the draw state as eight hex digits each, then the vertex format.
 *
 * @param {string} template
 * @param {number} permutation
 * @param {number} state
 * @param {number} format
 */
const keyText = (template, permutation, state, format) =>
	`${template} 0x${(permutation >>> 0).toString(16).padStart(8, '0')} 0x${state
		.toString(16)
		.padStart(8, '0')} ${format}`;

/** @typedef {'file' | 'light-mapped' | 'unlit'} SceneMaterials */

/**
 * The scene's choices that change a draw's pipelines and that no model file decides.
 *
 * @typedef {object} DrawScene
 * @property {boolean} [receiveShadows] The scene's shadow lights cast onto the draw.
 * @property {SceneMaterials} [materials] The materials that the draw takes: the
 *   file's own, as the engine's glTF loader makes them; standard materials that the page builds
 *   with the file's maps and values and a baked light map; or plain unlit materials that the page
 *   builds with the file's base color map. The page's materials take the engine's defaults for
 *   what it does not give, so they read no vertex colors, have no layers and write depth where
 *   they blend. An unlit one is opaque and shows its front faces alone.
 * @property {Prepass} [prepass] The depth prepass that the frame draws: none; WebGPU's, which
 *   draws each draw's depth with the depth template; or WebGL2's, which draws it with the draw's
 *   own build and the prepass bit. A draw whose depth the prepass draws then shades only where its
 *   depth equals the prepass's, and writes none. With no prepass, the prepass keys are the ones
 *   that WebGPU's would draw.
 * @property {boolean} [surfaceMask] The depth prepass also writes the bounce light's surface term,
 *   so its pipelines write color.
 */

/**
 * The depth prepass of a frame, as the engine's core names it (`Prepass` in `pipelines.rs`): `off`,
 * `depth-template` on WebGPU, or `own-vertex-shader` on WebGL2.
 *
 * @typedef {'off' | 'depth-template' | 'own-vertex-shader'} Prepass
 */

/** The bits that the page's materials keep of the file's: the mask, and the mesh's own. */
const BUILT_BITS =
	PERMUTATION_BITS.ALPHA_MASK |
	PERMUTATION_BITS.VERTEX_TANGENT |
	PERMUTATION_BITS.SKIN |
	PERMUTATION_BITS.MORPH |
	PERMUTATION_BITS.CARDS;

/** The bits of the mesh itself, which every template and pass that draws it keeps. */
const MESH_BITS = PERMUTATION_BITS.SKIN | PERMUTATION_BITS.MORPH | PERMUTATION_BITS.CARDS;

/**
 * The pipelines that a draw needs, as the engine's core keys them, in each pass: the camera's
 * main pass (`rows_pipeline_of` and `receiving` in `crates/null3d-render/src/frame.rs`, with
 * the shadow pass of a caster (`caster_of`), the depth
 * prepass (`DrawKey::prepass` and `opaque_with` in `pipelines.rs`), and the occluders of WebGPU's
 * occlusion culling (`occluder` in `pipelines.rs`). The occluders draw the depth template's key of
 * the prepass in a pass of depth alone and one sample, so their pipelines are others than the
 * prepass's under the same key. A material that blends and shows both faces draws its back faces
 * and then its front faces, with a pipeline each. A level that fades draws with a second key in
 * the band where it hands over (`fade_key` in `levels.rs`). The bits that a device decides, such
 * as the builds that index draws or halve floats, are not here.
 *
 * @param {Draw} draw
 * @param {DrawScene} [scene]
 * @returns {{ main: string[], shadow: string[], prepass: string[], occluders: string[] }}
 */
export function pipelineKeysOf(
	{ prim, material, skinned, fades },
	{
		receiveShadows = false,
		materials = 'file',
		prepass: drawnPrepass = 'off',
		surfaceMask = false,
	} = {},
) {
	const uv0 = prim.getAttribute('TEXCOORD_0') !== null;
	const baseMap = hasMap(material, 'getBaseColorTexture');
	const { bits } = needsOf({ prim, material, skinned, fades: false });
	let permutation = bits.reduce(
		(sum, bit) => sum | PERMUTATION_BITS[/** @type {keyof typeof PERMUTATION_BITS} */ (bit)],
		0,
	);
	let template = templateOf(prim, material);
	let blends = material?.getAlphaMode() === 'BLEND';
	let doubleSided = material?.getDoubleSided() ?? false;
	// A glTF material that blends writes no depth, as three.js's loader makes it.
	let depthWrite = !blends;
	if (materials === 'unlit') {
		template = uv0 && baseMap ? 'unlit_map' : 'unlit';
		permutation &= MESH_BITS;
		blends = false;
		doubleSided = false;
		depthWrite = true;
	} else if (materials === 'light-mapped') {
		// The light map is a live map, so a lit material takes the maps template where the mesh has
		// texture coordinates.
		if (uv0) template = 'standard_maps';
		permutation &= BUILT_BITS;
		depthWrite = true;
	}
	const lights = template === 'lit' || template === 'standard_maps';
	if (receiveShadows && lights) permutation |= PERMUTATION_BITS.RECEIVE_SHADOWS;
	const format = vertexFormatOf(prim);
	const masked = permutation & PERMUTATION_BITS.ALPHA_MASK;
	// A masked material fades its edges by alpha to coverage, as the engine's materials do unless
	// told otherwise.
	const state =
		(doubleSided ? STATE_BITS.CULL_NONE : 0) |
		(blends ? STATE_BITS.BLEND_NORMAL : 0) |
		(depthWrite ? 0 : STATE_BITS.NO_DEPTH_WRITE) |
		(masked ? STATE_BITS.ALPHA_TO_COVERAGE : 0);
	const faces =
		blends && doubleSided
			? [(state & ~STATE_BITS.CULL_NONE) | STATE_BITS.CULL_FRONT, state & ~STATE_BITS.CULL_NONE]
			: [state];
	const drawnTemplate = `instanced_${template}`;
	const fading = fades && (permutation & NO_FADE) === 0;
	const variants = fading ? [permutation, permutation | PERMUTATION_BITS.LOD_FADE] : [permutation];
	// The prepass draws the depth of an opaque draw that writes it, without a mask, transmission
	// or a fade between levels.
	const unfit =
		PERMUTATION_BITS.ALPHA_MASK | PERMUTATION_BITS.TRANSMISSION | PERMUTATION_BITS.LOD_FADE;
	/** @param {number} bitsOf */
	const prepassFits = (bitsOf) => !blends && depthWrite && (bitsOf & unfit) === 0;
	const afterPrepass = STATE_BITS.DEPTH_EQUAL | STATE_BITS.NO_DEPTH_WRITE;
	const main = faces.flatMap((own) =>
		variants.map((bitsOf) =>
			keyText(
				drawnTemplate,
				bitsOf,
				drawnPrepass !== 'off' && prepassFits(bitsOf) ? own | afterPrepass : own,
				format,
			),
		),
	);
	const cutout = masked ? (uv0 && baseMap ? 'shadow_cutout_map' : 'shadow_cutout') : 'shadow_depth';
	const shadow = [
		keyText(
			cutout,
			(doubleSided ? 0 : PERMUTATION_BITS.CASTER_OFFSET) |
				(masked ? masked | (permutation & PERMUTATION_BITS.VERTEX_COLOR) : 0) |
				(permutation & PERMUTATION_BITS.CARDS),
			doubleSided ? STATE_BITS.CULL_NONE : STATE_BITS.CULL_FRONT,
			format,
		),
	];
	const fits = prepassFits(permutation);
	const cull = state & STATE_BITS.CULL_NONE;
	/** @param {number} depthState */
	const depthTemplate = (depthState) =>
		keyText(
			'shadow_depth',
			PERMUTATION_BITS.PREPASS | (permutation & (PERMUTATION_BITS.SKIN | PERMUTATION_BITS.CARDS)),
			depthState,
			format,
		);
	// While the bounce light draws, the prepass writes its surface term, so it writes color.
	const prepassState = cull | (surfaceMask ? 0 : STATE_BITS.NO_COLOR_WRITE);
	const prepass = !fits
		? []
		: drawnPrepass === 'own-vertex-shader'
			? [keyText(drawnTemplate, permutation | PERMUTATION_BITS.PREPASS, prepassState, format)]
			: [depthTemplate(prepassState)];
	// The occluders write depth alone, whichever prepass the frame draws.
	const occluders = fits ? [depthTemplate(cull | STATE_BITS.NO_COLOR_WRITE)] : [];
	return { main, shadow, prepass, occluders };
}

/**
 * Records the list with the document, under `asset.extras.NULL3D_shaders`, where the engine reads
 * it when it loads the file.
 *
 * @param {import('@gltf-transform/core').Document} doc
 * @param {ShaderList} list
 */
export function writeShaderList(doc, list) {
	const asset = doc.getRoot().getAsset();
	const extras = /** @type {Record<string, unknown>} */ (asset.extras ?? {});
	extras[NULL3D_SHADERS] = { permutations: list.permutations, features: list.features };
	asset.extras = extras;
}

/**
 * The list that a document already holds, or null when it holds none.
 *
 * @param {import('@gltf-transform/core').Document} doc
 * @returns {{ permutations: string[], features: string[] } | null}
 */
export function recordedShaderList(doc) {
	const extras = /** @type {Record<string, unknown>} */ (doc.getRoot().getAsset().extras ?? {});
	const held = /** @type {any} */ (extras[NULL3D_SHADERS]);
	if (typeof held !== 'object' || held === null) return null;
	return {
		permutations: Array.isArray(held.permutations) ? held.permutations.map(String) : [],
		features: Array.isArray(held.features) ? held.features.map(String) : [],
	};
}
