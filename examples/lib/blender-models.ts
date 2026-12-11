// The parts of the showcase scenes' Blender models (tools/samples/blender/), as a scene draws them.
// A part is a node of a loaded file with its mesh, its material, its place in the file and the
// textures that its material samples, which the wind material draws in the file's material's place.
// A scene stands each part as one instance batch over its copies.
import {
	type InstanceBatch,
	type Material,
	type MeshGeometry,
	type MeshLevel,
	type Prefab,
	type PrefabMaps,
	type PrefabNode,
	type QuatLike,
	quat,
	type SketchContext,
	vec3,
} from '@null3d/engine';
import type { Sway, ThinSettings } from './sway';

/**
 * A part of a model: its mesh, its material, its place within its file and its textures, and the
 * textures of each lower level that draws a material of its own, such as the asset tool's group
 * cards, or undefined for a level that draws the material before it.
 */
export type Part = PrefabNode & {
	readonly mesh: MeshGeometry;
	readonly material: Material;
	readonly levelMaps: readonly (PrefabMaps | undefined)[];
};

/** The named parts of a loaded file. */
export function partsOf(prefab: Prefab): (name: string) => Part {
	return (name) => {
		const node = prefab.find(name);
		if (!node?.mesh || !node.material) throw new Error(`${prefab.url} has no part named ${name}`);
		const levelMaps = node.mesh.levels.map(
			(level) => level.material && prefab.mapsOf(level.material),
		);
		return { ...node, mesh: node.mesh, material: node.material, levelMaps };
	};
}

/** A part's position, rotation and scale. */
export interface Placement {
	position: [number, number, number];
	rotation: [number, number, number, number];
	scale: [number, number, number];
}

/**
 * Where a part lands when its model stands at a point, turned about y by `yaw` and scaled by
 * `size`. The part's own place in its file comes first: the asset tool's quantized meshes keep
 * their offset and scale there. A `width` narrower than one narrows the part about the model's
 * origin, across its own x, so it keeps its foot and height.
 */
export function placed(
	node: PrefabNode,
	at: readonly [number, number, number],
	yaw: number,
	size: number,
	width = 1,
): Placement {
	return placedTurned(node, at, quat.fromEuler(quat.create(), 0, yaw, 0), size, width);
}

/**
 * Where a part lands when its model stands at a point, turned by the quaternion `turn` and scaled by
 * `size`, as `placed` does for a turn about y alone.
 */
export function placedTurned(
	node: PrefabNode,
	at: readonly [number, number, number],
	turn: QuatLike,
	size: number,
	width = 1,
): Placement {
	const offset = vec3.transformQuat(
		vec3.create(),
		[node.position[0] * width, node.position[1], node.position[2]],
		turn,
	);
	return {
		position: [at[0] + offset[0] * size, at[1] + offset[1] * size, at[2] + offset[2] * size],
		rotation: [...quat.multiply(quat.create(), turn, node.rotation)] as Placement['rotation'],
		scale: [node.scale[0] * size * width, node.scale[1] * size, node.scale[2] * size],
	};
}

/**
 * A copy of a part's material that draws the file's maps under a tint and a roughness of its own,
 * such as one that mutes a model's moss: its colour and normal maps, the packed texture that holds
 * its occlusion with its metalness and roughness, and the normal scale that the loader gives a mesh
 * without tangents. Only the colour and the roughness are overridden.
 */
export function tintedPart(
	materials: SketchContext['materials'],
	part: Part,
	tint: string,
	roughness: number,
	normalScale: readonly [number, number] = [1, -1],
): Material {
	return materials.standard({
		...(part.maps.map && { map: part.maps.map }),
		...(part.maps.normalMap && { normalMap: part.maps.normalMap }),
		// The scripts pack the occlusion with the metalness and roughness, in one texture.
		...(part.maps.metalnessRoughnessMap && {
			metalnessRoughnessMap: part.maps.metalnessRoughnessMap,
			// The map's blue holds the metalness, and the material multiplies it by this factor, whose
			// default of 0 would leave the map's blue out.
			metalness: 1,
		}),
		...(part.maps.aoMap && { aoMap: part.maps.aoMap }),
		normalScale,
		color: tint,
		roughness,
	});
}

/** Where one copy of a model stands: its foot, its turn about y and its size. */
export interface Stand {
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly yaw: number;
	readonly size: number;
	/** Its share of its model's width across its broad side, where it stands narrower than its size. */
	readonly width?: number;
}

/**
 * One instance batch of a part over the copies that stand it, each copy at its own place, turn and
 * size, so every copy picks its own level of detail.
 */
export function standPart(
	{ scene }: SketchContext,
	part: Part,
	stands: readonly Stand[],
	material: Material,
): InstanceBatch {
	const batch = scene.createInstances(part.mesh, stands.length, {
		material,
		castShadows: true,
		receiveShadows: true,
	});
	stands.forEach((stand, row) => {
		const { position, rotation, scale } = placed(
			part,
			[stand.x, stand.y, stand.z],
			stand.yaw,
			stand.size,
			stand.width,
		);
		batch.positions.set(position, row * 3);
		batch.rotations.set(rotation, row * 4);
		batch.scales.set(scale, row * 3);
	});
	batch.markDirty();
	return batch;
}

/**
 * How a part sways: its bend per meter a second of wind, its stiffness, its leaves' flutter, and how
 * fast it swings back after a long gust, in hertz.
 */
export interface SwayLook {
	readonly sway: number;
	readonly stiffness: number;
	readonly rustle: number;
	readonly roughness?: number;
	readonly spring?: number;
	/** True draws the part black and matte, so a picture shows only its cut-out's cover. */
	readonly coverView?: boolean;
}

/**
 * The wind material of a part, which draws the part's own textures and bends it by the weight in its
 * second texture coordinates. A cutout part draws its texture's alpha as a masked, two-sided card.
 * A part of leaf cards sorted by rank thins with distance as `thin` says.
 */
export function swayingPart(
	sway: Sway,
	part: Part,
	look: SwayLook,
	cutout: boolean,
	thin?: ThinSettings,
): Material {
	return swayingMaps(sway, part.maps, look, cutout, thin);
}

/**
 * A part's lower levels, where each level that draws a material of its own draws a wind material
 * of that material's textures instead, as `swayingPart` makes the part's. The levels that share a
 * material share its wind material, and a level that draws the material before it stays as it is.
 */
export function swayingLevels(
	sway: Sway,
	part: Part,
	look: SwayLook,
	cutout: boolean,
): MeshLevel[] {
	const made = new Map<Material, Material>();
	return part.mesh.levels.map((level, k) => {
		const maps = part.levelMaps[k];
		if (!level.material || !maps) return level;
		let material = made.get(level.material);
		if (!material) {
			material = swayingMaps(sway, maps, look, cutout);
			made.set(level.material, material);
		}
		return { ...level, material };
	});
}

/** The wind material that draws a model's textures, as `swayingPart` says. */
function swayingMaps(
	sway: Sway,
	maps: PrefabMaps,
	look: SwayLook,
	cutout: boolean,
	thin?: ThinSettings,
): Material {
	return sway.material({
		...(thin && { thin }),
		...(maps.map && { map: maps.map }),
		...(maps.normalMap && { normalMap: maps.normalMap }),
		// The scripts pack the occlusion with the metalness and roughness, in one texture.
		...(maps.metalnessRoughnessMap && { ormMap: maps.metalnessRoughnessMap }),
		...(cutout && { cutout: true }),
		weight: 'uv1',
		...look,
	});
}
