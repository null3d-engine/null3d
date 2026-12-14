//! The heap: dlmalloc behind a spin lock, as the standard library's allocator on this target is, with
//! two additions.
//!
//! A plain `push` cannot report a refused request, so a refusal would trap. The heap therefore keeps
//! room that only small requests may take: the last pages under the memory's declared maximum, which
//! cost nothing until they are used, and a small block that it holds, for a browser that refuses to
//! grow the memory before its maximum. A small request that needs that room still succeeds. Frames
//! then read `reserve_spent` and stop with E1109. A larger request reports its refusal.
//!
//! The memory never shrinks, so the kept pages that a spent reserve grew into stay part of the heap.
//! Each stopped frame tries to take the reserve back whole: the heap's own block, and blocks that
//! stand in for those pages. A block is at most as large as the largest small request, and needs
//! only a free run of its own size. Once fewer kept pages than the largest small request are left, a
//! block of that size stands in for them, so the reserve still carries such a request. A block comes
//! from free memory that the heap already holds, such as memory that the page has freed, or from
//! growth that leaves the kept pages whole. The largest blocks come first, so a smaller one never
//! splits the run that a larger one needs. Once the heap holds every block, the frames after it draw.
//!
//! A memory can grow to 4 GiB, which a 32-bit size cannot count, so the heap counts the memory's size
//! and its ends in 64 bits.
//!
//! The page keeps the shared memory of an engine that stopped and gives it to the next engine, so a
//! threaded core can start in a memory that has already grown. The page clears the memory's static
//! part first, so the core copies its data again as in a new memory. The heap's first request for
//! memory then takes the pages above the static part, which the last engine's heap used, and clears
//! them. Without that, every reuse would grow the memory past the last engine's heap, until it reached
//! its maximum.
//!
//! Some Safari releases keep, on each thread, the memory size that the thread last saw: when another
//! thread grows the shared memory, this thread's `memory.size`, `memory.copy` and `memory.fill` still
//! use the old size, so a copy or a fill past it traps as an out-of-bounds access. Only a growth that
//! the thread makes itself brings its size up to date; a growth of nothing does not. The heap therefore
//! records how far the memory that it handed out reaches. A thread whose own size ends before that
//! grows the memory by one page, at each request and when [`refresh_view`] asks. The heap keeps those
//! pages at the memory's end and hands them out first at its next growth, so they cost nothing. They
//! do not move the recorded end, so one thread's page never makes the others grow one. Where every
//! thread sees the memory's size at once, no thread ever falls behind and nothing grows.
//!
//! A native library runs the same heap over a range of addresses that it reserves (the `range`
//! module). A full heap there refuses the same requests and stops the same frames.

use core::cell::UnsafeCell;
use core::mem;
use core::ptr;
use core::sync::atomic::{AtomicBool, AtomicI32, AtomicU32, AtomicU64, Ordering};
use std::alloc::{GlobalAlloc, Layout};

use dlmalloc::{Allocator, Dlmalloc};
use null3d_core::alloc::{HEAP_RESERVE, memory_maximum};

/// The size of a WebAssembly page.
const PAGE: usize = 64 * 1024;
/// The most pages that a memory holds: 4 GiB, the largest maximum that a page can declare.
const MOST_PAGES: u32 = 1 << 16;
/// The largest request that may take the reserve. The frame's plain pushes all fit under it, and a
/// layout's rebuild, which can ask for more, checks its room first.
const SMALL_REQUEST: usize = 4 << 20;
/// The block that the heap holds for a browser that refuses growth before the maximum.
const HELD_BLOCK: usize = 2 << 20;
/// The blocks that the heap holds at most: its own block, and two that stand in for the kept pages.
const HELD_BLOCKS: usize = 3;
/// The alignment of the blocks that the heap holds: no more than the allocator's own, so that a
/// block needs a free run of only its own size.
const HELD_ALIGN: usize = 8;
// Two blocks of a small request's size stand in for every kept page.
const _: () = assert!(HEAP_RESERVE <= 2 * SMALL_REQUEST as u64);
// A memory that has grown to its largest ends at 4 GiB, which only a 64-bit count holds.
const _: () = assert!(bytes(MOST_PAGES) == 1 << 32);
/// True while a small request has spent the reserve, which also lets the memory grow into its last
/// pages.
static RESERVE_SPENT: AtomicBool = AtomicBool::new(false);
/// The end of the memory that the heap has handed out, in bytes: no allocation reaches past it.
/// Zero before the heap's first request.
static TAKEN_END: AtomicU64 = AtomicU64::new(0);
/// The first of the pages at the memory's end that threads grew only to bring their own view of the
/// memory's size up to date. The heap hands them out first at its next growth. It and the count
/// below change only under the heap's lock.
static SPARE_FIRST: AtomicU32 = AtomicU32::new(0);
/// The number of those pages.
static SPARE_PAGES: AtomicU32 = AtomicU32::new(0);
/// The bytes that the allocations hold now, as their requests asked. The allocator's own records,
/// the gaps between blocks and the blocks that the heap holds for small requests are not in it. It
/// changes only under the heap's lock.
static IN_USE: AtomicU64 = AtomicU64::new(0);
/// The pages that wasm-bindgen adds after the linker's memory, for its thread counter, its lock and
/// the stack that a new thread uses while it allocates its own. The build checks the count.
#[cfg(target_feature = "atomics")]
const BINDGEN_PAGES: usize = 1;

