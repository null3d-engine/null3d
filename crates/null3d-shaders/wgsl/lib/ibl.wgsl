#define_import_path null3d::ibl
#import null3d::globals::{EnvironmentLight}
#import null3d::lighting::{sh_irradiance}
#import null3d::tables::{environment_sampler}

// Image-based light: the light of the scene's environment, as three.js's MeshStandardMaterial
// takes it from `scene.environment` (envmap_physical_pars_fragment). The environment is a cube
// map that the asset tool prefilters, one roughness per mip level, and nine spherical harmonics
// coefficients of its diffuse light (D-19). The frame's group binds the map at bindings 12 and 13
// of the mesh pipelines: a blank cube while the scene has no environment, which the frame's
// values then say not to read.

@group(0) @binding(12) var environment_map: texture_cube<f32>;

/// True while the scene has an environment whose map is on the GPU.
fn has_environment(env: EnvironmentLight) -> bool {
    return env.params.z > 0.0;
}

/// A direction in the world, as the map holds it: turned back by the environment's rotation.
fn map_direction(env: EnvironmentLight, d: vec3f) -> vec3f {
    return vec3f(dot(env.rotation_x.xyz, d), dot(env.rotation_y.xyz, d), dot(env.rotation_z.xyz, d));
}

/// The irradiance from the environment at a surface whose unit normal is `normal`, from its nine
/// coefficients, times the environment's intensity.
fn environment_irradiance(env: EnvironmentLight, normal: vec3f) -> vec3f {
    let sh = array<vec3f, 9>(
        env.sh_a.xyz,
        env.sh_b.xyz,
        env.sh_c.xyz,
        env.sh_d.xyz,
        env.sh_e.xyz,
        env.sh_f.xyz,
        env.sh_g.xyz,
        env.sh_h.xyz,
        env.sh_i.xyz,
    );
    return sh_irradiance(map_direction(env, normal), sh) * env.params.y;
}

/// The mip level that holds the light that a standard material reflects at perceptual
/// `roughness`. Level i of n + 1 holds GGX roughness 1 - sqrt(1 - i / n), so level r (2 - r) n
/// holds r, as three.js's `roughnessToMip` reads its PMREM. More levels go to smooth surfaces,
/// whose reflections change fastest.
fn roughness_level(roughness: f32, last_level: f32) -> f32 {
    let r = saturate(roughness);
    return last_level * r * (2.0 - r);
}

/// The direction whose light a surface of perceptual `roughness` reflects toward the camera. It is
/// the reflection of the view about the unit `normal`, bent toward the normal by the fourth power
/// of the roughness. The bend keeps rough surfaces from gathering light from behind themselves.
fn reflected_direction(to_view: vec3f, normal: vec3f, roughness: f32) -> vec3f {
    let r2 = roughness * roughness;
    return normalize(mix(reflect(-to_view, normal), normal, r2 * r2));
}

/// The light that a surface of perceptual `roughness` reflects toward the camera from the
/// environment. It is the light along [`reflected_direction`] at the mip level that
/// `roughness_level` picks, times the environment's intensity.
fn environment_radiance(
    env: EnvironmentLight,
    to_view: vec3f,
    normal: vec3f,
    roughness: f32,
) -> vec3f {
    let reflected = reflected_direction(to_view, normal, roughness);
    let level = roughness_level(roughness, env.params.x);
    let light = textureSampleLevel(
        environment_map,
        environment_sampler,
        map_direction(env, reflected),
        level,
    );
    return light.rgb * env.params.y;
}
