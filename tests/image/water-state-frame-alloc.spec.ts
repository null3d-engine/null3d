// The water state grid's frame path allocates nothing while a page pushes it and updates the
// water. The page runs what a frame calls in a loop of its own, on the page's own thread, while
// the engine is paused so no sketch frame runs beside it. Chrome's heap profiler samples many
// frames, called one at a time, once Chrome has optimized them (tests/lib/allocations.ts).
import { expect, test } from '@playwright/test';
import { placesByFrame } from '../lib/allocations.ts';
import { ALONE } from '../lib/alone.ts';
import { pageResult } from '../lib/page-result.ts';

/** The add-on's own code, and the loop that calls it. */
const COUNTED =
	/\/packages\/water\/src\/|\/tests\/pages\/sketches\/water-state-frame-loop-sketch\.ts/;

test(
	'the water state grid’s frames allocate nothing while a page pushes it',
	ALONE,
	async ({ page }) => {
		await page.goto('water-state-frame-loop.html?threads=off');
		const result = await pageResult<{ loop?: string }>(page, 120_000);
		expect(result.loop).toBe('function');
		expect(await placesByFrame(page, '__null3dWaterStateFrameLoop', COUNTED)).toEqual([]);
	},
);
