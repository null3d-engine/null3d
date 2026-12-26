// The measurements of the calibration (sketch/calibration.ts), which the sketch runner loads after
// the first frame when the engine chose the preset itself. It lets the scene settle: no texture
// loads, uploads or pipeline builds, for a short quiet time, so the setup seconds never fall inside
// a measurement. It measures a sustained window of the frames at which the thread that draws
// presented them and the GPU finished them. A round during which the page was hidden or paused
// measures again: a hidden page draws no frames, and the first frame after it carries the hidden
// time as its interval. The target starts at the refresh rate that the meter read before the
// calibration's frames began: a GPU that falls behind slows the frame callbacks, which then read as
// a slower display. The rules and the thresholds live in quality/check.ts.

import {
	type CalibrationTiming,
	CHECK_GPU_SAMPLES,
	CHECK_SETTLE_FRAMES,
	CHECK_SETTLE_INTERVAL_MS,
	CHECK_SETTLE_WAIT_MS,
	type CheckTiming,
	checkTargetFps,
	frameRate,
	gpuSamplesFor,
	type PresetCheck,
	type PresetCheckRound,
	type RoomReading,
	raiseTarget,
	roomAbove,
} from '../quality/check';
import type { QualityPreset } from '../quality/presets';
import {
	gpuDelaySumMs,
	markCheckMeasures,
	RefreshRate,
	RingSums,
	Role,
	SUM_BUSY_MS,
	SUM_INTERVAL_MS,
	SUM_RECORDS,
	sampleGpuTimes,
} from '../shared/metrics';

/** The page's latest reading of the display, as `CheckHost.pageDisplay` gives it. */
export interface PageDisplay {
	hz: number;
	readings: number;
}

/** What the calibration needs from the sketch runner. */
export interface CheckHost {
	/** The metrics buffer, whose rings hold the presented and the completed frames. */
	metrics: ArrayBufferLike;
	/** The preset that runs. */
	readonly preset: QualityPreset;
	/** The time now, in ms, which tests can stand in for. */
	now(): number;
	/** True when the scene has settled: nothing loads, uploads or builds. */
	settled(): boolean;
	/**
	 * True once the scene's settling failed, so that it never settles for the page: a texture
	 * stall, or work that the sketch named and that failed.
	 */
	failed(): boolean;
	/** The heaviest preset that the GPU path allows. */
	readonly highest: QualityPreset;
	/** The calibration's times, where a test shortens them; without it, the constants apply. */
	readonly timing?: Partial<CalibrationTiming>;
	/**
	 * Switches to the preset `to`, and resolves once its first frame is on screen. `check` is the
	 * check's rounds so far, for the page to keep. `building` is asked on each frame while the
	 * preset's pipelines build: with false, the switch stops there, and the frame before stays on
	 * screen until the next switch.
	 */
	change(check: PresetCheck, to: QualityPreset, building?: () => boolean): Promise<void>;
	/**
	 * Switches back to the preset `to`, whose pipelines are all built, without a wait for those of
	 * the preset that it leaves.
	 */
	back(check: PresetCheck, to: QualityPreset): Promise<void>;
	/** Draws a frame with every pipeline of the preset built, after a switch to it that stopped. */
	hold(): Promise<void>;
	/**
	 * Draws a frame of the scene as it stands, and resolves once the thread that draws has taken
	 * it: with false when the engine stopped.
	 */
	drawFrame(): Promise<boolean>;
	/** True while textures wait to upload. */
	uploading(): boolean;
	/** The highest target that the page's `targetFps` setting and the ?fps= switch allow. */
	maxTargetFps: number;
	/** True where one thread runs both the sketch's step and the frame's draw. */
	readonly stepSharesDraw?: boolean;
	/**
	 * The page's latest reading of the display from its own frame callbacks, which the GPU does not
	 * hold back: the rate in hertz, or 0 before the first, and the count of readings so far, 0 where
	 * the page reads none, as where the page's thread draws.
	 */
	pageDisplay?(): PageDisplay;
	/** How many times the page showed again after it was hidden, or resumed after a pause. */
	resumes(): number;
	/** True while the page is hidden or paused, so the frames wait without counting against time. */
	away?(): boolean;
	/** How many times the browser took the GPU away, after which every pipeline builds again. */
	losses(): number;
	/** How many pipelines the thread that draws started to build since the engine started. */
	pipelinesStarted?(): number;
	/**
	 * True while the thread that draws compiles a pipeline: from the start of its build to its end
	 * or failure. A pipeline that waits for its shader file, or that a stall holds, compiles nothing,
	 * and builds with none ending for a stuck build's time (`STUCK_BUILD_MS`) count as stuck.
	 */
	pipelinesBuilding?(): boolean;
	/**
	 * How many pipelines the switch to `preset` would build, where the start counted them ahead
	 * without building them, or undefined where it did not.
	 */
	switchPipelines?(preset: QualityPreset): number | undefined;
	/**
	 * True while the count of the pipelines that the switch to `preset` would build is still to come.
	 * Where builds stall and no frame of that preset ran, the call asks for a frame that counts them
	 * and builds nothing.
	 */
	countsSwitch?(preset: QualityPreset): boolean;
	/**
	 * The longest wait of the probe for a build stall before the first frame, in ms, or 0 where no
	 * probe ran.
	 */
	stallProbeMs?(): number;
	/** The reading of the room for the next preset up, once one ended. */
	roomReading?(): RoomReading | undefined;
	/**
	 * Hands the builds ahead the calibration's first round of the preset that runs, after the load,
	 * where it left room for the next preset up. Where their reading during the load found no room
	 * and nothing built ahead, that round replaces the reading, and the builds ahead begin.
	 */
	roomAfterLoad?(reading: RoomReading): void;
	/**
	 * True where a preset builds its pipelines at the switch to it, so the switch costs their whole
	 * build: where builds ahead stalled a frame, or where pipelines build in the frame, as on WebGL2
	 * without parallel compiles.
	 */
	buildsAtSwitch?(): boolean;
	/**
	 * True while the builds ahead of `preset` run: a frame that builds it ahead waits, or a pipeline
	 * that such a frame asked for still builds. The scene's own builds do not count.
	 */
	aheadBuilding?(preset: QualityPreset): boolean;
}

