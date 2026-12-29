// The frame-budget governor. When frames take too long, it lowers the live settings one step at a
// time, in a fixed order: a step of a sketch's budgets and a step of the render scale in turn, a
// budget's step first, then the threshold of the levels of detail, then how often far shadow
// cascades draw, then the shadow filter, then bloom's base, then ambient occlusion's scale and then
// its removal, then the steps of the sun's contact shadows, then the update interval of far
// characters' poses, then the volumetric fog's slices. Once the render scale is at its floor, the
// budgets' remaining steps come before the threshold's. When the frames have time to spare again,
// it raises them in the reverse order. It never changes a setting that is fixed while a preset
// runs.
//
// A detail step happens only while the scene draws a mesh with levels of detail: each doubles the
// threshold in pixels under which a coarser level draws, up to four times the setting's. A level's
// error is at most the threshold, so two pixels draw much as one does, while far objects lose
// most of their vertices.
//
// A sketch's own systems take part through their budgets, which share one scale from 0 to 1. While
// a budget can go lower, its steps alternate with the render scale's, a budget's step first, so a
// sketch's system scales down before the render scale reaches its floor. Once the render scale is at
// its floor, the budgets' remaining steps come before the detail and shadow steps.
//
// The render scale is a part of the canvas's width and height, in whole thousandths, which the core
// turns into an exact size in pixels. Scene passes draw into that corner of targets the size of the
// canvas, and the final pass scales it up to the canvas, so a new scale makes no GPU object. The
// shadow steps are numbers in a uniform and a schedule, bloom's base and ambient occlusion's
// scale corners of the same targets, and the contact shadows' steps a number in a uniform, so they
// make none either. Ambient occlusion's removal adds or removes its passes, as a scale of 0 does
// through `quality.set`, so the frame waits for their pipelines.
//
// The governor judges the frames in windows of a quarter second. It takes a step down when the
// frames of the last second, on average, missed the line at which the benchmark reports count a
// second as holding the target rate. It takes a step up only after several seconds in which the
// frames kept their rate on average and the GPU finished each within about one frame. After each
// step it waits for the frames of the new setting before it judges again. A step up is on trial for
// a while, and a step down from its setting in that time doubles the wait before the next step up
// into that setting. Each setting keeps its own wait, so the settings settle below the point where
// the frames fall behind instead of swinging across it, while steps up into other settings stay
// quick. A step down is on trial too: when the first second judged after it came clearly slower
// than the frames just before it, or no second could be judged in the time a trial lasts, the
// governor takes the step back and keeps that setting closed for a wait that doubles with each
// failure. On a GPU, a step of the render scale has a wider limit, since fewer pixels never cost it
// much. A step that changes nothing stays. A gap between frames is a pause, and starts the
// windows again, unless a frame was drawing through it: a frame that the GPU or the thread that
// draws held for `GAP_MS` or more counts as a frame of its length and fills the windows it spans,
// so a page that draws a few frames a second is judged like any other. A frame or a window that
// waited on the scene's load, or on a pipeline build that a frame started, is a pause too: the wait
// says nothing of the setting. A run of build pauses lasts a few seconds at most, so a scene that
// keeps building still has a governor. A device that draws on the
// CPU keeps the whole render scale once a step below it failed: its two-step upscale costs about
// what the smaller scene saves (D-237). A shadow step happens only where the scene has a light
// that casts shadows, and only where the step changes what the frame draws: the far cascades
// need a directional light with two cascades or more, and the filter any light that casts shadows.
// The far cascades' step also needs far cascades that follow moving casters: where they keep
// their turns instead, a longer interval would leave moving shadows further behind their
// casters. A bloom step happens only while the sketch has bloom on, above the
// smallest base: it halves the base, and the chain drops its narrowest level, so the glow keeps its
// size. Ambient occlusion's steps happen only while it draws, and only after the render scale, the
// budgets, the detail and shadow steps and bloom's base: its target's scale falls to the lowest
// above none, then it draws none, so a device that still misses its budget gives up the effect's
// whole share last. The contact shadows' step happens only while the main directional light casts
// shadows and their march takes more than the fewest steps: it takes the fewest. The volumetric
// fog's step happens only while it draws: each frame draws half its grid's slices, into the same
// textures.
//
// The frame loop calls it once per frame, and it allocates nothing. The governor judges only a few
// times a second, so the browser may never optimize it. Unoptimized code makes a number object for
// each fraction, for each number it reads from a typed array of floats, and for each whole number
// past 31 bits. So the governor works in small whole numbers alone, in typed arrays of 32-bit
// integers: frame times in whole microseconds, and clock times in whole ms from an origin that the
// frame loop moves forward while the page runs.

import { SHADOW_CASTERS_CASCADE_MASK, SHADOW_CASTERS_TILES } from '../generated/core';
import {
	gpuDelaySumMs,
	RefreshRate,
	RingSums,
	SUM_BUSY_MS,
	SUM_INTERVAL_MS,
	SUM_LONGEST_BUSY_MS,
	SUM_RECORDS,
	sampleGpuTimes,
} from '../shared/metrics';
import * as Role from '../shared/role';
import { HELD_PERCENT } from '../shared/stats';
import { BUDGET_STEPS, FULL_SCALE, SCALE_STEP, thousandths } from './budget';
import type { PresetCheck } from './check';
import type { HeadroomWatch } from './headroom';
import {
	FAR_MISS_PERCENT,
	LOWEST_TIER_SCALE,
	QUALITY_SETTINGS,
	type QualityPreset,
} from './presets';
import { CHECK_MAX_FPS, checkTargetFps, firstScale, ROOM_PERCENT, WINDOW_MS } from './target';

/** The longest interval between two draws of a far shadow cascade, in frames. */
export const LONGEST_FAR_INTERVAL = QUALITY_SETTINGS.farCascadeInterval.values.max;
/** The longest interval between two updates of a far character's pose, in frames. */
export const LONGEST_ANIMATION_INTERVAL = QUALITY_SETTINGS.farAnimationInterval.values.max;
/** The lightest shadow filter that a step takes, in texels on each side. The lowest tier goes lower. */
export const LIGHTEST_FILTER = QUALITY_SETTINGS.shadowFilter.values[1];
/** The fewest samples above none of a soft shadow edge, which the filter's step lowers to. */
export const FEWEST_SOFT_SAMPLES = QUALITY_SETTINGS.softShadowSamples.values[1];
/** The detail steps: each doubles the threshold of the levels of detail. */
export const DETAIL_STEPS = 2;

/** The smallest base of bloom's chain, in texels on the short side, which its step stops above. */
export const SMALLEST_BLOOM_SIZE = QUALITY_SETTINGS.bloomSize.values[0];

/** The smallest scale of ambient occlusion's targets above none, in thousandths of the render size. */
export const LOWEST_AO_SCALE = thousandths(QUALITY_SETTINGS.aoScale.values[1]);

/** The fewest steps above none that a march of contact shadows takes, which their step lowers to. */
export const FEWEST_CONTACT_STEPS = QUALITY_SETTINGS.contactShadowSteps.values[1];

/**
 * The lowest quality tier's render scale floor, in thousandths: a third, below every preset's. The
 * governor enters the tier when the scale has held at its floor through the sustained window and
 * the judged frames still miss (D-382).
 */
const LOWEST_FLOOR = thousandths(LOWEST_TIER_SCALE);

/**
 * The smallest scale of screen-space reflections' grid above none, in thousandths of the render
 * size.
 */
export const LOWEST_SSR_SCALE = thousandths(QUALITY_SETTINGS.ssrScale.values[1]);

/**
 * The governor's steps of the far cascades' interval from `interval` on: each step doubles it, up to
 * the longest interval.
 */
export function farIntervalSteps(interval: number): number {
	let steps = 0;
	for (let value = interval; value < LONGEST_FAR_INTERVAL; value *= 2) steps++;
	return steps;
}

/**
 * The governor's steps of a far character's update interval from `interval` on: each step doubles
 * it, up to the longest interval.
 */
export function animationSteps(interval: number): number {
	let steps = 0;
	for (let value = interval; value < LONGEST_ANIMATION_INTERVAL; value *= 2) steps++;
	return steps;
}

/**
 * The kinds of step, which `maxSteps` counts: the shadow filter takes the lightest filter, bloom's
 * base halves, ambient occlusion takes its lowest scale and then draws none, the contact shadows'
 * march takes the fewest steps, and the volumetric fog draws half its slices. Each kind has a name
 * of its own, so a merge cannot fold two counts into one.
 */
const FILTER_STEPS = 1;
const BLOOM_STEPS = 1;
const OCCLUSION_STEPS = 2;
const CONTACT_STEPS = 1;
const FOG_STEPS = 1;

/** The stretch of frames that a step down judges, in ms: the last second, as the reports count. */
export const DROP_AFTER_MS = 1000;
/** The windows of that stretch. */
const DROP_WINDOWS = DROP_AFTER_MS / WINDOW_MS;
/** How long the frames keep room to spare before the first step up, in ms. */
export const RAISE_AFTER_MS = 5000;
/**
 * How long the judged frames must hold one setting, in ms, before the render scale counts as
 * settled. It is longer than the shortest wait of a step up, so a scale that still climbs has not
 * settled.
 */
export const SETTLED_AFTER_MS = 10_000;
/** The longest wait before a step up, however often steps up into its setting failed, in ms. */
export const LONGEST_RAISE_AFTER_MS = 80_000;
/** How long after a step the governor waits before it judges the frames again, in ms. */
export const SETTLE_MS = 1000;
/**
 * How long a step up is on trial, in ms: a step down from its setting within this time counts as
 * its failure. On the iPad, heat makes a step up that holds the target at first fail 9 to 15
 * seconds later.
 */
