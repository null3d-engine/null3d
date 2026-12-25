// GPU time per frame and per pass from WebGPU timestamp queries. A timed frame's commands open with
// a start mark, a compute pass of one invocation that does nothing, and each pass writes a timestamp
// when it begins and when it ends. The frame's time is the span of those passes: the latest pass end
// less the earliest pass begin. A tile GPU overlaps the passes, so a sum of their own times would
// count the overlap again. The browser reports no period for its timestamps, so the step between
// them is their greatest common divisor. The timer copies a frame's timestamps out only once the GPU
// has finished the frame, in a submit of their own: Firefox writes a frame's timestamps when the
// frame's work completes, so a copy in the frame's own commands reads the values of an earlier
// frame. Results come back through mappable buffers a few frames later. A frame that finds no free
// buffer goes untimed instead of stalling the GPU. A pass that the GPU left untimed stays out of the
// frame's parts, and the frame keeps the others. The passes after the ones the timer times alone
// share one span of their own, so no pass reads as another step's time. Timing runs only while the
// page measures, on one drawn frame in every SAMPLED_EVERY.

import { TIMER_MARK_SHADER } from '../../generated/shaders';
import { GPUBufferUsage, GPUMapMode } from '../../host/services/gpu';
import type { NativeGpuReplaySession } from '../../host/types';
import { commonStep } from '../../shared/gpu-clock';
import {
	FrameRecorder,
	GPU_TIMED_PASSES,
	Role,
	SAMPLED_EVERY,
	UNTIMED,
} from '../../shared/metrics';
import { GpuMemory } from '../memory';
import { wgslOf } from './pipelines';
import { submitOne } from './reusable';

/** Frames whose results can be in flight at once. */
const SLOTS = 4;

/**
 * Drawn frames between two timed frames. A test page that hunts one long frame sets it to 1, so
 * every frame carries its parts and the long frame's own parts are there to read.
 */
let sampleEvery = SAMPLED_EVERY;

/** Sets how many drawn frames pass between two timed frames, from 1 for every frame. */
export function setSampleEvery(every: number): void {
	sampleEvery = Math.max(1, Math.floor(every));
}

/** The timer interface that a WebGPU backend exposes to the renderer. */
export interface FrameTimer {
	beginFrame(frame: number): void;
	markStart(encoder: GPUCommandEncoder): void;
	passWrites(
		render: boolean,
		label?: number,
		scope?: number,
	): GPURenderPassTimestampWrites | undefined;
	endFrame(): void;
	afterSubmit(): void;
	destroy(): void;
}
/**
 * Timestamps of one frame: the start mark's two, two for each pass that the timer times alone, and
 * two for the span of the passes after them.
 */
const FIRST_PASS = 2;
/**
 * The span of the passes after those the timer times alone. They share one pair of timestamps, so
 * the seventh timed pass keeps its own time and the rest have a figure that no scope names.
 */
const LATER_PASS = FIRST_PASS + 2 * GPU_TIMED_PASSES;
const QUERIES = LATER_PASS + 2;
/** resolveQuerySet writes only at offsets that are multiples of 256 bytes. */
const RESOLVE_STRIDE = 256;
const TIMESTAMP_BYTES = 8;
/**
 * The GPU memory that a timer holds. Each slot has its timestamps in the query set, a stride of the
 * buffer they resolve into, and a readback buffer of the timestamps.
 */
const TIMER_BYTES = SLOTS * (2 * QUERIES * TIMESTAMP_BYTES + RESOLVE_STRIDE);
const NS_PER_MS = 1e6;
/** A timestamp's high 32 bits count this many nanoseconds. */
const HIGH_WORD_NS = 2 ** 32;

/**
 * Whether the GPU wrote timestamp `q`. Metal skips a pass that holds no work, and leaves its
 * timestamps at zero or at its error value, all ones.
 */
function written(words: Uint32Array, q: number): boolean {
	const low = words[2 * q] as number;
	const high = words[2 * q + 1] as number;
	return (low !== 0 || high !== 0) && (low !== 0xffffffff || high !== 0xffffffff);
}

