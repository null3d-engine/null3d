#define_import_path null3d::cloud_volume
#import null3d::noise
#import null3d::fullscreen::{triangle}
#import null3d::atmosphere::{cloud_body, cloud_horizon_fade, CLOUD_GLOW_INSIDE, CLOUD_GLOW_NEAR}

// The sky's volumetric cloud tier: a ray marched through a slab of cloud noise, lit by the sky's
// own sun, moon and overhead light. The flat layer that the lighter tiers draw is a plane of the
// same two-dimensional noise; this march gives that field a height, so a cloud's top lights while
// its base stays in shade and its edges shine toward the light.
//
// The two entry shaders that draw it bind one field for both of them, so this module names the
// bindings once: group 1's binding 6 is the noise field, a 3D texture that repeats at its edges,
// and binding 7 its sampler. Whatever else group 1 holds, the field sits at those numbers in
// both.
//
// The field holds four different numbers at each point of a 64-cube: a low-frequency shape, small
// round lumps, larger round lumps, and a low-frequency coverage. The clouds gather in the banks that
// the coverage gives. Each is a heap with a flat base and a round top, and two sizes of lump stand on
// it. A march of two reads toward each light shades it. The field's mip levels average each
// level's eight texels into one of the next, and the march reads the level whose texels match the
// pixel's footprint where each step stands, so the detail fades as the footprint grows toward the
// horizon rather than turning to grain. The renderer makes the field and its levels on the first
// frame that draws the tier, so no file ships and the noise is the same on every GPU.
//
// The camera's view, and a mirror that keeps a history, march in a full-screen step of their own,
// which averages each pixel over the frames: each frame starts the march at a different share of a
// step, and the step blends the result into a history that it reads where the last frame saw the
// pixel's direction. The clouds stand at the sky's distance, so a direction alone finds them in the
// last frame, once their drift is taken back. While the clouds drift or the view moves, each frame
// marches one block in sixteen, and the pixels that the last frame did not see, and moves the rest
// of the history. It does so in two draws: a small shader moves the history at every pixel, then
// the march draws over the blocks of its turn alone, so no kept pixel runs in the march's shader.
// Group 2 holds that history: the step's values, one history target and its sampler. The view's
// opaque pass then reads the history at its own pixel in place of a march.

@group(1) @binding(6) var cloud_field: texture_3d<f32>;
@group(1) @binding(7) var cloud_field_sampler: sampler;

/// The texels across a side of the noise field, which its coordinates repeat over.
const FIELD_SIZE: f32 = 64.0;

/// The field's texels in one unit of the flat layer's pattern, at a cloud scale of 1: a cell of the
/// field's lowest octave spans one unit of the pattern, so the banks of clouds carry the flat
/// layer's sizes. The renderer's cloud history reads it too.
const CLOUD_PATTERN_TEXELS: f32 = 14400.0;

/// The field's texels that the clouds drift across in a second at a cloud speed of 1, along each
/// of the field's two level axes. The renderer's cloud history reads it too.
const CLOUD_DRIFT_TEXELS: f32 = 8000.0;

/// The lights that shade the clouds: the sun's and the moon's directions and their light at the
/// camera, the light of the sky overhead, and the share of the light behind the clouds below which
/// the march stops.
struct CloudLight {
    sun_direction: vec3f,
    sun_light: vec3f,
    moon_direction: vec3f,
    moon_light: vec3f,
    ambient: vec3f,
    opaque: f32,
}

/// The share of the light behind a cloud below which the rest of the cloud hardly shows.
const CLOUD_OPAQUE: f32 = 0.02;

/// The cloud settings, in the flat layer's names: the pattern's scale, its drift, the share of the
/// sky that clouds cover and their density, and the elevation and time.
struct CloudField {
    settings: vec4f,
    place: vec2f,
}

/// The four numbers of the noise field at `p`, whose coordinates repeat every `FIELD_SIZE`, from
/// the mip level `level`: 0 for the field's own texels, and each level above it a footprint twice
/// as wide.
fn cloud_noise_at(p: vec3f, level: f32) -> vec4f {
    return textureSampleLevel(cloud_field, cloud_field_sampler, p / FIELD_SIZE, level);
}

/// How much of the light toward `cos_theta` from the view scatters to the camera: least away from
/// the light and most toward it, as a cloud's rim glows when a light stands behind it.
fn cloud_phase(cos_theta: f32) -> f32 {
    return 0.4 + 0.6 * pow(max(cos_theta, 0.0), 8.0);
}

/// The extinction at each step, as a multiple of a cloud's density.
const CLOUD_EXTINCTION: f32 = 9.0;

/// How much denser than [`CLOUD_EXTINCTION`] the clouds are to the eye. A solid cloud shows its
/// surface and the lumps on it, where a thin one shows a blur of its whole depth.
const CLOUD_SOLID: f32 = 4.0;

/// The shares of a cloud's body between which its density grows, which gives a crisp edge.
const EDGE_FROM: f32 = 0.15;
const EDGE_TO: f32 = 0.6;

/// How fast the crisp edge goes as a pixel averages more of the noise, for each unit of the lost
/// variance, the density of the averaged cloud, which hides less than a solid one with gaps, and the
/// lift that keeps its share of the sky.
const EDGE_AVERAGED: f32 = 60.0;
const AVERAGED_DENSITY: f32 = 0.7;
const AVERAGED_LIFT: f32 = 0.06;

/// The light that a step adds, as a multiple of the density and the step's length.
const CLOUD_SCATTERING: f32 = 1.6;

/// The share of the light that reaches an opaque cloud which the march reflects: the extinction
/// removes nine units per unit of density while the scattering adds 1.6. A sky that feeds the
/// march its own radiance, as the physical sky does, scales the light by the reciprocal so an
/// opaque cloud reflects the light it stands in, as the flat layer does.
const CLOUD_REFLECTANCE: f32 = CLOUD_SCATTERING / CLOUD_EXTINCTION;

/// The light that a cloud takes in under a sky that feeds the march its own radiance, as a multiple of
/// what reaches it. The round lumps shade each other, and this gives back what that takes, so the sky
/// is as bright as under the flat layer's even clouds.
const CLOUD_SHADED: f32 = 1.4;

/// The color of the light that a cloud gathers from a sky of the light `sky` all round it. The haze,
/// the ground and the other clouds send white light too, so it holds less of the sky's blue.
fn cloud_gathered(sky: vec3f) -> vec3f {
    let gray = dot(sky, vec3f(0.2126, 0.7152, 0.0722));
    return mix(sky, vec3f(gray), 0.6);
}

/// The light of the analytic sky on a cloud: the sky's light in one direction, and the sun's, as
/// multiples of what that sky's own model gives. The model's values reach the march unscaled, and
/// these bring a cloud's lit side above the sky behind it.
const ANALYTIC_SKY: f32 = 2.6;
const ANALYTIC_SUN: f32 = 2.7;

/// The height of a unit direction, as the sine of its elevation, below which a ray takes more steps
/// than the setting: 20 degrees up. Below it, each step keeps the length of a step of a ray at this
/// height, up to the most steps a ray takes.
const DEEP_SLAB_HEIGHT: f32 = 0.342;

/// The most steps of a ray, which cap the cost of a ray near the horizon, where the slab it crosses is
/// deepest: a count that finds the small clouds there, up to `x` times the setting for a low one, and
/// `y` times the setting for a high one.
const MOST_STEPS: u32 = 128u;
const MOST_TIMES = vec2u(4u, 2u);

