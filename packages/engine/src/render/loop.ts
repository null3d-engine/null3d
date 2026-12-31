// The render loop for a thread that owns the canvas and runs no sketch code: the render worker in
// pipelined mode, or the page's main thread with ?render=main. Inside its own frame callback it takes
// the newest published frame, applies a pending resize, draws, and tells the sketch worker it may
// compute the next frame. A callback that finds no new frame, a frame that waits for its pipelines,
// too many frames unfinished on the GPU, or that comes before the frame's turn under ?fps= or the
// display's rate, draws nothing. In a worker, each callback also sets a timer that wakes the thread
// shortly before the next callback is due. On the page's thread, two callbacks in a row now and then
// draw nothing while the frames run slower than the display, so the interval between them measures
// the display.

import { controlLabels, controlViews, frameAfter, frameLoadsOnly, Slot } from '../shared/control';
import { type LabelRegion, presentLabels } from '../shared/labels';
import { Counter, FrameRecorder, Role } from '../shared/metrics';
import { TARGET_CAP_HZ } from '../shared/stats';
import { notifySlot, type WakeTarget } from '../shared/wake';
import { FramePacer } from './pacer';
import { RefreshMeter, snapMeanInterval } from './refresh';
import type { FrameInput, Renderer } from './renderer';

/**
 * The browser's calls into the render loop, one at each display frame: the allocation check reads it
 * to judge the browser's own per-call allocations apart from the engine's per-frame work.
 */
let browserCalls = 0;
(globalThis as { __null3dBrowserCalls?: () => number }).__null3dBrowserCalls = () => browserCalls;

export interface RenderLoop {
	stop(): void;
	/** Hold mode's loop: draws the held frame when first asked, and resolves once it has. */
	drawHeld?(): Promise<void>;
}

/** Hears the error that ended a frame loop. */
export type LoopFault = (error: unknown) => void;

/** How the thread that draws paces its frames, as the page's switches set it. */
export interface FramePacing {
	/** The frame rate that ?fps= holds, or undefined to draw at the display's rate. */
	fps?: number;
	/** The most frames that ?queue= lets wait on the GPU, or undefined for the engine's limit. */
	queue?: number;
	/**
	 * False when ?display-check=off stops the checks of the display on the page's thread, so a run
	 * can compare the frame rate with and without them.
	 */
	displayChecks?: boolean;
}

/** The gaps between frames that the watch of the builds ahead keeps, for their median. */
const STALL_GAPS = 15;
/**
 * How far a gap between frames must pass the recent gaps' median, in percent, to count as a stall
 * of the builds ahead. A dropped frame or two passes it at a high rate, so a stall must also pass
 * `STALL_FLOOR_MS`.
 */
export const STALL_PERCENT = 150;
/**
 * The shortest gap between frames, in ms, that counts as a stall of the builds ahead. Chrome builds
 * in the background on other threads, and a build there costs a dropped frame at most. WebKit's
 * builds hold the frames back for seconds. A stall that garbage collection or the page's load gives
 * during a build also stops the builds ahead, which costs only waits at the calibration's switches.
 */
export const STALL_FLOOR_MS = 150;
/**
 * The longest wait, in ms, for the report of work that asks the GPU for nothing while the first
 * frame's pipelines build, that counts as no stall. The thread's own work in that time, such as a
 * texture copy, does not count. Before the first frame, the GPU's queue may still hold the scene's
 * uploads, so the floor sits above them. A WebKit build holds the queue for its whole compile, and
 * the first frame's builds hold it for seconds. The line sits near the middle, on a ratio scale,
 * of the longest wait that phones whose builds never stall read and the shortest that phones whose
 * builds stall read, so each side keeps a margin of about five times.
 */
export const PROBE_STALL_MS = 1500;

/**
 * Watches the gaps between the frames that the thread that draws takes while the calibration
 * builds the other presets' pipelines ahead, and counts a stall in a control slot at each gap that
 * passes both the recent median by `STALL_PERCENT` and `STALL_FLOOR_MS`. A gap across a
 * hidden page, or one in which a frame waited for its own pipelines, is no stall of the builds
 * ahead. A stall past `PROBE_STALL_MS` also marks the probe's slot, so the page stores its note
 * at once. From the first stall, the builds ahead that remain wait for a switch to their preset.
 */
export class BuildStallWatch {
	private readonly gaps = new Float64Array(STALL_GAPS);
	private readonly sorted = new Float64Array(STALL_GAPS);
	private count = 0;
	/** The last frame's timestamp, or -1 before the first, in a typed array as the presenter's. */
	private readonly last = Float64Array.of(-1);
	private resumes = 0;

	constructor(private readonly slots: Int32Array) {
		this.resumes = Atomics.load(slots, Slot.Resumes);
	}

