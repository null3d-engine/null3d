// Times a demo of examples/ at the GPU path and the preset that the page's switches ask for: it
// starts the demo live, waits for its first frame, measures the frames, then reads the engine's
// overlay for the triangles and the GPU memory of the same scene. It reports the preset and the
// mode the engine ran, the frame interval, CPU time per frame, GPU time per pass, triangles,
// memory, and the bytes that the page downloaded. It fails when the measure drew no frame.
// ?demo= names the demo, ?seconds= the measured time, and the engine's own ?gpu= and ?preset=
// switches choose the path and the preset. ?measure=off skips the measure and reads the overlay
// alone, which bisects a stall inside the measure from one in the scene's own draws. ?off= turns
// off the demo's shared effect switches after the first frame, such as ?off=shadows,bloom.
import { createEngine } from '@null3d/engine';
import { DEMOS } from '../../examples/demos';
import { startDemo } from '../../examples/lib/run';
import {
	PROGRAM_TIMING_CHANNEL,
	PROGRAM_TIMING_REQUEST,
	type ProgramTime,
	type ProgramTimingReport,
} from '../../packages/engine/src/gpu/webgl2/call-timing';
import { measureLoading } from './lib/loading-stretch';
import { closeWithOverlayRate } from './lib/overlay-rate';
import { progress, run } from './lib/result';

const params = new URLSearchParams(location.search);

/** The seconds that the page measures after the first frame. */
const SECONDS = Number(params.get('seconds') ?? 5);
/**
 * The seconds that the page draws after the first frame before it measures, so a scene settles
 * into its play: a route's full circuit takes about that long.
 */
const SETTLE = Number(params.get('settle') ?? 0);
/** How long the page waits for the scene to finish loading before it measures anyway. */
const SETTLED_WAIT_MS = 30_000;
/** The length of each window of the loading stretch, in seconds. */
const LOADING_WINDOW_S = 1;
/**
 * The interval, in ms, past which a frame of the loading stretch is listed with its time: above the
 * slowest steady frames of the slowest phone measured.
 */
const LOADING_SLOW_MS = 300;
/** The windows of `SECONDS` that the page measures, one after another. The default is 1. */
const WINDOWS = Math.max(1, Math.floor(Number(params.get('windows') ?? 1)));
/**
 * The interval in milliseconds above which the page reports the offending frame, with the frame's
 * own passes, or 0 for none. With `?gpu-samples=every` the engine times every frame, so the passes
 * belong to the long frame itself rather than to a sampled frame near it.
 */
const SLOW_MS = Number(params.get('slow') ?? 0);
/** With ?pictures, the page captures the settled scene, the scene after the measure, and one later. */
const PICTURES = params.has('pictures');
/** The play between the second picture and the third. */
const PICTURE_PAUSE_MS = 20_000;

/** The captured frame as a JPEG file in base64. */
async function jpegOf(frame: {
	width: number;
	height: number;
	pixels: Uint8Array;
}): Promise<string> {
	const canvas = document.createElement('canvas');
	canvas.width = frame.width;
	canvas.height = frame.height;
	const context = canvas.getContext('2d');
	if (!context) throw new Error('the page has no 2D canvas for its pictures');
	context.putImageData(
		new ImageData(new Uint8ClampedArray(frame.pixels), frame.width, frame.height),
		0,
		0,
	);
	return canvas.toDataURL('image/jpeg', 0.9).split(',')[1] ?? '';
}
/** The window's changes while the page measures, so a slow frame says whether one caused it. */
const events: { at: number; what: 'resized' | 'shown' | 'hidden' }[] = [];
window.addEventListener('resize', () => events.push({ at: performance.now(), what: 'resized' }));
document.addEventListener('visibilitychange', () =>
	events.push({ at: performance.now(), what: document.hidden ? 'hidden' : 'shown' }),
);
/**
 * How long the page waits for the overlay's figures after it shows the overlay. The figures need
 * about half a second of frames, and on WebGPU the count of the triangles comes back from the GPU
 * on one frame in eleven.
 */
const OVERLAY_WAIT_MS = 30_000;
/**
 * How long the page waits for the first frame before it reports what it has. A page that waits
 * without a limit holds a cloud session, and a device that cannot draw the scene would never
 * report why.
 */
const FIRST_FRAME_LIMIT_MS = 600_000;

