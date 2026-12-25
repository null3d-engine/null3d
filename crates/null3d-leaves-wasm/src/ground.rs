//! What a leaf asks of the land: the ground's height and slope, how sheltered a place is, the stone
//! beside it, and the water over it.

use crate::layout::*;
use crate::math::{V3, random};

/// How far around a place its shelter looks, in meters.
const SHELTER_REACH: f32 = 0.9;
/// How much lower than its surroundings a fully sheltered place lies, in meters.
const SHELTER_DEPTH: f32 = 0.16;
/// How far a stone shelters the ground around it, in meters.
const STONE_LEE: f32 = 0.45;
/// How many of its radii the slack water behind a stone reaches down the current.
const WAKE: f32 = 4.0;
/// How sheltered the edge of the land and of the water is, where the two meet.
const BANK: f32 = 0.55;
/// How far from the edge a bank shelters, and how far the land there may lie from the water's level,
/// in meters.
const BANK_REACH: f32 = 0.6;
const BANK_HIGH: f32 = 0.3;
/// How far apart the thick and the thin patches of the litter lie, in meters, and the shelter that
/// grass, twigs and roots too small for the map give the thickest ones.
const PATCH: f32 = 1.1;
const PATCHES: f32 = 0.45;

/// How sheltered the top of a stone is: moss and damp hollows hold the leaves there.
const TOP_SHELTER: f32 = 1.0;
/// How far under a stone's surface a leaf still counts as on it, in meters.
pub const ON_TOP: f32 = 0.12;

/// The ground at a place: its height and its slope along x and z.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ground {
    pub y: f32,
    pub slope: [f32; 2],
}

/// Where the block keeps a place.
pub fn place_at(block: &[f32], place: usize) -> usize {
    block[H_PLACE_AT] as usize + place * PLACE
}

/// How far a camera is from the ball around a place's leaves, in meters. It is below 0 inside the ball.
pub fn away(block: &[f32], place: usize, camera: V3) -> f32 {
    let at = place_at(block, place);
    let way: V3 = std::array::from_fn(|c| block[at + P_MIDDLE + c] - camera[c]);
    way.iter().map(|x| x * x).sum::<f32>().sqrt() - block[at + P_RADIUS]
}

/// Puts a place's map in the header, where every rule of the motion reads it.
pub fn look(block: &mut [f32], place: usize) {
    let looks = (place + 1) as f32;
    if block[H_LOOKS] == looks {
        return;
    }
    let from = place_at(block, place);
    for (n, at) in MAP.into_iter().enumerate() {
        block[at] = block[from + n];
    }
    block[H_LOOKS] = looks;
}

/// The land's maps, read from the block.
pub struct Land<'a> {
    pub block: &'a [f32],
    side: usize,
    corner: [f32; 2],
    cell: f32,
    height: usize,
    flow: usize,
    wet: usize,
    shelter: usize,
    near: usize,
    waters: usize,
    stones: usize,
}

impl<'a> Land<'a> {
    /// The land of the place whose map the header holds.
    pub fn new(block: &'a [f32]) -> Self {
        Self::from_map(block, MAP.map(|at| block[at]))
    }

    /// The land of a place, whichever map the header holds.
    pub fn of(block: &'a [f32], place: usize) -> Self {
        let from = place_at(block, place);
        Self::from_map(block, std::array::from_fn(|n| block[from + n]))
    }

    fn from_map(block: &'a [f32], map: [f32; MAP.len()]) -> Self {
        let [side, x, z, cell, _, height, flow, wet, shelter, near, ..] = map;
        Self {
            block,
            side: side as usize,
            corner: [x, z],
            cell,
            height: height as usize,
            flow: flow as usize,
            wet: wet as usize,
            shelter: shelter as usize,
            near: near as usize,
            waters: block[H_WATER_AT] as usize,
            stones: block[H_STONE_AT] as usize,
        }
    }

    /// The sample nearest to a place, or none past the map's edge.
    pub fn sample(&self, x: f32, z: f32) -> Option<usize> {
        let u = ((x - self.corner[0]) / self.cell).round();
        let v = ((z - self.corner[1]) / self.cell).round();
        let most = (self.side - 1) as f32;
        (u >= 0.0 && v >= 0.0 && u <= most && v <= most)
            .then(|| v as usize * self.side + u as usize)
    }