export const FAILED_RAISE_MS = 30_000;
/**
 * A step down is on trial too. When the first second judged after it came this percentage of the
 * frame time just before the step or more (`Governor.reference`), the step made the frames slower, and
 * the governor takes it back. A step that changes nothing stays: a step that saves little shows no gain
 * within one second's noise, and the walk down passes through such steps. On CI's software GPU the
 * step below the whole render scale turns on the two-step upscale, and the frames come about seven
 * times slower (D-237).
 */
export const LOWER_LOSS_PERCENT = 110;
/**
 * The percentage that fails a step of the render scale on a GPU. Fewer pixels never cost a GPU
 * much, so frames that came a little slower tell of a heavier view, and a step taken back for one
 * keeps the frames slow for the wait after it. A device that draws on the CPU keeps
 * `LOWER_LOSS_PERCENT`.
 */
export const SCALE_LOSS_PERCENT = 150;
/**
 * How long a step down may last without a judged second, in ms, before it counts as failed. The
 * second that caused the step was judged, so frames that leave no second to judge came slower. A
 * gap of `GAP_MS` between frames starts the windows again, so frames that slow never fill one.
 */
export const LOWER_TRIAL_MS = SETTLE_MS + 3 * DROP_AFTER_MS;
/** The shortest wait before a step down into a level whose step failed, in ms. */
export const FLOOR_AFTER_MS = 10_000;
/** How long after the first frame the governor takes no step, in ms. */
export const GRACE_MS = 2000;
/**
 * A gap between frames this long, as after a pause, starts the windows again, in ms. A gap that a
 * frame filled was no pause: a frame that the GPU or the thread that draws held for this long or
 * more counts as a frame of its length, and fills the windows it spans (D-237). Its busy time is
 * this share of the gap or more.
 */
export const GAP_MS = 500;
/**
 * The longest run of frames that start pipeline builds that the governor takes as a pause, in ms.
 * A frame that starts a build waits on it, which says nothing of the setting. A scene that keeps
 * building, as a compile queue of a minute on a slow phone does, would leave the governor blind
 * through its builds, heat included, so after this time the builds count as play until
 * `BUILD_QUIET_MS` pass with none.
 */
export const BUILD_PAUSE_MS = 3000;
/**
 * A time with no new build that ends a run of build pauses, in ms: two seconds, so the governor
 * judges at least one whole second between them, as a step down needs. Builds that come more
 * often than this, as streamed content with new materials does, add up to one run, which
 * `BUILD_PAUSE_MS` bounds.
 */
export const BUILD_QUIET_MS = 2 * DROP_AFTER_MS;
/** The share of a gap, in percent, that the busiest frame of it must fill to count as a held frame. */
export const HELD_FRAME_PERCENT = 50;
/** A GPU delay of this percentage of the budget or more means that frames queue on the GPU. */
export const QUEUED_PERCENT = 200;
/**
 * A GPU delay within this percentage of the budget means that the GPU finishes each frame within
 * about one. A WebGL2 frame that finishes after the last early check of its fence, at six tenths of
 * the time between submits, shows at the next frame callback, so a lower figure would show no room
 * for such frames there.
 */
export const ROOM_DELAY_PERCENT = 125;
/**
 * The governor's clock moves its origin forward when it reaches this time, in ms: about 6 days, well
 * within the 31 bits of a whole number that the browser keeps without a number object.
 */
export const CLOCK_LIMIT_MS = 2 ** 29;
/**
 * The clock's time after its origin moves, in ms. It is longer than any span that the rules compare,
 * so a time older than the new origin can take the origin's place and every verdict stays the same.
 */
const CLOCK_KEPT_MS = 2 * LONGEST_RAISE_AFTER_MS;
const MS_PER_SECOND = 1000;
const MICROSECONDS_PER_SECOND = 1_000_000;

// The figures of one window of frames, by index in `Governor.window`.
/** The time at the window's end, in whole ms of the governor's clock. */
export const WINDOW_END = 0;
/** The window's frame time: the longer of the mean presented and completed intervals, in µs. */
export const FRAME_US = 1;
/**
 * The mean time from a frame's submit until the GPU finished it, less the report delay, in µs, or 0
 * when none finished: the time that the frame waited for the GPU.
 */
export const GPU_DELAY_US = 2;
/** The frame budget: the interval of the target frame rate, in µs. */
export const BUDGET_US = 3;

// The governor's times, by index in its state, in whole ms of its clock. -1 marks one that has not
// happened.
const ROOM_SINCE = 0;
const JUDGE_FROM = 1;
/** The windows since the room started. */
const ROOM_WINDOWS = 2;
/** Their frame times less the budget, summed, in µs. */
const ROOM_EXCESS_US = 3;
/** The windows judged since the windows started again, up to `DROP_WINDOWS`. */
const RECENT_WINDOWS = 4;
/** The slot in `recent` that the next window takes. */
const RECENT_SLOT = 5;
/** The time of the step down that is still on trial, or -1. */
const LOWERED_AT = 6;
/** The frame time that the step on trial is judged against, in µs (`Governor.reference`). */
const LOWERED_FRAME_US = 7;
/** The mean frame time of the second that the last window completed, in µs, or -1 before one. */
const SECOND_US = 8;
/** 1 when the step down on trial lowered the render scale, 0 otherwise. */
const LOWERED_SCALE_STEP = 9;
/** 1 when the step down on trial entered the lowest quality tier, 0 otherwise. */
const LOWERED_TIER = 10;
/** When the grace after the first frame ends, on the governor's clock. */
const GRACE_UNTIL = 11;
/**
 * The mean frame time of the last second's last two windows, in µs, or -1 before one, with the
 * slower of the two counted at no more than `LAST_HALF_CAP_PERCENT` of the faster.
 */
const LAST_HALF_US = 12;
/** The render scale that the step on trial jumped to the floor from, in thousandths, or 0 for none. */
const JUMPED_FROM = 13;
const STATE_SIZE = 14;

/**
 * The most that the slower of a second's last two windows counts for in its last half, as a
 * percentage of the faster. Two windows of a load differ by less, while one slow window, as a
 * hitch makes, can raise the last half by only a small share, so a step that slows the frames
 * still fails its trial.
 */
const LAST_HALF_CAP_PERCENT = 125;

/**
 * The governor's levels: 0 at the highest scale with the settings as set, and one more for each
 * step down. They cover every scale of the widest range, every step of the budgets and every step
 * past the scale, one count for each kind of step that `maxSteps` sums.
 */
const LEVELS =
	FULL_SCALE / SCALE_STEP +
	1 +
	BUDGET_STEPS +
	DETAIL_STEPS +
	farIntervalSteps(1) +
	animationSteps(1) +
	FILTER_STEPS +
	BLOOM_STEPS +
	OCCLUSION_STEPS +
	CONTACT_STEPS +
	FOG_STEPS;

/**
 * The governor's rules, over windows of frame figures. The frame loop, or a test, fills `window`
 * and calls `judge` once per window. The settings, the scene's shadows and the sketch's budgets set
 * the steps it can take.
 */
