// The scene's lighting report and its lighting check: the paths by which light reaches each mesh
// that the scene draws, from the records of the sketch's thread and of the engine core. The scene
// loads this module at the first report, and the sketch runner loads it before the first frame
// when the check runs in its build, so a release page that asks for neither downloads none of it.
// The check applies the report's rules before the first frame and before each frame after a change
// that can move a path. It warns or throws for a mesh that draws black (W1446), and for a mesh whose
// light map reads texture coordinates that the mesh lacks (W1443). A frame with no change compares
// two counts and the length of a list.
//
// A path counts only where it reaches a part of the material that carries its color: the diffuse
// part, or a metal's colored reflection. The engine core says which builds draw a mesh with its
// material, so the probe grid counts only where a build reads it. The rules judge places as the
// last transform update left them, when they run: moving a mesh or a light does not run the check.

import type { EngineError } from '../errors/engine-error';
import type { ErrorCode } from '../errors/fixes';
import type { EngineWarning, WarningCode } from '../errors/warnings';
import {
	FLAG_CAST_SHADOWS,
	FLAG_RECEIVE_SHADOWS,
	FLAG_VISIBLE,
	HANDLE_SLOT_BITS,
	LIGHT_DIRECTIONAL_KEPT,
	MATERIAL_FEATURE_ADDITIVE,
	MATERIAL_FEATURE_ALPHA_HASH,
	MATERIAL_FEATURE_ALPHA_MASK,
	MATERIAL_FEATURE_ALPHA_TO_COVERAGE,
	MATERIAL_FEATURE_BLEND,
	MATERIAL_FEATURE_DECAL,
	MATERIAL_FEATURE_MULTIPLY,
	MATERIAL_FEATURE_SHADOW_CATCHER,
	MATERIAL_FEATURE_TRANSMISSION,
	MATERIAL_FLAG_NO_ENVIRONMENT_DIFFUSE,
	MATERIAL_FLAG_NO_PROBES,
	MATERIAL_PARAM_EMISSIVE,
	MATERIAL_PARAM_EMISSIVE_INTENSITY,
	MATERIAL_PARAM_ENV_INTENSITY,
	MATERIAL_PARAM_LIGHT_MAP_INTENSITY,
	MATERIAL_PARAM_METALNESS,
	MATERIAL_PARAM_ROUGHNESS,
	MATERIAL_PARAM_TRANSMISSION,
	MATERIAL_ROW_FLAGS,
	PAIR_LIGHT_DRAWN,
	PAIR_LIGHT_GRID,
	PAIR_LIGHT_GRID_BESIDE_AREA,
	SHADING_CUSTOM_FIRST,
	SHADING_LINE_LIT,
	SHADING_LIT,
} from '../generated/core';
import { VERTEX_UV0, VERTEX_UV1 } from '../generated/gpu';
import {
	LIGHTING_AREA,
	LIGHTING_DIRECTIONAL,
	LIGHTING_FILL,
	LIGHTING_MESH,
	LIGHTING_RANGE,
} from './lighting-roles';
import { MATERIAL_PART_DIFFUSE, MATERIAL_PART_REFLECTION, partsOfRow } from './material-parts';
import type { Material, Materials, MeshGeometry } from './resources';
import type { InstanceBatch, Light, Mesh, Object3D, Scene } from './scene';
import type { Texture } from './textures';

/**
 * A path by which light reaches a mesh, as `scene.lightingReport()` lists them. A path counts only
 * where it reaches a part of the material that carries its color. A material has a diffuse part
 * when its color is above black and its metalness is below 1, or a metalness map can lower it. It
 * has a colored reflection when its color is above black and its metalness is above 0. A
 * dielectric's reflection takes no color of its own, so it is not a path.
 *
 * - `'lightMap'`: the material's light map, at an intensity above 0, on a material with a diffuse
 *   part, on a mesh with texture coordinates. A mesh with only its first set reads a map of the
 *   second set there, which W1443 names.
 * - `'emissive'`: the material's emissive color, at an emissive intensity above 0.
 * - `'environment'`: the scene's environment from `scene.setEnvironment`, at an intensity above 0,
 *   on a material with an `envIntensity` above 0. It lights a colored reflection, and a diffuse
 *   part whose `environmentDiffuse` is not false. The probe grid takes the place of its diffuse
 *   light at an `environmentWeight` of 1.
 * - `'probeGrid'`: the scene's light probe grid, at an intensity and an `environmentWeight` above
 *   0, on a diffuse part whose `environmentDiffuse` is not false. The material's `envIntensity`
 *   does not scale it. No mesh takes it in a scene with a rectangle or tube light, and a material
 *   with a clear coat or sheen, transmission, weighted blending, or a bump, displacement or
 *   parallax map takes none.
 * - `'reflectionProbe'`: a reflection probe whose box, grown by its blend, meets the mesh's bounds,
 *   at an intensity above 0. It lights as the environment does, on a material whose
 *   `probeReflections` is not false. A decal takes none, and every probe reaches an instance batch.
 * - `'directLights'`: a scene light that gives light in the view of a camera that draws the mesh,
 *   with an intensity above 0 and a color above black. A view draws the first four directional
 *   lights that it shares a layer with, in the order of their creation, even dark ones. A point,
 *   spot, rectangle or tube light counts where its range meets the mesh's bounds, and on every row
 *   of an instance batch. An ambient or hemisphere light counts only on a diffuse part.
 * - `'transmission'`: the material lets light through from the scene behind it.
 * - `'unlit'`: an unlit material, which draws its color as it is.
 * - `'custom'`: a custom material, whose own WGSL decides its light.
 *
 * @category api/scene
 */
export type LightPath =
	| 'lightMap'
	| 'emissive'
	| 'environment'
	| 'probeGrid'
	| 'reflectionProbe'
	| 'directLights'
	| 'transmission'
	| 'unlit'
	| 'custom';

