//! The scene's light probe grid (D-146): a grid of irradiance probes, each holding L1 spherical
//! harmonics of the light that reaches its point, in one RGBA16F 3D texture of the texture store.
//! Three sub-volumes along z hold a probe's four RGB coefficients, each with one padding slice at
//! either end, so hardware trilinear filtering never blends across sub-volumes.
//!
//! The grid is a value of the frame uniform, not a build of the shaders: the frame's group always
//! binds a 3D texture, a blank one of one texel while the scene has no grid, and the uniform says
//! whether to read it. So setting a grid builds no pipeline.

use std::f32::consts::FRAC_1_PI;

use null3d_core::handle::Handle;
use null3d_gpu::drawlist::{DrawList, Op, format, resource_kind, texture_usage, view};

use crate::environment::EnvironmentUniform;
use crate::frame::RecordError;

/// The frame group's binding of the grid's 3D texture, which the shadow settings' merge freed.
pub(crate) const MAP_BINDING: u32 = 10;
/// Words of the frame group's entry for the grid's texture.
pub(crate) const ENTRY_WORDS: usize = 5;

/// The scene's light probe grid as the sketch sets it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ProbeGrid {
    /// The 3D texture of the probes' coefficients, in the texture store.
    pub texture: Handle,
    /// The grid's corner of least x, y and z.
    pub origin: [f32; 3],
    /// The spacing between probes along each axis.
    pub spacing: [f32; 3],
    /// The probes along each axis.
    pub counts: [u32; 3],
    /// The factor of the grid's light on every surface. 0 lights nothing from the grid, and the
    /// grid still takes the share of the environment's light that `environment_weight` names.
    pub intensity: f32,
    /// The share of the environment's diffuse light that the grid takes over.
    pub environment_weight: f32,
    /// Whether the probes' coefficients hold the light that their surroundings send back under a
    /// white sky, which the frame's sky and sun then color ([`LiveLight`]), or the light itself.
    pub live_bounce: bool,
    /// The factor of the light that a live grid's bake took from lamps and glowing surfaces, beside
    /// `intensity`. A plain grid holds that light among its other light, and takes no such factor.
    pub lamp_intensity: f32,
    /// Whether the probes hold the light of more than one bounce, so the shaders do not brighten
    /// pale corners a second time.
    pub later_bounces: bool,
    /// Whether any probe sees the sky. Past the probes of such a grid, its light fades out over
    /// about one spacing and the environment lights the surfaces alone. The edge probes of any other grid
    /// light all that lies beyond, so no sky enters a closed room.
    pub sees_sky: bool,
}

/// The frame's own light, which colors the bounce of a grid that a white sky lit in its bake. Every
/// color takes the frame's exposure.
#[derive(Clone, Copy, Debug)]
pub(crate) struct LiveLight<'a> {
    /// The environment as the frame draws it.
    pub environment: &'a EnvironmentUniform,
    /// The direction in which each directional light travels, and its color. A shade over the
    /// whole scene, such as a cloud's, dims a light's color here.
    pub suns: &'a [([f32; 4], [f32; 4])],
}

impl LiveLight<'_> {
    /// The factor of a white-sky bounce, by the normal of the surface that takes it: a color, and
    /// what each unit of the normal's x and z adds to it.
    ///
    /// Under a white sky, a surface sends back its color times the share of the sky that it sees.
    /// The live sky multiplies that by the radiance of its light on level ground. Over every place
    /// that a sun of one strength can take, the light that it gives a surface averages to its
    /// irradiance over pi times that same share. So the sun's factor is the sine of its height over
    /// pi, with no constant to fit. A shaded wall that faces away from the sun looks at sunlit
    /// walls, and one that faces the sun looks at the shaded backs of what hides it, so the sun's
    /// part grows and falls with the level part of its direction along the normal. A sun under the
    /// horizon gives nothing.
    fn bounce(&self) -> [[f32; 3]; 3] {
        let sky = self.environment.irradiance_up();
        let mut factor = [sky.map(|c| c * FRAC_1_PI), [0.0; 3], [0.0; 3]];
        for (travel, color) in self.suns {
            let height = (-travel[1]).clamp(0.0, 1.0);
            for c in 0..3 {
                let light = color[c] * height * FRAC_1_PI;
                factor[0][c] += light;
                factor[1][c] += light * travel[0];
                factor[2][c] += light * travel[2];
            }
        }
        factor
    }
}

