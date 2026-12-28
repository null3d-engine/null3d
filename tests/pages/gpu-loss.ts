// Takes the GPU away from a running engine and reports what the page hears. By default it draws with
// WebGL2 on the page's thread (with ?threads=off or ?render=main) and takes the context away for
// good, so the engine gives up and reports E1302. With ?simulate, it calls engine.simulateGpuLoss
// in any mode, so the GPU comes back and the engine must carry on drawing without a failure.
// With ?mid-frame, which needs WebGL2 on the page's thread, the context goes away in the middle of
// a frame that makes new render targets, and comes back after a moment. The engine must carry on
// drawing without a failure then too. With ?lose-first, which needs WebGPU on the page's thread, the
// device that replaces the lost one is lost in turn, together with its first frame. The GPU has then
// drawn nothing, so nobody may hear `ready` for it, and the next device starts at the lowest quality
// level. With ?no-device, which needs the same, no new device starts. Each result lists what the page
// and the sketch heard, in order: the changes of the GPU, the failure's code and the stop. Their first
// handlers throw.
// With ?sky, the sketch draws a scene in the light of the sky and of a reflection probe.
// With ?steps, which needs the page's thread, the page records the size of each step of the pictures
// that each device draws. ?scale then names a render scale that the sketch sets.
// With ?cache, the GPU goes away as for the browser's back/forward cache, not as a loss. The engine
// gives it back there only when it keeps its texture copies, so the page asks for them.
import { createEngine, type Engine, type EngineError } from '@null3d/engine';
import { measureUntil } from './lib/measure';
import { recordPictures } from './lib/picture-steps';
import { run } from './lib/result';

/** How long the engine draws before the loss, and how long the page waits for a report. */
const DRAW_MS = 300;
const REPORT_MS = 10_000;
/**
 * The first measurement after a loss, in seconds, and the most times the page doubles it while no
 * frame comes. The measurements then take 15.5 seconds in all, within the test's wait. The wait for
 * the first picture of a new device doubles once more: the new device builds every pipeline first,
 * which a software GPU can take past the shorter wait.
 */
const RECOVERY_SECONDS = 0.5;
const MAX_RECOVERY_DOUBLINGS = 4;
/** The doublings that the wait for a new device's first picture allows. */
const FIRST_PICTURE_DOUBLINGS = MAX_RECOVERY_DOUBLINGS + 1;
/** How long the page stays in the back/forward cache, in seconds. */
const CACHED_SECONDS = 0.5;
/** How long a context lost in the middle of a frame stays away, as a driver reset takes. */
const RESTORE_MS = 50;

const params = new URLSearchParams(location.search);

/**
 * Makes the next framebuffer check after `arm` lose the context first, as a GPU reset during the
 * frame would, and gives the context back a moment later. `fired` says whether a check came.
 */
function loseInNextFramebufferCheck(): { arm(): void; fired(): boolean } {
	const prototype = WebGL2RenderingContext.prototype;
	const check = prototype.checkFramebufferStatus;
	let armed = false;
	let fired = false;
	prototype.checkFramebufferStatus = function (this: WebGL2RenderingContext, target: number) {
		if (armed) {
			armed = false;
			fired = true;
			const lose = this.getExtension('WEBGL_lose_context');
			lose?.loseContext();
			setTimeout(() => lose?.restoreContext(), RESTORE_MS);
		}
		return check.call(this, target);
	};
	return {
		arm: () => {
			armed = true;
		},
		fired: () => fired,
	};
}

/**
 * Calls `lose` once, in the task that gives the GPU its next frame for the canvas after `arm`. The
 * GPU can then not have finished that frame, or told of it.
 */
function afterNextCanvasFrame(lose: () => void): { arm(): void; fired(): boolean } {
	const context = GPUCanvasContext.prototype;
	const queue = GPUQueue.prototype;
	const { getCurrentTexture } = context;
	const { submit } = queue;
	let state: 'idle' | 'armed' | 'drawing' | 'fired' = 'idle';
	context.getCurrentTexture = function (this: GPUCanvasContext) {
		if (state === 'armed') state = 'drawing';
		return getCurrentTexture.call(this);
	};
	queue.submit = function (this: GPUQueue, commands: Iterable<GPUCommandBuffer>) {
		submit.call(this, commands);
		if (state !== 'drawing') return undefined;
		state = 'fired';
		queueMicrotask(lose);
		return undefined;
	};
	return {
		arm: () => {
			state = 'armed';
		},
		fired: () => state === 'fired',
	};
}

/**
 * Counts the frames that the engine draws from here on, until `enough` holds, or until a frame
 * comes when the caller gives no `enough`. After a loss the engine starts a new device first, and a
 * busy machine can take seconds over that and over each frame on a software GPU. So the page
 * measures until a frame comes, not for a fixed time.
 */
async function framesOf(
	engine: Engine,
	enough?: () => boolean,
	doublings = MAX_RECOVERY_DOUBLINGS,
): Promise<number> {
	let frames = 0;
	await measureUntil(
		engine,
		RECOVERY_SECONDS,
		doublings,
		(stats) => {
			frames += stats.frames;
		},
		enough ?? (() => frames > 0),
	);
	return frames;
}