/** Draws frames until `until` returns false; resolves with false when the engine stopped. */
export async function drawWhile(host: CheckHost, until: () => boolean): Promise<boolean> {
	while (until()) if (!(await host.drawFrame())) return false;
	return true;
}

/** Draws frames for `ms`; resolves false when the engine stopped. */
export async function drawFor(host: CheckHost, ms: number): Promise<boolean> {
	const end = host.now() + ms;
	return drawWhile(host, () => host.now() < end);
}

/**
 * Draws frames until the scene has settled for a quiet time, so a load which starts as soon as
 * the last one ends does not start the warm-up. Resolves false when the engine stopped, or once
 * the scene's settling failed. Such a scene never settles for the page, whose settled signal fails
 * as the calibration ends, and a stalled scene's frames fail for memory. A scene that has not
 * settled within `settleLimitMs` is measured anyway. When it resolves
 * with true, whether the scene settled or the limit passed, it records the time in the metrics
 * header: the start of the measurement.
 */
export async function waitSettled(host: CheckHost, timing: CheckTiming): Promise<boolean> {
	const deadline = host.now() + timing.settleLimitMs;
	let quietSince = -1;
	while (!host.failed() && host.now() < deadline) {
		if (!host.settled()) quietSince = -1;
		else if (quietSince < 0) quietSince = host.now();
		else if (host.now() - quietSince >= timing.quietMs) break;
		if (!(await host.drawFrame())) return false;
	}
	if (host.failed()) return false;
	markCheckMeasures(host.metrics);
	return true;
}

/**
 * Draws frames after the first frame, and after a switch, until the GPU has finished enough
 * frames at play's rate. So the frame that carries the first frame's long finish, or the new
 * preset's pipelines and remade shadow map, does not fall inside the next measured window. A
 * frame counts at play's rate when the GPU finished it within `intervalMs` of the one before. It
 * waits for `waitMs` at most. Resolves false when the engine stopped.
 */
export async function settle(
	host: CheckHost,
	waitMs = CHECK_SETTLE_WAIT_MS,
	intervalMs = CHECK_SETTLE_INTERVAL_MS,
): Promise<boolean> {
	const completed = new RingSums(host.metrics, Role.Completion);
	const end = host.now() + waitMs;
	let settled = 0;
	while (host.now() < end) {
		if (!(await host.drawFrame())) return false;
		const frames = completed.sums[SUM_RECORDS] as number;
		const interval = completed.sums[SUM_INTERVAL_MS] as number;
		completed.add();
		const added = (completed.sums[SUM_RECORDS] as number) - frames;
		if (added === 0) continue;
		const mean = ((completed.sums[SUM_INTERVAL_MS] as number) - interval) / added;
		if (mean > intervalMs) settled = 0;
		else settled += added;
		if (settled >= CHECK_SETTLE_FRAMES) break;
	}
	return true;
}

