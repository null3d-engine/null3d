// The rules that judge a game on a device: what one run says, what all runs of one phone say, and
// whether the runs support a memory rule for Google Play. Every function takes result files that
// are already read, and none reaches a device, so a test can hand each one a made-up run.

import { LEVELS, NOT_TOLD } from './device-run.js';

/** @import { DeviceRun, GpuPath } from './device-run.js' */

/** The numbers behind the answers. */
export const RUN_LIMITS = {
	/** The seconds of a run that can show that a game works. */
	seconds: 600,
	/** The seconds after which a shorter run can show that a game is too slow. */
	slowSeconds: 120,
	/** The lowest mean frame rate, unless the game names its own. */
	fps: 30,
	/** The last seconds of a run, in which memory must not grow. */
	growthSeconds: 300,
	/** How far memory may grow in that time, in MiB. */
	growthMb: 32,
	/** The least number of memory readings in that time. */
	growthReadings: 8,
	/** How many times a phone must close the game at one level before the answer is sure. */
	closes: 2,
	/** How many models must close the game before a memory rule rests on them. */
	models: 2,
};

/**
 * Google Play's limits on the anonymous and swapped memory of a game in the foreground, by the
 * phone's total memory, all in MiB. They count on Android 13 and later, and Play's page gives the
 * day from which they count: https://developer.android.com/games/optimize/vitals. A phone between
 * two rows takes the row that its memory falls in, and a phone outside every row has no limit.
 * @type {readonly { fromMb: number, toMb: number, limitMb: number }[]}
 */
export const PLAY_MEMORY = [
	{ fromMb: 3200, toMb: 4800, limitMb: 2304 },
	{ fromMb: 4800, toMb: 6800, limitMb: 2816 },
	{ fromMb: 6800, toMb: 9216, limitMb: 3584 },
	{ fromMb: 9216, toMb: 14336, limitMb: 4096 },
	{ fromMb: 14336, toMb: 18432, limitMb: 5120 },
];

/** The first Android version on which Play's memory limits count. */
const PLAY_MEMORY_ANDROID = 13;

/**
 * Play's memory limit for a game on a phone, or null when Play sets none for it.
 *
 * @param {number} phoneMb The phone's total memory.
 * @returns {number | null}
 */
export const playMemoryLimitMb = (phoneMb) =>
	PLAY_MEMORY.find(({ fromMb, toMb }) => phoneMb >= fromMb && phoneMb < toMb)?.limitMb ?? null;

/** @type {(values: readonly number[]) => number} */
const median = (values) =>
	/** @type {number} */ ([...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]);

/**
 * How far memory grew between two times of a run: the median of the last quarter of the readings
 * less that of the first quarter, so that one high reading changes nothing. Null when too few
 * readings lie between the times.
 *
 * @param {readonly (readonly [number, number])[]} readings Pairs of a second and the memory then.
 * @param {number} from The first second that counts.
 * @param {number} to The last second that counts.
 * @returns {number | null}
 */
export function memoryGrowth(readings, from, to) {
	const held = readings
		.filter(([second]) => second >= from && second <= to)
		.map(([, amount]) => amount);
	if (held.length < RUN_LIMITS.growthReadings) return null;
	const quarter = Math.floor(held.length / 4);
	return median(held.slice(-quarter)) - median(held.slice(0, quarter));
}

/**
 * What a run or a device shows:
 *
 * - `works`, and `works-over-play-limit` when an app holds more memory than Play allows on it
 * - `works-memory-grows`: the memory still grew at the end, so the game must be repaired first
 * - `slow`: below the game's lowest frame rate
 * - `closed-low-memory`, and `closed-app-limit` for Android's limit on one app's memory
 * - `closed-perhaps-memory` on a phone that cannot tell an end for low memory, and `closed-unknown`
 * - `game-fault` and `engine-fault`, which are never a reason to exclude a phone
 * - `unstable`, for a phone on which some runs worked and others did not
 * - `not-known`
 *
 * @typedef {'works' | 'works-over-play-limit' | 'works-memory-grows' | 'slow' | 'closed-low-memory' | 'closed-app-limit' | 'closed-perhaps-memory' | 'closed-unknown' | 'game-fault' | 'engine-fault' | 'unstable' | 'not-known'} AnswerKind
 */

