//! The scene's top level: one tree over static objects and one over dynamic objects, kept in step
//! with [`SceneStorage`] and the instance batches of a [`BatchTable`].
//!
//! # Items
//!
//! Each scene object with a mesh is one item, whose id is its slot. Each active row of an
//! instance batch is one item too, whose id counts on from the last slot: the rows of each batch
//! take a run of ids, in the order of the batches' ids. [`SceneBvh::source`] turns an id back
//! into a slot or a batch row. Rows of a static batch join the static tree, and rows of a
//! dynamic batch the dynamic tree. A batch's rows are the ones its last update wrote: its active
//! rows then.
//!
//! An item's box is its mesh's own box (see [`super::mesh::MeshBvh::bounds`]) moved by the
//! item's world matrix, widened a little (see [`Aabb::transformed`]). That box holds every
//! triangle that the item draws, so a query that tests the triangles finds every hit. It is
//! also tighter than the box around the bounding sphere, and it holds the mesh even when a
//! sketch gives the object smaller bounds of its own. A hidden object has an empty box, which
//! no query meets.
//!
//! # Layers
//!
//! A batch of plants can hold far more rows than the rest of the scene has items, on layers that
//! no query tests. So a caller can name the layers that its queries test
//! ([`SceneBvh::want_layers`]), and the trees then leave out the rows of the batches on other
//! layers, with their memory and their builds. The named layers only grow. A layer that is named
//! later, or a batch that moves to a named layer, lists the items again at the next sync.
//!
//! # Rows that are not meshes
//!
//! The rows of sprite, point and line batches pack their own values into their matrices (see
//! [`super::rows`]), so their boxes come from those values: a sprite's sphere, as culling takes
//! it, or a segment's box grown by half a width in world units. A sprite or a line sized in
//! pixels of the screen has no size in the world, so its box holds only its anchor or its center
//! line, and a query grows every box by its [`Reach`] instead (see [`SceneBvh::reach`]). The
//! trees keep the largest size in pixels of each such batch for it.
//!
//! # Syncs
//!
//! [`SceneBvh::sync`] brings both trees up to date with the scene's last world output, and only
//! does the work that the changes since the last sync need:
//!
//! | Since the last sync | Static tree | Dynamic tree |
//! | --- | --- | --- |
//! | Nothing | kept | kept |
//! | A new frame or transform update | kept | rebuilt |
//! | Static objects moved within their cells, or were shown or hidden | refitted | rebuilt |
//! | A mesh's geometry changed, and its items kept their cells | refitted | rebuilt |
//! | Rows of a static batch were updated, and kept their cells | refitted | rebuilt |
//! | An object was created, destroyed or hidden by taking no mesh, or a static object changed cell | refitted | rebuilt |
//! | A static row changed cell | rebuilt | rebuilt |
//! | An object changed between static and dynamic, or more objects came than the trees carry beside the listing | rebuilt | rebuilt |
//! | A batch's active rows fell, or rose to no more than the trees hold for it | refitted | rebuilt |
//! | A batch was created or destroyed, its active rows rose past what the trees hold for it, or its place on the wanted layers changed | rebuilt | rebuilt |
//!
//! The engine calls it only before a query, so a frame without queries costs nothing. After the
//! first sync of a scene, a sync allocates nothing until the scene holds more items than it
//! ever did, except for the copy of the boxes that a background build of the static tree takes.
//!
//! # Background builds
//!
//! The SAH build gives the tree that queries walk fastest, and over a large static tree it takes
//! a frame's time or more. A rebuild of a static tree of more than [`SAH_ON_FRAME_ITEMS`] items
//! with job workers therefore makes a Morton tree of the same items, in a tenth of that time, and
//! a job worker makes the SAH tree from a copy of the items' boxes between frames. The sync that
//! finds it finished takes it, when no rebuild came since, and refits it when a box changed after
//! the copy. Both trees hold every item with its own box, so a query finds the same hits with
//! either; only the time that it takes differs.

use std::cell::UnsafeCell;
use std::collections::TryReserveError;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use super::rows::RowQuery;
use super::top::{SahJob, TopTree, WorldRay};
use super::{Aabb, Ray, Reach, comes_first};
use crate::CoreError;
use crate::bitset::Bitset;
use crate::handle::Handle;
use crate::instances::{BatchTable, InstanceBatch};
use crate::jobs::{BackgroundTask, JobSystem, WorkerId};
use crate::scene::{SceneStorage, flags};

/// The mesh id of an object without a mesh, which queries never find.
pub const NO_MESH: u32 = 0;

/// The most sources created since the trees were listed, or moved out of the static tree, that
/// the trees carry past the listing a change would make. A few, such as an object created, join
/// the moving tree, where a query tests them anyway; more than this asks for the listing.
const MAX_PENDING: u32 = 512;

/// The slot of a moving tree item whose source went, which no sync refreshes.
const GONE: u32 = u32::MAX;

/// The most static items whose tree a rebuild makes with the SAH build in the frame: a few
/// milliseconds' build on the job workers. Larger static trees are built away from the frame (see
/// the module documentation).
pub const SAH_ON_FRAME_ITEMS: u32 = 16_384;

/// A SAH build of the static tree that a job worker runs between frames.
///
/// The job passes from thread to thread with no lock, so the thread that syncs never waits: the
/// worker alone touches it until it sets `done`, with release order, and the syncing thread
/// touches it only after it reads `done` set, with acquire order.
#[derive(Debug)]
struct Refining {
    /// The listing of the static tree that the build is for: see `SceneBvh::listing`.
    listing: u64,
    /// The address of the job system that queued the build, whose loops the build runs inline.
    jobs: usize,
    job: UnsafeCell<Option<SahJob>>,
    /// Set once the build has run.
    done: AtomicBool,
}

// SAFETY: `done` orders every access to `job`, as the type's note says, so no two threads touch
// it at once.
unsafe impl Sync for Refining {}

impl Refining {
    /// The finished job, once the worker has run it. Never waits.
    fn take(&self) -> Option<SahJob> {
        if !self.done.load(Ordering::Acquire) {
            return None;
        }
        // SAFETY: the worker set `done` after its last access, so the job is this thread's now.
        unsafe { (*self.job.get()).take() }
    }
}