/** A value to one decimal place. */
const tenths = (value: number) => Math.round(value * 10) / 10;

/** The rate of the records that `sums` took in. */
const rateOf = (sums: RingSums) =>
	tenths(frameRate(sums.sums[SUM_RECORDS] as number, sums.sums[SUM_INTERVAL_MS] as number));

/**
 * The ms that the GPU took for each frame that `completed` took in, on average, less the time that
 * the news of each finish takes, at most its share of a frame at `fps`; undefined without frames.
 */
export function gpuDelayMs(
	host: Pick<CheckHost, 'metrics'>,
	completed: RingSums,
	fps: number,
): number | undefined {
	const frames = completed.sums[SUM_RECORDS] as number;
	if (!(frames > 0)) return undefined;
	const reportMs = new RefreshRate(host.metrics).reportMs;
	return gpuDelaySumMs(completed.sums, reportMs, 1000 / fps) / frames;
}

/**
 * The CPU's work for each frame, from the draw's mean `drawMs` and the sketch's step's `stepMs`:
 * added where one thread runs both, else the larger. Undefined without a draw's figure.
 */
function cpuWork(drawMs: number | undefined, stepMs: number, shared = false): number | undefined {
	if (drawMs === undefined) return undefined;
	return shared ? drawMs + stepMs : Math.max(drawMs, stepMs);
}

/** The mean busy time of the records that `sums` took in, in ms; undefined without records. */
function meanBusyMs(sums: RingSums): number | undefined {
	const records = sums.sums[SUM_RECORDS] as number;
	return records > 0 ? (sums.sums[SUM_BUSY_MS] as number) / records : undefined;
}

/** Where a calibration starts: its first preset, its target so far and its rounds so far. */
export type CheckStart = Pick<PresetCheck, 'from' | 'targetFps' | 'rounds'>;

/**
 * Where a calibration of `preset` starts, before its first frame. Its target starts at
 * `refreshHz`, the rate that the meter read then, once the meter has read one, and at most
 * `maxTargetFps`.
 */
export function checkStart(
	preset: QualityPreset,
	refreshHz: number,
	maxTargetFps: number,
): CheckStart {
	return {
		from: preset,
		targetFps: refreshHz > 0 ? raiseTarget(0, refreshHz, maxTargetFps) : 0,
		rounds: [],
	};
}

/**
 * Measures one sustained window of the preset that runs, after a short grace and while textures
 * upload, with the GPU's delay and the CPU's work for each frame, and the GPU's time from the
 * timer queries where the GPU path has them. The timer times every frame from the grace until the
 * window ends.
 * A round during which the page was hidden, or a pipeline built, measures again while `repeats`
 * allows it, and gives null otherwise. Builds with none ending for a stuck build's time
 * (`STUCK_BUILD_MS`) no longer count. Undefined when the engine stopped.
 */
export async function measure(
	host: CheckHost,
	timing: CheckTiming,
	repeats: () => boolean,
): Promise<PresetCheckRound | null | undefined>;
export async function measure(
	host: CheckHost,
	timing: CheckTiming,
): Promise<PresetCheckRound | undefined>;
export async function measure(
	host: CheckHost,
	timing: CheckTiming,
	repeats = () => true,
): Promise<PresetCheckRound | null | undefined> {
	sampleGpuTimes(host.metrics, true, true);
	try {
		return await measureWindow(host, timing, repeats);
	} finally {
		sampleGpuTimes(host.metrics, false, true);
	}
}