/** @typedef {{ kind: AnswerKind, text: string }} Answer */

/** @type {(kind: AnswerKind, text: string) => Answer} */
const answer = (kind, text) => ({ kind, text });

/** The ends that Android gives for low memory or for its limit on one app. */
const MEMORY_CLOSES = /** @type {ReadonlySet<AnswerKind>} */ (
	new Set(['closed-low-memory', 'closed-app-limit'])
);
/** Every end that closed the game from outside, the surest reason first. */
const CLOSES = /** @type {const} */ ([
	'closed-low-memory',
	'closed-app-limit',
	'closed-perhaps-memory',
	'closed-unknown',
]);
/** The answers of a phone on which the game played on, at whatever speed. */
const OPEN = /** @type {ReadonlySet<AnswerKind>} */ (
	new Set(['works', 'works-over-play-limit', 'works-memory-grows', 'slow'])
);
const WORKS = /** @type {ReadonlySet<AnswerKind>} */ (new Set(['works', 'works-over-play-limit']));

/** Android's exit reasons that tell nothing about the game: a person, an update or the app itself. */
const OUTSIDE_REASONS = /** @type {ReadonlySet<string>} */ (
	new Set([
		'DEPENDENCY_DIED',
		'EXIT_SELF',
		'PACKAGE_STATE_CHANGE',
		'PACKAGE_UPDATED',
		'PERMISSION_CHANGE',
		'USER_REQUESTED',
		'USER_STOPPED',
	])
);

/** The signal that ends a process at once, which Android also sends when memory is short. */
const KILL_SIGNAL = 9;

/**
 * What an error, a crash or an app that did not answer shows, from whose code failed. `otherwise` is
 * the answer when nothing tells that.
 * @type {(end: DeviceRun['end'], what: string, otherwise: Answer) => Answer}
 */
function faultAnswer({ at, code }, what, otherwise) {
	if (at === 'game') return answer('game-fault', `${what} in the game's own code`);
	if (code !== NOT_TOLD)
		return answer(
			'engine-fault',
			`${what} ${code}: look it up first, and report it to null3D if its page does not explain it`,
		);
	return at === 'engine'
		? answer('engine-fault', `${what} in the engine: report it to null3D`)
		: otherwise;
}

/** What Android's record of the app's end shows. @type {(end: DeviceRun['end']) => Answer} */
function exitAnswer(end) {
	const { reason, signal, inFront, tellsLowMemory } = end;
	const closed = answer('closed-unknown', `closed, reason unknown (${reason})`);
	if (OUTSIDE_REASONS.has(reason))
		return answer('not-known', `ended by the player, an update or the app itself (${reason})`);
	if (reason === 'CRASH') return faultAnswer(end, 'crash', closed);
	if (reason === 'CRASH_NATIVE')
		return faultAnswer(
			end,
			'crash',
			answer('engine-fault', 'crash in native code: report it to null3D'),
		);
	if (reason === 'ANR') return faultAnswer(end, 'no answer', closed);
	if (inFront !== true)
		return answer(
			'not-known',
			inFront === false
				? 'closed while it was not in front, as Android does with every app'
				: 'closed, and the phone does not tell whether the game was in front',
		);
	if (reason === 'LOW_MEMORY') return answer('closed-low-memory', 'closed for low memory');
	if (reason === 'MEMORY_LIMITER')
		return answer(
			'closed-app-limit',
			"closed, over Android's memory limit for one app: make the game smaller first",
		);
	if (reason === 'SIGNALED' && signal === KILL_SIGNAL && tellsLowMemory === false)
		return answer('closed-perhaps-memory', 'closed, perhaps for memory');
	return closed;
}

/** The first number of a version. @type {(version: string) => number} */
const major = (version) => Number.parseInt(version, 10);