/// The background task of a [`Refining`]: its argument is the address of the build's `Arc`,
/// which the task takes over.
fn run_refining(arg: u64, _: WorkerId) {
    // SAFETY: `SceneBvh::refine` made the address with `Arc::into_raw` for this one task.
    let refining = unsafe { Arc::from_raw(arg as usize as *const Refining) };
    // SAFETY: a job worker of the system that queued the task runs it, so the system lives while
    // the task runs.
    let jobs = unsafe { &*(refining.jobs as *const JobSystem) };
    // SAFETY: until `done` is set, only this task touches the job (see `Refining`).
    if let Some(job) = unsafe { (*refining.job.get()).as_mut() } {
        job.run(jobs);
    }
    refining.done.store(true, Ordering::Release);
}

/// What an item of the trees is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    /// The scene object in this slot.
    Object(u32),
    /// A row of an instance batch.
    Row {
        /// The batch's id.
        batch: Handle,
        /// The row.
        row: u32,
    },
}

/// The rows of one instance batch that the trees hold.
#[derive(Clone, Copy, Debug, PartialEq)]
struct BatchRows {
    batch: Handle,
    /// The item id of row 0.
    first: u32,
    /// The number of rows that the trees hold: the most active rows of an update since the
    /// listing. Rows past the active ones have empty boxes, so a batch whose active rows fall
    /// and rise again costs a refit, not a listing.
    rows: u32,
    /// The active rows of the batch's last update that the trees took.
    active: u32,
    dynamic: bool,
    /// The index of row 0 among its tree's items.
    item: u32,
    /// The batch's last update frame, and its version then.
    frame: u32,
    version: u32,
    /// The largest reach of a row around its anchor or center line in CSS pixels, for a batch
    /// sized in pixels of the screen; 0 for any other.
    screen_reach: f32,
}

/// The rows of `batch` that its last update wrote, or `None` before its first update and for a batch
/// on none of `layers`.
fn rows_of(batch: &InstanceBatch, layers: Option<u32>) -> Option<u32> {
    let frame = batch.frame();
    let wanted = layers.is_none_or(|layers| batch.layers() & layers != 0);
    (frame != 0 && wanted).then(|| batch.frame_active_count((frame & 1) as usize))
}

/// How the trees bound the rows of one batch.
#[derive(Clone, Copy, Debug)]
enum RowBounds {
    /// Rows that place a mesh, whose box in its own space this is.
    Mesh(Aabb),
    /// Sprites sized in world units: the sphere around each, as culling takes it.
    Sphere,
    /// Sprites sized in pixels: their anchors. A query's reach holds the rest.
    Anchor,
    /// Line segments: the box around each, grown by half a width in world units, or by 0 for a
    /// width in pixels.
    Segment(f32),
    /// Rows that draw nothing: segments of no width.
    Nothing,
}

impl RowBounds {
    /// How the trees bound the rows of `batch`, whose mesh's box `mesh_bounds` gives.
    fn of(batch: &InstanceBatch, mesh_bounds: &dyn Fn(u32) -> Aabb) -> RowBounds {
        if let Some(look) = batch.sprite_look() {
            return if look.screen_size {
                RowBounds::Anchor
            } else {
                RowBounds::Sphere
            };
        }
        match batch.line_look() {
            Some(look) if look.width == 0.0 => RowBounds::Nothing,
            Some(look) => RowBounds::Segment(if look.world_units {
                0.5 * look.width
            } else {
                0.0
            }),
            None => RowBounds::Mesh(mesh_bounds(batch.mesh())),
        }
    }

    /// The box of a row with world radius `radius` and world matrix `m`, or the empty box for a
    /// hidden row, whose radius is negative. It stays out of line: the syncs call it from several
    /// places, and a call costs little beside the box's arithmetic.
    #[inline(never)]
    fn of_row(&self, radius: f32, m: &crate::math::Affine) -> Aabb {
        if radius.is_nan() || radius < 0.0 {
            return Aabb::EMPTY;
        }
        let at = [m[3], m[7], m[11]];
        match *self {
            RowBounds::Mesh(mesh) => mesh.transformed(m),
            RowBounds::Sphere => Aabb::of_sphere(at, radius).widened(),
            RowBounds::Anchor => Aabb { min: at, max: at }.widened(),
            RowBounds::Segment(grow) => {
                let reach: [f32; 3] = std::array::from_fn(|k| m[k * 4].abs() + grow);
                Aabb {
                    min: std::array::from_fn(|k| at[k] - reach[k]),
                    max: std::array::from_fn(|k| at[k] + reach[k]),
                }
                .widened()
            }
            RowBounds::Nothing => Aabb::EMPTY,
        }
    }
}

/// The largest reach of the first `rows` rows of `batch` around their anchors or center lines in
/// CSS pixels, for a batch sized in pixels of the screen, or 0 for any other: half a line's width,
/// or the largest side of a sprite times its quad's radius around its anchor.
fn screen_reach(batch: &InstanceBatch, rows: u32) -> f32 {
    if let Some(look) = batch.line_look() {
        return if look.world_units {
            0.0
        } else {
            0.5 * look.width
        };
    }
    if !batch.sprite_look().is_some_and(|look| look.screen_size) {
        return 0.0;
    }
    let world = batch.current_world();
    let mut side = 0.0f32;
    for r in 0..rows as usize {
        if world.radii()[r] >= 0.0 {
            let m = world.matrix(r);
            side = side.max(m[0].abs()).max(m[5].abs());
        }
    }
    side * batch.local_radius()
}

/// The box of an object: its mesh's box moved by its world matrix, or an empty box for a hidden
/// object, whose world radius is negative.
#[inline(always)]
fn item_box(radius: f32, matrix: &crate::math::Affine, mesh: &Aabb) -> Aabb {
    RowBounds::Mesh(*mesh).of_row(radius, matrix)
}

