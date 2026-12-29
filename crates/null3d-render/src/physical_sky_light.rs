//! The physical sky's light on the CPU: the model of the shaders' `null3d::sky_scattering`, with
//! coarser tables, for what the core works out itself (D-143):
//!
//! - the light of the sun and the moon at the camera, and the multiple scattering there, which
//!   the aerial perspective's values of each frame take ([`crate::physical_sky::AerialUniform`]);
//! - the nine spherical harmonics coefficients of the sky's diffuse light, for a sky map;
//! - the sky's mean light, which matches the analytic sky's brightness to it on the Low preset.
//!
//! The model keeps its two tables in boxes that it makes once, and works them out again in place
//! when the air changes, so frames allocate nothing.

use crate::background::Sky;
use crate::cloud_layers::{EXTINCTION_PER_DENSITY, FARTHEST, FlatClouds};
use crate::physical_sky::{Air, Atmosphere, BOTTOM_RADIUS, TOP_RADIUS, unit};
use crate::sky_light::{Sh, Vec3, cloud_fbm, cloud_heights, cloud_noise, project, project_coarse};

const PI: f32 = std::f32::consts::PI;

#[cfg(test)]
thread_local! {
    /// The sky-color coefficient marches on this thread, so a test can see a frame skip them.
    static SKY_COEFF_MARCHES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
pub(crate) fn sky_coeff_marches() -> usize {
    SKY_COEFF_MARCHES.with(|count| count.get())
}

/// The CPU tables' sizes: angles by heights.
const TRANSMITTANCE: (usize, usize) = (64, 16);
const MULTISCATTER: (usize, usize) = (16, 16);
/// The steps of the transmittance table's march, and of each direction of the multiple
/// scattering table's.
const TRANSMITTANCE_STEPS: usize = 30;
const MULTISCATTER_STEPS: usize = 12;
/// The directions a side of the multiple scattering table's sum.
const MULTISCATTER_SIDE: usize = 4;
/// The steps of the march along each direction of the sky.
const SKY_STEPS: usize = 16;

fn add(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

fn mul(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] * b[0], a[1] * b[1], a[2] * b[2]]
}

fn scale(a: Vec3, s: f32) -> Vec3 {
    [a[0] * s, a[1] * s, a[2] * s]
}

fn dot(a: Vec3, b: Vec3) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Rayleigh's phase function.
fn rayleigh_phase(cos_theta: f32) -> f32 {
    3.0 / (16.0 * PI) * (1.0 + cos_theta * cos_theta)
}

/// The Cornette-Shanks phase function of Mie scattering.
fn mie_phase(cos_theta: f32, g: f32) -> f32 {
    let g2 = g * g;
    let base = (1.0 + g2 - 2.0 * g * cos_theta).max(1e-4);
    3.0 / (8.0 * PI) * (1.0 - g2) * (1.0 + cos_theta * cos_theta)
        / ((2.0 + g2) * base * base.sqrt())
}

/// The air at one height: Rayleigh's and Mie's scattering, and the extinction.
struct Medium {
    rayleigh: Vec3,
    mie: f32,
    extinction: Vec3,
}

fn medium_at(air: &Air, height: f32) -> Medium {
    let h = height.max(0.0);
    let rayleigh_density = (air.rayleigh[3] * h).exp();
    let mie_density = (air.mie[2] * h).exp();
    let ozone_density = (1.0 - (h - 25.0).abs() / 15.0).max(0.0);
    let rayleigh =
        [air.rayleigh[0], air.rayleigh[1], air.rayleigh[2]].map(|c| c * rayleigh_density);
    let extinction = std::array::from_fn(|c| {
        rayleigh[c] + air.mie[1] * mie_density + air.ozone[c] * ozone_density
    });
    Medium {
        rayleigh,
        mie: air.mie[0] * mie_density,
        extinction,
    }
}

/// The distance along the unit ray from `origin` to the sphere of `radius`: the far hit from
/// inside, or 0 for none.
fn to_sphere(origin: Vec3, direction: Vec3, radius: f32) -> f32 {
    let b = dot(origin, direction);
    let c = dot(origin, origin) - radius * radius;
    let discriminant = b * b - c;
    if discriminant < 0.0 {
        return 0.0;
    }
    (-b + discriminant.sqrt()).max(0.0)
}

/// The distance to the ground along the ray, or none where it misses.
fn to_ground(origin: Vec3, direction: Vec3) -> Option<f32> {
    let b = dot(origin, direction);
    let c = dot(origin, origin) - BOTTOM_RADIUS * BOTTOM_RADIUS;
    let discriminant = b * b - c;
    (discriminant >= 0.0 && b <= 0.0).then(|| (-b - discriminant.sqrt()).max(0.0))
}

/// The ground hit, the ray's length and the number of sky-march steps that the shaders' sky view
/// table takes along it: fewer along a short ray, up to 30 along a long one.
fn sky_steps(origin: Vec3, direction: Vec3) -> (Option<f32>, f32, usize) {
    let ground = to_ground(origin, direction);
    let span = ground.unwrap_or_else(|| to_sphere(origin, direction, TOP_RADIUS));
    let steps = ((12.0 + 18.0 * (span / 150.0).clamp(0.0, 1.0)).floor() as usize).max(1);
    (ground, span, steps)
}

/// Bruneton's mapping of a height `r` from the center and the cosine `mu` of an angle from
/// straight up onto 0 to 1 each way, as the shaders' transmittance table maps them.
fn transmittance_coords(r: f32, mu: f32) -> (f32, f32) {
    let h = (TOP_RADIUS * TOP_RADIUS - BOTTOM_RADIUS * BOTTOM_RADIUS).sqrt();
    let rho = (r * r - BOTTOM_RADIUS * BOTTOM_RADIUS).max(0.0).sqrt();
    let discriminant = r * r * (mu * mu - 1.0) + TOP_RADIUS * TOP_RADIUS;
    let d = (-r * mu + discriminant.max(0.0).sqrt()).max(0.0);
    let d_min = TOP_RADIUS - r;
    let d_max = rho + h;
    (
        ((d - d_min) / (d_max - d_min).max(1e-6)).clamp(0.0, 1.0),
        (rho / h).clamp(0.0, 1.0),
    )
}

/// The height and angle that `transmittance_coords` maps to `(x_mu, x_r)`.
fn transmittance_point(x_mu: f32, x_r: f32) -> (f32, f32) {
    let h = (TOP_RADIUS * TOP_RADIUS - BOTTOM_RADIUS * BOTTOM_RADIUS).sqrt();
    let rho = h * x_r;
    let r = (rho * rho + BOTTOM_RADIUS * BOTTOM_RADIUS).sqrt();
    let d_min = TOP_RADIUS - r;
    let d_max = rho + h;
    let d = d_min + x_mu * (d_max - d_min);
    let mu = if d == 0.0 {
        1.0
    } else {
        (h * h - rho * rho - d * d) / (2.0 * r * d)
    };
    (r, mu.clamp(-1.0, 1.0))
}

/// A table of colors, read with a linear filter at coordinates from 0 to 1 that reach the
/// centers of its edge texels.
fn sample<const N: usize>(
    table: &[Vec3; N],
    (columns, rows): (usize, usize),
    x: f32,
    y: f32,
) -> Vec3 {
    let fx = x.clamp(0.0, 1.0) * (columns - 1) as f32;
    let fy = y.clamp(0.0, 1.0) * (rows - 1) as f32;
    let (x0, y0) = (fx.floor() as usize, fy.floor() as usize);
    let (x1, y1) = ((x0 + 1).min(columns - 1), (y0 + 1).min(rows - 1));
    let (tx, ty) = (fx - x0 as f32, fy - y0 as f32);
    let at = |x: usize, y: usize| table[y * columns + x];
    let top = add(scale(at(x0, y0), 1.0 - tx), scale(at(x1, y0), tx));
    let bottom = add(scale(at(x0, y1), 1.0 - tx), scale(at(x1, y1), tx));
    add(scale(top, 1.0 - ty), scale(bottom, ty))
}

