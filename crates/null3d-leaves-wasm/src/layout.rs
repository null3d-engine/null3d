//! Where the leaves' block of 32-bit floats keeps each number. The add-on's `leaves-layout.ts`
//! holds the same places, and a unit test compares the two.
//!
//! The block is the header, the lists that the page gives, the maps of the ground, and the leaves.
//! It holds the whole state of the motion, so the module that made the start state and the module
//! that goes on from it work on the same bits.

/// The leaves that the block holds, and the most that move at once.
pub const H_COUNT: usize = 0;
pub const H_MOVING: usize = 1;
/// The seed of the leaves' random numbers.
pub const H_SEED: usize = 2;
/// The leaves that fall from the crowns each second.
pub const H_RATE: usize = 3;
/// The least and the greatest length of a leaf, in meters.
pub const H_SIZE: usize = 4;
/// The ground's samples along each side, its near corner in x and z, and the meters between samples.
pub const H_SIDE: usize = 6;
pub const H_CORNER: usize = 7;
pub const H_CORNER_Z: usize = 8;
pub const H_CELL: usize = 9;
/// The step that the leaves are ready for, which is the first one that the sketch asks for. Steps
/// count from the start of a round.
pub const H_FIRST: usize = 10;
/// How many crowns and stones the lists hold.
pub const H_CROWNS: usize = 11;
/// The share of the leaves that fall dry and brown.
pub const H_DRY: usize = 12;
pub const H_STONES: usize = 13;
/// The darkest and the brightest shade of a leaf's color.
pub const H_SHADE: usize = 14;
/// How fast a leaf sinks through still air, in meters a second.
pub const H_FALL: usize = 16;
/// How high a leaf lies over the sampled ground, in meters.
pub const H_RISE: usize = 17;
/// The height under which a leaf is lost.
pub const H_LOST: usize = 18;
/// The step that the leaves stand at.
pub const H_STEP: usize = 19;
/// The leaves in use as the active list counts them.
pub const H_ACTIVE: usize = 20;
/// The wind's settings, then its ring of pushes and gusts.
pub const H_AIR: usize = 21;
/// Where each list and each map starts.
pub const H_WATER_AT: usize = 56;
pub const H_CROWN_AT: usize = 57;
pub const H_COLOR_AT: usize = 58;
pub const H_STONE_AT: usize = 59;
pub const H_HEIGHT_AT: usize = 60;
pub const H_FLOW_AT: usize = 61;
pub const H_WET_AT: usize = 62;
pub const H_SHELTER_AT: usize = 63;
pub const H_NEAR_AT: usize = 64;
pub const H_FILL_AT: usize = 65;
pub const H_GUST_AT: usize = 66;
pub const H_LEAF_AT: usize = 67;
pub const H_ACTIVE_AT: usize = 68;
/// The first leaf that lies in each cell of the ground, counted from 1.
pub const H_HEAD_AT: usize = 69;
/// The rounds of steps that are over since the sketch's start.
pub const H_PAST: usize = 70;
/// Above 0 where the rows' alpha holds each leaf's age, for the add-on's own shader.
pub const H_AGED: usize = 71;
/// How many places the leaves have, and where the list of them starts.
pub const H_PLACES: usize = 72;
pub const H_PLACE_AT: usize = 73;
/// Where the list of the laid leaves starts. They follow the crowns' own among the leaves.
pub const H_LAID_AT: usize = 74;
/// The leaves that the crowns have, which are the first ones.
pub const H_OWN: usize = 75;
/// The rows at rest up to the last one in use.
pub const H_USED: usize = 76;
/// How far the edges of the driest leaf reach over its middle, as a share of its length. A leaf that
/// lies on its back tips over toward them. At 0 every leaf lies flat on its back.
pub const H_ARCH: usize = 77;
/// The first and the count of the colors that a laid leaf without a color of its own takes.
pub const H_LAID_COLORS: usize = 78;
/// The place whose map the header holds, counted from 1.
pub const H_LOOKS: usize = 80;
/// The points of the finest leaf shape, on which a lying leaf stands: how many, and where the list of
/// them starts. A shape of the page's own has none, and lies on its middle.
pub const H_POINTS: usize = 81;
pub const H_POINTS_AT: usize = 82;
/// The pool of ground maps for the places of laid leaves: how many maps it has, where the list of the
/// places that hold them starts, where the first map starts, and the most samples along a map's side.
/// The list counts places from 1, and has 0 for a free map.
pub const H_POOL: usize = 83;
pub const H_POOL_AT: usize = 84;
pub const H_POOL_MAPS: usize = 85;
pub const H_POOL_SIDE: usize = 86;
/// The length of the header. The lists follow it.
#[cfg(test)]
pub const HEADER: usize = 87;

