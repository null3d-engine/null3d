//! Culling on the job workers, view by view. WebGL2 has no compute shaders, so the job workers
//! test every object and instance against each view's frustum, and list the visible ones, bucket
//! by bucket, in the view's index list: one 32-bit index per visible source, where full matrices
//! would take 48 bytes. Each view's list goes into the next of three textures of its own, and a
//! frame whose list equals the previous frame's draws from the texture that already holds it.
//!
//! A static batch at rest is culled in clusters of nearby rows (see [`null3d_core::clusters`]),
//! one sphere per cluster, and its index list entries name clusters instead of rows. A static
//! batch that changed in the frame is culled row by row. The next frame's update copies the change
//! into the other world buffer, so both buffers hold the same rows: that frame builds the batch's
//! clusters again, and the cluster texture gets their order. Every view culls the same runs of
//! rows and clusters.
//!
//! Each view lists only the sources on its layers (see [`null3d_core::layers`]): the job workers
//! test each scene object's mask, and a batch's one mask for all its rows and clusters. A mask
//! change needs no rebuild, as the next frame culls with the new mask.
//!
//! Each index list entry holds its row, or its cluster, with the row's cell index above it (see
//! [`null3d_core::cells`]). The job workers cull each run of rows in one cell against the view's
//! frustum moved into that cell, and add each row's offset from the view's camera to its sphere
//! where a run's rows lie in different cells.
//!
//! # Grid cells
//!
//! When the scene's sources lie in more than one grid cell, each view first finds the cells whose
//! still sources it can see (see [`crate::cells`]), and culls only those cells' still sources.
//! Still scene objects are reached through the scene's cell order, from copies of their spheres in
//! that order, so each cell's are one run. Moving scene objects follow, reached through the same
//! order, each with its own cell. A static batch at rest builds its clusters inside cells, so each
//! cell's clusters are one run too; a static batch that changes, or whose rows lie in more cells
//! than its room for clusters allows, is culled row by row, with no cell skipped. Without cells in
//! use, clusters form only in a batch whose rows share one cell, and every source is culled.
//!
//! Each frame parity keeps its own culling output, because the render worker replays a frame's
//! list while the next frame culls, and the list uploads the index list straight from that output.
//!
//! Each camera view then sorts the rows whose material blends (see [`crate::sorted`]). Their
//! entries follow the opaque entries in the view's index list, farthest first, and the transparent
//! pass draws them in that order. They are kept per frame parity too. The camera's view also
//! orders its decals, whose entries follow the blended rows' for the decal pass, and then the
//! opaque rows on the layers that decals skip, which draw again after the decals.
//!
//! One [`Culling`] culls the views of cameras against the scene's layout, and another culls the
//! shadow cascades against the casters' layout (see [`super::layout::Drawn`]), with no sort. Each
//! keeps its own runs, since the layouts put different sources in buckets.

use std::collections::TryReserveError;

use null3d_core::alloc::renew_room;
use null3d_core::cells::{CELL_SHIFT, ORIGIN_CELL};
use null3d_core::clusters::RowCells;
use null3d_core::culling::{
    self as core_culling, BY_ROW, BucketedCull, CullRun, CullSet, CullSpace, CullView, Frustum,
    LevelChoice, LevelRows, NO_BUCKET, RowBiases, RowRadii, RowRanges, SetLayers, SetOrder,
};
use null3d_core::levels::{LevelLink, LevelRule};
use null3d_core::memory::{MemoryUse, vec_bytes};
use null3d_core::world::MATRIX_FLOATS;
use null3d_gpu::drawlist::DrawList;

use super::data::{DataTexture, RING, RingSlot, TextureRows, write_rows};
use super::ids;
use super::layout::{Clusters, CullRoom, Layout, STREAMED};
use super::opaque::PatchView;
use crate::cells::{CellCulling, CellMask, MOVING};
use crate::data_texture::grown_rows;
use crate::frame::{
    CellOffsets, FrameInput, RecordError, RunCells, SHORT_LIST, address, push_runs, words_as_bytes,
};
use crate::materials::MaterialTable;
use crate::meshes::MeshStorage;
use crate::occlusion::Occluders;
use crate::patches::PatchStorage;
use crate::pieces::CopyFrame;
use crate::sorted::{SortedLayout, SortedView};
use crate::view::{ViewFrame, ViewId};

/// The scene's blockers and what they need, for the view that draws them.
pub(super) struct Occlusion<'a> {
    pub(super) occluders: &'a mut Occluders,
    pub(super) meshes: &'a MeshStorage,
    pub(super) materials: &'a MaterialTable,
    /// The material that every mesh of the main pass draws with, or 0 for none.
    pub(super) override_material: u32,
}

/// The culling sets: the scene's slots in place, the still scene objects through the scene's cell
/// order, the moving scene objects through it, then each batch's rows, then each batch's
/// clusters.
const SCENE_SET: u32 = 0;
const STILL_SET: u32 = 1;
const MOVING_SET: u32 = 2;
const FIRST_BATCH_SET: u32 = 3;

/// The rows of a view's index list textures at first, so a view that draws little still has all
/// that its groups bind, and a scene that fills up seldom makes them again.
const FIRST_LIST_ROWS: u32 = 4;

/// The seconds of one span, over which a view remembers the longest list that it needed. Textures far
/// larger than the last two spans needed get smaller, so the room that a loading scene took goes
/// back.
const LIST_SPAN: f32 = 4.0;

