// Sea of cloud: the core of the cloud march, as a full-screen pass (an effect's WGSL) at half or a
// quarter of the render size.
// PROTOTYPE. NOT COMPILED OR RUN. It shows the shape of the density, the light and the march for
// the builder to start from. Names and constants are first guesses, to tune against the video.
//
// Units are kilometres. The world is camera-relative across x and z, and y is the height above the
// sea; the camera stands at (0, altitude, 0). The planet curves away under it, as the physical
// sky's planet does, so the deck meets the sky at a true horizon and the sun leaves the low deck
// before the high anvils. Every value in the uniform struct stays within half precision's range
// (hard rule 23): the sketch wraps the clocks and the wind's offset.
//
// Output: rgb is the light that the clouds send to the camera, before the exposure; a is the share
// of the background that still shows through them.

#import null3d::noise::{pcg3d}

struct Uniforms {
    // Yaw and pitch of the camera (radians), the tangent of half the vertical field of view, and the
    // camera's altitude (km). The pass block holds no view matrix, so the camera comes in here.
    view: vec4f,
    // The sun's direction, and the frame number for the march's start pattern.
    sun: vec4f,
    // The sun's light above the clouds (linear rgb, in the sky's units), and the most steps a ray takes.
    sunLight: vec4f,
    // The sky's light from overhead (linear rgb), and the haze's visibility (km).
    sky: vec4f,
    // The wind's offset of the field in x and z (km, wrapped), the updraft clock (km, wrapped), and
    // the reach of the fine detail (km).
    field: vec4f,
    // The high layer's cover and thickness, the mid layer's cover, and 1 over the exposure, which
    // turns the horizon strip's colors back to light.
    layers: vec4f,
    // 24 numbers; five textures take five more of the pass's 32.
}

/// The weather map: r cover, g top over CEILING, b kind (0 deck, 0.5 cumulus, 1 storm), a the height
/// over CEILING below which the far towers toward the sun shade a point.
var weather: texture_2d<f32>;
/// 64 layers of 64 x 64: r Perlin-Worley, g, b and a Worley at three sizes. It repeats on every axis.
var shape: texture_2d_array<f32>;
/// 32 layers of 32 x 32: r, g and b Worley at three sizes. It repeats on every axis.
var detail: texture_2d_array<f32>;
/// The sky just over the horizon, one texel per screen column: a scene pass with no objects.
var horizon: texture_2d<f32>;

const PLANET: f32 = 6360.0;
const DECK_BASE: f32 = 1.2;
const CEILING: f32 = 12.0;
const HIGH_SHEET: f32 = 9.0;
const FAR: f32 = 220.0;
const WARP: f32 = 40.0;
/// Extinction per km at density 1: about 0.06 per meter, a dense cumulus.
const EXTINCTION: f32 = 60.0;
const ALBEDO: f32 = 0.99;
const LIGHT_TAPS: u32 = 6u;
/// The shape noise's tile, and the detail noise's tile, in km.
const SHAPE_TILE: f32 = 12.0;
const DETAIL_TILE: f32 = 1.5;

fn remap(v: f32, a: f32, b: f32, c: f32, d: f32) -> f32 {
    return c + (v - a) * (d - c) / max(b - a, 1e-4);
}

/// A trilinear read of the shape volume, stored as the layers of a texture array: two filtered
/// reads and a blend. A 3D texture would make this one read.
fn shape_at(p: vec3f, lod: f32) -> vec4f {
    let z = fract(p.z) * 64.0 - 0.5;
    let below = floor(z);
    let a = i32(below + 64.0) % 64;
    let low = textureSampleLevel(shape, shapeSampler, p.xy, a, lod);
    let high = textureSampleLevel(shape, shapeSampler, p.xy, (a + 1) % 64, lod);
    return mix(low, high, z - below);
}