/**
 * What the scene's lighting check does with a visible mesh that has no light path (W1446), one that
 * lacks the texture coordinates that its light map reads (W1443), and one that a shadow-casting
 * local light stands too close to (W1447). `'warn'` warns once for each mesh or light and cause in
 * a development build, and checks nothing in a release build. `'error'` throws E1439 in every
 * build. `'off'` checks nothing. The check is the least that a lit mesh needs: it does not judge
 * shadows, a spot light's cone or an area light's face.
 *
 * @category api/sketch
 */
export type LightingCheck = 'warn' | 'error' | 'off';

/**
 * A material that draws a mesh of the scene, as `scene.lightingReport()` describes it.
 *
 * @category api/scene
 */
export interface LightingReportMaterial {
	/** The material's name: the one that its create call or its model file gave, or `material <n>`. */
	readonly name: string;
	/**
	 * `'standard'` for a lit material, `'unlit'` for one that draws its color as it is, `'custom'`
	 * for a custom material, and `'shadowCatcher'` for one that draws only the shadows that fall on
	 * it.
	 */
	readonly kind: 'standard' | 'unlit' | 'custom' | 'shadowCatcher';
	/** The meshes that it draws, each by its name, or by its description for a mesh without one. */
	readonly meshes: readonly string[];
	/** The light map that the material draws, or null for none or for one that was destroyed. */
	readonly lightMap: {
		/**
		 * The address of the file that `assets.loadLightMap` loaded, or null for another texture.
		 * Textures have no names, so a light map that no file load made has no address.
		 */
		readonly address: string | null;
		/** The set of texture coordinates that the map reads: 0 or 1. */
		readonly uvSet: 0 | 1;
		/** The light map intensity that the sketch gave, before the bake's scale. */
		readonly intensity: number;
		/** The least radiance that the map's texels draw, in the file's decoded light, or 0. */
		readonly minRadiance: number;
		/** The scale of the bake's 8-bit map, which the intensity takes, or 1. */
		readonly scale: number;
		/** True when the map draws with a direction. */
		readonly directional: boolean;
	} | null;
	/** The factor of the light of the scene's environment and reflection probes on the material. */
	readonly envIntensity: number;
	/**
	 * True when the material takes the diffuse light of the environment, the reflection probes and
	 * the probe grid, as `environmentDiffuse` sets it. False keeps their reflection alone.
	 */
	readonly environmentDiffuse: boolean;
	/** True when the material takes the light of the scene's reflection probes. */
	readonly probeReflections: boolean;
	/** The metalness factor, from 0 to 1. A metalness map can lower it texel by texel. */
	readonly metalness: number;
	/** The roughness factor, from 0 to 1. */
	readonly roughness: number;
	/** The emissive color's brightest component times the emissive intensity. */
	readonly emissiveStrength: number;
	/** How the material lets the scene behind it show. */
	readonly transparency: {
		/** True for a material that blends its color over the scene behind it. */
		readonly blend: boolean;
		/** True for a material that cuts its surface by its alpha: a mask or alpha hash. */
		readonly alphaTest: boolean;
		/** The share of light that passes through it, from 0 to 1. */
		readonly transmission: number;
	};
}

/**
 * A mesh that the scene draws, as `scene.lightingReport()` describes it: a mesh object, or one
 * part of an instance batch.
 *
 * @category api/scene
 */
export interface LightingReportMesh {
	/** The mesh's name, or its description for a mesh without one, such as an instance batch. */
	readonly name: string;
	/** The object's slot, which the inspector selects it by, or null for an instance batch. */
	readonly slot: number | null;
	/** The name of the material that draws it: the scene's override material while one is set. */
	readonly material: string;
	/**
	 * True when it draws: neither it nor a parent is hidden, a camera draws one of its layers, and
	 * its mesh has the vertex attributes that its material reads. An instance batch with no active
	 * rows does not draw.
	 */
	readonly visible: boolean;
	/** The paths by which light reaches it, empty for a mesh that draws black. */
	readonly paths: readonly LightPath[];
	/**
	 * The address of the light map that lights it, with the path `'lightMap'`. It is null without
	 * that path, or for a light map that no file load made.
	 */
	readonly lightMap: string | null;
	/** The scene lights that give it light, as the path `'directLights'` counts them, by name. */
	readonly lights: readonly string[];
}

/**
 * The scene's lighting, as `scene.lightingReport()` gives it.
 *
 * @category api/scene
 */
export interface LightingReport {
	/** The scene's environment, from `scene.setEnvironment`. */
	readonly environment: {
		/** True while the scene has an environment. */
		readonly on: boolean;
		/** Its intensity, or 0 without one. */
		readonly intensity: number;
	};
	/** The reflection probes that light the scene: 0 on a device that draws no half-float targets. */
	readonly reflectionProbes: number;
	/** The scene's light probe grid, from `scene.setLightProbeGrid`. */
	readonly probeGrid: {
		/** True while the scene has a probe grid. */
		readonly on: boolean;
		/** Its intensity, or 0 without one. */
		readonly intensity: number;
		/** The share of the environment's diffuse light that it takes, or 0 without one. */
		readonly environmentWeight: number;
	};
	/** Each material that draws a listed mesh, once. */
	readonly materials: readonly LightingReportMaterial[];
	/** Each mesh object and each part of an instance batch, hidden or not, by slot. */
	readonly meshes: readonly LightingReportMesh[];
	/** W1443, W1446 and W1447 for each visible mesh or light that raises them, as the check finds them. */
	readonly warnings: readonly EngineWarning[];
}

/** Bits of what a material takes light from, which `materialLight` reads. */
const DIFFUSE = MATERIAL_PART_DIFFUSE;
const REFLECTION = MATERIAL_PART_REFLECTION;
const EMITS = 4;
/** Its `envIntensity` is above 0. */
const ENVIRONMENT = 8;
/** It takes the reflection probes' light: its flag allows them, and it is not a decal. */
const PROBES = 16;
/** It takes the diffuse light of the environment, the probes and the probe grid. */
const SKY_DIFFUSE = 32;
/** It draws a light map whose texture lives, at any intensity. */
const LIGHT_MAP = 64;
/** Its light map's intensity is above 0. */
const LIGHT_MAP_LIT = 128;
/** Its light map reads the second set of texture coordinates. */
const SECOND_SET = 256;
/** It lets light through, at a transmission above 0. */
const TRANSMITS = 512;
/** A decal, whose box gives its maps their texture coordinates. */
const DECAL = 1024;
const UNLIT = 2048;
const CUSTOM = 4096;
/** A shadow catcher, which draws no color of its own. */
const SHADOWS_ONLY = 8192;
/** The bits of a material that shows a color: one that a missing path leaves black by mistake. */
const COLORED = DIFFUSE | REFLECTION | EMITS | TRANSMITS;

