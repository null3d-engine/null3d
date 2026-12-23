// The preset check's rules, apart from the code that runs it (sketch/preset-check.ts). When the
// engine chooses the preset itself, the device hints only suggest it, so after the first frame and
// once the scene has settled, the engine warms the scene up and measures the frame rate over a
// sustained window: of play, or of the scene that the setup built before play starts, as the
// page's choice of timing says. It reads the lower of the presented and completed rates, so frames
// that queue on the GPU cannot pass for a healthy rate. A preset holds when that rate reaches most
// of the target. Otherwise the engine lowers the preset by one step, and measures again. A step
// that does not improve the frame rate meaningfully is taken back, so a loaded device does not
// lose picture quality for no gain. A check lowers at most one step from the preset it started
// with. On a desktop with core WebGPU, a High that holds comfortably trials Ultra, and keeps it
// only when it holds. These functions are pure, so tests call them with any rates, and the docs
// generator reads the constants.

import type { QualityPreset } from './presets';

/**
 * The highest frame rate that the check asks a preset to hold, unless the page asks for more. A
 * display that refreshes faster still gets this target, as a preset that holds it plays smoothly
 * there too. It is also the target before the display's rate is measured.
 */
export const CHECK_MAX_FPS = 60;
/** A preset holds its target when the measured rate reaches this share of it. */
export const CHECK_HOLD_SHARE = 0.9;
/**
 * A preset holds its target comfortably when the measured rate reaches this share of it, which
 * an upward trial needs before it tries a heavier preset.
 */
export const CHECK_COMFORT_SHARE = 0.98;
/**
 * A lowering improves the frame rate meaningfully when the lowered preset reaches this share more
 * than the preset before it. A step that gains less is taken back, so a device that cannot gain
 * from a lighter preset keeps its picture.
 */
export const CHECK_GAIN_SHARE = 0.1;
/**
 * How long in ms the scene must stay settled before the check warms it up: nothing loads,
 * uploads or builds. The setup seconds can run far slower than play, so the check never measures
 * them.
 */
export const CHECK_SETTLE_QUIET_MS = 300;
/**
 * The longest time in ms that the check waits for the scene to settle. A scene that has not
 * settled by then is measured anyway, so a busy page still gets a check: the warm-up and the
 * window follow the wait as they do after a settled scene.
 */
export const CHECK_SETTLE_LIMIT_MS = 30_000;
/**
 * How long the check draws the settled scene before its first measurement, in ms. Shaders compile
 * and models upload during the setup, and the frames after that can still run slower than play.
 */
export const CHECK_WARM_UP_MS = 3000;
/**
 * How long the check draws before it measures after a switch to another preset, in ms. The first
 * frames after a switch can carry a rebuilt shadow map, and a new pixel ratio reaches the canvas
 * a frame or two after the change.
 */
export const CHECK_GRACE_MS = 500;
/**
 * The longest time in ms that the grace grows while textures wait to upload: uploads slow the
 * frames that carry them, and play does not pay for them.
 */
export const CHECK_UPLOAD_WAIT_MS = 2000;
/** How long the check measures each preset, in ms: a sustained window, not a moment. */
export const CHECK_WINDOW_MS = 1500;
/**
 * The longest completion interval, in ms, that the check takes as the new preset settled. A lower
 * preset that remakes its shadow map and pipelines draws a frame far longer than play does, and
 * that frame must pass before the next window opens.
 */
export const CHECK_SETTLE_INTERVAL_MS = 100;

/**
 * The longest completion interval, in ms, that a calibration takes as a new preset settled at
 * `targetFps`: twice the target's frame time, and never below the check's own. A preset that holds
 * a low target draws each frame in more than the check's interval, and would otherwise never settle.
 */