/** Whether the GPU timed the pass whose beginning is timestamp `q`: both written, in order. */
function timedPass(words: Uint32Array, q: number): boolean {
	if (!written(words, q) || !written(words, q + 1)) return false;
	const beginHigh = words[2 * q + 1] as number;
	const endHigh = words[2 * q + 3] as number;
	return (
		endHigh > beginHigh ||
		(endHigh === beginHigh && (words[2 * q + 2] as number) >= (words[2 * q] as number))
	);
}

export class GpuTimer implements FrameTimer {
	private readonly querySet: GPUQuerySet;
	private readonly resolveBuffer: GPUBuffer;
	private readonly readbacks: GPUBuffer[] = [];
	private readonly markPipeline: GPUComputePipeline;
	private readonly markWrites: GPURenderPassTimestampWrites[] = [];
	/** Per slot, the writes of each pass the timer times alone. */
	private readonly passWriteSets: GPURenderPassTimestampWrites[][] = [];
	/**
	 * Per slot, the writes of the first pass after those timed alone and of each later pass. The
	 * first opens the span and every later pass closes it, so the span covers them all.
	 */
	private readonly laterWrites: GPURenderPassTimestampWrites[][] = [];
	private readonly markPass: GPUComputePassDescriptor = {};
	private readonly onDone: (() => void)[] = [];
	private readonly onMapped: (() => void)[] = [];
	private readonly onFailed: (() => void)[] = [];
	private readonly pending = new Uint8Array(SLOTS);
	private readonly frames = new Uint32Array(SLOTS);
	private readonly passCounts = new Uint32Array(SLOTS);
	private readonly renderMasks = new Uint32Array(SLOTS);
	/** Per slot, the label of each pass that the timer times alone. */
	private readonly passLabels = new Uint32Array(SLOTS * GPU_TIMED_PASSES);
	/** Per slot, the scope of each pass that the frame times one by one. */
	private readonly scopes = new Uint32Array(SLOTS * GPU_TIMED_PASSES);
	/** Each timestamp of a frame as read back, in nanoseconds from the beginning of its first pass. */
	private readonly times = new Float64Array(QUERIES);
	private slot = -1;
	private passes = 0;
	private renderMask = 0;
	private next = 0;
	private drawn = 0;
	private destroyed = false;

	private constructor(
		private readonly device: GPUDevice,
		private readonly recorder: FrameRecorder,
		private readonly memory: GpuMemory,
	) {
		memory.addBuffers(TIMER_BYTES);
		this.querySet = device.createQuerySet({ type: 'timestamp', count: SLOTS * QUERIES });
		this.resolveBuffer = device.createBuffer({
			size: SLOTS * RESOLVE_STRIDE,
			usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
		});
		this.markPipeline = device.createComputePipeline({
			label: 'gpu timer start mark',
			layout: 'auto',
			compute: {
				module: device.createShaderModule({ code: wgslOf(TIMER_MARK_SHADER.webgpu).source }),
				entryPoint: 'main',
			},
		});
		for (let slot = 0; slot < SLOTS; slot++) {
			const base = slot * QUERIES;
			this.readbacks.push(
				device.createBuffer({
					label: 'gpu timer readback',
					size: QUERIES * TIMESTAMP_BYTES,
					usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
				}),
			);
			this.markWrites.push(this.writes(base, base + 1));
			const passWrites: GPURenderPassTimestampWrites[] = [];
			for (let pass = 0; pass < GPU_TIMED_PASSES; pass++)
				passWrites.push(
					this.writes(base + FIRST_PASS + 2 * pass, base + FIRST_PASS + 1 + 2 * pass),
				);
			this.passWriteSets.push(passWrites);
			this.laterWrites.push([
				this.writes(base + LATER_PASS, base + LATER_PASS + 1),
				this.writes(undefined, base + LATER_PASS + 1),
			]);
			this.onDone.push(() => this.copyOut(slot));
			this.onMapped.push(() => this.read(slot));
			this.onFailed.push(() => {
				this.pending[slot] = 0;
			});
		}
	}

