// Ambient occlusion's steps, at a fraction of the render size. Each step is one triangle over its
// target's drawn corner:
//
// - `depth` copies one texel of the depth that the depth prepass left per pixel: the depth of the
//   surface whose occlusion the pixel finds. The MULTISAMPLED build reads sample 0 of a
//   multisampled depth target. The depth binds as unfilterable floats, since compatibility mode
//   reads no depth texture type with textureLoad.
// - `horizon` rebuilds the surface's normal from the depth around it, then searches each of a few
//   slices around the view. It treats each depth sample as a slab of the set thickness deep,
//   cuts the sky in the slice into sectors of equal light, counts the sectors that no slab hides,
//   and writes how open the surface is, with the normal. The shade fades with a sample's distance
//   and across a wide span follows the straight surface through the span's ends, and three samples
//   in a row on one straight surface count as one. It also marches the sun's contact shadows
//   through the depth copy. It writes the occlusion, the normal's x and y, and the contact
//   shadows. The normal faces the camera, so its z follows from x and y.
// - `denoise` blurs over the 5 x 5 texels around each texel, with the weights of three.js's
//   PoissonDenoiseShader: it keeps the taps on the pixel's own surface, by their occlusion, their
//   distance from its plane and their normal. It writes the occlusion beside the depth, which the
//   opaque pass reads (null3d::gtao). The same taps blur the contact shadows, kept to the surface
//   by its plane and normal alone, which smooths the noise of the march's start without bleeding
//   across an object's edge.
//
// A thin object, such as a blade of grass far off, covers a texel or two that no two texels in a row
// continue. Its depth holds no slope, so the normal rebuilt there is false and steep, and the
// surface would hide itself. The horizon step marks such a texel by the sign of its occlusion, and
// the denoise raises it to the mean occlusion of the surfaces around it. A dark dot then does not
// stand on open ground. The floor of a narrow gap lies below the surfaces around it, so it keeps its
// shade. In a thicket no texel around holds a surface either, and the texel keeps its own.
//
// When only contact shadows draw, the same steps run: the horizon step skips the horizon search,
// and the denoise writes no occlusion.
//
// The last step's target holds one value per channel: the occlusion, the depth, the length of a
// reflected ray (written by a step of screen-space reflections, which this step copies through, or
// 0 for none), and the share of the sun that contact shadows let through (1 for all of it).
//
// Contact shadows are short shadows found in the camera's depth. From the surface at each texel, a
// ray goes toward the sun for a short reach. It steps across the depth copy between the ray's two
// ends on the screen, where the depth value changes linearly. A step whose ray lies behind the
// surface that the copy holds, by more than a small bias and less than a thickness, is in shadow.
// They close the lit gap that the cascades' texels and biases leave where small objects meet the
// ground. Each texel jitters its steps with interleaved gradient noise, which the denoise blurs.
//
// Positions are in the camera's view space, from texture coordinates of the render size that count
// from the top left. A texel of the steps stands for the pixel of the scene under its center.
// WebGPU draws a corner into a target's first rows, and WebGL2, which counts rows from the bottom,
// into its last, so the steps turn rows around there. Every read clamps inside the drawn corner.
#import null3d::fullscreen::{triangle}
#import null3d::depth::{toward_camera, view_position}

/// The steps' settings, which the frame builder writes once for all of them.
struct Settings {
    /// The camera's projection matrix, and its inverse.
    projection: mat4x4f,
    inverse_projection: mat4x4f,
    /// xy: the scene's drawn corner in pixels, the render size. zw: the steps' drawn corner.
    corners: vec4f,
    /// xy: the scene depth target's size in pixels. zw: the size of the steps' targets.
    extents: vec4f,
    /// Ambient occlusion's radius, slab thickness, distance exponent and distance falloff.
    horizon: vec4f,
    /// Ambient occlusion's scale, the slices around the view, the steps along each slice, and 1
    /// while the denoise copies screen-space reflections' ray lengths, else 0.
    shape: vec4f,
    /// The denoise's luma and normal phi, then the drawn corner of screen-space reflections' trace
    /// while they draw: the steps' corner, or fewer texels when their scale is below the steps'.
    denoise: vec4f,
    /// xyz: the unit direction toward the sun, in view space. w: how far contact shadows reach, in
    /// meters.
    contact: vec4f,
    /// x: the steps of each contact shadow's march, 0 for none. y: how thick the march takes each
    /// surface of the depth copy to be, in meters. z: 1 while ambient occlusion draws, else 0.
    /// w: a spare.
    march: vec4f,
}

