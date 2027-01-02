// Turns the frame records of one measurement into its metrics: CPU time per frame by thread and
// phase, GPU time, frame intervals, uploads and draw calls, memory, load time and download size.

import { messageOf } from '../errors/message';
import { CORE_NOT_COUNTED } from '../generated/core';
import { commonStep, stepMs } from '../shared/gpu-clock';
import { passRoleName } from '../shared/gpu-scope';
import * as MemoryFigure from '../shared/memory-figure';
import {
	COUNTER_NAMES,
	Counter,
	type DrawingStep,
	GPU_TIMED_PASSES,
	GpuCounter,
	type MetricsReader,
	memoryFigures,
	PHASE_NAMES,
	type PhaseName,
	type RingRecords,
	Role,
	UNTIMED,
} from '../shared/metrics';
import { measureWithEveryThread } from '../shared/page-measurement';
import {
	countPerSecond,
	type Percentiles,
	percentiles,
	ratePerSecond,
	spanMs,
} from '../shared/stats';

/**
 * One thread's CPU time per frame, in `FrameSummary.threads`.
 *
 * @category api/stats
 */
export interface ThreadStats {
	/** CPU time per frame on this thread. */
	busyMs: Percentiles;
	/** CPU time per frame of each phase that ran on this thread. */
	phases: Partial<Record<PhaseName, Percentiles>>;
}

/**
 * GPU time per frame of one part of the frame, in `FrameSummary.gpuPassMs`.
 *
 * @category api/stats
 */
export interface GpuPassStats {
	/**
	 * The part: `copies` for the copies before the frame's first pass, a pass by what it draws for
	 * and its place among the passes of that role, such as `shadow cascade 1`, `opaque` or
	 * `shadow hero`, or `between passes`.
	 */
	name: string;
	/** GPU time per frame of the part. */
	ms: Percentiles;
}

/**
 * What a measurement reports beyond its own figures, when the page asks for it.
 *
 * @category api/stats
 */
export interface MeasureOptions {
	/**
	 * A frame interval in milliseconds. Every frame that breaks it comes back in
	 * `FrameMetrics.slow`, with its own GPU parts.
	 */
	slowMs?: number;
}

/**
 * A frame whose interval broke a threshold, with the frame's own GPU parts rather than an average
 * over frames. A page that hunts one long frame reads these.
 *
 * @category api/stats
 */
export interface SlowFrame {
	/** The frame's index among the frames that the renderer drew. */
	frame: number;
	/** Milliseconds from the start of the measurement to the frame's presentation. */
	atMs: number;
	/** The interval that broke the threshold: from the presentation before it to this one. */
	intervalMs: number;
	/** The interval of the frame before, or null where the measurement holds none. */
	beforeMs: number | null;
	/** The interval of the frame after, or null where the measurement holds none. */
	afterMs: number | null;
	/** Whether this is the first frame of the measurement. */
	first: boolean;
	/** The GPU's time for the frame, or null where the timer did not time it. */
	gpuMs: number | null;
	/** The frame's own GPU parts, named as `gpuPassMs` names them, or null where it went untimed. */
	parts: { name: string; ms: number }[] | null;
	/** The CPU time of each engine thread in the frame, and the phases that it spent the time in. */
	threads: SlowFrameThread[];
}

/**
 * One engine thread's CPU time in a slow frame, and the phases that it spent the time in.
 *
 * @category api/stats
 */
export interface SlowFrameThread {
	/** The thread's name, as `FrameSummary.threads` names it. */
	name: string;
	/** The thread's busy time in the frame. */
	busyMs: number;
	/** The phases that took time, in the order the engine's phases run. */
	phases: { name: PhaseName; ms: number }[];
}

/**
 * Per-frame figures of a measurement: CPU time by thread, GPU time, frame intervals, uploads and
 * draw calls.
 *
 * @category api/stats
 */
