// What the light reference reads from the engine's pictures: joined exposures, the store of surfaces,
// the sky from a lit ball, the holes of leaf cards, and where a pixel looks.
import { describe, expect, it } from 'bun:test';
import {
	coverOf,
	cutsOff,
	fitSky,
	joinExposures,
	pixelDirection,
	pixelOf,
	poseOf,
	type Seen,
	SurfaceStore,
	skyRadiance,
} from './light-survey.ts';

/** A linear value as the engine's 8-bit capture holds it. */
const byte = (linear: number) => {
	const c = Math.min(linear, 1);
	return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
};

describe('joinExposures', () => {
	it('reads dark and bright light from the captures that hold them best', () => {
		const lights = [0.002, 0.2, 7];
		const captures = [4, 0.25, 0.015625].map((exposure) => ({
			exposure,
			pixels: Uint8Array.from(lights.flatMap((l) => [...Array(3).fill(byte(l * exposure)), 255])),
		}));
		const { rgb } = joinExposures(captures, 3, 1);
		for (const [i, light] of lights.entries())
			expect(Math.abs(rgb[i * 3]! / light - 1)).toBeLessThan(0.03);
	});
});

describe('cutsOff', () => {
	it('reads the three colors of a pixel and leaves its cover out', () => {
		expect(cutsOff(Uint8Array.from([249, 0, 0, 255, 0, 0, 249, 255]))).toBe(false);
		expect(cutsOff(Uint8Array.from([0, 0, 0, 255, 0, 0, 250, 255]))).toBe(true);
	});
});

describe('a pose', () => {
	it('sends a pixel to the place that the pixel shows, and back', () => {
		const pose = poseOf([1, 2, 3], [4, 1, -5], 50);
		for (const [x, y] of [
			[10, 20],
			[150, 90],
			[319, 0],
		] as const) {
			const way = pixelDirection(pose, x, y, 320, 180);
			const point = way.map((v, k) => pose.eye[k]! + 7 * v) as [number, number, number];
			const [px, py] = pixelOf(pose, point, 320, 180)!;
			expect(px).toBeCloseTo(x + 0.5, 4);
			expect(py).toBeCloseTo(y + 0.5, 4);
		}
		// A higher pixel looks higher, and a pixel to the right looks to the right of the view.
		expect(pixelDirection(pose, 160, 0, 320, 180)[1]).toBeGreaterThan(
			pixelDirection(pose, 160, 179, 320, 180)[1]!,
		);
		const right = pixelDirection(pose, 319, 90, 320, 180);
		expect(right.reduce((sum, v, k) => sum + v * pose.right[k]!, 0)).toBeGreaterThan(0.3);
		expect(pixelOf(pose, [-2, 3, 11], 320, 180)).toBeUndefined();
	});

	it('looks straight down and up without losing its axes', () => {
		for (const y of [-1, 1]) {
			const { right, up } = poseOf([0, 0, 0], [0, y, 0], 90);
			expect(Math.hypot(...right)).toBeCloseTo(1, 6);
			expect(Math.hypot(...up)).toBeCloseTo(1, 6);
		}
	});
});

/** A gray surface with a red glow. */
const seen = (gray: number, glow: number): Seen => ({
	color: [gray, gray, gray],
	glow: [glow, 0, 0],
	mirror: [0.04, 0.04, 0.04],
	grazing: 0.8,
});

describe('the surface store', () => {
	it('gives a place its own color, another place its object, and an unseen object its facing', () => {
		const store = new SurfaceStore();
		const up = [0, 1, 0];
		expect(store.look(1, [0, 0, 0], up, 0)).toBeUndefined();
		store.add(1, [0.1, 0, 0.1], up, 0, seen(0.2, 1));
		store.add(1, [9.1, 0, 0.1], up, 0, seen(0.6, 0));
		expect(store.look(1, [0.2, 0, 0.2], up, 0)!.color[0]).toBeCloseTo(0.2, 6);
		expect(store.look(1, [5, 0, 0], up, 0)!.color[0]).toBeCloseTo(0.4, 6);
		expect(store.look(1, [5, 0, 0], up, 0)!.glow[0]).toBeCloseTo(0.5, 6);
		expect(store.look(1, [5, 0, 0], up, 0)!.mirror[1]).toBeCloseTo(0.04, 6);
		expect(store.look(1, [5, 0, 0], up, 0)!.grazing).toBeCloseTo(0.8, 6);
		// A surface that nobody saw takes a color from others that face its way, and no glow.
		const other = store.look(2, [5, 0, 0], up, 0)!;
		expect(other.color[0]).toBeCloseTo(0.4, 6);
		expect(other.glow).toEqual([0, 0, 0]);
		expect(store.look(1, [0.2, 0, 0.2], [0, -1, 0], 0)).toBeUndefined();
		expect(store.found).toEqual([1, 4, 1]);
	});
});

