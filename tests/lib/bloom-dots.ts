// The lamps of the bloom steadiness test and the measure of their glow, which its scene, its page and
// its spec read, so this module imports nothing.

/** The light of each lamp, in units of white: a strong lamp at night. */
export const DOT_LIGHT = 20;
/** Lamps across and down a square view. */
export const DOTS = 6;
/** The light of each bright lamp: more than a 16-bit float holds, as a sun's disc has. */
export const BRIGHT_LIGHT = 100_000;
/** The radius of the lone lamp, as a share of the view's height. */
export const LAMP_RADIUS = 0.01;

/**
 * The pixel that each lamp fills in a square view of `rows` pixels, from the top-left corner: one
 * lamp in the middle of each cell of a grid, moved by a few pixels so that no two lie at the same
 * place of a texel of bloom's first level.
 */
export function dotPlaces(rows: number): [number, number][] {
	const cell = rows / DOTS;
	return Array.from({ length: DOTS * DOTS }, (_, k) => {
		const [across, down] = [k % DOTS, Math.floor(k / DOTS)];
		return [
			Math.floor((across + 0.5) * cell) + ((3 * across + down) % 9) - 4,
			Math.floor((down + 0.5) * cell) + ((5 * down + 2 * across) % 9) - 4,
		];
	});
}

/**
 * How far the middle of bright lamp `k` lies from the middle of the pixel of its place, in pixels:
 * each lamp takes another part of a pixel across and down.
 */
export function shiftOf(k: number): [number, number] {
	return [(k % DOTS) / DOTS, Math.floor(k / DOTS) / DOTS];
}

/** The pixels whose middle bright lamp `k` of `radius` pixels covers: those that one sample lights. */
export function coveredBy(k: number, radius: number): number {
	const [right, down] = shiftOf(k);
	const reach = Math.ceil(radius) + 1;
	let count = 0;
	for (let y = -reach; y <= reach; y++)
		for (let x = -reach; x <= reach; x++) if (Math.hypot(x - right, y - down) < radius) count++;
	return count;
}

/** Where the spread of the glow is compared: distances from the lone lamp, as shares of the height. */
export const REACHES = [0.03, 0.06, 0.12, 0.25];

/** The light of each value of a pixel, before the display's encoding. */
const LINEAR = Float32Array.from({ length: 256 }, (_, value) => {
	const c = value / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** The light of each pixel of an image of RGBA8 `pixels`, by its green. */
export function lightOf(pixels: ArrayLike<number>): Float32Array {
	return Float32Array.from({ length: pixels.length / 4 }, (_, at) => LINEAR[pixels[4 * at + 1]!]!);
}

/** The share of the glow within each of [`REACHES`], and the glow's whole light per pixel. */
export interface Spread {
	shares: number[];
	whole: number;
}

/** The spread of the glow around the lone lamp in the middle of a square view of `rows` pixels. */
export function spreadOf(light: Float32Array, rows: number): Spread {
	const within = REACHES.map(() => 0);
	let whole = 0;
	for (let y = 0; y < rows; y++)
		for (let x = 0; x < rows; x++) {
			const away = Math.hypot(x + 0.5 - rows / 2, y + 0.5 - rows / 2) / rows;
			if (away < LAMP_RADIUS * 1.6 || away > 0.45) continue;
			const at = light[y * rows + x]!;
			whole += at;
			REACHES.forEach((reach, k) => {
				if (away < reach) within[k]! += at;
			});
		}
	return { shares: within.map((sum) => sum / whole), whole: whole / rows ** 2 };
}