export interface FrameSummary {
	/** Frames that the sketch computed and the renderer drew within the measurement. */
	frames: number;
	/**
	 * Frames per second whose scene update ran to its end. A frame whose sketch update threw still
	 * presents, so `presentedFps` hides it, and this figure falls to 0 when every update fails.
	 */
	updatedFps: number;
	/** Frames of the measurement whose scene update did not run to its end. */
	updateErrors: number;
	/** CPU time per frame of the busiest thread, the time that limits the frame rate. */
	cpuMs: Percentiles;
	/** CPU time per frame summed over every thread. */
	cpuMsAllThreads: Percentiles;
	/** Per thread, by name: `main`, `sketch-worker`, `render-worker`, `job-0` and so on. */
	threads: Record<string, ThreadStats>;
	/**
	 * GPU time per frame, where the device has timestamp queries: the latest pass end less the
	 * earliest pass begin. A tile GPU overlaps the passes, so a sum of their own times would count
	 * the overlap again. Where the browser cannot time the commands before the first pass, the span
	 * starts at the first pass. On WebGL2 it needs the timer queries of
	 * `EXT_disjoint_timer_query_webgl2`, which most desktop browsers offer and most phones do not,
	 * and covers the frame's commands as a whole. The engine times one frame in eleven, which keeps
	 * the cost of measuring small and takes in every turn of the far shadow cascades.
	 */
	gpuMs: Percentiles | null;
	/**
	 * The parts of the GPU time per frame, in the order the frame runs them: the copies before the
	 * first pass, where the browser times them, each pass that the browser times, and the time
	 * between passes in frames where it times every pass. A pass's figure is what it adds to the
	 * frame: its end less the latest end of the passes before it, where a tile GPU began it while
	 * they still ran. Each pass is named by what it draws for,
	 * such as `shadow cascade 1` or `final`, with its place among the passes of that role where the
	 * role has one. A pass that names no role, as a list built by hand may not, keeps its kind and
	 * its place among the passes of that kind, such as `render 1`. The engine times each pass of a
	 * frame alone, up to sixty-four passes; in a frame with more passes than that, the passes after
	 * them share one part named `later passes`, which is what they add to the frame. The copies,
	 * the passes, any `later passes` and `between passes` cover `gpuMs` when the browser timed
	 * every pass. `between passes` holds the gaps between passes and the start mark's own time. A
	 * pass that the GPU left untimed is left out. Null where `gpuMs` is. On WebGL2 the frame has no
	 * parts, so the list is empty.
	 */
	gpuPassMs: GpuPassStats[] | null;
	/**
	 * The step between GPU times when the browser rounds its timestamps, or null when they look
	 * exact. It is the greatest common divisor of the offsets that the timer reads back, not a
	 * constant of the device. Chrome rounds its timestamps to a privacy grid unless a timing run
	 * turns the rounding off.
	 */
	gpuStepMs: number | null;
	/** Time between presented frames. */
	intervalMs: Percentiles;
	/** Frames per second that the renderer presented. */
	presentedFps: number;
	/**
	 * Frames per second that the GPU finished. Below `presentedFps`, frames queue on the GPU, and the
	 * display shows fewer than the presented rate suggests. Null when no completion arrived.
	 */
	completedFps: number | null;
	/**
	 * Time from a frame's submit to the GPU finishing it. The engine lets at most two frames wait
	 * unfinished on the GPU, so when the GPU falls behind, the figure grows to about two completed
	 * frame intervals. With a WebGL2 fence, the engine sees completion at the first check that found
	 * the fence signaled: after each submit, in steps of a tenth of the time between submits up to
	 * six tenths, each after the report delay, or at the next frame callback, so the figure rounds
	 * up to one of them. The figure ends when the thread that draws sees the finish, so it also
	 * counts the report delay, `reportDelayMs`, and time that the thread spends blocked. In Safari,
	 * the copy of a worker's frame to the page blocks the worker until the GPU has finished the
	 * frame.
	 */
	gpuLatencyMs: Percentiles | null;
	/** Bytes uploaded to the GPU per frame. */
	uploadBytes: Percentiles;
	/** Draw calls per frame. */
	drawCalls: Percentiles;
	/** Triangles that the frame's draws drew, over every pass. */
	triangles: Percentiles;
	/**
	 * Entries per frame in the list of visible objects on WebGL2, where the job workers cull. Each
	 * visible object or instance row is one entry. So is each visible group of 64 rows in a static
	 * batch that has stopped changing. The list uploads 4 bytes per entry in each frame that changes
	 * it. Null on WebGPU, where the GPU culls and the CPU never learns the count.
	 */
	visibleEntries: Percentiles | null;
	/**
	 * Entries per frame that occlusion culling hid inside the camera's view. On WebGL2, the objects,
	 * instance rows and groups of rows that software occlusion culling took out of the list of
	 * visible objects. On WebGPU, the objects and rows that GPU occlusion culling hid in the newest
	 * frame whose counts the GPU sent back, and 0 while its check keeps the passes off. Null where
	 * neither runs.
	 */
	occludedEntries: Percentiles | null;
	/**
	 * Frames whose structure change rebuilt the draw tables: objects created or destroyed, meshes or
	 * materials changed, or batches created or destroyed. Steady play has none; showing or hiding
	 * objects and changing a batch's active count do not rebuild.
	 */
	rebuilds: number;
	/**
	 * GPU pipelines built during the measurement. A build can stall the frame it happens in. The
	 * engine builds its pipelines in the first frame, after a change of quality preset, and after
	 * the browser replaces the GPU, so steady play builds none.
	 */
	pipelines: number;
	/**
	 * GPU buffers, textures, texture views, samplers and bind groups that the engine made during the
	 * measurement. Steady play makes none. A new render scale makes some only in two cases. While
	 * a reflection pass draws, it makes the pass's texture, and the bind groups made again with it.
	 * Where the scale could not drop before, as on desktops by default, the change that lets
	 * it drop makes the objects that scale the picture up.
	 */
	gpuObjects: number;
	/**
	 * Draw commands that frames skipped during the measurement because their pipeline was still
	 * building, so the objects they draw were missing from those frames. `scene.warmUp()` before
	 * new objects show, and `quality.setPreset()`, keep it at 0.
	 */
	skippedDraws: number;
}

/**
 * Memory figures of a measurement.
 *
 * @category api/stats
 */