export class Governor {
	/** The render scale in thousandths. */
	scale = FULL_SCALE;
	/** The lowest render scale in thousandths. */
	low = FULL_SCALE;
	/** The highest render scale in thousandths. */
	high = FULL_SCALE;
	/** The steps past the render scale that the governor has taken: 0 while the settings apply as set. */
	steps = 0;
	/**
	 * What the threshold of the levels of detail is multiplied by: 1 with the setting as set, then
	 * 2 and 4 after the detail steps.
	 */
	detailFactor = 1;
	/** The steps of the budgets' scale that the governor has taken: 0 at the full scale. */
	budgetLevel = 0;
	/** The far cascades' interval that frames draw with: the setting's, or longer after a step. */
	farInterval = 1;
	/** The shadow filter that frames draw with: the setting's, or the lightest after a step. */
	filter: number = LIGHTEST_FILTER;
	/** The halvings of bloom's base during play: 0 with the setting as set, or 1 after its step. */
	bloomHalvings = 0;
	/**
	 * The scale of ambient occlusion's targets in thousandths of the render size: the setting's, the
	 * lowest above none after the first step, or none after the last.
	 */
	aoScale = 0;
	/** The steps of each march of contact shadows: the setting's, or the fewest after a step. */
	contactSteps = 0;
	/**
	 * The scale of screen-space reflections' grid in thousandths of the render size: the setting's,
	 * or the lowest above none after a step.
	 */
	ssrScale = 0;
	/** The frames between two updates of a far character's pose: the setting's, or longer after a
	 * step. A sketch reads it and gives it to the characters that the camera sees from far.
	 */
	animationInterval: number = LONGEST_ANIMATION_INTERVAL;
	/** The halvings of the volumetric fog's slices: 0 with the setting as set, or 1 after its step. */
	fogHalvings = 0;
	/**
	 * Counts each change of `detailFactor`, `farInterval`, `filter`, `bloomHalvings`, `aoScale`,
	 * `ssrScale`, `contactSteps`, `animationInterval` or `fogHalvings`, so the frame loop applies
	 * them.
	 */
	stepChanges = 0;
	/** False while the governor is off: the scale stays at the highest and the settings as set. */
	on = true;
	/**
	 * True when the device draws on the CPU. Such a device gains little from drawing below the whole
	 * canvas: its upscale costs about as much as the pixels that the scale saves. So a step below the
	 * whole scale that does not pay closes the render scale for the session (D-237).
	 */
	private software = false;
	/** True once a failed step below the whole scale closed the render scale, on a software device. */
	private scaleClosed = false;
	/**
	 * True while the lowest quality tier applies: the render scale's floor has fallen, and the tier's
	 * cuts are on. The governor enters it when the scale has held at the preset's floor through the
	 * sustained window and the judged frames still miss, and leaves it when the frames keep room
	 * through the window that raises a step (D-382).
	 */
	lowest = false;
	/** Counts each change of `lowest`, so the frame loop applies the tier's settings. */
	tierChanges = 0;
	/** The judged windows in which the scale has held at its floor, since it last left. */
	private floorWindows = 0;
	/**
	 * The render scale in thousandths that play first settled at, with no step for
	 * `SETTLED_AFTER_MS` of judged frames, or 0 before it did. The next start can begin there.
	 */
	settledScale = 0;
	/** The judged windows since the last step, while play has not settled. */
	private heldWindows = 0;
	/** True when the frame loop applies the tier's settings, which its entry needs. */
	private tiered = false;
	/** The render scale's range while the tier is off, which its exit gives back, in thousandths. */
	private lowestLow = FULL_SCALE;
	private lowestHigh = FULL_SCALE;
	/** The render scale's range before the pixel floor, in thousandths. */
	private rangeLow = FULL_SCALE;
	private rangeHigh = FULL_SCALE;
	/**
	 * The scale in thousandths at which the scene draws the fewest device pixels per CSS pixel that
	 * the settings allow, or 0 for no such floor.
	 */
	private pixelFloor = 0;
	/** True when the pixel floor also holds in the lowest quality tier. */
	private floorOverTier = true;
	/** The time before which no entry into the tier follows an exit, in whole ms, or -1. */
	private lowestWait = -1;
	/** True when the page started in the tier, which the governor's own switch does not end. */
	pinned = false;
	/** The figures of the window to judge, by the `WINDOW_END` to `BUDGET_US` indices. */
	readonly window = new Int32Array(BUDGET_US + 1);
	private readonly state = new Int32Array(STATE_SIZE);
	/** The frame times of the last `DROP_WINDOWS` windows, then their GPU delays, in µs. */
	private readonly recent = new Int32Array(2 * DROP_WINDOWS);
	/** By level: the time of the step up into it that is still on trial, in whole ms, or -1. */
	private readonly raisedAt = new Int32Array(LEVELS);
	/** By level: how long the frames keep room before a step up into it, in ms. */
	private readonly raiseAfter = new Int32Array(LEVELS);
	/** By level: the time until which no step down goes into it, in whole ms, or -1. */
	private readonly floorUntil = new Int32Array(LEVELS);
	/** By level: how long a failed step down into it keeps it closed, in ms. */
	private readonly floorAfter = new Int32Array(LEVELS);
	/** The settings that the shadow steps start from. */
	private intervalSetting = 1;
	private filterSetting: number = LIGHTEST_FILTER;
	/** True when far cascades draw out of turn to follow moving casters. */
	private followMovers = true;
	/** The cascades of the main directional light's shadows, or 0 for none. */
	private cascades = 0;
	/** True when point or spot lights cast shadows, which the filter's step lightens too. */
	private tiles = false;
	/** The base of bloom's chain that its step halves, and whether bloom is on. */
	private bloomSetting: number = SMALLEST_BLOOM_SIZE;
	private bloom = false;
	/** The scale of ambient occlusion that its step starts from, and whether it is on. */
	private aoSetting = 0;
	private ao = false;
	/** The scale of screen-space reflections that their step starts from, and whether they are on. */
	private ssrSetting = 0;
	private ssr = false;
	/** The volumetric fog's slices that its step halves, and whether it is on. */
	private fogSetting = 0;
	private fog = false;
	/** The steps of contact shadows that their step starts from. */
	private contactSetting = 0;
	/**
	 * The update interval of far characters that its step starts from: the longest interval at
	 * first, so a scene that never gives the governor a shorter one, as one with no animated
	 * characters, has no step to take here.
	 */
	private animationSetting: number = LONGEST_ANIMATION_INTERVAL;
	/** True while the scene draws a mesh with levels of detail, which the detail steps need. */
	private levels = false;
	/** False keeps the level threshold out of the steps, so a model stays whole near the camera. */
	private levelSteps = true;
	/** The steps that the sketch's budgets allow: those to the lowest of their floors. */
	private budgetSteps = 0;

	constructor() {
		this.restart(0);
		this.forgetTrials();
	}

	/**
	 * Sets the range of the render scale, in thousandths, from `low` to `high`, and brings the scale
	 * into it. The scale starts at the highest. A new range gives the levels new settings, so the
	 * governor forgets their trials. In the lowest quality tier, the floor stays at the tier's, and
	 * the range's own floor is what the exit gives back. `ownFloor` says that the sketch set the
	 * floor itself, which then wins over the tier's.
	 */
	setRange(low: number, high: number, ownFloor = false): void {
		let floor = low;
		if (this.lowest) {
			if (low !== LOWEST_FLOOR) this.lowestLow = low;
			if (high !== LOWEST_FLOOR) this.lowestHigh = high;
			if (!ownFloor) floor = Math.min(low, LOWEST_FLOOR);
		}
		this.rangeLow = floor;
		this.rangeHigh = high;
		this.takeNewRange();
	}

	/**
	 * Sets the floor that keeps the scene's device pixels per CSS pixel: a render scale in
	 * thousandths, or 0 for none. It holds up to the highest scale of the range. With `overTier`, it
	 * also holds in the lowest quality tier, and raises the cap that a start in the tier has. Without
	 * it, the tier ignores the floor, as after a lost GPU, which needs the smaller picture.
	 */
	setPixelFloor(floor: number, overTier: boolean): void {
		if (floor === this.pixelFloor && overTier === this.floorOverTier) return;
		this.pixelFloor = floor;
		this.floorOverTier = overTier;
		this.takeNewRange();
	}

	/** Applies the pixel floor to the range, and forgets the trials when the range moved. */
	private takeNewRange(): void {
		const { low, high } = this;
		this.applyRange();
		if (this.low !== low || this.high !== high) {
			this.forgetTrials();
			this.floorWindows = 0;
		}
		if (!this.on) this.scale = this.high;
	}

	/** Works out the range that frames draw in from the pixel floor, and brings the scale into it. */
	private applyRange(): void {
		const { lowest, rangeHigh } = this;
		const floor = lowest && !this.floorOverTier ? 0 : this.pixelFloor;
		// Only the tier's own cap gives way to the floor, so a highest scale that the settings chose stays.
		const tierCap = lowest && rangeHigh === LOWEST_FLOOR;
		this.high = tierCap ? Math.max(rangeHigh, floor) : rangeHigh;
		this.low = Math.min(this.high, Math.max(this.rangeLow, floor));
		this.scale = Math.min(this.high, Math.max(this.low, this.scale));
	}

	/**
	 * Starts in the lowest quality tier, as a page's switch or the chooser asked. `restoreLow` and
	 * `restoreHigh` are the render scale's range that the exit gives back, in thousandths. A page
	 * that started in the tier keeps it while the governor is off. A new start after a GPU loss takes
	 * the tier the same way. Where the governor had entered it already, the trial of that entry ends.
	 */
	startLowest(restoreLow: number, restoreHigh: number): void {
		this.pinned = true;
		if (this.lowest) {
			this.state[LOWERED_AT] = -1;
			this.state[LOWERED_TIER] = 0;
			return;
		}
		this.lowest = true;
		this.lowestLow = restoreLow;
		this.lowestHigh = restoreHigh;
		this.rangeLow = Math.min(this.rangeLow, LOWEST_FLOOR);
		this.applyRange();
		this.tierChanges++;
	}

	/**
	 * Sets the shadow settings that the shadow steps start from, and whether far cascades draw in
	 * every frame while moving casters touch them, which the far cascades' step needs.
	 */
	setShadows(filter: number, interval: number, followMovers: boolean): void {
		this.filterSetting = filter;
		this.intervalSetting = interval;
		this.followMovers = followMovers;
		this.applySteps();
	}

	/**
	 * Sets what casts shadows in the scene: the main directional light's cascades, or 0 when it
	 * casts none, and with `tiles`, point or spot lights. The far cascades' steps need two cascades
	 * or more, and the filter's step any shadows.
	 */
	setCasters(cascades: number, tiles: boolean): void {
		if (cascades === this.cascades && tiles === this.tiles) return;
		this.cascades = cascades;
		this.tiles = tiles;
		this.applySteps();
	}

	/**
	 * Sets the base of bloom's chain that its step halves, in texels on the short side, and whether
	 * the sketch has bloom on, which the step needs.
	 */
	setBloom(on: boolean, size: number): void {
		if (on === this.bloom && size === this.bloomSetting) return;
		this.bloom = on;
		this.bloomSetting = size;
		this.applySteps();
	}

	/**
	 * Sets the scale of ambient occlusion's targets that its steps start from, in thousandths, and
	 * whether the sketch has it on, which the steps need. A setting above the lowest scale above
	 * none gives both steps: to that scale, then to none. The lowest gives the step to none alone.
	 */
	setAo(on: boolean, scale: number): void {
		if (on === this.ao && scale === this.aoSetting) return;
		this.ao = on;
		this.aoSetting = scale;
		this.applySteps();
	}

	/** Sets the steps of each march of contact shadows that their step starts from. */
	setContact(steps: number): void {
		if (steps === this.contactSetting) return;
		this.contactSetting = steps;
		this.applySteps();
	}

	/**
	 * Sets the scale of screen-space reflections' grid that their step starts from, in thousandths,
	 * and whether the sketch has them on, which the step needs.
	 */
	setSsr(on: boolean, scale: number): void {
		if (on === this.ssr && scale === this.ssrSetting) return;
		this.ssr = on;
		this.ssrSetting = scale;
		this.applySteps();
	}

	/**
	 * Sets the frames between two updates of a far character's pose that the step starts from. A
	 * sketch reads the result and gives it to its far characters.
	 */
	setAnimation(interval: number): void {
		if (interval === this.animationSetting) return;
		this.animationSetting = interval;
		this.applySteps();
	}

	/**
	 * Sets the volumetric fog's slices that its step halves, and whether the sketch has it on, which
	 * the step needs.
	 */
	setFog(on: boolean, slices: number): void {
		if (on === this.fog && slices === this.fogSetting) return;
		this.fog = on;
		this.fogSetting = slices;
		this.applySteps();
	}

