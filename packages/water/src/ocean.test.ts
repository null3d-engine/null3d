import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { oceanMesh } from './ocean';

describe('the sea’s mesh', () => {
	const reach = 1000;
	const segments = 16;
	const mesh = oceanMesh(reach, segments);

	test('it covers the square that reaches past the camera', () => {
		const positions = mesh.positions as Float32Array;
		let minX = Infinity;
		let maxX = -Infinity;
		let minZ = Infinity;
		let maxZ = -Infinity;
		for (let at = 0; at < positions.length; at += 3) {
			minX = Math.min(minX, positions[at] as number);
			maxX = Math.max(maxX, positions[at] as number);
			minZ = Math.min(minZ, positions[at + 2] as number);
			maxZ = Math.max(maxZ, positions[at + 2] as number);
			expect(positions[at + 1]).toBe(0);
		}
		expect(minX).toBeCloseTo(-reach, 6);
		expect(maxX).toBeCloseTo(reach, 6);
		expect(minZ).toBeCloseTo(-reach, 6);
		expect(maxZ).toBeCloseTo(reach, 6);
		expect((mesh.positions as Float32Array).length).toBe((segments + 1) ** 2 * 3);
	});

	test('its cells grow with distance, so the camera keeps fine waves', () => {
		const positions = mesh.positions as Float32Array;
		const row = segments + 1;
		const stepAt = (vertex: number): number =>
			(positions[(vertex + 1) * 3] as number) - (positions[vertex * 3] as number);
		// The mesh's middle row runs across the view, so the cell at its middle is small and the
		// cells at its two ends are large.
		const middle = row * Math.floor(segments / 2);
		const centre = middle + Math.floor(segments / 2);
		expect(stepAt(centre)).toBeLessThan(stepAt(middle));
		expect(stepAt(centre)).toBeLessThan(stepAt(middle + segments - 1));
	});

	test('every index names a vertex', () => {
		const indices = mesh.indices as Uint32Array;
		const count = (segments + 1) ** 2;
		for (const index of indices) expect(index).toBeLessThan(count);
		expect(indices.length).toBe(segments * segments * 6);
	});
});

describe('the sea’s memory foam', () => {
	test('shows foam where a steady push above half strength leaves it', () => {
		const shader = readFileSync(join(import.meta.dirname, 'ocean.wgsl'), 'utf8');
		const match =
			/let memoryFoam = smoothstep\(([\d.]+), ([\d.]+), grid\.b \* aged \* \(([\d.]+) \+ ([\d.]+) \* flecks\)\);/.exec(
				shader,
			);
		expect(match).not.toBeNull();
		if (!match) throw new Error('the shader has no memory-foam formula');
		const [low, high, base, lift] = match.slice(1).map(Number) as number[];
		const smooth = (edge0: number, edge1: number, x: number) => {
			const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
			return t * t * (3 - 2 * t);
		};
		// A boat push feeds 0.85, and the flecks vary from 0 to 1.
		expect(smooth(low as number, high as number, 0.85 * (base as number))).toBeGreaterThan(0.1);
		expect(
			smooth(low as number, high as number, 0.85 * ((base as number) + (lift as number) * 0.5)),
		).toBeGreaterThan(0.8);
		// A weak push below the band still shows none.
		expect(smooth(low as number, high as number, 0.12)).toBe(0);
	});
});