    /// The ground under a place, or none where there is no ground.
    pub fn ground(&self, x: f32, z: f32) -> Option<Ground> {
        height_in(
            &self.block[self.height..],
            self.side,
            self.cell,
            [x - self.corner[0], z - self.corner[1]],
        )
    }

    /// The surface of the stone at a place, for a stone that has a map of it.
    pub fn stone_top(&self, x: f32, z: f32) -> Option<Ground> {
        let [sx, sz, r, _, cap] = self.stone(x, z)?;
        if cap == 0.0 {
            return None;
        }
        let cell = 2.0 * r / (CAP - 1) as f32;
        let from = [x - sx + r, z - sz + r];
        height_in(&self.block[cap as usize..], CAP, cell, from)
    }

    /// What a leaf at a place comes down on: the top of a stone under it, or the ground. A leaf
    /// deeper than `under` below the stone's surface is beside the stone, not on it.
    pub fn floor(&self, [x, y, z]: V3, under: f32) -> Option<Ground> {
        self.stone_top(x, z)
            .filter(|top| y >= top.y - under)
            .or_else(|| self.ground(x, z))
    }

    /// The water over a place, counted from 1, or 0 for none.
    pub fn water(&self, x: f32, z: f32) -> usize {
        self.sample(x, z)
            .map_or(0, |s| self.block[self.wet + s] as usize)
    }

    /// A water's level, the strength of its waves and its wind lift.
    pub fn water_numbers(&self, water: usize) -> [f32; 3] {
        let at = self.waters + (water - 1) * WATER;
        [self.block[at], self.block[at + 1], self.block[at + 2]]
    }

    /// The current at a place, in meters a second.
    pub fn flow(&self, x: f32, z: f32) -> [f32; 2] {
        self.sample(x, z).map_or([0.0; 2], |s| {
            let at = self.flow + s * 2;
            [self.block[at], self.block[at + 1]]
        })
    }

    /// How sheltered a place is, from 0 to 1.
    pub fn sheltered(&self, x: f32, z: f32) -> f32 {
        self.sample(x, z)
            .map_or(0.0, |s| self.block[self.shelter + s])
    }

    /// The way from a place on the water into slacker water, as its shelter's change over a cell.
    pub fn slacker(&self, x: f32, z: f32) -> [f32; 2] {
        let own = self.sheltered(x, z);
        let at = |dx: f32, dz: f32| {
            let (x, z) = (x + dx * self.cell, z + dz * self.cell);
            if self.water(x, z) > 0 {
                self.sheltered(x, z)
            } else {
                own
            }
        };
        [at(1.0, 0.0) - at(-1.0, 0.0), at(0.0, 1.0) - at(0.0, -1.0)]
    }

    /// A place drawn toward the middle of the heap in its cell, the more the better it is sheltered.
    pub fn heaped(&self, x: f32, z: f32, shelter: f32) -> [f32; 2] {
        let Some(sample) = self.sample(x, z) else {
            return [x, z];
        };
        let seed = self.block[H_SEED] as u32 ^ 0x41;
        let own = |n: u32| random(seed, sample as u32, n) - 0.5;
        let (u, v) = (sample % self.side, sample / self.side);
        let middle = [
            self.corner[0] + (u as f32 + 0.7 * own(0)) * self.cell,
            self.corner[1] + (v as f32 + 0.7 * own(1)) * self.cell,
        ];
        let share = 0.65 * shelter;
        [x + (middle[0] - x) * share, z + (middle[1] - z) * share]
    }

    /// The level of the water over a place, or the lowest number where there is none.
    pub fn level(&self, x: f32, z: f32) -> f32 {
        match self.water(x, z) {
            0 => f32::MIN,
            water => self.water_numbers(water)[0],
        }
    }

    /// The stone beside a place, as the block keeps it.
    pub fn stone(&self, x: f32, z: f32) -> Option<[f32; STONE]> {
        let near = self.block[self.near + self.sample(x, z)?] as usize;
        (near > 0).then(|| {
            let at = self.stones + (near - 1) * STONE;
            std::array::from_fn(|c| self.block[at + c])
        })
    }

