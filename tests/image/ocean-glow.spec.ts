// A low sun must shine through the tops of the waves that stand between it and the eye, and through
// no others. The page draws one sea with the glow on and off. With the sun ahead, the glow must add
// green light to a part of the picture and take light from none of it. With the sun behind the eye,
// it must change nothing. The spec needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	pixels: string;
}

/** The longest that one page may take to draw its image, for a slow software GPU. */
const PAGE_MS = 50_000;

async function pixels(page: Page, gpu: string, switches: string): Promise<Buffer> {
	const sketch = encodeURIComponent(`/tests/pages/sketches/ocean-glow-sketch.ts?${switches}`);
	await page.goto(
		`/tests/pages/image.html?gpu=${gpu}&hold=1&preset=high&size=240x135&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	return Buffer.from(frame.pixels, 'base64');
}

/** How the glow changes a picture: the shares of its pixels that gain green light and lose any. */
function change(on: Buffer, off: Buffer): { gains: number; loses: number; red: number } {
	let [gains, loses, green, red] = [0, 0, 0, 0];
	for (let i = 0; i < on.length; i += 4) {
		const by = [0, 1, 2].map((c) => (on[i + c] as number) - (off[i + c] as number));
		if ((by[1] as number) > 6) gains++;
		if (Math.min(...by) < -2) loses++;
		green += by[1] as number;
		red += by[0] as number;
	}
	const count = on.length / 4;
	return { gains: gains / count, loses: loses / count, red: red / Math.max(green, 1) };
}

for (const gpu of ['webgpu', 'webgl2']) {
	test(`ocean-glow: a low sun shines through the wave tops alone on ${gpu}`, async ({ page }) => {
		// Six page loads, each waiting at most PAGE_MS.
		test.setTimeout(6 * PAGE_MS);
		const ahead = change(await pixels(page, gpu, 'glow=1'), await pixels(page, gpu, 'glow=0'));
		const behind = change(
			await pixels(page, gpu, 'glow=1&sun=behind'),
			await pixels(page, gpu, 'glow=0&sun=behind'),
		);
		console.log(
			`OCEANGLOW ${gpu}: ahead gains ${ahead.gains.toFixed(3)}, loses ${ahead.loses.toFixed(3)}, red for green ${ahead.red.toFixed(2)}; behind gains ${behind.gains.toFixed(3)}`,
		);
		// Some of the water glows, and most of the picture stays as it was.
		expect(ahead.gains).toBeGreaterThan(0.02);
		expect(ahead.gains).toBeLessThan(0.5);
		expect(ahead.loses).toBeLessThan(0.001);
		// The light is green: clear water takes the red out of it.
		expect(ahead.red).toBeLessThan(0.6);
		expect(behind.gains).toBe(0);
		// The glow is gone by the time that the sun touches the horizon, so nothing jumps as it sets.
		const setting = change(
			await pixels(page, gpu, 'glow=1&sun=setting'),
			await pixels(page, gpu, 'glow=0&sun=setting'),
		);
		expect(setting.gains).toBeLessThan(0.002);
	});
}
