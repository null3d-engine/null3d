// The calibration's rules, apart from the code that runs it (sketch/calibration.ts and
// sketch/preset-check.ts). When the engine chooses the preset itself, the device hints only
// suggest it, so once the scene has settled, the engine warms the scene up and measures the frame
// rate over a sustained window. It reads the lower of the presented and completed rates, so frames
// that queue on the GPU cannot pass for a healthy rate. A preset holds when that rate reaches most
// of the target. A step down that does not improve the frame rate meaningfully is taken back, so a
// loaded device does not lose picture quality for no gain. These functions are pure, so tests call
// them with any rates, and the docs generator reads the constants.

import type { QualityPreset } from './presets';
import { CALIBRATION_LIMIT_MS, CHECK_MAX_FPS, checkTargetFps } from './target';

export {
	CALIBRATION_LIMIT_MS,
	CHECK_MAX_FPS,
	checkTargetFps,
	maxTargetFps,
	type TargetFps,
} from './target';

/** A preset holds its target when the measured rate reaches this share of it. */
export const CHECK_HOLD_SHARE = 0.9;
/**
 * The fewest frames that the GPU timer must time in a round for its mean to stand for the round's
 * GPU work, where the round has that many. With fewer, the delay stands in.
 */
export const CHECK_GPU_SAMPLES = 10;
/** The fewest timed frames of a round at a low rate, which has less than twice the frames above. */
const FEWEST_GPU_SAMPLES = 3;

/** The frames that the GPU timer must time in a round that completed `frames` frames. */
export function gpuSamplesFor(frames: number): number {
	return Math.min(CHECK_GPU_SAMPLES, Math.max(FEWEST_GPU_SAMPLES, Math.ceil(frames / 2)));
}
/**
 * A round misses clearly when its rate stays under this share of the hold line: a second round
 * could not make the preset hold, so it gets none. A round that misses by less gets its second
 * round, on the way up and on the way down. A first round in quiet runs read as low as 0.867 of
 * its retry, so the bound leaves more than twice that spread.
 */
export const CHECK_CLEAR_MISS_SHARE = 0.75;
/**
 * A lowering improves the frame rate meaningfully when the lowered preset reaches this share more
 * than the last preset that the steps kept. A step that gains less leads on to the next lighter
 * preset, and the kept preset comes back where none gains, so a device that cannot gain from a
 * lighter preset keeps its picture.
 */
export const CHECK_GAIN_SHARE = 0.1;
/**
 * How long in ms the scene must stay settled before the calibration warms it up: nothing loads,
 * uploads or builds. The setup seconds can run far slower than play, so the calibration never
 * measures them.
 */
export const CHECK_SETTLE_QUIET_MS = 300;
/**
 * The longest time in ms that the grace grows while textures wait to upload: uploads slow the
 * frames that carry them, and play does not pay for them.
 */
export const CHECK_UPLOAD_WAIT_MS = 2000;
/**
 * The shortest of the longest completion intervals, in ms, that the calibration takes as a new
 * preset settled. A preset that remakes its shadow map and pipelines draws a frame far longer than
 * play does, and that frame must pass before the next window opens.
 */
export const CHECK_SETTLE_INTERVAL_MS = 100;

/**
 * The longest completion interval, in ms, that a calibration takes as a new preset settled at
 * `targetFps`: twice the target's frame time, and never below the shortest. A preset that holds a
 * low target draws each frame in more than the shortest interval, and would otherwise never settle.
 */
export function settleIntervalMs(targetFps: number): number {
	return Math.max(CHECK_SETTLE_INTERVAL_MS, 2000 / targetFps);
}
/** The frames at play's rate, after a switch, that the calibration waits for before its grace. */
export const CHECK_SETTLE_FRAMES = 2;
/** The longest time in ms that the calibration waits after a switch for the new preset to settle. */
export const CHECK_SETTLE_WAIT_MS = 4000;

