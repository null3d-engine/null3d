//! The buckets that a view's bundles hold where the GPU culls: every bucket that a copy lands in,
//! in the same frame, and few of the others. The direct path culls the same scene on the CPU, so
//! its counts say which buckets hold a copy.

mod common;

use common::{Rng, World, base_sphere, count};
use null3d_core::handle::Handle;
use null3d_core::levels::Switch;
use null3d_core::scene::{Command, flags};
use null3d_gpu::drawlist::Op;
use null3d_gpu::mock::MockBackend;
use null3d_render::frame::FrameBuilder;
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::meshes::bounding_sphere;
use null3d_render::shadow_tiles::TileSettings;
use null3d_render::view::ViewId;

/// The objects of the town, each with a mesh of its own.
const HOUSES: u32 = 150;
/// Half the side of the town, in meters.
const HALF_SIDE: f32 = 60.0;
/// The cascades of the town's sun.
const CASCADES: u32 = 2;

/// A town of objects at seeded places, each with a mesh of its own. With `shadows` its objects
/// cast the sun's shadows. With `every_level` every mesh has a lower level; otherwise every third
/// mesh does. With `second_view` every fifth object is on layer 1 alone, which the second view
/// leaves out. Returns the town, the second view where it is asked for, and the objects.
fn town_with(
    config: RendererConfig,
    shadows: bool,
    every_level: bool,
    second_view: bool,
) -> (World, Option<ViewId>, Vec<Handle>) {
    let mut world = World::build_sized(GpuDrivenRenderer::new(config), HOUSES + 32);
    if shadows {
        world.cast_sun_shadows(CASCADES);
    }
    let mut rng = Rng::new(7);
    let mut houses = Vec::new();
    for k in 0..HOUSES {
        let meshes = world.renderer.settings_mut().meshes_mut();
        let geometry = base_sphere(1.0, [6 + k % 20, 4 + k / 20]);
        let (center, radius) = bounding_sphere(&geometry);
        let mesh = meshes.add(&geometry).unwrap() + 1;
        if every_level || k % 3 == 0 {
            let lower = meshes.add(&base_sphere(1.0, [4, 3])).unwrap() + 1;
            world
                .renderer
                .settings_mut()
                .set_mesh_levels(mesh, &[lower], &[25.0], &[Switch::Distance], &[0], 0)
                .unwrap();
        }
        let house = world.scene.reserve().unwrap();
        let place = [
            rng.range(-HALF_SIDE, HALF_SIDE),
            rng.range(-5.0, 5.0),
            rng.range(-HALF_SIDE, HALF_SIDE),
        ];
        world.scene.set_position(house, place).unwrap();
        let size = rng.range(0.5, 4.0);
        world.scene.set_scale(house, [size; 3]).unwrap();
        world.scene.set_local_sphere(house.slot(), center, radius);
        let shown = flags::VISIBLE | flags::CAST_SHADOWS;
        let mut commands = vec![
            Command::create(house, Handle::NONE, mesh, shown),
            Command::set_material(house, 1),
        ];
        if second_view && k % 5 == 0 {
            commands.push(Command::set_layers(house, 2));
        }
        world.scene.apply_commands(&commands, world.frame).unwrap();
        houses.push(house);
    }
    let second = second_view.then(|| {
        let view = world.add_view([0.0, 2.0, 0.0]);
        world.renderer.settings_mut().set_layers(view, 1);
        view
    });
    (world, second, houses)
}

/// A town of objects at seeded places, each with a mesh of its own, that cast the sun's shadows.
/// Every third mesh has a lower level, and every fifth object is on layer 1 alone, which the
/// second view leaves out. Returns the town, that view and the objects.
fn town(direct_draws: bool) -> (World, ViewId, Vec<Handle>) {
    let (world, second, houses) = town_with(
        RendererConfig {
            direct_draws,
            ..RendererConfig::default()
        },
        true,
        false,
        true,
    );
    (world, second.unwrap(), houses)
}

/// A town with no shadows, so only the camera's view draws, and a renderer configured by `config`.
/// With `every_level` every house has a lower level, whose buckets the frame's copy count visits.
fn street(leave_out_unseen: bool, direct_draws: bool, every_level: bool) -> World {
    let (world, ..) = town_with(
        RendererConfig {
            direct_draws,
            leave_out_unseen,
            ..RendererConfig::default()
        },
        false,
        every_level,
        false,
    );
    world
}

/// The draws of `op` that the frame records inside its bundles.
fn bundle_draws(commands: &[(Op, Vec<u32>)], op: Op) -> usize {
    let mut recording = false;
    let mut draws = 0;
    for (o, _) in commands {
        match *o {
            Op::BeginBundle => recording = true,
            Op::EndBundle => recording = false,
            _ if recording && *o == op => draws += 1,
            _ => {}
        }
    }
    draws
}

