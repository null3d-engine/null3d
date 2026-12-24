//! A list kept in blocks of one fixed size, for the mesh pages' vertex bytes and indices.
//!
//! A `Vec` grows by copying itself into a larger block while the old block still lives. A list
//! that grows many times over a heap near its cap leaves a trail of freed blocks behind it, each
//! too small for the next growth, so the heap's end climbs further than the bytes in use. A chunk
//! list never moves what it holds: past its first block it grows by whole blocks of one size, and
//! a block that a removal empties goes back to the heap as a run that the next block fits exactly.
//! The first block grows like a `Vec` up to the block size, so a short list takes only what it
//! needs.

use std::collections::TryReserveError;
use std::ops::{Index, IndexMut, Range};

/// The bytes of each full block.
pub const BLOCK_BYTES: usize = 256 * 1024;

/// The fewest entries that the first block grows by, so a list of small additions does not copy
/// its first block at each one.
const MIN_GROWTH: usize = 64;

/// A list of `T` in blocks of [`BLOCK_BYTES`]: entry `i` lives in block `i / block_len()` at
/// `i % block_len()`. Every block but the last is full.
#[derive(Debug)]
pub struct ChunkList<T> {
    blocks: Vec<Vec<T>>,
    len: usize,
}

impl<T> Default for ChunkList<T> {
    fn default() -> Self {
        Self {
            blocks: Vec::new(),
            len: 0,
        }
    }
}

impl<T: Copy> ChunkList<T> {
    /// Entries per full block: a power of two, for an entry whose size is one.
    const BLOCK_LEN: usize = {
        assert!(size_of::<T>().is_power_of_two() && size_of::<T>() <= BLOCK_BYTES);
        BLOCK_BYTES / size_of::<T>()
    };
    const SHIFT: u32 = Self::BLOCK_LEN.trailing_zeros();
    const MASK: usize = Self::BLOCK_LEN - 1;

    /// An empty list. It allocates nothing until it grows.
    pub fn new() -> Self {
        Self::default()
    }

    pub fn len(&self) -> usize {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// The entries that the list holds without allocating.
    pub fn capacity(&self) -> usize {
        match self.blocks.len() {
            0 => 0,
            1 => self.blocks[0].capacity(),
            n => (n - 1) * Self::BLOCK_LEN + self.blocks[n - 1].capacity(),
        }
    }

    /// Makes room for `more` more entries, or fails with nothing changed but room. The first
    /// block grows by at least a quarter of its length; past it, each new block takes a whole
    /// block's room, and no block that holds entries moves.
    pub fn try_reserve(&mut self, more: usize) -> Result<(), TryReserveError> {
        let Some(total) = self.len.checked_add(more) else {
            // An impossible length: the request that `Vec` refuses for it.
            return Vec::<T>::new().try_reserve(usize::MAX);
        };
        if total <= self.capacity() {
            return Ok(());
        }
        let first = total.min(Self::BLOCK_LEN);
        if self.blocks.is_empty() {
            self.blocks.try_reserve(1)?;
            self.blocks.push(Vec::new());
        }
        let head = &mut self.blocks[0];
        if head.capacity() < first {
            let step = (head.len() / 4).max(MIN_GROWTH);
            let target = first.max((head.len() + step).min(Self::BLOCK_LEN));
            head.try_reserve_exact(target - head.len())?;
        }
        let blocks = total.div_ceil(Self::BLOCK_LEN);
        if blocks > self.blocks.len() {
            self.blocks.try_reserve(blocks - self.blocks.len())?;
        }
        // A list that grew past one block fills its first block before it starts the second.
        if blocks > 1 && self.blocks[0].capacity() < Self::BLOCK_LEN {
            let head = &mut self.blocks[0];
            head.try_reserve_exact(Self::BLOCK_LEN - head.len())?;
        }
        while self.blocks.len() < blocks {
            let mut block = Vec::new();
            block.try_reserve_exact(Self::BLOCK_LEN)?;
            self.blocks.push(block);
        }
        Ok(())
    }

    /// Adds `values` at the end. Allocates where [`ChunkList::try_reserve`] did not make room.
    pub fn extend_from_slice(&mut self, mut values: &[T]) {
        while !values.is_empty() {
            let b = self.len >> Self::SHIFT;
            if b == self.blocks.len() {
                self.blocks.push(Vec::with_capacity(Self::BLOCK_LEN));
            }
            let block = &mut self.blocks[b];
            let take = values.len().min(Self::BLOCK_LEN - block.len());
            block.extend_from_slice(&values[..take]);
            self.len += take;
            values = &values[take..];
        }
    }

    /// Adds `values` at the end, one by one. Allocates where [`ChunkList::try_reserve`] did not
    /// make room.
    pub fn extend(&mut self, values: impl IntoIterator<Item = T>) {
        for value in values {
            let b = self.len >> Self::SHIFT;
            if b == self.blocks.len() {
                self.blocks.push(Vec::with_capacity(Self::BLOCK_LEN));
            }
            self.blocks[b].push(value);
            self.len += 1;
        }
    }

    /// Adds one entry at the end.
    pub fn push(&mut self, value: T) {
        self.extend_from_slice(&[value]);
    }

    /// Keeps the first `len` entries. Blocks that hold none of them go back to the heap.
    pub fn truncate(&mut self, len: usize) {
        if len >= self.len {
            return;
        }
        let blocks = len.div_ceil(Self::BLOCK_LEN).max(1);
        self.blocks.truncate(blocks);
        let last = len - (blocks - 1) * Self::BLOCK_LEN;
        self.blocks[blocks - 1].truncate(last);
        self.len = len;
    }

    /// The entries of `range` as runs within blocks, in order.
    pub fn slices(&self, range: Range<usize>) -> impl Iterator<Item = &[T]> + '_ {
        assert!(range.start <= range.end && range.end <= self.len);
        let (mut at, end) = (range.start, range.end);
        std::iter::from_fn(move || {
            if at >= end {
                return None;
            }
            let (b, offset) = (at >> Self::SHIFT, at & Self::MASK);
            let take = (end - at).min(Self::BLOCK_LEN - offset);
            at += take;
            Some(&self.blocks[b][offset..offset + take])
        })
    }

