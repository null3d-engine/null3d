// Creek's sea of cloud at a low sun, on the three GPU paths. The light shafts, the sea's hidden
// floor, the far sea and the sky must meet without a line: neither where the floor ends nor at the
// horizon may the picture's brightness step from one row to the next. Seen from straight above, no
// ring may show round the cliff, where the near sea's own detail ends. The flat sheet that the
// governor's lowest tier draws for the far sea must meet the sky without a bright edge too.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';
import { COLUMNS, columnMeans, luminance, strongestLine } from '../lib/row-lines.ts';

test.describe.configure({ mode: 'parallel' });

const SKETCH = '/tests/pages/sketches/creek-horizon-sketch.ts';
const [WIDTH, HEIGHT] = [1280, 720];
/** The rows between two that are compared: a line may lie across two rows. */
const APART = 2;
/** The most levels of 255 by which the brightness of two such rows may differ. */
const STEP = 3;
/** The same at Low, where no shafts soften the light, so rows of far billows show more contrast. */
const LOW_STEP = 6.5;
/** The rows round the horizon, where no line may show, sharp or soft. */
const HORIZON = { from: 322, to: 356 };

/**
 * The largest step between two rows close together, in levels, and its row. Each row counts by the
 * middle step of its columns, so no single billow or the sun's disc does.
 */
function largestStep(means: readonly Float64Array[]): { step: number; row: number } {
	let largest = { step: 0, row: 0 };
	for (let y = APART; y < means.length; y++) {
		const above = means[y - APART];
		const steps = means[y]?.map((value, column) => value - (above?.[column] ?? 0)).sort();
		const step = Math.abs(((steps?.[COLUMNS / 2 - 1] ?? 0) + (steps?.[COLUMNS / 2] ?? 0)) / 2);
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

/** Rows of sky over the horizon, which lies at row 329, and the first rows of the sea under it. */
const [SKY, SEA] = [
	{ from: 312, to: 318 },
	{ from: 330, to: 342 },
];

/** The mean brightness of a band of rows, in levels. */
function bandMean(means: readonly Float64Array[], band: { from: number; to: number }): number {
	const rows = means.slice(band.from, band.to);
	return rows.reduce((sum, row) => sum + row.reduce((a, b) => a + b) / COLUMNS, 0) / rows.length;
}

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
	switches = '',
): Promise<Frame & { data: Buffer }> {
	const sketch = encodeURIComponent(SKETCH + query).replaceAll('%2F', '/');
	await page.goto(
		`/tests/pages/image.html?gpu=${tier}&hold=0.25&preset=${preset}&size=${WIDTH}x${HEIGHT}${switches}&sketch=${sketch}`,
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
			const { data, width } = await draw(page, tier, query, preset);
			const means = columnMeans(data, width);
			const whole = largestStep(means);
			const line = strongestLine(means, HORIZON.from, HORIZON.to);
			console.log(
				`HORIZON ${tier} ${preset} ${query}: largest step ${whole.step.toFixed(2)} at row ${whole.row}, at the horizon ${line.levels.toFixed(2)} levels over ${line.rows} rows at row ${line.row}, ${line.share.toFixed(2)} of a line`,
			);
			const limit = preset === 'low' ? LOW_STEP : STEP;
			expect.soft(whole.step, `the step at row ${whole.row}`).toBeLessThan(limit);
			expect
				.soft(line.share, `the line over ${line.rows} rows at row ${line.row}, at the horizon`)
				.toBeLessThan(1);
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

// By day and by moonlight the sea is brighter than the sky, so its first rows must still have the
// dome's color. A sheet with its own light there stands out by 29 levels at noon and 7 at night.
for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	for (const [name, hour, limit] of [
		['noon', 12, 20],
		['night', 22, 3.5],
	] as const)
		test(`${tier}: the flat sheet of cloud has no bright edge at the horizon: ${name}`, async ({
			page,
		}) => {
			test.setTimeout(240_000);
			const { data, width } = await draw(page, tier, `?hour=${hour}`, 'low', '&tier=lowest');
			const means = columnMeans(data, width);
			const edge = bandMean(means, SEA) - bandMean(means, SKY);
			console.log(`HORIZON ${tier} sheet ${name}: the sea's edge ${edge.toFixed(2)} levels`);
			expect(Math.abs(edge), 'the levels between the sea and the sky').toBeLessThan(limit);
		});
