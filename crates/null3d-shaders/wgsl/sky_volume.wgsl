// The analytic sky's volumetric clouds, the High tier and above: a second draw over the sky, in the
// same pass, place and depth state, which blends the clouds' light over the sky's. The sky itself
// draws the flat layer only on the lighter tiers, and the renderer then draws this shader's own
// passes in its place, from the same cloud settings, so a page's settings keep their meaning on
// every tier.
//
// The camera's view and the first planar reflections draw the clouds in two steps. Before the view's
// opaque pass, `fs_accumulate` marches null3d::cloud_volume's field in a full-screen step and blends
// the march into the history of the frames before, and the opaque pass's draw, `fs_composite`,
// reads that history at its pixel. Every other view that draws the sky, such as a probe's capture,
// marches in its own draw, `fs`, with each pixel's start held still from frame to frame.
//
// The noise field and the shader load on the tier's first use, so a page that draws the flat layer
// downloads neither. The shader binds the background's own uniform block, whose second layer value
// carries the march's step count.
#import null3d::cloud_blend::{cloud_over_sky, frame}
#import null3d::backdrop::{Backdrop, box_corner}
#import null3d::atmosphere::{clear_sky, clear_sky_of, rayleigh_phase, second_sun, sky_whole}
#import null3d::fullscreen::{triangle}
#import null3d::cloud_volume::{CLOUD_OPAQUE, CloudField, CloudLight, cloud_march, cloud_start}
#import null3d::cloud_volume::{cloud_accumulate, cloud_footprint, cloud_gathered, cloud_kept, cloud_marches}
#import null3d::cloud_volume::{cloud_march_corner, cloud_pixel_direction, cloud_ray, cloud_stored}
#import null3d::cloud_volume::{ANALYTIC_SKY, ANALYTIC_SUN}

@group(1) @binding(0) var<uniform> backdrop: Backdrop;

struct CloudOut {
    @builtin(position) clip: vec4f,
    @location(0) direction: vec3f,
    /// The march's step count.
    @location(1) @interpolate(flat, either) steps: u32,
}

@vertex
fn vs(@builtin(vertex_index) vertex: u32) -> CloudOut {
    let corner = box_corner(vertex, frame.view_proj, frame.camera_position);
    var out: CloudOut;
    out.clip = corner.clip;
    out.direction = corner.direction;
    out.steps = u32(backdrop.layer.y);
    return out;
}

/// How much more of the light that the air scatters a cloud gathers from all round it than from the
/// one direction that the ray looks in.
const AIR_GATHERED: f32 = 2.0;

/// The clouds toward the unit `direction`, as `cloud_march` gives them, for a march of `steps`
/// that starts at `start` of a step, at a pixel of footprint `footprint`.
fn clouds_toward(direction: vec3f, steps: u32, start: f32, footprint: f32) -> vec4f {
    let whole = sky_whole(backdrop.sun.xyz, backdrop.scattering);
    // The air's light on a cloud is as strong away from the sun as toward it, so the clouds opposite
    // a low sun stay bright.
    let air = AIR_GATHERED * rayleigh_phase(dot(direction, whole.sun_direction));
    let clear = clear_sky_of(direction, whole, air, backdrop.scattering.w, vec2f(0.0));
    // The sun's light reaches the clouds dimmed by the air along the view, as the flat layer's
    // light is, and its own brightness scales by how much daylight the sky holds.
    let sun = vec3f(whole.sun.x * (0.0088 * ANALYTIC_SUN)) * clear.fex * max(whole.sun.z, 0.03);
    let light = CloudLight(
        whole.sun_direction,
        sun,
        -whole.sun_direction,
        vec3f(0.0),
        cloud_gathered(clear.color) * (ANALYTIC_SKY * max(whole.sun.z, 0.03)),
        CLOUD_OPAQUE,
    );
    let field = CloudField(
        vec4f(backdrop.clouds.x, backdrop.clouds.y, backdrop.clouds.z, backdrop.clouds.w),
        backdrop.cloud_place.xy,
    );
    return cloud_march(direction, light, field, steps, start, footprint);
}

/// The sky that the clouds draw over toward the unit `direction`, with the light of a second sun
/// where the sky has one.
fn sky_behind(direction: vec3f) -> vec3f {
    let whole = sky_whole(backdrop.sun.xyz, backdrop.scattering);
    var sky = clear_sky(direction, whole, backdrop.scattering.w, vec2f(0.0)).color;
    let second = backdrop.params.w;
    if second > 0.0 {
        let other = sky_whole(second_sun(backdrop.cloud_place), backdrop.scattering);
        sky += second * clear_sky(direction, other, backdrop.scattering.w, vec2f(0.0)).color;
    }
    return sky;
}

/// The color that the draw blends over the sky at fragment position `position` for `clouds`, as
/// `cloud_march` gives them, toward the unit `direction`.
fn blended(clouds: vec4f, direction: vec3f, position: vec2f) -> vec4f {
    let scale = backdrop.params.x * frame.output.exposure;
    return cloud_over_sky(clouds, sky_behind(direction), scale, direction, position);
}

/// A view that keeps no cloud history: the march in the draw itself, with each pixel's start held
/// still, so the steps show no moving pattern.
@fragment
fn fs(in: CloudOut) -> @location(0) vec4f {
    let direction = normalize(in.direction);
    let footprint = cloud_footprint(direction);
    let start = cloud_start(vec2u(in.clip.xy), 0u, true);
    let clouds = clouds_toward(direction, in.steps, start, footprint);
    return blended(clouds, direction, in.clip.xy);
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
    return cloud_march_corner(vertex, instance, frame.camera_position, vec3f(0.0), vec3f(0.0));
}

/// The first draw of the camera's cloud step in a round of turns: the history at every pixel, moved
/// to where the clouds stand now. The march then draws over the pixels of its turn.
@fragment
fn fs_kept(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return cloud_kept(cloud_pixel_direction(position.xy, frame.camera_position), position.xy);
}

/// The camera's cloud step: this frame's march at the pixel, with this frame's start, blended into
/// the history, or the history alone at a pixel that the frame does not march.
@fragment
fn fs_accumulate(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let ray = cloud_ray(position.xy, frame.camera_position);
    if !cloud_marches(ray.center, position.xy) {
        return cloud_kept(ray.center, position.xy);
    }
    let history = null3d::cloud_volume::cloud_values();
    let start = cloud_start(vec2u(position.xy), history.sequence.x, history.size.x >= frame.target_size.x);
    let clouds = clouds_toward(ray.direction, u32(backdrop.layer.y), start, ray.footprint);
    return cloud_accumulate(clouds, ray.center, position.xy, true, false);
}

/// The camera's draw over the sky: the clouds that the cloud step left at the pixel.
@fragment
fn fs_composite(in: CloudOut) -> @location(0) vec4f {
    return blended(cloud_stored(in.clip.xy / frame.target_size.xy), normalize(in.direction), in.clip.xy);
}
