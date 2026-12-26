// The frame rate targets and the calibration's time limit, which the start code of the page and of
// the sketch's thread needs before the calibration's own rules load. They are apart from those rules
// (check.ts) so that a start downloads only these. The governor's window and its measure of room
// are here too: the headroom watch, which loads later, reads them without loading the governor.

/**
 * The highest frame rate that the calibration asks a preset to hold, unless the page asks for more. A
 * display that refreshes faster still gets this target, as a preset that holds it plays smoothly
 * there too. It is also the target before the display's rate is measured.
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
 * The frame time, as a percentage of the budget, from which a miss counts as far: a quarter of the
 * target's rate. A quarter of the pixels, which Low's lowest render scale draws, cannot make up for
 * it. The governor then takes the scale to its floor in one step, and a start that runs a stored
 * calibration with such a miss at Low begins in the lowest quality tier.
 */
export const FAR_MISS_PERCENT = 400;
