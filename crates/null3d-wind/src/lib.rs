//! The wind add-on's analytic air as plain Rust: the velocity at a place and a time, from the base
//! wind, the long gusts, the traveling gust, the swirl, and the pushes and the gust that a page
//! sends. It holds no state, no buffer and no export.
//!
//! The wind add-on's WebAssembly module wraps these functions for its job worker and for its own
//! frame. The cloth add-on's solver calls them from its own module, so a cloth that takes many steps
//! in one call feels the wind of each. One wind therefore moves everything, and Rust holds one copy
//! of the formula.

/// The floats of the air's settings and the time.
pub const SETTINGS_FLOATS: usize = 17;

/// The floats of each ring slot: its place across the ground, its strength and its birth time.
pub const SLOT_FLOATS: usize = 4;

/// The slots of the ring: the pushes, then the newest gust.
pub const RING_SLOTS: usize = 4;

/// The slot that holds the newest gust, after the pushes.
pub const GUST_SLOT: usize = 3;

/// How long a push lasts before it has faded away, in seconds.
pub const PUSH_LIFE: f64 = 3.0;

/// How long a gust that a page sends keeps blowing where the wind's steady field is read, in
/// seconds. It wanes from its start, as `WIND_SENT_LIFE` in the shader library's particle module.
pub const SENT_LIFE: f64 = 8.0;

/// The height over which the air slows to the ground, in meters.
pub const GROUND_HEIGHT: f64 = 2.0;

/// The distance over which the noise's curl is measured, in noise cells.
pub const CURL_STEP: f64 = 0.02;

/// How long a long gust takes to rise to its strength, in seconds.
pub const SURGE_RISE: f64 = 1.2;

/// How long a long gust takes to fall back to the steady wind, in seconds.
pub const SURGE_FALL: f64 = 1.2;

/// The least calm between two long gusts, in seconds.
pub const SURGE_REST: f64 = 2.0;

/// The share of the set hold by which one long gust's hold may differ, either way.
pub const SURGE_SPREAD: f64 = 0.3;
/// The least share of the turn by which a long gust's heading leaves the wind's.
pub const SURGE_LEAST_TURN: f64 = 0.35;

/// The air's settings and the time, as a place's velocity reads them.
#[derive(Clone, Copy, Debug, Default)]
pub struct Settings {
    /// The wind's speed at the top of the profile, in meters a second.
    pub speed: f64,
    /// The heading that the wind blows toward, in radians.
    pub heading: f64,
    /// How much slower the air is at the ground, from 0 to 1.
    pub ground: f64,
    /// The strength of the gust's turn, in meters a second.
    pub gust_strength: f64,
    /// How wide the gust is, in meters.
    pub gust_radius: f64,
    /// How far apart the gust's turns sit.
    pub gust_wave: f64,
    /// How fast the gust travels, in meters a second.
    pub gust_speed: f64,
    /// How wide a push turns the air, in meters.
    pub push_radius: f64,
    /// The strength of the noise-built swirl, in meters a second.
    pub swirl: f64,
    /// The swirl's size: larger makes wider, slower eddies.
    pub swirl_scale: f64,
    /// How fast the swirl's pattern drifts, in meters a second.
    pub swirl_drift: f64,
    /// The seed of the swirl's pattern and of the long gusts' times.
    pub seed: f64,
    /// The sketch time in seconds.
    pub time: f64,
    /// The long gusts' strength in meters a second, or zero for none.
    pub surge_strength: f64,
    /// The time from one long gust to the next, in seconds.
    pub surge_every: f64,
    /// How long a long gust holds its strength, in seconds.
    pub surge_hold: f64,
    /// How far a long gust's heading may turn from the wind's, either way, in radians.
    pub surge_turn: f64,
}

/// One slot of the ring: a push or the gust, each of which turns the air about a center.
#[derive(Clone, Copy, Debug, Default)]
pub struct Slot {
    /// The place across the ground, in meters.
    pub x: f64,
    pub z: f64,
    /// How hard the body shoved the air.
    pub strength: f64,
    /// The sketch time when the page sent the push or the gust.
    pub born: f64,
}

impl Slot {
    /// The slot of a sent gust as the steady field holds it at a time: weaker as it ages, and gone
    /// before the gust is sent and after [`SENT_LIFE`].
    pub fn waned(self, time: f64) -> Self {
        let age = time - self.born;
        let share = if (0.0..SENT_LIFE).contains(&age) {
            1.0 - age / SENT_LIFE
        } else {
            0.0
        };
        Self {
            strength: self.strength * share,
            ..self
        }
    }
}

