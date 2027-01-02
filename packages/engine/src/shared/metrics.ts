// Frame metrics. Each engine thread role writes one fixed-size record per frame into its own ring in
// the metrics buffer, and the page drains the rings while a measurement runs. Writing a record
// stores a few numbers and allocates nothing. In threaded mode the buffer is shared, like the
// control block, so no thread is interrupted to report its numbers.
//
// A record is written in place: the writer clears the record's sequence word, fills the fields,
// then stores the sequence number and the ring's written count. A reader keeps a record only when
// its sequence word holds the expected value before and after the fields are copied, so a record
// the writer overwrote meanwhile is counted as lost instead of read half-written.

import * as Counter from './counter';
import { gcd } from './gpu-clock';
import * as GpuCounter from './gpu-counter';
import { MEMORY_AREA_COUNT, MEMORY_AREA_VALUES } from './memory-area';
import * as MemoryFigure from './memory-figure';
import * as Phase from './phase';
import * as Role from './role';

// The numbered names of the metrics buffer: the rings, one per thread role (job worker k writes
// ring `Role.Job + k`), the CPU phases of a frame in the order they run, the counters of a frame
// record, what a GPU record's counter slots hold, and the memory figures in the header.
export { Counter, GpuCounter, MemoryFigure, Phase, Role };

/**
 * The thread each role runs on in an engine mode, keyed by thread name. The sketch runs in the
 * sketch worker unless the mode names the page's thread for it, as the single-threaded build does.
 */
export function threadRoles(mode: {
	latency: string;
	renderThread: string;
	jobWorkers: number;
	sketchThread?: string;
}): Map<string, number[]> {
	const threads = new Map<string, number[]>();
	const sketch =
		mode.latency === 'single' || mode.sketchThread === 'main' ? 'main' : 'sketch-worker';
	if (mode.renderThread === sketch) threads.set(sketch, [Role.Sketch, Role.Render]);
	else {
		threads.set(sketch, [Role.Sketch]);
		threads.set(mode.renderThread, [Role.Render]);
	}
	for (let k = 0; k < mode.jobWorkers; k++) threads.set(`job-${k}`, [Role.Job + k]);
	return threads;
}

/**
 * True where one of the engine's `threads`, each with the roles that it runs as `threadRoles` gives
 * them, runs both the sketch's step and the frame's draw.
 */
export function stepSharesDraw(threads: Iterable<readonly [string, readonly number[]]>): boolean {
	for (const [, roles] of threads)
		if (roles.includes(Role.Sketch) && roles.includes(Role.Render)) return true;
	return false;
}

export const PHASE_NAMES = [
	'update',
	'commands',
	'transforms',
	'batches',
	'cull',
	'record',
	'upload',
	'replay',
] as const;

/**
 * A step of a frame that `engine.measure` times. The `update` step is the sketch's own code, in all
 * of its callbacks, and the other steps are the engine's.
 *
 * @category api/debug
 */
export type PhaseName = (typeof PHASE_NAMES)[number];

export const COUNTER_NAMES = [
	'uploadBytes',
	'drawCalls',
	'dispatches',
	'rebuilds',
	'pipelines',
	'visibleEntries',
	'skippedDraws',
	'gpuObjects',
	'occludedEntries',
	'triangles',
	'drawnObjects',
	'uncountedFigures',
	'updateErrors',
	'loadOnly',
] as const;

export type CounterName = (typeof COUNTER_NAMES)[number];

/**
 * Passes that a GPU record times one by one. A GPU record holds the time, the role and the scope
 * of each of these passes, so a frame of this many passes or fewer has every pass timed and named.
 * The passes after them share one figure of their own, which no scope names, so a pass never reads
 * as another step's time.
 */
export const GPU_TIMED_PASSES = 64;

/** A GPU record's time for a part of the frame that the browser gave no timestamps for. */
export const UNTIMED = -1;

/** The ms by which a GPU timer's span may pass the wall time it fits in, for the clocks' rounding. */
const GPU_SPAN_SLACK_MS = 2;

/**
 * True when a frame's GPU time, `gpuMs`, fits in `wallMs`, the wall time from before the GPU could
 * begin the frame's work until the news that it had ended. A longer time cannot be the frame's, such
 * as a span from a timestamp that the GPU left from an earlier frame, so the timer counts that frame
 * as untimed.
 */
export function gpuTimeFits(gpuMs: number, wallMs: number): boolean {
	return gpuMs <= wallMs + GPU_SPAN_SLACK_MS;
}

/** Records each ring holds: several seconds of frames, far longer than the page waits between drains. */
export const RING_RECORDS = 1024;

/**
 * One frame in this many has its GPU time measured while the page measures. Timing costs the
 * thread that draws about as much as drawing a small scene, so the engine samples frames instead
 * of paying it every frame. The count is a prime above the longest interval of the work that
 * skips frames, such as the far shadow cascades' turns of up to 8 frames. So the sampled frames
 * step through each phase of that work, where a count that shares a factor with an interval
 * would time the same phase every time, and skip or always catch the frames that draw it.
 */
export const SAMPLED_EVERY = 11;

// 32-bit words of a record.
const SEQUENCE = 0;
const FRAME = 1;
const BUSY = 2;
const INTERVAL = 3;
const PHASES = 4;
const COUNTERS = PHASES + PHASE_NAMES.length;
/**
 * A GPU record's label of each pass that it times one by one, in the order of the timed passes. The
 * label says what the pass draws for, so a frame's parts name a pass rather than its position.
 */
const PASS_ROLES = COUNTERS + COUNTER_NAMES.length;
/** A GPU record's scope of each pass that it times one by one, in the same order as its label. */
const SCOPES = PASS_ROLES + GPU_TIMED_PASSES;
/**
 * A GPU record's time slots: 0 holds the copies before the frame's first pass, then one slot for
 * each pass that it times one by one.
 */
const SLOT_TIMES = SCOPES + GPU_TIMED_PASSES;
/**
 * The word of a GPU record that holds the time of the passes after those it times one by one. They
 * share one figure, so no scope claims another pass's time.
 */
const LATER = SLOT_TIMES + GPU_TIMED_PASSES + 1;
/** Words in a record of the GPU ring, which alone holds the pass slots. */
const GPU_RECORD_WORDS = LATER + 1;
/** Words in a record of every other ring: the CPU phases and the counters. */
const BASE_RECORD_WORDS = COUNTERS + COUNTER_NAMES.length;

