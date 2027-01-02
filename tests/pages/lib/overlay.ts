// The layout of the overlay test's menu (tests/pages/sketches/overlay-sketch.ts), in CSS pixels from
// the canvas's top-left corner with y down, as HTML counts. The page reads the same places.

/** A rectangle: its left and top edges, its width and its height. */
export type Box = readonly [x: number, y: number, width: number, height: number];

/** The colors that each kind of object shows, in sRGB. */
export const COLORS = ['#ffffff', '#bababa', '#336699', '#ff0000', '#000000', '#7f7f7f'] as const;

/** The kinds of object that show the colors, one row of patches each. */
export const KINDS = ['meshes', 'rows', 'sprites', 'shader'] as const;

/** The side of a patch. */
const PATCH = 12;

/** The place of patch `color` of the kind `kind`, both by number. */
export const patchBox = (kind: number, color: number): Box => [
	8 + 16 * color,
	8 + 16 * kind,
	PATCH,
	PATCH,
];

/** White at half its opacity over black, and over `#336699`: the mean of the sRGB values. */
export const HALVES = [
	{ box: [8, 72, PATCH, PATCH] as Box, under: '#000000', shows: [128, 128, 128] },
	{ box: [24, 72, PATCH, PATCH] as Box, under: '#336699', shows: [153, 179, 204] },
] as const;

/**
 * Where two objects lie in one place, and what shows on top: meshes whose order is not the order
 * that the sketch makes them in, two batches, and two rows of one batch.
 */
export const STACKS = [
	{ name: 'two meshes', box: [40, 72, PATCH, PATCH] as Box, top: '#00ff00', under: '#ff0000' },
	{ name: 'two batches', box: [56, 72, PATCH, PATCH] as Box, top: '#0000ff', under: '#ff0000' },
	{ name: 'two rows', box: [72, 72, PATCH, PATCH] as Box, top: '#ffff00', under: '#ff0000' },
] as const;

/** A checkerboard of one-pixel squares, whose texels lie on the canvas's pixels. */
export const CHECKER: Box = [8, 96, 64, 64];

/** A square that the page's `move` message puts at its second place. */
export const MOVER = {
	color: '#ff00ff',
	from: [88, 96, 16, 16] as Box,
	to: [88, 120, 16, 16] as Box,
};

/** The red, green and blue of an sRGB hex color, from 0 to 255. */
export const srgbOf = (hex: string): readonly number[] =>
	[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
