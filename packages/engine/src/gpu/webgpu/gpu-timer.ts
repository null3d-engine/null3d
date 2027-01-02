// GPU time per frame and per pass from WebGPU timestamp queries. A timed frame's commands open with
// a start mark, a compute pass of one invocation that does nothing, and each pass writes a timestamp
// when it begins and when it ends. The frame's time is the span of those passes: the latest pass end
// less the earliest pass begin. A tile GPU overlaps the passes, so each pass's figure is what it
// adds to the frame: its end less the latest end of the passes before it, where it began while they
// still ran. The browser reports no period for its timestamps, so the step between
// them is their greatest common divisor. The timer copies a frame's timestamps out only once the GPU
// has finished the frame, in a submit of their own: Firefox writes a frame's timestamps when the
// frame's work completes, so a copy in the frame's own commands reads the values of an earlier
// frame. Results come back through mappable buffers a few frames later. A frame that finds no free
// buffer goes untimed instead of stalling the GPU. A pass that the GPU left untimed stays out of the
// frame's parts, and the frame keeps the others. A timestamp that reads the same as the last time
// its slot was read is one that the GPU left from an earlier frame, so it counts as untimed. A frame
// whose span is longer than the wall time from the end of its commands to the news of its finish
// cannot be measured right, so it goes untimed too. The passes after the ones the timer times alone
// share one span of their own, so no pass reads as another step's time. Timing runs only while the
// page measures, on one drawn frame in every SAMPLED_EVERY, or on every frame where a reader asks
// for it.

import { TIMER_MARK_SHADER } from '../../generated/shaders';
import { commonStep } from '../../shared/gpu-clock';
import {
	FrameRecorder,
	GPU_TIMED_PASSES,
	gpuTimeFits,
	Role,
	SAMPLED_EVERY,
	UNTIMED,
} from '../../shared/metrics';
import { GpuMemory } from '../memory';
import { mappedRange } from './mapped';
import { wgslOf } from './pipelines';
import { submitOne } from './reusable';

/**
 * Frames whose results can be in flight at once. A frame's slot stays busy until its timestamps
 * are read: the frame ends on the GPU, and the copy of its timestamps then waits behind the frames
 * submitted after it, so a result comes back a few frames late. A round of the calibration times
 * every frame, so the slots cover many more frames than that wait, and no frame goes untimed for
 * lack of one. Fewer slots would leave out the frames that come while results are late, which a
 * scene whose frames alternate in cost ties to their cost.
 */
const SLOTS = 16;

/**
 * Drawn frames between two timed frames. A test page that hunts one long frame sets it to 1, so
 * every frame carries its parts and the long frame's own parts are there to read.
 */
let sampleEvery = SAMPLED_EVERY;

/**
 * True moves the passes that the timer times alone along the frame from one timed frame to the next,
 * so a measurement of many frames gives each pass of a long frame its own time.
 */
let turns = false;

/**
 * What each timed frame adds to the turn, whose whole is one frame's passes. The golden ratio's
 * fraction never falls in step with a scene that repeats every few frames, such as shadow maps that
 * draw in turns, so the timer meets every pass in every one of those frames.
 */
const TURN_STEP = (Math.sqrt(5) - 1) / 2;

/** The timed frames after which a frame with more passes, such as a loading one, counts no more. */
const MOST_FRAMES = 64;

/** Sets whether the passes that the timer times alone move along the frame. */
export function setPassTurns(on: boolean): void {
	turns = on;
}

/** Sets how many drawn frames pass between two timed frames, from 1 for every frame. */
export function setSampleEvery(every: number): void {
	sampleEvery = Math.max(1, Math.floor(every));
}
/**
 * Timestamps of one frame: the start mark's two, two for each pass that the timer times alone, and
 * two for the span of the passes after them.
 */
const FIRST_PASS = 2;
/**
 * The span of the passes after those the timer times alone. They share one pair of timestamps, so
 * the last timed pass keeps its own time and the rest have a figure that no scope names.
 */
const LATER_PASS = FIRST_PASS + 2 * GPU_TIMED_PASSES;
const QUERIES = LATER_PASS + 2;
const TIMESTAMP_BYTES = 8;
/** resolveQuerySet writes only at offsets that are multiples of 256 bytes. */
const RESOLVE_STRIDE = Math.ceil((QUERIES * TIMESTAMP_BYTES) / 256) * 256;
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

