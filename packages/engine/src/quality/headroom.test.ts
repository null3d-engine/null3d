import { describe, expect, it } from 'bun:test';
import { EARLY_CHECK_STEP_SHARE, EARLY_CHECKS } from '../gpu/completion';
import { ROOM_PERCENT, WINDOW_MS } from './governor';
import {
	HEADROOM_CHECK_STEP_PERCENT,
	HEADROOM_DELAY_PERCENT,
	HEADROOM_FRAMES_PERCENT,
	HEADROOM_OVER_WINDOWS,
	HeadroomWatch,
} from './headroom';

const BUDGET_US = 16_667;
const NEED_MS = 2000;

/** The frames of a window at the budget's rate. */
const FRAMES = Math.round((WINDOW_MS * 1000) / BUDGET_US);

/**
 * A watch whose GPU delays read capped at the line when `capped` holds, its count of tells, and a
 * feed of windows of `frameUs` for `ms`, each of whose `frames` the GPU finishes after the delays of
 * `delaysUs` in turn.
 */
function watch(capped = false) {
	let told = 0;
	let now = 0;
	const headroom = new HeadroomWatch(NEED_MS, capped, () => told++);
	const line = headroom.lateMs(BUDGET_US) * 1000;
	const feed = (
		ms: number,
		frameUs = BUDGET_US,
		delaysUs: number | readonly number[] = BUDGET_US / 2,
		full = true,
		frames = FRAMES,
	) => {
		const delays = typeof delaysUs === 'number' ? [delaysUs] : delaysUs;
		for (const end = now + ms; now < end; ) {
			now += WINDOW_MS;
			let late = 0;
			let sumUs = 0;
			for (let k = 0; k < frames; k++) {
				const us = delays[k % delays.length] as number;
				sumUs += us;
				if (us > line) late++;
			}
			headroom.judge(now, frameUs, sumUs / frames, BUDGET_US, full, frames, late);
		}
		return told;
	};
	return { feed, headroom };
}

/** `count` frames past the line, at `lateUs`, and the rest of `frames` well inside it. */
function split(frames: number, count: number, lateUs = BUDGET_US): number[] {
	const inside = Math.round(BUDGET_US / 2);
	return Array.from({ length: frames }, (_, k) => (k < count ? lateUs : inside));
}

const PATHS = [false, true] as const;

