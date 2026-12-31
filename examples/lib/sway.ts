// Plants that sway in the wind add-on's field: one material that any demo gives its trees, shrubs,
// ferns and grasses, whether made in code or loaded from a file. The bend is read at each copy's
// root, solved in world space and turned back into the mesh's own space, so turned and scaled
// copies all lean downwind. The offset fades out by the sway distance, so a far plant stands still
// and keeps its shadow in the cached far cascade, and the shadow casters run the same offset.
import type { Material, SketchContext, Texture } from '@null3d/engine';
import type { Wind } from '@null3d/wind';

/** The height at which the ground no longer slows the wind, in meters: the shader's `WIND_FULL_HEIGHT`. */
const FULL_HEIGHT = 100;

/** The distance from the camera out to which plants sway, in meters, unless a page names another. */
export const SWAY_DISTANCE = 120;

/**
 * The plants' material: a color map lit as the standard material lights it, with each vertex bent
 * in the wind add-on's field. The field's two blocks are copies of the add-on's sampling file, which
 * the wind add-on's own test holds equal.
 */
const swayShader = /* wgsl */ `
#import examples::map_frame::{map_frame, map_normal}
#import null3d::noise::{lattice, to_unit, value3}

var colorMap: texture_2d<f32>;
var wind: texture_2d_array<f32>;
var airSettings: texture_2d<f32>;
var normalMap: texture_2d<f32>;
var ormMap: texture_2d<f32>;
var barkMap: texture_2d<f32>;

/// The alpha under which a blended leaf that writes its depth leaves the pixel to what lies behind.
const SOLID_ALPHA: f32 = 0.35;
/// The map level up to which fine leaves still stand apart and need no thickening.
const SHARP_LEVEL: f32 = 2.0;
/// The map levels past the sharp ones over which a thickening leaf grows. A crown that kept on
/// growing would close into one solid mass far off.
const GROWING_LEVELS: f32 = 1.5;

/// The distances from the camera, in meters, over which the bark's own picture fades out. Past them
/// the color map carries the bark alone.
const BARK_FADE: vec2f = vec2f(14.0, 24.0);
/// The sway weights over which the bark's picture leaves a limb toward its tip.
const BARK_TIPS: vec2f = vec2f(0.55, 0.8);
/// The width and the height of the bark's picture on the wood, in meters.
const BARK_TILE: vec2f = vec2f(0.55, 1.1);
/// How strongly the picture's marks stand out, where 1 keeps their own strength.
const BARK_CONTRAST: f32 = 1.3;
/// How deep the bark's relief is, in meters.
const BARK_DEPTH: f32 = 0.012;

struct Uniforms {
    // The world point of the box's near corner, x and z, which the update sets each frame.
    windOrigin: vec2f,
    // The field's box across the ground, in meters, and 0 without a field.
    windBox: f32,
    // 0 for a material that names no field, and 1 for one that reads it.
    windStrength: f32,
    // The layer of the field's texture that holds the newest state.
    windLayer: f32,
    // The height in the mesh's own units at which a plant read by its height bends in full.
    height: f32,
    // How far from the camera the plant sways, in meters.
    swayDistance: f32,
    // How far a vertex of full weight moves for each meter a second of wind, in meters.
    sway: f32,
    // The power of the weight: high keeps a trunk stiff and bends its crown, low bends a whole stem.
    stiffness: f32,
    // How far a vertex of full weight flutters for each meter a second of wind, in meters.
    rustle: f32,
    // 0 reads the weight from the vertex's height, 1 from the second texture coordinates, which
    // also carry each branch's phase.
    weightFromUv1: f32,
    // 1 scales the sway and the rustle by the copy's own height as a share of the reference height.
    perSize: f32,
    // The world height that one unit of the mesh spans at its reference size, which perSize divides
    // the copy's height scale by, so a model stored with a small node scale still sways by the size
    // the scene stands it at.
    sizeBase: f32,
    // 1 cuts the surface where the color map's alpha is under the cutoff. 2 blends it, and leaves out
    // the pixels that are too faint to hold a depth.
    cutout: f32,
    // 1 bends the normal by the normal map, in a frame from the screen's derivatives.
    normalMapOn: f32,
    // 1 scales the occlusion, the roughness and the metalness by the occlusion map's channels.
    ormMapOn: f32,
    // The plant's own swing after a long gust, in hertz, and 0 for a plant that follows the air.
    spring: f32,
    // How much a cut-out's alpha grows with each map level past the sharp ones, so fine leaves keep
    // their cover as they shrink on the screen. 0 keeps the map's own alpha.
    thicken: f32,
    // 1 lays the bark's own picture on wood close to the camera, and 0 a part without one.
    grain: f32,
    // 1 bends every plant by the one wind below, in place of the field at its own root.
    oneWind: f32,
    // That wind across the ground, in meters a second.
    oneWindX: f32,
    oneWindZ: f32,
}

// <wind-steady>
/// The height over which the air slows to the ground, in meters.
const WIND_GROUND_HEIGHT: f32 = 2.0;
/// The distance over which the noise's curl is measured, in noise cells.
const WIND_CURL_STEP: f32 = 0.02;
/// How long a gust that a page sends keeps its strength, in seconds, before the air is steady again.
const WIND_SENT_LIFE: f32 = 8.0;
/// The height that the grid samples at, where the air moves at its full speed. The grid stores the
/// air at this height, and a reader outside the grid's box works it out at the same height, so the
/// two meet at the box's edge.
const WIND_FULL_HEIGHT: f32 = 100.0;
/// How long a long gust takes to rise to its strength, in seconds.
const WIND_SURGE_RISE: f32 = 1.2;
/// How long a long gust takes to fall back to the steady wind, in seconds.
const WIND_SURGE_FALL: f32 = 1.2;
/// The least calm between two long gusts, in seconds.
const WIND_SURGE_REST: f32 = 2.0;
/// The share of the set hold by which one long gust's hold may differ, either way.
const WIND_SURGE_SPREAD: f32 = 0.3;
/// The least share of the turn by which a long gust's heading leaves the wind's.
const WIND_SURGE_LEAST_TURN: f32 = 0.35;

/// The air's settings: its rule of place and time, the preset's gust and the swirl, and the gust
/// that a page sends. The grid's pass takes the first three vectors from its values and solves a
/// sent gust itself; a reader takes all four from its own settings.
struct WindAir {
    /// The time in seconds, the wind's speed and its heading in radians, and how much slower the
    /// air is at the ground.
    time: f32,
    speed: f32,
    heading: f32,
    ground: f32,
    /// The gust's strength, its radius in meters, its wave number and how fast it travels.
    gustStrength: f32,
    gustRadius: f32,
    gustWave: f32,
    gustSpeed: f32,
    /// The swirl's strength, its size, how fast its pattern drifts and its seed.
    swirl: f32,
    swirlScale: f32,
    swirlDrift: f32,
    seed: f32,
    /// The gust a page sent: its ground place in x and z, its strength in meters a second, and the
    /// time it was sent. Its strength is zero until a page sends one, and after it fades.
    sentX: f32,
    sentZ: f32,
    sentStrength: f32,
    sentBorn: f32,
    /// The long gusts: their strength in meters a second, the time from one to the next in
    /// seconds, how long each holds in seconds, and how far each one's heading may turn from the
    /// wind's, in radians. A strength of zero sends none.
    surgeStrength: f32,
    surgeEvery: f32,
    surgeHold: f32,
    surgeTurn: f32,
}

/// One long gust of the schedule: the time it starts, how long it holds, and its heading.
struct WindSurge {
    start: f32,
    hold: f32,
    heading: f32,
}

/// The field's settings read from three value vectors: the air, the gust and the swirl.
fn wind_air(v0: vec4f, v1: vec4f, v2: vec4f) -> WindAir {
    var air: WindAir;
    air.time = v0.x;
    air.speed = v0.y;
    air.heading = v0.z;
    air.ground = v0.w;
    air.gustStrength = v1.x;
    air.gustRadius = v1.y;
    air.gustWave = v1.z;
    air.gustSpeed = v1.w;
    air.swirl = v2.x;
    air.swirlScale = v2.y;
    air.swirlDrift = v2.z;
    air.seed = v2.w;
    // The grid solves a gust that a page sends itself, from the ring of pushes and gusts, so its
    // readers hold no sent gust here.
    air.sentX = 0.0;
    air.sentZ = 0.0;
    air.sentStrength = 0.0;
    air.sentBorn = 0.0;
    // The long gusts blow the same at every place, so the grid holds none: a reader adds them over
    // the grid's air.
    air.surgeStrength = 0.0;
    air.surgeEvery = 0.0;
    air.surgeHold = 0.0;
    air.surgeTurn = 0.0;
    return air;
}

/// The height's factor of the wind: one at the top, and one less the ground's share at the ground.
fn wind_profile(air: WindAir, y: f32) -> f32 {
    return 1.0 - air.ground * exp(-max(y, 0.0) / WIND_GROUND_HEIGHT);
}

/// The stream function of the swirl, in noise cells, at a place and a time.
fn wind_stream(air: WindAir, p: vec3f) -> f32 {
    let drift = air.swirlDrift * air.time;
    let q = vec3f(
        p.x * air.swirlScale + drift + air.seed,
        p.y * air.swirlScale,
        p.z * air.swirlScale + drift * 0.5,
    );
    return value3(q);
}

/// The turn that one gust gives the air at a place, in meters a second: a wave of turns that travels
/// along the heading. The turns are rings about the gust's center and depend only on the distance to
/// it, so a ring of air turns without piling up.
fn wind_gust_wave(air: WindAir, center: vec2f, strength: f32, p: vec3f, height: f32) -> vec3f {
    let g = vec2f(p.x - center.x, p.z - center.y);
    let distance = length(g) / air.gustRadius;
    let reach = distance * distance;
    if (reach >= 9.0) {
        return vec3f(0.0);
    }
    let envelope = exp(-reach) * cos(distance * air.gustWave) * strength * height;
    return vec3f((g.y / air.gustRadius) * envelope, 0.0, -(g.x / air.gustRadius) * envelope);
}

/// The longest that one long gust and the calm after it last, in seconds.
fn wind_surge_longest(air: WindAir) -> f32 {
    return WIND_SURGE_RISE + air.surgeHold * (1.0 + WIND_SURGE_SPREAD) + WIND_SURGE_FALL
        + WIND_SURGE_REST;
}

/// The time from one long gust's slot to the next, in seconds: the set time, or the longest gust
/// and its calm when the set time is shorter. Each slot holds one gust.
fn wind_surge_cycle(air: WindAir) -> f32 {
    return max(air.surgeEvery, wind_surge_longest(air));
}

/// The long gust of slot k. Its start within the slot, its hold and its heading come from
/// integer hashes of the slot and the seed, so every reader works out the same gust. The gusts
/// blow from the two sides of the wind in turn, each at least about a third of the turn from it,
/// so each gust comes from a new direction.
fn wind_surge_of(air: WindAir, cycle: f32, k: i32) -> WindSurge {
    let seed = i32(floor(air.seed));
    let offset = to_unit(lattice(vec3i(k, 1, seed)).x);
    let stretch = to_unit(lattice(vec3i(k, 2, seed)).x);
    let veer = to_unit(lattice(vec3i(k, 3, seed)).x);
    var surge: WindSurge;
    surge.start = f32(k) * cycle + offset * (cycle - wind_surge_longest(air));
    surge.hold = air.surgeHold * (1.0 + WIND_SURGE_SPREAD * (2.0 * stretch - 1.0));
    let side = select(-1.0, 1.0, (k & 1) == 0);
    surge.heading = air.heading + air.surgeTurn * side * (WIND_SURGE_LEAST_TURN + (1.0 - WIND_SURGE_LEAST_TURN) * veer);
    return surge;
}

/// How far a long gust has risen, from 0 to 1, an age in seconds after it starts: a straight rise,
/// the hold and a straight fall.
fn wind_surge_level(age: f32, hold: f32) -> f32 {
    let rise = clamp(age / WIND_SURGE_RISE, 0.0, 1.0);
    let fall = clamp((WIND_SURGE_RISE + hold + WIND_SURGE_FALL - age) / WIND_SURGE_FALL, 0.0, 1.0);
    return min(rise, fall);
}

/// The long gust's pulse: a slow noise in time from 0.8 to 1.2, so a gust swells and eases while it
/// holds.
fn wind_surge_flicker(air: WindAir) -> f32 {
    let at = air.time * 1.3;
    let whole = floor(at);
    let f = at - whole;
    let seed = i32(floor(air.seed));
    let a = to_unit(lattice(vec3i(i32(whole), 4, seed)).x);
    let b = to_unit(lattice(vec3i(i32(whole) + 1, 4, seed)).x);
    return 0.8 + 0.4 * mix(a, b, f * f * (3.0 - 2.0 * f));
}

/// The long gusts' air across the ground, in meters a second. A gust blows the same at every
/// place, so it adds no pile-up to the air. A slot's gust ends before the next slot starts, so only
/// the gust of the time's own slot blows.
fn wind_surge(air: WindAir) -> vec2f {
    if (air.surgeStrength <= 0.0) {
        return vec2f(0.0);
    }
    let cycle = wind_surge_cycle(air);
    let surge = wind_surge_of(air, cycle, i32(floor(air.time / cycle)));
    let level = wind_surge_level(air.time - surge.start, surge.hold);
    if (level <= 0.0) {
        return vec2f(0.0);
    }
    let strength = level * air.surgeStrength * wind_surge_flicker(air);
    return vec2f(cos(surge.heading), sin(surge.heading)) * strength;
}

/// A damped spring's answer, an age in seconds after the air's slope changes by one: zero before
/// the change, then a swing that dies away.
fn wind_spring_kick(age: f32, decay: f32, swing: f32) -> f32 {
    if (age <= 0.0) {
        return 0.0;
    }
    return exp(-decay * age) * sin(swing * age) / swing;
}

/// How far a springy plant leads or trails the long gusts, as air across the ground in meters a
/// second. A plant adds it to the air before it bends, so it overshoots as a gust arrives and
/// swings back past rest as the gust dies. The frequency is the plant's own swing in hertz, and the
/// damping its share of the damping that stops a swing at once. The gust rises and falls in
/// straight lines, and a spring answers each bend of such a line with a swing of its own, so the
/// swing comes from the gusts' times alone and needs no state. The swings of this slot's gust and
/// the one before it may both still move.
fn wind_surge_spring(air: WindAir, frequency: f32, damping: f32) -> vec2f {
    if (air.surgeStrength <= 0.0 || frequency <= 0.0) {
        return vec2f(0.0);
    }
    let omega = 6.2831853 * frequency;
    let decay = damping * omega;
    let swing = omega * sqrt(max(1.0 - damping * damping, 0.01));
    let cycle = wind_surge_cycle(air);
    let now = i32(floor(air.time / cycle));
    let rise = 1.0 / WIND_SURGE_RISE;
    let fall = 1.0 / WIND_SURGE_FALL;
    var v = vec2f(0.0);
    for (var back = 0; back < 2; back = back + 1) {
        let surge = wind_surge_of(air, cycle, now - back);
        let age = air.time - surge.start;
        let top = WIND_SURGE_RISE + surge.hold;
        let lead = rise * (wind_spring_kick(age - WIND_SURGE_RISE, decay, swing)
            - wind_spring_kick(age, decay, swing))
            + fall * (wind_spring_kick(age - top, decay, swing)
            - wind_spring_kick(age - top - WIND_SURGE_FALL, decay, swing));
        v += vec2f(cos(surge.heading), sin(surge.heading)) * lead;
    }
    return v * air.surgeStrength;
}

/// The wind's steady velocity at a world place, in meters a second: the base wind, the gust that
/// travels through it, the long gusts, the swirl, and the gust that a page sent, which travels from
/// its own place. A page's pushes reach readers only through the grid.
fn wind_steady(air: WindAir, p: vec3f) -> vec3f {
    let height = wind_profile(air, p.y);
    let cosHeading = cos(air.heading);
    let sinHeading = sin(air.heading);
    var v = vec3f(cosHeading * air.speed * height, 0.0, sinHeading * air.speed * height);
    let surge = wind_surge(air) * height;
    v.x += surge.x;
    v.z += surge.y;

    let travel = air.gustSpeed * air.time;
    v += wind_gust_wave(air, vec2f(cosHeading * travel, sinHeading * travel), air.gustStrength, p, height);

    // The gust that a page sent: the same wave, from the place it was sent, carried along the
    // heading and fading over its life so the air comes back to its steady state.
    if (air.sentStrength != 0.0) {
        let age = air.time - air.sentBorn;
        if (age >= 0.0 && age < WIND_SENT_LIFE) {
            let sentTravel = air.gustSpeed * age;
            let wane = 1.0 - age / WIND_SENT_LIFE;
            v += wind_gust_wave(
                air,
                vec2f(air.sentX + cosHeading * sentTravel, air.sentZ + sinHeading * sentTravel),
                air.sentStrength * wane,
                p,
                height,
            );
        }
    }

    // The swirl: the curl of one stream function in the ground plane. The function varies slowly,
    // so a short step measures the slope.
    let step = WIND_CURL_STEP / air.swirlScale;
    let front = wind_stream(air, p + vec3f(0.0, 0.0, step));
    let back = wind_stream(air, p - vec3f(0.0, 0.0, step));
    let right = wind_stream(air, p + vec3f(step, 0.0, 0.0));
    let left = wind_stream(air, p - vec3f(step, 0.0, 0.0));
    let scale = air.swirl * height / (2.0 * step);
    v.x += (front - back) * scale;
    v.z -= (right - left) * scale;
    return v;
}
// </wind-steady>

// <wind-sample>
/// The air's steady settings as a reader holds them: the base wind in the first vector, the gust in
/// the second, the swirl in the third, the gust that a page sent in the fourth and the long gusts
/// in the fifth, with the time that the reader's own frame gives.
fn wind_reading(
    base: vec4f, gust: vec4f, swirl: vec4f, sent: vec4f, surge: vec4f, time: f32,
) -> WindAir {
    var air: WindAir;
    air.time = time;
    air.speed = base.x;
    air.heading = base.y;
    air.ground = base.z;
    air.seed = base.w;
    air.gustStrength = gust.x;
    air.gustRadius = gust.y;
    air.gustWave = gust.z;
    air.gustSpeed = gust.w;
    air.swirl = swirl.x;
    air.swirlScale = swirl.y;
    air.swirlDrift = swirl.z;
    air.sentX = sent.x;
    air.sentZ = sent.y;
    air.sentStrength = sent.z;
    air.sentBorn = sent.w;
    air.surgeStrength = surge.x;
    air.surgeEvery = surge.y;
    air.surgeHold = surge.z;
    air.surgeTurn = surge.w;
    return air;
}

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

/// The strongest wind that bends a plant further, in meters a second.
const SWAY_TOP_SPEED: f32 = 14.0;
/// A plant's share of the damping that would stop its swing at once: a plant swings back past rest
/// two or three times after a long gust before it stands still.
const SWAY_DAMPING: f32 = 0.2;
/// The least texels across the shorter side of the color map's level that a shadow's cut reads.
const CASTER_LEVEL_TEXELS: f32 = 32.0;

/// The air that bends the plant that stands at root, across the ground, in meters a second.
fn air_at(root: vec3f) -> vec2f {
    // The field's noise and gusts run for every vertex, in the shadow maps too. A slow tablet's GPU
    // spends a third of its frame on them, so there all the plants take one wind from the sketch.
    if (material.oneWind > 0.5) {
        return vec2f(material.oneWindX, material.oneWindZ);
    }
    // The rest of the time that a gust was sent rides in the swirl's free number.
    let swirl = textureLoad(airSettings, vec2i(2, 0), 0);
    let reading = wind_reading(
        textureLoad(airSettings, vec2i(0, 0), 0),
        textureLoad(airSettings, vec2i(1, 0), 0),
        swirl,
        textureLoad(airSettings, vec2i(3, 0), 0) + vec4f(0.0, 0.0, 0.0, swirl.w),
        textureLoad(airSettings, vec2i(4, 0), 0),
        frame.time,
    );
    let air = wind_sample(
        vec3f(root.x, 2.0, root.z),
        material.windOrigin,
        material.windBox,
        i32(material.windLayer),
        reading,
    );
    // A plant springs about the long gusts: it overshoots as one arrives and swings back past rest
    // as it dies. Each copy swings at a rate a little its own, so a wood does not swing in step.
    // With no long gusts the swing is zero, so the copy's rate is not worked out.
    var across = air.xz;
    if (reading.surgeStrength > 0.0) {
        let cell = vec3i(i32(floor(root.x * 4.0)), i32(floor(root.z * 4.0)), 7);
        let rate = material.spring * (0.85 + 0.3 * to_unit(lattice(cell).x));
        across += wind_surge_spring(reading, rate, SWAY_DAMPING);
    }
    return across;
}

fn vertexOffset(input: VertexInput) -> vec3f {
    if (material.windStrength <= 0.0) {
        return vec3f(0.0);
    }
    let root = object.position;
    let away = length(root - camera.position);
    let fade = 1.0 - smoothstep(material.swayDistance * 0.8, material.swayDistance, away);
    if (fade <= 0.0) {
        return vec3f(0.0);
    }
    let across = air_at(root);
    let speed = length(across);
    if (speed <= 1e-5) {
        return vec3f(0.0);
    }
    let dir = across / speed;
    // The copy's axes in the world, whose lengths are its scale on each axis.
    let m = object.worldMatrix;
    let ax = m[0].xyz;
    let ay = m[1].xyz;
    let az = m[2].xyz;
    let size = mix(1.0, length(ay) / max(abs(material.sizeBase), 1e-8), material.perSize);
    // The weight grows from the root to the tips, and its power sets where the plant bends. The
    // power also sets how far a leaf flutters, so the crown moves as one piece and its heart stays
    // almost still.
    let byHeight = input.position.y / max(material.height, 0.001);
    let weight = clamp(mix(byHeight, input.uv1.x, material.weightFromUv1), 0.0, 1.0);
    let phase = input.uv1.y * 6.2831853 * material.weightFromUv1;
    let bend = pow(max(weight, 1e-4), material.stiffness);
    // Each plant sways a little on its own, and a branch read by its phase out of step with the rest.
    let flutter = 0.8 + 0.2 * sin(frame.time * 1.7 + dot(root.xz, vec2f(0.37, 0.11)) + phase);
    let push = min(speed, SWAY_TOP_SPEED) * size * fade;
    var world = vec3f(dir.x, 0.0, dir.y) * (bend * material.sway * flutter * push);
    // The leaves ripple about that lean by a small share of it: the branch travels downwind with
    // the tree, and its leaves flutter along the branch rather than shaking across the wind. A
    // card's phase comes from its texture cell and its branch's phase, so the crown shimmers
    // without breaking the lean; the mesh's own positions may be quantized, so they cannot set
    // the phase.
    if (material.rustle > 0.0) {
        let along = vec3f(dir.x, 0.0, dir.y);
        let crosswise = vec3f(dir.y, 0.0, -dir.x);
        let t = frame.time * 8.0 + phase * 2.0 + dot(input.uv, vec2f(13.0, 7.0))
            + dot(root.xz, vec2f(0.9, 0.5));
        let ripple = along * sin(t)
            + crosswise * (0.22 * sin(t * 0.7 + 1.9))
            + vec3f(0.0, 0.18 * sin(t * 1.3 + 0.6), 0.0);
        world += ripple * (bend * material.rustle * push);
    }
    // The world offset in the mesh's own space: each axis over its squared length undoes the
    // copy's turn and scale.
    return vec3f(dot(ax, world) / dot(ax, ax), dot(ay, world) / dot(ay, ay), dot(az, world) / dot(az, az));
}

/// The bark's picture at a place on the wood, laid from three sides so that no fork stretches it, with
/// its streaks upright. 'side' holds the share of each side, and 'dx' and 'dy' how the place changes
/// across the screen.
fn bark_picture(p: vec3f, side: vec3f, dx: vec3f, dy: vec3f) -> vec4f {
    let x = textureSampleGrad(barkMap, barkMapSampler, p.zy / BARK_TILE, dx.zy / BARK_TILE, dy.zy / BARK_TILE);
    let y = textureSampleGrad(barkMap, barkMapSampler, p.xz / BARK_TILE + 0.37, dx.xz / BARK_TILE, dy.xz / BARK_TILE);
    let z = textureSampleGrad(barkMap, barkMapSampler, p.xy / BARK_TILE + 0.71, dx.xy / BARK_TILE, dy.xy / BARK_TILE);
    return x * side.x + y * side.y + z * side.z;
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let texel = textureSample(colorMap, colorMapSampler, input.uv);
    s.baseColor = texel.rgb * s.baseColor;
    // A mesh made without tangents takes its frame from how the position and the texture
    // coordinates change across the screen. The samples and the derivatives run outside the
    // branches, in uniform control flow; a material without the maps reads a white texel.
    let bent = textureSample(normalMap, normalMapSampler, input.uv).xyz * 2.0 - 1.0;
    let orm = textureSample(ormMap, ormMapSampler, input.uv).rgb;
    let dp1 = dpdx(input.relativePosition);
    let dp2 = dpdy(input.relativePosition);
    let duv1 = dpdx(input.uv);
    let duv2 = dpdy(input.uv);
    // A cut-out's alpha is the map's own filtered alpha. Where alpha to coverage runs, the centered
    // fade keeps the share of each pixel that the mip's mean covers, and a far card is baked for the
    // same map level, so the hand-over shows the same crown. A preset without it cuts each pixel
    // whole, so its distant crowns thin.
    if (material.cutout > 0.5) {
        let texels = vec2f(textureDimensions(colorMap, 0));
        let across = duv1 * texels;
        let down = duv2 * texels;
        let level = 0.5 * log2(max(max(dot(across, across), dot(down, down)), 1.0));
        // Leaves finer than a pixel average to an alpha under the cutoff, which would erase them.
        // The alpha grows with the map's level instead, so far off they close into ragged tufts.
        let grown = 1.0 + material.thicken * clamp(level - SHARP_LEVEL, 0.0, GROWING_LEVELS);
        s.alpha = min(texel.a * grown, 1.0);
#ifndef ALPHA_MASK
        // A build that cuts by the alpha drops the pixel itself. Some phones refuse a shader of
        // fading leaves with a second drop.
        if (material.cutout > 1.5 && s.alpha < SOLID_ALPHA) {
            discard;
        }
#endif
#ifdef CASTER
        // A shadow map keeps or drops each texel whole. The map's smallest levels average the
        // leaves with the gaps around them, to an alpha under the cutoff everywhere, so a coarse
        // cascade that cut by them would drop the whole crown. The caster reads no level smaller
        // than one whose leaves still stand apart, so every cascade keeps the leaves' true share.
        let coarsest = max(log2(min(texels.x, texels.y) / CASTER_LEVEL_TEXELS), 0.0);
        s.alpha = min(textureSampleLevel(colorMap, colorMapSampler, input.uv, min(level, coarsest)).a * grown, 1.0);
#endif
    }
    if (material.normalMapOn > 0.5) {
        let n = s.normal;
        let mapped = map_normal(n, bent, map_frame(n, input.frontFacing, dp1, dp2, duv1, duv2));
        s.normal = mapped;
        s.diffuseNormal = mapped;
        s.ambientNormal = mapped;
    }
    // Bark close by, from a picture of its own. The thin tips, which the wind moves the most, keep the
    // color map alone. The relief's slope comes from how its height changes across the screen, outside
    // the branch.
    let near = length(input.relativePosition);
    let barked = material.grain
        * (1.0 - smoothstep(BARK_FADE.x, BARK_FADE.y, near))
        * (1.0 - smoothstep(BARK_TIPS.x, BARK_TIPS.y, input.uv1.x));
    var height = 0.0;
    if (barked > 0.0) {
        var side = input.normal * input.normal;
        side *= side;
        side /= side.x + side.y + side.z;
        let picture = bark_picture(input.worldPosition, side, dp1, dp2);
        // The picture over its own average, so the wood keeps its color and takes the picture's marks.
        let average = textureSampleLevel(barkMap, barkMapSampler, vec2f(0.5), 16.0).rgb;
        let marks = max(mix(vec3f(1.0), picture.rgb / average, BARK_CONTRAST), vec3f(0.2));
        let gray = dot(s.baseColor, vec3f(0.2126, 0.7152, 0.0722));
        let bark = mix(s.baseColor, gray * vec3f(1.12, 1.0, 0.86), 0.55) * marks;
        s.baseColor = mix(s.baseColor, bark, barked);
        s.roughness = mix(s.roughness, 0.95, barked);
        // Where one texel covers several pixels, the height changes in steps, so the relief fades out.
        let texels = max(length(dp1), length(dp2)) * f32(textureDimensions(barkMap).x) / BARK_TILE.x;
        height = BARK_DEPTH * (picture.a + 0.25 * marks.g) * smoothstep(0.4, 1.0, texels);
    }
    let rise = vec2f(dpdx(height), dpdy(height));
    if (barked > 0.0) {
        let n = s.normal;
        let across = cross(dp2, n);
        let area = dot(dp1, across);
        let slope = (across * rise.x + cross(n, dp1) * rise.y) * (sign(area) * barked);
        let rough = normalize(n * max(abs(area), 1e-12) - slope);
        s.normal = rough;
        s.diffuseNormal = rough;
        s.ambientNormal = rough;
    }
    if (material.ormMapOn > 0.5) {
        s.occlusion *= orm.r;
        s.roughness *= orm.g;
        s.metalness *= orm.b;
    }
#ifdef TRANSLUCENCY
    // The leaf's own light and dark parts show in the light that comes through it, as veins do.
    let thin = dot(texel.rgb, vec3f(0.2126, 0.7152, 0.0722));
    s.diffuseTransmission *= 0.55 + 0.45 * smoothstep(0.02, 0.35, thin);
#endif
    return s;
}
`;

