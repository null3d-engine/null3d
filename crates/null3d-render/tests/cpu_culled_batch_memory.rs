//! The heap that the WebGL2 frame builder keeps for a static batch that the page destroyed. The
//! builder keeps a static batch's clusters at the batch's table slot, so a slot whose batch is gone
//! must give them back, and not wait for another batch to take the slot. The test binary counts
//! the bytes that live on the heap with an allocator of its own.

mod common;

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};

use common::World;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};

/// The bytes that live on the heap.
static LIVE: AtomicUsize = AtomicUsize::new(0);

/// The system allocator, counting the bytes that live.
struct Live;

// SAFETY: every call passes its arguments on to the system allocator unchanged.
unsafe impl GlobalAlloc for Live {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        LIVE.fetch_add(layout.size(), Ordering::Relaxed);
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
        unsafe { System.dealloc(ptr, layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        LIVE.fetch_add(size, Ordering::Relaxed);
        LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
        unsafe { System.realloc(ptr, layout, size) }
    }
}

#[global_allocator]
static ALLOCATOR: Live = Live;

/// The rows of the static batch.
const ROWS: u32 = 50_000;

/// Records `frames` frames, the first with a change to the scene's structure.
fn frames(world: &mut World<CpuCulledRenderer>, frames: u32) {
    for k in 0..frames {
        world.frame += 1;
        world.record(k == 0);
    }
}

#[test]
fn a_destroyed_static_batch_gives_back_its_clusters() {
    let mut world = World::build_sized(CpuCulledRenderer::new(CpuCulledConfig::default()), 16);
    frames(&mut world, 3);
    let before = LIVE.load(Ordering::Relaxed);
    let batch = world.spread(0, ROWS, 7);
    world
        .batches
        .get_mut(batch)
        .unwrap()
        .set_active_count(ROWS)
        .unwrap();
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