// Binding 1 is the scene's depth target in the depth step, and the steps' copy of the depth in the
// others. Binding 2 is the horizon step's target, which only the denoise reads, and binding 3 the
// target of screen-space reflections' trace, which only the denoise reads, and only while they draw,
// or a blank array while they do not. It binds as an array of layers in either case.
@group(0) @binding(0) var<uniform> settings: Settings;
#ifdef MULTISAMPLED
@group(0) @binding(1) var source: texture_multisampled_2d<f32>;
#else
@group(0) @binding(1) var source: texture_2d<f32>;
#endif
@group(0) @binding(2) var horizons: texture_2d<f32>;
@group(0) @binding(3) var reflections: texture_2d_array<f32>;

const PI: f32 = 3.141592653589793;
/// The side of three.js's magic square, whose numbers turn each pixel's slices.
const NOISE_SIZE: i32 = 5;
/// The slope error or depth gap of a neighbor outside the steps' corner, which no neighbor inside
/// it reaches.
const OUTSIDE: f32 = 1e30;

/// The number at `cell` of three.js's 5 x 5 magic square, from 1 to 25, by the rule that its
/// construction follows. A formula, as some drivers reject a constant array in GLSL.
fn magic_square(cell: vec2i) -> i32 {
    let high = (4 * cell.y + 4 * cell.x + 1) % NOISE_SIZE;
    let low = (3 * cell.y + 4 * cell.x + 3) % NOISE_SIZE;
    return NOISE_SIZE * high + low + 1;
}

@vertex
fn vs(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
    return triangle(vertex);
}

/// A row counted from the top of a drawn corner, as a row of a texture of `rows` rows: the same on
/// WebGPU, and turned around on WebGL2. The same turn maps a texture's row back.
fn turned(row: i32, rows: f32) -> i32 {
#ifdef WEBGL2
    return i32(rows) - 1 - row;
#else
    return row;
#endif
}

/// The texel of the steps' corner that a fragment covers, counted from the corner's top left.
fn corner_texel(position: vec4f) -> vec2i {
    let texel = vec2i(position.xy);
    return vec2i(texel.x, turned(texel.y, settings.extents.w));
}

/// The pixel of the scene that a texel of the steps stands for, from the top left.
fn scene_pixel(texel: vec2i) -> vec2i {
    let at = floor((vec2f(texel) + 0.5) * settings.corners.xy / settings.corners.zw);
    return min(vec2i(at), vec2i(settings.corners.xy) - 1);
}

/// The texture coordinates of the scene pixel that a texel of the steps stands for.
fn texel_uv(texel: vec2i) -> vec2f {
    return (vec2f(scene_pixel(texel)) + 0.5) / settings.corners.xy;
}

/// The depth that the steps' copy holds at a texel, clamped inside the corner.
fn depth_at(texel: vec2i) -> f32 {
    let inside = clamp(texel, vec2i(0), vec2i(settings.corners.zw) - 1);
    return textureLoad(source, vec2i(inside.x, turned(inside.y, settings.extents.w)), 0).x;
}

/// The view-space position of the surface at a texel of the steps.
fn position_at(texel: vec2i) -> vec3f {
    return view_position(texel_uv(texel), depth_at(texel), settings.inverse_projection);
}

@fragment
fn depth(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let pixel = scene_pixel(corner_texel(position));
    let at = vec2i(pixel.x, turned(pixel.y, settings.extents.y));
    return vec4f(textureLoad(source, at, 0).x, 0.0, 0.0, 1.0);
}

/// three.js's computeNormalFromDepth: the normal of the surface at `texel`, from the neighbors on
/// each side whose depths continue the surface's slope best, so edges keep their own side. At the
/// corner's edges the neighbor inside the corner speaks for the surface: a neighbor outside it
/// reads the edge texel's own depth, so it would always look best, and at the right and bottom
/// edges its position is the edge texel's own, which leaves no direction to build a normal from.
/// w is 1 where the surface stands alone: along one axis no two texels in a row on either side
/// continue it within a share of its distance from the camera (`ALONE_GAP`), as on a surface up to
/// two texels wide, so the normal holds no slope of its own. Else 0.
fn rebuilt_normal(texel: vec2i, center: vec3f) -> vec4f {
    let last = vec2i(settings.corners.zw) - 1;
    let c = depth_at(texel);
    let left = depth_at(texel - vec2i(1, 0));
    let right = depth_at(texel + vec2i(1, 0));
    let above = depth_at(texel - vec2i(0, 1));
    let below = depth_at(texel + vec2i(0, 1));
    let left_error =
        select(abs(2.0 * left - depth_at(texel - vec2i(2, 0)) - c), OUTSIDE, texel.x <= 0);
    let right_error =
        select(abs(2.0 * right - depth_at(texel + vec2i(2, 0)) - c), OUTSIDE, texel.x >= last.x);
    let above_error =
        select(abs(2.0 * above - depth_at(texel - vec2i(0, 2)) - c), OUTSIDE, texel.y <= 0);
    let below_error =
        select(abs(2.0 * below - depth_at(texel + vec2i(0, 2)) - c), OUTSIDE, texel.y >= last.y);
    var across = position_at(texel + vec2i(1, 0)) - center;
    if left_error < right_error {
        across = center - position_at(texel - vec2i(1, 0));
    }
    var up = position_at(texel - vec2i(0, 1)) - center;
    if below_error < above_error {
        up = center - position_at(texel + vec2i(0, 1));
    }
    let error = max(min(left_error, right_error), min(above_error, below_error));
    let gap = -center.z - view_distance(texel_uv(texel), c + error);
    let alone = select(0.0, 1.0, gap > ALONE_GAP * -center.z);
    let found = cross(across, up);
    let span = length(found);
    // A corner with no neighbor across an axis leaves the cross product no direction, so the
    // normal is undefined and the occlusion would darken the picture without bound. The surface
    // then faces the camera, as far as the depth can say.
    if !(span > 0.0) {
        return vec4f(toward_camera(center, settings.projection), alone);
    }
    return vec4f(found / span, alone);
}