	/** Counts a frame taken at `timestamp`. `held` says that it waited for its own pipelines. */
	taken(timestamp: number, held: boolean): void {
		const last = this.last[0] as number;
		this.last[0] = timestamp;
		const resumes = Atomics.load(this.slots, Slot.Resumes);
		const resumed = resumes !== this.resumes;
		this.resumes = resumes;
		if (last < 0 || resumed || held) return;
		const gap = timestamp - last;
		if (
			gap > STALL_FLOOR_MS &&
			this.count > 0 &&
			Atomics.load(this.slots, Slot.BuildingAhead) === 1 &&
			gap * 100 > this.median() * STALL_PERCENT
		) {
			Atomics.add(this.slots, Slot.BuildsAheadStall, 1);
			// A gap past the probe's line is longer than a collection or an upload gives, so the
			// page stores its note at once, as for a stall that the probe found.
			if (gap > PROBE_STALL_MS) Atomics.compareExchange(this.slots, Slot.StallProbe, 1, 2);
		}
		this.gaps[this.count % STALL_GAPS] = gap;
		this.count++;
	}

	/** The median of the gaps kept, which sorts them only when a gap passes the floor. */
	private median(): number {
		const n = Math.min(this.count, STALL_GAPS);
		const sorted = this.sorted.subarray(0, n);
		sorted.set(this.gaps.subarray(0, n));
		sorted.sort();
		return sorted[n >> 1] as number;
	}
}

/**
 * Times work that asks the GPU for nothing while the first frame waits for its pipelines, on a start
 * whose sketch may build presets ahead and asked for the probe in a control slot. A build that holds
 * the GPU's queue, as WebKit's do, holds that work's report too, and the frames of the builds ahead
 * would wait the same way. A report later than `PROBE_STALL_MS` is a stall: the probe marks it and
 * counts a stall of the builds ahead, so the sketch builds nothing ahead and the page stores its note
 * at once. Nothing shows meanwhile, as the first frame has not drawn. One timing runs at a time, and
 * a probe that finds no stall leaves the builds ahead and their stall rule as they are.
 */
export class BuildStallProbe {
	private timing = false;
	/** The ms of the thread's own work since the timing started. */
	private own = 0;
	/** When the frame callback that runs began, or the timing began within it, in ms. */
	private began = 0;

	/**
	 * `time` submits work that asks the GPU for nothing, and resolves with the ms to its report.
	 * Without it, the probe times nothing.
	 */
	constructor(
		private readonly slots: Int32Array,
		private readonly time: (() => Promise<number | undefined>) | undefined,
	) {}

	/**
	 * Marks the start of a frame callback. Every callback asks, so outside a timing it only reads a
	 * flag, and within one it keeps the time in a field: neither allocates.
	 */
	beginWork(): void {
		if (this.timing) this.began = performance.now();
	}

	/**
	 * Counts the frame callback since its start as the thread's own work, such as a callback that
	 * copies a texture. That time holds the report's callback back too, so it is no wait of the
	 * GPU's queue. Outside a timing it only reads a flag.
	 */
	endWork(): void {
		if (this.timing) this.own += performance.now() - this.began;
	}

	/**
	 * Starts a timing, unless the renderer times nothing, one runs, the sketch asked for none, or a
	 * stall is known already. Its wait, the report's time less the thread's own work, goes to a
	 * control slot when it is the longest yet, and a wait past `PROBE_STALL_MS` is a stall.
	 */
	step(): void {
		if (
			!this.time ||
			this.timing ||
			Atomics.load(this.slots, Slot.StallProbe) !== 1 ||
			Atomics.load(this.slots, Slot.BuildsAheadStall) !== 0
		)
			return;
		this.timing = true;
		this.own = 0;
		this.began = performance.now();
		this.time().then(
			(ms) => {
				this.timing = false;
				if (ms === undefined) return;
				const wait = Math.max(0, ms - this.own);
				const whole = Math.max(1, Math.ceil(wait));
				if (whole > Atomics.load(this.slots, Slot.StallProbeMs))
					Atomics.store(this.slots, Slot.StallProbeMs, whole);
				if (
					wait > PROBE_STALL_MS &&
					Atomics.compareExchange(this.slots, Slot.StallProbe, 1, 2) === 1
				)
					Atomics.add(this.slots, Slot.BuildsAheadStall, 1);
			},
			() => {
				this.timing = false;
			},
		);
	}
}

/**
 * An animation frame callback that runs `step`, which asks for the next callback itself. When
 * `step` throws, the loop ends, and `fault` hears the error. Without `fault` the error goes on to
 * the thread's error handler, which in a worker tells the page that the worker failed. With
 * `confirmLoss`, a failure that a lost GPU explains is left to the loss recovery, and never reaches
 * `fault`; any other failure reaches it as before.
 */
export function guardFrame(
	step: (timestamp: number) => void,
	fault: LoopFault | undefined,
	confirmLoss?: (error: unknown) => Promise<string | undefined>,
): FrameRequestCallback {
	return (timestamp) => {
		try {
			step(timestamp);
		} catch (error) {
			if (fault && confirmLoss) {
				void confirmLoss(error).then(
					(reason) => {
						if (reason === undefined) fault(error);
					},
					() => fault(error),
				);
				return;
			}
			if (!fault) throw error;
			fault(error);
		}
	};
}

/**
 * How long before its next frame callback is due a worker that draws wakes up. Safari runs a
 * worker's frame callbacks from a timer, which fires late when the worker has slept through most of
 * the frame. A wake-up this long before the callback leaves too short a sleep for that.
 */
