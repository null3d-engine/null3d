// The island's hot air follows the sun, and the preset that phones draw at leaves its pass out.
import { describe, expect, it } from 'bun:test';
import { HOURS } from '../../lib/stage';
import { shimmerAt } from './shimmer';

describe("the island's hot air", () => {
	it('is strongest by day, weaker toward the evening and gone in the dark', () => {
		expect(shimmerAt(HOURS.Midday, 'high')).toBe(1);
		const golden = shimmerAt(HOURS.Golden, 'high');
		expect(golden).toBeGreaterThan(0);
		expect(golden).toBeLessThan(0.5);
		for (const hour of [0, HOURS.Dawn, HOURS.Dusk, HOURS.Night, 24])
			expect(shimmerAt(hour, 'high')).toBe(0);
	});

	it('leaves the frame at Low, and draws alike on the other presets', () => {
		expect(shimmerAt(HOURS.Midday, 'low')).toBe(0);
		for (const preset of ['medium', 'high', 'ultra'] as const)
			expect(shimmerAt(HOURS.Midday, preset)).toBe(1);
	});
});