/**
 * The calibration's times of each step. A test that drives the calibration with real time shortens
 * them, so it covers the same rules without the wait.
 */
export interface CheckTiming {
	quietMs: number;
	settleLimitMs: number;
	warmUpMs: number;
	graceMs: number;
	uploadWaitMs: number;
	windowMs: number;
}

/**
 * How long the calibration draws the settled scene before its first measurement, in ms. The frames
 * right after the load can still run slower than play.
 */
export const CALIBRATION_WARM_UP_MS = 500;
/**
 * How long the calibration draws before it measures after a switch to another preset, in ms. A new
 * pixel ratio reaches the canvas a frame or two after the change.
 */
export const CALIBRATION_GRACE_MS = 250;
/** How long the calibration measures each preset, in ms: a sustained window, not a moment. */
export const CALIBRATION_WINDOW_MS = 750;

/**
 * The longest time in ms that a calibration waits for the scene to settle before it begins. What
 * the setup awaited has loaded by then, and a player waits behind the loading screen.
 */
export const CALIBRATION_LOAD_MS = 10_000;

/**
 * The longest time, in ms, that a start waits for the scene to settle after earlier starts waited
 * for the whole limit, as for a scene that streams without end.
 */
export const CALIBRATION_SHORT_LOAD_MS = 2000;

/**
 * How long play must keep lasting headroom, in ms, before the next start calibrates again from the
 * stored preset: the time that a step up of the governor stays on trial. On the iPad, heat makes a
 * step up that holds at first fail 9 to 15 seconds later, so a shorter stretch can be a cool GPU.
 */
export const RECALIBRATE_ROOM_MS = 30_000;
/**
 * The age of the stored slowest switches, in ms, after which a calibration measures them afresh:
 * 30 days. One slow outlier, from a hot phone or a busy load, then costs at most a preset lower
 * for that long, and the switches after a browser's or a driver's update are measured again.
 */
export const SWITCH_TIMES_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The age of a stored result, in ms, after which a start calibrates again when enough starts ran
 * it too: four weeks, the time between two releases of Chrome, whose GPU drivers and shader
 * compilers change a device's speed as much as anything else that a page sees.
 */
export const RECALIBRATE_AGE_MS = 28 * 24 * 60 * 60 * 1000;
/**
 * The starts that must run a stored result, besides its age, before a start calibrates it again,
 * so a visitor who comes once a month waits for this many visits, not one.
 */
export const RECALIBRATE_STARTS = 5;
/**
 * Calibrations again in a row that end at the preset they began from double each wait above, up
 * to this many times: 16 times as long.
 */
export const RECALIBRATE_BACK_OFFS = 4;

/** The calibration's times: each step's, and the limit on the whole run after the load. */
export interface CalibrationTiming extends CheckTiming {
	limitMs: number;
}

/** The calibration's times, from its constants. */
export const CALIBRATION_TIMING: CalibrationTiming = {
	quietMs: CHECK_SETTLE_QUIET_MS,
	settleLimitMs: CALIBRATION_LOAD_MS,
	limitMs: CALIBRATION_LIMIT_MS,
	warmUpMs: CALIBRATION_WARM_UP_MS,
	graceMs: CALIBRATION_GRACE_MS,
	uploadWaitMs: CHECK_UPLOAD_WAIT_MS,
	windowMs: CALIBRATION_WINDOW_MS,
};

/**
 * What the calibration measured at one preset.
 *
 * @category api/quality
 */
