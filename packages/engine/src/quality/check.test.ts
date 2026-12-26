import { describe, expect, it } from 'bun:test';
import {
	CHECK_GAIN_SHARE,
	CHECK_HOLD_SHARE,
	CHECK_MAX_FPS,
	CLIMB_COST_RATIO,
	checkTargetFps,
	frameCostMs,
	frameRate,
	gpuSamplesFor,
	holdsTarget,
	improved,
	maxTargetFps,
	type PresetCheck,
	type PresetCheckRound,
	raiseTarget,
	roomAbove,
	roundRate,
} from './check';
import { FIXED_GPU_SHARE, firstScale } from './target';

describe('the preset check', () => {
	it("targets the display's refresh rate, at most 60 and at most the ?fps= rate", () => {
		expect(checkTargetFps(144)).toBe(CHECK_MAX_FPS);
		expect(checkTargetFps(120)).toBe(60);
		expect(checkTargetFps(60)).toBe(60);
		expect(checkTargetFps(50)).toBe(50);
		expect(checkTargetFps(120, 30)).toBe(30);
		expect(checkTargetFps(24, 30)).toBe(24);
	});

	it('targets 60 before the refresh rate is measured', () => {
		expect(checkTargetFps(0)).toBe(60);
		expect(checkTargetFps(0, 30)).toBe(30);
		expect(checkTargetFps(0, Number.POSITIVE_INFINITY)).toBe(60);
		expect(checkTargetFps(0, 120)).toBe(60);
	});

	it('caps the target at 60 by default, at a number, or not at all for the display', () => {
		expect(maxTargetFps(undefined, undefined)).toBe(CHECK_MAX_FPS);
		expect(maxTargetFps('display', undefined)).toBe(Number.POSITIVE_INFINITY);
		expect(maxTargetFps(120, undefined)).toBe(120);
		expect(maxTargetFps(30, undefined)).toBe(30);
		// The ?fps= cap holds every setting down.
		expect(maxTargetFps(undefined, 30)).toBe(30);
		expect(maxTargetFps('display', 90)).toBe(90);
		expect(maxTargetFps(120, 144)).toBe(120);
		expect(maxTargetFps(undefined, 120)).toBe(60);
	});

	it("defends the display's full rate when the page asks for it", () => {
		const display = maxTargetFps('display', undefined);
		expect(checkTargetFps(144, display)).toBe(144);
		expect(checkTargetFps(120, display)).toBe(120);
		expect(checkTargetFps(60, display)).toBe(60);
		expect(checkTargetFps(120, maxTargetFps(90, undefined))).toBe(90);
		expect(checkTargetFps(60, maxTargetFps(90, undefined))).toBe(60);
		// A check that starts before the meter reads raises its target once it does.
		expect(raiseTarget(raiseTarget(0, 0, display), 120, display)).toBe(120);
	});

	it('never lowers the target when a busy GPU slows the refresh meter', () => {
		expect(raiseTarget(0, 60)).toBe(60);
		expect(raiseTarget(60, 30)).toBe(60);
		expect(raiseTarget(50, 60)).toBe(60);
		expect(raiseTarget(0, 0)).toBe(60);
		expect(raiseTarget(30, 120, 30)).toBe(30);
	});

	it('counts frames per second, and 0 when no frame or no time passed', () => {
		expect(frameRate(30, 500)).toBe(60);
		expect(frameRate(0, 500)).toBe(0);
		expect(frameRate(5, 0)).toBe(0);
	});

	it('holds a target that the lower of the two rates reaches most of', () => {
		const round = (presentedFps: number, completedFps: number) => ({
			preset: 'high' as const,
			presentedFps,
			completedFps,
		});
		const edge = 60 * CHECK_HOLD_SHARE;
		expect(holdsTarget(round(60, 60), 60)).toBe(true);
		expect(holdsTarget(round(60, edge), 60)).toBe(true);
		expect(holdsTarget(round(60, edge - 0.1), 60)).toBe(false);
		// Frames that queue on the GPU cannot pass for a healthy rate.
		expect(holdsTarget(round(60, 30), 60)).toBe(false);
		expect(holdsTarget(round(30, 60), 60)).toBe(false);
		expect(holdsTarget(round(29, 29), 30)).toBe(true);
		expect(roundRate(round(60, 30))).toBe(30);
	});

	it('calls a lowering meaningful only when it gains the share more than before', () => {
		const round = (fps: number) => ({
			preset: 'high' as const,
			presentedFps: fps,
			completedFps: fps,
		});
		const before = round(25);
		expect(improved(before, round(25 * (1 + CHECK_GAIN_SHARE)))).toBe(true);
		expect(improved(before, round(25 * (1 + CHECK_GAIN_SHARE) - 0.1))).toBe(false);
		expect(improved(before, round(24))).toBe(false);
	});
});

