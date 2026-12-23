// Motion blur of a thing that the camera carries. It keeps its place in the image, so it stays sharp
// in each picture, also with its origin at the camera's eye.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Result {
	error?: string;
	/** The contrast of the sharpest picture, in levels of a channel. */
	contrast: number;
	/** The most that a picture differed from the sharpest one, in levels of a channel on average. */
	change: number;
	pictures: number;
}

/** The sway moves the stripes by a part of a pixel. A smear changes them by many times this. */
const MOST_CHANGE = 3;
/** The least contrast of stripes that show. */
const LEAST_CONTRAST = 30;
/** A software renderer draws a few frames in a second. */
const TIMEOUT_MS = 170_000;

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	test(`a weapon with its origin at the eye stays sharp on ${gpu}`, async ({ page }) => {
		test.setTimeout(TIMEOUT_MS + 10_000);
		await page.goto(`motion-blur-weapon.html?preset=high&gpu=${gpu}`);
		const result = await pageResult<Result>(page, TIMEOUT_MS);
		expect(result.error).toBeUndefined();
		expect(result.pictures).toBeGreaterThanOrEqual(30);
		expect(result.contrast, 'the contrast of the stripes').toBeGreaterThan(LEAST_CONTRAST);
		expect(result.change, 'the most that the stripes changed').toBeLessThan(MOST_CHANGE);
	});
