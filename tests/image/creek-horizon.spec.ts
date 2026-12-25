// Creek's sea of cloud at a low sun, on the three GPU paths. The light shafts, the sea's hidden
// floor, the far sea and the sky must meet without a line: neither where the floor ends nor at the
// horizon may the picture's brightness step from one row to the next. Seen from straight above, no
// ring may show round the cliff, where the near sea's own detail ends.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

const SKETCH = '/tests/pages/sketches/creek-horizon-sketch.ts';
const [WIDTH, HEIGHT] = [1280, 720];
/** The columns, side by side, whose middle step counts, so no single billow or the sun's disc does. */
const COLUMNS = 16;
/** The rows between two that are compared: a line may lie across two rows. */
const APART = 2;
/** The most levels of 255 by which the brightness of two such rows may differ. */
const STEP = 3;
/** The same at Low, where no shafts soften the light, so rows of far billows show more contrast. */
const LOW_STEP = 6.5;
/**
 * The rows round the horizon, and the most levels by which a step there may stand out from the steps
 * a few rows above and below it. The sky fades over many rows and far heaps of cloud slope there, so
 * only a step that its neighbors do not share is a line.
 */
const HORIZON = { from: 322, to: 356, beside: 6 };
const HORIZON_STEP = 2;

/** The brightness of the pixel that starts at a byte, in levels of 255. */
const luminance = (pixels: Buffer, at: number): number =>
	0.2126 * (pixels[at] ?? 0) + 0.7152 * (pixels[at + 1] ?? 0) + 0.0722 * (pixels[at + 2] ?? 0);

/**
 * The largest step between two rows close together, in levels, and its row, from the row `from` up to
 * the row `to` of the picture. With `beside`, each step counts by how far it stands out from the mean
 * of the steps that many rows above and below it.
 */
function largestStep(
	pixels: Buffer,
	width: number,
	from: number,
	to: number,
	beside = 0,
): { step: number; row: number } {
	const band = Math.floor(width / COLUMNS);
	const rowOf = (y: number) =>
		Array.from({ length: COLUMNS }, (_, column) => {
			let sum = 0;
			for (let x = column * band; x < (column + 1) * band; x++) {
				sum += luminance(pixels, 4 * (y * width + x));
			}
			return sum / band;
		});
	let largest = { step: 0, row: 0 };
	const first = from - APART - beside;
	const rows = Array.from({ length: to + beside - first }, (_, k) => rowOf(first + k));
	const stepAt = (y: number, column: number) =>
		(rows[y - first]?.[column] ?? 0) - (rows[y - APART - first]?.[column] ?? 0);
	for (let y = from; y < to; y++) {
		const steps = Array.from({ length: COLUMNS }, (_, column) =>
			beside === 0
				? stepAt(y, column)
				: stepAt(y, column) - (stepAt(y - beside, column) + stepAt(y + beside, column)) / 2,
		).sort((a, b) => a - b);
		const step = Math.abs(((steps[COLUMNS / 2 - 1] ?? 0) + (steps[COLUMNS / 2] ?? 0)) / 2);
		if (step > largest.step) largest = { step, row: y };
	}
	return largest;
}

/** The least mean difference, in levels, between the sea's pixels a few columns apart. */
const BILLOWS = 0.5;
/** The columns between two such pixels. */
const BESIDE = 24;

/** How much the picture's brightness changes along its lower rows, in levels: the sea's billows. */
function billows(pixels: Buffer, width: number, height: number): number {
	let sum = 0;
	let count = 0;
	for (let y = Math.round(height * 0.7); y < height; y++)
		for (let x = BESIDE; x < width; x++, count++) {
			const at = 4 * (y * width + x);
			sum += Math.abs(luminance(pixels, at) - luminance(pixels, at - 4 * BESIDE));
		}
	return sum / count;
}

/**
 * The rings that the view from above compares, by their distance from the cliff's middle and their
 * width, in pixels: a band round the edge of the disc where the near sea stands higher. Farther in,
 * the rings are short, so single billows would move their means.
 */
const RINGS = { from: 190, to: 282, wide: 4 };
/** The most levels by which a ring's mean brightness may differ from the next ring's. */
const RING_STEP = 2;

