// The result of a game's calibration, kept in the page's localStorage for good: a later start of the
// game in the same browser on the same device runs the preset that the calibration ended at, and
// never calibrates again. A preset that the player picks in the game's settings wins over it. The
// store also holds a calibration that has not ended: each switch to another preset writes the one
// to keep first, so a start after a page that vanished during a trial knows that one.
// A page can vanish because the game was too heavy, or because the player closed it in a way that the
// page never heard of. Nothing tells the two apart in every browser, so such an end never changes a
// preset for good. After a trial that vanished the game rests at the preset that held, and then
// calibrates again. After a page that vanished in its first seconds at the stored preset it rests one
// preset lower, and then runs the stored one again. It rests for one start, then for two, then for
// four each time, until a calibration ends or a start lives through its first seconds at the stored
// preset. After an end later in play it rests for one start (see play-note.ts).
// A calibration whose time ended before it had measured the next preset is no result yet: the store
// keeps its preset apart, the next start calibrates again, and after the second such run the heavier
// preset of the two stays. Storage that cannot be read or written counts as empty.

import { type PresetCheck, slowDisplay } from '../quality/check';
import { presetIndex, type QualityPreset } from '../quality/presets';
import type { CalibrationCheck } from '../shared/calibration-check';
import { isCheck } from './check-store';
import { pageStorage, type StartHistory, thisPage } from './start-marker';

const KEY_PREFIX = 'null3d.calibration:';
/** The starts whose scene never settled after which a later one waits for a short load alone. */
const LONG_LOADS = 2;

/** The starts that rest after the first vanished one, after the second in a row, and after any later one. */
const RESTS = [1, 2, 4] as const;

/** A check that names the preset to run. */
type CheckWithPreset = PresetCheck & { endedAt: QualityPreset };

/** What the store keeps for a game. */
interface StoredCalibration {
	/** The calibration's rounds, and in `endedAt` the preset to run. Absent before one held. */
	check?: CheckWithPreset;
	/** False while the calibration still runs, or when it ended without a result. */
	ended: boolean;
	/** The starts whose scene never settled, so no calibration began. */
	loads: number;
	/**
	 * The earlier calibration whose time ended before it had measured the next preset. It stays
	 * until a later calibration ends, whatever happens to the ones in between.
	 */
	unfinished?: CheckWithPreset;
	/**
	 * The page load that calibrates, or that began to play at the stored preset, until that start
	 * lives or a later one knows how it ended.
	 */
	running?: number;
	/** How many such page loads vanished one after another. */
	vanished?: number;
	/** The starts that still rest before the next one tries again. */
	rests?: number;
	/** The page load that vanished on trial above the stored preset. Its crash note lowers no start. */
	answersFor?: number;
	/** True while the crashed starts in a row begin with that page load. */
	spares?: boolean;
	/**
	 * The note beside the result: measure without the shader store. It stays until a result is
	 * stored, so a start that is cut off leaves it for the next one.
	 */
	withoutStore?: boolean;
}

const NOTHING: StoredCalibration = { ended: false, loads: 0 };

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

const finite = (value: unknown): number | undefined =>
	Number.isFinite(value) ? (value as number) : undefined;

/** The stored calibration in `text`, or an empty one for text that is not one. */
function parseCalibration(text: string | null): StoredCalibration {
	if (text === null) return NOTHING;
	try {
		const stored = JSON.parse(text) as Partial<StoredCalibration> | null;
		if (!stored || typeof stored.ended !== 'boolean' || !isCount(stored.loads)) return NOTHING;
		const { check, ended, loads } = stored as StoredCalibration;
		if (check === undefined ? ended : !isResult(check)) return NOTHING;
		// A damaged field costs only itself, never the calibration.
		return {
			check,
			ended,
			loads,
			unfinished: isResult(stored.unfinished) ? stored.unfinished : undefined,
			running: finite(stored.running),
			vanished: isCount(stored.vanished) ? stored.vanished : undefined,
			rests: isCount(stored.rests) ? Math.min(stored.rests, Math.max(...RESTS)) : undefined,
			answersFor: finite(stored.answersFor),
			spares: stored.spares === true,
			withoutStore: stored.withoutStore === true ? true : undefined,
		};
	} catch {
		return NOTHING;
	}
}

