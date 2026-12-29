//! The leaves' motion, in fixed steps. A step wakes the leaves that the wind lifts, lets new ones
//! fall from the crowns, and moves each leaf in motion. It reads the block alone, never the camera
//! or the frame rate, so the same steps always give the same leaves.

use null3d_wind::{RING_SLOTS, SETTINGS_FLOATS, SLOT_FLOATS, Settings, Slot, profile, velocity};

use crate::ground::{Ground, Land, ON_TOP, look, place_at, survey};
use crate::layout::*;
use crate::math::*;

/// The steps in each second of sketch time.
pub const RATE: f64 = 30.0;
/// The length of a step, in seconds.
pub const STEP: f32 = 1.0 / 30.0;
/// The steps in a round. The step count starts again after each round, so its 32-bit float holds
/// every whole step however long the sketch runs.
pub const ROUND: f32 = 1_048_576.0;

/// What a leaf does. A leaf out of use waits to fall, and a lying one costs no work in a step.
pub const FREE: f32 = 0.0;
pub const LYING: f32 = 1.0;
pub const AIR: f32 = 2.0;
/// Over the brink of a waterfall, beside its sheet.
pub const FALL: f32 = 3.0;
pub const SLIDE: f32 = 4.0;
/// On its way into the pose that it will lie in.
pub const SETTLE: f32 = 5.0;
pub const FLOAT: f32 = 6.0;
/// Under the water where a fall lands.
pub const UNDER: f32 = 7.0;
/// Shrinking away, to fall again.
pub const SINK: f32 = 8.0;

/// The leaves that a square meter of open ground and of open water holds before the next one looks
/// for another place, and how many more of them a sheltered one holds.
const SPOT: [f32; 2] = [30.0, 160.0];
const RAFT: [f32; 2] = [22.0, 90.0];
/// The share of two leaves' lengths within which one lies on the other.
const OVERLAP: f32 = 0.36;
/// The steps that a leaf looks for a free spot before it lies on the others.
const MOST_TRIES: f32 = 45.0;
/// The steps that a leaf takes into its resting pose.
pub const SETTLE_STEPS: f32 = 14.0;
/// The steps of a leaf's growth in its crown, and of its end.
pub const GROW_STEPS: f32 = 12.0;
pub const SINK_STEPS: f32 = 90.0;
/// The steps that a leaf stays under the water at the foot of a fall.
const UNDER_STEPS: f32 = 30.0;
/// The steps that a leaf floats before the water takes it.
const FLOAT_STEPS: f32 = 5400.0;
/// The share of the leaves and of the gusts' squares that each step looks at.
const TURNS: usize = 16;
/// The most leaves that one step wakes.
const MOST_WAKES: usize = 32;
/// The share of the leaves in motion that new leaves may take up. The rest waits for the leaves
/// that a gust lifts, so the wind always finds room to move the litter.
const FALLING: f32 = 0.5;
/// How far a floating leaf rides over the surface, in meters.
const RIDE: f32 = 0.008;
/// The water's depth in which a floating leaf runs aground, in meters.
const AGROUND: f32 = 0.02;
/// How far the ground drops under the water's level where the water falls over an edge, in meters.
const BRINK: f32 = 0.35;
/// How much a full shelter keeps off the wind.
const SHELTERED: f32 = 0.65;
/// The height over the ground at which the wind meets a lying leaf, in meters.
const LOW: f32 = 0.25;
/// The wind over the ordinary one that lifts the loosest leaf, and how much more the firmest leaf
/// needs, in meters a second.
const LOOSE_GRIP: f32 = 0.1;
const FIRM_GRIP: f32 = 12.0;
/// How far a leaf slips off a stone in one step, in meters.
const STONE_SLIP: f32 = 0.04;
/// The slope that a leaf slides down on its own, and the least height that it loses in each step
/// while it gets anywhere, in meters.
const STEEP: f32 = 0.8;
const GETS_DOWN: f32 = 0.002;
/// How far a leaf on the ground leans, in radians: the least, what chance adds, and what each leaf
/// under it adds to that.
const LEAN: [f32; 3] = [0.01, 0.03, 0.08];
/// How much higher each leaf of a pile lies than the one under it, in meters.
const PILED: f32 = 0.006;
/// The height that the top leaf of the deepest pile lies in, counted in leaves.
pub const DEEPEST: f32 = 6.0;
/// How much of the current a full shelter takes away, and how fast the water draws a leaf into it,
/// in meters a second.
const SLACK: f32 = 0.92;
const DRAWN_IN: f32 = 0.25;
/// The share of the leaves that come to rest on their faces, and how much of the way up to its edges
/// the middle of such a leaf stands.
const ON_FACE: f32 = 0.4;
/// How strongly the leaves curl, from the driest to the freshest: for each part of them the rank at
/// which it ends, and the curl at its two ends. Few curl strongly, some less, and half lie nearly flat.
const CURLS: [(f32, f32, f32); 3] = [(0.17, 1.0, 0.8), (0.5, 0.75, 0.3), (1.0, 0.12, 0.05)];
/// How far a leaf on its back tips over, as shares of the way until its curled edge meets the ground:
/// the least, and what chance adds.
const TIPS: [f32; 2] = [0.1, 0.25];
/// How high a laid leaf lies over the height that the page gives it, in meters.
const LAID_RISE: f32 = 0.002;
/// The colors of the palest and the darkest dry leaf, a tan and an umber in linear shares, and how
/// much of its own dry color covers a leaf's.
const DRY: [V3; 2] = [[0.3, 0.185, 0.085], [0.12, 0.068, 0.032]];
const DRIED: f32 = 0.85;
/// The age from which a leaf is dry.
const DRY_AGE: f32 = 0.6;

/// The steps before the first one that scatter the leaves, the calm ones at their end, and the
/// ordinary steps that follow them.
pub const SCATTER_STEPS: f32 = 120.0;
const CALM_STEPS: f32 = 60.0;
pub const WARM_STEPS: f32 = 600.0;
/// How many times the crowns' rate grows for each full share of the leaves that is missing.
const MAKE_UP: f64 = 20.0;
/// The share of the leaves that the scatter lays out.
const SCATTERED: f32 = 0.88;
/// The share of the scattered leaves that lie anywhere, and the places that each other leaf picks the
/// most sheltered one of.
const LOOSE: f32 = 0.35;
const LOOKS: u32 = 5;

/// The height at which the water's surface reads the air, in meters: the wind blows in full there.
const OVER_WATER: f32 = 100.0;
/// How long a gust that the page sends blows, in seconds. It wanes from its start.
const SENT_LIFE: f64 = 8.0;

/// The air at one time: the wind's settings and the gust that the page sent.
pub struct Air {
    settings: Settings,
    ring: [Slot; RING_SLOTS],
}

impl Air {
    /// The air at a step's time. A gust counts from the step after the page sent it, so a step
    /// that ran just before the page's call meets the same air as one that runs after it.
    pub fn at(block: &[f32], t: f64) -> Self {
        Self::since(block, t, 1.0 / RATE)
    }

    /// The air at a time, as the water's surface is drawn with it.
    pub fn drawn(block: &[f32], t: f64) -> Self {
        Self::since(block, t, 0.0)
    }

    /// The air at a time, where a sent gust starts to blow `wait` seconds after its call.
    fn since(block: &[f32], t: f64, wait: f64) -> Self {
        let at = |i: usize| f64::from(block[H_AIR + i]);
        let settings = Settings {
            speed: at(0),
            heading: at(1),
            ground: at(2),
            seed: at(3),
            gust_strength: at(4),
            gust_radius: at(5),
            gust_wave: at(6),
            gust_speed: at(7),
            swirl: at(8),
            swirl_scale: at(9),
            swirl_drift: at(10),
            push_radius: at(11),
            time: t,
            surge_strength: at(13),
            surge_every: at(14),
            surge_hold: at(15),
            surge_turn: at(16),
        };
        let ring = std::array::from_fn(|i| {
            let from = SETTINGS_FLOATS + i * SLOT_FLOATS;
            let born = at(from + 3);
            let age = t - born;
            let blows = age >= wait && age < SENT_LIFE;
            Slot {
                x: at(from),
                z: at(from + 1),
                strength: if blows {
                    at(from + 2) * (1.0 - age / SENT_LIFE)
                } else {
                    0.0
                },
                born,
            }
        });
        Self { settings, ring }
    }