/// A view's culling output: its index list of each frame parity, and the textures it goes into.
#[derive(Debug, Default)]
pub(super) struct ViewCull {
    /// Each frame parity's index list, grouped by bucket.
    culls: [BucketedCull; 2],
    /// The view's values in the frame that culled last, or `None` when it has no camera.
    frame: Option<ViewFrame>,
    /// The offset from the view's camera to each cell in use, in the frame that culled last.
    offsets: CellOffsets,
    /// The slot of the index list textures, which the view's draw records share.
    listed: RingSlot,
    /// Rows of each index list texture, 0 before they exist.
    rows: u32,
    /// The span of time that sized the textures last, and the most rows that it and the span
    /// before it needed.
    span: u32,
    needed: [u32; 2],
    /// The objects, rows and clusters that the view's runs covered in the frame that culled last.
    tested: u32,
    /// The objects, rows and clusters inside the view's frustum that its blockers hid, in the
    /// frame that culled last.
    occluded: u32,
    /// The view's blended rows, sorted back to front, in the frame that culled last.
    sorted: SortedView,
    /// The camera view's decals, in the order that the decal pass draws them, in the frame that
    /// culled last. Every other view has none.
    decals: SortedView,
    /// The camera view's opaque rows on the layers that decals skip, nearest first, which draw
    /// again after the decals, in the frame that culled last. Every other view has none.
    redraws: SortedView,
    /// Each frame parity's index list entries of the sorted rows, in their order, then those of
    /// the decals, then those of the rows that draw again after them.
    sorted_entries: [Vec<u32>; 2],
    /// Each frame parity's chosen patch runs, by cluster bucket: each cluster bucket's first run,
    /// then one past the last.
    patch_starts: [Vec<u32>; 2],
    /// Each frame parity's chosen patch runs, one first index and count each. They are pairs, so
    /// their sort shares the core's one copy of the pairs' sort with the layouts.
    patch_runs: [Vec<(u32, u32)>; 2],
    /// The camera's own view's counts of what each mesh's pieces drew, in the frame that culled
    /// last. Every other view has none.
    piece_counts: Vec<PieceCount>,
}

impl ViewCull {
    /// The words that the view lists in the frame that culled last, whose parity is `parity`, or 0
    /// for a view that the frame does not draw: the entries by bucket, then the sorted rows'.
    fn words_in(&self, parity: usize) -> usize {
        if self.frame.is_none() {
            return 0;
        }
        self.culls[parity].len() + self.sorted_entries[parity].len()
    }

    /// True when `frame` draws from the ring slot that already holds its index list, as the frame
    /// before it listed the same entries in the same buckets. A camera that moves keeps the same
    /// sources in view but picks other patches, so the runs must match too.
    fn keeps_list(&self, frame: u32) -> bool {
        let parity = (frame & 1) as usize;
        self.listed.holds_previous(frame)
            && self.culls[parity].same_entries(&self.culls[parity ^ 1])
            && self.sorted_entries[parity] == self.sorted_entries[parity ^ 1]
            && self.patch_runs[parity] == self.patch_runs[parity ^ 1]
            && self.patch_starts[parity] == self.patch_starts[parity ^ 1]
    }

    /// Adds the bytes that the view's lists hold to `use_`.
    fn account(&self, use_: &mut MemoryUse) {
        for parity in 0..2 {
            use_.add(self.culls[parity].memory_use());
            use_.add(vec_bytes(&self.sorted_entries[parity]));
            use_.add(vec_bytes(&self.patch_starts[parity]));
            use_.add(vec_bytes(&self.patch_runs[parity]));
        }
        use_.add(vec_bytes(&self.piece_counts));
    }
}

/// Each view's culling output, and the runs of rows that a view culls. The views are of one kind,
/// in order from the first: the views of cameras, or the shadow cascades.
#[derive(Debug)]
pub(super) struct Culling {
    /// The first view, whose output is the first of `views`.
    first: ViewId,
    views: Vec<ViewCull>,
    /// The runs of the view being culled.
    runs: Vec<CullRun>,
    /// Whether each batch of the layout culls by cluster in the frame.
    clustered: Vec<bool>,
    /// The frame whose culling the views hold for its parity, or 0 for none.
    culled: u32,
}

/// Pushes the runs that one view culls. With cells in use, the still scene objects of each cell in
/// `visible` come from the scene's cell order, then every moving scene object, and a clustered
/// batch culls the clusters of the visible cells alone. Otherwise every scene slot is culled in
/// place, and `visible` holds every cell. A batch that culls by row culls every active row.
fn push_view_runs(
    runs: &mut Vec<CullRun>,
    input: &FrameInput<'_>,
    layout: &Layout,
    clusters: &Clusters,
    cells: &CellCulling,
    visible: &CellMask,
    clustered: &[bool],
) -> Result<(), TryReserveError> {
    let (parity, scene) = (input.parity(), input.scene);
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
        let slots = 0..scene.slots().high_water();
        push_runs(runs, SCENE_SET, slots, BY_ROW, 0, 0, scene_cells)?;
    }
    let first_cluster_set = FIRST_BATCH_SET + layout.batches.len() as u32;
    for (k, slot) in layout.batches.iter().enumerate() {
        if slot.bucket == NO_BUCKET {
            continue;
        }
        if clustered[k] {
            let set = first_cluster_set + k as u32;
            for run in clusters.set(slot).clusters.cells() {
                if visible.contains(run.cell) {
                    let (range, bucket) = (run.start..run.end, slot.bucket + 1);
                    let cell = RunCells::One(run.cell);
                    push_runs(runs, set, range, bucket, slot.first_cluster, 0, cell)?;
                }
            }
            continue;
        }
        let batch = input
            .batches
            .get(slot.id)
            .expect("the layout names live batches");
        let rows = 0..batch.frame_active_count(parity);
        let cells = batch
            .common_cell()
            .map_or(RunCells::Rows(batch.cells()), RunCells::One);
        let set = FIRST_BATCH_SET + k as u32;
        if slot.mixed {
            push_runs(runs, set, rows, BY_ROW, slot.base, slot.bucket_base, cells)?;
        } else {
            push_runs(runs, set, rows, slot.bucket, slot.base, 0, cells)?;
        }
    }
    Ok(())
}

