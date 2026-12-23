// What local exposure leaves alone: the light that bloom and the automatic exposure's meter read, and
// the picture once it is off again.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Result {
	error?: string;
	/** The light of bloom's glow on the black panel, in levels of a channel. */
	glow: number;
	/** How much local exposure changed the panel and the dark wall, in levels of a channel. */
	panel: number;
	wall: number;
	/** How much the picture differed from the first one once local exposure was off again. */
	off: number;
}

/** A software renderer draws a few frames in a second. */
const TIMEOUT_MS = 170_000;

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	test(`bloom and automatic exposure read the uncorrected light on ${gpu}`, async ({ page }) => {
		test.setTimeout(TIMEOUT_MS + 10_000);
		await page.goto(`local-exposure.html?preset=high&gpu=${gpu}`);
		const result = await pageResult<Result>(page, TIMEOUT_MS);
		expect(result.error).toBeUndefined();
		expect(result.glow, 'the glow on the black panel').toBeGreaterThan(2);
		expect(result.wall, 'the change of the dark wall').toBeGreaterThan(5);
		expect(result.panel, 'the change of the glow').toBeLessThan(0.05);
		expect(result.off, 'the change once local exposure is off again').toBe(0);
	});