/// The bytes in `pages` pages.
const fn bytes(pages: u32) -> u64 {
    pages as u64 * PAGE as u64
}

/// The address of page `page`, which starts below the memory's end.
fn place(page: u32) -> usize {
    page as usize * PAGE
}

/// The memory that the heap grows: the module's own memory, where an address is a byte's place in it.
#[cfg(target_arch = "wasm32")]
mod memory {
    use core::arch::wasm32;

    /// The memory's size in pages, as this thread sees it.
    pub fn pages() -> u32 {
        wasm32::memory_size(0) as u32
    }

    /// Grows the memory by `pages` pages, and returns its size in pages before, or none when the
    /// browser refuses.
    pub fn grow(pages: u32) -> Option<u32> {
        let before = wasm32::memory_grow(0, pages as usize);
        (before != usize::MAX).then_some(before as u32)
    }

    /// The pointer to the byte at `place` in the memory.
    pub fn at(place: usize) -> *mut u8 {
        place as *mut u8
    }
}

#[cfg(not(any(target_arch = "wasm32", test)))]
mod range;
#[cfg(not(any(target_arch = "wasm32", test)))]
use range as memory;

/// A memory for the host's tests: a buffer that grows page by page up to its end, as a module's
/// memory grows up to its declared maximum. The memory starts some pages in, as a module's memory
/// starts with its static part, so a small buffer can bring the memory's end up to 4 GiB.
#[cfg(all(not(target_arch = "wasm32"), test))]
mod memory {
    use std::alloc::{Layout, alloc_zeroed};
    use std::sync::OnceLock;
    use std::sync::atomic::{AtomicU32, Ordering};

    use super::PAGE;

    /// The pages that the buffer holds, which the memory cannot grow past.
    pub const PAGES: u32 = 512;
    /// The pages before the buffer, which the heap never hands out.
    static START: AtomicU32 = AtomicU32::new(0);
    /// The pages that the memory has grown by.
    static GROWN: AtomicU32 = AtomicU32::new(0);
    /// The buffer's address, from the host's own allocator.
    static BUFFER: OnceLock<usize> = OnceLock::new();

    fn buffer() -> usize {
        *BUFFER.get_or_init(|| {
            let layout =
                Layout::from_size_align(PAGES as usize * PAGE, PAGE).expect("a valid layout");
            // SAFETY: the layout's size is not zero.
            let buffer = unsafe { alloc_zeroed(layout) };
            assert!(!buffer.is_null(), "the host refused the test's memory");
            buffer as usize
        })
    }

    /// The pages before the buffer.
    pub fn start() -> u32 {
        START.load(Ordering::Relaxed)
    }

    pub fn pages() -> u32 {
        START.load(Ordering::Relaxed) + GROWN.load(Ordering::Relaxed)
    }

    /// Grows the memory as a module's memory grows. Only the heap grows it, under its lock.
    pub fn grow(pages: u32) -> Option<u32> {
        let grown = GROWN.load(Ordering::Relaxed);
        if grown + pages > PAGES {
            return None;
        }
        GROWN.store(grown + pages, Ordering::Relaxed);
        Some(START.load(Ordering::Relaxed) + grown)
    }

    pub fn at(place: usize) -> *mut u8 {
        (buffer() + place - START.load(Ordering::Relaxed) as usize * PAGE) as *mut u8
    }

    /// Empties the memory, which then starts `start` pages in. The pages that it held are cleared,
    /// as a new memory's are.
    pub fn reset(start: u32) {
        let grown = GROWN.swap(0, Ordering::Relaxed) as usize;
        // SAFETY: the buffer holds every page that the memory grew.
        unsafe { core::ptr::write_bytes(buffer() as *mut u8, 0, grown * PAGE) };
        START.store(start, Ordering::Relaxed);
    }
}

#[cfg(target_feature = "atomics")]
unsafe extern "C" {
    /// The end of the memory that the linker lays out: the static data and the main stack.
    static __heap_end: u8;
}

#[cfg(target_feature = "atomics")]
/// Where the heap starts: after the linker's memory and the pages that wasm-bindgen adds.
fn heap_start() -> usize {
    (&raw const __heap_end as usize).next_multiple_of(PAGE) + BINDGEN_PAGES * PAGE
}

/// Where the heap's memory starts, in bytes: the static part lies below it.
#[cfg(target_feature = "atomics")]
fn heap_floor() -> u64 {
    heap_start() as u64
}