	/**
	 * Sets whether the scene draws a mesh with levels of detail, and the threshold of the levels is
	 * above 0, which the detail steps need.
	 */
	setLevels(on: boolean): void {
		if (on === this.levels) return;
		this.levels = on;
		this.applySteps();
	}

	/**
	 * Sets the steps of the budgets' scale that the sketch's budgets allow, 0 for none, and keeps the
	 * steps taken within them.
	 */
	setBudgetSteps(steps: number): void {
		this.budgetSteps = steps;
		this.budgetLevel = Math.min(this.budgetLevel, steps);
	}

	/**
	 * Turns the governor on or off. Off, the scale goes to the highest, the budgets to the full scale,
	 * and the settings apply as set. Off also ends a tier that the governor entered; a tier that the
	 * page started stays as the page set it.
	 */
	setOn(on: boolean): void {
		this.on = on;
		if (on) return;
		this.heldWindows = 0;
		this.state[LOWERED_AT] = -1;
		this.state[LOWERED_TIER] = 0;
		this.budgetLevel = 0;
		this.steps = 0;
		if (this.lowest && !this.pinned) this.leaveLowest();
		this.scale = this.high;
		this.applySteps();
	}

	/**
	 * Starts the render scale at `share` of the highest scale, on a whole step below it and within
	 * the range, as a calibration's GPU time asks (`firstScale`). A device that draws on the CPU
	 * keeps the whole scale, where its frames cost least (D-237).
	 */
	startScale(share: number): void {
		const below = Math.ceil((this.high * (1 - share)) / SCALE_STEP) * SCALE_STEP;
		this.startAt(this.high - below);
	}

	/**
	 * Starts the render scale at `scale`, in thousandths, within the range, such as the one that an
	 * earlier start settled at. Play then settles anew. A device that draws on the CPU keeps the
	 * whole scale, as in `startScale`.
	 */
	startAt(scale: number): void {
		if (this.software) return;
		this.scale = Math.min(this.high, Math.max(this.low, scale));
		this.settledScale = 0;
		this.heldWindows = 0;
	}

	/**
	 * Says whether the device draws on the CPU, which its reported name tells (D-174, D-237). A
	 * software device whose first step below the whole render scale did not pay keeps the whole
	 * scale: its two-step upscale costs about what the smaller scene saves, so every step down into
	 * it would lose the frames that the trial then has to watch.
	 */
	setSoftware(software: boolean): void {
		if (software === this.software) return;
		this.software = software;
		this.scaleClosed = false;
	}

	/**
	 * Sets whether the lowest quality tier may enter. Its cuts reach the sketch's settings, and the
	 * frame loop applies the engine's own shadow and bloom gates, so only a frame loop that applies
	 * them turns it on.
	 */
	setLowestTier(on: boolean): void {
		this.tiered = on;
	}

	/**
	 * The steps past the render scale that the scene's levels of detail, shadows, bloom, ambient
	 * occlusion's scale and removal, screen-space reflections, contact shadows, the far characters'
	 * update interval, the volumetric fog's slices and the settings allow.
	 */
	get maxSteps(): number {
		return (
			this.detailSteps() +
			this.intervalSteps() +
			this.filterSteps() +
			this.bloomSteps() +
			this.aoSteps() +
			this.ssrSteps() +
			this.contactStepCount() +
			this.animationStepCount() +
			this.fogSteps()
		);
	}

	/**
	 * Starts the grace after the first frame, which ends at `until`, a time in whole ms: no step
	 * before it, and no held frame that began in it counts toward one.
	 */
	startGrace(until: number): void {
		this.state[GRACE_UNTIL] = until;
		this.restart(until);
	}

	/**
	 * Forgets the frames before `from`, a time in whole ms: no step before it, and no window over or
	 * under the budget yet. The frame loop calls it after a pause and while the scene loads or builds
	 * pipelines, and through `startGrace` at the first frame. It never moves the first judgement
	 * earlier: a stall within the grace or the wait after a step leaves the rest of it.
	 */
	restart(from: number): void {
		const { state } = this;
		state[ROOM_SINCE] = -1;
		state[JUDGE_FROM] = Math.max(from, state[JUDGE_FROM] as number);
		state[RECENT_WINDOWS] = 0;
		state[SECOND_US] = -1;
		state[LAST_HALF_US] = -1;
	}

	/**
	 * A gap of `GAP_MS` or more between frames at `now`, a time in whole ms. `heldUs` is the length
	 * of the frame behind the gap, in µs, when a frame was drawing through it, or 0 for a pause.
	 * `budgetUs` is the frame budget, which a held frame's windows are judged by.
	 *
	 * A pause starts the windows again. A step down still on trial that has had no judged second for
	 * `LOWER_TRIAL_MS` fails here, since its frames came too slowly to fill a window. A pause in play
	 * during the trial fails it too; the floor's first wait is short, so the governor tries the step
	 * again soon.
	 *
	 * A held frame counts as a frame of its length. It fills the windows it spans, so one 3 s frame
	 * makes a whole second of windows that missed, and a page that draws a few frames a second is
	 * judged like any other (D-237). A held frame that began in the grace after the first frame
	 * belongs to the grace, as a window there does, and starts the windows again. The start's frames
	 * wait on its loads and pipelines, so they say nothing of the setting, and a step taken from one
	 * would go on trial against a second that was slow already. The first held frame after a step
	 * is judged, though it began in the settle time: on a page whose frames take seconds, it gives
	 * the trial's verdict within the trial's bound.
	 *
	 * `built` says that a load or a pipeline build held the frame. The entry of the lowest tier can
	 * ask for new pipelines, which a slow device builds for longer than the trial's bound, so the
	 * tier's trial then starts at the first frame that draws with them.
	 */
	gap(now: number, heldUs = 0, budgetUs = 0, built = false): void {
		const { state } = this;
		const lowered = state[LOWERED_AT] as number;
		const tier = (state[LOWERED_TIER] as number) !== 0;
		if (this.on && lowered >= 0) {
			// A step down is on trial. A held frame that came clearly slower than the frames before
			// the step fails the trial at once, and no further step follows from it.
			if (heldUs > 0) {
				if (this.lostFrames(heldUs)) {
					if (tier) this.undoLowest(now);
					else this.undoLower(now);
					return;
				}
			} else if (built && tier) {
				state[LOWERED_AT] = now;
			} else if (now - lowered > LOWER_TRIAL_MS) {
				if (tier) this.undoLowest(now);
				else this.undoLower(now);
				return;
			}
		}
		const began = now - Math.round(heldUs / 1000);
		if (heldUs > 0 && budgetUs > 0 && began >= (state[GRACE_UNTIL] as number))
			this.fillWindows(now, heldUs, budgetUs);
		else this.restart(now);
	}

	/**
	 * Judges a held frame of `heldUs` µs as the windows it spans, up to the second that a step
	 * judges. A step restarts the windows, so the rest of a long frame is left to the new setting.
	 */
	private fillWindows(now: number, heldUs: number, budgetUs: number): void {
		const { window } = this;
		const spans = Math.min(DROP_WINDOWS, Math.max(1, Math.ceil(heldUs / (WINDOW_MS * 1000))));
		window[WINDOW_END] = now;
		window[FRAME_US] = heldUs;
		window[GPU_DELAY_US] = heldUs;
		window[BUDGET_US] = budgetUs;
		for (let k = 0; k < spans && this.on; k++) this.judge();
	}

	/**
	 * Moves the clock's origin `by` ms forward: each time that the governor holds moves back by as
	 * much. A time from before the new origin takes the origin's place, which the frame loop keeps
	 * longer ago than any span that the rules compare.
	 */
	moveOrigin(by: number): void {
		const { state, raisedAt, floorUntil } = this;
		state[ROOM_SINCE] = earlier(state[ROOM_SINCE] as number, by);
		state[JUDGE_FROM] = earlier(state[JUDGE_FROM] as number, by);
		state[LOWERED_AT] = earlier(state[LOWERED_AT] as number, by);
		state[GRACE_UNTIL] = earlier(state[GRACE_UNTIL] as number, by);
		this.lowestWait = earlier(this.lowestWait, by);
		for (let level = 0; level < LEVELS; level++) {
			raisedAt[level] = earlier(raisedAt[level] as number, by);
			floorUntil[level] = earlier(floorUntil[level] as number, by);
		}
	}

	/** Judges the window in `window`, and takes one step when the rules say so. */
	judge(): void {
		const { window, state } = this;
		const now = window[WINDOW_END] as number;
		if (!this.on || now < (state[JUDGE_FROM] as number)) return;
		const budget = window[BUDGET_US] as number;
		const frame = window[FRAME_US] as number;
		const delay = window[GPU_DELAY_US] as number;
		// The window joins the last second before the trial reads that second: a held frame fills
		// the windows it spans, and the last of them completes the second that judges a trial.
		const missed = this.missed(frame, delay, budget);
		const tier = (state[LOWERED_TIER] as number) !== 0;
		const tried = (state[LOWERED_AT] as number) >= 0;
		if (this.lowerFailed(now)) {
			if (tier) this.undoLowest(now);
			else this.undoLower(now);
			return;
		}
		this.followFloor();
		this.followScale();
		if (missed) {
			// A step down that held, and frames that still miss, make two judged seconds in a row: a
			// miss that lasts. Only such a miss may take the render scale down by more than one step.
			// In the lowest tier one second is enough: the tier says that the device misses by far,
			// and a small step there saves less than a moving camera changes the frame time.
			const far = tried && this.scaleMisses(this.lowest ? this.low : LOWEST_FLOOR, budget);
			if (this.lowestReady(now, far)) this.enterLowest(now, far);
			else this.lower(now, (tried || this.lowest) && this.scaleMisses(this.low, budget));
			return;
		}
		const calm = delay * 100 <= budget * ROOM_DELAY_PERCENT;
		if (!calm) {
			state[ROOM_SINCE] = -1;
			return;
		}
		if ((state[ROOM_SINCE] as number) < 0) this.startRoom(now);
		const windows = (state[ROOM_WINDOWS] as number) + 1;
		const excess = (state[ROOM_EXCESS_US] as number) + frame - budget;
		state[ROOM_WINDOWS] = windows;
		state[ROOM_EXCESS_US] = excess;
		const wait = this.raiseAfter[Math.max(0, this.level() - 1)] as number;
		if (now - (state[ROOM_SINCE] as number) < wait) return;
		if (excess * 100 <= windows * budget * (ROOM_PERCENT - 100)) {
			if (this.lowest) this.exitLowest(now);
			else this.raise(now);
		} else {
			// The frames ran a little long over the wait: it starts again, so that frames which
			// have room later are judged on their own.
			this.startRoom(now);
			state[ROOM_WINDOWS] = 1;
			state[ROOM_EXCESS_US] = frame - budget;
		}
	}

