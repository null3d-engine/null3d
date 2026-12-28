// The boats' reflections in the island's harbour hold still from frame to frame: a ripple finer than
// a pixel would bend each pixel's reflection its own way, and thin masts would break into dashes that
// change every frame. Each case draws the harbour at two moments one frame apart, in the route's low
// pass over it, and compares the water that reflects the boats.
import { expect, type Page, test } from '@playwright/test';
import { differentShare } from '../lib/images.ts';
import { SOFTWARE_GPU } from '../lib/matrix.ts';

// Each case opens a page of its own and shares nothing with the other, and each takes minutes on a
// software GPU, so the two may run on different workers and in different shards.
test.describe.configure({ mode: 'parallel' });

/**
 * The route's time in its low pass over the harbour, in seconds, and one frame later. There the
 * frame's bottom rows show the harbour's water and its boats alone. At other times they take in the
 * quay or the rocks, whose edges move with the camera from frame to frame, so a change of the
 * route's shots moves this time with them.
 */
const HOLDS = [29.4, 29.4 + 1 / 60];
/** The software GPU's lighter harbour rain of the same ocean bands: a later moment needs fewer steps. */
const SOFTWARE_HOLDS = [1.2, 1.2 + 1 / 60];
/** The sketch that the island showcase draws, or the lighter harbour on the software GPU. */
const ISLAND = '/examples/showcase/island/sketch.ts';
const HARBOUR = '/tests/pages/sketches/harbour-water-sketch.ts';
/** The picture's size. */
const [WIDTH, HEIGHT] = SOFTWARE_GPU ? [320, 180] : [640, 360];
/**
 * The rows compared: the island's bottom rows show its water and boats; the harbour sketch's rows
 * 88 to 150 hold the reflections of its masts and hulls, which lie across those rows.
 */
const [ROW_TOP, ROW_BOTTOM] = SOFTWARE_GPU ? [88, 150] : [HEIGHT - 50, HEIGHT - 1];
/** The preset that the demo plays: lower on the software GPU. */
const PRESET = SOFTWARE_GPU ? 'low' : 'high';
/** How far a color channel may move in a frame, out of 255, before the pixel counts as changed. */
const CHANNEL = 24;
/** The share of the water's pixels that may change: about 1 per cent do, and 2 did with the fine ripples. */
const MAX_CHANGED = 0.015;
/** How long one held frame may take: the two frames of a test take twice this long. */
const HOLD_MS = SOFTWARE_GPU ? 60_000 : 120_000;

/** The water's rows of the harbour's held frame at a time. */
async function water(page: Page, query: string, hold: number): Promise<Uint8Array> {
	const sketch = SOFTWARE_GPU ? HARBOUR : ISLAND;
	await page.goto(
		`image.html?${query}&hold=${hold}&preset=${PRESET}&size=${WIDTH}x${HEIGHT}&moments=on&sketch=${sketch}`,
	);
	await page.waitForFunction('globalThis.__null3dHold !== undefined', undefined, {
		timeout: HOLD_MS,
	});
	const rows = await page.evaluate(
		([width, top, bottom]) => {
			const held = (globalThis as Record<string, unknown>).__null3dHold as {
				ok: boolean;
				error?: string;
				pixels: Uint8Array;
			};
			if (!held.ok) throw new Error(held.error);
			return Array.from(held.pixels.subarray(top * width * 4, (bottom + 1) * width * 4));
		},
		[WIDTH, ROW_TOP, ROW_BOTTOM] as const,
	);
	return Uint8Array.from(rows);
}

const cases = SOFTWARE_GPU
	? ([['WebGL2', 'gpu=webgl2']] as const)
	: ([
			['WebGPU', 'gpu=webgpu'],
			['WebGL2', 'gpu=webgl2'],
		] as const);
for (const [path, query] of cases)
	test(`the harbour's reflections hold still from frame to frame on ${path}`, async ({ page }) => {
		// The two paths share the water's WGSL, which holds the ripples' size to a pixel, so the
		// software GPU checks it on WebGL2 alone, at a lower preset and size.
		test.setTimeout(2 * HOLD_MS);
		const holds = SOFTWARE_GPU ? SOFTWARE_HOLDS : HOLDS;
		const [a, b] = [
			await water(page, query, holds[0] as number),
			await water(page, query, holds[1] as number),
		];
		const changed = differentShare(a, b, CHANNEL);
		console.log(`changed ${path}: ${changed.toFixed(4)}`);
		expect(changed).toBeLessThan(MAX_CHANGED);
	});
