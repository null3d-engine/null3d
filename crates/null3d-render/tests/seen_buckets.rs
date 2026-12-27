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
use null3d_render::view::ViewId;

/// The objects of the town, each with a mesh of its own.
const HOUSES: u32 = 150;
/// Half the side of the town, in meters.
const HALF_SIDE: f32 = 60.0;
/// The cascades of the town's sun.
const CASCADES: u32 = 2;

/// A town of objects at seeded places, each with a mesh of its own, that cast the sun's shadows.
/// Every third mesh has a lower level, and every fifth object is on layer 1 alone, which the
/// second view leaves out. Returns the town, that view and the objects.
fn town(direct_draws: bool) -> (World, ViewId, Vec<Handle>) {
    let renderer = GpuDrivenRenderer::new(RendererConfig {
        direct_draws,
        ..RendererConfig::default()
    });
    let mut world = World::build_sized(renderer, HOUSES + 32);
    world.cast_sun_shadows(CASCADES);
    let mut rng = Rng::new(7);
    let mut houses = Vec::new();
    for k in 0..HOUSES {
        let meshes = world.renderer.settings_mut().meshes_mut();
        let geometry = base_sphere(1.0, [6 + k % 20, 4 + k / 20]);
        let (center, radius) = bounding_sphere(&geometry);
        let mesh = meshes.add(&geometry).unwrap() + 1;
        if k % 3 == 0 {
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
        if k % 5 == 0 {
            commands.push(Command::set_layers(house, 2));
        }
        world.scene.apply_commands(&commands, world.frame).unwrap();
        houses.push(house);
    }
    let second = world.add_view([0.0, 2.0, 0.0]);
    world.renderer.settings_mut().set_layers(second, 1);
    (world, second, houses)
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
