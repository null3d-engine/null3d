// The demos' lanterns: their base shades the ground right under them, and their roof keeps the light
// off what stands above.
import { expect, test } from 'bun:test';
import { lanternLight } from './lantern-light';

test('a lantern shines to its sides and down, and its roof cuts the light off above', () => {
	const { pattern, peak } = lanternLight();
	expect(peak).toBe(1);
	const { data, width } = pattern;
	const at = (x: number, y: number) => data[(y * width + x) * 4] as number;
	const middle = width / 2;
	// The map's middle is straight down, its sides' middles are level, and its corners straight up.
	expect(at(middle, middle)).toBeCloseTo(0.4, 1);
	expect(at(width - 1, middle)).toBeGreaterThan(0.95);
	expect(at(0, 0)).toBeCloseTo(0.08, 3);
});
