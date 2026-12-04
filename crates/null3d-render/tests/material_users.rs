//! The users that the scene's settings count for each material: the levels of a mesh and the
//! override material. A destroyed material keeps its place while one of them uses it, and gives
//! the place back the moment the last one lets it go, with no frame in between.

mod common;

use common::{World, base_box};
use null3d_core::levels::Switch;
use null3d_render::frame::{FrameBuilder, NO_MATERIAL};
use null3d_render::levels::LevelError;
use null3d_render::materials::{MaterialError, Shading};

fn material<B: FrameBuilder>(world: &mut World<B>) -> u32 {
    let table = world.renderer.settings_mut().materials_mut();
    table.create(Shading::Lit, 0, [1.0; 4]).unwrap() + 1
}

fn mesh<B: FrameBuilder>(world: &mut World<B>) -> u32 {
    world
        .renderer
        .settings_mut()
        .meshes_mut()
        .add(&base_box())
        .unwrap()
        + 1
}

/// The places taken and the places that destroyed materials hold.
fn places<B: FrameBuilder>(world: &World<B>) -> (u32, u32) {
    let table = world.renderer.settings().materials();
    (table.taken(), table.waiting())
}

#[test]
fn a_level_holds_its_material_until_its_levels_go() {
    let mut world = World::new();
    let base = mesh(&mut world);
    let level = mesh(&mut world);
    let far = material(&mut world);
    let before = places(&world);
    let settings = world.renderer.settings_mut();
    settings
        .set_mesh_levels(base, &[level], &[0.1], &[Switch::Error], &[far], 0)
        .unwrap();
    assert_eq!(settings.materials().users(far - 1), 1);
    settings.materials_mut().destroy(far - 1).unwrap();
    assert_eq!(
        places(&world),
        (before.0, before.1 + 1),
        "the level holds the destroyed material's place"
    );
    // Levels with no material of their own let it go.
    let settings = world.renderer.settings_mut();
    settings
        .set_mesh_levels(base, &[level], &[0.1], &[Switch::Error], &[NO_MATERIAL], 0)
        .unwrap();
    assert_eq!(places(&world), (before.0 - 1, before.1));
    assert_eq!(
        material(&mut world),
        far,
        "the next material takes the place"
    );

    // A destroyed material is no level's.
    let gone = material(&mut world);
    let settings = world.renderer.settings_mut();
    settings.materials_mut().destroy(gone - 1).unwrap();
    assert_eq!(
        settings.set_mesh_levels(base, &[level], &[0.1], &[Switch::Error], &[gone], 0),
        Err(LevelError::Material)
    );
}

#[test]
fn a_removed_level_mesh_lets_its_material_go() {
    let mut world = World::new();
    let base = mesh(&mut world);
    let level = mesh(&mut world);
    let far = material(&mut world);
    let settings = world.renderer.settings_mut();
    settings
        .set_mesh_levels(base, &[level], &[0.1], &[Switch::Error], &[far], 0)
        .unwrap();
    settings.materials_mut().destroy(far - 1).unwrap();
    let held = places(&world);
    // The removal takes the base mesh's levels away, and their material's place comes back.
    world.renderer.remove_meshes(&[level - 1]);
    assert_eq!(places(&world), (held.0 - 1, held.1 - 1));
    assert_eq!(material(&mut world), far);
}

#[test]
fn the_override_holds_its_material_until_it_changes() {
    let mut world = World::new();
    let first = material(&mut world);
    let second = material(&mut world);
    let before = places(&world);
    let settings = world.renderer.settings_mut();
    assert_eq!(settings.set_override_material(first), Ok(true));
    assert_eq!(settings.set_override_material(first), Ok(false));
    assert_eq!(settings.materials().users(first - 1), 1);
    settings.materials_mut().destroy(first - 1).unwrap();
    assert_eq!(places(&world), (before.0, before.1 + 1));
    // The override moves on, and the destroyed material's place comes back.
    let settings = world.renderer.settings_mut();
    assert_eq!(settings.set_override_material(second), Ok(true));
    assert_eq!(places(&world), (before.0 - 1, before.1));
    assert_eq!(
        world.renderer.settings_mut().set_override_material(first),
        Err(MaterialError::Unknown(first - 1)),
        "a destroyed material is no override"
    );
    let settings = world.renderer.settings_mut();
    settings.materials_mut().destroy(second - 1).unwrap();
    assert_eq!(places(&world).1, 1, "the override still uses the second");
    let settings = world.renderer.settings_mut();
    settings.set_override_material(NO_MATERIAL).unwrap();
    assert_eq!(places(&world), (before.0 - 2, before.1));
}
