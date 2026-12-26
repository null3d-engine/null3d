// The sun's light plays over a bed under clear water. A wall that stands in the water takes little of
// it when the sun is high, since the light runs along the wall. The page is drawn with the caustics
// and without them, and the light that they add is compared on a flat bed and on a wall, on every GPU
// path.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

const WIDTH = 640;
const HEIGHT = 480;
/** How much stronger than the other a color must be to name a pixel's surface, of 255. */
const CLEAR = 25;
/** The least pixels of each surface. */
const LEAST = 2000;

async function draw(page: Page, tier: Tier, query: string): Promise<Uint8Array> {
	const url = new URL(manifestRun('water-fall', tier, 'pipelined').path, 'http://localhost');
	url.searchParams.set('size', `${WIDTH}x${HEIGHT}`);
	url.searchParams.set('sketch', `/tests/pages/sketches/water-caustics-wall-sketch.ts${query}`);
	const result = await loadResult(page, `${url.pathname}${url.search}`, 90_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
}

for (const tier of ['webgpu', 'webgl2', 'compat'] as const)
	test(`a wall in the water takes far less of the caustics than the flat bed, on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(240_000);
		const lit = await draw(page, tier, '');
		const plain = await draw(page, tier, '?light=off');
		const bed = { pixels: 0, light: 0 };
		const wall = { pixels: 0, light: 0 };
		for (let i = 0; i < plain.length; i += 4) {
			const red = plain[i] as number;
			const green = plain[i + 1] as number;
			if (Math.abs(red - green) < CLEAR) continue;
			const surface = red > green ? wall : bed;
			surface.pixels++;
			// Neither surface has blue of its own, so the picture's curve treats both alike there.
			surface.light += (lit[i + 2] as number) - (plain[i + 2] as number);
		}
		const [onBed, onWall] = [bed, wall].map((s) => s.light / Math.max(s.pixels, 1)) as [
			number,
			number,
		];
		const seen = `${tier}: caustics add ${onBed.toFixed(1)} of 255 on the bed (${bed.pixels} pixels) and ${onWall.toFixed(1)} on the wall (${wall.pixels} pixels)`;
		console.log(seen);
		expect(Math.min(bed.pixels, wall.pixels), seen).toBeGreaterThan(LEAST);
		expect(onBed, seen).toBeGreaterThan(5);
		expect(onWall, seen).toBeLessThan(0.4 * onBed);
	});
