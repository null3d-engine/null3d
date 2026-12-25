// Light past the largest 16-bit float, 65,504, on every tier: the HDR limit tests of the image test
// manifest. The scene shaders limit the color that they write into the 16-bit float scene color,
// and the final pass and bloom limit what they read. Without that, CI's software GPU stores such
// light as infinity, and the tone mapping draws it black: the emissive sphere vanishes, the sun's
// highlight on the metal floor gets a black hole at its center, and bloom draws no glow at all.
// The image comparison catches a change of the picture. This spec checks the pixels that the fault
// turns black, so it fails even before a test has references. The NaN tests draw a plate whose
// upper half writes a NaN in every channel and whose lower half gives off light: the upper half
// must draw black on every path, the lower half must draw, and with bloom the sphere beside it must
// still glow, because a NaN that survives the blur covers the picture. With bloom, the glow must
// also stay soft: bloom's first step limits the light it takes from a pixel, and without that limit
// a light this bright clips the whole of the glow's radius to a flat, square block of white. On
// Low, whose bloom base is coarse, the final pass reads the base with a B-spline, and a linear read
// draws the sphere in a hard-edged block: the Low picture checks the glow's edges, at the whole
// canvas's render scale and at half of it, as dynamic resolution may draw Low.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';
import { IMAGE_RUNS } from './manifest.ts';

test.describe.configure({ mode: 'parallel' });

/** Where the emissive sphere's center draws, in pixels from the image's top-left corner. */
const SPHERE: Point = [102, 46];
/** Where the center of the sun's highlight on the floor draws. */
const HIGHLIGHT: Point = [160, 90];
/** Where the upper half of the ?nan plate, which writes NaN, draws, beside the sphere at [102, 46]. */
const NAN_HALF: Point = [218, 35];
/** The radius of the NaN half's sample: small enough to stay clear of the lit half's glow. */
const NAN_RADIUS = 2;
/** Where the lower half of the ?nan plate, which gives off light, draws. */
const LIT_HALF: Point = [218, 54];
/**
 * The highest value of any channel of the NaN half's pixels that still counts as black, out of 255.
 * The lit half's light stays below the bloom threshold, so a few steps of its edge's filtering are
 * all that may reach the NaN half.
 */
const BLACK = 3;
/** The lowest value of the lit half that proves the plate drew at all, out of 255. */
const LIT = 100;
/** The lowest value of each channel that counts as white, out of 255. */
const WHITE = 250;
/**
 * How far from the sphere's center bloom's glow must reach, in pixels. Bloom's first step holds
 * back the light of so small and bright a sphere, so its glow reaches less far than its light
 * alone would carry it.
 */
const GLOW_RADIUS = 20;
/**
 * The darkest channel that a pixel within the glow's radius may have, out of 255: 85% of the value
 * that a Mac's GPU draws for this sphere. A frame without bloom draws 0 to 5 there. With one
 * sample per pixel, a light smaller than a few pixels glows less, because fewer of the pixels that
 * it touches hold its light.
 */
const GLOW_FLOOR = 58;
const ONE_SAMPLE_GLOW_FLOOR = 46;
/**
 * The most pixels within the glow's radius that may draw white: the sphere and a small core around
 * it. A Mac's GPU draws 53 to 68, and bloom without its first step's limit draws 472 to 511.
 */
const CLIPPED_MOST = 300;

/** Where the sphere's center draws in the Low picture, which is twice as large. */
const SPHERE_LOW: Point = [205, 94];
/**
 * Where the Low picture's glow is checked, in pixels from the sphere's center: outside the sphere's
 * own rim, which meets the glow with a step of its own, and within the glow.
 */
const LOW_RING: readonly [number, number] = [5, 20];
/**
 * The largest change of the darkest channel between neighboring pixels of the Low glow, out of
 * 255. A Mac's GPU draws 35 with the B-spline read, and 103 to 104 with a linear read, at the edge
 * of the block. At half the render scale it draws 50 to 51 with the B-spline read, and 82 with a
 * linear read. SwiftShader draws 35, and 49 at half the render scale.
 */
