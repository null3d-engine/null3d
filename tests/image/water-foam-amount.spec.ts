// How much of the water its white water covers, from close by to far off. Close to the camera it is
// drawn as bubbles and threads, and far off as strands. The two must cover the same share of the water,
// so that white water does not thin out or thicken as the camera moves in. That holds for weak foam by
// itself too, which a sum over all strengths would hide. The software GPU draws the same view at
// the lighter preset, with four of the five places, and takes the other paths as well.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { STRENGTHS, WIDE } from '../pages/sketches/water-foam-amount-scene.ts';
import { manifestRun } from './manifest.ts';

const HEIGHT = 540;
const WIDTH = HEIGHT * WIDE;
/**
 * The camera's heights over the water, in meters. The software GPU checks one close height, still
 * with every place and the full picture.
 */
const NEAR = SOFTWARE_GPU ? ([14] as const) : ([3, 5, 8, 14] as const);
/** A height from which only the strands show. */
const FAR = 40;
/** The places on the water that each share is a mean of, since one place may hold a wide gap. */
const PLACES = SOFTWARE_GPU ? ([0, 9, -9, 20] as const) : ([0, 9, -9, 20, -20] as const);
/**
 * The longest that one picture page may take. The software GPU's eight pages take at most five
 * minutes, and its slow path draws them in about 132 s; a real GPU draws each page in moments.
 */
const PAGE_MS = SOFTWARE_GPU ? 37_500 : 12_000;
/** The brightness from which a pixel counts as white, in steps of 255: about half of full foam's. */
const WHITE = 60;
/** How far a share may lie from the far one, as a part of it. */
const APART = 0.2;
/** The bands of weak, middling and strong foam: the first, and the one after the last. */
const GROUPS = { weak: [1, 3], middling: [3, 5], strong: [5, STRENGTHS] } as const;
/**
 * How far a group's mean share from close by may lie from its far one, as a part of the water. The
 * software GPU's weak foam measures 18.3 per cent close by and 13.1 per cent far off on all three
 * paths, so its limit leaves room for the rasterizer's edge rounding. Removing the foam's footprint
 * compensation moves middling foam by 10.9 points, which this limit catches.
 */
const GROUP_APART = 0.08;

/** The share of the water that is white from a height over it, in each band of strength. */
async function white(page: Page, tier: Tier, up: number): Promise<number[]> {
	const count = new Array<number>(STRENGTHS).fill(0);
	for (const at of PLACES) {
		const url = new URL(manifestRun('water-fall', tier, 'pipelined').path, 'http://localhost');
		url.searchParams.set('size', `${WIDTH}x${HEIGHT}`);
		url.searchParams.set('preset', SOFTWARE_GPU ? 'low' : 'high');
		url.searchParams.set(
			'sketch',
			`/tests/pages/sketches/water-foam-amount-sketch.ts?up=${up}&at=${at}`,
		);
		const result = await loadResult(page, `${url.pathname}${url.search}`, PAGE_MS);
		expect(result.ok ? [] : [failureText(result)]).toEqual([]);
		const picture = Buffer.from(result.pixels as string, 'base64');
		for (let i = 0; i < picture.length; i += 4)
			if (
				(picture[i] as number) + (picture[i + 1] as number) + (picture[i + 2] as number) >
				3 * WHITE
			)
				(count[Math.floor((((i / 4) % WIDTH) * STRENGTHS) / WIDTH)] as number)++;
	}
	return count.map((white) => (white * STRENGTHS) / (WIDTH * HEIGHT * PLACES.length));
}

/** The mean share of a range of bands. */
function mean(bands: readonly number[], first = 0, end = bands.length): number {
	return bands.slice(first, end).reduce((sum, share) => sum + share, 0) / (end - first);
}

const TIERS = ['webgpu', 'webgl2', 'compat'] as const;

for (const tier of TIERS)
	testInOwnBrowser(
		`white water covers as much of the water close by as far off, on ${tier}`,
		async ({ page }) => {
			test.setTimeout((1 + NEAR.length) * PLACES.length * PAGE_MS);
			const farBands = await white(page, tier, FAR);
			const nearBands: number[][] = [];
			for (const up of NEAR) nearBands.push(await white(page, tier, up));
			const far = mean(farBands);
			const shares = nearBands.map((bands) => mean(bands));
			const seen = NEAR.map((up, k) => `${up} m ${((shares[k] as number) * 100).toFixed(1)}%`);
			console.log(`${tier}: ${seen.join(', ')}, far off ${(far * 100).toFixed(1)}%`);
			expect(far).toBeGreaterThan(0.3);
			for (const [k, share] of shares.entries())
				expect.soft(Math.abs(share / far - 1), seen[k]).toBeLessThan(APART);
			expect(Math.max(...shares) / Math.min(...shares)).toBeLessThan(1 + APART);
			for (const [name, [first, end]] of Object.entries(GROUPS)) {
				const close = mean(nearBands.map((bands) => mean(bands, first, end)));
				const away = mean(farBands, first, end);
				const both = `${name} foam: ${(close * 100).toFixed(1)}% close by, ${(away * 100).toFixed(1)}% far off`;
				console.log(`${tier}: ${both}`);
				expect.soft(Math.abs(close - away), both).toBeLessThan(GROUP_APART);
			}
		},
	);
