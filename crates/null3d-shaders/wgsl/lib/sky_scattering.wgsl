#define_import_path null3d::sky_scattering
#import null3d::color::{HDR_LIMIT}
#import null3d::fog::{Fog, background_share, fog_color_along, fog_height_ratio, fogged_background, way_start}

// The physical sky's air: Rayleigh and Mie scattering and ozone over a round planet, after
// Hillaire's "A Scalable and Production Ready Sky and Atmosphere Rendering Technique" (2020), as
// Unreal Engine and Bevy draw it. Lengths are in kilometres, and positions are relative to the
// planet's center, with +Y up at the camera.
//
// Three tables hold what each pixel would otherwise march for. The transmittance table gives the
// share of light that passes from a height to the top of the air, along each angle. The multiple
// scattering table gives the light that scatters more than once, for each height and sun angle.
// The sky view table gives the light of the whole sky seen from the camera's height. This module
// holds the model and the tables' mappings. The shaders that draw and read the tables bind them
// in their own groups. The renderer's `physical_sky_light` module holds a CPU copy of the model.
// The aerial perspective, the air between the camera and each surface, needs no table: the mesh
// shaders' fog step finds it from the values of each frame.

const PI: f32 = 3.141592653589793;

/// The air's settings, as the renderer's `physical_sky` module writes them.
struct Air {
    /// Rayleigh's scattering per kilometre at the ground, which is also its extinction, and the
    /// fall of its density per kilometre up: the density is exp(w × height).
    rayleigh: vec4f,
    /// Mie's scattering and extinction per kilometre at the ground, the fall of its density per
    /// kilometre up, and its directional g.
    mie: vec4f,
    /// Ozone's absorption per kilometre at its densest, 25 km up, and a spare.
    ozone: vec4f,
    /// The ground's albedo, and the planet's radius.
    ground: vec4f,
}

/// One layer of the physical sky's layered clouds, as the renderer's `cloud_layers` module writes
/// it. Heights and lengths are in kilometres, and the field's places in its texels.
struct CloudLayerValues {
    /// The base, the top of the body and the top of the tallest towers above the ground, and the
    /// coverage.
    heights: vec4f,
    /// The extinction per kilometre at full density, the field's texels per kilometre, the tower
    /// cells per kilometre, and the share of cells that hold a tower.
    shape: vec4f,
    /// The field's place under the camera across and up, and a sheet's opacity.
    place: vec4f,
    /// The tower cell under the camera as whole numbers, and the camera's place in it as shares of
    /// a cell.
    cells: vec4f,
    /// The share of the body over which its base fades in, the share at which its top starts to
    /// fade, the detail's erosion, and the anvil's spread.
    profile: vec4f,
    /// The coverage field's place under the camera, the detail's rise, and the towers' clock in
    /// lifetimes.
    weather: vec4f,
}

/// The values that the physical sky's shaders share, in one uniform block.
struct SkyValues {
    air: Air,
    /// The camera's distance from the planet's center, the radius of the air's top, the factor of
    /// the background's light, and the cloud march's step count, 0 for the flat layer.
    view: vec4f,
    /// The unit direction toward the sun, and its light above the air.
    sun: vec4f,
    /// The unit direction toward the moon, and its light above the air, 0 for no moon.
    moon: vec4f,
    /// The cosines of the sun's and the moon's angular radii, 1 where the sky shows the sun's
    /// disc, else 0, and the stars' brightness: 0 for none, and below 0 for the stars of a star map.
    discs: vec4f,
    /// The cloud scale, speed, coverage and density, as the analytic sky takes them.
    clouds: vec4f,
    /// The cloud elevation, the time in seconds, the clouds' definition, and the share of the
    /// canvas's pixels across that a lower render scale leaves out, which only the stars read: 0 at
    /// the full scale, and 0 without stars.
    cloud_place: vec4f,
    /// The turn of the star map, as the quaternion that takes the sky's equatorial directions into
    /// the scene.
    star_turn: vec4f,
    /// The layered clouds: 1 while they draw in place of the clouds above, else 0, the number of
    /// layers, the camera's height above the ground in kilometres, and the seed's pattern.
    layered: vec4f,
    /// The wind's unit direction across the ground, on x and z, and two spares.
    layered_motion: vec4f,
    cloud_layers: array<CloudLayerValues, 4>,
}

/// The air at one height: its scattering and its extinction.
struct Medium {
    rayleigh: vec3f,
    mie: f32,
    extinction: vec3f,
}

