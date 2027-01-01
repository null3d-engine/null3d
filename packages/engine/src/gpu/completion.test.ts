import { afterEach, beforeEach, describe, expect, it, type Mock, mock, spyOn } from 'bun:test';
import {
	createMetricsBuffer,
	FrameRecorder,
	RefreshRate,
	RingFrames,
	RingSums,
	Role,
	SUM_BUSY_MS,
	SUM_INTERVAL_MS,
	SUM_LONGEST_BUSY_MS,
	SUM_RECORDS,
} from '../shared/metrics';
import { FenceCompletion, QueueCompletion } from './completion';

/** The time that `performance.now` gives, which the tests move. */
let now = 0;

/** The timers that the code under test set, with when each is due, which the tests run. */
let timers: { run: () => void; at: number; id: number }[] = [];
let timerIds = 0;

beforeEach(() => {
	now = 0;
	timers = [];
	spyOn(performance, 'now').mockImplementation(() => now);
	spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms: number) => {
		timers.push({ run, at: now + ms, id: ++timerIds });
		return timerIds;
	}) as unknown as typeof setTimeout);
	spyOn(globalThis, 'clearTimeout').mockImplementation(((id: number) => {
		const index = timers.findIndex((timer) => timer.id === id);
		if (index >= 0) timers.splice(index, 1);
	}) as unknown as typeof clearTimeout);
});

afterEach(() => mock.restore());

const SIGNALED = 0x9119;
const UNSIGNALED = 0x9118;

/** A WebGL2 context whose fences signal when the test says so, oldest first. */
function fakeGl() {
	const fences: { signaled: boolean; deleted: boolean }[] = [];
	const gl = {
		SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
		SYNC_STATUS: 0x9114,
		SIGNALED,
		fenceSync() {
			const fence = { signaled: false, deleted: false };
			fences.push(fence);
			return fence;
		},
		flush() {},
		getSyncParameter: (fence: { signaled: boolean }) => (fence.signaled ? SIGNALED : UNSIGNALED),
		deleteSync(fence: { deleted: boolean }) {
			fence.deleted = true;
		},
	};
	/** The GPU finishes the next `count` frames now. */
	const finish = (count: number) => {
		for (const fence of fences.filter((f) => !f.signaled).slice(0, count)) fence.signaled = true;
	};
	return { gl: gl as unknown as WebGL2RenderingContext, fences, finish };
}

/** A queue whose submitted work finishes when the test says so, oldest first. */
function fakeQueue() {
	const waiting: (() => void)[] = [];
	/** The promises that the tracker asked for: one for each frame it tracks. */
	const asked = { count: 0 };
	const queue = {
		onSubmittedWorkDone: () => {
			asked.count++;
			return new Promise<void>((resolve) => waiting.push(resolve));
		},
	};
	/** The GPU finishes the next `count` frames now; the promises settle on the next microtasks. */
	const finish = async (count: number) => {
		for (const resolve of waiting.splice(0, count)) resolve();
		await Promise.resolve();
		await Promise.resolve();
	};
	return { queue: queue as unknown as GPUQueue, finish, asked };
}