/// The view-space position of the surface under the sample at `view`, at the sample's own place on
/// the screen, so a flat surface keeps its samples on the search's line. The copy holds each
/// texel's depth at one point of its area. From there to the sample's place, the depth follows
/// `slope`, the change of the searching texel's depth per unit of texture coordinates
/// (`depth_slope`). Depth values change linearly across the screen over a flat surface, so the
/// surface's own samples land on it, and it does not hide itself. A surface at a grazing angle,
/// such as a level sea far from the camera, changes depth by a meter or more across one texel:
/// read at the texel's one depth, half its samples would lie off it toward the camera and occlude
/// it, by an amount that changes with the texels' size and so with the render scale. A sample on
/// another surface moves by at most one texel's worth of the searching surface's slope.
fn surface_under(view: vec3f, slope: vec2f) -> vec3f {
    let clip = settings.projection * vec4f(view, 1.0);
    let ndc = clip.xy / clip.w;
    let uv = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    let texel = vec2i(floor(uv * settings.corners.zw));
    let held = depth_at(texel);
    // The far plane holds no surface, so its depth stays as the copy holds it.
    let depth = select(held + dot(slope, uv - texel_uv(texel)), held, held <= 0.0);
    return view_position(uv, depth, settings.inverse_projection);
}

/// How far above the surface's own plane a sample must lie, as the cosine of its angle from the
/// normal, before it hides anything. The surface's own samples would hide it otherwise.
const SEARCH_BIAS: f32 = 0.01;
/// The share of the radius over which a sample's part of the sky shrinks to nothing, at a distance
/// falloff of 1, as XeGTAO weighs its samples.
const FADE_SHARE: f32 = 0.615;
/// The sectors of a slice's half circle, one for each bit of its mask.
const SECTOR_COUNT: u32 = 32u;
const SECTORS: f32 = f32(SECTOR_COUNT);
/// How far three samples may bend from one straight line and still count as one surface: the sine
/// of the largest angle between the steps from one sample to the next.
const LINE_BEND: f32 = 0.1;
/// How wide a span's arc may be before its fade follows the straight surface through its ends
/// rather than blending the fades at its ends.
const WIDE_SPAN: f32 = 0.8;

/// The light that a surface gathers in a slice, from the camera's direction to a direction at
/// `angle` from it, GTAO's integral with the solid angle in it. `across` and `up` are that
/// direction's unit parts along the slice and toward the camera, and `normal` holds the normal's.
fn gathered(across: f32, up: f32, angle: f32, normal: vec2f) -> f32 {
    let twice = (up * up - across * across) * normal.y + 2.0 * across * up * normal.x;
    return 0.25 * (normal.y + 2.0 * angle * normal.x - twice);
}

/// Where a direction in a slice falls among the light that the surface gathers there, from 0 at one
/// edge of its half circle to 1 at the other, so equal steps hold equal light. `edges` holds the
/// light on each side of the camera's direction. A direction under the surface takes the edge on its
/// own `side`, 1 or -1.
fn light_place(across: f32, up: f32, normal: vec2f, edges: vec2f, side: f32) -> f32 {
    if across * normal.x + up * normal.y <= 0.0 {
        return max(side, 0.0);
    }
    let unit = vec2f(across, up) / length(vec2f(across, up));
    let light = gathered(unit.x, unit.y, atan2(unit.x, unit.y), normal);
    return saturate((edges.x + select(light, -light, across < 0.0)) / (edges.x + edges.y));
}

/// The lowest `count` sectors, as a mask.
fn sectors_below(count: u32) -> u32 {
    return select((1u << min(count, 31u)) - 1u, 0xFFFFFFFFu, count >= 32u);
}

/// How many bits of a mask are set. GLSL ES 3.00 has no function that counts them.
fn bits_set(mask: u32) -> u32 {
    var x = mask - ((mask >> 1u) & 0x55555555u);
    x = (x & 0x33333333u) + ((x >> 2u) & 0x33333333u);
    x = (x + (x >> 4u)) & 0x0F0F0F0Fu;
    return (x * 0x01010101u) >> 24u;
}

