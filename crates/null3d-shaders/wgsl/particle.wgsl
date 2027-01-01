// Particles: each particle of a system is one 32-byte record that the sketch's thread writes once,
// when the particle is born, and the vertex shader works out where the particle is and how it looks
// at its age in every frame, in closed form. No pass simulates the particles, so the same builds
// draw them on WebGPU and WebGL2, and a frame at a given time looks the same whatever frames came
// before it.
//
// A record holds the particle's birth place relative to the system's object, its birth time in the
// system's seconds, its start velocity, its lifetime as a 16-bit float and a 16-bit seed. The
// motion is exact for gravity and linear drag toward the wind: the velocity eases toward the wind
// plus gravity over the drag. Turbulence moves each particle by the change of a vector of simplex
// noise along its way, so it starts at its birth place and wanders as it ages. A ground plane can
// end a particle, stop it or bounce it up to twice: the shader finds each impact time with Newton's
// method on the height. Colour and alpha follow a curve over the particle's life, times one of two
// start colours that the seed mixes; the size follows a curve too. The quad faces the camera, lies
// along the velocity, lies flat on the ground, or tumbles freely. The MAP builds read a frame of a
// flipbook atlas from the material's map, blending neighbouring frames; the others draw a soft
// round dot. Soft particles fade where they near the opaque depth behind them, from a copy of the
// view's depth, and every particle fades near the camera.
//
// Wind. A system may name a field of air, which its vertex shader samples once for each particle.
// The field's local air then replaces the system's fixed wind: the drag flight runs with still air,
// and the air where the particle passes adds its own displacement over the particle's age, so dust,
// motes, smoke and rain move with the same gusts as the plants around them.
//
// Strips. The JOINED builds draw no quad for a particle: each instance is the stretch between two
// records that follow each other, so the particles of a moving emitter join up into one trail. Each
// end stands where its particle is at its age, so the trail drifts, spreads and fades as they do.
// The vertex shader reads four records, the two ends and their neighbors, and turns each end across
// the way from one neighbor to the other. Two stretches that meet then share an edge. The records
// form a ring, and a stretch whose ends were born far apart, or in the wrong order, draws nothing.
//
// Light. The LIT builds take the scene's light at each corner of the quad, in the vertex shader
// (null3d::particle_light), so their fragment shader is the plain one: the interpolated color
// holds the light already. There the look's emissive intensity is light that the particle gives off
// beside the light that it scatters.
#import null3d::globals::{screen_axis}
#ifndef LIT
#import null3d::globals::{Frame}
#endif
#import null3d::tonemap
#import null3d::fog::fog_factor
#import null3d::sky_scattering::fog_color_sky
#import null3d::air::{WIND_FULL_HEIGHT, WIND_SURGE_FALL, WIND_SURGE_RISE, WindAir, wind_reading, wind_steady, wind_surge, wind_surge_cycle, wind_surge_level, wind_surge_of}
#import null3d::noise::{pcg, simplex3, to_unit}
#import null3d::depth::{linear_depth, orthographic_depth_to_view_z}
#ifdef LIT
#import null3d::particle_light::{ParticleLamps, Scatter, frame, particle_light}
#endif

