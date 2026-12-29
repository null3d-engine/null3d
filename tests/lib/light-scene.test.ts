// A running scene as the light tracer sees it (tests/pages/lib/light-scene.ts), with a stand-in for
// the engine's raycasts: rays go through the holes of leaf cards, a lamp's own flame gives no second
// light, an unseen surface counts as black, and a material's gloss comes from its row in memory. It
// also holds the scenes' layers and the figures' text.
import { describe, expect, it } from 'bun:test';
import * as C from '../../packages/engine/src/generated/core.ts';
import { LIGHT_SCENES, lightPage, SCENE_LAYERS } from './light-reference-scenes.ts';
import { luminance, reportLines, toPixels } from './light-report.ts';
import { type Rgb, SurfaceStore } from './light-survey.ts';
import { partAt } from './light-tracer.ts';

// The module's types need the browser's, which this folder's check leaves out.
const LIGHT_SCENE: string = '../pages/lib/light-scene.ts';
const { EngineLightScene, mirrorOf, mirrorShare, newHits, ObjectNumbers, readGloss, readLights } =
	await import(LIGHT_SCENE);
const LAYERS: string = '../../examples/lib/layers.ts';

const SOLID = { layerMask: 1 };
const LEAF = { layerMask: 2 };
const PLAN = { solid: 1, leaves: 2, reach: 50, lampBody: 0, flames: true };

/** A scene of planes across +x: each has a distance and an object, and a ray meets the next one. */
function planes(stops: readonly (readonly [number, object])[]) {
	return {
		raycastBatchFaces(
			rays: ArrayLike<number>,
			options: { maxDistance: number; layers: number },
			hits: ReturnType<typeof newHits>,
		) {
			for (let i = 0; i < rays.length / 6; i++) {
				const from = rays[i * 6]!;
				const met = stops.find(
					([x, object]) =>
						x > from &&
						x - from < options.maxDistance &&
						((object as typeof SOLID).layerMask & options.layers) !== 0,
				);
				hits.distances[i] = met ? met[0] - from : -1;
				hits.objects[i] = met?.[1] ?? null;
				hits.parts[i] = -1;
				hits.points.set([met?.[0] ?? 0, 0, 0], i * 3);
				hits.normals.set([-1, 0, 0], i * 3);
			}
			return 0;
		},
	};
}
const NO_LIGHT = { lamps: [], suns: [], sky: new Float64Array(27) };
let state = 11;
const random = () => {
	state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
	return state / 0x80000000;
};
const scene = (stops: readonly (readonly [number, object])[], store = new SurfaceStore()) => {
	const numbers = new ObjectNumbers();
	return {
		numbers,
		store,
		traced: new EngineLightScene(planes(stops), PLAN, numbers, store, NO_LIGHT, random),
	};
};
const rays = (count: number) =>
	Float32Array.from({ length: count * 6 }, (_, k) => (k % 6 === 3 ? 1 : 0));
const surface = () => ({
	diffuse: [9, 9, 9] as Rgb,
	specular: [9, 9, 9] as Rgb,
	blended: [9, 9, 9] as Rgb,
	grazing: 9,
	roughness: 9,
	emission: [9, 9, 9] as Rgb,
});

