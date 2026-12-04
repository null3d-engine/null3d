// Prefabs: the templates that `assets.loadGltf` makes from glTF files, and the template nodes that
// `scene.instantiate` and `scene.clone` create objects from. A prefab holds plain data and the
// meshes, materials and textures that every copy shares, and the skeleton and clips that every copy
// animates with. The glTF loader, which loads on first use, is the only code that constructs one,
// so the scene imports this module for its types alone, and calls the prefab's methods.

import { FLAG_OCCLUDER } from '../generated/core';
import type { Vec3Like } from '../math/types';
import { type AnimationRig, animateObject, destroyRig, morphObject, skinObject } from './animation';
import type { CoreMemory } from './memory';
import type { PropertyBinding, PropertyClipTracks } from './property-animation';
import type {
	Geometry,
	Material,
	MeshGeometry,
	StandardBaseOptions,
	StandardValues,
	UnlitValues,
} from './resources';
import type { Mesh, Object3D, SceneChecks } from './scene';
import type { Texture } from './textures';

/** @internal A light that a template node creates: its kind and values in the light table. */
export interface LightTemplate {
	/** The core's light kind (`LIGHT_KIND_*`). */
	kind: number;
	/** The linear color. */
	color: readonly [number, number, number];
	/** The light's numbers, by their codes in the light table (`LIGHT_VALUE_*`). */
	values: readonly (readonly [number, number])[];
}

/** @internal One object that `scene.instantiate` or `scene.clone` creates. */
export interface TemplateNode {
	name: string;
	/** The node's parent among the nodes, which comes before it, or -1 for the copy's root. */
	parent: number;
	/** Position (3 numbers), rotation (4) and scale (3) relative to the parent. */
	transform: ArrayLike<number>;
	mesh?: MeshGeometry | undefined;
	material?: Material | undefined;
	/** The object's flags (`FLAG_*`). */
	flags: number;
	layers: number;
	renderOrder: number;
	/** The bias of the threshold that picks the mesh's levels of detail, 1 for none. */
	levelBias: number;
	/** The distances between which the mesh draws, when they are not 0 and infinity. */
	drawRange?: readonly [number, number] | undefined;
	/** The center and radius of the object's own bounds, which `FLAG_CUSTOM_BOUNDS` turns on. */
	bounds?: ArrayLike<number>;
	light?: LightTemplate;
	/** The object that this node copies, whose wrapper makes the copy's wrapper. */
	source?: Object3D;
	/** True for the group that holds a prefab's copy. */
	root?: boolean;
	/**
	 * True for a mesh that the copy's joints move: its vertices name the skeleton's joints, and it
	 * sits in the copy's group with no transform of its own.
	 */
	skinned?: boolean;
	/**
	 * For a mesh that joints move, where it lies at rest without skinning: a 3 × 4 matrix by rows
	 * in the copy's space, which an instance batch of the model draws it with. `exact` is false
	 * for a skinned mesh whose rest pose is not its bind pose, which a batch draws in its bind pose.
	 */
	rest?: { readonly matrix: ArrayLike<number>; readonly exact: boolean };
	/** The weights of the mesh's morph targets, for a mesh that has any. */
	morph?: MorphTemplate;
}

/**
 * @internal The property tracks of a model's clips, which move values of its materials, lights and
 * nodes as the clips play.
 */
export interface PropertyAnimationData {
	/** The property of each binding, with the value that the file gave it. */
	readonly bindings: readonly PropertyBinding[];
	/**
	 * Where each binding's target is: the model's materials that draw that material of the file, or
	 * the template node that holds the light or the object. A binding whose node is a joint writes
	 * nothing.
	 */
	readonly targets: readonly (Material[] | { readonly node: number })[];
	/** The tracks of each clip, by the clip's id in the core minus one. */
	readonly clips: PropertyClipTracks;
	/** What each binding animates, such as "materials/0/color", in the bindings' order. */
	readonly keys: readonly string[];
}

