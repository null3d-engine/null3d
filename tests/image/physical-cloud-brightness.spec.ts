// The physical sky's volumetric cloud tier must draw as bright as its flat layer. The march lights
// its clouds from the physical sky's own radiance, whose scale differs from the analytic sky's, so a
// light that the march's reflectance leaves unscaled draws the physical clouds dark over the bright
// sky behind them. This spec draws the same scene twice, once with the flat layer and once with the
// march, and measures the sky over the clouds. It also fails when the two frames match, so a page
// that drew the flat layer twice cannot pass. It needs no reference picture, so it judges the light
// rather than a stored frame that could have been drawn with the fault.
// The analytic sky's clouds have a dark side of their own: opposite a low sun. There a cloudy sky is
// held to the brightness of the same sky without clouds.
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
const PAGE_MS = 60_000;

/** The share of the picture's height above the horizon that the sky over the clouds fills. */
const SKY_SHARE = 0.4;

/**
 * The share of the flat layer's brightness that the march must reach, and the share past which it
 * would be too bright. The march gives a cloud a shape and a shade, so it moves the sky it covers;
 * these bounds hold that move to the cloud's own light, which the fault put far below the lower one.
 */
const LEAST = 0.85;
const MOST = 1.15;

/**
 * The least share of the sky's pixels that the march must move against the flat layer, so a page
 * that drew the flat layer twice fails here rather than matching its own brightness.
 */
const LEAST_CHANGED = 0.02;

/** The share of the pixels whose red, green or blue moves by more than `step` levels between frames. */
function changedShare(a: Frame, b: Frame, step: number): number {
	const aPixels = new Uint8Array(Buffer.from(a.pixels, 'base64'));
	const bPixels = new Uint8Array(Buffer.from(b.pixels, 'base64'));
	const rows = Math.floor(a.height * SKY_SHARE);
	let changed = 0;
	let count = 0;
	for (let y = 0; y < rows; y++) {
		for (let x = 0; x < a.width; x++) {
			const at = (y * a.width + x) * 4;
			for (let c = 0; c < 3; c++) {
				if (Math.abs((aPixels[at + c] ?? 0) - (bPixels[at + c] ?? 0)) > step) {
					changed++;
					break;
				}
			}
			count++;
		}
	}
	return changed / count;
}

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
	// Two page loads, each waiting at most PAGE_MS.
	test.setTimeout(2 * PAGE_MS);
	expect(run.path).toContain('cloudSteps=32');
	const flat = run.path.replace('cloudSteps=32', 'cloudSteps=0');
	const layerFrame = await drawn(page, flat);
	const marchFrame = await drawn(page, run.path);
	const layer = skyBrightness(layerFrame);
	const volume = skyBrightness(marchFrame);
	const ratio = volume / layer;
	const changed = changedShare(layerFrame, marchFrame, 2);
	console.log(
		`PHYSICALCLOUDS flat ${layer.toFixed(2)}, march ${volume.toFixed(2)}, ratio ${ratio.toFixed(3)}, changed ${changed.toFixed(3)}`,
	);
	expect(changed).toBeGreaterThanOrEqual(LEAST_CHANGED);
	expect(ratio).toBeGreaterThanOrEqual(LEAST);
	expect(ratio).toBeLessThanOrEqual(MOST);
});

/**
 * The least share of the open sky's brightness that the analytic sky's clouds must keep opposite a
 * low sun. The sky's own light falls off steeply on that side, and clouds that gather their light
 * from it alone turn nearly black there. The limit lies midway between them and clouds that gather
 * light from all round.
 */
const LEAST_OPPOSITE = 0.68;
/** The sun's height behind the camera, as a share of its distance: about two degrees up. */
const LOW_SUN = 0.035;

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	test(`analytic clouds opposite a low sun stay bright on ${tier}`, async ({ page }) => {
		// Two page loads, each waiting at most PAGE_MS.
		test.setTimeout(2 * PAGE_MS);
		const path = (query: string) =>
			`image.html?gpu=${tier}&hold=0&preset=high&cloudSteps=32&size=640x360&sketch=${encodeURIComponent(`/tests/pages/sketches/clouds-sketch.ts?mode=sky&away=${LOW_SUN}${query}`)}`;
		const open = await drawn(page, path('&clear'));
		const cloudy = await drawn(page, path(''));
		const ratio = skyBrightness(cloudy) / skyBrightness(open);
		const changed = changedShare(open, cloudy, 2);
		console.log(`OPPOSITECLOUDS ${tier} ratio ${ratio.toFixed(3)}, changed ${changed.toFixed(3)}`);
		expect(changed).toBeGreaterThanOrEqual(LEAST_CHANGED);
		expect(ratio).toBeGreaterThanOrEqual(LEAST_OPPOSITE);
	});