/// The two top-level trees of a scene. See the module documentation.
#[derive(Clone, Debug, Default)]
pub struct SceneBvh {
    statics: TopTree,
    dynamics: TopTree,
    /// The static scene objects: the first items of the static tree.
    static_objects: u32,
    /// The dynamic scene objects: the first items of the dynamic tree.
    dynamic_objects: u32,
    /// The id of the first batch row: one past the scene's last slot.
    row_base: u32,
    /// The batches whose rows the trees hold, by their run of ids.
    batches: Vec<BatchRows>,
    /// The scene's structure epoch when the item lists were made.
    epoch: Option<u32>,
    /// The scene's frame and world version whose world output the trees hold.
    synced: Option<(u32, u32)>,
    /// The sources created since the listing, each with the moving tree's item that holds it.
    /// They sit past the items the listing owns, so every item index it gave stays.
    pending: Vec<(u32, u32)>,
    /// The slots that the trees were listed from, and those among them that drew as dynamic.
    listed: Bitset,
    listed_dynamic: Bitset,
    /// The slots whose items in the listing no longer stand for them: their sources went, or
    /// left the static tree for the moving tree when they changed cell. Those items keep empty
    /// boxes, which no query meets, until the next listing.
    evicted: Bitset,
    /// The slots of sources that went since the last sync, for the change that reads them.
    gone: Vec<u32>,
    /// True when a change emptied items of the static tree, which the next sync refits.
    statics_emptied: bool,
    /// The meshes whose geometry changed after the listing. The next sync takes the boxes of the
    /// items that draw them, where a listing would take the whole scene's.
    mesh_changes: Bitset,
    /// Counts the builds of the static tree, so a background build that a later build overtook
    /// is not taken.
    listing: u64,
    /// True while the static tree is a Morton tree that a SAH build should replace.
    coarse: bool,
    /// The SAH build of the static tree that a job worker runs.
    refining: Option<Arc<Refining>>,
    /// The layers whose batches the trees hold, or `None` for every layer.
    layers: Option<u32>,
}

/// True when a change stamp lies after frame `since` and at or before frame `now`, or there was
/// no earlier sync.
#[inline(always)]
fn changed_after(stamp: u32, since: Option<u32>, now: u32) -> bool {
    since.is_none_or(|since| stamp.wrapping_sub(since).wrapping_sub(1) < now.wrapping_sub(since))
}

fn out_of_memory(error: TryReserveError) -> CoreError {
    CoreError::refused(&error)
}

impl SceneBvh {
    /// Empty trees. They allocate nothing until the first sync.
    pub fn new() -> Self {
        Self::default()
    }

    /// The tree over static objects and rows.
    pub fn statics(&self) -> &TopTree {
        &self.statics
    }

    /// The tree over dynamic objects and rows.
    pub fn dynamics(&self) -> &TopTree {
        &self.dynamics
    }

    /// What the item with id `id` is.
    #[inline]
    pub fn source(&self, id: u32) -> Source {
        if id < self.row_base {
            return Source::Object(id);
        }
        let k = self.batches.partition_point(|b| b.first <= id) - 1;
        let rows = &self.batches[k];
        Source::Row {
            batch: rows.batch,
            row: id - rows.first,
        }
    }

    /// Adds `layers` to the layers that queries test. From the first call on, the trees hold the
    /// rows of batches on those layers alone. Without a call they hold every batch's rows.
    pub fn want_layers(&mut self, layers: u32) {
        self.layers = Some(self.layers.unwrap_or(0) | layers);
    }

    /// Makes the next sync list every item again, as after a structure change, so each item's box
    /// follows its mesh's box anew.
    pub fn invalidate(&mut self) {
        self.epoch = None;
    }

    /// Takes the next sync to the items that draw `mesh`, whose geometry changed: their boxes
    /// follow its new box and the tree refits, where a listing would list the whole scene.
    pub fn mesh_changed(&mut self, mesh: u32) {
        // Without a listing there is no box to take again: the next sync lists and builds.
        if self.synced.is_some() {
            self.mesh_changes.grow(mesh + 1);
            self.mesh_changes.set(mesh);
        }
    }

    /// Empties both trees.
    fn clear(&mut self) {
        self.statics.clear();
        self.dynamics.clear();
        self.batches.clear();
        self.pending.clear();
        self.listed.clear_all();
        self.listed_dynamic.clear_all();
        self.evicted.clear_all();
        self.mesh_changes.clear_all();
        self.static_objects = 0;
        self.dynamic_objects = 0;
        self.epoch = None;
        self.synced = None;
        self.listing = self.listing.wrapping_add(1);
        self.coarse = false;
        self.refining = None;
    }

    /// True while a job worker builds the static tree's SAH tree, or a sync has yet to take it.
    pub fn refining(&self) -> bool {
        self.coarse
    }

    /// Takes the SAH build of the static tree that a job worker finished, when no build of the
    /// tree came after it, and starts one while the static tree is still a Morton tree.
    fn refine(&mut self, scene: &SceneStorage, jobs: &JobSystem) {
        if let Some(refining) = &self.refining {
            if !refining.done.load(Ordering::Acquire) {
                return;
            }
            let job = refining.take();
            let current = refining.listing == self.listing;
            self.refining = None;
            if let Some(job) = job
                && current
            {
                // The job worker may have grown the memory for the tree.
                jobs.refresh_memory();
                // A build that memory refused leaves the Morton tree, which answers the same.
                self.statics.adopt(job, scene.cell_table());
                self.coarse = false;
            }
        }
        if !self.coarse || self.refining.is_some() {
            return;
        }
        let Ok(job) = self.statics.sah_job() else {
            // Memory refused the copy: the Morton tree stays, and answers the same.
            self.coarse = false;
            return;
        };
        let Ok(refining) = Arc::try_new(Refining {
            listing: self.listing,
            jobs: jobs as *const JobSystem as usize,
            job: UnsafeCell::new(Some(job)),
            done: AtomicBool::new(false),
        }) else {
            // Memory refused the handoff: a later sync tries again.
            return;
        };
        let task = BackgroundTask {
            run: run_refining,
            arg: Arc::into_raw(Arc::clone(&refining)) as usize as u64,
        };
        if jobs.spawn_background(task).is_err() {
            // The queue is full: a later sync tries again.
            // SAFETY: the task was never queued, so its reference is still this one.
            drop(unsafe { Arc::from_raw(task.arg as usize as *const Refining) });
            return;
        }
        self.refining = Some(refining);
    }

    /// True when the trees hold the rows of the same batches as `batches` gives now, with the
    /// same row counts.
    fn same_batches(&self, batches: &BatchTable) -> bool {
        let mut held = self.batches.iter();
        for (id, batch) in batches.iter() {
            let Some(rows) = rows_of(batch, self.layers) else {
                continue;
            };
            match held.next() {
                Some(b) if b.batch == id && rows <= b.rows && b.dynamic == batch.is_dynamic() => {}
                _ => return false,
            }
        }
        held.next().is_none()
    }

