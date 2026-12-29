import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { SHADOW_CASTERS_TILES } from '../generated/core';
import { FramePacer } from '../render/pacer';
import { createMetricsBuffer, FrameRecorder, Role } from '../shared/metrics';

import { HELD_PERCENT, TARGET_CAP_HZ } from '../shared/stats';
import {
	BUDGET_STEP,
	BUDGET_STEPS,
	budgetScale,
	budgetSteps,
	FULL_SCALE,
	SCALE_STEP,
	thousandths,
} from './budget';
import type { PresetCheck } from './check';
import {
	BUDGET_US,
	BUILD_PAUSE_MS,
	BUILD_QUIET_MS,
	CLOCK_LIMIT_MS,
	DROP_AFTER_MS,
	FAILED_RAISE_MS,
	FEWEST_CONTACT_STEPS,
	FLOOR_AFTER_MS,
	FRAME_US,
	farIntervalSteps,
	GAP_MS,
	Governor,
	GovernorLoop,
	type GovernorScene,
	GPU_DELAY_US,
	GRACE_MS,
	LONGEST_RAISE_AFTER_MS,
	LOWER_LOSS_PERCENT,
	LOWER_TRIAL_MS,
	LOWEST_AO_SCALE,
	LOWEST_SSR_SCALE,
	RAISE_AFTER_MS,
	SCALE_LOSS_PERCENT,
	SETTLE_MS,
	SMALLEST_BLOOM_SIZE,
	WINDOW_END,
} from './governor';
import { HEADROOM_RECENT_WINDOWS, HeadroomWatch } from './headroom';
import { LOWEST_TIER_SCALE } from './presets';
import { WINDOW_MS } from './target';

const BUDGET = 1000 / 60;
/** Frames at the target rate whose GPU finished each well within one frame. */
const EASY = { frame: BUDGET, delay: BUDGET / 2 };
/** Frames at half the target rate. */
const SLOW = { frame: 2 * BUDGET, delay: 1.5 * BUDGET };
/** Frames at the target rate that queue on the GPU. */
const QUEUED = { frame: BUDGET, delay: 2.5 * BUDGET };
/** Frames at a third of the target rate. */
const OVER_BUDGET = { frame: 3 * BUDGET, delay: 2 * BUDGET };
/** The tier's render scale floor, in thousandths. */
const LOWEST_FLOOR = thousandths(LOWEST_TIER_SCALE);
/** Frames at the target rate whose GPU took more than about one frame for each. */
const BUSY = { frame: BUDGET, delay: 1.5 * BUDGET };
/** Frames at `fps` frames per second whose GPU finished each within one frame. */
const atRate = (fps: number) => ({ frame: 1000 / fps, delay: BUDGET });
/** True when a second at `fps` holds the target, as the benchmark reports count it. */
const holds = (fps: number) => fps * 100 >= HELD_PERCENT * TARGET_CAP_HZ;

type Frames = { frame: number; delay: number };

/** A governor over synthetic windows of frames, and its clock. */
function controlled(low = 500, high = FULL_SCALE, scale = high) {
	const controller = new Governor();
	controller.setRange(low, high);
	controller.scale = scale;
	let now = 0;
	/** Judges one window of `frames`, and returns true when the governor took a step. */
	const judge = (frames: Frames): boolean => {
		const before = controller.scale;
		const steps = controller.steps;
		const budgetLevel = controller.budgetLevel;
		now += WINDOW_MS;
		const { window } = controller;
		window[WINDOW_END] = now;
		window[FRAME_US] = Math.round(frames.frame * 1000);
		window[GPU_DELAY_US] = Math.round(frames.delay * 1000);
		window[BUDGET_US] = Math.round(BUDGET * 1000);
		controller.judge();
		return (
			controller.scale !== before ||
			controller.steps !== steps ||
			controller.budgetLevel !== budgetLevel
		);
	};
	/** Judges windows of `frames` for `ms`, and returns the scale after each. */
	const run = (frames: Frames, ms: number): number[] => {
		const scales: number[] = [];
		for (let k = 0; k < ms / WINDOW_MS; k++) {
			judge(frames);
			scales.push(controller.scale);
		}
		return scales;
	};
	/** Judges windows of `frames` until the scale moves, and returns the time it moved at. */
	const untilStep = (frames: Frames): number => {
		for (let k = 0; k < 10_000; k++) if (judge(frames)) return now;
		throw new Error('the governor took no step');
	};
	/** The scale, the far cascades' interval and the filter after each step until the steps stop. */
	const ladder = (frames: Frames): string[] => {
		const seen: string[] = [];
		for (let k = 0; k < 400; k++)
			if (judge(frames))
				seen.push(`${controller.scale} ${controller.farInterval} ${controller.filter}`);
		return seen;
	};
	return { controller, judge, run, untilStep, ladder };
}

/** The times, as window ends from the run's start, at which the scale changed. */
function steps(scales: number[], before: number): number[] {
	const at: number[] = [];
	let last = before;
	scales.forEach((scale, k) => {
		if (scale !== last) at.push((k + 1) * WINDOW_MS);
		last = scale;
	});
	return at;
}

/**
 * The time from a step to the next step up, when the frames have room from the step on: the settle
 * time, less the window that ends as it ends, then the wait before a step up.
 */
const raiseGap = (wait: number) => SETTLE_MS - WINDOW_MS + wait;

describe('the render scale steps', () => {
	it('drops one step after about a second over the budget, then judges the new scale', () => {
		const { run } = controlled();
		const scales = run(SLOW, 6000);
		const first = steps(scales, FULL_SCALE);
		expect(first[0]).toBe(DROP_AFTER_MS);
		// After each step it waits out the settle time, then another second over the budget.
		expect(first[1]).toBe(DROP_AFTER_MS + SETTLE_MS + DROP_AFTER_MS - WINDOW_MS);
		expect(scales.at(-1)).toBe(FULL_SCALE - first.length * SCALE_STEP);
	});

	it('drops a step when the frames run under the rate at which a second holds the target', () => {
		// On the warm iPad, S4 ran at 54 to 57 frames per second for minutes at one render scale.
		// The frames came 8% slower than the target: a missed second for the benchmark report.
		expect(holds(55)).toBe(false);
		const { run, controller } = controlled(500, FULL_SCALE, 850);
		run(atRate(55), DROP_AFTER_MS);
		expect(controller.scale).toBe(800);
	});

	it('rests where the frames hold the target without room to spare', () => {
		// Between the line at which a second holds the target and the line of room, the governor
		// takes no step either way.
		expect(holds(57)).toBe(true);
		const { run, controller } = controlled(500, FULL_SCALE, 800);
		run(atRate(57), 60_000);
		run(atRate(58), 60_000);
		expect(controller.scale).toBe(800);
	});

	it('takes no step for a short stall amid frames at the target rate', () => {
		// A quarter second of frames at a third of the rate takes the second's mean past the line,
		// but a lower setting would not help a stall.
		const { run, controller } = controlled();
		run(EASY, 2000);
		run({ frame: 3 * BUDGET, delay: BUDGET }, WINDOW_MS);
		run(EASY, 2000);
		expect(controller.scale).toBe(FULL_SCALE);
	});

	it('keeps the scale while the frames hold the budget', () => {
		const { run, controller } = controlled(500, FULL_SCALE, 800);
		run(EASY, 4000);
		run(BUSY, 20_000);
		expect(controller.scale).toBe(800);
	});

	it('never leaves its range', () => {
		const { run, controller } = controlled(600, 900, 700);
		run(SLOW, 60_000);
		expect(controller.scale).toBe(600);
		run(EASY, 200_000);
		expect(controller.scale).toBe(900);
	});

	it('counts a GPU delay of two frames or more as over the budget at the full frame rate', () => {
		const { run } = controlled();
		expect(run(QUEUED, DROP_AFTER_MS).at(-1)).toBe(FULL_SCALE - SCALE_STEP);
	});

	it('raises one step only after several seconds with room to spare', () => {
		const { run } = controlled(500, FULL_SCALE, 700);
		const scales = run(EASY, RAISE_AFTER_MS + 2000);
		expect(steps(scales, 700)).toEqual([RAISE_AFTER_MS]);
		expect(scales.at(-1)).toBe(750);
	});

	it('waits twice as long after a step up that took the frames over the budget', () => {
		const { controller, untilStep } = controlled(500, FULL_SCALE, 700);
		const raised = untilStep(EASY);
		// The new scale is too heavy: the frames fall behind, and it drops back.
		const dropped = untilStep(SLOW);
		expect(controller.scale).toBe(700);
		expect(dropped - raised).toBeLessThanOrEqual(FAILED_RAISE_MS);
		expect(untilStep(EASY) - dropped).toBe(raiseGap(2 * RAISE_AFTER_MS));
		expect(controller.scale).toBe(750);
	});

	it('counts a step down late in the trial of a step up as its failure', () => {
		// On the warm iPad, a step up holds the target at first and falls behind 9 to 15 s later.
		const { run, controller, untilStep } = controlled(500, 650, 600);
		const raised = untilStep(EASY);
		expect(controller.scale).toBe(650);
		run(EASY, 12_000);
		const dropped = untilStep(atRate(55));
		expect(controller.scale).toBe(600);
		expect(dropped - raised).toBeLessThanOrEqual(FAILED_RAISE_MS);
		expect(untilStep(EASY) - dropped).toBe(raiseGap(2 * RAISE_AFTER_MS));
	});

	it('waits no longer than the longest wait before a step up', () => {
		const { controller, untilStep } = controlled(500, FULL_SCALE, 700);
		const gaps: number[] = [];
		let dropped = 0;
		for (let k = 0; k < 8; k++) {
			gaps.push(untilStep(EASY) - dropped);
			expect(controller.scale).toBe(750);
			dropped = untilStep(SLOW);
			expect(controller.scale).toBe(700);
		}
		expect(gaps.slice(1)).toEqual([
			raiseGap(2 * RAISE_AFTER_MS),
			raiseGap(4 * RAISE_AFTER_MS),
			raiseGap(8 * RAISE_AFTER_MS),
			raiseGap(LONGEST_RAISE_AFTER_MS),
			raiseGap(LONGEST_RAISE_AFTER_MS),
			raiseGap(LONGEST_RAISE_AFTER_MS),
			raiseGap(LONGEST_RAISE_AFTER_MS),
		]);
	});

	it('waits the shortest time again after a drop that no step up caused', () => {
		const { run, untilStep } = controlled(500, 750, 700);
		untilStep(EASY);
		untilStep(SLOW);
		// The next step up reaches the highest scale and holds through its trial, and some seconds
		// later the scene gets heavier.
		untilStep(EASY);
		run(EASY, FAILED_RAISE_MS);
		const dropped = untilStep(SLOW);
		expect(untilStep(EASY) - dropped).toBe(raiseGap(RAISE_AFTER_MS));
	});

	it('judges room on the mean frame time since the room started', () => {
		// Windows a little over and under the budget, which average within it, have room.
		const uneven = controlled(500, FULL_SCALE, 700);
		const scales: number[] = [];
		for (let k = 0; k < (RAISE_AFTER_MS + 2000) / WINDOW_MS; k++)
			scales.push(
				...uneven.run({ frame: (k % 2 ? 1.05 : 0.97) * BUDGET, delay: BUDGET / 2 }, WINDOW_MS),
			);
		expect(steps(scales, 700)).toEqual([RAISE_AFTER_MS]);
		// Frames that run a little long all the time have none.
		const long = controlled(500, FULL_SCALE, 700);
		long.run({ frame: 1.04 * BUDGET, delay: BUDGET / 2 }, 4 * RAISE_AFTER_MS);
		expect(long.controller.scale).toBe(700);
		// Once the frames speed up, the long frames of at most one wait before count against them.
		expect(long.untilStep(EASY) - 4 * RAISE_AFTER_MS).toBeLessThanOrEqual(2 * RAISE_AFTER_MS);
	});

	it('brings the scale into a new range and holds a range of one scale', () => {
		const controller = new Governor();
		expect(controller.scale).toBe(FULL_SCALE);
		controller.setRange(500, 750);
		expect(controller.scale).toBe(750);
		controller.setRange(500, FULL_SCALE);
		expect(controller.scale).toBe(750);
		controller.setRange(800, FULL_SCALE);
		expect(controller.scale).toBe(800);
		controller.setRange(500, 500);
		expect(controller.scale).toBe(500);
	});

	it('turns scales from 0 to 1 into whole thousandths', () => {
		expect(thousandths(0.75)).toBe(750);
		expect(thousandths(0.6)).toBe(600);
		expect(thousandths(1)).toBe(FULL_SCALE);
		expect(thousandths(2)).toBe(FULL_SCALE);
		expect(thousandths(0)).toBe(1);
	});
});

