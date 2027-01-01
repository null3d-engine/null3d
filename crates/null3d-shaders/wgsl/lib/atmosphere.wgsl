#define_import_path null3d::atmosphere

// three.js's sky: its `Sky` object (examples/jsm/objects/Sky.js, r186), the Preetham daylight model
// with a sun disc and drifting clouds. Every formula follows three.js's, in its order, so a port
// keeps its look. The sky background draws it, and the environment generator draws it into the
// cube of the sky's environment, so both show the same sky. The renderer's `sky_light` module
// computes the same light on the CPU for the environment's diffuse light.
//
// The scattering coefficients are per million metres, and the optical lengths in millions of
// metres, where three.js has both in metres. Their products and ratios, which are all the light
// reads, stay the same. Per metre, most coefficients lie below the smallest normal half-precision
// float, and some WebGL2 drivers keep the floats of a struct at half precision whatever the shader
// declares, so a struct of them reads as zero there.

const E: f32 = 2.718281828459045;
const PI: f32 = 3.141592653589793;
/// The Rayleigh coefficients of the primaries' wavelengths, after Preetham, per million metres.
const TOTAL_RAYLEIGH: vec3f = vec3f(5.804542996261093, 13.562911419845635, 30.265902468824876);
/// The Mie coefficients of the primaries per unit of turbidity, per million metres: the formula
/// 0.434 c(T) pi ((2 pi) / lambda)^(v - 2) K, with c(T) = 0.2 T 10^-17, in one constant.
const MIE_PER_TURBIDITY: vec3f = vec3f(159.71129270528695, 241.28684762265343, 354.06136244071433);
/// The earth's shadow: pi / 1.95.
const CUTOFF_ANGLE: f32 = 1.6110731556870734;
const STEEPNESS: f32 = 1.5;
const EE: f32 = 1000.0;
/// The optical lengths at the zenith of molecules and of haze, in millions of metres.
const RAYLEIGH_ZENITH_LENGTH: f32 = 8.4e-3;
const MIE_ZENITH_LENGTH: f32 = 1.25e-3;
/// The cosine of the sun's angular diameter, 66 arc seconds.
const SUN_ANGULAR_DIAMETER_COS: f32 = 0.9999566769464484;
const THREE_OVER_SIXTEEN_PI: f32 = 0.05968310365946075;
const ONE_OVER_FOUR_PI: f32 = 0.07957747154594767;

/// The sky's settings, as the background's block and the environment generator's block hold them.
struct SkySettings {
    /// The sun's position in `xyz`, the sky's `sunPosition`: a point toward the sun. Its direction
    /// places the sun, and a point far below the horizon dims the sky. In `w` the background holds
    /// the focus of the sun's disc where the sky shows it (`disc_share`), else 0, and the environment
    /// generator holds the weight of the second sky, 0 for none.
    sun: vec4f,
    /// The turbidity, Rayleigh coefficient, Mie coefficient and Mie directional g.
    scattering: vec4f,
    /// The cloud scale, cloud speed, cloud coverage and cloud density.
    clouds: vec4f,
    /// The cloud elevation, the time in seconds, and the second sky's sun as a heading and an
    /// elevation in radians.
    cloud_place: vec4f,
}

/// The values that are the same in every direction of the sky, so a shader can find them once.
struct SkyWhole {
    sun_direction: vec3f,
    /// The Rayleigh and Mie scattering coefficients, per million metres.
    beta_r: vec3f,
    beta_m: vec3f,
    /// The sun's light, how low the sun stands (`pow(1 - sun_direction.y, 5)`, from 0 to 1), and
    /// how much daylight the clouds take.
    sun: vec3f,
}

/// The direction of the second sky's sun, from its heading and elevation in the clouds' place. A
/// second sky, such as the moon's sky as night falls, adds its light to the sky's at a weight.
fn second_sun(cloud_place: vec4f) -> vec3f {
    let heading = cloud_place.z;
    let elevation = cloud_place.w;
    return vec3f(cos(elevation) * cos(heading), sin(elevation), cos(elevation) * sin(heading));
}

