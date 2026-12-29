// The words that carry a baked grid's file from a demo's console to `bun tools/bake-grid.ts`, in a module
// of their own, so that the command reads them without the engine.

/** The words that start each part of the file. */
export const BAKED_PART = 'null3d baked grid part:';
/** The words before the JSON that says how close the grid comes to exact light. */
export const BAKED_CHECK = 'null3d baked grid check:';
/** The words that end the file, before the count of its characters. */
export const BAKED_END = 'null3d baked grid end:';

/** The mean light of a group of points over a white sky, by exact rays and as each grid gives it. */
export interface BounceCheck {
	points: number;
	/** The exact light straight from the sky, from one bounce, and from every later one. */
	sky: number;
	once: number;
	later: number;
	/** For each grid, its light from the sky, and its bounced light. */
	grids: {
		sky: number;
		bounce: number;
		/** The mean distance from the exact bounced light at a point, as a share of its mean. */
		error: number;
	}[];
}

/** The groups that a check compares. */
export interface BounceChecks {
	/** Every point. */
	all: BounceCheck;
	/** The points that see little of the sky. */
	narrow: BounceCheck;
	/** The points on a wall with another wall close in front of it. */
	lane: BounceCheck;
}
