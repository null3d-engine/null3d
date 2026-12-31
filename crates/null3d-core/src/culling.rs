//! Frustum culling of bounding spheres, four spheres per SIMD operation.
//!
//! Spheres come in four arrays (x, y, z, radius), so one `f32x4` load per array brings four
//! spheres into registers. `std::simd` compiles to WebAssembly `simd128` and to Arm NEON from the
//! same code. The SIMD test and the scalar reference use the same operations in the same order,
//! without fused multiply-adds, so they return identical results, even on plane boundaries.
//!
//! Sphere centers are relative to their grid cells' centers (see [`crate::cells`]), and the
//! frustum is relative to the camera. A run of rows in one cell is tested against the frustum
//! moved into that cell ([`Frustum::moved_by`]), so the test per sphere stays the same. A run
//! whose rows lie in different cells adds each row's camera offset to its center first.
//!
//! Bucketed culling also tests layer masks (see [`crate::layers`]). A set of rows that share one
//! mask outside the view's layers is skipped whole. A set whose rows have masks of their own keeps
//! only the visible rows on the view's layers.
//!
//! It also picks levels of detail (see [`crate::levels`]): a visible row whose bucket has coarser
//! levels lands in the bucket of the level that its distance and scale pick, and inside a fading
//! band in two fade buckets, whose entries come in pairs: the entry, then the fade value's bits.

use std::collections::TryReserveError;
use std::ops::Range;
use std::simd::StdFloat;
use std::simd::prelude::*;

use crate::alloc::renew_room;
use crate::cells::CELL_SHIFT;
use crate::instances::{BatchTable, InstanceBatch};
use crate::jobs::JobSystem;
use crate::layers::shares_layer;
use crate::levels::{CARD_GROW, DrawRange, LevelLink, LevelRule, Picked};
use crate::memory::{MemoryUse, vec_bytes};
use crate::occlusion::OcclusionBuffer;
use crate::shared::SharedMut;
use crate::world::{SphereArrays, UNBOUNDED_RADIUS};

/// Spheres per chunk when [`cull_parallel`] splits the work; a multiple of four.
pub const CULL_CHUNK: u32 = 4096;

/// For each 4-bit visibility mask, the byte shuffle that moves the visible 32-bit lanes to the
/// front, in order. Unused output bytes select index 128, which reads as zero.
const COMPACT: [[u8; 16]; 16] = {
    let mut table = [[128u8; 16]; 16];
    let mut mask = 0;
    while mask < 16 {
        let mut packed = 0;
        let mut lane = 0;
        while lane < 4 {
            if mask & (1 << lane) != 0 {
                let mut byte = 0;
                while byte < 4 {
                    table[mask][packed * 4 + byte] = (lane * 4 + byte) as u8;
                    byte += 1;
                }
                packed += 1;
            }
            lane += 1;
        }
        mask += 1;
    }
    table
};

/// Six normalized planes `(nx, ny, nz, d)`, each with its normal pointing into the frustum. A
/// sphere with centre `c` and radius `r` is inside a plane when `n · c + d >= -r`, and visible
/// when it is inside all six. The order is left, right, bottom, top, near and far.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Frustum {
    planes: [[f32; 4]; 6],
}

impl Frustum {
    /// The frustum of a view-projection matrix in column-major order (element `[col * 4 + row]`),
    /// with WebGPU's clip space: x and y in [-w, w] and depth in [0, w]. This also covers reversed
    /// depth, which swaps the near and far planes. A plane that degenerates to a zero normal,
    /// such as the far plane of an infinite projection, becomes one that never culls.
    pub fn from_view_projection(m: &[f32; 16]) -> Frustum {
        let row = |i: usize| [m[i], m[4 + i], m[8 + i], m[12 + i]];
        let (r0, r1, r2, r3) = (row(0), row(1), row(2), row(3));
        let add = |a: [f32; 4], b: [f32; 4]| std::array::from_fn(|k| a[k] + b[k]);
        let sub = |a: [f32; 4], b: [f32; 4]| std::array::from_fn(|k| a[k] - b[k]);
        Frustum::from_planes([
            add(r3, r0),
            sub(r3, r0),
            add(r3, r1),
            sub(r3, r1),
            r2,
            sub(r3, r2),
        ])
    }

    /// A frustum from six planes `(nx, ny, nz, d)` with inward normals. Each plane is
    /// normalized.
    pub fn from_planes(planes: [[f32; 4]; 6]) -> Frustum {
        Frustum {
            planes: planes.map(normalize_plane),
        }
    }

    /// The six normalized planes.
    pub fn planes(&self) -> &[[f32; 4]; 6] {
        &self.planes
    }

    /// This frustum as seen from a point `offset` away from its origin: a sphere at `c` is inside
    /// the moved frustum when a sphere at `c + offset` is inside this one. Each plane's distance
    /// is computed in 64-bit floats and rounded once.
    pub fn moved_by(&self, offset: [f32; 3]) -> Frustum {
        Frustum {
            planes: self.planes.map(|[x, y, z, d]| {
                let moved = f64::from(d)
                    + f64::from(x) * f64::from(offset[0])
                    + f64::from(y) * f64::from(offset[1])
                    + f64::from(z) * f64::from(offset[2]);
                [x, y, z, moved as f32]
            }),
        }
    }

    /// True when the sphere touches or crosses the inside of every plane. This is the scalar
    /// test; [`cull_spheres`] returns the same answers four at a time.
    #[inline(always)]
    pub fn contains_sphere(&self, x: f32, y: f32, z: f32, radius: f32) -> bool {
        let limit = -radius;
        self.planes
            .iter()
            .all(|p| x * p[0] + y * p[1] + z * p[2] + p[3] >= limit)
    }
}

/// The distance from the camera to the far side of the farthest sphere of `rows` in `frustum`, or 0
/// without one. `offset` gives what to add to a row's center to place it relative to the camera,
/// and `end` the distance past which the row does not count: it counts while its nearest point lies
/// within that distance. A hidden sphere, whose radius is negative, and an unbounded one never
/// count.
#[inline(always)]
pub(crate) fn farthest_sphere(
    frustum: &Frustum,
    spheres: &SphereArrays<'_>,
    rows: usize,
    offset: impl Fn(usize) -> [f32; 3],
    end: impl Fn(usize) -> f32,
) -> f32 {
    let planes = frustum.planes.map(|p| p.map(f32x4::splat));
    let rows = rows.min(shortest(spheres));
    let mut far = f32x4::splat(0.0);
    let mut first = 0;
    while first < rows {
        // The lanes past the last row repeat it.
        let row = |lane: usize| (first + lane).min(rows - 1);
        let ends = f32x4::from_array([0, 1, 2, 3].map(|lane| end(row(lane))));
        if ends.simd_lt(f32x4::splat(0.0)).all() {
            first += 4;
            continue;
        }
        let read = |values: &[f32]| {
            values[first..].first_chunk().map_or_else(
                || f32x4::from_array([0, 1, 2, 3].map(|k| values[row(k)])),
                |&v| f32x4::from_array(v),
            )
        };
        let offsets = [0, 1, 2, 3].map(|lane| offset(row(lane)));
        let place = |values: &[f32], axis: usize| {
            read(values) + f32x4::from_array(offsets.map(|offset| offset[axis]))
        };
        let (x, y, z) = (
            place(spheres.xs, 0),
            place(spheres.ys, 1),
            place(spheres.zs, 2),
        );
        let radius = read(spheres.radii);
        let center = (x * x + y * y + z * z).sqrt();
        let mut counts = radius.simd_ge(f32x4::splat(0.0))
            & radius.simd_lt(f32x4::splat(UNBOUNDED_RADIUS))
            & (center - radius).simd_le(ends);
        for p in &planes {
            counts &= (x * p[0] + y * p[1] + z * p[2] + p[3]).simd_ge(-radius);
        }
        far = far.simd_max(counts.select(center + radius, f32x4::splat(0.0)));
        first += 4;
    }
    far.reduce_max()
}

/// Scales a plane to a unit normal, or returns a plane that keeps everything when the normal
/// has no length.
fn normalize_plane(p: [f32; 4]) -> [f32; 4] {
    let len = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt();
    if len > 0.0 && len.is_finite() {
        p.map(|v| v / len)
    } else {
        [0.0, 0.0, 0.0, 1.0]
    }
}

/// Checks the range and the output room shared by every culling function.
fn check_range(positions: usize, range: &Range<u32>, out: &[u32]) {
    assert!(range.start <= range.end, "range {range:?} is reversed");
    assert!(
        range.end as usize <= positions,
        "range {range:?} is past the {positions} positions"
    );
    assert!(
        out.len() >= range.len(),
        "the output holds {} indices, fewer than the {} spheres tested",
        out.len(),
        range.len()
    );
}