describe('the trial of a step down', () => {
	/**
	 * Frames several times slower than `SLOW`, as on CI's software GPU after the step below the
	 * whole scale turns on the two-step upscale (D-237).
	 */
	const SLOWER = { frame: 7 * SLOW.frame, delay: 7 * SLOW.delay };
	/** The time at which a step down at `stepped` is taken back, when the frames after it are slower. */
	const undoneAt = (stepped: number) => stepped + SETTLE_MS + DROP_AFTER_MS - WINDOW_MS;
	/** A governor whose first step down is the far cascades', since its render scale stays whole. */
	const shadowStep = () => {
		const governed = controlled(FULL_SCALE);
		governed.controller.setShadows(5, 2, true);
		governed.controller.setCasters(3, false);
		return governed;
	};

	it('takes back a step down after which the frames came slower, and keeps its level closed', () => {
		const { controller, run, untilStep } = controlled();
		const stepped = untilStep(SLOW);
		expect(controller.scale).toBe(FULL_SCALE - SCALE_STEP);
		run(SLOWER, SETTLE_MS + DROP_AFTER_MS);
		expect(controller.scale).toBe(FULL_SCALE);
		// The frames at the whole scale still miss, but the level below stays closed for its wait.
		const again = untilStep(SLOW);
		expect(controller.scale).toBe(FULL_SCALE - SCALE_STEP);
		expect(again - undoneAt(stepped)).toBeGreaterThanOrEqual(FLOOR_AFTER_MS);
		expect(again - undoneAt(stepped)).toBeLessThan(FLOOR_AFTER_MS + DROP_AFTER_MS + WINDOW_MS);
	});

	it('takes a render scale step back on a GPU only when the frames came half as slow again', () => {
		const slower = (percent: number) => ({
			frame: (SLOW.frame * percent) / 100,
			delay: (SLOW.delay * percent) / 100,
		});
		const after = (governed: ReturnType<typeof controlled>, percent: number) => {
			governed.untilStep(SLOW);
			governed.run(slower(percent), SETTLE_MS + DROP_AFTER_MS);
			return governed.controller;
		};
		expect(after(controlled(), SCALE_LOSS_PERCENT - 1).scale).toBe(FULL_SCALE - 2 * SCALE_STEP);
		expect(after(controlled(), SCALE_LOSS_PERCENT + 1).scale).toBe(FULL_SCALE);
		// Any other step, and any step of a device that draws on the CPU, keeps the narrow limit.
		expect(after(shadowStep(), LOWER_LOSS_PERCENT + 1).steps).toBe(0);
		const software = controlled();
		software.controller.setSoftware(true);
		expect(after(software, LOWER_LOSS_PERCENT + 1).scale).toBe(FULL_SCALE);
	});

	it('closes the level twice as long after a second failed step down into it', () => {
		const { run, untilStep } = controlled();
		untilStep(SLOW);
		run(SLOWER, SETTLE_MS + DROP_AFTER_MS);
		const stepped = untilStep(SLOW);
		run(SLOWER, SETTLE_MS + DROP_AFTER_MS);
		const again = untilStep(SLOW);
		expect(again - undoneAt(stepped)).toBeGreaterThanOrEqual(2 * FLOOR_AFTER_MS);
		expect(again - undoneAt(stepped)).toBeLessThan(2 * FLOOR_AFTER_MS + DROP_AFTER_MS + WINDOW_MS);
	});

	it('keeps a step down after which the frames came no slower', () => {
		const { controller, run, untilStep } = controlled();
		untilStep(SLOW);
		run(SLOW, SETTLE_MS + DROP_AFTER_MS);
		// The step held, and the second over the budget took the next one.
		expect(controller.scale).toBe(FULL_SCALE - 2 * SCALE_STEP);
	});

	it('closes a level for the shortest wait again once a step into it held', () => {
		const { controller, run, untilStep } = controlled();
		untilStep(SLOW);
		run(SLOWER, SETTLE_MS + DROP_AFTER_MS);
		// The second try holds, since its frames came faster, and the frames then rise again.
		untilStep(SLOW);
		run(EASY, SETTLE_MS + DROP_AFTER_MS);
		expect(controller.scale).toBe(FULL_SCALE - SCALE_STEP);
		untilStep(EASY);
		expect(controller.scale).toBe(FULL_SCALE);
		// A third step into the level fails: it closes for the shortest wait, not twice it.
		const stepped = untilStep(SLOW);
		run(SLOWER, SETTLE_MS + DROP_AFTER_MS);
		expect(controller.scale).toBe(FULL_SCALE);
		const again = untilStep(SLOW);
		expect(again - undoneAt(stepped)).toBeGreaterThanOrEqual(FLOOR_AFTER_MS);
		expect(again - undoneAt(stepped)).toBeLessThan(FLOOR_AFTER_MS + DROP_AFTER_MS + WINDOW_MS);
	});

	it('takes back a step that doubles the frames on a software device, after a hitch', () => {
		// One slow window at the end of the second that gives the step, as a hitch makes, must not
		// raise the trial's reference to the step's cost: it counts for little more than the window
		// before it.
		const { controller, judge, run } = controlled();
		controller.setSoftware(true);
		for (let k = 0; k < 3; k++) judge(SLOW);
		expect(judge({ frame: 6 * BUDGET, delay: 6 * BUDGET })).toBe(true);
		expect(controller.scale).toBe(FULL_SCALE - SCALE_STEP);
		run({ frame: 2 * SLOW.frame, delay: 2 * SLOW.delay }, SETTLE_MS + DROP_AFTER_MS);
		expect(controller.scale).toBe(FULL_SCALE);
	});

	it("keeps a step taken as a load starts, though the load's windows vary", () => {
		// A second of the stress test's walk on a Mac: the window in which the load began, then
		// three of the load, a fifth apart. Against the load's faster windows alone, as the median of
		// the four windows or the faster of the last two, the second after the step, no heavier,
		// read over a tenth slower.
		const { controller, judge, run } = shadowStep();
		for (let k = 0; k < 4; k++) judge({ frame: BUDGET, delay: BUDGET / 2 });
		for (const frame of [21.8, 41.7, 47.2]) expect(judge({ frame, delay: frame / 2 })).toBe(false);
		expect(judge({ frame: 38.4, delay: 19.2 })).toBe(true);
		expect(controller.steps).toBe(1);
		run({ frame: 44.3, delay: 22.2 }, SETTLE_MS + DROP_AFTER_MS);
		expect(controller.steps).toBeGreaterThan(0);
	});

	it('keeps a step taken as a load starts half-way through the second', () => {
		// A second of the stress test's walk on a Mac whose first two windows came before the
		// load, both just over the budget. Against a reference that took in either, the second after
		// the step, no heavier, read over a fifth slower.
		const { controller, judge, run } = shadowStep();
		for (let k = 0; k < 4; k++) judge({ frame: BUDGET, delay: BUDGET / 2 });
		for (const frame of [17.8, 19.0, 42.9]) expect(judge({ frame, delay: frame / 2 })).toBe(false);
		expect(judge({ frame: 40.6, delay: 20.3 })).toBe(true);
		expect(controller.steps).toBe(1);
		run({ frame: 42.8, delay: 21.4 }, SETTLE_MS + DROP_AFTER_MS);
		expect(controller.steps).toBeGreaterThan(0);
	});

	it('takes back a step that doubles the frames on a software device, after two slow windows', () => {
		// Half a second of slow frames at the end of the second that gives the step reads as a load
		// on a real GPU. On a software device the scale's step is kept for the page's life if it
		// passes, so its trial takes the faster of the second's mean and its last half.
		const { controller, judge, run } = controlled();
		controller.setSoftware(true);
		for (const frame of [20, 20, 40]) expect(judge({ frame, delay: frame / 2 })).toBe(false);
		expect(judge({ frame: 40, delay: 20 })).toBe(true);
		expect(controller.scale).toBe(FULL_SCALE - SCALE_STEP);
		run({ frame: 40, delay: 20 }, SETTLE_MS + DROP_AFTER_MS);
		expect(controller.scale).toBe(FULL_SCALE);
	});

	it('takes back a step that doubles the frames on a software device, after a load', () => {
		// A second of CI's memory test on its software GPU: the oldest window carried the frame that
		// waited through a load, so the second's mean was seven times the frames of play.
		const { controller, judge, run } = controlled();
		controller.setSoftware(true);
		for (const frame of [908, 49, 360]) expect(judge({ frame, delay: frame / 2 })).toBe(false);
		expect(judge({ frame: 47, delay: 23.5 })).toBe(true);
		expect(controller.scale).toBe(FULL_SCALE - SCALE_STEP);
		run({ frame: 96, delay: 48 }, SETTLE_MS + DROP_AFTER_MS);
		expect(controller.scale).toBe(FULL_SCALE);
	});

	it('takes back a step down after which no second could be judged in the trial', () => {
		const { controller, untilStep } = controlled();
		const stepped = untilStep(SLOW);
		// Frames half a second apart or more start the windows again, so none is judged.
		controller.gap(stepped + LOWER_TRIAL_MS);
		expect(controller.scale).toBe(FULL_SCALE - SCALE_STEP);
		controller.gap(stepped + LOWER_TRIAL_MS + 1);
		expect(controller.scale).toBe(FULL_SCALE);
	});
});

describe('the shadow steps', () => {
	/** A governor whose scene's sun casts shadows in `cascades`, with these shadow settings. */
	function shadowed(
		cascades: number,
		filter: number,
		interval: number,
		low = 900,
		tiles = false,
		followMovers = true,
	) {
		const governed = controlled(low);
		governed.controller.setShadows(filter, interval, followMovers);
		governed.controller.setCasters(cascades, tiles);
		return governed;
	}

	it('lowers the render scale first, then the far cascades, then the filter', () => {
		const { ladder } = shadowed(3, 5, 2);
		expect(ladder(SLOW)).toEqual(['950 2 5', '900 2 5', '900 4 5', '900 8 5', '900 8 3']);
	});

	it('raises them again in the reverse order', () => {
		const { ladder, controller } = shadowed(3, 5, 2);
		ladder(SLOW);
		expect(controller.steps).toBe(3);
		expect(ladder(EASY)).toEqual(['900 8 5', '900 4 5', '900 2 5', '950 2 5', '1000 2 5']);
		expect(controller.steps).toBe(0);
	});

	it('takes a shadow step after a second over the budget, and judges it after the settle time', () => {
		const { controller, untilStep } = shadowed(3, 5, 2, FULL_SCALE);
		const first = untilStep(SLOW);
		expect(first).toBe(DROP_AFTER_MS);
		expect(controller.farInterval).toBe(4);
		expect(untilStep(SLOW) - first).toBe(SETTLE_MS + DROP_AFTER_MS - WINDOW_MS);
		expect(controller.farInterval).toBe(8);
	});

	it('takes no shadow step without shadows, nor a far cascade step with one cascade', () => {
		expect(shadowed(0, 5, 2).ladder(SLOW)).toEqual(['950 2 5', '900 2 5']);
		expect(shadowed(1, 5, 2).ladder(SLOW)).toEqual(['950 2 5', '900 2 5', '900 2 3']);
		expect(shadowed(2, 3, 4).ladder(SLOW)).toEqual(['950 4 3', '900 4 3', '900 8 3']);
		expect(shadowed(4, 3, 8).ladder(SLOW)).toEqual(['950 8 3', '900 8 3']);
	});

	it("lightens the filter of point and spot lights' shadows without a shadowed sun", () => {
		expect(shadowed(0, 5, 2, 900, true).ladder(SLOW)).toEqual(['950 2 5', '900 2 5', '900 2 3']);
	});

	it('doubles the far cascade interval up to the longest', () => {
		expect([1, 2, 3, 4, 5, 8].map(farIntervalSteps)).toEqual([3, 2, 2, 1, 1, 0]);
		expect(shadowed(2, 3, 3).ladder(SLOW).slice(2)).toEqual(['900 6 3', '900 8 3']);
	});

	it('leaves the far cascades to their interval while they keep their turns around moving casters', () => {
		const { ladder, controller } = shadowed(3, 5, 4, 900, false, false);
		expect(ladder(SLOW)).toEqual(['950 4 5', '900 4 5', '900 4 3']);
		// Far cascades that follow moving casters again take the interval's step back.
		controller.setShadows(5, 4, true);
		expect([controller.steps, controller.farInterval, controller.filter]).toEqual([1, 8, 5]);
	});

	it('keeps its steps within new settings and shadows, and counts each change of what draws', () => {
		const { controller, ladder } = shadowed(3, 5, 2);
		const before = controller.stepChanges;
		ladder(SLOW);
		expect(controller.stepChanges - before).toBe(3);
		// A longer interval leaves one far cascade step and the filter's.
		controller.setShadows(5, 4, true);
		expect([controller.steps, controller.farInterval, controller.filter]).toEqual([2, 8, 3]);
		// The sun stops casting shadows: the steps go.
		controller.setCasters(0, false);
		expect([controller.steps, controller.farInterval, controller.filter]).toEqual([0, 4, 5]);
		expect(controller.stepChanges - before).toBe(4);
	});

	it("keeps the lowest tier's lookup through the steps after the shadows'", () => {
		const { controller, untilStep } = shadowed(3, 5, 2);
		controller.setBloom(true, 512);
		for (let k = 0; k < 8 && controller.bloomHalvings === 0; k++) untilStep(SLOW);
		expect([controller.filter, controller.bloomHalvings]).toEqual([3, 1]);
		// The tier's values leave no shadow step, and the bloom step stays.
		controller.setShadows(1, 8, false);
		expect([controller.filter, controller.bloomHalvings]).toEqual([1, 1]);
	});

	it('takes no step while off, and draws the highest scale with the settings as set', () => {
		const { controller, ladder } = shadowed(3, 5, 2);
		ladder(SLOW);
		controller.setOn(false);
		const state = () => [
			controller.scale,
			controller.steps,
			controller.farInterval,
			controller.filter,
		];
		expect(state()).toEqual([FULL_SCALE, 0, 2, 5]);
		expect(ladder(SLOW)).toEqual([]);
		controller.setRange(500, 800);
		expect(controller.scale).toBe(800);
		controller.setOn(true);
		expect(ladder(SLOW)[0]).toBe('750 2 5');
	});
});

