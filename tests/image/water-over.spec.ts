// What lies over the water shows over it, near or far. The engine draws blended objects from far to
// near by their middles, and the water is one wide object that paints over all that drew before it.
// So spray, petals or a fall's first water would vanish wherever they lie further off than the
// water's middle. Two red panes lie over a lake and over the open sea, one on each side of that
// middle, and both must show. A green pane under the surface must not show from above, and it must
// show to a camera under the water. On every GPU path.
import { expect, type Page, test } from '@playwright/test';
import type { Tier } from '../../bench/lib/parity.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import { manifestRun } from './manifest.ts';

const WIDTH = 640;
const HEIGHT = 480;
/** How much stronger than the picture's other colors a pane's own must be, of 255. */
const CLEAR = 40;
/** The least pixels of a pane that shows. A hidden pane's image in the water's mirror covers fewer. */
const LEAST = 3600;

/** The pixels of the near red pane, of the far one and of the green one. */
async function panes(page: Page, tier: Tier, query: string) {
	const url = new URL(manifestRun('water-fall', tier, 'pipelined').path, 'http://localhost');
	url.searchParams.set('size', `${WIDTH}x${HEIGHT}`);
	url.searchParams.set('sketch', `/tests/pages/sketches/water-over-sketch.ts?${query}`);
	const result = await loadResult(page, `${url.pathname}${url.search}`, 90_000);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	const picture = Buffer.from(result.pixels as string, 'base64');
	const seen = { near: 0, far: 0, green: 0 };
	for (let i = 0; i < picture.length; i += 4) {
		const [r, g, b] = [picture[i], picture[i + 1], picture[i + 2]] as [number, number, number];
		if (r > Math.max(g, b) + CLEAR) seen[i / 4 / WIDTH < HEIGHT / 2 ? 'far' : 'near']++;
		if (g > Math.max(r, b) + CLEAR) seen.green++;
	}
	return seen;
}

for (const tier of ['webgpu', 'webgl2', 'compat'] as const)
	for (const water of ['lake', 'ocean'])
		test(`what lies over the ${water} shows, and what lies under it does not, on ${tier}`, async ({
			page,
		}) => {
			test.setTimeout(240_000);
			const above = await panes(page, tier, `water=${water}`);
			const under = await panes(page, tier, `water=${water}&under`);
			const seen = `${tier}, ${water}: ${JSON.stringify({ above, under })}`;
			console.log(seen);
			expect(above.near, seen).toBeGreaterThan(LEAST);
			expect(above.far, seen).toBeGreaterThan(LEAST);
			expect(above.green, seen).toBe(0);
			expect(under.green, seen).toBeGreaterThan(LEAST);
		});
