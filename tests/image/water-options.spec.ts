// What two parts of the water add to a picture, in a live engine. The image tests keep pictures of the
// same scene. This spec measures each part against the scene without it. The colors that things leave
// in the water must lie straight below them, and none may lie on the water behind them. The light that
// falls on the bed must stay off the water's own underside.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

test.describe.configure({ mode: 'parallel' });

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

/** The columns that a thing covers, with a margin for its soft rim. */
function columns(colors: Picture, gray: Picture): Set<number> {
	const things = new Set<number>();
	for (let x = 0; x < colors.width; x++)
		for (let y = 0; y < colors.height; y++)
			if (change(colors, gray, x, y) > THING) {
				for (let near = x - 3; near <= x + 3; near++) things.add(near);
				break;
			}
	return things;
}

/** How many pixels the things' colors reach in the water below them and beside them. */
function reflections(colors: Picture, gray: Picture): { below: number; beside: number } {
	const things = columns(colors, gray);
	const count = { below: 0, beside: 0 };
	for (let x = 0; x < colors.width; x++)
		for (let y = 0; y < colors.height; y++) {
			const by = change(colors, gray, x, y);
			if (by > 5 && by <= THING) count[things.has(x) ? 'below' : 'beside']++;
		}
	return count;
}

/**
 * How many pixels of water above the row `waterline` change when things stand in front of them. That
 * water lies behind the things, where it cannot reflect them, so it must look as it does without them.
 * A thing's own pixels and the soft rim around them do not count.
 */
function behind(colors: Picture, gray: Picture, bare: Picture, waterline: number): number {
	const { width } = colors;
	const own = new Uint8Array(width * waterline);
	for (let y = 0; y < waterline; y++)
		for (let x = 0; x < width; x++)
			if (change(colors, gray, x, y) > THING)
				for (let row = Math.max(y - 2, 0); row <= Math.min(y + 2, waterline - 1); row++)
					own.fill(1, row * width + Math.max(x - 2, 0), row * width + Math.min(x + 3, width));
	let count = 0;
	for (let y = 0; y < waterline; y++)
		for (let x = 0; x < width; x++)
			if (!own[y * width + x] && change(colors, bare, x, y) > 10) count++;
	return count;
}

/**
 * The share of the picture's height at which a point shows, `away` meters from the camera and `height`
 * meters above the water. The camera stands `up` meters above it, and looks half a meter over the water
 * 20 m away.
 */
function rowOf(up: number, away: number, height = 0): number {
	const pitch = Math.atan((up - 0.5) / 20);
	const drop = up - height;
	const ahead = away * Math.cos(pitch) + drop * Math.sin(pitch);
	const rise = away * Math.sin(pitch) - drop * Math.cos(pitch);
	return 0.5 * (1 - rise / ahead / Math.tan((25 * Math.PI) / 180));
}

for (const tier of ['webgpu', 'compat', 'webgl2'] as const) {
	// The nearer things of the second view stand in rougher water, which rocks their images a little.
	for (const [view, most] of [
		['ball', 20],
		['thin', 1000],
	] as const)
		test(`things reflect straight below them in the view ${view} on ${tier}`, async ({ page }) => {
			test.setTimeout(360_000);
			const colors = await draw(page, tier, view);
			const gray = await draw(page, tier, `${view}&gray`);
			const { below, beside } = reflections(colors, gray);
			console.log(`water on ${tier}: ${view} reflects ${below} pixels below and ${beside} beside`);
			expect(below).toBeGreaterThan(1000);
			expect(beside).toBeLessThan(most);
		});

	// The bank hides the water that many of the mirror's reads look for, and no read can pass beside it.
	// The sky's light must not fill in for them, since the water there mirrors dark hills.
	test(`a near bank keeps the reflections beyond it on ${tier}`, async ({ page }) => {
		test.setTimeout(360_000);
		const bank = await draw(page, tier, 'bank', 1600);
		const open = await draw(page, tier, 'bank&bare', 1600);
		const edge = Math.floor(rowOf(2.4, 6.5, 1.65) * bank.height) - 4;
		let wrong = 0;
		for (let y = 0; y < edge; y++)
			for (let x = 0; x < bank.width; x++) if (change(bank, open, x, y) > 13) wrong++;
		console.log(`water on ${tier}: a near bank changes ${wrong} pixels beyond it`);
		expect(wrong).toBeLessThan(5300);
	});

	// The mirror's blur grows with the ground that a pixel covers, so a small picture reaches further.
	// Rough water keeps a few faint dashes, and a hill's mirrored edge moves behind the widest balls.
	for (const { view, width, up, most } of [
		{ view: 'row', width: 800, up: 2.4, most: 500 },
		{ view: 'row', width: 1600, up: 2.4, most: 1500 },
		{ view: 'rough', width: 1600, up: 1.2, most: 2000 },
		{ view: 'rough', width: 1600, up: 2.4, most: 2500 },
		{ view: 'rough', width: 1600, up: 5, most: 6000 },
	])
		test(`no thing reflects in the water behind it in the view ${view} from ${up} m, ${width} pixels wide, on ${tier}`, async ({
			page,
		}) => {
			test.setTimeout(360_000);
			const colors = await draw(page, tier, `${view}&eye=${up}`, width);
			const gray = await draw(page, tier, `${view}&eye=${up}&gray`, width);
			const waterline = Math.floor(rowOf(up, 14) * colors.height) - 1;
			const bare = await draw(page, tier, `${view}&eye=${up}&bare`, width);
			const wrong = behind(colors, gray, bare, waterline);
			const { below } = reflections(colors, gray);
			console.log(
				`water on ${tier}: ${view} from ${up} m at ${width} changes ${wrong} pixels behind the things, which reflect in ${below}`,
			);
			expect(below).toBeGreaterThan(1000);
			expect(wrong).toBeLessThan(most);
		});

	test(`the bed's light stays off the water's underside on ${tier}`, async ({ page }) => {
		test.setTimeout(360_000);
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