// Int32 words of the header, then one written count per ring.
const CAPACITY = 0;
const RINGS = 1;
const MEASURING = 2;
/**
 * Int32 word of the readers of the frame figures, the stats overlay and a sketch's frame figures,
 * which also want what only they show: the counts of the draws that the GPU culls. Each such reader
 * counts in `MEASURING` too, so `MEASURING` above this word means that a measurement runs.
 */
const FIGURES = 3;
/** Float64 index of the epoch time, in ms, at which the first frame was presented. */
const FIRST_FRAME = 2;
/** Float64 index of the display's refresh rate in hertz, as the thread that draws measured it. */
const REFRESH_HZ = 3;
/** Float64 index of the epoch time, in ms, at which the GPU finished the first frame. */
const FIRST_FRAME_DONE = 4;
/** Float64 index of the epoch time, in ms, at which the first frame's pipelines started to build. */
const WARM_UP_START = 5;
/** Float64 index of the epoch time, in ms, at which the first frame's pipelines were all built. */
const WARM_UP_END = 6;
/** Float64 index of the number of pipelines that the first frame built. */
const FIRST_FRAME_PIPELINES = 7;
/** Float64 index of the time, in ms, that the thread that draws spent on the first frame's draw. */
const FIRST_DRAW = 8;
/**
 * Float64 index of the first of the memory figures that the engine's threads publish while any
 * reader samples, in the order of `MemoryFigure`.
 */
const MEMORY = 9;
/**
 * Float64 index of the first of the memory register's figures that the sketch thread publishes:
 * the bytes each area reserves, uses and has used at most.
 */
const MEMORY_AREAS = MEMORY + MemoryFigure.Count;
const AREA_VALUES = MEMORY_AREA_COUNT * MEMORY_AREA_VALUES;
/**
 * Float64 index of the epoch time, in ms, at which the sketch's setup function started, or 0
 * before it: the page reads it to tell a scene that is still growing from one that has stopped.
 */
const SETUP_START = MEMORY_AREAS + AREA_VALUES;
/** Float64 index of the time, in ms, that the sketch's setup function took, or 0 until it ends. */
const SETUP_MS = SETUP_START + 1;
/**
 * Float64 index of the epoch time, in ms, at which every texture load of the setup had decoded or
 * failed, or 0 before that.
 */
const TEXTURES_DECODED = SETUP_MS + 1;
/**
 * Float64 index of the epoch time, in ms, at which the GPU held every texture that the first frame
 * waits for, or 0 before that.
 */
const UPLOAD_DONE = TEXTURES_DECODED + 1;
/**
 * Float64 index of the epoch time, in ms, at which every texture of the scene held its texels on
 * the GPU, or 0 before that.
 */
const TEXTURES_RESIDENT = UPLOAD_DONE + 1;

/**
 * The steps of the start of the thread that draws, in the order that the header keeps their epoch
 * times, in ms:
 *
 * - `request`: the page's message after the probe arrived, and the thread started the downloads of
 *   its renderers and shader files, and on WebGPU the request for its device.
 * - `adapter`: its WebGPU adapter arrived.
 * - `device`: its WebGPU device arrived.
 * - `shaders`: the shader file of its device arrived.
 * - `init`: the core and the thread's setup arrived from the page.
 * - `renderer`: its first renderer was built, so its frame loop could start.
 */
export const DRAWING_STEPS = [
	'request',
	'adapter',
	'device',
	'shaders',
	'init',
	'renderer',
] as const;

export type DrawingStep = (typeof DRAWING_STEPS)[number];

/**
 * Float64 index of the epoch time, in ms, at which the latest calibration began to
 * measure, or 0 before the first. That is when its wait for the scene ends: once the scene has
 * settled, or once the wait's time limit passes. A calibration can end there for a scene that still
 * loads, and then measures nothing.
 */
const CHECK_MEASURES = TEXTURES_RESIDENT + 1;
/** Float64 index of the epoch time of the first step of the start of the thread that draws. */
const DRAWING_START = CHECK_MEASURES + 1;
/**
 * Float64 index of the report delay, in ms: the time from the submit of work that asks the GPU for
 * nothing to the thread that draws learning that it is finished, or 0 before the thread measured
 * it. Every GPU delay that the engine reads holds it, however little the frame asks of the GPU.
 */
const REPORT_MS = DRAWING_START + DRAWING_STEPS.length;
/**
 * Float64 index of the number of draws that the first frame skipped because their pipelines were
 * still building.
 */
const FIRST_FRAME_SKIPPED = REPORT_MS + 1;
/**
 * Int32 word of the readers that want the GPU's frame times alone, such as the watch for lasting
 * headroom: the GPU timer runs for them, while the other costly figures stay off.
 */
const GPU_TIMES = 2 * (FIRST_FRAME_SKIPPED + 1);
/**
 * Int32 word of the readers that want the GPU timer on every frame, such as a calibration's round,
 * whose short window would hold too few of the sampled frames.
 */
const GPU_EVERY = GPU_TIMES + 1;
const HEADER_WORDS = GPU_TIMES + 2;
const WRITTEN = HEADER_WORDS;

/** The words in one record of each ring: the GPU ring's hold the pass slots, the others do not. */
function recordWords(ring: number): number {
	return ring === Role.Gpu ? GPU_RECORD_WORDS : BASE_RECORD_WORDS;
}

/** The first word of each ring, and the words in one record of it. */
function ringLayout(
	rings: number,
	capacity: number,
): { readonly starts: Int32Array; readonly strides: Int32Array; readonly words: number } {
	const starts = new Int32Array(rings);
	const strides = new Int32Array(rings);
	// The rings begin after the header and the written counts, on a whole number of float pairs.
	let at = Math.ceil((HEADER_WORDS + rings) / 2) * 2;
	for (let ring = 0; ring < rings; ring++) {
		const stride = recordWords(ring);
		starts[ring] = at;
		strides[ring] = stride;
		at += capacity * stride;
	}
	return { starts, strides, words: at };
}

/** A metrics buffer with rings for the sketch, render and GPU roles and each job worker. */
export function createMetricsBuffer(
	shared: boolean,
	jobWorkers: number,
	capacity = RING_RECORDS,
): ArrayBufferLike {
	const rings = Role.Job + jobWorkers;
	const bytes = ringLayout(rings, capacity).words * 4;
	const buffer = shared ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes);
	const header = new Int32Array(buffer, 0, HEADER_WORDS);
	header[CAPACITY] = capacity;
	header[RINGS] = rings;
	return buffer;
}

