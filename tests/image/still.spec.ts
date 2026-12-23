// The still-camera accumulation on every GPU tier, in a live engine: a scene that holds still
// blends its frames and then rests, so the thread that draws takes frames without drawing them,
// within the frames that the accumulation needs. A change draws on the next frames, and the view
// rests again. The image tests check the converged frame (tests/image/manifest.ts, `still`).
// On the WebGPU tiers the view also rests with GPU occlusion culling on, on the indirect draws
// where the culling runs: its check of what the culling saves keeps its mode and copies nothing
// while the view holds still, since a trial or a copy records other commands, and a view that
// changes never rests. Below the whole canvas's render scale the resting view still shows the
// scene: the still build draws the first of the two steps, which the second scales up, so the
// bars and the box light a share of the frame as they do at the whole scale. An object whose
// pipeline builds while the view accumulates ends at full strength in the resting view, as bright
// as after a later change, when its pipeline had long been built: a frame drawn while a pipeline
// builds may skip its draws, and the view starts its accumulation again instead of blending it.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface StillResult {
	error?: string;
	tier: string;
	rested: boolean;
	restFrames?: number;
	restMs?: number;
	lit?: number;
	drewAfterChange: boolean;
	restedAgain: boolean;
	restAgainFrames?: number;
	lateObject?: number;
	builtObject?: number;
	lateLight?: number;
	builtLight?: number;
}

/**
 * The most frames a view may take to rest: the accumulation's frames, the two frames that the
 * comparison waits for, and a margin for the frames that the first pipelines take to build.
 */
const REST_FRAMES = 64 + 2 + 30;
/** The least share of the resting frame that the bars and the box light. */
const LIT_SHARE = 0.01;
/**
 * The largest gap between the added object's or light's brightness in the two resting views, as a
 * share. The two views blend the same samples, so they match but for rounding. One frame of the 64
 * without the object would leave it about 1.6 per cent fainter.
 */
const LATE_OBJECT_GAP = 0.002;

const CASES = [
	{ gpu: 'webgpu', switches: '' },
	{ gpu: 'compat', switches: '' },
	{ gpu: 'webgl2', switches: '' },
	{ gpu: 'webgpu', switches: '&occlusion=on&direct=off' },
	{ gpu: 'compat', switches: '&occlusion=on&direct=off' },
	{ gpu: 'webgpu', switches: '&scale=0.95' },
	{ gpu: 'compat', switches: '&scale=0.95' },
	{ gpu: 'webgl2', switches: '&scale=0.95' },
	{ gpu: 'webgpu', switches: '&late-object' },
	{ gpu: 'compat', switches: '&late-object' },
	{ gpu: 'webgl2', switches: '&late-object' },
	{ gpu: 'webgl2', switches: '&late-object&compile=wait' },
	{ gpu: 'webgpu', switches: '&late-light' },
	{ gpu: 'compat', switches: '&late-light' },
] as const;

for (const { gpu, switches } of CASES) {
	const name = switches ? `${gpu} with ${switches.slice(1)}` : gpu;
	test(`a still view rests and a change draws at once, on ${name}`, async ({ page }) => {
		test.setTimeout(180_000);
		// ?target-fps=1 keeps the frame-budget governor and the preset check from lowering the render
		// scale while the test measures: a lower scale resets the accumulation and draws the view
		// again, which would count as frames to rest that the still view never took.
		await page.goto(`still.html?gpu=${gpu}&still-camera=on&target-fps=1${switches}`);
		const result = await pageResult<StillResult>(page, 150_000);
		console.log(`still on ${name}: ${JSON.stringify(result)}`);
		expect(result.error).toBeUndefined();
		expect(result.rested).toBe(true);
		expect(result.restFrames).toBeLessThanOrEqual(REST_FRAMES);
		expect(result.lit).toBeGreaterThan(LIT_SHARE);
		expect(result.drewAfterChange).toBe(true);
		expect(result.restedAgain).toBe(true);
		expect(result.restAgainFrames).toBeLessThanOrEqual(REST_FRAMES);
		if (switches.includes('late-object')) {
			expect(result.builtObject).toBeGreaterThan(0);
			const gap = Math.abs((result.lateObject ?? 0) / (result.builtObject ?? 1) - 1);
			expect(gap).toBeLessThanOrEqual(LATE_OBJECT_GAP);
		}
		if (switches.includes('late-light')) {
			expect(result.builtLight).toBeGreaterThan(0);
			const gap = Math.abs((result.lateLight ?? 0) / (result.builtLight ?? 1) - 1);
			expect(gap).toBeLessThanOrEqual(LATE_OBJECT_GAP);
		}
	});
}