/// Where a culling loop finds the sphere at each position of its range, and the row it lists for
/// that position.
trait Positions {
    /// The centres' x, y and z, and the radii, of positions `i..i + 4`, one position per lane.
    fn spheres4(&self, i: usize) -> [f32x4; 4];
    /// The centre and the radius at position `i`.
    fn sphere(&self, i: usize) -> [f32; 4];
    /// The rows of positions `i..i + 4`.
    fn rows4(&self, i: usize) -> u32x4;
    /// The row of position `i`.
    fn row(&self, i: usize) -> u32;
}

/// Spheres whose positions are their rows.
struct InOrder<'a>(SphereArrays<'a>);

impl Positions for InOrder<'_> {
    #[inline(always)]
    fn spheres4(&self, i: usize) -> [f32x4; 4] {
        let SphereArrays { xs, ys, zs, radii } = self.0;
        [xs, ys, zs, radii].map(|v| f32x4::from_slice(&v[i..i + 4]))
    }

    #[inline(always)]
    fn sphere(&self, i: usize) -> [f32; 4] {
        let SphereArrays { xs, ys, zs, radii } = self.0;
        [xs[i], ys[i], zs[i], radii[i]]
    }

    #[inline(always)]
    fn rows4(&self, i: usize) -> u32x4 {
        u32x4::splat(i as u32) + u32x4::from_array([0, 1, 2, 3])
    }

    #[inline(always)]
    fn row(&self, i: usize) -> u32 {
        i as u32
    }
}

/// Spheres stored by row, at the rows that a list names by position.
struct Gathered<'a> {
    spheres: SphereArrays<'a>,
    rows: &'a [u32],
}

impl Positions for Gathered<'_> {
    #[inline(always)]
    fn spheres4(&self, i: usize) -> [f32x4; 4] {
        let rows = self.rows4(i).to_array().map(|row| row as usize);
        let SphereArrays { xs, ys, zs, radii } = self.spheres;
        [xs, ys, zs, radii].map(|v| f32x4::from_array(rows.map(|row| v[row])))
    }

    #[inline(always)]
    fn sphere(&self, i: usize) -> [f32; 4] {
        InOrder(self.spheres).sphere(self.rows[i] as usize)
    }

    #[inline(always)]
    fn rows4(&self, i: usize) -> u32x4 {
        u32x4::from_slice(&self.rows[i..i + 4])
    }

    #[inline(always)]
    fn row(&self, i: usize) -> u32 {
        self.rows[i]
    }
}

/// Spheres in different cells, each moved by its row's cell's offset from the camera,
/// `offsets[cells[row]]`, so a frustum relative to the camera tests them. The four lanes and the
/// single sphere add the offsets the same way, so they agree.
struct InCells<'a, P> {
    positions: P,
    cells: &'a [u32],
    offsets: &'a [[f32; 4]],
}

impl<P: Positions> Positions for InCells<'_, P> {
    #[inline(always)]
    fn spheres4(&self, i: usize) -> [f32x4; 4] {
        let [x, y, z, r] = self.positions.spheres4(i);
        let rows = self.positions.rows4(i).to_array();
        let o = rows.map(|row| self.offsets[self.cells[row as usize] as usize]);
        [
            x + f32x4::from_array(o.map(|v| v[0])),
            y + f32x4::from_array(o.map(|v| v[1])),
            z + f32x4::from_array(o.map(|v| v[2])),
            r,
        ]
    }

    #[inline(always)]
    fn sphere(&self, i: usize) -> [f32; 4] {
        let [x, y, z, r] = self.positions.sphere(i);
        let o = self.offsets[self.cells[self.positions.row(i) as usize] as usize];
        [x + o[0], y + o[1], z + o[2], r]
    }

    #[inline(always)]
    fn rows4(&self, i: usize) -> u32x4 {
        self.positions.rows4(i)
    }

    #[inline(always)]
    fn row(&self, i: usize) -> u32 {
        self.positions.row(i)
    }
}

/// Writes the indices of the spheres in `range` that are inside the frustum to `out`, in
/// increasing order, and returns how many it wrote. Four spheres are tested per SIMD operation.
///
/// # Panics
/// When the range is past the arrays, or `out` is shorter than the range.
pub fn cull_spheres(
    frustum: &Frustum,
    xs: &[f32],
    ys: &[f32],
    zs: &[f32],
    rs: &[f32],
    range: Range<u32>,
    out: &mut [u32],
) -> usize {
    let spheres = SphereArrays {
        xs,
        ys,
        zs,
        radii: rs,
    };
    check_range(shortest(&spheres), &range, out);
    cull_positions(frustum, range, out, &InOrder(spheres))
}

/// The length of the shortest of the four sphere arrays.
fn shortest(spheres: &SphereArrays<'_>) -> usize {
    let SphereArrays { xs, ys, zs, radii } = spheres;
    xs.len().min(ys.len()).min(zs.len()).min(radii.len())
}

/// [`cull_spheres`] for spheres in different cells: each center first moves by its cell's offset
/// from the camera, `offsets[cells[i]]`, and the frustum is relative to the camera. The SIMD test
/// and the scalar tail add the offsets the same way, so they agree.
///
/// # Panics
/// As for [`cull_spheres`], and when `cells` ends before the range does or names a cell past
/// `offsets`.
pub fn cull_spheres_in_cells(
    frustum: &Frustum,
    spheres: SphereArrays<'_>,
    cells: &[u32],
    offsets: &[[f32; 4]],
    range: Range<u32>,
    out: &mut [u32],
) -> usize {
    check_range(shortest(&spheres).min(cells.len()), &range, out);
    let positions = InCells {
        positions: InOrder(spheres),
        cells,
        offsets,
    };
    cull_positions(frustum, range, out, &positions)
}

/// Writes the rows of the positions in `range` whose spheres are inside the frustum to `out`, in
/// the order of their positions, and returns how many it wrote.
#[inline(always)]
fn cull_positions(
    frustum: &Frustum,
    range: Range<u32>,
    out: &mut [u32],
    positions: &impl Positions,
) -> usize {
    let planes = frustum.planes.map(|p| p.map(f32x4::splat));
    let (start, end) = (range.start as usize, range.end as usize);
    let simd_end = start + (end - start) / 4 * 4;
    let mut n = 0;
    let mut i = start;
    while i < simd_end {
        let [x, y, z, r] = positions.spheres4(i);
        let limit = -r;
        let mut inside = mask32x4::splat(true);
        for p in &planes {
            inside &= (x * p[0] + y * p[1] + z * p[2] + p[3]).simd_ge(limit);
        }
        let bits = inside.to_bitmask() as usize;
        // Shuffle the visible rows to the front and store all four lanes; only the visible ones
        // count. `n` is at most `i - start`, so the store stays inside `out`, which holds a slot
        // per sphere.
        let rows = positions.rows4(i).to_ne_bytes();
        let packed = shuffle_bytes(rows, u8x16::from_array(COMPACT[bits]));
        u32x4::from_ne_bytes(packed).copy_to_slice(&mut out[n..n + 4]);
        n += bits.count_ones() as usize;
        i += 4;
    }
    for i in simd_end..end {
        let [x, y, z, radius] = positions.sphere(i);
        out[n] = positions.row(i);
        n += usize::from(frustum.contains_sphere(x, y, z, radius));
    }
    n
}

/// The bytes of `bytes` that `picks` selects, with 0 where a pick is 16 or more. On WebAssembly
/// this is one `i8x16.swizzle`: the portable `swizzle_dyn` lowers to it only in code compiled
/// with SIMD, and the standard library that the single-threaded build links was compiled without.
#[inline(always)]
pub(crate) fn shuffle_bytes(bytes: u8x16, picks: u8x16) -> u8x16 {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        use std::arch::wasm32::{u8x16_swizzle, v128};
        u8x16_swizzle(v128::from(bytes), v128::from(picks)).into()
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        bytes.swizzle_dyn(picks)
    }
}

/// The scalar version of [`cull_spheres`], one sphere at a time. It returns the same indices.
///
/// # Panics
/// As for [`cull_spheres`].
pub fn cull_spheres_reference(
    frustum: &Frustum,
    xs: &[f32],
    ys: &[f32],
    zs: &[f32],
    rs: &[f32],
    range: Range<u32>,
    out: &mut [u32],
) -> usize {
    let spheres = SphereArrays {
        xs,
        ys,
        zs,
        radii: rs,
    };
    check_range(shortest(&spheres), &range, out);
    let mut n = 0;
    for i in range {
        let k = i as usize;
        if frustum.contains_sphere(xs[k], ys[k], zs[k], rs[k]) {
            out[n] = i;
            n += 1;
        }
    }
    n
}

