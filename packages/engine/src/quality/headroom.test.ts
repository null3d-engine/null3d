import { describe, expect, it } from 'bun:test';
import { EARLY_CHECK_STEP_SHARE, EARLY_CHECKS } from '../gpu/completion';
import { ROOM_PERCENT, WINDOW_MS } from './governor';
import {
	HEADROOM_CHECK_STEP_PERCENT,
	HEADROOM_DELAY_PERCENT,
	HEADROOM_FRAMES_PERCENT,
	HEADROOM_GPU_TIMES,
	HEADROOM_HEAVY_WINDOWS,
	HEADROOM_RECENT_WINDOWS,
	HeadroomWatch,
} from './headroom';

const BUDGET_US = 16_667;
const NEED_MS = 8000;
/** The windows whose figures together start the stretch again, in ms. */
const RECENT_MS = HEADROOM_RECENT_WINDOWS * WINDOW_MS;

/** The frames of a window at the budget's rate. */
const FRAMES = Math.round((WINDOW_MS * 1000) / BUDGET_US);

/** The GPU times of a window: `times` of them, each of `us`. */
interface GpuTimes {
	us: number;
	times: number;
}

/**
 * A watch whose GPU delays read capped at the line when `capped` holds, its count of tells, and a
 * feed of windows of `frameUs` for `ms`, each of whose `frames` the GPU finishes after the delays of
 * `delaysUs` in turn, with the GPU times of `gpu` where the GPU times its frames.
 */
