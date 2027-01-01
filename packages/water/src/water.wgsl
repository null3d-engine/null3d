// The water's surface: long waves that the current carries, finer ripples in the normal, a mirror of
// the banks and the sky, caustics on the bed, foam where the water breaks, and a shore that fades
// where the bed rises to meet the surface. The scene's own depth behind each pixel gives the water
// its depth, so a shore ends softly against the bed instead of on the mesh's edge. The same surface
// draws from below, where it shows the world above through a window overhead and turns the light
// back past that window's edge. Where two bodies' meshes overlap, the junction map names the one
// that draws each point, and both meshes mix the river's waves into still water's alike. Rain, when
// a page turns it on, rings the surface where its drops land.
#import null3d::color::{luminance}
#import null3d::noise::{lattice, to_unit, value2, value3}
#import null3d::reflection::{reflection_uv}

struct Uniforms {
    // The world point and the size in meters that the state grid covers, or a size of zero when the
    // surface has none. The grid's texel size comes from its texture's dimensions.
    stateBox: vec4f,
    // The light that the ripples focus on the bed, a linear color whose brightness is its strength.
    caustics: vec3f,
    // The wind field's texture layer in the low 8 bits, then 1 for a foam map that marks white
    // water, then 1 for a bed that the shapes describe, then the state grid's texture layer in the
    // next 8 bits, then 1 for a surface that has a wind field, whether or not its grid has width.
    flags: f32,
    // The rate for each meter at which the water takes each color out of the light.
    absorption: vec3f,
    // How tall the ripples stand, as a factor of their base height.
    ripple: f32,
    // The height of the long waves and of the wind's lift, as a factor of their base height.
    waveAmplitude: f32,
    // Two halves: the meters of the gap to the bed over which the water fades to nothing at a shore
    // in the low one, and the wind field's box across the ground in meters, 0 without a field, in
    // the high one.
    softBox: f32,
    // Two halves: the share of the water's color that reads the whole way the view runs through it
    // in the low one, and how much of the water a full fleck of foam or white water covers in the
    // high one.
    viewFoam: f32,
    // The slope that a gust raises in a short ripple of its own and the rain amount, packed as
    // whole numbers: the ripple in 1/1024ths in the low 12 bits, the rain in 1/2048ths above them.
    windRain: f32,
    // The world point and the size in meters that the foam map covers.
    foamOrigin: vec2f,
    foamSize: vec2f,
    // The world point and the size in meters that the junction map covers, and no size without one.
    junctionOrigin: vec2f,
    junctionSize: vec2f,
    // The world point of the wind field's near corner, x and z.
    windOrigin: vec2f,
}

// The packed flags, the halves of `softBox` and `viewFoam`, and the whole numbers of `windRain`
// stay in the 26 numbers that this material's row has beside its six textures.
/// The packed uniform flags.
fn packed_flags() -> i32 {
    return i32(floor(material.flags + 0.5));
}

/// The layer of the wind field's texture that holds the newest state.
fn wind_layer() -> i32 {
    return packed_flags() & 255;
}

/// 1 when the surface has a wind field, whether or not the field keeps a grid, and 0 otherwise.
fn wind_field() -> f32 {
    return select(0.0, 1.0, ((packed_flags() >> 18) & 1) == 1);
}

/// 1 when the foam map's other values turn the flecks into white water, and 0 when not.
fn foam_solid() -> f32 {
    return select(0.0, 1.0, ((packed_flags() >> 8) & 1) == 1);
}

/// 1 when the bed comes from the shapes' own depth, in each vertex's color, and 0 when it comes
/// from the copy of the scene's depth behind the pixel.
fn bed_from_shape() -> f32 {
    return select(0.0, 1.0, ((packed_flags() >> 9) & 1) == 1);
}

/// The layer of the state grid's texture that holds the state that its last run wrote.
fn state_layer() -> i32 {
    return (packed_flags() >> 10) & 255;
}

/// The slope that a gust raises in a short ripple of its own, or 0 for water that shows none.
fn wind_ripple() -> f32 {
    let rain = floor(material.windRain / 4096.0);
    return (material.windRain - 4096.0 * rain) / 1024.0;
}

/// How hard rain falls on the surface, from 0 for none to 1 for a downpour.
fn rain_amount() -> f32 {
    return floor(material.windRain / 4096.0) / 2048.0;
}

/// The meters of the gap to the bed over which the water fades to nothing at a shore.
fn shore_softness() -> f32 {
    return unpack2x16float(bitcast<u32>(material.softBox)).x;
}

/// The wind field's box across the ground in meters, and 0 without a field.
fn wind_box() -> f32 {
    return unpack2x16float(bitcast<u32>(material.softBox)).y;
}

/// The share of the water's color that reads the whole way the view runs through it, not its depth.
fn view_path() -> f32 {
    return unpack2x16float(bitcast<u32>(material.viewFoam)).x;
}

/// How much of the water a full fleck of foam or white water covers, from 0 to 1.
fn foam_opacity() -> f32 {
    return unpack2x16float(bitcast<u32>(material.viewFoam)).y;
}

// The mirrored view of the scene above the water, which the reflection pass draws.
var mirror: texture_2d<f32>;
// How near each point lies to something that breaks the surface, in its red channel, and how far the
// foam there is white water: in green for any water, and in blue for water that a current moves.
var foamMap: texture_2d<f32>;
// Where two bodies meet: the body that draws each texel, counted from 1, or 0 where each mesh draws
// its part, in red; the share of the river's waves in green; and 0 in alpha, which a texture still
// on its way to the GPU reads as 1.
var junctionMap: texture_2d<f32>;
// The wind add-on's field, and its steady settings, for a surface that reads the air. A page gives
// a plain texture and its box, so the water takes no dependency on the wind add-on.
var wind: texture_2d_array<f32>;
var airSettings: texture_2d<f32>;
// The state grid: height, velocity, foam thickness and foam age. It keeps two states, so its layer
// holds the one that the last run wrote.
var surfaceState: texture_2d_array<f32>;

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

/// The seconds over which a pattern rides the current before it fades into a fresh copy.
const CARRY_CYCLE: f32 = 2.0;

/// Two copies of a pattern that the current carries, half a cycle apart: in x and y the seconds that
/// each has ridden the current, and in z and w their weights, each nothing at the moment its copy
/// starts afresh. A pattern that slid by the current times the clock would stretch further every
/// second wherever the current changes from point to point, into even lines across the view. A copy
/// that rides for one cycle at most cannot.
fn carried(t: f32) -> vec4f {
    let first = fract(t / CARRY_CYCLE);
    let second = fract(t / CARRY_CYCLE + 0.5);
    let weight = 1.0 - abs(2.0 * first - 1.0);
    return vec4f(first * CARRY_CYCLE, second * CARRY_CYCLE, weight, 1.0 - weight);
}

/// A number from 0 to 1 that changes each time a copy starts afresh: `which` is 0 for the first copy
/// and 0.5 for the second. A fresh copy starts somewhere new, so the pattern never loops.
fn cycle_seed(t: f32, which: f32) -> f32 {
    return fract(floor(t / CARRY_CYCLE + which) * 0.618034 + which);
}

/// The net of caustic ridges at a place `q` in the pattern's own units. `ridge` sets how thin they
/// are: 14 draws ridges about 7 mm wide, and a lower power broadens them.
fn caustic_net(q: vec2f, t: f32, ridge: f32) -> f32 {
    let a = sin(q.x * 3.1 + t * 1.3 + sin(q.y * 2.3 - t));
    let b = sin(q.y * 3.7 - t * 1.1 + sin(q.x * 1.9 + t * 0.7));
    let c = sin((q.x + q.y) * 2.6 + t * 0.9 + sin(q.x * 1.3 - q.y * 0.7));
    let v = (a + b + c) / 3.0;
    return pow(1.0 - abs(v), ridge);
}

/// Caustics: bright ridges where the ripples focus the light, which drift with the current in two
/// copies that take turns.
fn caustics(p: vec2f, t: f32, current: vec2f, ridge: f32) -> f32 {
    let copies = carried(t);
    let q = p * 4.6;
    let first = caustic_net(q - current * (copies.x * 4.0) + vec2f(cycle_seed(t, 0.0) * 37.0, 0.0), t, ridge);
    let second = caustic_net(q - current * (copies.y * 4.0) + vec2f(0.0, cycle_seed(t, 0.5) * 41.0), t, ridge);
    // Patches of brighter and fainter light keep the net from looking even.
    return (first * copies.z + second * copies.w) * (0.35 + 0.65 * value2(p * 0.8 + vec2f(t * 0.1, 0.0)));
}

/// The width of one cell of the rain's rings in meters, the rings that one cell shows a second, and
/// how far a ring tilts the surface. The weather add-on's wet surface takes the same values.
const RING_CELL: f32 = 0.9;
const RING_RATE: f32 = 0.8;
const RING_TILT: f32 = 0.32;

/// The slopes of the rings that raindrops make where they land, as the weather add-on's wet surface
/// draws them: one drop at a time in each cell, its place and its moment from the cell's hash and
/// its cycle, and a ring that grows and fades over the cycle. Two grids, half a cell apart, keep the
/// rings from lining up. A lighter rain leaves more of the cells dry. The rings drift with the
/// current, and give way where a pixel covers more than a ring's line, so far water does not shimmer.
fn rain_rings(p: vec2f, t: f32, flow: vec2f, rain: f32, footprint: f32) -> vec2f {
    var tilt = vec2f(0.0);
    let carried = (p - flow * t) / RING_CELL;
    for (var k = 0u; k < 2u; k++) {
        let grid = carried + vec2f(0.5, 0.5) * f32(k);
        let cell = floor(grid) + vec2f(97.0, 0.0) * f32(k);
        let clock = t * RING_RATE + value2(cell + 3.0) + 0.5 * f32(k);
        let phase = fract(clock);
        let drop = cell + vec2f(13.0, 7.0) * floor(clock);
        let falls = step(value2(drop + 41.0), rain);
        let jitter = (vec2f(value2(drop), value2(drop + 17.0)) - 0.5) * 0.35;
        let at = fract(grid) - 0.5 - jitter;
        let d = (length(at) - phase * 0.42) / 0.07;
        let ring = exp(-d * d) * (1.0 - phase) * falls;
        tilt += normalize(at + vec2f(1e-4, 1e-4)) * ring;
    }
    let resolved = 1.0 - smoothstep(0.05, 0.16, footprint);
    return tilt * RING_TILT * resolved;
}

/// The way of the sun's light under the water, as a unit vector: bent at the surface, and straight down
/// where the sun stands at the horizon or under it.
fn ray_of_sun() -> vec3f {
    let sun = engine_frame.sun_direction.xyz;
    let down = vec3f(0.0, -1.0, 0.0);
    return select(down, refract(sun, -down, INTO_WATER), sun.y < -0.05);
}

