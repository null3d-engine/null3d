// A lost GPU comes back with nothing in it, so everything that the engine made for itself has to be
// made again: the programs and maps of the sky, the clouds and the reflection probe, the water, the
// waterfall and the shadows. A scene that holds them all must show each of them again. The add-ons
// draw their pictures again too, such as the spray's and the waves', since a desktop keeps no copy.
import { expect, type Page } from '@playwright/test';
import { modeCells, SOFTWARE_GPU } from '../lib/matrix.ts';
import { testInOwnBrowser as test } from '../lib/own-browser.ts';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

/** How long one live-scene page may take: a GPU loss rebuilds its pipelines on the software GPU. */
const PAGE_WAIT_MS = 120_000;
/** The preset that the scene plays, lower on the software GPU. */
const PRESET = SOFTWARE_GPU ? 'low' : 'medium';

interface Picture {
	error?: string;
	failures: string[];
	width: number;
	height: number;
	pixels: string;
}

/** The parts of the picture that a test compares, across and down. */
const ACROSS = 8;
const DOWN = 6;
/**
 * The most that the mean color of a part may change, in levels of 255. The ripples on the water move
 * it by half of that. A part that lost its shadows changes by little more than this, and one that
 * lost the sky or the probe by far more.
 */
const NEAR = 1;
/**
 * The least share of the waterfall's own light that must come back. Its spray drifts, so no part of
 * it is the same in two pictures, but the whole of it stays about as bright.
 */
const SPRAY_SHARE = 0.5;
/** How long a picture of the waterfall waits, in seconds: longer than its mist lives. */
const MIST_SECONDS = 10;

/** The least that the wind leans the top of its card, in pixels, before the loss. */
const LEAN = 10;
/** The least share of that lean that must come back. The air swirls, so the lean is not steady. */
const LEAN_SHARE = 0.5;

/** The picture of a live page that draws `sketch`. */
async function pictureOf(
	page: Page,
	sketch: string,
	switches: string,
	seconds = 1,
	preset = PRESET,
) {
	// The loss lowers the quality for a while, which ?tier=off keeps away from the picture.
	await page.goto(
		`scene.html?preset=${preset}&tier=off&seconds=${seconds}&sketch=${encodeURIComponent(sketch)}&${switches}`,
	);
	const result = await pageResult<Picture>(page, PAGE_WAIT_MS);
	expect(result.error).toBeUndefined();
	expect(result.failures).toEqual([]);
	return { ...result, pixels: Buffer.from(result.pixels, 'base64') };
}

/** The mean color of each part of a live page's picture. */
async function partsOf(page: Page, switches: string, without = '', seconds = 1, preset = PRESET) {
	const sketch = `./sketches/lost-context-sketch.ts?without=${without}`;
	const { pixels, ...result } = await pictureOf(page, sketch, switches, seconds, preset);
	const sums = Array.from({ length: ACROSS * DOWN }, () => [0, 0, 0, 0]);
	for (let y = 0; y < result.height; y++)
		for (let x = 0; x < result.width; x++) {
			const row = Math.floor((y * DOWN) / result.height);
			const sum = sums[row * ACROSS + Math.floor((x * ACROSS) / result.width)] as number[];
			for (let c = 0; c < 3; c++)
				sum[c] = (sum[c] as number) + (pixels[(y * result.width + x) * 4 + c] as number);
			sum[3] = (sum[3] as number) + 1;
		}
	return sums.map(([r = 0, g = 0, b = 0, count = 1]) => [r / count, g / count, b / count]);
}

/** How far the wind leans the top of its card away from the foot, in pixels. */
async function leanOf(page: Page, switches: string, preset = PRESET): Promise<number> {
	const { pixels, width, height } = await pictureOf(
		page,
		'./sketches/wind-loss-sketch.ts',
		switches,
		1,
		preset,
	);
	const middles: number[] = [];
	for (let y = 0; y < height; y++) {
		let sum = 0;
		let count = 0;
		for (let x = 0; x < width; x++)
			if ((pixels[(y * width + x) * 4] as number) > 100) {
				sum += x;
				count++;
			}
		if (count > 0) middles.push(sum / count);
	}
	return Math.abs((middles[0] ?? 0) - (middles.at(-1) ?? 0));
}

/** The most that a color channel differs between the same part of two pictures, for each part. */
const differences = (one: number[][], other: number[][]) =>
	one.map((color, part) =>
		Math.max(...color.map((level, c) => Math.abs(level - (other[part]?.[c] as number)))),
	);

/** How much the waterfall changes a picture of the scene, over all its parts. */
const added = (withFall: number[][], bare: number[][]) =>
	differences(withFall, bare).reduce((sum, part) => sum + part, 0);

const CELLS = modeCells({ compat: false }).map(({ gpu, mode }) => ({
	query: `gpu=${gpu}&${mode.query}`,
	name: `${mode.name} on ${gpu}`,
}));

for (const cell of CELLS)
	test(`the whole scene comes back after a GPU loss, ${cell.name}`, async ({ page }) => {
		test.setTimeout(2 * PAGE_WAIT_MS);
		// On the software GPU the other tests cover the wind and the water with its waterfall and
		// probe, so this one keeps the sky, environment and shadows to fit in time.
		const without = SOFTWARE_GPU ? 'fall,wind,water,probe' : 'fall';
		const before = await partsOf(page, cell.query, without);
		const after = await partsOf(page, `${cell.query}&lose-gpu`, without);
		const changed = differences(after, before).flatMap((most, part) =>
			most > NEAR
				? [
						`part ${part % ACROSS}, ${Math.floor(part / ACROSS)}: ${before[part]?.map(Math.round)} to ${after[part]?.map(Math.round)}`,
					]
				: [],
		);
		expect(changed).toEqual([]);
	});

for (const cell of CELLS)
	test(`the waterfall's spray comes back after a GPU loss, ${cell.name}`, async ({ page }) => {
		test.setTimeout(4 * PAGE_WAIT_MS);
		const lost = `${cell.query}&lose-gpu`;
		// The software GPU needs only the water and waterfall here; the other parts have their own
		// checks above and below.
		const base = SOFTWARE_GPU ? 'sky,probe,wind,shadows' : '';
		const without = (part: string) => [base, part].filter(Boolean).join(',');
		const before = await partsOf(page, cell.query, without('fall'));
		const after = await partsOf(page, lost, without('fall'));
		const spray = added(await partsOf(page, cell.query, base, MIST_SECONDS), before);
		const again = added(await partsOf(page, lost, base, MIST_SECONDS), after);
		console.log(
			`the waterfall adds ${spray.toFixed(0)} levels before the loss, ${again.toFixed(0)} after`,
		);
		expect(again).toBeGreaterThan(spray * SPRAY_SHARE);
	});

for (const cell of CELLS)
	test(`the wind blows again after a GPU loss, ${cell.name}`, async ({ page }) => {
		test.setTimeout(2 * PAGE_WAIT_MS);
		const before = await leanOf(page, cell.query, 'medium');
		const after = await leanOf(page, `${cell.query}&lose-gpu`, 'medium');
		console.log(`the wind leans the card by ${before.toFixed(1)} pixels, then ${after.toFixed(1)}`);
		expect(before).toBeGreaterThan(LEAN);
		expect(after).toBeGreaterThan(before * LEAN_SHARE);
	});
