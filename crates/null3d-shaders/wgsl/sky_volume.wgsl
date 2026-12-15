// The analytic sky's volumetric clouds, the High tier and above: a second draw over the sky, in the
// same pass, place and depth state, which blends the clouds' light over the sky's. The sky itself
// draws the flat layer only on the lighter tiers, and the renderer then draws this shader's own
// passes in its place, from the same cloud settings, so a page's settings keep their meaning on
// every tier.
//
// The camera's view draws the clouds in two steps. Before its opaque pass, `fs_accumulate` marches
// null3d::cloud_volume's field at every pixel in a full-screen step and blends the march into the
// history of the frames before, and the opaque pass's draw, `fs_composite`, reads that history at
// its pixel. Every other view that draws the sky, such as a reflection or a probe's capture,
// marches in its own draw, `fs`, with each pixel's start held still from frame to frame.
//
// The noise field and the shader load on the tier's first use, so a page that draws the flat layer
// downloads neither. The shader binds the background's own uniform block, whose second layer value
// carries the march's step count.
#import null3d::fog
#import null3d::globals::Frame
#import null3d::tonemap
#import null3d::backdrop::{Backdrop, box_corner}
#import null3d::atmosphere::{PI, SkySettings, SkyWhole, sky_whole}
#import null3d::fullscreen::{triangle}
#import null3d::cloud_volume::{CloudField, CloudLight, cloud_march, cloud_start}
#import null3d::cloud_volume::{cloud_accumulate, cloud_footprint, cloud_kept, cloud_marches}
#import null3d::cloud_volume::{cloud_ray, cloud_stored}

@group(0) @binding(0) var<uniform> frame: Frame;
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

/// The air's transmittance along the unit `direction`, as the sky's model gives it.
fn through_air(direction: vec3f, whole: SkyWhole, settings: SkySettings) -> vec3f {
    let zenith_cos = max(0.0, direction.y);
    let zenith_angle = acos(zenith_cos);
    let inverse =
        1.0 / (zenith_cos + 0.15 * pow(93.885 - ((zenith_angle * 180.0) / PI), -1.253));
    return exp(-(whole.beta_r * 8.4e-3 * inverse + whole.beta_m * 1.25e-3 * inverse));
}

/// The sky's own light where no cloud stands, before the intensity and the exposure, which the
/// clouds take as their ambient light.
fn clear_sky(direction: vec3f, whole: SkyWhole, settings: SkySettings) -> vec3f {
    let zenith_cos = max(0.0, direction.y);
    let zenith_angle = acos(zenith_cos);
    let inverse =
        1.0 / (zenith_cos + 0.15 * pow(93.885 - ((zenith_angle * 180.0) / PI), -1.253));
    let s_r = 8.4e-3 * inverse;
    let s_m = 1.25e-3 * inverse;
    let fex = exp(-(whole.beta_r * s_r + whole.beta_m * s_m));
    let cos_theta = dot(direction, whole.sun_direction);
    let beta_r_theta = whole.beta_r * (0.05968310365946075 * (2.0 + 2.0 * cos_theta * cos_theta));
    let g = settings.scattering.w;
    let base = 1.0 - 2.0 * g * cos_theta + g * g;
    let beta_m_theta = whole.beta_m * ((0.07957747154594767 * (1.0 - g * g)) / (base * sqrt(base)));
    let scattered = whole.sun.x * ((beta_r_theta + beta_m_theta) / (whole.beta_r + whole.beta_m));
    var lin = scattered * (1.0 - fex);
    lin = lin * sqrt(lin);
    lin *= mix(vec3f(1.0), sqrt(scattered * fex), whole.sun.y);
    let night = vec3f(0.1) * fex;
    return (lin + night) * 0.04 + vec3f(0.0, 0.0003, 0.00075);
}

/// The clouds toward the unit `direction`, as `cloud_march` gives them, for a march of `steps`
/// that starts at `start` of a step, at a pixel of footprint `footprint`.
fn clouds_toward(direction: vec3f, steps: u32, start: f32, footprint: f32) -> vec4f {
    let whole = sky_whole(backdrop.sun.xyz, backdrop.scattering);
    let settings =
        SkySettings(backdrop.sun, backdrop.scattering, backdrop.clouds, backdrop.cloud_place);
    let through = through_air(direction, whole, settings);
    let clear = clear_sky(direction, whole, settings);
    // The sun's light reaches the clouds dimmed by the air along the view, as the flat layer's
    // light is, and its own brightness scales by how much daylight the sky holds.
    let sun = vec3f(whole.sun.x * 0.0088) * through * max(whole.sun.z, 0.03);
    let light = CloudLight(
        whole.sun_direction,
        sun,
        -whole.sun_direction,
        vec3f(0.0),
        clear * max(whole.sun.z, 0.03),
    );
    let field = CloudField(
        vec4f(backdrop.clouds.x, backdrop.clouds.y, backdrop.clouds.z, backdrop.clouds.w),
        backdrop.cloud_place.xy,
    );
    return cloud_march(direction, light, field, steps, start, footprint);
}

/// The color that the draw blends over the sky at fragment position `position` for `clouds`, as
/// `cloud_march` gives them, toward the unit `direction`.
fn blended(clouds: vec4f, direction: vec3f, position: vec2f) -> vec4f {
    let scale = backdrop.params.x * frame.output.exposure;
    // The clouds sit in the fog that the sky behind them takes, so their light dims by the share
    // of the background's own light that the fog leaves.
    let left = null3d::fog::background_clear(frame.fog, direction, frame.camera_range.y);
    let color =
        null3d::tonemap::finish(
            clouds.rgb * (scale * left),
            position,
            frame.occlusion.y,
            frame.output,
            frame.target_size.xy,
            frame.vignette,
        );
    // Blending adds the premultiplied light over the sky and keeps the rest of the sky.
    // A dense cloud hides the sky behind it completely, so the sun's and moon's discs cannot
    // show through the last few percent of its coverage.
    let alpha = mix(clouds.w, 1.0, smoothstep(0.8, 0.94, clouds.w));
    return vec4f(color.rgb * alpha, alpha);
}

/// A view that keeps no cloud history: the march in the draw itself, with each pixel's start held
/// still, so the steps show no moving pattern.
@fragment
fn fs(in: CloudOut) -> @location(0) vec4f {
    let direction = normalize(in.direction);
    let footprint = cloud_footprint(direction);
    let start = cloud_start(vec2u(in.clip.xy), 0u);
    let clouds = clouds_toward(direction, in.steps, start, footprint);
    return blended(clouds, direction, in.clip.xy);
}

@vertex
fn vs_accumulate(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
    return triangle(vertex);
}

/// The camera's cloud step: this frame's march at the pixel, with this frame's start, blended into
/// the history, or the history alone at a pixel that the frame does not march.
@fragment
fn fs_accumulate(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let ray = cloud_ray(position.xy, frame.camera_position);
    if !cloud_marches(vec2u(position.xy)) {
        return cloud_kept(ray.center, position.xy);
    }
    let start = cloud_start(vec2u(position.xy), null3d::cloud_volume::cloud_values().sequence.x);
    let clouds = clouds_toward(ray.direction, u32(backdrop.layer.y), start, ray.footprint);
    return cloud_accumulate(clouds, ray.center, position.xy);
}

/// The camera's draw over the sky: the clouds that the cloud step left at the pixel.
@fragment
fn fs_composite(in: CloudOut) -> @location(0) vec4f {
    return blended(cloud_stored(in.clip.xy), normalize(in.direction), in.clip.xy);
}