/// `x` to the power 1.5, without the logarithm and exponential of `pow`.
fn pow_three_halves(x: vec3f) -> vec3f {
    return x * sqrt(x);
}

/// The sun's light at the zenith angle whose cosine is `zenith_cos`, fading as the sun sinks
/// below the horizon.
fn sun_intensity(zenith_cos: f32) -> f32 {
    let c = clamp(zenith_cos, -1.0, 1.0);
    return EE * max(0.0, 1.0 - pow(E, -((CUTOFF_ANGLE - acos(c)) / STEEPNESS)));
}

/// The Mie coefficients of haze of turbidity `t`, per million metres.
fn total_mie(t: f32) -> vec3f {
    return t * MIE_PER_TURBIDITY;
}

/// The values of the whole sky of the sun at `sun_position`, with the sky's `scattering`.
fn sky_whole(sun_position: vec3f, scattering: vec4f) -> SkyWhole {
    var out: SkyWhole;
    out.sun_direction = normalize(sun_position);
    let sun_e = sun_intensity(out.sun_direction.y);
    let low_sun = clamp(pow(1.0 - out.sun_direction.y, 5.0), 0.0, 1.0);
    out.sun = vec3f(sun_e, low_sun, smoothstep(-0.08, 0.3, out.sun_direction.y));
    let sun_fade = 1.0 - clamp(1.0 - exp(sun_position.y / 450000.0), 0.0, 1.0);
    let rayleigh_coefficient = scattering.y - (1.0 - sun_fade);
    out.beta_r = TOTAL_RAYLEIGH * rayleigh_coefficient;
    out.beta_m = total_mie(scattering.x) * scattering.z;
    return out;
}

/// Rayleigh's phase function.
fn rayleigh_phase(cos_theta: f32) -> f32 {
    return THREE_OVER_SIXTEEN_PI * (1.0 + cos_theta * cos_theta);
}

/// The Henyey-Greenstein phase function of directional factor `g`.
fn hg_phase(cos_theta: f32, g: f32) -> f32 {
    let g_squared = g * g;
    let base = 1.0 - 2.0 * g * cos_theta + g_squared;
    let inverse = 1.0 / (base * sqrt(base));
    return ONE_OVER_FOUR_PI * ((1.0 - g_squared) * inverse);
}

/// The glow's light at its middle in a thin cloud, as a share of the light behind the cloud: a few
/// times what the lit cloud sends, so the light's disc still stands out in it.
const CLOUD_GLOW_PEAK: f32 = 1.4;

/// The glow's width in a thin cloud, in radians. It grows slowly with the cloud's depth.
const CLOUD_GLOW_WIDTH: f32 = 0.03;

/// The share of a cloud's optical depth that takes light out of the glow. Drops turn most of the
/// light that they meet by a small angle alone, so the glow reaches deeper into a cloud than the
/// sharp picture of the light's disc.
const CLOUD_GLOW_LOSS: f32 = 0.22;

/// The share of the light behind a cloud below which no glow shows, so a march toward a light may
/// stop there, and the cosine of the angle from a light within which its glow shows.
const CLOUD_GLOW_ENDS: f32 = 1e-6;
const CLOUD_GLOW_NEAR: f32 = 0.985;

/// The cosine of a slightly smaller angle from a light, about three quarters of a degree inside the
/// one above. The clouds between the two just came near the light, or soon leave it.
const CLOUD_GLOW_INSIDE: f32 = 0.987;

