import { describe, expect, it } from 'bun:test';
import { CORE_NOT_COUNTED } from '../generated/core';
import { PASS_ROLE_NAMES } from '../generated/gpu';
import {
	gpuPassStats,
	secondRates,
	slowFrames,
	summarizeFrames,
	timerStep,
} from '../page/frame-stats';
import { QUALITY_SETTINGS } from '../quality/presets';
import {
	Counter,
	createMetricsBuffer,
	DRAWING_STEPS,
	DrawingSteps,
	FrameRecorder,
	GPU_TIMED_PASSES,
	headerTimes,
	MetricsReader,
	Phase,
	type RingRecords,
	RingSums,
	Role,
	SAMPLED_EVERY,
	SUM_BUSY_MS,
	SUM_COUNTERS,
	SUM_INTERVAL_MS,
	SUM_LONGEST_BUSY_MS,
	SUM_PHASES,
	SUM_RECORDS,
	sampleFrames,
	sampleGpuTimes,
	stepSharesDraw,
	threadRoles,
	UNTIMED,
} from './metrics';
import { ratePerSecond } from './stats';

function record(recorder: FrameRecorder, frame: number, busy: number, update = 0): void {
	recorder.begin(frame);
	if (update > 0) recorder.addPhase(Phase.Update, update);
	recorder.commit(busy);
}

