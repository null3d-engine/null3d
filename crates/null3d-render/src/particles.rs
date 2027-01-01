//! Particle systems, which the particles add-on drives. A system is a scene object, whose material
//! has [`Shading::Particle`](crate::materials::Shading::Particle), and a table of particle records
//! in engine memory, which the sketch's thread writes. The object gives the system its place in the
//! world, its culling sphere, its layers and its place among the transparent pass's sorted objects;
//! the records give its particles.
//!
//! # Records
//!
//! A record is [`RECORD_BYTES`] bytes: the particle's birth place in the object's space and its
//! birth time in the system's seconds, its start velocity, and its lifetime as a 16-bit float
//! above a 16-bit seed. The sketch writes a particle's record once, when it is born, and marks the
//! range it wrote. The vertex shader works out each particle at its age in every frame, so a frame
//! uploads only the records of the particles born since the frame before.
//!
//! # Values
//!
//! The system's values ([`PARAM_FLOATS`] floats) hold its motion and its look: gravity, drag,
//! wind, turbulence, the ground, sizes, spin, the flipbook, the facing, the colours and the curves
//! over life. The sketch writes them and marks them, and a frame uploads them when they changed.
//! After them come the values that the sketch writes each frame: the system's time, how many
//! records the draw reads, and the rebase: a record and a shift in seconds. Birth times are 32-bit
//! floats, so the sketch moves the time that they count from now and then. It rewrites the records
//! a share per frame, and meanwhile the shader takes the shift off the birth times of the records
//! from that one up, so no frame uploads every record.
//!
//! # Drawing
//!
//! The sorted pass draws a system's object with one draw of six vertices for each record it reads,
//! from the system's own vertex buffer of records. Its bind groups are the view's frame group, the
//! system's group of its values, of a block for each view and of its wind field, the view's group
//! of its depth copy for soft particles, and the map's group of the material's maps, a flipbook
//! among them. Each view's block holds the object's world matrix moved by its cell's offset from
//! that view's camera, so particles keep their precision far from the world's origin as objects do.
//!
//! # Wind
//!
//! A system may name a field of air, as the wind add-on's field is. The sketch writes the field's
//! texture, box and steady settings among the system's values each frame, and the vertex shader
//! samples the field once for each particle. The field's air replaces the fixed wind: the flight
//! runs in still air, and the air where the particle passes adds its own displacement and velocity.
//! A system without a field binds one texel and takes no read. The events' closed form samples the
//! analytic field instead of the grid, as a reader does on a device that keeps no grid.
//!
//! # Strips
//!
//! The particles of a system with the joined shadings draw as one strip: each instance is the
//! stretch between two records that follow each other in the ring. The shader reads four records,
//! the two ends and a neighbor of each. A vertex buffer cannot wrap around, so the GPU's copy of the
//! ring holds the last record again before its first, and the first two again after its last. A
//! strip whose emitter follows an object also writes one record ahead of its births in each frame,
//! at the emitter itself, so the strip reaches the object between two births.
//!
//! # Light from particles
//!
//! A system may carry point lights, as sparks and embers do. Each frame, [`ParticleTable::carried`]
//! gives each light the place and the color of one particle, and the caller writes them to the
//! scene's lights. The ring's records are shared out evenly between the lights, so each light keeps
//! its particle until the particle's record is written again, and never jumps from one that lives.
//!
//! # Light
//!
//! A system whose material has [`Shading::ParticleLit`](crate::materials::Shading::ParticleLit)
//! takes the scene's light at each corner of its quads, in the vertex shader. That stage may read
//! no storage buffer in WebGPU's compatibility mode, so the lamps do not come from the clustered
//! light list: for each view, [`HeldLamps`] picks the strongest ones that reach the system's
//! bounding sphere, and the view's block holds them after the matrix. The shadow map, the clouds'
//! map and the probe grid come from a frame group of the lit templates' own, which exists only
//! once a lit system draws (decision record D-570).
//!
//! # Soft particles
//!
//! While a system on the scene has a soft fade, the render graph declares the depth copy pass
//! between the camera's opaque pass and its transparent pass, as it declares the transmission
//! copy: it copies the opaque depth, one texel per pixel, into a target of 32-bit floats (see
//! [`ParticleDepthCopy`]). The camera's depth group then binds the copy, and the systems' shaders
//! fade each particle where it nears the surface behind it. Other views, and frames without such
//! a system, bind one texel at the far plane, and their passes stay one render pass.

use std::collections::TryReserveError;

use null3d_core::handle::Handle;
use null3d_core::lights::{LightTable, VisibleLight, color as light_color, kind};
use null3d_core::math::invert64;
use null3d_core::scene::SceneStorage;
use null3d_core::world::MATRIX_FLOATS;
use null3d_gpu::caps::OFFSET_ALIGNMENT;
use null3d_gpu::drawlist::{
    DrawList, Op, address, buffer_usage as usage, compare, filter, format, layout as bind_layout,
    resource_kind, state_flags, template, texture_usage, view as view_dimension,
};

use crate::frame::{RecordError, SceneSettings, UploadArena};
use crate::id_table::IdRow;
use crate::materials::{MapSlot, Shading};
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};
use crate::view::{MAX_VIEWS, ViewFrame, ViewId};

/// Bytes of one particle's record.
pub const RECORD_BYTES: u32 = 32;
/// 32-bit words of one particle's record.
pub const RECORD_WORDS: usize = (RECORD_BYTES / 4) as usize;
/// Floats that one birth's parameters take in the block that the sketch writes: the birth place,
/// the birth time, the velocity, the lifetime and the seed.
pub const BIRTH_FLOATS: usize = 9;
/// Floats of a system's values, which its shader reads as a uniform block.
pub const PARAM_FLOATS: usize = 156;
/// Floats that the sketch writes in every frame, after the values: the system's time in seconds,
/// the number of records the draw reads, the first record whose birth time still counts from the
/// old time base, the seconds that the shader takes off such birth times, and the number of the
/// system's wind texture, 0 for none, which only the engine reads.
pub const FRAME_FLOATS: usize = 5;
/// The place of the wind texture's number among the frame's values.
const FRAME_WIND_TEXTURE: usize = 4;
/// Bytes of a view's block of a system, at an aligned place for its dynamic offset.
pub const VIEW_BLOCK_BYTES: u32 = OFFSET_ALIGNMENT;
/// Bytes of a view's block that a frame writes: the object's three matrix rows, then the clock.
const VIEW_WRITTEN_BYTES: usize = 64;
/// The most lamps that light one system in one view.
pub const MAX_LAMPS: usize = 8;
/// Floats of one lamp in a view's block: three vectors, as `ParticleLamp` of the shader.
const LAMP_FLOATS: usize = 12;
/// Floats of a lit view's lamps: each lamp's vectors, then the cosines where their penumbras start.
const LAMPS_FLOATS: usize = MAX_LAMPS * LAMP_FLOATS + MAX_LAMPS;
/// Bytes of a lit system's view block that the shader reads.
const LIT_WRITTEN_BYTES: usize = VIEW_WRITTEN_BYTES + LAMPS_FLOATS * 4;
/// Bytes between two views' blocks of a lit system.
const LIT_BLOCK_BYTES: u32 = (LIT_WRITTEN_BYTES as u32).next_multiple_of(OFFSET_ALIGNMENT);
/// The nearest that a lamp counts to a system when the lamps are weighed, in meters, so a system
/// around a lamp weighs it by its brightness.
const LAMP_NEAREST: f32 = 0.5;
/// The change of a lamp's share in one frame, while more lamps reach a system than it takes.
const LAMP_STEP: f32 = 1.0 / 16.0;
/// How much more a lamp that lights the system already weighs, so two lamps of about the same weight
/// do not trade places in every frame.
const LAMP_HOLD: f32 = 1.25;
/// The most particle systems that a scene holds at once.
pub const MAX_SYSTEMS: usize = 256;
/// The most records of one system.
pub const MAX_RECORDS: u32 = 1 << 22;
/// The ranges of records that a system keeps apart before it merges them.
const RANGES: usize = 4;
/// The place of the soft fade's distance among a system's values.
const SOFTNESS: usize = 15;
/// The places of the two start colors among a system's values, and of its color and alpha over
/// life, four floats for each of [`CURVE_STEPS`] steps.
const COLORS: usize = 32;
/// The place of a system's opacity among its values.
const OPACITY: usize = 30;
const COLOR_CURVE: usize = 48;
const CURVE_STEPS: usize = 16;
/// The most lights that one system carries.
pub const MAX_CARRIED: usize = 16;
/// The place of the records of a joined system's ring among its values, 0 for a system of quads.
const STRIP: usize = 152;
/// The records that the GPU's copy of a joined system's ring holds before its first and after its
/// last.
const RING_BEFORE: u32 = 1;
const RING_AFTER: u32 = 2;
/// The format of the copy of the opaque depth that soft particles read.
pub(crate) const DEPTH_COPY_FORMAT: u32 = format::R32_FLOAT;

// The emitter's block: the numbers that the sketch writes, and the core reads, for one system.
// The frame's numbers and the matrices come first, at the places below; then a row for each burst
// and each sub-emitter; then the emitter's fixed settings. The block is sized once, at configure,
// and never grows, so its address stays valid.

/// Floats before the bursts' and sub-emitters' rows.
pub const EMITTER_HEADER_FLOATS: usize = 88;
/// Floats of one burst's or one sub-emitter's row.
pub const EMITTER_ROW_FLOATS: usize = 4;
/// Floats of the emitter's fixed settings, after the rows.
pub const EMITTER_FIXED_FLOATS: usize = 76;
/// Floats of one sub-emitter's inverse world matrix.
pub const EMITTER_SUB_MATRIX_FLOATS: usize = 16;
/// The births per second of the frame.
const E_RATE: usize = 0;
/// 0 to stop emitting, 1 to emit.
const E_EMITTING: usize = 1;
/// The frame's span in seconds.
const E_FROM: usize = 2;
const E_TO: usize = 3;
/// The system's time in seconds, where a sub-emitter's burst is born.
const E_TIME: usize = 4;
/// 1 on the first frame of a prewarmed system.
const E_PREWARM: usize = 5;
/// A burst's own place and velocity: whether each is given, then its three numbers.
const E_AT_FLAG: usize = 6;
const E_AT: usize = 7;
const E_VELOCITY_FLAG: usize = 10;
const E_VELOCITY: usize = 11;
/// The counts of the burst and sub-emitter rows.
const E_BURSTS: usize = 14;
const E_SUBS: usize = 15;
/// The followed object's world matrix in the frame before and in this frame, and the system's
/// inverse world matrix.
const E_LAST: usize = 16;
const E_NOW: usize = 32;
const E_TO_LOCAL: usize = 48;
/// The system's world matrix, for a sub-emitter's event.
const E_WORLD: usize = 64;
/// The births' merged box: the low corner, then the high corner.
const E_BOX: usize = 80;
/// The particles emitted so far.
const E_EMITTED: usize = 86;
/// The first burst's row.
pub const EMITTER_ROWS: usize = 88;
/// The emitter's fixed settings, after the rows: the seed, the shape, the ranges, the velocity,
/// the direction's frame, the span of emission, and the motion.
const F_SEED: usize = 0;
const F_SHAPE: usize = 1;
const F_RADIUS: usize = 2;
const F_SURFACE: usize = 3;
const F_ANGLE: usize = 4;
const F_SIZE: usize = 5;
const F_SPEED: usize = 8;
const F_LIFE: usize = 10;
const F_VELOCITY_FLAG: usize = 12;
const F_VELOCITY: usize = 13;
const F_FRAME: usize = 16;
const F_SPREAD: usize = 25;
const F_DURATION: usize = 26;
const F_LOOP: usize = 27;
const F_FOLLOW: usize = 28;
const F_MOTION: usize = 29;
/// The field's numbers in the emitter's fixed settings: the sketch time, the box's near corner in
/// world meters and its width, 1 for a system with a field, then the air's five vectors. The events'
/// analytic field needs the time and the air; the box is kept beside them for the sketch.
const F_WIND: usize = 48;
const E_WIND_TIME: usize = 0;
const E_WIND_STRENGTH: usize = 4;
const E_WIND_BASE: usize = 5;
const E_WIND_GUST: usize = 9;
const E_WIND_SWIRL: usize = 13;
const E_WIND_SENT: usize = 17;
const E_WIND_SURGE: usize = 21;
/// The shape codes that the sketch writes.
const SHAPE_SPHERE: u32 = 1;
const SHAPE_CONE: u32 = 2;
const SHAPE_BOX: u32 = 3;
const SHAPE_DISC: u32 = 4;
/// The ground's modes, as the shaders read them.
const GROUND_NONE: u32 = 0;
const GROUND_KILL: u32 = 1;
const GROUND_STICK: u32 = 3;
/// Whole seconds of a system's time after which its time base moves.
const REBASE_AFTER: f64 = 1024.0;
/// Records whose birth times one frame moves to the new time base, while the base moves.
const REBASE_RECORDS: u32 = 16_384;
/// Floats of a pending sub-emitter event: its time and sub-emitter, then the particle's numbers.
const EVENT_FLOATS: usize = 2 + PARTICLE_FLOATS;
/// The pending sub-emitter events that a system makes room for at first, before it doubles them.
const FIRST_EVENTS: usize = 64;
/// The random channels of a particle: its speed, shape, direction, place in a box, and lifetime.
const ROLL_SPEED: usize = 0;
const ROLL_U: usize = 1;
const ROLL_W: usize = 2;
const ROLL_R: usize = 3;
const ROLL_ANGLE: usize = 4;
const ROLL_BOX_Y: usize = 5;
const ROLL_BOX_Z: usize = 6;
const ROLL_LIFE: usize = 7;
const ROLLS: usize = 8;
/// The places of a system's seed, a particle's number and its seed in the hash's input.
const SEED_SYSTEM: usize = 0;
const SEED_NUMBER: usize = 1;
const SEED_PARTICLE: usize = 2;
/// The places of a particle's numbers, as the motion functions read them.
const PARTICLE_BIRTH: usize = 0;
const PARTICLE_VELOCITY: usize = 3;
const PARTICLE_AGE: usize = 6;
const PARTICLE_SEED: usize = 7;
const PARTICLE_FLOATS: usize = 8;
/// The places of a flight's numbers: its start, velocity and time, the impact's time, and its end.
const FLIGHT_P: usize = 0;
const FLIGHT_V: usize = 3;
const FLIGHT_T: usize = 6;
const FLIGHT_HIT: usize = 7;
const FLIGHT_OUT_P: usize = 8;
const FLIGHT_OUT_V: usize = 11;
const FLIGHT_FLOATS: usize = 14;
/// The most bounces a particle makes off the ground, and the steps toward each impact.
const BOUNCES: usize = 2;
const IMPACT_STEPS: usize = 4;
/// Drag below which the motion is the plain ballistic one.
const LITTLE_DRAG: f64 = 1e-4;
/// The offsets of the three noise channels of the turbulence, as in the shaders.
const NOISE_CHANNELS: [f64; 9] = [0.0, 0.0, 0.0, 31.4, 17.3, 5.9, -11.7, 41.2, 23.5];
/// The frame of directions about up, for the cone.
const IDENTITY_FRAME: [f64; 9] = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
/// The seed that a particle's numbers hash with, when the sketch gives none.
const DEFAULT_SEED: u32 = 1;

/// One particle system: its object's scene slot and its records and values in engine memory.
#[derive(Debug)]
pub struct ParticleSystem {
    /// A number of its own among all the systems that the table made.
    serial: u32,
    slot: u32,
    capacity: u32,
    records: Vec<u32>,
    /// The values, then the frame's values.
    values: Vec<f32>,
    /// Ranges of records written since the last frame, as starts and ends.
    ranges: [(u32, u32); RANGES],
    range_count: usize,
    values_changed: bool,
    /// The lights that the system's particles carry: each light's row and its object.
    lights: Vec<(u32, Handle)>,
    /// The emitter that writes the frame's births, when the sketch configures one.
    emitter: Emitter,
}

/// A light that a particle carries in a frame: the light's row, its object, the particle's place in
/// the system's space before a wind field moves it, its age in seconds, and its color, black for a
/// light whose particle is not alive.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Carried {
    pub light: u32,
    pub object: Handle,
    pub place: [f64; 3],
    pub age: f64,
    pub color: [f32; 3],
}

/// How far a system's wind field moves a particle of `age` seconds that would be at `at` in the
/// world without it, and the velocity that the air gives the particle, both in the world's space:
/// zeros for a system without a field. The vertex shader moves the drawn particle the same way.
fn blown(motion: &Motion, at: [f64; 3], age: f64) -> ([f64; 3], [f64; 3]) {
    if motion.wind.strength <= 0.0 {
        return ([0.0; 3], [0.0; 3]);
    }
    let air = wind_steady(&motion.wind, [at[0], WIND_FULL_HEIGHT, at[2]]);
    // The long gust blowing now leaves the air that carries the particle over its whole age, and
    // the air that the gusts moved since its birth carries it instead.
    let surge = wind_surge(&motion.wind);
    let drift = surge_drift(&motion.wind, age, motion.drag);
    let rest = [air[0] - surge[0], air[1], air[2] - surge[1]];
    let (shift, _) = wind_shift(rest, motion.drag, age);
    let (_, gained) = wind_shift(air, motion.drag, age);
    ([shift[0] + drift[0], shift[1], shift[2] + drift[1]], gained)
}

impl ParticleSystem {
    /// What light `k` of the system's takes from its particle at the system's time.
    fn carried(&self, k: usize) -> Carried {
        let (light, object) = self.lights[k];
        let mut out = Carried {
            light,
            object,
            place: [0.0; 3],
            age: 0.0,
            color: [0.0; 3],
        };
        // The births are shared out in runs of `step`, one run for each light in turn, and a light
        // takes the first particle of its newest run.
        let count = self.lights.len() as u64;
        let step = u64::from(self.capacity).div_ceil(count);
        let emitted = self.emitter.emitted;
        let Some(newest) = emitted.checked_sub(1).map(|number| number / step) else {
            return out;
        };
        let back = (newest + count - k as u64) % count;
        let Some(run) = newest.checked_sub(back) else {
            return out;
        };
        let number = run * step;
        if emitted - number > u64::from(self.capacity) {
            return out;
        }
        let index = (number % u64::from(self.capacity)) as usize;
        let words = &self.records[index * RECORD_WORDS..][..RECORD_WORDS];
        let value = |k: usize| f64::from(f32::from_bits(words[k]));
        let [first, shift] = self.rebase();
        let late = if index as f32 >= first { shift } else { 0.0 };
        let age = f64::from(self.time()) - (value(3) - f64::from(late));
        let lifetime = half_float((words[7] >> 16) as u16);
        let seed = words[7] & 0xffff;
        if !(age >= 0.0 && age < lifetime) {
            return out;
        }
        let wander = if self.joined() { 0.0 } else { f64::from(seed) };
        let input = [
            value(0),
            value(1),
            value(2),
            value(4),
            value(5),
            value(6),
            age,
            wander,
        ];
        let mut state = ParticleState::default();
        state_at(&self.emitter.motion(), &input, &mut state);
        if !state.alive {
            return out;
        }
        out.place = [state.px, state.py, state.pz];
        out.age = age;
        // The color that the shader draws the particle with, times its alpha and the system's
        // opacity, so the light fades with it.
        let share = (pcg(seed ^ 7u32.wrapping_mul(2_654_435_769)) >> 8) as f32 / 16_777_216.0;
        let at = (age / lifetime) as f32 * (CURVE_STEPS - 1) as f32;
        let step = (at as usize).min(CURVE_STEPS - 2);
        let blend = at - step as f32;
        let curve = |c: usize| {
            let a = self.values[COLOR_CURVE + step * 4 + c];
            a + (self.values[COLOR_CURVE + (step + 1) * 4 + c] - a) * blend
        };
        let alpha = curve(3).max(0.0) * self.values[OPACITY];
        out.color = std::array::from_fn(|c| {
            let a = self.values[COLORS + c];
            let own = a + (self.values[COLORS + 4 + c] - a) * share;
            (own * curve(c) * alpha).max(0.0)
        });
        out
    }

    /// The records that the draw reads, which the sketch writes in each frame, at most the
    /// system's capacity.
    fn drawn(&self) -> u32 {
        let count = self.values[PARAM_FLOATS + 1];
        if count.is_finite() && count > 0.0 {
            (count as u32).min(self.capacity)
        } else {
            0
        }
    }

    /// True for a system whose particles join up into a strip.
    fn joined(&self) -> bool {
        self.values[STRIP] > 0.0
    }

    /// The bytes that the GPU's copy of the records takes.
    fn gpu_bytes(&self) -> u32 {
        let around = if self.joined() {
            RING_BEFORE + RING_AFTER
        } else {
            0
        };
        (self.capacity + around) * RECORD_BYTES
    }

    /// The system's time in seconds, which the sketch writes in each frame.
    fn time(&self) -> f32 {
        self.values[PARAM_FLOATS]
    }

    /// The number of the wind field's texture that the sketch wrote, or 0 for a system without one.
    fn wind_texture(&self) -> u32 {
        let value = self.values[PARAM_FLOATS + FRAME_WIND_TEXTURE];
        if value.is_finite() && value > 0.0 {
            value as u32
        } else {
            0
        }
    }

    /// The rebase, which the sketch writes in each frame: the first record whose birth time still
    /// counts from the old time base, and the seconds that the shader takes off such birth times.
    fn rebase(&self) -> [f32; 2] {
        [self.values[PARAM_FLOATS + 2], self.values[PARAM_FLOATS + 3]]
    }

