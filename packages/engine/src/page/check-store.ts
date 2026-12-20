// The stored preset check: the result of each sketch's last preset check, kept in the page's
// localStorage, so that a later start of the sketch in the same browser on the same device takes
// the checked preset without measuring again. A stored result applies only to a start that would
// check the same preset with the same rules, on a GPU and display that report the same facts, at
// a canvas size close to the measured one, within a week of the measurement. A result that
// lowered a preset is reused only after a second start measured the same lowering, so one slow or
// loaded start cannot hold the device lower for a week. A result that held its preset, or that an
// upward trial raised, is safe at once. The store also keeps the rounds of a check that has not
// ended yet, each time the check lowers the preset, so a page that closes during the check loses
// no round: once a second start confirms the lowering, the next start runs the lighter preset that
// those rounds point to, with no further check. A result measured against a target below the one
// that the engine starts from, as on a display in a power-saving mode, is not stored. The highest
// target that the page allows is one of the facts, so a result never applies to a start that
// defends another rate. The store also keeps the preset that the visitor picked in the sketch's
// controls, which a later start runs without a check. Storage that cannot be read or written
// counts as empty. The GPU's names only tell one GPU from another here; the engine never decides
// anything from what they say.

import {
	CHECK_COMFORT_SHARE,
	CHECK_GAIN_SHARE,
	CHECK_GRACE_MS,
	CHECK_HOLD_SHARE,
	CHECK_MAX_FPS,
	CHECK_SETTLE_QUIET_MS,
	CHECK_UPLOAD_WAIT_MS,
	CHECK_WARM_UP_MS,
	CHECK_WINDOW_MS,
	checkTargetFps,
	holdsTarget,
	type PresetCheck,
	type PresetCheckRound,
} from '../quality/check';
import {
	isPreset,
	lowered,
	presetAfterMiss,
	presetIndex,
	type QualityPreset,
} from '../quality/presets';
import type { Tier } from '../shared/tier';
import type { CapabilityReport } from './capabilities';
import { pageStorage } from './start-marker';

/** How long a stored check result applies, in ms: a week. */
export const STORED_CHECK_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * The most that the canvas's area may differ from the measured one, as a ratio either way. A
 * larger canvas has more pixels to fill, and a smaller one may hold a heavier preset.
 */
export const STORED_CHECK_AREA_RATIO = 1.25;

const KEY_PREFIX = 'null3d.check:';
const CHOICE_PREFIX = 'null3d.preset:';

/**
 * A token that tells one start from another. A start's own saves carry its token, so the store
 * never takes a lowering that the same start wrote as the second measurement that confirms it.
 */
