// A rippled river over a pale bed, seen from straight above, on every GPU path. Nothing in the scene is
// black, so a black pixel is a fault of the water's shader. Thin black lines can run along the ripples
// under the camera, where the search for the bend of the view ends early in some pixels.
import { expect, test } from '@playwright/test';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

/** The brightest channel that still counts as black, of 255. */
const BLACK = 12;

for (const tier of ['webgpu', 'webgl2', 'compat'] as const)
	test(`a rippled river draws no black pixel over a pale bed, on ${tier}`, async ({ page }) => {
		test.setTimeout(240_000);
		const url = new URL(manifestRun('water-fall', tier, 'pipelined').path, 'http://localhost');
		url.searchParams.set('size', '1280x720');
		url.searchParams.set('sketch', '/tests/pages/sketches/water-ripples-sketch.ts');
		const result = await loadResult(page, `${url.pathname}${url.search}`, 90_000);
		expect(result.ok ? [] : [failureText(result)]).toEqual([]);
		const picture = new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
		expect(picture).toHaveLength(1280 * 720 * 4);
		let black = 0;
		for (let at = 0; at < picture.length; at += 4)
			if (Math.max(...picture.subarray(at, at + 3)) < BLACK) black++;
		console.log(`${tier}: ${black} black pixels`);
		expect(black).toBe(0);
	});