export interface MemoryStats {
	/** Size of the engine's WebAssembly memory at the end of the measurement. */
	wasmBytes: number | null;
	/**
	 * JavaScript heap by global scope: the page and its workers when a measurement of them finished
	 * during the run, otherwise the page alone where the browser reports that. Chrome adds shared
	 * memory, such as the engine's own, to the figure of each worker that holds it, so worker
	 * figures overlap and can far exceed the worker's own heap.
	 */
	jsHeap: { bytes: number; byScope: Record<string, number> } | null;
	/** Measurements of the page and its workers that finished during the run, for long runs. */
	jsHeapSamples: { atSeconds: number; bytes: number }[];
	/**
	 * Why the heap figures cover only the page, or null when they also cover the workers that run
	 * JavaScript each frame.
	 */
	jsHeapNote: string | null;
}

/**
 * The places of the material table in `engine.measure`'s figures, as the newest frame left them.
 * The table has as many places on both GPU paths and on every device, and no option changes it.
 *
 * @category api/stats
 */
export interface MaterialTableStats {
	/**
	 * The places that materials hold: every live material, the engine's own among them. A
	 * destroyed material that an object, a batch, a mesh's level or the scene's override material
	 * still uses holds its place too.
	 */
	used: number;
	/**
	 * The places of `used` that destroyed materials hold because something still uses them. Each
	 * comes back the moment the last user lets its material go, with no frame between. A place
	 * that comes free in `onLateUpdate` comes back when the engine has recorded that frame's draws.
	 */
	waiting: number;
	/**
	 * The most places the table has: 1,024, the same as `engine.capabilities.maxMaterials`. A new
	 * material past it fails with E1501.
	 */
	capacity: number;
}

/**
 * The GPU memory of textures in `engine.measure`'s figures, in bytes, as the newest frame of the
 * measurement left it. The texture memory budget compares `residentBytes` with `budgetBytes`.
 *
 * @category api/stats
 */
export interface TextureMemoryStats {
	/**
	 * The bytes of the textures that the scene holds, with every mip level that the GPU holds. They
	 * are images, data, files, light maps, environment maps and grading tables. A texture whose
	 * largest levels the budget dropped counts at its smaller size, and at both sizes while it loads
	 * levels again. A texture counts once a frame gives it room on the GPU, which can be before its
	 * texels upload.
	 */
	usedBytes: number;
	/**
	 * `usedBytes` with the free layers of the texture arrays, which wait for more textures of their
	 * size, and the old GPU texture of an array that grew or shrank, until the next frame frees it.
	 * The texture memory budget counts this figure, and `quality.textureMemory.bytes` gives it too.
	 */
	residentBytes: number;
	/**
	 * The bytes that textures may take: the quality setting `textureMemoryMiB` in bytes, or
	 * `Infinity` for no limit.
	 */
	budgetBytes: number;
	/**
	 * `usedBytes` split by the kind of GPU texture: 2D maps, which images, data, files and light maps
	 * make; cube textures, which environment maps and cube backgrounds make; and 3D textures, which
	 * grading tables make. A map's material slot is not known, because one texture can fill several
	 * slots, so no split by slot exists.
	 */
	kinds: {
		/** The 2D maps: images, data, KTX2 files and light maps. */
		maps: number;
		/** The cube textures: environment maps, cube backgrounds and the sky's light. */
		environment: number;
		/** The 3D textures, such as color grading tables. */
		volumes: number;
	};
	/**
	 * Every texture that the thread that draws holds on the GPU: the textures above, and the
	 * render targets, shadow maps and textures of render passes, which no budget counts. It also
	 * counts the engine's short-lived textures, and on WebGL2 the spare texture through which the
	 * GPU makes mip levels, which stays after the textures that used it go. The browser makes the
	 * canvas's own drawing buffer, so this figure leaves it out. It is null when the thread that
	 * draws drew no frame during the measurement, which a short one on a slow GPU can see.
	 */
	gpuBytes: number | null;
}

/**
 * One cost of the scene beside the limit that the quality preset sets, in `FrameMetrics.limits`.
 *
 * @category api/stats
 */
export interface LimitedCost {
	/** What the scene takes at the measurement's end. */
	used: number;
	/**
	 * What the scene would take without the limit. It counts content alone, so it can be smaller
	 * than `used`, which also counts the room that the buffers of the meshes keep to grow, the free
	 * layers of texture arrays and GPU textures on their way out. The geometry figure counts the
	 * finer level of a model that a view asked for and that waits for room, and not the levels
	 * after it.
	 */
	asked: number;
	/** The most that it may take, or `Infinity` for no limit. */
	limit: number;
	/**
	 * True where the scene draws with less than it asks for, to stay within the limit: textures
	 * without their largest mip levels, meshes without their finest levels of detail, a finer level of
	 * a model that waits for room, smaller shadow maps, or a canvas at a lower pixel ratio.
	 */
	cut: boolean;
}

/**
 * The costs that the quality preset limits, each beside its limit, as `engine.measure` gives them.
 * Low, Medium and High have one number for each cost, the same in every scene. `used` stays
 * past `limit` only for content that cannot shrink, which a development build names in a warning.
 * It can pass `limit` for some frames while content loads, until enough levels went.
 *
 * @category api/stats
 */
