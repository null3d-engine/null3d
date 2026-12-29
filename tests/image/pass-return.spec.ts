// A full-screen pass and a custom effect go and come back with the same shader, on each GPU path. So
// does an effect that the engine joins with another one, in a group or in its last pass.
// The engine frees the shader program of one that goes, so one that comes back needs a new program.
// Each time that it shows, the picture must be the same as the first time. A sky layer that stays keeps
// its program when a material is destroyed.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface ReturnResult {
	error?: string;
	seen: { with: number; without: number };
	odd: number;
	differs: boolean;
	pipelines?: number;
}

for (const gpu of ['webgpu', 'webgl2'] as const) {
	for (const kind of ['pass', 'effect', 'group', 'fold'] as const)
		test(`the ${kind} that comes back draws as it did before, on ${gpu}`, async ({ page }) => {
			test.setTimeout(240_000);
			await page.goto(`pass-return.html?gpu=${gpu}&kind=${kind}`);
			const result = await pageResult<ReturnResult>(page, 180_000);
			expect(result.error).toBeUndefined();
			expect(result.seen).toEqual({ with: 3, without: 4 });
			expect(result.differs).toBe(true);
			expect(result.odd).toBe(0);
		});

	test(`a sky layer keeps its program when a material goes, on ${gpu}`, async ({ page }) => {
		test.setTimeout(240_000);
		await page.goto(`pass-return.html?gpu=${gpu}&kind=layer`);
		const result = await pageResult<ReturnResult>(page, 180_000);
		expect(result.error).toBeUndefined();
		expect(result.odd).toBe(0);
		expect(result.pipelines).toBe(0);
	});
}