/// The first value of the engine's `pcg3d` hash as a signed whole number, which value noise reads.
///
/// The hash mixes three values, and value noise reads only the first. The whole mix stays, so the
/// number is the one that the shader library and the add-on's TypeScript form give.
#[allow(unused_assignments)]
pub fn lattice(x: i32, y: i32, z: i32) -> i32 {
    let mut px = x.wrapping_mul(1664525).wrapping_add(1013904223);
    let mut py = y.wrapping_mul(1664525).wrapping_add(1013904223);
    let mut pz = z.wrapping_mul(1664525).wrapping_add(1013904223);
    px = px.wrapping_add(py.wrapping_mul(pz));
    py = py.wrapping_add(pz.wrapping_mul(px));
    pz = pz.wrapping_add(px.wrapping_mul(py));
    px ^= (px as u32 >> 16) as i32;
    py ^= (py as u32 >> 16) as i32;
    pz ^= (pz as u32 >> 16) as i32;
    px = px.wrapping_add(py.wrapping_mul(pz));
    py = py.wrapping_add(pz.wrapping_mul(px));
    pz = pz.wrapping_add(px.wrapping_mul(py));
    px
}

/// A number from 0 up to 1 made from the top 24 bits of a hash.
fn to_unit(hash: i32) -> f64 {
    ((hash as u32 >> 8) as f64) / 16_777_216.0
}

/// Perlin's fade curve, flat at both ends.
fn fade(t: f64) -> f64 {
    t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
}

