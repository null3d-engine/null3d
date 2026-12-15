//! The memory of a native library: one range of addresses, as a module's memory is one array.
//!
//! The range is as long as a 32-bit address reaches, and it is reserved whole before its first use.
//! Reserving takes address space and no memory. The heap makes its pages usable as it grows, so the
//! base never moves and a pointer into the range stays good.
//!
//! The range starts at a multiple of 4 GiB. The low 32 bits of a pointer into it are then the byte's
//! place in the range. So a cast to a 32-bit number, which gives the address in a module's memory,
//! gives it here too.
//!
//! The first page stays out of the heap. No allocation has the address 0, which means a failure, or
//! the small addresses that empty arrays have.

use core::ptr;
use core::sync::atomic::{AtomicU32, AtomicUsize, Ordering};

use null3d_core::alloc::{memory_maximum, set_memory_range};

use super::{MOST_PAGES, PAGE, bytes};

#[cfg(not(all(unix, target_pointer_width = "64")))]
compile_error!(
    "the native heap needs a 64-bit Unix system, whose address space holds a 4 GiB range"
);

/// The bytes that the range reserves.
const LENGTH: usize = 1 << 32;
/// The pages at the start of the range that the heap never hands out.
pub const START: u32 = 1;

/// Where the range starts, or 0 before it is reserved.
static BASE: AtomicUsize = AtomicUsize::new(0);
/// The usable pages at the start of the range.
static PAGES: AtomicU32 = AtomicU32::new(START);

/// Reserves the range at its first call, and returns where it starts, or none when the system
/// refuses. Call it under the heap's lock.
pub fn reserve() -> Option<usize> {
    let base = BASE.load(Ordering::Relaxed);
    if base != 0 {
        return Some(base);
    }
    // Twice the length holds a whole range that starts at a multiple of the length.
    // SAFETY: a new private mapping, at a place that the system picks, touches no other memory.
    let found = unsafe {
        libc::mmap(
            ptr::null_mut(),
            2 * LENGTH,
            libc::PROT_NONE,
            libc::MAP_PRIVATE | libc::MAP_ANON | libc::MAP_NORESERVE,
            -1,
            0,
        )
    };
    if found == libc::MAP_FAILED {
        return None;
    }
    let found = found as usize;
    let base = found.next_multiple_of(LENGTH);
    let (before, after) = (base - found, found + LENGTH - base);
    // SAFETY: both parts belong to the mapping above, outside the range, and nothing uses them.
    unsafe {
        if before > 0 {
            libc::munmap(found as *mut libc::c_void, before);
        }
        if after > 0 {
            libc::munmap((base + LENGTH) as *mut libc::c_void, after);
        }
    }
    if !commit(base, 0, START) {
        // SAFETY: the range is the mapping's rest, and nothing uses it.
        unsafe { libc::munmap(base as *mut libc::c_void, LENGTH) };
        return None;
    }
    BASE.store(base, Ordering::Relaxed);
    set_memory_range(base, bytes(START));
    Some(base)
}

/// Makes `pages` pages of the range that starts at `base` usable, from page `first` on. They hold
/// zeros. Returns false when the system refuses.
fn commit(base: usize, first: u32, pages: u32) -> bool {
    // SAFETY: the pages lie in the reserved range.
    unsafe {
        libc::mprotect(
            (base + first as usize * PAGE) as *mut libc::c_void,
            pages as usize * PAGE,
            libc::PROT_READ | libc::PROT_WRITE,
        ) == 0
    }
}

/// The usable pages.
pub fn pages() -> u32 {
    PAGES.load(Ordering::Acquire)
}

/// True once the range is reserved, and its base is known.
pub fn reserved() -> bool {
    BASE.load(Ordering::Relaxed) != 0
}

/// Makes `pages` more pages usable, and returns the count before, or none past the declared maximum
/// or the range's end, or when the system refuses. Only the heap calls it, under its lock.
pub fn grow(pages: u32) -> Option<u32> {
    let base = reserve()?;
    let before = PAGES.load(Ordering::Relaxed);
    let after = before.checked_add(pages).filter(|&n| n <= MOST_PAGES)?;
    let maximum = memory_maximum();
    if maximum > 0 && bytes(after) > maximum {
        return None;
    }
    if pages > 0 && !commit(base, before, pages) {
        return None;
    }
    PAGES.store(after, Ordering::Release);
    set_memory_range(base, bytes(after));
    Some(before)
}

/// The pointer to the byte at `place` in the range, which the heap reserves before it asks.
pub fn at(place: usize) -> *mut u8 {
    (BASE.load(Ordering::Relaxed) + place) as *mut u8
}