const WAKE_AHEAD_MS = 4;
/** The display rate that the wake-up assumes until the refresh meter has measured the callbacks. */
const ASSUMED_DISPLAY_HZ = 60;
const MS_PER_SECOND = 1000;
const MICROSECONDS_PER_MS = 1000;
/**
 * The most frames that may be unfinished on the GPU once a frame is submitted. Browsers let many
 * more queue when the GPU falls behind, and each frame in the queue adds a frame of delay between
 * input and the screen. With two, the GPU has the next frame ready as it finishes one, so it never
 * waits for work.
 */
const MAX_FRAMES_IN_FLIGHT = 2;

/** How often hold mode's loop looks for textures to upload, in milliseconds. */
const LOAD_POLL_MS = 4;
/**
 * The intervals of each measurement of the display on the page's thread. Under load, one comes
 * with each check, so few keep the measurement quick.
 */
const DISPLAY_SAMPLES = 8;
/**
 * Callbacks in a row that drew a frame, on the page's thread, after which a check of the display
 * starts, while the frames run slower than the display. Each measurement that finds the display's
 * rate unchanged doubles the stretch, up to `LONGEST_CHECK_AFTER`. A first measurement, a changed
 * rate or a quiet interval that suggests a slower display starts it again from here.
 */
const CHECK_AFTER = 30;
/**
 * The longest stretch of callbacks that drew between two checks: a page that stays slower than the
 * display delays one frame every few seconds, and a display that turned slower shows within them.
 */
const LONGEST_CHECK_AFTER = 240;
/**
 * A quiet interval this percentage of the display's period or longer suggests that the display
 * turned slower, and the checks come quickly again until it is measured.
 */
const LONG_PERCENT = 125;
/**
 * Callbacks in a row that draw nothing in a check of the display. In Safari, the callback after a
 * frame that the GPU held up comes at no refresh, and the next comes at the display's next refresh,
 * so only the interval after that one measures a whole refresh. Each check delays a frame by about
 * two refreshes.
 */
const QUIET_RUN = 2;
/**
 * Callbacks at a rate under this percentage of the display's measured rate run slower than the
 * display. Measurements of callbacks at the display's rate jitter by a few percent.
 */
const SLOW_PERCENT = 90;
/**
 * A worker's callbacks measured faster than this come from a browser that runs with no frame cap,
 * such as Chrome started without vsync. No display refreshes this often, and Safari's timer runs a
 * worker's callbacks well below it. The page's own callbacks there come at a slow rate of their own,
 * which tells nothing of the screen, so the frames do not hold to it.
 */
const UNCAPPED_HZ = 1000;

/**
 * The delay, in whole milliseconds, from the start of a frame callback to the wake-up before the
 * next one, for callbacks `hz` times a second, or 0 when they come too often for a wake-up ahead of
 * them. A whole number reaches the timer without allocating.
 */
export function wakeDelayMs(hz: number): number {
	return Math.max(0, Math.round(MS_PER_SECOND / hz - WAKE_AHEAD_MS));
}

/** The wake-up's timer callback: waking the thread is all it is for. */
function wakeUp(): void {}

/**
 * The most animation frame callbacks through which a capture waits for the frame loop to take a
 * frame. A sketch that stopped after an error publishes no more frames, and a capture then gives
 * the frame that the loop took last.
 */
export const CAPTURE_WAIT_CALLBACKS = 120;

/**
 * How long a capture waits for any animation frame callback before it fails by the stopped clock.
 * A page that is hidden or throttled runs no callbacks at all, so the callback count alone never
 * ends the wait. A working page also runs none while it builds its pipelines: the island's first
 * frame takes about 200 seconds on CI's software renderer, and one run drew no frame of the island
 * within 300 while its twelve heavy shards shared a runner. The clock therefore sits above a whole
 * first frame, so a slow page ends its wait by taking a frame, and a page that has stopped still
 * fails inside the page budgets, the tightest of which is ten minutes.
 */
export const CAPTURE_CLOCK_MS = 480_000;

/**
 * Resolves once the frame loop on this thread has taken a frame after this call. It checks in this
 * thread's animation frame callbacks, which run after the loop's own, so the loop takes and draws
 * any frame that is ready before a capture replays the frame taken last. A thread that a blocking
 * readback holds up, as on a software GPU, would otherwise replay the same frame for each capture
 * of a series. It resolves at once while the engine is paused or stopped, when no new frame comes,
 * and after `CAPTURE_WAIT_CALLBACKS` callbacks without one. A hidden page runs no callbacks, so the
 * wait goes on once the page shows again.
 */
export function nextFrameTaken(slots: Int32Array, clockMs = CAPTURE_CLOCK_MS): Promise<void> {
	const taken = Atomics.load(slots, Slot.FramesTaken);
	let callbacks = 0;
	return new Promise((resolve, reject) => {
		// A page whose animation-frame clock stops runs no callbacks, so the count alone cannot end
		// the wait. The timer ends it by naming the stopped clock rather than one day timing out.
		const clock = setTimeout(() => {
			reject(
				new Error(
					`the frame clock stopped: no animation frame callback came within ${(clockMs / 1000).toFixed(0)} seconds, so a capture cannot wait for a frame`,
				),
			);
		}, clockMs);
		const check = () => {
			if (
				Atomics.load(slots, Slot.Paused) !== 0 ||
				Atomics.load(slots, Slot.Running) === 0 ||
				Atomics.load(slots, Slot.FramesTaken) !== taken ||
				callbacks++ === CAPTURE_WAIT_CALLBACKS
			) {
				clearTimeout(clock);
				resolve();
			} else requestAnimationFrame(check);
		};
		check();
	});
}

