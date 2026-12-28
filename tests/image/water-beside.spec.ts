// The bed behind a rock that stands out of the water, on every GPU path. Water bends the view of its
// bed, and close over the rock's outline the bent view lands on the rock, which hides the bed there.
// The picture then showed the bed with no bend, so it jumped along a line in the shape of the rock's
// edge. The bed's green rises evenly here, so a jump is a step between two rows. The bed spreads out to
// about twice its size beside the rock, so its green rises about half as fast there. A row that repeats
// up to the rock draws streaks, and its green hardly rises at all.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

test.describe.configure({ mode: 'parallel' });

const WIDTH = 960;
const HEIGHT = 540;
/** The rows over the rock's outline that the bend can reach, past the outline's own soft pixels. */
const [FIRST, LAST] = [3, 40];
/** The rows beside the outline over which the green must rise, and the least share of open water's rise. */
const NEXT = 8;
const RISE = 0.3;
/** The most that a step may exceed the open water's largest, as a factor. */
const STEP = 1.6;
/** How much brighter than open water a pixel is that shows the pale bed with too little water over it. */
const PALE = 10;
/**
 * The pale pixels that each path may draw. In the river, a line along the rock's far side is over 200
 * pixels long, and WebGL2 keeps about that many on the outline without it. In the lake, a pale band
 * under the rock's near side covers over 1,400, and a thin rim of a few hundred may stay.
 */
const PALE_MOST = {
	river: { webgpu: 60, webgl2: 300, compat: 60 },
	lake: { webgpu: 400, webgl2: 400, compat: 400 },
} as const;

/** The share of open water's green under which a pixel has lost the light of the bed. */
const LOST = 0.5;
/** How much brighter than open water a pixel is that shows a white thing. */
const WHITE = 60;

async function draw(page: Page, tier: Tier, query: string): Promise<Uint8Array> {
	const url = new URL(manifestRun('water-fall', tier, 'pipelined').path, 'http://localhost');
	url.searchParams.set('size', `${WIDTH}x${HEIGHT}`);
	url.searchParams.set('sketch', `/tests/pages/sketches/water-beside-sketch.ts${query}`);
	const result = await loadResult(page, `${url.pathname}${url.search}`, 90_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
}

/** The largest step between two rows over the rock, and how far the green rises right beside it. */
function readRows(picture: Uint8Array, tops: readonly [x: number, top: number][]) {
	const green = (x: number, y: number) => picture[(y * WIDTH + x) * 4 + 1] as number;
	let [step, rise] = [0, 0];
	for (const [x, top] of tops) {
		for (let y = top - FIRST; y > top - LAST; y--)
			step = Math.max(step, Math.abs(green(x, y - 1) - green(x, y)));
		rise += (green(x, top - FIRST - NEXT) - green(x, top - FIRST)) / tops.length;
	}
	return { step, rise };
}

for (const [water, query] of [
	['the sea', '?water=ocean'],
	['a river', '?water=river'],
	['a lake whose shape gives its bed', '?water=lake'],
] as const)
	for (const tier of ['webgpu', 'webgl2', 'compat'] as const)
		test(`the bed of ${water} runs on up to a rock with no jump, on ${tier}`, async ({ page }) => {
			test.setTimeout(240_000);
			const rock = await draw(page, tier, query);
			const open = await draw(page, tier, `${query}&rock=off`);
			// The rock's top row in each column over its middle.
			const tops: [number, number][] = [];
			for (let x = WIDTH / 2 - 60; x <= WIDTH / 2 + 60; x += 4)
				for (let y = 0; y < HEIGHT; y++)
					if ((rock[(y * WIDTH + x) * 4] as number) > 128) {
						tops.push([x, y]);
						break;
					}
			expect(tops).toHaveLength(31);
			const [beside, plain] = [readRows(rock, tops), readRows(open, tops)];
			console.log(
				`${tier}, ${water}: largest step ${beside.step}, in open water ${plain.step}; ` +
					`rise beside the rock ${beside.rise.toFixed(1)}, in open water ${plain.rise.toFixed(1)}`,
			);
			expect(plain.step).toBeGreaterThan(0);
			expect(beside.step).toBeLessThanOrEqual(plain.step * STEP);
			expect(beside.rise).toBeGreaterThan(plain.rise * RISE);
		});

for (const [water, tier] of (['river', 'lake'] as const).flatMap((water) =>
	(['webgpu', 'webgl2', 'compat'] as const).map((tier) => [water, tier] as const),
))
	test(`no pale line runs along a rock in a ${water}, on ${tier}`, async ({ page }) => {
		test.setTimeout(240_000);
		// The rock is black, so its outline can only darken the water around it.
		const rock = await draw(page, tier, `?water=${water}&pale`);
		const open = await draw(page, tier, `?water=${water}&pale&rock=off`);
		let [pale, dark] = [0, 0];
		for (let at = 1; at < rock.length; at += 4) {
			const more = (rock[at] as number) - (open[at] as number);
			if (more > PALE) pale++;
			if (more < -PALE) dark++;
		}
		console.log(`${tier}, a ${water}: ${pale} pale pixels, ${dark} on the rock`);
		expect(dark).toBeGreaterThan(10_000);
		expect(pale).toBeLessThan(PALE_MOST[water][tier]);
	});

// The board and the ropes are white, so nothing in the scene can darken the water. A dark row under a
// straight edge is a pixel whose view reads the water's own distance wrong, and so takes the bed for
// far deeper than it is.
for (const camera of ['a camera', 'a camera without perspective'] as const)
	for (const tier of ['webgpu', 'webgl2', 'compat'] as const)
		test(`no dark row runs under a straight edge, for ${camera} on ${tier}`, async ({ page }) => {
			test.setTimeout(240_000);
			const query = `?water=river&pale${camera === 'a camera' ? '' : '&flat'}`;
			const things = await draw(page, tier, `${query}&straight`);
			const open = await draw(page, tier, `${query}&rock=off`);
			let [lost, white] = [0, 0];
			for (let at = 1; at < things.length; at += 4) {
				const green = things[at] as number;
				const water = open[at] as number;
				if (green < water * LOST) lost++;
				if (green > water + WHITE) white++;
			}
			console.log(`${tier}, ${camera}: ${lost} dark pixels, ${white} on the board and the ropes`);
			expect(white).toBeGreaterThan(10_000);
			expect(lost).toBe(0);
		});