describe('HeadroomWatch', () => {
	it('tells once after a stretch of frames at the target whose GPU has room to spare', () => {
		for (const capped of PATHS) {
			const { feed } = watch(capped);
			expect(feed(NEED_MS - WINDOW_MS)).toBe(0);
			expect(feed(WINDOW_MS)).toBe(1);
			expect(feed(4 * NEED_MS)).toBe(1);
		}
	});

	it('starts again at windows in a row whose GPU needs more of the budget, or with a step taken', () => {
		for (const capped of PATHS) {
			// Where the readings are capped, a frame past the line reads at the next submit.
			const busy = capped ? BUDGET_US : Math.ceil((BUDGET_US * HEADROOM_DELAY_PERCENT) / 100) + 1;
			const { feed } = watch(capped);
			feed(NEED_MS - HEADROOM_OVER_WINDOWS * WINDOW_MS);
			expect(feed(HEADROOM_OVER_WINDOWS * WINDOW_MS, BUDGET_US, busy)).toBe(0);
			feed(NEED_MS - WINDOW_MS);
			expect(feed(WINDOW_MS, BUDGET_US, BUDGET_US / 2, false)).toBe(0);
			expect(feed(NEED_MS)).toBe(1);
		}
	});

	it('starts again after a pause or a load', () => {
		const { feed, headroom } = watch();
		feed(NEED_MS - WINDOW_MS);
		headroom.restart();
		expect(feed(NEED_MS - WINDOW_MS)).toBe(0);
		expect(feed(WINDOW_MS)).toBe(1);
	});

	it('lets one window over the line pass, as a hitch does', () => {
		// On a Pixel 9 one window in about 150 went over the line while the rest sat well inside it.
		for (const capped of PATHS) {
			const hitch = capped ? split(FRAMES, Math.ceil(FRAMES / 2)) : [BUDGET_US * 0.65];
			const { feed } = watch(capped);
			feed(NEED_MS / 2);
			feed(WINDOW_MS, BUDGET_US, hitch);
			expect(feed(NEED_MS / 2 - 2 * WINDOW_MS)).toBe(0);
			expect(feed(WINDOW_MS)).toBe(1);
		}
	});

	it('starts again at a lasting rise at the end of the stretch, which the average would hide', () => {
		// Light windows, then heavy ones: the stretch's average stays inside the line.
		for (const capped of PATHS) {
			const heavy = capped ? split(FRAMES, Math.ceil(FRAMES * 0.7)) : [BUDGET_US * 0.72];
			const { feed } = watch(capped);
			feed(NEED_MS - 3 * WINDOW_MS, BUDGET_US, Math.round(BUDGET_US * 0.42));
			expect(feed(3 * WINDOW_MS, BUDGET_US, heavy)).toBe(0);
			expect(feed(NEED_MS - WINDOW_MS)).toBe(0);
			expect(feed(WINDOW_MS)).toBe(1);
		}
	});

	it('starts again at one window in which the GPU needed the whole budget', () => {
		for (const capped of PATHS) {
			const whole = capped ? split(FRAMES, FRAMES) : [BUDGET_US + 1];
			const { feed } = watch(capped);
			feed(NEED_MS - WINDOW_MS);
			feed(WINDOW_MS, BUDGET_US, whole);
			expect(feed(NEED_MS - WINDOW_MS)).toBe(0);
			expect(feed(WINDOW_MS)).toBe(1);
		}
	});

	it('judges the GPU delay over the whole stretch, where single windows over the line come often', () => {
		// Windows over and inside the line in turn: none follows another over it, and the stretch's
		// mean, or its share of late frames, is past the line.
		for (const capped of PATHS) {
			const overs = capped ? split(FRAMES, FRAMES - 1) : [Math.round(BUDGET_US * 0.84)];
			const insides = capped ? split(FRAMES, 2) : [Math.round(BUDGET_US * 0.4)];
			const { feed } = watch(capped);
			let told = 0;
			for (let k = 0; k < (4 * NEED_MS) / (2 * WINDOW_MS); k++) {
				feed(WINDOW_MS, BUDGET_US, overs);
				told = feed(WINDOW_MS, BUDGET_US, insides);
			}
			expect([capped, told]).toEqual([capped, 0]);
		}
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

	it('judges the mean GPU delay on WebGPU, where the delays are exact', () => {
		// Eight light frames and seven heavy ones in a window: the median is light, but the heavy
		// frames of a preset that costs half again would miss their refresh.
		const lightUs = 6000;
		const heavyUs = 16_600;
		const mixed = Array.from({ length: FRAMES }, (_, k) => (k < 7 ? heavyUs : lightUs));
		const mean = mixed.reduce((sum, us) => sum + us, 0) / FRAMES;
		expect(mean * 100).toBeGreaterThan(BUDGET_US * HEADROOM_DELAY_PERCENT);
		expect(watch().feed(4 * NEED_MS, BUDGET_US, mixed)).toBe(0);
		// The same window holds headroom where the delays read capped, as its median is light.
		expect(watch(true).feed(NEED_MS, BUDGET_US, mixed)).toBe(1);
	});

	it('counts the frames within the line where the delays read capped at a whole frame', () => {
		// On WebGL2 the checks of a frame's fence stop at the line, and a frame that the GPU finishes
		// after them reads at the next submit, as a whole frame. On a Pixel 9 most frames finished
		// well inside the line, while the mean of the readings went over it.
		const lateCount = Math.floor(FRAMES * (1 - HEADROOM_FRAMES_PERCENT / 100));
		const someLate = split(FRAMES, lateCount);
		const mean = someLate.reduce((sum, us) => sum + us, 0) / FRAMES;
		expect(mean * 100).toBeGreaterThan(BUDGET_US * HEADROOM_DELAY_PERCENT);
		expect(watch(true).feed(NEED_MS, BUDGET_US, someLate)).toBe(1);
		// A frame more past the line, and the window's median delay is past it too.
		expect(watch(true).feed(4 * NEED_MS, BUDGET_US, split(FRAMES, lateCount + 1))).toBe(0);
	});

	it('counts a frame that the last check of its fence found a little late as within the line', () => {
		// The last early check sits at the line, and its timer can run late. A frame that no check
		// found reads at the next submit, a whole frame after the one before.
		expect(EARLY_CHECK_STEP_SHARE * 100).toBeCloseTo(HEADROOM_CHECK_STEP_PERCENT);
		expect(EARLY_CHECKS * EARLY_CHECK_STEP_SHARE * 100).toBeCloseTo(HEADROOM_DELAY_PERCENT);
		const lateCheck = Math.round((BUDGET_US * (HEADROOM_DELAY_PERCENT + 2)) / 100);
		expect(watch(true).feed(NEED_MS, BUDGET_US, lateCheck)).toBe(1);
		// Exact delays that long are past the line.
		expect(watch().feed(4 * NEED_MS, BUDGET_US, lateCheck)).toBe(0);
	});

	it('holds headroom in a window with exactly half its frames past the line', () => {
		const frames = 2 * Math.ceil(FRAMES / 2);
		const half = frames / 2;
		const atHalf = watch(true).feed(NEED_MS, BUDGET_US, split(frames, half), true, frames);
		expect(atHalf).toBe(1);
		const pastHalf = split(frames, half + 1);
		expect(watch(true).feed(4 * NEED_MS, BUDGET_US, pastHalf, true, frames)).toBe(0);
	});

	it('shows no headroom in a window in which the GPU finished no frame', () => {
		for (const capped of PATHS) {
			const { feed, headroom } = watch(capped);
			feed(NEED_MS - WINDOW_MS);
			headroom.judge(NEED_MS, BUDGET_US, 0, BUDGET_US, true, 0, 0);
			expect(feed(NEED_MS - WINDOW_MS)).toBe(0);
			expect(feed(WINDOW_MS)).toBe(1);
		}
	});
});
