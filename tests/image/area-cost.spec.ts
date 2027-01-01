// What four area lights cost each frame over the light scenes' floor on WebGPU at High and
// Medium: the effect cost page's area case, timed with the lights off and on in turns, once for
// rectangle lights and once for tube lights. It prints the medians for D-547. It runs only with
// NULL3D_AREA_COST set, in a quiet window on a computer with a GPU of its own:
// NULL3D_AREA_COST=1 bun run test:browser -- area-cost.spec.ts.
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

for (const kind of ['rect', 'tube'] as const)
	for (const preset of ['high', 'medium'] as const)
		test(`four ${kind} area lights on webgpu at ${preset}`, async ({ page }) => {
			test.skip(!process.env.NULL3D_AREA_COST, 'set NULL3D_AREA_COST to time the area lights');
			test.setTimeout(costTimeout(600_000));
			const loadBefore = await waitForQuiet();
			await page.setViewportSize({ width: 1600, height: 900 });
			await page.goto(
				`effect-cost.html?effect=area&gpu=webgpu&preset=${preset}&kind=${kind}&count=4&scale=1&rounds=4&warm-up=4`,
			);
			const result = await pageResult<CostResult>(page, 200_000);
			expect(result.error).toBeUndefined();
			const added =
				result.on.gpuMs !== null && result.off.gpuMs !== null
					? `${(result.on.gpuMs - result.off.gpuMs).toFixed(3)} ms GPU`
					: 'no GPU timer';
			console.log(
				[
					`AREACOST ${result.tier} webgpu ${kind} ${preset}, load ${loadBefore} before and ${loadNow()} after`,
					sideLine('lights off', result.off, 3),
					sideLine('lights on', result.on, 3),
					`four area lights: ${added}`,
				].join('\n'),
			);
			expect(result.failures).toEqual([]);
		});