const LOW_STEP_MOST = 60;

type Point = readonly [number, number];

interface Frame {
	error?: string;
	width: number;
	pixels: string;
}

interface Image {
	width: number;
	pixels: Uint8Array;
}

async function imageOf(page: Page, path: string): Promise<Image> {
	await page.goto(path);
	const frame = await pageResult<Frame>(page, 60_000);
	expect(frame.error).toBeUndefined();
	return { width: frame.width, pixels: new Uint8Array(Buffer.from(frame.pixels, 'base64')) };
}

/** Calls `visit` with each pixel within `radius` of `center`. */
function eachPixel(center: Point, radius: number, visit: (x: number, y: number) => void): void {
	for (let y = center[1] - radius; y <= center[1] + radius; y++)
		for (let x = center[0] - radius; x <= center[0] + radius; x++)
			if ((x - center[0]) ** 2 + (y - center[1]) ** 2 <= radius * radius) visit(x, y);
}

/** The darkest channel of the pixel at `x`, `y`. */
function low(image: Image, x: number, y: number): number {
	const i = 4 * (y * image.width + x);
	return Math.min(image.pixels[i] ?? 0, image.pixels[i + 1] ?? 0, image.pixels[i + 2] ?? 0);
}

/** The lightest channel of the pixel at `x`, `y`. */
function high(image: Image, x: number, y: number): number {
	const i = 4 * (y * image.width + x);
	return Math.max(image.pixels[i] ?? 0, image.pixels[i + 1] ?? 0, image.pixels[i + 2] ?? 0);
}

/** The darkest channel of each pixel within `radius` of `center`, as `x,y: value` for the darkest. */
function darkest(image: Image, center: Point, radius: number): { value: number; at: string } {
	let value = 255;
	let at = '';
	eachPixel(center, radius, (x, y) => {
		const here = low(image, x, y);
		if (here < value) [value, at] = [here, `${x},${y}`];
	});
	return { value, at };
}

/** The lightest channel of each pixel within `radius` of `center`, as `x,y: value` for the lightest. */
function lightest(image: Image, center: Point, radius: number): { value: number; at: string } {
	let value = 0;
	let at = '';
	eachPixel(center, radius, (x, y) => {
		const here = high(image, x, y);
		if (here > value) [value, at] = [here, `${x},${y}`];
	});
	return { value, at };
}

/** The pixels within `radius` of `center` whose every channel counts as white. */
function whiteCount(image: Image, center: Point, radius: number): number {
	let count = 0;
	eachPixel(center, radius, (x, y) => {
		if (low(image, x, y) >= WHITE) count++;
	});
	return count;
}

/**
 * The largest change of the darkest channel between a pixel of the `ring`, from its inner to its
 * outer radius around `center`, and its right or lower neighbor, as `x,y: value` for the pixel.
 */
function largestStep(
	image: Image,
	center: Point,
	ring: readonly [number, number],
): { value: number; at: string } {
	let value = 0;
	let at = '';
	eachPixel(center, ring[1], (x, y) => {
		if ((x - center[0]) ** 2 + (y - center[1]) ** 2 < ring[0] * ring[0]) return;
		const here = low(image, x, y);
		const step = Math.max(
			Math.abs(low(image, x + 1, y) - here),
			Math.abs(low(image, x, y + 1) - here),
		);
		if (step > value) [value, at] = [step, `${x},${y}`];
	});
	return { value, at };
}

/**
 * Checks that the sphere draws white and glows under bloom: the glow reaches its radius, and clips
 * no more than a small core to white.
 */
