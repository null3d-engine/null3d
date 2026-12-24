//! The wind add-on's analytic field as a WebAssembly module for the engine's job workers.
//!
//! A page asks for the air at many places, and a task in a job worker works each of them out here.
//! The formula is the one that the add-on keeps in TypeScript for its tests and for a page's reads
//! outside a frame, and the one that the grid's shaders hold, so the three agree.
//!
//! The module imports nothing. It exports its memory and these functions:
//!
//! - `request(length)` makes room for a request of `length` bytes and returns where it starts.
//! - `probe()` works out the air at each place that the request names. The request is the place
//!   count as a 32-bit float, then seventeen 32-bit floats, then sixteen floats for the ring of
//!   pushes and the gust, then three 32-bit floats for each place. The seventeen are the base wind's
//!   speed, heading, ground share and seed, the gust's strength, radius, wave and speed, the
//!   swirl's strength, size and drift, how wide a push turns the air, the time, and the long gusts'
//!   strength, time from one to the next, hold and turn. It returns 0 on
//!   success, 1 when the request is too short, and 2 when the answer is larger than the module
//!   holds.
//! - `response()` and `response_length()` give the last answer: three 32-bit floats for each place,
//!   the air's velocity across the ground in the first and third and its rise, which is zero, in the
//!   second.
//! - `wind_state()` gives the 33 64-bit floats of the synchronous field: seventeen settings in the
//!   request's order, then four ring slots. The add-on writes them when its settings change.
//! - `wind_sample(x, y, z, time)` works out one place from that state and returns a pointer to its
//!   three 64-bit velocity values.
//! - `wind_update(...)` builds the solver's 32 uniform values from that state and the frame's step,
//!   camera and box, writes the time the air has run to, and returns the number of runs the frame
//!   owes. Its pointers are `wind_values()` and `wind_solved()`.
//!
//! The module keeps its buffers made once, so a call in every frame allocates nothing.

use std::cell::{Cell, RefCell};

/// The bytes of the request buffer, which holds about five thousand places.
const CAPACITY: usize = 1 << 16;

/// The floats before the places: the settings and the time, then the ring.
const HEADER_FLOATS: usize = 17 + 16;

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

/// A buffer of bytes, aligned so that a caller may write whole numbers into it.
#[repr(C, align(16))]
struct Aligned([u8; CAPACITY]);

thread_local! {
    static REQUEST: RefCell<Aligned> = const { RefCell::new(Aligned([0; CAPACITY])) };
    static RESPONSE: RefCell<Aligned> = const { RefCell::new(Aligned([0; CAPACITY])) };
    static ANSWER_LENGTH: Cell<usize> = const { Cell::new(0) };
}

/// Makes room for a request of `length` bytes and returns where it starts, or zero when the request
/// is larger than the buffer.
#[unsafe(no_mangle)]
pub extern "C" fn request(length: usize) -> *mut u8 {
    if length > CAPACITY {
        return std::ptr::null_mut();
    }
    REQUEST.with_borrow_mut(|buffer| buffer.0.as_mut_ptr())
}

/// Gives the last answer's first byte.
#[unsafe(no_mangle)]
pub extern "C" fn response() -> *const u8 {
    RESPONSE.with_borrow(|buffer| buffer.0.as_ptr())
}

/// Gives the last answer's length in bytes.
#[unsafe(no_mangle)]
pub extern "C" fn response_length() -> usize {
    ANSWER_LENGTH.with(Cell::get)
}

/// Reads a 32-bit float from a byte slice at `at`.
fn read_f32(bytes: &[u8], at: usize) -> f64 {
    f32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]) as f64
}

/// Writes a 32-bit float into a byte slice at `at`.
fn write_f32(bytes: &mut [u8], at: usize, value: f64) {
    bytes[at..at + 4].copy_from_slice(&(value as f32).to_le_bytes());
}