/** A frame input that `emptySceneInput` can fill again each frame. */
type ReusableInput = { frame: number; background: [number, number, number] };

/**
 * The input of an empty scene's frame, whose background cycles slowly so a running loop is
 * visible. It fills `out` when given, so a loop allocates nothing per frame.
 */
export function emptySceneInput(frame: number, out?: ReusableInput): FrameInput {
	const input = out ?? { frame, background: [0, 0, 0] };
	const phase = (frame % 600) / 600;
	input.frame = frame;
	input.background[0] = 0.05 + 0.05 * Math.sin(phase * Math.PI * 2);
	input.background[1] = 0.06;
	input.background[2] = 0.08;
	return input;
}

/** Resize, pacing and presentation bookkeeping for the thread that owns the canvas. */
export class Presenter {
	private resizeSerial = 0;
	/**
	 * The timestamp of the callback that presented the last frame, or -1 before the first. It lives
	 * in a typed array: some browsers make a new object for each fraction stored in a property.
	 */
	private readonly lastPresented = Float64Array.of(-1);
	/** The newest frame whose pipelines the presenter reported built to the sketch thread. */
	private builtFrame = 0;
	/** The newest frame published as one whose own pipelines are built, for the warm-ups. */
	private warmFrame = 0;
	private readonly input: ReusableInput = { frame: 0, background: [0, 0, 0] };
	private readonly refresh = new RefreshMeter();
	private readonly pacer: FramePacer;
	/** The wake-up's delay at the refresh rate that the meter measured last. */
	private wakeDelay = wakeDelayMs(ASSUMED_DISPLAY_HZ);
	/** A worker's frame callbacks can run from a timer; a page's always follow the display. */
	private readonly inWorker = typeof document === 'undefined';
	/** The display's refresh period in microseconds that the pacer holds to, or 0 for none. */
	private displayInterval = 0;
	/**
	 * True once a measurement of a worker's callbacks matched no display's rate: a timer runs them,
	 * and their rate never tells the display's again, as it slows when the thread waits for the GPU.
	 */
	private timerDriven = false;
	/**
	 * True once a measurement of a worker's callbacks came faster than `UNCAPPED_HZ`: the browser
	 * runs with no frame cap for the engine's life, and the frames never hold to the page's rate.
	 */
	private uncapped = false;
	/** The page's display period in microseconds that the metrics hold as the refresh rate, or -1. */
	private recordedInterval = -1;
	/**
	 * On the page's thread, measures the display from the intervals that follow `QUIET_RUN`
	 * callbacks in a row that drew nothing. Safari's page callbacks slow while the GPU falls behind,
	 * and their intervals then follow the frames, not the display.
	 */
	private readonly display = new RefreshMeter(DISPLAY_SAMPLES);
	/**
	 * The page's display rate, which the metrics hold: the rate that the quiet intervals measured
	 * last, or any faster rate of all the callbacks measured since, since callbacks never come
	 * faster than the display. 0 before either.
	 */
	private displayHz = 0;
	/** True once the quiet intervals have measured the display. */
	private displayMeasured = false;
	/** The rate of all the page's callbacks that the refresh meter measured last, or 0 before the first. */
	private callbackHz = 0;
	/** True when this thread drew a frame since the last callback started. */
	private drew = false;
	/** True while a still view rests: the thread takes frames without drawing them. */
	private rested = false;
	/** The page's callbacks in a row, up to the last one, that drew a frame. */
	private busyCallbacks = 0;
	/** The page's callbacks in a row, up to the last one, that drew nothing. */
	private quietCallbacks = 0;
	/** True while a check of the display holds back the frames on the page's thread. */
	private checking = false;
	/** False when the page's thread makes no checks of the display. */
	private readonly displayChecks: boolean;
	/** The most frames that may wait unfinished on the GPU. */
	private readonly queue: number;
	/** The callbacks in a row that drew, after which the next check starts. */
	private checkAfter = CHECK_AFTER;
	/** The last callback's timestamp, or -1 before the first, in a typed array as `lastPresented`. */
	private readonly lastCallback = Float64Array.of(-1);
	/** The label tables, whose presented table follows each frame this thread presents. */
	private readonly labels: LabelRegion | undefined;
	/** The watch of the frames' gaps while the calibration builds pipelines ahead. */
	private readonly stalls: BuildStallWatch;
	/** The probe of the builds' stalls while the first frame waits for its pipelines. */
	private readonly probe: BuildStallProbe;
	/** True when a frame waited for its pipelines since the last frame was taken. */
	private held = false;
	readonly record: FrameRecorder;

