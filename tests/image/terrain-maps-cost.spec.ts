// What the terrain add-on's full material maps cost, on each GPU path at High and at Low: the ground
// of the terrain-maps-cost page, timed with a color map for each layer and with full maps in turns.
// It prints each side's medians. A GPU that waits for the display changes its clock with its load, so
// a heavier side can run at a higher clock and read a smaller time. The shadow and depth passes draw
// the same work on both sides, so their times show the two clocks: the last line gives the surface's
// own passes at one clock. It runs only with NULL3D_TERRAIN_MAPS_COST set, in a quiet window
// on a computer with a GPU of its own:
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

test.use(TIMING_BROWSER);

/** The passes that draw the same work whichever surface the ground has. */
const SAME = /^(shadow|prepass)/;

/** The time of the passes that a test of their names picks, or null where the device times none. */
function passTime(side: Side, pick: (name: string) => boolean): number | null {
	const times = (side.passes ?? []).filter((pass) => pick(pass.name) && pass.ms !== null);
	return times.length > 0 ? times.reduce((sum, pass) => sum + (pass.ms as number), 0) : null;
}

/** The surface's passes on each side, with the second side's time brought to the first one's clock. */
function atOneClock(off: Side, on: Side): string {
	const same = [passTime(off, (name) => SAME.test(name)), passTime(on, (name) => SAME.test(name))];
	const drawn = [
		passTime(off, (name) => name === 'later passes'),
		passTime(on, (name) => name === 'later passes'),
	];
	if (!same[0] || !same[1] || !drawn[0] || !drawn[1]) return 'no pass times on this path';
	const clock = same[0] / same[1];
	const full = drawn[1] * clock;
	return `main and later passes at one clock: ${drawn[0].toFixed(2)} ms and ${full.toFixed(2)} ms (${(full - drawn[0]).toFixed(2)} ms more; clock ratio ${clock.toFixed(2)})`;
}

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	for (const preset of ['high', 'low'] as const)
		for (const parts of ['maps', 'full'] as const)
			test(`the terrain with ${parts === 'full' ? 'every map feature' : 'maps alone'}, timed on ${gpu} at ${preset}`, async ({
				page,
			}) => {
				test.skip(!process.env.NULL3D_TERRAIN_MAPS_COST, 'set NULL3D_TERRAIN_MAPS_COST to time it');
				test.setTimeout(costTimeout(600_000));
				const loadBefore = await waitForQuiet();
				await page.setViewportSize({ width: 1600, height: 900 });
				await page.goto(`terrain-maps-cost.html?gpu=${gpu}&preset=${preset}&with=${parts}`);
				const result = await pageResult<CostResult>(page, 200_000);
				expect(result.error).toBeUndefined();
				console.log(
					[
						`${result.tier} ${preset} ${parts}, load ${loadBefore} before and ${loadNow()} after`,
						sideLine('color maps', result.off, 2, true),
						sideLine('full maps', result.on, 2, true),
						atOneClock(result.off, result.on),
					].join('\n'),
				);
				expect(result.failures).toEqual([]);
			});