class MetricsViews {
	readonly header: Int32Array;
	readonly times: Float64Array;
	readonly words: Uint32Array;
	readonly floats: Float32Array;
	readonly capacity: number;
	readonly rings: number;
	/** The first word of each ring and the words in one record of it. */
	readonly starts: Int32Array;
	readonly strides: Int32Array;

	constructor(buffer: ArrayBufferLike) {
		this.header = new Int32Array(buffer);
		this.times = new Float64Array(buffer, 0, HEADER_WORDS / 2);
		this.words = new Uint32Array(buffer);
		this.floats = new Float32Array(buffer);
		this.capacity = this.header[CAPACITY] as number;
		this.rings = this.header[RINGS] as number;
		const layout = ringLayout(this.rings, this.capacity);
		this.starts = layout.starts;
		this.strides = layout.strides;
	}

	/** First word of the record with this sequence number in a ring. */
	record(ring: number, sequence: number): number {
		return (
			(this.starts[ring] as number) + (sequence % this.capacity) * (this.strides[ring] as number)
		);
	}

	/**
	 * True when the record at word `at` is the whole record with this sequence number: finished, and
	 * not being written again.
	 */
	holds(at: number, sequence: number): boolean {
		return Atomics.load(this.words, at + SEQUENCE) === sequence + 1;
	}
}

/**
 * Turns the costly figures on or off for one reader of the frame figures, the stats overlay or a
 * sketch's frame figures: GPU time from timer queries, the counts of the draws that the GPU culls,
 * and the memory figures that the engine's threads publish. Readers count, so the engine samples
 * while any reader wants it. A measurement samples GPU time and the memory figures alone.
 */
export function sampleFrames(buffer: ArrayBufferLike, on: boolean): void {
	const header = new Int32Array(buffer, 0, HEADER_WORDS);
	sample(header, MEASURING, on);
	sample(header, FIGURES, on);
}

/**
 * Turns the GPU's frame times on or off for one reader that wants them alone. With `everyFrame`,
 * the timer times every frame while the reader wants it, not one in `SAMPLED_EVERY`.
 */
export function sampleGpuTimes(buffer: ArrayBufferLike, on: boolean, everyFrame = false): void {
	const header = new Int32Array(buffer, 0, HEADER_WORDS);
	sample(header, GPU_TIMES, on);
	if (everyFrame) sample(header, GPU_EVERY, on);
}

/**
 * The most of a frame budget, in percent, that the report delay may take from each frame's delay. A
 * measure that a busy thread lengthened would show the GPU room that it lacks; this bounds the
 * error.
 */
export const REPORT_BUDGET_PERCENT = 10;

/** The report delay that readers take from each frame's delay, for a frame budget of `budgetMs`. */
export function reportWithin(reportMs: number, budgetMs: number): number {
	const most = (budgetMs * REPORT_BUDGET_PERCENT) / 100;
	return reportMs < most ? reportMs : most;
}

/**
 * The GPU delay of a window's sums, in ms in all: their busy time less the report delay of each
 * frame, within its share of the frame budget of `budgetMs`, at least 0. That leaves the time the
 * frames waited for the GPU.
 */
export function gpuDelaySumMs(sums: Float64Array, reportMs: number, budgetMs: number): number {
	const report = reportWithin(reportMs, budgetMs);
	const delay = (sums[SUM_BUSY_MS] as number) - (sums[SUM_RECORDS] as number) * report;
	return delay > 0 ? delay : 0;
}

/** Adds a reader to one of the header's counts of readers, or takes one away. */
function sample(header: Int32Array, word: number, on: boolean): void {
	if (on) Atomics.add(header, word, 1);
	else Atomics.sub(header, word, 1);
}

/**
 * A view of the memory figures that the engine's threads publish, in the order of `MemoryFigure`,
 * for code on any thread. Each is 0 before its thread first published it.
 */
export function memoryFigures(buffer: ArrayBufferLike): Float64Array {
	return new Float64Array(buffer, MEMORY * 8, MemoryFigure.Count);
}

/**
 * A view of the memory register's figures, which the sketch thread publishes: three numbers per
 * area, in the order of `MEMORY_AREA_NAMES`. Each area's numbers are the bytes that it reserves,
 * uses and has used at most, and all are 0 until the page asks for a report.
 */
export function memoryAreaFigures(buffer: ArrayBufferLike): Float64Array {
	return new Float64Array(buffer, MEMORY_AREAS * 8, AREA_VALUES);
}

/**
 * The epoch times of the steps of the start of the thread that draws, in the order of
 * `DRAWING_STEPS`. The thread notes its first steps before the page has handed it the metrics
 * buffer, and writes them there once it has it. Each step keeps its first time, so the renderer that
 * a GPU loss replaces moves no step.
 */
export class DrawingSteps {
	private readonly times = new Float64Array(DRAWING_STEPS.length);
	private header: Float64Array | undefined;

	/** Notes the time of `step`, once. */
	mark(step: DrawingStep): void {
		const k = DRAWING_STEPS.indexOf(step);
		if (this.times[k] !== 0) return;
		const now = performance.timeOrigin + performance.now();
		this.times[k] = now;
		if (this.header) this.header[DRAWING_START + k] = now;
	}

	/**
	 * Writes the times noted so far into `header`, the metrics buffer's header as `headerTimes`
	 * gives it, and each later one as it comes.
	 */
	publish(header: Float64Array): void {
		this.header = header;
		header.set(this.times, DRAWING_START);
	}
}

/** The header of the metrics buffer `buffer`, as 64-bit floats. */
export function headerTimes(buffer: ArrayBufferLike): Float64Array {
	return new Float64Array(buffer, 0, HEADER_WORDS / 2);
}

/** The display's refresh rate in hertz, as the thread that draws measured it, or 0 before then. */
export function refreshRate(buffer: ArrayBufferLike): number {
	return new Float64Array(buffer, 0, HEADER_WORDS / 2)[REFRESH_HZ] as number;
}

/**
 * Records that a calibration begins to measure, at the end of its wait for the
 * scene: once the scene has settled, or once the wait's time limit passes. A test page waits for
 * it, to act while the check measures.
 */
export function markCheckMeasures(buffer: ArrayBufferLike): void {
	new Float64Array(buffer, 0, HEADER_WORDS / 2)[CHECK_MEASURES] =
		performance.timeOrigin + performance.now();
}