    pub fn wind(&self, p: V3) -> [f64; 3] {
        self.blown(&self.ring, p)
    }

    /// The wind across a place on the water, as the surface takes it.
    pub fn over_water(&self, x: f32, z: f32) -> [f64; 2] {
        let [along, _, across] = self.wind([x, OVER_WATER, z]);
        [along, across]
    }

    /// How fast the air goes at the height at which it meets a lying leaf, in meters a second.
    pub fn near_ground(&self, x: f32, z: f32) -> f32 {
        let [along, _, across] = self.wind([x, LOW, z]);
        along.hypot(across) as f32
    }

    /// The wind at a place, and how strongly the page's gust blows there.
    fn parts(&self, p: V3) -> ([f64; 3], f64) {
        let wind = self.wind(p);
        if self.ring.iter().all(|slot| slot.strength == 0.0) {
            return (wind, 0.0);
        }
        let calm = self.blown(&[Slot::default(); RING_SLOTS], p);
        (wind, (wind[0] - calm[0]).hypot(wind[2] - calm[2]))
    }

    fn blown(&self, ring: &[Slot; RING_SLOTS], p: V3) -> [f64; 3] {
        let mut out = [0.0; 3];
        velocity(&self.settings, ring, p.map(f64::from), &mut out);
        out
    }

    /// The wind that the air often brings to a lying leaf with no sent gust. The pulses
    /// of the long gusts and the eddies rise a little over it, and stir the loosest leaves.
    fn ordinary(&self) -> f32 {
        let s = &self.settings;
        let top = s.speed.abs() + s.surge_strength;
        (top * profile(s, f64::from(LOW))) as f32
    }
}

/// One leaf, copied out of the block for a step's work on it.
pub type Leaf = [f32; LEAF];

pub fn leaf_at(block: &[f32], leaf: usize) -> usize {
    block[H_LEAF_AT] as usize + leaf * LEAF
}

pub fn read(block: &[f32], leaf: usize) -> Leaf {
    let at = leaf_at(block, leaf);
    std::array::from_fn(|c| block[at + c])
}

pub fn write(block: &mut [f32], leaf: usize, l: &Leaf) {
    let at = leaf_at(block, leaf);
    block[at..at + LEAF].copy_from_slice(l);
}

pub fn v3(l: &Leaf, at: usize) -> V3 {
    [l[at], l[at + 1], l[at + 2]]
}

pub fn quat(l: &Leaf, at: usize) -> Quat {
    [l[at], l[at + 1], l[at + 2], l[at + 3]]
}

fn set<const N: usize>(l: &mut Leaf, at: usize, v: [f32; N]) {
    l[at..at + N].copy_from_slice(&v);
}

fn enter(l: &mut Leaf, state: f32, step: f32) {
    l[L_STATE] = state;
    l[L_SINCE] = step;
}

/// Adds `by` to the count of leaves that lie or float in the cell of a place.
fn fill(block: &mut [f32], x: f32, z: f32, by: f32) {
    let Some(sample) = Land::new(block).sample(x, z) else {
        return;
    };
    let at = block[H_FILL_AT] as usize + sample;
    block[at] = (block[at] + by).max(0.0);
    let gust = square_of(block, sample) + 2;
    block[gust] = (block[gust] + by).max(0.0);
}

/// The room left in the cell of a place, below 0 where too many leaves lie, or 0 off the map.
fn room(block: &[f32], x: f32, z: f32, holds: [f32; 2]) -> f32 {
    Land::new(block).sample(x, z).map_or(0.0, |s| {
        let shelter = block[block[H_SHELTER_AT] as usize + s];
        let area = block[H_CELL] * block[H_CELL];
        let most = ((holds[0] + holds[1] * shelter) * area).max(1.0);
        most - block[block[H_FILL_AT] as usize + s]
    })
}

/// The place of the list's start for the leaves that lie in the cell of a place.
fn head(block: &[f32], x: f32, z: f32) -> Option<usize> {
    let sample = Land::new(block).sample(x, z)?;
    Some(block[H_HEAD_AT] as usize + sample)
}

/// The lowest height, counted in leaves, that no leaf touching this one lies in. It is over the
/// deepest pile's top where every height is taken.
fn free_layer(block: &[f32], l: &Leaf) -> f32 {
    let mut taken = 0u8;
    touching(block, l, |_, layer| taken |= 1 << layer as u8);
    ((!taken).trailing_zeros() as f32).min(DEEPEST + 1.0)
}

/// Lays a leaf down where it is, in the lowest height that the leaves it touches leave free.
pub fn lay_down(block: &mut [f32], leaf: usize, l: &mut Leaf) {
    l[L_LAYER] = free_layer(block, l);
    list(block, leaf, l);
}

/// Puts a leaf that lies on the lists of the cell under it.
pub fn list(block: &mut [f32], leaf: usize, l: &mut Leaf) {
    let (x, z) = (l[L_PLACE], l[L_PLACE + 2]);
    if let Some(head) = head(block, x, z) {
        l[L_NEXT] = block[head];
        block[head] = (leaf + 1) as f32;
    }
    fill(block, x, z, 1.0);
}

/// Takes a leaf off the ground.
pub fn take_up(block: &mut [f32], leaf: usize, l: &Leaf) {
    let (x, z) = (l[L_PLACE], l[L_PLACE + 2]);
    fill(block, x, z, -1.0);
    let Some(mut at) = head(block, x, z) else {
        return;
    };
    while block[at] > 0.0 {
        let held = block[at] as usize - 1;
        if held == leaf {
            block[at] = l[L_NEXT];
            return;
        }
        at = leaf_at(block, held) + L_NEXT;
    }
}

/// Calls `each` with every lying leaf that touches a leaf, and the depth of the pile under it.
fn touching(block: &[f32], l: &Leaf, mut each: impl FnMut(usize, f32)) {
    let cell = block[H_CELL];
    for n in 0..9 {
        let x = l[L_PLACE] + (n % 3) as f32 * cell - cell;
        let z = l[L_PLACE + 2] + (n / 3) as f32 * cell - cell;
        let mut held = head(block, x, z).map_or(0.0, |at| block[at]);
        while held > 0.0 {
            let leaf = held as usize - 1;
            let at = leaf_at(block, leaf);
            let (dx, dz) = (
                block[at] - l[L_PLACE],
                block[at + L_PLACE + 2] - l[L_PLACE + 2],
            );
            let near = OVERLAP * (block[at + L_SIZE] + l[L_SIZE]);
            if dx * dx + dz * dz < near * near {
                each(leaf, block[at + L_LAYER]);
            }
            held = block[at + L_NEXT];
        }
    }
}

/// The gust squares along each side of the map.
pub fn squares(block: &[f32]) -> usize {
    (block[H_SIDE] as usize).div_ceil(SQUARE)
}

/// Where the block keeps the gust square of a sample.
fn square_of(block: &[f32], sample: usize) -> usize {
    let side = block[H_SIDE] as usize;
    let (u, v) = (sample % side / SQUARE, sample / side / SQUARE);
    block[H_GUST_AT] as usize + (v * squares(block) + u) * GUST
}