/// The air at `height` kilometres above the ground.
fn medium_at(air: Air, height: f32) -> Medium {
    let h = max(height, 0.0);
    let rayleigh_density = exp(air.rayleigh.w * h);
    let mie_density = exp(air.mie.z * h);
    // Ozone lies in a layer 30 km thick about 25 km up, densest at its middle.
    let ozone_density = max(0.0, 1.0 - abs(h - 25.0) / 15.0);
    var out: Medium;
    out.rayleigh = air.rayleigh.xyz * rayleigh_density;
    out.mie = air.mie.x * mie_density;
    out.extinction = out.rayleigh + air.mie.y * mie_density + air.ozone.xyz * ozone_density;
    return out;
}

/// The distance along the unit ray from `origin` to the sphere of `radius` about the planet's
/// center: the far hit from inside, the near one from outside, or -1 for none.
fn ray_sphere(origin: vec3f, direction: vec3f, radius: f32) -> f32 {
    let b = dot(origin, direction);
    let c = dot(origin, origin) - radius * radius;
    let discriminant = b * b - c;
    if discriminant < 0.0 {
        return -1.0;
    }
    let root = sqrt(discriminant);
    let near = -b - root;
    let far = -b + root;
    if near >= 0.0 {
        return near;
    }
    return select(-1.0, far, far >= 0.0);
}

/// The distance to the ground along the ray, or -1 where it misses or meets the ground behind.
fn ground_hit(origin: vec3f, direction: vec3f, bottom: f32) -> f32 {
    let b = dot(origin, direction);
    let c = dot(origin, origin) - bottom * bottom;
    let discriminant = b * b - c;
    if discriminant < 0.0 || b > 0.0 {
        return -1.0;
    }
    return max(-b - sqrt(discriminant), 0.0);
}

/// A texture coordinate from 0 to 1 that reaches the centers of the edge texels of a table
/// `size` texels long, and the reverse.
fn to_texels(x: f32, size: f32) -> f32 {
    return 0.5 / size + x * (1.0 - 1.0 / size);
}

fn from_texels(u: f32, size: f32) -> f32 {
    return (u - 0.5 / size) / (1.0 - 1.0 / size);
}

/// The transmittance table's size.
const TRANSMITTANCE_SIZE: vec2f = vec2f(256.0, 64.0);
/// The multiple scattering table's size.
const MULTISCATTER_SIZE: vec2f = vec2f(32.0, 32.0);
/// The sky view table's size.
const SKY_VIEW_SIZE: vec2f = vec2f(256.0, 128.0);

/// The transmittance table's coordinates of a point `r` from the center that looks up at
/// `mu`, the cosine of its angle from straight up (Bruneton's mapping).
fn transmittance_uv(bottom: f32, top: f32, r: f32, mu: f32) -> vec2f {
    let h = sqrt(top * top - bottom * bottom);
    let rho = sqrt(max(r * r - bottom * bottom, 0.0));
    let discriminant = r * r * (mu * mu - 1.0) + top * top;
    let d = max(0.0, -r * mu + sqrt(max(discriminant, 0.0)));
    let d_min = top - r;
    let d_max = rho + h;
    let x_mu = (d - d_min) / max(d_max - d_min, 1e-6);
    let x_r = rho / h;
    return vec2f(to_texels(x_mu, TRANSMITTANCE_SIZE.x), to_texels(x_r, TRANSMITTANCE_SIZE.y));
}

/// The height from the center and the cosine of the angle from straight up that a texel of the
/// transmittance table holds.
fn transmittance_point(bottom: f32, top: f32, uv: vec2f) -> vec2f {
    let x_mu = from_texels(uv.x, TRANSMITTANCE_SIZE.x);
    let x_r = from_texels(uv.y, TRANSMITTANCE_SIZE.y);
    let h = sqrt(top * top - bottom * bottom);
    let rho = h * x_r;
    let r = sqrt(rho * rho + bottom * bottom);
    let d_min = top - r;
    let d_max = rho + h;
    let d = d_min + x_mu * (d_max - d_min);
    let mu = select((h * h - rho * rho - d * d) / (2.0 * r * d), 1.0, d == 0.0);
    return vec2f(r, clamp(mu, -1.0, 1.0));
}

