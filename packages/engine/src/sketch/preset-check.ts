// The preset check, which the sketch runner loads after the first frame when the engine chose the
// preset itself. It first lets the scene settle: no texture loads, uploads or pipeline builds,
// for a short quiet time, so the setup seconds never fall inside a measurement. Then it warms the
// settled scene up, and measures a sustained window of the frames at which the thread that draws
// presented them and the GPU finished them. When the lower rate misses the target, it lowers the
// preset by one step, at most one step from the preset that the check started with, waits for the
// new preset's first frame, and measures again. A step that does not improve the frame rate
// meaningfully is taken back, so a loaded device does not lose picture quality for no gain. On a
// desktop with core WebGPU, a High that holds comfortably trials Ultra, and keeps it only when it
// holds; otherwise the check takes High back. A check that takes a preset back ends once that
// preset draws at play's rate again. A round during which the page was hidden or paused
// measures again: a hidden page draws no frames, and the first frame after it carries the hidden
// time as its interval. The target starts at the refresh rate that the meter read before the
// check's frames began: a GPU that falls behind slows the frame callbacks, which then read as a
// slower display. A check can go on from the rounds that an earlier start measured before its
// check ended. The rules and the thresholds live in quality/check.ts.

import {
	type CalibrationTiming,
	CHECK_SETTLE_FRAMES,
	CHECK_SETTLE_INTERVAL_MS,
	CHECK_SETTLE_WAIT_MS,
	CHECK_TIMING,
	type CheckTiming,
	frameRate,
	holdsComfortably,
	holdsTarget,
	improved,
	type PresetCheck,
	type PresetCheckRound,
	raiseTarget,
} from '../quality/check';
import { lowered, presetAfterMiss, presetIndex, type QualityPreset } from '../quality/presets';
import {
	markCheckMeasures,
	RingSums,
	Role,
	refreshRate,
	SUM_INTERVAL_MS,
	SUM_RECORDS,
} from '../shared/metrics';

/** What the check needs from the sketch runner. */
export interface CheckHost {
	/** The metrics buffer, whose rings hold the presented and the completed frames. */
	metrics: ArrayBufferLike;
	/** The preset that runs. */
	readonly preset: QualityPreset;
	/** The time now, in ms, which tests can stand in for. */
	now(): number;
	/** True when the scene has settled: nothing loads, uploads or builds. */
	settled(): boolean;
	/**
	 * True once the scene's settling failed, so that it never settles for the page: a texture
	 * stall, or work that the sketch named and that failed.
	 */
	failed(): boolean;
	/** The heaviest preset that the GPU path allows. */
	readonly highest: QualityPreset;
	/** True when the device is a desktop, where an upward trial may run. */
	readonly desktop: boolean;
	/** True when the visitor chose the preset, which an upward trial never goes above. */
	readonly userChosen: boolean;
	/** The check's times, where a test shortens them; without it, the constants apply. */
	readonly timing?: Partial<CalibrationTiming>;
	/**
	 * Switches to the preset `to`, and resolves once its first frame is on screen. `check` is the
	 * check's rounds so far, for the page to keep. `building` is asked on each frame while the
	 * preset's pipelines build: with false, the switch stops there, and the frame before stays on
	 * screen until the next switch.
	 */
	change(check: PresetCheck, to: QualityPreset, building?: () => boolean): Promise<void>;
	/**
	 * Switches back to the preset `to`, whose pipelines are all built, without a wait for those of
	 * the preset that it leaves.
	 */
	back(check: PresetCheck, to: QualityPreset): Promise<void>;
	/** Draws a frame with every pipeline of the preset built, after a switch to it that stopped. */
	hold(): Promise<void>;
	/**
	 * Draws a frame of the scene as it stands, and resolves once the thread that draws has taken
	 * it: with false when the engine stopped.
	 */
	drawFrame(): Promise<boolean>;
	/** True while textures wait to upload. */
	uploading(): boolean;
	/** The highest target that the page's `targetFps` setting and the ?fps= switch allow. */
	maxTargetFps: number;
	/** How many times the page showed again after it was hidden, or resumed after a pause. */
	resumes(): number;
	/** How many times the browser took the GPU away, after which every pipeline builds again. */
	losses(): number;
	/** How many pipelines the thread that draws started to build since the engine started. */
	pipelinesStarted?(): number;
}

/** Draws frames until `until` returns false; resolves with false when the engine stopped. */
export async function drawWhile(host: CheckHost, until: () => boolean): Promise<boolean> {
	while (until()) if (!(await host.drawFrame())) return false;
	return true;
}