describe('the bloom steps', () => {
	it('doubles the threshold of the levels of detail twice after the scale, only while a mesh has levels', () => {
		const { controller, untilStep } = controlled(950);
		controller.setShadows(5, 1, true);
		controller.setCasters(1, false);
		controller.setLevels(true);
		const seen: string[] = [];
		for (let k = 0; k < 4; k++) {
			untilStep(SLOW);
			seen.push(`${controller.scale} ${controller.detailFactor} ${controller.filter}`);
		}
		// The scale drops once, then the threshold doubles twice, then the filter lightens.
		expect(seen).toEqual(['950 1 5', '950 2 5', '950 4 5', '950 4 3']);
		expect([controller.steps, controller.maxSteps]).toEqual([3, 3]);
		// A scene without levels takes the detail steps back at once, and changes what draws.
		const before = controller.stepChanges;
		controller.setLevels(false);
		expect([controller.steps, controller.detailFactor, controller.filter]).toEqual([1, 1, 3]);
		expect(controller.stepChanges).toBe(before + 1);
	});

	it('holds the level threshold when the scene keeps its models whole', () => {
		const { controller } = controlled(950);
		controller.setShadows(5, 1, true);
		controller.setCasters(1, false);
		controller.setLevels(true);
		controller.setLevelSteps(false);
		// The steps that remain are the ones that do not reach the level threshold.
		expect(controller.detailFactor).toBe(1);
		const steps = controller.steps;
		controller.setLevelSteps(true);
		expect(controller.steps).toBeGreaterThanOrEqual(steps);
	});

	it("halves bloom's base after the shadow steps, only while bloom is on", () => {
		const { controller, untilStep } = controlled(900);
		controller.setShadows(5, 2, true);
		controller.setCasters(1, false);
		controller.setBloom(true, 512);
		const seen: string[] = [];
		for (let k = 0; k < 4; k++) {
			untilStep(SLOW);
			seen.push(`${controller.scale} ${controller.filter} ${controller.bloomHalvings}`);
		}
		// The scale drops twice, then the filter lightens, then bloom's base halves once.
		expect(seen).toEqual(['950 5 0', '900 5 0', '900 3 0', '900 3 1']);
		expect(controller.steps).toBe(2);
		expect(controller.maxSteps).toBe(2);
		// Bloom turned off takes its step back at once, and changes what draws.
		const before = controller.stepChanges;
		controller.setBloom(false, 512);
		expect([controller.steps, controller.bloomHalvings]).toEqual([1, 0]);
		expect(controller.stepChanges).toBe(before + 1);
	});

	it("halve ambient occlusion's scale after bloom's base, then draw none", () => {
		const { controller, untilStep } = controlled(950);
		controller.setBloom(true, 128);
		controller.setAo(true, 500);
		expect(controller.aoScale).toBe(500);
		const seen: string[] = [];
		for (let k = 0; k < 4; k++) {
			untilStep(SLOW);
			seen.push(`${controller.scale} ${controller.bloomHalvings} ${controller.aoScale}`);
		}
		// The scale drops to its lowest, then bloom's base halves, then ambient occlusion draws at
		// a quarter, then draws none.
		expect(seen).toEqual(['950 0 500', '950 1 500', '950 1 250', '950 1 0']);
		expect(controller.maxSteps).toBe(3);
		// Turned off, its steps go at once.
		controller.setAo(false, 500);
		expect([controller.steps, controller.aoScale]).toEqual([1, 500]);
		// The lowest drawing scale leaves the step to none, and a scale of 0 draws nothing to step.
		controller.setAo(true, 250);
		expect(controller.maxSteps).toBe(2);
		controller.setAo(true, 0);
		expect(controller.maxSteps).toBe(1);
		expect(LOWEST_AO_SCALE).toBe(250);
	});

	it("halve screen-space reflections' scale after ambient occlusion's removal", () => {
		const { controller, untilStep } = controlled(950);
		controller.setAo(true, 500);
		controller.setSsr(true, 500);
		const seen: string[] = [];
		for (let k = 0; k < 4; k++) {
			untilStep(SLOW);
			seen.push(`${controller.scale} ${controller.aoScale} ${controller.ssrScale}`);
		}
		// The scale drops to its lowest, then ambient occlusion draws at a quarter and then draws
		// none, then the reflections trace at a quarter.
		expect(seen).toEqual(['950 500 500', '950 250 500', '950 0 500', '950 0 250']);
		expect(controller.maxSteps).toBe(3);
		// Turned off, they take their step back at once.
		controller.setSsr(false, 500);
		expect([controller.steps, controller.ssrScale]).toEqual([2, 500]);
		controller.setSsr(true, 250);
		expect(controller.maxSteps).toBe(2);
		expect(LOWEST_SSR_SCALE).toBe(250);
	});

	it("halve the volumetric fog's slices after ambient occlusion's steps, while it draws", () => {
		const { controller, untilStep } = controlled(950);
		controller.setAo(true, 500);
		controller.setFog(true, 64);
		expect(controller.fogHalvings).toBe(0);
		const seen: string[] = [];
		for (let k = 0; k < 4; k++) {
			untilStep(SLOW);
			seen.push(`${controller.scale} ${controller.aoScale} ${controller.fogHalvings}`);
		}
		// The scale drops to its lowest, then ambient occlusion draws at a quarter and then draws
		// none, then the fog draws half its slices.
		expect(seen).toEqual(['950 500 0', '950 250 0', '950 0 0', '950 0 1']);
		expect(controller.maxSteps).toBe(3);
		// Turned off, it takes its step back at once, and changes what draws.
		const before = controller.stepChanges;
		controller.setFog(false, 64);
		expect([controller.steps, controller.fogHalvings]).toEqual([2, 0]);
		expect(controller.stepChanges).toBe(before + 1);
		// With no slices it draws nothing to step.
		controller.setFog(true, 0);
		expect(controller.maxSteps).toBe(2);
	});

	it('give contact shadows their fewest steps last, while the sun casts shadows', () => {
		const { controller, untilStep } = controlled(950);
		controller.setAo(true, 500);
		controller.setContact(16);
		// Without a light that casts shadows, contact shadows have no step.
		expect(controller.maxSteps).toBe(2);
		controller.setCasters(1, false);
		expect(controller.contactSteps).toBe(16);
		const seen: string[] = [];
		for (let k = 0; k < 4; k++) {
			untilStep(SLOW);
			seen.push(`${controller.scale} ${controller.aoScale} ${controller.contactSteps}`);
		}
		// The scale drops to its lowest, then ambient occlusion draws at a quarter and then draws
		// none, then contact shadows take their fewest steps.
		expect(seen).toEqual(['950 500 16', '950 250 16', '950 0 16', '950 0 4']);
		expect(controller.maxSteps).toBe(3);
		// Ambient occlusion turned off takes its place, and contact shadows keep their step.
		controller.setAo(false, 500);
		expect([controller.steps, controller.aoScale, controller.contactSteps]).toEqual([1, 500, 4]);
		// The fewest steps have no step, and none draw nothing to step.
		controller.setContact(4);
		controller.setContact(0);
		expect(controller.maxSteps).toBe(0);
		expect(FEWEST_CONTACT_STEPS).toBe(4);
	});

	it("doubles the far characters' update interval last, after every other step", () => {
		const { controller, untilStep } = controlled(950);
		controller.setAnimation(1);
		expect(controller.maxSteps).toBe(2);
		const seen: string[] = [];
		for (let k = 0; k < 3; k++) {
			untilStep(SLOW);
			seen.push(`${controller.scale} ${controller.animationInterval}`);
		}
		// The scale drops to its lowest, then the far characters' interval doubles twice.
		expect(seen).toEqual(['950 1', '950 2', '950 4']);
		expect(controller.animationInterval).toBe(4);
		// At the longest interval the setting has no step, and a shorter setting takes its steps back.
		controller.setAnimation(4);
		expect([controller.maxSteps, controller.animationInterval]).toEqual([0, 4]);
		controller.setAnimation(2);
		expect(controller.maxSteps).toBe(1);
		// A setting of 1 gives the two steps, and the reverse order comes back to it first.
		controller.setAnimation(1);
		expect(controller.animationInterval).toBe(1);
		untilStep(SLOW);
		untilStep(SLOW);
		expect(controller.animationInterval).toBe(4);
		untilStep(EASY);
		expect(controller.animationInterval).toBe(2);
		untilStep(EASY);
		expect(controller.animationInterval).toBe(1);
	});

	it('take no step from the smallest base', () => {
		const { controller, ladder } = controlled(950);
		controller.setBloom(true, SMALLEST_BLOOM_SIZE);
		expect(ladder(SLOW)).toEqual(['950 1 3']);
		expect(controller.maxSteps).toBe(0);
		expect(SMALLEST_BLOOM_SIZE).toBe(64);
	});
});

describe("ambient occlusion's removal", () => {
	it('draws none only after the render scale and bloom, and returns in the reverse order', () => {
		const { controller, untilStep } = controlled(950);
		controller.setBloom(true, 512);
		controller.setAo(true, 500);
		const down: string[] = [];
		for (let k = 0; k < 4; k++) {
			untilStep(SLOW);
			down.push(`${controller.scale} ${controller.bloomHalvings} ${controller.aoScale}`);
		}
		// The render scale reaches its floor, bloom's base halves, the effect's target takes the
		// lowest scale above none, and only then the effect draws none.
		expect(down).toEqual(['950 0 500', '950 1 500', '950 1 250', '950 1 0']);
		const up: string[] = [];
		for (let k = 0; k < 4; k++) {
			untilStep(EASY);
			up.push(`${controller.scale} ${controller.bloomHalvings} ${controller.aoScale}`);
		}
		// The effect returns before bloom's base and the render scale, and its removal comes back
		// last of its own steps.
		expect(up).toEqual(['950 1 250', '950 1 500', '950 0 500', '1000 0 500']);
	});

	it('draws none from the lowest drawing scale too', () => {
		const { controller, untilStep } = controlled(950);
		controller.setAo(true, LOWEST_AO_SCALE);
		expect(controller.maxSteps).toBe(1);
		// The render scale reaches its floor first.
		untilStep(SLOW);
		expect(controller.aoScale).toBe(LOWEST_AO_SCALE);
		untilStep(SLOW);
		expect(controller.aoScale).toBe(0);
	});

	it('reaches the step by measurement on a device nobody has named', () => {
		// The governor reads no device model, add-on or scene name: the frame budget alone decides.
		// The same settings lose the effect on an unnamed device whose frames run long, and keep it
		// on one that holds the budget.
		const over = controlled(950);
		over.controller.setBloom(true, 512);
		over.controller.setAo(true, 500);
		expect(over.controller.maxSteps).toBe(3);
		for (let k = 0; k < 4; k++) over.untilStep(SLOW);
		expect([over.controller.scale, over.controller.aoScale]).toEqual([950, 0]);

		const holding = controlled(950);
		holding.controller.setBloom(true, 512);
		holding.controller.setAo(true, 500);
		holding.run(EASY, 60_000);
		expect([
			holding.controller.scale,
			holding.controller.steps,
			holding.controller.aoScale,
		]).toEqual([FULL_SCALE, 0, 500]);
	});

	it('waits twice as long before its return when that took the frames over the budget', () => {
		const { controller, untilStep } = controlled(950);
		controller.setAo(true, 500);
		// The render scale reaches its floor, then the effect's target shrinks, then it draws none.
		for (let k = 0; k < 3; k++) untilStep(SLOW);
		expect(controller.aoScale).toBe(0);
		const raised = untilStep(EASY);
		expect(controller.aoScale).toBe(LOWEST_AO_SCALE);
		const dropped = untilStep(SLOW);
		expect(dropped - raised).toBeLessThanOrEqual(FAILED_RAISE_MS);
		expect(controller.aoScale).toBe(0);
		expect(untilStep(EASY) - dropped).toBe(raiseGap(2 * RAISE_AFTER_MS));
	});
});