	/**
	 * `wake` carries wake messages to the sketch thread, where another thread runs the sketch.
	 * `presented` runs after each frame this thread presents, once the frame's labels are in place,
	 * with the time that the frame's figure reads.
	 */
	constructor(
		private readonly slots: Int32Array,
		private readonly renderer: Renderer,
		metrics: ArrayBufferLike,
		pacing: FramePacing,
		private readonly wake?: WakeTarget,
		private readonly presented?: (at: number) => void,
	) {
		this.record = new FrameRecorder(metrics, Role.Render);
		this.pacer = new FramePacer(pacing.fps);
		this.queue = pacing.queue ?? MAX_FRAMES_IN_FLIGHT;
		this.displayChecks = !this.inWorker && pacing.displayChecks !== false;
		this.labels = controlLabels(slots.buffer);
		this.stalls = new BuildStallWatch(slots);
		this.probe = new BuildStallProbe(slots, renderer.timeIdleWork?.bind(renderer));
	}

	/** The loss that explains a failed draw, or undefined when the GPU is still there. */
	confirmLoss(error: unknown): Promise<string | undefined> {
		return this.renderer.confirmLoss(error);
	}

	/**
	 * Counts a frame callback, from whose times the display's refresh rate follows. Every callback
	 * counts, including those that draw nothing. When a worker's callbacks come at a rate that no
	 * display runs at, a timer runs them, and the frames hold to the display's rate that the page
	 * measured. From then on, the metrics hold the page's rate as the refresh rate too: the timer's
	 * callbacks slow down while the worker waits for the GPU, and the quality governor's budget
	 * would grow with them. A worker's callbacks faster than any display or timer come from a
	 * browser with no frame cap: the frames then draw at every callback, and the metrics still hold
	 * the page's rate. On the page's thread, the metrics hold the display rate that the intervals
	 * after callbacks that drew nothing measure, or a faster rate of all the callbacks.
	 */
	tick(timestamp: number): void {
		const hz = this.refresh.tick(timestamp);
		const onDisplayRate = this.refresh.onDisplayRate;
		if (!this.inWorker) this.measureDisplay(timestamp);
		if (hz !== undefined) {
			this.wakeDelay = wakeDelayMs(hz);
			if (!this.inWorker) {
				this.callbackHz = hz;
				if (hz > this.displayHz) this.setDisplayHz(hz);
			} else {
				this.timerDriven ||= !onDisplayRate;
				this.uncapped ||= hz > UNCAPPED_HZ;
				if (!this.timerDriven) this.record.setRefreshHz(hz);
			}
		}
		const display = this.inWorker ? Atomics.load(this.slots, Slot.DisplayInterval) : 0;
		if (this.timerDriven && display > 0 && display !== this.recordedInterval) {
			this.recordedInterval = display;
			this.record.setRefreshHz(snapMeanInterval(display, 1));
		}
		const interval = onDisplayRate || this.uncapped ? 0 : display;
		if (interval === this.displayInterval) return;
		this.displayInterval = interval;
		this.pacer.holdToDisplay(interval / MICROSECONDS_PER_MS);
	}

	/**
	 * Counts the last callback as busy or quiet, and adds the interval since it to the display's
	 * measurement when it ended a quiet run.
	 */
	private measureDisplay(timestamp: number): void {
		const last = this.lastCallback[0] as number;
		this.lastCallback[0] = timestamp;
		if (last < 0) return;
		if (this.drew) {
			this.drew = false;
			this.busyCallbacks++;
			this.quietCallbacks = 0;
			return;
		}
		this.busyCallbacks = 0;
		if (++this.quietCallbacks < QUIET_RUN || timestamp <= last) return;
		this.checking = false;
		const ms = timestamp - last;
		if (this.displayMeasured && ms * this.displayHz * 100 >= MS_PER_SECOND * LONG_PERCENT)
			this.checkAfter = CHECK_AFTER;
		const hz = this.display.add(ms);
		if (hz === undefined) return;
		this.checkAfter =
			this.displayMeasured && hz === this.displayHz
				? Math.min(this.checkAfter * 2, LONGEST_CHECK_AFTER)
				: CHECK_AFTER;
		this.displayMeasured = true;
		this.setDisplayHz(hz);
	}

	/** Holds `hz` as the page's display rate, and records it as the refresh rate. */
	private setDisplayHz(hz: number): void {
		this.displayHz = hz;
		this.record.setRefreshHz(hz);
	}

	/**
	 * True when a callback on the page's thread should draw nothing, as a check of the display. A
	 * check starts after `checkAfter` callbacks in a row that drew, while all the callbacks come
	 * slower than the display, and lasts `QUIET_RUN` callbacks. Until the quiet intervals have
	 * measured the display, the display counts as at least the highest rate the engine aims for:
	 * callbacks slowed from the first frame on would otherwise pass for the display. A display that slowed,
	 * such as a window moved to a slower screen, comes out the same way.
	 */
	private checksDisplay(): boolean {
		if (!this.displayChecks) return false;
		if (this.checking) return true;
		if (this.busyCallbacks < this.checkAfter || this.callbackHz === 0) return false;
		const display = this.displayMeasured ? this.displayHz : Math.max(this.displayHz, TARGET_CAP_HZ);
		this.checking = this.callbackHz * 100 < display * SLOW_PERCENT;
		return this.checking;
	}

	/**
	 * In a worker, sets a timer that wakes the thread shortly before the next frame callback is due.
	 * Call it as a callback starts. Where a worker's frame callbacks follow the display, the timer
	 * runs and does nothing else. Callbacks too close together for a wake-up ahead of the next one,
	 * as on a fast display or in a browser with no frame cap, set no timer: one due at once would
	 * fire before the thread sleeps.
	 */
	wakeBeforeNextFrame(): void {
		if (this.inWorker && this.wakeDelay > 0) setTimeout(wakeUp, this.wakeDelay);
	}

