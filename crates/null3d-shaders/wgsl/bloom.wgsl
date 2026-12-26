// One step of bloom's mip chain: one triangle over the step's corner of its target, which samples
// its source with a linear filter.
//
// The first step down reads the scene color. It limits each read to what a 16-bit float holds, keeps
// the part of it that passes the threshold, and holds back a small light brighter than that. It weighs the
// reads by a tent around the target's pixel, two of its pixels wide. The tents of the pixels side by
// side add up to one everywhere, and the reads take each source pixel once. So a small bright light
// adds as much to the glow wherever it lies, and its glow does not flicker as it moves.
//
// Each later step down reads the level above with Jimenez's 13-tap filter (Call of Duty: Advanced
// Warfare): four groups of four taps around the pixel and one group of the inner four, which read
// the source at half a target pixel apart.
//
// A step up reads the level below with a 3x3 tent, one of its texels apart, and returns that light
// times the step's mix, with the mix as alpha. The pipeline blends it over the target's own level
// with premultiplied blending, so the level keeps the rest of its own light.
//
// Each target holds its drawn corner, so a read clamps inside the source's drawn corner, as a
// smaller texture would clamp at its edge. A level's size is halved exactly, so the last texel of a
// corner can hang over the image's edge. A read of a level therefore turns back at that edge, as if
// the image went on there as its own mirror. So the glow near the edge keeps its light and does not
// jump as a level's corner gains or loses such a texel. WebGPU draws a corner into a target's first rows, and
// WebGL2, which counts rows from the bottom, into its last, so the frame builder writes where each
// corner starts. A fragment's position and a texture's rows count the same way on each path.

/// A step's settings, which the frame builder writes for each step.
struct Step {
    /// xy: the source's texture coordinates per pixel of the target. zw: the distance between
    /// taps, in the source's texture coordinates.
    scale: vec4f,
    /// xy: the source's texture coordinates at the target's first pixel, before the corners'
    /// origins line up. z: on the first step, the source's pixels between two reads: 1 reads each
    /// pixel, and 2 reads blocks of 2 x 2. w: unused.
    origin: vec4f,
    /// xy: the lowest texture coordinates of the source's drawn corner, the centers of its first
    /// texels. zw: the highest, the centers of its last.
    bounds: vec4f,
    /// The image's edges in the source, in texture coordinates, at which a read turns back: xy the
    /// lowest, zw the highest. On the first step they lie where no read reaches.
    edges: vec4f,
    /// The luminance from which the first step keeps light. At 0 it keeps all of it.
    threshold: f32,
    /// The width of the threshold's soft edge.
    knee: f32,
    /// The kind of step: 0 the first step down, 1 a later step down, 2 a step up.
    mode: u32,
    /// A step up's mix: the share of the light from below that replaces the level's own.
    mix: f32,
}

@group(0) @binding(0) var<uniform> settings: Step;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var source_sampler: sampler;

#import null3d::fullscreen::{triangle}
#import null3d::color::{limit_hdr, luminance}

@vertex
fn vs(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
    return triangle(vertex);
}

/// The source's filtered color at `uv`, turned back at the image's edges and clamped inside its
/// drawn corner. It is no brighter than a 16-bit float holds, as Unity's URP limits bloom's input:
/// additive blending can add the scene color past it, and some GPUs store the sum as infinity, which
/// would spread through the blur.
fn tap(uv: vec2f) -> vec3f {
    let inside = max(min(uv, 2.0 * settings.edges.zw - uv), 2.0 * settings.edges.xy - uv);
    let at = clamp(inside, settings.bounds.xy, settings.bounds.zw);
    return limit_hdr(textureSampleLevel(source, source_sampler, at, 0.0).rgb);
}

/// The power by which the first step holds back light above the threshold's upper edge, or above
/// white where the edge is lower. It is gentle, so that a small lamp's glow is not too strong.
const EASE_POWER = -0.08;
/// How many times brighter than that a read must be before the first step compresses it hard, and the
/// power of the brightness over the bend by which it does.
const BEND = 50.0;
const BEND_POWER = -0.8;
/// How many times brighter than that a read may be in an even area before its light is limited there
/// too.
const CEILING = 64.0;
/// The evenness of a target pixel's reads from which the first step starts to take their whole light,
/// and from which it takes all of it. The change is wide, so that a small light's glow moves little as
/// the grid falls on other parts of it.
const EVEN_FROM = 0.1;
const EVEN_TO = 0.9;

/// The threshold's upper edge.
fn upper_edge() -> f32 {
    return settings.threshold + max(settings.knee, 0.0001);
}

/// The brightness in the first step's units: 1 at the threshold's upper edge, or at white where the
/// edge is lower.
fn brightness(c: vec3f) -> f32 {
    return max(c.r, max(c.g, c.b)) / max(upper_edge(), 1.0);
}

/// The part of `c` that passes the threshold's soft step on its luminance.
fn passed(c: vec3f) -> vec3f {
    if settings.threshold <= 0.0 {
        return c;
    }
    return c * smoothstep(settings.threshold, upper_edge(), luminance(c));
}