/**
 * What a run shows that the player or the tool ended.
 * @type {(run: DeviceRun, least: number) => Answer}
 */
function finishedAnswer(run, least) {
	const { seconds, first, last, memory, level, device } = run;
	if (run.build !== 'production')
		return answer('not-known', 'a build for development, which tells nothing about the speed');
	if (run.leftFront > 0)
		return answer('not-known', `the player left the game ${run.leftFront} times during the run`);
	if (first === NOT_TOLD || last === NOT_TOLD)
		return answer('not-known', 'the run did not measure its first and its last minute');
	const rates = `${first.fps.toFixed(1)} frames a second in the first minute and ${last.fps.toFixed(1)} in the last, at ${level}`;
	// A display gives a little less than its whole rate, so the rates count as whole frames.
	const slow = (/** @type {{ fps: number }} */ { fps }) => Math.round(fps) < least;
	if (slow(last) && seconds >= RUN_LIMITS.slowSeconds) return answer('slow', `too slow: ${rates}`);
	if (seconds < RUN_LIMITS.seconds)
		return answer(
			'not-known',
			`the run lasted ${Math.floor(seconds)} s, and ${RUN_LIMITS.seconds} are needed`,
		);
	if (slow(first)) return answer('slow', `slow at the start: ${rates}`);
	const growth =
		memory === NOT_TOLD ? null : memoryGrowth(memory, seconds - RUN_LIMITS.growthSeconds, seconds);
	if (memory === NOT_TOLD || growth === null)
		return answer('not-known', 'the run has too few memory readings in its last minutes');
	if (growth > RUN_LIMITS.growthMb)
		return answer(
			'works-memory-grows',
			`works, but its memory grew by ${Math.round(growth)} MB in the last ${RUN_LIMITS.growthSeconds / 60} minutes: repair that first`,
		);
	const limit =
		run.kind === 'app' &&
		device.memoryMb !== NOT_TOLD &&
		device.system === 'Android' &&
		major(device.systemVersion) >= PLAY_MEMORY_ANDROID
			? playMemoryLimitMb(device.memoryMb)
			: null;
	const most = memory.reduce((highest, [, amount]) => Math.max(highest, amount), 0);
	if (limit !== null && most > limit)
		return answer(
			'works-over-play-limit',
			`works, over Google's memory limit: ${Math.round(most)} MB of ${limit}; ${rates}`,
		);
	return answer('works', `works: ${rates}`);
}

/**
 * What one run shows.
 *
 * @param {DeviceRun} run
 * @param {number} [least] The game's lowest frame rate.
 * @returns {Answer}
 */
export function answerOfRun(run, least = RUN_LIMITS.fps) {
	if (run.device.emulator === true)
		return answer('not-known', 'an emulator, which tells nothing about a phone');
	switch (run.end.how) {
		case 'finished':
			return finishedAnswer(run, least);
		case 'exit':
			return exitAnswer(run.end);
		case 'restarted':
			return answer('closed-unknown', 'the page went silent and started anew, reason unknown');
		case 'silent':
			return answer('not-known', 'the connection ended during the run');
		case 'error':
			return faultAnswer(
				run.end,
				'error',
				answer('closed-unknown', 'ended by an error of unknown origin'),
			);
	}
}

/** @typedef {{ game: string, engine: string }} Versions */

/**
 * The versions of the newest run, or null without a run.
 *
 * @param {readonly DeviceRun[]} runs
 * @returns {Versions | null}
 */
export function newestVersions(runs) {
	const [first, ...more] = runs;
	if (!first) return null;
	const newest = more.reduce(
		(held, run) => (Date.parse(run.date) > Date.parse(held.date) ? run : held),
		first,
	);
	return { game: newest.game.version, engine: newest.engine.version };
}

/** @type {(run: DeviceRun, versions: Versions) => boolean} */
const isOf = (run, { game, engine }) => run.game.version === game && run.engine.version === engine;

