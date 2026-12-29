//! The water add-on's per-frame math as a WebAssembly module.
//!
//! The module imports nothing and holds fixed buffers, so a call in every frame allocates nothing.
//! The calls carry whole numbers only: the browser makes an object for each fraction that crosses a
//! call it does not inline. So the caller writes its fractions into the 64-bit floats at `input()`,
//! and reads the answer from those at `output()`. Every export mirrors the add-on's TypeScript form
//! for the same numbers:
//!
//! - `wave_height()` takes x, z, the time, the level, the ripple, the amplitude and the current's x
//!   and z. It answers the surface height at that place and time.
//! - `river_buffer()` and `river_reserve(count)` give a body's middle-line segments a place in the
//!   module. Each segment is nine 64-bit floats: `ax, az, dx, dz, length, half_a, half_b, depth_a,
//!   depth_b`. `river_contains`, `river_current` and `river_depth` take x and z, and answer that
//!   point against one uploaded range. `river_current` takes the river's speed after them.
//! - `underwater_frame()` takes the camera's quaternion, then the air, the light and the water's
//!   color. It answers the underwater view's right, up, back, tint and caustics, three floats each.

use std::cell::{Cell, RefCell};

/// The floats of one middle-line segment.
const SEGMENT_FLOATS: usize = 9;
/// The most segments all bodies may upload together.
const MAX_SEGMENTS: usize = 2048;

/// The share of the half width beyond the edge over which a river's bed rises to the surface.
const RIVER_EDGE: f64 = 1.32;

/// A fixed buffer of 64-bit numbers, aligned for the add-on's views.
#[repr(C, align(8))]
struct Floats<const N: usize>([f64; N]);

thread_local! {
    static SEGMENTS: RefCell<Floats<{ MAX_SEGMENTS * SEGMENT_FLOATS }>> =
        const { RefCell::new(Floats([0.0; MAX_SEGMENTS * SEGMENT_FLOATS])) };
    static USED: Cell<usize> = const { Cell::new(0) };
    static INPUT: RefCell<Floats<16>> = const { RefCell::new(Floats([0.0; 16])) };
    static OUTPUT: RefCell<Floats<16>> = const { RefCell::new(Floats([0.0; 16])) };
}

/// The address of the floats that a caller writes before a call.
#[unsafe(no_mangle)]
pub extern "C" fn input() -> *mut f64 {
    INPUT.with_borrow_mut(|floats| floats.0.as_mut_ptr())
}

/// The address of the floats that a call answers in.
#[unsafe(no_mangle)]
pub extern "C" fn output() -> *const f64 {
    OUTPUT.with_borrow(|floats| floats.0.as_ptr())
}

/// The first `N` floats that the caller wrote.
fn taken<const N: usize>() -> [f64; N] {
    INPUT.with_borrow(|floats| std::array::from_fn(|k| floats.0[k]))
}

/// Writes a call's answer.
fn answer(values: &[f64]) {
    OUTPUT.with_borrow_mut(|floats| floats.0[..values.len()].copy_from_slice(values));
}

/// The surface's height at a place and a sketch time, in meters, from the long waves that the
/// add-ons share.
#[unsafe(no_mangle)]
pub extern "C" fn wave_height() {
    let [x, z, t, level, ripple, wave_amplitude, current_x, current_z] = taken();
    answer(&[null3d_wave::height(
        [x, z],
        t,
        level,
        ripple * wave_amplitude,
        [current_x, current_z],
    )]);
}

/// The address of the module's segment storage.
#[unsafe(no_mangle)]
pub extern "C" fn river_buffer() -> *mut f64 {
    SEGMENTS.with_borrow_mut(|segments| segments.0.as_mut_ptr())
}

/// Reserves room for `count` segments and answers the first segment's index, or `u32::MAX` when
/// the module's storage is full.
#[unsafe(no_mangle)]
pub extern "C" fn river_reserve(count: u32) -> u32 {
    let count = count as usize;
    let at = USED.with(Cell::get);
    if at + count > MAX_SEGMENTS {
        return u32::MAX;
    }
    USED.with(|used| used.set(at + count));
    at as u32
}

