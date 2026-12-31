// The light of the sun runs smoothly over the base of a layer of clouds. A light march that jumps
// over a thin deck, or that stops while the light still counts, draws lighter patches with hard
// edges on a gray deck at noon. A march that finds a cloud's edge roughly draws bright patches on
// clouds that a sun on the horizon lights from below. The spec counts how often the picture jumps
// from one place to the next, so it needs no reference picture. Every layer above a cloud shades it,
// in whatever order the layers stand in the list. A tower's base thins out over a short height, where a
// cut at the layer's floor would draw flat patches of light and shade with sharp lines between them.
import { expect, type Page, test } from '@playwright/test';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

interface Frame {
	error?: string;
	pixels: string;
}

/** The full picture's size. */
const [FULL_WIDTH, FULL_HEIGHT] = [640, 360];
/** The picture's size: the software GPU draws half size. */
const SIZE = SOFTWARE_GPU ? ([320, 180] as const) : ([FULL_WIDTH, FULL_HEIGHT] as const);
/** The cloud steps of the march. */
const STEPS = SOFTWARE_GPU ? 16 : 32;
/** The longest that one page may take to draw its image. */
const PAGE_MS = 140_000;
/**
 * The margin over each page's wait in a test limit, so the page's own timeout is reported before the
 * test closes its browser; two-page limits stay at 300 s.
 */
const PAGE_MARGIN_MS = 10_000;
const TEST_MS = PAGE_MS + PAGE_MARGIN_MS;

/**
 * The most of a tower's base that may change by 8 levels of 255 within a ninetieth of the picture's
 * height. A soft base has at most 1.6% of such places, and one that the layer's floor cuts has 7.3%.
 */
const MOST_BASE_STEPS = 0.035;

interface Picture {
	reds: Uint8Array;
	width: number;
	height: number;
}

/** The red of each pixel of a scene's picture, row by row. */
async function reds(page: Page, gpu: string, scene: string): Promise<Picture> {
	const [width, height] = SIZE;
	const sketch = encodeURIComponent(`/tests/pages/sketches/cloud-light-sketch.ts?scene=${scene}`);
	await page.goto(
		`image.html?gpu=${gpu}&hold=0&preset=high&cloudSteps=${STEPS}&size=${width}x${height}&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	const found = Buffer.from(frame.pixels, 'base64').filter((_, at) => at % 4 === 0);
	const topRows = Math.round((200 * height) / FULL_HEIGHT);
	const brightest = found.subarray(0, width * topRows).reduce((a, b) => Math.max(a, b), 0);
	expect(brightest, 'the picture is not empty').toBeGreaterThan(40);
	return { reds: found, width, height };
}

/** The mean of a picture's values. */
const mean = (values: Iterable<number>) => {
	const all = [...values];
	return all.reduce((sum, value) => sum + value, 0) / all.length;
};

/**
 * How many places in the picture's first `rows` rows have a red that differs from that of the
 * place to their left by at least `levels` of 255.
 */
async function jumps(page: Page, gpu: string, scene: string, share: number, levels: number) {
	const { reds: picture, width, height } = await reds(page, gpu, scene);
	const apart = Math.max(1, Math.round((6 * width) / FULL_WIDTH));
	const rows = Math.round(share * height);
	let found = 0;
	for (let y = 0; y < rows; y++)
		for (let x = apart; x < width; x++) {
			const at = y * width + x;
			if (Math.abs((picture[at] as number) - (picture[at - apart] as number)) >= levels) found++;
		}
	console.log(`CLOUDLIGHT ${scene} ${gpu}: ${found} jumps`);
	return found;
}

for (const gpu of ['webgpu', 'compat', 'webgl2']) {
	/** The picture's share of the full picture's places. */
	const area = (SIZE[0] * SIZE[1]) / (FULL_WIDTH * FULL_HEIGHT);

	testInOwnBrowser(
		`a gray deck at noon has no patches with hard edges on ${gpu}`,
		async ({ page }) => {
			test.setTimeout(TEST_MS);
			// Lower down the view passes under real gaps in the far deck, where the sun shines through.
			// A light march that jumps over the deck gives over ten times the limit.
			expect(await jumps(page, gpu, 'deck', 240 / 360, 4)).toBeLessThan(Math.round(100 * area));
		},
	);

	testInOwnBrowser(
		`a sun on the horizon draws no bright patches on dark clouds on ${gpu}`,
		async ({ page }) => {
			test.setTimeout(TEST_MS);
			expect(await jumps(page, gpu, 'horizon', 200 / 360, 24)).toBeLessThan(
				Math.round(1000 * area),
			);
		},
	);

	testInOwnBrowser(
		`the base of a tower ends softly, with no cut line, on ${gpu}`,
		async ({ page }) => {
			test.setTimeout(TEST_MS);
			const { reds: picture, width, height } = await reds(page, gpu, 'base');
			// The first half of the rows and of the columns holds the gray base over the camera, away
			// from the sunlit edges, which are sharp as they should be.
			const under = Math.round((4 * height) / FULL_HEIGHT);
			let steps = 0;
			let places = 0;
			for (let y = 0; y + under < height / 2; y++)
				for (let x = 0; x < width / 2; x++) {
					const at = y * width + x;
					const step = (picture[at + under * width] as number) - (picture[at] as number);
					if (Math.abs(step) >= 8) steps++;
					places++;
				}
			const share = steps / places;
			console.log(`CLOUDLIGHT base ${gpu}: ${(100 * share).toFixed(2)}% steps`);
			expect(share).toBeLessThan(MOST_BASE_STEPS);
		},
	);

	testInOwnBrowser(
		`the order of two layers that overlap changes nothing on ${gpu}`,
		async ({ page }) => {
			test.setTimeout(2 * TEST_MS);
			const [one, other] = [
				(await reds(page, gpu, 'low-first')).reds,
				(await reds(page, gpu, 'high-first')).reds,
			] as const;
			const off = mean(Array.from(one, (red, at) => Math.abs(red - (other[at] as number))));
			console.log(`CLOUDLIGHT order ${gpu}: ${off.toFixed(2)} levels apart`);
			expect(off).toBeLessThan(1);
		},
	);

	testInOwnBrowser(`a third layer high above shades the lowest on ${gpu}`, async ({ page }) => {
		test.setTimeout(2 * TEST_MS);
		const pair = mean((await reds(page, gpu, 'pair')).reds);
		const third = mean((await reds(page, gpu, 'third')).reds);
		console.log(
			`CLOUDLIGHT third ${gpu}: ${third.toFixed(1)} under it, ${pair.toFixed(1)} without`,
		);
		expect(third / pair).toBeLessThan(0.8);
	});

	testInOwnBrowser(
		`a thin sheet between two layers keeps the shade of the upper one on ${gpu}`,
		async ({ page }) => {
			test.setTimeout(2 * TEST_MS);
			const under = mean((await reds(page, gpu, 'over-sheet')).reds);
			const without = mean((await reds(page, gpu, 'sheet')).reds);
			console.log(
				`CLOUDLIGHT sheet ${gpu}: ${under.toFixed(1)} under both, ${without.toFixed(1)} under the sheet alone`,
			);
			expect(under / without).toBeLessThan(0.8);
		},
	);
}
