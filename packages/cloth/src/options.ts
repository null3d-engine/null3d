// The check of a maker's options. A wrong option stops the call with an error that names it, so a
// typing mistake never draws a piece that the page did not ask for.
import { BAD_OPTION, clothError } from './namespace';

/** What an option takes. */
type Rule =
	| 'any'
	| 'boolean'
	| 'number'
	| 'numbers'
	| 'positive'
	| 'share'
	| 'list'
	| 'place'
	| 'places'
	| 'size'
	| 'corners'
	| 'edge'
	| 'pins';

export type Rules = Readonly<Record<string, Rule>>;

const isNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isPlace = (x: unknown): boolean => Array.isArray(x) && x.length === 3 && x.every(isNumber);

/** Each rule's check, and the words that say what it takes. */
const CHECKS: Record<Rule, readonly [(x: unknown) => boolean, string]> = {
	any: [() => true, 'a value'],
	boolean: [(x) => typeof x === 'boolean', 'true or false'],
	number: [(x) => isNumber(x) && x >= 0, 'a number of 0 or more'],
	numbers: [
		(x) => isNumber(x) || (Array.isArray(x) && x.every(isNumber)),
		'a number or a list of numbers',
	],
	positive: [(x) => isNumber(x) && x > 0, 'a number above 0'],
	share: [(x) => isNumber(x) && x >= 0 && x <= 1, 'a number from 0 to 1'],
	list: [(x) => Array.isArray(x) && x.length > 0, 'a list with one entry or more'],
	place: [isPlace, 'a place of three numbers'],
	places: [
		(x) => isPlace(x) || (Array.isArray(x) && x.length > 0 && x.every(isPlace)),
		'a place of three numbers or a list of them',
	],
	size: [
		(x) => Array.isArray(x) && x.length === 2 && x.every((n) => isNumber(n) && n > 0),
		'two numbers above 0',
	],
	corners: [
		(x) => Array.isArray(x) && x.length === 4 && x.every(isPlace),
		'four places of three numbers',
	],
	edge: [(x) => x === 'scalloped' || x === 'straight', '"scalloped" or "straight"'],
	pins: [
		(x) => x === 'top' || x === 'topEdge' || x === 'corners' || x === 'topBottom',
		'"top", "topEdge", "corners" or "topBottom"',
	],
};

/** What a message shows of a value. */
const shown = (x: unknown): string => {
	const text = typeof x === 'string' ? `"${x}"` : (JSON.stringify(x) ?? String(x));
	return text.length > 60 ? `${text.slice(0, 57)}...` : text;
};

/** Throws when `options` holds a name that `rules` lacks, a value that a rule refuses, or lacks one
 * of the `needed` names. */
export function checkOptions(
	call: string,
	options: object,
	rules: Rules,
	needed: readonly string[],
): void {
	const names = Object.keys(rules);
	for (const [name, value] of Object.entries(options ?? {})) {
		const rule = rules[name];
		if (!rule)
			throw clothError(
				BAD_OPTION,
				`${call}() has no option "${name}". Its options are ${names.join(', ')}.`,
			);
		if (value === undefined) continue;
		const [fits, takes] = CHECKS[rule];
		if (!fits(value))
			throw clothError(
				BAD_OPTION,
				`${call}() got ${shown(value)} for "${name}", which takes ${takes}.`,
			);
	}
	for (const name of needed)
		if ((options as Record<string, unknown>)?.[name] === undefined)
			throw clothError(
				BAD_OPTION,
				`${call}() needs the option "${name}": ${CHECKS[rules[name] as Rule][1]}.`,
			);
}
