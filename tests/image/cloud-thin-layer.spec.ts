// A thin layer of cloud must draw whole at the High preset's step count. The view looks straight up
// at a sheet about as deep as one step. When every ray reads the clouds at the same distances, a
// sheet between two of them vanishes for a whole ring of rays, and the sky shows through in rings.
// This spec counts the open sky in the view and needs no reference picture.
import { expect, test } from '@playwright/test';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';
import { IMAGE_RUNS } from './manifest.ts';

interface Frame {
	error?: string;
	width: number;
	height: number;
	pixels: string;
}

/**
 * The longest that one page may take to draw its image, for a slow software GPU. The layered march
 * at 32 steps took 155 s on CI at the full picture size, and a slow runner takes over twice that;
 * half this wait stays above it.
 */
const PAGE_MS = 480_000;
/** The red level below which a pixel shows the deep blue sky, where even thin cloud adds red. */
const OPEN = 25;
/** The least and the most of the picture that the sheet's own gaps leave open. */
const LEAST = 0.005;
const MOST = 0.06;
/**
 * The size of the software GPU's picture. Its layered march reads the cloud field many times for
 * each pixel, so the software GPU draws the same straight-up view on a smaller picture.
 */
const SOFTWARE_SIZE = '96x54';

/** The page's address at the software GPU's smaller picture. */
const lighterSize = (path: string) =>
	SOFTWARE_GPU ? path.replace(/size=\d+x\d+/, `size=${SOFTWARE_SIZE}`) : path;

for (const run of IMAGE_RUNS.filter((other) => other.test === 'clouds-layers'))
	test(`cloud-thin-layer: a thin sheet overhead draws whole on ${run.tier}`, async ({ page }) => {
		// One page load, waiting at most PAGE_MS.
		test.setTimeout(PAGE_MS);
		const url = lighterSize(run.path).replace(/(mode(?:%3D|=))layers/, '$1up');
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
