// A lost GPU comes back with nothing in it, so everything that the engine made for itself has to be
// made again: the programs and maps of the sky, the clouds and the reflection probe, the water, the
// waterfall and the shadows. A scene that holds them all must show each of them again. The add-ons
// draw their pictures again too, such as the spray's and the waves', since a desktop keeps no copy.
import { expect, type Page, test } from '@playwright/test';
import { modeCells } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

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

/** The wait for one live-scene page. */
const PAGE_WAIT_MS = 60_000;

/** The picture of a live page that draws `sketch`. */
async function pictureOf(page: Page, sketch: string, switches: string, seconds = 1) {
	// The loss lowers the quality for a while, which ?tier=off keeps away from the picture.
	await page.goto(
		`scene.html?preset=medium&tier=off&seconds=${seconds}&sketch=${encodeURIComponent(sketch)}&${switches}`,
	);
	const result = await pageResult<Picture>(page, PAGE_WAIT_MS);
	expect(result.error).toBeUndefined();
	expect(result.failures).toEqual([]);
	return { ...result, pixels: Buffer.from(result.pixels, 'base64') };
}

/** The mean color of each part of a live page's picture. */
async function partsOf(page: Page, switches: string, without = '', seconds = 1) {
	const sketch = `./sketches/lost-context-sketch.ts?without=${without}`;
	const { pixels, ...result } = await pictureOf(page, sketch, switches, seconds);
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
async function leanOf(page: Page, switches: string): Promise<number> {
	const { pixels, width, height } = await pictureOf(
		page,
		'./sketches/wind-loss-sketch.ts',
		switches,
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

const CASES = modeCells({ compat: false }).map(({ gpu, mode }) => ({
	name:
		gpu === 'webgl2'
			? `the WebGL2 context is lost, ${mode.name}`
			: `the WebGPU device is lost, ${mode.name}`,
	query: `gpu=${gpu}&${mode.query}`,
}));

for (const mode of CASES)
	test(`the whole scene comes back after ${mode.name}`, async ({ page }) => {
		test.setTimeout(4 * PAGE_WAIT_MS);
		const lost = `${mode.query}&lose-gpu`;
		const before = await partsOf(page, mode.query, 'fall');
		const after = await partsOf(page, lost, 'fall');
		const changed = differences(after, before).flatMap((most, part) =>
			most > NEAR
				? [
						`part ${part % ACROSS}, ${Math.floor(part / ACROSS)}: ${before[part]?.map(Math.round)} to ${after[part]?.map(Math.round)}`,
					]
				: [],
		);
		expect(changed).toEqual([]);
		const spray = added(await partsOf(page, mode.query, '', MIST_SECONDS), before);
		const again = added(await partsOf(page, lost, '', MIST_SECONDS), after);
		console.log(
			`the waterfall adds ${spray.toFixed(0)} levels before the loss, ${again.toFixed(0)} after`,
		);
		expect(again).toBeGreaterThan(spray * SPRAY_SHARE);
	});

for (const mode of CASES)
	test(`the wind blows again after ${mode.name}`, async ({ page }) => {
		test.setTimeout(4 * PAGE_WAIT_MS);
		const before = await leanOf(page, mode.query);
		const after = await leanOf(page, `${mode.query}&lose-gpu`);
		console.log(`the wind leans the card by ${before.toFixed(1)} pixels, then ${after.toFixed(1)}`);
		expect(before).toBeGreaterThan(LEAN);
		expect(after).toBeGreaterThan(before * LEAN_SHARE);
	});
