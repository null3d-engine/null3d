// The scene's lighting report and its lighting check: the paths by which light reaches each mesh
// that the scene draws, from the state that the sketch's thread holds. A release build gives the
// whole report, because it reads the engine core's material rows and the scene's own records, not
// the records of the development build's inspector. The check applies the same rules before the
// first frame and before each frame after a change that can move a path. It warns or throws for a
// mesh that draws black (W1446), and for a mesh whose light map reads a set of texture coordinates
// that the mesh lacks (W1443). A frame with no change compares a count and the length of a list.
//
// The rules read layers, flags and values, never places: a point light's range, a spot light's
// cone and a reflection probe's box do not limit the paths that the report lists.

import { DEV } from '../errors/checks';
import { EngineError } from '../errors/engine-error';
import { raiseWarning } from '../errors/warn';
import type { EngineWarning, WarningCode } from '../errors/warnings';
import {
	FLAG_VISIBLE,
	HANDLE_SLOT_BITS,
	MATERIAL_FEATURE_ADDITIVE,
	MATERIAL_FEATURE_ALPHA_HASH,
	MATERIAL_FEATURE_ALPHA_MASK,
	MATERIAL_FEATURE_ALPHA_TO_COVERAGE,
	MATERIAL_FEATURE_BLEND,
	MATERIAL_FEATURE_MULTIPLY,
	MATERIAL_FEATURE_SHADOW_CATCHER,
	MATERIAL_FEATURE_TRANSMISSION,
	MATERIAL_FLAG_NO_ENVIRONMENT_DIFFUSE,
	MATERIAL_FLAG_NO_PROBES,
	MATERIAL_PARAM_COLOR,
	MATERIAL_PARAM_EMISSIVE,
	MATERIAL_PARAM_EMISSIVE_INTENSITY,
	MATERIAL_PARAM_ENV_INTENSITY,
	MATERIAL_PARAM_LIGHT_MAP_INTENSITY,
	MATERIAL_PARAM_METALNESS,
	MATERIAL_PARAM_ROUGHNESS,
	MATERIAL_PARAM_TRANSMISSION,
	MATERIAL_ROW_FLAGS,
	SHADING_CUSTOM_FIRST,
	SHADING_LINE_LIT,
	SHADING_LIT,
} from '../generated/core';
import type { Material, Materials, MeshGeometry } from './resources';
import type { InstanceBatch, Mesh, Object3D, Scene } from './scene';

