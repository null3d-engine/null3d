// A running scene of the engine as the light tracer sees it (tests/lib/light-tracer.ts). The engine
// casts the rays, the store of surveyed surfaces gives their colors, and the scene's own materials
// give their gloss.
import * as C from '../../../packages/engine/src/generated/core';
import {
	lampIrradiance,
	type ProbeLamp,
	probeLamp,
	targetMaterial,
} from '../../../packages/engine/src/scene/light-probes';
import type { QueryTarget } from '../../../packages/engine/src/scene/queries';
import type { Material } from '../../../packages/engine/src/scene/resources';
import type { Light, Scene } from '../../../packages/engine/src/scene/scene';
import type { LightScenePlan } from '../../lib/light-reference-scenes';
import { type Rgb, type SurfaceStore, skyRadiance } from '../../lib/light-survey';
import type { LightScene, TracedHits, TracedSun } from '../../lib/light-tracer';
import { ROUGHNESS_FLOOR, type Surface } from '../../lib/surface-rules';
import { dfgLut } from './dfg-table';
import { multiscattering, type V3 } from './shader-library-cases';

/** The most leaf cards that one ray passes. */
const MOST_CARDS = 64;
/** How far behind a leaf card a ray goes on, in meters. */
const PAST_CARD = 2e-3;
/** The least color that is not black, and the least glow that is not dark. */
const BLACK = 0.004;

/** What a material's row in the engine's memory says of its mirror part. */
export interface Gloss {
	specular: V3;
	grazing: number;
	roughness: number;
}

/** A material with nothing known of it: the engine's standard one, fully rough. */
const PLAIN: Gloss = {
	specular: [0.04, 0.04, 0.04],
	grazing: 1,
	roughness: 1,
};

/**
 * Reads a material's own values, as `with_specular` in lighting.wgsl joins them. A map or a shader
 * of its own can change them on the GPU, where no ray sees it.
 */
export function readGloss(material: Material | undefined): Gloss {
	if (!material?.live) return PLAIN;
	const { core } = material;
	const address = core.glue.materialRow(material.id);
	if (address === 0) return PLAIN;
	const heap = core.heap(Float32Array);
	const row = address >>> 2;
	const at = (k: number) => heap[row + k] as number;
	const three = (k: number): Rgb => [at(k), at(k + 1), at(k + 2)];
	const intensity = at(C.MATERIAL_PARAM_SPECULAR_INTENSITY);
	const reflectance = at(C.MATERIAL_PARAM_REFLECTANCE);
	const metalness = Math.min(Math.max(at(C.MATERIAL_PARAM_METALNESS), 0), 1);
	const specular = three(C.MATERIAL_PARAM_SPECULAR_COLOR).map(
		(c) => Math.min(reflectance * c, 1) * intensity,
	) as V3;
	return {
		specular,
		grazing: intensity + (1 - intensity) * metalness,
		roughness: Math.min(Math.max(at(C.MATERIAL_PARAM_ROUGHNESS), ROUGHNESS_FLOOR), 1),
	};
}

/** The share of even light that a mirror sends back, as `indirect_specular` in lighting.wgsl has it. */
export function mirrorShare(f0: V3, grazing: number, roughness: number, nDotV: number): Rgb {
	const [single, multi] = multiscattering(f0, grazing, dfgLut(nDotV, roughness));
	return [0, 1, 2].map((c) => (single[c] as number) + (multi[c] as number)) as Rgb;
}

/**
 * The mirror whose share of even light is `share`, at the gloss of a material. Metal comes from maps
 * and shaders as often as from a material's own values, so the pictures say how much of a mirror a
 * surface is. The two parts then never send back more light than the engine's own surface does.
 */
