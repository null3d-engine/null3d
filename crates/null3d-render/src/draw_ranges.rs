//! The casters that come into their draw range, or leave it, as the camera moves. A tile of a spot,
//! point or hero shadow keeps its depth while its casters rest, but a caster with a draw range casts
//! only while the camera lies between the range's two distances. So a tile must draw again when a
//! caster in it crosses an edge, and only then.
//!
//! No frame looks at every caster. The camera's path is as long as the sum of its moves, and a
//! caster at some distance from its nearest edge cannot cross that edge before the path has grown by
//! as much. Each caster keeps the path length at which it may cross next, and each block of
//! [`BLOCK`] casters keeps the least of its casters'. A frame compares the blocks, and works out the
//! distance of the few casters whose length has come. A caster far from its edges waits long, and one
//! that draws near is looked at more often. While the camera rests, nothing is due.

use std::collections::TryReserveError;
use std::ops::Range;

use null3d_core::cells::{CellCoords, CellPosition};
use null3d_core::culling::{RowRanges, batch_ranges};
use null3d_core::handle::Handle;
use null3d_core::instances::InstanceBatch;
use null3d_core::levels::DrawRange;
use null3d_core::scene::flags;
use null3d_core::world::{HIDDEN_RADIUS, UNBOUNDED_RADIUS};

use crate::caster_shapes::{changed_cells, spheres_differ};
use crate::frame::{FrameInput, NO_MESH};

/// The casters that share one compare in a frame.
const BLOCK: usize = 64;

/// The path length at which every length starts again from 0, in meters. A 32-bit float counts
/// micrometers up to here.
const LONGEST_PATH: f32 = 64.0;

/// How far from an edge a caster counts as neither inside its range nor outside it, as a share of
/// the size of its coordinates from the camera. The shader that culls and this module round
/// differently, so this near the edge a tile may hold either answer.
const UNSURE_SHARE: f32 = 4.0e-6;

/// Where a caster stood from its draw range when the module last looked.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Place {
    /// It has no range, so nothing about it is ever due.
    #[default]
    Free,
    /// It moved in this frame, whose tiles follow the move.
    Moved,
    /// It moved in a frame before and rests since, and the module has not looked yet.
    Rested,
    /// Too near an edge to tell.
    Unsure,
    Inside,
    Outside,
}

/// One caster's place, and the length of the camera's path at which it may have left it.
#[derive(Clone, Copy, Debug, Default)]
struct Row {
    due: f32,
    place: Place,
}

/// The casters of the scene's objects, by slot, or of one batch, by row.
#[derive(Debug, Default)]
struct Source {
    /// The batch, or `None` for the scene's objects.
    batch: Option<Handle>,
    rows: Vec<Row>,
    /// The least `due` of each block of rows.
    least: Vec<f32>,
    /// The rows' own ranges as last seen, two floats a row, or none where every row shares one.
    ranges: Vec<f32>,
}

impl Source {
    /// Forgets every row and takes `rows` new ones, with room for `most`. Those that `ranged` names
    /// count as moved.
    fn restart(
        &mut self,
        rows: usize,
        most: usize,
        ranged: impl Fn(usize) -> bool,
    ) -> Result<(), TryReserveError> {
        self.rows.clear();
        self.least.clear();
        self.rows.try_reserve(most)?;
        self.least.try_reserve(most.div_ceil(BLOCK))?;
        self.rows.extend((0..rows).map(|row| {
            let (due, place) = if ranged(row) {
                (0.0, Place::Moved)
            } else {
                (f32::INFINITY, Place::Free)
            };
            Row { due, place }
        }));
        self.least.resize(rows.div_ceil(BLOCK), 0.0);
        Ok(())
    }

    /// Notes that `row` moved in this frame.
    fn moved(&mut self, row: usize) {
        if let Some(held) = self
            .rows
            .get_mut(row)
            .filter(|row| row.place != Place::Free)
        {
            (held.due, held.place) = (0.0, Place::Moved);
            self.least[row / BLOCK] = 0.0;
        }
    }

    /// Notes that `row` has a new range, so its place counts from where it stands.
    fn new_range(&mut self, row: usize) {
        if let Some(held) = self.rows.get_mut(row) {
            // Its place before is not known in the old range, so any place now counts as new.
            if held.place == Place::Rested {
                held.place = Place::Unsure;
            }
            held.due = 0.0;
            self.least[row / BLOCK] = 0.0;
        }
    }

