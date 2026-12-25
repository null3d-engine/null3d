// A batch whose rows sit behind the camera, drawn in front of it by a vertex offset, with its
// culling turned off and on in turn in every frame of play. Each frame marks itself in the
// picture, green while culling is off and blue while it is on, so a frame must draw the batch
// exactly when its own marker says that the frame turned culling off, on every GPU path. The
// capture reports the frame it drew, so the marker and the reported number agree.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** The shares of a frame's pixels that are the marker's green, its blue, and the batch's red. */
interface Shares {
	green: number;
	blue: number;
	red: number;
}

interface Result {
	error?: string;
	capabilities: { tier: string };
	/** The first frame's shares, which shows the batch culled and holds no marker. */
	before: Shares;
	/** Each drawn frame after the sketch began, in the order the captures took them. */
	frames: ({ frame: number } & Shares)[];
	failures: string[];
}

/** Each GPU path's switch, and the tier that the engine reports for it. */
const PATHS = [
	{ path: 'webgpu', tier: 'webgpu' },
	{ path: 'compat', tier: 'webgpu-compat' },
	{ path: 'webgl2', tier: 'webgl2' },
] as const;

for (const gpu of PATHS)
	test(`a batch draws in the frame that changes its culling, on ${gpu.path}`, async ({ page }) => {
		test.setTimeout(120_000);
		await page.goto(`batch-uncull.html?gpu=${gpu.path}`);
		const result = await pageResult<Result>(page, 60_000);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.capabilities.tier).toBe(gpu.tier);
		// Behind the camera, the rows lie outside every frustum, so the frame before the sketch
		// changes culling draws none of them, against a black background and no marker.
		expect(result.before.red).toBe(0);
		expect(result.before.green).toBe(0);
		// The sketch turns culling off in each green frame, before the engine draws it, and on in
		// each blue one. The marker and the culling come from the same frame, so a change that
		// waits for a later table rebuild leaves every green frame without the rows. A frame's
		// background names the state that its own picture shows, and the capture reports the frame
		// it drew, so every green frame's number has one parity and every blue frame's the other.
		// The sketch picks the color from its own count of play frames, while the capture names the
		// engine's frame, which counts the setup's frames too. A calibration before play draws a
		// number of frames that depends on the GPU, so which parity is green differs between runs.
		const green = result.frames.filter(({ green }) => green > 0.5);
		const blue = result.frames.filter(({ blue }) => blue > 0.5);
		expect(green.length).toBeGreaterThanOrEqual(3);
		expect(blue.length).toBeGreaterThanOrEqual(3);
		const greenParity = (green[0]?.frame ?? 0) % 2;
		for (const frame of green) {
			expect(
				frame.frame % 2,
				`green ${frame.green.toFixed(3)} frame ${frame.frame}: the capture names the frame it drew`,
			).toBe(greenParity);
			expect(
				frame.red,
				`green ${frame.green.toFixed(3)} red ${frame.red.toFixed(3)}: the frame draws the unculled batch`,
			).toBeGreaterThan(0.005);
		}
		for (const frame of blue) {
			expect(
				frame.frame % 2,
				`blue ${frame.blue.toFixed(3)} frame ${frame.frame}: the capture names the frame it drew`,
			).toBe(greenParity ^ 1);
			expect(
				frame.red,
				`blue ${frame.blue.toFixed(3)} red ${frame.red.toFixed(3)}: the frame culls the batch again`,
			).toBe(0);
		}
	});
