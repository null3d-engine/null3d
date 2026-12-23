// The layered clouds' march reads every ray at the same distances. Steps that follow each ray's own
// path instead fall at another distance in each row of pixels, so one row finds a thin cloud and the
// next one misses it, and the edges of far clouds tear into streaks along the horizon. This spec
// lets the clouds of the Sea of Cloud demo settle and counts the pixels that stand out from both of their
// neighbours in the rows above and below, and in the columns beside them. Clouds have no reason to
// show more thin streaks along the rows than along the columns. The count covers the sky above the
// sea, whose flat deck runs along the rows. It needs no reference picture.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	settled: boolean;
	width: number;
	height: number;
	pixels: string;
}

/** The longest that one page may take to settle its clouds, for a slow software GPU. */
const PAGE_MS = 600_000;
/** The share of the picture's height from its top that the count covers. */
const SKY_SHARE = 0.42;
/** How far a pixel must stand out from both of its neighbours, in levels of 255. */
const STANDS_OUT = 3;
/** The most streaks along the rows, as a multiple of those along the columns. */
const MOST = 1.3;
/** The fewest streaks along the columns that make the comparison mean something. */
const FEWEST = 100;

/** The pixels of `light` that stand out on the same side from the two pixels `apart` before and after. */
function streaks(light: Float32Array, apart: number, width: number, height: number): number {
	let count = 0;
	for (let y = 1; y < height - 1; y++)
		for (let x = 1; x < width - 1; x++) {
			const at = y * width + x;
			const middle = light[at] as number;
			const before = middle - (light[at - apart] as number);
			const after = middle - (light[at + apart] as number);
			if (before * after > 0 && Math.min(Math.abs(before), Math.abs(after)) > STANDS_OUT) count++;
		}
	return count;
}

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`cloud-rows: far layered clouds show no streaks along the rows on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_MS);
		await page.goto(
			`/tests/pages/cloud-grain.html?gpu=${gpu}&target-fps=1&width=960&height=540&demo`,
		);
		const frame = await pageResult<Frame>(page, PAGE_MS);
		expect(frame.error).toBeUndefined();
		expect(frame.settled).toBe(true);
		const pixels = new Uint8Array(Buffer.from(frame.pixels, 'base64'));
		const height = Math.floor(frame.height * SKY_SHARE);
		const light = new Float32Array(frame.width * height);
		for (let p = 0; p < light.length; p++)
			light[p] =
				0.2126 * (pixels[p * 4] as number) +
				0.7152 * (pixels[p * 4 + 1] as number) +
				0.0722 * (pixels[p * 4 + 2] as number);
		const rows = streaks(light, frame.width, frame.width, height);
		const columns = streaks(light, 1, frame.width, height);
		console.log(`CLOUDROWS ${gpu}: ${rows} along the rows, ${columns} along the columns`);
		expect(columns).toBeGreaterThan(FEWEST);
		expect(rows).toBeLessThanOrEqual(columns * MOST);
	});
