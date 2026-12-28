// The ground keeps the sun out of what lies under it, in a live engine. A terrain whose border cuts
// a hill draws twice: from a room under its middle, which the sun would reach from above, and from
// one inside the hill, which a low sun would reach through the hill's cut side. Each view must look as it does without the sun. The same view without shadows
// proves that the sun would light it, so a scene that loses its light cannot pass.
import { expect, test } from '@playwright/test';
import { type Image, imageOf, luma } from '../lib/frame-pixels.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { manifestRun } from './manifest.ts';

const SKETCH = '/tests/pages/sketches/terrain-cellar-sketch.ts';

/** The share of the pixels that `cast` and `dark` light apart, of those that the sun would light. */
function litShare(cast: Image, dark: Image, open: Image): { lit: number; reach: number } {
	let reach = 0;
	let lit = 0;
	const all = cast.width * cast.height;
	for (let p = 0; p < all; p++) {
		const sun = luma(open, p) - luma(dark, p);
		if (sun < 0.06) continue;
		reach++;
		if (luma(cast, p) - luma(dark, p) > sun * 0.25) lit++;
	}
	return { lit: lit / Math.max(reach, 1), reach: reach / all };
}

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	for (const view of ['cellar', 'dugout'])
		testInOwnBrowser(
			`terrain keeps the sun out of the ${view} under it on ${tier}`,
			async ({ page }) => {
				// Three loads of the scene, each with the default 60-second wait.
				test.setTimeout(3 * 60_000);
				const draw = (query: string) => {
					const url = new URL(manifestRun('terrain', tier, 'pipelined').path, 'http://localhost');
					url.searchParams.set('sketch', `${SKETCH}?view=${view}${query}`);
					return imageOf(page, `${url.pathname}${url.search}`);
				};
				const cast = await draw('');
				const { lit, reach } = litShare(cast, await draw('&sun=off'), await draw('&cast=off'));
				console.log(
					`${view} on ${tier}: the sun would light ${(reach * 100).toFixed(1)}% of the frame, and ${(lit * 100).toFixed(2)}% of that is lit`,
				);
				expect(reach).toBeGreaterThan(0.1);
				expect(lit).toBeLessThan(0.01);
			},
		);
