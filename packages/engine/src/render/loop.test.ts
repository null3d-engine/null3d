import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parseSwitches } from '../page/switches';
import { controlViews, createControlBuffer, frameLoadsOnly, Slot } from '../shared/control';
import { Counter, createMetricsBuffer, MetricsReader, Role } from '../shared/metrics';
import { setWakeByMessage } from '../shared/wake';
import type { SketchRunner } from '../sketch/runner';
import { runDirectLoop } from './direct-loop';
import {
	BuildStallProbe,
	BuildStallWatch,
	CAPTURE_WAIT_CALLBACKS,
	type FramePacing,
	HoldLoop,
	nextFrameTaken,
	PROBE_STALL_MS,
	type RenderLoop,
	runRenderLoop,
	wakeDelayMs,
} from './loop';
import type { FrameInput, Renderer } from './renderer';

/** Frame callbacks that the loops asked for, which the test runs in place of a display. */
let pending: FrameRequestCallback[] = [];
const browserRequest = globalThis.requestAnimationFrame;
const scope = globalThis as { requestAnimationFrame: (callback: FrameRequestCallback) => number };

beforeEach(() => {
	pending = [];
	scope.requestAnimationFrame = (callback) => pending.push(callback);
});

afterEach(() => {
	scope.requestAnimationFrame = browserRequest;
});

/** A display at `hz` that calls the loops `count` times; `before` runs ahead of each call. */
function refresh(hz: number, count: number, before: (call: number) => void = () => {}): void {
	for (let call = 0; call < count; call++) {
		before(call);
		const callbacks = pending;
		pending = [];
		for (const callback of callbacks) callback((call * 1000) / hz);
	}
}

/** The pipelines that the test renderer built up to its first drawn frame. */
const FIRST_FRAME_PIPELINES = 5;

/**
 * The control block, the metrics and a renderer that lists the frames it draws and the frames it
 * was asked to prepare. Its pipelines build while `builds.left` is above 0: each check of a frame
 * counts it down. With `builds.behind`, pipelines that no frame waits for build too.
 */
function setup(shared = false) {
	const control = createControlBuffer(shared);
	const metrics = createMetricsBuffer(false, 0);
	const drawn: number[] = [];
	const prepared: number[] = [];
	const builds = { left: 0, drawn: false, behind: false };
	const { slots } = controlViews(control);
	const renderer = {
		prepare(frame: number) {
			prepared.push(frame);
			if (builds.left > 0) builds.left--;
			// A load-only frame draws nothing, so it waits for no pipeline.
			return builds.drawn || builds.left === 0 || frameLoadsOnly(slots, frame);
		},
		get building() {
			return builds.left > 0 || builds.behind;
		},
		get holding() {
			return builds.left > 0;
		},
		drawFrame: (input: FrameInput) => {
			drawn.push(input.frame);
			if (builds.left === 0) builds.drawn = true;
		},
		get firstFramePipelines() {
			return builds.drawn ? FIRST_FRAME_PIPELINES : 0;
		},
		finished: () => Promise.resolve(),
		confirmLoss: () => Promise.resolve(undefined),
		resize() {},
	} as unknown as Renderer;
	Atomics.store(slots, Slot.Running, 1);
	return {
		control,
		metrics,
		slots,
		drawn,
		prepared,
		builds,
		renderer,
		reader: new MetricsReader(metrics),
	};
}

/** A sketch whose steps count frames from 1, and whose setup has run unless `started` is false. */
function countingSketch(started = true): SketchRunner & { started: boolean } {
	let frame = 0;
	return { step: () => ++frame, started } as unknown as SketchRunner & { started: boolean };
}

const DISPLAY_HZ = 60;
/** The refresh rate of a display twice as fast as the minimum frame rate that the engine defends. */
const FAST_DISPLAY_HZ = 120;
/** What the page hands the thread that draws at a minimum of 60, as the engine's start does. */
const { targetFps: MINIMUM_FPS, fps: CAP_AT_MINIMUM } = parseSwitches('?target-fps=60');
/** Callbacks the display makes: two refresh meter samples. */
const CALLBACKS = 64;
/** A worker's callbacks in a browser with no frame cap, 0.2 ms apart. */
const UNCAPPED_CALLBACK_HZ = 5000;

