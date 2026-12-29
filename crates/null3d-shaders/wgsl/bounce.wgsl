// Screen-space bounce light: one bounce of the indirect diffuse light that the camera's own view
// showed in the frame before, at ambient occlusion's grid, which the camera's opaque pass mixes
// into the ambient light in place of the environment's diffuse light (null3d::gtao).
//
// - `trace` takes each texel of the grid, rebuilds the surface's position and normal from the depth
//   copy and the horizon step's normal, and samples a disk of screen texels around it. A sample
//   whose surface lies in the texel's hemisphere, within the gather's reach, takes the color that
//   the frame before showed there, from the copy that the transmission and reflections read too,
//   weighted by the cosine of its direction and by how bright it is. The texel writes the mean
//   light, times pi, and in alpha the share of the disk that found a surface. The environment's
//   light keeps the rest.
// - `denoise` runs twice. It blurs the traced light over a square of texels, then blurs the result
//   over a square of taps that lie farther apart, so the two reach far for few reads. Each tap keeps
//   to the texel's own surface, by its distance from its plane and its normal, as the ambient
//   occlusion denoise does, and a very bright texel takes a bounded share. The opaque pass then
//   reads the result through the same four depth-weighted texels that it reads the occlusion from,
//   so the light reaches each pixel of the scene at its own surface.
//
// Rows count from the top left of the drawn corner. WebGL2 counts rows from the bottom, so the
// steps turn rows around there. Every read clamps inside the drawn corner.
//
// The grid is ambient occlusion's, whose depth copy and normals these steps read, so the two
// features share one corner. The opaque pass reads the result as the screen texture's second layer
// and weights it by the frame's `bounce` values (null3d::gtao).

#import null3d::fullscreen::{triangle}
#import null3d::color::{HDR_LIMIT, limit_hdr, luminance, srgb_to_linear}
#import null3d::tonemap::{Output, tone_map, vignette}
#import null3d::depth::{toward_camera, view_position}

/// A step's settings. The frame builder writes one block for each step, and the steps' blocks differ
/// only in `shape`.
struct Settings {
    /// The camera's projection matrix, and its inverse.
    projection: mat4x4f,
    inverse_projection: mat4x4f,
    /// xy: the scene's drawn corner in pixels, the render size. zw: the steps' drawn corner.
    corners: vec4f,
    /// xy: the depth copy's size in pixels. zw: the size of the steps' targets.
    extents: vec4f,
    /// x: the samples of each texel. y: the radius of the disk that they sample, in texels of the
    /// steps. z: the farthest that a sampled surface may lie, in meters. w: how near the texel a
    /// sampled surface must lie to send nothing, in meters.
    ray: vec4f,
    /// x: for the trace, the share of the screen over which the light fades toward its edges, and for
    /// a denoise, the taps that it takes to each side of the texel. y: for the estimate, the tone
    /// mapping code that it undoes, and for a denoise, the texels from one tap to the next. z: how
    /// far from a surface's plane a denoise still takes a tap, as a share of the surface's distance
    /// from the camera. w: the power that a tap's normal alignment is raised to.
    shape: vec4f,
    /// xy: the color copy's size in pixels. zw: the drawn corner that the frame before filled.
    copy: vec4f,
    /// The planes of the scene's mirrors in view space: the normal and the camera's height over the
    /// plane, with a normal of zero for none.
    mirror_a: vec4f,
    mirror_b: vec4f,
    /// The estimate's vignette on the 8-bit path: its intensity, size, falloff and roundness.
    vignette_shape: vec4f,
}

// Binding 1 is the depth copy, binding 2 the horizon step's target, which holds the normal's x and
// y, binding 3 the color copy for the trace, or the light so far for a denoise, and binding 4 the
// depth prepass's surface term at the render size: each pixel's diffuse share. The copy is an array
// of layers, as the surfaces that let light through sample it; the traced light binds as an array
// of one layer so both builds take one layout.
@group(0) @binding(0) var<uniform> settings: Settings;
@group(0) @binding(1) var depths: texture_2d<f32>;
@group(0) @binding(2) var horizons: texture_2d<f32>;
@group(0) @binding(3) var source: texture_2d_array<f32>;
@group(0) @binding(4) var surfaces: texture_2d<f32>;

