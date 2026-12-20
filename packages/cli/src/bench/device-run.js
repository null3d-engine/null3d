// The result file of one run of a game on one device: its fields, and the check of a file. The file
// holds what the rules need and nothing that names a person, an account or one single phone, so a
// project can keep it in git. A value that the device does not tell is written as not told, so a
// reader can see the difference between a value that is missing and one that was forgotten.

/** What a field holds when the device does not tell its value. */
export const NOT_TOLD = 'not told';

/** The format that this version of the tool writes and reads. */
export const RUN_FORMAT = 1;

/** The GPU paths, as the engine names them. */
export const GPU_PATHS = /** @type {const} */ (['webgpu', 'webgpu-compat', 'webgl2']);

/** The quality levels, from the lightest to the heaviest. */
export const LEVELS = /** @type {const} */ (['low', 'medium', 'high', 'ultra']);

/**
 * How a run ended: `finished` when the player or the tool ended it, `exit` when Android recorded why
 * the app ended, `restarted` when a page went silent and then started anew, `silent` when nothing more
 * came, and `error` when the engine or the game reported an error that stopped it.
 */
export const ENDS = /** @type {const} */ (['finished', 'exit', 'restarted', 'silent', 'error']);

/** @typedef {typeof NOT_TOLD} NotTold */
/** @typedef {(typeof GPU_PATHS)[number]} GpuPath */
/** @typedef {(typeof LEVELS)[number]} Level */

/**
 * The frames of one minute.
 *
 * @typedef {object} Minute
 * @property {number} fps The mean frame rate.
 * @property {number} slowShare The share of slow frames, from 0 to 1.
 */

/**
 * The end of a run. `reason`, `signal`, `description`, `inFront` and `tellsLowMemory` come from
 * Android's record of the app's exit: its reason by name, the signal that ended the process, the
 * system's own words, whether the app was in front, and whether this phone can tell an end for low
 * memory from another one. `code` is an engine error's code, `at` says whose code failed, and `text`
 * is the error's own text.
 *
 * @typedef {object} RunEnd
 * @property {(typeof ENDS)[number]} how
 * @property {string} reason
 * @property {number | NotTold} signal
 * @property {string} description
 * @property {boolean | NotTold} inFront
 * @property {boolean | NotTold} tellsLowMemory
 * @property {string} code
 * @property {'game' | 'engine' | NotTold} at
 * @property {string} text
 */

/**
 * One run of a game on one device. Memory is in MiB. `memory` holds the readings of the whole run
 * as pairs of the second and the memory then: for an app the anonymous and swapped memory of its
 * process, and for a page what the engine holds.
 *
 * @typedef {object} DeviceRun
 * @property {typeof RUN_FORMAT} format
 * @property {string} date
 * @property {{ version: string }} game
 * @property {{ version: string, commit: string }} engine
 * @property {'production' | 'development'} build
 * @property {'web' | 'app'} kind
 * @property {{ maker: string, model: string, emulator: boolean | NotTold, system: string, systemVersion: string, browser: string, gpu: string, memoryMb: number | NotTold, freeMemoryMb: number | NotTold }} device
 * @property {{ path: GpuPath, why: string }} gpu
 * @property {Level} level
 * @property {readonly [number, number]} canvas
 * @property {boolean | NotTold} charging
 * @property {{ start: string, end: string }} thermal
 * @property {number} seconds
 * @property {number} leftFront How many times the player left the game during the run.
 * @property {Minute | NotTold} first The first minute.
 * @property {Minute | NotTold} last The last minute.
 * @property {readonly (readonly [number, number])[] | NotTold} memory
 * @property {RunEnd} end
 */

/** @typedef {(value: unknown) => string | undefined} Check Says what a value must be, or nothing. */
/** @typedef {{ readonly [name: string]: Check | Shape }} Shape */

/** The longest text that a file may hold in one field. */
const LONGEST_TEXT = 300;

/** @type {Check} */
const text = (value) => {
	if (typeof value !== 'string' || value.trim() === '') return `a text, or "${NOT_TOLD}"`;
	if (value.length > LONGEST_TEXT) return `a text of ${LONGEST_TEXT} characters at most`;
	return value.includes('://') ? 'a text without an address' : undefined;
};
/** @type {Check} */
const amount = (value) =>
	typeof value === 'number' && Number.isFinite(value) && value >= 0
		? undefined
		: 'a number of 0 or more';