export interface LimitStats {
	/** The textures, in GPU bytes, against the setting `textureMemoryMiB`. */
	textures: LimitedCost;
	/**
	 * The meshes' vertices, indices and morph deltas, in GPU bytes, against the setting
	 * `geometryMemoryMiB`.
	 */
	geometry: LimitedCost;
	/** The shadow maps with the kept maps of still casters, in GPU bytes, against the setting `shadowMemoryMiB`. */
	shadows: LimitedCost;
	/** The canvas's drawing buffer, in pixels, against the setting `maxPixels`. */
	pixels: LimitedCost;
}

/**
 * The limited costs that the sketch thread published last, for `engine.measure`. `askedPixels` is
 * what the page's canvas would hold without its pixel limit.
 */
export function limitStats(metrics: ArrayBufferLike, askedPixels: number): LimitStats {
	const figures = memoryFigures(metrics);
	const figure = (at: number) => figures[at] as number;
	const shadows = {
		used: figure(MemoryFigure.ShadowBytes),
		asked: figure(MemoryFigure.ShadowWantedBytes),
		limit: figure(MemoryFigure.ShadowLimitBytes),
	};
	const pixels = {
		used: figure(MemoryFigure.Pixels),
		asked: askedPixels,
		limit: figure(MemoryFigure.PixelLimit),
	};
	return {
		textures: {
			used: figure(MemoryFigure.TextureBytes),
			asked: figure(MemoryFigure.TextureWantedBytes),
			limit: figure(MemoryFigure.TextureBudgetBytes),
			cut: figure(MemoryFigure.DroppedLevels) > 0,
		},
		geometry: {
			used: figure(MemoryFigure.MeshBytes),
			asked: figure(MemoryFigure.MeshWantedBytes),
			limit: figure(MemoryFigure.MeshLimitBytes),
			cut: figure(MemoryFigure.DroppedMeshLevels) + figure(MemoryFigure.MeshWaitingBytes) > 0,
		},
		shadows: { ...shadows, cut: shadows.asked > shadows.used },
		pixels: { ...pixels, cut: pixels.asked > pixels.limit },
	};
}

/** The texture memory figures that the engine's threads published last, for `engine.measure`. */
export function textureMemoryStats(
	metrics: ArrayBufferLike,
	gpuPublished: boolean,
): TextureMemoryStats {
	const figures = memoryFigures(metrics);
	const maps = figures[MemoryFigure.MapBytes] as number;
	const environment = figures[MemoryFigure.CubeBytes] as number;
	const volumes = figures[MemoryFigure.VolumeBytes] as number;
	return {
		usedBytes: maps + environment + volumes,
		residentBytes: figures[MemoryFigure.TextureBytes] as number,
		budgetBytes: figures[MemoryFigure.TextureBudgetBytes] as number,
		kinds: { maps, environment, volumes },
		gpuBytes: gpuPublished ? (figures[MemoryFigure.GpuTextureBytes] as number) : null,
	};
}

/**
 * What `engine.measure` returns: the per-frame figures, memory, load time and download size.
 *
 * @category api/stats
 */
export interface FrameMetrics extends FrameSummary {
	/** Length of the measurement. */
	seconds: number;
	/** The engine's WebAssembly memory and the JavaScript heap. */
	memory: MemoryStats;
	/** How long the engine took to start and to draw its first frame, in milliseconds. */
	load: LoadFigures;
	/**
	 * Times the browser took the GPU away since the engine started, and the engine carried on with a
	 * new device. `simulateGpuLoss` counts too.
	 */
	gpuLosses: number;
	/** The material table's places that materials use, and how many it has. */
	materials: MaterialTableStats;
	/**
	 * The GPU memory of textures, against the texture memory budget, or null when no frame ran
	 * during the measurement, as in a hidden tab.
	 */
	textures: TextureMemoryStats | null;
	/**
	 * What the scene takes of each cost that the quality preset limits, beside its limit, or null
	 * when no frame ran during the measurement.
	 */
	limits: LimitStats | null;
	/** Bytes of the engine's WebAssembly file as the page downloaded it. */
	downloadBytes: { wasm: number | null };
	/** Frame records the page read too late; nonzero means some frames are missing from the figures. */
	lostRecords: number;
	/** How the renderer learned that the GPU finished a frame: its queue (WebGPU) or a fence (WebGL2). */
	completionSignal: 'queue' | 'fence';
	/** The display's refresh rate in hertz, as the thread that draws measured it, or null before then. */
	refreshHz: number | null;
	/**
	 * The report delay in ms, or null before the thread that draws measured it: the time from the
	 * submit of work that asks the GPU for nothing to the news that it finished. `gpuLatencyMs`
	 * holds it in each frame's figure. The quality governor and the watch for lasting headroom
	 * leave it out of the GPU delays that they judge.
	 */
	reportDelayMs: number | null;
	/** The page's own thread during the measurement, where the browser reports it, or null. */
	mainThread: MainThreadStats | null;
	/**
	 * The frame rates of each whole second of the measurement, in order. A long measurement shows
	 * here when and for how long the rate fell, which the rates of the whole measurement hide.
	 */
	perSecond: SecondRates[];
	/**
	 * Frames whose interval broke the `slowMs` that the page asked for, each with its own GPU parts,
	 * or absent when the page asked for none.
	 */
	slow?: SlowFrame[];
}

/**
 * The start's times in `engine.measure`'s figures: how long the engine took to download and compile
 * its core, to start, and to draw its first frame, in milliseconds.
 *
 * @category api/stats
 */
