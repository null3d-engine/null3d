#define_import_path null3d::tonemap
#import null3d::color::{linear_to_srgb, tone_map_aces, tone_map_agx, tone_map_agx_punchy}
#import null3d::color::{tone_map_neutral}
#import null3d::color::{HDR_LIMIT, limit_hdr}
#import null3d::noise

// The output transform: tone mapping, sRGB encoding and dithering. The final pass applies it to
// the scene color, and dithers last, after its other steps. On the 8-bit path each fragment shader
// applies it itself. The vignette darkens light before the tone mapping on both paths: in the
// final pass on the HDR path, and in each fragment shader on the 8-bit path. The tone mapping
// curves come from the color module, which follows three.js's formulas, so a scene looks as it
// does in three.js with the same curve and exposure. AgX's punchy look is Filament's, which
// three.js does not offer.
//
// The scene's color is exposed color: the exposure scales each light where it starts, not the
// scene color at the end. The core multiplies it into the frame's lights, its fog color and its
// background color, and scene shaders multiply `Output.exposure` into the colors that come from
// materials and textures. Everything before the tone mapping is linear, so the picture is the same,
// and scenes in real units stay in the range of a 16-bit float.

/// Tone mapping codes, as the core and the TypeScript API number them.
const ACES: u32 = 0u;
const AGX: u32 = 1u;
const NEUTRAL: u32 = 2u;
const NONE: u32 = 3u;
const AGX_PUNCHY: u32 = 4u;

/// How the output maps scene color to the display: the exposure, which scene shaders multiply into
/// the colors of materials and textures, and the tone mapping, by code. The final pass reads the
/// last two words: its flags, and the size the scene drew at in pixels, the width in the low 16
/// bits and the height in the high 16. The final pass's exposure is 1, and it reads none. Scene
/// shaders read the flag that says that they write the packed small float format, and the flag that
/// says how the device converts into it.
struct Output {
    exposure: f32,
    tone_mapping: u32,
    flags: u32,
    render_size: u32,
}

/// The flag that tells the scene shaders that they write the packed small float format, whose
/// steps are coarser than the scene's light.
const SMALL_SCENE_COLOR: u32 = 1024u;
/// The flag that tells the scene shaders that the device writes the packed small float format by
/// rounding toward zero, so the dither adds the half step that the conversion takes away.
const SCENE_COLOR_TRUNCATES: u32 = 2048u;
/// The tone-mapping code of a reflection probe's capture view on the 8-bit path, past every
/// operator's: the scene shaders store the exposed light itself in place of the display's color.
/// The probe's filter decodes it, so a surface that reflects the probe takes the tone curve once.
const RADIANCE: u32 = 5u;
/// The tone-mapping code of an overlay's frame, which draws on the canvas after the final pass: a
/// custom material that shows its own color writes it encoded and nothing else.
const OVERLAY: u32 = 6u;

/// Exposed linear scene color after the tone mapping: linear color from 0 to 1. Without tone
/// mapping, the exposed color is clipped at 1. A probe's capture view on the 8-bit path stores the
/// light `c` as `e = log2(1 + 16 c) / 20`, which `(2^(20 e) - 1) / 16` gives back: values from 0 to
/// 1 up to the scene shaders' limit, and the 8-bit write clips brighter light at that limit. The
/// logarithm spreads the codes evenly over the light's stops, and the sRGB code on top gives dark
/// light finer ones. An average of two values, as MSAA's resolve takes, gives light between the
/// two lights.
fn tone_map(exposed: vec3f, settings: Output) -> vec3f {
    if settings.tone_mapping == RADIANCE {
        return log2(1.0 + 16.0 * max(exposed, vec3f(0.0))) / 20.0;
    }
    if settings.tone_mapping == AGX {
        return tone_map_agx(exposed);
    }
    if settings.tone_mapping == AGX_PUNCHY {
        return tone_map_agx_punchy(exposed);
    }
    if settings.tone_mapping == NEUTRAL {
        return tone_map_neutral(exposed);
    }
    if settings.tone_mapping == NONE {
        return saturate(exposed);
    }
    return tone_map_aces(exposed);
}

/// Triangle noise from -1 to 1 that looks random from pixel to pixel, and stays the same for a pixel
/// on every frame: the sum of two values from 0 to 1, made from the two halves of a hash of the
/// pixel's column and row, less 1. Values near 0 come most often. Noise of this shape leaves the
/// same amount of noise at every brightness, where noise of even spread leaves bands at some
/// (Mikkel Gjoel, "Banding in Games", 2016).
fn pixel_noise(pixel: vec2f) -> f32 {
    let hash = null3d::noise::pcg(u32(pixel.x) + null3d::noise::pcg(u32(pixel.y)));
    return f32((hash & 0xffffu) + (hash >> 16u)) / 65535.0 - 1.0;
}

/// The dither of canvas pixel `pixel` for an 8-bit target: triangle noise of up to one step of
/// that target, which hides the bands of smooth gradients.
fn dither(pixel: vec2f) -> f32 {
    return pixel_noise(pixel) / 255.0;
}

/// Encodes linear color from 0 to 1 as sRGB for an 8-bit target, and dithers it.
fn encode(c: vec3f, pixel: vec2f) -> vec3f {
    return linear_to_srgb(c) + dither(pixel);
}