/** The answers of one run, from the one that weighs most to the one that weighs least. */
const WEIGHT = /** @type {readonly AnswerKind[]} */ ([
	...CLOSES,
	'engine-fault',
	'game-fault',
	'slow',
	'works-memory-grows',
	'works-over-play-limit',
	'works',
	'not-known',
]);
/** The answer that weighs most. @type {(answers: readonly Answer[]) => Answer | undefined} */
const worstOf = (answers) =>
	WEIGHT.flatMap((kind) => answers.find((one) => one.kind === kind) ?? [])[0];
/** @type {(kind: AnswerKind) => boolean} */
const isClose = (kind) => /** @type {readonly AnswerKind[]} */ (CLOSES).includes(kind);
/** @type {(answers: readonly Answer[], kind: AnswerKind) => number} */
const countOf = (answers, kind) => answers.filter((one) => one.kind === kind).length;

/**
 * What the answers of one device's runs show together. The runs that tell something count. A device
 * works when each of them worked, and it is unstable when some did. A close is sure only when it
 * came twice with the same reason.
 *
 * @param {readonly Answer[]} answers
 * @returns {(Answer & { sure: boolean }) | null} Null when no run tells anything.
 */
function together(answers) {
	const counted = answers.filter(({ kind }) => kind !== 'not-known');
	const worst = worstOf(counted);
	if (!worst) return null;
	const worked = counted.filter(({ kind }) => WORKS.has(kind)).length;
	if (worked > 0 && worked < counted.length) {
		const others = `it worked in ${worked} of ${counted.length} runs, and another was ${worst.text}`;
		return { kind: 'unstable', text: `unstable: ${others}`, sure: true };
	}
	if (!isClose(worst.kind)) return { ...worst, sure: true };
	const twice = CLOSES.find((kind) => countOf(counted, kind) >= RUN_LIMITS.closes);
	const sure = twice && counted.find(({ kind }) => kind === twice);
	return sure
		? { ...sure, sure: true }
		: { kind: worst.kind, text: `${worst.text}, once: run it again`, sure: false };
}

/**
 * What all runs of one device show together, at one level and on one GPU path.
 *
 * @param {readonly DeviceRun[]} runs Runs of one device, level and GPU path.
 * @param {Versions} versions The versions that the answer is for.
 * @param {number} [least] The game's lowest frame rate.
 * @returns {Answer & { sure: boolean }} `sure` is false while the device needs another run.
 */
export function answerOfDevice(runs, versions, least = RUN_LIMITS.fps) {
	const answers = runs.filter((run) => isOf(run, versions)).map((run) => answerOfRun(run, least));
	const shown = together(answers);
	if (shown) return shown;
	const before = newestVersions(
		runs.filter((run) => !isOf(run, versions) && WORKS.has(answerOfRun(run, least).kind)),
	);
	const unknown = before
		? answer(
				'not-known',
				`worked with version ${before.game} on engine ${before.engine}: run it again`,
			)
		: (answers[0] ?? answer('not-known', 'no run of this version'));
	return { ...unknown, sure: false };
}

/**
 * A device as a suggestion names it.
 *
 * @typedef {object} NamedDevice
 * @property {string} name The maker, the model and the memory, since one model can have two sizes.
 * @property {number} memoryMb
 * @property {string} text What the device showed.
 */

/**
 * What the runs on one GPU path say about a memory rule for Google Play. Without a rule, `text`
 * says why and what to do next.
 *
 * @typedef {object} MemoryRule
 * @property {GpuPath} path
 * @property {number | null} belowMb Exclude phones with less memory than this, or null for no rule.
 * @property {string} text
 * @property {readonly NamedDevice[]} failed The phones that closed the game for memory at the
 *   lowest level.
 * @property {readonly NamedDevice[]} shutOut Every tested phone that the rule shuts out.
 * @property {readonly NamedDevice[]} notCovered Phones above the limit that closed for a reason that
 *   may be memory. The rule does not help them.
 */

/**
 * The runs of one device as the memory rule reads them: one model with one size of memory.
 *
 * @typedef {object} Device
 * @property {string} name
 * @property {number} memoryMb
 * @property {number | undefined} limit Play's lowest limit above its memory.
 * @property {boolean} told False when the phone does not tell its model.
 * @property {{ run: DeviceRun, answer: Answer }[]} runs
 */

