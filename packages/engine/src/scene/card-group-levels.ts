// The group-card levels of a mesh of leaf cards that a sketch made in code, on the thread that runs
// the sketch: `mesh.buildLevels({ cards: true, material })` imports this the first time such a plan
// starts, so a sketch without one downloads none of it. It checks that the material is one whose
// maps the step can paint, reads those maps' texels from the GPU, and hands them to the level
// planner's task, which runs the step that the asset tool runs (levels/card-groups.js) on a job
// worker. Then it makes what the task's levels draw with: a mesh for each level in the base mesh's
// vertex format, a texture for each map, and a copy of the material that reads them.

import { messageOf } from '../errors/message';
import { MATERIAL_FEATURE_DECAL } from '../generated/core';
import {
	VERTEX_ATTRIBUTES,
	VERTEX_TYPE_F32,
	VERTEX_TYPE_UNORM16,
	VERTEX_TYPES,
} from '../generated/gpu';
import { holdsAttribute } from './level-words';
import type { GroupsInput, GroupsOutput, GroupTaskLevel } from './levels-task';
import type { CoreMemory } from './memory';
import { floatPositions, integerArrayFor } from './mesh-arrays';
import type {
	Geometry,
	IntegerArray,
	MapChanges,
	Material,
	MaterialFollower,
	Materials,
	MeshArrays,
	MeshGeometry,
	StandardMaps,
	StandardOptions,
	StandardValues,
	VertexValues,
} from './resources';
import { TextureReads } from './texture-reads';
import type { Texture, Textures, TextureWrap } from './textures';

/** glTF's number for each wrap mode, which the step reads. */
const WRAP_CODES: Record<TextureWrap, number> = {
	clamp: 33071,
	mirror: 33648,
	repeat: 10497,
};

/** The seed of the step's random choices, the asset tool's, so a mesh gets its levels on every run. */
const SEED = 1;

/** The maps of a standard material that hold texels, by their option's name. */
type MapKey = Exclude<keyof StandardMaps, 'parallax'>;

/** The maps that hold colors in sRGB, as the asset tool reads them; the rest hold linear values. */
const COLOR_MAPS: ReadonlySet<MapKey> = new Set<MapKey>([
	'map',
	'emissiveMap',
	'sheenColorMap',
	'specularColorMap',
	'diffuseTransmissionColorMap',
]);

/** The maps that hold tangent-space normals. */
const NORMAL_MAPS: ReadonlySet<MapKey> = new Set<MapKey>(['normalMap', 'clearcoatNormalMap']);

/** The maps that a standard material may hold, in the order that the step takes them. */
const MAP_KEYS: readonly MapKey[] = [
	'map',
	'metalnessRoughnessMap',
	'normalMap',
	'bumpMap',
	'aoMap',
	'emissiveMap',
	'lightMap',
	'specularIntensityMap',
	'specularColorMap',
	'diffuseTransmissionMap',
	'diffuseTransmissionColorMap',
	'transmissionMap',
	'thicknessMap',
	'clearcoatMap',
	'clearcoatRoughnessMap',
	'clearcoatNormalMap',
	'sheenColorMap',
	'sheenRoughnessMap',
	'iridescenceMap',
	'iridescenceThicknessMap',
	'anisotropyMap',
];

/** A map that the step reads: its texture, how its texels read, and how it wraps. */
interface GroupMap {
	texture: Texture;
	kind: 'color' | 'normal' | 'data';
	wrapS: number;
	wrapT: number;
}

/** What a plan of group cards reads of its material, which `groupSetup` finds. */
export interface GroupSetup {
	material: Material;
	/** The material's options as they stand: as created, with the maps and values given since. */
	options: StandardOptions;
	/** Each texture that the step reads, the base color first. */
	maps: GroupMap[];
	/** Each map of the material that reads the first texture coordinates, with its map's place. */
	slots: [MapKey, number][];
	cutoff: number;
}

/**
 * What a plan of group cards reads of `material` for a mesh of vertex format `format`, or why the
 * mesh keeps its levels' thinned cards. The material is a standard one that cuts out its alpha
 * (`alphaMode: 'mask'`) with a base color map at the first texture coordinates, and moves neither
 * its maps nor the mesh's vertices. Every map at those coordinates has one layer of texels of its
 * own, colors not multiplied by alpha, and no transform of its own. The mesh's texture coordinates
 * are floats or 16-bit fractions, which place the cells of a large texture.
 */