	/**
	 * True when the callback at `timestamp` may draw a frame: the GPU has room for one more, and the
	 * frame rate that ?fps= or the display holds gives the frame its turn, and on the page's thread,
	 * the callback is not one that measures the display. A true answer uses up the turn, so ask only
	 * when a frame is ready to draw.
	 */
	due(timestamp: number): boolean {
		if (this.checksDisplay()) return false;
		const unfinished = this.renderer.completions?.unfinished() ?? 0;
		return unfinished < this.queue && this.pacer.take(timestamp);
	}

	/** Applies the canvas size the page wrote last, if it changed. */
	applyResize(): void {
		const serial = Atomics.load(this.slots, Slot.ResizeSerial);
		if (serial === this.resizeSerial) return;
		this.resizeSerial = serial;
		this.renderer.resize(
			Atomics.load(this.slots, Slot.CanvasWidth),
			Atomics.load(this.slots, Slot.CanvasHeight),
		);
	}

	/**
	 * True when a frame's draw list was recorded for a GPU device that the browser took away. Frames
	 * draw in the order the sketch recorded them, so a plan that a later frame changed leaves an
	 * earlier list safe: its list carries the textures it makes and releases. The frame loop judges a
	 * frame before it wakes the sketch, because the sketch may record a frame of a newer plan during
	 * that wake. A capture replays a list long after its frame was recorded, and it checks the plan's
	 * generation as well (`FrameReplay.drawable`).
	 */
	deviceStale(frame: number): boolean {
		return (
			Atomics.load(this.slots, Slot.FrameEpoch0 + (frame & 1)) !==
			Atomics.load(this.slots, Slot.GpuEpoch)
		);
	}

	/**
	 * True while the start holds back its first sight (`FirstSightHold`) and builds stall the frames,
	 * as the probe before the first frame or an earlier start's note found, and no frame has shown
	 * yet. Each frame is then taken as a load-only one: it creates and uploads, draws nothing, and
	 * waits for no pipeline, so the sketch goes on to its later loads while the page keeps its
	 * loading screen. A frame that shows draws only once the hold ends.
	 */
	private holdsFirstSight(): boolean {
		return (
			(this.lastPresented[0] as number) < 0 &&
			Atomics.load(this.slots, Slot.FirstSightHold) !== 0 &&
			Atomics.load(this.slots, Slot.BuildsAheadStall) !== 0
		);
	}

	/** Marks the start of a frame callback for the stall probe, which counts it only as it times. */
	beginWork(): void {
		this.probe.beginWork();
	}

	/** Lets the hidden draws take one step in this frame callback, with its timestamp. */
	stepWarm(timestamp: number): void {
		this.renderer.stepWarm?.(timestamp);
	}

	/** Counts the frame callback since its start as the thread's own work for the stall probe. */
	worked(): void {
		this.probe.endWork();
	}

	/**
	 * True when a frame may draw. The first call for a frame starts to build the pipelines that its
	 * list creates, and the frame waits for those that it draws with until the renderer has drawn a
	 * frame with them built. A stale frame never waits, since it draws nothing. Once no pipeline is
	 * building, the frame's number goes to the sketch thread as the newest frame drawn with every
	 * pipeline built, by which the frame builder knows what to draw again, as a cached shadow map
	 * whose casters' draws a frame skipped. The warm-ups wait for a second number, which follows the
	 * first after the first frame is on screen. Until then only the pipelines that the frames wait
	 * for count for it, so a setup's warm-up waits for what the first frame draws with, and the
	 * rest build behind that frame. A caller that judges the frame's staleness itself passes that
	 * answer, so that a wake inside the call cannot change it.
	 */
	ready(frame: number, stale = this.deviceStale(frame)): boolean {
		if (stale) return true;
		if (this.holdsFirstSight()) Atomics.store(this.slots, Slot.LoadFrame0 + (frame & 1), frame);
		const ready = this.renderer.prepare(frame);
		if (!ready) this.held = true;
		const building = this.renderer.building;
		const drewNone = (this.lastPresented[0] as number) < 0;
		const loadsOnly = frameLoadsOnly(this.slots, frame);
		let waits = building;
		if (drewNone) {
			waits &&= this.renderer.holding;
			if (!loadsOnly) this.record.markWarmUp(waits);
			// The stall probe times work while any build runs before the first frame, whether or not
			// it holds the frames, so a compile that freezes the thread without holding a frame shows.
			if (building) this.probe.step();
		}
		// The frame builder reads the first number as a drawn frame, after which no frame waits for new
		// pipelines, so a frame that only loads gives none before a frame has drawn. After one it
		// does, as the frames may stop waiting there.
		const counts = !drewNone || !loadsOnly;
		if (!building && counts && frameAfter(frame, this.builtFrame)) {
			this.builtFrame = frame;
			Atomics.store(this.slots, Slot.PipelinesBuilt, frame);
			notifySlot(this.slots, Slot.PipelinesBuilt, this.wake);
		}
		if (!waits && frameAfter(frame, this.warmFrame)) {
			this.warmFrame = frame;
			Atomics.store(this.slots, Slot.FramePipelinesBuilt, frame);
			notifySlot(this.slots, Slot.FramePipelinesBuilt, this.wake);
		}
		return ready;
	}

