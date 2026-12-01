//! The fuzz harness of the Rust readers that take user-supplied bytes. Each reader is a test in
//! `tests/targets.rs`, which feeds it changed copies of its seed files and fails when a case
//! panics, hangs or allocates past what its input allows, rather than returning the reader's own
//! error. `bun run fuzz` runs these tests beside the TypeScript targets (`tests/fuzz.ts`), with
//! the same seed and count, and the same report, and CI's Rust test job runs them on each pull
//! request with the bounded count.
//!
//! A case's changes come from a generator seeded by the run's seed, the target's name and the
//! case's number, so every run makes the same inputs and one case replays alone. The settings come
//! from the environment:
//!
//! | Variable | Meaning |
//! | --- | --- |
//! | `NULL3D_FUZZ_CASES` | Cases for a target of weight 1, [`DEFAULT_CASES`] when unset |
//! | `NULL3D_FUZZ_SEED` | The run's seed, [`DEFAULT_SEED`] when unset |
//! | `NULL3D_FUZZ_CASE` | Runs only this case of each target, to reproduce a fault |
//! | `NULL3D_FUZZ_WRITE_SEEDS` | Writes each target's made seed files instead of running |
//!
//! The seed files live in `tests/fixtures/fuzz/<target>/`. Each must read as it is, or be
//! refused when its name starts with `refused-`, which the harness checks before the cases.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::io::Write;
use std::panic::{self, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::Once;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::time::{Duration, Instant};

/// Cases for a target of weight 1 when `NULL3D_FUZZ_CASES` is unset: the bounded pass.
pub const DEFAULT_CASES: usize = 10_000;
/// The seed of a run that names none.
pub const DEFAULT_SEED: u32 = 1;
/// How long one case may run before the harness calls it a hang. Tests build without
/// optimization, so the limit is wider than the TypeScript side's.
const HANG: Duration = Duration::from_secs(60);

// --- Numbers ---------------------------------------------------------------------------------

/// A small seeded generator of whole numbers (mulberry32), as the TypeScript side uses.
pub struct Random(u32);

impl Random {
    /// A generator that starts from `seed`.
    pub fn new(seed: u32) -> Self {
        Self(seed)
    }

    /// A whole number below `n`, or 0 when `n` is 0.
    pub fn below(&mut self, n: usize) -> usize {
        self.0 = self.0.wrapping_add(0x6d2b_79f5);
        let mut t = self.0;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        let value = t ^ (t >> 14);
        ((u64::from(value) * n as u64) >> 32) as usize
    }
}

/// A 32-bit hash of a text and whole numbers (FNV-1a, then a final mix), for the cases' seeds.
pub fn hash_of(text: &str, numbers: &[u32]) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    let mut mix = |byte: u8| hash = (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193);
    text.bytes().for_each(&mut mix);
    for number in numbers {
        number.to_le_bytes().into_iter().for_each(&mut mix);
    }
    hash ^= hash >> 16;
    hash = hash.wrapping_mul(0x7feb_352d);
    hash ^= hash >> 15;
    hash
}

/// The generator of one case of one target.
pub fn case_random(seed: u32, target: &str, index: usize) -> Random {
    Random::new(hash_of(target, &[seed, index as u32]))
}

// --- Changes ---------------------------------------------------------------------------------

/// A change to a seed: the changed bytes from the bytes, a generator and every seed, with words
/// that name the change in a fault's report.
pub type Mutator = fn(&[u8], &mut Random, &[Vec<u8>]) -> (Vec<u8>, String);

/// Values at the edges of the integer types and of common counts.
const EDGES: [u64; 32] = [
    0,
    1,
    2,
    3,
    4,
    7,
    8,
    15,
    16,
    31,
    32,
    63,
    64,
    100,
    127,
    128,
    255,
    256,
    1000,
    1024,
    4095,
    4096,
    32767,
    32768,
    65535,
    65536,
    0x7fff_ffff,
    0x8000_0000,
    0xffff_fffe,
    0xffff_ffff,
    0x3fff_ffff,
    0x4000_0000,
];

/// Numbers that a text format's digits can be replaced by.
const TEXT_NUMBERS: [&str; 20] = [
    "0",
    "-1",
    "1",
    "2",
    "255",
    "65536",
    "2147483647",
    "4294967296",
    "18446744073709551616",
    "1e308",
    "1e309",
    "-1e309",
    "0.5",
    "-0",
    "NaN",
    "Infinity",
    "1e-400",
    "99999999999",
    "",
    "x",
];

/// A place in `bytes`, biased toward the start, where headers keep counts and sizes.
fn place(bytes: &[u8], random: &mut Random) -> usize {
    if bytes.is_empty() {
        return 0;
    }
    if random.below(4) == 0 {
        random.below(bytes.len().min(128))
    } else {
        random.below(bytes.len())
    }
}