/// A single-threaded module declares no maximum, so the room never reads its static part.
#[cfg(all(not(target_feature = "atomics"), target_arch = "wasm32"))]
fn heap_floor() -> u64 {
    0
}

/// The test's memory starts after the pages before its buffer.
#[cfg(all(not(target_arch = "wasm32"), test))]
fn heap_floor() -> u64 {
    bytes(memory::start())
}

/// The native range keeps its first pages out of the heap.
#[cfg(not(any(target_arch = "wasm32", test)))]
fn heap_floor() -> u64 {
    bytes(memory::START)
}

#[cfg(target_feature = "atomics")]
/// The pages that a reused memory has above the static part, cleared, and grown when they hold fewer
/// than `size` bytes. None in a new memory, which has no pages above it yet.
fn reclaim(size: usize) -> Option<(*mut u8, usize, u32)> {
    let start = heap_start();
    let end = bytes(memory::pages());
    if end <= start as u64 {
        return None;
    }
    // Less than 4 GiB, as the static part lies below it.
    let held = (end - start as u64) as usize;
    // Pages that the heap had are cleared, as dlmalloc takes new pages to hold zeros.
    // SAFETY: no allocation lies above the static part before the heap's first request, and the
    // page cleared the static part only once no thread of the last engine ran.
    unsafe { ptr::write_bytes(memory::at(start), 0, held) };
    let short = size.saturating_sub(held).div_ceil(PAGE) as u32;
    let grown = if short > 0 && memory::grow(short).is_some() {
        short as usize * PAGE
    } else {
        0
    };
    Some(hand_out(start, held + grown))
}

/// Gives the allocator `len` bytes at `start` and records how far the heap's memory reaches.
fn hand_out(start: usize, len: usize) -> (*mut u8, usize, u32) {
    TAKEN_END.fetch_max(start as u64 + len as u64, Ordering::Release);
    (memory::at(start), len, 0)
}

/// The end of the memory in bytes, as far as the heap knows it: this thread's view of its size, or
/// the end of the spare pages, which other threads may have grown past that view.
fn memory_end() -> u64 {
    let spare_end =
        bytes(SPARE_FIRST.load(Ordering::Relaxed) + SPARE_PAGES.load(Ordering::Relaxed));
    bytes(memory::pages()).max(spare_end)
}

/// True when this thread's view of the memory's size ends before the memory that the heap handed out.
fn behind() -> bool {
    bytes(memory::pages()) < TAKEN_END.load(Ordering::Acquire)
}

/// Brings this thread's view of the memory's size up to date when it is behind, by growing the
/// memory by one page on this thread. The page joins the spare pages. Call it under the heap's lock.
fn refresh_locked() {
    if !behind() {
        return;
    }
    let Some(before) = memory::grow(1) else {
        return;
    };
    let first = SPARE_FIRST.load(Ordering::Relaxed);
    let spare = SPARE_PAGES.load(Ordering::Relaxed);
    if spare > 0 && first + spare == before {
        SPARE_PAGES.store(spare + 1, Ordering::Relaxed);
    } else {
        SPARE_FIRST.store(before, Ordering::Relaxed);
        SPARE_PAGES.store(1, Ordering::Relaxed);
    }
}

/// Brings this thread's view of the memory's size up to date, so that it can copy and fill memory
/// that another thread allocated. A thread calls it before it uses what another thread handed it.
pub fn refresh_view() {
    if behind() {
        HEAP.with(|_| ());
    }
}

/// Whether growing by `pages` would take the pages kept for small requests, while they are still kept.
fn takes_kept_pages(pages: u32) -> bool {
    let maximum = memory_maximum();
    let grown = memory_end() + bytes(pages);
    maximum > 0 && !RESERVE_SPENT.load(Ordering::Relaxed) && grown + HEAP_RESERVE > maximum
}

/// Grows the memory by enough pages for `size` bytes, as the standard system part does, after the
/// spare pages at its end. Under the heap's lock.
fn grow(size: usize) -> (*mut u8, usize, u32) {
    let refused = (ptr::null_mut(), 0, 0);
    // A size of more pages than any memory holds cannot fit.
    let Ok(pages) = u32::try_from(size.div_ceil(PAGE)) else {
        return refused;
    };
    let first = SPARE_FIRST.load(Ordering::Relaxed);
    let spare = SPARE_PAGES.load(Ordering::Relaxed);
    let len = pages as usize * PAGE;
    let region = if spare >= pages {
        SPARE_FIRST.store(first + pages, Ordering::Relaxed);
        SPARE_PAGES.store(spare - pages, Ordering::Relaxed);
        hand_out(place(first), len)
    } else {
        let extra = pages - spare;
        if takes_kept_pages(extra) {
            return refused;
        }
        let Some(before) = memory::grow(extra) else {
            return refused;
        };
        SPARE_PAGES.store(0, Ordering::Relaxed);
        if first + spare == before {
            hand_out(place(first), len)
        } else {
            // Something outside the heap grew the memory after the spare pages, which are left
            // where they are: the rest comes from growing again, straight after this growth.
            if spare > 0 && memory::grow(spare) != Some(before + extra) {
                return refused;
            }
            hand_out(place(before), len)
        }
    };
    // Spare pages that another thread grew can lie past this thread's view of the memory.
    refresh_locked();
    region
}

