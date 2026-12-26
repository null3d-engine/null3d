// The calibration of a game's first run, which the sketch runner loads when the page asks for it
// and keeps no result yet. It draws the scene that the setup built, before the sketch's first
// update, or the frames of play once the work that the setup named has ended. Its time starts once
// the scene has settled, so a slow download costs the player none of it. It starts at the device's
// own preset and goes up one preset at a time while each holds the target, up to the heaviest that
// the device may run. The first preset that misses ends it, and the last one that held comes back.
// A preset that misses by a little gets a second measurement while time is left, on the way up and
// on the way down, so one hitch does not decide. One that misses clearly gets none.
// Where the device's own preset misses, it goes down instead, one preset at a time, until one holds
// or Low is reached. Each step must gain a tenth on the last preset that the steps kept: where
// none does, the kept preset comes back. A lost GPU counts as a miss. A fixed time limits the
// whole run: shader builds and switches count, and time in the background does not. The limit holds
// whatever the thread that draws does: where its frames stop, the calibration ends a short time
// after the limit, and the preset whose frames stopped counts as one that misses, so the last one
// that held stays. A step down from a preset that missed clearly may measure its lighter preset a
// short time past the limit, since play starts there at the render scale that the trial gives.
// A heavier preset starts only while its shortest trial still fits. Where each preset builds its pipelines
// at the switch, its build must fit too: the pipelines that the start counted for that preset, at
// the slowest time for each pipeline of the cold switches so far, the stored calibrations'
// included, or else the longest such switch, or else the floor that phones measured. A switch to a
// preset that the browser built before finds its pipelines in the cache, so it times no build. A
// build that leaves no time to measure the preset would freeze the frames for nothing. A run that ends with a preset still to
// measure says that it is unfinished. A preset that holds climbs on only while its frame cost
// leaves room for the next preset up, by the least cost ratio of that step that phones measured. The next start goes on from a preset that such a run held:
// it keeps the earlier rounds, counts that preset as held, and tries the one above. The rules and
// the times live in quality/check.ts.

import {
	CALIBRATION_LATE_MS,
	CALIBRATION_TIMING,
	type CalibrationTimes,
	type CalibrationTiming,
	CHECK_SETTLE_WAIT_MS,
	checkTargetFps,
	clearlyMisses,
	floorBuildMs,
	holdsDisplay,
	holdsTarget,
	improved,
	type KnownSwitches,
	type PresetCheck,
	type PresetCheckRound,
	raiseTarget,
	roomAbove,
	roundRate,
	settleIntervalMs,
	slowestSwitches,
} from '../quality/check';
import { lowered, presetIndex, QUALITY_PRESETS, type QualityPreset } from '../quality/presets';
import { RingSums, Role, refreshRate } from '../shared/metrics';
import {
	type CheckHost,
	type CheckStart,
	drawFor,
	drawWhile,
	gpuDelayMs,
	measure,
	settle,
	waitSettled,
} from './preset-check';

/** The least time in ms between two reports of the calibration's progress. */
const REPORT_INTERVAL_MS = 100;

/**
 * The time in ms past the limit after which a frame that has not come ends the calibration: the
 * thread that draws has stopped. It also follows the page's return from the background, while the
 * calibration's clock has not yet left that time out.
 */
const LIMIT_STALL_MS = 1000;

/** How often in ms the watch of the limit looks again while the page is hidden or paused. */
const AWAY_POLL_MS = 250;

/** What the watch of the limit gives once frames stopped past the limit. */
const FRAMES_STOPPED = Symbol('frames stopped');

/** Hears how far the calibration is: the ms that have passed, the limit, and the preset it tests. */
export type CalibrationReporter = (done: number, total: number, preset: QualityPreset) => void;

/**
 * The host with the calibration's own clock, which stands still while the page is hidden or paused.
 * After `begin`, each frame and each `tick` report the progress when a report is due. `begin` takes
 * the ms that the limit counts from before it, and gives the time at which the limit ends. Each
 * frame tells `waits` as it begins to wait. Once `stopped` gives true, no frame draws and nothing
 * reports: a switch that a stall left behind still asks whether to go on when its frame comes, and
 * a report then would reach the page after the calibration's end.
 */
