// Texture residency on both GPU paths with uploads in drawn frames: `?load-frames=off` keeps every
// upload in a frame that draws, as a GPU does. A scene loads a 4096 map beside two small ones with
// a small per-frame upload budget, so the first drawn frame comes before the large map reaches the
// GPU. The page captures a frame as `engine.firstFrame` resolves, awaits
// `engine.texturesResident`, and captures another. The first capture must show the magenta base
// color that the large map's upload leaves, the second the maps themselves, and the sketch's
// pending count must be zero at the frame that residency reports.
//
// Residency groups: a scene of 438 textures, 60 of them in the first view's group and the rest in a
// later one, with a budget of about four textures a frame. The first frame waits only for the first
// view's 60, the first view's residency arrives while the later group's textures still wait, and the
// later group and the whole scene become resident after them.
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
	test(`drawn frames upload the large map after the first frame, on ${gpu}`, async ({ page }) => {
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

interface GroupCells {
	frame: number;
	firstView: number;
	detail: number;
	magenta: number;
	empty: number;
}

interface GroupsResult {
	error?: string;
	awaitAll: boolean;
	times: { firstFrame: number; firstView: number; detail: number; all: number };
	atFirstFrame: GroupCells;
	atEnd: GroupCells;
	detailAtFirstView: {
		decode: { done: number; total: number };
		upload: { done: number; total: number };
	};
	progress: Record<string, { done: number; total: number }>;
	sketch: Record<'first-frame' | 'first-view' | 'detail', { frame: number; waiting: number }> & {
		setup?: { landed: number };
	};
}

/** The scene's textures, and those of the first view's group. */
const GROUP_TOTAL = 438;
const GROUP_FIRST_VIEW = 60;
const GROUP_DETAIL = GROUP_TOTAL - GROUP_FIRST_VIEW;

/** The checks that hold however the setup awaits its loads. */
function expectGroupsResident(result: GroupsResult): void {
	expect(result.error).toBeUndefined();
	// The first frame drew every first view's map.
	expect(result.atFirstFrame.firstView).toBe(GROUP_FIRST_VIEW);
	// The first view became resident before the later group, and the whole scene after both.
	expect(result.times.firstView).toBeLessThan(result.times.detail);
	expect(result.times.detail).toBeLessThanOrEqual(result.times.all);
	expect(result.sketch['first-view'].frame).toBeLessThan(result.sketch.detail.frame);
	expect(result.sketch.detail.waiting).toBe(0);
	// At the end every cell draws its map, and each group counted its own textures.
	expect(result.atEnd).toMatchObject({
		firstView: GROUP_FIRST_VIEW,
		detail: GROUP_DETAIL,
		magenta: 0,
		empty: 0,
	});
	expect(result.progress['texture-upload first-view']).toEqual({
		done: GROUP_FIRST_VIEW,
		total: GROUP_FIRST_VIEW,
	});
	expect(result.progress['texture-decode detail']).toEqual({
		done: GROUP_DETAIL,
		total: GROUP_DETAIL,
	});
	expect(result.progress['texture-upload detail']).toEqual({
		done: GROUP_DETAIL,
		total: GROUP_DETAIL,
	});
}

for (const gpu of ['webgpu', 'webgl2'] as const) {
	test(`the first frame waits only for the first view's 60 of 438 textures, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		// The setup awaits all 438 loads, so every texture waits to upload as it returns.
		await page.goto(`texture-groups.html?gpu=${gpu}&await=all`);
		const result = await pageResult<GroupsResult>(page, 120_000);
		console.log(`texture groups, every load awaited, on ${gpu}: ${JSON.stringify(result)}`);
		expectGroupsResident(result);
		// The upload-only frames ended with the first view: the first frame came at or after its
		// residency, while most of the later group's textures still waited to upload.
		expect(result.sketch['first-view'].frame).toBeLessThanOrEqual(
			result.sketch['first-frame'].frame,
		);
		expect(result.sketch['first-view'].waiting).toBeGreaterThan(GROUP_DETAIL / 2);
		expect(result.atFirstFrame.magenta).toBeGreaterThan(GROUP_DETAIL / 2);
		expect(result.detailAtFirstView.upload.done).toBeLessThan(GROUP_DETAIL / 2);
	});

	test(`a later group's loads land after the setup and become resident after the first view, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		// The setup awaits the first view's loads alone; the later group's land after it returns.
		await page.goto(`texture-groups.html?gpu=${gpu}`);
		const result = await pageResult<GroupsResult>(page, 120_000);
		console.log(`texture groups, first view awaited, on ${gpu}: ${JSON.stringify(result)}`);
		expectGroupsResident(result);
		// The later group's loads waited for the first view's downloads, so most landed after the
		// setup had returned, and its residency still counted them.
		expect(result.sketch.setup?.landed).toBeLessThan(GROUP_DETAIL / 2);
		expect(result.detailAtFirstView.upload.done).toBeLessThan(GROUP_DETAIL);
	});
}