describe('the WebGL2 completion tracker', () => {
	it('tracks every frame while the page is not measuring, and records each completion', () => {
		const metrics = createMetricsBuffer(false, 0);
		const sums = new RingSums(metrics, Role.Completion);
		const { gl, fences, finish } = fakeGl();
		const completions = new FenceCompletion(gl, metrics);
		for (let frame = 1; frame <= 4; frame++) {
			now = frame * 10;
			completions.afterSubmit(frame);
		}
		expect(fences).toHaveLength(4);
		expect(completions.unfinished()).toBe(4);
		now = 45;
		finish(1);
		expect(completions.unfinished()).toBe(3);
		now = 65;
		finish(2);
		expect(completions.unfinished()).toBe(1);
		expect(fences.map((fence) => fence.deleted)).toEqual([true, true, true, false]);
		sums.add();
		// The first completion has no earlier one to measure an interval from, so it leaves no
		// record. Frames 2 and 3 left the GPU together, 45 and 35 ms after their submits, and share
		// the 20 ms since frame 1.
		expect(sums.sums[SUM_RECORDS]).toBe(2);
		expect(sums.sums[SUM_BUSY_MS]).toBe(80);
		expect(sums.sums[SUM_LONGEST_BUSY_MS]).toBe(45);
		expect(sums.sums[SUM_INTERVAL_MS]).toBe(20);
	});

	it('records a frame that the GPU finishes early at the first of the stepped checks to find it', () => {
		const metrics = createMetricsBuffer(false, 0);
		const records = new RingFrames(metrics, Role.Completion);
		const { gl, finish } = fakeGl();
		const completions = new FenceCompletion(gl, metrics);
		completions.afterSubmit(1);
		// The first submit has no submit before it to time the early checks from.
		expect(timers).toHaveLength(0);
		now = 4;
		finish(1);
		now = 20;
		expect(completions.unfinished()).toBe(0);
		completions.afterSubmit(2);
		// The checks step by a tenth of the 20 ms since the previous submit, all set by the submit.
		const run = () => {
			const timer = timers.shift() as { run: () => void; at: number };
			now = timer.at;
			timer.run();
		};
		expect(timers.map((timer) => timer.at)).toEqual([22, 24, 26, 28, 30, 32]);
		run();
		expect(records.step()).toBe(false);
		expect(timers.map((timer) => timer.at)).toEqual([24, 26, 28, 30, 32]);
		run();
		expect(records.step()).toBe(false);
		now = 25;
		finish(1);
		run();
		expect(records.step()).toBe(true);
		// The frame finished 5 ms after its submit. The third check found it 6 ms after, under the
		// 60 per cent of the frame at which play shows headroom, where the next callback would have
		// found it a whole frame after. With every fence signaled, the checks that still wait end.
		expect([records.frame, records.busyUs]).toEqual([2, 6000]);
		expect(timers).toHaveLength(0);
	});

	it('stops the early checks at six tenths of the frame while the GPU works on', () => {
		const metrics = createMetricsBuffer(false, 0);
		const records = new RingFrames(metrics, Role.Completion);
		const { gl } = fakeGl();
		const completions = new FenceCompletion(gl, metrics);
		completions.afterSubmit(1);
		now = 10;
		completions.afterSubmit(2);
		const ran: number[] = [];
		// A fixed bound, well past six, so checks that never stop fail the test rather than hang it.
		for (let k = 0; k < 20 && timers.length > 0; k++) {
			const timer = timers.shift() as { run: () => void; at: number };
			now = timer.at;
			ran.push(now);
			timer.run();
		}
		expect(ran).toEqual([11, 12, 13, 14, 15, 16]);
		expect(records.step()).toBe(false);
		// Each submit sets its own checks, and those of the submit before it that still wait end.
		const due = () => timers.map((timer) => Math.round(timer.at * 10) / 10);
		now = 20;
		completions.afterSubmit(3);
		expect(due()).toEqual([21, 22, 23, 24, 25, 26]);
		now = 21;
		completions.afterSubmit(4);
		expect(due()).toEqual([21.1, 21.2, 21.3, 21.4, 21.5, 21.6]);
	});

	it('finds a frame that finishes just inside the line, though timers run late and chains wait longer', () => {
		// As in a browser, each timer runs a little late, and a timer that a chain of more than five
		// timers set waits 4 ms at least. Checks that each set the next would add the delays up and
		// reach the sixth step at the chain's wait, well past the line.
		const lateMs = 0.2;
		let level = 0;
		spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms: number) => {
			const nested = level + 1;
			const wait = nested > 5 && ms < 4 ? 4 : ms;
			const at = now + wait + lateMs;
			const id = ++timerIds;
			timers.push({
				run: () => {
					level = nested;
					run();
					level = 0;
				},
				at,
				id,
			});
			return id;
		}) as unknown as typeof setTimeout);
		const metrics = createMetricsBuffer(false, 0);
		const records = new RingFrames(metrics, Role.Completion);
		const { gl, finish } = fakeGl();
		const completions = new FenceCompletion(gl, metrics);
		const gap = 1000 / 60;
		completions.afterSubmit(1);
		now = 1;
		finish(1);
		now = gap;
		expect(completions.unfinished()).toBe(0);
		completions.afterSubmit(2);
		// The GPU finishes the frame at 96 per cent of the line, six tenths of the gap.
		const finishedAt = now + 0.96 * 0.6 * gap;
		let signaled = false;
		let found = false;
		for (let k = 0; k < 20 && timers.length > 0 && !found; k++) {
			timers.sort((a, b) => a.at - b.at);
			const timer = timers.shift() as { run: () => void; at: number };
			now = timer.at;
			if (!signaled && now >= finishedAt) {
				finish(1);
				signaled = true;
			}
			timer.run();
			found = records.step();
		}
		expect([found, records.frame]).toEqual([true, 2]);
		// Found by the last check, a timer's delay after the line, and inside the next step.
		const readMs = records.busyUs / 1000;
		expect(readMs).toBeGreaterThanOrEqual(finishedAt - gap);
		expect(readMs).toBeLessThan(0.7 * gap);
	});

	it('never records a finish before the real one, whatever the GPU takes and the timers wait', () => {
		const metrics = createMetricsBuffer(false, 0);
		const records = new RingFrames(metrics, Role.Completion);
		const { gl, finish } = fakeGl();
		const completions = new FenceCompletion(gl, metrics);
		const callbackMs = 1000 / 60;
		const submitted: number[] = [];
		const finished: number[] = [];
		let signaled = 0;
		let seed = 7;
		/** A number from 0 to 1 that repeats from run to run. */
		const next = () => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return seed / 2147483648;
		};
		/** The GPU signals the fence of each frame that it finished by now. */
		const signal = () => {
			let count = 0;
			while (signaled + count < finished.length && (finished[signaled + count] as number) <= now)
				count++;
			finish(count);
			signaled += count;
		};
		let checked = 0;
		let early = 0;
		const read = () => {
			while (records.step()) {
				const real =
					(finished[records.frame - 1] as number) - (submitted[records.frame - 1] as number);
				expect(records.busyUs).toBeGreaterThanOrEqual(Math.round(real * 1000));
				checked++;
				if (records.busyUs < 0.6 * callbackMs * 1000) early++;
			}
		};
		for (let callback = 1; callback <= 60 * 20; callback++) {
			const at = callback * callbackMs;
			// The early checks due before this callback run first, each up to 10 ms late.
			timers.sort((a, b) => a.at - b.at);
			while (timers.length > 0 && (timers[0]?.at as number) <= at) {
				const timer = timers.shift() as { run: () => void; at: number };
				now = Math.min(at, timer.at + 10 * next());
				signal();
				timer.run();
			}
			now = at;
			signal();
			if (completions.unfinished() < 2) {
				submitted.push(now);
				const start = Math.max(now, finished.at(-1) ?? 0);
				finished.push(start + 1 + 39 * next());
				completions.afterSubmit(submitted.length);
			}
			read();
		}
		expect(checked).toBeGreaterThan(500);
		// Frames that the GPU finished early, and whose check ran on time, record a time under the
		// headroom mark.
		expect(early).toBeGreaterThan(10);
	});

	it('leaves its fences alone once the context is lost, also when the context comes back', async () => {
		const { gl, fences, finish } = fakeGl();
		const over = new AbortController();
		const completions = new FenceCompletion(gl, createMetricsBuffer(false, 0), over.signal);
		// The loss comes while the measure of the report delay waits for the next task.
		const measured = completions.measureReport(
			async () => over.abort(),
			async () => {},
		);
		expect(await measured).toBeUndefined();
		expect(fences.map((fence) => fence.deleted)).toEqual([false]);

		const frames = new AbortController();
		const tracker = new FenceCompletion(gl, createMetricsBuffer(false, 0), frames.signal);
		for (let frame = 1; frame <= 8; frame++, now += 16) tracker.afterSubmit(frame);
		expect(timers.length).toBeGreaterThan(0);
		frames.abort();
		finish(9);
		// The first early check after the loss clears those that still wait.
		timers.shift()?.run();
		expect(timers).toEqual([]);
		// The lost frames stay unfinished until the tracker gives them up, and frees their slots.
		expect(tracker.unfinished()).toBe(8);
		now = 5000;
		expect(tracker.unfinished()).toBeLessThan(8);
		expect(fences.filter((fence) => fence.deleted)).toEqual([]);
	});

	it('gives up a frame the GPU has not finished after a second, so drawing goes on', () => {
		const { gl } = fakeGl();
		const completions = new FenceCompletion(gl, createMetricsBuffer(false, 0));
		completions.afterSubmit(1);
		now = 500;
		completions.afterSubmit(2);
		now = 999;
		expect(completions.unfinished()).toBe(2);
		now = 1001;
		expect(completions.unfinished()).toBe(1);
		// The GPU takes the second frame only once it is done with the first, so the second frame's
		// time runs from the moment the first was given up. A second frame given up with no
		// completion between doubles the time, to 2 s.
		now = 2999;
		expect(completions.unfinished()).toBe(1);
		now = 3001;
		expect(completions.unfinished()).toBe(0);
	});

	it('counts the frames behind a completion for a second after it, however long they waited', () => {
		const { gl, finish } = fakeGl();
		const completions = new FenceCompletion(gl, createMetricsBuffer(false, 0));
		completions.afterSubmit(1);
		now = 100;
		completions.afterSubmit(2);
		now = 200;
		finish(1);
		expect(completions.unfinished()).toBe(1);
		now = 1199;
		expect(completions.unfinished()).toBe(1);
		now = 1201;
		expect(completions.unfinished()).toBe(0);
	});

	it('waits four of the slowest recent frame times for a GPU slower than a second a frame', () => {
		const { gl, finish } = fakeGl();
		const completions = new FenceCompletion(gl, createMetricsBuffer(false, 0));
		for (let frame = 1; frame <= 4; frame++) completions.afterSubmit(frame);
		now = 1500;
		finish(1);
		expect(completions.unfinished()).toBe(3);
		// A quick frame after a slow one leaves the slow one's time as the measure.
		now = 1700;
		finish(1);
		expect(completions.unfinished()).toBe(2);
		now = 3000;
		finish(1);
		expect(completions.unfinished()).toBe(1);
		// The browser reports no more completions: the frame counts until four of the slowest frame
		// times, 1.5 s each, pass.
		now = 8999;
		expect(completions.unfinished()).toBe(1);
		now = 9001;
		expect(completions.unfinished()).toBe(0);
	});

	it('shares the GPU time of frames that finish together among them', () => {
		const { gl, finish } = fakeGl();
		const completions = new FenceCompletion(gl, createMetricsBuffer(false, 0));
		completions.afterSubmit(1);
		completions.afterSubmit(2);
		now = 900;
		finish(2);
		expect(completions.unfinished()).toBe(0);
		// Three frames finish together 4.5 s after the last completion: 1.5 s each, so the next
		// frame counts for four of those, 6 s, and not for four of the whole 4.5 s.
		for (let frame = 3; frame <= 5; frame++) completions.afterSubmit(frame);
		now = 5400;
		finish(3);
		expect(completions.unfinished()).toBe(0);
		completions.afterSubmit(6);
		now = 11399;
		expect(completions.unfinished()).toBe(1);
		now = 11401;
		expect(completions.unfinished()).toBe(0);
	});

	it('shares the GPU time of a batch that holds frames it gave up', () => {
		const { gl, finish } = fakeGl();
		const completions = new FenceCompletion(gl, createMetricsBuffer(false, 0));
		// The first two frames wait on a GPU that builds their pipelines while it draws them. The
		// tracker gives them up at 1 and 3 s, and two more frames go in.
		completions.afterSubmit(1);
		completions.afterSubmit(2);
		now = 1001;
		expect(completions.unfinished()).toBe(1);
		completions.afterSubmit(3);
		now = 3001;
		expect(completions.unfinished()).toBe(1);
		completions.afterSubmit(4);
		// The GPU finishes all four together at 6 s, 1.5 s a frame. The frames after them count for
		// four of those, 6 s, not for four of the whole 6 s, which would hold the drawing for 24 s.
		now = 6000;
		finish(4);
		expect(completions.unfinished()).toBe(0);
		completions.afterSubmit(5);
		completions.afterSubmit(6);
		now = 11999;
		expect(completions.unfinished()).toBe(2);
		now = 12001;
		expect(completions.unfinished()).toBe(1);
	});

	it('leaves a frame untracked when every slot holds an unfinished one', () => {
		const { gl, fences } = fakeGl();
		const completions = new FenceCompletion(gl, createMetricsBuffer(false, 0));
		for (let frame = 1; frame <= 10; frame++) completions.afterSubmit(frame);
		expect(fences).toHaveLength(8);
		expect(completions.unfinished()).toBe(8);
	});

	it('tracks every frame it lets through while the browser reports no completion', () => {
		const { gl, fences } = fakeGl();
		const completions = new FenceCompletion(gl, createMetricsBuffer(false, 0));
		let submitted = 0;
		// A thread that draws whenever fewer than two frames are unfinished, at 60 Hz for 60 s.
		for (let callback = 0; callback < 60 * 60; callback++) {
			now = (callback * 1000) / 60;
			if (completions.unfinished() < 2) completions.afterSubmit(++submitted);
		}
		// Each frame gets a fence. The tracker gives up frames after 1, 2, 4 and then every 8 s, at
		// 1, 3, 7, 15, 23, 31, 39, 47 and 55 s, so the drawing slows but goes on. Frames given up
		// while every slot is taken lose their fence.
		expect(fences).toHaveLength(submitted);
		expect(submitted).toBe(2 + 9);
		expect(fences.filter((fence) => fence.deleted).length).toBeGreaterThanOrEqual(3);
	});
});

