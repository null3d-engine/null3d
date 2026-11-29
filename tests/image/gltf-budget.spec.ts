// A glTF file of two 4096 x 4096 PNG images, loaded under two budgets: 64 MiB refuses the second
// image with E1416, and 256 MiB decodes both. Each texture's estimate matches the measured
// allocation of its thirteen levels, and the scene's estimate is their sum.
import { expect, test } from '@playwright/test';
import { textureBytes } from '../lib/ktx2-checks.ts';
import { pageResult } from '../lib/page-result.ts';

interface Result {
	error?: string;
	recorded: {
		low: { code: string; message: string };
		textures: {
			width: number;
			height: number;
			format: string;
			decodedBytes: number;
			bytes: number;
		}[];
		decodedBytes: number;
	};
}

for (const gpu of ['webgpu', 'webgl2'] as const) {
	test(`a glTF file loads under a configured decode budget, on ${gpu}`, async ({ page }) => {
		test.setTimeout(150_000);
		await page.goto(`gltf-budget.html?gpu=${gpu}`);
		const result = await pageResult<Result>(page, 120_000);
		expect(result.error).toBeUndefined();
		const { low, textures: made, decodedBytes } = result.recorded;
		expect(low.code).toBe('E1416');
		expect(low.message).toContain('image 1');
		expect(made.map((t) => [t.width, t.height])).toEqual([
			[4096, 4096],
			[4096, 4096],
		]);
		const each = textureBytes('rgba8unorm', 4096, 4096, 13);
		for (const texture of made) {
			expect(texture.decodedBytes).toBe(each);
			// No level dropped: the measured allocation is the estimate.
			expect(texture.bytes).toBe(each);
		}
		expect(decodedBytes).toBe(each * 2);
	});
}
