// Colors in three.js's forms: a hex string such as '#4a8cff' or '#48f', a number such as 0x4a8cff,
// or three linear components. The engine lights in linear color, as three.js does with its color
// management on. Hex values are sRGB, so they convert to linear once, when a call
// receives them, with the public color helpers. Three components are linear already, as three.js's
// `Color.setRGB` reads them and as the color helpers give them. A color that surfaces or lights take
// as a share runs to 1, and a color that is light itself may be brighter.

import { srgbToLinear } from '../math/color';
import { hexValue, invalidColor } from '../math/hex';

/**
 * A color: a hex string such as `'#4a8cff'` or `'#48f'`, a number such as `0x4a8cff`, or three
 * linear components, such as `[1, 0.26, 0.05]`. Hex values are sRGB, as on the web, and the engine
 * converts them to linear values. The color helpers, such as `color.fromHsl`, give linear
 * components.
 *
 * Components run from 0 to 1, and a color that is light takes them from 0 to 65504: the color of
 * the fog and of the background, the color of an unlit material, of sprites, of points and of lines
 * that are not `lit`, a material's `emissive`, a scene pass's `clearColor`, and a `vec3f` uniform.
 * A call throws E1204 for a component outside its range.
 *
 * @category api/materials
 */
export type ColorInput = string | number | readonly [number, number, number];

/**
 * The most that a component of a color that is light takes: the largest 16-bit float, which the
 * scene's color targets hold and which WebGL2 shaders on some drivers keep a struct's floats in.
 */
export const BRIGHTEST = 65504;

/** True for a component of a color that is a share: a number from 0 to 1, which NaN is not. */
export const isComponent = (c: number): boolean => c >= 0 && c <= 1;

/** The linear value of each 8-bit sRGB level, so a conversion reads a table and calls nothing. */
const LEVELS = Float64Array.from({ length: 256 }, (_, level) => srgbToLinear(level / 255));

/**
 * Writes the linear color of an input into `out`, from place `at` on, and returns `out`. A hex
 * string or number reads its levels from a table, and three components copy, so nothing allocates
 * and no fraction crosses a call: per-frame code converts a color into an array it keeps. Each
 * component runs from 0 to `most`, a whole number. It throws E1204 for anything else.
 */
export function writeLinearColor<T extends { [index: number]: number }>(
	out: T,
	color: ColorInput,
	call: string,
	at = 0,
	most = 1,
): T {
	if (typeof color === 'string' || typeof color === 'number') {
		// The helper gets the number that the string holds, so it reads no string a second time.
		const value = hexValue(color);
		if (value < 0) throw invalidColor(color, call, most);
		out[at] = LEVELS[(value >> 16) & 255] as number;
		out[at + 1] = LEVELS[(value >> 8) & 255] as number;
		out[at + 2] = LEVELS[value & 255] as number;
		return out;
	}
	if (color?.length !== 3) throw invalidColor(color, call, most);
	const r = color[0];
	const g = color[1];
	const b = color[2];
	// NaN and the infinities fall outside the range.
	if (!(r >= 0 && r <= most && g >= 0 && g <= most && b >= 0 && b <= most))
		throw invalidColor(color, call, most);
	out[at] = r;
	out[at + 1] = g;
	out[at + 2] = b;
	return out;
}

/**
 * The linear color of an input in a new array, for code that runs once, with components from 0 to
 * `most`. It throws E1204 for anything else.
 */
export function linearColor(color: ColorInput, call: string, most = 1): [number, number, number] {
	return writeLinearColor([0, 0, 0], color, call, 0, most);
}
