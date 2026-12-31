//! The heap that the WebGL2 frame builder keeps, counted in live bytes by an allocator of the test
//! binary's own. The builder keeps a static batch's clusters at the batch's table slot, so a slot
//! whose batch is gone must give them back, and not wait for another batch to take the slot. Its
//! views cull one after another in one working space, so a view more adds its lists alone.

mod common;

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use common::{World, base_sphere};
use null3d_core::handle::Handle;
use null3d_core::instances::InstanceBatch;
use null3d_core::levels::Switch;
use null3d_core::scene::flags;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::{AddedRows, FrameBuilder, RecordError};
use null3d_render::view::ViewId;

/// The bytes that live on the heap.
static LIVE: AtomicUsize = AtomicUsize::new(0);

/// The most bytes that lived at once since a test last lowered it.
static PEAK: AtomicUsize = AtomicUsize::new(0);

/// The least bytes of an index list that the allocator refuses, or 0 to refuse none.
static REFUSED_LIST: AtomicUsize = AtomicUsize::new(0);

/// The lists of that size that the allocator still gives before it refuses the rest.
static LISTS_LEFT: AtomicUsize = AtomicUsize::new(0);

/// True once the allocator refused a list.
static REFUSED: AtomicBool = AtomicBool::new(false);

/// The bytes that may live at once before the allocator refuses more. Requests smaller than
/// [`SMALL`] still pass, as the engine's heap keeps room for them.
static MOST: AtomicUsize = AtomicUsize::new(usize::MAX);

/// The bytes under which a request always passes.
const SMALL: usize = 100_000;

/// Whether the allocator refuses a request of `size` bytes.
fn refuses(size: usize) -> bool {
    if size >= SMALL
        && LIVE.load(Ordering::Relaxed).saturating_add(size) > MOST.load(Ordering::Relaxed)
    {
        return true;
    }
    let list = REFUSED_LIST.load(Ordering::Relaxed);
    // The lists of one scene are nearly the same size, and one that grows asks for an eighth more.
    if list == 0 || !(list..list * 5 / 4).contains(&size) {
        return false;
    }
    let left = LISTS_LEFT.load(Ordering::Relaxed);
    if left > 0 {
        LISTS_LEFT.store(left - 1, Ordering::Relaxed);
        return false;
    }
    REFUSED.store(true, Ordering::Relaxed);
    true
}

/// Counts `size` bytes more.
fn add(size: usize) {
    let live = LIVE.fetch_add(size, Ordering::Relaxed) + size;
    PEAK.fetch_max(live, Ordering::Relaxed);
}

/// The system allocator, counting the bytes that live, and refusing what a test asks it to.
struct Live;

