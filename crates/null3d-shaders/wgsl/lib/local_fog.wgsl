#define_import_path null3d::local_fog

// Local fog volumes: boxes of mist that add density and tinted scattering to the volumetric fog
// inside them. The engine packs up to MAX_LOCAL_FOG boxes into the light step's settings; each is
// centered relative to the camera in world units, and its noise field drifts with the scene's
// clock.
#import null3d::noise::{value3}

/// The most local fog volumes a scene may set.
const MAX_LOCAL_FOG: u32 = 8u;

/// One local fog volume, as the engine packs it.
struct LocalFog {
    /// The box's center relative to the camera in `xyz`; its density in `w`.
    center: vec4f,
    /// Half the box's size along each axis in `xyz`; the soft edge width in `w`.
    half: vec4f,
    /// The linear scattering color in `rgb`; the noise amount from 0 to 1 in `w`.
    color: vec4f,
    /// The noise field's drift in world units per second in `xyz`; its features per world unit
    /// in `w`.
    drift: vec4f,
}

/// The light a local fog volume scatters per unit path at `relative`, and its density there, as
/// `rgb` weighted by color and `a` density: all zero outside the box. The density falls smoothly
/// to zero over the soft edge inside every face. With noise above 0, a drifting field varies the
/// density, from 0.2 to 1.8 times at noise 1, so the mist looks uneven.
fn local_fog_density(volume: LocalFog, relative: vec3f, time: f32) -> vec4f {
    let offset = relative - volume.center.xyz;
    let inside = volume.half.xyz - abs(offset);
    let depth = min(inside.x, min(inside.y, inside.z));
    if depth <= 0.0 || volume.center.w <= 0.0 {
        return vec4f(0.0);
    }
    let fall = smoothstep(0.0, max(volume.half.w, 1e-4), depth);
    var density = volume.center.w * fall;
    if volume.color.w > 0.0 {
        let place = (offset + volume.drift.xyz * time) * volume.drift.w + vec3f(0.37, 0.71, 0.53);
        let n = 0.65 * value3(place) + 0.35 * value3(place * 2.03 + vec3f(19.0, 7.0, 31.0));
        density *= mix(1.0, 0.2 + 1.6 * n, volume.color.w);
    }
    return vec4f(volume.color.rgb * density, density);
}