export interface PresetCheckRound {
	/** The preset that the calibration measured. */
	preset: QualityPreset;
	/** Frames per second that the thread that draws presented. */
	presentedFps: number;
	/** Frames per second that the GPU finished. */
	completedFps: number;
	/**
	 * The ms that the GPU took for each frame on average: the time from a frame's submit until the
	 * news that the GPU finished it, less the time that such news takes, which counts at most a
	 * tenth of the full rate's frame time.
	 */
	gpuDelayMs?: number;
	/**
	 * The ms that the GPU took for each frame on average, from the GPU path's timer queries, where
	 * the GPU path has them and they timed enough of the round's frames. It leaves out the waits
	 * that the delay counts.
	 */
	gpuMs?: number;
	/**
	 * The ms of CPU work for each frame on average: the sketch's step and the frame's draw, added
	 * where one thread runs both, and the larger of the two where each has its own.
	 */
	cpuMs?: number;
	/**
	 * For a round of a first run's calibration that follows a switch to its preset: the ms from the
	 * switch until the preset drew at play's rate, before the round's own grace and window.
	 */
	switchMs?: number;
	/**
	 * For the same round: the pipelines that the switch built, with the programs and compute
	 * pipelines that a feature's preload compiled during it. The engine builds the pipelines of the
	 * presets that the calibration can try while the scene loads, so it is 0 when those builds
	 * covered the preset.
	 */
	pipelines?: number;
	/**
	 * For the same round: of those pipelines, the ones that the preset's frames building ahead asked
	 * for after a build ahead stalled the frames, which the engine then held for the switch to build.
	 * Absent where the switch built none that a stall held.
	 */
	held?: number;
	/**
	 * For a round of a first run's calibration: when the round began, with its grace, in ms of the
	 * calibration's time limit, which counts the reading of the display.
	 */
	startMs?: number;
	/** For the same round: when its measurement ended, in ms of the same limit. */
	endMs?: number;
}

/** The slowest switches of the calibrations that a device stored, which a later one builds by. */
export interface SwitchTimes {
	/** The longest switch, in ms. */
	switchMs: number;
	/** The longest time of a switch for each pipeline that it started, in ms, or 0 for none. */
	pipelineMs: number;
}

/** What a device's stored calibrations know of its switches, which a later calibration builds by. */
export interface KnownSwitches {
	/** The slowest cold switches, while they are younger than `SWITCH_TIMES_AGE_MS`. */
	times?: SwitchTimes;
	/**
	 * The presets that the browser built at a switch, whose later switches find their pipelines in
	 * its cache. Such a switch says nothing of a build, so its time feeds no estimate.
	 */
	built: readonly QualityPreset[];
	/**
	 * A preset whose first switch, cold, froze the frames past the limit. The browser keeps what
	 * that build compiled, so a second switch can find its pipelines in its cache: the climb leaves
	 * the preset's build out of its estimate once, and switches where a round fits.
	 */
	warm?: QualityPreset;
}

/**
 * The least build time of a switch where builds stall, in ms, where no cold switch timed one: its
 * first pipeline, and each further one. A phone measured these: an iPhone 17 in Safari built the
 * first pipeline of a material's module in about 740 ms, and each further one, of that module or
 * another, in about 230 ms.
 */
export const SWITCH_FLOOR_MS = { first: 740, further: 230 } as const;

/** The least build time of a switch of `pipelines` pipelines, or of one where it is not known. */
export const floorBuildMs = (pipelines = 1): number =>
	SWITCH_FLOOR_MS.first + Math.max(0, pipelines - 1) * SWITCH_FLOOR_MS.further;

/** `value` where it is a finite number above 0, else 0, so a damaged time never decides. */
const positive = (value: unknown): number =>
	typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

/**
 * The slower of each time of `a` and the switches of `rounds`, or undefined where neither has a
 * switch. A later start finds in the browser's cache the pipelines of the presets that it measured
 * before, so its fast switches never lower the times that the first, cold ones set. A time that is
 * not a finite number above 0 counts as none.
 */
