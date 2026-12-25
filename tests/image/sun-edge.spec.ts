// The sun and the moon of a physical sky are round discs of their true size, whose edges fade over
// one pixel in steps that the eye sees as even. The sun is thousands of times white, so an edge that
// fades its light in even parts shows as white steps, and the disc as a square with its corners cut.
// The spec compares each pixel's share between the sky and white with the share that a round disc
// covers of it, for three places of the disc between the pixels. A sun half under the horizon ends
// there at once. The spec needs no reference picture, and the shader library test holds the disc's
// whole light.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	pixels: string;
}

const [WIDTH, HEIGHT] = [160, 90];
/** The view's height and the radius of the discs, in degrees. */
const FOV = 5;
const DISC_RADIUS = 0.2675;
const DEGREE = Math.PI / 180;
/** The discs' radius in pixels. */
const RADIUS = (Math.tan(DISC_RADIUS * DEGREE) / Math.tan((FOV / 2) * DEGREE)) * (HEIGHT / 2);
/** The places of the disc from the middle of the picture, in pixels to the left and down. */
const PLACES = [
	[0, 0],
	[0.25, 0.4],
	[0.5, 0.5],
] as const;
/** The longest that one page may take to draw its image. */
const PAGE_MS = 180_000;

/** The directions around a disc in which the edge is checked for a pixel between the sky and white. */
const DIRECTIONS = 8;

/** The picture's greens, with the disc of `query`'s hour in its middle, moved by a part of a pixel. */
async function greens(page: Page, gpu: string, query: string, left = 0, down = 0) {
	const sketch = `/tests/pages/sketches/sun-edge-sketch.ts?fov=${FOV}&right=${left / HEIGHT}&up=${down / HEIGHT}&${query}`;
	await page.goto(
		`image.html?gpu=${gpu}&hold=0&preset=high&size=${WIDTH}x${HEIGHT}&sketch=${encodeURIComponent(sketch)}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	return Buffer.from(frame.pixels, 'base64').filter((_, at) => at % 4 === 1);
}

/** Each pixel near the disc: its share between the sky beside the disc and white, and its place. */
function shares(picture: Uint8Array, left: number, down: number) {
	const found: { share: number; distance: number; direction: number }[] = [];
	for (let y = 0; y < HEIGHT; y++)
		for (let x = 0; x < WIDTH; x++) {
			const across = x + 0.5 - WIDTH / 2 + left;
			const low = y + 0.5 - HEIGHT / 2 - down;
			const distance = Math.hypot(across, low);
			if (distance < RADIUS + 6)
				found.push({
					share: picture[y * WIDTH + x] as number,
					distance,
					direction:
						Math.floor((Math.atan2(low, across) / (2 * Math.PI) + 1) * DIRECTIONS) % DIRECTIONS,
				});
		}
	const beside = found.filter(({ distance }) => distance >= RADIUS + 3);
	const sky = beside.reduce((sum, { share }) => sum + share, 0) / beside.length;
	expect(sky, 'the sky is darker than the disc').toBeLessThan(200);
	return found
		.filter(({ distance }) => distance < RADIUS + 3)
		.map((pixel) => ({ ...pixel, share: (pixel.share - sky) / (255 - sky) }));
}

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const [body, query] of [
		['sun', 'hour=10'],
		['moon', 'hour=0&moon'],
	] as const)
		test(`the ${body} is round and has its true size on ${gpu}`, async ({ page }) => {
			test.setTimeout(PAGE_MS * PLACES.length + 60_000);
			for (const [left, down] of PLACES) {
				const near = shares(await greens(page, gpu, query, left, down), left, down);
				const off = Math.max(
					...near.map(({ share, distance }) =>
						Math.abs(share - Math.min(1, Math.max(0, RADIUS - distance + 0.5))),
					),
				);
				const area = near.reduce((sum, { share }) => sum + share, 0);
				const across = 2 * Math.sqrt(area / Math.PI);
				const between = new Set(
					near.filter(({ share }) => share > 0.1 && share < 0.9).map(({ direction }) => direction),
				);
				console.log(
					`SUNEDGE ${body} ${gpu} at ${left}, ${down}: ${off.toFixed(2)} off a round disc, ${across.toFixed(2)} of ${(2 * RADIUS).toFixed(2)} pixels across, soft in ${between.size} directions`,
				);
				expect(off, 'the furthest pixel from a round disc').toBeLessThan(0.3);
				expect(Math.abs(across - 2 * RADIUS), 'the difference in width').toBeLessThan(0.5);
				expect(between.size, 'the directions with a soft edge').toBe(DIRECTIONS);
			}
		});

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`the horizon cuts the low sun at once on ${gpu}`, async ({ page }) => {
		test.setTimeout(PAGE_MS + 60_000);
		const picture = await greens(page, gpu, 'hour=18');
		const column = Array.from(
			{ length: HEIGHT },
			(_, y) => picture[y * WIDTH + WIDTH / 2] as number,
		);
		const last = column.findLastIndex((green) => green > 230);
		console.log(`SUNEDGE horizon ${gpu}: ${column.slice(last - 6, last + 4).join(' ')}`);
		expect(last, 'the sun is in the picture').toBeGreaterThan(HEIGHT / 2 - RADIUS);
		expect(last, 'the horizon hides its lower half').toBeLessThan(HEIGHT / 2 + 2);
		expect(column[last + 1], 'the ground right under the sun').toBeLessThan(
			(column[last + 4] as number) + 12,
		);
	});