fn detail_at(p: vec3f, lod: f32) -> vec4f {
    let z = fract(p.z) * 32.0 - 0.5;
    let below = floor(z);
    let a = i32(below + 32.0) % 32;
    let low = textureSampleLevel(detail, detailSampler, p.xy, a, lod);
    let high = textureSampleLevel(detail, detailSampler, p.xy, (a + 1) % 32, lod);
    return mix(low, high, z - below);
}

/// The height of `p` over the curved sea.
fn altitude(p: vec3f) -> f32 {
    return length(vec3f(p.x, p.y + PLANET, p.z)) - PLANET;
}

fn weather_at(xz: vec2f) -> vec4f {
    let uv = 0.5 + 0.5 * xz / (length(xz) + WARP);
    return textureSampleLevel(weather, weatherSampler, effectPassUv(uv), 0.0);
}

/// The distances along a ray from the camera to the sphere of height `height`: the near root in x
/// and the far root in y, or both negative when the ray misses it. The camera stands over the
/// planet's middle, so the large squares cancel without losing precision.
fn sphere_hits(alt: f32, dir: vec3f, height: f32) -> vec2f {
    let b = (PLANET + alt) * dir.y;
    let c = (alt - height) * (2.0 * PLANET + alt + height);
    let disc = b * b - c;
    if disc < 0.0 {
        return vec2f(-1.0);
    }
    let root = sqrt(disc);
    return vec2f(-b - root, -b + root);
}

/// The share of a cloud's height, from its base at 0 to its top at 1, that its kind fills: a deck
/// is flat below and rounds over its top; a tower stands straight and billows at its crown.
fn profile(f: f32, kind: f32) -> f32 {
    let deck = smoothstep(0.0, 0.2, f) * (1.0 - smoothstep(0.5, 1.0, f));
    let tower = smoothstep(0.0, 0.06, f) * (1.0 - smoothstep(0.85, 1.0, f));
    return mix(deck, tower, smoothstep(0.2, 0.5, kind));
}

/// The cloud's density at `p`, from 0 to 1. `fine` adds the detail that eats into the edges.
fn density(p: vec3f, h: f32, w: vec4f, fine: bool, lod: f32) -> f32 {
    let top = w.g * CEILING;
    if h < DECK_BASE || h > top || w.r <= 0.0 {
        return 0.0;
    }
    let f = (h - DECK_BASE) / max(top - DECK_BASE, 0.05);
    // A storm's anvil spreads under the ceiling, so its cover grows near its top.
    let storm = smoothstep(0.6, 1.0, w.b);
    let cover = clamp(w.r + storm * smoothstep(0.7, 0.92, f) * 0.5, 0.0, 1.0);
    // Rising air lifts the noise inside a tower, so its crown boils upward as it grows.
    let lift = vec3f(0.0, uniforms.field.z * smoothstep(0.2, 0.5, w.b), 0.0);
    let q = vec3f(p.x + uniforms.field.x, p.y, p.z + uniforms.field.y) - lift;
    let s = shape_at(q.xzy / SHAPE_TILE, lod);
    let worley = s.g * 0.625 + s.b * 0.25 + s.a * 0.125;
    let body = remap(s.r, worley - 1.0, 1.0, 0.0, 1.0);
    let d = clamp(remap(body * profile(f, w.b), 1.0 - cover, 1.0, 0.0, 1.0), 0.0, 1.0) * cover;
    if d <= 0.0 || !fine {
        return d;
    }
    // The detail moves faster than the body. It frays the base into wisps and rounds the crown into
    // billows, and it eats more of an old, decaying tower.
    let e = detail_at((q.xzy - lift.xzy * 2.0) / DETAIL_TILE, lod);
    let edge = e.r * 0.625 + e.g * 0.25 + e.b * 0.125;
    let erode = mix(edge, 1.0 - edge, clamp(f * 4.0, 0.0, 1.0)) * 0.4;
    return clamp(remap(d, erode, 1.0, 0.0, 1.0), 0.0, 1.0);
}

fn hg(c: f32, g: f32) -> f32 {
    let g2 = g * g;
    return (1.0 - g2) / (12.566371 * pow(max(1.0 + g2 - 2.0 * g * c, 1e-4), 1.5));
}