/// The share of a light of brightness `b` that the first step takes from a small light. A small lamp
/// covers one read or a few, and a plain ceiling would give a read that touches a very bright one by
/// a hundredth as much light as one inside it, which draws a small sun's glow with corners. The
/// powers keep the two apart.
fn held(b: f32) -> f32 {
    let over = max(b, 1.0);
    return pow(over, EASE_POWER) * pow(max(over / BEND, 1.0), BEND_POWER);
}

/// The first step down: every pixel, or every block of 2 x 2, under a tent that reaches one pixel of
/// the target to each side of `uv`. A read of a block lies on the corner that its four pixels share.
///
/// Where the reads are uneven, they hold a small light or an edge, and the step holds that light back
/// in its own hue. Where they are even, they lie inside a wide area, whose light does not depend on
/// where the grid falls, so the step takes it whole up to a ceiling. Past that it takes what the hold
/// leaves, where that is more, so an even texel never gives less than an uneven one of the same light.
/// The scene color of a sun's or a moon's disc can be thousands of times white across a patch of
/// pixels, and without the ceiling every level of the chain would stay far past white and show a coarse
/// level's texels as flat, hard-edged blocks. The evenness is the square of the mean brightness over
/// the mean of its square: 1 for even reads, and the share of the reads that a light covers on black.
fn first_down(uv: vec2f) -> vec3f {
    let size = vec2f(textureDimensions(source));
    let reach = settings.scale.xy * size;
    let center = uv * size;
    let stride = settings.origin.z;
    let start = select(0.0, 0.5, stride < 1.5);
    let first = ceil((center - reach - start) / stride) * stride + start;
    let end = center + reach;
    var small = vec3f(0.0);
    var wide = vec3f(0.0);
    var mean = 0.0;
    var square = 0.0;
    var total = 0.0;
    for (var y = first.y; y < end.y; y += stride) {
        for (var x = first.x; x < end.x; x += stride) {
            let at = vec2f(x, y);
            let tent = 1.0 - abs(at - center) / reach;
            let weight = tent.x * tent.y;
            let c = passed(tap(at / size));
            let b = brightness(c);
            let limited = min(b, CEILING);
            let share = held(b);
            small += c * share * weight;
            wide += c * max(CEILING / max(b, CEILING), share) * weight;
            mean += limited * weight;
            square += limited * limited * weight;
            total += weight;
        }
    }
    let even = mean * mean / max(square * total, 1e-6);
    return mix(small, wide, smoothstep(EVEN_FROM, EVEN_TO, even)) / total;
}

/// The 13-tap step down. The groups' weights are Jimenez's: an eighth for each outer group and a
/// half for the inner one, here as each tap's own share.
fn down(uv: vec2f) -> vec3f {
    let d = settings.scale.zw;
    var corners = tap(uv + vec2f(-2.0, -2.0) * d);
    corners += tap(uv + vec2f(2.0, -2.0) * d);
    corners += tap(uv + vec2f(-2.0, 2.0) * d);
    corners += tap(uv + vec2f(2.0, 2.0) * d);
    var sides = tap(uv + vec2f(0.0, -2.0) * d);
    sides += tap(uv + vec2f(-2.0, 0.0) * d);
    sides += tap(uv + vec2f(2.0, 0.0) * d);
    sides += tap(uv + vec2f(0.0, 2.0) * d);
    var inner = tap(uv);
    inner += tap(uv + vec2f(-1.0, -1.0) * d);
    inner += tap(uv + vec2f(1.0, -1.0) * d);
    inner += tap(uv + vec2f(-1.0, 1.0) * d);
    inner += tap(uv + vec2f(1.0, 1.0) * d);
    return corners * 0.03125 + sides * 0.0625 + inner * 0.125;
}

/// The 3x3 tent step up, one texel of the level below between taps.
fn up(uv: vec2f) -> vec3f {
    let d = settings.scale.zw;
    var sum = tap(uv) * 0.25;
    sum += (tap(uv + vec2f(d.x, 0.0)) + tap(uv - vec2f(d.x, 0.0))) * 0.125;
    sum += (tap(uv + vec2f(0.0, d.y)) + tap(uv - vec2f(0.0, d.y))) * 0.125;
    sum += (tap(uv + d) + tap(uv - d)) * 0.0625;
    sum += (tap(uv + vec2f(d.x, -d.y)) + tap(uv + vec2f(-d.x, d.y))) * 0.0625;
    return sum;
}

@fragment
fn fs(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let uv = position.xy * settings.scale.xy + settings.origin.xy;
    if settings.mode == 2u {
        // Premultiplied: the pipeline keeps 1 - mix of the target's own level.
        return vec4f(up(uv) * settings.mix, settings.mix);
    }
    if settings.mode == 0u {
        return vec4f(first_down(uv), 1.0);
    }
    return vec4f(down(uv), 1.0);
}
