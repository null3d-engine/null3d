// Overlays in a live engine, read through the engine's own capture. The page draws a menu of known
// colors over a bright scene with every effect on, and checks that each color shows within one level,
// that a checkerboard of one-pixel squares comes through whole, and that the picture over a black
// scene is the same at every render scale. It then changes the menu, the canvas and the GPU device
// (tests/pages/overlay.ts). The thread modes and the GPU paths run with their own anti-aliasing. The
// cases below them draw the ends of a frame that differ: the final pass in one step or two after
// high dynamic range color or 8-bit color, and the 8-bit path's resolve, which has no final pass.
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
		expect(result.afterScene).toBeGreaterThan(SCENE_FRAMES);
	});
