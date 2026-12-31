//! The direct-draw path: the job workers cull the sources and buckets that the GPU culls on the
//! default path, and each bucket draws with `drawIndexed` and a count that the CPU knows. WebKit's
//! indirect validation makes every indexed indirect draw whose pipeline has vertex buffers
//! expensive on Apple GPUs (decision record D-174), so a device that a start-up probe measured to
//! be faster this way draws its buckets directly.
//!
//! Culling is [`null3d_core::culling::cull_into_buckets`], the CPU culling that the WebGL2 builder
//! uses. Each view's sources land in its layout's buckets; each bucket's visible sources are
//! copied into the view's compacted instance buffer in the layout that the mesh shaders read, and
//! each bucket draws its slice with its instance count as the draw's count. World matrices come
//! from the core's world buffers, moved by each source's cell offset as the culling shader moves
//! them, so the vertex shaders draw positions relative to the view's camera as they always do.
//!
//! The buffers are the culling path's: the view's compacted instance buffer is the one that the
//! indirect path has the culling shader fill. Only its contents change, so the pipelines, the
//! layouts, the bind groups and the mesh shaders are the same on both paths.
//!
//! A feature-instance draw's count is the GPU's alone, so its bucket keeps an indirect draw in
//! each view, which the frame resets and copies the add-on's count into.

use std::collections::TryReserveError;

use null3d_core::cells::{CELL_SHIFT, ORIGIN_CELL};
use null3d_core::culling::{
    BY_ROW, BucketedCull, CullRun, CullSet, CullSpace, CullView, Frustum, LevelChoice, LevelRows,
    NO_BUCKET, RowBiases, RowCells, RowRadii, RowRanges, SetLayers, SetOrder, batch_ranges,
    cull_into_buckets,
};
use null3d_core::handle::Handle;
use null3d_core::instances::BatchTable;
use null3d_core::jobs::JobSystem;
use null3d_core::levels::{LevelLink, LevelRule, card_word_values};
use null3d_core::memory::{MemoryUse, vec_bytes};
use null3d_core::scene::SceneStorage;
use null3d_gpu::drawlist::{DrawList, Op, sizes};

use super::cull::Culling;
use super::layout::Layout;
use crate::cells::{CellCulling, CellMask, MOVING};
use crate::frame::{
    CellOffsets, RecordError, RunCells, SHORT_LIST, UploadArena, out_of_memory, push_runs,
    words_as_bytes,
};
use crate::pieces::{CopyFrame, Piece};
use crate::view::{ViewFrame, ViewId};

/// The set that lists the scene's slots in place, without grid cells.
const SCENE_SET: u32 = 0;
/// The set that lists the still sources in cell order, and the one that lists the moving sources.
const STILL_SET: u32 = 1;
const MOVING_SET: u32 = 2;
/// The first set that lists a batch's rows.
const FIRST_BATCH_SET: u32 = 3;
/// The bits of a culling entry that hold its source; the cell index lies above them.
const ENTRY_SOURCE: u32 = (1 << CELL_SHIFT) - 1;
/// The words of one copied instance: three matrix rows, then its ids.
const COPY_WORDS: usize = (sizes::INSTANCE_STRIDE / 4) as usize;
/// The words of a copy's ids: its material, its first joint, its source and its fade value.
const IDS_MATERIAL: usize = 12;
const IDS_JOINT: usize = 13;
const IDS_SOURCE: usize = 14;
const IDS_FADE: usize = 15;
/// Floats of one world matrix: three rows of four.
const MATRIX_FLOATS: usize = 12;

/// Every view's culling output on the direct-draw path.
#[derive(Default)]
pub(super) struct Direct {
    /// The culling output of the view being recorded. A view's record copies every entry that it
    /// draws into the frame's upload arena before the next view culls, so the views share one
    /// output, sized for the largest, and a growth moves one list rather than one per view.
    cull: BucketedCull,
    /// The working space of the view being culled.
    space: CullSpace,
    /// Each view's instance count per bucket, in its layout's bucket order, which the draws read.
    counts: Vec<Vec<u32>>,
    /// The runs of the view being culled.
    runs: Vec<CullRun>,
    /// The offsets from the frame's view to each cell in use.
    offsets: CellOffsets,
    /// The copies of one bucket, as the frame uploads them. One bucket is written at a time, so the
    /// room that the copies need is the largest bucket's, not the whole layout's.
    bucket_copies: Vec<u32>,
}

