// The render scale at which play starts, from what the calibration measured. The governor works it
// out in every start, also from a stored result, so these rules are apart from the calibration's own
// (check.ts), which load only with a calibration.

import type { PresetCheck, PresetCheckRound } from './check';
import type { QualityPreset } from './presets';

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
 * The render scale at which play starts at `preset`, as a share of the highest scale, from what
 * `check` measured there: the scale at which the GPU's work fits a frame at `targetFps`, 0 where
 * none does. Only the GPU's own work follows the scale, so where the CPU's work takes longer than
 * that frame, the GPU's work has to fit the CPU's time instead: a lower scale would blur the
 * picture and gain no frame. It is 1 where the calibration did not measure the preset, the preset
 * held the target, the GPU path has no timer, or the GPU's work fits already.
 */
export function firstScale(check: PresetCheck, preset: QualityPreset, targetFps: number): number {
	const round = check.rounds.findLast((each) => each.preset === preset);
	if (!round || holdsTarget(round, targetFps)) return 1;
	const { gpuMs = 0, cpuMs = 0 } = round;
	const fitMs = Math.max(1000 / targetFps, cpuMs);
	if (gpuMs <= fitMs) return 1;
	const pixels = (fitMs / gpuMs - FIXED_GPU_SHARE) / (1 - FIXED_GPU_SHARE);
	return Math.sqrt(Math.max(0, pixels));
}