describe('the render loop', () => {
	let loop: RenderLoop | undefined;
	afterEach(() => loop?.stop());

	it('marks a stall of the builds ahead where the frames that it takes stop for long', () => {
		const { control, metrics, slots, renderer } = setup();
		let waits = false;
		const prepare = renderer.prepare.bind(renderer);
		renderer.prepare = (frame) => !waits && prepare(frame);
		loop = runRenderLoop(renderer, control, metrics, {});
		Atomics.store(slots, Slot.BuildingAhead, 1);
		let at = 0;
		/** Publishes a frame and calls the loop `ms` after the last call. */
		const call = (ms: number) => {
			at += ms;
			Atomics.add(slots, Slot.FramesPublished, 1);
			const callbacks = pending;
			pending = [];
			for (const callback of callbacks) callback(at);
		};
		for (let k = 0; k < 20; k++) call(1000 / DISPLAY_HZ);
		// A frame that waits for its own pipelines is no stall of the builds ahead.
		waits = true;
		call(1000 / DISPLAY_HZ);
		waits = false;
		call(600);
		expect(Atomics.load(slots, Slot.BuildsAheadStall)).toBe(0);
		call(1000 / DISPLAY_HZ);
		call(600);
		expect(Atomics.load(slots, Slot.BuildsAheadStall)).toBe(1);
		// It counts each stall while the builds run, and none once a pass of them ended.
		call(1000 / DISPLAY_HZ);
		call(600);
		expect(Atomics.load(slots, Slot.BuildsAheadStall)).toBe(2);
		Atomics.store(slots, Slot.BuildingAhead, 2);
		call(1000 / DISPLAY_HZ);
		call(600);
		expect(Atomics.load(slots, Slot.BuildsAheadStall)).toBe(2);
	});

	it('probes the builds for a stall while the first frame waits for its pipelines, and only then', async () => {
		const { control, metrics, slots, builds, renderer } = setup();
		const timed: number[] = [];
		let reportMs = PROBE_STALL_MS * 2;
		(renderer as unknown as { timeIdleWork: () => Promise<number> }).timeIdleWork = () => {
			timed.push(Atomics.load(slots, Slot.FramesPublished));
			return Promise.resolve(reportMs);
		};
		loop = runRenderLoop(renderer, control, metrics, {});
		Atomics.store(slots, Slot.StallProbe, 1);
		builds.left = 3;
		Atomics.store(slots, Slot.FramesPublished, 1);
		refresh(DISPLAY_HZ, 1);
		await Promise.resolve();
		// The first frame waits, so the probe times the GPU's report, which comes late: a stall.
		expect(timed).toEqual([1]);
		expect(Atomics.load(slots, Slot.StallProbe)).toBe(2);
		expect(Atomics.load(slots, Slot.BuildsAheadStall)).toBe(1);
		// Once a stall is known, it times nothing more.
		refresh(DISPLAY_HZ, 4);
		expect(timed).toEqual([1]);
		// A clean report marks nothing, and nothing is timed once the first frame drew.
		const clean = setup();
		const cleanTimed: number[] = [];
		reportMs = PROBE_STALL_MS / 10;
		(clean.renderer as unknown as { timeIdleWork: () => Promise<number> }).timeIdleWork = () => {
			cleanTimed.push(1);
			return Promise.resolve(reportMs);
		};
		loop.stop();
		loop = runRenderLoop(clean.renderer, clean.control, clean.metrics, {});
		Atomics.store(clean.slots, Slot.StallProbe, 1);
		clean.builds.left = 2;
		Atomics.store(clean.slots, Slot.FramesPublished, 1);
		refresh(DISPLAY_HZ, 1);
		await Promise.resolve();
		expect(cleanTimed.length).toBe(1);
		expect(Atomics.load(clean.slots, Slot.StallProbe)).toBe(1);
		expect(Atomics.load(clean.slots, Slot.BuildsAheadStall)).toBe(0);
		refresh(DISPLAY_HZ, 6);
		const afterFirst = cleanTimed.length;
		clean.builds.left = 2;
		Atomics.add(clean.slots, Slot.FramesPublished, 1);
		refresh(DISPLAY_HZ, 4);
		expect(cleanTimed.length).toBe(afterFirst);
	});

	it('probes a build that holds no frame before the first frame, as a compile can still freeze the thread', async () => {
		const { control, metrics, slots, builds, renderer } = setup();
		const timed: number[] = [];
		(renderer as unknown as { timeIdleWork: () => Promise<number> }).timeIdleWork = () => {
			timed.push(Atomics.load(slots, Slot.FramesPublished));
			return Promise.resolve(PROBE_STALL_MS * 2);
		};
		loop = runRenderLoop(renderer, control, metrics, {});
		Atomics.store(slots, Slot.StallProbe, 1);
		builds.behind = true;
		Atomics.store(slots, Slot.FramesPublished, 1);
		refresh(DISPLAY_HZ, 1);
		await Promise.resolve();
		expect(timed).toEqual([1]);
		expect(Atomics.load(slots, Slot.StallProbe)).toBe(2);
		expect(Atomics.load(slots, Slot.BuildsAheadStall)).toBe(1);
	});

	it('takes no reading from a renderer that cannot time idle work', async () => {
		const { control, metrics, slots, builds, renderer } = setup();
		expect('timeIdleWork' in renderer).toBe(false);
		loop = runRenderLoop(renderer, control, metrics, {});
		Atomics.store(slots, Slot.StallProbe, 1);
		builds.left = 3;
		Atomics.store(slots, Slot.FramesPublished, 1);
		refresh(DISPLAY_HZ, 2);
		await Promise.resolve();
		expect(Atomics.load(slots, Slot.StallProbeMs)).toBe(0);
		expect(Atomics.load(slots, Slot.StallProbe)).toBe(1);
		expect(Atomics.load(slots, Slot.BuildsAheadStall)).toBe(0);
	});

	it.each([
		['pipelined', false],
		['direct', true],
	] as const)(
		"leaves the frame callbacks' own work out of the probe's wait in the %s loop",
		async (_, direct) => {
			const { control, metrics, slots, builds, renderer } = setup();
			let report: (ms: number) => void = () => {};
			(renderer as unknown as { timeIdleWork: () => Promise<number> }).timeIdleWork = () =>
				new Promise((resolve) => {
					report = resolve;
				});
			// Each frame callback copies for a while, as a large texture's upload does.
			const prepare = renderer.prepare.bind(renderer);
			renderer.prepare = (frame) => {
				const until = performance.now() + 60;
				while (performance.now() < until) {}
				return prepare(frame);
			};
			loop = direct
				? runDirectLoop(countingSketch(false), renderer, control, metrics, {})
				: runRenderLoop(renderer, control, metrics, {});
			Atomics.store(slots, Slot.StallProbe, 1);
			builds.left = 10;
			Atomics.store(slots, Slot.FramesPublished, 1);
			refresh(DISPLAY_HZ, 3);
			// The report came within the line once the callbacks' work is left out. The timing starts
			// within the first callback, after its copy, so the two callbacks after it count.
			report(PROBE_STALL_MS + 100);
			await Promise.resolve();
			await Promise.resolve();
			expect(Atomics.load(slots, Slot.StallProbe)).toBe(1);
			expect(Atomics.load(slots, Slot.BuildsAheadStall)).toBe(0);
			expect(Atomics.load(slots, Slot.StallProbeMs)).toBeLessThanOrEqual(PROBE_STALL_MS - 20);
		},
	);

	it('draws nothing at a callback that finds no new frame', () => {
		const { control, metrics, slots, drawn, renderer } = setup();
		loop = runRenderLoop(renderer, control, metrics, {});
		Atomics.store(slots, Slot.FramesPublished, 1);
		refresh(DISPLAY_HZ, 10);
		expect(drawn).toEqual([1]);
		Atomics.store(slots, Slot.FramesPublished, 2);
		refresh(DISPLAY_HZ, 10);
		expect(drawn).toEqual([1, 2]);
		expect(Atomics.load(slots, Slot.FramePresented)).toBe(2);
		expect(Atomics.load(slots, Slot.FramesTaken)).toBe(2);
	});

	it('leaves a lost GPU to its recovery, and reports any other failure', async () => {
		const run = (lost: string | undefined) => {
			const { control, metrics, slots, renderer } = setup();
			const forged = renderer as unknown as {
				drawFrame: () => void;
				confirmLoss: (error: unknown) => Promise<string | undefined>;
			};
			const faults: unknown[] = [];
			forged.drawFrame = () => {
				throw new Error('GPUTexture.createView: Unable to create view.');
			};
			forged.confirmLoss = () => Promise.resolve(lost);
			const running = runRenderLoop(renderer, control, metrics, {}, undefined, (error) =>
				faults.push(error),
			);
			Atomics.store(slots, Slot.FramesPublished, 1);
			refresh(DISPLAY_HZ, 2);
			return { faults, running };
		};
		const lost = run('the GPU device was lost');
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(lost.faults).toEqual([]);
		lost.running.stop();
		const other = run(undefined);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(other.faults).toHaveLength(1);
		other.running.stop();
	});

	it('holds ?fps= and still measures the display from every callback', () => {
		const { control, metrics, slots, drawn, renderer, reader } = setup();
		loop = runRenderLoop(renderer, control, metrics, { fps: 30 });
		// A sketch fast enough to publish a new frame before every callback.
		refresh(DISPLAY_HZ, CALLBACKS, (call) => Atomics.store(slots, Slot.FramesPublished, call + 1));
		expect(drawn).toHaveLength(CALLBACKS / 2);
		expect(reader.refreshHz).toBe(DISPLAY_HZ);
	});

	it('draws at the rate of a display of 120 Hz with a minimum of 60', () => {
		const { control, metrics, slots, drawn, renderer, reader } = setup();
		expect(MINIMUM_FPS).toBe(60);
		loop = runRenderLoop(renderer, control, metrics, { fps: CAP_AT_MINIMUM });
		refresh(FAST_DISPLAY_HZ, CALLBACKS, (call) =>
			Atomics.store(slots, Slot.FramesPublished, call + 1),
		);
		expect(drawn).toHaveLength(CALLBACKS);
		expect(reader.refreshHz).toBe(FAST_DISPLAY_HZ);
	});

	it('takes and draws the first frame only once its pipelines are built', () => {
		const { control, metrics, slots, drawn, prepared, builds, renderer, reader } = setup();
		builds.left = 4;
		loop = runRenderLoop(renderer, control, metrics, {});
		Atomics.store(slots, Slot.FramesPublished, 1);
		refresh(DISPLAY_HZ, 3);
		// The sketch may not record the next frame yet, and warm-ups still wait.
		expect(drawn).toEqual([]);
		expect(Atomics.load(slots, Slot.FramesTaken)).toBe(0);
		expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBe(0);
		refresh(DISPLAY_HZ, 2);
		expect(drawn).toEqual([1]);
		expect(prepared).toEqual([1, 1, 1, 1]);
		expect(Atomics.load(slots, Slot.FramesTaken)).toBe(1);
		expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBe(1);
		expect(reader.warmUpMs).toBeGreaterThanOrEqual(0);
		expect(reader.firstFramePipelines).toBe(FIRST_FRAME_PIPELINES);
	});

	it('takes each frame as a load-only one while builds stall and the first sight is held', () => {
		const { control, metrics, slots, builds, renderer, reader } = setup();
		builds.left = 20;
		Atomics.store(slots, Slot.FirstSightHold, 1);
		Atomics.store(slots, Slot.BuildsAheadStall, 1);
		loop = runRenderLoop(renderer, control, metrics, {});
		refresh(DISPLAY_HZ, 6, (call) => {
			if (call === 0) Atomics.store(slots, Slot.FramesPublished, 1);
			if (call === 2) Atomics.store(slots, Slot.FramesPublished, 2);
		});
		// Both frames are taken while the first frame's pipelines still build, and neither shows.
		expect(Atomics.load(slots, Slot.FramesTaken)).toBe(2);
		expect(Atomics.load(slots, Slot.LoadFrame0 + 1)).toBe(1);
		expect(Atomics.load(slots, Slot.LoadFrame0)).toBe(2);
		expect(Atomics.load(slots, Slot.FramePresented)).toBe(0);
		expect(reader.firstFrameTime).toBe(0);
		// Once the hold ends, the next frame draws and shows.
		builds.left = 0;
		Atomics.store(slots, Slot.FirstSightHold, 0);
		refresh(DISPLAY_HZ, 3, (call) => {
			if (call === 0) Atomics.store(slots, Slot.FramesPublished, 3);
		});
		expect(Atomics.load(slots, Slot.FramePresented)).toBe(3);
		expect(Atomics.load(slots, Slot.LoadFrame0 + 1)).toBe(1);
	});

	it('takes and shows the first frame once its pipelines are built where no stall shows, held or not', () => {
		const { control, metrics, slots, drawn, builds, renderer } = setup();
		builds.left = 4;
		Atomics.store(slots, Slot.FirstSightHold, 1);
		loop = runRenderLoop(renderer, control, metrics, {});
		Atomics.store(slots, Slot.FramesPublished, 1);
		refresh(DISPLAY_HZ, 3);
		expect(Atomics.load(slots, Slot.FramesTaken)).toBe(0);
		refresh(DISPLAY_HZ, 2);
		expect(drawn).toEqual([1]);
		expect(Atomics.load(slots, Slot.FramePresented)).toBe(1);
		expect(Atomics.load(slots, Slot.LoadFrame0 + 1)).toBe(0);
	});

	it('presents no load-only frame, and leaves the first-frame signal for a frame that draws', () => {
		const { control, metrics, slots, drawn, renderer, reader } = setup();
		loop = runRenderLoop(renderer, control, metrics, {});
		// Frame 1 is odd, so its mark is in the odd parity's slot. Frame 2 draws, and frame 3 draws
		// after it.
		refresh(DISPLAY_HZ, 6, (call) => {
			if (call === 0) {
				Atomics.store(slots, Slot.LoadFrame0 + 1, 1);
				Atomics.store(slots, Slot.FramesPublished, 1);
			}
			if (call === 2) {
				Atomics.store(slots, Slot.LoadFrame0 + 1, 0);
				Atomics.store(slots, Slot.FramesPublished, 2);
			}
			if (call === 3) Atomics.store(slots, Slot.FramesPublished, 3);
		});
		expect(drawn).toEqual([1, 2, 3]);
		expect(Atomics.load(slots, Slot.FramePresented)).toBe(3);
		expect(reader.firstFrameTime).toBeGreaterThan(0);
	});

	it('records no interval over a load-only frame, and times the next drawn frame from the one after it', () => {
		const { control, metrics, slots, drawn, renderer, reader } = setup();
		loop = runRenderLoop(renderer, control, metrics, {});
		// Frame 1 draws. Frame 2, even, is load-only. Frames 3 and 4 draw.
		refresh(DISPLAY_HZ, 6, (call) => {
			if (call === 0) Atomics.store(slots, Slot.FramesPublished, 1);
			if (call === 1) {
				Atomics.store(slots, Slot.LoadFrame0, 2);
				Atomics.store(slots, Slot.FramesPublished, 2);
			}
			if (call === 2) {
				Atomics.store(slots, Slot.LoadFrame0, 0);
				Atomics.store(slots, Slot.FramesPublished, 3);
			}
			if (call === 3) Atomics.store(slots, Slot.FramesPublished, 4);
		});
		expect(drawn).toEqual([1, 2, 3, 4]);
		const render = reader.readWritten()[Role.Render];
		expect(render?.frames).toEqual([1, 2, 3, 4]);
		// The drawn frame after the uploads records no interval over them; the next frame times
		// from that drawn frame.
		expect(render?.intervals[2]).toBe(0);
		expect(render?.intervals[3]).toBeCloseTo(1000 / DISPLAY_HZ, 4);
		// The load-only frame carries its counter, which the frame sums read to leave it out.
		expect(render?.counters[Counter.LoadOnly]).toEqual([0, 1, 0, 0]);
	});

	it('lets a warm-up before the first frame wait only for the pipelines that the frames wait for', () => {
		const { control, metrics, slots, drawn, builds, renderer } = setup();
		builds.left = 1;
		builds.behind = true;
		loop = runRenderLoop(renderer, control, metrics, {});
		Atomics.store(slots, Slot.FramesPublished, 1);
		refresh(DISPLAY_HZ, 2);
		expect(drawn).toEqual([1]);
		expect(Atomics.load(slots, Slot.FramePipelinesBuilt)).toBe(1);
		// The frame builder hears of no frame drawn with every pipeline while any still builds, so
		// it draws again what that frame's skipped draws left out, as a cached shadow map.
		expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBe(0);
		// Once the first frame is on screen, the pipelines behind it count until they are built.
		refresh(DISPLAY_HZ, 1, () => Atomics.store(slots, Slot.FramesPublished, 2));
		expect(drawn).toEqual([1, 2]);
		expect(Atomics.load(slots, Slot.FramePipelinesBuilt)).toBe(1);
		expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBe(0);
		builds.behind = false;
		refresh(DISPLAY_HZ, 1, () => Atomics.store(slots, Slot.FramesPublished, 3));
		expect(Atomics.load(slots, Slot.FramePipelinesBuilt)).toBe(3);
		expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBe(3);
	});

	it('reports no pipelines built for frames that only load, until a frame of the device has drawn', () => {
		const { control, metrics, slots, drawn, renderer } = setup();
		loop = runRenderLoop(renderer, control, metrics, {});
		const show = (frame: number, loadsOnly: boolean) => {
			Atomics.store(slots, Slot.LoadFrame0 + (frame & 1), loadsOnly ? frame : 0);
			refresh(DISPLAY_HZ, 1, () => Atomics.store(slots, Slot.FramesPublished, frame));
			return [Slot.PipelinesBuilt, Slot.FramePipelinesBuilt].map((slot) =>
				Atomics.load(slots, slot),
			);
		};
		expect(show(1, true)).toEqual([0, 1]);
		expect(show(2, true)).toEqual([0, 2]);
		expect(show(3, false)).toEqual([3, 3]);
		expect(show(4, true)).toEqual([4, 4]);
		// A new GPU device starts both counts again, with a loop of its own.
		loop.stop();
		Atomics.store(slots, Slot.PipelinesBuilt, 0);
		Atomics.store(slots, Slot.FramePipelinesBuilt, 0);
		loop = runRenderLoop(renderer, control, metrics, {});
		expect(show(5, true)).toEqual([0, 5]);
		expect(show(6, false)).toEqual([6, 6]);
		expect(drawn).toEqual([1, 2, 3, 4, 5, 6]);
	});

	it('reports the pipelines built at a frame that only loads, once a frame drew while others built', () => {
		const { control, metrics, slots, builds, renderer } = setup();
		loop = runRenderLoop(renderer, control, metrics, {});
		builds.behind = true;
		Atomics.store(slots, Slot.FramesPublished, 1);
		refresh(DISPLAY_HZ, 1);
		expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBe(0);
		builds.behind = false;
		Atomics.store(slots, Slot.LoadFrame0, 2);
		Atomics.store(slots, Slot.FramesPublished, 2);
		refresh(DISPLAY_HZ, 1);
		expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBe(2);
	});

	it('draws later frames at once while their pipelines build, and reports them built after', () => {
		const { control, metrics, slots, drawn, builds, renderer } = setup();
		loop = runRenderLoop(renderer, control, metrics, {});
		Atomics.store(slots, Slot.FramesPublished, 1);
		refresh(DISPLAY_HZ, 1);
		// Frame 2 creates a pipeline, which builds while frames 2 to 4 are checked.
		builds.left = 4;
		refresh(DISPLAY_HZ, 3, (call) => Atomics.store(slots, Slot.FramesPublished, call + 2));
		expect(drawn).toEqual([1, 2, 3, 4]);
		expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBe(1);
		refresh(DISPLAY_HZ, 1, () => Atomics.store(slots, Slot.FramesPublished, 5));
		expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBe(5);
	});

	it('takes a frame of a device that the browser took away without waiting for it', () => {
		const { control, metrics, slots, drawn, prepared, builds, renderer } = setup();
		builds.left = 100;
		Atomics.store(slots, Slot.GpuEpoch, 1);
		loop = runRenderLoop(renderer, control, metrics, {});
		Atomics.store(slots, Slot.FramesPublished, 1);
		refresh(DISPLAY_HZ, 1);
		expect(Atomics.load(slots, Slot.FramesTaken)).toBe(1);
		expect(drawn).toEqual([]);
		expect(prepared).toEqual([]);
		expect(Atomics.load(slots, Slot.FramesSkipped)).toBe(1);
	});

	it('draws the frame it took when the next frame records a new plan during the wake', () => {
		const { control, metrics, slots, drawn, renderer } = setup();
		// The sketch thread's wake messages reach their sketched frames here, in place of another
		// worker that records the next frame as the wake reaches it.
		setWakeByMessage(true);
		try {
			const wake = {
				postMessage: () => {
					if (Atomics.load(slots, Slot.FramesTaken) !== 1) return;
					if (Atomics.load(slots, Slot.FramesPublished) !== 1) return;
					// The next frame's plan made its targets again, so its generation differs.
					Atomics.store(slots, Slot.PlanEpoch, 2);
					Atomics.store(slots, Slot.FramePlan0, 2);
					Atomics.store(slots, Slot.FramesPublished, 2);
				},
			};
			loop = runRenderLoop(renderer, control, metrics, {}, wake);
			// Frame 1 was recorded under the plan's first generation.
			Atomics.store(slots, Slot.PlanEpoch, 1);
			Atomics.store(slots, Slot.FramePlan0 + 1, 1);
			Atomics.store(slots, Slot.FramesPublished, 1);
			refresh(DISPLAY_HZ, 1);
			// The frame draws, though the wake recorded a newer plan before the loop drew it. The
			// capture that only that frame records would be lost otherwise.
			expect(drawn).toEqual([1]);
			expect(Atomics.load(slots, Slot.FramePresented)).toBe(1);
			expect(Atomics.load(slots, Slot.FramesSkipped)).toBe(0);
			refresh(DISPLAY_HZ, 1);
			expect(drawn).toEqual([1, 2]);
		} finally {
			setWakeByMessage(false);
		}
	});
});