/// The steps of a ray whose unit direction stands `height` up, for a march of `steps`: the setting
/// at 20 degrees up and above, and toward the horizon as many as keep each step as long as at 20
/// degrees, up to the cap of [`MOST_STEPS`]. The slab's depth along a ray grows as one over its
/// height, so a fixed count would take ever longer steps through the field there, and step over the
/// small far clouds.
fn cloud_step_count(height: f32, steps: u32) -> u32 {
    let deeper = ceil(f32(steps) * DEEP_SLAB_HEIGHT / max(height, 1e-3));
    let most = max(min(steps * MOST_TIMES.x, MOST_STEPS), steps * MOST_TIMES.y);
    return clamp(u32(min(deeper, 4096.0)), steps, most);
}

/// The length in texels up to which a full step follows the noise, or this share of the setting's own step
/// where that is longer. The march blurs what a longer step passes beyond it, so near the horizon a march
/// of few steps, or of small clouds, draws a soft bank in place of a few hits and many misses. At the
/// default size of the clouds, the steps of High and Ultra blur nothing from 3 degrees up.
const STEP_FOLLOWS: f32 = 1.0;
const STEP_OWN: f32 = 0.7;

/// The width in the field's texels to which a march of `steps` blurs the noise, for full steps of
/// `length` texels in a slab `slab` texels deep.
fn cloud_step_blur(length: f32, slab: f32, steps: u32) -> f32 {
    let own = slab / (DEEP_SLAB_HEIGHT * f32(steps));
    return max(length - max(STEP_OWN * own, STEP_FOLLOWS), 0.0);
}

/// The levels of the pattern that places the march's start: each level splits a square of pixels
/// into its four quarters, so the pattern spreads its values evenly over every aligned square of
/// up to 64 pixels on a side.
const START_LEVELS: u32 = 6u;

/// The share of a step, from 0 up to 1, at which the march of the pixel at whole-number column and
/// row `pixel` starts in frame `frame`.
///
/// With `pattern`, the four pixels of each aligned square of two take the four quarters of the
/// range, in the order of a 2 x 2 ordered dither, and the same holds for the four squares of each
/// square of four, and so on for six levels. A hash of each square's place turns or mirrors its
/// order, so the pattern has no grid of its own and no direction: its noise is fine and even, as
/// blue noise's is. Below the levels, the pixel's own hash fills the bits, so no two pixels start
/// alike. Each frame adds the golden ratio's fraction to every start, so a pixel's starts over the
/// frames spread evenly over the step, and their average converges quickly. A frame of 0 gives the
/// pattern alone, which a view that keeps no history marches with.
///
/// Without `pattern`, each pixel takes a random start of its own in every frame. A history at the
/// picture's size averages enough steps that the pattern's residual ripple is small; a history
/// drawn at half the size averages sixteen marches of a few steps, and the pattern's own squares
/// leave a ripple that repeats across the sky as a stipple. Random starts leave no grid: the few
/// frames' error is noise that the history smooths.
fn cloud_start(pixel: vec2u, frame: u32, pattern: bool) -> f32 {
    if !pattern {
        let seed = null3d::noise::pixel_hash(pixel) ^ (frame * 0x9e3779b9u);
        return null3d::noise::to_unit(null3d::noise::pcg(seed));
    }
    var bits = 0u;
    for (var level = 0u; level < START_LEVELS; level++) {
        let turn = null3d::noise::pixel_hash(pixel >> vec2u(level + 1u)) >> (3u * level);
        var at = ((pixel >> vec2u(level)) & vec2u(1u)) ^ vec2u(turn & 1u, (turn >> 1u) & 1u);
        if (turn & 4u) != 0u {
            at = at.yx;
        }
        let quarter = ((at.x ^ at.y) << 1u) | at.y;
        bits |= quarter << (30u - 2u * level);
    }
    bits |= null3d::noise::pixel_hash(pixel) >> (2u * START_LEVELS);
    return null3d::noise::to_unit(bits + frame * 0x9e3779b9u);
}

/// The width of the pixel of the unit direction `d` where its ray meets the flat layer's plane, across
/// the ray, in units of the plane's height: what the field's texels under one pixel grow from. Near the
/// horizon, a pixel covers a strip of the plane many times longer than it is wide. The march walks
/// along that strip, so a footprint of its length would blur the clouds twice, and leave the far ones
/// too thin. Call it where every pixel of the draw runs it, as screen-space derivatives need.
fn cloud_footprint(d: vec3f) -> f32 {
    return max(length(dpdx(d)), length(dpdy(d))) / max(d.y, 1e-3);
}

/// The variance of the value that the march compares with the coverage's threshold, among the
/// voxels of level 0 under one voxel of each mip level: the spread that the level's averaging takes
/// away. Levels 0 to 3, then 4 to 6 and the last again. The renderer's field test computes them from
/// the field's own voxels with the layered clouds' shares of its channels, which the flat keys' shares
/// come close to up to level 3. They lose more past it, near the horizon, where these clouds fade.
const CLOUD_LOST_LOW: vec4f = vec4f(0.0, 0.00212, 0.00623, 0.01298);
const CLOUD_LOST_HIGH: vec4f = vec4f(0.02301, 0.02471, 0.02568, 0.02568);

/// The variance that the field loses at the mip level `level`, between its whole levels.
fn cloud_lost_variance(level: f32) -> f32 {
    let at = min(level, 6.0);
    let low = mix(CLOUD_LOST_LOW, vec4f(CLOUD_LOST_LOW.yzw, CLOUD_LOST_HIGH.x), fract(at));
    let high = mix(CLOUD_LOST_HIGH, vec4f(CLOUD_LOST_HIGH.yzw, CLOUD_LOST_HIGH.w), fract(at));
    let whole = u32(at);
    return select(high[max(whole, 4u) - 4u], low[min(whole, 3u)], whole < 4u);
}

/// The slab's floor and depth, in heights of the flat layer's plane.
const SLAB_FLOOR: f32 = 0.55;
const SLAB_DEPTH: f32 = 0.9;

/// How far the noise falls from a cloud's middle to its top, which rounds the top over a flat base,
/// and the lift that gives back the share of the sky that the round tops and the lumps take.
const TOP_FALLS: f32 = 0.36;
const BODY_LIFT: f32 = 0.05;

/// The bodies of the clouds in one repeat of the banks that they gather in, along each axis, and the
/// mip levels that this scale stands for. The banks carry the flat layer's sizes, and the bodies
/// are somewhat wider than the slab is deep, as heaped clouds are.
const BODY_SCALE: f32 = 2.0;
const BODY_LEVELS: f32 = 1.0;

/// The full steps of the march between two reads of the banks, on a ray high enough that it crosses
/// little of a bank in them, and on a lower one. Longer stretches cut the banks' corners, and lose
/// small far clouds.
const BANK_STEPS = vec2f(4.0, 3.0);

/// How far the banks move the coverage: enough at a broken cover to part them by clear sky, and less
/// toward a full one, which has to close.
const BANK_SWING = vec2f(0.9, 0.6);
/// What a full cover adds, so that no gap stays where the noise is at its lowest.
const FULL_LIFT: f32 = 0.12;

