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
