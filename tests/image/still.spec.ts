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
// On a fast GPU the object's builds end before the view blends, so the late cases hold them back:
// the render worker's pipeline builds resolve late, and the coat's shader file arrives late.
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
}

/**
 * The most frames a view may take to rest: the accumulation's frames, the two frames that the
 * comparison waits for, and a margin for the frames that the first pipelines take to build.
 */
const REST_FRAMES = 64 + 2 + 30;
/** The least share of the resting frame that the bars and the box light. */
const LIT_SHARE = 0.01;
/**
 * The largest gap between the added object's brightness in the two resting views, as a share.
 * The two views blend the same samples, so they match but for rounding. One frame of the 64
 * without the object would leave it about 1.6 per cent fainter.
 */
const LATE_OBJECT_GAP = 0.002;
/** How long the late cases hold back each pipeline build of the render worker, in ms. */
const PIPELINE_DELAY_MS = 400;
/** The line that the render worker logs once its pipeline builds are held back. */
const DELAY_NOTE = 'still test: pipeline builds held back';
/** How long the late cases hold back the coat's shader file, in ms. */
const SHADER_FILE_DELAY_MS = 1500;

/**
 * Code put ahead of the render worker's script, which makes each pipeline build of WebGPU resolve
 * a while after the GPU built it. A page's init script runs in no worker, so the test changes the
 * worker's script as it downloads.
 */
const DELAY_PIPELINES = `if (typeof GPUDevice !== 'undefined') {
	console.log('${DELAY_NOTE}');
	for (const name of ['createRenderPipelineAsync', 'createComputePipelineAsync']) {
		const build = GPUDevice.prototype[name];
		GPUDevice.prototype[name] = function (descriptor) {
			return build.call(this, descriptor).then(
				(pipeline) => new Promise((resolve) => setTimeout(() => resolve(pipeline), ${PIPELINE_DELAY_MS})),
			);
		};
	}
}
`;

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
] as const;

for (const { gpu, switches } of CASES) {
	const name = switches ? `${gpu} with ${switches.slice(1)}` : gpu;
	test(`a still view rests and a change draws at once, on ${name}`, async ({ page }) => {
		test.setTimeout(180_000);
		// ?target-fps=1 keeps the frame-budget governor and the preset check from lowering the render
		// scale while the test measures: a lower scale resets the accumulation and draws the view
		// again, which would count as frames to rest that the still view never took.
		let delayed = false;
		page.on('console', (message) => {
			if (message.text() === DELAY_NOTE) delayed = true;
		});
		if (switches.includes('late-')) {
			await page.route(/render-worker[^/]*\.(ts|js)/, async (route) => {
				const response = await route.fetch();
				await route.fulfill({ response, body: DELAY_PIPELINES + (await response.text()) });
			});
			await page.route(/coat-sheen[^/]*\.js/, async (route) => {
				await new Promise((resolve) => setTimeout(resolve, SHADER_FILE_DELAY_MS));
				await route.continue();
			});
		}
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
		// The hold on pipeline builds ran, so the late cases measured builds that end late.
		if (switches.includes('late-') && gpu !== 'webgl2') expect(delayed).toBe(true);
		if (switches.includes('late-object')) {
			expect(result.builtObject).toBeGreaterThan(0);
			const gap = Math.abs((result.lateObject ?? 0) / (result.builtObject ?? 1) - 1);
			expect(gap).toBeLessThanOrEqual(LATE_OBJECT_GAP);
		}
	});
}