describe('the sky from a lit ball', () => {
	it('finds the radiance whose light the ball shows', () => {
		// A sky that is brighter above, bluer in the north and has a broad glow in the east.
		const true27 = new Float64Array(27);
		for (const [k, rgb] of [
			[0, [3, 3.4, 4]],
			[1, [1, 1.1, 1.3]],
			[2, [0.1, 0.2, 0.5]],
			[3, [0.6, 0.4, 0.1]],
			[6, [0.2, 0.1, 0.1]],
			[8, [0.3, 0.2, 0.1]],
		] as const)
			for (let c = 0; c < 3; c++) true27[k * 3 + c] = rgb[c]!;
		const normals: number[] = [];
		const light: number[] = [];
		const radiance = new Float64Array(3);
		const count = 500;
		for (let i = 0; i < count; i++) {
			const y = 1 - (2 * i + 1) / count;
			const turn = i * Math.PI * (3 - Math.sqrt(5));
			const n = [Math.cos(turn) * Math.sqrt(1 - y * y), y, Math.sin(turn) * Math.sqrt(1 - y * y)];
			normals.push(...n);
			// The ball's light, summed over the sky's directions: the radiance by the cosine, over pi.
			const sum = [0, 0, 0];
			const ways = 4000;
			for (let j = 0; j < ways; j++) {
				const wy = 1 - (2 * j + 1) / ways;
				const wt = j * Math.PI * (3 - Math.sqrt(5));
				const r = Math.sqrt(1 - wy * wy);
				const [wx, wz] = [Math.cos(wt) * r, Math.sin(wt) * r];
				const cosine = wx * n[0]! + wy * n[1]! + wz * n[2]!;
				if (cosine <= 0) continue;
				skyRadiance(true27, wx, wy, wz, radiance);
				for (let c = 0; c < 3; c++) sum[c]! += (radiance[c]! * cosine * 4) / ways;
			}
			light.push(...sum);
		}
		const found = fitSky(normals, light);
		for (let k = 0; k < 27; k++) expect(Math.abs(found[k]! - true27[k]!)).toBeLessThan(0.02);
	});

	it('keeps the light of a sky whose waves fall below zero', () => {
		// White above and black below: the waves of the fit dip under zero near the bottom.
		const sky = new Float64Array(27);
		const radiance = new Float64Array(3);
		for (let c = 0; c < 3; c++) [sky[c], sky[3 + c]] = [0.5 / 0.282095, 0.75 / 0.488603];
		skyRadiance(sky, 0, -1, 0, radiance);
		expect(radiance[0]).toBeCloseTo(-0.25, 5);
		skyRadiance(sky, 0, 1, 0, radiance);
		expect(radiance[0]).toBeCloseTo(1.25, 5);
	});

	it('refuses a ball that was seen from one side', () => {
		expect(() => fitSky([0, 1, 0, 0, 1, 0], [1, 1, 1, 1, 1, 1])).toThrow('from every side');
	});
});

describe('the cover of leaf cards', () => {
	it('finds the share of one card from pixels that see through several', () => {
		const crossed: number[] = [];
		const covered: number[] = [];
		let state = 7;
		const random = () => {
			state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
			return state / 0x7fffffff;
		};
		for (let i = 0; i < 20_000; i++) {
			const cards = 1 + (i % 5);
			crossed.push(cards);
			covered.push(random() < 1 - 0.6 ** cards ? 1 : 0);
		}
		expect(coverOf(crossed, covered)).toBeCloseTo(0.4, 1);
	});
});
