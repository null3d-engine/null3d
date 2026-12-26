// A compute pass that joins a scene during play, while the pipeline of an object builds slowly.
//
// A pass that fills the buffers of an instance draw holds no frame: the scene goes on, and the draw
// shows its instances once the pass has run. A pass that the sketch had on for one frame alone still
// runs, though its pipeline was not built in that frame.
import { expect, type Page, test } from '@playwright/test';
import { differentShare } from '../lib/images.ts';
import { pageResult } from '../lib/page-result.ts';

interface LatePassResult {
	error?: string;
	tier: string;
	framesWhileBuilding: number;
	frames: number;
	picture: string;
	failures: string[];
}

const PAGE_LIMIT_MS = 60_000;
/** The most that a channel may differ for two pixels to count as the same. */
const CHANNEL = 8;
/** The least frames that show the scene going on while the builds take their time. */
const GOES_ON = 20;

async function drawn(page: Page, tier: string, fills: string, more = '') {
	await page.goto(`late-pass.html?threads=off&gpu=${tier}&fills=${fills}${more}`);
	const found = await pageResult<LatePassResult>(page, PAGE_LIMIT_MS);
	expect(found.error).toBeUndefined();
	expect(found.failures).toEqual([]);
	return { ...found, pixels: Buffer.from(found.picture, 'base64') };
}

for (const tier of ['webgpu', 'compat'] as const)
	test(`the frames go on while a late pass of an instance draw waits for its pipeline on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(2 * PAGE_LIMIT_MS);
		const { framesWhileBuilding } = await drawn(page, tier, 'buffers');
		expect(framesWhileBuilding).toBeGreaterThan(GOES_ON);
	});

for (const [tier, fills] of [
	['webgpu', 'buffers'],
	['compat', 'buffers'],
	['webgpu', 'texture'],
	['compat', 'texture'],
	['webgl2', 'texture'],
] as const)
	test(`a late pass that is on for one frame fills its ${fills} on ${tier}`, async ({ page }) => {
		test.setTimeout(3 * PAGE_LIMIT_MS);
		const always = await drawn(page, tier, fills);
		const once = await drawn(page, tier, fills, '&once');
		expect(differentShare(once.pixels, always.pixels, CHANNEL)).toBeLessThan(0.001);
		// The pass's work covers a good part of the picture, so its loss would show.
		const background = always.pixels.subarray(0, 4);
		let filled = 0;
		for (let k = 0; k < always.pixels.length; k += 4)
			if (Math.abs((always.pixels[k + 2] ?? 0) - (background[2] ?? 0)) > CHANNEL) filled++;
		expect(filled / (always.pixels.length / 4)).toBeGreaterThan(0.05);
	});
