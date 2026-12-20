// The result of a game's calibration, kept in the page's localStorage for good: a later start of the
// game in the same browser on the same device runs the preset that the calibration ended at, and
// never calibrates again. A preset that the player picks in the game's settings wins over it. The
// store also holds a calibration that has not ended: each switch to another preset writes the one
// to keep first, so a start after a tab that died during a trial keeps that one, and never tries
// the heavier one again. Where nothing tells a tab that died from one that the player closed, the
// first such start only runs the kept preset, a later one calibrates once more, and a second trial
// that vanishes ends it. A stored preset at which the game ends twice in front of the player, within
// days, gives way to the one below it: such an end is a crashed start, or a game that died during
// play. Each end names the page load that died, so one end never counts twice, whoever finds it. The
// store counts the calibrations that began and never ended, and the starts whose scene
// never settled. Storage that cannot be read or written counts as empty.

import { type PresetCheck, slowDisplay } from '../quality/check';
import type { DeviceKind } from '../quality/chooser';
import { isPreset, lowered, presetIndex, type QualityPreset } from '../quality/presets';
import { isRound } from './check-store';
import { type CrashedStart, pageStorage } from './start-marker';

const KEY_PREFIX = 'null3d.calibration:';
const PLAY_KEY_PREFIX = 'null3d.play:';
/** The longest time between two ends at the stored preset that lower it, and the age of one that counts. */
const ENDS_WITHIN_MS = 7 * 24 * 3_600_000;
/** How many page loads the store remembers whose ends it has counted. */
const COUNTED_PAGES = 8;
/** The shortest time in front, in one page load, that forgets an end. */
const LIVED_MS = 600_000;
/** How many times as long as the page load that died another one must last to forget its end. */
const OUTLIVES = 2;
/** The calibrations that vanished without an end after which the game calibrates no more. */
const ATTEMPTS = 3;
/** The starts whose scene never settled after which a later one waits for a short load alone. */
const LONG_LOADS = 2;

/** A check that names the preset to run. */
type CheckWithPreset = PresetCheck & { endedAt: QualityPreset };

/** The end of a game that died during play, in front of the player. */
export interface PlayEnd extends CrashedStart {
	/** The preset that it ran. */
	preset: QualityPreset;
	/** How long that page load had shown the game at the preset, in ms. */
	frontMs: number;
}

/** An end that counted against the stored preset. */
interface CountedEnd {
	/** When the game ended, by the clock. */
	at: number;
	/** How long that page load had shown the game at the preset, in ms. */
	frontMs: number;
}

/** The storage key of the play note of `game`. */
export const playNoteKey = (game: string): string => PLAY_KEY_PREFIX + game;

/** What the store keeps for a game. */
interface StoredCalibration {
	/** The calibration's rounds, and in `endedAt` the preset to run. Absent before one held. */
	check?: CheckWithPreset;
	/** False while the calibration still runs, or when the page left during it. */
	ended: boolean;
	/** The calibrations that began and have not ended, nor been left by the player. */
	attempts: number;
	/** The starts whose scene never settled, so no calibration began. */
	loads: number;
	/**
	 * The last end in front of the player at the stored preset, until a page load clearly outlives
	 * the one that died.
	 */
	lastEnd?: CountedEnd;
	/** The page loads whose ends were counted, the newest last. */
	counted?: number[];
	/**
	 * The page load that vanished during a trial, where the player may have closed it. The game then
	 * calibrates once more, after a start that rests at the preset that held.
	 */
	vanished?: number;
	/** True from the start that finds the vanished trial until the next clean one. */
	resting?: boolean;
	/** The page load whose end lowered the preset, so no later start lowers it for that end again. */
	loweredFor?: number;
}

const NOTHING: StoredCalibration = { ended: false, attempts: 0, loads: 0 };

const isCount = (value: unknown): value is number =>
	Number.isInteger(value) && (value as number) >= 0;