export function groupSetup(material: Material, format: number): GroupSetup | string {
	const state = material.mapState;
	if (!material.live) return 'the material is destroyed';
	if (state === undefined || (state.features & MATERIAL_FEATURE_DECAL) !== 0)
		return 'the material is not a standard material';
	const options = { ...state.options, ...state.given } as StandardOptions;
	if (options.alphaMode !== 'mask') return "the material does not cut out (alphaMode: 'mask')";
	const base = options.map;
	if (!base) return 'the material has no base color map';
	if (base.uvSet !== 0) return 'the base color map reads the second texture coordinates';
	if (!floatPositions(format)) return 'its positions are integers';
	if (!holdsAttribute(format, 2)) return 'it has no texture coordinates';
	const [, , shift, types] = VERTEX_ATTRIBUTES[2] ?? [0, 0, 0, []];
	const uvType = types[(format >>> shift) & 0xf];
	if (uvType !== VERTEX_TYPE_F32 && uvType !== VERTEX_TYPE_UNORM16)
		return 'its texture coordinates are 8-bit or whole numbers, too coarse to place the cells';
	if (options.uvTransform !== undefined) return 'the material moves its maps with uvTransform';
	if (options.displacementMap) return 'the material moves its vertices with a displacement map';
	const opacity = options.opacity ?? 1;
	if (!(opacity > 0)) return 'the material is fully clear';
	const maps: GroupMap[] = [];
	const slots: [MapKey, number][] = [];
	for (const key of MAP_KEYS) {
		const texture = options[key];
		if (texture?.uvSet !== 0) continue;
		if (texture.depth !== 1) return `its ${key} has ${texture.depth} layers`;
		if (texture.pass || texture.video) return `its ${key} is a render pass's or a video's texture`;
		if (texture.premultiplied) return `its ${key} holds colors multiplied by alpha`;
		if (options.mapUvTransforms?.[key]) return `its ${key} has a transform of its own`;
		const kind = COLOR_MAPS.has(key) ? 'color' : NORMAL_MAPS.has(key) ? 'normal' : 'data';
		let place = maps.findIndex((map) => map.texture === texture && map.kind === kind);
		if (place < 0) {
			const [wrapU, wrapV] = texture.wrap ?? ['clamp', 'clamp'];
			place = maps.length;
			maps.push({ texture, kind, wrapS: WRAP_CODES[wrapU], wrapT: WRAP_CODES[wrapV] });
		}
		slots.push([key, place]);
	}
	return { material, options, maps, slots, cutoff: (options.alphaCutoff ?? 0.5) / opacity };
}

/** What a plan of group cards starts from: what it reads of its material, and the task's input. */
export interface GroupStart {
	setup: GroupSetup;
	input: GroupsInput;
}

/**
 * Starts a plan of group cards for a mesh of vertex format `format` that `material` draws, with
 * the scene's `makers`: what `groupSetup` finds, and the task's input, with the texels of each map
 * that it reads, from the GPU. Or why the mesh keeps its levels' thinned cards, as when a read
 * fails. It never rejects.
 */
export async function groupStart(
	material: Material,
	format: number,
	makers: Geometry['makers'],
	core: CoreMemory,
): Promise<GroupStart | string> {
	if (!makers) return "the mesh was not made by the scene's geometry";
	const { textures } = makers;
	const setup = groupSetup(material, format);
	if (typeof setup === 'string') return setup;
	if (textures.texelReadsOff)
		return 'hold mode and replays draw no frame before their held one, so they read no texels from the GPU';
	textures.reads ??= new TextureReads(core);
	const reads = textures.reads;
	let texels: Awaited<ReturnType<TextureReads['read']>>[];
	try {
		texels = await Promise.all(setup.maps.map((map) => reads.read(map.texture)));
	} catch (error) {
		return `the texels of its material's maps did not arrive: ${messageOf(error)}`;
	}
	return {
		setup,
		input: {
			maps: setup.maps.map(({ kind, wrapS, wrapT }, m) => {
				const { width, height, data } = texels[m] as (typeof texels)[number];
				return { width, height, data, kind, wrapS, wrapT };
			}),
			cutoff: setup.cutoff,
			seed: SEED,
		},
	};
}

/** What a mesh's group-card levels hold besides their meshes, which go with the levels. */
export interface GroupDrawing {
	/** The copy of the material that the levels draw with. */
	material: Material;
	/** The generated textures that the copy reads. */
	textures: Texture[];
	/**
	 * Frees the copy and the textures, where a scene swap has not freed them already, and stops the
	 * copy following its material.
	 */
	free(): void;
}