/**
 * A path by which light reaches a mesh, as `scene.lightingReport()` lists them:
 *
 * - `'lightMap'`: the material's light map, on a material with a diffuse color and on a mesh that
 *   has the set of texture coordinates that the map reads.
 * - `'emissive'`: the material's emissive color, at an emissive intensity above 0.
 * - `'environment'`: the scene's environment, from `scene.setEnvironment`, at an intensity above 0
 *   and a material `envIntensity` above 0.
 * - `'probeGrid'`: the scene's light probe grid, on a material with a diffuse color whose
 *   `environmentDiffuse` is not false.
 * - `'reflectionProbe'`: the scene's reflection probes, on a material that takes their light.
 * - `'directLights'`: a scene light that lights a camera's view in which the mesh draws. An
 *   ambient or hemisphere light counts only on a material with a diffuse color.
 * - `'unlit'`: an unlit material, which draws its color as it is.
 * - `'custom'`: a custom material, whose own WGSL decides its light.
 *
 * A material has a diffuse color when its color is above black, and its metalness is below 1 or a
 * metalness map can lower it.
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
	| 'unlit'
	| 'custom';

/**
 * What the scene's lighting check does with a visible mesh that has no light path (W1446) or that
 * lacks the set of texture coordinates that its light map reads (W1443). `'warn'` warns once for
 * each mesh and cause in a development build, and checks nothing in a release build. `'error'`
 * throws E1439 in every build. `'off'` checks nothing.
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
	/** The material's name: a model file's name for it, or `material <n>` with its place in the table. */
	readonly name: string;
	/**
	 * `'standard'` for a lit material, `'unlit'` for one that draws its color as it is, `'custom'`
	 * for a custom material, and `'shadowCatcher'` for one that draws only the shadows that fall on
	 * it.
	 */
	readonly kind: 'standard' | 'unlit' | 'custom' | 'shadowCatcher';
	/** The meshes that it draws, each by its name, or by its description for a mesh without one. */
	readonly meshes: readonly string[];
	/** The light map that the material draws, or null for none. */
	readonly lightMap: {
		/** The address of the file that `assets.loadLightMap` loaded, or null for another texture. */
		readonly address: string | null;
		/** The set of texture coordinates that the map reads: 0 or 1. */
		readonly uvSet: 0 | 1;
		/** The light map intensity that the sketch gave, before the bake's scale. */
		readonly intensity: number;
		/** The scale of the bake's 8-bit map, which the intensity takes, or 1. */
		readonly scale: number;
		/** True when the map draws with a direction. */
		readonly directional: boolean;
	} | null;
	/** The factor of the scene environment's light on the material. */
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
	 * True when it draws: neither it nor a parent is hidden, and a camera draws one of its layers.
	 * An instance batch with no active rows does not draw.
	 */
	readonly visible: boolean;
	/** The paths by which light reaches it, empty for a mesh that draws black. */
	readonly paths: readonly LightPath[];
	/**
	 * The address of the light map that lights it, with the path `'lightMap'`. It is null without
	 * that path, or for a light map that no file load made.
	 */
	readonly lightMap: string | null;
	/** The names of the scene lights that reach it, by their layers, each by its description. */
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
	};
	/** Each material that draws a listed mesh, once. */
	readonly materials: readonly LightingReportMaterial[];
	/** Each mesh object and each part of an instance batch, hidden or not, by slot. */
	readonly meshes: readonly LightingReportMesh[];
	/** W1443 and W1446 for each visible mesh that raises them, as the lighting check finds them. */
	readonly warnings: readonly EngineWarning[];
}

/** What an object is to the lighting rules, which each class of object gives. */
export const LIGHTING_NONE = 0;
/** A mesh object, which draws a mesh with a material. */
export const LIGHTING_MESH = 1;
/** A light that gives diffuse and specular light: a directional, point, spot or area light. */
export const LIGHTING_LIGHT = 2;
/** A light that gives diffuse light alone: an ambient or hemisphere light. */
export const LIGHTING_FILL = 3;

/** Bits of what a material takes light from, which `materialLight` reads. */
const DIFFUSE = 1;
const EMITS = 2;
const TAKES_ENVIRONMENT = 4;
const TAKES_PROBES = 8;
/** The material draws a light map, at any intensity. */
const LIGHT_MAP = 16;
/** Its light map's intensity is above 0. */
const LIGHT_MAP_LIT = 32;
/** Its light map reads the second set of texture coordinates. */
const SECOND_SET = 64;
const UNLIT = 128;
const CUSTOM = 256;
/** A shadow catcher, which draws no color of its own. */
const SHADOWS_ONLY = 512;
/** The material takes the diffuse light of the environment, the probes and the probe grid. */
const SKY_DIFFUSE = 1024;

/** Bits of the paths by which light reaches one mesh, in the order of `PATHS`. */
const PATH_LIGHT_MAP = 1;
const PATH_EMISSIVE = 2;
const PATH_ENVIRONMENT = 4;
const PATH_PROBE_GRID = 8;
const PATH_REFLECTION_PROBE = 16;
const PATH_DIRECT = 32;
const PATH_UNLIT = 64;
const PATH_CUSTOM = 128;
const PATHS: readonly LightPath[] = [
	'lightMap',
	'emissive',
	'environment',
	'probeGrid',
	'reflectionProbe',
	'directLights',
	'unlit',
	'custom',
];

/** The causes that a mesh warns for, one bit each, which the check remembers per mesh. */
const MISSING_SET = 1;
const NO_PATH = 2;
const CAUSES = [MISSING_SET, NO_PATH] as const;

const SLOT_MASK = (1 << HANDLE_SLOT_BITS) - 1;

/**
 * Visits one drawn mesh: a mesh object with `part` 0, or part `part` of a batch. Gives true to stop
 * the walk.
 */