// SAFETY: every call passes its arguments on to the system allocator unchanged.
unsafe impl GlobalAlloc for Live {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if refuses(layout.size()) {
            return std::ptr::null_mut();
        }
        add(layout.size());
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
        unsafe { System.dealloc(ptr, layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        if size > layout.size() && refuses(size) {
            return std::ptr::null_mut();
        }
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

/// Adds a dynamic batch whose rows all lie at the origin and cast shadows. Its rows never come to
/// rest, so every view that sees the origin lists each of them.
fn add_seen_rows(world: &mut World<CpuCulledRenderer>) -> Handle {
    let batch = world.batches.create(ROWS, true, false, 1, 1, 0.9).unwrap();
    let rows = world.batches.get_mut(batch).unwrap();
    rows.set_active_count(ROWS).unwrap();
    rows.set_shadows(flags::CAST_SHADOWS);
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
    add_seen_rows(&mut world);
    frames(&mut world, 4);
    let before = LIVE.load(Ordering::Relaxed);
    let views = 4;
    for k in 0..views {
        world.add_view([k as f32 * 0.5, 0.0, 20.0]);
    }
    frames(&mut world, 4);
    let added = (LIVE.load(Ordering::Relaxed) - before) / views;
    // A view keeps the list of the rows it sees for each parity, a 4-byte word a row, with an
    // eighth to spare. Working space of its own would take half as much again.
    let lists = 2 * ROWS as usize * 4;
    assert!(
        (lists..lists * 11 / 8).contains(&added),
        "a view more adds {added} bytes, and its lists hold {lists}"
    );
}

/// The lists of a view hold what it sees, and not all the rows of the scene.
#[test]
fn a_view_that_sees_no_rows_takes_no_room_for_them() {
    let _alone = alone();
    let mut world = World::build_sized(CpuCulledRenderer::new(CpuCulledConfig::default()), 16);
    add_seen_rows(&mut world);
    frames(&mut world, 4);
    let before = LIVE.load(Ordering::Relaxed);
    let views = 4;
    for k in 0..views {
        world.add_view([5000.0 + k as f32, 0.0, 20.0]);
    }
    frames(&mut world, 4);
    let added = (LIVE.load(Ordering::Relaxed) - before) / views;
    let rows = ROWS as usize * 4;
    assert!(
        added < rows / 2,
        "a view that sees nothing adds {added} bytes, and a list of all rows takes {rows}"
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
        world.add_view([k as f32 * 0.5, 0.0, 20.0]);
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
        let batch = world.batches.create(rows, true, false, 1, 1, 0.9).unwrap();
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

/// Every view culls into a list of its own, so memory can refuse the list of any of them.
#[test]
fn a_frame_without_memory_for_one_views_list_fails_and_the_next_draws_whole() {
    let _alone = alone();
    let build = || {
        let mut world = World::build_sized(CpuCulledRenderer::new(CpuCulledConfig::default()), 16);
        world.add_view([1.0, 0.0, 20.0]);
        world.cast_sun_shadows(2);
        add_seen_rows(&mut world);
        world
    };
    let mut whole = build();
    frames(&mut whole, 4);
    // The views that see the batch list every row of it.
    let views = [ViewId::CAMERA, ViewId::from_place(1)]
        .into_iter()
        .chain([0, 1].map(ViewId::cascade));
    let full = views
        .filter(|&view| {
            let culled = whole.renderer.culled(whole.frame, view);
            culled.indices().len() >= ROWS as usize
        })
        .count();
    assert!(full >= 3, "{full} views list the batch");
    let list = ROWS as usize * 4;
    let mut refusals = 0;
    for given in 0.. {
        let mut world = build();
        LISTS_LEFT.store(given, Ordering::Relaxed);
        REFUSED.store(false, Ordering::Relaxed);
        REFUSED_LIST.store(list, Ordering::Relaxed);
        for _ in 0..2 {
            world.frame += 1;
            let recorded = world.try_record(true);
            let refused = REFUSED.load(Ordering::Relaxed);
            assert_eq!(
                refused,
                matches!(recorded, Err(RecordError::OutOfMemory { .. })),
                "{given} lists given: {recorded:?}"
            );
            assert_eq!(refused, world.renderer.list(world.frame).is_empty());
        }
        REFUSED_LIST.store(0, Ordering::Relaxed);
        frames(&mut world, 2);
        assert_eq!(
            world.renderer.visible_entries(world.frame),
            whole.renderer.visible_entries(whole.frame),
            "{given} lists given"
        );
        if !REFUSED.load(Ordering::Relaxed) {
            break;
        }
        refusals += 1;
    }
    // Each of these views keeps a list for each parity, and all share the working space.
    assert_eq!(refusals, full * 2 + 1);
}

/// Rows that pick levels list up to four words each in every view, and their own arrays come from
/// the same memory.
#[test]
fn room_for_a_batch_counts_every_word_of_its_rows_and_their_arrays() {
    let _alone = alone();
    let mut world = World::build_sized(CpuCulledRenderer::new(CpuCulledConfig::default()), 16);
    world.add_view([100.0, 0.0, 20.0]);
    let settings = world.renderer.settings_mut();
    let level = settings
        .meshes_mut()
        .add(&base_sphere(0.5, [6, 4]))
        .unwrap()
        + 1;
    settings
        .set_mesh_levels(2, &[level], &[0.1], &[Switch::Error], &[0], 0b10)
        .unwrap();
    frames(&mut world, 4);
    let sources = world.scene.capacity() + 1 + ROWS;
    let mut fits = |mesh: u32, bytes: usize, room: usize| {
        MOST.store(LIVE.load(Ordering::Relaxed) + room, Ordering::Relaxed);
        let added = AddedRows {
            rows: ROWS,
            mesh,
            bytes: bytes as u64,
        };
        let given = world.renderer.reserve_sources(sources, &added);
        MOST.store(usize::MAX, Ordering::Relaxed);
        given.is_ok()
    };
    // The lists of two views for two parities, and the working space of them all.
    let words = 5 * ROWS as usize * 4;
    let rows = ROWS as usize * 200;
    assert!(!fits(2, 0, 4 * words * 9 / 10));
    assert!(!fits(2, rows, 4 * words + rows / 2));
    assert!(fits(2, rows, 4 * words + rows + words / 2));
    // Rows of a mesh without levels list one word each.
    assert!(fits(1, rows, words + rows + words / 2));
}

/// The check for a new batch counts the new rows for every view, and the scene's own rows only for
/// the views that list them.
#[test]
fn room_for_a_batch_leaves_out_the_rows_that_no_view_sees() {
    let _alone = alone();
    let small = AddedRows {
        rows: ROWS / 16,
        mesh: 1,
        bytes: 0,
    };
    let mut world = World::build_sized(CpuCulledRenderer::new(CpuCulledConfig::default()), 16);
    add_seen_rows(&mut world);
    world.aim([5000.0, 0.0, 20.0], 0.0, 0.0);
    for k in 0..8 {
        world.add_view([5000.0 + k as f32, 0.0, 20.0]);
    }
    frames(&mut world, 4);
    let sources = world.scene.capacity() + 1 + ROWS + small.rows;
    // Room for the working space and for a small part of the lists of the whole scene.
    let room = 4 * ROWS as usize * 4;
    MOST.store(LIVE.load(Ordering::Relaxed) + room, Ordering::Relaxed);
    let given = world.renderer.reserve_sources(sources, &small);
    MOST.store(usize::MAX, Ordering::Relaxed);
    assert!(given.is_ok(), "{given:?}");
}

/// A batch joins a scene of many views while memory has less and less room for it. Either the call
/// that makes the batch refuses it, or a frame reports the full memory, or every frame draws. A frame
/// that failed draws once memory is free again.
#[test]
fn a_batch_that_memory_cannot_hold_stops_frames_with_an_error_at_every_size_of_memory() {
    let _alone = alone();
    let rows = 2 * ROWS;
    let mut seen = [0; 3];
    for step in 0..120 {
        let mut world = World::build_sized(CpuCulledRenderer::new(CpuCulledConfig::default()), 64);
        for k in 0..12 {
            world.add_view([k as f32 * 0.5, 0.0, 20.0]);
        }
        frames(&mut world, 4);
        MOST.store(
            LIVE.load(Ordering::Relaxed) + step * 400_000,
            Ordering::Relaxed,
        );
        let added = AddedRows {
            rows,
            mesh: 1,
            bytes: u64::from(rows) * InstanceBatch::row_bytes(false),
        };
        let sources = world.scene.capacity() + 1 + rows;
        let batch = match world.renderer.reserve_sources(sources, &added) {
            Ok(()) => world.batches.create(rows, false, false, 1, 1, 0.9).ok(),
            Err(_) => None,
        };
        let Some(batch) = batch else {
            MOST.store(usize::MAX, Ordering::Relaxed);
            seen[0] += 1;
            continue;
        };
        let instances = world.batches.get_mut(batch).unwrap();
        instances.set_active_count(rows).unwrap();
        // Every other step mirrors every other row, so the layout keeps a bucket for each row.
        if step % 2 == 1 {
            (instances.scales_mut().chunks_mut(6)).for_each(|pair| pair[0] = -1.0);
        }
        let mut failed = false;
        for k in 0..4 {
            world.frame += 1;
            if let Err(error) = world.try_record(k == 0 || failed) {
                assert!(
                    matches!(error, RecordError::OutOfMemory { .. }),
                    "{error:?}"
                );
                assert!(world.renderer.list(world.frame).is_empty());
                failed = true;
            }
        }
        MOST.store(usize::MAX, Ordering::Relaxed);
        seen[if failed { 1 } else { 2 }] += 1;
        frames(&mut world, 2);
        assert!(world.renderer.visible_entries(world.frame).unwrap() > 0);
    }
    // The steps start below the room that the batch needs, and end above it.
    assert!(
        seen[0] > 0 && seen[2] > 0,
        "refused, failed, drawn: {seen:?}"
    );
}

/// A page may make and destroy a batch again and again between two frames. Only the batches that
/// still live count toward the room that the next frame needs.
#[test]
fn a_batch_that_is_gone_before_the_next_frame_takes_no_room() {
    let _alone = alone();
    let mut world = World::build_sized(CpuCulledRenderer::new(CpuCulledConfig::default()), 64);
    for k in 0..12 {
        world.add_view([k as f32 * 100.0, 0.0, 20.0]);
    }
    frames(&mut world, 4);
    let added = AddedRows {
        rows: ROWS,
        mesh: 1,
        bytes: u64::from(ROWS) * InstanceBatch::row_bytes(false),
    };
    let sources = world.scene.capacity() + 1 + ROWS;
    // The lists of every view for two parities, their working space and the rows, with a quarter
    // to spare.
    let room = (27 * ROWS as usize * 4 + added.bytes as usize) * 5 / 4;
    MOST.store(LIVE.load(Ordering::Relaxed) + room, Ordering::Relaxed);
    let mut refused = Vec::new();
    // The readings have their room before the first one, so they never count themselves.
    let mut held = Vec::with_capacity(20);
    for k in 1..=20 {
        if world.renderer.reserve_sources(sources, &added).is_err() {
            refused.push(k);
        }
        let batch = Handle::from_raw(k);
        world.renderer.note_added(batch, &added);
        world.renderer.note_removed(batch);
        held.push(LIVE.load(Ordering::Relaxed));
    }
    // A batch that lives still counts: many of them do not fit together.
    for k in 21..=40 {
        world.renderer.note_added(Handle::from_raw(k), &added);
    }
    let together = world.renderer.reserve_sources(sources, &added);
    MOST.store(usize::MAX, Ordering::Relaxed);
    assert_eq!(refused, [0; 0]);
    assert_eq!(held.first(), held.last(), "the working space grew");
    assert!(together.is_err());
}