describe("the steps of a sketch's budgets", () => {
	/**
	 * A governor whose sketch's budgets allow `budgets` steps, over a render scale from `low` to the
	 * highest, and whose sun casts shadows in three cascades with a 5 x 5 filter every 4th frame.
	 */
	function budgeted(budgets: number, low = 800) {
		const governed = controlled(low);
		const { controller } = governed;
		controller.setShadows(5, 4, true);
		controller.setCasters(3, false);
		controller.setBudgetSteps(budgets);
		/** The scale, the budgets' scale and the shadow settings after each step until they stop. */
		const ladder = (frames: Frames): string[] => {
			const seen: string[] = [];
			for (let k = 0; k < 400; k++)
				if (governed.judge(frames))
					seen.push(
						`${controller.scale} ${budgetScale(controller.budgetLevel, 0)} ${controller.farInterval} ${controller.filter}`,
					);
			return seen;
		};
		return { ...governed, ladder };
	}

	it('takes steps of a quarter from the full scale to each floor', () => {
		expect(BUDGET_STEP * BUDGET_STEPS).toBe(FULL_SCALE);
		expect([0, 0.1, 0.25, 0.3, 0.5, 0.75, 0.9, 1].map(budgetSteps)).toEqual([
			4, 4, 3, 3, 2, 1, 1, 0,
		]);
		expect([0, 1, 2, 3, 4].map((level) => budgetScale(level, 0))).toEqual([1, 0.75, 0.5, 0.25, 0]);
		expect([0, 1, 2, 3].map((level) => budgetScale(level, 0.3))).toEqual([1, 0.75, 0.5, 0.3]);
	});

	it('lowers the budgets before each step of the render scale, so they scale down before its floor', () => {
		const { ladder } = budgeted(4);
		expect(ladder(SLOW)).toEqual([
			'1000 0.75 4 5',
			'950 0.75 4 5',
			'950 0.5 4 5',
			'900 0.5 4 5',
			'900 0.25 4 5',
			'850 0.25 4 5',
			'850 0 4 5',
			'800 0 4 5',
			'800 0 8 5',
			'800 0 8 3',
		]);
	});

	it('raises them again in the reverse order, so the budgets come back to the full scale last', () => {
		const { ladder } = budgeted(4);
		const down = ladder(SLOW);
		const up = ladder(EASY);
		expect(up).toEqual([...down.slice(0, -1).reverse(), '1000 1 4 5']);
	});

	it('takes the steps that the budgets have left before the shadow steps, once the scale is at its floor', () => {
		// A range of one step: the budgets still take their first step before the scale's.
		expect(budgeted(3, 950).ladder(SLOW)).toEqual([
			'1000 0.75 4 5',
			'950 0.75 4 5',
			'950 0.5 4 5',
			'950 0.25 4 5',
			'950 0.25 8 5',
			'950 0.25 8 3',
		]);
		// A fixed scale, as at Ultra: the budgets take all their steps first.
		expect(budgeted(2, FULL_SCALE).ladder(SLOW)).toEqual([
			'1000 0.75 4 5',
			'1000 0.5 4 5',
			'1000 0.5 8 5',
			'1000 0.5 8 3',
		]);
		const { ladder } = budgeted(3, 950);
		const down = ladder(SLOW);
		expect(ladder(EASY)).toEqual([...down.slice(0, -1).reverse(), '1000 1 4 5']);
	});

	it('takes the same steps as before without budgets', () => {
		expect(budgeted(0).ladder(SLOW)).toEqual([
			'950 1 4 5',
			'900 1 4 5',
			'850 1 4 5',
			'800 1 4 5',
			'800 1 8 5',
			'800 1 8 3',
		]);
	});

	it('holds the frames at a step of the budgets that lightened them', () => {
		// A system of the sketch's own makes the frames slow at its full scale and at three
		// quarters of it. At half, the frames have room, and the render scale stays one step down.
		const { controller, judge } = budgeted(4);
		for (let k = 0; k < 400; k++) judge(controller.budgetLevel < 2 ? SLOW : BUSY);
		expect([controller.scale, controller.budgetLevel, controller.steps]).toEqual([950, 2, 0]);
	});

	it('waits twice as long before a step up of the budgets that took the frames over the budget', () => {
		const { controller, untilStep } = budgeted(4);
		untilStep(SLOW);
		expect(controller.budgetLevel).toBe(1);
		const raised = untilStep(EASY);
		expect(controller.budgetLevel).toBe(0);
		const dropped = untilStep(SLOW);
		expect(controller.budgetLevel).toBe(1);
		expect(dropped - raised).toBeLessThanOrEqual(FAILED_RAISE_MS);
		expect(untilStep(EASY) - dropped).toBe(raiseGap(2 * RAISE_AFTER_MS));
	});

	it('keeps its steps within the budgets, and gives them the full scale while off', () => {
		const { controller, ladder } = budgeted(4);
		ladder(SLOW);
		expect(controller.budgetLevel).toBe(4);
		controller.setBudgetSteps(2);
		expect(controller.budgetLevel).toBe(2);
		controller.setBudgetSteps(0);
		expect(controller.budgetLevel).toBe(0);
		controller.setBudgetSteps(4);
		ladder(SLOW);
		controller.setOn(false);
		expect([controller.scale, controller.budgetLevel, controller.steps]).toEqual([
			FULL_SCALE,
			0,
			0,
		]);
		expect(ladder(SLOW)).toEqual([]);
	});
});

describe('the first render scale of play', () => {
	/** The frame budget of a target of 30 frames per second, in ms. */
	const PLAY_BUDGET = 1000 / 30;

	/**
	 * Plays `ms` with the governor of a device whose GPU takes `gpu(scale, at)` ms and whose
	 * processor takes `cpu` ms for each frame. Returns the scale after each window.
	 */
	function play(
		controller: Governor,
		gpu: (scale: number, at: number) => number,
		cpu: number,
		ms: number,
	): number[] {
		const scales: number[] = [];
		const { window } = controller;
		for (let now = WINDOW_MS; now <= ms; now += WINDOW_MS) {
			const gpuMs = gpu(controller.scale / FULL_SCALE, now);
			window[WINDOW_END] = now;
			window[FRAME_US] = Math.round(Math.max(gpuMs, cpu, PLAY_BUDGET) * 1000);
			window[GPU_DELAY_US] = Math.round(gpuMs * 1000);
			window[BUDGET_US] = Math.round(PLAY_BUDGET * 1000);
			controller.judge();
			scales.push(controller.scale);
		}
		return scales;
	}

	/** A governor with Low's range, as a calibration's first scale of `share` starts it. */
	function started(share = 1, low = 500): Governor {
		const controller = new Governor();
		controller.setRange(low, FULL_SCALE);
		controller.startScale(share);
		controller.startGrace(GRACE_MS);
		return controller;
	}

	/** The GPU time of a Pixel 9 on a heavy scene, whose view changes by a quarter every 3 s. */
	const pixel = (scale: number, at: number) =>
		(26 + 41 * scale * scale) * (Math.floor(at / 3000) % 2 === 0 ? 1 : 1.25);

	it('lands on a whole step within the range', () => {
		expect(started(1).scale).toBe(FULL_SCALE);
		expect(started(0.92).scale).toBe(900);
		expect(started(0.9).scale).toBe(900);
		expect(started(0.4).scale).toBe(500);
		expect(started(0, 750).scale).toBe(750);
		// A range of one scale, as a fixed render scale sets, leaves nothing to choose.
		expect(started(0.4, FULL_SCALE).scale).toBe(FULL_SCALE);
	});

	it('stays when the governor turns on, and turning it off gives the whole scale', () => {
		const controller = started();
		controller.setOn(false);
		controller.startScale(0.6);
		controller.setOn(true);
		expect(controller.scale).toBe(600);
		controller.setOn(false);
		expect(controller.scale).toBe(FULL_SCALE);
	});

	it('starts from the stored round GPU time, and a higher settled scale wins', () => {
		const metrics = createMetricsBuffer(false, 0);
		const scene: GovernorScene = {
			shadowCasters: () => 0,
			hasLevels: () => false,
			loading: () => false,
			pipelinesStarted: () => 0,
			pipelinesBuilding: () => false,
		};
		const stored: PresetCheck = {
			from: 'low',
			targetFps: 2,
			rounds: [{ preset: 'low', presentedFps: 1, completedFps: 1, gpuMs: 900, cpuMs: 1 }],
			reused: false,
			endedAt: 'low',
		};
		const loop = new GovernorLoop(new Governor(), metrics, scene);
		loop.governor.setRange(500, FULL_SCALE);
		loop.startScale(stored, 'low');
		expect(loop.governor.scale).toBeGreaterThanOrEqual(500);
		expect(loop.governor.scale).toBeLessThan(800);
		// An earlier visit that settled higher than the stored round allows lifts the start.
		const settled = new GovernorLoop(new Governor(), metrics, scene);
		settled.governor.setRange(500, FULL_SCALE);
		settled.startScale(stored, 'low', 900);
		expect(settled.governor.scale).toBe(900);
	});

	it('keeps the whole scale on a device that draws on the CPU', () => {
		const controller = new Governor();
		controller.setRange(500, FULL_SCALE);
		controller.setSoftware(true);
		controller.startScale(0.5);
		expect(controller.scale).toBe(FULL_SCALE);
	});

	it("walks to the floor without a step back, while a phone's view changes", () => {
		const scales = play(started(), pixel, 37, 60_000);
		expect(scales.every((scale, k) => k === 0 || scale <= (scales[k - 1] as number))).toBe(true);
		const floorAt = (scales.indexOf(500) + 1) * WINDOW_MS;
		// Ten steps, each after the settle time and a second of frames.
		expect(floorAt).toBeLessThanOrEqual(GRACE_MS + 10 * (SETTLE_MS + DROP_AFTER_MS));
	});

	it('moves no scale in play when the first one is the one that the frames need', () => {
		expect(new Set(play(started(0.4), pixel, 37, 60_000))).toEqual(new Set([500]));
	});

	it('rises again step by step when the view grows light', () => {
		const light = (scale: number) => 8 + 12 * scale * scale;
		const scales = play(started(0.6), light, 10, 60_000);
		expect(scales.at(-1)).toBe(FULL_SCALE);
		scales.forEach((scale, k) => {
			expect(scale - (scales[k - 1] ?? 600)).toBeLessThanOrEqual(SCALE_STEP);
		});
	});

	it("walks down under a processor's load, which no step makes slower", () => {
		const scales = play(started(), (scale) => 6 + 9 * scale * scale, 45, 30_000);
		expect(scales.at(-1)).toBe(500);
	});

	it('settles at the first scale that play holds, which the next start begins at', () => {
		const first = started();
		const scales = play(first, pixel, 37, 60_000);
		expect(scales.at(-1)).toBe(500);
		expect(first.settledScale).toBe(500);
		const next = started();
		next.startAt(first.settledScale);
		expect(next.settledScale).toBe(0);
		expect(new Set(play(next, pixel, 37, 60_000))).toEqual(new Set([500]));
	});

	it('does not settle while it still climbs from a first scale that was too low', () => {
		const light = (scale: number) => 8 + 12 * scale * scale;
		const climbing = started(0.5);
		play(climbing, light, 10, 30_000);
		expect(climbing.scale).toBeGreaterThan(500);
		expect(climbing.settledScale).toBe(0);
		// The wrong first scale costs one visit its climb: the next one starts at the whole scale.
		const whole = started(0.5);
		play(whole, light, 10, 90_000);
		expect(whole.settledScale).toBe(FULL_SCALE);
	});

	it('settles at no scale of the lowest tier, and brings a stored one into the range', () => {
		const tier = started();
		tier.setLowestTier(true);
		tier.startLowest(500, FULL_SCALE);
		play(tier, () => 90, 37, 30_000);
		expect([tier.lowest, tier.settledScale]).toEqual([true, 0]);
		// Frames that miss the target a little hold the tier's scale for as long as a preset's scale settles.
		const held = started();
		held.setLowestTier(true);
		held.startLowest(500, FULL_SCALE);
		play(held, (scale) => 15 + 22 * scale * scale, 10, 60_000);
		expect([held.lowest, held.settledScale]).toEqual([true, 0]);
		const controller = started();
		controller.startAt(400);
		expect(controller.scale).toBe(500);
		const software = started();
		software.setSoftware(true);
		software.startAt(500);
		expect(software.scale).toBe(FULL_SCALE);
	});

	it('keeps a scale step through a short stall while it is on trial', () => {
		const controller = started();
		// One window of the second that judges the first step runs at twice the frame time.
		const firstStep = GRACE_MS + DROP_AFTER_MS - WINDOW_MS;
		const stallAt = firstStep + SETTLE_MS + 2 * WINDOW_MS;
		const stalled = (_scale: number, at: number) => (at === stallAt ? 90 : 45);
		const scales = play(controller, stalled, 20, 9000);
		expect(scales.every((scale, k) => k === 0 || scale <= (scales[k - 1] as number))).toBe(true);
	});
});

