// The result of a game's calibration, kept in the page's localStorage: a later start of the game in
// the same browser on the same device runs the preset that the calibration ended at. A preset that
// the player picks in the game's settings wins over it. A start calibrates again, from the stored
// preset, after play showed lasting headroom below the heaviest preset, or once the result is old
// and enough starts ran it. A calibration again that ends at the preset it began from doubles the
// waits for the next one. The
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
// keeps its preset apart, and the next start calibrates again. Where the preset it ended at held, the
// next start begins there and goes on with the preset above, without measuring the held one again.
// After the second such run the heavier preset of the two stays. Each GPU path keeps a result of its
// own, since one path's frame times say nothing of another's: a start that moves to WebGL2 after
// crashes never runs what WebGPU measured. Storage that cannot be read or written counts as empty.

import {
	CALIBRATION_SHORT_LOAD_MS,
	clearlyMisses,
	type KnownSwitches,
	type PresetCheck,
	type PresetCheckRound,
	RECALIBRATE_AGE_MS,
	RECALIBRATE_BACK_OFFS,
	RECALIBRATE_ROOM_MS,
	RECALIBRATE_STARTS,
	SWITCH_TIMES_AGE_MS,
	type SwitchTimes,
	slowestSwitches,
} from '../quality/check';
import { slowLowest } from '../quality/chooser';
import { isPreset, presetIndex, type QualityPreset } from '../quality/presets';
import type { Tier } from '../shared/tier';
import type { QualityStart } from '../sketch/quality';
import { isCheck } from './preset-store';
import { pageStorage, type StartHistory, thisPage } from './start-marker';

const KEY_PREFIX = 'null3d.calibration:';
/** The starts whose scene never settled after which a later one waits for a short load alone. */
const LONG_LOADS = 2;

/** The starts that rest after the first vanished one, after the second in a row, and after any later one. */
const RESTS = [1, 2, 4] as const;

/** A check that names the preset to run. */
type CheckWithPreset = PresetCheck & { endedAt: QualityPreset };

/**
 * `check` of a calibration again that began at `from`, as a result at `from` with the rounds that
 * measured it, where the calibration had climbed above it. A lighter preset stays: the calibration
 * measured the preset it began from, and that preset missed.
 */
function beganAt(check: CheckWithPreset, from: QualityPreset): CheckWithPreset {
	if (presetIndex(check.endedAt) <= presetIndex(from)) return check;
	const climbed = check.rounds.findIndex((round) => round.preset !== from);
	return {
		...check,
		endedAt: from,
		rounds: climbed < 0 ? check.rounds : check.rounds.slice(0, climbed),
	};
}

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
	/** When the result was kept, in ms since the epoch. */
	since?: number;
	/** The starts that ran the result since it was kept. */
	starts?: number;
	/** True once play showed lasting headroom at the result's preset. */
	room?: boolean;
	/** The render scale that play last settled at with the result's preset, in thousandths. */
	scale?: number;
	/** Calibrations again in a row that ended at the preset that they began from. */
	holds?: number;
	/** While a calibration runs again: the preset that it began from. */
	again?: QualityPreset;
	/** What the calibrations that the store saved found of the switches (`StoredSwitches`). */
	switches?: StoredSwitches;
}

/**
 * What the store keeps of the switches. A switch is cold when it is the browser's first switch to
 * its preset: a later one finds its pipelines in the browser's cache, so its time must neither raise
 * nor lower the times. Cold switches only raise them, and they count for `SWITCH_TIMES_AGE_MS` from
 * their last rise. The presets that the browser built mirror its cache, so they never lapse.
 */
interface StoredSwitches {
	/** The presets that the browser built at a switch. */
	built: QualityPreset[];
	/** The slowest cold switches, and when they last rose, in ms since the epoch. */
	times?: SwitchTimes & { since: number };
	/** The preset whose cold switch froze past the limit, until a calibration switches to it again. */
	warm?: QualityPreset;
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

/**
 * `value` as what the store keeps of the switches: a damaged preset list counts as empty, and times
 * that are not valid, or without a valid date, as none.
 */
function storedSwitches(value: unknown): StoredSwitches | undefined {
	const stored = value as
		| { built?: unknown; times?: { since?: unknown }; warm?: unknown }
		| null
		| undefined;
	const built = Array.isArray(stored?.built) ? stored.built.filter(isPreset) : [];
	const times = slowestSwitches([], stored?.times as SwitchTimes | undefined);
	const since = finite(stored?.times?.since);
	const kept = times && since !== undefined ? { ...times, since } : undefined;
	const warm = isPreset(stored?.warm) ? stored.warm : undefined;
	return built.length > 0 || kept || warm
		? { built, ...(kept && { times: kept }), ...(warm && { warm }) }
		: undefined;
}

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
			since: finite(stored.since),
			starts: isCount(stored.starts) ? stored.starts : undefined,
			room: stored.room === true,
			scale: isCount(stored.scale) && stored.scale > 0 ? stored.scale : undefined,
			holds: isCount(stored.holds) ? Math.min(stored.holds, RECALIBRATE_BACK_OFFS) : undefined,
			again: isPreset(stored.again) ? stored.again : undefined,
			switches: storedSwitches(stored.switches),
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
	/**
	 * The render scale that play settled at with the preset, in thousandths, where the start runs
	 * that preset.
	 */
	scale?: number;
}

