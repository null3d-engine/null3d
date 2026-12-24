// The watch for lasting headroom during play, which tells the page that the next start may calibrate
// again from the stored preset. It reads the governor's windows of frames, also while the governor
// is off, as it is on desktops by default. A stretch counts when every setting of the preset
// applies, the GPU's work for each frame stays well inside the frame's budget over the stretch, and
// the frames hold the target on average, as for a step up of the governor. The GPU's work is judged
// over the whole stretch, so a window over the line, such as a hitch, passes, while such windows
// stay at one in twenty of the stretch or fewer. More start the stretch again, so frames that switch
// between heavy and light do not hide in the average. So do the last two seconds over the line, so a
// lasting rise at its end does not hide in the average either, and so does a window in which the GPU finished no frame or needed the whole budget, a window
// outside the preset's settings, a pause, a load, and a window in which a frame started a pipeline
// build or ran while one built. The watch tells once, and then watches no more.
//
// Where the GPU times its frames, the watch judges the GPU's time per frame, which holds the GPU's
// work alone. Elsewhere it judges the GPU delay, the time from a frame's submit to the news that it
// finished, less the report delay: the part of that time that the news itself takes, which the
// thread that draws measures with work that asks the GPU for nothing. What is left still holds the
// frame's wait behind the frame before it and behind the browser's own GPU work, so it reads above
// the GPU's work and can only show less room than there is. On WebGPU the delay of each frame is
// exact, and the watch judges the mean. On WebGL2 the delay is the time to the first check of the
// frame's fence that found it signaled. The checks come at set shares of the time between submits
// after each submit, up to the line, each after the report delay, so a GPU that finishes early shows
// headroom there too. A frame that finishes after them reads at the next submit, so a mean of the
// readings is false, and the watch counts the frames within the line instead.

import { reportWithin } from '../shared/metrics';
import { ROOM_PERCENT, WINDOW_MS } from './governor';

/**
 * A mean GPU time or delay within this percentage of the budget leaves room for the next preset:
 * one that costs the GPU up to half again as much still holds 90 per cent of the target rate, the
 * share at which the calibration counts a preset as holding.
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
/**
 * The windows whose figures together start the stretch again when they are over the line: two
 * seconds, so a lasting rise does, and a hitch of a window or two amid frames inside the line
 * does not.
 */
export const HEADROOM_RECENT_WINDOWS = 8;
/**
 * The GPU times that a stretch needs before it can tell, where the GPU times its frames: about two
 * a second of the stretch. The engine times one frame in eleven, so a stretch at 30 frames a
 * second holds about 80 and one at 60 about 160. A stretch with fewer tells nothing: too few
 * timed frames could miss the heavy ones.
 */
export const HEADROOM_GPU_TIMES = 60;
/**
 * A stretch passes while at most one of this many of its windows is over the line: on a Pixel 9
 * one window in about 150 was, from hitches amid frames well inside the line. Windows over the line
 * that come more often show frames that a preset half again as heavy would hold only on average.
 */
export const HEADROOM_HEAVY_WINDOWS = 20;

/**
 * The figures that the watch keeps for a span of windows: the windows, their mean GPU delays summed
 * in µs, the finished frames and those past the line, and the GPU times summed in µs and counted.
 */
const WINDOWS = 0;
const DELAY_US = 1;
const FRAMES = 2;
const LATE = 3;
const GPU_US = 4;
const GPU_TIMES = 5;
const FIGURES = 6;

/** Watches the windows of play for a stretch of lasting headroom. */
export class HeadroomWatch {
	/** The start of the stretch, in ms on the frame loop's clock, or -1 with no stretch. */
	private since = -1;
	/** The frame time over the budget, summed over the stretch's windows, in µs. */
	private excessUs = 0;
	/** The stretch's windows over the line. */
	private heavy = 0;
	/** The stretch's figures, by the indices above. */
	private readonly stretch = new Float64Array(FIGURES);
	/** The figures of each of the latest windows, a ring that `recentCount` counts into. */
	private readonly recent = new Float64Array(FIGURES * HEADROOM_RECENT_WINDOWS);
	private recentCount = 0;
	/** The figures that `inside` sums, kept so that judging allocates nothing. */
	private readonly sums = new Float64Array(FIGURES);
	/** True once a GPU time came: the GPU times its frames, and the watch judges them. */
	private timed = false;
	private toldRoom = false;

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

	/** True once the watch told of headroom. */
	get told(): boolean {
		return this.toldRoom;
	}

	/** Starts the stretch again, after a pause, a load or the first frame. */
	restart(): void {
		this.since = -1;
		this.recentCount = 0;
	}

