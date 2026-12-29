// Water and thick glass near the screen's edge, where the bent view leaves the picture (D-122).
//
// The bed's color gives its place, so each pixel tells which part of the bed it shows. Toward the
// edge the bed must move on in every step of a few pixels. If it turns back, the picture folds like
// a mirror. If it stands still, the edge's last pixels repeat in streaks. The pace may change only
// a little from one step to the next, so no line shows where the bend starts to get shorter.
//
// While the camera turns down, the bed at the screen's foot must pass at an even pace. A second view
// in the right half of the canvas has no picture of the bed to read, and must not change what the
// camera's own view shows beside it. Compatibility mode draws FXAA (D-499), whose taps blend the two
// views across the seam, so the columns beside the seam there are left out of the comparison.
import { expect, type Page, test } from '@playwright/test';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';

const WIDTH = 480;
const HEIGHT = 270;
const SKETCH = '/tests/pages/sketches/refraction-edge-sketch.ts';
/** The length of a step along the picture, in pixels, and how many lines beside it average out. */
const STEP = 15;
const BESIDE = 24;
/** The longest that one picture page may take. */
const PAGE_MS = 60_000;
/** The most that the bed's pace may change from one step to the next, as a factor. */
const PACE = 2;

/**
 * The views to draw. The low ones pass the screen's foot. Each of the others leans the water or the
 * glass toward one side and one end of the screen, so together they pass all four edges.
 */
const VIEWS = [
	'view=low',
	'view=low&small',
	'view=down',
	'view=down&flip',
	'view=glass',
	'view=glass&flip',
];

/** One channel of a pixel, as linear light. */
function linear(pixels: Uint8Array, column: number, row: number, channel: number): number {
	const value = (pixels[4 * (row * WIDTH + column) + channel] ?? 0) / 255;
	return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

/**
 * The bed's place, from 0 to 1 across it, over the steps of a line of the picture: red is its x and
 * green its z. Blue is the same everywhere on the bed, so it takes the water's own share out.
 */
function places(
	pixels: Uint8Array,
	along: 'down' | 'across',
	from: number,
	to: number,
	middle: number,
): number[] {
	const result: number[] = [];
	for (let start = to - STEP; start >= from; start -= STEP) {
		let sum = 0;
		for (let k = 0; k < STEP; k++)
			for (let side = 0; side < BESIDE; side++) {
				const [column, row, channel] =
					along === 'down' ? [middle + side, start + k, 1] : [start + k, middle + side, 0];
				sum += linear(pixels, column, row, channel) / linear(pixels, column, row, 2);
			}
		result.unshift(sum / (STEP * BESIDE));
	}
	return result;
}

/** The steps between neighbors of a list. */
const steps = (values: number[]) =>
	values.slice(1).map((value, index) => value - (values[index] ?? 0));

/** Checks that every step goes on, at a pace near its neighbor's. */
function checkEven(moves: number[], what: string): void {
	const paces = steps(moves.map((move) => Math.log2(Math.max(move, 1e-6)))).map(Math.abs);
	console.log(
		`${what}: the bed moves on by ${Math.min(...moves).toFixed(4)} to ${Math.max(...moves).toFixed(4)} a step, and its pace changes by up to ${(2 ** Math.max(...paces)).toFixed(2)} times`,
	);
	expect.soft(Math.min(...moves), `${what}: the bed never turns back`).toBeGreaterThan(0);
	expect.soft(2 ** Math.max(...paces), `${what}: the bed's pace`).toBeLessThan(PACE);
}

async function draw(page: Page, gpu: string, variant: string): Promise<Uint8Array> {
	const sketch = encodeURIComponent(`${SKETCH}?${variant}`);
	const path = `image.html?gpu=${gpu}&preset=high&hold=0&size=${WIDTH}x${HEIGHT}&sketch=${sketch}`;
	const result = await loadResult(page, path, PAGE_MS);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
}

for (const gpu of ['webgpu', 'compat', 'webgl2']) {
	for (const views of [VIEWS.slice(0, 3), VIEWS.slice(3)])
		testInOwnBrowser(
			`the bed under water and glass runs on to the screen's edge, ${gpu}, ${views.join(' and ')}`,
			async ({ page }) => {
				test.setTimeout(views.length * PAGE_MS);
				for (const view of views) {
					const pixels = await draw(page, gpu, view);
					// The upper half of the low view shows the bed farther away than its colors tell apart.
					const top = view.startsWith('view=low') ? HEIGHT / 2 : 0;
					for (const middle of [40, 228, 416])
						checkEven(
							steps(places(pixels, 'down', top, HEIGHT, middle)),
							`${gpu}, ${view}, down column ${middle}`,
						);
					if (top > 0) continue;
					for (const middle of [40, 123, 206])
						checkEven(
							steps(places(pixels, 'across', 0, WIDTH, middle)),
							`${gpu}, ${view}, across row ${middle}`,
						);
				}
			},
		);

	// The two groups share turn 6, so every change of pace between two turns is checked once.
	for (const turns of [
		[0, 2, 4, 6],
		[6, 8, 10],
	])
		testInOwnBrowser(
			`the bed at the screen's foot passes evenly as the camera turns, ${gpu}, ${turns.join(' to ')}`,
			async ({ page }) => {
				test.setTimeout(turns.length * PAGE_MS);
				const foot: number[] = [];
				for (const turn of turns)
					foot.push(
						...places(
							await draw(page, gpu, `view=low&turn=${turn}`),
							'down',
							HEIGHT - STEP,
							HEIGHT,
							228,
						),
					);
				checkEven(steps(foot), `${gpu}, the foot of a turning camera`);
			},
		);

	testInOwnBrowser(
		`a second view leaves the camera's own water as it is, ${gpu}`,
		async ({ page }) => {
			test.setTimeout(2 * PAGE_MS);
			const alone = await draw(page, gpu, 'view=low');
			const split = await draw(page, gpu, 'view=low&split');
			const seam = gpu === 'compat' ? 2 : 0;
			const middle = WIDTH / 2;
			let changed = 0;
			let light = 0;
			for (let row = 0; row < HEIGHT; row++)
				for (let column = 0; column < WIDTH; column++) {
					const at = 4 * (row * WIDTH + column);
					if (column >= middle) {
						if (column >= middle + seam) light = Math.max(light, split[at + 2] ?? 0);
					} else if (
						column < middle - seam &&
						[0, 1, 2].some((channel) => alone[at + channel] !== split[at + channel])
					)
						changed++;
				}
			expect(changed).toBe(0);
			expect(light).toBeLessThan(3);
		},
	);
}
