// What fog in the sky's colour costs on each GPU path, timed with the air's aerial perspective on
// and off in alternating rounds on one scene. Runs only with NULL3D_FOG_SKY_COST set, in a quiet
// window on a computer with a GPU of its own:
// NULL3D_FOG_SKY_COST=1 bun run test:browser -- fog-sky-cost.spec.ts --workers=1.
import { expect, test } from '@playwright/test';
import {
	type CostResult,
	costTimeout,
	loadNow,
	sideLine,
	waitForQuiet,
} from '../lib/effect-cost.ts';
import { pageResult } from '../lib/page-result.ts';
import { TIMING_BROWSER } from '../lib/timing-browser.ts';

test.use(TIMING_BROWSER);

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	test(`fog in the sky's colour on ${gpu}, timed flat and sky-coloured`, async ({ page }) => {
		test.skip(!process.env.NULL3D_FOG_SKY_COST, 'set NULL3D_FOG_SKY_COST to time the sky colour');
		test.setTimeout(costTimeout(300_000));
		const loadBefore = await waitForQuiet();
		await page.setViewportSize({ width: 1920, height: 1080 });
		await page.goto(`fog-sky-cost.html?gpu=${gpu}&rounds=8&seconds=1&warm-up=4`);
		const result = await pageResult<CostResult>(page, 200_000);
		expect(result.error).toBeUndefined();
		console.log(
			[
				`FOGSKYCOST ${result.tier} load ${loadBefore} before and ${loadNow()} after`,
				sideLine('off', result.off, 3),
				sideLine('on', result.on, 3),
				`off threads: ${JSON.stringify(result.off.threads ?? {})}`,
				`on threads: ${JSON.stringify(result.on.threads ?? {})}`,
			].join('\n'),
		);
		expect(result.failures).toEqual([]);
	});
