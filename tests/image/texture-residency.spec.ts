// Texture residency on both GPU paths: the first frame that a page reports ready must hold every
// material's map, not the base color that a texture still uploading reads. The scene loads a 4096
// map beside two small ones with a small per-frame upload budget, so the first frame draws before
// the large map reaches the GPU on any machine. The page captures a frame as `engine.firstFrame`
// resolves, awaits `engine.texturesResident`, and captures another. The first capture must show the
// magenta base color that an unready map leaves, the second the maps themselves, and the sketch's
// pending count must be zero at the frame that residency reports.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Sample {
	r: number;
	g: number;
	b: number;
}

interface ResidencyResult {
	error?: string;
	mode: { tier: string };
	maps: number;
	firstFrameMs: number;
	residentMs: number;
	framesBetween: number;
	before: Sample[];
	after: Sample[];
	beforeMagenta: boolean[];
	afterMagenta: boolean[];
	pending: { frame: number; pending: number }[];
	lastPending: number | null;
}

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`the first frame a page reports ready holds every KTX2 map, on ${gpu}`, async ({ page }) => {
		test.setTimeout(180_000);
		// A drawn frame uploads the maps at the budget's pace, so the first frame comes before
		// residency. A software renderer would otherwise take its upload frames without drawing.
		await page.goto(`texture-residency.html?gpu=${gpu}&load-frames=off`);
		const result = await pageResult<ResidencyResult>(page, 120_000);
		expect(result.error).toBeUndefined();
		// Every map is on the GPU when residency reports, and the frame that drew before it did not
		// hold the large map. A fast path may have taken the small ones by then.
		expect(result.lastPending).toBe(0);
		expect(result.beforeMagenta[0]).toBe(true);
		expect(result.afterMagenta).toEqual([false, false, false]);
		expect(result.residentMs).toBeGreaterThanOrEqual(result.firstFrameMs);
		// The small budget spread the upload over frames, so the regression has something to catch.
		expect(result.pending.some((report) => report.pending > 0)).toBe(true);
		expect(result.framesBetween).toBeGreaterThan(0);
	});

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`a scene without textures reports residency as its first frame, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(120_000);
		await page.goto(`texture-residency.html?gpu=${gpu}&maps=0`);
		const result = await pageResult<ResidencyResult>(page, 60_000);
		expect(result.error).toBeUndefined();
		expect(result.lastPending).toBe(0);
		expect(result.beforeMagenta).toEqual([true, true, true]);
		expect(result.afterMagenta).toEqual([true, true, true]);
		// No texture waits: the sketch's own report names its first frame as resident.
		expect(result.pending).toEqual([{ frame: 1, pending: 0 }]);
	});
