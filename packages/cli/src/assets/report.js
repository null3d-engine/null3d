// The budget report of an optimized model: what it draws, what it downloads and what its textures
// take in GPU memory on each family of devices.
import { MOBILE_TEXTURE_MEMORY_MIB } from '@null3d/engine/quality-presets';
import { fullChain, ktx2Format, textureBytes } from '@null3d/engine/texture-memory';
import { counted } from '../text.js';
import { BLOCK } from './images.js';
import { lightUvLines } from './light-uv-check.js';

/** @import { Document, Mesh, Node } from '@gltf-transform/core' */
/** @import { BakeSkip, TextureRecord } from './textures.js' */
/** @import { SpatialReport } from './spatial.js' */
/** @import { DedupReport } from './dedup.js' */
/** @import { CardMesh, CardSkip, MeshLevels } from './levels.js' */
/** @import { ClusterSummary } from './clusters.js' */
/** @import { DrawBucket, ShaderList } from './shaders.js' */
/** @import { LightUvReport } from './light-uv-check.js' */

/**
 * @typedef {object} TextureGroup Textures of one size, format and color space. The engine keeps
 * each such group in texture arrays of up to 256 layers.
 * @property {string} key Such as `1024x1024 etc1s srgb`.
 * @property {number} count
 */

/**
 * @typedef {object} TextureBytes One texture's GPU memory on each family of devices.
 * @property {string} name The texture's name in the model, or its image's address.
 * @property {number} width
 * @property {number} height
 * @property {'etc1s' | 'uastc'} codec
 * @property {number} etc2
 * @property {number} bc7
 * @property {number} rgba8
 */

/**
 * @typedef {object} ModelReport
 * @property {string} name The model's file name.
 * @property {number} inputBytes The source file with the files it names.
 * @property {number} outputBytes The model file with its texture files.
 * @property {number} modelBytes The model file alone.
 * @property {number} meshes The meshes that the scene draws at full detail.
 * @property {number} parts Their triangle lists and other primitives: one draw each per object.
 * @property {number} objects Nodes that draw a mesh, with each instance of an instancing node.
 * @property {number} triangles The triangles that the scene draws at full detail.
 * @property {number} vertices The vertices that the file stores.
 * @property {number} lodMeshes Meshes with levels of detail.
 * @property {number[]} lodTriangles The triangles of each mesh's levels, the full meshes first,
 *   added up level by level: the second figure adds each mesh's first lower level.
 * @property {{ name: string, cards: number, size: number, floor: number, shares: number[] }[]} leafCards
 *   The meshes whose cards the engine thins: each one's name, its card count, its median card's
 *   size in the units of the input's positions, the least share of its card area that it keeps,
 *   and the share of the card area that each of its levels keeps.
 * @property {CardSkip[]} wholeCards The meshes with a cut-out list of cards that keep every card,
 *   and why.
 * @property {ClusterSummary} clusters The trees of cluster patches: the meshes, the patches, the
 *   leaf patches, the triangles that every patch adds up to against the base mesh's, and the
 *   bytes that the trees take.
 * @property {{ name: string, bytes: number, kind: 'level' | 'band' }[]} stages The files that the
 *   model downloads after itself, each with the bytes it takes and whether it holds a level of
 *   detail or a band of a cluster tree.
 * @property {DedupReport} merged The parts that merged into an equal part.
 * @property {SpatialReport} spatial Blockers and stored trees.
 * @property {{ min: number[], max: number[] }} bounds The scene's box in its own space.
 * @property {TextureRecord[]} textures
 * @property {BakeSkip[]} unbaked Materials with a normal map and a metal-rough map whose roughness
 *   levels did not take the bake, and why.
 * @property {string[]} partialBlocks Textures that the model had as KTX2 files whose sides are
 *   not whole blocks of 4 texels, which the engine loads uncompressed.
 * @property {TextureGroup[]} textureGroups
 * @property {{ texels: number, gutter: number | null, unpadded: string[] }} texturePadding The
 *   ring of texels that the textures' UV islands got, or 0 when none got one; the share of their
 *   source images' texels that lay outside every island, or null when the tool looked at none;
 *   and, with padding on, the textures whose gutter the tool left as it was, since no triangle
 *   reads them or their KTX2 files stay as they are.
 * @property {TextureBytes[]} textureBytes Each texture's GPU memory, in the order of `textures`.
 * @property {{ etc2: number, bc7: number, rgba8: number }} textureMemory The textures' GPU
 *   memory in bytes with every mip level: where the GPU takes ETC2 and ASTC, as phones, tablets
 *   and Macs do; where it takes only BC7, as most Windows PCs do; and with no compressed format.
 *   A texture whose sides are not whole blocks counts as uncompressed in each.
 * @property {number} textureMs The CPU time that the texture encodes took.
 * @property {number} ms The time the whole model took.
 * @property {string[]} [droppedExtensions] The extensions that the input names and the output
 *   does not: the tool cannot keep data it does not understand, so it names each one.
 * @property {number[]} [droppedExtras] The input texture entries whose extras the output has no
 *   entry for, as one texture serves every entry that names one image.
 * @property {{ permutations: string[], features: string[] }} shaders The permutation bits and the
 *   first-use shader files that the model's draws need, which the tool records with the file.
 * @property {DrawBucket[]} buckets The pipeline keys that the model's draws need, most objects
 *   first. Every object that draws with one key shares one pipeline.
 * @property {PresetWarning[]} budgetWarnings The quality presets whose texture memory budget the
 *   model's textures pass.
 * @property {LightUvReport} [lightUvs] The light UV check, when the command ran it.
 */

