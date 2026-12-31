// The heat shimmer's frame path allocates nothing. A page runs the update that a frame calls in a
// loop of its own, on the page's own thread, while the engine is paused so no sketch frame runs
// beside it. Chrome's heap profiler samples long runs of the loop once Chrome has optimized it
// (tests/lib/allocations.ts), and finds no allocation in the add-on's own code.
import { expect, test } from '@playwright/test';
import { allocatingPlaces } from '../lib/allocations.ts';
import { ALONE } from '../lib/alone.ts';
import { pageResult } from '../lib/page-result.ts';

/** The longest wait for the page's first frame, on a slow software GPU. */
const PAGE_MS = 120_000;

test('the heat shimmer’s frame path allocates nothing', ALONE, async ({ page }) => {
	// The page's first frame, and as long again for the warm-up and the samples.
	test.setTimeout(PAGE_MS * 2);
	// The path that the loop checks never reaches the GPU, and WebGL2 starts fastest.
	await page.goto('heat-frame-loop.html?threads=off&gpu=webgl2');
	// The page runs the sketch on its own thread, so the loop is a function there.
	const result = await pageResult<{ loop?: string }>(page, PAGE_MS);
	expect(result.loop).toBe('function');
	const runLoop = (iterations: number, runs: number) =>
		page.evaluate(
			({ iterations, runs }) => {
				const scope = globalThis as { __null3dHeatFrameLoop?: (iterations: number) => void };
				for (let run = 0; run < runs; run++) scope.__null3dHeatFrameLoop?.(iterations);
			},
			{ iterations, runs },
		);
	const plan = {
		warmUpRuns: 40,
		warmUpIterations: 1_000,
		sampledIterations: 20_000,
		// Where the browser inlines a call, the profiler charges the call's objects to the caller, so
		// the loop counts too.
		counted: /\/packages\/particles\/src\/|\/tests\/pages\/sketches\/heat-frame-loop-sketch\.ts/,
		pauseEngine: true,
	};
	expect(await allocatingPlaces(page, plan, runLoop)).toEqual([]);
});
