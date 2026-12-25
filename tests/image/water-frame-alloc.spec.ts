// The water add-on's frame path allocates nothing. A page runs the two updates that a frame calls in
// a loop of its own, on the page's own thread, while the engine is paused so no sketch frame runs
// beside it. A wind blows over the water, whose height the add-on asks for in each frame. Chrome's
// heap profiler samples long runs of the loop once Chrome has optimized it
// (tests/lib/allocations.ts), and finds no allocation in the two add-ons' own code.
//
// The page calls the current `update(air, caustics)`. To run this test against the code before the
// fix, copy these three files to that checkout and change the sketch's two calls to
// `underwater.update(time.now, air, caustics)`, the old signature. The old code then fails the test
// with five places, about 109 bytes an iteration.
import { expect, test } from '@playwright/test';
import { allocatingPlaces } from '../lib/allocations.ts';
import { ALONE } from '../lib/alone.ts';
import { pageResult } from '../lib/page-result.ts';

test('the water add-on’s frame path allocates nothing', ALONE, async ({ page }) => {
	await page.goto('water-frame-loop.html?threads=off');
	// The page runs the sketch on its own thread, so the loop is a function there.
	const result = await pageResult<{ loop?: string }>(page, 120_000);
	expect(result.loop).toBe('function');
	const runLoop = (iterations: number, runs: number) =>
		page.evaluate(
			({ iterations, runs }) => {
				const scope = globalThis as {
					__null3dWaterFrameLoop?: (iterations: number) => void;
					__null3dWaterSetTime?: (now: number) => void;
				};
				// A fractional sketch time, as the frame clock gives a running view.
				scope.__null3dWaterSetTime?.(2.375);
				for (let run = 0; run < runs; run++) scope.__null3dWaterFrameLoop?.(iterations);
			},
			{ iterations, runs },
		);
	const plan = {
		warmUpRuns: 40,
		warmUpIterations: 1_000,
		sampledIterations: 20_000,
		// The two add-ons' own frame code, and the loop that calls it: where the browser inlines a
		// call, the profiler charges the call's objects to the caller, whichever of them that is.
		counted:
			/\/packages\/(?:water|wind)\/src\/|\/tests\/pages\/sketches\/water-frame-loop-sketch\.ts/,
		pauseEngine: true,
	};
	expect(await allocatingPlaces(page, plan, runLoop)).toEqual([]);
});
