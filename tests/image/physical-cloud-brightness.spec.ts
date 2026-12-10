// The physical sky's volumetric cloud tier must draw as bright as its flat layer. The march lights
// its clouds from the physical sky's own radiance, whose scale differs from the analytic sky's, so a
// light that the march's reflectance leaves unscaled draws the physical clouds dark over the bright
// sky behind them. This spec draws the same scene twice, once with the flat layer and once with the
// march, and measures the sky over the clouds. It needs no reference picture, so it judges the light
// rather than a stored frame that could have been drawn with the fault.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';
import { IMAGE_RUNS } from './manifest.ts';

interface Frame {
	error?: string;
	width: number;
	height: number;
	pixels: string;
}

/** The longest that one page may take to draw its image, for a slow software GPU. */
const PAGE_MS = 180_000;

/** The share of the picture's height above the horizon that the sky over the clouds fills. */
const SKY_SHARE = 0.4;

/**
 * The share of the flat layer's brightness that the march must reach, and the share past which it
 * would be too bright. The march gives a cloud a shape and a shade, so it moves the sky it covers;
 * these bounds hold that move to the cloud's own light, which the fault put far below the lower one.
 */
const LEAST = 0.85;
const MOST = 1.15;

/** The mean brightness of the top of a picture, where the sky over the clouds stands. */
function skyBrightness(frame: Frame): number {
	const pixels = new Uint8Array(Buffer.from(frame.pixels, 'base64'));
	const rows = Math.floor(frame.height * SKY_SHARE);
	let sum = 0;
	let count = 0;
	for (let y = 0; y < rows; y++) {
		for (let x = 0; x < frame.width; x++) {
			const at = (y * frame.width + x) * 4;
			sum +=
				0.2126 * (pixels[at] ?? 0) +
				0.7152 * (pixels[at + 1] ?? 0) +
				0.0722 * (pixels[at + 2] ?? 0);
			count++;
		}
	}
	return sum / count;
}

async function drawn(page: Page, path: string): Promise<Frame> {
	await page.goto(path);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	return frame;
}

test('physical clouds: the march draws as bright as the flat layer', async ({ page }) => {
	const run = IMAGE_RUNS.find(
		(other) => other.test === 'clouds-physical' && other.tier === 'webgpu',
	);
	if (!run) throw new Error('the manifest has no clouds-physical run on WebGPU');
	test.setTimeout(2 * PAGE_MS);
	expect(run.path).toContain('cloudSteps=32');
	const flat = run.path.replace('cloudSteps=32', 'cloudSteps=0');
	const layer = skyBrightness(await drawn(page, flat));
	const volume = skyBrightness(await drawn(page, run.path));
	const ratio = volume / layer;
	console.log(
		`PHYSICALCLOUDS flat ${layer.toFixed(2)}, march ${volume.toFixed(2)}, ratio ${ratio.toFixed(3)}`,
	);
	expect(ratio).toBeGreaterThanOrEqual(LEAST);
	expect(ratio).toBeLessThanOrEqual(MOST);
});
