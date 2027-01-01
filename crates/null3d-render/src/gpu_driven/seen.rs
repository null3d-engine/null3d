//! Which buckets each view can see, so the bundles that a view replays hold no draw of a bucket
//! that lies outside it.
//!
//! The culling shader finds each draw's instance count on the GPU, after the CPU has recorded and
//! sent the draw. A town of many meshes then sends thousands of draws of no instance: every mesh
//! is a draw in every view, and most of them lie behind the camera or outside a cascade.
//!
//! The CPU tests the sources of small buckets against the frustum that the culling shader reads in
//! the same frame, with the same spheres and a little room at the edge, as the count of the
//! levels' copies does (see [`super::copies`]). So a bucket that the shader places a copy in is
//! always seen, also in the frame of a camera cut. Occlusion is the GPU's alone, and may still
//! leave a seen bucket empty. A feature-instance bucket, and a bucket that more than [`MOST_TESTED`]
//! sources draw whose copies the frame does not count, is seen in every view: one of so many most
//! often is, and the test of them all would cost more than the draw. A bucket of a level set whose
//! copies the frame counts is seen where that count places a copy.
//!
//! A view's bundles are recorded again when the buckets that it sees change.

use null3d_core::instances::BatchTable;
use null3d_core::levels::NO_LINK;
use null3d_core::memory::{MemoryUse, vec_bytes};
use null3d_core::scene::SceneStorage;

use super::copies::{CopyView, tally_stride};
use super::layout::{COUNTED, Layout};
use crate::frame::{CellOffsets, HIDDEN};
use crate::view::ViewId;

/// The most sources of a bucket that the CPU tests against each view.
pub(super) const MOST_TESTED: u32 = 64;

/// The bits of one word of a set of buckets.
const BITS: usize = u64::BITS as usize;

/// A set of buckets, a bit for each.
#[derive(Clone, Debug, Default, PartialEq)]
struct BucketSet(Vec<u64>);

impl BucketSet {
    /// Empties the set and gives it room for `buckets` buckets.
    fn clear(&mut self, buckets: usize) {
        self.0.clear();
        self.0.resize(buckets.div_ceil(BITS), 0);
    }

    fn insert(&mut self, bucket: u32) {
        self.0[bucket as usize / BITS] |= 1 << (bucket as usize % BITS);
    }

    fn holds(&self, bucket: usize) -> bool {
        self.0
            .get(bucket / BITS)
            .is_some_and(|word| word >> (bucket % BITS) & 1 != 0)
    }
}

/// What one view sees of a layout's buckets.
#[derive(Debug, Default)]
struct ViewSeen {
    /// The buckets that the view sees in this frame, once `counted`.
    now: BucketSet,
    counted: bool,
    /// The buckets that the view's bundles hold, or every bucket while `whole`.
    held: BucketSet,
    whole: bool,
}

/// What every view sees of a layout's buckets.
#[derive(Debug, Default)]
pub(super) struct Seen {
    /// The sources that the frame tests one by one, in ascending order.
    tested: Vec<u32>,
    /// The buckets that every view sees.
    always: BucketSet,
    /// Each view's buckets, by the view's index.
    views: Vec<ViewSeen>,
    /// Working space of a build: the sources of each home bucket.
    sources: Vec<u32>,
}

impl Seen {
    pub(super) fn memory_use(&self) -> MemoryUse {
        let mut use_ = vec_bytes(&self.tested);
        use_.add(vec_bytes(&self.always.0));
        use_.add(vec_bytes(&self.sources));
        use_.add(vec_bytes(&self.views));
        for view in &self.views {
            use_.add(vec_bytes(&view.now.0));
            use_.add(vec_bytes(&view.held.0));
        }
        use_
    }

    /// Notes that `view`, which this frame counts, sees `bucket`. Does nothing for a layout whose
    /// views count nothing.
    pub(super) fn see(&mut self, view: ViewId, bucket: u32) {
        if let Some(seen) = self.views.get_mut(view.index()) {
            seen.now.insert(bucket);
        }
    }

    /// Forgets which views the last frame counted.
    pub(super) fn forget_counts(&mut self) {
        for view in &mut self.views {
            view.counted = false;
        }
    }

    /// True when the bundles of `view` hold the draws of `bucket`: every bucket's until a frame
    /// has counted what the view sees.
    pub(super) fn holds(&self, view: ViewId, bucket: usize) -> bool {
        self.views
            .get(view.index())
            .is_none_or(|seen| seen.whole || seen.held.holds(bucket))
    }

    /// Takes what this frame counted for `view` as what its bundles hold, and returns true when
    /// that changed, so the caller records them again. A view that this frame did not count holds
    /// every bucket.
    pub(super) fn settle(&mut self, view: ViewId) -> bool {
        let index = view.index();
        if self.views.len() <= index {
            // A view that never counted already holds every bucket.
            return false;
        }
        let seen = &mut self.views[index];
        if !seen.counted {
            return !std::mem::replace(&mut seen.whole, true);
        }
        let changed = seen.whole || seen.now != seen.held;
        if changed {
            std::mem::swap(&mut seen.now, &mut seen.held);
            seen.whole = false;
        }
        changed
    }
}

