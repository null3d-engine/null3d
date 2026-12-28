//! Shadows of far hills and mountains from a height map, past the sun's last shadow cascade.
//!
//! A scene with a terrain has its height map in the corner of layer 3 of the light tables
//! ([`crate::light_tables`]). Each receiver whose distance along the camera's view is past the
//! last cascade traces the height map toward the sun in the height layer, with steps that grow
//! evenly to cover the whole ground. The volumetric fog's light step runs the same trace for each
//! cell, so mountain shadows show in the evening air.
//!
//! The trace is in the shaders (`lib/land_shadow.wgsl`). This module holds the scene's height map
//! settings, the values that receivers read as `SunLand` in the frame's shadow settings, and a
//! copy of the trace on the processor for the unit tests.

use crate::frame::RecordError;

/// The most trace steps that the quality settings give the far shadows.
pub const MOST_STEPS: u32 = 32;
/// The fewest trace steps that they give.
pub const LEAST_STEPS: u32 = 4;
/// The share of the ground's side that the steps cover along the ray, enough for a ray from any
/// point of the square to leave it.
const REACH_SHARE: f32 = 1.6;
/// How much longer the last trace step is than the first.
const STEP_RATIO: f32 = 4.0;
/// The least height above the ground, in meters, that a ray starts and that softens its edge.
const BIAS: f32 = 0.5;

/// The height map of a scene's terrain, as the sketch gives it to the renderer.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct HeightMap {
    /// The width and depth of the square ground, in meters, centered on the origin.
    pub size: f32,
    /// The samples along each side, from 2 to [`crate::light_tables::HEIGHT_SIZE`].
    pub resolution: u32,
    /// The share of the far shadow that the sun draws, from 0 to 1.
    pub intensity: f32,
}

/// What the lit shaders read of the height map, laid out as the shaders' `SunLand`.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct SunLand {
    /// The camera's world position in `xyz`, and the shadow's strength in `w`, 0 without a map.
    camera: [f32; 4],
    /// The ground's side, half its side, its highest sample index and its highest height.
    area: [f32; 4],
    /// The first step in meters, the increment each step adds, the step count and the edge's bias.
    trace: [f32; 4],
}

const _: () = assert!(
    std::mem::size_of::<SunLand>() == null3d_gpu::drawlist::sizes::SHADOW_LAND_BYTES as usize
);

/// The height map's settings and the values last written into the frame's shadow settings.
#[derive(Debug, Default)]
pub struct LandShadow {
    map: Option<HeightMap>,
    /// The highest sample of the height map, in meters.
    max_height: f32,
    /// The trace steps that the quality settings give, 0 until they arrive.
    steps: u32,
    /// The values the GPU holds, or `None` before a frame wrote them.
    held: Option<SunLand>,
}

impl LandShadow {
    /// Sets the height map of `map`, with the highest sample `max_height`, or clears it with
    /// `None`. Returns true when the map takes.
    pub(crate) fn set(&mut self, map: Option<HeightMap>, max_height: f32) -> bool {
        match map {
            Some(map) if map.size > 0.0 && map.size.is_finite() && map.resolution >= 2 => {
                self.map = Some(map);
                self.max_height = max_height;
                true
            }
            None => {
                self.map = None;
                self.max_height = 0.0;
                true
            }
            _ => false,
        }
    }

    /// Sets the trace steps of each ray, within [`LEAST_STEPS`] and [`MOST_STEPS`].
    pub(crate) fn set_steps(&mut self, steps: u32) {
        self.steps = steps.clamp(LEAST_STEPS, MOST_STEPS);
    }

    /// The values of the frame's `SunLand` block for a frame drawn from `camera` in the world.
    fn uniform(&self, camera: [f32; 3]) -> SunLand {
        let Some(map) = self.map else {
            return SunLand::default();
        };
        let resolution = map.resolution as f32;
        let count = self.steps.clamp(LEAST_STEPS, MOST_STEPS);
        let (first, ramp) = steps_for(count, map.size * REACH_SHARE);
        SunLand {
            camera: [
                camera[0],
                camera[1],
                camera[2],
                map.intensity.clamp(0.0, 1.0),
            ],
            area: [map.size, map.size * 0.5, resolution - 1.0, self.max_height],
            trace: [first, ramp, count as f32, BIAS],
        }
    }

