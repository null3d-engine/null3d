// Capsule shadows' per-frame update allocates nothing. The page runs the update in a loop of its
// own on the page's own thread, while the engine is paused so no sketch frame runs beside it.
// Chrome's heap profiler samples many frames, called one at a time, once Chrome has optimized
// them (tests/lib/allocations.ts), and finds no allocation in the scene's update.
import { expect, test } from '@playwright/test';
import { placesByFrame } from '../lib/allocations.ts';
import { ALONE } from '../lib/alone.ts';
import { pageResult } from '../lib/page-result.ts';

const COUNTED = /\/packages\/engine\/src\/scene\/scene\.ts/;

test('capsule shadows’ update allocates nothing in a frame', ALONE, async ({ page }) => {
	// The page's start, then the samples.
	test.setTimeout(120_000);
	await page.goto('capsule-frame-loop.html?gpu=webgl2&threads=off');
	const result = await pageResult<{ loops?: string[] }>(page, 60_000);
	expect(result.loops).toContain('__null3dCapsuleFrameLoop');
	expect(await placesByFrame(page, '__null3dCapsuleFrameLoop', COUNTED)).toEqual([]);
});