/// Works out the air at each place that the request names, and writes the answer.
///
/// The request is the place count as a 32-bit float, then seventeen 32-bit floats: the settings, the
/// time, then the ring's four slots, then three 32-bit floats for each place. The answer is three
/// 32-bit floats for each place.
#[unsafe(no_mangle)]
pub extern "C" fn probe() -> i32 {
    REQUEST.with_borrow(|request| {
        let bytes = &request.0;
        let count = read_f32(bytes, 0) as usize;
        let header = 4 + HEADER_FLOATS * 4;
        let needed = header + count * 12;
        if needed > CAPACITY {
            return 2;
        }
        let mut settings = Settings::default();
        let at = |i: usize| read_f32(bytes, 4 + i * 4);
        settings.speed = at(0);
        settings.heading = at(1);
        settings.ground = at(2);
        settings.seed = at(3);
        settings.gust_strength = at(4);
        settings.gust_radius = at(5);
        settings.gust_wave = at(6);
        settings.gust_speed = at(7);
        settings.swirl = at(8);
        settings.swirl_scale = at(9);
        settings.swirl_drift = at(10);
        settings.push_radius = at(11);
        settings.time = at(12);
        settings.surge_strength = at(13);
        settings.surge_every = at(14);
        settings.surge_hold = at(15);
        settings.surge_turn = at(16);
        let mut ring = [Slot::default(); RING_SLOTS];
        for (i, slot) in ring.iter_mut().enumerate() {
            let base = SETTINGS_FLOATS + i * SLOT_FLOATS;
            slot.x = at(base);
            slot.z = at(base + 1);
            slot.strength = at(base + 2);
            slot.born = at(base + 3);
        }
        RESPONSE.with_borrow_mut(|response| {
            let answer = &mut response.0;
            let mut p = [0.0f64; 3];
            let mut v = [0.0f64; 3];
            for i in 0..count {
                let base = header + i * 12;
                p[0] = read_f32(bytes, base);
                p[1] = read_f32(bytes, base + 4);
                p[2] = read_f32(bytes, base + 8);
                velocity(&settings, &ring, p, &mut v);
                write_f32(answer, i * 12, v[0]);
                write_f32(answer, i * 12 + 4, v[1]);
                write_f32(answer, i * 12 + 8, v[2]);
            }
        });
        ANSWER_LENGTH.with(|length| length.set(count * 12));
        0
    })
}

/// The floats of the synchronous field: the settings, then the ring.
const STATE_FLOATS: usize = SETTINGS_FLOATS + RING_SLOTS * SLOT_FLOATS;

/// The floats of a capture pass's values.
const VALUES_FLOATS: usize = 32;

/// A fixed buffer of 64-bit numbers, aligned for the add-on's views.
#[repr(C, align(8))]
struct Floats<const N: usize>([f64; N]);

thread_local! {
    static STATE: RefCell<Floats<STATE_FLOATS>> = const { RefCell::new(Floats([0.0; STATE_FLOATS])) };
    static VALUES: RefCell<Floats<VALUES_FLOATS>> = const { RefCell::new(Floats([0.0; VALUES_FLOATS])) };
    static SAMPLE: RefCell<Floats<4>> = const { RefCell::new(Floats([0.0; 4])) };
    static SOLVED: RefCell<Floats<1>> = const { RefCell::new(Floats([0.0; 1])) };
}

/// The address of the synchronous field's settings and ring, for the add-on to write.
#[unsafe(no_mangle)]
pub extern "C" fn wind_state() -> *mut f64 {
    STATE.with_borrow_mut(|state| state.0.as_mut_ptr())
}

/// The address of the solver's 32 uniform values.
#[unsafe(no_mangle)]
pub extern "C" fn wind_values() -> *const f64 {
    VALUES.with_borrow(|values| values.0.as_ptr())
}

/// The address of the time the air has run to.
#[unsafe(no_mangle)]
pub extern "C" fn wind_solved() -> *const f64 {
    SOLVED.with_borrow(|out| out.0.as_ptr())
}

