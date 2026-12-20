// The result of a game's calibration, kept in the page's localStorage for good: a later start of the
// game in the same browser on the same device runs the preset that the calibration ended at, and
// never calibrates again. A preset that the player picks in the game's settings wins over it. The
// store also holds a calibration that has not ended: each switch to another preset writes the one
// to keep first, so a start after a tab that died during a trial keeps that one, and never tries
// the heavier one again. A stored preset that crashes twice gives way to the one below it. The
// store counts the calibrations that began and never ended, and the starts whose scene never
// settled. A calibration whose time ended before it had measured the next preset is no result yet:
// the store keeps its preset apart, the next start calibrates again, and after the second such run
// the heavier preset of the two stays. Storage that cannot be read or written counts as empty.

import { type PresetCheck, slowDisplay } from '../quality/check';
import { presetIndex, type QualityPreset } from '../quality/presets';
import { isCheck, loweredCheck } from './check-store';
import { pageStorage } from './start-marker';

const KEY_PREFIX = 'null3d.calibration:';
/** The crashes at the stored preset, with no start that lived in between, that lower it for good. */
const CRASHES_TO_LOWER = 2;
/** The calibrations that vanished without an end after which the game calibrates no more. */
const ATTEMPTS = 3;
/** The starts whose scene never settled after which a later one waits for a short load alone. */
const LONG_LOADS = 2;

/** A check that names the preset to run. */
type CheckWithPreset = PresetCheck & { endedAt: QualityPreset };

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
	 * The earlier calibration whose time ended before it had measured the next preset. It stays
	 * until a later calibration ends, whatever happens to the ones in between.
	 */
	unfinished?: CheckWithPreset;
	/** The crashed starts at the stored preset since the last one that lived. */
	crashes: number;
}

const NOTHING: StoredCalibration = {
	ended: false,
	attempts: 0,
	loads: 0,
	crashes: 0,
};

const isCount = (value: unknown): value is number =>
	Number.isInteger(value) && (value as number) >= 0;

/** True for a check with rounds that names the preset to run. */
const isResult = (value: unknown): value is CheckWithPreset =>
	isCheck(value) && value.endedAt !== undefined;

/**
 * The result of the second calibration, `later`, whose time ended like that of the `earlier` one:
 * the heavier of the two, unless the later one measured the earlier one's preset and left it.
 */
const heavier = (earlier: CheckWithPreset, later: CheckWithPreset): CheckWithPreset =>
	presetIndex(earlier.endedAt) > presetIndex(later.endedAt) &&
	!later.rounds.some((round) => round.preset === earlier.endedAt)
		? earlier
		: later;

/** The stored calibration in `text`, or an empty one for text that is not one. */
function parseCalibration(text: string | null): StoredCalibration {
	if (text === null) return NOTHING;
	try {
		const stored = JSON.parse(text) as Partial<StoredCalibration> | null;
		if (
			!stored ||
			typeof stored.ended !== 'boolean' ||
			![stored.attempts, stored.loads, stored.crashes].every(isCount)
		)
			return NOTHING;
		const { check, ended, unfinished } = stored;
		return (check === undefined ? !ended : isResult(check)) &&
			(unfinished === undefined || isResult(unfinished))
			? (stored as StoredCalibration)
			: NOTHING;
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

/** The stored calibration of one game, which `key` names. */
export class CalibrationStore {
	private readonly key: string;

	/** `storage` stands in for the page's localStorage in tests. */
	constructor(
		key: string,
		private readonly storage: Storage | undefined = pageStorage(),
	) {
		this.key = KEY_PREFIX + key;
	}

	/**
	 * The result that a start after `crashed` crashed starts runs, or undefined when the game has no
	 * result. A calibration that never ended counts only after a crash: the preset that it was about
	 * to leave is then the result, for good, and the crash counts against the trial alone. Where the
	 * game gave up calibrating, the preset of one that ran out of time is the result. A start reads
	 * it once, since each call after a crash counts that crash against the stored preset.
	 */
	read(crashed: number): CalibrationResult | undefined {
		if (crashed === 0) {
			this.forgetLeft();
			const { unfinished } = this.stored();
			if (unfinished && this.gaveUp) this.keep(unfinished);
		}
		const stored = this.stored();
		const { check, ended } = stored;
		if (!check) return undefined;
		const result = (kept: PresetCheck, crashes: number) => ({
			check: { ...kept, reused: true },
			crashes,
		});
		if (!ended) {
			this.keepHeld();
			return result(check, crashed - 1);
		}
		if (crashed === 0) return result(check, 0);
		const crashes = stored.crashes + 1;
		if (crashes < CRASHES_TO_LOWER) {
			this.write({ ...stored, crashes });
			return result(check, crashed);
		}
		const kept = loweredCheck(check);
		this.write({ ...stored, check: kept, crashes: 0 });
		return result(kept, crashed - 1);
	}

	/**
	 * The stored result for a start that runs the player's pick instead, or the preset of the
	 * calibration that is still unfinished. It counts no crash.
	 */
	get result(): CheckWithPreset | undefined {
		const { check, ended, unfinished } = this.stored();
		return ended ? check : unfinished;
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
		const { attempts } = this.stored();
		this.write({ ...this.blank(), attempts: attempts + 1 });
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
		const { check, ended } = this.stored();
		if (check && !ended) this.keep(check);
	}

	/** Hears that a start at the stored preset drew for its first seconds, so it does not crash. */
	lived(): void {
		const stored = this.stored();
		if (stored.crashes > 0) this.write({ ...stored, crashes: 0 });
	}

	/**
	 * Keeps the calibration's rounds so far with the preset to run, and its result once it `ended`.
	 * A calibration without a measurement gives no result, and the next start calibrates again: the
	 * store then counts a scene that never settled, and counts nothing for a display too slow for the
	 * target `maxTargetFps`. It also calibrates once more
	 * after the first one that ran out of time, whose preset the store keeps until then.
	 */
	save(check: PresetCheck, ended: boolean, maxTargetFps: number): void {
		const stored = this.stored();
		const { endedAt, rounds } = check;
		if (slowDisplay(check.targetFps, maxTargetFps)) this.drop();
		else if (rounds.length === 0) {
			if (ended) this.write({ ...this.blank(), loads: stored.loads + 1 });
		} else if (endedAt !== undefined) {
			const { attempts, unfinished } = stored;
			const kept = { ...check, endedAt };
			if (!ended) this.write({ ...NOTHING, check: kept, attempts, unfinished });
			else if (!check.unfinished) this.keep(kept);
			else if (!unfinished) this.write({ ...NOTHING, unfinished: kept });
			else this.keep(heavier(unfinished, kept));
		}
	}

	/** Makes `check` the result, for good, so it no longer says that its time ended too soon. */
	private keep(check: CheckWithPreset): void {
		this.write({ ...NOTHING, check: { ...check, unfinished: undefined }, ended: true });
	}

	/** No calibration, with what the store counts over several starts of the scene. */
	private blank(): StoredCalibration {
		const { loads, unfinished } = this.stored();
		return { ...NOTHING, loads, unfinished };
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
