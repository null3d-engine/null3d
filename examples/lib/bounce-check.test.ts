import { expect, test } from 'bun:test';
import { bakeProbes } from '../../packages/engine/src/scene/light-probes';
import { checkBounce } from './bounce-check';

/** A street 4 m wide without end, between walls without end, whose rays end past 200 m. */
const street = {
	raycastBatchFaces(
		rays: Float32Array,
		options: { maxDistance: number },
		hits: Record<'distances' | 'points' | 'normals', Float32Array | undefined>,
		backs: Uint8Array,
	) {
		for (let s = 0; s < rays.length / 6; s++) {
			const [x, y, z, dx, dy, dz] = rays.subarray(s * 6, s * 6 + 6) as unknown as number[];
			const down = (dy as number) < 0 ? -(y as number) / (dy as number) : Number.POSITIVE_INFINITY;
			const side = Math.sign(dx as number);
			const across = (side * 2 - (x as number)) / (dx as number);
			const up = (y as number) + across * (dy as number);
			const wall = up >= 0 && up <= 4 ? across : Number.POSITIVE_INFINITY;
			const near = Math.min(down, wall);
			backs[s] = 0;
			(hits.distances as Float32Array)[s] = near <= options.maxDistance ? near : -1;
			if (near > options.maxDistance) continue;
			hits.points?.set(
				[
					(x as number) + near * (dx as number),
					(y as number) + near * (dy as number),
					(z as number) + near * (dz as number),
				],
				s * 3,
			);
			hits.normals?.set(near === down ? [0, 1, 0] : [-side, 0, 0], s * 3);
		}
	},
};

test('the check finds the later bounces that a grid of one bounce lacks', () => {
	const options = {
		box: { min: [-1.9, 0.1, -8], max: [1.9, 3.9, 8] },
		spacing: 0.95,
		samples: 64,
		albedo: () => [0.7, 0.7, 0.7] as const,
	} as const;
	const scene = street as never;
	const bake = (bounces: number) =>
		bakeProbes(scene, { ...options, liveBounce: true, bounces }).finish();
	const { all, narrow, lane } = checkBounce(scene, [bake(1), bake(8)], options);
	expect(all.points).toBe(500);
	expect(all.sky).toBeGreaterThan(0.2);
	expect(all.once).toBeGreaterThan(all.later);
	const [once, every] = all.grids as [(typeof all.grids)[0], (typeof all.grids)[0]];
	expect(every.sky).toBe(once.sky);
	expect(every.bounce / (all.once + all.later)).toBeGreaterThan(0.85);
	expect(every.bounce / (all.once + all.later)).toBeLessThan(1.15);
	expect(once.bounce).toBeLessThan(0.8 * every.bounce);
	expect(every.error).toBeLessThan(once.error);
	// The street's foot sees little of the sky, so more of its light comes from later bounces.
	expect(narrow.points).toBeLessThan(all.points);
	expect(narrow.later / narrow.sky).toBeGreaterThan(all.later / all.sky);
	// Its walls stand in a lane, and its floor does not.
	expect(lane.points).toBeGreaterThan(100);
	expect(lane.points).toBeLessThan(all.points);
});

/** A pit under the open sky, 4 m wide and long and 2 m deep. With no solid walls, each shows its back. */
const pit = (solid: boolean) => ({
	raycastBatchFaces(
		rays: Float32Array,
		_options: unknown,
		hits: Record<'distances' | 'points' | 'normals', Float32Array | undefined>,
		backs: Uint8Array,
	) {
		for (let s = 0; s < rays.length / 6; s++) {
			const ray = rays.subarray(s * 6, s * 6 + 6);
			let near = Number.POSITIVE_INFINITY;
			let normal = [0, 1, 0];
			for (const [k, low, high] of [
				[0, -2, 2],
				[1, 0, Number.POSITIVE_INFINITY],
				[2, -2, 2],
			] as const) {
				const d = ray[3 + k] as number;
				const t = ((d < 0 ? low : high) - (ray[k] as number)) / d;
				if (!(t >= 0 && t < near)) continue;
				near = t;
				normal = [0, 0, 0];
				normal[k] = d < 0 ? 1 : -1;
			}
			const point = [0, 1, 2].map((k) => (ray[k] as number) + near * (ray[3 + k] as number));
			const open = !Number.isFinite(near) || (point[1] as number) > 2;
			(hits.distances as Float32Array)[s] = open ? -1 : near;
			backs[s] = !solid && !open && Math.abs(normal[1] as number) < 0.5 ? 1 : 0;
			if (open) continue;
			hits.points?.set(point, s * 3);
			hits.normals?.set(normal, s * 3);
		}
	},
});

test('the check takes one color for the sky and another, capped one for later light', () => {
	const box = { min: [-1.5, 0.5, -1.5], max: [1.5, 1.5, 1.5] } as const;
	const light = (sky: number, later: number, solid = true) => {
		const albedo = (_o: unknown, _i: number, _n: Float32Array, fromSky: boolean) => {
			const color = fromSky ? sky : later;
			return [color, color, color] as const;
		};
		const scene = pit(solid) as never;
		const grid = bakeProbes(scene, { box, spacing: 1, samples: 16, liveBounce: true }).finish();
		return checkBounce(scene, [grid], { box, albedo }).all;
	};
	const [base, brightSky, brightLater, capped] = [
		light(0.4, 0.5),
		light(0.8, 0.5),
		light(0.4, 1),
		light(0.4, 9),
	];
	// The first bounce and the last surface before the sky take the sky's color alone.
	expect(brightSky.once / base.once).toBeCloseTo(2, 5);
	expect(brightSky.later / base.later).toBeCloseTo(2, 2);
	expect(brightLater.once).toBeCloseTo(base.once, 2);
	expect(brightLater.later / base.later).toBeGreaterThan(2);
	expect(capped.later).toBeCloseTo(brightLater.later, 5);
	// The back of a wall sends nothing on.
	expect(light(0.4, 0.5, false).once).toBeLessThan(0.7 * base.once);
});

test('a wall that faces a slope stands in no lane', () => {
	// The street again, whose wall at the right leans back, so its normal points down.
	const leaning = {
		raycastBatchFaces(...args: Parameters<typeof street.raycastBatchFaces>) {
			street.raycastBatchFaces(...args);
			const normals = args[2].normals;
			if (!normals) return;
			for (let s = 0; s < normals.length / 3; s++)
				if (normals[s * 3] === -1) normals.set([-0.6, -0.8, 0], s * 3);
		},
	} as never;
	const options = {
		box: { min: [-1.9, 0.1, -8], max: [1.9, 3.9, 8] },
		spacing: 1.9,
		samples: 16,
		albedo: () => [0.7, 0.7, 0.7] as const,
	} as const;
	const grid = bakeProbes(leaning, { ...options, liveBounce: true, bounces: 1 }).finish();
	expect(checkBounce(leaning, [grid], options).lane.points).toBe(0);
});