    /// Looks at the rows that are due at the path length `path`. `look` gives a row's place and how
    /// far it lies from its nearest edge, from where the camera is, or with `true` from where it was
    /// in the frame before. `crossed` gets each row that another place now holds. Returns true when
    /// some row must be looked at in the next frame, whether the camera moves or not.
    fn scan(
        &mut self,
        path: f32,
        look: impl Fn(usize, bool) -> (Place, f32),
        mut crossed: impl FnMut(usize),
    ) -> bool {
        let mut rested = false;
        for (block, least) in self.least.iter_mut().enumerate() {
            if *least > path {
                continue;
            }
            let first = block * BLOCK;
            let end = self.rows.len().min(first + BLOCK);
            *least = f32::INFINITY;
            for (k, held) in self.rows[first..end].iter_mut().enumerate() {
                if held.place == Place::Moved {
                    // Its move marks its tiles. A row that moves on in the next frame is never
                    // looked at.
                    (held.due, held.place) = (0.0, Place::Rested);
                    rested = true;
                } else if held.due <= path {
                    let row = first + k;
                    let (now, margin) = look(row, false);
                    let before = match held.place {
                        Place::Rested => look(row, true).0,
                        place => place,
                    };
                    if now != before && now != Place::Unsure {
                        crossed(row);
                    }
                    (held.due, held.place) = (path + margin, now);
                }
                *least = least.min(held.due);
            }
        }
        rested
    }

    /// Counts the path from 0 again, `path` meters on.
    fn rebase(&mut self, path: f32) {
        self.rows.iter_mut().for_each(|row| row.due -= path);
        self.least.iter_mut().for_each(|least| *least -= path);
    }
}

/// The place of a caster whose bounding sphere has the radius `radius`, and its center `center` from
/// its cell's center, which lies `offset` from the camera; and how far it lies from its nearest
/// edge, in meters. Culling measures the same distance, to the sphere's nearest point.
fn place_of([x, y, z, radius]: [f32; 4], offset: [f32; 3], range: DrawRange) -> (Place, f32) {
    if radius == HIDDEN_RADIUS {
        return (Place::Outside, f32::INFINITY);
    }
    if range.is_none() || radius >= UNBOUNDED_RADIUS {
        return (Place::Inside, f32::INFINITY);
    }
    let center = [offset[0] + x, offset[1] + y, offset[2] + z];
    let distance = (center.iter().map(|v| v * v).sum::<f32>().sqrt() - radius).max(0.0);
    let from_start = if range.start > 0.0 {
        distance - range.start
    } else {
        f32::INFINITY
    };
    let inside = from_start.min(range.end - distance);
    let size: f32 = [x, y, z, radius]
        .iter()
        .chain(&offset)
        .map(|v| v.abs())
        .sum();
    let margin = inside.abs() - size * UNSURE_SHARE;
    if margin <= 0.0 {
        (Place::Unsure, 0.0)
    } else if inside > 0.0 {
        (Place::Inside, margin)
    } else {
        (Place::Outside, margin)
    }
}

/// A caster that came into its draw range or left it.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Crossing {
    /// Its bounding sphere, relative to the center of `cell`.
    pub sphere: [f32; 4],
    pub cell: CellCoords,
    pub layers: u32,
}

/// The casters with draw ranges: see the module documentation.
#[derive(Debug, Default)]
pub(crate) struct DrawRanges {
    /// The scene's objects, while one of them casts within a range, then the batches that do.
    sources: Vec<Source>,
    /// Where the camera was in the last frame.
    eye: Option<CellPosition>,
    /// The length of the camera's path.
    path: f32,
    /// True when some row must be looked at whether the camera moves or not.
    rested: bool,
}

