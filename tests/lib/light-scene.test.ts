// A running scene as the light tracer sees it (tests/pages/lib/light-scene.ts), with a stand-in for
// the engine's raycasts: rays go through the holes of leaf cards, an unseen surface counts as black,
// and a material's gloss comes from its row in memory. The survey of the engine's pictures
// (tests/pages/lib/light-surfaces.ts) runs on pictures made here: a leaf takes its own color and not
// that of what stands behind its holes, a lamp's own flame gives no second light, and no ray meets
// what the engine hides. It also holds the scenes' layers and the figures' text.
import { describe, expect, it } from 'bun:test';
import * as C from '../../packages/engine/src/generated/core.ts';
import { LIGHT_SCENES, lightPage, SCENE_LAYERS } from './light-reference-scenes.ts';
import { luminance, reportLines, toPixels } from './light-report.ts';
import {
	type LinearPicture,
	pixelArea,
	pixelDirection,
	poseOf,
	type Rgb,
	SurfaceStore,
} from './light-survey.ts';
import { partAt } from './light-tracer.ts';
import type { Surface } from './surface-rules.ts';

// The module's types need the browser's, which this folder's check leaves out.
const LIGHT_SCENE: string = '../pages/lib/light-scene.ts';
const { EngineLightScene, mirrorOf, mirrorShare, newHits, ObjectNumbers, readGloss, readLights } =
	await import(LIGHT_SCENE);
const LIGHT_SURFACES: string = '../pages/lib/light-surfaces.ts';
const { hideUndrawn, kindsOf, meetsAny, seenOf, surveyLeaves, surveySolids } = await import(
	LIGHT_SURFACES
);
const STILL_CLOCK: string = '../pages/lib/still-clock.ts';
const LAYERS: string = '../../examples/lib/layers.ts';

const SOLID = { layerMask: 1 };
const LEAF = { layerMask: 2 };
const PLAN = { solid: 1, leaves: 2, reach: 50, lampBody: 0, flames: true };