    /// True when a batch was updated, or changed its active rows, since the trees took its rows.
    fn batches_updated(&self, batches: &BatchTable) -> bool {
        self.batches.iter().any(|b| {
            batches.get(b.batch).is_ok_and(|batch| {
                batch.frame() != b.frame
                    || batch.version() != b.version
                    || rows_of(batch, self.layers) != Some(b.active)
            })
        })
    }

    /// Brings the trees up to date with the scene's last world output, and with each batch's
    /// last update. `mesh_bounds` gives the box of a mesh by its id, in the mesh's own space:
    /// the empty box for a mesh that queries cannot test. Call it after a transform update and
    /// before the next frame starts, while the objects' cells match the world output.
    ///
    /// # Errors
    /// [`CoreError::OutOfMemory`] when the trees cannot grow, and [`CoreError::OutOfRange`] when
    /// the scene holds more items than ids reach; the trees are then empty until a sync
    /// succeeds.
    pub fn sync(
        &mut self,
        scene: &SceneStorage,
        batches: &BatchTable,
        jobs: &JobSystem,
        mesh_bounds: &(dyn Fn(u32) -> Aabb + Sync),
    ) -> Result<(), CoreError> {
        let frame = scene.frame();
        if frame == 0 {
            // No transform update has run, so nothing has a place in the world yet.
            self.clear();
            return Ok(());
        }
        self.refine(scene, jobs);
        let key = (frame, scene.world_version());
        let epoch = scene.structure_epoch();
        let epoch_changed = self.epoch != Some(epoch);
        let batches_changed = !self.same_batches(batches);
        if !epoch_changed && !batches_changed && self.synced == Some(key) {
            let updated = self.batches_updated(batches);
            if !updated && !self.mesh_changes.any() {
                return Ok(());
            }
        }
        // A small change to the scene's structure costs a few sources tested beside the trees,
        // where listing every item costs the whole scene. A batch's rows change their ids and
        // places, so a batch change lists again, and the first listing of a scene lists.
        let small = !batches_changed
            && self.synced.is_some()
            && (!epoch_changed || self.note_structure(scene));
        let rebuild = batches_changed || !small;
        let result = self.sync_trees(scene, batches, jobs, mesh_bounds, rebuild);
        if result.is_err() {
            self.clear();
        } else {
            self.epoch = Some(epoch);
            self.synced = Some(key);
            self.mesh_changes.clear_all();
            self.refine(scene, jobs);
        }
        result
    }

    /// Empties the items that stand for `slot`, whose source went: its item in the listing, or
    /// in the moving tree when it came after the listing or left the static tree.
    fn forget_source(&mut self, slot: u32) {
        self.listed.clear(slot);
        self.listed_dynamic.clear(slot);
        let was_evicted = self.evicted.get(slot);
        self.evicted.set(slot);
        if let Some(entry) = self.pending.iter_mut().find(|(s, _)| *s == slot) {
            let item = entry.1;
            entry.0 = GONE;
            let cell = self.dynamics.cells()[item as usize];
            self.dynamics.set(item, cell, Aabb::EMPTY);
        }
        let objects = &self.statics.ids()[..self.static_objects as usize];
        if !was_evicted && let Ok(i) = objects.binary_search(&slot) {
            let cell = self.statics.cells()[i];
            self.statics.set(i as u32, cell, Aabb::EMPTY);
            self.statics_emptied = true;
        }
    }

    /// Moves static object `slot`, item `i` of the static tree, to the moving tree, where its new
    /// cell costs no build. Returns false when the moving tree carries all it may beside the
    /// listing, or cannot grow.
    fn evict_to_pending(&mut self, i: u32, slot: u32, cell: u32) -> bool {
        let item = self.dynamics.len();
        if self.pending.len() as u32 >= MAX_PENDING
            || self.dynamics.try_reserve(item + 1).is_err()
            || self.pending.try_reserve(1).is_err()
        {
            return false;
        }
        let listed = self.statics.cells()[i as usize];
        self.statics.set(i, listed, Aabb::EMPTY);
        self.evicted.set(slot);
        self.dynamics.push(slot, cell, Aabb::EMPTY);
        self.pending.push((slot, item));
        true
    }

    /// Reads the scene's sources against the ones the trees listed, for a change of the scene's
    /// structure. A source that the scene created since the listing joins the moving tree, which
    /// a query walks anyway, so the change costs no listing. Returns false when a listing is
    /// needed: a source that went, a source whose mesh or static/dynamic kind changed, or more
    /// created sources than the trees carry beside them.
    fn note_structure(&mut self, scene: &SceneStorage) -> bool {
        // A scene without a listing, or one that asked for the next sync to list it again, lists.
        if self.epoch.is_none() {
            return false;
        }
        let (meshes, created, kinds, cells) = (
            scene.meshes(),
            scene.created(),
            scene.flags(),
            scene.cells(),
        );
        let drawn = |slot: u32| created.get(slot) && meshes[slot as usize] != NO_MESH;
        let dynamic = |slot: u32| kinds[slot as usize] & flags::DYNAMIC != 0;
        // A source that the listing placed must keep the kind it had there. One that the moving
        // tree holds may change kind, as the moving tree takes its box at every sync.
        let (listed_dynamic, evicted) = (&self.listed_dynamic, &self.evicted);
        let changed = self.listed.iter_ones().any(|slot| {
            drawn(slot) && !evicted.get(slot) && dynamic(slot) != listed_dynamic.get(slot)
        });
        self.gone.clear();
        let gone = self.listed.iter_ones().filter(|&slot| !drawn(slot)).count();
        if changed || self.gone.try_reserve(gone).is_err() {
            return false;
        }
        // The trees' ids give every slot its own below the rows' base, so a scene that grew past
        // that base lists again: a new slot would otherwise take a row's id, and the record of
        // the listing would have no bit for it.
        if scene.capacity() + 1 != self.row_base {
            return false;
        }
        // A source that went leaves its item with an empty box, so the change costs a refit and
        // not a listing.
        let listed = &self.listed;
        self.gone
            .extend(listed.iter_ones().filter(|&slot| !drawn(slot)));
        for k in 0..self.gone.len() {
            let slot = self.gone[k];
            self.forget_source(slot);
        }
        let fresh = |slot: u32| drawn(slot) && !self.listed.get(slot);
        let added = created.iter_ones().filter(|&slot| fresh(slot)).count() as u32;
        let carried = self.pending.len() as u32 + added;
        if carried > MAX_PENDING
            || self
                .dynamics
                .try_reserve(self.dynamics.len() + added)
                .is_err()
        {
            return false;
        }
        // Each created source joins the moving tree, past the items that the batches and the
        // listing own, so every item index that the listing gave stays.
        for slot in created.iter_ones() {
            if !drawn(slot) || self.listed.get(slot) {
                continue;
            }
            let item = self.dynamics.len();
            self.dynamics.push(slot, cells[slot as usize], Aabb::EMPTY);
            self.listed.set(slot);
            if dynamic(slot) {
                self.listed_dynamic.set(slot);
            }
            self.pending.push((slot, item));
        }
        true
    }