    /// Adds records `start..end` to the ranges to upload. A range beside or across one it has
    /// joins it; past the most ranges, the nearest two merge.
    fn mark(&mut self, start: u32, end: u32) {
        mark_ranges(
            &mut self.ranges,
            &mut self.range_count,
            start,
            end,
            self.capacity,
        );
    }

    /// Adds the records that the emitter wrote to the ranges to upload.
    fn mark_emitted(&mut self) {
        let ranges = self.emitter.ranges;
        let count = self.emitter.range_count;
        for &(start, end) in &ranges[..count] {
            self.mark(start, end);
        }
        self.emitter.range_count = 0;
    }

    /// Bytes of records to upload in the next frame.
    fn marked_bytes(&self) -> usize {
        self.ranges[..self.range_count]
            .iter()
            .map(|r| (r.1 - r.0) as usize * RECORD_BYTES as usize)
            .sum()
    }
}

/// The scene's particle systems, by id from 1.
#[derive(Debug, Default)]
pub struct ParticleTable {
    systems: Vec<Option<ParticleSystem>>,
    /// The systems made so far, which numbers the next one.
    made: u32,
    /// Each live system's object slot and id, by slot.
    by_slot: Vec<(u32, u32)>,
    /// True when a system came or went since the builders last asked, so their draw tables find
    /// it.
    changed: bool,
    /// False when the quality preset draws soft particles with hard edges.
    hard: bool,
    /// The parameters of the births that the sketch is writing, `BIRTH_FLOATS` numbers per birth.
    /// The sketch fills the block, then asks the table to write its records once.
    births: Vec<f32>,
}

impl ParticleTable {
    /// Makes a system of `capacity` records for the object in scene slot `slot`, and returns its
    /// id, or 0 when the scene holds the most systems already.
    pub fn create(&mut self, slot: u32, capacity: u32) -> Result<u32, TryReserveError> {
        let capacity = capacity.clamp(1, MAX_RECORDS);
        let free = self.systems.iter().position(Option::is_none);
        let index = match free {
            Some(index) => index,
            None if self.systems.len() < MAX_SYSTEMS => {
                self.systems.try_reserve(1)?;
                self.systems.push(None);
                self.systems.len() - 1
            }
            None => return Ok(0),
        };
        let mut records = Vec::new();
        records.try_reserve_exact(capacity as usize * RECORD_WORDS)?;
        records.resize(capacity as usize * RECORD_WORDS, 0);
        let mut values = Vec::new();
        values.try_reserve_exact(PARAM_FLOATS + FRAME_FLOATS)?;
        values.resize(PARAM_FLOATS + FRAME_FLOATS, 0.0);
        self.by_slot.try_reserve(1)?;
        self.made = self.made.wrapping_add(1).max(1);
        self.systems[index] = Some(ParticleSystem {
            serial: self.made,
            slot,
            capacity,
            records,
            values,
            ranges: [(0, 0); RANGES],
            range_count: 0,
            values_changed: true,
            lights: Vec::new(),
            emitter: Emitter::new(),
        });
        let id = index as u32 + 1;
        // A slot whose object died with its system still made, as under a destroyed parent, takes
        // the new system. The old one keeps its memory until the sketch destroys it, as the
        // sketch may still write to it, but draws nothing.
        let at = self.by_slot.partition_point(|&(s, _)| s < slot);
        if self.by_slot.get(at).is_some_and(|&(s, _)| s == slot) {
            self.by_slot[at] = (slot, id);
        } else {
            self.by_slot.insert(at, (slot, id));
        }
        self.changed = true;
        Ok(id)
    }

    /// Forgets a system and frees its memory. Its object draws nothing from then on.
    pub fn destroy(&mut self, id: u32) {
        if self.get(id).is_none() {
            return;
        }
        self.systems[id as usize - 1] = None;
        self.by_slot.retain(|&(_, i)| i != id);
        self.changed = true;
    }

    fn get(&self, id: u32) -> Option<&ParticleSystem> {
        self.systems.get((id as usize).wrapping_sub(1))?.as_ref()
    }

    fn get_mut(&mut self, id: u32) -> Option<&mut ParticleSystem> {
        self.systems
            .get_mut((id as usize).wrapping_sub(1))?
            .as_mut()
    }

    /// The address of a system's records in engine memory, or 0 for no such system.
    pub fn records_address(&self, id: u32) -> u32 {
        self.get(id)
            .map_or(0, |s| s.records.as_ptr() as usize as u32)
    }

    /// The address of a system's values in engine memory, then its frame's values, or 0 for no
    /// such system.
    pub fn values_address(&self, id: u32) -> u32 {
        self.get(id)
            .map_or(0, |s| s.values.as_ptr() as usize as u32)
    }

    /// A system's records, as 32-bit words, for code that writes them in place of the sketch.
    pub fn records_mut(&mut self, id: u32) -> Option<&mut [u32]> {
        self.get_mut(id).map(|s| s.records.as_mut_slice())
    }

    /// A system's values, then its frame's values, for code that writes them in place of the
    /// sketch.
    pub fn values_mut(&mut self, id: u32) -> Option<&mut [f32]> {
        self.get_mut(id).map(|s| s.values.as_mut_slice())
    }

    /// Marks `count` records from `start` on, which the sketch wrote, for the next frame's upload.
    pub fn mark_records(&mut self, id: u32, start: u32, count: u32) {
        if let Some(system) = self.get_mut(id) {
            system.mark(start, start.saturating_add(count));
        }
    }

    /// Marks a system's values, which the sketch wrote, for the next frame's upload.
    pub fn mark_values(&mut self, id: u32) {
        if let Some(system) = self.get_mut(id) {
            system.values_changed = true;
        }
    }

    /// Makes room for an emitter's block of `floats` numbers and returns its address, or 0 for no
    /// such system or when the memory cannot grow.
    pub fn emitter_block(&mut self, id: u32, floats: usize) -> u32 {
        self.get_mut(id)
            .map_or(0, |system| system.emitter.reserve(floats))
    }

    /// Reads an emitter's fixed settings from its block, which the sketch wrote, and starts its
    /// births and its time base again.
    pub fn configure_emitter(&mut self, id: u32) {
        let Some(system) = self.get_mut(id) else {
            return;
        };
        let capacity = system.capacity;
        system.emitter.configure(capacity);
    }

    /// Gives a system the lights that its particles carry, from none on: each call with `count`
    /// starts the list again, and [`ParticleTable::add_light`] adds to it.
    pub fn clear_lights(&mut self, id: u32, count: usize) -> Result<(), TryReserveError> {
        if let Some(system) = self.get_mut(id) {
            system.lights.clear();
            system.lights.try_reserve_exact(count.min(MAX_CARRIED))?;
        }
        Ok(())
    }

    /// Adds a light, by its row and its object, to those that a system's particles carry.
    pub fn add_light(&mut self, id: u32, light: u32, object: Handle) {
        if let Some(system) = self.get_mut(id)
            && system.lights.len() < system.lights.capacity().min(MAX_CARRIED)
        {
            system.lights.push((light, object));
        }
    }

    /// What each light of a system takes from the particle that carries it, at the system's time.
    pub fn carried(&self, id: u32) -> impl Iterator<Item = Carried> + '_ {
        self.get(id)
            .into_iter()
            .flat_map(|system| (0..system.lights.len()).map(|k| system.carried(k)))
    }

    /// Moves a system's lights to the particles that carry them, and gives them their colors. A light
    /// whose object is gone keeps its place, and a row that another light took since keeps its color.
    pub fn move_lights(&self, id: u32, scene: &mut SceneStorage, lights: &mut LightTable) {
        let Some(system) = self.get(id).filter(|system| system.emitter.configured) else {
            return;
        };
        let motion = system.emitter.motion();
        for light in 0..system.lights.len() {
            let carried = system.carried(light);
            if lights.object(carried.light) != Ok(carried.object)
                || scene.set_position64(carried.object, carried.place).is_err()
            {
                continue;
            }
            // The wind blows in the world's space, and the light's place is in the system's.
            if motion.wind.strength > 0.0
                && let Some(world) = scene.next_world_matrix64(carried.object)
                && let Some(undo) = invert64(&world)
            {
                let (moved, _) = blown(&motion, [world[3], world[7], world[11]], carried.age);
                let place = std::array::from_fn(|k| {
                    let row = &undo[4 * k..4 * k + 3];
                    carried.place[k] + row[0] * moved[0] + row[1] * moved[1] + row[2] * moved[2]
                });
                let _ = scene.set_position64(carried.object, place);
            }
            let _ = lights.set_color(carried.light, light_color::MAIN, carried.color);
        }
    }

    /// The address of a system's sub-emitter matrices, 16 numbers each, or 0 for none.
    pub fn emitter_sub_matrices(&self, id: u32) -> u32 {
        self.get(id)
            .filter(|system| system.emitter.configured && !system.emitter.sub_matrices.is_empty())
            .map_or(0, |system| {
                system.emitter.sub_matrices.as_ptr() as usize as u32
            })
    }

    /// Emits the births of a system's frame, fires the sub-emitters that fall due by its end, and
    /// moves its time base when the time calls for it.
    pub fn emit_frame(&mut self, id: u32) {
        {
            let Some(system) = self.get_mut(id) else {
                return;
            };
            let ParticleSystem {
                emitter,
                records,
                values,
                capacity,
                ..
            } = system;
            emitter.emit_frame(records, *capacity, values);
        }
        if let Some(system) = self.get_mut(id) {
            system.mark_emitted();
        }
        self.fire_events(id);
    }

    /// Emits `count` particles at once at the place and velocity in a system's emitter block.
    pub fn burst(&mut self, id: u32, count: u32) {
        let Some(system) = self.get(id) else {
            return;
        };
        let emitter = &system.emitter;
        if !emitter.configured {
            return;
        }
        let at = if emitter.block[E_AT_FLAG] != 0.0 {
            Some([
                emitter.block[E_AT],
                emitter.block[E_AT + 1],
                emitter.block[E_AT + 2],
            ])
        } else {
            None
        };
        let velocity = if emitter.block[E_VELOCITY_FLAG] != 0.0 {
            Some([
                emitter.block[E_VELOCITY],
                emitter.block[E_VELOCITY + 1],
                emitter.block[E_VELOCITY + 2],
            ])
        } else {
            None
        };
        self.burst_with(id, count, at, velocity);
    }

    /// Emits `count` particles of system `id` at once, at `at` with `velocity`, and plans their
    /// sub-emitter events. A system that the sketch did not configure, or that is gone, emits
    /// nothing.
    fn burst_with(
        &mut self,
        id: u32,
        count: u32,
        at: Option<[f64; 3]>,
        velocity: Option<[f64; 3]>,
    ) {
        let Some(system) = self.get_mut(id) else {
            return;
        };
        let ParticleSystem {
            emitter,
            records,
            capacity,
            ..
        } = system;
        if !emitter.configured {
            return;
        }
        let time = emitter.block[E_TIME];
        let motion = emitter.motion();
        let follow = emitter.follow_matrices();
        // The first birth takes the place of the particle that reaches a strip to its emitter.
        emitter.headed &= count == 0;
        for _ in 0..count {
            emitter.emit_one(
                time,
                1.0,
                at,
                velocity,
                records,
                *capacity,
                &motion,
                follow.as_ref(),
            );
        }
        emitter.flush_run();
        system.mark_emitted();
    }

    /// Fires the sub-emitters of a system whose events fall due by the frame's end, and removes
    /// those events. The events fire in the table's order, as the add-on's emitter fired them.
    fn fire_events(&mut self, id: u32) {
        let mut k = 0;
        loop {
            let Some((event, sub, to, motion, world)) = self.event_at(id, k) else {
                return;
            };
            if event[0] > to {
                k += 1;
                continue;
            }
            let local = self
                .get(id)
                .map(|s| s.emitter.sub_matrix(sub.system as usize))
                .unwrap_or_default();
            let mut input = [0.0f64; PARTICLE_FLOATS];
            input.copy_from_slice(&event[2..2 + PARTICLE_FLOATS]);
            let mut state = ParticleState::default();
            state_at(&motion, &input, &mut state);
            // From this system's space to the world, then into the sub-emitter's space.
            let mut px =
                world[0] * state.px + world[4] * state.py + world[8] * state.pz + world[12];
            let mut py =
                world[1] * state.px + world[5] * state.py + world[9] * state.pz + world[13];
            let mut pz =
                world[2] * state.px + world[6] * state.py + world[10] * state.pz + world[14];
            let (mut vx, mut vy, mut vz) = (state.vx, state.vy, state.vz);
            // The air where the particle ends pushes it as it pushes the drawn particle.
            let (moved, gained) = blown(&motion, [px, py, pz], input[PARTICLE_AGE]);
            px += moved[0];
            py += moved[1];
            pz += moved[2];
            vx += gained[0];
            vy += gained[1];
            vz += gained[2];
            let place = [
                local[12] + local[0] * px + local[4] * py + local[8] * pz,
                local[13] + local[1] * px + local[5] * py + local[9] * pz,
                local[14] + local[2] * px + local[6] * py + local[10] * pz,
            ];
            let inherit = sub.inherit;
            let velocity = if inherit == 0.0 {
                None
            } else {
                Some([vx * inherit, vy * inherit, vz * inherit])
            };
            self.burst_with(sub.system, sub.count, Some(place), velocity);
            // The last event takes the fired one's place, and the walk looks at this place again.
            if let Some(system) = self.get_mut(id) {
                let emitter = &mut system.emitter;
                if emitter.event_count > 0 {
                    emitter.event_count -= 1;
                    let at = k * EVENT_FLOATS;
                    let last = emitter.event_count * EVENT_FLOATS;
                    if last != at {
                        emitter.events.copy_within(last..last + EVENT_FLOATS, at);
                    }
                }
            }
        }
    }

    /// Event `k` of a system, with its sub-emitter, the frame's end, the motion and the system's
    /// world matrix. `None` when the system has no event there.
    fn event_at(&self, id: u32, k: usize) -> Option<(Event, Sub, f64, Motion, [f64; 16])> {
        let emitter = &self.get(id)?.emitter;
        if !emitter.configured || k >= emitter.event_count {
            return None;
        }
        let at = k * EVENT_FLOATS;
        let mut event = [0.0f64; EVENT_FLOATS];
        event.copy_from_slice(&emitter.events[at..at + EVENT_FLOATS]);
        let sub = emitter
            .subs
            .get(event[1] as usize)
            .copied()
            .unwrap_or_default();
        Some((
            event,
            sub,
            emitter.block[E_TO],
            emitter.motion(),
            emitter.matrix(E_WORLD),
        ))
    }

    /// Makes room for `count` births' parameters and returns the address of the block's first
    /// number, or 0 when the memory cannot grow. Each birth takes `BIRTH_FLOATS` floats.
    pub fn births_address(&mut self, count: usize) -> u32 {
        let floats = count.saturating_mul(BIRTH_FLOATS);
        if self.births.len() < floats {
            if self.births.try_reserve(floats - self.births.len()).is_err() {
                return 0;
            }
            self.births.resize(floats, 0.0);
        }
        self.births.as_ptr() as usize as u32
    }

    /// Writes the records of `count` births, whose parameters are in the birth block, from record
    /// `first` on, and marks what it wrote. Birth `i` takes the record at `(first + i) % capacity`.
    pub fn write_records(&mut self, id: u32, count: u32, first: u32) {
        let births = &self.births;
        let systems = &mut self.systems;
        let Some(system) = systems
            .get_mut((id as usize).wrapping_sub(1))
            .and_then(Option::as_mut)
        else {
            return;
        };
        let capacity = system.capacity;
        if capacity == 0 {
            return;
        }
        let base = first % capacity;
        let mut start = base;
        let mut end = base;
        for i in 0..count {
            let at = i as usize * BIRTH_FLOATS;
            if at + BIRTH_FLOATS > births.len() {
                break;
            }
            let index = (base + i) % capacity;
            if index != end {
                system.mark(start, end);
                start = index;
            }
            let mut record = [0.0f64; 8];
            for k in 0..8 {
                record[k] = births[at + k] as f64;
            }
            write_record(&mut system.records, index, &record, births[at + 8] as u32);
            end = index + 1;
        }
        system.mark(start, end);
    }

    /// Takes whole `seconds` off the birth times of records `from..to`, which moves the time that
    /// they count from, and marks what it wrote.
    pub fn shift_records(&mut self, id: u32, from: u32, to: u32, seconds: u32) {
        let Some(system) = self.get_mut(id) else {
            return;
        };
        let end = to.min(system.capacity);
        for index in from..end {
            let word = index as usize * RECORD_WORDS + 3;
            let time = f32::from_bits(system.records[word]) - seconds as f32;
            system.records[word] = time.to_bits();
        }
        system.mark(from, end);
    }

    /// The id of the system whose object is in scene slot `slot`.
    pub fn system_of(&self, slot: u32) -> Option<u32> {
        let at = self.by_slot.partition_point(|&(s, _)| s < slot);
        self.by_slot
            .get(at)
            .filter(|&&(s, _)| s == slot)
            .map(|&(_, id)| id)
    }

    /// True when a system came or went since the last call.
    pub fn take_changed(&mut self) -> bool {
        std::mem::take(&mut self.changed)
    }

    /// True when the scene has no particle system.
    pub fn is_empty(&self) -> bool {
        self.by_slot.is_empty()
    }

    /// Lets systems fade their particles near the surfaces behind them, or not.
    pub fn set_soft(&mut self, on: bool) {
        self.hard = !on;
    }

    /// True when a system fades its particles near the surfaces behind them, so the camera's view
    /// copies its opaque depth for them, unless the quality preset turned soft particles off.
    pub fn wants_depth(&self) -> bool {
        !self.hard
            && self
                .ids()
                .filter_map(|id| self.get(id))
                .any(|s| s.values[SOFTNESS] > 0.0 && s.drawn() > 0)
    }

    /// The live systems' ids.
    fn ids(&self) -> impl Iterator<Item = u32> + '_ {
        self.by_slot.iter().map(|&(_, id)| id)
    }

    /// Clears every system's marks, once each builder that draws has uploaded them.
    pub fn clear_marks(&mut self) {
        for system in self.systems.iter_mut().flatten() {
            system.range_count = 0;
            system.values_changed = false;
        }
    }
}

/// The numbers of one pending sub-emitter event.
type Event = [f64; EVENT_FLOATS];

/// The motion of a system's particles, as the emitter's block holds it: gravity, drag toward the
/// wind, turbulence and the ground. The closed form matches the particle shaders.
#[derive(Clone, Copy, Debug, Default)]
struct Motion {
    gx: f64,
    gy: f64,
    gz: f64,
    drag: f64,
    wx: f64,
    wy: f64,
    wz: f64,
    turbulence: f64,
    turbulence_scale: f64,
    turbulence_speed: f64,
    ground_height: f64,
    ground_mode: u32,
    restitution: f64,
    friction: f64,
    /// The field of air that the particles sample, or a field of no strength.
    wind: WindField,
}

/// The field that a system samples: the sketch time, 1 for a system with a field, and the steady
/// settings that a reader works out beyond the box. The events' closed form samples this field
/// where a particle ends.
#[derive(Clone, Copy, Debug, Default)]
struct WindField {
    time: f64,
    strength: f64,
    base: [f64; 4],
    gust: [f64; 4],
    swirl: [f64; 4],
    sent: [f64; 4],
    /// The long gusts: their strength, the time from one to the next, their hold and their turn.
    surge: [f64; 4],
}

/// A particle's place and velocity at an event.
#[derive(Clone, Copy, Debug, Default)]
struct ParticleState {
    px: f64,
    py: f64,
    pz: f64,
    vx: f64,
    vy: f64,
    vz: f64,
    alive: bool,
}

/// The followed object's world matrix in the frame before and in this frame, and the system's
/// inverse world matrix.
#[derive(Clone, Copy, Debug, Default)]
struct Follow {
    last: [f64; 16],
    now: [f64; 16],
    to_local: [f64; 16],
}

/// When a sub-emitter fires.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum EventOn {
    #[default]
    Death,
    Ground,
}

/// A burst: `count` particles at `time`, then every `interval` seconds, `cycles` times in all.
#[derive(Clone, Copy, Debug, Default)]
struct Burst {
    time: f64,
    count: u32,
    interval: Option<f64>,
    cycles: Option<f64>,
}

/// A sub-emitter: another system that bursts where a particle dies or meets the ground.
#[derive(Clone, Copy, Debug, Default)]
struct Sub {
    system: u32,
    on: EventOn,
    count: u32,
    inherit: f64,
}

/// Where an emitter's particles are born, in its own space.
#[derive(Clone, Copy, Debug, Default)]
enum Shape {
    #[default]
    Point,
    Sphere {
        radius: f64,
        surface: bool,
    },
    Cone {
        radius: f64,
        angle: f64,
    },
    Box {
        size: [f64; 3],
    },
    Disc {
        radius: f64,
    },
}

/// One system's emitter: the settings that the sketch writes once, the frame's numbers that it
/// writes in every frame, and the births' schedule, time base and pending events. `emit_frame`
/// makes every record of a frame here, so the sketch starts the frame and reads the settings.
#[derive(Debug)]
pub struct Emitter {
    /// The numbers that the sketch writes: the frame's, the matrices, the rows and the settings.
    block: Vec<f64>,
    /// The inverse world matrices of the sub-emitters, 16 numbers each.
    sub_matrices: Vec<f64>,
    configured: bool,
    /// The place of the fixed settings in `block`, after the rows.
    fixed: usize,
    capacity: u32,
    max_events: usize,
    shape: Shape,
    frame: [f64; 9],
    spread: f64,
    speed: [f64; 2],
    lifetime: [f64; 2],
    velocity: Option<[f64; 3]>,
    duration: f64,
    looping: bool,
    follow: bool,
    /// True for the emitter of a strip, as its system's values say.
    joined: bool,
    /// True when the last frame wrote the particle that reaches a strip to its emitter.
    headed: bool,
    /// True once a frame has passed the start, whose bursts happen once.
    opened: bool,
    bursts: Vec<Burst>,
    subs: Vec<Sub>,
    seed: u32,
    emitted: u64,
    next_birth: f64,
    base: f64,
    shift: u32,
    rebased: u32,
    births: [f64; 12],
    epoch_end: f64,
    events: Vec<f64>,
    event_count: usize,
    /// The records that this frame's emission wrote, for the next frame's upload.
    ranges: [(u32, u32); RANGES],
    range_count: usize,
    /// The run of records that the last birth joined.
    run: Option<(u32, u32)>,
}

