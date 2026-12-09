// The packed small float scene color on each GPU path that draws HDR color (the page is
// tests/pages/scene-color-rounding.ts). The page draws a linear color ramp across the view: 0.9 to
// 1.0 at the quad's edges, whose visible part runs from about 0.904 to 0.996. The small format
// writes 6 mantissa bits for red and green and 5 for blue, so each step of the ramp's light is about
// one 8-bit level, and a device that truncates or rounds each write would draw it a level or so low
// in places and in bands. The scene shaders dither each write, so each column's mean follows the
// value that the ramp holds there. The same page at 16-bit floats is the control.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** What the page publishes. */
interface SceneColorRoundingResult {
	tier: string;
	width: number;
	height: number;
	pixels: string;
	/** How the device writes the packed format, or null where it was not measured. */
	sceneColorRounding: 'toward-zero' | 'nearest' | null;
	failures: string[];
	error?: string;
}

/** A frame's pixels, as the page captured them. */
interface Frame {
	width: number;
	height: number;
	pixels: Uint8Array;
}

/** The sketch's ramp values and quad half width, from scene-color-rounding-sketch.ts. */
const LEFT = 0.9;
const RIGHT = 1.0;
const HALF_WIDTH = 1.4;
/** The camera's view height, which sets the visible world width at the canvas's shape. */
const VIEW_HEIGHT = 2;
/**
 * The most that a column's mean may differ from the ramp's value, in 8-bit levels: the output's
 * dither in the mean, and rounding. Truncation moves a column about half a level low on average and
 * up to one level.
 */
const MOST_OFF = 0.6;
/** The most that the two scene colors' means over the whole view may differ. */
const MOST_BETWEEN = 0.25;

/** The engine's sRGB encoding of linear color from 0 to 1. */
const encode = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/** A frame from the page at `path`, with how the device writes the packed format. */
interface PageFrame {
	frame: Frame;
	rounding: 'toward-zero' | 'nearest' | null;
}

/** A frame from the page at `path`. */
async function frameOf(page: import('@playwright/test').Page, path: string): Promise<PageFrame> {
	page.on('console', (message) => {
		if (message.text().includes('rounding probe')) console.log(`PROBE ${message.text()}`);
	});
	await page.goto(path);
	const result = await pageResult<SceneColorRoundingResult>(page, 240_000);
	expect(result.error).toBeUndefined();
	expect(result.failures).toEqual([]);
	return {
		frame: {
			width: result.width,
			height: result.height,
			pixels: new Uint8Array(Buffer.from(result.pixels, 'base64')),
		},
		rounding: result.sceneColorRounding,
	};
}

/** The mean red level of each column, over the rows away from the view's edges. */
function columnMeans(frame: Frame): number[] {
	const means: number[] = [];
	const first = Math.floor(frame.height * 0.2);
	const last = Math.floor(frame.height * 0.8);
	for (let x = 0; x < frame.width; x++) {
		let sum = 0;
		for (let y = first; y < last; y++) sum += frame.pixels[4 * (y * frame.width + x)] as number;
		means.push(sum / (last - first));
	}
	return means;
}

/** The level that the ramp holds at column `x`'s middle, after the output's sRGB encoding. */
function idealLevel(x: number, frame: Frame): number {
	const viewWidth = (VIEW_HEIGHT * frame.width) / frame.height;
	const world = ((x + 0.5) / frame.width) * viewWidth - viewWidth / 2;
	const share = (world + HALF_WIDTH) / (2 * HALF_WIDTH);
	return encode(LEFT + (RIGHT - LEFT) * share) * 255;
}

/** The largest difference between a frame's column means and the ramp's values. */
function worstOff(frame: Frame, means: readonly number[]): number {
	return Math.max(...means.map((mean, x) => Math.abs(mean - idealLevel(x, frame))));
}

const mean = (values: readonly number[]) => values.reduce((a, b) => a + b, 0) / values.length;

const PATHS = [
	{ gpu: 'webgpu', tier: 'webgpu', switches: '' },
	{ gpu: 'webgl2', tier: 'webgl2', switches: '' },
	// Compatibility mode with MSAA starts on the 8-bit path, where no HDR color is drawn. FXAA is
	// the mode that gives it HDR color, and so the packed format.
	{ gpu: 'compat', tier: 'compat', switches: '&antialias=fxaa' },
] as const;

for (const { gpu, tier, switches } of PATHS)
	test(`the small scene color dithers its steps on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		await page.setViewportSize({ width: 800, height: 600 });
		const path = `scene-color-rounding.html?gpu=${gpu}&preset=high${switches}`;
		const wide = await frameOf(page, `${path}&scene-format=rgba16f`);
		const small = await frameOf(page, `${path}&scene-format=rg11b10`);
		expect([wide.frame.width, wide.frame.height]).toEqual([800, 600]);
		expect([small.frame.width, small.frame.height]).toEqual([800, 600]);
		const wideMeans = columnMeans(wide.frame);
		const smallMeans = columnMeans(small.frame);
		const wideOff = worstOff(wide.frame, wideMeans);
		const smallOff = worstOff(small.frame, smallMeans);
		console.log(
			`SCENECOLORROUNDING ${tier}: 16-bit worst column ${wideOff.toFixed(2)}, small float worst column ${smallOff.toFixed(2)}, means ${mean(wideMeans).toFixed(2)} and ${mean(smallMeans).toFixed(2)}; the probe read ${String(small.rounding)}`,
		);
		// The control holds the ramp, and the small format's dithered writes hold it too.
		expect(wideOff, 'the 16-bit ramp').toBeLessThanOrEqual(MOST_OFF);
		expect(smallOff, "the small float ramp's dithered columns").toBeLessThanOrEqual(MOST_OFF);
		expect(Math.abs(mean(smallMeans) - mean(wideMeans)), 'the two means').toBeLessThanOrEqual(
			MOST_BETWEEN,
		);
	});
