//! Sizes each level's slice of a view's compacted instance buffer to the copies that the frame
//! draws.
//!
//! A bucket of a mesh with levels holds the sources that pick that level in a view, and each
//! source picks one level, or two inside a fading band. So the buckets of one level set hold about
//! as many copies in all as the set has sources, however many levels it has. The build reserves a
//! slice for every source of the set in every level's bucket, since any source may pick any
//! level: a set of four fading levels would take eight times the copies that its sources need, in
//! every view.
//!
//! This module counts the copies that a frame's views place in each bucket, and gives each bucket
//! a slice of that size, so the slices of one set take the room of the set's sources. The count
//! reads the same stateless rule that the culling shader runs ([`null3d_core::levels`]), so a
//! source lands in the bucket that the shader appends it to. A source counts toward every level
//! that it may pick, so a slice never falls short of the shader's writes however the two round
//! the last bits of a distance.
//!
//! Each view counts only the sources that its frustum holds, with room to spare at its edge, as
//! its culling pass appends no other. A view that draws for a layout without a camera of its own,
//! such as the outlines, and the views of a scene whose staged levels a loader watches, count
//! every source instead. A shadow view picks its casters' levels in its own texels, so two
//! cascades can place one caster in two levels; the frustum keeps the casters of a near cascade
//! out of the levels that a far one picks for its own. A bucket's slice is the largest count of
//! any view that draws the layout, because the bucket table is one for all of them.
//!
//! The count picks levels in every frame, so it visits only the sources whose home bucket takes a
//! level's copies, which the layout lists when it is built. The views that share a camera, as the
//! shadow views do, count in one pass that reads each source's sphere once. A large count runs on
//! the job workers: each thread counts its chunks of sources into a tally of its own, and the
//! tallies add up to each view's counts, the same whatever thread counted which source.

use null3d_core::cells::CellPosition;
use null3d_core::culling::{Frustum, NO_BUCKET, RowRanges, batch_ranges, row_center};
use null3d_core::handle::Handle;
use null3d_core::instances::BatchTable;
use null3d_core::jobs::JobSystem;
use null3d_core::levels::{DrawRange, LevelRule, NO_LINK};
use null3d_core::scene::SceneStorage;
use null3d_core::shared::SharedMut;
use null3d_core::world::{MATRIX_FLOATS, UNBOUNDED_RADIUS};

use super::layout::{BUCKET_WORDS, Bucket, FIXED, INDEX_ENTRIES_PER_COPY, Layout};
use super::seen::Seen;
use crate::frame::{CellOffsets, RecordError};
use crate::levels::{MAX_LEVELS, StageWatches, key_level};
use crate::view::ViewId;

/// How far from a switch distance a source counts toward both levels that it may pick, as a share
/// of the distance. It dwarfs the difference that a CPU and a GPU can make of the same distance,
/// and only the sources at a switch count twice. A view that counts by its frustum grows each
/// sphere by the same share, so a source at the frustum's edge counts.
const SLACK: f32 = 1.0e-3;

/// The sources that one job of the count takes: enough to outweigh handing the job out, and few
/// enough that the threads share a large layout evenly.
const SOURCES_PER_CHUNK: u32 = 1024;

/// The words of each thread's tally, rounded up to a whole number of cache lines' words, so that
/// two neighboring tallies share at most one line.
pub(super) fn tally_stride(buckets: usize) -> usize {
    buckets.next_multiple_of(TALLY_LINE)
}

/// The words of a cache line, which each thread's tally takes a whole number of.
const TALLY_LINE: usize = 16;

/// The frames in a row that a level's bucket must hold no copy before the views' bundles leave its
/// draws out. A copy that picks the level draws it again at once; the wait spares the bundles from
/// being recorded again in every frame while a copy wavers at a switch.
pub(super) const IDLE_FRAMES: u16 = 30;

/// The room that a level's slice takes when `count` copies outgrow it. A slice keeps its place while
/// its count fits, so the spare room spares the frames from moving slices as the camera moves.
const fn with_spare_room(count: u32) -> u32 {
    count + count / 8
}

/// A view that draws a layout's buckets: the rule that picks its levels of detail, the camera
/// that its instances are placed relative to, and the frustum that bounds what it counts.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct CopyView {
    /// The view, whose buckets the count notes as seen.
    pub id: ViewId,
    /// The view's layer mask.
    pub layers: u32,
    /// The view's rule for picking levels.
    pub rule: LevelRule,
    /// The camera that the view places its instances relative to.
    pub camera: CellPosition,
    /// The frustum, relative to the camera, outside which the view counts no source, or `None` to
    /// count every source.
    pub frustum: Option<Frustum>,
}

/// The word of a bucket's record that holds its slice's capacity, the last one.
const BUCKET_CAPACITY_WORD: usize = BUCKET_WORDS as usize - 1;

impl Layout {
    /// Returns whether a level's slice moved since the last call.
    pub(super) fn take_slices_moved(&mut self) -> bool {
        std::mem::take(&mut self.slices_moved)
    }

    /// True when a bucket of this layout holds a level's copies.
    pub(super) fn picks_levels(&self) -> bool {
        !self.level_buckets.is_empty()
    }

