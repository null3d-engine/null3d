// The sun and the moon show as long as they stand over the horizon, also behind a cloud that light
// still passes. Under a clear sky the disc stands out at each step from its rise into the night, and
// back from the night to its setting. A cloud that hides the disc glows where the light stands, less
// the thicker it is, and a really thick one does not glow at all. The spec reads each picture against
// the sky or the cloud beside the light, so it needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	pixels: string;
}

/** The width and height of a picture in pixels. */
type Size = readonly [number, number];
/** The size for a clear sky, where a disc must span a few pixels: a smaller one can fall between them. */
const CLEAR: Size = [480, 270];
/** The size for a sky with clouds, whose glow is far wider than a disc. */
const CLOUDED: Size = [160, 90];
/** How far beside the light the plain sky is read, in pixels: past the light's haze. */
const BESIDE = 180;
/** Two places beside the light, in pixels: within the glow but off the disc, and past the glow. */
const [GLOW, PAST] = [4, 24];
/** The least that a light stands over its surroundings, and the most that a hidden one may, of 255. */
const SHOWN = 6;
const HIDDEN = 4;
/** The longest that one page may take to draw its image, for a slow software GPU. */
const PAGE_MS = 180_000;

/** The mean of red, green and blue over the 3 x 3 pixels around a place. */
function mean(pixels: Uint8Array, width: number, x: number, y: number): number {
	let sum = 0;
	for (let dy = -1; dy <= 1; dy++)
		for (let dx = -1; dx <= 1; dx++)
			for (let c = 0; c < 3; c++) sum += pixels[((y + dy) * width + x + dx) * 4 + c] as number;
	return sum / 27;
}

/** The picture of a light at the middle of the view, by the sketch's switches. */
async function picture(
	page: Page,
	gpu: string,
	steps: number,
	size: Size,
	query: string,
): Promise<Uint8Array> {
	const sketch = `/tests/pages/sketches/behind-cloud-sketch.ts?${query}`;
	await page.goto(
		`image.html?gpu=${gpu}&hold=0&preset=high&cloudSteps=${steps}&size=${size.join('x')}&sketch=${encodeURIComponent(sketch)}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	return new Uint8Array(Buffer.from(frame.pixels, 'base64'));
}

/** How far a place `from` pixels beside the light stands over one `to` pixels beside it. */
function stands(pixels: Uint8Array, [width, height]: Size, from: number, to: number): number {
	const at = (x: number) => mean(pixels, width, width / 2 + x, height / 2);
	return Math.min(at(from), at(-from)) - Math.max(at(to), at(-to));
}

test('a risen moon and sun show at every step under a clear sky', async ({ page }) => {
	const steps = Array.from({ length: 10 }, (_, k) => k / 10);
	test.setTimeout(PAGE_MS * 4);
	for (const [light, hours] of [
		['moon', steps.map((step) => 18.1 + step)],
		['moon', steps.map((step) => 5.9 - step)],
		['sun', steps.map((step) => 6.1 + step)],
		['sun', steps.map((step) => 17.9 - step)],
	] as const)
		for (const hour of hours)
			expect(
				stands(
					await picture(page, 'webgpu', 0, CLEAR, `light=${light}&hour=${hour.toFixed(2)}`),
					CLEAR,
					0,
					BESIDE,
				),
				`the ${light} at ${hour.toFixed(1)}`,
			).toBeGreaterThan(SHOWN);
});

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`a cloud glows before the sun and the moon until it is thick on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_MS * 4);
		const glow = async (cloud: string, light: string, hour: number, density: number) => {
			const query = `cloud=${cloud}&light=${light}&hour=${hour}&density=${density}`;
			return stands(await picture(page, gpu, 32, CLOUDED, query), CLOUDED, GLOW, PAST);
		};
		for (const [light, hour] of [
			['sun', 12],
			['moon', 22],
		] as const) {
			expect(
				await glow('broad', light, hour, 0.2),
				`the ${light} behind a medium cloud`,
			).toBeGreaterThan(SHOWN);
			expect(await glow('broad', light, hour, 2), `the ${light} behind a thick cloud`).toBeLessThan(
				HIDDEN,
			);
		}
		expect(await glow('layer', 'sun', 12, 2), 'the sun behind a thick layer').toBeLessThan(HIDDEN);
	});
