// Objects that blend into the ground, in a live engine. The image tests keep pictures of the same
// scene. This spec proves what a picture alone does not say: the blend changes the feet of the
// objects and nothing else, and in a low sun the feet take the light of the ground beside them.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { percent } from '../../packages/cli/src/compare.js';
import { writePng } from '../../packages/cli/src/png.js';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

const WIDTH = 320;
const HEIGHT = 180;

/** The pixels of the scene with these switches of its sketch. */
async function draw(page: Page, tier: Tier, name: string, switches: string): Promise<Uint8Array> {
	const url = new URL(manifestRun('grounded', tier, 'pipelined').path, 'http://localhost');
	url.searchParams.set('sketch', `${url.searchParams.get('sketch')}?${switches}`);
	const result = await loadResult(page, `${url.pathname}${url.search}`, 90_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	const data = new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
	expect(data.length).toBe(WIDTH * HEIGHT * 4);
	writePng(new URL(`../../test-results/grounded/${tier}-${name}.png`, import.meta.url).pathname, {
		width: WIDTH,
		height: HEIGHT,
		data,
	});
	return data;
}

/** The share of the pixels in some rows whose color moves by more than a few steps. */
function moved(a: Uint8Array, b: Uint8Array, from: number, to: number): number {
	let count = 0;
	for (let i = from * WIDTH * 4; i < to * WIDTH * 4; i += 4) {
		const step = (k: number) => Math.abs((a[i + k] as number) - (b[i + k] as number));
		if (Math.max(step(0), step(1), step(2)) > 8) count++;
	}
	return count / ((to - from) * WIDTH);
}

/** The mean green of a box of pixels, which grass sets most. */
function green(data: Uint8Array, [x0, y0, x1, y1]: readonly number[]): number {
	let sum = 0;
	for (let y = y0 as number; y < (y1 as number); y++)
		for (let x = x0 as number; x < (x1 as number); x++)
			sum += data[(y * WIDTH + x) * 4 + 1] as number;
	return sum / (((x1 as number) - (x0 as number)) * ((y1 as number) - (y0 as number)));
}

/** In the close view: grass on the foot of the middle stone, and the ground in front of it. */
const FOOT = [122, 116, 180, 124] as const;
const GROUND = [122, 132, 180, 144] as const;

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	test(`the ground climbs the feet of objects in its own light on ${tier}`, async ({ page }) => {
		// Four loads, and the software GPU draws each slowly.
		test.setTimeout(420_000);
		const on = await draw(page, tier, 'on', 'blend=on');
		const off = await draw(page, tier, 'off', 'blend=off');
		// The rows above every foot, where the objects wear their own maps alone.
		const above = moved(on, off, 0, 72);
		const feet = moved(on, off, 72, HEIGHT);
		const low = await draw(page, tier, 'low-sun', 'view=stone&sun=low');
		const bare = await draw(page, tier, 'low-sun-off', 'view=stone&sun=low&blend=off');
		const lit = green(low, FOOT) / green(low, GROUND);
		const stone = green(bare, FOOT) / green(bare, GROUND);
		console.log(
			`grounded on ${tier}: ${percent(feet)} of the lower rows move and ${percent(above)} of the upper; the foot is ${lit.toFixed(2)} times as bright as the ground, the bare stone ${stone.toFixed(2)}`,
		);
		expect(feet).toBeGreaterThan(0.03);
		expect(above).toBeLessThan(0.001);
		expect(lit).toBeGreaterThan(0.75);
		expect(lit).toBeLessThan(1.3);
	});
