// The rules that judge a game on a device: what one run says, what all runs of one phone say, and
// whether the runs support a memory rule for Google Play. Every function takes result files that
// are already read, and none reaches a device, so a test can hand each one a made-up run.

import { NOT_TOLD } from './device-run.js';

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
 * What a run or a phone shows:
 *
 * - `works`, and `works-over-play-limit` when an app holds more memory than Play allows on it
 * - `works-memory-grows`: the memory still grew at the end, so the game must be repaired first
 * - `slow`: below the game's lowest frame rate
 * - `closed-low-memory`, and `closed-app-limit` for Android's limit on one app's memory
 * - `closed-perhaps-memory` on a phone that cannot tell an end for low memory, and `closed-unknown`
 * - `game-fault` and `engine-fault`, which are never a reason to exclude a phone
 * - `not-known`
 *
 * @typedef {'works' | 'works-over-play-limit' | 'works-memory-grows' | 'slow' | 'closed-low-memory' | 'closed-app-limit' | 'closed-perhaps-memory' | 'closed-unknown' | 'game-fault' | 'engine-fault' | 'not-known'} AnswerKind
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
const OUTSIDE_REASONS = new Set([
	'DEPENDENCY_DIED',
	'EXIT_SELF',
	'PACKAGE_STATE_CHANGE',
	'PACKAGE_UPDATED',
	'PERMISSION_CHANGE',
	'USER_REQUESTED',
	'USER_STOPPED',
]);

/** The signal that ends a process at once, which Android also sends when memory is short. */
const KILL_SIGNAL = 9;

/** @type {(...parts: readonly string[]) => string} */
const told = (...parts) => parts.filter((part) => part !== NOT_TOLD).join(': ');

/** What an error, a crash or an app that did not answer shows. @type {(end: DeviceRun['end'], what: string, unknownAt: Answer) => Answer} */
function faultAnswer({ at, code, text }, what, unknownAt) {
	if (at === 'game') return answer('game-fault', told(what, text));
	return at === 'engine' || code !== NOT_TOLD
		? answer('engine-fault', told(what, code, text))
		: unknownAt;
}

/** What Android's record of the app's end shows. @type {(end: DeviceRun['end']) => Answer} */
function exitAnswer(end) {
	const { reason, signal, description, inFront, tellsLowMemory } = end;
	const closed = answer('closed-unknown', `closed, reason unknown (${told(reason, description)})`);
	if (OUTSIDE_REASONS.has(reason))
		return answer('not-known', `ended by the player, an update or the app itself (${reason})`);
	if (reason === 'CRASH') return faultAnswer(end, 'crash', closed);
	if (reason === 'CRASH_NATIVE')
		return faultAnswer(
			end,
			'crash',
			answer('engine-fault', told('crash in native code', end.text)),
		);
	if (reason === 'ANR') return faultAnswer(end, 'did not answer', closed);
	if (inFront !== true)
		return answer(
			'not-known',
			inFront === false
				? 'closed while it was not in front, as Android does with every app'
				: 'closed, and the phone does not tell whether the game was in front',
		);
	if (reason === 'LOW_MEMORY') return answer('closed-low-memory', 'closed for low memory');
	if (reason === 'MEMORY_LIMITER' || description.includes('MemoryLimiter'))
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
			return faultAnswer(run.end, 'error', answer('game-fault', told('error', run.end.text)));
	}
}

/** @typedef {{ game: string, engine: string }} Versions */

/** The versions of the newest run. @type {(runs: readonly DeviceRun[]) => Versions} */
export function newestVersions(runs) {
	const newest = runs.reduce((held, run) =>
		Date.parse(run.date) > Date.parse(held.date) ? run : held,
	);
	return { game: newest.game.version, engine: newest.engine.version };
}

/** @type {(run: DeviceRun, versions: Versions) => boolean} */
const isOf = (run, { game, engine }) => run.game.version === game && run.engine.version === engine;

/** The order in which an answer of one run decides the answer of its phone. */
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