/// The share of the sun's light that a cloud scatters toward the camera: a strong forward lobe,
/// which rims a cloud that stands before the sun, and a weak backward one. `spread` narrows both
/// for the higher orders of scattering.
fn phase(c: f32, spread: f32) -> f32 {
    return mix(hg(c, -0.2 * spread), hg(c, 0.85 * spread), 0.75);
}

/// Whether the sun stands over the local horizon at `p`. A point toward the sun sees it higher, as
/// the sea curves away under it, and a high point sees it after the low deck has lost it, so the
/// anvils glow after the deck has gone grey. The step is about the sun's disc wide.
fn sun_visible(p: vec3f, h: f32) -> f32 {
    let up = normalize(vec3f(p.x, p.y + PLANET, p.z));
    let elevation = dot(up, uniforms.sun.xyz);
    let dip = -sqrt(2.0 * max(h, 0.0) / PLANET);
    return smoothstep(dip - 0.0046, dip + 0.0046, elevation);
}

/// The sun's light that reaches `p` and scatters toward the camera.
fn sunlight(p: vec3f, h: f32, w: vec4f, c: f32, lod: f32) -> vec3f {
    // A short cone of reads of the body alone, each step twice the last.
    var depth = 0.0;
    var along = 0.0;
    for (var k = 0u; k < LIGHT_TAPS; k++) {
        let stride = 0.06 * exp2(f32(k));
        along += stride;
        let q = p + uniforms.sun.xyz * along;
        depth += density(q, altitude(q), weather_at(q.xz), false, lod + 1.0) * stride;
    }
    // The far towers toward the sun, from the shadow pass: under their shadow height, a point is
    // in their shade, however far away they stand.
    depth += smoothstep(-0.2, 0.2, w.a * CEILING - h) * 0.1;
    // Multiple scattering, after Wrenninge: each order sees less extinction and a wider lobe.
    var light = 0.0;
    var weight = 1.0;
    var thin = 1.0;
    for (var o = 0; o < 3; o++) {
        light += weight * phase(c, thin) * exp(-depth * EXTINCTION * thin);
        weight *= 0.5;
        thin *= 0.5;
    }
    // The powder term darkens the edges that face the light, seen from the light's side; seen
    // toward the sun it fades out, so the silver lining stays bright.
    let powder = mix(1.0 - exp(-2.0 * depth * EXTINCTION), 1.0, clamp(c * 0.5 + 0.5, 0.0, 1.0));
    // A higher point's sun passes through less air, so it is less red: the sketch can fold a small
    // table of the air's transmittance by height here.
    return uniforms.sunLight.rgb * sun_visible(p, h) * light * powder;
}

/// The sky's light on a cloud: more on its top than its base.
fn skylight(f: f32) -> vec3f {
    return uniforms.sky.rgb * mix(0.35, 1.0, sqrt(clamp(f, 0.0, 1.0)));
}

/// A share of a step for this pixel and frame. Each frame adds the golden ratio's fraction, so a
/// pixel's starts spread evenly over the step and their average converges fast. An ordered pattern
/// over squares of pixels, as the engine's own cloud history uses, gives finer noise than this hash.
fn start_share(pixel: vec2f, frame: u32) -> f32 {
    let h = pcg3d(vec3u(vec2u(pixel), 7u)).x;
    return fract(f32(h >> 8u) / 16777216.0 + f32(frame % 4096u) * 0.618034);
}

/// The world direction of the view ray through the image's place `uv`.
fn view_ray(uv: vec2f, aspect: f32) -> vec3f {
    let lens = uniforms.view.z;
    let v = normalize(vec3f((uv.x * 2.0 - 1.0) * lens * aspect, (1.0 - uv.y * 2.0) * lens, -1.0));
    let cp = cos(uniforms.view.y);
    let sp = sin(uniforms.view.y);
    let pitched = vec3f(v.x, v.y * cp - v.z * sp, v.y * sp + v.z * cp);
    let cy = cos(uniforms.view.x);
    let sy = sin(uniforms.view.x);
    return vec3f(pitched.x * cy + pitched.z * sy, pitched.y, -pitched.x * sy + pitched.z * cy);
}

