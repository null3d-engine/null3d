// The volumetric clouds take the background's fog as the sky behind them does, so a cloud in the
// haze near the horizon fades into the haze. In fog that hides the whole background, a cloud must
// therefore draw the fog's own color. A cloud that only loses its light to the fog draws dark there,
// and a band of far cloud then stands black over the horizon. This spec draws each sky's march in
// full fog beside the same sky with its clouds cleared, and holds the two pictures to the same
// colors: under full fog the clouds and the sky layer show only the fog's color in each direction.
// The spec needs no reference picture.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';
import { IMAGE_RUNS } from './manifest.ts';

interface Frame {
	error?: string;
	width: number;
	height: number;
	pixels: string;
}

/** The longest that one page may take to draw its image, for a slow software GPU. */
const PAGE_MS = 600_000;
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

for (const { name, test: drawn, switches } of SKIES)
	for (const run of IMAGE_RUNS.filter((other) => other.test === drawn))
		test(`${name}: full fog hides the sky's clouds and layers on ${run.tier}`, async ({ page }) => {
			test.setTimeout(PAGE_MS);
			/** The page address with the test's switches followed by `extra`. */
			const address = (extra = '') => {
				const added = `${switches}${extra}`;
				return run.path.replace(/(mode(?:%3D|=)\w+)/, (mode) =>
					mode.includes('%3D')
						? `${mode}${added.replaceAll('&', '%26').replaceAll('=', '%3D')}`
						: `${mode}${added}`,
				);
			};
			const draw = async (url: string) => {
				await page.goto(url);
				const result = await pageResult<Frame>(page, PAGE_MS);
				expect(result.error).toBeUndefined();
				return {
					width: result.width,
					height: result.height,
					pixels: new Uint8Array(Buffer.from(result.pixels, 'base64')),
				};
			};
			const url = address();
			expect(url).toContain('full');
			const cloudy = await draw(url);
			const clear = await draw(address('&clear=1'));
			let worst = 0;
			let lowest = 255;
			let highest = 0;
			for (let top = 0; top + BLOCK <= cloudy.height * SKY_SHARE; top += BLOCK)
				for (let left = 0; left + BLOCK <= cloudy.width; left += BLOCK)
					for (let c = 0; c < 3; c++) {
						let sumA = 0;
						let sumB = 0;
						for (let y = top; y < top + BLOCK; y++)
							for (let x = left; x < left + BLOCK; x++) {
								const at = (y * cloudy.width + x) * 4 + c;
								sumA += cloudy.pixels[at] as number;
								sumB += clear.pixels[at] as number;
							}
						const a = sumA / (BLOCK * BLOCK);
						const b = sumB / (BLOCK * BLOCK);
						worst = Math.max(worst, Math.abs(a - b));
						lowest = Math.min(lowest, a);
						highest = Math.max(highest, a);
					}
			console.log(
				`CLOUDFOG ${name} ${run.tier} worst block difference ${worst.toFixed(2)}, lowest ${lowest.toFixed(1)}, highest ${highest.toFixed(1)}`,
			);
			expect(worst, 'the clouds show only the fog color in full fog').toBeLessThanOrEqual(SPREAD);
			// The sky is lit and has a gradient, so a near-black or flat empty frame cannot pass.
			expect(lowest, 'the fog is not black').toBeGreaterThan(5);
			expect(highest, 'the sky has a bright region').toBeGreaterThan(30);
			expect(highest / Math.max(lowest, 1), 'the sky keeps its gradient').toBeGreaterThan(1.2);
		});