impl Emitter {
    fn new() -> Self {
        Self {
            block: Vec::new(),
            sub_matrices: Vec::new(),
            configured: false,
            fixed: EMITTER_ROWS,
            capacity: 0,
            max_events: 0,
            shape: Shape::Point,
            frame: IDENTITY_FRAME,
            spread: 0.0,
            speed: [1.0, 1.0],
            lifetime: [1.0, 1.0],
            velocity: None,
            duration: f64::INFINITY,
            looping: true,
            follow: false,
            bursts: Vec::new(),
            subs: Vec::new(),
            seed: DEFAULT_SEED,
            emitted: 0,
            next_birth: f64::INFINITY,
            base: 0.0,
            shift: 0,
            rebased: 0,
            births: [
                f64::INFINITY,
                f64::INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
                f64::INFINITY,
                f64::INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
            ],
            epoch_end: 0.0,
            joined: false,
            headed: false,
            opened: false,
            events: Vec::new(),
            event_count: 0,
            ranges: [(0, 0); RANGES],
            range_count: 0,
            run: None,
        }
    }

    /// Makes room for `floats` numbers and returns their address, or 0 when the memory cannot
    /// grow. The block is sized once at configure, so the address stays valid.
    fn reserve(&mut self, floats: usize) -> u32 {
        if self.block.len() < floats {
            if self.block.try_reserve(floats - self.block.len()).is_err() {
                return 0;
            }
            self.block.resize(floats, 0.0);
        }
        self.block.as_ptr() as usize as u32
    }