export function settleIntervalMs(targetFps: number): number {
	return Math.max(CHECK_SETTLE_INTERVAL_MS, 2000 / targetFps);
}
/** The frames at play's rate, after a lowering, that the check waits for before its grace starts. */
export const CHECK_SETTLE_FRAMES = 2;
/** The longest time in ms that the check waits after a lowering for the new preset to settle. */
export const CHECK_SETTLE_WAIT_MS = 4000;

/**
 * The check's times, which the engine uses as the constants above give them. A test that drives the
 * check with real time shortens them, so it covers the same rules without the wait.
 */
export interface CheckTiming {
	quietMs: number;
	settleLimitMs: number;
	warmUpMs: number;
	graceMs: number;
	uploadWaitMs: number;
	windowMs: number;
}

/** The check's times, from its constants. */
export const CHECK_TIMING: CheckTiming = {
	quietMs: CHECK_SETTLE_QUIET_MS,
	settleLimitMs: CHECK_SETTLE_LIMIT_MS,
	warmUpMs: CHECK_WARM_UP_MS,
	graceMs: CHECK_GRACE_MS,
	uploadWaitMs: CHECK_UPLOAD_WAIT_MS,
	windowMs: CHECK_WINDOW_MS,
};

/**
 * The longest time in ms that the calibration of a game's first run takes, once its scene has
 * settled. Shader builds and switches between presets count. The load of the scene before it and
 * time in the background do not.
 */
export const CALIBRATION_LIMIT_MS = 5000;
/** How long the calibration draws the settled scene before its first measurement, in ms. */
export const CALIBRATION_WARM_UP_MS = 500;
/** How long the calibration draws before it measures after a switch to another preset, in ms. */
export const CALIBRATION_GRACE_MS = 250;
/** How long the calibration measures each preset, in ms. */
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
 * The share of the wanted rate at or below which a display is too slow to calibrate on, as one that
 * saves power at 30 Hz is: every preset holds that rate, so a result from it would say nothing.
 */
const CALIBRATION_SLOW_DISPLAY = 0.5;

/** True when `targetFps` comes from a display too slow to calibrate on. */
export function slowDisplay(targetFps: number, maxTargetFps: number): boolean {
	return targetFps > 0 && targetFps <= checkTargetFps(0, maxTargetFps) * CALIBRATION_SLOW_DISPLAY;
}

/** The calibration's times: those of a check, and the limit on the whole run after the load. */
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
 * What the preset check measured at one preset.
 *
 * @category api/quality
 */
export interface PresetCheckRound {
	/** The preset that the check measured. */
	preset: QualityPreset;
	/** Frames per second that the thread that draws presented. */
	presentedFps: number;
	/** Frames per second that the GPU finished. */
	completedFps: number;
	/**
	 * For a round of a first run's calibration that follows a switch to its preset: the ms from the
	 * switch until the preset drew at play's rate, before the round's own grace and window.
	 */
	switchMs?: number;
	/**
	 * For the same round: the pipelines that the switch started to build. The engine builds the
	 * heavier presets' pipelines while the scene loads, so it is 0 when those builds covered the
	 * preset.
	 */
	pipelines?: number;
	/**
	 * For a round of a first run's calibration: when the round began, with its grace, in ms of the
	 * calibration's time limit, which counts the reading of the display.
	 */
	startMs?: number;
	/** For the same round: when its measurement ended, in ms of the same limit. */
	endMs?: number;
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
}

/**
 * What the preset check measured when the engine started, as `engine.mode.presetCheck` reports it.
 *
 * @category api/quality
 */