/// Reads the settings and ring that the add-on wrote.
fn read_state() -> (Settings, [Slot; RING_SLOTS]) {
    STATE.with_borrow(|state| {
        let f = &state.0;
        let settings = Settings {
            speed: f[0],
            heading: f[1],
            ground: f[2],
            seed: f[3],
            gust_strength: f[4],
            gust_radius: f[5],
            gust_wave: f[6],
            gust_speed: f[7],
            swirl: f[8],
            swirl_scale: f[9],
            swirl_drift: f[10],
            push_radius: f[11],
            time: f[12],
            surge_strength: f[13],
            surge_every: f[14],
            surge_hold: f[15],
            surge_turn: f[16],
        };
        let mut ring = [Slot::default(); RING_SLOTS];
        for (i, slot) in ring.iter_mut().enumerate() {
            let at = SETTINGS_FLOATS + i * SLOT_FLOATS;
            slot.x = f[at];
            slot.z = f[at + 1];
            slot.strength = f[at + 2];
            slot.born = f[at + 3];
        }
        (settings, ring)
    })
}

/// Works out the air at one place from the synchronous state and returns the address of its three
/// values: the velocity across the ground in the first and third, and zero in the second.
#[unsafe(no_mangle)]
pub extern "C" fn wind_sample(x: f64, y: f64, z: f64, time: f64) -> *const f64 {
    let (mut settings, ring) = read_state();
    settings.time = time;
    let mut out = [0.0f64; 3];
    velocity(&settings, &ring, [x, y, z], &mut out);
    SAMPLE.with_borrow_mut(|buffer| {
        buffer.0[0] = out[0];
        buffer.0[1] = out[1];
        buffer.0[2] = out[2];
        buffer.0.as_ptr()
    })
}

/// Builds the solver's 32 uniform values from the synchronous state, updates the time the air has
/// run to, and answers the number of solver runs that this frame owes. Twelve arguments carry the
/// frame's step, camera and state; the last two are 1 when the frame draws and when the engine
/// steps the sketch itself.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn wind_update(
    step_seconds: f64,
    pressure_steps: f64,
    camera_x: f64,
    camera_z: f64,
    box_size: f64,
    push_radius: f64,
    now: f64,
    solved: f64,
    drawn: i32,
    held: i32,
) -> f64 {
    let (settings, ring) = read_state();
    VALUES.with_borrow_mut(|buffer| {
        let v = &mut buffer.0;
        v[0] = step_seconds;
        v[1] = settings.speed;
        v[2] = settings.heading;
        v[3] = pressure_steps + settings.ground / GROUND_PACK;
        v[4] = settings.gust_strength;
        v[5] = settings.gust_radius;
        v[6] = settings.gust_wave;
        v[7] = settings.gust_speed;
        v[8] = settings.swirl;
        v[9] = settings.swirl_scale;
        v[10] = settings.swirl_drift;
        v[11] = settings.seed;
        for (i, slot) in ring.iter().enumerate() {
            let at = 12 + i * SLOT_FLOATS;
            v[at] = slot.x;
            v[at + 1] = slot.z;
            v[at + 2] = slot.strength;
            v[at + 3] = slot.born;
        }
        v[28] = camera_x - box_size / 2.0;
        v[29] = camera_z - box_size / 2.0;
        v[30] = box_size;
        v[31] = push_radius;
    });
    // The time the air has run to stays as it was when the frame owes no runs.
    SOLVED.with_borrow_mut(|out| out.0[0] = solved);
    if drawn == 0 {
        return 0.0;
    }
    // The sketch time is a sum of frame times, so a frame that owes exactly one step can read a
    // hair under it. A held frame runs at most ten seconds of air, and a live frame at most the
    // cycles of one live frame's span.
    let owed = ((now - solved) / step_seconds + 1e-6).floor();
    if owed <= 0.0 {
        return 0.0;
    }
    let most = if held != 0 {
        (MAX_AIR_SECONDS / step_seconds + 1e-6).floor().max(1.0)
    } else {
        (LIVE_FRAME_SECONDS / step_seconds + 1e-6).floor() + 1.0
    };
    let cycles = owed.min(most);
    let next = if owed > most {
        now
    } else {
        solved + cycles * step_seconds
    };
    SOLVED.with_borrow_mut(|out| out.0[0] = next);
    cycles * (pressure_steps + 2.0)
}