/// A system's values, which change when the sketch changes the system (see the renderer's
/// `particles` module for the layout).
struct Params {
    /// Gravity in the object's space, in m/s², and the drag in 1/s.
    motion: vec4f,
    /// The wind that drag pulls toward, in m/s, and the turbulence's reach in meters.
    wind: vec4f,
    /// The turbulence's frequency in 1/m and its speed in 1/s, the ground's height in the object's
    /// space, and the ground's mode: 0 none, 1 ends the particle, 2 bounces it, 3 stops it.
    turbulence: vec4f,
    /// The bounce's restitution and friction, the distance over which particles fade near the
    /// camera, and the soft particles' fade distance, 0 for none.
    ground: vec4f,
    /// The smallest and the largest start size, the height over the width, and how much the
    /// velocity stretches a quad that lies along it, in seconds.
    size: vec4f,
    /// The smallest and the largest start rotation in radians, then the smallest and the largest
    /// spin in radians per second.
    spin: vec4f,
    /// The flipbook's columns and rows, its frames, and its frames per second, or 0 to play it
    /// once over each particle's life.
    flipbook: vec4f,
    /// The facing: 0 the camera, 1 along the velocity, 2 flat on the ground, 3 tumbling. Then the
    /// emissive intensity, the opacity and the alpha below which a fragment draws nothing.
    look: vec4f,
    /// The two start colours, linear, which the seed mixes.
    color_a: vec4f,
    color_b: vec4f,
    /// 1 for a random first flipbook frame, 1 to blend neighbouring frames, 1 when the system adds
    /// light, which fog fades rather than tints, and 1 to hold each particle on its first frame.
    flags: vec4f,
    /// The field's long gusts, as a reader holds them, which `air_base` to `air_sent` go with.
    air_surge: vec4f,
    /// Colour and alpha over life, at 16 even steps from birth to death.
    colors: array<vec4f, 16>,
    /// Size over life, at 16 even steps, four to a vector.
    sizes: array<vec4f, 4>,
    /// The field's steady settings, as a reader holds them: the base wind, the gust, the swirl and
    /// the gust that a page sent. The long gusts sit in `air_surge`.
    air_base: vec4f,
    air_gust: vec4f,
    air_swirl: vec4f,
    air_sent: vec4f,
    /// The field texture's newest layer, 1 for a system that samples a field and 0 for one that
    /// names none. The texture itself binds in the particle's wind group. Then the light of the LIT
    /// builds: how round a particle is, from 0 for a flat share of haze to 1 for a ball with a lit
    /// side, and the share of light that it scatters forward, from 0 to below 1.
    wind_field: vec4f,
    /// The field's box across the ground: its near corner in world meters in x and z, its width in
    /// z, zero for the steady field everywhere. Then the most of the view's height that a particle
    /// covers, 0 for no limit.
    wind_box: vec4f,
    /// The strip of the JOINED builds: the records of the system's ring, and the most seconds
    /// between the births of two particles that join. Then two spares.
    strip: vec4f,
}

/// The system in one view: its object's world matrix rows moved by its cell's offset from the
/// view's camera, then the system's time in seconds, its map's layer, and the rebase: the first
/// record whose birth time still counts from the old time base, and the seconds to take off it.
struct View {
    row_x: vec4f,
    row_y: vec4f,
    row_z: vec4f,
    clock: vec4f,
#ifdef LIT
    /// The strongest lamps that reach the system in this view.
    lamps: ParticleLamps,
#endif
}

#ifndef LIT
@group(0) @binding(0) var<uniform> frame: Frame;
#endif
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var<uniform> view: View;
/// The wind add-on's field, for a system that names one, or one texel for a system that names
/// none. The engine binds the field's newest state at the layer that the system's values give.
@group(1) @binding(2) var wind: texture_2d_array<f32>;
@group(1) @binding(3) var windSampler: sampler;
/// A copy of the view's opaque depth, as unfilterable floats, or one texel at the far plane.
@group(2) @binding(0) var scene_depth: texture_2d<f32>;
#ifdef MAP
@group(3) @binding(0) var map_layers: texture_2d_array<f32>;
@group(3) @binding(1) var map_sampler: sampler;
#endif

/// The most bounces a particle makes off the ground.
const BOUNCES: u32 = 2u;
/// Newton steps toward each impact.
const STEPS: u32 = 4u;
#ifdef LIT
/// The part of a ball's normal toward the camera, as its mean over the disc that the camera sees.
const BALL_FRONT: f32 = 0.66666667;
#endif
/// Drag below which the motion is the plain ballistic one, whose closed form has no division.
const LITTLE_DRAG: f32 = 1e-4;

// <wind-sample>
/// The air at a world place: the wind across the ground in red and blue, the wind's rise in green,
/// and its speed in alpha, at the height the field's texture holds it. Inside the box the grid's
/// state gives it, with one read, and the long gusts, which the grid does not hold, add to it.
/// Outside the box, and on a device that keeps no grid, the steady field gives it, so the air
/// carries on past the box instead of holding the box's edge.
fn wind_sample(world: vec3f, origin: vec2f, size: f32, layer: i32, air: WindAir) -> vec4f {
    if (size > 0.0) {
        let uv = (vec2f(world.x, world.z) - origin) / size;
        if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
            // The grid keeps the air across the ground in red and green, the pressure in blue and
            // the step of its cycle in alpha.
            let state = textureSampleLevel(wind, windSampler, uv, layer, 0.0);
            let across = state.rg + wind_surge(air);
            return vec4f(across.x, 0.0, across.y, length(across));
        }
    }
    let v = wind_steady(air, vec3f(world.x, WIND_FULL_HEIGHT, world.z));
    return vec4f(v, length(v));
}
// </wind-sample>

