#define_import_path null3d::particle_light
#import null3d::globals::{Frame}
#import null3d::ibl::{environment_irradiance}
#import null3d::lighting::{ambient_irradiance, distance_attenuation, spot_attenuation}
#import null3d::probe_grid::{has_probe_grid, probe_grid_light}
#import null3d::shadows::{shadows, sun_soft_cloud_map, sun_soft_cloud_mean, sun_soft_cloud_open, sun_soft_loaded, sun_uv}

// The scene's light at one place of a particle, for the vertex shader of the particle templates' LIT
// builds (decision record D-570). A particle is a puff of small drops that scatters light, so it has
// no surface: each light adds E / 4 pi, times the phase of the scattering, times a term that turns a
// round particle's near side toward the light. The sun takes one read of the shadow map and one of
// the clouds' shade, the sky and the probe grid give their irradiance, and the lamps are the
// strongest that the processor picked for the system.
//
// A ball that fills the quad has the normal's part across the view equal to the place on the quad,
// and the part toward the camera falls from one to zero. The light here takes the first as it is and
// the mean of the second, so the light of the sun and of the sky's even part is a linear function of
// the corner's place. The interpolation between the corners then gives each pixel its own value, with
// no seam between the two triangles. A shadow's edge and a lamp close by are not linear, and blend
// across the quad.
//
// The LIT builds take the shadow library's SUN_JOIN form, whose shadow map is a plain texture that
// both GPU paths read in a vertex shader, whether the sun's edges are soft or not. The vertex stage
// loads the four texels around the lookup one by one, because a gather is a fragment shader
// operation.
//
// No loop here reads a uniform array at an index that is the same for the whole draw: some Adreno
// drivers link no vertex shader that does (AGENTS.md hard rule 21). The cascades and the lamps are
// read by constant index and by name.

/// The frame's values, which the particle template declares at the same binding.
@group(0) @binding(0) var<uniform> frame: Frame;

const PI: f32 = 3.14159265;
/// The share of the shadow distance over which the sun's shadows fade out, as surfaces fade theirs.
const FADE_SHARE: f32 = 0.1;
/// The nearest that a lamp counts, in meters. Its light falls off with the distance to this clamp,
/// so a particle at a lamp's place takes at most sixteen times its light at the clamp.
const NEAREST_LAMP: f32 = 0.25;

/// How a particle scatters: how round it is, from 0 to 1, and the share of light that it sends
/// forward, from 0 to below 1.
struct Scatter {
    roundness: f32,
    forward: f32,
}

/// One lamp of a system, as the engine core packs it.
struct ParticleLamp {
    /// The position relative to the camera, and the range in meters where the light ends. A range of
    /// 0 marks a place without a lamp.
    position_range: vec4f,
    /// The color, and how fast the light fades with distance.
    color_decay: vec4f,
    /// The direction a spot light's light travels, and the cosine of its cone's edge.
    direction_cone: vec4f,
}

/// The lamps of a system, with no empty place before the last lamp. Named fields rather than an array: see the module notes.
struct ParticleLamps {
    a: ParticleLamp,
    b: ParticleLamp,
    c: ParticleLamp,
    d: ParticleLamp,
    e: ParticleLamp,
    f: ParticleLamp,
    g: ParticleLamp,
    h: ParticleLamp,
    /// The cosine of the angle where each lamp's penumbra starts, in the lamps' order.
    penumbra_near: vec4f,
    penumbra_far: vec4f,
}

/// Henyey and Greenstein's phase over the even phase, so that `forward` 0 gives 1 everywhere.
fn phase(forward: f32, cosine: f32) -> f32 {
    let g = clamp(forward, 0.0, 0.95);
    let base = 1.0 + g * g - 2.0 * g * cosine;
    return (1.0 - g * g) / (base * sqrt(base));
}

/// The light that a puff sends toward the camera from a light that arrives with strength `arriving`
/// along `to_light`. `normal` is the round particle's at the corner, times its roundness, and
/// `toward` the way to the camera.
fn scattered(arriving: vec3f, to_light: vec3f, normal: vec3f, toward: vec3f, forward: f32) -> vec3f {
    let turned = 1.0 + dot(normal, to_light);
    return arriving * (turned * phase(forward, -dot(to_light, toward)) / (4.0 * PI));
}

