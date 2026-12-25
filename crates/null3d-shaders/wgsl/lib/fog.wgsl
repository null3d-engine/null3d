#define_import_path null3d::fog

// The scene's fog. A fog factor runs from 0, no fog, to 1, where the fog color hides the surface.
// Fog measures each point's straight-line distance from the camera, so a point keeps its fog as the
// camera turns. The fog can thin with height, and can glow toward the sun. The engine's shaders mix
// their exposed linear color with the fog before any tone mapping and encoding.
//
// Technical details: what the fog costs per pixel
//
// Per pixel, the fog costs a square root, one `exp` and a `pow` for the sun glow. Fog that thins
// with height adds an `exp` and a division. The fog is a branch on the frame's values, not a
// permutation bit, so every scene shares the same shader builds.

/// No fog, as `Fog.curve` names it.
const OFF: u32 = 0u;
/// Linear fog: none up to a near distance, full from a far one, and a smooth step between them.
const LINEAR: u32 = 1u;
/// Exponential squared fog: a factor of 1 - exp(-(density × distance)²).
const EXP2: u32 = 2u;
/// Exponential fog: a factor of 1 - exp(-density × distance), which light through an even haze
/// follows.
const EXPONENTIAL: u32 = 3u;

/// The scene's fog, as the engine writes it into each frame's values for the camera that draws.
struct Fog {
    /// The exposed linear fog color in `xyz`, and the fog's density at its base height in `w`.
    color: vec4f,
    /// Where linear fog starts in `x`, and where it hides everything in `y`. How fast the fog thins
    /// with height in `z`: 0 for fog that is the same at every height. In `w`, the fog's density
    /// at the camera's height, as a share of its density at its base height.
    shape: vec4f,
    /// How much of the sun's light the fog scatters toward the camera: 0 for no glow.
    sun_glow: f32,
    /// The power of the glow's fall away from the sun: higher values make the glow smaller.
    sun_exponent: f32,
    /// How much of the fog the background takes, from 0 to 1: 1 gives the sky and a cube map the
    /// fog of a surface at the camera's far plane, 0 leaves them unfogged.
    background: f32,
    /// The fog's curve: `OFF`, `LINEAR`, `EXP2` or `EXPONENTIAL`.
    curve: u32,
    /// In a view that draws a planar reflection, the place of the camera's mirror image relative to
    /// the camera, and 1 in `w`. 0 in every other view.
    mirror: vec4f,
}

/// Where the way through the air to a point starts, relative to the camera: at the camera, or on
/// the mirror in a view that draws a reflection. The mirror's own surface shows the air between the
/// camera and the mirror, so the reflection holds only the air behind the mirror. `mirror` is
/// `Fog.mirror`. The mirror stands halfway between the camera and its image.
fn way_start(mirror: vec4f, relative_position: vec3f) -> vec3f {
    if (mirror.w == 0.0) {
        return vec3f(0.0);
    }
    let apart = dot(mirror.xyz, mirror.xyz);
    let share = 0.5 * apart / max(apart - dot(relative_position, mirror.xyz), 1e-6);
    return mix(mirror.xyz, relative_position, clamp(share, 0.0, 1.0));
}

/// The way through the fog between two places relative to the camera, scaled by the mean density
/// along it where the fog thins with height. `rise` is the first place's height over the camera.
fn fog_path(fog: Fog, way: vec3f, rise: f32) -> f32 {
    let path = length(way);
    if (fog.shape.z == 0.0) {
        return path;
    }
    let share = fog.shape.w * fog_height_ratio(fog.shape.z * way.y);
    if (rise == 0.0) {
        return path * share;
    }
    return path * share * exp(min(-fog.shape.z * rise, 40.0));
}

/// The factor of linear fog: 0 up to `near`, 1 from `far`, and a smooth step between them. `near`
/// must be less than `far`.
fn fog_linear(distance: f32, near: f32, far: f32) -> f32 {
    return smoothstep(near, far, distance);
}

/// The factor of exponential squared fog, 1 - exp(-(density × distance)²), for a `density` such
/// as 0.02.
fn fog_exp2(distance: f32, density: f32) -> f32 {
    return 1.0 - exp(-density * density * distance * distance);
}