	/**
	 * Counts the judged windows in which the scale held at its floor, which the tier's entry waits
	 * on, and starts again while the scale is above it. No window that the governor does not judge,
	 * as while the scene loads, counts.
	 */
	private followFloor(): void {
		if (this.scale > this.low) this.floorWindows = 0;
		else this.floorWindows++;
	}

	/**
	 * Counts the judged windows since the last step, and notes the first scale at which play
	 * settles. The lowest tier's scale is not the preset's, so none settles there.
	 */
	private followScale(): void {
		if (this.settledScale !== 0 || this.lowest) return;
		this.heldWindows++;
		if (this.heldWindows * WINDOW_MS >= SETTLED_AFTER_MS) this.settledScale = this.scale;
	}

	/**
	 * True when the lowest quality tier can enter: the scale has held at its floor through the
	 * sustained window that a step up waits, the frames still miss, no exit's cooldown is running,
	 * and no failed entry has closed the tier for a wait. The floor must be below the whole render
	 * size: where the preset already draws the whole canvas, the tier's drop to a third is a cliff
	 * that a transient miss can trigger, and the picture changes while the preset name stays the
	 * same (D-472). Where `far` says that even the tier's scale would miss, the sustained window
	 * could show nothing new, so the tier enters at once.
	 */
	private lowestReady(now: number, far: boolean): boolean {
		return (
			this.tiered &&
			!this.lowest &&
			this.low < FULL_SCALE &&
			this.scale <= this.low &&
			(far || this.floorWindows * WINDOW_MS >= RAISE_AFTER_MS) &&
			now >= this.lowestWait &&
			(this.floorUntil[this.level()] as number) <= now
		);
	}

	/**
	 * True when the frames of the last second missed the target by far, and would still miss it at
	 * the render scale `scale`, in thousandths, with all of their time in the pixels, which the scale
	 * squared counts. The rest of a frame's time stays at any scale, so the frames there come no
	 * faster than this. Never on a software device, whose steps of the scale can cost more than they
	 * save (`setSoftware`).
	 */
	private scaleMisses(scale: number, budget: number): boolean {
		const frame = this.state[SECOND_US] as number;
		if (this.software || scale >= this.scale || frame * 100 < budget * FAR_MISS_PERCENT)
			return false;
		const share = Math.ceil((scale * 100) / this.scale);
		const pixels = Math.ceil((share * share) / 100);
		return Math.round(frame / 100) * pixels > Math.round((budget * 100) / HELD_PERCENT);
	}

	/**
	 * Enters the lowest quality tier: its floor falls, and its cuts reach the sketch's settings and
	 * the engine's own shadow and bloom gates. Where `far` says that even the tier's scale would
	 * miss, the scale goes to the tier's floor with the entry. The entry goes on trial as a step down
	 * does, so frames that the cuts slow take the tier back and close it for a wait that doubles with
	 * each failure.
	 */
	private enterLowest(now: number, far: boolean): void {
		const { state } = this;
		this.lowest = true;
		this.lowestLow = this.rangeLow;
		this.lowestHigh = this.rangeHigh;
		this.rangeLow = Math.min(this.rangeLow, LOWEST_FLOOR);
		this.applyRange();
		if (far) this.scale = this.low;
		this.floorWindows = 0;
		this.tierChanges++;
		state[LOWERED_AT] = now;
		state[LOWERED_FRAME_US] = this.reference(false);
		state[LOWERED_SCALE_STEP] = 0;
		state[JUMPED_FROM] = 0;
		state[LOWERED_TIER] = 1;
		this.settle(true, now);
	}

	/**
	 * Leaves the lowest quality tier once the frames have kept room through the window that raises
	 * a step. The exit gives back the scale's range, raises the scale to its floor at once, and
	 * waits the same window before the tier can enter again, so a device cannot flap.
	 */
	private exitLowest(now: number): void {
		const { state } = this;
		this.lowest = false;
		this.pinned = false;
		this.rangeLow = this.lowestLow;
		this.rangeHigh = this.lowestHigh;
		this.applyRange();
		this.lowestWait = now + RAISE_AFTER_MS;
		this.floorWindows = 0;
		state[LOWERED_TIER] = 0;
		this.raisedAt[this.level()] = now;
		this.tierChanges++;
		this.settle(true, now);
	}

	/**
	 * Takes back a tier that slowed the frames, and keeps the governor from entering it again at
	 * this level until a wait has passed. That wait doubles with each failed entry, as a failed
	 * step down's does.
	 */
	private undoLowest(now: number): void {
		const level = this.level();
		const { floorUntil, floorAfter, state } = this;
		const wait = floorAfter[level] as number;
		floorUntil[level] = now + wait;
		floorAfter[level] = Math.min(LONGEST_RAISE_AFTER_MS, wait * 2);
		this.lowest = false;
		this.pinned = false;
		this.rangeLow = this.lowestLow;
		this.rangeHigh = this.lowestHigh;
		this.applyRange();
		this.lowestWait = now + RAISE_AFTER_MS;
		this.floorWindows = 0;
		state[LOWERED_AT] = -1;
		state[LOWERED_TIER] = 0;
		this.tierChanges++;
		this.settle(true, now);
	}

	/** Leaves the tier for a sketch that keeps it out, and ends the trial of an entry. */
	leaveForSketch(): void {
		if (!this.lowest) return;
		this.state[LOWERED_AT] = -1;
		this.state[LOWERED_TIER] = 0;
		this.leaveLowest();
	}

	/**
	 * Draws at the highest render scale of the range at once. A wider range alone keeps the scale,
	 * which then rises only as the frames have room.
	 */
	takeHighest(): void {
		this.scale = this.high;
	}

	/** Leaves the tier without a trial, as turning the governor off does: no wait follows. */
	private leaveLowest(): void {
		this.lowest = false;
		this.pinned = false;
		this.rangeLow = this.lowestLow;
		this.rangeHigh = this.lowestHigh;
		this.applyRange();
		this.floorWindows = 0;
		this.tierChanges++;
	}

	/**
	 * Adds a window to the last second's, and tells whether that second missed the target. It
	 * missed when its frames, on average, came slower than the benchmark reports' line for a second
	 * that holds the target rate, and no window of it had room. A lower setting does not help a
	 * short stall amid frames at the target rate, so such a stall alone takes no step. The second
	 * missed too when every window of it queued on the GPU. Only a whole second of windows since the
	 * windows started again can miss.
	 */
	private missed(frame: number, delay: number, budget: number): boolean {
		const { state, recent } = this;
		const slot = state[RECENT_SLOT] as number;
		recent[slot] = frame;
		recent[DROP_WINDOWS + slot] = delay;
		state[RECENT_SLOT] = (slot + 1) % DROP_WINDOWS;
		const windows = Math.min(DROP_WINDOWS, (state[RECENT_WINDOWS] as number) + 1);
		state[RECENT_WINDOWS] = windows;
		if (windows < DROP_WINDOWS) return false;
		let frames = 0;
		let fastest = recent[0] as number;
		let leastDelay = recent[DROP_WINDOWS] as number;
		for (let k = 0; k < DROP_WINDOWS; k++) {
			const time = recent[k] as number;
			frames += time;
			fastest = Math.min(fastest, time);
			leastDelay = Math.min(leastDelay, recent[DROP_WINDOWS + k] as number);
		}
		state[SECOND_US] = Math.round(frames / DROP_WINDOWS);
		const newest = recent[slot] as number;
		const before = recent[(slot + DROP_WINDOWS - 1) % DROP_WINDOWS] as number;
		const faster = Math.min(newest, before);
		const slower = Math.min(Math.max(newest, before), (faster * LAST_HALF_CAP_PERCENT) / 100);
		state[LAST_HALF_US] = Math.round((faster + slower) / 2);
		// The rate holds the target while it is at least the held share of it, so the mean frame
		// time misses it once it is longer than the budget over that share.
		const slow =
			frames * HELD_PERCENT > DROP_WINDOWS * budget * 100 && fastest * 100 > budget * ROOM_PERCENT;
		return slow || leastDelay * 100 >= budget * QUEUED_PERCENT;
	}

	/** Starts the room's stretch at the window that ends at `now`, with no window summed yet. */
	private startRoom(now: number): void {
		const { state } = this;
		state[ROOM_SINCE] = now - WINDOW_MS;
		state[ROOM_WINDOWS] = 0;
		state[ROOM_EXCESS_US] = 0;
	}