/// The share of the air's velocity that carries a particle `t` seconds into its flight under drag
/// `k`: the time less the drag's shortfall, so a particle with drag takes on the air more slowly.
fn wind_reach(k: f32, t: f32) -> f32 {
    if k < LITTLE_DRAG {
        return t;
    }
    return t - (1.0 - exp(-k * t)) / k;
}

/// The share of a long gust's strength that has blown over its first `age` seconds, in seconds:
/// the area under its rise, hold and fall up to that time.
fn surge_carried(age: f32, hold: f32) -> f32 {
    if age <= 0.0 {
        return 0.0;
    }
    if age < WIND_SURGE_RISE {
        return age * age / (2.0 * WIND_SURGE_RISE);
    }
    let held = min(age - WIND_SURGE_RISE, hold);
    let after = clamp(age - WIND_SURGE_RISE - hold, 0.0, WIND_SURGE_FALL);
    return 0.5 * WIND_SURGE_RISE + held + after - after * after / (2.0 * WIND_SURGE_FALL);
}

/// How far the long gusts have carried a particle over its `age`, across the ground in meters: the
/// air that each gust moved since the particle's birth, less the lead that drag `k` keeps it from
/// taking on the gust blowing now. A gust that rises moves the air at once, but a particle born
/// before it only travels as far as the air has blown since, so old particles never jump with it.
/// The gust's pulse moves the particle's velocity and not its place.
fn surge_drift(air: WindAir, age: f32, k: f32) -> vec2f {
    if air.surgeStrength <= 0.0 {
        return vec2f(0.0);
    }
    let cycle = wind_surge_cycle(air);
    let now = i32(floor(air.time / cycle));
    let lag = select(0.0, (1.0 - exp(-k * age)) / k, k >= LITTLE_DRAG);
    var drift = vec2f(0.0);
    // The gusts since the birth, newest first. A gust that ended before the birth carried the
    // particle nowhere, and so did every gust before it.
    for (var back = 0; back < 4; back = back + 1) {
        let surge = wind_surge_of(air, cycle, now - back);
        let since = air.time - surge.start;
        if since - age >= WIND_SURGE_RISE + surge.hold + WIND_SURGE_FALL {
            break;
        }
        let carried = surge_carried(since, surge.hold) - surge_carried(since - age, surge.hold)
            - wind_surge_level(since, surge.hold) * lag;
        drift += vec2f(cos(surge.heading), sin(surge.heading)) * carried;
    }
    return drift * air.surgeStrength;
}

struct VertexIn {
    /// The birth place in the object's space, and the birth time in the system's seconds.
    @location(0) birth: vec4f,
    /// The start velocity in the object's space.
    @location(1) velocity: vec3f,
    /// The lifetime as a 16-bit float in the high half, and the seed in the low half.
    @location(2) packed: u32,
#ifdef JOINED
    /// The records before this one, after it, and after that one, in the ring.
    @location(3) birth_before: vec4f,
    @location(4) velocity_before: vec3f,
    @location(5) packed_before: u32,
    @location(6) birth_next: vec4f,
    @location(7) velocity_next: vec3f,
    @location(8) packed_next: u32,
    @location(9) birth_after: vec4f,
    @location(10) velocity_after: vec3f,
    @location(11) packed_after: u32,
#endif
}

struct VertexOut {
    @builtin(position) clip: vec4f,
    /// The corner's place on the quad, from -1 to 1, then the flipbook frame's place.
    @location(0) corner: vec4f,
    @location(1) color: vec4f,
    /// The frames to blend, and how far toward the second.
    @location(2) @interpolate(flat, either) frames: vec2u,
    @location(3) blend: f32,
    /// The point relative to the camera, for fog and for the soft fade.
    @location(4) relative: vec3f,
}

/// A random number from 0 up to 1 for a particle's seed and a channel.
fn chance(seed: u32, channel: u32) -> f32 {
    return to_unit(pcg(seed ^ (channel * 2654435769u)));
}

/// Where a particle is and how fast it moves, `t` seconds after `p` and `v`, under gravity `g`
/// and drag `k` toward the wind `w`.
struct Motion {
    position: vec3f,
    velocity: vec3f,
}