describe('frame records', () => {
	it('keep costly timing on until the last of two overlapping measurements ends', () => {
		const buffer = createMetricsBuffer(true, 0);
		const recorder = new FrameRecorder(buffer, Role.Render);
		const first = new MetricsReader(buffer);
		const second = new MetricsReader(buffer);
		first.begin();
		second.begin();
		first.end();
		expect(recorder.measuring).toBe(true);
		second.end();
		expect(recorder.measuring).toBe(false);
	});

	it('read the figures that only the overlay shows only while a reader of the figures samples', () => {
		const buffer = createMetricsBuffer(true, 0);
		const recorder = new FrameRecorder(buffer, Role.Render);
		const measurement = new MetricsReader(buffer);
		measurement.begin();
		expect(recorder.measuring).toBe(true);
		expect(recorder.figures).toBe(false);
		sampleFrames(buffer, true);
		expect(recorder.figures).toBe(true);
		measurement.end();
		expect(recorder.measuring).toBe(true);
		sampleFrames(buffer, false);
		expect(recorder.measuring).toBe(false);
		expect(recorder.figures).toBe(false);
	});

	it('carry times, phases, counters and intervals from the writer to the reader', () => {
		const buffer = createMetricsBuffer(true, 2);
		const reader = new MetricsReader(buffer);
		reader.begin();
		const render = new FrameRecorder(buffer, Role.Render);
		render.begin(7);
		render.addPhase(Phase.Upload, 0.25);
		render.addPhase(Phase.Replay, 0.5);
		render.addPhase(Phase.Replay, 0.25);
		render.count(Counter.DrawCalls, 12);
		render.count(Counter.UploadBytes, 4800);
		render.interval(16.5);
		render.commit(1.5);
		reader.drain();
		const out = reader.records[Role.Render];
		expect(out?.frames).toEqual([7]);
		expect(out?.busy).toEqual([1.5]);
		expect(out?.intervals).toEqual([16.5]);
		expect(out?.phases[Phase.Upload]).toEqual([0.25]);
		expect(out?.phases[Phase.Replay]).toEqual([0.75]);
		expect(out?.counters[Counter.DrawCalls]).toEqual([12]);
		expect(out?.counters[Counter.UploadBytes]).toEqual([4800]);
		expect(reader.lost).toBe(0);
	});

	it('reads no pass slots from a ring other than the GPU ring, even at the end of the buffer', () => {
		const buffer = createMetricsBuffer(false, 2, 4);
		const reader = new MetricsReader(buffer);
		reader.begin();
		const rings = [Role.Sketch, Role.Render, Role.Gpu, Role.Completion, Role.Job, Role.Job + 1];
		for (const ring of rings) {
			const recorder = new FrameRecorder(buffer, ring);
			for (let frame = 1; frame <= 4; frame++) {
				recorder.begin(frame);
				recorder.commit(1);
			}
		}
		reader.end();
		for (const [ring, records] of reader.records.entries()) {
			expect(records.frames.length, `ring ${ring}`).toBe(4);
			const numbers = [
				records.busy,
				records.intervals,
				records.later,
				...records.phases,
				...records.counters,
				...records.gpuTimes,
				...records.passRoles,
				...records.scopes,
			];
			for (const values of numbers)
				expect(
					values.every((value) => Number.isFinite(value)),
					`ring ${ring}`,
				).toBe(true);
		}
		const sketch = reader.records[Role.Sketch] as RingRecords;
		expect(sketch.gpuTimes.every((values) => values.length === 0)).toBe(true);
		expect(sketch.passRoles.every((values) => values.length === 0)).toBe(true);
		expect(sketch.scopes.every((values) => values.length === 0)).toBe(true);
		expect(sketch.later).toEqual([]);
		const gpu = reader.records[Role.Gpu] as RingRecords;
		expect(gpu.gpuTimes.every((values) => values.length === 4)).toBe(true);
		expect(gpu.later).toHaveLength(4);
		expect(gpu.gpuTimes[0]?.every((value) => value === 0)).toBe(true);
	});

	it('skip records written before the measurement began', () => {
		const buffer = createMetricsBuffer(false, 0);
		const sketch = new FrameRecorder(buffer, Role.Sketch);
		record(sketch, 1, 1);
		const reader = new MetricsReader(buffer);
		reader.begin();
		record(sketch, 2, 2);
		reader.end();
		expect(reader.records[Role.Sketch]?.frames).toEqual([2]);
	});

	it('count records the writer overwrote before the reader drained them', () => {
		const buffer = createMetricsBuffer(true, 0, 4);
		const reader = new MetricsReader(buffer);
		reader.begin();
		const sketch = new FrameRecorder(buffer, Role.Sketch);
		for (let frame = 1; frame <= 10; frame++) record(sketch, frame, frame);
		reader.drain();
		expect(reader.records[Role.Sketch]?.frames).toEqual([7, 8, 9, 10]);
		expect(reader.lost).toBe(6);
	});

	it('drop a record that is being rewritten while the reader reads it', () => {
		const buffer = createMetricsBuffer(true, 0, 4);
		const reader = new MetricsReader(buffer);
		reader.begin();
		const sketch = new FrameRecorder(buffer, Role.Sketch);
		for (let frame = 1; frame <= 4; frame++) record(sketch, frame, frame);
		// The writer starts the fifth record in the slot of the first and has not finished it.
		sketch.begin(5);
		reader.drain();
		expect(reader.records[Role.Sketch]?.frames).toEqual([2, 3, 4]);
		expect(reader.lost).toBe(1);
	});

	it('turn costly timing on only while the page measures', () => {
		const buffer = createMetricsBuffer(true, 0);
		const gpu = new FrameRecorder(buffer, Role.Gpu);
		const reader = new MetricsReader(buffer);
		expect(gpu.measuring).toBe(false);
		reader.begin();
		expect(gpu.measuring).toBe(true);
		reader.end();
		expect(gpu.measuring).toBe(false);
	});

	it('reach the page after a hold, which steps every frame before the page reads any', () => {
		const buffer = createMetricsBuffer(true, 0, 4);
		const sketch = new FrameRecorder(buffer, Role.Sketch);
		const render = new FrameRecorder(buffer, Role.Render);
		for (let frame = 1; frame <= 6; frame++) record(sketch, frame, frame);
		record(render, 6, 2);
		const reader = new MetricsReader(buffer);
		const records = reader.readWritten();
		expect(records[Role.Sketch]?.frames).toEqual([3, 4, 5, 6]);
		expect(records[Role.Render]?.frames).toEqual([6]);
		expect(reader.lost).toBe(2);
		expect(render.measuring).toBe(false);
		const threads = threadRoles({
			latency: 'pipelined',
			renderThread: 'render-worker',
			jobWorkers: 0,
		});
		const held = summarizeFrames(records, threads);
		expect([held.frames, held.cpuMs.median, held.threads['render-worker']?.busyMs.median]).toEqual([
			1, 6, 2,
		]);
	});

	it('summarize one frame alone when a later frame follows it', () => {
		const buffer = createMetricsBuffer(true, 0);
		const sketch = new FrameRecorder(buffer, Role.Sketch);
		const render = new FrameRecorder(buffer, Role.Render);
		record(sketch, 30, 3);
		record(render, 30, 1);
		record(sketch, 31, 4);
		record(render, 31, 2);
		const records = new MetricsReader(buffer).readWritten();
		const threads = threadRoles({
			latency: 'pipelined',
			renderThread: 'render-worker',
			jobWorkers: 0,
		});
		const one = summarizeFrames(records, threads, 30);
		expect([one.frames, one.cpuMs.median, one.threads['render-worker']?.busyMs.median]).toEqual([
			1, 3, 1,
		]);
	});

	it('keep the time, the draw time, the pipelines and the skipped draws of the first frame only', () => {
		const buffer = createMetricsBuffer(true, 0);
		const render = new FrameRecorder(buffer, Role.Render);
		const reader = new MetricsReader(buffer);
		expect(reader.firstFrameTime).toBe(0);
		expect(reader.firstDrawMs).toBeNull();
		expect(reader.firstFramePipelines).toBeNull();
		expect(reader.firstFrameSkippedDraws).toBeNull();
		render.begin(1);
		render.count(Counter.SkippedDraws, 2);
		render.markFirstFrame(12.5, 68);
		render.commit(12.5);
		const first = reader.firstFrameTime;
		// A device that replaced a lost one draws a first frame of its own, which counts for nothing.
		render.begin(2);
		render.count(Counter.SkippedDraws, 5);
		render.markFirstFrame(3, 74);
		render.commit(3);
		expect(first).toBeGreaterThan(0);
		expect(reader.firstFrameTime).toBe(first);
		expect(reader.firstDrawMs).toBe(12.5);
		expect(reader.firstFramePipelines).toBe(68);
		expect(reader.firstFrameSkippedDraws).toBe(2);
	});

	it('keep the start and the length of the sketch setup, and the first builds, once', () => {
		const buffer = createMetricsBuffer(true, 0);
		const sketch = new FrameRecorder(buffer, Role.Sketch);
		const reader = new MetricsReader(buffer);
		expect([reader.setupStart, reader.setupMs, reader.warmUpStart]).toEqual([0, null, 0]);
		sketch.markSetupStart();
		const started = reader.setupStart;
		expect(started).toBeGreaterThan(0);
		expect(reader.setupMs).toBeNull();
		sketch.markSetupStart();
		sketch.markSetupDone(1200);
		sketch.markSetupDone(5);
		expect(reader.setupStart).toBe(started);
		expect(reader.setupMs).toBe(1200);
		expect(reader.setupEnd).toBe(started + 1200);
		expect(reader.warmUpEnd).toBe(0);
		sketch.markWarmUp(true);
		const warmUp = reader.warmUpStart;
		expect(reader.warmUpEnd).toBe(0);
		sketch.markWarmUp(false);
		expect(warmUp).toBeGreaterThan(0);
		expect(reader.warmUpStart).toBe(warmUp);
		expect(reader.warmUpMs).not.toBeNull();
		expect(reader.warmUpEnd).toBeCloseTo(warmUp + (reader.warmUpMs as number), 6);
	});

	it('keep when the setup’s textures decoded, uploaded and became resident, once', () => {
		const buffer = createMetricsBuffer(true, 0);
		const sketch = new FrameRecorder(buffer, Role.Sketch);
		const reader = new MetricsReader(buffer);
		expect([reader.setupEnd, reader.texturesDecodedTime]).toEqual([0, 0]);
		expect([reader.uploadDoneTime, reader.texturesResidentTime]).toEqual([0, 0]);
		sketch.markTexturesDecoded(250);
		sketch.markTexturesDecoded(900);
		expect(reader.texturesDecodedTime).toBe(performance.timeOrigin + 250);
		sketch.markUploadDone(300);
		sketch.markTexturesResident(400);
		sketch.markUploadDone(500);
		sketch.markTexturesResident(600);
		expect([reader.uploadDoneTime, reader.texturesResidentTime]).toEqual([
			performance.timeOrigin + 300,
			performance.timeOrigin + 400,
		]);
	});

	it('keep the first time of each start step of the thread that draws, noted before and after the buffer', () => {
		const buffer = createMetricsBuffer(true, 0);
		const reader = new MetricsReader(buffer);
		const steps = new DrawingSteps();
		steps.mark('request');
		steps.mark('device');
		expect(DRAWING_STEPS.map((step) => reader.drawingStep(step))).toEqual([0, 0, 0, 0, 0, 0]);
		steps.publish(headerTimes(buffer));
		const request = reader.drawingStep('request');
		expect(request).toBeGreaterThan(0);
		expect(reader.drawingStep('device')).toBeGreaterThanOrEqual(request);
		expect(reader.drawingStep('adapter')).toBe(0);
		steps.mark('renderer');
		const renderer = reader.drawingStep('renderer');
		expect(renderer).toBeGreaterThanOrEqual(request);
		// A renderer that a GPU loss replaces moves no step.
		steps.mark('renderer');
		steps.mark('request');
		expect([reader.drawingStep('renderer'), reader.drawingStep('request')]).toEqual([
			renderer,
			request,
		]);
		// The steps follow the header's other figures, which keep their places.
		const header = new Float64Array(buffer, 0, 8);
		expect([...header.subarray(2, 8)]).toEqual([0, 0, 0, 0, 0, 0]);
	});

	it('tell a setup that took no measurable time from one still running', () => {
		const buffer = createMetricsBuffer(false, 0);
		const sketch = new FrameRecorder(buffer, Role.Sketch);
		const reader = new MetricsReader(buffer);
		sketch.markSetupStart();
		sketch.markSetupDone(0);
		expect(reader.setupMs).toBeGreaterThan(0);
		expect(Math.round(reader.setupMs as number)).toBe(0);
	});

	it('sum the records of a window without turning costly timing on', () => {
		const buffer = createMetricsBuffer(true, 0, 4);
		const completion = new FrameRecorder(buffer, Role.Completion);
		record(completion, 1, 3);
		const sums = new RingSums(buffer, Role.Completion);
		for (let frame = 2; frame <= 3; frame++) {
			completion.begin(frame);
			completion.interval(frame * 10);
			completion.commit(frame);
		}
		sums.add();
		// The record written before the sums started stays out.
		expect([...sums.sums]).toEqual([2, 5, 3, 50]);
		expect(completion.measuring).toBe(false);
		sums.clear();
		sums.add();
		expect(sums.sums[SUM_RECORDS]).toBe(0);
		// Of the six records written before the next read, the ring still holds the last four.
		for (let frame = 4; frame <= 9; frame++) record(completion, frame, 1);
		sums.add();
		expect(sums.sums[SUM_RECORDS]).toBe(4);
		expect(sums.sums[SUM_BUSY_MS]).toBe(4);
		expect(sums.sums[SUM_LONGEST_BUSY_MS]).toBe(1);
		expect(sums.sums[SUM_INTERVAL_MS]).toBe(0);
	});

	it('count a record whose interval reaches the span apart from the sums', () => {
		const buffer = createMetricsBuffer(false, 0);
		const completion = new FrameRecorder(buffer, Role.Completion);
		const sums = new RingSums(buffer, Role.Completion, false, -1, false, 500);
		for (const [frame, interval, busy] of [
			[1, 16, 4],
			[2, 900, 2100],
			[3, 20, 5],
		] as const) {
			completion.begin(frame);
			completion.interval(interval);
			completion.commit(busy);
		}
		sums.add();
		// The frame that spanned a gap keeps its busy time in the longest only.
		expect([...sums.sums]).toEqual([2, 9, 2100, 36]);
		expect(sums.spans).toBe(1);
		sums.clear();
		expect(sums.spans).toBe(0);
	});

	it('count the records of the sums whose busy time passed a line', () => {
		const buffer = createMetricsBuffer(false, 0);
		const completion = new FrameRecorder(buffer, Role.Completion);
		const sums = new RingSums(buffer, Role.Completion, false, -1, false, 500);
		sums.lateMs = 10;
		for (const [frame, interval, busy] of [
			[1, 16, 4],
			[2, 16, 10],
			[3, 16, 16.7],
			[4, 900, 2100],
		] as const) {
			completion.begin(frame);
			completion.interval(interval);
			completion.commit(busy);
		}
		sums.add();
		// A record at the line is within it, and a frame that spanned a gap counts in neither.
		expect(sums.late).toBe(1);
		sums.clear();
		expect(sums.late).toBe(0);
		expect(sums.lateMs).toBe(10);
	});

	it('sum each phase and counter of a window with detail', () => {
		const buffer = createMetricsBuffer(false, 0);
		const render = new FrameRecorder(buffer, Role.Render);
		const plain = new RingSums(buffer, Role.Render);
		const detailed = new RingSums(buffer, Role.Render, true);
		for (let frame = 1; frame <= 2; frame++) {
			render.begin(frame);
			render.addPhase(Phase.Replay, frame * 0.5);
			render.count(Counter.DrawCalls, frame * 10);
			render.interval(16);
			render.commit(1);
		}
		plain.add();
		detailed.add();
		expect(plain.sums).toHaveLength(SUM_PHASES);
		expect(detailed.sums[SUM_RECORDS]).toBe(2);
		expect(detailed.sums[SUM_PHASES + Phase.Replay]).toBe(1.5);
		expect(detailed.sums[SUM_PHASES + Phase.Update]).toBe(0);
		expect(detailed.sums[SUM_COUNTERS + Counter.DrawCalls]).toBe(30);
		detailed.clear();
		expect(detailed.sums.every((sum) => sum === 0)).toBe(true);
	});

	it('leave a load-only frame out of the window sums', () => {
		const buffer = createMetricsBuffer(false, 0);
		const render = new FrameRecorder(buffer, Role.Render);
		const sums = new RingSums(buffer, Role.Render, true);
		// The load-only frame uploads for 5 ms and presents nothing.
		render.begin(1);
		render.count(Counter.LoadOnly, 1);
		render.interval(0);
		render.commit(5);
		render.begin(2);
		render.interval(16);
		render.commit(1);
		sums.add();
		expect(sums.sums[SUM_RECORDS]).toBe(1);
		expect(sums.sums[SUM_INTERVAL_MS]).toBe(16);
		expect(sums.sums[SUM_BUSY_MS]).toBe(1);
	});

	it('refuse a ring the buffer does not have', () => {
		expect(() => new FrameRecorder(createMetricsBuffer(true, 1), Role.Job + 1)).toThrow('no ring');
	});
});