describe('the governor in the frame loop', () => {
	/** Safari's worker timer: its period, how late it fires every third time, and its calls. */
	const TIMER_MS = 15.4;
	const TIMER_LATE_MS = 1.5;
	const TIMER_CALLS = 2000;

	/**
	 * A metrics buffer whose render and completion rings the test writes as frames go, and a scene
	 * whose shadows, loading and pipeline builds the test sets. The frame loop's clock starts at
	 * `start` ms.
	 */
	function loop(refreshHz = 60, maxTargetHz?: number, start = 0) {
		const metrics = createMetricsBuffer(false, 0);
		const render = new FrameRecorder(metrics, Role.Render);
		const done = new FrameRecorder(metrics, Role.Completion);
		const gpu = new FrameRecorder(metrics, Role.Gpu);
		render.setRefreshHz(refreshHz);
		const scene = { casters: 0, levels: false, loading: false, started: 0, building: false };
		const reads: GovernorScene = {
			shadowCasters: () => scene.casters,
			hasLevels: () => scene.levels,
			loading: () => scene.loading,
			pipelinesStarted: () => scene.started,
			pipelinesBuilding: () => scene.building,
		};
		const resolution = new GovernorLoop(new Governor(), metrics, reads, maxTargetHz);
		resolution.governor.setRange(500, FULL_SCALE);
		let now = start;
		let frame = 0;
		let nextBuild = 0;
		/**
		 * Steps frames `interval` ms apart for `ms`, or with the intervals of a list in turn, the GPU
		 * taking `delay` for each. `completion` false writes no completion record, as for a frame
		 * that the GPU held until the tracker gave it up. `resumed` says that the page showed again
		 * since the last call. `late` writes each frame's records after the loop has seen the frame,
		 * as the thread that presents and the GPU's completion do. `buildEvery` starts a pipeline
		 * build at the first frame and then each time that many ms have passed, 0 at each frame.
		 * `gpuMs` writes a GPU time of that many ms for one frame in eleven, as the GPU timer does.
		 */
		const run = (
			interval: number | readonly number[],
			delay: number,
			ms: number,
			options: {
				completion?: boolean;
				resumed?: boolean;
				late?: boolean;
				buildEvery?: number;
				gpuMs?: number;
			} = {},
		): number => {
			const intervals = typeof interval === 'number' ? [interval] : interval;
			for (const end = now + ms; now < end; ) {
				const gap = intervals[frame % intervals.length] as number;
				now += gap;
				frame++;
				resolution.now[0] = now;
				if (options.buildEvery !== undefined && now >= nextBuild) {
					scene.started++;
					nextBuild = now + options.buildEvery;
				}
				if (options.late === true) resolution.frame(options.resumed === true);
				render.begin(frame);
				render.interval(gap);
				render.commit(1);
				if (options.completion !== false) {
					done.begin(frame);
					done.interval(gap);
					done.commit(delay);
				}
				if (options.gpuMs !== undefined && frame % 11 === 0) {
					gpu.begin(frame);
					gpu.commit(options.gpuMs);
				}
				if (options.late !== true) resolution.frame(options.resumed === true);
			}
			return resolution.governor.scale;
		};
		return {
			run,
			resolution,
			scene,
			setRefresh: (hz: number) => render.setRefreshHz(hz),
			setReport: (ms: number) => done.setReportMs(ms),
			timesGpu: () => done.timesGpu,
		};
	}

	it('keeps its target when the GPU falls behind and the frame callbacks slow with it', () => {
		// The display ran at 60 hertz before the load. Under it, the GPU takes longer than a refresh
		// over each frame, so the callbacks come every second refresh and read as 30 hertz.
		const { run, resolution, setRefresh } = loop();
		resolution.startTarget(60);
		setRefresh(30);
		const gpuMs = 1.2 * BUDGET;
		expect(run(2 * BUDGET, gpuMs, GRACE_MS)).toBe(FULL_SCALE);
		expect(run(2 * BUDGET, gpuMs, DROP_AFTER_MS + WINDOW_MS)).toBe(FULL_SCALE - SCALE_STEP);
	});

	it('starts at the full rate after a slow reading under a still loading screen', () => {
		// The phone's display ran at 24 hertz under the loading screen. In play it runs at 60, and
		// the GPU holds the callbacks to 30.
		const held = loop();
		held.resolution.startTarget(24);
		held.setRefresh(30);
		const gpuMs = 1.2 * BUDGET;
		expect(held.run(2 * BUDGET, gpuMs, GRACE_MS)).toBe(FULL_SCALE);
		expect(held.run(2 * BUDGET, gpuMs, DROP_AFTER_MS + WINDOW_MS)).toBe(FULL_SCALE - SCALE_STEP);
		// A display that stays at 30 hertz in play, where the GPU keeps up, is followed.
		const slow = loop();
		slow.resolution.startTarget(30);
		slow.setRefresh(30);
		expect(slow.run(2 * BUDGET, BUDGET / 2, 4000)).toBe(FULL_SCALE);
	});

	it("starts play at the calibration's target, and rises with a faster display", () => {
		// The display runs at 30 hertz to save power, and the calibration measured against 30 with
		// the game's view shown. Each frame takes the GPU longer than a 60 hertz period.
		const slow = loop();
		slow.resolution.startTarget(30);
		slow.resolution.takeTarget(30);
		slow.setRefresh(30);
		const gpuMs = 1.2 * BUDGET;
		expect(slow.run(2 * BUDGET, gpuMs, GRACE_MS + DROP_AFTER_MS + WINDOW_MS)).toBe(FULL_SCALE);
		// The display goes back to 60 hertz, where the same frames miss.
		slow.setRefresh(60);
		expect(slow.run(BUDGET, gpuMs, DROP_AFTER_MS + 2 * WINDOW_MS)).toBeLessThan(FULL_SCALE);
	});

	it('takes a report delay past its share as that share only, so a busy GPU still reads as one', () => {
		// The start measured the report delay as long as the frame budget, while the GPU uploaded.
		const { run, resolution, setRefresh, setReport } = loop();
		resolution.startTarget(60);
		setReport(BUDGET);
		setRefresh(30);
		const gpuMs = 1.2 * BUDGET;
		expect(run(2 * BUDGET, gpuMs, GRACE_MS)).toBe(FULL_SCALE);
		expect(run(2 * BUDGET, gpuMs, DROP_AFTER_MS + WINDOW_MS)).toBe(FULL_SCALE - SCALE_STEP);
	});

	it('follows a display that slows down to save power, where the GPU keeps up', () => {
		const { run, resolution, setRefresh } = loop();
		resolution.startTarget(60);
		run(BUDGET, BUDGET / 2, GRACE_MS);
		// The display drops to 30 hertz; the GPU finishes each frame in a quarter of its period.
		setRefresh(30);
		expect(run(2 * BUDGET, BUDGET / 2, 4000)).toBe(FULL_SCALE);
	});

	it('gives its windows to the watch for headroom, also while the governor is off', () => {
		// With delays capped at the line, the watch counts the frames past it that the loop finds.
		for (const capped of [false, true]) {
			const told: number[] = [];
			const { run, resolution } = loop();
			resolution.governor.setOn(false);
			resolution.watchHeadroom(new HeadroomWatch(4000, capped, () => told.push(1)));
			run(BUDGET, BUDGET / 2, 3000);
			// Frames whose GPU needs most of the budget for two seconds start the stretch again.
			run(BUDGET, 0.9 * BUDGET, HEADROOM_RECENT_WINDOWS * WINDOW_MS);
			run(BUDGET, BUDGET / 2, 3000);
			expect([capped, told]).toEqual([capped, []]);
			run(BUDGET, BUDGET / 2, 3000);
			expect([capped, told]).toEqual([capped, [1]]);
			run(BUDGET, BUDGET / 2, 10_000);
			expect([capped, told]).toEqual([capped, [1]]);
		}
	});

	it('has the GPU time its frames while the watch watches, and stops once it told', () => {
		const told: number[] = [];
		const { run, resolution, timesGpu } = loop();
		resolution.governor.setOn(false);
		expect(timesGpu()).toBe(false);
		resolution.watchHeadroom(new HeadroomWatch(4000, false, () => told.push(1)));
		expect(timesGpu()).toBe(true);
		run(BUDGET, BUDGET / 2, 6000);
		expect([told, timesGpu()]).toEqual([[1], false]);
		// A watch that the page stops ends the timing too.
		resolution.watchHeadroom(new HeadroomWatch(4000, false, () => {}));
		resolution.watchHeadroom(undefined);
		expect(timesGpu()).toBe(false);
	});

	it('leaves the report delay out of the GPU delay that the watch and the governor judge', () => {
		// The news of a finish took a tenth of the budget: the frames waited on the GPU for 55%.
		const watched = (report: number) => {
			const told: number[] = [];
			const { run, resolution, setReport } = loop();
			setReport(report);
			resolution.governor.setOn(false);
			resolution.watchHeadroom(new HeadroomWatch(4000, false, () => told.push(1)));
			run(BUDGET, 0.65 * BUDGET, 6000);
			return told;
		};
		expect(watched(BUDGET / 10)).toEqual([1]);
		expect(watched(0)).toEqual([]);
		// A display that slows to 30 hertz, where each frame's delay passes the target's period only
		// by the report: the target follows it once the report is left out.
		const followed = (report: number) => {
			const { run, resolution, setRefresh, setReport } = loop();
			resolution.startTarget(60);
			setReport(report);
			run(BUDGET, BUDGET / 2, GRACE_MS);
			// The load comes a window before the slower reading, so the window that reads it holds
			// the load's delays.
			run(2 * BUDGET, 1.05 * BUDGET, WINDOW_MS);
			setRefresh(30);
			run(2 * BUDGET, 1.05 * BUDGET, 4000);
			return resolution.governor.full;
		};
		expect(followed(BUDGET / 10)).toBe(true);
		expect(followed(0)).toBe(false);
	});

	it('gives the watch the GPU times, and judges them where the GPU times its frames', () => {
		// The busy phone town on a Pixel 9: a GPU delay past the line, a GPU time inside it.
		const watched = (gpuMs: number) => {
			const told: number[] = [];
			const { run, resolution } = loop();
			resolution.governor.setOn(false);
			resolution.watchHeadroom(new HeadroomWatch(30_000, false, () => told.push(1)));
			run(BUDGET, 0.75 * BUDGET, 32_000, { gpuMs });
			return told;
		};
		expect(watched(0.51 * BUDGET)).toEqual([1]);
		expect(watched(0.65 * BUDGET)).toEqual([]);
	});

	it('shows no headroom while the governor has lowered a step', () => {
		const told: number[] = [];
		const { run, resolution } = loop();
		resolution.watchHeadroom(new HeadroomWatch(4000, false, () => told.push(1)));
		run(2 * BUDGET, BUDGET, GRACE_MS + DROP_AFTER_MS + WINDOW_MS);
		expect(resolution.governor.full).toBe(false);
		// The frames have room now, but the step stays until the wait of a step up.
		run(BUDGET, BUDGET / 2, RAISE_AFTER_MS - 2 * WINDOW_MS);
		expect(told).toEqual([]);
	});

	it('takes no step in the first seconds of play', () => {
		const { run } = loop();
		expect(run(2 * BUDGET, BUDGET, GRACE_MS)).toBe(FULL_SCALE);
		expect(run(2 * BUDGET, BUDGET, DROP_AFTER_MS + WINDOW_MS)).toBe(FULL_SCALE - SCALE_STEP);
	});

	it('keeps the rest of its grace after a stall early in play', () => {
		// A stall long enough to start the windows again, as when a driver compiles the shaders of
		// objects added during play at their first draw, comes before the grace ends.
		const { run } = loop();
		run(2 * BUDGET, BUDGET, 400);
		run(GAP_MS + 100, BUDGET, GAP_MS + 100);
		expect(run(2 * BUDGET, BUDGET, GRACE_MS + DROP_AFTER_MS - 2 * WINDOW_MS - 1000)).toBe(
			FULL_SCALE,
		);
		expect(run(2 * BUDGET, BUDGET, 2 * WINDOW_MS)).toBe(FULL_SCALE - SCALE_STEP);
	});

	it('steps at the same times on a page open for weeks', () => {
		// Frames at half the target rate, then at the target rate, from a frame loop's clock that
		// starts at 0, a few seconds before the governor's clock moves its origin, and past the
		// largest whole number of ms that 32 bits hold. Frame intervals of whole ms keep every
		// reading of the clock exact, so the windows end at the same frames in each run.
		const scales = (start: number): number[] => {
			const { run } = loop(60, undefined, start);
			const seen: number[] = [];
			for (let k = 0; k < 40; k++) seen.push(run(33, BUDGET, WINDOW_MS));
			for (let k = 0; k < 400; k++) seen.push(run(16, BUDGET / 4, WINDOW_MS));
			return seen;
		};
		const fromZero = scales(0);
		expect(Math.min(...fromZero)).toBeLessThan(FULL_SCALE - SCALE_STEP);
		expect(fromZero.at(-1)).toBe(FULL_SCALE);
		expect(scales(CLOCK_LIMIT_MS - 5000)).toEqual(fromZero);
		expect(scales(2 ** 31 + 5000)).toEqual(fromZero);
	});

	it('scales the budget from the refresh rate, up to the highest target rate', () => {
		// At 30 hertz, frames 33 ms apart hold the budget.
		const slow = loop(30);
		expect(slow.run(2 * BUDGET, BUDGET, GRACE_MS + 4000)).toBe(FULL_SCALE);
		// At 120 hertz, the target is 60 frames per second, which frames 16 ms apart hold.
		const fast = loop(120);
		expect(fast.run(BUDGET, BUDGET / 2, GRACE_MS + 4000)).toBe(FULL_SCALE);
		expect(fast.run(2 * BUDGET, BUDGET, 3000)).toBeLessThan(FULL_SCALE);
	});

	it("steps up with the frames that Safari's worker timer paces to the display", () => {
		// Safari runs a worker's frame callbacks from a timer about 64 times a second, and the timer
		// fires a little late now and then. Held to a 60 Hz display, about every 16th callback draws
		// nothing, and the next frame comes two callbacks after the last. A quarter second holds one
		// or two such gaps, so its mean interval varies around the budget, at 60 frames per second in
		// all. On a Mac, the windows measured 97% to 105% of the budget in Safari.
		const pacer = new FramePacer(undefined);
		pacer.holdToDisplay(BUDGET);
		const times: number[] = [];
		for (let call = 1; call <= TIMER_CALLS; call++) {
			const time = call * TIMER_MS + (call % 3 === 0 ? TIMER_LATE_MS : 0);
			if (pacer.take(time)) times.push(time);
		}
		const intervals = times.slice(1).map((time, k) => time - (times[k] as number));
		const seconds = ((times.at(-1) as number) - (times[0] as number)) / 1000;
		expect(intervals.length / seconds).toBeCloseTo(60, 1);
		expect(Math.max(...intervals)).toBeGreaterThan(1.8 * BUDGET);
		const { run, resolution } = loop();
		resolution.governor.scale = 900;
		run(intervals, BUDGET / 4, GRACE_MS + 1000);
		expect(run(intervals, BUDGET / 4, RAISE_AFTER_MS)).toBe(950);
	});

	it('takes the highest target that the page and ?fps= allow', () => {
		// Frames 33 ms apart hold a rate of 30 on a 60 hertz display.
		const held = loop(60, 30);
		expect(held.run(2 * BUDGET, BUDGET, GRACE_MS + 4000)).toBe(FULL_SCALE);
		expect(held.run(3 * BUDGET, BUDGET, 3000)).toBeLessThan(FULL_SCALE);
		// Where the page defends the display's full rate, 60 frames a second miss 120 hertz.
		const full = loop(120, Number.POSITIVE_INFINITY);
		expect(full.run(BUDGET / 2, BUDGET / 4, GRACE_MS + 4000)).toBe(FULL_SCALE);
		expect(full.run(BUDGET, BUDGET / 2, 3000)).toBeLessThan(FULL_SCALE);
		// A cap between the two is the target.
		const capped = loop(120, 90);
		expect(capped.run(1000 / 90, BUDGET / 2, GRACE_MS + 4000)).toBe(FULL_SCALE);
		expect(capped.run(BUDGET, BUDGET / 2, 3000)).toBeLessThan(FULL_SCALE);
	});

	it('reads the shadows of the scene, and takes no step while the scene loads', () => {
		const { run, resolution, scene } = loop();
		const { governor } = resolution;
		governor.setRange(FULL_SCALE, FULL_SCALE);
		governor.setShadows(5, 2, true);
		run(BUDGET, BUDGET / 2, GRACE_MS + 1000);
		scene.loading = true;
		run(2 * BUDGET, BUDGET, 3000);
		expect(governor.steps).toBe(0);
		// Loading ends: a second over the budget, and the scene's shadows give the step.
		scene.loading = false;
		scene.casters = 3 | SHADOW_CASTERS_TILES;
		run(2 * BUDGET, BUDGET, DROP_AFTER_MS + WINDOW_MS);
		expect([governor.steps, governor.farInterval]).toEqual([1, 4]);
	});

	it('takes no step while frames start pipeline builds, for a few seconds at most', () => {
		// A scene that keeps building, as a compile queue on a slow phone does, still has a governor
		// once the pause for its builds ends.
		const { run } = loop();
		run(BUDGET, BUDGET / 2, GRACE_MS + 1000);
		expect(run(2 * BUDGET, BUDGET, BUILD_PAUSE_MS - WINDOW_MS, { buildEvery: 0 })).toBe(FULL_SCALE);
		expect(run(2 * BUDGET, BUDGET, DROP_AFTER_MS + 3 * WINDOW_MS, { buildEvery: 0 })).toBe(
			FULL_SCALE - SCALE_STEP,
		);
	});

	it('keeps the lowest tier through a long build that its entry asked for', () => {
		const { run, resolution, scene } = loop();
		const { governor } = resolution;
		governor.setLowestTier(true);
		run(70, 70, GRACE_MS);
		for (let k = 0; k < 600 && !governor.lowest; k++) run(70, 70, 70);
		expect(governor.lowest).toBe(true);
		const { tierChanges } = governor;
		// The entry's frame starts the builds, and the next frame draws once they have ended.
		scene.started++;
		run(70, 70, 70);
		run(2 * LOWER_TRIAL_MS, 5, 1);
		expect([governor.lowest, governor.tierChanges]).toEqual([true, tierChanges]);
		// The trial then starts, and a page that comes back after a pause still fails it.
		run(70, 70, 70);
		run(2 * LOWER_TRIAL_MS, 5, 1, { resumed: true });
		expect(governor.lowest).toBe(false);
	});

	it('pauses again for builds after a time with none', () => {
		const { run } = loop();
		run(BUDGET, BUDGET / 2, GRACE_MS + 1000);
		run(BUDGET, BUDGET / 2, BUILD_PAUSE_MS, { buildEvery: 0 });
		run(BUDGET, BUDGET / 2, BUILD_QUIET_MS);
		expect(run(2 * BUDGET, BUDGET, BUILD_PAUSE_MS - WINDOW_MS, { buildEvery: 0 })).toBe(FULL_SCALE);
	});

	it('steps down at half the target rate however often new pipelines build', () => {
		// A minute at half the target rate takes the scale to its floor. New pipelines at any
		// spacing, as streamed content or a compile queue starts them, and one build that never
		// ends, which starts once, must not keep it there.
		const halfRate = (buildEvery?: number) => {
			const { run } = loop();
			run(BUDGET, BUDGET / 2, GRACE_MS + 1000);
			return run(2 * BUDGET, BUDGET, 60_000, buildEvery === undefined ? {} : { buildEvery });
		};
		const floor = halfRate();
		expect(floor).toBeLessThan(FULL_SCALE);
		for (const spacing of [0, 250, 500, 1000, 1500, 2000, 3000, Number.POSITIVE_INFINITY])
			expect([spacing, halfRate(spacing)]).toEqual([spacing, floor]);
	});

	it('starts the stretch of headroom again at a pipeline build', () => {
		// Frames whose draws wait on a build can be light, as on WebGL2 where they skip the draws
		// whose programs still compile, so they show no headroom of the setting.
		const told: number[] = [];
		const { run, resolution, scene } = loop();
		resolution.governor.setOn(false);
		resolution.watchHeadroom(new HeadroomWatch(4000, false, () => told.push(1)));
		run(BUDGET, BUDGET / 2, 3000);
		// A build that starts and ends between two frames shows only in the count.
		scene.started += 1;
		run(BUDGET, BUDGET / 2, 3000);
		expect(told).toEqual([]);
		run(BUDGET, BUDGET / 2, 2000, { buildEvery: 0 });
		run(BUDGET, BUDGET / 2, 3000);
		expect(told).toEqual([]);
		run(BUDGET, BUDGET / 2, 1500);
		expect(told).toEqual([1]);
	});

	it('starts the stretch of headroom again while one long build runs, and still steps', () => {
		// A program that compiles for seconds in the background skips the draws that wait on it, so
		// its frames are light the whole time, though only the first frame starts the build.
		const told: number[] = [];
		const { run, resolution, scene } = loop();
		resolution.governor.setOn(false);
		resolution.watchHeadroom(new HeadroomWatch(4000, false, () => told.push(1)));
		run(BUDGET, BUDGET / 2, 3000);
		scene.started += 1;
		scene.building = true;
		run(BUDGET, BUDGET / 2, 6000);
		expect(told).toEqual([]);
		scene.building = false;
		run(BUDGET, BUDGET / 2, 3000);
		expect(told).toEqual([]);
		run(BUDGET, BUDGET / 2, 1500);
		expect(told).toEqual([1]);
		// The governor does not wait on a build that runs on: a heavy load steps down.
		const heavy = loop();
		heavy.run(BUDGET, BUDGET / 2, GRACE_MS + 1000);
		heavy.scene.building = true;
		expect(heavy.run(2 * BUDGET, BUDGET, DROP_AFTER_MS + 3 * WINDOW_MS)).toBe(
			FULL_SCALE - SCALE_STEP,
		);
	});

	it('ends the trial of a step at its bound while the scene loads', () => {
		// The memory test's page loads textures in every round: a step taken just before a load
		// stayed on trial for minutes, since every window of the load started the windows again.
		const { run, scene } = loop();
		expect(run(2 * BUDGET, BUDGET, GRACE_MS + DROP_AFTER_MS + WINDOW_MS)).toBe(
			FULL_SCALE - SCALE_STEP,
		);
		scene.loading = true;
		expect(run(2 * BUDGET, BUDGET, LOWER_TRIAL_MS + 2 * WINDOW_MS)).toBe(FULL_SCALE);
	});

	it('judges nothing while off, and starts with the grace when turned on again', () => {
		const { run, resolution } = loop();
		const { governor } = resolution;
		run(BUDGET, BUDGET / 2, GRACE_MS + 1000);
		governor.setOn(false);
		expect(run(2 * BUDGET, BUDGET, 3000)).toBe(FULL_SCALE);
		governor.setOn(true);
		expect(run(2 * BUDGET, BUDGET, GRACE_MS)).toBe(FULL_SCALE);
		expect(run(2 * BUDGET, BUDGET, DROP_AFTER_MS + WINDOW_MS)).toBe(FULL_SCALE - SCALE_STEP);
	});

	it('keeps a step taken as a load starts, when the frames after it are as heavy as the load', () => {
		// The stress test's walk on a Mac: the load started within the second that gave the first
		// step, so that second's mean held frames from before it. The first second after the step,
		// as heavy as the load, then read more than a tenth slower, though the step changed nothing.
		const LOAD = 45;
		const { run } = loop();
		run(BUDGET, BUDGET / 2, GRACE_MS + 1000);
		expect(run(LOAD, LOAD, DROP_AFTER_MS + WINDOW_MS)).toBe(FULL_SCALE - SCALE_STEP);
		// The step stays, and the frames still miss: the next second takes the next step.
		expect(run(LOAD, LOAD, SETTLE_MS + DROP_AFTER_MS + WINDOW_MS)).toBe(
			FULL_SCALE - 2 * SCALE_STEP,
		);
	});

	it('leaves the frame that waited through a load out of the window after it', () => {
		// CI's memory test on its software GPU: the records of the frame that waited through a load
		// came after the frame that ended the load's gap, so the window after the load read the
		// load's length as a frame of play.
		const { run, scene } = loop();
		const steady = 1.04 * BUDGET;
		run(steady, BUDGET / 2, GRACE_MS + 1000, { late: true });
		scene.loading = true;
		run(900, 900, 900, { late: true });
		scene.loading = false;
		expect(run(steady, BUDGET / 2, 2 * (DROP_AFTER_MS + WINDOW_MS), { late: true })).toBe(
			FULL_SCALE,
		);
	});

	it('takes back the step below the whole scale when it slows the frames past the windows', () => {
		// The resize page on CI's software GPU: 2.2 frames a second at the whole scale, which the
		// governor judges, and 0.3 a second after the step, which it cannot (D-237).
		const { run } = loop();
		expect(run(450, 450, GRACE_MS + 3000)).toBe(FULL_SCALE - SCALE_STEP);
		expect(run(3300, 3300, 2 * LOWER_TRIAL_MS)).toBe(FULL_SCALE);
	});

	it('starts its windows again after a pause', () => {
		const { run } = loop();
		run(BUDGET, BUDGET / 2, GRACE_MS + 1000);
		// Slow frames right before a pause and right after it do not add up to a step.
		run(2 * BUDGET, BUDGET, 700);
		run(1000, BUDGET, 1000);
		expect(run(2 * BUDGET, BUDGET, 700)).toBe(FULL_SCALE);
	});

	describe('frames that a slow page holds', () => {
		/** The length of a frame on CI's software GPU below the whole scale, in ms (D-237). */
		const HELD = 3300;

		it('judges a frame that held the drawing thread, and takes a step down', () => {
			const { run } = loop();
			// The first frame starts the grace, and the frame behind the next gap began within it. The
			// frame after that is a frame of its length, and fills the second that a step needs.
			expect(run(HELD, HELD, 2 * HELD + GRACE_MS + 1)).toBe(FULL_SCALE - SCALE_STEP);
		});

		it('keeps the steps that pay on a page whose frames take seconds', () => {
			// A device under half a frame a second, where each step of the render scale makes the
			// frames a tenth faster. The first frame after a step gives the trial's verdict, so a frame
			// that ends within the trial's bound keeps a step that pays, on either kind of device.
			for (const software of [false, true]) {
				const { run, resolution } = loop();
				resolution.governor.setSoftware(software);
				for (let k = 0; k < 60; k++) {
					const steps = Math.round((FULL_SCALE - resolution.governor.scale) / SCALE_STEP);
					const ms = Math.round(3000 * 0.9 ** steps);
					run(ms, ms, ms);
				}
				expect(resolution.governor.scale).toBeLessThanOrEqual(FULL_SCALE - 3 * SCALE_STEP);
			}
		});

		it('takes the scale to its floor within seconds on a page of one frame a second', () => {
			const { run } = loop();
			expect(run(1000, 1000, GRACE_MS + 7000)).toBe(500);
		});

		it('takes no step from a held frame of the start, so a step goes on trial against play', () => {
			// CI's software GPU on the memory test's page: the start's last frame waits on its loads and
			// pipelines and ends just after the grace. A step from it went on trial against that frame,
			// so the slower frames of the two-step upscale passed, and the page kept the lower scale.
			const { run, resolution } = loop();
			resolution.governor.setSoftware(true);
			run(BUDGET, BUDGET / 2, GRACE_MS - 300);
			expect(run(800, 800, 800)).toBe(FULL_SCALE);
			// The frames of play miss the budget, and the governor steps from them.
			expect(run(120, 120, DROP_AFTER_MS + 2 * WINDOW_MS)).toBe(FULL_SCALE - SCALE_STEP);
			// The two-step upscale doubles the frame time: the trial takes the step back, and the
			// software device keeps the whole scale.
			expect(run(240, 240, SETTLE_MS + 2 * DROP_AFTER_MS)).toBe(FULL_SCALE);
			for (let k = 0; k < 20; k++) expect(run(240, 240, DROP_AFTER_MS)).toBe(FULL_SCALE);
		});

		it('takes no held-frame step while the scene loads', () => {
			const { run, scene } = loop();
			run(BUDGET, BUDGET / 2, GRACE_MS + 1000);
			scene.loading = true;
			expect(run(HELD, HELD, 2 * HELD)).toBe(FULL_SCALE);
			// Loading ends. The held frame that began while it lasted, and the one that began at the
			// frame that saw it end and carried its uploads, belong to the load. The next is judged.
			scene.loading = false;
			expect(run(HELD, HELD, 2 * HELD)).toBe(FULL_SCALE);
			expect(run(HELD, HELD, HELD)).toBe(FULL_SCALE - SCALE_STEP);
		});

		it('takes no step from a held frame that began while the scene loaded', () => {
			// CI's software GPU on the memory test's page: textures loaded for seconds at the start,
			// and the frame that began while they did ended after the load, in 0.75 to 0.9 s.
			const { run, scene } = loop();
			run(BUDGET, BUDGET / 2, GRACE_MS + 1000);
			scene.loading = true;
			run(BUDGET, BUDGET / 2, 100);
			scene.loading = false;
			expect(run(900, 900, 900)).toBe(FULL_SCALE);
		});

		it('takes no step from a frame that waited on a pipeline build', () => {
			// The governor walk on WebGL2: the lowest tier turns the depth prepass off, so its first
			// frame built four pipelines that no build ahead had made, and was held while they did.
			const { run, scene } = loop();
			run(BUDGET, BUDGET / 2, GRACE_MS + 1000);
			scene.started += 4;
			expect(run(HELD, HELD, 3 * HELD)).toBe(FULL_SCALE);
			expect(run(HELD, HELD, HELD)).toBe(FULL_SCALE - SCALE_STEP);
		});

		it('starts its windows again after a pause as long, when no frame was drawing', () => {
			const { run } = loop();
			run(BUDGET, BUDGET / 2, GRACE_MS + 1000);
			// The GPU finished each frame at once, so the page paused between the frames.
			expect(run(HELD, BUDGET, GRACE_MS + 4 * HELD)).toBe(FULL_SCALE);
		});

		it('does not take a step down for a single held frame under a second', () => {
			const { run } = loop();
			// A frame of 600 ms fills three of the four windows of the second that a step judges.
			run(600, 600, 600);
			expect(run(BUDGET, BUDGET / 2, 2 * DROP_AFTER_MS)).toBe(FULL_SCALE);
		});

		it("takes back the step at the first held frame after it, as on CI's software GPU", () => {
			// The resize page: 2.2 frames a second at the whole scale, which the governor judges, and
			// 0.3 a second on the two-step pass, where each frame is held for three seconds (D-237).
			const { run } = loop();
			expect(run(450, 450, GRACE_MS + 3 * DROP_AFTER_MS)).toBe(FULL_SCALE - SCALE_STEP);
			expect(run(HELD, HELD, HELD + WINDOW_MS)).toBe(FULL_SCALE);
		});

		it("takes the step back within a second when the new setting's first frame fits in one", () => {
			const { run } = loop();
			expect(run(450, 450, GRACE_MS + 3 * DROP_AFTER_MS)).toBe(FULL_SCALE - SCALE_STEP);
			// The frame after the step takes 900 ms, so the governor's return comes within that second.
			// It cannot be the trial's 4 s bound, which is far, so only the held frame decides it.
			expect(run(900, 900, 900 + WINDOW_MS)).toBe(FULL_SCALE);
		});

		it('keeps the whole scale on a software device after a step below it failed', () => {
			const { run, resolution } = loop();
			resolution.governor.setSoftware(true);
			expect(run(450, 450, GRACE_MS + 3 * DROP_AFTER_MS)).toBe(FULL_SCALE - SCALE_STEP);
			// The first held frame at the new setting fails the trial, and the scale comes back.
			expect(run(900, 900, 900 + WINDOW_MS)).toBe(FULL_SCALE);
			// However long the slow frames last, the software device takes no step below the whole
			// scale again.
			for (let k = 0; k < 40; k++) expect(run(HELD, HELD, HELD + WINDOW_MS)).toBe(FULL_SCALE);
		});

		it('judges a frame that the GPU still holds, whose completion has not come', () => {
			// CI's software renderer: the step down turned frames of about 300 ms into frames of about
			// 1.4 s, and the completion of the first one was given up, so no busy time told the gap from
			// a pause. The frame that the thread that draws presented, with no completion after it, was
			// drawing through the whole gap.
			const { run } = loop();
			expect(run(450, 450, GRACE_MS + 3 * DROP_AFTER_MS)).toBe(FULL_SCALE - SCALE_STEP);
			expect(run(1440, BUDGET, 1440, { completion: false })).toBe(FULL_SCALE);
		});

		it('takes no held-frame step before a completion record has come', () => {
			// The engine's first frames leave no completion record, so a slow first frame is no evidence
			// that a frame was drawing: it builds its pipelines, and the page is starting.
			const { run } = loop();
			expect(run(3000, 3000, 6000, { completion: false })).toBe(FULL_SCALE);
		});

		it('starts its windows again when the page showed again, whatever the rings hold', () => {
			const { run } = loop();
			run(BUDGET, BUDGET / 2, GRACE_MS + 1000);
			// A hidden page that shows again leaves a frame presented and uncompleted in the rings, but
			// the page was not drawing through the gap.
			expect(run(1440, BUDGET, 1440, { completion: false, resumed: true })).toBe(FULL_SCALE);
		});

		it('steps below the whole scale on a software device while the steps pay', () => {
			const { run, resolution } = loop();
			resolution.governor.setSoftware(true);
			expect(run(450, 450, GRACE_MS + 3 * DROP_AFTER_MS)).toBe(FULL_SCALE - SCALE_STEP);
			// The step held: the frames at 450 ms came no slower than the second before it.
			expect(run(450, 450, 3 * DROP_AFTER_MS)).toBe(FULL_SCALE - 2 * SCALE_STEP);
		});
	});
});