describe('the WebGPU completion tracker', () => {
	it('counts the frames whose work the queue has not finished', async () => {
		const metrics = createMetricsBuffer(false, 0);
		const sums = new RingSums(metrics, Role.Completion);
		const { queue, finish } = fakeQueue();
		const completions = new QueueCompletion(queue, metrics);
		completions.afterSubmit(1);
		completions.afterSubmit(2);
		expect(completions.unfinished()).toBe(2);
		now = 30;
		await finish(1);
		expect(completions.unfinished()).toBe(1);
		await finish(1);
		expect(completions.unfinished()).toBe(0);
		sums.add();
		expect(sums.sums[SUM_RECORDS]).toBe(1);
	});

	it('tracks every frame it lets through, and skips the promises of frames it forgot', async () => {
		const metrics = createMetricsBuffer(false, 0);
		const sums = new RingSums(metrics, Role.Completion);
		const { queue, finish, asked } = fakeQueue();
		const completions = new QueueCompletion(queue, metrics);
		let submitted = 0;
		// The queue settles nothing for 60 s, while a thread draws whenever fewer than two frames
		// are unfinished, at 60 Hz.
		for (let callback = 0; callback < 60 * 60; callback++) {
			now = (callback * 1000) / 60;
			if (completions.unfinished() < 2) completions.afterSubmit(++submitted);
		}
		expect(asked.count).toBe(submitted);
		expect(submitted).toBe(11);
		// The queue then settles every frame in order. The forgotten frames' promises come first and
		// leave no record, so the tracked frames finish in turn and none is left unfinished.
		await finish(submitted);
		expect(completions.unfinished()).toBe(0);
		sums.add();
		expect(sums.sums[SUM_RECORDS]).toBeLessThanOrEqual(8);
	});
});