/// The coverage that the banks of clouds leave at `across`, in the field's texels, from 0 up, for
/// the cover `cover`, read at the mip level `level`.
fn cloud_bank(across: vec2f, drift: f32, cover: f32, level: f32) -> f32 {
    let bank = cloud_noise_at(vec3f(across.x, drift * 0.15, across.y), max(level, 0.0)).a;
    let swing = mix(BANK_SWING.x, BANK_SWING.y, smoothstep(0.6, 1.0, cover));
    let lift = FULL_LIFT * smoothstep(0.75, 1.0, cover);
    return clamp(cover + (bank - 0.5) * swing, 0.0, 1.0) + lift;
}

/// How far the noise at `p`, a place in the field's texels at one scale on every axis, stands above
/// the threshold of `coverage`, at `height` in the slab, from 0 at its floor to 1 at its ceiling,
/// where a pixel reads the field at the mip level `level`. It holds the body of the clouds without
/// the lumps on their surface.
fn cloud_excess(p: vec3f, height: f32, drift: f32, coverage: f32, level: f32) -> f32 {
    let q = p * BODY_SCALE + vec3f(0.0, drift * 0.15, 0.0);
    let n = cloud_noise_at(q, max(level + BODY_LEVELS, 0.0));
    let fall = TOP_FALLS * smoothstep(0.15, 1.0, height);
    return n.r * 0.85 + n.g * 0.15 + n.b * 0.12 - (1.0 - coverage) - fall + BODY_LIFT;
}

/// The body's share of a place from [`cloud_excess`], for the same `level`.
fn cloud_share(excess: f32, level: f32) -> f32 {
    return cloud_body(excess, cloud_lost_variance(max(level + BODY_LEVELS, 0.0)));
}

/// The noise's variance below the footprint of a pixel that reads the field at the mip level `level`,
/// for a body with the share `lumps` of the lumps on it. The two sizes of lump together lose about
/// what the body's own noise does.
fn cloud_lost(level: f32, lumps: f32) -> f32 {
    return cloud_lost_variance(max(level + BODY_LEVELS, 0.0))
        + lumps * lumps * cloud_lost_variance(max(level + LUMP_LEVELS, 0.0));
}

/// The share of a cloud's full density where its body's share is `body`. A cloud near the camera has a
/// crisp edge. Where a pixel averages the noise, by the share `averaged`, the body's share is a mean
/// over solid cloud and clear air, so the density keeps it whole.
fn cloud_crisp(body: f32, averaged: f32) -> f32 {
    return mix(smoothstep(EDGE_FROM, EDGE_TO, body), body * AVERAGED_DENSITY, averaged);
}

/// The share of a cloud's density at `height` in the slab: it thins over a short way at the floor
/// and at the ceiling, so neither ends on a cut.
fn cloud_profile(height: f32) -> f32 {
    return smoothstep(0.0, 0.12, height) * (1.0 - smoothstep(0.8, 1.0, height));
}

/// The lumps on a cloud's surface: how many times the large ones repeat in one repeat of the banks,
/// and the small ones in one repeat of the large ones, each with the mip levels that it stands for.
/// Then the billows' mean in the field, how far each size moves the noise against the threshold,
/// and how far they eat into the body on average.
const LUMP_SCALE: f32 = 6.0;
const LUMP_LEVELS: f32 = 2.585;
const SMALL_SCALE: f32 = 3.0;
const SMALL_LEVELS: f32 = 1.585;
const LUMP_MEAN: f32 = 0.668;
const LARGE_LUMPS: f32 = 0.65;
const SMALL_LUMPS: f32 = 0.45;
const LUMPS_EAT: f32 = 0.1;
/// How far under and over the threshold a place with its large lumps lies where the small ones no
/// longer change what the march finds there.
const SMALL_COUNTS = vec2f(-0.25, 0.45);

/// How far under the threshold the body's noise lies where no lump swells out any more.
const LUMPS_LOOSE: f32 = -0.08;
/// How far above it the noise lies where no lump cuts into the body any more.
const LUMPS_DEEP: f32 = 0.6;

/// The noise `excess` above the threshold, from [`cloud_excess`], with the lumps at `p`, a place in
/// the field's texels at one scale on every axis, where a pixel reads the field at the mip level
/// `level`. `share` is how much of the lumps to add. A lump swells out only from a body, so none
/// floats loose beside it.
fn cloud_lumped(excess: f32, p: vec3f, level: f32, share: f32) -> f32 {
    let q = p * LUMP_SCALE;
    let large = cloud_noise_at(q, max(level + LUMP_LEVELS, 0.0)).b;
    let near = excess + (large - LUMP_MEAN) * LARGE_LUMPS * share - LUMPS_EAT;
    var small = LUMP_MEAN;
    if near > SMALL_COUNTS.x && near < SMALL_COUNTS.y {
        small = cloud_noise_at(q * SMALL_SCALE, max(level + LUMP_LEVELS + SMALL_LEVELS, 0.0)).b;
    }
    let swell = (large - LUMP_MEAN) * LARGE_LUMPS + (small - LUMP_MEAN) * SMALL_LUMPS;
    let held = smoothstep(LUMPS_LOOSE, 0.05, excess);
    return excess + (swell * select(1.0, held, swell > 0.0) - LUMPS_EAT * (2.0 - held)) * share;
}

/// The heights over a point, as shares of the slab, at which the march reads the cloud between it
/// and a light, and the share of the slab that each read stands for.
const SHADE_HEIGHTS = vec2f(0.08, 0.3);
const SHADE_PARTS = vec2f(0.2, 0.36);

/// The share of the light that fades with the cloud between, and how fast it does. The rest has
/// scattered so often that it fades slowly.
const SHADE_FAST: f32 = 0.55;
const SHADE_RATE: f32 = 2.0;
const SHADE_SLOW: f32 = 0.05;

/// The least height of a light, as the sine of its elevation, that the shading of the clouds counts
/// with. The way through the slab toward a lower one is longer than the reads can follow.
const LEAST_LIGHT_HEIGHT: f32 = 0.25;

/// The share of the light from the unit direction `toward` that a point in a cloud gets and passes
/// on, for the point at `p`, in the field's texels, and at `height` in the slab. `slab` is the slab's
/// depth in the field's texels and `thick` the optical depth of a full slab straight up. The light
/// scatters many times in a cloud, so part of it fades slowly.
fn cloud_shade(
    toward: vec3f,
    p: vec3f,
    height: f32,
    drift: f32,
    coverage: f32,
    level: f32,
    slab: f32,
    thick: f32,
) -> f32 {
    let climb = vec3f(toward.xz / max(toward.y, LEAST_LIGHT_HEIGHT), 1.0).xzy;
    let way = climb * slab;
    var depth = 0.0;
    for (var k = 0u; k < 2u; k++) {
        let h = height + SHADE_HEIGHTS[k];
        if h < 1.0 {
            let excess = cloud_excess(p + way * SHADE_HEIGHTS[k], h, drift, coverage, level);
            depth += cloud_share(excess, level) * SHADE_PARTS[k] * cloud_profile(h);
        }
    }
    depth *= thick * length(climb);
    return SHADE_FAST * exp(-SHADE_RATE * depth) + (1.0 - SHADE_FAST) * exp(-SHADE_SLOW * depth);
}