/// The grid's part of the frame uniform, laid out as the shaders' `ProbeGrid`.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ProbeGridUniform {
    /// The grid's corner, then 0 with no grid, 1 for a grid of baked light and 2 for a live bounce.
    /// A grid that holds later bounces adds 2 to either.
    pub origin: [f32; 4],
    /// The inverse of the spacing along each axis, or 0 for an axis one probe deep. A shader scales
    /// places by it, and puts 1 in its place where it divides, so the 0 is safe. Then 1 for a grid
    /// whose light fades out past its box, and 0 for one whose edge probes light on.
    pub inverse_spacing: [f32; 4],
    pub counts: [f32; 4],
    /// The factor of the probes' bounce, and the share of the environment's diffuse light that the
    /// grid takes over.
    pub bounce: [f32; 4],
    /// What each unit of a surface normal's x adds to the bounce's factor, and the factor of the
    /// sky's light.
    pub bounce_x: [f32; 4],
    /// What each unit of a surface normal's z adds to the bounce's factor, and the factor of a
    /// live grid's fixed lamp and emissive bounce.
    pub bounce_z: [f32; 4],
}

impl ProbeGrid {
    /// The uniform values for a frame whose exposure is `exposure` and whose own light is `live`.
    /// The shaders add the grid's light to exposed color, as every light's, so the baked light
    /// takes the exposure. The frame's own light holds it already.
    pub(crate) fn uniform(&self, exposure: f32, live: &LiveLight) -> ProbeGridUniform {
        let baked = [[exposure; 3], [0.0; 3], [0.0; 3]];
        let factor = if self.live_bounce {
            live.bounce()
        } else {
            baked
        };
        let row = |k: usize, last: f32| {
            let [r, g, b] = factor[k].map(|c| c * self.intensity);
            [r, g, b, last]
        };
        let mut origin = [0.0; 4];
        origin[..3].copy_from_slice(&self.origin);
        origin[3] = if self.live_bounce { 2.0 } else { 1.0 };
        if self.later_bounces {
            origin[3] += 2.0;
        }
        let mut inverse_spacing = [0.0; 4];
        for (out, spacing) in inverse_spacing.iter_mut().zip(self.spacing) {
            *out = if spacing > 0.0 { 1.0 / spacing } else { 0.0 };
        }
        inverse_spacing[3] = f32::from(u8::from(self.sees_sky));
        ProbeGridUniform {
            origin,
            inverse_spacing,
            counts: [
                self.counts[0] as f32,
                self.counts[1] as f32,
                self.counts[2] as f32,
                (self.counts[2] + 2) as f32,
            ],
            bounce: row(0, self.environment_weight),
            bounce_x: row(1, self.intensity),
            bounce_z: row(
                2,
                if self.live_bounce {
                    exposure * self.intensity * self.lamp_intensity
                } else {
                    0.0
                },
            ),
        }
    }
}

/// Records the creation of the blank 3D texture of one black texel, which the frame's groups bind
/// while the scene has no grid. The grid reads it with the environment's sampler.
pub(crate) fn create_objects(list: &mut DrawList, blank: u32) -> Result<(), RecordError> {
    list.push(
        Op::CreateTexture,
        &[
            blank,
            1,
            1,
            1,
            format::RGBA16_FLOAT,
            texture_usage::TEXTURE_BINDING,
            1,
            1,
            view::D3,
        ],
    )?;
    Ok(())
}