function timedHost(
	host: CheckHost,
	limitMs: number,
	report: CalibrationReporter,
	stopped: () => boolean,
	waits: () => void,
) {
	let away = 0;
	/** The first and the last time that the watch saw the page away, since the frame that runs. */
	let awayFrom: number | undefined;
	let awayTo: number | undefined;
	/** The least hidden time that the clock has not yet left out, since the frame that runs. */
	let hiddenFloor = 0;
	const now = () => host.now() - away;
	let start = Number.POSITIVE_INFINITY;
	let reported = Number.NEGATIVE_INFINITY;
	const begin = (spentMs: number) => {
		start = now() - spentMs;
		tick();
		return start + limitMs;
	};
	const tick = () => {
		if (stopped() || now() < start || now() - reported < REPORT_INTERVAL_MS) return;
		reported = now();
		report(Math.min(now() - start, limitMs), limitMs, host.preset);
	};
	const drawFrame = async () => {
		if (stopped()) return false;
		const resumes = host.resumes();
		const before = host.now();
		hiddenFloor = 0;
		awayFrom = undefined;
		awayTo = undefined;
		waits();
		const drawn = await host.drawFrame();
		if (host.resumes() !== resumes) away += host.now() - before;
		hiddenFloor = 0;
		awayFrom = undefined;
		awayTo = undefined;
		if (stopped()) return false;
		if (drawn) tick();
		return drawn;
	};
	/**
	 * Notes whether the page is away now. The first and the last time that the watch saw it away
	 * give a lower bound of the hidden time that the clock has not yet left out.
	 */
	const sampleAway = () => {
		if (host.away?.() === true) {
			const at = host.now();
			awayFrom ??= at;
			awayTo = at;
			return true;
		}
		if (awayFrom !== undefined && awayTo !== undefined) hiddenFloor += awayTo - awayFrom;
		awayFrom = undefined;
		awayTo = undefined;
		return false;
	};
	const clock: CheckHost = Object.create(host, {
		now: { value: now },
		drawFrame: { value: drawFrame },
	});
	return { clock, tick, begin, sampleAway, hiddenFloor: () => hiddenFloor };
}

/** The preset one step above `preset`, or undefined above `highest`. */
function above(preset: QualityPreset, highest: QualityPreset): QualityPreset | undefined {
	const next = presetIndex(preset) + 1;
	return next <= presetIndex(highest) ? QUALITY_PRESETS[next] : undefined;
}

/** What a trial found. `untested` had no time left, `lost` lost the GPU, and `stopped` the engine. */
type Trial = 'holds' | 'misses' | 'untested' | 'lost' | 'stopped';

/**
 * The share of the full rate, in percent, at or below which a rate that the meter read while the
 * GPU had room counts as a slower display's, though the rate read before was faster: a display
 * that began to save power, as at 30 Hz.
 */
const SLOW_DISPLAY_PERCENT = 50;

/**
 * The longest time, in ms, that the calibration draws on after its warm-up for the page's reading
 * of the display from the scene's frames. Two readings of 32 callbacks each take about 2.7 s at
 * 24 Hz, the slowest rate that a phone runs its display at.
 */
const DISPLAY_READ_WAIT_MS = 3000;

/** The most times that a trial measures a preset which misses. */
const TRIES = 2;

/**
 * Draws frames for `ms`, and resolves with true when the GPU finished each of them within the
 * period of `fps` on average, so a low refresh rate is the display's own and not the GPU's. The
 * delays leave out the time that the news of each finish takes. It resolves with undefined when
 * the engine stopped.
 */
async function lightFor(host: CheckHost, ms: number, fps: number): Promise<boolean | undefined> {
	const completed = new RingSums(host.metrics, Role.Completion);
	if (!(await drawFor(host, ms))) return undefined;
	completed.add();
	const delayMs = gpuDelayMs(host, completed, fps);
	return delayMs !== undefined && delayMs * fps <= 1000;
}

