//! Shadows of far hills and mountains from a height map, past the sun's last shadow cascade.
//!
//! A scene with a terrain has its height map in the corner of layer 3 of the light tables
//! ([`crate::light_tables`]). Each receiver whose distance along the camera's view is past the
//! last cascade traces the height map toward the sun in the height layer, over the part of its ray
//! that the ground can shade, with longer steps where the ray runs high above the ground. The volumetric fog's light step runs the same trace for each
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
/// How long a step is for each meter that the ray runs above the ground. A longer step reads less
/// and jumps over the flank of a steep hill.
const PACE: f32 = 1.9;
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
    /// The map's sample spacing in meters, the step's length for each meter above the ground, the
    /// most steps and the edge's bias.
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
    /// The trace steps that the quality settings give, 0 for no far shadows and until they arrive.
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

    /// Sets the most trace steps of each ray, within [`LEAST_STEPS`] and [`MOST_STEPS`], or 0 for no
    /// far shadows.
    pub(crate) fn set_steps(&mut self, steps: u32) {
        self.steps = match steps {
            0 => 0,
            _ => steps.clamp(LEAST_STEPS, MOST_STEPS),
        };
    }

    /// The values of the frame's `SunLand` block for a frame drawn from `camera` in the world.
    fn uniform(&self, camera: [f32; 3]) -> SunLand {
        let Some(map) = self.map.filter(|_| self.steps > 0) else {
            return SunLand::default();
        };
        let last = map.resolution as f32 - 1.0;
        let count = self.steps as f32;
        SunLand {
            camera: [
                camera[0],
                camera[1],
                camera[2],
                map.intensity.clamp(0.0, 1.0),
            ],
            area: [map.size, map.size * 0.5, last, self.max_height],
            trace: [map.size / last, PACE, count, BIAS],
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

/// What one ray of the trace found.
#[cfg(test)]
struct Traced {
    /// The share of the sun's light that reaches the point.
    light: f32,
    /// The times that the ray read the height map, the receiver's own ground included.
    reads: u32,
}

/// A height map for the unit tests: its samples, the samples along each side, the side in meters and
/// the highest sample.
#[cfg(test)]
#[derive(Clone, Copy)]
struct Land<'a> {
    heights: &'a [f32],
    resolution: u32,
    size: f32,
    highest: f32,
}

#[cfg(test)]
impl<'a> Land<'a> {
    fn new(heights: &'a [f32], resolution: u32, size: f32) -> Self {
        let highest = heights.iter().copied().fold(f32::NEG_INFINITY, f32::max);
        Self {
            heights,
            resolution,
            size,
            highest,
        }
    }

    /// The height of the ground at `x` and `z`, in meters, blended between the four nearest samples,
    /// as `land_shadow_height` reads it.
    fn at(&self, x: f32, z: f32) -> f32 {
        let Self {
            heights,
            resolution,
            size,
            ..
        } = *self;
        let res = resolution as usize;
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
    }
}

/// How much of the sun reaches a point `point` in the world over the ground `land`, along the unit
/// direction `to_light` toward the sun, with the shadow's `intensity` from 0 to 1. This is
/// `land_shadow_visible` in `lib/land_shadow.wgsl` line for line, for the unit tests, which hold
/// the shader's text to it.
#[cfg(test)]
fn trace(land: Land, point: [f32; 3], to_light: [f32; 3], steps: u32, intensity: f32) -> Traced {
    let lit = |reads| Traced { light: 1.0, reads };
    if intensity <= 0.0 || to_light[1] <= 0.0 {
        return lit(0);
    }
    let half = land.size * 0.5;
    // The distances to the near and the far side of the square along the ray, on one axis.
    let sides = |at: f32, run: f32| {
        let run = if run.abs() < 1.0e-6 { 1.0e-6 } else { run };
        [
            (-run.signum() * half - at) / run,
            (run.signum() * half - at) / run,
        ]
    };
    let [near_x, far_x] = sides(point[0], to_light[0]);
    let [near_z, far_z] = sides(point[2], to_light[2]);
    let enter = near_x.max(near_z).max(0.0);
    let inside = point[0].abs() <= half && point[2].abs() <= half;
    let ground = if inside {
        land.at(point[0], point[2])
    } else {
        0.0
    };
    let start = [point[0], point[1].max(ground) + BIAS, point[2]];
    let leave = far_x
        .min(far_z)
        .min((land.highest + BIAS - start[1]) / to_light[1]);
    if enter >= leave {
        return lit(1);
    }
    let spacing = land.size / (land.resolution as f32 - 1.0);
    let count = steps.clamp(LEAST_STEPS, MOST_STEPS);
    let mut clearance = 1.0e9f32;
    let mut distance = enter + spacing.min((leave - enter) * 0.5);
    let mut reads = 1;
    for k in 1..=count {
        let p = [0, 1, 2].map(|axis| start[axis] + to_light[axis] * distance);
        let above = p[1] - land.at(p[0], p[2]);
        reads += 1;
        clearance = clearance.min(above);
        if above <= 0.0 || k == count {
            break;
        }
        distance += (above * PACE)
            .max(spacing)
            .max((leave - distance) / (count - k) as f32);
        if distance > leave {
            break;
        }
    }
    Traced {
        light: 1.0 - intensity.min(1.0) * (1.0 - smoothstep(0.0, BIAS, clearance)),
        reads,
    }
}

/// The light of [`trace`] over a height map of `heights` with `resolution` samples on a square of
/// `size` meters centered on the origin.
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
    trace(
        Land::new(heights, resolution, size),
        point,
        to_light,
        steps,
        intensity,
    )
    .light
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

    /// Hills and ridges of several sizes on a square of 1,800 meters, with 256 samples a side.
    fn hills() -> Vec<f32> {
        let n = 256usize;
        let mut out = Vec::with_capacity(n * n);
        for row in 0..n {
            let z = (row as f32 / 255.0 - 0.5) * 1800.0;
            for col in 0..n {
                let x = (col as f32 / 255.0 - 0.5) * 1800.0;
                let ridge = |along: f32, long: f32, high: f32| {
                    high * (0.5 + 0.5 * (along * std::f32::consts::TAU / long).cos())
                };
                let bend = 60.0 * (z / 210.0).sin();
                out.push(
                    ridge(x + bend, 620.0, 150.0) * ridge(z - 0.4 * x, 850.0, 1.0)
                        + ridge(0.6 * x + z, 290.0, 60.0) * ridge(x - bend, 410.0, 1.0)
                        + ridge(x - 0.7 * z, 130.0, 30.0) * ridge(z + bend, 370.0, 1.0)
                        + ridge(0.3 * x - z, 57.0, 9.0),
                );
            }
        }
        out
    }

    /// The light at a point of [`hills`] from samples of the ray every 3 meters.
    fn reference(land: Land, point: [f32; 3], sun: [f32; 3]) -> f32 {
        let start = [
            point[0],
            point[1].max(land.at(point[0], point[2])) + BIAS,
            point[2],
        ];
        let mut clearance = 1.0e9f32;
        let mut distance = 3.0;
        loop {
            let p = [0, 1, 2].map(|axis| start[axis] + sun[axis] * distance);
            if p[1] > land.highest + BIAS || p[0].abs() > 900.0 || p[2].abs() > 900.0 {
                return smoothstep(0.0, BIAS, clearance);
            }
            clearance = clearance.min(p[1] - land.at(p[0], p[2]));
            distance += 3.0;
        }
    }

    #[test]
    fn each_preset_misses_little_of_the_shade_that_fine_steps_find() {
        // For each preset's steps, the most of the shade that may stay lit.
        const MOST: [(u32, f32); 4] = [(16, 0.04), (20, 0.03), (24, 0.025), (32, 0.022)];
        let heights = hills();
        let land = Land::new(&heights, 256, 1800.0);
        let (mut shaded, mut open) = (0, 0);
        let (mut lit, mut dark) = ([0; 4], [0; 4]);
        for height in [4.0f32, 8.0, 14.0, 22.0] {
            for bearing in [15.0f32, 80.0, 200.0] {
                let (high, turn) = (height.to_radians(), bearing.to_radians());
                let sun = [high.cos() * turn.cos(), high.sin(), high.cos() * turn.sin()];
                for spot in 0..36 * 36 {
                    let point = [
                        ((spot % 36) as f32 + 0.37) * 50.0 - 900.0,
                        0.0,
                        ((spot / 36) as f32 + 0.61) * 50.0 - 900.0,
                    ];
                    let shade = reference(land, point, sun) < 0.5;
                    shaded += u32::from(shade);
                    open += u32::from(!shade);
                    for (k, (steps, _)) in MOST.into_iter().enumerate() {
                        let light = trace(land, point, sun, steps, 1.0).light;
                        lit[k] += u32::from(shade && light > 0.5);
                        dark[k] += u32::from(!shade && light < 0.5);
                    }
                }
            }
        }
        assert!(
            shaded > open / 5,
            "{shaded} spots in the shade, {open} in the sun"
        );
        for (k, (steps, most)) in MOST.into_iter().enumerate() {
            let missed = lit[k] as f32 / shaded as f32;
            assert!(
                missed <= most,
                "{steps} steps leave {missed} of the shade lit"
            );
            let wrong = dark[k] as f32 / open as f32;
            assert!(
                wrong <= 0.002,
                "{steps} steps shade {wrong} of the sunlit ground"
            );
        }
    }

    #[test]
    fn a_ray_never_reads_more_often_than_its_steps_and_the_ground_under_it() {
        let heights = hills();
        let land = Land::new(&heights, 256, 1800.0);
        for steps in [16, 20, 24, 32] {
            for turn in 0..90 {
                let angle = turn as f32 * 0.0698;
                let sun = unit([angle.cos(), 0.02 + turn as f32 * 0.004, angle.sin()]);
                let point = [angle.sin() * 1200.0, 0.0, angle.cos() * 1200.0];
                let ray = trace(land, point, sun, steps, 1.0);
                assert!(ray.reads <= steps + 1, "{steps}: {} reads", ray.reads);
            }
        }
    }

    /// The text of a function of the shader, without its comments and its line breaks.
    fn shader_text(name: &str) -> String {
        let shader = include_str!("../../null3d-shaders/wgsl/lib/land_shadow.wgsl");
        let at = shader
            .find(&format!("fn {name}("))
            .unwrap_or_else(|| panic!("no {name}"));
        let end = at + shader[at..].find("\n}").expect("the end of the function");
        shader[at..end]
            .lines()
            .flat_map(|line| line.split("//").next().unwrap_or("").split_whitespace())
            .collect::<Vec<_>>()
            .join(" ")
    }

    /// The whole of both functions, since a fault in any line of them gives other shade than the copy
    /// that the other tests measure.
    #[test]
    fn the_shader_traces_as_the_copy_does() {
        assert_eq!(
            shader_text("land_shadow_height"),
            "fn land_shadow_height(land: SunLand, xz: vec2f) -> f32 { let last = \
             land.area.z; let at = clamp((xz / land.area.x + vec2f(0.5)) * last, \
             vec2f(0.0), vec2f(last)); let width = f32(textureDimensions(light_tables).x); \
             let uv = (at + vec2f(0.5)) / width; return textureSampleLevel(light_tables, \
             environment_sampler, uv, 3, 0.0).x;"
        );
        assert_eq!(
            shader_text("land_shadow_visible"),
            "fn land_shadow_visible(land: SunLand, relative: vec3f, to_light: vec3f) -> \
             f32 { if land.camera.w <= 0.0 || to_light.y <= 0.0 { return 1.0; } let world \
             = relative + land.camera.xyz; let half = land.area.y; let bias = \
             land.trace.w; let run = select(to_light.xz, vec2f(1.0e-6), abs(to_light.xz) < \
             vec2f(1.0e-6)); let to_near = (-sign(run) * half - world.xz) / run; let \
             to_far = (sign(run) * half - world.xz) / run; let enter = max(max(to_near.x, \
             to_near.y), 0.0); let ground = select(0.0, land_shadow_height(land, \
             world.xz), all(abs(world.xz) <= vec2f(half))); let start = vec3f(world.x, \
             max(world.y, ground) + bias, world.z); let leave = min(min(to_far.x, \
             to_far.y), (land.area.w + bias - start.y) / to_light.y); if enter >= leave { \
             return 1.0; } let spacing = land.trace.x; let count = u32(land.trace.z); var \
             clearance = 1.0e9; var distance = enter + min(spacing, (leave - enter) * \
             0.5); for (var k = 1u; k <= count; k++) { let p = start + to_light * \
             distance; let above = p.y - land_shadow_height(land, p.xz); clearance = \
             min(clearance, above); if above <= 0.0 || k == count { break; } distance += \
             max(max(above * land.trace.y, spacing), (leave - distance) / f32(count - k)); \
             if distance > leave { break; } } return 1.0 - land.camera.w * (1.0 - \
             smoothstep(0.0, bias, clearance));"
        );
    }

    /// A ray that rises slowly gains little height for each step, so steps of its height alone, or of
    /// one sample's spacing, would end long before a far ridge. An even share of what is left takes
    /// them there.
    #[test]
    fn a_low_ray_reaches_a_ridge_far_beyond_its_steps_of_one_spacing() {
        let n = RESOLUTION as usize;
        let span = SIZE / (RESOLUTION as f32 - 1.0);
        let ridge: Vec<f32> = (0..n * n)
            .map(|at| {
                let z = (at / n) as f32 * span - SIZE * 0.5;
                120.0 * (-((z - 200.0) / 90.0).powi(2)).exp()
            })
            .collect();
        let (point, sun) = ([0.0, 0.0, -450.0], unit([0.0, 0.05, 1.0]));
        for count in [20, 24, 32] {
            assert!(count as f32 * span < 0.5 * 650.0);
            assert!(
                visible(&ridge, RESOLUTION, SIZE, point, sun, count, 1.0) < 0.05,
                "{count}"
            );
        }
    }

    /// A ray that grazes a slope stays near it, and the ground says nothing new within one sample's
    /// spacing. So no step is shorter, and such a ray ends in fewer reads than it may take.
    #[test]
    fn a_ray_along_a_slope_steps_by_one_spacing_at_least() {
        let n = RESOLUTION as usize;
        let span = SIZE / (RESOLUTION as f32 - 1.0);
        let slope: Vec<f32> = (0..n * n)
            .map(|at| 0.3 * ((at / n) as f32 * span - SIZE * 0.5).clamp(0.0, 100.0))
            .collect();
        let land = Land::new(&slope, RESOLUTION, SIZE);
        let ray = trace(land, [0.0; 3], unit([0.0, 0.3, 1.0]), 32, 1.0);
        let most = (100.0 / span).ceil() as u32 + 3;
        assert!(most < 32 && ray.reads <= most, "{} reads", ray.reads);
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
        assert_eq!(uniform.trace, [SIZE / 128.0, PACE, 24.0, BIAS]);
        assert_eq!(bytes_of(&uniform).len(), 48);
        // No steps turn the shadows off and keep the map.
        shadow.set_steps(0);
        assert_eq!(shadow.uniform([10.0, 20.0, 30.0]), SunLand::default());
        shadow.set_steps(24);
        assert_eq!(shadow.uniform([10.0, 20.0, 30.0]), uniform);
        shadow.set(None, 0.0);
        assert_eq!(shadow.uniform([1.0, 2.0, 3.0]), SunLand::default());
    }
}