/// The light that a cloud passes on around a light behind it, as a share of that light, at
/// `cos_theta` from it. `opacity` is the cloud's: a thin cloud shows the light's disc in a small
/// glow, a deeper one a weaker and wider glow, and a thick one none. `sent` is the share that the
/// cloud's own shading already sends that way, which the glow gives way to. `slant` is the length
/// of the light's own way through the cloud over the view's (see `cloud_slant`).
fn cloud_glow(cos_theta: f32, opacity: f32, sent: f32, slant: f32) -> f32 {
    if opacity <= 0.0 || cos_theta < CLOUD_GLOW_NEAR {
        return 0.0;
    }
    let left = max(1.0 - opacity, CLOUD_GLOW_ENDS);
    let depth = -log(left) * slant;
    let wide = CLOUD_GLOW_WIDTH * CLOUD_GLOW_WIDTH * sqrt(1.0 + depth);
    let narrow = wide / (wide + 2.0 * (1.0 - cos_theta));
    // A cloud with almost no depth has nothing to glow.
    let strength = CLOUD_GLOW_PEAK * (1.0 - exp(-6.0 * depth)) * exp(-CLOUD_GLOW_LOSS * depth);
    // The glow ends evenly at its edge and in a cloud too thick for it.
    let edge = smoothstep(CLOUD_GLOW_NEAR, 1.0, cos_theta);
    let reach = smoothstep(CLOUD_GLOW_ENDS, 8.0 * CLOUD_GLOW_ENDS, left);
    let glow = strength * narrow * sqrt(narrow) * edge * reach;
    return glow * glow / max(glow + sent, 1e-6);
}

/// The share of the light behind a solid cloud below which no glow shows, for a march that draws its
/// clouds denser than their settings. A half float still holds it.
const SOLID_GLOW_ENDS: f32 = 1e-7;
/// The optical depth of a solid cloud from which its glow goes out, short of the end above.
const SOLID_GLOW_FADES: f32 = 9.0;

/// The share of the light behind that a cloud of `opacity` lets through at its settings' own density,
/// where the march draws it `solid` times as dense. A solid cloud hides the sky at once, but the
/// light that its drops pass on forward still comes through it, as deep as the settings make it.
fn cloud_glow_left(opacity: f32, solid: f32) -> f32 {
    return pow(max(1.0 - opacity, SOLID_GLOW_ENDS), 1.0 / solid);
}

/// The share of its glow that a solid cloud of `opacity` keeps, which falls to 0 where the march toward
/// a light ends.
fn cloud_glow_kept(opacity: f32) -> f32 {
    let depth = -log(max(1.0 - opacity, SOLID_GLOW_ENDS));
    return 1.0 - smoothstep(SOLID_GLOW_FADES, -log(SOLID_GLOW_ENDS), depth);
}

/// How long the way through an even cloud is toward a light at height `toward`, over the way at
/// height `height`, both the heights of unit directions. The way grows toward the horizon, and the
/// light that glows came by its own way, so this keeps the glow centered on the light.
fn cloud_slant(height: f32, toward: f32) -> f32 {
    return clamp(height / max(toward, 0.02), 0.25, 4.0);
}

/// The opacity that a flat cloud of `opacity` has for a light's disc at `cos_theta` from the view.
/// Drops turn light away from the sharp picture of a disc and into the light around it, so the disc
/// goes out in a thinner cloud than the sky does.
fn cloud_disc_opacity(cos_theta: f32, opacity: f32) -> f32 {
    let disc = smoothstep(0.99966, 0.99996, cos_theta);
    return 1.0 - pow(max(1.0 - opacity, 0.0), 1.0 + 4.0 * disc);
}

