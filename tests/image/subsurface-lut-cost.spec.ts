// What the lookup form of light under the surface costs on the phone-class tiers, against the
// blur and against a plain surface: the lookup test scene timed with the lookup and the blur on
// and off in turns (tests/pages/effect-cost.ts). It runs only with NULL3D_SUBSURFACE_LUT_COST set,
// in a quiet window on a computer with a GPU of its own:
// NULL3D_SUBSURFACE_LUT_COST=1 bun run test:browser -- subsurface-lut-cost.spec.ts.
// Each test waits for a quiet computer and prints the load beside its figures
// (tests/lib/effect-cost.ts).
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

/** Each case: GPU path, preset, blur taps, whether the off side draws the lookup. */
const CASES = [
	...(['webgpu', 'webgl2'] as const).flatMap((gpu) =>
		(['low', 'medium'] as const).flatMap((preset) => [
			[gpu, preset, 0, false, 'lookup'],
			[gpu, preset, 17, false, 'blur'],
			[gpu, preset, 17, true, 'blur-lookup'],
		]),
	),
	['compat', 'medium', 0, false, 'lookup'],
	['compat', 'medium', 17, false, 'blur'],
] as const;

for (const [gpu, preset, taps, offLookup, name] of CASES)
	test(`subsurface ${name} on ${gpu} at ${preset}, timed off and on`, async ({ page }) => {
		test.skip(
			!process.env.NULL3D_SUBSURFACE_LUT_COST,
			'set NULL3D_SUBSURFACE_LUT_COST to time the subsurface lookup',
		);
		test.setTimeout(costTimeout(300_000));
		const loadBefore = await waitForQuiet();
		await page.setViewportSize({ width: 1920, height: 1080 });
		await page.goto(
			`effect-cost.html?effect=subsurface-lut&gpu=${gpu}&preset=${preset}&taps=${taps}&scale=1&fixed${offLookup ? '&look=lookup' : ''}`,
		);
		const result = await pageResult<CostResult>(page, 200_000);
		expect(result.error).toBeUndefined();
		console.log(
			[
				`SUBSURFACECOST ${result.tier} ${preset} ${name}, load ${loadBefore} before and ${loadNow()} after`,
				sideLine('off', result.off, 3),
				sideLine('on', result.on, 3),
			].join('\n'),
		);
		expect(result.failures).toEqual([]);
	});