/** Bits of the paths by which light reaches one mesh, in the order of `PATHS`. */
const PATH_LIGHT_MAP = 1;
const PATH_EMISSIVE = 2;
const PATH_ENVIRONMENT = 4;
const PATH_PROBE_GRID = 8;
const PATH_REFLECTION_PROBE = 16;
const PATH_DIRECT = 32;
const PATH_TRANSMISSION = 64;
const PATH_UNLIT = 128;
const PATH_CUSTOM = 256;
const PATHS: readonly LightPath[] = [
	'lightMap',
	'emissive',
	'environment',
	'probeGrid',
	'reflectionProbe',
	'directLights',
	'transmission',
	'unlit',
	'custom',
];

/** Where a mesh reads its light map: at the set that the map names, at its first set, or nowhere. */
const COORDS_OWN = 0;
const COORDS_FIRST = 1;
const COORDS_NONE = 2;

/** Bits of what lights every mesh in a camera's view: a kept directional light, or a fill light. */
const CAMERA_DIRECTIONAL = 1;
const CAMERA_FILL = 2;

/**
 * The distance in meters from a shadow-casting spot or point light to a large surface within which
 * the light's tile can show the surface's own shadow: a surface that the light does not reach from
 * the far side, such as a double-sided or concave one, compares its lit side with its own depth.
 * The reproduction measured the fault at this distance and nearer with the default biases. The gap
 * is measured to the mesh's world bounding sphere; a light that lies inside those bounds has no
 * measured gap and is not named.
 */
const NEAR_SHADOW = 1.0;

/** The causes that a mesh warns for, one bit each, which the check remembers per mesh. */
const MISSING_SET = 1;
const NO_PATH = 2;
const CAUSES = [MISSING_SET, NO_PATH] as const;

const WARNING_CODES: Readonly<Record<number, WarningCode>> = {
	[MISSING_SET]: 'W1443',
	[NO_PATH]: 'W1446',
};

const SLOT_MASK = (1 << HANDLE_SLOT_BITS) - 1;

/**
 * The engine core's answer for a pair that draws with a build that reads the probe grid, which the
 * check takes while the scene has no grid: the grid's bits then move no path.
 */
const PAIR_ANY_BUILD = PAIR_LIGHT_DRAWN | PAIR_LIGHT_GRID | PAIR_LIGHT_GRID_BESIDE_AREA;

/**
 * What the rules take from the engine, which the scene hands them. The module imports no engine
 * code but constants and types. A module that it shared with the start would get a file of its
 * own, which every page would download, and a release build would keep that module's development
 * checks.
 */
export interface LightingHost {
	/** True when a check of `mode` runs in this build. */
	runs(mode: LightingCheck): boolean;
	/** Prints a warning as `null3D <code>: <message>`. */
	warn(code: WarningCode, message: string): void;
	/** The engine error with `code` and `message`. */
	error(code: ErrorCode, message: string): EngineError;
}

/**
 * Visits one mesh with a live mesh and material: a mesh object with `part` 0, or part `part` of a
 * batch. `place` is the mesh object's core handle, which the rules test places by, or 0 for a
 * batch's rows. `seen` is true when neither it nor a parent is hidden, a camera draws one of its
 * layers, and, for a batch, it has active rows. Gives true to stop the walk.
 */
type Visitor = (
	owner: Object3D | InstanceBatch,
	part: number,
	place: number,
	material: Material,
	geometry: MeshGeometry,
	layers: number,
	seen: boolean,
) => boolean;

/** The scene's light, as the rules read it at their last run. */
interface SceneLight {
	/** True while the scene has an environment at an intensity above 0. */
	environment: boolean;
	/** True while the scene has a probe grid, which may give no light. */
	gridOn: boolean;
	/** True while the probe grid gives light: its intensity and its environment weight are above 0. */
	grid: boolean;
	/** True while the probe grid's light takes the whole place of the environment's diffuse light. */
	gridReplaces: boolean;
	/**
	 * True while the scene holds a rectangle or tube light, shown or not: the engine core then draws
	 * every mesh with the builds that light by them, which read no probe grid.
	 */
	areaLights: boolean;
	/** True while a reflection probe lights the scene. */
	probes: boolean;
	/** The layers of every camera that draws. */
	drawn: number;
}

/**
 * The bits of what `material` takes light from: its shading, and its values in the engine core's
 * row, which hold what the sketch last set, so a release build reads the same. 0 for a material
 * whose row the core does not hold.
 */
