#define_import_path null3d::cloud_blend
#import null3d::sky_scattering::{fogged_background_sky, fogged_cloud_sky}
#import null3d::globals::Frame
#import null3d::tonemap

// How a volumetric cloud goes over the sky behind it, for every kind of sky.

@group(0) @binding(0) var<uniform> frame: Frame;

/// The color that a cloud draw blends over the sky at fragment position `position`: premultiplied
/// light in `rgb` and the opacity in `a`. `clouds` is what the march gives toward the unit
/// `direction`, `sky` the sky's own light there, and `scale` takes both to the frame's exposure. The
/// clouds take the fog that the sky behind them takes, so they fade into the same haze.
///
/// On the 8-bit path the target holds the sky after the tone curve, and a mix of two such colors is
/// darker and grayer than the light of both. There the cloud and the sky mix as light, and the
/// draw gives what the mix needs above the share of the sky that the blend keeps.
fn cloud_over_sky(
    clouds: vec4f,
    sky: vec3f,
    scale: f32,
    direction: vec3f,
    position: vec2f,
) -> vec4f {
    let far = frame.camera_range.y;
    let sun = frame.sun_direction.xyz;
    let sun_color = frame.sun_color.xyz;
    let cloud = fogged_cloud_sky(frame.fog, clouds, scale, direction, far, sun, sun_color, frame.aerial);
#ifdef TONE_MAP
    let behind = fogged_background_sky(frame.fog, sky * scale, direction, far, sun, sun_color, frame.aerial);
    let both = finished(mix(behind, cloud.rgb, cloud.a), position);
    let kept = finished(behind, position) * (1.0 - cloud.a);
    return vec4f(max(both - kept, vec3f(0.0)), cloud.a);
#else
    return vec4f(finished(cloud.rgb, position) * cloud.a, cloud.a);
#endif
}

/// The color that a scene shader writes for the exposed linear color `c` at `position`.
fn finished(c: vec3f, position: vec2f) -> vec3f {
    return null3d::tonemap::finish(
        c,
        position,
        frame.occlusion.y,
        frame.output,
        frame.target_size.xy,
        frame.vignette,
    ).rgb;
}