    fn sync_trees(
        &mut self,
        scene: &SceneStorage,
        batches: &BatchTable,
        jobs: &JobSystem,
        mesh_bounds: &(dyn Fn(u32) -> Aabb + Sync),
        mut rebuild: bool,
    ) -> Result<(), CoreError> {
        let frame = scene.frame();
        let layers = self.layers;
        let world = scene.world(scene.parity());
        let (meshes, cells, radii) = (scene.meshes(), scene.cells(), world.radii());
        let object_box = |slot: u32| {
            let s = slot as usize;
            item_box(radii[s], world.matrix(s), &mesh_bounds(meshes[s]))
        };
        let table = scene.cell_table();
        if rebuild {
            self.pending.clear();
            self.list_items(scene, batches, &object_box, mesh_bounds)?;
        } else {
            // The objects stamped in the frame of the last sync are looked at again: a late
            // transform update can move them after that sync, in the same frame. An object whose
            // mesh changed takes its box again, and only it, so the scene is not listed. Only a
            // box or a cell that changed refits the tree.
            let since = self.synced.map(|(f, _)| f.wrapping_sub(1));
            let stamps = scene.changed_frames();
            let rebox = self.mesh_changes.any();
            let mut moved = std::mem::take(&mut self.statics_emptied);
            for i in 0..self.static_objects {
                let slot = self.statics.ids()[i as usize];
                if self.evicted.get(slot) {
                    continue;
                }
                let mesh_moved = rebox && self.mesh_changes.get(meshes[slot as usize]);
                if mesh_moved || changed_after(stamps[slot as usize], since, frame) {
                    let (cell, b) = (cells[slot as usize], object_box(slot));
                    let k = i as usize;
                    if cell != self.statics.cells()[k] {
                        // The object joins the moving tree, which follows its new cell.
                        rebuild |= !self.evict_to_pending(i, slot, cell);
                        moved = true;
                    } else if b != self.statics.boxes()[k] {
                        self.statics.set(i, cell, b);
                        moved = true;
                    }
                }
            }
            for rows in &mut self.batches {
                if rows.dynamic {
                    continue;
                }
                let Ok(batch) = batches.get(rows.batch) else {
                    continue;
                };
                // A batch whose size comes from its mesh follows a change of that mesh.
                let from_mesh = batch.sprite_look().is_none() && batch.line_look().is_none();
                let mesh_moved = rebox && from_mesh && self.mesh_changes.get(batch.mesh());
                let active = rows_of(batch, layers).unwrap_or(0);
                if batch.version() == rows.version && active == rows.active && !mesh_moved {
                    continue;
                }
                let bounds = RowBounds::of(batch, mesh_bounds);
                let world = batch.current_world();
                for row in 0..rows.rows {
                    let r = row as usize;
                    let i = rows.item + row;
                    if row >= active {
                        // A row past the active ones keeps its cell, and no query meets it.
                        self.statics
                            .set(i, self.statics.cells()[i as usize], Aabb::EMPTY);
                        continue;
                    }
                    let cell = batch.cells()[r];
                    rebuild |= cell != self.statics.cells()[i as usize];
                    let b = bounds.of_row(world.radii()[r], world.matrix(r));
                    self.statics.set(i, cell, b);
                }
                rows.active = active;
                rows.screen_reach = screen_reach(batch, active);
                moved = true;
            }
            if moved && !rebuild {
                self.statics.refit();
            }
        }
        for rows in &mut self.batches {
            if let Ok(batch) = batches.get(rows.batch) {
                (rows.frame, rows.version) = (batch.frame(), batch.version());
            }
        }
        if rebuild {
            self.listing = self.listing.wrapping_add(1);
            self.coarse = jobs.worker_count() > 0 && self.statics.len() > SAH_ON_FRAME_ITEMS;
            if self.coarse {
                self.statics
                    .build_morton_static(table, jobs)
                    .map_err(out_of_memory)?;
            } else {
                self.statics.build_sah(table, jobs).map_err(out_of_memory)?;
            }
        }
        let evicted = &self.evicted;
        self.dynamics
            .update_parallel(jobs, 0..self.dynamic_objects, &|_, slot| {
                if evicted.get(slot) {
                    // The source went: no query meets its item.
                    return (cells[slot as usize], Aabb::EMPTY);
                }
                (cells[slot as usize], object_box(slot))
            });
        for rows in &mut self.batches {
            if !rows.dynamic {
                continue;
            }
            let Ok(batch) = batches.get(rows.batch) else {
                continue;
            };
            let bounds = RowBounds::of(batch, mesh_bounds);
            let world = batch.current_world();
            let (row_cells, row_radii) = (batch.cells(), world.radii());
            let (item, active) = (rows.item, rows_of(batch, layers).unwrap_or(0));
            self.dynamics
                .update_parallel(jobs, item..item + rows.rows, &|i, _| {
                    let r = (i - item) as usize;
                    if r as u32 >= active {
                        // A row past the active ones: no query meets it.
                        return (row_cells[r], Aabb::EMPTY);
                    }
                    (row_cells[r], bounds.of_row(row_radii[r], world.matrix(r)))
                });
            rows.active = active;
            rows.screen_reach = screen_reach(batch, active);
        }
        self.refresh_pending(scene, &object_box);
        self.dynamics
            .build_morton(table, jobs)
            .map_err(out_of_memory)?;
        Ok(())
    }

