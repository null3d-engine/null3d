// Frame figures for the stats overlay and `debug.frameStats`: means per frame over windows of about
// half a second of presented frames, read from the rings of the metrics buffer, and the memory
// figures that the engine's threads publish in its header. Reading takes in only the records written
// since the last read. A window keeps one record for each GPU pass the first time it times that pass,
// and allocates nothing else, so a sketch may read every frame. The figures live in a typed array,
// and the published object's properties read them, because a fraction stored in an object property
// is a new heap object in some browsers.

import type { QualityPreset } from '../quality/presets';
import { stepMs } from '../shared/gpu-clock';
import { passStepName, scopePlace } from '../shared/gpu-scope';
import { MEMORY_AREA_COUNT, MEMORY_AREA_VALUES } from '../shared/memory-area';
import {
	Counter,
	GpuCounter,
	memoryAreaFigures,
	memoryFigures,
	PHASE_NAMES,
	type PhaseName,
	RingSums,
	Role,
	SUM_BUSY_MS,
	SUM_COUNTERS,
	SUM_INTERVAL_MS,
	SUM_PHASES,
	SUM_RECORDS,
} from '../shared/metrics';
import type { Tier } from '../shared/tier';

/**
 * One thread's CPU time per frame, in `FrameStats.threads`.
 *
 * @category api/stats
 */
export interface FrameStatsThread {
	/**
	 * The thread, named as `engine.measure` names it: `main`, `sketch-worker`, `render-worker`,
	 * `job-0` and so on.
	 */
	readonly name: string;
	/** Mean CPU time per frame on this thread, in milliseconds. */
	readonly busyMs: number;
	/** Mean CPU time per frame of each phase, in milliseconds: 0 for a phase that runs elsewhere. */
	readonly phases: Readonly<Record<PhaseName, number>>;
}

/**
 * The GPU time per frame of one step of the frame, as the stats overlay shows it and
 * `debug.frameStats` returns it.
 *
 * @category api/stats
 */
export interface FrameStatsStep {
	/** The step's name: what the pass draws for, such as `shadow cascade 0` or `opaque`, or a sketch pass's own name. */
	readonly name: string;
	/**
	 * The step's GPU time per frame in milliseconds, over the frames the GPU timed that recorded
	 * the step. A step that some frames leave out, such as a reflection that draws every other
	 * frame, reports the time of the frames that draw it.
	 */
	readonly ms: number;
	/**
	 * @internal The render pass that the step draws into, or 0 for a step of the engine's own. A
	 * feature's scope names its passes by this place.
	 */
	readonly place: number;
}

/**
 * Figures of the running engine, as `debug.frameStats()` returns them and the stats overlay shows
 * them. Each figure per frame is a mean over the frames of the last window: about half a second of
 * presented frames. The figures change when a window ends, and stay the same while the engine
 * presents no frames.
 *
 * @category api/stats
 */