/// How much of the sun's light a part of the bed takes under the water, from 0 where the ray grazes it
/// to 1 where it takes as much as level ground. `bed` is its place from the camera, with its change
/// from pixel to pixel, which gives the way that it faces.
fn faces_sun(bed: vec3f, across: vec3f, down: vec3f, ray: vec3f) -> f32 {
    let side = cross(across, down);
    let normal = side * (-sign(dot(side, bed)) / max(length(side), 1e-12));
    return saturate(dot(normal, ray) / ray.y);
}

/// The shorter of the two steps from a point of the bed to its neighbors on either side, which stays on
/// the point's own surface where the depth jumps on the other side.
fn bed_step(bed: vec3f, before: vec3f, after: vec3f) -> vec3f {
    let back = bed - before;
    let on = after - bed;
    return select(on, back, dot(back, back) < dot(on, on));
}

/// The mean brightness of the caustics over a wide area, at any ridge once it is evened: the ridges'
/// mean, 0.114 at a power of 14, times the mean of the patches that brighten and dim them.
const CAUSTIC_MEAN: f32 = 0.077;

/// The share of its marks that white water keeps in the slowest stream, and grows from as the current
/// runs.
const FOAM_CALM: f32 = 0.5;
/// The speed of the current, in meters a second, from which its white water keeps its whole marks.
const FOAM_FULL: f32 = 0.5;
/// How far a current's sideways push spreads the foam's border, from one side to the other, in meters.
const FOAM_SWAY: f32 = 0.24;
/// The speeds of the current, in meters a second, between which a stone starts to break it into white
/// water by itself.
const FOAM_RUNS: vec2f = vec2f(0.0, 0.05);
/// How far the strands of white water stand over the surface, in meters.
const WHITE_HEIGHT: f32 = 0.06;
/// The bubbles of white water close to the camera, to the meter: the wide holes of its lace, the
/// bubbles in the lace's walls, and the finest.
const BUBBLES: vec3f = vec3f(18.0, 60.0, 130.0);
/// How far to each side the map is read for the side of a stone that a point lies on, in meters.
const FOAM_REACH: f32 = 0.2;
/// How many times longer than wide a hole is in slow water and in fast water.
const HOLE_DRAWN: vec2f = vec2f(1.2, 2.4);
/// How far the lumps of thick foam stand over the water, and the walls of each size of bubble, in
/// meters.
const FOAM_HEIGHT: vec4f = vec4f(0.05, 0.004, 0.0015, 0.0005);
/// The colors of white water close to the camera: its thin edge, its middle, and the water beside it
/// that the finest bubbles cloud.
const FOAM_THIN: vec3f = vec3f(0.36, 0.48, 0.54);
const FOAM_THICK: vec3f = vec3f(0.78, 0.8, 0.8);
const FOAM_MILK: vec3f = vec3f(0.24, 0.5, 0.41);
/// How much clear water lies between the patches of foam close to the camera, so that they cover the
/// same share of the water as the strands far off: the map's value at which about half of the water is
/// foam, where the map marks little white water and where it marks much, and how far that value falls
/// for each meter that a pixel covers. The foam's softer edges at a distance would take from its share.
const FOAM_CLEAR: vec3f = vec3f(0.92, 0.36, 8.0);
/// The meters under a pixel past which the foam's share needs no more help.
const FOAM_CLEAR_FAR: f32 = 0.02;
/// How much the thickness of the near foam changes over a meter at its steep places. The foam's edge is
/// at least as wide as that change over one pixel.
const FOAM_STEEP: f32 = 20.0;
/// How many patches of foam lie side by side in a meter, and how long the current draws each.
const PATCHES: f32 = 1.5;
const PATCH_LENGTH: f32 = 2.2;
/// How fast the patches change their places on their own, in meters a second.
const PATCH_DRIFT: f32 = 0.02;
/// How far downstream of a patch the water stays milky, in meters.
const PATCH_WAKE: f32 = 0.45;
/// The depth of water that light passes in milky water, whatever lies below it, in meters.
const MILK_DEPTH: f32 = 0.25;

/// The foam's clumps for each meter, the same along the current and across it.
const FOAM_CELLS: f32 = 6.0;

/// Two octaves of the foam's clumps at a point, from 0 to 1, drawn out into streaks along `along`,
/// the current's direction (or nothing in still water). `footprint` is the meters that one pixel
/// covers there. Where a pixel covers more than a clump, an octave gives way to its mean, so the
/// foam never breaks into a grid of dots far off.
fn foam_clumps(q: vec2f, along: vec2f, footprint: f32) -> f32 {
    // Each octave turns its grid a different way, and the coarse one bends the fine one, so no clump
    // lines up with the world's axes.
    let turn = mat2x2f(0.866, 0.5, -0.5, 0.866);
    let a = turn * q * FOAM_CELLS;
    let bend = vec2f(value2(a * 0.5 + vec2f(3.3, 1.7)), value2(a * 0.5 + vec2f(9.1, 5.2))) - vec2f(0.5);
    let b = mat2x2f(0.766, -0.643, 0.643, 0.766) * q * FOAM_CELLS * 2.3 + bend * 1.5 + vec2f(7.0, 3.1);
    // The coarse clumps are smeared a third of a meter downstream, so foam lies in streaks behind
    // what breaks the water rather than in round blotches of one size.
    let step = turn * along * (FOAM_CELLS * 0.17);
    let streak = (value2(a) + value2(a - step) + value2(a - step * 2.0)) / 3.0;
    let coarse = 0.5 + (streak - 0.5) * 1.45;
    let near = 1.0 - smoothstep(0.5, 1.1, footprint * FOAM_CELLS);
    let fine = 1.0 - smoothstep(0.5, 1.1, footprint * FOAM_CELLS * 2.3);
    return 0.65 * mix(0.5, coarse, near) + 0.35 * mix(0.5, value2(b), fine);
}

/// The flecks that break the foam around the stones, which the current carries downstream in two
/// copies that take turns, so the pattern moves with the water without ever stretching where the
/// current changes.
fn foam_flecks(p: vec2f, flow: vec2f, t: f32, footprint: f32) -> f32 {
    let copies = carried(t);
    let along = select(vec2f(0.0), normalize(flow), length(flow) > 1e-4);
    let a = foam_clumps(p - flow * copies.x + vec2f(cycle_seed(t, 0.0) * 37.0, 0.0), along, footprint);
    let b = foam_clumps(p - flow * copies.y + vec2f(0.0, cycle_seed(t, 0.5) * 41.0 + 11.0), along, footprint);
    let wa = copies.z;
    let wb = copies.w;
    // Two noises blended halve the spread; this gives it back.
    return clamp(0.5 + (a * wa + b * wb - 0.5) / sqrt(wa * wa + wb * wb), 0.0, 1.0);
}

/// Value noise about 0, from -0.5 to 0.5, in x, and its slope along the two axes in y and z.
fn noise_slope(p: vec2f) -> vec3f {
    let i = vec3i(vec2i(floor(p)), 0);
    let f = fract(p);
    let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    let a = to_unit(lattice(i).x);
    let b = to_unit(lattice(i + vec3i(1, 0, 0)).x);
    let c = to_unit(lattice(i + vec3i(0, 1, 0)).x);
    let d = to_unit(lattice(i + vec3i(1, 1, 0)).x);
    let k = a - b - c + d;
    return vec3f(
        a + (b - a) * u.x + (c - a) * u.y + k * u.x * u.y - 0.5,
        du.x * (b - a + k * u.y),
        du.y * (c - a + k * u.x),
    );
}

/// The strands of white water at a point, from 0 to 1, in x, and their slope along the ground in y
/// and z: one noise read a few times back along the current, so it smears into strands that lie with
/// the water. `cells` counts them for each meter across, and `reach` is the length of the smear in
/// meters.
fn white_strands(q: vec2f, along: vec2f, cells: f32, reach: f32) -> vec3f {
    let step = along * (reach * cells * 0.25);
    let a = q * cells;
    let sum = noise_slope(a) + noise_slope(a - step) + noise_slope(a - step * 2.0) + noise_slope(a - step * 3.0);
    return vec3f(0.5 + 0.5 * sum.x, sum.yz * (0.5 * cells));
}

/// The froth of white water, from 0 in its troughs to 1 on its crests, in x, and its slope along the
/// ground in y and z: broad strands with fine ones over them, which the current carries in two copies
/// that take turns, as it does the flecks. What is finer than a pixel gives way to its mean.
fn white_froth(p: vec2f, flow: vec2f, t: f32, footprint: f32) -> vec3f {
    let copies = carried(t);
    let along = select(vec2f(0.0), normalize(flow), length(flow) > 1e-4);
    let qa = p - flow * copies.x + vec2f(cycle_seed(t, 0.0) * 37.0, 0.0);
    let qb = p - flow * copies.y + vec2f(0.0, cycle_seed(t, 0.5) * 41.0 + 11.0);
    let wide = 1.0 - smoothstep(0.5, 1.1, footprint * 8.0);
    let narrow = 1.0 - smoothstep(0.5, 1.1, footprint * 21.0);
    let broad = white_strands(qa, along, 8.0, 0.5) * copies.z + white_strands(qb, along, 8.0, 0.5) * copies.w;
    let fine = white_strands(qa, along, 21.0, 0.15) * copies.z + white_strands(qb, along, 21.0, 0.15) * copies.w;
    let spread = inverseSqrt(copies.z * copies.z + copies.w * copies.w);
    let mean = vec3f(0.5, 0.0, 0.0);
    let froth = ((broad - mean) * (0.6 * wide) + (fine - mean) * (0.4 * narrow)) * spread;
    return vec3f(clamp(0.5 + froth.x, 0.0, 1.0), froth.yz);
}

/// A slope that eases toward `most` and never passes it, so no part of the foam turns away from the camera.
fn held(slope: vec2f, most: f32) -> vec2f {
    return slope * (most * inverseSqrt(most * most + dot(slope, slope)));
}

/// How far eddies push the strands of white water aside at a point: a slow turn of two sizes, which
/// moves no water together or apart, so the strands curl and never bunch.
fn foam_eddy(p: vec2f, t: f32) -> vec2f {
    let a = noise_slope(p * 1.9 + vec2f(0.0, t * 0.11)).yz;
    let b = noise_slope(p * 4.3 + vec2f(t * 0.17, 5.0)).yz;
    return vec2f(-a.y, a.x) + 0.45 * vec2f(-b.y, b.x);
}