    /// Lists every item again: the static objects, then the rows of static batches, in the
    /// static tree, and the dynamic objects, then the rows of dynamic batches, in the dynamic
    /// tree. Static items get their boxes; dynamic items get theirs before each build.
    fn list_items(
        &mut self,
        scene: &SceneStorage,
        batches: &BatchTable,
        object_box: &dyn Fn(u32) -> Aabb,
        mesh_bounds: &dyn Fn(u32) -> Aabb,
    ) -> Result<(), CoreError> {
        self.statics.clear();
        self.dynamics.clear();
        self.batches.clear();
        let (kinds, meshes, cells) = (scene.flags(), scene.meshes(), scene.cells());
        let created = scene.created();
        let drawn = |slot: &u32| meshes[*slot as usize] != NO_MESH;
        let is_dynamic = |slot: u32| kinds[slot as usize] & flags::DYNAMIC != 0;
        let (mut statics, mut dynamics) = (0u32, 0u32);
        for slot in created.iter_ones().filter(drawn) {
            if is_dynamic(slot) {
                dynamics += 1;
            } else {
                statics += 1;
            }
        }
        (self.static_objects, self.dynamic_objects) = (statics, dynamics);
        self.row_base = scene.capacity() + 1;
        if self.batches.capacity() < batches.capacity() as usize {
            self.batches
                .try_reserve_exact(batches.capacity() as usize)
                .map_err(out_of_memory)?;
        }
        let mut next = self.row_base;
        for (id, batch) in batches.iter() {
            let Some(rows) = rows_of(batch, self.layers) else {
                continue;
            };
            let dynamic = batch.is_dynamic();
            let tree = if dynamic { &mut dynamics } else { &mut statics };
            self.batches.push(BatchRows {
                batch: id,
                first: next,
                rows,
                active: rows,
                dynamic,
                item: *tree,
                frame: batch.frame(),
                version: batch.version(),
                screen_reach: screen_reach(batch, rows),
            });
            *tree += rows;
            next = next.checked_add(rows).ok_or(CoreError::OutOfRange {
                value: u32::MAX,
                limit: u32::MAX - self.row_base,
            })?;
        }
        self.statics.try_reserve(statics).map_err(out_of_memory)?;
        self.dynamics.try_reserve(dynamics).map_err(out_of_memory)?;
        for slot in created.iter_ones().filter(drawn) {
            let cell = cells[slot as usize];
            if is_dynamic(slot) {
                self.dynamics.push(slot, cell, Aabb::EMPTY);
            } else {
                self.statics.push(slot, cell, object_box(slot));
            }
        }
        for rows in &self.batches {
            let batch = batches.get(rows.batch)?;
            let bounds = RowBounds::of(batch, mesh_bounds);
            let world = batch.current_world();
            for row in 0..rows.rows {
                let (id, r) = (rows.first + row, row as usize);
                let cell = batch.cells()[r];
                if rows.dynamic {
                    self.dynamics.push(id, cell, Aabb::EMPTY);
                } else {
                    let b = bounds.of_row(world.radii()[r], world.matrix(r));
                    self.statics.push(id, cell, b);
                }
            }
        }
        // The sources that this listing holds, and those among them that drew as dynamic, are
        // what the next structure change is read against.
        self.listed.grow(scene.capacity() + 1);
        self.listed.clear_all();
        self.listed_dynamic.grow(scene.capacity() + 1);
        self.listed_dynamic.clear_all();
        self.evicted.grow(scene.capacity() + 1);
        self.evicted.clear_all();
        self.statics_emptied = false;
        for slot in created.iter_ones().filter(drawn) {
            self.listed.set(slot);
            if is_dynamic(slot) {
                self.listed_dynamic.set(slot);
            }
        }
        Ok(())
    }

    /// Brings the created sources' cells and boxes up to date with the world output, where the
    /// moving tree holds them.
    fn refresh_pending(&mut self, scene: &SceneStorage, object_box: &dyn Fn(u32) -> Aabb) {
        let cells = scene.cells();
        for &(slot, item) in &self.pending {
            if slot != GONE {
                self.dynamics
                    .set(item, cells[slot as usize], object_box(slot));
            }
        }
    }

    /// The nearest item that `hit` reports a hit on, and the distance. `hit` gets each item
    /// whose box the ray meets, as its id and the ray in its cell's frame with the far limit at
    /// the nearest hit so far, and returns its hit distance within the ray's limits or `None`
    /// (see [`TopTree::raycast`]).
    pub fn raycast(
        &self,
        ray: &WorldRay,
        reach: &Reach,
        mut hit: impl FnMut(u32, &Ray) -> Option<f32>,
    ) -> Option<(u32, f32)> {
        let still = self.statics.raycast_reaching(ray, reach, &mut hit);
        let ray = still.map_or(*ray, |(_, t)| ray.with_max(t));
        match self.dynamics.raycast_reaching(&ray, reach, &mut hit) {
            Some((id, t)) if comes_first(id, t, still) => Some((id, t)),
            _ => still,
        }
    }

    /// True when `hit` reports a hit on any item whose box the ray meets. It stops at the first.
    pub fn raycast_any(
        &self,
        ray: &WorldRay,
        reach: &Reach,
        mut hit: impl FnMut(u32, &Ray) -> bool,
    ) -> bool {
        self.statics.raycast_any_reaching(ray, reach, &mut hit)
            || self.dynamics.raycast_any_reaching(ray, reach, &mut hit)
    }

    /// Calls `visit` with every item whose box the ray meets, in no set order.
    pub fn raycast_all(&self, ray: &WorldRay, reach: &Reach, mut visit: impl FnMut(u32, &Ray)) {
        self.statics.raycast_all_reaching(ray, reach, &mut visit);
        self.dynamics.raycast_all_reaching(ray, reach, &mut visit);
    }