/** False skips `engine.measure`, so the page reads the overlay's window alone. */
const MEASURE = params.get('measure') !== 'off';
/**
 * False starts the engine without CPU copies of its textures, which a phone or tablet keeps by
 * default. ?keep-copies=off separates that mobile path from the rest of the frame.
 */
const KEEP_COPIES = params.get('keep-copies') !== 'off';
/** False shows no overlay, so a run counts the page's own frames instead of the engine's window. */
const OVERLAY = params.get('overlay') !== 'off';
/** The seconds that a run without an overlay draws for, counted by the page's own frame callbacks. */
const DRAW_SECONDS = Number(params.get('draw') ?? 12);
/** Frames that the page's own frame callbacks counted, for a run with no overlay. */
const pageFrames = { count: 0 };
requestAnimationFrame(function countFrame() {
	pageFrames.count++;
	requestAnimationFrame(countFrame);
});
/**
 * The anti-aliasing mode that the page fixes from the engine's start, which a preset keeps for the
 * engine's life. A run compares it with the mode that the preset gives.
 */
const antialias = params.get('antialias');
if (antialias !== null && antialias !== 'msaa' && antialias !== 'fxaa' && antialias !== 'none')
	throw new Error(`the page takes no anti-aliasing mode ${antialias}`);
/** The shared effect switches that the page turns off after the first frame. */
const OFF = (params.get('off') ?? '').split(',').filter(Boolean);
/** The HUD group that carries each shared effect switch, which the page posts to turn it off. */
const SWITCH_GROUP: Readonly<Record<string, string>> = {
	sky: 'atmosphere',
	fog: 'atmosphere',
	shafts: 'atmosphere',
	fireflies: 'atmosphere',
	shadows: 'lighting',
	ao: 'lighting',
	environment: 'lighting',
	bloom: 'post',
	dof: 'post',
	exposure: 'post',
	vignette: 'post',
};

/**
 * A figure that the overlay shows, read through its shadow root, or null when the overlay hides the
 * figure because it has no value.
 */
function overlayFigure(name: string): string | null {
	const root = document.querySelector<HTMLElement>('[data-null3d-stats]')?.shadowRoot;
	const node = root?.querySelector<HTMLElement>(`[data-figure="${name}"]`);
	// A tab that does not show still holds its figures; only a hidden figure is absent.
	if (!node || node.closest('[hidden]:not(.pane)')) return null;
	const text = node.textContent?.trim() ?? '';
	return text.length > 0 ? text : null;
}

/** Bytes from a figure that the overlay wrote in mebibytes, or null. The overlay rounds to 0.1. */
function overlayMiB(text: string | null): number | null {
	const value = text?.match(/([\d.]+)\s*MiB/);
	return value?.[1] ? Math.round(Number(value[1]) * 1024 * 1024) : null;
}

/** A count from a figure that the overlay wrote, such as `12.4 k` or `2.31 M`, or null. */
function overlayCount(text: string | null): number | null {
	const value = text?.match(/([\d.]+)\s*([kM])?/);
	if (!value?.[1]) return null;
	const factor = value[2] === 'k' ? 1000 : value[2] === 'M' ? 1_000_000 : 1;
	return Math.round(Number(value[1]) * factor);
}

/**
 * Notes a step of the page's work in its trail, and posts it to the dev server under a name of its
 * own. A browser that reloads a tab whose page stopped answering loses the trail, so the server's
 * copy says where the page stopped.
 */
function note(step: string): void {
	progress(step);
	const name = [
		'steps',
		params.get('demo') ?? 'demo',
		params.get('preset') ?? 'preset',
		params.get('gpu') ?? 'auto',
	]
		.join('-')
		.toLowerCase();
	void fetch(`/__null3d/report?name=${encodeURIComponent(name)}`, {
		method: 'POST',
		body: JSON.stringify({ at: new Date().toISOString(), step }),
	}).catch(() => undefined);
}

/**
 * Waits for the overlay to show a count above zero, up to a time limit. The figures read zero until
 * the engine has a window of sampled frames, so a page that reads at once gets no count at all.
 */
