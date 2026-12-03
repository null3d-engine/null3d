// Frames that upload without drawing: while the setup's textures still upload, the sketch records
// frames that create and upload their resources and run none of their draws, so the uploads reach
// the GPU at the budget's pace. They run on every device unless ?load-frames=off stops them. The
// scene loads a 4096 map with a small per-frame upload budget beside two small maps. With the
// frames on, by default or through ?load-frames=on, the first frame that a page sees holds every
// map. With ?load-frames=off, the first drawn frame arrives while the large map still uploads, and
// residency comes later.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface LoadFramesResult {
	error?: string;
	firstFrameMs: number;
	residentMs: number;
	beforeMagenta: boolean[];
	afterMagenta: boolean[];
	lastPending: number | null;
}

/** Loads the residency scene with `query` and returns what its page reported. */
async function load(query: string, page: Page): Promise<LoadFramesResult> {
	await page.goto(`texture-residency.html?${query}`);
	const result = await pageResult<LoadFramesResult>(page, 120_000);
	expect(result.error).toBeUndefined();
	return result;
}

for (const gpu of ['webgpu', 'webgl2'] as const) {
	test(`without a switch, the first drawn frame holds every map, on ${gpu}`, async ({ page }) => {
		test.setTimeout(180_000);
		// The engine records load-only frames by default, so they run with no switch in the address.
		const result = await load(`gpu=${gpu}&preset=low`, page);
		expect(result.beforeMagenta).toEqual([false, false, false]);
		expect(result.afterMagenta).toEqual([false, false, false]);
		expect(result.lastPending).toBe(0);
	});

	test(`load-only frames upload every map before the first drawn frame, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		// A preset whose bounce and reflection passes draw nothing, because a frame that a pass reads
		// the frame before from must draw, and such passes run at the higher presets on both paths.
		const result = await load(`gpu=${gpu}&preset=low&load-frames=on`, page);
		// The first frame a page sees drew every map, because the frames before it ran uploads only.
		expect(result.beforeMagenta).toEqual([false, false, false]);
		expect(result.afterMagenta).toEqual([false, false, false]);
		expect(result.lastPending).toBe(0);
	});

	test(`?load-frames=off draws the first frame before the maps are resident, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		const result = await load(`gpu=${gpu}&preset=low&load-frames=off`, page);
		// The first drawn frame arrives while the large map still uploads.
		expect(result.beforeMagenta[0]).toBe(true);
		expect(result.afterMagenta).toEqual([false, false, false]);
		expect(result.lastPending).toBe(0);
		expect(result.firstFrameMs).toBeLessThan(result.residentMs);
	});
}