	/**
	 * One step down: the budgets and the render scale in turn, a budget's step first, while the
	 * scale is above the lowest; then the budgets' remaining steps, then the detail, shadow, bloom,
	 * ambient occlusion's scale and removal, contact shadow and far-character interval steps. When
	 * it leaves a level whose step up is still on trial, the next step up into that level waits twice
	 * as long as that one did. Otherwise the level held, and the frames got heavier, so its wait
	 * starts again from its shortest. A level that a failed step down closed takes no step until its
	 * wait has passed. The step goes on trial (`lowerFailed`).
	 *
	 * With `far`, even the lowest scale would miss, so the scale goes there in one step: a page of
	 * one frame a second would otherwise draw every scale between for two seconds or more, each of
	 * which must miss too. A floor that a failed step closed is walked to as before.
	 */
	private lower(now: number, far: boolean): void {
		const left = this.level();
		const { budgetLevel, state } = this;
		const scale = this.scale;
		let moved = true;
		state[JUMPED_FROM] = 0;
		if (far && !this.scaleClosed && this.jump(now)) state[JUMPED_FROM] = scale;
		else if ((this.floorUntil[Math.min(LEVELS - 1, left + 1)] as number) > now) moved = false;
		else if (
			budgetLevel < this.budgetSteps &&
			(budgetLevel <= this.scaleSteps() || this.scale <= this.low || this.scaleClosed)
		)
			this.budgetLevel = budgetLevel + 1;
		else if (this.scale > this.low && !this.scaleClosed)
			this.scale = Math.max(this.low, this.scale - SCALE_STEP);
		else if (this.steps < this.maxSteps) this.moveSteps(1);
		else moved = false;
		if (moved) {
			const { raisedAt, raiseAfter } = this;
			const raised = raisedAt[left] as number;
			raiseAfter[left] =
				raised >= 0 && now - raised <= FAILED_RAISE_MS
					? Math.min(LONGEST_RAISE_AFTER_MS, (raiseAfter[left] as number) * 2)
					: RAISE_AFTER_MS;
			raisedAt[left] = -1;
			state[LOWERED_AT] = now;
			state[LOWERED_FRAME_US] = this.reference(this.scale < scale);
			state[LOWERED_SCALE_STEP] = this.scale < scale ? 1 : 0;
			state[LOWERED_TIER] = 0;
		}
		this.settle(moved, now);
	}

	/** Takes the scale to its floor, and tells whether no failed step had closed that level. */
	private jump(now: number): boolean {
		const { scale } = this;
		this.scale = this.low;
		if ((this.floorUntil[this.level()] as number) <= now) return true;
		this.scale = scale;
		return false;
	}

	/**
	 * The frame time that a step taken from the last second goes on trial against, in µs, or -1
	 * before one: the slower of that second's mean and its last half (`LAST_HALF_US`). Frames that
	 * grew heavier during the second, as when a load starts, fill its last half, and the whole
	 * second's mean would understate them, so the trial would read the load as the step's cost.
	 * A step of the render scale on a software device takes the faster of the two instead: the
	 * scale closes for the page's life after its first failed step there, so a costly step that
	 * passed would stay, while a step that pays and fails only keeps the whole scale.
	 */
	private reference(scaleStep: boolean): number {
		const { state } = this;
		const second = state[SECOND_US] as number;
		const lastHalf = state[LAST_HALF_US] as number;
		return this.software && scaleStep ? Math.min(second, lastHalf) : Math.max(second, lastHalf);
	}

	/**
	 * True when frames of `frameUs` came so much slower than those before the step on trial that the
	 * step failed: `SCALE_LOSS_PERCENT` for a step of the render scale on a GPU, and
	 * `LOWER_LOSS_PERCENT` for any other.
	 */
	private lostFrames(frameUs: number): boolean {
		const { state } = this;
		const scaleStep = (state[LOWERED_SCALE_STEP] as number) !== 0;
		const percent = scaleStep && !this.software ? SCALE_LOSS_PERCENT : LOWER_LOSS_PERCENT;
		return frameUs * 100 >= (state[LOWERED_FRAME_US] as number) * percent;
	}

	/**
	 * Ends the trial of the last step down once a second has been judged since it, and tells whether
	 * the step failed: its frames came too much slower than just before it (`lostFrames`), or no
	 * second was judged within `LOWER_TRIAL_MS`. A step that held is kept, and the level it went to
	 * opens again at the shortest wait.
	 */
	private lowerFailed(now: number): boolean {
		const { state } = this;
		const lowered = state[LOWERED_AT] as number;
		if (lowered < 0) return false;
		const second = state[SECOND_US] as number;
		if (second < 0) return now - lowered > LOWER_TRIAL_MS;
		state[LOWERED_AT] = -1;
		state[LOWERED_TIER] = 0;
		if (this.lostFrames(second)) return true;
		const level = this.level();
		this.floorUntil[level] = -1;
		this.floorAfter[level] = FLOOR_AFTER_MS;
		return false;
	}

	/**
	 * Takes back the step down on trial, and keeps the governor from stepping into its level again
	 * until a wait has passed. The wait doubles with each failed step into that level, up to the
	 * longest wait of a step up. On a software device, a failed step below the whole render scale
	 * closes the render scale for the session (D-237).
	 */
	private undoLower(now: number): void {
		const level = this.level();
		const { floorUntil, floorAfter, state } = this;
		if (this.software && (state[LOWERED_SCALE_STEP] as number) !== 0) this.scaleClosed = true;
		const wait = floorAfter[level] as number;
		floorUntil[level] = now + wait;
		floorAfter[level] = Math.min(LONGEST_RAISE_AFTER_MS, wait * 2);
		state[LOWERED_AT] = -1;
		state[LOWERED_TIER] = 0;
		const jumped = state[JUMPED_FROM] as number;
		if (jumped > 0) this.scale = Math.min(this.high, Math.max(this.low, jumped));
		else this.stepUp();
		this.settle(true, now);
	}

	/**
	 * One step up, in the reverse order of the steps down: the ambient occlusion's removal and then
	 * its scale, bloom, shadow and detail steps back first, then the budgets' steps past the
	 * scale's, then the render scale and the budgets in turn, so the budgets' last step comes back
	 * last.
	 */
	private raise(now: number): void {
		const moved = this.stepUp();
		if (moved) this.raisedAt[this.level()] = now;
		this.settle(moved, now);
	}

	/** Moves one step up, and tells whether there was one to take. */
	private stepUp(): boolean {
		if (this.steps > 0) this.moveSteps(-1);
		else if (this.budgetLevel > this.scaleSteps()) this.budgetLevel--;
		else if (this.scale < this.high) this.scale = Math.min(this.high, this.scale + SCALE_STEP);
		else return false;
		return true;
	}

	/** True while every setting of the preset applies: no step taken, and no tier entered. */
	get full(): boolean {
		return !this.lowest && this.level() === 0;
	}

	/** The level that the frames draw at: the scale's steps, the budgets' and the steps past the scale. */
	private level(): number {
		return Math.min(LEVELS - 1, this.scaleSteps() + this.budgetLevel + this.steps);
	}

	/** The render scale's steps below the highest, rounded up. */
	private scaleSteps(): number {
		const below = this.high - this.scale;
		const rest = below % SCALE_STEP;
		return (below - rest) / SCALE_STEP + (rest > 0 ? 1 : 0);
	}

	/** Forgets every level's trial: no step up on trial, and the shortest wait before each. */
	private forgetTrials(): void {
		this.heldWindows = 0;
		this.raisedAt.fill(-1);
		this.raiseAfter.fill(RAISE_AFTER_MS);
		this.floorUntil.fill(-1);
		this.floorAfter.fill(FLOOR_AFTER_MS);
		this.state[LOWERED_AT] = -1;
		this.state[LOWERED_SCALE_STEP] = 0;
		this.state[LOWERED_TIER] = 0;
	}

	/**
	 * After a step, waits for the frames of the new setting. At the end of the steps the settings
	 * stay, and the windows start again, so the frames are judged afresh.
	 */
	private settle(moved: boolean, now: number): void {
		if (moved) this.heldWindows = 0;
		this.restart(moved ? now + SETTLE_MS : now);
	}

	private moveSteps(by: number): void {
		this.steps += by;
		this.applySteps();
	}

	/** The detail steps while the scene draws a mesh with levels of detail and the scene allows them. */
	private detailSteps(): number {
		return this.levels && this.levelSteps ? DETAIL_STEPS : 0;
	}

	/** Allows or holds the level threshold's steps, and keeps the steps taken within them. */
	setLevelSteps(on: boolean): void {
		if (on === this.levelSteps) return;
		this.levelSteps = on;
		this.applySteps();
	}

	/**
	 * The far cascades' steps: none without far cascades, and none while far cascades keep their
	 * turns around moving casters.
	 */
	private intervalSteps(): number {
		return this.cascades > 1 && this.followMovers ? farIntervalSteps(this.intervalSetting) : 0;
	}

	/** The filter's step: one where shadows filter with more than the lightest filter. */
	private filterSteps(): number {
		return (this.cascades > 0 || this.tiles) && this.filterSetting > LIGHTEST_FILTER ? 1 : 0;
	}

	/** Bloom's step while it is on above the smallest base: it halves the base. */
	private bloomSteps(): number {
		return this.bloom && this.bloomSetting > SMALLEST_BLOOM_SIZE ? 1 : 0;
	}

	/**
	 * Ambient occlusion's steps while it draws: to the lowest scale above none, then to none. It
	 * draws at the lowest already, so only the step to none remains.
	 */
	private aoSteps(): number {
		if (!this.ao || this.aoSetting <= 0) return 0;
		return this.aoSetting > LOWEST_AO_SCALE ? OCCLUSION_STEPS : 1;
	}

	/** Screen-space reflections' step while they draw above the lowest scale: to the lowest. */
	private ssrSteps(): number {
		return this.ssr && this.ssrSetting > LOWEST_SSR_SCALE ? 1 : 0;
	}

	/** The volumetric fog's step while it draws: it halves the slices that each frame draws. */
	private fogSteps(): number {
		return this.fog && this.fogSetting > 0 ? 1 : 0;
	}

	/**
	 * The contact shadows' step while the main directional light casts shadows and their march
	 * takes more than the fewest steps: to the fewest.
	 */
	private contactStepCount(): number {
		return this.cascades > 0 && this.contactSetting > FEWEST_CONTACT_STEPS ? 1 : 0;
	}