export interface FrameStats {
	/** Frames that the engine presented in the window, or 0 before the first window ended. */
	readonly frames: number;
	/** The window's length in seconds. */
	readonly seconds: number;
	/** Frames per second that the engine presented. */
	readonly presentedFps: number;
	/**
	 * Frames per second that the GPU finished. Below `presentedFps`, frames queue on the GPU, and
	 * the display shows fewer than the presented rate suggests.
	 */
	readonly completedFps: number;
	/**
	 * Frames of the window whose scene update did not run to its end: the sketch's own code, or a
	 * core call in a frame, threw. The frames still present, so the rates hide it; the stats overlay
	 * shows this figure as a warning line while it is nonzero.
	 */
	readonly updateErrors: number;
	/** Mean CPU time per frame of the busiest thread, in milliseconds. */
	readonly cpuMs: number;
	/** CPU time per frame of each engine thread. */
	readonly threads: readonly FrameStatsThread[];
	/**
	 * Mean GPU time per frame, in milliseconds, from the GPU's timer queries on one frame in eleven:
	 * the latest pass end less the earliest pass begin. A tile GPU overlaps the passes, so a sum of
	 * their own times would count the overlap again. Null where the GPU path has no timer queries,
	 * and until the first timed frame comes back. The window that has no timed frame keeps the
	 * figure of the window before it.
	 */
	readonly gpuMs: number | null;
	/**
	 * The step between the GPU's timestamps, in milliseconds, when the browser rounds them, or null
	 * when they look exact. It is the greatest common divisor of the offsets that the timer reads
	 * back, not a constant of the device. The window that has no timed frame keeps the figure of the
	 * window before it.
	 */
	readonly gpuStepMs: number | null;
	/**
	 * The GPU time per frame of each step of the frame that the GPU timed: the engine's own passes,
	 * by their step, and a sketch's pass by its place. A step's mean is per frame where it ran.
	 * `copies` comes first, then the passes the engine times one by one, in the order that the
	 * window first timed each, then any `later passes`. Each figure is what its pass adds to the
	 * frame, where a tile GPU overlaps the passes. The engine times one frame in eleven and each
	 * pass of it one by one, up to sixty-four passes. The passes after them share one figure, named
	 * `later passes`, which no scope names. A pass that the GPU left untimed stays out. A pass whose
	 * added time was 0 in every frame stays out too. The steps hold no `between passes`, so they
	 * leave out the gaps between passes and the start mark's own time, which `gpuMs` includes.
	 * Empty on WebGL2, which times the whole frame alone.
	 */
	readonly gpuSteps: readonly FrameStatsStep[];
	/** Mean draw calls per frame, over every pass. */
	readonly drawCalls: number;
	/**
	 * Mean triangles drawn per frame, over every pass: shadow maps and the depth prepass count as
	 * well as the passes that shade. Lines count none. Where the GPU culls on WebGPU, the count of
	 * their triangles comes back from the GPU on one frame in eleven, a few frames late.
	 */
	readonly triangles: number;
	/**
	 * Mean objects drawn per frame, over every pass: each draw counts its instances, so an object
	 * counts once in each pass that draws it, such as a shadow cascade, and each part of a mesh with
	 * several materials counts once. Where the GPU culls on WebGPU, the count of the objects that it
	 * culls comes back from the GPU on one frame in eleven, a few frames late.
	 */
	readonly objects: number;
	/** Mean bytes uploaded to the GPU per frame. */
	readonly uploadBytes: number;
	/** The GPU path the engine draws with. */
	readonly tier: Tier;
	/** The quality preset that the engine runs. */
	readonly preset: QualityPreset;
	/**
	 * The render scale of the newest frame: the share of the canvas's width and height that the
	 * scene draws at, from 0 to 1. Dynamic resolution moves it during play.
	 */
	readonly renderScale: number;
	/** The size of the engine's WebAssembly memory at the window's end, in bytes. */
	readonly wasmBytes: number;
	/**
	 * The places of the table of materials that materials hold at the window's end, as
	 * `engine.measure` gives them in `materials.used`: every live material, the engine's own among
	 * them, and each destroyed material that something still uses.
	 */
	readonly materials: number;
	/**
	 * The GPU bytes that every texture takes at the window's end, with the free layers of their
	 * texture arrays: `quality.textureMemory.bytes`.
	 */
	readonly textureBytes: number;
	/**
	 * The GPU bytes that textures may take: the quality setting `textureMemoryMiB` in bytes, or
	 * `Infinity` for no limit.
	 */
	readonly textureBudgetBytes: number;
	/** The largest mip levels that the texture memory budget dropped, over every texture. */
	readonly droppedLevels: number;
	/**
	 * The GPU bytes that every mesh takes at the window's end: the shared vertex and index buffers,
	 * which keep room to grow, and the texture of morph target deltas, as `geometry.memoryBytes`.
	 */
	readonly meshBytes: number;
	/**
	 * The GPU bytes of every texture that the engine holds at the window's end: the scene's
	 * textures, the render targets with their multisampled copies, the depth and shadow maps, the
	 * post effects' targets and the environment's maps. Each counts its mip levels, layers and
	 * samples as the GPU stores them. 0 until the thread that draws first publishes it.
	 */
	readonly gpuTextureBytes: number;
	/**
	 * The GPU bytes of every buffer that the engine holds at the window's end: vertices, indices,
	 * instance rows, uniforms, the culling and indirect draw buffers, upload staging and the
	 * readbacks of the GPU's timings. 0 until the thread that draws first publishes it.
	 */
	readonly gpuBufferBytes: number;
	/**
	 * The GPU bytes that meshes may take: the quality setting `geometryMemoryMiB` in bytes, or
	 * `Infinity` for no limit.
	 */
	readonly meshLimitBytes: number;
	/** The levels of detail that the geometry memory limit dropped, over every mesh. */
	readonly droppedMeshLevels: number;
	/**
	 * The GPU bytes that the shadow maps take at the window's end: the sun's cascades, and the atlas
	 * of the spot lights, the point lights and the hero object.
	 */
	readonly shadowBytes: number;
	/**
	 * The GPU bytes that shadow maps may take: the quality setting `shadowMemoryMiB` in bytes, or
	 * `Infinity` for no limit.
	 */
	readonly shadowLimitBytes: number;
	/** The pixels of the canvas's drawing buffer: its width times its height. */
	readonly pixels: number;
	/** The most pixels that it may have: the quality setting `maxPixels`, or `Infinity`. */
	readonly pixelLimit: number;
	/**
	 * The memory register's figures at the window's end: three numbers per area, in the order of
	 * `MEMORY_AREA_NAMES`, the bytes that each reserves, uses and has used at most. All zero in a
	 * production build, or where no page asked for a report.
	 */
	readonly memoryAreas: readonly number[];
}

