// A custom material must draw a mesh that has no texture coordinates when its shader never names
// them. The standard template once asked every custom material for the first texture coordinates,
// so the renderer found no vertex format to draw and dropped the draw in silence: the page stayed
// black on both paths. This draws a quad without coordinates and counts its green pixels.
import { expect, type Page, test } from '@playwright/test';

const SKETCH = '/tests/pages/sketches/custom-no-uv-sketch.ts';
const SIZE = '320x180';
/** The least share of the frame that the quad covers, which fills most of it. */
const LEAST_COVER = 0.1;

/** The pixels of one held frame of the sketch, as RGBA. */
async function held(page: Page, query: string): Promise<Uint8Array> {
	const sketch = `${SKETCH}?${query}`;
	await page.goto(
		`/tests/pages/image.html?sketch=${encodeURIComponent(sketch)}&hold=0.2&size=${SIZE}&preset=medium&${query}`,
	);
	await page.waitForFunction(
		() => (globalThis as { __null3dHold?: unknown }).__null3dHold !== undefined,
		undefined,
		{ timeout: 120_000 },
	);
	const held = await page.evaluate(
		() =>
			(
				globalThis as unknown as {
					__null3dHold: { ok: boolean; error?: string; pixels?: number[] };
				}
			).__null3dHold,
	);
	expect(held.ok, held.error ?? 'the page held its frame').toBe(true);
	if (!held.pixels) throw new Error('the held frame carried no pixels');
	return Uint8Array.from(held.pixels);
}

/** The share of the frame drawn green. */
function greenShare(pixels: Uint8Array): number {
	let green = 0;
	for (let at = 0; at < pixels.length; at += 4) {
		const [r, g] = [pixels[at] as number, pixels[at + 1] as number];
		if (g > 40 && g > r + 20) green++;
	}
	return green / (pixels.length / 4);
}

for (const [name, gpu] of [
	['WebGPU', 'gpu=webgpu'],
	['WebGL2', 'gpu=webgl2'],
] as const)
	test(`a custom material draws a mesh without texture coordinates on ${name}`, async ({
		page,
		browserName,
	}, info) => {
		test.skip(
			browserName !== 'chromium' || info.project.name !== 'chrome-real-gpu',
			'the custom material builds take a while on a software GPU',
		);
		test.setTimeout(180_000);
		expect(greenShare(await held(page, gpu))).toBeGreaterThan(LEAST_COVER);
		// The same quad and the same path draw when the shader and the mesh have the coordinates.
		expect(greenShare(await held(page, `${gpu}&uvs=1`))).toBeGreaterThan(LEAST_COVER);
	});