/// What the search needs to know of one slice.
struct Slice {
    /// The normal's unit parts along the slice and toward the camera.
    normal: vec2f,
    /// The light on each side of the camera's direction (`light_place`).
    edges: vec2f,
    /// Rounds a part of a sector up or down, which the denoise averages.
    dither: f32,
    /// The texel's own seed for the dither of a partial sector.
    seed: u32,
}

/// How much of an occluder at `reach` from the surface counts: full near the surface and nothing
/// at the radius, over the share of the radius that XeGTAO fades its samples.
fn reach_fade(reach: f32) -> f32 {
    let radius = settings.horizon.x;
    let width = max(FADE_SHARE * settings.horizon.w * radius, 1e-6);
    return saturate((radius - reach) / width);
}

/// A pseudo-random number from a sector and a seed, so that a part of eight hides about that share
/// of a slab's sectors across the denoise's 5 x 5 texels.
fn sector_hash(sector: u32, seed: u32) -> u32 {
    var h = sector * 0x9E3779B9u ^ seed;
    h ^= h >> 16u;
    h *= 0x7FEB352Du;
    h ^= h >> 15u;
    h *= 0x846CA68Bu;
    h ^= h >> 16u;
    return h;
}

/// The steps between a sector hidden whole and one not hidden at all: the share of a set of this
/// many that a partial fade hides, which the hash picks and the denoise averages.
const FADE_STEPS: u32 = 8u;
/// The fade from which a sector hides whole, and below which it hides not at all.
const FADE_FULL: f32 = (f32(FADE_STEPS) - 0.5) / f32(FADE_STEPS);
const FADE_NONE: f32 = 0.5 / f32(FADE_STEPS);

/// The sectors of the sky that a surface hides between `front` and `back`, two places in the slice
/// as seen from the searching texel, on one `side` of the camera's direction. The fade falls from
/// the front face's reach to the back face's across the span. A sector hides whole where the fade
/// is full, not at all where it is nearly nothing, and in between by the share of eighths that its
/// fade calls for. A hash of the sector and the texel picks that share, so that the denoise
/// averages it over its texels. `span` tells this span apart from the others of the same texel in
/// the hash.
fn hidden_sectors(front: vec2f, back: vec2f, in_slice: Slice, side: f32, span: u32) -> u32 {
    let reach_front = length(front);
    let reach_back = length(back);
    let front_fade = reach_fade(reach_front);
    let back_fade = reach_fade(reach_back);
    if max(front_fade, back_fade) <= 0.0
        || dot(front, in_slice.normal) <= SEARCH_BIAS * reach_front
    {
        return 0u;
    }
    let near = light_place(front.x, front.y, in_slice.normal, in_slice.edges, side);
    let far = light_place(back.x, back.y, in_slice.normal, in_slice.edges, side);
    let low_place = min(near, far) * SECTORS;
    let high_place = max(near, far) * SECTORS;
    let low = u32(max(floor(low_place + in_slice.dither), 0.0));
    let high = u32(min(ceil(high_place + in_slice.dither), SECTORS));
    if high <= low {
        return 0u;
    }
    let low_fade = select(back_fade, front_fade, near < far);
    let high_fade = select(front_fade, back_fade, near < far);
    let span_width = high_place - low_place;
    let seed = in_slice.seed ^ (span * 0x9E3779B9u);
    var sectors = 0u;
    var first = low;
    var last = high;
    if span_width <= 1e-5 || low_fade == high_fade {
        let eighths = round(saturate(0.5 * (low_fade + high_fade)) * f32(FADE_STEPS));
        if eighths >= f32(FADE_STEPS) {
            sectors = sectors_below(high) & ~sectors_below(low);
            last = low;
        } else if eighths < 0.5 {
            last = low;
        }
    } else {
        let slope = (high_fade - low_fade) / span_width;
        let anchor = low_place - 0.5;
        let full_at = anchor + (FADE_FULL - low_fade) / slope;
        let some_at = anchor + (FADE_NONE - low_fade) / slope;
        if slope > 0.0 {
            var full_start = high;
            if low_fade >= FADE_FULL {
                full_start = low;
            } else if high_fade >= FADE_FULL {
                full_start = u32(clamp(ceil(full_at), f32(low), f32(high)));
            }
            var some_start = high;
            if low_fade >= FADE_NONE {
                some_start = low;
            } else if high_fade >= FADE_NONE {
                some_start = u32(clamp(ceil(some_at), f32(low), f32(high)));
            }
            sectors = sectors_below(high) & ~sectors_below(full_start);
            first = some_start;
            last = full_start;
        } else {
            var full_end = low;
            if low_fade >= FADE_FULL {
                full_end = high;
                if high_fade < FADE_FULL {
                    full_end = u32(clamp(floor(full_at) + 1.0, f32(low), f32(high)));
                }
            }
            var some_end = low;
            if low_fade >= FADE_NONE {
                some_end = high;
                if high_fade < FADE_NONE {
                    some_end = u32(clamp(floor(some_at) + 1.0, f32(low), f32(high)));
                }
            }
            sectors = sectors_below(full_end) & ~sectors_below(low);
            first = full_end;
            last = some_end;
        }
    }
    if first < last {
        // Only a span with a sector whose fade is partial reaches here. Its directions and line
        // are needed only for those sectors.
        let edge_angle = select(-0.5 * PI, 0.5 * PI, side > 0.0);
        let angle_front = select(
            atan2(front.x, front.y),
            edge_angle,
            dot(front, in_slice.normal) <= 0.0,
        );
        let angle_back =
            select(atan2(back.x, back.y), edge_angle, dot(back, in_slice.normal) <= 0.0);
        let angle_low = select(angle_back, angle_front, near < far);
        let angle_high = select(angle_front, angle_back, near < far);
        // The straight line through the ends. Along it, a direction between the ends meets the
        // line at a distance of the line's distance from the surface over the sine of its angle
        // from the line, so a wide span fades as the surface does, which stays near full until
        // near its far end.
        let between = back - front;
        let apart = length(between);
        let aside = abs(front.x * back.y - front.y * back.x) / max(apart, 1e-6);
        let line_angle = atan2(between.x, between.y);
        let wide = abs(angle_high - angle_low) > WIDE_SPAN && apart > 1e-6;
        // Every texel runs the same count of steps, for the driver reason the contact loop gives:
        // a loop whose count differs between the pixels of a work group runs wrongly on Adreno
        // 830. The sectors outside the span's partial range only pass the test and leave.
        for (var sector = 0u; sector < SECTOR_COUNT; sector++) {
            if sector < first || sector >= last {
                continue;
            }
            let part = select(
                0.5,
                saturate((f32(sector) + 0.5 - low_place) / max(span_width, 1e-4)),
                span_width > 1e-5,
            );
            var fade = mix(low_fade, high_fade, part);
            if wide {
                let angle = mix(angle_low, angle_high, part);
                let reach = aside / max(abs(sin(angle - line_angle)), 1e-5);
                fade = reach_fade(reach);
            }
            let eighths = u32(round(saturate(fade) * f32(FADE_STEPS)));
            if eighths >= FADE_STEPS || sector_hash(sector, seed) % FADE_STEPS < eighths {
                sectors |= 1u << sector;
            }
        }
    }
    return sectors;
}

