// The temporal resolve on a camera that drags. The scene holds a one-texel checker floor at a
// grazing angle and a row of pickets thinner than a pixel in the distance, so a moving view
// shimmers without the resolve. The sketch turns the camera by a fixed step for 21 frames and then
// holds, from the frame number alone, so every run draws the same drag. The resolve must at least
// halve the mean difference between frames that follow one another, leave no ghost beyond the
// stated threshold once the camera stops, and draw a still frame byte-identically in two runs.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** The most mean change, in 8-bit luma levels, that a still frame may keep after the drag stops. */
const GHOST_LEVELS = 3;

interface MotionResult {
	error?: string;
	mode: string;
	taa: boolean;
	pairs: number;
	motion: number;
	ghost: number;
	stillFrames: number[];
}

interface StillResult {
	error?: string;
	mode: string;
	taa: boolean;
	firstFrame: number;
	secondFrame: number;
	firstHash: string;
	secondHash: string;
	stillChange: number;
}

/** The drag's measurement with the resolve in the state that `taa` asks for. */
async function motion(page: import('@playwright/test').Page, gpu: string, taa: boolean) {
	await page.goto(`taa-motion.html?gpu=${gpu}&taa=${taa ? 1 : 0}&mode=motion&fps=2`);
	const result = await pageResult<MotionResult>(page, 120_000);
	expect(result.error).toBeUndefined();
	return result;
}

/** One still run's frame hashes. */
async function still(page: import('@playwright/test').Page, gpu: string) {
	await page.goto(`taa-motion.html?gpu=${gpu}&taa=1&mode=still&fps=2`);
	const result = await pageResult<StillResult>(page, 120_000);
	expect(result.error).toBeUndefined();
	return result;
}

for (const gpu of ['webgpu', 'webgl2'] as const) {
	test(`the resolve at least halves the frame change of a moving camera, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(240_000);
		const off = await motion(page, gpu, false);
		const on = await motion(page, gpu, true);
		expect(off.pairs).toBeGreaterThanOrEqual(20);
		expect(on.pairs).toBeGreaterThanOrEqual(20);
		console.log(
			`TAA motion on ${gpu}: ${off.motion.toFixed(2)} without the resolve, ${on.motion.toFixed(2)} with it; ghost ${on.ghost.toFixed(2)} levels`,
		);
		expect(
			on.motion,
			'the resolve at least halves the mean frame-to-frame change',
		).toBeLessThanOrEqual(off.motion * 0.5);
		// Once the camera holds, the resolve's history must catch up rather than leave a trail.
		expect(on.ghost, `no ghost beyond ${GHOST_LEVELS} levels`).toBeLessThanOrEqual(GHOST_LEVELS);
	});

	test(`a still frame is byte-identical in two runs of the resolve, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(240_000);
		const first = await still(page, gpu);
		const second = await still(page, gpu);
		console.log(
			`TAA still ${gpu}: change ${first.stillChange.toFixed(2)} levels, hashes ${first.firstHash}/${first.secondHash} then ${second.firstHash}/${second.secondHash}`,
		);
		// The same sketch frame, so the comparison holds the same offsets.
		expect(first.firstFrame).toBe(60);
		expect(second.firstFrame).toBe(60);
		expect(second.firstHash).toBe(first.firstHash);
		expect(second.secondHash).toBe(first.secondHash);
	});
}
