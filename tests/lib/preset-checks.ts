// Checks of the calibration and of a change of preset, shared by the Playwright tests and the
// real-browser runner. The quality page with a heavy scene must see the calibration step down. The
// preset change page must see every setting take the new preset's value, apart from those fixed
// when the engine starts, and no frame draw without the pipelines of the new preset.
import {
	CHECK_HOLD_SHARE,
	type PresetCheck,
	type PresetCheckRound,
} from '../../packages/engine/src/quality/check.ts';
import {
	presetIndex,
	presetSettings,
	type QualityPreset,
	type QualitySettings,
	START_SETTINGS,
} from '../../packages/engine/src/quality/presets.ts';
import type { Tier } from '../../packages/engine/src/shared/tier.ts';

/**
 * Spheres of the GPU-bound page's scene that no GPU of the tests draws at 60 frames per second:
 * a Mac's GPU drew 32,768 at 17 to 28.
 */
export const HEAVY_SPHERES = 32_768;
/** The same for CI's software GPU, which drew 8 at 1 to 6 frames per second. */
export const HEAVY_SPHERES_SOFTWARE = 4;

/** What the quality page reports of the preset. */
export interface PresetMode {
	preset: QualityPreset;
	presetCheck: PresetCheck | null;
}

/** A round in words: "high at 30.2 frames per second". */
export const roundText = ({ preset, presentedFps, completedFps }: PresetCheckRound) =>
	`${preset} at ${Math.min(presentedFps, completedFps)} frames per second`;

/**
 * What is wrong with the calibration of a scene too heavy for the GPU, which started from the
 * `chosen` preset; empty when nothing is. A preset that misses is measured twice, and the
 * calibration then steps down one preset at a time while each misses, so it never steps down from
 * a round that held, and never climbs above the preset it started from.
 */
export function heavyCheckProblems(mode: PresetMode, chosen: QualityPreset): string[] {
	const check = mode.presetCheck;
	if (!check) return ['the engine did not calibrate the preset it chose'];
	const problems: string[] = [];
	if (check.from !== chosen)
		problems.push(`the calibration started from ${check.from}, not ${chosen}`);
	const last = check.rounds.at(-1);
	if (!last) return [...problems, 'the calibration measured no preset'];
	// A step down that gained too little is taken back, so the engine runs the recorded end, which
	// can be a preset above the last round.
	const ended = check.endedAt ?? last.preset;
	if (mode.preset !== ended)
		problems.push(`the engine runs ${mode.preset}, not ${ended}, where the calibration ended`);
	const target = check.targetFps * CHECK_HOLD_SHARE;
	check.rounds.forEach((round, i) => {
		const next = check.rounds[i + 1];
		if (!next || presetIndex(next.preset) >= presetIndex(round.preset)) return;
		if (Math.min(round.presentedFps, round.completedFps) >= target)
			problems.push(
				`the calibration stepped down from ${roundText(round)}, which held the target of ${check.targetFps}`,
			);
	});
	if (presetIndex(mode.preset) > presetIndex(chosen))
		problems.push(`the calibration raised ${chosen} to ${mode.preset}`);
	if (
		chosen !== 'low' &&
		ended === chosen &&
		!check.rounds.some((round) => presetIndex(round.preset) < presetIndex(chosen))
	)
		problems.push(`the calibration kept ${chosen} without trying a lighter preset`);
	return problems;
}

/** A change of the preset that the tests make on the preset change page. */
export type PresetChange = Record<'from' | 'to', QualityPreset>;

/** A change that needs a new pipeline. */
export const PRESET_CHANGE = { from: 'medium', to: 'low' } as const satisfies PresetChange;

/**
 * The preset change page's switches for a change. The engine's own ?preset= switch fixes the
 * start, so no crash marker that an earlier page left can lower it, and ?tier=off keeps the
 * governor out of the lowest tier, whose cuts would change the settings the page reads.
 */
export const presetChangeSwitches = ({ from, to }: PresetChange) => [
	`preset=${from}`,
	`to=${to}`,
	'tier=off',
];

/** What the preset change page reports. */
export interface PresetChangeResult {
	tier: Tier;
	/** The preset that the engine ran after its first frame, before the change. */
	started: QualityPreset;
	mode: { preset: QualityPreset };
	/** The preset and settings that the sketch reports once its change resolved. */
	sketch?: { preset: QualityPreset; settings: Record<string, number | string | null> };
	skippedDraws: number;
	pipelines: number;
	frames: number;
	/** The share of each capture's pixels that differ from the background. */
	coveredBefore: number;
	coveredAfter: number;
	/** True when the capture after the change differs from the one before. */
	changed: boolean;
	/** Records that the measurement lost, whose pipeline builds its count cannot see. */
	lostRecords?: number;
}

/** The share of the frame that the row of boxes covers at the least. */
const BOXES_COVER = 0.05;

/**
 * What is wrong with the preset change page's change from the preset `from` to `to`, which needs a
 * new pipeline; empty when nothing is. Every setting takes the new preset's value, apart from the
 * page's pixel ratio cap and the settings fixed when the engine starts. An engine that started at
 * another preset made another change, so that start is the only problem reported.
 */
export function presetChangeProblems(
	result: PresetChangeResult,
	from: QualityPreset,
	to: QualityPreset,
): string[] {
	if (result.started !== from) return [`the engine started at ${result.started}, not ${from}`];
	const problems: string[] = [];
	if (result.sketch?.preset !== to || result.mode.preset !== to)
		problems.push(`the engine runs ${result.mode.preset}, not ${to}`);
	// The settings fixed when the engine starts keep the start preset's values.
	const start: Record<string, unknown> = { maxPixelRatio: 1 };
	const first = presetSettings(from, {}, result.tier) as unknown as Record<string, unknown>;
	for (const name of START_SETTINGS) start[name] = first[name];
	const settings = presetSettings(to, start as Partial<QualitySettings>, result.tier);
	for (const [name, value] of Object.entries(settings)) {
		// The kind of device sets the governor, and not the preset.
		if (name === 'governor') continue;
		// JSON gives Infinity as null.
		const reported = result.sketch?.settings[name] ?? Number.POSITIVE_INFINITY;
		if (reported !== value) problems.push(`${name} is ${reported}, not ${value}`);
	}
	// A window that recorded no frames measured nothing, so it cannot say anything about the
	// pipelines: a page that draws no frames while it is away, such as one in the background or one
	// whose thread that draws stopped and came back, leaves the window empty. Say that, rather than
	// blame the pipeline for a count that the window never could have held.
	if (result.frames === 0) problems.push('the measurement recorded no frames');
	// A measurement that lost records cannot say whether the new preset built a pipeline: the
	// frame that builds it stalls, and on a slow software GPU that frame can fall outside them.
	else if (result.pipelines === 0 && (result.lostRecords ?? 0) === 0)
		problems.push('the new preset built no pipeline');
	if (result.skippedDraws > 0)
		problems.push(`${result.skippedDraws} draws were skipped while the new pipeline built`);
	if (result.coveredBefore < BOXES_COVER) problems.push('the capture before shows no boxes');
	if (result.coveredAfter < BOXES_COVER) problems.push('the capture after shows no boxes');
	if (!result.changed) problems.push('the capture after the change shows the old material');
	return problems;
}