/// The way of a view ray through the slab: its unit direction, the clouds' drift and the field's
/// texels in a unit of the way, where it enters the slab and how far it goes there, the field's texels
/// under a pixel at the flat layer's plane, and the share of the lumps on the clouds.
struct CloudWay {
    d: vec3f,
    drift: f32,
    texels: f32,
    bottom: f32,
    thickness: f32,
    spread: f32,
    lumps: f32,
}

/// The cloud at one place of a view ray: the place in the field's texels, its height in the slab and
/// its mip level, how far the noise stands above the threshold, the body's share there, and the share
/// of the full density.
struct CloudPoint {
    p: vec3f,
    height: f32,
    level: f32,
    excess: f32,
    body: f32,
    amount: f32,
}

/// The share of the full density up to which a place counts as clear air.
const LEAST_AMOUNT: f32 = 0.002;

/// How far under the threshold the noise lies where a step through clear air has its full length, and
/// the least and the most of that length that a step takes: short ones close to a cloud, where a thin
/// lump would fall between two steps, and long ones far from any. No step passes a stretch of
/// [`BANK_STEPS`], so a low ray stops at that.
const CLEAR_STEP: f32 = 0.2;
const CLEAR_STEPS = vec2f(0.4, 4.0);
/// How often the march halves the step in which it enters a cloud, and the length of the first step
/// behind the surface, which grows by its own length at each later one, up to the longest. What lies
/// deep in a cloud hardly shows.
const ENTRY_HALVINGS: u32 = 1u;
const FIRST_STEP: f32 = 0.1;
const DEEP_STEP: f32 = 3.0;
/// The least share of a pixel's light that a step must hold to read its own shade. A lesser one takes
/// the shade of the step before it.
const LEAST_SHADED: f32 = 0.08;
/// The most steps that a ray takes, as a multiple of the full steps that its way holds. The short steps
/// beside the clouds need them. No ray has been seen to take more than half as many, so the limit only
/// bounds the loop.
const SHORT_STEPS: u32 = 6u;

/// The coverage that the banks leave on the view ray `way`, `travelled` past where it enters the
/// slab, for the cover `cover`.
fn cloud_way_bank(way: CloudWay, travelled: f32, cover: f32) -> f32 {
    let height = min(travelled / way.thickness, 1.0);
    let level = log2(max(way.spread * (SLAB_FLOOR + SLAB_DEPTH * height), 1e-6));
    let across = way.d.xz * (way.bottom + travelled) * way.texels + vec2f(way.drift);
    return cloud_bank(across, way.drift, cover, level);
}

/// The cloud on the view ray `way`, `travelled` past where it enters the slab, under a bank of clouds
/// that leaves `coverage`.
fn cloud_step(way: CloudWay, travelled: f32, coverage: f32) -> CloudPoint {
    let t = way.bottom + travelled;
    let height = travelled / way.thickness;
    let across = way.d.xz * t * way.texels + vec2f(way.drift);
    let p = vec3f(across.x, way.d.y * t * way.texels, across.y);
    let level = log2(max(way.spread * (SLAB_FLOOR + SLAB_DEPTH * height), 1e-6));
    let profile = cloud_profile(height);
    if profile <= 0.0 {
        return CloudPoint(p, height, level, 0.0, 0.0, 0.0);
    }
    var excess = cloud_excess(p, height, way.drift, coverage, level);
    // The lumps show at the surface alone, so only a step near it reads them.
    if excess > LUMPS_LOOSE && excess < LUMPS_DEEP {
        excess = cloud_lumped(excess, p, level, way.lumps);
    }
    let lost = cloud_lost(level, way.lumps);
    let averaged = clamp(EDGE_AVERAGED * lost, 0.0, 1.0);
    let body = cloud_body(excess + AVERAGED_LIFT * averaged, lost);
    return CloudPoint(p, height, level, excess, body, cloud_crisp(body, averaged) * profile);
}

/// The coverage at `along`, counted in stretches of the march from the middle one of `banks`: the banks at
/// the start of the stretch before, at the start of this one and at its end.
fn cloud_banks_at(banks: vec3f, along: f32) -> f32 {
    return select(mix(banks.y, banks.z, along), mix(banks.x, banks.y, along + 1.0), along < 0.0);
}

