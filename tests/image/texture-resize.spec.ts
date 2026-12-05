// The browser's resize for a progressive first map against the GPU's own level 1 of the same
// image. An sRGB cutout shows the known difference: at its soft edge the two filters handle the
// encoded colour differently. WebGL2 measures up to 61/255 at that edge (mean 4.8); WebGPU
// measures 3 (mean 0.5). A linear normal map shows the same filtering without that conversion,
// and agrees to 5 on both paths. The test states the largest and mean difference it allows.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface ResizeResult {
	error?: string;
	frame: number;
	report?: { frame: number; heldBack: number[]; uploaded: boolean[] };
	/** The sRGB cutout's largest and mean colour difference, from 0 to 255. */
	cutout: { max: number; mean: number };
	/** The linear normal map's largest and mean colour difference, from 0 to 255. */
	normal: { max: number; mean: number };
}

/** The largest difference allowed for the sRGB cutout, whose soft edge filters in another space. */
const SRGB_MAX = 64;
/** The largest mean difference allowed for the sRGB cutout. */
const SRGB_MEAN = 6;
/** The largest difference allowed for the linear normal map, which both filter in one space. */
const LINEAR_MAX = 8;
/** The largest mean difference allowed for the linear normal map. */
const LINEAR_MEAN = 2;

for (const gpu of ['webgpu', 'webgl2'] as const) {
	test(`a progressive first map matches the GPU's level 1, on ${gpu}`, async ({ page }) => {
		test.setTimeout(120_000);
		await page.goto(`texture-resize.html?gpu=${gpu}`);
		const result = await pageResult<ResizeResult>(page, 60_000);
		expect(result.error).toBeUndefined();
		// The progressive first maps still hold their top level when the frame is captured.
		expect(result.report?.heldBack).toEqual([1, 1]);
		expect(result.report?.uploaded).toEqual([true, true, true, true]);
		console.log(
			`resize against level 1 on ${gpu}: sRGB cutout max ${result.cutout.max}, mean ${result.cutout.mean}; linear normal max ${result.normal.max}, mean ${result.normal.mean}`,
		);
		expect(result.cutout.max).toBeLessThanOrEqual(SRGB_MAX);
		expect(result.cutout.mean).toBeLessThanOrEqual(SRGB_MEAN);
		expect(result.normal.max).toBeLessThanOrEqual(LINEAR_MAX);
		expect(result.normal.mean).toBeLessThanOrEqual(LINEAR_MEAN);
	});
}
