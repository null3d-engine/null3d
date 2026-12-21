// Colors that are light go past 1: the fog, the background, an unlit surface, sprite or line, an
// emissive color and a scene pass's clear color. A custom material's uniform, which takes any
// finite numbers, draws beside them. The scene has no lights, so a color at half its value under
// an exposure of 1 gives the same light as the whole color under an exposure of one half. The two
// frames of one run must match, which needs no reference image, and the bright one throws E1204
// where a call still stops at 1. Each GPU path takes a turn, and WebGPU and WebGL2 take another on
// the 8-bit path, whose scene shaders tone map each color. The brightest background that the call
// takes, past the largest 16-bit float after the exposure, must draw white. The final pass limits
// each texel that it reads, so this test passes with or without the core's limit of that clear,
// which a unit test in output.rs checks.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

interface Frame {
	error?: string;
	tier: string;
	hdr: boolean;
	pixels: string;
}

const [WIDTH, HEIGHT] = [320, 180];
const SKETCH = '/tests/pages/sketches/bright-colors-sketch.ts';
/** The most that a channel may differ between the two frames: one step of rounding. */
const ROUNDING = 1;
/** Colors of the bright frame, at the least: the panels, the sprite, the line, the wall, the fog. */
const COLORS = 8;

/** The GPU paths, with the tier that the page reports. The last two draw 8-bit color. */
const PATHS = [
	{ name: 'WebGPU', query: 'gpu=webgpu', tier: 'webgpu', hdr: true },
	{ name: 'compatibility mode', query: 'gpu=compat', tier: 'webgpu-compat' },
	{ name: 'WebGL2', query: 'gpu=webgl2', tier: 'webgl2' },
	{ name: "WebGPU's 8-bit path", query: 'gpu=webgpu&hdr=off', tier: 'webgpu', hdr: false },
	{ name: "WebGL2's 8-bit path", query: 'gpu=webgl2&hdr=off', tier: 'webgl2', hdr: false },
] as const;
type Path = (typeof PATHS)[number];

/** The pixels of the scene on `path`, with `switches` for the sketch. */
async function draw(page: Page, path: Path, switches = ''): Promise<Buffer> {
	const sketch = encodeURIComponent(`${SKETCH}${switches}`);
	await page.goto(`image.html?${path.query}&hold=0&size=${WIDTH}x${HEIGHT}&sketch=${sketch}`);
	const frame = await pageResult<Frame>(page, 60_000);
	expect(frame.error).toBeUndefined();
	expect(frame.tier).toBe(path.tier);
	if ('hdr' in path) expect(frame.hdr).toBe(path.hdr);
	const pixels = Buffer.from(frame.pixels, 'base64');
	expect(pixels).toHaveLength(WIDTH * HEIGHT * 4);
	return pixels;
}

/** How many colors cover at least `share` of the frame, so edges and gradients count for none. */
function flatColors(pixels: Buffer, share = 0.001): number {
	const counts = new Map<number, number>();
	for (let i = 0; i < pixels.length; i += 4) {
		const color = pixels.readUIntBE(i, 3);
		counts.set(color, (counts.get(color) ?? 0) + 1);
	}
	return [...counts.values()].filter((count) => count >= share * WIDTH * HEIGHT).length;
}

for (const path of PATHS) {
	test(`colors past 1 draw as half the color at twice the exposure on ${path.name}`, async ({
		page,
	}) => {
		test.setTimeout(150_000);
		const bright = await draw(page, path);
		const dim = await draw(page, path, '?dim');
		let most = 0;
		for (let i = 0; i < bright.length; i++)
			most = Math.max(most, Math.abs((bright[i] ?? 0) - (dim[i] ?? 0)));
		console.log(`BRIGHT ${path.name}: the two frames differ by at most ${most} of 255`);
		expect(most).toBeLessThanOrEqual(ROUNDING);
		// Every surface drew, each in a color of its own.
		expect(flatColors(bright)).toBeGreaterThanOrEqual(COLORS);
	});

	test(`the brightest background draws white on ${path.name}`, async ({ page }) => {
		test.setTimeout(90_000);
		const pixels = await draw(page, path, '?limit');
		let least = 255;
		for (let i = 0; i < pixels.length; i += 4)
			least = Math.min(least, pixels[i] ?? 0, pixels[i + 1] ?? 0, pixels[i + 2] ?? 0);
		expect(least).toBeGreaterThanOrEqual(255 - ROUNDING);
	});
}