/// True when a cascade's box holds `clip`, with the texels that the read takes.
fn cascade_holds(clip: vec4f) -> bool {
    return all(abs(clip.xy) <= vec2f(1.0 - 4.0 * shadows.cascades.kernel.y));
}

/// The share of the sun's light that the cascades let through to the point at `seen`, relative to
/// the main camera: the nearest cascade that holds the point, blended over its four nearest texels.
/// A point in the air has no surface, so it takes no bias.
fn sun_open(seen: vec3f) -> f32 {
    let cascades = shadows.cascades.forward.w;
    let from_fit = seen + shadows.cascades.origin.xyz;
    let along = dot(from_fit, shadows.cascades.forward.xyz);
    let ends = shadows.cascades.ends;
    if cascades < 0.5 {
        return 1.0;
    }
    let end = select(select(select(ends.w, ends.z, cascades < 3.5), ends.y, cascades < 2.5), ends.x, cascades < 1.5);
    if along >= end {
        return 1.0;
    }
    let distance = mix(along, length(from_fit) * length(shadows.cascades.forward.xyz), shadows.cascades.biases.z);
    let place = vec4f(seen, 1.0);
    var layer = 0u;
    var clip = vec4f(2.0);
    if cascades < 1.5 || distance < ends.x {
        clip = shadows.cascades.view_proj[0] * place;
    }
    if !cascade_holds(clip) && cascades > 1.5 && (cascades < 2.5 || distance < ends.y) {
        clip = shadows.cascades.view_proj[1] * place;
        layer = 1u;
    }
    if !cascade_holds(clip) && cascades > 2.5 && (cascades < 3.5 || distance < ends.z) {
        clip = shadows.cascades.view_proj[2] * place;
        layer = 2u;
    }
    if !cascade_holds(clip) && cascades > 3.5 {
        clip = shadows.cascades.view_proj[3] * place;
        layer = 3u;
    }
    if !cascade_holds(clip) {
        return 1.0;
    }
    let size = shadows.cascades.kernel.x;
    let at = sun_uv(clip) * size - 0.5;
    let first = floor(at);
    let blend = at - first;
    let four = step(sun_soft_loaded(first, layer, size), vec4f(clip.z));
    let lit = mix(mix(four.x, four.y, blend.x), mix(four.z, four.w, blend.x), blend.y);
    let faded = mix(lit, 1.0, smoothstep(end * (1.0 - FADE_SHARE), end, along));
    // The light may draw a share of its shadow alone.
    return mix(1.0, faded, shadows.cascades.biases.w);
}

/// The share of the sun's light that the sky's clouds let through to the point at `seen`: one read of
/// their map, blended toward their mean at the end of its reach, as surfaces blend it.
fn clouds_open(seen: vec3f) -> f32 {
    let clouds = shadows.clouds;
    if clouds.along.w <= 0.0 {
        return 1.0;
    }
    let past = smoothstep(0.75, 1.0, length(seen) * clouds.down.w);
    var through = vec4f(1.0);
    if past > 0.0 {
        through = sun_soft_cloud_mean();
    }
    if past < 1.0 {
        // The blend of four texels keeps a texel from the map's edge, past which other maps lie.
        let across = vec2f(dot(seen, clouds.along.xyz), dot(seen, clouds.down.xyz));
        let texel = 1.0 / 256.0;
        let place = clamp(across * clouds.place.z + clouds.place.xy, vec2f(texel), vec2f(1.0 - texel));
        through = mix(sun_soft_cloud_map(place * clouds.place.w), through, past);
    }
    return sun_soft_cloud_open(through, seen);
}