impl Direct {
    /// Adds the bytes that the culling output, the counts and the scratch hold to `use_`.
    pub(super) fn account(&self, use_: &mut MemoryUse) {
        use_.add(self.cull.memory_use());
        use_.add(self.space.memory_use());
        for counts in &self.counts {
            use_.add(vec_bytes(counts));
        }
        use_.add(vec_bytes(&self.counts));
        use_.add(vec_bytes(&self.runs));
        use_.add(vec_bytes(&self.bucket_copies));
    }

    /// Culls `drawn` for `view` on the CPU, uploads the visible instances into the view's
    /// compacted instance buffer, and keeps each bucket's count for the draws. `sources` is the
    /// scene's layout, whose world matrices, layer table and skin firsts every view reads.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn record(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        jobs: &JobSystem,
        view: ViewId,
        frame: &ViewFrame,
        scene: &SceneStorage,
        batches: &BatchTable,
        cells: &CellCulling,
        sources: &Layout,
        drawn: &Layout,
        rule: LevelRule,
        parity: usize,
    ) -> Result<(), RecordError> {
        self.offsets.update(scene, &frame.camera);
        let offsets = self.offsets.as_slice();
        let visible = if cells.active() {
            cells.visible(&frame.frustum, offsets)
        } else {
            CellMask::ALL
        };
        self.runs.clear();
        push_view_runs(
            &mut self.runs,
            scene,
            batches,
            drawn,
            cells,
            &visible,
            parity,
        )
        .map_err(out_of_memory)?;
        let runs = &self.runs;
        let buckets = drawn.buckets.len() as u32;
        if self.counts.len() <= view.index() {
            self.counts.resize_with(view.index() + 1, Vec::new);
        }
        if self.counts[view.index()].len() < buckets as usize {
            self.counts[view.index()].resize(buckets as usize, 0);
        }
        let scene_layers = scene
            .common_layers()
            .map_or(SetLayers::Rows(sources.layers()), SetLayers::All);
        let scene_order = cells.scene_order().sources();
        let sets = |set: u32| -> CullSet<'_> {
            if set >= FIRST_BATCH_SET {
                let batch = batches
                    .get(Handle::from_raw(
                        drawn.batch_id((set - FIRST_BATCH_SET) as usize),
                    ))
                    .expect("the layout names live batches");
                return CullSet {
                    spheres: batch.world(parity).spheres(),
                    cells: batch.cells(),
                    order: SetOrder::Rows,
                    layers: SetLayers::All(batch.layers()),
                };
            }
            let world = scene.world(parity).spheres();
            let (spheres, order) = match set {
                STILL_SET => (cells.still_spheres(), SetOrder::Copied(scene_order)),
                MOVING_SET => (world, SetOrder::Gathered(scene_order)),
                _ => (world, SetOrder::Rows),
            };
            CullSet {
                spheres,
                cells: scene.cells(),
                order,
                layers: scene_layers,
            }
        };
        let level_rows = |set: u32| -> LevelRows<'_> {
            if set < FIRST_BATCH_SET {
                return LevelRows {
                    spheres: scene.world(parity).spheres(),
                    cells: RowCells::Rows(scene.cells()),
                    radii: RowRadii::Rows(scene.local_radii()),
                    biases: RowBiases::Rows(scene.level_biases()),
                    ranges: RowRanges::Rows(scene.draw_ranges()),
                };
            }
            let batch = batches
                .get(Handle::from_raw(
                    drawn.batch_id((set - FIRST_BATCH_SET) as usize),
                ))
                .expect("the layout names live batches");
            LevelRows {
                spheres: batch.world(parity).spheres(),
                cells: batch
                    .common_cell()
                    .map_or(RowCells::Rows(batch.cells()), RowCells::One),
                radii: RowRadii::One(batch.local_radius()),
                biases: RowBiases::One(1.0),
                ranges: batch_ranges(batches, batch),
            }
        };
        let scene_has_ranges = scene.any_draw_range();
        let has_ranges = |set: u32| -> bool {
            if set < FIRST_BATCH_SET {
                return scene_has_ranges;
            }
            let batch = batches
                .get(Handle::from_raw(
                    drawn.batch_id((set - FIRST_BATCH_SET) as usize),
                ))
                .expect("the layout names live batches");
            !batch_ranges(batches, batch).is_none()
        };
        let choice = LevelChoice {
            rule,
            links: drawn.level_links(),
            rows: &level_rows,
            has_ranges: &has_ranges,
            codes: drawn.codes,
            levels: drawn.bucket_levels(),
        };
        // A row reads its own entry when it picks a level or draws in a distance range. A scene
        // with neither takes culling's plain path, which never reads a row.
        let rows_look_up = drawn.codes
            || drawn.level_links().iter().any(LevelLink::picks)
            || scene_has_ranges
            || (0..drawn.batch_count()).any(|index| {
                batches
                    .get(Handle::from_raw(drawn.batch_id(index)))
                    .is_ok_and(|batch| !batch_ranges(batches, batch).is_none())
            });
        let by_row = runs
            .iter()
            .filter(|run| choice.run_looks_up(run.bucket, run.set))
            .count();
        let rows = drawn.cull_rows();
        self.space
            .try_reserve(rows, runs.len() as u32, by_row as u32, buckets)
            .and_then(|()| self.cull.try_reserve(rows.min(SHORT_LIST), buckets))
            .map_err(out_of_memory)?;
        let cull_view = CullView {
            frustum: &frame.frustum,
            offsets,
            layers: frame.layers,
            occlusion: None,
        };
        let (cull, counts) = (&mut self.cull, &mut self.counts[view.index()]);
        let mut copies = std::mem::take(&mut self.bucket_copies);
        cull_into_buckets(
            jobs,
            cull_view,
            &sets,
            runs,
            drawn.cull_buckets(),
            buckets,
            rows_look_up.then_some(&choice),
            &mut self.space,
            cull,
        )
        .map_err(out_of_memory)?;
        let source_rows = SourceRows {
            scene_matrices: scene.world(parity).matrices(),
            batches,
            sources,
            parity,
            offsets,
        };
        let cones = super::cull::view_takes_cones(view) && !rule.orthographic;
        let recorded = write_copies(
            list,
            arena,
            view,
            drawn,
            cull,
            counts,
            &mut copies,
            &source_rows,
            &frame.frustum,
            cones,
        );
        self.bucket_copies = copies;
        recorded?;
        Culling::reset_feature_draws(list, arena, view, drawn)
    }

    /// The offsets from the camera of the view culled last to each cell in use.
    pub(super) fn offsets(&self) -> &CellOffsets {
        &self.offsets
    }

    /// The instance count of each bucket of `view` in the frame just culled, or an empty slice
    /// before the view culls.
    pub(super) fn counts(&self, view: ViewId) -> &[u32] {
        self.counts.get(view.index()).map_or(&[], Vec::as_slice)
    }
}

