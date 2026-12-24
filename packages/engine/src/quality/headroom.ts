// The watch for lasting headroom during play, which tells the page that the next start may calibrate
// again from the stored preset. It reads the governor's windows of frames, also while the governor
// is off, as it is on desktops by default. A stretch counts when every setting of the preset
// applies, the GPU finishes the frames well inside the frame's budget over the stretch, and the
// frames hold the target on average, as for a step up of the governor. The GPU's delay is judged
// over the whole stretch, so one window over the line, such as a hitch, passes. Two windows in a
// row over it start the stretch again, so a lasting rise at its end does not hide in the average.
// So do a window in which the GPU finished no frame or needed the whole budget, a window outside
// the preset's settings, a pause, a load, and a window in which a frame started a pipeline build or
// ran while one built. The watch tells once, and then watches no more.
//
// On WebGPU the GPU's delay of each frame is exact, and the watch judges the mean delay. On WebGL2
// the delay is the time to the first check of the frame's fence that found it signaled. The checks
// come at set shares of the time between submits after each submit, up to the line, so a GPU that
// finishes early shows headroom there too. A frame that finishes after them reads at the next
// submit, so a mean of the readings is false, and the watch counts the frames within the line
// instead.

import { ROOM_PERCENT, WINDOW_MS } from './governor';

/**
 * A mean GPU delay within this percentage of the budget leaves room for the next preset: one that
 * costs the GPU up to half again as much still holds 90 per cent of the target rate, the share at
 * which the calibration counts a preset as holding.
 */
export const HEADROOM_DELAY_PERCENT = 60;
/**
 * The share of the finished frames, in per cent, that must finish within the line where the
 * readings stop at it, as on WebGL2: the median GPU delay is then within the line. A frame that
 * finished past the line reads as a whole frame there, so the readings tell nothing of how far past
 * it the frame finished.
 */
export const HEADROOM_FRAMES_PERCENT = 50;
/**
 * The step between two early checks of a frame's fence on WebGL2, in per cent of the time between
 * submits. A frame counts past the line there only when its reading passes the line by more than a
 * step: no check found it, and it read at the next submit. The last check, at the line, finds a
 * frame a little after the line whenever its timer runs late.
 */
export const HEADROOM_CHECK_STEP_PERCENT = 10;
/** Windows in a row over the line that start the stretch again: a lasting rise, not a hitch. */
export const HEADROOM_OVER_WINDOWS = 2;

/** Watches the windows of play for a stretch of lasting headroom. */
export class HeadroomWatch {
	/** The start of the stretch, in ms on the frame loop's clock, or -1 with no stretch. */
	private since = -1;
	private windows = 0;
	/** The frame time over the budget, summed over the stretch's windows, in µs. */
	private excessUs = 0;
	/** The windows' mean GPU delays, summed over the stretch, in µs. */
	private delayUs = 0;
	/** The finished frames of the stretch, and those of them that finished past the line. */
	private frames = 0;
	private late = 0;
	/** The windows in a row up to the latest that were over the line. */
	private over = 0;
	private told = false;

	/**
	 * `needMs` is the stretch that tells, and `heard` hears it once. `capped` says that the GPU
	 * delays read no later than the line for a frame that finished within it, and as a whole frame
	 * for one that finished past it, as on WebGL2.
	 */
	constructor(
		private readonly needMs: number,
		private readonly capped: boolean,
		private readonly heard: () => void,
	) {}

	/** Starts the stretch again, after a pause, a load or the first frame. */
	restart(): void {
		this.since = -1;
		this.over = 0;
	}

	/**
	 * The GPU delay reading in ms past which a frame counts as finished past the line, for a frame
	 * budget of `budgetUs`: the line itself, or a check's step past it where the readings are capped.
	 */
	lateMs(budgetUs: number): number {
		const percent = HEADROOM_DELAY_PERCENT + (this.capped ? HEADROOM_CHECK_STEP_PERCENT : 0);
		return (budgetUs * percent) / 100_000;
	}

	/**
	 * Judges the window that ends at `now`, in ms: its frame time, mean GPU delay and the frame
	 * budget, in µs, and `late` of its `frames` whose readings passed `lateMs`. `full` says
	 * that every setting of the preset applies.
	 */
	judge(
		now: number,
		frameUs: number,
		delayUs: number,
		budgetUs: number,
		full: boolean,
		frames: number,
		late: number,
	): void {
		if (this.told) return;
		// A window in which the GPU finished no frame, or none within the budget, shows no room.
		const busy = frames === 0 || (this.capped ? late === frames : delayUs > budgetUs);
		if (!full || busy) {
			this.restart();
			return;
		}
		const over = this.capped
			? late * 100 > frames * (100 - HEADROOM_FRAMES_PERCENT)
			: delayUs * 100 > budgetUs * HEADROOM_DELAY_PERCENT;
		this.over = over ? this.over + 1 : 0;
		if (this.over >= HEADROOM_OVER_WINDOWS) {
			this.since = -1;
			return;
		}
		if (this.since < 0) {
			this.since = now - WINDOW_MS;
			this.windows = 0;
			this.excessUs = 0;
			this.delayUs = 0;
			this.frames = 0;
			this.late = 0;
		}
		this.windows++;
		this.excessUs += frameUs - budgetUs;
		this.delayUs += delayUs;
		this.frames += frames;
		this.late += late;
		if (now - this.since < this.needMs) return;
		const room = this.capped
			? this.late * 100 <= this.frames * (100 - HEADROOM_FRAMES_PERCENT)
			: this.delayUs * 100 <= this.windows * budgetUs * HEADROOM_DELAY_PERCENT;
		if (room && this.excessUs * 100 <= this.windows * budgetUs * (ROOM_PERCENT - 100)) {
			this.told = true;
			this.heard();
		} else this.since = -1;
	}
}