describe('the hold loop', () => {
	it('draws the held frame once its pipelines are built', async () => {
		const { metrics, slots, drawn, builds, renderer } = setup();
		builds.left = 3;
		const hold = new HoldLoop(slots, renderer, metrics);
		Atomics.store(slots, Slot.FramesPublished, 7);
		const held = hold.drawHeld();
		refresh(DISPLAY_HZ, 2);
		expect(drawn).toEqual([]);
		refresh(DISPLAY_HZ, 2);
		await held;
		expect(drawn).toEqual([7]);
		expect(Atomics.load(slots, Slot.FramesTaken)).toBe(7);
	});

	it('uploads the textures sent before the held frame, and says so once each is done', async () => {
		const { metrics, slots, drawn, prepared, renderer, reader } = setup();
		const hold = new HoldLoop(slots, renderer, metrics);
		const sent = [-9, -8];
		for (const frame of sent) {
			Atomics.store(slots, Slot.LoadFrame0 + (frame & 1), frame);
			Atomics.store(slots, Slot.FramesPublished, frame);
			await Bun.sleep(20);
			expect(Atomics.load(slots, Slot.FramesTaken)).toBe(frame);
		}
		expect(drawn).toEqual(sent);
		expect(prepared).toEqual([]);
		expect(reader.firstFrameTime).toBe(0);
		Atomics.store(slots, Slot.FramesPublished, 1);
		const held = hold.drawHeld();
		refresh(DISPLAY_HZ, 2);
		await held;
		expect(drawn).toEqual([...sent, 1]);
		expect(reader.firstFrameTime).toBeGreaterThan(0);
	});

	it('draws both held frames when the later one records a newer plan', async () => {
		const { metrics, slots, drawn, renderer } = setup();
		const hold = new HoldLoop(slots, renderer, metrics);
		// The held scene recorded two frames. The first captures a probe, and the second turns the
		// capture views off, which changes the plan's texture list. Both draw, in that order: a held
		// frame that is skipped would lose the capture and the textures that only it made.
		Atomics.store(slots, Slot.HeldFrom, 1);
		Atomics.store(slots, Slot.FramePlan0 + 1, 1);
		Atomics.store(slots, Slot.FramePlan0, 2);
		Atomics.store(slots, Slot.PlanEpoch, 2);
		Atomics.store(slots, Slot.FramesPublished, 2);
		const held = hold.drawHeld();
		refresh(DISPLAY_HZ, 2);
		await held;
		expect(drawn).toEqual([1, 2]);
		expect(Atomics.load(slots, Slot.FramesSkipped)).toBe(0);
	});

	it('draws a later held frame only once no pipeline builds', async () => {
		const { metrics, slots, drawn, builds, renderer } = setup();
		const hold = new HoldLoop(slots, renderer, metrics);
		// A round of held frames goes on after the first: the second frame asks for pipelines that
		// build behind the first, as the bounce light's measure does. It draws once they are built,
		// as the sketch counted them when it recorded it, so every run draws the same frames.
		Atomics.store(slots, Slot.HeldFrom, 1);
		Atomics.store(slots, Slot.HeldRound, 1);
		Atomics.store(slots, Slot.FramesPublished, 1);
		const held = hold.drawHeld();
		refresh(DISPLAY_HZ, 1);
		expect(drawn).toEqual([1]);
		builds.left = 3;
		Atomics.store(slots, Slot.FramesPublished, 2);
		refresh(DISPLAY_HZ, 2);
		expect(drawn).toEqual([1]);
		refresh(DISPLAY_HZ, 1);
		expect(drawn).toEqual([1, 2]);
		expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBe(2);
		Atomics.store(slots, Slot.HeldRound, 0);
		refresh(DISPLAY_HZ, 1);
		await held;
		expect(drawn).toEqual([1, 2]);
	});

	it('draws a held frame while only the builds that no frame draws with go on', async () => {
		const { metrics, slots, drawn, builds, renderer } = setup();
		const hold = new HoldLoop(slots, renderer, metrics);
		// WebGL2 without background compiles keeps the programs of objects that no frame draws in a
		// queue, which compiles them only once a frame has drawn: a held frame that waited for
		// them would never draw.
		builds.behind = true;
		Atomics.store(slots, Slot.HeldFrom, 1);
		Atomics.store(slots, Slot.FramesPublished, 1);
		const held = hold.drawHeld();
		refresh(DISPLAY_HZ, 1);
		await held;
		expect(drawn).toEqual([1]);
	});

	it('keeps drawing held frames past the clock while each frame draws within it', async () => {
		const { metrics, slots, drawn, renderer } = setup();
		// Five held frames draw one per callback, slower in all than the clock, as a hold whose
		// rounds go on behind slow builds does.
		const hold = new HoldLoop(slots, renderer, metrics);
		Atomics.store(slots, Slot.HeldFrom, 3);
		Atomics.store(slots, Slot.FramesPublished, 7);
		const held = hold.drawHeld(40).then(
			() => 'resolved',
			(error: Error) => error.message,
		);
		for (let call = 0; call < 5; call++) {
			await new Promise((resolve) => setTimeout(resolve, 15));
			refresh(DISPLAY_HZ, 1);
		}
		expect(await held).toBe('resolved');
		expect(drawn).toEqual([3, 4, 5, 6, 7]);
	});

	it('fails by the clock when a held frame never finishes building, though callbacks come', async () => {
		const { metrics, slots, drawn, builds, renderer } = setup();
		builds.left = 1_000_000;
		const hold = new HoldLoop(slots, renderer, metrics);
		Atomics.store(slots, Slot.FramesPublished, 7);
		const held = hold.drawHeld(40).then(
			() => 'resolved',
			(error: Error) => error.message,
		);
		// The hold asks for callbacks for as long as it waits, so they keep coming until it ends.
		let settled: string | undefined;
		void held.then((message) => {
			settled = message;
		});
		let calls = 0;
		while (settled === undefined && calls < 40) {
			await new Promise((resolve) => setTimeout(resolve, 15));
			refresh(DISPLAY_HZ, 1);
			calls++;
		}
		expect(settled).toContain('no held frame drew within');
		expect(calls).toBeLessThan(40);
		expect(drawn).toEqual([]);
	});

	it('fails by the stopped clock when the page runs no callbacks', async () => {
		const { metrics, slots, renderer } = setup();
		const hold = new HoldLoop(slots, renderer, metrics);
		Atomics.store(slots, Slot.FramesPublished, 5);
		const ended = hold.drawHeld(5).then(
			() => 'resolved',
			(error: Error) => error.message,
		);
		// No refresh: the page's animation-frame clock stopped, as a hidden or throttled page's does.
		expect(await ended).toContain('the frame clock stopped');
	});
});