/// The factor of exponential fog: the share of light that an even haze of `density` scatters
/// over `distance`.
fn fog_exponential(distance: f32, density: f32) -> f32 {
    return 1.0 - exp(-density * distance);
}

/// The mean density along a ray from the camera, as a share of the density at the camera's height.
/// Its input, the climb, is the falloff times the ray's rise, where the falloff is how fast the
/// density falls with height. The share is (1 - exp(-climb)) / climb.
///
/// Technical details: how the share stays finite
///
/// Near 0 the share takes the first terms of its series: 1 - climb/2 + climb²/6. It takes the
/// series below a climb of 0.01, where the exact form loses digits to cancellation, and limits the
/// exponent to 40, so the share stays finite in 32-bit floats.
fn fog_height_ratio(climb: f32) -> f32 {
    // Local constants, which the shader builds write as numbers rather than as names.
    const EXPONENT_LIMIT = 40.0;
    const SERIES_LIMIT = 1e-2;
    let exact = (1.0 - exp(min(-climb, EXPONENT_LIMIT))) / climb;
    return select(exact, 1.0 + climb * (climb / 6.0 - 0.5), abs(climb) < SERIES_LIMIT);
}

/// The factor that a stretch of `path` through the fog adds behind a stretch of `before`, which
/// something else already draws. Laid over each other, the two hide as much as one stretch of both
/// lengths hides.
fn fog_behind(fog: Fog, before: f32, path: f32) -> f32 {
    let k = fog.color.w * path;
    let exponential = 1.0 - exp(-select(k, k * (k + 2.0 * fog.color.w * before), fog.curve == EXP2));
    let clear = 1.0 - smoothstep(fog.shape.x, fog.shape.y, before);
    let whole = 1.0 - smoothstep(fog.shape.x, fog.shape.y, before + path);
    return select(exponential, 1.0 - whole / max(clear, 1e-4), fog.curve == LINEAR);
}

/// The factor of the scene's `fog` at a point, by its position relative to the camera: 0 where
/// the scene has no fog. The curve takes the point's distance, scaled by the mean density along
/// the way where the fog thins with height. Fog at its base density hides as much over that path
/// as the fog hides on the way to the point.
///
/// In a reflection the factor is what the way behind the mirror adds. With the fog that the
/// mirror's surface takes over the way before it, the two hide as much as the whole way hides.
fn fog_factor(fog: Fog, relative_position: vec3f) -> f32 {
    if (fog.curve == OFF) {
        return 0.0;
    }
    if (fog.mirror.w != 0.0) {
        let start = way_start(fog.mirror, relative_position);
        let before = fog_path(fog, start, 0.0);
        return fog_behind(fog, before, fog_path(fog, relative_position - start, start.y));
    }
    let path = fog_path(fog, relative_position, 0.0);
    let k = fog.color.w * path;
    let exponential = 1.0 - exp(-select(k, k * k, fog.curve == EXP2));
    return select(exponential, smoothstep(fog.shape.x, fog.shape.y, path), fog.curve == LINEAR);
}

/// The color of the scene's `fog` toward a point, by its position relative to the camera. It is
/// the fog's color, plus the sun's light that the fog scatters toward the camera. That light is
/// brightest toward the sun. `light_direction` is the unit direction that the sun's light travels,
/// and `light_color` its exposed color.
fn fog_color(fog: Fog, relative_position: vec3f, light_direction: vec3f, light_color: vec3f) -> vec3f {
    let way = relative_position - way_start(fog.mirror, relative_position);
    return fog_color_along(fog, way, light_direction, light_color);
}

/// The color of the scene's `fog` along `way`, the way that the view takes through it, as
/// `fog_color` gives it toward a point.
fn fog_color_along(fog: Fog, way: vec3f, light_direction: vec3f, light_color: vec3f) -> vec3f {
    let toward_sun = max(dot(normalize(way), -light_direction), 0.0);
    // A glow of power zero fills every direction alike. `pow` of zero raised to zero is undefined
    // on some GPUs, which turned the glow, and so the whole sky, black away from the sun, so such
    // a glow takes its value without a power.
    let glow = select(
        fog.sun_glow,
        fog.sun_glow * pow(toward_sun, fog.sun_exponent),
        fog.sun_exponent > 0.0,
    );
    return fog.color.xyz + light_color * glow;
}