function newRunId(): string {
	return (
		globalThis.crypto?.randomUUID?.() ??
		`${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
	);
}

/** What the store keeps for a sketch. */
interface StoredCheck {
	/** The facts that the start depended on, as `checkConditions` gives them. */
	conditions: string;
	/** The canvas's area in CSS pixels when the engine started. */
	area: number;
	/** When the check measured its last round, in ms since 1970. */
	savedAt: number;
	/** The start that wrote the record. */
	runId: string;
	/**
	 * True when the result held the start preset, or when a later start measured the same lowering.
	 * A start takes only a confirmed result, so one slow or loaded check does not hold a week.
	 */
	confirmed: boolean;
	/** The check's rounds so far, which end the check when `checkEnded` says so. */
	check: PresetCheck;
}

/**
 * True when a check ended: it recorded the preset that the engine runs. A result from an earlier
 * build has no such record, so its last round holding the target, or measuring Low, ends it. A
 * check that lowered the preset after its last round has not ended.
 */
export function checkEnded(
	check: Pick<PresetCheck, 'targetFps' | 'rounds'> & Pick<Partial<PresetCheck>, 'endedAt'>,
): boolean {
	if (check.endedAt !== undefined) return true;
	const last = check.rounds.at(-1);
	return last !== undefined && (last.preset === 'low' || holdsTarget(last, check.targetFps));
}

/**
 * The preset that a check leaves the engine at: the one that it recorded when it ended, or else
 * the one that the check lowered to after its last round missed its target.
 */
export function checkedPreset(
	check: Pick<PresetCheck, 'from' | 'targetFps' | 'rounds'> & Pick<Partial<PresetCheck>, 'endedAt'>,
): QualityPreset {
	if (check.endedAt !== undefined) return check.endedAt;
	const last = check.rounds.at(-1);
	if (!last) return check.from;
	return checkEnded(check) ? last.preset : presetAfterMiss(last);
}

/** The check with its preset one step lower, down to Low at most. */
export const loweredCheck = <Check extends PresetCheck>(
	check: Check,
): Check & { endedAt: QualityPreset } => ({ ...check, endedAt: lowered(checkedPreset(check), 1) });

/** True when a stored round names a preset and holds its two rates. */
const isRound = (round: Partial<PresetCheckRound> | null): boolean =>
	round !== null &&
	isPreset(round.preset) &&
	typeof round.presentedFps === 'number' &&
	typeof round.completedFps === 'number';

/** True for a stored check with rounds, which may not have ended yet. */
export function isCheck(value: unknown): value is PresetCheck {
	const check = value as Partial<PresetCheck> | null | undefined;
	return (
		!!check &&
		isPreset(check.from) &&
		(check.endedAt === undefined || isPreset(check.endedAt)) &&
		typeof check.targetFps === 'number' &&
		Array.isArray(check.rounds) &&
		check.rounds.length > 0 &&
		check.rounds.every(isRound)
	);
}

/** The stored check in `text`, or undefined for text that is not one. */
function parseStored(text: string | null): StoredCheck | undefined {
	if (text === null) return undefined;
	try {
		const stored = JSON.parse(text) as Partial<StoredCheck> | null;
		return stored &&
			typeof stored.conditions === 'string' &&
			typeof stored.area === 'number' &&
			typeof stored.savedAt === 'number' &&
			typeof stored.runId === 'string' &&
			typeof stored.confirmed === 'boolean' &&
			isCheck(stored.check)
			? (stored as StoredCheck)
			: undefined;
	} catch {
		return undefined;
	}
}

/**
 * The facts that a check's result depends on, apart from the canvas size, as one text: the check's
 * rules, the GPU path and the preset that the check starts from, the frame rate cap, the highest
 * target (`maxTargetFps`), the device hints and the screen's pixel ratio, and what the GPU path reported of the GPU. Two starts with the
 * same text would run the same check on the same device and browser.
 */
export function checkConditions(
	report: CapabilityReport,
	tier: Tier,
	from: QualityPreset,
	fps: number | undefined,
	maxTargetFps: number,
): string {
	const { webgpu, webgl2 } = report;
	const gpu =
		tier === 'webgl2'
			? [
					webgl2.renderer,
					webgl2.extensions,
					webgl2.maxSamples,
					webgl2.maxTextureSize,
					webgl2.floatRenderTargets,
				]
			: [webgpu.adapterInfo, webgpu.features, webgpu.limits, webgpu.preferredCanvasFormat];
	return JSON.stringify([
		[
			CHECK_MAX_FPS,
			CHECK_HOLD_SHARE,
			CHECK_COMFORT_SHARE,
			CHECK_GAIN_SHARE,
			CHECK_SETTLE_QUIET_MS,
			CHECK_WARM_UP_MS,
			CHECK_GRACE_MS,
			CHECK_UPLOAD_WAIT_MS,
			CHECK_WINDOW_MS,
		],
		tier,
		from,
		fps ?? null,
		String(maxTargetFps),
		report.coarsePointer,
		report.screenMinEdge,
		report.deviceMemoryGB,
		report.devicePixelRatio,
		report.hardwareConcurrency,
		gpu,
	]);
}

/**
 * The preset that the visitor picked in the page's controls for the sketch at `sketchUrl`, which
 * a start runs instead of the engine's own choice, or undefined when the visitor made none. The
 * choice belongs to one sketch and one browser. The start caps it at the GPU path's highest
 * preset, and a crashed start can still lower it.
 */
export function readPresetChoice(
	sketchUrl: string,
	storage: Storage | undefined = pageStorage(),
): QualityPreset | undefined {
	try {
		const text = storage?.getItem(CHOICE_PREFIX + sketchUrl);
		return isPreset(text) ? text : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Keeps the preset that the visitor picked for the sketch at `sketchUrl`, for its next start, or
 * forgets the pick with `'auto'`, which leaves the choice to the engine again. Storage that the
 * browser refuses keeps nothing, and that start chooses the preset itself.
 */
export function savePresetChoice(
	sketchUrl: string,
	preset: QualityPreset | 'auto',
	storage: Storage | undefined = pageStorage(),
): void {
	try {
		if (preset === 'auto') storage?.removeItem(CHOICE_PREFIX + sketchUrl);
		else storage?.setItem(CHOICE_PREFIX + sketchUrl, preset);
	} catch {
		// The next start chooses the preset itself.
	}
}

/**
 * The stored check in `text` that applies to a start under `conditions` with a canvas of `area`
 * CSS pixels at `now`, whether or not a later start confirmed its lowering, or undefined when none
 * does.
 */
function matchingStored(
	text: string | null,
	conditions: string,
	area: number,
	now: number,
): StoredCheck | undefined {
	const stored = parseStored(text);
	if (!stored || stored.conditions !== conditions) return undefined;
	const age = now - stored.savedAt;
	if (!(age >= 0 && age < STORED_CHECK_MS)) return undefined;
	if (!(Math.max(area, stored.area) <= Math.min(area, stored.area) * STORED_CHECK_AREA_RATIO))
		return undefined;
	return stored;
}

/**
 * The stored result that applies to a start under `conditions` with a canvas of `area` CSS
 * pixels at `now`, as a reused check, or undefined when none does. Only a confirmed result
 * applies: one that held its preset, or one whose lowering a second start measured. A confirmed
 * check that has not ended gives its rounds so far, and the start runs the preset they lowered to.
 */
export function reusableCheck(
	text: string | null,
	conditions: string,
	area: number,
	now: number,
): PresetCheck | undefined {
	return reusedCheck(matchingStored(text, conditions, area, now));
}

/** The result that a stored check gives a start, or undefined when it is unconfirmed. */
function reusedCheck(stored: StoredCheck | undefined): PresetCheck | undefined {
	if (!stored?.confirmed) return undefined;
	const { from, targetFps, rounds, endedAt } = stored.check;
	return {
		from,
		targetFps,
		rounds,
		reused: true,
		...(endedAt !== undefined && { endedAt }),
	};
}

/** The stored preset check of one sketch, for one start of it. */
export class CheckStore {
	private readonly key: string;
	/**
	 * The record that this start found when it began, or undefined. A lowering is confirmed against
	 * this record only: this start's own saves replace the storage's copy, so a check that lowers
	 * the preset more than once would otherwise compare against its own earlier round.
	 */
	private readonly prior: StoredCheck | undefined;

	/**
	 * `conditions` are the start's, as `checkConditions` gives them, and `area` the canvas's area in
	 * CSS pixels. `storage` stands in for the page's localStorage in tests. `runId` and `startedAt`
	 * name this start, so it never takes its own lowering for a confirmation.
	 */
	constructor(
		sketchUrl: string,
		private readonly conditions: string,
		private readonly area: number,
		private readonly storage: Storage | undefined = pageStorage(),
		private readonly runId: string = newRunId(),
		private readonly startedAt: number = Date.now(),
	) {
		this.key = KEY_PREFIX + sketchUrl;
		this.prior = this.match(this.startedAt);
	}

	/** The stored check that applies to this start, whether or not it is confirmed. */
	private match(now: number): StoredCheck | undefined {
		try {
			return matchingStored(
				this.storage?.getItem(this.key) ?? null,
				this.conditions,
				this.area,
				now,
			);
		} catch {
			return undefined;
		}
	}

	/** The confirmed stored result that applies to this start, or undefined. */
	read(now = Date.now()): PresetCheck | undefined {
		return this.area > 0 ? reusedCheck(this.match(now)) : undefined;
	}

	/**
	 * Stores what a check of this start measured: its result once it ended, and its rounds so far
	 * each time it lowers the preset. It stores them when they were measured against at least the
	 * target that the check starts from under the highest target `maxTargetFps`. A result that
	 * holds the start preset, or that an upward trial raised, is confirmed at once. A result that
	 * lowered it is confirmed only when an earlier start measured the same lowering, so one slow or
	 * loaded start is measured again.
	 */
	save(check: PresetCheck, maxTargetFps: number, now = Date.now()): void {
		if (check.reused || !(this.area > 0) || check.targetFps < checkTargetFps(0, maxTargetFps))
			return;
		const { from, targetFps, rounds } = check;
		const preset = checkedPreset(check);
		const prior = this.prior;
		const earlierRun =
			prior !== undefined && prior.runId !== this.runId && prior.savedAt < this.startedAt;
		// A result at the start preset, or at a heavier one that an upward trial kept, is safe at
		// once: no start runs lighter than the preset that the device hints. A lowering needs the
		// second start.
		const confirmed =
			presetIndex(preset) >= presetIndex(from) ||
			(prior !== undefined &&
				checkedPreset(prior.check) === preset &&
				(prior.confirmed || earlierRun));
		const stored: StoredCheck = {
			conditions: this.conditions,
			area: this.area,
			savedAt: now,
			runId: this.runId,
			confirmed,
			check: {
				from,
				targetFps,
				rounds,
				reused: false,
				...(check.endedAt !== undefined && { endedAt: check.endedAt }),
			},
		};
		try {
			this.storage?.setItem(this.key, JSON.stringify(stored));
		} catch {
			// The next start checks the preset again.
		}
	}
}