/// The clouds that the unit ray `d` meets, as light premultiplied by their opacity in `rgb`, and
/// their opacity in `w`. `steps` is the march's step count, 0 for no clouds; `start` is the share
/// of a step at which the march starts, from [`cloud_start`]; and `footprint` is the pixel's
/// footprint, from [`cloud_footprint`].
fn cloud_march(
    d: vec3f,
    light: CloudLight,
    field: CloudField,
    steps: u32,
    start: f32,
    footprint: f32,
) -> vec4f {
    let scale = field.settings.x;
    let speed = field.settings.y;
    let cover = field.settings.z;
    let density_setting = field.settings.w;
    let elevation = mix(1.0, 0.1, field.place.x);
    let time = field.place.y;
    if steps == 0u || d.y <= 0.0 || cover <= 0.0 {
        return vec4f(0.0);
    }
    // The flat layer's plane stands where a ray through the sky meets `d.xz / (d.y * elevation)`.
    // The slab that the march crosses lies about that height, so the pattern keeps the flat
    // layer's size and the elevation setting keeps its meaning.
    let plane = 1.0 / (d.y * elevation);
    let bottom = plane * SLAB_FLOOR;
    let thickness = plane * SLAB_DEPTH;
    let count = cloud_step_count(d.y, steps);
    let step_length = thickness / f32(count);
    // The field's coordinates, in texels.
    let texels = scale * CLOUD_PATTERN_TEXELS;
    let drift = time * speed * CLOUD_DRIFT_TEXELS;
    // The slab's depth in the field's texels, and its optical depth where a cloud fills it.
    let slab = SLAB_DEPTH / elevation * texels;
    let thick = density_setting * CLOUD_EXTINCTION * SLAB_DEPTH / elevation;
    // The field's texels under the pixel where a step stands: the footprint in the flat layer's
    // place, scaled from the plane to the step's own distance along the ray. A long step blurs more.
    let spread = max(
        footprint * texels / elevation,
        cloud_step_blur(step_length * texels, slab, steps),
    );
    // The lumps leave a cover that closes the whole sky without holes.
    let solid = 1.0 - smoothstep(0.8, 1.0, cover);
    let horizon = cloud_horizon_fade(d.y, field.place.x);
    let sun_cos = dot(d, light.sun_direction);
    let moon_cos = dot(d, light.moon_direction);
    let sun_phase = cloud_phase(sun_cos);
    let moon_phase = cloud_phase(moon_cos);
    let slab_way = CloudWay(d, drift, texels, bottom, thickness, spread, solid);
    var transmittance = 1.0;
    var scattered = vec3f(0.0);
    // The banks change slowly along the ray, so the march reads them at both ends of a stretch. It keeps
    // the stretch before too, as a step back to a cloud's surface can end there.
    let stretch = step_length * select(BANK_STEPS.y, BANK_STEPS.x, d.y > DEEP_SLAB_HEIGHT);
    var bank_at = 0.0;
    let first_bank = cloud_way_bank(slab_way, 0.0, cover);
    var banks = vec3f(first_bank, first_bank, cloud_way_bank(slab_way, stretch, cover));
    var t0 = step_length * start;
    var here = cloud_step(slab_way, t0, cloud_banks_at(banks, t0 / stretch));
    var walked = 0.0;
    // How much of the sun's light and of the moon's reaches the step.
    var shade = vec2f(0.0);
    let most = count * SHORT_STEPS;
    for (var i = 0u; i < most && t0 < thickness; i++) {
        let clear = here.amount <= LEAST_AMOUNT;
        var share = min(FIRST_STEP * (walked + 1.0), DEEP_STEP);
        if clear {
            share = clamp(-here.excess / CLEAR_STEP, CLEAR_STEPS.x, CLEAR_STEPS.y);
        }
        // The last steps share out the way that is left, so every ray gets to its end.
        let left = (thickness - t0) / f32(most - i);
        let t1 = min(t0 + clamp(share * step_length, left, max(stretch, left)), thickness);
        if t1 > bank_at + stretch {
            bank_at += stretch;
            banks = vec3f(banks.yz, cloud_way_bank(slab_way, bank_at + stretch, cover));
        }
        let next = cloud_step(slab_way, t1, cloud_banks_at(banks, (t1 - bank_at) / stretch));
        if clear {
            walked = 0.0;
            if next.amount <= LEAST_AMOUNT {
                t0 = t1;
                here = next;
                continue;
            }
            // The step went into a cloud. The march finds its surface and goes on from there, so a
            // pixel's cloud hardly depends on where its march started.
            var outside = t0;
            t0 = t1;
            here = next;
            for (var k = 0u; k < ENTRY_HALVINGS; k++) {
                let hit = 0.5 * (outside + t0);
                let coverage = cloud_banks_at(banks, (hit - bank_at) / stretch);
                let found = cloud_step(slab_way, hit, coverage);
                if found.amount > LEAST_AMOUNT {
                    t0 = hit;
                    here = found;
                } else {
                    outside = hit;
                }
            }
            continue;
        }
        // The end that holds more cloud stands for the step's light, as the other can lie outside it.
        var at = here;
        if next.amount > here.amount {
            at = next;
        }
        let density = 0.5 * (here.amount + next.amount) * density_setting * CLOUD_SOLID;
        let absorbed = exp(-density * CLOUD_EXTINCTION * (t1 - t0));
        if walked == 0.0 || transmittance * (1.0 - absorbed) > LEAST_SHADED {
            let coverage = cloud_banks_at(banks, min((t1 - bank_at) / stretch, 1.0));
            if any(light.sun_light > vec3f(0.0)) {
                shade.x = cloud_shade(
                    light.sun_direction, at.p, at.height, drift, coverage, at.level, slab, thick);
            }
            if any(light.moon_light > vec3f(0.0)) {
                shade.y = cloud_shade(
                    light.moon_direction, at.p, at.height, drift, coverage, at.level, slab, thick);
            }
        }
        // The light that reaches this point: the sky overhead, more of it near the top, and the sun
        // and the moon through the cloud between. A cloud's edge shines toward a light behind it, as
        // the flat layer's does.
        let edge = 0.8 + at.body * (1.0 - at.body) * 2.0;
        let lit = light.ambient * mix(1.1, 1.6, at.height)
            + light.sun_light * (sun_phase * edge * shade.x)
            + light.moon_light * (moon_phase * edge * shade.y);
        // The step's light, summed over its length as the transmittance falls across it: the share
        // that the step removes, reflected at the cloud's reflectance. A step's share therefore
        // never grows past what its length can hold, so a march of few steps converges on the same
        // clouds as one of many.
        scattered += transmittance * lit * (CLOUD_REFLECTANCE * (1.0 - absorbed));
        transmittance *= absorbed;
        if transmittance < light.opaque {
            break;
        }
        walked += 1.0;
        t0 = t1;
        here = next;
    }
    let alpha = (1.0 - transmittance) * horizon;
    return vec4f(scattered * horizon, alpha);
}

/// The optical depth straight up of the slab of clouds along a ray that leaves the level of the
/// camera at `foot` and moves `slope` along x and z for each unit it climbs. It counts the settings'
/// own density, which `cloud_march` shows the eye `CLOUD_SOLID` times. The unit is the height of the
/// flat layer's plane, about which the slab lies. `texel` is the width that one read stands for, and
/// `steps` the march's step count.
fn cloud_depth_along(foot: vec2f, slope: vec2f, texel: f32, field: CloudField, steps: f32) -> f32 {
    let cover = field.settings.z;
    let elevation = mix(1.0, 0.1, field.place.x);
    let texels = field.settings.x * CLOUD_PATTERN_TEXELS / elevation;
    let drift = field.place.y * field.settings.y * CLOUD_DRIFT_TEXELS;
    let level = log2(max(texel * texels, 1e-6));
    var sum = 0.0;
    for (var k = 0.5; k < steps; k += 1.0) {
        let height = k / steps;
        let across = (foot + slope * (SLAB_FLOOR + SLAB_DEPTH * height)) * texels + vec2f(drift);
        let p = vec3f(across.x, (SLAB_FLOOR + SLAB_DEPTH * height) * texels, across.y);
        let excess = cloud_excess(p, height, drift, cloud_bank(across, drift, cover, level), level);
        sum += cloud_share(excess, level) * cloud_profile(height);
    }
    // The slab's thickness, in the unit that the march's steps take.
    return sum / steps * field.settings.w * CLOUD_EXTINCTION * SLAB_DEPTH / elevation;
}

/// The values of the camera's cloud step, as the renderer's `clouds` module writes them.
struct CloudFrame {
    /// From the clip space of this frame's pixels to points relative to the camera: the inverse of
    /// the camera's view and projection, without the sub-pixel offset that anti-aliasing adds, so
    /// the history's pixels stay put while the projection moves.
    to_direction: mat4x4f,
    /// The last frame's view and projection without the offset, which finds where the last frame
    /// saw a direction.
    last_view_proj: mat4x4f,
    /// The drawn corner's size in pixels, then the history target's size in pixels. The frame
    /// draws a corner of a target as large as the canvas.
    size: vec4f,
    /// The size in pixels of the corner that the last frame drew, which the history holds. Then
    /// the way from where this frame sees the clouds back to where the last frame saw them, along x
    /// and z, for each unit of the view's height: the drift of the place `d.xz / d.y`.
    last: vec4f,
    /// The share of this frame's march in the pixel's new value, from just above 0 to 1: 1 keeps
    /// no history. Then 1 for an orthographic camera, whose pixels all look the same way, so a
    /// pixel's history stays at the pixel. Then 1 for the reference march, which a development
    /// build draws to measure the clouds against. Then the same way back along y, for
    /// each unit of the view's height: up for a camera that climbs.
    blend: vec4f,
    /// The frame's place in the sequence of starts, which `cloud_start` moves each pixel's start
    /// by. Then the frames that march every pixel once, a power of two up to `CLOUD_TURNS`, and this
    /// frame's turn among them, which [`cloud_marches`] reads. Then the frame's own number among the
    /// step's frames, which seeds the rounding.
    sequence: vec4u,
}

#ifdef WEBGL2
/// The cloud block, one texel of four values per 16 bytes, in one row. WebGL2 gives uniform blocks
/// only the binding points below the fewest that every device has, and the first two groups take
/// them all, so the WebGL2 backend copies the block that the bind group leaves here into a texture.
@group(2) @binding(0) var cloud_frame_texels: texture_2d<u32>;