/** @internal The morph weights of a template node's mesh. */
export interface MorphTemplate {
	/** The weight of each target when no clip moves it. */
	weights: readonly number[];
	/** The first joint of the model's skeleton that animates the weights, or -1 for none. */
	joint: number;
}

/** @internal One mesh of a model as a part of its instance batches. */
export interface PartTemplate {
	mesh: MeshGeometry;
	material: Material;
	/** The 3 × 4 matrix, by rows, that places the mesh in the model's space. */
	matrix: Float32Array;
	/** True for a skinned mesh that the batch draws in its bind pose, since its rest pose differs. */
	bindPose?: boolean;
}

/** @internal A node with instancing of its own: the batch that each copy of the model makes. */
export interface InstancingTemplate {
	/** The node's index among the template's nodes. */
	node: number;
	count: number;
	positions: Float32Array;
	rotations: Float32Array;
	scales: Float32Array;
	parts: readonly PartTemplate[];
}

/**
 * The bounds of a whole model, in the space of its copies' root: a box, and the sphere around the
 * box's center that holds it.
 *
 * @category api/assets
 */
export interface PrefabBounds {
	/** The box's lowest corner. */
	readonly min: readonly [number, number, number];
	/** The box's highest corner. */
	readonly max: readonly [number, number, number];
	/** The box's center. */
	readonly center: readonly [number, number, number];
	/** The radius of the sphere around the center that holds the box. */
	readonly radius: number;
}

/**
 * The textures of a material that a model's file gives, by the standard material's option that each
 * fills. A slot that the file leaves empty is undefined.
 *
 * @category api/assets
 */
export interface PrefabMaps {
	/** The base color texture, with the alpha that a masked or blended material reads. */
	readonly map?: Texture | undefined;
	/** The metalness in blue and the roughness in green. */
	readonly metalnessRoughnessMap?: Texture | undefined;
	/** The tangent-space normal map. */
	readonly normalMap?: Texture | undefined;
	/** The ambient occlusion in red, often the same texture as the metalness and roughness. */
	readonly aoMap?: Texture | undefined;
	/** The emitted light's color. */
	readonly emissiveMap?: Texture | undefined;
	/** `KHR_materials_specular`'s specular strength, in alpha. */
	readonly specularIntensityMap?: Texture | undefined;
	/** `KHR_materials_specular`'s specular color. */
	readonly specularColorMap?: Texture | undefined;
	/** `KHR_materials_diffuse_transmission`'s share of light through the surface, in alpha. */
	readonly diffuseTransmissionMap?: Texture | undefined;
	/** `KHR_materials_diffuse_transmission`'s color of the light through the surface. */
	readonly diffuseTransmissionColorMap?: Texture | undefined;
	/** `KHR_materials_transmission`'s share of the light behind the surface, in red. */
	readonly transmissionMap?: Texture | undefined;
	/** `KHR_materials_volume`'s thickness, in green. */
	readonly thicknessMap?: Texture | undefined;
	/** `KHR_materials_clearcoat`'s coat, in red. */
	readonly clearcoatMap?: Texture | undefined;
	/** `KHR_materials_clearcoat`'s coat roughness, in green. */
	readonly clearcoatRoughnessMap?: Texture | undefined;
	/** `KHR_materials_clearcoat`'s coat normals. */
	readonly clearcoatNormalMap?: Texture | undefined;
	/** `KHR_materials_sheen`'s sheen color. */
	readonly sheenColorMap?: Texture | undefined;
	/** `KHR_materials_sheen`'s sheen roughness, in alpha. */
	readonly sheenRoughnessMap?: Texture | undefined;
	/** `KHR_materials_iridescence`'s share of the thin film, in red. */
	readonly iridescenceMap?: Texture | undefined;
	/** `KHR_materials_iridescence`'s film thickness, in green. */
	readonly iridescenceThicknessMap?: Texture | undefined;
	/** `KHR_materials_anisotropy`'s direction and strength. */
	readonly anisotropyMap?: Texture | undefined;
}