	private writes(begin: number | undefined, end: number): GPURenderPassTimestampWrites {
		return { querySet: this.querySet, beginningOfPassWriteIndex: begin, endOfPassWriteIndex: end };
	}

	/**
	 * A timer when the device has timestamp queries, else undefined. `memory` counts the timer's
	 * bytes with the rest of the backend's GPU memory.
	 */
	static create(
		device: GPUDevice,
		metrics: ArrayBufferLike,
		memory = new GpuMemory(),
	): GpuTimer | undefined {
		if (!device.features.has('timestamp-query')) return undefined;
		return new GpuTimer(device, new FrameRecorder(metrics, Role.Gpu), memory);
	}

	/** Starts timing a frame, if the page is measuring, it is a sampled frame, and a readback buffer is free. */
	beginFrame(frame: number): void {
		this.slot = -1;
		this.passes = 0;
		this.renderMask = 0;
		if (!this.recorder.measuring || this.drawn++ % sampleEvery !== 0) return;
		if (this.pending[this.next] !== 0) return;
		this.slot = this.next;
		this.frames[this.slot] = frame;
		this.next = (this.next + 1) % SLOTS;
	}

	/** Opens a timed frame's commands with the start mark. Call it on the frame's new encoder. */
	markStart(encoder: GPUCommandEncoder): void {
		if (this.slot < 0) return;
		this.markPass.timestampWrites = this.markWrites[this.slot];
		const pass = encoder.beginComputePass(this.markPass);
		pass.setPipeline(this.markPipeline);
		pass.dispatchWorkgroups(1);
		pass.end();
	}

	/**
	 * Timestamp writes for the frame's next pass, a render pass or a compute pass, or undefined when
	 * the frame is not timed. `label` says what the pass draws for, so the frame's parts name it,
	 * and `scope` names the step that the pass records, which the overlay lists and a feature adds
	 * up. The record keeps both for each pass that the timer times one by one. The passes after
	 * those share one span, which keeps no label and no scope.
	 */
	passWrites(render: boolean, label = 0, scope = 0): GPURenderPassTimestampWrites | undefined {
		if (this.slot < 0) return undefined;
		const pass = this.passes++;
		if (pass < GPU_TIMED_PASSES) {
			this.passLabels[this.slot * GPU_TIMED_PASSES + pass] = label;
			this.scopes[this.slot * GPU_TIMED_PASSES + pass] = scope;
			if (render) this.renderMask |= 1 << pass;
			return this.passWriteSets[this.slot]?.[pass];
		}
		const later = this.laterWrites[this.slot];
		return pass === GPU_TIMED_PASSES ? later?.[0] : later?.[1];
	}

	/** Ends the frame's timing. Call it before finishing the frame's encoder. */
	endFrame(): void {
		const slot = this.slot;
		if (slot < 0) return;
		if (this.passes === 0) {
			this.slot = -1;
			return;
		}
		this.passCounts[slot] = this.passes;
		this.renderMasks[slot] = this.renderMask;
	}

	/** Reads the frame's timestamps back once the GPU has finished it. Call it after the submit. */
	afterSubmit(): void {
		const slot = this.slot;
		if (slot < 0) return;
		this.slot = -1;
		this.pending[slot] = 1;
		this.device.queue.onSubmittedWorkDone().then(this.onDone[slot], this.onFailed[slot]);
	}

	/** Copies a finished frame's timestamps to its readback buffer, and maps the buffer. */
	private copyOut(slot: number): void {
		if (this.destroyed) return;
		const passes = this.passCounts[slot] as number;
		const count =
			FIRST_PASS + 2 * Math.min(passes, GPU_TIMED_PASSES) + (passes > GPU_TIMED_PASSES ? 2 : 0);
		const offset = slot * RESOLVE_STRIDE;
		const readback = this.readbacks[slot] as GPUBuffer;
		const encoder = this.device.createCommandEncoder();
		encoder.resolveQuerySet(this.querySet, slot * QUERIES, count, this.resolveBuffer, offset);
		encoder.copyBufferToBuffer(this.resolveBuffer, offset, readback, 0, count * TIMESTAMP_BYTES);
		submitOne(this.device.queue, encoder.finish());
		readback.mapAsync(GPUMapMode.READ).then(this.onMapped[slot], this.onFailed[slot]);
	}

