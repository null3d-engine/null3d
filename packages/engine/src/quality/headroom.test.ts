import { describe, expect, it } from 'bun:test';
import { ROOM_PERCENT, WINDOW_MS } from './governor';
import { HEADROOM_DELAY_PERCENT, HEADROOM_FRAMES_PERCENT, HeadroomWatch } from './headroom';

const BUDGET_US = 16_667;
const NEED_MS = 2000;

/** The frames of a window at the budget's rate. */
const FRAMES = Math.round((WINDOW_MS * 1000) / BUDGET_US);

/**
 * A watch, its count of tells, and a feed of windows of `frameUs` for `ms`, each of whose frames
 * the GPU finishes after the delays of `delaysUs` in turn.
 */
function watch() {
	let told = 0;
	let now = 0;
	const headroom = new HeadroomWatch(NEED_MS, () => told++);
	const line = headroom.lineMs(BUDGET_US) * 1000;
	const feed = (
		ms: number,
		frameUs = BUDGET_US,
		delaysUs: number | readonly number[] = BUDGET_US / 2,
		full = true,
	) => {
		const delays = typeof delaysUs === 'number' ? [delaysUs] : delaysUs;
		for (const end = now + ms; now < end; ) {
			now += WINDOW_MS;
			let late = 0;
			for (let k = 0; k < FRAMES; k++) if ((delays[k % delays.length] as number) > line) late++;
			headroom.judge(now, frameUs, BUDGET_US, full, FRAMES, late);
		}
		return told;
	};
	return { feed, headroom };
}

describe('HeadroomWatch', () => {
	it('tells once after a stretch of frames at the target whose GPU has room to spare', () => {
		const { feed } = watch();
		expect(feed(NEED_MS - WINDOW_MS)).toBe(0);
		expect(feed(WINDOW_MS)).toBe(1);
		expect(feed(4 * NEED_MS)).toBe(1);
	});

	it('starts again at a window whose GPU needs more of the budget, or with a step taken', () => {
		const { feed } = watch();
		const busy = Math.ceil((BUDGET_US * HEADROOM_DELAY_PERCENT) / 100) + 1;
		feed(NEED_MS - WINDOW_MS);
		expect(feed(WINDOW_MS, BUDGET_US, busy)).toBe(0);
		feed(NEED_MS - WINDOW_MS);
		expect(feed(WINDOW_MS, BUDGET_US, BUDGET_US / 2, false)).toBe(0);
		expect(feed(NEED_MS)).toBe(1);
	});

	it('starts again after a pause or a load', () => {
		const { feed, headroom } = watch();
		feed(NEED_MS - WINDOW_MS);
		headroom.restart();
		expect(feed(NEED_MS - WINDOW_MS)).toBe(0);
		expect(feed(WINDOW_MS)).toBe(1);
	});

	it('judges the frame time on average, as a step up of the governor does', () => {
		const { feed } = watch();
		// Safari's frames come a little late in some windows and early in others.
		const late = Math.round((BUDGET_US * (ROOM_PERCENT + 3)) / 100);
		const early = 2 * BUDGET_US - late;
		for (let k = 0; k < NEED_MS / (2 * WINDOW_MS) - 1; k++) {
			feed(WINDOW_MS, late);
			feed(WINDOW_MS, early);
		}
		feed(WINDOW_MS, late);
		expect(feed(WINDOW_MS, early)).toBe(1);
		// Frames that run long throughout show no headroom.
		const slow = watch();
		expect(slow.feed(4 * NEED_MS, late)).toBe(0);
	});

	it('counts the frames within the line, so readings capped at a whole frame do not move it', () => {
		// On WebGL2 the checks of a frame's fence stop at the line, and a frame that the GPU finishes
		// after them reads at the next submit, as a whole frame. On a Pixel 9 most frames finished
		// well inside the line, while the mean of the readings went over it.
		const inside = Math.round(BUDGET_US / 2);
		const capped = BUDGET_US;
		const share = HEADROOM_FRAMES_PERCENT / 100;
		const lateCount = Math.floor(FRAMES * (1 - share));
		const someLate = Array.from({ length: FRAMES }, (_, k) => (k < lateCount ? capped : inside));
		const mean = someLate.reduce((sum, us) => sum + us, 0) / FRAMES;
		expect(mean * 100).toBeGreaterThan(BUDGET_US * HEADROOM_DELAY_PERCENT);
		expect(watch().feed(NEED_MS, BUDGET_US, someLate)).toBe(1);
		// A frame more past the line, and the window's median delay is past it too.
		const mostLate = Array.from({ length: FRAMES }, (_, k) => (k <= lateCount ? capped : inside));
		expect(watch().feed(4 * NEED_MS, BUDGET_US, mostLate)).toBe(0);
	});

	it('shows no headroom in a window in which the GPU finished no frame', () => {
		const { feed, headroom } = watch();
		feed(NEED_MS - WINDOW_MS);
		headroom.judge(NEED_MS, BUDGET_US, BUDGET_US, true, 0, 0);
		expect(feed(NEED_MS - WINDOW_MS)).toBe(0);
		expect(feed(WINDOW_MS)).toBe(1);
	});
});