/// Where the copies' matrices come from: the scene's world buffer and the batches', with the
/// offset from the view's camera to each cell in use.
struct SourceRows<'a> {
    scene_matrices: &'a [f32],
    batches: &'a BatchTable,
    sources: &'a Layout,
    parity: usize,
    offsets: &'a [[f32; 4]],
}

impl SourceRows<'_> {
    /// The rows of the world matrix of the source that a culling entry names, moved by its cell's
    /// offset from the view's camera, as the culling shader moves them.
    fn rows(&self, entry: u32) -> [[f32; 4]; 3] {
        let source = entry & ENTRY_SOURCE;
        let cell = (entry >> CELL_SHIFT) as usize;
        let offset = self.offsets.get(cell).copied().unwrap_or([0.0; 4]);
        let m = matrix_of(
            source,
            self.scene_matrices,
            self.batches,
            self.sources,
            self.parity,
        );
        [
            [m[0], m[1], m[2], m[3] + offset[0]],
            [m[4], m[5], m[6], m[7] + offset[1]],
            [m[8], m[9], m[10], m[11] + offset[2]],
        ]
    }
}

/// Writes each bucket's visible sources into the view's compacted instance buffer in the layout
/// that the mesh shaders read, with its matrix moved by its cell's offset from the view's camera.
/// Each bucket's copies go up in one write of their own, so the frame holds the visible copies
/// instead of a copy of every row that the layout could draw. A bucket with pieces writes each
/// copy into the slice of each piece that it shows in the view's `frustum`, with the cone test
/// where `cones` allows it (see [`crate::pieces`]).
#[allow(clippy::too_many_arguments)]
fn write_copies(
    list: &mut DrawList,
    arena: &mut UploadArena,
    view: ViewId,
    drawn: &Layout,
    cull: &BucketedCull,
    counts: &mut [u32],
    copies: &mut Vec<u32>,
    rows: &SourceRows<'_>,
    frustum: &Frustum,
    cones: bool,
) -> Result<(), RecordError> {
    let starts = cull.bucket_starts();
    let entries = cull.indices();
    for (index, bucket) in drawn.buckets.iter().enumerate() {
        // A piece's copies come with its bucket's, which no source names.
        if bucket.cone.is_some() {
            continue;
        }
        let words = &entries[starts[index] as usize..starts[index + 1] as usize];
        let Some((first, count)) = bucket.pieces else {
            counts[index] = write_bucket(
                list,
                arena,
                view,
                drawn,
                bucket,
                words,
                copies,
                rows,
                |_| true,
            )?;
            continue;
        };
        // The bucket draws nothing of its own, so its count holds the copies that its pieces
        // tested, for the check of what pieces cull.
        counts[index] = (words.len() / if bucket.pairs { 2 } else { 1 }) as u32;
        for piece in first..first + count {
            let target = &drawn.buckets[piece as usize];
            let bounds = Piece {
                triangles: 0,
                sphere: [
                    target.center[0],
                    target.center[1],
                    target.center[2],
                    target.radius,
                ],
                cone: target.cone.unwrap_or([0.0, 0.0, 0.0, 1.0]),
            };
            let shows =
                |matrix: &[[f32; 4]; 3]| CopyFrame::new(*matrix).shows(frustum, &bounds, cones);
            counts[piece as usize] =
                write_bucket(list, arena, view, drawn, target, words, copies, rows, shows)?;
        }
    }
    Ok(())
}