/// The system part of the heap: it grows the memory, after a first request that takes the pages
/// of a reused memory.
struct Pages {
    #[cfg(target_feature = "atomics")]
    first_done: AtomicBool,
}

impl Pages {
    const fn new() -> Self {
        Self {
            #[cfg(target_feature = "atomics")]
            first_done: AtomicBool::new(false),
        }
    }
}

// SAFETY: each region it hands out is memory that no allocation holds, and it never frees one.
unsafe impl Allocator for Pages {
    fn alloc(&self, size: usize) -> (*mut u8, usize, u32) {
        #[cfg(target_feature = "atomics")]
        if !self.first_done.swap(true, Ordering::Relaxed)
            && let Some(region) = reclaim(size)
        {
            return region;
        }
        grow(size)
    }

    fn remap(&self, _ptr: *mut u8, _old_size: usize, _new_size: usize, _can_move: bool) -> *mut u8 {
        ptr::null_mut()
    }

    fn free_part(&self, _ptr: *mut u8, _old_size: usize, _new_size: usize) -> bool {
        false
    }

    fn free(&self, _ptr: *mut u8, _size: usize) -> bool {
        false
    }

    fn can_release_part(&self, _flags: u32) -> bool {
        false
    }

    fn allocates_zeros(&self) -> bool {
        true
    }

    fn page_size(&self) -> usize {
        PAGE
    }
}

/// A block that the heap holds for small requests: its address and its size, or a size of 0 for none.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Block {
    at: usize,
    size: usize,
}

impl Block {
    const NONE: Self = Self { at: 0, size: 0 };
}

/// What the heap's lock guards: the allocator, and the blocks that the heap holds for small requests.
struct State {
    dlmalloc: Dlmalloc<Pages>,
    /// The heap's own block, then the blocks that stand in for the kept pages that the memory has
    /// grown into.
    held: [Block; HELD_BLOCKS],
}

impl State {
    const fn new() -> Self {
        Self {
            dlmalloc: Dlmalloc::new_with_allocator(Pages::new()),
            held: [Block::NONE; HELD_BLOCKS],
        }
    }

    /// Frees the block that `slot` holds, if any.
    fn release(&mut self, slot: usize) {
        let block = mem::replace(&mut self.held[slot], Block::NONE);
        if block.size > 0 {
            // SAFETY: the block came from this allocator at this size and alignment, and only its
            // slot names it.
            unsafe {
                self.dlmalloc
                    .free(block.at as *mut u8, block.size, HELD_ALIGN)
            };
        }
    }

    /// Frees the largest block that the heap holds, and returns whether it held one.
    fn release_largest(&mut self) -> bool {
        let largest = (0..HELD_BLOCKS)
            .filter(|&slot| self.held[slot].size > 0)
            .max_by_key(|&slot| self.held[slot].size);
        largest.inspect(|&slot| self.release(slot)).is_some()
    }

    /// A block of `size` bytes from the allocator, or none when no free run holds it.
    fn take(&mut self, size: usize) -> Option<Block> {
        // SAFETY: the size and alignment are valid, and `release` frees it with the same ones.
        let at = unsafe { self.dlmalloc.malloc(size, HELD_ALIGN) };
        (!at.is_null()).then_some(Block {
            at: at as usize,
            size,
        })
    }

    /// Holds a block of at least `size` bytes in `slot`, and returns whether it could. A smaller
    /// block that the slot holds is freed first, so that a free run beside it joins it. When the
    /// larger block does not fit, the slot takes its old size back: the request that failed took
    /// nothing, so the run that the freed block left still holds it.
    fn hold(&mut self, slot: usize, size: usize) -> bool {
        let had = self.held[slot].size;
        if had >= size {
            return true;
        }
        self.release(slot);
        if let Some(block) = self.take(size) {
            self.held[slot] = block;
            return true;
        }
        if had > 0 {
            self.held[slot] = self.take(had).unwrap_or(Block::NONE);
        }
        false
    }
}

/// The heap that every thread shares, which the lock guards.
pub struct Heap {
    locked: AtomicI32,
    state: UnsafeCell<State>,
}

// SAFETY: every use of the allocator and the held blocks holds the lock.
unsafe impl Sync for Heap {}

/// Holds the heap's lock until it drops.
struct Lock<'a>(&'a AtomicI32);

impl Drop for Lock<'_> {
    fn drop(&mut self) {
        self.0.store(0, Ordering::Release);
    }
}

