// The parts of the showcase scenes' Blender models (tools/samples/blender/), as a scene draws them.
// A part is a node of a loaded file with its mesh, its material, its place in the file and the
// textures that its material samples, which the wind material draws in the file's material's place.
// A scene stands each part as one instance batch over its copies.
import {
	type InstanceBatch,
	type Material,
	type MeshGeometry,
	type Prefab,
	type PrefabNode,
	type QuatLike,
	quat,
	type SketchContext,
	type SurfaceMaskOptions,
	type Texture,
	vec3,
} from '@null3d/engine';
import type { Sway } from './sway';

/** A part of a model: its mesh, its material, its place within its file and its textures. */
export type Part = PrefabNode & { readonly mesh: MeshGeometry; readonly material: Material };

/** The named parts of a loaded file. */
export function partsOf(prefab: Prefab): (name: string) => Part {
	return (name) => {
		const node = prefab.find(name);
		if (!node?.mesh || !node.material) throw new Error(`${prefab.url} has no part named ${name}`);
		return { ...node, mesh: node.mesh, material: node.material };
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

/**
 * A copy of a part's material that draws the file's maps under a tint and a roughness of its own,
 * with shared surface masks in place of the occlusion map. Only the color, the roughness and the
 * masks are overridden. Without masks, the rest stays, so a page can compare the two.
 */
export function maskedPart(
	materials: SketchContext['materials'],
	part: Part,
	color: string,
	roughness: number,
	surfaceMasks?: SurfaceMaskOptions,
): Material {
	return materials.standard({
		...(part.maps.map && { map: part.maps.map }),
		...(part.maps.normalMap && { normalMap: part.maps.normalMap }),
		...(part.maps.metalnessRoughnessMap && {
			metalnessRoughnessMap: part.maps.metalnessRoughnessMap,
			metalness: 1,
		}),
		normalScale: [1, -1],
		color,
		roughness,
		...(surfaceMasks && { surfaceMasks }),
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
	/** How far it leans over toward its own +z, in radians, where it does not stand upright. */
	readonly lean?: number;
}

/**
 * One instance batch of a part over the copies that stand it, each copy at its own place, turn and
 * size, so every copy picks its own level of detail. With `colors`, each copy has a linear color of
 * its own, which multiplies the part's: the one that a function gives, or white at first. The batch then
 * shares its shader's builds with batches that tint their copies.
 */
export function standPart(
	{ scene }: SketchContext,
	part: Part,
	stands: readonly Stand[],
	material: Material,
	shadows = true,
	colors: boolean | ((stand: Stand) => readonly [number, number, number]) = false,
): InstanceBatch {
	const batch = scene.createInstances(part.mesh, stands.length, {
		material,
		castShadows: shadows,
		receiveShadows: true,
		colors: colors !== false,
	});
	const turn = quat.create();
	stands.forEach((stand, row) => {
		const { position, rotation, scale } = placedTurned(
			part,
			[stand.x, stand.y, stand.z],
			quat.fromEuler(turn, stand.lean ?? 0, stand.yaw, 0, 'YXZ'),
			stand.size,
			stand.width,
		);
		batch.positions.set(position, row * 3);
		batch.rotations.set(rotation, row * 4);
		batch.scales.set(scale, row * 3);
		if (typeof colors === 'function') batch.colors?.set(colors(stand), row * 4);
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
	/** How much a fine cut-out thickens as it shrinks on the screen, as `SwayMaterialOptions` says. */
	readonly thicken?: number;
	/** A tiled picture of bark for wood close to the camera, as `SwayMaterialOptions` says. */
	readonly bark?: Texture;
	/** True scales the bend by each copy's own size, so a large tree bends farther than a small one. */
	readonly perSize?: boolean;
	/** The light that passes through the part's leaves from behind: its share and its linear color. */
	readonly translucency?: {
		readonly share: number;
		readonly color: readonly [number, number, number];
	};
}

/**
 * The wind material of a part, which draws the part's own textures and bends it by the weight in its
 * second texture coordinates. A cutout part draws its texture's alpha as a two-sided card, masked at
 * the cutoff or, where `blended`, blended by the alpha that its map's mip level filters.
 */
export function swayingPart(
	sway: Sway,
	part: Part,
	look: SwayLook,
	cutout: boolean,
	blended: boolean | 'depth' = false,
): Material {
	return sway.material({
		...(part.maps.map && { map: part.maps.map }),
		...(part.maps.normalMap && { normalMap: part.maps.normalMap }),
		// The scripts pack the occlusion with the metalness and roughness, in one texture.
		...(part.maps.metalnessRoughnessMap && { ormMap: part.maps.metalnessRoughnessMap }),
		...(cutout && { cutout: true }),
		...(cutout && blended && { blended }),
		weight: 'uv1',
		...look,
		// The file's own node scale is part of each copy's scale, so perSize divides it out and
		// scales the bend by the size that the scene stands the model at.
		...(look.perSize && { sizeBase: part.scale[1] }),
	});
}