function materialLight(material: Material): number {
	const { shading } = material;
	if (shading >= SHADING_CUSTOM_FIRST) return CUSTOM;
	if (shading !== SHADING_LIT && shading !== SHADING_LINE_LIT) return UNLIT;
	const { core } = material;
	const { glue } = core;
	const id = material.id;
	const address = glue.materialRow(id);
	if (address === 0) return 0;
	const features = glue.materialFeatures(id);
	const heap = core.heap(Float32Array);
	const row = address >>> 2;
	let bits = partsOfRow(heap, row, material);
	if ((features & MATERIAL_FEATURE_SHADOW_CATCHER) !== 0) bits |= SHADOWS_ONLY;
	if ((features & MATERIAL_FEATURE_DECAL) !== 0) bits |= DECAL;
	const emissive = brightest(heap, row + MATERIAL_PARAM_EMISSIVE);
	if (emissive * (heap[row + MATERIAL_PARAM_EMISSIVE_INTENSITY] as number) > 0) bits |= EMITS;
	if (
		(features & MATERIAL_FEATURE_TRANSMISSION) !== 0 &&
		(heap[row + MATERIAL_PARAM_TRANSMISSION] as number) > 0
	)
		bits |= TRANSMITS;
	const flags = heap[row + MATERIAL_ROW_FLAGS] as number;
	if ((flags & MATERIAL_FLAG_NO_ENVIRONMENT_DIFFUSE) === 0) bits |= SKY_DIFFUSE;
	if ((heap[row + MATERIAL_PARAM_ENV_INTENSITY] as number) > 0) bits |= ENVIRONMENT;
	if ((flags & MATERIAL_FLAG_NO_PROBES) === 0 && (bits & DECAL) === 0) bits |= PROBES;
	const lightMap = drawnLightMap(material);
	if (lightMap !== undefined) {
		bits |= LIGHT_MAP;
		if ((heap[row + MATERIAL_PARAM_LIGHT_MAP_INTENSITY] as number) > 0) bits |= LIGHT_MAP_LIT;
		if (lightMap.uvSet === 1) bits |= SECOND_SET;
	}
	return bits;
}

/** The light map that `material` draws: one whose texture lives, or undefined. */
function drawnLightMap(material: Material): Texture | undefined {
	const map = material.drawnLightMap;
	return map?.live === true ? map : undefined;
}

/** The address of the file that made `material`'s light map, or null. */
function sourceOf(material: Material): string | null {
	const map = drawnLightMap(material);
	return map !== undefined && map.source !== '' ? map.source : null;
}

/** The brightest of the three components from `at`. */
function brightest(heap: Float32Array, at: number): number {
	return Math.max(heap[at] as number, heap[at + 1] as number, heap[at + 2] as number);
}

/**
 * Where a mesh of `geometry` reads the light map of a material with `bits`, as a `COORDS_*` code.
 * It follows the vertex layout's rule for a map's coordinates, which its tests compare: the rules
 * keep their own copy, as importing the drawing code's would split the engine's start into more
 * files.
 */
function coordsOf(bits: number, geometry: MeshGeometry): number {
	// A decal's box gives its maps their texture coordinates, whatever the mesh holds.
	if ((bits & (LIGHT_MAP | DECAL)) !== LIGHT_MAP) return COORDS_OWN;
	const format = geometry.vertexFormat;
	if ((format & VERTEX_UV0) === 0) return COORDS_NONE;
	return (bits & SECOND_SET) === 0 || (format & VERTEX_UV1) !== 0 ? COORDS_OWN : COORDS_FIRST;
}

/**
 * The causes, in `CAUSES` bits, of a mesh with the material light `bits`, the `COORDS_*` code and
 * `paths`.
 */
function causesOf(bits: number, coords: number, paths: number): number {
	let causes = 0;
	// A light map lights the diffuse part alone, so only there does a missing set move its light.
	if ((bits & (LIGHT_MAP | DIFFUSE)) === (LIGHT_MAP | DIFFUSE) && coords !== COORDS_OWN)
		causes |= MISSING_SET;
	if (paths === 0 && (bits & SHADOWS_ONLY) === 0 && (bits & COLORED) !== 0) causes |= NO_PATH;
	return causes;
}

/** True when neither `object` nor a parent of it is hidden. */
function shown(object: Object3D): boolean {
	for (let at: Object3D | null = object; at !== null; at = at.liveParent)
		if ((at.flags & FLAG_VISIBLE) === 0) return false;
	return true;
}

/** True for a live batch that draws meshes, at the index of its own core batch in the scene's list. */
function ownBatch(batch: InstanceBatch | undefined, index: number): batch is InstanceBatch {
	return (
		batch !== undefined &&
		batch.destroyedFrame < 0 &&
		batch.face === undefined &&
		(batch.id & SLOT_MASK) === index
	);
}

/** The name that reports give an object: its own, or its description. */
function objectName(object: Object3D): string {
	return object.name !== '' ? object.name : object.describe();
}

/** The name of part `part` of a batch, as reports give it. */
function partName(batch: InstanceBatch, part: number): string {
	const what = batch.describe();
	return batch.parts.length > 0 ? `part ${part + 1} of ${what}` : what;
}

/** How a warning or an error names a mesh and its material. */
function who(owner: Object3D | InstanceBatch, part: number, material: Material): string {
	const mesh = 'handle' in owner ? `the mesh ${owner.describe()}` : partName(owner, part);
	return `${mesh} with the material "${material.name}"`;
}

/**
 * @internal The scene's lighting rules: its report, and its check, which the sketch runner calls
 * before each frame. The scene makes it once its module has loaded.
 */
export class SceneLighting {
	/** What the check does, as the sketch's options set it. */
	private mode: LightingCheck = 'off';
	/** True when the check runs in this build: `'error'`, or `'warn'` in a development build. */
	private active = false;
	/** The scene's count of changes that can move a light path, at the check's last run. */
	private seenChanges = -1;
	/** The causes that a warning named for each mesh object or batch, so each warns once. */
	private readonly warned = new WeakMap<object, number>();
	/** The lights that W1447 named, so each warns once. */
	private readonly nearWarned = new WeakSet<Light>();
	/** The layers of each camera that draws, kept between runs so a run allocates nothing. */
	private readonly cameraLayers: number[] = [];
	/** What lights every mesh in each camera's view, in `CAMERA_*` bits, as `cameraLayers` orders them. */
	private readonly cameraLight: number[] = [];
	/** The cameras in `cameraLayers` at the last measure. */
	private cameras = 0;
	/** The shown directional lights that share a layer with a camera that draws. */
	private readonly directional: Light[] = [];
	private directionals = 0;
	/** The shown ambient and hemisphere lights that give light. */
	private readonly fills: Light[] = [];
	private fillCount = 0;
	/** The shown point, spot, rectangle and tube lights that give light. */
	private readonly ranged: Light[] = [];
	private rangedCount = 0;
	/** The shown point and spot lights that cast shadows, whose tiles can show self-shadow. */
	private readonly casting: Light[] = [];
	private castingCount = 0;
	/** The error that the last walk found with `'error'`. */
	private found: EngineError | undefined;
	private readonly light: SceneLight = {
		environment: false,
		gridOn: false,
		grid: false,
		gridReplaces: false,
		areaLights: false,
		probes: false,
		drawn: 0,
	};