impl Heap {
    /// Takes the lock, spinning as the standard allocator does: each hold is short.
    fn lock(&self) -> Lock<'_> {
        while self.locked.swap(1, Ordering::Acquire) != 0 {
            core::hint::spin_loop();
        }
        Lock(&self.locked)
    }

    /// Runs `f` on the heap's state under the lock, after it brings this thread's view of the
    /// memory's size up to date: a request can hand the thread memory that another thread grew,
    /// which dlmalloc clears and copies with `memory.fill` and `memory.copy`.
    fn with<T>(&self, f: impl FnOnce(&mut State) -> T) -> T {
        let _lock = self.lock();
        refresh_locked();
        // SAFETY: the lock gives this thread the only access.
        f(unsafe { &mut *self.state.get() })
    }
}

/// Runs a request. A small one that the heap refuses takes the reserve: first the kept pages, then
/// the held blocks, one at a time and the largest first. A larger one comes back refused, for its
/// caller to report.
fn with_reserve(
    state: &mut State,
    size: usize,
    request: impl Fn(&mut Dlmalloc<Pages>) -> *mut u8,
) -> *mut u8 {
    let got = request(&mut state.dlmalloc);
    if !got.is_null() || size > SMALL_REQUEST {
        return got;
    }
    RESERVE_SPENT.store(true, Ordering::Relaxed);
    loop {
        let got = request(&mut state.dlmalloc);
        if !got.is_null() || !state.release_largest() {
            return got;
        }
    }
}

/// The sizes of the blocks that keep the reserve whole in a memory that reaches `end`, under a
/// declared `maximum`: the heap's own block, then the kept pages that the memory has grown into,
/// in blocks of at most a small request's size. A memory with no maximum keeps no pages.
fn held_sizes(maximum: u64, end: u64) -> [usize; HELD_BLOCKS] {
    let grown_into = if maximum == 0 {
        0
    } else {
        HEAP_RESERVE.saturating_sub(maximum.saturating_sub(end)) as usize
    };
    let first = grown_into.min(SMALL_REQUEST);
    [HELD_BLOCK, first, grown_into - first]
}

/// Takes the reserve whole. A new engine calls it first, and each frame that stops for a spent
/// reserve calls it last. The kept pages stay out of reach while the heap takes its blocks, so each
/// block comes from memory that the heap already has, or from growth that leaves the kept pages
/// whole. The largest blocks come first: the allocator puts each block in the smallest run that
/// holds it, so a smaller block taken first could split the only run that a larger one fits. When
/// a block does not fit, the reserve stays spent, and the error gives the block's size.
pub fn take_reserve() -> Result<(), usize> {
    HEAP.with(|state| {
        let sizes = held_sizes(memory_maximum(), memory_end());
        let mut slots: [usize; HELD_BLOCKS] = core::array::from_fn(|slot| slot);
        slots.sort_unstable_by_key(|&slot| core::cmp::Reverse(sizes[slot]));
        RESERVE_SPENT.store(false, Ordering::Relaxed);
        for slot in slots {
            let size = sizes[slot];
            if !state.hold(slot, size) {
                RESERVE_SPENT.store(true, Ordering::Relaxed);
                return Err(size);
            }
        }
        Ok(())
    })
}

/// True while a small request has spent the reserve, so the engine should stop with E1109.
pub fn reserve_spent() -> bool {
    RESERVE_SPENT.load(Ordering::Relaxed)
}

/// Where the native range starts, which it reserves at the first call, or none when the system
/// refuses it. It never moves.
#[cfg(not(any(target_arch = "wasm32", test)))]
pub fn range_base() -> Option<usize> {
    HEAP.with(|_| memory::reserve())
}

/// The bytes at the start of the native range that can be read and written. They grow and never
/// shrink, and are none until the range is reserved.
#[cfg(not(any(target_arch = "wasm32", test)))]
pub fn range_size() -> u64 {
    if !memory::reserved() {
        return 0;
    }
    bytes(memory::pages())
}

/// The bytes that the allocations hold now, as their requests asked.
pub fn bytes_in_use() -> u64 {
    IN_USE.load(Ordering::Relaxed)
}

/// The bytes that a request larger than a small one can still take: the memory's declared maximum,
/// less the static part, the kept pages, the heap's own block and what the allocations hold now.
/// The allocator's records and the gaps between blocks are not counted, so a request of nearly
/// this size can still fail. None for a memory without a maximum, which grows as far as the
/// browser lets it.
pub fn room() -> Option<u64> {
    let maximum = memory_maximum();
    (maximum > 0).then(|| {
        maximum.saturating_sub(heap_floor() + HEAP_RESERVE + HELD_BLOCK as u64 + bytes_in_use())
    })
}

