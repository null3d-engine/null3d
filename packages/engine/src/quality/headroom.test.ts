import { describe, expect, it } from 'bun:test';
import { ROOM_PERCENT, WINDOW_MS } from './governor';
import { HEADROOM_DELAY_PERCENT, HeadroomWatch } from './headroom';

const BUDGET_US = 16_667;
const NEED_MS = 2000;

/** A watch, its count of tells, and a feed of windows of `frameUs` and `delayUs` for `ms`. */
function watch() {
	let told = 0;
	let now = 0;
	const headroom = new HeadroomWatch(NEED_MS, () => told++);
	const feed = (ms: number, frameUs = BUDGET_US, delayUs = BUDGET_US / 2, full = true) => {
		for (const end = now + ms; now < end; ) {
			now += WINDOW_MS;
			headroom.judge(now, frameUs, delayUs, BUDGET_US, full);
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
});
