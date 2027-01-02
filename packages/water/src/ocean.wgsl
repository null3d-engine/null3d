// The ocean's surface: the heights that the transform chain wrote, summed over the bands and sampled
// at each band's own scale, give the waves that move the surface's vertices and the slopes that light
// it. A mirror of the sky and the far shore bends with those slopes, foam breaks on the crests, and
// the water fades where the bed behind it rises to meet the surface. Each band is a layer of the
// texture that `bands.wgsl` writes: red holds its height in meters, and green and blue its slopes.
#import null3d::noise::{value2}
#import null3d::reflection::{reflection_uv}

struct Uniforms {
    // The meters that one tile of each band covers, in band order.
    tiles: vec3f,
    // The height at which foam starts to break, in meters.
    foam: f32,
    // The bands that the sea holds: two or three.
    count: f32,
    // The meters of the gap to the bed over which the water fades to nothing at a shore.
    softness: f32,
    // The layer of the state grid's texture that holds the state that its last run wrote.
    stateLayer: f32,
    // 0 for the sea's own mesh that follows the camera, and 1 for the add-on's finer mesh along
    // the shore, which cross-fade where the shallow water ends.
    surf: f32,
    // The linear color of the light that deep water scatters back, and the meters of depth over which
    // it takes over from the bed. A distance of 0 leaves it out.
    body: vec4f,
    // How fast the water takes each color out of the bed's light, as a rate for each meter.
    absorption: vec3f,
    // How strongly a low sun shines through the tops of the waves. It fills the last place of the
    // absorption's group of four, so the row stays within the 28 floats that four textures leave.
    glow: f32,
    // The world point and the size in meters that the state grid covers, or a size of zero when the
    // sea has none. The grid's texel size comes from its texture's dimensions.
    stateBox: vec4f,
    // The world point and the size in meters that the shore map covers, or a size of zero when the
    // sea has no shore.
    shoreOrigin: vec2f,
    shoreSize: vec2f,
    // The shore's breakers: seconds between them, the height at the break in meters, the depth at
    // which they break in meters, and the meters that the swash runs up the sand.
    shoreShape: vec4f,
}

// The three bands of the sea, a layer each, and the mirror of the scene above the water.
var bands: texture_2d_array<f32>;
var mirror: texture_2d<f32>;
// The state grid: height, velocity, foam thickness and foam age. It keeps two states, so its layer
// holds the one that the last run wrote.
var surfaceState: texture_2d_array<f32>;
// The shore map: depth in meters in red, and the swell's travel time from the waterline in seconds
// in green.
var shoreMap: texture_2d<f32>;

/// The state grid at a world point, or zero when the sea has no grid or the point lies outside it.
fn state_sample(p: vec2f) -> vec4f {
    if (material.stateBox.z <= 0.0) { return vec4f(0.0); }
    let uv = (p - material.stateBox.xy) / material.stateBox.zw;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { return vec4f(0.0); }
    return textureSampleLevel(surfaceState, surfaceStateSampler, uv, i32(material.stateLayer), 0.0);
}

/// The state grid's texel size along x and z, in meters. A grid without one keeps zero.
fn state_cell() -> vec2f {
    if (material.stateBox.z <= 0.0) { return vec2f(0.0); }
    return material.stateBox.zw / vec2f(textureDimensions(surfaceState).xy);
}

/// The least fall of a view that enters a wave near the eye's own height.
const LEAST_FALL: f32 = 0.1;

/// The color that a meter or two of clear water leaves in the sun's light: red leaves first.
const GLOW_COLOR: vec3f = vec3f(0.28, 1.0, 0.72);

