//! The places of the numbers in the block that the add-on's page and this module share. Every
//! number is a 32-bit float, and a count or an offset is a whole one. The offsets count floats from
//! the block's start. `packages/cloth/src/layout.ts` holds the same places, and a test compares them.

/// The header's floats.
pub const HEADER: usize = 64;
pub const H_PIECES: usize = 0;
pub const H_SLOTS: usize = 1;
pub const H_COLLIDERS: usize = 2;
/// The moves of pieces and colliders that the page wrote since its last request.
pub const H_MOVES: usize = 3;
/// The fixed steps that this request runs.
pub const H_STEPS: usize = 4;
pub const H_SUBSTEPS: usize = 5;
/// The most pieces that the solver moves at once.
pub const H_BUDGET: usize = 6;
pub const H_PATTERN_AT: usize = 7;
pub const H_PIECE_AT: usize = 8;
pub const H_SLOT_AT: usize = 9;
pub const H_COLLIDER_AT: usize = 10;
pub const H_MOVE_AT: usize = 11;
/// Where the numbers that a request changes start. The shapes lie before it.
pub const H_LIVE_AT: usize = 12;
/// The fixed step that the pieces stand at.
pub const H_STEP: usize = 13;
/// The distance from the camera, for each meter of a piece's radius, within which it is solved.
pub const H_REACH: usize = 14;
/// The camera's place, its forward direction and the cosine of the cone that holds its view.
pub const H_CAMERA: usize = 15;
pub const H_FORWARD: usize = 18;
pub const H_CONE: usize = 21;
/// The air: the wind add-on's settings, then its ring.
pub const H_AIR: usize = 22;
/// Where the pieces' rows go: four values for each piece, one after the other.
pub const H_ROW_AT: usize = 55;
/// The steps before this request that the page left out, as after a long stall.
pub const H_LOST: usize = 56;

/// One shape's floats, which every piece made from it shares.
pub const PATTERN: usize = 36;
/// 0 for a shape that hangs from its pins, 1 for one that flies from a pole.
pub const P_KIND: usize = 0;
pub const P_POINTS: usize = 1;
pub const P_REST_AT: usize = 2;
pub const P_LINKS: usize = 3;
pub const P_LINK_AT: usize = 4;
pub const P_TRIANGLES: usize = 5;
pub const P_TRIANGLE_AT: usize = 6;
pub const P_VERTICES: usize = 7;
pub const P_VERTEX_AT: usize = 8;
pub const P_BEND_AT: usize = 9;
/// The length of cloth that the ripples run along, in meters.
pub const P_LENGTH: usize = 10;
/// The mass of a square meter, in kilograms.
pub const P_MASS: usize = 11;
/// The height of the ripples as a share of the length.
pub const P_RIPPLE: usize = 12;
/// The ripples' turns across and along the cloth, in radians a meter.
pub const P_WAVE_ACROSS: usize = 13;
pub const P_WAVE_ALONG: usize = 14;
/// The shape's center and radius in its own space.
pub const P_CENTER: usize = 15;
pub const P_RADIUS: usize = 18;
/// The points that lie along a rope, which come first.
pub const P_ROPE: usize = 19;
pub const P_HANGS: usize = 20;
pub const P_HANG_AT: usize = 21;
/// How much of the air along the shape's own x axis pushes a piece that hangs.
pub const P_EDGE_ON: usize = 22;
/// The area of rope that the air pushes, in square meters for each point.
pub const P_ROPE_AREA: usize = 23;
/// The points along each row of a woven piece, whose mesh is drawn finer than it is solved, or 0
/// where each vertex draws a point of its own.
pub const P_COLUMNS: usize = 24;
/// The share of the air's speed that reaches the piece.
pub const P_EXPOSURE: usize = 25;
/// How far apart the layers of a fold stay, in meters, or 0 for a shape that never meets itself.
pub const P_GAP: usize = 26;
/// The give of a woven piece's links across its weave, and of those that keep it from folding along
/// a row and from row to row.
pub const P_SKEW: usize = 27;
pub const P_FOLD_ACROSS: usize = 28;
pub const P_FOLD_ALONG: usize = 29;
/// How often the drawn grid doubles the solved one's columns. It doubles the rows once.
pub const P_DOUBLES: usize = 30;
/// The drawn row where an edge cut in scallops starts, and the scallops along it, or 0 for none.
pub const P_EDGE_ROW: usize = 31;
pub const P_SCALLOPS: usize = 32;
/// The air's speed past the cloth from which its push grows no more, in meters a second.
pub const P_MOST_AIR: usize = 33;
/// The rounds in which a woven piece's threads settle in each small step.
pub const P_ROUNDS: usize = 34;
/// The fewest small steps in each step, for a piece that needs more than the preset gives.
pub const P_STEPS: usize = 35;

