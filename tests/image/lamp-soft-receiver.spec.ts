// Soft lamp shadows do not shadow their own receiver, and keep the shadow of a narrow caster.
// A two-sided wall that is the map's only caster must look the same whether it casts or not. A
// thin post, about four tile texels across, must darken the ground under it with a soft edge. Both
// run on every GPU tier, and turning the caster's shadows off and on again reaches the same frame.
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

const TIERS = [
	{ query: 'webgpu', tier: 'webgpu' },
	{ query: 'compat', tier: 'webgpu-compat' },
	{ query: 'webgl2', tier: 'webgl2' },
] as const;

function imageOf(frame: Frame): Image {
	const pixels = new Uint8Array(Buffer.from(frame.pixels, 'base64'));
	const rgb = new Float32Array((pixels.length / 4) * 3);
	for (let i = 0, j = 0; i < pixels.length; i += 4, j += 3)
		for (let c = 0; c < 3; c++) rgb[j + c] = (pixels[i + c] ?? 0) / 255;
	return { width: frame.width, height: pixels.length / 4 / frame.width, rgb };
}

/** The mean luma over the box from `x0` to `x1` and `y0` to `y1`, both included. */
function boxLuma(image: Image, x0: number, x1: number, y0: number, y1: number): number {
	let sum = 0;
	let count = 0;
	for (let y = y0; y <= y1; y++)
		for (let x = x0; x <= x1; x++) {
			sum += luma(image, y * image.width + x);
			count++;
		}
	return sum / count;
}

async function visit(
	page: import('@playwright/test').Page,
	query: string,
	kind: string,
	extra = '',
) {
	await page.goto('about:blank');
	await page.goto(
		`lamp-soft-receiver.html?gpu=${query}&preset=high&still-camera=off&case=${kind}${extra}`,
	);
	const result = await pageResult<Result>(page, 180_000);
	expect(result.error).toBeUndefined();
	return result;
}

for (const { query, tier } of TIERS) {
	test(`a two-sided wall does not shadow itself under a soft lamp on ${tier}`, async ({ page }) => {
		test.setTimeout(600_000);
		const result = await visit(page, query, 'wall');
		expect(result.tier).toBe(tier);
		expect(result.failures).toEqual([]);
		expect(result.warnings).toEqual([]);
		const frames = (result.frames ?? []).map(imageOf);
		expect(frames).toHaveLength(3);
		const [on, off, onAgain] = frames as [Image, Image, Image];
		// The wall's pixels: those that show its lit face in either frame.
		const wall: number[] = [];
		for (let p = 0; p < on.width * on.height; p++)
			if (luma(on, p) > 0.05 || luma(off, p) > 0.05) wall.push(p);
		expect(wall.length).toBeGreaterThan(on.width * on.height * 0.1);
		let sum = 0;
		let differing = 0;
		for (const p of wall) {
			const change = Math.abs(luma(on, p) - luma(off, p));
			sum += change;
			if (change > 0.02) differing++;
		}
		const mean = sum / wall.length;
		// The wall is lit, and its own shadow map depth changes nothing: a casting receiver that
		// shadows itself would darken a part of it by a share of its light.
		expect(boxLuma(on, 0, on.width - 1, 0, on.height - 1)).toBeGreaterThan(0.02);
		expect(mean).toBeLessThan(0.003);
		expect(differing / wall.length).toBeLessThan(0.005);
		// Turning its shadows back on gives the first frame again.
		expect(boxLuma(onAgain, 0, onAgain.width - 1, 0, onAgain.height - 1)).toBeCloseTo(
			boxLuma(on, 0, on.width - 1, 0, on.height - 1),
			2,
		);
	});

	test(`a narrow post keeps its soft lamp shadow on ${tier}`, async ({ page }) => {
		test.setTimeout(600_000);
		const result = await visit(page, query, 'post');
		expect(result.tier).toBe(tier);
		expect(result.failures).toEqual([]);
		expect(result.warnings).toEqual([]);
		const frames = (result.frames ?? []).map(imageOf);
		expect(frames).toHaveLength(3);
		const [on, off, onAgain] = frames as [Image, Image, Image];
		// The post stands over the middle of the view, so its shadow falls around the middle pixel.
		const shadowOn = boxLuma(on, 318, 322, 178, 182);
		const shadowOff = boxLuma(off, 318, 322, 178, 182);
		const shadowAgain = boxLuma(onAgain, 318, 322, 178, 182);
		const lit = boxLuma(on, 400, 420, 178, 182);
		// The ground is lit, the post's shadow is clearly darker than the ground beside it, and the
		// shadow goes when the post stops casting.
		expect(lit).toBeGreaterThan(0.3);
		expect(shadowOn).toBeLessThan(lit * 0.6);
		expect(shadowOff).toBeGreaterThan(lit * 0.95);
		expect(shadowAgain).toBeLessThan(lit * 0.6);
	});
}

test('WebGL2 standard depth draws no lamp shadows and keeps the wall lit', async ({ page }) => {
	test.setTimeout(600_000);
	const result = await visit(page, 'webgl2', 'wall', '&depth=standard');
	expect(result.tier).toBe('webgl2');
	expect(result.failures).toEqual([]);
	expect(result.warnings).toEqual([]);
	const frames = (result.frames ?? []).map(imageOf);
	expect(frames).toHaveLength(3);
	const [on, off] = frames as [Image, Image, Image];
	const wall: number[] = [];
	for (let p = 0; p < on.width * on.height; p++)
		if (luma(on, p) > 0.05 || luma(off, p) > 0.05) wall.push(p);
	expect(wall.length).toBeGreaterThan(on.width * on.height * 0.1);
	let sum = 0;
	for (const p of wall) sum += Math.abs(luma(on, p) - luma(off, p));
	expect(sum / wall.length).toBeLessThan(0.003);
});
