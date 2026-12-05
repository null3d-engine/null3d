// Starts the later group scene in the mode that ?mode= names, as the sketch's header describes, and
// reports what the page sees. The page waits for the first frame and every texture of the start,
// then for the pipelines that the engine builds behind the first frame. A 'whole' start then
// captures its picture, the reference of the other modes. Any other start captures the scene before
// the later group, asks the sketch to stream the group, and once the sketch's wait has ended
// captures the scene while the group stands hidden. It then starts a measurement, asks the sketch to
// show the group, and captures the first frame after the reveal. It then reads frames back until two
// in a row hold the same pixels, and that settled picture compares with the whole start. The measurement keeps drawing until enough frames have
// come after the reveal and no window built a pipeline, so a build that arrives late is still
// counted. It reports the skipped draws and the pipelines that those windows counted, the engine
// memory before the stream and after it, and the pictures.
import { createEngine, type Engine, type FrameMetrics } from '@null3d/engine';
import { settledBy } from '../lib/settle';
import { run, toBase64 } from './lib/result';
import type { LaterMode } from './sketches/later-groups-sketch';

const params = new URLSearchParams(location.search);

/** Each measurement's seconds. */
const SECONDS = 0.5;
/** The most measurements that wait for the pipelines built behind the first frame. */
const SETTLE_WINDOWS = 20;
/** The frames that must draw after the reveal before the page stops measuring. */
const FRAMES_AFTER = 10;
/** The windows in a row that must build no pipeline before the page stops measuring. */
const QUIET_WINDOWS = 2;
/** The most windows that watch the frames after the reveal. */
const WATCH_WINDOWS = 16;
/** The most readbacks that wait for the scene to settle after the reveal. */
const SETTLE_CAPTURES = 40;
/** The longest wait for the scene to settle, in ms. A software GPU draws slowly, so it is long. */
const SETTLE_LIMIT_MS = 20_000;
/** The most captures that wait for a frame after a step. */
const CAPTURES = 20;

/** A step that the sketch reports: its frame and the textures that still wait to upload. */
interface Step {
	frame: number;
	waiting: number;
}

/** A capture's size, sketch frame and pixels in base64. */
function picture(capture: { width: number; height: number; pixels: Uint8Array; frame: number }) {
	return {
		width: capture.width,
		height: capture.height,
		frame: capture.frame,
		pixels: toBase64(capture.pixels),
	};
}

/** Captures frames until one comes after the sketch frame `frame`, and gives its picture. */
async function pictureAfter(engine: Engine, frame: number) {
	for (let k = 0; k < CAPTURES; k++) {
		const capture = await engine.captureFrame();
		if (capture.frame > frame) return picture(capture);
	}
	throw new Error(`no capture came after the sketch frame ${frame}`);
}

/** The live loading state's cumulative builds and whether one runs or waits to, or null. */
function pipelineState(): { builds: number; building: boolean } | null {
	const text = document.querySelector('canvas')?.getAttribute('data-null3d-loading');
	if (text === null || text === undefined) return null;
	try {
		const state = JSON.parse(text) as { builds: number; building: boolean };
		return { builds: state.builds, building: state.building };
	} catch {
		return null;
	}
}

/** The live loading state's cumulative pipeline builds, or null when the page writes none. */
function pipelineBuilds(): number | null {
	return pipelineState()?.builds ?? null;
}

/**
 * Waits while the group stands hidden until two windows in a row build no pipeline, nothing builds
 * or waits on a shader file, and the cumulative build count stands still: the tools' own quiet
 * criterion. A parked pipeline can otherwise start to build after the reveal and skip its draws.
 */
async function quietHidden(engine: Engine): Promise<void> {
	let builds = -1;
	let quiet = 0;
	for (let k = 0; k < SETTLE_WINDOWS && quiet < QUIET_WINDOWS; k++) {
		const stats = await engine.measure(SECONDS);
		const state = pipelineState();
		const now = state?.builds ?? builds;
		const settled =
			stats.pipelines === 0 && (state === null || (!state.building && now === builds));
		quiet = settled ? quiet + 1 : 0;
		builds = now;
	}
}

