// The volumetric clouds take the background's fog as the sky behind them does, so a cloud in the
// haze near the horizon fades into the haze. In fog that hides the whole background, a cloud must
// therefore draw the fog's own color. A cloud that only loses its light to the fog draws dark there,
// and a band of far cloud then stands black over the horizon. This spec draws each sky's march in
// full fog and holds the sky to one color. An add-on's sky layer that covers the whole sky follows the
// same rule. The spec needs no reference picture.
import { expect, test } from '@playwright/test';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';
import { IMAGE_RUNS } from './manifest.ts';

interface Frame {
	error?: string;
	width: number;
	height: number;
	pixels: string;
}

/**
 * The longest that one page may take to draw its image, for a slow software GPU. The layered sky
 * with its environment map took 95 s on CI at 8 steps, and a slow runner takes over twice that;
 * half this wait stays above it.
 */
const PAGE_MS = 480_000;
/**
 * The cloud steps that the software GPU marches, as the cloud pages that set their own steps there
 * do. Eight steps still draw the clouds that the fog has to color.
 */
const SOFTWARE_STEPS = 8;
/** The share of the picture's height from its top that holds sky alone. */
const SKY_SHARE = 0.4;
/** The side in pixels of the blocks whose mean colors the test compares, which averages the dither out. */
const BLOCK = 16;
/** The most that two blocks of the fogged sky may differ, in levels of 255. */
const SPREAD = 1.5;

/** Each sky's name, the manifest's test that draws it, and the switches that the test adds. */
const SKIES = [
	{ name: 'clouds-volume', test: 'clouds-volume', switches: '&fog=full' },
	{ name: 'clouds-physical', test: 'clouds-physical', switches: '&fog=full' },
	{ name: 'clouds-layers', test: 'clouds-layers', switches: '&fog=full' },
	{ name: 'sky-layer', test: 'clouds-volume', switches: '&fog=full&layer=cover' },
];

/** The page's address with the software GPU's cheaper cloud march. */
const lighterPath = (path: string) =>
	SOFTWARE_GPU ? path.replace(/cloudSteps=\d+/, `cloudSteps=${SOFTWARE_STEPS}`) : path;

for (const { name, test: drawn, switches } of SKIES)
	for (const run of IMAGE_RUNS.filter((other) => other.test === drawn))
		test(`${name}: full fog hides the sky's clouds and layers on ${run.tier}`, async ({ page }) => {
			// One page load, waiting at most PAGE_MS.
			test.setTimeout(PAGE_MS);
			const url = lighterPath(run.path).replace(/(mode(?:%3D|=)\w+)/, (mode) =>
				mode.includes('%3D')
					? `${mode}${switches.replaceAll('&', '%26').replaceAll('=', '%3D')}`
					: `${mode}${switches}`,
			);
			expect(url).toContain('full');
			await page.goto(url);
			const frame = await pageResult<Frame>(page, PAGE_MS);
			expect(frame.error).toBeUndefined();
			const pixels = new Uint8Array(Buffer.from(frame.pixels, 'base64'));
			const low = [255, 255, 255];
			const high = [0, 0, 0];
			for (let top = 0; top + BLOCK <= frame.height * SKY_SHARE; top += BLOCK)
				for (let left = 0; left + BLOCK <= frame.width; left += BLOCK)
					for (let c = 0; c < 3; c++) {
						let sum = 0;
						for (let y = top; y < top + BLOCK; y++)
							for (let x = left; x < left + BLOCK; x++)
								sum += pixels[(y * frame.width + x) * 4 + c] as number;
						const mean = sum / (BLOCK * BLOCK);
						low[c] = Math.min(low[c] as number, mean);
						high[c] = Math.max(high[c] as number, mean);
					}
			console.log(
				`CLOUDFOG ${name} ${run.tier} low ${low.map((v) => v.toFixed(1))} high ${high.map((v) => v.toFixed(1))}`,
			);
			for (let c = 0; c < 3; c++)
				expect((high[c] as number) - (low[c] as number)).toBeLessThanOrEqual(SPREAD);
			// The fog is lit well above black, so an empty frame cannot pass.
			expect(Math.min(...low)).toBeGreaterThan(40);
		});