/// The sectors that three samples in a row hide together, where they lie on one straight surface
/// that rises toward the camera, such as a floor seen along its length. Slabs alone would leave
/// gaps of sky between them. `before` is the sample ahead of the three, or the surface itself: the
/// line reaches back to it where the line has sunk under it by there. `span` names the three's
/// part of the hash that dithers each sector (`hidden_sectors`).
fn joined_sectors(
    before: vec2f,
    a: vec2f,
    b: vec2f,
    c: vec2f,
    in_slice: Slice,
    side: f32,
    span: u32,
) -> u32 {
    let first = b - a;
    let second = c - b;
    let bend = abs(first.x * second.y - first.y * second.x);
    if first.y <= 0.0 || bend >= LINE_BEND * length(first) * length(second) {
        return 0u;
    }
    var mask = hidden_sectors(c, b, in_slice, side, span)
        | hidden_sectors(b, a, in_slice, side, span + 1u);
    if a.y - first.y * (a.x - before.x) / first.x <= before.y {
        mask |= hidden_sectors(a, before, in_slice, side, span + 2u);
    }
    return mask;
}

@fragment
fn horizon(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let texel = corner_texel(position);
    let depth = depth_at(texel);
    if depth <= 0.0 {
        // The far plane, where no surface hides the sky or the sun.
        return vec4f(1.0, 0.0, 0.0, 1.0);
    }
    // A steps' corner one texel wide has no neighbor across that axis, so the normal and the
    // search have no direction there. Such a picture keeps its light rather than darkening whole.
    let size = vec2i(settings.corners.zw);
    if size.x < 2 || size.y < 2 {
        return vec4f(1.0, 0.0, 0.0, 1.0);
    }
    let center = position_at(texel);
    let rebuilt = rebuilt_normal(texel, center);
    let normal = rebuilt.xyz;
    let slope = depth_slope(texel, depth);
    let contact = contact_light(texel, depth, slope);
    if settings.march.z <= 0.0 {
        return vec4f(1.0, normal.xy, contact);
    }
    let noise = (texel % NOISE_SIZE + NOISE_SIZE) % NOISE_SIZE;
    // One texel's turn of the slices, and its shift of the samples along them. The denoise's 5 x 5
    // texels hold each turn once and each shift once, in orders that do not follow each other.
    let turns = f32(NOISE_SIZE * NOISE_SIZE);
    let turn = f32(magic_square(noise)) / turns;
    let shift = (f32(magic_square((noise.yx + vec2i(1, 3)) % NOISE_SIZE)) - 0.5) / turns;
    let radius = settings.horizon.x;
    let exponent = settings.horizon.z;
    let slices = i32(settings.shape.y);
    let steps = i32(settings.shape.z);
    let to_view = toward_camera(center, settings.projection);
    var open = 0.0;
    var total = 0.0;
    for (var slice = 0; slice < slices; slice++) {
        let angle = (f32(slice) + turn) / f32(slices) * PI;
        let direction = vec3f(cos(angle), sin(angle), 0.0);
        let tangent = normalize(direction - to_view * dot(direction, to_view));
        // The normal's parts in the slice. A slice that the normal leans out of holds less of the
        // surface's light, so it counts by the length that is left.
        let leaning = vec2f(dot(normal, tangent), dot(normal, to_view));
        let share = max(length(leaning), 1e-4);
        let in_slice = leaning / share;
        // The slice's half circle ends a right angle to each side of the normal.
        let tilt = atan2(in_slice.x, in_slice.y);
        let edges = vec2f(
            gathered(-in_slice.y, in_slice.x, tilt - 0.5 * PI, in_slice),
            gathered(in_slice.y, -in_slice.x, tilt + 0.5 * PI, in_slice),
        );
        let half_circle = Slice(in_slice, edges, shift, u32(texel.x) * 0x9E3779B9u ^ u32(texel.y) * 0x85EBCA6Bu);
        var hidden = 0u;
        for (var side = 1.0; side >= -1.0; side -= 2.0) {
            var before = vec2f(0.0);
            var a = vec2f(0.0);
            var b = vec2f(0.0);
            for (var step = 0; step < steps; step++) {
                let reach = radius * pow((f32(step) + shift) / f32(steps), exponent);
                let delta = surface_under(center + direction * (side * reach), slope) - center;
                let c = vec2f(dot(delta, tangent), dot(delta, to_view));
                // The surface behind a sample does not show, so the sample stands for a slab.
                let behind = vec2f(c.x, c.y - settings.horizon.y);
                let span = u32(step) * 8u + select(4u, 0u, side < 0.0);
                hidden |= hidden_sectors(c, behind, half_circle, side, span);
                if step >= 2 {
                    hidden |= joined_sectors(before, a, b, c, half_circle, side, span + 1u);
                }
                before = a;
                a = b;
                b = c;
            }
        }
        let light = share * (edges.x + edges.y);
        open += light * (1.0 - f32(bits_set(hidden)) / SECTORS);
        total += light;
    }
    let occlusion = pow(clamp(open / total, 0.0, 1.0), settings.shape.x);
    return vec4f(select(occlusion, -1.0 - occlusion, rebuilt.w > 0.5), normal.xy, contact);
}

