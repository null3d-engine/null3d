// The island's hot air follows the sun, and the preset that phones draw at leaves its pass out.
import { describe, expect, it } from 'bun:test';
import { HOURS } from '../../lib/stage';
import { quayWallZ } from './island';
import { groundHeight } from './plan';
import { HOT_AIR, shimmerAt } from './shimmer';

describe("the island's hot air", () => {
	it('is strongest by day, weaker toward the evening and gone in the dark', () => {
		expect(shimmerAt(HOURS.Midday, 'high')).toBe(1);
		const golden = shimmerAt(HOURS.Golden, 'high');
		expect(golden).toBeGreaterThan(0);
		expect(golden).toBeLessThan(0.5);
		for (const hour of [0, HOURS.Dawn, HOURS.Dusk, HOURS.Night, 24])
			expect(shimmerAt(hour, 'high')).toBe(0);
	});

	it('lies on the paving of the quay and of the square', () => {
		const [low] = HOT_AIR;
		if (!low) throw new Error('the island has no hot air');
		const paving = [-150, -100, -50].map((x) => [x, quayWallZ(x) - 14] as const);
		for (const [x, z] of [...paving, [-85, 200] as const]) {
			expect(Math.abs(x - low.position[0])).toBeLessThan(low.size[0] / 2);
			expect(Math.abs(z - low.position[2])).toBeLessThan(low.size[2] / 2);
			// The air is hottest at the box's floor, so the paving stands in its lower half.
			const height = groundHeight(x, z) - low.position[1];
			expect(height).toBeGreaterThanOrEqual(0);
			expect(height).toBeLessThan(low.size[1] / 2);
		}
	});

	it('leaves the frame at Low, and draws alike on the other presets', () => {
		expect(shimmerAt(HOURS.Midday, 'low')).toBe(0);
		for (const preset of ['medium', 'high', 'ultra'] as const)
			expect(shimmerAt(HOURS.Midday, preset)).toBe(1);
	});
});