/** The seconds of a trace, written as a run's per-second rates. */
const seconds = (rates: string) => rates.split(' ').map(Number);

/**
 * Replays a run on a device for `total` seconds. Each second's frames come at the rate that `next`
 * gives for the governor's scale and the scale of the second before, and the GPU finishes each
 * frame within one. Returns each second's rate and the scale it drew at.
 */
function replay(start: number, total: number, next: (scale: number, before: number) => number) {
	const { controller, run } = controlled(500, FULL_SCALE, start);
	const out: { fps: number; scale: number }[] = [];
	let before = start;
	for (let k = 0; k < total; k++) {
		const scale = controller.scale;
		const fps = next(scale, before);
		before = scale;
		run(atRate(fps), 1000);
		out.push({ fps, scale });
	}
	return out;
}

/** The seconds of a replay that held the target, and its moves between two scales. */
function judgeReplay(out: { fps: number; scale: number }[], low: number, high: number) {
	const held = out.filter(({ fps }) => holds(fps)).length;
	const moves = out.filter((second, k) => {
		const last = out[k - 1]?.scale;
		return (
			last !== undefined &&
			second.scale !== last &&
			Math.min(second.scale, last) === low &&
			Math.max(second.scale, last) === high
		);
	}).length;
	return { held, moves, lowest: Math.min(...out.map(({ scale }) => scale)) };
}