fn flight(p: vec3f, v: vec3f, t: f32, wind: vec3f) -> Motion {
    let g = params.motion.xyz;
    let k = params.motion.w;
    var out: Motion;
    if k < LITTLE_DRAG {
        out.position = p + v * t + 0.5 * g * t * t;
        out.velocity = v + g * t;
        return out;
    }
    let terminal = wind + g / k;
    let decay = exp(-k * t);
    out.position = p + terminal * t + (v - terminal) * ((1.0 - decay) / k);
    out.velocity = terminal + (v - terminal) * decay;
    return out;
}

/// The first time after 0 at which a flight from `p` with `v` falls onto the ground, or -1 for
/// none within `limit` seconds.
fn impact(p: vec3f, v: vec3f, limit: f32, wind: vec3f) -> f32 {
    let ground = params.turbulence.z;
    let g = params.motion.y;
    // The ballistic flight's root starts Newton's method near the drag's.
    let rise = p.y - ground;
    var t = limit;
    let d = v.y * v.y - 2.0 * g * rise;
    if g < 0.0 && d >= 0.0 {
        t = (-v.y - sqrt(d)) / g;
    } else if v.y < 0.0 {
        t = rise / -v.y;
    }
    t = clamp(t, 0.0, limit);
    for (var k = 0u; k < STEPS; k++) {
        let m = flight(p, v, t, wind);
        let fall = min(m.velocity.y, -1e-3);
        t = clamp(t - (m.position.y - ground) / fall, 0.0, limit);
    }
    // A flight that ends near the ground counts only while it falls, so one that bounced up off it
    // does not meet it again at once.
    let end = flight(p, v, t, wind);
    return select(-1.0, t, abs(end.position.y - ground) < 0.01 && t > 0.0 && end.velocity.y < 0.0);
}

/// A vector of simplex noise, each channel from about -1 to 1.
fn wander(q: vec3f) -> vec3f {
    return vec3f(simplex3(q), simplex3(q + vec3f(31.4, 17.3, 5.9)), simplex3(q + vec3f(-11.7, 41.2, 23.5)));
}

/// A particle at age `age`: its place, its velocity, and false when the ground ended it.
struct State {
    position: vec3f,
    velocity: vec3f,
    alive: bool,
}

fn state_at(birth: vec3f, start: vec3f, age: f32, seed: u32, wind: vec3f) -> State {
    var p = birth;
    var v = start;
    var t = age;
    var out: State;
    out.alive = true;
    let mode = u32(params.turbulence.w);
    if mode != 0u {
        for (var b = 0u; b <= BOUNCES; b++) {
            let hit = impact(p, v, t, wind);
            if hit < 0.0 {
                break;
            }
            let m = flight(p, v, hit, wind);
            if mode == 1u {
                out.alive = false;
                break;
            }
            p = vec3f(m.position.x, params.turbulence.z, m.position.z);
            if mode == 3u || b == BOUNCES {
                v = vec3f(0.0);
                t = 0.0;
                break;
            }
            let keep = 1.0 - params.ground.y;
            v = vec3f(m.velocity.x * keep, -m.velocity.y * params.ground.x, m.velocity.z * keep);
            t -= hit;
        }
    }
    var m = flight(p, v, t, wind);
    if mode == 3u && t == 0.0 {
        m.velocity = vec3f(0.0);
    }
    out.position = m.position;
    out.velocity = m.velocity;
    let reach = params.wind.w;
    if reach > 0.0 {
        let q = birth * params.turbulence.x + vec3f(f32(seed) * 0.013);
        let drift = vec3f(params.turbulence.y * age);
        out.position += reach * (wander(q + drift) - wander(q));
        if mode != 0u {
            out.position.y = max(out.position.y, params.turbulence.z);
        }
    }
    return out;
}

/// A curve of 16 steps at `x` from 0 to 1, read with linear filtering.
fn curve_color(x: f32) -> vec4f {
    let f = clamp(x, 0.0, 1.0) * 15.0;
    let i = min(u32(f), 14u);
    return mix(params.colors[i], params.colors[i + 1u], f - f32(i));
}

fn size_step(i: u32) -> f32 {
    return params.sizes[i / 4u][i % 4u];
}

fn curve_size(x: f32) -> f32 {
    let f = clamp(x, 0.0, 1.0) * 15.0;
    let i = min(u32(f), 14u);
    return mix(size_step(i), size_step(i + 1u), f - f32(i));
}

/// The object's world matrix, relative to the camera, applied to a point or a direction.
fn place(p: vec3f, w: f32) -> vec3f {
    let h = vec4f(p, w);
    return vec3f(dot(view.row_x, h), dot(view.row_y, h), dot(view.row_z, h));
}