/** One plant material's settings. */
export interface SwayMaterialOptions {
	/** A tangent-space normal map in linear color, read at the first texture coordinates. */
	readonly normalMap?: Texture;
	/** An occlusion, roughness and metalness map in linear color, which scales the three in turn. */
	readonly ormMap?: Texture;
	/**
	 * The color map, times the vertex colors and a batch's row colors. The map carries the plant's
	 * own color, so keep the row colors near white: a dark tint on a dark map leaves only the
	 * specular light. Without a map, the vertex and row colors alone color the surface.
	 */
	readonly map?: Texture;
	/** True cuts the surface, and its shadow, where the map's alpha is under one half. */
	readonly cutout?: boolean;
	/**
	 * True draws a cut-out part blended, with no depth write, instead of testing its alpha at the
	 * cutoff. A small plant's cards cover few pixels, where a mask's cut edge flickers as the
	 * camera moves across it; the blend fades each pixel by the alpha that its map's mip level
	 * filters there, so the crown holds steady. A blended part draws every card at every distance,
	 * and none of its cards thins. Its cards cast a solid card where its batch casts shadows, since
	 * a shadow map holds one depth for each pixel; give a blended part's batch no shadows.
	 *
	 * `'depth'` blends the leaf's soft edge too, but writes the depth where the leaf is solid enough
	 * and leaves out the rest. Choose it in a scene with lit fog, which reads the depth: leaves with
	 * no depth take the haze of whatever stands behind them. Its shadow keeps the leaves' shape.
	 */
	readonly blended?: boolean | 'depth';
	/**
	 * Where each vertex's weight comes from: its height over `height` in the mesh's own units, or
	 * the second texture coordinates, whose u is the weight from 0 at the root to 1 at the tips and
	 * whose v is the branch's phase as a share of a turn.
	 */
	readonly weight?: 'height' | 'uv1';
	/** The height in the mesh's own units at which a plant read by its height bends in full. */
	readonly height?: number;
	/** How far a vertex of full weight moves for each meter a second of wind, in meters. */
	readonly sway: number;
	/** The power of the weight: 2 keeps a trunk stiff and bends its crown, about 1.3 bends a stem. */
	readonly stiffness?: number;
	/** How far a vertex of full weight flutters for each meter a second of wind, in meters. */
	readonly rustle?: number;
	/**
	 * True scales the sway and the rustle by each copy's own size, so a large tree bends farther
	 * than a small one of the same kind. Name `sizeBase` for a mesh whose one unit is not a meter at
	 * its reference size, such as a model whose stored positions are quantized.
	 */
	readonly perSize?: boolean;
	/**
	 * The world height that one unit of the mesh spans at its reference size, which `perSize`
	 * divides each copy's height scale by. The default is 1, for a mesh one unit high that copies
	 * scale directly.
	 */
	readonly sizeBase?: number;
	/**
	 * The plant's own swing after a long gust, in hertz: about 0.4 for a tall tree, 1 for a shrub
	 * and 1.5 for a fern. 0 follows the air with no swing. The default is 0.45.
	 */
	readonly spring?: number;
	/**
	 * How much a cut-out part's alpha grows with each level of its map past the sharp ones. Needles
	 * and other leaves finer than a pixel average away with distance; about 0.5 keeps their cover,
	 * so far off they close into ragged tufts. The default is 0, which keeps the map's own alpha.
	 */
	readonly thicken?: number;
	/**
	 * A tiled picture of bark in color, with its height in alpha, which shows on the wood close to the
	 * camera, where its color map has no more to give. The wood keeps its own color. The material lays
	 * the picture by the place in the world, so it needs no texture coordinates.
	 */
	readonly bark?: Texture;
	/** False draws a mesh without vertex colors. */
	readonly vertexColors?: boolean;
	/** The surface's roughness, which an occlusion map's green channel scales. */
	readonly roughness?: number;
	/**
	 * The light that passes through the leaves from behind: its share of the light that meets them,
	 * from 0 to 1, and its linear color. Left out, the leaves are solid and the material pays nothing
	 * for it.
	 */
	readonly translucency?: {
		readonly share: number;
		readonly color: readonly [number, number, number];
	};
}

