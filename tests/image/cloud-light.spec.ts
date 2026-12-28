// The light of the sun runs smoothly over the base of a layer of clouds. A light march that jumps
// over a thin deck, or that stops while the light still counts, draws lighter patches with hard
// edges on a gray deck at noon. A march that finds a cloud's edge roughly draws bright patches on
// clouds that a sun on the horizon lights from below. The spec counts how often the picture jumps
// from one place to the next, so it needs no reference picture. Every layer above a cloud shades it,
// in whatever order the layers stand in the list. A tower's base thins out over a short height, where a
// cut at the layer's floor would draw a sharp line.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

interface Frame {
	error?: string;
	pixels: string;
}

const [WIDTH, HEIGHT] = [640, 360];
/** The longest that one page may take to draw its image. */
const PAGE_MS = 300_000;
/** How far apart the two places of a jump lie, in pixels. */
const APART = 6;
/** How far under a cloud's base the open sky must not start yet, in places of a picture. */
const UNDER = 2 * WIDTH;

// A software GPU stalls past the five-minute page limit on these cloud-light pages: the base and
// overlap scenes left the first frames undrawn, and the sheet scene stalled with two frames.
const softwareSkip = () =>
	test.skip(
		test.info().project.name.includes('swiftshader'),
		'a software GPU stalls past 300 s on the cloud-light pages',
	);

/** The red of each pixel of a scene's picture, row by row. */
async function reds(page: Page, gpu: string, scene: string) {
	const sketch = encodeURIComponent(`/tests/pages/sketches/cloud-light-sketch.ts?scene=${scene}`);
	await page.goto(
		`image.html?gpu=${gpu}&hold=0&preset=high&cloudSteps=32&size=${WIDTH}x${HEIGHT}&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	const found = Buffer.from(frame.pixels, 'base64').filter((_, at) => at % 4 === 0);
	const brightest = found.subarray(0, WIDTH * 200).reduce((a, b) => Math.max(a, b), 0);
	expect(brightest, 'the picture is not empty').toBeGreaterThan(40);
	return found;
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
async function jumps(page: Page, gpu: string, scene: string, rows: number, levels: number) {
	const picture = await reds(page, gpu, scene);
	let found = 0;
	for (let y = 0; y < rows; y++)
		for (let x = APART; x < WIDTH; x++) {
			const at = y * WIDTH + x;
			if (Math.abs((picture[at] as number) - (picture[at - APART] as number)) >= levels) found++;
		}
	console.log(`CLOUDLIGHT ${scene} ${gpu}: ${found} jumps`);
	return found;
}

for (const gpu of ['webgpu', 'compat', 'webgl2']) {
	test(`a gray deck at noon has no patches with hard edges on ${gpu}`, async ({ page }) => {
		softwareSkip();
		test.setTimeout(PAGE_MS + 60_000);
		expect(await jumps(page, gpu, 'deck', 300, 8)).toBeLessThan(100);
	});

	test(`a sun on the horizon draws no bright patches on dark clouds on ${gpu}`, async ({
		page,
	}) => {
		softwareSkip();
		test.setTimeout(PAGE_MS + 60_000);
		expect(await jumps(page, gpu, 'horizon', 200, 24)).toBeLessThan(1000);
	});

	test(`the base of a tower ends softly, with no cut line, on ${gpu}`, async ({ page }) => {
		softwareSkip();
		test.setTimeout(PAGE_MS + 60_000);
		const picture = await reds(page, gpu, 'base');
		let cuts = 0;
		for (let at = 0; at + UNDER < picture.length; at++)
			if ((picture[at] as number) - (picture[at + UNDER] as number) >= 16) cuts++;
		console.log(`CLOUDLIGHT base ${gpu}: ${cuts} cuts`);
		expect(cuts).toBeLessThan(150);
	});

	test(`the order of two layers that overlap changes nothing on ${gpu}`, async ({ page }) => {
		softwareSkip();
		test.setTimeout(PAGE_MS * 2 + 60_000);
		const [one, other] = [
			await reds(page, gpu, 'low-first'),
			await reds(page, gpu, 'high-first'),
		] as const;
		const off = mean(Array.from(one, (red, at) => Math.abs(red - (other[at] as number))));
		console.log(`CLOUDLIGHT order ${gpu}: ${off.toFixed(2)} levels apart`);
		expect(off).toBeLessThan(1);
	});

	test(`a third layer high above shades the lowest on ${gpu}`, async ({ page }) => {
		softwareSkip();
		test.setTimeout(PAGE_MS * 2 + 60_000);
		const pair = mean(await reds(page, gpu, 'pair'));
		const third = mean(await reds(page, gpu, 'third'));
		console.log(
			`CLOUDLIGHT third ${gpu}: ${third.toFixed(1)} under it, ${pair.toFixed(1)} without`,
		);
		expect(third / pair).toBeLessThan(0.8);
	});

	test(`a thin sheet between two layers keeps the shade of the upper one on ${gpu}`, async ({
		page,
	}) => {
		softwareSkip();
		test.setTimeout(PAGE_MS * 3 + 60_000);
		const under = mean(await reds(page, gpu, 'over-sheet'));
		const without = mean(await reds(page, gpu, 'sheet'));
		const bare = mean(await reds(page, gpu, 'no-sheet'));
		console.log(
			`CLOUDLIGHT sheet ${gpu}: ${under.toFixed(1)} under both, ${without.toFixed(1)} under the sheet alone, ${bare.toFixed(1)} under the layer alone`,
		);
		expect(under / without).toBeLessThan(0.8);
	});
}