type Visitor = (
	owner: Object3D | InstanceBatch,
	part: number,
	material: Material,
	geometry: MeshGeometry,
	layers: number,
	visible: boolean,
) => boolean;

/** The scene's light, as the rules read it: what it holds, and the layers that its lights reach. */
interface SceneLight {
	environment: boolean;
	probeGrid: boolean;
	probes: boolean;
	/** The layers of every camera that draws. */
	drawn: number;
	/** The layers of the cameras whose views a directional, point, spot or area light lights. */
	lit: number;
	/** The layers of the cameras whose views any light lights, ambient and hemisphere ones included. */
	filled: number;
}

/**
 * The bits of what `material` takes light from: its shading, and its values in the engine core's
 * row, which hold what the sketch last set, so a release build reads the same. 0 for a material
 * that is not live.
 */
function materialLight(material: Material): number {
	const { shading } = material;
	if (shading >= SHADING_CUSTOM_FIRST) return CUSTOM;
	if (shading !== SHADING_LIT && shading !== SHADING_LINE_LIT) return UNLIT;
	const { core } = material;
	const { glue } = core;
	const id = material.id;
	const features = glue.materialFeatures(id);
	const address = glue.materialRow(id);
	if (address === 0) return 0;
	const heap = core.heap(Float32Array);
	const row = address >>> 2;
	let bits = 0;
	if ((features & MATERIAL_FEATURE_SHADOW_CATCHER) !== 0) bits |= SHADOWS_ONLY;
	// A metalness map scales the factor texel by texel, so a material with one can have a diffuse
	// color where its factor alone says metal, as most models' materials do.
	const metal =
		(heap[row + MATERIAL_PARAM_METALNESS] as number) >= 1 &&
		material.mapState?.options.metalnessRoughnessMap === undefined;
	if (brightest(heap, row + MATERIAL_PARAM_COLOR) > 0 && !metal) bits |= DIFFUSE;
	const emissive = brightest(heap, row + MATERIAL_PARAM_EMISSIVE);
	if (emissive * (heap[row + MATERIAL_PARAM_EMISSIVE_INTENSITY] as number) > 0) bits |= EMITS;
	const flags = heap[row + MATERIAL_ROW_FLAGS] as number;
	if ((flags & MATERIAL_FLAG_NO_ENVIRONMENT_DIFFUSE) === 0) bits |= SKY_DIFFUSE;
	if ((heap[row + MATERIAL_PARAM_ENV_INTENSITY] as number) > 0) {
		bits |= TAKES_ENVIRONMENT;
		if ((flags & MATERIAL_FLAG_NO_PROBES) === 0) bits |= TAKES_PROBES;
	}
	const lightMap = material.drawnLightMap;
	if (lightMap !== undefined) {
		bits |= LIGHT_MAP;
		if ((heap[row + MATERIAL_PARAM_LIGHT_MAP_INTENSITY] as number) > 0) bits |= LIGHT_MAP_LIT;
		if (lightMap.uvSet === 1) bits |= SECOND_SET;
	}
	return bits;
}

/** The brightest of the three components from `at`. */
function brightest(heap: Float32Array, at: number): number {
	return Math.max(heap[at] as number, heap[at + 1] as number, heap[at + 2] as number);
}

/**
 * The paths that reach a mesh on `layers` whose material takes the light of `bits`, in a scene
 * of `light`. `second` is true when the mesh has the set of texture coordinates that its light map
 * reads.
 */