/// Where the matrices of a WebGL2 layout's entries come from: the scene's world buffer and the
/// batches', and the offset from the view's camera to each cell in use.
struct SourceRows<'a> {
    input: &'a FrameInput<'a>,
    layout: &'a Layout,
    offsets: &'a [[f32; 4]],
}

impl SourceRows<'_> {
    /// The rows of the world matrix of the source that an entry of data texture `texture` names,
    /// moved by its cell's offset from the view's camera, or `None` for a row that no source holds.
    fn rows(&self, entry: u32, texture: u32) -> Option<[[f32; 4]; 3]> {
        let parity = self.input.parity();
        let row = entry & ((1 << CELL_SHIFT) - 1);
        let cell = (entry >> CELL_SHIFT) as usize;
        let streamed = texture == STREAMED;
        let (matrices, at) = if !streamed && row < self.layout.scene_rows {
            (self.input.scene.world(parity).matrices(), row)
        } else {
            let slot = self.layout.batches.iter().find(|slot| {
                slot.dynamic == streamed && slot.base <= row && slot.bucket != NO_BUCKET && {
                    let batch = self.input.batches.get(slot.id);
                    batch.is_ok_and(|batch| row < slot.base + batch.capacity())
                }
            })?;
            let batch = self.input.batches.get(slot.id).ok()?;
            (batch.world(parity).matrices(), row - slot.base)
        };
        let m = matrices.get(at as usize * MATRIX_FLOATS..(at as usize + 1) * MATRIX_FLOATS)?;
        let offset = self.offsets.get(cell).copied().unwrap_or([0.0; 4]);
        Some([
            [m[0], m[1], m[2], m[3] + offset[0]],
            [m[4], m[5], m[6], m[7] + offset[1]],
            [m[8], m[9], m[10], m[11] + offset[2]],
        ])
    }
}

/// Lists each entry of each bucket whose mesh draws pieces again in the bucket of each piece that
/// the copy shows in the view's `frustum`, with the cone test where `cones` allows it (see
/// [`crate::pieces`]). The pieces' buckets follow every other bucket, so their entries follow every
/// other entry in the view's index list. With `counts`, each set adds its mesh, the triangles that
/// its copies would draw whole and those that its pieces draw, for the check of what pieces cull.
fn list_pieces(
    cull: &mut BucketedCull,
    layout: &Layout,
    rows: &SourceRows<'_>,
    frustum: &Frustum,
    cones: bool,
    mut counts: Option<&mut Vec<PieceCount>>,
) -> Result<(), TryReserveError> {
    if let Some(counts) = counts.as_deref_mut() {
        counts.clear();
        counts.try_reserve(layout.piece_sets.len())?;
    }
    for set in &layout.piece_sets {
        let words = if set.pairs { 2 } else { 1 };
        let starts = cull.bucket_starts();
        let copies =
            u64::from(starts[set.bucket as usize + 1] - starts[set.bucket as usize]) / words as u64;
        let (mut whole, mut drawn) = (0u64, 0u64);
        for k in 0..set.count {
            let piece = &layout.piece_bounds[(set.first + k - layout.piece_sets[0].first) as usize];
            let to = (set.first + k) as usize;
            cull.list_kept(set.bucket, set.first + k, words, |entry| {
                rows.rows(entry, set.texture)
                    .is_none_or(|matrix| CopyFrame::new(matrix).shows(frustum, piece, cones))
            })?;
            let starts = cull.bucket_starts();
            let kept = u64::from(starts[to + 1] - starts[to]) / words as u64;
            whole += u64::from(piece.triangles);
            drawn += kept * u64::from(piece.triangles);
        }
        if let Some(counts) = counts.as_deref_mut() {
            counts.push(PieceCount {
                mesh: set.mesh,
                would: copies * whole,
                drawn,
            });
        }
    }
    Ok(())
}

/// What one mesh's pieces drew in a view: the triangles that its copies in view would draw whole,
/// and those that its pieces drew.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct PieceCount {
    pub(super) mesh: u32,
    pub(super) would: u64,
    pub(super) drawn: u64,
}

impl ViewCull {
    /// Picks the patches that the view draws from each cluster bucket's tree. A patch draws where
    /// its own error passes the view's threshold at its own sphere and the error of the patch
    /// above it does not pass at that patch's sphere, as the compute pass reads the rule
    /// ([`crate::patches::PatchTree::walk`]). Runs that are neighbours in the tree's index list merge, so a view uploads fewer
    /// ranges for the same triangles.
    fn walk_patches(
        &mut self,
        input: &FrameInput<'_>,
        layout: &Layout,
        patches: &PatchStorage,
        rule: &LevelRule,
    ) {
        let parity = input.parity();
        let (patch_runs, patch_starts) =
            (&mut self.patch_runs[parity], &mut self.patch_starts[parity]);
        patch_runs.clear();
        patch_starts.clear();
        patch_starts.push(0);
        if layout.cluster_buckets.is_empty() {
            return;
        }
        let starts = self.culls[parity].bucket_starts();
        let world = input.scene.world(parity);
        let matrices = world.matrices();
        let cells = input.scene.cells();
        let offsets = self.offsets.as_slice();
        for cluster in &layout.cluster_buckets {
            let bucket = cluster.bucket as usize;
            let listed = starts.get(bucket + 1).copied().unwrap_or(0)
                > starts.get(bucket).copied().unwrap_or(0);
            let tree = if listed {
                patches.of(cluster.mesh)
            } else {
                None
            };
            if let Some(tree) = tree {
                let slot = cluster.object as usize;
                let cell = cells.get(slot).copied().unwrap_or(0);
                let offset = offsets.get(cell as usize).copied().unwrap_or([0.0; 4]);
                let matrix: &null3d_core::math::Affine = matrices
                    [slot * MATRIX_FLOATS..(slot + 1) * MATRIX_FLOATS]
                    .try_into()
                    .expect("a matrix is 12 floats");
                let first = patch_runs.len();
                tree.walk(
                    matrix,
                    [offset[0], offset[1], offset[2]],
                    rule,
                    self.frame.as_ref().map(|frame| &frame.frustum),
                    |patch| {
                        if let Some((start, count)) = tree.run(patch) {
                            patch_runs.push((start, count));
                        }
                    },
                );
                patch_runs[first..].sort_unstable();
                let mut write = first;
                for read in first..patch_runs.len() {
                    let run = patch_runs[read];
                    let joint = write > first && {
                        let before = patch_runs[write - 1];
                        before.0 + before.1 == run.0
                    };
                    if joint {
                        patch_runs[write - 1].1 += run.1;
                    } else {
                        patch_runs[write] = run;
                        write += 1;
                    }
                }
                patch_runs.truncate(write);
            }
            patch_starts.push(patch_runs.len() as u32);
        }
    }
}

