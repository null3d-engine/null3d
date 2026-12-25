// How much of the water its white water covers, from close by to far off. Close to the camera it is
// drawn as bubbles and threads, and far off as strands. The two must cover the same share of the water,
// so that white water does not thin out or thicken as the camera moves in. On each GPU path.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { WIDE } from '../pages/sketches/water-foam-amount-scene.ts';
import { manifestRun } from './manifest.ts';

const HEIGHT = 540;
const WIDTH = HEIGHT * WIDE;
/** The camera's heights over the water, in meters. */
const NEAR = [3, 5, 8, 14] as const;
/** A height from which only the strands show. */
const FAR = 40;
/** The places on the water that each share is a mean of, since one place may hold a wide gap. */
const PLACES = [0, 9, -9, 20, -20] as const;
/** The brightness from which a pixel counts as white, in steps of 255: about half of full foam's. */
const WHITE = 60;
/** How far a share may lie from the far one, as a part of it. */
const APART = 0.2;

/** The share of the water that is white from a height over it. */
async function white(page: Page, tier: Tier, up: number): Promise<number> {
	let count = 0;
	for (const at of PLACES) {
		const url = new URL(manifestRun('water-fall', tier, 'pipelined').path, 'http://localhost');
		url.searchParams.set('size', `${WIDTH}x${HEIGHT}`);
		url.searchParams.set(
			'sketch',
			`/tests/pages/sketches/water-foam-amount-sketch.ts?up=${up}&at=${at}`,
		);
		const result = await loadResult(page, `${url.pathname}${url.search}`, 90_000);
		expect(result.ok ? [] : [failureText(result)]).toEqual([]);
		const picture = Buffer.from(result.pixels as string, 'base64');
		for (let i = 0; i < picture.length; i += 4)
			if (
				(picture[i] as number) + (picture[i + 1] as number) + (picture[i + 2] as number) >
				3 * WHITE
			)
				count++;
	}
	return count / (WIDTH * HEIGHT * PLACES.length);
}

for (const tier of ['webgpu', 'webgl2', 'compat'] as const)
	test(`white water covers as much of the water close by as far off, on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(400_000);
		const far = await white(page, tier, FAR);
		const shares: number[] = [];
		for (const up of NEAR) shares.push(await white(page, tier, up));
		const seen = NEAR.map((up, k) => `${up} m ${((shares[k] as number) * 100).toFixed(1)}%`);
		console.log(`${tier}: ${seen.join(', ')}, far off ${(far * 100).toFixed(1)}%`);
		expect(far).toBeGreaterThan(0.3);
		for (const [k, share] of shares.entries())
			expect.soft(Math.abs(share / far - 1), seen[k]).toBeLessThan(APART);
		expect(Math.max(...shares) / Math.min(...shares)).toBeLessThan(1 + APART);
	});