/// Puts a leaf on the list of those that a step moves.
pub fn activate(block: &mut [f32], leaf: usize) {
    let count = block[H_ACTIVE] as usize;
    let at = block[H_ACTIVE_AT] as usize + count;
    block[at] = leaf as f32;
    block[H_ACTIVE] = (count + 1) as f32;
}

/// The turn that holds a leaf's blade along the ground, a little askew in a way of its own. A leaf
/// that lies on others leans more, and `tips` adds to the lean, in radians.
pub fn lying_turn(slope: [f32; 2], chance: f32, layer: f32, tips: f32) -> Quat {
    let heading = chance * 97.0;
    let lean = LEAN[0] + (LEAN[1] + LEAN[2] * layer) * (chance * 31.0).fract() + tips;
    let way = chance * 61.0;
    let normal = unit([
        -slope[0] + lean * way.cos(),
        1.0,
        -slope[1] + lean * way.sin(),
    ]);
    compose(up_to(normal), about([0.0, 1.0, 0.0], heading))
}

/// True for a leaf that comes to rest on its face, where the leaves' shape has a curl to stand on.
fn on_face(block: &[f32], l: &Leaf) -> bool {
    block[H_ARCH] > 0.0 && (l[L_CHANCE] * 53.0).fract() < ON_FACE
}

/// The turn of a leaf that lies on a slope with `layer` leaves under it, on its back or its face.
fn resting_turn(block: &[f32], l: &Leaf, slope: [f32; 2], layer: f32) -> Quat {
    let chance = l[L_CHANCE];
    if on_face(block, l) {
        let turn = lying_turn(slope, chance, layer, 0.0);
        return compose(turn, about([0.0, 0.0, 1.0], std::f32::consts::PI));
    }
    let curled = 2.0 * block[H_ARCH] * curl(l);
    let tips = curled * (TIPS[0] + TIPS[1] * (chance * 71.0).fract());
    lying_turn(slope, chance, layer, tips)
}

/// The height of a lying leaf's middle over the ground's slope, at which its lowest point touches the
/// ground or the leaves under it.
fn lying_height(block: &[f32], l: &Leaf, turn: Quat, slope: [f32; 2]) -> f32 {
    let up = turned_back(turn, [-slope[0], 1.0, -slope[1]]);
    let up = [up[0], up[1] * curl(l), up[2]];
    let at = block[H_POINTS_AT] as usize;
    let points = &block[at..at + 3 * block[H_POINTS] as usize];
    let lowest = points
        .as_chunks::<3>()
        .0
        .iter()
        .map(|&point| dot(up, point))
        .reduce(f32::min)
        .unwrap_or(0.0);
    l[L_LAYER] * PILED - lowest * l[L_SIZE]
}

/// How high a leaf's middle lies over the ground, and the turn that it lies in.
fn lying(block: &[f32], l: &Leaf, slope: [f32; 2]) -> (f32, Quat) {
    let turn = resting_turn(block, l, slope, l[L_LAYER]);
    (lying_height(block, l, turn, slope), turn)
}

/// The pose in which a leaf lies on the ground at its place.
fn lying_pose(block: &[f32], l: &Leaf, ground: Ground) -> (V3, Quat) {
    let (height, turn) = lying(block, l, ground.slope);
    let y = ground.y + block[H_RISE] + height;
    ([l[L_PLACE], y, l[L_PLACE + 2]], turn)
}

/// A leaf's rank from the driest at 0 to the freshest at 1.
fn dryness(chance: f32) -> f32 {
    (chance * 17.0).fract()
}

/// How strongly a leaf curls, as a share of its shape's own height. The driest leaf curls in full, and
/// the fresher half of the leaves lie nearly flat. The share never passes 1, because the
/// engine picks a row's level by its largest scale.
pub fn curl(l: &Leaf) -> f32 {
    let rank = dryness(l[L_CHANCE]);
    let part = CURLS.partition_point(|&(until, ..)| until <= rank);
    let (until, first, last) = CURLS[part.min(CURLS.len() - 1)];
    let from = if part == 0 { 0.0 } else { CURLS[part - 1].0 };
    first + (last - first) * (rank - from) / (until - from)
}

/// How old a leaf looks, from 0 for the freshest to 1 for the driest, where `dry` is the share of dry
/// leaves. Every dry leaf looks older than each of the others.
pub fn age(l: &Leaf, dry: f32) -> f32 {
    let rank = dryness(l[L_CHANCE]);
    if rank < dry {
        1.0 - (1.0 - DRY_AGE) * rank / dry
    } else {
        DRY_AGE * (1.0 - rank) / (1.0 - dry)
    }
}

/// The wind that a leaf withstands while it slides, in meters a second.
fn friction(l: &Leaf) -> f32 {
    1.4 + 2.6 * (l[L_CHANCE] * 23.0).fract().powi(2)
}

/// The wind over the ordinary one that lifts a lying leaf, in meters a second. It is infinite for
/// one that lies fast.
fn hold(chance: f32, loose: f32) -> f32 {
    (LOOSE_GRIP + FIRM_GRIP * (chance * 41.0).fract()) / loose
}

/// A color of a list, picked by `pick` and darkened by the shade `shade`, both from 0 to 1, for a
/// leaf with the random number `own`. It is brown for a dry leaf.
fn tint(block: &[f32], [first, count]: [f32; 2], [pick, shade]: [f32; 2], own: f32) -> V3 {
    let color = block[H_COLOR_AT] as usize + (first as usize + (pick * count) as usize) * COLOR;
    let shade = block[H_SHADE] + (block[H_SHADE + 1] - block[H_SHADE]) * shade;
    let dried = if dryness(own) < block[H_DRY] {
        DRIED
    } else {
        0.0
    };
    let dark = (own * 29.0).fract();
    std::array::from_fn(|n| {
        let fresh = block[color + n];
        let dry = DRY[0][n] + (DRY[1][n] - DRY[0][n]) * dark;
        (fresh + (dry - fresh) * dried) * shade
    })
}

/// A leaf's length from the least to the greatest, by a random number.
fn length(block: &[f32], chance: f32) -> f32 {
    block[H_SIZE] + (block[H_SIZE + 1] - block[H_SIZE]) * chance
}

/// Makes a leaf at the height of its crown, a step before it sets off.
pub fn born(block: &[f32], leaf: usize, step: f32) -> Leaf {
    let seed = block[H_SEED] as u32;
    let turn = (step as i32 as u32).wrapping_mul(64);
    let chance = |n: u32| random(seed, leaf as u32, turn.wrapping_add(n));
    let crowns = block[H_CROWNS] as usize;
    let at = block[H_CROWN_AT] as usize;
    let area = |c: usize| block[at + c * CROWN + 3].powi(2);
    let mut left = chance(1) * (0..crowns).map(area).sum::<f32>();
    let mut crown = 0;
    while crown + 1 < crowns && left > area(crown) {
        left -= area(crown);
        crown += 1;
    }
    let c = &block[at + crown * CROWN..][..CROWN];
    let way = chance(2) * std::f32::consts::TAU;
    let away = c[3] * chance(3).sqrt();
    let place = [
        c[0] + way.cos() * away,
        c[1] + c[3] * 0.6 * (chance(4) - 0.6),
        c[2] + way.sin() * away,
    ];
    let own = chance(7);
    let turned = unit_turn(std::array::from_fn(|n| chance(8 + n as u32) - 0.5));
    let mut l = [0.0; LEAF];
    set(&mut l, L_PLACE, place);
    set(&mut l, L_LAST_PLACE, place);
    set(&mut l, L_TURN, turned);
    set(&mut l, L_LAST_TURN, turned);
    l[L_SIZE] = length(block, chance(12));
    let color = tint(block, [c[4], c[5]], [chance(5), chance(6)], own);
    set(&mut l, L_COLOR, color);
    l[L_LOOSE] = 1.0;
    l[L_CHANCE] = own;
    l[L_BIRTH] = step;
    enter(&mut l, AIR, step);
    l
}

