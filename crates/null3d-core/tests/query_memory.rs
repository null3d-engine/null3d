//! The memory that scene queries take. A global allocator counts the bytes in use and their peak,
//! and can refuse any request that would pass a cap, as a memory with a declared maximum does.
//!
//! A scene of many static objects over many meshes, the shape of a large world, must sync within a
//! budget of bytes per object and per mesh: the sync takes each mesh's box from its triangles and
//! builds the trees over the objects, and a mesh's own tree waits for a query that reaches the
//! mesh. A later sync that lists one more object may take the build's working space again, but
//! must not hold the old and new trees at once. A
//! build that memory refuses must name the size refused, keep the trees already built or stored,
//! and succeed once memory allows.

mod common;

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use common::Workers;
use null3d_core::bvh::mesh::{IndexedTriangles, MeshBvh, Side};
use null3d_core::bvh::query::{QueryMeshes, QueryScene, SceneQueries};
use null3d_core::bvh::top::WorldRay;
use null3d_core::error::CoreError;
use null3d_core::handle::Handle;
use null3d_core::instances::BatchTable;
use null3d_core::jobs::JobSystem;
use null3d_core::scene::{Command, SceneStorage, flags};

/// Counts the bytes in use and their peak, and refuses requests past the cap.
struct Counting;

static IN_USE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
static CAP: AtomicUsize = AtomicUsize::new(usize::MAX);
/// The tests share the counters, so they run one at a time.
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

impl Counting {
    fn take(size: usize) -> bool {
        let now = IN_USE.fetch_add(size, Ordering::SeqCst) + size;
        if now > CAP.load(Ordering::SeqCst) {
            IN_USE.fetch_sub(size, Ordering::SeqCst);
            return false;
        }
        PEAK.fetch_max(now, Ordering::SeqCst);
        true
    }

    /// Starts a new peak from the bytes now in use, which it returns.
    fn reset_peak() -> usize {
        let now = IN_USE.load(Ordering::SeqCst);
        PEAK.store(now, Ordering::SeqCst);
        now
    }
}