/// The multiple scattering table's coordinates at `r` from the center, with the sun at `mu`.
fn multiscatter_uv(bottom: f32, top: f32, r: f32, mu: f32) -> vec2f {
    let x = clamp(mu * 0.5 + 0.5, 0.0, 1.0);
    let y = clamp((r - bottom) / (top - bottom), 0.0, 1.0);
    return vec2f(to_texels(x, MULTISCATTER_SIZE.x), to_texels(y, MULTISCATTER_SIZE.y));
}

/// The angle from straight up of the horizon, seen from `r` from the center.
fn horizon_zenith(bottom: f32, r: f32) -> f32 {
    return PI - acos(clamp(sqrt(max(r * r - bottom * bottom, 0.0)) / r, -1.0, 1.0));
}

/// The sky view table's coordinates of the unit direction `d`, from `r` from the center. Its
/// columns run around the sky from +X toward +Z, and its rows crowd near the horizon, which lies
/// between its two halves: the sky above, the ground below.
fn sky_view_uv(bottom: f32, r: f32, d: vec3f) -> vec2f {
    let zenith_horizon = horizon_zenith(bottom, r);
    let beta = PI - zenith_horizon;
    let angle = acos(clamp(d.y, -1.0, 1.0));
    var v: f32;
    if angle < zenith_horizon {
        v = (1.0 - sqrt(max(1.0 - angle / zenith_horizon, 0.0))) * 0.5;
    } else {
        v = (sqrt(clamp((angle - zenith_horizon) / beta, 0.0, 1.0)) + 1.0) * 0.5;
    }
    let u = atan2(d.z, d.x) * (0.5 / PI);
    return vec2f(u, to_texels(v, SKY_VIEW_SIZE.y));
}

/// The unit direction that a texel of the sky view table holds, seen from `r` from the center.
fn sky_view_direction(bottom: f32, r: f32, uv: vec2f) -> vec3f {
    let zenith_horizon = horizon_zenith(bottom, r);
    let beta = PI - zenith_horizon;
    let v = from_texels(uv.y, SKY_VIEW_SIZE.y);
    var angle: f32;
    if v < 0.5 {
        let k = 1.0 - 2.0 * v;
        angle = zenith_horizon * (1.0 - k * k);
    } else {
        let k = 2.0 * v - 1.0;
        angle = zenith_horizon + beta * k * k;
    }
    let azimuth = uv.x * 2.0 * PI;
    let s = sin(angle);
    return vec3f(s * cos(azimuth), cos(angle), s * sin(azimuth));
}

/// The unit direction of a texel of the sky's panorama, as the environment generator reads a
/// panorama: the middle column faces +X, a quarter of the way faces -Z, and row 0 is the top.
fn panorama_direction(uv: vec2f) -> vec3f {
    let azimuth = (uv.x - 0.5) * 2.0 * PI;
    let elevation = (0.5 - uv.y) * PI;
    let c = cos(elevation);
    return vec3f(c * cos(azimuth), sin(elevation), c * sin(azimuth));
}

/// The angular radius of a disc whose cosine is `cos_radius`, in radians.
fn disc_radius(cos_radius: f32) -> f32 {
    return sqrt(2.0 * (1.0 - cos_radius));
}

/// The angle between two close unit directions, in radians. Their chord keeps the digits that the
/// cosine of so small an angle loses.
fn small_angle(a: vec3f, b: vec3f) -> f32 {
    return length(a - b);
}

/// The least radius in pixels that a disc is drawn with.
const DISC_LEAST: f32 = 1.25;

/// The angular radius that a disc of angular `radius` is drawn with, for a pixel `width` radians
/// wide. A disc near the size of a pixel or under it is drawn a little over a pixel in radius with
/// its light spread over that, so its light holds steady while it moves between the pixels.
fn disc_drawn(radius: f32, width: f32) -> f32 {
    return max(radius, DISC_LEAST * width);
}

/// The share of a pixel that a disc of angular `radius` covers, for a pixel `width` radians wide
/// whose center lies `angle` from the disc's.
fn disc_cover(angle: f32, radius: f32, width: f32) -> f32 {
    return clamp((radius - angle) / width + 0.5, 0.0, 1.0);
}

/// The brightness, in units of white, from which the tone curves show little but white.
const DISC_RIM: f32 = 8.0;

/// The radii in pixels between which a disc goes over from its plain share of each pixel to the
/// soft edge.
const DISC_SOFT: vec2f = vec2f(2.0, 2.5);

