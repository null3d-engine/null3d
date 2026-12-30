//! Mirrors whose surfaces no camera sees, on both frame builders. Such a mirror records nothing:
//! its frame is the frame of a world whose mirror is switched off. The first frame that shows a
//! surface again draws the mirror, whatever its cadence.

mod common;

use common::{LENS, World, grid};
use null3d_core::handle::Handle;
use null3d_core::scene::{Command, flags};
use null3d_gpu::drawlist::{Op, template};
use null3d_gpu::mock::MockBackend;
use null3d_gpu::pass_role::{self, PassRole};
use null3d_render::background::{Background, BackgroundSource, Sky};
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::effects::{EFFECT_FLOATS, Effect, EffectMaps};
use null3d_render::frame::{FrameBuilder, NO_MESH};
use null3d_render::graph::ALL_LAYERS;
use null3d_render::materials::Shading;
use null3d_render::mirror::Mirror;
use null3d_render::sight::{Ground, GroundDetail, SurfaceBox};
use null3d_render::view::{
    CanvasRect, Fullscreen, PassSource, View, ViewId, ViewNames, ViewTarget,
};

type Commands = Vec<(Op, Vec<u32>)>;

/// Runs a test on each frame builder: WebGPU's, and WebGL2's with and without draw merging.
macro_rules! on_each_builder {
    ($($name:ident),* $(,)?) => {
        mod on_webgpu {
            $(#[test] fn $name() { super::$name(super::World::new); })*
        }
        mod on_webgl2 {
            $(#[test] fn $name() { super::$name(|| super::webgl2(true)); })*
        }
        mod on_webgl2_without_draw_merging {
            $(#[test] fn $name() { super::$name(|| super::webgl2(false)); })*
        }
    };
}

fn webgl2(multi_draw: bool) -> World<CpuCulledRenderer> {
    World::build(CpuCulledRenderer::new(CpuCulledConfig {
        multi_draw,
        ..CpuCulledConfig::default()
    }))
}

on_each_builder!(
    a_mirror_rests_while_its_water_is_out_of_the_view,
    a_mirror_draws_in_the_first_frame_that_shows_its_water_whatever_its_cadence,
    a_mirror_rests_behind_the_ground_until_the_camera_looks_over_it,
    each_mirror_rests_for_its_own_water,
    another_view_of_the_canvas_that_shows_the_water_draws_its_mirror,
    a_mirror_that_another_pass_reads_never_rests,
    a_mirror_that_an_effect_or_a_screen_pass_reads_never_rests,
    ground_that_a_camera_does_not_draw_hides_no_water_from_it,
    a_mirror_without_named_surfaces_never_rests,
    a_mirror_in_the_place_of_another_names_its_own_surfaces,
    a_mirror_draws_once_before_it_rests,
    a_mirror_that_rests_takes_a_canvas_of_another_size,
);

/// The height of the water.
const LEVEL: f32 = -2.0;

/// Water before the camera, which stands at (0, 0, 20) and looks down -z.
const POND: SurfaceBox = SurfaceBox {
    min: [-5.0, LEVEL as f64 - 0.1, -5.0],
    max: [5.0, LEVEL as f64 + 0.1, 5.0],
};

/// Adds a mirror of the water, half the canvas each way, which draws once in `every` frames.
fn mirror<B: FrameBuilder>(world: &mut World<B>, every: u32) -> ViewId {
    let water = Mirror::new([0.0, 1.0, 0.0], [0.0, f64::from(LEVEL), 0.0]).unwrap();
    let view = View::mirror(water, Some(1), None).with_target(ViewTarget {
        every,
        ..ViewTarget::default()
    });
    let view = world.renderer.settings_mut().add_view(view).unwrap();
    world.show(view);
    view
}

/// A world under a cloudy sky.
fn cloudy<B: FrameBuilder>(world: fn() -> World<B>) -> World<B> {
    let mut world = world();
    world.add_object(&grid(1, 1), Shading::Lit);
    let settings = world.renderer.settings_mut();
    settings.set_background_source(Some(Background {
        source: BackgroundSource::Sky(Sky::default()),
        intensity: 1.0,
        blur: 0.0,
        rotation: [0.0; 3],
        sun_visibility: 1.0,
    }));
    settings.set_cloud_steps(32);
    world
}

fn name<B: FrameBuilder>(world: &mut World<B>, view: ViewId, surfaces: Option<&[SurfaceBox]>) {
    let settings = world.renderer.settings_mut();
    match surfaces {
        Some(boxes) => settings
            .set_view_surfaces(view, boxes.iter().copied())
            .unwrap(),
        None => settings.clear_view_surfaces(view),
    }
}

/// Turns the camera `up` radians from its level view down -z.
fn look<B: FrameBuilder>(world: &mut World<B>, up: f32) {
    let (sin, cos) = (up / 2.0).sin_cos();
    let camera = world.camera;
    world
        .scene
        .set_rotation(camera, [sin, 0.0, 0.0, cos])
        .unwrap();
}

/// True when the frame draws the view's objects.
fn draws(commands: &Commands, view: ViewId) -> bool {
    let label = pass_role::label(PassRole::Opaque, view.index() as u32);
    commands
        .iter()
        .any(|(op, o)| *op == Op::BeginRenderPass && o[9] == label)
}

/// The commands without the addresses in engine memory that they copy from, which no two worlds
/// share.
fn placeless(mut commands: Commands) -> Commands {
    for (op, operands) in &mut commands {
        match op {
            Op::WriteBuffer => operands[2] = 0,
            Op::WriteTexture => operands[8] = 0,
            Op::MultiDrawIndexed => operands[1..4].fill(0),
            _ => {}
        }
    }
    commands
}

/// The cloud steps that the frame records, by the view that each one is for: the camera's, then the
/// mirrors' in their order.
fn cloud_steps(commands: &Commands) -> Vec<u32> {
    let mut steps: Vec<u32> = commands
        .iter()
        .filter(|(op, _)| *op == Op::BeginRenderPass)
        .filter_map(|(_, o)| (0..16).find(|&at| o[9] == pass_role::label(PassRole::Clouds, at)))
        .map(|at| at / 2)
        .collect();
    steps.sort_unstable();
    steps
}

fn a_mirror_rests_while_its_water_is_out_of_the_view<B: FrameBuilder>(new: fn() -> World<B>) {
    // The second world's mirror is switched off where the first one's rests.
    let mut worlds = [cloudy(new), cloudy(new)];
    let mut mocks = [MockBackend::default(), MockBackend::default()];
    let views = [0, 1].map(|k| mirror(&mut worlds[k], 1));
    name(&mut worlds[0], views[0], Some(&[POND]));
    for frame in 0..12 {
        let shows = !(4..8).contains(&frame);
        worlds[1]
            .renderer
            .settings_mut()
            .set_view_enabled(views[1], shows);
        let [rests, off] = [0, 1].map(|k| {
            look(&mut worlds[k], if shows { 0.0 } else { 1.2 });
            worlds[k].step(&mut mocks[k], frame == 0)
        });
        assert_eq!(draws(&rests, views[0]), shows, "frame {frame}");
        let clouds: &[u32] = if shows { &[0, 1] } else { &[0] };
        assert_eq!(cloud_steps(&rests), clouds, "frame {frame}");
        assert_eq!(placeless(rests), placeless(off), "frame {frame}");
    }
}

fn a_mirror_draws_in_the_first_frame_that_shows_its_water_whatever_its_cadence<B: FrameBuilder>(
    new: fn() -> World<B>,
) {
    let mut world = cloudy(new);
    let mut mock = MockBackend::default();
    let view = mirror(&mut world, 8);
    name(&mut world, view, Some(&[POND]));
    let mut drawn = Vec::new();
    for frame in 0..30 {
        // The water goes just after the mirror drew, and comes back before its next turn.
        let hidden = (9..12).contains(&frame) || (22..24).contains(&frame);
        look(&mut world, if hidden { 1.2 } else { 0.0 });
        if draws(&world.step(&mut mock, frame == 0), view) {
            drawn.push(frame);
        }
    }
    assert_eq!(drawn, [0, 8, 12, 20, 24]);
}

/// Land of 4 meters round the camera, and a ridge between it and the pond, 14 meters over the water
/// and 5 meters before the pond.
fn land() -> Ground {
    let side = 64;
    let cells: Vec<f32> = (0..side * side)
        .map(|k| {
            let z = (k / side) as f32 * 2.0 - side as f32;
            match z {
                10.0..16.0 => LEVEL + 14.0,
                16.0.. => LEVEL + 1.0,
                _ => LEVEL - 9.0,
            }
        })
        .collect();
    let mut land = Ground::new(2.0 * side as f64, side as u32, &cells)
        .unwrap()
        .unwrap();
    land.set_detail(Some(GroundDetail {
        eye: [0.0; 3],
        finest: 0.5,
        per_meter: 0.0,
    }));
    land
}

fn a_mirror_rests_behind_the_ground_until_the_camera_looks_over_it<B: FrameBuilder>(
    new: fn() -> World<B>,
) {
    let mut world = cloudy(new);
    let mut mock = MockBackend::default();
    let view = mirror(&mut world, 1);
    name(&mut world, view, Some(&[POND]));
    let camera = world.camera;
    let mut frame = |world: &mut World<B>, height: f32| {
        world
            .scene
            .set_position(camera, [0.0, height, 22.0])
            .unwrap();
        let first = world.frame == 1;
        draws(&world.step(&mut mock, first), view)
    };
    for _ in 0..3 {
        assert!(frame(&mut world, 2.0), "no ground is known");
    }
    world.renderer.settings_mut().set_ground(Some(land()));
    for _ in 0..3 {
        assert!(!frame(&mut world, 2.0), "the ridge hides the pond");
    }
    look(&mut world, -0.8);
    assert!(frame(&mut world, 40.0), "the camera cuts to a place above");
    look(&mut world, 0.0);
    assert!(!frame(&mut world, 2.0));
    let ground = world.renderer.settings_mut().ground_mut().unwrap();
    ground.set_detail(None);
    assert!(frame(&mut world, 2.0), "the ground stopped drawing");
}

fn each_mirror_rests_for_its_own_water<B: FrameBuilder>(new: fn() -> World<B>) {
    let mut world = cloudy(new);
    let mut mock = MockBackend::default();
    let views = [(); 2].map(|()| mirror(&mut world, 1));
    let behind = SurfaceBox {
        min: [-5.0, -2.0, 30.0],
        max: [5.0, -2.0, 40.0],
    };
    name(&mut world, views[0], Some(&[behind]));
    name(&mut world, views[1], Some(&[behind, POND]));
    for _ in 0..3 {
        world.step(&mut mock, true);
    }
    let commands = world.step(&mut mock, false);
    assert_eq!(views.map(|view| draws(&commands, view)), [false, true]);
    assert_eq!(cloud_steps(&commands), [0, 2]);
}

fn another_view_of_the_canvas_that_shows_the_water_draws_its_mirror<B: FrameBuilder>(
    new: fn() -> World<B>,
) {
    let mut world = cloudy(new);
    let mut mock = MockBackend::default();
    let view = mirror(&mut world, 1);
    name(&mut world, view, Some(&[POND]));
    look(&mut world, 1.2);
    for _ in 0..3 {
        world.step(&mut mock, true);
    }
    assert!(!draws(&world.step(&mut mock, false), view));
    // A picture in picture from a camera of its own, which looks down -z.
    let other = world.scene.reserve().unwrap();
    world.scene.set_position(other, [0.0, 0.0, 20.0]).unwrap();
    let create = [Command::create(
        other,
        Handle::NONE,
        NO_MESH,
        flags::VISIBLE,
    )];
    world.scene.apply_commands(&create, world.frame).unwrap();
    let rect = CanvasRect {
        x: 0.5,
        y: 0.0,
        width: 0.5,
        height: 0.5,
    };
    let picture = View::new(other, LENS, ALL_LAYERS).with_target(ViewTarget {
        rect: Some(rect),
        ..ViewTarget::default()
    });
    let picture = world.renderer.settings_mut().add_view(picture).unwrap();
    assert!(draws(&world.step(&mut mock, true), view));
    let settings = world.renderer.settings_mut();
    settings.set_view_enabled(picture, false);
    assert!(!draws(&world.step(&mut mock, false), view));
}

fn a_mirror_that_another_pass_reads_never_rests<B: FrameBuilder>(new: fn() -> World<B>) {
    let mut world = cloudy(new);
    let mut mock = MockBackend::default();
    let water = Mirror::new([0.0, 1.0, 0.0], [0.0, f64::from(LEVEL), 0.0]).unwrap();
    let names = |pass: &str, reads: &[&str]| ViewNames {
        pass: pass.into(),
        target: format!("{pass}Color"),
        reads: reads.iter().map(|&name| name.into()).collect(),
    };
    let settings = world.renderer.settings_mut();
    let view = settings
        .add_named_view(View::mirror(water, Some(1), None), names("water", &[]))
        .unwrap();
    settings.set_view_surfaces(view, [].into_iter()).unwrap();
    world.show(view);
    for _ in 0..3 {
        world.step(&mut mock, true);
    }
    assert!(!draws(&world.step(&mut mock, false), view));
    // A screen in the scene that shows the water through a camera of its own.
    let camera = world.camera;
    let screen = View::new(camera, LENS, ALL_LAYERS);
    let settings = world.renderer.settings_mut();
    let screen = settings
        .add_named_view(screen, names("screen", &["waterColor"]))
        .unwrap();
    world.show(screen);
    assert!(draws(&world.step(&mut mock, true), view));
    world.renderer.settings_mut().remove_view(screen);
    assert!(!draws(&world.step(&mut mock, true), view));
}

fn a_mirror_that_an_effect_or_a_screen_pass_reads_never_rests<B: FrameBuilder>(
    new: fn() -> World<B>,
) {
    let mut world = cloudy(new);
    let mut mock = MockBackend::default();
    let water = Mirror::new([0.0, 1.0, 0.0], [0.0, f64::from(LEVEL), 0.0]).unwrap();
    let view = world
        .renderer
        .settings_mut()
        .add_view(View::mirror(water, Some(1), None))
        .unwrap();
    let texture = world.show(view);
    name(&mut world, view, Some(&[]));
    for _ in 0..3 {
        world.step(&mut mock, true);
    }
    assert!(!draws(&world.step(&mut mock, false), view));
    let mut maps = EffectMaps::NONE;
    maps.textures[1] = texture;
    let values = [0.0; EFFECT_FLOATS];
    let effect = Effect {
        template: template::CUSTOM_FIRST + 1,
        depth: false,
        bloom: None,
        values,
        maps,
    };
    world.renderer.settings_mut().set_effect(0, Some(effect));
    assert!(draws(&world.step(&mut mock, false), view), "an effect");
    world.renderer.settings_mut().set_effect(0, None);
    assert!(!draws(&world.step(&mut mock, false), view));
    let pass = Fullscreen {
        template: template::CUSTOM_FIRST + 1,
        fallback: false,
        format: 0,
        history: false,
        layers: 1,
        steps: 1,
        reset: 0,
        source: PassSource::None,
        depth: false,
        values,
        maps,
    };
    let settings = world.renderer.settings_mut();
    let screen = settings
        .add_view(View::fullscreen(pass, ViewTarget::default()))
        .unwrap();
    world.show(screen);
    assert!(draws(&world.step(&mut mock, true), view), "a pass");
}

fn ground_that_a_camera_does_not_draw_hides_no_water_from_it<B: FrameBuilder>(
    new: fn() -> World<B>,
) {
    let mut world = cloudy(new);
    let mut mock = MockBackend::default();
    let view = mirror(&mut world, 1);
    name(&mut world, view, Some(&[POND]));
    world.renderer.settings_mut().set_ground(Some(land()));
    let camera = world.camera;
    world.scene.set_position(camera, [0.0, 2.0, 22.0]).unwrap();
    for _ in 0..3 {
        world.step(&mut mock, true);
    }
    assert!(!draws(&world.step(&mut mock, false), view));
    world
        .renderer
        .settings_mut()
        .set_layers(ViewId::CAMERA, 0b10);
    assert!(draws(&world.step(&mut mock, false), view));
}

fn a_mirror_without_named_surfaces_never_rests<B: FrameBuilder>(new: fn() -> World<B>) {
    let mut world = cloudy(new);
    let mut mock = MockBackend::default();
    let view = mirror(&mut world, 1);
    world.renderer.settings_mut().set_ground(Some(land()));
    look(&mut world, 1.2);
    for frame in 0..4 {
        assert!(draws(&world.step(&mut mock, frame == 0), view));
    }
    name(&mut world, view, Some(&[]));
    assert!(!draws(&world.step(&mut mock, false), view));
    name(&mut world, view, None);
    assert!(draws(&world.step(&mut mock, false), view));
}

fn a_mirror_in_the_place_of_another_names_its_own_surfaces<B: FrameBuilder>(new: fn() -> World<B>) {
    let mut world = cloudy(new);
    let mut mock = MockBackend::default();
    let view = mirror(&mut world, 1);
    name(&mut world, view, Some(&[]));
    for _ in 0..4 {
        world.step(&mut mock, true);
    }
    world.renderer.settings_mut().remove_view(view);
    let next = mirror(&mut world, 1);
    assert_eq!(next, view, "it takes the place");
    for _ in 0..4 {
        assert!(draws(&world.step(&mut mock, true), next));
    }
}

fn a_mirror_draws_once_before_it_rests<B: FrameBuilder>(new: fn() -> World<B>) {
    let mut world = cloudy(new);
    let mut mock = MockBackend::default();
    let view = mirror(&mut world, 1);
    name(&mut world, view, Some(&[]));
    // Frames that only load draw no picture, so they are not the mirror's first.
    world.draws = false;
    for _ in 0..3 {
        assert!(draws(&world.step(&mut mock, true), view));
    }
    world.draws = true;
    assert!(draws(&world.step(&mut mock, false), view));
    assert!(!draws(&world.step(&mut mock, false), view));
}

fn a_mirror_that_rests_takes_a_canvas_of_another_size<B: FrameBuilder>(new: fn() -> World<B>) {
    let mut world = cloudy(new);
    let mut mock = MockBackend::default();
    let view = mirror(&mut world, 1);
    name(&mut world, view, Some(&[POND]));
    for _ in 0..3 {
        world.step(&mut mock, true);
    }
    look(&mut world, 1.2);
    assert!(!draws(&world.step(&mut mock, false), view));
    world.canvas = (512, 512);
    for _ in 0..3 {
        world.step(&mut mock, false);
    }
    assert!(!draws(&world.step(&mut mock, false), view));
    look(&mut world, 0.0);
    assert!(draws(&world.step(&mut mock, false), view));
}