/** True for a check with rounds that names the preset to run. */
function isResult(value: unknown): value is CheckWithPreset {
	const check = value as Partial<PresetCheck> | null;
	return (
		!!check &&
		isPreset(check.from) &&
		isPreset(check.endedAt) &&
		typeof check.targetFps === 'number' &&
		Array.isArray(check.rounds) &&
		check.rounds.length > 0 &&
		check.rounds.every(isRound)
	);
}

const isEnd = (value: unknown): value is CountedEnd => {
	const end = value as Partial<CountedEnd> | null | undefined;
	return Number.isFinite(end?.at) && Number.isFinite(end?.frontMs);
};

/**
 * Browsers that can lose what a page changes in its storage while it leaves, or can quit with the
 * page on screen, and the web view of an app on Android, which the app can throw away at any time.
 */
const ENDS_WITHOUT_WORD = / Gecko\/|Windows|CrOS|X11|; wv\)/;
/** What every browser on a phone or a tablet names, and the web view of an app on iOS does not. */
const BROWSER_NAME = / Safari\//;

/**
 * Whether a note that stays in the storage means that the game died, on a device of `kind` in a
 * browser with `userAgent`. A phone or a tablet hides a page before it closes the browser. A
 * computer's browser can quit with the game on screen, and may keep the note. Firefox loses a removal
 * that comes a few milliseconds after `pagehide`, as from a busy page whose tab closes. An app can
 * throw its web view away with no word.
 */
export const endsTell = (
	kind: DeviceKind,
	userAgent = globalThis.navigator?.userAgent ?? '',
): boolean =>
	kind !== 'desktop' && !ENDS_WITHOUT_WORD.test(userAgent) && BROWSER_NAME.test(userAgent);

/** The stored calibration in `text`, or an empty one for text that is not one. */
function parseCalibration(text: string | null): StoredCalibration {
	if (text === null) return NOTHING;
	try {
		const stored = JSON.parse(text) as Partial<StoredCalibration> | null;
		if (
			!stored ||
			typeof stored.ended !== 'boolean' ||
			![stored.attempts, stored.loads].every(isCount)
		)
			return NOTHING;
		const { check, ended, lastEnd, counted, loweredFor, vanished, resting, ...rest } = stored;
		if (check === undefined ? ended : !isResult(check)) return NOTHING;
		// A damaged note of the ends costs only itself, never the calibration.
		return {
			...(rest as StoredCalibration),
			ended,
			...(check && { check: check as CheckWithPreset }),
			...(isEnd(lastEnd) && { lastEnd }),
			...(Array.isArray(counted) && { counted: counted.filter(Number.isFinite) }),
			...(Number.isFinite(loweredFor) && { loweredFor }),
			...(Number.isFinite(vanished) && { vanished, ...(resting === true && { resting }) }),
		};
	} catch {
		return NOTHING;
	}
}

/** What a stored calibration gives a start. */
export interface CalibrationResult {
	/** The calibration's rounds and its preset, as a reused check. */
	check: PresetCheck;
	/** The crashed starts that lower the preset: those that the stored preset does not answer for. */
	crashes: number;
}

/** How a start reads the stored calibration. */
interface StoreOptions {
	/** Stands in for the page's localStorage in tests. */
	storage?: Storage;
	/** The heaviest preset that the GPU path runs, so a heavier one that is stored runs as that one. */
	highest?: QualityPreset;
	/** False where a page that vanished may be one that the player closed (see `endsTell`). */
	tellsEnds?: boolean;
}

/** The stored calibration of one game, which `key` names. */
export class CalibrationStore {
	private readonly key: string;
	private readonly storage: Storage | undefined;
	private readonly highest: QualityPreset;
	private readonly tellsEnds: boolean;

	constructor(
		private readonly game: string,
		{ storage = pageStorage(), highest = 'ultra', tellsEnds = true }: StoreOptions = {},
	) {
		this.key = KEY_PREFIX + game;
		this.storage = storage;
		this.highest = highest;
		this.tellsEnds = tellsEnds;
	}