/// Writes the copies of the culling entries `words` that `keeps` keeps into `bucket`'s slice, in
/// one upload, and returns their count. A fade bucket lists each instance as a pair: its entry,
/// then its fade value's bits. A bucket of leaf cards lists its entry, then its card word.
#[allow(clippy::too_many_arguments)]
fn write_bucket(
    list: &mut DrawList,
    arena: &mut UploadArena,
    view: ViewId,
    drawn: &Layout,
    bucket: &super::layout::Bucket,
    words: &[u32],
    copies: &mut Vec<u32>,
    rows: &SourceRows<'_>,
    keeps: impl Fn(&[[f32; 4]; 3]) -> bool,
) -> Result<u32, RecordError> {
    let pair = bucket.pairs;
    let listed = if pair { words.len() / 2 } else { words.len() };
    if listed == 0 {
        return Ok(0);
    }
    let needed = listed * COPY_WORDS;
    if copies.len() < needed {
        copies
            .try_reserve(needed - copies.len())
            .map_err(out_of_memory)?;
        copies.resize(needed, 0);
    }
    let mut count = 0;
    for k in 0..listed {
        let entry = words[k * if pair { 2 } else { 1 }];
        let matrix = rows.rows(entry);
        if !keeps(&matrix) {
            continue;
        }
        let source = entry & ENTRY_SOURCE;
        let dst = count * COPY_WORDS;
        for (r, row) in matrix.iter().enumerate() {
            for (c, value) in row.iter().enumerate() {
                copies[dst + r * 4 + c] = value.to_bits();
            }
        }
        copies[dst + IDS_MATERIAL] = bucket.material - 1;
        copies[dst + IDS_SOURCE] = source;
        if bucket.levels.card.on() {
            // A bucket of leaf cards never skins: its word after the entry holds the fade value
            // and the share of the cards, which the copy carries where a skin's first joint goes.
            let (fade, keep) = card_word_values(words[k * 2 + 1]);
            copies[dst + IDS_JOINT] = keep.to_bits();
            copies[dst + IDS_FADE] = fade.to_bits();
        } else {
            copies[dst + IDS_JOINT] = first_joint(bucket, source, rows.sources);
            copies[dst + IDS_FADE] = if pair { words[k * 2 + 1] } else { 0 };
        }
        count += 1;
    }
    if count == 0 {
        return Ok(0);
    }
    let (at, bytes) = arena.push(words_as_bytes(&copies[..count * COPY_WORDS]))?;
    let offset = bucket.base * drawn.copy_stride();
    list.push(
        Op::WriteBuffer,
        &[super::ids::visible(view), offset, at, bytes],
    )?;
    Ok(count as u32)
}