/// The sky's color `sky` with a disc's `light` over it: the disc's mean light, where `cover` is
/// its share of the pixel and `angle`, `radius` and `width` are those of [`disc_cover`], with a
/// radius from [`disc_drawn`]. Both lights are in units of white, as the picture shows them behind any
/// cloud or fog. `limb` is 1 for a disc whose
/// limb darkens as a sun's, and 0 for an even one.
///
/// A sun is thousands of times white, so a pixel that it covers by a hundredth would show as white,
/// and its edge as steps. So the light of the rim stops where the eye sees white, and rises from the
/// sky's in even ratios, which the eye sees as even steps. The rest of the light goes to the part
/// of the disc inside the rim and fades out there, so the picture keeps the disc's shown share of
/// its light. Where the middle would pass the most that a 16-bit float holds, it stops there in its
/// own hue, and the light over that is lost.
///
/// A small disc has too few pixels inside its rim to hold that light. So each pixel takes its plain
/// share of it, and the soft edge comes in smoothly as the disc grows. Every pixel that a plain
/// share touches shows as white, so that disc is drawn half a pixel smaller with all its light, and
/// shows at its true width.
fn disc_over(
    sky: vec3f,
    light: vec3f,
    cover: f32,
    angle: f32,
    radius: f32,
    width: f32,
    limb: f32,
) -> vec3f {
    if cover <= 0.0 {
        return sky;
    }
    let pixel = width / radius;
    let tight = max(radius - 0.5 * width, DISC_LEAST * width);
    // The area of the smaller disc, with the little that a ramp of one pixel adds on a round edge.
    let area = (tight * tight + width * width / 12.0) / (radius * radius);
    let plain = sky + held(light * (DISC_SHARE / area)) * disc_cover(angle, tight, width);
    let soft = smoothstep(DISC_SOFT.x, DISC_SOFT.y, 1.0 / pixel);
    if soft <= 0.0 {
        return plain;
    }
    let shaded = light * mix(1.0, sun_limb(angle / radius), limb);
    let brightest = max(shaded.r, max(shaded.g, shaded.b));
    let rim = shaded * min(1.0, DISC_RIM / max(brightest, 1e-6));
    let under = max(sky, vec3f(1e-9));
    let edge = under * pow(1.0 + rim / under, vec3f(cover));
    let inside = 1.0 - 0.5 * pixel;
    let fade = min(inside, max(0.05, 0.3 * pixel));
    let body = 1.0 - smoothstep(inside - fade, inside, angle / radius);
    let middle = inside - 0.5 * fade;
    let part = middle * middle + 0.05 * fade * fade;
    let kept = mix(part, disc_light(part), limb);
    // The share of the disc's light that the rim's own light, over the whole disc, adds up to.
    let shown = 1.0 - pixel * (0.6 - 0.25 * pixel);
    let center = max(shaded * DISC_SHARE - rim * shown, vec3f(0.0)) * (body / kept);
    return mix(plain, edge + held(center), soft);
}

/// `light` in units of white, dimmed in its own hue to the most that a 16-bit float holds.
fn held(light: vec3f) -> vec3f {
    let brightest = max(light.r, max(light.g, light.b));
    return light * min(1.0, HDR_LIMIT / max(brightest, 1e-6));
}

/// The share of a disc's light that its picture shows.
const DISC_SHARE: f32 = 0.935;

/// The share of a sun's light inside the part of its disc whose radius, squared, is `part` of the
/// whole one's: the integral of the limb's darkening in [`sun_limb`].
fn disc_light(part: f32) -> f32 {
    let rest = max(1.0 - part, 0.0);
    return 0.5 * part + 0.5 * (1.0 - rest * sqrt(rest));
}

/// The sun's light at `x` of the way from the middle of its disc to its edge, as a share of the
/// disc's mean light. The limb darkens, by a common fit of the sun's.
fn sun_limb(x: f32) -> f32 {
    let inside = min(x, 1.0);
    return (1.0 - 0.6 * (1.0 - sqrt(1.0 - inside * inside))) / 0.8;
}