export interface LoadFigures {
	/** Time createEngine took. */
	engineStartMs: number;
	/** Time from the start of createEngine until the probe of the GPU paths finished. */
	probeMs: number;
	/** Time from the start of createEngine until the core was downloaded and compiled. */
	coreMs: number;
	/** Time from the start of page navigation to the submit of the first drawn frame. */
	firstFrameMs: number | null;
	/** Time from the start of page navigation until the GPU finished the first frame. */
	firstFrameDoneMs: number | null;
	/**
	 * Time the first frame's GPU pipelines took to build, from the first build's start until
	 * none was building, or null before the first frame. Browsers that cannot build WebGL2
	 * programs in the background report about 0, and the first frame's draw waits instead.
	 */
	warmUpMs: number | null;
	/**
	 * Time the thread that draws spent on the first frame's draw, or null before the first frame.
	 * Where a browser cannot build WebGL2 programs in the background, it holds their compiles.
	 */
	firstDrawMs: number | null;
	/**
	 * GPU pipelines that the first frame built, or null before the first frame: every distinct
	 * pipeline that the engine built up to and including the first frame that drew, the frames that
	 * only uploaded included. The list of pipelines that the engine keeps for the next start holds
	 * these pipelines, up to 512.
	 */
	firstFramePipelines: number | null;
	/**
	 * Draws that the first frame skipped because their GPU pipelines were still building, or null
	 * before the first frame. Each skipped draw is an object missing from the picture. The engine
	 * holds the first frame until the pipelines that it draws with are built, so the figure is 0.
	 */
	firstFrameSkippedDraws: number | null;
	/**
	 * When the thread that draws reached each step of its start, in milliseconds from the start
	 * of page navigation. Right after the probe, the page tells that thread which GPU path and
	 * device to start, so it asks for its device and its shader files while the core downloads.
	 * A step that the thread has not reached, or does not take, is null.
	 */
	drawingStart: DrawingStart;
	/**
	 * The quality preset in force when the first frame was drawn: the one the engine starts with.
	 * It can differ from the preset the page ends on, because the engine's own calibration may
	 * step down afterwards, and the frame's pipelines are the ones its own preset builds.
	 */
	firstFramePreset: string;
}

/**
 * When the thread that draws reached each step of its start, in `FrameMetrics.load.drawingStart`:
 * milliseconds from the start of page navigation, or null for a step that it has not reached or
 * does not take.
 *
 * @category api/stats
 */
export interface DrawingStart {
	/**
	 * The page's message after the probe arrived. The thread then started the downloads of its
	 * renderers and shader files, and on WebGPU the request for its device.
	 */
	requestMs: number | null;
	/** Its WebGPU adapter arrived. Null on WebGL2. */
	adapterMs: number | null;
	/** Its WebGPU device arrived. Null on WebGL2. */
	deviceMs: number | null;
	/** The shader file of its device arrived. */
	shadersMs: number | null;
	/** The core and the thread's setup arrived from the page. */
	initMs: number | null;
	/** Its first renderer was built, so its frame loop could start. */
	rendererMs: number | null;
}

/** The start of the thread that draws, as `reader` holds it, on the page's timeline. */
export function drawingStartFigures(reader: MetricsReader): DrawingStart {
	const at = (step: DrawingStep) => {
		const epoch = reader.drawingStep(step);
		return epoch > 0 ? epoch - performance.timeOrigin : null;
	};
	return {
		requestMs: at('request'),
		adapterMs: at('adapter'),
		deviceMs: at('device'),
		shadersMs: at('shaders'),
		initMs: at('init'),
		rendererMs: at('renderer'),
	};
}

/**
 * The frame rates of one second of a measurement, in `FrameMetrics.perSecond`.
 *
 * @category api/stats
 */
export interface SecondRates {
	/** Frames that the renderer presented in the second. */
	presentedFps: number;
	/** Frames that the GPU finished in the second, or null when no completion arrived at all. */
	completedFps: number | null;
}

/**
 * The page's own thread during a measurement: tasks that kept it busy for 50 ms or more, and the
 * delay before the page handled input.
 *
 * @category api/stats
 */
export interface MainThreadStats {
	/** Tasks of 50 ms or more on the page's thread. */
	longTasks: number;
	/** The longest of them, or 0 when there were none. */
	longestTaskMs: number;
	/** Time from each input event to the page starting to handle it, or null without input. */
	inputDelayMs: Percentiles | null;
}

const NO_RECORDS: RingRecords = {
	frames: [],
	busy: [],
	intervals: [],
	phases: PHASE_NAMES.map(() => []),
	counters: COUNTER_NAMES.map(() => []),
	gpuTimes: Array.from({ length: GPU_TIMED_PASSES + 1 }, () => []),
	passRoles: Array.from({ length: GPU_TIMED_PASSES }, () => []),
	scopes: Array.from({ length: GPU_TIMED_PASSES }, () => []),
	later: [],
};

/** The sum of a counter's values over the frames. */
function sumOf(values: readonly number[] = []): number {
	let sum = 0;
	for (const value of values) sum += value;
	return sum;
}