/// A solved point: its place and its velocity, counted from the slot's origin, and its place in the
/// piece's own space two steps before the next answer's end.
pub const POINT: usize = 9;
/// A point of a shape: its place at rest and 1 over its mass, which is 0 for a pin.
pub const REST: usize = 4;
/// Where a point lies in the bend: how far across, how far below its hinge, how far it swings with
/// the rope that holds it, and its share of the ripples.
pub const BEND: usize = 4;
/// A link: its two points, its length and its give.
pub const LINK: usize = 4;
pub const TRIANGLE: usize = 3;
/// A vertex: its point, its way out from a rope's middle, and its place at rest.
pub const VERTEX: usize = 6;

/// One piece's floats.
pub const PIECE: usize = 48;
pub const C_PATTERN: usize = 0;
/// The piece's slots: the first and how many.
pub const C_SLOT_FIRST: usize = 1;
pub const C_SLOTS: usize = 2;
/// Its place, turn and scale at the last step and at the step before.
pub const C_PLACE: usize = 3;
pub const C_PLACE_BEFORE: usize = 13;
/// The swing across and along, their speeds, the ripples' phase and the air's speed.
pub const C_SWAY: usize = 23;
/// The slot that solves the piece, or -1.
pub const C_SLOT: usize = 29;
/// 1 while the piece lives.
pub const C_ALIVE: usize = 34;
/// Where the places of what hangs from the piece go, or 0 for none.
pub const C_HANG_AT: usize = 35;

/// The swing across and along at the step before.
pub const C_LEAN_BEFORE: usize = 36;
/// The most that any point of the piece moves in its own space, in meters a second.
pub const C_FASTEST: usize = 38;

pub const PLACE: usize = 10;

/// One slot's floats: a mesh of its own for a piece that the solver moves.
pub const SLOT: usize = 16;
pub const S_PATTERN: usize = 0;
/// The piece in the slot, or -1.
pub const S_PIECE: usize = 1;
/// The solver's share of the shape, and whether it grows or fades.
pub const S_BLEND: usize = 2;
pub const S_WANTED: usize = 3;
pub const S_POINT_AT: usize = 4;
pub const S_OFFSET_AT: usize = 5;
pub const S_SHORT_AT: usize = 6;
/// The place that the slot's points count from.
pub const S_ORIGIN: usize = 7;

/// One collider's floats: its kind, two places and a radius, now and at the step before.
pub const COLLIDER: usize = 16;
/// What hangs from a piece: its place in the piece's own space at each of the last three steps.
pub const HANG: usize = 9;
/// One move: what it moves, its number, and where it is at the request's last step.
pub const MOVE: usize = 12;
pub const MOVE_PIECE: f32 = 0.0;
pub const MOVE_COLLIDER: f32 = 1.0;

/// A vertex's move over one step that the largest 16-bit number stands for, in meters.
pub const STEP_SCALE: f32 = 1.0;
/// The same for the change of that move from one step to the next.
pub const CURVE_SCALE: f32 = 0.3;
/// The change of a far piece's lean over one step that its row can hold.
pub const LEAN_SCALE: f32 = 0.25;
/// The row value that hides a far piece, and the one that marks a solved one.
pub const ROW_HIDDEN: f32 = -2.0;
pub const ROW_SOLVED: f32 = -1.0;