const TRANSMITTANCE_TEXELS: usize = TRANSMITTANCE.0 * TRANSMITTANCE.1;
const MULTISCATTER_TEXELS: usize = MULTISCATTER.0 * MULTISCATTER.1;

/// The air's model on the CPU, with its tables for one air.
#[derive(Debug)]
pub struct AirModel {
    air: Air,
    transmittance: Box<[Vec3; TRANSMITTANCE_TEXELS]>,
    multiscatter: Box<[Vec3; MULTISCATTER_TEXELS]>,
}

impl AirModel {
    /// The model of `air`, with its tables worked out.
    pub fn new(air: Air) -> Self {
        let mut model = Self {
            air,
            transmittance: Box::new([[0.0; 3]; TRANSMITTANCE_TEXELS]),
            multiscatter: Box::new([[0.0; 3]; MULTISCATTER_TEXELS]),
        };
        model.work_out();
        model
    }

    /// Takes `air`, working the tables out again in place when it changed.
    pub fn set_air(&mut self, air: Air) {
        if self.air != air {
            self.air = air;
            self.work_out();
        }
    }

    fn work_out(&mut self) {
        let (columns, rows) = TRANSMITTANCE;
        for row in 0..rows {
            for column in 0..columns {
                let x_mu = column as f32 / (columns - 1) as f32;
                let x_r = row as f32 / (rows - 1) as f32;
                let (r, mu) = transmittance_point(x_mu, x_r);
                self.transmittance[row * columns + column] = self.march_transmittance(r, mu);
            }
        }
        let (columns, rows) = MULTISCATTER;
        for row in 0..rows {
            for column in 0..columns {
                let mu = column as f32 / (columns - 1) as f32 * 2.0 - 1.0;
                let r =
                    BOTTOM_RADIUS + row as f32 / (rows - 1) as f32 * (TOP_RADIUS - BOTTOM_RADIUS);
                self.multiscatter[row * columns + column] = self.march_multiscatter(r, mu);
            }
        }
    }

    fn march_transmittance(&self, r: f32, mu: f32) -> Vec3 {
        let origin = [0.0, r, 0.0];
        let direction = [(1.0 - mu * mu).max(0.0).sqrt(), mu, 0.0];
        // To the top of the air: the table's angles stop at the horizon, and the planet's shadow
        // is apart.
        let span = to_sphere(origin, direction, TOP_RADIUS);
        let dt = span / TRANSMITTANCE_STEPS as f32;
        let mut depth = [0.0; 3];
        for i in 0..TRANSMITTANCE_STEPS {
            let p = scale(direction, (i as f32 + 0.5) * dt);
            let height = dot(add(origin, p), add(origin, p)).sqrt() - BOTTOM_RADIUS;
            depth = add(depth, scale(medium_at(&self.air, height).extinction, dt));
        }
        depth.map(|d| (-d).exp())
    }

    fn march_multiscatter(&self, r: f32, mu: f32) -> Vec3 {
        let origin = [0.0, r.max(BOTTOM_RADIUS + 0.01), 0.0];
        let sun = [(1.0 - mu * mu).max(0.0).sqrt(), mu, 0.0];
        let isotropic = 1.0 / (4.0 * PI);
        let mut light = [0.0; 3];
        let mut scattered = [0.0; 3];
        let side = MULTISCATTER_SIDE;
        for j in 0..side {
            for k in 0..side {
                let theta = 2.0 * PI * (j as f32 + 0.5) / side as f32;
                let cos_phi = 1.0 - 2.0 * (k as f32 + 0.5) / side as f32;
                let sin_phi = (1.0 - cos_phi * cos_phi).max(0.0).sqrt();
                let direction = [theta.cos() * sin_phi, cos_phi, theta.sin() * sin_phi];
                let ground = to_ground(origin, direction);
                let span = ground.unwrap_or_else(|| to_sphere(origin, direction, TOP_RADIUS));
                let dt = span / MULTISCATTER_STEPS as f32;
                let mut through = [1.0; 3];
                for i in 0..MULTISCATTER_STEPS {
                    let p = add(origin, scale(direction, (i as f32 + 0.3) * dt));
                    let pr = dot(p, p).sqrt();
                    let m = medium_at(&self.air, pr - BOTTOM_RADIUS);
                    let scattering = add(m.rayleigh, [m.mie; 3]);
                    let step: Vec3 = m.extinction.map(|e| (-e * dt).exp());
                    let share: Vec3 =
                        std::array::from_fn(|c| (1.0 - step[c]) / m.extinction[c].max(1e-9));
                    let lit = self.light_at(pr, dot(scale(p, 1.0 / pr), sun), 1.0);
                    let source = scale(mul(lit, scattering), isotropic);
                    light = add(light, mul(mul(through, source), share));
                    scattered = add(scattered, mul(mul(through, scattering), share));
                    through = mul(through, step);
                }
                if let Some(t) = ground {
                    let p = add(origin, scale(direction, t));
                    let pr = dot(p, p).sqrt();
                    let n_dot_l = (dot(p, sun) / pr).max(0.0);
                    let albedo = self.air.ground[0];
                    let lit = self.light_at(pr, dot(scale(p, 1.0 / pr), sun), 1.0);
                    light = add(light, scale(mul(through, lit), n_dot_l * albedo / PI));
                }
            }
        }
        let weight = 4.0 * PI / (side * side) as f32 * isotropic;
        std::array::from_fn(|c| light[c] * weight / (1.0 - scattered[c] * weight).max(1e-3))
    }

    /// The transmittance from `r` from the center toward `mu` to the top of the air.
    pub fn transmittance(&self, r: f32, mu: f32) -> Vec3 {
        let (x, y) = transmittance_coords(r, mu);
        sample(&self.transmittance, TRANSMITTANCE, x, y)
    }

    /// The light at `r` from the center of a light at `mu` of `light` above the air, none in the
    /// planet's shadow, which softens over about the sun's width at the horizon, as the shaders'.
    pub fn light_at(&self, r: f32, mu: f32, light: f32) -> Vec3 {
        let ratio = BOTTOM_RADIUS / r;
        let horizon = -(1.0 - ratio * ratio).max(0.0).sqrt();
        let lit = smoothstep(horizon - 0.004, horizon + 0.004, mu);
        scale(self.transmittance(r, mu), light * lit)
    }

    /// The light that scatters more than once toward a point at `r` from the center, per unit of
    /// scattering and of the light above the air, with the light at `mu`.
    pub fn multiscatter(&self, r: f32, mu: f32) -> Vec3 {
        let x = mu * 0.5 + 0.5;
        let y = (r - BOTTOM_RADIUS) / (TOP_RADIUS - BOTTOM_RADIUS);
        sample(&self.multiscatter, MULTISCATTER, x, y)
    }

    /// The sky's light in the unit direction `d` seen from `r` from the center, from the sun and
    /// the moon of `atmosphere`, without the discs, the stars and the clouds.
    pub fn sky(&self, atmosphere: &Atmosphere, r: f32, d: Vec3) -> Vec3 {
        self.sky_march(atmosphere, r, d, SKY_STEPS)
    }

