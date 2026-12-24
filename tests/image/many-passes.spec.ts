// A scene that adds every scene pass that the engine accepts, each of a size of its own, draws on
// every GPU path. Passes of different sizes share no texture, so the frame then takes the most
// textures that scene passes can ask for.
import { expect, test } from '@playwright/test';
import { watchGpuFaults } from '../lib/gpu-faults.ts';
import { LEVELS, passLevels } from '../lib/many-passes.ts';
import { pageResult } from '../lib/page-result.ts';

for (const [tier, query] of [
	['webgpu', 'gpu=webgpu'],
	['webgpu-compat', 'gpu=compat'],
	['webgl2', 'gpu=webgl2'],
] as const)
	test(`every scene pass that a scene can add shows its own color on ${tier}`, async ({ page }) => {
		const faults = watchGpuFaults(page);
		await page.goto(`many-passes.html?${query}`);
		const result = await pageResult<{ tier: string; colors: number[][]; error?: string }>(
			page,
			60_000,
		);
		expect(result.error).toBeUndefined();
		expect(result.tier).toBe(tier);
		// The 8-bit path changes a color on its way through a pass's texture, so the test compares
		// planes: one with a higher level of a channel shows more of it than each one with a lower.
		for (const channel of [0, 1, 2] as const) {
			const shown = LEVELS.map((_, level) =>
				result.colors
					.filter((_, k) => passLevels(k)[channel] === level)
					.map((color) => color[channel] as number),
			).filter((values) => values.length > 0);
			for (let level = 1; level < shown.length; level++)
				expect(
					Math.min(...(shown[level] as number[])),
					`channel ${channel}, level ${level}`,
				).toBeGreaterThan(Math.max(...(shown[level - 1] as number[])) + 20);
		}
		expect(faults).toEqual([]);
	});
