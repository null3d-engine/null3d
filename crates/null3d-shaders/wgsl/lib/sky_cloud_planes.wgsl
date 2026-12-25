#define_import_path null3d::sky_cloud_planes

// The physical sky's layered clouds as flat planes, for the tiers that march no clouds and for the
// sky maps, and for the march's sheets: each layer is a plane at the middle of its body, seen from
// below or from above, as far as the march reaches. The plane takes the layer's places, drift and coverage, so its pattern
// moves as the march's does. Its noise is worked out in the shader, as the flat layer's is, and
// repeats over the same period as the noise field, which the places wrap into.
//
// A plane is lit as the flat layer is, by the lights at the camera: a thick plane's base is shaded
// from below, and its top is lit from above. The air between the camera and a plane hazes it
// toward the sky behind it.
#import null3d::noise::{pcg3d, to_unit}
#import null3d::atmosphere::{cloud_body, cloud_closed, cloud_closing, cloud_disc_opacity, cloud_glow}
#import null3d::atmosphere::{cloud_octave_share, cloud_slant, CLOUD_NOISE_VARIANCE}
#import null3d::sky_scattering::{Air, CloudLayerValues, medium_at, ray_sphere, PI}
#import null3d::sky_clouds::{silver_lining}

/// The field's texels across a side, over which every octave of a plane's noise repeats, as the
/// volumetric field's does.
const PLANE_PERIOD: f32 = 64.0;

/// The texels across a cell of a plane's coarsest shape octave and of its coverage octave.
const SHAPE_CELL: f32 = 8.0;
const WEATHER_CELL: f32 = 16.0;

/// The coverage field's scale against a layer's shape, as the renderer's `cloud_layers` module
/// scales its places. The march reads it too.
const WEATHER_SCALE: f32 = 0.157;

/// The distances, in kilometres, over which a deck seen at a grazing angle takes its solid cover:
/// from [`GRAZE_NEAR`] to [`GRAZE_FAR`], and the share of the extra cover that it takes there.
/// The march reads them too.
const GRAZE_NEAR: f32 = 15.0;
const GRAZE_FAR: f32 = 55.0;
const GRAZE_COVER: f32 = 0.55;

/// The farthest that the layered clouds draw along a ray, in kilometres, the march and the planes
/// alike, as the renderer's `cloud_layers` module holds it, and the share of that reach over which
/// a plane fades out.
const CLOUDS_FARTHEST: f32 = 320.0;
const PLANE_FADE: f32 = 0.4;

/// 2D gradient noise over cells `cell` texels wide at the place `p` in texels, from about -1 to 1.
/// It repeats every [`PLANE_PERIOD`] texels, for a cell that divides it by a power of two.
fn plane_noise(p: vec2f, cell: f32, seed: u32) -> f32 {
    let q = p / cell;
    let i = floor(q);
    let f = q - i;
    let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let mask = vec2i(i32(PLANE_PERIOD / cell) - 1);
    let c = vec2i(i);
    let a = plane_gradient(c & mask, seed);
    let b = plane_gradient((c + vec2i(1, 0)) & mask, seed);
    let e = plane_gradient((c + vec2i(0, 1)) & mask, seed);
    let g = plane_gradient((c + vec2i(1, 1)) & mask, seed);
    let n = mix(
        mix(dot(a, f), dot(b, f - vec2f(1.0, 0.0)), u.x),
        mix(dot(e, f - vec2f(0.0, 1.0)), dot(g, f - vec2f(1.0, 1.0)), u.x),
        u.y,
    );
    return n * 1.6;
}

/// The gradient at the lattice corner `c`, each part spread evenly from -1 to 1, as the flat
/// layer's noise spreads its own, so the noise's variance is the same.
fn plane_gradient(c: vec2i, seed: u32) -> vec2f {
    let h = pcg3d(vec3u(bitcast<u32>(c.x), bitcast<u32>(c.y), seed));
    return vec2f(to_unit(h.x), to_unit(h.y)) * 2.0 - 1.0;
}