/**
 * Whether a run shows that the game can stay open on its phone. A run that tells too little for an
 * answer, such as one without memory readings, shows it too when it lasted as long as a full run and
 * the player or the tool ended it.
 *
 * @type {(one: { run: DeviceRun, answer: Answer }) => boolean}
 */
const stayedOpen = ({ run: { end, seconds }, answer: { kind } }) =>
	OPEN.has(kind) ||
	(seconds >= RUN_LIMITS.seconds &&
		(end.how === 'finished' || (end.how === 'exit' && OUTSIDE_REASONS.has(end.reason))));

/** Play's lowest memory limit above an amount. @type {(memoryMb: number) => number | undefined} */
const limitAbove = (memoryMb) => PLAY_MEMORY.find(({ fromMb }) => fromMb > memoryMb)?.fromMb;

/** @type {(devices: readonly Device[]) => string} */
const namesOf = (devices) => devices.map(({ name }) => name).join(', ');
/** @type {(device: Device) => NamedDevice} */
const namedDevice = ({ name, memoryMb, runs }) => ({
	name,
	memoryMb,
	text: worstOf(runs.map((one) => one.answer))?.text ?? '',
});

/**
 * The Android apps' runs that a memory rule may read, by device: those of the production build in
 * the given versions, on real phones that tell their memory. One phone may write its maker, or the
 * case of its model's name, in two ways, so the model in small letters and the class of its memory
 * tell one device from another.
 *
 * @type {(runs: readonly DeviceRun[], versions: Versions, least: number) => Device[]}
 */
function devicesOf(runs, versions, least) {
	/** @type {Map<string, Device>} */
	const devices = new Map();
	for (const run of runs) {
		const { maker, model, memoryMb, system, emulator } = run.device;
		const counts = run.kind === 'app' && system === 'Android' && run.build === 'production';
		if (!counts || emulator === true || memoryMb === NOT_TOLD || !isOf(run, versions)) continue;
		const limit = limitAbove(memoryMb);
		const told = model !== NOT_TOLD;
		const who = told ? (maker === NOT_TOLD ? model : `${maker} ${model}`) : 'a phone of no name';
		const key = `${model.toLowerCase()} ${limit}`;
		const held = devices.get(key) ?? {
			name: `${who} (${(memoryMb / 1024).toFixed(1)} GB)`,
			memoryMb,
			limit,
			told,
			runs: [],
		};
		held.runs.push({ run, answer: answerOfRun(run, least) });
		devices.set(key, held);
	}
	return [...devices.values()];
}

/**
 * The memory rule for Google Play that the runs of an app support, for each GPU path on which a
 * phone closed the game for memory. A rule needs phones that closed at the lowest level, since a
 * phone that closes at a higher one may still play. It stands only when no phone below its limit
 * stayed open, at any speed, level or GPU path, because a store rule shuts a phone out from all.
 *
 * @param {readonly DeviceRun[]} runs
 * @param {Versions} versions
 * @param {number} [least] The game's lowest frame rate.
 * @returns {MemoryRule[]}
 */
export function memoryRules(runs, versions, least = RUN_LIMITS.fps) {
	const devices = devicesOf(runs, versions, least);
	const paths = new Set(
		devices.flatMap((device) =>
			device.runs
				.filter(({ answer: { kind } }) => MEMORY_CLOSES.has(kind))
				.map(({ run }) => run.gpu.path),
		),
	);
	return [...paths].map((path) => memoryRuleOn(path, devices));
}

