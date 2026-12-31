//! The noise field of the sky's volumetric cloud tier: a 64-cube of four tiling noises that the
//! cloud march samples with a linear filter. The renderer makes it on the first frame that draws
//! the tier and writes it into GPU memory, so no file ships and every page's clouds come from the
//! same bytes. The first frame that draws the flat layer again releases it, unless the settings
//! keep it, as they do while a calibration may switch back to the tier. The field repeats at its
//! edges, so the march wraps it without a seam.
//!
//! Each voxel holds four numbers, from 0 to 1:
//!
//! - red: the shape of a cloud, two octaves of value noise of the lowest frequency;
//! - green: small round lumps, which break its edge;
//! - blue: larger round lumps, the billows that heap up on its body;
//! - alpha: the coverage across the sky, at the lowest frequency of all.
//!
//! The lumps are balls packed close together: the noise at a place is the height of the highest ball
//! there. The balls meet in sharp creases, so a cloud's surface swells outward in round heads with
//! dark folds between them, as a cumulus does. A smooth noise gives soft waves instead.
//!
//! The field has a mip level for every halving of its side, down to one voxel. Each voxel of a
//! level averages the eight voxels under it, so the march reads the level whose voxels match the
//! width of a pixel where a step stands. A step far toward the horizon, whose pixel spans many
//! voxels, then reads their average rather than one voxel of them, which would change from pixel
//! to pixel as grain.

use null3d_gpu::drawlist::{DrawList, Op, address, compare, filter, format, texture_usage, view};

use crate::frame::{RecordError, UploadArena};

/// The texels across a side of the field.
pub(crate) const SIZE: u32 = 64;

/// The field's mip levels: its own voxels, then a level for each halving of its side down to one
/// voxel.
pub(crate) const LEVELS: u32 = SIZE.trailing_zeros() + 1;

/// The bytes of the voxels of level 0.
const LEVEL_BYTES: usize = (SIZE * SIZE * SIZE * 4) as usize;

/// The bytes of every level's voxels.
pub(crate) const BYTES: usize = chain_bytes();

/// The sum of the levels' bytes: each level holds an eighth of the level before.
const fn chain_bytes() -> usize {
    let mut total = 0;
    let mut level = 0;
    while level < LEVELS {
        total += LEVEL_BYTES >> (3 * level);
        level += 1;
    }
    total
}

/// The bytes that a frame may copy into its arena for the field: its texels until they are on the
/// GPU, and none after that or while the tier draws the flat layer.
pub(crate) fn upload_bytes(made: bool, steps: u32) -> usize {
    if made || steps == 0 { 0 } else { BYTES }
}

/// Records the release of the field's texture once the tier draws the flat layer, so a page that
/// drew the tier, or only built its pipelines ahead, holds no field that it does not draw. Returns
/// true when it released one: the bind groups that read the field are then made again with the
/// next field.
pub(crate) fn release(
    list: &mut DrawList,
    texture: u32,
    made: &mut bool,
) -> Result<bool, RecordError> {
    if !*made {
        return Ok(false);
    }
    list.push(Op::DestroyTexture, &[texture])?;
    *made = false;
    Ok(true)
}

/// Records the field's texture and its sampler once, and its texels. A page that never draws the
/// tier makes neither.
pub(crate) fn prepare(
    list: &mut DrawList,
    arena: &mut UploadArena,
    texture: u32,
    sampler: u32,
    made: &mut bool,
) -> Result<(), RecordError> {
    if *made {
        return Ok(());
    }
    *made = true;
    list.push(
        Op::CreateTexture,
        &[
            texture,
            SIZE,
            SIZE,
            SIZE,
            format::RGBA8_UNORM,
            texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST,
            1,
            LEVELS,
            view::D3,
        ],
    )?;
    list.push(
        Op::CreateSampler,
        &[
            sampler,
            address::REPEAT,
            address::REPEAT,
            address::REPEAT,
            filter::LINEAR,
            filter::LINEAR,
            filter::LINEAR,
            0f32.to_bits(),
            ((LEVELS - 1) as f32).to_bits(),
            compare::NONE,
            1,
        ],
    )?;
    let mut texels = vec![0u8; LEVEL_BYTES];
    fill(&mut texels);
    let mut side = SIZE;
    for level in 0..LEVELS {
        if level > 0 {
            texels = halve(&texels, side);
            side /= 2;
        }
        let (at, bytes) = arena.push(&texels)?;
        list.push(
            Op::WriteTexture,
            &[texture, level, 0, 0, 0, side, side, side, at, bytes],
        )?;
    }
    Ok(())
}

