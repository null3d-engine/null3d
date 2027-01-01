import { describe, expect, test } from 'bun:test';
import { coverCells } from './ground-cover';
import { createHeightfield } from './heightfield';

describe('the lowest heights of the ground', () => {
	test('each cell holds the lowest of all the samples that it touches', () => {
		// More faces than cells, in a number that the cells do not divide.
		for (const resolution of [2, 33, 513, 514, 700, 1025]) {
			const field = createHeightfield({
				size: 1000,
				resolution,
				height: (x, z) => 40 * Math.sin(x * 0.051) + 25 * Math.cos(z * 0.073 + x * 0.011),
			});
			const { cells, lows } = coverCells(field);
			expect(cells).toBe(Math.min(resolution - 1, 512));
			let over = 0;
			let slack = 0;
			for (let at = 0; at < 20000; at++) {
				const [u, v] = [(at * 0.618034) % 1, (at * 0.754878) % 1];
				const low = lows[Math.floor(v * cells) * cells + Math.floor(u * cells)] as number;
				const height = field.heightAt((u - 0.5) * 1000, (v - 0.5) * 1000);
				if (low > height + 1e-4) over++;
				slack = Math.max(slack, height - low);
			}
			expect(over).toBe(0);
			// The heights stay near the ground's own where the cells are small.
			if (cells >= 512) expect(slack).toBeLessThan(18);
		}
	});
});