/** The rounds of `measure`, while the GPU timer runs. */
async function measureWindow(
	host: CheckHost,
	timing: CheckTiming,
	repeats: () => boolean,
): Promise<PresetCheckRound | null | undefined> {
	for (;;) {
		const resumes = host.resumes();
		const graceEnd = host.now() + timing.graceMs;
		const uploadEnd = graceEnd + timing.uploadWaitMs;
		const grace = () => host.now() < graceEnd || (host.now() < uploadEnd && host.uploading());
		if (!(await drawWhile(host, grace))) return undefined;
		const presented = new RingSums(host.metrics, Role.Render);
		const completed = new RingSums(host.metrics, Role.Completion);
		const gpu = new RingSums(host.metrics, Role.Gpu);
		const sketch = new RingSums(host.metrics, Role.Sketch);
		const windowEnd = host.now() + timing.windowMs;
		const started = host.pipelinesStarted?.();
		let built = true;
		const measuring = () => {
			if (host.pipelinesBuilding?.()) built = false;
			return host.now() < windowEnd;
		};
		if (!(await drawWhile(host, measuring))) return undefined;
		for (const sums of [presented, completed, gpu, sketch]) sums.add();
		// A build shares the GPU with the frames, so a round with one measures a busy GPU.
		if (host.resumes() !== resumes || !built || host.pipelinesStarted?.() !== started) {
			if (repeats()) continue;
			return null;
		}
		return roundOf(host, presented, completed, sketch, gpu);
	}
}

/** What a round of the preset that runs reports from the sums that its frames added. */
function roundOf(
	host: RoundHost,
	presented: RingSums,
	completed: RingSums,
	sketch: RingSums,
	gpu?: RingSums,
): PresetCheckRound {
	const delayMs = gpuDelayMs(host, completed, checkTargetFps(0, host.maxTargetFps));
	const enough = gpuSamplesFor(completed.sums[SUM_RECORDS] as number);
	const gpuMs = gpu && (gpu.sums[SUM_RECORDS] as number) >= enough ? meanBusyMs(gpu) : undefined;
	const cpuMs = cpuWork(meanBusyMs(presented), meanBusyMs(sketch) ?? 0, host.stepSharesDraw);
	return {
		preset: host.preset,
		presentedFps: rateOf(presented),
		completedFps: rateOf(completed),
		...(delayMs !== undefined && { gpuDelayMs: tenths(delayMs) }),
		...(gpuMs !== undefined && { gpuMs: tenths(gpuMs) }),
		...(cpuMs !== undefined && { cpuMs: tenths(cpuMs) }),
	};
}

/** What a reading of the preset that runs needs of its host. */
export type RoundHost = Pick<CheckHost, 'metrics' | 'preset' | 'maxTargetFps' | 'stepSharesDraw'>;

/**
 * A reading of the preset that runs, from the frames that play draws anyway, such as those of the
 * load after the first frame. It reads them as a round does, with the GPU's timer on every frame
 * while it reads, so a GPU path with a timer gives the GPU's busy time, which leaves out the time
 * that frames wait in the queue. `take` gives the round once the GPU has finished `frames` frames
 * since the reading began, and undefined before that. Where the timer timed some of those frames,
 * it reads on until the timer timed enough for a mean, for twice the frames at most. Each call takes
 * in the frames recorded since the last. The timer goes back to play's rate once the round is given,
 * or at `stop`.
 */
export class PlayReading {
	private readonly presented: RingSums;
	private readonly completed: RingSums;
	private readonly gpu: RingSums;
	private readonly sketch: RingSums;
	private timing = true;

	constructor(
		private readonly host: RoundHost,
		private readonly frames: number,
	) {
		sampleGpuTimes(host.metrics, true, true);
		this.presented = new RingSums(host.metrics, Role.Render);
		this.completed = new RingSums(host.metrics, Role.Completion);
		this.gpu = new RingSums(host.metrics, Role.Gpu);
		this.sketch = new RingSums(host.metrics, Role.Sketch);
	}

	take(): PresetCheckRound | undefined {
		for (const sums of [this.presented, this.completed, this.gpu, this.sketch]) sums.add();
		const completed = this.completed.sums[SUM_RECORDS] as number;
		const timed = this.gpu.sums[SUM_RECORDS] as number;
		if (completed < this.frames) return undefined;
		if (timed > 0 && timed < CHECK_GPU_SAMPLES && completed < this.frames * 2) return undefined;
		this.stop();
		return roundOf(this.host, this.presented, this.completed, this.sketch, this.gpu);
	}

	/**
	 * The reading of the room for the next preset up, once the frames are read: whether their round
	 * leaves room for a preset that must hold `targetFps`.
	 */
	readRoom(targetFps: number): RoomReading | undefined {
		const round = this.take();
		return round && { round, targetFps, found: roomAbove(round, targetFps) };
	}

	/** Puts the GPU's timer back to play's rate, once. */
	stop(): void {
		if (!this.timing) return;
		this.timing = false;
		sampleGpuTimes(this.host.metrics, false, true);
	}
}