/// The twelve floats of a source's world matrix: a scene slot's from the scene's world buffer, or
/// a batch row's from its batch's.
fn matrix_of<'a>(
    source: u32,
    scene_matrices: &'a [f32],
    batches: &'a BatchTable,
    sources: &Layout,
    parity: usize,
) -> &'a [f32] {
    if source < sources.scene_rows {
        let at = source as usize * MATRIX_FLOATS;
        return &scene_matrices[at..at + MATRIX_FLOATS];
    }
    let bases = sources.batch_bases();
    // The last batch whose first source is at or below this one.
    let k = bases
        .partition_point(|&(_, base)| base <= source)
        .saturating_sub(1);
    let (id, base) = bases[k];
    let batch = batches
        .get(Handle::from_raw(id))
        .expect("the layout names live batches");
    let at = (source - base) as usize * MATRIX_FLOATS;
    &batch.world(parity).matrices()[at..at + MATRIX_FLOATS]
}

/// The first joint of a source's skin: the bucket's shared one, or the source's own where the
/// vertex shaders skin each object.
fn first_joint(bucket: &super::layout::Bucket, source: u32, sources: &Layout) -> u32 {
    if bucket.skins {
        sources
            .skin_firsts()
            .get(source as usize)
            .copied()
            .unwrap_or(0)
    } else {
        bucket.first_joint
    }
}

/// The runs of a view's culling: the scene's slots, or the cells in view, then each batch's rows.
fn push_view_runs(
    runs: &mut Vec<CullRun>,
    scene: &SceneStorage,
    batches: &BatchTable,
    drawn: &Layout,
    cells: &CellCulling,
    visible: &CellMask,
    parity: usize,
) -> Result<(), TryReserveError> {
    if cells.active() {
        let order = cells.scene_order();
        for cell in visible.iter() {
            push_runs(
                runs,
                STILL_SET,
                order.run(cell),
                BY_ROW,
                0,
                0,
                RunCells::One(cell),
            )?;
        }
        let moving = RunCells::Listed {
            rows: order.sources(),
            cells: scene.cells(),
        };
        push_runs(runs, MOVING_SET, order.run(MOVING), BY_ROW, 0, 0, moving)?;
    } else {
        // Slots past the highest one ever used hold no object.
        let scene_cells = if scene.cell_table().origin_only() {
            RunCells::One(ORIGIN_CELL)
        } else {
            RunCells::Rows(scene.cells())
        };
        push_runs(
            runs,
            SCENE_SET,
            0..scene.slots().high_water(),
            BY_ROW,
            0,
            0,
            scene_cells,
        )?;
    }
    for k in 0..drawn.batch_count() {
        let bucket = drawn.batch_bucket(k);
        if bucket == NO_BUCKET {
            continue;
        }
        let batch = batches
            .get(Handle::from_raw(drawn.batch_id(k)))
            .expect("the layout names live batches");
        let cells = batch
            .common_cell()
            .map_or(RunCells::Rows(batch.cells()), RunCells::One);
        let set = FIRST_BATCH_SET + k as u32;
        let rows = 0..batch.frame_active_count(parity);
        let base = drawn.batch_base(k);
        let bucket_base = if bucket == BY_ROW { base } else { 0 };
        push_runs(runs, set, rows, bucket, base, bucket_base, cells)?;
    }
    Ok(())
}