/** How a start reads the stored calibration. */
interface StoreOptions {
	/** Stands in for the page's localStorage in tests. */
	storage?: Storage;
	/** The GPU path of the start, whose own result the store keeps. */
	tier?: Tier;
	/** This page load, which stands in for the page's own in tests. */
	page?: number;
	/** The clock in ms since the epoch, which tests set. */
	now?: () => number;
}

/** The calibration's part of the quality start, with the preset at which a run it goes on from ended. */
export type CalibrationStart = Pick<
	QualityStart,
	'calibrateTo' | 'calibrationLoadMs' | 'calibrationSwitches' | 'roomMs'
> & { calibrationResumes?: CheckWithPreset };

/**
 * The calibration's part of the quality start of a page whose stored calibration is `store`, from
 * its `plan`: the preset that a calibration climbs to at most (`ceiling`), the shorter load wait of
 * a game that loads long, and the wait for headroom. A start whose engine chooses the preset itself
 * (`chooses`) also takes the unfinished run that its calibration goes on from, and what the stored
 * calibrations know of the switches.
 */
export function calibrationStart(
	store: CalibrationStore,
	plan: CalibrationPlan,
	chooses: boolean,
	ceiling: QualityPreset,
): CalibrationStart {
	const calibrates = plan.calibrates === true;
	const carries = chooses && calibrates;
	return {
		...(calibrates && { calibrateTo: ceiling }),
		...(store.loadsLong && { calibrationLoadMs: CALIBRATION_SHORT_LOAD_MS }),
		...(carries && plan.resumes && { calibrationResumes: plan.resumes }),
		...(carries && plan.switches && { calibrationSwitches: plan.switches }),
		...(plan.roomMs !== undefined && { roomMs: plan.roomMs }),
	};
}

/** What a start does with the stored calibration. */
export interface CalibrationPlan {
	/** The stored result that the start runs, or undefined when it runs none. */
	result?: CalibrationResult;
	/** True when the start calibrates, the first time or again. */
	calibrates: boolean;
	/**
	 * How long play must keep lasting headroom at the stored preset before the next start
	 * calibrates again, in ms, or undefined when no headroom would make it.
	 */
	roomMs?: number;
	/**
	 * In a start that calibrates, the unfinished calibration that it goes on from. The start begins
	 * at the preset that it ended at. Where that preset held, the start tries the preset above first.
	 * Where its time ended before a trial of that preset, the start measures it.
	 */
	resumes?: CheckWithPreset;
	/** In a start that calibrates, what the calibrations that the store keeps found of the switches. */
	switches?: KnownSwitches;
}

/** How a start chooses its preset, which the plan of its calibration follows. */
export interface StartChoice {
	/** True when the engine chooses the preset itself: no page, switch, player or replay fixes it. */
	chooses: boolean;
	/** True when the page's switch asks for a new calibration, whatever is stored. */
	fresh: boolean;
	/** True when the start replays a recording, whose frames must match it, so it measures nothing. */
	replays: boolean;
	/** The preset that the device starts with, before any stored result. */
	from: QualityPreset;
	/** The heaviest preset that a calibration tries. */
	ceiling: QualityPreset;
	/**
	 * True on a device whose GPU may lose a calibration's first frames, which draw at the whole render
	 * scale. The first calibration then waits until play has shown lasting headroom.
	 */
	waitsForRoom?: boolean;
}

/** The stored calibration of one game, which `key` names. */
export class CalibrationStore {
	private readonly key: string;
	private readonly storage: Storage | undefined;
	private readonly page: number;
	private readonly now: () => number;
	/** True in a start that rests, so it neither calibrates nor runs the stored preset. */
	private rested = false;
	/** In a start that calibrates again: the stored preset, which the calibration begins from. */
	private againFrom: QualityPreset | undefined;