/** The materials that sway in one wind field, and the frame step that keeps them current. */
export interface Sway {
	/** Makes a material whose vertices bend in the field. */
	material(options: SwayMaterialOptions): Material;
	/** Gives every material the field's newest layer. Call it once a frame, after the wind steps. */
	update(): void;
}

/**
 * Plant materials that read one wind field.
 *
 * @param ctx The sketch.
 * @param options The wind, and the distance from the camera out to which the plants sway.
 * @returns The maker of materials and their frame step.
 */
export function createSway(
	ctx: SketchContext,
	options: { readonly wind: Wind; readonly swayDistance?: number },
): Sway {
	const { materials, textures } = ctx;
	const { wind, swayDistance = SWAY_DISTANCE } = options;
	/** The field's settings as the texture holds them, so a change costs one upload. */
	const held = new Float32Array(AIR_SETTINGS_TEXELS * 4);
	writeAirSettings(wind.field.air, held);
	const airSettings = textures.fromData({
		width: AIR_SETTINGS_TEXELS,
		height: 1,
		format: 'rgba16float',
		data: held,
	});
	let white: Texture | undefined;
	const make = (settings: SwayMaterialOptions, windTexture: Texture) => {
		white ??= textures.fromData({ width: 1, height: 1, data: new Uint8Array(4).fill(255) });
		return materials.shader({
			wgsl: swayShader,
			roughness: settings.roughness ?? 0.85,
			vertexColors: settings.vertexColors ?? true,
			doubleSided: true,
			...(settings.cutout &&
				(settings.blended
					? {
							alphaMode: 'blend' as const,
							depthWrite: settings.blended === 'depth',
							forceSinglePass: true,
						}
					: { alphaMode: 'mask' as const, alphaCutoff: 0.5 })),
			...(settings.translucency && {
				diffuseTransmission: settings.translucency.share,
				diffuseTransmissionColor: settings.translucency.color,
			}),
			swayDistance,
			// Only the blended leaves that write depth reach the WGSL's discard.
			discards: settings.blended === 'depth',
			textures: {
				colorMap: settings.map ?? white,
				normalMap: settings.normalMap ?? white,
				ormMap: settings.ormMap ?? white,
				barkMap: settings.bark ?? white,
				wind: windTexture,
				airSettings,
			},
			uniforms: {
				windOrigin: wind.field.origin,
				windBox: wind.field.size,
				windStrength: 1,
				windLayer: 0,
				height: settings.height ?? 1,
				swayDistance,
				sway: settings.sway,
				stiffness: settings.stiffness ?? 2,
				rustle: settings.rustle ?? 0,
				weightFromUv1: settings.weight === 'uv1' ? 1 : 0,
				perSize: settings.perSize ? 1 : 0,
				sizeBase: settings.sizeBase ?? 1,
				cutout: settings.cutout ? (settings.blended === 'depth' ? 2 : 1) : 0,
				normalMapOn: settings.normalMap ? 1 : 0,
				ormMapOn: settings.ormMap ? 1 : 0,
				spring: settings.spring ?? SPRING,
				thicken: settings.thicken ?? 0,
				grain: settings.bark ? 1 : 0,
				oneWind: 0,
				oneWindX: 0,
				oneWindZ: 0,
			},
		});
	};
	/** The materials, each with the field's texture that it reads. */
	const made: {
		material: ReturnType<typeof make>;
		settings: SwayMaterialOptions;
		windTexture: Texture;
	}[] = [];
	const pace: [number, number] = [0, 0];
	/** The one wind of the lowest quality tier, read above the air that the ground slows. */
	const air: [number, number, number] = [0, 0, 0];
	return {
		material(settings) {
			const windTexture = wind.field.texture;
			const material = make(settings, windTexture);
			made.push({ material, settings, windTexture });
			return material;
		},
		update() {
			const one = ctx.quality.governor.lowest;
			// The field's own wind stands at its full height too, so the plants lean as far in the tier.
			if (one) wind.sample(0, FULL_HEIGHT, 0, air);
			const windTexture = wind.field.texture;
			for (const plant of made) {
				const { material, settings } = plant;
				// A preset change may make the field's grid again, with a new texture, or keep no grid.
				if (plant.windTexture !== windTexture) {
					plant.windTexture = windTexture;
					material.setMaps({ wind: windTexture });
					material.setUniform('windBox', wind.field.size);
				}
				material.setUniform('windLayer', windTexture.layer);
				material.setUniform('windOrigin', wind.field.origin);
				material.setUniform('oneWind', one ? 1 : 0);
				if (one) {
					material.setUniform('oneWindX', air[0]);
					material.setUniform('oneWindZ', air[2]);
				}
				// The far shadow maps keep their turns while the plants' shadows move by less than
				// their texels, so the engine gets the most that a tip may move in a second now.
				wind.field.pace(settings.spring ?? SPRING, DAMPING, pace);
				const tips = tipSpeed(settings, pace);
				if (settings.perSize) material.setSwaySpeed(0, tips / Math.abs(settings.sizeBase ?? 1));
				else material.setSwaySpeed(tips);
			}
			// The base wind, the long gusts and a sent gust reach the plants through the settings. The
			// texels go up when any of them changes, not once a frame.
			if (writeAirSettings(wind.field.air, held)) airSettings.update(held);
		},
	};
}