    /// Notes the levels that the copies counted last were picked at, for the staged levels that a
    /// loader waits on: a level whose bucket holds a copy was picked. A mesh that the layout draws
    /// at no level restarts its warm-up, so a page that loads a model before it draws it keeps its
    /// stages. `counted` says that this frame counted copies; false resets every warm-up. Costs
    /// nothing while no loader waits.
    pub(super) fn note_stage_picks(&self, watches: &mut StageWatches, frame: u64, counted: bool) {
        if watches.is_empty() {
            return;
        }
        if !counted {
            watches.hold(frame, |_| false);
            return;
        }
        watches.hold(frame, |mesh| self.draws_mesh(mesh));
        for &bucket in &self.level_buckets {
            let count = self.copy_counts.get(bucket as usize).copied().unwrap_or(0);
            if count > 0 {
                let (mesh, level) = key_level(self.buckets[bucket as usize].mesh_key);
                watches.picked(mesh, level);
            }
        }
    }

    /// True when a bucket of the layout draws `mesh` at some level or draws its tree of cluster
    /// patches: a source of the mesh exists in the scene, whatever the view shows. A staged band's
    /// warm-up counts the frames that drew the tree, as a staged level's counts those that drew
    /// the level.
    fn draws_mesh(&self, mesh: u32) -> bool {
        self.level_buckets
            .iter()
            .any(|&bucket| key_level(self.buckets[bucket as usize].mesh_key).0 == mesh)
            || self.clusters.iter().any(|cluster| cluster.mesh == mesh)
    }