/// The occlusion that the horizon step wrote, without the mark of a surface that stands alone: the
/// step writes such a surface's occlusion below zero, one lower than its negative.
fn unmarked(held: f32) -> f32 {
    return select(held, -1.0 - held, held < 0.0);
}

/// The horizon step's occlusion with its mark (`unmarked`), normal's x and y, and contact shadows at
/// a texel, clamped inside the corner.
fn horizon_at(texel: vec2i) -> vec4f {
    let inside = clamp(texel, vec2i(0), vec2i(settings.corners.zw) - 1);
    return textureLoad(horizons, vec2i(inside.x, turned(inside.y, settings.extents.w)), 0);
}

/// The reflected ray's length that screen-space reflections' trace wrote for a texel, or 0 while
/// they draw nothing. A trace on a smaller corner than the steps' wrote one length for each block
/// of the steps' texels, which each texel of the block takes.
fn reflection_at(texel: vec2i) -> f32 {
    if settings.shape.w < 0.5 {
        return 0.0;
    }
    let traced = settings.denoise.zw;
    let at = min(vec2i(floor(vec2f(texel) * traced / settings.corners.zw)), vec2i(traced) - 1);
    return textureLoad(reflections, vec2i(at.x, turned(at.y, settings.extents.w)), 0, 0).z;
}

/// Interleaved gradient noise (Jimenez 2014) at a texel: a value from 0 to 1 that changes from each
/// texel to the next with little low-frequency pattern.
fn gradient_noise(texel: vec2i) -> f32 {
    return fract(52.9829189 * fract(dot(vec2f(texel), vec2f(0.06711056, 0.00583715))));
}

/// The unit normal whose x and y the horizon step wrote. It faces the camera, so its z is positive.
fn unpacked_normal(xy: vec2f) -> vec3f {
    return vec3f(xy, sqrt(max(1.0 - dot(xy, xy), 0.0)));
}

