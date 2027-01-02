// Times a demo of examples/ as a person plays it: it starts the demo live at the preset that the
// page's own switches ask for, waits for the first frame, then measures the frames. It reports the
// preset and the mode the engine ran, the frame rate, the first-frame time and the bytes that the
// page downloaded before the first frame and in total, and the GPU time per frame and per pass, the
// triangles and the draw calls where the device times them. ?demo= names the demo, ?seconds= the
// measured time. It fails when the measure drew no frame. It also reports the GPU's finish latency,
// the page's own animation rate and the render scale the governor settled at, which separate the
// frame's own work from the cost of presenting it.
import type { Engine } from '@null3d/engine';
import { DEMOS } from '../../examples/demos';
import { startDemo } from '../../examples/lib/run';
import {
	GL_TIMING_CHANNEL,
	GL_TIMING_REQUEST,
	type GlTimingReport,
} from '../../packages/engine/src/gpu/webgl2/call-timing';
import { MemoryFigure, memoryFigures } from '../../packages/engine/src/shared/metrics';
import { progress, run } from './lib/result';

const params = new URLSearchParams(location.search);

/** The seconds that the page measures after the first frame. */
const SECONDS = Number(params.get('seconds') ?? 5);
/**
 * The seconds that the page draws live before it measures, so a measurement can cover a scene that
 * has settled into play: the quality governor's steps need several judged seconds to reach the
 * setting that holds the rate.
 */
const SETTLE = Number(params.get('settle') ?? 0);
/**
 * How long the page waits for the scene to finish loading before it measures anyway. A tablet at
 * the lowest quality tier grows the heavier showcases' models and builds their pipelines for up to
 * about a minute after the first frame, and the measure must cover settled play, not that growth.
 */
const SETTLED_WAIT_MS = 120_000;
/** How long the page waits for the calibration to end before it measures anyway. */
const CHECK_WAIT_MS = 30_000;
/**
 * The shadow shape that the page fixes at the engine's start, for a measurement: the cascade
 * count, map size, tile atlas, hero tile and morph cap that each preset gives.
 */
const SHADOW_SHAPE = params.get('shadow-shape');
const SHADOW_SETTINGS =
	SHADOW_SHAPE === 'medium'
		? {
				shadowCascades: 3,
				shadowMapSize: 2048,
				shadowTiles: 8,
				heroTileSize: 2048,
				morphTargets: 16,
			}
		: SHADOW_SHAPE === 'low'
			? {
					shadowCascades: 2,
					shadowMapSize: 1024,
					shadowTiles: 4,
					heroTileSize: 1024,
					morphTargets: 8,
				}
			: undefined;
if (SHADOW_SHAPE !== null && SHADOW_SETTINGS === undefined)
	throw new Error(`the page takes no shadow shape ${SHADOW_SHAPE}`);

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

/**
 * The page's own animation callbacks while the measure runs. The engine draws on a worker, so this
 * rate says whether the browser still offers the page its display's frames while the engine's frames
 * come slower. It is separate from the engine's presented rate.
 */
let pageFrames = 0;
let countingPageFrames = false;
requestAnimationFrame(function countPageFrame() {
	if (countingPageFrames) pageFrames++;
	requestAnimationFrame(countPageFrame);
});

/**
 * The WebGL2 drawing thread's call times over the measure, by call name, or undefined when none
 * answer. The page asks with `?gl-timing` (and `?gl-timing=sync` counts each call's wait for the
 * browser's GPU process), so a device run can find where a WebGL2 frame's time goes.
 */
function glCallTimes(): Promise<GlTimingReport | undefined> {
	const channel = new BroadcastChannel(GL_TIMING_CHANNEL);
	return new Promise<GlTimingReport | undefined>((resolve) => {
		const timeout = setTimeout(() => resolve(undefined), 3000);
		channel.onmessage = (event: MessageEvent<GlTimingReport>) => {
			if (event.data?.type !== 'gl-timing') return;
			clearTimeout(timeout);
			resolve(event.data);
		};
		channel.postMessage(GL_TIMING_REQUEST);
	}).finally(() => channel.close());
}