/// Visible indices at or above this count are packed by a parallel loop; fewer are copied on
/// the calling thread, which is faster than waking the workers.
const PARALLEL_PACK_THRESHOLD: usize = 1 << 15;
/// Spheres at or above this count are culled on the job workers too; fewer are culled on the
/// calling thread, which takes less time than waking the workers and waiting for them.
const PARALLEL_CULL_THRESHOLD: usize = 1 << 14;
/// The same threshold when the job workers already had work this frame and are still awake, so
/// handing them chunks costs little: two chunks' worth.
const AWAKE_PARALLEL_CULL_THRESHOLD: usize = 2 * CULL_CHUNK as usize;

/// True when culling `spheres` spheres goes faster spread over the job workers.
pub(crate) fn cull_in_parallel(jobs: &JobSystem, spheres: usize) -> bool {
    let threshold = if jobs.workers_busy_this_frame() {
        AWAKE_PARALLEL_CULL_THRESHOLD
    } else {
        PARALLEL_CULL_THRESHOLD
    };
    jobs.worker_count() > 0 && spheres >= threshold
}

/// The output of [`cull_parallel`]: the index list, a scratch list each chunk culls into, and one
/// offset per chunk, all allocated once with room for every sphere.
#[derive(Clone, Debug)]
pub struct CullOutput {
    indices: Vec<u32>,
    scratch: Vec<u32>,
    offsets: Vec<u32>,
    len: usize,
}

impl CullOutput {
    /// Room for up to `max_spheres` spheres.
    pub fn with_capacity(max_spheres: u32) -> Self {
        Self {
            indices: vec![0; max_spheres as usize],
            scratch: vec![0; max_spheres as usize],
            offsets: vec![0; max_spheres.div_ceil(CULL_CHUNK) as usize + 1],
            len: 0,
        }
    }

    /// The largest sphere count this output can take.
    pub fn capacity(&self) -> u32 {
        self.indices.len() as u32
    }

    /// The indices of the visible spheres, in increasing order.
    pub fn visible(&self) -> &[u32] {
        &self.indices[..self.len]
    }

    /// The number of visible spheres.
    pub fn len(&self) -> usize {
        self.len
    }

    /// True when no sphere was visible.
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }
}

/// Culls every sphere on the calling thread and the job workers, in chunks of [`CULL_CHUNK`],
/// and compacts the visible indices into one list in increasing order. A few thousand spheres or
/// fewer are culled on the calling thread alone, and more when the workers had no other work this
/// frame. It allocates nothing and returns the number of visible spheres.
///
/// Each chunk culls into its own part of a scratch list and records its count. A prefix sum over
/// the counts gives each chunk's place in the output, and a second loop copies every chunk
/// there, in parallel when the list is long.
///
/// # Panics
/// When `out` has less room than there are spheres.
pub fn cull_parallel(
    jobs: &JobSystem,
    frustum: &Frustum,
    spheres: SphereArrays<'_>,
    out: &mut CullOutput,
) -> usize {
    let count = u32::try_from(spheres.len()).expect("at most u32::MAX spheres");
    assert!(
        count <= out.capacity(),
        "the cull output holds {} spheres, fewer than {count}",
        out.capacity()
    );
    let chunks = count.div_ceil(CULL_CHUNK) as usize;
    if !cull_in_parallel(jobs, count as usize) {
        // One thread culls straight into the output.
        out.len = cull_spheres(
            frustum,
            spheres.xs,
            spheres.ys,
            spheres.zs,
            spheres.radii,
            0..count,
            &mut out.indices,
        );
        return out.len;
    }

    let scratch = SharedMut::new(&mut out.scratch);
    let counts = SharedMut::new(&mut out.offsets);
    jobs.parallel_for(count, CULL_CHUNK, &|range, _| {
        let chunk = (range.start / CULL_CHUNK) as usize;
        // SAFETY: each chunk writes only its own part of the scratch list and its own count; the
        // parts of different chunks do not overlap.
        let dst = unsafe { scratch.slice(range.start as usize, range.len()) };
        let visible = cull_spheres(
            frustum,
            spheres.xs,
            spheres.ys,
            spheres.zs,
            spheres.radii,
            range,
            dst,
        );
        // SAFETY: as above.
        unsafe { counts.write(chunk, visible as u32) };
    });

    // Counts become offsets: chunk `c` goes to `offsets[c]..offsets[c + 1]`.
    let mut total = 0;
    for offset in &mut out.offsets[..chunks] {
        let visible = *offset;
        *offset = total;
        total += visible;
    }
    out.offsets[chunks] = total;
    let (offsets, scratch) = (&out.offsets, &out.scratch);
    let indices = SharedMut::new(&mut out.indices);
    let pack = |chunk: usize| {
        let (at, end) = (offsets[chunk] as usize, offsets[chunk + 1] as usize);
        let from = chunk * CULL_CHUNK as usize;
        // SAFETY: the offsets are a prefix sum, so the output ranges of different chunks do not
        // overlap.
        unsafe { indices.slice(at, end - at) }.copy_from_slice(&scratch[from..from + end - at]);
    };
    if total as usize >= PARALLEL_PACK_THRESHOLD {
        jobs.parallel_for_work(chunks as u32, 1, total, &|range, _| {
            for chunk in range {
                pack(chunk as usize);
            }
        });
    } else {
        (0..chunks).for_each(pack);
    }
    out.len = total as usize;
    out.len
}

/// The bucket of a run whose rows each look up their own bucket in the row bucket table.
pub const BY_ROW: u32 = u32::MAX - 1;
/// A row bucket that draws nowhere: the row is culled but never listed.
pub const NO_BUCKET: u32 = u32::MAX;
/// The cell of a run whose rows each look up their own cell in their set's cells.
pub const ROW_CELLS: u32 = u32::MAX;

/// A run of rows for [`cull_into_buckets`]: positions `start..end` of one set of sphere arrays,
/// which are its rows unless the set lists its rows in an order of their own ([`SetOrder`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CullRun {
    /// The set that holds the run's spheres, numbered as the caller's set function reads it.
    pub set: u32,
    /// The first position.
    pub start: u32,
    /// One past the last position.
    pub end: u32,
    /// The bucket of every visible row, or [`BY_ROW`] to look each row up in the row buckets.
    pub bucket: u32,
    /// The first place in the row bucket table of the row that the run's first position lists,
    /// which a run that looks each row up adds to the row index. 0 for the scene's own table.
    pub bucket_base: u32,
    /// Added to each visible row to make its list entry.
    pub base: u32,
    /// The cell index of every row, or [`ROW_CELLS`] to look each row up in its set's cells.
    pub cell: u32,
}

impl CullRun {
    fn len(&self) -> usize {
        (self.end - self.start) as usize
    }
}

/// How a set's runs reach its rows: the rows of a scene kept in cell order, for example, are not
/// in the order of their slots.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SetOrder<'a> {
    /// A run's positions are the set's rows, and the spheres are by row.
    Rows,
    /// A run's positions index this list of rows, and the spheres are copies of the rows' spheres
    /// at their positions in the list. The runs of such a set each lie in one cell.
    Copied(&'a [u32]),
    /// A run's positions index this list of rows, and the spheres are by row. Each sphere moves
    /// by its row's offset from the camera, as with [`ROW_CELLS`], whatever the run's cell.
    Gathered(&'a [u32]),
}

/// The layer masks of a set's rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SetLayers<'a> {
    /// Every row has this mask.
    All(u32),
    /// Each row has its own mask: row `i` has the mask at `i`.
    Rows(&'a [u32]),
}

/// The rows of one set that runs cull: their spheres, relative to their cells' centers, each row's
/// cell index, which only runs with [`ROW_CELLS`] read, how runs reach the rows, and their layer
/// masks.
#[derive(Clone, Copy, Debug)]
pub struct CullSet<'a> {
    /// The spheres, by row or by position as `order` says.
    pub spheres: SphereArrays<'a>,
    /// Each row's cell index, or an empty slice when no run of the set looks cells up.
    pub cells: &'a [u32],
    /// How the runs' positions name rows.
    pub order: SetOrder<'a>,
    /// The rows' layer masks.
    pub layers: SetLayers<'a>,
}

