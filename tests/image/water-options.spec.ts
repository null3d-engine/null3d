// What two parts of the water add to a picture, in a live engine. The image tests keep pictures of the
// same scene. This spec measures each part against the scene without it: the colors that things near the
// horizon leave in the water, which must lie straight below them, and the light that falls on the bed and not on the water's own underside.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

const WIDTH = 640;
const HEIGHT = 360;

/** The pixels of a view of the scene, with these switches. */
async function draw(page: Page, tier: Tier, name: string, switches = ''): Promise<Uint8Array> {
	const url = new URL(manifestRun(name, tier, 'pipelined').path, 'http://localhost');
	url.searchParams.set('size', `${WIDTH}x${HEIGHT}`);
	url.searchParams.set('sketch', `${url.searchParams.get('sketch')}${switches}`);
	const result = await loadResult(page, `${url.pathname}${url.search}`, 90_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	const data = new Uint8Array(Buffer.from(result.pixels as string, 'base64'));
	expect(data.length).toBe(WIDTH * HEIGHT * 4);
	return data;
}

/** The pixels in some rows whose color moves by more than `steps` of 255. */
function moved(a: Uint8Array, b: Uint8Array, from: number, to: number, steps: number): number {
	let count = 0;
	for (let i = from * WIDTH * 4; i < to * WIDTH * 4; i += 4) {
		const step = (k: number) => Math.abs((a[i + k] as number) - (b[i + k] as number));
		if (Math.max(step(0), step(1), step(2)) > steps) count++;
	}
	return count;
}

/**
 * How many pixels the things' colors reach in the water below them and beside them. A thing itself
 * changes its color strongly, which marks its columns, and its image in the water changes less.
 */
function reflections(colors: Uint8Array, gray: Uint8Array): { below: number; beside: number } {
	const step = (x: number, y: number) => {
		const i = (y * WIDTH + x) * 4;
		const by = (k: number) => Math.abs((colors[i + k] as number) - (gray[i + k] as number));
		return Math.max(by(0), by(1), by(2));
	};
	const things = new Set<number>();
	for (let x = 0; x < WIDTH; x++)
		for (let y = 0; y < HEIGHT; y++)
			if (step(x, y) > 60) for (let near = -3; near <= 3; near++) things.add(x + near);
	const count = { below: 0, beside: 0 };
	for (let x = 0; x < WIDTH; x++)
		for (let y = 0; y < HEIGHT; y++) {
			const by = step(x, y);
			if (by > 5 && by <= 60) count[things.has(x) ? 'below' : 'beside']++;
		}
	return count;
}

for (const tier of ['webgpu', 'compat', 'webgl2'] as const) {
	// The nearer things of the second view stand in rougher water, which rocks their images a little.
	for (const [name, most] of [
		['water-ball', 20],
		['water-foam-thin', 1000],
	] as const)
		test(`things reflect straight below them in ${name} on ${tier}`, async ({ page }) => {
			test.setTimeout(240_000);
			const colors = await draw(page, tier, name);
			const gray = await draw(page, tier, name, '&gray');
			const { below, beside } = reflections(colors, gray);
			console.log(`water on ${tier}: ${name} reflects ${below} pixels below and ${beside} beside`);
			expect(below).toBeGreaterThan(1000);
			expect(beside).toBeLessThan(most);
		});

	test(`the bed's light stays off the water's underside on ${tier}`, async ({ page }) => {
		test.setTimeout(240_000);
		const lit = await draw(page, tier, 'water-mirror-off');
		const dim = await draw(page, tier, 'water-mirror-off', '&dim');
		// The upper rows show the underside of the surface alone, and the lower rows the bed.
		const above = moved(lit, dim, 0, 120, 2);
		const bed = moved(lit, dim, 230, HEIGHT, 2);
		console.log(`water on ${tier}: the bed's light moves ${above} pixels above and ${bed} below`);
		expect(above).toBe(0);
		expect(bed).toBeGreaterThan(10_000);
	});
}
