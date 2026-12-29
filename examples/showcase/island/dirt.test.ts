import { describe, expect, it } from 'bun:test';
import { dirtMesh } from './dirt';

const lot = { x: 10, y: 0, z: 20, yaw: 0.4, kind: 0 };
const flat = { height: () => 0, free: () => true };

describe('the dirt of a town', () => {
	it('lies over the ground, faces up, and is deepest away from its edges', () => {
		const { positions, indices, uvs } = dirtMesh([lot], flat, [[40, 40]]);
		expect(indices.length).toBeGreaterThan(100);
		for (let k = 0; k < positions.length; k += 3) {
			expect(positions[k + 1] as number).toBeGreaterThan(0);
			expect(positions[k + 1] as number).toBeLessThan(0.05);
		}
		expect(Math.min(...uvs)).toBe(0);
		for (let k = 0; k < indices.length; k += 3) {
			const [a, b, c] = indices.slice(k, k + 3).map((at) => at * 3) as [number, number, number];
			const cross =
				((positions[b + 2] as number) - (positions[a + 2] as number)) *
					((positions[c] as number) - (positions[a] as number)) -
				((positions[b] as number) - (positions[a] as number)) *
					((positions[c + 2] as number) - (positions[a + 2] as number));
			expect(cross).toBeGreaterThan(-1e-9);
		}
	});

	it('keeps off paved ground and off walls that stand high over a slope', () => {
		expect(dirtMesh([lot], { height: () => 0, free: () => false }, [[40, 40]]).indices).toEqual([]);
		expect(dirtMesh([lot], { height: () => -3, free: () => true }, []).indices).toEqual([]);
	});
});