/// How much of the sun's light comes out of a wave toward the eye, from 0 to 1. The sun enters a wave
/// on its far side, so the light shows where the eye looks toward the sun, on the side of the wave
/// that turns away from it. The top is thin, so most of the light leaves there. A sun that stands
/// high shines down into the deep, and lights no top from behind.
fn wave_glow(height: f32, slope: vec2f, view: vec3f, sun: vec3f) -> f32 {
    let level = length(sun.xz);
    if (sun.y <= 0.0 || level < 1e-3) { return 0.0; }
    let ahead = sun.xz / level;
    let toward = pow(max(dot(-view, sun), 0.0), 3.0);
    // The surface's slope along the sun's way: above zero on the side that turns away from the sun.
    let away = smoothstep(-0.05, 0.4, dot(slope, ahead));
    let top = smoothstep(-0.15, 0.9, height / max(material.foam, 0.05));
    // The light goes evenly as the sun touches the horizon.
    return toward * away * top * top * level * smoothstep(0.0, 0.03, sun.y);
}

/// The meters that a band's tile covers.
fn band_tile(band: u32) -> f32 {
    if (band == 0u) { return material.tiles.x; }
    if (band == 1u) { return material.tiles.y; }
    return material.tiles.z;
}

/// Where a world point reads a band's texture, wrapping around the tile. The texture repeats the
/// tile's first row and column past its last ones, so the filter blends across the tile's edge.
fn band_uv(p: vec2f, band: u32) -> vec2f {
    let size = vec2f(textureDimensions(bands));
    return (fract(p / band_tile(band)) * (size - 1.0) + 0.5) / size;
}

/// A band's height at a world point, in meters.
fn band_height(p: vec2f, band: u32) -> f32 {
    return textureSampleLevel(bands, bandsSampler, band_uv(p, band), band, 0.0).x;
}

/// How the crest foam breaks into clumps at a world point and a time, from 0 to 1. Each octave
/// turns a different way from the world's axes, and the coarse one bends the fine one, so the
/// foam tears into irregular clumps instead of squares that line up with the world.
fn crest_flecks(p: vec2f, t: f32) -> f32 {
    let turn = mat2x2f(0.866, 0.5, -0.5, 0.866);
    let q = p + vec2f(t * 0.18, -t * 0.09);
    let a = turn * q * 0.7;
    let bend = vec2f(value2(a * 0.5 + vec2f(3.3, 1.7)), value2(a * 0.5 + vec2f(9.1, 5.2))) - vec2f(0.5);
    let b = mat2x2f(0.766, -0.643, 0.643, 0.766) * q * 1.9 + bend * 1.5 + vec2f(7.0, 3.1);
    return 0.55 * value2(a) + 0.45 * value2(b);
}

/// The sea's height at a world point, in meters, and the slopes along x and z that the bands add.
fn sea(p: vec2f) -> vec3f {
    var height = 0.0;
    var slope = vec2f(0.0);
    for (var band = 0u; band < u32(material.count); band = band + 1u) {
        let texel = textureSampleLevel(bands, bandsSampler, band_uv(p, band), band, 0.0);
        height += texel.x;
        slope += texel.yz;
    }
    return vec3f(height, slope);
}

/// The shore map at a world point: depth and travel time. A sea without a shore, or a point
/// outside its map, reads a depth far past the break.
fn shore_at(p: vec2f) -> vec4f {
    if (material.shoreSize.x <= 0.0) { return vec4f(1e3, 0.0, 0.0, 0.0); }
    let uv = (p - material.shoreOrigin) / material.shoreSize;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { return vec4f(1e3, 0.0, 0.0, 0.0); }
    return textureSampleLevel(shoreMap, shoreMapSampler, uv, 0.0);
}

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