/// The next mip level of the voxels `texels` of a cube `side` voxels across: each voxel of the
/// cube half as wide averages the eight voxels under it, rounded to the nearest byte.
#[optimize(size)]
fn halve(texels: &[u8], side: u32) -> Vec<u8> {
    let half = (side / 2) as usize;
    let side = side as usize;
    let mut out = vec![0u8; half * half * half * 4];
    for z in 0..half {
        for y in 0..half {
            for x in 0..half {
                let mut sum = [0u32; 4];
                for (dx, dy, dz) in (0..8).map(|k| (k & 1, (k >> 1) & 1, k >> 2)) {
                    let at = (((2 * z + dz) * side + 2 * y + dy) * side + 2 * x + dx) * 4;
                    for (channel, total) in sum.iter_mut().enumerate() {
                        *total += u32::from(texels[at + channel]);
                    }
                }
                let at = ((z * half + y) * half + x) * 4;
                for (channel, total) in sum.into_iter().enumerate() {
                    out[at + channel] = ((total + 4) / 8) as u8;
                }
            }
        }
    }
    out
}

/// The mean height of [`Lumps`], whatever the count of its balls: what the balls' spread of places
/// and radii gives.
const LUMPS_MEAN: f32 = 0.732;

/// A channel of the field made of lumps: the balls across a side of the larger octave, whose share
/// of the sum is [`LARGE_SHARE`], and of the smaller, which stands twice as close. Then the mean that
/// the channel holds and how far it spreads the sum's distance from the lumps' own mean.
struct Heads {
    balls: u32,
    mean: f32,
    spread: f32,
    seed: u32,
}

/// The larger octave's share of a channel of lumps.
const LARGE_SHARE: f32 = 0.65;

/// The small lumps that break a cloud's edge, and the billows. Their means are what the march's
/// coverage counts on, so a sky keeps its share of cloud.
const DETAIL: Heads = Heads {
    balls: 16,
    mean: 0.5,
    spread: 1.3,
    seed: 0xc2b2_ae35,
};
const BILLOWS: Heads = Heads {
    balls: 12,
    mean: 0.668,
    spread: 1.2,
    seed: 0x1656_67b1,
};

/// Fills `texels` with the field's four noises, in the layout of the texture's rows.
#[optimize(size)]
pub(crate) fn fill(texels: &mut [u8]) {
    for z in 0..SIZE {
        for y in 0..SIZE {
            for x in 0..SIZE {
                let at = ((z * SIZE * SIZE + y * SIZE + x) * 4) as usize;
                let p = [x as f32, y as f32, z as f32];
                let shape = value(p, 8.0, 0x9e37_79b9) * 0.65 + value(p, 16.0, 0x85eb_ca6b) * 0.35;
                texels[at] = (shape * 255.0) as u8;
                texels[at + 3] = (cover_at(p) * 255.0) as u8;
            }
        }
    }
    let mut large = vec![0f32; texels.len() / 4];
    let mut small = large.clone();
    for (channel, heads) in [(1, DETAIL), (2, BILLOWS)] {
        lumps(&mut large, heads.balls, heads.seed);
        lumps(&mut small, heads.balls * 2, !heads.seed);
        for ((texel, large), small) in texels
            .as_chunks_mut::<4>()
            .0
            .iter_mut()
            .zip(&large)
            .zip(&small)
        {
            let height = lerp(*small, *large, LARGE_SHARE) - LUMPS_MEAN;
            // The conversion to a byte also holds a value past the ends of the range at the ends.
            texel[channel] = ((height * heads.spread + heads.mean) * 255.0) as u8;
        }
    }
}

