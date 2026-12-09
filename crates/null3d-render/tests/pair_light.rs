//! What a mesh and material pair takes light from, as the scene's lighting report asks it: whether
//! a pipeline draws the pair, and whether its build reads the light probe grid. The lit,
//! standard-maps and subsurface builds read it in a scene with rectangle or tube lights as
//! without them.

mod common;

use common::{World, base_box, grid};
use null3d_render::frame::{FrameBuilder, pair_light};
use null3d_render::geometry::Geometry;
use null3d_render::materials::{Shading, feature};

/// The answer for a pair of `mesh` and a new material of `shading` and `features`.
fn answer(mesh: &Geometry, shading: Shading, features: u32) -> u32 {
    let mut world = World::new();
    let settings = world.renderer.settings_mut();
    let mesh = settings.meshes_mut().add(mesh).unwrap() + 1;
    let material = settings
        .materials_mut()
        .create(shading, features, [1.0, 1.0, 1.0, 1.0])
        .unwrap()
        + 1;
    settings.pair_light(mesh, material)
}

#[test]
fn a_lit_pair_reads_the_grid_with_or_without_area_lights() {
    let lit = pair_light::DRAWN | pair_light::GRID;
    assert_eq!(answer(&base_box(), Shading::Lit, 0), lit);
    assert_eq!(
        answer(&grid(1, 1), Shading::Lit, feature::DOUBLE_SIDED),
        lit
    );
}

#[test]
fn every_lit_build_reads_the_grid_whatever_its_features() {
    let lit = pair_light::DRAWN | pair_light::GRID;
    for (features, what) in [
        (feature::COAT_SHEEN, "a clear coat or sheen"),
        (feature::TRANSMISSION, "transmission"),
        (feature::WEIGHTED | feature::BLEND, "weighted blending"),
    ] {
        assert_eq!(answer(&base_box(), Shading::Lit, features), lit, "{what}");
    }
}

#[test]
fn unlit_and_decal_pairs_draw_without_the_grid_and_a_missing_mesh_or_material_draws_nothing() {
    assert_eq!(answer(&base_box(), Shading::Unlit, 0), pair_light::DRAWN);
    assert_eq!(
        answer(&base_box(), Shading::Lit, feature::DECAL),
        pair_light::DRAWN
    );
    let mut world = World::new();
    let settings = world.renderer.settings_mut();
    let mesh = settings.meshes_mut().add(&base_box()).unwrap() + 1;
    let material = settings
        .materials_mut()
        .create(Shading::Lit, 0, [1.0, 1.0, 1.0, 1.0])
        .unwrap()
        + 1;
    assert_ne!(settings.pair_light(mesh, material), 0);
    assert_eq!(settings.pair_light(mesh + 1, material), 0, "no such mesh");
    assert_eq!(
        settings.pair_light(mesh, material + 1),
        0,
        "no such material"
    );
    assert_eq!(settings.pair_light(0, material), 0, "no mesh");
    settings.materials_mut().destroy(material - 1).unwrap();
    assert_eq!(
        settings.pair_light(mesh, material),
        0,
        "a destroyed material"
    );
}