describe('the longest time that a lost GPU had a frame without a proof', () => {
	const metrics = () => createMetricsBuffer(false, 0);

	it('counts up to the loss for a frame that never finished', () => {
		const { queue } = fakeQueue();
		const completions = new QueueCompletion(queue, metrics());
		expect(completions.longestUnproved(0, -1)).toBeUndefined();
		now = 100;
		completions.afterSubmit(1);
		now = 400;
		completions.afterSubmit(2);
		expect(completions.longestUnproved(2130, 0)).toBe(2030);
	});

	it('does not believe a finished report that comes with the loss', async () => {
		const { queue, finish } = fakeQueue();
		const completions = new QueueCompletion(queue, metrics());
		completions.afterSubmit(1);
		now = 2040;
		await finish(1);
		expect(completions.longestUnproved(2041, -1)).toBe(2040);
	});

	it('leaves out a long frame that the GPU outlived', async () => {
		const { queue, finish } = fakeQueue();
		const completions = new QueueCompletion(queue, metrics());
		completions.afterSubmit(1);
		now = 2500;
		await finish(1);
		for (let frame = 2; frame < 200; frame++) {
			now += 10;
			completions.afterSubmit(frame);
			now += 6;
			await finish(1);
		}
		expect(completions.longestUnproved(now, -1)).toBe(6);
	});

	it('leaves out the frames from before the player came back', () => {
		const { queue } = fakeQueue();
		const completions = new QueueCompletion(queue, metrics());
		completions.afterSubmit(1);
		expect(completions.longestUnproved(600_000, 0)).toBeUndefined();
		now = 599_900;
		completions.afterSubmit(2);
		expect(completions.longestUnproved(600_000, 0)).toBe(100);
	});

	it('counts a WebGL2 frame up to the latest check of its fence', () => {
		const { gl } = fakeGl();
		const completions = new FenceCompletion(gl, metrics());
		now = 100;
		completions.afterSubmit(1);
		now = 116;
		completions.unfinished();
		// The game then asked for no frame for a minute, so nothing looked at the fence.
		expect(completions.longestUnproved(60_000, 0)).toBe(16);
		now = 2100;
		completions.unfinished();
		expect(completions.longestUnproved(2110, 0)).toBe(2000);
	});

	it('counts a WebGL2 frame up to the time its last early check was set for, and reads no clock there', () => {
		const { gl } = fakeGl();
		const completions = new FenceCompletion(gl, metrics());
		now = 100;
		completions.afterSubmit(1);
		now = 120;
		completions.unfinished();
		completions.afterSubmit(2);
		const lastDue = Math.max(...timers.map((timer) => timer.at));
		const clock = performance.now as unknown as Mock<() => number>;
		const readings = clock.mock.calls.length;
		// Each check runs 3 ms late, and finds both frames unfinished.
		for (const timer of timers.splice(0).sort((a, b) => a.at - b.at)) {
			now = timer.at + 3;
			timer.run();
		}
		expect(clock.mock.calls.length).toBe(readings);
		expect(completions.longestUnproved(60_000, 0)).toBe(lastDue - 100);
	});
});