/// Lays a leaf down where it is, to turn into the pose that it lies in. Under a pile with no height
/// left for it, the leaf shrinks away instead. The leaf lies where the ordinary wind has left it, so
/// only a stronger one lifts it.
fn settle(block: &mut [f32], air: &Air, leaf: usize, l: &mut Leaf, step: f32) {
    lay_down(block, leaf, l);
    set(l, L_SPEED, [0.0; 3]);
    l[L_GRIP] = air.ordinary();
    let least = place_at(block, l[L_HOME] as usize) + P_GRIP;
    block[least] = block[least].min(l[L_GRIP]);
    let fits = l[L_LAYER] <= DEEPEST;
    enter(l, if fits { SETTLE } else { SINK }, step);
}

/// Keeps a leaf out of the stone beside it. A leaf stays on top of a stone whose surface has a map,
/// and slides off the top of any other.
fn past_stone(land: &Land, l: &mut Leaf) {
    let [x, y, z] = v3(l, L_PLACE);
    let Some([sx, sz, r, top, _]) = land.stone(x, z) else {
        return;
    };
    if land.stone_top(x, z).is_some_and(|top| y >= top.y - ON_TOP) {
        return;
    }
    let (dx, dz) = (x - sx, z - sz);
    let away = (dx * dx + dz * dz).sqrt();
    let deep = r + l[L_SIZE] * 0.4 - away;
    if deep <= 0.0 || y > top + 0.01 {
        return;
    }
    let (nx, nz) = if away > 1e-4 {
        (dx / away, dz / away)
    } else {
        (1.0, 0.0)
    };
    let out = deep.min(STONE_SLIP);
    l[L_PLACE] += nx * out;
    l[L_PLACE + 2] += nz * out;
    if deep > 2.0 * STONE_SLIP {
        l[L_PLACE + 1] = l[L_LAST_PLACE + 1].min(top + 0.01).max(y);
        l[L_SPEED + 1] = 0.0;
    }
    let into = l[L_SPEED] * nx + l[L_SPEED + 2] * nz;
    if into < 0.0 {
        l[L_SPEED] -= into * nx;
        l[L_SPEED + 2] -= into * nz;
    }
}

/// The turn that a leaf in the air swings toward: it sways from side to side, or it tumbles.
fn air_turn(l: &Leaf, t: f64) -> (Quat, [f32; 2], f32) {
    let own = l[L_CHANCE];
    // The whole turns go before the number narrows, so the sway keeps its pace on a long run.
    let phase = (t * (0.75 + 0.35 * f64::from(own)) + f64::from(own) * 13.0).fract() as f32
        * std::f32::consts::TAU;
    let spin = (t * (0.12 + 0.2 * f64::from(own)) + f64::from(own) * 7.0).fract() as f32
        * std::f32::consts::TAU;
    let way = [spin.cos(), spin.sin()];
    let axis = [-way[1], 0.0, way[0]];
    let lean = if (own * 41.0).fract() < 0.3 {
        phase
    } else {
        0.75 * phase.sin()
    };
    let turn = compose(about(axis, lean), about([0.0, 1.0, 0.0], spin));
    (turn, way, phase)
}

/// Moves one leaf by a step. `force` scales the wind that pushes the leaves along the ground.
pub fn advance(block: &mut [f32], air: &Air, leaf: usize, step: f32, force: f32) {
    let mut l = read(block, leaf);
    let t = steps(block, step) / RATE;
    let [x, y, z] = v3(&l, L_PLACE);
    let turn = quat(&l, L_TURN);
    set(&mut l, L_LAST_PLACE, [x, y, z]);
    set(&mut l, L_LAST_TURN, turn);
    l[L_LAST_LIFT] = l[L_LIFT];
    let state = l[L_STATE];
    if state == AIR || state == FALL {
        fly(block, air, &mut l, step, t);
    } else if state == SLIDE {
        slide(block, air, leaf, &mut l, step, force);
    } else if state == SETTLE {
        let ground = Land::new(block).floor([x, y, z], ON_TOP);
        let done = l[L_SINCE] + SETTLE_STEPS;
        if let Some(ground) = ground {
            let (place, lies) = lying_pose(block, &l, ground);
            if step >= done {
                // The last step before the leaf lies still keeps the pose that it lies in.
                set(&mut l, L_PLACE, place);
                set(&mut l, L_TURN, lies);
                if step > done {
                    enter(&mut l, LYING, step);
                }
            } else {
                l[L_PLACE + 1] += (place[1] - y) * 0.3;
                set(&mut l, L_TURN, turn_between(turn, lies, 0.3));
            }
        } else {
            take_up(block, leaf, &l);
            enter(&mut l, AIR, step);
        }
    } else if state == FLOAT {
        float(block, air, &mut l, step, t);
    } else if state == UNDER {
        let land = Land::new(block);
        let under = (step - l[L_SINCE]) / UNDER_STEPS;
        let flow = land.flow(x, z);
        l[L_PLACE] += flow[0] * STEP;
        l[L_PLACE + 2] += flow[1] * STEP;
        let water = l[L_WATER] as usize;
        l[L_PLACE + 1] = land.water_numbers(water)[0] - 0.25 * (under * std::f32::consts::PI).sin();
        if under >= 1.0 {
            begin_float(block, air, &mut l, water, step, t);
        }
    } else if state == SINK && step - l[L_SINCE] >= SINK_STEPS {
        take_up(block, leaf, &l);
        l[L_STATE] = FREE;
    }
    if l[L_PLACE + 1] < block[H_LOST] {
        l[L_STATE] = FREE;
    }
    write(block, leaf, &l);
}

fn fly(block: &mut [f32], air: &Air, l: &mut Leaf, step: f32, t: f64) {
    let p = v3(l, L_PLACE);
    let (turn, way, phase) = air_turn(l, t);
    if l[L_STATE] == FALL {
        // Beside the sheet the leaf falls as the water does.
        l[L_SPEED + 1] = (l[L_SPEED + 1] - 9.8 * STEP).max(-14.0);
    } else {
        let wind = air.wind(p);
        let sway = 0.7 * phase.cos();
        let sink = block[H_FALL] * (0.65 + 0.7 * phase.sin().powi(2));
        let want = [
            wind[0] as f32 + way[0] * sway,
            -sink,
            wind[2] as f32 + way[1] * sway,
        ];
        for c in 0..3 {
            l[L_SPEED + c] += (want[c] - l[L_SPEED + c]) * 0.12;
        }
    }
    for c in 0..3 {
        l[L_PLACE + c] = p[c] + l[L_SPEED + c] * STEP;
    }
    let share = if l[L_STATE] == FALL { 0.35 } else { 0.18 };
    let swung = turn_between(quat(l, L_TURN), turn, share);
    set(l, L_TURN, swung);
    let land = Land::new(block);
    past_stone(&land, l);
    let [x, y, z] = v3(l, L_PLACE);
    let water = land.water(x, z);
    if water > 0 {
        let wind = air.over_water(x, z);
        let surface = land.surface(water, x, z, t, wind);
        // A leaf that comes from above meets the surface. One far under it falls past a lower edge.
        if y <= surface + RIDE && y > surface - 1.0 {
            l[L_WATER] = water as f32;
            if l[L_SPEED + 1] < -3.0 {
                enter(l, UNDER, step);
            } else {
                begin_float(block, air, l, water, step, t);
            }
            return;
        }
    }
    // A fast leaf passes a stone's surface by more than a slow one within one step.
    let passed = ON_TOP.max(-1.5 * STEP * l[L_SPEED + 1]);
    if let Some(ground) = land.floor([x, y, z], passed) {
        let low = ground.y + block[H_RISE];
        if y <= low && y > low - 1.0 {
            l[L_PLACE + 1] = low;
            l[L_SPEED + 1] = 0.0;
            l[L_TRIES] = 0.0;
            enter(l, SLIDE, step);
        }
    }
}

