// Test support for lighting.test.ts, which runs the scenario below as a development build and as a
// release build. The fake core keeps the scene's arrays, its command ring, and a row of values for
// each material in its memory, as the engine core does, so the lighting report reads the rows that
// the materials wrote. A test sets which builds draw a material, and which meshes a light's range
// and the reflection probes reach, which the engine core finds. Its other calls succeed and do
// nothing.

import type { EngineError } from '../errors/engine-error';
import * as C from '../generated/core';
import { SIZE_MATERIAL_BYTES, VERTEX_UV0, VERTEX_UV1 } from '../generated/gpu';
import { setLogSink } from '../host/log-sink';
import { createMemory } from '../host/services/wasm';
import type { CoreGlue } from '../shared/core';
import { Environment } from './environment';
import { withCallValues } from './fake-call-values';
import type { LightingCheck, LightingReport } from './lighting';
import { CoreMemory } from './memory';
import { type Geometry, Materials, MeshGeometry } from './resources';
import { Scene } from './scene';
import { ShaderTemplates } from './shader-templates';
import type { Texture } from './textures';

/** Records in the fake core's command ring. */
const RING = 256;
/** The first ring field's block, past every scene field's. */
const RING_BLOCK = 16;
/** The blocks before the environment's values, the probe grid's and the material rows. */
const ENVIRONMENT_BLOCK = 40;
const MATERIALS_BLOCK = 48;
/** The materials that the fake core has room for. */
const MATERIAL_ROOM = 256;
const ROW_FLOATS = SIZE_MATERIAL_BYTES / 4;
/** The most bytes that one object takes in any scene array. */
const OBJECT_BYTES = 64;
/** The values that a material's row holds as three numbers; the fake writes one for the others. */
const TRIPLES = new Set([C.MATERIAL_PARAM_COLOR, C.MATERIAL_PARAM_EMISSIVE]);

/** The address that the fake light map files have, by name. */
export const lightMapAddress = (name: string) => `https://example.com/${name}.lightmap.json`;

/**
 * A scene over a fake core, with its materials, meshes with one or two sets of texture
 * coordinates, a camera that draws layer 0, and light maps that read either set. The scene has room
 * for `capacity` objects.
 */
