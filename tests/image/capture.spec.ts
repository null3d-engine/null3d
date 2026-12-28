import { expect, type Page, test } from '@playwright/test';
import { type CaptureResult, captureProblems } from '../lib/capture-checks.ts';
import { ENGINE_MODES, type EngineMode } from '../lib/engine-checks.ts';
import { prefixEngineScripts, restoreEngineScripts } from '../lib/engine-scripts.ts';
import { modeCells } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';
import { REFUSALS, refuseRanges } from '../lib/refused-ranges.ts';

type CapturePage = CaptureResult & { error?: string; lost?: string };

async function checkCapture(page: Page, query: string, mode: EngineMode): Promise<CapturePage> {
	await page.goto(`capture.html?${query}&${mode.query}`);
	const result = await pageResult<CapturePage>(page, 30_000);
	expect(result.error).toBeUndefined();
	expect(captureProblems(result, mode)).toEqual([]);
	return result;
}

// The thread that draws encodes the image that capture() gives, from the same readback as
// captureFrame(). The boxes sketch is still, so on a live engine the next frame holds the same
// pixels as the frame before it, in every thread mode. Hold mode gives the held frame to both.
// Once the engine has stopped, capture() fails with E1414.
for (const { gpu, mode } of modeCells({ everyPair: true, compat: false })) {
	test(`capture() gives a PNG file of the frame, ${mode.name} on ${gpu}`, async ({ page }) => {
		await checkCapture(page, `gpu=${gpu}`, mode);
	});
}
for (const gpu of ['webgpu', 'webgl2'] as const) {
	const [pipelined] = ENGINE_MODES;
	test(`capture() gives a PNG file of the held frame on ${gpu}`, async ({ page }) => {
		await checkCapture(page, `gpu=${gpu}&hold=0`, pipelined);
	});
	// The page keeps the held frame's pixels and encodes them, so the GPU draws nothing more: the
	// image comes even after hold mode lost its only device.
	test(`capture() gives the held frame after the GPU is lost, on ${gpu}`, async ({ page }) => {
		const result = await checkCapture(page, `gpu=${gpu}&hold=0&lose`, pipelined);
		expect(result.lost).toBe('E1302');
	});
}

// The engine draws on and gives a whole image where the browser refuses the memory of each mapped
// buffer once, the staging buffers' and the reads'.
for (const how of REFUSALS)
	test(`capture() gives a PNG file of the frame where the browser ${how} for mapped memory`, async ({
		page,
	}) => {
		await prefixEngineScripts(page, refuseRanges(how, ['MAP_READ', 'MAP_WRITE']));
		await checkCapture(page, 'gpu=webgpu', ENGINE_MODES[0] as EngineMode);
		restoreEngineScripts(page);
	});

// captureFrame() gives the newest frame. Captures back to back each wait for the frame loop to take
// a frame after the one before, so on a slow GPU, whose readback blocks the thread that draws, the
// loop still gets its turn. The sketch's background changes shade every frame.
for (const { gpu, mode } of modeCells({ everyPair: true, compat: false })) {
	test(`captureFrame() back to back gives newer frames, ${mode.name} on ${gpu}`, async ({
		page,
	}) => {
		await page.goto(`capture-frames.html?gpu=${gpu}&${mode.query}`);
		const result = await pageResult<{ error?: string; tier: string; shades: number[] }>(
			page,
			30_000,
		);
		expect(result.error).toBeUndefined();
		expect(result.tier).toBe(gpu);
		const repeats = result.shades.filter((shade, i) => i > 0 && shade === result.shades[i - 1]);
		expect(repeats, `shades ${result.shades.join(', ')}`).toEqual([]);
	});
}

/** How long one away page may take: two device losses and their captures are slow on software. */
const AWAY_PAGE_MS = 120_000;
for (const { gpu, mode } of modeCells({ everyPair: true, compat: false })) {
	test(`a frame asked for while the GPU is away shows the scene, ${mode.name} on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(AWAY_PAGE_MS);
		// ?tier=off keeps the quality that the loss would lower, and a named preset skips the
		// start-up calibration that a software GPU would spend seconds on.
		await page.goto(`capture.html?gpu=${gpu}&away&tier=off&preset=low&${mode.query}`);
		const { away, error } = await pageResult<{ away: number[]; error?: string }>(
			page,
			AWAY_PAGE_MS,
		);
		expect(error).toBeUndefined();
		expect(Math.max(...away), `differing shares ${away.join(', ')}`).toBeLessThan(0.002);
	});
}