describe("a capture's wait for the next frame", () => {
	let loop: RenderLoop | undefined;
	afterEach(() => loop?.stop());

	/** Waits for the next frame, and reports whether the wait has ended. */
	function waitForFrame(slots: Int32Array): { ended: boolean } {
		const state = { ended: false };
		void nextFrameTaken(slots).then(() => {
			state.ended = true;
		});
		return state;
	}

	it('lets the loop take and draw its next frame before it ends', async () => {
		const { control, metrics, slots, drawn, renderer } = setup();
		loop = runDirectLoop(countingSketch(), renderer, control, metrics, {});
		refresh(DISPLAY_HZ, 3);
		const wait = waitForFrame(slots);
		await Promise.resolve();
		expect(wait.ended).toBe(false);
		refresh(DISPLAY_HZ, 1);
		await Promise.resolve();
		expect(wait.ended).toBe(true);
		expect(drawn).toEqual([1, 2, 3, 4]);
		expect(Atomics.load(slots, Slot.FramesTaken)).toBe(4);
	});

	it('waits on through callbacks that take no frame', async () => {
		const { control, metrics, slots, renderer } = setup();
		loop = runRenderLoop(renderer, control, metrics, {});
		Atomics.store(slots, Slot.FramesPublished, 1);
		refresh(DISPLAY_HZ, 1);
		const wait = waitForFrame(slots);
		refresh(DISPLAY_HZ, 5);
		await Promise.resolve();
		expect(wait.ended).toBe(false);
		Atomics.store(slots, Slot.FramesPublished, 2);
		refresh(DISPLAY_HZ, 1);
		await Promise.resolve();
		expect(wait.ended).toBe(true);
	});

	it('ends at once while the engine is paused or stopped', async () => {
		const { slots } = setup();
		Atomics.store(slots, Slot.Paused, 1);
		const paused = waitForFrame(slots);
		Atomics.store(slots, Slot.Paused, 0);
		Atomics.store(slots, Slot.Running, 0);
		const stopped = waitForFrame(slots);
		await Promise.resolve();
		expect([paused.ended, stopped.ended]).toEqual([true, true]);
	});

	it('fails by the stopped clock when no callback comes at all', async () => {
		const { slots } = setup();
		const ended = nextFrameTaken(slots, 5).then(
			() => 'resolved',
			(error: Error) => error.message,
		);
		expect(await ended).toContain('the frame clock stopped');
	});

	it('still captures a slow page whose callbacks come slowly', async () => {
		const { slots } = setup();
		const wait = nextFrameTaken(slots, 200).then(
			() => 'resolved',
			(error: Error) => error.message,
		);
		await new Promise((resolve) => setTimeout(resolve, 50));
		Atomics.add(slots, Slot.FramesTaken, 1);
		refresh(DISPLAY_HZ, 1);
		expect(await wait).toBe('resolved');
	});

	it('gives up when no frame comes, as after a sketch error', async () => {
		const { slots } = setup();
		const wait = waitForFrame(slots);
		refresh(DISPLAY_HZ, CAPTURE_WAIT_CALLBACKS - 1);
		await Promise.resolve();
		expect(wait.ended).toBe(false);
		refresh(DISPLAY_HZ, 1);
		await Promise.resolve();
		expect(wait.ended).toBe(true);
	});
});

