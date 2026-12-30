// The stats overlay's rules for the colors of the frame rate and the work bars against the target
// frame rate. The target is the engine's own (`checkTargetFps`): the one that the calibration and
// the quality governor defend. It is a minimum: 60 frames a second or the page's `targetFps` setting,
// or the display's refresh rate or a `?fps=` cap where that is lower. The frames may come faster.

import { CHECK_HOLD_SHARE } from '../quality/check';

/** How a figure stands against the target: within it, near it, or past it. */
export type Level = 'ok' | 'warn' | 'bad';

/** The share of the target's interval below which a thread's or the GPU's work counts as within it. */
const WORK_OK_SHARE = 0.8;
/**
 * The share of the target frame rate from which the frame rate counts as within it: the share that
 * a preset must hold in the calibration.
 */
const RATE_OK_SHARE = CHECK_HOLD_SHARE;
/** The share of the target frame rate below which the frame rate counts as past it. */
const RATE_BAD_SHARE = 0.75;

/** How a time of work per frame stands against the target's interval. */
export function workLevel(ms: number, targetMs: number): Level {
	return ms <= targetMs * WORK_OK_SHARE ? 'ok' : ms <= targetMs ? 'warn' : 'bad';
}

/**
 * How a feature's GPU time stands against the allowance it may take now. A feature that reports no
 * time, or that declares no budget, has no level.
 */
export function featureLevel(gpuMs: number | null, allowedMs: number | null): Level | undefined {
	if (gpuMs === null || allowedMs === null) return undefined;
	return workLevel(gpuMs, allowedMs);
}

/** How a frame rate stands against the target frame rate. */
export function rateLevel(fps: number, target: number): Level {
	return fps >= target * RATE_OK_SHARE ? 'ok' : fps >= target * RATE_BAD_SHARE ? 'warn' : 'bad';
}