/// Frees every reserved segment for another body.
#[unsafe(no_mangle)]
pub extern "C" fn river_reset() {
    USED.with(|used| used.set(0));
}

/// Finds the segment nearest to a point. It answers the segment index, or -1 when there is none,
/// and writes the distance and the share along the segment.
fn nearest(offset: usize, count: usize, x: f64, z: f64) -> (i32, f64, f64) {
    if count == 0 || offset + count > MAX_SEGMENTS {
        return (-1, f64::INFINITY, 0.0);
    }
    SEGMENTS.with_borrow(|segments| {
        let data = &segments.0;
        let mut best = f64::INFINITY;
        let mut best_index = -1i32;
        let mut best_share = 0.0;
        for index in 0..count {
            let at = (offset + index) * SEGMENT_FLOATS;
            let ax = data[at];
            let az = data[at + 1];
            let dx = data[at + 2];
            let dz = data[at + 3];
            let length = data[at + 4];
            let px = x - ax;
            let pz = z - az;
            let along = px * dx + pz * dz;
            let along = if along < 0.0 {
                0.0
            } else if along > length {
                length
            } else {
                along
            };
            let qx = px - dx * along;
            let qz = pz - dz * along;
            let distance = (qx * qx + qz * qz).sqrt();
            if distance < best {
                best = distance;
                best_index = index as i32;
                best_share = along / length;
            }
        }
        (best_index, best, best_share)
    })
}

/// True when a point lies over the river body's uploaded segments.
#[unsafe(no_mangle)]
pub extern "C" fn river_contains(offset: u32, count: u32) -> i32 {
    let [x, z] = taken();
    let (index, distance, share) = nearest(offset as usize, count as usize, x, z);
    if index < 0 {
        return 0;
    }
    let at = (offset as usize + index as usize) * SEGMENT_FLOATS;
    let (half_a, half_b) =
        SEGMENTS.with_borrow(|segments| (segments.0[at + 5], segments.0[at + 6]));
    let half = half_a + (half_b - half_a) * share;
    i32::from(distance < half * RIVER_EDGE)
}

/// Answers the current at a point in a river body, as its x and z.
#[unsafe(no_mangle)]
pub extern "C" fn river_current(offset: u32, count: u32) {
    let [x, z, speed] = taken();
    let (index, _, _) = nearest(offset as usize, count as usize, x, z);
    let (vx, vz) = if index < 0 || speed == 0.0 {
        (0.0, 0.0)
    } else {
        let at = (offset as usize + index as usize) * SEGMENT_FLOATS;
        SEGMENTS.with_borrow(|segments| (segments.0[at + 2] * speed, segments.0[at + 3] * speed))
    };
    answer(&[vx, vz]);
}

/// The depth of a river body's bed below the surface at a point, in meters.
#[unsafe(no_mangle)]
pub extern "C" fn river_depth(offset: u32, count: u32) {
    let [x, z] = taken();
    answer(&[depth_at(offset as usize, count as usize, x, z)]);
}

/// The depth of the bed at a point, from the nearest of a range of segments.
fn depth_at(offset: usize, count: usize, x: f64, z: f64) -> f64 {
    let (index, distance, share) = nearest(offset, count, x, z);
    if index < 0 {
        return 0.0;
    }
    let at = (offset + index as usize) * SEGMENT_FLOATS;
    let (half_a, half_b, depth_a, depth_b) = SEGMENTS.with_borrow(|segments| {
        let data = &segments.0;
        (data[at + 5], data[at + 6], data[at + 7], data[at + 8])
    });
    let half = half_a + (half_b - half_a) * share;
    let across = distance / half;
    if across >= RIVER_EDGE {
        return 0.0;
    }
    let deep = depth_a + (depth_b - depth_a) * share;
    let smooth = if across <= 0.72 {
        0.0
    } else if across >= 1.32 {
        1.0
    } else {
        let t = (across - 0.72) / (1.32 - 0.72);
        t * t * (3.0 - 2.0 * t)
    };
    deep * (1.0 - smooth)
}