/// Texel `i` of the cloud block, as four floats.
fn cloud_texel(i: u32) -> vec4f {
    return bitcast<vec4f>(textureLoad(cloud_frame_texels, vec2u(i, 0u), 0));
}
#else
@group(2) @binding(0) var<uniform> cloud_frame: CloudFrame;
#endif

/// The cloud block's values for this frame.
fn cloud_values() -> CloudFrame {
#ifdef WEBGL2
    return CloudFrame(
        mat4x4f(cloud_texel(0u), cloud_texel(1u), cloud_texel(2u), cloud_texel(3u)),
        mat4x4f(cloud_texel(4u), cloud_texel(5u), cloud_texel(6u), cloud_texel(7u)),
        cloud_texel(8u),
        cloud_texel(9u),
        cloud_texel(10u),
        textureLoad(cloud_frame_texels, vec2u(11u, 0u), 0),
    );
#else
    return cloud_frame;
#endif
}
/// The history that the step reads: the one the last frame wrote. The camera's opaque pass binds
/// the one this frame wrote.
@group(2) @binding(1) var cloud_history: texture_2d<f32>;
@group(2) @binding(2) var cloud_history_sampler: sampler;

/// The first texel of a corner of `corner` pixels on a target of the frame's size, in the texels
/// that a fragment's position and a read of the target count. WebGPU draws a corner into a target's
/// first rows. The WebGL2 backend flips the viewport, and GL counts rows from the bottom, so there
/// the corner takes the target's last rows.
fn cloud_corner_origin(corner: vec2f, frame: CloudFrame) -> vec2f {
#ifdef WEBGL2
    return vec2f(0.0, frame.size.w - corner.y);
#else
    return vec2f(0.0);
#endif
}

/// The unit direction relative to the camera of the cloud step's pixel at fragment position
/// `position`, for the camera at `camera`, the frame's camera position: through the pixel's center
/// for a perspective camera, and along the view for an orthographic one.
fn cloud_pixel_direction(position: vec2f, camera: vec4f) -> vec3f {
    if camera.w == 0.0 {
        return normalize(-camera.xyz);
    }
    let frame = cloud_values();
    let uv = (position - cloud_corner_origin(frame.size.xy, frame)) / frame.size.xy;
    // WebGL2 counts the fragment's rows from the bottom of the target, as its clip space does.
#ifdef WEBGL2
    let ndc = vec2f(uv.x * 2.0 - 1.0, uv.y * 2.0 - 1.0);
#else
    let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
#endif
    // Any depth inside the view finds a point on the pixel's ray, on both paths' depth ranges.
    let p = frame.to_direction * vec4f(ndc, 0.5, 1.0);
    return normalize(p.xyz / p.w);
}

/// What the step marches for one pixel: the ray's unit direction, the unit direction through the
/// pixel's center, which finds the pixel's history, and the pixel's footprint.
struct CloudRay {
    direction: vec3f,
    center: vec3f,
    footprint: f32,
}

/// The place in the pixel `pixel` that frame `frame` marches through, from 0 to 1 on each axis:
/// the middle of a cell of an 8 x 8 grid. Each run of 64 frames visits every cell once, so the
/// average of the frames that a still view settles on covers the pixel evenly, and a shorter run
/// spreads over the pixel too, as an ordered dither's levels do. A hash of the pixel turns the
/// order, so neighbouring pixels visit their cells in different frames.
fn cloud_inside(pixel: vec2u, frame: u32) -> vec2f {
    let cell = (frame ^ (null3d::noise::pixel_hash(pixel) >> 26u)) & 63u;
    var at = vec2u(0u);
    for (var level = 0u; level < 3u; level++) {
        let quarter = (cell >> (4u - 2u * level)) & 3u;
        let row = quarter & 1u;
        at |= vec2u(((quarter >> 1u) ^ row) << level, row << level);
    }
    return (vec2f(at) + 0.5) / 8.0;
}

/// The ray that the step marches for the pixel at fragment position `position`, for the camera at
/// `camera`, the frame's camera position. Each frame's ray passes through another place in the
/// pixel, from [`cloud_inside`], so the history's average covers the pixel's area. The noise's
/// detail therefore follows half the pixel's footprint, and the frames blend the rest. A march that
/// stands alone passes through the pixel's middle: with no average, a place that moved from frame to
/// frame would make a crisp edge boil. The reference march reads the noise's own texels, so its
/// average is the pixel's area seen at full detail.
fn cloud_ray(position: vec2f, camera: vec4f) -> CloudRay {
    let frame = cloud_values();
    let center = cloud_pixel_direction(position, camera);
    let footprint = select(cloud_footprint(center) * 0.5, 0.0, frame.blend.z >= 0.5);
    let pixel = vec2u(position);
    let alone = frame.blend.x >= 1.0;
    let inside = select(cloud_inside(pixel, frame.sequence.x), vec2f(0.5), alone);
    return CloudRay(cloud_pixel_direction(vec2f(pixel) + inside, camera), center, footprint);
}

/// The history's four values at `uv` on the history target, with the linear filter.
fn cloud_history_at(uv: vec2f) -> vec4f {
    return textureSampleLevel(cloud_history, cloud_history_sampler, uv, 0.0);
}

/// The history's four values at `texel`, a place on the history target in texels, filtered with
/// the Catmull-Rom spline through the 4 x 4 texels around it, in five reads of the linear filter:
/// sharper than one linear read, so a history that is read again each frame while the camera turns
/// keeps its detail. The reads stay inside the corner of `corner` pixels from `origin` that the
/// history holds.
fn cloud_history_filtered(texel: vec2f, origin: vec2f, corner: vec2f) -> vec4f {
    let target_size = cloud_values().size.zw;
    let center = floor(texel - 0.5) + 0.5;
    let f = texel - center;
    let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
    let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
    let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
    let w3 = f * f * (-0.5 + 0.5 * f);
    let w12 = w1 + w2;
    let low = origin + 0.5;
    let high = origin + corner - 0.5;
    let t0 = clamp(center - 1.0, low, high) / target_size;
    let t3 = clamp(center + 2.0, low, high) / target_size;
    let t12 = clamp(center + w2 / w12, low, high) / target_size;
    var sum = cloud_history_at(vec2f(t12.x, t0.y)) * (w12.x * w0.y);
    sum += cloud_history_at(vec2f(t0.x, t12.y)) * (w0.x * w12.y);
    sum += cloud_history_at(t12) * (w12.x * w12.y);
    sum += cloud_history_at(vec2f(t3.x, t12.y)) * (w3.x * w12.y);
    sum += cloud_history_at(vec2f(t12.x, t3.y)) * (w12.x * w3.y);
    let weight = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
    return sum / weight;
}

/// The largest half-precision float.
const HALF_MAX: f32 = 65504.0;

/// `value`, from 0 up to the largest half float, as a half-precision float: the one just below or
/// the one just above, at random in proportion to how near each lies, by `chance` from 0 to 1. The
/// history keeps half precision. A late frame adds less than a half float's step, and a GPU that
/// rounds the store one way would drag a long average that way. A value that a half float holds
/// exactly stores as it is on every GPU, and the random choice averages to the value. Light past
/// the largest half float stores as that, not as infinity.
fn cloud_round_half(value: f32, chance: f32) -> f32 {
    let size = clamp(value, 0.0, HALF_MAX);
    // The step between half floats about `size`: 2 to the power 10 below its leading bit, and the
    // step of the smallest exponent among the subnormals.
    let exponent = max(i32(bitcast<u32>(size) >> 23u) - 127, -14);
    let step = bitcast<f32>(u32(exponent - 10 + 127) << 23u);
    let below = floor(size / step) * step;
    return below + select(0.0, step, chance * step < size - below);
}