	/**
	 * True when a held frame may draw: as `ready`, and once no build that the frames draw with
	 * runs. The sketch records held frames that count the pipelines of the frames before them as
	 * built, so every run draws the same frames, whenever their pipelines finish. WebGL2's programs
	 * that wait in its queue for no frame to draw them compile only after a frame has drawn, so a
	 * held frame that waited for them would wait for good.
	 */
	readyHeld(frame: number, stale: boolean): boolean {
		return this.ready(frame, stale) && (stale || !this.renderer.holding);
	}

	/**
	 * Draws a frame and records its CPU time and the interval since the previous one, and gives the
	 * page the frame's labels. A frame whose draw list was recorded for a GPU device the browser took
	 * away is skipped: its list names objects that the new device lacks. A caller that judged the
	 * frame's staleness itself passes that answer, so that a wake cannot change it after the frame
	 * was taken.
	 */
	draw(frame: number, timestamp: number, stale = this.deviceStale(frame)): void {
		if (stale) {
			Atomics.add(this.slots, Slot.FramesSkipped, 1);
			return;
		}
		this.stalls.taken(timestamp, this.held);
		this.held = false;
		// A still view that has accumulated enough frames submits no draw work: the callers take the
		// frame anyway, so the sketch keeps stepping and can see the change that ends the rest, and
		// the canvas keeps the converged image.
		if (Atomics.load(this.slots, Slot.FrameRest0 + (frame & 1)) !== 0) {
			this.drew = false;
			this.rested = true;
			return;
		}
		const start = performance.now();
		const loadsOnly = frameLoadsOnly(this.slots, frame);
		this.drew = !loadsOnly;
		this.record.begin(frame);
		this.renderer.drawFrame(emptySceneInput(frame, this.input), this.record);
		// A load-only frame creates and uploads its resources but draws nothing: nothing reaches the
		// screen, so it neither presents a frame nor resolves the first-frame signal. Like a rest,
		// it also makes the next drawn frame record no interval over the uploads.
		if (loadsOnly) {
			this.rested = true;
			this.record.count(Counter.LoadOnly, 1);
			this.record.commit(performance.now() - start);
			return;
		}
		Atomics.store(this.slots, Slot.FramePresented, frame);
		if (this.labels) presentLabels(this.labels, frame);
		// One clock reading serves the frame's figure and the presented callback, so the callback
		// that tracks the GPU's losses reads no clock itself.
		const done = performance.now();
		this.presented?.(done);
		const lastPresented = this.lastPresented[0] as number;
		if (lastPresented < 0) this.markFirstFrame(done - start);
		// The first frame after a rest records no interval: the time the view rested is no frame's.
		else if (!this.rested) this.record.interval(timestamp - lastPresented);
		this.rested = false;
		this.lastPresented[0] = timestamp;
		this.record.commit(done - start);
	}

	/**
	 * Records the first frame, and when the GPU has finished it, so the page learns when it reached
	 * the screen. A frame that the GPU was lost with never did, so the next device's first frame
	 * counts. Its closure stays out of `draw`, which would otherwise allocate the closure's variables
	 * on every frame until the browser optimizes it.
	 */
	private markFirstFrame(drawMs: number): void {
		this.record.markFirstFrame(drawMs, this.renderer.firstFramePipelines);
		void this.renderer.finished().then((alive) => {
			if (alive) this.record.markFirstFrameDone();
		});
	}
}

/**
 * Hold mode's loop, which runs no frame loop. When first asked, it draws the frame that the sketch
 * thread published, in the first animation frame callback after its pipelines are built, and it
 * draws nothing after. Where the sketch thread recorded the held frame twice, for a feature that
 * draws with what the frame before drew, it draws each frame from the first held one in turn.
 */
export class HoldLoop implements RenderLoop {
	private readonly presenter: Presenter;
	private drawn: Promise<void> | undefined;
	private stopped = false;
	/** The last frame that only loaded, or 0 before the first. */
	private loaded = 0;

	constructor(
		private readonly slots: Int32Array,
		private readonly renderer: Renderer,
		metrics: ArrayBufferLike,
		presented?: (at: number) => void,
	) {
		this.presenter = new Presenter(slots, renderer, metrics, {}, undefined, presented);
		this.load();
	}

	/**
	 * Uploads the textures that the sketch thread sends before the held frame, until the page asks
	 * for that frame. Nothing shows, so a timer runs it, and it takes a frame once the upload is done.
	 */
	private readonly load = (): void => {
		if (this.stopped || this.drawn) return;
		const frame = Atomics.load(this.slots, Slot.FramesPublished);
		if (
			frame < 0 &&
			frame !== this.loaded &&
			(this.renderer.completions?.unfinished() ?? 0) < MAX_FRAMES_IN_FLIGHT
		) {
			this.loaded = frame;
			this.presenter.draw(frame, 0);
			Atomics.store(this.slots, Slot.FramesTaken, frame);
			Atomics.notify(this.slots, Slot.FramesTaken);
		}
		setTimeout(this.load, LOAD_POLL_MS);
	};