describe('threadRoles', () => {
	it('places the sketch and render roles on the threads of each mode', () => {
		const roles = (latency: string, renderThread: string, jobWorkers = 0, sketchThread?: string) =>
			Object.fromEntries(threadRoles({ latency, renderThread, jobWorkers, sketchThread }));
		expect(roles('pipelined', 'render-worker', 2)).toEqual({
			'sketch-worker': [Role.Sketch],
			'render-worker': [Role.Render],
			'job-0': [Role.Job],
			'job-1': [Role.Job + 1],
		});
		expect(roles('pipelined', 'main')).toEqual({
			'sketch-worker': [Role.Sketch],
			main: [Role.Render],
		});
		expect(roles('low', 'sketch-worker')).toEqual({ 'sketch-worker': [Role.Sketch, Role.Render] });
		expect(roles('single', 'main')).toEqual({ main: [Role.Sketch, Role.Render] });
	});

	it('places the sketch on the page when the mode runs it there', () => {
		const roles = (latency: string, renderThread: string) =>
			Object.fromEntries(
				threadRoles({ latency, renderThread, jobWorkers: 1, sketchThread: 'main' }),
			);
		expect(roles('pipelined', 'render-worker')).toEqual({
			main: [Role.Sketch],
			'render-worker': [Role.Render],
			'job-0': [Role.Job],
		});
		expect(roles('low', 'main')).toEqual({ main: [Role.Sketch, Role.Render], 'job-0': [Role.Job] });
	});
});