	constructor(
		game: string,
		{
			storage = pageStorage(),
			tier = 'webgpu',
			page = thisPage(),
			now = Date.now,
		}: StoreOptions = {},
	) {
		this.key = `${KEY_PREFIX}${tier}:${game}`;
		this.storage = storage;
		this.page = page;
		this.now = now;
	}

	/**
	 * Reads the stored result for a start, and plans its calibration. A start calibrates when the
	 * engine chooses its preset, it crashed in none of the last starts, it does not rest, and it has
	 * a preset to try: the first time when no result is stored, and again from the stored preset
	 * when that is due. A start that runs a stored result below the ceiling watches play for
	 * lasting headroom. So does a start that waits for headroom before the game's first calibration,
	 * and before the next one where Low ran by far too slowly.
	 * A preset that the page, a switch or the player fixes never calibrates.
	 */
	plan(
		history: Omit<StartHistory, 'lastTier'>,
		died: QualityPreset | undefined,
		{ chooses, fresh, replays, from, ceiling, waitsForRoom = false }: StartChoice,
	): CalibrationPlan {
		const result = chooses && !fresh ? this.read(history, died) : undefined;
		const open =
			chooses &&
			!replays &&
			!this.rested &&
			history.crashed === 0 &&
			(from !== 'low' || ceiling !== 'low');
		if (!open) return { result, calibrates: false };
		if (waitsForRoom && !result && !fresh && !this.showedRoom())
			return { result, calibrates: false, roomMs: RECALIBRATE_ROOM_MS };
		const switches = this.knownSwitches();
		const calibrates = { calibrates: true, ...(switches && { switches }) };
		if (!result) return { result, ...calibrates, resumes: fresh ? undefined : this.resumes() };
		// Its age alone never sends a small tablet that ran Low by far too slowly back to the whole
		// render scale, where such a scene can end the page's GPU.
		const slow = waitsForRoom && slowLowest(result.check) && !this.showedRoom();
		if (!slow && this.dueAgain(ceiling)) return { result, ...calibrates };
		return { result, calibrates: false, roomMs: this.roomWait(ceiling) };
	}

	/**
	 * The unfinished calibration that the start goes on from, or undefined: one whose preset held, or
	 * one that stepped down from a preset that missed clearly, without time for a trial of the lighter
	 * one. The start then measures the lighter preset first, and climbs again where it holds with room.
	 */
	private resumes(): CheckWithPreset | undefined {
		const { unfinished } = this.stored();
		if (!unfinished) return undefined;
		const { rounds, endedAt, targetFps } = unfinished;
		const last = rounds.at(-1);
		const steppedDown =
			last !== undefined &&
			presetIndex(last.preset) > presetIndex(endedAt) &&
			clearlyMisses(last, targetFps);
		if (!steppedDown && !rounds.some((round) => round.preset === endedAt)) return undefined;
		return unfinished;
	}

	/**
	 * True when the stored result is due for a calibration again: play showed lasting headroom at
	 * a preset below `ceiling`, or the result is old and enough starts ran it. The start then
	 * calibrates from the stored preset.
	 */
	private dueAgain(ceiling: QualityPreset): boolean {
		const { check, ended, room, since, starts = 0, holds = 0 } = this.stored();
		if (!check || !ended) return false;
		const runs = check.endedAt;
		const backOff = 2 ** holds;
		const due =
			(room === true && presetIndex(runs) < presetIndex(ceiling)) ||
			(since !== undefined &&
				this.now() - since >= RECALIBRATE_AGE_MS * backOff &&
				starts >= RECALIBRATE_STARTS * backOff);
		this.againFrom = due ? runs : undefined;
		return due;
	}

	/**
	 * How long play must keep lasting headroom before the next start calibrates again, in ms, or
	 * undefined where the stored preset is the ceiling already, or the mark is set.
	 */
	private roomWait(ceiling: QualityPreset): number | undefined {
		const { check, ended, room, holds = 0 } = this.stored();
		if (!check || !ended || room || presetIndex(check.endedAt) >= presetIndex(ceiling))
			return undefined;
		return RECALIBRATE_ROOM_MS * 2 ** holds;
	}

	/** True where play showed lasting headroom, or a calibration measured a preset that held. */
	private showedRoom(): boolean {
		const { room, unfinished } = this.stored();
		return room === true || unfinished !== undefined;
	}

