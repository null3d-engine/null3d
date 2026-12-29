// The sun and the moon of a physical sky are round discs of their true size, whose edges fade over
// one pixel in steps that the eye sees as even. The sun is thousands of times white, so an edge that
// fades its light in even parts shows as white steps, and the disc as a square with its corners cut.
// The spec compares each pixel's share between the sky and white with the share that a round disc
// covers of it, for discs of several sizes and three places between the pixels. A sun behind fog or a
// thin cloud keeps its size and its soft edge, and the fog takes its share of the light. A sun half
// under the horizon ends there at once.
// The spec needs no reference picture, and the shader library test holds the disc's light.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	pixels: string;
}

const [WIDTH, HEIGHT] = [160, 90];
/** The radius of the discs in degrees, and in pixels: one for each size that the spec draws. */
const DISC_RADIUS = 0.2675;
const RADII = [2.6, 3, 3.6, 4.8];
const DEGREE = Math.PI / 180;
/** The disc of the test at the horizon. */
const LARGE = 4.8;
/** The view's height in degrees that shows a disc with a radius of `radius` pixels. */
const fovFor = (radius: number) =>
	(2 * Math.atan((Math.tan(DISC_RADIUS * DEGREE) * HEIGHT) / 2 / radius)) / DEGREE;
/** The places of the disc from the middle of the picture, in pixels to the left and down. */
const PLACES = [
	[0, 0],
	[0.25, 0.4],
	[0.5, 0.5],
] as const;
/** The longest that one page may take to draw its image. */
const PAGE_MS = 20_000;