/// A particle at the frame's time: its place relative to the camera, its velocity, its age, the
/// share of its life behind it, its seed, its birth in the system's seconds, and false for a record
/// whose particle is not born yet, is over, or was ended by the ground.
struct Placed {
    center: vec3f,
    velocity: vec3f,
    age: f32,
    life: f32,
    seed: u32,
    born: f32,
    alive: bool,
}

/// The particle of the record at `index` of the ring.
fn particle_of(birth_place: vec4f, start: vec3f, packed: u32, index: f32) -> Placed {
    var out: Placed;
    out.alive = false;
    let lifetime = unpack2x16float(packed).y;
    let seed = packed & 0xffffu;
    // While the system moves its time base, the records that the sketch has not rewritten yet
    // still count from the old one.
    let birth = birth_place.w - select(0.0, view.clock.w, index >= view.clock.z);
    let age = view.clock.x - birth;
    if !(age >= 0.0 && age < lifetime) {
        return out;
    }
    // A system that names a field takes its air from the field, so its fixed wind stands aside.
    let hasField = params.wind_field.y > 0.5;
    let fixed = select(params.wind.xyz, vec3f(0.0), hasField);
#ifdef JOINED
    // The particles of a strip wander through one field of noise, so neighbors stay together. A seed
    // of its own would send each one another way and tear the strip into a zigzag.
    let s = state_at(birth_place.xyz, start, age, 0u, fixed);
#else
    let s = state_at(birth_place.xyz, start, age, seed, fixed);
#endif
    if !s.alive {
        return out;
    }
    var center = place(s.position, 1.0);
    var velocity = place(s.velocity, 0.0);
    // The air where the particle passes pushes it along, on the flight that the drag's closed form
    // already gives. The air's velocity also stretches a quad that lies along the motion.
    if hasField {
        let air = wind_reading(
            params.air_base,
            params.air_gust,
            params.air_swirl,
            params.air_sent,
            params.air_surge,
            frame.clock.x,
        );
        let world = center + frame.camera_world.xyz;
        let at = wind_sample(
            vec3f(world.x, 0.0, world.z),
            params.wind_box.xy,
            params.wind_box.z,
            i32(params.wind_field.x),
            air,
        );
        let blown = vec3f(at.x, 0.0, at.z);
        let reach = wind_reach(params.motion.w, age);
        // The long gust blowing now leaves the air that carries the particle over its whole age,
        // and the air that the gusts moved since its birth carries it instead.
        let surge = wind_surge(air);
        let drift = surge_drift(air, age, params.motion.w);
        center += (blown - vec3f(surge.x, 0.0, surge.y)) * reach + vec3f(drift.x, 0.0, drift.y);
        let gained = select(1.0, 1.0 - exp(-params.motion.w * age), params.motion.w >= LITTLE_DRAG);
        velocity += blown * gained;
    }
    out.center = center;
    out.velocity = velocity;
    out.age = age;
    out.life = age / lifetime;
    out.seed = seed;
    out.born = birth;
    out.alive = true;
    return out;
}

/// A particle's width and height, from its seed's share of the start sizes and the curve over life.
fn extent_of(seed: u32, life: f32) -> f32 {
    return mix(params.size.x, params.size.y, chance(seed, 1u)) * curve_size(life);
}

/// The most that half a quad may measure at `center`, from the limit on its share of the view's
/// height. A particle near the camera covers much of the view, and each of its pixels blends. Half
/// the view's height at one unit of depth is one over the projection's scale.
fn tallest_half(center: vec3f) -> f32 {
    let depth = mix(1.0, length(center), frame.camera_position.w);
    return select(1e30, params.wind_box.w * depth / abs(frame.projection[1][1]), params.wind_box.w > 0.0);
}

/// A particle's color and alpha at its age, before any light: the start color that its seed picks,
/// times the curve over life, with the opacity and the fade near the camera in the alpha.
fn color_of(seed: u32, life: f32, center: vec3f) -> vec4f {
    var color = mix(params.color_a, params.color_b, chance(seed, 7u)) * curve_color(life);
    color.a *= params.look.z;
    // Particles fade as they near the camera, so one never fills the view at once. An orthographic
    // camera, whose w is 0, draws a near particle no larger than a far one, so it needs no fade.
    let fade_near = params.ground.z;
    let eye = frame.camera_position;
    if fade_near > 0.0 && eye.w > 0.0 {
        color.a *= clamp(length(center - eye.xyz) / fade_near - 0.25, 0.0, 1.0);
    }
    return color;
}