/// The wide patches that foam lies in close to the camera, from 0 to 1, in x, and the same from a
/// little upstream in y. They hang over the bed that breaks the water, so they drift much slower than
/// the current, in two copies that take turns.
fn foam_patches(p: vec2f, flow: vec2f, t: f32) -> vec2f {
    let copies = carried(t * 0.25);
    let along = select(vec2f(0.0), normalize(flow), length(flow) > 1e-4);
    let back = along * PATCH_WAKE;
    // Both copies draw one pattern, each at rest in the middle of its turn. So the eddies hold the
    // patches near their places while the bubbles stream through them, and the amount of white water
    // behind a stone stays about the same.
    let place = p + vec2f(0.0, PATCH_DRIFT * t);
    let qa = place - flow * (copies.x - 0.5 * CARRY_CYCLE);
    let qb = place - flow * (copies.y - 0.5 * CARRY_CYCLE);
    let here = white_strands(qa, along, PATCHES, PATCH_LENGTH).x * copies.z
        + white_strands(qb, along, PATCHES, PATCH_LENGTH).x * copies.w;
    let above = white_strands(qa - back, along, PATCHES, PATCH_LENGTH).x * copies.z
        + white_strands(qb - back, along, PATCHES, PATCH_LENGTH).x * copies.w;
    return vec2f(here, above);
}

/// The wall between bubbles at a point: 0 in the middle of the wall and more toward the middle of a
/// bubble, in x, and the slope of that along the ground in y and z. A bubble is round in still water
/// and an oval along the current in fast water, `drawn` times longer than wide. Each has a place and
/// a size of its own and reaches across the grid that places it, so no grid shows.
fn bubble_wall(q: vec2f, along: vec2f, drawn: f32, salt: i32) -> vec3f {
    let cell = vec2i(floor(q));
    let f = fract(q);
    let across = vec2f(-along.y, along.x);
    let long = sqrt(drawn);
    var first = vec3f(9.0, 0.0, 0.0);
    var second = first;
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            let seed = lattice(vec3i(cell + vec2i(x, y), salt));
            let off = f - vec2f(f32(x), f32(y)) - vec2f(to_unit(seed.x), to_unit(seed.y));
            let few = to_unit(seed.z);
            let size = mix(0.75, 1.9, few * few);
            let way = vec2f(dot(off, along) / long, dot(off, across) * long) * size;
            let far = length(way);
            let outward = (along * (way.x / long) + across * (way.y * long)) * (size / max(far, 1e-3));
            let here = vec3f(far, outward);
            if far < first.x {
                second = first;
                first = here;
            } else if far < second.x {
                second = here;
            }
        }
    }
    return second - first;
}

/// How much of a wall between bubbles a point covers, from 0 to 1 in x, and how fast that falls with
/// `edge`, the wall's distance, in y. `half` is half the wall's width, and `soft` the least width of
/// its edge. A bubble finer than a pixel gives way to the share that its walls cover: `resolved`
/// falls to 0 there.
fn wall_cover(edge: f32, half: f32, soft: f32, resolved: f32) -> vec2f {
    let width = 0.75 * half + 0.05 + soft;
    let x = saturate((half + 0.5 * width - edge) / width);
    let cover = x * x * (3.0 - 2.0 * x);
    return vec2f(mix(smoothstep(0.0, 1.0, half), cover, resolved), -6.0 * x * (1.0 - x) / width * resolved);
}

/// White water's foam close to the camera.
struct NearFoam {
    /// The lumps that thick foam lies in, about 0.
    lump: f32,
    /// The slope of the lumps, for each meter.
    lumpSlope: vec2f,
    /// Fine streaks along the current, about 0.
    streak: f32,
    /// How a thread's width changes along it, about 0.
    uneven: f32,
    /// How far the point lies from the walls between the bubbles of each size.
    walls: vec3f,
    /// The slopes of those distances along the ground, for each meter.
    wideSlope: vec2f,
    smallSlope: vec2f,
    fineSlope: vec2f,
}

/// One copy of the foam at a place that the current has carried. `resolved` tells for each size of
/// bubble from 0 to 1 how well a pixel shows it, and a size that no pixel shows costs nothing.
fn foam_copy(q: vec2f, along: vec2f, drawn: f32, resolved: vec3f) -> NearFoam {
    let broad = noise_slope(q * 5.0 + vec2f(5.1, 2.7));
    let lump = noise_slope(q * 13.0 + vec2f(1.9, 8.3));
    let crumb = noise_slope(q * 36.0 + vec2f(3.1, 9.2)).x;
    let bend = vec2f(lump.x, broad.x);
    var foam: NearFoam;
    foam.lump = broad.x + 0.4 * lump.x;
    foam.lumpSlope = broad.yz * 5.0 + lump.yz * (0.4 * 13.0);
    foam.uneven = crumb;
    foam.streak = (white_strands(q, along, 27.0, 0.3).x - 0.5) * resolved.x;
    if resolved.x > 0.0 {
        let wide = bubble_wall((q + bend * 0.07) * BUBBLES.x, along, drawn, 7);
        foam.walls.x = wide.x;
        foam.wideSlope = wide.yz * BUBBLES.x;
    }
    if resolved.y > 0.0 {
        let small = bubble_wall((q + bend * 0.012 + crumb * 0.008) * BUBBLES.y, along, sqrt(drawn), 19);
        foam.walls.y = small.x;
        foam.smallSlope = small.yz * BUBBLES.y;
    }
    if resolved.z > 0.0 {
        let fine = bubble_wall((q + crumb * 0.004) * BUBBLES.z, along, 1.0, 31);
        foam.walls.z = fine.x;
        foam.fineSlope = fine.yz * BUBBLES.z;
    }
    return foam;
}

/// The foam close to the camera, which the current carries. Two copies take turns, and each place
/// shows one of them, or both for a moment while one dissolves into the other. A copy is at rest in
/// the middle of its turn, so it shows only while the current has hardly stretched it.
fn foam_near(p: vec2f, flow: vec2f, t: f32, resolved: vec3f) -> NearFoam {
    let copies = carried(t);
    let half = 0.5 * CARRY_CYCLE;
    let speed = length(flow);
    let along = select(vec2f(1.0, 0.0), flow / max(speed, 1e-4), speed > 1e-4);
    let drawn = mix(HOLE_DRAWN.x, HOLE_DRAWN.y, smoothstep(0.05, 0.5, speed));
    let turn = smoothstep(0.45, 0.55, copies.z + 0.3 * (value2(p * 9.0) - 0.5));
    var foam: NearFoam;
    if turn > 0.0 {
        let a = foam_copy(p - flow * (copies.x - half) + vec2f(cycle_seed(t, 0.0) * 37.0, 0.0), along, drawn, resolved);
        foam = NearFoam(a.lump * turn, a.lumpSlope * turn, a.streak * turn, a.uneven * turn, a.walls * turn, a.wideSlope * turn, a.smallSlope * turn, a.fineSlope * turn);
    }
    if turn < 1.0 {
        let rest = 1.0 - turn;
        let b = foam_copy(p - flow * (copies.y - half) + vec2f(0.0, cycle_seed(t, 0.5) * 41.0 + 11.0), along, drawn, resolved);
        foam.lump += b.lump * rest;
        foam.lumpSlope += b.lumpSlope * rest;
        foam.streak += b.streak * rest;
        foam.uneven += b.uneven * rest;
        foam.walls += b.walls * rest;
        foam.wideSlope += b.wideSlope * rest;
        foam.smallSlope += b.smallSlope * rest;
        foam.fineSlope += b.fineSlope * rest;
    }
    return foam;
}

/// The cosine of the angle from straight up, under the water, inside which the world above shows:
/// past it the surface turns every ray back down, as total internal reflection does.
const WINDOW: f32 = 0.66;

/// The current at a point: its direction in the first texture coordinate's second vector, and its
/// speed in the first coordinate's x. The mesh carries both.
fn current_of(uv: vec2f, uv1: vec2f) -> vec3f {
    return vec3f(uv1 * 2.0 - vec2f(1.0), uv.x);
}

/// The body that a vertex belongs to, counted from 1, in the whole part of the first texture
/// coordinate's y, and how flat the surface lies there in its fraction, at half scale.
fn body_of(uv: vec2f) -> f32 {
    return floor(uv.y);
}

/// What the junction map holds at a point for the body that `body` names, counted from 1: in x, 1
/// where that body draws the point, and in y the share of the river's waves. Outside the map every
/// body draws with its own waves.
fn junction(p: vec2f, body: f32) -> vec2f {
    let open = vec2f(1.0);
    if material.junctionSize.x <= 0.0 {
        return open;
    }
    let at = (p - material.junctionOrigin) / material.junctionSize;
    if any(at < vec2f(0.0)) || any(at >= vec2f(1.0)) {
        return open;
    }
    let cell = textureLoad(junctionMap, vec2i(at * vec2f(textureDimensions(junctionMap))), 0);
    if cell.a > 0.5 {
        return open;
    }
    let owner = round(cell.r * 255.0);
    let draws = select(0.0, 1.0, owner == 0.0 || owner == body);
    return vec2f(draws, textureSampleLevel(junctionMap, junctionMapSampler, at, 0.0).g);
}

/// The water's height at a point, and its slopes along x and z: long waves, and with `fine` set,
/// shorter ripples beside them. A current carries the whole set downstream: each wave's direction
/// turns into the current's frame, so the crests keep every angle between them and all of them
/// travel with the water, in two copies that take turns, as `carried` gives them. Still water keeps
/// the authored directions and each wave's own speed. A wave's slope fades as the wave grows finer
/// than `footprint`, the meters that one pixel covers, so a slope that a pixel cannot resolve never
/// turns into noise that changes each frame. That lost slope still tilts the mirror, so `w` gives
/// its spread: the root of the summed squares of the slopes that the fade removes.
fn waves(p: vec2f, t: f32, current: vec3f, fine: bool, footprint: f32) -> vec4f {
    // Each wave: its direction, its wave number, and the speed it runs at in still water.
    let list = array<vec4f, 6>(
        vec4f(1.0, 0.15, 2.3, 0.9),
        vec4f(0.8, -0.6, 3.7, 0.7),
        vec4f(0.6, 0.8, 5.9, 0.5),
        vec4f(1.0, -0.25, 11.0, 1.2),
        vec4f(-0.3, 1.0, 17.0, 0.6),
        vec4f(0.9, 0.45, 29.0, 1.6),
    );
    var h = 0.0;
    var slope = vec2f(0.0);
    // The squares of the slopes that the footprint drops, which add across the waves since their
    // crests meet at every angle.
    var lost = 0.0;
    let moving = current.z > 1e-5;
    let copies = carried(t);
    let count = select(3u, 6u, fine);
    for (var k = 0u; k < count; k++) {
        let w = list[k];
        let own = normalize(w.xy);
        // The authored direction turned into the current's frame. A plane wave travels along its
        // own direction, so a turned set whose phases the current carries drifts all downstream.
        let dir = select(own, vec2f(current.x * own.x - current.y * own.y, current.y * own.x + current.x * own.y), moving);
        // The long waves take the surface's height factor, and the fine ripples keep their own.
        let height = select(material.waveAmplitude, 1.0, k >= 3u);
        let amplitude = material.ripple * height * 0.05 / w.z;
        let resolved = 1.0 - smoothstep(0.75, 2.0, w.z * footprint);
        if moving {
            // Carried: the current moves the whole pattern, in two copies that take turns.
            let run = w.z * current.z * dot(current.xy, dir);
            let base = w.z * dot(dir, p);
            let turn = 6.2831853 * f32(k + 1u);
            let first = base - run * copies.x + cycle_seed(t, 0.0) * turn;
            let second = base - run * copies.y + cycle_seed(t, 0.5) * turn;
            h += amplitude * (copies.z * sin(first) + copies.w * sin(second));
            slope += dir * (amplitude * w.z * (copies.z * cos(first) + copies.w * cos(second)) * resolved);
            // Each copy's cosine averages a half of its square, and the two copies' phases differ.
            let faded = amplitude * w.z * (1.0 - resolved);
            lost += faded * faded * (copies.z * copies.z + copies.w * copies.w) * 0.5;
        } else {
            // Still: each wave runs at its own speed.
            let still = w.z * dot(own, p) - w.w * t;
            h += amplitude * sin(still);
            slope += dir * (amplitude * w.z * cos(still) * resolved);
            let faded = amplitude * w.z * (1.0 - resolved);
            lost += faded * faded * 0.5;
        }
    }
    return vec4f(h, slope.x, slope.y, sqrt(lost));
}

