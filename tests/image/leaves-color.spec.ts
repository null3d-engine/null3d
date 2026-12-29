// The color of the settling leaves (@null3d/particles) on every GPU tier. A leaf in the sun shows its
// own orange on the face that the sun lights, and a dimmer orange on its underside, where the light
// shines through. A leaf whose shader is missing, or that lets no light through, shows a black shape
// or nothing at all.
import { expect, test } from '@playwright/test';
import { imageRuns, TIERS } from '../lib/images.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';

const SKETCH = 'tests/pages/sketches/leaves-color-sketch.ts';
/** The least mean red of the leaves from each side, from 0 to 255. */
const LEAST_RED = { over: 120, under: 60 } as const;
/**
 * The green of a leaf of `#e0701c` for each part of its red. A leaf that takes its color twice, or
 * that takes a mean of the colors besides its own, has half as much.
 */
const GREEN_FOR_RED = 112 / 224;
/** The brightest channel under which a pixel counts as black. */
const BLACK = 24;

for (const tier of TIERS)
	for (const [view, own] of [
		['over', false],
		['under', false],
		['over', true],
		['under', true],
	] as const)
		test(`leaves ${own ? "of a page's own mesh " : ''}in the sun are orange from ${view === 'over' ? 'above' : 'below'} on ${tier}`, async ({
			page,
		}) => {
			const [run] = imageRuns([
				{
					name: `leaves-color-${view}${own ? '-own' : ''}`,
					sketch: `${SKETCH}?view=${view}${own ? '&mesh=own' : ''}`,
					hold: 1,
					tiers: [tier],
				},
			]);
			if (!run) throw new Error('a sketch test has a run on its tier');
			const result = await loadResult(page, run.path, run.timeoutSeconds * 1000);
			expect(result.ok ? [] : [failureText(result)]).toEqual([]);
			const pixels = new Uint8Array(Buffer.from(String(result.pixels), 'base64'));
			// The background is plain and covers the most pixels, so each pixel that differs from the most
			// common color belongs to a leaf.
			const counts = new Map<number, number>();
			for (let at = 0; at < pixels.length; at += 4) {
				const key =
					((pixels[at] ?? 0) << 16) | ((pixels[at + 1] ?? 0) << 8) | (pixels[at + 2] ?? 0);
				counts.set(key, (counts.get(key) ?? 0) + 1);
			}
			const [common = 0] = [...counts].reduce((a, b) => (b[1] > a[1] ? b : a));
			const behind = [common >> 16, (common >> 8) & 255, common & 255];
			const sum = [0, 0, 0];
			let leaf = 0;
			let black = 0;
			for (let at = 0; at < pixels.length; at += 4) {
				const rgb = [0, 1, 2].map((c) => pixels[at + c] ?? 0);
				if (rgb.every((value, c) => Math.abs(value - (behind[c] ?? 0)) < 12)) continue;
				leaf++;
				if (Math.max(...rgb) < BLACK) black++;
				for (const [c, value] of rgb.entries()) sum[c] = (sum[c] ?? 0) + value;
			}
			expect(leaf, 'the pixels that show a leaf').toBeGreaterThan(pixels.length / 4 / 50);
			const [red = 0, green = 0, blue = 0] = sum.map((total) => total / leaf);
			const mean = `the leaves' mean color is ${[red, green, blue].map(Math.round).join(', ')}`;
			expect(red, mean).toBeGreaterThan(LEAST_RED[view]);
			expect(red, mean).toBeGreaterThan(1.3 * green);
			expect(green, mean).toBeGreaterThan(blue);
			if (own) expect(Math.abs(green / red - GREEN_FOR_RED), mean).toBeLessThan(0.08);
			expect(black / leaf, 'the share of the leaves that is black').toBeLessThan(0.1);
		});