#ifndef JOINED
@vertex
fn vs(
    @builtin(vertex_index) vertex: u32,
    @builtin(instance_index) instance: u32,
    in: VertexIn,
) -> VertexOut {
    var out: VertexOut;
    out.clip = vec4f(0.0, 0.0, 0.0, 1.0);
    let p = particle_of(in.birth, in.velocity, in.packed, f32(instance));
    if !p.alive {
        return out;
    }
    let center = p.center;
    let velocity = p.velocity;
    let age = p.age;
    let life = p.life;
    let seed = p.seed;

    // The quad's corner: two triangles of the corners (-1, -1) to (1, 1).
    let index = vertex % 6u;
    let k = select(index, 6u - index, index > 2u);
    let corner = vec2f(f32(k & 1u) * 2.0 - 1.0, f32((k >> 1u) & 1u) * 2.0 - 1.0);
    let size = extent_of(seed, life);
    var half_extent = 0.5 * size * vec2f(1.0, params.size.z);
    let tallest = tallest_half(center);
    let facing = u32(params.look.x);
    // A quad that lies on the ground or tumbles is drawn in the object's space, which may be scaled.
    var measured = max(half_extent.x, half_extent.y);
    if facing >= 2u {
        let across = length(place(vec3f(1.0, 0.0, 0.0), 0.0));
        let up_scale = length(place(vec3f(0.0, 1.0, 0.0), 0.0));
        let deep = length(place(vec3f(0.0, 0.0, 1.0), 0.0));
        // A quad on the ground lies along the object's x and z, and a tumbling one along all three.
        measured *= max(max(across, deep), select(0.0, up_scale, facing == 3u));
    }
    half_extent *= min(1.0, tallest / max(measured, 1e-6));
    let angle = mix(params.spin.x, params.spin.y, chance(seed, 2u)) + mix(params.spin.z, params.spin.w, chance(seed, 3u)) * age;
    let c = cos(angle);
    let n = sin(angle);
    let turned = vec2f(c * corner.x - n * corner.y, n * corner.x + c * corner.y) * half_extent;

    // The camera's right and up axes from the view-projection's first two rows, without a lens
    // shift's share of the view's axis.
    let m = frame.view_proj;
    let right = normalize(screen_axis(m, 0u));
    let up = normalize(screen_axis(m, 1u));
    let toward = normalize(frame.camera_position.xyz - center * frame.camera_position.w);
    var at = center;
#ifdef LIT
    var facing_normal = toward;
#endif
    if facing == 1u {
        let speed = length(velocity);
        let along = select(up, velocity / max(speed, 1e-6), speed > 1e-6);
        let across = normalize(cross(along, toward) + vec3f(1e-6, 0.0, 0.0));
        let length_half = min(half_extent.y + 0.5 * params.size.w * speed, tallest);
        at = center + across * corner.x * half_extent.x + along * corner.y * length_half;
    } else if facing == 2u {
        let x = place(vec3f(1.0, 0.0, 0.0), 0.0);
        let z = place(vec3f(0.0, 0.0, 1.0), 0.0);
        at = center + x * turned.x + z * turned.y;
#ifdef LIT
        facing_normal = cross(z, x);
#endif
    } else if facing == 3u {
        // A tumbling quad: its axis of turn from the seed, its angle from the spin.
        let axis = normalize(vec3f(chance(seed, 4u), chance(seed, 5u), chance(seed, 6u)) * 2.0 - 1.0 + vec3f(1e-3));
        let bx = place(vec3f(1.0, 0.0, 0.0), 0.0);
        let by = place(vec3f(0.0, 1.0, 0.0), 0.0);
        let local = bx * (corner.x * half_extent.x) + by * (corner.y * half_extent.y);
        let a = place(axis, 0.0);
        let turned_local = local * c + cross(a, local) * n + a * dot(a, local) * (1.0 - c);
        at = center + turned_local;
#ifdef LIT
        let bz = place(vec3f(0.0, 0.0, 1.0), 0.0);
        facing_normal = bz * c + cross(a, bz) * n + a * dot(a, bz) * (1.0 - c);
#endif
    } else {
        at = center + right * turned.x + up * turned.y;
    }
    out.clip = m * vec4f(at, 1.0);
    out.relative = at;

    var color = color_of(seed, life, center);
#ifdef LIT
    // The light at this corner. A quad that turns to the camera has the normal of a ball that fills
    // it, and one that lies on the ground or tumbles has its own, on the side that the camera sees.
    let scatter = Scatter(params.wind_field.z, params.wind_field.w);
    var middle = toward * BALL_FRONT;
    var side = right * (c * corner.x - n * corner.y) + up * (n * corner.x + c * corner.y);
    if facing == 1u {
        let along = select(up, velocity / max(length(velocity), 1e-6), length(velocity) > 1e-6);
        side = normalize(cross(along, toward) + vec3f(1e-6, 0.0, 0.0)) * corner.x + along * corner.y;
    } else if facing >= 2u {
        middle = normalize(facing_normal);
        middle *= select(-1.0, 1.0, dot(middle, toward) >= 0.0);
        side = vec3f(0.0);
    }
    let light = particle_light(at, middle, side, toward, scatter, view.lamps);
    // The frame's lights hold the exposure already, so the particle's own light takes it here.
    let glow = vec3f(params.look.y * frame.output.exposure);
    color = vec4f(color.rgb * (light + glow), color.a);
#else
    color = vec4f(color.rgb * params.look.y, color.a);
#endif
    out.color = color;

    // The flipbook's frames and how far the particle is between them.
    let frames = max(params.flipbook.z, 1.0);
    let start = select(0.0, floor(chance(seed, 8u) * frames), params.flags.x > 0.5);
    var played = select(life * frames, age * params.flipbook.w, params.flipbook.w > 0.0);
    if params.flags.w > 0.5 {
        played = 0.0;
    }
    let position = start + played;
    let first = floor(position);
    out.frames = vec2u(u32(first % frames), u32((first + 1.0) % frames));
    out.blend = select(0.0, position - first, params.flags.y > 0.5);
    out.corner = vec4f(corner, 0.5 * corner.x + 0.5, 0.5 - 0.5 * corner.y);
    return out;
}
#else
/// The unit way across a strip at `at`, whose neighbors stand at `before` and `after`: across the
/// view, or across the ground plane for a strip that lies on it.
fn across_strip(before: vec3f, after: vec3f, at: vec3f) -> vec3f {
    let along = after - before;
    var up = frame.camera_position.xyz - at * frame.camera_position.w;
    if u32(params.look.x) == 2u {
        up = place(vec3f(0.0, 1.0, 0.0), 0.0);
    }
    let across = cross(along, up);
    let size = length(across);
    // A strip seen end on has no way across. It draws a thread along the camera's right axis.
    return select(normalize(screen_axis(frame.view_proj, 0u)), across / max(size, 1e-12), size > 1e-9);
}