/** @type {(path: GpuPath, devices: readonly Device[]) => MemoryRule} */
function memoryRuleOn(path, devices) {
	/** The runs of a device on this path, at one level or at all. @type {(device: Device, level?: string) => Device['runs']} */
	const runsHere = (device, level) =>
		device.runs.filter(({ run }) => run.gpu.path === path && (!level || run.level === level));
	/** @type {(device: Device, level?: string) => Answer[]} */
	const here = (device, level) => runsHere(device, level).map((one) => one.answer);
	/** @type {(device: Device, level?: string) => boolean} */
	const closedHere = (device, level) =>
		here(device, level).some(({ kind }) => MEMORY_CLOSES.has(kind));
	const openAtLow = (/** @type {Device} */ device) => runsHere(device, 'low').some(stayedOpen);
	const everOpen = (/** @type {Device} */ device) => device.runs.some(stayedOpen);

	const failed = devices.filter((device) => closedHere(device, 'low'));
	/** @type {(text: string) => MemoryRule} */
	const none = (text) => ({
		path,
		belowMb: null,
		text,
		failed: failed.map(namedDevice),
		shutOut: [],
		notCovered: [],
	});

	if (failed.length === 0) {
		const closed = devices.filter((device) => closedHere(device));
		const untried = closed.filter((device) => !openAtLow(device));
		return none(
			untried.length > 0
				? `start ${namesOf(untried)} at the Low level and run again`
				: `${namesOf(closed)} stayed open at the Low level: let the game start there at Low`,
		);
	}
	const unstable = failed.filter(openAtLow);
	if (unstable.length > 0)
		return none(
			`${namesOf(unstable)} closed in some runs only, so a memory limit does not separate good from bad: find out what differs between its runs`,
		);
	const once = failed.filter(
		(device) =>
			!CLOSES.some(
				(kind) =>
					MEMORY_CLOSES.has(kind) && countOf(here(device, 'low'), kind) >= RUN_LIMITS.closes,
			),
	);
	if (once.length > 0) return none(`${namesOf(once)} closed for memory once: run it again`);
	const nameless = failed.filter((device) => !device.told);
	if (nameless.length > 0)
		return none('a phone that closed does not tell its model, so nobody can count the models');

	const most = Math.max(...failed.map((device) => device.memoryMb));
	const against = devices.filter((device) => device.memoryMb <= most && everOpen(device));
	if (against.length > 0)
		return none(
			`no memory limit separates the phones: ${namesOf(failed)} closed, and ${namesOf(against)} stayed open with as much memory or less. Test more phones`,
		);
	const growing = devices.filter((device) =>
		device.runs.some(({ answer: { kind } }) => kind === 'works-memory-grows'),
	);
	if (growing.length > 0)
		return none(`the memory still grows on ${namesOf(growing)}: repair that first`);

	const belowMb = limitAbove(most);
	if (belowMb === undefined)
		return none('phones with the most memory closed too, so no memory limit can help');
	const sameClass = failed.filter((device) => device.limit === belowMb);
	if (sameClass.length < RUN_LIMITS.models)
		return none(`${namesOf(sameClass)} closed: try a second model with the same memory first`);
	const between = devices.filter((device) => device.memoryMb < belowMb && everOpen(device));
	if (between.length > 0)
		return none(
			`${namesOf(between)} stayed open, and Google has no limit between it and the phones that closed`,
		);
	const working = devices.filter(
		(device) =>
			device.memoryMb >= belowMb &&
			LEVELS.some((level) => WORKS.has(together(here(device, level))?.kind ?? 'not-known')),
	);
	if (working.length === 0)
		return none('no phone with more memory works in each of its runs yet: try one');

	const appLimit = failed.some((device) => countOf(here(device, 'low'), 'closed-app-limit') > 0)
		? "First make the game smaller: Android's limit for one app follows the phone's memory, so a rule only moves it. "
		: '';
	return {
		path,
		belowMb,
		text: `${appLimit}Exclude phones with less than ${belowMb} MB. From ${failed.length + working.length} phones, at Low. This is a suggestion, not a promise: run them again after an update.`,
		failed: failed.map(namedDevice),
		shutOut: devices.filter((device) => device.memoryMb < belowMb).map(namedDevice),
		notCovered: devices
			.filter(
				(device) =>
					device.memoryMb >= belowMb && device.runs.some(({ answer: { kind } }) => isClose(kind)),
			)
			.map(namedDevice),
	};
}
