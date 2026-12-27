// The places of the numbers in the block that the sketch and the solver share. Every number is a
// 32-bit float, and the offsets count floats from the block's start. The solver's `layout.rs` holds
// the same places, and a test compares the two.

export const HEADER = 64;
export const H_PIECES = 0;
export const H_SLOTS = 1;
export const H_COLLIDERS = 2;
export const H_MOVES = 3;
export const H_STEPS = 4;
export const H_SUBSTEPS = 5;
export const H_BUDGET = 6;
export const H_PATTERN_AT = 7;
export const H_PIECE_AT = 8;
export const H_SLOT_AT = 9;
export const H_COLLIDER_AT = 10;
export const H_MOVE_AT = 11;
export const H_LIVE_AT = 12;
export const H_STEP = 13;
export const H_REACH = 14;
export const H_CAMERA = 15;
export const H_FORWARD = 18;
export const H_CONE = 21;
export const H_AIR = 22;
export const H_ROW_AT = 55;
export const H_LOST = 56;

export const PATTERN = 36;
export const P_KIND = 0;
export const P_POINTS = 1;
export const P_REST_AT = 2;
export const P_LINKS = 3;
export const P_LINK_AT = 4;
export const P_TRIANGLES = 5;
export const P_TRIANGLE_AT = 6;
export const P_VERTICES = 7;
export const P_VERTEX_AT = 8;
export const P_BEND_AT = 9;
export const P_LENGTH = 10;
export const P_MASS = 11;
export const P_RIPPLE = 12;
export const P_WAVE_ACROSS = 13;
export const P_WAVE_ALONG = 14;
export const P_CENTER = 15;
export const P_RADIUS = 18;
export const P_ROPE = 19;
export const P_HANGS = 20;
export const P_HANG_AT = 21;
export const P_EDGE_ON = 22;
export const P_ROPE_AREA = 23;
export const P_COLUMNS = 24;
export const P_EXPOSURE = 25;
export const P_GAP = 26;
export const P_SKEW = 27;
export const P_FOLD_ACROSS = 28;
export const P_FOLD_ALONG = 29;
export const P_DOUBLES = 30;
export const P_EDGE_ROW = 31;
export const P_SCALLOPS = 32;
export const P_MOST_AIR = 33;
export const P_ROUNDS = 34;
export const P_STEPS = 35;

export const POINT = 9;
export const REST = 4;
export const BEND = 4;
export const LINK = 4;
export const TRIANGLE = 3;
export const VERTEX = 6;

export const PIECE = 48;
export const C_PATTERN = 0;
export const C_SLOT_FIRST = 1;
export const C_SLOTS = 2;
export const C_PLACE = 3;
export const C_PLACE_BEFORE = 13;
export const C_SWAY = 23;
export const C_SLOT = 29;
export const C_ALIVE = 34;
export const C_HANG_AT = 35;
export const C_LEAN_BEFORE = 36;
export const C_FASTEST = 38;

export const PLACE = 10;

export const SLOT = 16;
export const S_PATTERN = 0;
export const S_PIECE = 1;
export const S_BLEND = 2;
export const S_WANTED = 3;
export const S_POINT_AT = 4;
export const S_OFFSET_AT = 5;
export const S_SHORT_AT = 6;
export const S_ORIGIN = 7;

export const COLLIDER = 16;
export const HANG = 9;
export const MOVE = 12;
export const MOVE_PIECE = 0;
export const MOVE_COLLIDER = 1;

export const STEP_SCALE = 1;
export const CURVE_SCALE = 0.3;
export const LEAN_SCALE = 0.25;
export const ROW_HIDDEN = -2;
export const ROW_SOLVED = -1;
