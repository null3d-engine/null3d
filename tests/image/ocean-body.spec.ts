// The light that a sea's own water scatters back must hide the bed under deep water and leave it in
// plain sight under shallow water. The page draws one sea over a white bed and over a red one. The
// shallow half must take the bed's color, and the deep half must look the same over both. The deep's
// color follows the light, so with no light it is black. The spec needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	width: number;
	height: number;
	pixels: string;
}

/** The longest that one page may take to draw its image, for a slow software GPU. */
const PAGE_MS = 180_000;
/** The share of the width on each side of the step in the bed that the means leave out. */
const MIDDLE = 0.2;

type Color = [number, number, number];

/** The mean color of the shallow half and of the deep half, over a bed of one color in one light. */
async function halves(page: Page, gpu: string, bed: string, light = '2'): Promise<[Color, Color]> {
	const sketch = encodeURIComponent(
		`/tests/pages/sketches/ocean-body-sketch.ts?bed=${bed}&light=${light}`,
	);
	await page.goto(
		`/tests/pages/image.html?gpu=${gpu}&hold=0&preset=high&size=160x90&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	const pixels = new Uint8Array(Buffer.from(frame.pixels, 'base64'));
	const mean = (from: number, to: number): Color => {
		const sum: Color = [0, 0, 0];
		const [left, right] = [Math.round(from * frame.width), Math.round(to * frame.width)];
		for (let y = 0; y < frame.height; y++)
			for (let x = left; x < right; x++)
				for (let c = 0; c < 3; c++)
					sum[c] = (sum[c] as number) + (pixels[(y * frame.width + x) * 4 + c] as number);
		return sum.map((v) => v / (frame.height * (right - left))) as Color;
	};
	return [mean(0, 0.5 - MIDDLE), mean(0.5 + MIDDLE, 1)];
}

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`ocean-body: deep water hides its bed and shallow water shows it on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_MS * 3);
		const [shallow, deep] = await halves(page, gpu, 'white');
		const [shallowRed, deepRed] = await halves(page, gpu, 'red');
		const [, deepDark] = await halves(page, gpu, 'white', '0');
		console.log(
			`OCEANBODY ${gpu}: shallow ${shallow.map(Math.round)} and ${shallowRed.map(Math.round)}, deep ${deep.map(Math.round)} and ${deepRed.map(Math.round)}, unlit ${deepDark.map(Math.round)}`,
		);
		// The white bed holds green and blue that the red one lacks.
		expect(shallow[1] - shallowRed[1]).toBeGreaterThan(60);
		for (let c = 0; c < 3; c++)
			expect(Math.abs((deep[c] as number) - (deepRed[c] as number))).toBeLessThan(2);
		// The deep keeps the water's own blue, which its light lifts well above black.
		expect(deep[2]).toBeGreaterThan(40);
		expect(deep[2]).toBeGreaterThan(deep[0] + 20);
		expect(Math.max(...deepDark)).toBeLessThan(1);
	});
