//! A list kept in blocks of one fixed size, for the mesh pages' vertex bytes and indices.
//!
//! A `Vec` grows by copying itself into a larger block while the old block still lives. A list
//! that grows many times over a heap near its cap leaves a trail of freed blocks behind it, each
//! too small for the next growth, so the heap's end climbs further than the bytes in use. A chunk
//! list never moves what it holds: past its first block it grows by whole blocks of one size, and
//! a block that a removal empties goes back to the heap as a run that the next block fits exactly.
//! The first block grows like a `Vec` up to the block size, so a short list takes only what it
//! needs.
//!
//! # Lent entries
//!
//! A frame's draw list can point straight at a list's entries, so the thread that draws reads them
//! while the sketch prepares the next frame. [`ChunkList::lend`] marks the blocks that hold such
//! entries. Until the frame's list has been replayed, a lent block keeps its bytes and its place:
//! a change in it goes to a copy of the block, and a block that the list no longer needs waits
//! before it goes back to the heap. [`ChunkList::next_frame`] counts the frames. Entries added
//! behind the lent ones share their block, since the reader never reads them.

use std::collections::TryReserveError;
use std::ops::{Index, Range};

/// The bytes of each full block.
pub const BLOCK_BYTES: usize = 256 * 1024;

/// The fewest entries that the first block grows by, so a list of small additions does not copy
/// its first block at each one.
const MIN_GROWTH: usize = 64;

/// The frames that must begin before the list of a frame that borrowed a block has been replayed:
/// the frame after it is recorded while the thread that draws replays it.
const LENT_FRAMES: u8 = 2;

/// A list of `T` in blocks of [`BLOCK_BYTES`]: entry `i` lives in block `i / block_len()` at
/// `i % block_len()`. Every block but the last is full.
#[derive(Debug)]
pub struct ChunkList<T> {
    blocks: Vec<Vec<T>>,
    len: usize,
    /// For each block, the frames that must still begin before no reader holds it, or 0 for a
    /// block that is not lent. Blocks past the end of this list are not lent.
    lent: Vec<u8>,
    /// Blocks that left the list while they were lent: the ones that the next frame frees, then
    /// the ones that the frame after it frees.
    retired: [Vec<Vec<T>>; 2],
}

