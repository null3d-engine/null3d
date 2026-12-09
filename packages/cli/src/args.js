// Reads the options of a command with Node's parser, and says in plain words what is wrong with
// them.
import { parseArgs } from 'node:util';
import { TIERS } from './page.js';

/** @import { ParseArgsOptionsConfig } from 'node:util' */
/** @import { Tier } from './page.js' */

/** A mistake in the options that a command got. The command's help shows the right ones. */
export class UsageError extends Error {}

/**
 * The option that one of Node's parser errors names, such as `--size`.
 *
 * @param {string} message
 */
const optionIn = (message) => /'(-[^' ]+)/.exec(message)?.[1] ?? 'an option';

/**
 * The options that `args` gives, as `config` describes them. Throws a UsageError for an option the
 * command does not have, an option without its value, and an argument that is not an option.
 *
 * @template {ParseArgsOptionsConfig} T
 * @param {readonly string[]} args
 * @param {T} config
 */
export function readOptions(args, config) {
	return readArguments(args, config, false).values;
}

/**
 * The options and the other arguments that `args` gives, as `config` describes the options.
 * Throws a UsageError for an option the command does not have, an option without its value, and,
 * unless `positionals` is true, an argument that is not an option.
 *
 * @template {ParseArgsOptionsConfig} T
 * @param {readonly string[]} args
 * @param {T} config
 * @param {boolean} positionals True when the command takes arguments besides its options.
 */
export function readArguments(args, config, positionals) {
	try {
		return parseArgs({
			args: [...args],
			options: config,
			strict: true,
			allowPositionals: positionals,
		});
	} catch (error) {
		const { code = '', message = '' } = /** @type {{ code?: string, message?: string }} */ (error);
		if (code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION')
			throw new UsageError(`${optionIn(message)} is not one of its options`);
		if (code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
			const option = optionIn(message);
			throw new UsageError(
				message.includes('ambiguous')
					? `${option} got a value that starts with a dash: write it as ${option}=<value>`
					: `${option} needs a value`,
			);
		}
		if (code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL')
			throw new UsageError(`it takes options only, not "${/'([^']*)'/.exec(message)?.[1] ?? ''}"`);
		throw error;
	}
}

/**
 * `args` with each bare `--<name>` written as `--<name>=<bare>`, so an option whose value may be
 * left out never takes the next argument as its value. A bare option that one of `values` follows
 * is refused, since it reads as that value given without an equals sign.
 *
 * @param {readonly string[]} args
 * @param {string} name The option's name, without its dashes.
 * @param {string} bare The value that the bare option stands for.
 * @param {readonly string[]} values The values that the option takes.
 */
export function optionalValue(args, name, bare, values) {
	const option = `--${name}`;
	const end = args.indexOf('--');
	return args.map((arg, k) => {
		if (arg !== option || (end !== -1 && k > end)) return arg;
		const next = args[k + 1];
		if (next !== undefined && values.includes(next))
			throw new UsageError(
				`write ${option}=${next}, with an equals sign: a bare ${option} means ${option}=${bare}, and the argument after it is not its value`,
			);
		return `${option}=${bare}`;
	});
}

/**
 * A share from an option's text: a number from 0 to 1, such as 0.01 for one per cent.
 *
 * @param {string} option The option's name, such as `--fail-black-share`.
 * @param {string} text
 * @param {string} example
 */
export function readShare(option, text, example) {
	const share = text.trim() === '' ? Number.NaN : Number(text);
	if (Number.isFinite(share) && share >= 0 && share <= 1) return share;
	throw new UsageError(`${option} takes a share from 0 to 1, such as ${example}, not "${text}"`);
}

/**
 * A number of seconds from an option's text: at least 0, or above 0 when `above` is set.
 *
 * @param {string} option The option's name, such as `--time`.
 * @param {string} text
 * @param {{ above?: boolean }} [rule]
 */
export function readSeconds(option, text, { above = false } = {}) {
	const seconds = text.trim() === '' ? Number.NaN : Number(text);
	if (Number.isFinite(seconds) && (above ? seconds > 0 : seconds >= 0)) return seconds;
	throw new UsageError(
		`${option} takes a number of seconds ${above ? 'above 0' : 'from 0'}, such as 1.5, not "${text}"`,
	);
}

/**
 * A number of milliseconds from an option's text: at least 0, or above 0 when `above` is set.
 *
 * @param {string} option The option's name, such as `--live-ms`.
 * @param {string} text
 * @param {{ above?: boolean }} [rule]
 */
export function readMilliseconds(option, text, { above = false } = {}) {
	const ms = text.trim() === '' ? Number.NaN : Number(text);
	if (Number.isFinite(ms) && (above ? ms > 0 : ms >= 0)) return ms;
	throw new UsageError(
		`${option} takes a number of milliseconds ${above ? 'above 0' : 'from 0'}, such as 15000, not "${text}"`,
	);
}

/**
 * The GPU tiers that an option lists, joined by commas, such as `webgpu,webgl2`. Throws a
 * UsageError for a tier it does not know, a repeated tier and an empty list.
 *
 * @param {string} option The option's name, such as `--gpu`.
 * @param {string} text
 * @returns {Tier[]}
 */
export function readTiers(option, text) {
	const tiers = text.split(',');
	if (
		tiers.every((tier) => TIERS.includes(/** @type {Tier} */ (tier))) &&
		new Set(tiers).size === tiers.length
	)
		return /** @type {Tier[]} */ (tiers);
	throw new UsageError(
		`${option} takes tiers from ${TIERS.join(', ')}, joined by commas, such as webgpu,webgl2, not "${text}"`,
	);
}

/** The largest side of an image: WebGPU's default limit on a texture's size. */
export const MAX_SIDE = 8192;

/**
 * A size such as `1280x720`, in whole pixels from 1 to the largest side, or undefined for any
 * other text.
 *
 * @param {string} text
 * @returns {readonly [number, number] | undefined}
 */
export function parseSize(text) {
	const [width, height, extra] = text.split('x').map(Number);
	const side = (/** @type {number | undefined} */ n) =>
		n !== undefined && Number.isSafeInteger(n) && n >= 1 && n <= MAX_SIDE;
	if (extra === undefined && side(width) && side(height))
		return [/** @type {number} */ (width), /** @type {number} */ (height)];
	return undefined;
}

/**
 * What a setting of a size takes, for the message about a wrong value.
 *
 * @param {string} setting The setting, such as `--size`.
 * @param {string} text The wrong value.
 */
export const sizeRule = (setting, text) =>
	`${setting} takes a width and a height in pixels from 1 to ${MAX_SIDE}, such as 1280x720, not "${text}"`;