    /// Reads the fixed settings from the block, which the sketch wrote, and starts the birth
    /// schedule, the time base and the events again.
    fn configure(&mut self, capacity: u32) {
        self.configured = false;
        let bursts = self.block.get(E_BURSTS).copied().unwrap_or(0.0) as usize;
        let subs = self.block.get(E_SUBS).copied().unwrap_or(0.0) as usize;
        let fixed = EMITTER_ROWS + (bursts + subs) * EMITTER_ROW_FLOATS;
        if fixed + EMITTER_FIXED_FLOATS > self.block.len() {
            return;
        }
        self.fixed = fixed;
        self.capacity = capacity;
        self.max_events = (capacity as usize).saturating_mul(subs);
        self.seed = pcg(self.block[fixed + F_SEED] as u32);
        self.shape = match self.block[fixed + F_SHAPE] as u32 {
            SHAPE_SPHERE => Shape::Sphere {
                radius: self.block[fixed + F_RADIUS],
                surface: self.block[fixed + F_SURFACE] != 0.0,
            },
            SHAPE_CONE => Shape::Cone {
                radius: self.block[fixed + F_RADIUS],
                angle: self.block[fixed + F_ANGLE],
            },
            SHAPE_BOX => Shape::Box {
                size: [
                    self.block[fixed + F_SIZE],
                    self.block[fixed + F_SIZE + 1],
                    self.block[fixed + F_SIZE + 2],
                ],
            },
            SHAPE_DISC => Shape::Disc {
                radius: self.block[fixed + F_RADIUS],
            },
            _ => Shape::Point,
        };
        self.speed = [self.block[fixed + F_SPEED], self.block[fixed + F_SPEED + 1]];
        self.lifetime = [self.block[fixed + F_LIFE], self.block[fixed + F_LIFE + 1]];
        self.velocity = (self.block[fixed + F_VELOCITY_FLAG] != 0.0).then(|| {
            [
                self.block[fixed + F_VELOCITY],
                self.block[fixed + F_VELOCITY + 1],
                self.block[fixed + F_VELOCITY + 2],
            ]
        });
        for k in 0..9 {
            self.frame[k] = self.block[fixed + F_FRAME + k];
        }
        self.spread = self.block[fixed + F_SPREAD];
        self.duration = self.block[fixed + F_DURATION];
        self.looping = self.block[fixed + F_LOOP] != 0.0;
        self.follow = self.block[fixed + F_FOLLOW] != 0.0;
        self.bursts.clear();
        if self.bursts.try_reserve(bursts).is_ok() {
            for row in 0..bursts {
                let at = EMITTER_ROWS + row * EMITTER_ROW_FLOATS;
                let interval = self.block[at + 2];
                let cycles = self.block[at + 3];
                self.bursts.push(Burst {
                    time: self.block[at],
                    count: self.block[at + 1] as u32,
                    interval: (!interval.is_nan()).then_some(interval),
                    cycles: (!cycles.is_nan()).then_some(cycles),
                });
            }
        }
        self.subs.clear();
        if self.subs.try_reserve(subs).is_ok() {
            for row in 0..subs {
                let at = EMITTER_ROWS + (bursts + row) * EMITTER_ROW_FLOATS;
                self.subs.push(Sub {
                    system: self.block[at] as u32,
                    on: if self.block[at + 1] != 0.0 {
                        EventOn::Ground
                    } else {
                        EventOn::Death
                    },
                    count: self.block[at + 2] as u32,
                    inherit: self.block[at + 3],
                });
            }
        }
        self.emitted = 0;
        self.headed = false;
        self.opened = false;
        self.next_birth = f64::INFINITY;
        self.base = 0.0;
        self.shift = 0;
        self.rebased = 0;
        self.births = [
            f64::INFINITY,
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
            f64::INFINITY,
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        self.epoch_end = 0.0;
        self.events.clear();
        let first = self.max_events.min(FIRST_EVENTS) * EVENT_FLOATS;
        if self.events.try_reserve(first).is_ok() {
            self.events.resize(first, 0.0);
        }
        self.event_count = 0;
        self.range_count = 0;
        self.run = None;
        self.block[E_EMITTED] = 0.0;
        self.sub_matrices.clear();
        let floats = self.subs.len() * EMITTER_SUB_MATRIX_FLOATS;
        if self.sub_matrices.try_reserve(floats).is_ok() {
            self.sub_matrices.resize(floats, 0.0);
        }
        self.configured = true;
    }

    /// The motion numbers of the block, as f64, for the events' closed form.
    fn motion(&self) -> Motion {
        let f = self.fixed + F_MOTION;
        let w = self.fixed + F_WIND;
        let wind = WindField {
            time: self.block[w + E_WIND_TIME],
            strength: self.block[w + E_WIND_STRENGTH],
            base: std::array::from_fn(|k| self.block[w + E_WIND_BASE + k]),
            gust: std::array::from_fn(|k| self.block[w + E_WIND_GUST + k]),
            swirl: std::array::from_fn(|k| self.block[w + E_WIND_SWIRL + k]),
            sent: std::array::from_fn(|k| self.block[w + E_WIND_SENT + k]),
            surge: std::array::from_fn(|k| self.block[w + E_WIND_SURGE + k]),
        };
        // The field's air replaces the fixed wind, as the shader's flight does.
        let held = wind.strength > 0.0;
        Motion {
            gx: self.block[f],
            gy: self.block[f + 1],
            gz: self.block[f + 2],
            drag: self.block[f + 3],
            wx: if held { 0.0 } else { self.block[f + 4] },
            wy: if held { 0.0 } else { self.block[f + 5] },
            wz: if held { 0.0 } else { self.block[f + 6] },
            turbulence: self.block[f + 7],
            turbulence_scale: self.block[f + 8],
            turbulence_speed: self.block[f + 9],
            ground_height: self.block[f + 10],
            ground_mode: self.block[f + 11] as u32,
            restitution: self.block[f + 12],
            friction: self.block[f + 13],
            wind,
        }
    }

    /// A matrix of the block.
    fn matrix(&self, place: usize) -> [f64; 16] {
        let mut matrix = [0.0f64; 16];
        matrix.copy_from_slice(&self.block[place..place + 16]);
        matrix
    }

    /// The followed object's matrices, when the emitter follows one.
    fn follow_matrices(&self) -> Option<Follow> {
        self.follow.then(|| Follow {
            last: self.matrix(E_LAST),
            now: self.matrix(E_NOW),
            to_local: self.matrix(E_TO_LOCAL),
        })
    }

    /// A sub-emitter's inverse world matrix, or the identity for one that the sketch did not
    /// write.
    fn sub_matrix(&self, sub: usize) -> [f64; 16] {
        let mut matrix = IDENTITY_MATRIX;
        let at = sub * EMITTER_SUB_MATRIX_FLOATS;
        if at + EMITTER_SUB_MATRIX_FLOATS <= self.sub_matrices.len() {
            matrix.copy_from_slice(&self.sub_matrices[at..at + EMITTER_SUB_MATRIX_FLOATS]);
        }
        matrix
    }

    /// Emits a frame's births, moves the time base when the time calls for it, and writes the
    /// frame's values and the births' box for the sketch.
    fn emit_frame(&mut self, records: &mut [u32], capacity: u32, values: &mut [f32]) {
        if !self.configured {
            return;
        }
        let from = self.block[E_FROM];
        let to = self.block[E_TO];
        let rate = self.block[E_RATE];
        let sub_rows = EMITTER_ROWS + self.bursts.len() * EMITTER_ROW_FLOATS;
        for (index, sub) in self.subs.iter_mut().enumerate() {
            sub.system = self.block[sub_rows + index * EMITTER_ROW_FLOATS] as u32;
        }
        let emitting = self.block[E_EMITTING] != 0.0;
        self.joined = values[STRIP] > 0.0;
        // A strip whose emitter stopped keeps the particle that followed it as its last one, so its
        // end stays where the emitter left it.
        if self.headed && !(self.joined && emitting && rate > 0.0) {
            self.emitted += 1;
        }
        let end = self.end();
        let motion = self.motion();
        let follow = self.follow_matrices();
        if self.block[E_PREWARM] != 0.0 {
            let longest = self.lifetime[1];
            self.emit_between(
                0.0,
                longest,
                rate,
                emitting,
                records,
                capacity,
                &motion,
                follow.as_ref(),
            );
        }
        self.emit_between(
            from,
            to,
            rate,
            emitting,
            records,
            capacity,
            &motion,
            follow.as_ref(),
        );
        // The first frame draws what happens at the start, also when it passes no time.
        self.opened = true;
        self.headed = false;
        if self.joined && emitting && rate > 0.0 {
            if to <= end {
                self.write_head(to, records, capacity, &motion, follow.as_ref());
            } else if from <= end {
                // The run ends in this frame, so the strip's last particle is born where it ends.
                let share = (end - from) / (to - from).max(1e-9);
                self.emit_one(
                    end,
                    share,
                    None,
                    None,
                    records,
                    capacity,
                    &motion,
                    follow.as_ref(),
                );
            }
        }
        self.flush_run();
        self.rebase(records, capacity, to);
        values[PARAM_FLOATS] = (to - self.base) as f32;
        values[PARAM_FLOATS + 1] = self.emitted.min(capacity as u64) as f32;
        values[PARAM_FLOATS + 2] = self.rebased as f32;
        values[PARAM_FLOATS + 3] = self.shift as f32;
        self.rotate_births(to);
        self.write_box();
        self.block[E_EMITTED] = self.emitted as f64;
    }

    /// Writes the record that follows the newest birth as a particle born now at the emitter, which
    /// the strip reaches to. It counts as no birth: the next frame writes the same place again,
    /// with the next birth or another such particle.
    fn write_head(
        &mut self,
        now: f64,
        records: &mut [u32],
        capacity: u32,
        motion: &Motion,
        follow: Option<&Follow>,
    ) {
        let emitted = self.emitted;
        let subs = std::mem::take(&mut self.subs);
        self.emit_one(now, 1.0, None, None, records, capacity, motion, follow);
        self.subs = subs;
        self.emitted = emitted;
        self.headed = true;
    }

    /// The time after which a system that runs once emits no more, in seconds.
    fn end(&self) -> f64 {
        if self.looping {
            f64::INFINITY
        } else {
            self.duration
        }
    }

    /// Emits the rate's and the bursts' particles born after `from` and up to `to`.
    #[allow(clippy::too_many_arguments)]
    fn emit_between(
        &mut self,
        from: f64,
        to: f64,
        rate: f64,
        emitting: bool,
        records: &mut [u32],
        capacity: u32,
        motion: &Motion,
        follow: Option<&Follow>,
    ) {
        let length = (to - from).max(1e-9);
        let end = self.end();
        // The births of a strip come in the order of their times, since each joins the one before.
        // A burst that falls between two births of the rate comes between them.
        let mut burst_from = from;
        if emitting && rate > 0.0 {
            let step = 1.0 / rate;
            if self.next_birth.is_infinite() || self.next_birth < from {
                self.next_birth = from + step;
            }
            let mut budget = capacity as i64;
            while self.next_birth <= to && self.next_birth <= end && budget > 0 {
                budget -= 1;
                let birth = self.next_birth;
                let share = (birth - from) / length;
                if self.joined && !self.bursts.is_empty() {
                    let span = (burst_from, birth, from, length);
                    self.burst_between(span, end, records, capacity, motion, follow);
                    burst_from = birth;
                }
                self.emit_one(birth, share, None, None, records, capacity, motion, follow);
                self.next_birth += step;
            }
        } else {
            self.next_birth = f64::INFINITY;
        }
        if emitting && !self.bursts.is_empty() {
            let span = (burst_from, to, from, length);
            self.burst_between(span, end, records, capacity, motion, follow);
        }
    }

    /// Emits the bursts that happen after `after` and up to `to`, in a frame of `length` seconds
    /// that starts at `start`: the four numbers of `span`, in this order. None happens past `end`.
    fn burst_between(
        &mut self,
        (after, to, start, length): (f64, f64, f64, f64),
        end: f64,
        records: &mut [u32],
        capacity: u32,
        motion: &Motion,
        follow: Option<&Follow>,
    ) {
        for b in 0..self.bursts.len() {
            let burst = self.bursts[b];
            let interval = burst
                .interval
                .unwrap_or(if self.looping && self.duration.is_finite() {
                    self.duration
                } else {
                    0.0
                });
            let cycles = burst
                .cycles
                .unwrap_or(if burst.interval.is_some() || self.looping {
                    f64::INFINITY
                } else {
                    1.0
                });
            let mut first = if interval > 0.0 {
                ((after - burst.time) / interval).ceil().max(0.0)
            } else {
                0.0
            };
            // A burst at the start belongs to the first span alone, which starts there.
            let opens = !self.opened && after == 0.0 && burst.time == 0.0;
            if interval > 0.0 && burst.time + first * interval <= after && !opens {
                first += 1.0;
            }
            let mut j = first;
            while j < cycles {
                let at = burst.time + j * interval;
                if at > to || at > end {
                    break;
                }
                if at > after || (opens && at == 0.0) {
                    let share = (at - start) / length;
                    for _ in 0..burst.count {
                        self.emit_one(at, share, None, None, records, capacity, motion, follow);
                    }
                }
                if interval <= 0.0 {
                    break;
                }
                j += 1.0;
            }
        }
    }

    /// Emits one particle, born at `birth` seconds, its share of the way through the frame. `at`
    /// and `velocity` give a burst's own place and the velocity that it adds.
    #[allow(clippy::too_many_arguments)]
    fn emit_one(
        &mut self,
        birth: f64,
        share: f64,
        at: Option<[f64; 3]>,
        velocity: Option<[f64; 3]>,
        records: &mut [u32],
        capacity: u32,
        motion: &Motion,
        follow: Option<&Follow>,
    ) {
        if capacity == 0 {
            return;
        }
        let number = self.emitted;
        self.emitted += 1;
        let mut seeds = [self.seed, number as u32, 0u32];
        let mut random = [0.0f64; ROLLS];
        randomize(&mut seeds, &mut random);
        let mut record = [0.0f64; 8];
        self.sample_shape(&mut record, &random);
        if let Some(at) = at {
            record[0] += at[0];
            record[1] += at[1];
            record[2] += at[2];
        } else if let Some(follow) = follow {
            place_followed(&mut record, follow, share);
        }
        if let Some(add) = velocity.or(self.velocity) {
            record[4] += add[0];
            record[5] += add[1];
            record[6] += add[2];
        }
        let shortest = self.lifetime[0];
        record[7] = shortest + (self.lifetime[1] - shortest) * random[ROLL_LIFE];
        let index = (number % capacity as u64) as u32;
        record[3] = birth - self.base
            + if index >= self.rebased {
                self.shift as f64
            } else {
                0.0
            };
        let seed = seeds[SEED_PARTICLE] & 0xffff;
        write_record(records, index, &record, seed);
        grow_births(&mut self.births, &record);
        match self.run {
            Some((start, end)) if index == end => self.run = Some((start, index + 1)),
            Some((start, end)) => {
                self.mark(start, end);
                self.run = Some((index, index + 1));
            }
            None => self.run = Some((index, index + 1)),
        }
        // The particles of a strip wander through one field of noise, as the shader moves them.
        let wander = if self.joined { 0 } else { seeds[SEED_PARTICLE] };
        for sub in 0..self.subs.len() {
            self.plan_event(sub, &record, birth, wander, motion);
        }
    }

    /// Writes a place and a velocity from the shape, in the emitter's space, into the record.
    fn sample_shape(&self, record: &mut [f64; 8], random: &[f64; ROLLS]) {
        let speed = self.speed[0] + (self.speed[1] - self.speed[0]) * random[ROLL_SPEED];
        let u = random[ROLL_U];
        let v = random[ROLL_W];
        let w = random[ROLL_R];
        let (mut px, mut py, mut pz) = (0.0f64, 0.0f64, 0.0f64);
        let (dx, dy, dz);
        match self.shape {
            Shape::Sphere { radius, surface } => {
                let z = 2.0 * u - 1.0;
                let ring = (1.0 - z * z).sqrt();
                let a = 2.0 * std::f64::consts::PI * v;
                dx = ring * a.cos();
                dy = z;
                dz = ring * a.sin();
                let at = radius * if surface { 1.0 } else { w.cbrt() };
                px = dx * at;
                py = dy * at;
                pz = dz * at;
            }
            _ => {
                // A direction within the cone's angle of up, or within the spread of the
                // option's direction, evenly over the cap of the sphere that the angle cuts.
                let (cone, angle) = match self.shape {
                    Shape::Cone { angle, .. } => (true, angle),
                    _ => (false, self.spread),
                };
                let cos = 1.0 - u * (1.0 - angle.cos());
                let sin = (0.0f64).max(1.0 - cos * cos).sqrt();
                let a = 2.0 * std::f64::consts::PI * v;
                let x = sin * a.cos();
                let z = sin * a.sin();
                let f = if cone { IDENTITY_FRAME } else { self.frame };
                dx = f[0] * x + f[3] * cos + f[6] * z;
                dy = f[1] * x + f[4] * cos + f[7] * z;
                dz = f[2] * x + f[5] * cos + f[8] * z;
                match self.shape {
                    Shape::Cone { radius, .. } | Shape::Disc { radius } => {
                        let radius = radius * w.sqrt();
                        let turn = 2.0 * std::f64::consts::PI * random[ROLL_ANGLE];
                        px = radius * turn.cos();
                        pz = radius * turn.sin();
                    }
                    Shape::Box { size } => {
                        px = (w - 0.5) * size[0];
                        py = (random[ROLL_BOX_Y] - 0.5) * size[1];
                        pz = (random[ROLL_BOX_Z] - 0.5) * size[2];
                    }
                    _ => {}
                }
            }
        }
        record[0] = px;
        record[1] = py;
        record[2] = pz;
        record[4] = dx * speed;
        record[5] = dy * speed;
        record[6] = dz * speed;
    }

    /// Records when the newest particle's sub-emitter `sub` fires, if it does within its life.
    fn plan_event(
        &mut self,
        sub: usize,
        record: &[f64; 8],
        birth: f64,
        particle_seed: u32,
        motion: &Motion,
    ) {
        let target = self.subs[sub];
        let lifetime = record[7];
        let mut age = lifetime;
        if motion.ground_mode != GROUND_NONE {
            let mut io = [0.0f64; FLIGHT_FLOATS];
            io[FLIGHT_P..FLIGHT_P + 3].copy_from_slice(&record[0..3]);
            io[FLIGHT_V..FLIGHT_V + 3].copy_from_slice(&record[4..7]);
            io[FLIGHT_T] = lifetime;
            impact(motion, &mut io);
            let hit = io[FLIGHT_HIT];
            if target.on == EventOn::Ground && hit < 0.0 {
                return;
            }
            if hit >= 0.0 && (target.on == EventOn::Ground || motion.ground_mode == GROUND_KILL) {
                age = hit;
            }
        } else if target.on == EventOn::Ground {
            return;
        }
        let mut event = [0.0f64; EVENT_FLOATS];
        event[0] = birth + age;
        event[1] = sub as f64;
        for k in 0..3 {
            event[2 + PARTICLE_BIRTH + k] = record[k];
            event[2 + PARTICLE_VELOCITY + k] = record[4 + k];
        }
        event[2 + PARTICLE_AGE] = age;
        event[2 + PARTICLE_SEED] = particle_seed as f64;
        self.push_event(event);
    }

    /// Adds an event to the pending table, which doubles while the system warms up. An event past
    /// the most that the system holds, one for each sub-emitter of each record, is dropped.
    fn push_event(&mut self, event: Event) {
        if (self.event_count + 1) * EVENT_FLOATS > self.events.len() && !self.grow_events() {
            return;
        }
        let at = self.event_count * EVENT_FLOATS;
        self.events[at..at + EVENT_FLOATS].copy_from_slice(&event);
        self.event_count += 1;
    }

    /// Doubles the table of pending events, up to one for each sub-emitter of each record. False
    /// when it holds that many already.
    fn grow_events(&mut self) -> bool {
        let size = self.max_events.min((self.events.len() / EVENT_FLOATS) * 2);
        let floats = size * EVENT_FLOATS;
        if floats <= self.events.len() {
            return false;
        }
        if self.events.try_reserve(floats - self.events.len()).is_err() {
            return false;
        }
        self.events.resize(floats, 0.0);
        true
    }

    /// Moves the time base when `time` passes the threshold, and moves the birth times of this
    /// frame's share of records to the new base.
    fn rebase(&mut self, records: &mut [u32], capacity: u32, time: f64) {
        if self.shift == 0 && time - self.base > REBASE_AFTER {
            let shift = (time - self.base - self.lifetime[1] - 1.0).floor();
            if shift > 0.0 {
                self.base += shift;
                self.shift = shift as u32;
                self.rebased = 0;
            }
        }
        if self.shift == 0 {
            return;
        }
        // The particle that a strip reaches its emitter with moves too, though it is no birth.
        let written = self.emitted + u64::from(self.headed);
        let count = written.min(capacity as u64) as u32;
        let end = (self.rebased + REBASE_RECORDS).min(count);
        for index in self.rebased..end {
            let word = index as usize * RECORD_WORDS + 3;
            let moved = f32::from_bits(records[word]) - self.shift as f32;
            records[word] = moved.to_bits();
        }
        if end > self.rebased {
            self.mark(self.rebased, end);
        }
        self.rebased = end;
        if end >= count {
            self.shift = 0;
            self.rebased = 0;
        }
    }

    /// Turns the births' box when a lifetime has passed since the last turn, and writes the
    /// merged box of the last two lifetimes into the block.
    fn rotate_births(&mut self, time: f64) {
        if time >= self.epoch_end {
            self.births.copy_within(0..6, 6);
            for c in 0..3 {
                self.births[c] = f64::INFINITY;
                self.births[3 + c] = f64::NEG_INFINITY;
            }
            self.epoch_end = time + self.lifetime[1];
        }
    }

    /// Writes the low and the high corner of the births' box into the block.
    fn write_box(&mut self) {
        for c in 0..3 {
            let low = self.births[c].min(self.births[6 + c]);
            let high = self.births[3 + c].max(self.births[9 + c]);
            self.block[E_BOX + c] = low;
            self.block[E_BOX + 3 + c] = high;
        }
    }

    /// Adds a record to the ranges that this frame wrote.
    fn mark(&mut self, start: u32, end: u32) {
        let capacity = self.capacity;
        mark_ranges(
            &mut self.ranges,
            &mut self.range_count,
            start,
            end,
            capacity,
        );
    }

    /// Closes the last run of records that the births wrote.
    fn flush_run(&mut self) {
        if let Some((start, end)) = self.run.take() {
            self.mark(start, end);
        }
    }
}

/// Adds records `start..end` to a table of ranges. A range beside or across one it has joins it;
/// past the most ranges, the nearest two merge.
fn mark_ranges(
    ranges: &mut [(u32, u32); RANGES],
    count: &mut usize,
    start: u32,
    end: u32,
    capacity: u32,
) {
    let end = end.min(capacity);
    if start >= end {
        return;
    }
    if let Some(range) = ranges[..*count]
        .iter_mut()
        .find(|r| start <= r.1 && end >= r.0)
    {
        *range = (range.0.min(start), range.1.max(end));
    } else if *count < RANGES {
        ranges[*count] = (start, end);
        *count += 1;
    } else {
        let gap = |r: &(u32, u32)| {
            if start > r.1 {
                start - r.1
            } else {
                r.0.saturating_sub(end)
            }
        };
        let nearest = (0..RANGES).min_by_key(|&k| gap(&ranges[k])).unwrap_or(0);
        let range = &mut ranges[nearest];
        *range = (range.0.min(start), range.1.max(end));
    }
}

/// The identity matrix, for a sub-emitter whose inverse world matrix the sketch did not write.
const IDENTITY_MATRIX: [f64; 16] = [
    1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
];

/// Writes one particle's record, with its lifetime as the 16-bit float nearest below it and its
/// seed above.
fn write_record(records: &mut [u32], index: u32, record: &[f64; 8], seed: u32) {
    let word = index as usize * RECORD_WORDS;
    for k in 0..7 {
        records[word + k] = (record[k] as f32).to_bits();
    }
    let bits = (record[7] as f32).to_bits();
    let exponent = ((bits >> 23) & 0xff) as i32 - 112;
    let half = if exponent <= 0 {
        0
    } else if exponent >= 31 {
        0x7bff
    } else {
        ((exponent as u32) << 10) | ((bits >> 13) & 0x3ff)
    };
    records[word + 7] = (half << 16) | (seed & 0xffff);
}

/// The value of a 16-bit float that [`write_record`] packed: 0, or a normal number.
fn half_float(half: u16) -> f64 {
    let exponent = i32::from(half >> 10);
    if exponent == 0 {
        return 0.0;
    }
    (1.0 + f64::from(half & 0x3ff) / 1024.0) * f64::from(exponent - 15).exp2()
}

/// Grows a births' box by the newest birth place.
fn grow_births(births: &mut [f64; 12], record: &[f64; 8]) {
    for c in 0..3 {
        births[c] = births[c].min(record[c]);
        births[3 + c] = births[3 + c].max(record[c]);
    }
}

/// The PCG hash of a 32-bit value, for the seed that a system makes once.
fn pcg(value: u32) -> u32 {
    let state = value.wrapping_mul(747_796_405).wrapping_add(2_891_336_453);
    let word = ((state >> ((state >> 28) + 4)) ^ state).wrapping_mul(277_803_737);
    (word >> 22) ^ word
}

/// Writes the seed of particle `seeds[1]` of the system whose seed is `seeds[0]` at `seeds[2]`,
/// and fills `out` with that particle's numbers from 0 up to 1, one for each channel.
fn randomize(seeds: &mut [u32; 3], out: &mut [f64; ROLLS]) {
    let mut state = (seeds[SEED_SYSTEM] ^ seeds[SEED_NUMBER])
        .wrapping_mul(747_796_405)
        .wrapping_add(2_891_336_453);
    let mut word = ((state >> ((state >> 28) + 4)) ^ state).wrapping_mul(277_803_737);
    let seed = (word >> 22) ^ word;
    seeds[SEED_PARTICLE] = seed;
    for (c, value) in out.iter_mut().enumerate() {
        let channel = (c as u32).wrapping_mul(2_654_435_769);
        state = (seed ^ channel)
            .wrapping_mul(747_796_405)
            .wrapping_add(2_891_336_453);
        word = ((state >> ((state >> 28) + 4)) ^ state).wrapping_mul(277_803_737);
        *value = (((word >> 22) ^ word) >> 8) as f64 / 16_777_216.0;
    }
}

/// Moves the record's place and velocity from the emitter's space to the world, between the
/// emitter's places in the two frames, then into the system's space.
fn place_followed(record: &mut [f64; 8], follow: &Follow, share: f64) {
    let mut point = [0.0f64; 3];
    let mut moved = [0.0f64; 3];
    for c in 0..3 {
        let from = follow.last[12 + c];
        point[c] = from + (follow.now[12 + c] - from) * share;
        moved[c] = 0.0;
        for k in 0..3 {
            let axis = follow.now[4 * k + c];
            point[c] += axis * record[k];
            moved[c] += axis * record[4 + k];
        }
    }
    for c in 0..3 {
        let mut place = follow.to_local[12 + c];
        let mut speed = 0.0;
        for k in 0..3 {
            place += follow.to_local[4 * k + c] * point[k];
            speed += follow.to_local[4 * k + c] * moved[k];
        }
        record[c] = place;
        record[4 + c] = speed;
    }
}

/// The height over which the air slows to the ground, in meters.
const WIND_GROUND_HEIGHT: f64 = 2.0;
/// The distance over which the noise's curl is measured, in noise cells.
const WIND_CURL_STEP: f64 = 0.02;
/// How long a gust that a page sends keeps its strength, in seconds.
const WIND_SENT_LIFE: f64 = 8.0;
/// The height that the grid samples at, where the air moves at its full speed.
const WIND_FULL_HEIGHT: f64 = 100.0;
/// How long a long gust takes to rise to its strength, in seconds.
const WIND_SURGE_RISE: f64 = 1.2;
/// How long a long gust takes to fall back to the steady wind, in seconds.
const WIND_SURGE_FALL: f64 = 1.2;
/// The least calm between two long gusts, in seconds.
const WIND_SURGE_REST: f64 = 2.0;
/// The share of the set hold by which one long gust's hold may differ, either way.
const WIND_SURGE_SPREAD: f64 = 0.3;
/// The least share of the turn by which a long gust's heading leaves the wind's.
const WIND_SURGE_LEAST_TURN: f64 = 0.35;

/// The first value of the engine's `pcg3d` hash as a signed whole number, which value noise reads.
fn wind_lattice(x: i32, y: i32, z: i32) -> i32 {
    let mut px = x.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
    let mut py = y.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
    let mut pz = z.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
    px = px.wrapping_add(py.wrapping_mul(pz));
    py = py.wrapping_add(pz.wrapping_mul(px));
    pz = pz.wrapping_add(px.wrapping_mul(py));
    px ^= (px as u32 >> 16) as i32;
    py ^= (py as u32 >> 16) as i32;
    pz ^= (pz as u32 >> 16) as i32;
    px = px.wrapping_add(py.wrapping_mul(pz));
    px
}

/// A number from 0 up to 1 made from the top 24 bits of a hash.
fn wind_unit(hash: i32) -> f64 {
    ((hash as u32 >> 8) as f64) / 16_777_216.0
}

/// Perlin's fade curve, flat at both ends.
fn wind_fade(t: f64) -> f64 {
    t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
}

/// A blend of two numbers.
fn wind_blend(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

/// A value noise corner's number, from 0 up to 1.
fn wind_corner(x: i32, y: i32, z: i32) -> f64 {
    wind_unit(wind_lattice(x, y, z))
}

/// The engine library's value noise in 3D, from 0 to 1.
fn wind_value3(px: f64, py: f64, pz: f64) -> f64 {
    let fx = px.floor();
    let fy = py.floor();
    let fz = pz.floor();
    let u = wind_fade(px - fx);
    let v = wind_fade(py - fy);
    let w = wind_fade(pz - fz);
    let (ix, iy, iz) = (fx as i32, fy as i32, fz as i32);
    wind_blend(
        wind_blend(
            wind_blend(wind_corner(ix, iy, iz), wind_corner(ix + 1, iy, iz), u),
            wind_blend(
                wind_corner(ix, iy + 1, iz),
                wind_corner(ix + 1, iy + 1, iz),
                u,
            ),
            v,
        ),
        wind_blend(
            wind_blend(
                wind_corner(ix, iy, iz + 1),
                wind_corner(ix + 1, iy, iz + 1),
                u,
            ),
            wind_blend(
                wind_corner(ix, iy + 1, iz + 1),
                wind_corner(ix + 1, iy + 1, iz + 1),
                u,
            ),
            v,
        ),
        w,
    )
}

/// The height's factor of the wind: one at the top, and one less the ground's share at the ground.
fn wind_profile(wind: &WindField, y: f64) -> f64 {
    1.0 - wind.base[2] * (-(y.max(0.0)) / WIND_GROUND_HEIGHT).exp()
}

/// The stream function of the swirl, in noise cells, at a place and a time.
fn wind_stream(wind: &WindField, p: [f64; 3]) -> f64 {
    let drift = wind.swirl[2] * wind.time;
    wind_value3(
        p[0] * wind.swirl[1] + drift + wind.base[3],
        p[1] * wind.swirl[1],
        p[2] * wind.swirl[1] + drift * 0.5,
    )
}

/// The turn that one gust gives the air at a place, in meters a second.
fn wind_gust_wave(
    wind: &WindField,
    center: [f64; 2],
    strength: f64,
    p: [f64; 3],
    height: f64,
) -> [f64; 3] {
    let g = [p[0] - center[0], p[2] - center[1]];
    let distance = (g[0] * g[0] + g[1] * g[1]).sqrt() / wind.gust[1];
    let reach = distance * distance;
    if reach >= 9.0 {
        return [0.0; 3];
    }
    let envelope = (-reach).exp() * (distance * wind.gust[2]).cos() * strength * height;
    [
        (g[1] / wind.gust[1]) * envelope,
        0.0,
        -(g[0] / wind.gust[1]) * envelope,
    ]
}

/// One long gust of the schedule: the time it starts, how long it holds, and its heading.
struct WindSurge {
    start: f64,
    hold: f64,
    heading: f64,
}

/// The time from one long gust's slot to the next, stretched to the longest gust and its calm.
fn wind_surge_cycle(wind: &WindField) -> f64 {
    let [_, every, hold, _] = wind.surge;
    every.max(wind_surge_longest(hold))
}

/// The longest a long gust of the set hold lasts with the calm after it, in seconds.
fn wind_surge_longest(hold: f64) -> f64 {
    WIND_SURGE_RISE + hold * (1.0 + WIND_SURGE_SPREAD) + WIND_SURGE_FALL + WIND_SURGE_REST
}

/// The long gust of slot `k`. Its start within the slot, its hold and its heading come from the
/// integer hashes that the shaders use. The gusts blow from the two sides of the wind in turn, each
/// at least about a third of the turn from it.
fn wind_surge_of(wind: &WindField, cycle: f64, k: i32) -> WindSurge {
    let [_, _, hold, turn] = wind.surge;
    let seed = wind.base[3].floor() as i32;
    let offset = wind_unit(wind_lattice(k, 1, seed));
    let stretch = wind_unit(wind_lattice(k, 2, seed));
    let veer = wind_unit(wind_lattice(k, 3, seed));
    let side = if k & 1 == 0 { 1.0 } else { -1.0 };
    WindSurge {
        start: k as f64 * cycle + offset * (cycle - wind_surge_longest(hold)),
        hold: hold * (1.0 + WIND_SURGE_SPREAD * (2.0 * stretch - 1.0)),
        heading: wind.base[1]
            + turn * side * (WIND_SURGE_LEAST_TURN + (1.0 - WIND_SURGE_LEAST_TURN) * veer),
    }
}

/// A long gust's share of its strength `age` seconds after it starts: a straight rise, a hold and a
/// straight fall.
fn wind_surge_level(age: f64, hold: f64) -> f64 {
    let rise = (age / WIND_SURGE_RISE).clamp(0.0, 1.0);
    let fall = ((WIND_SURGE_RISE + hold + WIND_SURGE_FALL - age) / WIND_SURGE_FALL).clamp(0.0, 1.0);
    rise.min(fall)
}

/// The long gust that blows at the field's time, across the ground in meters a second. It blows the
/// same at every place, and only the gust of the time's own slot blows.
fn wind_surge(wind: &WindField) -> [f64; 2] {
    let strength = wind.surge[0];
    if strength <= 0.0 {
        return [0.0, 0.0];
    }
    let cycle = wind_surge_cycle(wind);
    let surge = wind_surge_of(wind, cycle, (wind.time / cycle).floor() as i32);
    let level = wind_surge_level(wind.time - surge.start, surge.hold);
    if level <= 0.0 {
        return [0.0, 0.0];
    }
    // The gust's pulse: a slow noise in time from 0.8 to 1.2.
    let seed = wind.base[3].floor() as i32;
    let at = wind.time * 1.3;
    let whole = at.floor();
    let f = at - whole;
    let a = wind_unit(wind_lattice(whole as i32, 4, seed));
    let b = wind_unit(wind_lattice(whole as i32 + 1, 4, seed));
    let pulse = 0.8 + 0.4 * wind_blend(a, b, f * f * (3.0 - 2.0 * f));
    let speed = level * strength * pulse;
    [surge.heading.cos() * speed, surge.heading.sin() * speed]
}

/// The share of a long gust's strength that has blown over its first `age` seconds, in seconds.
fn surge_carried(age: f64, hold: f64) -> f64 {
    if age <= 0.0 {
        return 0.0;
    }
    if age < WIND_SURGE_RISE {
        return age * age / (2.0 * WIND_SURGE_RISE);
    }
    let held = (age - WIND_SURGE_RISE).min(hold);
    let after = (age - WIND_SURGE_RISE - hold).clamp(0.0, WIND_SURGE_FALL);
    0.5 * WIND_SURGE_RISE + held + after - after * after / (2.0 * WIND_SURGE_FALL)
}

/// How far the long gusts have carried a particle over its `age`, across the ground in meters, as
/// the particle shader works it out: the air that each gust moved since the birth, less the lead
/// that drag `k` keeps it from taking on the gust blowing now.
fn surge_drift(wind: &WindField, age: f64, k: f64) -> [f64; 2] {
    let strength = wind.surge[0];
    if strength <= 0.0 {
        return [0.0, 0.0];
    }
    let cycle = wind_surge_cycle(wind);
    let now = (wind.time / cycle).floor() as i32;
    let lag = if k >= LITTLE_DRAG {
        (1.0 - (-k * age).exp()) / k
    } else {
        0.0
    };
    let mut drift = [0.0, 0.0];
    for back in 0..4 {
        let surge = wind_surge_of(wind, cycle, now - back);
        let since = wind.time - surge.start;
        if since - age >= WIND_SURGE_RISE + surge.hold + WIND_SURGE_FALL {
            break;
        }
        let carried = surge_carried(since, surge.hold)
            - surge_carried(since - age, surge.hold)
            - wind_surge_level(since, surge.hold) * lag;
        drift[0] += surge.heading.cos() * carried;
        drift[1] += surge.heading.sin() * carried;
    }
    [drift[0] * strength, drift[1] * strength]
}

/// The wind's steady velocity at a world place, in meters a second: the base wind, the long gusts,
/// the gust that travels through it, the swirl, and the gust that a page sent. It matches the
/// shaders' sampling beyond the grid, so the events land where the picture shows the particle.
fn wind_steady(wind: &WindField, p: [f64; 3]) -> [f64; 3] {
    let height = wind_profile(wind, p[1]);
    let cos = wind.base[1].cos();
    let sin = wind.base[1].sin();
    let surge = wind_surge(wind);
    let mut v = [
        (cos * wind.base[0] + surge[0]) * height,
        0.0,
        (sin * wind.base[0] + surge[1]) * height,
    ];

    let travel = wind.gust[3] * wind.time;
    let wave = wind_gust_wave(wind, [cos * travel, sin * travel], wind.gust[0], p, height);
    v[0] += wave[0];
    v[2] += wave[2];

    if wind.sent[2] != 0.0 {
        let age = wind.time - wind.sent[3];
        if (0.0..WIND_SENT_LIFE).contains(&age) {
            let sent = [
                wind.sent[0] + cos * wind.gust[3] * age,
                wind.sent[1] + sin * wind.gust[3] * age,
            ];
            let wane = 1.0 - age / WIND_SENT_LIFE;
            let wave = wind_gust_wave(wind, sent, wind.sent[2] * wane, p, height);
            v[0] += wave[0];
            v[2] += wave[2];
        }
    }

    // The swirl: the curl of one stream function in the ground plane.
    let step = WIND_CURL_STEP / wind.swirl[1];
    let front = wind_stream(wind, [p[0], p[1], p[2] + step]);
    let back = wind_stream(wind, [p[0], p[1], p[2] - step]);
    let right = wind_stream(wind, [p[0] + step, p[1], p[2]]);
    let left = wind_stream(wind, [p[0] - step, p[1], p[2]]);
    let scale = wind.swirl[0] * height / (2.0 * step);
    v[0] += (front - back) * scale;
    v[2] -= (right - left) * scale;
    v
}

/// The share of the air's velocity that carries a particle `t` seconds into its flight under drag
/// `k`, and the share that its velocity gains. They match the shader's closed-form difference, so
/// the events' place matches the particle that the picture draws.
fn wind_shift(w: [f64; 3], k: f64, t: f64) -> ([f64; 3], [f64; 3]) {
    let (reach, gained) = if k < LITTLE_DRAG {
        (t, 1.0)
    } else {
        let decay = (-k * t).exp();
        (t - (1.0 - decay) / k, 1.0 - decay)
    };
    (
        [w[0] * reach, w[1] * reach, w[2] * reach],
        [w[0] * gained, w[1] * gained, w[2] * gained],
    )
}

/// Where a flight that `io` describes ends after its time, written into `io`.
fn flight(motion: &Motion, io: &mut [f64; FLIGHT_FLOATS]) {
    let t = io[FLIGHT_T];
    let k = motion.drag;
    if k < LITTLE_DRAG {
        io[FLIGHT_OUT_P] = io[FLIGHT_P] + io[FLIGHT_V] * t + 0.5 * motion.gx * t * t;
        io[FLIGHT_OUT_P + 1] = io[FLIGHT_P + 1] + io[FLIGHT_V + 1] * t + 0.5 * motion.gy * t * t;
        io[FLIGHT_OUT_P + 2] = io[FLIGHT_P + 2] + io[FLIGHT_V + 2] * t + 0.5 * motion.gz * t * t;
        io[FLIGHT_OUT_V] = io[FLIGHT_V] + motion.gx * t;
        io[FLIGHT_OUT_V + 1] = io[FLIGHT_V + 1] + motion.gy * t;
        io[FLIGHT_OUT_V + 2] = io[FLIGHT_V + 2] + motion.gz * t;
        return;
    }
    let decay = (-k * t).exp();
    let share = (1.0 - decay) / k;
    for c in 0..3 {
        let end = match c {
            0 => motion.wx + motion.gx / k,
            1 => motion.wy + motion.gy / k,
            _ => motion.wz + motion.gz / k,
        };
        let v = io[FLIGHT_V + c] - end;
        io[FLIGHT_OUT_P + c] = io[FLIGHT_P + c] + end * t + v * share;
        io[FLIGHT_OUT_V + c] = end + v * decay;
    }
}

/// Finds the first time after 0 at which the flight that `io` describes falls onto the ground,
/// within its time, and writes it at `FLIGHT_HIT`, or -1 for none.
fn impact(motion: &Motion, io: &mut [f64; FLIGHT_FLOATS]) {
    let ground = motion.ground_height;
    let g = motion.gy;
    let limit = io[FLIGHT_T];
    let vy = io[FLIGHT_V + 1];
    let rise = io[FLIGHT_P + 1] - ground;
    let mut t = limit;
    let d = vy * vy - 2.0 * g * rise;
    if g < 0.0 && d >= 0.0 {
        t = (-vy - d.sqrt()) / g;
    } else if vy < 0.0 {
        t = rise / -vy;
    }
    t = t.min(limit).max(0.0);
    let mut probe = *io;
    for _ in 0..IMPACT_STEPS {
        probe[FLIGHT_T] = t;
        flight(motion, &mut probe);
        let fall = probe[FLIGHT_OUT_V + 1].min(-1e-3);
        t = (t - (probe[FLIGHT_OUT_P + 1] - ground) / fall)
            .min(limit)
            .max(0.0);
    }
    // A flight that ends near the ground counts only while it falls, so one that bounced up off
    // it does not meet it again at once.
    probe[FLIGHT_T] = t;
    flight(motion, &mut probe);
    let near = (probe[FLIGHT_OUT_P + 1] - ground).abs() < 0.01;
    io[FLIGHT_HIT] = if near && t > 0.0 && probe[FLIGHT_OUT_V + 1] < 0.0 {
        t
    } else {
        -1.0
    };
}

/// Writes the state of the particle that `input` describes, at its age, into `out`.
fn state_at(motion: &Motion, input: &[f64; PARTICLE_FLOATS], out: &mut ParticleState) {
    let mut leg = [0.0f64; FLIGHT_FLOATS];
    leg[..6].copy_from_slice(&input[..6]);
    leg[FLIGHT_T] = input[PARTICLE_AGE];
    out.alive = true;
    let mut stopped = false;
    if motion.ground_mode != GROUND_NONE {
        for bounce in 0..=BOUNCES {
            impact(motion, &mut leg);
            let hit = leg[FLIGHT_HIT];
            if hit < 0.0 {
                break;
            }
            let left = leg[FLIGHT_T] - hit;
            leg[FLIGHT_T] = hit;
            flight(motion, &mut leg);
            if motion.ground_mode == GROUND_KILL {
                out.alive = false;
                break;
            }
            leg[FLIGHT_P] = leg[FLIGHT_OUT_P];
            leg[FLIGHT_P + 1] = motion.ground_height;
            leg[FLIGHT_P + 2] = leg[FLIGHT_OUT_P + 2];
            if motion.ground_mode == GROUND_STICK || bounce == BOUNCES {
                leg[FLIGHT_V] = 0.0;
                leg[FLIGHT_V + 1] = 0.0;
                leg[FLIGHT_V + 2] = 0.0;
                leg[FLIGHT_T] = 0.0;
                stopped = true;
                break;
            }
            let keep = 1.0 - motion.friction;
            leg[FLIGHT_V] = leg[FLIGHT_OUT_V] * keep;
            leg[FLIGHT_V + 1] = -leg[FLIGHT_OUT_V + 1] * motion.restitution;
            leg[FLIGHT_V + 2] = leg[FLIGHT_OUT_V + 2] * keep;
            leg[FLIGHT_T] = left;
        }
    }
    flight(motion, &mut leg);
    out.px = leg[FLIGHT_OUT_P];
    out.py = leg[FLIGHT_OUT_P + 1];
    out.pz = leg[FLIGHT_OUT_P + 2];
    out.vx = if stopped { 0.0 } else { leg[FLIGHT_OUT_V] };
    out.vy = if stopped { 0.0 } else { leg[FLIGHT_OUT_V + 1] };
    out.vz = if stopped { 0.0 } else { leg[FLIGHT_OUT_V + 2] };
    if motion.turbulence <= 0.0 {
        return;
    }
    let s = (input[PARTICLE_SEED] as u32 & 0xffff) as f64 * 0.013;
    let q = motion.turbulence_scale;
    let drift = motion.turbulence_speed * input[PARTICLE_AGE];
    for c in 0..3 {
        let mut moved = 0.0;
        for later in (0..2).rev() {
            let mut noise = [0.0f64; 4];
            for a in 0..3 {
                noise[a] = input[PARTICLE_BIRTH + a] * q
                    + s
                    + later as f64 * drift
                    + NOISE_CHANNELS[c * 3 + a];
            }
            simplex3(&mut noise);
            moved += (later as f64 * 2.0 - 1.0) * noise[3];
        }
        match c {
            0 => out.px += motion.turbulence * moved,
            1 => out.py += motion.turbulence * moved,
            _ => out.pz += motion.turbulence * moved,
        }
    }
    if motion.ground_mode != GROUND_NONE {
        out.py = out.py.max(motion.ground_height);
    }
}

/// One corner's part of simplex noise at the corner (cx, cy, cz), from the offset in `io`'s first
/// three numbers, added to its fourth.
fn corner(cx: i32, cy: i32, cz: i32, io: &mut [f64; 4]) {
    let x = io[0];
    let y = io[1];
    let z = io[2];
    let t = (0.6 - (x * x + y * y + z * z)).max(0.0);
    if t == 0.0 {
        return;
    }
    // The first word of the pcg3d hash of the lattice point, then Perlin's gradient that it picks.
    let mut px = (cx.wrapping_mul(1_664_525) as u32).wrapping_add(1_013_904_223);
    let mut py = (cy.wrapping_mul(1_664_525) as u32).wrapping_add(1_013_904_223);
    let mut pz = (cz.wrapping_mul(1_664_525) as u32).wrapping_add(1_013_904_223);
    px = px.wrapping_add(py.wrapping_mul(pz));
    py = py.wrapping_add(pz.wrapping_mul(px));
    pz = pz.wrapping_add(px.wrapping_mul(py));
    px ^= px >> 16;
    py ^= py >> 16;
    pz ^= pz >> 16;
    let k = (px.wrapping_add(py.wrapping_mul(pz))) & 15;
    let u = if k < 8 { x } else { y };
    let v = if k < 4 {
        y
    } else if k == 12 || k == 14 {
        x
    } else {
        z
    };
    let t2 = t * t;
    io[3] += t2 * t2 * ((if k & 1 == 0 { u } else { -u }) + (if k & 2 == 0 { v } else { -v }));
}

/// Simplex noise in 3D at the point in `io`'s first three numbers, from about -1 to 1, written
/// into its fourth.
fn simplex3(io: &mut [f64; 4]) {
    let x = io[0];
    let y = io[1];
    let z = io[2];
    let skew = (x + y + z) / 3.0;
    let cx = to_int32((x + skew).floor());
    let cy = to_int32((y + skew).floor());
    let cz = to_int32((z + skew).floor());
    let unskew = (cx as f64 + cy as f64 + cz as f64) / 6.0;
    let x0 = x - (cx as f64 - unskew);
    let y0 = y - (cy as f64 - unskew);
    let z0 = z - (cz as f64 - unskew);
    // step(x0.yzx, x0.xyz): 1 where the first is no larger; i1 = min(g, l.zxy), i2 = max(g, l.zxy).
    let gx = i32::from(y0 <= x0);
    let gy = i32::from(z0 <= y0);
    let gz = i32::from(x0 <= z0);
    let i1x = gx.min(1 - gz);
    let i1y = gy.min(1 - gx);
    let i1z = gz.min(1 - gy);
    let i2x = gx.max(1 - gz);
    let i2y = gy.max(1 - gx);
    let i2z = gz.max(1 - gy);
    io[3] = 0.0;
    for c in 0..4 {
        let ox = match c {
            0 => 0,
            1 => i1x,
            2 => i2x,
            _ => 1,
        };
        let oy = match c {
            0 => 0,
            1 => i1y,
            2 => i2y,
            _ => 1,
        };
        let oz = match c {
            0 => 0,
            1 => i1z,
            2 => i2z,
            _ => 1,
        };
        let back = c as f64 / 6.0;
        let mut offset = [
            x0 - ox as f64 + back,
            y0 - oy as f64 + back,
            z0 - oz as f64 + back,
            0.0,
        ];
        corner(cx + ox, cy + oy, cz + oz, &mut offset);
        io[3] += offset[3];
    }
    io[3] *= 32.0;
}

/// A number as JavaScript's ToInt32 reads it, which the simplex lattice uses.
fn to_int32(value: f64) -> i32 {
    if !value.is_finite() {
        return 0;
    }
    let m = value.trunc() % 4_294_967_296.0;
    let m = if m < 0.0 { m + 4_294_967_296.0 } else { m };
    m as u32 as i32
}

/// The lamps that light one system in one view, from frame to frame: each place holds a light's row
/// and the share of its light that it gives now, or a share of 0 for an empty place.
#[derive(Clone, Copy, Debug, Default)]
struct HeldLamps {
    places: [(u32, f32); MAX_LAMPS],
    /// True when more lamps reached the system in the last frame than it takes.
    crowded: bool,
}

impl HeldLamps {
    /// The strongest point and spot lights of a view that reach a sphere, as a lit system's view
    /// block holds them: `lamps` are the view's lights, and `center` the sphere's middle relative to
    /// the view's camera. While no more lamps reach the sphere than the block holds, a new one gives
    /// its whole light at once. With more, now or in the frame before, a lamp that takes a place
    /// fades in over a few frames, and one that leaves fades out first. Area lights stay out: their
    /// records hold a shape where these hold a decay and a cone.
    fn pick(
        &mut self,
        lamps: &[VisibleLight],
        center: [f32; 3],
        radius: f32,
    ) -> [f32; LAMPS_FLOATS] {
        let mut kept = [(0f32, 0usize); MAX_LAMPS];
        let (mut count, mut reaching) = (0, 0);
        // The places to fill after this frame's lamps are known: a light that this frame's list
        // lacks, or whose range no longer reaches the sphere, gives none and leaves at once.
        let mut found = [usize::MAX; MAX_LAMPS];
        for (index, lamp) in lamps.iter().enumerate() {
            if lamp.kind != kind::POINT && lamp.kind != kind::SPOT {
                continue;
            }
            let mut weight = lamp_weight(lamp, center, radius);
            if weight <= 0.0 {
                continue;
            }
            reaching += 1;
            let held = (self.places.iter()).position(|&(l, share)| share > 0.0 && l == lamp.light);
            if let Some(place) = held {
                found[place] = index;
                weight *= LAMP_HOLD;
            }
            let place = (kept[..count].iter().position(|k| weight > k.0)).unwrap_or(count);
            if place >= MAX_LAMPS {
                continue;
            }
            count = (count + 1).min(MAX_LAMPS);
            kept.copy_within(place..count - 1, place + 1);
            kept[place] = (weight, index);
        }
        let kept = &kept[..count];
        let empty = found.iter().all(|&index| index == usize::MAX);
        // A lamp that found no place in the frame before was dark, so it fades in, even where the
        // lamps that held the places went out and left enough of them.
        let crowded = reaching > MAX_LAMPS;
        let at_once = empty || !(crowded || self.crowded);
        self.crowded = crowded;
        for (place, index) in self.places.iter_mut().zip(&mut found) {
            let stays = kept.iter().any(|&(_, k)| k == *index);
            place.1 = match (*index, stays) {
                (usize::MAX, _) => 0.0,
                (_, true) => (place.1 + LAMP_STEP).min(1.0),
                (_, false) => (place.1 - LAMP_STEP).max(0.0),
            };
            if place.1 <= 0.0 {
                *index = usize::MAX;
            }
        }
        for &(_, index) in kept {
            if found.contains(&index) {
                continue;
            }
            if let Some(free) = found.iter().position(|&k| k == usize::MAX) {
                found[free] = index;
                self.places[free] = (lamps[index].light, if at_once { 1.0 } else { LAMP_STEP });
            }
        }
        let mut out = [0f32; LAMPS_FLOATS];
        let filled = found.iter().zip(&self.places);
        for (k, (&index, &(_, share))) in filled.filter(|(k, _)| **k != usize::MAX).enumerate() {
            let lamp = &lamps[index];
            let at = k * LAMP_FLOATS;
            out[at..at + 3].copy_from_slice(&lamp.position);
            out[at + 3] = lamp.range;
            out[at + 4..at + 7].copy_from_slice(&lamp.color.map(|c| c * share));
            out[at + 7] = lamp.decay;
            out[at + 8..at + 11].copy_from_slice(&lamp.direction);
            out[at + 11] = lamp.cone_cos;
            out[MAX_LAMPS * LAMP_FLOATS + k] = lamp.penumbra_cos;
        }
        out
    }
}

/// A view's block of a system: the object's `matrix` moved by `offset`, its cell's place from the
/// view's camera, then the system's time, its map's `layer` and the birth times still to move, and
/// for a lit system the lamps that reach its `sphere`, which is relative to the cell as the matrix.
fn view_values(
    matrix: &[f32],
    offset: [f32; 4],
    system: &ParticleSystem,
    layer: u32,
    lit: Option<(&mut HeldLamps, &[VisibleLight], [f32; 4])>,
) -> [f32; LIT_WRITTEN_BYTES / 4] {
    let mut block = [0f32; LIT_WRITTEN_BYTES / 4];
    for (r, row) in matrix.as_chunks::<4>().0.iter().enumerate() {
        block[r * 4..r * 4 + 4].copy_from_slice(row);
        block[r * 4 + 3] += offset[r];
    }
    let [first, shift] = system.rebase();
    block[12] = system.time();
    block[13] = layer as f32;
    block[14] = first;
    block[15] = shift;
    if let Some((held, lamps, [x, y, z, radius])) = lit {
        let center = [x + offset[0], y + offset[1], z + offset[2]];
        block[VIEW_WRITTEN_BYTES / 4..].copy_from_slice(&held.pick(lamps, center, radius));
    }
    block
}

/// How much a lamp matters to a sphere of `radius` at `center`, both relative to the camera: 0 for
/// one whose range ends before the sphere.
fn lamp_weight(lamp: &VisibleLight, center: [f32; 3], radius: f32) -> f32 {
    let length = |v: [f32; 3]| (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    let away: [f32; 3] = std::array::from_fn(|k| lamp.position[k] - center[k]);
    let gap = (length(away) - radius).max(0.0);
    // A light may give no end to its range, as an infinite number.
    if gap >= lamp.range || lamp.range <= 0.0 {
        return 0.0;
    }
    let window = (1.0 - (gap / lamp.range).powi(4)).powi(2);
    let near = gap.max(LAMP_NEAREST);
    let [r, g, b] = lamp.color;
    let bright = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    let seen = (lamp.range / length(lamp.position).max(1e-3)).min(1.0);
    bright * window / near.powf(lamp.decay.clamp(0.0, 4.0)) * seen * seen
}

/// The ids that a builder gives the particle systems' GPU objects.
#[derive(Clone, Copy, Debug)]
pub(crate) struct ParticleIds {
    /// The first buffer id: each system takes three from it, its records, its values and its
    /// views' blocks.
    pub buffers: u32,
    /// The first bind group id: one for each system.
    pub groups: u32,
    /// The first bind group id of the views' depth groups: one for each view.
    pub depth_groups: u32,
    /// The texture that stands in for a view's depth copy: one texel at the far plane.
    pub blank_depth: u32,
    /// The texture that stands in for a wind field: one texel that a system without a field binds.
    pub blank_wind: u32,
    /// The sampler of that texel.
    pub blank_wind_sampler: u32,
    /// The first bind group id of the views' frame groups for lit systems: one for each view.
    pub frame_groups: u32,
    /// The buffer of the shadow settings, and the samplers of the shadow map's texels and of the
    /// environment, which the surfaces' frame groups bind too. WebGL2 reads the shadow map with no
    /// sampler, and passes 0.
    pub shadows: u32,
    pub shadow_texels: u32,
    pub filtering: u32,
}

/// What the frame groups of lit systems bind beside the objects of [`ParticleIds`]: the textures
/// that light the views' surfaces in the frame.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct LitInputs {
    pub shadow_map: u32,
    /// The shared array whose first layer holds the clouds' shade.
    pub tables: u32,
    pub probe_grid: u32,
}

/// The views of a frame, as the particle pass reads them.
pub(crate) struct ParticleViews<'a, 'b> {
    pub count: usize,
    /// A view's values, or `None` for a view that draws nothing.
    pub frame: &'b dyn Fn(usize) -> Option<&'a ViewFrame>,
    /// The buffer of a view's frame values, with the bytes of it that a group binds, or 0 for all.
    pub buffer: &'b dyn Fn(ViewId) -> (u32, u32),
    /// The point, spot and area lights that a view sees.
    pub lamps: &'b dyn Fn(ViewId) -> &'a [VisibleLight],
    pub lit: LitInputs,
}

impl ParticleIds {
    /// Takes the ids of the systems' objects from `ids`. The shadow settings buffer and the
    /// filtering sampler are the builder's; the shadow texel sampler starts at 0, since WebGL2
    /// reads the shadow map without one, and the WebGPU builder sets its own.
    pub(crate) const fn take(ids: &mut IdRow, shadows: u32, filtering: u32) -> Self {
        Self {
            buffers: ids.buffers(3 * MAX_SYSTEMS as u32),
            groups: ids.groups(MAX_SYSTEMS as u32),
            depth_groups: ids.groups(MAX_VIEWS as u32),
            blank_depth: ids.textures(1),
            blank_wind: ids.textures(1),
            blank_wind_sampler: ids.samplers(1),
            frame_groups: ids.groups(MAX_VIEWS as u32),
            shadows,
            shadow_texels: 0,
            filtering,
        }
    }

    fn records(&self, index: usize) -> u32 {
        self.buffers + 3 * index as u32
    }

    fn values(&self, index: usize) -> u32 {
        self.records(index) + 1
    }

    fn views(&self, index: usize) -> u32 {
        self.records(index) + 2
    }

    fn group(&self, index: usize) -> u32 {
        self.groups + index as u32
    }

    fn depth_group(&self, view: ViewId) -> u32 {
        self.depth_groups + view.index() as u32
    }

    fn frame_group(&self, view: ViewId) -> u32 {
        self.frame_groups + view.index() as u32
    }
}

/// What the GPU has of one system.
#[derive(Clone, Debug, Default)]
struct Made {
    /// The number of the system that these objects are for: a system that takes the id of a
    /// destroyed one makes them again.
    serial: u32,
    /// The lamps of a lit system, by view.
    lamps: Vec<HeldLamps>,
    /// Bytes of the records buffer, 0 before it exists.
    records: u32,
    /// Views that the views' buffer holds blocks for, 0 before it exists.
    views: u32,
    /// True once the values buffer exists.
    values: bool,
    /// The frame's draw: the records it reads and the map's layer, or none.
    drawn: u32,
    /// True for a system that takes the scene's light, whose views' blocks hold its lamps.
    lit: bool,
    /// True for a system that draws as a strip.
    joined: bool,
    /// The array and sampler of the system's wind field, or of the blank texel.
    wind_pair: (u32, u32),
}

/// A builder's GPU objects of the particle systems, and each system's draw in the frame.
#[derive(Debug)]
pub(crate) struct ParticlePass {
    ids: ParticleIds,
    made: Vec<Made>,
    /// Views whose depth group exists.
    depth_views: usize,
    /// The texture that the camera's depth group binds: the blank texel or the depth copy.
    camera_depth: u32,
    /// True once the blank depth texture exists.
    blank: bool,
    /// True once the blank wind texture and its bind group exist.
    blank_wind: bool,
    /// Views whose frame group for lit systems exists, and what those groups bind.
    frame_views: usize,
    bound: LitInputs,
}

impl ParticlePass {
    pub(crate) fn new(ids: ParticleIds) -> Self {
        Self {
            ids,
            made: Vec::new(),
            depth_views: 0,
            camera_depth: 0,
            blank: false,
            blank_wind: false,
            frame_views: 0,
            bound: LitInputs::default(),
        }
    }

    /// Makes the frame groups of lit systems for each view that has none, or whose group went out of
    /// date.
    fn bind_frames(
        &mut self,
        list: &mut DrawList,
        views: &ParticleViews,
    ) -> Result<(), RecordError> {
        let ids = self.ids;
        for index in self.frame_views..views.count {
            let view = ViewId::from_index(index);
            let (frame, bytes) = (views.buffer)(view);
            let entries = [
                [0, resource_kind::BUFFER, frame, 0, bytes],
                [3, resource_kind::TEXTURE, views.lit.tables, 0, 0],
                [4, resource_kind::TEXTURE, views.lit.shadow_map, 0, 0],
                [6, resource_kind::BUFFER, ids.shadows, 0, 0],
                [10, resource_kind::TEXTURE, views.lit.probe_grid, 0, 0],
                [13, resource_kind::SAMPLER, ids.filtering, 0, 0],
                [14, resource_kind::SAMPLER, ids.shadow_texels, 0, 0],
            ];
            let count = entries.len() - usize::from(ids.shadow_texels == 0);
            let mut words = [0u32; 3 + 5 * 7];
            words[..3].copy_from_slice(&[
                ids.frame_group(view),
                bind_layout::PARTICLE_FRAME,
                count as u32,
            ]);
            for (k, entry) in entries[..count].iter().enumerate() {
                words[3 + 5 * k..8 + 5 * k].copy_from_slice(entry);
            }
            list.push(Op::CreateBindGroup, &words[..3 + 5 * count])?;
        }
        self.frame_views = self.frame_views.max(views.count);
        Ok(())
    }

    /// Bytes that a frame may copy into its arena for the systems, with `views` views: the
    /// records of a system whose buffer the GPU lacks, else its marked records, its values, and a
    /// block for each view.
    pub(crate) fn upload_bound(&self, table: &ParticleTable, views: usize) -> usize {
        table
            .ids()
            .filter_map(|id| Some((id, table.get(id)?)))
            .map(|(id, s)| {
                let made = self.made.get(id as usize - 1).map_or(0, |m| m.records);
                let around = ((RING_BEFORE + RING_AFTER) * RECORD_BYTES) as usize;
                let records = if made < s.gpu_bytes() {
                    s.gpu_bytes() as usize
                } else {
                    s.marked_bytes() + around
                };
                records + PARAM_FLOATS * 4 + views * LIT_WRITTEN_BYTES
            })
            .sum()
    }

    /// Makes the GPU objects that the scene's systems need, uploads their marked records and
    /// changed values, and writes each view's block of each system: the object's matrix moved by
    /// its cell's offset from the view's camera, the system's time and its map's layer, for each
    /// view of `sight`, and the lamps of a lit system. `depth` is the texture of the camera's depth copy while the graph declares it, and
    /// `textures_made` says that the graph made its textures again. A system whose map's image is
    /// not on the GPU yet draws nothing.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn prepare<'a>(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        settings: &SceneSettings,
        table: &ParticleTable,
        scene: &SceneStorage,
        parity: usize,
        sight: &ParticleViews<'a, '_>,
        (depth, textures_made): (Option<u32>, bool),
    ) -> Result<(), RecordError> {
        let views = sight.count;
        if !self.blank && !table.is_empty() {
            list.push(
                Op::CreateTexture,
                &[
                    self.ids.blank_depth,
                    1,
                    1,
                    1,
                    format::R32_FLOAT,
                    texture_usage::TEXTURE_BINDING,
                    1,
                    1,
                    view_dimension::D2,
                ],
            )?;
            self.blank = true;
        }
        // A system without a wind field binds one texel, which its shader never reads.
        if !self.blank_wind && !table.is_empty() {
            list.push(
                Op::CreateTexture,
                &[
                    self.ids.blank_wind,
                    1,
                    1,
                    1,
                    format::RGBA16_FLOAT,
                    texture_usage::TEXTURE_BINDING,
                    1,
                    1,
                    view_dimension::D2_ARRAY,
                ],
            )?;
            list.push(
                Op::CreateSampler,
                &[
                    self.ids.blank_wind_sampler,
                    address::CLAMP_TO_EDGE,
                    address::CLAMP_TO_EDGE,
                    address::CLAMP_TO_EDGE,
                    filter::LINEAR,
                    filter::LINEAR,
                    filter::NEAREST,
                    0f32.to_bits(),
                    32f32.to_bits(),
                    compare::NONE,
                    1,
                ],
            )?;
            self.blank_wind = true;
        }
        if self.blank {
            let camera = depth.unwrap_or(self.ids.blank_depth);
            let first = if camera != self.camera_depth || textures_made {
                0
            } else {
                self.depth_views
            };
            for index in first..views {
                let view = ViewId::from_index(index);
                let texture = if index == ViewId::CAMERA.index() {
                    camera
                } else if index < self.depth_views {
                    continue;
                } else {
                    self.ids.blank_depth
                };
                list.push(
                    Op::CreateBindGroup,
                    &[
                        self.ids.depth_group(view),
                        bind_layout::PARTICLE_SCENE_DEPTH,
                        1,
                        0,
                        resource_kind::TEXTURE,
                        texture,
                        0,
                        0,
                    ],
                )?;
            }
            self.camera_depth = camera;
            self.depth_views = self.depth_views.max(views);
        }
        if self.made.len() < MAX_SYSTEMS {
            self.made.resize_with(MAX_SYSTEMS, Made::default);
        }
        for made in &mut self.made {
            made.drawn = 0;
        }
        let mut any_lit = false;
        for id in table.ids() {
            let Some(system) = table.get(id) else {
                continue;
            };
            let index = id as usize - 1;
            let ids = self.ids;
            let material = scene
                .materials()
                .get(system.slot as usize)
                .copied()
                .unwrap_or(0);
            let lit = material != 0
                && matches!(
                    settings.materials().shading(material - 1),
                    Ok(Shading::ParticleLit | Shading::ParticleStripLit)
                );
            any_lit |= lit;
            let made = &mut self.made[index];
            if made.serial != system.serial {
                *made = Made {
                    serial: system.serial,
                    ..Made::default()
                };
            }
            let lit_changed = made.lit != lit;
            made.lit = lit;
            made.joined = system.joined();
            let (block, written) = view_block(lit);
            let wind = system.wind_texture();
            let pair = if wind == 0 {
                (ids.blank_wind, ids.blank_wind_sampler)
            } else {
                settings
                    .textures()
                    .pair(Handle::from_raw(wind))
                    .unwrap_or((ids.blank_wind, ids.blank_wind_sampler))
            };
            let bytes = system.gpu_bytes();
            let mut group_changed = false;
            let mut all_records = false;
            if made.wind_pair != pair {
                made.wind_pair = pair;
                group_changed = true;
            }
            if made.records < bytes {
                list.push(
                    Op::CreateBuffer,
                    &[ids.records(index), bytes, usage::VERTEX | usage::COPY_DST],
                )?;
                made.records = bytes;
                all_records = true;
            }
            if !made.values {
                list.push(
                    Op::CreateBuffer,
                    &[
                        ids.values(index),
                        (PARAM_FLOATS * 4) as u32,
                        usage::UNIFORM | usage::COPY_DST,
                    ],
                )?;
                made.values = true;
                group_changed = true;
            }
            if (made.views as usize) < views || lit_changed {
                list.push(
                    Op::CreateBuffer,
                    &[
                        ids.views(index),
                        views as u32 * block,
                        usage::UNIFORM | usage::COPY_DST,
                    ],
                )?;
                made.views = views as u32;
                if lit {
                    made.lamps.resize(views, HeldLamps::default());
                }
                group_changed = true;
            }
            if group_changed {
                // The block that moves with the view comes first: the WebGL2 backend gives a draw's
                // offsets to a group's buffers in the order in which the group lists them.
                list.push(
                    Op::CreateBindGroup,
                    &[
                        ids.group(index),
                        bind_layout::PARTICLE,
                        4,
                        1,
                        resource_kind::BUFFER,
                        ids.views(index),
                        0,
                        written as u32,
                        0,
                        resource_kind::BUFFER,
                        ids.values(index),
                        0,
                        (PARAM_FLOATS * 4) as u32,
                        2,
                        resource_kind::TEXTURE,
                        made.wind_pair.0,
                        0,
                        0,
                        3,
                        resource_kind::SAMPLER,
                        made.wind_pair.1,
                        0,
                        0,
                    ],
                )?;
            }
            let record_bytes = |words: &[u32]| -> &[u8] {
                // SAFETY: a u32 slice is plain bytes of four times its length.
                unsafe { std::slice::from_raw_parts(words.as_ptr().cast::<u8>(), words.len() * 4) }
            };
            let mut write = |first: u32, words: &[u32]| -> Result<(), RecordError> {
                let (at, len) = arena.push(record_bytes(words))?;
                list.push(
                    Op::WriteBuffer,
                    &[ids.records(index), first * RECORD_BYTES, at, len],
                )?;
                Ok(())
            };
            let all = [(0, system.capacity)];
            let ranges = if all_records {
                &all[..]
            } else {
                &system.ranges[..system.range_count]
            };
            let words = |start: u32, end: u32| {
                &system.records[start as usize * RECORD_WORDS..end as usize * RECORD_WORDS]
            };
            let joined = system.joined();
            let before = if joined { RING_BEFORE } else { 0 };
            for &(start, end) in ranges {
                write(start + before, words(start, end))?;
            }
            // The copies of the ring's ends around it.
            if joined && !ranges.is_empty() {
                let last = system.capacity;
                write(0, words(last - 1, last))?;
                write(last + before, words(0, RING_AFTER.min(last)))?;
            }
            if system.values_changed || group_changed {
                let values = &system.values[..PARAM_FLOATS];
                // SAFETY: an f32 slice is plain bytes of four times its length.
                let bytes = unsafe {
                    std::slice::from_raw_parts(values.as_ptr().cast::<u8>(), values.len() * 4)
                };
                let (at, len) = arena.push(bytes)?;
                list.push(Op::WriteBuffer, &[ids.values(index), 0, at, len])?;
            }
            let count = system.drawn();
            // The map's layer, for a system whose material samples a map.
            let layer = if material == 0 {
                None
            } else {
                let map = settings.materials().map(material - 1, MapSlot::BaseColor);
                if map == Handle::NONE {
                    Some(0)
                } else {
                    settings.textures().ready_layer(map)
                }
            };
            if let Some(layer) = layer {
                made.drawn = count;
                if count > 0 {
                    self.write_views(list, arena, sight, scene, parity, system, index, layer)?;
                }
            }
        }
        // The groups go out of date in any frame that changes what they bind, also while no lit system
        // draws, and the next lit frame makes them again.
        if textures_made || self.bound != sight.lit {
            self.frame_views = 0;
            self.bound = sight.lit;
        }
        if any_lit {
            self.bind_frames(list, sight)?;
        }
        Ok(())
    }

    /// Writes each view's block of a system.
    #[allow(clippy::too_many_arguments)]
    fn write_views<'a>(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        views: &ParticleViews<'a, '_>,
        scene: &SceneStorage,
        parity: usize,
        system: &ParticleSystem,
        index: usize,
        layer: u32,
    ) -> Result<(), RecordError> {
        let slot = system.slot as usize;
        let matrix = &scene.world(parity).matrices()[slot * MATRIX_FLOATS..][..MATRIX_FLOATS];
        let cell = scene.cells()[slot];
        let cells = scene.cell_table();
        let lit = self.made[index].lit;
        let (stride, written) = view_block(lit);
        for k in 0..views.count {
            let Some(frame) = (views.frame)(k) else {
                continue;
            };
            let offset = cells.offset_of(cell, &frame.camera);
            let lit = lit.then(|| {
                let lamps = (views.lamps)(ViewId::from_index(k));
                let held = &mut self.made[index].lamps[k];
                (held, lamps, scene.world(parity).sphere(slot))
            });
            let block = view_values(matrix, offset, system, layer, lit);
            // SAFETY: an f32 array is plain bytes of four times its length.
            let bytes = unsafe { std::slice::from_raw_parts(block.as_ptr().cast::<u8>(), written) };
            let (at, len) = arena.push(bytes)?;
            list.push(
                Op::WriteBuffer,
                &[self.ids.views(index), k as u32 * stride, at, len],
            )?;
        }
        Ok(())
    }

