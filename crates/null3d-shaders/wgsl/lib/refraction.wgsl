#define_import_path null3d::refraction
#import null3d::globals::{EnvironmentLight}
#import null3d::ibl::{environment_map, has_environment, map_direction}
#import null3d::tables::{environment_sampler}
#import null3d::ibl::{roughness_level}
#import null3d::mesh::{ambient_light, frame}
#import null3d::depth::{distance_code}

// Light that passes through a surface, as three.js's MeshPhysicalMaterial lets it through
// (transmission_pars_fragment, after the glTF Sample Viewer). The camera's view copies the color of
// its opaque objects into a texture with a whole chain of mip levels before its transparent pass,
// in which such surfaces draw. A surface finds where the light that reaches it left that copy: it
// follows the refracted view ray through the volume under it, as thick as the material says, and
// projects the ray's exit point onto the screen. It samples the copy there, at a mip level that its
// roughness sets, with three.js's bicubic filter across two levels, and the volume's color
// absorbs part of the light over the ray's length, by Beer's law.
//
// The copy has the canvas's size, and the frame draws the render size into its corner: the first
// rows on WebGPU, and the last on WebGL2, which counts rows from the bottom. On the 8-bit path it
// holds display color, decoded to linear by its sRGB format. Views other than the camera's have
// no copy, as the frame's values say: there the light comes from the environment, along the
// refracted ray.
//
// The copy's first level keeps the opaque depth's distance code in its alpha. Where the bent ray
// lands on an opaque surface that stands in front of the surface, such as a flower on the bank in
// front of water, that surface cannot be what light passes through. The light then comes from
// the surface's own pixel, unbent, whose opaque surface the depth test keeps behind it.

/// The copy of the view's opaque color, at binding 15 of the frame's group. The environment's
/// sampler reads it with a linear filter between levels.
@group(0) @binding(15) var transmission_map: texture_2d_array<f32>;

/// True while the view's frame copied its opaque color for surfaces that let light through.
fn has_copy() -> bool {
    return frame.camera_world.w > 0.5;
}

/// The direction and length of the path that light takes through a volume of `thickness` in the
/// mesh's own units, which `scale` turns into world units along each axis, after it enters it
/// toward the camera at a surface of unit normal `normal` with index of refraction `ior`. `to_view`
/// points from the surface toward the camera.
fn volume_ray(normal: vec3f, to_view: vec3f, thickness: f32, ior: f32, scale: vec3f) -> vec3f {
    let refracted = refract(-to_view, normal, 1.0 / ior);
    return normalize(refracted) * thickness * scale;
}

/// The share of each primary that a volume lets through over `distance`: `color` after
/// `attenuation_distance`, by Beer's law, or all of it where the distance is 0, the volume that
/// absorbs nothing.
fn volume_attenuation(distance: f32, color: vec3f, attenuation_distance: f32) -> vec3f {
    if attenuation_distance <= 0.0 {
        return vec3f(1.0);
    }
    let coefficient = -log(max(color, vec3f(1e-6))) / attenuation_distance;
    return exp(-coefficient * distance);
}

/// The roughness that blurs the light through a surface: none at an index of refraction of 1, and
/// all of its roughness from 1.5, in a straight line between them.
fn refraction_roughness(roughness: f32, ior: f32) -> f32 {
    return roughness * saturate(ior * 2.0 - 2.0);
}

// The B-spline weights of three.js's bicubic filter (Mipped Bicubic Texture Filtering by N8): the
// two amplitudes and the two offsets of each axis, at the fraction `a` between texels.
fn bspline_g0(a: f32) -> f32 {
    return (a * (a * (-a + 3.0) - 3.0) + 1.0 + a * a * (3.0 * a - 6.0) + 4.0) / 6.0;
}
fn bspline_g1(a: f32) -> f32 {
    return (a * (a * (-3.0 * a + 3.0) + 3.0) + 1.0 + a * a * a) / 6.0;
}
fn bspline_h0(a: f32) -> f32 {
    let w0 = a * (a * (-a + 3.0) - 3.0) + 1.0;
    let w1 = a * a * (3.0 * a - 6.0) + 4.0;
    return -1.0 + w1 / (w0 + w1);
}
fn bspline_h1(a: f32) -> f32 {
    let w2 = a * (a * (-3.0 * a + 3.0) + 3.0) + 1.0;
    let w3 = a * a * a;
    return 1.0 + w3 / (w2 + w3);
}

