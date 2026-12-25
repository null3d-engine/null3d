//! The rows that draw the leaves: one for each leaf that lies still, which changes only when the
//! leaf comes to rest or sets off, and one for each leaf in motion. Only a place in use has rows at
//! rest, in one run. The runs lie as far toward the start as there is room, and stay where they are
//! while other places come into use and go.
//!
//! Motion blur and the frames' blending compare where a row stands with where it stood a frame
//! before. So a row that takes on another leaf stands at its new place for one frame before it
//! shows, and the leaf keeps the row that it had for that frame.

use crate::ground::{Land, place_at};
use crate::layout::*;
use crate::math::*;
use crate::motion::{
    self, Air, FLOAT, FREE, LYING, Leaf, RATE, SETTLE, SETTLE_STEPS, age, curl, drawn_size,
    leaf_at, quat, read, rest, steps, v3,
};

/// The numbers of a row: its place, its turn, its size along each axis and its color with alpha. The rows
/// keep each kind of number in a run of its own, as a batch does, so a page copies whole runs.
pub const ROW: usize = 14;

/// The steps of a leaf's age. The shader makes the leaf's pattern from the count of them, which has
/// to be the same all over the leaf, however the GPU rounds it between the corners.
const AGES: f32 = 4095.0;

/// How far past the draw distance a place comes into use, and how much farther it goes out of use,
/// in meters. Its rows then stand in place before the leaves fade in, and a camera that moves to and
/// fro over the edge does not lay the place again and again.
const EARLY: f32 = 2.0;
const LATE: f32 = 6.0;

/// Which row draws which leaf.
#[derive(Default)]
pub struct Rows {
    /// The rows of the leaves in motion, and then those of the leaves that lie.
    pub rows: Vec<f32>,
    total: usize,
    /// The share of the leaves that are dry, where the alpha of a row's color holds its leaf's age.
    aged: Option<f32>,
    /// The rows at rest that changed, each one once, and whether each row is on that list.
    pub changed: Vec<u32>,
    listed: Vec<bool>,
    /// True once the page has read the list.
    told: bool,
    /// The leaves that the next frame looks at beside the moving ones: those that moved in the last
    /// frame, and those that a place has just laid. No list outgrows the room it starts with, because
    /// the page keeps views of this module's memory, which growth would cut off.
    busy: Vec<u32>,
    /// The step of the last frame, or NaN before the first one.
    seen: f64,
    /// The most leaves of a place that the page asked for last.
    most: usize,
    /// The step since which each leaf's row shows it at rest, or NaN while the row is hidden.
    shown: Vec<f32>,
    /// The step at which each row took up the place that its leaf comes to rest in.
    ready: Vec<f32>,
    /// The row in motion that each leaf has, counted from 1, and the leaf that each such row has.
    slot: Vec<u32>,
    holder: Vec<u32>,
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
        color[COLOR] = self
            .aged
            .map_or(1.0, |dry| (age(l, dry) * AGES).round() / AGES);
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
            aged: (block[H_AGED] > 0.0).then_some(block[H_DRY]),
            changed: Vec::with_capacity(count),
            listed: vec![false; count],
            told: false,
            busy: Vec::with_capacity(count * 2),
            seen: f64::NAN,
            most: 0,
            shown: vec![f32::NAN; count],
            ready: vec![f32::NAN; count],
            slot: vec![0; count],
            holder: vec![0; moving],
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

    /// Starts the list of changed rows again, once the page has read the last one.
    fn start_list(&mut self) {
        if std::mem::take(&mut self.told) {
            for row in self.changed.drain(..) {
                self.listed[row as usize] = false;
            }
        }
    }

    fn list(&mut self, row: usize) {
        if !std::mem::replace(&mut self.listed[row], true) {
            self.changed.push(row as u32);
        }
    }

    /// Puts a leaf in its row at rest.
    fn put_down(&mut self, block: &[f32], leaf: usize, (place, turn): (V3, Quat), size: f32) {
        let l = read(block, leaf);
        let row = row_of(block, leaf);
        self.put(self.holder.len() + row, place, turn, size, &l);
        self.list(row);
    }

