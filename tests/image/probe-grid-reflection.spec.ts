// The environment's reflection beside a light probe grid with a live bounce (D-512).
//
// A smooth metal box mirrors what stands to its left and right. In a deep street it faces two red
// walls, so the grid must take most of the environment's reflection away and leave the walls' red
// light. Over open ground the same box must keep its reflection. A grid without a live bounce must
// change no reflection, in the street or in the open.
//
// A metal ball in front of one wall checks the direction of the dimming, under an even sky. Its
// middle mirrors the open side and must stay brighter than its rim, which mirrors the wall. Near its
// bottom the reflection points straight down, where the horizon has no side. The dimming must pass
// that point smoothly, with no dark star.
//
// Water in a narrow lane, seen from above, mirrors the strip of sky between the walls. The probes
// hold soft light and spread the strip, so the water keeps a part of the sky, more in its middle
// than at its sides. A reflection probe must bring the whole strip back, with the grid as without
// it. Ground as rough as sand reflects a wide lobe, most of which the walls close off, so it must
// keep only the soft share of the sky, which is far less than the water keeps.
import { expect, type Page, test } from '@playwright/test';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';

test.describe.configure({ mode: 'parallel' });

const WIDTH = 480;
const HEIGHT = 270;
const SKETCH = '/tests/pages/sketches/probe-grid-reflection-sketch.ts';
/** The longest that one picture page may take. */
const PAGE_MS = 60_000;
/** The most that a reflection may move where it must stay, as a share of it. */
const KEPT = 0.05;
/** The most and the least of the reflection that may stay in the street. */
const DIMMED = [0.05, 0.6] as const;

/** An area of the picture: its left, top, right and bottom, as shares of the width and the height. */
type Area = readonly [number, number, number, number];
/** The box's two faces. */
const FACES: Area = [0.44, 0.42, 0.56, 0.58];
/** The ball's middle, which mirrors the open side, and its right rim, which mirrors the wall. */
const BALL_MIDDLE: Area = [0.46, 0.45, 0.54, 0.55];
const BALL_RIM: Area = [0.665, 0.45, 0.685, 0.55];
/** The ball's lower part, around the point whose reflection points straight down. */
const BALL_LOWER: Area = [0.42, 0.6, 0.58, 0.82];
/** The middle of the puddle, which mirrors the sky, and a part beside it, which mirrors a wall. */
const STRIP: Area = [0.47, 0.45, 0.53, 0.55];
const STRIP_EDGE: Area = [0.76, 0.45, 0.79, 0.55];
/** The largest step between two pixels of the ball's lower part, as a share of its light. */
const SMOOTH = 0.1;

