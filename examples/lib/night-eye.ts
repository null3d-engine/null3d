// How an eye sees in dim light. The cells that see color need light to work. In the dark the cells
// that take over see no color, hardly any red, and more blue, so a moonlit scene looks gray to blue
// and red things go dark. A lamp is bright enough for color, so it keeps its own, and the dim edge
// of its light on the ground stays warm.
//
// The shift is a color grading table that the last pass of the picture reads, after the glow, the
// focus blur and the tone curve, so each of those sees the same colors as before. The table tells
// dim pixels from bright ones and lamplight from other colors, and its share in the picture tells
// how far the scene's light is gone.
import type { LutData } from '@null3d/engine';

/**
 * The texels along each side of the table. The final pass reads between them, so what `nightSight`
 * tells apart must change over several texels: the hues of lamplight below start and end widely.
 */
const SIZE = 32;
/** How much a unit of linear red, green and blue tells the cells that see in the dark. */
const DARK_SIGHT = [0, 0.6, 0.4] as const;
/** The linear color that the eye gives to what those cells see, with a brightness of 1. */
const NIGHT_BLUE = [0.6, 0.977, 2.4] as const;
/** The brightness on the display below which a pixel is all night sight, and above which none. */
const [DARK, LIT] = [0.012, 0.16] as const;
/** The most that night sight takes of a pixel, so a dark thing keeps a trace of its color. */
const MOST = 0.7;
/**
 * The hues that count as lamplight on a pale thing: orange to yellow. Each range runs from where
 * the hue starts to where it is whole, over steps between the channels of the display color in
 * shares of red. The first is the step from red down to green, which leaves out green things. The
 * second is the step from green down to blue, which leaves out grays and pinks. The last is that
 * second step less most of the first, which leaves out the red of leaves and of roof tiles. The
 * ranges start a little early, on the side of green and of blue, so the table's texels around a dim
 * warm color hold the hue as well.
 */
const LAMP = {
	red: [-0.25, 0.1],
	yellow: [-0.05, 0.2],
	notRed: [-0.2, -0.15],
	lessRed: 0.9,
} as const;
/** Light too weak to tell a hue by, which keeps near black steady. */
const NO_HUE = 0.01;
/** The most that a lamplit pixel holds back of the change. */
const LAMP_KEEPS = 0.9;

/** The sun's height, as the sine of its elevation, at which night sight starts, and is whole. */
const [FIRST_DARK, FULL_DARK] = [-0.07, -0.24] as const;

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toDisplay = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
/** Rises from 0 at `a` to 1 at `b`, smoothly, for either order of `a` and `b`. */
const smoothstep = (a: number, b: number, x: number) => {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
};

/** How far a display color has the hue of lamplight, from 0 to 1. */
const lampHue = (r: number, g: number, b: number) => {
	const down = (r - g) / (r + NO_HUE);
	const yellow = (g - b) / (r + NO_HUE);
	return (
		smoothstep(LAMP.red[0], LAMP.red[1], down) *
		smoothstep(LAMP.yellow[0], LAMP.yellow[1], yellow) *
		smoothstep(LAMP.notRed[0], LAMP.notRed[1], yellow - LAMP.lessRed * down)
	);
};

/** The display color, from 0 to 1, that an eye used to the dark sees for a display color. */
export function nightSight(r: number, g: number, b: number): [number, number, number] {
	const color = [toLinear(r), toLinear(g), toLinear(b)] as const;
	const bright = 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
	// The eye answers to ratios of light, so the change from the one sight to the other does too.
	const night =
		MOST *
		smoothstep(Math.log2(LIT), Math.log2(DARK), Math.log2(bright + 1e-6)) *
		(1 - LAMP_KEEPS * lampHue(r, g, b));
	const seen = DARK_SIGHT[0] * color[0] + DARK_SIGHT[1] * color[1] + DARK_SIGHT[2] * color[2];
	const at = (c: 0 | 1 | 2) =>
		Math.min(1, toDisplay(color[c] + (NIGHT_BLUE[c] * seen - color[c]) * night));
	return [at(0), at(1), at(2)];
}

/** The table of `nightSight`, for `assets.lutFromData`. */
export function nightEyeTable(): LutData {
	const data = new Float32Array(SIZE ** 3 * 3);
	let at = 0;
	for (let b = 0; b < SIZE; b++)
		for (let g = 0; g < SIZE; g++)
			for (let r = 0; r < SIZE; r++) {
				data.set(nightSight(r / (SIZE - 1), g / (SIZE - 1), b / (SIZE - 1)), at);
				at += 3;
			}
	return { size: SIZE, data };
}

/**
 * How far an eye has gone over to night sight under a sky whose sun stands at `sunHeight`, the sine
 * of its elevation. The sky after sunset still lights the land enough for color. The light then
 * falls more than a thousandfold before the sun is a dozen degrees down, and a full moon gives back
 * far too little for color.
 */
export function nightShare(sunHeight: number): number {
	return smoothstep(FIRST_DARK, FULL_DARK, sunHeight);
}