describe('the frame windows that the quality governor reads', () => {
	/**
	 * A GPU that needs `gpuMs` for each frame, fed by a thread that submits a frame whenever fewer
	 * than two are unfinished, at each callback of a 60 Hz display. A list of frame times repeats,
	 * one entry a frame. `firstMs`, when given, is the first frame's time instead, as when a software
	 * GPU builds the first frame's pipelines while it draws it. Returns, for each one-second window,
	 * the frames submitted, tracked and completed, the completed rate, the mean and longest time
	 * from submit to completion, and the most frames that waited on the GPU at once.
	 */
	async function windows(gpuMs: number | readonly number[], seconds: number, firstMs?: number) {
		const frameMs = typeof gpuMs === 'number' ? [gpuMs] : gpuMs;
		const metrics = createMetricsBuffer(false, 0);
		const sums = new RingSums(metrics, Role.Completion);
		const { queue, finish, asked } = fakeQueue();
		const completions = new QueueCompletion(queue, metrics);
		const callbackMs = 1000 / 60;
		const results: {
			submitted: number;
			tracked: number;
			completed: number;
			fps: number;
			latencyMs: number;
			longestMs: number;
			mostInFlight: number;
		}[] = [];
		let frame = 0;
		let done = 0;
		let submittedBefore = 0;
		let mostInFlight = 0;
		let nextDone = Number.POSITIVE_INFINITY;
		/** When the GPU, starting at `at`, finishes the oldest frame that it has not finished. */
		const doneAfter = (at: number) =>
			at +
			(done === 0 && firstMs !== undefined ? firstMs : (frameMs[done % frameMs.length] as number));
		for (let callback = 1; callback <= seconds * 60; callback++) {
			const at = callback * callbackMs;
			// The GPU finishes its queued frames up to this callback, one after another.
			while (nextDone <= at) {
				now = nextDone;
				await finish(1);
				done++;
				nextDone = frame > done ? doneAfter(nextDone) : Number.POSITIVE_INFINITY;
			}
			now = at;
			if (completions.unfinished() < 2) {
				completions.afterSubmit(++frame);
				if (nextDone === Number.POSITIVE_INFINITY) nextDone = doneAfter(at);
				mostInFlight = Math.max(mostInFlight, frame - done);
			}
			sums.add();
			if (callback % 60 === 0) {
				const s = sums.sums;
				results.push({
					submitted: frame - submittedBefore,
					tracked: asked.count,
					completed: s[SUM_RECORDS] as number,
					fps: (1000 * (s[SUM_RECORDS] as number)) / (s[SUM_INTERVAL_MS] as number),
					latencyMs: (s[SUM_BUSY_MS] as number) / (s[SUM_RECORDS] as number),
					longestMs: s[SUM_LONGEST_BUSY_MS] as number,
					mostInFlight,
				});
				submittedBefore = frame;
				mostInFlight = 0;
				sums.clear();
			}
		}
		return results;
	}

	it('holds completions in every window while the GPU keeps up', async () => {
		for (const { fps, latencyMs } of await windows(5, 4)) {
			expect(fps).toBeCloseTo(60, 0);
			expect(latencyMs).toBeCloseTo(5, 0);
		}
	});

	it('shows the slower completed rate and the longer delay when the GPU falls behind', async () => {
		const results = await windows(40, 4);
		for (const { fps, latencyMs } of results.slice(1)) {
			expect(fps).toBeCloseTo(25, 0);
			// Two frames wait at most: a frame's delay stays under two of the GPU's frame times.
			expect(latencyMs).toBeGreaterThan(40);
			expect(latencyMs).toBeLessThan(80);
		}
	});

	/**
	 * Checks that after the first windows, at most two frames wait on the GPU at once, so each frame
	 * waits at most two of the GPU's frame times, and the thread submits frames no faster than the
	 * GPU finishes them.
	 */
	async function holdsTwo(gpuMs: number | readonly number[], seconds: number, skip: number) {
		const slowestMs = typeof gpuMs === 'number' ? gpuMs : Math.max(...gpuMs);
		const results = (await windows(gpuMs, seconds)).slice(skip);
		let submitted = 0;
		let completed = 0;
		for (const window of results) {
			submitted += window.submitted;
			completed += window.completed;
			expect(window.mostInFlight).toBeLessThanOrEqual(2);
			expect(window.longestMs).toBeLessThanOrEqual(2 * slowestMs);
		}
		expect(Math.abs(submitted - completed)).toBeLessThanOrEqual(2);
		return results;
	}

	it('holds two frames in flight when each takes most of a second', () => holdsTwo(600, 10, 1));

	// Until the first completion, the tracker cannot tell a slow GPU from a lost completion, so
	// a few frames go in at first and take some windows to finish.
	it('holds two frames in flight when each takes more than a second', () => holdsTwo(1200, 30, 10));

	it('holds two frames in flight when a quick frame comes before a slow one', () =>
		holdsTwo([700, 700, 150, 1150], 30, 1));

	it("holds two frames in flight on a GPU whose frame times vary as CI's software GPU's", async () => {
		// A completion about every 0.72 s, as CI's software GPU gives at the GPU-bound page's first
		// step, with frame times from 0.3 to 1.2 s.
		const results = await holdsTwo([640, 780, 420, 1160, 700, 560, 980, 300, 1050, 710], 60, 1);
		const completed = results.reduce((sum, window) => sum + window.completed, 0);
		expect(completed / results.length).toBeCloseTo(1000 / 730, 1);
	});

	it('holds two frames in flight when a frame takes almost four times as long as those before', () =>
		holdsTwo([400, 400, 400, 400, 400, 400, 400, 1550], 60, 1));

	it('tracks every frame and soon holds two in flight when the first frame takes seconds', async () => {
		// CI's software GPU builds the first frame's pipelines while it draws that frame, 4.3 s on a
		// busy runner, and then draws a frame in about 0.7 s. Until the first completion, the tracker
		// gave up a frame each second, and once its slots were full, frames that it could not track
		// went in at every callback. They kept the GPU busy for seconds, and the benchmark measured
		// no frame. Now it gives up frames after 1 and 3 s, so four frames wait at most.
		const results = await windows(700, 30, 4300);
		const last = results[results.length - 1];
		expect(last?.tracked).toBe(results.reduce((sum, window) => sum + window.submitted, 0));
		expect(Math.max(...results.map((window) => window.mostInFlight))).toBeLessThanOrEqual(4);
		// Once the GPU has drawn the frames that went in during the first frame, every second
		// completes frames, and two frames at most wait on the GPU.
		for (const window of results.slice(10)) {
			expect(window.completed).toBeGreaterThan(0);
			expect(window.mostInFlight).toBeLessThanOrEqual(2);
		}
	});
});