const PI: f32 = 3.141592653589793;
/// The golden angle, which turns each ray's azimuth from the one before it and each texel's set
/// from its neighbors'.
const GOLDEN: f32 = 2.39996323;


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
    return textureLoad(depths, vec2i(inside.x, turned(inside.y, settings.extents.w)), 0).x;
}

/// The view-space position of the surface at a texel of the steps, whose depth is `depth`.
fn position_of(texel: vec2i, depth: f32) -> vec3f {
    return view_position(texel_uv(texel), depth, settings.inverse_projection);
}

/// The view-space position of the surface at a texel of the steps.
fn position_at(texel: vec2i) -> vec3f {
    return position_of(texel, depth_at(texel));
}

/// The unit normal whose x and y the horizon step wrote. It faces the camera, so its z is positive.
fn unpacked_normal(xy: vec2f) -> vec3f {
    return vec3f(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
}

/// The surface's normal at a texel of the steps.
fn normal_at(texel: vec2i) -> vec3f {
    let inside = clamp(texel, vec2i(0), vec2i(settings.corners.zw) - 1);
    let held = textureLoad(horizons, vec2i(inside.x, turned(inside.y, settings.extents.w)), 0);
    return unpacked_normal(held.yz);
}

/// A hashed number in [0, 1) for a texel, which turns that texel's rays from its neighbors'.
fn texel_noise(texel: vec2i) -> f32 {
    let at = vec2f(texel) + 0.5;
    return fract(52.9829189 * fract(0.06711056 * at.x + 0.00583715 * at.y));
}

/// The frame before's color at a scene pixel, from the copy that the camera's view filled at the
/// render size in its top left corner. Rows count from the bottom on WebGL2.
fn copied_color(pixel: vec2i) -> vec3f {
    let inside = clamp(pixel, vec2i(0), vec2i(settings.copy.zw) - 1);
    return textureLoad(source, vec2i(inside.x, turned(inside.y, settings.copy.y)), 0, 0).rgb;
}

/// True when a view-space position lies on a mirror's plane, within a share of its distance that the
/// depth's precision and the grid's coarse texels leave.
fn on_plane(plane: vec4f, position: vec3f) -> bool {
    return dot(plane.xyz, plane.xyz) > 0.5
        && abs(dot(plane.xyz, position) + plane.w) < 0.05 + 0.002 * length(position);
}

/// The surface at the texel `at` when it lies in the hemisphere of `normal` around `center` within
/// the gather's reach: its view-space position, and in w the cosine of its direction, or 0.
fn reached(center: vec3f, normal: vec3f, at: vec2i) -> vec4f {
    let depth = depth_at(at);
    if depth <= 0.0 {
        return vec4f(0.0);
    }
    let held = position_at(at);
    // A mirror's color holds what it shows this view alone, not light that it sends every way.
    if on_plane(settings.mirror_a, held) || on_plane(settings.mirror_b, held) {
        return vec4f(0.0);
    }
    let delta = held - center;
    let reach = length(delta);
    // The texel's own surface, and surfaces beyond the reach, send nothing.
    if reach < settings.ray.w || reach > settings.ray.z {
        return vec4f(0.0);
    }
    // A surface that barely clears the texel's plane gives almost nothing, and its cosine would
    // make its light noisy, so it sends none.
    let cosine = dot(normal, delta / reach);
    if cosine <= 0.1 {
        return vec4f(0.0);
    }
    return vec4f(held, cosine);
}

/// The share of the light at the texel `at`, whose surface lies at `held` in view space, that is
/// not reflected: Fresnel turns a dielectric's diffuse share down at grazing angles, where its
/// reflected light is brightest.
fn unreflected(at: vec2i, held: vec3f) -> f32 {
    let to_eye = -held / max(length(held), 1e-4);
    let facing = clamp(dot(normal_at(at), to_eye), 0.0, 1.0);
    let fresnel = 0.04 + 0.96 * pow(1.0 - facing, 5.0);
    return 1.0 - fresnel;
}

/// The light from the surface at the texel `at`, as the frame before showed it, when that surface
/// lies in the hemisphere of `normal` around `center` within the gather's reach: its radiance times
/// its weight, and that weight, or 0.
fn gathered(center: vec3f, normal: vec3f, at: vec2i) -> vec4f {
    let held = reached(center, normal, at);
    if held.w <= 0.0 {
        return vec4f(0.0);
    }
    // A sun's glint holds far more light than any lit surface, and one sample of it would show as
    // a bright block on the texel. A Karis weight keeps a bright sample to a bounded share.
    let color = copied_color(scene_pixel(at));
    let share = held.w / (1.0 + luminance(color));
    // A metal or a glossy surface sends most of its screen color as specular light, which the
    // surface does not send every way, so the sample takes only the surface's diffuse share. The
    // depth prepass wrote that share where it wrote the depth, so it names the surface that the
    // sample's color came from. The target is the scene color's size, and its drawn corner is the
    // render size, so its rows turn as the color copy's do.
    let pixel = scene_pixel(at);
    let row = turned(pixel.y, settings.copy.y);
    let surface = clamp(textureLoad(surfaces, vec2i(pixel.x, row), 0).x, 0.0, 1.0);
    let diffuse = surface * unreflected(at, held.xyz);
    return vec4f(color * share * diffuse, share);
}

/// What a texel of the steps gathers around: its surface's position and normal, the noise that
/// turns its rays, and how far inside the screen's edges it lies, from 0 to 1. A texel with
/// nothing in front of the camera, or with a surface facing away from it, sends no light back.
struct Gather {
    center: vec3f,
    normal: vec3f,
    noise: f32,
    inside: f32,
    sends: bool,
}

fn gather_at(texel: vec2i) -> Gather {
    var gather: Gather;
    gather.sends = false;
    let depth = depth_at(texel);
    if depth <= 0.0 {
        return gather;
    }
    gather.center = position_at(texel);
    gather.normal = normal_at(texel);
    let to_view = toward_camera(gather.center, settings.projection);
    if dot(gather.normal, to_view) <= 0.0 {
        return gather;
    }
    gather.noise = texel_noise(texel);
    let place = texel_uv(texel);
    let edge = min(min(place.x, 1.0 - place.x), min(place.y, 1.0 - place.y));
    gather.inside = smoothstep(0.0, settings.shape.x, edge);
    gather.sends = true;
    return gather;
}

/// The texel that sample `sample` of `samples` reads for the texel `texel`. The gather samples a
/// disk of screen texels around the texel, of the radius that the block gives, on a spiral turned
/// by the texel's own noise, so the samples spread evenly from texel to texel.
fn sample_texel(texel: vec2i, sample: i32, samples: i32, noise: f32) -> vec2i {
    let radius = max(1.0, settings.ray.y);
    let angle = (f32(sample) + noise) * GOLDEN;
    let radial = sqrt((f32(sample) + 0.5) / f32(samples));
    let offset = vec2i(round(vec2f(cos(angle), sin(angle)) * radial * radius));
    return clamp(texel + offset, vec2i(0), vec2i(settings.corners.zw) - 1);
}

@fragment
fn trace(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let texel = corner_texel(position);
    let gather = gather_at(texel);
    if !gather.sends {
        return vec4f(0.0);
    }
    let samples = i32(max(1.0, settings.ray.x));
    // Each sample takes the surface that the frame before showed there, and the cosine of its
    // direction against the surface's normal keeps the light of the hemisphere alone: a surface
    // beside the texel on its own plane sends none of it.
    var sum = vec3f(0.0);
    var weight = 0.0;
    var found = 0.0;
    for (var sample = 0; sample < samples; sample++) {
        let at = sample_texel(texel, sample, samples, gather.noise);
        let light = gathered(gather.center, gather.normal, at);
        if light.a > 0.0 {
            sum += light.rgb;
            weight += light.a;
            found += 1.0;
        }
    }
    if weight <= 0.0 {
        return vec4f(0.0);
    }
    // The share is the part of the disk that found a surface above the texel's plane. The samples
    // that found none keep the environment's light.
    // The light is an irradiance, the gathered radiance times pi, and the step's target holds
    // 16-bit floats. A gather of a surface at the brightest color that the scene color holds passes
    // the largest 16-bit float. Such an infinity would turn a metal's zero diffuse light into a
    // NaN, and the scene color would write it black, so the light takes the target's limit.
    return vec4f(limit_hdr(PI * sum / weight), found / f32(samples) * gather.inside);
}

/// How far above the gray inverse of a color's strongest display channel the strongest channel of
/// its light can lie: a sweep of the built-in tone curves over hues and exposures found it at most
/// about a fifth above.
const COLORED_MARGIN: f32 = 1.5;
/// The last tone mapping code of the built-in curves. A larger code names a curve that the estimate
/// cannot undo, so every light that it reads is unbounded.
const LAST_CURVE: u32 = 4u;

/// The gray exposed light that the built-in tone curve `curve` maps to the linear display level
/// `shown`, the top channel taken: the curve's inverse along gray, found by halving a range of
/// exposures. A level at or past the curve's top gives the top of the range.
fn unmapped(shown: f32, curve: u32) -> f32 {
    let output = Output(1.0, curve, 0u, 0u);
    var low = -16.0;
    var high = 16.0;
    for (var step = 0; step < 24; step++) {
        let middle = 0.5 * (low + high);
        let mapped = tone_map(vec3f(exp2(middle)), output);
        if max(mapped.r, max(mapped.g, mapped.b)) < shown {
            low = middle;
        } else {
            high = middle;
        }
    }
    return exp2(high);
}

/// The 8-bit path's estimate of the trace, for the measure alone: no surface draws its light. The
/// copy holds the display's color, which the fragment shaders tone mapped, darkened by the
/// vignette, encoded as sRGB and dithered, so the estimate bounds the light from above. It reads
/// the strongest display channel of every sample that the trace would take, at the top of its
/// 8-bit step and its dither, and undoes the tone curve along gray with a margin for colored
/// light, or as no curve where that is brighter, for the materials that skip the curve. A channel
/// at the top step stands for any light. The vignette of each sample is undone, and a surface's
/// diffuse share counts as all of its unreflected light, as no prepass names it. The trace's mean
/// of its samples, each weighted, lies at or below their largest, so the estimate takes the
/// largest. The tone mapping code comes in `shape.y`.
@fragment
fn estimate(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let texel = corner_texel(position);
    let gather = gather_at(texel);
    if !gather.sends {
        return vec4f(0.0);
    }
    let samples = i32(max(1.0, settings.ray.x));
    var brightest = 0.0;
    var clearest = 0.0;
    var found = 0.0;
    for (var sample = 0; sample < samples; sample++) {
        let at = sample_texel(texel, sample, samples, gather.noise);
        let held = reached(gather.center, gather.normal, at);
        if held.w > 0.0 {
            let pixel = scene_pixel(at);
            let shown = copied_color(pixel);
            brightest = max(brightest, max(shown.r, max(shown.g, shown.b)));
            let place = vec2f(pixel) + 0.5;
            let darkened = vignette(place, settings.copy.xy, settings.vignette_shape);
            clearest = max(clearest, unreflected(at, held.xyz) / darkened);
            found += 1.0;
        }
    }
    if found <= 0.0 {
        return vec4f(0.0);
    }
    let curve = u32(settings.shape.y);
    var light = HDR_LIMIT;
    if brightest < 254.5 / 255.0 && curve <= LAST_CURVE {
        let level = srgb_to_linear(vec3f(min(brightest + 1.5 / 255.0, 1.0))).x;
        light = COLORED_MARGIN * max(unmapped(level, curve), level);
    }
    return vec4f(limit_hdr(vec3f(PI * light * clearest)), found / f32(samples) * gather.inside);
}

/// How strongly the denoise bounds a bright texel: its light counts by one over one plus this many
/// times its strongest channel.
const BRIGHT_BOUND: f32 = 2.0;
/// The mean share under which the denoise fades its light: half of one sample in four.
const FAINT_SHARE: f32 = 0.125;

/// One pass of the denoise: the mean of the light over a square of taps around the texel, with
/// weights that fall to the square's edge. The first pass takes every texel of its square. The
/// second takes taps as far apart as the first one's weights reach, so the two together leave no
/// gap. A gap would copy one very bright texel as a patch of dots.
@fragment
fn denoise(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let texel = corner_texel(position);
    let depth = depth_at(texel);
    if depth <= 0.0 {
        return vec4f(0.0);
    }
    let normal = normal_at(texel);
    let center = position_of(texel, depth);
    // Each tap counts by how near it lies to the plane of the texel's surface and by its normal, so
    // light does not bleed from a wall onto the floor in front of it. A gap in depth cannot stand
    // for the distance from the plane: on a floor seen at a low angle, the next rows of texels lie
    // far deeper on the same plane, and without them each texel keeps the noise of its few samples
    // as a bright speck.
    let plane_reach = settings.shape.z * -center.z;
    let reach = i32(settings.shape.x);
    let stride = i32(settings.shape.y);
    var sum = vec3f(0.0);
    var total = 0.0;
    var share = 0.0;
    var surface = 0.0;
    for (var y = -reach; y <= reach; y++) {
        for (var x = -reach; x <= reach; x++) {
            let at = texel + vec2i(x, y) * stride;
            if any(at < vec2i(0)) || any(at >= vec2i(settings.corners.zw)) {
                continue;
            }
            // The far plane holds no surface, and so no light.
            let tap_depth = depth_at(at);
            if tap_depth <= 0.0 {
                continue;
            }
            let gap = abs(dot(center - position_of(at, tap_depth), normal));
            let plane_weight = max(0.0, 1.0 - gap / plane_reach);
            if plane_weight <= 0.0 {
                continue;
            }
            let normal_weight = pow(max(dot(normal, normal_at(at)), 0.0), settings.shape.w);
            let near = 1.0 - vec2f(abs(vec2i(x, y))) / f32(reach + 1);
            let weight = near.x * near.y * plane_weight * normal_weight;
            let found = textureLoad(source, vec2i(at.x, turned(at.y, settings.extents.w)), 0, 0);
            // A texel whose one sample found a lamp holds many times the light of the texels around
            // it, and the mean would show it as a soft blob. So a texel's light counts less the
            // brighter it is, as a sample's does in the trace. Its strongest channel tells how bright
            // it is. Luminance understates a red flame, and it would let this mean pass the mean of
            // the 8-bit path's estimate, which holds the strongest channel in all three. The light
            // also counts by its share, so a texel whose samples found nothing, which holds black,
            // lowers the share alone. In the light's mean too it would darken the light twice, and
            // under the bound it would cut a bright wall's glow short.
            let strongest = max(found.r, max(found.g, found.b));
            let bounded = weight * found.a / (1.0 + BRIGHT_BOUND * strongest);
            sum += found.rgb * bounded;
            total += bounded;
            share += found.a * weight;
            surface += weight;
        }
    }
    if total <= 0.0 {
        return vec4f(0.0);
    }
    // Where few samples around found a surface, their light is chance: the next patch of texels
    // found another one, or none, and the two would show as faint patches. So that light fades.
    let mean_share = share / surface;
    return vec4f(sum / total * min(1.0, mean_share / FAINT_SHARE), mean_share);
}

/// The measure: each fragment of a small grid counts the texels of its tile of the steps' corner
/// where the bounce light can change the picture past the measure's floor. It reads the bounce
/// light at binding 3: the screen texture's second layer in HDR color, or on the 8-bit path the
/// target that the estimate's denoise writes. A texel's light takes its share of the ambient
/// light, at the frame's strength, in place of the environment's diffuse light, and a surface
/// reflects at most all of it, so the change of each color channel is at most the share times the
/// larger of the bounce light's strongest channel and the environment's brightest diffuse channel.
/// A display level moves per channel, so a saturated bounce counts by its strongest channel, which
/// its luminance can understate many times over. The measure's block reuses the steps'
/// fields: `ray` holds that brightest light, the strength and the floor, and `shape` the grid's
/// size. The count is written in base 256 into the red and green bytes of an 8-bit target, which
/// both GPU paths draw and copy as they are.
@fragment
fn measure(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let cell = vec2i(position.xy);
    let corner = vec2i(settings.corners.zw);
    let grid = max(vec2i(settings.shape.xy), vec2i(1));
    let first = cell * corner / grid;
    let last = (cell + 1) * corner / grid;
    let layer = i32(settings.shape.z);
    var counted = 0u;
    for (var y = first.y; y < last.y; y++) {
        for (var x = first.x; x < last.x; x++) {
            let light = textureLoad(source, vec2i(x, turned(y, settings.extents.w)), layer, 0);
            let strongest = max(max(light.r, light.g), light.b);
            let change = light.a * settings.ray.y * max(strongest, settings.ray.x);
            counted += select(0u, 1u, change > settings.ray.z);
        }
    }
    return vec4f(f32(counted % 256u), f32(counted / 256u), 0.0, 0.0) / 255.0;
}