export function mirrorOf(
	share: Rgb,
	gloss: Gloss,
	nDotV: number,
): { mirror: Rgb; grazing: number } {
	const { roughness } = gloss;
	const least = mirrorShare([0, 0, 0], gloss.grazing, roughness, nDotV)[0];
	const mean = (share[0] + share[1] + share[2]) / 3;
	const grazing = least > 0 ? gloss.grazing * Math.min(1, Math.max(0, mean) / least) : 0;
	const mirror = share.map((wanted, c) => {
		// A matte surface takes no mirror at all, or half its paths would follow an empty one.
		if (wanted <= least * (gloss.grazing > 0 ? grazing / gloss.grazing : 0)) return 0;
		let [low, high] = [0, 1];
		for (let step = 0; step < 16; step++) {
			const f0 = (low + high) / 2;
			if ((mirrorShare([f0, f0, f0], grazing, roughness, nDotV)[c] as number) < wanted) low = f0;
			else high = f0;
		}
		return (low + high) / 2;
	}) as Rgb;
	return { mirror, grazing };
}

/** Numbers for the scene's objects and their parts, which the store keeps its colors under. */
export class ObjectNumbers {
	private readonly numbers = new Map<QueryTarget, number>();

	/** The number of an object's part. */
	of(object: QueryTarget, part: number): number {
		let number = this.numbers.get(object);
		if (number === undefined) {
			number = this.numbers.size;
			this.numbers.set(object, number);
		}
		return number * 256 + Math.max(0, part);
	}
}

/** What one batch of rays met, with each hit's object and part. */
export interface SceneHits extends TracedHits {
	objects: (QueryTarget | null)[];
	parts: Int32Array;
}

export const newHits = (count: number): SceneHits => ({
	distances: new Float32Array(count),
	points: new Float32Array(count * 3),
	normals: new Float32Array(count * 3),
	objects: new Array(count).fill(null),
	parts: new Int32Array(count),
});

/** Reads the scene's lamps and suns as they burn now. */
export function readLights(lights: Iterable<Light>): { lamps: ProbeLamp[]; suns: TracedSun[] } {
	const matrix = new Float64Array(16);
	const lamps: ProbeLamp[] = [];
	const suns: TracedSun[] = [];
	for (const light of lights) {
		const lamp = probeLamp(light, matrix);
		if (lamp) lamps.push(lamp);
		if (light.lightKind !== C.LIGHT_KIND_DIRECTIONAL || (light.flags & C.FLAG_VISIBLE) === 0)
			continue;
		const intensity = light.numbers[C.LIGHT_VALUE_INTENSITY] as number;
		if (!(intensity > 0)) continue;
		light.getWorldMatrix(matrix);
		// A light looks down its own -z, so its +z axis points back at the sun.
		const [x, y, z] = [matrix[8], matrix[9], matrix[10]] as [number, number, number];
		const length = Math.hypot(x, y, z) || 1;
		suns.push({
			toward: [x / length, y / length, z / length],
			color: [0, 1, 2].map((c) => (light.linear[c] as number) * intensity) as unknown as Rgb,
			halfAngle: (light.numbers[C.LIGHT_VALUE_SHADOW_ANGULAR_SIZE] as number) / 2,
		});
	}
	return { lamps, suns };
}

export interface SceneLight {
	lamps: readonly ProbeLamp[];
	suns: readonly TracedSun[];
	/** The harmonics of `fitSky`. */
	sky: Float64Array;
}

/** The engine's scene behind the tracer's four questions. */
export class EngineLightScene implements LightScene {
	readonly suns: readonly TracedSun[];
	readonly lamps: readonly ProbeLamp[];
	readonly lampBody: number;
	readonly lampIrradiance = lampIrradiance;
	/** The share of a leaf card that stops light, by the number of its object. */
	readonly covers = new Map<number, number>();
	/** The cover of leaf cards that no picture showed. */
	cover = 1;
	/** The hits whose surface no picture showed at all, which count as black. */
	unknown = 0;
	private hits: SceneHits = newHits(0);
	private faces = new Uint8Array(0);
	private readonly glosses = new Map<number, Gloss>();
	private readonly mask: number;

	constructor(
		private readonly scene: Scene,
		private readonly plan: LightScenePlan,
		private readonly numbers: ObjectNumbers,
		private readonly store: SurfaceStore,
		private readonly light: SceneLight,
		private readonly random: () => number,
	) {
		this.suns = light.suns;
		this.lamps = light.lamps;
		this.lampBody = plan.lampBody;
		this.mask = (plan.solid | plan.leaves) >>> 0;
	}

