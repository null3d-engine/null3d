// An environment from pixels lights a scene as an OpenEXR file of the same pixels does, on each GPU
// path: `assets.environmentFromData` against `assets.loadEnvironment`. The file holds 32-bit floats,
// so both give the engine the same light, and the frames must match with no reference picture. The
// mirrored pixels show that the comparison sees which way round the image lies.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Difference {
	mean: number;
	max: number;
}

interface Outcome {
	error?: string;
	tier: string;
	failures: string[];
	pixels: Difference;
	four: Difference;
	mirrored: Difference;
}

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`an environment from pixels lights a scene as a file of them does, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		await page.goto(`environment-data.html?gpu=${gpu}&tier=off`);
		const result = await pageResult<Outcome>(page, 150_000);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.tier).toBe(gpu);
		expect(result.mirrored.mean).toBeGreaterThan(5);
		expect(result.pixels.max).toBeLessThanOrEqual(1);
		expect(result.four.max).toBeLessThanOrEqual(1);
		console.log(
			`${gpu}: largest step ${result.pixels.max} with three numbers per pixel and ${result.four.max} with four; mirrored, a mean of ${result.mirrored.mean.toFixed(1)}`,
		);
	});
