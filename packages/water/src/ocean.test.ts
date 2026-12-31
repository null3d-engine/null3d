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

	test('its last ring alone runs on to a horizon', () => {
		const far = oceanMesh(reach, segments, 8 * reach).positions as Float32Array;
		const near = mesh.positions as Float32Array;
		expect(far.length).toBe(near.length);
		for (let at = 0; at < far.length; at++) {
			const edge = Math.abs(near[at] as number) === reach;
			expect(far[at]).toBe((near[at] as number) * (edge ? 8 : 1));
		}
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

describe('the sea’s cross-fade and shore guards', () => {
	test('the sea and the surf cover a pixel once across the cross-fade band', () => {
		const shader = readFileSync(join(import.meta.dirname, 'ocean.wgsl'), 'utf8');
		expect(shader).toContain(
			'let under = gapAlpha * shallow / max(1.0 - gapAlpha * (1.0 - shallow), 1e-4);',
		);
		expect(shader).toContain('let over = gapAlpha * (1.0 - shallow);');
		// The sea draws first with `under`, and the surf draws over it with `over`: the blend of the
		// two is the gap alpha alone, whatever the share of the shallow band.
		for (const gap of [0.2, 0.5, 1]) {
			for (const shallow of [0, 0.1, 0.5, 0.9, 1]) {
				const under = (gap * shallow) / Math.max(1 - gap * (1 - shallow), 1e-4);
				const over = gap * (1 - shallow);
				expect(under + over * (1 - under)).toBeCloseTo(gap, 6);
			}
		}
	});

	test('the shaders skip shore work without a shore and do not divide by its zero size', () => {
		const ocean = readFileSync(join(import.meta.dirname, 'ocean.wgsl'), 'utf8');
		const wash = readFileSync(join(import.meta.dirname, 'wash.wgsl'), 'utf8');
		for (const shader of [ocean, wash])
			expect(shader).toContain('if (size.x <= 0.0 || size.y <= 0.0) { return 0.0; }');
		const vertex = ocean.slice(
			ocean.indexOf('fn vertexOffset('),
			ocean.indexOf('/// The distance in front'),
		);
		expect(vertex).toContain('if (material.shoreSize.x > 0.0)');
		const fragment = ocean.slice(ocean.indexOf('fn surface('));
		expect(fragment).toContain('if (shoreOn)');
		expect(fragment).toContain('var breaker = 0.0;');
	});
});