	/**
	 * The GPU delay reading in ms past which a frame counts as finished past the line, for a frame
	 * budget of `budgetUs` and a report delay of `reportMs`: the line after the report delay, within
	 * its share of the budget, and a check's step past it where the readings are capped.
	 */
	lateMs(budgetUs: number, reportMs: number): number {
		const percent = HEADROOM_DELAY_PERCENT + (this.capped ? HEADROOM_CHECK_STEP_PERCENT : 0);
		return reportWithin(reportMs, budgetUs / 1000) + (budgetUs * percent) / 100_000;
	}

	/**
	 * Judges the window that ends at `now`, in ms: its frame time, its mean GPU delay less the
	 * report delay and the frame budget, in µs, `late` of its `frames` whose readings passed
	 * `lateMs`, and `gpuTimes` GPU times that sum to `gpuUs`. `full` says that every setting of the
	 * preset applies.
	 */
	judge(
		now: number,
		frameUs: number,
		delayUs: number,
		budgetUs: number,
		full: boolean,
		frames: number,
		late: number,
		gpuUs: number,
		gpuTimes: number,
	): void {
		if (this.toldRoom) return;
		// A window in which the GPU finished no frame, or none within the budget, shows no room.
		const busy = frames === 0 || (this.capped ? late === frames : delayUs > budgetUs);
		if (!full || busy) {
			this.restart();
			return;
		}
		if (gpuTimes > 0) this.timed = true;
		const recent = this.recent;
		const at = (this.recentCount++ % HEADROOM_RECENT_WINDOWS) * FIGURES;
		recent[at + WINDOWS] = 1;
		recent[at + DELAY_US] = delayUs;
		recent[at + FRAMES] = frames;
		recent[at + LATE] = late;
		recent[at + GPU_US] = gpuUs;
		recent[at + GPU_TIMES] = gpuTimes;
		if (this.recentCount >= HEADROOM_RECENT_WINDOWS && !this.inside(recent, budgetUs, 0)) {
			this.since = -1;
			return;
		}
		const { stretch } = this;
		if (this.since < 0) {
			this.since = now - WINDOW_MS;
			this.excessUs = 0;
			this.heavy = 0;
			stretch.fill(0);
		}
		if (this.over(delayUs, budgetUs, frames, late, gpuUs, gpuTimes)) this.heavy++;
		if (this.heavy * HEADROOM_HEAVY_WINDOWS > this.needMs / WINDOW_MS) {
			this.since = -1;
			return;
		}
		this.excessUs += frameUs - budgetUs;
		for (let k = 0; k < FIGURES; k++)
			stretch[k] = (stretch[k] as number) + (recent[at + k] as number);
		if (now - this.since < this.needMs) return;
		const windows = stretch[WINDOWS] as number;
		const holds = this.excessUs * 100 <= windows * budgetUs * (ROOM_PERCENT - 100);
		if (holds && this.inside(stretch, budgetUs, HEADROOM_GPU_TIMES)) {
			this.toldRoom = true;
			this.heard();
		} else this.since = -1;
	}

	/**
	 * True when one window's figures pass the line: more than half its frames past it where the
	 * readings are capped, its mean GPU time where the GPU times its frames and the window holds
	 * GPU times, and its mean GPU delay elsewhere.
	 */
	private over(
		delayUs: number,
		budgetUs: number,
		frames: number,
		late: number,
		gpuUs: number,
		gpuTimes: number,
	): boolean {
		if (this.capped) return late * 100 > frames * (100 - HEADROOM_FRAMES_PERCENT);
		const line = budgetUs * HEADROOM_DELAY_PERCENT;
		if (this.timed) return gpuTimes > 0 && gpuUs * 100 > gpuTimes * line;
		return delayUs * 100 > line;
	}

	/**
	 * True when the figures of `windows` together keep the GPU inside the line: half the frames
	 * within it where the readings are capped, the mean GPU time where the GPU times its frames, and
	 * the mean GPU delay elsewhere. Where the GPU times its frames, fewer than `leastTimes` of them,
	 * or none, tell of no room. `windows` holds one span's figures, or a ring of spans' figures.
	 */
	private inside(windows: Float64Array, budgetUs: number, leastTimes: number): boolean {
		const sums = this.sums;
		sums.fill(0);
		for (let k = 0; k < windows.length; k++)
			sums[k % FIGURES] = (sums[k % FIGURES] as number) + (windows[k] as number);
		if (this.capped)
			return (
				(sums[LATE] as number) * 100 <= (sums[FRAMES] as number) * (100 - HEADROOM_FRAMES_PERCENT)
			);
		const line = budgetUs * HEADROOM_DELAY_PERCENT;
		if (this.timed) {
			const times = sums[GPU_TIMES] as number;
			return times > 0 && times >= leastTimes && (sums[GPU_US] as number) * 100 <= times * line;
		}
		return (sums[DELAY_US] as number) * 100 <= (sums[WINDOWS] as number) * line;
	}
}