/**
 * The display's rate that the page read from callbacks after the count of its readings was `from`:
 * it draws on until two more readings came, so the second one's whole block of callbacks fell in
 * the scene's frames, for `DISPLAY_READ_WAIT_MS` at most. Resolves with 0 where the page reads no
 * display or no such reading came in time, and with undefined when the engine stopped.
 */
async function pageRate(host: CheckHost, from: number): Promise<number | undefined> {
	if (!host.pageDisplay || from === 0) return 0;
	const end = host.now() + DISPLAY_READ_WAIT_MS;
	const read = () => (host.pageDisplay?.().readings ?? 0) >= from + 2;
	if (!(await drawWhile(host, () => !read() && host.now() < end))) return undefined;
	return read() ? (host.pageDisplay?.().hz ?? 0) : 0;
}

/** What a calibration runs with. */
export interface CalibrationPlan {
	/** The heaviest preset to try. */
	highest: QualityPreset;
	/** Where it begins, as `checkStart` gives it. */
	start: CheckStart;
	/** The longest wait for the scene to settle, in ms, below the calibration's own. */
	loadMs?: number;
	/** The ms of the limit that went by before the calibration, as for reading the display. */
	spentMs?: number;
	/**
	 * Whether the game shows its own view while the calibration measures, as when it calls for the
	 * calibration during play. Elsewhere its loading screen stands, as the guide asks, and a phone
	 * can hold its display slow under it.
	 */
	viewShown?: boolean;
	report?: CalibrationReporter;
	/**
	 * An unfinished calibration of an earlier start whose time ended after its preset held. Where
	 * the start runs that preset, the calibration goes on from it: it keeps the earlier rounds,
	 * counts the preset as held without a trial, and tries the preset above.
	 */
	resumes?: PresetCheck;
	/**
	 * What the device's stored calibrations know of its switches. A start that calibrates again or
	 * goes on from an earlier run finds the presets that it measured before in the browser's cache,
	 * so its own switches to them time no build.
	 */
	switches?: KnownSwitches;
}

/**
 * Calibrates the preset with a plan, as the module's notes say. Each switch hands the page the
 * rounds so far, with the preset to keep should the next one end the tab. Resolves with the rounds
 * and the preset that the engine runs, or undefined when the engine stopped, or when the scene's
 * settling failed while the calibration waited for it. It gives no rounds, and
 * reports nothing, for a scene that never settles. Where the frames stop past the limit, it resolves
 * then with the preset to keep, which the engine does not run yet: `times.stalled` names the preset
 * whose frames stopped, and the caller switches once frames come again.
 */
