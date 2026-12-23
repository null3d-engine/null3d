// What the terrain add-on's full material maps cost, on each GPU path at High and at Low: the ground
// of the terrain-maps-cost page, timed with a color map for each layer and with full maps in short
// turns, from the beach and from high above it. It prints each side's medians, and the difference
// between the least turns: other work on the GPU can only lengthen a turn, so the least one tells most.
//
// A GPU that waits for the display slows its clock while its load is light, and each side by an
// amount of its own. So the browser draws without that wait, and four times the pixels of a common
// window bring the difference above the timer's noise. It runs only with NULL3D_TERRAIN_MAPS_COST
// set, in a quiet window on a computer with a GPU of its own:
//   NULL3D_TERRAIN_MAPS_COST=1 bun run test:browser -- terrain-maps-cost.spec.ts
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

test.use({
	launchOptions: {
		...TIMING_BROWSER.launchOptions,
		args: [
			...(TIMING_BROWSER.launchOptions.args ?? []),
			'--disable-frame-rate-limit',
			'--disable-gpu-vsync',
		],
	},
});

/** The canvas's size in pixels, and how many times the pixels of a 1600 x 900 window it holds. */
const WINDOW = { width: 3200, height: 1800 };
const TIMES_THE_PIXELS = 4;

/** What full maps cost over color maps, from the least of each side's turns, in milliseconds. */
function difference(off: Side, on: Side): string {
	const least = (side: Side) => Math.min(...(side.gpuRoundsMs ?? []));
	const more = least(on) - least(off);
	if (!Number.isFinite(more)) return 'no GPU timer on this path';
	return `least turns: ${least(off).toFixed(2)} and ${least(on).toFixed(2)} ms, ${more.toFixed(2)} ms more, ${(more / TIMES_THE_PIXELS).toFixed(2)} ms at 1600 x 900`;
}

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	for (const preset of ['high', 'low'] as const)
		for (const view of ['beach', 'high'] as const)
			test(`the terrain with full maps, timed on ${gpu} at ${preset} from ${view === 'high' ? 'high above' : 'the beach'}`, async ({
				page,
			}) => {
				test.skip(!process.env.NULL3D_TERRAIN_MAPS_COST, 'set NULL3D_TERRAIN_MAPS_COST to time it');
				test.setTimeout(costTimeout(600_000));
				const loadBefore = await waitForQuiet();
				await page.setViewportSize(WINDOW);
				await page.goto(`terrain-maps-cost.html?gpu=${gpu}&preset=${preset}&view=${view}`);
				const result = await pageResult<CostResult>(page, 200_000);
				expect(result.error).toBeUndefined();
				console.log(
					[
						`${result.tier} ${preset} ${view}, load ${loadBefore} before and ${loadNow()} after`,
						sideLine('color maps', result.off, 2, true),
						sideLine('full maps', result.on, 2, true),
						difference(result.off, result.on),
					].join('\n'),
				);
				expect(result.failures).toEqual([]);
			});