    /// The sky's light in the unit direction `d`, with the number of steps that the shaders' sky
    /// view table takes: fewer along a short ray, up to 30 along a long one. The fog's direction
    /// colors read this, so they match the sky the shaders draw.
    pub fn sky_line(&self, atmosphere: &Atmosphere, r: f32, d: Vec3) -> Vec3 {
        let (_, _, steps) = sky_steps([0.0, r, 0.0], d);
        self.sky_march(atmosphere, r, d, steps)
    }

    /// The fog's sky-color coefficients for the view ray at height `up` (the sine of its
    /// elevation): the integrals of the sun's and the moon's Rayleigh and Mie scattering along the
    /// ray, and of the multiple scattering and the ground's light. The sky's light toward any
    /// direction at that elevation is each Rayleigh coefficient times Rayleigh's phase toward its
    /// light, each Mie coefficient times Mie's phase, plus the last. The coefficients are marched
    /// along the vertical plane through the sun, or through the moon while the sun's light does not
    /// reach the camera.
    pub fn sky_coeffs(&self, atmosphere: &Atmosphere, r: f32, up: f32) -> [[f32; 3]; 5] {
        let lights = [
            (atmosphere.sun(), atmosphere.sun_intensity),
            (atmosphere.moon(), atmosphere.moon_intensity),
        ];
        let sun_reach = self.light_at(r, lights[0].0[1], lights[0].1);
        let sun_lit = sun_reach[0] + sun_reach[1] + sun_reach[2] > 0.0;
        let main = if sun_lit { lights[0].0 } else { lights[1].0 };
        let reach = (main[0] * main[0] + main[2] * main[2]).sqrt();
        let heading = if reach > 1e-6 {
            [main[0] / reach, main[2] / reach]
        } else {
            [1.0, 0.0]
        };
        self.sky_coeffs_along(atmosphere, r, up, heading)
    }

    /// The luminance that the haze over near things may have in a fog that takes the sky's color: the
    /// mean light of the sky above the horizon, seen from the height `r`, with each light's
    /// scattering spread evenly over all directions. The rows are [`HOLD_ROWS`] of
    /// [`sky_coeffs`](Self::sky_coeffs), and the light is about 0.6 to 1.15 times the mean
    /// of the whole sphere.
    ///
    /// At a low sun the light along the horizon is up to 12 times that mean. A thin fog of that light
    /// lies over the whole view and hides what stands in the shade, while the exposure follows the mean.
    pub fn haze_limit(rows: [&[[f32; 3]; 5]; 3]) -> f32 {
        const EVEN: f32 = 0.25 / PI;
        let light = rows.map(|terms| {
            luminance(std::array::from_fn(|c| {
                (terms[0][c] + terms[1][c] + terms[2][c] + terms[3][c]) * EVEN + terms[4][c]
            }))
        });
        light
            .iter()
            .zip([0.2, 0.4, 0.4])
            .map(|(row, share)| row * share)
            .sum()
    }

    /// One color of the haze over the land, for a fog that takes the sky's color where the shaders
    /// cannot take it by direction: the clear sky's light two degrees over the horizon, from the
    /// ground, as the mean of four directions between the sun, the sides and the sky across from
    /// it. None of them looks at the sun, whose own glow would whiten the whole fog. One color lies
    /// over near and far things alike, so it holds to [`haze_limit`](Self::haze_limit).
    pub fn haze(&self, atmosphere: &Atmosphere) -> Vec3 {
        const UP: f32 = 0.034_899_5;
        let r = BOTTOM_RADIUS + atmosphere.height_of(0.0);
        let terms = self.sky_coeffs(atmosphere, r, UP);
        let across = (1.0 - UP * UP).sqrt();
        let lights = [atmosphere.sun(), atmosphere.moon()];
        let sun = lights[0];
        let start = sun[2].atan2(sun[0]) + PI / 4.0;
        let mut haze = terms[4];
        for k in 0..4 {
            let (z, x) = (start + PI / 2.0 * k as f32).sin_cos();
            let d = [across * x, UP, across * z];
            for (light, toward) in lights.iter().enumerate() {
                let c = dot(d, *toward);
                let (ray, mie) = (
                    rayleigh_phase(c) * 0.25,
                    mie_phase(c, atmosphere.mie_directional_g) * 0.25,
                );
                for (channel, value) in haze.iter_mut().enumerate() {
                    *value += terms[light * 2][channel] * ray + terms[light * 2 + 1][channel] * mie;
                }
            }
        }
        let rows = HOLD_ROWS.map(|up| self.sky_coeffs(atmosphere, r, up));
        let limit = Self::haze_limit(rows.each_ref());
        let held = (limit / luminance(haze).max(1e-9)).min(1.0);
        haze.map(|c| c * held)
    }

    /// The sky's color coefficients marched along the vertical plane whose horizontal bearing is
    /// `heading`, as `sky_coeffs` chooses it from the light that reaches the camera.
    fn sky_coeffs_along(
        &self,
        atmosphere: &Atmosphere,
        r: f32,
        up: f32,
        heading: [f32; 2],
    ) -> [[f32; 3]; 5] {
        #[cfg(test)]
        SKY_COEFF_MARCHES.with(|count| count.set(count.get() + 1));
        let up = up.clamp(0.0, 1.0);
        let lights = [
            (atmosphere.sun(), atmosphere.sun_intensity),
            (atmosphere.moon(), atmosphere.moon_intensity),
        ];
        let across = (1.0 - up * up).max(0.0).sqrt();
        let d = [across * heading[0], up, across * heading[1]];
        let origin = [0.0, r, 0.0];
        let (ground, span, steps) = sky_steps(origin, d);
        let dt = span / steps as f32;
        let mut out = [[0.0f32; 3]; 5];
        let mut through = [1.0f32; 3];
        for i in 0..steps {
            let p = add(origin, scale(d, (i as f32 + 0.3) * dt));
            let pr = dot(p, p).sqrt();
            let up_at = scale(p, 1.0 / pr);
            let m = medium_at(&self.air, pr - BOTTOM_RADIUS);
            let scattering = add(m.rayleigh, [m.mie; 3]);
            let step: Vec3 = m.extinction.map(|e| (-e * dt).exp());
            let share: Vec3 = std::array::from_fn(|c| (1.0 - step[c]) / m.extinction[c].max(1e-9));
            for (k, (toward, intensity)) in lights.iter().enumerate() {
                if *intensity <= 0.0 {
                    continue;
                }
                let mu = dot(up_at, *toward);
                let lit = self.light_at(pr, mu, *intensity);
                let through_share = mul(through, share);
                let weighted = mul(through_share, lit);
                let again = self.multiscatter(pr, mu);
                let ray = k * 2;
                for c in 0..3 {
                    out[ray][c] += weighted[c] * m.rayleigh[c];
                    out[ray + 1][c] += weighted[c] * m.mie;
                    out[4][c] += through_share[c] * again[c] * *intensity * scattering[c];
                }
            }
            through = mul(through, step);
        }
        if let Some(t) = ground {
            let p = add(origin, scale(d, t));
            let pr = dot(p, p).sqrt();
            let up_at = scale(p, 1.0 / pr);
            for (toward, intensity) in lights {
                if intensity <= 0.0 {
                    continue;
                }
                let mu = dot(up_at, toward);
                let lit = self.light_at(pr, mu, intensity);
                for c in 0..3 {
                    out[4][c] += through[c] * lit[c] * mu.max(0.0) * self.air.ground[0] / PI;
                }
            }
        }
        out
    }

