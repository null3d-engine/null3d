// A shadow caster added during play with no warm-up casts its shadow once its pipeline is built.
// The frames that draw before then skip its shadow draws, and a cached shadow map must draw again
// after that. On WebGL2 without background compiles, the caster's programs wait in the compile
// queue, as on a Pixel 9. `RUNS` below says which GPU path runs which thread mode.
import { expect, test } from '@playwright/test';
import { modeCells, SOFTWARE_GPU } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';

interface LateCasterResult {
	error?: string;
	lit: number;
	darkBefore: number;
	darkAfter: number;
	magenta: number;
	addedPipelines: number;
	failures: string[];
}

/** The fewest dark floor pixels that the box's shadow covers at the page's size. */
const SHADOW_PIXELS = 300;

/**
 * Each cell, with WebGL2's compiles held back, which is the harder case for the thread that draws.
 * Background compiles leave that thread free, so they run in one mode with threads and in the one
 * without them. A real GPU runs both in every mode.
 */
const RUNS = [
	...modeCells({ compat: false }).map(({ gpu, mode }) => ({
		query: gpu === 'webgl2' ? 'gpu=webgl2&compile=wait' : `gpu=${gpu}`,
		mode,
	})),
	...modeCells({ compat: false })
		.filter(
			({ gpu, mode }) =>
				gpu === 'webgl2' &&
				(!SOFTWARE_GPU || mode.name === 'pipelined' || mode.name === 'single-threaded'),
		)
		.map(({ mode }) => ({ query: 'gpu=webgl2', mode })),
];

for (const { query, mode } of RUNS)
	test(`a caster added in play casts its shadow once built, ${query}, ${mode.name}`, async ({
		page,
	}) => {
		await page.goto(`late-caster.html?${query}&${mode.query}`);
		const result = await pageResult<LateCasterResult>(page, 30_000);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.lit).toBeGreaterThan(100);
		expect(result.darkBefore).toBeLessThan(SHADOW_PIXELS / 10);
		// The box came without a warm-up, so its pipelines built during play.
		expect(result.addedPipelines).toBeGreaterThan(0);
		expect(result.magenta).toBeGreaterThan(SHADOW_PIXELS);
		expect(result.darkAfter).toBeGreaterThan(SHADOW_PIXELS);
	});