/// The numbers of the header that belong to one place's map of the ground. Each place keeps its own
/// at its start, in this order.
pub const MAP: [usize; 13] = [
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
/// The first leaf of a place, and how many it has.
pub const P_FIRST: usize = 13;
pub const P_COUNT: usize = 14;
/// The middle and the radius of the ball that holds the place's leaves.
pub const P_MIDDLE: usize = 15;
pub const P_RADIUS: usize = 18;
/// Above 0 while the place's leaves are in use.
pub const P_IN_USE: usize = 19;
/// The first of the place's rows at rest, and how many rows it takes up.
pub const P_ROW: usize = 20;
pub const P_ROWS: usize = 21;
/// The least wind over the ordinary one that lifts any leaf of the place, the least ordinary wind
/// that one settled in, and the last step at which a wind there could lift one.
pub const P_LEAST: usize = 22;
pub const P_GRIP: usize = 23;
pub const P_STIRS: usize = 24;
/// The map of the pool that the place holds, counted from 1, or 0 for none, and above 0 once the
/// place's map is filled. Without one, no wind lifts the place's leaves.
pub const P_MAP: usize = 25;
pub const P_READY: usize = 26;
pub const PLACE: usize = 27;

/// A laid leaf: its place, the ground's slope there, its length, its color and how loose it lies. A
/// length of 0 and a color below 0 leave the choice to chance. The last number is the height that the
/// leaf has in its pile, counted in leaves, which the module works out before the start.
pub const LAID: usize = 11;
pub const D_LAYER: usize = 10;

/// A water: its level, the strength of its long waves, and how far the wind lifts it.
pub const WATER: usize = 3;
/// A crown: its middle, its radius, and the first and the count of its colors.
pub const CROWN: usize = 6;
/// A color, in linear shares.
pub const COLOR: usize = 3;
/// A stone: its middle across the ground, its radius, its top, and where the block keeps the map of
/// its surface, or 0 for a stone without one.
pub const STONE: usize = 5;
/// The samples along each side of a stone's map, which spans the square around the stone.
pub const CAP: usize = 13;
/// The ground's samples along each side of a gust's square, and the numbers that a square holds: the
/// air's velocity across the ground, the leaves that lie there, and how strongly the page's
/// gust blows.
pub const SQUARE: usize = 8;
pub const GUST: usize = 4;

/// A leaf's place, velocity and turn, and its place and turn at the step before.
pub const L_PLACE: usize = 0;
pub const L_SPEED: usize = 3;
pub const L_TURN: usize = 6;
pub const L_LAST_PLACE: usize = 10;
pub const L_LAST_TURN: usize = 13;
/// What the leaf does, and the step since which it does it.
pub const L_STATE: usize = 17;
pub const L_SINCE: usize = 18;
/// Its length, its color, and the height in a pile that it lies in, counted in leaves from 0.
pub const L_SIZE: usize = 19;
pub const L_COLOR: usize = 20;
pub const L_LAYER: usize = 23;
/// The strongest wind that the ordinary air brought to the ground as the leaf came to rest, in meters
/// a second.
pub const L_GRIP: usize = 24;
/// Its own random number from 0 to 1.
pub const L_CHANCE: usize = 25;
/// The step of its birth.
pub const L_BIRTH: usize = 26;
/// How far it floats over the water's surface, at this step and the one before.
pub const L_LIFT: usize = 27;
pub const L_LAST_LIFT: usize = 28;
/// The steps that it has looked for a free spot.
pub const L_TRIES: usize = 29;
/// The water that it floats on, counted from 1.
pub const L_WATER: usize = 30;
/// The next leaf that lies in the same cell, counted from 1.
pub const L_NEXT: usize = 31;
/// The place whose map it reads, counted from 0.
pub const L_HOME: usize = 32;
/// How loose it lies, from 0 for one that no wind lifts to 1.
pub const L_LOOSE: usize = 33;
pub const LEAF: usize = 34;