run('later-groups', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const mode = (params.get('mode') ?? 'streamed') as LaterMode;
	const steps = new Map<string, (step: Step) => void>();
	const stepOf = (name: string) =>
		new Promise<Step>((resolve, reject) => {
			steps.set(name, resolve);
			steps.set('failed', (reason) => reject(new Error(`the sketch failed: ${String(reason)}`)));
		});
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/later-groups-sketch.ts', import.meta.url),
		sketchData: { mode },
		maxPixelRatio: 1,
		preset: 'low',
		// The quality governor lowers a preset's settings when frames fall below its target, and a
		// step rebuilds pipelines. A target of one frame a second keeps it still, so the test
		// measures the reveal's own pipeline builds.
		targetFps: 1,
		onSketchMessage(name, data) {
			steps.get(name)?.(data as Step);
		},
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.texturesResident;
	// The engine builds its remaining pipelines behind the first frame: the stream starts once a
	// measurement builds none, so every pipeline that the page counts later is the group's.
	let quietStart = await engine.measure(SECONDS);
	for (let k = 0; k < SETTLE_WINDOWS && quietStart.pipelines > 0; k++)
		quietStart = await engine.measure(SECONDS);
	const tier = engine.capabilities.tier;
	if (mode === 'whole') {
		const reference = picture(await engine.captureFrame());
		await engine.destroy();
		return { tier, mode, settledPipelines: quietStart.pipelines, reference, failures };
	}
	const before = picture(await engine.captureFrame());
	const ready = stepOf('ready');
	engine.postToSketch('stream');
	const readyStep = await ready;
	// On a software GPU a batch's pipelines can be asked for a frame after the warm-up, and one
	// whose shader file is still arriving waits to build. While the group stands hidden, the
	// streamed page waits until two windows build nothing and nothing waits to build, so the reveal
	// itself builds none. A control reveals at once, so its break shows.
	if (mode === 'streamed') await quietHidden(engine);
	// The group stands hidden in the streamed pattern: the picture must be the one before the
	// stream. A control reveals at once, so its textures have no frames to upload first.
	const hidden = mode === 'streamed' ? await pictureAfter(engine, readyStep.frame) : before;
	// The capture draws frames, and a shader file may arrive during them. The same quiet check just
	// before the reveal makes sure that nothing waits to build when the group shows.
	if (mode === 'streamed') await quietHidden(engine);
	// The measurement starts before the reveal, so it holds the reveal's frame and those after it.
	const revealed = stepOf('revealed');
	const watching = engine.measure(SECONDS * 2);
	const buildsBefore = pipelineBuilds();
	engine.postToSketch('reveal');
	const revealStep = await revealed;
	const after = await pictureAfter(engine, revealStep.frame);
	// The engine's shadow distance holds the fit from before the reveal for a step, and a far
	// cascade redraws in turn. This measurement draws through the step, and the watch keeps drawing
	// until at least ten frames have come after the reveal, so the fit and every cascade have taken
	// the group in before the readbacks compare. The windows count every pipeline that a late build
	// puts after the reveal.
	const hold = await engine.measure(SECONDS);
	const windows: FrameMetrics[] = [await watching, hold];
	const frames = () => windows.reduce((sum, stats) => sum + stats.frames, 0);
	let quiet = windows.every((stats) => stats.pipelines === 0) ? windows.length : 0;
	for (let k = 0; k < WATCH_WINDOWS; k++) {
		if (frames() >= FRAMES_AFTER && quiet >= QUIET_WINDOWS) break;
		const stats = await engine.measure(SECONDS);
		windows.push(stats);
		quiet = stats.pipelines === 0 ? quiet + 1 : 0;
	}
	// The picture is settled when two readbacks in a row come from different frames and hold the
	// same pixels; a scene that never settles fails the page's time limit instead of being compared.
	const settleStarted = performance.now();
	let previous = await engine.captureFrame();
	let current = previous;
	let settleCaptures = 1;
	let settledOk = false;
	while (settleCaptures < SETTLE_CAPTURES && performance.now() - settleStarted < SETTLE_LIMIT_MS) {
		current = await engine.captureFrame();
		settleCaptures++;
		if (settledBy(previous, current)) {
			settledOk = true;
			break;
		}
		previous = current;
	}
	const settled = picture(current);
	const settleMs = performance.now() - settleStarted;
	const buildsAfter = pipelineBuilds();
	const sum = (figure: (stats: FrameMetrics) => number) =>
		windows.reduce((total, stats) => total + figure(stats), 0);
	const last = windows[windows.length - 1] as FrameMetrics;
	const memory = windows.map((stats) => stats.memory.wasmBytes ?? 0);
	await engine.destroy();
	return {
		tier,
		mode,
		settledPipelines: quietStart.pipelines,
		ready: readyStep,
		revealed: revealStep,
		framesAfter: frames(),
		settledOk,
		settleCaptures,
		settleMs,
		builds: { before: buildsBefore, after: buildsAfter },
		skippedDraws: sum((stats) => stats.skippedDraws),
		pipelines: sum((stats) => stats.pipelines),
		memory: {
			before: quietStart.memory.wasmBytes,
			after: last.memory.wasmBytes,
			peak: Math.max(...memory),
		},
		before,
		hidden,
		after,
		settled,
		failures,
	};
});