/// The waves at a point with a share of the river's waves over still water's. Two meshes that meet
/// carry one current there and read one share, so they give the same surface.
fn shared_waves(p: vec2f, t: f32, current: vec3f, share: f32, fine: bool, footprint: f32) -> vec4f {
    let moving = waves(p, t, current, fine, footprint);
    if share >= 1.0 {
        return moving;
    }
    return mix(waves(p, t, vec3f(0.0), fine, footprint), moving, share);
}

/// The field's settings now, which every reader of the air starts from. The texture holds the time
/// that the gust was sent in two parts, so that half precision keeps it exact, and the second part
/// rides in the swirl's last number.
fn air_reading() -> WindAir {
    let swirl = textureLoad(airSettings, vec2i(2, 0), 0);
    return wind_reading(
        textureLoad(airSettings, vec2i(0, 0), 0),
        textureLoad(airSettings, vec2i(1, 0), 0),
        swirl,
        textureLoad(airSettings, vec2i(3, 0), 0) + vec4f(0.0, 0.0, 0.0, swirl.w),
        textureLoad(airSettings, vec2i(4, 0), 0),
        frame.time,
    );
}

/// The air at a world place, from the field's own reading and box. A surface that asks for a wind
/// ripple turns its short crests by it.
fn air_here(world: vec3f) -> vec4f {
    return wind_sample(
        world,
        material.windOrigin,
        wind_box(),
        wind_layer(),
        air_reading(),
    );
}

/// The state grid at a world point, or zero when the surface has no grid or the point lies outside
/// its box. The grid fades to nothing at its border, so the edge reads as still water.
fn state_sample(p: vec2f) -> vec4f {
    if (material.stateBox.z <= 0.0) { return vec4f(0.0); }
    let uv = (p - material.stateBox.xy) / material.stateBox.zw;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { return vec4f(0.0); }
    return textureSampleLevel(surfaceState, surfaceStateSampler, uv, state_layer(), 0.0);
}

/// The state grid's texel size along x and z, in meters. A grid without one keeps zero.
fn state_cell() -> vec2f {
    if (material.stateBox.z <= 0.0) { return vec2f(0.0); }
    return material.stateBox.zw / vec2f(textureDimensions(surfaceState).xy);
}

fn vertexOffset(input: VertexInput) -> vec3f {
    let current = current_of(input.uv, input.uv1);
    // Where the bodies meet, the surface lies flat, so both meshes lie in one plane there. The river's
    // waves give way to still water's only inside that flat band, so the vertices need no mix.
    let flatness = fract(input.uv.y) * 2.0;
    // The vertex stage has no screen-space derivative to fade by, and a displaced vertex is
    // geometry rather than a pixel, so the fine ripples keep their full detail here.
    var lift = waves(input.position.xz, frame.time, current, false, 0.0).x * (1.0 - flatness);
    if (wind_field() > 0.5) {
        // The steady air over the surface: its speed lifts a long wave, and its direction sets where
        // the crest stands. The page works out the same air, so the height that it reads and the view
        // from under the water follow the surface that is drawn. The grid's own wakes stay out of it.
        let place = (object.worldMatrix * vec4f(input.position, 1.0)).xyz + camera.position;
        let air = wind_steady(air_reading(), vec3f(place.x, WIND_FULL_HEIGHT, place.z));
        let along = dot(air.xz, vec2f(0.919, 0.394));
        lift += material.waveAmplitude * 0.035 * length(air) * sin(dot(input.position.xz, vec2f(0.7, 0.3)) * 0.5 + frame.time * 2.0 + along);
    }
    return vec3f(0.0, lift, 0.0);
}

/// The reflection texture coordinates that one unit of surface slope moves the mirrored image by, as
/// the water's ripples are tuned to bend it.
const MIRROR_SLOPE: f32 = 0.08;

/// The reflection texture coordinates that one unit of slope spread widens the mirror by: a tilt turns
/// the reflected view by twice its angle, which at a 45 degree view moves the mirror by about 2.4 of
/// the target per unit slope, and the gather's radius takes half of that. Every slope that a pixel
/// resolves moves the sample itself, so a ripple bends the image. The slopes that the pixel's
/// footprint drops cannot bend it, but they still tilt the light that reaches the pixel, so the
/// mirrored image arrives over a cone of directions rather than one. A wider gather softens the edge
/// of a reflected bank and gives the sheet the surface's structure; too wide a one smears a
/// reflected branch into ghosts.
const MIRROR_CONE: f32 = 1.2;

/// How far above the gather's local level a diagonal tap may rise before it rolls back. A compact
/// source, such as the sun in a clear sky, stands orders of magnitude above the level; the bright side
/// of a reflected edge stays close to it, so the cone keeps most of its soft edge.
const MIRROR_TAP_REACH: f32 = 4.0;

/// One diagonal tap of the mirror's gather, rolled back toward `level` when it is a compact source
/// far brighter than the taps around it. A tap within the reach passes unchanged, so a reflected edge
/// keeps the cone's softness; a brighter one falls back to the level and cannot paint its own copy at
/// the tap's offset. The tap keeps its own hue at the level's brightness.
fn mirror_tap(color: vec3f, brightness: f32, level: f32) -> vec3f {
    let above = max(brightness - level, 0.0);
    let reach = max(level * MIRROR_TAP_REACH, 1e-4);
    let over = above / reach;
    let capped = level + above / (1.0 + over * over * over);
    let share = select(1.0, capped / brightness, brightness > 1e-6);
    return color * share;
}

/// The share of the way from a pixel to the horizon that a lookup of the mirror may move.
const MIRROR_RISE: f32 = 0.25;

/// The mirror's texels that a lookup at the horizon moves away from it, and the texels from the
/// horizon over which that move fades to nothing.
const MIRROR_LIFT: f32 = 3.0;
const MIRROR_LIFT_SPAN: f32 = 64.0;

/// The least fall from the camera to a point that the mirror is read for, for each meter away.
const MIRROR_FALL: f32 = 0.0005;

/// The place at which to read the mirror for a surface point at `relative` to the camera. A crest
/// that stands above the camera would lie past the horizon in the mirror, so it reads the place as far
/// below the horizon as the crest stands above it, and never the horizon itself.
fn below_eye(relative: vec3f) -> vec3f {
    let fall = MIRROR_FALL * length(relative.xz);
    return vec3f(relative.x, -max(abs(relative.y), fall), relative.z);
}

/// The offset from a pixel to the horizon straight ahead of it, in the mirror's texture coordinates,
/// for a surface point at `relative` to the camera whose own place in the mirror is `uv`. It is zero
/// where the camera looks so steeply down that the horizon lies beside or behind it.
fn to_horizon(relative: vec3f, uv: vec2f) -> vec2f {
    let ahead = camera.viewProjection * vec4f(relative.x, 0.0, relative.z, 0.0);
    if ahead.w <= 0.001 * length(relative.xz) {
        return vec2f(0.0);
    }
    return reflection_uv(ahead, vec2f(0.0)) - uv;
}

/// An offset of the mirror's lookup, shortened where it nears the horizon. A wave that tilts away from
/// a low camera hides behind the wave before it, so the water shows no tilt that sends the view below
/// the horizon. The mirror holds no scene there either: past the far shore it shows bare sky, which
/// would draw a pale band along the shore. The whole offset shrinks, so a reflection keeps its place
/// and its shape. Turning back the upward part alone would smear it to the sides. `rise` is the offset
/// to the horizon (`to_horizon`).
fn hold_below(offset: vec2f, rise: vec2f) -> vec2f {
    let reach = dot(rise, rise);
    if reach <= 0.0 {
        return offset;
    }
    // The offset's own share of the way to the horizon.
    let toward = dot(offset, rise) / reach;
    return offset * (MIRROR_RISE / max(toward, MIRROR_RISE));
}

/// The small move that keeps the last rows of far water off the bare sky that the mirror holds past
/// the shore, whose texels a filtered read of the shore's own row would blend in. `rise` is the
/// offset to the horizon (`to_horizon`).
fn off_the_shore(rise: vec2f) -> vec2f {
    let size = vec2f(textureDimensions(mirror));
    let texels = length(rise * size);
    if texels <= 0.0 {
        return vec2f(0.0);
    }
    return rise * (-MIRROR_LIFT * max(1.0 - texels / MIRROR_LIFT_SPAN, 0.0) / texels);
}

/// The bed's rise for each meter farther away up to which a rise counts as a shore, and the rise from
/// which none does.
const SHORE_SLOPE: vec2f = vec2f(0.3, 0.6);

/// The part of `rise`, the offset to the horizon, that a lookup near a shore is held by. Past the shore
/// the mirror holds bare sky under the bank, which would draw a pale line along the water's edge. The
/// bed's change from one pixel to the next, `across` and `down` the picture, tells how far ahead it
/// comes up through the surface from `depth` meters below, so no read of the scene is needed. The part
/// shrinks with that way, and a lookup held by it ends before the shore. Only a bed that rises gently
/// as it gets farther away along `ahead` counts. A steep side does not, and neither does the outline of
/// a thing under water, where the ground seen comes nearer as it rises. `still` is the share of the
/// rule that counts (`stillness`).
fn to_shore(
    rise: vec2f,
    depth: f32,
    across: vec3f,
    down: vec3f,
    ahead: vec2f,
    still: f32,
) -> vec2f {
    let pixels = rise * frame.resolution * mirror_turn();
    let climb = across * pixels.x + down * pixels.y;
    let ashore = max(depth, 0.0) / max(climb.y, 1e-6);
    let slope = climb.y / max(dot(climb.xz, ahead), 1e-6);
    let gentle = 1.0 - smoothstep(SHORE_SLOPE.x, SHORE_SLOPE.y, slope);
    return rise * mix(1.0, clamp(ashore / MIRROR_RISE, 1e-3, 1.0), gentle * still);
}