    /// Counts the copies that `views` place in each bucket, and gives each bucket a slice of that
    /// size in every view's compacted instance buffer, with the buckets of one level set packed
    /// together. Marks the records of the buckets whose slices moved for the frame's one table
    /// upload. A layout whose buckets take no level, and one that no view draws, keeps its slices.
    /// The sets whose slices hold every source of the set count only with `count_fixed`, and keep
    /// their slices' size. Counts on `jobs`' threads. Allocates nothing once the working lists
    /// have their room.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn fit_copies(
        &mut self,
        scene: &SceneStorage,
        batches: &BatchTable,
        views: &[CopyView],
        parity: usize,
        offsets: &mut CellOffsets,
        jobs: &JobSystem,
        count_fixed: bool,
    ) -> Result<(), RecordError> {
        let nothing_counted = self.level_sources.is_empty() && !count_fixed;
        if !self.picks_levels() || views.is_empty() || (self.slices_placed && nothing_counted) {
            return Ok(());
        }
        let buckets = self.buckets.len();
        let mut tallies = std::mem::take(&mut self.copy_tallies);
        let mut fits = std::mem::take(&mut self.copy_fits);
        let mut seen = std::mem::take(&mut self.seen);
        fits.clear();
        fits.resize(buckets, 0);
        // The views that place their instances relative to one camera, as the shadow views do,
        // count in one pass, which reads each source's sphere once for all of them.
        let mut start = 0;
        while let Some(first) = views.get(start) {
            let shared = views[start..]
                .iter()
                .take_while(|view| view.camera == first.camera)
                .count();
            offsets.update(scene, &first.camera);
            let fixed = if count_fixed {
                &self.fixed_sources[..]
            } else {
                &[]
            };
            for sources in [&self.level_sources[..], fixed] {
                if sources.is_empty() {
                    continue;
                }
                self.count_views(
                    scene,
                    batches,
                    &views[start..start + shared],
                    sources,
                    parity,
                    offsets.as_slice(),
                    &mut tallies,
                    &mut fits,
                    &mut seen,
                    jobs,
                );
            }
            start += shared;
        }
        self.seen = seen;
        self.copy_counts.clear();
        self.copy_counts.extend_from_slice(&fits);
        // A set whose slices hold every source of the set keeps them as the build sized them.
        for &bucket in &self.level_buckets {
            let b = bucket as usize;
            if self.marks[b] == FIXED {
                fits[b] = self.buckets[b].capacity;
            }
        }
        // A level that no view places a copy in draws nothing, so its draws and its pieces' wait
        // out of the bundles, which the frame records again when that changes.
        if self.note_idle(&fits) {
            self.slices_moved = true;
        }
        // Each piece's slice holds every copy that picks its bucket, whichever pieces it shows.
        for &bucket in &self.level_buckets {
            if let Some((first, count)) = self.buckets[bucket as usize].pieces {
                let fit = fits[bucket as usize];
                fits[first as usize..(first + count) as usize].fill(fit);
            }
        }
        // A view's bundle and its buffer name the slices, so slices stay where they are while each
        // count fits. A new layout places them from its counts, and a count that outgrows its slice
        // moves them, which the frame answers by recording the bundles and sizing the buffers again.
        let placed = self.slices_placed;
        let fits_now = placed
            && self
                .level_buckets
                .iter()
                .all(|&b| fits[b as usize] <= self.buckets[b as usize].capacity);
        if !fits_now {
            for &b in &self.level_buckets {
                let (b, fit) = (b as usize, &mut fits[b as usize]);
                let capacity = self.buckets[b].capacity;
                if placed {
                    *fit = if *fit <= capacity {
                        capacity
                    } else {
                        with_spare_room(*fit)
                    };
                }
            }
            self.place_slices(&fits);
            self.slices_placed = true;
            self.slices_moved = true;
        }
        self.copy_tallies = tallies;
        self.copy_fits = fits;
        Ok(())
    }

    /// Notes which buckets of a level hold no copy, by the largest count of any view in `fits`: a
    /// level's bucket that held none for [`IDLE_FRAMES`] frames in a row turns idle, with its
    /// pieces, and one that holds a copy draws again at once. Returns true when a bucket turned
    /// idle or drew again, so the views' bundles must be recorded again. A piece's own count is 0,
    /// since the shader appends a copy to a piece after it picks the piece's level, so a piece
    /// follows the bucket that it is a piece of.
    pub(super) fn note_idle(&mut self, fits: &[u32]) -> bool {
        let buckets = self.buckets.len();
        self.idle.resize(buckets, false);
        self.idle_frames.resize(buckets, 0);
        // The pieces' buckets come after every other bucket, and take their bucket's state.
        let first_piece = self
            .level_buckets
            .iter()
            .filter_map(|&b| self.buckets[b as usize].pieces.map(|(first, _)| first))
            .min()
            .unwrap_or(buckets as u32);
        let mut changed = false;
        for &bucket in &self.level_buckets {
            // A set that no frame counts draws each of its levels.
            if bucket >= first_piece || self.marks[bucket as usize] == FIXED {
                continue;
            }
            let b = bucket as usize;
            let pieces = self.buckets[b].pieces;
            let frames = &mut self.idle_frames[b];
            *frames = if fits[b] == 0 {
                frames.saturating_add(1).min(IDLE_FRAMES)
            } else {
                0
            };
            let idle = *frames >= IDLE_FRAMES;
            changed |= self.idle[b] != idle;
            self.idle[b] = idle;
            if let Some((first, count)) = pieces {
                for piece in &mut self.idle[first as usize..(first + count) as usize] {
                    changed |= *piece != idle;
                    *piece = idle;
                }
            }
        }
        changed
    }

    /// Counts the copies that each of `views`, which share one camera, places of `sources` in each
    /// bucket of the layout, and raises each level bucket's count in `fits` to the largest. Each
    /// of `jobs`'
    /// threads that runs a chunk counts into a tally of its own in `tallies`: a count for each
    /// view, then a word that marks the tally as begun, so a thread that runs no chunk costs
    /// neither a clear nor a sum.
    #[allow(clippy::too_many_arguments)]
    fn count_views(
        &self,
        scene: &SceneStorage,
        batches: &BatchTable,
        views: &[CopyView],
        sources: &[u32],
        parity: usize,
        cells: &[[f32; 4]],
        tallies: &mut Vec<u32>,
        fits: &mut [u32],
        seen: &mut Seen,
        jobs: &JobSystem,
    ) {
        let stride = tally_stride(self.buckets.len());
        let begun_at = stride * views.len();
        let width = begun_at + TALLY_LINE;
        let threads = jobs.thread_count() as usize;
        tallies.resize(width * threads, 0);
        for thread in 0..threads {
            tallies[thread * width + begun_at] = 0;
        }
        let shared = SharedMut::new(tallies);
        jobs.parallel_for(sources.len() as u32, SOURCES_PER_CHUNK, &|chunk, worker| {
            // SAFETY: each thread writes only the tally of its own worker id, which is below
            // the thread count that sized the tallies, and a thread runs one chunk at a time.
            let tally = unsafe { shared.slice(worker.index() * width, width) };
            if tally[begun_at] == 0 {
                tally[..begun_at].fill(0);
                tally[begun_at] = 1;
            }
            let chunk = &sources[chunk.start as usize..chunk.end as usize];
            self.count_sources(scene, batches, views, parity, cells, chunk, tally, stride);
        });
        let begun = |thread: &usize| tallies[thread * width + begun_at] != 0;
        let Some(first) = (0..threads).find(begun) else {
            return;
        };
        let sum = first * width;
        for other in first + 1..threads {
            if tallies[other * width + begun_at] == 0 {
                continue;
            }
            let other = other * width;
            for view in 0..views.len() {
                let (into, from) = (sum + view * stride, other + view * stride);
                for &bucket in &self.level_buckets {
                    tallies[into + bucket as usize] += tallies[from + bucket as usize];
                }
            }
        }
        for (view, copies) in views.iter().enumerate() {
            let counts = &tallies[sum + view * stride..];
            for &bucket in &self.level_buckets {
                let count = counts[bucket as usize];
                if count > 0 {
                    seen.see(copies.id, bucket);
                }
                let fit = &mut fits[bucket as usize];
                *fit = (*fit).max(count);
            }
        }
    }

    /// Counts the copies that each of `views` places of `sources`, by their index in the layout's
    /// tables in ascending order, into `tally`, which holds each view's counts `stride` words
    /// apart. A view with a frustum places no source that shares no layer with it.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn count_sources(
        &self,
        scene: &SceneStorage,
        batches: &BatchTable,
        views: &[CopyView],
        parity: usize,
        cells: &[[f32; 4]],
        sources: &[u32],
        tally: &mut [u32],
        stride: usize,
    ) {
        let placed_in = |source: usize, view: &CopyView| {
            view.frustum.is_none()
                || self.source_layers.get(source).copied().unwrap_or(u32::MAX) & view.layers != 0
        };
        let scene_end = sources.partition_point(|&source| source < self.scene_rows);
        let (slots_part, rows_part) = sources.split_at(scene_end);
        if !slots_part.is_empty() {
            let world = scene.world(parity);
            let spheres = world.spheres();
            let matrices = world.matrices();
            let slots = scene.cells();
            let radii = scene.local_radii();
            let biases = scene.level_biases();
            let ranges = RowRanges::Rows(scene.draw_ranges());
            for &source in slots_part {
                let source = source as usize;
                let home = self.cull_buckets[source];
                if home == NO_BUCKET {
                    continue;
                }
                // The culling shader places each source's bucket sphere by the source's matrix, so
                // the count reads the same sphere: an object whose pose moves its own bounding
                // sphere, and a bucket that shares one sphere between its objects, would pick
                // another level from the sphere that culling tests.
                let center = Self::bucket_center(
                    &self.buckets[home as usize],
                    matrices,
                    slots,
                    cells,
                    source,
                );
                let (radius, local, bias) = (spheres.radii[source], radii[source], biases[source]);
                let range = ranges.range(source);
                for (view, counts) in views.iter().zip(tally.chunks_exact_mut(stride)) {
                    if placed_in(source, view) {
                        self.count_source(
                            counts, view, home, center, radius, local, bias, range, false,
                        );
                    }
                }
            }
        }
        if rows_part.is_empty() {
            return;
        }
        for &(id, first) in &self.batch_bases {
            let Ok(batch) = batches.get(Handle::from_raw(id)) else {
                continue;
            };
            let end = first + batch.capacity();
            let low = rows_part.partition_point(|&source| source < first);
            let high = rows_part.partition_point(|&source| source < end);
            if low >= high {
                continue;
            }
            let first = first as usize;
            let spheres = batch.world(parity).spheres();
            let local = batch.local_radius();
            let batch_cells = batch.cells();
            let ranges = batch_ranges(batches, batch);
            for &source in &rows_part[low..high] {
                let source = source as usize;
                let home = self.cull_buckets[source];
                if home == NO_BUCKET {
                    continue;
                }
                let row = source - first;
                let center = row_center(&spheres, batch_cells[row], cells, row);
                // A batch's rows carry the batch's own radius, which the culling shader tests
                // around each row in place of its bucket's sphere.
                let (radius, range) = (spheres.radii[row], ranges.range(row));
                for (view, counts) in views.iter().zip(tally.chunks_exact_mut(stride)) {
                    if placed_in(source, view) {
                        self.count_source(
                            counts, view, home, center, radius, local, 1.0, range, true,
                        );
                    }
                }
            }
        }
    }

    /// Counts one source's copies: the buckets of base bucket `home` that `view`'s rule may place
    /// it in, for a source whose world bounding sphere is at `center` relative to the camera, with
    /// the world radius `radius`, the local radius `local` and the threshold `bias`. `own` is true for a source that carries a bound of its own, as a
    /// batch whose rows move do, and false for one that tests its bucket's sphere. A view with a
    /// frustum counts nothing for a source outside it.
    #[allow(clippy::too_many_arguments)]
    fn count_source(
        &self,
        counts: &mut [u32],
        view: &CopyView,
        home: u32,
        center: [f32; 3],
        radius: f32,
        local: f32,
        bias: f32,
        range: DrawRange,
        own: bool,
    ) {
        // A sphere that covers all of space, and an object whose local radius is 0, have no scale
        // to read here. Its buckets hold the room for every level that it may pick.
        if !(local > 0.0 && radius < UNBOUNDED_RADIUS) {
            self.count_chain(counts, home);
            return;
        }
        let scale = radius / local;
        // The sphere that the culling shader tests: a source's own radius where it carries one,
        // otherwise the bucket's local radius scaled by the source's. A bucket of a mesh's bounds
        // holds the mesh's radius, which a scaled source grows.
        let radius = if own {
            radius
        } else {
            self.buckets[home as usize].radius * scale
        };
        let rule = view.rule;
        let distance = rule.distances(center, radius);
        // A mirror or a far shadow map grows the bounds of a source whose cards thin below the
        // mesh's floor, as the culling shader's frustum test does (see `Survivor.bound` in
        // cull.wgsl). The count tests the same grown bound, so a source just past the sphere's
        // edge still counts toward the bucket that the shader appends it to.
        let bound =
            radius * rule.card_bound_grow(&self.level_links[home as usize], scale, distance, bias);
        let [x, y, z] = center;
        if view
            .frustum
            .is_some_and(|frustum| !frustum.contains_sphere(x, y, z, bound * (1.0 + SLACK) + SLACK))
        {
            return;
        }
        // A source at a switch distance counts toward both levels, and one inside a band toward
        // both levels' fade buckets, so the slices hold whatever the shader picks. The span reads
        // both edges of the slack and every level between the two answers, which a second
        // decision inside the window can pick. A set has at most `MAX_LEVELS` levels and one fade
        // bucket for each, so the span names at most twice that many buckets.
        let mut picked = [u32::MAX; 2 * MAX_LEVELS];
        let mut len = 0;
        {
            let mut keep = |bucket: u32| {
                if picked[..len].contains(&bucket) {
                    return;
                }
                if len < picked.len() {
                    picked[len] = bucket;
                    len += 1;
                } else {
                    // A span longer than a set's buckets still takes room for the copy: the extra
                    // count only enlarges the slice, and never narrows it.
                    counts[bucket as usize] += 1;
                }
            };
            rule.pick_span(
                &self.level_links,
                home,
                scale,
                radius,
                distance.scaled(1.0 - SLACK),
                distance.scaled(1.0 + SLACK),
                bias,
                range,
                self.codes,
                &mut keep,
            );
        }
        for &bucket in &picked[..len] {
            counts[bucket as usize] += 1;
        }
    }

    /// Counts a source toward every bucket of its set, for a source whose level this count cannot
    /// place.
    fn count_chain(&self, counts: &mut [u32], home: u32) {
        let mut bucket = home;
        loop {
            counts[bucket as usize] += 1;
            let link = self.level_links[bucket as usize];
            // A levels debug view's fade link names the level's own bucket, which this counts
            // already.
            if link.fade != NO_LINK && link.fade != bucket {
                counts[link.fade as usize] += 1;
            }
            if link.next == NO_LINK {
                return;
            }
            bucket = link.next;
        }
    }

    /// The centre that the culling shader tests for one source of a scene slot: its bucket's local
    /// sphere centre placed by the source's matrix, moved by its cell's offset from the camera. The
    /// shader reads the same centre, so a bucket whose sphere is not the source's own, as one that
    /// a crowd shares or a skinned object's pose moves, still counts where it draws.
    fn bucket_center(
        bucket: &Bucket,
        matrices: &[f32],
        slots: &[u32],
        offsets: &[[f32; 4]],
        source: usize,
    ) -> [f32; 3] {
        let offset = offsets
            .get(slots[source] as usize)
            .copied()
            .unwrap_or([0.0; 4]);
        let matrix = &matrices[source * MATRIX_FLOATS..][..MATRIX_FLOATS];
        let [x, y, z] = bucket.center;
        [
            matrix[0] * x + matrix[1] * y + matrix[2] * z + matrix[3] + offset[0],
            matrix[4] * x + matrix[5] * y + matrix[6] * z + matrix[7] + offset[1],
            matrix[8] * x + matrix[9] * y + matrix[10] * z + matrix[11] + offset[2],
        ]
    }

    /// Places each bucket's slice of a view's copies: the buckets without levels first, in their
    /// order, then the buckets of the level sets, so a count that moves resizes the slices of
    /// those sets alone. Marks the records of the buckets whose slice moved for the frame's one
    /// table upload.
    fn place_slices(&mut self, fits: &[u32]) {
        let Layout { buckets, marks, .. } = self;
        let (mut copied, mut indexed) = (0u32, 0u32);
        for level in [false, true] {
            for (index, bucket) in buckets.iter_mut().enumerate() {
                if (marks[index] != 0) != level {
                    continue;
                }
                let capacity = if level { fits[index] } else { bucket.capacity };
                bucket.capacity = capacity;
                let total = if bucket.indexed {
                    &mut indexed
                } else {
                    &mut copied
                };
                bucket.base = *total;
                *total = total.saturating_add(capacity);
            }
        }
        self.copied = copied;
        self.indexed = indexed;
        // A view's index entries follow its copies, so their bases count entries from the
        // buffer's start.
        let copied = self.copied;
        for (index, bucket) in self.buckets.iter_mut().enumerate() {
            if bucket.indexed {
                bucket.base += copied * INDEX_ENTRIES_PER_COPY;
            }
            self.bucket_records[index * BUCKET_WORDS as usize] = bucket.base;
            self.bucket_records[index * BUCKET_WORDS as usize + BUCKET_CAPACITY_WORD] =
                bucket.capacity;
            // A tree's record names its one copy's place in the view's compacted instances, which
            // the cluster pass reads, so it follows its bucket's slice. The plain buckets come
            // before the levels' here, unlike in the build's order, so a plain bucket moves too.
            if let Some(tree) = bucket.cluster {
                self.clusters[tree as usize].slot = bucket.base;
            }
        }
        self.place_tables();
        // The table goes up whole: every bucket's slice is this frame's, and the culling shader
        // reads the table before it places a copy.
        self.mark_records(0..self.buckets.len() as u32);
    }
}