impl DrawRanges {
    /// Lists the casters with draw ranges from scratch, in a frame that draws every tile. It
    /// allocates only when more casters have one than in any frame before.
    pub(crate) fn restart(&mut self, input: &FrameInput<'_>) -> Result<(), TryReserveError> {
        (self.eye, self.path, self.rested) = (None, 0.0, true);
        let scene = input.scene;
        let ranged = |slot: usize| {
            scene.flags()[slot] & flags::CAST_SHADOWS != 0
                && scene.meshes()[slot] != NO_MESH
                && !scene.in_overlay(slot)
                && !RowRanges::Rows(scene.draw_ranges()).range(slot).is_none()
        };
        let slots = scene.slots().high_water() as usize;
        let objects = scene.any_draw_range() && (0..slots).any(ranged);
        let batches = input.batches.iter().filter(|(_, batch)| {
            batch.shadows() & flags::CAST_SHADOWS != 0
                && !input.batches.in_overlay(batch)
                && !batch_ranges(input.batches, batch).is_none()
        });
        let objects = objects.then_some((None, None)).into_iter();
        let batches = batches.map(|(id, batch)| (Some(id), Some(batch)));
        let mut count = 0;
        for (id, batch) in objects.chain(batches) {
            if count == self.sources.len() {
                self.sources.try_reserve(1)?;
                self.sources.push(Source::default());
            }
            let source = &mut self.sources[count];
            count += 1;
            source.batch = id;
            source.ranges.clear();
            let Some(batch) = batch else {
                source.restart(slots, slots, ranged)?;
                continue;
            };
            let active = batch.frame_active_count(input.parity()) as usize;
            source.restart(active, batch.capacity() as usize, |_| true)?;
            if let RowRanges::Rows(ranges) = batch_ranges(input.batches, batch) {
                source.ranges.try_reserve(ranges.len())?;
                source.ranges.extend_from_slice(ranges);
            }
        }
        self.sources.truncate(count);
        Ok(())
    }

    /// Notes that the object at scene slot `slot` moved, showed or hid in this frame.
    pub(crate) fn moved_object(&mut self, slot: usize) {
        let objects = self.sources.first_mut();
        if let Some(source) = objects.filter(|source| source.batch.is_none()) {
            source.moved(slot);
            self.rested = true;
        }
    }

    /// Calls `crossed` with each caster that came into its draw range or left it since the frame
    /// before, as the camera moved to `eye` or as the caster took a new range. A caster that moves
    /// is not among them: its move marks its tiles.
    pub(crate) fn find(
        &mut self,
        input: &FrameInput<'_>,
        eye: CellPosition,
        mut crossed: impl FnMut(Crossing),
    ) {
        if self.sources.is_empty() {
            return;
        }
        let before = self.eye.replace(eye).unwrap_or(eye);
        let (now, then) = (eye.absolute(), before.absolute());
        let step: f64 = (0..3).map(|k| (now[k] - then[k]).powi(2)).sum();
        let step = step.sqrt() as f32;
        let parity = input.parity();
        for source in &mut self.sources {
            if let Some(batch) = source.batch.and_then(|id| input.batches.get(id).ok()) {
                self.rested |= source.follow(input, batch, parity);
            }
        }
        if step == 0.0 && !self.rested {
            return;
        }
        self.path += step;
        if self.path > LONGEST_PATH {
            let path = std::mem::take(&mut self.path);
            self.sources
                .iter_mut()
                .for_each(|source| source.rebase(path));
        }
        self.rested = false;
        let (scene, table) = (input.scene, input.scene.cell_table());
        for source in &mut self.sources {
            let (world, cells, layers, ranges) = match source.batch {
                None => {
                    let ranges = RowRanges::Rows(scene.draw_ranges());
                    (scene.world(parity), scene.cells(), None, ranges)
                }
                Some(id) => {
                    let Ok(batch) = input.batches.get(id) else {
                        continue;
                    };
                    let ranges = batch_ranges(input.batches, batch);
                    (
                        batch.world(parity),
                        batch.cells(),
                        Some(batch.layers()),
                        ranges,
                    )
                }
            };
            let own = std::mem::take(&mut source.ranges);
            let ranges = if own.is_empty() {
                ranges
            } else {
                RowRanges::Rows(&own)
            };
            let look = |row: usize, earlier: bool| {
                let eye = if earlier { &before } else { &eye };
                let offset = eye.offset_to(table.coords(cells[row]));
                place_of(world.sphere(row), offset, ranges.range(row))
            };
            self.rested |= source.scan(self.path, look, |row| {
                crossed(Crossing {
                    sphere: world.sphere(row),
                    cell: table.coords(cells[row]),
                    layers: layers.unwrap_or_else(|| scene.layers()[row]),
                });
            });
            source.ranges = own;
        }
    }
}