/** A WebGL2 context whose fences signal the set times after each was made, in turn. */
function timedFences(delaysMs: readonly number[]) {
	let made = 0;
	const gl = {
		SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
		SYNC_STATUS: 0x9114,
		SIGNALED,
		fenceSync: () => ({ due: now + (delaysMs[made++ % delaysMs.length] as number) }),
		flush() {},
		getSyncParameter: (fence: { due: number }) => (now >= fence.due ? SIGNALED : UNSIGNALED),
		deleteSync() {},
	};
	return gl as unknown as WebGL2RenderingContext;
}

/** A WebGPU queue whose reports of finished work come the set times after each ask, in turn. */
function timedQueue(delaysMs: readonly number[]) {
	let asked = 0;
	const waiting: { due: number; resolve: () => void }[] = [];
	const queue = {
		onSubmittedWorkDone: () =>
			new Promise<void>((resolve) => {
				waiting.push({ due: now + (delaysMs[asked++ % delaysMs.length] as number), resolve });
			}),
	};
	/** Settles the reports that are due. */
	const release = () => {
		for (let k = waiting.length - 1; k >= 0; k--) {
			const report = waiting[k];
			if (report && now >= report.due) {
				waiting.splice(k, 1);
				report.resolve();
			}
		}
	};
	return { queue: queue as unknown as GPUQueue, release, asked: () => asked };
}

