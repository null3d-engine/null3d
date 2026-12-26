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
//! - green: the detail that breaks its edge;
//! - blue: billows, shaped so their middle is full and their edges thin;
//! - alpha: the coverage across the sky, at the lowest frequency of all.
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

/// Fills `texels` with the field's four noises, in the layout of the texture's rows.
pub(crate) fn fill(texels: &mut [u8]) {
    for z in 0..SIZE {
        for y in 0..SIZE {
            for x in 0..SIZE {
                let at = ((z * SIZE * SIZE + y * SIZE + x) * 4) as usize;
                let p = [x as f32, y as f32, z as f32];
                let shape = value(p, 8.0, 0x9e37_79b9) * 0.65 + value(p, 16.0, 0x85eb_ca6b) * 0.35;
                let detail = value(p, 32.0, 0xc2b2_ae35) * 0.6 + value(p, 64.0, 0x27d4_eb2f) * 0.4;
                let billow = 1.0 - (2.0 * value(p, 12.0, 0x1656_67b1) - 1.0).abs();
                let cover = cover_at(p);
                texels[at] = (shape * 255.0) as u8;
                texels[at + 1] = (detail * 255.0) as u8;
                texels[at + 2] = (billow * 255.0) as u8;
                texels[at + 3] = (cover * 255.0) as u8;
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