/**
 * @typedef {object} PresetWarning A quality preset whose texture memory budget the model's
 *   textures pass on the devices that the preset serves.
 * @property {QualityPresetName} preset
 * @property {number} limitMiB The preset's texture memory budget in MiB.
 * @property {number} bytes The texture memory that passes it.
 * @property {'etc2' | 'bc7'} figure Which memory figure passes it: ETC2 or ASTC on phones and
 *   tablets, or BC7 on computers.
 */

/**
 * @typedef {object} SharedTexture A texture file that several models of one run read.
 * @property {string} file The file's path from the output folder, such as
 *   `textures/<name>.ktx2`.
 * @property {string[]} models The models that read it, by their paths from the output folder.
 */

/** The quality presets from the lightest to the heaviest, as the engine names them. */
export const PRESET_NAMES = /** @type {const} */ (['low', 'medium', 'high', 'ultra']);

/** Bytes in a mebibyte. */
const MIB = 1024 * 1024;

/** @typedef {(typeof PRESET_NAMES)[number]} QualityPresetName */

/**
 * The GPU memory in MiB that each preset gives textures, from Low to Ultra: the engine's
 * `textureMemoryMiB` setting (`packages/engine/src/quality/presets.ts`). Ultra has no limit. A test
 * keeps the two equal.
 */
export const PRESET_TEXTURE_MEMORY_MIB = [256, 512, 1024, Number.POSITIVE_INFINITY];

/**
 * True when a texture's sides are whole blocks, which the engine needs to keep it compressed.
 *
 * @param {Pick<TextureRecord, 'width' | 'height'>} texture
 */
export const wholeBlocks = ({ width, height }) => width % BLOCK === 0 && height % BLOCK === 0;

/** The compressed formats of phones and Apple GPUs, and of desktop GPUs. */
const PHONE = { astc: true, etc2: true };
const DESKTOP = { bc: true };

/**
 * One texture's GPU memory on each family of devices, with every mip level, in the format that the
 * engine's KTX2 loader picks there: ETC2 or ASTC on a phone, BC7 on a desktop GPU, and RGBA8 on a
 * device with neither, or for a texture whose sides are not whole blocks.
 *
 * @param {Pick<TextureRecord, 'width' | 'height' | 'codec' | 'alpha'>} texture
 */
export function textureBytesOf(texture) {
	const { width, height } = texture;
	const levels = fullChain(width, height);
	/** @param {import('@null3d/engine/texture-memory').FormatFamilies} families */
	const on = (families) => textureBytes(ktx2Format(families, texture), width, height, 1, levels);
	return { etc2: on(PHONE), bc7: on(DESKTOP), rgba8: on({}) };
}

/**
 * The GPU memory of a set of textures on each family of devices.
 *
 * @param {readonly TextureRecord[]} textures
 */
export function textureMemory(textures) {
	const memory = { etc2: 0, bc7: 0, rgba8: 0 };
	for (const texture of textures) {
		const bytes = textureBytesOf(texture);
		memory.etc2 += bytes.etc2;
		memory.bc7 += bytes.bc7;
		memory.rgba8 += bytes.rgba8;
	}
	return memory;
}

