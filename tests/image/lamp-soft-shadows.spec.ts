// Turning a spot light's soft edges on and off during play, on WebGL2. The scene starts with hard edges,
// whose shader reads the light's tile through a comparison sampler. The first soft edge loads the code
// that fetches the tile's texels instead, and the materials then keep it. So the last frame shows
// that both shaders draw the same hard edges. Two unseen plates hang over a floor at different
// heights: the soft edge of the high plate's shadow is wider than the low plate's. The `lamp-soft`
// picture tests hold the look of soft edges on every GPU path.
import { expect, test } from '@playwright/test';
import { type Image, luma } from '../lib/frame-pixels.ts';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	width: number;
	height: number;
	pixels: string;
}

interface Result {
	error?: string;
	tier?: string;
	frames?: Frame[];
	failures?: string[];
	warnings?: string[];
}

const SOFT = 0.2;
/** The columns and rows that cross the two shadows, in the 640 by 360 picture. */
const LOW_SCAN = { from: 110, to: 310, rows: [160, 200] as const };
const HIGH_SCAN = { from: 300, to: 560, rows: [150, 210] as const };

function imageOf(frame: Frame): Image {
	const pixels = new Uint8Array(Buffer.from(frame.pixels, 'base64'));
	const rgb = new Float32Array((pixels.length / 4) * 3);
	for (let i = 0, j = 0; i < pixels.length; i += 4, j += 3)
		for (let c = 0; c < 3; c++) rgb[j + c] = (pixels[i + c] ?? 0) / 255;
	return { width: frame.width, height: pixels.length / 4 / frame.width, rgb };
}

/** The mean change of luma across the shadow's left edge, in pixels, over the given rows. */
function edgeWidth(
	image: Image,
	scan: { from: number; to: number; rows: readonly [number, number] },
): number {
	const widths: number[] = [];
	for (let y = scan.rows[0]; y <= scan.rows[1]; y += 4) {
		let low = Number.POSITIVE_INFINITY;
		let high = 0;
		const row: number[] = [];
		for (let x = scan.from; x <= scan.to; x++) {
			const value = luma(image, y * image.width + x);
			row.push(value);
			low = Math.min(low, value);
			high = Math.max(high, value);
		}
		const range = high - low;
		if (range < 0.01) continue;
		const upper = low + range * 0.8;
		const lower = low + range * 0.2;
		const start = row.findIndex((value) => value < upper);
		if (start < 0) continue;
		let end = start;
		while (end < row.length && (row[end] as number) > lower) end++;
		widths.push(end - start);
	}
	return widths.reduce((sum, width) => sum + width, 0) / Math.max(widths.length, 1);
}

function difference(a: Image, b: Image): number {
	let sum = 0;
	for (let p = 0; p < a.width * a.height; p++)
		for (let c = 0; c < 3; c++) sum += Math.abs((a.rgb[3 * p + c] ?? 0) - (b.rgb[3 * p + c] ?? 0));
	return sum / (3 * a.width * a.height);
}

test('a spot light gains and loses soft edges during play on WebGL2', async ({ page }) => {
	test.setTimeout(180_000);
	await page.goto(
		`lamp-soft.html?gpu=webgl2&preset=high&still-camera=off&lamp=spot#${[0, SOFT, 0]}`,
	);
	const result = await pageResult<Result>(page, 180_000);
	expect(result.error).toBeUndefined();
	expect(result.tier).toBe('webgl2');
	expect(result.failures).toEqual([]);
	expect(result.warnings).toEqual([]);
	const frames = (result.frames ?? []).map(imageOf);
	expect(frames).toHaveLength(3);
	const [hard, soft, hardAgain] = frames as [Image, Image, Image];
	expect(edgeWidth(soft, HIGH_SCAN)).toBeGreaterThan(edgeWidth(soft, LOW_SCAN) + 2);
	expect(edgeWidth(soft, HIGH_SCAN)).toBeGreaterThan(edgeWidth(hard, HIGH_SCAN) + 2);
	expect(difference(hard, soft)).toBeGreaterThan(0.002);
	expect(difference(hard, hardAgain)).toBeLessThan(0.0005);
});