/// The vignette's factor at `pixel` of a picture of `size` pixels, for the intensity, size,
/// falloff and roundness in `shape`: 1 at the center, falling toward the edges by the intensity.
/// The place from the center is scaled by the size, and across by the picture's shape as the
/// roundness sets it: 0 follows the picture, 1 makes a circle. An intensity of 0 gives 1.
fn vignette(pixel: vec2f, size: vec2f, shape: vec4f) -> f32 {
    if shape.x <= 0.0 {
        return 1.0;
    }
    var d = (pixel / size - 0.5) * shape.y;
    d.x *= mix(1.0, size.x / size.y, shape.w);
    // The smallest value keeps the power's logarithm finite at the edges, on every GPU.
    let light = pow(max(1.0 - dot(d, d), 1e-6), shape.z);
    return max(mix(1.0 - shape.x, 1.0, light), 0.0);
}

/// The place on the image, counted from its top left, that the vignette measures its distance from:
/// `pixel` is a fragment position of a target whose height is `target_height` pixels. WebGL2 counts
/// fragment rows from the bottom, and below the whole render scale the scene draws into a corner of
/// a target that keeps the canvas's height, so the rows turn by the target's height.
fn vignette_place(pixel: vec2f, target_height: f32) -> vec2f {
#ifdef WEBGL2
    return vec2f(pixel.x, target_height - pixel.y);
#else
    return pixel;
#endif
}

/// The color that a scene shader writes into the HDR scene color: `limited` with the packed small
/// float format's dither where the target is that format. The format keeps 6 mantissa bits in red
/// and green and 5 in blue, so one step is a fixed share of the float's least bits, and the dither
/// is added there for the write's own conversion to round. A device that truncates takes a share
/// from zero to that step, which restores the half step its conversion removes; a device that
/// rounds takes it either side of the value. The dither comes from the pixel's bits, so it holds
/// still from frame to frame, and the mean is `limited` either way. The 16-bit format and the 8-bit
/// path read neither flag and take `limited`.
fn scene_color_write(limited: vec3f, pixel: vec2f, settings: Output) -> vec3f {
#ifndef TONE_MAP
    let flags = settings.flags;
    if (flags & SMALL_SCENE_COLOR) == 0u {
        return limited;
    }
    // One hash of the pixel's bits gives each pixel its share of the step: 17 bits for red and
    // green and 18 for blue.
    let q = bitcast<vec2u>(pixel);
    var h = q.x * 0x9e3779b1u ^ q.y * 0x85ebca77u;
    h ^= h >> 16u;
    h *= 0x7feb352du;
    h ^= h >> 15u;
    let red_green = h >> 15u;
    let blue = (h >> 13u) & 0x3ffffu;
    let offsets = vec3u(red_green, red_green, blue);
    let bits = bitcast<vec3u>(limited);
    if (flags & SCENE_COLOR_TRUNCATES) != 0u {
        return min(bitcast<vec3f>(bits + offsets), vec3f(HDR_LIMIT));
    }
    // A device that rounds takes the noise either side of the value, which is half a step down.
    let half = vec3u(0x10000u, 0x10000u, 0x20000u);
    let base = max(bits, half) - half;
    return min(bitcast<vec3f>(base + offsets), vec3f(HDR_LIMIT));
#else
    return limited;
#endif
}

/// The color that a scene shader writes for exposed linear color `c` at framebuffer position
/// `pixel` of a target of `size` pixels and `target_height` rows: `c` itself into the HDR scene
/// color, which the final pass tone maps, or on the 8-bit path (the TONE_MAP builds), `c` darkened
/// by the vignette of `shape` and after the output transform that `settings` sets, encoded for the
/// canvas. Both paths take `c` no brighter than the 16-bit float target holds, with a NaN as black,
/// so the tone curves never meet infinity or NaN.
fn finish(
    c: vec3f,
    pixel: vec2f,
    target_height: f32,
    settings: Output,
    size: vec2f,
    shape: vec4f,
) -> vec4f {
    let limited = limit_hdr(c);
#ifdef TONE_MAP
    let shaded = limited * vignette(vignette_place(pixel, target_height), size, shape);
    return vec4f(encode(tone_map(shaded, settings), pixel), 1.0);
#else
    return vec4f(scene_color_write(limited, pixel, settings), 1.0);
#endif
}

/// The color that a scene shader writes for exposed linear color `c` at framebuffer position
/// `pixel` of a target of `target_height` rows, for a material that keeps its color as the display
/// shows it: `finish` without the tone curve. The vignette darkens it as it darkens every other
/// surface. Both paths take `c` through the same limit, so a NaN draws black here too.
fn finish_unmapped(
    c: vec3f,
    pixel: vec2f,
    target_height: f32,
    size: vec2f,
    shape: vec4f,
) -> vec4f {
    let limited = limit_hdr(c);
#ifdef TONE_MAP
    let shaded = limited * vignette(vignette_place(pixel, target_height), size, shape);
    return vec4f(encode(shaded, pixel), 1.0);
#else
    return vec4f(limited, 1.0);
#endif
}

/// The color that a surface of an overlay writes for linear color `c`: `c` from 0 to 1, encoded for
/// the canvas. No curve, exposure, vignette or dither touches it, so a texel of an 8-bit sRGB
/// texture comes out as it went in. A NaN draws black.
fn finish_overlay(c: vec3f) -> vec4f {
    return vec4f(linear_to_srgb(saturate(limit_hdr(c))), 1.0);
}
