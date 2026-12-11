#define_import_path null3d::sky_clouds

// The physical sky's clouds: the analytic sky's cloud field (null3d::atmosphere), with the same
// settings, lit by the physical sky's own light. The sun's and the moon's light at the camera
// light their tops, with a silver lining toward each, and the sky straight up lights their shade.
// Seen low over the horizon, the air between hides them as it hides the sun.
#import null3d::atmosphere::{cloud_cover}
#import null3d::sky_scattering::{PI}

/// The silver lining toward a light at `cos_theta` from the view: bright where the view looks
/// past a cloud's edge toward it.
fn silver_lining(cos_theta: f32) -> f32 {
    let base = 1.49 - cos_theta * 1.4;
    return clamp(0.51 / (base * sqrt(base)), 0.0, 3.0);
}

/// The sky's light `sky` in the unit direction `d`, above the horizon, with the clouds over it.
/// `zenith` is the sky's light straight up, `sun_light` and `moon_light` the lights at the camera,
/// `through` the air's transmittance along `d` to the top of the air, and `pixel` the width of a
/// pixel in radians. `cloud_values`, `cloud_place`, `sun` and `moon` are the block's values of
/// those names: a copy of the whole block would copy its array of cloud layers.
fn clouds(
    d: vec3f,
    sky: vec3f,
    zenith: vec3f,
    sun_light: vec3f,
    moon_light: vec3f,
    through: vec3f,
    cloud_values: vec4f,
    cloud_place: vec4f,
    sun_toward: vec3f,
    moon_toward: vec3f,
    pixel: f32,
) -> vec3f {
    // The cloud field is the analytic sky's.
    let cover = cloud_cover(d, cloud_values, cloud_place, pixel);
    let mask = cover.mask;
    if mask <= 0.0 {
        return sky;
    }
    let depth = max(0.0, cover.density - cover.threshold);
    let beer = exp(depth * -4.0);
    let powder = 1.0 - beer * beer;
    let shade = mix(0.45, 1.0, clamp(beer * powder * 2.6, 0.0, 1.0));
    let edge = mask * (1.0 - mask) * 4.0;
    // A thick cloud's top reflects about as a white surface does, and its edge shines toward the
    // light it stands in front of.
    let sun = sun_light * ((0.55 * shade + 0.35 * silver_lining(dot(d, sun_toward)) * edge) / PI);
    let moon = moon_light * ((0.55 * shade + 0.35 * silver_lining(dot(d, moon_toward)) * edge) / PI);
    let cloud = zenith * mix(1.0, 1.6, shade) + sun + moon;
    let alpha = (1.0 - exp(depth * cloud_values.w * -12.0)) * cover.horizon_fade;
    // The air between hides the cloud as it hides the sky behind: luminance of the transmittance.
    let seen = dot(through, vec3f(0.2126, 0.7152, 0.0722));
    return mix(sky, mix(sky, cloud, seen), alpha);
}
