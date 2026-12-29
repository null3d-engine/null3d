// The words that carry a baked grid's file from a demo's console to `bun tools/bake-grid.ts`, in a module
// of their own, so that the command reads them without the engine.

/** The words that start each part of the file. */
export const BAKED_PART = 'null3d baked grid part:';
/** The words before the JSON that says how close the grid comes to exact light. */
export const BAKED_CHECK = 'null3d baked grid check:';
/** The words that end the file, before the count of its characters. */
export const BAKED_END = 'null3d baked grid end:';

/** The mean light of a group of points, exact and as each grid gives it, over a white sky's own. */
export interface BounceCheck {
	points: number;
	/** The exact light straight from the sky, with one bounce, and with every bounce. */
	sky: number;
	once: number;
	exact: number;
	/** For each grid, its mean light and its mean distance from the exact light, as a share of it. */
	grids: { light: number; error: number }[];
}