fn slide(block: &mut [f32], air: &Air, leaf: usize, l: &mut Leaf, step: f32, force: f32) {
    let [x, y, z] = v3(l, L_PLACE);
    let land = Land::new(block);
    let Some(ground) = land.floor([x, y, z], ON_TOP) else {
        enter(l, AIR, step);
        return;
    };
    let wind = air.wind([x, LOW, z]);
    let open = force * (1.0 - SHELTERED * land.sheltered(x, z));
    let pull = [wind[0] as f32 * open, wind[2] as f32 * open];
    let blows = (pull[0] * pull[0] + pull[1] * pull[1]).sqrt();
    let grip = friction(l) * 0.75;
    let mut want = [0.0f32; 2];
    if blows > grip {
        let share = 0.7 * (blows - 0.5 * grip) / blows;
        want = [pull[0] * share, pull[1] * share];
        let seed = block[H_SEED] as u32;
        let chance = random(seed ^ 0x51, (l[L_CHANCE] * 1e6) as u32, step as i32 as u32);
        if blows > 1.3 * grip && chance < 0.05 {
            // A gust picks the leaf up again.
            l[L_SPEED + 1] = 0.5 + 16.0 * chance;
            l[L_PLACE + 1] = y + l[L_SPEED + 1] * STEP;
            enter(l, AIR, step);
            return;
        }
    }
    let slope = (ground.slope[0].powi(2) + ground.slope[1].powi(2)).sqrt();
    if slope > 1e-3 {
        let up = [ground.slope[0] / slope, ground.slope[1] / slope];
        let climbs = want[0] * up[0] + want[1] * up[1];
        if climbs > 0.0 {
            let held = climbs * (slope / STEEP).min(1.0);
            want = [want[0] - up[0] * held, want[1] - up[1] * held];
        }
        // In a crease the leaf slides from side to side and gets no lower, so it stays there.
        if slope > STEEP && l[L_TRIES] <= MOST_TRIES {
            want = [want[0] - up[0] * 0.8, want[1] - up[1] * 0.8];
        }
    }
    let resting = want == [0.0, 0.0];
    let full = || room(block, x, z, SPOT) <= 0.0 || free_layer(block, l) > DEEPEST;
    if resting && l[L_TRIES] < MOST_TRIES && full() {
        // The spot is full, so the leaf goes on to the emptiest one beside it.
        l[L_TRIES] += 1.0;
        let first = (l[L_CHANCE] * 8.0) as usize;
        let mut best = (f32::MAX, [0.0; 2]);
        for n in 0..8 {
            let way = ((first + n) % 8) as f32 * std::f32::consts::FRAC_PI_4;
            let side = [way.cos(), way.sin()];
            let cell = block[H_CELL];
            let (a, b) = (x + side[0] * cell, z + side[1] * cell);
            let dry = land.water(a, b) == 0;
            if let (true, Some(next)) = (dry, land.floor([a, y, b], ON_TOP)) {
                let cost = 6.0 * (next.y - ground.y).max(0.0) / cell - room(block, a, b, SPOT);
                if cost < best.0 {
                    best = (cost, side);
                }
            }
        }
        if best.0 < f32::MAX {
            want = [best.1[0] * 0.3, best.1[1] * 0.3];
        }
    }
    for (c, want) in [(0, want[0]), (2, want[1])] {
        l[L_SPEED + c] += (want - l[L_SPEED + c]) * 0.3;
    }
    let speed = (l[L_SPEED].powi(2) + l[L_SPEED + 2].powi(2)).sqrt();
    if want == [0.0, 0.0] && speed < 0.05 {
        settle(block, air, leaf, l, step);
        return;
    }
    l[L_PLACE] = x + l[L_SPEED] * STEP;
    l[L_PLACE + 2] = z + l[L_SPEED + 2] * STEP;
    past_stone(&land, l);
    let (nx, nz) = (l[L_PLACE], l[L_PLACE + 2]);
    let next = land.floor([nx, y, nz], ON_TOP);
    let low = next.map_or(f32::NEG_INFINITY, |next| next.y + block[H_RISE]);
    if low > y + 0.12 {
        // A wall stops the leaf at its foot.
        l[L_PLACE] = x;
        l[L_PLACE + 2] = z;
        set(l, L_SPEED, [0.0; 3]);
        l[L_TRIES] += 1.0;
        if l[L_TRIES] > MOST_TRIES {
            settle(block, air, leaf, l, step);
        }
        return;
    }
    let water = land.water(nx, nz);
    let over_water = water > 0 && low < land.water_numbers(water)[0];
    if low < y - 0.12 || over_water {
        enter(l, AIR, step);
        return;
    }
    l[L_PLACE + 1] = low;
    if slope > STEEP && low > y - GETS_DOWN {
        l[L_TRIES] += 1.0;
    }
    // A sliding leaf keeps low, and turns with the way it goes.
    let sways = about([0.0, 1.0, 0.0], speed * 1.94 * (step * 0.7).sin());
    let slope = next.map_or([0.0; 2], |next| next.slope);
    let rolls = compose(sways, resting_turn(block, l, slope, 0.0));
    let turned = turn_between(quat(l, L_TURN), rolls, 0.25);
    set(l, L_TURN, turned);
}

fn begin_float(block: &mut [f32], air: &Air, l: &mut Leaf, water: usize, step: f32, t: f64) {
    let [x, y, z] = v3(l, L_PLACE);
    let wind = air.over_water(x, z);
    let surface = Land::new(block).surface(water, x, z, t, wind);
    l[L_WATER] = water as f32;
    l[L_LIFT] = (y - surface).max(RIDE);
    l[L_LAST_LIFT] = l[L_LAST_PLACE + 1] - surface;
    l[L_PLACE + 1] = surface + l[L_LIFT];
    enter(l, FLOAT, step);
    fill(block, x, z, 1.0);
}