/** `check` as the result that stays, so it no longer says that its time ended too soon. */
const resultOf = (check: CheckWithPreset): StoredCalibration => ({
	...NOTHING,
	check: { ...check, unfinished: undefined },
	ended: true,
});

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
	/** This page load, which stands in for the page's own in tests. */
	page?: number;
}

/** The stored calibration of one game, which `key` names. */
export class CalibrationStore {
	private readonly key: string;
	private readonly storage: Storage | undefined;
	private readonly highest: QualityPreset;
	private readonly page: number;
	/** True in a start that rests, so it neither calibrates nor runs the stored preset. */
	private rested = false;

	constructor(
		game: string,
		{ storage = pageStorage(), highest = 'ultra', page = thisPage() }: StoreOptions = {},
	) {
		this.key = KEY_PREFIX + game;
		this.storage = storage;
		this.highest = highest;
		this.page = page;
	}

	/**
	 * The result that a start runs, or undefined when the game has none. `crashed` and `page` are the
	 * crash note's history, which a page that the player closed can leave too. `died` is the calibrated
	 * preset at which the game seems to have ended during play. A trial that vanished leaves the preset
	 * that it was about to leave, and the crash counts against the trial alone.
	 */
	read(
		{ crashed, page }: Omit<StartHistory, 'lastTier'>,
		died?: QualityPreset,
	): CalibrationResult | undefined {
		if (page !== undefined && this.stored().running === page) this.vanish();
		// The same end found again, or a crash at rest, uses up no rest.
		else if (crashed === 0) {
			if (died) this.restAfter(died);
			this.restOrForget();
		}
		const stored = this.stored();
		const { check, ended, answersFor } = stored;
		if (!check) return undefined;
		const spares =
			(page !== undefined && page === answersFor) || (crashed > 1 && stored.spares === true);
		const crashes = crashed > 0 ? crashed - (spares ? 1 : 0) : this.rested && ended ? 1 : 0;
		const running = ended && crashes === 0 ? this.page : undefined;
		this.write({ ...stored, spares, running });
		return { check: { ...check, reused: true }, crashes };
	}

	/** Lets this start and perhaps later ones rest, after a page load that vanished. */
	private vanish(): void {
		const { vanished = 0, running, ...stored } = this.stored();
		const rests = RESTS[Math.min(vanished, RESTS.length - 1)] as number;
		this.write({
			...stored,
			vanished: vanished + 1,
			rests: rests - 1,
			// The preset that held before a trial answers for the trial's end.
			answersFor: stored.ended ? stored.answersFor : running,
		});
	}

	/**
	 * Lets this start rest, after an end during play at the preset `died`. Only the preset that the
	 * stored result runs counts, and Low has no lighter one to rest at.
	 */
	private restAfter(died: QualityPreset): void {
		const { rests = 0, ...stored } = this.stored();
		if (died !== 'low' && stored.ended && stored.check && died === this.runs(stored.check))
			this.write({ ...stored, rests: Math.max(rests, RESTS[0]) });
	}

	/** Uses up a rest, or else forgets a calibration that the player left or that rested enough. */
	private restOrForget(): void {
		const { rests = 0, ...stored } = this.stored();
		this.rested = rests > 0;
		if (this.rested) this.write({ ...stored, rests: rests - 1 });
		else if (!stored.ended) this.write(this.blank());
	}

	/** The preset that a start runs with the result `check`, on this GPU path. */
	private runs({ endedAt }: CheckWithPreset): QualityPreset {
		return presetIndex(endedAt) > presetIndex(this.highest) ? this.highest : endedAt;
	}

	/**
	 * The stored result for a start that runs the player's pick instead, or the preset of the
	 * calibration that is still unfinished.
	 */
	get result(): CheckWithPreset | undefined {
		const { check, ended, unfinished } = this.stored();
		return ended ? check : unfinished;
	}

	/** True when a calibration gave a result that stays. */
	get settled(): boolean {
		return this.stored().ended;
	}

	/** True while the calibration asks the next starts to measure without the store. */
	get withoutStore(): boolean {
		return this.stored().withoutStore === true;
	}

	/**
	 * Ends a calibration without a result and leaves the note to measure without the store, which
	 * stays until a result is stored.
	 */
	measureWithoutStore(): void {
		this.write({ ...this.blank(), withoutStore: true });
	}

	/** True in a start that rests, so it must not calibrate. */
	get waits(): boolean {
		return this.rested;
	}