    /// The sky's light in the unit direction `d`, marched in `steps` steps.
    fn sky_march(&self, atmosphere: &Atmosphere, r: f32, d: Vec3, steps: usize) -> Vec3 {
        let origin = [0.0, r, 0.0];
        let (ground, span, _) = sky_steps(origin, d);
        let dt = span / steps as f32;
        let g = atmosphere.mie_directional_g;
        let lights = [
            (atmosphere.sun(), atmosphere.sun_intensity),
            (atmosphere.moon(), atmosphere.moon_intensity),
        ];
        let phases = lights.map(|(toward, _)| {
            let c = dot(d, toward);
            (rayleigh_phase(c), mie_phase(c, g))
        });
        let mut light = [0.0; 3];
        let mut through = [1.0; 3];
        for i in 0..steps {
            let p = add(origin, scale(d, (i as f32 + 0.3) * dt));
            let pr = dot(p, p).sqrt();
            let up = scale(p, 1.0 / pr);
            let m = medium_at(&self.air, pr - BOTTOM_RADIUS);
            let scattering = add(m.rayleigh, [m.mie; 3]);
            let mut source = [0.0; 3];
            for ((toward, intensity), (rayleigh, mie)) in lights.iter().zip(phases) {
                if *intensity <= 0.0 {
                    continue;
                }
                let mu = dot(up, *toward);
                let lit = self.light_at(pr, mu, *intensity);
                let phased = add(scale(m.rayleigh, rayleigh), [m.mie * mie; 3]);
                source = add(source, mul(lit, phased));
                source = add(
                    source,
                    mul(scale(self.multiscatter(pr, mu), *intensity), scattering),
                );
            }
            let step: Vec3 = m.extinction.map(|e| (-e * dt).exp());
            let share: Vec3 = std::array::from_fn(|c| (1.0 - step[c]) / m.extinction[c].max(1e-9));
            light = add(light, mul(mul(through, source), share));
            through = mul(through, step);
        }
        if let Some(t) = ground {
            let p = add(origin, scale(d, t));
            let pr = dot(p, p).sqrt();
            let up = scale(p, 1.0 / pr);
            for (toward, intensity) in lights {
                if intensity <= 0.0 {
                    continue;
                }
                let mu = dot(up, toward);
                let lit = self.light_at(pr, mu, intensity);
                light = add(
                    light,
                    scale(mul(through, lit), mu.max(0.0) * self.air.ground[0] / PI),
                );
            }
        }
        light
    }

    /// The sky's light in the unit direction `d` with its clouds, as the shaders' panorama draws
    /// it.
    fn sky_with_clouds(&self, atmosphere: &Atmosphere, r: f32, d: Vec3, lit: &Lit) -> Vec3 {
        let sky = self.sky(atmosphere, r, d);
        if atmosphere.clouds.on {
            return self.cloud_planes(atmosphere, r, d, sky, lit);
        }
        if d[1] <= 0.0 || atmosphere.cloud_coverage <= 0.0 {
            return sky;
        }
        let through = self.transmittance(r, d[1]);
        clouds(atmosphere, d, sky, lit, through)
    }

    /// The sky's light `sky` in the unit direction `d` from `r` from the center, with the layered
    /// clouds' planes over it at their mean cover: the shaders' `null3d::sky_cloud_planes` in broad
    /// strokes, for the sky's diffuse light. A ray up meets the planes above the camera, and a ray
    /// down those below it.
    fn cloud_planes(&self, a: &Atmosphere, r: f32, d: Vec3, sky: Vec3, lit: &Lit) -> Vec3 {
        let height = r - BOTTOM_RADIUS;
        let drawn = a.clouds.drawn();
        let middle = |k: usize| (drawn[k].base + drawn[k].thickness * 0.5) * 1e-3;
        let mut order = [0, 1, 2, 3];
        let order = &mut order[..drawn.len()];
        // The planes blend from the farthest to the nearest.
        order.sort_unstable_by(|&x, &y| {
            (middle(y) - height)
                .abs()
                .total_cmp(&(middle(x) - height).abs())
        });
        let mut color = sky;
        for &k in order.iter() {
            let layer = &drawn[k];
            let rise = middle(k) - height;
            let t = rise / d[1];
            if layer.coverage <= 0.0 || !(t > 0.0 && t < FARTHEST) {
                continue;
            }
            let solid = if layer.thickness > 0.0 {
                1.0 - (-layer.density * EXTINCTION_PER_DENSITY * layer.thickness * 1e-3 * 0.6).exp()
            } else {
                layer.opacity
            };
            let fade = 1.0 - smoothstep(FARTHEST * 0.6, FARTHEST, t);
            let opacity = layer.coverage * solid * fade;
            // A base stands in its own shade, while a top seen from above takes the light.
            let shade = if rise < 0.0 { 0.92 } else { 0.7 };
            let toward = |light: Vec3, at: Vec3| {
                scale(
                    light,
                    (0.55 * shade + 0.14 * silver_lining(dot(d, at))) / PI,
                )
            };
            let cloud = add(
                add(
                    scale(lit.zenith, 0.8 + 0.6 * shade),
                    toward(lit.sun, a.sun()),
                ),
                toward(lit.moon, a.moon()),
            );
            let medium = medium_at(&self.air, (height + layer.base * 1e-3) * 0.5);
            let seen = luminance(
                medium
                    .extinction
                    .map(|e| (-e * t * a.aerial_perspective).exp()),
            );
            color = std::array::from_fn(|c| {
                let aerial = sky[c] + (cloud[c] - sky[c]) * seen;
                color[c] + (aerial - color[c]) * opacity
            });
        }
        color
    }

    /// The nine coefficients of the diffuse light of `atmosphere`'s sky with its clouds, seen from
    /// `r` from the center.
    pub fn sh(&self, atmosphere: &Atmosphere, r: f32) -> Sh {
        let lit = Lit::of(self, atmosphere, r);
        project(
            |d| self.sky_with_clouds(atmosphere, r, d, &lit),
            atmosphere.sun(),
        )
    }

    /// The light of `atmosphere`'s sky toward a few directions above the horizon, summed, seen from
    /// `r` from the center. Two readings tell how the sky's light changed between two times, at a
    /// small part of the cost of [`Self::sh`].
    pub fn reading(&self, atmosphere: &Atmosphere, r: f32) -> Vec3 {
        const DIRECTIONS: [Vec3; 5] = [
            [0.0, 1.0, 0.0],
            [0.64, 0.424, 0.64],
            [-0.64, 0.424, 0.64],
            [0.64, 0.424, -0.64],
            [-0.64, 0.424, -0.64],
        ];
        DIRECTIONS
            .iter()
            .fold([0.0; 3], |sum, d| add(sum, self.sky(atmosphere, r, *d)))
    }

    /// The mean luminance of the sky's light from the sun of `atmosphere` alone and from its moon
    /// alone, over a coarse grid of directions, without clouds.
    pub fn mean_luminance(&self, atmosphere: &Atmosphere, r: f32) -> (f32, f32) {
        let alone = |sun: bool| Atmosphere {
            sun_intensity: if sun { atmosphere.sun_intensity } else { 0.0 },
            moon_intensity: if sun { 0.0 } else { atmosphere.moon_intensity },
            ..*atmosphere
        };
        let mean = |a: &Atmosphere| mean_over_sphere(|d| luminance(self.sky(a, r, d)));
        (mean(&alone(true)), mean(&alone(false)))
    }
}