impl Culling {
    /// Adds the bytes that the views' lists and the runs hold to `use_`.
    pub(super) fn account(&self, use_: &mut MemoryUse) {
        for view in &self.views {
            view.account(use_);
        }
        use_.add(vec_bytes(&self.runs));
        use_.add(vec_bytes(&self.clustered));
    }

    /// No culling output yet, for views from `first` on.
    pub(super) fn new(first: ViewId) -> Self {
        Self {
            first,
            views: Vec::new(),
            runs: Vec::new(),
            clustered: Vec::new(),
            culled: 0,
        }
    }

    /// The place of a view's output in `views`.
    fn slot(&self, view: ViewId) -> usize {
        view.index() - self.first.index()
    }

    /// The view whose output is `k`-th in `views`.
    pub(super) fn view(&self, k: usize) -> ViewId {
        ViewId::from_index(self.first.index() + k)
    }

    /// The number of views with culling output.
    pub(super) fn views(&self) -> usize {
        self.views.len()
    }

    /// The frame that culled last, or 0 when none did or the last one could not cull every view.
    pub(super) fn culled_frame(&self) -> u32 {
        self.culled
    }

    /// A view's values in the frame that culled last, or `None` when it has no camera.
    pub(super) fn frame(&self, view: ViewId) -> Option<&ViewFrame> {
        self.output(view)?.frame.as_ref()
    }

    /// A view's output, or `None` for a view of another kind or one without output yet.
    fn output(&self, view: ViewId) -> Option<&ViewCull> {
        let slot = view.index().checked_sub(self.first.index())?;
        self.views.get(slot)
    }

    /// A view's values in the frame that culled last, to add to them.
    pub(super) fn frame_mut(&mut self, view: ViewId) -> Option<&mut ViewFrame> {
        let slot = view.index().checked_sub(self.first.index())?;
        self.views.get_mut(slot)?.frame.as_mut()
    }

    /// The offset from a view's camera to each cell in use, in the frame that culled last.
    pub(super) fn offsets(&self, view: ViewId) -> &CellOffsets {
        &self.views[self.slot(view)].offsets
    }