/**
 * The groups of textures that share a size, a format and a color space.
 *
 * @param {readonly TextureRecord[]} textures
 * @returns {TextureGroup[]}
 */
export function textureGroups(textures) {
	/** @type {Map<string, number>} */
	const groups = new Map();
	for (const t of textures) {
		const space = t.kind === 'color' ? 'srgb' : 'linear';
		const key = `${t.width}x${t.height} ${t.codec} ${t.kind === 'kept' ? 'kept' : space}`;
		groups.set(key, (groups.get(key) ?? 0) + 1);
	}
	return [...groups]
		.map(([key, count]) => ({ key, count }))
		.sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : 1));
}

/**
 * A column-major 4 x 4 matrix from a translation, a rotation and a scale.
 *
 * @param {ArrayLike<number>} t
 * @param {ArrayLike<number>} r x, y, z, w.
 * @param {ArrayLike<number>} s
 * @returns {number[]}
 */
function trsMatrix(t, r, s) {
	const [x, y, z, w] = /** @type {[number, number, number, number]} */ (Array.from(r));
	const [sx, sy, sz] = /** @type {[number, number, number]} */ (Array.from(s));
	return [
		(1 - 2 * (y * y + z * z)) * sx,
		2 * (x * y + z * w) * sx,
		2 * (x * z - y * w) * sx,
		0,
		2 * (x * y - z * w) * sy,
		(1 - 2 * (x * x + z * z)) * sy,
		2 * (y * z + x * w) * sy,
		0,
		2 * (x * z + y * w) * sz,
		2 * (y * z - x * w) * sz,
		(1 - 2 * (x * x + y * y)) * sz,
		0,
		/** @type {number} */ (t[0]),
		/** @type {number} */ (t[1]),
		/** @type {number} */ (t[2]),
		1,
	];
}

/**
 * The product of two column-major 4 x 4 matrices.
 *
 * @param {ArrayLike<number>} a
 * @param {ArrayLike<number>} b
 */
function multiply(a, b) {
	const out = new Array(16).fill(0);
	for (let c = 0; c < 4; c++)
		for (let r = 0; r < 4; r++)
			for (let k = 0; k < 4; k++)
				out[c * 4 + r] +=
					/** @type {number} */ (a[k * 4 + r]) * /** @type {number} */ (b[c * 4 + k]);
	return out;
}

/**
 * A point moved by a column-major 4 x 4 matrix.
 *
 * @param {ArrayLike<number>} m
 * @param {ArrayLike<number>} p
 * @returns {[number, number, number]}
 */
function place(m, p) {
	const at = (/** @type {ArrayLike<number>} */ a, /** @type {number} */ i) =>
		/** @type {number} */ (a[i]);
	const [x, y, z] = [at(p, 0), at(p, 1), at(p, 2)];
	return /** @type {[number, number, number]} */ (
		[0, 1, 2].map((r) => at(m, r) * x + at(m, 4 + r) * y + at(m, 8 + r) * z + at(m, 12 + r))
	);
}

/**
 * The matrices of an instancing node's instances.
 *
 * @param {any} instancing
 * @returns {number[][]}
 */
function instanceMatrices(instancing) {
	const count = instancing.listAttributes()[0]?.getCount() ?? 0;
	/** @param {string} semantic @param {number[]} fallback */
	const read = (semantic, fallback) => {
		const accessor = instancing.getAttribute(semantic);
		return (/** @type {number} */ i) => (accessor ? accessor.getElement(i, []) : fallback);
	};
	const t = read('TRANSLATION', [0, 0, 0]);
	const r = read('ROTATION', [0, 0, 0, 1]);
	const s = read('SCALE', [1, 1, 1]);
	return Array.from({ length: count }, (_, i) => trsMatrix(t(i), r(i), s(i)));
}

/**
 * What the scene draws: each node with a mesh, and each instance of an instancing node, draws its
 * mesh's primitives once. The box holds each drawn mesh's box in the scene's space, and each
 * skinned mesh in its bind pose.
 *
 * @param {Document} doc
 */