/// The atmosphere values that the physical sky's mean light reads: the air, the height the sky is
/// seen from, and the sun's and moon's directions and strengths. The clock, the clouds and the
/// drawing settings do not change this light.
#[derive(Clone, Copy, Debug, PartialEq)]
struct MeanLightKey {
    air: Air,
    radius: f32,
    sun: [f32; 3],
    moon: [f32; 3],
    sun_intensity: f32,
    moon_intensity: f32,
}

impl MeanLightKey {
    /// The values of `atmosphere` that [`AirModel::mean_luminance`] reads.
    fn of(atmosphere: &Atmosphere) -> Self {
        Self {
            air: atmosphere.air(),
            radius: BOTTOM_RADIUS + atmosphere.height_of(0.0),
            sun: atmosphere.sun(),
            moon: atmosphere.moon(),
            sun_intensity: atmosphere.sun_intensity,
            moon_intensity: atmosphere.moon_intensity,
        }
    }
}

/// The analytic stand-in of one atmosphere and the physical light that it was matched to.
#[derive(Clone, Copy, Debug)]
struct CachedStandIn {
    atmosphere: Atmosphere,
    light_key: MeanLightKey,
    light: (f32, f32),
    stand_in: (Sky, f32),
}

/// Remembers the analytic stand-in of the last atmosphere, so a sky whose values did not change
/// skips the physical sky's light march. The clouds drift with the clock, so a change of the clock
/// alone still rebuilds the stand-in's sky, while the physical mean light, which the clock does
/// not change, stays cached.
#[derive(Debug, Default)]
pub(crate) struct StandInCache {
    last: Option<CachedStandIn>,
    #[cfg(test)]
    physical_marches: usize,
}

impl StandInCache {
    /// The analytic sky that stands in for `atmosphere`'s physical sky, and the factor of its
    /// light, as [`analytic_stand_in`] gives them. A repeated atmosphere reuses the last result,
    /// and a change of the clock alone reuses the last physical light.
    pub(crate) fn stand_in(&mut self, atmosphere: &Atmosphere, model: &AirModel) -> (Sky, f32) {
        if let Some(last) = &self.last
            && last.atmosphere == *atmosphere
        {
            return last.stand_in;
        }
        let light_key = MeanLightKey::of(atmosphere);
        let light = match &self.last {
            Some(last) if last.light_key == light_key => last.light,
            _ => {
                #[cfg(test)]
                {
                    self.physical_marches += 1;
                }
                physical_light(atmosphere, model)
            }
        };
        let stand_in = stand_in_from_light(atmosphere, light);
        self.last = Some(CachedStandIn {
            atmosphere: *atmosphere,
            light_key,
            light,
            stand_in,
        });
        stand_in
    }

    /// The physical sky's mean light from its sun and from its moon that the last stand-in's
    /// factor matches, or none before the first stand-in.
    pub(crate) fn light(&self) -> Option<(f32, f32)> {
        self.last.as_ref().map(|last| last.light)
    }
}

/// The mean light of `atmosphere`'s physical sky from its sun and from its moon, which the
/// analytic stand-in's factor matches.
fn physical_light(atmosphere: &Atmosphere, model: &AirModel) -> (f32, f32) {
    let r = BOTTOM_RADIUS + atmosphere.height_of(0.0);
    model.mean_luminance(atmosphere, r)
}

/// The analytic sky that stands in for `atmosphere`'s physical sky where the quality settings
/// turn the physical sky off, and the factor of its light. It takes the same sun, moon, air and
/// clouds. Its sun stays above 1.2 degrees under the horizon, where the analytic sky keeps its
/// sunset's glow, and the moon's sky adds its light as a second sky. The factor and the second
/// sky's weight match each sky's mean light to the physical sky's, from `model`.
pub fn analytic_stand_in(atmosphere: &Atmosphere, model: &AirModel) -> (Sky, f32) {
    stand_in_from_light(atmosphere, physical_light(atmosphere, model))
}

/// The analytic stand-in for `atmosphere` from the physical mean light `(sun_light, moon_light)`
/// that [`physical_light`] gives.
fn stand_in_from_light(atmosphere: &Atmosphere, light: (f32, f32)) -> (Sky, f32) {
    let a = atmosphere;
    let (sun_light, moon_light) = light;
    // Layered clouds stand in as the flat layer of the layer that hides the most of the sky.
    let flat = a.clouds.flat().unwrap_or(FlatClouds {
        coverage: a.cloud_coverage,
        density: a.cloud_density,
        elevation: a.cloud_elevation,
        scale: a.cloud_scale,
        speed: a.cloud_speed,
    });
    let [x, y, z] = a.sun();
    let lowest = (-1.2f32).to_radians().sin();
    let sun = if y < lowest {
        let across = (x * x + z * z).sqrt().max(1e-6);
        let keep = (1.0 - lowest * lowest).sqrt() / across;
        [x * keep, lowest, z * keep]
    } else {
        [x, y, z]
    };
    let sky = Sky {
        sun_position: sun,
        turbidity: 2.0 * a.haze.max(0.0),
        rayleigh: a.rayleigh,
        mie_coefficient: 0.005 * a.haze,
        mie_directional_g: a.mie_directional_g,
        cloud_scale: flat.scale,
        cloud_speed: flat.speed,
        cloud_coverage: flat.coverage,
        cloud_density: flat.density,
        cloud_elevation: flat.elevation,
        time: a.time,
        sun_disc: a.sun_disc,
        second_sun_position: a.moon(),
        second_sky_weight: 0.0,
    };
    let sun_share = sun_light / crate::sky_light::mean_luminance(&sky).max(1e-9);
    if a.moon_intensity <= 0.0 {
        return (sky, sun_share);
    }
    let moon_sky = Sky {
        sun_position: a.moon(),
        ..sky
    };
    let moon_share = moon_light / crate::sky_light::mean_luminance(&moon_sky).max(1e-9);
    // Under a dark enough sun, the moon's sky is the first sky.
    if sun_light < 1e-3 * moon_light {
        return (moon_sky, moon_share);
    }
    (
        Sky {
            second_sky_weight: moon_share / sun_share,
            ..sky
        },
        sun_share,
    )
}

/// The sines of the elevations whose rows [`AirModel::haze_limit`] reads, which the fog's own table
/// of rows holds too.
pub(crate) const HOLD_ROWS: [f32; 3] = [0.104_528_5, 0.309_017, std::f32::consts::FRAC_1_SQRT_2];

/// The luminance of a linear color.
pub(crate) fn luminance(c: Vec3) -> f32 {
    0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}

/// The mean of `f` over the sphere, from 6 x 3 x 3 directions through squares of a cube's faces,
/// each weighed by its solid angle.
pub(crate) fn mean_over_sphere(f: impl Fn(Vec3) -> f32) -> f32 {
    let sh = project_coarse(|d| [f(d); 3]);
    // The first coefficient is the mean times the square root of 4 pi, over its basis value.
    sh[0][0] / (0.282_095 * 4.0 * PI)
}

/// The light that reaches the clouds: the sun's and the moon's at the camera, and the sky's
/// straight up.
struct Lit {
    sun: Vec3,
    moon: Vec3,
    zenith: Vec3,
}

impl Lit {
    fn of(model: &AirModel, atmosphere: &Atmosphere, r: f32) -> Self {
        let sun = atmosphere.sun();
        let moon = atmosphere.moon();
        let camera = |toward: Vec3, intensity: f32| {
            scale(
                model.transmittance(r, toward[1]),
                intensity * smoothstep(-0.01, 0.01, toward[1]),
            )
        };
        Self {
            sun: camera(sun, atmosphere.sun_intensity),
            moon: camera(moon, atmosphere.moon_intensity),
            zenith: model.sky(atmosphere, r, [0.0, 1.0, 0.0]),
        }
    }
}

