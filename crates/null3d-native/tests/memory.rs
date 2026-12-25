//! The memory of the native library: the range that holds it, its growth, its limit, and the engines
//! and job workers that live in it one after another. Each test leaves no engine and no limit behind,
//! because one process has one range and one engine, and the tests run in any order.

#![allow(clippy::disallowed_methods)] // Native job workers are threads.

use std::sync::Mutex;
use std::thread;

use null3d_core::CoreError;
use null3d_core::alloc::address;
use null3d_native::*;

/// The tests share the process's engine and its memory's limit, so one runs at a time.
static ALONE: Mutex<()> = Mutex::new(());

const MIB: usize = 1 << 20;

/// The code of a call that has no engine, or of a second engine.
const NOT_READY: u32 = 1403;

/// Creates an engine with `workers` job workers and room for the usual start.
fn start(workers: u32) -> u32 {
    null3d_initEngine(
        workers, 0, 64, 1024, 0, true, 0, 4096, 0x11, false, 2, false, true, false, 0, 1, false,
        false, false, false, 16,
    )
}

/// Records frame `frame` of an empty scene, and returns its code.
fn frame(frame: u32) -> u32 {
    assert_eq!(null3d_beginFrame(frame, 16 * frame, 16_000, true), 0);
    assert_eq!(null3d_updateTransforms(), 0);
    assert_eq!(null3d_updateBatches(frame), 0);
    null3d_recordFrame(frame, 640, 480, 1000, frame, 1)
}

/// Starts the threads of `workers` job workers, whose loops return what ended them.
fn threads(workers: u32) -> Vec<thread::JoinHandle<u32>> {
    (0..workers)
        .map(|index| thread::spawn(move || null3d_jobWorkerLoop(index)))
        .collect()
}

#[test]
fn the_range_starts_at_a_multiple_of_its_length_and_stays_there_as_it_grows() {
    let _alone = ALONE.lock();
    let base = null3d_memory_base();
    assert_eq!(base as usize % (1 << 32), 0);
    let before = null3d_memory_size();
    let mut blocks = Vec::new();
    while null3d_memory_size() == before {
        blocks.push(vec![0u8; 64 * MIB]);
    }
    assert_eq!(null3d_memory_base(), base);
    let block = blocks.last_mut().unwrap();
    assert!(block.iter().all(|&byte| byte == 0));
    block[17] = 7;
    // SAFETY: the address names a byte of the block, which is inside the range.
    assert_eq!(unsafe { *base.add(address(block) as usize + 17) }, 7);
}

#[test]
fn an_address_past_half_the_range_keeps_every_bit() {
    let _alone = ALONE.lock();
    // Only the written pages take memory.
    let mut block: Vec<u8> = Vec::with_capacity((2 << 30) + 64 * MIB);
    let last = block.capacity() - 1;
    // SAFETY: the last byte of the capacity.
    unsafe { block.as_mut_ptr().add(last).write(9) };
    // SAFETY: that byte has its value.
    let end = address(unsafe { std::slice::from_raw_parts(block.as_ptr().add(last), 1) });
    assert!(end > 1 << 31, "{end}");
    // SAFETY: the address names that byte.
    assert_eq!(unsafe { *null3d_memory_base().add(end as usize) }, 9);
}

#[test]
fn a_request_longer_than_the_range_is_refused() {
    let _alone = ALONE.lock();
    let mut block: Vec<u8> = Vec::new();
    assert!(block.try_reserve_exact(5 << 30).is_err());
}

#[test]
fn a_full_heap_stops_the_frame_with_its_error_and_draws_again_after_a_free() {
    let _alone = ALONE.lock();
    null3d_setMemoryMaximum((null3d_memory_size() as usize / MIB + 128) as u32);
    assert_eq!(start(0), 0);
    assert!(null3d_heapRoom() > 0.0);
    assert!(null3d_fillHeapForTest(true));
    assert_eq!(frame(1), CoreError::OUT_OF_MEMORY);
    assert_eq!(null3d_lastErrorCode(), CoreError::OUT_OF_MEMORY);
    // The fill keeps the heap full, but the frame tried to take the reserve back, and another thread
    // of this process, such as the test harness, may have allocated memory that let it. Filling again
    // spends the reserve once more while the filled chunks still stand.
    assert!(null3d_fillHeapForTest(true));
    null3d_fillHeapForTest(false);
    // The frame after the free takes the heap's reserve back, and the next one draws.
    assert_eq!(frame(2), CoreError::OUT_OF_MEMORY);
    assert_eq!(frame(3), 0);
    null3d_destroyEngine();
    null3d_stop_job_workers();
    null3d_setMemoryMaximum(0);
}

#[test]
fn engines_with_other_counts_of_job_workers_follow_one_another() {
    let _alone = ALONE.lock();
    for workers in [2, 2, 4, 0, 1] {
        assert_eq!(start(workers), 0, "{}", null3d_lastErrorCode());
        // One engine runs at a time.
        assert_eq!(start(workers), NOT_READY);
        let threads = threads(workers);
        null3d_wake_job_workers();
        for index in 0..workers {
            null3d_callJobWorker(index);
        }
        // A call ends a worker's loop, and the worker comes back when its work is done.
        for (index, thread) in threads.into_iter().enumerate() {
            assert_eq!(thread.join().unwrap(), 1);
            null3d_jobWorkerCallDone(index as u32);
        }
        let threads = self::threads(workers);
        null3d_stop_job_workers();
        for thread in threads {
            assert_eq!(thread.join().unwrap(), 0);
        }
        null3d_destroyEngine();
    }
}

#[test]
fn engines_that_follow_one_another_take_no_more_memory_each() {
    let _alone = ALONE.lock();
    let run = || {
        assert_eq!(start(2), 0, "{}", null3d_lastErrorCode());
        let threads = threads(2);
        null3d_stop_job_workers();
        for thread in threads {
            assert_eq!(thread.join().unwrap(), 0);
        }
        null3d_destroyEngine();
        null3d_engine::heap::bytes_in_use()
    };
    // The job system of the engine that ran last stays until the next one starts.
    let one = run();
    let mut last = one;
    for _ in 0..8 {
        last = run();
    }
    // The test harness allocates too, though far less than one job system for each engine.
    assert!(
        last < one + 16 * 1024,
        "{one} bytes after one engine, {last} after nine"
    );
}

#[test]
fn text_is_good_until_the_same_threads_next_text() {
    let version = null3d_engineVersion();
    thread::spawn(|| null3d_engineVersion().length)
        .join()
        .unwrap();
    // SAFETY: this thread has asked for no other text since.
    let text = unsafe { std::slice::from_raw_parts(version.bytes, version.length) };
    assert_eq!(text, env!("CARGO_PKG_VERSION").as_bytes());
}