/// A range of `bytes`, mostly short.
fn range(bytes: &[u8], random: &mut Random) -> (usize, usize) {
    let from = place(bytes, random);
    let most = (bytes.len() - from.min(bytes.len())).max(1);
    let length = 1 + if random.below(4) == 0 {
        random.below(most)
    } else {
        random.below(most.min(32))
    };
    (from, bytes.len().min(from + length))
}

/// A copy of `bytes` with `inserted` in place of `from..to`.
fn replaced(bytes: &[u8], from: usize, to: usize, inserted: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len() - (to - from) + inserted.len());
    out.extend_from_slice(&bytes[..from]);
    out.extend_from_slice(inserted);
    out.extend_from_slice(&bytes[to..]);
    out
}

fn flip_bit(bytes: &[u8], random: &mut Random, _: &[Vec<u8>]) -> (Vec<u8>, String) {
    let mut out = bytes.to_vec();
    if out.is_empty() {
        return (out, "flip a bit of nothing".into());
    }
    let at = place(&out, random);
    let bit = random.below(8);
    out[at] ^= 1 << bit;
    (out, format!("flip bit {bit} of byte {at}"))
}

fn set_byte(bytes: &[u8], random: &mut Random, _: &[Vec<u8>]) -> (Vec<u8>, String) {
    let mut out = bytes.to_vec();
    if out.is_empty() {
        return (out, "set a byte of nothing".into());
    }
    let at = place(&out, random);
    let value = random.below(256) as u8;
    out[at] = value;
    (out, format!("set byte {at} to {value}"))
}

fn edge_word(bytes: &[u8], random: &mut Random, _: &[Vec<u8>]) -> (Vec<u8>, String) {
    let mut out = bytes.to_vec();
    let width = [1, 2, 4, 8][random.below(4)];
    let big = random.below(4) == 0;
    let at = if random.below(2) == 0 {
        place(&out, random) & !3
    } else {
        place(&out, random)
    };
    let value = EDGES[random.below(EDGES.len())];
    for k in 0..width {
        let shift = 8 * if big { width - 1 - k } else { k };
        if let Some(byte) = out.get_mut(at + k) {
            *byte = if shift >= 64 {
                0
            } else {
                (value >> shift) as u8
            };
        }
    }
    let order = if big { " big-endian" } else { "" };
    (
        out,
        format!("write {value} in {width} bytes{order} at {at}"),
    )
}

fn nudge_word(bytes: &[u8], random: &mut Random, _: &[Vec<u8>]) -> (Vec<u8>, String) {
    let mut out = bytes.to_vec();
    let width = [1, 2, 4][random.below(3)];
    let at = place(&out, random);
    let delta = (1 + random.below(35)) as i64 * if random.below(2) == 0 { 1 } else { -1 };
    let mut value: u64 = 0;
    for k in 0..width {
        value |= u64::from(*out.get(at + k).unwrap_or(&0)) << (8 * k);
    }
    let modulus = 1u64 << (8 * width);
    let value = (value as i64 + delta).rem_euclid(modulus as i64) as u64;
    for k in 0..width {
        if let Some(byte) = out.get_mut(at + k) {
            *byte = (value >> (8 * k)) as u8;
        }
    }
    (out, format!("add {delta} to the {width}-byte word at {at}"))
}

fn cut(bytes: &[u8], random: &mut Random, _: &[Vec<u8>]) -> (Vec<u8>, String) {
    let length = if random.below(4) == 0 {
        random.below((bytes.len() + 1).min(64))
    } else {
        random.below(bytes.len() + 1)
    };
    (bytes[..length].to_vec(), format!("cut to {length} bytes"))
}

fn extend(bytes: &[u8], random: &mut Random, _: &[Vec<u8>]) -> (Vec<u8>, String) {
    let count = 1 + if random.below(4) == 0 {
        random.below(4096)
    } else {
        random.below(64)
    };
    let fill = random.below(3);
    let mut out = bytes.to_vec();
    for _ in 0..count {
        out.push(match fill {
            0 => 0,
            1 => 0xff,
            _ => random.below(256) as u8,
        });
    }
    (out, format!("add {count} bytes at the end"))
}

fn remove(bytes: &[u8], random: &mut Random, _: &[Vec<u8>]) -> (Vec<u8>, String) {
    let (from, to) = range(bytes, random);
    (
        replaced(bytes, from, to, &[]),
        format!("remove bytes {from} to {to}"),
    )
}

fn repeat(bytes: &[u8], random: &mut Random, _: &[Vec<u8>]) -> (Vec<u8>, String) {
    let (from, to) = range(bytes, random);
    let at = place(bytes, random);
    (
        replaced(bytes, at, at, &bytes[from..to]),
        format!("insert a copy of bytes {from} to {to} at {at}"),
    )
}