/**
 * Makes what a plan's group-card levels draw with: a texture for each generated map, with GPU mip
 * levels and clamped at its edges, and a copy of the material whose maps at the first texture
 * coordinates read them. The copy follows the material's later `set` calls, and its changes of
 * maps where they do not read the first texture coordinates.
 */
export function groupDrawing(
	setup: GroupSetup,
	output: GroupsOutput,
	textures: Textures,
	materials: Materials,
): GroupDrawing {
	const made = output.maps.map(({ width, height, data }, m) =>
		textures.fromData({
			width,
			height,
			data,
			format: 'rgba8unorm',
			colorSpace: setup.maps[m]?.kind === 'color' ? 'srgb' : 'linear',
			mipmaps: true,
			wrap: 'clamp',
		}),
	);
	const options: StandardOptions = {
		...setup.options,
		name: `${setup.material.name} cards`,
	};
	for (const [key, place] of setup.slots) options[key] = made[place];
	let material: Material<StandardValues>;
	try {
		material = materials.standard(options);
	} catch (error) {
		for (const texture of made) texture.destroy();
		throw error;
	}
	const generated = new Set<string>(setup.slots.map(([key]) => key));
	const follower: MaterialFollower = {
		set(values: StandardValues) {
			if (!material.live) return;
			// The copy's maps lie in cells of their own, which the material's transforms would move.
			material.set({ ...values, uvTransform: undefined, mapUvTransforms: undefined });
		},
		setMaps(changes: MapChanges) {
			if (!material.live) return;
			// A map at the first texture coordinates would read the leaves' texture at the cells' places.
			const kept: Record<string, Texture | null> = {};
			let any = false;
			for (const key in changes) {
				const map = changes[key as keyof MapChanges];
				if (map === undefined || generated.has(key) || map?.uvSet === 0) continue;
				kept[key] = map;
				any = true;
			}
			if (any) material.setMaps(kept as MapChanges);
		},
	};
	const source = setup.material;
	source.followers ??= new Set();
	source.followers.add(follower);
	return {
		material,
		textures: made,
		free() {
			source.followers?.delete(follower);
			if (source.followers?.size === 0) source.followers = undefined;
			if (material.live) material.destroy();
			for (const texture of made) if (texture.live) texture.destroy();
		},
	};
}

/**
 * The mesh of one group-card level, in the vertex format of `base`: each attribute that the base
 * holds, in its type, from the level's floats, and the level's triangles.
 */
export function groupLevelMesh(
	base: MeshGeometry,
	level: GroupTaskLevel,
	geometry: Geometry,
): MeshGeometry {
	const format = base.vertexFormat;
	const value = (location: number): VertexValues | undefined => {
		const floats = level.streams[location];
		if (!floats || !holdsAttribute(format, location)) return undefined;
		return typed(floats, format, location);
	};
	const arrays: MeshArrays = {
		positions: value(0) as VertexValues,
		normals: value(1),
		uvs: value(2),
		uvs1: value(3),
		tangents: value(4),
		colors: value(5),
		indices: level.indices,
		levels: false,
	};
	return geometry.fromArrays(arrays);
}

/**
 * The floats of attribute `location` in the type that `format` gives it: the floats themselves,
 * or integers that hold each value times the type's largest where they read as fractions, within
 * the type's range.
 */
function typed(floats: Float32Array, format: number, location: number): VertexValues {
	const [, , shift, types] = VERTEX_ATTRIBUTES[location] ?? [0, 0, 0, []];
	const type = types[(format >>> shift) & 0xf] ?? VERTEX_TYPE_F32;
	const Integer = integerArrayFor(type);
	if (type === VERTEX_TYPE_F32 || !Integer) return floats;
	const [, max, normalized] = VERTEX_TYPES[type] ?? [4, 1, false];
	const signed = Integer === Int8Array || Integer === Int16Array;
	const least = signed ? (normalized ? -max : -max - 1) : 0;
	const scale = normalized ? max : 1;
	const out = new (Integer as unknown as new (length: number) => IntegerArray)(floats.length);
	for (let i = 0; i < floats.length; i++)
		out[i] = Math.min(max, Math.max(least, Math.round((floats[i] as number) * scale)));
	return { array: out, normalized };
}