	constructor(
		private readonly scene: Scene,
		private readonly materials: Materials | undefined,
		mode: LightingCheck,
		private readonly host: LightingHost,
	) {
		this.setMode(mode);
	}

	/** Sets what the check does, and has the next check run whatever changed. */
	setMode(mode: LightingCheck): void {
		this.mode = mode;
		this.active = this.host.runs(mode);
		this.seenChanges = -1;
	}

	/**
	 * Runs the check when something that can move a light path changed since its last run: it warns
	 * for each new mesh and cause, or gives the error of the first that it finds with `'error'`.
	 * Reading the materials that changed costs one read of each row, and the scene's meshes are read
	 * only when a material's light changed or the scene changed. Allocates nothing unless it warns.
	 */
	check(): EngineError | undefined {
		if (!this.active) return undefined;
		const { scene } = this;
		const changes = scene.lightingChanges;
		let changed = changes !== this.seenChanges;
		const stale = this.materials?.lightingStale;
		if (stale !== undefined && stale.length > 0) {
			for (let k = 0; k < stale.length; k++) {
				const material = stale[k] as Material;
				material.lightingStale = false;
				// A material that goes leaves its meshes drawing nothing.
				const bits = material.live ? materialLight(material) : -1;
				if (bits !== material.lightingBits) changed = true;
				material.lightingBits = bits;
			}
			stale.length = 0;
		}
		if (!changed) return undefined;
		this.seenChanges = changes;
		return this.walk();
	}

	/** The report that `scene.lightingReport()` gives. */
	report(): LightingReport {
		const { scene } = this;
		this.measure();
		const materials = new Map<Material, { bits: number; meshes: string[] }>();
		const meshes: LightingReportMesh[] = [];
		const warnings: EngineWarning[] = [];
		const near = new Set<Light>();
		this.visit((owner, part, place, material, geometry, layers, seen) => {
			const name = 'handle' in owner ? objectName(owner) : partName(owner, part);
			let entry = materials.get(material);
			if (entry === undefined) {
				entry = { bits: materialLight(material), meshes: [] };
				materials.set(material, entry);
			}
			entry.meshes.push(name);
			const { bits } = entry;
			const pair = scene.core.glue.pairLight(geometry.id, material.id);
			const coords = coordsOf(bits, geometry);
			const names = new Set<string>();
			const paths = this.pathsOf(bits, pair, coords, place, layers, names);
			const visible = seen && (pair & PAIR_LIGHT_DRAWN) !== 0;
			meshes.push({
				name,
				slot: 'handle' in owner ? owner.slot : null,
				material: material.name,
				visible,
				paths: PATHS.filter((_, k) => (paths & (1 << k)) !== 0),
				lightMap: (paths & PATH_LIGHT_MAP) !== 0 ? sourceOf(material) : null,
				lights: [...names],
			});
			const causes = visible ? causesOf(bits, coords, paths) : 0;
			for (const cause of CAUSES)
				if ((causes & cause) !== 0)
					warnings.push({
						code: WARNING_CODES[cause] as WarningCode,
						message: this.warningText(cause, who(owner, part, material), bits, coords, pair),
					});
			if (
				visible &&
				place !== 0 &&
				'flags' in owner &&
				(owner.flags & FLAG_RECEIVE_SHADOWS) !== 0 &&
				(bits & COLORED) !== 0
			) {
				const surface = who(owner, part, material);
				const { glue } = scene.core;
				let radius = -1;
				for (let c = 0; c < this.castingCount; c++) {
					const lamp = this.casting[c] as Light;
					if (near.has(lamp) || !this.lightsMesh(lamp, layers)) continue;
					const gap = glue.shadowGap(lamp.id, place);
					if (gap <= 0 || gap > NEAR_SHADOW) continue;
					if (radius < 0) radius = glue.worldRadius(place);
					if (radius < gap) continue;
					near.add(lamp);
					warnings.push({ code: 'W1447', message: this.nearText(lamp, surface, gap) });
				}
			}
			return false;
		});
		const environment = scene.lightingEnvironment;
		const grid = scene.lightingProbeGrid;
		return {
			environment: { on: environment?.on ?? false, intensity: environment?.intensity ?? 0 },
			reflectionProbes: scene.lightingProbes,
			probeGrid: {
				on: grid?.on ?? false,
				intensity: grid?.intensity ?? 0,
				environmentWeight: grid?.environmentWeight ?? 0,
			},
			materials: [...materials].map(([material, { bits, meshes: names }]) =>
				materialEntry(material, bits, names),
			),
			meshes,
			warnings,
		};
	}

	/**
	 * The paths that reach a mesh on `layers` whose material takes the light of `bits`, drawn with
	 * the core's `pair` bits, which reads its light map as `coords` says. `place` is the mesh
	 * object's core handle, or 0 for a batch's rows. Without `names`, it stops looking at scene
	 * lights and probes once another path reaches the mesh. With `names`, it looks at every one,
	 * and adds the name of each scene light that gives the mesh light.
	 */
	private pathsOf(
		bits: number,
		pair: number,
		coords: number,
		place: number,
		layers: number,
		names?: Set<string>,
	): number {
		if ((bits & UNLIT) !== 0) return PATH_UNLIT;
		if ((bits & CUSTOM) !== 0) return PATH_CUSTOM;
		const { light } = this;
		const diffuse = (bits & DIFFUSE) !== 0;
		const reflection = (bits & REFLECTION) !== 0;
		const grid = (pair & (light.areaLights ? PAIR_LIGHT_GRID_BESIDE_AREA : PAIR_LIGHT_GRID)) !== 0;
		const sky = diffuse && (bits & SKY_DIFFUSE) !== 0;
		// The light around the surface reaches a colored reflection, and a diffuse part that takes it
		// where the probe grid does not take its place.
		const around = reflection || (sky && !(grid && light.gridReplaces));
		let paths = 0;
		if ((bits & EMITS) !== 0) paths |= PATH_EMISSIVE;
		if ((bits & TRANSMITS) !== 0) paths |= PATH_TRANSMISSION;
		if (diffuse && (bits & LIGHT_MAP_LIT) !== 0 && coords !== COORDS_NONE) paths |= PATH_LIGHT_MAP;
		if (sky && grid && light.grid) paths |= PATH_PROBE_GRID;
		if (around && (bits & ENVIRONMENT) !== 0) {
			if (light.environment) paths |= PATH_ENVIRONMENT;
			if (
				light.probes &&
				(bits & PROBES) !== 0 &&
				(names !== undefined || paths === 0) &&
				(place === 0 || this.scene.core.glue.probesReach(place) !== 0)
			)
				paths |= PATH_REFLECTION_PROBE;
		}
		if ((names !== undefined || paths === 0) && this.direct(place, diffuse, layers, names))
			paths |= PATH_DIRECT;
		return paths;
	}