/**
 * The render scale that the governor settled at, read from the stats overlay's heading once the
 * measure has ended. The overlay samples the page's own thread, so showing it after the window keeps
 * its cost out of the measured frames. Null when the heading never showed a scale.
 */
async function settledScale(engine: Engine): Promise<string | null> {
	engine.stats({ collapsed: false });
	try {
		const limit = performance.now() + 5000;
		while (performance.now() < limit) {
			const root = document.querySelector<HTMLElement>('[data-null3d-stats]')?.shadowRoot;
			const text = root?.querySelector<HTMLElement>('[data-figure="heading"]')?.textContent;
			const scale = /scale\s+([\d.]+)/.exec(text ?? '');
			if (scale?.[1]) return scale[1];
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		return null;
	} finally {
		engine.stats(false);
	}
}

/**
 * The memory figures that the engine published during the measure: the GPU backend's textures and
 * buffers, and the sketch thread's meshes, their limit and the levels that the limit dropped. Null
 * before the thread that draws has published any.
 */
function memoryBreakdown(): Record<string, number | null> | null {
	const buffer = (globalThis as { __null3dMetrics?: ArrayBufferLike }).__null3dMetrics;
	if (!buffer) return null;
	const figures = memoryFigures(buffer);
	if (!figures[MemoryFigure.GpuPublishes]) return null;
	const pick = (figure: number): number | null => {
		const value = figures[figure] as number | undefined;
		return value !== undefined && Number.isFinite(value) ? value : null;
	};
	return {
		gpuTextureBytes: pick(MemoryFigure.GpuTextureBytes),
		gpuBufferBytes: pick(MemoryFigure.GpuBufferBytes),
		meshBytes: pick(MemoryFigure.MeshBytes),
		meshLimitBytes: pick(MemoryFigure.MeshLimitBytes),
		meshWantedBytes: pick(MemoryFigure.MeshWantedBytes),
		droppedMeshLevels: pick(MemoryFigure.DroppedMeshLevels),
		shadowBytes: pick(MemoryFigure.ShadowBytes),
		shadowLimitBytes: pick(MemoryFigure.ShadowLimitBytes),
	};
}

/**
 * The drawing buffer's pixels that the thread that draws published during the measure, or null
 * before it has published any. The canvas element's own width and height are those of the page's
 * placeholder and do not follow the drawing buffer that the worker owns.
 */
function canvasPixels(): number | null {
	const buffer = (globalThis as { __null3dMetrics?: ArrayBufferLike }).__null3dMetrics;
	if (!buffer) return null;
	const figures = memoryFigures(buffer);
	const pixels = figures[MemoryFigure.Pixels] as number | undefined;
	return pixels !== undefined && pixels > 0 ? pixels : null;
}

/**
 * The bytes of the textures and of the buffers that the GPU backend holds, picture buffers and
 * shadow maps among them, as the thread that draws published them during the last measure. Null
 * before it has published any.
 */
function gpuMemory(): { textureBytes: number; bufferBytes: number } | null {
	const buffer = (globalThis as { __null3dMetrics?: ArrayBufferLike }).__null3dMetrics;
	if (!buffer) return null;
	const figures = memoryFigures(buffer);
	if (!figures[MemoryFigure.GpuPublishes]) return null;
	return {
		textureBytes: figures[MemoryFigure.GpuTextureBytes] as number,
		bufferBytes: figures[MemoryFigure.GpuBufferBytes] as number,
	};
}

run('demo-frames', async () => {
	const name = params.get('demo');
	const demo = DEMOS.find((candidate) => candidate.name === name);
	if (!demo) throw new Error(`Add ?demo= with the name of a demo, not ${name}.`);
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	// The demo's own cost switches reach its sketch, as the device page passes them.
	const sketch = new URL(demo.sketch);
	for (const id of [
		'morph',
		'still',
		'follow',
		'mood',
		'storm',
		'lens',
		'governor',
		'render-scale',
		'without',
		'walkers',
		'shafts',
		// A cost run's depth-prepass choice, where a sketch takes one.
		'prepass',
		// Holds the first frame until the scene's models stand, so a scene that fills in after its
		// first frame is measured finished.
		'grown',
	])
		if (params.has(id)) sketch.searchParams.set(id, params.get(id) ?? '');
	const runDemo = { ...demo, sketch };
	const failures: string[] = [];
	// No stats overlay: its sampling would take frames that this page measures.
	/** The last growth mark that the scene posted, with the moment it arrived. */
	let growth: { done?: unknown; total?: unknown; at: number } | undefined;
	const engine = await startDemo({
		canvas,
		demo: runDemo,
		stats: false,
		settings: SHADOW_SETTINGS,
		onMessage(type, data) {
			if (type !== 'growing') return;
			const mark = data as { done?: unknown; total?: unknown } | undefined;
			growth = { done: mark?.done, total: mark?.total, at: performance.now() };
		},
	});
	engine.onFailure((error) => failures.push(`${error.code}: ${error.message}`));
	await engine.firstFrame;
	const firstFrameAt = performance.now();
	const bytesBeforeFirstFrame = downloadedBytes();
	progress('the first frame drew');
	// The calibration switches the preset, which rebuilds the scene's settings. Wait for it to end,
	// so the measure covers the preset the session runs rather than the calibration's frames. Where
	// no calibration runs, the wait ends at once.
	await Promise.race([
		engine.presetChecked,
		new Promise((resolve) => setTimeout(resolve, CHECK_WAIT_MS)),
	]);
	// The loading overlay covers the scene, and a showcase's route stands still, until the scene has
	// settled. Wait for that, so the measure covers the scene that a viewer sees. `settleMs` is how
	// long after the first frame that took, or null when the wait ended first.
	let settleMs: number | null = null;
	const sceneSettled = await Promise.race([
		engine.settled.then(
			() => {
				settleMs = Math.round(performance.now() - firstFrameAt);
				return true;
			},
			() => false,
		),
		new Promise<false>((resolve) => setTimeout(() => resolve(false), SETTLED_WAIT_MS)),
	]);
	// The scene draws live for a while before the measure, so the quality governor's steps can
	// reach the setting that holds the rate and the window covers steady play.
	if (SETTLE > 0) {
		progress(`settling for ${SETTLE} s`);
		await new Promise((resolve) => setTimeout(resolve, SETTLE * 1000));
	}
	// The frame figures' code loads on the measure's first use. A tunnel can fail that one request
	// and take the measure with it, so warm it in a very short measure that is not reported, and
	// try the timed measure once more if its first attempt fails.
	await engine.measure(0.05).catch(() => undefined);
	countingPageFrames = true;
	pageFrames = 0;
	const startedAt = performance.now();
	const metrics = await engine.measure(SECONDS).catch(async (error) => {
		progress(`the measure failed (${(error as Error).message}); trying once more`);
		await new Promise((resolve) => setTimeout(resolve, 1000));
		return engine.measure(SECONDS);
	});
	countingPageFrames = false;
	const pageSeconds = (performance.now() - startedAt) / 1000;
	const memory = gpuMemory();
	const breakdown = memoryBreakdown();
	const pixels = canvasPixels();
	const canvasSize = { width: canvas.width, height: canvas.height };
	const { preset, lowestTier, pixelRatio } = engine.quality;
	const renderScale = await settledScale(engine).catch(() => null);
	const bytesTotal = downloadedBytes();
	const { tier } = engine.capabilities;
	const mode = { ...engine.mode };
	const directDraws = engine.capabilities.directDraws;
	const glTiming = params.has('gl-timing') ? await glCallTimes() : undefined;
	await engine.destroy();
	if (!(metrics.presentedFps > 0))
		throw new Error(
			`the measure drew no frame in ${metrics.seconds.toFixed(1)} s, and the first frame finished at ${metrics.load.firstFrameDoneMs} ms`,
		);
	return {
		tier,
		mode,
		directDraws,
		demo: demo.name,
		// False when the measure began before the scene had loaded, so the route may have stood still.
		sceneSettled,
		// The milliseconds from the first frame until the scene settled, or null when the wait ended.
		settleMs,
		// The scene's last growth mark and how long after the first frame it arrived, for a page
		// whose scene had not settled: it names the batch that was still landing.
		growth: growth && {
			done: growth.done,
			total: growth.total,
			afterFirstFrameMs: Math.round(growth.at - firstFrameAt),
		},
		seconds: metrics.seconds,
		frames: metrics.frames,
		presentedFps: metrics.presentedFps,
		updatedFps: metrics.updatedFps,
		refreshHz: metrics.refreshHz,
		intervalMs: {
			median: metrics.intervalMs.median,
			p95: metrics.intervalMs.p95,
			p99: metrics.intervalMs.p99,
		},
		triangles: metrics.triangles,
		firstFrameMs: metrics.load.firstFrameMs,
		firstFrameDoneMs: metrics.load.firstFrameDoneMs,
		engineStartMs: metrics.load.engineStartMs,
		// The GPU's own split of the frame, where the device times passes.
		gpuMs: metrics.gpuMs,
		gpuStepMs: metrics.gpuStepMs,
		gpuPassMs: metrics.gpuPassMs,
		// How long the GPU held each frame after its submit, and the frames it finished. A latency
		// above the frame's own GPU span, or a finished rate below the presented one, means the
		// frames queue on the GPU rather than on the page's work.
		gpuLatencyMs: metrics.gpuLatencyMs,
		completedFps: metrics.completedFps,
		// The rate of each whole second, so a walk of the render scale or a slow stretch shows.
		perSecond: metrics.perSecond,
		// Changes during the measure: a new render scale makes GPU objects while a reflection draws.
		gpuObjects: metrics.gpuObjects,
		rebuilds: metrics.rebuilds,
		pipelines: metrics.pipelines,
		lostRecords: metrics.lostRecords,
		// The page's own animation rate beside the engine's, which separates a slow engine frame
		// from a browser that offers the page fewer frames.
		pageFps: pageSeconds > 0 ? pageFrames / pageSeconds : null,
		// The render scale at the end of the measure, after the governor's steps.
		renderScale,
		// The preset and the tier that the measure ended in, and the canvas that it drew. The
		// drawing buffer's pixel count is the figure that counts; the placeholder's sides are read
		// before the engine is destroyed, and may not follow the worker's buffer.
		preset,
		lowestTier,
		canvas: { ...canvasSize, pixelRatio, pixels },
		// What the GPU holds for the scene, and how often the browser took the GPU away.
		gpuMemory: memory,
		// The same memory split into the backend's textures, buffers and meshes and the mesh limit.
		memory: breakdown,
		gpuLosses: metrics.gpuLosses,
		cpuMs: metrics.cpuMs,
		// Each thread's own busy time, so a cost run can read the sketch thread apart from the rest.
		threads: metrics.threads,
		drawCalls: metrics.drawCalls,
		// The WebGL2 drawing thread's call times over the measure, with ?gl-timing: each call's
		// name, its time and count, and the calls of the measured frame that took longest, in order.
		...(glTiming && {
			glTiming: {
				frames: glTiming.frames,
				calls: glTiming.calls.slice(0, 40),
				slowestFrame: glTiming.slowestFrame,
			},
		}),
		// The engine's own stages of the start, so a slow first frame names its one-time cost.
		load: metrics.load,
		wasmBytes: metrics.downloadBytes.wasm,
		bytesBeforeFirstFrame,
		bytesTotal,
		failures,
	};
});