/** The epoch time at which the latest calibration began to measure, or 0 before. */
export function checkMeasuresAt(buffer: ArrayBufferLike): number {
	return new Float64Array(buffer, 0, HEADER_WORDS / 2)[CHECK_MEASURES] as number;
}

/** Writes one role's records. Only one thread writes a given ring. */
export class FrameRecorder {
	private readonly views: MetricsViews;
	private sequence: number;
	private at = -1;
	/** This recorder's publishes of the scene's memory figures. */
	private memoryPublishes = 0;
	/** This recorder's publishes of the GPU backend's memory. */
	private gpuPublishes = 0;

	constructor(
		buffer: ArrayBufferLike,
		readonly ring: number,
	) {
		this.views = new MetricsViews(buffer);
		if (ring >= this.views.rings) throw new Error(`the metrics buffer has no ring ${ring}`);
		this.sequence = Atomics.load(this.views.header, WRITTEN + ring);
	}

	/**
	 * True while any reader samples, such as a measurement or the stats overlay. Costly timing, such
	 * as GPU queries, runs only then.
	 */
	get measuring(): boolean {
		return Atomics.load(this.views.header, MEASURING) !== 0;
	}

	/** True while any reader samples, or a reader wants the GPU's frame times alone. */
	get timesGpu(): boolean {
		const { header } = this.views;
		return Atomics.load(header, MEASURING) !== 0 || Atomics.load(header, GPU_TIMES) !== 0;
	}

	/** True while a reader wants the GPU timer on every frame. */
	get timesEveryFrame(): boolean {
		return Atomics.load(this.views.header, GPU_EVERY) !== 0;
	}

	/**
	 * True when the GPU timer times the drawn frame whose count from 0 is `drawn`: while a reader
	 * wants GPU times, every frame where a reader asks for every one, else one in `every`.
	 */
	timesFrame(drawn: number, every: number): boolean {
		return this.timesGpu && drawn % (this.timesEveryFrame ? 1 : every) === 0;
	}

	/**
	 * True while the stats overlay or a sketch's frame figures read the figures that only they show:
	 * the counts of the draws that the GPU culls.
	 */
	get figures(): boolean {
		return Atomics.load(this.views.header, FIGURES) !== 0;
	}

	/**
	 * True while `engine.measure` runs: more readers sample than the stats overlay and a sketch's
	 * frame figures. The measurement reads the memory figures at its end, so they must be the
	 * newest frame's.
	 */
	get measurement(): boolean {
		const { header } = this.views;
		return Atomics.load(header, MEASURING) > Atomics.load(header, FIGURES);
	}

	/** Starts the record of a frame, with every time and counter at zero. */
	begin(frame: number): void {
		const { words, floats } = this.views;
		const at = this.views.record(this.ring, this.sequence);
		Atomics.store(words, at + SEQUENCE, 0);
		words[at + FRAME] = frame;
		floats.fill(0, at + BUSY, at + (this.views.strides[this.ring] as number));
		this.at = at;
	}

	addPhase(phase: number, ms: number): void {
		const { floats } = this.views;
		const at = this.at + PHASES + phase;
		floats[at] = (floats[at] as number) + ms;
	}

	/**
	 * The record's float view and the place of a phase's time in the record being written. A frame
	 * ends eight phases, and a time handed to a call can cost an allocation that the allocation
	 * check counts, so the caller that ends a phase adds it here instead.
	 */
	phaseFloats(): Float32Array {
		return this.views.floats;
	}

	/** The float index of a phase's time in the record being written. */
	phaseIndex(phase: number): number {
		return this.at + PHASES + phase;
	}

	count(counter: number, value: number): void {
		this.views.words[this.at + COUNTERS + counter] = value;
	}

	/**
	 * A GPU record's pass count, and which of its passes are render passes: one bit each, in two
	 * words for passes 0 to 31 and 32 to 63.
	 */
	gpuPasses(passes: number, renderPasses: number, renderPassesHigh = 0): void {
		const { words } = this.views;
		words[this.at + COUNTERS + GpuCounter.Passes] = passes;
		words[this.at + COUNTERS + GpuCounter.RenderPasses] = renderPasses;
		words[this.at + COUNTERS + GpuCounter.RenderPassesHigh] = renderPassesHigh;
	}

	/** A GPU record's step between its frame's timestamps, in nanoseconds, or 0 when it has none. */
	gpuTick(ns: number): void {
		this.views.words[this.at + COUNTERS + GpuCounter.Tick] = ns;
	}

	/** A GPU record's time in one slot: 0 for the copies before the first pass, then one per pass. */
	gpuTime(slot: number, ms: number): void {
		this.views.floats[this.at + SLOT_TIMES + slot] = ms;
	}

	/** A GPU record's time of the passes after those that it times one by one, or `UNTIMED`. */
	gpuLater(ms: number): void {
		this.views.floats[this.at + LATER] = ms;
	}

	/** A GPU record's label of the pass in one slot, from 0 for the first pass after the copies. */
	gpuPassRole(slot: number, label: number): void {
		this.views.words[this.at + PASS_ROLES + slot] = label;
	}

	/**
	 * The scope of a GPU record's pass: a code from the engine that names the step that the pass
	 * records, or 0 where no scope names it.
	 */
	gpuScope(pass: number, id: number): void {
		this.views.words[this.at + SCOPES + pass] = id;
	}

	/** Time since the previous presented frame, recorded by the thread that presents. */
	interval(ms: number): void {
		this.views.floats[this.at + INTERVAL] = ms;
	}

	/** Finishes the record with the frame's total busy time on this thread. */
	commit(busyMs: number): void {
		this.views.floats[this.at + BUSY] = busyMs;
		this.finish();
	}

	/**
	 * Finishes the record with the frame's busy time in whole microseconds. A caller that the
	 * browser does not inline this into passes a small integer, where a fraction would make a number
	 * object at each call.
	 */
	commitMicros(busyUs: number): void {
		this.views.floats[this.at + BUSY] = busyUs / 1000;
		this.finish();
	}

	private finish(): void {
		const { header, words } = this.views;
		this.sequence++;
		Atomics.store(words, this.at + SEQUENCE, this.sequence);
		Atomics.store(header, WRITTEN + this.ring, this.sequence);
	}

	/** Records when the GPU finished the first frame, as epoch milliseconds, once per engine. */
	markFirstFrameDone(): void {
		const { times } = this.views;
		if (times[FIRST_FRAME_DONE] === 0)
			times[FIRST_FRAME_DONE] = performance.timeOrigin + performance.now();
	}