    /// Every entry, in order.
    pub fn iter(&self) -> impl Iterator<Item = &T> + '_ {
        self.blocks.iter().flatten()
    }

    /// Every entry, in order, to change in place.
    pub fn iter_mut(&mut self) -> impl Iterator<Item = &mut T> + '_ {
        self.blocks.iter_mut().flatten()
    }

    /// Copies the entries of `range` into `out`, which is as long as the range.
    pub fn copy_to(&self, range: Range<usize>, out: &mut [T]) {
        let mut at = 0;
        for run in self.slices(range) {
            out[at..at + run.len()].copy_from_slice(run);
            at += run.len();
        }
    }

    /// The entries of `range`, copied into a new `Vec`.
    pub fn copied(&self, range: Range<usize>) -> Vec<T> {
        self.slices(range).flatten().copied().collect()
    }

    /// Copies `values` over the entries from `at` on, which the list already holds.
    pub fn write(&mut self, mut at: usize, mut values: &[T]) {
        assert!(at + values.len() <= self.len);
        while !values.is_empty() {
            let (b, offset) = (at >> Self::SHIFT, at & Self::MASK);
            let take = values.len().min(Self::BLOCK_LEN - offset);
            self.blocks[b][offset..offset + take].copy_from_slice(&values[..take]);
            at += take;
            values = &values[take..];
        }
    }

    /// Copies the entries of `from` down to start at `to`, at or before `from.start`, as
    /// `slice::copy_within` does for a move toward the front.
    pub fn copy_within(&mut self, from: Range<usize>, mut to: usize) {
        assert!(to <= from.start && from.start <= from.end && from.end <= self.len);
        let mut at = from.start;
        while at < from.end {
            let (sb, so) = (at >> Self::SHIFT, at & Self::MASK);
            let (db, dof) = (to >> Self::SHIFT, to & Self::MASK);
            let take = (from.end - at)
                .min(Self::BLOCK_LEN - so)
                .min(Self::BLOCK_LEN - dof);
            if sb == db {
                self.blocks[sb].copy_within(so..so + take, dof);
            } else {
                // The destination block comes first, since the copy moves toward the front.
                let (low, high) = self.blocks.split_at_mut(sb);
                low[db][dof..dof + take].copy_from_slice(&high[0][so..so + take]);
            }
            at += take;
            to += take;
        }
    }
}

impl<T: Copy> Index<usize> for ChunkList<T> {
    type Output = T;

    #[inline(always)]
    fn index(&self, i: usize) -> &T {
        &self.blocks[i >> Self::SHIFT][i & Self::MASK]
    }
}

