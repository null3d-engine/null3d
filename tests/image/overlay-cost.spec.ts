// What an overlay costs at the screen's full pixel ratio, and what the full-size canvas costs without
// one, on each GPU path: the effect cost page's overlay scene, timed off and on in turns
// (tests/pages/effect-cost.ts). The overlay draws 1,000 letters and 20 panels that cover half the
// canvas. The canvas pair draws the same pixels of the scene on a canvas of half the width and height,
// and on the whole one. It runs only with NULL3D_OVERLAY_COST set, in a quiet window on a computer
// with a GPU of its own: NULL3D_OVERLAY_COST=1 bun run test:browser -- overlay-cost.spec.ts.
// Each test waits for a quiet computer, within a time limit, and prints the load beside its
// figures (tests/lib/effect-cost.ts).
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

test.use({ ...TIMING_BROWSER, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

/** The pairs to time: the overlay over a scene at the whole size and at half, and the canvas. */
const PAIRS = [
	['overlay', 1],
	['overlay', 0.5],
	['canvas', 0.5],
] as const;

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	for (const [effect, scale] of PAIRS)
		test(`${effect} on ${gpu} at scale ${scale}, timed off and on`, async ({ page }) => {
			test.skip(!process.env.NULL3D_OVERLAY_COST, 'set NULL3D_OVERLAY_COST to time the overlay');
			test.setTimeout(costTimeout(300_000));
			const loadBefore = await waitForQuiet();
			await page.goto(
				`effect-cost.html?effect=${effect}&gpu=${gpu}&scale=${scale}&antialias=fxaa&rounds=6`,
			);
			const result = await pageResult<CostResult>(page, 200_000);
			expect(result.error).toBeUndefined();
			const rounds = (ms: number[] | undefined) => (ms ?? []).map((v) => v.toFixed(3)).join(' ');
			console.log(
				[
					`OVERLAYCOST ${effect} ${result.tier} at scale ${scale}, load ${loadBefore} before and ${loadNow()} after`,
					sideLine('off', result.off, 3, true),
					sideLine('on', result.on, 3, true),
					`rounds off: ${rounds(result.off.gpuRoundsMs)}; on: ${rounds(result.on.gpuRoundsMs)}`,
				].join('\n'),
			);
			expect(result.failures).toEqual([]);
		});
