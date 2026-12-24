// The town's night: most houses light their windows at dusk, about a third stay lit from bedtime
// until the morning, and none while the town's lamps are out.
import { describe, expect, it } from 'bun:test';
import { roadEdge } from './plan';
import { lowestOver, roadMesh, windowsLit } from './town';

/** How far a shoulder may rise over the asphalt round it on a slope, in meters. */
const SHOULDER_SLACK = 0.05;

describe("the houses' windows", () => {
	it('light in most houses from dusk', () => {
		expect(windowsLit(true, 18.4)).toBeGreaterThan(0.5);
		expect(windowsLit(true, 22.99)).toBeGreaterThan(0.5);
	});

	it('stay lit in fewer houses from bedtime until the morning', () => {
		for (const hour of [23, 0.5, 3]) {
			expect(windowsLit(true, hour)).toBeGreaterThan(0);
			expect(windowsLit(true, hour)).toBeLessThan(0.4);
		}
	});

	it('stay out while the town lamps are not lit', () => {
		expect(windowsLit(false, 20)).toBe(0);
	});
});

describe('the roads', () => {
	it("lets no shoulder stand over another road's asphalt", () => {
		const { tar, kerbs, verges } = roadMesh();
		const asphalt = lowestOver(tar, 0);
		const bad: string[] = [];
		for (const { positions, indices } of [kerbs, verges])
			for (let k = 0; k < indices.length; k += 3) {
				const corners = [0, 1, 2].map((i) => (indices[k + i] as number) * 3);
				const [x, y, z] = [0, 1, 2].map(
					(axis) => corners.reduce((sum, at) => sum + (positions[at + axis] as number), 0) / 3,
				) as [number, number, number];
				// The asphalt's worn edge shows the shoulder beside it, so only its inner part counts.
				if (roadEdge(x, z) < -0.6 && y > asphalt(x, z) + SHOULDER_SLACK)
					bad.push(`${x.toFixed(0)},${z.toFixed(0)}`);
			}
		expect(bad).toEqual([]);
	});
});