/** The records of one ring for one frame alone, or none when the ring has no record of it. */
function onlyFrame(ring: RingRecords, frame: number): RingRecords {
	const at = ring.frames.indexOf(frame);
	if (at < 0) return NO_RECORDS;
	return {
		frames: [frame],
		busy: [ring.busy[at] as number],
		intervals: [ring.intervals[at] as number],
		phases: ring.phases.map((values) => [values[at] as number]),
		counters: ring.counters.map((values) => [values[at] as number]),
		gpuTimes: ring.gpuTimes.map((values) => [values[at] as number]),
		passRoles: ring.passRoles.map((values) => [values[at] as number]),
		scopes: ring.scopes.map((values) => [values[at] as number]),
		later: [ring.later[at] ?? UNTIMED],
	};
}

/** Joins the records of every role by frame and summarizes them per frame and per thread. With
 * `only`, it summarizes that frame alone, such as the held frame of a run that drew a settle frame
 * after it too. */
export function summarizeFrames(
	records: readonly RingRecords[],
	threads: ReadonlyMap<string, readonly number[]>,
	only?: number,
): FrameSummary {
	if (only !== undefined) records = records.map((ring) => onlyFrame(ring, only));
	const ring = (role: number) => records[role] ?? NO_RECORDS;
	const indexes = records.map((r) => new Map(r.frames.map((frame, i) => [frame, i])));
	const drawn = indexes[Role.Render] ?? new Map<number, number>();
	// A frame that presented nothing, such as a load-only frame, is no frame of the figures.
	const loadOnly = ring(Role.Render).counters[Counter.LoadOnly];
	if (loadOnly) for (const [frame, at] of drawn) if ((loadOnly[at] ?? 0) !== 0) drawn.delete(frame);
	const sketch = ring(Role.Sketch);
	const frames = sketch.frames.filter((frame) => drawn.has(frame));

	const slowest = new Float64Array(frames.length);
	const total = new Float64Array(frames.length);
	const threadStats: Record<string, ThreadStats> = {};
	for (const [name, roles] of threads) {
		if (roles.every((role) => ring(role).frames.length === 0)) continue;
		const busy = new Float64Array(frames.length);
		const phases = PHASE_NAMES.map(() => new Float64Array(frames.length));
		frames.forEach((frame, i) => {
			for (const role of roles) {
				const at = indexes[role]?.get(frame);
				if (at === undefined) continue;
				const records = ring(role);
				busy[i] = (busy[i] as number) + (records.busy[at] as number);
				phases.forEach((values, p) => {
					values[i] = (values[i] as number) + (records.phases[p]?.[at] as number);
				});
			}
			slowest[i] = Math.max(slowest[i] as number, busy[i] as number);
			total[i] = (total[i] as number) + (busy[i] as number);
		});
		const phaseStats: ThreadStats['phases'] = {};
		phases.forEach((values, p) => {
			if (values.some((v) => v > 0)) phaseStats[PHASE_NAMES[p] as PhaseName] = percentiles(values);
		});
		threadStats[name] = { busyMs: percentiles(busy), phases: phaseStats };
	}

	const render = ring(Role.Render);
	const counted = (counter: number) =>
		(sketch.counters[counter] ?? []).filter((entries) => entries !== CORE_NOT_COUNTED);
	const visible = counted(Counter.VisibleEntries);
	const occluded = counted(Counter.OccludedEntries);
	const gpuRing = ring(Role.Gpu);
	const gpu = gpuRing.busy;
	const completion = ring(Role.Completion);
	const intervals = render.intervals.filter((ms) => ms > 0);
	// A frame whose update failed still presented, so the ramp must not count its interval. The
	// sketch thread's record marks each failed frame; the frames it never recorded count as failed.
	const failed = new Set<number>();
	sketch.frames.forEach((frame, i) => {
		if ((sketch.counters[Counter.UpdateErrors]?.[i] ?? 0) !== 0) failed.add(frame);
	});
	const updated: number[] = [];
	for (const frame of frames) {
		if (failed.has(frame)) continue;
		const ms = render.intervals[drawn.get(frame) as number] as number;
		if (ms > 0) updated.push(ms);
	}
	return {
		frames: frames.length,
		updatedFps: ratePerSecond(updated) ?? 0,
		updateErrors: frames.filter((frame) => failed.has(frame)).length,
		cpuMs: percentiles(slowest),
		cpuMsAllThreads: percentiles(total),
		threads: threadStats,
		gpuMs: gpu.length > 0 ? percentiles(gpu) : null,
		gpuPassMs: gpuPassStats(gpuRing),
		gpuStepMs: timerStep(gpuRing.counters[GpuCounter.Tick]),
		intervalMs: percentiles(intervals),
		presentedFps: ratePerSecond(intervals) ?? 0,
		completedFps: ratePerSecond(completion.intervals),
		gpuLatencyMs: completion.busy.length > 0 ? percentiles(completion.busy) : null,
		uploadBytes: percentiles(render.counters[Counter.UploadBytes] ?? []),
		drawCalls: percentiles(render.counters[Counter.DrawCalls] ?? []),
		triangles: percentiles(render.counters[Counter.Triangles] ?? []),
		visibleEntries: visible.length > 0 ? percentiles(visible) : null,
		occludedEntries: occluded.length > 0 ? percentiles(occluded) : null,
		rebuilds: (sketch.counters[Counter.Rebuilds] ?? []).filter((n) => n > 0).length,
		pipelines: sumOf(render.counters[Counter.Pipelines]),
		skippedDraws: sumOf(render.counters[Counter.SkippedDraws]),
		gpuObjects: sumOf(render.counters[Counter.GpuObjects]),
	};
}