/// True when the particles of two records that follow each other join: both live, and the second was
/// born after the first, soon enough. The ring's newest record meets its oldest, which this leaves
/// apart.
fn joins(first: Placed, second: Placed) -> bool {
    let gap = second.born - first.born;
    return first.alive && second.alive && gap >= 0.0 && gap <= params.strip.y;
}

@vertex
fn vs(
    @builtin(vertex_index) vertex: u32,
    @builtin(instance_index) instance: u32,
    in: VertexIn,
) -> VertexOut {
    var out: VertexOut;
    out.clip = vec4f(0.0, 0.0, 0.0, 1.0);
    let ring = params.strip.x;
    let at = f32(instance);
    let first = particle_of(in.birth, in.velocity, in.packed, at);
    let second = particle_of(in.birth_next, in.velocity_next, in.packed_next, select(at + 1.0, 0.0, at + 1.0 >= ring));
    if !joins(first, second) {
        return out;
    }
    // Two triangles of the corners (-1, -1) to (1, 1): across the strip, then from the first end to
    // the second.
    let index = vertex % 6u;
    let k = select(index, 6u - index, index > 2u);
    let corner = vec2f(f32(k & 1u) * 2.0 - 1.0, f32((k >> 1u) & 1u) * 2.0 - 1.0);
    // Each end reads the neighbor on its far side, where one joins, and turns across the way between
    // its two neighbors. The stretch beyond it finds the same way, so the two share an edge.
    var own = first;
    var before = first.center;
    var after = second.center;
    if corner.y < 0.0 {
        let place_before = select(at - 1.0, ring - 1.0, at < 1.0);
        let other = particle_of(in.birth_before, in.velocity_before, in.packed_before, place_before);
        if joins(other, first) {
            before = other.center;
        }
    } else {
        own = second;
        let two = at + 2.0;
        let other = particle_of(in.birth_after, in.velocity_after, in.packed_after, select(two, two - ring, two >= ring));
        if joins(second, other) {
            after = other.center;
        }
    }
    let across = across_strip(before, after, own.center);
    let half_width = min(0.5 * extent_of(own.seed, own.life), tallest_half(own.center));
    let edge = own.center + across * (corner.x * half_width);
    out.clip = frame.view_proj * vec4f(edge, 1.0);
    out.relative = edge;
    var color = color_of(own.seed, own.life, own.center);
#ifdef LIT
    // A strip is round across and straight along, so its normal has no part along it.
    let toward = normalize(frame.camera_position.xyz - own.center * frame.camera_position.w);
    let scatter = Scatter(params.wind_field.z, params.wind_field.w);
    let light = particle_light(edge, toward * BALL_FRONT, across * corner.x, toward, scatter, view.lamps);
    color = vec4f(color.rgb * (light + vec3f(params.look.y * frame.output.exposure)), color.a);
#else
    color = vec4f(color.rgb * params.look.y, color.a);
#endif
    out.color = color;
    out.corner = vec4f(corner.x, 0.0, 0.0, 0.0);
    out.frames = vec2u(0u);
    out.blend = 0.0;
    return out;
}
#endif