/// The copy at texture coordinates `uv` of mip level `level`, through a cubic B-spline over the
/// level's texels, from four linear samples.
fn bicubic_level(uv: vec2f, level: f32) -> vec3f {
    let size = vec2f(textureDimensions(transmission_map, i32(level)));
    let at = uv * size + 0.5;
    let whole = floor(at);
    let part = at - whole;
    let g0 = vec2f(bspline_g0(part.x), bspline_g0(part.y));
    let g1 = vec2f(bspline_g1(part.x), bspline_g1(part.y));
    let h0 = (whole + vec2f(bspline_h0(part.x), bspline_h0(part.y)) - 0.5) / size;
    let h1 = (whole + vec2f(bspline_h1(part.x), bspline_h1(part.y)) - 0.5) / size;
    let s00 = textureSampleLevel(transmission_map, environment_sampler, h0, 0, level).rgb;
    let s10 = textureSampleLevel(transmission_map, environment_sampler, vec2f(h1.x, h0.y), 0, level).rgb;
    let s01 = textureSampleLevel(transmission_map, environment_sampler, vec2f(h0.x, h1.y), 0, level).rgb;
    let s11 = textureSampleLevel(transmission_map, environment_sampler, h1, 0, level).rgb;
    return g0.y * (g0.x * s00 + g1.x * s10) + g1.y * (g0.x * s01 + g1.x * s11);
}

/// How much smaller an opaque surface's distance code must be than the surface's own before it
/// counts as standing in front of it: one step of the code that the copy's alpha keeps, 8 bits on
/// the 8-bit path and a half float's 11 bits of precision on the HDR path, and half an 8-bit step
/// more, about 2% of the distance, for the place where the opaque surface meets the surface.
#ifdef TONE_MAP
const IN_FRONT: f32 = 1.5 / 255.0;
#else
const IN_FRONT: f32 = 0.5 / 255.0 + 1.0 / 2048.0;
#endif

/// The nearest distance code that the copy keeps at `code_place`, a place in pixels down from the
/// drawn corner's top-left that `code_drawn` sizes in the copy of size `code_full`, and at the four
/// pixels beside it, which the copy's filter reads too. An opaque edge's pixel can hold the color
/// of the surface in front with the depth of the one behind. Its names appear in no other code of
/// the builds that hold it: a shared name would renumber the other code's names in those builds,
/// and the builds would share less of their text.
fn nearest_code(code_place: vec2f, code_drawn: vec2f, code_full: vec2f) -> f32 {
    var code_nearest = 1.0;
    for (var code_tap = 0; code_tap < 5; code_tap++) {
        let tap_side = select(-1.0, 1.0, (code_tap & 1) == 1) * select(0.0, 1.0, code_tap > 0);
        let tap_offset = select(vec2f(0.0, tap_side), vec2f(tap_side, 0.0), code_tap < 3);
        var code_texel = vec2i(clamp(code_place + tap_offset, vec2f(0.5), code_drawn - 0.5));
#ifdef WEBGL2
        code_texel.y = i32(code_full.y) - 1 - code_texel.y;
#endif
        code_nearest = min(code_nearest, textureLoad(transmission_map, code_texel, 0, 0).a);
    }
    return code_nearest;
}

/// The share of the room up to the screen's edge that a bend may take before it is shortened.
const FREE_BEND: f32 = 1.0 / 3.0;

/// The place that a ray bent from pixel `bend_from` to `bend_to` reads, both inside or past a drawn
/// part of `bend_drawn` pixels. Each axis keeps the bend while it takes up a small share of the
/// room between `bend_from` and the edge ahead of it. A longer bend levels off toward twice that
/// share, so its end comes near the edge and never passes it.
///
/// The curve has no kink where the shortening starts. For one bend over rows of pixels that come
/// nearer to the edge, the places that they read move on toward the edge at every row, so the
/// picture neither folds back nor repeats a row in streaks.
fn shortened_bend(bend_from: vec2f, bend_to: vec2f, bend_drawn: vec2f) -> vec2f {
    let bend = bend_to - bend_from;
    let bend_room = select(bend_from, bend_drawn - bend_from, bend > vec2f(0.0));
    let bend_free = bend_room * FREE_BEND;
    let bend_long = abs(bend) > bend_free;
    let bend_length = max(abs(bend), vec2f(1e-4));
    let bend_level = 2.0 * bend_free - bend_free * bend_free / bend_length;
    return select(bend_to, bend_from + sign(bend) * bend_level, bend_long);
}

/// The copy's light at the point that `clip`, a position in clip space, projects to, blurred by
/// `roughness` of a surface with index of refraction `ior`. A bend that would leave the part of the
/// copy that the frame drew is shortened. Where the copy's opaque surface there stands in front of
/// the surface at `surface_at`, its fragment position, the light comes from that pixel instead.
fn copied_light(clip: vec4f, surface_at: vec3f, roughness: f32, ior: f32) -> vec3f {
    let full = vec2f(textureDimensions(transmission_map, 0));
    let drawn = frame.target_size.xy;
    // Down from the drawn corner's top-left, in its pixels.
    let ndc = clip.xy / clip.w;
    let pixel = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5) * drawn;
    // The copy holds nothing past the drawn part's edge. A bend that would reach past it, or close
    // to it, is shortened by the room that the surface's own pixel leaves.