function expectGlow(image: Image, id: string): void {
	const floor = id.includes('compat') ? ONE_SAMPLE_GLOW_FLOOR : GLOW_FLOOR;
	const sphere = darkest(image, SPHERE, 1);
	expect.soft(sphere.value, `${id}: the sphere at ${sphere.at}`).toBeGreaterThanOrEqual(WHITE);
	const glow = darkest(image, SPHERE, GLOW_RADIUS);
	console.log(`HDRLIMIT ${id}: the glow draws ${glow.value} at least`);
	expect.soft(glow.value, `${id}: the glow at ${glow.at}`).toBeGreaterThanOrEqual(floor);
	const clipped = whiteCount(image, SPHERE, GLOW_RADIUS);
	expect.soft(clipped, `${id}: white pixels in the glow`).toBeLessThanOrEqual(CLIPPED_MOST);
}

for (const name of ['hdr-limit', 'hdr-limit-bloom'])
	test(`${name}: light past the largest 16-bit float draws white on every tier`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		const runs = IMAGE_RUNS.filter((run) => run.test === name);
		expect(runs.length).toBe(3);
		for (const run of runs) {
			const image = await imageOf(page, run.path);
			if (name === 'hdr-limit-bloom') {
				expectGlow(image, run.id);
				continue;
			}
			const sphere = darkest(image, SPHERE, 1);
			expect
				.soft(sphere.value, `${run.id}: the sphere at ${sphere.at}`)
				.toBeGreaterThanOrEqual(WHITE);
			const highlight = darkest(image, HIGHLIGHT, 2);
			expect
				.soft(highlight.value, `${run.id}: the highlight at ${highlight.at}`)
				.toBeGreaterThanOrEqual(WHITE);
		}
	});

/** The sketch's switch that draws the Low picture's scene at half the canvas's render scale. */
const HALF_SCALE = '%26scale%3D0.5';

test('hdr-limit-bloom-low: the glow on a coarse base has no hard edge', async ({ page }) => {
	test.setTimeout(360_000);
	const runs = IMAGE_RUNS.filter((run) => run.test === 'hdr-limit-bloom-low');
	expect(runs.length).toBe(3);
	for (const run of runs)
		for (const [path, id] of [
			[run.path, run.id],
			[`${run.path}${HALF_SCALE}`, `${run.id} at half scale`],
		] as const) {
			const image = await imageOf(page, path);
			// At half scale the sphere draws on fewer pixels, so its center alone counts.
			const sphere = darkest(image, SPHERE_LOW, 0);
			expect.soft(sphere.value, `${id}: the sphere at ${sphere.at}`).toBeGreaterThanOrEqual(WHITE);
			const step = largestStep(image, SPHERE_LOW, LOW_RING);
			expect
				.soft(step.value, `${id}: the glow's largest step, at ${step.at}`)
				.toBeLessThanOrEqual(LOW_STEP_MOST);
		}
});

for (const name of ['hdr-limit-nan', 'hdr-limit-nan-bloom', 'hdr-limit-nan-8-bit'])
	test(`${name}: a NaN draws black and does not spread through bloom`, async ({ page }) => {
		test.setTimeout(180_000);
		const runs = IMAGE_RUNS.filter((run) => run.test === name);
		expect(runs.length).toBe(name === 'hdr-limit-nan-8-bit' ? 2 : 3);
		for (const run of runs) {
			const image = await imageOf(page, run.path);
			const black = lightest(image, NAN_HALF, NAN_RADIUS);
			expect
				.soft(black.value, `${run.id}: the NaN half draws ${black.value} at ${black.at}`)
				.toBeLessThanOrEqual(BLACK);
			const lit = lightest(image, LIT_HALF, 3);
			expect
				.soft(lit.value, `${run.id}: the lit half draws ${lit.value} at ${lit.at}`)
				.toBeGreaterThanOrEqual(LIT);
			if (name !== 'hdr-limit-nan-bloom') continue;
			// A NaN that survived bloom's first step would poison the whole blur, so the sphere's
			// glow must still reach its usual radius.
			expectGlow(image, run.id);
		}
	});