/// Every view that the town draws: its two cameras' views, then the cascades of its sun.
fn views(second: ViewId) -> Vec<ViewId> {
    let cascades = (0..CASCADES as usize).map(ViewId::cascade);
    [ViewId::CAMERA, second]
        .into_iter()
        .chain(cascades)
        .collect()
}

#[test]
fn a_view_holds_every_bucket_that_a_copy_lands_in_through_camera_cuts() {
    let (mut culled, second, houses) = town(false);
    let (mut exact, _, _) = town(true);
    let mut mock = MockBackend::default();
    let mut rng = Rng::new(11);
    let (mut held, mut filled, mut all) = (0, 0, 0);
    for frame in 0..80 {
        let eye = [
            rng.range(-HALF_SIDE, HALF_SIDE),
            rng.range(-2.0, 12.0),
            rng.range(-HALF_SIDE, HALF_SIDE),
        ];
        let (yaw, pitch) = (rng.range(-3.1, 3.1), rng.range(-0.6, 0.6));
        let (moved, place) = (
            houses[(rng.next() * houses.len() as f32) as usize % houses.len()],
            [rng.range(-20.0, 20.0), 0.0, rng.range(-20.0, 20.0)],
        );
        let shown = frame % 2 != 0;
        for world in [&mut culled, &mut exact] {
            world.aim(eye, yaw, pitch);
            if frame % 4 == 1 {
                world.scene.set_position(moved, place).unwrap();
            }
            let blinks = Command::set_visible(houses[3], shown);
            world.scene.apply_commands(&[blinks], world.frame).unwrap();
        }
        culled.step(&mut mock, frame == 0);
        exact.record(frame == 0);
        exact.frame += 1;
        for view in views(second) {
            let holds = culled.renderer.drawn_buckets(view);
            let copies = exact.renderer.drawn_buckets(view);
            assert_eq!(holds.len(), copies.len(), "the layouts differ");
            for (bucket, (&holds, &copy)) in holds.iter().zip(&copies).enumerate() {
                assert!(
                    holds || !copy,
                    "frame {frame}: {view:?} leaves out bucket {bucket}, which holds a copy"
                );
                held += u32::from(holds);
                filled += u32::from(copy);
                all += 1;
            }
        }
    }
    assert!(filled > 0, "the views see nothing");
    assert!(
        held * 10 < filled * 13,
        "the bundles hold {held} buckets of {all}, and copies land in {filled}"
    );
}

/// A lamp's shadow tiles hold the buckets that a caster lands in, and leave out casters that the
/// lamp does not reach, while casters move in and out of its range.
#[test]
fn a_shadow_tile_holds_every_bucket_that_a_caster_lands_in_and_not_all() {
    /// The pool's tiles: a point light takes the first six, and a spot light takes the last.
    const TILES: usize = 7;
    let mut worlds = [false, true].map(|direct_draws| {
        let config = RendererConfig {
            direct_draws,
            ..RendererConfig::default()
        };
        let (mut world, _, houses) = town_with(config, false, false, false);
        world
            .renderer
            .settings_mut()
            .set_tile_settings(TileSettings {
                tiles: TILES as u32,
                size: 128,
                point_shadows: true,
            });
        world.add_spot([-15.0, 12.0, 0.0], 25.0);
        world.add_point([15.0, 0.0, 0.0], 25.0);
        (world, houses)
    });
    let mut mock = MockBackend::default();
    let mut rng = Rng::new(5);
    let (mut held, mut filled, mut all) = ([0; TILES], [0; TILES], 0);
    for frame in 0..24 {
        let moved = (rng.next() * HOUSES as f32) as usize % HOUSES as usize;
        let place = [rng.range(-30.0, 30.0), 0.0, rng.range(-20.0, 20.0)];
        for (world, houses) in &mut worlds {
            world.scene.set_position(houses[moved], place).unwrap();
        }
        let [(culled, _), (exact, _)] = &mut worlds;
        culled.step(&mut mock, frame == 0);
        exact.record(frame == 0);
        exact.frame += 1;
        for tile in 0..TILES {
            let holds = culled.renderer.drawn_buckets(ViewId::tile(tile));
            let copies = exact.renderer.drawn_buckets(ViewId::tile(tile));
            assert_eq!(holds.len(), copies.len(), "the layouts differ");
            for (bucket, (&holds, &copy)) in holds.iter().zip(&copies).enumerate() {
                assert!(
                    holds || !copy,
                    "frame {frame}: tile {tile} leaves out bucket {bucket}, which holds a copy"
                );
                held[tile] += u32::from(holds);
                filled[tile] += u32::from(copy);
            }
            all = holds.len() as u32 * (frame + 1);
        }
    }
    for tile in 0..TILES {
        assert!(filled[tile] > 0, "tile {tile} sees no caster");
        assert!(
            held[tile] * 2 < all,
            "tile {tile} holds {} buckets of {all}",
            held[tile]
        );
    }
}