#[cfg(test)]
mod tests {
    use null3d_core::levels::{
        CARD_GROW, Card, DrawRange, LevelLink, LevelRule, NO_LINK, Picked, Switch,
    };

    use super::*;
    use crate::gpu_driven::layout::{Bucket, COUNTED};

    /// Both shaders read the bucket records as an array, so a structure of another length reads
    /// every record after the first at the wrong place.
    #[test]
    fn each_shader_reads_a_bucket_record_at_its_stride() {
        let words = |text: &str, name: &str| {
            let start = text
                .find(&format!("struct {name} {{"))
                .expect("the structure");
            let body = &text[start..text[start..].find("\n}").unwrap() + start];
            body.lines()
                .skip(1)
                .filter(|line| !line.trim_start().starts_with("//") && line.contains(':'))
                .count() as u32
        };
        let cull = include_str!("../../../null3d-shaders/wgsl/cull.wgsl");
        let mesh = include_str!("../../../null3d-shaders/wgsl/lib/mesh.wgsl");
        assert_eq!(words(cull, "Bucket"), BUCKET_WORDS);
        assert_eq!(words(mesh, "InstanceBucket"), BUCKET_WORDS);
    }

    #[test]
    fn a_level_slice_keeps_spare_room_past_its_count() {
        assert_eq!(with_spare_room(1), 1);
        assert_eq!(with_spare_room(1000), 1125);
    }

