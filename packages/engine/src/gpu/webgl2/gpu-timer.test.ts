import { describe, expect, it } from 'bun:test';
import {
	createMetricsBuffer,
	MetricsReader,
	type RingRecords,
	Role,
	SAMPLED_EVERY,
	sampleGpuTimes,
} from '../../shared/metrics';
import { WebGL2GpuTimer } from './gpu-timer';

/** The wall time between two frames of the fake context, in ms. */
const FRAME_MS = 1000 / 30;

/** A query of the fake context: the frame of draws it timed, when its result comes back, and the result. */
interface FakeQuery {
	availableAt: number;
	ns: number;
}

/**
 * A WebGL2 context with timer queries, whose clock counts frames. A query's result comes back
 * `lag` frames after its frame ends, and holds the GPU time that `costMs` gives for that frame.
 */
function fakeGl(lag: number, costMs: (frame: number) => number) {
	const clock = { frame: 0 };
	let open: FakeQuery | undefined;
	const gl = {
		QUERY_RESULT_AVAILABLE: 1,
		QUERY_RESULT: 2,
		getExtension: () => ({ TIME_ELAPSED_EXT: 10, GPU_DISJOINT_EXT: 11 }),
		createQuery: (): FakeQuery => ({ availableAt: Number.POSITIVE_INFINITY, ns: 0 }),
		deleteQuery: () => {},
		beginQuery: (_target: number, query: FakeQuery) => {
			open = query;
		},
		endQuery: () => {
			if (!open) return;
			open.availableAt = clock.frame + lag;
			open.ns = costMs(clock.frame) * 1e6;
			open = undefined;
		},
		getQueryParameter: (query: FakeQuery, name: number) =>
			name === 1 ? clock.frame >= query.availableAt : query.ns,
		getParameter: () => false,
	};
	return { gl: gl as unknown as WebGL2RenderingContext, clock };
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
 * then lets the last results come back, and gives the GPU records.
 */
function timedFrames(
	frames: number,
	lag: number,
	everyFrame: boolean,
	costMs: (frame: number) => number,
): { frames: number[]; busy: number[] } {
	const buffer = createMetricsBuffer(false, 0);
	const { gl, clock } = fakeGl(lag, costMs);
	const timer = WebGL2GpuTimer.create(gl, buffer, () => clock.frame * FRAME_MS) as WebGL2GpuTimer;
	const reader = new MetricsReader(buffer);
	reader.begin();
	sampleGpuTimes(buffer, true, everyFrame);
	for (let frame = 0; frame < frames; frame++) {
		clock.frame = frame;
		timer.beginFrame(frame);
		timer.endFrame();
	}
	sampleGpuTimes(buffer, false, everyFrame);
	for (let frame = frames; frame <= frames + lag; frame++) {
		clock.frame = frame;
		timer.beginFrame(frame);
		timer.endFrame();
	}
	reader.end();
	return roundRecords(reader.records[Role.Gpu] as RingRecords, frames);
}

describe('the WebGL2 GPU timer', () => {
	/** Heavy and light frames in turn, as a scene whose cost alternates. */
	const alternating = (frame: number) => (frame % 2 === 0 ? 20 : 5);

	it('times every frame of a round that asks for every frame, heavy and light alike, while results come back frames later', () => {
		// A result comes back after the frames in flight have ended and the next frame polls, so a
		// few frames later; the timer must not skip a frame while it waits.
		for (const lag of [1, 3, 6, 8]) {
			const { frames, busy } = timedFrames(60, lag, true, alternating);
			expect(frames, `results ${lag} frames later`).toEqual(
				Array.from({ length: 60 }, (_, frame) => frame),
			);
			const heavy = busy.filter((ms) => ms === 20).length;
			expect([heavy, busy.length - heavy]).toEqual([30, 30]);
			expect(busy.reduce((sum, ms) => sum + ms, 0) / busy.length).toBeCloseTo(12.5, 6);
		}
	});

	it('counts a frame whose GPU time is longer than the wall time until its result as untimed', () => {
		// The result of the seventh frame comes back a frame after it began, yet reads 10 frames.
		const { frames, busy } = timedFrames(20, 1, true, (frame) =>
			frame === 7 ? 10 * FRAME_MS : alternating(frame),
		);
		expect(frames).toEqual(Array.from({ length: 20 }, (_, frame) => frame).filter((f) => f !== 7));
		expect(Math.max(...busy)).toBe(20);
	});

	it('times one drawn frame in every SAMPLED_EVERY while the page measures', () => {
		const { frames } = timedFrames(60, 3, false, alternating);
		expect(frames).toEqual(
			Array.from({ length: Math.ceil(60 / SAMPLED_EVERY) }, (_, k) => k * SAMPLED_EVERY),
		);
	});
});
