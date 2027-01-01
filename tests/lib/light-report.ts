// The light reference's figures as lines of text, and its pictures as pixels.
import type { LeafKind, LightResult } from '../pages/lib/light-request.ts';
import { RUNGS } from './light-survey.ts';
import { BOUNCES, partAt, SOURCES } from './light-tracer.ts';

/** The brightness of a linear color. */
export const luminance = (rgb: ArrayLike<number>, at = 0): number =>
	0.2126 * (rgb[at] as number) +
	0.7152 * (rgb[at + 1] as number) +
	0.0722 * (rgb[at + 2] as number);

const cell = (text: string) => text.padStart(9);
const three = (rgb: ArrayLike<number>) =>
	Array.from({ length: 3 }, (_, c) => (rgb[c] as number).toPrecision(3)).join(', ');

const percent = (share: number) => `${(100 * share).toFixed(1)}%`;

/**
 * The figures of one spot. Every light is the brightness that a white, matte card shows. The columns
 * after the ratio split the traced light, first by the surfaces that it met and then by its source.
 * `noise` is the paths' own standard error. The line under a card says what else may be wrong: how
 * much of its light met a surface whose color is a guess, and how many paths the limit cut.
 */
export function reportLines(result: LightResult): string[] {
	const width = Math.max(...result.cards.map(({ name }) => name.length), 4);
	const lines = [
		[
			'card'.padEnd(width),
			...['engine', 'traced', 'noise', 'ratio', ...BOUNCES, ...SOURCES].map(cell),
		].join(' '),
	];
	for (const card of result.cards) {
		const { name, engine, withoutScreen, reference, error, guessed, parts, cut } = card;
		const traced = luminance(reference);
		const sum = (pick: (source: number, bounce: number) => boolean) => {
			let light = 0;
			for (let s = 0; s < SOURCES.length; s++)
				for (let b = 0; b < BOUNCES.length; b++)
					if (pick(s, b)) light += luminance(parts, partAt(s, b));
			return light;
		};
		const figures = [
			luminance(engine),
			traced,
			error,
			luminance(engine) / traced,
			...BOUNCES.map((_, b) => sum((__, bounce) => bounce === b)),
			...SOURCES.map((_, s) => sum((source) => source === s)),
		];
		lines.push([name.padEnd(width), ...figures.map((v) => cell(v.toPrecision(3)))].join(' '));
		lines.push(`${' '.repeat(width)}   engine ${three(engine)}; traced ${three(reference)}`);
		const mean = (reference[0] + reference[1] + reference[2]) / 3;
		lines.push(
			`${' '.repeat(width)}   guessed colors on the way of ${percent(mean > 0 ? guessed / mean : 0)} of the light, ${cut} paths cut`,
		);
		if (withoutScreen)
			lines.push(
				`${' '.repeat(width)}   without the screen's bounce light ${three(withoutScreen)}`,
			);
	}
	const surfaces = result.found.reduce((a, b) => a + b, 0) + result.unknown;
	const share = (count: number) => percent(count / Math.max(1, surfaces));
	const cover =
		result.leafCover === undefined
			? ''
			: `leaf cards stop ${(100 * result.leafCover).toFixed(0)}% of the light${
					result.leafColor ? ` with a color of ${three(result.leafColor)}` : ''
				}, `;
	const [placed = 0, beside = 0, object = 0, facing = 0] = RUNGS.map((_, k) => result.found[k]);
	lines.push(
		`surfaces that the light met: ${share(placed)} in their own color, ${share(beside)} in that of the place beside them, ` +
			`${share(object)} in their object's, ${share(facing)} in that of others, ${share(result.unknown)} unknown`,
		`${result.suns.length} suns, ${result.lamps} lamps, ${cover}${result.hidden} things out of their draw range, ${result.paths} paths a card`,
	);
	if (result.leafKinds) lines.push(...leafLines(result.leafKinds));
	return lines;
}

/** The most kinds of leaf card that a line names. */
const MOST_NAMES = 6;

/** What the survey could not tell of the leaf cards, so the tracer takes a mean in its place. */
function leafLines(kinds: readonly LeafKind[]): string[] {
	const read = kinds.reduce((sum, kind) => sum + kind.read, 0);
	const mixed = kinds.reduce((sum, kind) => sum + kind.mixed, 0);
	const named = (what: string, some: readonly LeafKind[]) => {
		if (some.length === 0) return [];
		const names = some.slice(0, MOST_NAMES).map(({ name }) => name);
		const more = some.length > MOST_NAMES ? ` and ${some.length - MOST_NAMES} more` : '';
		return [`${some.length} of ${kinds.length} kinds ${what}: ${names.join('; ')}${more}`];
	};
	return [
		`pixels of leaf cards: ${read} read, ${mixed} (${percent(mixed / Math.max(1, read + mixed))}) left out, where another kind stands behind`,
		...named(
			'have no color of their own and take a mean',
			kinds.filter(({ colored }) => !colored),
		),
		...named(
			'have no cover of their own and take a mean',
			kinds.filter((kind) => kind.read === 0),
		),
	];
}

/** The share of a picture's pixels that its white point lies above. */
const WHITE_AT = 0.98;

/** A linear picture as sRGB pixels, so bright that `by` runs up to white. */
export function toPixels(rgb: Float32Array, by: Float32Array): Uint8Array {
	const lights = Array.from({ length: by.length / 3 }, (_, i) => luminance(by, i * 3)).sort(
		(a, b) => a - b,
	);
	const white = lights[Math.floor((lights.length - 1) * WHITE_AT)] || 1;
	const pixels = new Uint8Array((rgb.length / 3) * 4).fill(255);
	for (let i = 0; i < rgb.length / 3; i++)
		for (let c = 0; c < 3; c++) {
			const v = Math.min(Math.max((rgb[i * 3 + c] as number) / white, 0), 1);
			pixels[i * 4 + c] = Math.round(
				255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055),
			);
		}
	return pixels;
}