/// Turns a camera's quaternion into the axes of the underwater view, and the frame's air, light
/// and water color into its tint and caustics.
#[unsafe(no_mangle)]
pub extern "C" fn underwater_frame() {
    let [
        qx,
        qy,
        qz,
        qw,
        air_r,
        air_g,
        air_b,
        light_r,
        light_g,
        light_b,
        color_r,
        color_g,
        color_b,
    ] = taken();
    let axis = |vx: f64, vy: f64, vz: f64| -> [f64; 3] {
        let tx = 2.0 * (qy * vz - qz * vy);
        let ty = 2.0 * (qz * vx - qx * vz);
        let tz = 2.0 * (qx * vy - qy * vx);
        [
            vx + qw * tx + qy * tz - qz * ty,
            vy + qw * ty + qz * tx - qx * tz,
            vz + qw * tz + qx * ty - qy * tx,
        ]
    };
    let right = axis(1.0, 0.0, 0.0);
    let up = axis(0.0, 1.0, 0.0);
    let back = axis(0.0, 0.0, 1.0);
    OUTPUT.with_borrow_mut(|floats| {
        let f = &mut floats.0;
        f[0..3].copy_from_slice(&right);
        f[3..6].copy_from_slice(&up);
        f[6..9].copy_from_slice(&back);
        f[9] = air_r * color_r;
        f[10] = air_g * color_g;
        f[11] = air_b * color_b;
        f[12] = light_r;
        f[13] = light_g;
        f[14] = light_b;
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Writes what a call takes, as the add-on does.
    fn give(values: &[f64]) {
        INPUT.with_borrow_mut(|floats| floats.0[..values.len()].copy_from_slice(values));
    }

    /// The first `N` floats of the last answer.
    fn answered<const N: usize>() -> [f64; N] {
        OUTPUT.with_borrow(|floats| std::array::from_fn(|k| floats.0[k]))
    }

    fn setup_segments() {
        river_reset();
        let at = river_reserve(2) as usize;
        assert_ne!(at, u32::MAX as usize);
        let image = [
            // ax, az, dx, dz, length, half_a, half_b, depth_a, depth_b
            0.0, 0.0, 1.0, 0.0, 10.0, 2.0, 2.0, 1.0, 3.0, 10.0, 0.0, 1.0, 0.0, 10.0, 2.0, 2.0, 3.0,
            5.0,
        ];
        SEGMENTS.with_borrow_mut(|segments| {
            segments.0[..image.len()].copy_from_slice(&image);
        });
    }

    #[test]
    fn the_wave_keeps_the_level_without_amplitude_or_ripple() {
        for wave in [
            [1.0, 2.0, 3.0, 5.0, 1.0, 0.0, 0.0, 0.0],
            [1.0, 2.0, 3.0, 5.0, 0.0, 1.0, 0.3, -0.2],
        ] {
            give(&wave);
            wave_height();
            assert_eq!(answered(), [5.0]);
        }
    }

    #[test]
    fn a_river_body_answers_its_side_current_and_depth() {
        setup_segments();
        give(&[5.0, 1.0]);
        assert_eq!(river_contains(0, 2), 1);
        give(&[5.0, 3.0]);
        assert_eq!(river_contains(0, 2), 0);
        river_depth(0, 2);
        assert_eq!(answered(), [0.0]);
        give(&[5.0, 0.0, 0.5]);
        river_current(0, 2);
        assert_eq!(answered(), [0.5, 0.0]);
        river_depth(0, 2);
        let [depth] = answered();
        assert!((depth - 2.0).abs() < 1e-12);
    }

    #[test]
    fn the_underwater_axes_turn_with_a_quarter_turn_about_y() {
        let half = std::f64::consts::FRAC_PI_4;
        let qy = (half).sin();
        let qw = (half).cos();
        give(&[
            0.0, qy, 0.0, qw, 1.0, 1.0, 1.0, 2.0, 2.0, 2.0, 0.5, 0.5, 0.5,
        ]);
        underwater_frame();
        let f: [f64; 15] = answered();
        for (got, want) in [
            (f[0], 0.0),
            (f[2], -1.0),
            (f[4], 1.0),
            (f[6], 1.0),
            (f[9], 0.5),
            (f[12], 2.0),
        ] {
            assert!((got - want).abs() < 1e-12, "{got} against {want}");
        }
    }
}
