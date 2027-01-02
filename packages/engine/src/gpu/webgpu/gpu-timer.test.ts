import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
	createMetricsBuffer,
	GPU_TIMED_PASSES,
	GpuCounter,
	MetricsReader,
	type RingRecords,
	Role,
	SAMPLED_EVERY,
	sampleGpuTimes,
} from '../../shared/metrics';
import { GpuTimer, setPassTurns } from './gpu-timer';

const scope = globalThis as Record<string, unknown>;
const GLOBALS = {
	GPUBufferUsage: { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, QUERY_RESOLVE: 512 },
	GPUMapMode: { READ: 1, WRITE: 2 },
};
beforeAll(() => Object.assign(scope, GLOBALS));
afterAll(() => {
	for (const name of Object.keys(GLOBALS)) delete scope[name];
});

/** The wall time between two frames of the fake device, in ms. */
const FRAME_MS = 1000 / 30;

/** Where the fake GPU's clock stands at frame 0, in nanoseconds: past one 32-bit word. */
const GPU_CLOCK_BASE_NS = 5e9;

/** Timestamp writes as the timer hands them to a pass. */
type Writes = GPURenderPassTimestampWrites | undefined;

/** The step of a read of the timestamps that fails, and which read, counted from 1. */
interface ReadFailure {
	step: 'mapAsync' | 'getMappedRange' | 'an empty range';
	read: number;
}

/** What a frame draws: the GPU time of each of its passes in turn, and the passes the GPU skips. */
interface FrameWork {
	passes: number[];
	skipped?: number[];
	/** How long each pass after the first begins before the one before it ends, in ms. */
	overlapMs?: number;
}

/**
 * A device with timestamp queries, whose clock counts frames, and whose query set keeps each value
 * until a pass writes it again. A submitted frame ends `doneLag` frames later, and the copy of its
 * timestamps ends `copyLag` frames after that, behind the frames submitted in between. A frame's
 * passes run one after the other from the start of its frame on the GPU's clock. A pass that the
 * GPU skips takes no time and writes no timestamps, as a driver can skip a pass that holds no work.
 */
function fakeDevice(doneLag: number, copyLag: number, failing?: ReadFailure) {
	let reads = 0;
	const clock = { frame: 0 };
	/** Work that ends at a frame of the clock. */
	const waits: { at: number; done: () => void }[] = [];
	const after = (frames: number) =>
		new Promise<undefined>((resolve) => {
			waits.push({ at: clock.frame + frames, done: () => resolve(undefined) });
		});
	let queries = new Float64Array(0);
	const resolved = new Float64Array(4096);
	const write = (index: number | undefined, ns: number) => {
		if (index !== undefined) queries[index] = ns;
	};
	/** Runs a submitted frame on the GPU: its start mark, then its passes. */
	const run = (mark: Writes, passes: Writes[], work: FrameWork) => {
		let ns = GPU_CLOCK_BASE_NS + clock.frame * FRAME_MS * 1e6;
		write(mark?.beginningOfPassWriteIndex, ns);
		write(mark?.endOfPassWriteIndex, ns);
		passes.forEach((writes, pass) => {
			if (work.skipped?.includes(pass)) return;
			if (pass > 0) ns -= (work.overlapMs ?? 0) * 1e6;
			const begin = ns;
			ns += (work.passes[pass] ?? 0) * 1e6;
			write(writes?.beginningOfPassWriteIndex, begin);
			write(writes?.endOfPassWriteIndex, ns);
		});
	};
	const buffer = () => {
		const values = new Float64Array(512);
		return {
			values,
			mapAsync: () => {
				reads++;
				return failing?.step === 'mapAsync' && failing.read === reads
					? after(copyLag).then(() => Promise.reject(new Error('mapAsync failed')))
					: after(copyLag);
			},
			getMappedRange: (_offset: number, length: number) => {
				if (failing?.step === 'getMappedRange' && failing.read === reads) {
					failing.read = 0;
					throw new Error('getMappedRange failed');
				}
				if (failing?.step === 'an empty range' && failing.read === reads) {
					failing.read = 0;
					return new ArrayBuffer(0);
				}
				const words = new Uint32Array(length / 4);
				for (let q = 0; 2 * q < words.length; q++) {
					const ns = values[q] as number;
					words[2 * q] = ns % 2 ** 32;
					words[2 * q + 1] = Math.floor(ns / 2 ** 32);
				}
				return words.buffer;
			},
			unmap: () => {},
			destroy: () => {},
		};
	};
	let mark: Writes;
	const pass = { setPipeline: () => {}, dispatchWorkgroups: () => {}, end: () => {} };
	const device = {
		features: new Set(['timestamp-query']),
		createQuerySet: ({ count }: { count: number }) => {
			queries = new Float64Array(count);
			return { destroy: () => {} };
		},
		createBuffer: buffer,
		createShaderModule: () => ({}),
		createComputePipeline: () => ({}),
		createCommandEncoder: () => ({
			beginComputePass: (descriptor: GPUComputePassDescriptor) => {
				mark = descriptor.timestampWrites && { ...descriptor.timestampWrites };
				return pass;
			},
			resolveQuerySet: (_set: unknown, first: number, count: number, _to: unknown, at: number) =>
				resolved.set(queries.subarray(first, first + count), at / 8),
			copyBufferToBuffer: (
				_from: unknown,
				at: number,
				to: { values: Float64Array },
				_toAt: number,
				bytes: number,
			) => to.values.set(resolved.subarray(at / 8, (at + bytes) / 8)),
			finish: () => ({}),
		}),
		queue: { submit: () => {}, onSubmittedWorkDone: () => after(doneLag) },
	};
	/** Ends the work that is due by the clock's frame, and lets the timer's reads run. */
	const settle = async () => {
		for (let round = 0; round < 3; round++) {
			const due = waits.filter((wait) => wait.at <= clock.frame);
			waits.splice(0, waits.length, ...waits.filter((wait) => wait.at > clock.frame));
			for (const wait of due) wait.done();
			await Bun.sleep(0);
		}
	};
	return { device: device as unknown as GPUDevice, clock, settle, run, mark: () => mark };
}