/// A blend of two numbers.
fn blend(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

/// A value noise corner's number: the hash's first value, from 0 up to 1.
fn corner(x: i32, y: i32, z: i32) -> f64 {
    to_unit(lattice(x, y, z))
}

/// The engine library's value noise in 3D, from 0 to 1.
pub fn value3(px: f64, py: f64, pz: f64) -> f64 {
    let fx = px.floor();
    let fy = py.floor();
    let fz = pz.floor();
    let u = fade(px - fx);
    let v = fade(py - fy);
    let w = fade(pz - fz);
    let (ix, iy, iz) = (fx as i32, fy as i32, fz as i32);
    blend(
        blend(
            blend(corner(ix, iy, iz), corner(ix + 1, iy, iz), u),
            blend(corner(ix, iy + 1, iz), corner(ix + 1, iy + 1, iz), u),
            v,
        ),
        blend(
            blend(corner(ix, iy, iz + 1), corner(ix + 1, iy, iz + 1), u),
            blend(
                corner(ix, iy + 1, iz + 1),
                corner(ix + 1, iy + 1, iz + 1),
                u,
            ),
            v,
        ),
        w,
    )
}

/// The height's factor of the wind, from 1 at the top to `1 - ground` at the ground.
pub fn profile(settings: &Settings, y: f64) -> f64 {
    1.0 - settings.ground * (-(y.max(0.0)) / GROUND_HEIGHT).exp()
}

/// The longest that one long gust and the calm after it last, in seconds.
fn surge_longest(settings: &Settings) -> f64 {
    SURGE_RISE + settings.surge_hold * (1.0 + SURGE_SPREAD) + SURGE_FALL + SURGE_REST
}

/// The long gust that blows at the settings' time, across the ground in meters a second. A slot's
/// gust ends before the next slot starts, so only the gust of the time's own slot blows. Its start
/// within the slot, its hold and its heading come from the integer hashes that the shaders use.
pub fn surge(settings: &Settings) -> [f64; 2] {
    if settings.surge_strength <= 0.0 {
        return [0.0, 0.0];
    }
    let longest = surge_longest(settings);
    let cycle = settings.surge_every.max(longest);
    let k = (settings.time / cycle).floor() as i32;
    let seed = settings.seed.floor() as i32;
    let offset = to_unit(lattice(k, 1, seed));
    let stretch = to_unit(lattice(k, 2, seed));
    let veer = to_unit(lattice(k, 3, seed));
    let start = k as f64 * cycle + offset * (cycle - longest);
    let hold = settings.surge_hold * (1.0 + SURGE_SPREAD * (2.0 * stretch - 1.0));
    let side = if k & 1 == 0 { 1.0 } else { -1.0 };
    let heading = settings.heading
        + settings.surge_turn * side * (SURGE_LEAST_TURN + (1.0 - SURGE_LEAST_TURN) * veer);
    let age = settings.time - start;
    let rise = (age / SURGE_RISE).clamp(0.0, 1.0);
    let fall = ((SURGE_RISE + hold + SURGE_FALL - age) / SURGE_FALL).clamp(0.0, 1.0);
    let level = rise.min(fall);
    if level <= 0.0 {
        return [0.0, 0.0];
    }
    // The gust's pulse: a slow noise in time from 0.8 to 1.2.
    let at = settings.time * 1.3;
    let whole = at.floor();
    let f = at - whole;
    let a = to_unit(lattice(whole as i32, 4, seed));
    let b = to_unit(lattice(whole as i32 + 1, 4, seed));
    let strength =
        level * settings.surge_strength * (0.8 + 0.4 * blend(a, b, f * f * (3.0 - 2.0 * f)));
    [heading.cos() * strength, heading.sin() * strength]
}

/// The stream function of the swirl, in noise cells, at a place and a time.
fn stream(settings: &Settings, x: f64, y: f64, z: f64) -> f64 {
    let drift = settings.swirl_drift * settings.time;
    value3(
        x * settings.swirl_scale + drift + settings.seed,
        y * settings.swirl_scale,
        z * settings.swirl_scale + drift * 0.5,
    )
}

/// The air's velocity at a world place, in meters a second, written into `out` as `[x, y, z]`.
pub fn velocity(settings: &Settings, ring: &[Slot; RING_SLOTS], p: [f64; 3], out: &mut [f64; 3]) {
    let [x, y, z] = p;
    let height = profile(settings, y);
    let cos = settings.heading.cos();
    let sin = settings.heading.sin();
    let mut vx = cos * settings.speed * height;
    let mut vz = sin * settings.speed * height;

    // The long gust blows the same at every place.
    let [sx, sz] = surge(settings);
    vx += sx * height;
    vz += sz * height;

    // The gust: a wave of turns that travels along the heading. The turns are rings about the
    // gust's center and depend only on the distance to it, so a ring of air turns without piling up.
    let travel = settings.gust_speed * settings.time;
    let gx = x - cos * travel;
    let gz = z - sin * travel;
    let radius = settings.gust_radius;
    let distance = (gx * gx + gz * gz).sqrt() / radius;
    let reach = distance * distance;
    if reach < 9.0 {
        let envelope = (-reach).exp()
            * (distance * settings.gust_wave).cos()
            * settings.gust_strength
            * height;
        vx += (gz / radius) * envelope;
        vz -= (gx / radius) * envelope;
    }

    // The swirl: the curl of one stream function in the ground plane. The function varies slowly,
    // so a short step measures the slope.
    let step = CURL_STEP / settings.swirl_scale;
    let front = stream(settings, x, y, z + step);
    let back = stream(settings, x, y, z - step);
    let right = stream(settings, x + step, y, z);
    let left = stream(settings, x - step, y, z);
    vx += ((front - back) / (2.0 * step)) * settings.swirl * height;
    vz -= ((right - left) / (2.0 * step)) * settings.swirl * height;

    // The pushes and the gust: a vortex about each push, which fades as it ages, and a wave about a
    // center that travels along the heading for the gust.
    for (i, slot) in ring.iter().enumerate() {
        if slot.strength == 0.0 {
            continue;
        }
        let mut dx = x - slot.x;
        let mut dz = z - slot.z;
        let mut radius = settings.push_radius;
        let mut turn = 0.0;
        if i == GUST_SLOT {
            let age = settings.time - slot.born;
            let travel = settings.gust_speed * age;
            dx -= cos * travel;
            dz -= sin * travel;
            radius = settings.gust_radius;
            let distance = (dx * dx + dz * dz).sqrt() / radius;
            let reach = distance * distance;
            if reach < 9.0 {
                turn = (-reach).exp() * (distance * settings.gust_wave).cos();
            }
        } else {
            let age = settings.time - slot.born;
            if (0.0..=PUSH_LIFE).contains(&age) {
                let fade_out = 1.0 - age / PUSH_LIFE;
                let reach = radius * radius;
                turn = (-(dx * dx + dz * dz) / reach).exp() * fade_out;
            }
        }
        if turn == 0.0 {
            continue;
        }
        let strength = slot.strength * turn * height;
        vx += (dz / radius) * strength;
        vz -= (dx / radius) * strength;
    }

    out[0] = vx;
    out[1] = 0.0;
    out[2] = vz;
}