/** Presented time that a window of frame figures covers, at least. */
export const STATS_WINDOW_MS = 500;

/** What frame figures read besides the rings, each when a window ends. */
export interface StatsSources {
	tier: Tier;
	/** The quality preset that the engine runs now. */
	preset(): QualityPreset;
	/** The render scale of the newest frame, in thousandths. */
	renderScaleThousandths(): number;
	/** The size of the engine's WebAssembly memory in bytes. */
	wasmBytes(): number;
	/** The places of the table of materials that materials hold. */
	materials(): number;
}

// Float64 slots of the published figures, in the order of `FIGURES`, then each thread's busy time
// and phases.
const FIGURES = [
	'frames',
	'seconds',
	'presentedFps',
	'completedFps',
	'cpuMs',
	'drawCalls',
	'triangles',
	'objects',
	'uploadBytes',
	'renderScale',
	'wasmBytes',
	'materials',
	'textureBytes',
	'textureBudgetBytes',
	'droppedLevels',
	'meshBytes',
	'gpuTextureBytes',
	'gpuBufferBytes',
	'meshLimitBytes',
	'droppedMeshLevels',
	'shadowBytes',
	'shadowLimitBytes',
	'pixels',
	'pixelLimit',
	'updateErrors',
] as const;
const FRAMES = 0;
const SECONDS = 1;
const PRESENTED_FPS = 2;
const COMPLETED_FPS = 3;
/** The count of failed updates, after the memory figures, which start at `MEMORY`. */
const UPDATE_ERRORS = FIGURES.length - 1;
const CPU_MS = 4;
const DRAW_CALLS = 5;
const TRIANGLES = 6;
const OBJECTS = 7;
const UPLOAD_BYTES = 8;
const RENDER_SCALE = 9;
const WASM_BYTES = 10;
const MATERIALS = 11;
/** The published memory figures that the overlay shows, the first ones of `MemoryFigure`. */
const MEMORY = 12;
/** GPU time per frame, or -1 before the first timed frame, which the property reads as null. */
const GPU_MS = FIGURES.length;
/** The step between the GPU's timestamps, or -1 where it has none or the times look exact. */
const GPU_STEP_MS = GPU_MS + 1;
const THREADS = GPU_STEP_MS + 1;
/** Slots of each thread: its busy time, then each phase's time. */
const THREAD_VALUES = 1 + PHASE_NAMES.length;

/**
 * Gives `target` a property for each name that reads the slot of `values` at `at` plus the name's
 * place. The properties are enumerable, so a copy of the object or its JSON holds the figures.
 */
function readFigures<T extends object>(
	target: T,
	names: readonly string[],
	values: Float64Array,
	at: number,
): T {
	names.forEach((name, k) => {
		Object.defineProperty(target, name, { enumerable: true, get: () => values[at + k] });
	});
	return target;
}

/** The figures as the window writes them. */
type Published = { -readonly [Key in keyof FrameStats]: FrameStats[Key] };

/** A ring's records per second: its count over its summed intervals, or 0 without time. */
function rate(sums: Float64Array): number {
	const ms = sums[SUM_INTERVAL_MS] as number;
	return ms > 0 ? ((sums[SUM_RECORDS] as number) * 1000) / ms : 0;
}