export interface PresetCheck {
	/** The preset that the engine chose from the device before the check. */
	from: QualityPreset;
	/**
	 * The frame rate that each preset had to hold: the display's refresh rate, at most 60 or at
	 * most the page's `targetFps` option.
	 */
	targetFps: number;
	/**
	 * Each preset that the check measured, from `from` down, or above it for an upward trial. The
	 * preset that the engine runs is `endedAt`; a last round can be a trial that the check took back.
	 */
	rounds: PresetCheckRound[];
	/**
	 * True when the engine took this result from an earlier start of the sketch in this browser on
	 * this device, and did not measure again. The engine stores each check's result for a week. A
	 * check that went on from the rounds of an earlier start, whose check never ended, is false, and
	 * lists those rounds first.
	 */
	reused: boolean;
	/**
	 * The preset that the engine runs when the check ended, when the check ended: the last round's
	 * preset, or the preset that a failed trial took back. Absent while the check runs, and in a
	 * result from an earlier build, whose rounds alone say where it ended.
	 */
	endedAt?: QualityPreset;
	/**
	 * True when the time of this start's calibration ended before it had measured the next preset to
	 * try, for example when the first frames of the heavier preset take seconds. One such run is no
	 * result yet, so the next start calibrates again. After the second one a result stays, which later
	 * starts give without this mark.
	 */
	unfinished?: true;
	/** For a first run's calibration that measured: where its time limit went. */
	times?: CalibrationTimes;
}

/**
 * When the preset check measures, as `createEngine`'s `presetCheck` option and the
 * `?preset-check=` switch name it. With `during-play`, the default, the scene plays from its first
 * frame, and the check measures the first frames of play. With `before-play`, the check measures
 * before the sketch's update runs, and the start waits for it. With `first-run`, the game
 * calibrates once on a device, before its first play: it starts at the device's preset, goes up
 * while a preset holds the target, and keeps the result for good.
 *
 * @category api/engine
 */
export type PresetCheckTiming = 'during-play' | 'before-play' | 'first-run';

/** The values of `PresetCheckTiming`, for the option's and the switch's checks. */
export const PRESET_CHECK_TIMINGS: readonly PresetCheckTiming[] = [
	'during-play',
	'before-play',
	'first-run',
];

/**
 * The frame rate that the engine defends, as `createEngine`'s `targetFps` option and the
 * `?target-fps=` switch name it: `display` for the display's full refresh rate, or a whole number
 * of frames per second that caps the target. Without it, the target is at most 60.
 *
 * @category api/quality
 */
export type TargetFps = 'display' | number;

/**
 * The highest target that a `targetFps` setting and a frame rate cap such as `?fps=` allow:
 * `CHECK_MAX_FPS` without a setting, and infinity for `display` without a cap.
 */
export function maxTargetFps(target: TargetFps | undefined, fpsCap: number | undefined): number {
	const highest = target === 'display' ? Number.POSITIVE_INFINITY : (target ?? CHECK_MAX_FPS);
	return Math.min(highest, fpsCap ?? Number.POSITIVE_INFINITY);
}

/**
 * The frame rate that a preset must hold: the display's refresh rate, at most `highest`. A refresh
 * rate of 0, not measured yet, counts as `CHECK_MAX_FPS`, or `highest` when that is lower.
 */
export function checkTargetFps(refreshHz: number, highest = CHECK_MAX_FPS): number {
	return Math.min(highest, refreshHz > 0 ? refreshHz : CHECK_MAX_FPS);
}

/**
 * The target after a round: the higher of the target so far and the one from the refresh rate that
 * the meter reads now. A GPU that falls behind can slow the meter, which then reads low, so the
 * target never falls during a check, and it starts at the rate that the meter read before the
 * check's first frame. Each round that the check lowered then missed the target that the check
 * reports.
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
 * True when the lower of a round's two rates reaches the share of the target that holds it
 * comfortably, which an upward trial needs.
 */
export function holdsComfortably(round: PresetCheckRound, targetFps: number): boolean {
	return roundRate(round) >= targetFps * CHECK_COMFORT_SHARE;
}

/**
 * True when `next` reaches the share more than `previous` that makes a lowering worth its picture
 * cost.
 */
export function improved(previous: PresetCheckRound, next: PresetCheckRound): boolean {
	return roundRate(next) >= roundRate(previous) * (1 + CHECK_GAIN_SHARE);
}