/// The slope that the fine ripples of a ripple strength of 1 spread the mirror by, as the root of the
/// mean of their squares, where a pixel resolves none of them.
const RIPPLE_SPREAD: f32 = 0.06;

/// The spread of the mirror up to which the whole shore rule counts, and the spread from which none of
/// it does.
const SHARP_SPREAD: vec2f = vec2f(0.026, 0.038);

/// How still and smooth the water is, from 0 to 1. Waves or a current bend the mirror so much that the
/// facets of the bed would show as seams in it. Strong ripples or a rough surface of `roughness`
/// gather the mirror over more than the bank's image, which already softens the shore, and a gather
/// held short of the shore would show the sky there instead. A bed that the shape describes is not the
/// ground behind the pixel, so such water counts as moving.
fn stillness(speed: f32, roughness: f32) -> f32 {
    let waves = smoothstep(0.1, 0.3, material.ripple * material.waveAmplitude);
    let spread = material.ripple * RIPPLE_SPREAD + roughness * roughness;
    let sharp = 1.0 - smoothstep(SHARP_SPREAD.x, SHARP_SPREAD.y, spread);
    let flows = smoothstep(0.05, 0.2, speed);
    return (1.0 - waves) * (1.0 - flows) * sharp * (1.0 - bed_from_shape());
}

/// How the mirror's columns and rows run against the picture's: its columns run the other way, and its
/// rows do so on some GPU paths.
fn mirror_turn() -> vec2f {
    return vec2f(-1.0, 1.0 - 2.0 * reflection_uv(vec4f(0.0, 1.0, 0.0, 1.0), vec2f(0.0)).y);
}

/// How much nearer than the water a thing must stand, as a share of the water's distance, before it
/// counts as standing in front of it. Waves lift the water off its level by less.
const MIRROR_FRONT: f32 = 0.01;
/// The most places at which `in_view` looks for a thing, and for the water beside it, and the times
/// that it halves the way between the two.
const MIRROR_LOOKS: i32 = 8;
const MIRROR_STEPS: i32 = 8;
const MIRROR_HALVES: i32 = 4;
/// The first step of the search beside a thing, as a share of the picture's height.
const MIRROR_STEP: f32 = 0.0045;
/// The texels of the mirror by which a lookup beside a thing stays clear of its soft rim.
const MIRROR_RIM: f32 = 2.0;

/// Whether a thing hides the water at `spot`, a place in the picture in pixels, where the water lies at
/// the distance `water`.
fn hides_water(spot: vec2f, water: f32) -> bool {
    return sceneDistance(spot / frame.resolution) < water * (1.0 - MIRROR_FRONT);
}

/// An offset of the mirror's lookup that finds nothing nearer than the pixel's own water, which cannot
/// reflect it. A lookup toward the horizon lands on water further away, so it is safe. One toward the
/// camera lands on nearer water, and may find a thing that stands between the two. That thing stands
/// straight above its image, and hides as much water as its image covers. So the places over the
/// lookup's end, each twice as far from it as the last, meet the thing at any height, and the scene's
/// depth shows it in front of the water there. Such a lookup steps to the side, past the nearer
/// outline of the thing, where the water mirrors nearly the same direction. The further it has to
/// step, the less it counts, and where no clear water lies in reach it counts for nothing: `z` holds
/// that share, from 0 to 1, and the environment's light fills the rest. A lookup of less than a pixel
/// looks nowhere, so water with no waves to bend the mirror pays nothing. `place` is the pixel in the
/// picture, `distance` the water's distance there, and `rise` the offset to the horizon.
fn in_view(offset: vec2f, rise: vec2f, place: vec2f, distance: f32) -> vec3f {
    let toward = dot(offset, rise);
    if toward >= 0.0 {
        return vec3f(offset, 1.0);
    }
    // The lookup's part toward the camera, as a share of the way to the horizon.
    let nearer = -toward / dot(rise, rise);
    let down = -rise * nearer;
    let turn = mirror_turn();
    let pixels = frame.resolution * turn;
    let long = length(down * pixels);
    if long < 1.0 {
        return vec3f(offset, 1.0);
    }
    let up = down * pixels / -long;
    let aside = vec2f(-up.y, up.x);
    var end = place * frame.resolution + offset * pixels;
    let first = MIRROR_STEP * frame.resolution.y;
    let rim = MIRROR_RIM * frame.resolution.y / f32(textureDimensions(mirror).y);
    var side = 0.0;
    var moved = 0.0;
    var back = max(1.0, long * exp2(f32(1 - MIRROR_LOOKS)));
    for (var look = 0; look < MIRROR_LOOKS; look++) {
        back = min(back, long);
        // Over a flat surface, one over the distance falls evenly to nothing at the horizon.
        let water = distance / (1.0 + nearer * (1.0 - back / long));
        let spot = end + up * back;
        if hides_water(spot, water) {
            // The nearest clear place beside this one, in steps that double. A thing that is wider
            // further up moves the lookup further to the side that it already took.
            var hidden = 0.0;
            var clear = first;
            var found = false;
            for (var step = 0; step < MIRROR_STEPS; step++) {
                if side >= 0.0 && !hides_water(spot + aside * clear, water) {
                    side = 1.0;
                    found = true;
                    break;
                }
                if side <= 0.0 && !hides_water(spot - aside * clear, water) {
                    side = -1.0;
                    found = true;
                    break;
                }
                hidden = clear;
                clear *= 2.0;
            }
            if !found {
                return vec3f(offset, 0.0);
            }
            for (var half = 0; half < MIRROR_HALVES; half++) {
                let middle = 0.5 * (hidden + clear);
                if hides_water(spot + aside * (side * middle), water) {
                    hidden = middle;
                } else {
                    clear = middle;
                }
            }
            end += aside * (side * (clear + rim));
            moved += clear;
        }
        if back >= long {
            break;
        }
        back *= 2.0;
    }
    if side == 0.0 {
        return vec3f(offset, 1.0);
    }
    let reach = first * exp2(f32(MIRROR_STEPS - 1));
    return vec3f(
        (end / frame.resolution - place) * turn,
        1.0 - smoothstep(0.4 * reach, reach, moved),
    );
}

/// The place of a gather's tap that would pass the horizon: as far on the near side of the line that
/// a lookup may reach as the tap stands past it. The tap keeps its distance to the side. `rise` is the
/// offset to the horizon.
fn fold_below(offset: vec2f, rise: vec2f) -> vec2f {
    let reach = dot(rise, rise);
    if reach <= 0.0 {
        return offset;
    }
    return offset - rise * (2.0 * max(dot(offset, rise) / reach - MIRROR_RISE, 0.0));
}

/// The color of the mirror `offset` from `uv`, gathered over a cone of `radius` in texture
/// coordinates. The five taps sit on the center and two diagonals, and the center weighs twice, so the
/// gather keeps a flat image flat. At a radius of nothing every tap reads the center, so water that
/// resolves every wave keeps a glassy, sharp mirror. The four diagonal taps are held to a level that
/// their own middle sets, raised to the center: a compact bright source then draws at the pixel whose
/// center tap holds it, rather than once at each tap. Without the hold, a wide cone repeats the sun in
/// five spots. Every tap stays below the horizon, `rise` away, and short of the shore, by `shore`
/// (`to_shore`): the center by `hold_below`, and the others, which stand around it, by `fold_below`.
///
/// At a low view, waves stretch a reflection toward the camera and hardly to the sides. So the taps
/// close in on the line toward the horizon as `steepness`, the view's downward share, falls. Wide taps
/// there would draw copies of a thing beside its own reflection. None finds a thing that stands nearer
/// than the pixel (`in_view`). `place` and `distance` are the pixel's own. Taps that count for
/// less leave their share to the others. `a` falls below 1 only where nearly all of them do, as behind
/// a wide thing.
fn mirror_at(
    uv: vec2f,
    offset: vec2f,
    radius: f32,
    rise: vec2f,
    shore: vec2f,
    steepness: f32,
    place: vec2f,
    distance: f32,
) -> vec4f {
    // Without a horizon ahead the view is steep, and the gather is round.
    let far = length(rise);
    let ahead = select(vec2f(0.0, 1.0), rise / max(far, 1e-6), far > 0.0) * (0.70710678 * radius);
    let aside = vec2f(-ahead.y, ahead.x) * select(1.0, steepness, far > 0.0);
    let a = ahead + aside;
    let b = ahead - aside;
    let middle = in_view(hold_below(offset, shore), rise, place, distance);
    let center = textureSampleLevel(mirror, mirrorSampler, uv + middle.xy, 0.0).rgb;
    let at_p = in_view(fold_below(middle.xy + a, shore), rise, place, distance);
    let p = textureSampleLevel(mirror, mirrorSampler, uv + at_p.xy, 0.0).rgb;
    let at_n = in_view(fold_below(middle.xy - a, shore), rise, place, distance);
    let n = textureSampleLevel(mirror, mirrorSampler, uv + at_n.xy, 0.0).rgb;
    let at_q = in_view(fold_below(middle.xy + b, shore), rise, place, distance);
    let q = textureSampleLevel(mirror, mirrorSampler, uv + at_q.xy, 0.0).rgb;
    let at_r = in_view(fold_below(middle.xy - b, shore), rise, place, distance);
    let r = textureSampleLevel(mirror, mirrorSampler, uv + at_r.xy, 0.0).rgb;
    let lp = luminance(p);
    let ln = luminance(n);
    let lq = luminance(q);
    let lr = luminance(r);
    // The middle of the four diagonals, as the mean of the two middle values of their sort, and
    // never below the center: the center is the pixel's own reflection and is kept whole.
    let lower = max(min(lp, ln), min(lq, lr));
    let upper = min(max(lp, ln), max(lq, lr));
    let level = max(0.5 * (lower + upper), luminance(center));
    var sum = center * (2.0 * middle.z);
    sum += mirror_tap(p, lp, level) * at_p.z;
    sum += mirror_tap(n, ln, level) * at_n.z;
    sum += mirror_tap(q, lq, level) * at_q.z;
    sum += mirror_tap(r, lr, level) * at_r.z;
    let kept = 2.0 * middle.z + at_p.z + at_n.z + at_q.z + at_r.z;
    return vec4f(sum / max(kept, 1e-3), min(0.5 * kept, 1.0));
}

/// The distance in front of the camera of a depth value, as sceneDistance converts the copy's.
fn distance_of(depth: f32) -> f32 {
    let near = engine_frame.camera_range.x;
    let far = engine_frame.camera_range.y;
    if engine_frame.camera_position.w > 0.5 {
        return near * far / (near + depth * (far - near));
    }
    return far - depth * (far - near);
}

/// The depth in meters over which foam lies on the edge of water that moves.
const EDGE_FOAM_DEPTH: f32 = 0.05;
/// The width in meters of that band on a gentle beach.
const EDGE_FOAM_WIDTH: f32 = 0.5;