describe('summarizeFrames', () => {
	/** Frames with these latency mode and drawing thread; the sketch counts `visible(frame)` entries. */
	function run(
		latency: string,
		renderThread: string,
		visible: (frame: number) => number = (frame) => 100 * frame,
	) {
		const buffer = createMetricsBuffer(true, 1);
		const reader = new MetricsReader(buffer);
		reader.begin();
		const sketch = new FrameRecorder(buffer, Role.Sketch);
		const render = new FrameRecorder(buffer, Role.Render);
		const job = new FrameRecorder(buffer, Role.Job);
		const gpu = new FrameRecorder(buffer, Role.Gpu);
		const completion = new FrameRecorder(buffer, Role.Completion);
		for (const [frame, busy] of [
			[1, 1],
			[2, 2],
			[3, 3],
			[4, 1],
		] as const) {
			sketch.begin(frame);
			sketch.addPhase(Phase.Update, busy);
			// Only the first frame rebuilt its draw tables.
			sketch.count(Counter.Rebuilds, frame === 1 ? 1 : 0);
			sketch.count(Counter.VisibleEntries, visible(frame));
			sketch.commit(busy);
			record(job, frame, 0.5);
		}
		for (const frame of [1, 2, 3]) {
			render.begin(frame);
			render.interval(frame === 1 ? 0 : 16);
			render.count(Counter.DrawCalls, 10);
			// The first frame built two pipelines, and the second skipped three draws of a third.
			render.count(Counter.Pipelines, frame === 1 ? 2 : 0);
			render.count(Counter.SkippedDraws, frame === 2 ? 3 : 0);
			render.commit(2);
			// The browser rounds the frame's timestamps to a step of 0.1 ms, which is the greatest
			// common divisor of the offsets that the record carries.
			gpu.begin(frame);
			gpu.gpuTick(100_000 * frame);
			gpu.commit(0.1 * frame);
			// The GPU finishes each frame 4 ms after its submit, 32 ms apart: half the presented rate.
			// Every completion record has an interval, since the first completion leaves none.
			completion.begin(frame);
			completion.interval(32);
			completion.commit(4);
		}
		reader.end();
		return summarizeFrames(reader.records, threadRoles({ latency, renderThread, jobWorkers: 1 }));
	}

	it('takes the busiest thread per frame, and joins frames the renderer drew', () => {
		const summary = run('pipelined', 'render-worker');
		expect(summary.frames).toBe(3);
		// Per frame: sketch 1, 2, 3; render 2, 2, 2; job 0.5 each.
		expect(summary.cpuMs.median).toBe(2);
		expect(summary.cpuMs.p99).toBeCloseTo(2.98, 9);
		expect(summary.cpuMsAllThreads.median).toBe(4.5);
		expect(Object.keys(summary.threads).sort()).toEqual([
			'job-0',
			'render-worker',
			'sketch-worker',
		]);
		expect(summary.threads['sketch-worker']?.phases.update?.median).toBe(2);
		expect(summary.intervalMs).toMatchObject({ count: 2, median: 16 });
		expect(summary.drawCalls.median).toBe(10);
		expect(summary.gpuMs?.count).toBe(3);
		expect(summary.gpuStepMs).toBeCloseTo(0.1, 6);
		expect(summary.presentedFps).toBeCloseTo(62.5, 6);
		expect(summary.completedFps).toBeCloseTo(31.25, 6);
		expect(summary.gpuLatencyMs).toMatchObject({ count: 3, median: 4 });
		expect(summary.rebuilds).toBe(1);
		expect([summary.pipelines, summary.skippedDraws]).toEqual([2, 3]);
		// Every frame the sketch computed counts its entries: 100, 200, 300 and 400.
		expect(summary.visibleEntries).toMatchObject({ count: 4, median: 250 });
	});

	it('reports no visible entries where the GPU culls', () => {
		expect(run('pipelined', 'render-worker', () => CORE_NOT_COUNTED).visibleEntries).toBeNull();
	});

	it('adds up roles that share a thread', () => {
		const summary = run('low', 'sketch-worker');
		// The sketch worker also draws: 1 + 2, 2 + 2, 3 + 2.
		expect(summary.cpuMs.median).toBe(4);
		expect(summary.threads['sketch-worker']?.busyMs.median).toBe(4);
	});

	it('leaves a load-only frame out of the frames', () => {
		const buffer = createMetricsBuffer(true, 0);
		const reader = new MetricsReader(buffer);
		reader.begin();
		const sketch = new FrameRecorder(buffer, Role.Sketch);
		const render = new FrameRecorder(buffer, Role.Render);
		for (const frame of [1, 2]) {
			sketch.begin(frame);
			sketch.commit(1);
			render.begin(frame);
			render.count(Counter.LoadOnly, frame === 1 ? 1 : 0);
			render.commit(2);
		}
		reader.end();
		const summary = summarizeFrames(
			reader.records,
			new Map([
				['sketch-worker', [Role.Sketch]],
				['render-worker', [Role.Render]],
			]),
		);
		expect(summary.frames).toBe(1);
	});
});

