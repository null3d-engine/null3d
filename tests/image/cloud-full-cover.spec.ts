// A cover of 1 closes the sky: no blue sky shows between the clouds, and no sunny patch lies on the
// ground under them. The view straight up and the ground below are drawn for several seeds and times of
// the clouds, on every GPU path, for layers and for the clouds of the flat keys, marched and flat. Each
// needs no reference picture. A cover below full must still leave open sky, or the check sees nothing.
//
// The flat planes and both marches each close by a rule of their own, which these checks prove. The map of
// the shadows takes the march's rule too.
import { expect, type Page, test } from '@playwright/test';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	pixels: string;
}

/** The longest that one page may take to draw its image. */
const PAGE_MS = SOFTWARE_GPU ? 100_000 : 30_000;
/** The clouds that each check draws: the seed of a layer and the time of the sky in seconds. */
const CLOUDS = [
	[0, 0],
	[1, 700],
	[2, 5000],
	[3, 40_000],
] as const;
/**
 * How the clouds draw: the march's steps, 0 for flat planes, and the rest of the scene. The marched ones
 * close by a core in each layer's body, and by a lift of the cover for the flat keys.
 */
const WAYS = [
	['a flat layer', 0, ''],
	['the flat keys', 0, '&flat'],
	['a marched layer', 32, '&thickness=300'],
	['the marched flat keys', 32, '&flat'],
] as const;
/** The least blue over red, in linear light, of a pixel that shows open sky. */
const OPEN = 2.6;
/** The most light that a place on the ground may have, against the ground in the open sun. */
const SUNLIT = 0.6;

/** The linear value of an sRGB byte. */
const linear = (byte: number) => {
	const v = byte / 255;
	return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

/** Each pixel of the scene that `query` sets, through `measure` from its linear red, green and blue. */
async function pixels(
	page: Page,
	gpu: string,
	steps: number,
	query: string,
	measure: (red: number, green: number, blue: number) => number,
): Promise<number[]> {
	const sketch = encodeURIComponent(`/tests/pages/sketches/cloud-cover-sketch.ts?${query}`);
	// The software GPU draws 16 cloud steps, which still close the thin layer on the guards, on a
	// smaller picture of the same view.
	const drawSteps = SOFTWARE_GPU && steps > 0 ? 16 : steps;
	const size = SOFTWARE_GPU ? '160x90' : '320x180';
	await page.goto(
		`image.html?gpu=${gpu}&hold=0&preset=high&cloudSteps=${drawSteps}&size=${size}&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	const rgba = Buffer.from(frame.pixels, 'base64');
	const found: number[] = [];
	for (let at = 0; at < rgba.length; at += 4)
		found.push(
			measure(...([0, 1, 2].map((c) => linear(rgba[at + c] ?? 0)) as [number, number, number])),
		);
	return found;
}

const largest = (values: readonly number[]) => values.reduce((a, b) => Math.max(a, b), 0);

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const [way, steps, keys] of WAYS) {
		const sky = (page: Page, query: string) =>
			pixels(page, gpu, steps, query + keys, (red, _, blue) => blue / Math.max(red, 1e-3));
		// The software GPU checks the first cloud of the four on each scene, with fewer steps.
		// The software GPU has time for one. The third leaves the most gaps when a rule is missing.
		const clouds = SOFTWARE_GPU ? CLOUDS.slice(2, 3) : CLOUDS;
		testInOwnBrowser(
			`a cover of 1 leaves no gap in the sky of ${way} on ${gpu}`,
			async ({ page }) => {
				test.setTimeout((1 + clouds.length) * PAGE_MS);
				expect(largest(await sky(page, 'cover=0.4'))).toBeGreaterThan(OPEN);
				for (const [seed, time] of clouds) {
					const query = `cover=1&seed=${seed}&time=${time}`;
					const blue = largest(await sky(page, query));
					console.log(`CLOUDCOVER sky ${way} ${gpu} ${query}: blue ${blue.toFixed(2)}`);
					expect.soft(blue, query).toBeLessThan(OPEN);
				}
			},
		);
		testInOwnBrowser(
			`a cover of 1 leaves no sunny shade on the ground under ${way} on ${gpu}`,
			async ({ page }) => {
				test.setTimeout((1 + clouds.length) * PAGE_MS);
				const land = (query: string) =>
					pixels(page, gpu, steps, `view=ground&${query}${keys}`, (red) => red);
				const sunny = largest(await land('cover=0'));
				for (const [seed, time] of clouds) {
					const query = `cover=1&seed=${seed}&time=${time}`;
					const light = largest(await land(query)) / sunny;
					console.log(`CLOUDCOVER ground ${way} ${gpu} ${query}: land ${light.toFixed(2)}`);
					expect.soft(light, query).toBeLessThan(SUNLIT);
				}
			},
		);
	}