    /// Records a system's draw in a view's transparent pass, with the pipeline and the map's group
    /// of its sorted bucket, after the view's frame group. It records nothing for a system that
    /// draws no records in the frame. It changes the bind groups after the frame's, so the caller
    /// sets its own groups again before its next draw. A lit system also binds its own frame group,
    /// at the offset `frame_at` of the view's values where the builder keeps them in a ring.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn record(
        &self,
        list: &mut DrawList,
        view: ViewId,
        id: u32,
        pipeline: u32,
        textures: u32,
        frame_at: Option<u32>,
    ) -> Result<bool, RecordError> {
        let index = id as usize - 1;
        let Some(made) = self.made.get(index).filter(|made| made.drawn > 0) else {
            return Ok(false);
        };
        let count = made.drawn;
        let ids = self.ids;
        list.push(Op::SetPipeline, &[pipeline])?;
        if made.lit {
            let group = ids.frame_group(view);
            match frame_at {
                Some(at) => list.push(Op::SetBindGroup, &[0, group, 1, at])?,
                None => list.push(Op::SetBindGroup, &[0, group, 0])?,
            };
        }
        list.push(
            Op::SetBindGroup,
            &[
                1,
                ids.group(index),
                1,
                view.index() as u32 * view_block(made.lit).0,
            ],
        )?;
        list.push(Op::SetBindGroup, &[2, ids.depth_group(view), 0])?;
        if textures != 0 {
            list.push(Op::SetBindGroup, &[3, textures, 0])?;
        }
        // WebGL2 reads the records of a strip through one buffer, whose attributes start one record
        // apart. WebGPU keeps an attribute inside its buffer's step, so it takes a slot for each.
        let slots = if made.joined && frame_at.is_none() {
            RING_BEFORE + 1 + RING_AFTER
        } else {
            1
        };
        for slot in 0..slots {
            let records = ids.records(index);
            list.push(
                Op::SetVertexBuffer,
                &[slot, records, slot * RECORD_BYTES, 0],
            )?;
        }
        list.push(Op::Draw, &[6, count, 0, 0])?;
        Ok(true)
    }

    /// True for a system that takes the scene's light, whose draw leaves its own frame group bound.
    pub(crate) fn is_lit(&self, id: u32) -> bool {
        self.made.get(id as usize - 1).is_some_and(|made| made.lit)
    }

    /// Forgets the GPU's objects after the GPU was lost, so the next frame makes them again.
    pub(crate) fn reset_gpu(&mut self) {
        self.made.clear();
        self.depth_views = 0;
        self.camera_depth = 0;
        self.blank = false;
        self.blank_wind = false;
        self.frame_views = 0;
    }
}

