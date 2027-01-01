// The wash on the sand: the thin film that each shore wave leaves as its swash runs up the beach
// and drains, the damp wet line it leaves behind, and the foam that rides the sheet's leading
// edge. The film dries over the shore's dry time: the farthest height still wet at a point is the
// greatest reach of the recent swashes, each less than the one before by the drying over one
// period. The shore wave's clock gives both the reach and its memory, so the wash needs no state
// and draws the same on every GPU path.
#import null3d::noise::{value2}

struct Uniforms {
    // The world point and the size in meters that the shore map covers, or a size of zero without
    // a shore.
    shoreBox: vec4f,
    // The shore's breakers: seconds between them, the height at the break in meters, the depth at
    // which they break in meters, and the meters that the swash runs up the sand.
    shoreShape: vec4f,
    // The seconds over which the wet film dries, the wet film's coverage from 0 to 1, and two
    // spare numbers.
    wash: vec4f,
    // The linear color of the wet film, and the roughness of the wet sand.
    film: vec4f,
}

// The shore map: depth in meters in red, and the swell's travel time from the waterline in seconds
// in green.
var shoreMap: texture_2d<f32>;

// <water-shore>
/// The most travel time the shore map stores, in seconds.
const SHORE_TAU_LIMIT: f32 = 60.0;
/// The share of the map's width and height over which its border fades the shore to nothing.
const SHORE_EDGE_FADE: f32 = 0.06;

/// The fade of the shore's own work over the map's border, so a box's edge never shows.
fn shore_edge(p: vec2f, origin: vec2f, size: vec2f) -> f32 {
    if (size.x <= 0.0 || size.y <= 0.0) { return 0.0; }
    let uv = (p - origin) / size;
    return smoothstep(0.0, SHORE_EDGE_FADE, uv.x) * smoothstep(0.0, SHORE_EDGE_FADE, 1.0 - uv.x)
        * smoothstep(0.0, SHORE_EDGE_FADE, uv.y) * smoothstep(0.0, SHORE_EDGE_FADE, 1.0 - uv.y);
}

/// The wobble that makes breakers arrive at different times along the shore, in radians.
fn shore_wobble(p: vec2f) -> f32 {
    return 1.7 * sin(dot(p, vec2f(0.031, 0.047)) + 0.9) + 0.8 * sin(dot(p, vec2f(0.079, -0.061)) + 2.1);
}

/// The turn of a shore breaker at a point, in radians: the swell's clock plus its travel time from
/// the waterline, so the crests move toward the shore as the time rises.
fn shore_turn(p: vec2f, tau: f32, time: f32, period: f32) -> f32 {
    return 6.2831853 * (time / period + tau / period) + shore_wobble(p);
}

/// The height in meters that the shore swell adds at a point of `depth` below the water and travel
/// time `tau` from the waterline. It stands up as the bed rises and dies at the waterline.
fn shore_wave(p: vec2f, depth: f32, tau: f32, time: f32, shape: vec4f) -> f32 {
    if (depth <= 0.0 || tau >= SHORE_TAU_LIMIT) { return 0.0; }
    let growth = clamp(0.6 * pow(max(shape.z, 0.1) / max(depth, 0.08), 0.25), 0.6, 1.25);
    let standing = 1.0 - smoothstep(shape.z * 0.35, shape.z, depth);
    let turn = shore_turn(p, tau, time, shape.x);
    let crest = sin(turn) + 0.32 * standing * sin(2.0 * turn + 0.7);
    let land = smoothstep(0.0, 0.3, depth);
    let far = 1.0 - smoothstep(SHORE_TAU_LIMIT * 0.8, SHORE_TAU_LIMIT, tau);
    return shape.y * growth * land * far * crest;
}

/// The share of white water that a shore breaker leaves at a point.
fn shore_break(p: vec2f, depth: f32, tau: f32, time: f32, shape: vec4f) -> f32 {
    if (depth <= 0.0 || depth >= shape.z || tau >= SHORE_TAU_LIMIT) { return 0.0; }
    let turn = shore_turn(p, tau, time, shape.x);
    let breaking = 1.0 - smoothstep(shape.z * 0.45, shape.z, depth);
    let behind = 0.5 + 0.5 * cos(turn - 0.9);
    return breaking * smoothstep(0.35, 0.9, behind);
}
// </water-shore>

/// The meters above the waterline that the swash reaches at a turn, before its set varies.
fn wash_shape(turn: f32) -> f32 {
    return pow(max(0.5 + 0.5 * sin(turn - 1.2), 0.0), 1.25);
}

/// The turn at which a swash reaches the farthest up the sand.
const WASH_PEAK_TURN: f32 = 1.2 + 1.5707963;