/**
 * A material of a model's file, as the loader reads it: its name, its values, its textures and the
 * materials that draw it. The loader makes the model's materials from them, so a material made
 * again from them draws as the model's does, such as
 * `materials.standard({ ...values, ...maps, lightMap })`. The file is not read again. A test of
 * `unlit` gives `materials` the material type of the kind, so a lit entry's materials take the
 * standard material's values in `set`.
 *
 * @category api/assets
 */
export type PrefabMaterialValues = PrefabLitMaterialValues | PrefabUnlitMaterialValues;

/**
 * The parts of a file's material that the loader reads for either kind: its name, its values and
 * its textures.
 *
 * @category api/assets
 */
export interface PrefabFileMaterial {
	/** The material's name in the file, or an empty string where the file gives none. */
	readonly name: string;
	/**
	 * The options that the loader gives `materials.standard` besides the textures: the file's
	 * factors, such as `color`, `metalness`, `roughness` and `emissive`, its extensions' values, its
	 * alpha mode, its faces and each map's transform. It leaves out what depends on the part that
	 * draws the material: vertex colors, flat shading, the normal map's green turned over for a part
	 * without tangents, and a light map that the part's node names. An unlit material's values hold
	 * the options of `materials.unlit` alone.
	 */
	readonly values: Readonly<StandardBaseOptions>;
	/** The material's textures, by the standard material's options. */
	readonly maps: PrefabMaps;
}

/**
 * A lit material of a model's file, which the loader makes with `materials.standard`.
 *
 * @category api/assets
 */
export interface PrefabLitMaterialValues extends PrefabFileMaterial {
	/** False: the file does not mark the material unlit. */
	readonly unlit: false;
	/**
	 * Every material of the model that draws it: the one that `prefab.materials` holds, and a copy
	 * for each other way that the model's parts draw it, such as with vertex colors or with the
	 * normal map's green turned over. A change to all of them, such as a light map that `setMaps`
	 * gives, reaches every part that draws the file's material.
	 */
	readonly materials: readonly Material<StandardValues>[];
}

/**
 * A material that a model's file marks unlit with `KHR_materials_unlit`, which the loader makes
 * with `materials.unlit`. It takes no light map.
 *
 * @category api/assets
 */
export interface PrefabUnlitMaterialValues extends PrefabFileMaterial {
	/** True: the file marks the material unlit. */
	readonly unlit: true;
	/** Every material of the model that draws it, the copies for vertex colors among them. */
	readonly materials: readonly Material<UnlitValues>[];
}

/**
 * A node of a prefab: its name, its place relative to its parent, and the mesh and material it
 * draws, if any. `prefab.find` gives it. A mesh with several materials comes as one node per
 * material under its node.
 *
 * @category api/assets
 */
export interface PrefabNode {
	/** The node's name in the file. */
	readonly name: string;
	/** The position relative to the node's parent. */
	readonly position: readonly [number, number, number];
	/** The rotation relative to the node's parent, as a quaternion (x, y, z, w). */
	readonly rotation: readonly [number, number, number, number];
	/** The scale relative to the node's parent. */
	readonly scale: readonly [number, number, number];
	/** The node's mesh, which `scene.createMesh` and `scene.createInstances` take too. */
	readonly mesh: MeshGeometry | undefined;
	/** The node's material. */
	readonly material: Material | undefined;
	/**
	 * The textures of the node's material, by the standard material's options, such as `map` and
	 * `normalMap`. A material of your own, such as a custom shader, can sample the same textures.
	 */
	readonly maps: PrefabMaps;
	/**
	 * True when the asset tool gave the node's mesh a blocker, so its copies block the view. Pass
	 * it as `createMesh`'s `occluder` option to keep the tool's choice for a mesh made from the node.
	 */
	readonly occluder: boolean;
}

/**
 * @internal What a prefab owns besides its public lists: every mesh and material that its load
 * made, the variants of its materials among them, the geometry that made the meshes, whose scene
 * says which objects use them, and the scene's maker of errors. This module loads on first use,
 * so it takes them rather than import engine code.
 */