/// The denoise of the horizon step's occlusion at `texel`, whose copied depth is `depth`, then the
/// same taps' blur of its contact shadows. It reads the 5 x 5 texels around `texel`, which hold
/// each of the magic square's turns once, so on an even surface the horizon step's noise averages
/// out whole. three.js's Poisson denoise blurs over a disk twice as wide, turned at each texel by a
/// matrix that is no rotation: it squeezes the disk toward a line whose direction changes from
/// texel to texel, so beside an edge each texel takes a different share of the other surface, and
/// the blur leaves a comb of dots along the edge. The taps keep to the surface by their distance
/// from its plane, within a share of its distance from the camera (`SURFACE_PLANE`), and by their
/// normal, with three.js's phi; the occlusion's taps also by how close their occlusion lies. A
/// surface that stands alone takes the mean occlusion of the taps that do not, where that is
/// brighter. Such a tap lies about as far from the camera (`LEND_REACH`), and its own surface does
/// not pass in front of the texel. Each value is 1 where it does not draw, and at the far plane.
fn blurred(texel: vec2i, depth: f32) -> vec2f {
    let draws = vec2f(settings.march.z, settings.march.x) > vec2f(0.0);
    if depth <= 0.0 || !any(draws) {
        return vec2f(1.0);
    }
    let found = horizon_at(texel);
    let center = position_at(texel);
    let normal = unpacked_normal(found.yz);
    let plane_phi = SURFACE_PLANE * -center.z;
    let luma_phi = settings.denoise.x;
    let normal_phi = settings.denoise.y;
    let open = unmarked(found.x);
    var sums = vec2f(open, found.w);
    // The occlusion of the taps that lend theirs to a surface that stands alone, and their count.
    var lent = vec2f(0.0);
    var totals = vec2f(1.0);
    for (var tap = 0; tap < NOISE_SIZE * NOISE_SIZE; tap++) {
        let other = texel + vec2i(tap % NOISE_SIZE, tap / NOISE_SIZE) - NOISE_SIZE / 2;
        if all(other == texel) {
            continue;
        }
        let held = horizon_at(other);
        let held_normal = unpacked_normal(held.yz);
        let normal_weight = pow(max(dot(normal, held_normal), 0.0), normal_phi);
        let luma_weight = max(1.0 - abs(unmarked(held.x) - open) / luma_phi, 0.0);
        let place = position_at(other);
        let plane = abs(dot(center - place, normal));
        let plane_weight = max(1.0 - plane / plane_phi, 0.0);
        let weights = vec2f(luma_weight, 1.0) * plane_weight * normal_weight;
        sums += vec2f(unmarked(held.x), held.w) * weights;
        totals += weights;
        let lends = held.x >= 0.0
            && abs(place.z - center.z) < LEND_REACH * -center.z
            && dot(center - place, held_normal) > ALONE_GAP * center.z;
        lent += select(vec2f(0.0), vec2f(held.x, 1.0), lends);
    }
    var values = sums / totals;
    // The lent mean only brightens: few taps may lend, and one with a false normal is dark.
    values.x = select(values.x, max(values.x, lent.x / max(lent.y, 1.0)), found.x < 0.0);
    return select(vec2f(1.0), values, draws);
}

/// How far from a surface's plane the denoise still takes a tap, as a share of the surface's
/// distance from the camera. A share keeps the blur on one surface at every scale of scene and
/// distance. A tap on a small object above the surface, such as a pebble on the ground, lies
/// further out, so neither its occlusion nor its shadow bleeds onto the object. The same holds for
/// a face that stands in front of a wall and faces the same way, such as a box's front before the
/// wall behind it. three.js's fixed tolerance of 2 world units takes that face's taps in a scene of
/// a few meters, so the wall's occlusion spreads onto the box and the box's light onto the wall.
const SURFACE_PLANE: f32 = 0.01;
/// How far off a surface's slope its nearer neighbor on an axis may lie before the surface stands
/// alone there, as a share of its distance from the camera. A curved surface stays far below it. As
/// far behind a tap's surface, a texel no longer takes that tap's occlusion.
const ALONE_GAP: f32 = 0.002;
/// How much nearer or farther than a surface that stands alone a tap may lie and still lend its
/// occlusion, as a share of the distance: as far as the opaque pass reads one texel for another.
const LEND_REACH: f32 = 0.03;
/// The share of the march's reach, at its far end, over which a hit's shadow fades out, so each
/// contact shadow ends softly rather than at a hard line.
const CONTACT_FADE: f32 = 0.5;
/// The bias of the march as a share of the surface's distance from the camera: a ray must lie
/// this far behind a surface of the depth copy before it counts as hidden. It covers the depth
/// copy's texels, which each hold the depth at one point of their area.
const CONTACT_BIAS: f32 = 0.004;
/// The share of the depth copy's corner, at each edge, over which contact shadows fade out, as
/// the copy holds no surfaces past its edges.
const CONTACT_EDGE: f32 = 0.05;

/// The distance along the camera's view of the surface at texture coordinates `uv` whose depth
/// value is `depth`.
fn view_distance(uv: vec2f, depth: f32) -> f32 {
    return -view_position(uv, depth, settings.inverse_projection).z;
}

