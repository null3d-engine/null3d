// The wind's grid: one pass that keeps its state between runs and steps the air forward by a fixed
// time. A cycle runs as `WIND_CYCLE` runs of this shader, and each run is one stage: the forces and
// the advection first, then the pressure's Jacobi iterations, then the projection. The stage is
// kept in the state, so a frame that owes several cycles runs them back to back with `steps`.
//
// The state is one texel of four numbers: the air across the ground, the pressure, and the stage.
// A reader samples it through `shaders/field.wgsl`, which gives the air's layout back.
//
// The grid holds the air at the height of a tree's crown. A reader scales it by its own height's
// factor, which `wind_profile` gives, and works out the same air beyond the box, which
// `shaders/field.wgsl` holds.
//
// The block between the steady-field markers is byte for byte the same as the one in
// `grid.fallback.wgsl` and in `shaders/field.wgsl`, and so is the solver's. A test compares them
// and fails when one is edited alone. Each shader reads the state with its own `wind_read`.
#import null3d::noise::{lattice, to_unit, value3}

/// The block that every compute and full-screen pass receives: the render and canvas sizes, the
/// clock, the inverse projection, the pass's own values and its texture's size.
struct ComputeBlock {
    size: vec4f,
    clock: vec4f,
    inverseProjection: mat4x4f,
    u0: vec4f,
    u1: vec4f,
    u2: vec4f,
    u3: vec4f,
    u4: vec4f,
    u5: vec4f,
    u6: vec4f,
    u7: vec4f,
    drawn: vec4f,
    bloom: vec4f,
}

@group(0) @binding(0) var<uniform> block: ComputeBlock;
@group(0) @binding(1) var field: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(2) var history: texture_2d_array<f32>;