/// Counts a request that gave `got`: `added` bytes held in place of `removed`. A refused request
/// changes nothing.
fn count(got: *mut u8, added: usize, removed: usize) -> *mut u8 {
    if !got.is_null() {
        IN_USE.fetch_add(added as u64, Ordering::Relaxed);
        IN_USE.fetch_sub(removed as u64, Ordering::Relaxed);
    }
    got
}

/// The engine's heap. A module takes every allocation from it. A native library that names it in its
/// own global allocator does too, and then every array of the engine lies in the range.
#[cfg_attr(target_arch = "wasm32", global_allocator)]
pub static HEAP: Heap = Heap {
    locked: AtomicI32::new(0),
    state: UnsafeCell::new(State::new()),
};

// SAFETY: dlmalloc meets the contract of each call, and the lock serializes them.
unsafe impl GlobalAlloc for Heap {
    #[inline(never)]
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        self.with(|state| {
            let got = with_reserve(state, layout.size(), |heap| unsafe {
                heap.malloc(layout.size(), layout.align())
            });
            count(got, layout.size(), 0)
        })
    }

    #[inline(never)]
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        self.with(|state| {
            let got = with_reserve(state, layout.size(), |heap| unsafe {
                heap.calloc(layout.size(), layout.align())
            });
            count(got, layout.size(), 0)
        })
    }

    #[inline(never)]
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        self.with(|state| {
            unsafe { state.dlmalloc.free(ptr, layout.size(), layout.align()) };
            IN_USE.fetch_sub(layout.size() as u64, Ordering::Relaxed);
        })
    }

    #[inline(never)]
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        self.with(|state| {
            let got = with_reserve(state, new_size, |heap| unsafe {
                heap.realloc(ptr, layout.size(), layout.align(), new_size)
            });
            count(got, new_size, layout.size())
        })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Mutex, MutexGuard};

    use super::*;

    const MIB: usize = 1 << 20;
    /// A request one byte too large for the reserve, so the heap reports its refusal.
    const LARGE: usize = SMALL_REQUEST + 1;
    /// A plain request, as a frame's push makes.
    const PLAIN: usize = 64 << 10;
    /// The room that the reserve gives small requests: the kept pages and the heap's own block.
    const ROOM: usize = HEAP_RESERVE as usize + HELD_BLOCK;
    /// The bytes that a whole reserve carries at least: its room, less one plain request for each of
    /// its parts, the kept pages and each held block, since a part's end can hold less than one more
    /// request.
    const CARRIED: usize = ROOM - (HELD_BLOCKS + 1) * PLAIN;

    /// The heap is one for the whole process, so its tests take turns.
    static TURN: Mutex<()> = Mutex::new(());

    /// Starts a test with an empty heap, in a memory that starts `start` pages in and whose declared
    /// maximum lets it grow over the whole buffer.
    fn fresh(start: u32) -> MutexGuard<'static, ()> {
        let turn = TURN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        memory::reset(start);
        RESERVE_SPENT.store(false, Ordering::Relaxed);
        TAKEN_END.store(0, Ordering::Relaxed);
        SPARE_FIRST.store(0, Ordering::Relaxed);
        SPARE_PAGES.store(0, Ordering::Relaxed);
        IN_USE.store(0, Ordering::Relaxed);
        HEAP.with(|state| *state = State::new());
        null3d_core::alloc::set_memory_maximum((bytes(start + memory::PAGES) >> 20) as u32);
        turn
    }

    fn layout(size: usize) -> Layout {
        Layout::from_size_align(size, 8).expect("a valid layout")
    }

    fn request(size: usize) -> *mut u8 {
        // SAFETY: the layout's size is not zero.
        unsafe { HEAP.alloc(layout(size)) }
    }

    /// Frees blocks of `size` that the heap gave, as a page frees memory.
    fn free(blocks: &[*mut u8], size: usize) {
        for &block in blocks {
            // SAFETY: the block came from this heap with this layout.
            unsafe { HEAP.dealloc(block, layout(size)) };
        }
    }

    /// Makes requests of `size` until the heap refuses one, and returns the blocks it gave.
    fn fill(size: usize) -> Vec<*mut u8> {
        let mut blocks = Vec::new();
        loop {
            let block = request(size);
            if block.is_null() {
                return blocks;
            }
            blocks.push(block);
        }
    }

    /// Makes plain requests until one spends the reserve.
    fn request_until_spent() {
        while !reserve_spent() {
            assert!(!request(PLAIN).is_null());
        }
    }

    /// Makes plain requests until the heap refuses one, where the engine would trap. Returns the
    /// bytes that the reserve carried: those of the requests that the heap gave once it was spent.
    fn spend() -> usize {
        let mut carried = 0;
        while !request(PLAIN).is_null() {
            if reserve_spent() {
                carried += PLAIN;
            }
        }
        carried
    }

    /// The sizes of the blocks that the heap holds, its own first.
    fn held() -> [usize; HELD_BLOCKS] {
        HEAP.with(|state| state.held.map(|block| block.size))
    }

    /// The bytes of the kept pages that the memory has grown into.
    fn grown_into() -> usize {
        HEAP_RESERVE.saturating_sub(memory_maximum() - memory_end()) as usize
    }

    #[test]
    fn the_heap_counts_what_its_allocations_hold() {
        let _turn = fresh(0);
        let block = request(PLAIN);
        assert_eq!(bytes_in_use(), PLAIN as u64);
        // SAFETY: the block came from this heap with this layout.
        let grown = unsafe { HEAP.realloc(block, layout(PLAIN), 3 * PLAIN) };
        assert!(!grown.is_null());
        assert_eq!(bytes_in_use(), 3 * PLAIN as u64);
        // SAFETY: the layout's size is not zero.
        let zeroed = unsafe { HEAP.alloc_zeroed(layout(PLAIN)) };
        assert_eq!(bytes_in_use(), 4 * PLAIN as u64);
        free(&[grown], 3 * PLAIN);
        free(&[zeroed], PLAIN);
        assert_eq!(bytes_in_use(), 0);
        // A refused request counts nothing.
        assert!(request(4 << 30).is_null());
        assert_eq!(bytes_in_use(), 0);
    }

    #[test]
    fn the_room_is_what_large_requests_can_still_take() {
        let start = 3;
        let _turn = fresh(start);
        assert_eq!(take_reserve(), Ok(()));
        let free_room = room().expect("the test's memory has a maximum");
        assert_eq!(
            free_room,
            memory_maximum() - bytes(start) - HEAP_RESERVE - HELD_BLOCK as u64
        );
        // Large requests take the room, less the allocator's records and the page that each one
        // rounds up to: the last request that fits leaves less than one more.
        let filled = fill(LARGE);
        let given = (filled.len() * LARGE) as u64;
        assert!(
            given <= free_room && free_room - given < LARGE as u64,
            "{given} of {free_room}"
        );
        assert_eq!(room(), Some(free_room - given));
        free(&filled, LARGE);
        assert_eq!(room(), Some(free_room));
        // A memory without a maximum has no room to report.
        null3d_core::alloc::set_memory_maximum(0);
        assert_eq!(room(), None);
    }

    #[test]
    fn a_spent_reserve_comes_back_once_the_page_frees_memory() {
        let _turn = fresh(0);
        assert_eq!(take_reserve(), Ok(()), "a new engine takes the reserve");
        assert_eq!(held(), [HELD_BLOCK, 0, 0]);

        // A small request spends the reserve by growing into the kept pages. The block stays held.
        let filled = fill(LARGE);
        assert!(!reserve_spent(), "a large request reports its refusal");
        request_until_spent();
        let own = HEAP.with(|state| state.held[0]);
        // Until the page frees memory, the heap has no room to take the reserve back, so frames go
        // on stopping, and it keeps the block it holds.
        assert!(take_reserve().is_err());
        assert!(reserve_spent());
        assert_eq!(HEAP.with(|state| state.held[0]), own);

        // Once the page frees memory, blocks stand in for the kept pages that the memory grew into,
        // and the reserve carries small requests through its whole room again.
        free(&filled, LARGE);
        assert_eq!(take_reserve(), Ok(()), "the heap takes the reserve back");
        assert!(!reserve_spent());
        let [own, first, second] = held();
        assert_eq!(own, HELD_BLOCK);
        assert_eq!(first + second, grown_into());
        assert!(0 < first && first < HEAP_RESERVE as usize);
        let filled = fill(LARGE);
        assert!(!reserve_spent(), "a large request reports its refusal");
        let carried = spend();
        assert!(
            carried >= CARRIED,
            "the reserve carried {carried} of {CARRIED} bytes"
        );

        // That spend grew the memory to its maximum, so the blocks then stand in for every kept page.
        assert!(take_reserve().is_err());
        free(&filled, LARGE);
        assert_eq!(take_reserve(), Ok(()), "the heap takes the reserve back");
        assert_eq!(held(), [HELD_BLOCK, SMALL_REQUEST, SMALL_REQUEST]);
        fill(LARGE);
        assert!(!reserve_spent(), "a large request reports its refusal");
        let carried = spend();
        assert!(
            carried >= CARRIED,
            "the reserve carried {carried} of {CARRIED} bytes"
        );
    }

    /// A memory that grows to 4 GiB ends past what a 32-bit size counts. Its reserve comes back with
    /// every kept page, not with the heap's own block alone.
    #[test]
    fn a_memory_grown_to_four_gib_takes_its_whole_reserve_back() {
        let _turn = fresh(MOST_PAGES - memory::PAGES);
        assert_eq!(memory_maximum(), bytes(MOST_PAGES));
        assert_eq!(take_reserve(), Ok(()));
        let filled = fill(LARGE);
        spend();
        assert_eq!(memory_end(), 1 << 32);
        free(&filled, LARGE);
        assert_eq!(take_reserve(), Ok(()), "the heap takes the reserve back");
        assert_eq!(held(), [HELD_BLOCK, SMALL_REQUEST, SMALL_REQUEST]);
        fill(LARGE);
        let carried = spend();
        assert!(
            carried >= CARRIED,
            "the reserve carried {carried} of {CARRIED} bytes"
        );
    }

    /// Memory that the page frees in runs of a small request's size, each between blocks that stay,
    /// brings the reserve back: no block needs a longer run.
    #[test]
    fn memory_freed_in_pieces_brings_the_reserve_back() {
        let _turn = fresh(0);
        assert_eq!(take_reserve(), Ok(()));
        let mut pieces = Vec::new();
        loop {
            let piece = request(LARGE);
            if piece.is_null() {
                break;
            }
            pieces.push(piece);
            assert!(!request(PLAIN).is_null());
        }
        spend();
        assert_eq!(memory_end(), bytes(memory::pages()));
        assert_eq!(grown_into(), HEAP_RESERVE as usize);
        free(&pieces, LARGE);
        assert_eq!(
            take_reserve(),
            Ok(()),
            "the heap takes the reserve back from the pieces"
        );
        assert_eq!(held(), [HELD_BLOCK, SMALL_REQUEST, SMALL_REQUEST]);
        fill(LARGE);
        let carried = spend();
        assert!(
            carried >= CARRIED,
            "the reserve carried {carried} of {CARRIED} bytes"
        );
    }

    /// Two runs that hold the blocks between them bring the reserve back: the largest block goes
    /// first, so the heap's own smaller block never splits the run that a larger block needs.
    #[test]
    fn two_runs_that_hold_the_blocks_bring_the_reserve_back() {
        let _turn = fresh(0);
        assert_eq!(take_reserve(), Ok(()));
        // A run with room for a 4 MiB block and the heap's own block, then one for a 4 MiB block,
        // each before a block that stays.
        let wide = 6 * MIB + PLAIN;
        let narrow = SMALL_REQUEST;
        let runs = [
            request(wide),
            request(PLAIN),
            request(narrow),
            request(PLAIN),
        ];
        assert!(runs.iter().all(|run| !run.is_null()));
        fill(LARGE);
        spend();
        assert_eq!(grown_into(), HEAP_RESERVE as usize);
        free(&runs[..1], wide);
        free(&runs[2..3], narrow);
        assert_eq!(
            take_reserve(),
            Ok(()),
            "the heap takes the reserve back from two runs"
        );
        assert_eq!(held(), [HELD_BLOCK, SMALL_REQUEST, SMALL_REQUEST]);
    }

    /// A free just after the block that the heap still holds brings the reserve back, as a separate
    /// block stands in for the kept pages.
    #[test]
    fn a_free_beside_the_held_block_brings_the_reserve_back() {
        let _turn = fresh(0);
        assert_eq!(take_reserve(), Ok(()));
        let filled = fill(LARGE);
        request_until_spent();
        while grown_into() < 3 * MIB {
            assert!(!request(PLAIN).is_null());
        }
        assert_eq!(held()[0], HELD_BLOCK);
        free(&filled[..1], LARGE);
        assert_eq!(take_reserve(), Ok(()), "the heap takes the reserve back");
        assert_eq!(held()[1..].iter().sum::<usize>(), grown_into());
    }

    /// A block that must grow is freed first, so that it joins the free run beside it.
    #[test]
    fn a_growing_block_takes_the_free_run_beside_it() {
        let _turn = fresh(0);
        assert_eq!(take_reserve(), Ok(()));
        // A stand-in block of 1 MiB, then 3 MiB just after it, which the page frees later.
        let stand_in = request(MIB);
        let beside = request(3 * MIB);
        HEAP.with(|state| {
            state.held[1] = Block {
                at: stand_in as usize,
                size: MIB,
            }
        });
        fill(LARGE);
        request_until_spent();
        let mut plain = Vec::new();
        while grown_into() < SMALL_REQUEST {
            let block = request(PLAIN);
            assert!(!block.is_null());
            plain.push(block);
        }
        // No free run holds a block of a small request's size: the stand-in must join its neighbour.
        free(&[beside], 3 * MIB);
        // The last plain requests hold room for the second stand-in, which is at most one growth.
        free(&plain[plain.len() - 4..], PLAIN);
        assert_eq!(take_reserve(), Ok(()), "the heap takes the reserve back");
        assert_eq!(held()[1], SMALL_REQUEST);
    }

    /// A memory whose maximum is all kept pages has no room for the heap's own block, and the start
    /// hears its size.
    #[test]
    fn a_new_engine_hears_the_block_it_could_not_take() {
        let _turn = fresh(0);
        null3d_core::alloc::set_memory_maximum((HEAP_RESERVE >> 20) as u32);
        assert_eq!(take_reserve(), Err(HELD_BLOCK));
        assert!(reserve_spent());
    }
}