export function lightingScene(capacity = 31) {
	// Each scene field, then each ring field, in a block of its own.
	const blockBytes = Math.ceil(((capacity + 1) * OBJECT_BYTES) / 4096) * 4096;
	const block = (index: number) => blockBytes * (index + 1);
	const materialsAt = block(MATERIALS_BLOCK);
	const bytes = materialsAt + MATERIAL_ROOM * SIZE_MATERIAL_BYTES;
	const memory = createMemory({ initial: Math.ceil(bytes / 65536) });
	let objects = 0;
	let batches = 0;
	let lights = 0;
	let views = 0;
	const features: number[] = [];
	const shadings: number[] = [];
	const live: boolean[] = [];
	/** The core's answer to `pairLight` for a material, by id, where a test sets one. */
	const pairs = new Map<number, number>();
	/** Which meshes the ranges of lights and the reflection probes reach, by their core handles. */
	const reach = {
		light: (_light: number, _object: number) => true,
		probes: (_object: number) => true,
	};
	/** The gap from a shadow-casting light to a mesh's bounds, by light id, where a test sets one. */
	const gaps = new Map<number, number>();
	/** The world bounds radius of a mesh, by its core handle, where a test sets one. */
	const radii = new Map<number, number>();
	const formats = new Map<number, number>();
	const rowAt = (material: number) => materialsAt + (material - 1) * SIZE_MATERIAL_BYTES;
	const row = (material: number) => core.f32(rowAt(material), ROW_FLOATS);
	const calls = {
		sceneCapacity: () => capacity,
		sceneArrays: block,
		commandRing: (field: number) =>
			field === C.RING_FIELD_CAPACITY ? RING : block(RING_BLOCK + field),
		reserveObject: () => ++objects,
		createBatch: () => ++batches,
		createLight: () => ++lights,
		addSceneView: () => ++views,
		probeGenerator: () => 1,
		environmentValues: () => block(ENVIRONMENT_BLOCK),
		lightProbeValues: () => block(ENVIRONMENT_BLOCK + 1),
		createMaterial: (shading: number, bits: number, r: number, g: number, b: number, a: number) => {
			const id = features.push(bits);
			shadings.push(shading);
			live.push(true);
			const values = row(id).fill(0);
			values.set([r, g, b, a], C.MATERIAL_PARAM_COLOR);
			values[C.MATERIAL_PARAM_ROUGHNESS] = 1;
			values[C.MATERIAL_PARAM_LIGHT_MAP_INTENSITY] = 1;
			values[C.MATERIAL_PARAM_EMISSIVE_INTENSITY] = 1;
			values[C.MATERIAL_PARAM_ENV_INTENSITY] = 1;
			return id;
		},
		setMaterialValue: (material: number, param: number, x: number, y: number, z: number) => {
			row(material).set(TRIPLES.has(param) ? [x, y, z] : [x], param);
			return 0;
		},
		setMaterialFlag: (material: number, bit: number, on: number) => {
			const values = row(material);
			const flags = values[C.MATERIAL_ROW_FLAGS] as number;
			values[C.MATERIAL_ROW_FLAGS] = on ? flags | bit : flags & ~bit;
			return 0;
		},
		destroyMaterial: (material: number) => {
			live[material - 1] = false;
			return 0;
		},
		materialRow: (material: number) => (live[material - 1] ? rowAt(material) : 0),
		materialFeatures: (material: number) =>
			live[material - 1] ? (features[material - 1] ?? 0) : 0,
		meshFormat: (mesh: number) => formats.get(mesh) ?? VERTEX_UV0,
		meshVertexCount: () => 24,
		// A lit material draws with a build that reads the probe grid, and with none beside area
		// lights, as the engine core's builds do.
		pairLight: (_mesh: number, material: number) => {
			const set = pairs.get(material);
			if (set !== undefined) return set;
			const shading = shadings[material - 1];
			return shading === C.SHADING_LIT || shading === C.SHADING_LINE_LIT
				? C.PAIR_LIGHT_DRAWN | C.PAIR_LIGHT_GRID
				: C.PAIR_LIGHT_DRAWN;
		},
		lightReaches: (light: number, object: number) => (reach.light(light, object) ? 1 : 0),
		shadowGap: (light: number, _object: number) => gaps.get(light) ?? -1,
		worldRadius: (object: number) => radii.get(object) ?? 1,
		probesReach: (object: number) => (reach.probes(object) ? 1 : 0),
	};
	// Every other call succeeds and does nothing.
	const glue = new Proxy(calls as Record<string, unknown>, {
		get: (target, name: string) => (name in target ? target[name] : () => 0),
	});
	const core = new CoreMemory(withCallValues(glue, memory, 0) as unknown as CoreGlue, memory);
	const materials = new Materials(core, new ShaderTemplates());
	const scene = new Scene(core, { frame: 1 }, false, undefined, undefined, {
		geometry: {} as Geometry,
		materials,
	});
	const camera = scene.createPerspectiveCamera({ name: 'Camera' });
	scene.setActiveCamera(camera);
	let meshes = 0;
	/**
	 * A mesh with `sets` sets of texture coordinates: none, the first, or both. `format` gives its
	 * vertex format in their place.
	 */
	const mesh = (
		sets: 0 | 1 | 2,
		format = sets === 0 ? 0 : sets === 1 ? VERTEX_UV0 : VERTEX_UV0 | VERTEX_UV1,
	) => {
		const id = ++meshes;
		formats.set(id, format);
		return new MeshGeometry(id, 1, core);
	};
	let textures = 100;
	/** A baked light map that reads the set of texture coordinates `uvSet`. */
	const lightMap = (name: string, uvSet: 0 | 1 = 1) =>
		({
			handle: ++textures,
			uvSet,
			bakeScale: 1,
			source: lightMapAddress(name),
			live: true,
		}) as unknown as Texture;
	/** An environment whose diffuse light is a grey sky. */
	const environment = () => {
		const sh = new Float32Array(27);
		sh.fill(0.5, 0, 3);
		return new Environment({ handle: ++textures } as unknown as Texture, 16, 5, 'rgb9e5ufloat', sh);
	};
	/** A light probe grid of 2 by 2 by 2 probes. */
	const probeGrid = () => ({
		texture: { handle: ++textures } as unknown as Texture,
		origin: [0, 0, 0] as const,
		spacing: [1, 1, 1] as const,
		counts: [2, 2, 2] as const,
	});
	/** Lets the core take every command so far, as a frame does. */
	const takeCommands = () => {
		const index = (field: number) => core.u32(block(RING_BLOCK + field), 1);
		index(C.RING_FIELD_READ_INDEX)[0] = index(C.RING_FIELD_WRITE_INDEX)[0] as number;
	};
	return {
		core,
		scene,
		camera,
		materials,
		mesh,
		lightMap,
		environment,
		probeGrid,
		takeCommands,
		pairs,
		reach,
		gaps,
		radii,
	};
}

/** What the release-build run found: the report, and what the check did in each mode. */
export interface LightingRun {
	report: LightingReport;
	/** The code of the error that `'error'` gives, by mode, or null for none. */
	errors: Record<LightingCheck, string | null>;
	/** The warnings that each mode printed. */
	warned: Record<LightingCheck, string[]>;
}

/**
 * Builds a scene with a light-mapped wall, a brass lamp under the same map that draws black, and
 * a floor whose mesh lacks the second set of texture coordinates that its map reads, so it reads
 * the map at its first set. Gives the report and what the check does in each mode.
 */
export async function lightingRun(): Promise<LightingRun> {
	const { scene, materials, mesh, lightMap } = lightingScene();
	const map = lightMap('room');
	const plaster = materials.standard({ name: 'Plaster', color: '#e0dcd0', lightMap: map });
	const brass = materials.standard({
		name: 'Brass',
		color: '#c8a050',
		metalness: 1,
		lightMap: map,
	});
	scene.createMesh({ name: 'Wall', mesh: mesh(2), material: plaster });
	scene.createMesh({ name: 'Lamp', mesh: mesh(2), material: brass });
	scene.createMesh({ name: 'Floor', mesh: mesh(1), material: plaster });
	const warned: Record<LightingCheck, string[]> = { warn: [], error: [], off: [] };
	const errors: Record<LightingCheck, string | null> = { warn: null, error: null, off: null };
	for (const mode of ['warn', 'error', 'off'] as const) {
		const previous = setLogSink((level, args) => {
			if (level === 'warn') warned[mode].push(args.map(String).join(' '));
		});
		try {
			scene.setLightingCheck(mode);
			await scene.prepareLighting();
			errors[mode] = (scene.checkLighting() as EngineError | undefined)?.code ?? null;
		} finally {
			setLogSink(previous);
		}
	}
	return { report: await scene.lightingReport(), errors, warned };
}
