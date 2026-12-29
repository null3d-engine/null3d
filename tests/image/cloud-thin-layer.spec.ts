// A thin layer of cloud must draw whole at the High preset's step count. The view looks straight up
// at a sheet about as deep as one step. When every ray reads the clouds at the same distances, a
// sheet between two of them vanishes for a whole ring of rays, and the sky shows through in rings.
// This spec counts the open sky in the view and needs no reference picture.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';
import { IMAGE_RUNS } from './manifest.ts';

interface Frame {
	error?: string;
	width: number;
	height: number;
	pixels: string;
}

/** The longest that one page may take to draw its image, for a slow software GPU. */
const PAGE_MS = 280_000;
/** The red level below which a pixel shows the deep blue sky, where even thin cloud adds red. */
const OPEN = 25;
/** The least and the most of the picture that the sheet's own gaps leave open. */
const LEAST = 0.005;
const MOST = 0.06;

for (const run of IMAGE_RUNS.filter((other) => other.test === 'clouds-layers'))
	test(`cloud-thin-layer: a thin sheet overhead draws whole on ${run.tier}`, async ({ page }) => {
		// One page load, waiting at most PAGE_MS.
		test.setTimeout(PAGE_MS);
		const url = run.path.replace(/(mode(?:%3D|=))layers/, '$1up');
		expect(url).not.toBe(run.path);
		await page.goto(url);
		const frame = await pageResult<Frame>(page, PAGE_MS);
		expect(frame.error).toBeUndefined();
		const pixels = new Uint8Array(Buffer.from(frame.pixels, 'base64'));
		let open = 0;
		for (let at = 0; at < pixels.length; at += 4) if ((pixels[at] as number) < OPEN) open++;
		const share = open / (frame.width * frame.height);
		console.log(`CLOUDTHIN ${run.tier}: ${(share * 100).toFixed(2)}% of the view is open sky`);
		expect(share).toBeGreaterThan(LEAST);
		expect(share).toBeLessThan(MOST);
	});