	/** Casts rays, and passes each through the holes of the leaf cards that it meets. */
	private walk(rays: Float32Array, count: number, hits: SceneHits): void {
		if (this.faces.length < count) this.faces = new Uint8Array(count);
		const options = { layers: this.mask, maxDistance: this.plan.reach };
		this.scene.raycastBatchFaces(rays.subarray(0, count * 6), options, hits, this.faces);
		if (this.plan.leaves === 0) return;
		let on = Array.from({ length: count }, (_, k) => k).filter((k) => this.passes(hits, k));
		for (let card = 0; on.length > 0 && card < MOST_CARDS; card++) {
			const further = new Float32Array(on.length * 6);
			for (const [k, ray] of on.entries())
				for (let c = 0; c < 3; c++) {
					const way = rays[ray * 6 + 3 + c] as number;
					further[k * 6 + c] = (hits.points[ray * 3 + c] as number) + way * PAST_CARD;
					further[k * 6 + 3 + c] = way;
				}
			const met = newHits(on.length);
			this.scene.raycastBatchFaces(further, options, met, new Uint8Array(on.length));
			const next: number[] = [];
			for (const [k, ray] of on.entries()) {
				const distance = met.distances[k] as number;
				hits.distances[ray] =
					distance < 0 ? -1 : (hits.distances[ray] as number) + PAST_CARD + distance;
				hits.objects[ray] = met.objects[k] ?? null;
				hits.parts[ray] = met.parts[k] as number;
				for (let c = 0; c < 3; c++) {
					hits.points[ray * 3 + c] = met.points[k * 3 + c] as number;
					hits.normals[ray * 3 + c] = met.normals[k * 3 + c] as number;
				}
				if (this.passes(hits, ray)) next.push(ray);
			}
			on = next;
		}
	}

	/** True for a ray that met a leaf card and goes through one of its holes. */
	private passes(hits: SceneHits, ray: number): boolean {
		const object = hits.objects[ray];
		if (!object || (hits.distances[ray] as number) < 0) return false;
		const layers = (object as { layerMask?: number }).layerMask ?? 1;
		if ((layers & this.plan.solid) !== 0) return false;
		const cover = this.covers.get(this.numbers.of(object, hits.parts[ray] as number)) ?? this.cover;
		return this.random() >= cover;
	}

	cast(rays: Float32Array, count: number, hits: TracedHits): void {
		if (this.hits.distances.length < count) this.hits = newHits(count);
		const met: SceneHits = { ...this.hits, ...hits };
		this.walk(rays, count, met);
		this.hits = met;
	}

	surface(index: number, out: Surface): void {
		const { points, normals, objects, parts } = this.hits;
		const object = objects[index];
		out.diffuse = [0, 0, 0];
		out.specular = [0, 0, 0];
		out.blended = [0, 0, 0];
		out.emission = [0, 0, 0];
		out.grazing = 0;
		out.roughness = 1;
		if (!object) {
			this.unknown++;
			return;
		}
		const number = this.numbers.of(object, parts[index] as number);
		const seen = this.store.look(number, points, normals, index * 3);
		if (!seen) {
			this.unknown++;
			return;
		}
		const gloss = this.glossOf(number, object, parts[index] as number);
		out.diffuse = [...seen.color];
		out.specular = gloss.specular;
		out.blended = [...seen.mirror];
		out.grazing = seen.grazing;
		out.roughness = gloss.roughness;
		if (!this.plan.flames || Math.max(...seen.color) > BLACK) out.emission = [...seen.glow];
	}

	/** The gloss of an object's part, read once. */
	glossOf(number: number, object: QueryTarget, part: number): Gloss {
		let gloss = this.glosses.get(number);
		if (!gloss) {
			gloss = readGloss(targetMaterial(object, part));
			this.glosses.set(number, gloss);
		}
		return gloss;
	}

	blocked(rays: Float32Array, count: number, reaches: Float32Array, out: Uint8Array): void {
		const hits = newHits(count);
		this.walk(rays, count, hits);
		for (let k = 0; k < count; k++) {
			const distance = hits.distances[k] as number;
			out[k] = distance >= 0 && distance < (reaches[k] as number) ? 1 : 0;
		}
	}

	sky(x: number, y: number, z: number, out: Float64Array): void {
		skyRadiance(this.light.sky, x, y, z, out);
	}
}