/// The air between the camera and each surface: the physical sky's aerial perspective, as the
/// engine writes it into each frame's values for the camera that draws. All zero while the scene
/// draws no physical sky. Lengths are in the scene's units, and light is exposed.
struct Aerial {
    /// Rayleigh's scattering per unit of distance at the camera's height, which is also its
    /// extinction, and Mie's scattering in `w`.
    rayleigh: vec4f,
    /// Mie's extinction per unit at the camera's height, how fast Rayleigh's and Mie's densities
    /// fall per unit of height, and Mie's directional g.
    shape: vec4f,
    /// The unit direction toward the sun, and the red of the light that scatters more than once.
    sun: vec4f,
    /// The sun's light at the camera, and the green of the light that scatters more than once.
    sun_light: vec4f,
    /// The unit direction toward the moon, and the blue of the light that scatters more than once.
    moon: vec4f,
    /// The moon's light at the camera, and 1 while the scene draws the physical sky, else 0.
    moon_light: vec4f,
    /// The clear sky's color for the fog at eight elevations from the horizon to straight up: each
    /// row holds the sun's Rayleigh and Mie scattering integrals, the moon's Rayleigh and Mie
    /// integrals, and the multiple-scattering and ground term. The last term's fourth number is 1
    /// when the sky colors the fog.
    sun_ray_a: vec4f,
    sun_mie_a: vec4f,
    moon_ray_a: vec4f,
    moon_mie_a: vec4f,
    amb_a: vec4f,
    sun_ray_b: vec4f,
    sun_mie_b: vec4f,
    moon_ray_b: vec4f,
    moon_mie_b: vec4f,
    amb_b: vec4f,
    sun_ray_c: vec4f,
    sun_mie_c: vec4f,
    moon_ray_c: vec4f,
    moon_mie_c: vec4f,
    amb_c: vec4f,
    sun_ray_d: vec4f,
    sun_mie_d: vec4f,
    moon_ray_d: vec4f,
    moon_mie_d: vec4f,
    amb_d: vec4f,
    sun_ray_e: vec4f,
    sun_mie_e: vec4f,
    moon_ray_e: vec4f,
    moon_mie_e: vec4f,
    amb_e: vec4f,
    sun_ray_f: vec4f,
    sun_mie_f: vec4f,
    moon_ray_f: vec4f,
    moon_mie_f: vec4f,
    amb_f: vec4f,
    sun_ray_g: vec4f,
    sun_mie_g: vec4f,
    moon_ray_g: vec4f,
    moon_mie_g: vec4f,
    amb_g: vec4f,
    sun_ray_h: vec4f,
    sun_mie_h: vec4f,
    moon_ray_h: vec4f,
    moon_mie_h: vec4f,
    amb_h: vec4f,
}

/// Rayleigh's phase function.
fn rayleigh_phase(cos_theta: f32) -> f32 {
    return 0.05968310365946075 * (1.0 + cos_theta * cos_theta);
}

/// The Cornette-Shanks phase function of Mie scattering, of directional factor `g`.
fn mie_phase(cos_theta: f32, g: f32) -> f32 {
    let g2 = g * g;
    let base = max(1.0 + g2 - 2.0 * g * cos_theta, 1e-4);
    return 0.11936620731892151 * (1.0 - g2) * (1.0 + cos_theta * cos_theta) / ((2.0 + g2) * base * sqrt(base));
}

/// The haze between the camera and `position`, relative to the camera: Rayleigh's extinction along
/// the ray in `xyz`, and Mie's path in `w`. `mirror` is as `aerial_perspective` takes it.
fn aerial_path(air: Aerial, position: vec3f, mirror: vec4f) -> vec4f {
    let start = way_start(mirror, position);
    let relative = position - start;
    let distance = length(relative);
    // How much thinner each haze is where the ray starts than at the camera.
    var thinner = vec2f(1.0);
    if (mirror.w != 0.0) {
        thinner = exp(min(-air.shape.yz * start.y, vec2f(40.0)));
    }
    let rayleigh = air.rayleigh.xyz * (distance * thinner.x * fog_height_ratio(air.shape.y * relative.y));
    let mie_path = distance * thinner.y * fog_height_ratio(air.shape.z * relative.y);
    return vec4f(rayleigh, mie_path);
}

/// The share of a color at `position`, relative to the camera, that `aerial_perspective` lets
/// through the air, in each channel.
fn aerial_transmittance(air: Aerial, position: vec3f, mirror: vec4f) -> vec3f {
    if (air.moon_light.w == 0.0) {
        return vec3f(1.0);
    }
    let path = aerial_path(air, position, mirror);
    return exp(-(path.xyz + air.shape.x * path.w));
}