/// Four octaves of the plane's noise at `p` in texels, from cells of [`SHAPE_CELL`] texels down,
/// for a pixel `width` texels wide. An octave finer than the pixel fades to its mean of 0. The sum
/// is `x`, and the variance that the faded octaves leave out is `y`.
fn plane_fbm(p: vec2f, width: f32, seed: u32) -> vec2f {
    var result = 0.0;
    var lost = 0.0;
    var amplitude = 1.0;
    var cell = SHAPE_CELL;
    for (var k = 0u; k < 4u; k++) {
        let share = cloud_octave_share(width / cell);
        if share > 0.0 {
            result += amplitude * share * plane_noise(p, cell, seed + k);
        }
        lost += amplitude * amplitude * (1.0 - share * share);
        amplitude *= 0.5;
        cell *= 0.5;
    }
    return vec2f(result, lost * CLOUD_NOISE_VARIANCE);
}

/// The plane of `layer` along the unit ray `d` from a camera `height` kilometres above a planet of
/// radius `bottom`, for a pixel `pixel` radians wide, with the pattern of seed `seed`: in `x` the
/// distance along the ray to the plane in kilometres, in `y` the share of the light behind that
/// the plane hides, and in `z` how thick the cloud stands there, from 0 at its edge to 1 at its
/// thickest. A layer of no coverage, as the block's unused layers are, gives none. WebGL2's
/// variables hold no structures, so the plane is a vector.
fn cloud_plane(layer: CloudLayerValues, height: f32, bottom: f32, d: vec3f, pixel: f32, seed: u32) -> vec4f {
    let heights = layer.heights;
    if heights.w <= 0.0 {
        return vec4f(0.0);
    }
    let middle = (heights.x + heights.y) * 0.5;
    let camera = vec3f(0.0, bottom + height, 0.0);
    let t = ray_sphere(camera, d, bottom + middle);
    let ground = ray_sphere(camera, d, bottom);
    if t <= 0.0 || t > CLOUDS_FARTHEST || (ground > 0.0 && ground < t) {
        return vec4f(0.0);
    }
    let p = camera + d * t;
    let up = normalize(p);
    let across = (d * t).xz;
    let texels = layer.shape.y;
    // A pixel's footprint on the plane stretches along the view as the view grazes it, and keeps
    // its width across. The noise fades its octaves at the footprint's mean width, so a grazing
    // view keeps the detail across that the footprint resolves.
    let slant = max(abs(dot(up, d)), 0.02);
    let width = pixel * t * texels / sqrt(slant);
    let shape = plane_fbm(across * texels + layer.place.xy, width, seed);
    let weather_width = width * WEATHER_SCALE / WEATHER_CELL;
    let weather_share = cloud_octave_share(weather_width);
    let weather_at = across * (texels * WEATHER_SCALE) + layer.weather.xy;
    let weather = plane_noise(weather_at, WEATHER_CELL, seed + 7u) * weather_share;
    let density = clamp(shape.x * 0.7 + 0.5, 0.0, 1.0);
    // A deck seen far along a grazing view passes many cells, and the heaps in one cell's gaps
    // lie behind another's cloud, so its share of the view rises with the distance.
    let graze = smoothstep(GRAZE_NEAR, GRAZE_FAR, t);
    let cover = clamp(
        max(heights.w + weather * 0.35, min(heights.w * (1.0 + GRAZE_COVER * graze), 1.0)),
        0.0,
        1.0,
    );
    let open = density - (1.0 - cover);
    let excess = open + cloud_closed(open, cloud_closing(heights.w));
    let lost = shape.y * 0.49 + 0.1225 * (1.0 - weather_share * weather_share) * CLOUD_NOISE_VARIANCE;
    let body = cloud_body(excess, lost);
    if body <= 0.0 {
        return vec4f(0.0);
    }
    let thickness = clamp(excess / 0.4, 0.0, 1.0);
    // A body's opacity follows the depth that the ray crosses, which grows as the view grazes the
    // layer: a deck seen across the horizon stands solid, where its vertical depth alone would
    // leave gaps and show the sky through it. A sheet keeps the layer's opacity.
    let depth = layer.shape.x * (heights.y - heights.x) * mix(0.2, 1.0, thickness) / slant;
    let solid = select(1.0 - exp(-depth), layer.place.w, heights.y <= heights.x);
    let fade = 1.0 - smoothstep(CLOUDS_FARTHEST * (1.0 - PLANE_FADE), CLOUDS_FARTHEST, t);
    return vec4f(t, body * solid * fade, thickness, 0.0);
}

