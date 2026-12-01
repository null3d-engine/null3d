// Screen-space bounce light in the room with a polished metal floor and a white diffuse box on it.
// A metal reflects all of its color as specular light, not light that it sends every way, so the
// diffuse gather must leave the metal floor's screen color out. Before the surface term, the
// gather bounced the floor's reflection of the red wall onto the box, and the red and green walls'
// colors mixed there.
//
// The bake and the screen-space light both light the box with the red wall's diffuse light, so the
// test compares the two against each other: the box's red-minus-green in the bounce picture must
// stay within a level of the bake's. A gather that read the metal floor's specular color moves the
// box past that, in the direction of the floor's reflection.
import { expect, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { compareImages } from '../../packages/cli/src/compare.js';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

/** The pictures' size, which the manifest's bounce tests draw. */
const WIDTH = 480;
const HEIGHT = 270;
/** The threshold that counts a moved pixel: a two-step change in a channel counts, and one does not. */
const MOVED = 1 / 255;
/** The share of the frame that the bounce light must move to count as drawn. */
const MOVES = 0.02;
/**
 * How far the white box's red-minus-green may lie from the bake's, in 8-bit levels. The bake holds
 * the red wall's diffuse light on the box but not the metal floor's reflection, so a gather that
 * reads the floor's specular color moves the figure past this. A screen-space estimate differs from
 * a bake by up to four levels on the existing bounce test's floor boxes, so this comparison takes
 * the same allowance; the drawing sets the final figure.
 */
const MATCH = 4.0;
/**
 * The white box's front face, inside its projected outline by a little, so the floor beside it and
 * the back wall are left out. The face spans about columns 0.31 to 0.38 and rows 0.55 to 0.67 of
 * the picture at the sketch's camera.
 */
const BOX = { left: 0.315, right: 0.375, top: 0.575, bottom: 0.66 };

type Picture = { width: number; height: number; data: Uint8Array };

/** One load of the room with `variant`, as its picture. */
async function draw(
	page: import('@playwright/test').Page,
	tier: Tier,
	variant: 'off' | 'bounce' | 'grid',
): Promise<Picture> {
	const run = manifestRun(`bounce-gloss-${variant}`, tier, 'pipelined');
	const result = await loadResult(page, run.path, 90_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	const data = new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
	expect(data.length).toBe(WIDTH * HEIGHT * 4);
	return { width: WIDTH, height: HEIGHT, data };
}

/** The mean of red minus green over a box of columns `left` to `right`, rows `top` to `bottom`. */
function redness(
	picture: Picture,
	left: number,
	right: number,
	top: number,
	bottom: number,
): number {
	let sum = 0;
	let count = 0;
	for (let row = Math.floor(top * HEIGHT); row < Math.floor(bottom * HEIGHT); row++)
		for (let column = Math.floor(left * WIDTH); column < Math.floor(right * WIDTH); column++) {
			const at = 4 * (row * WIDTH + column);
			sum += (picture.data[at] ?? 0) - (picture.data[at + 1] ?? 0);
			count++;
		}
	return count > 0 ? sum / count : 0;
}

/** The share of two pictures that differs past a threshold. */
function share(a: Picture, b: Picture, threshold: number): number {
	const image = (picture: Picture) => ({
		width: picture.width,
		height: picture.height,
		data: picture.data,
	});
	return compareImages(image(a), image(b), threshold).share;
}

// Compatibility mode draws the 8-bit path, whose copy holds the display's color, so it draws no
// bounce light and has nothing to send to the box.
for (const tier of ['webgpu', 'webgl2'] as const)
	test(`the metal floor sends no specular light to the white box, ${tier}`, async ({ page }) => {
		const off = await draw(page, tier, 'off');
		const bounce = await draw(page, tier, 'bounce');
		const grid = await draw(page, tier, 'grid');

		const bounceRed = redness(bounce, BOX.left, BOX.right, BOX.top, BOX.bottom);
		const gridRed = redness(grid, BOX.left, BOX.right, BOX.top, BOX.bottom);
		const moved = share(bounce, off, MOVED);
		console.log(
			`${tier}: the white box's red-minus-green is ${bounceRed.toFixed(2)} with the bounce light, ` +
				`${gridRed.toFixed(2)} with the bake; the light moves ${(moved * 100).toFixed(2)} per cent of the frame`,
		);
		// The room's own diffuse light still moves the picture, so a missing bounce fails here.
		expect(moved).toBeGreaterThan(MOVES);
		// The metal floor's reflection must not reach the box. The bake holds none of it.
		expect(Math.abs(bounceRed - gridRed)).toBeLessThanOrEqual(MATCH);
	});