/// The ground setting's pack divisor: its whole part is the pressure count and its fraction is
/// the ground's share.
const GROUND_PACK: f64 = 100.0;
/// The most air that a held frame runs, in seconds.
const MAX_AIR_SECONDS: f64 = 10.0;
/// The longest frame whose air a live frame always runs in full, in seconds.
const LIVE_FRAME_SECONDS: f64 = 1.0 / 15.0;

#[cfg(test)]
mod tests {
    use super::*;

    fn settings() -> Settings {
        Settings {
            speed: 4.0,
            heading: 0.0,
            ground: 0.65,
            gust_strength: 3.5,
            gust_radius: 14.0,
            gust_wave: 2.0,
            gust_speed: 6.0,
            push_radius: 6.0,
            swirl: 1.6,
            swirl_scale: 0.06,
            swirl_drift: 0.5,
            seed: 0.0,
            time: 0.0,
            surge_strength: 0.0,
            surge_every: 13.0,
            surge_hold: 4.5,
            surge_turn: 1.2,
        }
    }

    #[test]
    fn the_noise_is_the_engine_librarys_value_noise() {
        // The value that the WGSL library and the add-on's TypeScript form give at the origin.
        assert!((value3(0.0, 0.0, 0.0) - 0.608_151_853_1).abs() < 1e-9);
    }

    #[test]
    fn the_air_follows_the_heading_and_slows_at_the_ground() {
        let ring = [Slot::default(); RING_SLOTS];
        let mut out = [0.0; 3];
        let mut s = settings();
        s.gust_strength = 0.0;
        s.swirl = 0.0;
        velocity(&s, &ring, [1.0, 100.0, 0.0], &mut out);
        assert!((out[0] - 4.0).abs() < 1e-12);
        assert_eq!(out[1], 0.0);
        assert!(out[2].abs() < 1e-12);
        velocity(&s, &ring, [1.0, 0.0, 0.0], &mut out);
        assert!((out[0] - 4.0 * 0.35).abs() < 1e-12);
    }

    #[test]
    fn a_push_turns_the_air_and_fades_over_its_life() {
        let mut ring = [Slot::default(); RING_SLOTS];
        ring[0] = Slot {
            x: 0.0,
            z: 0.0,
            strength: 2.5,
            born: 1.0,
        };
        let mut s = settings();
        s.gust_strength = 0.0;
        s.swirl = 0.0;
        s.time = 1.5;
        let mut near = [0.0; 3];
        velocity(&s, &ring, [1.0, 100.0, 0.0], &mut near);
        assert!(near[2].abs() > 0.1);
        s.time = 5.0;
        let mut gone = [0.0; 3];
        velocity(&s, &ring, [1.0, 100.0, 0.0], &mut gone);
        assert!(gone[2].abs() < 1e-9);
    }

    /// The first time, in tenths of a second, at which a long gust blows at full strength.
    fn first_gust(settings: &Settings) -> f64 {
        let mut probe = *settings;
        for tenth in 0..600 {
            probe.time = tenth as f64 / 10.0;
            let [x, z] = surge(&probe);
            if x.hypot(z) > 0.75 * probe.surge_strength {
                return probe.time;
            }
        }
        panic!("no long gust blew in a minute");
    }

    #[test]
    fn a_long_gust_blows_the_same_everywhere_and_calms_between_gusts() {
        let mut s = settings();
        s.surge_strength = 8.0;
        s.speed = 0.0;
        s.gust_strength = 0.0;
        s.swirl = 0.0;
        let ring = [Slot::default(); RING_SLOTS];
        let mut calm = 0;
        let mut strongest = 0.0f64;
        for tenth in 0..1200 {
            s.time = tenth as f64 / 10.0;
            let mut here = [0.0; 3];
            let mut there = [0.0; 3];
            velocity(&s, &ring, [0.0, 100.0, 0.0], &mut here);
            velocity(&s, &ring, [57.0, 100.0, -31.0], &mut there);
            assert!((here[0] - there[0]).abs() < 1e-9 && (here[2] - there[2]).abs() < 1e-9);
            let speed = here[0].hypot(here[2]);
            assert!(speed <= 1.2 * s.surge_strength + 1e-9);
            strongest = strongest.max(speed);
            if speed == 0.0 {
                calm += 1;
            }
        }
        assert!(strongest > 0.9 * s.surge_strength);
        // The calm between gusts takes at least a quarter of the time at the default settings.
        assert!(calm > 300, "calm for {calm} of 1200 tenths");
    }