fn float(block: &mut [f32], air: &Air, l: &mut Leaf, step: f32, t: f64) {
    let [x, _, z] = v3(l, L_PLACE);
    let land = Land::new(block);
    let water = l[L_WATER] as usize;
    let wind = air.over_water(x, z);
    let wander = air_turn(l, t).1;
    // At the water's end the leaf keeps the speed that the current gave it.
    let flow = if land.water(x, z) == water {
        let keeps = 1.0 - SLACK * land.sheltered(x, z);
        let into = land.slacker(x, z);
        let flow = land.flow(x, z);
        std::array::from_fn(|c| flow[c] * keeps + into[c] * DRAWN_IN)
    } else {
        [l[L_SPEED], l[L_SPEED + 2]]
    };
    let want = [
        flow[0] + 0.02 * wind[0] as f32 + 0.02 * wander[0],
        flow[1] + 0.02 * wind[1] as f32 + 0.02 * wander[1],
    ];
    l[L_SPEED] += (want[0] - l[L_SPEED]) * 0.15;
    l[L_SPEED + 2] += (want[1] - l[L_SPEED + 2]) * 0.15;
    l[L_SPEED + 1] = 0.0;
    l[L_PLACE] = x + l[L_SPEED] * STEP;
    l[L_PLACE + 2] = z + l[L_SPEED + 2] * STEP;
    past_stone(&land, l);
    let (nx, nz) = (l[L_PLACE], l[L_PLACE + 2]);
    let level = land.water_numbers(water)[0];
    let (from, to) = (land.sample(x, z), land.sample(nx, nz));
    let next = land.ground(nx, nz);
    let mut goes = true;
    if next.is_some_and(|next| next.y > level - RIDE) {
        // The bank stops the leaf.
        goes = false;
    } else if land.water(nx, nz) != water {
        // Past the water's end the leaf goes over the edge where the ground drops away.
        if next.is_none_or(|next| next.y < level - BRINK) {
            fill(block, x, z, -1.0);
            l[L_WATER] = 0.0;
            l[L_LIFT] = 0.0;
            // The leaf sets off a little faster than the sheet, so it falls clear in front of it.
            let speed = (l[L_SPEED].powi(2) + l[L_SPEED + 2].powi(2)).sqrt();
            let faster = 1.3 + 0.15 / speed.max(0.05);
            l[L_SPEED] *= faster;
            l[L_SPEED + 2] *= faster;
            enter(l, FALL, step);
            return;
        }
    } else if from != to && room(block, nx, nz, RAFT) <= 0.0 {
        // Leaves that touch hold each other up, unless they have waited long.
        let held = random(
            block[H_SEED] as u32,
            (l[L_CHANCE] * 1e6) as u32,
            step as i32 as u32,
        );
        goes = held < 0.04;
    }
    let shallow = next.is_some_and(|next| level - next.y < AGROUND);
    if goes {
        if from != to {
            fill(block, x, z, -1.0);
            fill(block, nx, nz, 1.0);
        }
    } else {
        l[L_PLACE] = x;
        l[L_PLACE + 2] = z;
        l[L_SPEED] *= 0.5;
        l[L_SPEED + 2] *= 0.5;
    }
    let (x, z) = (l[L_PLACE], l[L_PLACE + 2]);
    let surface = Land::new(block).surface(water, x, z, t, wind);
    l[L_LIFT] = RIDE + (l[L_LIFT] - RIDE) * 0.6;
    l[L_PLACE + 1] = surface + l[L_LIFT];
    let own = l[L_CHANCE];
    let spin = own * 97.0 + (step - l[L_BIRTH]) * STEP * (own - 0.5);
    let flat = compose(
        up_to(unit([
            0.1 * (own * 9.0).cos(),
            1.0,
            0.1 * (own * 9.0).sin(),
        ])),
        about([0.0, 1.0, 0.0], spin),
    );
    let turned = turn_between(quat(l, L_TURN), flat, 0.2);
    set(l, L_TURN, turned);
    if shallow {
        // A leaf that has run aground is lost sooner.
        l[L_SINCE] -= 1.0;
    }
    if step - l[L_SINCE] >= FLOAT_STEPS {
        fill(block, x, z, -1.0);
        l[L_STATE] = FREE;
    }
}

/// Wakes the lying leaves of a place that the wind can lift, a share of them in each step. While no
/// wind there is strong enough for the loosest one, it looks at no leaf.
fn wake(block: &mut [f32], air: &Air, step: f32, place: usize) {
    let own = place_at(block, place);
    let turn = (step as i64).rem_euclid(TURNS as i64) as usize;
    let side = squares(block);
    let gusts = block[H_GUST_AT] as usize;
    let span = SQUARE as f32 * block[H_CELL];
    for square in (turn..side * side).step_by(TURNS) {
        let at = gusts + square * GUST;
        if block[at + 2] <= 0.0 {
            continue;
        }
        let x = block[H_CORNER] + ((square % side) as f32 + 0.5) * span;
        let z = block[H_CORNER + 1] + ((square / side) as f32 + 0.5) * span;
        let (wind, burst) = air.parts([x, LOW, z]);
        block[at] = wind[0] as f32;
        block[at + 1] = wind[2] as f32;
        block[at + 3] = burst as f32;
        let over = block[at].hypot(block[at + 1]) - block[own + P_GRIP];
        if over.max(block[at + 3]) > block[own + P_LEAST] {
            block[own + P_STIRS] = step;
        }
    }
    if step - block[own + P_STIRS] >= TURNS as f32 {
        return;
    }
    let room = block[H_MOVING];
    let mut woken = 0;
    let first = block[own + P_FIRST] as usize;
    let end = first + block[own + P_COUNT] as usize;
    for leaf in (first + turn..end).step_by(TURNS) {
        let at = leaf_at(block, leaf);
        if block[at + L_STATE] != LYING {
            continue;
        }
        if woken == MOST_WAKES || block[H_ACTIVE] >= room {
            break;
        }
        let (x, z) = (block[at], block[at + 2]);
        let land = Land::new(block);
        let Some(sample) = land.sample(x, z) else {
            continue;
        };
        let gust = square_of(block, sample);
        let (wx, wz) = (block[gust], block[gust + 1]);
        let open = 1.0 - SHELTERED * block[land_shelter(block) + sample];
        // Litter gives way to a wind that beats the one it settled in, or to a sudden gust.
        let lifts = |open: f32| {
            let over = wx.hypot(wz) * open - block[at + L_GRIP];
            over.max(block[gust + 3] * open) > hold(block[at + L_CHANCE], block[at + L_LOOSE])
        };
        if !lifts(open) {
            continue;
        }
        let mut l = read(block, leaf);
        if covered(block, &l) && !lifts(open * 0.6) {
            continue;
        }
        let own = random(block[H_SEED] as u32 ^ 0x77, leaf as u32, step as i32 as u32);
        // The leaf starts from the pose that it lies in, and the air carries it from there.
        let still = quat(&l, L_TURN);
        let place = v3(&l, L_PLACE);
        take_up(block, leaf, &l);
        set(&mut l, L_LAST_PLACE, place);
        set(&mut l, L_LAST_TURN, still);
        l[L_LAYER] = 0.0;
        l[L_TRIES] = 0.0;
        set(&mut l, L_SPEED, [wx * 0.3, 0.7 + 1.3 * own, wz * 0.3]);
        enter(&mut l, AIR, step);
        write(block, leaf, &l);
        activate(block, leaf);
        woken += 1;
    }
}

fn land_shelter(block: &[f32]) -> usize {
    block[H_SHELTER_AT] as usize
}

/// True for a leaf that lies under others.
fn covered(block: &[f32], l: &Leaf) -> bool {
    let mut covered = false;
    touching(block, l, |_, layer| covered |= layer > l[L_LAYER]);
    covered
}

/// Lets new leaves fall, and more of them while the wind and the water have carried many away, so
/// the ground stays covered. It frees a leaf for the next ones where few are left: first one that
/// lies under others in a full spot, then the one that has lain longest.
fn supply(block: &mut [f32], step: f32) {
    let count = block[H_OWN] as usize;
    if count == 0 {
        return;
    }
    let leaves = block[H_LEAF_AT] as usize;
    let state = |block: &[f32], leaf: usize| block[leaves + leaf * LEAF + L_STATE];
    let mut spare = (0..count)
        .filter(|&leaf| matches!(state(block, leaf), FREE | SINK))
        .count();
    let wanted = ((block[H_RATE] * SINK_STEPS * STEP).ceil() as usize + 2).min(count / 4);
    let missing = spare.saturating_sub(wanted) as f64 / count as f64;
    let rate = f64::from(block[H_RATE]) / RATE * (1.0 + MAKE_UP * missing);
    let chance = random(block[H_SEED] as u32 ^ 0x29, 0, step as i32 as u32);
    let mut due = (rate + f64::from(chance)) as usize;
    let mut leaf = 0;
    let most = block[H_MOVING] * FALLING;
    while due > 0 && leaf < count && block[H_ACTIVE] < most {
        if state(block, leaf) == FREE {
            due -= 1;
            spare -= 1;
            let l = born(block, leaf, step);
            write(block, leaf, &l);
            activate(block, leaf);
        }
        leaf += 1;
    }
    if spare >= wanted || block[H_ACTIVE] >= block[H_MOVING] {
        return;
    }
    let mut oldest = (f32::MAX, usize::MAX);
    for leaf in 0..count {
        let at = leaves + leaf * LEAF;
        if block[at + L_STATE] != LYING {
            continue;
        }
        let mut since = block[at + L_SINCE];
        if since - 1e9 >= oldest.0 {
            continue;
        }
        let full = room(block, block[at], block[at + 2], SPOT) <= 0.0;
        if full && covered(block, &read(block, leaf)) {
            since -= 1e9;
        }
        if since < oldest.0 {
            oldest = (since, leaf);
        }
    }
    if oldest.1 != usize::MAX {
        let mut l = read(block, oldest.1);
        let (place, turn) = (v3(&l, L_PLACE), quat(&l, L_TURN));
        set(&mut l, L_LAST_PLACE, place);
        set(&mut l, L_LAST_TURN, turn);
        l[L_WATER] = 0.0;
        enter(&mut l, SINK, step);
        write(block, oldest.1, &l);
        activate(block, oldest.1);
    }
}