/**
 * The frame rates of each whole second of a measurement: the presented frames from the renderer's
 * intervals, and the finished frames from the completions'. Each count starts at the frame before
 * its first record. A second that either count has not ended yet is left out.
 */
export function secondRates(records: readonly RingRecords[]): SecondRates[] {
	const presented = (records[Role.Render] ?? NO_RECORDS).intervals;
	const completed = (records[Role.Completion] ?? NO_RECORDS).intervals;
	const span =
		completed.length > 0 ? Math.min(spanMs(presented), spanMs(completed)) : spanMs(presented);
	const seconds = Math.floor(span / 1000);
	const presentedCounts = countPerSecond(presented, seconds);
	const completedCounts = completed.length > 0 ? countPerSecond(completed, seconds) : null;
	return presentedCounts.map((presentedFps, second) => ({
		presentedFps,
		completedFps: completedCounts ? (completedCounts[second] as number) : null,
	}));
}

/**
 * One GPU record's parts by name, in the order the frame runs them: the copies before the first
 * pass, each pass by what it draws for, and the time between passes where the frame has more than
 * one. A pass without a label keeps its kind and its place among the passes of that kind. A pass
 * that the GPU left untimed has no time of its own, and leaves the time between passes out.
 */
function frameParts(records: RingRecords, r: number): { name: string; ms: number }[] {
	const passes = records.counters[GpuCounter.Passes]?.[r] ?? 0;
	const renderLow = records.counters[GpuCounter.RenderPasses]?.[r] ?? 0;
	const renderHigh = records.counters[GpuCounter.RenderPassesHigh]?.[r] ?? 0;
	const slot = (index: number) => records.gpuTimes[index]?.[r] ?? 0;
	const parts: { name: string; ms: number }[] = [];
	const copies = slot(0);
	let parted = 0;
	if (copies !== UNTIMED) {
		parts.push({ name: 'copies', ms: copies });
		parted = copies;
	}
	const kinds = { render: 0, compute: 0 };
	let whole = true;
	for (let pass = 0; pass < Math.min(passes, GPU_TIMED_PASSES); pass++) {
		const bit = pass < 32 ? (renderLow >>> pass) & 1 : (renderHigh >>> (pass - 32)) & 1;
		const kind = bit ? 'render' : 'compute';
		const place = ++kinds[kind];
		const label = records.passRoles[pass]?.[r] ?? 0;
		const name = passRoleName(label) ?? `${kind} ${place}`;
		const ms = slot(1 + pass);
		if (ms === UNTIMED) {
			whole = false;
			continue;
		}
		parts.push({ name, ms });
		parted += ms;
	}
	// The passes after those timed one by one share one span, so the timed passes keep their own
	// time and the rest have a part that names no step.
	if (passes > GPU_TIMED_PASSES) {
		const later = records.later[r] ?? UNTIMED;
		if (later === UNTIMED) whole = false;
		else {
			parts.push({ name: 'later passes', ms: later });
			parted += later;
		}
	}
	if (passes > 1 && whole)
		parts.push({ name: 'between passes', ms: Math.max(0, (records.busy[r] ?? 0) - parted) });
	return parts;
}

/**
 * The parts of the GPU records' frames by name and their percentiles, in the order the frames run
 * them. Null without GPU records.
 */
export function gpuPassStats(records: RingRecords): GpuPassStats[] | null {
	if (records.busy.length === 0) return null;
	const parts = new Map<string, number[]>();
	records.busy.forEach((_, r) => {
		for (const part of frameParts(records, r)) {
			const values = parts.get(part.name);
			if (values) values.push(part.ms);
			else parts.set(part.name, [part.ms]);
		}
	});
	return Array.from(parts, ([name, values]) => ({ name, ms: percentiles(values) }));
}

/** One frame's CPU time on each engine thread, by phase. */
function frameThreads(
	records: readonly RingRecords[],
	threads: ReadonlyMap<string, readonly number[]>,
	frame: number,
): SlowFrameThread[] {
	const out: SlowFrameThread[] = [];
	for (const [name, roles] of threads) {
		let busyMs = 0;
		const phases = PHASE_NAMES.map((phase) => ({ name: phase, ms: 0 }));
		let found = false;
		for (const role of roles) {
			const ring = records[role] ?? NO_RECORDS;
			const at = ring.frames.indexOf(frame);
			if (at < 0) continue;
			found = true;
			busyMs += ring.busy[at] ?? 0;
			phases.forEach((entry, p) => {
				entry.ms += ring.phases[p]?.[at] ?? 0;
			});
		}
		if (!found) continue;
		out.push({ name, busyMs, phases: phases.filter((entry) => entry.ms > 0) });
	}
	return out;
}

/**
 * The frames whose interval broke a threshold, each with its own GPU parts, so a page names the
 * pass that stalled rather than an average over frames. With the timer set to time every frame, the
 * parts belong to the frame that broke the threshold. A frame that the timer did not time keeps a
 * null `gpuMs`.
 */