fn overwrite(bytes: &[u8], random: &mut Random, _: &[Vec<u8>]) -> (Vec<u8>, String) {
    let (from, to) = range(bytes, random);
    let at = place(bytes, random);
    let mut out = bytes.to_vec();
    let length = (to - from).min(out.len().saturating_sub(at));
    out[at..at + length].copy_from_slice(&bytes[from..from + length]);
    (out, format!("copy bytes {from} to {to} over byte {at} on"))
}

fn fill(bytes: &[u8], random: &mut Random, _: &[Vec<u8>]) -> (Vec<u8>, String) {
    let (from, to) = range(bytes, random);
    let value = [0u8, 0xff, 0x7f, 0x80][random.below(4)];
    let mut out = bytes.to_vec();
    out[from..to].fill(value);
    (out, format!("fill bytes {from} to {to} with {value}"))
}

fn splice(bytes: &[u8], random: &mut Random, seeds: &[Vec<u8>]) -> (Vec<u8>, String) {
    let other = &seeds[random.below(seeds.len())];
    let at = random.below(bytes.len() + 1);
    let from = random.below(other.len() + 1);
    let mut out = bytes[..at].to_vec();
    out.extend_from_slice(&other[from..]);
    (
        out,
        format!("join the first {at} bytes to another seed from its byte {from}"),
    )
}

/// The byte changes that every target takes.
pub const BYTE_MUTATORS: &[Mutator] = &[
    flip_bit, set_byte, edge_word, nudge_word, cut, extend, remove, repeat, overwrite, fill, splice,
];

/// The runs of digits, with a sign, a point and an exponent, in a text file's bytes.
fn number_runs(bytes: &[u8]) -> Vec<(usize, usize)> {
    let mut runs = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        if !bytes[at].is_ascii_digit() {
            at += 1;
            continue;
        }
        let from = if at > 0 && bytes[at - 1] == b'-' {
            at - 1
        } else {
            at
        };
        while at < bytes.len() && (bytes[at].is_ascii_digit() || b".eE".contains(&bytes[at])) {
            at += 1;
        }
        runs.push((from, at));
    }
    runs
}

fn text_number(bytes: &[u8], random: &mut Random, _: &[Vec<u8>]) -> (Vec<u8>, String) {
    let runs = number_runs(bytes);
    if runs.is_empty() {
        return (bytes.to_vec(), "no number to change".into());
    }
    let (from, to) = runs[random.below(runs.len())];
    let value = TEXT_NUMBERS[random.below(TEXT_NUMBERS.len())];
    (
        replaced(bytes, from, to, value.as_bytes()),
        format!("write {value:?} for the number at byte {from}"),
    )
}

fn text_line(bytes: &[u8], random: &mut Random, _: &[Vec<u8>]) -> (Vec<u8>, String) {
    let mut starts = vec![0];
    starts.extend(
        bytes
            .iter()
            .enumerate()
            .filter(|&(_, &b)| b == b'\n')
            .map(|(at, _)| at + 1),
    );
    let line = random.below(starts.len());
    let from = starts[line];
    let to = starts.get(line + 1).copied().unwrap_or(bytes.len());
    match random.below(3) {
        0 => (
            replaced(bytes, from, to, &[]),
            format!("remove line {line}"),
        ),
        1 => (
            replaced(bytes, from, from, &bytes[from..to]),
            format!("repeat line {line}"),
        ),
        _ => {
            // At most 64 KiB more, so four such changes keep an input small.
            let times = (2 + random.below(200)).min((65536 / (to - from).max(1)).max(2));
            (
                replaced(bytes, from, to, &bytes[from..to].repeat(times)),
                format!("repeat line {line} {times} times"),
            )
        }
    }
}

/// The changes for a text file, or a text header before binary data: its numbers, its lines and
/// its bytes.
pub const TEXT_AND_BYTE_MUTATORS: &[Mutator] = &[
    flip_bit,
    set_byte,
    edge_word,
    nudge_word,
    cut,
    extend,
    remove,
    repeat,
    overwrite,
    fill,
    splice,
    text_number,
    text_line,
    text_number,
    text_line,
];

/// A case's input: a seed changed one to four times, the seed's place, and the changes in words.
pub struct Input {
    pub bytes: Vec<u8>,
    pub seed: usize,
    pub changes: Vec<String>,
}

/// Changes a copy of one of `seeds` one to four times.
pub fn mutate(seeds: &[Vec<u8>], random: &mut Random, mutators: &[Mutator]) -> Input {
    let seed = random.below(seeds.len());
    let mut bytes = seeds[seed].clone();
    let mut changes = Vec::new();
    for _ in 0..1 + random.below(4) {
        let mutator = mutators[random.below(mutators.len())];
        let (changed, what) = mutator(&bytes, random, seeds);
        bytes = changed;
        changes.push(what);
    }
    Input {
        bytes,
        seed,
        changes,
    }
}