/// The light from every side at unit `normal`, as irradiance: the ambient lights, and the sky as the
/// probe grid sees it, or the open sky without a grid.
fn around(world: vec3f, normal: vec3f) -> vec3f {
    let ambient = ambient_irradiance(
        normal,
        frame.ambient.rgb,
        frame.hemisphere_x.xyz,
        frame.hemisphere_y.xyz,
        frame.hemisphere_z.xyz,
    );
    var sky = vec3f(0.0);
    if frame.environment.params.z > 0.0 {
        sky = environment_irradiance(frame.environment, normal);
    }
    if has_probe_grid(frame.probe_grid) {
        let grid = probe_grid_light(frame.probe_grid, world, normal, normal, 0.0, sky, 0.0, 1.0);
        sky = mix(sky, grid.irradiance, grid.weight);
    }
    return ambient + sky;
}

/// The light of one lamp at `relative`.
fn lamp_light(
    lamp: ParticleLamp,
    penumbra: f32,
    relative: vec3f,
    normal: vec3f,
    toward: vec3f,
    forward: f32,
) -> vec3f {
    let offset = lamp.position_range.xyz - relative;
    let gap = length(offset);
    if gap >= lamp.position_range.w {
        return vec3f(0.0);
    }
    let to_lamp = offset / max(gap, 1e-6);
    let fade = distance_attenuation(max(gap, NEAREST_LAMP), lamp.position_range.w, lamp.color_decay.w);
    let cone = spot_attenuation(lamp.direction_cone.w, penumbra, -dot(to_lamp, lamp.direction_cone.xyz));
    return scattered(lamp.color_decay.rgb * (fade * cone), to_lamp, normal, toward, forward);
}

/// The light that a particle sends to the camera from its corner at `relative`, exposed as the
/// frame's lights are. `middle` is the normal's part that the whole quad shares, and `side` its part
/// at the corner, which is longer than a unit there, since a corner lies outside the ball. The light
/// there may pass below zero, and the fragment shader ends it at zero. `toward` is the unit way to the
/// camera.
fn particle_light(
    relative: vec3f,
    middle: vec3f,
    side: vec3f,
    toward: vec3f,
    scatter: Scatter,
    lamps: ParticleLamps,
) -> vec3f {
    let normal = middle + side;
    let round = normal * scatter.roundness;
    let g = scatter.forward;
    let seen = relative + frame.shadow_origin.xyz;
    let to_sun = -frame.sun_direction.xyz;
    var light = vec3f(0.0);
    if any(frame.sun_color.rgb > vec3f(0.0)) {
        light = scattered(frame.sun_color.rgb * (sun_open(seen) * clouds_open(seen)), to_sun, round, toward, g);
    }
    let fills = frame.sun_color.w;
    if fills > 0.5 {
        light += scattered(frame.fill_col[0].rgb, -frame.fill_dir[0].xyz, round, toward, g);
    }
    if fills > 1.5 {
        light += scattered(frame.fill_col[1].rgb, -frame.fill_dir[1].xyz, round, toward, g);
    }
    if fills > 2.5 {
        light += scattered(frame.fill_col[2].rgb, -frame.fill_dir[2].xyz, round, toward, g);
    }
    // The light from around: the mean of the two sides, and half their difference by the normal's
    // length.
    let world = relative + frame.camera_world.xyz;
    let reach = max(length(normal), 1e-6);
    let near = around(world, normal / reach);
    let far = around(world, -normal / reach);
    light += 0.5 * (near + far + (near - far) * (reach * scatter.roundness)) / PI;
    // No empty place comes before the last lamp, so the first one of each four ends them.
    let near_cones = lamps.penumbra_near;
    let far_cones = lamps.penumbra_far;
    if lamps.a.position_range.w > 0.0 {
        light += lamp_light(lamps.a, near_cones.x, relative, round, toward, g);
        light += lamp_light(lamps.b, near_cones.y, relative, round, toward, g);
        light += lamp_light(lamps.c, near_cones.z, relative, round, toward, g);
        light += lamp_light(lamps.d, near_cones.w, relative, round, toward, g);
    }
    if lamps.e.position_range.w > 0.0 {
        light += lamp_light(lamps.e, far_cones.x, relative, round, toward, g);
        light += lamp_light(lamps.f, far_cones.y, relative, round, toward, g);
        light += lamp_light(lamps.g, far_cones.z, relative, round, toward, g);
        light += lamp_light(lamps.h, far_cones.w, relative, round, toward, g);
    }
    return light;
}