    /// The chosen patch runs of a view, by cluster bucket, for a frame's parity.
    pub(super) fn patch_view(&self, frame: u32, view: ViewId) -> PatchView<'_> {
        let parity = (frame & 1) as usize;
        match view.index().checked_sub(self.first.index()) {
            Some(slot) => match self.views.get(slot) {
                Some(view) => PatchView::new(&view.patch_starts[parity], &view.patch_runs[parity]),
                None => PatchView::NONE,
            },
            None => PatchView::NONE,
        }
    }

    /// The objects, rows and clusters that a view's culling tested in the frame that culled last.
    /// What each mesh's pieces drew in the camera's own view, in the frame that culled last.
    pub(super) fn piece_counts(&self) -> &[PieceCount] {
        self.output(ViewId::CAMERA)
            .map_or(&[], |view| view.piece_counts.as_slice())
    }

    pub(super) fn tested(&self, view: ViewId) -> u32 {
        self.output(view).map_or(0, |view| view.tested)
    }

    /// The culling output of a frame's parity for a view: its visible sources, bucket by bucket.
    pub(super) fn culled(&self, frame: u32, view: ViewId) -> &BucketedCull {
        &self.views[self.slot(view)].culls[(frame & 1) as usize]
    }

    /// A view's culling output for a frame, or `None` when that frame did not cull or the view has
    /// no output.
    pub(super) fn culled_in(&self, frame: u32, view: ViewId) -> Option<&BucketedCull> {
        if self.culled != frame {
            return None;
        }
        let slot = view.index().checked_sub(self.first.index())?;
        self.views
            .get(slot)
            .map(|view| &view.culls[(frame & 1) as usize])
    }

    /// The sources inside the views' frustums that blockers hid in a frame, or 0 for a frame that
    /// did not cull.
    pub(super) fn occluded_entries(&self, frame: u32) -> u32 {
        if self.culled != frame {
            return 0;
        }
        self.views
            .iter()
            .filter(|view| view.frame.is_some())
            .map(|view| view.occluded)
            .sum()
    }

    /// The ranges of cluster-tree patches that the views chose in a frame, or 0 for a frame that
    /// did not cull or views that draw whole levels.
    pub(super) fn patch_ranges(&self, frame: u32) -> u32 {
        if self.culled != frame {
            return 0;
        }
        self.views
            .iter()
            .map(|view| view.patch_runs[(frame & 1) as usize].len() as u32)
            .sum()
    }

    /// The index list entries that a frame draws over all its views, or 0 for a frame that did
    /// not cull, whose parity's output is still an older frame's.
    pub(super) fn visible_entries(&self, frame: u32) -> u32 {
        if self.culled != frame {
            return 0;
        }
        let parity = (frame & 1) as usize;
        self.views
            .iter()
            .map(|view| view.words_in(parity) as u32)
            .sum()
    }

    /// A view's blended rows, sorted back to front, in the frame that culled last.
    pub(super) fn sorted(&self, view: ViewId) -> &SortedView {
        &self.views[self.slot(view)].sorted
    }

    /// A view's decals, in the order that the decal pass draws them, in the frame that culled
    /// last: none but the camera view's.
    pub(super) fn decals(&self, view: ViewId) -> &SortedView {
        &self.views[self.slot(view)].decals
    }

    /// A view's opaque rows that draw again after the decals, in the frame that culled last: none
    /// but the camera view's.
    pub(super) fn redraws(&self, view: ViewId) -> &SortedView {
        &self.views[self.slot(view)].redraws
    }

    /// Makes room in every view's output for the transparent pass's rows and draws, and for the
    /// decal pass's and its redraw's. The entries of their rows get their room as the view culls.
    pub(super) fn reserve_sorted(
        &mut self,
        sorted: &SortedLayout,
        decals: &SortedLayout,
        redraws: &SortedLayout,
    ) -> Result<(), TryReserveError> {
        for view in &mut self.views {
            sorted.reserve_view(&mut view.sorted)?;
            decals.reserve_view(&mut view.decals)?;
            redraws.reserve_view(&mut view.redraws)?;
        }
        Ok(())
    }

    /// Makes an output for each of `views` overlays, with room for the rows and draws of `layout`.
    pub(super) fn reserve_overlays(
        &mut self,
        layout: &SortedLayout,
        views: usize,
    ) -> Result<(), TryReserveError> {
        self.add_views(views)?;
        for view in &mut self.views {
            layout.reserve_view(&mut view.sorted)?;
        }
        Ok(())
    }

    /// Makes each view write its index list again, after its layout changed.
    pub(super) fn forget_lists(&mut self) {
        for view in &mut self.views {
            view.listed.forget();
        }
    }

    /// Lists each overlay's rows of `layout` for the frame, in the order that they draw.
    /// `frames` gives each overlay's values, or `None` for one that the frame does not draw.
    /// The overlays draw no other rows.
    pub(super) fn sort_overlays(
        &mut self,
        input: &FrameInput<'_>,
        layout: &SortedLayout,
        frames: &[Option<ViewFrame>],
    ) -> Result<(), TryReserveError> {
        let (parity, scene, batches) = (input.parity(), input.scene, input.batches);
        for (view, frame) in self.views.iter_mut().zip(frames) {
            view.frame = *frame;
            let Some(frame) = frame else {
                continue;
            };
            view.offsets.update(scene, &frame.camera);
            let entries = &mut view.sorted_entries[parity];
            entries.clear();
            renew_room(entries, layout.rows() as usize)?;
            layout.sort(
                input.jobs,
                Some(frame),
                None,
                scene,
                batches,
                parity,
                &mut view.sorted,
            );
            for &item in view.sorted.items() {
                entries.push(layout.row(item, batches).entry);
            }
        }
        Ok(())
    }

    /// Makes room for the layout's runs, in `space` for the culling of one view, and an output for
    /// each of `views`. Each view writes its index list again, into textures that may be new. A
    /// view's own lists get their room as it culls: a view that never draws takes none, and the
    /// lists of the frame before stay where they are, as that frame may still upload from them.
    pub(super) fn reserve(
        &mut self,
        room: CullRoom,
        views: usize,
        space: &mut CullSpace,
    ) -> Result<(), TryReserveError> {
        // Emptied first, so the room asked for is the whole run count, not more on top of the
        // previous frame's runs.
        self.runs.clear();
        self.runs.try_reserve(room.runs as usize)?;
        self.clustered.clear();
        self.clustered.try_reserve(room.batches as usize)?;
        if views > 0 {
            space.try_reserve(room.rows, room.runs, room.by_row, room.buckets)?;
        }
        self.add_views(views)?;
        self.forget_lists();
        Ok(())
    }

    /// Adds the views that have no output yet, up to `views`.
    pub(super) fn add_views(&mut self, views: usize) -> Result<(), TryReserveError> {
        if self.views.len() < views {
            self.views.try_reserve(views - self.views.len())?;
            self.views.resize_with(views, ViewCull::default);
        }
        Ok(())
    }

    /// The index lists that may have to grow when a view lists `ahead` words more than it lists now,
    /// and the words of the longest of them. The lists are those of `views` views, or of all that
    /// have output where those are more, of both frame parities. No list holds more than `most`
    /// words.
    pub(super) fn short_lists(&self, ahead: u32, most: u32, views: usize) -> (usize, usize) {
        let fresh = 2 * views.saturating_sub(self.views.len());
        self.views
            .iter()
            .flat_map(|view| &view.culls)
            .map(|cull| (cull.room(), cull.indices().len()))
            .chain(std::iter::repeat_n((0, 0), fresh))
            .map(|(room, listed)| (room, (listed + ahead as usize).min(most as usize)))
            .filter(|&(room, needed)| room < needed)
            .fold((0, 0), |(count, longest), (_, needed)| {
                (count + 1, longest.max(needed))
            })
    }

    /// Gives the index list of the frame's parity room for the buckets of `layout`, in each view that
    /// `draws` names. [`Culling::cull`] fills these lists, so every view that it culls must have one.
    /// A list takes room for more than a few entries only as the view culls, once it knows how many
    /// it sees.
    pub(super) fn make_lists(
        &mut self,
        layout: &Layout,
        frame: u32,
        draws: impl Fn(ViewId) -> bool,
    ) -> Result<(), TryReserveError> {
        let first = self.first.index();
        for (k, view) in self.views.iter_mut().enumerate() {
            if draws(ViewId::from_index(first + k)) {
                let room = &layout.room;
                view.culls[(frame & 1) as usize]
                    .try_reserve(room.rows.min(SHORT_LIST), room.buckets)?;
            }
        }
        Ok(())
    }

    /// Finds each view's visible sources of `layout` for the frame, on the calling thread and the
    /// job workers. `frame_of` gives each view's values, or `None` for a view that the frame does
    /// not draw. With `sorted`, each view also sorts the blended rows back to front, and the
    /// camera's view orders the decals and the rows that draw again after them. With
    /// `occlusion`, the first view draws the scene's blockers and hides what lies behind them.
    /// The clusters that come to rest are the same for every view, so they are built once; each
    /// view then culls runs of its own, which skip the cells it cannot see. The views cull one after
    /// another, all in `space`, each on all the workers, into the lists that
    /// [`Culling::make_lists`] made. Fails only when memory cannot grow for a view that sees more
    /// than its list ever held or more cells than any view did before, or for more blockers than
    /// any frame drew before.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn cull(
        &mut self,
        input: &FrameInput<'_>,
        layout: &Layout,
        clusters: &mut Clusters,
        cells: &CellCulling,
        frame_of: &dyn Fn(ViewId) -> Option<ViewFrame>,
        rule_of: &dyn Fn(ViewId) -> LevelRule,
        sorted: Option<(&SortedLayout, &SortedLayout, &SortedLayout)>,
        patches: Option<&PatchStorage>,
        mut occlusion: Option<Occlusion<'_>>,
        space: &mut CullSpace,
    ) -> Result<(), TryReserveError> {
        let (parity, scene, batches) = (input.parity(), input.scene, input.batches);
        // The frame counts as culled once every view has its list, so a view whose list memory
        // refuses leaves no frame that looks whole.
        self.culled = 0;
        let mut any = false;
        let first = self.first.index();
        for (k, view) in self.views.iter_mut().enumerate() {
            view.frame = frame_of(ViewId::from_index(first + k));
            view.occluded = 0;
            if let Some(frame) = &view.frame {
                view.offsets.update(scene, &frame.camera);
                any = true;
            }
            // Only the first view has blockers; the buffer they drew serves its culling below.
            let buffer = match (&mut occlusion, &view.frame) {
                (Some(o), Some(frame)) if k == 0 => o
                    .occluders
                    .draw(
                        input,
                        frame,
                        view.offsets.as_slice(),
                        o.meshes,
                        o.materials,
                        o.override_material,
                    )?
                    .is_some(),
                _ => false,
            };
            let buffer = occlusion
                .as_ref()
                .filter(|_| buffer)
                .map(|o| o.occluders.buffer());
            let entries = &mut view.sorted_entries[parity];
            entries.clear();
            if let Some((sorted, decals, redraws)) = sorted {
                let layouts = [sorted, decals, redraws];
                let rows = layouts.iter().map(|layout| layout.rows() as usize).sum();
                renew_room(entries, rows)?;
                let frame = view.frame.as_ref();
                sorted.sort(
                    input.jobs,
                    frame,
                    buffer,
                    scene,
                    batches,
                    parity,
                    &mut view.sorted,
                );
                for &item in view.sorted.items() {
                    entries.push(sorted.row(item, batches).entry);
                }
                let camera = first + k == ViewId::CAMERA.index();
                let frame = frame.filter(|_| camera);
                decals.sort(
                    input.jobs,
                    frame,
                    buffer,
                    scene,
                    batches,
                    parity,
                    &mut view.decals,
                );
                for &item in view.decals.items() {
                    entries.push(decals.row(item, batches).entry);
                }
                redraws.sort(
                    input.jobs,
                    frame,
                    buffer,
                    scene,
                    batches,
                    parity,
                    &mut view.redraws,
                );
                for &item in view.redraws.items() {
                    entries.push(redraws.row(item, batches).entry);
                }
            }
        }
        if !any {
            self.culled = input.frame;
            return Ok(());
        }
        self.refresh_clusters(input, layout, clusters, cells.active());
        let (batches, clusters) = (input.batches, &*clusters);
        let slots = &layout.batches;
        // Scene objects test their own masks, unless every one has the same mask.
        let scene_layers = scene
            .common_layers()
            .map_or(SetLayers::Rows(scene.layers()), SetLayers::All);
        let order = cells.scene_order().sources();
        let sets = |set: u32| -> CullSet<'_> {
            let world = scene.world(parity).spheres();
            let (spheres, order) = match set {
                SCENE_SET => (world, SetOrder::Rows),
                STILL_SET => (cells.still_spheres(), SetOrder::Copied(order)),
                MOVING_SET => (world, SetOrder::Gathered(order)),
                _ => {
                    // Each batch's rows, then each batch's clusters, with the batch's mask.
                    let k = (set - FIRST_BATCH_SET) as usize;
                    let slot = &slots[k % slots.len()];
                    let batch = batches.get(slot.id).expect("the layout names live batches");
                    let layers = SetLayers::All(batch.layers());
                    if k >= slots.len() {
                        return CullSet {
                            spheres: clusters.set(slot).clusters.spheres(),
                            cells: &[],
                            order: SetOrder::Rows,
                            layers,
                        };
                    }
                    return CullSet {
                        spheres: batch.world(parity).spheres(),
                        cells: batch.cells(),
                        order: SetOrder::Rows,
                        layers,
                    };
                }
            };
            // The scene's sets list slots, whose masks the scene holds.
            CullSet {
                spheres,
                cells: scene.cells(),
                order,
                layers: scene_layers,
            }
        };
        // The rows of each set by row, as the choice of levels reads them. Batches whose rows pick
        // levels are never culled in clusters.
        let level_rows = |set: u32| -> LevelRows<'_> {
            if set < FIRST_BATCH_SET {
                return LevelRows {
                    spheres: scene.world(parity).spheres(),
                    cells: core_culling::RowCells::Rows(scene.cells()),
                    radii: RowRadii::Rows(scene.local_radii()),
                    biases: RowBiases::Rows(scene.level_biases()),
                    ranges: RowRanges::Rows(scene.draw_ranges()),
                };
            }
            let k = (set - FIRST_BATCH_SET) as usize;
            let slot = &slots[k % slots.len()];
            let batch = batches.get(slot.id).expect("the layout names live batches");
            LevelRows {
                spheres: batch.world(parity).spheres(),
                cells: batch.common_cell().map_or(
                    core_culling::RowCells::Rows(batch.cells()),
                    core_culling::RowCells::One,
                ),
                radii: RowRadii::One(batch.local_radius()),
                biases: RowBiases::One(1.0),
                ranges: core_culling::batch_ranges(batches, batch),
            }
        };
        // True for a set whose rows draw in a distance range, which the lookup test needs without
        // building the set's rows. The scene holds a range for every object, 0 to infinity until
        // `setDrawRange` gives one, so it asks whether any pair departs from that.
        let scene_has_ranges = scene.any_draw_range();
        let has_ranges = |set: u32| -> bool {
            if set < FIRST_BATCH_SET {
                return scene_has_ranges;
            }
            let k = (set - FIRST_BATCH_SET) as usize;
            let slot = &slots[k % slots.len()];
            let batch = batches.get(slot.id).expect("the layout names live batches");
            !core_culling::batch_ranges(batches, batch).is_none()
        };
        let links = &layout.level_links;
        // A row reads its own entry when it picks a level or draws in a distance range. A scene
        // with neither takes culling's plain path, which never reads a row.
        let rows_look_up = layout.codes
            || links.iter().any(LevelLink::picks)
            || scene_has_ranges
            || layout.batches.iter().any(|slot| {
                batches
                    .get(slot.id)
                    .is_ok_and(|batch| !core_culling::batch_ranges(batches, batch).is_none())
            });
        for (k, view) in self.views.iter_mut().enumerate() {
            let Some(frame) = &view.frame else {
                continue;
            };
            let choice = LevelChoice {
                rule: rule_of(ViewId::from_index(first + k)),
                links,
                rows: &level_rows,
                has_ranges: &has_ranges,
                codes: layout.codes,
                levels: &layout.bucket_levels,
            };
            // A scene with no level or distance bucket reads no row for a level, so culling takes
            // its plain path.
            let levels = rows_look_up.then_some(&choice);
            let buffer = occlusion
                .as_ref()
                .filter(|o| k == 0 && o.occluders.buffer().is_active())
                .map(|o| o.occluders.buffer());
            let visible = if cells.active() {
                cells.visible(&frame.frustum, view.offsets.as_slice())
            } else {
                CellMask::ALL
            };
            self.runs.clear();
            push_view_runs(
                &mut self.runs,
                input,
                layout,
                clusters,
                cells,
                &visible,
                &self.clustered,
            )?;
            view.tested = self.runs.iter().map(|run| run.end - run.start).sum();
            // Room for the view's runs, which the cells in view decide; it grows only when a view
            // sees more cells than any view did before.
            let by_row = self
                .runs
                .iter()
                .filter(|run| choice.run_looks_up(run.bucket, run.set))
                .count();
            let room = &layout.room;
            space.try_reserve(
                room.rows,
                self.runs.len() as u32,
                by_row as u32,
                room.buckets,
            )?;
            let cull_view = CullView {
                frustum: &frame.frustum,
                offsets: view.offsets.as_slice(),
                layers: frame.layers,
                occlusion: buffer,
            };
            null3d_core::culling::cull_into_buckets(
                input.jobs,
                cull_view,
                &sets,
                &self.runs,
                &layout.scene_buckets,
                layout.buckets.len() as u32,
                levels,
                space,
                &mut view.culls[parity],
            )?;
            view.occluded = view.culls[parity].hidden() as u32;
            view.piece_counts.clear();
            if !layout.piece_sets.is_empty() {
                // Only the camera's own view places its instances relative to its eye, where the
                // cone test holds.
                let camera = first + k == ViewId::CAMERA.index();
                let cones = camera && !choice.rule.orthographic;
                let rows = SourceRows {
                    input,
                    layout,
                    offsets: view.offsets.as_slice(),
                };
                list_pieces(
                    &mut view.culls[parity],
                    layout,
                    &rows,
                    &frame.frustum,
                    cones,
                    camera.then_some(&mut view.piece_counts),
                )?;
            }
            // The camera's views draw their cluster meshes from the trees, which the walk picks
            // patch by patch with the same rule as the GPU's compute pass. Every other layout
            // draws whole meshes or whole levels.
            match patches {
                Some(patches) => view.walk_patches(input, layout, patches, &choice.rule),
                None => {
                    for (runs, starts) in
                        view.patch_runs.iter_mut().zip(view.patch_starts.iter_mut())
                    {
                        runs.clear();
                        starts.clear();
                    }
                }
            }
        }
        self.culled = input.frame;
        Ok(())
    }

    /// Keeps the clusters of each static batch that the layout draws in step with its rows, and
    /// notes which batches cull by cluster in the frame: the static batches at rest whose rows
    /// share one cell, or, with `in_cells`, whose rows fit their room for clusters inside cells.
    fn refresh_clusters(
        &mut self,
        input: &FrameInput<'_>,
        layout: &Layout,
        clusters: &mut Clusters,
        in_cells: bool,
    ) {
        let parity = input.parity();
        self.clustered.clear();
        for slot in &layout.batches {
            let mut clustered = false;
            if !slot.dynamic {
                let batch = input
                    .batches
                    .get(slot.id)
                    .expect("the layout names live batches");
                let active = batch.frame_active_count(parity);
                // At rest: nothing changed in this frame's update, which also copies the previous
                // frame's changes into this buffer, so both world buffers hold the same rows.
                let at_rest = batch.frame() == input.frame
                    && batch.changed_ranges().is_empty()
                    && batch.frame_active_count(parity ^ 1) == active;
                if slot.clustered() {
                    let cells = match batch.common_cell() {
                        Some(cell) => Some(RowCells::One(cell)),
                        None if in_cells => Some(RowCells::Each(batch.cells())),
                        None => None,
                    };
                    let spheres = batch.world(parity).spheres();
                    clustered = clusters
                        .refresh(
                            slot,
                            at_rest && cells.is_some(),
                            spheres,
                            active,
                            cells.unwrap_or(RowCells::One(ORIGIN_CELL)),
                        )
                        .is_some();
                } else if !at_rest {
                    clusters.leave(slot);
                }
            }
            self.clustered.push(clustered);
        }
    }

    /// Makes a view's ring of index list textures big enough for the list that the view culled in
    /// `frame`, `seconds` into the scene's time, at most `limit` rows each. The list is known by
    /// then, so the textures hold what the view sees, which is a small part of what the layout could
    /// list. They keep room to grow, and a list that outgrows them makes them again before it
    /// uploads. Textures far larger than any list of the last seconds get smaller, in a frame that
    /// writes a new list anyway: a view that rests goes on resting. Returns true when it made them.
    pub(super) fn size(
        &mut self,
        list: &mut DrawList,
        view: ViewId,
        frame: u32,
        seconds: f32,
        limit: u32,
    ) -> Result<bool, RecordError> {
        let textures = DataTexture::indices(ids::visible(view), RING);
        let slot = self.slot(view);
        let view = &mut self.views[slot];
        let words = view.words_in((frame & 1) as usize) as u32;
        let needed = words
            .div_ceil(null3d_gpu::drawlist::sizes::INDICES_PER_TEXTURE_ROW)
            .max(FIRST_LIST_ROWS);
        let span = (seconds / LIST_SPAN) as u32;
        if view.span != span {
            view.span = span;
            view.needed = [0, view.needed[0]];
        }
        view.needed[0] = view.needed[0].max(needed);
        let most = view.needed[0].max(view.needed[1]);
        if view.rows > 2 * grown_rows(most, limit)
            && view.frame.is_some()
            && !view.keeps_list(frame)
        {
            view.rows = 0;
        }
        let wanted = if view.rows == 0 { most } else { needed };
        let remade = textures.grow(list, &mut view.rows, wanted, limit)?;
        // New textures hold no list, so the frame must write one.
        debug_assert!(!remade || view.frame.is_none() || !view.keeps_list(frame));
        Ok(remade)
    }

    /// Takes the slot of a view's index list textures for the frame, and writes the frame's
    /// index list there, unless the slot already holds it. Returns the slot, and true when the list is new.
    pub(super) fn upload(
        &mut self,
        list: &mut DrawList,
        view: ViewId,
        frame: u32,
    ) -> Result<(u32, bool), RecordError> {
        let parity = (frame & 1) as usize;
        let k = self.slot(view);
        let state = &mut self.views[k];
        let kept = state.keeps_list(frame);
        let slot = state.listed.take(frame, !kept);
        if !kept {
            let indices = state.culls[parity].indices();
            let texture = ids::visible(view) + slot;
            let opaque = indices.len() as u32;
            write_rows(
                list,
                texture,
                TextureRows::indices(0, opaque),
                address(words_as_bytes(indices)),
            )?;
            // The sorted rows follow the opaque ones, back to front.
            let sorted = &state.sorted_entries[parity];
            if !sorted.is_empty() {
                write_rows(
                    list,
                    texture,
                    TextureRows::indices(opaque, sorted.len() as u32),
                    address(words_as_bytes(sorted)),
                )?;
            }
        }
        Ok((slot, !kept))
    }

    /// Forgets every view's textures and the frame that culled, so the next frame culls, makes
    /// the textures and writes the lists again, after the thread that draws replaced the GPU.
    pub(super) fn forget_gpu(&mut self) {
        self.culled = 0;
        for view in &mut self.views {
            view.rows = 0;
            view.listed.forget();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_views_figures_count_each_of_its_lists() {
        let used = |view: &ViewCull| {
            let mut use_ = MemoryUse::default();
            view.account(&mut use_);
            use_.used
        };
        let empty = used(&ViewCull::default());
        let (entries, runs) = (vec![0; 8], vec![Default::default(); 8]);
        let counts = vec![Default::default(); 8];
        for parity in 0..2 {
            let mut view = ViewCull::default();
            view.sorted_entries[parity] = entries.clone();
            assert_eq!(used(&view), empty + 32);
            view.patch_starts[parity] = entries.clone();
            assert_eq!(used(&view), empty + 64);
            view.patch_runs[parity] = runs.clone();
            let with_runs = used(&view);
            assert_eq!(with_runs, empty + 64 + size_of_val(&runs[..]) as u64);
            view.piece_counts = counts.clone();
            assert_eq!(used(&view), with_runs + size_of_val(&counts[..]) as u64);
        }
    }
}
