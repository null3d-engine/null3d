// The physical sky's volumetric clouds, the High tier and above: a second draw over the physical
// sky, in the same pass, place and depth state, which blends the clouds' light over the sky. It
// reads the physical sky's own values and tables, so the clouds catch the sunset's red light and
// the night's moon as the flat layer does, and the renderer draws it in place of the flat layer,
// from the same cloud settings. Its entry points are the analytic sky's (see sky_volume.wgsl): the
// camera's cloud step, the camera's draw of the step's history, and the march of every other view.
//
// The noise field and the shader load on the tier's first use. The physical sky's uniform block
// carries the march's step count in the fourth value of its view.
#import null3d::cloud_blend::{cloud_over_sky, frame}
#import null3d::backdrop::box_corner
#import null3d::sky_scattering::{SkyValues, sky_view_uv, transmittance_uv, PI}
#import null3d::fullscreen::{triangle}
#import null3d::atmosphere::{cloud_glow, cloud_glow_kept, cloud_glow_left, cloud_horizon_fade, cloud_slant}
#import null3d::atmosphere::{CLOUD_GLOW_NEAR, SOLID_GLOW_ENDS}
#import null3d::cloud_volume::{CLOUD_OPAQUE, CLOUD_REFLECTANCE, CloudField, CloudLight}
#import null3d::cloud_volume::{CLOUD_SHADED, CLOUD_SOLID, cloud_gathered, cloud_march, cloud_start}
#import null3d::cloud_volume::{cloud_accumulate, cloud_footprint, cloud_kept, cloud_marches}
#import null3d::cloud_volume::{cloud_nears_light, cloud_ray, cloud_stored}
#import null3d::cloud_volume::{cloud_march_corner, cloud_pixel_direction}

@group(1) @binding(0) var<uniform> values: SkyValues;
@group(1) @binding(1) var transmittance_table: texture_2d<f32>;
@group(1) @binding(2) var multiscatter_table: texture_2d<f32>;
@group(1) @binding(3) var sky_view_table: texture_2d<f32>;
@group(1) @binding(4) var clamped: sampler;
@group(1) @binding(5) var wrapped: sampler;

struct CloudOut {
    @builtin(position) clip: vec4f,
    @location(0) direction: vec3f,
    @location(1) @interpolate(flat, either) steps: u32,
}

@vertex
fn vs(@builtin(vertex_index) vertex: u32) -> CloudOut {
    let corner = box_corner(vertex, frame.view_proj, frame.camera_position);
    var out: CloudOut;
    out.clip = corner.clip;
    out.direction = corner.direction;
    out.steps = u32(values.view.w);
    return out;
}

/// The air's transmittance from the camera toward a direction whose height is `mu`.
fn through_air(mu: f32) -> vec3f {
    let uv = transmittance_uv(values.air.ground.w, values.view.y, values.view.x, mu);
    return textureSampleLevel(transmittance_table, clamped, uv, 0.0).rgb;
}

/// The sky view table's light in the unit direction `d`.
fn sky_view(d: vec3f) -> vec3f {
    let uv = sky_view_uv(values.air.ground.w, values.view.x, d);
    return textureSampleLevel(sky_view_table, wrapped, uv, 0.0).rgb;
}

/// The light at the camera of a light toward `toward` of `light` above the air, none below the
/// horizon.
fn light_at_camera(toward: vec3f, light: f32) -> vec3f {
    return through_air(toward.y) * (light * smoothstep(-0.01, 0.01, toward.y));
}

/// The share of the sun's and of the moon's light that an opaque cloud sends to the camera.
const LIT_SHARE: f32 = 0.22;

/// The clouds toward the unit `direction`, as `cloud_march` gives them, for a march of `steps`
/// that starts at `start` of a step, at a pixel of footprint `footprint`.
fn clouds_toward(direction: vec3f, steps: u32, start: f32, footprint: f32) -> vec4f {
    // The march reflects CLOUD_REFLECTANCE of the light that reaches an opaque cloud. The analytic
    // sky's own light is large enough to stay bright at that reflectance. The physical sky's light
    // is its own radiance, so it takes the reciprocal to keep a cloud as bright as the flat layer.
    let reflectance = CLOUD_SHADED / CLOUD_REFLECTANCE;
    let sun_light = light_at_camera(values.sun.xyz, values.sun.w);
    let moon_light = light_at_camera(values.moon.xyz, values.moon.w);
    // Toward a light the march goes on through a cloud that the light still shines through.
    let toward =
        max(dot(direction, values.sun.xyz), dot(direction, values.moon.xyz)) > CLOUD_GLOW_NEAR;
    let light = CloudLight(
        values.sun.xyz,
        sun_light * (LIT_SHARE * reflectance),
        values.moon.xyz,
        moon_light * (LIT_SHARE * reflectance),
        cloud_gathered(sky_view(vec3f(0.0, 1.0, 0.0))) * reflectance,
        select(CLOUD_OPAQUE, SOLID_GLOW_ENDS, toward),
    );
    let field =
        CloudField(
            vec4f(values.clouds.x, values.clouds.y, values.clouds.z, values.clouds.w),
            values.cloud_place.xy,
        );
    return cloud_march(direction, light, field, steps, start, footprint);
}

