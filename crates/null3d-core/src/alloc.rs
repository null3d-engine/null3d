//! Allocation that reports an error instead of aborting when WebAssembly memory cannot grow, for
//! the arrays whose size the scene's author chooses.

use std::collections::{TryReserveError, TryReserveErrorKind};
use std::sync::atomic::{AtomicU64, Ordering};

/// A vector of `len` copies of `value`, or an error when memory cannot grow for it.
pub fn filled<T: Clone>(len: usize, value: T) -> Result<Vec<T>, TryReserveError> {
    let mut v = Vec::new();
    v.try_reserve_exact(len)?;
    v.resize(len, value);
    Ok(v)
}

/// Makes room in `v` for `len` items in all, without changing its length, so a later resize to
/// `len` cannot fail.
pub fn reserve_len<T>(v: &mut Vec<T>, len: usize) -> Result<(), TryReserveError> {
    v.try_reserve_exact(len.saturating_sub(v.len()))
}

/// Empties `v` and gives it room for `len` items. A list too short frees its memory before it asks
/// for more, so the old list and the new one never take memory together. A list that grows takes an
/// eighth more than it needs, where the memory has that, so a size that creeps up from frame to
/// frame seldom moves it.
pub fn renew_room<T>(v: &mut Vec<T>, len: usize) -> Result<(), TryReserveError> {
    v.clear();
    let held = v.capacity();
    if held >= len {
        return Ok(());
    }
    *v = Vec::new();
    let spare = if held == 0 { 0 } else { len / 8 };
    v.try_reserve_exact(len.saturating_add(spare))
        .or_else(|_| v.try_reserve_exact(len))
}

/// The bytes of the request that `error` refused: the size of the allocation that memory could not
/// give, or the largest size for a request past what an address reaches.
pub fn refused_bytes(error: &TryReserveError) -> u64 {
    match error.kind() {
        TryReserveErrorKind::AllocError { layout, .. } => layout.size() as u64,
        TryReserveErrorKind::CapacityOverflow => u64::MAX,
    }
}

/// The room at the top of the memory that only small requests may take, in bytes. They cannot report
/// a refusal, so the heap keeps this for them. Once they use it, frames stop with E1109 until the heap
/// has room to keep it again.
pub const HEAP_RESERVE: u64 = 8 << 20;

/// The memory's maximum in bytes that this core's page declared, or 0 where the memory has none. It
/// and the sizes it meets are 64-bit, since 4 GiB, the largest maximum, does not fit a 32-bit word.
static MEMORY_MAXIMUM: AtomicU64 = AtomicU64::new(0);

/// Notes the memory's declared maximum in MiB, which [`keep_room`] counts from.
pub fn set_memory_maximum(mib: u32) {
    MEMORY_MAXIMUM.store(mib_bytes(mib), Ordering::Relaxed);
}

/// The bytes in `mib` MiB.
fn mib_bytes(mib: u32) -> u64 {
    u64::from(mib) << 20
}

/// The memory's declared maximum in bytes, or 0 where it has none.
pub fn memory_maximum() -> u64 {
    MEMORY_MAXIMUM.load(Ordering::Relaxed)
}

/// Whether the pages under the memory's maximum hold `bytes`, so that the heap can grow to give them.
fn pages_left_hold(maximum: u64, size: u64, bytes: u64) -> bool {
    maximum > 0 && maximum.saturating_sub(size) >= bytes
}

/// The bytes that the memory holds now, or none where no maximum bounds it.
fn memory_size() -> u64 {
    #[cfg(target_arch = "wasm32")]
    return core::arch::wasm32::memory_size(0) as u64 * 64 * 1024;
    #[cfg(not(target_arch = "wasm32"))]
    0
}

/// Checks that the heap can give `bytes`. A step whose later requests cannot report a refusal calls
/// this first with their sum, so they fit. A memory with that many pages left to grow into needs no
/// request. Only a scene near its limit asks the heap for the bytes and gives them back.
pub fn keep_room(bytes: usize) -> Result<(), TryReserveError> {
    keep_blocks(&[(1, bytes)])
}

/// Checks that the heap can give all of `blocks` together, each a count of blocks and the bytes of
/// one, as [`keep_room`] checks a single block. The blocks may lie apart, so the check passes in a
/// memory that has room for each, but none for all in one piece.
pub fn keep_blocks(blocks: &[(usize, usize)]) -> Result<(), TryReserveError> {
    let all = blocks.iter().fold(0u64, |sum, &(count, bytes)| {
        sum.saturating_add((count as u64).saturating_mul(bytes as u64))
    });
    if pages_left_hold(MEMORY_MAXIMUM.load(Ordering::Relaxed), memory_size(), all) {
        return Ok(());
    }
    let mut probes: Vec<Vec<u8>> = Vec::new();
    probes.try_reserve_exact(blocks.iter().map(|&(count, _)| count).sum())?;
    for bytes in (blocks.iter()).flat_map(|&(count, bytes)| std::iter::repeat_n(bytes, count)) {
        let mut probe = Vec::new();
        probe.try_reserve_exact(bytes)?;
        probes.push(probe);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages_left_under_the_maximum_count_as_room() {
        const MIB: u64 = 1 << 20;
        assert!(pages_left_hold(1024 * MIB, 100 * MIB, 8 * MIB));
        assert!(pages_left_hold(108 * MIB, 100 * MIB, 8 * MIB));
        assert!(!pages_left_hold(107 * MIB, 100 * MIB, 8 * MIB));
        assert!(!pages_left_hold(100 * MIB, 200 * MIB, 8 * MIB));
        // A memory with no maximum known asks the heap.
        assert!(!pages_left_hold(0, 0, 8 * MIB));
    }

    /// The largest maximum a page can declare is 4096 MiB, which a 32-bit word would wrap to 0.
    #[test]
    fn the_largest_maximum_keeps_its_value() {
        assert_eq!(mib_bytes(4096), 4 << 30);
        assert!(pages_left_hold(mib_bytes(4096), 9 << 20, 8 << 20));
        // A memory grown to exactly that maximum has no pages left.
        assert!(!pages_left_hold(mib_bytes(4096), 4 << 30, 8 << 20));
    }

    #[test]
    fn keeping_room_reports_a_request_the_heap_cannot_give() {
        assert!(keep_room(usize::MAX / 2).is_err());
        assert!(keep_room(1024).is_ok());
    }

    #[test]
    fn keeping_blocks_reports_a_block_the_heap_cannot_give() {
        assert!(keep_blocks(&[(1, 1024), (2, usize::MAX / 2)]).is_err());
        assert!(keep_blocks(&[(3, 1024), (1, 64)]).is_ok());
        assert!(keep_blocks(&[(0, usize::MAX)]).is_ok());
    }

    #[test]
    fn a_renewed_list_is_empty_and_takes_spare_room_only_when_it_grows() {
        let mut v = Vec::new();
        renew_room(&mut v, 800).unwrap();
        assert_eq!((v.len(), v.capacity()), (0, 800));
        v.push(1u32);
        let first = v.as_ptr();
        renew_room(&mut v, 800).unwrap();
        assert_eq!((v.len(), v.as_ptr()), (0, first));
        renew_room(&mut v, 1_600).unwrap();
        assert_eq!(v.capacity(), 1_800);
        assert!(renew_room(&mut v, usize::MAX / 8).is_err());
        assert_eq!(v.capacity(), 0);
    }
}
