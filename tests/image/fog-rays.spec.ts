// Rays in distant haze: the lit fog reads the cloud shadow map, so patches of cloud shade the sun's
// light in the fog by their own place along the view ray, and rays between the clouds show. The
// page draws a dark plain through lit fog under broken clouds, with cloud shadows on and off, and
// with a mean-only control that keeps the shadows' strength but shrinks their map's reach so every
// cell takes the map's mean. The on picture must vary across the screen with the cloud patches,
// and its pattern must differ from the mean-only control's; on a build that scales the fog by one
// mean, the two pictures have the same pattern. Needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	tier: string;
	hdr: boolean;
	width: number;
	height: number;
	pixels: string;
}

const PAGE_MS = 180_000;
/** The block grid across the middle of the view, where the fog lies over the plain. */
const REGION = { x: [120, 520], y: [120, 270], columns: 10, rows: 6 } as const;

/** The mean encoded brightness of each block in the region. */
function blocks({ width, pixels }: Frame): number[][] {
	const bytes = Buffer.from(pixels, 'base64');
	const out: number[][] = [];
	const stepX = (REGION.x[1] - REGION.x[0]) / REGION.columns;
	const stepY = (REGION.y[1] - REGION.y[0]) / REGION.rows;
	for (let row = 0; row < REGION.rows; row++) {
		const line: number[] = [];
		for (let column = 0; column < REGION.columns; column++) {
			let sum = 0;
			let count = 0;
			for (let y = Math.round(REGION.y[0] + row * stepY); y < REGION.y[0] + (row + 1) * stepY; y++)
				for (
					let x = Math.round(REGION.x[0] + column * stepX);
					x < REGION.x[0] + (column + 1) * stepX;
					x++
				) {
					const at = (y * width + x) * 4;
					sum +=
						0.2126 * (bytes[at] as number) +
						0.7152 * (bytes[at + 1] as number) +
						0.0722 * (bytes[at + 2] as number);
					count++;
				}
			line.push(sum / Math.max(count, 1));
		}
		out.push(line);
	}
	return out;
}

async function draw(page: Page, gpu: string, shade: 'on' | 'off' | 'mean'): Promise<Frame> {
	await page.goto(`fog-rays.html?gpu=${gpu}&shade=${shade}`);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	return frame;
}

/** The block grid scaled to a mean of one, so a scale on the whole picture cancels. */
function normalized(grid: number[][]): number[] {
	const flat = grid.flat();
	const average = flat.reduce((sum, value) => sum + value, 0) / flat.length;
	return flat.map((value) => value / Math.max(average, 1e-6));
}

// The march that takes the shade is one shader for every path, and the picture test
// cloud-shadows-fog draws it on each, so this comparison runs on one.
for (const gpu of ['webgl2'])
	test(`the fog's sun light follows the cloud shade across the view on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(3 * PAGE_MS);
		const on = await draw(page, gpu, 'on');
		expect(on.hdr, 'the path draws the volumetric fog').toBe(true);
		const off = await draw(page, gpu, 'off');
		const meanOnly = await draw(page, gpu, 'mean');
		const withShade = blocks(on);
		const clear = blocks(off);
		const ratios: number[] = [];
		let lit = 0;
		let kept = 0;
		for (let row = 0; row < REGION.rows; row++)
			for (let column = 0; column < REGION.columns; column++) {
				const a = (withShade[row] as number[])[column] as number;
				const b = (clear[row] as number[])[column] as number;
				lit += a;
				kept += b;
				ratios.push((a + 1) / (b + 1));
			}
		const mean = ratios.reduce((sum, value) => sum + value, 0) / ratios.length;
		const spread = Math.sqrt(
			ratios.reduce((sum, value) => sum + (value - mean) ** 2, 0) / ratios.length,
		);
		const low = Math.min(...ratios);
		const high = Math.max(...ratios);
		const mine = normalized(withShade);
		const control = normalized(blocks(meanOnly));
		const pattern =
			mine.reduce((sum, value, index) => sum + Math.abs(value - (control[index] as number)), 0) /
			mine.length;
		console.log(
			`FOGRAYS ${gpu}: mean -> on ${(lit / ratios.length).toFixed(1)} off ${(kept / ratios.length).toFixed(1)}, ratio mean ${mean.toFixed(3)} spread ${spread.toFixed(3)} range ${low.toFixed(3)}..${high.toFixed(3)}, mean-control pattern ${pattern.toFixed(4)}`,
		);
		// The clouds hold back some sun light from the fog, and the shade varies with the cloud
		// patches along the rays rather than shading all the fog by one number.
		expect(mean, 'clouds dim the fog light on average').toBeLessThan(0.97);
		expect(spread, 'the cloud shade varies across the fog').toBeGreaterThan(0.02);
		expect(high - low, 'bright gaps and dark patches stand side by side').toBeGreaterThan(0.08);
		// A build that dims every cell by the map's mean gives the same pattern as this control.
		expect(
			pattern,
			'the per-cell cloud map changes the pattern from the mean-only control',
		).toBeGreaterThan(0.02);
	});