/** A plane across +x: its distance and object, and the way that it faces, back along the ray by default. */
type Stop = readonly [number, object, Rgb?];
/** A scene of planes across +x, where a ray meets the next one. */
function planes(stops: readonly Stop[]) {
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
				hits.parts[i] = (met?.[1] as { uses?: object } | undefined)?.uses ? 0 : -1;
				hits.points.set([met?.[0] ?? 0, 0, 0], i * 3);
				hits.normals.set(met?.[2] ?? [-1, 0, 0], i * 3);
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
const scene = (stops: readonly Stop[], store = new SurfaceStore()) => {
	const numbers = new ObjectNumbers();
	return {
		numbers,
		store,
		traced: new EngineLightScene(planes(stops), PLAN, numbers, store, NO_LIGHT, random),
	};
};
const rays = (count: number) =>
	Float32Array.from({ length: count * 6 }, (_, k) => (k % 6 === 3 ? 1 : 0));
const surface = (): Surface => ({
	diffuse: [9, 9, 9],
	specular: [9, 9, 9],
	blended: [9, 9, 9],
	grazing: 9,
	roughness: 9,
	emission: [9, 9, 9],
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

	it('passes a ray through many cards, and gives it the surface that it meets at last', () => {
		const { traced } = scene([
			...[1, 2, 3, 4, 5, 6].map((x): Stop => [x, LEAF, [0, 0, -1]]),
			[9, SOLID, [0, -1, 0]],
		]);
		traced.cover = 0.1;
		const count = 20_000;
		const hits = newHits(count);
		traced.cast(rays(count), count, hits);
		let through = 0;
		for (let i = 0; i < count; i++) {
			const wall = Math.abs(hits.distances[i] - 9) < 0.02;
			if (wall) through++;
			expect([...hits.normals.subarray(i * 3, i * 3 + 3)]).toEqual(wall ? [0, -1, 0] : [0, 0, -1]);
		}
		expect(through / count).toBeCloseTo(0.9 ** 6, 1);
	});

	it("gives a surface its material's gloss, whose shine the tracer takes from the diffuse light", () => {
		const row = new Float32Array(128);
		row.set([1, 1, 1], C.MATERIAL_PARAM_SPECULAR_COLOR);
		row[C.MATERIAL_PARAM_REFLECTANCE] = 0.06;
		row[C.MATERIAL_PARAM_SPECULAR_INTENSITY] = 1;
		row[C.MATERIAL_PARAM_ROUGHNESS] = 0.35;
		const material = {
			live: true,
			id: 1,
			core: { glue: { materialRow: () => 4 }, heap: () => Float32Array.from([0, ...row]) },
		};
		const wall = { layerMask: 1, uses: { materials: [material] } };
		const { traced, store, numbers } = scene([[3, wall]]);
		const looks = {
			color: [0.5, 0.5, 0.5] as Rgb,
			glow: [0, 0, 0] as Rgb,
			mirror: [0.06, 0.06, 0.06] as Rgb,
			grazing: 1,
		};
		store.add(numbers.of(wall, 0), [3, 0, 0], [-1, 0, 0], 0, looks, 1);
		const out = surface();
		traced.cast(rays(1), 1, newHits(1));
		traced.surface(0, out);
		expect(out.roughness).toBeCloseTo(0.35, 6);
		for (const c of [0, 1, 2]) expect(out.specular[c]!).toBeCloseTo(0.06, 6);
	});

	it('takes a surface from the store, and an unseen surface for black', () => {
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
		expect(out.guessed).toBe(true);
		expect(traced.unknown).toBe(1);
		const looks = {
			color: [0.3, 0.2, 0.1] as Rgb,
			glow: [2, 1, 0] as Rgb,
			mirror: [0.5, 0.4, 0.3] as Rgb,
			grazing: 0.7,
		};
		// First only another part of the object is known, and then the place itself.
		store.add(numbers.of(SOLID, -1), [9, 9, 9], normal, 0, looks, 1);
		traced.surface(0, out);
		expect(out.diffuse).toEqual([0.3, 0.2, 0.1]);
		expect(out.emission).toEqual([0, 0, 0]);
		expect(out.guessed).toBe(true);
		store.add(numbers.of(SOLID, -1), point, normal, 0, looks, 1);
		traced.surface(0, out);
		expect(out.diffuse).toEqual([0.3, 0.2, 0.1]);
		expect(out.emission).toEqual([2, 1, 0]);
		expect(out.blended).toEqual([0.5, 0.4, 0.3]);
		expect(out.grazing).toBeCloseTo(0.7, 6);
		expect(out.guessed).toBe(false);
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
		expect(stone.mirror).toEqual([0, 0, 0]);
		expect(stone.grazing).toBe(0);
		// A white mirror sends all light back, however rough, since its facets pass light on.
		expect(mirrorShare([1, 1, 1], 1, 0.9, 0.6)[0]).toBeCloseTo(1, 2);
		// A dielectric's mirror sends back a few percent of even light.
		const plain = mirrorShare([0.04, 0.04, 0.04], 1, 0.6, 0.8)[0];
		expect(plain).toBeGreaterThan(0.03);
		expect(plain).toBeLessThan(0.07);
	});

	it('reads the light of every lamp that burns', () => {
		const numbers = new Float64Array(32);
		numbers[C.LIGHT_VALUE_INTENSITY] = 3;
		numbers[C.LIGHT_VALUE_RANGE] = 8;
		const lamp = {
			lightKind: C.LIGHT_KIND_POINT,
			flags: C.FLAG_VISIBLE,
			destroyedFrame: -1,
			numbers,
			linear: [1, 0.5, 0.25],
			getWorldMatrix: (out: Float64Array) =>
				out.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 5, 6, 1]),
		};
		const { suns, lamps } = readLights([lamp, { ...lamp, linear: [0, 1, 0] }]);
		expect(suns).toEqual([]);
		expect(lamps.map(({ color }: { color: Rgb }) => color)).toEqual([
			[3, 1.5, 0.75],
			[0, 3, 0],
		]);
		expect(lamps[0]).toMatchObject({ position: [4, 5, 6], range: 8 });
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

/** The looks of a matte surface with no mirror under even light, and its glow. */
const flat = (rgb: Rgb, glow: Rgb = [0, 0, 0]) => ({ rgb, glow });
type Flat = ReturnType<typeof flat>;
const GRAY = flat([0.6, 0.6, 0.6]);
const NIGHT = flat([0, 0, 0]);

describe('the survey of the pictures', () => {
	const MATTE = { specular: [0, 0, 0], grazing: 0, roughness: 1 };

	it('takes the glow of a black flame for its lamp, and keeps that of a gray panel', () => {
		const glow: Rgb = [9, 5, 2];
		const look = (gray: number, flames: boolean) => {
			const lit = glow.map((v) => v + gray) as Rgb;
			return seenOf(lit, lit, glow, MATTE, 0.8, flames);
		};
		expect(look(0, true)).toMatchObject({ color: [0, 0, 0], glow: [0, 0, 0] });
		expect(look(0, false)).toMatchObject({ color: [0, 0, 0], glow });
		// A blue pane has black channels, and is no flame.
		const pane = seenOf([9, 5, 2.02], [9, 5, 2.02], glow, MATTE, 0.8, true);
		expect(pane.glow).toEqual(glow);
		// The darkest things of a scene, such as the glass of a lit window, still send light back.
		for (const gray of [0.01, 0.02, 0.25]) {
			const seen = look(gray, true);
			expect(seen.glow).toEqual(glow);
			expect(seen.color[0]).toBeCloseTo(gray, 6);
		}
	});

	it("gives the diffuse color back what the shine took from a surface's light", () => {
		const gloss = { specular: [0.04, 0.04, 0.04], grazing: 1, roughness: 0.4 };
		const taken = mirrorShare([0.04, 0.04, 0.04], 1, 0.4, 0.7) as Rgb;
		const lit = [0.5, 0.3, 0.1].map((v, c) => v * (1 - taken[c]!)) as Rgb;
		const around = lit.map((v, c) => v + taken[c]!) as Rgb;
		const seen = seenOf(lit, around, [0, 0, 0], gloss, 0.7, false);
		expect(taken[0]).toBeGreaterThan(0.03);
		for (const [c, own] of [0.5, 0.3, 0.1].entries()) expect(seen.color[c]).toBeCloseTo(own, 4);
	});

	// An eye that looks along +x at a wall behind a card whose leaves fill the picture's left part.
	const [width, height] = [40, 30];
	const LEFT = 26;
	const pose = poseOf([0, 0, 0], [1, 0, 0], 60);
	const picture = (of: (x: number) => Rgb): LinearPicture => ({
		width,
		height,
		rgb: Float32Array.from({ length: width * height * 3 }, (_, k) => {
			return of(Math.floor(k / 3) % width)[k % 3]!;
		}),
	});
	const add = (a: Rgb, b: Rgb): Rgb => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
	/** A survey of planes whose materials have no shine. */
	const surveyOf = (stops: readonly Stop[]) => ({
		scene: planes(stops),
		plan: PLAN,
		traced: { glossOf: () => MATTE },
		numbers: new ObjectNumbers(),
		store: new SurfaceStore(),
	});
	/** The survey of a leaf and of the wall behind its holes. */
	const surveyed = (leaf: Flat, wall: Flat) => {
		const stops: Stop[] = [
			[1, LEAF],
			[2, SOLID],
		];
		const survey = surveyOf(stops);
		const { store, numbers } = survey;
		const mix = (behind: Rgb, own: Rgb) => picture((x) => (x < LEFT ? own : behind));
		const pictures = (behind: Flat) => {
			const lit = mix(add(behind.rgb, behind.glow), add(leaf.rgb, leaf.glow));
			return { lit, around: lit, glow: mix(behind.glow, leaf.glow) };
		};
		const leaves = { ...pictures(NIGHT), white: mix([1, 1, 1], leaf.glow) };
		const counts = new Map();
		surveySolids(survey, pose, [], pictures(wall), leaves);
		surveyLeaves(survey, pose, [], leaves, counts);
		const at = (object: object, x: number) =>
			store.look(numbers.of(object, -1), [x, 0, 0], [-1, 0, 0], 0)!;
		return { leaf: at(LEAF, 1), wall: at(SOLID, 2), counts, numbers };
	};

	it('gives a leaf its own color, whatever stands behind its holes', () => {
		const leaf = flat([0.05, 0.12, 0.02]);
		for (const wall of [NIGHT, GRAY, flat([0.1, 0.1, 0.1], [3, 2, 1])]) {
			const seen = surveyed(leaf, wall);
			for (let c = 0; c < 3; c++) {
				expect(seen.leaf.color[c]).toBeCloseTo(leaf.rgb[c]!, 5);
				expect(seen.wall.color[c]).toBeCloseTo(wall.rgb[c]!, 5);
				// A window behind a leaf glows in its own place alone.
				expect(seen.leaf.glow[c]).toBe(0);
				expect(seen.wall.glow[c]).toBeCloseTo(wall.glow[c]!, 5);
			}
		}
	});

	it('counts the holes of a leaf card once, as its cover and never in its color', () => {
		const { leaf, counts, numbers } = surveyed(flat([0.2, 0.3, 0.1]), GRAY);
		const { crossed, covered, color, area } = counts.get(numbers.of(LEAF, -1));
		expect(crossed.every((n: number) => n === 1)).toBe(true);
		const share = covered.reduce((sum: number, v: number) => sum + v, 0) / covered.length;
		expect(share).toBeCloseTo(LEFT / width, 6);
		expect(leaf.color[1]).toBeCloseTo(0.3, 5);
		expect(color[1] / area).toBeCloseTo(0.3, 5);
		// A leaf that glows covers no less for it.
		const lit = surveyed(flat([0.2, 0.3, 0.1], [0.5, 0.5, 0.5]), GRAY);
		const glowing = lit.counts.get(lit.numbers.of(LEAF, -1)).covered;
		expect(glowing.reduce((sum: number, v: number) => sum + v, 0) / glowing.length).toBeCloseTo(
			LEFT / width,
			6,
		);
		expect(lit.leaf.color[1]).toBeCloseTo(0.3, 5);
		expect(lit.leaf.glow[1]).toBeCloseTo(0.5, 5);
	});

	it('reads a pixel that a leaf covers in part by the part that it covers', () => {
		const stops: Stop[] = [[1, LEAF]];
		const survey = surveyOf(stops);
		const { store, numbers } = survey;
		// Leaves cover 0.8 of the pixels on the left, and 0.3 of the others, which say too little.
		const share = (x: number) => (x < 20 ? 0.8 : 0.3);
		const leaves = {
			lit: picture((x) => [0.5 * share(x), 0.5 * share(x), x < 20 ? 0.4 : 0.3]),
			around: picture((x) => [0.5 * share(x), 0.5 * share(x), x < 20 ? 0.4 : 0.3]),
			glow: picture(() => [0, 0, 0]),
			white: picture((x) => [1 - share(x), 1 - share(x), 1 - share(x)]),
		};
		surveyLeaves(survey, pose, [], leaves, new Map());
		const { color } = store.look(numbers.of(LEAF, -1), [1, 0, 0], [-1, 0, 0], 0)!;
		expect(color[0]).toBeCloseTo(0.5, 5);
		expect(color[2]).toBeCloseTo(0.5, 5);
	});

	it('leaves out a pixel whose leaves may be of either of two kinds', () => {
		const other = { layerMask: 2, name: 'birch' };
		const stops: Stop[] = [
			[1, LEAF],
			[2, other],
		];
		const survey = surveyOf(stops);
		const { store, numbers } = survey;
		const all = picture(() => [0.3, 0.3, 0.3]);
		const none = picture(() => [0, 0, 0]);
		const counts = new Map();
		surveyLeaves(survey, pose, [], { lit: all, around: all, glow: none, white: none }, counts);
		expect(store.look(numbers.of(LEAF, -1), [1, 0, 0], [-1, 0, 0], 0)).toBeUndefined();
		// The report says so: the first kind lost every pixel, and neither kind has a color or a cover.
		const lost = { read: 0, colored: false };
		expect(kindsOf(counts)).toEqual([
			{ name: 'a thing with no name', mixed: width * height, ...lost },
			{ name: 'birch', mixed: 0, ...lost },
		]);
	});

	it('counts one kind on every card of a ray, and finds another kind behind many of them', () => {
		const dressed = { layerMask: 2, uses: {} };
		const all = picture(() => [0.3, 0.3, 0.3]);
		const none = picture(() => [0, 0, 0]);
		const pictures = { lit: all, around: all, glow: none, white: none };
		const same = surveyOf([
			[1, dressed],
			[2, dressed],
			[3, dressed],
		]);
		const counts = new Map();
		surveyLeaves(same, pose, [], pictures, counts);
		expect([...counts.keys()]).toEqual([same.numbers.of(dressed, 0)]);
		expect(counts.get(same.numbers.of(dressed, 0)).crossed[0]).toBe(3);
		const late = surveyOf([
			[1, LEAF],
			[2, LEAF],
			[3, dressed],
			[4, LEAF],
		]);
		const others = new Map();
		surveyLeaves(late, pose, [], pictures, others);
		expect(kindsOf(others)[0]).toMatchObject({ read: 0, mixed: width * height });
	});

	it('weighs a leaf by the area that it covers', () => {
		const survey = surveyOf([[1, LEAF]]);
		const share = (x: number) => (x < 20 ? 1 : 0.5);
		const own = (x: number, dark: Rgb, pale: Rgb) =>
			(x < 20 ? dark : pale).map((v) => v * share(x)) as Rgb;
		const glow = picture(() => [0, 0, 0]);
		const lit = picture((x) => own(x, [0.2, 0, 0], [0.6, 0, 0]));
		const holes = (x: number) => 1 - share(x);
		const white = picture((x) => [holes(x), holes(x), holes(x)]);
		surveyLeaves(survey, pose, [], { lit, around: lit, glow, white }, new Map());
		const seen = survey.store.look(survey.numbers.of(LEAF, -1), [1, 0, 0], [-1, 0, 0], 0)!;
		// The right half covers half as much, so its 0.6 counts half as much as the left 0.2.
		const sides = [0, 1].map((side) => {
			let area = 0;
			for (let i = 0; i < width * height; i++)
				if (Number(i % width >= 20) === side) {
					const way = pixelDirection(pose, i % width, Math.floor(i / width), width, height);
					area += pixelArea(pose, way, 1, way[0]);
				}
			return area;
		}) as [number, number];
		expect(seen.color[0]).toBeCloseTo(
			(0.2 * sides[0] + 0.6 * sides[1] * 0.5) / (sides[0] + sides[1] * 0.5),
			5,
		);
	});

	it('finds the same leaf at any cover', () => {
		const at = (share: number) => {
			const survey = surveyOf([[1, LEAF]]);
			const even = (v: number) => picture(() => [v * share, 0, 0]);
			const hole = 1 - share;
			const white = picture(() => [hole + 0.5 * share, hole, hole]);
			const pictures = { lit: even(0.7), around: even(0.8), glow: even(0.5), white };
			surveyLeaves(survey, pose, [], pictures, new Map());
			return survey.store.look(survey.numbers.of(LEAF, -1), [1, 0, 0], [-1, 0, 0], 0)!;
		};
		const [whole, half] = [at(1), at(0.55)];
		expect(whole.glow[0]).toBeCloseTo(0.5, 5);
		expect(whole.mirror[0]).toBeGreaterThan(0.05);
		for (const what of ['color', 'glow', 'mirror'] as const)
			expect(half[what][0]).toBeCloseTo(whole[what][0], 5);
	});

	it('reads the cover of leaves from all three colors', () => {
		const survey = surveyOf([[1, LEAF]]);
		const all = picture(() => [0.4, 0.4, 0.4]);
		const none = picture(() => [0, 0, 0]);
		const counts = new Map();
		const white = picture(() => [0, 0.3, 0.6]);
		surveyLeaves(survey, pose, [], { lit: all, around: all, glow: none, white }, counts);
		expect(counts.get(survey.numbers.of(LEAF, -1)).covered[0]).toBeCloseTo(0.7, 5);
	});

	it('leaves out a wall behind any leaf, also one that the wind bent away from its ray', () => {
		const wall = (stops: Stop[], covered: number) => {
			const survey = surveyOf(stops);
			const gray = picture(() => [0.6, 0.6, 0.6]);
			const none = picture(() => [0, 0, 0]);
			const white = picture(() => [1 - covered, 1 - covered, 1 - covered]);
			const leaves = { lit: none, around: none, glow: none, white };
			surveySolids(survey, pose, [], { lit: gray, around: gray, glow: none }, leaves);
			return survey.store.look(survey.numbers.of(SOLID, -1), [2, 0, 0], [-1, 0, 0], 0);
		};
		const before: Stop[] = [
			[1, LEAF],
			[2, SOLID],
		];
		const behind: Stop[] = [
			[2, SOLID],
			[3, LEAF],
		];
		expect(wall(before, 0)).toBeDefined();
		expect(wall(before, 0.1)).toBeUndefined();
		// Leaves behind the wall do not show, though the picture of the leaves alone has them.
		expect(wall(behind, 1)).toBeDefined();
		expect(wall([[2, SOLID]], 0)).toBeDefined();
		expect(wall([[2, SOLID]], 0.5)).toBeUndefined();
	});

	it('leaves out the pixels on the edge of a surface, where two mix', () => {
		const other = { layerMask: 1 };
		/** Two walls side by side that meet at the picture's column `LEFT`. */
		const pair = (right: object, normal: Rgb) => ({
			raycastBatchFaces(
				rays: ArrayLike<number>,
				_: unknown,
				hits: ReturnType<typeof newHits>,
			): number {
				for (let i = 0; i < rays.length / 6; i++) {
					const at = i % width >= LEFT;
					hits.distances[i] = 2;
					hits.objects[i] = at ? right : SOLID;
					hits.parts[i] = -1;
					hits.points.set([2, 0, 0], i * 3);
					hits.normals.set(at ? normal : [-1, 0, 0], i * 3);
				}
				return 0;
			},
		});
		// The pixels beside the seam hold the wrong color, as an edge in a picture does.
		const seam = (x: number) => x === LEFT || x === LEFT - 1;
		const lit = picture((x) => (seam(x) ? [1, 1, 1] : [0.2, 0.2, 0.2]));
		const glow = picture(() => [0, 0, 0]);
		for (const [right, normal] of [
			[other, [-1, 0, 0]],
			[SOLID, [-0.6, 0.8, 0]],
		] as [object, Rgb][]) {
			const survey = { ...surveyOf([]), scene: pair(right, normal) };
			surveySolids(survey, pose, [], { lit, around: lit, glow });
			for (const [object, way] of [
				[SOLID, [-1, 0, 0]],
				[right, normal],
			] as [object, Rgb][]) {
				const seen = survey.store.look(survey.numbers.of(object, -1), [2, 0, 0], way, 0)!;
				expect(seen.color[0]).toBeCloseTo(0.2, 6);
			}
		}
	});

	it('weighs the pixels of a wall by the area that each shows', () => {
		const survey = surveyOf([[2, SOLID]]);
		// The pixels near the picture's sides show more of the wall than those in its middle.
		const color = (x: number) => (x < 5 || x >= width - 5 ? 1 : 0);
		const lit = picture((x) => [color(x), color(x), color(x)]);
		surveySolids(survey, pose, [], { lit, around: lit, glow: picture(() => [0, 0, 0]) });
		let [sum, area] = [0, 0];
		for (let y = 1; y < height - 1; y++)
			for (let x = 1; x < width - 1; x++) {
				const way = pixelDirection(pose, x, y, width, height);
				const one = pixelArea(pose, way, 2, way[0]);
				area += one;
				sum += one * color(x);
			}
		const seen = survey.store.look(survey.numbers.of(SOLID, -1), [2, 0, 0], [-1, 0, 0], 0)!;
		expect(seen.color[0]).toBeCloseTo(sum / area, 5);
		expect(Math.abs(sum / area - 8 / 38)).toBeGreaterThan(0.005);
	});

	it('counts no place twice that an earlier pose holds', () => {
		const stops: Stop[] = [[2, SOLID]];
		const survey = surveyOf(stops);
		const { store, numbers } = survey;
		const all = (gray: number) => {
			const lit = picture(() => [gray, gray, gray]);
			return { lit, around: lit, glow: picture(() => [0, 0, 0]) };
		};
		surveySolids(survey, pose, [], all(0.2));
		surveySolids(survey, pose, [pose], all(0.8));
		expect(store.look(numbers.of(SOLID, -1), [2, 0, 0], [-1, 0, 0], 0)!.color[0]).toBeCloseTo(
			0.2,
			6,
		);
		const leaves = surveyOf([[2, LEAF]]);
		const counts = new Map();
		const white = picture(() => [0, 0, 0]);
		surveyLeaves(leaves, pose, [], { ...all(0.2), white }, counts);
		surveyLeaves(leaves, pose, [pose], { ...all(0.8), white }, counts);
		const leaf = leaves.numbers.of(LEAF, -1);
		expect(leaves.store.look(leaf, [2, 0, 0], [-1, 0, 0], 0)!.color[0]).toBeCloseTo(0.2, 6);
	});
});

describe('what the engine hides from the eye', () => {
	const FAR = Number.POSITIVE_INFINITY;
	/** A mesh of radius 2 whose middle lies 30 m up its own y axis. */
	const mesh = { center: [0, 30, 0], radius: 2 };
	const tree = (x: number, drawRange: [number, number]) => ({
		destroyedFrame: -1,
		drawRange,
		mesh,
		layerMask: 1,
		// Its y axis points along the world's z, and it is twice as large.
		getWorldMatrix: (out: Float64Array) =>
			out.set([2, 0, 0, 0, 0, 0, 2, 0, 0, -2, 0, 0, x, 0, 0, 1]),
		getLayers() {
			return this.layerMask;
		},
		setLayers(mask: number) {
			this.layerMask = mask;
		},
	});
	const batch = (places: number[], ranges?: number[]) => ({
		destroyedFrame: -1,
		activeRows: places.length,
		uses: { meshes: [mesh] },
		positions: Float32Array.from(places.flatMap((x) => [x, 0, 0])),
		rotations: Float32Array.from(places.flatMap(() => [Math.SQRT1_2, 0, 0, Math.SQRT1_2])),
		scales: Float32Array.from(places.flatMap(() => [2, 2, 2])),
		ranges: ranges && Float32Array.from(ranges),
		marked: 0,
		markDirty() {
			this.marked++;
		},
	});
	/** A tree or a row at `x` whose three axes have scales of their own. */
	const stretched = (range: [number, number]) => ({
		...tree(30, range),
		getWorldMatrix: (out: Float64Array) =>
			out.set([1, 0, 0, 0, 0, 0, 2, 0, 0, -4, 0, 0, 30, 0, 0, 1]),
	});
	const shown = ({ scales }: { scales: Float32Array }) =>
		Array.from({ length: scales.length / 3 }, (_, row) => scales[row * 3] !== 0);

	it('leaves in the rays only the mesh or the far card that draws, by the nearest point', () => {
		// The bounding sphere of radius 4 lies 60 m along z from each place, so from the eye beside
		// it the nearest point is the distance along x, less 4.
		const eye = [0, 0, 60] as const;
		const [near, card] = [tree(30, [0, 25]), tree(30, [25, FAR])];
		const [past, whole] = [tree(28, [0, 25]), tree(500, [0, FAR])];
		const rows = { near: batch([10, 28, 30]), far: batch([10, 28, 30]) };
		const own = batch([10, 30], [0, 25, 0, 25]);
		const gone = { ...tree(30, [0, 25]), destroyedFrame: 3 };
		const plain = batch([900]);
		const all = {
			lightingObjects: [undefined, near, card, past, whole, gone, { destroyedFrame: -1 }],
			lightingBatches: [undefined, rows.near, rows.near, rows.far, own, plain],
		};
		const ranges = new Map([
			[rows.near, [0, 25]],
			[rows.far, [25, FAR]],
		]);
		const { count, show } = hideUndrawn(all, eye, ranges);
		expect(count).toBe(5);
		expect([near, card, past, whole, gone].map(({ layerMask }) => layerMask)).toEqual([
			0, 1, 1, 1, 1,
		]);
		expect(shown(rows.near)).toEqual([true, true, false]);
		expect(shown(rows.far)).toEqual([false, false, true]);
		expect(shown(own)).toEqual([true, false]);
		expect(shown(plain)).toEqual([true]);
		expect([rows.near, rows.far, own, plain].map(({ marked }) => marked)).toEqual([1, 1, 1, 0]);
		show();
		expect([near.layerMask, card.layerMask]).toEqual([1, 1]);
		for (const { scales } of [rows.near, rows.far, own])
			expect(scales.every((v) => v === 2)).toBe(true);
		expect([rows.near, rows.far, own, plain].map(({ marked }) => marked)).toEqual([2, 2, 2, 0]);
	});

	it('takes the largest scale, and leaves alone the rows and batches that are not in use', () => {
		// The sphere of radius 2 grows by the largest scale to 8, so its nearest point is 22 m off.
		const eye = [0, 0, 60] as const;
		const object = stretched([0, 25]);
		const row = batch([30]);
		row.scales.set([1, 2, 4]);
		const unused = { ...batch([10, 900]), activeRows: 1 };
		const gone = { ...batch([900]), destroyedFrame: 3 };
		const all = { lightingObjects: [object], lightingBatches: [row, unused, gone] };
		const range = [0, 25] as const;
		const ranges = new Map([row, unused, gone].map((one) => [one, range]));
		expect(hideUndrawn(all, eye, ranges).count).toBe(0);
		expect(object.layerMask).toBe(1);
		for (const one of [row, unused, gone]) expect(shown(one)).not.toContain(false);
	});

	it('takes the radius that a batch was given, as the engine does for a far card', () => {
		// A card of 5 by 10 m with room around its picture, whose hand-over lies at 60 m. The quad is
		// one unit large and stands on its origin.
		const quad = { center: [0, 0.5, 0], radius: Math.SQRT1_2 };
		const given = 1.3;
		const cards = {
			...batch([0, 0, 0]),
			uses: { meshes: [quad] },
			rotations: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
			scales: Float32Array.from([5, 10, 1, 5, 10, 1, 5, 10, 1]),
		};
		// The engine adds the way to the quad's middle, so the sphere has a radius of 18 m.
		cards.positions.set([68, -5, 0, 77.9, -5, 0, 78.1, -5, 0]);
		const all = { lightingObjects: [], lightingBatches: [cards] };
		const ranges = new Map([[cards, [60, FAR]]]);
		const { count, show } = hideUndrawn(all, [0, 0, 0], ranges, new Map([[cards, given]]));
		expect(count).toBe(2);
		expect(shown(cards)).toEqual([false, false, true]);
		show();
		// By the quad's own sphere, about 11 m smaller, a ray would meet all three.
		expect(hideUndrawn(all, [0, 0, 0], ranges).count).toBe(0);
	});
});

describe('the time of a survey', () => {
	it('holds still while frames go on, and goes on from there', async () => {
		const { FrameClock } = await import('../../packages/engine/src/sketch/clock.ts');
		const own = FrameClock.prototype.advance;
		try {
			const { stillClock } = await import(STILL_CLOCK);
			const clock = new FrameClock();
			const hold = stillClock();
			for (const at of [0, 16, 32]) clock.advance(at, 0);
			const { now, ms } = clock;
			expect(now).toBeCloseTo(0.032, 9);
			const release = hold();
			for (const at of [48, 64, 200]) {
				clock.advance(at, 0);
				expect([clock.now, clock.ms, clock.dt]).toEqual([now, ms, 0]);
			}
			// The engine waits for its loads by the frames' own time.
			expect(clock.frameMs).toBeGreaterThanOrEqual(199);
			release();
			clock.advance(216, 0);
			expect(clock.now).toBeCloseTo(now + 0.016, 9);
		} finally {
			FrameClock.prototype.advance = own;
		}
	});
});

describe('the pictures of leaves', () => {
	it('are drawn only where a ray meets a leaf', () => {
		expect(meetsAny({ distances: Float32Array.from([-1, -1, 0.5]) })).toBe(true);
		expect(meetsAny({ distances: Float32Array.from([-1, -1]) })).toBe(false);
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
					guessed: 0.1,
					parts,
					cut: 7,
				},
			],
			sky: [],
			suns: [],
			lamps: 2,
			found: [80, 10, 5, 3],
			unknown: 2,
			hidden: 12,
			leafCover: 0.4,
			leafColor: [0.1, 0.2, 0.05],
			leafKinds: [
				{ name: 'ivy', read: 150, mixed: 30, colored: true },
				{ name: 'birch', read: 0, mixed: 20, colored: false },
				{ name: 'fern', read: 5, mixed: 0, colored: false },
			],
			paths: 64,
		});
		const row = (lines[1] as string).trim().split(/\s+/).slice(1).map(Number);
		expect(row).toEqual([0.4, 0.5, 0.001, 0.8, 0.2, 0.3, 0, 0, 0.2, 0.3, 0, 0]);
		// What the paths' noise does not hold stands under each card.
		expect(lines[0]).toContain('noise');
		expect(lines[3]).toContain('guessed colors on the way of 20.0% of the light, 7 paths cut');
		const text = lines.join('\n');
		expect(text).toContain('80.0% in their own color, 10.0% in that of the place beside them');
		expect(text).toContain("5.0% in their object's, 3.0% in that of others, 2.0% unknown");
		expect(text).toContain('leaf cards stop 40% of the light with a color of 0.100, 0.200, 0.0500');
		expect(text).toContain('12 things out of their draw range');
		// What the survey could not tell of the leaves, and which kinds take a mean.
		expect(text).toContain('155 read, 50 (24.4%) left out');
		expect(text).toContain(
			'2 of 3 kinds have no color of their own and take a mean: birch; fern\n',
		);
		expect(text).toContain('1 of 3 kinds have no cover of their own and take a mean: birch');
	});

	it('draws both pictures at one exposure', () => {
		const by = Float32Array.from({ length: 300 }, () => 2);
		expect(luminance(by)).toBeCloseTo(2, 6);
		const pixels = toPixels(Float32Array.from([2, 1, 0]), by);
		expect([...pixels]).toEqual([255, 188, 0, 255]);
	});
});