	/**
	 * True when a scene light gives light to a mesh on `layers`, in the view of a camera that draws
	 * it: a directional light that the view keeps, a point, spot or area light whose range meets the
	 * mesh, or, for a material with a diffuse part, an ambient or hemisphere light. Each gives light.
	 * `place` is the mesh object's core handle, or 0 for a batch, whose rows every range reaches.
	 * With `names`, it adds the name of each light that gives the mesh light, and looks at all.
	 */
	private direct(place: number, diffuse: boolean, layers: number, names?: Set<string>): boolean {
		const { cameraLayers, cameraLight, cameras } = this;
		const { glue } = this.scene.core;
		for (let k = 0; k < cameras; k++) {
			const camera = cameraLayers[k] as number;
			if ((camera & layers) === 0) continue;
			const lit = cameraLight[k] as number;
			if (names === undefined) {
				if ((lit & CAMERA_DIRECTIONAL) !== 0 || (diffuse && (lit & CAMERA_FILL) !== 0)) return true;
			} else {
				for (let d = 0; d < this.directionals; d++) {
					const lamp = this.directional[d] as Light;
					if (lamp.shines && this.kept(lamp, camera)) names.add(objectName(lamp));
				}
				if (diffuse)
					for (let f = 0; f < this.fillCount; f++) {
						const lamp = this.fills[f] as Light;
						if ((lamp.layerMask & camera) !== 0) names.add(objectName(lamp));
					}
			}
			for (let r = 0; r < this.rangedCount; r++) {
				const lamp = this.ranged[r] as Light;
				if ((lamp.layerMask & camera) === 0) continue;
				if (place !== 0 && glue.lightReaches(lamp.id, place) === 0) continue;
				if (names === undefined) return true;
				names.add(objectName(lamp));
			}
		}
		return names !== undefined && names.size > 0;
	}

	/**
	 * True when a view of `layers` keeps the directional light `lamp`, as the engine core does: it
	 * shares a layer with the view, and fewer than the kept count of the shown directional lights
	 * that share one came before it.
	 */
	private kept(lamp: Light, layers: number): boolean {
		if ((lamp.layerMask & layers) === 0) return false;
		let before = 0;
		for (let d = 0; d < this.directionals; d++) {
			const other = this.directional[d] as Light;
			if (other.order < lamp.order && (other.layerMask & layers) !== 0) before++;
		}
		return before < LIGHT_DIRECTIONAL_KEPT;
	}

	/**
	 * Calls `visit` with each mesh object and each part of a mesh batch that has a live mesh and a
	 * live material: the override material while the scene has one. Stops at the first `visit` that
	 * gives true. Reads the layers that `measure` found.
	 */
	private visit(visit: Visitor): void {
		const { scene, light } = this;
		const override = scene.overrideMaterial;
		const objects = scene.lightingObjects;
		for (let slot = 0; slot < objects.length; slot++) {
			const object = objects[slot];
			if (object === undefined || object.destroyedFrame !== -1) continue;
			if (object.lightingRole !== LIGHTING_MESH) continue;
			const { material, mesh } = object as Mesh;
			const drawn = override ?? material;
			if (drawn === undefined || !drawn.live || mesh === undefined || !mesh.live) continue;
			const layers = object.layerMask;
			const seen = (layers & light.drawn) !== 0 && shown(object);
			if (visit(object, 0, object.handle, drawn, mesh, layers, seen)) return;
		}
		const batches = scene.lightingBatches;
		for (let index = 0; index < batches.length; index++) {
			const batch = batches[index];
			if (!ownBatch(batch, index)) continue;
			const { meshes, materials } = batch.uses;
			const layers = batch.layerMask;
			const seen = (layers & light.drawn) !== 0 && batch.activeRows > 0;
			for (let part = 0; part < meshes.length; part++) {
				const drawn = override ?? materials[part];
				const mesh = meshes[part];
				if (drawn === undefined || !drawn.live || mesh === undefined || !mesh.live) continue;
				if (visit(batch, part, 0, drawn, mesh, layers, seen)) return;
			}
		}
	}

	/**
	 * Measures the scene's light, then judges each visible mesh. Gives the error of the first fault
	 * with `'error'`.
	 */
	private walk(): EngineError | undefined {
		this.measure();
		this.found = undefined;
		this.visit(this.judge);
		return this.found;
	}