#ifdef MAP
/// The map at a frame of the flipbook, with frame 0 the top left one of the image standing
/// upright, and rows of frames counting down.
fn frame_texel(frame_index: u32, uv: vec2f) -> vec4f {
    let columns = u32(max(params.flipbook.x, 1.0));
    let rows = max(params.flipbook.y, 1.0);
    let cell = vec2f(f32(frame_index % columns), rows - 1.0 - f32(frame_index / columns));
    let at = (cell + vec2f(uv.x, 1.0 - uv.y)) / vec2f(f32(columns), rows);
    return textureSample(map_layers, map_sampler, at, u32(view.clock.y));
}
#endif

/// The fade of a soft particle in front of the opaque surface behind it.
fn soft_fade(pixel: vec2f, fragment_depth: f32) -> f32 {
    let distance = params.ground.w;
    if distance <= 0.0 {
        return 1.0;
    }
    // The copy has the scene depth's size, one texel per pixel; the blank copy is one texel.
    let texel = min(vec2u(pixel), textureDimensions(scene_depth) - 1u);
    let behind = textureLoad(scene_depth, texel, 0).x;
    let near = frame.camera_range.x;
    let far = frame.camera_range.y;
    var gap: f32;
    if frame.camera_position.w > 0.5 {
        gap = linear_depth(behind, near, far) - linear_depth(fragment_depth, near, far);
    } else {
        gap = orthographic_depth_to_view_z(fragment_depth, near, far) - orthographic_depth_to_view_z(behind, near, far);
    }
    return clamp(gap / distance, 0.0, 1.0);
}

@fragment
fn fs(in: VertexOut) -> @location(0) vec4f {
#ifdef MAP
    let a = frame_texel(in.frames.x, in.corner.zw);
    let b = frame_texel(in.frames.y, in.corner.zw);
    let texel = mix(a, b, in.blend);
#else
    let r = dot(in.corner.xy, in.corner.xy);
    let dot_alpha = clamp(1.0 - r, 0.0, 1.0);
    let texel = vec4f(1.0, 1.0, 1.0, dot_alpha * dot_alpha);
#endif
    var alpha = in.color.a * texel.a * soft_fade(in.clip.xy, in.clip.z);
    if alpha <= params.look.w {
        discard;
    }
    var light = in.color.rgb * texel.rgb;
#ifdef LIT
    // The dark side of a round particle passes zero outside the ball, in the corners of the quad.
    light = max(light, vec3f(0.0));
#else
    // The LIT builds' color holds the exposure already, as the fog's color does.
    light *= frame.output.exposure;
#endif
    let factor = fog_factor(frame.fog, in.relative);
    if factor > 0.0 {
        if params.flags.z > 0.5 {
            light *= 1.0 - factor;
        } else {
            light = mix(light, fog_color_sky(frame.fog, in.relative, frame.sun_direction.xyz, frame.sun_color.xyz, frame.aerial, factor), factor);
        }
    }
    let out = null3d::tonemap::finish(
        light,
        in.clip.xy,
        frame.occlusion.y,
        frame.output,
        frame.target_size.xy,
        frame.vignette,
    );
    return vec4f(out.rgb * alpha, alpha);
}