    /// The height of a water's surface at a place and a time, in the air there.
    pub fn surface(&self, water: usize, x: f32, z: f32, t: f64, air: [f64; 2]) -> f32 {
        let [level, strength, lift] = self.water_numbers(water);
        let place = [f64::from(x), f64::from(z)];
        let mut y = f64::from(level);
        if strength != 0.0 {
            let flow = self.flow(x, z).map(f64::from);
            y = null3d_wave::height(place, t, y, f64::from(strength), flow);
        }
        if lift != 0.0 {
            y += f64::from(lift) * null3d_wave::wind_lift(place, t, air);
        }
        y as f32
    }
}

/// The height and the slope of a square map of heights at a place `[u, v]` meters from its near
/// corner, or none off the map and beside a sample with no height.
fn height_in(map: &[f32], side: usize, cell: f32, [u, v]: [f32; 2]) -> Option<Ground> {
    let (u, v) = (u / cell, v / cell);
    let most = (side - 1) as f32;
    if !(u >= 0.0 && v >= 0.0 && u < most && v < most) {
        return None;
    }
    let (i, j) = (u as usize, v as usize);
    let (f, g) = (u - i as f32, v - j as f32);
    let at = j * side + i;
    let near = [map[at], map[at + 1]];
    let far = [map[at + side], map[at + side + 1]];
    let left = near[0] + (far[0] - near[0]) * g;
    let right = near[1] + (far[1] - near[1]) * g;
    let y = left + (right - left) * f;
    if !y.is_finite() {
        return None;
    }
    let back = near[0] + (near[1] - near[0]) * f;
    let front = far[0] + (far[1] - far[0]) * f;
    Some(Ground {
        y,
        slope: [(right - left) / cell, (front - back) / cell],
    })
}

/// How thick the litter lies at a place, from 0 to 1, whatever the ground's shape there.
fn patch(seed: u32, x: f32, z: f32) -> f32 {
    let (u, v) = (x / PATCH, z / PATCH);
    let (i, j) = (u.floor(), v.floor());
    let ease = |t: f32| t * t * (3.0 - 2.0 * t);
    let (f, g) = (ease(u - i), ease(v - j));
    let at = |a: f32, b: f32| random(seed ^ 0x43, (i + a) as i32 as u32, (j + b) as i32 as u32);
    let left = at(0.0, 0.0) + (at(0.0, 1.0) - at(0.0, 0.0)) * g;
    let right = at(1.0, 0.0) + (at(1.0, 1.0) - at(1.0, 0.0)) * g;
    ((left + (right - left) * f - 0.5) * 2.5).clamp(0.0, 1.0)
}

/// How slack the water is at a place beside a stone, where the current goes past it.
fn wake([dx, dz]: [f32; 2], r: f32, [cx, cz]: [f32; 2]) -> f32 {
    let speed = (cx * cx + cz * cz).sqrt();
    if speed < 1e-3 {
        return 0.0;
    }
    let along = (dx * cx + dz * cz) / speed;
    let across = (dx * cz - dz * cx).abs() / speed;
    if along < 0.0 {
        return 0.0;
    }
    let behind = 1.0 - (along - r).max(0.0) / ((WAKE - 1.0) * r);
    // The slack water narrows as it goes down the current.
    let beside = 1.0 - across / (r * (0.5 + 0.6 * behind.max(0.0)));
    (behind.min(1.0) * (2.0 * beside).min(1.0)).max(0.0)
}

/// How sheltered a sample is by a bank: the water's edge beside the land, or the land beside water.
/// The edge that the water falls over is no bank.
fn bank(block: &[f32], u: usize, v: usize) -> f32 {
    let side = block[H_SIDE] as usize;
    let [height, wet, waters] = [H_HEIGHT_AT, H_WET_AT, H_WATER_AT].map(|at| block[at] as usize);
    let own = block[wet + v * side + u];
    let near = (BANK_REACH / block[H_CELL]).round().max(1.0) as usize;
    let mut most = 0.0f32;
    for reach in 1..=near {
        let sides = [
            (u.wrapping_sub(reach), v),
            (u + reach, v),
            (u, v.wrapping_sub(reach)),
            (u, v + reach),
        ];
        for (a, b) in sides {
            if a >= side || b >= side {
                continue;
            }
            let other = block[wet + b * side + a];
            if (other > 0.0) == (own > 0.0) {
                continue;
            }
            let (land, water) = if own > 0.0 {
                (b * side + a, own)
            } else {
                (v * side + u, other)
            };
            let level = block[waters + (water as usize - 1) * WATER];
            if (block[height + land] - level).abs() < BANK_HIGH {
                most = most.max(BANK * (1.0 - (reach - 1) as f32 / near as f32));
            }
        }
    }
    most
}