/** The mean per record of one of a ring's sums, or 0 without records. */
function mean(sums: Float64Array, index: number): number {
	const records = sums[SUM_RECORDS] as number;
	return records > 0 ? (sums[index] as number) / records : 0;
}

/** The mean of a drawn count, triangles or objects, over the records that knew it, or 0. */
function drawnMean(sums: Float64Array, counter: number): number {
	const records =
		(sums[SUM_RECORDS] as number) - (sums[SUM_COUNTERS + Counter.UncountedFigures] as number);
	return records > 0 ? (sums[SUM_COUNTERS + counter] as number) / records : 0;
}

/** The steps before the first window: none. */
const NO_STEPS: readonly FrameStatsStep[] = Object.freeze([]);

/**
 * The GPU time per frame of each pass that the GPU records timed one by one, named by the pass's
 * role over the frames that timed the pass, then of the passes after the timed ones. A pass that
 * the GPU left untimed stays out of the list.
 */
function gpuStepsOf(gpu: RingSums): readonly FrameStatsStep[] {
	const steps: FrameStatsStep[] = [];
	const copies = gpu.copiesRecords;
	if (copies > 0)
		steps.push({
			name: 'copies',
			ms: gpu.copiesSums / copies,
			place: 0,
		});
	for (const step of gpu.gpuSteps) {
		steps.push({
			name: passStepName(step.label, step.scope),
			ms: step.ms / step.count,
			place: scopePlace(step.scope),
		});
	}
	// The passes after those timed one by one share one span, which no scope names, so they keep a
	// figure apart from the timed passes' own. A window with a record that had them keeps them,
	// whatever the newest record drew.
	const later = gpu.laterRecords;
	if (later > 0) steps.push({ name: 'later passes', ms: gpu.laterSums / later, place: 0 });
	return Object.freeze(steps);
}

/**
 * Reads frame figures from a metrics buffer. Each `update` takes in the records written since the
 * last one; once the presented frames in them cover a window, it publishes the window's figures to
 * `stats` and starts the next window.
 */
export class FrameStatsWindow {
	/** The latest window's figures. The same object, updated in place. */
	readonly stats: FrameStats;
	private readonly published: Published;
	private readonly values: Float64Array;
	/** The sums of each ring that the figures read, by role. */
	private readonly rings: (RingSums | undefined)[] = [];
	private readonly render: RingSums;
	private readonly completion: RingSums;
	/** The GPU's timed frames, which the windows share until one holds a timed frame. */
	private readonly gpu: RingSums;
	/** The memory figures that the engine's threads publish and the overlay shows. */
	private readonly memory: Float64Array;
	/** The memory register's figures as of the last window's end. */
	private readonly areas: number[] = new Array<number>(MEMORY_AREA_COUNT * MEMORY_AREA_VALUES).fill(
		0,
	);
	/** The register's figures in the metrics buffer. */
	private readonly publishedAreas: Float64Array;
	/** The roles of each thread, in the order of `stats.threads`. */
	private readonly roles: readonly (readonly number[])[];