/// The frame group's entry that binds 3D texture `map`.
pub(crate) fn entries(map: u32) -> [u32; ENTRY_WORDS] {
    [MAP_BINDING, resource_kind::TEXTURE, map, 0, 0]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::environment::Environment;

    /// The factor of a surface with unit normal `n`, as the shader adds it up.
    fn factor(live: &LiveLight, n: [f32; 3]) -> [f32; 3] {
        let [base, x, z] = live.bounce();
        std::array::from_fn(|c| base[c] + x[c] * n[0] + z[c] * n[2])
    }

    fn sky(radiance: f32, intensity: f32) -> EnvironmentUniform {
        let mut sh = [[0.0; 3]; 9];
        // A sky of one radiance everywhere has only the constant term, 4 pi times 0.282095.
        sh[0] = [radiance * 3.544_908; 3];
        Environment {
            texture: Handle::NONE,
            intensity,
            rotation: [0.3, 1.0, 0.0],
            sh,
        }
        .uniform(1, 2.0)
    }

    #[test]
    fn an_even_sky_colors_the_white_sky_bounce_by_its_own_radiance() {
        let environment = sky(0.5, 3.0);
        let live = LiveLight {
            environment: &environment,
            suns: &[],
        };
        // The radiance, times the environment's intensity and the frame's exposure.
        for c in factor(&live, [1.0, 0.0, 0.0]) {
            assert!((c - 0.5 * 3.0 * 2.0).abs() < 1e-3, "{c}");
        }
    }

    #[test]
    fn a_turned_sky_lights_level_ground_from_the_side_that_the_turn_puts_on_top() {
        // The map's light comes from its +z side, which the turn about x puts overhead or below.
        let mut sh = [[0.0; 3]; 9];
        sh[0] = [1.0; 3];
        sh[2] = [0.5; 3];
        let up = |turn: f32| {
            Environment {
                texture: Handle::NONE,
                intensity: 1.0,
                rotation: [turn, 0.0, 0.0],
                sh,
            }
            .uniform(1, 1.0)
            .irradiance_up()[0]
        };
        let quarter = std::f32::consts::FRAC_PI_2;
        assert!((up(-quarter) - (0.886227 + 0.511664)).abs() < 1e-4);
        assert!((up(quarter) - (0.886227 - 0.511664)).abs() < 1e-4);
    }

    #[test]
    fn a_sun_gives_the_white_sky_bounce_on_average_over_its_places() {
        // The bounce of a sun, over every place in the sky and a surface of any facing, averages to
        // the light of a sky with the same irradiance on level ground.
        let environment = EnvironmentUniform::default();
        let (mut sum, mut level) = (0.0f64, 0.0f64);
        for i in 0..400 {
            let height = (i as f32 + 0.5) / 400.0;
            for j in 0..16 {
                let turn = j as f32 * std::f32::consts::TAU / 16.0;
                let across = (1.0 - height * height).sqrt();
                let travel = [across * turn.cos(), -height, across * turn.sin(), 0.0];
                let suns = [(travel, [1.0, 1.0, 1.0, 0.0])];
                let live = LiveLight {
                    environment: &environment,
                    suns: &suns,
                };
                sum += f64::from(factor(&live, [0.6, 0.0, 0.8])[0]);
                level += f64::from(height * FRAC_1_PI);
            }
        }
        assert!((sum / level - 1.0).abs() < 1e-3, "{}", sum / level);
    }

    #[test]
    fn a_low_sun_lights_the_wall_across_from_the_sunlit_one_and_a_set_sun_lights_nothing() {
        let environment = EnvironmentUniform::default();
        let light = |travel: [f32; 4], normal| {
            let suns = [(travel, [1.0, 1.0, 1.0, 0.0])];
            let live = LiveLight {
                environment: &environment,
                suns: &suns,
            };
            factor(&live, normal)[0]
        };
        let low = [0.98, -0.2, 0.0, 0.0];
        let across = light(low, [1.0, 0.0, 0.0]);
        let beside = light(low, [-1.0, 0.0, 0.0]);
        assert!(across > 50.0 * beside && beside >= 0.0, "{across} {beside}");
        assert_eq!(light([0.98, 0.2, 0.0, 0.0], [1.0, 0.0, 0.0]), 0.0);
    }
}
