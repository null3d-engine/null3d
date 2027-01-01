// What hex tiling costs, on each GPU path and preset: the wall of tests/pages/sketches/hex-cost-sketch.ts,
// timed with hex tiling off and on in alternating rounds on one material. The wall fills the view at
// a fixed render scale with the frame-budget governor off. It runs only with NULL3D_HEX_COST set, in
// a quiet window on a computer with a GPU of its own:
// NULL3D_HEX_COST=1 NULL3D_HEX_PRESETS=high bun run test:browser -- hex-cost.spec.ts --workers=1.
import { expect, test } from '@playwright/test';
import {
	type CostResult,
	costTimeout,
	loadNow,
	type Side,
	sideLine,
	waitForQuiet,
} from '../lib/effect-cost.ts';
import { pageResult } from '../lib/page-result.ts';
import { TIMING_BROWSER } from '../lib/timing-browser.ts';

test.use(TIMING_BROWSER);
const presets = (process.env.NULL3D_HEX_PRESETS ?? 'low,medium,high,ultra').split(',');
const ROUNDS = 8;
const SECONDS = 1;
const WARM_UP = 4;
/** The maps of the timed wall: four surface maps, or the anisotropy map alone. */
const maps = process.env.NULL3D_HEX_MAPS ?? 'four';

/** The parts of a frame with their GPU time, where the device times its passes. */
function passesLine(side: Side): string {
	return (
		(side.passes ?? [])
			.map((pass) => `${pass.name} ${pass.ms === null ? 'none' : pass.ms.toFixed(3)}`)
			.join(', ') || 'none'
	);
}

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	for (const preset of presets)
		test(`hex tiling on ${gpu} at ${preset} with ${maps} maps, timed off and on`, async ({
			page,
		}) => {
			test.skip(!process.env.NULL3D_HEX_COST, 'set NULL3D_HEX_COST to time hex tiling');
			test.setTimeout(costTimeout(300_000));
			const loadBefore = await waitForQuiet();
			await page.setViewportSize({ width: 1920, height: 1080 });
			await page.goto(
				`hex-cost.html?gpu=${gpu}&preset=${preset}&maps=${maps}&rounds=${ROUNDS}&seconds=${SECONDS}&warm-up=${WARM_UP}`,
			);
			const result = await pageResult<CostResult & { buffer: [number, number] }>(page, 200_000);
			expect(result.error).toBeUndefined();
			console.log(
				[
					`HEXCOST ${result.tier} at ${preset}, ${maps}, ${result.buffer[0]} by ${result.buffer[1]} pixels, load ${loadBefore} before and ${loadNow()} after`,
					sideLine('off', result.off, 3),
					sideLine('on', result.on, 3),
					`off passes: ${passesLine(result.off)}`,
					`on passes: ${passesLine(result.on)}`,
				].join('\n'),
			);
			expect(result.failures).toEqual([]);
		});