describe('gpuPassStats', () => {
	/** Reads back GPU records of frames whose passes are render passes where `render` says so. */
	function gpuRecords(
		frames: {
			copies: number;
			passes: number[];
			render: boolean[];
			frameMs: number;
			/** Each pass's label, in the order of the frame's passes. */
			roles?: number[];
			/** The figure of the passes after those timed one by one, where the frame has any. */
			later?: number;
		}[],
	) {
		const buffer = createMetricsBuffer(false, 0);
		const reader = new MetricsReader(buffer);
		reader.begin();
		const gpu = new FrameRecorder(buffer, Role.Gpu);
		frames.forEach(({ copies, passes, render, frameMs, roles, later }, index) => {
			gpu.begin(index + 1);
			let renderLow = 0;
			let renderHigh = 0;
			render.forEach((isRender, pass) => {
				if (!isRender) return;
				if (pass < 32) renderLow |= 1 << pass;
				else renderHigh |= 1 << (pass - 32);
			});
			gpu.gpuPasses(passes.length, renderLow, renderHigh);
			gpu.gpuTime(0, copies);
			passes.slice(0, GPU_TIMED_PASSES).forEach((ms, pass) => {
				gpu.gpuTime(1 + pass, ms);
				gpu.gpuPassRole(pass, roles?.[pass] ?? 0);
			});
			gpu.gpuLater(passes.length > GPU_TIMED_PASSES ? (later ?? 0) : UNTIMED);
			gpu.commit(frameMs);
		});
		reader.end();
		return reader.records[Role.Gpu] as RingRecords;
	}

	/** A pass label from the role's name and its place among the passes of that role. */
	function label(name: string, place = 0): number {
		const role = PASS_ROLE_NAMES.indexOf(name);
		if (role < 0) throw new Error(`no pass role ${name}`);
		return (role | (place << 16)) >>> 0;
	}

	it('names each pass by its kind and place, after the copies and before the gaps', () => {
		const parts = gpuPassStats(
			gpuRecords([
				{ copies: 0.25, passes: [0.5, 1], render: [false, true], frameMs: 2 },
				{ copies: 0.75, passes: [1.5, 2], render: [false, true], frameMs: 5 },
			]),
		);
		expect(parts?.map((part) => part.name)).toEqual([
			'copies',
			'compute 1',
			'render 1',
			'between passes',
		]);
		expect(parts?.[1]?.ms).toMatchObject({ count: 2, median: 1 });
		expect(parts?.[2]?.ms).toMatchObject({ count: 2, median: 1.5 });
		// Frame 1 leaves 2 - 0.25 - 0.5 - 1 = 0.25 ms between passes, frame 2 leaves 0.75 ms.
		expect(parts?.[3]?.ms.median).toBeCloseTo(0.5, 9);
	});

	it('names each pass by what it draws for rather than its slot', () => {
		const parts = gpuPassStats(
			gpuRecords([
				{
					copies: 0.1,
					passes: [0.4, 0.6, 0.2],
					render: [false, true, true],
					roles: [label('compute'), label('shadow cascade', 1), label('shadow hero')],
					frameMs: 1.3,
				},
			]),
		);
		expect(parts?.map((part) => part.name)).toEqual([
			'copies',
			'compute',
			'shadow cascade 1',
			'shadow hero',
			'between passes',
		]);
	});

	it('adds a role together across frames even where the pass moves slot', () => {
		// The far cascade draws in the first frame only, so the hero's pass lands one slot earlier
		// there. Both frames' cascade times belong to the cascade, not to a position.
		const parts = gpuPassStats(
			gpuRecords([
				{
					copies: 0,
					passes: [0.5, 0.7],
					render: [true, true],
					roles: [label('shadow cascade', 0), label('shadow hero')],
					frameMs: 1.2,
				},
				{
					copies: 0,
					passes: [0.3, 0.9],
					render: [true, true],
					roles: [label('shadow cascade', 0), label('final')],
					frameMs: 1.2,
				},
			]),
		);
		expect(parts?.map((part) => part.name)).toEqual([
			'copies',
			'shadow cascade 0',
			'shadow hero',
			'between passes',
			'final',
		]);
		expect(parts?.[1]?.ms).toMatchObject({ count: 2 });
		expect(parts?.[1]?.ms.median).toBeCloseTo(0.4, 6);
	});

	it('prints a place only where the role has one', () => {
		const parts = gpuPassStats(
			gpuRecords([
				{
					copies: 0,
					passes: [0.2, 0.3],
					render: [true, true],
					roles: [label('opaque'), label('opaque', 2)],
					frameMs: 0.5,
				},
			]),
		);
		expect(parts?.map((part) => part.name)).toEqual([
			'copies',
			'opaque',
			'opaque 2',
			'between passes',
		]);
	});

	it('counts passes of each kind apart, and reports no gap for a frame of one pass', () => {
		const three = gpuPassStats(
			gpuRecords([{ copies: 0, passes: [1, 1, 1], render: [true, false, true], frameMs: 3 }]),
		);
		expect(three?.map((part) => part.name)).toEqual([
			'copies',
			'render 1',
			'compute 1',
			'render 2',
			'between passes',
		]);
		const one = gpuPassStats(gpuRecords([{ copies: 0, passes: [1], render: [true], frameMs: 1 }]));
		expect(one?.map((part) => part.name)).toEqual(['copies', 'render 1']);
	});

	it('leaves out the copies where the browser gave no time for them', () => {
		const parts = gpuPassStats(
			gpuRecords([{ copies: UNTIMED, passes: [0.5, 1], render: [false, true], frameMs: 2 }]),
		);
		expect(parts?.map((part) => part.name)).toEqual(['compute 1', 'render 1', 'between passes']);
		expect(parts?.[2]?.ms.median).toBeCloseTo(0.5, 9);
	});

	it('leaves out a pass that the GPU left untimed, and the time between passes of its frame', () => {
		const parts = gpuPassStats(
			gpuRecords([
				{ copies: 0, passes: [0.5, UNTIMED], render: [false, true], frameMs: 2 },
				{ copies: 0, passes: [0.5, 1], render: [false, true], frameMs: 2 },
			]),
		);
		expect(parts?.map((part) => part.name)).toEqual([
			'copies',
			'compute 1',
			'render 1',
			'between passes',
		]);
		expect(parts?.[2]?.ms).toMatchObject({ count: 1, median: 1 });
		expect(parts?.[3]?.ms).toMatchObject({ count: 1 });
	});

	it('names only the passes timed alone, and gives null without GPU records', () => {
		const many = Array.from({ length: GPU_TIMED_PASSES + 2 }, () => 1);
		const parts = gpuPassStats(
			gpuRecords([
				{ copies: 0, passes: many, render: many.map(() => true), frameMs: 20, later: 2 },
			]),
		);
		expect(parts?.map((part) => part.name)).toEqual([
			'copies',
			...many.slice(0, GPU_TIMED_PASSES).map((_, pass) => `render ${pass + 1}`),
			'later passes',
			'between passes',
		]);
		expect(gpuPassStats(gpuRecords([]))).toBeNull();
	});

	it('keeps the render kind of each pass past the 32nd in a second mask word', () => {
		const passes = Array.from({ length: 40 }, () => 0.5);
		const render = passes.map((_, pass) => pass === 33 || pass === 35);
		const parts = gpuPassStats(gpuRecords([{ copies: 0.1, passes, render, frameMs: 20.1 }]));
		const names = (parts ?? [])
			.filter((part) => part.name !== 'copies' && part.name !== 'between passes')
			.map((part) => part.name);
		expect(names[0]).toBe('compute 1');
		expect(names[32]).toBe('compute 33');
		expect(names[33]).toBe('render 1');
		expect(names[34]).toBe('compute 34');
		expect(names[35]).toBe('render 2');
		expect(names[39]).toBe('compute 38');
	});

	it('keeps the passes after those timed one by one apart from the last timed pass', () => {
		const own = Array.from({ length: GPU_TIMED_PASSES }, (_, pass) => (pass + 1) * 0.5);
		const ownMs = own.reduce((sum, ms) => sum + ms, 0);
		const frameMs = 0.25 + ownMs + 11;
		const parts = gpuPassStats(
			gpuRecords([
				{
					copies: 0.25,
					passes: [...own, 5, 6],
					render: Array.from({ length: own.length + 2 }, () => true),
					frameMs,
					later: 11,
				},
			]),
		);
		const byName = new Map(parts?.map((part) => [part.name, part.ms.median]));
		// The last timed pass reports only its own time, and the two after it share one figure.
		expect(byName.get(`render ${GPU_TIMED_PASSES}`)).toBe(own[own.length - 1] as number);
		expect(byName.get('later passes')).toBe(11);
		expect(parts?.map((part) => part.name)).toEqual([
			'copies',
			...own.map((_, pass) => `render ${pass + 1}`),
			'later passes',
			'between passes',
		]);
		// The parts still cover the frame: the gap between them is what is left.
		expect(byName.get('between passes')).toBeCloseTo(0, 9);
	});

	it('times every pass of a frame with up to the limit, each with its own name and time', () => {
		const passes = Array.from({ length: GPU_TIMED_PASSES }, (_, pass) => pass + 0.25);
		const roles = passes.map((_, pass) => label('shadow cascade', pass));
		const parts = gpuPassStats(
			gpuRecords([
				{
					copies: 0.1,
					passes,
					render: passes.map(() => true),
					roles,
					frameMs: 0.1 + passes.reduce((sum, ms) => sum + ms, 0),
				},
			]),
		);
		const named =
			parts?.filter((part) => part.name !== 'copies' && part.name !== 'between passes') ?? [];
		expect(named.length).toBe(GPU_TIMED_PASSES);
		named.forEach((part, pass) => {
			expect(part.name).toBe(`shadow cascade ${pass}`);
			expect(part.ms.median).toBeCloseTo(passes[pass] as number, 9);
		});
	});
});

