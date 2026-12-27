// The water surface reads the state grid: a held picture of a lake whose grid receives a steady push
// differs from the same lake with an empty grid, and the empty grid draws the same picture as water
// made with no grid at all. Runs on every GPU path.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

const WIDTH = 480;
const HEIGHT = 270;
const SKETCH = '/tests/pages/sketches/water-state-surface-sketch.ts';

/** The pixels of a held frame of the state surface sketch, in the given state mode. */
async function draw(page: Page, tier: Tier, mode: string, ocean = false): Promise<Uint8Array> {
	const url = new URL(manifestRun('water-ball', tier, 'pipelined').path, 'http://localhost');
	url.searchParams.set('size', `${WIDTH}x${HEIGHT}`);
	url.searchParams.set('sketch', `${SKETCH}?state=${mode}${ocean ? '&ocean=1' : ''}`);
	const result = await loadResult(page, `${url.pathname}${url.search}`, 90_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	const data = new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
	expect(data.length).toBe(WIDTH * HEIGHT * 4);
	return data;
}

/** The share of pixels whose color differs by more than `steps` of 255. */
function apart(a: Uint8Array, b: Uint8Array, steps: number): number {
	let count = 0;
	for (let i = 0; i < a.length; i += 4) {
		const by = Math.max(
			Math.abs((a[i] as number) - (b[i] as number)),
			Math.abs((a[i + 1] as number) - (b[i + 1] as number)),
			Math.abs((a[i + 2] as number) - (b[i + 2] as number)),
		);
		if (by > steps) count++;
	}
	return count / (WIDTH * HEIGHT);
}

for (const tier of ['webgpu', 'compat', 'webgl2'] as const) {
	for (const ocean of [false, true])
		test(`the state grid drives the ${ocean ? 'sea' : 'lake'} surface on ${tier}`, async ({
			page,
		}) => {
			test.setTimeout(240_000);
			const off = await draw(page, tier, 'off', ocean);
			const grid = await draw(page, tier, 'grid', ocean);
			const push = await draw(page, tier, 'push', ocean);
			// The water draws, and an empty grid leaves the picture as a water without one draws it.
			let lit = 0;
			for (let i = 0; i < off.length; i += 4)
				if ((off[i] as number) + (off[i + 1] as number) + (off[i + 2] as number) > 60) lit++;
			expect(lit / (WIDTH * HEIGHT)).toBeGreaterThan(0.2);
			const empty = apart(off, grid, 2);
			console.log(
				`state grid empty on ${ocean ? 'sea' : 'lake'} ${tier}: ${(empty * 100).toFixed(3)}% of pixels differ`,
			);
			expect(empty).toBeLessThan(0.002);
			// The push tilts the surface and lays foam, so many pixels inside its reach change.
			const pushed = apart(grid, push, 8);
			console.log(
				`state grid pushed on ${ocean ? 'sea' : 'lake'} ${tier}: ${(pushed * 100).toFixed(2)}% of pixels differ`,
			);
			expect(pushed).toBeGreaterThan(0.01);
		});
}