/// The silver lining toward a light at `cos_theta` from the view.
fn silver_lining(cos_theta: f32) -> f32 {
    let base = 1.49 - cos_theta * 1.4;
    (0.51 / (base * base.sqrt())).clamp(0.0, 3.0)
}

/// The sky's light `sky` in the unit direction `d` with the clouds over it, as the shaders'
/// `null3d::sky_clouds` draws them.
fn clouds(a: &Atmosphere, d: Vec3, sky: Vec3, lit: &Lit, through: Vec3) -> Vec3 {
    let elevation = 1.0 + (0.1 - 1.0) * a.cloud_elevation;
    let drift = a.time * a.cloud_speed;
    let uv = [
        d[0] / (d[1] * elevation) * a.cloud_scale + drift,
        d[2] / (d[1] * elevation) * a.cloud_scale + drift,
    ];
    let evolve = a.time * a.cloud_speed * 300.0;
    let density = (cloud_fbm([uv[0] * 1000.0, uv[1] * 1000.0], evolve) * 0.7 + 0.5).clamp(0.0, 1.0);
    let region = cloud_noise([uv[0] * 300.0, uv[1] * 300.0]) * 0.37 + 0.5;
    let (density, threshold) = cloud_heights(density, region, a.cloud_coverage);
    let horizon_fade = smoothstep(0.0, 0.03 + 0.06 * a.cloud_elevation, d[1]);
    let mask = smoothstep(threshold, threshold + 0.3, density) * horizon_fade;
    if mask <= 0.0 {
        return sky;
    }
    let depth = (density - threshold).max(0.0);
    let beer = (depth * -4.0).exp();
    let powder = 1.0 - beer * beer;
    let shade = 0.45 + 0.55 * (beer * powder * 2.6).clamp(0.0, 1.0);
    let edge = mask * (1.0 - mask) * 4.0;
    let toward = |light: Vec3, at: Vec3| {
        scale(
            light,
            (0.55 * shade + 0.35 * silver_lining(dot(d, at)) * edge) / PI,
        )
    };
    let cloud = add(
        add(
            scale(lit.zenith, 1.0 + 0.6 * shade),
            toward(lit.sun, a.sun()),
        ),
        toward(lit.moon, unit(a.moon_position)),
    );
    let alpha = (1.0 - (depth * a.cloud_density * -12.0).exp()) * horizon_fade;
    let seen = luminance(through);
    std::array::from_fn(|c| {
        let aerial = sky[c] + (cloud[c] - sky[c]) * seen;
        sky[c] + (aerial - sky[c]) * alpha
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model() -> (Atmosphere, AirModel) {
        let atmosphere = Atmosphere {
            cloud_coverage: 0.0,
            ..Atmosphere::default()
        };
        let model = AirModel::new(atmosphere.air());
        (atmosphere, model)
    }

    #[test]
    fn straight_up_the_air_lets_most_light_through_and_more_red_than_blue() {
        let (_, model) = model();
        let t = model.transmittance(BOTTOM_RADIUS + 0.001, 1.0);
        // Rayleigh's and Mie's optical depths straight up: 8 km and 1.2 km of their scattering.
        let expected: Vec3 = std::array::from_fn(|c| {
            (-(crate::physical_sky::RAYLEIGH_SCATTERING[c] * 8.0 + 4.40e-3 * 1.2)).exp()
        });
        for c in 0..3 {
            // Ozone takes a little more, most in green. The march's midpoint steps find a little
            // less of the air than the exact sum, about 0.3% of the depth in blue.
            assert!(
                t[c] <= expected[c] + 4e-3 && t[c] > expected[c] * 0.93,
                "{t:?} {expected:?}"
            );
        }
        assert!(t[0] > t[1] && t[1] > t[2]);
    }

    #[test]
    fn the_noon_sky_is_blue_and_darker_than_the_sunlit_ground() {
        let (mut atmosphere, model) = model();
        atmosphere.sun_position = [0.0, 1.0, -0.2];
        let sky = model.sky(&atmosphere, BOTTOM_RADIUS + 0.001, [0.0, 1.0, 0.0]);
        assert!(sky[2] > sky[1] && sky[1] > sky[0], "{sky:?}");
        // A clear sky's light straight up is a few hundredths of the sun's.
        let share = sky[2] / atmosphere.sun_intensity;
        assert!((0.01..0.15).contains(&share), "{share}");
    }

    #[test]
    fn the_sky_keeps_a_glow_after_sunset_and_darkens_at_night() {
        let (mut atmosphere, model) = model();
        let r = BOTTOM_RADIUS + 0.001;
        let mut means = Vec::new();
        for degrees in [10.0f32, 0.0, -6.0, -12.0] {
            let e = degrees.to_radians();
            atmosphere.sun_position = [e.cos(), e.sin(), 0.0];
            means.push(model.mean_luminance(&atmosphere, r).0);
        }
        assert!(means.windows(2).all(|w| w[0] > w[1]), "{means:?}");
        assert!(means[2] > 0.0, "twilight keeps some light: {means:?}");
        assert!(means[2] < 0.05 * means[0], "{means:?}");
    }

    /// `atmosphere` with one cumulus deck of full cover between `base` and `base` + 700 m.
    fn with_deck(atmosphere: &Atmosphere, base: f32) -> Atmosphere {
        use crate::cloud_layers::{CloudLayer, CloudLayers};
        let mut clouds = CloudLayers {
            on: true,
            count: 1,
            wind: 5.0,
            ..CloudLayers::default()
        };
        clouds.layers[0] = CloudLayer {
            base,
            coverage: 1.0,
            ..CloudLayer::default()
        };
        Atmosphere {
            clouds,
            ..*atmosphere
        }
    }

    #[test]
    fn a_deck_above_turns_the_light_from_above_gray_and_a_deck_below_lights_it_from_below() {
        let (mut atmosphere, model) = model();
        atmosphere.sun_position = [0.0, 0.7, -0.7];
        let r = BOTTOM_RADIUS + 0.5;
        let clear = model.sh(&atmosphere, r);
        let above = model.sh(&with_deck(&atmosphere, 1200.0), r);
        let below = model.sh(&with_deck(&atmosphere, 100.0), r);
        // The second band's y term: light from above less light from below.
        let up = |sh: &Sh| sh[2][1];
        // A deck overhead hides the blue sky and greys its light, and a deck underfoot sends the
        // sun's light back up from below.
        assert!(
            above[0][2] / above[0][0] < clear[0][2] / clear[0][0],
            "{above:?} {clear:?}"
        );
        assert!(up(&below) < up(&clear), "{below:?} {clear:?}");
    }

    #[test]
    fn layered_clouds_stand_in_as_the_flat_layer_of_their_thickest_layer() {
        let (atmosphere, model) = model();
        let mut deck = with_deck(&atmosphere, 1200.0);
        deck.clouds.count = 2;
        deck.clouds.layers[1].coverage = 0.3;
        let (sky, _) = analytic_stand_in(&deck, &model);
        assert_eq!(sky.cloud_coverage, 1.0);
        assert!((sky.cloud_density - 0.7).abs() < 1e-6);
        assert!((sky.cloud_elevation - 0.88).abs() < 1e-6);
        let (plain, _) = analytic_stand_in(&atmosphere, &model);
        assert_eq!(plain.cloud_coverage, atmosphere.cloud_coverage);
    }

    #[test]
    fn the_diffuse_light_comes_mostly_from_above() {
        let (atmosphere, model) = model();
        let sh = model.sh(&atmosphere, BOTTOM_RADIUS + 0.001);
        // The first band's y coefficient: more light from above than from below.
        assert!(sh[1][2] > 0.0 && sh[0][2] > 0.0, "{sh:?}");
    }

    fn sample_atmosphere() -> Atmosphere {
        Atmosphere {
            sun_position: [0.3, 0.5, -0.8],
            moon_position: [-0.4, 0.3, 0.7],
            moon_intensity: 0.25,
            time: 12.5,
            ..Atmosphere::default()
        }
    }

    fn cached(
        cache: &mut StandInCache,
        atmosphere: &Atmosphere,
        model: &mut AirModel,
    ) -> (Sky, f32) {
        model.set_air(atmosphere.air());
        cache.stand_in(atmosphere, model)
    }

    #[test]
    fn the_stand_in_cache_reuses_a_repeated_sky_and_the_light_through_a_clock_change() {
        let mut atmosphere = sample_atmosphere();
        let mut model = AirModel::new(atmosphere.air());
        let mut cache = StandInCache::default();
        let first = cached(&mut cache, &atmosphere, &mut model);
        assert_eq!(first, analytic_stand_in(&atmosphere, &model));
        assert_eq!(cache.physical_marches, 1);

        assert_eq!(cached(&mut cache, &atmosphere, &mut model), first);
        assert_eq!(cache.physical_marches, 1, "a repeated sky does no march");

        atmosphere.time = 13.5;
        let later = cached(&mut cache, &atmosphere, &mut model);
        assert_eq!(later, analytic_stand_in(&atmosphere, &model));
        assert_eq!(
            cache.physical_marches, 1,
            "the clock does not change the physical light"
        );
        assert_ne!(later, first, "the sky follows the clock");

        assert_eq!(cached(&mut cache, &atmosphere, &mut model), later);
        assert_eq!(cache.physical_marches, 1, "a repeated sky does no march");
    }

    #[test]
    fn the_stand_in_cache_follows_every_input_that_changes_the_stand_in() {
        let base = sample_atmosphere();
        let base_model = AirModel::new(base.air());
        let base_result = analytic_stand_in(&base, &base_model);

        // The physical mean light's inputs each take a new march.
        let light_changes = [
            (
                "sun position",
                Atmosphere {
                    sun_position: [0.1, 0.6, -0.7],
                    ..base
                },
            ),
            (
                "sun intensity",
                Atmosphere {
                    sun_intensity: 4.4,
                    ..base
                },
            ),
            (
                "moon position",
                Atmosphere {
                    moon_position: [0.5, 0.4, 0.2],
                    ..base
                },
            ),
            (
                "moon intensity",
                Atmosphere {
                    moon_intensity: 0.5,
                    ..base
                },
            ),
            (
                "rayleigh",
                Atmosphere {
                    rayleigh: 1.3,
                    ..base
                },
            ),
            ("haze", Atmosphere { haze: 1.7, ..base }),
            ("ozone", Atmosphere { ozone: 0.6, ..base }),
            (
                "mie directional g",
                Atmosphere {
                    mie_directional_g: 0.55,
                    ..base
                },
            ),
            (
                "ground albedo",
                Atmosphere {
                    ground_albedo: 0.55,
                    ..base
                },
            ),
            (
                "altitude",
                Atmosphere {
                    altitude: 1500.0,
                    ..base
                },
            ),
        ];
        for (name, atmosphere) in light_changes {
            let mut cache = StandInCache::default();
            let mut model = AirModel::new(base.air());
            assert_eq!(
                cached(&mut cache, &base, &mut model),
                base_result,
                "{name}: the base sky"
            );
            let got = cached(&mut cache, &atmosphere, &mut model);
            assert_eq!(got, analytic_stand_in(&atmosphere, &model), "{name}");
            assert_ne!(got, base_result, "{name} changes the stand-in");
            assert_eq!(
                cache.physical_marches, 2,
                "{name} takes a new physical march"
            );
        }

        // The analytic sky's own values follow without a new physical march.
        let sky_changes = [
            ("time", Atmosphere { time: 18.0, ..base }),
            (
                "sun disc",
                Atmosphere {
                    sun_disc: false,
                    ..base
                },
            ),
            (
                "cloud scale",
                Atmosphere {
                    cloud_scale: 0.0004,
                    ..base
                },
            ),
            (
                "cloud speed",
                Atmosphere {
                    cloud_speed: 0.00004,
                    ..base
                },
            ),
            (
                "cloud coverage",
                Atmosphere {
                    cloud_coverage: 0.7,
                    ..base
                },
            ),
            (
                "cloud density",
                Atmosphere {
                    cloud_density: 0.9,
                    ..base
                },
            ),
            (
                "cloud elevation",
                Atmosphere {
                    cloud_elevation: 0.2,
                    ..base
                },
            ),
            ("layered clouds", with_deck(&base, 1200.0)),
        ];
        for (name, atmosphere) in sky_changes {
            let mut cache = StandInCache::default();
            let mut model = AirModel::new(base.air());
            let _ = cached(&mut cache, &base, &mut model);
            let got = cached(&mut cache, &atmosphere, &mut model);
            assert_eq!(got, analytic_stand_in(&atmosphere, &model), "{name}");
            assert_ne!(got, base_result, "{name} changes the stand-in");
            assert_eq!(
                cache.physical_marches, 1,
                "{name} changes no physical light"
            );
        }

        // Values that the stand-in does not read leave it as it was, without a new march.
        let unchanged = [
            (
                "meters per unit",
                Atmosphere {
                    meters_per_unit: 2.0,
                    ..base
                },
            ),
            (
                "aerial perspective",
                Atmosphere {
                    aerial_perspective: 0.0,
                    ..base
                },
            ),
            ("stars", Atmosphere { stars: 0.8, ..base }),
        ];
        for (name, atmosphere) in unchanged {
            let mut cache = StandInCache::default();
            let mut model = AirModel::new(base.air());
            let _ = cached(&mut cache, &base, &mut model);
            let got = cached(&mut cache, &atmosphere, &mut model);
            assert_eq!(got, analytic_stand_in(&atmosphere, &model), "{name}");
            assert_eq!(got, base_result, "{name} leaves the stand-in as it was");
            assert_eq!(
                cache.physical_marches, 1,
                "{name} changes no physical light"
            );
        }
    }

    #[test]
    fn the_fog_sky_coefficients_match_the_sky_the_shaders_draw() {
        let mut worst = 0.0f32;
        for (sun_elev, sun_az) in [(8f32, 270f32), (35.0, 30.0)] {
            let e = sun_elev.to_radians();
            let az = sun_az.to_radians();
            let a = Atmosphere {
                sun_position: [e.cos() * az.cos(), e.sin(), e.cos() * az.sin()],
                sun_intensity: 3.6,
                ..Atmosphere::default()
            };
            let model = AirModel::new(a.air());
            let r = BOTTOM_RADIUS + a.height_of(0.0);
            let sun = unit(a.sun_position);
            let g = a.mie_directional_g;
            for up in [0.0f32, 0.0087, 0.0175, 0.1045] {
                let terms = model.sky_coeffs(&a, r, up);
                for delta in [0f32, 15.0, 45.0, 90.0, 140.0, 180.0] {
                    let view_az = az + delta.to_radians();
                    let across = (1.0 - up * up).sqrt();
                    let d = [across * view_az.cos(), up, across * view_az.sin()];
                    let truth = model.sky_line(&a, r, d);
                    let c = dot(d, sun);
                    for k in 0..3 {
                        let got = terms[0][k] * rayleigh_phase(c)
                            + terms[1][k] * mie_phase(c, g)
                            + terms[4][k];
                        worst = worst.max((got - truth[k]).abs());
                    }
                }
            }
        }
        assert!(
            worst < 0.05,
            "the fog's sky color stays within 0.05 of the sky: {worst}"
        );
    }

    #[test]
    fn the_sky_rows_march_only_while_the_fog_needs_them() {
        let (atmosphere, model) = model();
        let before = sky_coeff_marches();
        let without = crate::physical_sky::AerialUniform::of(&atmosphere, &model, 0.0, 1.0, false);
        assert_eq!(
            sky_coeff_marches() - before,
            0,
            "a scene without fog marches no sky rows"
        );
        assert_eq!(without.sky[39][3], 0.0);
        let with = crate::physical_sky::AerialUniform::of(&atmosphere, &model, 0.0, 1.0, true);
        assert_eq!(
            sky_coeff_marches() - before,
            8,
            "fog marches the eight sky rows once"
        );
        assert!(with.sky[39][3] > 0.0);
    }

    #[test]
    fn the_fog_sky_coefficients_follow_the_moon_when_the_sun_is_below_the_air() {
        let moon_az = 250f32.to_radians();
        let moon_elev = 30f32.to_radians();
        let moon = [
            moon_elev.cos() * moon_az.cos(),
            moon_elev.sin(),
            moon_elev.cos() * moon_az.sin(),
        ];
        let a = Atmosphere {
            sun_position: [-0.5, -0.35, 0.8],
            sun_intensity: 3.6,
            moon_position: moon,
            moon_intensity: 0.8,
            ..Atmosphere::default()
        };
        let model = AirModel::new(a.air());
        let r = BOTTOM_RADIUS + a.height_of(0.0);
        let moon = unit(a.moon_position);
        let g = a.mie_directional_g;
        let sun = unit(a.sun_position);
        let sun_heading = {
            let reach = (sun[0] * sun[0] + sun[2] * sun[2]).sqrt();
            [sun[0] / reach, sun[2] / reach]
        };
        let mut worst = 0.0f32;
        let mut plane = 0.0f32;
        for up in [0.0f32, 0.0087, 0.1045, 0.309017] {
            let terms = model.sky_coeffs(&a, r, up);
            let wrong = model.sky_coeffs_along(&a, r, up, sun_heading);
            for k in 0..3 {
                for term in 0..5 {
                    plane = plane.max((terms[term][k] - wrong[term][k]).abs());
                }
            }
            assert!(
                terms[2].iter().chain(terms[3].iter()).any(|v| *v > 0.0),
                "the moon scatters into the sky"
            );
            for delta in [0f32, 30.0, 90.0, 180.0] {
                let view_az = moon_az + delta.to_radians();
                let across = (1.0 - up * up).sqrt();
                let d = [across * view_az.cos(), up, across * view_az.sin()];
                let truth = model.sky_line(&a, r, d);
                let c = dot(d, moon);
                for k in 0..3 {
                    let got = terms[0][k] * rayleigh_phase(c)
                        + terms[1][k] * mie_phase(c, g)
                        + terms[2][k] * rayleigh_phase(c)
                        + terms[3][k] * mie_phase(c, g)
                        + terms[4][k];
                    worst = worst.max((got - truth[k]).abs());
                }
            }
        }
        eprintln!("MOONPLANE plane {plane} worst {worst}");
        assert!(
            plane > 0.002,
            "the moon's march plane changes the coefficients from the sun's plane: {plane}"
        );
        assert!(
            worst < 0.05,
            "the moonlit fog sky stays within 0.05 of the sky: {worst}"
        );
    }

    /// The factor that the shaders' `sky_fog_hold` holds the sky's color to, for a color of
    /// luminance `light` under the limit `limit`, where the fog hides the share `factor`. A test below
    /// holds the shader's text to it.
    fn hold(light: f32, limit: f32, factor: f32) -> f32 {
        let near = (limit / light.max(1e-9)).min(1.0);
        near + (1.0 - near) * factor.powi(4)
    }

    #[test]
    fn the_shader_holds_the_haze_as_the_copy_does() {
        let shader = include_str!("../../null3d-shaders/wgsl/lib/sky_scattering.wgsl");
        let body = |name: &str| {
            let at = shader
                .find(&format!("fn {name}("))
                .unwrap_or_else(|| panic!("no {name}"));
            let end = at + shader[at..].find("\n}").expect("the end of the function");
            shader[at..end]
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        };
        assert_eq!(
            body("sky_fog_hold"),
            "fn sky_fog_hold(sky_air: Aerial, sky_color: vec3f, sky_share: f32) -> f32 { \
             let sky_near = min(sky_air.amb_h.w / \
             max(dot(sky_color, vec3f(0.2126, 0.7152, 0.0722)), 1e-9), 1.0); \
             let sky_square = sky_share * sky_share; \
             return mix(sky_near, 1.0, sky_square * sky_square);"
        );
        // The haze over every surface takes the hold, and the sky's own color does not.
        assert!(
            body("fog_color_sky")
                .ends_with("return sky_color * sky_fog_hold(sky_air, sky_color, sky_share);")
        );
        assert_eq!(shader.matches("sky_fog_hold(").count(), 2);
    }

    /// At a low sun and after sunset, the fog that takes the sky's color veils a garden no more than
    /// a fog of the sky's mean light would, in any direction and on every preset, and still meets the
    /// sky at the horizon.
    #[test]
    fn a_fog_in_the_skys_color_never_veils_near_things_at_a_low_sun() {
        for elevation in [8f32, 5.0, 2.0, 0.0, -2.0, -4.0] {
            let e = elevation.to_radians();
            let a = Atmosphere {
                sun_position: [e.cos(), e.sin(), 0.0],
                sun_intensity: 3.6,
                moon_position: [-0.7, 0.6, 0.4],
                moon_intensity: if elevation < 0.0 { 0.002 } else { 0.0 },
                ..Atmosphere::default()
            };
            let model = AirModel::new(a.air());
            let r = BOTTOM_RADIUS + a.height_of(0.0);
            let (by_sun, by_moon) = model.mean_luminance(&a, r);
            let mean = by_sun + by_moon;
            let limit =
                crate::physical_sky::AerialUniform::of(&a, &model, 0.0, 1.0, true).sky[39][3];
            assert!(
                limit > 0.4 * mean && limit < 1.15 * mean,
                "{elevation}: {limit} {mean}"
            );
            // The one color of the Low preset.
            let low = luminance(model.haze(&a));
            assert!(low <= limit * 1.001, "{elevation}: {low} over {limit}");
            let mut glow = 0.0f32;
            for bearing in [0f32, 15.0, 45.0, 90.0, 180.0] {
                for up in [0.0f32, 0.035, 0.105] {
                    let across = (1.0 - up * up).sqrt();
                    let (z, x) = bearing.to_radians().sin_cos();
                    let light = luminance(model.sky(&a, r, [across * x, up, across * z]));
                    glow = glow.max(light / mean);
                    // The light that the fog lays over a thing, against the same fog of mean light.
                    let veil = |factor: f32| light * hold(light, limit, factor) / mean;
                    assert!(
                        veil(0.3) < 1.25,
                        "{elevation} {bearing} {up}: {}",
                        veil(0.3)
                    );
                    assert!(veil(0.6) < 3.0, "{elevation} {bearing} {up}: {}", veil(0.6));
                    assert_eq!(veil(1.0), light / mean, "full fog meets the sky");
                }
            }
            // Without the hold the glow toward the sun would lie over the garden at full strength.
            assert!(glow > 5.0, "{elevation}: {glow}");
        }
    }
}