/// What one view culls against: its frustum, relative to its camera, the offset from its camera
/// to each cell's center, by cell index, its layer mask, and the occlusion buffer that its
/// blockers drew, if any.
#[derive(Clone, Copy, Debug)]
pub struct CullView<'a> {
    /// The view's frustum, relative to its camera.
    pub frustum: &'a Frustum,
    /// The offset from the camera to each cell's center, by cell index.
    pub offsets: &'a [[f32; 4]],
    /// The view's layer mask: a row draws when its mask shares a bit with it.
    pub layers: u32,
    /// The buffer that hides rows behind the view's blockers, or `None` for a view without.
    pub occlusion: Option<&'a OcclusionBuffer>,
}

/// Keeps the entries of `entries` whose spheres the occlusion buffer does not hide, in order, and
/// returns how many it kept. Each entry indexes `spheres`, and `offset` gives the offset from the
/// camera to the entry's cell. The buffer tests four spheres at a time.
pub(crate) fn keep_unoccluded(
    buffer: &OcclusionBuffer,
    entries: &mut [u32],
    spheres: SphereArrays<'_>,
    offset: &dyn Fn(u32) -> [f32; 4],
    grow: &dyn Fn(u32) -> f32,
) -> usize {
    let (n, mut kept, mut i) = (entries.len(), 0, 0);
    while i < n {
        let lanes = (n - i).min(4);
        // Lanes past the entries keep a negative radius, which is never hidden.
        let ([mut x, mut y, mut z], mut r) = ([[0.0f32; 4]; 3], [-1.0f32; 4]);
        for l in 0..lanes {
            let entry = entries[i + l];
            let k = entry as usize;
            let [ox, oy, oz, _] = offset(entry);
            (x[l], y[l], z[l]) = (spheres.xs[k] + ox, spheres.ys[k] + oy, spheres.zs[k] + oz);
            r[l] = spheres.radii[k] * grow(entry);
        }
        let [x, y, z, r] = [x, y, z, r].map(f32x4::from_array);
        let hidden = buffer.hidden4(x, y, z, r);
        for l in 0..lanes {
            entries[kept] = entries[i + l];
            kept += usize::from(hidden & (1 << l) == 0);
        }
        i += lanes;
    }
    kept
}

/// Keeps the rows of `rows` whose masks share a bit with the view's `layers`, in order, and
/// returns how many it kept. Row `r` has the mask at `masks[r]`.
pub(crate) fn keep_layers(rows: &mut [u32], masks: &[u32], layers: u32) -> usize {
    let mut kept = 0;
    for i in 0..rows.len() {
        let row = rows[i];
        rows[kept] = row;
        kept += usize::from(shares_layer(masks[row as usize], layers));
    }
    kept
}

/// Culls one run of a set into `dst`, and returns how many rows it wrote there, and how many of
/// those inside the frustum the view's occlusion buffer hid: the rows of the run's positions whose
/// spheres are inside the frustum, moved into the run's cell, or with each sphere moved by its
/// row's offset for [`ROW_CELLS`], and not behind the view's blockers. A run of a set whose
/// spheres are by row through a list always moves each sphere by its row's offset, whatever the
/// run's cell.
///
/// # Panics
/// When the run is past its set's spheres or list of rows, or a copied set's run looks cells up.
fn cull_run(
    view: &CullView<'_>,
    set: CullSet<'_>,
    run: &CullRun,
    bounds: Option<CardBounds<'_>>,
    dst: &mut [u32],
) -> (usize, usize) {
    let (frustum, offsets) = (view.frustum, view.offsets);
    let range = run.start..run.end;
    let (spheres, cells) = (set.spheres, set.cells);
    let by_row = |row: u32| offsets[cells[row as usize] as usize];
    let unoccluded = |dst: &mut [u32],
                      offset: &dyn Fn(u32) -> [f32; 4],
                      grow: &dyn Fn(u32) -> f32| match view.occlusion {
        Some(buffer) => keep_unoccluded(buffer, dst, spheres, offset, grow),
        None => dst.len(),
    };
    match set.order {
        SetOrder::Rows | SetOrder::Copied(_) if run.cell != ROW_CELLS => {
            let offset = offsets[run.cell as usize];
            let [x, y, z, _] = offset;
            check_range(shortest(&spheres), &range, dst);
            let moved = frustum.moved_by([x, y, z]);
            let inside = match bounds {
                Some(b) => cull_grown(&moved, range, dst, &InOrder(spheres), b),
                None => cull_positions(&moved, range, dst, &InOrder(spheres)),
            };
            // The entries index the spheres until the copies turn into the rows they stand for.
            let grow = |entry: u32| bounds.map_or(1.0, |b| b.grow_position(entry));
            let visible = unoccluded(&mut dst[..inside], &|_| offset, &grow);
            if let SetOrder::Copied(rows) = set.order {
                for entry in &mut dst[..visible] {
                    *entry = rows[*entry as usize];
                }
            }
            (visible, inside - visible)
        }
        SetOrder::Rows => {
            let inside = match bounds {
                Some(b) => {
                    let positions = InCells {
                        positions: InOrder(spheres),
                        cells,
                        offsets,
                    };
                    cull_grown(frustum, range, dst, &positions, b)
                }
                None => cull_spheres_in_cells(frustum, spheres, cells, offsets, range, dst),
            };
            let grow = |row: u32| bounds.map_or(1.0, |b| b.grow_row(row));
            let visible = unoccluded(&mut dst[..inside], &by_row, &grow);
            (visible, inside - visible)
        }
        SetOrder::Copied(_) => panic!("a run of copied spheres lies in one cell"),
        SetOrder::Gathered(rows) => {
            check_range(rows.len(), &range, dst);
            let positions = InCells {
                positions: Gathered { spheres, rows },
                cells,
                offsets,
            };
            let inside = match bounds {
                Some(b) => cull_grown(frustum, range, dst, &positions, b),
                None => cull_positions(frustum, range, dst, &positions),
            };
            let grow = |row: u32| bounds.map_or(1.0, |b| b.grow_row(row));
            let visible = unoccluded(&mut dst[..inside], &by_row, &grow);
            (visible, inside - visible)
        }
    }
}

/// The cells of the rows of a set, for the choice of levels: one cell for every row, or each
/// row's own.
#[derive(Clone, Copy, Debug)]
pub enum RowCells<'a> {
    /// Every row lies in this cell.
    One(u32),
    /// Row `i` lies in the cell at `i`.
    Rows(&'a [u32]),
}

/// The local radii of the rows of a set, for the choice of levels: each row's radius before its
/// world matrix scales it.
#[derive(Clone, Copy, Debug)]
pub enum RowRadii<'a> {
    /// Every row has this local radius.
    One(f32),
    /// Row `i` has the local radius at `i`.
    Rows(&'a [f32]),
}

/// The centre of row `row`'s bounding sphere, relative to the view's camera: the sphere's centre
/// moved by its cell's offset from the camera. A cell without an offset, which every cell in use
/// has, counts as its own origin, as the culling shader reads it.
#[inline(always)]
pub fn row_center(
    spheres: &SphereArrays<'_>,
    cell: u32,
    offsets: &[[f32; 4]],
    row: usize,
) -> [f32; 3] {
    let offset = offsets.get(cell as usize).copied().unwrap_or([0.0; 4]);
    [
        spheres.xs[row] + offset[0],
        spheres.ys[row] + offset[1],
        spheres.zs[row] + offset[2],
    ]
}

/// A set's rows as the choice of levels reads them, by row: their world spheres, relative to
/// their cells' centres, their cells, their local radii and their threshold biases.
#[derive(Clone, Copy, Debug)]
pub struct LevelRows<'a> {
    /// The world spheres, by row.
    pub spheres: SphereArrays<'a>,
    /// The rows' cells.
    pub cells: RowCells<'a>,
    /// The rows' local radii.
    pub radii: RowRadii<'a>,
    /// The rows' threshold biases.
    pub biases: RowBiases<'a>,
    /// The distance ranges in which the rows draw.
    pub ranges: RowRanges<'a>,
}

/// The distance range in which a set's rows draw: the batch's range for every row, or each row's
/// own.
#[derive(Clone, Copy, Debug)]
pub enum RowRanges<'a> {
    /// Every row draws in this range.
    One(DrawRange),
    /// Row `i` draws in the range at `2i` and `2i + 1`, its start and its end.
    Rows(&'a [f32]),
}