	/**
	 * Marks lasting headroom at the preset that plays, which the next start calibrates for: again
	 * from a stored result, or for the first time in a game that has none.
	 */
	markRoom(): void {
		const stored = this.stored();
		if (stored.ended === (stored.check !== undefined) && !stored.room)
			this.write({ ...stored, room: true });
	}

	/**
	 * Keeps the render scale, in thousandths, that play settled at with `preset`, for the starts that
	 * run the stored result. Another preset's scale says nothing of it.
	 */
	markScale(preset: QualityPreset, scale: number): void {
		const stored = this.stored();
		const { check, ended } = stored;
		if (ended && check && check.endedAt === preset && stored.scale !== scale)
			this.write({ ...stored, scale });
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
		// A start counts toward the result's next calibration; a result from before the count began
		// starts its age now.
		const since = ended ? (stored.since ?? this.now()) : stored.since;
		const starts = ended ? (stored.starts ?? 0) + 1 : stored.starts;
		this.write({ ...stored, spares, running, since, starts });
		const scale = crashes === 0 ? stored.scale : undefined;
		return { check: { ...check, reused: true }, crashes, ...(scale && { scale }) };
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
		if (died !== 'low' && stored.ended && stored.check && died === stored.check.endedAt)
			this.write({ ...stored, rests: Math.max(rests, RESTS[0]) });
	}