export function slowestSwitches<Switch extends Pick<PresetCheckRound, 'switchMs' | 'pipelines'>>(
	rounds: readonly Switch[],
	a?: SwitchTimes,
): SwitchTimes | undefined {
	let switchMs = positive(a?.switchMs);
	let pipelineMs = positive(a?.pipelineMs);
	for (const round of rounds) {
		const ms = positive(round.switchMs);
		switchMs = Math.max(switchMs, ms);
		const pipelines = positive(round.pipelines);
		if (pipelines > 0) pipelineMs = Math.max(pipelineMs, ms / pipelines);
	}
	return switchMs > 0 || pipelineMs > 0 ? { switchMs, pipelineMs } : undefined;
}

/**
 * Where the time limit of a first run's calibration went, in ms, as `PresetCheck.times` gives it.
 * The rounds give their own start and end, and each switch its length.
 *
 * @category api/quality
 */
export interface CalibrationTimes {
	/** The ms of the limit that the reading of the display's refresh rate took, before the warm-up. */
	readingMs: number;
	/** The ms that the warm-up took, from the end of that reading until the first round. */
	warmUpMs: number;
	/** The ms of the limit that were left when the calibration ended. */
	leftMs: number;
	/**
	 * The longest wait, in ms, of the probe that looked for a stall of pipeline builds before the
	 * first frame: the time to the GPU's report of work that asks it for nothing, less the time that
	 * the thread that draws spent on its own work meanwhile. Absent where no probe ran.
	 */
	stallProbeMs?: number;
	/**
	 * The reading of the preset that ran before the builds of the other presets ahead: its frames,
	 * the target that they were judged at, and whether they left room for the next preset up
	 * (`found`). Without room, the start built nothing ahead. Absent where no reading ended.
	 */
	room?: RoomReading;
	/**
	 * The heavier preset that the calibration did not climb to because its own builds ahead still
	 * ran when no trial fitted beside them any more: that switch would have built the pipelines in
	 * its frames. Absent where every climb waited for them.
	 */
	unbuilt?: QualityPreset;
	/**
	 * The lighter preset that a step down switched to while its builds ahead still ran, so that the
	 * switch built its pipelines in its frames: a preset that missed would cost every frame of play.
	 * Its round counts what the switch built. Absent where no step down built at its switch.
	 */
	builtAtSwitch?: QualityPreset;
	/**
	 * The preset whose frames stopped coming until a short time past the limit, which ended the
	 * calibration there. It counts as a preset that misses, so the last preset that held stays, or
	 * the one below it where none held. Absent where the frames kept coming.
	 */
	stalled?: QualityPreset;
	/**
	 * The ms past the limit at which frames that had stopped ended the calibration: of the preset
	 * that `stalled` names, or of a step down's switch that built at the switch, which keeps the
	 * preset of that step. Absent where the frames kept coming.
	 */
	overrunMs?: number;
	/**
	 * A climb's switch whose build at the switch froze the frames past the limit: its preset, the
	 * ms that it had run when the calibration ended, and the pipelines that it built where the
	 * start counted them. The calibration ends unfinished at the last preset that held, and the
	 * store keeps the time as a cold switch's, so the next start's estimate holds it and that climb
	 * stops before it freezes again. `warm` marks the second switch to a preset whose cold one
	 * froze, after which the store holds the time too. Absent where no climb's switch overran.
	 */
	overranSwitch?: { preset: QualityPreset; switchMs: number; pipelines?: number; warm?: true };
}

/**
 * The reading of the room for the next preset up, as `CalibrationTimes.room` reports it.
 *
 * @category api/quality
 */
export interface RoomReading {
	/** The frames of the preset that ran, read as a round. */
	round: PresetCheckRound;
	/** The frame rate that the next preset up had to hold. */
	targetFps: number;
	/** True when the round left room for the next preset up. */
	found: boolean;
	/**
	 * True where the reading during the load found no room and the calibration's first round
	 * after the load, which found room, replaced it: the builds ahead then began.
	 */
	afterLoad?: true;
}

/**
 * What the calibration measured, as `engine.mode.presetCheck` reports it: at this start, or at the
 * earlier start whose stored result this one runs.
 *
 * @category api/quality
 */
