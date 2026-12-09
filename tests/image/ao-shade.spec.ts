// How much ambient occlusion darkens its test scene, measured against the scene without it, on every
// tier. References that hold a fault keep the image comparison from catching it, so these tests
// measure the shade itself:
// - At the image's last row and column. The horizon step rebuilds each surface's normal from the
//   depths beside it. At the corner's right and bottom edges, a neighbor outside the corner reads
//   the edge texel's own depth and position, and leaves no direction to build a normal or a slope
//   from: the image then shows dark dots along its bottom row and right column. Occlusion must
//   darken the edge pixels about as much as the pixels one in from the edge.
// - On open stretches of the floor and the wall, which nothing hides, and at the large sphere's
//   contact with the floor. A flat surface must not occlude itself, at any texel size, and a round
//   contact must keep the shade that three.js's GTAOPass gives it.
// - In a picture one or two pixels high, whose occlusion steps are one texel down, so a texel has
//   no neighbor below or above to take a depth slope from. Without a guard the slope divides 0 by
//   0, and SwiftShader's WebGL2 darkened the picture by up to 77 levels.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';
import { IMAGE_RUNS } from './manifest.ts';

test.describe.configure({ mode: 'parallel' });

const TIERS = ['webgpu', 'compat', 'webgl2'];

/**
 * How much more occlusion may darken an edge pixel than the pixel one in from the edge, as the
 * mean of its channels out of 255. A dot darkened by 40 to 120 more; a soft edge of occlusion
 * moves by a few.
 */
const JUMP = 24;

/** The occlusion images that cover the whole canvas, and the scene without occlusion. */
const OCCLUDED = ['ao-default', 'ao-wide', 'ao-custom'];
const PLAIN = 'ao-off';

/** An area of the 640 x 360 picture, from its top left corner to its bottom right, inclusive. */
interface Area {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

/** Floor in front of the shapes, and wall above them, beyond the reach of every shape's shade. */
const OPEN_FLOOR: Area = { x0: 250, y0: 250, x1: 500, y1: 290 };
const OPEN_WALL: Area = { x0: 220, y0: 15, x1: 520, y1: 80 };
/** The line where the large sphere meets the floor, and the floor just in front of it. */
const SPHERE_CONTACT: Area = { x0: 318, y0: 198, x1: 354, y1: 205 };

/**
 * The most that occlusion may darken an open stretch of floor or wall, as a share of its light. A
 * surface that occludes itself darkened them by 0.7 to 0.8%.
 */
const OPEN_MOST = 0.002;

/**
 * The bounds of the large sphere's contact shade, as a share of the light there, for each of the
 * scene's settings. three.js's GTAOPass darkens the same area by 8.6% and 14.3%.
 */
const CONTACT: Record<string, [number, number]> = {
	'ao-default': [0.07, 0.11],
	'ao-wide': [0.12, 0.18],
};

/** The low pictures' sizes, and the most that occlusion may darken any pixel of them. */
const LOW_SIZES = ['160x1', '160x2'];
const LOW_MOST = 24;

interface Frame {
	error?: string;
	width: number;
	height: number;
	pixels: string;
}

interface Image {
	width: number;
	height: number;
	pixels: Uint8Array;
}

async function imageOf(page: Page, path: string): Promise<Image> {
	await page.goto(path);
	const frame = await pageResult<Frame>(page, 60_000);
	expect(frame.error).toBeUndefined();
	return {
		width: frame.width,
		height: frame.height,
		pixels: new Uint8Array(Buffer.from(frame.pixels, 'base64')),
	};
}

/** The page of a manifest test on a tier, drawn at `size` pixels when given. */
function pathOf(name: string, tier: string, size?: string): string {
	const run = IMAGE_RUNS.find((r) => r.test === name && r.tier === tier);
	if (!run) throw new Error(`the manifest has no ${name} run on ${tier}`);
	return size ? run.path.replace(/([?&]size=)[^&]*/, `$1${size}`) : run.path;
}

/** The mean of a pixel's channels, out of 255. */
function light(image: Image, x: number, y: number): number {
	const i = 4 * (y * image.width + x);
	return ((image.pixels[i] ?? 0) + (image.pixels[i + 1] ?? 0) + (image.pixels[i + 2] ?? 0)) / 3;
}

/**
 * The edge pixels that occlusion darkens by more than `JUMP` beyond the pixel one in from the
 * edge, as `x,y`: along the bottom row, then down the right column.
 */
function edgeDots(plain: Image, occluded: Image): string[] {
	const { width, height } = occluded;
	const darkening = (x: number, y: number) => light(plain, x, y) - light(occluded, x, y);
	const dots: string[] = [];
	for (let x = 0; x < width; x++)
		if (darkening(x, height - 1) - darkening(x, height - 2) > JUMP) dots.push(`${x},${height - 1}`);
	for (let y = 0; y < height; y++)
		if (darkening(width - 1, y) - darkening(width - 2, y) > JUMP) dots.push(`${width - 1},${y}`);
	return dots;
}

/** The mean share of its light that occlusion takes from each pixel of `area`. */
function shade(plain: Image, occluded: Image, area: Area): number {
	let sum = 0;
	let count = 0;
	for (let y = area.y0; y <= area.y1; y++)
		for (let x = area.x0; x <= area.x1; x++) {
			const lit = light(plain, x, y);
			sum += (lit - light(occluded, x, y)) / Math.max(lit, 1);
			count++;
		}
	return sum / count;
}

for (const tier of TIERS) {
	test(`ambient occlusion draws no dark dots along the bottom row and right column on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		const plain = await imageOf(page, pathOf(PLAIN, tier));
		for (const name of OCCLUDED) {
			const dots = edgeDots(plain, await imageOf(page, pathOf(name, tier)));
			expect.soft(dots, `${name} on ${tier}: dark dots at the edges`).toEqual([]);
		}
	});

	test(`ambient occlusion leaves open floor and wall unshaded and shades a sphere's contact on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		const plain = await imageOf(page, pathOf(PLAIN, tier));
		for (const [name, [least, most]] of Object.entries(CONTACT)) {
			const occluded = await imageOf(page, pathOf(name, tier));
			const at = (area: Area) => Number(shade(plain, occluded, area).toFixed(4));
			expect.soft(at(OPEN_FLOOR), `${name} on ${tier}: open floor`).toBeLessThanOrEqual(OPEN_MOST);
			expect.soft(at(OPEN_WALL), `${name} on ${tier}: open wall`).toBeLessThanOrEqual(OPEN_MOST);
			const contact = at(SPHERE_CONTACT);
			expect.soft(contact, `${name} on ${tier}: sphere contact`).toBeGreaterThanOrEqual(least);
			expect.soft(contact, `${name} on ${tier}: sphere contact`).toBeLessThanOrEqual(most);
		}
	});

	test(`ambient occlusion keeps a picture one or two pixels high lit on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		for (const size of LOW_SIZES) {
			const plain = await imageOf(page, pathOf(PLAIN, tier, size));
			const occluded = await imageOf(page, pathOf('ao-wide', tier, size));
			let darkest = 0;
			for (let y = 0; y < plain.height; y++)
				for (let x = 0; x < plain.width; x++)
					darkest = Math.max(darkest, light(plain, x, y) - light(occluded, x, y));
			expect
				.soft(darkest, `ao-wide at ${size} on ${tier}: darkest pixel`)
				.toBeLessThanOrEqual(LOW_MOST);
		}
	});
}
