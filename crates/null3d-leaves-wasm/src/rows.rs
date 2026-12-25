//! The rows that draw the leaves: one for each leaf that lies still, which changes only when the
//! leaf comes to rest or sets off, and one for each leaf in motion.
//!
//! Motion blur and the frames' blending compare where a row stands with where it stood a frame
//! before. So a row that takes on another leaf stands at its new place for one frame before it
//! shows, and the leaf keeps the row that it had for that frame.

use crate::ground::Land;
use crate::layout::*;
use crate::math::*;
use crate::motion::{
    Air, FLOAT, FREE, LYING, Leaf, RATE, SETTLE, curl, drawn_size, leaf_at, quat, read, rest,
    steps, v3,
};

/// The numbers of a row: its place, its turn, its size along each axis and its color with alpha. The rows
/// keep each kind of number in a run of its own, as a batch does, so a page copies whole runs.
pub const ROW: usize = 14;

/// Which row draws which leaf.
#[derive(Default)]
pub struct Rows {
    /// The rows of the leaves in motion, and then those of the leaves that lie.
    pub rows: Vec<f32>,
    total: usize,
    /// The lying leaves whose rows changed.
    pub changed: Vec<u32>,
    /// The step since which each leaf's row shows it at rest, or NaN while the row is hidden.
    shown: Vec<f32>,
    /// The step at which each row took up the place that its leaf comes to rest in.
    ready: Vec<f32>,
    /// The row in motion that each leaf has, counted from 1, and the leaf that each such row has.
    slot: Vec<u32>,
    holder: Vec<u32>,
    drawn: bool,
}

/// Where a row without a leaf stands: out of reach of every view and light. At a place in the scene
/// it would still cost its triangles in each of them, whatever its size.
const NOWHERE: V3 = [0.0, -1.0e5, 0.0];

impl Rows {
    /// Sets a row's size. A leaf that curls more is taller.
    fn resize(&mut self, row: usize, size: f32, curl: f32) {
        self.rows[self.total * 7 + row * 3..][..3].copy_from_slice(&[size, size * curl, size]);
    }

    /// Hides a row that no leaf has.
    fn clear(&mut self, row: usize) {
        self.rows[row * 3..][..3].copy_from_slice(&NOWHERE);
        self.resize(row, 0.0, 0.0);
    }

    fn put(&mut self, row: usize, place: V3, turn: Quat, size: f32, l: &Leaf) {
        let total = self.total;
        self.rows[row * 3..][..3].copy_from_slice(&place);
        self.rows[total * 3 + row * 4..][..4].copy_from_slice(&turn);
        self.resize(row, size, curl(l));
        let color = &mut self.rows[total * 10 + row * 4..][..4];
        color[..COLOR].copy_from_slice(&l[L_COLOR..L_COLOR + COLOR]);
        color[COLOR] = 1.0;
    }

    /// A row's place, turn and size.
    #[cfg(test)]
    pub fn row(&self, row: usize) -> (V3, Quat, f32) {
        let total = self.total;
        let at = |from: usize| self.rows[from];
        (
            std::array::from_fn(|c| at(row * 3 + c)),
            std::array::from_fn(|c| at(total * 3 + row * 4 + c)),
            at(total * 7 + row * 3),
        )
    }

    /// Makes room for the leaves of a block, with every row hidden.
    pub fn reset(&mut self, block: &[f32]) {
        let (count, moving) = (block[H_COUNT] as usize, block[H_MOVING] as usize);
        *self = Self {
            rows: vec![0.0; (count + moving) * ROW],
            total: count + moving,
            changed: Vec::with_capacity(count * 2),
            shown: vec![f32::NAN; count],
            ready: vec![f32::NAN; count],
            slot: vec![0; count],
            holder: vec![0; moving],
            drawn: false,
        };
        for row in 0..self.total {
            self.clear(row);
        }
    }

    fn release(&mut self, leaf: usize) {
        let slot = std::mem::take(&mut self.slot[leaf]) as usize;
        if slot > 0 {
            self.holder[slot - 1] = 0;
            self.clear(slot - 1);
        }
    }

    /// Hides a leaf's row at rest.
    fn hide(&mut self, leaf: usize) {
        if !self.shown[leaf].is_nan() {
            self.shown[leaf] = f32::NAN;
            self.clear(self.holder.len() + leaf);
            self.changed.push(leaf as u32);
        }
    }

    /// Writes the rows for a time in seconds of the sketch.
    pub fn draw(&mut self, block: &[f32], time: f64) {
        self.changed.clear();
        let moving = self.holder.len();
        // Counted from the start of the round, as the leaves count their steps.
        let at = time * RATE - steps(block, 0.0);
        let last = f64::from(block[H_STEP]) - 1.0;
        let share = (at - last).clamp(0.0, 1.0) as f32;
        let air = Air::drawn(block, time);
        let mut free = 0;
        for leaf in 0..self.slot.len() {
            let state = block[leaf_at(block, leaf) + L_STATE];
            if state == FREE {
                self.release(leaf);
                self.hide(leaf);
                continue;
            }
            if state == LYING {
                let since = block[leaf_at(block, leaf) + L_SINCE];
                if self.shown[leaf] != since {
                    let l = read(block, leaf);
                    let (place, turn) = (v3(&l, L_PLACE), quat(&l, L_TURN));
                    self.put(moving + leaf, place, turn, l[L_SIZE], &l);
                    self.shown[leaf] = since;
                    self.changed.push(leaf as u32);
                    self.release(leaf);
                }
                continue;
            }
            let l = read(block, leaf);
            if state == SETTLE && self.ready[leaf] != l[L_SINCE] && self.shown[leaf].is_nan() {
                self.ready[leaf] = l[L_SINCE];
                if let Some((place, turn)) = rest(block, &l) {
                    self.put(moving + leaf, place, turn, 0.0, &l);
                    self.changed.push(leaf as u32);
                }
            }
            let held = self.slot[leaf] as usize;
            let slot = if held > 0 {
                held - 1
            } else {
                while free < moving && self.holder[free] > 0 {
                    free += 1;
                }
                if free == moving {
                    continue;
                }
                self.holder[free] = leaf as u32 + 1;
                self.slot[leaf] = free as u32 + 1;
                free
            };
            let (from, to) = (v3(&l, L_LAST_PLACE), v3(&l, L_PLACE));
            let mut place: V3 = std::array::from_fn(|c| from[c] + (to[c] - from[c]) * share);
            if state == FLOAT {
                // The surface moves between two steps, so the leaf rides on it as it is drawn.
                let [x, _, z] = place;
                let wind = air.over_water(x, z);
                let lift = l[L_LAST_LIFT] + (l[L_LIFT] - l[L_LAST_LIFT]) * share;
                let water = l[L_WATER] as usize;
                let land = Land::new(block);
                place[1] = lift + land.surface(water, x, z, time, wind);
            }
            let turn = turn_between(quat(&l, L_LAST_TURN), quat(&l, L_TURN), share);
            let shows = held > 0 || !self.drawn;
            let size = if shows {
                drawn_size(&l, at as f32)
            } else {
                0.0
            };
            self.put(slot, place, turn, size, &l);
            if shows {
                self.hide(leaf);
            }
        }
        self.drawn = true;
    }
}
