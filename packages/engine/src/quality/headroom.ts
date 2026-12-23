// The watch for lasting headroom during play, which tells the page that the next start may calibrate
// again from the stored preset. It reads the governor's windows of frames, also while the governor
// is off, as it is on desktops by default. A stretch counts when every setting of the preset
// applies, the GPU finishes each frame well inside the frame's budget, and the frames hold the
// target on average, as for a step up of the governor. Any other window, a pause, a load or a
// window in which a frame started a pipeline build or ran while one built starts the stretch again.
// The watch tells once, and then watches no more.
//
// On WebGL2 the delay is the time to the first check of the frame's fence that found it signaled.
// After each submit the checks come in steps of a tenth of the time between submits, up to six of
// them, so a GPU that finishes early shows headroom there too.

import { ROOM_PERCENT, WINDOW_MS } from './governor';

/**
 * A GPU delay within this percentage of the budget leaves room for the next preset: one that costs
 * the GPU up to half again as much still holds 90 per cent of the target rate, the share at which
 * the calibration counts a preset as holding.
 */
export const HEADROOM_DELAY_PERCENT = 60;

/** Watches the windows of play for a stretch of lasting headroom. */
export class HeadroomWatch {
	/** The start of the stretch, in ms on the frame loop's clock, or -1 with no stretch. */
	private since = -1;
	private windows = 0;
	/** The frame time over the budget, summed over the stretch's windows, in µs. */
	private excessUs = 0;
	private told = false;

	/** `needMs` is the stretch that tells, and `heard` hears it once. */
	constructor(
		private readonly needMs: number,
		private readonly heard: () => void,
	) {}

	/** Starts the stretch again, after a pause, a load or the first frame. */
	restart(): void {
		this.since = -1;
	}

	/**
	 * Judges the window that ends at `now`, in ms: its frame time and GPU delay, and the frame budget,
	 * in µs. `full` says that every setting of the preset applies.
	 */
	judge(now: number, frameUs: number, delayUs: number, budgetUs: number, full: boolean): void {
		if (this.told) return;
		if (!full || delayUs * 100 > budgetUs * HEADROOM_DELAY_PERCENT) {
			this.since = -1;
			return;
		}
		if (this.since < 0) {
			this.since = now - WINDOW_MS;
			this.windows = 0;
			this.excessUs = 0;
		}
		this.windows++;
		this.excessUs += frameUs - budgetUs;
		if (now - this.since < this.needMs) return;
		if (this.excessUs * 100 <= this.windows * budgetUs * (ROOM_PERCENT - 100)) {
			this.told = true;
			this.heard();
		} else this.since = -1;
	}
}