	/** Records the display's refresh rate, which the thread that draws measures. */
	setRefreshHz(hz: number): void {
		this.views.times[REFRESH_HZ] = hz;
	}

	/** The report delay in ms that the thread that draws published, or 0 before it measured one. */
	get reportMs(): number {
		return this.views.times[REPORT_MS] as number;
	}

	/** Records the report delay, in ms, which the thread that draws measures. */
	setReportMs(ms: number): void {
		this.views.times[REPORT_MS] = ms;
	}

	/** Publishes a memory figure by its `MemoryFigure` place, for the frame figures on any thread. */
	publishMemory(figure: number, value: number): void {
		this.views.times[MEMORY + figure] = value;
	}

	/**
	 * Publishes the memory register's figures, three numbers for each area, from `from` on.
	 */
	publishMemoryRegister(values: ArrayLike<number>, from = 0): void {
		const { times } = this.views;
		for (let k = 0; k < AREA_VALUES; k++) times[MEMORY_AREAS + k] = values[from + k] as number;
	}

	/**
	 * Publishes the GPU memory that the backend holds: its texture bytes, then its buffer bytes, as
	 * `GpuMemory.bytes` keeps them. A copy between typed arrays boxes no fraction.
	 */
	publishGpuMemory(bytes: Float64Array): void {
		const { times } = this.views;
		times.set(bytes, MEMORY + MemoryFigure.GpuTextureBytes);
		times[MEMORY + MemoryFigure.GpuPublishes] = ++this.gpuPublishes;
	}

	/**
	 * Counts a publish of the scene's memory figures, once they are all written, so that a reader
	 * can tell that a frame published them.
	 */
	countMemoryPublish(): void {
		this.views.times[MEMORY + MemoryFigure.Publishes] = ++this.memoryPublishes;
	}

	/**
	 * Records when the first frame reached the screen, as epoch milliseconds, once per engine, with
	 * `pipelines`, the distinct pipelines that the device built up to and including that frame. It
	 * also records how long the frame's draw took, which holds the compiles that the first draw
	 * waited for, and the draws that the frame's record counts as skipped.
	 */
	markFirstFrame(drawMs: number, pipelines: number): void {
		const { times } = this.views;
		if (times[FIRST_FRAME] !== 0) return;
		times[FIRST_FRAME] = performance.timeOrigin + performance.now();
		times[FIRST_FRAME_PIPELINES] = pipelines;
		times[FIRST_DRAW] = drawMs;
		times[FIRST_FRAME_SKIPPED] = this.views.words[
			this.at + COUNTERS + Counter.SkippedDraws
		] as number;
	}

	/**
	 * True once the GPU has finished the first frame, as the thread that draws records it. It reads
	 * the time without returning it, so a check in each frame allocates nothing.
	 */
	get firstFrameDone(): boolean {
		return (this.views.times[FIRST_FRAME_DONE] as number) > 0;
	}

	/**
	 * Records, once per engine, when the sketch's setup function started, as epoch milliseconds, so
	 * the page can time a scene that is still growing. `at` is that moment on this thread's
	 * `performance.now()` clock.
	 */
	markSetupStart(at = performance.now()): void {
		const { times } = this.views;
		if (times[SETUP_START] === 0) times[SETUP_START] = performance.timeOrigin + at;
	}

	/**
	 * Records, once per engine, how long the sketch's setup function took, in milliseconds. A
	 * finished setup records a value even when its call took no measurable time, which the readers
	 * would otherwise take for one still running.
	 */
	markSetupDone(ms: number): void {
		const { times } = this.views;
		if (times[SETUP_MS] === 0) times[SETUP_MS] = ms > 0 ? ms : Number.EPSILON;
	}

	/**
	 * Records, once per engine, when the first frame's pipelines started to build and when none was
	 * building any longer, as epoch milliseconds. The thread that draws calls it each time it
	 * checks the first frame, until that frame draws.
	 */
	markWarmUp(building: boolean): void {
		const { times } = this.views;
		const now = performance.timeOrigin + performance.now();
		if (times[WARM_UP_START] === 0) times[WARM_UP_START] = now;
		if (!building && times[WARM_UP_END] === 0) times[WARM_UP_END] = now;
	}

	/**
	 * Records, once per engine, when every texture load of the first view's residency group that the
	 * setup started had decoded or failed. `at` is that moment on this thread's `performance.now()`
	 * clock; the header keeps it as epoch milliseconds, as it keeps its other times.
	 */
	markTexturesDecoded(at: number): void {
		const { times } = this.views;
		if (times[TEXTURES_DECODED] === 0) times[TEXTURES_DECODED] = performance.timeOrigin + at;
	}

	/**
	 * Records, once per engine, when the GPU held every texture that the first frame waits for: the
	 * first view's residency group. `at` is that moment on this thread's `performance.now()` clock.
	 */
	markUploadDone(at: number): void {
		const { times } = this.views;
		if (times[UPLOAD_DONE] === 0) times[UPLOAD_DONE] = performance.timeOrigin + at;
	}

	/**
	 * Records, once per engine, when every texture of the scene held its texels on the GPU. `at` is
	 * that moment on this thread's `performance.now()` clock.
	 */
	markTexturesResident(at: number): void {
		const { times } = this.views;
		if (times[TEXTURES_RESIDENT] === 0) times[TEXTURES_RESIDENT] = performance.timeOrigin + at;
	}
}

/** The records of one ring, collected by a reader. Per-phase and per-counter arrays share the frame order. */
export interface RingRecords {
	frames: number[];
	busy: number[];
	intervals: number[];
	phases: number[][];
	counters: number[][];
	/**
	 * Each GPU record's time of the copies before its first pass (slot 0) and of each pass that it
	 * timed one by one (slot 1 onward, in the pass's order). A ring other than the GPU's leaves
	 * these empty, as its records hold no pass slots.
	 */
	gpuTimes: number[][];
	/** Each GPU record's label of each pass that it timed one by one, in the same order. */
	passRoles: number[][];
	/** Each GPU record's scope of each pass that it timed one by one, in the same order. */
	scopes: number[][];
	/** Each GPU record's time of the passes after those it timed one by one, or `UNTIMED`. */
	later: number[];
}