describe('the direct loop', () => {
	let loop: RenderLoop | undefined;
	afterEach(() => loop?.stop());

	it('steps and draws nothing while the page pauses the engine', () => {
		const { control, metrics, slots, drawn, renderer } = setup();
		loop = runDirectLoop(countingSketch(), renderer, control, metrics, {});
		refresh(DISPLAY_HZ, 5);
		Atomics.store(slots, Slot.Paused, 1);
		refresh(DISPLAY_HZ, 5);
		expect(drawn).toEqual([1, 2, 3, 4, 5]);
		Atomics.store(slots, Slot.Paused, 0);
		refresh(DISPLAY_HZ, 2);
		expect(drawn).toEqual([1, 2, 3, 4, 5, 6, 7]);
	});

	it('holds ?fps= and still measures the display from every callback', () => {
		const { control, metrics, drawn, renderer, reader } = setup();
		loop = runDirectLoop(countingSketch(), renderer, control, metrics, { fps: 30 });
		refresh(DISPLAY_HZ, CALLBACKS);
		expect(drawn).toHaveLength(CALLBACKS / 2);
		expect(reader.refreshHz).toBe(DISPLAY_HZ);
	});

	it('draws at the rate of a display of 120 Hz with a minimum of 60', () => {
		const { control, metrics, drawn, renderer, reader } = setup();
		loop = runDirectLoop(countingSketch(), renderer, control, metrics, { fps: CAP_AT_MINIMUM });
		refresh(FAST_DISPLAY_HZ, CALLBACKS);
		expect(drawn).toHaveLength(CALLBACKS);
		expect(reader.refreshHz).toBe(FAST_DISPLAY_HZ);
	});

	it('gets no cap from the page but ?fps=, whatever minimum the page asks for', () => {
		const page = readFileSync(new URL('../page/engine.ts', import.meta.url), 'utf8');
		expect(page.match(/^\s*fps: .*$/gm)?.map((line) => line.trim())).toEqual([
			'fps: switches.fps,',
		]);
	});

	it('steps nothing before the setup has run, and draws the frames that its warm-ups publish', () => {
		const { control, metrics, slots, drawn, builds, renderer } = setup();
		const sketch = countingSketch(false);
		loop = runDirectLoop(sketch, renderer, control, metrics, {});
		refresh(DISPLAY_HZ, 3);
		expect(drawn).toEqual([]);
		// A warm-up records frame 1 itself; the loop draws it once its pipelines are built.
		builds.left = 2;
		Atomics.store(slots, Slot.FramesPublished, 1);
		refresh(DISPLAY_HZ, 1);
		expect(drawn).toEqual([]);
		refresh(DISPLAY_HZ, 1);
		expect(drawn).toEqual([1]);
		expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBe(1);
		sketch.started = true;
		refresh(DISPLAY_HZ, 2);
		// The sketch's own frames count from 1 in this fake: the loop steps and draws them.
		expect(drawn).toEqual([1, 1, 2]);
	});

	it("wakes the setup's code that waits for its frame to be taken", async () => {
		const { control, metrics, slots, renderer } = setup(true);
		loop = runDirectLoop(countingSketch(false), renderer, control, metrics, {});
		Atomics.store(slots, Slot.FramesPublished, 1);
		const wait = Atomics.waitAsync(slots, Slot.FramesTaken, 0, 1000);
		expect(wait.async).toBe(true);
		refresh(DISPLAY_HZ, 1);
		expect(await wait.value).toBe('ok');
	});

	it('steps no new frame while the frame it stepped waits for its pipelines', () => {
		const { control, metrics, drawn, builds, renderer } = setup();
		builds.left = 3;
		loop = runDirectLoop(countingSketch(), renderer, control, metrics, {});
		refresh(DISPLAY_HZ, 2);
		expect(drawn).toEqual([]);
		refresh(DISPLAY_HZ, 2);
		expect(drawn).toEqual([1, 2]);
	});
});

