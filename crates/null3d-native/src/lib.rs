//! The engine as a native library with a C interface, for every platform with an app.
//!
//! `include/null3d.h` describes the interface. It has a function for each of the engine's calls,
//! which `build.rs` writes from the calls' Rust signatures, and a few that only a native program
//! needs, which this file holds. Nothing here calls a platform's own interface: a program gives the core its clock, its job
//! workers' threads and its log through [`null3d_set_host`].

#[cfg(feature = "web-math")]
mod math;

mod sound;

use std::alloc::{GlobalAlloc, Layout};
use std::cell::RefCell;

use null3d_engine::heap::{self, HEAP};
use null3d_engine::host::{self, Host};

/// The library's allocator: the engine's heap, so that every array of the engine lies in the range
/// whose places the interface gives as addresses.
struct EngineHeap;

#[global_allocator]
static ALLOCATOR: EngineHeap = EngineHeap;

// SAFETY: every call goes to the engine's heap, which is an allocator.
unsafe impl GlobalAlloc for EngineHeap {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        unsafe { HEAP.alloc(layout) }
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        unsafe { HEAP.alloc_zeroed(layout) }
    }

    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        unsafe { HEAP.dealloc(at, layout) }
    }

    unsafe fn realloc(&self, at: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        unsafe { HEAP.realloc(at, layout, size) }
    }
}

/// Text that the core returns, which the calling thread's [`TEXT`] owns.
#[repr(C)]
pub struct Text {
    pub bytes: *const u8,
    pub length: usize,
}

thread_local! {
    /// The text that this thread's last call returned.
    static TEXT: RefCell<String> = const { RefCell::new(String::new()) };
}

/// Keeps `text` for the caller until this thread's next text.
fn given(text: String) -> Text {
    TEXT.with_borrow_mut(|kept| {
        *kept = text;
        Text {
            bytes: kept.as_ptr(),
            length: kept.len(),
        }
    })
}

/// An array that a caller passes as a pointer and a count. The pointer may be null when the count is
/// 0.
///
/// # Safety
///
/// A count other than 0 comes with a pointer to that many values, which nothing writes during `'a`.
unsafe fn taken<'a, T>(values: *const T, count: usize) -> &'a [T] {
    if count == 0 {
        return &[];
    }
    // SAFETY: the caller's promise.
    unsafe { std::slice::from_raw_parts(values, count) }
}

#[unsafe(no_mangle)]
pub extern "C" fn null3d_set_host(host: Host) -> bool {
    host::set_host(host)
}

#[unsafe(no_mangle)]
pub extern "C" fn null3d_memory_base() -> *mut u8 {
    heap::range_base().unwrap_or(0) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn null3d_memory_size() -> u64 {
    heap::range_size()
}

#[unsafe(no_mangle)]
pub extern "C" fn null3d_stop_job_workers() {
    null3d_engine::host::stop_job_workers();
}

#[unsafe(no_mangle)]
pub extern "C" fn null3d_wake_job_workers() {
    null3d_engine::host::wake_job_workers();
}

/// The engine's calls, which `build.rs` writes.
#[allow(
    non_snake_case,
    clippy::missing_safety_doc,
    clippy::too_many_arguments,
    reason = "each has its call's name in JavaScript and its arguments, and the header documents it"
)]
mod calls {
    include!(concat!(env!("OUT_DIR"), "/calls.rs"));
}
pub use calls::*;

#[cfg(test)]
mod tests {
    /// The header in `include/` is the one that the engine's calls give now.
    #[test]
    fn the_header_is_current() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/include/null3d.h");
        let expected = include_str!(concat!(env!("OUT_DIR"), "/null3d.h"));
        if std::env::var_os("NULL3D_UPDATE_GENERATED").is_some() {
            std::fs::write(path, expected).unwrap();
        }
        let actual = std::fs::read_to_string(path).unwrap_or_default();
        assert!(
            actual == expected,
            "{path} is out of date: run `NULL3D_UPDATE_GENERATED=1 cargo test -p null3d-native`"
        );
    }
}
