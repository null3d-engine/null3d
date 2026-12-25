// A mirrored view draws from the camera's mirror image. A shader that takes the camera to stand at
// the origin of the positions still draws a plausible reflection, so this spec compares each mirror
// picture with the one that a camera at the mirrored place sees, turned upside down. Both would blur
// a lamp's picture alike, so a view with no mirror checks that it stays sharp.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

const SKETCH = '/tests/pages/sketches/mirror-camera-sketch.ts';
/** The channel step past which a pixel counts as drawn, and as different. */
const DRAWN = 12;
const DIFFERENT = 24;
/** The rows under the horizon that both cameras leave out, where the floor meets its far edge. */
const HORIZON = 3;
const EDGED = { different: DIFFERENT, horizon: HORIZON };
/** The share of the drawn pixels that may differ: the soft edges, which the mirror's texture filters. */
const SHARE = 0.05;
const LEAST_DRAWN = 300;
/** A surface without edges: the channel step that counts as different, and the rows left out where
 * the surface ends short of the horizon. */
const EVEN = { different: 6, horizon: 12 };

interface Frame {
	error?: string;
	width: number;
	pixels: string;
}

async function pictureOf(page: Page, tier: string, query: string) {
	const sketch = encodeURIComponent(`${SKETCH}?${query}`).replaceAll('%2F', '/');
	await page.goto(
		`/tests/pages/image.html?gpu=${tier}&hold=0.75&preset=high&aa=fxaa&size=480x480&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, 90_000);
	expect(frame.error).toBeUndefined();
	const pixels = new Uint8Array(Buffer.from(frame.pixels, 'base64'));
	return { width: frame.width, height: pixels.length / 4 / frame.width, pixels };
}

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	for (const [show, name, { different: differs, horizon } = EDGED] of [
		['lines', 'lines'],
		['particles', 'particles'],
		['particles&ortho', 'particles without perspective'],
		['lamp', 'a lamp'],
		['cloth', 'cloth'],
		['fog', 'a ceiling through fog', EVEN],
		['linear-fog', 'a ceiling through linear fog', EVEN],
		['height-fog', 'a ceiling through fog that thins with height', EVEN],
		['air', "a ceiling through the sky's air", EVEN],
		['thin-air', 'a ceiling through air that thins with height', EVEN],
		['picture', 'a background picture through fog', EVEN],
	] as const)
		test(`${tier}: a mirror shows ${name} as a camera at the mirrored place sees them`, async ({
			page,
		}) => {
			test.setTimeout(240_000);
			const mirror = await pictureOf(page, tier, `show=${show}&from=mirror`);
			const under = await pictureOf(page, tier, `show=${show}&from=under`);
			expect([mirror.width, mirror.height]).toEqual([under.width, under.height]);
			let [drawn, different, largest] = [0, 0, 0];
			for (let row = mirror.height / 2 + horizon; row < mirror.height; row++)
				for (let column = 0; column < mirror.width; column++) {
					const a = 4 * (row * mirror.width + column);
					const b = 4 * ((mirror.height - 1 - row) * mirror.width + column);
					let [most, step] = [0, 0];
					for (let c = 0; c < 3; c++) {
						const [x, y] = [mirror.pixels[a + c] ?? 0, under.pixels[b + c] ?? 0];
						most = Math.max(most, x, y);
						step = Math.max(step, Math.abs(x - y));
					}
					if (most > DRAWN) drawn++;
					if (step > differs) different++;
					largest = Math.max(largest, step);
				}
			console.log(`MIRROR ${tier} ${show}: ${different} of ${drawn} differ, by ${largest} at most`);
			expect(drawn, 'the pixels that show something').toBeGreaterThan(LEAST_DRAWN);
			expect(different / drawn, `${different} of ${drawn} pixels differ`).toBeLessThan(SHARE);
		});

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	test(`${tier}: a lamp's picture stays sharp on a wall far from the lamp`, async ({ page }) => {
		test.setTimeout(240_000);
		const { width, height, pixels } = await pictureOf(page, tier, 'show=lamp&from=lamp');
		// The wall's middle, from top to bottom, over a few of the picture's level stripes.
		let [least, most] = [255, 0];
		for (let row = height / 2 - 6; row <= height / 2 + 6; row++) {
			const green = pixels[4 * (row * width + width / 2) + 1] ?? 0;
			least = Math.min(least, green);
			most = Math.max(most, green);
		}
		console.log(`LAMP ${tier}: stripes from ${least} to ${most}`);
		expect(most, 'the bright stripes').toBeGreaterThan(80);
		expect(least, 'the dark stripes').toBeLessThan(most * 0.5);
	});
