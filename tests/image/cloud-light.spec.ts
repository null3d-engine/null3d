// The light of the sun runs smoothly over the base of a layer of clouds. A light march that jumps
// over a thin deck, or that stops while the light still counts, draws lighter patches with hard
// edges on a gray deck at noon. A march that finds a cloud's edge roughly draws bright patches on
// clouds that a sun on the horizon lights from below. The spec counts how often the picture jumps
// from one place to the next, so it needs no reference picture. Every layer above a cloud shades it,
// in whatever order the layers stand in the list. A tower's base thins out over a short height, where a
// cut at the layer's floor would draw a sharp line.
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
/**
 * The picture's size: the software GPU draws the base and deck at half size and the wider cloud
 * views smaller, so a multi-layer view keeps within its page wait.
 */
const sizeOf = (scene: string): readonly [number, number] =>
	SOFTWARE_GPU
		? scene === 'base' || scene === 'deck'
			? [320, 180]
			: [160, 90]
		: [FULL_WIDTH, FULL_HEIGHT];
/** The cloud steps of the march. */
const STEPS = SOFTWARE_GPU ? 16 : 32;
/** The longest that one page may take to draw its image. */
const PAGE_MS = 100_000;

interface Picture {
	reds: Uint8Array;
	width: number;
	height: number;
}

/** The red of each pixel of a scene's picture, row by row. */
async function reds(page: Page, gpu: string, scene: string): Promise<Picture> {
	const [width, height] = sizeOf(scene);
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
	const areaOf = (scene: string) => {
		const [width, height] = sizeOf(scene);
		return (width * height) / (FULL_WIDTH * FULL_HEIGHT);
	};

	testInOwnBrowser(
		`a gray deck at noon has no patches with hard edges on ${gpu}`,
		async ({ page }) => {
			test.setTimeout(PAGE_MS);
			expect(await jumps(page, gpu, 'deck', 300 / 360, 8)).toBeLessThan(
				Math.round(100 * areaOf('deck')),
			);
		},
	);

	testInOwnBrowser(
		`a sun on the horizon draws no bright patches on dark clouds on ${gpu}`,
		async ({ page }) => {
			test.setTimeout(PAGE_MS);
			expect(await jumps(page, gpu, 'horizon', 200 / 360, 24)).toBeLessThan(
				Math.round(1000 * areaOf('horizon')),
			);
		},
	);

	testInOwnBrowser(
		`the base of a tower ends softly, with no cut line, on ${gpu}`,
		async ({ page }) => {
			test.setTimeout(PAGE_MS);
			const picture = await reds(page, gpu, 'base');
			// The two rows keep their share of the picture's height, and a cut line's count scales
			// with the picture's width.
			const under = Math.max(1, Math.round((2 * picture.height) / FULL_HEIGHT)) * picture.width;
			let cuts = 0;
			for (let at = 0; at + under < picture.reds.length; at++)
				if ((picture.reds[at] as number) - (picture.reds[at + under] as number) >= 16) cuts++;
			console.log(`CLOUDLIGHT base ${gpu}: ${cuts} cuts`);
			expect(cuts).toBeLessThan(Math.round(150 * (picture.width / FULL_WIDTH)));
		},
	);

	testInOwnBrowser(
		`the order of two layers that overlap changes nothing on ${gpu}`,
		async ({ page }) => {
			test.setTimeout(2 * PAGE_MS);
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
		test.setTimeout(2 * PAGE_MS);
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
			test.setTimeout(3 * PAGE_MS);
			const under = mean((await reds(page, gpu, 'over-sheet')).reds);
			const without = mean((await reds(page, gpu, 'sheet')).reds);
			const bare = mean((await reds(page, gpu, 'no-sheet')).reds);
			console.log(
				`CLOUDLIGHT sheet ${gpu}: ${under.toFixed(1)} under both, ${without.toFixed(1)} under the sheet alone, ${bare.toFixed(1)} under the layer alone`,
			);
			expect(under / without).toBeLessThan(0.8);
		},
	);
}
