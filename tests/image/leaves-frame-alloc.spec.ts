// The settling leaves' frame path allocates nothing. A page runs the update that a frame calls in a
// loop of its own, on the page's own thread, while the engine is paused so no sketch frame runs
// beside it. Chrome's heap profiler samples long runs of the loop once Chrome has optimized it
// (tests/lib/allocations.ts), and finds no allocation in the add-on's own code.
import { expect, type Page, test } from '@playwright/test';
import { allocatingPlaces, placesByFrame } from '../lib/allocations.ts';
import { ALONE } from '../lib/alone.ts';
import { pageResult } from '../lib/page-result.ts';

/**
 * The add-on's own code, and the loop that calls it: where the browser inlines a call, the profiler
 * charges the call's objects to the caller.
 */
const COUNTED =
	/\/packages\/particles\/src\/|\/tests\/pages\/sketches\/leaves-frame-loop-sketch\.ts/;

/** Opens the page, whose loop is a function there, as the page runs the sketch on its own thread. */
async function openLoop(page: Page): Promise<void> {
	await page.goto('leaves-frame-loop.html?threads=off');
	const result = await pageResult<{ loop?: string }>(page, 120_000);
	expect(result.loop).toBe('function');
}

test('the settling leaves’ frame path allocates nothing', ALONE, async ({ page }) => {
	await openLoop(page);
	const runLoop = (iterations: number, runs: number) =>
		page.evaluate(
			({ iterations, runs }) => {
				const scope = globalThis as { __null3dLeavesFrameLoop?: (iterations: number) => void };
				for (let run = 0; run < runs; run++) scope.__null3dLeavesFrameLoop?.(iterations);
			},
			{ iterations, runs },
		);
	const plan = {
		warmUpRuns: 40,
		warmUpIterations: 1_000,
		sampledIterations: 20_000,
		counted: COUNTED,
		pauseEngine: true,
	};
	expect(await allocatingPlaces(page, plan, runLoop)).toEqual([]);
});

test('the settling leaves’ frames allocate nothing one at a time', ALONE, async ({ page }) => {
	await openLoop(page);
	expect(await placesByFrame(page, '__null3dLeavesFrameLoop', COUNTED)).toEqual([]);
});