/// A color `c` at `position`, relative to the camera, seen through the physical
/// sky's air. The air dims it by Rayleigh's and Mie's extinction along the ray, and adds the light
/// that it scatters toward the camera from the sun, the moon and the sky. Each density falls
/// exponentially with height, so each integrates exactly along the ray, as height fog does. Over a
/// scene's distances, the light at each point of the ray is the light at the camera. The ray starts
/// at the camera, or on the mirror in a view that draws a reflection (`way_start`, whose `mirror`
/// this takes).
fn aerial_perspective(air: Aerial, c: vec3f, position: vec3f, mirror: vec4f) -> vec3f {
    if (air.moon_light.w == 0.0) {
        return c;
    }
    let path = aerial_path(air, position, mirror);
    let rayleigh = path.xyz;
    let mie_path = path.w;
    let mie_scattering = air.rayleigh.w * mie_path;
    let depth = rayleigh + air.shape.x * mie_path;
    let through = exp(-depth);
    let relative = position - way_start(mirror, position);
    let view = relative / max(length(relative), 1e-6);
    let g = air.shape.w;
    let cos_sun = dot(view, air.sun.xyz);
    let cos_moon = dot(view, air.moon.xyz);
    let again = vec3f(air.sun.w, air.sun_light.w, air.moon.w);
    let rayleigh_light = air.sun_light.xyz * rayleigh_phase(cos_sun) + air.moon_light.xyz * rayleigh_phase(cos_moon) + again;
    let mie_light = air.sun_light.xyz * mie_phase(cos_sun, g) + air.moon_light.xyz * mie_phase(cos_moon, g) + again;
    let scattered = (rayleigh * rayleigh_light + mie_scattering * mie_light) * ((1.0 - through) / max(depth, vec3f(1e-6)));
    return c * through + scattered;
}

/// True when the frame's air gives the fog the sky's color by direction.
fn sky_colors_fog(sky_air: Aerial) -> bool {
    return sky_air.amb_h.w > 0.0;
}

/// The clear sky's color coefficients at a height `sky_y`, the sine of the elevation, blended
/// between the nearest two rows the frame's air holds.
struct SkyTerms {
    sun_ray: vec3f,
    sun_mie: vec3f,
    moon_ray: vec3f,
    moon_mie: vec3f,
    amb: vec3f,
}

fn sky_mix_ab(sky_air: Aerial, sky_f: f32) -> SkyTerms {
    return SkyTerms(
        mix(sky_air.sun_ray_a.rgb, sky_air.sun_ray_b.rgb, sky_f),
        mix(sky_air.sun_mie_a.rgb, sky_air.sun_mie_b.rgb, sky_f),
        mix(sky_air.moon_ray_a.rgb, sky_air.moon_ray_b.rgb, sky_f),
        mix(sky_air.moon_mie_a.rgb, sky_air.moon_mie_b.rgb, sky_f),
        mix(sky_air.amb_a.rgb, sky_air.amb_b.rgb, sky_f),
    );
}

fn sky_mix_bc(sky_air: Aerial, sky_f: f32) -> SkyTerms {
    return SkyTerms(
        mix(sky_air.sun_ray_b.rgb, sky_air.sun_ray_c.rgb, sky_f),
        mix(sky_air.sun_mie_b.rgb, sky_air.sun_mie_c.rgb, sky_f),
        mix(sky_air.moon_ray_b.rgb, sky_air.moon_ray_c.rgb, sky_f),
        mix(sky_air.moon_mie_b.rgb, sky_air.moon_mie_c.rgb, sky_f),
        mix(sky_air.amb_b.rgb, sky_air.amb_c.rgb, sky_f),
    );
}

fn sky_mix_cd(sky_air: Aerial, sky_f: f32) -> SkyTerms {
    return SkyTerms(
        mix(sky_air.sun_ray_c.rgb, sky_air.sun_ray_d.rgb, sky_f),
        mix(sky_air.sun_mie_c.rgb, sky_air.sun_mie_d.rgb, sky_f),
        mix(sky_air.moon_ray_c.rgb, sky_air.moon_ray_d.rgb, sky_f),
        mix(sky_air.moon_mie_c.rgb, sky_air.moon_mie_d.rgb, sky_f),
        mix(sky_air.amb_c.rgb, sky_air.amb_d.rgb, sky_f),
    );
}

fn sky_mix_de(sky_air: Aerial, sky_f: f32) -> SkyTerms {
    return SkyTerms(
        mix(sky_air.sun_ray_d.rgb, sky_air.sun_ray_e.rgb, sky_f),
        mix(sky_air.sun_mie_d.rgb, sky_air.sun_mie_e.rgb, sky_f),
        mix(sky_air.moon_ray_d.rgb, sky_air.moon_ray_e.rgb, sky_f),
        mix(sky_air.moon_mie_d.rgb, sky_air.moon_mie_e.rgb, sky_f),
        mix(sky_air.amb_d.rgb, sky_air.amb_e.rgb, sky_f),
    );
}