function drawn(doc) {
	let objects = 0;
	let triangles = 0;
	/** @type {Set<Mesh>} */
	const meshes = new Set();
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	/** @param {readonly number[]} point */
	const include = (point) => {
		point.forEach((v, r) => {
			min[r] = Math.min(/** @type {number} */ (min[r]), v);
			max[r] = Math.max(/** @type {number} */ (max[r]), v);
		});
	};
	/** @param {number[]} matrix @param {Mesh} mesh */
	const grow = (matrix, mesh) => {
		for (const prim of mesh.listPrimitives()) {
			const position = prim.getAttribute('POSITION');
			if (!position) continue;
			const lo = position.getMinNormalized([]);
			const hi = position.getMaxNormalized([]);
			for (let corner = 0; corner < 8; corner++) {
				include(
					place(
						matrix,
						[0, 1, 2].map((k) => ((corner >> k) & 1 ? hi[k] : lo[k]) ?? 0),
					),
				);
			}
		}
	};
	/**
	 * Grows the box by each vertex of a skinned mesh in its bind pose: the joints' matrices times
	 * their inverse bind matrices, mixed by the vertex's weights.
	 *
	 * @param {import('@gltf-transform/core').Skin} skin
	 * @param {Mesh} mesh
	 */
	const growSkinned = (skin, mesh) => {
		const binds = skin.getInverseBindMatrices();
		const joints = skin
			.listJoints()
			.map((joint, j) =>
				multiply(
					joint.getWorldMatrix(),
					binds ? binds.getElement(j, []) : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
				),
			);
		for (const prim of mesh.listPrimitives()) {
			const position = prim.getAttribute('POSITION');
			const index = prim.getAttribute('JOINTS_0');
			const weight = prim.getAttribute('WEIGHTS_0');
			if (!position || !index || !weight) continue;
			for (let v = 0; v < position.getCount(); v++) {
				/** @type {number[]} */
				const p = position.getElement(v, []);
				/** @type {number[]} */
				const js = index.getElement(v, []);
				/** @type {number[]} */
				const ws = weight.getElement(v, []);
				/** @type {[number, number, number]} */
				const out = [0, 0, 0];
				js.forEach((j, k) => {
					const m = joints[j];
					const w = ws[k] ?? 0;
					if (!m || w === 0) return;
					const [x, y, z] = place(m, p);
					out[0] += w * x;
					out[1] += w * y;
					out[2] += w * z;
				});
				include(out);
			}
		}
	};
	/** @param {Mesh} mesh */
	const meshTriangles = (mesh) =>
		mesh.listPrimitives().reduce((sum, prim) => {
			if (prim.getMode() !== 4) return sum;
			const indices = prim.getIndices();
			const count = indices ? indices.getCount() : (prim.getAttribute('POSITION')?.getCount() ?? 0);
			return sum + Math.floor(count / 3);
		}, 0);
	/** @param {Node} node */
	const visit = (node) => {
		const mesh = node.getMesh();
		if (mesh) {
			meshes.add(mesh);
			const world = node.getWorldMatrix();
			const instancing = node.getExtension('EXT_mesh_gpu_instancing');
			const placed = instancing
				? instanceMatrices(instancing).map((m) => multiply(world, m))
				: [Array.from(world)];
			objects += placed.length;
			triangles += placed.length * meshTriangles(mesh);
			const skin = node.getSkin();
			if (skin) growSkinned(skin, mesh);
			else for (const matrix of placed) grow(matrix, mesh);
		}
		for (const child of node.listChildren()) visit(child);
	};
	for (const scene of doc.getRoot().listScenes())
		for (const node of scene.listChildren()) visit(node);
	const empty = objects === 0;
	return {
		objects,
		triangles,
		meshes: meshes.size,
		parts: [...meshes].reduce((sum, mesh) => sum + mesh.listPrimitives().length, 0),
		bounds: empty ? { min: [0, 0, 0], max: [0, 0, 0] } : { min, max },
	};
}

/**
 * The presets whose texture memory budget the textures pass. Phones and tablets run Low and
 * Medium, where the textures take their ETC2 or ASTC bytes; computers run High and Ultra, where
 * they take their BC7 bytes. A phone's or a tablet's budget stops at `MOBILE_TEXTURE_MEMORY_MIB`,
 * as the engine's own setting does.
 *
 * @param {{ etc2: number, bc7: number, rgba8: number }} memory
 * @returns {PresetWarning[]}
 */