/** A plant's own swing after a long gust, in hertz, unless its settings name one. */
const SPRING = 0.45;
/** The strongest wind that bends a plant further, in meters a second, as the shader has it. */
const TOP_SPEED = 14;
/** The share of the damping that would stop a plant's swing at once, as the shader has it. */
const DAMPING = 0.2;
/** The most that a plant's own slow sway changes its lean in a second, as a share of the lean. */
const FLUTTER = 0.34;
/** The most that a leaf's ripple moves it in a second, in shares of its reach. */
const RIPPLE = 8.4;

/**
 * The most that a tip moves in a second, in meters, for a copy at its reference size, in air whose
 * top speed and fastest change `pace` holds: the lean follows the air, the plant's own sway swings
 * about that lean, and the leaves ripple about both.
 */
export function tipSpeed(
	settings: Pick<SwayMaterialOptions, 'sway' | 'rustle'>,
	pace: readonly [number, number],
): number {
	const speed = Math.min(pace[0], TOP_SPEED);
	const change = pace[1];
	return (
		settings.sway * (change + FLUTTER * speed) +
		(settings.rustle ?? 0) * (RIPPLE * speed + 1.05 * change)
	);
}

/**
 * The texels of the field's settings: the base wind, the gust, the swirl, the sent gust and the
 * long gusts.
 */
