// The frame rate targets and the calibration's time limit, which the start code of the page and of
// the sketch's thread needs before the calibration's own rules load. They are apart from those rules
// (check.ts) so that a start downloads only these. The governor's window and its measure of room
// are here too: the headroom watch, which loads later, reads them without loading the governor. So
// are the rules of the render scale at which play starts, which every start works out from the
// calibration's stored result.

import type { PresetCheck, PresetCheckRound } from './check';
import type { QualityPreset } from './presets';

/**
 * The minimum frame rate that a preset must hold in the calibration, unless the page sets another. A
 * display that refreshes faster gets this minimum too, as a preset that holds it plays smoothly
 * there, and the engine still draws up to the display's rate. It is also the minimum before the
 * display's rate is measured.
 */
export const CHECK_MAX_FPS = 60;
/**
 * The longest time in ms that the calibration of a game's first run takes, once its scene has
 * settled. Shader builds and switches between presets count. The load of the scene before it and
 * time in the background do not.
 */
export const CALIBRATION_LIMIT_MS = 6000;

/** How long one window of frames lasts, in ms. */
export const WINDOW_MS = 250;
/**
 * Frames have room when their mean time since the room started is within this percentage of the
 * budget, and each window's GPU delay is within `ROOM_DELAY_PERCENT`. The mean covers the whole
 * stretch, not each window: where callbacks come from a timer that does not divide the display's
 * period, as in Safari's workers, every 15th frame or so waits two callbacks, and a quarter second
 * holds one or two such gaps. Window by window, the frames at the full rate then measured 97% to
 * 105% of the budget.
 */
export const ROOM_PERCENT = 102;

/**
 * The minimum frame rate that the engine defends, as `createEngine`'s `targetFps` option and the
 * `?target-fps=` switch name it: `display` for the display's full refresh rate, or a whole number
 * of frames per second. Without it, the minimum is 60, or the display's rate where that is lower.
 * It never limits the frame rate: the engine draws up to the display's rate.
 *
 * @category api/quality
 */
export type TargetFps = 'display' | number;

/**
 * The minimum frame rate to defend on a display that is fast enough for it, from the `targetFps`
 * setting: `CHECK_MAX_FPS` without one, and infinity for `display`, which defends the display's own
 * rate. A frame rate cap such as `?fps=` lowers it, since no frames come faster than the cap.
 */
export function maxTargetFps(target: TargetFps | undefined, fpsCap: number | undefined): number {
	const highest = target === 'display' ? Number.POSITIVE_INFINITY : (target ?? CHECK_MAX_FPS);
	return Math.min(highest, fpsCap ?? Number.POSITIVE_INFINITY);
}

/**
 * The minimum frame rate that a preset must hold: `highest`, the minimum that `maxTargetFps` gives,
 * or the display's refresh rate where that is lower. A refresh rate of 0, not measured yet, counts
 * as `CHECK_MAX_FPS`. It limits no frame rate.
 */
export function checkTargetFps(refreshHz: number, highest = CHECK_MAX_FPS): number {
	return Math.min(highest, refreshHz > 0 ? refreshHz : CHECK_MAX_FPS);
}

/** A preset holds its target when the measured rate reaches this share of it. */
export const CHECK_HOLD_SHARE = 0.9;

/** The rate that a round reports: the lower of the rates that it presented and completed. */
export function roundRate(round: PresetCheckRound): number {
	return Math.min(round.presentedFps, round.completedFps);
}

/** True when the lower of a round's two rates reaches the share of the target that holds it. */
export function holdsTarget(round: PresetCheckRound, targetFps: number): boolean {
	return roundRate(round) >= targetFps * CHECK_HOLD_SHARE;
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