export function budgetWarnings(memory) {
	/** @type {PresetWarning[]} */
	const warnings = [];
	PRESET_NAMES.forEach((preset, k) => {
		const figure = k < 2 ? 'etc2' : 'bc7';
		const budget = /** @type {number} */ (PRESET_TEXTURE_MEMORY_MIB[k]);
		const limitMiB = figure === 'etc2' ? Math.min(budget, MOBILE_TEXTURE_MEMORY_MIB) : budget;
		const bytes = memory[figure];
		if (bytes > limitMiB * MIB) warnings.push({ preset, limitMiB, bytes, figure });
	});
	return warnings;
}

/**
 * The triangles of the meshes with levels at each level, the full meshes first. A mesh with
 * fewer levels adds its lowest level to the deeper figures.
 *
 * @param {MeshLevels[]} levels
 */
function levelTriangles(levels) {
	const depth = Math.max(0, ...levels.map((mesh) => mesh.levels.length));
	return Array.from({ length: depth + (depth > 0 ? 1 : 0) }, (_, k) =>
		levels.reduce((sum, { prims, levels: lower }) => {
			if (k === 0)
				return (
					sum +
					prims.reduce((n, prim) => {
						const count = prim.getAttribute('POSITION')?.getCount() ?? 0;
						return n + (prim.getIndices()?.getCount() ?? count) / 3;
					}, 0)
				);
			return (
				sum + /** @type {{ triangles: number }} */ (lower[Math.min(k, lower.length) - 1]).triangles
			);
		}, 0),
	);
}

/**
 * The report's figures for a model, from its document after every step.
 *
 * @param {Document} doc
 * @param {{ name: string, inputBytes: number, modelBytes: number, textures: TextureRecord[], padding?: number, unbaked: BakeSkip[], files: Map<string, Uint8Array>, stages?: Map<string, Uint8Array>, levels: MeshLevels[], cards?: { meshes: Map<unknown, CardMesh>, skipped: CardSkip[] }, clusters: ClusterSummary, merged: DedupReport, spatial: SpatialReport, shaders: ShaderList, ms: number }} facts
 * @returns {ModelReport}
 */
export function modelReport(
	doc,
	{
		name,
		inputBytes,
		modelBytes,
		textures,
		padding = 0,
		unbaked,
		files,
		stages = new Map(),
		levels,
		cards = { meshes: new Map(), skipped: [] },
		clusters,
		merged,
		spatial,
		shaders,
		ms,
	},
) {
	const root = doc.getRoot();
	const positions = new Set(
		root
			.listMeshes()
			.flatMap((mesh) => mesh.listPrimitives().map((prim) => prim.getAttribute('POSITION')))
			.filter((a) => a !== null),
	);
	let fileBytes = 0;
	for (const bytes of files.values()) fileBytes += bytes.byteLength;
	const memory = textureMemory(textures);
	return {
		name,
		textureBytes: textures.map((texture) => ({
			name: texture.name,
			width: texture.width,
			height: texture.height,
			codec: texture.codec,
			...textureBytesOf(texture),
		})),
		inputBytes,
		outputBytes: modelBytes + fileBytes,
		modelBytes,
		...drawn(doc),
		vertices: [...positions].reduce((sum, a) => sum + /** @type {any} */ (a).getCount(), 0),
		lodMeshes: levels.length,
		lodTriangles: levelTriangles(levels),
		leafCards: [...cards.meshes.values()].map(({ name, plan, meters }) => ({
			name,
			cards: plan.cards,
			size: meters,
			floor: plan.floor,
			shares: plan.levels.map((level) => level.share),
		})),
		wholeCards: cards.skipped,
		clusters,
		stages: [...stages].map(([name, bytes]) => ({
			name,
			bytes: bytes.byteLength,
			kind: /** @type {'band' | 'level'} */ (/\.band\d+\.bin$/.test(name) ? 'band' : 'level'),
		})),
		merged,
		spatial,
		textures,
		unbaked,
		partialBlocks: textures.filter((t) => !wholeBlocks(t)).map((t) => t.name),
		textureGroups: textureGroups(textures),
		texturePadding: paddingOf(textures, padding),
		textureMemory: memory,
		textureMs: textures.reduce((sum, t) => sum + t.ms, 0),
		ms,
		shaders: { permutations: shaders.permutations, features: shaders.features },
		buckets: shaders.buckets,
		budgetWarnings: budgetWarnings(memory),
	};
}