	/**
	 * Judges one drawn mesh: warns once for each cause that it has not warned for, or keeps the
	 * error of its first cause with `'error'` and stops the walk. One function for the scene's life,
	 * so a walk allocates nothing unless it warns.
	 */
	private readonly judge: Visitor = (owner, part, place, material, geometry, layers, seen) => {
		if (!seen) return false;
		let bits = material.lightingBits;
		// A light map whose texture went since the last read draws no more.
		if (bits < 0 || ((bits & LIGHT_MAP) !== 0 && drawnLightMap(material) === undefined)) {
			bits = materialLight(material);
			material.lightingBits = bits;
		}
		// A light that stands within a large surface's own scale can show the surface's self-shadow,
		// whether or not the material's paths would warn for anything else. A material with no color
		// of its own, such as an unlit one, cannot show it. A gap of 0 says the light lies inside the
		// bounds, where the rule has no distance to measure, so it names no light there.
		if (
			place !== 0 &&
			'flags' in owner &&
			(owner.flags & FLAG_RECEIVE_SHADOWS) !== 0 &&
			(bits & COLORED) !== 0
		) {
			const { glue } = this.scene.core;
			let radius = -1;
			let surface = '';
			for (let c = 0; c < this.castingCount; c++) {
				const lamp = this.casting[c] as Light;
				if (this.nearWarned.has(lamp) || !this.lightsMesh(lamp, layers)) continue;
				const gap = glue.shadowGap(lamp.id, place);
				if (gap <= 0 || gap > NEAR_SHADOW) continue;
				if (radius < 0) radius = glue.worldRadius(place);
				if (radius < gap) continue;
				surface = surface || who(owner, part, material);
				this.nearWarned.add(lamp);
				const text = this.nearText(lamp, surface, gap);
				if (this.mode === 'error') {
					this.found = this.host.error('E1439', `the scene's lighting check found W1447: ${text}`);
					return true;
				}
				this.host.warn('W1447', text);
			}
		}
		// Without a grid, the core's answer matters only to a mesh that would warn, so most meshes
		// cost no call into the core.
		const { glue } = this.scene.core;
		const gridOn = this.light.gridOn;
		const pair = gridOn ? glue.pairLight(geometry.id, material.id) : PAIR_ANY_BUILD;
		if ((pair & PAIR_LIGHT_DRAWN) === 0) return false;
		const coords = coordsOf(bits, geometry);
		const causes = causesOf(bits, coords, this.pathsOf(bits, pair, coords, place, layers));
		if (causes === 0) return false;
		if (!gridOn && (glue.pairLight(geometry.id, material.id) & PAIR_LIGHT_DRAWN) === 0)
			return false;
		const name = who(owner, part, material);
		if (this.mode === 'error') {
			const cause = (causes & MISSING_SET) !== 0 ? MISSING_SET : NO_PATH;
			const text = this.warningText(cause, name, bits, coords, pair);
			this.found = this.host.error(
				'E1439',
				`the scene's lighting check found ${WARNING_CODES[cause]}: ${text}`,
			);
			return true;
		}
		// One mesh object or batch keeps each part's causes in bits of their own.
		const shift = 2 * Math.min(part, 14);
		const warned = this.warned.get(owner) ?? 0;
		const fresh = (causes << shift) & ~warned;
		if (fresh === 0) return false;
		this.warned.set(owner, warned | fresh);
		for (const cause of CAUSES)
			if (((cause << shift) & fresh) !== 0)
				this.host.warn(
					WARNING_CODES[cause] as WarningCode,
					this.warningText(cause, name, bits, coords, pair),
				);
		return false;
	};

	/**
	 * Measures what lights the scene now. Before the first frame, a scene whose rules read places,
	 * with a point, spot or area light that gives light or a reflection probe, has its world brought
	 * up to date first.
	 */
	private measure(): void {
		const { scene, light, cameraLayers, cameraLight } = this;
		light.environment = scene.lightingEnvironment?.lights === true;
		const grid = scene.lightingProbeGrid;
		const gridOn = grid?.on === true;
		light.gridOn = gridOn;
		light.grid = gridOn && grid.intensity > 0 && grid.environmentWeight > 0;
		light.gridReplaces = gridOn && grid.environmentWeight >= 1;
		light.probes = scene.lightingProbes > 0;
		const cameras = scene.lightingCameras(cameraLayers);
		this.cameras = cameras;
		let drawn = 0;
		for (let k = 0; k < cameras; k++) drawn |= cameraLayers[k] as number;
		light.drawn = drawn;
		let directionals = 0;
		let fills = 0;
		let ranged = 0;
		let casting = 0;
		let area = false;
		const objects = scene.lightingObjects;
		for (let slot = 0; slot < objects.length; slot++) {
			const object = objects[slot];
			if (object === undefined || object.destroyedFrame !== -1) continue;
			const role = object.lightingRole;
			if (role < LIGHTING_DIRECTIONAL) continue;
			if (role === LIGHTING_AREA) area = true;
			if ((object.layerMask & drawn) === 0 || !shown(object)) continue;
			const lamp = object as Light;
			// A dark directional light still takes a place among the ones that a view keeps.
			if (role === LIGHTING_DIRECTIONAL) this.directional[directionals++] = lamp;
			else if (!lamp.shines) continue;
			else if (role === LIGHTING_FILL) this.fills[fills++] = lamp;
			else {
				this.ranged[ranged++] = lamp;
				if (role === LIGHTING_RANGE && (lamp.flags & FLAG_CAST_SHADOWS) !== 0)
					this.casting[casting++] = lamp;
			}
		}
		this.directionals = directionals;
		this.fillCount = fills;
		this.rangedCount = ranged;
		this.castingCount = casting;
		light.areaLights = area;
		for (let k = 0; k < cameras; k++) {
			const layers = cameraLayers[k] as number;
			let lit = 0;
			for (let d = 0; d < directionals; d++) {
				const lamp = this.directional[d] as Light;
				if (lamp.shines && this.kept(lamp, layers)) {
					lit |= CAMERA_DIRECTIONAL;
					break;
				}
			}
			for (let f = 0; f < fills; f++)
				if (((this.fills[f] as Light).layerMask & layers) !== 0) {
					lit |= CAMERA_FILL;
					break;
				}
			cameraLight[k] = lit;
		}
		if (ranged > 0 || light.probes) scene.settleWorld();
	}

	/**
	 * True when a camera that draws a mesh on `layers` shares a layer with `lamp`, so the light
	 * lights the mesh. A light's layers decide the views that give its light, as the core does, not
	 * the mesh's own mask.
	 */
	private lightsMesh(lamp: Light, layers: number): boolean {
		for (let k = 0; k < this.cameras; k++) {
			const camera = this.cameraLayers[k] as number;
			if ((camera & layers) !== 0 && (camera & lamp.layerMask) !== 0) return true;
		}
		return false;
	}