/** The picture's greens, with the disc of `query`'s hour in its middle, moved by a part of a pixel. */
async function greens(page: Page, gpu: string, query: string, radius: number, left = 0, down = 0) {
	const sketch = `/tests/pages/sketches/sun-edge-sketch.ts?fov=${fovFor(radius)}&right=${left / HEIGHT}&up=${down / HEIGHT}&${query}`;
	await page.goto(
		`image.html?gpu=${gpu}&hold=0&preset=high&size=${WIDTH}x${HEIGHT}&sketch=${encodeURIComponent(sketch)}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	return Buffer.from(frame.pixels, 'base64').filter((_, at) => at % 4 === 1);
}

/** Each pixel near the disc: its share between the sky beside it and white, and its distance. */
function shares(picture: Uint8Array, radius: number, left: number, down: number) {
	const found: { share: number; distance: number }[] = [];
	for (let y = 0; y < HEIGHT; y++)
		for (let x = 0; x < WIDTH; x++) {
			const across = x + 0.5 - WIDTH / 2 + left;
			const low = y + 0.5 - HEIGHT / 2 - down;
			const distance = Math.hypot(across, low);
			if (distance < radius + 6) found.push({ share: picture[y * WIDTH + x] as number, distance });
		}
	const beside = found.filter(({ distance }) => distance >= radius + 3);
	const sky = beside.reduce((sum, { share }) => sum + share, 0) / beside.length;
	expect(sky, 'the sky is darker than the disc').toBeLessThan(200);
	return found
		.filter(({ distance }) => distance < radius + 3)
		.map((pixel) => ({ ...pixel, share: (pixel.share - sky) / (255 - sky) }));
}

/** How far the disc of `query` in each place is from a round one, and how wide it shows. */
async function outline(page: Page, gpu: string, name: string, query: string, radius: number) {
	const found = [];
	for (const [left, down] of PLACES) {
		const picture = await greens(page, gpu, query, radius, left, down);
		const near = shares(picture, radius, left, down);
		const round = (distance: number) => Math.min(1, Math.max(0, radius - distance + 0.5));
		const off = Math.max(...near.map(({ share, distance }) => Math.abs(share - round(distance))));
		const area = near.reduce((sum, { share }) => sum + share, 0);
		const across = 2 * Math.sqrt(area / Math.PI);
		console.log(
			`SUNEDGE ${name} ${gpu} at ${left}, ${down}: ${off.toFixed(2)} off a round disc, ${across.toFixed(2)} of ${(2 * radius).toFixed(2)} pixels across`,
		);
		found.push({ off, across });
	}
	return found;
}

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const [body, query] of [
		['sun', 'hour=10'],
		['moon', 'hour=0&moon'],
	] as const)
		test(`the ${body} is round and has its true size on ${gpu}`, async ({ page }) => {
			// One page load for each radius and place: RADII.length * PLACES.length loads, each
			// waiting at most PAGE_MS.
			test.setTimeout(RADII.length * PLACES.length * PAGE_MS);
			for (const radius of RADII)
				for (const { off, across } of await outline(page, gpu, body, query, radius)) {
					// So close to a round disc, a half covered pixel shows neither as white nor as the sky.
					expect(off, 'the furthest pixel from a round disc').toBeLessThan(0.3);
					expect(Math.abs(across - 2 * radius), 'the difference in width').toBeLessThan(0.5);
				}
		});

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const [front, query] of [
		// So dense a fog leaves a rim that was placed for a clear sky far too dark to show.
		['fog', 'fog=0.97&hour=10'],
		// The sunlit sheet is nearly white, so a lower exposure leaves room between it and the disc.
		['a thin cloud', 'veil=0.5&hour=10&light=0.25'],
	] as const)
		test(`the sun keeps its size and its soft edge behind ${front} on ${gpu}`, async ({ page }) => {
			// One page load for each place: PLACES.length loads, each waiting at most PAGE_MS.
			test.setTimeout(PLACES.length * PAGE_MS);
			for (const { off, across } of await outline(page, gpu, front, query, LARGE)) {
				expect.soft(off, 'the furthest pixel from a round disc').toBeLessThan(0.35);
				expect.soft(Math.abs(across - 2 * LARGE), 'the difference in width').toBeLessThan(0.7);
			}
		});

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`the sun shines through fog with the light that the fog lets pass on ${gpu}`, async ({
		page,
	}) => {
		// Three page loads, each waiting at most PAGE_MS.
		test.setTimeout(3 * PAGE_MS);
		// The fog lets a thousandth of the light pass. The same sun in a clear sky, a thousand times
		// darker, must look the same.
		const middle = async (query: string) => {
			const picture = await greens(page, gpu, `linear&hour=10&${query}`, LARGE);
			const v = (picture[Math.floor(HEIGHT / 2) * WIDTH + WIDTH / 2] as number) / 255;
			return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
		};
		const [foggy, clear] = [await middle('fog=0.999&light=0.016'), await middle('light=0.000016')];
		console.log(
			`SUNEDGE light through fog ${gpu}: ${foggy.toFixed(3)}, and ${clear.toFixed(3)} in a clear sky a thousand times darker`,
		);
		expect(clear, 'the disc is neither black nor white').toBeGreaterThan(0.1);
		expect(clear, 'the disc is neither black nor white').toBeLessThan(0.8);
		expect(Math.abs(foggy / clear - 1), 'the difference in light').toBeLessThan(0.1);
		// Fog over the whole sky hides the sun.
		const picture = await greens(page, gpu, 'fog=1&hour=10', LARGE);
		const [least, most] = [Math.min(...picture), Math.max(...picture)];
		console.log(`SUNEDGE full fog ${gpu}: ${least} to ${most} in the whole picture`);
		expect(most - least, 'the picture shows even fog').toBeLessThan(6);
	});

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`the horizon cuts the low sun at once on ${gpu}`, async ({ page }) => {
		// One page load, waiting at most PAGE_MS.
		test.setTimeout(PAGE_MS);
		const picture = await greens(page, gpu, 'hour=18', LARGE);
		const column = Array.from(
			{ length: HEIGHT },
			(_, y) => picture[y * WIDTH + WIDTH / 2] as number,
		);
		const last = column.findLastIndex((green) => green > 230);
		console.log(`SUNEDGE horizon ${gpu}: ${column.slice(last - 6, last + 4).join(' ')}`);
		expect(last, 'the sun is in the picture').toBeGreaterThan(HEIGHT / 2 - LARGE);
		expect(last, 'the horizon hides its lower half').toBeLessThan(HEIGHT / 2 + 2);
		expect(column[last + 1], 'the ground right under the sun').toBeLessThan(
			(column[last + 4] as number) + 12,
		);
	});