fn sky_mix_ef(sky_air: Aerial, sky_f: f32) -> SkyTerms {
    return SkyTerms(
        mix(sky_air.sun_ray_e.rgb, sky_air.sun_ray_f.rgb, sky_f),
        mix(sky_air.sun_mie_e.rgb, sky_air.sun_mie_f.rgb, sky_f),
        mix(sky_air.moon_ray_e.rgb, sky_air.moon_ray_f.rgb, sky_f),
        mix(sky_air.moon_mie_e.rgb, sky_air.moon_mie_f.rgb, sky_f),
        mix(sky_air.amb_e.rgb, sky_air.amb_f.rgb, sky_f),
    );
}

fn sky_mix_fg(sky_air: Aerial, sky_f: f32) -> SkyTerms {
    return SkyTerms(
        mix(sky_air.sun_ray_f.rgb, sky_air.sun_ray_g.rgb, sky_f),
        mix(sky_air.sun_mie_f.rgb, sky_air.sun_mie_g.rgb, sky_f),
        mix(sky_air.moon_ray_f.rgb, sky_air.moon_ray_g.rgb, sky_f),
        mix(sky_air.moon_mie_f.rgb, sky_air.moon_mie_g.rgb, sky_f),
        mix(sky_air.amb_f.rgb, sky_air.amb_g.rgb, sky_f),
    );
}

fn sky_mix_gh(sky_air: Aerial, sky_f: f32) -> SkyTerms {
    return SkyTerms(
        mix(sky_air.sun_ray_g.rgb, sky_air.sun_ray_h.rgb, sky_f),
        mix(sky_air.sun_mie_g.rgb, sky_air.sun_mie_h.rgb, sky_f),
        mix(sky_air.moon_ray_g.rgb, sky_air.moon_ray_h.rgb, sky_f),
        mix(sky_air.moon_mie_g.rgb, sky_air.moon_mie_h.rgb, sky_f),
        mix(sky_air.amb_g.rgb, sky_air.amb_h.rgb, sky_f),
    );
}

fn sky_terms(sky_air: Aerial, sky_y: f32) -> SkyTerms {
    if sky_y <= 0.0043633 {
        return sky_mix_ab(sky_air, sky_y / 0.0043633);
    }
    if sky_y <= 0.0130896 {
        return sky_mix_bc(sky_air, (sky_y - 0.0043633) / (0.0130896 - 0.0043633));
    }
    if sky_y <= 0.0348995 {
        return sky_mix_cd(sky_air, (sky_y - 0.0130896) / (0.0348995 - 0.0130896));
    }
    if sky_y <= 0.1045285 {
        return sky_mix_de(sky_air, (sky_y - 0.0348995) / (0.1045285 - 0.0348995));
    }
    if sky_y <= 0.309017 {
        return sky_mix_ef(sky_air, (sky_y - 0.1045285) / (0.309017 - 0.1045285));
    }
    if sky_y <= 0.7071068 {
        return sky_mix_fg(sky_air, (sky_y - 0.309017) / (0.7071068 - 0.309017));
    }
    return sky_mix_gh(sky_air, (sky_y - 0.7071068) / (1.0 - 0.7071068));
}

/// The clear sky's exposed linear light in the unit `sky_dir` from the frame's air: each Rayleigh
/// coefficient times Rayleigh's phase toward the sun or the moon, each Mie coefficient times Mie's
/// phase toward it, and the multiple-scattering and ground term.
fn sky_ring_color(sky_air: Aerial, sky_dir: vec3f) -> vec3f {
    let sky_row = sky_terms(sky_air, clamp(sky_dir.y, 0.0, 1.0));
    let sky_g = sky_air.shape.w;
    var sky_color = sky_row.amb;
    let sky_sun_light = sky_air.sun_light.xyz;
    if sky_sun_light.x + sky_sun_light.y + sky_sun_light.z > 0.0 {
        let sky_sun_cos = dot(sky_dir, sky_air.sun.xyz);
        sky_color += sky_row.sun_ray * rayleigh_phase(sky_sun_cos) + sky_row.sun_mie * mie_phase(sky_sun_cos, sky_g);
    }
    let sky_moon_light = sky_air.moon_light.xyz;
    if sky_moon_light.x + sky_moon_light.y + sky_moon_light.z > 0.0 {
        let sky_moon_cos = dot(sky_dir, sky_air.moon.xyz);
        sky_color += sky_row.moon_ray * rayleigh_phase(sky_moon_cos) + sky_row.moon_mie * mie_phase(sky_moon_cos, sky_g);
    }
    return sky_color;
}