#ifdef WEBGL2
    let own_pixel = vec2f(surface_at.x, full.y - surface_at.y);
#else
    let own_pixel = surface_at.xy;
#endif
    let read_pixel = shortened_bend(own_pixel, pixel, drawn);
    var uv = clamp(read_pixel, vec2f(0.5), drawn - 0.5) / full;
#ifdef WEBGL2
    uv.y = 1.0 - uv.y;
#endif
    if nearest_code(read_pixel, drawn, full) < distance_code(surface_at.z) - IN_FRONT {
        // A fragment's position counts rows as the copy keeps them on each GPU path.
        uv = surface_at.xy / full;
    }
    let last = floor(log2(max(full.x, full.y)));
    let level = min(log2(drawn.x) * refraction_roughness(roughness, ior), last);
    let low = floor(level);
    let below = bicubic_level(uv, low);
    let above = bicubic_level(uv, min(low + 1.0, last));
    return mix(below, above, level - low);
}

/// The environment's light from direction `d` as a surface of perceptual `roughness` takes it,
/// times the environment's intensity, or the frame's ambient and hemisphere light along `d` without
/// an environment.
fn surrounding_light(env: EnvironmentLight, d: vec3f, roughness: f32) -> vec3f {
    if !has_environment(env) {
        return ambient_light(d);
    }
    let level = roughness_level(roughness, env.params.x);
    let light = textureSampleLevel(environment_map, environment_sampler, map_direction(env, d), level);
    return light.rgb * env.params.y;
}

/// The light that leaves the volume at `exit` along the ray that index of refraction `ior` bends
/// to: the copy's light where that point projects to, or the environment's along the ray without a
/// copy.
fn refracted_light(
    exit: vec3f,
    surface_at: vec3f,
    normal: vec3f,
    to_view: vec3f,
    roughness: f32,
    ior: f32,
) -> vec3f {
    if has_copy() {
        return copied_light(
            frame.view_proj * vec4f(exit, 1.0),
            surface_at,
            roughness,
            ior,
        );
    }
    let d = normalize(refract(-to_view, normal, 1.0 / ior));
    return surrounding_light(frame.environment, d, refraction_roughness(roughness, ior));
}

/// The light that one color channel of the volume lets through: the ray that its index of
/// refraction `channel_ior` bends to, through the copy or the environment, times what the volume
/// lets through over the ray's length.
fn channel_light(
    surface_at: vec3f,
    relative: vec3f,
    normal: vec3f,
    to_view: vec3f,
    roughness: f32,
    thickness: f32,
    channel_ior: f32,
    attenuation: vec4f,
    scale: vec3f,
) -> vec3f {
    let ray = volume_ray(normal, to_view, thickness, channel_ior, scale);
    let light = refracted_light(
        relative + ray,
        surface_at,
        normal,
        to_view,
        roughness,
        channel_ior,
    );
    return light * volume_attenuation(length(ray), attenuation.rgb, attenuation.w);
}

/// The light that passes through a surface at `relative`, a position relative to the camera, of
/// unit `normal`, toward the camera along `to_view`, before the surface's own Fresnel term and
/// color take their share: the copy's light where the refracted ray leaves the volume, or the
/// environment's along the ray without a copy, times what the volume lets through over the ray.
/// `surface_at` is the fragment's position, `thickness` and `ior` the volume's thickness and index
/// of refraction, `attenuation` its color and distance, and `scale` the object's scale along each
/// axis. `dispersion` spreads the index of refraction over three rays, one per color: red's index
/// is (ior - 1) x 0.025 x `dispersion` below the volume's, blue's as far above, and green keeps it.
fn transmitted_light(
    surface_at: vec3f,
    relative: vec3f,
    normal: vec3f,
    to_view: vec3f,
    roughness: f32,
    thickness: f32,
    ior: f32,
    attenuation: vec4f,
    scale: vec3f,
    dispersion: f32,
) -> vec3f {
    if dispersion <= 0.0 {
        return channel_light(
            surface_at,
            relative,
            normal,
            to_view,
            roughness,
            thickness,
            ior,
            attenuation,
            scale,
        );
    }
    let half_spread = (ior - 1.0) * 0.025 * dispersion;
    let red = channel_light(
        surface_at,
        relative,
        normal,
        to_view,
        roughness,
        thickness,
        ior - half_spread,
        attenuation,
        scale,
    );
    let green = channel_light(
        surface_at,
        relative,
        normal,
        to_view,
        roughness,
        thickness,
        ior,
        attenuation,
        scale,
    );
    let blue = channel_light(
        surface_at,
        relative,
        normal,
        to_view,
        roughness,
        thickness,
        ior + half_spread,
        attenuation,
        scale,
    );
    return vec3f(red.r, green.g, blue.b);
}