describe('slowFrames', () => {
	/** Present frames with the given intervals, and time the frames at `timed` with one pass each. */
	function frames(intervals: readonly number[], timed: readonly number[]) {
		const buffer = createMetricsBuffer(false, 0);
		const reader = new MetricsReader(buffer);
		reader.begin();
		const render = new FrameRecorder(buffer, Role.Render);
		const gpu = new FrameRecorder(buffer, Role.Gpu);
		intervals.forEach((ms, index) => {
			const frame = index + 1;
			render.begin(frame);
			render.interval(ms);
			render.commit(1);
			if (!timed.includes(frame)) return;
			gpu.begin(frame);
			gpu.gpuPasses(1, 1);
			gpu.gpuTime(0, 0);
			gpu.gpuTime(1, ms / 2);
			gpu.commit(ms / 2);
		});
		reader.end();
		return reader.records;
	}

	/** The threads of a one-threaded engine: the sketch and the renderer share the page's thread. */
	const THREADS = threadRoles({ latency: 'pipelined', renderThread: 'main', jobWorkers: 0 });

	it('reports each frame that broke the threshold with its own parts and neighbours', () => {
		const slow = slowFrames(frames([16, 70, 16, 16, 120], [1, 2, 3, 4, 5]), 50, THREADS);
		expect(slow.map((frame) => frame.frame)).toEqual([2, 5]);
		expect(slow[0]).toMatchObject({
			frame: 2,
			atMs: 86,
			intervalMs: 70,
			beforeMs: 16,
			afterMs: 16,
			first: false,
			gpuMs: 35,
		});
		expect(slow[0]?.parts?.map((part) => [part.name, part.ms])).toEqual([
			['copies', 0],
			['render 1', 35],
		]);
		// The last frame of the window has no frame after it.
		expect(slow[1]).toMatchObject({ frame: 5, atMs: 238, intervalMs: 120, afterMs: null });
		// The page's thread holds the frame's only record, and the frame spent its time outside the
		// engine's phases: the stall is not the sketch or the renderer's own work.
		expect(slow[0]?.threads).toEqual([{ name: 'main', busyMs: 1, phases: [] }]);
	});

	it('marks a slow first frame, and leaves the parts null where the timer skipped it', () => {
		const slow = slowFrames(frames([90, 16, 16], [2]), 50, THREADS);
		expect(slow).toHaveLength(1);
		expect(slow[0]).toMatchObject({ frame: 1, first: true, beforeMs: null, afterMs: 16 });
		expect(slow[0]?.gpuMs).toBeNull();
		expect(slow[0]?.parts).toBeNull();
	});

	it('reports nothing where no frame broke the threshold', () => {
		expect(slowFrames(frames([16, 16, 16], [1, 2, 3]), 50, THREADS)).toEqual([]);
	});
});