/** Draws frames for `ms`; resolves false when the engine stopped. */
export async function drawFor(host: CheckHost, ms: number): Promise<boolean> {
	const end = host.now() + ms;
	return drawWhile(host, () => host.now() < end);
}

/**
 * Draws frames until the scene has settled for a quiet time, so a load which starts as soon as
 * the last one ends does not start the warm-up. Resolves false when the engine stopped, or once
 * the scene's settling failed. Such a scene never settles for the page, whose settled signal fails
 * as the check ends, and a stalled scene's frames fail for memory. A scene that has not settled
 * within `settleLimitMs` is measured anyway, so a busy page still gets a check. When it resolves
 * with true, whether the scene settled or the limit passed, it records the time in the metrics
 * header: the start of the measurement.
 */
export async function waitSettled(host: CheckHost, timing: CheckTiming): Promise<boolean> {
	const deadline = host.now() + timing.settleLimitMs;
	let quietSince = -1;
	while (!host.failed() && host.now() < deadline) {
		if (!host.settled()) quietSince = -1;
		else if (quietSince < 0) quietSince = host.now();
		else if (host.now() - quietSince >= timing.quietMs) break;
		if (!(await host.drawFrame())) return false;
	}
	if (host.failed()) return false;
	markCheckMeasures(host.metrics);
	return true;
}

/**
 * Draws frames after the first frame, and after a switch, until the GPU has finished enough
 * frames at play's rate. So the frame that carries the first frame's long finish, or the new
 * preset's pipelines and remade shadow map, does not fall inside the next measured window. A
 * frame counts at play's rate when the GPU finished it within `intervalMs` of the one before. It
 * waits for `waitMs` at most. Resolves false when the engine stopped.
 */
export async function settle(
	host: CheckHost,
	waitMs = CHECK_SETTLE_WAIT_MS,
	intervalMs = CHECK_SETTLE_INTERVAL_MS,
): Promise<boolean> {
	const completed = new RingSums(host.metrics, Role.Completion);
	const end = host.now() + waitMs;
	let settled = 0;
	while (host.now() < end) {
		if (!(await host.drawFrame())) return false;
		const frames = completed.sums[SUM_RECORDS] as number;
		const interval = completed.sums[SUM_INTERVAL_MS] as number;
		completed.add();
		const added = (completed.sums[SUM_RECORDS] as number) - frames;
		if (added === 0) continue;
		const mean = ((completed.sums[SUM_INTERVAL_MS] as number) - interval) / added;
		if (mean > intervalMs) settled = 0;
		else settled += added;
		if (settled >= CHECK_SETTLE_FRAMES) break;
	}
	return true;
}

/** A frame rate to one decimal place. */
const rounded = (fps: number) => Math.round(fps * 10) / 10;

/** The rate of the records that `sums` took in. */
const rateOf = (sums: RingSums) =>
	rounded(frameRate(sums.sums[SUM_RECORDS] as number, sums.sums[SUM_INTERVAL_MS] as number));

/** Where a check starts: its first preset, its target so far and its rounds so far. */
export type CheckStart = Pick<PresetCheck, 'from' | 'targetFps' | 'rounds'>;

/**
 * Where a check of `preset` starts, before its first frame. Its target starts at `refreshHz`, the
 * rate that the meter read then, once the meter has read one, and at most `maxTargetFps`.
 * `resume` holds the rounds that an earlier start measured before its check ended: the check then
 * goes on from them, and reports them with its own from the earlier start's first preset.
 */
export function checkStart(
	preset: QualityPreset,
	refreshHz: number,
	maxTargetFps: number,
	resume?: CheckStart,
): CheckStart {
	const targetFps = resume?.targetFps ?? 0;
	return {
		from: resume?.from ?? preset,
		targetFps: refreshHz > 0 ? raiseTarget(targetFps, refreshHz, maxTargetFps) : targetFps,
		rounds: [...(resume?.rounds ?? [])],
	};
}

/**
 * Measures one sustained window of the preset that runs, after a short grace and while textures
 * upload. A round during which the page was hidden measures again while `repeats` allows it, and
 * gives null otherwise. Undefined when the engine stopped.
 */