/// The bytes between two views' blocks of a system, and the bytes that the shader reads of each.
const fn view_block(lit: bool) -> (u32, usize) {
    if lit {
        (LIT_BLOCK_BYTES, LIT_WRITTEN_BYTES)
    } else {
        (VIEW_BLOCK_BYTES, VIEW_WRITTEN_BYTES)
    }
}

/// The copy of the camera's opaque depth that soft particles read, with its pipeline and bind
/// group.
#[derive(Debug)]
pub(crate) struct ParticleDepthCopy {
    group: u32,
    /// The copy's pipeline, for the scene depth's samples it was asked for.
    pipeline: Option<(u32, u32)>,
    /// The texture that the bind group reads, or 0 before it has a group.
    bound: u32,
}

impl ParticleDepthCopy {
    /// The copy, whose bind group takes the id `group`.
    pub(crate) fn new(group: u32) -> Self {
        Self {
            group,
            pipeline: None,
            bound: 0,
        }
    }

    /// Asks `pipelines` for the copy's pipeline from a scene depth of `samples` samples, and
    /// returns its id. A multisampled depth's build reads its first sample.
    pub(crate) fn request_pipeline(&mut self, pipelines: &mut PipelineCache, samples: u32) -> u32 {
        match self.pipeline {
            Some((id, kept)) if kept == samples => id,
            _ => {
                let template = if samples > 1 {
                    template::PARTICLE_DEPTH_MS
                } else {
                    template::PARTICLE_DEPTH
                };
                let id = pipelines.id(PipelineKey {
                    template,
                    permutation: 0,
                    vertex_format: 0,
                    color_format: DEPTH_COPY_FORMAT,
                    depth_format: format::NONE,
                    samples: 1,
                    state: state_flags::CULL_NONE,
                    bias: DepthBias::NONE,
                });
                self.pipeline = Some((id, samples));
                id
            }
        }
    }

    /// Binds the copy to `source`, the draw list's texture of the scene depth, when its group is
    /// new, the source moved, or the frame made the plan's textures again.
    pub(crate) fn prepare(
        &mut self,
        list: &mut DrawList,
        source: u32,
        textures_made: bool,
    ) -> Result<(), RecordError> {
        if !textures_made && self.bound == source {
            return Ok(());
        }
        let layout = match self.pipeline {
            Some((_, samples)) if samples > 1 => bind_layout::PARTICLE_DEPTH_MS,
            _ => bind_layout::VIEW_COPY,
        };
        list.push(
            Op::CreateBindGroup,
            &[
                self.group,
                layout,
                1,
                0,
                resource_kind::TEXTURE,
                source,
                0,
                0,
            ],
        )?;
        self.bound = source;
        Ok(())
    }

    /// Records the copy inside the render pass that the render graph began into its target.
    pub(crate) fn record(&self, list: &mut DrawList) -> Result<(), RecordError> {
        let Some((pipeline, _)) = self.pipeline else {
            return Ok(());
        };
        list.push(Op::SetPipeline, &[pipeline])?;
        list.push(Op::SetBindGroup, &[0, self.group, 0])?;
        list.push(Op::Draw, &[3, 1, 0, 0])?;
        Ok(())
    }

    /// Forgets the bind group, so the next frame makes it again, after the thread that draws
    /// replaced the GPU.
    pub(crate) fn reset_gpu(&mut self) {
        self.forget_sources();
    }