	/**
	 * `threads` names each engine thread with the roles it runs, as `engine.measure` names them.
	 * The figures cover the records written after this call.
	 */
	constructor(
		buffer: ArrayBufferLike,
		threads: Iterable<readonly [string, readonly number[]]>,
		private readonly sources: StatsSources,
	) {
		const list = [...threads];
		this.values = new Float64Array(THREADS + list.length * THREAD_VALUES);
		this.values[RENDER_SCALE] = sources.renderScaleThousandths() / 1000;
		this.values[GPU_MS] = -1;
		this.values[GPU_STEP_MS] = -1;
		// The sums keep each pass's time, which the overlay lists as the frame's steps.
		this.gpu = new RingSums(buffer, Role.Gpu, true, GpuCounter.Tick, true);
		// The overlay shows the memory figures up to the failed updates' slot; the texture kinds after
		// them are for `engine.measure` alone.
		this.memory = memoryFigures(buffer).subarray(0, UPDATE_ERRORS - MEMORY);
		this.publishedAreas = memoryAreaFigures(buffer);
		const ring = (role: number): RingSums => {
			let sums = this.rings[role];
			if (!sums) {
				sums = new RingSums(buffer, role, true);
				this.rings[role] = sums;
			}
			return sums;
		};
		this.render = ring(Role.Render);
		this.completion = ring(Role.Completion);
		for (const [, roles] of list) for (const role of roles) ring(role);
		this.roles = list.map(([, roles]) => roles);
		const values = this.values;
		const stats = readFigures({} as Published, FIGURES, values, 0);
		Object.defineProperty(stats, 'gpuMs', {
			enumerable: true,
			get: () => ((values[GPU_MS] as number) >= 0 ? values[GPU_MS] : null),
		});
		Object.defineProperty(stats, 'gpuStepMs', {
			enumerable: true,
			get: () => ((values[GPU_STEP_MS] as number) >= 0 ? values[GPU_STEP_MS] : null),
		});
		stats.threads = list.map(([name], k) => {
			const at = THREADS + k * THREAD_VALUES;
			const thread = readFigures({ name } as FrameStatsThread, ['busyMs'], values, at);
			return Object.assign(thread, {
				phases: readFigures({} as Record<PhaseName, number>, PHASE_NAMES, values, at + 1),
			});
		});
		stats.tier = sources.tier;
		stats.preset = sources.preset();
		stats.memoryAreas = this.areas;
		stats.gpuSteps = NO_STEPS;
		this.published = stats;
		this.stats = stats;
	}

	/** Takes in the new records, and publishes a window when one has ended. True when it did. */
	update(): boolean {
		const { rings } = this;
		// Loops by index, not by adding up the array's values: a loop over the values makes an
		// iterator object, and this runs in every frame.
		for (let k = 0; k < rings.length; k++) rings[k]?.add();
		this.gpu.add();
		const render = this.render.sums;
		if ((render[SUM_INTERVAL_MS] as number) < STATS_WINDOW_MS) return false;
		const { values } = this;
		values[FRAMES] = render[SUM_RECORDS] as number;
		values[SECONDS] = (render[SUM_INTERVAL_MS] as number) / 1000;
		values[PRESENTED_FPS] = rate(render);
		values[COMPLETED_FPS] = rate(this.completion.sums);
		values[DRAW_CALLS] = mean(render, SUM_COUNTERS + Counter.DrawCalls);
		values[TRIANGLES] = drawnMean(render, Counter.Triangles);
		values[OBJECTS] = drawnMean(render, Counter.DrawnObjects);
		values[UPLOAD_BYTES] = mean(render, SUM_COUNTERS + Counter.UploadBytes);
		values[RENDER_SCALE] = this.sources.renderScaleThousandths() / 1000;
		values[WASM_BYTES] = this.sources.wasmBytes();
		values[MATERIALS] = this.sources.materials();
		values.set(this.memory, MEMORY);
		const { areas, publishedAreas } = this;
		for (let k = 0; k < areas.length; k++) areas[k] = publishedAreas[k] as number;
		const gpu = this.gpu.sums;
		if ((gpu[SUM_RECORDS] as number) > 0) {
			values[GPU_MS] = mean(gpu, SUM_BUSY_MS);
			const step = stepMs(this.gpu.commonStep);
			values[GPU_STEP_MS] = step ?? -1;
			this.published.gpuSteps = gpuStepsOf(this.gpu);
			this.gpu.clear();
		}
		let busiest = 0;
		let updateErrors = 0;
		const { roles } = this;
		for (let k = 0; k < roles.length; k++) {
			const at = THREADS + k * THREAD_VALUES;
			values.fill(0, at, at + THREAD_VALUES);
			const threadRoles = roles[k] as readonly number[];
			for (let r = 0; r < threadRoles.length; r++) {
				const sums = (rings[threadRoles[r] as number] as RingSums).sums;
				updateErrors += sums[SUM_COUNTERS + Counter.UpdateErrors] as number;
				values[at] = (values[at] as number) + mean(sums, SUM_BUSY_MS);
				for (let p = 0; p < PHASE_NAMES.length; p++)
					values[at + 1 + p] = (values[at + 1 + p] as number) + mean(sums, SUM_PHASES + p);
			}
			busiest = Math.max(busiest, values[at] as number);
		}
		values[CPU_MS] = busiest;
		values[UPDATE_ERRORS] = updateErrors;
		this.published.preset = this.sources.preset();
		for (let k = 0; k < rings.length; k++) rings[k]?.clear();
		return true;
	}
}
