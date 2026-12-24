//! The heap that the WebGL2 frame builder keeps, counted in live bytes by an allocator of the test
//! binary's own. The builder keeps a static batch's clusters at the batch's table slot, so a slot
//! whose batch is gone must give them back, and not wait for another batch to take the slot. Its
//! views cull one after another in one working space, so a view more adds its lists alone.

mod common;

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use common::World;
use null3d_core::handle::Handle;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};

/// The bytes that live on the heap.
static LIVE: AtomicUsize = AtomicUsize::new(0);

/// The most bytes that lived at once since a test last lowered it.
static PEAK: AtomicUsize = AtomicUsize::new(0);

/// Counts `size` bytes more.
fn add(size: usize) {
    let live = LIVE.fetch_add(size, Ordering::Relaxed) + size;
    PEAK.fetch_max(live, Ordering::Relaxed);
}

/// The system allocator, counting the bytes that live.
struct Live;

// SAFETY: every call passes its arguments on to the system allocator unchanged.
unsafe impl GlobalAlloc for Live {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        add(layout.size());
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
        unsafe { System.dealloc(ptr, layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        add(size);
        LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
        unsafe { System.realloc(ptr, layout, size) }
    }
}

#[global_allocator]
static ALLOCATOR: Live = Live;

/// Held by the test that runs, as every test counts the bytes of the whole process.
static ONE_TEST: Mutex<()> = Mutex::new(());

/// Waits until no other test runs, and keeps the others waiting while the guard lives.
fn alone() -> MutexGuard<'static, ()> {
    ONE_TEST.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The rows of the static batch.
const ROWS: u32 = 50_000;

/// Adds a static batch with every row active to the world.
fn add_rows(world: &mut World<CpuCulledRenderer>) -> Handle {
    let batch = world.spread(0, ROWS, 7);
    let rows = world.batches.get_mut(batch).unwrap();
    rows.set_active_count(ROWS).unwrap();
    batch
}

/// Records `frames` frames, the first with a change to the scene's structure.
fn frames(world: &mut World<CpuCulledRenderer>, frames: u32) {
    for k in 0..frames {
        world.frame += 1;
        world.record(k == 0);
    }
}

#[test]
fn a_destroyed_static_batch_gives_back_its_clusters() {
    let _alone = alone();
    let mut world = World::build_sized(CpuCulledRenderer::new(CpuCulledConfig::default()), 16);
    frames(&mut world, 3);
    let before = LIVE.load(Ordering::Relaxed);
    let batch = add_rows(&mut world);
    let rows_bytes = LIVE.load(Ordering::Relaxed) - before;
    // The second frame finds the batch at rest and builds its clusters.
    frames(&mut world, 3);
    let drawn = LIVE.load(Ordering::Relaxed);
    let frame = world.frame;
    world
        .batches
        .destroy(batch, frame, world.scene.cell_table_mut())
        .unwrap();
    frames(&mut world, 3);
    let freed = drawn - LIVE.load(Ordering::Relaxed);
    // The clusters list every row in their order, a 4-byte index each, beside each cluster's
    // sphere.
    let order_bytes = ROWS as usize * 4;
    assert!(
        freed >= rows_bytes + order_bytes,
        "destroying the batch freed {freed} bytes: its rows hold {rows_bytes}, and its clusters' \
         order alone {order_bytes}"
    );
}

#[test]
fn a_view_more_adds_its_lists_and_no_working_space() {
    let _alone = alone();
    let mut world = World::build_sized(CpuCulledRenderer::new(CpuCulledConfig::default()), 16);
    add_rows(&mut world);
    frames(&mut world, 4);
    let before = LIVE.load(Ordering::Relaxed);
    let views = 4;
    for k in 0..views {
        world.add_view([k as f32 * 100.0, 0.0, 20.0]);
    }
    frames(&mut world, 4);
    let added = (LIVE.load(Ordering::Relaxed) - before) / views;
    // A view keeps the list of the rows it sees for each parity, a 4-byte word a row. Working
    // space of its own would take as much again.
    let lists = 2 * ROWS as usize * 4;
    assert!(
        (lists..lists * 5 / 4).contains(&added),
        "a view more adds {added} bytes, and its lists hold {lists}"
    );
}

/// The scene grows in steps, as one that loads in parts does, and each step rebuilds the layout with
/// more rows than the one before.
#[test]
fn a_scene_that_grows_in_steps_never_holds_old_and_new_lists_together() {
    let _alone = alone();
    let mut world = World::build_sized(CpuCulledRenderer::new(CpuCulledConfig::default()), 64);
    let views = 12;
    for k in 0..views {
        world.add_view([k as f32 * 100.0, 0.0, 20.0]);
    }
    frames(&mut world, 4);
    let start = LIVE.load(Ordering::Relaxed);
    let mut last = None;
    let (mut rows, mut peak) = (0, 0);
    for step in 1..=10 {
        if let Some(batch) = last {
            let cells = world.scene.cell_table_mut();
            world.batches.destroy(batch, world.frame, cells).unwrap();
            // The scene frees the old rows once no frame in flight reads them.
            frames(&mut world, 4);
        }
        let before = LIVE.load(Ordering::Relaxed);
        rows = 11_000 * step;
        let batch = world.batches.create(rows, false, false, 1, 1, 0.9).unwrap();
        let instances = world.batches.get_mut(batch).unwrap();
        instances.set_active_count(rows).unwrap();
        last = Some(batch);
        let made = LIVE.load(Ordering::Relaxed);
        PEAK.store(made, Ordering::Relaxed);
        frames(&mut world, 4);
        peak = PEAK.load(Ordering::Relaxed) - start - (made - before);
    }
    // The world's own view and the added ones each keep a list for each parity, a 4-byte word a
    // row. All the rest that the renderer keeps for the rows takes less than the lists do. With the
    // old lists beside the new ones, or a working space for each view, it would take far more.
    let lists = (views + 1) * 2 * rows as usize * 4;
    assert!(
        peak < lists * 2,
        "the last step took {peak} bytes at its most, and the views' lists hold {lists}"
    );
}