	/**
	 * The far characters' interval steps: each doubles the setting, from it up to the longest
	 * interval. A crowd that never uses the setting still carries the steps, which the frame loop
	 * applies to nothing.
	 */
	private animationStepCount(): number {
		return animationSteps(this.animationSetting);
	}

	/**
	 * Brings the steps within what the settings and the scene allow, and works out the settings
	 * that frames draw with: the threshold of the levels of detail doubles with each of its steps,
	 * then the far cascades' interval doubles with each of its steps, the filter takes the lightest
	 * after them, then bloom's base halves, then ambient occlusion takes its lowest scale and then
	 * draws none, then screen-space reflections take theirs, then contact shadows take their fewest
	 * steps, then the far characters' update interval doubles with each of its steps, and last the
	 * volumetric fog draws half its slices.
	 */
	private applySteps(): void {
		const detailSteps = this.detailSteps();
		const intervalSteps = this.intervalSteps();
		const shadowSteps = detailSteps + intervalSteps + this.filterSteps();
		const bloomSteps = this.bloomSteps();
		const aoSteps = this.aoSteps();
		const ssrSteps = this.ssrSteps();
		const before = shadowSteps + bloomSteps + aoSteps + ssrSteps;
		const contactStepCount = this.contactStepCount();
		const animationStepCount = this.animationStepCount();
		this.steps = Math.min(
			this.steps,
			before + contactStepCount + animationStepCount + this.fogSteps(),
		);
		const detailFactor = 1 << Math.min(this.steps, detailSteps);
		const shadowStepsTaken = Math.max(0, this.steps - detailSteps);
		const doublings = Math.min(shadowStepsTaken, intervalSteps);
		const farInterval = Math.min(LONGEST_FAR_INTERVAL, this.intervalSetting << doublings);
		// The lowest tier's own lookup is lighter still, so a later step never raises it.
		const filter =
			shadowStepsTaken > intervalSteps
				? Math.min(LIGHTEST_FILTER, this.filterSetting)
				: this.filterSetting;
		const bloomHalvings = Math.min(bloomSteps, Math.max(0, this.steps - shadowSteps));
		// Ambient occlusion's steps run in order: the first takes its target to the lowest scale
		// above none, and the last draws none.
		const aoTaken = Math.min(aoSteps, Math.max(0, this.steps - shadowSteps - bloomSteps));
		let aoScale = this.aoSetting;
		if (aoSteps > 0) {
			if (aoTaken >= aoSteps) aoScale = 0;
			else if (aoTaken > 0) aoScale = LOWEST_AO_SCALE;
		}
		const ssrScale =
			ssrSteps > 0 && this.steps > shadowSteps + bloomSteps + aoSteps
				? LOWEST_SSR_SCALE
				: this.ssrSetting;
		const contactSteps = this.steps > before ? FEWEST_CONTACT_STEPS : this.contactSetting;
		const animationTaken = Math.max(0, this.steps - before - contactStepCount);
		const animationInterval = Math.min(
			LONGEST_ANIMATION_INTERVAL,
			this.animationSetting << animationTaken,
		);
		const fogHalvings = this.steps > before + contactStepCount + animationStepCount ? 1 : 0;
		if (
			detailFactor === this.detailFactor &&
			farInterval === this.farInterval &&
			filter === this.filter &&
			bloomHalvings === this.bloomHalvings &&
			aoScale === this.aoScale &&
			ssrScale === this.ssrScale &&
			contactSteps === this.contactSteps &&
			animationInterval === this.animationInterval &&
			fogHalvings === this.fogHalvings
		)
			return;
		this.detailFactor = detailFactor;
		this.farInterval = farInterval;
		this.filter = filter;
		this.bloomHalvings = bloomHalvings;
		this.aoScale = aoScale;
		this.ssrScale = ssrScale;
		this.contactSteps = contactSteps;
		this.animationInterval = animationInterval;
		this.fogHalvings = fogHalvings;
		this.stepChanges++;
	}
}

/** What the governor reads from the scene, once per window of frames. */
export interface GovernorScene {
	/**
	 * What casts shadows: the main directional light's cascades in the bits of
	 * `SHADOW_CASTERS_CASCADE_MASK`, and `SHADOW_CASTERS_TILES` when point or spot lights do.
	 */
	shadowCasters(): number;
	/** True while some mesh has levels of detail, which the detail steps need. */
	hasLevels(): boolean;
	/** True while the scene loads, as when textures wait to upload: the governor takes no step. */
	loading(): boolean;
	/** The pipelines that the thread that draws has started to build, counting up. */
	pipelinesStarted(): number;
	/**
	 * True while a pipeline build runs. The watch for lasting headroom starts its stretch again
	 * then, since frames whose draws wait on the build can be light; the governor still judges.
	 */
	pipelinesBuilding(): boolean;
}

/**
 * The governor in the frame loop: it sums the presented and completed frames that the metrics
 * rings receive, and hands each window's figures to the governor. Its target follows the display's
 * refresh rate, from the rate that the thread that draws measured before the engine's own load and
 * the full rate at least.
 * A GPU that falls behind slows the frame callbacks, which then read as a slower display, so the
 * target falls to a slower reading only when the GPU finished each frame within the target's own
 * period: the GPU had room for the target, so the display or the browser set the slower rate, as a
 * display that saves power does.
 */
export class GovernorLoop {
	/** The frame loop's clock reading at the start of the frame, in ms, which it writes first. */
	readonly now = new Float64Array(1);
	private readonly presented: RingSums;
	private readonly completed: RingSums;
	/** The GPU's frame times, which the loop sums for the watch for lasting headroom. */
	private readonly gpuTimes: RingSums;
	private readonly refresh: RefreshRate;
	/** The highest frame rate the governor aims for, in hertz, as the calibration's target allows. */
	private readonly maxTargetHz: number;
	/** True once a completion record has come: the engine's first frames leave none. */
	private completionsSeen = false;
	/**
	 * Whether the scene loaded or built pipelines at the last frame, and at the frame before it. A
	 * held frame that began then, or at the frame that saw the load end and so carried its uploads,
	 * belongs to the load.
	 */
	private loadingBefore = false;
	private loadingTwoBefore = false;
	/**
	 * The count of pipelines started that the last frame read, or -1 before the first, then the
	 * start of the run of frames that started builds and the last such frame, in ms on the frame
	 * loop's clock, or -1 with no run.
	 */
	private readonly builds = new Float64Array([-1, -1, -1]);
	/**
	 * True when a frame of the window started a pipeline build or ran while one built, and when the
	 * governor paused for one.
	 */
	private builtInWindow = false;
	private pausedInWindow = false;
	/**
	 * The window's start and the last frame's time, in ms, or -1 before the first frame, then the
	 * origin of the governor's clock on the frame loop's clock.
	 */
	private readonly times = new Float64Array([-1, -1, 0]);
	/** The refresh rate that the target follows, in hertz, or 0 before the first reading. */
	private readonly targetHz = new Float64Array(1);
	/** The watch for lasting headroom, which reads the windows while the governor is off too. */
	private headroom: HeadroomWatch | undefined;
	private readonly metrics: ArrayBufferLike;
	/** Whether the governor judged the last frame, so a switch starts as at the first frame. */
	private judged = true;

	/**
	 * `maxTargetHz` is the highest target: 60 by default, the page's `targetFps` setting, infinity
	 * for the display's full rate, and at most the rate that ?fps= holds.
	 */
	constructor(
		readonly governor: Governor,
		metrics: ArrayBufferLike,
		private readonly scene: GovernorScene,
		maxTargetHz = CHECK_MAX_FPS,
	) {
		// A record whose interval reaches the gap is of a frame that spanned a gap, which the loop
		// judges at the frame after it, as a held frame or as a pause. The thread that presents and
		// the GPU's completion can write that record after the frame that judged the gap, so the
		// windows leave it out wherever it lands, and the frame counts once.
		this.presented = new RingSums(metrics, Role.Render, false, -1, false, GAP_MS);
		this.completed = new RingSums(metrics, Role.Completion, false, -1, false, GAP_MS);
		this.gpuTimes = new RingSums(metrics, Role.Gpu);
		this.refresh = new RefreshRate(metrics);
		this.metrics = metrics;
		this.maxTargetHz = maxTargetHz;
	}

	/**
	 * Starts the target at `hz`, the refresh rate that the thread that draws measured before the
	 * engine's own load, such as at the end of the sketch's setup, and at the full rate at least. A
	 * phone slows its display under a still loading screen, so a slower rate read then says nothing
	 * of play; the target falls to a slower display's rate in play, while the GPU keeps up.
	 */
	startTarget(hz: number): void {
		const full = checkTargetFps(0, this.maxTargetHz);
		this.targetHz[0] = Math.max(this.targetHz[0] as number, hz, full);
	}

	/**
	 * Sets the target at `hz`, the rate that a calibration measured the presets against, so play
	 * starts at the rate that its preset was chosen for. A faster display raises it at once, as
	 * ever.
	 */
	takeTarget(hz: number): void {
		this.targetHz[0] = checkTargetFps(hz, this.maxTargetHz);
	}

	/**
	 * Starts the render scale where the GPU time that `check` measured at `preset` fits the target,
	 * so play on a slow GPU does not begin with many steps down. Where an earlier start settled
	 * higher, at `settled` thousandths, the measurement was too low and the scale starts there. A
	 * lower one says nothing of the measurement: the device was hot, or the CPU held the frames.
	 */
	startScale(check: PresetCheck, preset: QualityPreset, settled?: number): void {
		const { governor } = this;
		const targetFps = Math.min(check.targetFps, this.maxTargetHz);
		governor.startScale(firstScale(check, preset, targetFps));
		if (settled !== undefined && settled > governor.scale) governor.startAt(settled);
	}