/// The state of one texel of the run before, in the grid's own rows.
fn wind_read(at: vec2i) -> vec4f {
    return textureLoad(history, at, 0, 0);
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

// <wind-events>
/// How long a push lasts before it has faded away, in seconds.
const WIND_PUSH_LIFE: f32 = 3.0;

/// The air that one push slot turns at a place, in meters a second.
fn wind_push(air: WindAir, pushRadius: f32, slot: vec4f, p: vec3f) -> vec3f {
    if (slot.z == 0.0) { return vec3f(0.0); }
    let age = air.time - slot.w;
    if (age < 0.0 || age > WIND_PUSH_LIFE) { return vec3f(0.0); }
    let dx = p.x - slot.x;
    let dz = p.z - slot.y;
    let reach = pushRadius * pushRadius;
    let turn = exp(-(dx * dx + dz * dz) / reach) * (1.0 - age / WIND_PUSH_LIFE);
    let strength = slot.z * turn * wind_profile(air, p.y);
    return vec3f((dz / pushRadius) * strength, 0.0, -(dx / pushRadius) * strength);
}

/// The air that the gust slot turns at a place, in meters a second: a wave about a center that has
/// travelled along the heading since the gust was sent.
fn wind_gust(air: WindAir, slot: vec4f, p: vec3f) -> vec3f {
    if (slot.z == 0.0) { return vec3f(0.0); }
    let travel = air.gustSpeed * (air.time - slot.w);
    let dx = p.x - slot.x - cos(air.heading) * travel;
    let dz = p.z - slot.y - sin(air.heading) * travel;
    let distance = sqrt(dx * dx + dz * dz) / air.gustRadius;
    let reach = distance * distance;
    if (reach >= 9.0) { return vec3f(0.0); }
    let turn = exp(-reach) * cos(distance * air.gustWave);
    let strength = slot.z * turn * wind_profile(air, p.y);
    return vec3f((dz / air.gustRadius) * strength, 0.0, -(dx / air.gustRadius) * strength);
}

/// The air's velocity at a world place, in meters a second: the steady field, the three pushes and
/// the gust. The solver pulls the air toward this field and starts each cycle from it.
fn wind_analytic(
    air: WindAir, pushRadius: f32, slot0: vec4f, slot1: vec4f, slot2: vec4f, gust: vec4f, p: vec3f,
) -> vec3f {
    var v = wind_steady(air, p);
    let pushes = array<vec4f, 3>(slot0, slot1, slot2);
    for (var i = 0u; i < 3u; i = i + 1u) {
        let turned = wind_push(air, pushRadius, pushes[i], p);
        v.x += turned.x;
        v.z += turned.z;
    }
    let blown = wind_gust(air, gust, p);
    v.x += blown.x;
    v.z += blown.z;
    return v;
}
// </wind-events>

// <wind-solver>
/// The pressure iterations of one cycle arrive in the whole part of the ground setting, which the
/// entry point splits out. The fraction carries the ground itself.
/// How fast the air is pulled toward the analytic field each second. The pull is weak enough that
/// what the air carried from the frames before stays a while.
const WIND_PULL: f32 = 0.8;
/// The divisor that keeps the ground's share below one, beside the cycle's pressure count in the
/// same value. The add-on packs the two, so the two files must agree.
const WIND_GROUND_PACK: f32 = 100.0;
/// How hard the vorticity confinement keeps the eddies that advection would smooth away.
const WIND_VORTICITY: f32 = 0.35;

/// The state of one texel: the air across the ground, the pressure, and the stage of the cycle.
struct WindState {
    v: vec2f,
    pressure: f32,
    stage: i32,
}

/// The state of a texel, which one outside the grid reads the nearest texel inside.
fn wind_state(at: vec2i, size: vec2u) -> WindState {
    let texel = wind_read(clamp(at, vec2i(0), vec2i(size) - 1));
    return WindState(vec2f(texel.r, texel.g), texel.b, i32(texel.a + 0.5));
}

/// The curl of the air about the up axis, in a second, at a texel.
fn wind_curl(at: vec2i, size: vec2u, cell: f32) -> f32 {
    let right = wind_state(at + vec2i(1, 0), size).v;
    let left = wind_state(at - vec2i(1, 0), size).v;
    let up = wind_state(at + vec2i(0, 1), size).v;
    let down = wind_state(at - vec2i(0, 1), size).v;
    return (right.y - left.y) / (2.0 * cell) - (up.x - down.x) / (2.0 * cell);
}

/// The air's velocity of the next cycle at a texel: the analytic field pulls the air that the
/// advection carried, the vorticity confinement turns the eddies, and the pressure starts again.
fn wind_advect(
    air: WindAir, box: vec4f, dt: f32, slots: array<vec4f, 4>,
    at: vec2i, size: vec2u, state: WindState,
) -> WindState {
    let cell = box.z / f32(size.x);
    let world = vec2f(box.x, box.y) + (vec2f(at) + 0.5) * cell;
    let place = vec3f(world.x, WIND_FULL_HEIGHT, world.y);
    // The box's edge takes the steady field, which a reader past the box works out at the same
    // height, so the air is continuous across the edge. The pushes and the gust act inside the box:
    // the cell beside the edge carries advected air, which lags them.
    if (at.x == 0 || at.y == 0 || at.x == i32(size.x) - 1 || at.y == i32(size.y) - 1) {
        let steady = wind_steady(air, place);
        return WindState(steady.xz, 0.0, 1);
    }
    let pullTo = wind_analytic(air, box.w, slots[0], slots[1], slots[2], slots[3], place);
    // The advection: the air here comes from where the velocity a step back points.
    let source = (world - state.v * dt - vec2f(box.x, box.y)) / cell - vec2f(0.5);
    let base = vec2i(floor(source));
    let f = fract(source);
    let s00 = wind_state(base, size).v;
    let s10 = wind_state(base + vec2i(1, 0), size).v;
    let s01 = wind_state(base + vec2i(0, 1), size).v;
    let s11 = wind_state(base + vec2i(1, 1), size).v;
    let carried = mix(mix(s00, s10, f.x), mix(s01, s11, f.x), f.y);
    // The first run starts from an empty state, so it takes the analytic air whole.
    let seed = length(state.v) == 0.0;
    let pull = select(1.0 - exp(-WIND_PULL * dt), 1.0, seed);
    var v = mix(carried, pullTo.xz, pull);
    // The vorticity confinement: the curl's gradient, crossed with the curl, pushes the eddies.
    let curl = wind_curl(at, size, cell);
    let right = wind_curl(at + vec2i(1, 0), size, cell);
    let left = wind_curl(at - vec2i(1, 0), size, cell);
    let up = wind_curl(at + vec2i(0, 1), size, cell);
    let down = wind_curl(at - vec2i(0, 1), size, cell);
    let gradient = vec2f(right - left, up - down) / (2.0 * cell);
    let magnitude = max(length(gradient), 1e-6);
    let n = gradient / magnitude;
    v += vec2f(n.y, -n.x) * WIND_VORTICITY * cell * curl * dt;
    return WindState(v, 0.0, 1);
}

/// One Jacobi iteration of the pressure, whose right side is the air's divergence.
fn wind_pressure(
    box: vec4f, dt: f32, at: vec2i, size: vec2u, state: WindState,
) -> WindState {
    let cell = box.z / f32(size.x);
    let left = wind_state(at - vec2i(1, 0), size);
    let right = wind_state(at + vec2i(1, 0), size);
    let down = wind_state(at - vec2i(0, 1), size);
    let up = wind_state(at + vec2i(0, 1), size);
    let divergence = ((right.v.x - left.v.x) + (up.v.y - down.v.y)) / (2.0 * cell);
    let pressure = (left.pressure + right.pressure + up.pressure + down.pressure
        - cell * cell * divergence / dt) * 0.25;
    return WindState(state.v, pressure, state.stage + 1);
}

/// The last stage: the air loses the pressure's slope, and the cycle starts again.
fn wind_project(box: vec4f, dt: f32, at: vec2i, size: vec2u, state: WindState) -> WindState {
    // The edge keeps the steady field that the advection set, so the slope there would pull it away
    // from the far field that a reader works out just past the box.
    if (at.x == 0 || at.y == 0 || at.x == i32(size.x) - 1 || at.y == i32(size.y) - 1) {
        return WindState(state.v, state.pressure, 0);
    }
    let cell = box.z / f32(size.x);
    let left = wind_state(at - vec2i(1, 0), size).pressure;
    let right = wind_state(at + vec2i(1, 0), size).pressure;
    let down = wind_state(at - vec2i(0, 1), size).pressure;
    let up = wind_state(at + vec2i(0, 1), size).pressure;
    let slope = vec2f(right - left, up - down) / (2.0 * cell);
    return WindState(state.v - slope * dt, state.pressure, 0);
}

/// One run of the solver at a texel: the stage that the state names, as the next state.
fn wind_step(
    air: WindAir, box: vec4f, dt: f32, slots: array<vec4f, 4>,
    at: vec2i, size: vec2u, state: WindState, pressure: i32,
) -> WindState {
    if (state.stage == 0) { return wind_advect(air, box, dt, slots, at, size, state); }
    if (state.stage <= pressure) {
        return wind_pressure(box, dt, at, size, state);
    }
    return wind_project(box, dt, at, size, state);
}
// </wind-solver>

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
    let size = vec2u(block.drawn.xy);
    if (id.x >= size.x || id.y >= size.y) { return; }
    let at = vec2i(id.xy);
    let before = textureLoad(history, at, id.z, 0);
    let state = WindState(vec2f(before.r, before.g), before.b, i32(before.a + 0.5));
    // The ground setting's whole part is the cycle's pressure count; its fraction is the ground.
    let packed = block.u0.w;
    let pressure = i32(floor(packed));
    var air = wind_air(block.u0, block.u1, block.u2);
    air.ground = (packed - f32(pressure)) * WIND_GROUND_PACK;
    air.time = block.clock.x;
    // The slots arrive in the fourth to seventh vectors; the first three hold the settings.
    let slots = array<vec4f, 4>(block.u3, block.u4, block.u5, block.u6);
    let next = wind_step(air, block.u7, block.u0.x, slots, at, size, state, pressure);
    textureStore(field, at, id.z, vec4f(next.v.x, next.v.y, next.pressure, f32(next.stage)));
}