fn effect(input: EffectInput) -> vec4f {
    let dir = view_ray(input.uv, input.size.x / input.size.y);
    let alt = uniforms.view.w;
    let eye = vec3f(0.0, alt, 0.0);
    let c = dot(dir, uniforms.sun.xyz);
    // The haze's color toward this column: the sky just over the horizon there.
    let haze = textureSampleLevel(horizon, horizonSampler, effectPassUv(vec2f(input.uv.x, 0.5)), 0.0).rgb * uniforms.layers.w;
    // The span of the ray in the shell of cloud: from the camera, which stands in the shell, to the
    // deck's base below or the ceiling above, and no farther than the far reach.
    let base = sphere_hits(alt, dir, DECK_BASE);
    let ceiling = sphere_hits(alt, dir, CEILING);
    let leave = min(select(ceiling.y, base.x, base.x > 0.0), FAR);
    var clear = 1.0;
    var light = vec3f(0.0);
    // The size of a pixel per km of distance, for the noise's mip level.
    let pixel = 2.0 * uniforms.view.z / input.size.y;
    let steps = u32(uniforms.sunLight.w);
    var t = start_share(input.pixel, u32(uniforms.sun.w)) * 0.06;
    for (var i = 0u; i < steps; i++) {
        if t >= leave || clear < 0.01 {
            break;
        }
        let p = eye + dir * t;
        let h = altitude(p);
        let w = weather_at(p.xz);
        // Longer steps farther out, where the haze hides the detail anyway.
        let stride = 0.05 + t * 0.012;
        // Clear air over the local tops: skip ahead in long steps.
        if h > w.g * CEILING + 0.1 {
            t += stride * 3.0;
            continue;
        }
        let lod = log2(max(t * pixel * 64.0 / SHAPE_TILE, 1.0));
        let d = density(p, h, w, t < uniforms.field.w, lod);
        if d > 0.002 {
            let f = (h - DECK_BASE) / max(w.g * CEILING - DECK_BASE, 0.05);
            let sigma = d * EXTINCTION;
            let source = (sunlight(p, h, w, c, lod) + skylight(f)) * ALBEDO;
            let pass = exp(-sigma * stride);
            // The light of this step, integrated over the step so it holds at any step length.
            let lit = source * (1.0 - pass);
            // The air between the camera and this step fades the cloud toward the haze's color.
            let air = exp(-t / uniforms.sky.w);
            light += clear * mix(haze * (1.0 - pass), lit, air);
            clear *= pass;
        }
        t += stride;
    }
    // The high sheet of cirrus behind the shell, where an upward ray meets it. A streak noise that
    // runs along the wind, lit by the sun with the earth's shadow at its height, so it glows red
    // after the sun has left the deck. Its look is left to the builder; this only places it.
    let sheet = sphere_hits(alt, dir, HIGH_SHEET).y;
    if sheet > 0.0 && clear > 0.01 && uniforms.layers.x > 0.0 {
        let p = eye + dir * sheet;
        let q = (p.xz + vec2f(uniforms.field.x, uniforms.field.y) * 1.6) / 40.0;
        let streak = shape_at(vec3f(q.x * 0.25, q.y, 0.37), 1.0).r;
        let cover = clamp(remap(streak, 1.0 - uniforms.layers.x, 1.0, 0.0, 1.0), 0.0, 1.0);
        let alpha = cover * uniforms.layers.y;
        let lit = uniforms.sunLight.rgb * sun_visible(p, HIGH_SHEET) * phase(c, 1.0) * 0.6
            + uniforms.sky.rgb * 0.5;
        let air = exp(-sheet / (uniforms.sky.w * 2.0));
        light += clear * alpha * mix(haze, lit, air);
        clear *= 1.0 - alpha;
    }
    return vec4f(light, clear);
}