/// The share of the run-up that the slow set of waves gives at `time`.
fn wash_set(p: vec2f, time: f32, period: f32) -> f32 {
    return 0.78 + 0.22 * sin(time / (period * 5.3) + 1.4 * sin(dot(p, vec2f(0.013, 0.017))));
}

/// The meters that the swash runs up the sand at `time`.
fn wash_reach(p: vec2f, time: f32, period: f32, runUp: f32) -> f32 {
    let turn = shore_turn(p, 0.0, time, period);
    return runUp * wash_set(p, time, period) * wash_shape(turn);
}

/// The farthest height above the waterline that is still wet, in meters: the decaying reach of
/// each recent swash at its peak, the newest at its full height and the older ones less by the
/// drying since.
fn wash_envelope(p: vec2f, time: f32, period: f32, runUp: f32, dry: f32) -> f32 {
    let turn = shore_turn(p, 0.0, time, period);
    let cycles = floor((turn - WASH_PEAK_TURN) / 6.2831853);
    var most = 0.0;
    for (var m = 0; m < 8; m = m + 1) {
        let k = cycles - f32(m);
        let peak = period * ((WASH_PEAK_TURN + 6.2831853 * k - shore_wobble(p)) / 6.2831853);
        let reach = runUp * wash_set(p, peak, period);
        most = max(most, reach * exp(-(time - peak) / dry));
    }
    return most;
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz;
    let uv = (p - material.shoreBox.xy) / material.shoreBox.zw;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) {
        s.alpha = 0.0;
        return s;
    }
    let shore = textureSampleLevel(shoreMap, shoreMapSampler, uv, 0.0);
    // The height of the point above the waterline, in meters.
    let h = -shore.r;
    let period = material.shoreShape.x;
    let runUp = material.shoreShape.w;
    let dry = material.wash.x;
    let now = wash_reach(p, frame.time, period, runUp);
    let envelope = wash_envelope(p, frame.time, period, runUp, dry);
    // The map's border fades the wash so a box's edge never shows.
    let edge = shore_edge(p, material.shoreBox.xy, material.shoreBox.zw);
    // The film that the recent swashes left, and the thin sheet of the swash now.
    let film = (1.0 - smoothstep(envelope - 0.08, envelope + 0.08, h)) * edge;
    let sheet = (1.0 - smoothstep(now - 0.05, now + 0.025, h)) * edge * smoothstep(0.02, 0.1, now);
    // The foam that rides the sheet's leading edge trails a little behind it and stops at the water,
    // so it never draws a line on dry sand.
    let across = h - now;
    let front = smoothstep(-0.22, -0.02, across)
        * (1.0 - smoothstep(-0.02, 0.035, across)) * edge * smoothstep(0.02, 0.1, now);
    let flecks = 0.55 * value2(p * 0.9 + vec2f(frame.time * 0.12, 0.0))
        + 0.45 * value2(p * 2.3 - vec2f(0.0, frame.time * 0.09));
    // A slower noise groups the flecks into patches, so the foam breaks along the front.
    let clumps = value2(p * 0.33 + vec2f(frame.time * 0.05, 1.7));
    let lace = smoothstep(0.42, 0.78, flecks) * smoothstep(0.3, 0.7, clumps);
    let foam = clamp(front * lace * 0.72 + sheet * 0.08 * smoothstep(0.72, 0.95, flecks), 0.0, 1.0);
    // The swash sheet is thinnest at its front and deepens toward the waterline.
    let deep = sheet * (0.3 + 0.7 * (1.0 - smoothstep(now - 0.35, now, h)));
    let cover = clamp(film * material.wash.y + deep * 0.1 + foam * 0.8, 0.0, 1.0);
    if (cover <= 0.001) {
        s.alpha = 0.0;
        return s;
    }
    // The sheet is shallow clear water over the sand: a cool tint that gains a sky sheen at grazing
    // view, with the film's warm tone showing where the swash has drawn back or is thin.
    let shallow = vec3f(0.22, 0.42, 0.52);
    let sky = vec3f(0.5, 0.66, 0.78);
    let grazing = 1.0 - clamp(abs(input.viewDirection.y), 0.0, 1.0);
    let base = mix(material.film.rgb, shallow, deep * 0.45);
    let ripple = 0.72 + 0.56 * value2(p * 0.47 + vec2f(frame.time * 0.21, 3.1));
    let sheen = mix(base, sky, clamp(deep * (0.4 + 0.4 * grazing * grazing) * ripple, 0.0, 1.0));
    s.baseColor = mix(sheen, vec3f(0.8), foam);
    s.roughness = mix(mix(material.film.w, 0.14, deep), 0.55, foam);
    s.alpha = cover;
    return s;
}