/// The foam on the shallow edge of the water: where waves of the height `lift` run up the shore, and
/// where a current of `speed` meters a second rubs along a bank, which `flecks` break into pieces.
/// Still, calm water has none. A band narrower than a pixel shows at the share of the pixel that it
/// covers. At full strength, a far shore would carry a hard white line that breaks into dashes, and
/// the dashes would sparkle as the water moves. Two measures give the band's width in pixels:
/// `change`, how far the depth moves from one pixel to the next, and `span`, the meters of level water
/// that a pixel covers along the view. The span holds where a crest hides all but a sliver of the band.
fn edge_foam(depth: f32, lift: f32, speed: f32, flecks: f32, change: f32, span: f32) -> f32 {
    let waves = min(material.ripple * material.waveAmplitude, 1.0);
    let washed = smoothstep(0.0, 0.03, lift + 0.012 * waves);
    let rubbed = 0.5 * smoothstep(0.1, 0.8, speed) * smoothstep(0.35, 0.65, flecks);
    let pixels = min(EDGE_FOAM_DEPTH / max(change, 1e-5), EDGE_FOAM_WIDTH / max(span, 1e-5));
    return (1.0 - smoothstep(0.0, EDGE_FOAM_DEPTH, depth)) * max(washed, rubbed) * min(pixels, 1.0);
}

/// The depth of water, in meters, that the bend of the view nears as the bed falls away.
const BEND_DEPTH: f32 = 0.3;
/// How much slower light runs in water than in air, as a share of its speed in air.
const INTO_WATER: f32 = 0.75;
/// The steps of the search for a bend that fits the place where it lands, how far a bend may miss
/// before that search starts, and how far the bend that ends on a thing's rim may miss.
const BEND_STEPS: i32 = 4;
const BEND_MISS: f32 = 0.02;
const RIM_MISS: f32 = 0.05;
/// How many pixels before a thing's rim a bend ends that fits nowhere. The picture is read smoothly,
/// so a view that ends closer would mix in some of the thing, as a dotted fringe along its rim.
const RIM_BLUR: f32 = 2.0;

/// The bend of the view over water of a depth, which levels off as the depth grows.
fn bend_over(depth: f32) -> f32 {
    return BEND_DEPTH * (1.0 - exp(-max(depth, 0.0) / BEND_DEPTH));
}

/// How the depth value of level water changes from one pixel to the next across and down the picture,
/// where `clip` is a point of the water in clip space. Each water has one level, so the camera alone
/// gives this change. It is not taken between neighboring pixels: a graphics compiler may move that
/// into a branch that some of them skip, where it has no sure value.
fn level_slope(clip: vec4f) -> vec2f {
    // Over a flat sheet the depth value changes evenly on screen. So two level steps, along the
    // world's x and z, tell how it changes.
    let east = camera.viewProjection[0].xyz * clip.w - clip.xyz * camera.viewProjection[0].w;
    let south = camera.viewProjection[2].xyz * clip.w - clip.xyz * camera.viewProjection[2].w;
    let turn = east.x * south.y - east.y * south.x;
    let change = vec2f(east.z * south.y - east.y * south.z, east.x * south.z - east.z * south.x);
    return change / select(turn, 1e-9, abs(turn) < 1e-9) * vec2f(2.0, -2.0) / frame.resolution;
}

/// The water at one pixel, for the view that it bends: its place from the camera, the bent ray, its
/// pixel and depth value, the change of that value from pixel to pixel, and the camera's height.
struct BentView {
    relative: vec3f,
    ray: vec3f,
    own: vec3f,
    slope: vec2f,
    height: f32,
}

/// The pixel that the view reaches when it runs `bend` meters along the bent ray.
fn landing(view: BentView, bend: f32) -> vec2f {
    let end = camera.viewProjection * vec4f(view.relative + view.ray * bend, 1.0);
    let place = vec2f(0.5) + vec2f(0.5, -0.5) * end.xy / end.w;
    return clamp(place, vec2f(0.0), vec2f(1.0)) * frame.resolution;
}

/// The depth of the water over what the scene shows at a pixel, below 0 for a thing before the water.
/// The water's depth value changes evenly over a flat sheet, which gives its distance there. The view
/// falls by the camera's height on its way to the water, and at the same rate beyond it.
fn depth_there(view: BentView, pixel: vec2f) -> f32 {
    let water = distance_of(max(view.own.z + dot(view.slope, pixel - view.own.xy), 0.0));
    return (sceneDistance(pixel / frame.resolution) / max(water, 1e-4) - 1.0) * view.height;
}

/// The halvings of the search for the rim of a thing that stands out of the water, and the pixels
/// before that rim that count as the rim itself.
const RIM_HALVES: i32 = 6;
const DRY_RIM_BLUR: f32 = 1.5;

/// The bend of the view, at most `bend`, that never reaches a thing that stands out of the water. The
/// view that lands on such a thing misses the ground, which the thing hides there. So from twice the
/// bend away from the thing's rim, the view goes half the way to the rim. The ground then spreads out
/// evenly up to the rim, with no line across it.
fn bend_beside(view: BentView, bend: f32) -> f32 {
    let reach = landing(view, 2.0 * bend);
    // A bend of less than a pixel moves nothing that shows, so it needs no look at the scene.
    let moved = distance(reach, view.own.xy);
    if moved < 2.0 {
        return bend;
    }
    if depth_there(view, reach) >= 0.0 && depth_there(view, landing(view, bend)) >= 0.0 {
        return bend;
    }
    var clear = 0.0;
    var hidden = 2.0 * bend;
    for (var half = 0; half < RIM_HALVES; half++) {
        let middle = 0.5 * (clear + hidden);
        if depth_there(view, landing(view, middle)) < 0.0 {
            hidden = middle;
        } else {
            clear = middle;
        }
    }
    let blur = DRY_RIM_BLUR * 2.0 * bend / moved;
    return 0.5 * max(clear - blur, 0.0);
}

/// The bend of the view in x, and the depth of the water over the place that it shows in y, for a
/// pixel whose own bed lies `depth` under the water.
///
/// Beside a stone the bed asks for a long bend, which lands on the stone, and the stone's top asks
/// for a short one. Taking either draws the stone a second time. So where the first bend does not fit
/// its landing place, a search finds the one that does. It keeps a bend that is too short and one
/// that is too long, and tries a third between them. Where the depth jumps between the two, no bend
/// fits: the view then ends on the stone's rim, or a little before it.
fn fitted_bend(view: BentView, depth: f32) -> vec2f {
    let bend = bend_over(depth);
    let moved = distance(landing(view, bend), view.own.xy);
    if moved < 1.0 {
        return vec2f(bend, depth);
    }
    // The first look reaches a little past the landing place, so it finds a rim that lies close by.
    let blur = RIM_BLUR * bend / moved;
    var long = bend + blur;
    var longDepth = depth_there(view, landing(view, long));
    var longMiss = bend_over(longDepth) - long;
    if longMiss + blur > -BEND_MISS {
        return vec2f(bend, longDepth);
    }
    var short = 0.0;
    var shortDepth = depth;
    var shortMiss = bend;
    for (var step = 0; step < BEND_STEPS; step++) {
        let middle = mix(short, long, clamp(shortMiss / (shortMiss - longMiss), 0.2, 0.8));
        let found = depth_there(view, landing(view, middle));
        let miss = bend_over(found) - middle;
        if miss >= 0.0 {
            short = middle;
            shortDepth = found;
            shortMiss = miss;
        } else {
            long = middle;
            longDepth = found;
            longMiss = miss;
        }
    }
    var share = shortMiss / max(shortMiss - longMiss, 1e-6);
    if abs(shortDepth - longDepth) > BEND_DEPTH + 2.0 * (long - short) {
        if longMiss <= -RIM_MISS {
            return vec2f(max(short - blur, 0.0), shortDepth);
        }
        share = 1.0;
    }
    return vec2f(mix(short, long, share), mix(shortDepth, longDepth, share));
}

/// The meters that a pixel covers where thin foam's lace has given way to its mean.
const LACE_FAR: f32 = 0.06;

/// One net of thin foam's lace at a point, from 0 in its holes to 1 on its lines.
fn lace_net(p: vec2f) -> f32 {
    let bend = vec2f(value2(p * 9.0), value2(p * 9.0 + vec2f(4.7, 8.3))) - vec2f(0.5);
    let q = p + bend * 0.09;
    let wide = 1.0 - abs(2.0 * value2(q * 15.0) - 1.0);
    let small = 1.0 - abs(2.0 * value2(mat2x2f(0.8, -0.6, 0.6, 0.8) * q * 37.0 + vec2f(2.9, 7.1)) - 1.0);
    return smoothstep(0.45, 0.95, 0.62 * wide + 0.38 * small);
}