/// A camera that stands still sees the same buckets, so its bundles stay as they are.
#[test]
fn a_view_that_sees_the_same_buckets_keeps_its_bundles() {
    let (mut world, ..) = town(false);
    let mut mock = MockBackend::default();
    world.step(&mut mock, true);
    for _ in 0..3 {
        world.step(&mut mock, false);
    }
    let still = world.step(&mut mock, false);
    assert_eq!(count(&still, Op::BeginBundle), 0);
    world.aim([0.0, 2.0, 0.0], 2.0, 0.0);
    let turned = world.step(&mut mock, false);
    assert!(count(&turned, Op::BeginBundle) > 0);
}

/// A view's bundle holds only the buckets that it sees, and with the switch off it holds every
/// bucket again.
#[test]
fn a_bundle_holds_only_the_buckets_its_view_sees_and_the_switch_keeps_all() {
    let mut culled = street(true, false, false);
    let mut kept = street(false, false, false);
    culled.aim([0.0, 0.0, 20.0], 0.0, 0.0);
    kept.aim([0.0, 0.0, 20.0], 0.0, 0.0);
    let mut mock_culled = MockBackend::default();
    let mut mock_kept = MockBackend::default();
    let culled_commands = culled.step(&mut mock_culled, true);
    let kept_commands = kept.step(&mut mock_kept, true);
    let held = culled.renderer.drawn_buckets(ViewId::CAMERA);
    let every = kept.renderer.drawn_buckets(ViewId::CAMERA);
    let held_count = held.iter().filter(|&&h| h).count();
    let culled_draws = bundle_draws(&culled_commands, Op::DrawIndexedIndirect);
    let kept_draws = bundle_draws(&kept_commands, Op::DrawIndexedIndirect);
    assert!(held_count < every.len(), "some buckets lie out of the view");
    assert!(
        culled_draws < kept_draws,
        "the bundle keeps unseen buckets: {culled_draws} of {kept_draws}"
    );
    assert_eq!(
        held_count, culled_draws,
        "one draw for each bucket the view sees"
    );
    assert_eq!(
        every.len(),
        kept_draws,
        "one draw for each bucket with the switch off"
    );
}

/// The direct path leaves out every bucket whose count is 0 with the switch on, and with it off
/// leaves out only a level bucket whose count is 0, as it did before.
#[test]
fn the_switch_restores_the_old_direct_draw_list() {
    let mut single_new = street(true, true, false);
    let mut single_old = street(false, true, false);
    let mut level_new = street(true, true, true);
    let mut level_old = street(false, true, true);
    for world in [
        &mut single_new,
        &mut single_old,
        &mut level_new,
        &mut level_old,
    ] {
        world.aim([0.0, 0.0, 20.0], 0.0, 0.0);
    }
    let mut mock = MockBackend::default();
    let single_new_draws = count(&single_new.step(&mut mock, true), Op::DrawIndexed);
    let single_old_draws = count(&single_old.step(&mut mock, true), Op::DrawIndexed);
    let level_new_draws = count(&level_new.step(&mut mock, true), Op::DrawIndexed);
    let level_old_draws = count(&level_old.step(&mut mock, true), Op::DrawIndexed);
    let copies = |world: &World| {
        world
            .renderer
            .drawn_buckets(ViewId::CAMERA)
            .iter()
            .filter(|&&copy| copy)
            .count()
    };
    let buckets = |world: &World| world.renderer.drawn_buckets(ViewId::CAMERA).len();
    let single_copies = copies(&single_new);
    let single_buckets = buckets(&single_new);
    let level_copies = copies(&level_new);
    assert!(single_copies < single_buckets, "some buckets hold no copy");
    assert_eq!(
        single_new_draws, single_copies,
        "the switch on leaves out each bucket of count 0"
    );
    assert!(
        single_old_draws > single_copies,
        "the switch off keeps a single-level bucket of count 0: {} draws, {single_copies} copies",
        single_old_draws
    );
    assert!(
        single_old_draws < single_buckets,
        "the switch off still leaves out the level buckets of count 0: {} draws of {single_buckets}",
        single_old_draws
    );
    assert_eq!(
        level_new_draws, level_copies,
        "the switch on leaves out each level bucket of count 0"
    );
    assert_eq!(
        level_old_draws, level_copies,
        "with every bucket a level bucket, the switch off leaves the same draws out"
    );
}