function emptyRecords(): RingRecords {
	return {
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
}

/** Drains every ring into growing arrays. It runs on the page, outside the engine's frame code. */
export class MetricsReader {
	private readonly views: MetricsViews;
	private readonly read: number[];
	records: RingRecords[] = [];
	/** Records overwritten before they were drained. */
	lost = 0;
	/** The sketch thread's count of memory figure publishes when the measurement began. */
	private publishesAtBegin = 0;
	/** The count of the GPU memory's publishes by the thread that draws when it began. */
	private gpuPublishesAtBegin = 0;

	constructor(buffer: ArrayBufferLike) {
		this.views = new MetricsViews(buffer);
		this.read = Array.from({ length: this.views.rings }, () => 0);
	}

	get rings(): number {
		return this.views.rings;
	}

	/** Epoch milliseconds at which the first frame was presented, or 0 before that. */
	get firstFrameTime(): number {
		return this.views.times[FIRST_FRAME] as number;
	}

	/** Epoch milliseconds at which the GPU finished the first frame, or 0 before that. */
	get firstFrameDoneTime(): number {
		return this.views.times[FIRST_FRAME_DONE] as number;
	}

	/**
	 * Milliseconds from the start of the first frame's pipeline builds until none was building, or
	 * null before then.
	 */
	get warmUpMs(): number | null {
		const { times } = this.views;
		const end = times[WARM_UP_END] as number;
		return end > 0 ? end - (times[WARM_UP_START] as number) : null;
	}

	/** Milliseconds that the first frame's draw took on the thread that draws, or null before it. */
	get firstDrawMs(): number | null {
		const { times } = this.views;
		return (times[FIRST_FRAME] as number) > 0 ? (times[FIRST_DRAW] as number) : null;
	}

	/**
	 * The distinct pipelines that the device built up to and including the first frame, or null
	 * before the first frame.
	 */
	get firstFramePipelines(): number | null {
		const { times } = this.views;
		return (times[FIRST_FRAME] as number) > 0 ? (times[FIRST_FRAME_PIPELINES] as number) : null;
	}

	/**
	 * The draws that the first frame skipped because their pipelines were still building, or null
	 * before the first frame.
	 */
	get firstFrameSkippedDraws(): number | null {
		const { times } = this.views;
		return (times[FIRST_FRAME] as number) > 0 ? (times[FIRST_FRAME_SKIPPED] as number) : null;
	}

	/** Epoch milliseconds at which the sketch's setup function started, or 0 before it. */
	get setupStart(): number {
		return this.views.times[SETUP_START] as number;
	}

	/** Milliseconds that the sketch's setup function took, or null while it runs. */
	get setupMs(): number | null {
		const ms = this.views.times[SETUP_MS] as number;
		return ms > 0 ? ms : null;
	}

	/** Epoch milliseconds at which the sketch's setup function returned, or 0 while it runs. */
	get setupEnd(): number {
		const { times } = this.views;
		const ms = times[SETUP_MS] as number;
		return ms > 0 ? (times[SETUP_START] as number) + ms : 0;
	}

	/**
	 * Epoch milliseconds at which the first frame's pipelines were all built, or 0 before then. Where
	 * a browser cannot build WebGL2 programs in the background, the first frame's draw builds them
	 * after this time.
	 */
	get warmUpEnd(): number {
		return this.views.times[WARM_UP_END] as number;
	}

	/** Epoch milliseconds at which every texture load of the setup had decoded or failed, or 0. */
	get texturesDecodedTime(): number {
		return this.views.times[TEXTURES_DECODED] as number;
	}

	/** Epoch milliseconds at which the GPU held every texture that the first frame waits for, or 0. */
	get uploadDoneTime(): number {
		return this.views.times[UPLOAD_DONE] as number;
	}

	/** Epoch milliseconds at which every texture of the scene held its texels on the GPU, or 0. */
	get texturesResidentTime(): number {
		return this.views.times[TEXTURES_RESIDENT] as number;
	}

	/**
	 * Epoch milliseconds at which the thread that draws reached `step` of its start, or 0 before it
	 * did, or where it takes no such step.
	 */
	drawingStep(step: DrawingStep): number {
		return this.views.times[DRAWING_START + DRAWING_STEPS.indexOf(step)] as number;
	}

	/**
	 * Epoch milliseconds at which the first frame's pipelines started to build, or 0 before the
	 * thread that draws first checked that frame.
	 */
	get warmUpStart(): number {
		return this.views.times[WARM_UP_START] as number;
	}

	/** The display's refresh rate in hertz, or 0 before the thread that draws has measured it. */
	get refreshHz(): number {
		return this.views.times[REFRESH_HZ] as number;
	}

	/** The report delay in ms, or 0 before the thread that draws has measured it. */
	get reportMs(): number {
		return this.views.times[REPORT_MS] as number;
	}

	/**
	 * Keeps the records that the rings still hold, without turning the costly timing on: the frames
	 * of a hold, which the engine stepped before the page could read them.
	 */
	readWritten(): RingRecords[] {
		this.records = Array.from({ length: this.views.rings }, emptyRecords);
		this.drain();
		return this.records;
	}

	/** Forgets older records, then keeps every record written from now on. */
	begin(): void {
		const { header } = this.views;
		const { times } = this.views;
		this.publishesAtBegin = times[MEMORY + MemoryFigure.Publishes] as number;
		this.gpuPublishesAtBegin = times[MEMORY + MemoryFigure.GpuPublishes] as number;
		for (let ring = 0; ring < this.views.rings; ring++)
			this.read[ring] = Atomics.load(header, WRITTEN + ring);
		this.records = Array.from({ length: this.views.rings }, emptyRecords);
		this.lost = 0;
		sample(header, MEASURING, true);
	}

	drain(): void {
		const { header, words, floats, capacity } = this.views;
		for (let ring = 0; ring < this.views.rings; ring++) {
			const written = Atomics.load(header, WRITTEN + ring);
			const from = Math.max(this.read[ring] as number, written - capacity);
			this.lost += from - (this.read[ring] as number);
			const out = this.records[ring] as RingRecords;
			for (let sequence = from; sequence < written; sequence++) {
				const at = this.views.record(ring, sequence);
				if (!this.views.holds(at, sequence)) {
					this.lost++;
					continue;
				}
				out.frames.push(words[at + FRAME] as number);
				out.busy.push(floats[at + BUSY] as number);
				out.intervals.push(floats[at + INTERVAL] as number);
				for (let p = 0; p < PHASE_NAMES.length; p++)
					out.phases[p]?.push(floats[at + PHASES + p] as number);
				for (let c = 0; c < COUNTER_NAMES.length; c++)
					out.counters[c]?.push(words[at + COUNTERS + c] as number);
				// Only the GPU ring's record holds the pass slots; the other rings leave them empty.
				if (ring === Role.Gpu) {
					for (let p = 0; p <= GPU_TIMED_PASSES; p++)
						out.gpuTimes[p]?.push(floats[at + SLOT_TIMES + p] as number);
					for (let p = 0; p < GPU_TIMED_PASSES; p++) {
						out.passRoles[p]?.push(words[at + PASS_ROLES + p] as number);
						out.scopes[p]?.push(words[at + SCOPES + p] as number);
					}
					out.later.push(floats[at + LATER] as number);
				}
				if (!this.views.holds(at, sequence)) {
					dropLast(out);
					this.lost++;
				}
			}
			this.read[ring] = written;
		}
	}

	/** Drains the last records and turns costly timing off again. */
	end(): void {
		this.drain();
		sample(this.views.header, MEASURING, false);
	}

	/**
	 * True when the sketch thread published the memory figures since `begin`, so they hold a frame
	 * of the measurement. A measurement in which no frame ran, as in a hidden tab, leaves them as
	 * an earlier reader's frame left them, or empty.
	 */
	get memoryPublished(): boolean {
		return this.views.times[MEMORY + MemoryFigure.Publishes] !== this.publishesAtBegin;
	}

	/**
	 * True when the thread that draws published its GPU memory since `begin`. It draws a frame
	 * after the sketch thread computes it, so a short measurement can see the one publish and not
	 * the other.
	 */
	get gpuMemoryPublished(): boolean {
		return this.views.times[MEMORY + MemoryFigure.GpuPublishes] !== this.gpuPublishesAtBegin;
	}
}

// What `RingSums.sums` holds, by index.
/** Records taken in. */
export const SUM_RECORDS = 0;
/** Their busy times, summed. */
export const SUM_BUSY_MS = 1;
/** The longest of their busy times. */
export const SUM_LONGEST_BUSY_MS = 2;
/** Their intervals, summed. */
export const SUM_INTERVAL_MS = 3;
/** With detail: each phase's time, summed, in the order of `PHASE_NAMES`. */
export const SUM_PHASES = 4;
/** With detail: each counter's values, summed, in the order of `COUNTER_NAMES`. */
export const SUM_COUNTERS = SUM_PHASES + PHASE_NAMES.length;
/** The values of a record that the detail sums add up: its phases, then its counters. */
const DETAIL_VALUES = PHASE_NAMES.length + COUNTER_NAMES.length;

/**
 * The display's refresh rate that the thread that draws measured, for code on any thread that
 * holds the metrics buffer, such as dynamic resolution.
 */
export class RefreshRate {
	private readonly times: Float64Array;

	constructor(buffer: ArrayBufferLike) {
		this.times = new Float64Array(buffer, 0, HEADER_WORDS / 2);
	}

	/** The refresh rate in hertz, or 0 before the thread that draws has measured it. */
	get hz(): number {
		return this.times[REFRESH_HZ] as number;
	}

	/**
	 * The report delay in ms, or 0 before the thread that draws has measured it: the part of each
	 * GPU delay that is no wait for the GPU.
	 */
	get reportMs(): number {
		return this.times[REPORT_MS] as number;
	}
}

/** One step of a frame's GPU work that a window timed: the passes of one role and scope, summed. */
export interface GpuStepSum {
	/** The pass's role label, or 0 where the pass names no role. */
	label: number;
	/** The pass's scope, which names its step and, for a view's pass, its place. */
	scope: number;
	/** The time of the passes of the window that carried this step, in ms in all. */
	ms: number;
	/** The count of those passes. */
	count: number;
}

/**
 * Sums the records that one ring receives, for code that judges the frames during play, such as
 * the quality governor. `add` takes in the records written since its last call, and `clear` starts
 * a new window. It allocates nothing and leaves the page's costly timing off, so any thread that
 * holds the metrics buffer can call it as often as every frame. A record that the writer
 * overwrote before `add` read it is left out. The records' count over their summed intervals is
 * their rate. Every completion record has an interval, which is 0 for a frame that the GPU
 * finished with the one before. The render ring's first record has none, so a window that holds
 * the first presented frame counts one frame more than its intervals cover.
 */
export class RingSums {
	/** The window's sums, by the `SUM_` indices. */
	readonly sums: Float64Array;
	/**
	 * The last record's counters, by counter index. A reader that asks for them keeps them, and they
	 * are 0 until one such record comes.
	 */
	readonly last = new Float64Array(COUNTER_NAMES.length);
	/** The records of the window that gave the copies before the first pass a time above 0. */
	copiesRecords = 0;
	/** The window's sum of the copies' time over those records, in ms. */
	copiesSums = 0;
	/**
	 * The window's steps of the GPU work, one for each pass role and scope that a record timed,
	 * in the order that the window first timed each. A pass that skips frames keeps one step, whose
	 * mean counts the frames where it ran.
	 */
	readonly gpuSteps: GpuStepSum[] = [];
	/** The records of the window that timed the passes after those timed one by one. */
	laterRecords = 0;
	/** The window's sum of the later passes' figure over those records. */
	laterSums = 0;
	/**
	 * The window's records whose interval reached the span given at construction: frames that
	 * spanned a gap. The sums leave them out, apart from the longest busy time.
	 */
	spans = 0;
	/** A busy time in ms past which a record of the sums counts in `late`; none by default. */
	lateMs = Number.POSITIVE_INFINITY;
	/** The window's records, of those that the sums hold, whose busy time passed `lateMs`. */
	late = 0;
	private readonly views: MetricsViews;
	private next: number;
	/** The greatest common divisor of `stepCounter`'s values over the records added, or 0. */
	private step = 0;
	private readonly stepCounter: number;

	/** With detail, a record's phases and counters, copied before the check that the record held. */
	private readonly detail: Float64Array | undefined;

	/**
	 * Sums `ring`'s records from those written after this call. With `detail`, the sums also hold
	 * each phase and each counter. With `stepCounter`, `commonStep` keeps the greatest common
	 * divisor of those counter values, for a figure that the records measure as a step. With
	 * `keep`, `last` keeps the newest record's counters, and the GPU time slots and steps keep the
	 * passes of the window with their roles and scopes.
	 * A record whose interval reaches `spanMs` counts in `spans` instead of the sums, apart from the
	 * longest busy time.
	 */
	constructor(
		buffer: ArrayBufferLike,
		readonly ring: number,
		detail = false,
		stepCounter = -1,
		private readonly keep = false,
		private readonly spanMs = Number.POSITIVE_INFINITY,
	) {
		this.views = new MetricsViews(buffer);
		this.next = Atomics.load(this.views.header, WRITTEN + ring);
		this.sums = new Float64Array(detail ? SUM_COUNTERS + COUNTER_NAMES.length : SUM_PHASES);
		this.detail = detail ? new Float64Array(DETAIL_VALUES) : undefined;
		this.stepCounter = stepCounter;
	}

	/** The greatest common divisor of the step counter's values in the records added, or 0. */
	get commonStep(): number {
		return this.step;
	}

	/** Takes in the records written since the last call. */
	add(): void {
		const { views, sums, detail, stepCounter, keep } = this;
		const { floats, words } = views;
		const written = Atomics.load(views.header, WRITTEN + this.ring);
		const from = Math.max(this.next, written - views.capacity);
		for (let sequence = from; sequence < written; sequence++) {
			const at = views.record(this.ring, sequence);
			if (!views.holds(at, sequence)) continue;
			const busy = floats[at + BUSY] as number;
			const interval = floats[at + INTERVAL] as number;
			const loadOnly = words[at + COUNTERS + Counter.LoadOnly] as number;
			const step = stepCounter >= 0 ? (words[at + COUNTERS + stepCounter] as number) : 0;
			if (detail) {
				for (let p = 0; p < PHASE_NAMES.length; p++) detail[p] = floats[at + PHASES + p] as number;
				for (let c = 0; c < COUNTER_NAMES.length; c++)
					detail[PHASE_NAMES.length + c] = words[at + COUNTERS + c] as number;
			}
			if (!views.holds(at, sequence)) continue;
			// A frame that presented nothing is no frame of the window.
			if (loadOnly !== 0) continue;
			if (step > 0) this.step = gcd(this.step, step);
			if (keep) {
				for (let c = 0; c < COUNTER_NAMES.length; c++)
					this.last[c] = words[at + COUNTERS + c] as number;
				const passes = Math.min(
					words[at + COUNTERS + GpuCounter.Passes] as number,
					GPU_TIMED_PASSES,
				);
				const copies = floats[at + SLOT_TIMES] as number;
				if (copies > 0) {
					this.copiesRecords++;
					this.copiesSums += copies;
				}
				for (let p = 0; p < passes; p++) {
					const ms = floats[at + SLOT_TIMES + 1 + p] as number;
					if (!(ms > 0)) continue;
					const label = words[at + PASS_ROLES + p] as number;
					const scope = words[at + SCOPES + p] as number;
					let sum: GpuStepSum | undefined;
					for (let k = 0; k < this.gpuSteps.length; k++) {
						const each = this.gpuSteps[k] as GpuStepSum;
						if (each.label === label && each.scope === scope) {
							sum = each;
							break;
						}
					}
					if (!sum) {
						sum = { label, scope, ms: 0, count: 0 };
						this.gpuSteps.push(sum);
					}
					sum.ms += ms;
					sum.count++;
				}
				const later = floats[at + LATER] as number;
				if (later > 0) {
					this.laterRecords++;
					this.laterSums += later;
				}
			}
			sums[SUM_LONGEST_BUSY_MS] = Math.max(sums[SUM_LONGEST_BUSY_MS] as number, busy);
			if (interval >= this.spanMs) {
				this.spans++;
				continue;
			}
			sums[SUM_RECORDS] = (sums[SUM_RECORDS] as number) + 1;
			sums[SUM_BUSY_MS] = (sums[SUM_BUSY_MS] as number) + busy;
			if (busy > this.lateMs) this.late++;
			sums[SUM_INTERVAL_MS] = (sums[SUM_INTERVAL_MS] as number) + interval;
			if (detail)
				for (let k = 0; k < DETAIL_VALUES; k++)
					sums[SUM_PHASES + k] = (sums[SUM_PHASES + k] as number) + (detail[k] as number);
		}
		this.next = written;
	}

	/** Starts a new window: the sums and the step go back to zero, and the place in the ring stays. */
	clear(): void {
		this.sums.fill(0);
		this.copiesRecords = 0;
		this.copiesSums = 0;
		this.gpuSteps.length = 0;
		this.last.fill(0);
		this.laterRecords = 0;
		this.laterSums = 0;
		this.spans = 0;
		this.late = 0;
		this.step = 0;
	}
}

/**
 * Steps through the frame numbers and busy times of the records that a ring receives, one record at
 * a time, from those written after it was made. It keeps the newest record's values in its fields,
 * so a reader on a hot path allocates nothing.
 */
export class RingFrames {
	/** The frame number of the record that the last `step` reached. */
	frame = 0;
	/** The busy time of that record, in microseconds, rounded. */
	busyUs = 0;
	private readonly views: MetricsViews;
	private next: number;

	constructor(
		buffer: ArrayBufferLike,
		readonly ring: number,
	) {
		this.views = new MetricsViews(buffer);
		this.next = Atomics.load(this.views.header, WRITTEN + ring);
	}

	/** Moves to the next whole record written since the last step; false when none is left. */
	step(): boolean {
		const { views } = this;
		const written = Atomics.load(views.header, WRITTEN + this.ring);
		if (this.next < written - views.capacity) this.next = written - views.capacity;
		while (this.next < written) {
			const sequence = this.next++;
			const at = views.record(this.ring, sequence);
			if (!views.holds(at, sequence)) continue;
			const frame = views.words[at + FRAME] as number;
			const busy = views.floats[at + BUSY] as number;
			if (!views.holds(at, sequence)) continue;
			this.frame = frame;
			this.busyUs = Math.round(busy * 1000);
			return true;
		}
		return false;
	}
}

/** Drops the last frame that a drain copied. */
function dropLast(records: RingRecords): void {
	records.frames.pop();
	records.busy.pop();
	records.intervals.pop();
	for (const values of records.phases) values.pop();
	for (const values of records.counters) values.pop();
	for (const values of records.gpuTimes) values.pop();
	for (const values of records.passRoles) values.pop();
	for (const values of records.scopes) values.pop();
	records.later.pop();
}

/** The label of a buffer of culled draws, whose last word counts the copies that culling dropped. */
export const DROP_COUNTED_LABEL = 'culled draws';