impl Source {
    /// Notes the rows of `batch` that its update moved in this frame, and those that took a new
    /// range of their own. Returns true when it noted some.
    fn follow(&mut self, input: &FrameInput<'_>, batch: &InstanceBatch, parity: usize) -> bool {
        let active = batch.frame_active_count(parity) as usize;
        if active != self.rows.len() {
            // Every tile draws in such a frame, and the first restart made room for every row.
            let restarted = self.restart(active, batch.capacity() as usize, |_| true);
            debug_assert!(restarted.is_ok(), "the room is there");
            return true;
        }
        if batch.frame() != input.frame || batch.changed_ranges().is_empty() {
            return false;
        }
        let mut noted = false;
        let worlds = [batch.world(parity), batch.world(parity ^ 1)];
        let moved =
            |rows: Range<usize>| changed_cells(batch, rows.clone()) || spheres_differ(worlds, rows);
        let live = match batch_ranges(input.batches, batch) {
            RowRanges::Rows(live) if live.len() == self.ranges.len() => live,
            _ => &[],
        };
        for range in batch.changed_ranges() {
            let mut first = range.start as usize;
            let end = (first + range.count as usize).min(active);
            while first < end {
                let block = first..end.min(first + BLOCK);
                first = block.end;
                let moves = moved(block.clone());
                let floats = block.start * 2..block.end * 2;
                let changes = !live.is_empty() && live[floats.clone()] != self.ranges[floats];
                if !moves && !changes {
                    continue;
                }
                noted = true;
                for row in block {
                    if moves && moved(row..row + 1) {
                        self.moved(row);
                    }
                    let floats = row * 2..row * 2 + 2;
                    if changes && live[floats.clone()] != self.ranges[floats.clone()] {
                        self.ranges[floats.clone()].copy_from_slice(&live[floats]);
                        self.new_range(row);
                    }
                }
            }
        }
        noted
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;

    /// A source of casters around the origin, and the camera that looks at them.
    struct Field {
        source: Source,
        spheres: Vec<[f32; 4]>,
        ranges: Vec<DrawRange>,
        eye: CellPosition,
        before: CellPosition,
        path: f32,
        rested: bool,
    }

    impl Field {
        /// `rows` casters of 1 meter, spread evenly over a square of 400 meters, with ranges from
        /// 40 to 120 meters, and a start for one in three.
        fn new(rows: usize) -> Self {
            let side = (rows as f32).sqrt().ceil() as usize;
            let at = |k: usize| (k as f32 + 0.5) / side as f32 * 400.0 - 200.0;
            let mut source = Source::default();
            source.restart(rows, rows, |_| true).unwrap();
            let range = |row: usize| {
                let start = if row.is_multiple_of(3) { 20.0 } else { 0.0 };
                DrawRange::new(start, 40.0 + (row % 17) as f32 * 5.0)
            };
            Self {
                source,
                spheres: (0..rows)
                    .map(|row| [at(row % side), 0.0, at(row / side), 1.0])
                    .collect(),
                ranges: (0..rows).map(range).collect(),
                eye: CellPosition::default(),
                before: CellPosition::default(),
                path: 0.0,
                rested: true,
            }
        }

        /// The next frame, with the camera at `eye`: the rows that crossed, and the distances that
        /// it worked out.
        fn step(&mut self, eye: [f32; 3]) -> (Vec<usize>, usize) {
            self.before = self.eye;
            self.eye.local = eye;
            let way = (0..3).map(|k| (eye[k] - self.before.local[k]).powi(2));
            let way = way.sum::<f32>().sqrt();
            if way == 0.0 && !self.rested {
                return (Vec::new(), 0);
            }
            self.path += way;
            if self.path > LONGEST_PATH {
                self.source.rebase(std::mem::take(&mut self.path));
            }
            let (looks, mut crossed) = (Cell::new(0), Vec::new());
            let look = |row: usize, earlier: bool| {
                looks.set(looks.get() + 1);
                let eye = if earlier { &self.before } else { &self.eye };
                place_of(self.spheres[row], eye.offset_to([0; 3]), self.ranges[row])
            };
            self.rested = self.source.scan(self.path, look, |row| crossed.push(row));
            (crossed, looks.get())
        }

        /// The place of each row, worked out from scratch.
        fn places(&self) -> Vec<Place> {
            let offset = self.eye.offset_to([0; 3]);
            let rows = self.spheres.iter().zip(&self.ranges);
            rows.map(|(&sphere, &range)| place_of(sphere, offset, range).0)
                .collect()
        }
    }

    /// Where a camera that walks and turns is in frame `frame`, at `speed` meters a frame.
    fn walk(frame: usize, speed: f32) -> [f32; 3] {
        let t = frame as f32 * speed / 60.0;
        [60.0 * t.sin(), 2.0, 40.0 * (t * 0.7).cos()]
    }

    #[test]
    fn a_walk_finds_every_crossing_in_its_own_frame_and_looks_at_few_casters() {
        const ROWS: usize = 10_000;
        for (speed, most) in [(0.1, 200), (1.0, 1200)] {
            let mut field = Field::new(ROWS);
            assert_eq!(field.step(walk(0, speed)), (Vec::new(), 0), "they all draw");
            assert_eq!(field.step(walk(0, speed)).0, [0; 0], "nothing crossed");
            let (mut looked, mut found) = (0, 0);
            let mut before = field.places();
            for frame in 1..=2000 {
                let (crossed, looks) = field.step(walk(frame, speed));
                let now = field.places();
                let sure = |place| place != Place::Unsure;
                let rows = (0..ROWS)
                    .filter(|&row| sure(now[row]) && now[row] != before[row] && sure(before[row]));
                let missed: Vec<_> = rows.filter(|row| !crossed.contains(row)).collect();
                assert!(missed.is_empty(), "frame {frame}: {missed:?}");
                found += crossed.len();
                looked += looks;
                before = now;
            }
            assert!(found > 1000, "the walk crosses many edges: {found}");
            assert!(looked / 2000 < most, "{} looks a frame", looked / 2000);
            let last = walk(2000, speed);
            assert_eq!(field.step(last), (Vec::new(), 0), "the camera rests");
        }
    }

    #[test]
    fn casters_that_all_move_are_looked_at_once_they_rest() {
        let mut field = Field::new(1000);
        for frame in 0..5 {
            (0..1000).for_each(|row| field.source.moved(row));
            field.rested = true;
            assert_eq!(field.step(walk(frame, 1.0)), (Vec::new(), 0));
        }
        let before = field.places();
        let (crossed, looks) = field.step([90.0, 2.0, 0.0]);
        let now = field.places();
        let moved: Vec<_> = (0..1000).filter(|&row| now[row] != before[row]).collect();
        assert!(!moved.is_empty());
        assert_eq!((crossed, looks), (moved, 2000), "from where the camera was");
        assert_eq!(field.step([90.0, 2.0, 0.0]).1, 0, "and never again");
    }

    #[test]
    fn a_caster_beside_its_edge_counts_once_it_is_clearly_past_it() {
        let mut field = Field::new(1);
        (field.spheres[0], field.ranges[0]) = ([0.0, 0.0, 0.0, 1.0], DrawRange::new(0.0, 9.0));
        field.step([9.0, 0.0, 0.0]);
        field.step([9.0, 0.0, 0.0]);
        // 10 meters from its center is the edge itself, where the tile may hold either answer. So
        // it may a little past the edge, by less than two ways of rounding differ.
        assert_eq!(field.step([10.00001, 0.0, 0.0]).0, [0; 0]);
        assert_eq!(field.step([10.0, 0.0, 0.0]).0, [0; 0]);
        assert_eq!(field.step([10.01, 0.0, 0.0]).0, [0]);
        assert_eq!(field.step([10.0, 0.0, 0.0]).0, [0; 0]);
        assert_eq!(
            field.step([10.01, 0.0, 0.0]).0,
            [0],
            "a tile may have drawn there"
        );
    }

    #[test]
    fn a_new_range_counts_from_where_the_caster_is() {
        let mut field = Field::new(2);
        field.spheres.fill([0.0, 0.0, 0.0, 1.0]);
        field.ranges.fill(DrawRange::new(0.0, 9.0));
        let eye = [5.0, 0.0, 0.0];
        field.step(eye);
        // A row that rests since the last frame alone, whose place in its old range nobody saw.
        for (end, crossed) in [(2.0, &[1][..]), (3.0, &[]), (9.0, &[1]), (8.0, &[])] {
            field.ranges[1].end = end;
            field.source.new_range(1);
            field.rested = true;
            assert_eq!(field.step(eye).0, crossed, "to {end}");
        }
        assert_eq!(field.step([12.0, 0.0, 0.0]).0, [0, 1]);
    }

    #[test]
    fn a_hidden_or_endless_caster_has_no_edge() {
        let range = DrawRange::new(5.0, 9.0);
        let endless = (Place::Inside, f32::INFINITY);
        let near = [0.0; 3];
        let hidden = place_of([0.0, 0.0, 0.0, HIDDEN_RADIUS], near, range);
        assert_eq!(hidden, (Place::Outside, f32::INFINITY));
        let unbounded = [0.0, 0.0, 0.0, UNBOUNDED_RADIUS];
        assert_eq!(place_of(unbounded, near, range), endless);
        assert_eq!(place_of([0.0; 4], near, DrawRange::NONE), endless);
    }
}