/** Whether the times from the frame's start hold an ordered pass at index `at`: begin, then end. */
function ordered(times: Float64Array, at: number): boolean {
	const begin = times[at] as number;
	return begin >= 0 && (times[at + 1] as number) >= begin;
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

export class GpuTimer {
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
	/** Per slot, the render kind of each pass: one word for passes 0 to 31, then one for 32 to 63. */
	private readonly renderMasks = new Uint32Array(SLOTS * 2);
	/** Per slot, the label of each pass that the timer times alone. */
	private readonly passLabels = new Uint32Array(SLOTS * GPU_TIMED_PASSES);
	/** Per slot, the scope of each pass that the frame times one by one. */
	private readonly scopes = new Uint32Array(SLOTS * GPU_TIMED_PASSES);
	/** Each timestamp of a frame as read back, in nanoseconds from the beginning of its first pass. */
	private readonly times = new Float64Array(QUERIES);
	/**
	 * Per slot, the two words of each timestamp as last read. A timestamp that reads the same again
	 * is one that the GPU left from an earlier frame, as a driver can for a pass that held no work.
	 */
	private readonly lastWords = new Uint32Array(SLOTS * QUERIES * 2);
	/** The words of the frame being read, with each timestamp left from an earlier frame cleared. */
	private readonly words = new Uint32Array(QUERIES * 2);
	/** Per slot, the wall time at which the frame's commands ended, before the GPU could begin them. */
	private readonly endedAt = new Float64Array(SLOTS);
	/** Per slot, the wall time at which the news came that the GPU had ended the frame. */
	private readonly doneAt = new Float64Array(SLOTS);
	private slot = -1;
	private passes = 0;
	private renderMask = 0;
	private renderMaskHigh = 0;
	/** The place in the frame of the first pass that this frame times alone. */
	private firstTimed = 0;
	/** How far along the frame the timed passes stand, from 0 to 1. */
	private turn = 0;
	/** The most passes of a frame in this stretch of MOST_FRAMES timed frames, and in the last one. */
	private mostNow = 0;
	private mostBefore = 0;
	private mostAge = 0;
	/** Per slot, that place. */
	private readonly firsts = new Uint32Array(SLOTS);
	private next = 0;
	private drawn = 0;
	private destroyed = false;

	private constructor(
		private readonly device: GPUDevice,
		private readonly recorder: FrameRecorder,
		private readonly memory: GpuMemory,
		private readonly now: () => number,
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
			this.onDone.push(() => {
				this.doneAt[slot] = this.now();
				this.copyOut(slot);
			});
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
	 * bytes with the rest of the backend's GPU memory, and `now` gives the wall time in ms.
	 */
	static create(
		device: GPUDevice,
		metrics: ArrayBufferLike,
		memory = new GpuMemory(),
		now: () => number = () => performance.now(),
	): GpuTimer | undefined {
		if (!device.features.has('timestamp-query')) return undefined;
		return new GpuTimer(device, new FrameRecorder(metrics, Role.Gpu), memory, now);
	}

	/** Starts timing a frame, if a reader wants GPU times, it is a sampled frame, and a readback buffer is free. */
	beginFrame(frame: number): void {
		this.slot = -1;
		this.passes = 0;
		this.renderMask = 0;
		this.renderMaskHigh = 0;
		if (!this.recorder.timesFrame(this.drawn++, sampleEvery)) return;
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
		const pass = this.passes++ - this.firstTimed;
		if (pass < 0) return undefined;
		if (pass < GPU_TIMED_PASSES) {
			this.passLabels[this.slot * GPU_TIMED_PASSES + pass] = label;
			this.scopes[this.slot * GPU_TIMED_PASSES + pass] = scope;
			if (render) {
				if (pass < 32) this.renderMask |= 1 << pass;
				else this.renderMaskHigh |= 1 << (pass - 32);
			}
			return this.passWriteSets[this.slot]?.[pass];
		}
		const later = this.laterWrites[this.slot];
		return pass === GPU_TIMED_PASSES ? later?.[0] : later?.[1];
	}

	/**
	 * The most passes of a timed frame lately. The turns share out this many, so each pass gets the
	 * same part of them where the number of passes changes from frame to frame.
	 */
	private mostPasses(): number {
		this.mostNow = Math.max(this.mostNow, this.passes);
		const most = Math.max(this.mostNow, this.mostBefore);
		if (++this.mostAge >= MOST_FRAMES) {
			this.mostBefore = this.mostNow;
			this.mostNow = 0;
			this.mostAge = 0;
		}
		return most;
	}

	/** Ends the frame's timing. Call it before finishing the frame's encoder. */
	endFrame(): void {
		const slot = this.slot;
		if (slot < 0) return;
		const first = this.firstTimed;
		if (turns) {
			// Two neighboring places share one pass: the later of them leaves its first pass out, and
			// counts the others from that pass's end.
			const step = GPU_TIMED_PASSES - 1;
			this.turn = (this.turn + TURN_STEP) % 1;
			this.firstTimed = step * Math.floor(this.turn * Math.ceil((this.mostPasses() - 1) / step));
		}
		if (this.passes <= first) {
			this.slot = -1;
			return;
		}
		this.passCounts[slot] = this.passes - first;
		this.firsts[slot] = first;
		this.renderMasks[slot * 2] = this.renderMask;
		this.renderMasks[slot * 2 + 1] = this.renderMaskHigh;
		this.endedAt[slot] = this.now();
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
		let mapped: Uint32Array;
		try {
			mapped = new Uint32Array(mappedRange(buffer, count * TIMESTAMP_BYTES));
		} catch {
			// The browser lost the frame's times, so the frame goes unrecorded.
			buffer.unmap();
			this.pending[slot] = 0;
			return;
		}
		const { words, lastWords } = this;
		const base = slot * QUERIES * 2;
		for (let w = 0; w < 2 * count; w += 2) {
			const low = mapped[w] as number;
			const high = mapped[w + 1] as number;
			const left = low === lastWords[base + w] && high === lastWords[base + w + 1];
			words[w] = left ? 0 : low;
			words[w + 1] = left ? 0 : high;
			lastWords[base + w] = low;
			lastWords[base + w + 1] = high;
		}
		buffer.unmap();
		// The frame's times count from the beginning of its first pass that the GPU timed, or from
		// the later passes' span where the GPU timed none of the passes timed alone. Each timestamp is two 32-bit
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
		this.pending[slot] = 0;
		// A frame with no timed pass goes unrecorded.
		if (first >= timedEnd && !laterTimed) return;
		// A start mark that a browser left unwritten, or that ends after the first pass begins, as
		// Firefox's passes on a Mac can, leaves the frame starting at its first timed pass, with its
		// copies untimed.
		const markBegin = times[0] as number;
		const markEnd = times[1] as number;
		const marked = markBegin <= markEnd && markEnd <= 0;
		// The frame's time is the span of its passes: the latest pass end less the earliest pass
		// begin. Passes may overlap on a tile GPU, so adding their own times would count the overlap
		// again. A pass that the GPU left untimed, or timed out of order, stays out of the frame's
		// parts and of its span, and the frame keeps the others. The passes after those timed alone
		// share one span, which keeps their time out of the last timed pass's figure and keeps the
		// frame's span whole.
		let earliest = marked ? markBegin : 0;
		let latest = 0;
		// A frame with more passes than those timed alone has the later passes' span right after them.
		const spansEnd = later ? LATER_PASS + 2 : timedEnd;
		for (let at = FIRST_PASS; at < spansEnd; at += 2) {
			if (!ordered(times, at)) continue;
			if ((times[at] as number) < earliest) earliest = times[at] as number;
			if ((times[at + 1] as number) > latest) latest = times[at + 1] as number;
		}
		const spanMs = (latest - earliest) / NS_PER_MS;
		if (!gpuTimeFits(spanMs, (this.doneAt[slot] as number) - (this.endedAt[slot] as number)))
			return;
		const recorder = this.recorder;
		recorder.begin(this.frames[slot] as number);
		recorder.gpuPasses(
			passes,
			this.renderMasks[slot * 2] as number,
			this.renderMasks[slot * 2 + 1] as number,
		);
		recorder.gpuTick(commonStep(times, count));
		const firstTimed = this.firsts[slot] as number;
		recorder.gpuTime(0, marked && firstTimed === 0 ? -markEnd / NS_PER_MS : UNTIMED);
		let passed = Number.NEGATIVE_INFINITY;
		for (let pass = 0; pass < timed; pass++) {
			const at = FIRST_PASS + 2 * pass;
			const end = times[at + 1] as number;
			let time = (end - (times[at] as number)) / NS_PER_MS;
			let known = ordered(times, at);
			if (known) {
				// What the pass adds to the frame: from the latest end of the passes before it, where
				// it began while they still ran. A tile GPU overlaps its passes, so their own spans
				// can run into each other.
				time = Math.max(0, end - Math.max(times[at] as number, passed)) / NS_PER_MS;
				known = pass > 0 || firstTimed === 0;
				passed = Math.max(passed, end);
			}
			recorder.gpuTime(1 + pass, known ? time : UNTIMED);
			recorder.gpuPassRole(pass, this.passLabels[slot * GPU_TIMED_PASSES + pass] as number);
			recorder.gpuScope(pass, this.scopes[slot * GPU_TIMED_PASSES + pass] as number);
		}
		// What the passes after those timed alone add to the frame: their span less the latest end of
		// the timed passes, where it began while they still ran.
		const laterMs =
			Math.max(
				0,
				(times[LATER_PASS + 1] as number) - Math.max(times[LATER_PASS] as number, passed),
			) / NS_PER_MS;
		recorder.gpuLater(later && !turns && ordered(times, LATER_PASS) ? laterMs : UNTIMED);
		recorder.commit(spanMs);
	}

	destroy(): void {
		this.destroyed = true;
		this.memory.addBuffers(-TIMER_BYTES);
		this.querySet.destroy();
		this.resolveBuffer.destroy();
		for (const buffer of this.readbacks) buffer.destroy();
	}
}