describe('the frames in flight', () => {
	let loop: RenderLoop | undefined;
	afterEach(() => loop?.stop());

	/** A renderer whose GPU finishes frames only when the test says so. */
	function slowGpu() {
		const parts = setup();
		const gpu = { unfinished: 0 };
		Object.assign(parts.renderer, {
			drawFrame: (input: FrameInput) => {
				parts.drawn.push(input.frame);
				gpu.unfinished++;
			},
			completions: { unfinished: () => gpu.unfinished },
		});
		return { ...parts, gpu };
	}

	it('takes no new frame while two frames are unfinished on the GPU', () => {
		const { control, metrics, slots, drawn, renderer, gpu } = slowGpu();
		loop = runRenderLoop(renderer, control, metrics, {});
		// A sketch fast enough to publish a new frame before every callback.
		const publish = (frame: number) => Atomics.store(slots, Slot.FramesPublished, frame);
		refresh(DISPLAY_HZ, 4, (call) => publish(call + 1));
		expect(drawn).toEqual([1, 2]);
		// The sketch waits for the frame it published to be taken.
		expect(Atomics.load(slots, Slot.FramesTaken)).toBe(2);
		gpu.unfinished--;
		refresh(DISPLAY_HZ, 1, () => publish(5));
		expect(drawn).toEqual([1, 2, 5]);
	});

	it("takes the setup's frames in the direct loop only when the GPU has room for them", () => {
		const { control, metrics, slots, drawn, renderer, gpu } = slowGpu();
		loop = runDirectLoop(countingSketch(false), renderer, control, metrics, {});
		// The setup publishes each frame once the one before it was taken, as the preset check does.
		refresh(DISPLAY_HZ, 4, () =>
			Atomics.store(slots, Slot.FramesPublished, Atomics.load(slots, Slot.FramesTaken) + 1),
		);
		expect(drawn).toEqual([1, 2]);
		gpu.unfinished = 0;
		refresh(DISPLAY_HZ, 1);
		expect(drawn).toEqual([1, 2, 3]);
	});

	it('steps the sketch of the direct loop only when the GPU has room for its frame', () => {
		const { control, metrics, drawn, renderer, gpu } = slowGpu();
		loop = runDirectLoop(countingSketch(), renderer, control, metrics, {});
		refresh(DISPLAY_HZ, 4);
		expect(drawn).toEqual([1, 2]);
		gpu.unfinished = 0;
		refresh(DISPLAY_HZ, 1);
		expect(drawn).toEqual([1, 2, 3]);
	});
});

describe('the wake-up before the next frame', () => {
	let loop: RenderLoop | undefined;
	afterEach(() => {
		loop?.stop();
		mock.restore();
	});

	/** Runs `start` on a display at `hz`, and returns the delays of the timers it set. */
	function wakeDelays(hz: number, start: () => RenderLoop): number[] {
		const delays: number[] = [];
		spyOn(globalThis, 'setTimeout').mockImplementation(((_handler: () => void, ms: number) =>
			delays.push(ms)) as unknown as typeof setTimeout);
		loop = start();
		refresh(hz, CALLBACKS);
		return delays;
	}

	it('gives the wake-up a delay in whole milliseconds, a few before the next callback', () => {
		expect(wakeDelayMs(60)).toBe(13);
		expect(wakeDelayMs(120)).toBe(4);
		// A display too fast for a wake-up ahead of its next callback gets none.
		expect(wakeDelayMs(360)).toBe(0);
	});

	it('sets no timer once the callbacks come too often for a wake-up', () => {
		const { control, metrics, renderer } = setup();
		const delays = wakeDelays(UNCAPPED_CALLBACK_HZ, () =>
			runRenderLoop(renderer, control, metrics, {}),
		);
		// The callbacks before the refresh meter's first measurement assume a 60 Hz display.
		expect(delays).toEqual(new Array(CALLBACKS / 2).fill(wakeDelayMs(60)));
	});

	it('wakes a worker before each callback, at the rate the refresh meter measured', () => {
		const { control, metrics, renderer } = setup();
		const hz = 120;
		const delays = wakeDelays(hz, () => runRenderLoop(renderer, control, metrics, {}));
		expect(delays).toHaveLength(CALLBACKS);
		// Until the refresh meter has its first samples, the wake-up assumes a 60 Hz display.
		expect(delays[0]).toBe(wakeDelayMs(60));
		expect(delays.at(-1)).toBe(wakeDelayMs(hz));
	});

	it('wakes the thread of the direct loop too', () => {
		const { control, metrics, renderer } = setup();
		const delays = wakeDelays(DISPLAY_HZ, () =>
			runDirectLoop(countingSketch(), renderer, control, metrics, {}),
		);
		expect(delays).toHaveLength(CALLBACKS);
	});

	it('sets no timer on a page, whose frame callbacks follow the display', () => {
		const { control, metrics, renderer } = setup();
		const scope = globalThis as { document?: unknown };
		scope.document = {};
		try {
			const delays = wakeDelays(DISPLAY_HZ, () => runRenderLoop(renderer, control, metrics, {}));
			expect(delays).toEqual([]);
		} finally {
			delete scope.document;
		}
	});
});