describe('secondRates', () => {
	/** Records presented frames and completions `intervals` apart, each list in its own ring. */
	function rates(presented: readonly number[], completed: readonly number[]) {
		const buffer = createMetricsBuffer(true, 1);
		const reader = new MetricsReader(buffer);
		reader.begin();
		const render = new FrameRecorder(buffer, Role.Render);
		const completion = new FrameRecorder(buffer, Role.Completion);
		presented.forEach((ms, frame) => {
			render.begin(frame);
			render.interval(ms);
			render.commit(1);
		});
		completed.forEach((ms, frame) => {
			completion.begin(frame);
			completion.interval(ms);
			completion.commit(1);
		});
		reader.end();
		return secondRates(reader.records);
	}

	it('counts the frames of each whole second, and leaves out the second that has not ended', () => {
		// 50 frames a second for 2 s, then 25 a second: frames at 10, 30 ... 1990, then 2030 ... 4030.
		const presented = [10, ...new Array(99).fill(20), ...new Array(51).fill(40)];
		// The GPU finishes the first second's frames in pairs: an interval of 0 joins the one before.
		const pairs = new Array(50).fill(0).map((_, i) => (i === 0 ? 20 : i % 2 === 0 ? 40 : 0));
		const seconds = rates(presented, [...pairs, ...new Array(151).fill(20)]);
		expect(seconds.map((s) => s.presentedFps)).toEqual([50, 50, 25, 25]);
		expect(seconds.map((s) => s.completedFps)).toEqual([50, 50, 50, 50]);
	});

	it('stops where the completions stop, and gives null rates without any', () => {
		const presented = [10, ...new Array(199).fill(20)];
		expect(rates(presented, [10, ...new Array(74).fill(20)])).toEqual([
			{ presentedFps: 50, completedFps: 50 },
		]);
		expect(rates(presented, [])).toEqual(
			new Array(3).fill({ presentedFps: 50, completedFps: null }),
		);
		expect(rates([], [])).toEqual([]);
	});
});

