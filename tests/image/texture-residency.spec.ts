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
// later group becomes resident after them. The later group loads in three ways: awaited in the
// setup, started in the setup and not awaited, and started at the first frame. In the last, the
// page's every-texture signal covers the setup's loads alone, the page's wait for the later group
// holds until that group has loads and they are on the GPU, and the sketch's wait for the group,
// made after a second wave of its loads started, waits for that wave.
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
	groupsMode: 'all' | 'first-view' | 'first-frame';
	times: {
		firstFrame: number;
		firstView: number;
		detail: number;
		detailFull: number;
		all: number;
	};
	/** When each sketch report reached the page, in ms from the start. */
	arrived: Record<string, number>;
	atFirstFrame: GroupCells;
	atEnd: GroupCells;
	detailAtFirstView: {
		decode: { done: number; total: number };
		upload: { done: number; total: number };
	};
	progress: Record<string, { done: number; total: number }>;
	sketch: Record<'first-frame' | 'first-view' | 'detail', { frame: number; waiting: number }> & {
		setup?: { landed: number };
		'detail-start'?: { frame: number };
		wave?: { from: number; frame: number; waiting: number; landed: number };
	};
}

/** The loads of the sketch's second wave into the later group. */
const GROUP_WAVE = 40;

/** The scene's textures, and those of the first view's group. */
const GROUP_TOTAL = 438;
const GROUP_FIRST_VIEW = 60;
const GROUP_DETAIL = GROUP_TOTAL - GROUP_FIRST_VIEW;

/**
 * The checks that hold however the later group loads. `detailLoads` is the later group's texture
 * count, which a second wave raises.
 */
function expectGroupsResident(result: GroupsResult, detailLoads = GROUP_DETAIL): void {
	expect(result.error).toBeUndefined();
	// The first frame drew every first view's map.
	expect(result.atFirstFrame.firstView).toBe(GROUP_FIRST_VIEW);
	// The first view became resident before the later group.
	expect(result.times.firstView).toBeLessThan(result.times.detail);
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
		done: detailLoads,
		total: detailLoads,
	});
	expect(result.progress['texture-upload detail']).toEqual({
		done: detailLoads,
		total: detailLoads,
	});
}

for (const gpu of ['webgpu', 'webgl2'] as const) {
	test(`the first frame waits only for the first view's 60 of 438 textures, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		// The setup awaits all 438 loads, so every texture waits to upload as it returns.
		await page.goto(`texture-groups.html?gpu=${gpu}&mode=all`);
		const result = await pageResult<GroupsResult>(page, 120_000);
		console.log(`texture groups, every load awaited, on ${gpu}: ${JSON.stringify(result)}`);
		expectGroupsResident(result);
		// The setup called every load, so the every-texture signal covers both groups.
		expect(result.times.detail).toBeLessThanOrEqual(result.times.all);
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
		await page.goto(`texture-groups.html?gpu=${gpu}&mode=first-view`);
		const result = await pageResult<GroupsResult>(page, 120_000);
		console.log(`texture groups, first view awaited, on ${gpu}: ${JSON.stringify(result)}`);
		expectGroupsResident(result);
		expect(result.times.detail).toBeLessThanOrEqual(result.times.all);
		// The later group's loads waited for the first view's downloads, so most landed after the
		// setup had returned, and its residency still counted them.
		expect(result.sketch.setup?.landed).toBeLessThan(GROUP_DETAIL / 2);
		expect(result.detailAtFirstView.upload.done).toBeLessThan(GROUP_DETAIL);
	});

	test(`a later group that starts at the first frame: the page waits for its loads, and the sketch waits for a second wave, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		// The page and the sketch wait for the later group from the start, before any load names
		// it: the development warning of a misspelled name must stay silent for the right one.
		const unnamedWarnings: string[] = [];
		page.on('console', (message) => {
			if (message.text().includes('for a residency group that no load or texture names'))
				unnamedWarnings.push(message.text());
		});
		await page.goto(`texture-groups.html?gpu=${gpu}&mode=first-frame`);
		const result = await pageResult<GroupsResult>(page, 120_000);
		expect(unnamedWarnings).toEqual([]);
		console.log(
			`texture groups, later group at the first frame, on ${gpu}: ${JSON.stringify(result)}`,
		);
		expectGroupsResident(result, GROUP_DETAIL + GROUP_WAVE);
		const start = result.sketch['detail-start'];
		const wave = result.sketch.wave;
		expect(start).toBeDefined();
		expect(wave).toBeDefined();
		// The every-texture signal covers the setup's loads, which named the first view alone: it
		// came before the later group's loads started, and they did not reopen it.
		expect(result.times.all).toBeLessThanOrEqual(result.arrived['detail-start'] as number);
		// The page's wait for the later group held until the group had loads and they were on the
		// GPU: it came after the loads started, and as the sketch saw the group resident.
		expect(result.arrived['detail-start'] as number).toBeLessThan(result.times.detail);
		expect(start?.frame ?? 0).toBeLessThan(result.sketch.detail.frame);
		expect(result.sketch.setup?.landed).toBe(0);
		// The sketch's wait, made after the second wave began, waited for every load of the wave and
		// its uploads, frames after the group was first resident.
		expect(wave?.landed).toBe(GROUP_WAVE);
		expect(wave?.waiting).toBe(0);
		expect(wave?.frame ?? 0).toBeGreaterThan(wave?.from ?? 0);
		expect(wave?.from ?? 0).toBeGreaterThanOrEqual(result.sketch.detail.frame);
	});
}