async function waitForOverlay(name: string): Promise<boolean> {
	const deadline = performance.now() + OVERLAY_WAIT_MS;
	while (performance.now() < deadline) {
		if ((overlayCount(overlayFigure(name)) ?? 0) > 0) return true;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	return false;
}

/**
 * The bytes that the page's own threads downloaded, from its resource timings. A worker's loads are
 * not in the page's timeline, so the engine's own figure of its WebAssembly file comes beside this.
 */
function downloadedBytes(): number {
	let bytes = 0;
	for (const entry of performance.getEntriesByType('resource') as PerformanceResourceTiming[])
		bytes += entry.encodedBodySize;
	return bytes;
}

// A browser that measures the page's memory waits for every worker and walks the whole heap. On a
// phone with a heavy scene, Safari stalls the page's thread for minutes in that walk, and the page
// never reports. The engine's own memory figure and the overlay's figures stay, so the heap
// measurement goes.
for (const name of ['measureUserAgentSpecificMemory'])
	Object.defineProperty(performance, name, { value: undefined, configurable: true });

run('demo-device', async () => {
	const name = params.get('demo');
	const demo = DEMOS.find((candidate) => candidate.name === name);
	if (!demo) throw new Error(`Add ?demo= with the name of a demo, not ${name}.`);
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	// A demo spells its own cost switches on its sketch's address, as the split page does, so a
	// page that compares one change at a time passes them here.
	const sketch = new URL(demo.sketch);
	for (const id of [
		'morph',
		'still',
		'follow',
		// A showcase scene's own switches: its mood, its storm, the lens marks, the governor, the
		// render scale and the parts of the scene that a measurement leaves out.
		'mood',
		'storm',
		'lens',
		'governor',
		'render-scale',
		'without',
		// Freezes the camera route at its opening shot, for a governed row that must compare one
		// view with itself before and after the governor's steps.
		'still-route',
		// Holds the first frame until the scene's models stand, so a scene that fills in after its
		// first frame is measured finished.
		'grown',
	])
		if (params.has(id)) sketch.searchParams.set(id, params.get(id) ?? '');
	const runDemo = { ...demo, sketch };
	const failures: string[] = [];
	// No stats overlay: its sampling would take frames that this page measures.
	note(
		`starting the ${demo.name} demo at ${params.get('preset') ?? 'its preset'} on ${params.get('gpu') ?? 'its path'}`,
	);
	// A showcase scene loads its models and builds its shaders in its setup, so the start itself can
	// hold a slow phone for minutes. The wait ends, so a page that cannot start reports why.
	const started = KEEP_COPIES
		? startDemo({
				canvas,
				demo: runDemo,
				stats: false,
				antialias: antialias ?? undefined,
			})
		: createEngine({
				canvas,
				sketch: runDemo.sketch,
				largeWorld: runDemo.largeWorld,
				leaveOut: runDemo.leaveOut,
				hdr: runDemo.hdr,
				stats: false,
				keepTextureCopies: false,
				antialias: antialias ?? undefined,
			});
	const engine = await Promise.race([
		started,
		new Promise<never>((_, reject) =>
			setTimeout(
				() => reject(new Error(`the demo did not start within ${FIRST_FRAME_LIMIT_MS / 1000} s`)),
				FIRST_FRAME_LIMIT_MS,
			),
		),
	]);
	engine.onFailure((error) => failures.push(`${error.code}: ${error.message}`));
	note(
		`the engine started at ${engine.mode.preset} on ${engine.capabilities.tier} in the ${engine.mode.build} build`,
	);
	const drew = await Promise.race([
		engine.firstFrame.then(() => true),
		new Promise<false>((resolve) => setTimeout(() => resolve(false), FIRST_FRAME_LIMIT_MS)),
	]);
	if (!drew)
		throw new Error(
			`the first frame did not draw within ${FIRST_FRAME_LIMIT_MS / 1000} s${failures.length > 0 ? `; the engine failed with ${failures.join('; ')}` : ''}`,
		);
	const bytesBeforeFirstFrame = downloadedBytes();
	note('the first frame drew');
	// The loading overlay covers the scene, and a showcase's route stands still, until the scene has
	// settled. Wait for that, so the measure covers the scene that a viewer sees. Meanwhile the page
	// measures the loading stretch in short windows, so a pause while the scene still loads, such as
	// a compile, shows in the figures too.
	const stretch = await measureLoading(
		engine.settled,
		(seconds, options) => engine.measure(seconds, options),
		{
			waitMs: SETTLED_WAIT_MS,
			windowSeconds: LOADING_WINDOW_S,
			slowMs: LOADING_SLOW_MS,
			measure: MEASURE,
		},
	);
	const sceneSettled = stretch.settled;
	const pictures: { second: number; jpeg: string }[] = [];
	const settledAt = performance.now();
	const takePicture = async () => {
		if (!PICTURES) return;
		const second = Math.round((performance.now() - settledAt) / 1000);
		pictures.push({ second, jpeg: await jpegOf(await engine.captureFrame()) });
		note(`took picture ${pictures.length} at ${second} s`);
	};
	await takePicture();
	// A bisect turns shared switches off before the measure, so a pass that hangs is absent from the
	// frames that follow.
	for (const id of OFF) {
		const group = SWITCH_GROUP[id];
		if (!group) throw new Error(`?off= names no shared switch: ${id}`);
		engine.postToSketch(group, id);
		note(`turned off ${id}`);
	}
	const windows: {
		frames: number;
		seconds: number;
		fps: number;
		intervalMs: unknown;
		gpuPassMs: unknown;
		slow: unknown;
		memory: unknown;
		gpuTextures: number | null;
		gpuBuffers: number | null;
	}[] = [];
	// A run of several windows reads the overlay's figures after each one, so a long run shows
	// whether the GPU's memory holds while the scene plays.
	const perWindow = WINDOWS > 1 && OVERLAY;
	if (perWindow) {
		engine.stats({ collapsed: false });
		await waitForOverlay('triangles');
	}
	if (MEASURE && SETTLE > 0) {
		note(`settling for ${SETTLE} s`);
		await new Promise((resolve) => setTimeout(resolve, SETTLE * 1000));
	}
	let metrics: Awaited<ReturnType<typeof engine.measure>> | undefined;
	if (MEASURE) {
		for (let window = 0; window < WINDOWS; window++) {
			const startedAt = performance.now();
			const measured = await engine.measure(SECONDS, SLOW_MS > 0 ? { slowMs: SLOW_MS } : undefined);
			// The window's own rate: the frames it counted over the seconds it ran.
			windows.push({
				frames: measured.frames,
				seconds: measured.seconds,
				fps: measured.frames / measured.seconds,
				intervalMs: measured.intervalMs,
				gpuPassMs: measured.gpuPassMs,
				// A slow frame's own interval, moved onto the page's clock, tells whether the window
				// changed while the frame ran: a resize or a return from hidden stalls a frame too.
				slow: measured.slow?.map((frame) => {
					const ended = startedAt + frame.atMs;
					const began = ended - frame.intervalMs;
					return {
						...frame,
						events: events
							.filter((event) => event.at >= began - 1 && event.at <= ended + 1)
							.map((event) => event.what),
					};
				}),
				memory: measured.memory,
				gpuTextures: perWindow ? overlayMiB(overlayFigure('gpu-textures')) : null,
				gpuBuffers: perWindow ? overlayMiB(overlayFigure('gpu-buffers')) : null,
			});
			metrics ??= measured;
		}
		note(
			`the measure drew ${windows.map((entry) => Math.round(entry.fps)).join(', ')} frames a second`,
		);
	}
	if (!MEASURE) note(`the measure is off; waiting for the overlay`);
	const bytesTotal = downloadedBytes();
	// The overlay samples the figures that only it shows: triangles and the GPU's memory. It comes
	// after the measure, so its sampling costs none of the frames that the figures above time.
	let overlayReady = false;
	if (OVERLAY) {
		// The card opens, so the page reads the figures it holds: the triangles, the draw counts and
		// the heading with the preset and the render scale. Its sampling happens after the measure.
		engine.stats({ collapsed: false });
		overlayReady = await waitForOverlay('triangles');
		note(`the overlay ${overlayReady ? 'showed' : 'did not show'} its counts`);
	} else {
		// A run with no overlay draws for a while and counts the page's own frames, so a stall in the
		// scene's draws shows apart from one in the timing that the overlay and the measure turn on.
		const startedAt = performance.now();
		pageFrames.count = 0;
		await new Promise((resolve) => setTimeout(resolve, DRAW_SECONDS * 1000));
		note(
			`the page drew ${pageFrames.count} frames in ${((performance.now() - startedAt) / 1000).toFixed(1)} s without an overlay`,
		);
	}
	await takePicture();
	if (PICTURES) {
		await new Promise((resolve) => setTimeout(resolve, PICTURE_PAUSE_MS));
		await takePicture();
	}
	const heading = OVERLAY ? overlayFigure('heading') : null;
	const triangles = OVERLAY ? overlayCount(overlayFigure('triangles')) : null;
	const objects = OVERLAY ? overlayCount(overlayFigure('objects')) : null;
	const draws = OVERLAY ? overlayCount(overlayFigure('draws')) : null;
	const memory = {
		// The overlay writes each figure in mebibytes, rounded to 0.1.
		engineBytes: OVERLAY ? overlayMiB(overlayFigure('engine-memory')) : null,
		gpuTextureBytes: OVERLAY ? overlayMiB(overlayFigure('gpu-textures')) : null,
		gpuBufferBytes: OVERLAY ? overlayMiB(overlayFigure('gpu-buffers')) : null,
		jsHeapBytes: OVERLAY ? overlayMiB(overlayFigure('js-heap')) : null,
		totalBytes: OVERLAY ? overlayMiB(overlayFigure('memory')) : null,
		wasmBytes: metrics?.memory.wasmBytes ?? null,
	};
	// The page's layout and the canvas's own drawing size, so a row records the pixels that the
	// scene drew at, whatever the preset's pixel-ratio cap.
	const viewport = { width: innerWidth, height: innerHeight, devicePixelRatio };
	const drawingBuffer = { width: canvas.width, height: canvas.height };
	const { tier } = engine.capabilities;
	const mode = { ...engine.mode };
	// What the frames drew with at the end, such as the anti-aliasing mode that the engine chose.
	const quality = { ...engine.quality };
	const programTimes = params.get('gl-timing') === 'programs' ? await programTiming() : undefined;
	// The overlay's own frame rate, for a page that measures nothing, read before the overlay hides.
	const shownFps = await closeWithOverlayRate(
		engine,
		OVERLAY ? () => overlayFigure('fps') : undefined,
	);
	const overlayFps = shownFps ?? pageFrames.count / DRAW_SECONDS;
	// A frame that the engine drew without its GPU still counts, so a run that lost its device must
	// fail: its figures describe a scene that the GPU never drew.
	if (failures.length > 0) throw new Error(`the engine failed: ${failures.join('; ')}`);
	if (metrics && !(metrics.presentedFps > 0))
		throw new Error(
			`the measure drew no frame in ${metrics.seconds.toFixed(1)} s, and the first frame finished at ${metrics.load.firstFrameDoneMs} ms`,
		);
	if (!metrics && !(overlayFps > 0))
		throw new Error(
			OVERLAY
				? `the overlay showed no frame rate after ${OVERLAY_WAIT_MS / 1000} s`
				: `the page counted no frame in ${DRAW_SECONDS} s`,
		);
	return {
		tier,
		mode,
		quality,
		...(programTimes && { programTimes }),
		viewport,
		drawingBuffer,
		demo: demo.name,
		...(PICTURES && { pictures }),
		heading,
		measured: metrics !== undefined,
		// False when the measure began before the scene had loaded, so the route may have stood still.
		sceneSettled,
		// The moment the scene settled and the start of the loading stretch, in ms from the page's
		// start, and the stretch's windows. A slow frame's time counts from its window's first frame.
		...(stretch.settledMs !== undefined && { settledMs: Math.round(stretch.settledMs) }),
		loadingFromMs: Math.round(stretch.fromMs),
		loading: stretch.windows,
		overlay: OVERLAY,
		keepCopies: KEEP_COPIES,
		pageFrames: pageFrames.count,
		off: OFF,
		seconds: metrics?.seconds ?? null,
		frames: metrics?.frames ?? null,
		windows,
		presentedFps: metrics?.presentedFps ?? overlayFps,
		updatedFps: metrics?.updatedFps ?? null,
		refreshHz: metrics?.refreshHz ?? null,
		intervalMs: metrics?.intervalMs ?? null,
		cpuMs: metrics?.cpuMs ?? null,
		cpuMsAllThreads: metrics?.cpuMsAllThreads ?? null,
		gpuMs: metrics?.gpuMs ?? null,
		gpuStepMs: metrics?.gpuStepMs ?? null,
		gpuPassMs: metrics?.gpuPassMs ?? null,
		drawCalls: metrics?.drawCalls ?? null,
		trianglesDrawn: metrics?.triangles ?? null,
		uploadBytes: metrics?.uploadBytes ?? null,
		visibleEntries: metrics?.visibleEntries ?? null,
		overlayReady,
		triangles,
		objects,
		draws,
		memory,
		firstFrameMs: metrics?.load.firstFrameMs ?? null,
		firstFrameDoneMs: metrics?.load.firstFrameDoneMs ?? null,
		engineStartMs: metrics?.load.engineStartMs ?? null,
		warmUpMs: metrics?.load.warmUpMs ?? null,
		firstFramePipelines: metrics?.load.firstFramePipelines ?? null,
		bytesBeforeFirstFrame,
		bytesTotal,
		failures,
	};
});

/**
 * The thread that draws's program times, for ?gl-timing=programs, summed for each phase, with the
 * programs that held the most and the slow replays. Undefined when no answer comes.
 */
async function programTiming(): Promise<Record<string, unknown> | undefined> {
	const channel = new BroadcastChannel(PROGRAM_TIMING_CHANNEL);
	const report = await new Promise<ProgramTimingReport | undefined>((resolve) => {
		const timeout = setTimeout(() => resolve(undefined), 2000);
		channel.onmessage = (event: MessageEvent<ProgramTimingReport>) => {
			if (event.data?.type !== 'program-timing') return;
			clearTimeout(timeout);
			resolve(event.data);
		};
		channel.postMessage(PROGRAM_TIMING_REQUEST);
	}).finally(() => channel.close());
	if (!report) return undefined;
	const round = (ms: number) => Math.round(ms * 10) / 10;
	const held = (time: ProgramTime) =>
		time.linkMs + time.statusMs + time.prepareMs + Math.max(0, time.firstDrawMs);
	const phases: Record<string, unknown> = {};
	for (const phase of ['first', 'queued', 'now'] as const) {
		const times = report.programs.filter((time) => time.phase === phase);
		const sum = (pick: (time: ProgramTime) => number) =>
			round(times.reduce((s, t) => s + pick(t), 0));
		const drawn = times.filter((time) => time.firstDrawMs >= 0);
		phases[phase] = {
			programs: times.length,
			drawn: drawn.length,
			linkMs: sum((t) => t.linkMs),
			statusMs: sum((t) => t.statusMs),
			prepareMs: sum((t) => t.prepareMs),
			firstDrawMs: round(drawn.reduce((s, t) => s + t.firstDrawMs, 0)),
			longestFirstDrawMs: round(Math.max(0, ...drawn.map((t) => t.firstDrawMs))),
			longestPrepareMs: round(Math.max(0, ...times.map((t) => t.prepareMs))),
		};
	}
	const slowest = [...report.programs]
		.sort((a, b) => held(b) - held(a))
		.slice(0, 30)
		.map((time) => ({
			name: time.name,
			phase: time.phase,
			at: round(time.at),
			frame: time.frame,
			linkMs: round(time.linkMs),
			statusMs: round(time.statusMs),
			prepareMs: round(time.prepareMs),
			firstDrawMs: round(time.firstDrawMs),
		}));
	// Each frame's first draws, for the frames whose first draws waited longest.
	const frames = new Map<number, { frame: number; firstDraws: number; firstDrawMs: number }>();
	for (const time of report.programs) {
		if (time.firstDrawMs < 0) continue;
		const entry = frames.get(time.frame) ?? { frame: time.frame, firstDraws: 0, firstDrawMs: 0 };
		entry.firstDraws++;
		entry.firstDrawMs = round(entry.firstDrawMs + time.firstDrawMs);
		frames.set(time.frame, entry);
	}
	// For each template, its programs' permutation words, and how many of them drew.
	const templates = new Map<number, { programs: number; drawn: number; words: string[] }>();
	for (const time of report.programs) {
		const entry = templates.get(time.template) ?? { programs: 0, drawn: 0, words: [] };
		entry.programs++;
		if (time.firstDrawMs >= 0) entry.drawn++;
		entry.words.push(
			`${time.permutation.toString(16).padStart(8, '0')}${time.firstDrawMs >= 0 ? ' drawn' : ''}`,
		);
		templates.set(time.template, entry);
	}
	return {
		phases,
		slowest,
		templates: Object.fromEntries([...templates].sort((a, b) => b[1].programs - a[1].programs)),
		frames: [...frames.values()].sort((a, b) => b.firstDrawMs - a.firstDrawMs).slice(0, 20),
		slowReplays: report.slowReplays.slice(0, 80).map((replay) => ({
			at: round(replay.at),
			ms: round(replay.ms),
			frame: replay.frame,
			firstDraws: replay.firstDraws,
		})),
	};
}
