// What two parts of the water add to a picture, in a live engine. The image tests keep pictures of the
// same scene. This spec measures each part against the scene without it. The colors that things leave
// in the water must lie straight below them, and none may lie on the water behind them. The light that
// falls on the bed must stay off the water's own underside.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

test.describe.configure({ mode: 'parallel' });

const SKETCH = '/tests/pages/sketches/water-options-sketch.ts';
/** The software GPU draws half-width pictures of the same views. */
const SCALE = SOFTWARE_GPU ? 0.5 : 1;
/** The share of a pixel count that a picture of that scale holds. */
const AREA = SCALE * SCALE;
/**
 * The extra share that a blur-sensitive fault limit allows at half size: the half-size picture's
 * blur leaves up to 9 per cent more pixels changed behind the things than its area share allows.
 */
const FAULT_SLACK = 1.2;

/** The longest that one picture page may take. */
const PAGE_MS = 100_000;

interface Picture {
	readonly width: number;
	readonly height: number;
	readonly data: Uint8Array;
}

/** The pixels of a view of the scene with its switches, `width` pixels wide at 16 to 9. */
async function draw(
	page: Page,
	tier: Tier,
	view: string,
	width = Math.round(640 * SCALE),
): Promise<Picture> {
	const height = Math.round((width * 9) / 16);
	const url = new URL(manifestRun('water-ball', tier, 'pipelined').path, 'http://localhost');
	url.searchParams.set('size', `${width}x${height}`);
	url.searchParams.set('preset', SOFTWARE_GPU ? 'low' : 'high');
	// The low preset's smaller reflection would blur the picture more, so the software GPU keeps
	// the high preset's half-size reflection.
	url.searchParams.set('sketch', `${SKETCH}?view=${view}${SOFTWARE_GPU ? '&reflection=0.5' : ''}`);
	const result = await loadResult(page, `${url.pathname}${url.search}`, PAGE_MS);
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
/** The pixels either side of a thing that its soft rim reaches, scaled with the picture. */
const RIM = Math.max(1, Math.round(3 * SCALE));

function columns(colors: Picture, gray: Picture): Set<number> {
	const things = new Set<number>();
	for (let x = 0; x < colors.width; x++)
		for (let y = 0; y < colors.height; y++)
			if (change(colors, gray, x, y) > THING) {
				for (let near = x - RIM; near <= x + RIM; near++) things.add(near);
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

const TIERS = ['webgpu', 'compat', 'webgl2'] as const;

for (const tier of TIERS) {
	// The nearer things of the second view stand in rougher water, which rocks their images a little.
	for (const [view, most] of [
		['ball', 20],
		['thin', 1000],
	] as const)
		testInOwnBrowser(
			`things reflect straight below them in the view ${view} on ${tier}`,
			async ({ page }) => {
				test.setTimeout(2 * PAGE_MS);
				const colors = await draw(page, tier, view);
				const gray = await draw(page, tier, `${view}&gray`);
				const { below, beside } = reflections(colors, gray);
				console.log(
					`water on ${tier}: ${view} reflects ${below} pixels below and ${beside} beside`,
				);
				expect(below).toBeGreaterThan(1000 * AREA);
				expect(beside).toBeLessThan(most * AREA);
			},
		);

	// The bank hides the water that many of the mirror's reads look for, and no read can pass beside it.
	// The sky's light must not fill in for them, since the water there mirrors dark hills.
	testInOwnBrowser(`a near bank keeps the reflections beyond it on ${tier}`, async ({ page }) => {
		test.setTimeout(2 * PAGE_MS);
		const bank = await draw(page, tier, 'bank', Math.round(1600 * SCALE));
		const open = await draw(page, tier, 'bank&bare', Math.round(1600 * SCALE));
		const edge = Math.floor(rowOf(2.4, 6.5, 1.65) * bank.height) - 4;
		let wrong = 0;
		for (let y = 0; y < edge; y++)
			for (let x = 0; x < bank.width; x++) if (change(bank, open, x, y) > 13) wrong++;
		console.log(`water on ${tier}: a near bank changes ${wrong} pixels beyond it`);
		expect(wrong).toBeLessThan(5300 * AREA);
	});

	// The mirror's blur grows with the ground that a pixel covers, so a small picture reaches further.
	// Rough water keeps a few faint dashes, and a hill's mirrored edge moves behind the widest balls.
	// The fault limit falls with the picture's area, with a fifth more for the blur: at half size,
	// rough from 5 m changes 1344 pixels behind the things, against the 1800 allowed, and a
	// one-per-cent shift of the reflection changes 6407.
	for (const { view, width, up, most } of [
		{ view: 'row', width: Math.round(800 * SCALE), up: 2.4, most: 500 * AREA * FAULT_SLACK },
		{ view: 'row', width: Math.round(1600 * SCALE), up: 2.4, most: 1500 * AREA * FAULT_SLACK },
		{ view: 'rough', width: Math.round(1600 * SCALE), up: 1.2, most: 2000 * AREA * FAULT_SLACK },
		{ view: 'rough', width: Math.round(1600 * SCALE), up: 2.4, most: 2500 * AREA * FAULT_SLACK },
		{ view: 'rough', width: Math.round(1600 * SCALE), up: 5, most: 6000 * AREA * FAULT_SLACK },
	])
		testInOwnBrowser(
			`no thing reflects in the water behind it in the view ${view} from ${up} m, ${width} pixels wide, on ${tier}`,
			async ({ page }) => {
				test.setTimeout(3 * PAGE_MS);
				const colors = await draw(page, tier, `${view}&eye=${up}`, width);
				const gray = await draw(page, tier, `${view}&eye=${up}&gray`, width);
				const waterline = Math.floor(rowOf(up, 14) * colors.height) - 1;
				const bare = await draw(page, tier, `${view}&eye=${up}&bare`, width);
				const wrong = behind(colors, gray, bare, waterline);
				const { below } = reflections(colors, gray);
				console.log(
					`water on ${tier}: ${view} from ${up} m at ${width} changes ${wrong} pixels behind the things, which reflect in ${below}`,
				);
				expect(below).toBeGreaterThan(1000 * AREA);
				expect(wrong).toBeLessThan(most);
			},
		);

	testInOwnBrowser(
		`the bed's light stays off the water's underside on ${tier}`,
		async ({ page }) => {
			test.setTimeout(2 * PAGE_MS);
			const lit = await draw(page, tier, 'mirror&plain');
			const dim = await draw(page, tier, 'mirror&plain&dim');
			// The upper rows show the underside of the surface alone, and the lower rows the bed.
			const above = moved(lit, dim, 0, Math.round(120 * SCALE), 2);
			const bed = moved(lit, dim, Math.round(230 * SCALE), lit.height, 2);
			console.log(`water on ${tier}: the bed's light moves ${above} pixels above and ${bed} below`);
			expect(above).toBe(0);
			expect(bed).toBeGreaterThan(10_000 * AREA);
		},
	);
}