impl RowRanges<'_> {
    /// The range of row `row`.
    #[inline]
    pub fn range(&self, row: usize) -> DrawRange {
        match self {
            RowRanges::One(range) => *range,
            RowRanges::Rows(values) => match (values.get(2 * row), values.get(2 * row + 1)) {
                (Some(&start), Some(&end)) => DrawRange::new(start, end),
                _ => DrawRange::NONE,
            },
        }
    }

    /// True when every row draws at every distance.
    #[inline]
    pub fn is_none(&self) -> bool {
        match self {
            RowRanges::One(range) => range.is_none(),
            RowRanges::Rows(values) => values.is_empty(),
        }
    }
}

/// The threshold bias that picks the levels of a set's rows, by row: 1 for a row that draws the
/// levels that the quality settings give.
#[derive(Clone, Copy, Debug)]
pub enum RowBiases<'a> {
    /// Every row has this bias.
    One(f32),
    /// Row `i` has the bias at `i`.
    Rows(&'a [f32]),
}

/// The factor by which row `row`'s stored bounding sphere grows in the culling tests when a far
/// map or a mirror keeps fewer cards than the mesh's fixed floor, as `cull.wgsl` grows `out.bound`.
/// 1 for a view that keeps the camera's floor, or a row without leaf cards.
#[inline]
fn card_bound_grow(
    rule: &LevelRule,
    links: &[LevelLink],
    rows: &LevelRows<'_>,
    offsets: &[[f32; 4]],
    row: u32,
    home: u32,
) -> f32 {
    if !rule.lower_cards {
        return 1.0;
    }
    let Some(link) = links.get(home as usize) else {
        return 1.0;
    };
    let card = &link.card;
    if !card.on() || rule.cards <= 0.0 {
        return 1.0;
    }
    let r = row as usize;
    let radius = rows.spheres.radii[r];
    let local = match rows.radii {
        RowRadii::One(radius) => radius,
        RowRadii::Rows(radii) => radii[r],
    };
    if !(local > 0.0 && radius < UNBOUNDED_RADIUS) {
        return 1.0;
    }
    let cell = match rows.cells {
        RowCells::One(cell) => cell,
        RowCells::Rows(cells) => cells[r],
    };
    let center = row_center(&rows.spheres, cell, offsets, r);
    let bias = match rows.biases {
        RowBiases::One(bias) => bias,
        RowBiases::Rows(biases) => biases[r],
    };
    let distance = rule.distances(center, radius);
    let scale = radius / local;
    let keep = rule
        .keep_share(card, scale, distance, bias)
        .min(link.card_share());
    (CARD_GROW * (card.floor / keep.max(1e-4)).sqrt()).max(1.0)
}

/// The rule and rows for growing a row's culling sphere in a view that may keep fewer cards than
/// the mesh's floor: a far shadow cascade or a mirror. Its growth matches the GPU culling shader's
/// bound (`cull.wgsl`, `out.bound`), so both paths cull by the same grown cards.
#[derive(Clone, Copy)]
struct CardBounds<'a> {
    /// The view's rule and the buckets' links.
    rule: LevelRule,
    links: &'a [LevelLink],
    /// The rows of the run's set, by row.
    rows: LevelRows<'a>,
    /// Each row's base bucket, by row, for a run that looks its rows up.
    row_buckets: &'a [u32],
    /// The run's bucket, or [`BY_ROW`] when each row has its own.
    bucket: u32,
    /// How the run reaches its rows, for the row at each position.
    order: SetOrder<'a>,
    /// Each cell's offset from the view's camera.
    offsets: &'a [[f32; 4]],
}

impl CardBounds<'_> {
    /// The row that position `position` of the run lists.
    #[inline]
    fn row_at(&self, position: u32) -> u32 {
        match self.order {
            SetOrder::Rows => position,
            SetOrder::Copied(rows) | SetOrder::Gathered(rows) => rows[position as usize],
        }
    }

    /// The factor that grows position `position`'s sphere for this view's lower card share.
    #[inline]
    fn grow_position(&self, position: u32) -> f32 {
        self.grow_row(self.row_at(position))
    }

    /// The factor that grows logical row `row`'s sphere for this view's lower card share.
    #[inline(never)]
    fn grow_row(&self, row: u32) -> f32 {
        let home = if self.bucket == BY_ROW {
            self.row_buckets
                .get(row as usize)
                .copied()
                .unwrap_or(NO_BUCKET)
        } else {
            self.bucket
        };
        card_bound_grow(&self.rule, self.links, &self.rows, self.offsets, row, home)
    }
}

/// Positions whose radii are scaled by the card bound growth of the row they list.
struct GrownPositions<'a> {
    positions: &'a dyn Positions,
    bounds: CardBounds<'a>,
}

impl Positions for GrownPositions<'_> {
    #[inline(always)]
    fn spheres4(&self, i: usize) -> [f32x4; 4] {
        let [x, y, z, r] = self.positions.spheres4(i);
        let growth = [0, 1, 2, 3].map(|k| self.bounds.grow_position((i + k) as u32));
        [x, y, z, r * f32x4::from_array(growth)]
    }

    #[inline(always)]
    fn sphere(&self, i: usize) -> [f32; 4] {
        let [x, y, z, r] = self.positions.sphere(i);
        [x, y, z, r * self.bounds.grow_position(i as u32)]
    }

    #[inline(always)]
    fn rows4(&self, i: usize) -> u32x4 {
        self.positions.rows4(i)
    }

    #[inline(always)]
    fn row(&self, i: usize) -> u32 {
        self.positions.row(i)
    }
}

/// [`cull_positions`] with each sphere grown by `bounds`. One copy of the loop serves every order of
/// a set: few views grow their cards, and the growth of a row costs more than a call.
#[inline(never)]
fn cull_grown(
    frustum: &Frustum,
    range: Range<u32>,
    out: &mut [u32],
    positions: &dyn Positions,
    bounds: CardBounds<'_>,
) -> usize {
    cull_positions(frustum, range, out, &GrownPositions { positions, bounds })
}

/// What [`cull_into_buckets`] reads to pick levels of detail: the view's rule, each bucket's link,
/// and each set's rows by row. A levels debug view also writes each entry's level code, with the
/// level of every bucket and whether the rule hid a source.
#[derive(Clone, Copy)]
pub struct LevelChoice<'a> {
    /// The view's rule.
    pub rule: LevelRule,
    /// Each bucket's link: the buckets of a mesh's coarser levels and its fade buckets, which in a
    /// levels debug view name the level's own bucket.
    pub links: &'a [LevelLink],
    /// Each set's rows, by the set's number.
    pub rows: &'a (dyn Fn(u32) -> LevelRows<'a> + Sync),
    /// True for a set whose rows draw in a distance range, by the set's number. It answers the
    /// lookup test without building the set's rows, which culling otherwise does once for each
    /// bucket that picks no level.
    pub has_ranges: &'a (dyn Fn(u32) -> bool + Sync),
    /// True while the view writes each entry's level code beside it, which its debug view reads.
    pub codes: bool,
    /// The level of each bucket, by bucket: 0 for a bucket of a mesh without levels.
    pub levels: &'a [u32],
}

impl LevelChoice<'_> {
    /// The code of bucket `bucket`, whose draw hides `hidden` sources at a fade of `fade`.
    #[inline(always)]
    fn code(&self, bucket: u32, hidden: bool, fade: f32) -> u32 {
        let level = self.levels.get(bucket as usize).copied().unwrap_or(0);
        crate::levels::level_code(level, hidden, fade)
    }
}