/// The side in pixels of the square blocks that a frame marches in turn while the clouds drift or
/// the camera moves. A block holds whole groups of the GPU's threads, so the threads of a group
/// either all march or all skip the march.
const CLOUD_BLOCK: u32 = 8u;

/// The most frames that march every pixel once while the clouds drift or the camera moves: one
/// block of each square of four blocks a side in each frame. Fewer turns march more blocks.
const CLOUD_TURNS: u32 = 16u;

/// True when the cloud step marches the pixel at fragment position `position` toward the unit
/// direction `d` in this frame: every pixel, or while the clouds drift or the camera moves, the
/// blocks of the frame's turn and the pixels that the last frame did not see, down to the thinnest
/// strip at the picture's edge. The blocks of each square of two blocks a side come first in the
/// order of the turns, then the squares, so the blocks that march in one frame stand evenly apart at
/// every number of turns. A hash of the place of each square of four turns its order, so they form
/// no grid of their own.
/// Call it after [`cloud_ray`], whose derivatives need every pixel of the draw.
fn cloud_marches(d: vec3f, position: vec2f) -> bool {
    let frame = cloud_values();
    if frame.sequence.y <= 1u || !cloud_history_place(d, position, frame).seen {
        return true;
    }
    let block = vec2u(position) / CLOUD_BLOCK;
    let near = block & vec2u(1u);
    let far = (block >> vec2u(1u)) & vec2u(1u);
    let order = (near.x ^ near.y) | (near.y << 1u) | ((far.x ^ far.y) << 2u) | (far.y << 3u);
    let turn = order ^ null3d::noise::pixel_hash(block >> vec2u(2u));
    return (turn & (min(frame.sequence.y, CLOUD_TURNS) - 1u)) == frame.sequence.z;
}

/// The blocks along a side of the squares that the turns run through. The step's draw of the march
/// takes the squares in rows, and in each as many blocks as march in one turn.
const CLOUD_SQUARE: u32 = 4u;

/// How far inside the history's outer edge the corners of a square stand for the whole square to
/// count as seen, in texels: a little farther than [`CLOUD_SEEN_INSIDE`], so rounding never counts
/// a square whose pixel is not seen. A still view reads its outermost pixels at half a texel.
const CLOUD_SQUARE_INSIDE: f32 = 0.495;

/// True where the square of pixels from `low` to `high`, places on the target, holds a pixel that
/// marches out of its turn: one that the last frame did not see, or one that [`cloud_nears_light`]
/// marches by the light toward `sun` or `moon`. The last frame saw a square whole when it saw its
/// four corners, as its picture is convex, and so it is with the cone about a light. True for some
/// squares that hold none, which costs time alone.
fn cloud_square_whole(low: vec2f, high: vec2f, camera: vec4f, sun: vec3f, moon: vec3f) -> bool {
    let frame = cloud_values();
    let corner = frame.last.xy;
    let origin = cloud_corner_origin(corner, frame);
    let middle = cloud_pixel_direction((low + high) * 0.5, camera);
    var least = 1.0;
    var by_sun = 1.0;
    var by_moon = 1.0;
    for (var i = 0u; i < 4u; i++) {
        let side = vec2f(f32(i & 1u), f32(i >> 1u));
        let at = mix(low + 0.5, high - 0.5, side);
        let d = cloud_pixel_direction(at, camera);
        let place = cloud_history_place(d, at, frame);
        let texel = place.texel - origin;
        let inside = vec2f(CLOUD_SQUARE_INSIDE);
        if !place.seen || any(texel < inside) || any(texel > corner - inside) {
            return true;
        }
        let then = normalize(cloud_direction_then(d, frame));
        least = min(least, dot(d, middle));
        by_sun = min(by_sun, dot(then, sun));
        by_moon = min(by_moon, dot(then, moon));
    }
    if max(by_sun, by_moon) > CLOUD_GLOW_INSIDE + 1e-4 {
        return false;
    }
    let nearest = max(dot(middle, sun), dot(middle, moon));
    let reach = acos(CLOUD_GLOW_NEAR) + acos(clamp(least, -1.0, 1.0)) + 1e-3;
    return acos(clamp(nearest, -1.0, 1.0)) < reach;
}

/// The clip position of vertex `vertex` of instance `instance` of the step's draw of the march, for
/// the camera at `camera`, the frame's camera position, and the lights in the unit directions `sun`
/// and `moon`, zero for a sky whose clouds have no glow. A frame that marches every pixel draws one
/// triangle over the picture. In a round of turns the draw has six vertices, for a rectangle, and
/// an instance for each block that marches in each square: the first draws the square whole where
/// [`cloud_square_whole`] says so, and the others of that square nothing.
fn cloud_march_corner(vertex: u32, instance: u32, camera: vec4f, sun: vec3f, moon: vec3f) -> vec4f {
    let frame = cloud_values();
    if frame.sequence.y <= 1u {
        return triangle(vertex);
    }
    let turns = min(frame.sequence.y, CLOUD_TURNS);
    let each = CLOUD_TURNS / turns;
    let square = instance / each;
    let slot = instance % each;
    let side = f32(CLOUD_BLOCK * CLOUD_SQUARE);
    let origin = cloud_corner_origin(frame.size.xy, frame);
    let columns = u32(ceil(frame.size.x / side));
    let place = vec2u(origin / side) + vec2u(square % columns, square / columns);
    let low = max(vec2f(place) * side, origin);
    let high = min(vec2f(place + 1u) * side, origin + frame.size.xy);
    var from_corner = low;
    var to_corner = high;
    if low.y >= high.y {
        to_corner = low;
    } else if cloud_square_whole(low, high, camera, sun, moon) {
        to_corner = select(low, high, slot == 0u);
    } else {
        // The block whose turn it is, from its place in the order that [`cloud_marches`] gives.
        let order = ((frame.sequence.z ^ null3d::noise::pixel_hash(place)) & (turns - 1u))
            | (slot * turns);
        let near = vec2u((order ^ (order >> 1u)) & 1u, (order >> 1u) & 1u);
        let far = vec2u(((order >> 2u) ^ (order >> 3u)) & 1u, (order >> 3u) & 1u);
        let block = place * CLOUD_SQUARE + far * 2u + near;
        from_corner = vec2f(block * CLOUD_BLOCK);
        to_corner = from_corner + f32(CLOUD_BLOCK);
    }
    let right = vertex == 1u || vertex == 4u || vertex == 5u;
    let up = vertex == 2u || vertex == 3u || vertex == 5u;
    let at = vec2f(select(from_corner.x, to_corner.x, right), select(from_corner.y, to_corner.y, up));
    let uv = (at - origin) / frame.size.xy;
#ifdef WEBGL2
    return vec4f(uv * 2.0 - 1.0, 0.5, 1.0);
#else
    return vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.5, 1.0);
#endif
}

/// How far inside the history's outer edge a place still counts as seen, in texels. The outermost
/// texels' centers stand half a texel inside. A place past them has no texel on its far side, so a
/// read there repeats the edge: where clouds come into view by less than half a pixel in a frame, the
/// edge would feed on itself and draw them out into a strip until its block's turn. The rest up to
/// half a texel is room for rounding, as a still view reads the centers themselves.
const CLOUD_SEEN_INSIDE: f32 = 0.49;