    /// Hides a leaf's row at rest.
    fn hide(&mut self, block: &[f32], leaf: usize) {
        if !self.shown[leaf].is_nan() {
            self.shown[leaf] = f32::NAN;
            let row = row_of(block, leaf);
            self.clear(self.holder.len() + row);
            self.list(row);
        }
    }

    /// Takes the laid leaves of the places in and out of use by their distance from the camera, with
    /// at most `most` leaves in each. It costs one distance for each place.
    pub fn near(&mut self, block: &mut [f32], camera: V3, range: f32, most: usize) {
        self.start_list();
        let fewer = std::mem::replace(&mut self.most, most) != most;
        let crowned = usize::from(block[H_OWN] > 0.0);
        for place in crowned..block[H_PLACES] as usize {
            let at = place_at(block, place);
            let away: V3 = std::array::from_fn(|c| block[at + P_MIDDLE + c] - camera[c]);
            let away = away.iter().map(|x| x * x).sum::<f32>().sqrt() - block[at + P_RADIUS];
            let first = block[at + P_FIRST] as usize;
            let own = first..first + block[at + P_COUNT] as usize;
            if block[at + P_IN_USE] > 0.0 && (fewer || away > range + LATE) {
                for leaf in own.clone() {
                    self.release(leaf);
                    self.hide(block, leaf);
                }
                // A leaf that was about to lie still has a hidden row, which goes out of reach too.
                let from = block[at + P_ROW] as usize;
                for row in from..from + block[at + P_ROWS] as usize {
                    self.clear(self.holder.len() + row);
                    self.list(row);
                }
                motion::clear_place(block, place);
            }
            if block[at + P_IN_USE] == 0.0 && away < range + EARLY {
                motion::lay_place(block, place, most);
                self.seat(block, place);
                self.busy.extend(own.map(|leaf| leaf as u32));
            }
        }
        let used = (0..block[H_PLACES] as usize).filter_map(|place| run(block, place));
        block[H_USED] = used.map(|(_, end)| end).max().unwrap_or(0) as f32;
    }

    /// Gives a place the first run of rows that is free and long enough. When the free rows lie too
    /// scattered for it, every place moves up against the one before it.
    fn seat(&mut self, block: &mut [f32], place: usize) {
        let places = block[H_PLACES] as usize;
        let need = block[place_at(block, place) + P_ROWS] as usize;
        let mut start = 0;
        loop {
            let blocks = (0..places)
                .filter(|&other| other != place)
                .filter_map(|other| run(block, other))
                .find(|&(from, end)| start < end && from < start + need);
            let Some((_, end)) = blocks else { break };
            start = end;
        }
        block[place_at(block, place) + P_ROW] = start as f32;
        if start + need <= self.shown.len() {
            return;
        }
        for row in 0..self.shown.len() {
            self.clear(self.holder.len() + row);
            self.list(row);
        }
        self.shown.fill(f32::NAN);
        self.ready.fill(f32::NAN);
        self.seen = f64::NAN;
        let mut start = 0;
        for place in 0..places {
            if let Some((from, end)) = run(block, place) {
                let at = place_at(block, place) + P_ROW;
                block[at] = start as f32;
                start += end - from;
            }
        }
    }

    /// Writes the rows for a time in seconds of the sketch.
    pub fn draw(&mut self, block: &[f32], time: f64) {
        self.start_list();
        self.told = true;
        // Counted from the start of the round, as the leaves count their steps.
        let at = time * RATE - steps(block, 0.0);
        let now = steps(block, block[H_STEP]);
        let frame = Frame {
            at: at as f32,
            share: (at - f64::from(block[H_STEP]) + 1.0).clamp(0.0, 1.0) as f32,
            time,
            air: Air::drawn(block, time),
            first: self.seen.is_nan(),
        };
        let mut free = 0;
        // A leaf cannot set off and lie still again between two frames that are closer than this. So
        // only the leaves of the two lists can need a change.
        if now - self.seen < f64::from(SETTLE_STEPS) {
            let mut busy = std::mem::take(&mut self.busy);
            for &leaf in &busy {
                let leaf = leaf as usize;
                if matches!(block[leaf_at(block, leaf) + L_STATE], LYING | FREE) {
                    self.draw_leaf(block, leaf, &frame, &mut free);
                }
            }
            busy.clear();
            self.busy = busy;
            for leaf in active(block) {
                self.draw_leaf(block, leaf as usize, &frame, &mut free);
            }
        } else {
            self.busy.clear();
            for leaf in 0..self.slot.len() {
                self.draw_leaf(block, leaf, &frame, &mut free);
            }
        }
        self.busy.extend(active(block));
        self.seen = now;
    }