/// Moves each active leaf, and drops from the list those that lie still or are out of use.
pub fn move_all(block: &mut [f32], air: &Air, step: f32, force: f32) {
    let list = block[H_ACTIVE_AT] as usize;
    let mut kept = 0;
    for n in 0..block[H_ACTIVE] as usize {
        let leaf = block[list + n];
        let home = block[leaf_at(block, leaf as usize) + L_HOME];
        look(block, home as usize);
        advance(block, air, leaf as usize, step, force);
        let state = block[leaf_at(block, leaf as usize) + L_STATE];
        if state != LYING && state != FREE {
            block[list + kept] = leaf;
            kept += 1;
        }
    }
    block[H_ACTIVE] = kept as f32;
}

/// The share of its size that a leaf is drawn at, at a time counted in steps: it grows in its
/// crown, and shrinks away where it ends.
pub fn drawn_size(l: &Leaf, at: f32) -> f32 {
    let grown = ((at - l[L_BIRTH]) / GROW_STEPS).clamp(0.0, 1.0);
    let left = if l[L_STATE] == SINK {
        1.0 - (at - l[L_SINCE]) / SINK_STEPS
    } else if l[L_STATE] == FLOAT {
        (FLOAT_STEPS - (at - l[L_SINCE])) / SINK_STEPS
    } else {
        1.0
    };
    l[L_SIZE] * grown * left.clamp(0.0, 1.0)
}

/// The pose that a leaf on its way to rest will lie in.
pub fn rest(block: &[f32], l: &Leaf) -> Option<(V3, Quat)> {
    let ground = Land::of(block, l[L_HOME] as usize).floor(v3(l, L_PLACE), ON_TOP)?;
    Some(lying_pose(block, l, ground))
}

/// The steps from the sketch's start to a step of the round.
pub fn steps(block: &[f32], step: f32) -> f64 {
    f64::from(block[H_PAST]) * f64::from(ROUND) + f64::from(step)
}

/// Starts the next round of the step count once this one is over.
fn turn_over(block: &mut [f32]) {
    if block[H_STEP] < ROUND {
        return;
    }
    block[H_PAST] += 1.0;
    block[H_STEP] -= ROUND;
    block[H_FIRST] -= ROUND;
    for leaf in 0..block[H_COUNT] as usize {
        let at = leaf_at(block, leaf);
        block[at + L_SINCE] -= ROUND;
        block[at + L_BIRTH] -= ROUND;
    }
    for place in 0..block[H_PLACES] as usize {
        let at = place_at(block, place) + P_STIRS;
        block[at] -= ROUND;
    }
}

/// Runs one step of the leaves' life. The steps before the first one scatter the leaves first,
/// and then let them live as in any later step.
pub fn step(block: &mut [f32]) {
    turn_over(block);
    let step = block[H_STEP] + 1.0;
    block[H_STEP] = step;
    let air = Air::at(block, steps(block, step) / RATE);
    let scatter = step - block[H_FIRST] + WARM_STEPS;
    if scatter <= 0.0 {
        // The strong wind drives the leaves together, and the calm after it lays them down.
        let force = if scatter < -CALM_STEPS { 1.6 } else { 0.0 };
        move_all(block, &air, step, force);
        if scatter == 0.0 {
            trim(block, step);
        }
        return;
    }
    move_all(block, &air, step, 1.0);
    for place in 0..block[H_PLACES] as usize {
        let at = place_at(block, place);
        if block[at + P_IN_USE] > 0.0 && block[at + P_READY] > 0.0 {
            look(block, place);
            wake(block, &air, step, place);
        }
    }
    if block[H_OWN] > 0.0 {
        look(block, 0);
        supply(block, step);
    }
}

/// Works out the leaf that the page lays at a place of its list.
fn laid(block: &[f32], leaf: usize, step: f32) -> (Leaf, Ground) {
    let from = block[H_LAID_AT] as usize + (leaf - block[H_OWN] as usize) * LAID;
    let given: [f32; LAID] = std::array::from_fn(|n| block[from + n]);
    let [x, y, z, along, across, size, red, green, blue, loose, layer] = given;
    let chance = |n: u32| random(block[H_SEED] as u32 ^ 0x61, leaf as u32, n);
    let own = chance(0);
    let colors = [block[H_LAID_COLORS], block[H_LAID_COLORS + 1]];
    let color = if red < 0.0 {
        tint(block, colors, [chance(1), chance(2)], own)
    } else {
        [red, green, blue]
    };
    let mut l = [0.0; LEAF];
    set(&mut l, L_PLACE, [x, y, z]);
    set(&mut l, L_COLOR, color);
    l[L_SIZE] = if size > 0.0 {
        size
    } else {
        length(block, chance(3))
    };
    l[L_CHANCE] = own;
    l[L_LOOSE] = loose;
    l[L_LAYER] = layer;
    l[L_BIRTH] = step - GROW_STEPS;
    let slope = [along, across];
    (l, Ground { y, slope })
}

/// Lays a place's leaves where the page wants them, at most `most` of them. The page's list is in an
/// order of chance, so the first ones are spread over the whole place. It needs no map of the ground.
pub fn lay_place(block: &mut [f32], place: usize, most: usize) {
    let at = place_at(block, place);
    let step = block[H_STEP];
    let grip = Air::at(block, steps(block, step) / RATE).ordinary();
    let first = block[at + P_FIRST] as usize;
    let count = block[at + P_COUNT] as usize;
    let shown = count.min(most);
    let mut least = f32::MAX;
    for leaf in first..first + count {
        let (mut l, ground) = laid(block, leaf, step);
        l[L_HOME] = place as f32;
        l[L_GRIP] = grip;
        if leaf < first + shown {
            let (height, turn) = lying(block, &l, ground.slope);
            l[L_PLACE + 1] += LAID_RISE + height;
            set(&mut l, L_TURN, turn);
            enter(&mut l, LYING, step);
            least = least.min(hold(l[L_CHANCE], l[L_LOOSE]));
        }
        write(block, leaf, &l);
    }
    for (n, value) in [
        (P_IN_USE, 1.0),
        (P_ROWS, shown as f32),
        (P_LEAST, least),
        (P_GRIP, grip),
        (P_STIRS, -ROUND),
    ] {
        block[at + n] = value;
    }
    if block[at + P_READY] > 0.0 {
        list_place(block, place);
    }
}

/// Lists the leaves that lie at a place in its map of the ground, whose lists start empty.
pub fn list_place(block: &mut [f32], place: usize) {
    look(block, place);
    let samples = (block[H_SIDE] as usize).pow(2);
    let gusts = squares(block).pow(2) * GUST;
    for (map, floats) in [
        (H_FILL_AT, samples),
        (H_HEAD_AT, samples),
        (H_GUST_AT, gusts),
    ] {
        let from = block[map] as usize;
        block[from..from + floats].fill(0.0);
    }
    let at = place_at(block, place);
    let first = block[at + P_FIRST] as usize;
    for leaf in first..first + block[at + P_COUNT] as usize {
        let mut l = read(block, leaf);
        if l[L_STATE] == LYING {
            list(block, leaf, &mut l);
            write(block, leaf, &l);
        }
    }
}

