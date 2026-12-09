// Ambient occlusion at the image's last row and column, on every tier. The horizon step rebuilds
// each surface's normal from the depths beside it. At the corner's right and bottom edges, a
// neighbor outside the corner that reads the edge texel's own depth and position leaves no
// direction to build a normal from, and the image shows dark dots along its bottom row and right
// column. References that hold the dots keep the image comparison from catching them, so this spec
// compares the occlusion's images with the scene without it: occlusion must darken the edge
// pixels about as much as the pixels one in from the edge.
//
// The same comparison judges the shapes' own edges. The denoise blurs the occlusion over taps
// that keep to each surface. Taps whose shape changes from texel to texel, such as a disk squeezed
// toward a line of changing direction, take a different share of each surface beside an edge at
// each texel, and leave a comb of dots on the wall beside the blue bar and a dotted line above the
// boxes' tops. A tolerance from a surface's plane in world units takes the taps of a face that
// stands in front of the wall and faces the same way, so the wall's occlusion spreads onto the
// bar's front.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';
import { IMAGE_RUNS } from './manifest.ts';

test.describe.configure({ mode: 'parallel' });

/**
 * How much more occlusion may darken an edge pixel than the pixel one in from the edge, as the
 * mean of its channels out of 255. A dot darkened by 40 to 120 more; a soft edge of occlusion
 * moves by a few.
 */
const JUMP = 24;

/** The occlusion images that cover the whole canvas, and the scene without occlusion. */
const OCCLUDED = ['ao-default', 'ao-wide', 'ao-custom'];
const PLAIN = 'ao-off';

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

/**
 * The edge pixels that occlusion darkens by more than `JUMP` beyond the pixel one in from the
 * edge, as `x,y`: along the bottom row, then down the right column.
 */
function edgeDots(plain: Image, occluded: Image): string[] {
	const { width, height } = occluded;
	const light = (image: Image, x: number, y: number) => {
		const i = 4 * (y * width + x);
		return ((image.pixels[i] ?? 0) + (image.pixels[i + 1] ?? 0) + (image.pixels[i + 2] ?? 0)) / 3;
	};
	const darkening = (x: number, y: number) => light(plain, x, y) - light(occluded, x, y);
	const dots: string[] = [];
	for (let x = 0; x < width; x++)
		if (darkening(x, height - 1) - darkening(x, height - 2) > JUMP) dots.push(`${x},${height - 1}`);
	for (let y = 0; y < height; y++)
		if (darkening(width - 1, y) - darkening(width - 2, y) > JUMP) dots.push(`${width - 1},${y}`);
	return dots;
}