/**
 * The report's figures for the textures' padding.
 *
 * @param {readonly TextureRecord[]} textures
 * @param {number} padding The ring that the options ask for.
 * @returns {ModelReport['texturePadding']}
 */
function paddingOf(textures, padding) {
	let texels = 0;
	let gutter = 0;
	for (const t of textures)
		if (t.gutter !== null) {
			texels += t.sourceWidth * t.sourceHeight;
			gutter += t.gutter * t.sourceWidth * t.sourceHeight;
		}
	return {
		texels: textures.reduce((most, t) => Math.max(most, t.padding), 0),
		gutter: texels > 0 ? gutter / texels : null,
		unpadded:
			padding > 0
				? textures.filter((t) => t.gutter === null && t.padding === 0).map((t) => t.name)
				: [],
	};
}

/**
 * A size in bytes as people read it: bytes, KB or MB, with a decimal place for KB and MB.
 *
 * @param {number} bytes
 */
export function shownBytes(bytes) {
	if (bytes < 1024) return `${bytes} bytes`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * A count of meshes in words.
 *
 * @param {number} count
 */
const meshes = (count) => counted(count, 'mesh', 'meshes');

/** The most meshes without a blocker whose reasons the terminal lists. */
const LISTED_REASONS = 5;

/**
 * The report's lines for blockers and stored trees.
 *
 * @param {SpatialReport} spatial
 * @returns {string[]}
 */
function spatialLines({ blockers, blockerTriangles, ownBlockers, noBlocker, trees, treeBytes }) {
	const lines = [];
	if (blockers > 0)
		lines.push(`  blockers for ${meshes(blockers)}: ${counted(blockerTriangles, 'triangle')}`);
	if (ownBlockers > 0)
		lines.push(`  ${meshes(ownBlockers)} block with their own triangles, as their settings ask`);
	if (noBlocker.length > 0) {
		lines.push(`  no blocker for ${meshes(noBlocker.length)}:`);
		for (const { mesh, reason } of noBlocker.slice(0, LISTED_REASONS))
			lines.push(`    ${mesh || 'a mesh with no name'}: ${reason}`);
		if (noBlocker.length > LISTED_REASONS)
			lines.push(`    and ${noBlocker.length - LISTED_REASONS} more`);
	}
	if (trees > 0)
		lines.push(
			`  stored trees for raycasts in ${counted(trees, 'part')}: ${shownBytes(treeBytes)} before compression`,
		);
	return lines;
}

/**
 * The report's lines for the roughness bake and for textures that load uncompressed.
 *
 * @param {ModelReport} report
 * @returns {string[]}
 */
function textureNotes({ textures, unbaked, partialBlocks, texturePadding }) {
	const lines = [];
	const { texels, gutter, unpadded } = texturePadding;
	if (gutter !== null)
		lines.push(
			`  texture padding: ${texels > 0 ? `${counted(texels, 'texel')} of ring, then the rest filled` : 'none needed'}; ${(100 * gutter).toFixed(1)}% of the source texels lay between UV islands`,
		);
	if (unpadded.length > 0)
		lines.push(
			`  no padding for ${counted(unpadded.length, 'texture')}, since no triangle reads them or their KTX2 files stay as they are: ${unpadded
				.slice(0, LISTED_REASONS)
				.map((n) => n || 'a texture with no name')
				.join(
					', ',
				)}${unpadded.length > LISTED_REASONS ? ` and ${unpadded.length - LISTED_REASONS} more` : ''}`,
		);
	const baked = textures.filter((t) => t.baked).length;
	if (baked > 0)
		lines.push(`  roughness levels baked from normal maps: ${counted(baked, 'texture')}`);
	if (unbaked.length > 0) {
		lines.push(`  no roughness bake for ${counted(unbaked.length, 'material')}:`);
		for (const { material, reason } of unbaked.slice(0, LISTED_REASONS))
			lines.push(`    ${material || 'a material with no name'}: ${reason}`);
		if (unbaked.length > LISTED_REASONS)
			lines.push(`    and ${unbaked.length - LISTED_REASONS} more`);
	}
	for (const name of partialBlocks)
		lines.push(
			`  ${name || 'a texture with no name'}: its KTX2 file's sides are not whole blocks of 4 texels, so the engine loads it uncompressed. Give the tool its PNG or JPEG source instead`,
		);
	return lines;
}

/** The most stage files whose bytes the terminal lists. */
const LISTED_STAGES = 12;

/** The textures whose own memory the report lists: the largest, so a scene's cost is clear. */
const LISTED_TEXTURES = 8;

/**
 * The report's lines for the files that the model downloads after itself: how many there are, the
 * bytes they take, their share of the model's whole download after the first picture, and each
 * file's own bytes.
 *
 * @param {ModelReport} report
 * @returns {string[]}
 */
function stageLines({ stages, modelBytes }) {
	if (stages.length === 0) return [];
	const total = stages.reduce((sum, stage) => sum + stage.bytes, 0);
	const share = (100 * total) / (modelBytes + total);
	const lines = [
		`  after the first picture: ${counted(stages.length, 'stage file')} of ${shownBytes(total)}, ${share.toFixed(1)}% of the model's ${shownBytes(modelBytes + total)} download`,
	];
	for (const stage of stages.slice(0, LISTED_STAGES))
		lines.push(`    ${stage.name}: ${shownBytes(stage.bytes)} (${stage.kind})`);
	if (stages.length > LISTED_STAGES) lines.push(`    and ${stages.length - LISTED_STAGES} more`);
	return lines;
}

/**
 * The report's lines for each texture's own memory, largest first.
 *
 * @param {readonly TextureBytes[]} textures
 * @returns {string[]}
 */
function textureMemoryLines(textures) {
	if (textures.length === 0) return [];
	const listed = [...textures]
		.sort((a, b) => b.etc2 - a.etc2 || b.bc7 - a.bc7)
		.slice(0, LISTED_TEXTURES);
	const lines = listed.map((texture) => {
		const memory = wholeBlocks(texture)
			? `${shownBytes(texture.etc2)} with ETC2 and ASTC, ${shownBytes(texture.bc7)} with BC7`
			: `${shownBytes(texture.rgba8)} uncompressed`;
		return `    ${texture.name}: ${texture.width}x${texture.height} ${texture.codec}, ${memory}`;
	});
	if (textures.length > LISTED_TEXTURES)
		lines.push(`    and ${textures.length - LISTED_TEXTURES} more`);
	return lines;
}

/**
 * The report's lines for the shader list, the pipeline keys and the preset budgets that the
 * model's textures pass.
 *
 * @param {ModelReport} report
 * @returns {string[]}
 */
function shaderLines({ shaders, buckets, budgetWarnings }) {
	const lines = [];
	if (shaders.permutations.length > 0)
		lines.push(`  shader permutations: ${shaders.permutations.join(', ')}`);
	if (shaders.features.length > 0)
		lines.push(`  shader files that load on first use: ${shaders.features.join(', ')}`);
	if (buckets.length > 0)
		lines.push(
			`  draw buckets: ${counted(buckets.length, 'pipeline key')}, one pipeline each:`,
			...buckets.map((bucket) => `    ${bucket.key}: ${counted(bucket.objects, 'object')}`),
		);
	for (const warning of budgetWarnings)
		lines.push(
			`  warning: the textures take ${shownBytes(warning.bytes)} with ${
				warning.figure === 'etc2' ? 'ETC2 and ASTC' : 'BC7 only'
			}, past the ${warning.preset} preset's budget of ${warning.limitMiB} MiB`,
		);
	return lines;
}

/**
 * A model's report as lines for the terminal.
 *
 * @param {ModelReport} report
 * @returns {string[]}
 */
export function reportLines(report) {
	const size = report.bounds.max.map((v, k) => v - /** @type {number} */ (report.bounds.min[k]));
	const lines = [
		`${report.name}: ${shownBytes(report.inputBytes)} to ${shownBytes(report.outputBytes)} (the model ${shownBytes(report.modelBytes)}), in ${(report.ms / 1000).toFixed(1)} s`,
		`  draws ${counted(report.objects, 'object')} of ${counted(report.parts, 'part')} in ${meshes(report.meshes)}: ${report.triangles.toLocaleString('en-US')} triangles, ${report.vertices.toLocaleString('en-US')} stored vertices`,
		`  size ${size.map((v) => Number(v.toPrecision(3))).join(' x ')}`,
	];
	if (report.lodMeshes > 0)
		lines.push(
			`  levels of detail for ${meshes(report.lodMeshes)}: ${report.lodTriangles.map((n) => n.toLocaleString('en-US')).join(', ')} triangles`,
		);
	/** @param {number} value */
	const share = (value) => `${Number((100 * value).toPrecision(3))}%`;
	for (const mesh of report.leafCards ?? []) {
		const levels =
			mesh.shares.length > 0
				? `, and levels that keep ${mesh.shares.map(share).join(', ')} of them`
				: '';
		lines.push(
			`  leaf cards of ${mesh.name}: ${counted(mesh.cards, 'card')} of ${Number(mesh.size.toPrecision(3))} across, thinned with distance down to ${share(mesh.floor)}${levels}`,
		);
	}
	for (const { mesh, reason } of report.wholeCards ?? [])
		lines.push(`  leaf cards of ${mesh} drawn whole: ${reason}`);
	if (report.clusters.meshes > 0)
		lines.push(
			`  cluster trees for ${meshes(report.clusters.meshes)}: ${report.clusters.patches.toLocaleString('en-US')} patches, ${report.clusters.leaves.toLocaleString('en-US')} of them leaves, ${report.clusters.triangles.toLocaleString('en-US')} triangles against the base meshes' ${report.clusters.base.toLocaleString('en-US')}, in ${shownBytes(report.clusters.bytes)}`,
		);
	const { textures, materials, accessors, meshes: equalMeshes } = report.merged;
	const parts = [
		[equalMeshes, 'mesh', 'meshes'],
		[materials, 'material', 'materials'],
		[textures, 'texture', 'textures'],
		[accessors, 'accessor', 'accessors'],
	]
		.filter(([n]) => /** @type {number} */ (n) > 0)
		.map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
	if (parts.length > 0) lines.push(`  merged copies: ${parts.join(', ')}`);
	lines.push(...spatialLines(report.spatial));
	if (report.lightUvs) lines.push(...lightUvLines(report.lightUvs));
	if (report.textures.length > 0) {
		const m = report.textureMemory;
		lines.push(
			`  ${counted(report.textures.length, 'texture')}: ${report.textureGroups.map((g) => `${g.count} of ${g.key}`).join(', ')}`,
			`  texture memory: ${shownBytes(m.etc2)} with ETC2 and ASTC, ${shownBytes(m.bc7)} with BC7 only, ${shownBytes(m.rgba8)} uncompressed`,
		);
		lines.push(...textureMemoryLines(report.textureBytes));
	}
	lines.push(...textureNotes(report));
	lines.push(...stageLines(report));
	lines.push(...shaderLines(report));
	if (report.droppedExtensions && report.droppedExtensions.length > 0)
		lines.push(
			`  dropped extensions: ${report.droppedExtensions.join(', ')}, which the tool does not understand; their data is not in the output`,
		);
	if (report.droppedExtras && report.droppedExtras.length > 0)
		lines.push(
			`  dropped extras: ${report.droppedExtras.map((index) => `textures[${index}]`).join(', ')}, since one texture serves every entry that names one image`,
		);
	return lines;
}

/**
 * The texture files that two or more models of a run read, in the order of the models.
 *
 * @param {readonly { model: string, textures: readonly { uri: string }[] }[]} models Each model's
 *   path from the output folder, with its textures.
 * @param {string} folder The texture folder's path from the output folder.
 * @returns {SharedTexture[]}
 */
export function sharedTextures(models, folder) {
	/** @type {Map<string, string[]>} */
	const readers = new Map();
	for (const { model, textures } of models)
		for (const { uri } of textures) {
			const file = `${folder}/${uri.slice(uri.lastIndexOf('/') + 1)}`;
			const list = readers.get(file) ?? [];
			readers.set(file, list);
			if (!list.includes(model)) list.push(model);
		}
	return [...readers]
		.filter(([, list]) => list.length > 1)
		.map(([file, list]) => ({ file, models: list }));
}

/**
 * The report's line of a texture file that several models read.
 *
 * @param {SharedTexture} shared
 */
export const sharedTextureLine = ({ file, models }) =>
	`texture ${file} shared by ${models.length} models: ${models.join(', ')}`;