	/**
	 * The result that a start after `crashed` crashed starts runs, or undefined when the game has no
	 * result. `end` is the last of them, or the end of a game that died during play. A calibration
	 * that never ended counts only after a crash: the preset that it was about to leave is then the
	 * result, and the crash counts against the trial alone. It is the result for good, but for the
	 * first vanished trial where the player may have closed the page: that start stores no result.
	 * Every end counts once against the stored preset, also when several starts find the same one.
	 */
	read(crashed: number, end?: CrashedStart | PlayEnd): CalibrationResult | undefined {
		if (crashed === 0) this.forgetLeft();
		const { check, ended } = this.stored();
		if (!check) return undefined;
		if (ended) this.countEnd(end);
		else if (!this.rests(end)) {
			this.keepHeld();
			if (end) this.write({ ...this.stored(), counted: [end.page], loweredFor: end.page });
		}
		const { check: kept = check, loweredFor } = this.stored();
		// A preset that this crash lowered already does not answer for it.
		const answered = crashed > 0 && (!ended || (end !== undefined && loweredFor === end.page));
		return { check: { ...kept, reused: true }, crashes: answered ? crashed - 1 : crashed };
	}

	/**
	 * Whether the start that finds the end of a trial only rests at the preset that held, and leaves
	 * the calibration to the next clean start. One trial gets that, where the player may have closed
	 * the page. It stays so for a start that finds the same end again, and after a crash at rest.
	 */
	private rests(end: CrashedStart | undefined): boolean {
		const stored = this.stored();
		if (this.tellsEnds || !end) return false;
		if (stored.vanished === undefined || stored.vanished === end.page)
			this.write({ ...stored, vanished: end.page, resting: true });
		// Storage that refused the note leaves the preset that held as the result.
		return this.stored().resting === true;
	}

	/**
	 * Counts an end of the game against the stored preset, if the game ran at it and no start counted
	 * that end before. The second end within days stores the preset below.
	 */
	private countEnd(end: CrashedStart | PlayEnd | undefined): void {
		const { lastEnd, counted = [], ...stored } = this.stored();
		const { check } = stored;
		if (!check || !end || counted.includes(end.page)) return;
		// An end during play can be a page that the player closed. A crashed start can be one too, but
		// it counts: a game that crashes at each start must not come back at the same preset for ever.
		if (!this.tellsEnds && 'preset' in end) return;
		const runs = this.runs(check);
		const { preset, frontMs } = { preset: runs, frontMs: 0, ...end };
		if (preset !== runs) return;
		// A clock that was set back gives no end that is still to come.
		const now = Date.now();
		const at = Math.min(end.at ?? now, now);
		if (now - at > ENDS_WITHIN_MS) return;
		const pages = { counted: [...counted, end.page].slice(-COUNTED_PAGES) };
		if (!lastEnd || Math.abs(at - lastEnd.at) > ENDS_WITHIN_MS)
			this.write({ ...stored, ...pages, lastEnd: { at, frontMs } });
		else
			this.write({
				...stored,
				...pages,
				check: { ...check, endedAt: lowered(runs, 1) },
				loweredFor: end.page,
			});
	}

	/** The preset that a start runs with the result `check`, on this GPU path. */
	private runs({ endedAt }: CheckWithPreset): QualityPreset {
		return presetIndex(endedAt) > presetIndex(this.highest) ? this.highest : endedAt;
	}

	/** The stored result, for a start that runs the player's pick instead. It counts no end. */
	get result(): CheckWithPreset | undefined {
		const { check, ended } = this.stored();
		return ended ? check : undefined;
	}

	/** True when the storage holds a play note of the game, from a page that lives or that ended. */
	get playNoteStands(): boolean {
		try {
			return !!this.storage?.getItem(playNoteKey(this.game));
		} catch {
			return false;
		}
	}