    /// How far a raycast on `layers` must grow every box to reach the rows of sprite, point and
    /// line batches whose boxes do not hold all that it can hit: rows sized in pixels of the
    /// screen, and the points and lines that a threshold reaches. [`Reach::NONE`] when the
    /// trees hold no such rows on those layers, so raycasts against meshes alone cost no more.
    pub fn reach(&self, batches: &BatchTable, rows: &RowQuery, layers: u32) -> Reach {
        let mut reach = Reach::NONE;
        if let Some(camera) = &rows.camera {
            reach.eye = camera.eye;
            reach.forward = camera.forward;
        }
        let grow_by_pixels = |pixels: f32, reach: &mut Reach| {
            let Some(camera) = &rows.camera else {
                return;
            };
            let size = pixels * camera.pixel_reach();
            if camera.perspective {
                reach.slope = reach.slope.max(size);
            } else {
                reach.base = reach.base.max(size);
            }
        };
        for b in &self.batches {
            let Ok(batch) = batches.get(b.batch) else {
                continue;
            };
            if batch.layers() & layers == 0 {
                continue;
            }
            let threshold = if batch.sprite_look().is_some_and(|look| look.points) {
                rows.point_threshold
            } else if batch.line_look().is_some() {
                rows.line_threshold
            } else {
                None
            };
            match threshold {
                Some(t) => reach.base = reach.base.max(t),
                None if b.screen_reach > 0.0 => grow_by_pixels(b.screen_reach, &mut reach),
                None => {}
            }
        }
        reach
    }

    /// Calls `visit` with every item whose box touches the box from `min` to `max`, with the
    /// box in the item's cell frame.
    pub fn overlap_box(&self, min: [f64; 3], max: [f64; 3], mut visit: impl FnMut(u32, &Aabb)) {
        self.statics.overlap_box(min, max, &mut visit);
        self.dynamics.overlap_box(min, max, &mut visit);
    }