describe('the first render scale', () => {
	/** A calibration that ended at Low, with these times of one round there. */
	const checked = (times: Partial<PresetCheckRound>): PresetCheck => ({
		from: 'low',
		targetFps: 30,
		rounds: [{ preset: 'low', presentedFps: 15, completedFps: 14.9, ...times }],
		reused: false,
		endedAt: 'low',
	});

	it("is the scale at which the GPU's work fits a frame", () => {
		const scale = firstScale(checked({ gpuMs: 45, cpuMs: 20 }), 'low', 30);
		expect(45 * (FIXED_GPU_SHARE + (1 - FIXED_GPU_SHARE) * scale * scale)).toBeCloseTo(1000 / 30);
		// A Pixel 9 on a heavy scene: its scale lies under Low's floor.
		const pixel = firstScale(checked({ gpuMs: 66.8, cpuMs: 27.3 }), 'low', 30);
		expect(pixel).toBeGreaterThan(0.3);
		expect(pixel).toBeLessThan(0.5);
		// The work that no scale lightens takes the whole frame.
		expect(firstScale(checked({ gpuMs: 200, cpuMs: 20 }), 'low', 30)).toBe(0);
	});

	it('is the whole scale where fewer pixels are not known to help', () => {
		expect(firstScale(checked({ gpuMs: 33, cpuMs: 60 }), 'low', 30)).toBe(1);
		expect(firstScale(checked({ gpuMs: 50, cpuMs: 60 }), 'low', 30)).toBe(1);
		// A GPU that works on two frames at once can hold the target with longer times than its frame.
		const held = { presentedFps: 30, completedFps: 29.5, gpuMs: 45, cpuMs: 10 };
		expect(firstScale(checked(held), 'low', 30)).toBe(1);
		// Without the timer's figure, a delay near the processor's work does not tell the GPU's work.
		expect(firstScale(checked({ gpuDelayMs: 101, cpuMs: 40 }), 'low', 30)).toBe(1);
		expect(firstScale(checked({ gpuDelayMs: 101 }), 'low', 30)).toBe(1);
		expect(firstScale(checked({ gpuMs: 66.8 }), 'medium', 30)).toBe(1);
	});

	it('takes the frame time where the GPU clearly sets the pace and the timer gave no figure', () => {
		// A Pixel 9 on Island: its round timed too few frames.
		const pixel = { presentedFps: 11, completedFps: 9.7, gpuDelayMs: 119.9, cpuMs: 30.5 };
		expect(firstScale(checked(pixel), 'low', 30)).toBe(0);
		// The delay counts the waits too, so it stands in only up to the time of a frame.
		const paced = { presentedFps: 20, completedFps: 20, cpuMs: 11.5 };
		const fromFrame = firstScale(checked({ ...paced, gpuDelayMs: 90 }), 'low', 30);
		expect(fromFrame).toBe(firstScale(checked({ ...paced, gpuMs: 50 }), 'low', 30));
		expect(fromFrame).toBeLessThan(1);
		// The timer's figure counts first.
		expect(firstScale(checked({ ...paced, gpuDelayMs: 90, gpuMs: 30 }), 'low', 30)).toBe(1);
	});

	it('asks the GPU timer for half the frames of a slow round, for three at least and ten at most', () => {
		expect([1, 4, 8, 11, 20, 60].map(gpuSamplesFor)).toEqual([3, 3, 4, 6, 10, 10]);
	});

	it("goes no lower than the processor's time lets the frames gain", () => {
		const fits = (cpuMs: number) => firstScale(checked({ gpuMs: 66.8, cpuMs }), 'low', 30);
		const scale = fits(50);
		expect(66.8 * (FIXED_GPU_SHARE + (1 - FIXED_GPU_SHARE) * scale * scale)).toBeCloseTo(50);
		expect(scale).toBeGreaterThan(fits(30));
		expect(fits(30)).toBe(fits(0));
	});

	it("reads the preset's last round", () => {
		const check = checked({ gpuMs: 66.8 });
		check.rounds.push({ preset: 'low', presentedFps: 30, completedFps: 30, gpuMs: 25 });
		expect(firstScale(check, 'low', 30)).toBe(1);
	});
});