/** A wait between attempts at a measure of the report delay. */
const pause = async () => {
	now += 250;
};

describe('the report delay', () => {
	it('times empty work on WebGPU on an idle thread, and publishes the least time', async () => {
		const { queue, release } = timedQueue([4, 2.5, 3, 6, 2.8]);
		const metrics = createMetricsBuffer(false, 0);
		const completions = new QueueCompletion(queue, metrics);
		let empties = 0;
		const next = async () => {
			now += 0.25;
			release();
		};
		expect(await completions.measureReport(() => empties++, next, pause)).toBe(2.5);
		expect([empties, new RefreshRate(metrics).reportMs]).toEqual([5, 2.5]);
	});

	it('counts no measure during which a frame was submitted', async () => {
		const { queue, release, asked } = timedQueue([4, 2, 9, 3, 3.5, 5]);
		const metrics = createMetricsBuffer(false, 0);
		const completions = new QueueCompletion(queue, metrics);
		const next = async () => {
			// A frame comes while the second measure waits behind nothing but its own empty work.
			if (asked() === 2) completions.afterSubmit(1);
			now += 0.25;
			release();
		};
		const settles = async () => {
			await pause();
			release();
		};
		expect(await completions.measureReport(() => {}, next, settles)).toBe(3);
	});

	it('counts no measure that another task of a busy start-up held, on either path', async () => {
		// Each hop of the first five attempts waits behind a task that holds the thread for 40 ms.
		const busy = (made: () => number) => (made() <= 5 ? 40 : 0);
		const gpu = timedQueue([2.5]);
		const metrics = createMetricsBuffer(false, 0);
		const queued = new QueueCompletion(gpu.queue, metrics);
		const hop = async () => {
			now += 0.25 + busy(gpu.asked);
			gpu.release();
		};
		expect(await queued.measureReport(() => {}, hop, pause)).toBe(2.5);
		let fences = 0;
		const gl = timedFences([2]);
		const sync = gl.fenceSync.bind(gl);
		gl.fenceSync = (...args) => {
			fences++;
			return sync(...args);
		};
		const fenced = new FenceCompletion(gl, createMetricsBuffer(false, 0));
		const next = async () => {
			now += 0.25 + busy(() => fences);
		};
		expect(await fenced.measureReport(next, pause)).toBeCloseTo(2, 5);
		// A thread busy at every attempt publishes no delay, and the readers take none from a frame.
		const always = timedQueue([2.5]);
		const none = createMetricsBuffer(false, 0);
		const held = async () => {
			now += 40;
			always.release();
		};
		expect(
			await new QueueCompletion(always.queue, none).measureReport(() => {}, held, pause),
		).toBeUndefined();
		expect(new RefreshRate(none).reportMs).toBe(0);
	});

	it('keeps the delay no longer than the least delay of a real frame', async () => {
		// A frame that finished before the measure bounds it.
		const early = createMetricsBuffer(false, 0);
		const first = new FenceCompletion(timedFences([1.5, 3, 3, 3, 3, 3]), early);
		first.afterSubmit(1);
		now += 1.6;
		first.unfinished();
		const hop = async () => {
			now += 0.25;
		};
		expect(await first.measureReport(hop, pause)).toBeCloseTo(1.6, 5);
		const metrics = createMetricsBuffer(false, 0);
		const completions = new FenceCompletion(timedFences([3, 3, 3, 3, 3, 1.5]), metrics);
		const next = async () => {
			now += 0.25;
		};
		expect(await completions.measureReport(next, pause)).toBeCloseTo(3, 5);
		// The news of this frame's finish came 1.6 ms after its submit, so the news takes no longer.
		completions.afterSubmit(1);
		now += 1.6;
		completions.unfinished();
		expect(new RefreshRate(metrics).reportMs).toBeCloseTo(1.6, 5);
		// A real frame faster than a later measure bounds that measure too.
		const later = new FenceCompletion(timedFences([4]), metrics);
		expect(await later.measureReport(next, pause)).toBeCloseTo(1.6, 5);
	});

	it('times a fence after no work on WebGL2, and offsets the early checks by it within its share', async () => {
		const metrics = createMetricsBuffer(false, 0);
		const completions = new FenceCompletion(timedFences([3, 2, 2.5, 4, 2.2]), metrics);
		const next = async () => {
			now += 0.25;
		};
		expect(await completions.measureReport(next, pause)).toBeCloseTo(2, 5);
		expect(new RefreshRate(metrics).reportMs).toBeCloseTo(2, 5);
		const due = () => timers.map((timer) => Math.round((timer.at - now) * 10) / 10);
		completions.afterSubmit(1);
		now += 30;
		timers = [];
		completions.afterSubmit(2);
		expect(due()).toEqual([5, 8, 11, 14, 17, 20]);
		// A report delay past a tenth of the time between submits waits that tenth only.
		new FrameRecorder(metrics, Role.Completion).setReportMs(4);
		now += 30;
		timers = [];
		completions.afterSubmit(3);
		expect(due()).toEqual([6, 9, 12, 15, 18, 21]);
	});

	it('keeps the least delay that any renderer published, as a later one can measure behind frames', async () => {
		const metrics = createMetricsBuffer(false, 0);
		const first = new FenceCompletion(timedFences([2]), metrics);
		const next = async () => {
			now += 0.25;
		};
		await first.measureReport(next, pause);
		const later = new FenceCompletion(timedFences([5]), metrics);
		expect(await later.measureReport(next, pause)).toBeCloseTo(2, 5);
		expect(new RefreshRate(metrics).reportMs).toBeCloseTo(2, 5);
		// A fence that never signals within the limit counts for nothing.
		const none = new FenceCompletion(
			timedFences([Number.POSITIVE_INFINITY]),
			createMetricsBuffer(false, 0),
		);
		expect(await none.measureReport(next, pause)).toBeUndefined();
	});

	it('ends the measure of the report delay at once when the context is lost', async () => {
		const metrics = createMetricsBuffer(false, 0);
		const gl = timedFences([2]);
		const over = new AbortController();
		let fences = 0;
		const sync = gl.fenceSync.bind(gl);
		gl.fenceSync = (...args) => {
			fences++;
			return sync(...args);
		};
		const completions = new FenceCompletion(gl, metrics, over.signal);
		let pauses = 0;
		// The first measure counts. The loss comes while the wait for the next attempt is under way,
		// and that wait never ends by itself.
		const measured = completions.measureReport(
			async () => {
				now += 0.25;
			},
			() => {
				pauses++;
				over.abort();
				return new Promise<void>(() => {});
			},
		);
		const waiting = Symbol('waiting');
		expect(
			await Promise.race([
				measured,
				new Promise<typeof waiting>((resolve) => setImmediate(() => resolve(waiting))),
			]),
		).toBe(2);
		expect([pauses, fences]).toEqual([1, 1]);
	});
});