describe('a running scene for the tracer', () => {
	it('lets rays through the holes of leaf cards, one card after another', () => {
		const { traced } = scene([
			[1, LEAF],
			[2, LEAF],
			[5, SOLID],
		]);
		traced.cover = 0.4;
		const count = 20_000;
		const hits = newHits(count);
		traced.cast(rays(count), count, hits);
		const at = (x: number) =>
			hits.distances.reduce((n: number, d: number) => n + (Math.abs(d - x) < 0.01 ? 1 : 0), 0) /
			count;
		expect(at(1)).toBeCloseTo(0.4, 1);
		expect(at(2)).toBeCloseTo(0.24, 1);
		expect(at(5)).toBeCloseTo(0.36, 1);
		// Each kind of plant has its own holes.
		const thin = { layerMask: 2 };
		const two = scene([
			[1, LEAF],
			[2, thin],
			[5, SOLID],
		]);
		two.traced.covers.set(two.numbers.of(LEAF, -1), 0.8).set(two.numbers.of(thin, -1), 0.1);
		two.traced.cast(rays(count), count, hits);
		expect(at(1)).toBeCloseTo(0.8, 1);
		expect(at(5) / (at(2) + at(5))).toBeCloseTo(0.9, 1);
		// Light to a lamp behind both cards arrives by the same share, and none passes a wall.
		const shade = new Uint8Array(count);
		traced.blocked(rays(count), count, new Float32Array(count).fill(4), shade);
		expect(shade.reduce((n, v) => n + v, 0) / count).toBeCloseTo(0.64, 1);
		traced.blocked(rays(count), count, new Float32Array(count).fill(6), shade);
		expect(shade.every((v) => v === 1)).toBe(true);
	});

	it('takes a surface from the store, a flame for its lamp, and an unseen surface for black', () => {
		const flame = { layerMask: 1 };
		const { traced, store, numbers } = scene([[3, SOLID]]);
		const [point, normal] = [
			[3, 0, 0],
			[-1, 0, 0],
		];
		const hits = newHits(1);
		const out = surface();
		traced.cast(rays(1), 1, hits);
		traced.surface(0, out);
		expect(out.diffuse).toEqual([0, 0, 0]);
		expect(out.emission).toEqual([0, 0, 0]);
		expect(traced.unknown).toBe(1);
		store.add(numbers.of(SOLID, -1), point, normal, 0, {
			color: [0.3, 0.2, 0.1],
			glow: [2, 1, 0],
			mirror: [0.5, 0.4, 0.3],
			grazing: 0.7,
		});
		traced.surface(0, out);
		expect(out.diffuse).toEqual([0.3, 0.2, 0.1]);
		expect(out.emission).toEqual([2, 1, 0]);
		expect(out.blended).toEqual([0.5, 0.4, 0.3]);
		expect(out.grazing).toBeCloseTo(0.7, 6);
		const lit = scene([[3, flame]]);
		lit.store.add(lit.numbers.of(flame, -1), point, normal, 0, {
			color: [0, 0, 0],
			glow: [9, 5, 2],
			mirror: [0, 0, 0],
			grazing: 0,
		});
		lit.traced.cast(rays(1), 1, hits);
		lit.traced.surface(0, out);
		expect(out.emission).toEqual([0, 0, 0]);
	});

	it("reads a material's gloss from its row, as the shader joins it", () => {
		const row = new Float32Array(128);
		row.set([1, 0.5, 1], C.MATERIAL_PARAM_SPECULAR_COLOR);
		row[C.MATERIAL_PARAM_REFLECTANCE] = 0.1;
		row[C.MATERIAL_PARAM_SPECULAR_INTENSITY] = 0.5;
		row[C.MATERIAL_PARAM_METALNESS] = 0.2;
		row[C.MATERIAL_PARAM_ROUGHNESS] = 0;
		const material = {
			live: true,
			id: 1,
			core: {
				glue: { materialRow: () => 64 },
				heap: () => Float32Array.from([...Array(16).fill(0), ...row]),
			},
		};
		const gloss = readGloss(material);
		expect(gloss.specular[0]).toBeCloseTo(0.05, 6);
		expect(gloss.specular[1]).toBeCloseTo(0.025, 6);
		expect(gloss.grazing).toBeCloseTo(0.6, 6);
		expect(gloss.roughness).toBeCloseTo(0.045, 6);
	});

	it('finds the mirror of a surface from what a white surround adds to its picture', () => {
		const scan = { ...readGloss(undefined), roughness: 0.6 };
		for (const [f0, grazing] of [
			[[0.04, 0.04, 0.04], 1],
			[[0.9, 0.6, 0.3], 1],
		] as const) {
			const found = mirrorOf(mirrorShare(f0, grazing, 0.6, 0.7), scan, 0.7);
			for (let c = 0; c < 3; c++) expect(found.mirror[c]).toBeCloseTo(f0[c]!, 3);
			expect(found.grazing).toBeCloseTo(grazing, 6);
		}
		// A scanned stone names itself a metal and lets its map say otherwise. Its picture shows no
		// mirror, so it has none, whatever its material's row says.
		const stone = mirrorOf([0, 0, 0], { ...scan, specular: [1, 1, 1] }, 0.7);
		expect(Math.max(...stone.mirror)).toBeLessThan(1e-3);
		expect(stone.grazing).toBe(0);
		// A white mirror sends all light back, however rough, since its facets pass light on.
		expect(mirrorShare([1, 1, 1], 1, 0.9, 0.6)[0]).toBeCloseTo(1, 2);
		// A dielectric's mirror sends back a few percent of even light.
		const plain = mirrorShare([0.04, 0.04, 0.04], 1, 0.6, 0.8)[0];
		expect(plain).toBeGreaterThan(0.03);
		expect(plain).toBeLessThan(0.07);
	});

	it("reads the suns' way, light and disc", () => {
		const numbers = new Float64Array(32);
		numbers[C.LIGHT_VALUE_INTENSITY] = 3;
		numbers[C.LIGHT_VALUE_SHADOW_ANGULAR_SIZE] = 0.01;
		const sun = {
			lightKind: C.LIGHT_KIND_DIRECTIONAL,
			flags: C.FLAG_VISIBLE,
			destroyedFrame: -1,
			numbers,
			linear: [1, 0.5, 0.25],
			getWorldMatrix: (out: Float64Array) => out.set([0, 0.6, 0.8], 8),
		};
		const { suns, lamps } = readLights([sun, { ...sun, flags: 0 }]);
		expect(lamps).toEqual([]);
		// A light shines down its -z axis, so the way back to it is +z.
		expect(suns).toEqual([{ toward: [0, 0.6, 0.8], color: [3, 1.5, 0.75], halfAngle: 0.005 }]);
	});
});