/// Thin foam's lace, which the current carries as it does the flecks, about a mean of one.
fn foam_lace(p: vec2f, flow: vec2f, t: f32) -> f32 {
    let copies = carried(t);
    let a = lace_net(p - flow * copies.x + vec2f(cycle_seed(t, 0.0) * 37.0, 0.0));
    let b = lace_net(p - flow * copies.y + vec2f(0.0, cycle_seed(t, 0.5) * 41.0 + 11.0));
    return min(1.9 * (a * copies.z + b * copies.w), 1.5);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz;
    let acrossX = dpdx(p);
    let acrossY = dpdy(p);
    let footprint = max(length(acrossX), length(acrossY));
    let j = junction(p, body_of(input.uv));
    // Where two meshes overlap, only the body that the junction map names draws the point. The
    // other discards it, since the water writes depth and would hide the drawing body behind it.
    if j.x < 0.5 {
        discard;
    }
    let share = j.y;
    let current = current_of(input.uv, input.uv1);
    let grid = state_sample(p);
    let w = shared_waves(p, frame.time, current, share, true, footprint);
    // Rain's rings tilt the surface beside its waves. The branch reads a uniform, so dry water
    // skips the rings' work.
    var slope = w.yz;
    // The state grid adds the short ripples and wakes that its pushes made, from the slope of its
    // height across the two grid axes.
    if (material.stateBox.z > 0.0) {
        let cell = state_cell();
        let left = state_sample(p - vec2f(cell.x, 0.0)).r;
        let right = state_sample(p + vec2f(cell.x, 0.0)).r;
        let down = state_sample(p - vec2f(0.0, cell.y)).r;
        let up = state_sample(p + vec2f(0.0, cell.y)).r;
        slope += vec2f((right - left) / max(2.0 * cell.x, 1e-4), (up - down) / max(2.0 * cell.y, 1e-4));
    }
    if rain_amount() > 0.0 {
        slope += rain_rings(p, frame.time, current.xy * current.z, rain_amount(), footprint);
    }
    // A gust raises short crests of its own, so a surface that asks shows the air that the trees and
    // the lawns read. The waves run with the air and take its speed, at a feature a small basin can
    // show, so a pool's reflection moves with the wind rather than only with the clock.
    if (wind_ripple() > 0.0 && wind_field() > 0.5) {
        let air = air_here(input.worldPosition);
        let gust = clamp(air.a / 6.0, 0.0, 1.0);
        let heading = normalize(air.xz + vec2f(1e-4, 0.0));
        let across = vec2f(-heading.y, heading.x);
        let along = dot(p, heading) * 14.0 - frame.time * (4.0 + 3.0 * gust);
        let cross = dot(p, across) * 21.0 + frame.time * 5.0;
        slope += (heading * cos(along) + across * 0.6 * cos(cross)) * (wind_ripple() * 0.07 * gust);
    }
    s.normal = normalize(vec3f(-slope.x, 1.0, -slope.y));
    let seen = below_eye(input.relativePosition);
    let clip = camera.viewProjection * vec4f(seen, 1.0);
    let mirrorUv = reflection_uv(clip, vec2f(0.0));
    let rise = to_horizon(seen, mirrorUv);
    let place = input.fragCoord.xy / frame.resolution;
    let distance = distance_of(input.fragCoord.z);
    // The water's depth: the gap between the sheet and the geometry behind the pixel along the view
    // ray, from the copy of the opaque scene's depth. The depth below the surface is that gap
    // measured against the view's slope.
    let ground = sceneDistance(place);
    let behind = ground - distance;
    let gap = max(behind, 0.0);
    // A bed that the shape describes rides in each vertex's color, and the water reads it in place
    // of the depth behind the pixel. Its alpha is 1 on a surface that takes no vertex colors.
    let depth = mix(
        gap * abs(input.viewDirection.y),
        max(input.vertexColor.a, 0.0),
        bed_from_shape(),
    );
    // The same depth with the ground above the water below zero, so that its change on screen holds
    // across the water's edge.
    let level = mix(behind * abs(input.viewDirection.y), input.vertexColor.a, bed_from_shape());
    // The point of the bed behind the pixel, from the camera. The waves do not move it. The rows of the
    // picture may run against the direction in which the GPU takes a change.
    let bedPoint = input.relativePosition * (ground / max(distance, 1e-4));
    let bedAcross = dpdx(bedPoint);
    let bedDown = dpdy(bedPoint);
    let sunRay = ray_of_sun();
    var faced = mix(faces_sun(bedPoint, bedAcross, bedDown, sunRay), 1.0, bed_from_shape());
    // The change between two pixels also reads as a steep side where one thing ends in front of
    // another. So where the bed looks turned from the sun, both neighbors say which way it faces.
    let seenAcross = dpdx(input.relativePosition);
    let rows = dpdy(input.fragCoord.y);
    let seenDown = dpdy(input.relativePosition) * rows;
    let farAcross = dpdx(distance);
    let farDown = dpdy(distance) * rows;
    if faced < 0.95 {
        let pixel = vec2f(1.0) / frame.resolution;
        let left = (input.relativePosition - seenAcross) * (sceneDistance(place - vec2f(pixel.x, 0.0)) / max(distance - farAcross, 1e-4));
        let right = (input.relativePosition + seenAcross) * (sceneDistance(place + vec2f(pixel.x, 0.0)) / max(distance + farAcross, 1e-4));
        let over = (input.relativePosition - seenDown) * (sceneDistance(place - vec2f(0.0, pixel.y)) / max(distance - farDown, 1e-4));
        let under = (input.relativePosition + seenDown) * (sceneDistance(place + vec2f(0.0, pixel.y)) / max(distance + farDown, 1e-4));
        faced = faces_sun(bedPoint, bed_step(bedPoint, left, right), bed_step(bedPoint, over, under), sunRay);
    }
    let shore = to_shore(
        rise,
        input.relativePosition.y - w.x - bedPoint.y,
        bedAcross,
        bedDown * rows,
        normalize(input.relativePosition.xz + vec2f(1e-6, 0.0)),
        stillness(current.z * share, s.roughness),
    );
    // The pixel's mirror reads the slope that it resolves as a bend of the image. The waves' slope
    // that it cannot resolve still scatters the light, and the surface's roughness spreads it
    // further: their spread widens the gather, so a reflected bank seen through ripples meets the
    // sheet on a soft edge rather than on a cut one.
    let cone = (w.w + s.roughness * s.roughness) * MIRROR_CONE;
    s.reflection = mirror_at(
        mirrorUv + off_the_shore(shore),
        slope * MIRROR_SLOPE,
        cone,
        rise,
        shore,
        abs(input.viewDirection.y),
        place,
        distance,
    );
    // A low view runs a long way through the water, which hides the bed's colors. From above the
    // depth alone gives the bed's own shading.
    let grazing = 1.0 - smoothstep(0.08, 0.4, abs(input.viewDirection.y));
    // The bend follows the nearer of the bed and what stands before it, so it ends at every waterline,
    // and it levels off with depth. A long bend would land on stones and boats from far around.
    let fall = abs(input.viewDirection.y);
    let perspective = engine_frame.camera_position.w > 0.5;
    let sink = select(fall, abs(input.relativePosition.y) / max(distance, 1e-4), perspective);
    let nearer = min(depth, gap * sink);
    var bent = max(bend_over(nearer), 0.02);
    // The light takes the color of the water over what the bent view shows: the bed, or a stone that
    // stands nearer than the bed that the shape describes.
    var shown = nearer;
    let across = min(length(dpdx(p)), length(dpdy(p)));
    let levelChange = fwidth(level);
    if input.frontFacing && depth > 0.0 {
        let ray = refract(-input.viewDirection, s.normal, INTO_WATER);
        let view = BentView(input.relativePosition, ray, input.fragCoord.xyz, level_slope(clip), fall * distance);
        let beside = bend_beside(view, bent);
        if beside < bent {
            bent = max(beside, 0.02);
            if bed_from_shape() < 0.5 {
                // On the last pixel beside a thing even the short view can land on the thing. The
                // pixel's own ground then gives the depth, or the thing's edge would shine as if dry.
                let there = depth_there(view, landing(view, bent));
                shown = select(there, nearer, there < 0.0);
            }
        } else if bed_from_shape() < 0.5 {
            let fitted = fitted_bend(view, depth);
            bent = fitted.x;
            shown = max(fitted.y, 0.0);
        } else if nearer < depth {
            // Over a thing that rises from a described bed, the bent view can pass the thing and land on
            // the bed, so the light takes the depth of the place that shows.
            let there = depth_there(view, landing(view, bent));
            shown = select(min(there, depth), nearer, there < 0.0);
        }
    }
    let colored = mix(shown, shown / max(fall, 1e-3), view_path() * grazing);
    // Foam around the stones: the map holds how near each point lies to a stone, stretched
    // downstream, and moving noise breaks it into flecks that the current carries away. Clear water
    // is the rule: foam needs both a stone close by and a strong fleck, so it gathers in streaks
    // behind the stones and thins to scattered flecks further off.
    // A current pushes the foam's sides in and out, so a wake along a row of stones has no straight edge.
    let sways = (value2(p * 2.1 + vec2f(0.11, 0.07) * frame.time) - 0.5) * FOAM_SWAY * min(1.0, 4.0 * current.z * share);
    let foamUv = (p + vec2f(-current.y, current.x) * sways - material.foamOrigin) / material.foamSize;
    let marks = textureSampleLevel(foamMap, foamMapSampler, foamUv, 0.0).rgb;
    let near = marks.r;
    var flecks = foam_flecks(p, current.xy * current.z, frame.time, footprint);
    if share < 1.0 {
        flecks = mix(foam_flecks(p, vec2f(0.0), frame.time, footprint), flecks, share);
    }
    // Close up, where a clump spans many pixels, its edge softens over a wider band, so the foam
    // breaks up at its edges rather than ending in a hard line; the share of foam stays the same.
    let foamEdge = mix(0.24, 0.14, smoothstep(0.004, 0.03, footprint));
    let stoneFoam = smoothstep(0.71 - foamEdge, 0.71 + foamEdge, near * (0.205 + 0.95 * flecks));
    let span = across / max(abs(input.viewDirection.y), 1e-3);
    let edgeFoam = edge_foam(depth, w.x, current.z * share, flecks, levelChange, span);
    // Foam that the state grid kept from earlier frames: boat wakes, a fall's boil and the trails
    // they leave. The same flecks break it into patches, and its age thins it before it dies.
    let aged = 1.0 - 0.25 * smoothstep(1.5, 6.0, grid.a);
    let memoryFoam = smoothstep(0.35 - foamEdge, 0.35 + foamEdge, grid.b * aged * (0.35 + 0.75 * flecks));
    var foam = max(max(edgeFoam, stoneFoam), memoryFoam) * foam_opacity();
    // Thin foam close up is lace, since its bubbles gather in lines round clear holes.
    if foam_opacity() < 1.0 && foam > 0.0 && footprint < LACE_FAR {
        let lace = foam_lace(p, current.xy * current.z, frame.time);
        // The lace opens as the foam thins, so foam just under full cover still looks full.
        let open = saturate(4.0 * (1.0 - foam_opacity()));
        foam *= mix(1.0, lace, open * (1.0 - smoothstep(0.35 * LACE_FAR, LACE_FAR, footprint)));
    }
    foam = min(foam, 1.0);
    // Where the map marks a break in the water, as over a step in the bed, white water lies in strands
    // along the current, with torn edges and clear water between them. Its troughs are a gray blue,
    // and its strands stand up from the surface, so they take light on one side and shade on the other.
    // Close to the camera the strands are foam: dense and soft in the middle, and a lace of round
    // holes at the edge, over water that the finest bubbles turn milky.
    var white = vec3f(1.0);
    var milk = 0.0;
    var matte = 0.0;
    var foamTilt = vec2f(0.0);
    // One share of white water holds in any water. The other holds in any stream, thinner in a slow one,
    // where little water breaks. Still water has flecks in its place.
    // White water takes the whole wake from the flecks, so its thin end breaks into threads and never
    // into a haze of both.
    var marked = 0.0;
    var taken = 0.0;
    var comes = 0.0;
    if foam_solid() > 0.0 {
        let runs = smoothstep(FOAM_RUNS.x, FOAM_RUNS.y, current.z * share);
        let breaks = marks.b * mix(FOAM_CALM, 1.0, smoothstep(0.0, FOAM_FULL, current.z * share));
        marked = max(marks.g, breaks);
        taken = max(marks.g, min(marks.r, 4.0 * breaks));
        comes = mix(runs, 1.0, marks.g / max(marked, 1e-4));
    }
    if marked * comes > 0.0 {
        let flow = current.xy * current.z;
        let close = 1.0 - smoothstep(0.012, 0.05, footprint);
        // Eddies curl the strands, most behind a stone. Far off the strands stay as the current lays them.
        var laid = p;
        if close > 0.0 {
            laid += foam_eddy(p, frame.time) * (close * mix(0.02, 0.075, marks.r));
        }
        let strands = white_froth(laid, flow, frame.time, footprint);
        let froth = strands.x;
        // Solid foam takes over from the plain foam beside it as its mark grows, so no edge shows
        // where the two meet.
        let torn = smoothstep(0.0, 0.25, taken);
        let solid = close * torn * comes;
        let body = 1.1 * marked + 1.2 * (froth - 0.5) * torn;
        let cover = smoothstep(0.3, 0.85, body);
        let lit = smoothstep(0.2, 0.75, 0.8 * froth + 0.3 * cover);
        white = mix(vec3f(1.0), mix(vec3f(0.42, 0.53, 0.58), vec3f(1.0), lit), cover);
        // The strands' height is their froth where the white water covers, so it slopes as the froth does.
        let part = saturate((body - 0.3) / 0.55);
        let rise = cover + froth * (6.0 * part * (1.0 - part) / 0.55) * 1.2 * torn;
        foamTilt = held(strands.yz * (WHITE_HEIGHT * rise * (1.0 - close)), 1.2);
        var thick = cover * mix(0.72, 1.0, froth);
        if close > 0.0 {
            // Foam piles up in front of a stone, thins to almost nothing along its sides, and trails
            // from its two shoulders with clear water between them.
            let span = vec2f(FOAM_REACH) / material.foamSize;
            let toward = vec2f(
                textureSampleLevel(foamMap, foamMapSampler, foamUv + vec2f(span.x, 0.0), 0.0).r
                    - textureSampleLevel(foamMap, foamMapSampler, foamUv - vec2f(span.x, 0.0), 0.0).r,
                textureSampleLevel(foamMap, foamMapSampler, foamUv + vec2f(0.0, span.y), 0.0).r
                    - textureSampleLevel(foamMap, foamMapSampler, foamUv - vec2f(0.0, span.y), 0.0).r,
            );
            // Where the map is level it names no side, and the foam there stays as it lies.
            let rate = length(toward);
            let facing = dot(toward, flow) / max(rate * length(flow), 1e-5);
            let beside = smoothstep(0.45, 0.9, marks.r) * smoothstep(0.03, 0.15, rate);
            let ahead = smoothstep(0.35, 0.9, facing);
            let shoulder = smoothstep(-0.2, -0.45, facing) * smoothstep(-0.95, -0.7, facing);
            let kept = mix(1.0, saturate(ahead + 0.6 * shoulder), beside);
            foam = max(min(edgeFoam * foam_opacity(), 1.0), foam * (1.0 - solid));
            // Wide patches along the current say where foam lies, the strands tear their edges, and the
            // water beside and downstream of each patch stays milky.
            let patches = foam_patches(laid, flow, frame.time);
            let wake = max(patches.x, patches.y);
            let piled = 0.25 * beside * (ahead - 1.3 * (1.0 - kept));
            let clear = mix(FOAM_CLEAR.x, FOAM_CLEAR.y, smoothstep(0.0, 0.65, marked))
                - FOAM_CLEAR.z * min(footprint, FOAM_CLEAR_FAR);
            let lies = 1.1 * marked - clear + torn * (1.1 * (froth - 0.5) + piled);
            let laying = lies + torn * (patches.x - 0.5);
            let cloud = lies + torn * (wake - 0.5);
            let resolved = vec3f(1.0) - smoothstep(vec3f(0.3), vec3f(0.9), footprint * BUBBLES * 2.0);
            let near = foam_near(laid, flow, frame.time, resolved);
            // Foam never quite meets a stone: a wet line of clear water lies between them.
            let contact = smoothstep(0.005, 0.05, depth);
            // How thick the foam lies, from 1 where the water breaks to 0 where the last threads end.
            let heap = (laying + 0.45 * near.lump + 0.35 * near.streak + 0.5) / 1.25;
            let dense = saturate(heap) * contact;
            // The walls between the bubbles close up in thick foam and draw out to threads in thin
            // foam, the wide ones last. Lumps shift where they close, and so does fine noise while a
            // pixel resolves it, so the holes beside a closed patch differ in size. A thread is thick
            // here and thin there, and at the foam's edge it parts where it is thin, into short pieces.
            let half = mix(
                vec3f(0.07, 0.1, 0.12) * (1.0 + 1.2 * near.uneven),
                vec3f(1.7, 1.3, 0.8),
                smoothstep(vec3f(0.15, 0.2, 0.25), vec3f(0.75, 0.9, 1.0), vec3f(dense + 0.25 * near.lump + 0.2 * near.uneven * resolved.x)),
            );
            let blur = 3.0 * footprint * BUBBLES;
            let wide = wall_cover(near.walls.x, half.x, blur.x, resolved.x);
            let small = wall_cover(near.walls.y, half.y, blur.y, resolved.y);
            let fine = wall_cover(near.walls.z, half.z, blur.z, resolved.z);
            let web = wide.x * small.x * mix(0.6, 1.0, fine.x);
            // Small bubbles hang on in the wide holes as a thin film.
            let film = 0.3 * smoothstep(0.35, 0.9, dense) * small.x * mix(0.4, 1.0, fine.x);
            // Threads part where they are thin, and hold together where the foam lies thicker.
            let whole = smoothstep(0.0, 0.12, near.uneven + 1.5 * dense - 0.15);
            let covered = max(web * whole * mix(0.35, 0.95, smoothstep(0.05, 0.75, dense)), film)
                * smoothstep(0.02, 0.22 + FOAM_STEEP * footprint, dense);
            // Between its clusters the foam is thinner, so it is darker and bluer there.
            let deep = smoothstep(0.1, 0.9, 0.6 * dense + 0.6 * near.lump + 0.35 * wide.x * small.x + 0.1 * fine.x);
            // Where the foam closes, each bubble stays a small dome, darker along the walls round it, and
            // the foam is brightest where it lies thickest.
            let closed = smoothstep(0.55, 1.0, dense);
            let domes = mix(vec3f(0.5), saturate(near.walls * 2.2), resolved);
            let shade = 0.65 * (1.0 - dot(domes, vec3f(0.45, 0.35, 0.2))) + 0.3 * (1.0 - smoothstep(0.8, 1.7, heap));
            white = mix(white, mix(FOAM_THIN, FOAM_THICK, deep * (1.0 - closed * shade)), solid);
            thick = mix(thick, covered, close);
            milk = 0.2 * solid * smoothstep(-0.35, 0.15, cloud + 0.5 * near.lump + 0.3 * near.streak);
            // The lumps and the walls stand up, so each has a side in the sun and one in the shade. Clear
            // water holds none of them, so the relief ends with the foam. Closed foam keeps its lumps
            // alone: its bubbles meet at sharp folds, which would show as steps of light and shade.
            let stands = vec3f(wide.y, small.y, fine.y) * (1.0 - closed);
            foamTilt += held((strands.yz * (0.33 * WHITE_HEIGHT * smoothstep(0.1, 0.6, dense))
                + near.lumpSlope * (FOAM_HEIGHT.x * smoothstep(0.2, 0.8, dense))
                + near.wideSlope * (FOAM_HEIGHT.y * stands.x)
                + near.smallSlope * (FOAM_HEIGHT.z * stands.y)
                + near.fineSlope * (FOAM_HEIGHT.w * stands.z)) * (close * covered), 0.25);
        }
        // A page that asks for thin foam gets thin white water too.
        let drawn = comes * foam_opacity();
        foam = max(foam, thick * drawn);
        milk *= foam_opacity();
        foamTilt *= drawn;
        matte = solid * foam;
    }
    // Foam is broken white water: nearly white, and too full of air to show the bed through it.
    s.baseColor = mix(s.baseColor, white, foam);
    s.baseColor = mix(s.baseColor, FOAM_MILK, 0.7 * milk * (1.0 - foam));
    // Milky water lets no light through from far down, so a stone on the bed draws no outline in it.
    let through = mix(colored, MILK_DEPTH, milk);
    s.thickness = min(bent, max(through, 0.02));
    // The light takes the color of its whole way, past the part that bends the view.
    s.transmissionColor = s.baseColor * exp(-material.absorption * max(through - s.thickness, 0.0));
    milk *= 0.4;
    // Foam scatters what falls on it, so no mirror and no glint shows on it close to the camera.
    s.roughness = mix(s.roughness, mix(0.6, 1.0, matte), foam);
    s.reflection *= 1.0 - matte;
    if foamTilt.x != 0.0 || foamTilt.y != 0.0 {
        s.normal = normalize(vec3f(-slope.x - foamTilt.x, 1.0, -slope.y - foamTilt.y));
    }
    if !input.frontFacing {
        // Seen from under the water: the world above shows through, bent by the ripples, clearest in
        // a window overhead and dimmer past its edge, where the surface turns some of the light back
        // down as a faint mirror of the water. The planar reflection holds the world above the
        // water, so it takes no part here.
        s.normal = -s.normal;
        let overhead = max(input.viewDirection.y * -1.0, 0.0);
        let window = smoothstep(WINDOW - 0.05, WINDOW + 0.05, overhead);
        s.reflection = vec4f(0.0);
        s.thickness = 0.05;
        s.transmission = mix(0.8, 1.0, window) * (1.0 - 0.9 * foam);
        s.baseColor = mix(vec3f(0.08, 0.16, 0.15), s.baseColor, window);
        s.transmissionColor = s.baseColor;
        s.alpha = 1.0;
        return s;
    }
    // The caustics show on the bed, under clear water that is not too deep, and not under foam. The
    // view and the sun both bend into the water: the pattern belongs to the place on the surface where
    // the sun's ray to the seen point came in, so it lies across a steep stone and draws no upright
    // stripes down its side. A side that the ray only grazes takes little of the light.
    let sight = refract(-input.viewDirection, vec3f(0.0, 1.0, 0.0), INTO_WATER);
    let bed = p + (sight.xz / sight.y - sunRay.xz / sunRay.y) * -shown + w.yz * depth * 0.6;
    let reach = smoothstep(0.02, 0.15, depth) * exp(-depth * 1.4) * (1.0 - foam) * faced;
    // The ridges are about 7 mm wide close up. Where a pixel covers more than a ridge, as a low view
    // along the water does a little way off, they would alias into even lines across the view.
    // So they broaden with the pixel, at nearly the same mean brightness, each ridge kept a few
    // pixels wide, and where a pixel covers a good share of the pattern they give way to that mean.
    let ridge = clamp(0.04 / max(footprint, 1e-4), 2.0, 14.0);
    let even = (ridge + 1.0) / 15.0;
    var light = caustics(bed, frame.time, current.xy * current.z, ridge) * even;
    if share < 1.0 {
        light = mix(caustics(bed, frame.time, vec2f(0.0), ridge) * even, light, share);
    }
    light = mix(CAUSTIC_MEAN, light, 1.0 - smoothstep(0.025, 0.07, footprint));
    s.emissive += material.caustics * light * reach;
    s.transmission = 1.0 - 0.9 * foam;
    s.transmission *= 1.0 - milk;
    // The soft shore: the water fades to nothing as its gap to the bed closes, so its edge lies in a
    // band against the bed rather than on the mesh's own edge.
    s.alpha = smoothstep(0.0, shore_softness(), gap);
    return s;
}