    /// Records the frame's `SunLand` values into the shadow settings buffer `buffer` when they
    /// changed. The buffer starts as zeros, which turn the shadows off, so a scene without a height
    /// map writes nothing.
    pub(crate) fn record(
        &mut self,
        list: &mut null3d_gpu::drawlist::DrawList,
        arena: &mut crate::frame::UploadArena,
        buffer: u32,
        camera: [f32; 3],
    ) -> Result<(), RecordError> {
        let uniform = self.uniform(camera);
        if self.held == Some(uniform) {
            return Ok(());
        }
        let bytes = bytes_of(&uniform);
        let (at, len) = arena.push(bytes)?;
        list.push(
            null3d_gpu::drawlist::Op::WriteBuffer,
            &[
                buffer,
                null3d_gpu::drawlist::sizes::SHADOW_LAND_OFFSET,
                at,
                len,
            ],
        )?;
        self.held = Some(uniform);
        Ok(())
    }

    /// Forgets what the GPU holds after the thread that draws replaced the GPU.
    pub(crate) fn reset_gpu(&mut self) {
        self.held = None;
    }
}

/// The first step in meters and the increment that each following step adds, so `count` steps
/// cover `target` with evenly growing steps.
fn steps_for(count: u32, target: f32) -> (f32, f32) {
    let n = count.max(1) as f32;
    let ratio = STEP_RATIO;
    let base = target / (n + ratio * (n + 1.0) * 0.5);
    let ramp = base * ratio / n;
    (base + ramp, ramp)
}

/// The bytes of a value, for an upload.
fn bytes_of<T>(value: &T) -> &[u8] {
    // SAFETY: every value here is `repr(C)` and made of `f32`s, so it has no padding.
    unsafe {
        std::slice::from_raw_parts((value as *const T).cast::<u8>(), std::mem::size_of::<T>())
    }
}