export interface PresetCheck {
	/** The preset that the engine chose from the device before the calibration. */
	from: QualityPreset;
	/**
	 * The frame rate that each preset had to hold: the display's refresh rate, at most 60 or at
	 * most the page's `targetFps` option.
	 */
	targetFps: number;
	/**
	 * Each preset that the calibration measured, from `from` up while each held, or down while the
	 * device's own preset missed. The preset that the engine runs is `endedAt`; a last round can be a
	 * trial that missed.
	 */
	rounds: PresetCheckRound[];
	/**
	 * True when the engine took this result from an earlier start of the game in this browser on
	 * this device, and did not measure again.
	 */
	reused: boolean;
	/**
	 * The preset that the engine runs once the calibration ended: the last preset that held, or the
	 * lighter one that it stepped down to. Absent while the calibration runs.
	 */
	endedAt?: QualityPreset;
	/**
	 * True when the time of this start's calibration ended before it had measured the next preset to
	 * try, for example when the first frames of the heavier preset take seconds. One such run is no
	 * result yet, so the next start calibrates again: where this run's preset held, from that preset,
	 * with the next one up first. After the second one a result stays, which later starts give without
	 * this mark.
	 */
	unfinished?: true;
	/** For a calibration that measured: where its time limit went. */
	times?: CalibrationTimes;
}

/**
 * The target after a round: the higher of the target so far and the one from the refresh rate that
 * the meter reads now. A GPU that falls behind can slow the meter, which then reads low, so the
 * target never falls during a calibration, and it starts at the rate that the meter read before
 * the calibration's first frame.
 */
export function raiseTarget(targetFps: number, refreshHz: number, highest = CHECK_MAX_FPS): number {
	return Math.max(targetFps, checkTargetFps(refreshHz, highest));
}

/** A rate from a count of frames and the time they covered, in ms; 0 when they covered none. */
export function frameRate(frames: number, ms: number): number {
	return frames > 0 && ms > 0 ? (frames * 1000) / ms : 0;
}

/** The rate that a round reports: the lower of the rates that it presented and completed. */
export function roundRate(round: PresetCheckRound): number {
	return Math.min(round.presentedFps, round.completedFps);
}

/** True when the lower of a round's two rates reaches the share of the target that holds it. */
export function holdsTarget(round: PresetCheckRound, targetFps: number): boolean {
	return roundRate(round) >= targetFps * CHECK_HOLD_SHARE;
}

/**
 * True when `round` holds the display's rate, `displayHz`, which is slower than the target
 * `targetFps`, and both the GPU's work and the CPU's work for each frame fit in the target's frame
 * time by the same share as a rate that holds. Such a display holds the frames, not the preset's
 * cost. The GPU's work is the timer's figure where the GPU path has one, else the delay. The CPU's
 * work matters where the engine draws on the thread whose frame callbacks read the display: a loop
 * that its own work holds to a slow rate reads as a slow display there.
 */
export function holdsDisplay(
	round: PresetCheckRound,
	displayHz: number,
	targetFps: number,
): boolean {
	const fits = (ms: number | undefined) =>
		ms !== undefined && ms * targetFps <= 1000 * CHECK_HOLD_SHARE;
	return (
		displayHz > 0 &&
		holdsTarget(round, displayHz) &&
		fits(round.gpuMs ?? round.gpuDelayMs) &&
		fits(round.cpuMs)
	);
}

/**
 * For each preset, the least ratio of the next preset up's frame cost to its own that the phones'
 * measured pairs gave, less a margin, as D-489 records. A step that no pair measured has 1, so only
 * a cost that already misses keeps it from a try.
 */
export const CLIMB_COST_RATIO: Readonly<Partial<Record<QualityPreset, number>>> = { low: 1.25 };

/**
 * A round's cost for each frame, in ms: the larger of the GPU's work, the timer's figure where the
 * GPU path has one, else the delay, and the CPU's work. Without a GPU figure, the time of a frame
 * at the round's rate, which a display or a frame cap may hold longer than the work takes.
 */