const AIR_SETTINGS_TEXELS = 5;

/**
 * Writes one of the field's vectors into texel `k` of `out`, and answers whether it changed. The
 * texture holds the numbers as 32-bit floats at most, so the check compares at that precision, or
 * a value that the texture rounds would look changed in every frame.
 */
function writeTexel(v: ArrayLike<number>, out: Float32Array, k: number): boolean {
	let changed = false;
	for (let c = 0; c < 4; c++) {
		const n = Math.fround((v[c] ?? 0) as number);
		if (out[k * 4 + c] !== n) {
			out[k * 4 + c] = n;
			changed = true;
		}
	}
	return changed;
}

/**
 * The steps, in seconds, that split the time at which a gust was sent. The texture's half floats
 * hold both the whole steps and the rest of the wind add-on's times exactly, for hours.
 */
const SENT_STEP = 32;
/** The swirl and the sent gust as the texture takes them, kept so that a frame allocates nothing. */
const swirlTexel = new Float64Array(4);
const sentTexel = new Float64Array(4);

/**
 * Writes the field's settings into `out`, and answers whether any of them changed. The sent gust's
 * texel holds the time it was sent in whole steps, and the swirl's last number, which the field
 * leaves free, holds the rest.
 */
function writeAirSettings(air: Wind['field']['air'], out: Float32Array): boolean {
	// Each write runs, so a change to an early vector does not leave a later one behind.
	const base = writeTexel(air.base, out, 0);
	const gust = writeTexel(air.gust, out, 1);
	for (let c = 0; c < 3; c++) {
		swirlTexel[c] = air.swirl[c] ?? 0;
		sentTexel[c] = air.sent[c] ?? 0;
	}
	const sentAt = air.sent[3] ?? 0;
	sentTexel[3] = Math.round(sentAt / SENT_STEP) * SENT_STEP;
	swirlTexel[3] = sentAt - (sentTexel[3] as number);
	const swirl = writeTexel(swirlTexel, out, 2);
	const sent = writeTexel(sentTexel, out, 3);
	const surge = writeTexel(air.surge, out, 4);
	return base || gust || swirl || sent || surge;
}