    /// A batch row whose vertex shader carries it across a long lane must count its copies by the
    /// batch's own bound, as the culling shader picks them. The row is 20 m from the camera, and
    /// the bucket's 0.9 m sphere puts its nearest point 19.1 m out, past a level's 5 m switch,
    /// while the row's own 2600 m bound reaches the camera and keeps the base level.
    #[test]
    fn a_batch_row_counts_by_its_own_bound() {
        let mut layout = Layout::default();
        layout.level_links = vec![
            LevelLink {
                value: 0.0,
                switch: Switch::Error,
                next: 1,
                fade: NO_LINK,
                ..LevelLink::NONE
            },
            LevelLink {
                value: 0.01,
                switch: Switch::Error,
                next: NO_LINK,
                fade: NO_LINK,
                ..LevelLink::NONE
            },
        ];
        layout.buckets = vec![
            Bucket {
                radius: 0.9,
                ..Bucket::default()
            },
            Bucket {
                radius: 0.9,
                ..Bucket::default()
            },
        ];
        let view = CopyView {
            id: ViewId::CAMERA,
            layers: u32::MAX,
            rule: LevelRule::new(1000.0, 1.0, false, 1.0, 0.0),
            camera: CellPosition::default(),
            frustum: None,
        };
        let count = |own: bool| {
            let mut counts = [0u32; 2];
            layout.count_source(
                &mut counts,
                &view,
                0,
                [0.0, 0.0, 20.0],
                2600.0,
                2600.0,
                1.0,
                DrawRange::NONE,
                own,
            );
            counts
        };
        assert_eq!(
            count(true),
            [1, 0],
            "a row with its own bound keeps its base level"
        );
        assert_eq!(
            count(false),
            [0, 1],
            "the bucket's sphere alone would move the row to the coarser level"
        );
    }