	private read(slot: number): void {
		const buffer = this.readbacks[slot] as GPUBuffer;
		const passes = this.passCounts[slot] as number;
		const timed = Math.min(passes, GPU_TIMED_PASSES);
		const later = passes > GPU_TIMED_PASSES;
		const count = FIRST_PASS + 2 * timed + (later ? 2 : 0);
		const words = new Uint32Array(buffer.getMappedRange(0, count * TIMESTAMP_BYTES));
		// The frame's times count from the beginning of its first pass that the GPU timed, or from
		// the later passes' span where the GPU timed none of the seven. Each timestamp is two 32-bit
		// words, low word first. Differences from that beginning stay exact as numbers, where whole
		// timestamps may not.
		const timedEnd = FIRST_PASS + 2 * timed;
		let first = FIRST_PASS;
		while (first < timedEnd && !timedPass(words, first)) first += 2;
		const laterTimed = later && timedPass(words, LATER_PASS);
		const times = this.times;
		if (first < timedEnd || laterTimed) {
			const anchor = first < timedEnd ? first : LATER_PASS;
			const low = words[2 * anchor] as number;
			const high = words[2 * anchor + 1] as number;
			for (let q = 0; q < count; q++)
				times[q] = written(words, q)
					? ((words[2 * q + 1] as number) - high) * HIGH_WORD_NS + ((words[2 * q] as number) - low)
					: Number.NaN;
		}
		buffer.unmap();
		this.pending[slot] = 0;
		// A frame with no timed pass goes unrecorded.
		if (first >= timedEnd && !laterTimed) return;
		recordGpuResult(
			this.recorder,
			this.frames[slot] as number,
			passes,
			this.renderMasks[slot] as number,
			times,
			this.passLabels,
			this.scopes,
			slot * GPU_TIMED_PASSES,
		);
	}

	destroy(): void {
		this.destroyed = true;
		this.memory.addBuffers(-TIMER_BYTES);
		this.querySet.destroy();
		this.resolveBuffer.destroy();
		for (const buffer of this.readbacks) buffer.destroy();
	}
}

/** A start mark that a browser left unwritten, or that ends after the first pass begins, leaves the
 * frame starting at its first timed pass, with its copies untimed. */
function timedAt(times: ArrayLike<number>, query: number): boolean {
	const begin = times[query] as number;
	const end = times[query + 1] as number;
	return end >= begin;
}

/** Records one finished frame's GPU times from its relative timestamps. */
function recordGpuResult(
	recorder: FrameRecorder,
	frame: number,
	passes: number,
	renderMask: number,
	times: ArrayLike<number>,
	labels: ArrayLike<number>,
	scopes: ArrayLike<number>,
	labelOffset: number,
): void {
	const timed = Math.min(passes, GPU_TIMED_PASSES);
	const later = passes > GPU_TIMED_PASSES;
	const count = FIRST_PASS + 2 * timed + (later ? 2 : 0);
	const timedEnd = FIRST_PASS + 2 * timed;
	let first = FIRST_PASS;
	while (first < timedEnd && !timedAt(times, first)) first += 2;
	const laterTimed = later && timedAt(times, LATER_PASS);
	if (first >= timedEnd && !laterTimed) return;
	const markBegin = times[0] as number;
	const markEnd = times[1] as number;
	const marked = markBegin <= markEnd && markEnd <= 0;
	recorder.begin(frame);
	recorder.gpuPasses(passes, renderMask);
	recorder.gpuTick(commonStep(times, count));
	recorder.gpuTime(0, marked ? -markEnd / NS_PER_MS : UNTIMED);
	// The frame's time is the span of its passes: the latest pass end less the earliest pass
	// begin. Passes may overlap on a tile GPU, so adding their own times would count the overlap
	// again. A pass that the GPU left untimed, or timed out of order, stays out of the frame's
	// parts and of its span, and the frame keeps the others.
	let earliest = marked ? markBegin : 0;
	let latest = 0;
	for (let pass = 0; pass < timed; pass++) {
		const at = FIRST_PASS + 2 * pass;
		const begin = times[at] as number;
		const end = times[at + 1] as number;
		const ordered = begin >= 0 && end >= begin;
		recorder.gpuTime(1 + pass, ordered ? (end - begin) / NS_PER_MS : UNTIMED);
		recorder.gpuPassRole(pass, labels[labelOffset + pass] as number);
		recorder.gpuScope(pass, scopes[labelOffset + pass] as number);
		if (!ordered) continue;
		if (begin < earliest) earliest = begin;
		if (end > latest) latest = end;
	}
	// The passes after the seven share one span. It keeps their time out of the seventh pass's
	// figure, and it keeps the frame's span whole.
	if (later) {
		const begin = times[LATER_PASS] as number;
		const end = times[LATER_PASS + 1] as number;
		const ordered = begin >= 0 && end >= begin;
		recorder.gpuLater(ordered ? (end - begin) / NS_PER_MS : UNTIMED);
		if (ordered) {
			if (begin < earliest) earliest = begin;
			if (end > latest) latest = end;
		}
	} else recorder.gpuLater(UNTIMED);
	recorder.commit((latest - earliest) / NS_PER_MS);
}