describe('the hold to the display rate', () => {
	let loop: RenderLoop | undefined;
	afterEach(() => loop?.stop());

	/** Safari runs a worker's frame callbacks from a timer, every 15 ms. */
	const TIMER_HZ = 1000 / 15;
	const CALLS = 640;
	/** Callbacks before the refresh meter's first measurement, which draw at the callbacks' rate. */
	const UNMEASURED = 40;

	/** Frames per second drawn after the refresh meter's first measurement. */
	function heldRate(drawn: number[], callbackHz: number): number {
		const held = drawn.filter((frame) => frame > UNMEASURED).length;
		return (held * callbackHz) / (CALLS - UNMEASURED);
	}

	/** Runs the render loop with a sketch that publishes a frame before every callback. */
	function runTimed(displayHz: number, callbackHz: number): number[] {
		const { control, metrics, slots, drawn, renderer } = setup();
		Atomics.store(slots, Slot.DisplayInterval, Math.round(1_000_000 / displayHz));
		loop = runRenderLoop(renderer, control, metrics, {});
		refresh(callbackHz, CALLS, (call) => Atomics.store(slots, Slot.FramesPublished, call + 1));
		return drawn;
	}

	it('holds a worker whose callbacks come from a timer to the display rate that the page measured', () => {
		const drawn = runTimed(60, TIMER_HZ);
		expect(heldRate(drawn, TIMER_HZ)).toBeCloseTo(60, 0);
		// Until the meter has measured, every callback draws.
		expect(drawn.filter((frame) => frame <= 32)).toHaveLength(32);
	});

	it('draws at every timer callback when the display is faster than the timer', () => {
		expect(runTimed(72, TIMER_HZ)).toHaveLength(CALLS);
	});

	it('draws at every callback of a browser with no frame cap, and records the page rate', () => {
		// Chrome without vsync calls a worker thousands of times a second, and the page that draws
		// nothing 48 times.
		const { control, metrics, slots, drawn, renderer, reader } = setup();
		Atomics.store(slots, Slot.DisplayInterval, Math.round(1_000_000 / 48));
		loop = runRenderLoop(renderer, control, metrics, {});
		refresh(UNCAPPED_CALLBACK_HZ, CALLS, (call) =>
			Atomics.store(slots, Slot.FramesPublished, call + 1),
		);
		expect(drawn).toHaveLength(CALLS);
		expect(reader.refreshHz).toBe(48);
	});

	it('draws the direct loop at every callback of a browser with no frame cap too', () => {
		const { control, metrics, slots, drawn, renderer } = setup();
		Atomics.store(slots, Slot.DisplayInterval, Math.round(1_000_000 / 48));
		loop = runDirectLoop(countingSketch(), renderer, control, metrics, {});
		refresh(UNCAPPED_CALLBACK_HZ, CALLS);
		expect(drawn).toHaveLength(CALLS);
	});

	it('leaves a worker whose callbacks follow the display alone, whatever rate the page measured', () => {
		// A busy page thread can measure a slower rate than the display runs at.
		expect(runTimed(30, 60)).toHaveLength(CALLS);
	});

	/**
	 * Runs the render loop's callbacks at each rate of `rates` in turn, `CALLS` times each, with the
	 * page's measurement of a display at `displayHz`, and returns the refresh rate that the metrics
	 * held at the end of each rate.
	 */
	function recordedRates(displayHz: number, rates: number[]): number[] {
		const { control, metrics, slots, renderer, reader } = setup();
		Atomics.store(slots, Slot.DisplayInterval, Math.round(1_000_000 / displayHz));
		loop = runRenderLoop(renderer, control, metrics, {});
		let time = 0;
		return rates.map((hz) => {
			for (let call = 0; call < CALLS; call++) {
				time += 1000 / hz;
				const callbacks = pending;
				pending = [];
				for (const callback of callbacks) callback(time);
			}
			return reader.refreshHz;
		});
	}

	it("records the page's display rate once a timer runs the worker's callbacks", () => {
		// While the worker waits for the GPU, Safari's timer calls it less often: at 45 or at 48
		// times a second, the rate of no display or of one. The frame budget still follows the display.
		expect(recordedRates(60, [TIMER_HZ, 45, 48])).toEqual([60, 60, 60]);
	});

	it('records the rate of callbacks that follow the display, whatever rate the page measured', () => {
		expect(recordedRates(30, [60, 120])).toEqual([60, 120]);
	});

	it('holds the direct loop to the display rate too', () => {
		const { control, metrics, slots, drawn, renderer } = setup();
		Atomics.store(slots, Slot.DisplayInterval, Math.round(1_000_000 / 60));
		loop = runDirectLoop(countingSketch(), renderer, control, metrics, {});
		refresh(TIMER_HZ, CALLS);
		expect(heldRate(drawn, TIMER_HZ)).toBeCloseTo(60, 0);
	});

	it('does not hold the frames of the page, whose callbacks follow the display', () => {
		const scope = globalThis as { document?: unknown };
		scope.document = {};
		try {
			expect(runTimed(60, TIMER_HZ)).toHaveLength(CALLS);
		} finally {
			delete scope.document;
		}
	});
});

describe("the display's rate on the page's thread", () => {
	let loop: RenderLoop | undefined;
	const scope = globalThis as { document?: unknown };
	beforeEach(() => {
		scope.document = {};
	});
	afterEach(() => {
		loop?.stop();
		delete scope.document;
	});

	const DISPLAY_MS = 1000 / 72;
	/** Callbacks before the sketch publishes its first frame, as while the pipelines build. */
	const IDLE = 20;
	const CALLS = 600;

	/**
	 * Runs the render loop on the page, with callbacks as Safari's page makes them while the GPU
	 * falls behind: the callback after one that drew a frame comes `drawnMs` later, at no refresh.
	 * The callback after one that drew nothing comes at the display's next refresh, part of a
	 * refresh later when the one before it drew, and a whole refresh later when it drew nothing too.
	 * Each callback after the first `idle` finds a new frame. `run` makes `calls` callbacks and
	 * returns how many of those that found a frame drew nothing.
	 */
	function slowedPage(pacing: FramePacing = {}, idle = IDLE) {
		const { control, metrics, slots, drawn, renderer, reader } = setup();
		loop = runRenderLoop(renderer, control, metrics, pacing);
		let call = 0;
		let time = 0;
		let lastDrew = false;
		const run = (calls: number, drawnMs: number, displayMs = DISPLAY_MS) => {
			let skipped = 0;
			for (const end = call + calls; call < end; call++) {
				const found = call >= idle;
				if (found) Atomics.store(slots, Slot.FramesPublished, call + 1);
				const before = drawn.length;
				const callbacks = pending;
				pending = [];
				for (const callback of callbacks) callback(time);
				const drew = drawn.length > before;
				if (found && !drew) skipped++;
				time += drew ? drawnMs : lastDrew ? displayMs / 2 : displayMs;
				lastDrew = drew;
			}
			return skipped;
		};
		return { run, drawn, reader };
	}

	/** Runs `slowedPage` for `CALLS` callbacks whose frames come `drawnMs` apart. */
	function runSlowed(drawnMs: number, idle = IDLE, pacing: FramePacing = {}) {
		const page = slowedPage(pacing, idle);
		const skipped = page.run(CALLS, drawnMs);
		return { skipped, refreshHz: page.reader.refreshHz };
	}

	it('records the display rate while slowed callbacks draw every frame', () => {
		// Safari's page callbacks at 34 a second under the hold's load, on a 72 Hz display.
		const { skipped, refreshHz } = runSlowed(1000 / 34);
		expect(refreshHz).toBe(72);
		// Pairs of callbacks draw nothing now and then, so the interval after them measures the display.
		expect(skipped).toBeGreaterThan(0);
		expect(skipped % 2).toBe(0);
	});

	it('measures the display through such callbacks when every callback found a frame', () => {
		expect(runSlowed(1000 / 34, 0).refreshHz).toBe(72);
	});

	it('spaces the checks out while the display keeps its rate', () => {
		const page = slowedPage();
		page.run(3000, 1000 / 34);
		// The stretch between checks has grown to its longest: one pair in about 242 callbacks.
		const skipped = page.run(2420, 1000 / 34);
		expect(skipped).toBeGreaterThanOrEqual(18);
		expect(skipped).toBeLessThanOrEqual(22);
		expect(page.reader.refreshHz).toBe(72);
	});

	it('checks often again once the display turns slower', () => {
		const page = slowedPage();
		page.run(3000, 1000 / 34);
		// A window moved to a 30 Hz screen while the frames run at 20 a second. At the longest
		// stretch, 8 checks would take some 1,900 callbacks.
		page.run(800, 1000 / 20, 1000 / 30);
		expect(page.reader.refreshHz).toBe(30);
	});

	it('makes no checks with ?display-check=off', () => {
		const { skipped, refreshHz } = runSlowed(1000 / 34, IDLE, { displayChecks: false });
		expect(skipped).toBe(0);
		// The callbacks before the first frame drew nothing, and measured the display.
		expect(refreshHz).toBe(72);
	});

	it('keeps the rate of callbacks that ran at the display rate once they slow', () => {
		// The page's thread runs the sketch and draws from the first callback on, so no callback
		// drew nothing before the load came.
		const { control, metrics, renderer, reader } = setup();
		loop = runDirectLoop(countingSketch(), renderer, control, metrics, {});
		let time = 0;
		const run = (calls: number, ms: number) => {
			for (let call = 0; call < calls; call++) {
				const callbacks = pending;
				pending = [];
				for (const callback of callbacks) callback(time);
				time += ms;
			}
		};
		run(CALLBACKS, DISPLAY_MS);
		expect(reader.refreshHz).toBe(72);
		// A sketch that spins for two refreshes slows every callback that steps it.
		run(CALLBACKS, 1000 / 28);
		expect(reader.refreshHz).toBe(72);
	});

	it('draws every callback where the callbacks keep the display rate', () => {
		const { skipped, refreshHz } = runSlowed(DISPLAY_MS);
		expect(refreshHz).toBe(72);
		expect(skipped).toBe(0);
	});

	it('follows a display that turns slower, then draws every callback again', () => {
		const { control, metrics, slots, drawn, renderer, reader } = setup();
		loop = runRenderLoop(renderer, control, metrics, {});
		let time = 0;
		const run = (calls: number, ms: number, publish: boolean) => {
			for (let call = 0; call < calls; call++) {
				if (publish) Atomics.store(slots, Slot.FramesPublished, drawn.length + 1);
				const callbacks = pending;
				pending = [];
				for (const callback of callbacks) callback(time);
				time += ms;
			}
		};
		run(CALLS, DISPLAY_MS, false);
		expect(reader.refreshHz).toBe(72);
		// A window moved to a 30 Hz screen: every callback comes 33 ms after the last.
		run(CALLS, 1000 / 30, true);
		expect(reader.refreshHz).toBe(30);
		const before = drawn.length;
		run(CALLS, 1000 / 30, true);
		expect(drawn.length - before).toBe(CALLS);
	});
});