/// A place in the history target, in its texels, and whether the last frame saw the clouds there.
struct CloudHistoryPlace {
    texel: vec2f,
    seen: bool,
}

/// The direction in which the last frame saw the clouds that stand toward the unit direction `d`: the
/// way that their drift and the camera's flight lead back to. Clouds at the height that the frame
/// follows stand at `d / d.y` times their height over the camera, so a step of the camera or of the
/// clouds adds the same share of that height to every direction for each unit of its own.
fn cloud_direction_then(d: vec3f, frame: CloudFrame) -> vec3f {
    return d + vec3f(frame.last.z, frame.blend.w, frame.last.w) * d.y;
}

/// True where the clouds toward the unit direction `d` stand near a light in the unit direction `sun`
/// or `moon`, and did not stand well inside that place in the last frame. A march far from a light
/// stops in a cloud that still lets a little light through, and one near a light goes on. The history
/// of the clouds that drift toward a light therefore holds too large a share for its glow.
fn cloud_nears_light(d: vec3f, sun: vec3f, moon: vec3f) -> bool {
    if max(dot(d, sun), dot(d, moon)) <= CLOUD_GLOW_NEAR {
        return false;
    }
    let then = normalize(cloud_direction_then(d, cloud_values()));
    return max(dot(then, sun), dot(then, moon)) <= CLOUD_GLOW_INSIDE;
}

/// Where the history holds the clouds that the unit direction `d` shows at fragment position
/// `position`. The clouds drifted since the last frame, so the last frame saw them in the direction
/// that [`cloud_direction_then`] gives: exactly at the flat layer's plane, and nearly so across the
/// slab's depth, and at the height that the camera sees of the dominant layer for a layered sky.
/// That direction then finds its pixel through the last frame's view. Clouds that the last frame
/// did not see, or saw past the centers of its outermost pixels, count as not seen.
fn cloud_history_place(d: vec3f, position: vec2f, frame: CloudFrame) -> CloudHistoryPlace {
    let corner = frame.last.xy;
    let origin = cloud_corner_origin(corner, frame);
    let own = (position - cloud_corner_origin(frame.size.xy, frame)) * (corner / frame.size.xy);
    if frame.blend.y >= 0.5 {
        return CloudHistoryPlace(origin + own, true);
    }
    let then = cloud_direction_then(d, frame);
    let clip = frame.last_view_proj * vec4f(then, 0.0);
    if clip.w <= 0.0 {
        return CloudHistoryPlace(origin + own, false);
    }
    let ndc = clip.xy / clip.w;
#ifdef WEBGL2
    let uv = ndc * 0.5 + 0.5;
#else
    let uv = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
#endif
    let texel = uv * corner;
    let inside = vec2f(CLOUD_SEEN_INSIDE);
    let seen = all(texel >= inside) && all(texel <= corner - inside);
    return CloudHistoryPlace(origin + texel, seen);
}

/// The history at `place`, within what a march gives: the spline overshoots a little at a sharp
/// edge, so the clouds' light stays at 0 or more, and the share of the light behind them that they
/// let through, which the history keeps in `w`, from 0 to 1. A half float tells small shares apart far
/// better than opacities near 1, and a light behind the clouds shines through at a small share.
fn cloud_history_read(place: CloudHistoryPlace, frame: CloudFrame) -> vec4f {
    let corner = frame.last.xy;
    let read = cloud_history_filtered(place.texel, cloud_corner_origin(corner, frame), corner);
    return vec4f(max(read.rgb, vec3f(0.0)), clamp(read.a, 0.0, 1.0));
}

/// `value` at fragment position `position`, rounded to a value that the history holds exactly.
fn cloud_rounded(value: vec4f, position: vec2f, frame: CloudFrame) -> vec4f {
    let seed = null3d::noise::pixel_hash(vec2u(position)) ^ (frame.sequence.w * 0x9e3779b9u);
    let bytes = (vec4u(null3d::noise::pcg(seed)) >> vec4u(0u, 8u, 16u, 24u)) & vec4u(255u);
    let chances = (vec4f(bytes) + 0.5) / 256.0;
    return vec4f(
        cloud_round_half(value.r, chances.x),
        cloud_round_half(value.g, chances.y),
        cloud_round_half(value.b, chances.z),
        min(cloud_round_half(value.a, chances.w), 1.0),
    );
}

/// The pixel's new value from `current`, this frame's march toward the unit direction `d` at
/// fragment position `position`: blended with the history where the last frame saw those clouds,
/// by the frame's share, and rounded to a value that the history holds exactly. Clouds that the
/// last frame did not see, and a frame that keeps no history, take this frame's march alone. Where the
/// clouds come near a light, `nears` as [`cloud_nears_light`] gives it, a nearly opaque cloud takes the
/// share of the light that it lets through from this frame's march. Where the frame does not march the
/// pixel in its turn, `turn` as [`cloud_marches`] gives it, that share is all that it takes, so the
/// clouds' own light changes there no faster than around it.
fn cloud_accumulate(
    current: vec4f,
    d: vec3f,
    position: vec2f,
    turn: bool,
    nears: bool,
) -> vec4f {
    let frame = cloud_values();
    let share = select(0.0, frame.blend.x, turn);
    let now = vec4f(current.rgb, 1.0 - current.a);
    var blended = now;
    if share < 1.0 {
        let place = cloud_history_place(d, position, frame);
        if place.seen {
            var prior = cloud_history_read(place, frame);
            if nears && now.a < CLOUD_OPAQUE {
                prior.a = now.a;
            }
            // A lobe that was born or died changes the opacity too far for the history to follow, so
            // its old value gives way to this frame's instead of trailing as a ghost. The bounds sit
            // well above the spread of one march of a few steps at a cloud's edge: a tighter rule
            // reads that spread as a change of the cloud and hides the history's average behind each
            // frame's own march, which shows as dots along thin cloud.
            let keep = 1.0 - smoothstep(0.45, 0.8, abs(prior.a - now.a));
            blended = mix(now, mix(prior, now, share), keep);
        }
    }
    return cloud_rounded(blended, position, frame);
}

/// The pixel's new value where the frame does not march it, toward the unit direction `d` at
/// fragment position `position`: the history where the last frame saw those clouds, or at the
/// nearest place that it saw, rounded as [`cloud_accumulate`] rounds.
fn cloud_kept(d: vec3f, position: vec2f) -> vec4f {
    let frame = cloud_values();
    let place = cloud_history_place(d, position, frame);
    return cloud_rounded(cloud_history_read(place, frame), position, frame);
}

/// The clouds that the camera's cloud step left at `uv` in the drawn corner, as `cloud_march`
/// gives them: the history that the opaque pass's group binds. The history may be smaller than the
/// picture, so the sky reads its drawn corner and scales it back up with one linear read. A sharp
/// filter here would sharpen the history's own grain as well as its edges, which shows as dots on
/// thin cloud.
fn cloud_stored(uv: vec2f) -> vec4f {
    let frame = cloud_values();
    let corner = frame.size.xy;
    let origin = cloud_corner_origin(corner, frame);
    let kept = cloud_history_at((origin + uv * corner) / frame.size.zw);
    return vec4f(kept.rgb, 1.0 - kept.a);
}
