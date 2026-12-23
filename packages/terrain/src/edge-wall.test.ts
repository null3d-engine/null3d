import { describe, expect, test } from 'bun:test';
import { edgeWall } from './edge-wall';
import { createHeightfield } from './heightfield';

describe('the wall under the border', () => {
	test('hangs from the border to the lowest point, all the way around', () => {
		const field = createHeightfield({
			size: 8,
			resolution: 5,
			height: (x, z) => 10 + x + z * 2,
		});
		const wall = edgeWall(field, 0.5);
		if (!wall) throw new Error('no wall');
		const { positions, indices } = wall;
		const seen = new Set<string>();
		for (let v = 0; v < positions.length; v += 6) {
			const [x, top, z, footX, foot, footZ] = positions.subarray(v, v + 6) as unknown as number[];
			expect(Math.max(Math.abs(x as number), Math.abs(z as number))).toBe(4);
			expect(top).toBe(Math.max(10 + (x as number) + (z as number) * 2 - 0.5, field.min));
			expect([footX, foot, footZ]).toEqual([x, field.min, z]);
			seen.add(`${x},${z}`);
		}
		expect(seen.size).toBe(16);
		// Each quad joins two neighbors on the border, so the wall has no gap and no long triangle.
		for (let i = 0; i < indices.length; i += 6) {
			const [a, , b] = indices.subarray(i, i + 3) as unknown as [number, number, number];
			const [dx, dz] = [0, 2].map((c) =>
				Math.abs((positions[a * 3 + c] as number) - (positions[b * 3 + c] as number)),
			) as [number, number];
			expect(dx + dz).toBe(2);
		}
	});

	test('is left out where the border lies at the lowest height', () => {
		const height = (x: number, z: number) => (Math.abs(x) < 2 && Math.abs(z) < 2 ? 5 : 0);
		expect(edgeWall(createHeightfield({ size: 8, resolution: 9, height }), 0.5)).toBeUndefined();
	});
});