function pathsOf(bits: number, layers: number, light: SceneLight, second: boolean): number {
	if ((bits & UNLIT) !== 0) return PATH_UNLIT;
	if ((bits & CUSTOM) !== 0) return PATH_CUSTOM;
	const diffuse = (bits & DIFFUSE) !== 0;
	let paths = 0;
	if ((bits & EMITS) !== 0) paths |= PATH_EMISSIVE;
	if (diffuse && (bits & LIGHT_MAP_LIT) !== 0 && second) paths |= PATH_LIGHT_MAP;
	if ((bits & TAKES_ENVIRONMENT) !== 0 && light.environment) paths |= PATH_ENVIRONMENT;
	if (diffuse && (bits & SKY_DIFFUSE) !== 0 && light.probeGrid) paths |= PATH_PROBE_GRID;
	if ((bits & TAKES_PROBES) !== 0 && light.probes) paths |= PATH_REFLECTION_PROBE;
	if ((layers & light.lit) !== 0 || (diffuse && (layers & light.filled) !== 0))
		paths |= PATH_DIRECT;
	return paths;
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

/** The name that reports and warnings give a material. */
function materialName(material: Material): string {
	return material.name !== '' ? material.name : `material ${material.place}`;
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
	return `${mesh} with the material "${materialName(material)}"`;
}

/** Why a mesh of a material with `bits` has no light path, in a sentence. */
function noPathReason(bits: number, second: boolean, light: SceneLight): string {
	if ((bits & LIGHT_MAP) !== 0 && (bits & DIFFUSE) === 0)
		return 'Its material is a metal or has no color, so it takes nothing from its light map, and no environment, probe or scene light reaches it.';
	if ((bits & LIGHT_MAP) !== 0 && !second)
		return 'Its light map reads the second set of texture coordinates, which the mesh lacks, and no environment, probe or scene light reaches it.';
	if (light.environment && (bits & TAKES_ENVIRONMENT) === 0)
		return "Its material's envIntensity is 0, so the environment gives it nothing, and no probe or scene light reaches it.";
	if (light.probeGrid && (bits & DIFFUSE) !== 0 && (bits & SKY_DIFFUSE) === 0)
		return "Its material's environmentDiffuse is false, so the probe grid gives it nothing, and no environment, reflection probe or scene light reaches it.";
	return 'No environment, probe or scene light reaches it, and its material has no light map, emissive color or unlit shading.';
}

/** The text of a warning, which an error of the check repeats. */
function warningText(
	cause: number,
	name: string,
	bits: number,
	second: boolean,
	light: SceneLight,
): string {
	if (cause === MISSING_SET)
		return `${name} reads its light map at the second set of texture coordinates, and the mesh has only one set, so it reads its first set there and the light lands in the wrong place. Give the mesh a second set for the light map, or load the light map with uvSet: 0 when its bake used the first set.`;
	return `${name} draws black: no light reaches it. ${noPathReason(bits, second, light)} Give it an environment with an envIntensity above 0, a probe, a scene light whose layers share a camera with it, a light map on a material with a diffuse color, or an emissive or unlit material.`;
}

const WARNING_CODES: Readonly<Record<number, WarningCode>> = {
	[MISSING_SET]: 'W1443',
	[NO_PATH]: 'W1446',
};

/**
 * @internal The scene's lighting rules: its report, and its check, which the sketch runner calls
 * before each frame. A scene makes it at the first report or check.
 */
export class SceneLighting {
	/** What the check does, as the sketch's options set it. */
	private mode: LightingCheck = 'off';
	/** True when the check runs in this build: `'error'`, or `'warn'` in a development build. */
	private active = false;
	/** The scene's count of changes that can move a light path, at the check's last run. */
	private seenEdits = -1;
	/** The causes that a warning named for each mesh object or batch, so each warns once. */
	private readonly warned = new WeakMap<object, number>();
	/** The layers of each camera that draws, kept between runs so a run allocates nothing. */
	private readonly cameraLayers: number[] = [];
	/** The cameras in `cameraLayers` at the last measure. */
	private cameras = 0;
	/** The error that the last walk found with `'error'`. */
	private found: EngineError | undefined;
	private readonly light: SceneLight = {
		environment: false,
		probeGrid: false,
		probes: false,
		drawn: 0,
		lit: 0,
		filled: 0,
	};

	constructor(
		private readonly scene: Scene,
		private readonly materials: Materials | undefined,
	) {}

	/**
	 * Sets what the check does, and has the next check run whatever changed. Throws E1214 for a
	 * value that is not a check's.
	 */
	setMode(mode: LightingCheck): void {
		if (mode !== 'warn' && mode !== 'error' && mode !== 'off')
			throw new EngineError(
				'E1214',
				`defineSketch() got ${JSON.stringify(mode)} for lightingCheck; give 'warn', 'error' or 'off'.`,
			);
		this.mode = mode;
		this.active = mode === 'error' || (DEV && mode === 'warn');
		const { materials } = this;
		if (materials) {
			materials.lightingWatched = this.active;
			for (const material of materials.lightingStale) material.lightingStale = false;
			materials.lightingStale.length = 0;
		}
		this.seenEdits = -1;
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
		let changed = scene.lightingEdits !== this.seenEdits;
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
		this.seenEdits = scene.lightingEdits;
		return this.walk();
	}

	/** The report that `scene.lightingReport()` gives. */
	report(): LightingReport {
		const { scene } = this;
		const light = this.measure();
		const materials = new Map<Material, { bits: number; meshes: string[] }>();
		const meshes: LightingReportMesh[] = [];
		const warnings: EngineWarning[] = [];
		const lights = this.lights();
		this.visit((owner, part, material, geometry, layers, visible) => {
			const name = 'handle' in owner ? objectName(owner) : partName(owner, part);
			let entry = materials.get(material);
			if (entry === undefined) {
				entry = { bits: materialLight(material), meshes: [] };
				materials.set(material, entry);
			}
			entry.meshes.push(name);
			const { bits } = entry;
			const second = (bits & SECOND_SET) === 0 || geometry.hasSecondUv;
			const paths = pathsOf(bits, layers, light, second);
			const map = material.drawnLightMap;
			meshes.push({
				name,
				slot: 'handle' in owner ? owner.slot : null,
				material: materialName(material),
				visible,
				paths: PATHS.filter((_, k) => (paths & (1 << k)) !== 0),
				lightMap: (paths & PATH_LIGHT_MAP) !== 0 && map?.source ? map.source : null,
				lights: lights
					.filter(
						([fill, lightLayers]) =>
							(bits & (UNLIT | CUSTOM)) === 0 &&
							(!fill || (bits & DIFFUSE) !== 0) &&
							this.reaches(lightLayers, layers),
					)
					.map(([, , lightName]) => lightName),
			});
			if (visible)
				for (const cause of CAUSES)
					if (fails(cause, bits, second, paths))
						warnings.push({
							code: WARNING_CODES[cause] as WarningCode,
							message: warningText(cause, who(owner, part, material), bits, second, light),
						});
			return false;
		});
		const environment = scene.lightingEnvironment;
		const grid = scene.lightingProbeGrid;
		return {
			environment: { on: environment?.on ?? false, intensity: environment?.intensity ?? 0 },
			reflectionProbes: scene.lightingProbes,
			probeGrid: { on: grid?.on ?? false, intensity: grid?.intensity ?? 0 },
			materials: [...materials].map(([material, { bits, meshes: names }]) =>
				materialEntry(material, bits, names),
			),
			meshes,
			warnings,
		};
	}

	/**
	 * Calls `visit` with each mesh object and each part of a mesh batch that has a live mesh and a
	 * live material: the override material while the scene has one. `visible` is true when it
	 * draws: neither it nor a parent is hidden, its batch has active rows, and a camera draws one of
	 * its layers. Stops at the first `visit` that gives true. Reads the layers that `measure` found.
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
			const visible = (layers & light.drawn) !== 0 && shown(object);
			if (visit(object, 0, drawn, mesh, layers, visible)) return;
		}
		const batches = scene.lightingBatches;
		for (let index = 0; index < batches.length; index++) {
			const batch = batches[index];
			if (!ownBatch(batch, index)) continue;
			const { meshes, materials } = batch.uses;
			const layers = batch.layerMask;
			const visible = (layers & light.drawn) !== 0 && batch.activeRows > 0;
			for (let part = 0; part < meshes.length; part++) {
				const drawn = override ?? materials[part];
				const mesh = meshes[part];
				if (drawn === undefined || !drawn.live || mesh === undefined || !mesh.live) continue;
				if (visit(batch, part, drawn, mesh, layers, visible)) return;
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
	private readonly judge: Visitor = (owner, part, material, geometry, layers, visible) => {
		if (!visible) return false;
		let bits = material.lightingBits;
		if (bits < 0) {
			bits = materialLight(material);
			material.lightingBits = bits;
		}
		const second = (bits & SECOND_SET) === 0 || geometry.hasSecondUv;
		const paths = pathsOf(bits, layers, this.light, second);
		let causes = 0;
		for (const cause of CAUSES) if (fails(cause, bits, second, paths)) causes |= cause;
		if (causes === 0) return false;
		const name = who(owner, part, material);
		if (this.mode === 'error') {
			const cause = (causes & MISSING_SET) !== 0 ? MISSING_SET : NO_PATH;
			const text = warningText(cause, name, bits, second, this.light);
			this.found = new EngineError(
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
				raiseWarning(
					WARNING_CODES[cause] as WarningCode,
					warningText(cause, name, bits, second, this.light),
				);
		return false;
	};

	/** Measures what lights the scene now into `light`, and returns it. */
	private measure(): SceneLight {
		const { scene, light, cameraLayers } = this;
		const environment = scene.lightingEnvironment;
		light.environment = environment?.lights === true;
		const grid = scene.lightingProbeGrid;
		light.probeGrid = grid?.on === true && grid.intensity > 0;
		light.probes = scene.lightingProbes > 0;
		const cameras = scene.lightingCameras(cameraLayers);
		this.cameras = cameras;
		let drawn = 0;
		for (let k = 0; k < cameras; k++) drawn |= cameraLayers[k] as number;
		let full = 0;
		let fill = 0;
		const objects = scene.lightingObjects;
		for (let slot = 0; slot < objects.length; slot++) {
			const object = objects[slot];
			if (object === undefined || object.destroyedFrame !== -1) continue;
			const role = object.lightingRole;
			if (role !== LIGHTING_LIGHT && role !== LIGHTING_FILL) continue;
			if (!shown(object)) continue;
			if (role === LIGHTING_LIGHT) full |= object.layerMask;
			else fill |= object.layerMask;
		}
		let lit = 0;
		let filled = 0;
		for (let k = 0; k < cameras; k++) {
			const layers = cameraLayers[k] as number;
			if ((layers & full) !== 0) lit |= layers;
			if ((layers & (full | fill)) !== 0) filled |= layers;
		}
		light.drawn = drawn;
		light.lit = lit;
		light.filled = filled;
		return light;
	}

	/** Each shown light: whether it gives diffuse light alone, its layers and its name. */
	private lights(): [boolean, number, string][] {
		const out: [boolean, number, string][] = [];
		const objects = this.scene.lightingObjects;
		for (const object of objects) {
			if (object === undefined || object.destroyedFrame !== -1) continue;
			const role = object.lightingRole;
			if ((role === LIGHTING_LIGHT || role === LIGHTING_FILL) && shown(object))
				out.push([role === LIGHTING_FILL, object.layerMask, objectName(object)]);
		}
		return out;
	}

	/** True when a light on `lightLayers` lights a camera's view in which a mesh on `layers` draws. */
	private reaches(lightLayers: number, layers: number): boolean {
		const { cameraLayers, cameras } = this;
		for (let k = 0; k < cameras; k++) {
			const camera = cameraLayers[k] as number;
			if ((camera & layers) !== 0 && (camera & lightLayers) !== 0) return true;
		}
		return false;
	}
}

/** True when a mesh with the material light `bits` and the light `paths` has `cause`. */
function fails(cause: number, bits: number, second: boolean, paths: number): boolean {
	if (cause === MISSING_SET) return (bits & LIGHT_MAP) !== 0 && !second;
	return paths === 0 && (bits & SHADOWS_ONLY) === 0;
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
	const map = material.drawnLightMap;
	const kind =
		(bits & CUSTOM) !== 0
			? 'custom'
			: (bits & UNLIT) !== 0
				? 'unlit'
				: (bits & SHADOWS_ONLY) !== 0
					? 'shadowCatcher'
					: 'standard';
	return {
		name: materialName(material),
		kind,
		meshes,
		lightMap:
			map === undefined
				? null
				: {
						address: map.source !== '' ? map.source : null,
						uvSet: map.uvSet,
						intensity: material.lightMapIntensity[0] as number,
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
