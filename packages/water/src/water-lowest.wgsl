// The water's surface in the lowest quality tier: long waves that the current carries, flecks of foam
// round the stones, a single sharp mirror of the banks and the sky, caustics on the bed, and a shore
// that fades where the bed rises to meet the surface. The tier keeps the surface cheap enough for a
// weak GPU to build and draw: no cone gather of the mirror, no white-water strands or bubble lace,
// no bent view of the bed, no state grid, no rain rings and no ripples that the air raises. The four
// presets draw the fuller surface in water.wgsl.
#import null3d::air::{WIND_FULL_HEIGHT, WindAir, wind_reading, wind_steady, wind_surge}
#import null3d::color::{luminance}
#import null3d::noise::{lattice, to_unit, value2}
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

/// The mean brightness of the caustics over a wide area, at any ridge once it is evened: the ridges'
/// mean, 0.114 at a power of 14, times the mean of the patches that brighten and dim them.
const CAUSTIC_MEAN: f32 = 0.077;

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

const MIRROR_SLOPE: f32 = 0.08;

/// The distance in front of the camera of a depth value, as sceneDistance converts the copy's.
fn distance_of(depth: f32) -> f32 {
    let near = engine_frame.camera_range.x;
    let far = engine_frame.camera_range.y;
    if engine_frame.camera_position.w > 0.5 {
        return near * far / (near + depth * (far - near));
    }
    return far - depth * (far - near);
}

/// The color of the mirror at `uv`: one tap at the surface's own reflection, so the tier draws a
/// sharp mirror with no gather and no loop.
fn mirror_at(uv: vec2f) -> vec3f {
    return textureSampleLevel(mirror, mirrorSampler, uv, 0.0).rgb;
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz;
    let footprint = max(length(dpdx(p)), length(dpdy(p)));
    let j = junction(p, body_of(input.uv));
    // Where two meshes overlap, only the body that the junction map names draws the point.
    if j.x < 0.5 {
        discard;
    }
    let share = j.y;
    let current = current_of(input.uv, input.uv1);
    let w = shared_waves(p, frame.time, current, share, true, footprint);
    let slope = w.yz;
    s.normal = normalize(vec3f(-slope.x, 1.0, -slope.y));
    let clip = camera.viewProjection * vec4f(input.relativePosition, 1.0);
    let mirrorUv = reflection_uv(clip, slope * MIRROR_SLOPE);
    s.reflection = vec4f(mirror_at(mirrorUv), 1.0);
    // The water's depth: the gap between the sheet and the geometry behind the pixel along the view
    // ray, from the copy of the opaque scene's depth, or the bed that the shapes describe.
    let place = input.fragCoord.xy / frame.resolution;
    let gap = max(sceneDistance(place) - distance_of(input.fragCoord.z), 0.0);
    let depth = mix(
        gap * abs(input.viewDirection.y),
        max(input.vertexColor.a, 0.0),
        bed_from_shape(),
    );
    let grazing = 1.0 - smoothstep(0.08, 0.4, abs(input.viewDirection.y));
    s.thickness = max(mix(depth, gap, view_path() * grazing), 0.02);
    // Shallow water at the edges carries a little foam.
    let edgeFoam = (1.0 - smoothstep(0.0, 0.05, depth)) * smoothstep(0.0, 0.03, w.x + 0.012);
    // Foam around the stones: the map holds how near each point lies to a stone, and moving noise
    // breaks it into flecks that the current carries away.
    let foamUv = (p - material.foamOrigin) / material.foamSize;
    let near = textureSampleLevel(foamMap, foamMapSampler, foamUv, 0.0).r;
    var flecks = foam_flecks(p, current.xy * current.z, frame.time, footprint);
    if share < 1.0 {
        flecks = mix(foam_flecks(p, vec2f(0.0), frame.time, footprint), flecks, share);
    }
    let foamEdge = mix(0.24, 0.14, smoothstep(0.004, 0.03, footprint));
    let stoneFoam = smoothstep(0.71 - foamEdge, 0.71 + foamEdge, near * (0.205 + 0.95 * flecks));
    let foam = min(max(edgeFoam, stoneFoam) * foam_opacity(), 1.0);
    s.baseColor = mix(s.baseColor, vec3f(1.0), foam);
    s.roughness = mix(s.roughness, 0.6, foam);
    if !input.frontFacing {
        // Seen from under the water: the world above shows through the surface overhead.
        s.normal = -s.normal;
        let overhead = max(input.viewDirection.y * -1.0, 0.0);
        let window = smoothstep(WINDOW - 0.05, WINDOW + 0.05, overhead);
        s.reflection = vec4f(0.0);
        s.thickness = 0.05;
        s.transmission = mix(0.8, 1.0, window) * (1.0 - 0.9 * foam);
        s.baseColor = mix(vec3f(0.08, 0.16, 0.15), s.baseColor, window);
        s.alpha = 1.0;
        return s;
    }
    // The caustics show on the bed, under clear water that is not too deep, and not under foam.
    let bed = p + w.yz * depth * 0.6;
    let reach = smoothstep(0.02, 0.15, depth) * exp(-depth * 1.4) * (1.0 - foam);
    let ridge = clamp(0.04 / max(footprint, 1e-4), 2.0, 14.0);
    let even = (ridge + 1.0) / 15.0;
    var light = caustics(bed, frame.time, current.xy * current.z, ridge) * even;
    light = mix(CAUSTIC_MEAN, light, 1.0 - smoothstep(0.025, 0.07, footprint));
    s.emissive += material.caustics * light * reach;
    s.transmission = 1.0 - 0.9 * foam;
    // The soft shore: the water fades to nothing as its gap to the bed closes.
    s.alpha = smoothstep(0.0, shore_softness(), gap);
    return s;
}