run('gpu-loss', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const midFrame = params.has('mid-frame') ? loseInNextFramebufferCheck() : undefined;
	const pictures = params.has('steps') ? recordPictures(canvas) : undefined;
	const steps = new URL('./sketches/loss-steps-sketch.ts', import.meta.url);
	const scale = params.get('scale');
	if (scale !== null) steps.searchParams.set('scale', scale);
	const gpuChange = new URL('./sketches/gpu-change-sketch.ts', import.meta.url);
	if (params.has('sky')) gpuChange.searchParams.set('sky', '');
	const engine = await createEngine({
		canvas,
		maxPixelRatio: pictures ? 1 : undefined,
		keepTextureCopies: params.has('cache') || undefined,
		sketch: pictures ? steps : gpuChange,
	});
	let failure: EngineError | null = null;
	/** What the page heard, in order. */
	const heard: string[] = [];
	const sketchHeard: { state: string; updates: number; scale: number }[] = [];
	const sketchErrors: string[] = [];
	engine.onFailure((error) => {
		failure = error;
		heard.push(error.code);
	});
	engine.onStop(() => heard.push('stop'));
	engine.onGpuChange((state) => {
		throw new Error(`the page's first handler threw at ${state}`);
	});
	engine.onGpuChange((state) => heard.push(state));
	engine.onSketchMessage((name, data) => {
		if (name === 'gpu') sketchHeard.push(data as (typeof sketchHeard)[number]);
	});
	engine.onSketchError((error) => sketchErrors.push(error.message));
	/** What the page and the sketch heard before the page stops the engine. */
	const changes = () => ({ heard: [...heard], sketchHeard: [...sketchHeard], sketchErrors });
	/** Waits for both to hear that the GPU draws again, or for the report's time to run out. */
	const ready = async () => {
		const deadline = performance.now() + REPORT_MS;
		const done = () =>
			heard.includes('ready') && sketchHeard.some(({ state }) => state === 'ready');
		while (!done() && performance.now() < deadline)
			await new Promise((resolve) => setTimeout(resolve, 20));
		return changes();
	};
	// The calibration may switch the preset, and a picture's steps follow the preset. Wait for it to
	// end, so the pictures on both sides of the loss share one preset.
	if (pictures) await engine.presetChecked;
	// The steps of a normal picture are known once the pipelines of every step are built.
	if (pictures) await framesOf(engine);
	await new Promise((resolve) => setTimeout(resolve, DRAW_MS));
	if (midFrame) {
		midFrame.arm();
		// A new size makes the frame's render targets again, with new framebuffers.
		canvas.style.width = '400px';
		const framesAfter = await framesOf(engine);
		const events = await ready();
		await engine.destroy();
		return {
			...events,
			mode: engine.mode,
			tier: engine.capabilities.tier,
			code: (failure as EngineError | null)?.code ?? null,
			lostMidFrame: midFrame.fired(),
			framesAfter,
		};
	}
	const again = params.has('lose-first')
		? afterNextCanvasFrame(() => engine.simulateGpuLoss())
		: undefined;
	// The trap is armed once the page hears the loss. The old device's loop has stopped by then, so
	// only the new device's first frame can spring it. Armed at the call, it could catch a last
	// frame of the old device, drawn before the browser reported the loss.
	engine.onGpuChange((state) => {
		if (state === 'lost') again?.arm();
	});
	if (params.has('no-device')) navigator.gpu.requestAdapter = async () => null;
	if (params.has('simulate')) {
		let cachedFrames: number | null = null;
		if (params.has('cache')) {
			window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
			cachedFrames = (await engine.measure(CACHED_SECONDS)).frames;
			window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
		} else engine.simulateGpuLoss();
		// Stopping clears the canvas with a one-pixel picture, so with ?steps the wait ends once the
		// new device drew a picture of its own, which is its first.
		const framesAfter = pictures
			? await framesOf(engine, () => pictures.length > 1, FIRST_PICTURE_DOUBLINGS)
			: await framesOf(engine);
		// The sketch that records its steps tells the page nothing.
		const events = pictures ? changes() : await ready();
		await engine.destroy();
		return {
			...events,
			mode: engine.mode,
			tier: engine.capabilities.tier,
			code: (failure as EngineError | null)?.code ?? null,
			gpu: (failure as EngineError | null)?.gpu,
			lostFirst: again?.fired(),
			framesAfter,
			cachedFrames,
			pictures,
		};
	}
	if (params.has('no-device')) engine.simulateGpuLoss();
	else canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
	const deadline = performance.now() + REPORT_MS;
	while (!failure && performance.now() < deadline)
		await new Promise((resolve) => setTimeout(resolve, 100));
	const events = changes();
	await engine.destroy();
	const { code = null, gpu } = (failure ?? {}) as Partial<EngineError>;
	return { ...events, mode: engine.mode, tier: engine.capabilities.tier, code, gpu };
});