describe("replays of the iPad's S4 runs at Low", () => {
	// Safari 26.6.2 on WebGPU, warm, at render scale 0.85: 54 to 57 frames per second for minutes.
	// The run held the target in 49 of its 300 seconds. At 0.8 it ran at 57 to 60.
	const webgpu = {
		850: seconds(
			'54 56 55 56 56 56 57 56 55 55 55 55 55 54 56 55 56 57 56 56 56 55 56 55 55 55 55 55 55 55 56 55 56 56 57 57 57 56 56 57 55 56 55 55 55 55 56 55 56 56 55 56 56 55 55 55 55 55 54 ' +
				'55 55 56 55 55 56 55 55 55 55 55 56 56 57 57 57 57 56 57 55 55 55 55 55 56 55 56 55 56 55 56 55 56 55 55 55 54 55 54 55 55 56 56 56 56 56 54 56 55 55 55 55 55 55 55 56 56 56 56 56 55 56 55 55 56 55 55 55 55 55 56 55 57 56 57 57 57 56 57 55 55 55 55 56 55 55 56 55 56 56 55 56 55 56 54 55 55 54 55 55 55 56 56 56 56 56 56 55 55 55 55 55 55 55 55 56 57 56 56 56 55 56 55 55 56 55 55 55 55 55 56 55 57 56 57 57 57 56 57 55 56 55 55 55 55 56 55 56 56 55 56 55 56 55 55 55 54 55 54 55 56 55 56 56 57 56 56 55 55 55 55 55 55 55 55 56 56 56 57 55 56 55 56 55 55 55 55 55 55 55 56 55 56 57 56 57 57 56 57 55 56 55 54 56 55 55 56 55 56 56 55 56 55 56 54 55 55 54 55',
		),
		800: seconds('57 58 58 59 59 60 59 59 58 58 58 57 58 58 58 58 59 60 59 59'),
	};

	it('holds the target on WebGPU in at least 95% of the seconds', () => {
		// The scales above 0.85 ran slower in the warm-up, and those under 0.8 are taken to hold
		// the full rate, as 0.8 nearly did. Each scale's seconds play on from where they stopped.
		const played = new Map<number, number>();
		const out = replay(850, 300, (scale) => {
			if (scale > 850) return 50;
			if (scale < 800) return 60;
			const rates = webgpu[scale as 850 | 800];
			const second = played.get(scale) ?? 0;
			played.set(scale, second + 1);
			return rates[second % rates.length] as number;
		});
		const { held, moves, lowest } = judgeReplay(out, 800, 850);
		// 297 of the 300 seconds: one step down at once, and one failed try of 0.85. The frames at
		// 0.8 then hold the target without the room for a step up.
		expect(held).toBeGreaterThanOrEqual(0.95 * out.length);
		expect(lowest).toBe(800);
		expect(moves).toBeLessThanOrEqual(3);
		expect(out.slice(-240).every(({ scale }) => scale === 800)).toBe(true);
	});

	// Safari 26.6.2 on WebGL2, warm: at 0.65, the frames held the target at first after each step
	// up, then fell behind 9 to 15 seconds later. The run moved between 0.6 and 0.65 nine times.
	const webgl2 = {
		650: [
			'59 61 60 60 59 60 59 60 57 60 60 60 59 60 61 60 59 60 60 60 59 60 60 60 60 59 60 60 59 60 60 60 60 59 60 61 59 59 61 59 60 60 59 60 60 61 60 58 60 60 61 59 60 60 60 60 59 60 59 60 61 59 59 60 61 59 60 60 59 60 60 60 61 59 60 61 59 60 60 59 59 57 59 60 59 59 58 58 59 60 60 59 60 57 55 55',
			'60 59 59 57 59 59 58 59 60 60 60 60 57 56',
			'59 60 60 60 58 59 60 61 59 60 61 60 60 57',
			'59 59 58 57 58 58 55 60 56',
			'60',
		].map(seconds),
		600: seconds(
			'60 60 59 60 60 61 59 59 60 60 60 60 59 61 60 59 60 60 60 59 60 60 60 59 59 60 60 59 60 60 60 59 60 60 59 61 60 60 60 59 60 60 60 60 59 61 60 60 59 60 60 61 60 60 60 60 ' +
				'60 59 60 60 61 59 60 60 60 61 59 60 60 60 60 59 59 61 60 60 59 61 60 59 60 60 61 59 59 61 60 60 59 60 60 60 59 60 60 59 60 61 60 60 60 60 ' +
				'59 60 60 60 59 60 60 59 60 60 60 60 60 59 60 60 60 61 59 60 60 59 60 60 60 60 60 60 59 60 60 60 61 59 60 60 60 60 60 60 60 59 60 59 60 58 60 60 60 59 60 60 61 59 60',
		),
	};

	it('tries the higher of two scales less and less often on WebGL2 when it fails late', () => {
		// Each step up from 0.6 to 0.65 replays the run's next visit of 0.65, and then falls to 56
		// frames per second, as the frames did before each step down in the run. A step back down
		// to 0.65 from above goes on with the visit.
		let visit = 0;
		let second = 0;
		let played600 = 0;
		const out = replay(650, 2 * 300, (scale, before) => {
			if (scale > 650) return 50;
			if (scale < 600) return 60;
			if (scale === 600) return webgl2[600][played600++ % webgl2[600].length] as number;
			if (before === 600) {
				visit = Math.min(visit + 1, webgl2[650].length - 1);
				second = 0;
			}
			const rates = webgl2[650][visit] as number[];
			return second < rates.length ? (rates[second++] as number) : 56;
		});
		const { held, lowest } = judgeReplay(out, 600, 650);
		// 583 of the 600 seconds, counting the failed tries of 0.7, whose rate the run never measured.
		expect(held).toBeGreaterThanOrEqual(0.95 * out.length);
		expect(lowest).toBe(600);
		// The run moved between the two scales nine times in 300 seconds, and stayed at 0.6 for 13 to
		// 45 seconds before each try.
		// Here each stay at 0.6 is twice as long as the one before, up to the longest wait.
		const stays: number[] = [];
		out.forEach(({ scale }, k) => {
			if (scale !== 600) return;
			if (out[k - 1]?.scale !== 600) stays.push(0);
			stays[stays.length - 1] = (stays.at(-1) as number) + 1;
		});
		const full = stays.slice(0, -1);
		full.slice(1).forEach((stay, k) => {
			expect(stay).toBeGreaterThanOrEqual(Math.min(2 * (full[k] as number) - 2, 80));
		});
		expect(Math.min(...full.slice(-3))).toBeGreaterThanOrEqual(LONGEST_RAISE_AFTER_MS / 1000);
	});
});

