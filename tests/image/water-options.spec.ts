// What two parts of the water add to a picture, in a live engine. The image tests keep pictures of the
// same scene. This spec measures each part against the scene without it. The colors that things leave
// in the water must lie straight below them, and none may lie on the water behind them. The light that
// falls on the bed must stay off the water's own underside.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

const SKETCH = '/tests/pages/sketches/water-options-sketch.ts';

interface Picture {
	readonly width: number;
	readonly height: number;
	readonly data: Uint8Array;
}

/** The pixels of a view of the scene with its switches, `width` pixels wide at 16 to 9. */
async function draw(page: Page, tier: Tier, view: string, width = 640): Promise<Picture> {
	const height = (width * 9) / 16;
	const url = new URL(manifestRun('water-ball', tier, 'pipelined').path, 'http://localhost');
	url.searchParams.set('size', `${width}x${height}`);
	url.searchParams.set('sketch', `${SKETCH}?view=${view}`);
	const result = await loadResult(page, `${url.pathname}${url.search}`, 90_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	const data = new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
	expect(data.length).toBe(width * height * 4);
	return { width, height, data };
}

/** How far the pixel at a column and a row moves between two pictures, in steps of 255. */
function change(a: Picture, b: Picture, x: number, y: number): number {
	const i = (y * a.width + x) * 4;
	const by = (k: number) => Math.abs((a.data[i + k] as number) - (b.data[i + k] as number));
	return Math.max(by(0), by(1), by(2));
}

/** The pixels in some rows whose color moves by more than `steps` of 255. */
function moved(a: Picture, b: Picture, from: number, to: number, steps: number): number {
	let count = 0;
	for (let y = from; y < to; y++)
		for (let x = 0; x < a.width; x++) if (change(a, b, x, y) > steps) count++;
	return count;
}

/** A thing changes its own pixels by more than this, and its image in the water by less. */
const THING = 60;

/**
 * How many pixels the things' colors reach in the water below them, beside them and behind them. The
 * columns of a thing are those that it changes strongly. The water above the highest thing's top lies
 * behind them all.
 */
function reflections(colors: Picture, gray: Picture) {
	const { width, height } = colors;
	const things = new Set<number>();
	let top = height;
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++)
			if (change(colors, gray, x, y) > THING) {
				top = Math.min(top, y - 2);
				for (let near = x - 3; near <= x + 3; near++) things.add(near);
			}
	const count = { below: 0, beside: 0, behind: 0 };
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const by = change(colors, gray, x, y);
			if (by <= 5 || by > THING) continue;
			count[y < top ? 'behind' : things.has(x) ? 'below' : 'beside']++;
		}
	return count;
}

for (const tier of ['webgpu', 'compat', 'webgl2'] as const) {
	// Nearer things stand in rougher water, which rocks their images a little to the sides.
	for (const { view, width, below, beside, behind } of [
		{ view: 'ball', width: 640, below: 1000, beside: 20, behind: 50 },
		{ view: 'thin', width: 640, below: 1000, beside: 1000, behind: 50 },
		{ view: 'behind', width: 800, below: 1000, beside: 100, behind: 50 },
		{ view: 'rough', width: 800, below: 1000, beside: 2000, behind: 100 },
	])
		test(`things reflect straight below them in the view ${view} on ${tier}`, async ({ page }) => {
			test.setTimeout(240_000);
			const colors = await draw(page, tier, view, width);
			const gray = await draw(page, tier, `${view}&gray`, width);
			const count = reflections(colors, gray);
			console.log(
				`water on ${tier}: ${view} reflects ${count.below} pixels below, ${count.beside} beside and ${count.behind} behind`,
			);
			expect(count.below).toBeGreaterThan(below);
			expect(count.beside).toBeLessThan(beside);
			expect(count.behind).toBeLessThan(behind);
		});

	test(`the bed's light stays off the water's underside on ${tier}`, async ({ page }) => {
		test.setTimeout(240_000);
		const lit = await draw(page, tier, 'mirror&plain');
		const dim = await draw(page, tier, 'mirror&plain&dim');
		// The upper rows show the underside of the surface alone, and the lower rows the bed.
		const above = moved(lit, dim, 0, 120, 2);
		const bed = moved(lit, dim, 230, lit.height, 2);
		console.log(`water on ${tier}: the bed's light moves ${above} pixels above and ${bed} below`);
		expect(above).toBe(0);
		expect(bed).toBeGreaterThan(10_000);
	});
}