/** One channel of a pixel, as linear light. */
function linear(pixels: Uint8Array, column: number, row: number, channel: number): number {
	const value = (pixels[4 * (row * WIDTH + column) + channel] ?? 0) / 255;
	return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

/** The mean linear red, green and blue of an area. */
function mean(pixels: Uint8Array, [left, top, right, bottom]: Area): [number, number, number] {
	const sum: [number, number, number] = [0, 0, 0];
	let count = 0;
	for (let row = Math.ceil(HEIGHT * top); row < HEIGHT * bottom; row++)
		for (let column = Math.ceil(WIDTH * left); column < WIDTH * right; column++) {
			for (const channel of [0, 1, 2] as const)
				sum[channel] += linear(pixels, column, row, channel);
			count++;
		}
	return [sum[0] / count, sum[1] / count, sum[2] / count];
}

/** The largest step in green between two pixels that touch, across or down an area. */
function largestStep(pixels: Uint8Array, [left, top, right, bottom]: Area): number {
	let largest = 0;
	for (let row = Math.ceil(HEIGHT * top); row < HEIGHT * bottom; row++)
		for (let column = Math.ceil(WIDTH * left); column < WIDTH * right; column++) {
			const here = linear(pixels, column, row, 1);
			const across = Math.abs(linear(pixels, column + 1, row, 1) - here);
			const down = Math.abs(linear(pixels, column, row + 1, 1) - here);
			largest = Math.max(largest, across, down);
		}
	return largest;
}

async function draw(page: Page, query: string, variant: string): Promise<Uint8Array> {
	const sketch = encodeURIComponent(`${SKETCH}?${variant}`);
	const path = `image.html?${query}&hold=0&size=${WIDTH}x${HEIGHT}&sketch=${sketch}`;
	const result = await loadResult(page, path, PAGE_MS);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
}

for (const gpu of ['webgpu', 'compat', 'webgl2']) {
	const query = `gpu=${gpu}&preset=high`;
	for (const place of ['street', 'open'] as const)
		testInOwnBrowser(
			`a live grid dims the environment's reflection in a ${place} alone, ${gpu}`,
			async ({ page }) => {
				test.setTimeout(3 * PAGE_MS);
				const view = `view=${place}`;
				const bare = mean(await draw(page, query, view), FACES);
				const plain = mean(await draw(page, query, `${view}&grid=plain`), FACES);
				const live = mean(await draw(page, query, `${view}&grid=live`), FACES);
				const share = live[1] / bare[1];
				const red = live[0] / live[2] / (bare[0] / bare[2]);
				console.log(
					`${gpu}, ${place}: a plain grid keeps ${(plain[1] / bare[1]).toFixed(3)} of the reflection, a live one ${share.toFixed(3)}, ${red.toFixed(2)} times as red`,
				);
				expect(bare[1]).toBeGreaterThan(0.01);
				expect(Math.abs(plain[1] / bare[1] - 1)).toBeLessThan(KEPT);
				if (place === 'open') {
					expect(Math.abs(share - 1)).toBeLessThan(KEPT);
				} else {
					expect(share).toBeGreaterThan(DIMMED[0]);
					expect(share).toBeLessThan(DIMMED[1]);
					// The light that takes the sky's place comes from the red walls.
					expect(red).toBeGreaterThan(1.1);
				}
			},
		);

	testInOwnBrowser(`the dimming follows the reflection around a ball, ${gpu}`, async ({ page }) => {
		test.setTimeout(PAGE_MS);
		const pixels = await draw(page, query, 'view=ball&grid=live');
		const middle = mean(pixels, BALL_MIDDLE)[1];
		const rim = mean(pixels, BALL_RIM)[1];
		const step = largestStep(pixels, BALL_LOWER) / middle;
		console.log(
			`${gpu}: the ball's middle is ${(middle / rim).toFixed(2)} times as bright as its rim, and its largest step between two pixels is ${step.toFixed(3)} of its light`,
		);
		expect(middle).toBeGreaterThan(rim * 1.25);
		expect(step).toBeLessThan(SMOOTH);
	});

	testInOwnBrowser(
		`a puddle keeps a part of the sky, and a reflection probe keeps it whole, ${gpu}`,
		async ({ page }) => {
			test.setTimeout(4 * PAGE_MS);
			const bare = await draw(page, query, 'view=puddle');
			const live = await draw(page, query, 'view=puddle&grid=live');
			const probe = await draw(page, query, 'view=puddle&probe');
			const both = await draw(page, query, 'view=puddle&probe&grid=live');
			const strip = (pixels: Uint8Array) => mean(pixels, STRIP)[1];
			const wall = (pixels: Uint8Array) => mean(pixels, STRIP_EDGE)[1];
			console.log(
				`${gpu}: the strip of sky is ${strip(bare).toFixed(3)}, ${strip(live).toFixed(3)} beside a live grid and ${strip(both).toFixed(3)} with a reflection probe too, where the wall beside it is ${wall(both).toFixed(3)}`,
			);
			expect(strip(live)).toBeLessThan(strip(bare) * 0.8);
			expect(strip(live)).toBeGreaterThan(strip(bare) * 0.4);
			expect(strip(live)).toBeGreaterThan(wall(live) * 1.1);
			expect(Math.abs(strip(both) / strip(probe) - 1)).toBeLessThan(0.02);
			expect(strip(both)).toBeGreaterThan(wall(both) * 2);
		},
	);

	/** The share of the sky that a puddle of `roughness` keeps beside a live grid. */
	const kept = async (page: Page, roughness: number) => {
		const view = `view=puddle&rough=${roughness}`;
		const bare = mean(await draw(page, query, view), STRIP)[1];
		return mean(await draw(page, query, `${view}&grid=live`), STRIP)[1] / bare;
	};

	testInOwnBrowser(
		`rough level ground in a lane keeps less of the sky than a puddle, ${gpu}`,
		async ({ page }) => {
			test.setTimeout(4 * PAGE_MS);
			const [smooth, rough] = [await kept(page, 0.05), await kept(page, 0.95)];
			console.log(
				`${gpu}: a puddle keeps ${smooth.toFixed(3)} of the sky, rough ground ${rough.toFixed(3)}`,
			);
			expect(rough).toBeLessThan(smooth * 0.75);
			expect(rough).toBeGreaterThan(smooth * 0.25);
		},
	);

	testInOwnBrowser(
		`damp level ground in a lane keeps the sky of a puddle, ${gpu}`,
		async ({ page }) => {
			test.setTimeout(4 * PAGE_MS);
			const [smooth, damp] = [await kept(page, 0.05), await kept(page, 0.4)];
			console.log(
				`${gpu}: a puddle keeps ${smooth.toFixed(3)} of the sky, damp ground ${damp.toFixed(3)}`,
			);
			expect(Math.abs(damp / smooth - 1)).toBeLessThan(0.1);
		},
	);
}
