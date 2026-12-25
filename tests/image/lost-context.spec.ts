// A lost GPU comes back with nothing in it, so everything that the engine made for itself has to be
// made again: the programs and maps of the sky, the clouds and the reflection probe, the water, the
// waterfall and the shadows. A scene that holds them all must show each of them again.
import { expect, type Page, test } from '@playwright/test';
import { ENGINE_MODES } from '../lib/engine-checks.ts';
import { pageResult } from '../lib/page-result.ts';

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
 * The most that the mean color of a part may change, in levels of 255. The water moves between the
 * two pictures. A part that lost the sky, the probe or the shadows changes by far more.
 */
const NEAR = 8;
/**
 * The least share of the waterfall's own light that must come back. Its spray drifts, so no part of
 * it is the same in two pictures, but the whole of it stays about as bright.
 */
const SPRAY_SHARE = 0.5;
/** How long a picture of the waterfall waits, in seconds: longer than its mist lives. */
const MIST_SECONDS = 10;

/** The mean color of each part of a live page's picture. */
async function partsOf(page: Page, switches: string, without = '', seconds = 1) {
	// The loss lowers the quality for a while, which ?tier=off keeps away from the picture. The waterfall's
	// textures come from code, so ?copies keeps the texels that they need after the loss.
	const sketch = encodeURIComponent(`./sketches/lost-context-sketch.ts?without=${without}`);
	await page.goto(
		`scene.html?gpu=webgl2&preset=medium&tier=off&copies&seconds=${seconds}&sketch=${sketch}&${switches}`,
	);
	const result = await pageResult<Picture>(page, 120_000);
	expect(result.error).toBeUndefined();
	expect(result.failures).toEqual([]);
	const pixels = Buffer.from(result.pixels, 'base64');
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

/** The most that a color channel differs between the same part of two pictures, for each part. */
const differences = (one: number[][], other: number[][]) =>
	one.map((color, part) =>
		Math.max(...color.map((level, c) => Math.abs(level - (other[part]?.[c] as number)))),
	);

/** How much the waterfall changes a picture of the scene, over all its parts. */
const added = (withFall: number[][], bare: number[][]) =>
	differences(withFall, bare).reduce((sum, part) => sum + part, 0);

for (const mode of ENGINE_MODES)
	test(`the whole scene comes back after the WebGL2 context is lost, ${mode.name}`, async ({
		page,
	}) => {
		test.setTimeout(240_000);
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