/// The fog's color along `sky_way` in the frame's air: the clear sky's color in the way's direction
/// when the fog takes the sky's color, else the fog's own color and sun glow.
fn fog_color_in_air(
    sky_air: Aerial,
    sky_fog: Fog,
    sky_way: vec3f,
    sky_light_direction: vec3f,
    sky_light_color: vec3f,
) -> vec3f {
    if !sky_colors_fog(sky_air) {
        return fog_color_along(sky_fog, sky_way, sky_light_direction, sky_light_color);
    }
    let sky_len = length(sky_way);
    let sky_dir = select(vec3f(0.0, 0.0, -1.0), sky_way / max(sky_len, 1e-6), sky_len > 1e-6);
    return sky_ring_color(sky_air, sky_dir);
}

/// How much of the sky's color the fog takes where it hides the share `sky_share` of a surface. The
/// light along the horizon is the sky's brightest band, many times its mean at a low sun, and a thin
/// fog of it would veil everything near. So the haze over near things holds to the sky's mean light,
/// which `amb_h.w` gives, and thick fog takes the sky's whole color, as the land's far edge has to
/// meet the sky.
fn sky_fog_hold(sky_air: Aerial, sky_color: vec3f, sky_share: f32) -> f32 {
    let sky_near = min(sky_air.amb_h.w / max(dot(sky_color, vec3f(0.2126, 0.7152, 0.0722)), 1e-9), 1.0);
    let sky_square = sky_share * sky_share;
    return mix(sky_near, 1.0, sky_square * sky_square);
}

/// The fog's color toward `sky_relative` in the frame's air, as `fog_color` gives it, where the fog
/// hides the share `sky_share` of what stands there. When the air gives the sky's color by
/// direction, the fog takes it, held over near things as `sky_fog_hold` says.
fn fog_color_sky(
    sky_fog: Fog,
    sky_relative: vec3f,
    sky_light_direction: vec3f,
    sky_light_color: vec3f,
    sky_air: Aerial,
    sky_share: f32,
) -> vec3f {
    let sky_color = fog_color_in_air(
        sky_air,
        sky_fog,
        sky_relative - way_start(sky_fog.mirror, sky_relative),
        sky_light_direction,
        sky_light_color,
    );
    if !sky_colors_fog(sky_air) {
        return sky_color;
    }
    return sky_color * sky_fog_hold(sky_air, sky_color, sky_share);
}

/// A background after the fog, as `fogged_background` gives it, with the sky's color by direction
/// when the air gives it.
fn fogged_background_sky(
    sky_fog: Fog,
    sky_color: vec3f,
    sky_dir: vec3f,
    sky_far: f32,
    sky_light_direction: vec3f,
    sky_light_color: vec3f,
    sky_air: Aerial,
) -> vec3f {
    if !sky_colors_fog(sky_air) {
        return fogged_background(sky_fog, sky_color, sky_dir, sky_far, sky_light_direction, sky_light_color);
    }
    let sky_share = background_share(sky_fog, sky_dir, sky_far);
    if sky_share <= 0.0 {
        return sky_color;
    }
    let sky_len = length(sky_dir);
    let sky_toward = select(vec3f(0.0, 0.0, -1.0), sky_dir / max(sky_len, 1e-6), sky_len > 1e-6);
    return mix(sky_color, sky_ring_color(sky_air, sky_toward), sky_share);
}

/// A cloud over the background, after the fog, with the sky's color by direction when the air gives
/// it, as `fogged_cloud` gives it.
fn fogged_cloud_sky(
    sky_fog: Fog,
    sky_cloud: vec4f,
    sky_exposure: f32,
    sky_dir: vec3f,
    sky_far: f32,
    sky_light_direction: vec3f,
    sky_light_color: vec3f,
    sky_air: Aerial,
) -> vec4f {
    let sky_own = sky_cloud.rgb * (sky_exposure / max(sky_cloud.a, 1e-3));
    let sky_color = fogged_background_sky(
        sky_fog,
        sky_own,
        sky_dir,
        sky_far,
        sky_light_direction,
        sky_light_color,
        sky_air,
    );
    return vec4f(sky_color, mix(sky_cloud.a, 1.0, smoothstep(0.8, 0.94, sky_cloud.a)));
}