impl LevelChoice<'_> {
    /// True when a row of base bucket `bucket` picks its level or thins its cards.
    fn picks(&self, bucket: u32) -> bool {
        bucket != NO_BUCKET
            && self
                .links
                .get(bucket as usize)
                .is_some_and(LevelLink::picks)
    }

    /// True when the entries of bucket `bucket` thin their cards, so each lists a card word.
    #[inline(always)]
    fn thins(&self, bucket: u32) -> bool {
        self.links
            .get(bucket as usize)
            .is_some_and(|link| link.card.on())
    }

    /// The card word of an entry of bucket `bucket` with fade value `fade`, for a source that
    /// keeps the share `keep` of its cards: no more than the bucket's level holds.
    #[inline(always)]
    fn card_word(&self, bucket: u32, fade: f32, keep: f32) -> u32 {
        let most = self
            .links
            .get(bucket as usize)
            .map_or(1.0, LevelLink::card_share);
        crate::levels::card_word(fade, keep.min(most))
    }

    /// True when culling must read each row of the set `set` in bucket `bucket`: its rows pick
    /// levels, they draw in a distance range, or both. A levels debug view reads every row, to pair
    /// each entry with its level code.
    pub fn run_looks_up(&self, bucket: u32, set: u32) -> bool {
        self.codes || bucket == BY_ROW || self.looks_up(bucket, set)
    }

    /// True when culling must read each row of the set `set` for bucket `bucket`: it picks a
    /// level, it draws in a distance range, or both.
    fn looks_up(&self, bucket: u32, set: u32) -> bool {
        self.looks_up_ranged(bucket, (self.has_ranges)(set))
    }

    /// True when a row of `bucket` must be read, with its set's range answer already taken, so a
    /// loop over one run's rows does not ask the set again for every row.
    #[inline(always)]
    fn looks_up_ranged(&self, bucket: u32, ranged: bool) -> bool {
        bucket != NO_BUCKET && (self.picks(bucket) || ranged)
    }

    /// The buckets that `row` of `rows`, whose base bucket is `home`, draws in, and the share of
    /// its cards that it draws, 1 for a mesh without cards.
    #[inline]
    fn pick(
        &self,
        rows: &LevelRows<'_>,
        offsets: &[[f32; 4]],
        row: u32,
        home: u32,
    ) -> (Picked, f32) {
        let r = row as usize;
        let radius = rows.spheres.radii[r];
        let local = match rows.radii {
            RowRadii::One(radius) => radius,
            RowRadii::Rows(radii) => radii[r],
        };
        // A sphere that covers all of space has no scale to read: it keeps its base level.
        if !(local > 0.0 && radius < UNBOUNDED_RADIUS) {
            return (Picked::One(home), 1.0);
        }
        let cell = match rows.cells {
            RowCells::One(cell) => cell,
            RowCells::Rows(cells) => cells[r],
        };
        let center = row_center(&rows.spheres, cell, offsets, r);
        let bias = match rows.biases {
            RowBiases::One(bias) => bias,
            RowBiases::Rows(biases) => biases[r],
        };
        let distance = self.rule.distances(center, radius);
        let range = rows.ranges.range(r);
        let scale = radius / local;
        let picked = self
            .rule
            .pick(self.links, home, scale, radius, distance, bias, range);
        let keep = self
            .rule
            .keep_share(&self.links[home as usize].card, scale, distance, bias);
        (picked, keep)
    }
}

/// The distance ranges in which a batch's rows draw: the source's own for a part that reads
/// another batch's rows, each row's range when the source set one, else the batch's range.
pub fn batch_ranges<'a>(batches: &'a BatchTable, batch: &'a InstanceBatch) -> RowRanges<'a> {
    let source = batch
        .source()
        .and_then(|handle| batches.get(handle).ok())
        .unwrap_or(batch);
    if source.row_ranges().is_empty() {
        let [start, end] = source.draw_range();
        RowRanges::One(DrawRange::new(start, end))
    } else {
        RowRanges::Rows(source.row_ranges())
    }
}

/// Counts a row's picked buckets in a run's histogram: one entry, two in a bucket that lists pairs,
/// and none for a row that hides. A levels debug view lists every entry as a pair, the code of its
/// level, and marks a hidden row in the bucket it would have drawn from. A bucket that thins its
/// cards lists every entry as a pair too.
#[inline]
fn count_picked(histogram: &mut [u32], home: u32, picked: Picked, choice: &LevelChoice<'_>) {
    let (entries, len) = picked.entries(home, choice.codes, |bucket| choice.thins(bucket));
    for entry in &entries[..len] {
        histogram[entry.bucket as usize] += 1 + u32::from(entry.pair);
    }
}

/// Gives a list at least `len` words, whose values the next cull writes. It keeps none of the old
/// ones when it grows (see [`renew_room`]).
fn renew(v: &mut Vec<u32>, len: usize) -> Result<(), TryReserveError> {
    if v.len() < len {
        renew_room(v, len)?;
        v.resize(v.capacity(), 0);
    }
    Ok(())
}

/// The working space of [`cull_into_buckets`]. No call reads what an earlier one left in it, and
/// nothing but that function can read it, so one space serves every view that a thread culls.
/// Its lists grow only through [`CullSpace::try_reserve`], so culling itself never allocates.
#[derive(Debug, Default)]
pub struct CullSpace {
    /// Each run's visible rows, in the run's own part.
    scratch: Vec<u32>,
    run_offsets: Vec<u32>,
    run_counts: Vec<u32>,
    /// Each run's rows inside the frustum that the occlusion buffer hid.
    run_hidden: Vec<u32>,
    run_positions: Vec<u32>,
    /// Per [`BY_ROW`] run, one count per bucket; then the next write position per bucket.
    histograms: Vec<u32>,
    cursors: Vec<u32>,
}

impl CullSpace {
    /// The bytes that the working space's arrays hold and use.
    pub fn memory_use(&self) -> MemoryUse {
        let mut use_ = MemoryUse::default();
        for array in [
            &self.scratch,
            &self.run_offsets,
            &self.run_counts,
            &self.run_hidden,
            &self.run_positions,
            &self.histograms,
            &self.cursors,
        ] {
            use_.add(vec_bytes(array));
        }
        use_
    }

    /// Makes room to cull `rows` rows in `runs` runs, `by_row_runs` of them looking up their rows'
    /// buckets, into `buckets` buckets, or fails when memory cannot grow. Room only grows.
    pub fn try_reserve(
        &mut self,
        rows: u32,
        runs: u32,
        by_row_runs: u32,
        buckets: u32,
    ) -> Result<(), TryReserveError> {
        let (rows, runs, buckets) = (rows as usize, runs as usize, buckets as usize);
        renew(&mut self.scratch, rows)?;
        renew(&mut self.run_offsets, runs)?;
        renew(&mut self.run_counts, runs)?;
        renew(&mut self.run_hidden, runs)?;
        renew(&mut self.run_positions, runs)?;
        renew(&mut self.histograms, by_row_runs as usize * buckets)?;
        renew(&mut self.cursors, buckets)
    }
}

/// The output of [`cull_into_buckets`]: the list of visible entries grouped by bucket. The list
/// holds what its view sees, with some room to grow, and not all that the view could ever see.
#[derive(Clone, Debug, Default)]
pub struct BucketedCull {
    indices: Vec<u32>,
    bucket_starts: Vec<u32>,
    buckets: usize,
    len: usize,
    hidden: usize,
}

impl BucketedCull {
    /// The bytes that the output's arrays hold and use.
    pub fn memory_use(&self) -> MemoryUse {
        let mut use_ = MemoryUse::default();
        for array in [&self.indices, &self.bucket_starts] {
            use_.add(vec_bytes(array));
        }
        use_
    }

    /// Makes room for `buckets` buckets and for the first `words` words of the list, or fails when
    /// memory cannot grow. Room only grows. An output without enough room loses what it listed. So
    /// call it just before the cull that fills the output, once no upload reads the list. The cull
    /// makes more room for a longer list.
    pub fn try_reserve(&mut self, words: u32, buckets: u32) -> Result<(), TryReserveError> {
        let (words, starts) = (words as usize, buckets as usize + 1);
        if self.indices.len() < words || self.bucket_starts.len() < starts {
            (self.len, self.buckets) = (0, 0);
        }
        renew(&mut self.bucket_starts, starts)?;
        renew(&mut self.indices, words)
    }

    /// The words that the list has room for.
    pub fn room(&self) -> usize {
        self.indices.len()
    }

    /// Every visible entry, bucket by bucket; within a bucket, in run order and row order.
    pub fn indices(&self) -> &[u32] {
        &self.indices[..self.len]
    }

    /// Where each bucket's entries start in [`BucketedCull::indices`], and, last, the total.
    pub fn bucket_starts(&self) -> &[u32] {
        match self.bucket_starts.get(..=self.buckets) {
            Some(starts) => starts,
            // An output that no cull has filled lists nothing.
            None => &[0],
        }
    }

    /// The number of visible entries.
    pub fn len(&self) -> usize {
        self.len
    }

    /// True when nothing is visible.
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// The rows inside the frustum that the view's occlusion buffer hid, entries of rows on
    /// other layers included.
    pub fn hidden(&self) -> usize {
        self.hidden
    }