/// A color seen through fog: `c` blended toward `fog_color` by the fog factor.
fn apply_fog(c: vec3f, fog_color: vec3f, factor: f32) -> vec3f {
    return mix(c, fog_color, factor);
}

/// The place relative to the camera that a background takes its fog at: `far` along `direction` from
/// where the view starts, which is the camera's mirror image in a view that draws a reflection.
fn background_place(fog: Fog, direction: vec3f, far: f32) -> vec3f {
    return fog.mirror.xyz * fog.mirror.w + normalize(direction) * far;
}

/// The share of fog over the background along `direction`, `far` from the camera, from 0, no fog,
/// to `fog.background`, the most that the background takes. It is the fog that a surface at that
/// distance takes, so the far edge of the land and the sky behind it meet on one color. The
/// direction's rise shortens the path through fog that thins with height, which leaves the sky
/// overhead lighter than the haze at the horizon.
fn background_share(fog: Fog, direction: vec3f, far: f32) -> f32 {
    return fog.background * fog_factor(fog, background_place(fog, direction, far));
}

/// A background's exposed linear color after the fog, mixed toward the fog's own as the mesh
/// shaders mix theirs: the fog color plus the light that the fog scatters toward the camera.
fn fogged_background(
    fog: Fog,
    color: vec3f,
    direction: vec3f,
    far: f32,
    light_direction: vec3f,
    light_color: vec3f,
) -> vec3f {
    let share = background_share(fog, direction, far);
    // A background that takes no fog keeps its own color, and reads no fog color at all.
    if share <= 0.0 {
        return color;
    }
    let relative = background_place(fog, direction, far);
    let fogged = fog_color(fog, relative, light_direction, light_color);
    return mix(color, fogged, share);
}

/// The exposed linear color of a background that is a picture on the screen, after the fog. Such a
/// picture has no place in the world, so all of it takes the fog of a surface `far` away along the
/// horizon, where the land meets it. In a view that draws a reflection, the mirror's surface shows
/// the part of that fog up to the mirror, and the picture takes the rest. The part up to the mirror
/// follows `direction`, the way that the pixel looks.
fn fogged_picture(
    fog: Fog,
    color: vec3f,
    direction: vec3f,
    far: f32,
    light_direction: vec3f,
    light_color: vec3f,
) -> vec3f {
    if (fog.curve == OFF || fog.background <= 0.0) {
        return color;
    }
    let horizon = vec3f(0.0, 0.0, -far);
    var before = 0.0;
    if (fog.mirror.w != 0.0) {
        before = fog_path(fog, way_start(fog.mirror, background_place(fog, direction, far)), 0.0);
    }
    let behind = max(fog_path(fog, horizon, 0.0) - before, 0.0);
    let share = fog.background * fog_behind(fog, before, behind);
    return mix(color, fog_color_along(fog, horizon, light_direction, light_color), share);
}

/// A cloud over the background, after the fog that the background takes: the cloud's own exposed
/// linear color in `xyz` and the opacity to blend it with in `w`. `cloud` holds the cloud's light
/// premultiplied by its opacity, and its opacity. `exposure` is the factor of that light. Apply the
/// tone curve to the color, then blend `color * opacity` over the background's share of
/// `1 - opacity`. A cloud that the fog hides takes the fog's color, as the sky behind it does.
fn fogged_cloud(
    fog: Fog,
    cloud: vec4f,
    exposure: f32,
    direction: vec3f,
    far: f32,
    light_direction: vec3f,
    light_color: vec3f,
) -> vec4f {
    // The least opacity that divides the light keeps rounding in a nearly clear pixel from growing
    // into a speck. The blend multiplies by the true opacity, so such a pixel stays nearly clear.
    let own = cloud.rgb * (exposure / max(cloud.a, 1e-3));
    let color = fogged_background(fog, own, direction, far, light_direction, light_color);
    // A dense cloud hides the background behind it completely, so the sun's and moon's discs cannot
    // show through the last few percent of its coverage.
    return vec4f(color, mix(cloud.a, 1.0, smoothstep(0.8, 0.94, cloud.a)));
}
