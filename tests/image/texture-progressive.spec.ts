// Progressive texture upload: the first frame draws each first-view texture from a reduced mip
// chain, the full chain follows, and the fully resident picture matches a run that uploaded every
// map whole. The page loads 438 textures, 60 in the first view's group, with a small upload budget.
// Each load names its own file, so the requests count the files that the page downloaded: the
// reduced first map is a resize of the decoded image, and the full chain comes from the same decode,
// so a progressive run fetches each file once, as a run without progressive does.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface ProgressiveResult {
	error?: string;
	progressive: { enabled: boolean; holdBackLevels: number };
	times: { firstFrame: number; firstView: number; detail: number; detailFull: number; all: number };
	atFirstFrame: {
		frame: number;
		firstView: number;
		detail: number;
		magenta: number;
		empty: number;
	};
	atEnd: { frame: number; firstView: number; detail: number; magenta: number; empty: number };
	/** A hash of the last capture's pixels, which runs that drew the same picture share. */
	endHash: number;
	sketch: Record<
		string,
		{ frame: number; waiting?: number; heldBack?: number[]; dropped?: number[] }
	> & {
		setup?: { landed: number; mapProtocol: string };
	};
}

const GROUP_TOTAL = 438;
const GROUP_FIRST_VIEW = 60;
const GROUP_DETAIL = GROUP_TOTAL - GROUP_FIRST_VIEW;

/** Runs the 438-texture page at `query`, and gives what it reported. */
async function run(
	page: import('@playwright/test').Page,
	query: string,
): Promise<ProgressiveResult> {
	await page.goto(`texture-groups.html?${query}`);
	return pageResult<ProgressiveResult>(page, 180_000);
}

/** True when every map of the first frame held back `held` levels, and the report has them all. */
function heldBack(result: ProgressiveResult, held: number): boolean {
	const levels = result.sketch['first-frame']?.heldBack;
	return (
		levels !== undefined &&
		levels.length === GROUP_FIRST_VIEW &&
		levels.every((count) => count === held)
	);
}

for (const gpu of ['webgpu', 'webgl2'] as const) {
	test(`the first frame draws reduced first-view maps, and the full chains follow, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(300_000);
		const files: string[] = [];
		page.on('request', (request) => {
			const url = new URL(request.url());
			if (url.searchParams.has('texture')) files.push(url.search);
		});
		// The reference: every map uploads whole, so nothing holds a level back.
		const reference = await run(page, `gpu=${gpu}&mode=first-view`);
		expect(reference.error).toBeUndefined();
		expect(heldBack(reference, 0)).toBe(true);
		expect(reference.atEnd).toMatchObject({
			firstView: GROUP_FIRST_VIEW,
			detail: GROUP_DETAIL,
			magenta: 0,
			empty: 0,
		});
		// A progressive run fetches each file once, as the reference did. A production build
		// inlines the image as a data URL, so its run fetches no file at all.
		files.length = 0;
		const one = await run(page, `gpu=${gpu}&mode=first-view&progressive=1`);
		expect(one.error).toBeUndefined();
		if (one.sketch.setup?.mapProtocol === 'data:') expect(files).toEqual([]);
		else {
			expect(files.length).toBe(GROUP_TOTAL);
			expect(new Set(files).size).toBe(GROUP_TOTAL);
		}
		expect(one.progressive).toEqual({ enabled: true, holdBackLevels: 1 });
		// The first frame draws every first-view map from the reduced chain.
		expect(heldBack(one, 1)).toBe(true);
		expect(one.atFirstFrame.firstView).toBe(GROUP_FIRST_VIEW);
		// The full chains arrive later, and then every texture holds every level.
		expect(one.times.detailFull).toBeGreaterThan(one.times.detail);
		expect(one.times.all).toBeGreaterThanOrEqual(one.times.detailFull);
		expect(one.sketch.full?.heldBack?.every((levels) => levels === 0)).toBe(true);
		expect(one.sketch.full?.dropped?.every((levels) => levels === 0)).toBe(true);
		expect(one.atEnd).toMatchObject({
			firstView: GROUP_FIRST_VIEW,
			detail: GROUP_DETAIL,
			magenta: 0,
			empty: 0,
		});
		// The fully resident picture is the reference's picture.
		expect(one.endHash).toBe(reference.endHash);
		// Two levels held back: the first map is a quarter of the size each way.
		const two = await run(page, `gpu=${gpu}&mode=first-view&progressive=1&holdBack=2`);
		expect(two.error).toBeUndefined();
		expect(two.progressive).toEqual({ enabled: true, holdBackLevels: 2 });
		expect(heldBack(two, 2)).toBe(true);
		expect(two.times.detailFull).toBeGreaterThan(two.times.detail);
		expect(two.sketch.full?.heldBack?.every((levels) => levels === 0)).toBe(true);
		expect(two.sketch.full?.dropped?.every((levels) => levels === 0)).toBe(true);
		expect(two.atEnd).toMatchObject({
			firstView: GROUP_FIRST_VIEW,
			detail: GROUP_DETAIL,
			magenta: 0,
			empty: 0,
		});
		expect(two.endHash).toBe(reference.endHash);
	});
}
