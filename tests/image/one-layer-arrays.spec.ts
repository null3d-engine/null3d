// Shaders that read a texture of one layer as a texture array, which `one-layer-arrays-sketch.ts`
// draws. Each shader shows its own texture, not one of the same size and format that the scene made
// before it. Its reader is a terrain with maps made by hand, or a material that names layer 0.
import { expect, test } from '@playwright/test';
import { imageRuns, TIERS } from '../lib/images.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';

test.describe.configure({ mode: 'parallel' });

const WIDTH = 480;
const HEIGHT = 270;
/** The pixels on each side of the box that the test reads in the middle of each surface. */
const BOX = 20;
/** The least step between a channel that a color holds and one that it does not. */
const APART = 60;
/** The longest that the one picture page may take. */
const PAGE_MS = 60_000;

/** The middle of each surface as a share of the width, and the channels that its color holds. */
const SURFACES = [
	{ name: 'the square of a new texture', at: 0.18, holds: [false, false, true] },
	{ name: 'the ground of one layer', at: 0.5, holds: [false, true, false] },
	{ name: 'the square of a texture drawn before', at: 0.82, holds: [true, true, false] },
] as const;

for (const tier of TIERS)
	testInOwnBrowser(
		`a texture of one layer reads as a texture array on ${tier}`,
		async ({ page }) => {
			test.setTimeout(PAGE_MS);
			const [run] = imageRuns([
				{
					name: 'one-layer-arrays',
					sketch: 'tests/pages/sketches/one-layer-arrays-sketch.ts',
					hold: 0.5,
					tiers: [tier],
					size: [WIDTH, HEIGHT],
				},
			]);
			if (!run) throw new Error('a sketch test has a run on its tier');
			const result = await loadResult(page, run.path, PAGE_MS);
			expect(result.ok ? [] : [failureText(result)]).toEqual([]);
			const pixels = Buffer.from(String(result.pixels), 'base64');
			for (const { name, at, holds } of SURFACES) {
				const color = [0, 0, 0];
				for (let y = 0; y < BOX; y++)
					for (let x = 0; x < BOX; x++) {
						const column = Math.round(WIDTH * at) - BOX / 2 + x;
						const pixel = ((HEIGHT / 2 - BOX / 2 + y) * WIDTH + column) * 4;
						color.forEach((sum, c) => {
							color[c] = sum + (pixels[pixel + c] as number) / BOX ** 2;
						});
					}
				const held = color.filter((_, c) => holds[c]);
				const rest = color.filter((_, c) => !holds[c]);
				expect(
					Math.min(...held) - Math.max(...rest),
					`${name} shows ${color.map(Math.round).join(', ')}`,
				).toBeGreaterThan(APART);
			}
		},
	);