/**
 * The frames of the round and their GPU times. The reader that collects the results keeps the
 * timer on, at one frame in every SAMPLED_EVERY, while the last results come back, so the frames
 * after the round stay out.
 */
function roundRecords({ frames, busy }: RingRecords, count: number) {
	const kept = frames.flatMap((frame, k) => (frame < count ? [k] : []));
	return { frames: kept.map((k) => frames[k] as number), busy: kept.map((k) => busy[k] as number) };
}

/**
 * Draws `frames` frames with the timer while a reader asks for GPU times, every frame or sampled,
 * then lets the last results come back, and gives the GPU records. `work` gives each frame's
 * passes.
 */
async function timedFrames(
	frames: number,
	doneLag: number,
	copyLag: number,
	everyFrame: boolean,
	work: (frame: number) => FrameWork,
	failing?: ReadFailure,
): Promise<{ frames: number[]; busy: number[] }> {
	const buffer = createMetricsBuffer(false, 0);
	const gpu = fakeDevice(doneLag, copyLag, failing);
	const { device, clock, settle } = gpu;
	const now = () => clock.frame * FRAME_MS;
	const timer = GpuTimer.create(device, buffer, undefined, now) as GpuTimer;
	const reader = new MetricsReader(buffer);
	reader.begin();
	sampleGpuTimes(buffer, true, everyFrame);
	const end = frames + doneLag + copyLag + 2;
	for (let frame = 0; frame < end; frame++) {
		if (frame === frames) sampleGpuTimes(buffer, false, everyFrame);
		clock.frame = frame;
		await settle();
		timer.beginFrame(frame);
		const frameWork = work(frame);
		timer.markStart(device.createCommandEncoder());
		const mark = gpu.mark();
		const passes = frameWork.passes.map(() => timer.passWrites(true));
		timer.endFrame();
		if (passes[0])
			gpu.run(
				mark,
				passes.map((writes) => writes && { ...writes }),
				frameWork,
			);
		timer.afterSubmit();
	}
	reader.end();
	timer.destroy();
	return roundRecords(reader.records[Role.Gpu] as RingRecords, frames);
}

/** The numbers from 0 up to `count`, less `left`. */
const upTo = (count: number, ...left: number[]) =>
	Array.from({ length: count }, (_, k) => k).filter((k) => !left.includes(k));

