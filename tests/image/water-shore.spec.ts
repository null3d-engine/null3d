// The shore of the sea: the swell stands up and breaks in the shallows and leaves a wash on the
// sand that dries, on every GPU path. A sea without a shore draws none of it, two moments half a
// period apart show the breakers move, and a longer dry time keeps the wet line wider. A camera
// above the cross-fade band sees one smooth water surface, with no sand leaking through where the
// sea and the finer surf mesh overlap.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

const WIDTH = 480;
const HEIGHT = 270;
const SKETCH = '/tests/pages/sketches/water-shore-sketch.ts';

/** The pixels of a held frame of the shore sketch with the given switches at `hold` seconds. */
async function draw(page: Page, tier: Tier, switches: string, hold: number): Promise<Uint8Array> {
	const url = new URL(manifestRun('water-ball', tier, 'pipelined').path, 'http://localhost');
	url.searchParams.set('size', `${WIDTH}x${HEIGHT}`);
	url.searchParams.set('hold', String(hold));
	url.searchParams.set('sketch', `${SKETCH}?${switches}`);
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

/** How much brighter `b` is than `a` on the pixels that differ between them by more than `steps`, out of 255. */
function brighter(b: Uint8Array, a: Uint8Array, steps: number): number {
	let sum = 0;
	let count = 0;
	for (let i = 0; i < a.length; i += 4) {
		const da = (a[i] as number) + (a[i + 1] as number) + (a[i + 2] as number);
		const db = (b[i] as number) + (b[i + 1] as number) + (b[i + 2] as number);
		if (Math.abs(da - db) > steps) {
			sum += db - da;
			count++;
		}
	}
	return count > 0 ? sum / count : 0;
}

for (const tier of ['webgpu', 'compat', 'webgl2'] as const) {
	test(`shore waves break and lay a wash that dries on ${tier}`, async ({ page }) => {
		test.setTimeout(240_000);
		const off = await draw(page, tier, 'shore=off', 2);
		const on = await draw(page, tier, 'shore=on&dry=12', 2);
		const quick = await draw(page, tier, 'shore=on&dry=0.3', 1.2);
		const slow = await draw(page, tier, 'shore=on&dry=60', 1.2);
		const later = await draw(page, tier, 'shore=on&dry=12', 5);
		// The sea and the beach draw.
		let lit = 0;
		for (let i = 0; i < off.length; i += 4)
			if ((off[i] as number) + (off[i + 1] as number) + (off[i + 2] as number) > 60) lit++;
		expect(lit / (WIDTH * HEIGHT)).toBeGreaterThan(0.5);
		// The shore adds breakers, foam and the wet sand to the sea without one.
		const added = apart(off, on, 8);
		console.log(`shore adds on ${tier}: ${(added * 100).toFixed(2)}% of pixels differ`);
		expect(added).toBeGreaterThan(0.01);
		// Half a period later the breakers and the wash have moved.
		const moved = apart(on, later, 8);
		console.log(`shore moves on ${tier}: ${(moved * 100).toFixed(2)}% of pixels differ`);
		expect(moved).toBeGreaterThan(0.005);
		// The same frame with a longer dry time keeps the wet line: the film darkens the sand.
		const wet = apart(quick, slow, 8);
		const dark = brighter(quick, slow, 8);
		console.log(
			`drying on ${tier}: ${(wet * 100).toFixed(2)}% of pixels differ, slow ${dark.toFixed(1)} darker`,
		);
		expect(wet).toBeGreaterThan(0.002);
		expect(dark).toBeGreaterThan(10);
	});
}

for (const tier of ['webgpu', 'compat', 'webgl2'] as const) {
	test(`the cross-fade band keeps full water coverage on ${tier}`, async ({ page }) => {
		test.setTimeout(180_000);
		const band = await draw(page, tier, 'view=band&shore=on&dry=12', 2);
		// Below the waterline, the sea's mesh hands the shallow water to the surf mesh and the two
		// blend to one cover. A depth fight shows dry sand patches there, and a coverage gap shows a
		// pale band of the bed through the water; both leave warm sand-coloured pixels in the lower
		// part of the frame.
		let warm = 0;
		let total = 0;
		for (let y = Math.floor(HEIGHT * 0.5); y < Math.floor(HEIGHT * 0.9); y++)
			for (let x = 0; x < WIDTH; x++) {
				const at = (y * WIDTH + x) * 4;
				const r = band[at] as number;
				const b = band[at + 2] as number;
				total++;
				if (r > 60 && r > b + 10) warm++;
			}
		const share = warm / total;
		console.log(`cross-fade band on ${tier}: ${(share * 100).toFixed(2)}% warm pixels`);
		expect(share).toBeLessThan(0.04);
	});
}