impl Layout {
    /// Sorts the buckets into those whose sources the frames test and those that every view sees.
    /// Runs when the layout is built. The sources of the level sets whose copies the frames count
    /// are left to that count, which notes each bucket it places a copy in. The other buckets of
    /// more than [`MOST_TESTED`] sources, and the feature-instance buckets, stay in every view.
    pub(super) fn note_tested_sources(&mut self) {
        let buckets = self.buckets.len();
        let mut seen = std::mem::take(&mut self.seen);
        seen.tested.clear();
        seen.always.clear(buckets);
        seen.sources.clear();
        seen.sources.resize(buckets, 0);
        self.each_home(|_, home| seen.sources[home as usize] += 1);
        for bucket in 0..buckets as u32 {
            let b = bucket as usize;
            if self.buckets[b].feature != 0 {
                seen.always.insert(bucket);
            }
            if seen.sources[b] <= MOST_TESTED || self.marks[b] == COUNTED {
                continue;
            }
            let mut level = bucket;
            loop {
                seen.always.insert(level);
                let link = self.level_links[level as usize];
                if link.fade != NO_LINK {
                    seen.always.insert(link.fade);
                }
                if link.next == NO_LINK {
                    break;
                }
                level = link.next;
            }
        }
        let (tested, counts) = (&mut seen.tested, &seen.sources);
        self.each_home(|source, home| {
            if counts[home as usize] <= MOST_TESTED && self.marks[home as usize] != COUNTED {
                tested.push(source);
            }
        });
        self.seen = seen;
    }

    /// Calls `visit` with each source that has a home bucket, in ascending order, shown or hidden,
    /// and that bucket. A batch whose rows draw from buckets of their own gives each row's bucket.
    fn each_home(&self, mut visit: impl FnMut(u32, u32)) {
        for source in 0..self.scene_rows {
            let home = self.home_buckets[source as usize];
            if home != HIDDEN {
                visit(source, home);
            }
        }
        for (index, &(_, base)) in self.batch_bases.iter().enumerate() {
            let home = self.batch_bucket(index);
            if home == HIDDEN {
                continue;
            }
            let end = self
                .batch_bases
                .get(index + 1)
                .map_or(self.sources, |&(_, next)| next);
            if home == null3d_core::culling::BY_ROW {
                for source in base..end {
                    let bucket = self.cull_buckets[source as usize];
                    if bucket != null3d_core::culling::NO_BUCKET {
                        visit(source, bucket);
                    }
                }
            } else {
                for source in base..end {
                    visit(source, home);
                }
            }
        }
    }

    /// Starts the frame's count of what `views` see: each sees what every view sees.
    pub(super) fn begin_seen(&mut self, views: &[CopyView]) {
        let buckets = self.buckets.len();
        let Some(most) = views.iter().map(|view| view.id.index()).max() else {
            return;
        };
        let seen = &mut self.seen;
        if seen.views.len() <= most {
            seen.views.resize_with(most + 1, || ViewSeen {
                whole: true,
                ..ViewSeen::default()
            });
        }
        for view in views {
            let of_view = &mut seen.views[view.id.index()];
            of_view.now.0.clear();
            of_view.now.0.extend_from_slice(&seen.always.0);
            of_view.now.0.resize(buckets.div_ceil(BITS), 0);
            of_view.counted = true;
        }
    }

    /// Tests the sources of the small buckets against each of `views`, and gives each piece's
    /// bucket the state of the bucket that it is a piece of. Runs after the count of the levels'
    /// copies, which notes the buckets of the sets that it counts.
    pub(super) fn see_sources(
        &mut self,
        scene: &SceneStorage,
        batches: &BatchTable,
        views: &[CopyView],
        parity: usize,
        offsets: &mut CellOffsets,
    ) {
        let mut seen = std::mem::take(&mut self.seen);
        let mut counts = std::mem::take(&mut self.copy_tallies);
        let stride = tally_stride(self.buckets.len());
        let shares = views.chunk_by(|a, b| a.camera == b.camera);
        for shared in shares.filter(|_| !seen.tested.is_empty()) {
            offsets.update(scene, &shared[0].camera);
            counts.clear();
            counts.resize(stride * shared.len(), 0);
            let (cells, tested) = (offsets.as_slice(), &seen.tested);
            self.count_sources(
                scene,
                batches,
                shared,
                parity,
                cells,
                tested,
                &mut counts,
                stride,
            );
            for (view, counts) in shared.iter().zip(counts.chunks_exact(stride)) {
                let now = &mut seen.views[view.id.index()].now;
                for (bucket, _) in (0..).zip(counts).filter(|&(_, &count)| count > 0) {
                    now.insert(bucket);
                }
            }
        }
        self.copy_tallies = counts;
        for view in views {
            let now = &mut seen.views[view.id.index()].now;
            for &(parent, _) in &self.piece_parents {
                if let (true, Some((first, count))) = (
                    now.holds(parent as usize),
                    self.buckets[parent as usize].pieces,
                ) {
                    (first..first + count).for_each(|piece| now.insert(piece));
                }
            }
        }
        self.seen = seen;
    }
}
