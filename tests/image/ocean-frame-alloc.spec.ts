// The ocean's frame path allocates nothing while a page reads the sea's height. The page runs what a
// frame calls in a loop of its own, on the page's own thread, while the engine is paused so no
// sketch frame runs beside it. Chrome's heap profiler samples many frames, called one at a time,
// once Chrome has optimized them (tests/lib/allocations.ts).
import { expect, test } from '@playwright/test';
import { placesByFrame } from '../lib/allocations.ts';
import { ALONE } from '../lib/alone.ts';
import { pageResult } from '../lib/page-result.ts';

/**
 * The add-on's own code, and the loop that calls it: where the browser inlines a call, the profiler
 * charges the call's objects to the caller.
 */
const COUNTED = /\/packages\/water\/src\/|\/tests\/pages\/sketches\/ocean-frame-loop-sketch\.ts/;

test(
	'the ocean’s frames allocate nothing while a page reads its height',
	ALONE,
	async ({ page }) => {
		await page.goto('ocean-frame-loop.html?threads=off');
		const result = await pageResult<{ loop?: string }>(page, 120_000);
		expect(result.loop).toBe('function');
		expect(await placesByFrame(page, '__null3dOceanFrameLoop', COUNTED)).toEqual([]);
	},
);