    /// The culling shader tests a bucket's own sphere around each source's matrix, not the sphere
    /// that the source's pose gives it: a skinned or morphed object's pose moves its sphere inside
    /// the bucket's, and a bucket of a crowd holds one sphere for every object. The count must read
    /// the bucket's sphere too, or it names the level that the object's own sphere picks while the
    /// shader appends to the level that the bucket's sphere picks, whose slice has no room.
    #[test]
    fn a_source_of_a_shared_bucket_counts_by_the_buckets_sphere() {
        use null3d_core::handle::Handle;
        use null3d_core::instances::BatchTable;
        use null3d_core::jobs::JobSystem;
        use null3d_core::scene::{Command, SceneStorage, flags};

        let mut scene = SceneStorage::with_capacity(8);
        let mut commands = Vec::new();
        let mut objects = Vec::new();
        for _ in 0..2 {
            let object = scene.reserve().unwrap();
            commands.push(Command::create(object, Handle::NONE, 1, flags::VISIBLE));
            commands.push(Command::set_draw_range(object, 0.0, f32::INFINITY));
            objects.push(object);
        }
        scene.apply_commands(&commands, 1).unwrap();
        let mut slots = Vec::new();
        for &object in &objects {
            scene.set_position(object, [0.0, 0.0, 12.0]).unwrap();
            slots.push(scene.resolve(object).unwrap());
        }
        // Each pose's own sphere sits 0.4 m ahead of the bucket's shared centre.
        for &slot in &slots {
            scene.set_local_sphere(slot, [0.0, 0.0, 0.4], 1.0);
        }
        scene.update_transforms(&JobSystem::new(0));

        let mut layout = Layout::default();
        layout.level_links = vec![
            LevelLink {
                value: 0.0,
                switch: Switch::Distance,
                next: 1,
                fade: NO_LINK,
                ..LevelLink::NONE
            },
            LevelLink {
                value: 11.0,
                switch: Switch::Distance,
                next: NO_LINK,
                fade: NO_LINK,
                ..LevelLink::NONE
            },
        ];
        layout.buckets = vec![
            Bucket {
                radius: 1.0,
                center: [0.0, 0.0, -0.6],
                ..Bucket::default()
            },
            Bucket {
                radius: 1.0,
                ..Bucket::default()
            },
        ];
        layout.marks = vec![COUNTED, COUNTED];
        layout.level_buckets = vec![0, 1];
        layout.cull_buckets = vec![0; slots.len() + 1];
        layout.scene_rows = slots.len() as u32 + 1;
        let view = CopyView {
            id: ViewId::CAMERA,
            layers: u32::MAX,
            rule: LevelRule::new(1000.0, 1.0, false, 1.0, 0.0),
            camera: CellPosition::default(),
            frustum: None,
        };
        // The bucket's sphere puts each source's nearest point at 10.4 m, short of the 11 m
        // switch, so the shader appends both copies to the base level's bucket. The pose's own
        // sphere puts it at 11.4 m, past the switch.
        let mut counts = [0u32; 2];
        layout.count_sources(
            &scene,
            &BatchTable::with_capacity(1),
            std::slice::from_ref(&view),
            scene.parity(),
            &[[0.0f32; 4]; 4],
            &slots,
            &mut counts,
            2,
        );
        assert_eq!(
            counts[0], 2,
            "the count leaves out the level that the shader appends to"
        );
    }