export async function measure(
	host: CheckHost,
	timing: CheckTiming,
	repeats: () => boolean,
): Promise<PresetCheckRound | null | undefined>;
export async function measure(
	host: CheckHost,
	timing: CheckTiming,
): Promise<PresetCheckRound | undefined>;
export async function measure(
	host: CheckHost,
	timing: CheckTiming,
	repeats = () => true,
): Promise<PresetCheckRound | null | undefined> {
	for (;;) {
		const resumes = host.resumes();
		const graceEnd = host.now() + timing.graceMs;
		const uploadEnd = graceEnd + timing.uploadWaitMs;
		const grace = () => host.now() < graceEnd || (host.now() < uploadEnd && host.uploading());
		if (!(await drawWhile(host, grace))) return undefined;
		const presented = new RingSums(host.metrics, Role.Render);
		const completed = new RingSums(host.metrics, Role.Completion);
		const windowEnd = host.now() + timing.windowMs;
		if (!(await drawWhile(host, () => host.now() < windowEnd))) return undefined;
		presented.add();
		completed.add();
		if (host.resumes() !== resumes) {
			if (repeats()) continue;
			return null;
		}
		return {
			preset: host.preset,
			presentedFps: rateOf(presented),
			completedFps: rateOf(completed),
		};
	}
}

/**
 * Measures the preset that runs, lowers it at most one step, and takes that step back when it
 * gains too little. On a desktop with core WebGPU, a High that holds comfortably trials Ultra.
 * `begin` is where the check starts, as `checkStart` gives it; without it, the check starts from
 * the preset that runs, with no target until the meter reads one. Resolves with what the check
 * measured, or undefined when the engine stopped first, or when the scene's settling failed while
 * the check waited for it.
 */
export async function checkPreset(
	host: CheckHost,
	begin: CheckStart = { from: host.preset, targetFps: 0, rounds: [] },
): Promise<PresetCheck | undefined> {
	const { from } = begin;
	const timing: CheckTiming = { ...CHECK_TIMING, ...host.timing };
	const rounds: PresetCheckRound[] = [...begin.rounds];
	let targetFps = begin.targetFps;
	// The preset that this check starts with, which it may lower by one step at most.
	const base = host.preset;
	const floor = lowered(base, 1);
	/** The rounds so far, as the page keeps them should the check never end. */
	const pass = (): PresetCheck => ({ from, targetFps, rounds: [...rounds], reused: false });
	/** A result that the check ends with at `preset`, for a switch that is the check's last. */
	const ended = (preset: QualityPreset): PresetCheck => ({ ...pass(), endedAt: preset });
	/** The result that the check ends with, at the preset that the engine runs. */
	const keep = (): PresetCheck => ended(host.preset);
	if (!(await waitSettled(host, timing))) return undefined;
	if (!(await drawFor(host, timing.warmUpMs))) return undefined;
	const first = await measure(host, timing);
	if (!first) return undefined;
	targetFps = raiseTarget(targetFps, refreshRate(host.metrics), host.maxTargetFps);
	rounds.push(first);
	/**
	 * Ends the check back at the first round's preset. The preset makes its targets and pipelines
	 * again, so the check ends once that preset draws at play's rate. A page that waits for the
	 * check then measures steady play. Undefined when the engine stopped.
	 */
	const takeBack = async (): Promise<PresetCheck | undefined> => {
		await host.change(ended(first.preset), first.preset);
		return (await settle(host)) ? keep() : undefined;
	};
	// A first High that holds comfortably trials the next preset above it, where the GPU path and
	// the device allow. The visitor's own choice is never trialled above.
	const trialsUp =
		begin.rounds.length === 0 &&
		first.preset === 'high' &&
		host.highest === 'ultra' &&
		host.desktop &&
		!host.userChosen &&
		holdsComfortably(first, targetFps);
	if (trialsUp) {
		const above = host.highest;
		await host.change(pass(), above);
		if (!(await settle(host))) return undefined;
		const trial = await measure(host, timing);
		if (!trial) return undefined;
		targetFps = raiseTarget(targetFps, refreshRate(host.metrics), host.maxTargetFps);
		rounds.push(trial);
		if (holdsTarget(trial, targetFps)) return keep();
		// Ultra missed, so the check takes High back and keeps it for this start.
		return takeBack();
	}
	if (holdsTarget(first, targetFps)) return keep();
	if (presetIndex(first.preset) <= presetIndex(floor)) return keep();
	const to = presetAfterMiss(first);
	await host.change(pass(), to);
	if (!(await settle(host))) return undefined;
	const lowerRound = await measure(host, timing);
	if (!lowerRound) return undefined;
	targetFps = raiseTarget(targetFps, refreshRate(host.metrics), host.maxTargetFps);
	rounds.push(lowerRound);
	// A step that gains too little costs picture quality for nothing, so the check takes it back.
	return improved(first, lowerRound) ? keep() : takeBack();
}