describe("the governor's documented order", () => {
	/**
	 * The governor's own description, and the preset field that a page's reader sees. The behavior
	 * test above pins the order: the budgets take a step before each step of the render scale. These
	 * two descriptions must say the same, or a reader plans around the wrong order.
	 */
	const sources = [
		readFileSync(new URL('./governor.ts', import.meta.url), 'utf8'),
		readFileSync(new URL('./presets.ts', import.meta.url), 'utf8'),
	];

	it("says that a budget's step comes before the render scale's, as lower() does", () => {
		for (const text of sources) {
			expect(text).toContain("a budget's step first");
			expect(text).not.toContain('the render scale first, then');
		}
	});
});

describe('a page that misses its target by far', () => {
	/** A second per frame, as the showcase scenes draw at on a tablet with a weak GPU. */
	const FAR = { frame: 1000, delay: 1000 };

	/** A governor over the frames of the whole range, with the tier enabled. */
	function whole(low = 500) {
		const it = controlled(low);
		it.controller.setLowestTier(true);
		return it;
	}

	it('takes one step, then the floor, then the tier at its own floor', () => {
		const { controller, judge } = whole();
		const seen: [number, boolean][] = [];
		for (let window = 0; !controller.lowest && window < 400; window++)
			if (judge(FAR) || controller.lowest) seen.push([controller.scale, controller.lowest]);
		expect(seen).toEqual([
			[950, false],
			[500, false],
			[LOWEST_FLOOR, true],
		]);
	});

	it('reaches the tier within six seconds, not after every scale between', () => {
		const { controller, judge } = whole();
		let windows = 0;
		while (!controller.lowest && windows < 400) {
			judge(FAR);
			windows++;
		}
		expect(windows * WINDOW_MS).toBeLessThanOrEqual(6000);
	});

	it('walks one step at a time while the floor could hold the target', () => {
		// At a third of the target, the floor's quarter of the pixels could hold it.
		const { controller, run } = whole();
		const scales = new Set(run(OVER_BUDGET, 60_000));
		expect(scales.has(900)).toBe(true);
		expect(scales.has(700)).toBe(true);
		expect(controller.scale).toBeLessThanOrEqual(500);
	});

	it('takes one step only for a single far second, as after a hitch', () => {
		const { controller, run } = whole();
		run(FAR, DROP_AFTER_MS);
		run(EASY, 3000);
		expect([controller.scale, controller.lowest]).toEqual([950, false]);
	});

	it('gives the whole jump back when the frames at the floor came slower', () => {
		const { controller, judge, untilStep } = whole();
		untilStep(FAR);
		untilStep(FAR);
		expect(controller.scale).toBe(500);
		while (controller.scale === 500) judge({ frame: 2000, delay: 2000 });
		expect(controller.scale).toBe(950);
		// The floor stays closed for its wait, so the next steps walk toward it.
		untilStep(FAR);
		untilStep(FAR);
		expect(controller.scale).toBeGreaterThan(500);
	});

	it('leaves the tier as it does after the slow walk', () => {
		const { controller, judge } = whole();
		for (let window = 0; !controller.lowest && window < 400; window++) judge(FAR);
		for (let window = 0; controller.lowest && window < 400; window++) judge(EASY);
		expect([controller.lowest, controller.low, controller.scale]).toEqual([false, 500, 500]);
	});

	it('never jumps on a software device', () => {
		const { controller, untilStep } = whole();
		controller.setSoftware(true);
		untilStep(FAR);
		untilStep(FAR);
		expect(controller.scale).toBe(900);
	});
});

describe('the lowest quality tier', () => {
	/** The windows of the sustained floor: the time after which the tier may enter. */
	const SUSTAINED = RAISE_AFTER_MS / WINDOW_MS;

	/** A governor at its render scale's floor, with the tier enabled. */
	function tiered(low = 500) {
		const it = controlled(low, FULL_SCALE, low);
		it.controller.setLowestTier(true);
		return it;
	}

	it('enters after the scale has held at its floor through the sustained window, while frames miss', () => {
		const { controller, judge } = tiered();
		for (let window = 1; window < SUSTAINED; window++) {
			judge(SLOW);
			expect([window, controller.lowest]).toEqual([window, false]);
		}
		judge(SLOW);
		expect(controller.lowest).toBe(true);
		expect(controller.low).toBe(LOWEST_FLOOR);
		expect(controller.tierChanges).toBe(1);
	});

	it('does not enter where the render scale floor is the whole canvas', () => {
		// As at Ultra: the tier's drop to a third would be a cliff that a transient miss can trigger.
		const { controller, judge } = controlled(FULL_SCALE, FULL_SCALE, FULL_SCALE);
		controller.setLowestTier(true);
		for (let window = 0; window < 2 * SUSTAINED; window++) judge(SLOW);
		expect(controller.lowest).toBe(false);
		expect(controller.low).toBe(FULL_SCALE);
	});

	it('stops at the pixel floor, and gives the range back when the floor goes', () => {
		const { controller, judge } = controlled(500, FULL_SCALE, FULL_SCALE);
		controller.setPixelFloor(800, true);
		for (let window = 0; window < 2 * SUSTAINED; window++) judge(SLOW);
		expect([controller.low, controller.scale]).toEqual([800, 800]);
		controller.setPixelFloor(0, true);
		expect(controller.low).toBe(500);
		// The floor never draws above the highest scale that the settings allow.
		controller.setRange(300, 700);
		controller.setPixelFloor(800, true);
		expect([controller.low, controller.high, controller.scale]).toEqual([700, 700, 700]);
	});

	it('keeps the pixel floor in the tier, and gives the range below it back on the exit', () => {
		const { controller, judge } = tiered();
		controller.setPixelFloor(400, true);
		for (let window = 0; window < SUSTAINED; window++) judge(SLOW);
		expect([controller.lowest, controller.low]).toEqual([true, 400]);
		for (let window = 0; controller.lowest && window < 400; window++) judge(EASY);
		expect([controller.lowest, controller.low]).toEqual([false, 500]);
	});

	it('never draws more pixels in the tier than the highest scale that the settings chose', () => {
		const { controller, judge } = controlled(500, 600, 600);
		controller.setLowestTier(true);
		controller.setPixelFloor(FULL_SCALE, true);
		for (let window = 0; window < SUSTAINED; window++) judge(SLOW);
		expect([controller.lowest, controller.low, controller.high]).toEqual([true, 600, 600]);
	});

	it('ignores a pixel floor in the tier where a rescue needs the smaller picture', () => {
		const { controller } = tiered();
		controller.startLowest(500, FULL_SCALE);
		controller.setPixelFloor(FULL_SCALE, false);
		controller.setRange(LOWEST_FLOOR, FULL_SCALE);
		expect(controller.low).toBe(LOWEST_FLOOR);
	});

	it('does not enter where the pixel floor is the whole canvas', () => {
		const { controller, judge } = tiered();
		controller.setPixelFloor(FULL_SCALE, true);
		for (let window = 0; window < 2 * SUSTAINED; window++) judge(SLOW);
		expect([controller.lowest, controller.scale]).toEqual([false, FULL_SCALE]);
	});

	it('does not enter without a frame loop that applies its settings', () => {
		const { controller, judge } = controlled(500, FULL_SCALE, 500);
		for (let window = 0; window < 2 * SUSTAINED; window++) judge(SLOW);
		expect(controller.lowest).toBe(false);
	});

	it('leaves on the room window that raises a step, and gives the range back', () => {
		const { controller, judge } = tiered();
		for (let window = 0; window < SUSTAINED; window++) judge(SLOW);
		expect(controller.lowest).toBe(true);
		let windows = 0;
		while (controller.lowest && windows < 400) {
			judge(EASY);
			windows++;
		}
		expect(controller.lowest).toBe(false);
		expect(controller.tierChanges).toBe(2);
		expect(controller.low).toBe(500);
		expect(controller.scale).toBe(500);
		// The exit waits a window before the tier can enter again, so a device cannot flap.
		expect(windows).toBeGreaterThanOrEqual(RAISE_AFTER_MS / WINDOW_MS);
	});

	it('takes a tier that slowed the frames back, and closes it for a doubling wait', () => {
		const { controller, judge } = tiered();
		for (let window = 0; window < SUSTAINED; window++) judge(SLOW);
		expect(controller.lowest).toBe(true);
		// The first second after the entry comes clearly slower than the second before it.
		const settling = SETTLE_MS / WINDOW_MS + DROP_AFTER_MS / WINDOW_MS + 1;
		for (let window = 0; window < settling; window++) judge(OVER_BUDGET);
		expect(controller.lowest).toBe(false);
		expect(controller.low).toBe(500);
		expect(controller.tierChanges).toBe(2);
		// A failed entry closes it for a wait, which the frames' misses cannot pass early.
		const closedUntil = FLOOR_AFTER_MS / WINDOW_MS;
		for (let window = 0; window < closedUntil; window++) judge(SLOW);
		expect(controller.lowest).toBe(false);
	});

	it('goes to the floor with its first step where the frames miss by far in the tier', () => {
		const start = (frames: Frames) => {
			const { controller, untilStep } = controlled(500, 500);
			controller.setLowestTier(true);
			controller.startLowest(500, 500);
			controller.setRange(LOWEST_FLOOR, 500);
			untilStep(frames);
			return controller.scale;
		};
		expect(start({ frame: 300, delay: 300 })).toBe(LOWEST_FLOOR);
		// Frames that the smaller picture could bring back take one step at a time.
		expect(start(SLOW)).toBe(500 - SCALE_STEP);
	});

	it('starts in the tier as a page asks, and gives the preset range back when it leaves', () => {
		const controller = new Governor();
		controller.setLowestTier(true);
		controller.startLowest(500, FULL_SCALE);
		controller.setRange(LOWEST_FLOOR, LOWEST_FLOOR);
		expect(controller.lowest).toBe(true);
		expect(controller.scale).toBe(LOWEST_FLOOR);
		expect(controller.low).toBe(LOWEST_FLOOR);
		// The governor's own switch keeps a tier that the page started.
		controller.setOn(false);
		expect(controller.lowest).toBe(true);
		controller.setOn(true);
		let now = 0;
		/** Judges one window of `frames`. */
		const judge = (frames: Frames): void => {
			now += WINDOW_MS;
			const { window } = controller;
			window[WINDOW_END] = now;
			window[FRAME_US] = Math.round(frames.frame * 1000);
			window[GPU_DELAY_US] = Math.round(frames.delay * 1000);
			window[BUDGET_US] = Math.round(BUDGET * 1000);
			controller.judge();
		};
		judge(SLOW);
		expect(controller.lowest).toBe(true);
		let windows = 0;
		while (controller.lowest && windows < 400) {
			judge(EASY);
			windows++;
		}
		expect(controller.lowest).toBe(false);
		expect(controller.low).toBe(500);
		expect(controller.high).toBe(FULL_SCALE);
		expect(controller.scale).toBe(500);
	});
});