    /// Calls `visit` with every item whose box touches the sphere, with the centre in the
    /// item's cell frame.
    pub fn overlap_sphere(
        &self,
        center: [f64; 3],
        radius: f32,
        mut visit: impl FnMut(u32, [f32; 3]),
    ) {
        self.statics.overlap_sphere(center, radius, &mut visit);
        self.dynamics.overlap_sphere(center, radius, &mut visit);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::Command;

    const SHOWN: u32 = flags::VISIBLE;
    const MESH: u32 = 7;
    const BOX: Aabb = Aabb {
        min: [-1.0, -1.0, -1.0],
        max: [1.0, 1.0, 1.0],
    };

    fn object(scene: &mut SceneStorage, position: [f32; 3]) -> (Handle, Command) {
        let handle = scene.reserve().unwrap();
        scene.set_position(handle, position).unwrap();
        scene.set_local_radius(handle, 1.0).unwrap();
        (handle, Command::create(handle, Handle::NONE, MESH, SHOWN))
    }

    fn bounds(mesh: u32) -> Aabb {
        if mesh == MESH { BOX } else { Aabb::EMPTY }
    }

    /// A scene with one object at rest, whose trees are synced.
    fn scene_with_one_object(jobs: &JobSystem) -> (SceneStorage, SceneBvh) {
        let mut scene = SceneStorage::with_capacity(8);
        let (_, create) = object(&mut scene, [0.0, 0.0, 0.0]);
        scene.apply_commands(&[create], 1).unwrap();
        scene.update_transforms(jobs);
        let mut bvh = SceneBvh::new();
        bvh.sync(&scene, &BatchTable::with_capacity(0), jobs, &bounds)
            .unwrap();
        (scene, bvh)
    }

    /// The source id that a ray along z through `position` finds.
    fn hit_at(scene: &SceneStorage, bvh: &SceneBvh, position: [f64; 3]) -> Option<u32> {
        let ray = WorldRay::new([position[0], position[1], -100.0], [0.0, 0.0, 1.0]);
        bvh.raycast(&ray, &Reach::NONE, |id, _ray| {
            let slot = match bvh.source(id) {
                Source::Object(slot) => slot,
                Source::Row { .. } => return None,
            };
            let matrix = scene.world(scene.parity()).matrix(slot as usize);
            let at = f64::from(matrix[11]);
            ((at - position[2]).abs() < 2.0).then_some(0.0)
        })
        .map(|(id, _)| id)
    }

    #[test]
    fn an_object_created_after_a_sync_is_found_without_listing_again() {
        // An object created between two syncs is carried beside the trees, not paid for with a
        // listing of every item the scene holds.
        let jobs = JobSystem::new(0);
        let (mut scene, mut bvh) = scene_with_one_object(&jobs);
        let (listed, moving) = (bvh.statics.len(), bvh.dynamics.len());
        let first = hit_at(&scene, &bvh, [0.0, 0.0, 0.0]).unwrap();

        scene.begin_frame(2);
        let (second, create) = object(&mut scene, [0.0, 0.0, 40.0]);
        scene.apply_commands(&[create], 2).unwrap();
        scene.update_transforms(&jobs);
        bvh.sync(&scene, &BatchTable::with_capacity(0), &jobs, &bounds)
            .unwrap();
        assert_eq!(
            bvh.statics.len(),
            listed,
            "the trees listed every item again"
        );
        assert_eq!(
            bvh.dynamics.len(),
            moving + 1,
            "the new object is not carried"
        );
        assert_eq!(
            hit_at(&scene, &bvh, [0.0, 0.0, 40.0]),
            Some(scene.resolve(second).unwrap()),
            "a query misses the object that the frame created"
        );
        assert_eq!(hit_at(&scene, &bvh, [0.0, 0.0, 0.0]), Some(first));
    }

    #[test]
    fn a_listing_takes_the_carried_sources_into_the_trees() {
        // A listing after a carried creation must forget that it was carried, or its item would
        // name another source's place in the moving tree.
        let jobs = JobSystem::new(0);
        let (mut scene, mut bvh) = scene_with_one_object(&jobs);
        scene.begin_frame(2);
        let (_, create) = object(&mut scene, [0.0, 0.0, 40.0]);
        scene.apply_commands(&[create], 2).unwrap();
        scene.update_transforms(&jobs);
        bvh.sync(&scene, &BatchTable::with_capacity(0), &jobs, &bounds)
            .unwrap();
        assert_eq!(bvh.pending.len(), 1);

        // A mesh change asks for the next sync to list every item again.
        bvh.invalidate();
        scene.begin_frame(3);
        scene.update_transforms(&jobs);
        bvh.sync(&scene, &BatchTable::with_capacity(0), &jobs, &bounds)
            .unwrap();
        assert!(
            bvh.pending.is_empty(),
            "the carried source outlived the listing"
        );
        assert!(bvh.dynamics.is_empty(), "the carried item stayed");
        assert_eq!(bvh.statics.len(), 2, "the listing missed a source");
        assert!(hit_at(&scene, &bvh, [0.0, 0.0, 0.0]).is_some());
        assert!(hit_at(&scene, &bvh, [0.0, 0.0, 40.0]).is_some());
    }

    #[test]
    fn a_scene_that_grew_since_the_listing_takes_its_new_sources() {
        // The record of the listing holds one bit for each slot, and a scene that grows past it
        // takes its new sources beside the trees rather than failing on a bit past the record.
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(4);
        let (_, first) = object(&mut scene, [0.0, 0.0, 0.0]);
        scene.apply_commands(&[first], 1).unwrap();
        scene.update_transforms(&jobs);
        let mut bvh = SceneBvh::new();
        bvh.sync(&scene, &BatchTable::with_capacity(0), &jobs, &bounds)
            .unwrap();
        // The scene grows past the slots the listing recorded, and four sources fill it.
        scene.try_grow(8).unwrap();
        scene.begin_frame(2);
        let mut made = Vec::new();
        for k in 0..4u32 {
            let (_, create) = object(&mut scene, [0.0, 0.0, 12.0 * (k as f32 + 1.0)]);
            made.push(create);
        }
        scene.apply_commands(&made, 2).unwrap();
        scene.update_transforms(&jobs);
        bvh.sync(&scene, &BatchTable::with_capacity(0), &jobs, &bounds)
            .unwrap();
        for k in 0..4u32 {
            assert!(
                hit_at(&scene, &bvh, [0.0, 0.0, 12.0 * (f64::from(k) + 1.0)]).is_some(),
                "the source at slot {} was not found",
                k + 2
            );
        }
    }

    #[test]
    fn a_destroyed_object_is_not_found() {
        let jobs = JobSystem::new(0);
        let (mut scene, mut bvh) = scene_with_one_object(&jobs);
        let handle = scene.created().iter_ones().next().map(Handle::from_raw);
        let handle = handle.unwrap();
        assert!(hit_at(&scene, &bvh, [0.0, 0.0, 0.0]).is_some());

        scene.begin_frame(2);
        scene
            .apply_commands(&[Command::destroy(handle)], 2)
            .unwrap();
        scene.update_transforms(&jobs);
        bvh.sync(&scene, &BatchTable::with_capacity(0), &jobs, &bounds)
            .unwrap();
        assert_eq!(hit_at(&scene, &bvh, [0.0, 0.0, 0.0]), None);
    }

    #[test]
    fn stamps_count_after_the_last_sync() {
        assert!(changed_after(5, None, 5));
        assert!(changed_after(6, Some(5), 7));
        assert!(changed_after(7, Some(5), 7));
        assert!(!changed_after(5, Some(5), 7));
        assert!(!changed_after(8, Some(5), 7));
        assert!(!changed_after(0, Some(5), 7));
        // Across the wrap of the frame counter.
        assert!(changed_after(1, Some(u32::MAX), 2));
        assert!(!changed_after(u32::MAX, Some(u32::MAX), 2));
    }

    #[test]
    fn a_mesh_change_takes_only_its_own_items_boxes_again() {
        use std::sync::atomic::{AtomicU32, Ordering};
        const OTHER: u32 = 8;
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let mut make = |position: [f32; 3], mesh: u32| {
            let handle = scene.reserve().unwrap();
            scene.set_position(handle, position).unwrap();
            scene.set_local_radius(handle, 1.0).unwrap();
            Command::create(handle, Handle::NONE, mesh, SHOWN)
        };
        let (a, b) = (make([0.0, 0.0, 0.0], MESH), make([40.0, 0.0, 0.0], OTHER));
        scene.apply_commands(&[a, b], 1).unwrap();
        scene.update_transforms(&jobs);
        // The half size of the changed mesh's box, and one count for each mesh's box reads.
        let grown = AtomicU32::new(1.0f32.to_bits());
        let (read_mesh, read_other) = (AtomicU32::new(0), AtomicU32::new(0));
        let boxes = |mesh: u32| {
            let half = f32::from_bits(grown.load(Ordering::Relaxed));
            match mesh {
                MESH => read_mesh.fetch_add(1, Ordering::Relaxed),
                OTHER => read_other.fetch_add(1, Ordering::Relaxed),
                _ => 0,
            };
            match mesh {
                MESH => Aabb {
                    min: [-half, -1.0, -1.0],
                    max: [half, 1.0, 1.0],
                },
                OTHER => BOX,
                _ => Aabb::EMPTY,
            }
        };
        let mut bvh = SceneBvh::new();
        let sync = |bvh: &mut SceneBvh, scene: &SceneStorage| {
            bvh.sync(scene, &BatchTable::with_capacity(0), &jobs, &boxes)
                .unwrap();
        };
        sync(&mut bvh, &scene);
        // Still frames first, so no item's stamp counts as after the last sync.
        for frame in 2..4 {
            scene.begin_frame(frame);
            scene.update_transforms(&jobs);
            sync(&mut bvh, &scene);
        }
        read_mesh.store(0, Ordering::Relaxed);
        read_other.store(0, Ordering::Relaxed);

        grown.store(3.0f32.to_bits(), Ordering::Relaxed);
        bvh.mesh_changed(MESH);
        scene.begin_frame(4);
        scene.update_transforms(&jobs);
        sync(&mut bvh, &scene);

        assert_eq!(
            read_mesh.load(Ordering::Relaxed),
            1,
            "the item of the changed mesh took its box again"
        );
        assert_eq!(
            read_other.load(Ordering::Relaxed),
            0,
            "an item of another mesh was listed again"
        );
        assert!(
            hit_at(&scene, &bvh, [2.5, 0.0, 0.0]).is_some(),
            "the query missed the mesh's grown box"
        );
        assert!(
            hit_at(&scene, &bvh, [3.5, 0.0, 0.0]).is_none(),
            "the query found the box at its old reach"
        );
        assert!(
            hit_at(&scene, &bvh, [40.0, 0.0, 0.0]).is_some(),
            "the other mesh's item left its box"
        );
    }
}