function watch(capped = false) {
	let told = 0;
	let now = 0;
	const headroom = new HeadroomWatch(NEED_MS, capped, () => told++);
	const line = headroom.lateMs(BUDGET_US, 0) * 1000;
	const feed = (
		ms: number,
		frameUs = BUDGET_US,
		delaysUs: number | readonly number[] = BUDGET_US / 2,
		full = true,
		frames = FRAMES,
		gpu: GpuTimes = { us: 0, times: 0 },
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
			const gpuUs = gpu.us * gpu.times;
			headroom.judge(now, frameUs, sumUs / frames, BUDGET_US, full, frames, late, gpuUs, gpu.times);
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

	it('starts again at a lasting rise of the GPU delay, or with a step taken', () => {
		for (const capped of PATHS) {
			// Where the readings are capped, a frame past the line reads at the next submit.
			const busy = capped
				? split(FRAMES, Math.ceil(FRAMES * 0.7))
				: Math.ceil((BUDGET_US * HEADROOM_DELAY_PERCENT) / 100) + 1;
			const { feed } = watch(capped);
			feed(NEED_MS - RECENT_MS);
			expect(feed(RECENT_MS, BUDGET_US, busy)).toBe(0);
			feed(NEED_MS - WINDOW_MS);
			expect(feed(WINDOW_MS, BUDGET_US, BUDGET_US / 2, false)).toBe(0);
			expect(feed(NEED_MS - WINDOW_MS)).toBe(0);
			expect(feed(WINDOW_MS)).toBe(1);
		}
	});

	it('starts again after a pause or a load', () => {
		const { feed, headroom } = watch();
		feed(NEED_MS - WINDOW_MS);
		headroom.restart();
		expect(feed(NEED_MS - WINDOW_MS)).toBe(0);
		expect(feed(WINDOW_MS)).toBe(1);
	});

	it('lets a hitch over the line pass, while such windows stay rare', () => {
		// On a Pixel 9 one window in about 150 went over the line while the rest sat well inside it.
		expect(NEED_MS / WINDOW_MS).toBeLessThan(2 * HEADROOM_HEAVY_WINDOWS);
		for (const capped of PATHS) {
			const hitch = capped ? split(FRAMES, FRAMES - 1) : [BUDGET_US * 0.95];
			const { feed } = watch(capped);
			feed(NEED_MS / 2);
			feed(WINDOW_MS, BUDGET_US, hitch);
			expect(feed(NEED_MS / 2 - 2 * WINDOW_MS)).toBe(0);
			expect(feed(WINDOW_MS)).toBe(1);
			// A second hitch in a stretch this short is more than one window in twenty.
			const twice = watch(capped);
			twice.feed(NEED_MS / 2);
			twice.feed(WINDOW_MS, BUDGET_US, hitch);
			twice.feed(WINDOW_MS);
			twice.feed(WINDOW_MS, BUDGET_US, hitch);
			expect(twice.feed(NEED_MS / 2)).toBe(0);
		}
	});

	it('starts again at a lasting rise at the end of the stretch, which the average would hide', () => {
		// Light windows, then two seconds of heavy ones: the stretch's average stays inside the line.
		for (const capped of PATHS) {
			const light = capped ? split(FRAMES, 0) : [Math.round(BUDGET_US * 0.42)];
			const heavy = capped ? split(FRAMES, Math.ceil(FRAMES * 0.7)) : [BUDGET_US * 0.72];
			const { feed } = watch(capped);
			feed(NEED_MS - RECENT_MS, BUDGET_US, light);
			expect(feed(RECENT_MS, BUDGET_US, heavy)).toBe(0);
			// The stretch starts again once the light windows outweigh the heavy ones in the last two
			// seconds.
			expect(feed(NEED_MS, BUDGET_US, light)).toBe(0);
			expect(feed(RECENT_MS, BUDGET_US, light)).toBe(1);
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

	it('starts again at windows over the line more often than one in twenty, though the mean is inside it', () => {
		// Windows near the whole budget and light ones in turn: the mean, or the share of late
		// frames, is inside the line, but every other window would miss with a preset half again as
		// heavy.
		for (const capped of PATHS) {
			const heavy = capped ? split(FRAMES, FRAMES - 1) : [Math.round(BUDGET_US * 0.95)];
			const light = capped ? split(FRAMES, 0) : [Math.round(BUDGET_US * 0.2)];
			const { feed } = watch(capped);
			let told = 0;
			for (let k = 0; k < (4 * NEED_MS) / (2 * WINDOW_MS); k++) {
				feed(WINDOW_MS, BUDGET_US, heavy);
				told = feed(WINDOW_MS, BUDGET_US, light);
			}
			expect([capped, told]).toEqual([capped, 0]);
		}
		// The same windows mark where the GPU times its frames and finds each inside the line.
		const roomy = { us: Math.round(BUDGET_US * 0.4), times: 2 };
		const timed = watch();
		let told = 0;
		for (let k = 0; k < NEED_MS / (2 * WINDOW_MS); k++) {
			timed.feed(WINDOW_MS, BUDGET_US, BUDGET_US * 0.95, true, FRAMES, roomy);
			told = timed.feed(WINDOW_MS, BUDGET_US, BUDGET_US * 0.2, true, FRAMES, roomy);
		}
		expect(told).toBe(1);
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
			headroom.judge(NEED_MS, BUDGET_US, 0, BUDGET_US, true, 0, 0, 0, 0);
			expect(feed(NEED_MS - WINDOW_MS)).toBe(0);
			expect(feed(WINDOW_MS)).toBe(1);
		}
	});

	it('judges the GPU time where the GPU times its frames, which leaves out the waits of the delay', () => {
		// On a Pixel 9 the busy phone town read a GPU delay of 12.6 ms and a GPU time of 8.5 ms, and
		// the next preset held the target. Two GPU times a window are enough for a stretch.
		const times = Math.ceil((HEADROOM_GPU_TIMES * WINDOW_MS) / NEED_MS);
		const roomy = { us: Math.round(BUDGET_US * 0.51), times };
		const waits = Math.round(BUDGET_US * 0.75);
		expect(watch().feed(NEED_MS, BUDGET_US, waits, true, FRAMES, roomy)).toBe(1);
		// A GPU time past the line shows no headroom, however short the delay.
		const busy = { us: Math.round(BUDGET_US * 0.65), times };
		expect(watch().feed(4 * NEED_MS, BUDGET_US, BUDGET_US * 0.4, true, FRAMES, busy)).toBe(0);
	});

	it('tells nothing from a stretch with too few GPU times, where the GPU times its frames', () => {
		// One GPU time a window gives a stretch fewer than it needs.
		const few = 1;
		expect((few * NEED_MS) / WINDOW_MS).toBeLessThan(HEADROOM_GPU_TIMES);
		const sparse = { us: Math.round(BUDGET_US * 0.3), times: few };
		expect(watch().feed(4 * NEED_MS, BUDGET_US, BUDGET_US * 0.3, true, FRAMES, sparse)).toBe(0);
		// Once timed, two seconds without a GPU time start the stretch again.
		const { feed } = watch();
		const enough = { us: Math.round(BUDGET_US * 0.3), times: 3 };
		feed(NEED_MS - RECENT_MS, BUDGET_US, BUDGET_US * 0.3, true, FRAMES, enough);
		expect(feed(RECENT_MS, BUDGET_US, BUDGET_US * 0.3)).toBe(0);
		expect(feed(NEED_MS - WINDOW_MS, BUDGET_US, BUDGET_US * 0.3, true, FRAMES, enough)).toBe(0);
		expect(feed(WINDOW_MS, BUDGET_US, BUDGET_US * 0.3, true, FRAMES, enough)).toBe(1);
	});

	it('counts a frame past the line only once the report delay has passed too', () => {
		const report = 3;
		for (const capped of PATHS) {
			const headroom = new HeadroomWatch(NEED_MS, capped, () => {});
			expect(headroom.lateMs(BUDGET_US, report) - headroom.lateMs(BUDGET_US, 0)).toBeCloseTo(
				report,
			);
			// A report delay past a quarter of the budget counts that quarter only.
			expect(headroom.lateMs(BUDGET_US, BUDGET_US) - headroom.lateMs(BUDGET_US, 0)).toBeCloseTo(
				BUDGET_US / 4000,
			);
		}
	});
});