	drawHeld(clockMs = CAPTURE_CLOCK_MS): Promise<void> {
		this.drawn ??= new Promise((resolve, reject) => {
			let drawn = 0;
			// The hold's frames draw from animation frame callbacks, so a page whose clock stops runs
			// none and this promise never settles. The clock ends it by naming the stopped clock, as a
			// capture's wait for a live frame does. Each held frame that draws starts the clock again,
			// so a hold whose frames go on, slowly, behind long builds or the bounce light's rounds,
			// passes however long it draws, and a frame whose pipelines never finish building fails by
			// name. The clock sits above the longest wait between two held frames, a capture's wait for
			// pipelines (`BUILD_WAIT_LIMIT_MS`), which the rounds' own waits match.
			let called = false;
			const stopped = () =>
				reject(
					new Error(
						called
							? `no held frame drew within ${(clockMs / 1000).toFixed(0)} seconds, though animation frame callbacks came: a held frame's pipelines or the bounce light's rounds did not finish`
							: `the frame clock stopped: no animation frame callback came within ${(clockMs / 1000).toFixed(0)} seconds, so the held frame cannot draw`,
					),
				);
			let clock = setTimeout(stopped, clockMs);
			const attempt = (timestamp: number) => {
				called = true;
				this.presenter.beginWork();
				this.presenter.stepWarm(timestamp);
				const published = Atomics.load(this.slots, Slot.FramesPublished);
				const from = Atomics.load(this.slots, Slot.HeldFrom);
				const frame = drawn > 0 ? drawn + 1 : from > 0 && from <= published ? from : published;
				// A second round of held frames may still come, once the bounce light's measure of
				// the frames drawn so far is back (D-499).
				const rounds = Atomics.load(this.slots, Slot.HeldRound) !== 0;
				if (!this.stopped && drawn > 0 && frame > published) {
					if (rounds) requestAnimationFrame(attempt);
					else {
						clearTimeout(clock);
						resolve();
					}
					return;
				}
				if (this.stopped) {
					clearTimeout(clock);
					reject(new Error('the engine stopped before it drew the held frame'));
				} else if (published === 0) {
					clearTimeout(clock);
					reject(new Error('the sketch thread published no held frame'));
				} else
					try {
						// The held frames draw in the order they were recorded, so a plan that a later
						// held frame changed leaves an earlier one safe. Only a list of an older GPU
						// device is skipped, and the work that only it records is lost with it.
						const stale = this.presenter.deviceStale(frame);
						if (!this.presenter.readyHeld(frame, stale)) {
							this.presenter.worked();
							requestAnimationFrame(attempt);
							return;
						}
						this.presenter.applyResize();
						Atomics.store(this.slots, Slot.FramesTaken, frame);
						this.presenter.draw(frame, timestamp, stale);
						this.presenter.worked();
						drawn = frame;
						clearTimeout(clock);
						clock = setTimeout(stopped, clockMs);
						called = false;
						if (frame < published || rounds) requestAnimationFrame(attempt);
						else {
							clearTimeout(clock);
							resolve();
						}
					} catch (error) {
						clearTimeout(clock);
						void this.presenter.confirmLoss(error).then(
							(reason) => reject(reason === undefined ? error : new Error(reason)),
							() => reject(error),
						);
					}
			};
			requestAnimationFrame(attempt);
		});
		return this.drawn;
	}

	stop(): void {
		this.stopped = true;
	}
}

export function runRenderLoop(
	renderer: Renderer,
	control: ArrayBufferLike,
	metrics: ArrayBufferLike,
	pacing: FramePacing,
	wake?: WakeTarget,
	fault?: LoopFault,
	presented?: (at: number) => void,
): RenderLoop {
	const { slots } = controlViews(control);
	const presenter = new Presenter(slots, renderer, metrics, pacing, wake, presented);
	let taken = 0;
	let stopped = false;

	const frame = guardFrame(
		(timestamp) => {
			browserCalls++;
			if (stopped || Atomics.load(slots, Slot.Running) === 0) return;
			presenter.beginWork();
			presenter.tick(timestamp);
			presenter.stepWarm(timestamp);
			presenter.wakeBeforeNextFrame();
			presenter.applyResize();
			const published = Atomics.load(slots, Slot.FramesPublished);
			if (frameAfter(published, taken)) {
				// Judge the frame before any wake below. The sketch records no frame after one that the
				// loop has not taken, so this answer holds until the frame draws, though the sketch may
				// record the next frame as soon as the wake reaches it. A skipped list never draws again,
				// so the work that only it records, such as a probe's capture, would be lost.
				const stale = presenter.deviceStale(published);
				if (presenter.ready(published, stale) && presenter.due(timestamp)) {
					taken = published;
					Atomics.store(slots, Slot.FramesTaken, taken);
					notifySlot(slots, Slot.FramesTaken, wake);
					presenter.draw(taken, timestamp, stale);
				}
			}
			presenter.worked();
			requestAnimationFrame(frame);
		},
		fault,
		(error) => presenter.confirmLoss(error),
	);
	requestAnimationFrame(frame);

	return {
		stop: () => {
			stopped = true;
		},
	};
}