describe('the room for the next preset up', () => {
	const round = (given: Partial<PresetCheckRound>): PresetCheckRound => ({
		preset: 'low',
		presentedFps: 60,
		completedFps: 60,
		...given,
	});

	it('leaves no room where Low just holds the target, as on the Galaxy S24+ in Creek', () => {
		// Low held 30.1 fps against 30, and Medium then drew at 11.7 fps.
		const low = round({ presentedFps: 30.1, completedFps: 30.1, gpuDelayMs: 50.9, cpuMs: 7.5 });
		expect(frameCostMs(low)).toBe(50.9);
		expect(roomAbove(low, 30)).toBe(false);
	});

	it("leaves room where Low's GPU work is half the frame, as on the iPhone 17", () => {
		// Low's timer read 16.1 ms against 33.3 ms at 30 fps, and Medium then drew at 27 fps.
		const low = round({ completedFps: 51.9, gpuMs: 16.1, gpuDelayMs: 18.5, cpuMs: 0.8 });
		expect(frameCostMs(low)).toBe(16.1);
		expect(roomAbove(low, 30)).toBe(true);
	});

	it("draws Low's line at the step's measured ratio: just over it stops, just under it climbs", () => {
		// At 30 fps a round holds at 27 fps, so Medium holds up to 37.0 ms a frame, and Low has room
		// up to 37.0 ms divided by the least ratio of Medium's cost to Low's.
		// The least ratio that phones measured was 1.36, and the rule keeps a margin under it.
		expect(CLIMB_COST_RATIO.low).toBe(1.25);
		expect(roomAbove(round({ gpuMs: 29.4 }), 30)).toBe(true);
		expect(roomAbove(round({ gpuMs: 29.8 }), 30)).toBe(false);
		// The S24+'s Low cost, by its GPU delay, sits far past the line.
		expect(roomAbove(round({ presentedFps: 30, completedFps: 30, gpuDelayMs: 47.5 }), 30)).toBe(
			false,
		);
	});

	it('takes the larger of the GPU and the CPU work, and the frame time without a GPU figure', () => {
		expect(frameCostMs(round({ gpuDelayMs: 5, cpuMs: 12 }))).toBe(12);
		expect(frameCostMs(round({ presentedFps: 40, completedFps: 50 }))).toBe(25);
		// A Medium round, whose step up has no measured ratio, needs only to hold.
		expect(roomAbove(round({ preset: 'medium', gpuMs: 30 }), 30)).toBe(true);
		expect(roomAbove(round({ preset: 'medium', gpuMs: 40 }), 30)).toBe(false);
	});
});
