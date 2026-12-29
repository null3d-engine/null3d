// Where the leaves' block of 32-bit floats keeps each number. The module's `layout.rs` holds the
// same places, and a unit test compares the two. The task reads this file in a worker, so it holds
// numbers alone.

export const H_COUNT = 0;
export const H_MOVING = 1;
export const H_SEED = 2;
export const H_RATE = 3;
export const H_SIZE = 4;
export const H_SIDE = 6;
export const H_CORNER = 7;
export const H_CORNER_Z = 8;
export const H_CELL = 9;
export const H_FIRST = 10;
export const H_CROWNS = 11;
export const H_DRY = 12;
export const H_STONES = 13;
export const H_SHADE = 14;
export const H_FALL = 16;
export const H_RISE = 17;
export const H_LOST = 18;
export const H_STEP = 19;
export const H_AIR = 21;
export const H_WATER_AT = 56;
export const H_CROWN_AT = 57;
export const H_COLOR_AT = 58;
export const H_STONE_AT = 59;
export const H_HEIGHT_AT = 60;
export const H_FLOW_AT = 61;
export const H_WET_AT = 62;
export const H_SHELTER_AT = 63;
export const H_NEAR_AT = 64;
export const H_FILL_AT = 65;
export const H_GUST_AT = 66;
export const H_LEAF_AT = 67;
export const H_ACTIVE_AT = 68;
export const H_HEAD_AT = 69;
export const H_PAST = 70;
export const H_AGED = 71;
export const H_PLACES = 72;
export const H_PLACE_AT = 73;
export const H_LAID_AT = 74;
export const H_OWN = 75;
export const H_USED = 76;
export const H_ARCH = 77;
export const H_LAID_COLORS = 78;
export const H_POINTS = 81;
export const H_POINTS_AT = 82;
export const H_POOL = 83;
export const H_POOL_AT = 84;
export const H_POOL_MAPS = 85;
export const H_POOL_SIDE = 86;
export const HEADER = 87;

/** The numbers of the header that belong to one place's map of the ground, as a place keeps them. */
export const MAP = [
	H_SIDE,
	H_CORNER,
	H_CORNER_Z,
	H_CELL,
	H_LOST,
	H_HEIGHT_AT,
	H_FLOW_AT,
	H_WET_AT,
	H_SHELTER_AT,
	H_NEAR_AT,
	H_FILL_AT,
	H_GUST_AT,
	H_HEAD_AT,
];
export const P_FIRST = 13;
export const P_COUNT = 14;
export const P_MIDDLE = 15;
export const P_RADIUS = 18;
export const P_IN_USE = 19;
export const P_ROWS = 21;
export const P_READY = 26;
export const PLACE = 27;

/** The numbers of a water, a crown, a color, a stone, a square of the gusts' map, a leaf that the
 * page lays, and a leaf. */
export const WATER = 3;
export const CROWN = 6;
export const COLOR = 3;
export const STONE = 5;
export const CAP = 13;
export const GUST = 4;
export const LAID = 11;
export const LEAF = 34;
/** The ground's samples along each side of a gust's square. */
export const SQUARE = 8;
/** Where each kind of number starts in the rows, for each row: places, turns, sizes and colors. */
export const ROW_TURNS = 3;
export const ROW_SIZES = 7;
export const ROW_COLORS = 10;
/** The steps in each second of the sketch. */
export const RATE = 30;
/** The steps after which their count starts again, so that a 32-bit float holds each one. */
export const ROUND = 1_048_576;