export function slowFrames(
	records: readonly RingRecords[],
	thresholdMs: number,
	threads: ReadonlyMap<string, readonly number[]>,
): SlowFrame[] {
	const render = records[Role.Render] ?? NO_RECORDS;
	const gpu = records[Role.Gpu] ?? NO_RECORDS;
	const gpuAt = new Map(gpu.frames.map((frame, i) => [frame, i]));
	const slow: SlowFrame[] = [];
	/** The interval of a neighbouring frame, or null where none ended or the frame rested. */
	const neighbour = (i: number) => {
		const ms = render.intervals[i];
		return ms !== undefined && ms > 0 ? ms : null;
	};
	let atMs = 0;
	render.frames.forEach((frame, i) => {
		const intervalMs = render.intervals[i] ?? 0;
		atMs += intervalMs;
		if (!(intervalMs > thresholdMs)) return;
		const at = gpuAt.get(frame);
		slow.push({
			frame,
			atMs,
			intervalMs,
			beforeMs: neighbour(i - 1),
			afterMs: neighbour(i + 1),
			first: i === 0,
			gpuMs: at === undefined ? null : (gpu.busy[at] ?? null),
			parts: at === undefined ? null : frameParts(gpu, at),
			threads: frameThreads(records, threads, frame),
		});
	});
	return slow;
}

/**
 * The step between the GPU's timestamps, from the per-frame steps that its records hold: their
 * greatest common divisor, which is the divisor of every offset that the timer read back. Null when
 * the timestamps look exact, or where the timer recorded no step.
 */
export function timerStep(ticksNs: readonly number[] | undefined): number | null {
	return ticksNs ? stepMs(commonStep(ticksNs)) : null;
}

interface MemoryMeasurement {
	bytes: number;
	breakdown: { bytes: number; attribution: { url?: string; scope?: string }[] }[];
}

type MeasureMemory = () => Promise<MemoryMeasurement>;

/** Time from one heap sample's arrival to the request for the next. */
const HEAP_SAMPLE_GAP_MS = 5000;

/**
 * Samples the JavaScript heap of the page and its workers, where the browser offers a measurement
 * that covers workers (Chrome, on a cross-origin isolated page). Chrome answers when every worker
 * has run the measurement as a task, or after a minute. Each sample goes through
 * `measureWithEveryThread`, so idle job workers run it between frame jobs. A run too short for a
 * sample reports the page's own heap, where the browser offers that.
 */
export class HeapSampler {
	private readonly samples: MemoryStats['jsHeapSamples'] = [];
	private last: MemoryMeasurement | undefined;
	private running = false;
	private supported = false;
	private failure: string | null = null;

	start(): void {
		const measure = (performance as { measureUserAgentSpecificMemory?: MeasureMemory })
			.measureUserAgentSpecificMemory;
		// The browser offers the measurement only on a cross-origin isolated page.
		if (!measure) return;
		this.supported = true;
		this.running = true;
		const started = performance.now();
		const sample = async () => {
			while (this.running) {
				const result = await measureWithEveryThread(() => measure.call(performance));
				if (!this.running) return;
				this.last = result;
				this.samples.push({ atSeconds: (performance.now() - started) / 1000, bytes: result.bytes });
				await new Promise((resolve) => setTimeout(resolve, HEAP_SAMPLE_GAP_MS));
			}
		};
		sample().catch((error: unknown) => {
			this.running = false;
			const reason = messageOf(error);
			this.failure = `the browser refused the measurement: ${reason}`;
		});
	}

	stop(): Pick<MemoryStats, 'jsHeap' | 'jsHeapSamples' | 'jsHeapNote'> {
		this.running = false;
		if (!this.last)
			return {
				jsHeap: pageHeap(),
				jsHeapSamples: this.samples,
				jsHeapNote:
					this.failure ??
					(this.supported
						? 'no measurement of the workers finished during the run; each takes about a minute'
						: 'this browser does not measure the heap of workers'),
			};
		const byScope: Record<string, number> = {};
		for (const entry of this.last.breakdown) {
			const where = entry.attribution[0];
			const name = where ? `${where.scope ?? 'unknown'} ${where.url ?? ''}`.trim() : 'shared';
			byScope[name] = (byScope[name] ?? 0) + entry.bytes;
		}
		return {
			jsHeap: { bytes: this.last.bytes, byScope },
			jsHeapSamples: this.samples,
			jsHeapNote: null,
		};
	}
}

/** The page's own heap, in browsers that report it (Chrome). */
function pageHeap(): MemoryStats['jsHeap'] {
	const memory = (performance as { memory?: { usedJSHeapSize: number } }).memory;
	return memory
		? { bytes: memory.usedJSHeapSize, byScope: { Window: memory.usedJSHeapSize } }
		: null;
}

/** Bytes of WebAssembly the page downloaded, from the browser's resource timing entries. */
export function wasmDownloadBytes(): number | null {
	let bytes = 0;
	for (const entry of performance.getEntriesByType('resource') as PerformanceResourceTiming[]) {
		if (new URL(entry.name).pathname.endsWith('.wasm')) bytes += entry.encodedBodySize;
	}
	return bytes > 0 ? bytes : null;
}