fn vertexOffset(input: VertexInput) -> vec3f {
    // The mesh holds the camera's own place, so a vertex's world place is the object's origin with
    // the vertex's place in the mesh.
    let p = object.position.xz + input.position.xz;
    var height = 0.0;
    for (var band = 0u; band < u32(material.count); band = band + 1u) {
        height += band_height(p, band);
    }
    if (material.shoreSize.x > 0.0) {
        let shore = shore_at(p);
        height += shore_wave(p, shore.r, shore.g, frame.time, material.shoreShape)
            * shore_edge(p, material.shoreOrigin, material.shoreSize);
    }
    return vec3f(0.0, height, 0.0);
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

/// The meters of depth that the view gains for each meter it travels past a surface that lies `drop`
/// meters under the eye, for a direction that climbs by `climb`. A level view gains none, so a wave
/// as high as the eye would turn clear in a line across it. Water bends the view downward there, so
/// near and above the eye's height the fall keeps a least value.
fn fall_of(climb: f32, drop: f32) -> f32 {
    return max(abs(climb), LEAST_FALL * (1.0 - smoothstep(0.25, 0.75, drop)));
}

/// The gap along the view between the water and the scene behind it at `spot`, a place in the picture
/// in pixels, below 0 for a thing before the water.
///
/// `own` is the water's place and depth value in the pixel that asks, and `slope` the change of that
/// value from pixel to pixel. The value changes evenly over a flat sheet, so it gives the water's own
/// distance at each place.
fn gap_at(spot: vec2f, own: vec3f, slope: vec2f) -> f32 {
    let water = distance_of(max(own.z + dot(slope, spot - own.xy), 0.0));
    return sceneDistance(spot / frame.resolution) - water;
}

/// The gap between the water and the scene behind it at `spot` in y, with the least gap in x and the
/// greatest in z of the five at that place and at the four pixels beside it. Where a thing stands out
/// of the water at one of the five, y holds the greatest gap: a pixel on that thing's outline holds
/// some of the ground behind it. A thin thing under the water keeps its own gap, so it stays in sight.
fn ground_gap(spot: vec2f, own: vec3f, slope: vec2f) -> vec3f {
    var least = 1e9;
    var most = -1e9;
    var here = 0.0;
    for (var tap = 0; tap < 5; tap++) {
        let side = select(-1.0, 1.0, (tap & 1) == 1) * select(0.0, 1.0, tap > 0);
        let gap = gap_at(spot + select(vec2f(0.0, side), vec2f(side, 0.0), tap < 3), own, slope);
        here = select(here, gap, tap == 0);
        least = min(least, gap);
        most = max(most, gap);
    }
    return vec3f(least, select(here, most, least < 0.0), most);
}

/// The gap that belongs to the picture's color at `spot`, where `gaps` are the gaps around it and
/// `onward` is the way on screen in which the water bends the view.
///
/// The picture's color blends all of a pixel, and its depth comes from one point in it. So on the
/// last pixel of a hull under the water, the color can be the bed's far behind while the depth is the
/// hull's, and the bed would shine there as if hardly any water lay over it. Where the ground falls
/// away on the far side of the place, this takes the far ground's gap. A thing no wider than two
/// pixels keeps its own, or it would vanish.
fn lit_gap(spot: vec2f, gaps: vec3f, onward: vec2f, own: vec3f, slope: vec2f) -> f32 {
    let far = gaps.y + GROUND_FALL;
    if gaps.z < far {
        return gaps.y;
    }
    let beyond = gap_at(spot + onward, own, slope);
    let before = max(gap_at(spot - onward, own, slope), gap_at(spot - 2.0 * onward, own, slope));
    return select(gaps.y, beyond, beyond > far && before < far);
}

/// The place in the picture, in pixels, that the view reaches from the water at `relative` after it
/// runs `way`, both in meters from the camera's axes.
fn seen_place(relative: vec3f, way: vec3f) -> vec2f {
    let end = camera.viewProjection * vec4f(relative + way, 1.0);
    return (vec2f(0.5) + vec2f(0.5, -0.5) * end.xy / end.w) * frame.resolution;
}

/// The depth of water, in meters, that the bend of the view nears as the bed falls away.
const BEND_DEPTH: f32 = 0.3;
/// How much air and water bend light where they meet: the speed of light in water over that in air.
const INTO_WATER: f32 = 0.75;
/// The depth of water, in meters, under which the water's color takes its depth from the place that
/// the bent view shows. Deeper water takes its own, unless the view lands on a thing closer to the
/// surface than this.
const CLOSE_GROUND: f32 = 2.0;
/// The change of the gap behind the water from one pixel to the next, in meters, that marks the edge
/// of a thing before far ground.
const GROUND_FALL: f32 = 2.0;

/// The halvings of the search for a rim that the bent view meets, and the pixels before that rim that
/// count as the rim itself. The picture is read smoothly, so a view that ends closer mixes in the thing.
const RIM_HALVES: i32 = 6;
const RIM_BLUR: f32 = 1.5;

/// The meters of a view's way through the water, at most `bend`, that never reach a thing that stands
/// out of the water. The view that lands on such a thing misses the ground, which the thing hides
/// there. So from twice the bend away from the thing's rim, the view goes half the way to the rim.
/// The ground then spreads out evenly up to the rim, with no line across it. `relative` is the water's
/// place from the camera, and `ray` the bent view.
fn bend_beside(relative: vec3f, ray: vec3f, bend: f32, own: vec3f, slope: vec2f) -> f32 {
    let reach = seen_place(relative, ray * (2.0 * bend));
    // A bend of less than a pixel moves nothing that shows, so it needs no look at the scene.
    let moved = length(reach - own.xy);
    if moved < 2.0 {
        return bend;
    }
    if gap_at(reach, own, slope) >= 0.0
        && gap_at(seen_place(relative, ray * bend), own, slope) >= 0.0 {
        return bend;
    }
    var clear = 0.0;
    var hidden = 2.0 * bend;
    for (var half = 0; half < RIM_HALVES; half++) {
        let middle = 0.5 * (clear + hidden);
        if gap_at(seen_place(relative, ray * middle), own, slope) < 0.0 {
            hidden = middle;
        } else {
            clear = middle;
        }
    }
    let blur = RIM_BLUR * 2.0 * bend / moved;
    return 0.5 * max(clear - blur, 0.0);
}

fn surface(input: SurfaceInput) -> Surface {
    // The depth's change from pixel to pixel belongs to the whole fragment's flow: read it before
    // the shore's early leave.
    let slope = vec2f(dpdx(input.fragCoord.z), dpdy(input.fragCoord.z) * dpdy(input.fragCoord.y));
    let p = input.worldPosition.xz;
    let shoreOn = material.shoreSize.x > 0.0;
    var shore = vec4f(1e3, 0.0, 0.0, 0.0);
    var shallow = 1.0;
    var shoreCover = 1.0;
    if (shoreOn) {
        shore = shore_at(p);
        // The sea's own mesh hands the shallow water to the add-on's finer surf mesh, and the two
        // cross-fade over the depth past the break.
        shallow = smoothstep(material.shoreShape.z, material.shoreShape.z + 1.5, shore.r);
        shoreCover = select(shallow, 1.0 - shallow, material.surf > 0.5);
    }
    // The sea's own mesh leaves out the shallow band before the costly depth and mirror reads.
    if shoreCover <= 0.0 {
        var empty = defaultSurface(input);
        empty.alpha = 0.0;
        return empty;
    }
    var s = defaultSurface(input);
    let wave = sea(p);
    let grid = state_sample(p);
    var waveSlope = vec2f(wave.y, wave.z);
    // The state grid adds the short ripples and wakes that its pushes made, from the slope of its
    // height across the two grid axes.
    if (material.stateBox.z > 0.0) {
        let cell = state_cell();
        let left = state_sample(p - vec2f(cell.x, 0.0)).r;
        let right = state_sample(p + vec2f(cell.x, 0.0)).r;
        let down = state_sample(p - vec2f(0.0, cell.y)).r;
        let up = state_sample(p + vec2f(0.0, cell.y)).r;
        waveSlope += vec2f((right - left) / max(2.0 * cell.x, 1e-4), (up - down) / max(2.0 * cell.y, 1e-4));
    }
    // The normal faces the eye. One that points away from an eye under the water would light the
    // surface at its most grazing angle, and turn it into a mirror.
    s.normal = normalize(vec3f(-waveSlope.x, 1.0, -waveSlope.y)) * select(-1.0, 1.0, input.frontFacing);
    let seen = below_eye(input.relativePosition);
    let clip = camera.viewProjection * vec4f(seen, 1.0);
    let still = reflection_uv(clip, vec2f(0.0));
    let rise = to_horizon(seen, still);
    let place = input.fragCoord.xy / frame.resolution;
    let distance = distance_of(input.fragCoord.z);
    let seen_at = in_view(hold_below(waveSlope * 0.06, rise), rise, place, distance);
    let mirrorUv = still + off_the_shore(rise) + seen_at.xy;
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, mirrorUv, 0.0).rgb, seen_at.z);
    // The water's depth: the gap between the sheet and the geometry behind the pixel along the view
    // ray, from the copy of the opaque scene's depth.
    // On the outline of a thing that stands out of the water, a pixel holds some of the thing and some
    // of the water, and the copy of the depth may keep the thing's alone: its side over the water, or
    // the part close under it, where the water would fade as at a shore.
    let own = vec3f(input.fragCoord.xy, input.fragCoord.z);
    var gap = sceneDistance(place) - distance;
    // Over even ground close under the surface the view barely bends, so the water's color takes the
    // same depth, and needs no look at the place where the view lands.
    var even = false;
    let ray = refract(-input.viewDirection, s.normal, INTO_WATER);
    let aside = seen_place(input.relativePosition, ray * BEND_DEPTH) - own.xy;
    let onward = aside / max(length(aside), 1e-4);
    if gap < material.softness {
        let gaps = ground_gap(own.xy, own, slope);
        even = gaps.x >= 0.0 && gaps.z < gaps.y + GROUND_FALL;
        gap = max(lit_gap(own.xy, gaps, onward, own, slope), 0.0);
    }
    let fall = fall_of(input.viewDirection.y, -input.relativePosition.y);
    let depth = gap * fall;
    // Seen from below, what lies behind the surface is air, which takes no light away.
    // The bend levels off with depth. A boat stands meters over the bed, and a bend by the whole depth
    // would land on it from far around, and draw its outline and the bed behind it a second time.
    let bend = BEND_DEPTH * (1.0 - exp(-depth / BEND_DEPTH));
    s.thickness = 0.0;
    if input.frontFacing {
        s.thickness = max(bend_beside(input.relativePosition, ray, bend, own, slope), 0.02);
    }
    // The water's color belongs to the place whose light the bent view shows: where it lands, or the
    // pixel itself where it lands beside a thing before the water. The picture there blends with the
    // pixels beside it, so along a hull the bed's light reaches pixels whose own depth is the hull's.
    var colored = depth;
    let landing = seen_place(input.relativePosition, ray * s.thickness);
    // How far the color belongs to the pixel's own depth: only where the water is deep there and where
    // the view lands. One look at the landing place finds a rope or a fish close under the surface.
    var deep = smoothstep(0.5 * CLOSE_GROUND, CLOSE_GROUND, depth);
    if input.frontFacing && !even && deep > 0.0 {
        deep = min(deep, smoothstep(0.5 * CLOSE_GROUND, CLOSE_GROUND, gap_at(landing, own, slope) * fall));
    }
    if input.frontFacing && !even && deep < 1.0 {
        let gaps = ground_gap(landing, own, slope);
        var light = gaps.y;
        if gaps.x >= 0.0 {
            light = lit_gap(landing, gaps, onward, own, slope);
        }
        colored = mix(max(light, 0.0) * fall, depth, deep);
    }
    // Foam breaks on the crests: the noise tears the line into clumps, and the foam gathers into a
    // sheet where the crest is high and thins to flecks toward its edges.
    let crest = smoothstep(material.foam, material.foam * 1.7, wave.x);
    var crestFoam = 0.0;
    if (crest > 0.0) {
        crestFoam = smoothstep(0.44, 1.0, crest * (0.3 + 0.85 * crest_flecks(p, frame.time)));
    }
    // The state grid's foam and the shore's breakers keep their own flecks, which only they read.
    var flecks = 0.0;
    if (material.stateBox.z > 0.0 || shoreOn) {
        flecks = 0.55 * value2(p * 0.7 + vec2f(frame.time * 0.15, 0.0))
            + 0.45 * value2(p * 1.9 - vec2f(0.0, frame.time * 0.11));
    }
    let aged = 1.0 - 0.25 * smoothstep(1.5, 6.0, grid.a);
    // The foam band matches the river's: foam shows where a push's own foam passes about 0.35.
    let memoryFoam = smoothstep(0.2, 0.5, grid.b * aged * (0.35 + 0.65 * flecks));
    var breaker = 0.0;
    if (shoreOn) {
        breaker = shore_break(p, shore.r, shore.g, frame.time, material.shoreShape)
            * shore_edge(p, material.shoreOrigin, material.shoreSize);
    }
    let shoreFoam = smoothstep(0.3, 0.8, breaker * (0.45 + 0.55 * flecks));
    let foam = max(max(crestFoam, memoryFoam), shoreFoam);
    // The tint colors the light that passes through the water, and foam covers it.
    s.transmissionColor = mix(s.baseColor, vec3f(0.82), foam);
    if input.frontFacing {
        // The light still takes the color of the whole depth, past the part that bends the view.
        s.transmissionColor *= exp(-material.absorption * max(colored - s.thickness, 0.0));
    }
    // Water scatters light back as it deepens, so the deep hides its bed behind a color of its own,
    // which the scene's lights light as they light any other surface. The two colors stay apart, so
    // half-clear water shows its own dark color over the bed's light. Seen from below, the surface
    // scatters nothing over the air behind it.
    let cover = 0.8 * foam;
    s.transmission = 1.0 - cover;
    s.baseColor = mix(s.baseColor, vec3f(0.82), foam);
    if material.body.w > 0.0 && input.frontFacing {
        // The shallows stay clear and the deep closes over, faster than an even haze would.
        let clear = exp(-pow(colored / material.body.w, 1.5));
        // The water's own light replaces the bed's in each color by itself, as fast as the water takes
        // that color away. Red leaves first, and the deep's red is there by then, so no band of depth
        // holds less red than the deep.
        let passes = clear * exp(-material.absorption * colored);
        // Foam covers its share of that light with its own. The engine lights the base color by the
        // share that does not pass, so the sum of both is divided by that share, once. Thin foam
        // over the shallows then lies between the water and thick foam, in brightness and in tint.
        s.transmission *= clear;
        let scattered = mix(material.body.rgb * (1.0 - passes), vec3f(0.82), cover);
        s.baseColor = scattered / max(1.0 - s.transmission, 0.001);
    }
    s.roughness = mix(s.roughness, 0.55, foam);
    // The frame's sun is already exposed, and the engine exposes a surface's own light once more.
    if material.glow > 0.0 && input.frontFacing {
        let through = wave_glow(wave.x, wave.yz, input.viewDirection, -engine_frame.sun_direction.xyz);
        s.emissive += GLOW_COLOR * engine_frame.sun_color.rgb
            * (material.glow * through * (1.0 - foam) / max(engine_frame.output.exposure, 1e-9));
    }
    // The soft shore: the water fades to nothing as its gap to the bed closes, so its edge lies in a
    // band against the bed rather than on the mesh's own edge. Where a shore exists, the sea draws
    // first with enough coverage that the surf drawn over it brings the pair to one pixel's cover.
    let gapAlpha = smoothstep(0.0, material.softness, gap);
    if (shoreOn) {
        let under = gapAlpha * shallow / max(1.0 - gapAlpha * (1.0 - shallow), 1e-4);
        let over = gapAlpha * (1.0 - shallow);
        s.alpha = select(under, over, material.surf > 0.5);
    } else {
        s.alpha = gapAlpha;
    }
    return s;
}