    /// Lists in bucket `to` the entries of bucket `from` that `keep` keeps, after every entry
    /// listed so far: the entries of a piece of a mesh, which each copy of a bucket's mesh draws
    /// only where the piece shows. `to` comes after every bucket that holds entries, and calls fill
    /// the buckets in rising order. `words` is the words of each entry: 2 for a bucket that lists
    /// pairs, 1 for any other. Fails only when memory cannot grow for the new entries.
    pub fn list_kept(
        &mut self,
        from: u32,
        to: u32,
        words: usize,
        mut keep: impl FnMut(u32) -> bool,
    ) -> Result<(), TryReserveError> {
        let (from, to) = (from as usize, to as usize);
        let (start, end) = (
            self.bucket_starts[from] as usize,
            self.bucket_starts[from + 1] as usize,
        );
        let room = self.len + (end - start);
        if self.indices.len() < room {
            // Some words more than the entries need, where memory has them, so a list that creeps
            // up seldom moves.
            let short = room - self.indices.len();
            (self.indices.try_reserve_exact(short + room / 8))
                .or_else(|_| self.indices.try_reserve_exact(short))?;
            self.indices.resize(self.indices.capacity(), 0);
        }
        self.bucket_starts[to] = self.len as u32;
        for at in (start..end).step_by(words.max(1)) {
            if keep(self.indices[at]) {
                self.indices.copy_within(at..at + words, self.len);
                self.len += words;
            }
        }
        self.bucket_starts[to + 1..=self.buckets].fill(self.len as u32);
        Ok(())
    }

    /// True when both outputs list the same entries in the same buckets.
    pub fn same_entries(&self, other: &BucketedCull) -> bool {
        same_words(self.bucket_starts(), other.bucket_starts())
            && same_words(self.indices(), other.indices())
    }
}

/// True when two word slices hold the same words, compared sixteen at a time: on WebAssembly the
/// standard slice comparison compiles to a loop over bytes.
fn same_words(a: &[u32], b: &[u32]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let (a_blocks, a_rest) = a.as_chunks::<16>();
    let (b_blocks, b_rest) = b.as_chunks::<16>();
    a_blocks
        .iter()
        .zip(b_blocks)
        .all(|(x, y)| !u32x16::from_array(*x).simd_ne(u32x16::from_array(*y)).any())
        && a_rest.iter().zip(b_rest).all(|(x, y)| x == y)
}