/**
 * What all runs of one phone show together, at one level and on one GPU path. One bad run outweighs
 * good ones of the same versions, because a player can meet it too. One close alone is not sure.
 *
 * @param {readonly DeviceRun[]} runs Runs of one phone, level and GPU path, at least one.
 * @param {Versions} versions The versions that the answer is for.
 * @param {number} [least] The game's lowest frame rate.
 * @returns {Answer & { sure: boolean }} `sure` is false while the phone needs another run.
 */
export function answerOfPhone(runs, versions, least = RUN_LIMITS.fps) {
	const answers = runs.filter((run) => isOf(run, versions)).map((run) => answerOfRun(run, least));
	const worst = WEIGHT.flatMap((kind) => answers.find((one) => one.kind === kind) ?? [])[0];
	if (!worst || worst.kind === 'not-known') {
		const before = runs.filter((run) => !isOf(run, versions) && worksIn(run, least));
		if (before.length === 0)
			return { ...(worst ?? answer('not-known', 'no run of this version')), sure: false };
		const { game, engine } = newestVersions(before);
		const text = `worked with version ${game} on engine ${engine}: run it again`;
		return { ...answer('not-known', text), sure: false };
	}
	const closed = answers.filter(({ kind }) => isClose(kind)).length;
	if (closed > 0 && closed < RUN_LIMITS.closes)
		return { kind: worst.kind, text: `${worst.text}, once: run it again`, sure: false };
	return { ...worst, sure: true };
}

/** @type {(kind: AnswerKind) => boolean} */
const isClose = (kind) => /** @type {readonly AnswerKind[]} */ (CLOSES).includes(kind);
/** @type {(run: DeviceRun, least: number) => boolean} */
const worksIn = (run, least) => WORKS.has(answerOfRun(run, least).kind);

/**
 * A phone as a suggestion names it.
 *
 * @typedef {object} NamedPhone
 * @property {string} name
 * @property {number} memoryMb
 * @property {string} text What the phone showed.
 */

/**
 * What the runs on one GPU path say about a memory rule for Google Play. Without a rule, `text`
 * says why and what to do next.
 *
 * @typedef {object} MemoryRule
 * @property {GpuPath} path
 * @property {number | null} belowMb Exclude phones with less memory than this, or null for no rule.
 * @property {string} text
 * @property {readonly NamedPhone[]} shutOut The tested phones that the rule shuts out.
 * @property {readonly NamedPhone[]} notCovered Phones above the limit that closed for a reason that
 *   may be memory. The rule does not help them.
 */

/** One run as the memory rule reads it. @typedef {{ run: DeviceRun, name: string, memoryMb: number, answer: Answer }} Judged */

/** Play's lowest memory limit above an amount. @type {(memoryMb: number) => number | undefined} */
const limitAbove = (memoryMb) => PLAY_MEMORY.find(({ fromMb }) => fromMb > memoryMb)?.fromMb;

/** Each phone of some runs once, with the answer that weighs most. @type {(judged: readonly Judged[]) => NamedPhone[]} */
function phonesOf(judged) {
	/** @type {Map<string, Judged>} */
	const worst = new Map();
	for (const one of judged) {
		const held = worst.get(one.name);
		if (!held || WEIGHT.indexOf(one.answer.kind) < WEIGHT.indexOf(held.answer.kind))
			worst.set(one.name, one);
	}
	return [...worst.values()].map(({ name, memoryMb, answer: { text } }) => ({
		name,
		memoryMb,
		text,
	}));
}

/**
 * The memory rule for Google Play that the runs of an app support, for each GPU path on which a
 * phone closed the game for memory. A phone counts with runs of the app's production build in the
 * given versions. A rule needs phones that closed at the lowest level, since a phone that closes at
 * a higher one may still play. A run on any GPU path can speak against a rule, because a store rule
 * shuts a phone out on every path.
 *
 * @param {readonly DeviceRun[]} runs
 * @param {Versions} versions
 * @param {number} [least] The game's lowest frame rate.
 * @returns {MemoryRule[]}
 */