describe('ratePerSecond', () => {
	it('turns intervals into a rate, and gives null without them', () => {
		expect(ratePerSecond([16, 17, 17])).toBeCloseTo(60, 6);
		expect(ratePerSecond([])).toBeNull();
	});
});

describe('timerStep', () => {
	it('finds the step as the divisor of the offsets, and none when the times look exact', () => {
		// Every offset is a whole number of the browser's 65.536 us rounding steps.
		expect(timerStep([65536, 131072, 196608])).toBeCloseTo(0.065536, 9);
		// The frames' own steps may share a factor, and their divisor is still the browser's step.
		expect(timerStep([200_000, 300_000])).toBeCloseTo(0.1, 9);
		expect(timerStep([1, 2, 3])).toBeNull();
		expect(timerStep([0, 0])).toBeNull();
		expect(timerStep([])).toBeNull();
		expect(timerStep(undefined)).toBeNull();
	});
});

describe('SAMPLED_EVERY', () => {
	it('times frames in every phase of each far cascade interval', () => {
		const { min, max } = QUALITY_SETTINGS.farCascadeInterval.values;
		for (let interval = min; interval <= max; interval++) {
			const phases = new Set<number>();
			for (let k = 0; k < interval; k++) phases.add((k * SAMPLED_EVERY) % interval);
			expect([interval, phases.size]).toEqual([interval, interval]);
		}
	});
});

describe('the GPU timer and the threads of a round', () => {
	it('times one frame in a sampled run, and every frame while a reader asks for each', () => {
		const buffer = createMetricsBuffer(false, 0);
		const gpu = new FrameRecorder(buffer, Role.Gpu);
		const timed = () => [0, 1, 2, 3, 4].filter((drawn) => gpu.timesFrame(drawn, 2));
		expect(timed()).toEqual([]);
		sampleGpuTimes(buffer, true);
		expect(timed()).toEqual([0, 2, 4]);
		sampleGpuTimes(buffer, true, true);
		expect(timed()).toEqual([0, 1, 2, 3, 4]);
		sampleGpuTimes(buffer, false, true);
		expect(timed()).toEqual([0, 2, 4]);
	});

	it("knows where one thread runs both the sketch's step and the draw", () => {
		const mode = (latency: string, renderThread: string) =>
			stepSharesDraw(threadRoles({ latency, renderThread, jobWorkers: 1 }));
		expect(mode('single', 'main')).toBe(true);
		expect(mode('low', 'sketch-worker')).toBe(true);
		expect(mode('normal', 'render-worker')).toBe(false);
		expect(mode('normal', 'main')).toBe(false);
	});
});
