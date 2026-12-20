// The result file of one run of a game on one device: its fields, and the check of a file. A project
// keeps these files in git, so each field takes values of one known form, and no field takes free
// text. A value that a device does not tell, or that has another form, is written as not told, so a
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

/** The states of a phone's heat, from cool to too hot, as Android names them. */
export const THERMAL_STATES = /** @type {const} */ ([
	'none',
	'light',
	'moderate',
	'severe',
	'critical',
	'emergency',
	'shutdown',
]);

/** Why an app ended, as Android's `ApplicationExitInfo` names it. */
export const EXIT_REASONS = /** @type {const} */ ([
	'UNKNOWN',
	'EXIT_SELF',
	'SIGNALED',
	'LOW_MEMORY',
	'CRASH',
	'CRASH_NATIVE',
	'ANR',
	'INITIALIZATION_FAILURE',
	'PERMISSION_CHANGE',
	'EXCESSIVE_RESOURCE_USAGE',
	'USER_REQUESTED',
	'USER_STOPPED',
	'DEPENDENCY_DIED',
	'OTHER',
	'FREEZER',
	'PACKAGE_STATE_CHANGE',
	'PACKAGE_UPDATED',
	'MEMORY_LIMITER',
]);

/** The browsers that a file names. */
const BROWSERS = [
	'Chrome',
	'Chromium',
	'Edge',
	'Firefox',
	'Huawei Browser',
	'Opera',
	'Safari',
	'Samsung Internet',
];

/** The families of graphics chips that a file names. */
const GPU_FAMILIES = [
	'Adreno',
	'Apple',
	'GeForce',
	'IMG',
	'Immortalis',
	'Intel',
	'Maleoon',
	'Mali',
	'PowerVR',
	'Radeon',
	'Samsung Xclipse',
	'Tegra',
	'Xclipse',
];

/** @typedef {typeof NOT_TOLD} NotTold */
/** @typedef {(typeof GPU_PATHS)[number]} GpuPath */
/** @typedef {(typeof LEVELS)[number]} Level */
/** @typedef {(typeof THERMAL_STATES)[number]} ThermalState */
/** @typedef {(typeof EXIT_REASONS)[number]} ExitReason */

/**
 * The frames of one minute.
 *
 * @typedef {object} Minute
 * @property {number} fps The mean frame rate.
 * @property {number} slowShare The share of slow frames, from 0 to 1.
 */

/**
 * The end of a run. `reason`, `signal`, `inFront` and `tellsLowMemory` come from Android's record of
 * the app's exit: its reason, the signal that ended the process, whether the app was in front, and
 * whether this phone can tell an end for low memory from another one. `code` is an engine error's
 * code, and `at` says whose code failed.
 *
 * @typedef {object} RunEnd
 * @property {(typeof ENDS)[number]} how
 * @property {ExitReason | NotTold} reason
 * @property {number | NotTold} signal
 * @property {boolean | NotTold} inFront
 * @property {boolean | NotTold} tellsLowMemory
 * @property {string} code
 * @property {'game' | 'engine' | NotTold} at
 */

/**
 * One run of a game on one device. Memory is in MiB. `memory` holds the readings of the whole run
 * as pairs of the second and the memory then: for an app the anonymous and swapped memory of its
 * process, and for a page what the engine holds. The GPU path has its reason: the `best` one that
 * the engine found, one that the run `asked` for, or the path after a `refused` one.
 *
 * @typedef {object} DeviceRun
 * @property {typeof RUN_FORMAT} format
 * @property {string} date
 * @property {{ version: string }} game
 * @property {{ version: string, commit: string }} engine
 * @property {'production' | 'development'} build
 * @property {'web' | 'app'} kind
 * @property {{ maker: string, model: string, emulator: boolean | NotTold, system: string, systemVersion: string, browser: string, gpu: string, memoryMb: number | NotTold, freeMemoryMb: number | NotTold }} device
 * @property {{ path: GpuPath, why: 'best' | 'asked' | 'refused' | NotTold }} gpu
 * @property {Level} level
 * @property {readonly [number, number] | NotTold} canvas
 * @property {boolean | NotTold} charging
 * @property {{ start: ThermalState | NotTold, end: ThermalState | NotTold }} thermal
 * @property {number} seconds
 * @property {number} leftFront How many times the player left the game during the run.
 * @property {Minute | NotTold} first The first minute.
 * @property {Minute | NotTold} last The last minute.
 * @property {readonly (readonly [number, number])[] | NotTold} memory
 * @property {RunEnd} end
 */

/**
 * The form of one value, what it is in words, and whether a device may leave it untold.
 *
 * @typedef {{ fits: (value: unknown) => boolean, is: string, optional: boolean }} Field
 */