interface Frame {
	error?: string;
	width: number;
	height: number;
	pixels: string;
}

/** The low sun's scene as one GPU path draws it. */
async function draw(
	page: Page,
	tier: string,
	query: string,
	preset = 'high',
): Promise<Frame & { data: Buffer }> {
	const sketch = encodeURIComponent(SKETCH + query).replaceAll('%2F', '/');
	await page.goto(
		`/tests/pages/image.html?gpu=${tier}&hold=0.25&preset=${preset}&size=${WIDTH}x${HEIGHT}&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, 200_000);
	expect(frame.error).toBeUndefined();
	const data = Buffer.from(frame.pixels, 'base64');
	const relief = billows(data, frame.width, frame.height);
	console.log(`HORIZON ${tier} ${query}: billows ${relief.toFixed(2)}`);
	expect(relief, 'the sea of cloud is in the picture').toBeGreaterThan(BILLOWS);
	return { ...frame, data };
}

/** The largest step between two neighboring rings round the picture's middle, in levels. */
function largestRing(pixels: Buffer, width: number, height: number): { step: number; at: number } {
	const count = Math.floor((RINGS.to - RINGS.from) / RINGS.wide);
	const sums = new Float64Array(count);
	const counts = new Float64Array(count);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const ring = Math.floor(
				(Math.hypot(x - width / 2, y - height / 2) - RINGS.from) / RINGS.wide,
			);
			if (ring < 0 || ring >= count) continue;
			sums[ring] = (sums[ring] ?? 0) + luminance(pixels, 4 * (y * width + x));
			counts[ring] = (counts[ring] ?? 0) + 1;
		}
	let largest = { step: 0, at: 0 };
	for (let k = 1; k < count; k++) {
		const step = Math.abs(
			(sums[k] ?? 0) / (counts[k] ?? 1) - (sums[k - 1] ?? 0) / (counts[k - 1] ?? 1),
		);
		if (step > largest.step) largest = { step, at: RINGS.from + k * RINGS.wide };
	}
	return largest;
}

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	for (const [name, query, preset] of [
		['evening', '?hour=17.8', 'high'],
		['morning', '?hour=6.2', 'high'],
		['evening, with half the slices of the shafts', '?hour=17.8&slices=32', 'high'],
		['evening, with the shafts of a low view', '?hour=17.8&garden', 'high'],
		['dusk', '?hour=18.4', 'high'],
		['dusk, away from the sun', '?hour=18.4&turn=180', 'high'],
		['evening at Low', '?hour=17.8', 'low'],
		['morning at Low', '?hour=6.2', 'low'],
	] as const)
		test(`${tier}: no line crosses the sea toward the horizon: ${name}`, async ({ page }) => {
			test.setTimeout(240_000);
			const { data, width, height } = await draw(page, tier, query, preset);
			const whole = largestStep(data, width, APART, height);
			const horizon = largestStep(data, width, HORIZON.from, HORIZON.to, HORIZON.beside);
			console.log(
				`HORIZON ${tier} ${preset} ${query}: largest step ${whole.step.toFixed(2)} at row ${whole.row}, at the horizon ${horizon.step.toFixed(2)} at row ${horizon.row}`,
			);
			const limit = preset === 'low' ? LOW_STEP : STEP;
			expect.soft(whole.step, `the step at row ${whole.row}`).toBeLessThan(limit);
			expect
				.soft(horizon.step, `the step at row ${horizon.row}, at the horizon`)
				.toBeLessThan(HORIZON_STEP);
		});

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	for (const hour of [17.2, 17.8])
		test(`${tier}: no ring shows round the cliff from above at ${hour} h`, async ({ page }) => {
			test.setTimeout(240_000);
			const { data, width, height } = await draw(page, tier, `?above&hour=${hour}`);
			const { step, at } = largestRing(data, width, height);
			console.log(`HORIZON ${tier} above ${hour}: largest ring ${step.toFixed(2)} at ${at} pixels`);
			expect.soft(step, `the step ${at} pixels from the middle`).toBeLessThan(RING_STEP);
		});
