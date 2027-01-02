//! The bounce light's check of the camera's view: a mark of the drawn objects in view at a
//! measure, and a change of the view as a whole once more than half of them leave it, or more new
//! objects than marked ones come into it. Checked on the scene's rows with the camera's frustum, as
//! the page's check runs between frames.

mod common;

use common::{World, base_box};
use null3d_core::handle::Handle;
use null3d_render::bounce::ViewMark;
use null3d_render::frame::FrameBuilder;
use null3d_render::materials::Shading;
use null3d_render::view::ViewId;

/// Moves the scene's transforms and batches on, and checks the camera's view against `mark`.
fn check(world: &mut World, mark: &mut ViewMark, marking: bool) -> bool {
    world.scene.update_transforms(&world.jobs);
    world
        .batches
        .update(&world.jobs, world.frame, world.scene.cell_table_mut());
    let parity = world.scene.parity();
    let view = world
        .renderer
        .settings()
        .view_frame(
            ViewId::CAMERA,
            &world.scene,
            parity,
            world.canvas,
            world.render_scale,
        )
        .expect("the world has a camera");
    mark.check(&world.scene, &world.batches, parity, &view, marking)
}

/// A world with ten boxes in a row before the camera, and their handles.
fn row_of_boxes() -> (World, Vec<Handle>) {
    let mut world = World::new();
    let boxes = (0..10)
        .map(|k| world.add_object_at(&base_box(), Shading::Lit, 0, [k as f32 - 4.5, 0.0, 0.0]))
        .collect();
    (world, boxes)
}

#[test]
fn the_view_changes_as_a_whole_once_most_of_its_drawn_objects_leave_it() {
    let (mut world, boxes) = row_of_boxes();
    let mut mark = ViewMark::default();
    // The first check marks the view.
    assert!(!check(&mut world, &mut mark, false));
    // Objects that leave the view one by one change nothing, up to half of them.
    for &object in &boxes[..5] {
        world
            .scene
            .set_position(object, [0.0, 0.0, 1000.0])
            .unwrap();
        assert!(!check(&mut world, &mut mark, false));
    }
    // Back in view, they change nothing either: they were in the marked view.
    for &object in &boxes[..5] {
        world.scene.set_position(object, [0.0, 0.0, 0.0]).unwrap();
    }
    assert!(!check(&mut world, &mut mark, false));
    // A camera turned away leaves every marked object behind it: a change, which moves the mark.
    world
        .scene
        .set_position(world.camera, [0.0, 0.0, -20.0])
        .unwrap();
    assert!(check(&mut world, &mut mark, false));
    assert!(!check(&mut world, &mut mark, false));
    // Turned back, the objects that come into view outnumber the marked view's.
    world
        .scene
        .set_position(world.camera, [0.0, 0.0, 20.0])
        .unwrap();
    assert!(check(&mut world, &mut mark, false));
}

#[test]
fn a_mark_moves_to_the_view_as_it_stands_and_hidden_objects_count_for_nothing() {
    let (mut world, boxes) = row_of_boxes();
    let mut mark = ViewMark::default();
    assert!(!check(&mut world, &mut mark, false));
    // With the world's three shown objects and its batch, which counts as one, fourteen are in
    // view. Six leave, which is not more than half, and the measure marks the view: eight are
    // marked, and none of them gone.
    for &object in &boxes[..6] {
        world
            .scene
            .set_position(object, [0.0, 0.0, 1000.0])
            .unwrap();
    }
    assert!(!check(&mut world, &mut mark, true));
    assert!(!check(&mut world, &mut mark, false));
    // Four boxes hidden is half of the marked view gone, which is no change.
    for &object in &boxes[6..] {
        world
            .scene
            .apply_commands(
                &[null3d_core::scene::Command::set_visible(object, false)],
                world.frame,
            )
            .unwrap();
    }
    assert!(!check(&mut world, &mut mark, false));
    // The batch drawing none of its rows makes five of the eight gone.
    let batch = world.batch;
    world
        .batches
        .get_mut(batch)
        .unwrap()
        .set_active_count(0)
        .unwrap();
    assert!(check(&mut world, &mut mark, false));
}

#[test]
fn objects_of_an_overlay_count_for_nothing() {
    const MENU: u32 = 1 << 8;
    let mut world = World::new();
    let mut mark = ViewMark::default();
    // The camera draws every layer, and the overlay takes its objects out of the scene.
    let settings = world.renderer.settings_mut();
    settings.set_layers(ViewId::CAMERA, u32::MAX);
    world.scene.set_overlay_layers(MENU);
    world.batches.set_overlay_layers(MENU);
    assert!(!check(&mut world, &mut mark, false));
    for k in 0..10 {
        let at = [k as f32 * 0.1, 0.0, 0.0];
        let object = world.add_object_at(&base_box(), Shading::Unlit, 0, at);
        let layers = null3d_core::scene::Command::set_layers(object, MENU);
        world.scene.apply_commands(&[layers], world.frame).unwrap();
    }
    assert!(!check(&mut world, &mut mark, false));
}