/** @typedef {{ readonly [name: string]: Field | Shape }} Shape */

/** @type {(is: string, fits: (value: unknown) => boolean) => Field} */
const field = (is, fits) => ({ fits, is, optional: false });
/** @type {(wanted: Field) => Field} */
const orNotTold = (wanted) => ({ ...wanted, optional: true });
/** @type {(is: string, form: RegExp) => Field} */
const formed = (is, form) => field(is, (value) => typeof value === 'string' && form.test(value));
/** @type {(...values: readonly unknown[]) => Field} */
const oneOf = (...values) =>
	field(`one of ${values.join(', ')}`, (value) => values.includes(value));

/** @type {(value: unknown) => value is number} */
const isAmount = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
/** @type {(value: unknown) => value is [number, number]} */
const isPair = (value) => Array.isArray(value) && value.length === 2 && value.every(isAmount);

const amount = field('a number of 0 or more', isAmount);
const yesOrNo = field('true or false', (value) => typeof value === 'boolean');
/** A word of a version after its numbers, such as rc1, a date, or the start of a commit. */
const VERSION_WORD = '(?:[a-z]{1,12}\\d{0,6}|\\d{1,8}|[0-9a-f]{7})';
const VERSION_WORDS = `${VERSION_WORD}(?:[.-]${VERSION_WORD}){0,3}`;
// At most three numbers, so that a network address has another form.
const version = formed(
	'a version such as 1.4.2 or 1.4.2-beta.1',
	new RegExp(`^\\d{1,9}(\\.\\d{1,9}){0,2}(-${VERSION_WORDS})?(\\+${VERSION_WORDS})?$`, 'i'),
);
const pair = field('two numbers', isPair);
const date = field(
	'a date with its time',
	(value) =>
		typeof value === 'string' &&
		/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?Z$/.test(value) &&
		!Number.isNaN(Date.parse(value)),
);
const minute = field(
	'a frame rate (fps) and a share of slow frames (slowShare, 0 to 1)',
	(value) => {
		if (typeof value !== 'object' || value === null || Object.keys(value).length !== 2)
			return false;
		const { fps, slowShare } = /** @type {Partial<Minute>} */ (value);
		return isAmount(fps) && isAmount(slowShare) && slowShare <= 1;
	},
);
const readings = field(
	'pairs of a second and an amount of memory, in the order of time',
	(value) =>
		Array.isArray(value) &&
		value.every((one, i) => isPair(one) && (i === 0 || one[0] > value[i - 1][0])),
);

/**
 * A word that looks like the number of one single phone: long and of letters and digits, digits
 * alone, or a long number in base 16. Some model codes have the first form too: those of one maker
 * begin with the year and the month in digits, and those of another with the maker's name.
 */
const SINGLE_PHONE =
	/^(?!2\d{7}[A-Z]{3}$|ASUS)(?=\D*\d)(?=[^A-Z]*[A-Z])[A-Z0-9]{11,}$|^\d{10,}$|^(?=\D*\d)(?=\d*[a-f])[0-9a-f]{8,}$/;
/** @type {(is: string, form: RegExp) => Field} */
const named = (is, form) =>
	field(
		is,
		(value) =>
			typeof value === 'string' &&
			form.test(value) &&
			!value.split(/[^A-Za-z0-9]+/).some((word) => SINGLE_PHONE.test(word)),
	);