impl<T> Default for ChunkList<T> {
    fn default() -> Self {
        Self {
            blocks: Vec::new(),
            len: 0,
            lent: Vec::new(),
            retired: Default::default(),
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

    /// Lends the entries of `range` to the frame being recorded. Fails with nothing lent when the
    /// heap has no room for the marks.
    pub fn lend(&mut self, range: Range<usize>) -> Result<(), TryReserveError> {
        assert!(range.start <= range.end && range.end <= self.len);
        if range.is_empty() {
            return Ok(());
        }
        let blocks = self.blocks.len();
        self.lent
            .try_reserve(blocks.saturating_sub(self.lent.len()))?;
        // A lent block retires at most once, so the changes that follow need no room for this.
        for retired in &mut self.retired {
            retired.try_reserve(blocks)?;
        }
        if self.lent.len() < blocks {
            self.lent.resize(blocks, 0);
        }
        self.lent[range.start >> Self::SHIFT..=(range.end - 1) >> Self::SHIFT].fill(LENT_FRAMES);
        Ok(())
    }

    /// Starts the next frame's record, when the list of the frame two before it has been replayed.
    /// Frees the retired blocks that only that frame could read.
    pub fn next_frame(&mut self) {
        self.retired[0].clear();
        self.retired.swap(0, 1);
        for frames in &mut self.lent {
            *frames = frames.saturating_sub(1);
        }
    }

    /// Puts `block` in the place of block `b`, whose bytes a reader may still hold.
    fn retire(&mut self, b: usize, block: Vec<T>) {
        self.retired[1].push(std::mem::replace(&mut self.blocks[b], block));
        self.lent[b] = 0;
    }

    /// Makes block `b` safe to change: a lent block moves to a copy of itself. When the heap has no
    /// room for the copy, the change goes to the lent block, so the frame being drawn can show it
    /// early. Every change is uploaded again by the next frame.
    fn own(&mut self, b: usize) {
        if self.lent.get(b).is_none_or(|&frames| frames == 0) {
            return;
        }
        let old = &self.blocks[b];
        let mut copy = Vec::new();
        if copy.try_reserve_exact(old.capacity()).is_ok() {
            copy.extend_from_slice(old);
            self.retire(b, copy);
        }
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
            self.grow_head(target)?;
        }
        let blocks = total.div_ceil(Self::BLOCK_LEN);
        if blocks > self.blocks.len() {
            self.blocks.try_reserve(blocks - self.blocks.len())?;
        }
        // A list that grew past one block fills its first block before it starts the second.
        if blocks > 1 && self.blocks[0].capacity() < Self::BLOCK_LEN {
            self.grow_head(Self::BLOCK_LEN)?;
        }
        while self.blocks.len() < blocks {
            let mut block = Vec::new();
            block.try_reserve_exact(Self::BLOCK_LEN)?;
            self.blocks.push(block);
        }
        Ok(())
    }

    /// Makes room for `target` entries in the first block. A lent block stays where it is for its
    /// reader, and the list goes on in a copy.
    fn grow_head(&mut self, target: usize) -> Result<(), TryReserveError> {
        let head = &mut self.blocks[0];
        if self.lent.first().is_none_or(|&frames| frames == 0) {
            return head.try_reserve_exact(target - head.len());
        }
        let mut grown = Vec::new();
        grown.try_reserve_exact(target)?;
        grown.extend_from_slice(head);
        self.retire(0, grown);
        Ok(())
    }

    /// Adds `values` at the end. Allocates where [`ChunkList::try_reserve`] did not make room.
    pub fn extend_from_slice(&mut self, mut values: &[T]) {
        while !values.is_empty() {
            let b = self.len >> Self::SHIFT;
            self.open_block(b, values.len());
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
            self.open_block(b, 1);
            self.blocks[b].push(value);
            self.len += 1;
        }
    }

    /// Makes block `b`, the last or the one after it, ready to take entries of the `more` that come.
    #[inline]
    fn open_block(&mut self, b: usize, more: usize) {
        if b == self.blocks.len() {
            self.blocks.push(Vec::with_capacity(Self::BLOCK_LEN));
        }
        let block = &self.blocks[b];
        let take = more.min(Self::BLOCK_LEN - block.len());
        if block.capacity() - block.len() < take {
            // Growth moves the block, which a reader of a lent one must not see.
            self.own(b);
        }
    }

    /// Adds one entry at the end.
    pub fn push(&mut self, value: T) {
        self.extend_from_slice(&[value]);
    }

    /// Keeps the first `len` entries. Blocks that hold none of them go back to the heap, a lent one
    /// once its reader is done.
    pub fn truncate(&mut self, len: usize) {
        if len >= self.len {
            return;
        }
        let blocks = len.div_ceil(Self::BLOCK_LEN).max(1);
        for b in blocks..self.blocks.len() {
            if self.lent.get(b).is_some_and(|&frames| frames > 0) {
                self.retire(b, Vec::new());
            }
        }
        self.blocks.truncate(blocks);
        // Later entries go over the ones that this drops.
        self.own(blocks - 1);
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
        for b in 0..self.blocks.len() {
            self.own(b);
        }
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
            self.own(b);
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
            self.own(db);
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

    /// Where a reader of block 0 finds its entries, and what they are.
    fn borrowed(list: &ChunkList<u16>, b: usize) -> (*const u16, Vec<u16>) {
        (list.blocks[b].as_ptr(), list.blocks[b].clone())
    }

    /// True while the block at the reader's place is allocated and starts with the reader's entries.
    fn holds(list: &ChunkList<u16>, (at, entries): &(*const u16, Vec<u16>)) -> bool {
        list.blocks
            .iter()
            .chain(list.retired.iter().flatten())
            .any(|block| block.as_ptr() == *at && block.starts_with(entries))
    }

    type Change = fn(&mut ChunkList<u16>);

    /// Each way that a list changes entries, or lets their memory go.
    const CHANGES: [(&str, Change); 7] = [
        ("a write", |list| list.write(BLOCK - 2, &[9; 4])),
        ("a move to the front", |list| {
            list.copy_within(BLOCK..BLOCK + 50, 3)
        }),
        ("a change through iter_mut", |list| {
            list.iter_mut().for_each(|entry| *entry ^= 0xFFFF)
        }),
        ("a cut inside a block", |list| {
            list.truncate(BLOCK + 10);
            list.extend_from_slice(&[9; 60]);
        }),
        ("a cut to the first block", |list| list.truncate(20)),
        ("a cut to nothing, then new entries", |list| {
            list.truncate(0);
            list.extend_from_slice(&vec![9; 2 * BLOCK]);
        }),
        ("a packing", |list| {
            list.copy_within(100..list.len(), 0);
            list.truncate(list.len() - 100);
        }),
    ];

    #[test]
    fn lent_entries_stay_for_two_frames_whatever_the_list_does() {
        for (name, change) in CHANGES {
            for frames_before in 0..2 {
                let mut list = filled(2 * BLOCK + 100);
                let mut plain = filled(2 * BLOCK + 100);
                list.next_frame();
                list.lend(0..list.len()).unwrap();
                let readers: Vec<_> = (0..3).map(|b| borrowed(&list, b)).collect();
                let kept = |list: &ChunkList<u16>| readers.iter().all(|reader| holds(list, reader));
                for _ in 0..frames_before {
                    list.next_frame();
                }
                change(&mut list);
                change(&mut plain);
                assert_eq!(entries(&list), entries(&plain), "{name}");
                assert!(kept(&list), "{name}");
                if frames_before == 0 {
                    list.next_frame();
                    assert!(kept(&list), "{name}, in the frame after");
                }
                list.next_frame();
                list.next_frame();
                assert!(list.retired.iter().all(Vec::is_empty), "{name}");
                assert_eq!(entries(&list), entries(&plain), "{name}");
            }
        }
    }

    #[test]
    fn a_lent_first_block_that_grows_stays_for_its_reader() {
        for reserve in [true, false] {
            let mut list = filled(100);
            list.lend(0..100).unwrap();
            let reader = borrowed(&list, 0);
            if reserve {
                list.try_reserve(BLOCK).unwrap();
            }
            list.extend_from_slice(&vec![5; BLOCK]);
            assert!(holds(&list, &reader), "reserved: {reserve}");
            assert_eq!(list[99], 99);
            assert_eq!(list[100], 5);
        }
    }

    #[test]
    fn entries_added_behind_lent_ones_and_changes_of_free_blocks_copy_nothing() {
        let mut list = filled(BLOCK + 10);
        list.lend(BLOCK..BLOCK + 10).unwrap();
        list.extend_from_slice(&[1; 50]);
        list.write(0, &[2; 9]);
        assert!(list.retired.iter().all(Vec::is_empty));
        list.next_frame();
        list.next_frame();
        list.write(BLOCK, &[2; 9]);
        assert!(list.retired.iter().all(Vec::is_empty));
    }
}
