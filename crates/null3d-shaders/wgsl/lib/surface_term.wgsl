#define_import_path null3d::surface_term

// The surface term that the bounce light's gather weights a sampled surface's screen color by, which
// the depth prepass writes: the share of that color that the surface sends every way, rather than as
// a specular reflection.

/// The share of a surface's screen color that is diffuse light, from a material row's `surface`
/// value: one minus its metalness (x), times its roughness (y). A metal sends none of its color as
/// diffuse, and a smooth surface concentrates its light into a specular reflection, so that share
/// falls. The gather then weights it by the sample's Fresnel.
fn diffuse_share(row: vec4f) -> f32 {
    return (1.0 - clamp(row.x, 0.0, 1.0)) * clamp(row.y, 0.0, 1.0);
}
