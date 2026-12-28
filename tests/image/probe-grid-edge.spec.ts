// The light of a floor that runs out of a light probe grid's box (D-507, D-512).
//
// The box ends in the middle of the picture, beside a wall that runs on. Past the box, the
// environment must light the floor as it does with no grid, and the floor's reflection must be
// whole again. The change must take place smoothly over one probe spacing, from one spacing past the last
// probes, with no line. A grid whose probes see no sky stands for a closed room, and its edge probes must
// light the floor beyond as they light it at the box's side.
import { expect, type Page, test } from '@playwright/test';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';

const WIDTH = 480;
const HEIGHT = 270;
const SKETCH = '/tests/pages/sketches/probe-grid-edge-sketch.ts';
/** The longest that one picture page may take. */
const PAGE_MS = 60_000;
/** The most that the floor past the box may differ from the floor with no grid, as a share of it. */
const SAME = 0.01;
/** The least change of the light from inside the box to outside, as a share of the light outside. */
const CHANGE = 0.15;
/** The most of the whole change that may take place between two columns of pixels. */
const STEP = 0.12;
/** The columns well inside the box, at its side, and well past it, as shares of the width. */
const INSIDE = 0.4;
const SIDE = 0.5;
const OUTSIDE = 0.75;

/** The mean linear light of each column of pixels, over a few rows along the middle of the floor. */
async function floor(page: Page, query: string, variant: string): Promise<number[]> {
	const sketch = encodeURIComponent(`${SKETCH}?${variant}`);
	const path = `image.html?${query}&hold=0&size=${WIDTH}x${HEIGHT}&sketch=${sketch}`;
	const result = await loadResult(page, path, PAGE_MS);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	const pixels = new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
	const rows = [-4, -3, -2, -1, 0, 1, 2, 3].map((row) => HEIGHT / 2 + row);
	return Array.from({ length: WIDTH }, (_, column) => {
		let sum = 0;
		for (const row of rows) {
			const value = (pixels[4 * (row * WIDTH + column) + 1] ?? 0) / 255;
			sum += value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
		}
		return sum / rows.length;
	});
}

const at = (light: number[], share: number) => light[Math.round(WIDTH * share)] ?? 0;

for (const gpu of ['webgpu', 'compat', 'webgl2']) {
	const query = `gpu=${gpu}&preset=high`;

	for (const [surface, kinds] of [
		['matte', ['live', 'plain']],
		['metal', ['live']],
	] as const)
		testInOwnBrowser(
			`the environment takes over past a probe grid's box, ${gpu}, ${surface}`,
			async ({ page }) => {
				test.setTimeout((1 + kinds.length) * PAGE_MS);
				const bare = await floor(page, query, surface);
				for (const kind of kinds) {
					const light = await floor(page, query, `${surface}&grid=${kind}`);
					const change = at(light, OUTSIDE) - at(light, INSIDE);
					let step = 0;
					for (let column = Math.round(WIDTH * INSIDE); column < WIDTH * OUTSIDE; column++)
						step = Math.max(step, Math.abs((light[column + 1] ?? 0) - (light[column] ?? 0)));
					console.log(
						`${gpu}, ${surface} floor, ${kind} grid: ${at(light, INSIDE).toFixed(3)} inside, ${at(light, SIDE).toFixed(3)} at the side, ${at(light, OUTSIDE).toFixed(3)} outside, where no grid gives ${at(bare, OUTSIDE).toFixed(3)}; the largest step is ${((100 * step) / Math.abs(change)).toFixed(1)}% of the change`,
					);
					expect(Math.abs(at(light, OUTSIDE) / at(bare, OUTSIDE) - 1)).toBeLessThan(SAME);
					expect(Math.abs(change)).toBeGreaterThan(at(bare, OUTSIDE) * CHANGE);
					expect(step / Math.abs(change)).toBeLessThan(STEP);
				}
			},
		);

	testInOwnBrowser(
		`a closed probe grid lights past its box as it does at its side, ${gpu}`,
		async ({ page }) => {
			test.setTimeout(2 * PAGE_MS);
			const closed = await floor(page, query, 'matte&grid=closed');
			expect(Math.abs(at(closed, OUTSIDE) / at(closed, SIDE) - 1)).toBeLessThan(0.1);
			expect(at(closed, OUTSIDE)).toBeLessThan(at(await floor(page, query, 'matte'), OUTSIDE) / 2);
		},
	);
}
