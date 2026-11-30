// A batch whose rows sit behind the camera, drawn in front of it by a vertex offset, with its
// culling turned off and on in turn in every frame of play: each frame must follow the call that
// the frame itself made, before the engine drew it, on every GPU path.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Result {
	error?: string;
	capabilities: { tier: string };
	/** The share of the first frame's pixels that shows the batch, which culling keeps out of view. */
	before: number;
	/** The share of the first frame's pixels that is not black. */
	beforeLit: number;
	/** Each drawn frame after the sketch began, with the share of pixels that shows the batch. */
	frames: { frame: number; red: number; lit: number }[];
	failures: string[];
}

/** Each GPU path's switch, and the tier that the engine reports for it. */
const PATHS = [
	{ path: 'webgpu', tier: 'webgpu' },
	{ path: 'compat', tier: 'webgpu-compat' },
	{ path: 'webgl2', tier: 'webgl2' },
] as const;

for (const gpu of PATHS)
	test(`a batch draws in the frame that changes its culling, on ${gpu.path}`, async ({ page }) => {
		test.setTimeout(120_000);
		await page.goto(`batch-uncull.html?gpu=${gpu.path}`);
		const result = await pageResult<Result>(page, 60_000);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.capabilities.tier).toBe(gpu.tier);
		// Behind the camera, the rows lie outside every frustum, so the frame before the sketch
		// turns culling off draws none of them.
		expect(result.beforeLit).toBe(0);
		expect(result.before).toBe(0);
		// The sketch turns culling off in each even frame, before the engine draws it, and on in
		// each odd one, so a frame shows the rows exactly when it is even. A change that waits for
		// a later table rebuild leaves every one of these frames without the rows.
		const even = result.frames.filter(({ frame }) => frame % 2 === 0);
		const odd = result.frames.filter(({ frame }) => frame % 2 === 1);
		expect(even.length).toBeGreaterThanOrEqual(3);
		expect(odd.length).toBeGreaterThanOrEqual(3);
		for (const { frame, red } of even)
			expect(red, `frame ${frame} draws the unculled batch`).toBeGreaterThan(0.005);
		for (const { frame, red } of odd) expect(red, `frame ${frame} culls the batch again`).toBe(0);
	});