// SAFETY: every call forwards to the system allocator unchanged, or refuses with a null pointer
// as an allocator may; the counts touch only atomics.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if !Self::take(layout.size()) {
            return std::ptr::null_mut();
        }
        // SAFETY: the caller's contract is forwarded as is.
        unsafe { System.alloc(layout) }
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        if !Self::take(layout.size()) {
            return std::ptr::null_mut();
        }
        // SAFETY: the caller's contract is forwarded as is.
        unsafe { System.alloc_zeroed(layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        // A move holds the old and the new block at once.
        if !Self::take(new_size) {
            return std::ptr::null_mut();
        }
        // SAFETY: the caller's contract is forwarded as is.
        let moved = unsafe { System.realloc(ptr, layout, new_size) };
        IN_USE.fetch_sub(
            if moved.is_null() {
                new_size
            } else {
                layout.size()
            },
            Ordering::SeqCst,
        );
        moved
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        IN_USE.fetch_sub(layout.size(), Ordering::SeqCst);
        // SAFETY: the caller's contract is forwarded as is.
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// Grids of quads, one per mesh id from 1, each a little bumped so no two are the same.
struct Grids {
    meshes: Vec<(Vec<f32>, Vec<u32>)>,
}

impl Grids {
    fn new(count: u32, quads: u32) -> Self {
        let meshes = (0..count)
            .map(|m| {
                let side = quads + 1;
                let mut positions = Vec::with_capacity((side * side * 3) as usize);
                for z in 0..side {
                    for x in 0..side {
                        let (u, v) = (x as f32 / quads as f32, z as f32 / quads as f32);
                        let bump = ((x * 7 + z * 13 + m * 3) % 11) as f32 * 0.01;
                        positions.extend_from_slice(&[u * 2.0 - 1.0, bump, v * 2.0 - 1.0]);
                    }
                }
                let mut indices = Vec::with_capacity((quads * quads * 6) as usize);
                for z in 0..quads {
                    for x in 0..quads {
                        let a = z * side + x;
                        let (b, c, d) = (a + 1, a + side, a + side + 1);
                        indices.extend_from_slice(&[a, c, b, b, c, d]);
                    }
                }
                (positions, indices)
            })
            .collect();
        Self { meshes }
    }
}

impl QueryMeshes for Grids {
    type Mesh<'a> = IndexedTriangles<'a, u32>;

    fn count(&self) -> u32 {
        self.meshes.len() as u32
    }

    fn mesh(&self, id: u32) -> Option<IndexedTriangles<'_, u32>> {
        let (positions, indices) = self.meshes.get(id.checked_sub(1)? as usize)?;
        Some(IndexedTriangles { positions, indices })
    }

    fn side(&self, _: u32) -> Side {
        Side::Double
    }
}

/// Objects on a square of `per_side` by `per_side` places, two units apart, each with one of the
/// meshes in turn. Returns the first object's handle.
fn place_objects(scene: &mut SceneStorage, per_side: u32, meshes: u32, jobs: &JobSystem) -> Handle {
    let mut commands = Vec::new();
    for i in 0..per_side * per_side {
        let h = scene.reserve().unwrap();
        let (x, z) = ((i % per_side) as f32 * 2.0, (i / per_side) as f32 * 2.0);
        scene.set_position(h, [x, 0.0, z]).unwrap();
        scene.set_local_radius(h, 1.5).unwrap();
        commands.push(Command::create(
            h,
            Handle::NONE,
            1 + i % meshes,
            flags::VISIBLE,
        ));
    }
    scene.apply_commands(&commands, 1).unwrap();
    scene.update_transforms(jobs);
    Handle::from_raw(commands[0].handle)
}

/// The bytes that a sync may take for each static object: its entries in the object lists and
/// the top tree's nodes and working space.
const BYTES_PER_OBJECT: usize = 128;
/// The bytes that a sync may take for each mesh: its box and its entries in the mesh lists.
const BYTES_PER_MESH: usize = 96;
/// The bytes that a build of the top tree may take for each static object while it runs, beyond
/// what the tree keeps: a box of the working space, with its slack.
const WORK_BYTES_PER_OBJECT: usize = 40;
/// A fixed allowance for each sync, for small lists whose size does not follow the scene.
const BYTES_FIXED: usize = 1 << 20;

#[test]
fn a_large_scene_syncs_within_its_budget_and_one_more_object_holds_no_second_tree() {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    const PER_SIDE: u32 = 300;
    const MESHES: u32 = 400;
    let workers = Workers::start(4);
    let jobs = workers.jobs();
    let grids = Grids::new(MESHES, 24);
    let mut scene = SceneStorage::with_capacity(PER_SIDE * PER_SIDE + 8);
    let batches = BatchTable::with_capacity(1);
    let first_object = place_objects(&mut scene, PER_SIDE, MESHES, jobs);
    let objects = (PER_SIDE * PER_SIDE) as usize;
    let budget = objects * BYTES_PER_OBJECT + MESHES as usize * BYTES_PER_MESH + BYTES_FIXED;
    let mut queries = SceneQueries::new();
    let before = Counting::reset_peak();
    {
        let view = QueryScene {
            scene: &scene,
            batches: &batches,
            meshes: &grids,
            rows: Default::default(),
        };
        queries.sync(&view, jobs, u32::MAX).unwrap();
    }
    // A job worker builds the static tree's final form from a copy of its items, which the
    // syncs after the first take; the copy counts against the same budget.
    let mut syncs = 0;
    while queries.scene_bvh().refining() {
        assert!(syncs < 10_000_000, "the job worker's tree never came");
        std::thread::yield_now();
        let view = QueryScene {
            scene: &scene,
            batches: &batches,
            meshes: &grids,
            rows: Default::default(),
        };
        queries.sync(&view, jobs, u32::MAX).unwrap();
        syncs += 1;
    }
    let first = PEAK.load(Ordering::SeqCst) - before;
    let kept = IN_USE.load(Ordering::SeqCst) - before;
    assert!(
        first <= budget,
        "the first sync and the static tree's job took {first} bytes at their peak, past the \
         budget of {budget}"
    );
    assert_eq!(queries.tree_bytes(), 0, "no query has reached a mesh yet");
    // One object goes and two come, so the next sync lists every object again and builds the
    // top tree over one more object than before.
    let mut commands = vec![Command::destroy(first_object)];
    for x in [-4.0, -8.0] {
        let h = scene.reserve().unwrap();
        scene.set_position(h, [x, 0.0, -4.0]).unwrap();
        scene.set_local_radius(h, 1.5).unwrap();
        commands.push(Command::create(h, Handle::NONE, 1, flags::VISIBLE));
    }
    scene.begin_frame(2);
    scene.apply_commands(&commands, 2).unwrap();
    scene.update_transforms(jobs);
    let before = Counting::reset_peak();
    let view = QueryScene {
        scene: &scene,
        batches: &batches,
        meshes: &grids,
        rows: Default::default(),
    };
    queries.sync(&view, jobs, u32::MAX).unwrap();
    let again = PEAK.load(Ordering::SeqCst) - before;
    let work = (objects + 1) * WORK_BYTES_PER_OBJECT + BYTES_FIXED;
    assert!(
        again <= work,
        "a sync with one more object took {again} bytes at its peak over the {kept} it held, \
         past the {work} that a build's working space may take"
    );
    // A ray onto one object builds the trees of the meshes that it reaches, and no others.
    let down = WorldRay::toward([20.0, 10.0, 20.0], [0.0, -1.0, 0.0]).unwrap();
    assert!(
        queries
            .ask(&view, jobs, |q| q.raycast(&view, &down, u32::MAX))
            .unwrap()
            .is_some()
    );
    let one = MeshBvh::build(&grids.mesh(1).unwrap())
        .unwrap()
        .memory_bytes();
    assert!(queries.tree_bytes() > 0 && queries.tree_bytes() <= 4 * one);
}

#[test]
fn a_refused_build_names_its_size_keeps_the_trees_it_has_and_succeeds_later() {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let workers = Workers::start(2);
    let jobs = workers.jobs();
    let grids = Grids::new(3, 64);
    let mut scene = SceneStorage::with_capacity(4);
    let batches = BatchTable::with_capacity(1);
    let mut commands = Vec::new();
    for (mesh, x) in [(1, 0.0), (2, 10.0), (3, 20.0)] {
        let h = scene.reserve().unwrap();
        scene.set_position(h, [x, 0.0, 0.0]).unwrap();
        scene.set_local_radius(h, 1.5).unwrap();
        commands.push(Command::create(h, Handle::NONE, mesh, flags::VISIBLE));
    }
    scene.apply_commands(&commands, 1).unwrap();
    scene.update_transforms(jobs);
    let stored = MeshBvh::build(&grids.mesh(2).unwrap()).unwrap();
    let stored_bytes = stored.to_bytes();
    let mut queries = SceneQueries::new();
    queries.reserve(16).unwrap();
    queries.store_mesh_bvh(2, stored).unwrap();
    let view = QueryScene {
        scene: &scene,
        batches: &batches,
        meshes: &grids,
        rows: Default::default(),
    };
    queries.sync(&view, jobs, u32::MAX).unwrap();
    let ray = |x: f64| WorldRay::toward([x, 10.0, 0.05], [0.0, -1.0, 0.0]).unwrap();
    assert!(
        queries
            .ask(&view, jobs, |q| q.raycast(&view, &ray(20.0), u32::MAX))
            .unwrap()
            .is_some()
    );
    let built = queries.mesh_bvh(3).unwrap().to_bytes();
    // Memory now holds no more than it does: the first tree's build is refused.
    CAP.store(IN_USE.load(Ordering::SeqCst), Ordering::SeqCst);
    let refused = queries.ask(&view, jobs, |q| q.raycast(&view, &ray(0.0), u32::MAX));
    CAP.store(usize::MAX, Ordering::SeqCst);
    let Err(CoreError::OutOfMemory { bytes }) = refused else {
        panic!("the build should be refused: {refused:?}");
    };
    assert!(
        bytes > 0 && bytes < u32::MAX,
        "the refused size is {bytes} bytes"
    );
    assert!(queries.mesh_bvh(1).is_none());
    assert_eq!(queries.mesh_bvh(2).unwrap().to_bytes(), stored_bytes);
    assert_eq!(queries.mesh_bvh(3).unwrap().to_bytes(), built);
    // Memory allows the build again, and the ray finds what a tree built at once finds.
    let hit = queries
        .ask(&view, jobs, |q| q.raycast(&view, &ray(0.0), u32::MAX))
        .unwrap();
    let mut eager = SceneQueries::new();
    let full = [1u32, 2, 3].map(|id| MeshBvh::build(&grids.mesh(id).unwrap()).unwrap());
    for (id, tree) in (1u32..).zip(full) {
        eager.store_mesh_bvh(id, tree).unwrap();
    }
    eager.sync(&view, jobs, u32::MAX).unwrap();
    let want = eager
        .ask(&view, jobs, |q| q.raycast(&view, &ray(0.0), u32::MAX))
        .unwrap();
    assert_eq!(hit.map(|h| h.distance), want.map(|h| h.distance));
    assert!(hit.is_some());
    assert_eq!(
        queries.mesh_bvh(1).unwrap().to_bytes(),
        MeshBvh::build(&grids.mesh(1).unwrap()).unwrap().to_bytes()
    );
}