    /// Writes the rows of one leaf. `free` is a row in motion that no row before it is free for.
    fn draw_leaf(&mut self, block: &[f32], leaf: usize, frame: &Frame, free: &mut usize) {
        let moving = self.holder.len();
        let l = read(block, leaf);
        let state = l[L_STATE];
        if state == FREE {
            self.release(leaf);
            self.hide(block, leaf);
            return;
        }
        if state == LYING {
            if self.shown[leaf] != l[L_SINCE] {
                let pose = (v3(&l, L_PLACE), quat(&l, L_TURN));
                self.put_down(block, leaf, pose, l[L_SIZE]);
                self.shown[leaf] = l[L_SINCE];
                self.release(leaf);
            }
            return;
        }
        if state == SETTLE && self.ready[leaf] != l[L_SINCE] && self.shown[leaf].is_nan() {
            self.ready[leaf] = l[L_SINCE];
            if let Some(pose) = rest(block, &l) {
                self.put_down(block, leaf, pose, 0.0);
            }
        }
        let held = self.slot[leaf] as usize;
        let slot = if held > 0 {
            held - 1
        } else {
            while *free < moving && self.holder[*free] > 0 {
                *free += 1;
            }
            if *free == moving {
                return;
            }
            self.holder[*free] = leaf as u32 + 1;
            self.slot[leaf] = *free as u32 + 1;
            *free
        };
        let share = frame.share;
        let (from, to) = (v3(&l, L_LAST_PLACE), v3(&l, L_PLACE));
        let mut place: V3 = std::array::from_fn(|c| from[c] + (to[c] - from[c]) * share);
        if state == FLOAT {
            // The surface moves between two steps, so the leaf rides on it as it is drawn.
            let [x, _, z] = place;
            let wind = frame.air.over_water(x, z);
            let lift = l[L_LAST_LIFT] + (l[L_LIFT] - l[L_LAST_LIFT]) * share;
            let land = Land::of(block, l[L_HOME] as usize);
            place[1] = lift + land.surface(l[L_WATER] as usize, x, z, frame.time, wind);
        }
        let turn = turn_between(quat(&l, L_LAST_TURN), quat(&l, L_TURN), share);
        let shows = held > 0 || frame.first;
        let size = if shows { drawn_size(&l, frame.at) } else { 0.0 };
        self.put(slot, place, turn, size, &l);
        if shows {
            self.hide(block, leaf);
        }
    }
}

/// What the leaves of one frame share: its time in steps of the round and in seconds, how far it is
/// from the last step to the next, the air, and whether it is the first one.
struct Frame {
    at: f32,
    share: f32,
    time: f64,
    air: Air,
    first: bool,
}

/// The leaves that move.
fn active(block: &[f32]) -> impl Iterator<Item = u32> + '_ {
    let from = block[H_ACTIVE_AT] as usize;
    block[from..from + block[H_ACTIVE] as usize]
        .iter()
        .map(|&leaf| leaf as u32)
}

/// A leaf's row among those at rest. Each leaf of a place keeps its own within the place's run.
fn row_of(block: &[f32], leaf: usize) -> usize {
    let at = place_at(block, block[leaf_at(block, leaf) + L_HOME] as usize);
    block[at + P_ROW] as usize + leaf - block[at + P_FIRST] as usize
}

/// The rows at rest that a place in use has, from its first one to the end.
fn run(block: &[f32], place: usize) -> Option<(usize, usize)> {
    let at = place_at(block, place);
    let from = block[at + P_ROW] as usize;
    (block[at + P_IN_USE] > 0.0).then_some((from, from + block[at + P_ROWS] as usize))
}