/**
 * A GPU timer driven by the native replay session's timestamp queries. The session owns the query
 * set and readback buffers; this class mirrors the sampling choice of the JavaScript timer, starts
 * each timed frame before replay and records each finished result once it arrives.
 */
export class NativeReplayTimer implements FrameTimer {
	private readonly recorder: FrameRecorder;
	private drawn = 0;
	private destroyed = false;
	private memoryReleased = false;

	private constructor(
		private readonly session: NativeGpuReplaySession,
		metrics: ArrayBufferLike,
		private readonly memory: GpuMemory,
	) {
		this.recorder = new FrameRecorder(metrics, Role.Gpu);
		this.session.startTimer();
		this.memory.addBuffers(TIMER_BYTES);
	}

	/** A timer when the device has timestamp queries, else undefined. */
	static create(
		device: GPUDevice,
		session: NativeGpuReplaySession,
		metrics: ArrayBufferLike,
		memory = new GpuMemory(),
	): NativeReplayTimer | undefined {
		if (!device.features.has('timestamp-query')) return undefined;
		return new NativeReplayTimer(session, metrics, memory);
	}

	beginFrame(frame: number): void {
		this.collect();
		if (this.destroyed || !this.recorder.measuring || this.drawn++ % sampleEvery !== 0) return;
		this.session.beginTimerFrame(frame);
	}

	markStart(_encoder: GPUCommandEncoder): void {}

	passWrites(
		_render: boolean,
		_label?: number,
		_scope?: number,
	): GPURenderPassTimestampWrites | undefined {
		return undefined;
	}

	endFrame(): void {}

	afterSubmit(): void {
		try {
			this.session.cancelTimerFrame();
		} catch {
			return;
		}
		this.collect();
	}

	/** Records and consumes each finished timed frame that the session holds. */
	collect(): void {
		if (this.destroyed) return;
		try {
			while (this.session.timerReady()) {
				const result = this.session.timerResult();
				if (result === null) break;
				this.session.consumeTimer();
				recordGpuResult(
					this.recorder,
					result.frame,
					result.passCount,
					result.renderMask,
					result.times,
					result.passLabels,
					result.passScopes,
					0,
				);
			}
		} catch {
			// A callback may have destroyed the session; no timer work remains then.
		}
	}

	/** Stops recording; the session's timer resources live until the session is destroyed. */
	destroy(): void {
		if (this.destroyed) return;
		this.collect();
		this.destroyed = true;
	}

	/** Releases the timer's share of the GPU memory once the session has freed its resources. */
	releaseMemory(): void {
		if (this.memoryReleased) return;
		this.memoryReleased = true;
		this.memory.addBuffers(-TIMER_BYTES);
	}
}