    /// The count samples the slack window's two ends. Two switches inside that window leave the
    /// shader on the level between them, which neither end names, so the count must hold it too.
    /// Level 1 switches in at 10 m and level 2 at 10.01 m, a tenth of a per cent apart, inside the
    /// window's fifth of a per cent each side. A source whose nearest point lies at 10.005 m draws
    /// level 1: its near end names the base level and its far end the coarsest.
    #[test]
    fn a_source_between_two_switches_counts_the_level_it_draws() {
        let mut layout = Layout::default();
        layout.level_links = vec![
            LevelLink {
                value: 0.0,
                switch: Switch::Distance,
                next: 1,
                fade: NO_LINK,
                ..LevelLink::NONE
            },
            LevelLink {
                value: 10.0,
                switch: Switch::Distance,
                next: 2,
                fade: NO_LINK,
                ..LevelLink::NONE
            },
            LevelLink {
                value: 10.01,
                switch: Switch::Distance,
                next: NO_LINK,
                fade: NO_LINK,
                ..LevelLink::NONE
            },
        ];
        layout.buckets = (0..3)
            .map(|_| Bucket {
                radius: 1.0,
                ..Bucket::default()
            })
            .collect();
        let view = CopyView {
            id: ViewId::CAMERA,
            layers: u32::MAX,
            rule: LevelRule::new(1000.0, 1.0, false, 1.0, 0.0),
            camera: CellPosition::default(),
            frustum: None,
        };
        assert_eq!(
            view.rule.pick(
                &layout.level_links,
                0,
                1.0,
                1.0,
                10.005,
                1.0,
                DrawRange::NONE
            ),
            Picked::One(1),
            "the shader draws the level between the two switches",
        );
        let mut counts = [0u32; 3];
        // The source's sphere of radius 1 puts its nearest point at 10.005 m.
        layout.count_source(
            &mut counts,
            &view,
            0,
            [0.0, 0.0, 11.005],
            1.0,
            1.0,
            1.0,
            DrawRange::NONE,
            false,
        );
        assert_eq!(
            counts,
            [1, 1, 1],
            "the count leaves out the level that the shader draws"
        );
    }

    /// A switch's fade band ends at 10.8 m, and the draw range's fade starts at
    /// 11.68/1.08 = 10.8148 m, both inside the 0.2 per cent slack window around 10.8074 m. Between
    /// the two edges the source draws level 1 whole, while both ends of the window name only fade
    /// buckets, so the level's own bucket must hold the copy.
    #[test]
    fn a_source_between_a_fade_end_and_a_range_fade_counts_the_level_it_draws() {
        let mut layout = Layout::default();
        layout.level_links = vec![
            LevelLink {
                value: 0.0,
                switch: Switch::Distance,
                next: 1,
                fade: 2,
                ..LevelLink::NONE
            },
            LevelLink {
                value: 10.0,
                switch: Switch::Distance,
                next: NO_LINK,
                fade: 3,
                ..LevelLink::NONE
            },
            LevelLink {
                value: 0.0,
                switch: Switch::Error,
                next: NO_LINK,
                fade: NO_LINK,
                ..LevelLink::NONE
            },
            LevelLink {
                value: 0.0,
                switch: Switch::Error,
                next: NO_LINK,
                fade: NO_LINK,
                ..LevelLink::NONE
            },
        ];
        layout.buckets = (0..4)
            .map(|_| Bucket {
                radius: 1.0,
                ..Bucket::default()
            })
            .collect();
        let view = CopyView {
            id: ViewId::CAMERA,
            layers: u32::MAX,
            rule: LevelRule::new(1000.0, 1.0, false, 1.0, 0.08),
            camera: CellPosition::default(),
            frustum: None,
        };
        let range = DrawRange::new(0.0, 11.68);
        assert_eq!(
            view.rule
                .pick(&layout.level_links, 0, 1.0, 1.0, 10.8074, 1.0, range),
            Picked::One(1),
            "the shader draws level 1 whole between the two edges",
        );
        let mut counts = [0u32; 4];
        // The source's sphere of radius 1 puts its nearest point at 10.8074 m.
        layout.count_source(
            &mut counts,
            &view,
            0,
            [0.0, 0.0, 11.8074],
            1.0,
            1.0,
            1.0,
            range,
            false,
        );
        assert_eq!(
            counts[1], 1,
            "the count leaves out the level that the shader draws"
        );
    }