export function memoryRules(runs, versions, least = RUN_LIMITS.fps) {
	const judged = runs.flatMap((run) => {
		const { maker, model, memoryMb, system } = run.device;
		const counts = run.kind === 'app' && system === 'Android' && run.build === 'production';
		return counts && memoryMb !== NOT_TOLD && isOf(run, versions)
			? [{ run, name: `${maker} ${model}`, memoryMb, answer: answerOfRun(run, least) }]
			: [];
	});
	const paths = new Set(
		judged.filter((one) => MEMORY_CLOSES.has(one.answer.kind)).map((one) => one.run.gpu.path),
	);
	return [...paths].map((path) => memoryRuleOn(path, judged));
}

/** @type {(path: GpuPath, judged: readonly Judged[]) => MemoryRule} */
function memoryRuleOn(path, judged) {
	/** @type {(text: string) => MemoryRule} */
	const none = (text) => ({ path, belowMb: null, text, shutOut: [], notCovered: [] });
	const here = judged.filter((one) => one.run.gpu.path === path);
	const closed = here.filter((one) => MEMORY_CLOSES.has(one.answer.kind));
	const atLow = closed.filter((one) => one.run.level === 'low');
	const closedAtLow = (/** @type {string} */ name) =>
		atLow.filter((one) => one.name === name).length;
	const names = (/** @type {readonly Judged[]} */ some) =>
		[...new Set(some.map((one) => one.name))].join(', ');
	if (atLow.length === 0) {
		const playedAtLow = new Set(
			here
				.filter((one) => one.run.level === 'low' && OPEN.has(one.answer.kind))
				.map((one) => one.name),
		);
		const untried = closed.filter((one) => !playedAtLow.has(one.name));
		return none(
			untried.length > 0
				? `start ${names(untried)} at the Low level and run again`
				: `${names(closed)} stayed open at the Low level: let the game start there at Low`,
		);
	}
	const once = atLow.filter((one) => closedAtLow(one.name) < RUN_LIMITS.closes);
	if (once.length > 0) return none(`${names(once)} closed once: run it again`);

	const most = Math.max(...atLow.map((one) => one.memoryMb));
	const open = judged.filter((one) => OPEN.has(one.answer.kind));
	const against = open.filter((one) => one.memoryMb <= most);
	if (against.length > 0)
		return none(`memory is not the cause that separates the phones: ${names(against)} stayed open`);
	const growing = judged.filter((one) => one.answer.kind === 'works-memory-grows');
	if (growing.length > 0)
		return none(`the memory still grows on ${names(growing)}: repair that first`);

	const belowMb = limitAbove(most);
	if (belowMb === undefined)
		return none('phones with the most memory closed too, so no memory rule can help');
	const sameClass = atLow.filter((one) => limitAbove(one.memoryMb) === belowMb);
	if (new Set(sameClass.map((one) => one.name)).size < RUN_LIMITS.models)
		return none(`${names(sameClass)} closed: try a second model with the same memory first`);
	const working = here.filter((one) => WORKS.has(one.answer.kind));
	if (working.length === 0) return none('no phone with more memory works yet: try one');
	const between = working.filter((one) => one.memoryMb < belowMb);
	if (between.length > 0)
		return none(
			`${names(between)} works, and Google has no limit between it and the phones that closed`,
		);

	const phones = new Set([...atLow, ...working].map((one) => one.name)).size;
	const appLimit = atLow.some((one) => one.answer.kind === 'closed-app-limit')
		? "First make the game smaller: Android's limit for one app follows the phone's memory, so a rule only moves it. "
		: '';
	return {
		path,
		belowMb,
		text: `${appLimit}Exclude phones with less than ${belowMb} MB. From ${phones} phones, at Low. This is a suggestion, not a promise: run them again after an update.`,
		shutOut: phonesOf(judged.filter((one) => one.memoryMb < belowMb)),
		notCovered: phonesOf(
			judged.filter((one) => one.memoryMb >= belowMb && isClose(one.answer.kind)),
		),
	};
}