describe('BuildStallProbe', () => {
	/**
	 * The probe's slot, the count of stalls, the timings and the longest wait after one timing whose
	 * report took `ms`, while the thread's own work took `ownMs`.
	 */
	const probe = async (ms: number | undefined, asked = 1, known = 0, ownMs = 0) => {
		const { slots } = controlViews(createControlBuffer(false));
		Atomics.store(slots, Slot.StallProbe, asked);
		Atomics.store(slots, Slot.BuildsAheadStall, known);
		let timings = 0;
		const stall = new BuildStallProbe(slots, () => {
			timings++;
			return Promise.resolve(ms);
		});
		// The thread's own work, as a frame callback of `spent` ms on the page's clock.
		let clock = 0;
		const now = spyOn(performance, 'now').mockImplementation(() => clock);
		const callback = (spent: number) => {
			stall.beginWork();
			clock += spent;
			stall.endWork();
		};
		// Work before the timing is no part of it.
		callback(PROBE_STALL_MS);
		stall.step();
		// One timing runs at a time.
		stall.step();
		callback(ownMs);
		now.mockRestore();
		await Promise.resolve();
		await Promise.resolve();
		return [
			Atomics.load(slots, Slot.StallProbe),
			Atomics.load(slots, Slot.BuildsAheadStall),
			timings,
			Atomics.load(slots, Slot.StallProbeMs),
		];
	};

	it('marks a stall where the GPU reports late, and nothing for a prompt report or none', async () => {
		expect(await probe(PROBE_STALL_MS + 1)).toEqual([2, 1, 1, PROBE_STALL_MS + 1]);
		expect(await probe(PROBE_STALL_MS)).toEqual([1, 0, 1, PROBE_STALL_MS]);
		expect(await probe(undefined)).toEqual([1, 0, 1, 0]);
		// A prompt report still shows that the probe ran.
		expect(await probe(0.2)).toEqual([1, 0, 1, 1]);
	});

	it("leaves the thread's own work out of the wait, as a texture copy that holds the report", async () => {
		expect(await probe(PROBE_STALL_MS + 300, 1, 0, 400)).toEqual([1, 0, 1, PROBE_STALL_MS - 100]);
		expect(await probe(PROBE_STALL_MS + 300, 1, 0, 200)).toEqual([2, 1, 1, PROBE_STALL_MS + 100]);
	});

	it('keeps the longest wait of its timings, not the last', async () => {
		const { slots } = controlViews(createControlBuffer(false));
		Atomics.store(slots, Slot.StallProbe, 1);
		const reports = [300, 40, 120];
		const stall = new BuildStallProbe(slots, () => Promise.resolve(reports.shift()));
		for (let k = 0; k < 3; k++) {
			stall.step();
			await Promise.resolve();
			await Promise.resolve();
		}
		expect(reports).toEqual([]);
		expect(Atomics.load(slots, Slot.StallProbeMs)).toBe(300);
	});

	it('times nothing where the sketch asked for no probe, or where a stall is known', async () => {
		expect(await probe(PROBE_STALL_MS * 4, 0)).toEqual([0, 0, 0, 0]);
		expect(await probe(PROBE_STALL_MS * 4, 1, 1)).toEqual([1, 1, 0, 0]);
	});
});

describe('BuildStallWatch', () => {
	/** Whether the watch marks a stall for a gap of `gapMs` after a run of 60 Hz frames. */
	const stalls = (gapMs: number, setup: (slots: Int32Array) => void = () => {}, held = false) => {
		const { slots } = controlViews(createControlBuffer(false));
		Atomics.store(slots, Slot.BuildingAhead, 1);
		const watch = new BuildStallWatch(slots);
		let at = 0;
		for (let k = 0; k < 20; k++) {
			at += 1000 / 60;
			watch.taken(at, false);
		}
		setup(slots);
		watch.taken(at + gapMs, held);
		return Atomics.load(slots, Slot.BuildsAheadStall) !== 0;
	};

	it("marks a stall of the builds ahead at a long gap, and not at Chrome's dropped frames", () => {
		expect(stalls(40)).toBe(false);
		expect(stalls(140)).toBe(false);
		expect(stalls(600)).toBe(true);
	});

	it('judges a gap against the recent median as well as the floor', () => {
		const { slots } = controlViews(createControlBuffer(false));
		Atomics.store(slots, Slot.BuildingAhead, 1);
		const watch = new BuildStallWatch(slots);
		// A slow device's frames come 200 ms apart, so a 250 ms gap is no stall and a 400 ms one is.
		for (let k = 1; k <= 20; k++) watch.taken(k * 200, false);
		watch.taken(20 * 200 + 250, false);
		expect(Atomics.load(slots, Slot.BuildsAheadStall)).toBe(0);
		watch.taken(20 * 200 + 250 + 400, false);
		expect(Atomics.load(slots, Slot.BuildsAheadStall)).toBe(1);
	});

	it("marks the probe's slot for a stall past its line, so the page stores its note at once", () => {
		const { slots } = controlViews(createControlBuffer(false));
		Atomics.store(slots, Slot.BuildingAhead, 1);
		Atomics.store(slots, Slot.StallProbe, 1);
		const watch = new BuildStallWatch(slots);
		let at = 0;
		for (let k = 0; k < 20; k++) {
			at += 1000 / 60;
			watch.taken(at, false);
		}
		// A stall below the probe's line counts once, and leaves the note to the stalls' count.
		at += 600;
		watch.taken(at, false);
		expect(Atomics.load(slots, Slot.BuildsAheadStall)).toBe(1);
		expect(Atomics.load(slots, Slot.StallProbe)).toBe(1);
		// One past it, as Safari's builds give, marks the probe's slot.
		watch.taken(at + PROBE_STALL_MS + 190, false);
		expect(Atomics.load(slots, Slot.BuildsAheadStall)).toBe(2);
		expect(Atomics.load(slots, Slot.StallProbe)).toBe(2);
	});

	it('marks nothing outside the builds ahead, across a hidden page, or for a frame that waited for its pipelines', () => {
		expect(stalls(600, (slots) => Atomics.store(slots, Slot.BuildingAhead, 0))).toBe(false);
		expect(stalls(600, (slots) => Atomics.add(slots, Slot.Resumes, 1))).toBe(false);
		expect(stalls(600, undefined, true)).toBe(false);
	});
});

describe('the hidden draws of a frame callback', () => {
	let loop: RenderLoop | undefined;
	afterEach(() => loop?.stop());

	it('step once in each frame callback of the render loop and the direct loop, with its timestamp', () => {
		const stamps: { loop: string; at: number }[] = [];
		const rendererOf = (name: string) => {
			const run = setup();
			(run.renderer as { stepWarm?: (timestamp: number) => void }).stepWarm = (at) =>
				stamps.push({ loop: name, at });
			return run;
		};
		const three = [0, 1, 2].map((call) => (call * 1000) / DISPLAY_HZ);
		const rendered = rendererOf('render');
		loop = runRenderLoop(rendered.renderer, rendered.control, rendered.metrics, {});
		refresh(DISPLAY_HZ, 3);
		loop.stop();
		const direct = rendererOf('direct');
		loop = runDirectLoop(countingSketch(), direct.renderer, direct.control, direct.metrics, {});
		refresh(DISPLAY_HZ, 3);
		expect(stamps).toEqual([
			...three.map((at) => ({ loop: 'render', at })),
			...three.map((at) => ({ loop: 'direct', at })),
		]);
	});
});