	/** True when the scene never settled in earlier starts that waited to calibrate. */
	get loadsLong(): boolean {
		return this.stored().loads >= LONG_LOADS;
	}

	/** Starts a calibration in this page load. */
	begin(): void {
		this.write({ ...this.blank(), running: this.page });
	}

	/**
	 * Hears that this start lived through its first seconds. At the stored preset that ends a row of
	 * page loads that vanished, and nothing else does but a calibration's result.
	 */
	startLived(): void {
		if (this.stored().ended && this.runsHere())
			this.write({ ...this.stored(), running: undefined, vanished: undefined });
	}

	/** Ends a calibration that gave no result, such as one that the player's pick ended. */
	drop(): void {
		if (!this.stored().ended && this.runsHere()) this.write(this.blank());
	}

	/**
	 * Ends a calibration whose trial will give no more, because its picture froze or its GPU never
	 * came back: the preset that held before it is the result, as after a crash.
	 */
	keepHeld(): void {
		const { check, ended } = this.stored();
		if (check && !ended && this.runsHere()) this.write(resultOf(check));
	}

	/**
	 * Stores no level and leaves the note to measure without the store after a lost GPU that read old
	 * kept shaders. A calibration in progress, including one that waits for the scene, ends without a
	 * result even when an earlier result was settled; a play-time loss leaves that result alone.
	 */
	lostOnOldPieces(calibrating: boolean): void {
		if (calibrating || !this.settled) this.measureWithoutStore();
	}

	/** True while this page load calibrates, or plays its first seconds at the stored preset. */
	private runsHere(): boolean {
		return this.stored().running === this.page;
	}

	/**
	 * Keeps the calibration's rounds so far with the preset to run, and its result once it `ended`.
	 * A calibration without a measurement gives no result, and the next start calibrates again: the
	 * store then counts a scene that never settled, and counts nothing for a display too slow for the
	 * target `maxTargetFps`. It also calibrates once more after the first one that ran out of time,
	 * whose preset the store keeps until then.
	 */
	save(check: CalibrationCheck, ended: boolean, maxTargetFps: number): void {
		const stored = this.stored();
		const { endedAt, rounds } = check;
		if (check.withoutStore) this.measureWithoutStore();
		else if (slowDisplay(check.targetFps, maxTargetFps)) this.drop();
		else if (rounds.length === 0) {
			if (ended) this.write({ ...this.blank(), loads: stored.loads + 1 });
		} else if (endedAt !== undefined) {
			const { unfinished } = stored;
			const kept = { ...check, endedAt };
			const next = !ended
				? { ...this.blank(), loads: 0, check: kept }
				: !check.unfinished
					? resultOf(kept)
					: unfinished
						? resultOf(heavier(unfinished, kept))
						: {
								...NOTHING,
								unfinished: kept,
								...(stored.withoutStore && { withoutStore: true as const }),
							};
			this.write({ ...next, running: this.page });
		}
	}

	/** No calibration, with what the store counts over several of them. */
	private blank(): StoredCalibration {
		const { loads, vanished, unfinished, withoutStore } = this.stored();
		return {
			ended: false,
			loads,
			vanished,
			unfinished,
			...(withoutStore && { withoutStore: true as const }),
		};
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

/** What the shader store host tells and receives at a start. */
export interface StoreStartHost {
	/** True when the previous start read kept shaders and ended as a fault the guard saw. */
	startReadOldPieces(): boolean;
	/** Asks this start's store to read nothing and write nothing. */
	readNothing(): void;
}

/**
 * Applies the shader store's note and crash fact to a start before its first GPU device. A start
 * that finds the note asks the store to read nothing. A start after a crash the guard saw with old
 * pieces stores no level, leaves the note, and does not calibrate. `pending` says that a
 * calibration waits for a result on this start or a later one; false for a start that never
 * calibrates. Returns whether this start calibrates.
 */
export function useShaderStoreAtStart(
	calibration: CalibrationStore | undefined,
	wouldCalibrate: boolean,
	pending: boolean,
	store: StoreStartHost | undefined,
): boolean {
	const crashWithOld = store?.startReadOldPieces() === true;
	const readNothing = calibration?.withoutStore === true;
	if (pending && crashWithOld) calibration?.measureWithoutStore();
	if (readNothing) store?.readNothing();
	return wouldCalibrate && !crashWithOld;
}
