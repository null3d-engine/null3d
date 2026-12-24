// The check of a maker's options. A wrong option stops the call with an error that names it, so a
// typing mistake never draws a piece that the page did not ask for.
import { BAD_OPTION, clothError } from './namespace';
import type { Point } from './shapes';

/** What an option takes. */
type Rule =
	| 'any'
	| 'boolean'
	| 'number'
	| 'numbers'
	| 'finite'
	| 'positive'
	| 'count'
	| 'share'
	| 'color'
	| 'colorOrNone'
	| 'colors'
	| 'texture'
	| 'camera'
	| 'wind'
	| 'object'
	| 'place'
	| 'places'
	| 'size'
	| 'corners'
	| 'edge'
	| 'pins';

export type Rules = Readonly<Record<string, Rule>>;

const isNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isPlace = (x: unknown): boolean => Array.isArray(x) && x.length === 3 && x.every(isNumber);

const isColor = (x: unknown): boolean =>
	typeof x === 'string'
		? /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(x)
		: typeof x === 'number'
			? Number.isInteger(x) && x >= 0 && x <= 0xffffff
			: Array.isArray(x) && isPlace(x) && x.every((c) => c >= 0 && c <= 1);
const COLOR = "a color, such as '#4a8cff', 0x4a8cff or three numbers from 0 to 1";
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

/** Each rule's check, and the words that say what it takes. */
const CHECKS: Record<Rule, readonly [(x: unknown) => boolean, string]> = {
	any: [() => true, 'a value'],
	boolean: [(x) => typeof x === 'boolean', 'true or false'],
	number: [(x) => isNumber(x) && x >= 0, 'a number of 0 or more'],
	numbers: [
		(x) => isNumber(x) || (Array.isArray(x) && x.every(isNumber)),
		'a number or a list of numbers',
	],
	finite: [isNumber, 'a number'],
	count: [(x) => Number.isInteger(x) && (x as number) > 0, 'a whole number above 0'],
	positive: [(x) => isNumber(x) && x > 0, 'a number above 0'],
	share: [(x) => isNumber(x) && x >= 0 && x <= 1, 'a number from 0 to 1'],
	color: [isColor, COLOR],
	colorOrNone: [(x) => x === false || isColor(x), `${COLOR}, or false`],
	colors: [
		(x) => Array.isArray(x) && x.length > 0 && x.every(isColor),
		`a list of one color or more, each ${COLOR}`,
	],
	texture: [isObject, 'a texture'],
	camera: [
		(x) => isObject(x) && typeof x.getWorldMatrix === 'function',
		'a camera, as scene.createPerspectiveCamera makes it',
	],
	wind: [
		(x) => isObject(x) && isObject(x.field) && isObject(x.field.air),
		"the wind add-on's wind, as createWind makes it",
	],
	object: [isObject, 'an object'],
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

/** True where a value of a `move` is one that its rule takes. It makes no garbage. */
function fits(value: unknown, rule: Rule | undefined): boolean {
	if (rule === 'finite') return value === undefined || isNumber(value);
	const list = value as readonly unknown[];
	if (!Array.isArray(value)) return false;
	if (rule === 'place')
		return list.length === 3 && isNumber(list[0]) && isNumber(list[1]) && isNumber(list[2]);
	if (rule !== 'corners' || list.length !== 4) return false;
	for (let k = 0; k < 4; k++) if (!fits(list[k], 'place')) return false;
	return true;
}

/** Checks the anchors of a `move`, which a page calls in every frame. */
export function checkMove(call: string, to: object, rules: Rules): void {
	let good = typeof to === 'object' && to !== null;
	for (const name in rules)
		if (good) good = fits((to as Record<string, unknown>)[name], rules[name]);
	for (const name in to) if (good) good = name in rules;
	if (!good)
		checkOptions(
			call,
			to,
			rules,
			Object.keys(rules).filter((name) => rules[name] !== 'finite'),
		);
}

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

/** Throws when a line's two ends are in one place. */
export function checkApart(call: string, from: Point, to: Point): void {
	if (from.every((x, c) => x === to[c]))
		throw clothError(
			BAD_OPTION,
			`${call}() got one place, ${shown(from)}, for "from" and "to". Put the two ends apart.`,
		);
}

/** Throws when four corners enclose no area, as when they lie on one line. */
export function checkArea(call: string, corners: readonly [Point, Point, Point, Point]): void {
	const [a, b, c, d] = corners;
	const p = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
	const q = [d[0] - b[0], d[1] - b[1], d[2] - b[2]] as const;
	const twice = Math.hypot(
		p[1] * q[2] - p[2] * q[1],
		p[2] * q[0] - p[0] * q[2],
		p[0] * q[1] - p[1] * q[0],
	);
	if (!(twice > LEAST_AREA))
		throw clothError(
			BAD_OPTION,
			`${call}() got "corners" with no area between them. Give the top left, the top right, the bottom right and the bottom left corner, in that order.`,
		);
}

/** The least area of a sheet, in square meters. */
const LEAST_AREA = 1e-6;

/** Throws when a list of headings has not one for each place. */
export function checkHeadings(
	call: string,
	at: Point | readonly Point[],
	headings: number | readonly number[] | undefined,
): void {
	const places = typeof at[0] === 'number' ? 1 : at.length;
	if (typeof headings === 'object' && headings.length !== places)
		throw clothError(
			BAD_OPTION,
			`${call}() got ${headings.length} heading(s) for ${places} place(s). Give one for each, or one number for all.`,
		);
}