	/** True when so many calibrations vanished without an end that the game tries no more. */
	get gaveUp(): boolean {
		return this.stored().attempts >= ATTEMPTS;
	}

	/** True when the scene never settled in earlier starts that waited to calibrate. */
	get loadsLong(): boolean {
		return this.stored().loads >= LONG_LOADS;
	}

	/** Starts a calibration, and counts it until it ends. */
	begin(): void {
		this.write({ ...this.blank(), attempts: this.stored().attempts + 1 });
	}

	/**
	 * Forgets a calibration that the page left before it ended, whose rounds a later crash would
	 * take for its own trial's. The calibration still counts as one that vanished.
	 */
	forgetLeft(): void {
		const { ended, check, attempts } = this.stored();
		if (check && !ended) this.write({ ...this.blank(), attempts });
	}

	/**
	 * Hears that the page was hidden or shows again during the calibration. The system often ends a
	 * hidden page with no word, so a calibration counts as vanished only while the page shows.
	 */
	shows(visible: boolean): void {
		const stored = this.stored();
		if (stored.ended) return;
		this.write({ ...stored, attempts: Math.max(0, stored.attempts + (visible ? 1 : -1)) });
	}

	/** Ends a calibration that gave no result, such as one that the player's pick ended. */
	drop(): void {
		if (!this.stored().ended) this.write(this.blank());
	}

	/**
	 * Ends a calibration whose trial will give no more, because its picture froze or its GPU never
	 * came back: the preset that held before it is the result, as after a crash.
	 */
	keepHeld(): void {
		const { check, ended, resting } = this.stored();
		if (check && !ended && !resting) this.write({ ...NOTHING, check, ended: true });
	}

	/**
	 * Hears that a start at the stored preset drew for its first seconds. Where no note covers the
	 * play after them, such a start forgets an end: only crashed starts count there.
	 */
	startLived(): void {
		const { lastEnd, ...stored } = this.stored();
		if (lastEnd && !this.tellsEnds) this.write(stored);
	}

	/**
	 * Hears that one page load has shown the game at `preset` for `frontMs` so far. It forgets an end
	 * only once it clearly outlives the page load that died: a game that fills the memory slowly
	 * dies after about the same time each day.
	 */
	lived(preset: QualityPreset, frontMs: number): void {
		const { lastEnd, ...stored } = this.stored();
		if (!lastEnd || !stored.check || this.runs(stored.check) !== preset) return;
		if (frontMs >= Math.max(LIVED_MS, OUTLIVES * lastEnd.frontMs)) this.write(stored);
	}

	/**
	 * Keeps the calibration's rounds so far with the preset to run, and its result once it `ended`.
	 * A calibration without a measurement gives no result, and the next start calibrates again: the
	 * store then counts a scene that never settled, and counts nothing for a display too slow for the
	 * target `maxTargetFps`.
	 */
	save(check: PresetCheck, ended: boolean, maxTargetFps: number): void {
		const stored = this.stored();
		const { endedAt, rounds } = check;
		if (slowDisplay(check.targetFps, maxTargetFps)) this.drop();
		else if (rounds.length === 0) {
			if (ended) this.write({ ...this.blank(), loads: stored.loads + 1 });
		} else if (endedAt !== undefined)
			this.write({
				...(ended ? NOTHING : { ...this.blank(), loads: 0, attempts: stored.attempts }),
				check: { ...check, endedAt },
				ended,
			});
	}

	/** No calibration, with what the store counts over several of them. */
	private blank(): StoredCalibration {
		const { loads, vanished } = this.stored();
		return { ...NOTHING, loads, ...(vanished !== undefined && { vanished }) };
	}

	private stored(): StoredCalibration {
		try {
			return parseCalibration(this.storage?.getItem(this.key) ?? null);
		} catch {
			return NOTHING;
		}
	}

	private write(stored: StoredCalibration): void {
		try {
			this.storage?.setItem(this.key, JSON.stringify(stored));
		} catch {
			// The next start calibrates again.
		}
	}
}
