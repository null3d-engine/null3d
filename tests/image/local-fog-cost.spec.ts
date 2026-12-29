// What local fog volumes cost, on each GPU path and preset case, timed with the volumes off and on
// in turns on the scene of tests/pages/local-fog-cost.ts. It prints each side's medians for D-546.
// It runs only with NULL3D_LOCAL_FOG_COST set, in a quiet window on a computer with a GPU of its
// own: NULL3D_LOCAL_FOG_COST=1 bun run test:browser -- local-fog-cost.spec.ts.
// NULL3D_LOCAL_FOG_COST_CASES overrides the cases, each as gpu,slices,count,noise,cover, separated
// by semicolons.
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

const CASES = (
	process.env.NULL3D_LOCAL_FOG_COST_CASES ??
	'webgpu,64,8,1,full;webgpu,64,8,0,full;webgpu,64,1,1,full;webgpu,64,8,1,small;webgpu,32,8,1,full;compat,64,8,1,full;webgl2,64,8,1,full'
)
	.split(';')
	.map((line) => line.split(','));

for (const [gpu = 'webgpu', slices = '64', count = '8', noise = '1', cover = 'full'] of CASES)
	test(`local fog volumes on ${gpu}, ${slices} slices, ${count} boxes of noise ${noise}, ${cover}`, async ({
		page,
	}) => {
		test.skip(
			!process.env.NULL3D_LOCAL_FOG_COST,
			'set NULL3D_LOCAL_FOG_COST to time local fog volumes',
		);
		test.setTimeout(costTimeout(300_000));
		const loadBefore = await waitForQuiet();
		await page.setViewportSize({ width: 1920, height: 1080 });
		await page.goto(
			`local-fog-cost.html?gpu=${gpu}&slices=${slices}&count=${count}&noise=${noise}&cover=${cover}`,
		);
		const result = await pageResult<CostResult>(page, 200_000);
		expect(result.error).toBeUndefined();
		console.log(
			[
				`LOCALFOGCOST ${gpu} ${slices} slices, ${count} boxes, noise ${noise}, ${cover}, load ${loadBefore} before and ${loadNow()} after`,
				sideLine('off', result.off, 3),
				sideLine('on', result.on, 3),
			].join('\n'),
		);
		expect(result.failures).toEqual([]);
	});
