// The panels of the HDR screen's test page, which its sketch draws and its test reads.

/** The light of each column, as a multiple of white. */
export const LIGHTS = [0.25, 0.5, 1, 2, 4, 16, 64] as const;
/** The panels: the side of one, in columns, and the linear color of each row from the top. */
export const PANELS = {
	side: 0.7,
	hues: [
		[1, 1, 1],
		[1, 0.35, 0.05],
	],
} as const;
/** The canvas, in pixels: 48 to a column. */
export const SIZE = [LIGHTS.length * 48, 96] as const;
