// White water close to the camera, in bands from the weakest to full strength, on every GPU path. Its
// bubbles close up where the water breaks most, so no net of dark holes shows there. In the middle
// bands small holes stay open between the threads, or the foam would read as flat paint. The bands'
// strengths say where to look, since a net of holes makes the foam around it look thin.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { STRENGTHS, WIDE } from '../pages/sketches/water-foam-amount-scene.ts';
import { manifestRun } from './manifest.ts';

const HEIGHT = 540;
const WIDTH = HEIGHT * WIDE;
/** The camera's height over the water, in meters, from which a pixel shows every size of bubble. */
const UP = 1.5;
/** The places on the water that the holes are counted at. */
const PLACES = [0, 9, -9] as const;
/** The bands of thick foam and of thinner foam: the first, and the one after the last. */
const THICK = [6, STRENGTHS] as const;
const THINNER = [2, 6] as const;
/** The brightness under which a pixel lies in a hole, as a part of the brightest foam. */
const DARK = 0.65;
/** The least and the most pixels of a small hole. A gap between two patches of foam is larger. */
const SMALL = [4, 500] as const;
/** The most small holes in the thick foam of all places, and the least in the thinner foam. */
const MOST = 500;
const LEAST = 400;

async function draw(page: Page, tier: Tier, place: number): Promise<Buffer> {
	const url = new URL(manifestRun('water-fall', tier, 'pipelined').path, 'http://localhost');
	url.searchParams.set('size', `${WIDTH}x${HEIGHT}`);
	url.searchParams.set(
		'sketch',
		`/tests/pages/sketches/water-foam-amount-sketch.ts?up=${UP}&at=${place}`,
	);
	const result = await loadResult(page, `${url.pathname}${url.search}`, 90_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return Buffer.from(result.pixels as string, 'base64');
}

/** The small dark holes that lie whole inside a range of the picture's bands. */
function holes(picture: Buffer, [first, end]: readonly [number, number]): number {
	const green = Uint8Array.from({ length: WIDTH * HEIGHT }, (_, k) => picture[k * 4 + 1] as number);
	const full = green.slice().sort()[Math.floor(0.98 * green.length)] as number;
	const [left, right] = [first, end].map((band) => (band * WIDTH) / STRENGTHS) as [number, number];
	const dark = (k: number) => (green[k] as number) < DARK * full;
	const seen = new Uint8Array(green.length);
	let count = 0;
	for (let y = 0; y < HEIGHT; y++)
		for (let x = left; x < right; x++) {
			const start = y * WIDTH + x;
			if (seen[start] || !dark(start)) continue;
			seen[start] = 1;
			const open = [start];
			let [size, whole] = [0, true];
			for (let k = open.pop(); k !== undefined; k = open.pop()) {
				size++;
				const [px, py] = [k % WIDTH, Math.floor(k / WIDTH)];
				if (px === left || px === right - 1 || py === 0 || py === HEIGHT - 1) whole = false;
				for (const [next, inside] of [
					[k - 1, px > left],
					[k + 1, px < right - 1],
					[k - WIDTH, py > 0],
					[k + WIDTH, py < HEIGHT - 1],
				] as const)
					if (inside && !seen[next] && dark(next)) {
						seen[next] = 1;
						open.push(next);
					}
			}
			if (whole && size >= SMALL[0] && size <= SMALL[1]) count++;
		}
	return count;
}

for (const tier of ['webgpu', 'webgl2', 'compat'] as const)
	test(`thick foam closes its small holes and thinner foam keeps them, on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(240_000);
		let [thick, thinner] = [0, 0];
		for (const place of PLACES) {
			const picture = await draw(page, tier, place);
			thick += holes(picture, THICK);
			thinner += holes(picture, THINNER);
		}
		console.log(`${tier}: ${thick} small holes in thick foam, ${thinner} in thinner foam`);
		expect.soft(thick).toBeLessThan(MOST);
		expect.soft(thinner).toBeGreaterThan(LEAST);
	});