impl<T: Copy> IndexMut<usize> for ChunkList<T> {
    #[inline(always)]
    fn index_mut(&mut self, i: usize) -> &mut T {
        &mut self.blocks[i >> Self::SHIFT][i & Self::MASK]
    }
}

impl ChunkList<u8> {
    /// The `N` bytes from `at` on, which may span two blocks.
    #[inline(always)]
    pub fn bytes<const N: usize>(&self, at: usize) -> [u8; N] {
        let mut out = [0; N];
        let offset = at & Self::MASK;
        if offset + N <= Self::BLOCK_LEN {
            assert!(
                at + N <= self.len,
                "bytes {at}+{N} of a list of {}",
                self.len
            );
            out.copy_from_slice(&self.blocks[at >> Self::SHIFT][offset..offset + N]);
        } else {
            self.copy_to(at..at + N, &mut out);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BLOCK: usize = BLOCK_BYTES / 2;

    fn filled(n: usize) -> ChunkList<u16> {
        let mut list = ChunkList::new();
        let values: Vec<u16> = (0..n).map(|i| i as u16).collect();
        list.try_reserve(n).unwrap();
        list.extend_from_slice(&values);
        list
    }

    fn entries(list: &ChunkList<u16>) -> Vec<u16> {
        list.iter().copied().collect()
    }

    #[test]
    fn a_list_past_one_block_keeps_its_entries_in_order() {
        let n = 2 * BLOCK + 17;
        let list = filled(n);
        assert_eq!(list.len(), n);
        let expected: Vec<u16> = (0..n).map(|i| i as u16).collect();
        assert_eq!(entries(&list), expected);
        for i in [0, BLOCK - 1, BLOCK, n - 1] {
            assert_eq!(list[i], i as u16);
        }
        let runs: Vec<usize> = list
            .slices(BLOCK - 3..BLOCK + 5)
            .map(<[u16]>::len)
            .collect();
        assert_eq!(runs, [3, 5]);
    }

    #[test]
    fn growth_never_moves_a_full_block() {
        let mut list = filled(BLOCK + 1);
        let first = list.blocks[0].as_ptr();
        for _ in 0..3 {
            list.try_reserve(BLOCK).unwrap();
            list.extend_from_slice(&vec![7; BLOCK]);
        }
        assert_eq!(list.blocks[0].as_ptr(), first);
        assert!(list.blocks.iter().all(|b| b.capacity() == BLOCK));
    }

    #[test]
    fn a_short_list_takes_only_a_little_more_than_it_needs() {
        let mut list = ChunkList::<u8>::new();
        list.try_reserve(100).unwrap();
        assert_eq!(list.capacity(), 100);
        list.extend_from_slice(&[1; 100]);
        list.try_reserve(1).unwrap();
        assert_eq!(list.capacity(), 100 + MIN_GROWTH);
    }

    #[test]
    fn a_move_to_the_front_across_blocks_matches_a_slice_copy() {
        let n = 3 * BLOCK + 11;
        for (from, to) in [
            (5..BLOCK + 9, 1),
            (BLOCK - 2..3 * BLOCK, 3),
            (2 * BLOCK..n, BLOCK + 1),
        ] {
            let mut list = filled(n);
            let mut expected = entries(&list);
            expected.copy_within(from.clone(), to);
            list.copy_within(from, to);
            assert_eq!(entries(&list), expected);
        }
    }

    #[test]
    fn a_truncation_frees_the_blocks_past_the_end() {
        let mut list = filled(3 * BLOCK);
        list.truncate(BLOCK + 2);
        assert_eq!(list.blocks.len(), 2);
        assert_eq!(list.len(), BLOCK + 2);
        list.truncate(0);
        assert_eq!(list.blocks.len(), 1);
        assert!(list.is_empty());
    }

    #[test]
    fn bytes_that_span_two_blocks_read_whole() {
        let mut list = ChunkList::<u8>::new();
        let values: Vec<u8> = (0..BLOCK_BYTES + 8).map(|i| i as u8).collect();
        list.try_reserve(values.len()).unwrap();
        list.extend_from_slice(&values);
        let at = BLOCK_BYTES - 2;
        assert_eq!(
            list.bytes::<4>(at),
            [values[at], values[at + 1], values[at + 2], values[at + 3]]
        );
        let mut out = [0; 4];
        list.write(at, &[9, 8, 7, 6]);
        list.copy_to(at..at + 4, &mut out);
        assert_eq!(out, [9, 8, 7, 6]);
    }
}