describe('the light reference of the showcases', () => {
	it('names the layers of plants and interiors as the scenes do', async () => {
		const layers = await import(LAYERS);
		for (const [name, mask] of Object.entries(SCENE_LAYERS)) expect(layers[name]).toBe(mask);
	});

	it('gives each spot a name, cards and an address that the page can read', () => {
		for (const [name, plan] of Object.entries(LIGHT_SCENES)) {
			expect(Object.keys(plan.spots).length, name).toBeGreaterThan(1);
			for (const spot of Object.values(plan.spots)) {
				expect(Object.keys(spot.cards).length).toBeGreaterThan(1);
				const page = new URL(
					lightPage(plan, spot, { paths: 64, sketch: { mood: 'Night' } }),
					'http://localhost/tests/pages/',
				);
				const sketch = new URL(page.searchParams.get('demo') as string, page);
				expect(sketch.pathname).toBe(plan.sketch);
				expect(sketch.searchParams.get('mood')).toBe('Night');
				expect(sketch.searchParams.get('route')?.split(';').length).toBe(2);
				expect(JSON.parse(page.searchParams.get('request') as string).spot).toEqual(spot);
			}
		}
	});

	it('splits the traced light into rows that add up', () => {
		const parts = new Array(48).fill(0);
		for (let c = 0; c < 3; c++) {
			parts[partAt(0, 0) + c] = 0.2;
			parts[partAt(1, 1) + c] = 0.3;
		}
		const lines = reportLines({
			cards: [
				{
					name: 'wall',
					point: [0, 0, 0],
					normal: [0, 1, 0],
					engine: [0.4, 0.4, 0.4],
					reference: [0.5, 0.5, 0.5],
					error: 0.001,
					parts,
					cut: 0,
				},
			],
			sky: [],
			suns: [],
			lamps: 2,
			found: [90, 5, 3],
			unknown: 2,
			leafCover: 0.4,
			paths: 64,
		});
		const row = (lines[1] as string).trim().split(/\s+/).slice(1).map(Number);
		expect(row).toEqual([0.4, 0.5, 0.001, 0.8, 0.2, 0.3, 0, 0, 0.2, 0.3, 0, 0]);
		expect(lines.join('\n')).toContain('90.0% in their own color');
		expect(lines.join('\n')).toContain('leaf cards stop 40%');
	});

	it('draws both pictures at one exposure', () => {
		const by = Float32Array.from({ length: 300 }, () => 2);
		expect(luminance(by)).toBeCloseTo(2, 6);
		const pixels = toPixels(Float32Array.from([2, 1, 0]), by);
		expect([...pixels]).toEqual([255, 188, 0, 255]);
	});
});