/// The light `sky` in the unit direction `d` with the layered clouds' planes over it, and the share of
/// `sky` that shows through them in `w`, for a pixel `pixel` radians wide. `sky` holds the stars, and
/// `haze` is the sky's light alone, which hazes a cloud. `zenith` is the sky's light straight up,
/// `sun_light` and `moon_light` the lights at the camera, `sun_toward` and `moon_toward` the unit directions toward
/// them, and `air` the air. `layered`, `motion` and the four layers `l0` to `l3` are the physical
/// sky's block's values of the layered clouds. A shader passes each layer from the block on its
/// own: a copy of the whole block would copy its array, and WebGL2's variables hold no array of
/// structures. `glow` is 1 for a view, whose clouds glow where a light stands behind them, and 0
/// for a map of the sky.
fn cloud_planes(
    d: vec3f,
    sky: vec3f,
    haze: vec3f,
    zenith: vec3f,
    sun_light: vec3f,
    moon_light: vec3f,
    sun_toward: vec3f,
    moon_toward: vec3f,
    air: Air,
    layered: vec4f,
    motion: vec4f,
    l0: CloudLayerValues,
    l1: CloudLayerValues,
    l2: CloudLayerValues,
    l3: CloudLayerValues,
    pixel: f32,
    glow: f32,
) -> vec4f {
    let height = layered.z;
    let bottom = air.ground.w;
    let seed = u32(layered.w) * 4u;
    let planes = array(
        cloud_plane(l0, height, bottom, d, pixel, seed),
        cloud_plane(l1, height, bottom, d, pixel, seed + 1u),
        cloud_plane(l2, height, bottom, d, pixel, seed + 2u),
        cloud_plane(l3, height, bottom, d, pixel, seed + 3u),
    );
    let heights = array(l0.heights, l1.heights, l2.heights, l3.heights);
    // The planes blend from the farthest to the nearest.
    var color = sky;
    var drawn = 1e9;
    // The share of the light behind that every plane leaves, and the share of each light that the
    // planes send to the camera.
    var left = 1.0;
    // The share of the sky's own light that shows through every plane.
    var clear = 1.0;
    var sent = vec2f(0.0);
    let cosines = vec2f(dot(d, sun_toward), dot(d, moon_toward));
    for (var k = 0u; k < 4u; k++) {
        var far = -1.0;
        var pick = 0u;
        for (var i = 0u; i < 4u; i++) {
            let t = planes[i].x;
            if planes[i].y > 0.0 && t < drawn && t > far {
                far = t;
                pick = i;
            }
        }
        if far < 0.0 {
            break;
        }
        drawn = far;
        let plane = planes[pick];
        let layer = heights[pick];
        let above = height > (layer.x + layer.y) * 0.5;
        // A thick base stands in its own shade, while a top seen from above takes the light.
        let shade = select(mix(1.0, 0.4, plane.z), mix(0.85, 1.0, plane.z), above);
        let edge = (1.0 - plane.z) * 0.8;
        let lining = vec2f(silver_lining(cosines.x), silver_lining(cosines.y));
        let share = (vec2f(0.55 * shade) + 0.35 * lining * edge) / PI;
        let cloud = zenith * mix(0.8, 1.4, shade) + sun_light * share.x + moon_light * share.y;
        sent = mix(sent, share, plane.y);
        left *= 1.0 - plane.y;
        // The air between hides the cloud as it hides the sky behind it.
        let medium = medium_at(air, (height + layer.x) * 0.5);
        let through = exp(-medium.extinction * (plane.x * motion.z));
        let seen = dot(through, vec3f(0.2126, 0.7152, 0.0722));
        let disc = cloud_disc_opacity(max(cosines.x, cosines.y), plane.y);
        let hidden = mix(plane.y, disc, glow);
        color = mix(color, mix(haze, cloud, seen), hidden);
        clear *= 1.0 - hidden;
    }
    let through_cloud = sun_light * cloud_glow(cosines.x, 1.0 - left, sent.x, cloud_slant(d.y, sun_toward.y))
        + moon_light * cloud_glow(cosines.y, 1.0 - left, sent.y, cloud_slant(d.y, moon_toward.y));
    return vec4f(color + through_cloud * glow, clear);
}
