// The sea behind a boat, on every GPU path. The water bends the view of the bed, and where the bent
// view lands on the hull the pixel shows the bed straight behind it. A long bend so drew the hull's
// outline on the water behind the boat, with the bed's rocks twice. The water behind the boat must
// look as it does with no boat there. The water's color also belongs to the bed that the pixel shows,
// so no pale line runs along the hull. A thing under the water that is a pixel or two wide keeps its own
// color all the same, or it would vanish from the water.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

const WIDTH = 960;
const HEIGHT = 540;
/**
 * The water behind the boat, in pixels: left, top, right and bottom, clear of the hull itself and of
 * the rows beside it, where the bed spreads out up to the hull.
 */
const BEHIND = [350, 216, 620, 258] as const;
/** The round hull and the water around it, in the same order. */
const ROUND = [250, 200, 700, 400] as const;
/** How much brighter than the open sea a pixel is that shows a thing, or bare bed, of 255. */
const PALE = 30;
/**
 * The rope and the sand bar close under the water, from a boat's height and from a swimmer's: the
 * middle row of each, half the rows that it covers, and half its length in pixels.
 */
const THIN = {
	'a boat': {
		query: '',
		pale: PALE,
		things: {
			rope: { row: 332, around: 30, half: 140 },
			'sand bar': { row: 422, around: 30, half: 180 },
		},
	},
	'a swimmer': {
		query: '&low',
		pale: 12,
		things: {
			rope: { row: 290, around: 6, half: 160 },
			'sand bar': { row: 306, around: 7, half: 180 },
		},
	},
} as const;

async function draw(page: Page, tier: Tier, query: string): Promise<Uint8Array> {
	const url = new URL(manifestRun('water-fall', tier, 'pipelined').path, 'http://localhost');
	url.searchParams.set('size', `${WIDTH}x${HEIGHT}`);
	url.searchParams.set('sketch', `/tests/pages/sketches/ocean-hull-sketch.ts${query}`);
	const result = await loadResult(page, `${url.pathname}${url.search}`, 90_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
}

for (const tier of ['webgpu', 'webgl2', 'compat'] as const)
	test(`a boat draws no copy of its outline on the water behind it, on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(240_000);
		const boat = await draw(page, tier, '');
		const open = await draw(page, tier, '?hull=off');
		const [left, top, right, bottom] = BEHIND;
		let apart = 0;
		for (let y = top; y < bottom; y++)
			for (let x = left; x < right; x++) {
				const at = (y * WIDTH + x) * 4;
				if (
					[0, 1, 2].some((c) => Math.abs((boat[at + c] as number) - (open[at + c] as number)) > 8)
				)
					apart++;
			}
		const share = apart / ((right - left) * (bottom - top));
		console.log(`${tier}: the boat changes ${(share * 100).toFixed(2)}% of the water behind it`);
		expect(share).toBeLessThan(0.01);
	});

for (const soft of ['0.12', '2.5'])
	for (const tier of ['webgpu', 'webgl2', 'compat'] as const)
		test(`no pale line of bare bed runs along a round hull where the sea fades over ${soft} m, on ${tier}`, async ({
			page,
		}) => {
			test.setTimeout(240_000);
			// The water takes red out of the bed's light first and the hull holds little of it, so a pixel
			// redder than any of the open sea there shows the bed without its water.
			const boat = await draw(page, tier, `?hull=round&soft=${soft}`);
			const open = await draw(page, tier, `?hull=off&soft=${soft}`);
			const [left, top, right, bottom] = ROUND;
			let sea = 0;
			let pale = 0;
			for (const step of ['sea', 'boat'])
				for (let y = top; y < bottom; y++)
					for (let x = left; x < right; x++) {
						const at = (y * WIDTH + x) * 4;
						if (step === 'sea') sea = Math.max(sea, open[at] as number);
						else if ((boat[at] as number) > sea + 10) pale++;
					}
			console.log(`${tier}, soft over ${soft} m: ${pale} pale pixels round the hull`);
			expect(pale).toBeLessThan(4);
		});

for (const [eye, { query, pale, things }] of Object.entries(THIN))
	for (const tier of ['webgpu', 'webgl2', 'compat'] as const)
		test(`a rope and a sand bar close under the water stay in sight of ${eye}, on ${tier}`, async ({
			page,
		}) => {
			test.setTimeout(240_000);
			const thin = await draw(page, tier, `?hull=off&thin=on${query}`);
			const open = await draw(page, tier, `?hull=off${query}`);
			for (const [name, { row, around, half }] of Object.entries(things)) {
				let seen = 0;
				for (let x = WIDTH / 2 - half; x < WIDTH / 2 + half; x++) {
					let most = 0;
					for (let y = row - around; y < row + around; y++) {
						const at = (y * WIDTH + x) * 4;
						for (const c of [0, 1, 2])
							most = Math.max(most, (thin[at + c] as number) - (open[at + c] as number));
					}
					if (most > pale) seen++;
				}
				const share = seen / (2 * half);
				console.log(
					`${tier}, ${eye}: the ${name} shows in ${(share * 100).toFixed(1)}% of its length`,
				);
				expect(share).toBeGreaterThan(0.95);
			}
		});