// --- The allocation budget -------------------------------------------------------------------

/// A global allocator that counts what a case's thread allocates against the case's allowance:
/// the engine's own, 64 MiB and 32 bytes for each byte of the input, up to 1 GiB. One allocation
/// past the allowance, or allocations past 8 times it in all, trip the case, and every later
/// allocation in it is refused, so a reader that keeps allocating cannot take the machine's memory
/// before the case ends. An allocation past [`HARD_CEILING`] is refused outright, after a line that
/// names the case or the seed file. A test binary installs it with `#[global_allocator]`.
pub struct BudgetAllocator;

/// The largest allocation that the allocator lets a case make, tripped or not.
const HARD_CEILING: u64 = 1 << 30;
/// How many times the allowance a case may allocate in all, since a reader frees as it goes.
const TOTAL_FACTOR: u64 = 8;

thread_local! {
    static ARMED: Cell<bool> = const { Cell::new(false) };
    static ALLOWANCE: Cell<u64> = const { Cell::new(0) };
    static USED: Cell<u64> = const { Cell::new(0) };
    /// The size of the allocation that tripped the case, and the bytes used then, or zeros.
    static TRIPPED: Cell<(u64, u64)> = const { Cell::new((0, 0)) };
    /// True after the case's first refused allocation, so its line prints once.
    static REFUSED: Cell<bool> = const { Cell::new(false) };
    /// What the thread runs, for the line before a refused allocation.
    static RUNNING: RefCell<Option<Running>> = const { RefCell::new(None) };
}

/// The work that a thread runs, for a refused allocation's line: the target, the case, the seed
/// file of a seed check, and the run's seed.
struct Running {
    target: &'static str,
    /// The case's number, or `u64::MAX` for a seed check.
    case: u64,
    /// The seed file's name during a seed check.
    seed_file: Option<String>,
    run_seed: u32,
}

/// The bytes that an input of `bytes` bytes may make a reader allocate in one array: the engine's
/// model allowance (`modelAllowance` in the engine's file limits).
pub fn allowance(bytes: usize) -> u64 {
    (64u64 << 20).saturating_add(32 * bytes as u64).min(1 << 30)
}

/// One part of a line that [`write_unallocated`] writes: it fills the start of a buffer and gives
/// the bytes it wrote.
type LinePart<'a> = &'a dyn Fn(&mut [u8]) -> usize;