    #[test]
    fn the_answer_holds_three_floats_for_each_place() {
        // Two places at the origin's height, through the buffer interface.
        let mut bytes = [0u8; 4 + HEADER_FLOATS * 4 + 24];
        write_f32(&mut bytes, 0, 2.0);
        // A long gust blows at the request's time, so its four numbers reach the answer too.
        let mut s = settings();
        s.surge_strength = 6.0;
        s.time = first_gust(&s);
        let values = [
            s.speed,
            s.heading,
            s.ground,
            s.seed,
            s.gust_strength,
            s.gust_radius,
            s.gust_wave,
            s.gust_speed,
            s.swirl,
            s.swirl_scale,
            s.swirl_drift,
            s.push_radius,
            s.time,
            s.surge_strength,
            s.surge_every,
            s.surge_hold,
            s.surge_turn,
        ];
        for (i, v) in values.iter().enumerate() {
            write_f32(&mut bytes, 4 + i * 4, *v);
        }
        // The ring stays zero, so only the steady field moves the air.
        for (i, place) in [[1.0f32, 10.0, 2.0], [-3.0, 4.0, 9.0]].iter().enumerate() {
            let base = 4 + HEADER_FLOATS * 4 + i * 12;
            write_f32(&mut bytes, base, place[0] as f64);
            write_f32(&mut bytes, base + 4, place[1] as f64);
            write_f32(&mut bytes, base + 8, place[2] as f64);
        }
        REQUEST.with_borrow_mut(|request| request.0[..bytes.len()].copy_from_slice(&bytes));
        assert_eq!(probe(), 0);
        let mut first = [0.0f64; 3];
        let mut second = [0.0f64; 3];
        let ring = [Slot::default(); RING_SLOTS];
        velocity(&s, &ring, [1.0, 10.0, 2.0], &mut first);
        velocity(&s, &ring, [-3.0, 4.0, 9.0], &mut second);
        RESPONSE.with_borrow(|response| {
            for (i, want) in [first[0], 0.0, first[2], second[0], 0.0, second[2]]
                .iter()
                .enumerate()
            {
                let got = read_f32(&response.0, i * 4);
                assert!((got - want).abs() < 1e-4, "float {i}: {got} against {want}");
            }
        });
    }

    #[test]
    fn a_request_larger_than_the_buffer_answers_two() {
        let mut bytes = [0u8; 4];
        // A count far past the buffer's capacity.
        write_f32(&mut bytes, 0, CAPACITY as f64);
        REQUEST.with_borrow_mut(|request| request.0[..4].copy_from_slice(&bytes));
        assert_eq!(probe(), 2);
    }

    #[test]
    fn sampling_leaves_the_solved_time_in_place() {
        let s = settings();
        STATE.with_borrow_mut(|state| {
            let f = &mut state.0;
            f[0] = s.speed;
            f[1] = s.heading;
            f[2] = s.ground;
            f[3] = s.seed;
            f[4] = s.gust_strength;
            f[5] = s.gust_radius;
            f[6] = s.gust_wave;
            f[7] = s.gust_speed;
            f[8] = s.swirl;
            f[9] = s.swirl_scale;
            f[10] = s.swirl_drift;
            f[11] = s.push_radius;
            f[12] = s.time;
            f[13] = s.surge_strength;
            f[14] = s.surge_every;
            f[15] = s.surge_hold;
            f[16] = s.surge_turn;
        });
        let steps = wind_update(0.033, 16.0, 0.0, 0.0, 128.0, 6.0, 1.0, 0.0, 1, 0);
        assert!(steps > 0.0);
        let solved = SOLVED.with_borrow(|out| out.0[0]);
        assert!(solved > 0.0);
        let _ = wind_sample(1.0, 2.0, 3.0, 1.0);
        assert_eq!(SOLVED.with_borrow(|out| out.0[0]), solved);
    }
}