/// The smoothstep that the shaders use.
#[cfg(test)]
fn smoothstep(from: f32, to: f32, value: f32) -> f32 {
    let t = ((value - from) / (to - from)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// How much of the sun reaches a point `point` in the world, from a height map of `heights` with
/// `resolution` samples on a square of `size` meters centered on the origin, along the unit
/// direction `to_light` toward the sun, with the shadow's `intensity` from 0 to 1. This is the
/// trace in `lib/land_shadow.wgsl`, in the same steps, for the unit tests.
#[cfg(test)]
pub(crate) fn visible(
    heights: &[f32],
    resolution: u32,
    size: f32,
    point: [f32; 3],
    to_light: [f32; 3],
    steps: u32,
    intensity: f32,
) -> f32 {
    let res = resolution as usize;
    let height_at = |x: f32, z: f32| -> f32 {
        let last = resolution as f32 - 1.0;
        let at = [
            ((x / size + 0.5) * last).clamp(0.0, last),
            ((z / size + 0.5) * last).clamp(0.0, last),
        ];
        let low = [at[0].floor() as usize, at[1].floor() as usize];
        let high = [(low[0] + 1).min(res - 1), (low[1] + 1).min(res - 1)];
        let t = [at[0] - low[0] as f32, at[1] - low[1] as f32];
        let a = heights[low[1] * res + low[0]];
        let b = heights[low[1] * res + high[0]];
        let c = heights[high[1] * res + low[0]];
        let d = heights[high[1] * res + high[0]];
        let top = a + (b - a) * t[0];
        let bottom = c + (d - c) * t[0];
        top + (bottom - top) * t[1]
    };
    let half = size * 0.5;
    if to_light[1] <= 0.0 {
        return 1.0;
    }
    let max_height = heights.iter().copied().fold(f32::NEG_INFINITY, f32::max);
    let inside = point[0].abs() <= half && point[2].abs() <= half;
    let ground = if inside {
        height_at(point[0], point[2])
    } else {
        0.0
    };
    let start = [point[0], point[1].max(ground) + BIAS, point[2]];
    if start[1] > max_height + BIAS {
        return 1.0;
    }
    let count = steps.clamp(LEAST_STEPS, MOST_STEPS);
    let (first, ramp) = steps_for(count, size * REACH_SHARE);
    let mut clearance = 1.0e9f32;
    let mut distance = 0.0f32;
    let mut step = first;
    let mut entered = inside;
    for _ in 0..count {
        distance += step;
        step += ramp;
        let p = [
            start[0] + to_light[0] * distance,
            start[1] + to_light[1] * distance,
            start[2] + to_light[2] * distance,
        ];
        if p[1] > max_height + BIAS {
            break;
        }
        if p[0].abs() <= half && p[2].abs() <= half {
            entered = true;
            let h = height_at(p[0], p[2]);
            clearance = clearance.min(p[1] - h);
        } else if entered {
            break;
        }
    }
    1.0 - intensity.clamp(0.0, 1.0) * (1.0 - smoothstep(0.0, BIAS, clearance))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIZE: f32 = 1000.0;
    const RESOLUTION: u32 = 129;

    /// A ground with a hill at the center, `height` meters high and `width` meters wide, or flat
    /// with `height` 0.
    fn ground(height: f32, width: f32) -> Vec<f32> {
        let n = RESOLUTION as usize;
        let span = SIZE / (RESOLUTION as f32 - 1.0);
        let mut out = Vec::with_capacity(n * n);
        for row in 0..n {
            let z = -SIZE * 0.5 + row as f32 * span;
            for col in 0..n {
                let x = -SIZE * 0.5 + col as f32 * span;
                let r2 = (x * x + z * z) / (width * width);
                out.push(if height > 0.0 {
                    height * (-r2 * 2.0).exp()
                } else {
                    0.0
                });
            }
        }
        out
    }

    fn unit(v: [f32; 3]) -> [f32; 3] {
        let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
        [v[0] / l, v[1] / l, v[2] / l]
    }

    #[test]
    fn a_hill_shades_the_valley_floor_and_flat_ground_stays_lit() {
        // The sun stands toward +z, 20 degrees above the horizon, behind the hill seen from the
        // valley at z = -120.
        let sun = unit([0.0, 0.36, 1.0]);
        let point = [0.0, 0.0, -120.0];
        let hill = ground(180.0, 90.0);
        assert!(
            visible(&hill, RESOLUTION, SIZE, point, sun, 24, 1.0) < 0.05,
            "the hill hides the valley floor"
        );
        let flat = ground(0.0, 1.0);
        assert!(
            visible(&flat, RESOLUTION, SIZE, point, sun, 24, 1.0) > 0.99,
            "flat ground stays in the sun"
        );
    }

    #[test]
    fn a_low_sun_casts_a_longer_shadow_than_a_high_one() {
        let hill = ground(120.0, 80.0);
        let point = [0.0, 0.0, -160.0];
        let low = unit([0.0, 0.25, 1.0]);
        let high = unit([0.0, 1.0, 0.35]);
        let low_shade = visible(&hill, RESOLUTION, SIZE, point, low, 24, 1.0);
        let high_shade = visible(&hill, RESOLUTION, SIZE, point, high, 24, 1.0);
        assert!(
            low_shade < 0.05 && high_shade > 0.95,
            "{low_shade} {high_shade}"
        );
    }

    #[test]
    fn a_point_outside_the_ground_stays_lit_when_the_ray_misses_it() {
        let hill = ground(180.0, 90.0);
        let sun = unit([0.0, 0.36, 1.0]);
        assert_eq!(
            visible(&hill, RESOLUTION, SIZE, [600.0, 0.0, 0.0], sun, 24, 1.0),
            1.0
        );
        // A hill near the border still shades the valley beyond it.
        let mut near = ground(0.0, 1.0);
        let n = RESOLUTION as usize;
        let span = SIZE / (RESOLUTION as f32 - 1.0);
        for row in 0..n {
            let z = -SIZE * 0.5 + row as f32 * span;
            for col in 0..n {
                let x = -SIZE * 0.5 + col as f32 * span;
                let r2 = (x * x + (z + SIZE * 0.5) * (z + SIZE * 0.5)) / (90.0 * 90.0);
                near[row * n + col] = 160.0 * (-r2 * 2.0).exp();
            }
        }
        assert!(visible(&near, RESOLUTION, SIZE, [0.0, 0.0, -560.0], sun, 24, 1.0) < 0.05);
    }

    #[test]
    fn the_steps_cover_the_whole_ground_at_every_preset_count() {
        for count in [16, 20, 24, 32] {
            let (first, ramp) = steps_for(count, SIZE * REACH_SHARE);
            let n = count as f32;
            let reach = n * first + ramp * n * (n - 1.0) * 0.5;
            assert!(
                (reach - SIZE * REACH_SHARE).abs() < 0.01,
                "{count}: {reach}"
            );
            assert!(ramp > 0.0 && first > ramp);
        }
    }

    #[test]
    fn every_preset_step_count_shades_the_centre_of_the_valley_at_a_low_sun() {
        let hill = ground(140.0, 80.0);
        let sun = unit([0.0, 0.26, 1.0]);
        for count in [16, 20, 24, 32] {
            let mut values = Vec::new();
            for z in (-380..-200).step_by(10) {
                for x in (-20..=20).step_by(10) {
                    values.push(visible(
                        &hill,
                        RESOLUTION,
                        SIZE,
                        [x as f32, 0.0, z as f32],
                        sun,
                        count,
                        1.0,
                    ));
                }
            }
            values.sort_by(f32::total_cmp);
            let median = values[values.len() / 2];
            let shaded = values.iter().filter(|value| **value < 0.2).count();
            assert!(median < 0.02, "{count}: median {median}");
            assert!(
                shaded >= values.len() * 9 / 10,
                "{count}: {shaded} of {} shaded",
                values.len()
            );
        }
    }

    #[test]
    fn a_ray_stops_after_leaving_the_map_and_an_extreme_low_sun_shades_farther() {
        let hill = ground(140.0, 80.0);
        let low = unit([0.0, 0.05, 1.0]);
        let point = [0.0, 0.0, -180.0];
        assert!(visible(&hill, RESOLUTION, SIZE, point, low, 24, 1.0) < 0.05);
        // A point free of the map along its sunward ray stays lit.
        let free = [0.0, 0.0, 600.0];
        assert_eq!(visible(&hill, RESOLUTION, SIZE, free, low, 24, 1.0), 1.0);
    }

    #[test]
    fn the_intensity_scales_the_shade_and_a_sun_below_the_horizon_leaves_none() {
        let hill = ground(180.0, 90.0);
        let sun = unit([0.0, 0.36, 1.0]);
        let point = [0.0, 0.0, -120.0];
        assert!((visible(&hill, RESOLUTION, SIZE, point, sun, 24, 1.0) - 0.0).abs() < 0.05);
        assert!((visible(&hill, RESOLUTION, SIZE, point, sun, 24, 0.5) - 0.5).abs() < 0.05);
        assert_eq!(visible(&hill, RESOLUTION, SIZE, point, sun, 24, 0.0), 1.0);
        let night = unit([0.0, -0.3, 1.0]);
        assert_eq!(visible(&hill, RESOLUTION, SIZE, point, night, 24, 1.0), 1.0);
    }

    #[test]
    fn the_shader_uniform_has_the_layout_the_shaders_read() {
        let mut shadow = LandShadow::default();
        shadow.set_steps(24);
        assert!(shadow.set(
            Some(HeightMap {
                size: SIZE,
                resolution: RESOLUTION,
                intensity: 1.0,
            }),
            180.0
        ));
        let uniform = shadow.uniform([10.0, 20.0, 30.0]);
        assert_eq!(uniform.camera, [10.0, 20.0, 30.0, 1.0]);
        assert_eq!(uniform.area, [SIZE, SIZE * 0.5, 128.0, 180.0]);
        assert_eq!(uniform.trace[2], 24.0);
        assert_eq!(bytes_of(&uniform).len(), 48);
        shadow.set(None, 0.0);
        assert_eq!(shadow.uniform([1.0, 2.0, 3.0]), SunLand::default());
    }
}
