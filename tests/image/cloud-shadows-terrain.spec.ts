// The clouds' shade on the terrain add-on's ground. The terrain sketch draws the same hills with no
// shade, under a closed layer of cloud and under one with gaps. A closed layer must take light from
// the ground as a whole, a broken one must leave both shaded and sunlit ground, and no cloud may make a
// place brighter. On both GPU paths.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface ImageResult {
	error?: string;
	pixels: string;
}

const [WIDTH, HEIGHT] = [320, 180];
/** The side in pixels of the squares whose mean light the test compares. */
const SQUARE = 10;
/** The rows of squares from the picture's foot up that hold ground alone. */
const GROUND_ROWS = 8;
/**
 * The most of the ground's light that a closed layer may leave, and the most of a shaded place's.
 * Ground that the hills hide from the sun keeps all of its light.
 */
const CLOSED_LEAVES = 0.75;
const SHADED = 0.8;
/** The least light of a place that no cloud shades, and the most that shade may seem to add. */
const SUNLIT = 0.98;
const NO_BRIGHTER = 1.02;

/** The linear value of an sRGB byte. */
const linear = (byte: number) => {
	const v = byte / 255;
	return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

/** The light of each square of ground in the terrain sketch's picture, with `clouds` over it. */
async function groundLight(page: Page, gpu: string, clouds?: string): Promise<number[]> {
	const sketch = `/tests/pages/sketches/terrain-sketch.ts${clouds ? `?clouds=${clouds}` : ''}`;
	const query = `gpu=${gpu}&hold=1&size=${WIDTH}x${HEIGHT}&sketch=${encodeURIComponent(sketch)}`;
	await page.goto(`image.html?${query}`);
	const result = await pageResult<ImageResult>(page, 120_000);
	expect(result.error).toBeUndefined();
	const rgba = Buffer.from(result.pixels, 'base64');
	const squares: number[] = [];
	for (let top = HEIGHT - GROUND_ROWS * SQUARE; top < HEIGHT; top += SQUARE)
		for (let left = 0; left < WIDTH; left += SQUARE) {
			let sum = 0;
			for (let y = top; y < top + SQUARE; y++)
				for (let x = left; x < left + SQUARE; x++)
					for (let c = 0; c < 3; c++) sum += linear(rgba[(y * WIDTH + x) * 4 + c] ?? 0);
			squares.push(sum);
		}
	return squares;
}

for (const gpu of ['webgpu', 'webgl2'])
	test(`clouds shade the terrain add-on's ground on ${gpu}`, async ({ page }) => {
		test.setTimeout(300_000);
		const open = await groundLight(page, gpu);
		const left = async (clouds: string) =>
			(await groundLight(page, gpu, clouds)).map((light, i) => light / (open[i] ?? 1));
		const closed = await left('closed');
		const mean = closed.reduce((sum, share) => sum + share, 0) / closed.length;
		expect(mean).toBeLessThan(CLOSED_LEAVES);
		expect(Math.max(...closed)).toBeLessThan(NO_BRIGHTER);
		const broken = await left('broken');
		expect(Math.min(...broken)).toBeLessThan(SHADED);
		expect(Math.max(...broken)).toBeGreaterThan(SUNLIT);
		expect(Math.max(...broken)).toBeLessThan(NO_BRIGHTER);
	});
