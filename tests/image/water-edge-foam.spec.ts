// The waterline of the water add-on, in a live engine. Foam lies on a shallow edge only where waves
// wash it, so calm water must end without a white line, near the camera and far off. Water with waves
// keeps its foam near the camera. Far off, where the band is thinner than a pixel, it must neither
// draw bright dashes nor sparkle from one frame to the next. The page draws at two sizes, as a line of
// one pixel can hide at one of them. Under a bright sky, the water at the foot of the far bank must
// mirror the bank and not the sky past it, with calm, rippled and rough water alike. On each GPU
// path.
import { expect, type Page, test } from '@playwright/test';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { pageResult } from '../lib/page-result.ts';

interface ImageResult {
	error?: string;
	pixels: string;
}

/** How much the brightest pixel of each column stands out, in steps of 255, far off and near by. */
interface Edges {
	far: number[];
	near: number[];
}

/** How far on each side of a pixel its neighbors lie, as a share of the picture's height. */
const ASIDE = 1 / 90;
/** The share of the picture's height, from the top, that holds the far shore and no nearer water. */
const FAR = 0.55;
/** The most that a pixel of the waterline may stand out from both of its neighbors, in steps of 255. */
const LINE = 12;
/**
 * Waves leave some real foam on the far shore. As the band covers a part of a pixel there, it shows
 * as a dim trace, and a few crests may lift it to `DASH`. At full strength, a fifth of the columns
 * or more pass that brightness, and the line changes about twice as much from frame to frame as the
 * limit allows. The limits are the share of such columns and the mean change of a column.
 */
const DASH = 36;
const DASHES = 0.12;
const SPARKLE = 0.6;
/** Two moments of the sketch, one frame of a slow display apart, in seconds. */
const MOMENTS = [1, 1 + 1 / 30] as const;
/** The widths that the test draws: the software GPU draws two smaller views. */
const WIDTHS = SOFTWARE_GPU ? [320, 480] : [960, 1600];
/** The longest that one picture page may take. */
const PAGE_MS = 75_000;

/** Draws the lake at a moment and finds how far each column stands out from what lies above and below. */
async function edges(
	page: Page,
	gpu: string,
	width: number,
	view: string,
	moment: number = MOMENTS[0],
): Promise<Edges> {
	const height = (width * 9) / 16;
	const sketch = encodeURIComponent(`/tests/pages/sketches/water-edge-foam-sketch.ts${view}`);
	await page.goto(`image.html?gpu=${gpu}&hold=${moment}&size=${width}x${height}&sketch=${sketch}`);
	const result = await pageResult<ImageResult>(page, PAGE_MS);
	expect(result.error).toBeUndefined();
	const rgba = Buffer.from(result.pixels, 'base64');
	const light = (x: number, y: number) => {
		const i = (y * width + x) * 4;
		return ((rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0)) / 3;
	};
	const aside = Math.round(height * ASIDE);
	const found: Edges = { far: Array(width).fill(0), near: Array(width).fill(0) };
	for (let y = aside; y < height - aside; y++) {
		const part = y < height * FAR ? found.far : found.near;
		for (let x = 0; x < width; x++) {
			const over = light(x, y) - Math.max(light(x, y - aside), light(x, y + aside));
			part[x] = Math.max(part[x] ?? 0, over);
		}
	}
	return found;
}

const mean = (values: readonly number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

/** The paths: the software GPU runs the WebGL2 path, where the shared water shader draws for its slower frames. */
const TIERS = SOFTWARE_GPU ? (['webgl2'] as const) : (['webgpu', 'compat', 'webgl2'] as const);

for (const gpu of TIERS)
	for (const width of WIDTHS) {
		testInOwnBrowser(
			`foam at the water's edge draws no bright line on calm or far water on ${gpu}, ${width} wide`,
			async ({ page }) => {
				test.setTimeout(3 * PAGE_MS);
				const calm = await edges(page, gpu, width, '');
				const washed = await edges(page, gpu, width, '?waves');
				const later = await edges(page, gpu, width, '?waves', MOMENTS[1]);
				const line = Math.max(...calm.far, ...calm.near);
				const columns = mean(washed.far.map((over) => Number(over > DASH)));
				const sparkle = mean(washed.far.map((over, x) => Math.abs(over - (later.far[x] ?? 0))));
				const seen = `${width} wide: calm ${line.toFixed(1)}, far columns ${columns.toFixed(4)}, far sparkle ${sparkle.toFixed(2)}, near foam ${Math.max(...washed.near).toFixed(0)}`;
				expect.soft(line, seen).toBeLessThan(LINE);
				expect.soft(columns, seen).toBeLessThan(DASHES);
				expect.soft(sparkle, seen).toBeLessThan(SPARKLE);
				expect.soft(Math.max(...washed.near), seen).toBeGreaterThan(LINE);
			},
		);

		testInOwnBrowser(
			`the far shore under a bright sky keeps the bank on ${gpu}, ${width} wide`,
			async ({ page }) => {
				test.setTimeout(4 * PAGE_MS);
				for (const water of [
					'',
					'&ripple=0.4&amplitude=0',
					'&ripple=1&amplitude=0',
					'&roughness=0.2',
				]) {
					const sky = await edges(page, gpu, width, `?sky${water}`);
					const what = `${width} wide: the far shore under a bright sky${water}`;
					expect.soft(Math.max(...sky.far), what).toBeLessThan(LINE);
				}
			},
		);
	}