/// Culls runs of rows from several sets of sphere arrays for one view, on the calling thread and
/// the job workers, and lists the visible rows grouped by bucket. Each visible row's entry is its
/// row plus its run's base, with the row's cell index in the bits from [`CELL_SHIFT`] up. A run
/// either puts every visible row in one bucket, or looks each row up in `row_buckets`, where
/// [`NO_BUCKET`] drops the row. With `levels`, a row whose bucket has coarser levels goes to the
/// bucket of the level it picks instead, or inside a fading band to two fade buckets, as a pair
/// of words in each: its entry, then its fade value's bits. Returns the number of words listed.
///
/// A run whose rows share a cell is culled against the view's frustum moved into that cell; a run
/// with [`ROW_CELLS`] moves each row's sphere by its cell's offset from the camera instead. A run
/// of a set in an order of its own ([`SetOrder`]) lists the rows its positions name. A row is
/// listed only when its layer mask shares a bit with the view's.
///
/// Each run culls into its own part of a scratch list and counts its rows per bucket, on the
/// job workers too when the runs hold many rows. A prefix sum over the buckets and runs then
/// gives each run the places of its rows in the list, and a second pass copies them there, in
/// parallel when the list is long. Runs are best kept to [`CULL_CHUNK`] rows or fewer, so the
/// work spreads over the workers. `space` holds the work, and `out` the list, which grows between
/// the passes when it is too short for the words that the first one counted. So a list never cuts a
/// row, however much more a view sees than in the frame before.
///
/// # Errors
/// When memory cannot grow for the list. `out` then lists nothing.
///
/// # Panics
/// When `space` has less room than the runs, their rows or the buckets need, when `out` has less
/// room than the buckets need, or a run's bucket or cell is out of range.
#[allow(clippy::too_many_arguments)]
pub fn cull_into_buckets<'a>(
    jobs: &JobSystem,
    view: CullView<'_>,
    sets: &(dyn Fn(u32) -> CullSet<'a> + Sync),
    runs: &[CullRun],
    row_buckets: &[u32],
    buckets: u32,
    levels: Option<&LevelChoice<'_>>,
    space: &mut CullSpace,
    out: &mut BucketedCull,
) -> Result<usize, TryReserveError> {
    let CullView {
        offsets, layers, ..
    } = view;
    // A run looks its rows' buckets up when they each have their own, when its bucket has coarser
    // levels, so that each row picks its level, or when a levels debug view pairs every entry with
    // its level code.
    let codes = levels.is_some_and(|choice| choice.codes);
    let looks_up = |run: &CullRun| {
        if codes || run.bucket == BY_ROW {
            return true;
        }
        match levels {
            Some(choice) => choice.looks_up(run.bucket, run.set),
            None => false,
        }
    };
    let bucket_count = buckets as usize;
    assert!(
        runs.len() <= space.run_offsets.len() && bucket_count < out.bucket_starts.len(),
        "culling has room for {} runs and {} buckets, fewer than {} and {bucket_count}",
        space.run_offsets.len(),
        out.bucket_starts.len().saturating_sub(1),
        runs.len()
    );
    out.buckets = bucket_count;
    // Each run's part of the scratch list, and for a looked-up run the start of its histogram,
    // which it keeps in its position slot until the second pass.
    let mut rows = 0;
    let mut histogram_at = 0;
    for (index, run) in runs.iter().enumerate() {
        assert!(
            run.bucket == BY_ROW || run.bucket < buckets,
            "run bucket {} is out of range",
            run.bucket
        );
        assert!(
            run.cell == ROW_CELLS || (run.cell as usize) < offsets.len(),
            "run cell {} has no offset",
            run.cell
        );
        space.run_offsets[index] = rows as u32;
        rows += run.len();
        if looks_up(run) {
            space.run_positions[index] = histogram_at as u32;
            histogram_at += bucket_count;
        }
    }
    assert!(
        rows <= space.scratch.len() && histogram_at <= space.histograms.len(),
        "the working space has too little room for {rows} rows and {histogram_at} histogram counts"
    );

    // Pass 1: cull each run into its part of the scratch list, keep the rows on the view's layers,
    // and count looked-up rows per bucket in the run's histogram.
    let scratch = SharedMut::new(&mut space.scratch);
    let counts = SharedMut::new(&mut space.run_counts);
    let hidden = SharedMut::new(&mut space.run_hidden);
    let histograms = SharedMut::new(&mut space.histograms);
    let (run_offsets, positions) = (&space.run_offsets, &space.run_positions);
    let cull = |index: usize| {
        let run = runs[index];
        let set = sets(run.set);
        let bounds = match levels {
            Some(choice) if choice.rule.lower_cards => Some(CardBounds {
                rule: choice.rule,
                links: choice.links,
                rows: (choice.rows)(run.set),
                row_buckets,
                bucket: run.bucket,
                order: set.order,
                offsets: view.offsets,
            }),
            _ => None,
        };
        // SAFETY: each run writes only its own part of the scratch list, its own counts and its
        // own histogram; the parts of different runs do not overlap.
        let dst = unsafe { scratch.slice(run_offsets[index] as usize, run.len()) };
        let (visible, occluded) = match set.layers {
            SetLayers::All(mask) if !shares_layer(mask, layers) => (0, 0),
            _ => cull_run(&view, set, &run, bounds, dst),
        };
        // SAFETY: as above.
        unsafe { hidden.write(index, occluded as u32) };
        // The culled entries are rows, whichever order the set's runs reach them in.
        let visible = match set.layers {
            SetLayers::Rows(masks) => keep_layers(&mut dst[..visible], masks, layers),
            SetLayers::All(_) => visible,
        };
        // SAFETY: as above.
        unsafe { counts.write(index, visible as u32) };
        if looks_up(&run) {
            // SAFETY: as above.
            let histogram = unsafe { histograms.slice(positions[index] as usize, bucket_count) };
            histogram.fill(0);
            let ranged = levels.is_some_and(|choice| (choice.has_ranges)(run.set));
            let level_rows = levels.map(|choice| (choice, (choice.rows)(run.set)));
            for &row in &dst[..visible] {
                let bucket = if run.bucket == BY_ROW {
                    row_buckets[(run.bucket_base + row) as usize]
                } else {
                    run.bucket
                };
                match &level_rows {
                    Some((choice, rows)) if choice.looks_up_ranged(bucket, ranged) => {
                        count_picked(
                            histogram,
                            bucket,
                            choice.pick(rows, offsets, row, bucket).0,
                            choice,
                        );
                    }
                    _ if bucket != NO_BUCKET => {
                        histogram[bucket as usize] += if codes { 2 } else { 1 }
                    }
                    _ => {}
                }
            }
        }
    };
    if cull_in_parallel(jobs, rows) {
        jobs.parallel_for_work(runs.len() as u32, 1, rows as u32, &|range, _| {
            for index in range {
                cull(index as usize);
            }
        });
    } else {
        (0..runs.len()).for_each(cull);
    }

    // Bucket totals, then each bucket's start, then each run's place in its buckets.
    let totals = &mut space.cursors[..bucket_count];
    totals.fill(0);
    for (index, run) in runs.iter().enumerate() {
        if looks_up(run) {
            let at = space.run_positions[index] as usize;
            for (total, count) in totals
                .iter_mut()
                .zip(&space.histograms[at..at + bucket_count])
            {
                *total += count;
            }
        } else {
            totals[run.bucket as usize] += space.run_counts[index];
        }
    }
    let mut total = 0;
    for (start, cursor) in out.bucket_starts.iter_mut().zip(totals.iter_mut()) {
        *start = total;
        total += *cursor;
        *cursor = *start;
    }
    out.bucket_starts[bucket_count] = total;
    // The first room of a list has some to spare too, as a camera seldom stays still.
    let words = total as usize;
    let first = if out.indices.is_empty() { words / 8 } else { 0 };
    if let Err(error) =
        renew(&mut out.indices, words + first).or_else(|_| renew(&mut out.indices, words))
    {
        (out.len, out.buckets) = (0, 0);
        return Err(error);
    }
    let cursors = &mut space.cursors[..bucket_count];
    for (index, run) in runs.iter().enumerate() {
        if looks_up(run) {
            let at = space.run_positions[index] as usize;
            for (count, cursor) in space.histograms[at..at + bucket_count]
                .iter_mut()
                .zip(cursors.iter_mut())
            {
                let start = *cursor;
                *cursor += *count;
                *count = start;
            }
        } else {
            let cursor = &mut cursors[run.bucket as usize];
            space.run_positions[index] = *cursor;
            *cursor += space.run_counts[index];
        }
    }

    // Pass 2: copy each run's visible rows to their places as entries: the row plus the run's
    // base, with the row's cell above them.
    let (scratch, run_offsets, counts, positions) = (
        &space.scratch,
        &space.run_offsets,
        &space.run_counts,
        &space.run_positions,
    );
    let indices = SharedMut::new(&mut out.indices);
    let histograms = SharedMut::new(&mut space.histograms);
    let place = |index: usize| {
        let run = runs[index];
        let from = run_offsets[index] as usize;
        let visible = &scratch[from..from + counts[index] as usize];
        let cells = if run.cell == ROW_CELLS {
            sets(run.set).cells
        } else {
            &[]
        };
        let base = if run.cell == ROW_CELLS {
            run.base
        } else {
            run.base + (run.cell << CELL_SHIFT)
        };
        let entry = |row: u32| {
            if run.cell == ROW_CELLS {
                base + (cells[row as usize] << CELL_SHIFT) + row
            } else {
                base + row
            }
        };
        if looks_up(&run) {
            // SAFETY: the run's histogram holds its own write positions, and the prefix sum gave
            // each run and bucket its own range of the list, so no two runs write one place.
            let next = unsafe { histograms.slice(positions[index] as usize, bucket_count) };
            let ranged = levels.is_some_and(|choice| (choice.has_ranges)(run.set));
            let level_rows = levels.map(|choice| (choice, (choice.rows)(run.set)));
            let mut put = |bucket: u32, word: u32| {
                let at = &mut next[bucket as usize];
                // SAFETY: as above.
                unsafe { indices.write(*at as usize, word) };
                *at += 1;
            };
            for &row in visible {
                let home = if run.bucket == BY_ROW {
                    row_buckets[(run.bucket_base + row) as usize]
                } else {
                    run.bucket
                };
                let (picked, keep) = match &level_rows {
                    Some((choice, rows)) if choice.looks_up_ranged(home, ranged) => {
                        choice.pick(rows, offsets, row, home)
                    }
                    _ if home != NO_BUCKET => (Picked::One(home), 1.0),
                    _ => continue,
                };
                let choice = level_rows.map(|(choice, _)| choice);
                let codes = choice.is_some_and(|choice| choice.codes);
                let thins = |bucket: u32| choice.is_some_and(|choice| choice.thins(bucket));
                let (entries, len) = picked.entries(home, codes, thins);
                for written in &entries[..len] {
                    put(written.bucket, entry(row));
                    if !written.pair {
                        continue;
                    }
                    let (bucket, fade) = (written.bucket, written.fade);
                    let second = match choice {
                        Some(choice) if codes => choice.code(bucket, written.hidden, fade),
                        Some(choice) if choice.thins(bucket) => {
                            choice.card_word(bucket, fade, keep)
                        }
                        _ => fade.to_bits(),
                    };
                    put(bucket, second);
                }
            }
        } else {
            // SAFETY: as above.
            let dst = unsafe { indices.slice(positions[index] as usize, visible.len()) };
            if run.cell == ROW_CELLS {
                for (slot, &row) in dst.iter_mut().zip(visible) {
                    *slot = entry(row);
                }
            } else {
                for (slot, &row) in dst.iter_mut().zip(visible) {
                    *slot = base + row;
                }
            }
        }
    };
    if total as usize >= PARALLEL_PACK_THRESHOLD {
        jobs.parallel_for_work(runs.len() as u32, 1, total, &|range, _| {
            for index in range {
                place(index as usize);
            }
        });
    } else {
        (0..runs.len()).for_each(place);
    }
    out.len = total as usize;
    out.hidden = space.run_hidden[..runs.len()]
        .iter()
        .map(|&n| n as usize)
        .sum();
    Ok(out.len)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A column-major perspective matrix in WebGPU's clip space, looking down -Z.
    pub(crate) fn perspective(fov_y: f32, aspect: f32, near: f32, far: f32) -> [f32; 16] {
        let f = 1.0 / (fov_y / 2.0).tan();
        let mut m = [0.0; 16];
        m[0] = f / aspect;
        m[5] = f;
        m[10] = far / (near - far);
        m[11] = -1.0;
        m[14] = near * far / (near - far);
        m
    }

    #[test]
    fn perspective_frustum_planes() {
        let frustum = Frustum::from_view_projection(&perspective(
            std::f32::consts::FRAC_PI_2,
            1.0,
            1.0,
            100.0,
        ));
        // Near plane at z = -1 faces -Z; far plane at z = -100 faces +Z.
        let near = frustum.planes()[4];
        let far = frustum.planes()[5];
        assert!((near[2] + 1.0).abs() < 1e-5 && (near[3] + 1.0).abs() < 1e-5);
        assert!((far[2] - 1.0).abs() < 1e-5 && (far[3] - 100.0).abs() < 1e-3);
        assert!(frustum.contains_sphere(0.0, 0.0, -10.0, 0.0));
        assert!(!frustum.contains_sphere(0.0, 0.0, 10.0, 1.0));
        assert!(!frustum.contains_sphere(0.0, 0.0, -10.0, f32::NEG_INFINITY));
        // With a 90 degree field of view, the right plane passes through x = -z.
        assert!(frustum.contains_sphere(10.5, 0.0, -10.0, 1.0));
        assert!(!frustum.contains_sphere(12.0, 0.0, -10.0, 1.0));
    }

    #[test]
    fn same_words_compares_every_word_and_the_length() {
        let a: Vec<u32> = (0..70).collect();
        let mut b = a.clone();
        assert!(same_words(&a, &b));
        for at in [0, 15, 16, 63, 64, 69] {
            b[at] += 1;
            assert!(!same_words(&a, &b), "a difference at word {at}");
            b[at] -= 1;
        }
        assert!(!same_words(&a, &b[..69]));
        assert!(same_words(&[], &[]));
    }

    #[test]
    fn a_zero_plane_never_culls() {
        let frustum = Frustum::from_planes([[0.0; 4]; 6]);
        assert!(frustum.contains_sphere(1e30, -1e30, 0.0, 0.0));
    }

    #[test]
    fn simd_and_scalar_agree_on_a_small_set() {
        let frustum = Frustum::from_view_projection(&perspective(1.0, 1.5, 0.5, 50.0));
        let xs: Vec<f32> = (0..23).map(|i| i as f32 - 11.0).collect();
        let ys = vec![0.0; 23];
        let zs: Vec<f32> = (0..23).map(|i| -(i as f32)).collect();
        let rs = vec![0.5; 23];
        for range in [0..23, 3..20, 5..5, 22..23] {
            let mut a = vec![0; 23];
            let mut b = vec![0; 23];
            let na = cull_spheres(&frustum, &xs, &ys, &zs, &rs, range.clone(), &mut a);
            let nb = cull_spheres_reference(&frustum, &xs, &ys, &zs, &rs, range, &mut b);
            assert_eq!(a[..na], b[..nb]);
        }
    }
}