export async function calibratePreset(
	given: CheckHost,
	{
		highest,
		start,
		loadMs,
		spentMs = 0,
		viewShown = false,
		report = () => {},
		resumes,
		switches,
	}: CalibrationPlan,
): Promise<PresetCheck | undefined> {
	/** True once the calibration has ended, so a run left behind by stopped frames does no more. */
	let stopped = false;
	// The switches of a run left behind change nothing once frames come again.
	const host: CheckHost = Object.create(given, {
		change: {
			value: (check: PresetCheck, to: QualityPreset, building?: () => boolean) =>
				stopped ? Promise.resolve() : given.change(check, to, building),
		},
		back: {
			value: (check: PresetCheck, to: QualityPreset) =>
				stopped ? Promise.resolve() : given.back(check, to),
		},
		hold: { value: () => (stopped ? Promise.resolve() : given.hold()) },
	});
	const timing: CalibrationTiming = { ...CALIBRATION_TIMING, ...host.timing };
	const { clock, tick, begin, sampleAway, hiddenFloor } = timedHost(
		host,
		timing.limitMs,
		report,
		() => stopped,
		() => watch(),
	);
	const trialMs = timing.graceMs + timing.windowMs;
	let end = Number.POSITIVE_INFINITY;
	/** The ms past the limit that the trial after a clear miss may take, once a step down needs them. */
	let lateMs = 0;
	const left = () => end + lateMs - clock.now();
	/** The ms of the limit that have passed. */
	const since = () => Math.round(clock.now() - (end - timing.limitMs));
	let times: Pick<CalibrationTimes, 'readingMs' | 'warmUpMs'> | undefined;
	const rounds: PresetCheckRound[] = [...(resumes?.rounds ?? [])];
	const { from } = resumes ?? start;
	let { targetFps } = start;
	let losses = host.losses();
	/**
	 * The presets whose pipelines the browser built, whose switches then build nothing: the stored
	 * ones, and the one that runs, whose pipelines the start built.
	 */
	const built = new Set([...(switches?.built ?? []), host.preset]);
	/** The longest cold switch of this run and of the device's stored calibrations, in ms. */
	const stored = slowestSwitches([], switches?.times);
	let longestSwitchMs = stored?.switchMs ?? 0;
	/**
	 * The longest time of a cold switch for each pipeline that it built, in ms, of this run and of
	 * the device's stored calibrations.
	 */
	let pipelineMs = stored?.pipelineMs ?? 0;
	/**
	 * The time that the switch to `to` would take to build, in ms: the pipelines that the start
	 * counted for it, at the slowest time for each pipeline of the cold switches of this run and of
	 * the stored calibrations, or else the longest of those switches, or else the floor that phones
	 * measured.
	 */
	const switchBuildMs = (to: QualityPreset): number => {
		const count = host.switchPipelines?.(to);
		if (count !== undefined && pipelineMs > 0) return count * pipelineMs;
		return longestSwitchMs > 0 ? longestSwitchMs : floorBuildMs(count);
	};
	/** True when the GPU was lost since the last call. */
	const lost = () => {
		const before = losses;
		losses = host.losses();
		return losses !== before;
	};
	/** The preset that a climb did not switch to while its builds ahead ran. */
	let unbuilt: QualityPreset | undefined;
	/** The lighter preset that a step down switched to while its builds ahead ran. */
	let builtAtSwitch: QualityPreset | undefined;
	/** The preset that the last trial or switch was of. */
	let trying: QualityPreset | undefined;
	/** The preset of the switch that runs, until it draws at play's rate. */
	let switchingTo: QualityPreset | undefined;
	/** The lighter preset that a late step down switched to, whose trial may end past the limit. */
	let lateTarget: QualityPreset | undefined;
	/** When the switch that runs began, on the calibration's clock. */
	let switchFrom = 0;
	/** The pipelines that the start counted for the switch that runs. */
	let switchCounted = 0;
	/** True once the climb handed a round to the builds ahead as the room's reading after the load. */
	let roomHanded = false;
	/** The last preset that held its trial, or that an earlier run held. */
	let lastHeld: QualityPreset | undefined;
	/** Notes that the preset that runs held. */
	const holds = (): Trial => {
		lastHeld = host.preset;
		return 'holds';
	};
	/** The check that ends at `preset`, `unfinished` when its time ended with a preset to try. */
	const at = (preset: QualityPreset, unfinished = false): PresetCheck => ({
		from,
		targetFps,
		rounds: [...rounds],
		reused: false,
		endedAt: preset,
		...(unfinished && { unfinished }),
		...(times && {
			times: {
				...times,
				leftMs: Math.max(0, Math.round(end - clock.now())),
				...probed(),
				...(unbuilt && { unbuilt }),
				...(builtAtSwitch && { builtAtSwitch }),
			},
		}),
	});
	/** The probe's longest wait for a build stall, where one ran, and the room's reading. */
	const probed = () => {
		const stallProbeMs = host.stallProbeMs?.() ?? 0;
		const room = host.roomReading?.();
		return { ...(stallProbeMs > 0 && { stallProbeMs }), ...(room && { room }) };
	};
	/**
	 * Measures the preset that runs, at most `tries` times while it misses and time is left. The
	 * first round carries `switched`, what the switch to the preset took, where one came first.
	 */
	const trial = async (
		tries: number,
		switched?: Pick<PresetCheckRound, 'switchMs' | 'pipelines' | 'held'>,
	): Promise<Trial> => {
		trying = host.preset;
		let found: Trial = 'untested';
		for (let k = 0; k < tries && left() >= trialMs; k++) {
			const uploadWaitMs = Math.min(timing.uploadWaitMs, left() - trialMs);
			const startMs = since();
			const measured = await measure(clock, { ...timing, uploadWaitMs }, () => left() >= trialMs);
			if (measured === undefined) return 'stopped';
			if (lost()) return 'lost';
			if (measured === null) break;
			targetFps = raiseTarget(targetFps, refreshRate(host.metrics), host.maxTargetFps);
			const round = { ...measured, startMs, endMs: since() };
			rounds.push(k === 0 && switched ? { ...round, ...switched } : round);
			if (holdsTarget(round, targetFps)) return holds();
			// A display slower than the target holds the frames of a preset whose GPU work fits the
			// target, so such a preset holds. The page's own callbacks read the display where another
			// thread draws; elsewhere the meter reads it.
			const displayHz = host.pageDisplay?.().hz || refreshRate(host.metrics);
			if (holdsDisplay(round, displayHz, targetFps)) return holds();
			found = 'misses';
			if (clearlyMisses(round, targetFps)) break;
		}
		return found;
	};
	/**
	 * Switches to `to`, waits until it draws at play's rate, and tries it. The switch stops where no
	 * trial fits any more, which the trial then finds. With `late`, the switch and its trial
	 * may end past the limit.
	 */
	const change = async (
		to: QualityPreset,
		check: PresetCheck,
		tries: number,
		late = false,
	): Promise<Trial> => {
		trying = to;
		switchingTo = to;
		const from = clock.now();
		const builds = host.pipelinesStarted?.() ?? 0;
		// A pipeline that a stall held counted as started when a frame first asked for it, so the
		// count that the start made for the preset gives what the switch builds.
		const counted = host.switchPipelines?.(to) ?? 0;
		switchFrom = from;
		switchCounted = counted;
		if (late) {
			lateTarget = to;
			// The grace and the window of a trial each end with a whole frame, which takes no longer
			// than one of the heavier preset.
			const frameMs = 1000 / roundRate(rounds.at(-1) as PresetCheckRound);
			lateMs = Math.max(0, CALIBRATION_LATE_MS - 2 * frameMs);
			watchUntil(end + lateMs);
		}
		await host.change(check, to, () => {
			tick();
			return left() >= trialMs;
		});
		const waitMs = Math.min(CHECK_SETTLE_WAIT_MS, Math.max(0, left() - trialMs));
		if (!(await settle(clock, waitMs, settleIntervalMs(targetFps)))) return 'stopped';
		switchingTo = undefined;
		if (lost()) return 'lost';
		const switchMs = Math.round(clock.now() - from);
		// A held pipeline started when its frame asked for it, so those that start during the switch
		// come on top of the held ones.
		const pipelines = counted + (host.pipelinesStarted?.() ?? 0) - builds;
		// Only a cold switch times a build, and none lowers the times: a quick one found its
		// pipelines in the cache, or built fewer.
		if (!built.has(to)) {
			longestSwitchMs = Math.max(longestSwitchMs, switchMs);
			if (pipelines > 0) pipelineMs = Math.max(pipelineMs, switchMs / pipelines);
		}
		built.add(to);
		const switched = host.pipelinesStarted ? { switchMs, pipelines } : { switchMs };
		return trial(tries, counted > 0 ? { ...switched, held: counted } : switched);
	};
	/** Ends the calibration back at `to`, which drew before the preset that `found` is of. */
	const back = async (to: QualityPreset, found: Trial): Promise<PresetCheck> => {
		// A new GPU device has no pipelines yet, so the switch then waits for them.
		if (found === 'lost') await host.change(at(to), to);
		else await host.back(at(to), to);
		return at(to, found === 'untested');
	};
	/**
	 * Draws on while the builds ahead of `to` run, where the builds run behind the frames, so the
	 * switch to it builds nothing: a build at the switch is the freeze that the builds ahead remove.
	 * The scene's own builds hold no switch. Resolves with false once the time left would no longer
	 * hold a trial and `reserveMs` beside the wait, and with undefined when the engine stopped.
	 */
	const aheadBuilt = async (to: QualityPreset, reserveMs = 0): Promise<boolean | undefined> => {
		if (host.buildsAtSwitch?.() || !host.aheadBuilding) return true;
		const building = () => host.aheadBuilding?.(to) === true;
		const fits = () => left() >= trialMs + reserveMs;
		if (!(await drawWhile(clock, () => building() && fits()))) return undefined;
		return !building();
	};

	/**
	 * Draws on while the count of the pipelines that the switch to `to` builds is still to come, for
	 * a settling preset's time at most and only while a trial still fits. Resolves with false when the engine stopped.
	 */
	const counted = (to: QualityPreset): Promise<boolean> => {
		const until = clock.now() + CHECK_SETTLE_WAIT_MS;
		const waits = () => clock.now() < until && left() >= trialMs;
		return drawWhile(clock, () => host.countsSwitch?.(to) === true && waits());
	};

	/** The clock's time after which a frame that has not come ends the calibration. */
	let deadline = Number.POSITIVE_INFINITY;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let resumesSeen = host.resumes();
	/** The page's time until which a return from the background holds the watch. */
	let returnedUntil = Number.NEGATIVE_INFINITY;
	let framesStopped = () => {};
	const stopping = new Promise<typeof FRAMES_STOPPED>((resolve) => {
		framesStopped = () => resolve(FRAMES_STOPPED);
	});
	/**
	 * Watches the limit on the page's own time, so frames that stop cannot hold the calibration: once
	 * the deadline has passed and no frame let the calibration end, it ends. Time in the background
	 * does not count, and a return from it gives the calibration's clock the time to leave that out.
	 */
	const watch = () => {
		clearTimeout(timer);
		timer = undefined;
		if (stopped || deadline === Number.POSITIVE_INFINITY) return;
		if (sampleAway()) {
			timer = setTimeout(watch, AWAY_POLL_MS);
			return;
		}
		const resumed = host.resumes();
		if (resumed !== resumesSeen) {
			resumesSeen = resumed;
			returnedUntil = host.now() + LIMIT_STALL_MS;
		}
		// The hidden time that no frame has left out yet does not count, so the clock may pass the
		// deadline by that much at most.
		const hardLeft = deadline - (clock.now() - hiddenFloor());
		const waitMs = Math.min(Math.max(deadline - clock.now(), returnedUntil - host.now()), hardLeft);
		if (waitMs <= 0) framesStopped();
		else timer = setTimeout(watch, Math.min(waitMs, AWAY_POLL_MS));
	};
	/**
	 * Watches for frames that stop a short time past the clock's time `limit`, and never past the
	 * most that a calibration may take.
	 */
	const watchUntil = (limit: number) => {
		deadline = Math.min(limit + LIMIT_STALL_MS, end + CALIBRATION_LATE_MS);
		watch();
	};
	/**
	 * The end where frames stopped past the limit: the preset whose frames stopped misses, and the
	 * last one that held stays, or else the one below the preset that stopped. A step down that
	 * builds at its switch, as the calibration chose, is the safe way and no sign of a heavy preset,
	 * so where its own switch ran past the limit, its preset stays. A climb's switch that builds at
	 * the switch is the calibration's own choice too, and its build says nothing of play: the last
	 * preset that held stays, the run is unfinished, and the switch's time goes to the store. The next
	 * start tries that preset once more where a round fits, as its build then comes from the
	 * browser's cache, and after a second freeze the stored time stops that climb in the estimate.
	 * Only a trial, or a switch that builds nothing, counts
	 * as stalled. Before the limit began, nothing was measured, and the preset that runs stays.
	 */
	const stalledEnd = (): PresetCheck => {
		if (end === Number.POSITIVE_INFINITY) return at(host.preset);
		times ??= { readingMs: Math.round(spentMs), warmUpMs: since() - Math.round(spentMs) };
		const overrunMs = Math.max(0, Math.round(clock.now() - hiddenFloor() - end));
		if (builtAtSwitch !== undefined && switchingTo === builtAtSwitch) {
			const check = at(builtAtSwitch);
			return { ...check, times: { ...(check.times as CalibrationTimes), overrunMs } };
		}
		// The late time ended in the switch to the lightest preset. Play starts there in any case, and
		// the next start measures it.
		if (lateMs > 0 && switchingTo !== undefined && lowered(switchingTo, 1) === switchingTo) {
			const check = at(switchingTo, true);
			return { ...check, times: { ...(check.times as CalibrationTimes), overrunMs } };
		}
		const climbing = switchingTo;
		if (
			climbing !== undefined &&
			lastHeld !== undefined &&
			presetIndex(climbing) > presetIndex(lastHeld) &&
			host.buildsAtSwitch?.() === true &&
			!built.has(climbing)
		) {
			const check = at(lastHeld, true);
			const overranSwitch = {
				preset: climbing,
				switchMs: Math.round(clock.now() - switchFrom),
				...(switchCounted > 0 && { pipelines: switchCounted }),
				...(climbing === switches?.warm && { warm: true as const }),
			};
			return {
				...check,
				times: { ...(check.times as CalibrationTimes), overrunMs, overranSwitch },
			};
		}
		const stalled = trying ?? host.preset;
		// The late step down's target got no round, so the next start measures it.
		const check = at(lastHeld ?? lowered(stalled, 1), stalled === lateTarget);
		return { ...check, times: { ...(check.times as CalibrationTimes), stalled, overrunMs } };
	};

	const flow = async (): Promise<PresetCheck | undefined> => {
		const settleLimitMs = Math.min(timing.settleLimitMs, loadMs ?? timing.settleLimitMs);
		const loadEnd = clock.now() + settleLimitMs;
		watchUntil(loadEnd);
		if (!(await waitSettled(clock, { ...timing, settleLimitMs }))) return undefined;
		// The frame rate of a scene that still loads says nothing about play.
		if (clock.now() >= loadEnd) return at(host.preset);
		// A GPU that was lost while the scene loaded is no trial's.
		lost();
		end = begin(spentMs);
		watchUntil(end);
		const fullFps = checkTargetFps(0, host.maxTargetFps);
		const readingsFrom = viewShown ? (host.pageDisplay?.().readings ?? 0) : 0;
		const light = await lightFor(clock, timing.warmUpMs, fullFps);
		if (light === undefined) return undefined;
		const pageHz = await pageRate(clock, readingsFrom);
		if (pageHz === undefined) return undefined;
		const readingMs = Math.round(spentMs);
		times = { readingMs, warmUpMs: since() - readingMs };
		// A loading screen over the scene lets a phone hold its display slow, so behind one only a
		// faster rate counts, and the governor follows a display that stays slow in play. Where the
		// game's own view shows, the target follows the display's rate as the warm-up's frames, which
		// draw the scene, find it. The page's own frame callbacks measure the display where another
		// thread draws, and the GPU does not hold them back. Elsewhere the meter's callbacks count,
		// which a GPU that falls behind slows. A slower rate read before the calibration counts only
		// where it held through the warm-up. A rate that the meter reads then raises the target where
		// the GPU had room, and sets a slower display's rate. A slow display's own rate is the target,
		// and the presets are measured against it.
		const meterHz = refreshRate(host.metrics);
		if (!viewShown) targetFps = Math.max(targetFps, fullFps, meterHz);
		else if (pageHz > 0) targetFps = pageHz;
		else {
			if (targetFps < fullFps && !(meterHz > 0 && meterHz <= targetFps)) targetFps = 0;
			if (light && meterHz > 0 && meterHz * 100 <= fullFps * SLOW_DISPLAY_PERCENT)
				targetFps = meterHz;
			else if (light || meterHz >= fullFps) targetFps = Math.max(targetFps, meterHz);
		}
		targetFps = checkTargetFps(targetFps, host.maxTargetFps);

		const first = host.preset;
		// An earlier run that ended at a preset without a trial of it leaves that trial to this one.
		const heldBefore =
			resumes?.endedAt === first && resumes.rounds.some((round) => round.preset === first);
		const found = heldBefore ? holds() : await trial(TRIES);
		if (found === 'stopped') return undefined;
		// A resumed run's earlier rounds are no result at a preset that its trial did not measure.
		if (found === 'untested') return at(first, (resumes?.rounds.length ?? 0) > 0);
		// A first preset that misses steps down, one preset at a time, until one holds or Low is
		// reached. Each step is judged against the last preset that the steps kept. A step that gains
		// too little on it is kept only as a way down: a preset that holds without that gain, or a
		// Low that misses without it, gives the kept preset back. So a device that gains nothing from
		// lighter presets keeps its picture, and one whose gain comes from a later step still finds it.
		let current = first;
		let result = found;
		let kept = first;
		let keptRound = rounds.at(-1);
		let keptLost = found === 'lost';
		while (result !== 'holds') {
			const lighter = lowered(current, 1);
			if (lighter === current) return kept === current ? at(current) : back(kept, result);
			// A preset that missed costs every frame of play, so a step down whose builds ahead outlast the
			// wait switches anyway, and builds at the switch, with time left for its trial.
			const ready = await aheadBuilt(lighter, switchBuildMs(lighter));
			if (ready === undefined) return undefined;
			if (!ready) builtAtSwitch = lighter;
			// Play starts at the lighter preset after a clear miss, so its trial gets time past the limit.
			const late =
				lateMs === 0 && keptRound !== undefined && !keptLost && clearlyMisses(keptRound, targetFps);
			const next = await change(lighter, at(lighter), TRIES, late);
			if (next === 'stopped') return undefined;
			// A lighter preset that never got its trial stays: the one before it is known to miss.
			if (next === 'untested') await host.hold();
			const measured = rounds.at(-1);
			const gained =
				keptLost ||
				next === 'untested' ||
				next === 'lost' ||
				!keptRound ||
				!measured ||
				improved(keptRound, measured);
			if (gained) {
				if (next !== 'misses') return at(lighter, next === 'untested' && result === 'misses');
				kept = lighter;
				keptRound = measured;
				keptLost = false;
			} else if (next === 'holds') return back(kept, next);
			current = lighter;
			result = next;
		}

		let held = first;
		for (;;) {
			const next = above(held, highest);
			if (next === undefined) return at(held);
			// A preset whose cost leaves no room for the next one up is the last tried: that trial
			// would only cost the frames of a switch and a miss.
			const round = rounds.findLast((each) => each.preset === held);
			if (round && !roomAbove(round, targetFps)) return at(held);
			// A reading of the room during the load shares the frames with the load, so where it found
			// none, this round after the load replaces it, and the builds ahead begin.
			if (round && !roomHanded) {
				roomHanded = true;
				host.roomAfterLoad?.({ round, targetFps, found: true });
			}
			// Where the preset builds at its switch, the build must fit beside the trial, or the frames
			// would freeze for a preset that no round measures. The second switch to a preset whose
			// cold switch froze builds from the browser's cache, so only its round must fit.
			let buildMs = 0;
			if (host.buildsAtSwitch?.() && next !== switches?.warm) {
				const asked = host.countsSwitch?.(next) === true;
				if (asked && !(await counted(next))) return undefined;
				// A count that never came says nothing of the build, so it counts as one that does not fit.
				const known = !asked || host.countsSwitch?.(next) === false;
				buildMs = known ? switchBuildMs(next) : Number.POSITIVE_INFINITY;
				// The load's reading found no room for this preset, so no frame had counted its pipelines.
				// Where its build does not fit then either, the preset that held is the result: a later
				// start would only spend the visitor's time on it again.
				if (asked && left() < trialMs + buildMs) return at(held);
			}
			if (left() < trialMs + buildMs) return at(held, true);
			const ready = await aheadBuilt(next);
			if (ready === undefined) return undefined;
			if (!ready) {
				unbuilt = next;
				return at(held, true);
			}
			const tried = await change(next, at(held), TRIES);
			if (tried === 'stopped') return undefined;
			if (tried !== 'holds') return back(held, tried);
			held = next;
		}
	};
	const run = flow();
	// A run that frames left behind ends once they come again, or never.
	run.catch(() => {});
	try {
		const ended = await Promise.race([run, stopping]);
		return ended === FRAMES_STOPPED ? stalledEnd() : ended;
	} finally {
		stopped = true;
		clearTimeout(timer);
	}
}