export interface PrefabOwned {
	meshes: readonly MeshGeometry[];
	materials: readonly Material[];
	geometry: Geometry | undefined;
	error: SceneChecks['error'];
	/** The textures of each material that the load made, variants included. */
	maps?: ReadonlyMap<Material, PrefabMaps>;
	/** Each material of the file, in its order, as the loader read it. */
	values?: readonly PrefabMaterialValues[];
}

/**
 * A model that `assets.loadGltf` loaded: a template whose meshes, materials and textures exist
 * once, on the GPU. Every copy shares them. `scene.instantiate` creates a copy of its objects.
 * `scene.createInstances` draws many copies with instance batches. A prefab does not change until
 * `destroy` frees it.
 *
 * @category api/assets
 */
export class Prefab {
	private destroyed = false;

	/** @internal */
	constructor(
		/** @internal */ readonly core: CoreMemory,
		/** The address the model was loaded from. */
		readonly url: string,
		/** @internal The objects of a copy: the copy's root first, then the file's nodes. */
		readonly template: readonly TemplateNode[],
		/** @internal The model's meshes as parts of instance batches. */
		readonly parts: readonly PartTemplate[],
		/** @internal The nodes with instancing of their own. */
		readonly instancing: readonly InstancingTemplate[],
		/** The bounds of the whole model, around the origin of its copies. */
		readonly bounds: PrefabBounds,
		/**
		 * The model's materials, in the file's order: for each, the one that its parts draw. Where no
		 * part draws a material plainly, that is the one that draws it with vertex colors, a light
		 * map or the normal map's green turned over, for a part without tangents.
		 */
		readonly materials: readonly Material[],
		/**
		 * The model's textures, in the order that its materials first sample them: each material's
		 * base color, then its metalness and roughness, its normals, its occlusion and its emission.
		 * A texture that an earlier material or slot already samples comes once. `find` gives a node's
		 * own textures by slot.
		 */
		readonly textures: readonly Texture[],
		/** @internal The skeleton and clips that every copy animates with, if the model has any. */
		readonly rig: AnimationRig | undefined,
		/** @internal What the prefab frees besides its public lists. */
		private readonly owned: PrefabOwned,
		/** @internal The properties that its clips move, when the file animates any. */
		readonly properties: PropertyAnimationData | undefined = undefined,
	) {}

	/**
	 * Destroys the model. It frees the GPU memory and the engine data of every mesh, material and
	 * texture that the load made, and of its skeleton and animation clips. A texture that another
	 * live model shares, because both name its image file, stays until that model goes too.
	 * Destroy the copies that `scene.instantiate` and `scene.createInstances` made first, and the
	 * objects that use one of its meshes or materials, in the same frame or before. Throws E1111
	 * while one still does, and E1101 for a model that is destroyed already. Materials of your own
	 * that map one of the model's textures draw with their colors alone afterwards. Later calls
	 * that pass the model throw E1101.
	 */
	destroy(): void {
		this.free('prefab.destroy');
	}

	/**
	 * @internal Destroys the model as a scene swap does: each live material learns that the swap
	 * freed it, so a setup that kept one makes its own. Its meshes, textures, skeleton and data go
	 * as `destroy` frees them.
	 */
	destroyForSwap(): void {
		this.free('prefab.destroy', true);
	}

	/** Frees the model's resources, marking its live materials as a swap freed them when told. */
	private free(call: string, forSwap = false): void {
		this.checkLive(call);
		const { meshes, materials, geometry, error } = this.owned;
		const user = geometry?.users?.userOf(new Set(meshes), new Set(materials), this.rig);
		if (user)
			throw error(
				'E1111',
				`${call}() was called on ${this.describe()}, which ${user} still uses. Destroy its copies and the objects that use its meshes or materials first.`,
			);
		// A mesh, material or texture that the sketch destroyed itself is gone already.
		geometry?.destroyMeshes(
			meshes.filter((mesh) => mesh.live),
			call,
		);
		for (const material of materials) {
			if (!material.live) continue;
			if (forSwap) material.destroyForSwap();
			else material.destroy();
		}
		for (const texture of this.textures) texture.release();
		if (this.rig) destroyRig(this.core, this.rig);
		this.destroyed = true;
	}

