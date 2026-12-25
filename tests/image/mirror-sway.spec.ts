// A plant that sways reads the wind's texture, which a pass of its own makes before the scene draws. A
// mirror must show it like any other object, with nothing on the page that names the wind's pass. Two
// posts of one size stand behind the water, and only one reads the wind. Both must stand in the
// mirror. On each GPU path, in a lake, in the open sea and in a plain mirror.
import { expect, test } from '@playwright/test';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

const WIDTH = 640;
const HEIGHT = 360;
/** The row under which only the water lies, below the posts' feet. */
const WATER_FROM = 0.52;
/** How much stronger than the other two a post's color must be, in steps of 255. */
const CLEAR = 12;
/** The least pixels of a mirrored post. */
const LEAST = 300;

for (const tier of ['webgpu', 'webgl2', 'compat'] as const)
	for (const water of ['lake', 'ocean', 'plane'])
		test(`the mirror of ${water === 'plane' ? 'a plain mirror' : `the ${water}`} shows what sways in the wind, on ${tier}`, async ({
			page,
		}) => {
			const url = new URL(manifestRun('water-fall', tier, 'pipelined').path, 'http://localhost');
			url.searchParams.set('size', `${WIDTH}x${HEIGHT}`);
			url.searchParams.set('sketch', `/tests/pages/sketches/mirror-sway-sketch.ts?water=${water}`);
			const result = await loadResult(page, `${url.pathname}${url.search}`, 90_000);
			expect(result.ok ? [] : [failureText(result)]).toEqual([]);
			const picture = Buffer.from(result.pixels as string, 'base64');
			let still = 0;
			let sways = 0;
			for (let i = Math.floor(HEIGHT * WATER_FROM) * WIDTH * 4; i < picture.length; i += 4) {
				const [red, green] = [picture[i] as number, picture[i + 1] as number];
				const left = (i / 4) % WIDTH < WIDTH / 2;
				if (left && green > red + CLEAR) still++;
				if (!left && red > green + CLEAR) sways++;
			}
			const seen = `${tier}, ${water}: ${still} pixels of the still post, ${sways} of the one that sways`;
			console.log(seen);
			expect(still, seen).toBeGreaterThan(LEAST);
			expect(sways, seen).toBeGreaterThan(LEAST);
		});
