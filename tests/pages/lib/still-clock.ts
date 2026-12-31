// Holds the sketch's time still while its frames go on. Plants sway and leaves flutter by
// `frame.time`, so two pictures of one view match only where both show the same moment.
import { FrameClock } from '../../../packages/engine/src/sketch/clock';

/**
 * Makes every engine of this thread that starts later able to hold its time. The call that this
 * returns holds it from the next frame on: each frame then has the same time and a step of 0. The
 * frames' own time still counts, since the engine waits for its loads by it. That call returns
 * another one, which lets the time go on.
 */
export function stillClock(): () => () => void {
	let still = false;
	const advance = FrameClock.prototype.advance;
	FrameClock.prototype.advance = function (timestamp: number, resumes: number) {
		const { now, ms } = this;
		advance.call(this, timestamp, resumes);
		if (!still) return;
		this.now = now;
		this.ms = ms;
		this.dt = 0;
	};
	return () => {
		still = true;
		return () => {
			still = false;
		};
	};
}