/** @type {Shape} */
const RUN = {
	format: oneOf(RUN_FORMAT),
	date,
	game: { version },
	engine: { version, commit: orNotTold(formed('a whole commit', /^[0-9a-f]{40}$/)) },
	build: oneOf('production', 'development'),
	kind: oneOf('web', 'app'),
	device: {
		maker: orNotTold(formed('the name of a maker', /^[A-Za-z][A-Za-z &-]{0,23}$/)),
		model: orNotTold(
			named(
				"the maker's name for the model",
				/^[A-Za-z0-9][A-Za-z0-9 ()+_-]{0,39}(\.\d{1,2}[A-Za-z0-9 ()+_-]{0,20})?(\/[A-Z]{1,3})?$/,
			),
		),
		emulator: orNotTold(yesOrNo),
		system: orNotTold(
			oneOf('Android', 'ChromeOS', 'HarmonyOS', 'iOS', 'iPadOS', 'Linux', 'macOS', 'Windows'),
		),
		systemVersion: orNotTold(version),
		browser: orNotTold(
			formed(
				'a browser with its version, such as Chrome 152.0.7977.54',
				new RegExp(`^(${BROWSERS.join('|')}) \\d{1,4}(\\.\\d{1,5}){0,3}$`),
			),
		),
		gpu: orNotTold(
			named(
				'the name of a graphics chip, such as Mali-G715',
				new RegExp(`^(${GPU_FAMILIES.join('|')})[A-Za-z0-9 ()-]{0,30}$`, 'i'),
			),
		),
		memoryMb: orNotTold(amount),
		freeMemoryMb: orNotTold(amount),
	},
	gpu: { path: oneOf(...GPU_PATHS), why: orNotTold(oneOf('best', 'asked', 'refused')) },
	level: oneOf(...LEVELS),
	canvas: orNotTold(pair),
	charging: orNotTold(yesOrNo),
	thermal: {
		start: orNotTold(oneOf(...THERMAL_STATES)),
		end: orNotTold(oneOf(...THERMAL_STATES)),
	},
	seconds: amount,
	leftFront: amount,
	first: orNotTold(minute),
	last: orNotTold(minute),
	memory: orNotTold(readings),
	end: {
		how: oneOf(...ENDS),
		reason: orNotTold(oneOf(...EXIT_REASONS)),
		signal: orNotTold(amount),
		inFront: orNotTold(yesOrNo),
		tellsLowMemory: orNotTold(yesOrNo),
		code: orNotTold(formed("an engine error's code, such as E1302", /^E\d{4}$/)),
		at: orNotTold(oneOf('game', 'engine')),
	},
};

/** @type {(one: Field | Shape) => one is Field} */
const isField = (one) => typeof one.fits === 'function';
/** @type {(value: unknown) => Record<string, unknown> | undefined} */
const fieldsOf = (value) =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? /** @type {Record<string, unknown>} */ (value)
		: undefined;

/** @type {(value: unknown, shape: Shape, at: string) => string[]} */
function problemsIn(value, shape, at) {
	const held = fieldsOf(value);
	if (!held) return [`${at || 'the file'} must hold fields`];
	const path = (/** @type {string} */ name) => (at ? `${at}.${name}` : name);
	const unknown = Object.keys(held).filter((name) => !Object.hasOwn(shape, name));
	return [
		...Object.entries(shape).flatMap(([name, wanted]) => {
			const missing = !Object.hasOwn(held, name);
			if (!isField(wanted))
				return missing ? [`${path(name)} is missing`] : problemsIn(held[name], wanted, path(name));
			if (wanted.fits(held[name]) || (wanted.optional && held[name] === NOT_TOLD)) return [];
			const must = `must be ${wanted.is}${wanted.optional ? `, or "${NOT_TOLD}"` : ''}`;
			return [missing ? `${path(name)} is missing: it ${must}` : `${path(name)} ${must}`];
		}),
		...unknown.map((name) => `${path(name)} is no field of a run`),
	];
}

/**
 * What is wrong with a result file, one line for each problem: a field that is missing or has a value
 * of another form, and a field that the format does not know.
 *
 * @param {unknown} value The parsed file.
 * @returns {string[]}
 */
export const problemsOfRun = (value) => problemsIn(value, RUN, '');

/** @type {(value: unknown, shape: Shape) => Record<string, unknown>} */
function fitted(value, shape) {
	const held = fieldsOf(value) ?? {};
	return Object.fromEntries(
		Object.entries(shape).flatMap(([name, wanted]) => {
			if (!isField(wanted)) return [[name, fitted(held[name], wanted)]];
			if (wanted.fits(held[name])) return [[name, held[name]]];
			return wanted.optional ? [[name, NOT_TOLD]] : [];
		}),
	);
}

/**
 * The run that a file may hold, from what the tool collected on a device. It keeps the known fields
 * whose values have the known form. A value of another form becomes not told, or is left out where the
 * rules need it, so the check of the file then names it. Nothing else reaches the file.
 *
 * @param {unknown} collected
 * @returns {unknown}
 */
export const runForFile = (collected) => fitted(collected, RUN);

/**
 * The code of an engine error, which is all that a file keeps of it.
 *
 * @param {string} message The error's message or its text.
 * @returns {string}
 */
export const codeOfError = (message) => /\bE\d{4}\b/.exec(message)?.[0] ?? NOT_TOLD;

/**
 * Why Android ended an app, from the name of its reason and Android's own words about it. Android 17
 * first told its memory limit for one app only in those words, with another reason.
 *
 * @param {string} name
 * @param {string | null} [description]
 * @returns {ExitReason}
 */
export function exitReason(name, description) {
	if (description?.includes('MemoryLimiter')) return 'MEMORY_LIMITER';
	return EXIT_REASONS.find((known) => known === name) ?? 'OTHER';
}