/// The gradient at a lattice corner, from a hash without sines, so every GPU makes the same
/// clouds.
fn cloud_gradient(i: vec2f) -> vec2f {
    var p = fract(i.xyx * vec3f(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yzx + 33.33);
    return fract((p.xx + p.yz) * p.zy) * 2.0 - 1.0;
}

/// 2D gradient noise, from about -1 to 1.
fn cloud_noise(p: vec2f) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let a = dot(cloud_gradient(i), f);
    let b = dot(cloud_gradient(i + vec2f(1.0, 0.0)), f - vec2f(1.0, 0.0));
    let c = dot(cloud_gradient(i + vec2f(0.0, 1.0)), f - vec2f(0.0, 1.0));
    let d = dot(cloud_gradient(i + vec2f(1.0, 1.0)), f - vec2f(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 1.6;
}

/// The share of a noise octave that a pixel resolves, from the pixel's `width` in the octave's
/// cells: all of it while a cell spans several pixels, and none once the pixel reaches half a cell,
/// where the octave would alias into grain.
fn cloud_octave_share(width: f32) -> f32 {
    return 1.0 - smoothstep(0.25, 0.5, width);
}

/// The variance of [`cloud_noise`] over the plane. The renderer's sky light test measures it with
/// its copy of the noise.
const CLOUD_NOISE_VARIANCE: f32 = 0.0799;

/// Four octaves of the noise, each drifting on its own, so clouds billow as they move. `width` is
/// a pixel's width in the units of `start`. An octave finer than the pixel fades to its mean of 0,
/// so the clouds far toward the horizon smooth out rather than break into grain. The sum is `x`,
/// and the variance that the faded octaves leave out is `y`.
fn cloud_fbm(start: vec2f, drift: f32, width: f32) -> vec2f {
    var p = start;
    var result = 0.0;
    var lost = 0.0;
    var amplitude = 1.0;
    var cells = width;
    for (var i = 0u; i < 4u; i++) {
        let share = cloud_octave_share(cells);
        if share > 0.0 {
            result += amplitude * share * cloud_noise(p);
        }
        lost += amplitude * amplitude * (1.0 - share * share);
        amplitude *= 0.5;
        cells *= 2.0;
        p = p * 2.0 + drift;
    }
    return vec2f(result, lost * CLOUD_NOISE_VARIANCE);
}

/// Half the width of a cloud's soft edge, in the noise's units above the coverage's threshold.
const CLOUD_EDGE_HALF: f32 = 0.15;

/// The squared half-width of an edge per unit of variance. A smoothstep of half-width `h` climbs at
/// its middle as a normal curve of spread `h / (0.75 * sqrt(2 * pi))` does, and spreads add as
/// variances, so a lost variance `v` widens the half-width to `sqrt(h * h + v * 2 * pi * 0.5625)`.
const EDGE_PER_VARIANCE: f32 = 3.5343;

/// The share of a cloud's body where a value `excess` above the coverage's threshold stands, with
/// the noise's `lost` variance below the pixel's footprint. The body grows from the threshold over
/// a soft edge. Noise that a pixel averages loses its peaks, so fewer values pass the threshold,
/// and distant clouds would thin out. The edge therefore widens by the lost spread, about its
/// middle, so the body keeps the share of the sky that the noise's full detail gives it.
fn cloud_body(excess: f32, lost: f32) -> f32 {
    let half = sqrt(CLOUD_EDGE_HALF * CLOUD_EDGE_HALF + EDGE_PER_VARIANCE * lost);
    return smoothstep(CLOUD_EDGE_HALF - half, CLOUD_EDGE_HALF + half, excess);
}

/// The cover from which flat clouds close up. Below it a cover leaves gaps, and a full one none.
const CLOUD_CLOSES: f32 = 0.9;

/// The value above the coverage's threshold that a full cover's lowest noise takes, which is inside a
/// cloud's body, and the share of its own rise that the noise keeps above that.
const CLOSED_EXCESS: f32 = 0.3;
const CLOSED_RELIEF: f32 = 0.5;

/// How far clouds of `cover` have closed up, from 0 to 1.
fn cloud_closing(cover: f32) -> f32 {
    return smoothstep(CLOUD_CLOSES, 1.0, cover);
}

/// What closes the clouds adds to a value `excess` above the coverage's threshold: the lift that the
/// noise's low places need to stand inside a cloud's body. They keep part of their shape, so no flat
/// patch marks a closed gap. `closing` is from [`cloud_closing`], and 0 of it adds 0.
fn cloud_closed(excess: f32, closing: f32) -> f32 {
    return closing * max(CLOSED_EXCESS - (1.0 - CLOSED_RELIEF) * excess, 0.0);
}

/// The flat cloud layer in a unit direction above the horizon.
struct CloudCover {
    /// The cloud field's density, from 0 to 1.
    density: f32,
    /// The density above which a cloud stands, from the coverage.
    threshold: f32,
    /// The fade of the layer toward the horizon, from 0 to 1.
    horizon_fade: f32,
    /// The share of the sky that the cloud hides, with its soft edge and the horizon's fade.
    mask: f32,
}

/// The share of the clouds that draws at the height `height` of a unit direction, for clouds of the
/// elevation setting `elevation`: they fade out toward the horizon.
fn cloud_horizon_fade(height: f32, elevation: f32) -> f32 {
    return smoothstep(0.0, 0.03 + 0.06 * elevation, height);
}

/// The flat cloud layer in the unit direction `d` above the horizon, from the sky's cloud values
/// `clouds` (scale, speed, coverage, density) and `place` (elevation, time). `pixel` is the width
/// of a pixel in radians, which sets how much of the noise the pixel resolves.
fn cloud_cover(d: vec3f, clouds: vec4f, place: vec4f, pixel: f32) -> CloudCover {
    let cloud_scale = clouds.x;
    let cloud_speed = clouds.y;
    let cloud_elevation = place.x;
    let time = place.y;
    // The cloud plane: a higher elevation brings the clouds lower and closer.
    let elevation = mix(1.0, 0.1, cloud_elevation);
    let cloud_uv = d.xz / (d.y * elevation) * cloud_scale + time * cloud_speed;
    // A pixel's width on the plane grows as the square of the view's slope toward the horizon.
    let width = pixel * cloud_scale / (elevation * max(d.y * d.y, 1e-6));

    // The density field, with large gaps beside dense banks.
    let evolve = time * cloud_speed * 300.0;
    let fbm = cloud_fbm(cloud_uv * 1000.0, evolve, width * 1000.0);
    let density = clamp(fbm.x * 0.7 + 0.5, 0.0, 1.0);
    let region_share = cloud_octave_share(width * 300.0);
    let region = cloud_noise(cloud_uv * 300.0) * region_share * 0.37 + 0.5;
    // The slow field moves the cover up and down, and lets go of it as the clouds close.
    let closing = cloud_closing(clouds.z);
    let coverage = clamp(clouds.z + (region - 0.5) * 0.6 * (1.0 - closing), 0.0, 1.0);
    // The variance of the density less the threshold that the pixel's fades leave out.
    let region_weight = 0.37 * 0.6 * (1.0 - closing);
    let lost = fbm.y * 0.49
        + region_weight * region_weight * (1.0 - region_share * region_share) * CLOUD_NOISE_VARIANCE;

    // Clouds where the density rises above the coverage's threshold, faded at the horizon.
    let threshold = 1.0 - coverage;
    let horizon_fade = cloud_horizon_fade(d.y, cloud_elevation);
    let closed = density + cloud_closed(density - threshold, closing);
    let mask = cloud_body(closed - threshold, lost) * horizon_fade;
    return CloudCover(closed, threshold, horizon_fade, mask);
}

/// The sky's light where no cloud stands, and the parts of it that light a cloud before it.
struct ClearSky {
    /// The light, with the night sky and the sun's disc.
    color: vec3f,
    /// The light scattered in, the light of the night sky, and the share that the air lets through.
    scattered: vec3f,
    night: vec3f,
    fex: vec3f,
}

/// The share of the sun's disc that shows where the view meets the sun's direction at the cosine
/// `cos_theta`. `focus` is how many times smaller than three.js's disc this one's area is: 1 for
/// that disc itself. The cosine stands beside 1 here, where its difference from 1 is exact.
fn disc_share(cos_theta: f32, focus: f32) -> f32 {
    let inside = (cos_theta - 1.0) * focus + (1.0 - SUN_ANGULAR_DIAMETER_COS);
    return clamp(inside * 50000.0, 0.0, 1.0);
}

/// The sky's light toward the unit `direction` where no cloud stands. `forward` is the directional
/// factor of the haze's scattering, and `sun_disc` the brightness of the sun's disc and its focus
/// (`disc_share`).
fn clear_sky(direction: vec3f, whole: SkyWhole, forward: f32, sun_disc: vec2f) -> ClearSky {
    let air = rayleigh_phase(dot(direction, whole.sun_direction) * 0.5 + 0.5);
    return clear_sky_of(direction, whole, air, forward, sun_disc);
}

/// `clear_sky` for the share `air` of the sun's light that the air scatters toward the eye.
fn clear_sky_of(
    direction: vec3f,
    whole: SkyWhole,
    air: f32,
    forward: f32,
    sun_disc: vec2f,
) -> ClearSky {
    let sun_direction = whole.sun_direction;
    let beta_r = whole.beta_r;
    let beta_m = whole.beta_m;
    let sun_e = whole.sun.x;

    // The optical length, with the zenith angle cut off at 90 degrees, where the formula has a
    // singularity. The cosine of the angle is the direction's height.
    let zenith_cos = max(0.0, direction.y);
    let zenith_angle = acos(zenith_cos);
    let inverse =
        1.0 / (zenith_cos + 0.15 * pow(93.885 - ((zenith_angle * 180.0) / PI), -1.253));
    let s_r = RAYLEIGH_ZENITH_LENGTH * inverse;
    let s_m = MIE_ZENITH_LENGTH * inverse;

    // The extinction, and the light scattered in.
    let fex = exp(-(beta_r * s_r + beta_m * s_m));
    let cos_theta = dot(direction, sun_direction);
    let beta_r_theta = beta_r * air;
    let beta_m_theta = beta_m * hg_phase(cos_theta, forward);
    let scattered = sun_e * ((beta_r_theta + beta_m_theta) / (beta_r + beta_m));
    var lin = pow_three_halves(scattered * (1.0 - fex));
    lin *= mix(vec3f(1.0), sqrt(scattered * fex), whole.sun.y);

    // The night sky, and the sun's disc, which the horizon cuts with an edge as soft as the disc's.
    let night = vec3f(0.1) * fex;
    let above = clamp(direction.y * 500.0, 0.0, 1.0);
    let disc = disc_share(cos_theta, sun_disc.y) * above * sun_disc.x;
    let sun_disc_color = (760.0 * disc) * min(sun_e * fex, vec3f(80.0));
    let color = (lin + night) * 0.04 + sun_disc_color + vec3f(0.0, 0.0003, 0.00075);
    return ClearSky(color, lin, night, fex);
}

/// The sky's light in the unit `direction`, before its intensity and the exposure, with the sun's
/// disc at the brightness `sun_disc`. `pixel` is the width of a pixel in radians, for the clouds'
/// detail.
fn sky_light(
    direction: vec3f,
    whole: SkyWhole,
    settings: SkySettings,
    sun_disc: f32,
    pixel: f32,
) -> vec3f {
    let clear = clear_sky(direction, whole, settings.scattering.w, vec2f(sun_disc, settings.sun.w));
    var color = clear.color;

    if direction.y > 0.0 && settings.clouds.z > 0.0 {
        let cover = cloud_cover(direction, settings.clouds, settings.cloud_place, pixel);
        let mask = cover.mask;

        // Light from the sky itself, a self shadow, and a silver lining toward the sun.
        let day = whole.sun.z;
        let cos_theta = dot(direction, whole.sun_direction);
        let sun_color = whole.sun.x * clear.fex * 0.22 * 0.04;
        let sky_ambient = clear.scattered * 0.04 + vec3f(0.0, 0.0003, 0.00075);
        let depth = max(0.0, cover.density - cover.threshold);
        let beer = exp(depth * -4.0);
        let powder = 1.0 - beer * beer;
        let shade = mix(0.45, 1.0, clamp(beer * powder * 2.6, 0.0, 1.0));
        let silver_base = 1.49 - cos_theta * 1.4;
        let silver = clamp(0.51 / (silver_base * sqrt(silver_base)), 0.0, 3.0);
        let edge = mask * (1.0 - mask) * 4.0;
        var cloud_color = sky_ambient + sun_color * shade;
        cloud_color += sun_color * silver * edge * 0.6;
        cloud_color *= max(day, 0.03);

        // The clouds' opacity, which hides the sun behind them, seen through the air.
        let alpha = (1.0 - exp(depth * settings.clouds.w * -12.0)) * cover.horizon_fade;
        color -= clear.night * 0.04 * alpha;
        let aerial = mix(color, cloud_color, clear.fex);
        color = mix(color, aerial, alpha);
    }
    return color;
}