/** @type {Check} */
const yesOrNo = (value) => (typeof value === 'boolean' ? undefined : 'true or false');
/** @type {(...values: readonly unknown[]) => Check} */
const oneOf =
	(...values) =>
	(value) =>
		values.includes(value) ? undefined : `one of ${values.join(', ')}`;
/** @type {(check: Check) => Check} */
const orNotTold = (check) => (value) => {
	const wanted = value === NOT_TOLD ? undefined : check(value);
	return wanted && `${wanted}, or "${NOT_TOLD}"`;
};
/** @type {Check} */
const date = (value) =>
	typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && !Number.isNaN(Date.parse(value))
		? undefined
		: 'a date with its time';
/** @type {Check} */
const minute = (value) => {
	const { fps, slowShare, ...more } = /** @type {Partial<Minute>} */ (
		typeof value === 'object' && value !== null ? value : {}
	);
	const share = amount(slowShare) === undefined && Number(slowShare) <= 1;
	return amount(fps) === undefined && share && Object.keys(more).length === 0
		? undefined
		: 'a frame rate (fps) and a share of slow frames (slowShare, 0 to 1)';
};
/** @type {Check} */
const pair = (value) =>
	Array.isArray(value) && value.length === 2 && value.every((one) => amount(one) === undefined)
		? undefined
		: 'two numbers';
/** @type {Check} */
const readings = (value) =>
	Array.isArray(value) &&
	value.every((one, i) => pair(one) === undefined && (i === 0 || one[0] > value[i - 1][0]))
		? undefined
		: 'pairs of a second and an amount of memory, in the order of time';

/** @type {Shape} */
const RUN = {
	format: oneOf(RUN_FORMAT),
	date,
	game: { version: text },
	engine: { version: text, commit: text },
	build: oneOf('production', 'development'),
	kind: oneOf('web', 'app'),
	device: {
		maker: text,
		model: text,
		emulator: orNotTold(yesOrNo),
		system: text,
		systemVersion: text,
		browser: text,
		gpu: text,
		memoryMb: orNotTold(amount),
		freeMemoryMb: orNotTold(amount),
	},
	gpu: { path: oneOf(...GPU_PATHS), why: text },
	level: oneOf(...LEVELS),
	canvas: pair,
	charging: orNotTold(yesOrNo),
	thermal: { start: text, end: text },
	seconds: amount,
	leftFront: amount,
	first: orNotTold(minute),
	last: orNotTold(minute),
	memory: orNotTold(readings),
	end: {
		how: oneOf(...ENDS),
		reason: text,
		signal: orNotTold(amount),
		description: text,
		inFront: orNotTold(yesOrNo),
		tellsLowMemory: orNotTold(yesOrNo),
		code: text,
		at: oneOf('game', 'engine', NOT_TOLD),
		text,
	},
};

/** @type {(value: unknown, shape: Shape, at: string) => string[]} */
function problemsIn(value, shape, at) {
	if (typeof value !== 'object' || value === null || Array.isArray(value))
		return [`${at || 'the file'} must hold fields`];
	const held = /** @type {Record<string, unknown>} */ (value);
	const path = (/** @type {string} */ name) => (at ? `${at}.${name}` : name);
	const unknown = Object.keys(held).filter((name) => !Object.hasOwn(shape, name));
	return [
		...Object.entries(shape).flatMap(([name, wanted]) => {
			if (!Object.hasOwn(held, name)) return [`${path(name)} is missing`];
			if (typeof wanted !== 'function') return problemsIn(held[name], wanted, path(name));
			const needed = wanted(held[name]);
			return needed ? [`${path(name)} must be ${needed}`] : [];
		}),
		...unknown.map((name) => `${path(name)} is no field of a run`),
	];
}

/**
 * What is wrong with a result file, one line for each problem: a field that is missing or has a wrong
 * value, and a field that the format does not know. An unknown field is refused because it could
 * carry what must not be in git, such as an account or a serial number.
 *
 * @param {unknown} value The parsed file.
 * @returns {string[]}
 */
export const problemsOfRun = (value) => problemsIn(value, RUN, '');