for (const tier of ['webgpu', 'compat', 'webgl2'])
	test(`ambient occlusion draws no dark dots along the bottom row and right column on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		const runOf = (name: string) => {
			const run = IMAGE_RUNS.find((r) => r.test === name && r.tier === tier);
			if (!run) throw new Error(`the manifest has no ${name} run on ${tier}`);
			return run;
		};
		const plain = await imageOf(page, runOf(PLAIN).path);
		for (const name of OCCLUDED) {
			const dots = edgeDots(plain, await imageOf(page, runOf(name).path));
			expect.soft(dots, `${name} on ${tier}: dark dots at the edges`).toEqual([]);
		}
	});

/**
 * How much more occlusion may darken a pixel of the wall than its own surface's pixels two away on
 * every line through it, in levels of the mean of its channels. A dot of the comb is darker by 6
 * to 15; the occlusion's soft falloff and its noise stay under 5.
 */
const DOT = 5;

/**
 * Where the dots lay, as [left, top, right, bottom] in pixels, inclusive: the wall beside the blue
 * bar's long sides, and the wall above the green box's top and above the bar's top. The places
 * where three surfaces meet, such as the bar's top corners and its foot, stay out: occlusion
 * gathers into a point there, as it should.
 */
const WALL_NEAR_EDGES: readonly (readonly [number, number, number, number])[] = [
	[400, 122, 470, 185],
	[245, 92, 300, 101],
	[424, 106, 452, 117],
];

/** The mean of a pixel's channels. */
function lightAt(image: Image, x: number, y: number): number {
	const i = 4 * (y * image.width + x);
	return ((image.pixels[i] ?? 0) + (image.pixels[i + 1] ?? 0) + (image.pixels[i + 2] ?? 0)) / 3;
}

/** Whether two pixels of the scene without occlusion show one surface: the same color within 4. */
function sameSurface(plain: Image, x: number, y: number, u: number, v: number): boolean {
	const i = 4 * (y * plain.width + x);
	const j = 4 * (v * plain.width + u);
	for (let c = 0; c < 3; c++)
		if (Math.abs((plain.pixels[i + c] ?? 0) - (plain.pixels[j + c] ?? 0)) > 4) return false;
	return true;
}

/**
 * The pixels in `WALL_NEAR_EDGES` that occlusion darkens by more than `DOT` beyond the pixels of
 * their own surface two away, on each of the lines across, down and along both diagonals that has
 * such a pixel, as `x,y`. A line of shade, as in a crease, has its own darkness along it, so only a
 * dot passes on every line.
 */
function edgeShapeDots(plain: Image, occluded: Image): string[] {
	const darkening = (x: number, y: number) => lightAt(plain, x, y) - lightAt(occluded, x, y);
	const dots: string[] = [];
	for (const [left, top, right, bottom] of WALL_NEAR_EDGES)
		for (let y = top; y <= bottom; y++)
			for (let x = left; x <= right; x++) {
				let lightest = Number.NEGATIVE_INFINITY;
				let lines = 0;
				for (const [dx, dy] of [
					[1, 0],
					[0, 1],
					[1, 1],
					[1, -1],
				] as const) {
					const ends = [1, -1]
						.map((k) => [x + 2 * k * dx, y + 2 * k * dy] as const)
						.filter(([u, v]) => sameSurface(plain, x, y, u, v));
					if (ends.length === 0) continue;
					lines++;
					const mean = ends.reduce((sum, [u, v]) => sum + darkening(u, v), 0) / ends.length;
					lightest = Math.max(lightest, mean);
				}
				if (lines >= 3 && darkening(x, y) - lightest > DOT) dots.push(`${x},${y}`);
			}
	return dots;
}

/**
 * The rows of the blue bar's front that the test reads, and a pixel in the middle of its front,
 * whose color marks the front's pixels.
 */
const BAR_ROWS = [130, 180] as const;
const BAR_MIDDLE = [432, 150] as const;

/**
 * How much more occlusion darkens the three pixels of the bar's front at each side of a row than
 * the pixels between them, in levels, over the rows: about 3 when the wall's occlusion spreads onto
 * the front, and none when the front keeps its own.
 */
function barFrontSpread(plain: Image, occluded: Image): number {
	const darkening = (x: number, y: number) => lightAt(plain, x, y) - lightAt(occluded, x, y);
	const [mx, my] = BAR_MIDDLE;
	let edges = 0;
	let middles = 0;
	let rows = 0;
	for (let y = BAR_ROWS[0]; y <= BAR_ROWS[1]; y++) {
		const front: number[] = [];
		for (let x = mx - 40; x <= mx + 40; x++) if (sameSurface(plain, mx, my, x, y)) front.push(x);
		if (front.length < 12) continue;
		const sides = [...front.slice(0, 3), ...front.slice(-3)];
		const middle = front.slice(4, -4);
		edges += sides.reduce((sum, x) => sum + darkening(x, y), 0) / sides.length;
		middles += middle.reduce((sum, x) => sum + darkening(x, y), 0) / middle.length;
		rows++;
	}
	expect(rows, "the bar's front lies in the rows that the test reads").toBeGreaterThan(40);
	return (edges - middles) / rows;
}

for (const tier of ['webgpu', 'compat', 'webgl2'])
	test(`ambient occlusion draws no dots beside the shapes and keeps the bar's front its own on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		const runOf = (name: string) => {
			const run = IMAGE_RUNS.find((r) => r.test === name && r.tier === tier);
			if (!run) throw new Error(`the manifest has no ${name} run on ${tier}`);
			return run;
		};
		const plain = await imageOf(page, runOf(PLAIN).path);
		for (const name of ['ao-default', 'ao-wide']) {
			const occluded = await imageOf(page, runOf(name).path);
			expect
				.soft(edgeShapeDots(plain, occluded), `${name} on ${tier}: dots beside the shapes`)
				.toEqual([]);
			expect
				.soft(
					barFrontSpread(plain, occluded),
					`${name} on ${tier}: the wall's occlusion on the bar's front`,
				)
				.toBeLessThan(1.5);
		}
	});