/// `clouds` as [`clouds_toward`] gives them toward the unit `direction`, with the glow of the sun
/// and the moon behind them. The glow stays with its light while the clouds drift, so the draw adds
/// it, and the history holds the clouds alone.
fn with_glow(clouds: vec4f, direction: vec3f) -> vec4f {
    let sun_cos = dot(direction, values.sun.xyz);
    let moon_cos = dot(direction, values.moon.xyz);
    if max(sun_cos, moon_cos) <= CLOUD_GLOW_NEAR {
        return clouds;
    }
    let sun_light = light_at_camera(values.sun.xyz, values.sun.w);
    let moon_light = light_at_camera(values.moon.xyz, values.moon.w);
    // The clouds fade out at the horizon, and the glow fades with them.
    let fade = cloud_horizon_fade(direction.y, values.cloud_place.x);
    let opacity = clouds.w / max(fade, 1e-4);
    let sent = LIT_SHARE * opacity;
    let hides = 1.0 - cloud_glow_left(opacity, CLOUD_SOLID);
    let kept = cloud_glow_kept(opacity) * fade;
    let sun_slant = cloud_slant(direction.y, values.sun.y);
    let moon_slant = cloud_slant(direction.y, values.moon.y);
    let through = sun_light * cloud_glow(sun_cos, hides, sent, sun_slant)
        + moon_light * cloud_glow(moon_cos, hides, sent, moon_slant);
    return vec4f(clouds.rgb + through * kept, clouds.w);
}

/// The color that the draw blends over the sky at fragment position `position` for `clouds`, as
/// `cloud_march` gives them, toward the unit `direction`.
fn blended(clouds: vec4f, direction: vec3f, position: vec2f) -> vec4f {
    let scale = values.view.z * frame.output.exposure;
    return cloud_over_sky(clouds, sky_view(direction), scale, direction, position);
}

/// A view that keeps no cloud history: the march in the draw itself, with each pixel's start held
/// still, so the steps show no moving pattern.
@fragment
fn fs(in: CloudOut) -> @location(0) vec4f {
    let direction = normalize(in.direction);
    let footprint = cloud_footprint(direction);
    let start = cloud_start(vec2u(in.clip.xy), 0u, true);
    let clouds = clouds_toward(direction, in.steps, start, footprint);
    return blended(with_glow(clouds, direction), direction, in.clip.xy);
}

@vertex
fn vs_full(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
    return triangle(vertex);
}

/// The pixels that the camera's cloud step marches in the frame.
@vertex
fn vs_accumulate(
    @builtin(vertex_index) vertex: u32,
    @builtin(instance_index) instance: u32,
) -> @builtin(position) vec4f {
    return cloud_march_corner(vertex, instance, frame.camera_position, values.sun.xyz, values.moon.xyz);
}

/// The first draw of the camera's cloud step in a round of turns: the history at every pixel, moved
/// to where the clouds stand now. The march then draws over the pixels of its turn.
@fragment
fn fs_kept(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return cloud_kept(cloud_pixel_direction(position.xy, frame.camera_position), position.xy);
}

/// The camera's cloud step: this frame's march at the pixel, with this frame's start, blended into
/// the history, or the history alone at a pixel that the frame does not march. Clouds that come near a light
/// march in every frame.
@fragment
fn fs_accumulate(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let ray = cloud_ray(position.xy, frame.camera_position);
    let nears = cloud_nears_light(ray.center, values.sun.xyz, values.moon.xyz);
    let turn = cloud_marches(ray.center, position.xy);
    if !turn && !nears {
        return cloud_kept(ray.center, position.xy);
    }
    let history = null3d::cloud_volume::cloud_values();
    let start = cloud_start(vec2u(position.xy), history.sequence.x, history.size.x >= frame.target_size.x);
    let clouds = clouds_toward(ray.direction, u32(values.view.w), start, ray.footprint);
    return cloud_accumulate(clouds, ray.center, position.xy, turn, nears);
}

/// The camera's draw over the sky: the clouds that the cloud step left at the pixel.
@fragment
fn fs_composite(in: CloudOut) -> @location(0) vec4f {
    let direction = normalize(in.direction);
    return blended(with_glow(cloud_stored(in.clip.xy / frame.target_size.xy), direction), direction, in.clip.xy);
}
