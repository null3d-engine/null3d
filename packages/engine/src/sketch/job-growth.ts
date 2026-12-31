// Decides when a scene needs more job workers, from the parallel work that its frames hand out. The
// scene's runner holds one and feeds it once a frame.

import type { CoreGlue } from '../shared/core';

/** Frames over which the sketch thread averages its parallel work before it asks for job workers. */
const JOB_WINDOW = 30;
/**
 * The longest a window waits for its frames, in whole milliseconds of the sketch's own time, and
 * the fewest frames it judges: a software GPU draws so few frames a second that a window of frames
 * alone would never end inside a page's run, so the deadline ends the window once it holds the
 * fewest frames. The count reads no clock for this and allocates nothing per frame: the sketch's
 * own step time carries the deadline, and a step is capped at a quarter second, so the deadline takes as few
 * as eight frames. The mean over the frames it has then decides as it does for a full window.
 */
const JOB_WINDOW_MS = 2000;
/** The fewest frames a window needs before the deadline may end it. */
const JOB_WINDOW_MIN_FRAMES = 2;
/**
 * The mean time per frame that the sketch thread spends in loops it hands out, in microseconds,
 * from which it asks for more job workers: twice as many, and at least 2.
 */
const JOB_GROW_US = 200;
/**
 * Whole milliseconds of sketch time that the sketch thread leaves its parallel loops untimed after
 * a window with too little work, before it times them again. Each timing reads the browser's clock,
 * which allocates a number. It is a time, so a slow frame rate holds the job workers back no longer
 * than a fast one does. The check keeps whole milliseconds in its fields, because a fraction there
 * allocates a number object at each store on some browsers.
 */
const JOB_PAUSE_MS = 4500;
/**
 * The least work that a frame hands out to parallel loops, in the loops' base units such as rows,
 * keys or triangles, for the sketch thread to start timing its loops: it reads the loops' time
 * only once a frame hands out enough work for the timing to matter. Counting the work reads no
 * clock, so a scene whose frames hand out less reads none.
 */
export const JOB_TIMED_WORK = 2048;

/** The sketch's time, in whole milliseconds. */
interface SketchTime {
	readonly ms: number;
}

export class JobGrowth {
	/** The parallel work of the frames in the current window, in whole microseconds. */
	private windowUs = 0;
	private windowFrames = 0;
	/** The sketch time at which the window's first frame arrived. */
	private windowStart = 0;
	/** The sketch time at which the parallel loops are timed again, or -1 while nothing pauses. */
	private pauseUntil = -1;
	/** Whether the core times the parallel loops that the sketch thread hands out. */
	private timing = false;

	/** `most` is the most job workers that the page can start. */
	constructor(
		private readonly glue: CoreGlue,
		private readonly most: number,
	) {}

	/**
	 * Forgets the old scene's window, which holds that scene's work, and its pause, which was read
	 * on the clock that starts again. The core times its loops as before.
	 */
	beginScene(): void {
		this.pauseUntil = -1;
		this.windowUs = 0;
		this.windowFrames = 0;
	}

	/**
	 * Adds a frame's parallel work to the window, and at the window's end returns how many job
	 * workers to ask for: twice the `asked` ones, and at least 2, when the frames handed out enough
	 * work to share, else 0. The window ends at its frame count, or at its deadline once it holds
	 * enough frames, so a slow GPU asks as a fast one does. The loops stay untimed until a frame
	 * hands out `JOB_TIMED_WORK` or more work, so a scene with less reads no clock. From the next
	 * frame on, every frame is timed and the window runs, so it judges the same frames, all timed,
	 * whatever the work of each. After a window with too little work, the loops go untimed for a
	 * while, then wait for such a frame again; once every job worker has been asked for, for good.
	 */
	step(clock: SketchTime, asked: number): number {
		const { glue } = this;
		if (asked >= this.most) {
			this.time(false);
			return 0;
		}
		// Read in every frame, so that the count covers one frame.
		const enoughWork = glue.takeHandedWork() >= JOB_TIMED_WORK;
		if (this.pauseUntil >= 0) {
			if (clock.ms < this.pauseUntil) return 0;
			this.pauseUntil = -1;
		}
		if (!this.timing) {
			if (enoughWork) this.time(true);
			return 0;
		}
		if (this.windowFrames === 0) this.windowStart = clock.ms;
		this.windowUs += glue.takeHandedUs();
		this.windowFrames++;
		const byFrames = this.windowFrames >= JOB_WINDOW;
		const byDeadline =
			this.windowFrames >= JOB_WINDOW_MIN_FRAMES && clock.ms - this.windowStart >= JOB_WINDOW_MS;
		if (!byFrames && !byDeadline) return 0;
		const enough = this.windowUs >= JOB_GROW_US * this.windowFrames;
		this.windowUs = 0;
		this.windowFrames = 0;
		if (enough) return Math.max(2, asked * 2);
		this.pauseUntil = clock.ms + JOB_PAUSE_MS;
		this.time(false);
		return 0;
	}

	/** Starts or stops the core's timing of the parallel loops that this thread hands out. */
	private time(on: boolean): void {
		if (this.timing === on) return;
		this.timing = on;
		this.glue.timeHandedLoops(on);
	}
}