    /// A mirror, and a far shadow cascade, grows the bounds of a source whose cards thin below the
    /// mesh's floor, by the share its own keep asks for, and its frustum test reads the grown
    /// bounds. A source that lies just past its sphere's edge in the frustum therefore still
    /// appends a copy, so the count must place it in a bucket too.
    #[test]
    fn a_mirror_counts_a_source_whose_thinned_cards_grow_its_frustum_bound() {
        let mut layout = Layout::default();
        layout.level_links = vec![LevelLink {
            value: 0.0,
            switch: Switch::Error,
            next: NO_LINK,
            fade: NO_LINK,
            card: Card {
                size: 1.0,
                floor: 0.0625,
                width_floor: 0.01,
            },
            ..LevelLink::NONE
        }];
        layout.buckets = vec![Bucket {
            radius: 1.0,
            ..Bucket::default()
        }];
        // A mirror keeps fewer cards than the mesh's floor by its own pixels and the crown's width.
        let rule = LevelRule::new(1000.0, 1.0, false, 1.0, 0.0)
            .with_cards(1000.0, 1000.0)
            .at_share(1.0)
            .below_floor();
        let center = [0.0, 0.0, 100.0];
        let distance = rule.distances(center, 1.0);
        let keep = rule.keep_share(&layout.level_links[0].card, 1.0, distance, 1.0);
        assert!(
            keep < CARD_GROW * CARD_GROW * layout.level_links[0].card.floor,
            "the cards thin below the mesh's floor, so the shader grows the bounds: keep {keep}"
        );
        // A frustum whose one limiting plane lies 1.02 m past the sphere's centre along z: the
        // sphere's own edge falls short of it, its grown edge reaches past it.
        let frustum = Frustum::from_planes([
            [0.0, 0.0, 1.0, -(100.0 + 1.02)],
            [0.0, 0.0, 1.0, 1.0e6],
            [0.0, 0.0, 1.0, 1.0e6],
            [0.0, 0.0, 1.0, 1.0e6],
            [0.0, 0.0, 1.0, 1.0e6],
            [0.0, 0.0, 1.0, 1.0e6],
        ]);
        let view = CopyView {
            id: ViewId::from_index(1),
            layers: u32::MAX,
            rule,
            camera: CellPosition::default(),
            frustum: Some(frustum),
        };
        let mut counts = [0u32; 1];
        layout.count_source(
            &mut counts,
            &view,
            0,
            center,
            1.0,
            1.0,
            1.0,
            DrawRange::NONE,
            false,
        );
        assert_eq!(
            counts[0], 1,
            "the count leaves out the copy that the shader's grown bound keeps"
        );
    }

    /// A bucket whose own level switches by its cards holds no more than its share of them
    /// (`card_share`), as the culling shader's `keep_share` clamps it. The grown bound reads that
    /// clamped share too: a source held back to a coarser share than the floor grows further, and
    /// the count must keep it when its bound reaches past its sphere.
    #[test]
    fn a_mirror_counts_a_cards_switch_source_by_its_share_of_the_cards() {
        let mut layout = Layout::default();
        layout.level_links = vec![LevelLink {
            value: 5.5,
            switch: Switch::Cards,
            next: NO_LINK,
            fade: NO_LINK,
            card: Card {
                size: 1.0,
                floor: 0.0625,
                width_floor: 0.01,
            },
            ..LevelLink::NONE
        }];
        layout.buckets = vec![Bucket {
            radius: 1.0,
            ..Bucket::default()
        }];
        let rule = LevelRule::new(1000.0, 1.0, false, 1.0, 0.0)
            .with_cards(1000.0, 1000.0)
            .at_share(1.0)
            .below_floor();
        let center = [0.0, 0.0, 100.0];
        let distance = rule.distances(center, 1.0);
        let link = &layout.level_links[0];
        let raw = rule.keep_share(&link.card, 1.0, distance, 1.0);
        let share = link.card_share();
        assert!(
            share < raw,
            "the level's share of the cards clamps the keep: share {share}, raw {raw}"
        );
        // Its unclamped bound falls short of the plane, and its clamped bound reaches past it.
        assert!(CARD_GROW * (link.card.floor / raw).sqrt() < 1.14);
        assert!(rule.card_bound_grow(link, 1.0, distance, 1.0) > 1.15);
        let frustum = Frustum::from_planes([
            [0.0, 0.0, 1.0, -(100.0 + 1.15)],
            [0.0, 0.0, 1.0, 1.0e6],
            [0.0, 0.0, 1.0, 1.0e6],
            [0.0, 0.0, 1.0, 1.0e6],
            [0.0, 0.0, 1.0, 1.0e6],
            [0.0, 0.0, 1.0, 1.0e6],
        ]);
        let view = CopyView {
            id: ViewId::from_index(1),
            layers: u32::MAX,
            rule,
            camera: CellPosition::default(),
            frustum: Some(frustum),
        };
        let mut counts = [0u32; 1];
        layout.count_source(
            &mut counts,
            &view,
            0,
            center,
            1.0,
            1.0,
            1.0,
            DrawRange::NONE,
            false,
        );
        assert_eq!(
            counts[0], 1,
            "the count leaves out the copy that the shader's clamped bound keeps"
        );
    }
}
