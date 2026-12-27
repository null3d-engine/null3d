// Soft shadows of spot and point lamps on every GPU tier. Two unseen plates hang over a floor at
// different heights under one lamp: the low plate's shadow edge stays sharp, and the high plate's
// widens when the lamp has an angular size. The spec compares hard and soft frames and checks that
// the high shadow's edge is wider than the low shadow's and than the hard edge. Turning the size
// off and on during play must give the same pictures as a fresh start of each kind.
import { expect, type Page, test } from '@playwright/test';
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

const TIERS = [
	{ query: 'webgpu', tier: 'webgpu' },
	{ query: 'compat', tier: 'webgpu-compat' },
	{ query: 'webgl2', tier: 'webgl2' },
] as const;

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

async function visit(page: Page, query: string, lamp: string): Promise<Result> {
	await page.goto('about:blank');
	await page.goto(
		`lamp-soft.html?gpu=${query}&preset=high&still-camera=off&lamp=${lamp}#${[SOFT, 0, SOFT]}`,
	);
	const result = await pageResult<Result>(page, 180_000);
	expect(result.error).toBeUndefined();
	return result;
}

for (const { query, tier } of TIERS) {
	for (const lamp of ['spot', 'point'] as const) {
		test(`soft ${lamp} lamp shadows widen with the caster gap on ${tier}`, async ({ page }) => {
			test.setTimeout(600_000);
			const result = await visit(page, query, lamp);
			expect(result.tier).toBe(tier);
			expect(result.failures).toEqual([]);
			expect(result.warnings).toEqual([]);
			const frames = (result.frames ?? []).map(imageOf);
			expect(frames).toHaveLength(3);
			const [freshSoft, hard, turnedSoft] = frames as [Image, Image, Image];
			expect(edgeWidth(freshSoft, HIGH_SCAN)).toBeGreaterThan(edgeWidth(freshSoft, LOW_SCAN) + 2);
			expect(edgeWidth(freshSoft, HIGH_SCAN)).toBeGreaterThan(edgeWidth(hard, HIGH_SCAN) + 2);
			expect(edgeWidth(turnedSoft, HIGH_SCAN)).toBeGreaterThan(edgeWidth(turnedSoft, LOW_SCAN) + 2);
			expect(edgeWidth(turnedSoft, HIGH_SCAN)).toBeGreaterThan(edgeWidth(hard, HIGH_SCAN) + 2);
			expect(difference(freshSoft, hard)).toBeGreaterThan(0.002);
			expect(difference(freshSoft, turnedSoft)).toBeLessThan(0.002);
		});
	}
}