/// The texture coordinates, from the top left, of a point in clip space.
fn clip_uv(clip: vec4f) -> vec2f {
    let ndc = clip.xy / clip.w;
    return vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
}

/// The change of the copied depth per unit of texture coordinates at `texel`, whose copied depth is
/// `depth`. On each axis it takes the neighbour whose depth is nearer, so a surface's edge does not
/// bend it. Depth values change linearly across the screen over a flat surface, so this predicts
/// the depth of the surface between the copy's points. Each axis divides by the distance to the
/// neighbour it took. At the corner's edges the neighbour inside the corner speaks for the surface:
/// a neighbour outside it reads the edge texel's own depth and stands for the edge texel's own
/// pixel, so it would always look nearer and leave no distance to divide by.
fn depth_slope(texel: vec2i, depth: f32) -> vec2f {
    let last = vec2i(settings.corners.zw) - 1;
    let x = vec2i(1, 0);
    let y = vec2i(0, 1);
    let left = depth - depth_at(texel - x);
    let right = depth_at(texel + x) - depth;
    let up = depth - depth_at(texel - y);
    let down = depth_at(texel + y) - depth;
    let left_gap = select(abs(left), OUTSIDE, texel.x <= 0);
    let right_gap = select(abs(right), OUTSIDE, texel.x >= last.x);
    let up_gap = select(abs(up), OUTSIDE, texel.y <= 0);
    let down_gap = select(abs(down), OUTSIDE, texel.y >= last.y);
    let uv = texel_uv(texel);
    let across = select(
        right / (texel_uv(texel + x).x - uv.x),
        left / (uv.x - texel_uv(texel - x).x),
        left_gap < right_gap,
    );
    let along = select(
        down / (texel_uv(texel + y).y - uv.y),
        up / (uv.y - texel_uv(texel - y).y),
        up_gap < down_gap,
    );
    // A corner one texel across or down has no neighbour on that axis, and so no slope along it.
    return select(vec2f(0.0), vec2f(across, along), last > vec2i(0));
}

/// The share of the sun that reaches the surface at `texel`, whose copied depth is `depth` and
/// whose depth slope is `slope` (`depth_slope`), past its contact shadows: 1 for all of it, and 1
/// where contact shadows do not draw.
fn contact_light(texel: vec2i, depth: f32, slope: vec2f) -> f32 {
    let steps = u32(settings.march.x);
    if steps == 0u || depth <= 0.0 {
        return 1.0;
    }
    let corner = settings.corners.zw;
    let start = position_at(texel);
    let to_sun = settings.contact.xyz;
    // A ray toward the camera stops short of the camera's plane, where it would leave the view.
    var reach = settings.contact.w;
    if to_sun.z > 0.0 {
        reach = min(reach, -0.9 * start.z / to_sun.z);
    }
    let near = settings.projection * vec4f(start, 1.0);
    let far = settings.projection * vec4f(start + to_sun * reach, 1.0);
    let first = clip_uv(near);
    let last = clip_uv(far);
    let depths = vec2f(near.z / near.w, far.z / far.w);
    let thickness = settings.march.y;
    let bias = CONTACT_BIAS * -start.z;
    let jitter = gradient_noise(texel);
    // Every texel runs the same steps, as the step count comes from the settings: a loop whose
    // count differs between the pixels of a work group runs wrongly on Adreno 830's driver.
    var shadow = 0.0;
    for (var k = 0u; k < steps; k++) {
        let t = (f32(k) + jitter) / f32(steps);
        let uv = mix(first, last, t);
        let inside = all(uv >= vec2f(0.0)) && all(uv < vec2f(1.0));
        // The copy holds each texel's depth at one point. Toward the ray's own point, the depth
        // follows the start's slope, so a flat surface at a grazing angle does not hide the ray.
        let at = vec2i(floor(uv * corner));
        let held = depth_at(at);
        let surface = held + dot(slope, uv - texel_uv(at));
        let gap = view_distance(uv, mix(depths.x, depths.y, t)) - view_distance(uv, surface);
        let hidden = inside && held > 0.0 && gap > bias && gap < thickness;
        let strength = 1.0 - smoothstep(1.0 - CONTACT_FADE, 1.0, t);
        shadow = max(shadow, select(0.0, strength, hidden));
    }
    // Toward the copy's edges, where the ray may leave the surfaces it holds, the shadow fades.
    let edges = min(min(last, 1.0 - last), min(first, 1.0 - first));
    let edge = saturate(min(edges.x, edges.y) / CONTACT_EDGE);
    return 1.0 - shadow * edge;
}

@fragment
fn denoise(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let texel = corner_texel(position);
    let depth = depth_at(texel);
    let values = blurred(texel, depth);
    return vec4f(values.x, depth, reflection_at(texel), values.y);
}
