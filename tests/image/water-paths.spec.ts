// The water add-on's patterns on WebGL2, against WebGPU's compatibility mode. Both draw the same shader
// at the same quality. WebGL2 finds the difference between two pixels in another way at the edge of
// a triangle. A pattern that reads it there draws the mesh's edges on the water as a grid of thin lines.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

const WIDTH = 960;
const HEIGHT = 540;

/** The pixels of a sketch's held frame, WIDTH by HEIGHT. */
async function draw(page: Page, tier: Tier, sketch: string): Promise<Uint8Array> {
	const url = new URL(manifestRun('water-fall', tier, 'pipelined').path, 'http://localhost');
	url.searchParams.set('size', `${WIDTH}x${HEIGHT}`);
	url.searchParams.set('sketch', `/tests/pages/sketches/${sketch}`);
	const result = await loadResult(page, `${url.pathname}${url.search}`, 90_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	const data = new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
	expect(data.length).toBe(WIDTH * HEIGHT * 4);
	return data;
}

/** The share of the pixels inside a part of the picture whose color differs by more than `steps`. */
function apart(a: Uint8Array, b: Uint8Array, part: Part, steps: number): number {
	const [left, top, right, bottom] = part;
	let count = 0;
	for (let y = top; y < bottom; y++)
		for (let x = left; x < right; x++) {
			const i = (y * WIDTH + x) * 4;
			const by = (k: number) => Math.abs((a[i + k] as number) - (b[i + k] as number));
			if (Math.max(by(0), by(1), by(2)) > steps) count++;
		}
	return count / ((right - left) * (bottom - top));
}

/** The share of a part in which the dark rock behind the water shows. */
function bare(picture: Uint8Array, [left, top, right, bottom]: Part): number {
	let count = 0;
	for (let y = top; y < bottom; y++)
		for (let x = left; x < right; x++) {
			const i = (y * WIDTH + x) * 4;
			const brightness =
				0.2126 * (picture[i] as number) +
				0.7152 * (picture[i + 1] as number) +
				0.0722 * (picture[i + 2] as number);
			if (brightness < 35) count++;
		}
	return count / ((right - left) * (bottom - top));
}

/** A part of the picture, in pixels: left, top, right and bottom. */
type Part = readonly [left: number, top: number, right: number, bottom: number];

for (const [name, sketch, part, most] of [
	['a waterfall', 'waterfall-sketch.ts?view=near&spray=0', [380, 120, 580, 420], 0.07],
	[
		'a waterfall that stones part',
		'waterfall-sketch.ts?view=lip&spray=0&stones=on',
		[280, 200, 680, 500],
		0.07,
	],
	['near white water', 'water-options-sketch.ts?view=white', [0, 200, 960, 540], 0.05],
] as const)
	test(`${name} looks the same on WebGL2 as in compatibility mode`, async ({ page }) => {
		test.setTimeout(240_000);
		const webgl2 = await draw(page, 'webgl2', sketch);
		const compat = await draw(page, 'compat', sketch);
		const share = apart(webgl2, compat, part, 8);
		console.log(`${name}: ${(share * 100).toFixed(2)}% of its pixels differ on WebGL2`);
		expect(share).toBeLessThan(most);
	});

test('a trace of solid foam near the camera looks like plain foam, so the two meet with no edge', async ({
	page,
}) => {
	test.setTimeout(240_000);
	const sketch = 'water-options-sketch.ts?view=white&solid=';
	const plain = await draw(page, 'webgl2', `${sketch}0`);
	const trace = await draw(page, 'webgl2', `${sketch}0.02`);
	const share = apart(plain, trace, [0, 200, 960, 540], 12);
	console.log(`a trace of solid foam: ${(share * 100).toFixed(2)}% of the pixels differ`);
	expect(share).toBeLessThan(0.02);
});

test('a stone on the edge opens a gap in the falling water below it', async ({ page }) => {
	test.setTimeout(240_000);
	const sketch = 'waterfall-sketch.ts?view=lip&spray=0';
	const whole = await draw(page, 'webgl2', sketch);
	const parted = await draw(page, 'webgl2', `${sketch}&stones=on`);
	const share = apart(whole, parted, [280, 200, 680, 500], 24);
	console.log(`two stones on the edge: ${(share * 100).toFixed(2)}% of the pixels change`);
	expect(share).toBeGreaterThan(0.015);
	// Just under the edge the sheet is still whole and only thins beside a stone, so the river and the
	// fall meet with no wide hole between them.
	const open = bare(parted, [350, 210, 610, 235]);
	console.log(`two stones on the edge: rock shows in ${(open * 100).toFixed(2)}% under the edge`);
	expect(open).toBeLessThan(0.01);
	// The rest of the fall, far below the stones, stays as it is.
	expect(apart(whole, parted, [380, 520, 580, 540], 24)).toBeLessThan(0.1);
});

test('the front of a fall covers its back, with no squares where the two sides take turns', async ({
	page,
}) => {
	test.setTimeout(240_000);
	// Two draws lay the near side of the column over the far side from anywhere. One draw follows the
	// order of the mesh's triangles, and the two sides then take turns on top.
	const fall = await draw(page, 'webgpu', 'waterfall-sketch.ts?view=near&spray=0');
	const two = await draw(page, 'webgpu', 'waterfall-sketch.ts?view=near&spray=0&sides=two');
	const share = apart(fall, two, [0, 0, WIDTH, HEIGHT], 6);
	console.log(`a fall and its two sides in two draws: ${(share * 100).toFixed(2)}% apart`);
	expect(share).toBeLessThan(0.002);
});