    /// Forgets the textures that the bind groups name, as the frame made the plan's textures again.
    /// A pass that sits out that frame then binds the new ones at its next draw.
    pub(crate) fn forget_sources(&mut self) {
        self.bound = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use null3d_core::scene::{Command, flags};

    #[test]
    fn the_analytic_wind_noise_matches_the_field_addons() {
        // The wind add-on's test holds this number for the engine library's value noise.
        assert!((wind_value3(0.0, 0.0, 0.0) - 0.608_151_853_1).abs() < 1e-9);
    }

    #[test]
    fn a_field_replaces_the_fixed_wind_and_reads_its_steady_air() {
        let (mut table, id) = emitter(4, 0, 0);
        let system = table.get_mut(id).unwrap();
        {
            let block = &mut system.emitter.block;
            let f = system.emitter.fixed + F_MOTION;
            block[f + 4] = 3.0;
            let w = system.emitter.fixed + F_WIND;
            block[w + 1] = 10.0;
            block[w + 2] = 20.0;
            block[w + 3] = 64.0;
            block[w + 4] = 1.0;
            // The base wind speed, with no heading or ground share.
            block[w + E_WIND_BASE] = 4.0;
            // The swirl's scale, which keeps its curl's step finite.
            block[w + E_WIND_SWIRL + 1] = 1.0;
            block[w + E_WIND_GUST + 1] = 8.0;
        }
        let motion = system.emitter.motion();
        assert_eq!([motion.wx, motion.wy, motion.wz], [0.0; 3]);
        assert_eq!(motion.wind.strength, 1.0);
        let air = wind_steady(&motion.wind, [11.0, WIND_FULL_HEIGHT, 20.0]);
        assert!((air[0] - 4.0).abs() < 1e-9);
        assert!(air[1].abs() < 1e-12);
        assert!(air[2].abs() < 1e-9);
    }

    #[test]
    fn a_long_gust_adds_the_same_air_everywhere_and_calms_between_gusts() {
        let mut wind = WindField {
            strength: 1.0,
            swirl: [0.0, 1.0, 0.0, 0.0],
            gust: [0.0, 8.0, 0.0, 0.0],
            surge: [8.0, 13.0, 4.5, 1.2],
            ..WindField::default()
        };
        let mut strongest = 0.0f64;
        let mut calm = 0;
        for tenth in 0..600 {
            wind.time = tenth as f64 / 10.0;
            let here = wind_steady(&wind, [0.0, WIND_FULL_HEIGHT, 0.0]);
            let there = wind_steady(&wind, [40.0, WIND_FULL_HEIGHT, -25.0]);
            assert!((here[0] - there[0]).abs() < 1e-9 && (here[2] - there[2]).abs() < 1e-9);
            let speed = here[0].hypot(here[2]);
            assert!(speed <= 1.2 * 8.0 + 1e-9);
            strongest = strongest.max(speed);
            if speed == 0.0 {
                calm += 1;
            }
        }
        assert!(strongest > 7.0, "the strongest gust was {strongest}");
        assert!(calm > 150, "calm for {calm} of 600 tenths");
    }

    #[test]
    fn a_long_gust_carries_an_old_particle_only_as_far_as_its_air_has_blown() {
        let mut wind = WindField {
            strength: 1.0,
            surge: [8.0, 13.0, 4.5, 1.2],
            ..WindField::default()
        };
        // With no drag, the drift is the gusts' air summed since the birth, step by step.
        let age = 10.0;
        let step = 0.001;
        for tenth in 200..800 {
            wind.time = tenth as f64 / 10.0;
            let drift = surge_drift(&wind, age, 0.0);
            let mut summed = [0.0, 0.0];
            let mut at = wind;
            let pieces = (age / step) as i32;
            for i in 0..pieces {
                at.time = wind.time - age + (i as f64 + 0.5) * step;
                let cycle = wind_surge_cycle(&at);
                let surge = wind_surge_of(&at, cycle, (at.time / cycle).floor() as i32);
                let level = wind_surge_level(at.time - surge.start, surge.hold) * 8.0 * step;
                summed[0] += surge.heading.cos() * level;
                summed[1] += surge.heading.sin() * level;
            }
            assert!(
                (drift[0] - summed[0]).abs() < 1e-3 && (drift[1] - summed[1]).abs() < 1e-3,
                "at {}: {drift:?} against {summed:?}",
                wind.time
            );
        }
        // With drag, an old particle's place moves no faster than the air of the gust blowing now
        // and of the gust that leaves its age, with the drag's lag on the gust's rise or fall:
        // under three gusts' strength. A particle carried by the air blowing now over its whole
        // age would move at its age over the rise times the strength, eight times as fast here.
        let mut last: Option<[f64; 2]> = None;
        for hundredth in 2000..8000 {
            wind.time = hundredth as f64 / 100.0;
            let drift = surge_drift(&wind, age, 1.2);
            if let Some(before) = last {
                let moved = (drift[0] - before[0]).hypot(drift[1] - before[1]) / 0.01;
                assert!(
                    moved < 3.0 * 8.0,
                    "at {} the drift moved {moved} m/s",
                    wind.time
                );
            }
            last = Some(drift);
        }
    }

    #[test]
    fn a_field_moves_a_particle_that_a_still_field_leaves_on_its_path() {
        let (moved, gained) = wind_shift([2.0, 0.0, 0.0], 0.5, 3.0);
        let (calm, still) = wind_shift([0.0; 3], 0.5, 3.0);
        assert!(moved[0] > 0.5);
        assert!(gained[0] > 0.0);
        assert_eq!(calm, [0.0; 3]);
        assert_eq!(still, [0.0; 3]);
    }

    #[test]
    fn the_wind_shift_is_what_a_flight_with_drag_leaves_out() {
        let w = [1.5, -0.5, 2.0];
        let t = 0.9;
        let mut held = Motion {
            drag: 0.7,
            gx: 0.3,
            gy: -9.8,
            gz: 0.0,
            ..Default::default()
        };
        held.wx = w[0];
        held.wy = w[1];
        held.wz = w[2];
        let still = Motion {
            wx: 0.0,
            wy: 0.0,
            wz: 0.0,
            ..held
        };
        let mut a = [0.0f64; FLIGHT_FLOATS];
        a[FLIGHT_P..FLIGHT_P + 3].copy_from_slice(&[1.0, 2.0, 3.0]);
        a[FLIGHT_V..FLIGHT_V + 3].copy_from_slice(&[0.5, 1.0, -0.5]);
        a[FLIGHT_T] = t;
        let mut b = a;
        flight(&held, &mut a);
        flight(&still, &mut b);
        let (shift, gained) = wind_shift(w, held.drag, t);
        for c in 0..3 {
            assert!((a[FLIGHT_OUT_P + c] - b[FLIGHT_OUT_P + c] - shift[c]).abs() < 1e-12);
            assert!((a[FLIGHT_OUT_V + c] - b[FLIGHT_OUT_V + c] - gained[c]).abs() < 1e-12);
        }
    }

    fn lamp(x: f32, bright: f32, range: f32) -> VisibleLight {
        VisibleLight {
            position: [x, 0.0, -10.0],
            range,
            color: [bright; 3],
            decay: 2.0,
            cone_cos: -2.0,
            penumbra_cos: -1.0,
            kind: kind::POINT,
            ..VisibleLight::default()
        }
    }

    /// The x, the range and the red of each lamp that a block holds.
    fn held(block: &[f32; LAMPS_FLOATS]) -> Vec<[f32; 3]> {
        block[..MAX_LAMPS * LAMP_FLOATS]
            .chunks(LAMP_FLOATS)
            .filter(|lamp| lamp[3] > 0.0)
            .map(|lamp| [lamp[0], lamp[3], lamp[4]])
            .collect()
    }

    #[test]
    fn a_system_takes_the_lamps_that_reach_it_strongest_first() {
        let mut area = lamp(0.0, 900.0, 9.0);
        area.kind = kind::RECT;
        // The third lamp's range ends before the sphere, and the area light has no decay to read.
        let mut lamps = [
            lamp(1.0, 2.0, 9.0),
            lamp(-1.0, 8.0, 9.0),
            lamp(8.0, 99.0, 3.0),
            area,
        ];
        lamps[1].direction = [0.0, -1.0, 0.0];
        let block = HeldLamps::default().pick(&lamps, [0.0, 0.0, -10.0], 1.0);
        assert_eq!(held(&block), [[-1.0, 9.0, 8.0], [1.0, 9.0, 2.0]]);
        assert_eq!(
            block[7..12],
            [2.0, 0.0, -1.0, 0.0, -2.0],
            "decay, way, cone"
        );
        // The penumbras follow the lamps, and an empty place gives no light.
        let cones = &block[MAX_LAMPS * LAMP_FLOATS..];
        assert_eq!(cones, [-1.0, -1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
    }

    #[test]
    fn a_lit_view_holds_the_lamps_that_reach_the_system_in_its_cell() {
        let (table, id) = emitter(4, 0, 0);
        let system = table.get(id).unwrap();
        let matrix = [1.0, 0.0, 0.0, 2.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        let mut held_lamps = HeldLamps::default();
        // The object lies in a cell 100 m to the left of the camera, and the lamp at the object.
        let near = VisibleLight {
            position: [-98.0, 0.0, 0.0],
            ..lamp(0.0, 5.0, 9.0)
        };
        let lit = Some((&mut held_lamps, &[near][..], [2.0, 0.0, 0.0, 1.0]));
        let block = view_values(&matrix, [-100.0, 0.0, 0.0, 0.0], system, 3, lit);
        assert_eq!([block[3], block[13]], [-98.0, 3.0]);
        let lamps = &block[VIEW_WRITTEN_BYTES / 4..];
        assert_eq!(lamps[..5], [-98.0, 0.0, 0.0, 9.0, 5.0]);
        let plain = view_values(&matrix, [-100.0, 0.0, 0.0, 0.0], system, 3, None);
        assert_eq!(plain[..16], block[..16]);
        assert!(plain[16..].iter().all(|&value| value == 0.0));
    }

    /// Lamps with rows of their own, of these brightnesses, at one place.
    fn lamps_of(brights: &[f32]) -> Vec<VisibleLight> {
        let row = |(k, &bright): (usize, &f32)| VisibleLight {
            light: k as u32 + 1,
            ..lamp(0.0, bright, 9.0)
        };
        brights.iter().enumerate().map(row).collect()
    }

    #[test]
    fn more_lamps_than_a_system_takes_never_put_out_its_light() {
        let center = [0.0, 0.0, -10.0];
        for count in 1..20 {
            let lamps = lamps_of(&vec![4.0; count]);
            let block = HeldLamps::default().pick(&lamps, center, 1.0);
            let sum: f32 = held(&block).iter().map(|l| l[2]).sum();
            assert_eq!(sum, 4.0 * count.min(MAX_LAMPS) as f32, "{count} lamps");
        }
    }

    #[test]
    fn a_lamp_that_enters_or_leaves_a_full_list_fades_over_frames() {
        let center = [0.0, 0.0, -10.0];
        let mut state = HeldLamps::default();
        let mut brights = vec![4.0; MAX_LAMPS + 1];
        let sum = |state: &mut HeldLamps, lamps: &[VisibleLight]| -> f32 {
            held(&state.pick(lamps, center, 1.0))
                .iter()
                .map(|l| l[2])
                .sum()
        };
        let mut last = sum(&mut state, &lamps_of(&brights));
        assert_eq!(last, 32.0);
        // The ninth lamp grows a little past the rest, and waits: the lamps do not trade places.
        brights[MAX_LAMPS] = 4.5;
        assert_eq!(sum(&mut state, &lamps_of(&brights)), last);
        // Then it grows far past them, and takes a place without a jump.
        brights[MAX_LAMPS] = 8.0;
        let mut frames = 0;
        while (last - 36.0).abs() > 1e-3 {
            let now = sum(&mut state, &lamps_of(&brights));
            assert!(
                (now - last).abs() <= 8.0 * LAMP_STEP + 1e-4,
                "{last} to {now}"
            );
            last = now;
            frames += 1;
            assert!(frames < 64, "the change ends");
        }
        assert!(frames > 16);
        // A held lamp goes out, and leaves as many as the system takes. The lamp that waited for a
        // place was dark, so it still fades in.
        let mut last = sum(&mut state, &lamps_of(&brights)[..MAX_LAMPS]);
        assert!((last - 28.0 - 4.0 * LAMP_STEP).abs() < 1e-4, "{last}");
        for _ in 0..16 {
            let now = sum(&mut state, &lamps_of(&brights)[..MAX_LAMPS]);
            assert!(now - last <= 4.0 * LAMP_STEP + 1e-4, "{last} to {now}");
            last = now;
        }
        assert_eq!(last, 32.0);
        // A lamp that lights up where there was room all along gives its whole light at once.
        let few = lamps_of(&brights);
        let mut roomy = HeldLamps::default();
        sum(&mut roomy, &few[..3]);
        assert_eq!(sum(&mut roomy, &few[..4]), 16.0);
        // With no lamp of the frame before, as after a cut, the list starts whole.
        let mut others = lamps_of(&[2.0; 12]);
        for lamp in &mut others {
            lamp.light += 100;
        }
        assert_eq!(sum(&mut state, &others), 16.0);
    }

    #[test]
    fn a_nearer_lamp_and_a_lamp_that_fills_the_view_weigh_more() {
        let center = [0.0, 0.0, -10.0];
        let near = lamp_weight(&lamp(2.0, 1.0, 20.0), center, 1.0);
        let far = lamp_weight(&lamp(9.0, 1.0, 20.0), center, 1.0);
        assert!(near > far && far > 0.0);
        // A sphere that both reach, from which the camera stands far away.
        let away = [0.0, 0.0, -500.0];
        let mut small = lamp(0.0, 1.0, 5.0);
        small.position = away;
        let mut wide = lamp(0.0, 1.0, 50.0);
        wide.position = away;
        assert!(lamp_weight(&wide, away, 60.0) > lamp_weight(&small, away, 60.0));
        assert_eq!(lamp_weight(&lamp(2.0, 1.0, 0.0), center, 1.0), 0.0);
        let endless = lamp_weight(&lamp(9.0, 1.0, f32::INFINITY), center, 1.0);
        assert!(endless.is_finite() && endless > 0.0);
    }

    /// The shader's structs and the core's block hold the same floats, and a block of a lit view
    /// starts at a multiple of the offset that WebGPU allows.
    #[test]
    fn the_lamps_of_a_block_lie_as_the_shader_reads_them() {
        let wgsl = include_str!("../../null3d-shaders/wgsl/lib/particle_light.wgsl");
        let fields = |name: &str| {
            let from = wgsl.find(&format!("struct {name} {{")).unwrap();
            let body = &wgsl[from..from + wgsl[from..].find("\n}").unwrap()];
            let of = |kind: &str| body.matches(kind).count();
            (of(": vec4f,"), of(": ParticleLamp,"))
        };
        assert_eq!(fields("ParticleLamp"), (LAMP_FLOATS / 4, 0));
        assert_eq!(fields("ParticleLamps"), (MAX_LAMPS / 4, MAX_LAMPS));
        assert!(LIT_BLOCK_BYTES as usize >= LIT_WRITTEN_BYTES);
        assert_eq!(LIT_BLOCK_BYTES % OFFSET_ALIGNMENT, 0);
    }

    #[test]
    fn systems_take_ids_and_give_them_back() {
        let mut table = ParticleTable::default();
        let a = table.create(5, 100).unwrap();
        let b = table.create(2, 10).unwrap();
        assert_eq!((a, b), (1, 2));
        assert_eq!(table.system_of(5), Some(1));
        assert_eq!(table.system_of(2), Some(2));
        assert_eq!(table.system_of(3), None);
        assert!(table.take_changed());
        table.destroy(a);
        assert_eq!(table.system_of(5), None);
        assert_eq!(table.create(9, 1).unwrap(), 1);
        // A new system in a slot that has one takes the slot; the old one keeps its memory.
        let c = table.create(2, 4).unwrap();
        assert_eq!(table.system_of(2), Some(c));
        assert_ne!(table.records_address(b), 0);
        table.destroy(b);
        assert_eq!(table.system_of(2), Some(c));
        assert_ne!(table.records_address(1), 0);
        assert_eq!(table.records_address(7), 0);
    }

    #[test]
    fn marks_join_ranges_that_touch_and_merge_the_nearest_past_the_most() {
        let mut table = ParticleTable::default();
        let id = table.create(1, 1000).unwrap();
        let system = table.get_mut(id).unwrap();
        system.mark(0, 10);
        system.mark(10, 20);
        assert_eq!(system.range_count, 1);
        assert_eq!(system.ranges[0], (0, 20));
        system.mark(100, 110);
        system.mark(200, 210);
        system.mark(300, 310);
        system.mark(990, 2000);
        assert_eq!(system.range_count, 4);
        assert_eq!(system.ranges[3], (300, 1000));
        assert_eq!(system.marked_bytes(), (20 + 10 + 10 + 700) * 32);
        table.clear_marks();
        assert_eq!(table.get(id).unwrap().marked_bytes(), 0);
    }

    #[test]
    fn the_draw_reads_at_most_the_capacity() {
        let mut table = ParticleTable::default();
        let id = table.create(1, 8).unwrap();
        let system = table.get_mut(id).unwrap();
        system.values[PARAM_FLOATS + 1] = 20.0;
        assert_eq!(system.drawn(), 8);
        system.values[PARAM_FLOATS + 1] = f32::NAN;
        assert_eq!(system.drawn(), 0);
    }

    #[test]
    fn the_rebase_follows_the_time_and_the_count() {
        let mut table = ParticleTable::default();
        let id = table.create(1, 8).unwrap();
        let system = table.get_mut(id).unwrap();
        assert_eq!(system.rebase(), [0.0, 0.0]);
        system.values[PARAM_FLOATS + 2] = 5.0;
        system.values[PARAM_FLOATS + 3] = 1000.0;
        assert_eq!(system.rebase(), [5.0, 1000.0]);
    }

    #[test]
    fn a_birth_block_writes_the_records_that_the_sketch_gave_it() {
        let mut table = ParticleTable::default();
        let id = table.create(1, 8).unwrap();
        assert_ne!(table.births_address(2), 0);
        table.births[0..9].copy_from_slice(&[1.0, 2.0, 3.0, 4.5, -1.0, 0.5, 0.0, 1.75, 4660.0]);
        table.births[9..18].copy_from_slice(&[0.0, 0.0, 0.0, 5.0, 0.0, 0.0, 0.0, 2.0, 7.0]);
        table.write_records(id, 2, 3);
        let system = table.get(id).unwrap();
        let record =
            |index: usize| &system.records[index * RECORD_WORDS..(index + 1) * RECORD_WORDS];
        let words = record(3);
        assert_eq!(
            words[..7]
                .iter()
                .map(|w| f32::from_bits(*w))
                .collect::<Vec<_>>(),
            [1.0, 2.0, 3.0, 4.5, -1.0, 0.5, 0.0]
        );
        // 1.75 as a 16-bit float, then the seed.
        assert_eq!(words[7], (0x3f00 << 16) | 0x1234);
        let words = record(4);
        assert_eq!(f32::from_bits(words[3]), 5.0);
        // 2.0 as a 16-bit float, then the seed.
        assert_eq!(words[7], (0x4000 << 16) | 7);
        assert_eq!(system.range_count, 1);
        assert_eq!(system.ranges[0], (3, 5));
    }

    #[test]
    fn a_batch_that_wraps_writes_the_records_around_the_buffer() {
        let mut table = ParticleTable::default();
        let id = table.create(1, 4).unwrap();
        assert_ne!(table.births_address(4), 0);
        for birth in 0..4 {
            let at = birth * BIRTH_FLOATS;
            table.births[at + 3] = birth as f32;
        }
        // Records 2, 3, 0 and 1: the end of the buffer, then its start.
        table.write_records(id, 4, 2);
        let system = table.get(id).unwrap();
        // The two ranges touch, so they upload as the whole buffer.
        assert_eq!(system.range_count, 1);
        assert_eq!(system.ranges[0], (0, 4));
        for index in 0..4 {
            let time = f32::from_bits(system.records[index * RECORD_WORDS + 3]);
            let expected = if index >= 2 { index - 2 } else { index + 2 } as f32;
            assert_eq!(time, expected);
        }
    }

    #[test]
    fn shifting_records_moves_the_birth_times_and_marks_them() {
        let mut table = ParticleTable::default();
        let id = table.create(1, 8).unwrap();
        assert_ne!(table.births_address(4), 0);
        for birth in 0..4 {
            let at = birth * BIRTH_FLOATS;
            table.births[at + 3] = 1000.0 + birth as f32;
        }
        table.write_records(id, 4, 0);
        table.clear_marks();
        table.shift_records(id, 1, 3, 1000);
        let system = table.get(id).unwrap();
        let time = |index: usize| f32::from_bits(system.records[index * RECORD_WORDS + 3]);
        assert_eq!(
            [time(0), time(1), time(2), time(3)],
            [1000.0, 1.0, 2.0, 1003.0]
        );
        assert_eq!(system.range_count, 1);
        assert_eq!(system.ranges[0], (1, 3));
    }

    /// Writes an emitter's fixed settings at `f`: a point that sends particles up, with `speed`
    /// and `lifetime`, looping and with no velocity of its own.
    fn settings(block: &mut [f64], f: usize, seed: f64, speed: f64, lifetime: f64) {
        block[f + F_SEED] = seed;
        block[f + F_SHAPE] = 0.0;
        block[f + F_SPEED] = speed;
        block[f + F_SPEED + 1] = speed;
        block[f + F_LIFE] = lifetime;
        block[f + F_LIFE + 1] = lifetime;
        block[f + F_VELOCITY_FLAG] = 0.0;
        block[f + F_FRAME..f + F_FRAME + 9].copy_from_slice(&IDENTITY_FRAME);
        block[f + F_DURATION] = f64::INFINITY;
        block[f + F_LOOP] = 1.0;
        let m = f + F_MOTION;
        block[m + 8] = 1.0;
        block[m + 9] = 1.0;
        block[m + 12] = 0.4;
        block[m + 13] = 0.2;
    }

    /// A table with one emitter of `bursts` bursts and `subs` sub-emitters, and the emitter's id.
    fn emitter(capacity: u32, bursts: usize, subs: usize) -> (ParticleTable, u32) {
        let mut table = ParticleTable::default();
        let id = table.create(1, capacity).unwrap();
        let floats = EMITTER_ROWS + (bursts + subs) * EMITTER_ROW_FLOATS + EMITTER_FIXED_FLOATS;
        assert_ne!(table.emitter_block(id, floats), 0);
        {
            let block = &mut table.get_mut(id).unwrap().emitter.block;
            block[E_BURSTS] = bursts as f64;
            block[E_SUBS] = subs as f64;
            let f = EMITTER_ROWS + (bursts + subs) * EMITTER_ROW_FLOATS;
            settings(block, f, 1.0, 3.0, 2.0);
        }
        table.configure_emitter(id);
        (table, id)
    }

    /// Sets the frame's numbers of an emitter.
    fn frame(table: &mut ParticleTable, id: u32, from: f64, to: f64, rate: f64) {
        let emitter = &mut table.get_mut(id).unwrap().emitter;
        let block = &mut emitter.block;
        block[E_RATE] = rate;
        block[E_EMITTING] = 1.0;
        block[E_FROM] = from;
        block[E_TO] = to;
        block[E_TIME] = to;
        block[E_PREWARM] = 0.0;
    }

    fn record(system: &ParticleSystem, index: usize) -> [f32; 8] {
        let words = &system.records[index * RECORD_WORDS..(index + 1) * RECORD_WORDS];
        std::array::from_fn(|k| f32::from_bits(words[k]))
    }

    /// A burst's or a sub-emitter's row.
    fn row(table: &mut ParticleTable, id: u32, index: usize, values: [f64; 4]) {
        let block = &mut table.get_mut(id).unwrap().emitter.block;
        let at = EMITTER_ROWS + index * EMITTER_ROW_FLOATS;
        block[at..at + 4].copy_from_slice(&values);
    }

    #[test]
    fn the_hash_gives_the_numbers_that_the_addon_gave() {
        assert_eq!(pcg(1), 2_831_084_092);
        let mut seeds = [pcg(1), 0, 0];
        let mut rolls = [0.0f64; ROLLS];
        randomize(&mut seeds, &mut rolls);
        assert_eq!(seeds[SEED_PARTICLE], 3_911_864_714);
        assert_eq!(rolls[0], 0.138_429_045_677_185_06);
        assert_eq!(rolls[ROLL_LIFE], 0.525_761_365_890_502_9);
    }

    #[test]
    fn the_first_birth_takes_the_rates_time_and_the_direction() {
        let (mut table, id) = emitter(4, 0, 0);
        // A rate of one birth each second, from 0 up to 1, gives one birth at 1 second.
        frame(&mut table, id, 0.0, 1.0, 1.0);
        table.emit_frame(id);
        let system = table.get(id).unwrap();
        let words = record(system, 0);
        assert_eq!([words[0], words[1], words[2]], [0.0, 0.0, 0.0]);
        assert_eq!(words[3], 1.0);
        // The default frame sends the particle up at the speed of 3.
        assert_eq!([words[4], words[5], words[6]], [0.0, 3.0, 0.0]);
        // The lifetime of 2 as a 16-bit float, above the seed of particle 0.
        assert_eq!(words[7].to_bits(), (0x4000u32 << 16) | 20_874);
        let values = &system.values[PARAM_FLOATS..PARAM_FLOATS + 4];
        assert_eq!(values, [1.0, 1.0, 0.0, 0.0]);
        assert_eq!(system.range_count, 1);
        assert_eq!(system.ranges[0], (0, 1));
    }

    #[test]
    fn a_rate_wraps_the_ring_and_reads_at_most_the_capacity() {
        let (mut table, id) = emitter(4, 0, 0);
        // One span makes at most a record for each place: the rate of 10 asks for five births
        // from 0 up to 0.5, and four of them write.
        frame(&mut table, id, 0.0, 0.5, 10.0);
        table.emit_frame(id);
        let system = table.get(id).unwrap();
        assert_eq!(system.emitter.emitted, 4);
        assert_eq!(system.values[PARAM_FLOATS + 1], 4.0);
        for (index, time) in [0.1f32, 0.2, 0.3, 0.4].into_iter().enumerate() {
            assert_eq!(record(system, index)[3], time);
        }
        // The next birth starts again at the first record.
        frame(&mut table, id, 0.5, 0.55, 10.0);
        table.emit_frame(id);
        let system = table.get(id).unwrap();
        assert_eq!(system.emitter.emitted, 5);
        assert_eq!(record(system, 0)[3], 0.5);
        assert_eq!(record(system, 1)[3], 0.2);
        // The rows in order: the four records, then the first one again.
        assert_eq!(system.range_count, 1);
        assert_eq!(system.ranges[0], (0, 4));
    }

    #[test]
    fn a_strip_reaches_its_emitter_between_two_births() {
        let (mut table, id) = emitter(4, 0, 0);
        let read = |table: &ParticleTable, k| record(table.get(id).unwrap(), k);
        // Without the strip, no record follows the newest birth.
        frame(&mut table, id, 0.0, 0.25, 10.0);
        table.emit_frame(id);
        assert_eq!(table.get(id).unwrap().emitter.emitted, 2);
        assert_eq!(read(&table, 2)[7], 0.0);
        table.values_mut(id).unwrap()[STRIP] = 4.0;
        frame(&mut table, id, 0.25, 0.28, 10.0);
        table.emit_frame(id);
        let head = read(&table, 2);
        assert!((head[3] - 0.28).abs() < 1e-6, "born now: {}", head[3]);
        assert!(head[7] > 0.0);
        // It is no birth: the count stays, and the next birth takes its place, at its own time.
        let system = table.get(id).unwrap();
        assert_eq!((system.emitter.emitted, system.drawn()), (2, 2));
        frame(&mut table, id, 0.28, 0.31, 10.0);
        table.emit_frame(id);
        assert_eq!(table.get(id).unwrap().emitter.emitted, 3);
        assert!((read(&table, 2)[3] - 0.3).abs() < 1e-6);
        assert!((read(&table, 3)[3] - 0.31).abs() < 1e-6);
        // A paused emitter writes none, and the one of the frame before stays as the last birth, so
        // the strip's end does not move.
        let before = read(&table, 3);
        table.get_mut(id).unwrap().emitter.block[E_EMITTING] = 0.0;
        let block = &mut table.get_mut(id).unwrap().emitter.block;
        (block[E_FROM], block[E_TO]) = (0.31, 0.35);
        table.emit_frame(id);
        assert_eq!(read(&table, 3), before);
        assert_eq!(table.get(id).unwrap().emitter.emitted, 4);
        (table.get_mut(id).unwrap().emitter.block)[E_FROM] = 0.35;
        table.emit_frame(id);
        assert_eq!(table.get(id).unwrap().emitter.emitted, 4, "once");
    }

    #[test]
    fn a_strip_ends_where_its_run_ends() {
        let (mut table, id) = emitter(32, 0, 1);
        row(&mut table, id, 0, [0.0, 0.0, 1.0, 0.0]);
        let block = &mut table.get_mut(id).unwrap().emitter.block;
        let f = EMITTER_ROWS + EMITTER_ROW_FLOATS;
        (block[f + F_DURATION], block[f + F_LOOP]) = (0.5, 0.0);
        table.configure_emitter(id);
        table.values_mut(id).unwrap()[STRIP] = 32.0;
        // The newest particle that the draw can join, with the one after the newest birth.
        let end = |table: &ParticleTable| {
            let system = table.get(id).unwrap();
            let written = system.emitter.emitted as usize + usize::from(system.emitter.headed);
            record(system, written - 1)[3]
        };
        let mut last = 0.0;
        for k in 0..60 {
            let from = f64::from(k) / 60.0;
            // The run ends well between two births.
            frame(&mut table, id, from, from + 1.0 / 60.0, 7.0);
            table.emit_frame(id);
            let now = end(&table);
            assert!(now >= last, "the end goes back from {last} to {now}");
            assert!(now <= 0.5 + 1e-6, "the end passes the run's: {now}");
            last = now;
        }
        assert!((last - 0.5).abs() < 1e-6);
        // Only the births have an event of their own: the strip's end in each frame has none.
        let emitter = &table.get(id).unwrap().emitter;
        assert!(emitter.emitted <= 12, "{}", emitter.emitted);
        assert!(emitter.event_count as u64 <= emitter.emitted);
        assert!(emitter.event_count > 0);
    }

    #[test]
    fn a_strips_births_come_in_the_order_of_their_times() {
        let (mut table, id) = emitter(32, 1, 0);
        row(&mut table, id, 0, [0.06, 2.0, f64::NAN, f64::NAN]);
        table.configure_emitter(id);
        table.values_mut(id).unwrap()[STRIP] = 32.0;
        frame(&mut table, id, 0.0, 0.1, 40.0);
        table.emit_frame(id);
        let births: Vec<f32> = (0..7)
            .map(|k| record(table.get(id).unwrap(), k)[3])
            .collect();
        let expected = [0.025, 0.05, 0.06, 0.06, 0.075, 0.1, 0.1];
        for (birth, wanted) in births.iter().zip(expected) {
            assert!((birth - wanted).abs() < 1e-6, "{births:?}");
        }
    }

    #[test]
    fn a_strip_reaches_its_emitter_while_the_time_base_moves() {
        // One ring that the births fill long before the base moves, and one that they never fill.
        for capacity in [32, 100_000] {
            let (mut table, id) = emitter(capacity, 0, 0);
            table.values_mut(id).unwrap()[STRIP] = capacity as f32;
            let mut time = 1_000.0;
            let mut moved = false;
            for _ in 0..1_500 {
                frame(&mut table, id, time, time + 1.0 / 30.0, 20.0);
                table.emit_frame(id);
                time += 1.0 / 30.0;
                let system = table.get(id).unwrap();
                moved |= system.emitter.base > 0.0;
                let head = (system.emitter.emitted % u64::from(capacity)) as usize;
                let [first, shift] = system.rebase();
                let late = if head as f32 >= first { shift } else { 0.0 };
                let age = system.time() - (record(system, head)[3] - late);
                assert!(age.abs() < 1e-3, "age {age} at {time}");
            }
            assert!(moved, "the base moves");
        }
    }

    #[test]
    fn a_strips_events_take_no_seed_of_their_own() {
        let mut seeds = Vec::new();
        for joined in [0.0, 32.0] {
            let (mut table, id) = emitter(32, 0, 1);
            row(&mut table, id, 0, [0.0, 0.0, 1.0, 0.0]);
            table.configure_emitter(id);
            table.values_mut(id).unwrap()[STRIP] = joined;
            frame(&mut table, id, 0.0, 0.1, 20.0);
            table.emit_frame(id);
            let emitter = &table.get(id).unwrap().emitter;
            assert_eq!(emitter.event_count, 2);
            seeds.push(emitter.events[2 + PARTICLE_SEED]);
        }
        assert_ne!(seeds[0], 0.0);
        assert_eq!(seeds[1], 0.0);
    }

    /// A system with one light that takes its particle's own color, and one particle in it.
    fn one_light() -> (ParticleTable, u32) {
        let (mut table, id) = emitter(8, 0, 0);
        table.clear_lights(id, 1).unwrap();
        table.add_light(id, 1, Handle::NONE);
        let values = table.values_mut(id).unwrap();
        values[COLORS..COLORS + 8].fill(1.0);
        values[COLOR_CURVE..COLOR_CURVE + 4 * CURVE_STEPS].fill(1.0);
        values[OPACITY] = 1.0;
        frame(&mut table, id, 0.0, 0.01, 101.0);
        table.emit_frame(id);
        (table, id)
    }

    /// Gives a system a steady field of 5 m/s along x.
    fn blow(table: &mut ParticleTable, id: u32) {
        let system = table.get_mut(id).unwrap();
        let w = system.emitter.fixed + F_WIND;
        let block = &mut system.emitter.block;
        (block[w + E_WIND_TIME], block[w + E_WIND_STRENGTH]) = (64.0, 1.0);
        block[w + E_WIND_BASE] = 5.0;
        block[w + E_WIND_SWIRL + 1] = 1.0;
        block[w + E_WIND_GUST + 1] = 8.0;
    }

    #[test]
    fn a_light_follows_its_particle_through_the_wind_of_a_turned_system() {
        let (mut table, id) = one_light();
        let mut scene = SceneStorage::with_capacity(8);
        let mut lights = LightTable::new();
        let [parent, child] = [scene.reserve().unwrap(), scene.reserve().unwrap()];
        // The system is twice the size, turned a quarter about y, and stands at (10, 0, 0).
        scene.set_position(parent, [10.0, 0.0, 0.0]).unwrap();
        let half = std::f32::consts::FRAC_1_SQRT_2;
        scene.set_rotation(parent, [0.0, half, 0.0, half]).unwrap();
        scene.set_scale(parent, [2.0; 3]).unwrap();
        let make = |object, of| Command::create(object, of, 0, flags::VISIBLE);
        let commands = [make(parent, Handle::NONE), make(child, parent)];
        scene.apply_commands(&commands, 0).unwrap();
        let row = lights.create(child, kind::POINT).unwrap();
        table.clear_lights(id, 1).unwrap();
        table.add_light(id, row, child);
        // Most of a second passes, and nothing else is born.
        frame(&mut table, id, 0.01, 0.91, 0.0);
        table.emit_frame(id);
        let place = |scene: &SceneStorage| {
            let world = scene.next_world_matrix64(child).unwrap();
            [world[3], world[7], world[11]]
        };
        table.move_lights(id, &mut scene, &mut lights);
        let still = place(&scene);
        assert!((still[0] - 10.0).abs() < 1e-6, "{still:?}");
        blow(&mut table, id);
        table.move_lights(id, &mut scene, &mut lights);
        let blown = place(&scene);
        // The air carries it along the world's x, whichever way the system turns.
        assert!((blown[0] - still[0] - 4.5).abs() < 0.05, "{blown:?}");
        assert!((blown[1] - still[1]).abs() < 1e-6, "{blown:?}");
        assert!((blown[2] - still[2]).abs() < 1e-6, "{blown:?}");
        let color = lights.color(row, light_color::MAIN).unwrap();
        assert!(color[0] > 0.0);

        // The sketch destroys the light, and another object's light takes its row.
        lights.destroy(row).unwrap();
        let other = lights.create(parent, kind::POINT).unwrap();
        assert_eq!(other, row);
        lights
            .set_color(row, light_color::MAIN, [0.25, 0.5, 0.75])
            .unwrap();
        table.move_lights(id, &mut scene, &mut lights);
        assert_eq!(
            lights.color(row, light_color::MAIN).unwrap(),
            [0.25, 0.5, 0.75]
        );
    }

    #[test]
    fn a_repeating_burst_at_the_start_happens_at_the_start_once() {
        let (mut table, id) = emitter(32, 1, 0);
        row(&mut table, id, 0, [0.0, 4.0, 1.0, f64::NAN]);
        table.configure_emitter(id);
        let emitted = |table: &ParticleTable| table.get(id).unwrap().emitter.emitted;
        // A first frame that passes no time, then frames of a quarter of a second.
        frame(&mut table, id, 0.0, 0.0, 0.0);
        table.emit_frame(id);
        assert_eq!(emitted(&table), 4);
        for k in 0..8 {
            let from = f64::from(k) * 0.25;
            frame(&mut table, id, from, from + 0.25, 0.0);
            table.emit_frame(id);
        }
        // The bursts at 0, 1 and 2 seconds.
        assert_eq!(emitted(&table), 12);
    }

    #[test]
    fn a_light_takes_its_particles_color_at_its_age() {
        let (mut table, id) = one_light();
        let life = {
            let values = table.values_mut(id).unwrap();
            // A color that the seed picks between black and white, and green that grows over life.
            values[COLORS..COLORS + 4].fill(0.0);
            for k in 0..CURVE_STEPS {
                values[COLOR_CURVE + 4 * k + 1] = k as f32 / (CURVE_STEPS - 1) as f32;
            }
            table.get(id).unwrap().emitter.lifetime[0]
        };
        frame(&mut table, id, 0.01, 0.01 + life * 0.5, 0.0);
        table.emit_frame(id);
        let light = table.carried(id).next().unwrap();
        // The shader's own hash of the record's seed: channel 7 picks the color.
        let seed = record(table.get(id).unwrap(), 0)[7].to_bits() & 0xffff;
        let share = (pcg(seed ^ 7u32.wrapping_mul(2_654_435_769)) >> 8) as f32 / 16_777_216.0;
        assert!((light.color[0] - share).abs() < 1e-5, "{light:?}, {share}");
        assert!((light.color[1] / share - 0.5).abs() < 0.02, "{light:?}");
        assert!((light.age - life * 0.5).abs() < 0.02);
        // The system's opacity fades its lights with its particles.
        table.values_mut(id).unwrap()[OPACITY] = 0.25;
        let faint = table.carried(id).next().unwrap();
        assert!((faint.color[0] - light.color[0] * 0.25).abs() < 1e-6);
    }

    #[test]
    fn a_light_stays_with_its_particle_while_the_time_base_moves() {
        // More births live at once than a frame moves to the new base, so the move takes frames.
        let capacity = 3 * REBASE_RECORDS;
        let (mut table, id) = emitter(capacity, 0, 0);
        // The second light's record is one that the first frame of the move does not reach.
        table.clear_lights(id, 2).unwrap();
        table.add_light(id, 1, Handle::NONE);
        table.add_light(id, 2, Handle::NONE);
        let life = table.get(id).unwrap().emitter.lifetime[1];
        let rate = f64::from(capacity) / life;
        let mut time = 1_000.0;
        let (mut moving, mut dark, mut last) = (0, 0, 0.0);
        for k in 0..1_200 {
            let step = life / 60.0;
            frame(&mut table, id, time, time + step, rate);
            table.emit_frame(id);
            time += step;
            moving += u32::from(table.get(id).unwrap().emitter.shift > 0);
            // The light keeps one particle over most of its life, so its age grows by a frame's step.
            let light = table.carried(id).nth(1).unwrap();
            let age = light.age;
            dark += u32::from(k > 60 && light.place == [0.0; 3]);
            let grows = (age - last - step).abs() < 1e-3;
            assert!(k < 2 || grows || age < 2.0 * step, "{last} to {age}");
            last = age;
        }
        assert!(moving > 1, "the move takes more than one frame");
        // A light is dark for a frame as one particle dies and the next is born.
        assert!(dark <= 1 + 1_200 / 60, "{dark} dark frames");
    }

    /// The lights that a system's particles carry, as their places along x and their red.
    fn carried_by(table: &ParticleTable, id: u32) -> Vec<(f64, f32)> {
        table
            .carried(id)
            .map(|c| (c.place[0], c.color[0]))
            .collect()
    }

    #[test]
    fn a_light_stays_with_one_particle_and_takes_its_place_and_color() {
        // The direction is up; four births a second that live a second, and a ring of eight.
        let (mut table, id) = emitter(8, 0, 0);
        table.clear_lights(id, 2).unwrap();
        for k in 0..3 {
            table.add_light(id, 10 + k, Handle::NONE);
        }
        assert_eq!(
            table.carried(id).count(),
            2,
            "no more than it made room for"
        );
        assert_eq!(
            carried_by(&table, id),
            [(0.0, 0.0); 2],
            "dark before a birth"
        );
        let values = table.values_mut(id).unwrap();
        values[COLORS..COLORS + 8].fill(0.5);
        values[OPACITY] = 1.0;
        values[COLOR_CURVE..COLOR_CURVE + 4 * CURVE_STEPS].fill(1.0);
        // The alpha falls evenly from 1 to 0 over the life.
        for k in 0..CURVE_STEPS {
            values[COLOR_CURVE + 4 * k + 3] = 1.0 - k as f32 / 15.0;
        }
        let life = table.get(id).unwrap().emitter.lifetime[0];
        let mut last: Option<[Carried; 2]> = None;
        let step = life / 32.0;
        let mut lit = 0;
        for k in 0..200 {
            let from = k as f64 * step;
            frame(&mut table, id, from, from + step, 4.0 / life);
            table.emit_frame(id);
            let now: Vec<_> = table.carried(id).collect();
            assert_eq!((now[0].light, now[1].light), (10, 11));
            for (index, light) in now.iter().enumerate() {
                lit += u32::from(light.color[0] > 0.0);
                // A light moves on with its particle, a small step at a time, or it was dark.
                if let Some(last) = &last {
                    let before = &last[index];
                    let far = (light.place[1] - before.place[1]).abs();
                    let dark = before.color[0] < 0.05 || light.color[0] == 0.0;
                    assert!(
                        far < 0.2 || dark,
                        "light {index} jumps by {far} in frame {k}"
                    );
                }
            }
            last = Some([now[0], now[1]]);
        }
        assert!(lit > 100, "the lights shine: {lit}");
        let brightest = last.unwrap();
        assert!(brightest.iter().all(|l| l.color[0] <= 0.5));
    }

    #[test]
    fn a_half_float_gives_back_the_lifetime_that_a_record_packed() {
        let mut records = [0u32; RECORD_WORDS];
        for life in [0.05, 0.7, 1.0, 12.5, 600.0] {
            write_record(
                &mut records,
                0,
                &[0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, life],
                0,
            );
            let read = half_float((records[7] >> 16) as u16);
            assert!(read <= life && read > life * 0.998, "{life} reads {read}");
        }
    }

    #[test]
    fn a_burst_happens_once_at_its_time() {
        let (mut table, id) = emitter(8, 1, 0);
        row(&mut table, id, 0, [0.25, 3.0, f64::NAN, f64::NAN]);
        table.configure_emitter(id);
        frame(&mut table, id, 0.0, 1.0, 0.0);
        table.emit_frame(id);
        let system = table.get(id).unwrap();
        assert_eq!(system.emitter.emitted, 3);
        for index in 0..3 {
            assert_eq!(record(system, index)[3], 0.25);
        }
        assert_eq!(system.ranges[0], (0, 3));
    }

    #[test]
    fn a_sub_emitter_bursts_where_its_particle_dies() {
        let (mut table, parent) = emitter(4, 1, 1);
        let child = table.create(2, 4).unwrap();
        {
            // The child draws nothing of its own: its place and velocity come from the burst.
            let floats = EMITTER_ROWS + EMITTER_FIXED_FLOATS;
            assert_ne!(table.emitter_block(child, floats), 0);
            let block = &mut table.get_mut(child).unwrap().emitter.block;
            block[E_BURSTS] = 0.0;
            block[E_SUBS] = 0.0;
            settings(block, EMITTER_ROWS, 3.0, 0.0, 1.0);
        }
        table.configure_emitter(child);
        // One burst at the start, then one particle that dies half a second later.
        row(&mut table, parent, 0, [0.0, 1.0, f64::NAN, f64::NAN]);
        // The sub-emitter row: the child, on death, two particles, half the velocity.
        row(&mut table, parent, 1, [child as f64, 0.0, 2.0, 0.5]);
        {
            let block = &mut table.get_mut(parent).unwrap().emitter.block;
            let f = EMITTER_ROWS + 2 * EMITTER_ROW_FLOATS;
            block[f + F_LIFE] = 0.5;
            block[f + F_LIFE + 1] = 0.5;
            block[f + F_SPEED] = 2.0;
            block[f + F_SPEED + 1] = 2.0;
            // The matrices of the world and of the child, both the identity.
            block[E_WORLD..E_WORLD + 16].copy_from_slice(&IDENTITY_MATRIX);
        }
        table.configure_emitter(parent);
        {
            let emitter = &mut table.get_mut(parent).unwrap().emitter;
            emitter.sub_matrices[..16].copy_from_slice(&IDENTITY_MATRIX);
        }
        frame(&mut table, parent, 0.0, 0.0, 0.0);
        table.emit_frame(parent);
        assert_eq!(table.get(parent).unwrap().emitter.event_count, 1);
        assert_eq!(table.get(child).unwrap().emitter.emitted, 0);
        // The particle is 1 meter up when its life ends, and the child bursts there.
        frame(&mut table, parent, 0.5, 0.5, 0.0);
        table.emit_frame(parent);
        assert_eq!(table.get(parent).unwrap().emitter.event_count, 0);
        let child = table.get(child).unwrap();
        assert_eq!(child.emitter.emitted, 2);
        for index in 0..2 {
            let words = record(child, index);
            assert_eq!([words[0], words[1], words[2]], [0.0, 1.0, 0.0]);
            // Half of the particle's 2 meters per second, along its way up.
            assert_eq!([words[4], words[5], words[6]], [0.0, 1.0, 0.0]);
        }
    }

    #[test]
    fn the_time_base_moves_and_the_records_follow_it() {
        let (mut table, id) = emitter(8, 0, 0);
        {
            let block = &mut table.get_mut(id).unwrap().emitter.block;
            block[EMITTER_ROWS + F_LIFE] = 1.0;
            block[EMITTER_ROWS + F_LIFE + 1] = 1.0;
        }
        table.configure_emitter(id);
        frame(&mut table, id, 0.0, 0.1, 10.0);
        table.emit_frame(id);
        // A frame after the time base's threshold moves it back by whole seconds.
        frame(&mut table, id, 1029.9, 1030.0, 10.0);
        table.emit_frame(id);
        let system = table.get(id).unwrap();
        // The first record counts from the move's base, the second was born at it.
        assert_eq!(record(system, 0)[3], (0.1f64 - 1028.0) as f32);
        assert_eq!(record(system, 1)[3], 2.0);
        let values = &system.values[PARAM_FLOATS..PARAM_FLOATS + 4];
        // The move finished in this frame, so no record counts from the old base now.
        assert_eq!(values, [2.0, 2.0, 0.0, 0.0]);
    }
}