/// Works out the height in its pile that each laid leaf has: the lowest one that no earlier leaf of
/// its place touches it in. So a place that shows only its first leaves needs no other heights.
fn pile(block: &mut [f32]) {
    let own = block[H_OWN] as usize;
    let count = block[H_COUNT] as usize - own;
    // The leaves with a hash of their cell in common, the last one first, all counted from 1.
    let mask = (count * 2).next_power_of_two() - 1;
    let mut heads = vec![0u32; mask + 1];
    let mut next = vec![0u32; count + 1];
    let leaves: Vec<_> = (own..own + count)
        .map(|leaf| laid(block, leaf, 0.0).0)
        .collect();
    let cell = leaves.iter().map(|l| l[L_SIZE]).fold(1e-3, f32::max) * 2.0 * OVERLAP;
    let hash = |i: i32, j: i32| {
        let mixed = (i as u32).wrapping_mul(0x9E37_79B1) ^ (j as u32).wrapping_mul(0x85EB_CA77);
        (mixed ^ (mixed >> 15)) as usize & mask
    };
    let mut layers = vec![0.0f32; count];
    for place in usize::from(own > 0)..block[H_PLACES] as usize {
        let at = place_at(block, place);
        let first = block[at + P_FIRST] as usize - own;
        for n in first..first + block[at + P_COUNT] as usize {
            let l = &leaves[n];
            let [x, y, z] = v3(l, L_PLACE);
            let (i, j) = ((x / cell).floor() as i32, (z / cell).floor() as i32);
            let mut taken = 0u8;
            for k in 0..9 {
                let mut held = heads[hash(i + k % 3 - 1, j + k / 3 - 1)] as usize;
                while held > first {
                    let other = &leaves[held - 1];
                    let near = OVERLAP * (other[L_SIZE] + l[L_SIZE]);
                    let [dx, dy, dz] = [other[0] - x, other[1] - y, other[2] - z];
                    // A leaf on another step or floor lies in another pile.
                    if dx * dx + dz * dz < near * near && dy.abs() < 2.0 * near {
                        taken |= 1 << layers[held - 1] as u8;
                    }
                    held = next[held] as usize;
                }
            }
            layers[n] = ((!taken).trailing_zeros() as f32).min(DEEPEST);
            let head = &mut heads[hash(i, j)];
            next[n + 1] = std::mem::replace(head, n as u32 + 1);
        }
    }
    let list = block[H_LAID_AT] as usize + D_LAYER;
    for (n, layer) in layers.into_iter().enumerate() {
        block[list + n * LAID] = layer;
    }
}

/// Takes a place's leaves out of use.
pub fn clear_place(block: &mut [f32], place: usize) {
    let at = place_at(block, place);
    block[at + P_IN_USE] = 0.0;
    let first = block[at + P_FIRST] as usize;
    let own = first..first + block[at + P_COUNT] as usize;
    let list = block[H_ACTIVE_AT] as usize;
    let mut kept = 0;
    for n in 0..block[H_ACTIVE] as usize {
        let leaf = block[list + n];
        if !own.contains(&(leaf as usize)) {
            block[list + kept] = leaf;
            kept += 1;
        }
    }
    block[H_ACTIVE] = kept as f32;
    for leaf in own {
        let state = leaf_at(block, leaf) + L_STATE;
        block[state] = FREE;
    }
}

/// Scatters most of the crowns' leaves close over the ground around them, long before the start.
/// Without crowns there is nothing to scatter, so the block is ready at once.
pub fn begin(block: &mut [f32]) {
    if block[H_COUNT] > block[H_OWN] {
        pile(block);
    }
    block[H_ACTIVE] = 0.0;
    if block[H_OWN] == 0.0 {
        block[H_STEP] = block[H_FIRST];
        return;
    }
    look(block, 0);
    survey(block);
    let at = place_at(block, 0);
    block[at + P_LEAST] = LOOSE_GRIP;
    block[at + P_GRIP] = f32::MAX;
    block[at + P_STIRS] = -ROUND;
    let step = block[H_FIRST] - SCATTER_STEPS - WARM_STEPS;
    block[H_STEP] = step;
    let seed = block[H_SEED] as u32;
    let count = block[H_OWN] as usize;
    for leaf in 0..(count as f32 * SCATTERED) as usize {
        let mut l = born(block, leaf, step);
        let crown = crown_of(block, l[L_PLACE], l[L_PLACE + 2]);
        let land = Land::new(block);
        // Past winds left most leaves in the more sheltered of the places that they came by.
        let places = if random(seed ^ 0x34, leaf as u32, 0) < LOOSE {
            1
        } else {
            LOOKS
        };
        let mut best = (-1.0, [0.0; 3]);
        for n in 0..LOOKS + places {
            let chance = |k: u32| random(seed ^ 0x33, leaf as u32, n * 4 + k);
            let way = chance(0) * std::f32::consts::TAU;
            let away = crown[2] * 1.45 * chance(1).powf(0.65);
            let (x, z) = (crown[0] + way.cos() * away, crown[1] + way.sin() * away);
            let Some(ground) = land.floor([x, f32::MAX, z], 0.0) else {
                continue;
            };
            let shelter = land.sheltered(x, z);
            if shelter > best.0 {
                best = (shelter, [x, ground.y.max(land.level(x, z)), z]);
            }
            if n + 1 >= places {
                break;
            }
        }
        if best.0 < 0.0 {
            continue;
        }
        let [x, y, z] = best.1;
        let [x, z] = if land.water(x, z) == 0 && land.stone_top(x, z).is_none() {
            land.heaped(x, z, best.0)
        } else {
            [x, z]
        };
        let place = [x, y + 0.05 + 0.2 * random(seed ^ 0x35, leaf as u32, 0), z];
        set(&mut l, L_PLACE, place);
        set(&mut l, L_LAST_PLACE, place);
        write(block, leaf, &l);
        activate(block, leaf);
    }
}

/// The middle and the radius of the crown nearest to a place.
fn crown_of(block: &[f32], x: f32, z: f32) -> [f32; 3] {
    let at = block[H_CROWN_AT] as usize;
    let mut best = (f32::MAX, [0.0; 3]);
    let crowns = &block[at..][..block[H_CROWNS] as usize * CROWN];
    for crown in crowns.as_chunks::<CROWN>().0 {
        let away = (crown[0] - x).powi(2) + (crown[2] - z).powi(2);
        if away < best.0 {
            best = (away, [crown[0], crown[2], crown[3]]);
        }
    }
    best.1
}

/// Ends the scatter: the leaves that come to rest lie down at once, a few keep floating, and what
/// else still moves goes back to the crowns.
fn trim(block: &mut [f32], step: f32) {
    let list = block[H_ACTIVE_AT] as usize;
    let mut kept = 0;
    let floats = (block[H_MOVING] * 0.25) as usize;
    for n in 0..block[H_ACTIVE] as usize {
        let leaf = block[list + n];
        let mut l = read(block, leaf as usize);
        let resting = (l[L_STATE] == SETTLE).then(|| rest(block, &l)).flatten();
        if let Some((place, turn)) = resting {
            set(&mut l, L_PLACE, place);
            set(&mut l, L_LAST_PLACE, place);
            set(&mut l, L_TURN, turn);
            set(&mut l, L_LAST_TURN, turn);
            enter(&mut l, LYING, step);
        } else if l[L_STATE] == FLOAT && kept < floats {
            block[list + kept] = leaf;
            kept += 1;
        } else {
            if l[L_STATE] == FLOAT {
                fill(block, l[L_PLACE], l[L_PLACE + 2], -1.0);
            } else if matches!(l[L_STATE], SETTLE | SINK) {
                take_up(block, leaf as usize, &l);
            }
            l[L_STATE] = FREE;
        }
        write(block, leaf as usize, &l);
    }
    block[H_ACTIVE] = kept as f32;
}
