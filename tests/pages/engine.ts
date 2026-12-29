// Starts the engine with an empty sketch in the mode the URL's switches ask for, on the GPU that
// ?power prefers, and measures it for a few seconds. Then it reports the mode, the capabilities,
// the frame metrics, how many times the sketch updated, its largest step, the names of the
// messages it sent, how long the engine took to stop, and the page's steps. With ?pause, it pauses
// and resumes the sketch before it asks, and reports the frames drawn during the pause and after.
// ?resumed-frames= sets the fewest frames to count after the pause: the page measures again until
// they come.
// It also reports when it called createEngine, from navigation start, which places the engine's
// own start times on the page's timeline. With ?memory-option=<MiB>, it passes that maximum in the
// memory option of createEngine, and reports the maximum of each shared memory that the engine
// asked the browser for. With ?downloads, it reports when the page asked for each file and when the
// file arrived, from the browser's resource timing. ?sketch=busy runs a scene whose instance
// batch gives the job workers work in every frame, ?sketch=lit a small lit scene whose first
// frame builds the pipelines of a plain page, and ?sketch=textured a small lit scene whose setup
// awaits two texture loads. With ?later, that scene's setup also starts a load in a later residency
// group, and the page waits for every texture before it measures. With ?settled, the page waits until
// the scene has settled before it measures. ?nomeasure skips the measurement, so the page reads none
// of the frame figures.
import { createEngine, type Engine, type FrameMetrics } from '@null3d/engine';
import type { FrameCounts } from '../lib/engine-checks';
import { measureDrawing, measureUntil } from './lib/measure';
import { progress, run, toBase64 } from './lib/result';

const params = new URLSearchParams(location.search);
const seconds = Number(params.get('seconds') ?? '2');
/** How long `?pause` pauses the sketch. */
const PAUSE_MS = 600;
/**
 * Time for a frame that was under way when the pause began to reach the screen, before the page
 * counts the frames of the pause.
 */
const SETTLE_MS = 100;
/** How long the page counts frames after the sketch resumes, at first. */
const RESUMED_MS = 500;
/**
 * The most times the page doubles its count after the pause to reach the fewest frames: the counts
 * then take 7.5 seconds in all, within the test's wait.
 */
const MAX_RESUMED_DOUBLINGS = 3;
/** The fewest frames that ?resumed-frames= asks the page to count after the pause. */
const resumedFrames = Number(params.get('resumed-frames') ?? '0');
/** The maximum that ?memory-option= asks the page to pass in createEngine's memory option. */
const memoryOption = params.has('memory-option') ? Number(params.get('memory-option')) : undefined;

/** The sketch that `?sketch=` names: the busy, lit or textured one, or else the empty one. */
function sketchUrl(name: string | null): URL {
	if (name === 'busy') return new URL('./sketches/busy-sketch.ts', import.meta.url);
	if (name === 'lit') return new URL('./sketches/lit-sketch.ts', import.meta.url);
	if (name === 'textured') {
		const textured = new URL('./sketches/textured-sketch.ts', import.meta.url);
		if (params.has('later')) textured.searchParams.set('later', '');
		return textured;
	}
	return new URL('./sketches/empty-sketch.ts', import.meta.url);
}

/**
 * Records the maximum in MiB of each shared memory that the page creates from now on, as the
 * browser is asked for it.
 */
function recordSharedMemories(): number[] {
	const maxima: number[] = [];
	WebAssembly.Memory = new Proxy(WebAssembly.Memory, {
		construct(target, args: [WebAssembly.MemoryDescriptor]) {
			const [{ shared, maximum }] = args;
			if (shared && maximum !== undefined) maxima.push(maximum / 16);
			return Reflect.construct(target, args);
		},
	});
	return maxima;
}

const frameCounts = (stats: FrameMetrics): FrameCounts => ({
	frames: stats.frames,
	presented: stats.intervalMs.count,
});

/**
 * Pauses the sketch, resumes it, and counts the frames drawn during the pause and after it. The
 * sketch must not see the pause as one long step, and nothing may be drawn during it.
 */
async function pauseAndCount(engine: Engine) {
	engine.setPaused(true);
	await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
	const paused = await engine.measure((PAUSE_MS - SETTLE_MS) / 1000);
	engine.setPaused(false);
	const resumed: FrameCounts = { frames: 0, presented: 0 };
	await measureUntil(
		engine,
		RESUMED_MS / 1000,
		MAX_RESUMED_DOUBLINGS,
		(stats) => {
			resumed.frames += stats.frames;
			resumed.presented += stats.intervalMs.count;
		},
		() => resumed.frames >= resumedFrames,
	);
	return { paused: frameCounts(paused), resumed };
}

run('engine', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const stages: string[] = [];
	const sharedMemoryMiB = memoryOption === undefined ? undefined : recordSharedMemories();
	const createEngineAtMs = performance.now();
	const engine = await createEngine({
		canvas,
		sketch: sketchUrl(params.get('sketch')),
		onProgress: (stage) => {
			// A stage that reports figures comes again with each figure: the page keeps its order.
			if (stages[stages.length - 1] !== stage) stages.push(stage);
			progress(stage);
		},
		powerPreference: (params.get('power') ?? undefined) as
			| 'high-performance'
			| 'low-power'
			| undefined,
		memory: memoryOption === undefined ? undefined : { maximumMiB: memoryOption },
	});
	await engine.firstFrame;
	if (params.has('later')) await engine.texturesResident;
	await engine.presetChecked;
	if (params.has('settled')) await engine.settled;
	const stats = params.has('nomeasure') ? undefined : await measureDrawing(engine, seconds);
	const pause = params.has('pause') ? await pauseAndCount(engine) : undefined;
	const messages: string[] = [];
	const count = await new Promise<unknown>((resolve) => {
		engine.onSketchMessage((name, data) => {
			messages.push(name);
			if (name === 'count') resolve(data);
		});
		engine.postToSketch('count');
	});
	const capture = params.has('capture') ? await engine.captureFrame() : undefined;
	// The unused-lighting notice comes once the scene settles, so a page that gives a leave-out
	// list waits for the settled signal before it stops the engine.
	if (params.has('leave-out')) await engine.settled;
	const stopStarted = performance.now();
	await engine.destroy();
	const stopMs = performance.now() - stopStarted;
	return {
		mode: engine.mode,
		capabilities: engine.capabilities,
		report: engine.report,
		createEngineAtMs,
		stats,
		stages,
		messages,
		count,
		pause,
		stopMs,
		seconds,
		sharedMemoryMiB,
		downloads: params.has('downloads')
			? (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).map(
					({ name, startTime, responseEnd }) => ({ name, startTime, responseEnd }),
				)
			: undefined,
		trail: window.__null3dProgress,
		capture: capture && {
			width: capture.width,
			height: capture.height,
			pixels: toBase64(capture.pixels),
		},
	};
});