	/** @internal Throws E1101 once the model is destroyed. */
	checkLive(call: string): void {
		if (this.destroyed)
			throw this.owned.error(
				'E1101',
				`${call}() was called on ${this.describe()}, which was destroyed.`,
			);
	}

	/** @internal True until `destroy` runs: a background load stops when the model goes. */
	get live(): boolean {
		return !this.destroyed;
	}

	/**
	 * Each material of the model's file, in the file's order, as the loader read it: its name, its
	 * values and its textures. It lines up with `materials`. Read a material's values here rather
	 * than fetch the file again, to make another material from them or to choose the materials whose
	 * maps `setMaps` changes.
	 */
	get materialValues(): readonly PrefabMaterialValues[] {
		return this.owned.values ?? [];
	}

	/**
	 * The textures of a material that the model's load made, by the standard material's options:
	 * a material of `materials`, or another that draws the same file material on some parts, with
	 * vertex colors, flat shading, a light map or the normal map's green turned over. It is
	 * undefined for a material that the load did not make.
	 */
	mapsOf(material: Material): PrefabMaps | undefined {
		return this.owned.maps?.get(material);
	}

	/** The names of the model's clips, which a copy's animator plays. */
	get clips(): readonly string[] {
		return this.rig ? [...this.rig.clips.keys()] : [];
	}

	/**
	 * @internal Gives a copy's group, the first of `objects`, the animator of the model's skeleton,
	 * and links the copy's skinned meshes, and the meshes whose morph weights clips animate, to it.
	 * `objects` holds one object per template node.
	 */
	animate(objects: readonly Object3D[]): void {
		const { rig } = this;
		if (!rig) return;
		const animator = animateObject(objects[0] as Object3D, rig);
		this.template.forEach((node, k) => {
			if (node.skinned) skinObject(objects[k] as Mesh, animator);
			if ((node.morph?.joint ?? -1) >= 0) morphObject(objects[k] as Mesh, animator);
		});
		const properties = this.properties;
		if (properties) {
			const targets = properties.targets.map((target) =>
				Array.isArray(target) ? target : (objects[target.node] ?? null),
			);
			animator.bindProperties(properties.bindings, properties.clips, targets, properties.keys);
		}
	}

	/** @internal The model's address, as error messages show it. */
	describe(): string {
		return `the model ${this.url}`;
	}

	/**
	 * The first node with `name`, in the file's order, or undefined when no node has it. The
	 * nodes of a copy have the same names, and its `find` gives them.
	 */
	find(name: string): PrefabNode | undefined {
		for (const node of this.template) {
			if (node.name !== name || node.root) continue;
			const t = node.transform;
			return {
				name,
				position: [t[0] as number, t[1] as number, t[2] as number],
				rotation: [t[3] as number, t[4] as number, t[5] as number, t[6] as number],
				scale: [t[7] as number, t[8] as number, t[9] as number],
				mesh: node.mesh,
				material: node.material,
				maps: (node.material && this.mapsOf(node.material)) ?? {},
				occluder: (node.flags & FLAG_OCCLUDER) !== 0,
			};
		}
		return undefined;
	}
}

/** @internal Bounds from the lowest and highest corners of a box. */
export function boundsOf(min: Vec3Like, max: Vec3Like): PrefabBounds {
	const lo = [min[0] as number, min[1] as number, min[2] as number] as const;
	const hi = [max[0] as number, max[1] as number, max[2] as number] as const;
	const center = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2] as const;
	const radius = Math.hypot(hi[0] - center[0], hi[1] - center[1], hi[2] - center[2]);
	return { min: lo, max: hi, center, radius };
}