/// Fills the maps that follow from the ground, the water and the stones: the stone nearest to each
/// sample, and how sheltered it lies. A hollow is sheltered, and so are the ground beside a stone,
/// both sides of a bank, and the water behind a stone that stands in the current.
pub fn survey(block: &mut [f32]) {
    let side = block[H_SIDE] as usize;
    let cell = block[H_CELL];
    let corner = [block[H_CORNER], block[H_CORNER + 1]];
    let seed = block[H_SEED] as u32;
    let [height, shelter, near, stones, wet, flow] = [
        H_HEIGHT_AT,
        H_SHELTER_AT,
        H_NEAR_AT,
        H_STONE_AT,
        H_WET_AT,
        H_FLOW_AT,
    ]
    .map(|at| block[at] as usize);
    let reach = ((SHELTER_REACH / cell).round() as usize).max(1);
    for v in 0..side {
        for u in 0..side {
            let own = block[height + v * side + u];
            let mut sum = 0.0;
            let mut count = 0.0;
            let sides = [
                (u.wrapping_sub(reach), v),
                (u + reach, v),
                (u, v.wrapping_sub(reach)),
                (u, v + reach),
            ];
            for (a, b) in sides {
                if a < side && b < side {
                    let y = block[height + b * side + a];
                    if y.is_finite() {
                        sum += y;
                        count += 1.0;
                    }
                }
            }
            let sample = v * side + u;
            let bank = bank(block, u, v);
            let water = block[wet + sample] > 0.0;
            block[shelter + sample] = if water {
                bank
            } else if own.is_finite() && count > 0.0 {
                let hollow = ((sum / count - own) / SHELTER_DEPTH).clamp(0.0, 1.0);
                let (x, z) = (corner[0] + u as f32 * cell, corner[1] + v as f32 * cell);
                (hollow.max(bank) + PATCHES * patch(seed, x, z)).min(1.0)
            } else {
                0.0
            };
            block[near + v * side + u] = 0.0;
        }
    }
    for stone in 0..block[H_STONES] as usize {
        let at = stones + stone * STONE;
        let [x, z, r, _, cap] = std::array::from_fn(|c| block[at + c]);
        let wide = r + STONE_LEE.max(WAKE * r);
        let least = |c: f32, from: f32| (((c - wide - from) / cell).ceil().max(0.0)) as usize;
        let most = |c: f32, from: f32| ((c + wide - from) / cell).floor();
        let (last_u, last_v) = (most(x, corner[0]), most(z, corner[1]));
        if last_u < 0.0 || last_v < 0.0 {
            continue;
        }
        for v in least(z, corner[1])..=(last_v as usize).min(side - 1) {
            for u in least(x, corner[0])..=(last_u as usize).min(side - 1) {
                let dx = corner[0] + u as f32 * cell - x;
                let dz = corner[1] + v as f32 * cell - z;
                let away = (dx * dx + dz * dz).sqrt() - r;
                let sample = v * side + u;
                if block[wet + sample] > 0.0 {
                    let current = [block[flow + sample * 2], block[flow + sample * 2 + 1]];
                    let slack = wake([dx, dz], r, current);
                    let own = &mut block[shelter + sample];
                    *own = own.max(slack);
                }
                if away > STONE_LEE {
                    continue;
                }
                let held = block[near + sample] as usize;
                let nearer = held == 0 || {
                    let other = stones + (held - 1) * STONE;
                    let ox = corner[0] + u as f32 * cell - block[other];
                    let oz = corner[1] + v as f32 * cell - block[other + 1];
                    (ox * ox + oz * oz).sqrt() - block[other + 2] > away
                };
                if nearer {
                    block[near + sample] = (stone + 1) as f32;
                }
                if away < 0.0 && cap > 0.0 {
                    block[shelter + sample] = TOP_SHELTER;
                } else if block[wet + sample] == 0.0 {
                    let lee = 1.0 - away.max(0.0) / STONE_LEE;
                    let own = &mut block[shelter + sample];
                    *own = own.max(lee);
                }
            }
        }
    }
}
