//! The water add-on's per-frame math as a WebAssembly module.
//!
//! The module imports nothing and holds fixed buffers, so a call in every frame allocates nothing.
//! Every export mirrors the add-on's TypeScript form for the same numbers:
//!
//! - `wave_height(x, z, t, level, ripple, amplitude, current_x, current_z)` answers the surface
//!   height at a place and a time.
//! - `river_buffer()` and `river_reserve(count)` give a body's middle-line segments a place in the
//!   module. Each segment is nine 64-bit floats: `ax, az, dx, dz, length, half_a, half_b, depth_a,
//!   depth_b`. `river_contains`, `river_current` and `river_depth` answer a point against one
//!   uploaded range.
//! - `underwater_frame(...)` turns the camera's quaternion and the frame's light and air color into
//!   the underwater view's axes, tint and caustics. It answers a pointer to fifteen 64-bit floats:
//!   right, up, back, tint, caustics, three each.

use std::cell::{Cell, RefCell};

const CARRY_CYCLE: f64 = 2.0;

/// The long waves that move the water's vertices: direction x and z, wave number and speed.
const LONG_WAVES: [[f64; 4]; 3] = [
    [1.0, 0.15, 2.3, 0.9],
    [0.8, -0.6, 3.7, 0.7],
    [0.6, 0.8, 5.9, 0.5],
];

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
    static OUT: RefCell<Floats<16>> = const { RefCell::new(Floats([0.0; 16])) };
}

/// The surface's height at a place and a sketch time, in meters, from the add-on's long waves.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn wave_height(
    x: f64,
    z: f64,
    t: f64,
    level: f64,
    ripple: f64,
    wave_amplitude: f64,
    current_x: f64,
    current_z: f64,
) -> f64 {
    let speed = (current_x * current_x + current_z * current_z).sqrt();
    let moving = speed > 1e-5;
    let cx = if moving { current_x / speed } else { 0.0 };
    let cz = if moving { current_z / speed } else { 0.0 };
    let mut height = level;
    let cycles = t / CARRY_CYCLE;
    let first_share = cycles - cycles.floor();
    let first_time = first_share * CARRY_CYCLE;
    let second_cycles = cycles + 0.5;
    let second_time = (second_cycles - second_cycles.floor()) * CARRY_CYCLE;
    let first_weight = 1.0 - (2.0 * first_share - 1.0).abs();
    let second_weight = 1.0 - first_weight;
    let first_seed_raw = cycles.floor() * 0.618034;
    let first_seed = first_seed_raw - first_seed_raw.floor();
    let second_seed_raw = second_cycles.floor() * 0.618034 + 0.5;
    let second_seed = second_seed_raw - second_seed_raw.floor();
    for (index, wave) in LONG_WAVES.iter().enumerate() {
        let own_x = wave[0];
        let own_z = wave[1];
        let k = wave[2];
        let own_speed = wave[3];
        let length = (own_x * own_x + own_z * own_z).sqrt();
        let along = own_x / length;
        let across = own_z / length;
        let amplitude = (ripple * wave_amplitude * 0.05) / k;
        if !moving {
            height += amplitude * (k * (along * x + across * z) - own_speed * t).sin();
            continue;
        }
        let dx = cx * along - cz * across;
        let dz = cz * along + cx * across;
        let run = k * speed * (dx * cx + dz * cz);
        let base = k * (dx * x + dz * z);
        let turn = 2.0 * std::f64::consts::PI * (index as f64 + 1.0);
        let first = base - run * first_time + first_seed * turn;
        let second = base - run * second_time + second_seed * turn;
        height += amplitude * (first_weight * first.sin() + second_weight * second.sin());
    }
    height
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
pub extern "C" fn river_contains(offset: u32, count: u32, x: f64, z: f64) -> i32 {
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

/// Writes the current at a point in a river body into a pointer to two 64-bit floats and answers
/// that pointer.
#[unsafe(no_mangle)]
pub extern "C" fn river_current(offset: u32, count: u32, x: f64, z: f64, speed: f64) -> *const f64 {
    let (index, _, _) = nearest(offset as usize, count as usize, x, z);
    let (vx, vz) = if index < 0 || speed == 0.0 {
        (0.0, 0.0)
    } else {
        let at = (offset as usize + index as usize) * SEGMENT_FLOATS;
        SEGMENTS.with_borrow(|segments| (segments.0[at + 2] * speed, segments.0[at + 3] * speed))
    };
    OUT.with_borrow_mut(|out| {
        out.0[0] = vx;
        out.0[1] = vz;
        out.0.as_ptr()
    })
}

/// The depth of a river body's bed below the surface at a point, in meters.
#[unsafe(no_mangle)]
pub extern "C" fn river_depth(offset: u32, count: u32, x: f64, z: f64) -> f64 {
    let (index, distance, share) = nearest(offset as usize, count as usize, x, z);
    if index < 0 {
        return 0.0;
    }
    let at = (offset as usize + index as usize) * SEGMENT_FLOATS;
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
/// and water color into its tint and caustics. Answers a pointer to fifteen 64-bit floats: right,
/// up, back, tint, caustics, three each.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn underwater_frame(
    qx: f64,
    qy: f64,
    qz: f64,
    qw: f64,
    air_r: f64,
    air_g: f64,
    air_b: f64,
    light_r: f64,
    light_g: f64,
    light_b: f64,
    color_r: f64,
    color_g: f64,
    color_b: f64,
) -> *const f64 {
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
    OUT.with_borrow_mut(|out| {
        let f = &mut out.0;
        f[0..3].copy_from_slice(&right);
        f[3..6].copy_from_slice(&up);
        f[6..9].copy_from_slice(&back);
        f[9] = air_r * color_r;
        f[10] = air_g * color_g;
        f[11] = air_b * color_b;
        f[12] = light_r;
        f[13] = light_g;
        f[14] = light_b;
        f.as_ptr()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert_eq!(wave_height(1.0, 2.0, 3.0, 5.0, 1.0, 0.0, 0.0, 0.0), 5.0);
        assert_eq!(wave_height(1.0, 2.0, 3.0, 5.0, 0.0, 1.0, 0.3, -0.2), 5.0);
    }

    #[test]
    fn a_river_body_answers_its_side_current_and_depth() {
        setup_segments();
        assert_eq!(river_contains(0, 2, 5.0, 1.0), 1);
        assert_eq!(river_contains(0, 2, 5.0, 3.0), 0);
        let current = river_current(0, 2, 5.0, 0.0, 0.5);
        let values = OUT.with_borrow(|out| [out.0[0], out.0[1]]);
        assert_eq!(
            current as usize,
            OUT.with_borrow(|out| out.0.as_ptr()) as usize
        );
        assert_eq!(values, [0.5, 0.0]);
        assert!((river_depth(0, 2, 5.0, 0.0) - 2.0).abs() < 1e-12);
        assert_eq!(river_depth(0, 2, 5.0, 3.0), 0.0);
    }

    #[test]
    fn the_underwater_axes_turn_with_a_quarter_turn_about_y() {
        let half = std::f64::consts::FRAC_PI_4;
        let qy = (half).sin();
        let qw = (half).cos();
        OUT.with_borrow_mut(|out| out.0.fill(0.0));
        let ptr = underwater_frame(
            0.0, qy, 0.0, qw, 1.0, 1.0, 1.0, 2.0, 2.0, 2.0, 0.5, 0.5, 0.5,
        );
        let values = OUT.with_borrow(|out| (ptr as usize, out.0));
        assert_eq!(values.0, OUT.with_borrow(|out| out.0.as_ptr()) as usize);
        let f = values.1;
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