export function frameCostMs(round: PresetCheckRound): number {
	const gpu = round.gpuMs ?? round.gpuDelayMs;
	if (gpu === undefined) {
		const rate = roundRate(round);
		return rate > 0 ? 1000 / rate : Number.POSITIVE_INFINITY;
	}
	return Math.max(gpu, round.cpuMs ?? 0);
}

/**
 * The share of the GPU's work for a frame that does not follow the render scale, such as the
 * shadow maps and the geometry. The rest follows the pixels. On a Pixel 9, half the scale took a
 * little over half of the GPU's time (D-416).
 */
export const FIXED_GPU_SHARE = 0.4;

/**
 * The GPU's work clearly sets the pace of a round when it takes at least this many times as long as
 * the CPU's work.
 */
const GPU_BOUND_RATIO = 2;

/**
 * The GPU's work for a frame of `round`, in ms: the timer's figure, else the shorter of the GPU's
 * delay and the time between two completed frames, where that is clearly longer than the CPU's work.
 * Undefined where neither tells.
 */
function gpuWorkMs({ gpuMs, gpuDelayMs, cpuMs, completedFps }: PresetCheckRound) {
	if (gpuMs !== undefined || gpuDelayMs === undefined || cpuMs === undefined) return gpuMs;
	const workMs = completedFps > 0 ? Math.min(gpuDelayMs, 1000 / completedFps) : gpuDelayMs;
	return workMs >= GPU_BOUND_RATIO * cpuMs ? workMs : undefined;
}

/**
 * The render scale at which play starts at `preset`, as a share of the highest scale, from what
 * `check` measured there: the scale at which the GPU's work fits a frame at `targetFps`, 0 where
 * none does. Only the GPU's own work follows the scale, so where the CPU's work takes longer than
 * that frame, the GPU's work has to fit the CPU's time instead: a lower scale would blur the
 * picture and gain no frame. It is 1 where the calibration did not measure the preset, the preset
 * held the target, no figure tells the GPU's work, or that work fits already.
 */
export function firstScale(check: PresetCheck, preset: QualityPreset, targetFps: number): number {
	const round = check.rounds.findLast((each) => each.preset === preset);
	if (!round || holdsTarget(round, targetFps)) return 1;
	const { cpuMs = 0 } = round;
	const workMs = gpuWorkMs(round) ?? 0;
	const fitMs = Math.max(1000 / targetFps, cpuMs);
	if (workMs <= fitMs) return 1;
	const pixels = (fitMs / workMs - FIXED_GPU_SHARE) / (1 - FIXED_GPU_SHARE);
	return Math.sqrt(Math.max(0, pixels));
}

/**
 * True when the preset of `round` leaves room for the preset above it at `targetFps`: its frame
 * cost, raised by the least cost ratio of that step (`CLIMB_COST_RATIO`), still holds the target.
 * A preset without that room is the last that the calibration tries, and the start builds no
 * preset ahead.
 */
export function roomAbove(round: PresetCheckRound, targetFps: number): boolean {
	const ratio = CLIMB_COST_RATIO[round.preset] ?? 1;
	return frameCostMs(round) * ratio * targetFps * CHECK_HOLD_SHARE <= 1000;
}

/** True when `round` misses the target `targetFps` too far for a second round to make it hold. */
export function clearlyMisses(round: PresetCheckRound, targetFps: number): boolean {
	return roundRate(round) < targetFps * CHECK_HOLD_SHARE * CHECK_CLEAR_MISS_SHARE;
}

/**
 * True when `next` reaches the share more than `previous`, the last preset that the steps kept,
 * that makes a step down worth its picture cost.
 */
export function improved(previous: PresetCheckRound, next: PresetCheckRound): boolean {
	return roundRate(next) >= roundRate(previous) * (1 + CHECK_GAIN_SHARE);
}