	/**
	 * Uses up a rest, or else forgets a calibration that the player left or that rested enough. A
	 * calibration again ends at the preset that it began from, as when it gives no result, so the
	 * stored preset and the back-off stay.
	 */
	private restOrForget(): void {
		const { rests = 0, ...stored } = this.stored();
		this.rested = rests > 0;
		if (this.rested) this.write({ ...stored, rests: rests - 1 });
		else if (!stored.ended)
			this.write(
				stored.again && stored.check
					? this.keep(beganAt(stored.check, stored.again))
					: { ...this.blank(), room: stored.room },
			);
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

	/** True in a start that rests, so it must not calibrate. */
	get waits(): boolean {
		return this.rested;
	}

	/** True when the scene never settled in earlier starts that waited to calibrate. */
	get loadsLong(): boolean {
		return this.stored().loads >= LONG_LOADS;
	}

	/**
	 * Starts a calibration in this page load. A calibration again keeps the stored preset as the one
	 * that held, so it stays when the run gives no better result.
	 */
	begin(): void {
		const { againFrom } = this;
		const stored = this.stored();
		this.write(
			againFrom && stored.check
				? { ...this.blank(), check: stored.check, again: againFrom, running: this.page }
				: { ...this.blank(), again: undefined, holds: undefined, running: this.page },
		);
	}

	/**
	 * Hears that this start lived through its first seconds. At the stored preset that ends a row of
	 * page loads that vanished, and nothing else does but a calibration's result.
	 */
	startLived(): void {
		if (this.stored().ended && this.runsHere())
			this.write({ ...this.stored(), running: undefined, vanished: undefined });
	}

	/**
	 * Ends a calibration that gave no result, such as one that the player's pick ended. A
	 * calibration again keeps the preset that held.
	 */
	drop(): void {
		const { check, ended, again } = this.stored();
		if (ended || !this.runsHere()) return;
		this.write(again && check ? this.keep(check) : this.blank());
	}

	/**
	 * Ends a calibration whose trial will give no more, because its picture froze or its GPU never
	 * came back: the preset that held before it is the result, as after a crash.
	 */
	keepHeld(): void {
		const { check, ended } = this.stored();
		if (check && !ended && this.runsHere()) this.write(this.keep(check));
	}

	/** True while this page load calibrates, or plays its first seconds at the stored preset. */
	private runsHere(): boolean {
		return this.stored().running === this.page;
	}

	/**
	 * Keeps the calibration's rounds so far with the preset to run, and its result once it `ended`.
	 * A calibration without a measurement gives no result, and the next start calibrates again: the
	 * store then counts a scene that never settled. It also calibrates once more after the first one that ran out of time,
	 * whose preset the store keeps until then. A calibration again keeps the preset that held when
	 * it gives no result, and a run of it that ran out of time ends there.
	 */
	save(check: PresetCheck, ended: boolean): void {
		const stored = this.stored();
		const { endedAt, rounds } = check;
		if (rounds.length === 0) {
			if (!ended) return;
			if (stored.again) this.drop();
			else this.write({ ...this.blank(), loads: stored.loads + 1 });
		} else if (endedAt !== undefined) {
			const { unfinished } = stored;
			const switches = this.raisedSwitches(check);
			const kept = { ...check, endedAt };
			const next = !ended
				? { ...this.blank(), loads: 0, check: kept }
				: !check.unfinished || stored.again
					? this.keep(kept)
					: unfinished
						? this.keep(heavier(unfinished, kept))
						: { ...NOTHING, unfinished: kept };
			this.write({ ...next, running: this.page, switches });
		}
	}

	/**
	 * `check` as the result that stays, so it no longer says that its time ended too soon. Its age
	 * and starts count from now. A calibration again that ends at the preset it began from backs
	 * off: the next one waits twice as long.
	 */
	private keep(check: CheckWithPreset): StoredCalibration {
		const { again, holds = 0 } = this.stored();
		const same = again !== undefined && check.endedAt === again;
		return {
			...NOTHING,
			check: { ...check, unfinished: undefined },
			ended: true,
			since: this.now(),
			starts: 0,
			holds: same ? Math.min(holds + 1, RECALIBRATE_BACK_OFFS) : 0,
		};
	}

	/** No calibration, with what the store counts over several of them. */
	private blank(): StoredCalibration {
		const { loads, vanished, unfinished, again, holds } = this.stored();
		return { ended: false, loads, vanished, unfinished, again, holds };
	}

	private stored(): StoredCalibration {
		try {
			return parseCalibration(this.storage?.getItem(this.key) ?? null);
		} catch {
			return NOTHING;
		}
	}

	/** The stored slowest cold switches while they are younger than `SWITCH_TIMES_AGE_MS`. */
	private liveTimes(switches: StoredSwitches | undefined): StoredSwitches['times'] {
		const times = switches?.times;
		return times && this.now() - times.since < SWITCH_TIMES_AGE_MS ? times : undefined;
	}

	/** What a start that calibrates builds by: the built presets, and the times that still count. */
	private knownSwitches(): KnownSwitches | undefined {
		const { switches } = this.stored();
		if (!switches) return undefined;
		const times = this.liveTimes(switches);
		return {
			built: switches.built,
			...(times && { times: { switchMs: times.switchMs, pipelineMs: times.pipelineMs } }),
			...(switches.warm && { warm: switches.warm }),
		};
	}

	/**
	 * What the store keeps of the switches with the new rounds of `check`, the ones that it does not
	 * keep already. Each round adds its preset to the built ones, and only a switch to a preset that
	 * the browser had not built raises the times.
	 */
	private raisedSwitches(check: PresetCheck): StoredSwitches | undefined {
		const stored = this.stored();
		const kept = new Set(
			[...(stored.check?.rounds ?? []), ...(stored.unfinished?.rounds ?? [])].map((round) =>
				JSON.stringify(round),
			),
		);
		const built = new Set(stored.switches?.built);
		const live = this.liveTimes(stored.switches);
		const switched = check.rounds.filter(
			(round) => round.switchMs !== undefined && !kept.has(JSON.stringify(round)),
		);
		const cold: Pick<PresetCheckRound, 'switchMs' | 'pipelines'>[] = switched.filter(
			(round) => !built.has(round.preset),
		);
		// A climb's switch that froze past the limit counts as a cold switch of at least its time. The
		// first such freeze of a preset leaves it one retry, as the browser keeps what that build
		// compiled; a calibration that switched to it again uses the retry up.
		const overran = check.times?.overranSwitch;
		if (overran && !built.has(overran.preset)) cold.push(overran);
		const retried = (preset: QualityPreset) =>
			overran?.preset === preset || check.rounds.some((round) => round.preset === preset);
		const pending = stored.switches?.warm;
		const warm =
			overran && !overran.warm && !built.has(overran.preset)
				? overran.preset
				: pending && !retried(pending)
					? pending
					: undefined;
		// Each preset that a round drew had its pipelines built, at a switch or at the start.
		for (const round of check.rounds) built.add(round.preset);
		const times = slowestSwitches(cold, live);
		const rose =
			times !== undefined &&
			(!live || times.switchMs > live.switchMs || times.pipelineMs > live.pipelineMs);
		const since = rose ? this.now() : live?.since;
		return built.size > 0 || (times && since !== undefined) || warm
			? {
					built: [...built],
					...(times && since !== undefined && { times: { ...times, since } }),
					...(warm && { warm }),
				}
			: undefined;
	}

	/** Writes `stored`, which keeps the stored slowest switches where it names none of its own. */
	private write(stored: StoredCalibration): void {
		try {
			const switches = stored.switches ?? this.stored().switches;
			this.storage?.setItem(this.key, JSON.stringify({ ...stored, switches }));
		} catch {
			// The next start calibrates again.
		}
	}
}
