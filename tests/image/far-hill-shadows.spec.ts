// The height map's far sun shadow on the terrain add-on's valley floor, beyond the last shadow
// cascade, and in volumetric fog at a low sun. The same scenes draw with the hill, with the hill
// but the far shadow off, and with the hill removed; the valley floor and the fog's air must be
// darker below the hill, and lit without it, on both GPU paths.
import { expect, test } from '@playwright/test';
import { lightSquares } from '../lib/light-squares.ts';

/** The rows of squares from the picture's foot up that hold the valley floor or the near air. */
const GROUND_ROWS = 6;
/** The squares across one row of the picture, as `lightSquares` splits it. */
const COLUMNS = 32;
/** The columns under the hill's shadow, and ones well outside it that stay in the sun. */
const SHADED = [13, 14, 15, 16, 17, 18];
const LIT = [
	...Array.from({ length: 9 }, (_, k) => k),
	...Array.from({ length: 9 }, (_, k) => 23 + k),
];
/** The fog view sees a wider strip of shade and its lit surroundings. */
const FOG_SHADED = Array.from({ length: 10 }, (_, k) => 11 + k);
const FOG_LIT = [
	...Array.from({ length: 5 }, (_, k) => k),
	...Array.from({ length: 5 }, (_, k) => 27 + k),
];
/** The columns under the cascade caster and the hill, in the handover-band view. */
const HANDOVER = Array.from({ length: 10 }, (_, k) => 11 + k);

/** The most light that the hill's shade leaves in the valley floor, and in the fog. */
const SHADED_SURFACE = 0.2;
const SHADED_AIR = 0.4;

const median = (values: readonly number[]) =>
	[...values].sort((a, b) => a - b)[values.length >> 1] ?? Number.NaN;

/** The squares of `values` in the given columns, over every row of the band. */
function columns(values: readonly number[], at: readonly number[], rows = GROUND_ROWS): number[] {
	const picked: number[] = [];
	for (let row = 0; row < rows; row++)
		for (const column of at) picked.push(values[row * COLUMNS + column] ?? Number.NaN);
	return picked;
}

/** The light of each square in `shaded`, as a share of the same square in `open`. */
function shareOf(shaded: readonly number[], open: readonly number[]): number[] {
	return shaded.map((value, k) => value / (open[k] ?? 1));
}

const TIERS = [
	['Low', 'steps=16&'],
	['High', ''],
	['Ultra', 'steps=32&'],
] as const;

test.describe('far hill shadows', () => {
	for (const gpu of ['webgpu', 'webgl2']) {
		for (const [tier, steps] of TIERS) {
			test(`a far hill shades the valley floor past the cascades at ${tier} on ${gpu}`, async ({
				page,
			}) => {
				test.setTimeout(300_000);
				const light = (query: string) =>
					lightSquares(page, gpu, `far-hill-shadow-sketch.ts?${steps}${query}`, GROUND_ROWS);
				const open = await light('hill=off&');
				const control = await light('far=off&');
				const shaded = await light('');
				// Without the hill the valley floor lies in the sun, as bright as the hillless control.
				const removed = columns(shareOf(control, open), SHADED);
				expect(median(removed)).toBeGreaterThan(0.8);
				// The hill's height-map shadow darkens the valley floor under it.
				const under = columns(shareOf(shaded, control), SHADED);
				expect(median(under)).toBeLessThan(SHADED_SURFACE);
				expect(Math.max(...under)).toBeLessThan(0.5);
				// The valley floor outside the shadow stays in the sun.
				const beside = columns(shareOf(shaded, control), LIT);
				expect(median(beside)).toBeGreaterThan(0.9);
			});
		}

		test(`a cascade shadow crossfades with the hill shadow in the last fade band on ${gpu}`, async ({
			page,
		}) => {
			test.setTimeout(300_000);
			const light = (query: string) =>
				lightSquares(page, gpu, `far-hill-shadow-sketch.ts?handover=on&${query}`, 1);
			const open = await light('hill=off&box=off&');
			const boxOnly = await light('hill=off&box=on&');
			const both = await light('hill=on&box=on&');
			// The hidden caster shades the band in the cascade map alone.
			const cascade = columns(shareOf(boxOnly, open), HANDOVER, 1);
			expect(median(cascade)).toBeLessThan(0.8);
			expect(median(cascade)).toBeGreaterThan(0.1);
			// Both shadows darken the same floor without lighting a handover band between them.
			const overlap = columns(shareOf(both, boxOnly), HANDOVER, 1);
			expect(median(overlap)).toBeLessThan(0.15);
		});

		test(`the hill shades the evening air in the volumetric fog on ${gpu}`, async ({ page }) => {
			test.setTimeout(300_000);
			const light = (query: string) =>
				lightSquares(page, gpu, `far-hill-shadow-sketch.ts?fog=on&${query}`, GROUND_ROWS);
			const open = await light('hill=off&');
			const control = await light('far=off&');
			const shaded = await light('');
			// Without the hill the fog's air lies in the sun, as bright as the hillless control.
			expect(median(shareOf(control, open))).toBeGreaterThan(0.8);
			// The hill's height-map shadow darkens the fog's air under it.
			const ratio = shareOf(shaded, control);
			const under = columns(ratio, FOG_SHADED);
			expect(median(under)).toBeLessThan(SHADED_AIR);
			expect(Math.max(...under)).toBeLessThan(0.7);
			// The air outside the hill's strip stays in the sun.
			const beside = columns(ratio, FOG_LIT);
			expect(median(beside)).toBeGreaterThan(0.9);
			expect(Math.min(...beside)).toBeGreaterThan(0.8);
		});
	}
});