/// Fills `heights` with the height, from 0 to 1, of round lumps over the field's voxels: one ball
/// stands at a random place in each of `balls` cells along each side, and a voxel takes the highest
/// ball over it. A ball reaches about a cell from its middle, so neighbours overlap and hardly any
/// place lies outside all of them. The balls near an edge go on at the edge across, so the noise
/// repeats. Each ball writes the voxels it covers, which costs far less than a search for the
/// nearest balls at every voxel.
#[inline(never)]
#[optimize(size)]
fn lumps(heights: &mut [f32], balls: u32, seed: u32) {
    let cell = SIZE as f32 / balls as f32;
    let last = SIZE as i32 - 1;
    heights.fill(0.0);
    for index in 0..balls * balls * balls {
        let at = [
            index % balls,
            index / balls % balls,
            index / (balls * balls),
        ]
        .map(|k| k as i32);
        let [x, y, z, size] = [0, 0x5bd1_e995, 0x1b87_3593, 0xe654_6b64]
            .map(|salt| hash(at[0], at[1], at[2], seed ^ salt));
        let middle = [
            (at[0] as f32 + x) * cell,
            (at[1] as f32 + y) * cell,
            (at[2] as f32 + z) * cell,
        ];
        let radius = (0.85 + 0.4 * size) * cell;
        let from = middle.map(|m| (m - radius).ceil() as i32);
        let to = middle.map(|m| (m + radius).floor() as i32);
        let square = |k: i32, axis: usize| (k as f32 - middle[axis]) * (k as f32 - middle[axis]);
        for z in from[2]..=to[2] {
            for y in from[1]..=to[1] {
                let row = ((z & last) * SIZE as i32 + (y & last)) * SIZE as i32;
                let off = square(z, 2) + square(y, 1);
                for x in from[0]..=to[0] {
                    let height = 1.0 - (off + square(x, 0)) / (radius * radius);
                    let voxel = &mut heights[(row + (x & last)) as usize];
                    if height > *voxel {
                        *voxel = height;
                    }
                }
            }
        }
    }
}

/// The field's coverage at `p`, in texels, which its fourth channel holds.
pub(crate) fn cover_at(p: [f32; 3]) -> f32 {
    value(p, 4.0, 0x7feb_352d)
}

/// Value noise at `p`, whose coordinates are texels of a side of [`SIZE`], with `period` cells
/// across that side, so the noise repeats at the texture's edges. `seed` picks the pattern.
///
/// The field fills once, on the first frame that draws the tier, so the core keeps one copy of
/// this function rather than a copy inlined at each of its call sites.
#[inline(never)]
#[optimize(size)]
fn value(p: [f32; 3], period: f32, seed: u32) -> f32 {
    let cells = [
        p[0] * period / SIZE as f32,
        p[1] * period / SIZE as f32,
        p[2] * period / SIZE as f32,
    ];
    let base = [cells[0].floor(), cells[1].floor(), cells[2].floor()];
    let fraction = [cells[0] - base[0], cells[1] - base[1], cells[2] - base[2]];
    let fade = fraction.map(|f| f * f * f * (f * (f * 6.0 - 15.0) + 10.0));
    let wrap = period as i32;
    let lattice = |dx: i32, dy: i32, dz: i32| {
        let x = (base[0] as i32 + dx).rem_euclid(wrap);
        let y = (base[1] as i32 + dy).rem_euclid(wrap);
        let z = (base[2] as i32 + dz).rem_euclid(wrap);
        hash(x, y, z, seed)
    };
    let x00 = lerp(lattice(0, 0, 0), lattice(1, 0, 0), fade[0]);
    let x10 = lerp(lattice(0, 1, 0), lattice(1, 1, 0), fade[0]);
    let x01 = lerp(lattice(0, 0, 1), lattice(1, 0, 1), fade[0]);
    let x11 = lerp(lattice(0, 1, 1), lattice(1, 1, 1), fade[0]);
    let y0 = lerp(x00, x10, fade[1]);
    let y1 = lerp(x01, x11, fade[1]);
    lerp(y0, y1, fade[2])
}

fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

/// A number from 0 to 1 for a lattice point, from an integer hash, as the shaders' own hashes give
/// the same pattern on every GPU.
fn hash(x: i32, y: i32, z: i32, seed: u32) -> f32 {
    let mut h = (x as u32).wrapping_mul(0x8da6_b343)
        ^ (y as u32).wrapping_mul(0xd816_3841)
        ^ (z as u32).wrapping_mul(0xcb1a_b31f)
        ^ seed;
    h ^= h >> 15;
    h = h.wrapping_mul(0x2c1b_3c6d);
    h ^= h >> 12;
    h = h.wrapping_mul(0x297a_2d39);
    h ^= h >> 15;
    (h >> 8) as f32 / 16777216.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_field_repeats_at_its_edges() {
        let mut texels = vec![0u8; LEVEL_BYTES];
        fill(&mut texels);
        // A texel at the far edge continues the texel before the near edge, as the linear filter
        // reads across the wrap.
        let first = value([0.0, 0.0, 0.0], 8.0, 1);
        let wrapped = value([SIZE as f32, 0.0, 0.0], 8.0, 1);
        assert!((first - wrapped).abs() < 1e-4);
    }

    #[test]
    fn each_level_averages_the_eight_voxels_under_it() {
        let mut texels = vec![0u8; LEVEL_BYTES];
        fill(&mut texels);
        let next = halve(&texels, SIZE);
        assert_eq!(next.len(), LEVEL_BYTES / 8);
        // The voxel at (3, 5, 7) of the next level covers voxels 6 and 7, 10 and 11, 14 and 15.
        let half = (SIZE / 2) as usize;
        let side = SIZE as usize;
        for channel in 0..4 {
            let mut sum = 0u32;
            for (x, y, z) in (0..8).map(|k| (6 + (k & 1), 10 + ((k >> 1) & 1), 14 + (k >> 2))) {
                sum += u32::from(texels[((z * side + y) * side + x) * 4 + channel]);
            }
            let at = ((7 * half + 5) * half + 3) * 4 + channel;
            assert_eq!(u32::from(next[at]), (sum + 4) / 8, "channel {channel}");
        }
        // The chain ends at one voxel, and its bytes are every level's.
        assert_eq!(SIZE >> (LEVELS - 1), 1);
        let mut side = SIZE;
        let mut level = texels;
        let mut total = level.len();
        while side > 1 {
            level = halve(&level, side);
            side /= 2;
            total += level.len();
        }
        assert_eq!(total, BYTES);
    }

    /// The heights of lumps of `balls` balls across a side.
    fn lumps_of(balls: u32) -> Vec<f32> {
        let mut heights = vec![0f32; (SIZE * SIZE * SIZE) as usize];
        lumps(&mut heights, balls, 7);
        heights
    }

    #[test]
    fn the_lumps_keep_one_mean_and_leave_hardly_any_gap() {
        for balls in [12, 16, 24, 32] {
            let heights = lumps_of(balls);
            let count = heights.len() as f32;
            let mean = heights.iter().sum::<f32>() / count;
            assert!(
                (mean - LUMPS_MEAN).abs() < 0.01,
                "{balls} balls across a side have a mean of {mean}"
            );
            let gaps = heights.iter().filter(|&&h| h <= 0.0).count() as f32 / count;
            assert!(gaps < 0.002, "{balls} balls leave {gaps} of the field bare");
        }
    }

    #[test]
    fn the_lumps_go_on_across_the_edges() {
        // Neighbours across the wrap differ no more than neighbours inside the field do.
        let heights = lumps_of(12);
        let side = SIZE as usize;
        let step = |a: usize, b: usize| {
            let steps = (0..side * side)
                .map(|row| (heights[row * side + a] - heights[row * side + b]).abs());
            steps.sum::<f32>() / (side * side) as f32
        };
        let inside = step(side / 2, side / 2 + 1);
        let across = step(side - 1, 0);
        assert!(
            across < inside * 1.3,
            "the step across the edge is {across}, and {inside} inside"
        );
    }

    #[test]
    fn every_channel_varies() {
        let mut texels = vec![0u8; LEVEL_BYTES];
        fill(&mut texels);
        for channel in 0..4 {
            let values = texels.iter().skip(channel).step_by(4);
            let low = values.clone().min().unwrap();
            let high = values.max().unwrap();
            assert!(high - low > 100, "channel {channel} spans {low} to {high}");
        }
    }

    /// The variance, among a level's voxels, of the value that the march compares with the
    /// coverage's threshold: the shape, its detail, the billows and the coverage across the sky, at
    /// the weights that the march adds them with.
    fn threshold_variance(texels: &[u8]) -> f64 {
        const WEIGHTS: [f64; 4] = [0.65, 0.35, 0.12, 0.6];
        let values: Vec<f64> = texels
            .as_chunks::<4>()
            .0
            .iter()
            .map(|voxel| {
                voxel
                    .iter()
                    .zip(WEIGHTS)
                    .map(|(&byte, weight)| f64::from(byte) / 255.0 * weight)
                    .sum()
            })
            .collect();
        let mean = values.iter().sum::<f64>() / values.len() as f64;
        values.iter().map(|v| (v - mean) * (v - mean)).sum::<f64>() / values.len() as f64
    }

    /// The four numbers of the shader's constant `name`, a `vec4f`.
    fn shader_vector(source: &str, name: &str) -> [f64; 4] {
        let start = source
            .find(&format!("const {name}: vec4f = vec4f("))
            .unwrap_or_else(|| {
                panic!("cloud_volume.wgsl lacks the constant {name}");
            });
        let rest = &source[start..];
        let open = rest.find('(').unwrap() + 1;
        let close = rest.find(')').unwrap();
        let numbers: Vec<f64> = rest[open..close]
            .split(',')
            .map(|n| n.trim().parse().unwrap())
            .collect();
        numbers.try_into().unwrap()
    }

    #[test]
    fn the_march_adds_back_the_spread_that_each_level_averages_away() {
        // Each level's voxel averages the voxels of level 0 under it, so the variance among those
        // voxels is the variance at level 0 less the variance among the level's voxels.
        let mut texels = vec![0u8; LEVEL_BYTES];
        fill(&mut texels);
        let whole = threshold_variance(&texels);
        let mut lost = vec![0.0];
        let mut side = SIZE;
        while side > 1 {
            texels = halve(&texels, side);
            side /= 2;
            lost.push(whole - threshold_variance(&texels));
        }
        let source = include_str!("../../null3d-shaders/wgsl/lib/cloud_volume.wgsl");
        let low = shader_vector(source, "CLOUD_LOST_LOW");
        let high = shader_vector(source, "CLOUD_LOST_HIGH");
        let shader = [low[0], low[1], low[2], low[3], high[0], high[1], high[2]];
        let wanted: Vec<String> = lost.iter().map(|v| format!("{v:.5}")).collect();
        for (level, (&field, &constant)) in lost.iter().zip(&shader).enumerate() {
            assert!(
                (field - constant).abs() <= 2e-5,
                "level {level}: the shader adds back {constant}, the field loses {field:.5}; the levels lose {wanted:?}"
            );
        }
        assert_eq!(
            high[3], high[2],
            "the last level repeats, as the march reads past it"
        );
    }
}