/// Writes `parts` to the error output without allocating: text and whole numbers.
fn write_unallocated(parts: &[LinePart<'_>]) {
    let mut buffer = [0u8; 256];
    let mut at = 0;
    for part in parts {
        at += part(&mut buffer[at..]);
    }
    let _ = std::io::stderr().write_all(&buffer[..at]);
}

/// Writes `text` into `buffer`, as far as it reaches.
fn put_text(buffer: &mut [u8], text: &str) -> usize {
    let n = text.len().min(buffer.len());
    buffer[..n].copy_from_slice(&text.as_bytes()[..n]);
    n
}

/// Writes `value` in digits into `buffer`.
fn put_number(buffer: &mut [u8], mut value: u64) -> usize {
    let mut digits = [0u8; 20];
    let mut n = 0;
    loop {
        digits[n] = b'0' + (value % 10) as u8;
        n += 1;
        value /= 10;
        if value == 0 {
            break;
        }
    }
    let n = n.min(buffer.len());
    for k in 0..n {
        buffer[k] = digits[n - 1 - k];
    }
    n
}

/// True when an allocation of `size` bytes is refused: a case that already tripped its allowance,
/// or an allocation past the hard ceiling.
fn allocation_refused(size: u64, tripped: u64) -> bool {
    tripped != 0 || size > HARD_CEILING
}

/// True when an allocation of `size` bytes, with `used` bytes taken in the case, passes either of
/// the case's limits: one array's allowance, or the total that a case may take.
fn over_allowance(size: u64, used: u64, allowance: u64) -> bool {
    size > allowance || used > TOTAL_FACTOR * allowance
}

impl BudgetAllocator {
    /// Counts `size` bytes against the running case; false refuses the allocation. An allocation
    /// past [`HARD_CEILING`], and every allocation after the case tripped, is refused with a line
    /// that names the case or the seed file, since the process cannot give it.
    fn take(size: usize) -> bool {
        if !ARMED.with(Cell::get) {
            return true;
        }
        let size = size as u64;
        let tripped = TRIPPED.with(Cell::get).0;
        if allocation_refused(size, tripped) {
            Self::refuse(size, tripped != 0);
            return false;
        }
        let used = USED.with(|used| {
            used.set(used.get().saturating_add(size));
            used.get()
        });
        let allowance = ALLOWANCE.with(Cell::get);
        if over_allowance(size, used, allowance) {
            TRIPPED.with(|t| t.set((size, used)));
        }
        true
    }

    /// Writes one line that names the case or the seed file, and stops the process, since the
    /// allocation stays unmade and the runtime cannot continue without it. `after_trip` is true
    /// for an allocation that the case asked for once it had already passed its allowance.
    fn refuse(size: u64, after_trip: bool) {
        if REFUSED.with(|refused| refused.replace(true)) {
            return;
        }
        ARMED.with(|armed| armed.set(false));
        RUNNING.with(|running| {
            let running = running.borrow();
            let target = running.as_ref().map_or("", |r| r.target);
            let seed = running.as_ref().map_or(0, |r| r.run_seed);
            let why = if after_trip {
                " bytes after the input passed its allowance, which the harness refuses; "
            } else {
                " bytes, which the harness refuses; "
            };
            if let Some(file) = running.as_ref().and_then(|r| r.seed_file.as_deref()) {
                write_unallocated(&[
                    &|b| put_text(b, "fuzz "),
                    &|b| put_text(b, target),
                    &|b| put_text(b, " seed "),
                    &|b| put_text(b, file),
                    &|b| put_text(b, ": an allocation of "),
                    &|b| put_number(b, size),
                    &|b| put_text(b, why),
                    &|b| put_text(b, "the seed file holds its input\n"),
                ]);
                return;
            }
            let case = running.as_ref().map_or(u64::MAX, |r| r.case);
            write_unallocated(&[
                &|b| put_text(b, "fuzz "),
                &|b| put_text(b, target),
                &|b| put_text(b, " case "),
                &|b| put_number(b, case),
                &|b| put_text(b, ": an allocation of "),
                &|b| put_number(b, size),
                &|b| put_text(b, why),
                &|b| put_text(b, "bun run fuzz --target "),
                &|b| put_text(b, target),
                &|b| put_text(b, " --seed "),
                &|b| put_number(b, u64::from(seed)),
                &|b| put_text(b, " --case "),
                &|b| put_number(b, case),
                &|b| put_text(b, " keeps its input\n"),
            ]);
        });
    }
}

// SAFETY: every call forwards to the system allocator unchanged, or returns null for an allocation
// that it refuses, as an allocator may. Counting touches only thread-local cells.
unsafe impl GlobalAlloc for BudgetAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if !Self::take(layout.size()) {
            return std::ptr::null_mut();
        }
        // SAFETY: the caller's contract is forwarded as is.
        unsafe { System.alloc(layout) }
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        if !Self::take(layout.size()) {
            return std::ptr::null_mut();
        }
        // SAFETY: the caller's contract is forwarded as is.
        unsafe { System.alloc_zeroed(layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        if !Self::take(new_size) {
            return std::ptr::null_mut();
        }
        // SAFETY: the caller's contract is forwarded as is.
        unsafe { System.realloc(ptr, layout, new_size) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        // SAFETY: the caller's contract is forwarded as is.
        unsafe { System.dealloc(ptr, layout) }
    }
}

// --- Running a target ------------------------------------------------------------------------

/// One reader that the harness feeds.
pub struct Target {
    /// The target's name, which names its seed folder.
    pub name: &'static str,
    /// The changes that its cases make.
    pub mutators: &'static [Mutator],
    /// The share of the run's case count that it runs: costly readers run fewer.
    pub weight: f64,
    /// The least that a case may allocate in one array, whatever its input's size, for a reader
    /// whose own bound is not the file's size, such as a clip's limit on its keys. 0 keeps the
    /// engine's model allowance alone.
    pub floor: u64,
}

/// How one case ended.
enum Outcome {
    Read,
    Refused,
    Fault(&'static str, String),
}

/// A fault, as the report gives it.
struct Fault {
    /// The case's number, or the seed file's name.
    case: String,
    kind: &'static str,
    message: String,
    changes: Option<(String, Vec<String>)>,
    kept: Option<PathBuf>,
}

thread_local! {
    /// The message of the panic that ended the thread's case, which the panic hook keeps.
    static PANIC: RefCell<Option<String>> = const { RefCell::new(None) };
    /// True while the thread runs a case, so the hook keeps its panic instead of printing it.
    static CATCHING: Cell<bool> = const { Cell::new(false) };
}

/// Installs a panic hook that keeps a case's panic for its report, and prints any other.
fn install_hook() {
    static HOOK: Once = Once::new();
    HOOK.call_once(|| {
        let previous = panic::take_hook();
        panic::set_hook(Box::new(move |info| {
            if CATCHING.with(Cell::get) {
                ARMED.with(|armed| armed.set(false));
                let location = info
                    .location()
                    .map(|l| format!(" at {}:{}", l.file(), l.line()))
                    .unwrap_or_default();
                let payload = info
                    .payload()
                    .downcast_ref::<&str>()
                    .map(|s| (*s).to_string())
                    .or_else(|| info.payload().downcast_ref::<String>().cloned())
                    .unwrap_or_else(|| "a panic".into());
                PANIC.with(|panic| {
                    *panic.borrow_mut() = Some(format!("panic{location}: {payload}"))
                });
            } else {
                previous(info);
            }
        }));
    });
}

/// The repository, which holds the seed folders and the folder of kept inputs.
fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// The seed folder of target `name`.
pub fn fixtures(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/fixtures/fuzz")
        .join(name)
}

/// A whole number from the environment, or `fallback`.
fn setting(name: &str, fallback: usize) -> usize {
    std::env::var(name)
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(fallback)
}

/// Reads one input with the case's budget armed and its panic caught. `seed_file` names the file
/// of a seed check, and is absent for a case.
fn run_case(
    target: &Target,
    case: u64,
    bytes: &[u8],
    read: &dyn Fn(&[u8]) -> Result<(), String>,
    seed_file: Option<&str>,
    run_seed: u32,
) -> Outcome {
    // The description is made before the budget is armed, so it allocates freely.
    RUNNING.with(|running| {
        *running.borrow_mut() = Some(Running {
            target: target.name,
            case,
            seed_file: seed_file.map(str::to_owned),
            run_seed,
        });
    });
    let allowance = allowance(bytes.len()).max(target.floor);
    ALLOWANCE.with(|a| a.set(allowance));
    USED.with(|used| used.set(0));
    TRIPPED.with(|tripped| tripped.set((0, 0)));
    REFUSED.with(|refused| refused.set(false));
    CATCHING.with(|catching| catching.set(true));
    ARMED.with(|armed| armed.set(true));
    let result = panic::catch_unwind(AssertUnwindSafe(|| read(bytes)));
    ARMED.with(|armed| armed.set(false));
    CATCHING.with(|catching| catching.set(false));
    let (tripped, used) = TRIPPED.with(Cell::get);
    if tripped > 0 {
        return Outcome::Fault(
            "allocation",
            format!(
                "an allocation of {tripped} bytes, with {used} bytes in all, passed the {allowance} bytes that the input allows"
            ),
        );
    }
    match result {
        Ok(Ok(())) => Outcome::Read,
        Ok(Err(_)) => Outcome::Refused,
        Err(_) => Outcome::Fault(
            "crash",
            PANIC
                .with(|panic| panic.borrow_mut().take())
                .unwrap_or_else(|| "a panic".into()),
        ),
    }
}

/// The cause of a fault, for grouping: its kind and first line, with the numbers left out.
fn cause_of(kind: &str, message: &str) -> String {
    let line = message.lines().next().unwrap_or("");
    let mut out = format!("{kind}: ");
    let mut digits = false;
    for c in line.chars() {
        if c.is_ascii_digit() {
            if !digits {
                out.push('#');
            }
            digits = true;
        } else {
            digits = false;
            out.push(c);
        }
    }
    out
}

/// The work that has run past the hang limit: a seed check, by its place in the folder, or a case.
#[derive(Debug, PartialEq)]
enum Hung {
    Seed(usize),
    Case(u64),
}

/// The work that has run past the hang limit, if any. `millis` is the run's length, `since` when
/// the current work started, and `seed` the seed check's place or -1. Idle time is no hang.
fn hung_work(millis: u64, since: u64, seed: i64, case: u64) -> Option<Hung> {
    if millis.saturating_sub(since) <= HANG.as_millis() as u64 {
        return None;
    }
    if seed >= 0 {
        return Some(Hung::Seed(seed as usize));
    }
    if case != u64::MAX {
        return Some(Hung::Case(case));
    }
    None
}

/// Keeps a case's input in the repository's `target/fuzz-inputs/<name>/`, and returns where.
fn keep(name: &str, case: &str, bytes: &[u8]) -> Option<PathBuf> {
    let folder = root().join("target").join("fuzz-inputs").join(name);
    std::fs::create_dir_all(&folder).ok()?;
    let path = folder.join(format!("case-{case}.bin"));
    std::fs::write(&path, bytes).ok()?;
    Some(path)
}

/// Runs target `target`: writes its made seeds when asked, or checks its seed files and runs its
/// cases with `read`, which returns `Err` for the reader's own refusal. Prints the target's report
/// between `fuzz-block` and `fuzz-end` lines, and panics when a case faulted.
///
/// # Panics
/// When the target has no seed files, or when a seed or a case faulted.
// The harness runs natively only, and its watchdog reads the clock on a thread of its own to stop
// a case that hangs.
#[allow(clippy::disallowed_methods)]
pub fn fuzz(
    target: &Target,
    made: impl FnOnce() -> Vec<(&'static str, Vec<u8>)>,
    read: impl Fn(&[u8]) -> Result<(), String> + Sync,
) {
    let folder = fixtures(target.name);
    if std::env::var_os("NULL3D_FUZZ_WRITE_SEEDS").is_some() {
        std::fs::create_dir_all(&folder).expect("the seed folder");
        for (file, bytes) in made() {
            std::fs::write(folder.join(file), bytes).expect("a seed file");
        }
        return;
    }
    install_hook();
    let mut files: Vec<String> = std::fs::read_dir(&folder)
        .map(|entries| {
            entries
                .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
                .filter(|name| !name.starts_with('.'))
                .collect()
        })
        .unwrap_or_default();
    files.sort();
    assert!(
        !files.is_empty(),
        "the fuzz target {} has no seed files in {}: run bun run fuzz --write-seeds",
        target.name,
        folder.display()
    );
    let seeds: Vec<Vec<u8>> = files
        .iter()
        .map(|file| std::fs::read(folder.join(file)).expect("a seed file"))
        .collect();
    let seed = setting("NULL3D_FUZZ_SEED", DEFAULT_SEED as usize) as u32;
    let cases = ((setting("NULL3D_FUZZ_CASES", DEFAULT_CASES) as f64 * target.weight).round()
        as usize)
        .max(1);
    let single = std::env::var("NULL3D_FUZZ_CASE")
        .ok()
        .and_then(|value| value.parse::<usize>().ok());
    let range = single.map_or(0..cases, |case| case..case + 1);

    let mut faults: Vec<Fault> = Vec::new();
    let mut read_count = 0;
    let mut refused = 0;

    // The case or seed that runs and when it started, which a watchdog reads to stop work that
    // hangs. The watchdog starts before the seed checks, so a reader that hangs on a seed stops
    // too.
    let started = Instant::now();
    let running = AtomicU64::new(u64::MAX);
    let seed_running = AtomicI64::new(-1);
    let since = AtomicU64::new(0);
    let finished = AtomicBool::new(false);
    std::thread::scope(|scope| {
        scope.spawn(|| {
            while !finished.load(Ordering::Acquire) {
                std::thread::sleep(Duration::from_millis(200));
                let millis = started.elapsed().as_millis() as u64;
                let hung = hung_work(
                    millis,
                    since.load(Ordering::Acquire),
                    seed_running.load(Ordering::Acquire),
                    running.load(Ordering::Acquire),
                );
                let Some(hung) = hung else {
                    continue;
                };
                match hung {
                    Hung::Seed(at) => {
                        println!(
                            "fuzz-block\n{:<20} fault in seed {} (crash): the reader ran for more than {} seconds on the seed, so the harness stopped the process\nfuzz-end",
                            target.name,
                            files[at],
                            HANG.as_secs()
                        );
                        std::process::abort();
                    }
                    Hung::Case(case) => {
                        let input = mutate(
                            &seeds,
                            &mut case_random(seed, target.name, case as usize),
                            target.mutators,
                        );
                        let kept = keep(target.name, &case.to_string(), &input.bytes);
                        println!(
                            "fuzz-block\n{:<20} fault in case {case} (crash): the reader ran for more than {} seconds on the case, so the harness stopped the process\n    from seed {}: {}\n    input kept in {}\nfuzz-end",
                            target.name,
                            HANG.as_secs(),
                            files[input.seed],
                            input.changes.join("; "),
                            kept.map(|p| p.display().to_string()).unwrap_or_default()
                        );
                        std::process::abort();
                    }
                }
            }
        });
        if single.is_none() {
            for (at, (file, bytes)) in files.iter().zip(&seeds).enumerate() {
                since.store(started.elapsed().as_millis() as u64, Ordering::Release);
                seed_running.store(at as i64, Ordering::Release);
                let outcome = run_case(target, u64::MAX, bytes, &read, Some(file), seed);
                seed_running.store(-1, Ordering::Release);
                let expected_read = !file.starts_with("refused-");
                let fault = match outcome {
                    Outcome::Fault(kind, message) => Some((kind, message)),
                    Outcome::Read if !expected_read => Some((
                        "seed",
                        "the seed reads, and a seed whose name starts with refused- must be refused".into(),
                    )),
                    Outcome::Refused if expected_read => Some((
                        "seed",
                        "the seed is refused, and a seed must read unless its name starts with refused-. Make the seeds again with bun run fuzz --write-seeds, or replace the file".into(),
                    )),
                    _ => None,
                };
                if let Some((kind, message)) = fault {
                    faults.push(Fault {
                        case: file.clone(),
                        kind,
                        message,
                        changes: None,
                        kept: None,
                    });
                }
            }
        }
        let mut kept_causes = std::collections::BTreeSet::new();
        for case in range.clone() {
            let input = mutate(
                &seeds,
                &mut case_random(seed, target.name, case),
                target.mutators,
            );
            // A single case keeps its input first, since a case that the allocator refuses ends
            // the process.
            if single.is_some() {
                keep(target.name, &case.to_string(), &input.bytes);
            }
            since.store(started.elapsed().as_millis() as u64, Ordering::Release);
            running.store(case as u64, Ordering::Release);
            let outcome = run_case(target, case as u64, &input.bytes, &read, None, seed);
            running.store(u64::MAX, Ordering::Release);
            match outcome {
                Outcome::Read => read_count += 1,
                Outcome::Refused => refused += 1,
                Outcome::Fault(kind, message) => {
                    let first = kept_causes.insert(cause_of(kind, &message));
                    faults.push(Fault {
                        case: case.to_string(),
                        kind,
                        message,
                        changes: Some((files[input.seed].clone(), input.changes)),
                        kept: if first {
                            keep(target.name, &case.to_string(), &input.bytes)
                        } else {
                            None
                        },
                    });
                }
            }
        }
        finished.store(true, Ordering::Release);
    });

    let report = report(target.name, range.len(), read_count, refused, &faults, seed);
    println!("fuzz-block\n{report}\nfuzz-end");
    assert!(faults.is_empty(), "{report}");
}

/// The lines that report a target's run: its counts, then each cause of fault with its first case.
fn report(
    name: &str,
    cases: usize,
    read: usize,
    refused: usize,
    faults: &[Fault],
    seed: u32,
) -> String {
    let mut lines = vec![format!(
        "{name:<20} {cases} cases: {read} read, {refused} refused, {} faults",
        faults.len()
    )];
    let mut causes: BTreeMap<String, Vec<&Fault>> = BTreeMap::new();
    let mut order = Vec::new();
    for fault in faults {
        let cause = cause_of(fault.kind, &fault.message);
        if !causes.contains_key(&cause) {
            order.push(cause.clone());
        }
        causes.entry(cause).or_default().push(fault);
    }
    for cause in order {
        let group = &causes[&cause];
        let fault = group[0];
        let seed_file = fault.changes.is_none();
        let place = if seed_file {
            format!("seed {}", fault.case)
        } else {
            format!("case {}", fault.case)
        };
        let more = if group.len() > 1 {
            format!(", and {} more cases of the same cause", group.len() - 1)
        } else {
            String::new()
        };
        lines.push(format!(
            "  fault in {place}{more} ({}): {}",
            fault.kind,
            fault.message.replace('\n', "\n    ")
        ));
        if let Some((seed, changes)) = &fault.changes {
            lines.push(format!("    from seed {seed}: {}", changes.join("; ")));
        }
        if let Some(path) = &fault.kept {
            lines.push(format!("    input kept in {}", path.display()));
        }
        if !seed_file {
            lines.push(format!(
                "    again: bun run fuzz --target {name} --seed {seed} --case {}",
                fault.case
            ));
        }
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hang_names_the_seed_or_the_case() {
        let limit = HANG.as_millis() as u64;
        assert_eq!(hung_work(limit, 0, -1, u64::MAX), None);
        assert_eq!(hung_work(limit + 1, 0, -1, u64::MAX), None);
        assert_eq!(hung_work(limit + 1, 0, 3, u64::MAX), Some(Hung::Seed(3)));
        assert_eq!(hung_work(limit + 1, 0, -1, 7), Some(Hung::Case(7)));
        // The time is measured from when the current work started, not the whole run's length.
        assert_eq!(hung_work(10 * limit, 10 * limit - 5, -1, 7), None);
    }

    #[test]
    fn a_case_refuses_every_allocation_after_it_trips() {
        assert!(!allocation_refused(16, 0));
        assert!(allocation_refused(16, 1), "a later allocation is refused");
        assert!(allocation_refused(HARD_CEILING + 1, 0));
        assert!(over_allowance(10, 0, 5));
        assert!(!over_allowance(5, 0, 5));
        assert!(over_allowance(1, TOTAL_FACTOR * 5 + 1, 5));
    }

    #[test]
    fn the_rerun_line_carries_the_seed_and_the_case() {
        let faults = [Fault {
            case: "67".into(),
            kind: "allocation",
            message: "an array past the allowance".into(),
            changes: Some(("a seed".into(), Vec::new())),
            kept: None,
        }];
        let report = report("tga", 1, 0, 0, &faults, 7);
        assert!(
            report.contains("--target tga --seed 7 --case 67"),
            "{report}"
        );
    }
}
