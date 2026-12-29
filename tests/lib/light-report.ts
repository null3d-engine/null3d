// The light reference's figures as lines of text, and its pictures as pixels.
import type { LightResult } from '../pages/lib/light-request.ts';
import { BOUNCES, partAt, SOURCES } from './light-tracer.ts';

/** The brightness of a linear color. */
export const luminance = (rgb: ArrayLike<number>, at = 0): number =>
	0.2126 * (rgb[at] as number) +
	0.7152 * (rgb[at + 1] as number) +
	0.0722 * (rgb[at + 2] as number);

const cell = (text: string) => text.padStart(9);
const three = (rgb: ArrayLike<number>) =>
	Array.from({ length: 3 }, (_, c) => (rgb[c] as number).toPrecision(3)).join(', ');

/**
 * The figures of one spot. Every light is the brightness that a white, matte card shows. The columns
 * after the ratio split the traced light, first by the surfaces that it met and then by its source.
 */
export function reportLines(result: LightResult): string[] {
	const width = Math.max(...result.cards.map(({ name }) => name.length), 4);
	const lines = [
		[
			'card'.padEnd(width),
			...['engine', 'traced', 'error', 'ratio', ...BOUNCES, ...SOURCES].map(cell),
		].join(' '),
	];
	for (const { name, engine, withoutScreen, reference, error, parts } of result.cards) {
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
		if (withoutScreen)
			lines.push(
				`${' '.repeat(width)}   without the screen's bounce light ${three(withoutScreen)}`,
			);
	}
	const surfaces = result.found.reduce((a, b) => a + b, 0) + result.unknown;
	const share = (count: number) => `${((100 * count) / Math.max(1, surfaces)).toFixed(1)}%`;
	const cover =
		result.leafCover === undefined
			? ''
			: `leaf cards stop ${(100 * result.leafCover).toFixed(0)}% of the light, `;
	const [cells = 0, objects = 0, facing = 0] = result.found;
	lines.push(
		`surfaces that the light met: ${share(cells)} in their own color, ${share(objects)} in their object's, ` +
			`${share(facing)} in that of others, ${share(result.unknown)} unknown`,
		`${result.suns.length} suns, ${result.lamps} lamps, ${cover}${result.paths} paths a card`,
	);
	return lines;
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