describe('the WebGPU GPU timer', () => {
	/** Heavy and light frames in turn, as a scene whose cost alternates. */
	const cost = (frame: number) => (frame % 2 === 0 ? 20 : 5);
	const alternating = (frame: number): FrameWork => ({ passes: [cost(frame)] });

	it('times every frame of a round that asks for every frame, heavy and light alike, while results come back frames later', async () => {
		// A frame ends after the frames in flight, and its timestamps' copy then waits behind the
		// frames submitted after it, so its slot stays busy for several frames.
		for (const [doneLag, copyLag] of [
			[1, 1],
			[2, 2],
			[3, 4],
			[4, 6],
		] as const) {
			const { frames, busy } = await timedFrames(60, doneLag, copyLag, true, alternating);
			expect(frames, `frames that end ${doneLag} and copy ${copyLag} frames later`).toEqual(
				upTo(60),
			);
			const heavy = busy.filter((ms) => Math.abs(ms - 20) < 1e-6).length;
			expect([heavy, busy.length - heavy]).toEqual([30, 30]);
			expect(busy.reduce((sum, ms) => sum + ms, 0) / busy.length).toBeCloseTo(12.5, 6);
		}
	});

	it('reads a timestamp that the GPU left from an earlier frame as untimed, and keeps the frame from its other passes', async () => {
		// The GPU skips the first pass of the 40th frame, so that pass's timestamps hold those of
		// the frame that last used its slot. The frame's time is its second pass alone.
		const { frames, busy } = await timedFrames(60, 2, 2, true, (frame) => ({
			passes: [4, cost(frame)],
			skipped: frame === 40 ? [0] : [],
		}));
		expect(frames).toEqual(upTo(60));
		expect(busy[40]).toBeCloseTo(cost(40), 6);
		expect(Math.max(...busy)).toBeCloseTo(24, 6);
	});

	it('counts a frame whose GPU span is longer than the wall time it could take as untimed', async () => {
		// The 30th frame's pass reads 10 frames of GPU time, though the news of its end came two
		// frames after its commands ended.
		const { frames, busy } = await timedFrames(60, 2, 2, true, (frame) => ({
			passes: [frame === 30 ? 10 * FRAME_MS : cost(frame)],
		}));
		expect(frames).toEqual(upTo(60, 30));
		expect(Math.max(...busy)).toBeCloseTo(20, 6);
	});

	it('leaves a frame whose timestamps cannot be read untimed, and times every other', async () => {
		for (const step of ['mapAsync', 'getMappedRange', 'an empty range'] as const) {
			const { frames } = await timedFrames(60, 1, 0, true, alternating, { step, read: 10 });
			expect([step, frames.length, new Set(frames).size]).toEqual([step, 59, 59]);
		}
	});

	it('gives each pass of a long frame the time that it adds, in turns of the passes it times alone', async () => {
		// Twenty passes in a row, each a millisecond longer than the one before it. Each begins half a
		// millisecond before the one before it ends, as a pass on a tile GPU draws its vertices while
		// the last one still shades.
		const passes = Array.from({ length: 20 }, (_, k) => k + 1);
		setPassTurns(true);
		try {
			const buffer = createMetricsBuffer(false, 0);
			const gpu = fakeDevice(1, 1);
			const timer = GpuTimer.create(gpu.device, buffer, undefined, () => gpu.clock.frame * 1000);
			const reader = new MetricsReader(buffer);
			reader.begin();
			sampleGpuTimes(buffer, true, true);
			for (let frame = 0; frame < 24; frame++) {
				gpu.clock.frame = frame;
				await gpu.settle();
				timer?.beginFrame(frame);
				timer?.markStart(gpu.device.createCommandEncoder());
				const mark = gpu.mark();
				const writes = passes.map((_, k) => {
					const given = timer?.passWrites(true, (k << 16) | 3);
					return given && { ...given };
				});
				timer?.endFrame();
				gpu.run(mark, writes, { passes, overlapMs: 0.5 });
				timer?.afterSubmit();
			}
			reader.end();
			timer?.destroy();
			const records = reader.records[Role.Gpu] as RingRecords;
			const added = new Map<number, number>();
			records.frames.forEach((_, r) => {
				for (let slot = 0; slot < GPU_TIMED_PASSES; slot++) {
					const ms = records.gpuTimes[1 + slot]?.[r] ?? 0;
					const label = records.passRoles[slot]?.[r] ?? 0;
					if (ms > 0 && label) added.set(label >>> 16, ms);
				}
			});
			expect([...added.keys()].sort((a, b) => a - b)).toEqual(upTo(20));
			for (const [pass, ms] of added)
				expect(ms, `pass ${pass}`).toBeCloseTo(pass === 0 ? 1 : pass + 0.5, 4);
		} finally {
			setPassTurns(false);
		}
	});

	it('times every pass of a frame of up to the limit in every frame', async () => {
		const passes = GPU_TIMED_PASSES;
		const buffer = createMetricsBuffer(false, 0);
		const gpu = fakeDevice(1, 1);
		const timer = GpuTimer.create(gpu.device, buffer, undefined, () => gpu.clock.frame * 1000);
		sampleGpuTimes(buffer, true, true);
		const frames = 24;
		setPassTurns(true);
		try {
			for (let frame = 0; frame < frames; frame++) {
				gpu.clock.frame = frame;
				await gpu.settle();
				timer?.beginFrame(frame);
				timer?.markStart(gpu.device.createCommandEncoder());
				const mark = gpu.mark();
				let timed = 0;
				const writes = Array.from({ length: passes }, (_, k) => {
					const given = timer?.passWrites(true, (k << 16) | 3);
					if (
						given?.beginningOfPassWriteIndex !== undefined &&
						given.endOfPassWriteIndex !== undefined
					)
						timed++;
					return given && { ...given };
				});
				timer?.endFrame();
				expect(timed, `frame ${frame}`).toBe(passes);
				gpu.run(mark, writes, { passes: Array.from({ length: passes }, () => 1) });
				timer?.afterSubmit();
			}
		} finally {
			setPassTurns(false);
		}
		timer?.destroy();
	});

	it('gives each pass what it adds to the frame where the passes overlap, and the copies their part', async () => {
		// Three passes that each begin a millisecond before the pass before them ends, as a pass
		// on a tile GPU draws its vertices while the last one still shades.
		const buffer = createMetricsBuffer(false, 0);
		const gpu = fakeDevice(1, 1);
		const timer = GpuTimer.create(gpu.device, buffer, undefined, () => gpu.clock.frame * 1000);
		const reader = new MetricsReader(buffer);
		reader.begin();
		sampleGpuTimes(buffer, true, true);
		const passes = [4, 3, 5];
		gpu.clock.frame = 1;
		await gpu.settle();
		timer?.beginFrame(0);
		timer?.markStart(gpu.device.createCommandEncoder());
		const mark = gpu.mark();
		const writes = passes.map((_, k) => {
			const given = timer?.passWrites(true, (k << 16) | 3);
			return given && { ...given };
		});
		timer?.endFrame();
		gpu.run(mark, writes, { passes, overlapMs: 1 });
		timer?.afterSubmit();
		gpu.clock.frame = 2;
		await gpu.settle();
		gpu.clock.frame = 3;
		await gpu.settle();
		timer?.destroy();
		reader.end();
		const records = reader.records[Role.Gpu] as RingRecords;
		expect(records.gpuTimes[0]?.[0]).toBeCloseTo(0, 6);
		expect(records.gpuTimes.slice(1, 4).map((values) => values[0])).toEqual([
			expect.closeTo(4, 6),
			expect.closeTo(2, 6),
			expect.closeTo(4, 6),
		]);
		// The frame's span is the latest end less the earliest begin, and the copies and the
		// passes' added times add up to it.
		const added = [0, 1, 2, 3].reduce((sum, slot) => sum + (records.gpuTimes[slot]?.[0] ?? 0), 0);
		expect(added).toBeCloseTo(records.busy[0] as number, 6);
		expect(records.busy[0]).toBeCloseTo(10, 6);
	});

	it('keeps the render kind of a pass past the 32nd in the second mask word', async () => {
		const buffer = createMetricsBuffer(false, 0);
		const gpu = fakeDevice(1, 1);
		const timer = GpuTimer.create(gpu.device, buffer, undefined, () => gpu.clock.frame * 1000);
		const reader = new MetricsReader(buffer);
		reader.begin();
		sampleGpuTimes(buffer, true, true);
		const passes = Array.from({ length: 40 }, () => 1);
		gpu.clock.frame = 1;
		await gpu.settle();
		timer?.beginFrame(0);
		timer?.markStart(gpu.device.createCommandEncoder());
		const mark = gpu.mark();
		const writes = passes.map((_, k) => {
			const given = timer?.passWrites(k === 1 || k === 33, (k << 16) | 3);
			return given && { ...given };
		});
		timer?.endFrame();
		gpu.run(mark, writes, { passes });
		timer?.afterSubmit();
		gpu.clock.frame = 2;
		await gpu.settle();
		gpu.clock.frame = 3;
		await gpu.settle();
		timer?.destroy();
		reader.end();
		const records = reader.records[Role.Gpu] as RingRecords;
		expect(records.counters[GpuCounter.RenderPasses]?.[0]).toBe(1 << 1);
		expect(records.counters[GpuCounter.RenderPassesHigh]?.[0]).toBe(1 << (33 - 32));
		expect(records.frames).toEqual([0]);
	});

	it('adds the later passes to a frame of more than the timed limit where they overlap the last timed pass', async () => {
		// 70 passes that each begin half a millisecond before the pass before them ends. The later
		// span starts before the last timed pass ends, so its raw span would count that overlap twice.
		const buffer = createMetricsBuffer(false, 0);
		const gpu = fakeDevice(1, 1);
		const timer = GpuTimer.create(gpu.device, buffer, undefined, () => gpu.clock.frame * 1000);
		const reader = new MetricsReader(buffer);
		reader.begin();
		sampleGpuTimes(buffer, true, true);
		const passes = Array.from({ length: GPU_TIMED_PASSES + 6 }, () => 1);
		gpu.clock.frame = 1;
		await gpu.settle();
		timer?.beginFrame(0);
		timer?.markStart(gpu.device.createCommandEncoder());
		const mark = gpu.mark();
		const writes = passes.map((_, k) => {
			const given = timer?.passWrites(true, (k << 16) | 3);
			return given && { ...given };
		});
		timer?.endFrame();
		gpu.run(mark, writes, { passes, overlapMs: 0.5 });
		timer?.afterSubmit();
		gpu.clock.frame = 2;
		await gpu.settle();
		gpu.clock.frame = 3;
		await gpu.settle();
		timer?.destroy();
		reader.end();
		const records = reader.records[Role.Gpu] as RingRecords;
		const busy = records.busy[0] as number;
		expect(busy).toBeCloseTo(1 + 0.5 * (passes.length - 1), 6);
		// The last timed pass ends at 32.5 ms and the later passes end at 35.5 ms: 3 ms added.
		expect(records.later[0]).toBeCloseTo(3, 6);
		const timed = records.gpuTimes
			.slice(0, GPU_TIMED_PASSES + 1)
			.reduce((sum, values) => sum + (values[0] ?? 0), 0);
		expect(timed + (records.later[0] as number)).toBeCloseTo(busy, 6);
	});

	it('gives each pass its part of the turns where a long frame repeats every few frames', async () => {
		// One of the four frames has fewer passes. These frames have more passes than the timer
		// times alone, so they take four turns, as many as the frames after which the scene repeats.
		const counts = [
			GPU_TIMED_PASSES * 3 + 8,
			GPU_TIMED_PASSES * 3,
			GPU_TIMED_PASSES * 3 + 8,
			GPU_TIMED_PASSES * 3 + 8,
		];
		const step = GPU_TIMED_PASSES - 1;
		/** The timestamps of one frame, and those that the timer times alone. */
		const alone = 2 + 2 * GPU_TIMED_PASSES;
		const each = alone + 2;
		const frames = 256;
		setPassTurns(true);
		try {
			const buffer = createMetricsBuffer(false, 0);
			const gpu = fakeDevice(1, 1);
			const timer = GpuTimer.create(gpu.device, buffer, undefined, () => gpu.clock.frame * 1000);
			sampleGpuTimes(buffer, true, true);
			const times = counts.map((count) => new Array<number>(count).fill(0));
			for (let frame = 0; frame < frames; frame++) {
				const seen = times[frame % counts.length] as number[];
				gpu.clock.frame = frame;
				await gpu.settle();
				timer?.beginFrame(frame);
				timer?.markStart(gpu.device.createCommandEncoder());
				const mark = gpu.mark();
				const writes = seen.map((_, k) => {
					const given = timer?.passWrites(true, (k << 16) | 3);
					const begin = given?.beginningOfPassWriteIndex;
					if (begin !== undefined && begin % each < alone) seen[k] = (seen[k] ?? 0) + 1;
					return given && { ...given };
				});
				timer?.endFrame();
				gpu.run(mark, writes, { passes: seen.map(() => 1) });
				timer?.afterSubmit();
			}
			// Each of the four turns gets a quarter of a frame's readings. Two turns share a pass.
			for (const seen of times)
				for (const [k, count] of seen.entries())
					if (k === 0 || k % step !== 0) {
						expect(count, `pass ${k} of ${seen.length}`).toBeGreaterThanOrEqual(12);
						expect(count, `pass ${k} of ${seen.length}`).toBeLessThanOrEqual(20);
					}
		} finally {
			setPassTurns(false);
		}
	});

	it('times one drawn frame in every SAMPLED_EVERY while the page measures', async () => {
		const { frames } = await timedFrames(60, 2, 2, false, alternating);
		expect(frames).toEqual(
			Array.from({ length: Math.ceil(60 / SAMPLED_EVERY) }, (_, k) => k * SAMPLED_EVERY),
		);
	});
});