	/** The text of W1447 for the light `lamp`, the surface `surface` that it stands near and `gap`. */
	private nearText(lamp: Light, surface: string, gap: number): string {
		// Show only a measured distance: a gap below the shown precision says so rather than reading 0.
		const shown = gap < 0.01 ? 'less than 0.01 m' : `${gap.toFixed(2)} m`;
		return `the shadow-casting light "${objectName(lamp)}" stands ${shown} from ${surface}, within ${NEAR_SHADOW} m of a large surface that receives shadows, where its shadow tile can show that surface's own shadow as stripes or speckles. Raise the light's bias and normalBias, or move the light further from the surface. ?view=shadows-local shows the surface's shadow.`;
	}

	/** The text of a warning, which an error of the check repeats. */
	private warningText(
		cause: number,
		name: string,
		bits: number,
		coords: number,
		pair: number,
	): string {
		if (cause === MISSING_SET)
			return coords === COORDS_NONE
				? `${name} has a light map, and the mesh has no texture coordinates, so the light map does not draw on it. Give the mesh the set of texture coordinates that the bake used.`
				: `${name} reads its light map at the second set of texture coordinates, and the mesh has only one set, so it reads its first set there and the light lands in the wrong place. Give the mesh a second set for the light map, or load the light map with uvSet: 0 when its bake used the first set.`;
		return `${name} draws black: no light reaches it. ${this.noPathReason(bits, coords, pair)} Give it an environment or a probe with an envIntensity above 0, a scene light that reaches it, a light map on a material with a diffuse color, or an emissive or unlit material.`;
	}

	/** Why a mesh of a material with `bits` has no light path, in a sentence. */
	private noPathReason(bits: number, coords: number, pair: number): string {
		const { light } = this;
		const rest = 'and no environment, probe or scene light reaches it.';
		if ((bits & LIGHT_MAP) !== 0) {
			if ((bits & DIFFUSE) === 0)
				return `Its material is a metal, so it takes nothing from its light map, ${rest}`;
			if (coords === COORDS_NONE)
				return `Its mesh has no texture coordinates, so its light map does not draw, ${rest}`;
			if ((bits & LIGHT_MAP_LIT) === 0) return `Its light map intensity is 0, ${rest}`;
		}
		const sky = light.environment || light.probes || light.grid;
		if (sky && (bits & (DIFFUSE | REFLECTION | SKY_DIFFUSE)) === DIFFUSE)
			return "Its material's environmentDiffuse is false, so the environment, the probes and the probe grid give its diffuse color nothing, and no scene light reaches it.";
		if ((light.environment || light.probes) && (bits & ENVIRONMENT) === 0)
			return "Its material's envIntensity is 0, so the environment and the reflection probes give it nothing, and no probe grid or scene light reaches it.";
		if (light.grid && (bits & DIFFUSE) !== 0) {
			if ((pair & (PAIR_LIGHT_GRID | PAIR_LIGHT_GRID_BESIDE_AREA)) === 0)
				return 'Its material draws with a build that reads no probe grid, such as one with a clear coat, transmission or weighted blending, and no environment or scene light reaches it.';
			if (light.areaLights)
				return 'The scene holds a rectangle or tube light, so no mesh reads the probe grid, and no environment or scene light reaches it.';
		}
		return 'No environment, probe or scene light reaches it, and its material has no light map, emissive color or unlit shading.';
	}
}

/** A material's entry in the report, from its row in the engine core. */
function materialEntry(
	material: Material,
	bits: number,
	meshes: readonly string[],
): LightingReportMaterial {
	const { core } = material;
	const id = material.id;
	const features = core.glue.materialFeatures(id);
	const address = core.glue.materialRow(id);
	const heap = core.heap(Float32Array);
	const row = address >>> 2;
	const value = (param: number) => (address === 0 ? 0 : (heap[row + param] as number));
	const map = drawnLightMap(material);
	const kind =
		(bits & CUSTOM) !== 0
			? 'custom'
			: (bits & UNLIT) !== 0
				? 'unlit'
				: (bits & SHADOWS_ONLY) !== 0
					? 'shadowCatcher'
					: 'standard';
	return {
		name: material.name,
		kind,
		meshes,
		lightMap:
			map === undefined
				? null
				: {
						address: sourceOf(material),
						uvSet: map.uvSet,
						intensity: material.lightMapIntensity[0] as number,
						minRadiance: material.lightMapMinRadiance[0] as number,
						scale: material.bakeScale,
						directional: material.drawnLightMapDirection,
					},
		envIntensity: value(MATERIAL_PARAM_ENV_INTENSITY),
		environmentDiffuse: (bits & SKY_DIFFUSE) !== 0,
		probeReflections: (value(MATERIAL_ROW_FLAGS) & MATERIAL_FLAG_NO_PROBES) === 0,
		metalness: value(MATERIAL_PARAM_METALNESS),
		roughness: value(MATERIAL_PARAM_ROUGHNESS),
		emissiveStrength:
			address === 0
				? 0
				: brightest(heap, row + MATERIAL_PARAM_EMISSIVE) * value(MATERIAL_PARAM_EMISSIVE_INTENSITY),
		transparency: {
			blend:
				(features &
					(MATERIAL_FEATURE_BLEND | MATERIAL_FEATURE_ADDITIVE | MATERIAL_FEATURE_MULTIPLY)) !==
				0,
			alphaTest:
				(features &
					(MATERIAL_FEATURE_ALPHA_MASK |
						MATERIAL_FEATURE_ALPHA_HASH |
						MATERIAL_FEATURE_ALPHA_TO_COVERAGE)) !==
				0,
			transmission:
				(features & MATERIAL_FEATURE_TRANSMISSION) !== 0 ? value(MATERIAL_PARAM_TRANSMISSION) : 0,
		},
	};
}
