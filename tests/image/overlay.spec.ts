// Overlays in a live engine, read through the engine's own capture. The page draws a menu of known
// colors over a bright scene with every effect on, and checks that each color shows within one level,
// that a checkerboard of one-pixel squares comes through whole, and that the picture over a black
// scene is the same at every render scale. It then changes the menu, the canvas and the GPU device
// (tests/pages/overlay.ts). The thread modes and the GPU paths run with their own anti-aliasing. The
// cases below them draw the ends of a frame that differ: the final pass in one step or two after
// high dynamic range color or 8-bit color, and the 8-bit path's resolve, which has no final pass.
//
// Another page paints text with the browser and measures the overlay's against it, and a held frame
// draws the menu on an HDR screen.
//
// A menu that changes over a still scene shows at once, and the view rests again in a few frames: an
// accumulation that started again takes over sixty.
import { expect, type Page, test } from '@playwright/test';
import { ENGINE_MODES } from '../lib/engine-checks.ts';
import { modeCells } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';

interface OverlayResult {
	error?: string;
	tier: string;
	wrong: string[];
	/** With `?still`: the frames that the view drew before each of its rests. */
	toRest?: number;
	afterMove?: number;
	afterSlide?: number;
	afterScene?: number;
}

/** How long a page may take: its two dozen captures are slow on a software GPU. */
const PAGE_MS = 180_000;
/** The most frames that a view draws after a change of the overlay before it rests again. */
const OVERLAY_FRAMES = 12;
/** The least that it draws after a change of the scene, whose accumulation starts again. */
const SCENE_FRAMES = 40;

async function resultOf(page: Page, query: string): Promise<OverlayResult> {
	test.setTimeout(PAGE_MS);
	await page.goto(`overlay.html?preset=low&tier=off&${query}`);
	const result = await pageResult<OverlayResult>(page, PAGE_MS);
	expect(result.error).toBeUndefined();
	expect(result.wrong).toEqual([]);
	return result;
}

for (const { gpu, tier, mode } of modeCells())
	test(`an overlay shows its own colors and texels, ${mode.name} on ${gpu}`, async ({ page }) => {
		const result = await resultOf(page, `gpu=${gpu}&${mode.query}`);
		expect(result.tier).toBe(tier);
	});

const [pipelined] = ENGINE_MODES;
for (const [name, query] of [
	['HDR color with MSAA on webgpu', 'gpu=webgpu&aa=msaa'],
	['8-bit color with FXAA on webgpu', 'gpu=webgpu&hdr=off&aa=fxaa'],
	['8-bit color with MSAA on webgpu', 'gpu=webgpu&hdr=off&aa=msaa'],
	['8-bit color with MSAA on compat', 'gpu=compat&aa=msaa'],
	['8-bit color with FXAA on webgl2', 'gpu=webgl2&hdr=off&aa=fxaa'],
	['8-bit color with MSAA on webgl2', 'gpu=webgl2&hdr=off&aa=msaa'],
] as const)
	test(`an overlay shows its own colors and texels, ${name}`, async ({ page }) => {
		await resultOf(page, `${query}&${pipelined?.query}`);
	});

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`an overlay changes over a resting view on ${gpu}`, async ({ page }) => {
		const result = await resultOf(
			page,
			`gpu=${gpu}&still&still-camera=on&aa=none&target-fps=1&${pipelined?.query}`,
		);
		expect(result.afterMove, 'the move draws').toBeGreaterThan(0);
		expect(result.afterMove).toBeLessThanOrEqual(OVERLAY_FRAMES);
		expect(result.afterSlide, 'the move of the group draws').toBeGreaterThan(0);
		expect(result.afterSlide).toBeLessThanOrEqual(OVERLAY_FRAMES);
		expect(result.afterScene).toBeGreaterThan(SCENE_FRAMES);
	});

interface TextResult {
	error?: string;
	/** The sharpness of the letters' edges, as a share of the browser's own painting. */
	edges: number;
	/** The largest difference of a channel from that painting, of 255. */
	furthest: number;
	white: number[];
}

/** Draws one panel of white text, and measures it against the browser's painting of the same text. */
async function textOf(page: Page, query: string): Promise<TextResult> {
	await page.goto(`overlay-text.html?preset=low&tier=off&scale=0.5&${query}`);
	const result = await pageResult<TextResult>(page, PAGE_MS);
	expect(result.error).toBeUndefined();
	return result;
}

test.describe('on a screen of two pixels to a CSS pixel', () => {
	test.use({ deviceScaleFactor: 2 });
	for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
		test(`text on an overlay is the browser's own at half the render scale on ${gpu}`, async ({
			page,
		}) => {
			test.setTimeout(2 * PAGE_MS);
			const drawn = await textOf(page, `gpu=${gpu}&where=overlay&bloom`);
			expect(drawn.furthest).toBeLessThanOrEqual(1);
			expect(drawn.edges).toBeCloseTo(1, 2);
			expect(drawn.white).toEqual([255, 255, 255]);
			// The same text in the scene shows that the measure sees a soft letter.
			expect((await textOf(page, `gpu=${gpu}&where=scene`)).edges).toBeLessThan(0.5);
		});
});

interface HeldFrame {
	error?: string;
	hdrDisplay: boolean;
	brightest?: number;
	pixels: string;
}

// Hold mode draws one frame, which then holds the overlay. An HDR screen shows a light past white
// brighter, and the overlay's white is no such light.
test('white of an overlay is the normal white of an HDR screen, in a held frame', async ({
	page,
}) => {
	test.setTimeout(PAGE_MS);
	const draw = async (query: string) => {
		const sketch = encodeURIComponent('/tests/pages/sketches/overlay-sketch.ts?dark');
		await page.goto(`image.html?gpu=webgpu&size=320x180&hold=0&digest=on&sketch=${sketch}${query}`);
		const frame = await pageResult<HeldFrame>(page, PAGE_MS);
		expect(frame.error).toBeUndefined();
		return { ...frame, pixels: new Uint8Array(Buffer.from(frame.pixels, 'base64')) };
	};
	const [plain, bright] = [await draw(''), await draw('&hdr-display=on')];
	expect([plain.hdrDisplay, bright.hdrDisplay]).toEqual([false, true]);
	expect(bright.brightest).toBeCloseTo(1, 2);
	// The patch at the top left shows white, from its first pixel on.
	const [x, y] = [10, 10];
	for (const { pixels } of [plain, bright])
		expect([...pixels.subarray(4 * (320 * y + x), 4 * (320 * y + x) + 3)]).toEqual([255, 255, 255]);
	const furthest = bright.pixels.reduce(
		(most, v, at) => Math.max(most, Math.abs(v - (plain.pixels[at] ?? 0))),
		0,
	);
	expect(furthest).toBeLessThanOrEqual(2);
});