	/**
	 * Takes the refresh rate that the thread that draws measures now into the target: a faster rate
	 * at once, and a slower one only when the window's GPU delay, `delayMs`, fits in the target's
	 * period. A GPU that the engine's own load holds back takes longer than that over each frame.
	 */
	private followRefresh(delayMs: number): void {
		const hz = this.refresh.hz;
		const held = this.targetHz[0] as number;
		if (hz > held || (hz > 0 && delayMs * held <= MS_PER_SECOND)) this.targetHz[0] = hz;
	}

	/**
	 * Gives the windows to `watch` too, until it tells, or `undefined` to stop. The GPU times its
	 * frames for the watch while it watches, where the device has a timer.
	 */
	watchHeadroom(watch: HeadroomWatch | undefined): void {
		if ((watch !== undefined) !== (this.headroom !== undefined))
			sampleGpuTimes(this.metrics, watch !== undefined);
		this.headroom = watch;
		this.gpuTimes.add();
		this.gpuTimes.clear();
		this.completed.lateMs =
			watch?.lateMs(this.budgetUs(), this.refresh.reportMs) ?? Number.POSITIVE_INFINITY;
	}

	/**
	 * Takes in the frames since the last call, and judges them at the end of each window. The
	 * frame loop writes the frame's clock reading into `now` first. While the governor is off, only
	 * the watch for headroom reads the windows, and without one the loop does nothing. `resumed`
	 * says that the page showed again since the last call, which explains a long gap and is no
	 * frame of the page's.
	 */
	frame(resumed = false): void {
		const { times, presented, completed, governor, headroom } = this;
		const judges = governor.on;
		// Off, the governor judges nothing. Turned on or off, it starts as at the first frame.
		if (judges !== this.judged) {
			this.judged = judges;
			times[1] = -1;
		}
		if (!judges && !headroom) {
			times[1] = -1;
			return;
		}
		const now = this.now[0] as number;
		presented.add();
		completed.add();
		if (headroom) this.gpuTimes.add();
		if (!this.completionsSeen && (completed.sums[SUM_RECORDS] as number) + completed.spans > 0)
			this.completionsSeen = true;
		const built = this.startedBuild(now);
		const paused = built && this.buildPause(now);
		if (built || this.scene.pipelinesBuilding()) this.builtInWindow = true;
		if (paused) this.pausedInWindow = true;
		const loading = this.scene.loading() || paused;
		const heldByLoad = loading || this.loadingBefore || this.loadingTwoBefore;
		this.loadingTwoBefore = this.loadingBefore;
		this.loadingBefore = loading;
		const last = times[1] as number;
		times[1] = now;
		if (last < 0) {
			if (judges) governor.startGrace(this.clock(now) + GRACE_MS);
			headroom?.restart();
		} else if (now - last >= GAP_MS) {
			headroom?.restart();
			// The first frame after a pause, or after a frame that took as long. A pause starts the
			// windows again; a frame that was drawing through the gap counts as a frame of its
			// length, which the governor judges (D-237). A gap of the load or of a pipeline build is
			// a pause: the frame waited on the load or the build, not on the setting.
			if (judges) {
				const gap = now - last;
				const held = !heldByLoad && this.heldFrame(gap, resumed);
				const heldUs = held ? Math.round(gap * 1000) : 0;
				governor.gap(this.clock(now), heldUs, this.budgetUs(), heldByLoad);
			}
		} else {
			if (now - (times[0] as number) < WINDOW_MS) return;
			const casters = this.scene.shadowCasters();
			governor.setCasters(
				casters & SHADOW_CASTERS_CASCADE_MASK,
				(casters & SHADOW_CASTERS_TILES) !== 0,
			);
			governor.setLevels(this.scene.hasLevels());
			// The window's figures turn into whole numbers here, in code that runs every frame and
			// so gets optimized, before the governor judges them.
			const shown = presented.sums;
			const done = completed.sums;
			const shownFrames = shown[SUM_RECORDS] as number;
			const doneFrames = done[SUM_RECORDS] as number;
			// A window while the scene loads or starts pipeline builds is a pause too, so a step on
			// trial still ends at the trial's bound when no second can be judged.
			if (loading || this.pausedInWindow) {
				if (judges) governor.gap(this.clock(now));
				headroom?.restart();
			} else if (shownFrames > 0) {
				const window = governor.window;
				const shownMs = (shown[SUM_INTERVAL_MS] as number) / shownFrames;
				const doneMs = doneFrames > 0 ? (done[SUM_INTERVAL_MS] as number) / doneFrames : 0;
				// The delay leaves out the time that the news of each finish takes, which is no wait for
				// the GPU.
				const delayMs =
					doneFrames > 0
						? gpuDelaySumMs(done, this.refresh.reportMs, this.budgetUs() / 1000) / doneFrames
						: 0;
				// A window in which the GPU finished no frame says nothing of its delay.
				this.followRefresh(doneFrames > 0 ? delayMs : Number.POSITIVE_INFINITY);
				window[WINDOW_END] = this.clock(now);
				window[FRAME_US] = Math.round(Math.max(shownMs, doneMs) * 1000);
				window[GPU_DELAY_US] = Math.round(delayMs * 1000);
				window[BUDGET_US] = this.budgetUs();
				if (judges) governor.judge();
				// A window with a build shows no headroom, also once the governor judges builds.
				const gpu = this.gpuTimes.sums;
				if (this.builtInWindow) headroom?.restart();
				else
					headroom?.judge(
						now,
						window[FRAME_US] as number,
						window[GPU_DELAY_US] as number,
						window[BUDGET_US] as number,
						governor.full,
						doneFrames,
						completed.late,
						Math.round((gpu[SUM_BUSY_MS] as number) * 1000),
						gpu[SUM_RECORDS] as number,
					);
				if (headroom?.told) this.watchHeadroom(undefined);
			}
		}
		// A new window starts at this frame.
		times[0] = now;
		this.builtInWindow = false;
		this.pausedInWindow = false;
		presented.clear();
		completed.clear();
		this.gpuTimes.clear();
		if (this.headroom)
			completed.lateMs = this.headroom.lateMs(this.budgetUs(), this.refresh.reportMs);
	}

	/**
	 * True when the thread that draws started a pipeline build since the last frame, at `now`. The
	 * count catches a build that started and ended between two frames. A build in the background
	 * that started earlier does not count: the frames go on meanwhile.
	 */
	private startedBuild(now: number): boolean {
		const { builds } = this;
		const started = this.scene.pipelinesStarted();
		const seen = builds[0] as number;
		builds[0] = started;
		if (seen < 0 || started === seen) return false;
		// A time with no build ends the run of frames that started builds.
		if ((builds[2] as number) < 0 || now - (builds[2] as number) >= BUILD_QUIET_MS) builds[1] = now;
		builds[2] = now;
		return true;
	}

	/**
	 * True when the governor takes the frame at `now`, which started a build, as a pause. A build is
	 * never a sign that the setting is too heavy: a frame that waits on one, such as the first frame
	 * of the lowest tier on WebGL2, which turns the depth prepass off and so needs other pipelines,
	 * says nothing of the setting, and the loop takes it as a frame of the scene's load. A run of
	 * such frames pauses the governor for `BUILD_PAUSE_MS` at most, so a scene that keeps building
	 * still has a governor.
	 */
	private buildPause(now: number): boolean {
		return now - (this.builds[1] as number) < BUILD_PAUSE_MS;
	}

	/**
	 * True when a frame was drawing through a gap of `gapMs` between two frames, rather than the
	 * page pausing. The longest busy time of the frames that finished since the last call is a
	 * frame's own length when the GPU or the thread that draws held it, and a frame's usual time
	 * after a pause. A frame that a sketch on a thread of its own held is a pause here: the scale
	 * would not lighten the sketch's own work.
	 */
	private heldFrame(gapMs: number, resumed: boolean): boolean {
		// A resume of the page explains the gap, and is no frame of the page's.
		if (resumed) return false;
		const longest = Math.max(
			this.presented.sums[SUM_LONGEST_BUSY_MS] as number,
			this.completed.sums[SUM_LONGEST_BUSY_MS] as number,
		);
		if (longest * 100 >= gapMs * HELD_FRAME_PERCENT) return true;
		// A frame that the GPU still holds has no busy time yet: a completion is recorded only when
		// the GPU finishes the frame, and a frame held far longer than the recent ones is given up
		// without one. So a frame that the thread that draws presented since the last call, and
		// that no completion has followed, was drawing through the whole gap.
		// The engine's first frames leave no completion record, so the absence says nothing until
		// one has come.
		const { presented, completed } = this;
		return (
			this.completionsSeen &&
			(presented.sums[SUM_RECORDS] as number) + presented.spans >
				(completed.sums[SUM_RECORDS] as number) + completed.spans
		);
	}

	/**
	 * The frame budget, in µs, from the refresh rate that the target follows, or the one that the
	 * thread that draws measures until the target has one.
	 */
	private budgetUs(): number {
		const hz = (this.targetHz[0] as number) || this.refresh.hz;
		return Math.round(MICROSECONDS_PER_SECOND / checkTargetFps(hz, this.maxTargetHz));
	}

	/**
	 * The governor's clock at `now`, a reading of the frame loop's clock, in whole ms. When it
	 * reaches its limit, its origin moves forward, and the clock reads just past the longest span
	 * that the rules compare.
	 */
	private clock(now: number): number {
		const { times } = this;
		const clock = Math.round(now - (times[2] as number));
		if (clock < CLOCK_LIMIT_MS) return clock;
		const by = clock - CLOCK_KEPT_MS;
		this.governor.moveOrigin(by);
		times[2] = (times[2] as number) + by;
		return CLOCK_KEPT_MS;
	}
}

/**
 * The time `by` ms before `time`, and at least 0. -1, which marks a time that has not happened,
 * stays.
 */
function earlier(time: number, by: number): number {
	return time < 0 ? time : Math.max(0, time - by);
}
