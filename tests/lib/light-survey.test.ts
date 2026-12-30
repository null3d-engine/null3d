// What the light reference reads from the engine's pictures: joined exposures, the store of surfaces,
// the sky from a lit ball, the holes of leaf cards, where a pixel looks, and the light of a card.
import { describe, expect, it } from 'bun:test';
import {
	bendsEdges,
	coverOf,
	cutsOff,
	fitSky,
	holds,
	joinExposures,
	pixelArea,
	pixelDirection,
	pixelOf,
	poseOf,
	readPatch,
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

describe('the area of a pixel', () => {
	it('adds up to a wall, however near and however slanted, and joins views of any angle', () => {
		// A wall of 4 m by 3 m at z = -5, seen straight on, from the side, and through a wide lens.
		const [width, height] = [320, 240];
		for (const [eye, fov] of [
			[[0, 0, 0], 60],
			[[6, 1, 0], 60],
			[[0, 0, -3], 100],
		] as const) {
			const pose = poseOf(eye, [0, 0, -5], fov);
			let area = 0;
			for (let y = 0; y < height; y++)
				for (let x = 0; x < width; x++) {
					const way = pixelDirection(pose, x, y, width, height);
					const distance = (-5 - eye[2]) / way[2];
					if (distance < 0) continue;
					const [px, py] = [eye[0] + way[0] * distance, eye[1] + way[1] * distance];
					if (Math.abs(px) < 2 && Math.abs(py) < 1.5)
						area += pixelArea(pose, way, distance, -way[2]);
				}
			// Each pixel of a picture this high is two parts of 240 of the spread, both ways.
			expect(Math.abs((area * (2 / height) ** 2) / 12 - 1)).toBeLessThan(0.02);
		}
	});
});

describe('holds', () => {
	it('tells the points that a picture holds from those past its edges and behind the eye', () => {
		const pose = poseOf([0, 0, 0], [0, 0, -1], 90);
		expect(holds(pose, [0, 0, -3], 100, 100)).toBe(true);
		expect(holds(pose, [2.9, -2.9, -3], 100, 100)).toBe(true);
		expect(holds(pose, [3.1, 0, -3], 100, 100)).toBe(false);
		expect(holds(pose, [0, -3.1, -3], 100, 100)).toBe(false);
		expect(holds(pose, [0, 0, 3], 100, 100)).toBe(false);
	});
});

describe('the light of a card', () => {
	/** A picture of the ground whose light the function gives by the place, with a tall wall of 9 around it. */
	const ground = (pose: ReturnType<typeof poseOf>, light: (x: number, z: number) => number) => {
		const [width, height] = [320, 240];
		const rgb = new Float32Array(width * height * 3).fill(9);
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++) {
				const way = pixelDirection(pose, x, y, width, height);
				const distance = -pose.eye[1] / way[1];
				if (distance > 0)
					rgb.fill(
						light(pose.eye[0] + way[0] * distance, pose.eye[2] + way[2] * distance),
						(y * width + x) * 3,
						(y * width + x) * 3 + 3,
					);
			}
		return { width, height, rgb };
	};
	const patch = {
		middle: [0, 0, -2] as [number, number, number],
		normal: [0, 1, 0] as [number, number, number],
		across: [0.5, 0, 0] as [number, number, number],
		up: [0, 0, -0.5] as [number, number, number],
	};

	it('is the mean over its area, where near and far pixels count alike', () => {
		// The light rises along the view, where a plain mean of the pixels favors the near half.
		const pose = poseOf([0, 0.6, 0], [0, 0, -2], 60);
		const [found] = readPatch(
			ground(pose, (_, z) => (z < -2 ? 1 : 0)),
			pose,
			patch,
			'floor',
		);
		expect(Math.abs(found - 0.5)).toBeLessThan(0.03);
		// Nothing past its sides counts.
		const [inner] = readPatch(
			ground(pose, (x, z) => (Math.abs(x) < 0.5 && Math.abs(z + 2) < 0.5 ? 1 : 100)),
			pose,
			patch,
			'floor',
		);
		expect(inner).toBeCloseTo(1, 6);
	});

	it('refuses a card that the picture does not show', () => {
		const pose = poseOf([0, 0.6, 0], [0, 0.6, 2], 60);
		expect(() =>
			readPatch(
				ground(pose, () => 1),
				pose,
				patch,
				'floor',
			),
		).toThrow('The card floor covers 0 pixels');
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
	it('weighs each surface by its area, and tells places a quarter meter wide apart', () => {
		const store = new SurfaceStore();
		const up = [0, 1, 0];
		// A near pixel of a square centimeter counts for a hundredth of a far one of a square decimeter.
		for (let k = 0; k < 50; k++) store.add(1, [0.1, 0, 0.1], up, 0, seen(1, 0), 0.0001);
		store.add(1, [9.1, 0, 0.1], up, 0, seen(0.2, 0), 0.02);
		expect(store.look(1, [5, 0, 0], up, 0)!.color[0]).toBeCloseTo(0.36, 6);
		expect(store.look(2, [5, 0, 0], up, 0)!.color[0]).toBeCloseTo(0.36, 6);
		// The next quarter meter has a color of its own.
		store.add(1, [0.3, 0, 0.1], up, 0, seen(0.5, 0), 0.0001);
		expect(store.look(1, [0.1, 0, 0.1], up, 0)!.color[0]).toBeCloseTo(1, 6);
		expect(store.look(1, [0.3, 0, 0.1], up, 0)!.color[0]).toBeCloseTo(0.5, 6);
		// An area of nothing changes nothing.
		store.add(1, [0.3, 0, 0.1], up, 0, seen(0.9, 0), 0);
		expect(store.look(1, [0.3, 0, 0.1], up, 0)!.color[0]).toBeCloseTo(0.5, 6);
	});

	it('keeps the glow of a window in its place, and gives the rest of its house none', () => {
		const store = new SurfaceStore();
		const out = [0, 0, 1];
		store.add(1, [0.1, 0.1, 0], out, 0, seen(0.1, 2), 1);
		expect(store.look(1, [0.2, 0.2, 0], out, 0)).toMatchObject({ glow: [2, 0, 0], guessed: false });
		// The edge of the window, which no pixel shows whole.
		const edge = store.look(1, [0.3, 0.1, 0], out, 0)!;
		expect(edge.guessed).toBe(false);
		expect(edge.glow[0]).toBeCloseTo(2, 6);
		// The wall of the same house, half a meter on and far off.
		for (const x of [0.6, 5])
			expect(store.look(1, [x, 0.1, 0], out, 0)).toMatchObject({
				color: [0.1, 0.1, 0.1],
				glow: [0, 0, 0],
				guessed: true,
			});
		expect(store.found).toEqual([1, 1, 2, 0]);
		// What a later picture shows beside a place counts from then on.
		store.add(1, [0.6, 0.4, 0], out, 0, seen(0.7, 0), 1);
		expect(store.look(1, [0.6, 0.1, 0], out, 0)!.color[0]).toBeCloseTo(0.7, 6);
	});

	it('weighs the places around one by their area', () => {
		const store = new SurfaceStore();
		const up = [0, 1, 0];
		store.add(1, [0.1, 0, 0.1], up, 0, seen(0.2, 0), 3);
		store.add(1, [0.6, 0, 0.1], up, 0, seen(0.6, 0), 1);
		expect(store.look(1, [0.3, 0, 0.1], up, 0)!.color[0]).toBeCloseTo(0.3, 6);
		expect(store.found).toEqual([0, 1, 0, 0]);
	});

	it('trusts an edge only where a pixel is the mean of the light in it', () => {
		expect(bendsEdges('fxaa', true)).toBe(true);
		expect(bendsEdges('msaa', false)).toBe(true);
		expect(bendsEdges('msaa', true)).toBe(false);
		for (const hdr of [true, false]) expect(bendsEdges('none', hdr)).toBe(false);
	});

	it('gives a place its own color, another place its object, and an unseen object its facing', () => {
		const store = new SurfaceStore();
		const up = [0, 1, 0];
		expect(store.look(1, [0, 0, 0], up, 0)).toBeUndefined();
		store.add(1, [0.1, 0, 0.1], up, 0, seen(0.2, 1), 1);
		store.add(1, [9.1, 0, 0.1], up, 0, seen(0.6, 0), 1);
		expect(store.look(1, [0.2, 0, 0.2], up, 0)!.color[0]).toBeCloseTo(0.2, 6);
		expect(store.look(1, [5, 0, 0], up, 0)!.color[0]).toBeCloseTo(0.4, 6);
		expect(store.look(1, [5, 0, 0], up, 0)!.mirror[1]).toBeCloseTo(0.04, 6);
		expect(store.look(1, [5, 0, 0], up, 0)!.grazing).toBeCloseTo(0.8, 6);
		// A surface that nobody saw takes a color from others that face its way, and no glow.
		const other = store.look(2, [5, 0, 0], up, 0)!;
		expect(other.color[0]).toBeCloseTo(0.4, 6);
		expect(other.glow).toEqual([0, 0, 0]);
		expect(other.guessed).toBe(true);
		expect(store.look(1, [0.2, 0, 0.2], [0, -1, 0], 0)).toBeUndefined();
		expect(store.found).toEqual([1, 0, 3, 1]);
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
