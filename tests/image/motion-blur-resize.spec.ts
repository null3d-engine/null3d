// Motion blur while the canvas changes its shape. A still scene has no streaks, so a resize must not
// smear any of the pictures that it shows.
import { expect, test } from '@playwright/test';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';

interface Shape {
	width: number;
	/** The most that a picture differed from the settled one, in levels of a channel on average. */
	change: number;
	pictures: number;
}

/**
 * The most that a picture may differ from the settled one. The first picture of a new size differs a
 * little with the blur off too, and a streak across the scene by several times this.
 */
const MOST_CHANGE = 2;

/** A software renderer makes the targets of each new size in a second or two. */
const TIMEOUT_MS = 170_000;

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	test(`a resize of a still scene draws no streaks on ${gpu}`, async ({ page }) => {
		test.setTimeout(TIMEOUT_MS + 10_000);
		await page.goto(
			`motion-blur-resize.html?preset=high&gpu=${gpu}${SOFTWARE_GPU ? '&light' : ''}`,
		);
		const result = await pageResult<{ error?: string; shapes?: Shape[] }>(page, TIMEOUT_MS);
		expect(result.error).toBeUndefined();
		for (const { width, change, pictures } of result.shapes ?? []) {
			expect(pictures, `pictures read at ${width} pixels`).toBeGreaterThan(0);
			expect(change, `the change after a resize to ${width} pixels`).toBeLessThan(MOST_CHANGE);
		}
		expect(result.shapes).toHaveLength(2);
	});
