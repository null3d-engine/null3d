// The light of the sun runs smoothly over the base of a layer of clouds. A light march that jumps
// over a thin deck, or that stops while the light still counts, draws lighter patches with hard
// edges on a gray deck at noon. A march that finds a cloud's edge roughly draws bright patches on
// clouds that a sun on the horizon lights from below. The spec counts how often the picture jumps
// from one place to the next, so it needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	pixels: string;
}

const [WIDTH, HEIGHT] = [640, 360];
/** The longest that one page may take to draw its image. */
const PAGE_MS = 180_000;
/** How far apart the two places of a jump lie, in pixels. */
const APART = 6;

/**
 * How many places in the picture's first `rows` rows have a red that differs from that of the
 * place to their left by at least `levels` of 255.
 */
async function jumps(page: Page, gpu: string, scene: string, rows: number, levels: number) {
	const sketch = encodeURIComponent(`/tests/pages/sketches/cloud-light-sketch.ts?scene=${scene}`);
	await page.goto(
		`image.html?gpu=${gpu}&hold=0&preset=high&cloudSteps=32&size=${WIDTH}x${HEIGHT}&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	const pixels = Buffer.from(frame.pixels, 'base64');
	let found = 0;
	let brightest = 0;
	for (let y = 0; y < rows; y++)
		for (let x = APART; x < WIDTH; x++) {
			const at = (y * WIDTH + x) * 4;
			const [red, left] = [pixels[at] as number, pixels[at - APART * 4] as number];
			if (Math.abs(red - left) >= levels) found++;
			brightest = Math.max(brightest, red);
		}
	expect(brightest, 'the picture is not empty').toBeGreaterThan(40);
	console.log(`CLOUDLIGHT ${scene} ${gpu}: ${found} jumps`);
	return found;
}

for (const gpu of ['webgpu', 'compat', 'webgl2']) {
	test(`a gray deck at noon has no patches with hard edges on ${gpu}`, async ({ page }) => {
		test.setTimeout(PAGE_MS + 60_000);
		expect(await jumps(page, gpu, 'deck', 300, 8)).toBeLessThan(100);
	});

	test(`a sun on the horizon draws no bright patches on dark clouds on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_MS + 60_000);
		expect(await jumps(page, gpu, 'horizon', 200, 24)).toBeLessThan(1000);
	});
}
