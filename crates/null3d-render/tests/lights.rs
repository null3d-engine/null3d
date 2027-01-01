//! Light objects reach the frame: the main directional light and the ambient and hemisphere lights
//! become the lighting of each view's uniform block, and the point lights the camera sees fill the light
//! table's visible list, on both frame builders.

mod common;

use std::f32::consts::FRAC_PI_2;

use common::{World, base_sphere};
use null3d_core::handle::Handle;
use null3d_core::lights::{LightTable, color, kind, value};
use null3d_core::scene::{Command, flags};
use null3d_gpu::drawlist::{Op, format, layout, sizes, template};
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::debug_view::DebugView;
use null3d_render::fog::{self, Fog};
use null3d_render::frame::{FrameBuilder, NO_MESH};
use null3d_render::frame_data::FrameUniform;
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::graph::RenderScale;
use null3d_render::light_tables::{FIRST_IMAGE_LAYER, IMAGE_SIZE, LightTables};
use null3d_render::materials::{Shading, feature};
use null3d_render::mirror::Mirror;
use null3d_render::output::{Output, ToneMapping};
use null3d_render::probes;
use null3d_render::view::{View, ViewId, ViewTarget};

/// Adds a light object at `position`, turned `angle` radians about X, in the world's current
/// frame, and its row in `lights`.
fn light<B: FrameBuilder>(
    world: &mut World<B>,
    lights: &mut LightTable,
    light_kind: u32,
    position: [f32; 3],
    angle: f32,
) -> (Handle, u32) {
    let object = world.scene.reserve().unwrap();
    world.scene.set_position(object, position).unwrap();
    let (sin, cos) = (angle / 2.0).sin_cos();
    world
        .scene
        .set_rotation(object, [sin, 0.0, 0.0, cos])
        .unwrap();
    let create = Command::create(object, Handle::NONE, NO_MESH, flags::VISIBLE);
    world.scene.apply_commands(&[create], world.frame).unwrap();
    (object, lights.create(object, light_kind).unwrap())
}

/// Runs the world's current frame with its lights gathered, as the engine runs it.
fn record<B: FrameBuilder>(world: &mut World<B>, lights: &mut LightTable) {
    world.scene.begin_frame(world.frame);
    world.scene.update_transforms(&world.jobs);
    let parity = world.scene.parity();
    let built = if world.pipelines_built == u32::MAX {
        world.frame
    } else {
        world.pipelines_built
    };
    world
        .renderer
        .settings_mut()
        .gather_lights(lights, &world.scene, parity, world.canvas, built);
    world.record(true);
}

/// The camera view's uniform block.
fn camera_uniform<B: FrameBuilder>(world: &World<B>) -> FrameUniform {
    let parity = world.scene.parity();
    let settings = world.renderer.settings();
    let frame = settings
        .view_frame(
            ViewId::CAMERA,
            &world.scene,
            parity,
            world.canvas,
            world.render_scale,
        )
        .unwrap();
    frame.uniform
}

/// The lighting of the camera view's uniform block: the sun's direction and color, and the
/// ambient color.
fn uniform<B: FrameBuilder>(world: &World<B>) -> [[f32; 4]; 3] {
    let u = camera_uniform(world);
    [u.sun_direction, u.sun_color, u.ambient]
}

/// The fog color of the camera view's uniform block.
fn fog_color<B: FrameBuilder>(world: &World<B>) -> [f32; 3] {
    camera_uniform(world).fog.color
}

fn lights_reach_the_frame<B: FrameBuilder>(mut world: World<B>) {
    let mut lights = LightTable::new();
    // Straight down, half as bright as the ambient light is white.
    let (sun, sun_row) = light(
        &mut world,
        &mut lights,
        kind::DIRECTIONAL,
        [0.0; 3],
        -FRAC_PI_2,
    );
    lights.set_value(sun_row, value::INTENSITY, 2.0).unwrap();
    let (_, ambient) = light(&mut world, &mut lights, kind::AMBIENT, [0.0; 3], 0.0);
    lights
        .set_color(ambient, color::MAIN, [0.25, 0.5, 1.0])
        .unwrap();
    // An upright hemisphere light, from an orange sky to a blue ground: half their sum joins the
    // ambient light, and half their difference lies along +Y.
    let (hemisphere, hemisphere_row) =
        light(&mut world, &mut lights, kind::HEMISPHERE, [0.0; 3], 0.0);
    lights
        .set_color(hemisphere_row, color::MAIN, [1.0, 0.5, 0.0])
        .unwrap();
    lights
        .set_color(hemisphere_row, color::GROUND, [0.0, 0.5, 1.0])
        .unwrap();
    // The camera stands at z = 20 and looks down -Z: one light ahead of it, one behind it.
    let (_, ahead) = light(&mut world, &mut lights, kind::POINT, [1.0, 0.0, 0.0], 0.0);
    let (_, behind) = light(&mut world, &mut lights, kind::POINT, [0.0, 0.0, 40.0], 0.0);
    for row in [ahead, behind] {
        lights.set_value(row, value::RANGE, 2.0).unwrap();
    }
    record(&mut world, &mut lights);
    let [direction, sun_color, ambient_color] = uniform(&world);
    assert!(
        direction[0].abs() < 1e-6 && (direction[1] + 1.0).abs() < 1e-6 && direction[2].abs() < 1e-6
    );
    assert_eq!(sun_color, [2.0, 2.0, 2.0, 0.0]);
    assert_eq!(ambient_color, [0.75, 1.0, 1.5, 0.0]);
    let up = [[0.0; 4], [0.5, 0.0, -0.5, 0.0], [0.0; 4]];
    assert_eq!(camera_uniform(&world).hemisphere, up);
    let visible = lights.visible();
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0].light, ahead);
    assert_eq!(visible[0].position, [1.0, 0.0, -20.0]);

    // The exposure scales every light at its source, the fog with them, and a debug view, which
    // draws without the exposure, takes the lights as they are.
    world.frame += 1;
    let settings = world.renderer.settings_mut();
    settings.set_output(Output {
        tone_mapping: ToneMapping::Aces,
        exposure: 0.5,
    });
    let fog = Fog::from_code(
        fog::curve::EXP2,
        [0.5, 0.5, 1.0],
        [0.1, 0.0, 0.0, 0.0, 0.0, 0.0, 8.0, 0.0, 0.0],
    );
    settings.set_fog(fog);
    record(&mut world, &mut lights);
    let [_, sun_color, ambient_color] = uniform(&world);
    assert_eq!(sun_color, [1.0, 1.0, 1.0, 0.0]);
    assert_eq!(ambient_color, [0.375, 0.5, 0.75, 0.0]);
    assert_eq!(
        camera_uniform(&world).hemisphere,
        up.map(|axis| axis.map(|v| v * 0.5))
    );
    assert_eq!(lights.visible()[0].color, [0.5; 3]);
    assert_eq!(fog_color(&world), [0.25, 0.25, 0.5]);
    world.frame += 1;
    world
        .renderer
        .settings_mut()
        .set_debug_view(DebugView::Normals);
    record(&mut world, &mut lights);
    assert_eq!(uniform(&world)[1], [2.0, 2.0, 2.0, 0.0]);
    world.renderer.settings_mut().set_debug_view(DebugView::Lit);

    // A hidden sun and a hidden hemisphere light light nothing in the next frame.
    world.frame += 1;
    let hide = [
        Command::set_visible(sun, false),
        Command::set_visible(hemisphere, false),
    ];
    world.scene.apply_commands(&hide, world.frame).unwrap();
    record(&mut world, &mut lights);
    let [_, sun_color, ambient_color] = uniform(&world);
    assert_eq!(sun_color, [0.0; 4]);
    assert_eq!(ambient_color, [0.125, 0.25, 0.5, 0.0]);
    assert_eq!(camera_uniform(&world).hemisphere, [[0.0; 4]; 3]);
}

#[test]
fn lights_reach_the_frame_on_webgpu() {
    lights_reach_the_frame(World::build(GpuDrivenRenderer::new(
        RendererConfig::default(),
    )));
}

#[test]
fn lights_reach_the_frame_on_webgl2() {
    lights_reach_the_frame(World::build(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    )));
}

/// The directional lights after the main one reach each view's uniform block, with their travel
/// directions and exposed colors, and the count says how many light the frame.
fn fills_reach_the_frame<B: FrameBuilder>(mut world: World<B>) {
    let mut lights = LightTable::new();
    // The main light points straight down, and the others forward, up and tilted.
    let (_, main) = light(
        &mut world,
        &mut lights,
        kind::DIRECTIONAL,
        [0.0; 3],
        -FRAC_PI_2,
    );
    let (_, forward) = light(&mut world, &mut lights, kind::DIRECTIONAL, [0.0; 3], 0.0);
    let (up_object, up) = light(
        &mut world,
        &mut lights,
        kind::DIRECTIONAL,
        [0.0; 3],
        FRAC_PI_2,
    );
    let (_, tilted) = light(
        &mut world,
        &mut lights,
        kind::DIRECTIONAL,
        [0.0; 3],
        FRAC_PI_2 / 2.0,
    );
    lights.set_value(main, value::INTENSITY, 2.0).unwrap();
    lights
        .set_color(forward, color::MAIN, [0.2, 0.4, 0.6])
        .unwrap();
    lights.set_color(up, color::MAIN, [1.0, 0.5, 0.25]).unwrap();
    lights
        .set_color(tilted, color::MAIN, [0.5, 1.0, 0.5])
        .unwrap();
    record(&mut world, &mut lights);

    let u = camera_uniform(&world);
    // Asserts that a direction matches the one a rotation gives, to within rounding.
    fn close(got: [f32; 4], want: [f32; 4]) {
        for k in 0..3 {
            assert!((got[k] - want[k]).abs() < 1e-5, "{got:?} is not {want:?}");
        }
    }
    close(u.sun_direction, [0.0, -1.0, 0.0, 0.0]);
    assert_eq!(u.sun_color, [2.0, 2.0, 2.0, 3.0]);
    close(u.fill_direction[0], [0.0, 0.0, -1.0, 0.0]);
    close(u.fill_direction[1], [0.0, 1.0, 0.0, 0.0]);
    let root = std::f32::consts::FRAC_1_SQRT_2;
    close(u.fill_direction[2], [0.0, root, -root, 0.0]);
    assert_eq!(u.fill_color[0], [0.2, 0.4, 0.6, 0.0]);
    assert_eq!(u.fill_color[1], [1.0, 0.5, 0.25, 0.0]);
    assert_eq!(u.fill_color[2], [0.5, 1.0, 0.5, 0.0]);

    // A fifth directional light gives no light, and a hidden fill leaves its slot dark.
    let (_, fifth) = light(&mut world, &mut lights, kind::DIRECTIONAL, [0.0; 3], 0.0);
    lights
        .set_color(fifth, color::MAIN, [0.9, 0.9, 0.9])
        .unwrap();
    record(&mut world, &mut lights);
    assert_eq!(camera_uniform(&world).sun_color[3], 3.0);

    // A hidden fill gives its slot to the light created after it.
    world.frame += 1;
    let hide = Command::set_visible(up_object, false);
    world.scene.apply_commands(&[hide], world.frame).unwrap();
    record(&mut world, &mut lights);
    let u = camera_uniform(&world);
    assert_eq!(u.sun_color[3], 3.0);
    assert_eq!(u.fill_color[1], [0.5, 1.0, 0.5, 0.0]);
    assert_eq!(u.fill_color[2], [0.9, 0.9, 0.9, 0.0]);
}

#[test]
fn fills_reach_the_frame_on_webgpu() {
    fills_reach_the_frame(World::build(GpuDrivenRenderer::new(
        RendererConfig::default(),
    )));
}

#[test]
fn fills_reach_the_frame_on_webgl2() {
    fills_reach_the_frame(World::build(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    )));
}

/// The frame reports the cascades of the main directional light's shadows, which the quality
/// governor lightens, and 0 once the light casts none.
#[test]
fn the_sun_reports_its_shadow_cascades() {
    let mut world = World::new();
    let mut lights = LightTable::new();
    record(&mut world, &mut lights);
    assert_eq!(world.renderer.settings().sun_shadow_cascades(), 0);
    let (sun, row) = light(
        &mut world,
        &mut lights,
        kind::DIRECTIONAL,
        [0.0; 3],
        -FRAC_PI_2,
    );
    lights.set_value(row, value::SHADOW_CASCADES, 3.0).unwrap();
    world.frame += 1;
    let casts = Command::set_flags(sun, flags::CAST_SHADOWS, flags::CAST_SHADOWS);
    world.scene.apply_commands(&[casts], world.frame).unwrap();
    record(&mut world, &mut lights);
    assert_eq!(world.renderer.settings().sun_shadow_cascades(), 3);
    world.frame += 1;
    let stops = Command::set_flags(sun, flags::CAST_SHADOWS, 0);
    world.scene.apply_commands(&[stops], world.frame).unwrap();
    record(&mut world, &mut lights);
    assert_eq!(world.renderer.settings().sun_shadow_cascades(), 0);
}

/// The clock, the camera's place in the world and the target's size reach each view's uniform
/// block, for the built-in values of custom materials. The target's size is the render size, so
/// it shrinks with the render scale while the projection keeps the canvas's shape.
#[test]
fn the_clock_the_camera_and_the_target_reach_the_frame() {
    let mut world = World::new();
    world.renderer.settings_mut().set_clock(1.5, 0.25, 90);
    world.record(true);
    let parity = world.scene.parity();
    let frame = |scale| {
        world
            .renderer
            .settings()
            .view_frame(ViewId::CAMERA, &world.scene, parity, world.canvas, scale)
            .unwrap()
            .uniform
    };
    let u = frame(RenderScale::FULL);
    assert_eq!(u.clock, [1.5, 0.25, f32::from_bits(90), 0.0]);
    assert_eq!(u.camera_world, [0.0, 0.0, 20.0, 0.0]);
    assert_eq!(u.target_size, [640.0, 360.0, 1.0 / 640.0, 1.0 / 360.0]);
    let half = frame(RenderScale::from_thousandths(500));
    assert_eq!(half.target_size, [320.0, 180.0, 1.0 / 320.0, 1.0 / 180.0]);
    assert_eq!(half.view_proj, u.view_proj);
}

/// A view that draws into a target of its own turns a custom material's pixel rows by that target's
/// height, which is the size the target is made at. The camera's target keeps the canvas's height at
/// every scale, and another view's target is the size its pass draws at.
#[test]
fn a_views_own_target_height_reaches_the_frame() {
    let mut world = World::new();
    let mirror = Mirror::new([0.0, 0.0, 1.0], [0.0; 3]).unwrap();
    let view = View::mirror(mirror, None, None).with_target(ViewTarget {
        whole: true,
        halvings: 1,
        ..ViewTarget::default()
    });
    let reflection = world
        .renderer
        .settings_mut()
        .add_view(view)
        .expect("the world has room for a second view");
    // The mirror reads the camera's place from the scene's world matrices, which the frame's own
    // update fills.
    world.scene.begin_frame(world.frame);
    world.scene.update_transforms(&world.jobs);
    let parity = world.scene.parity();
    let height = |view, scale| {
        world
            .renderer
            .settings()
            .view_frame(view, &world.scene, parity, world.canvas, scale)
            .expect("the view draws the scene")
            .uniform
            .occlusion[1]
    };
    // The canvas is 640 by 360. The mirror's target halves the render size once, so it is 320 by
    // 180 at the whole scale and 160 by 90 at half of it. The camera's target keeps the canvas's
    // height at both scales.
    assert_eq!(height(reflection, RenderScale::FULL), 180.0);
    let half_reflection = height(reflection, RenderScale::from_thousandths(500));
    assert_eq!(half_reflection, 90.0);
    // A custom material turns a fragment's row by this height: the last row of the mirror's target
    // turns to 0.5, where it turned to -89.5 while the height was 0.
    assert!(
        half_reflection - 89.5 > 0.0,
        "a reflection's rows must not turn negative"
    );
    assert_eq!(
        height(ViewId::CAMERA, RenderScale::from_thousandths(500)),
        360.0
    );
}

/// A frame that finds the area lights' tables lists a rectangle light, when no pipeline of the
/// device has been built yet: such a frame waits for every pipeline its own list creates, so the
/// renderer's area shading is on for it however early in the frame its light list is made. Hold
/// mode draws just such a frame, because the thread that draws waits for the one frame the sketch
/// publishes, so a held frame of a rectangle or tube light scene shades with its area lights.
fn a_frame_that_finds_the_area_tables_lists_its_area_light<B: FrameBuilder>(mut world: World<B>) {
    let mut lights = LightTable::new();
    let (_, rect) = light(&mut world, &mut lights, kind::RECT, [0.0, 3.0, 0.0], 0.0);
    for (which, number) in [
        (value::RANGE, 20.0),
        (value::WIDTH, 4.0),
        (value::HEIGHT, 2.0),
        (value::INTENSITY, 3.0),
    ] {
        lights.set_value(rect, which, number).unwrap();
    }
    // The camera stands at z = 20 and looks down -Z, so the light above the origin is in view. No
    // frame has drawn on this device, as in hold mode, where the thread that draws waits for the
    // frame that the sketch publishes.
    world.pipelines_built = 0;

    // Before the tables arrive the light stays out of the list, whatever the device has drawn.
    record(&mut world, &mut lights);
    assert!(lights.visible().is_empty());

    // The frame that finds them shades with them. It draws them with its builds that hold their
    // code, because it waits for its own pipelines.
    let tables = world.renderer.settings_mut().light_tables_mut();
    assert!(tables.area_texels_mut().is_some());
    tables.finish_area();
    world.frame += 1;
    record(&mut world, &mut lights);
    let visible = lights.visible();
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0].kind, kind::RECT);
    assert_eq!(visible[0].position, [0.0, 3.0, -20.0]);
    assert_eq!(visible[0].range, 20.0);
}

#[test]
fn a_frame_that_finds_the_area_tables_lists_its_area_light_on_webgpu() {
    a_frame_that_finds_the_area_tables_lists_its_area_light(World::build(GpuDrivenRenderer::new(
        RendererConfig::default(),
    )));
}

#[test]
fn a_frame_that_finds_the_area_tables_lists_its_area_light_on_webgl2() {
    a_frame_that_finds_the_area_tables_lists_its_area_light(World::build(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    )));
}

/// The light data texture that WebGL2 reads holds each light's record as five texels of four
/// values: the last vector carries the up axis and the map layer that a spot light's map needs.
#[test]
fn the_webgl2_light_texture_holds_five_texels_for_each_light() {
    let mut world = World::build(CpuCulledRenderer::new(CpuCulledConfig::default()));
    world.add_spot([0.0, 3.0, -2.0], 8.0);
    // The first frame lists the light, and the frame after it writes the records: the texture
    // moves on only once the light grid has listed what the shaders read.
    world.record(true);
    let lit = world
        .lights
        .first()
        .copied()
        .expect("one spot light is visible");
    world
        .light_table
        .as_mut()
        .unwrap()
        .set_value(lit.light, value::IMAGE, 6.0)
        .unwrap();
    world.frame += 1;
    world.record(true);
    let commands = world.commands();
    let writes = operands(&commands, Op::WriteTexture);
    let records: Vec<Vec<u32>> = writes
        .iter()
        .filter(|o| {
            o[3] == 0 && o[5] == sizes::LIGHT_RECORD_TEXELS && o[9] == sizes::LIGHT_RECORD_BYTES
        })
        .cloned()
        .collect();
    assert_eq!(
        records.len(),
        1,
        "one light record of {} texels and {} bytes, among {writes:?}",
        sizes::LIGHT_RECORD_TEXELS,
        sizes::LIGHT_RECORD_BYTES
    );
}

/// The operands of each command of `op`.
fn operands(commands: &[(Op, Vec<u32>)], op: Op) -> Vec<Vec<u32>> {
    commands
        .iter()
        .filter(|(o, _)| *o == op)
        .map(|(_, operands)| operands.clone())
        .collect()
}

/// The shared array of the light tables and the probes' maps that a frame makes, with `layers`.
fn shared_array(commands: &[(Op, Vec<u32>)], layers: u32) -> u32 {
    let found: Vec<u32> = operands(commands, Op::CreateTexture)
        .into_iter()
        .filter(|o| o[3] == layers && o[4] == format::RGBA16_FLOAT)
        .map(|o| o[0])
        .collect();
    let [array] = found[..] else {
        panic!("one RGBA16F array of {layers} layers, not {found:?}");
    };
    array
}

/// The array that each group of `layout` binds.
fn bound_array_of(commands: &[(Op, Vec<u32>)], group_layout: u32) -> Vec<u32> {
    operands(commands, Op::CreateBindGroup)
        .into_iter()
        .filter(|o| o[1] == group_layout)
        .map(|o| {
            o[3..]
                .chunks(5)
                .find(|entry| entry[0] == probes::ARRAY_BINDING)
                .map_or_else(
                    || panic!("a frame group binds the shared array"),
                    |entry| entry[2],
                )
        })
        .collect()
}

/// The array that each camera view's frame group binds.
fn bound_arrays(commands: &[(Op, Vec<u32>)]) -> Vec<u32> {
    bound_array_of(commands, layout::FRAME)
}

/// The array that the camera's moment layer frame group binds.
fn bound_moment_arrays(commands: &[(Op, Vec<u32>)]) -> Vec<u32> {
    bound_array_of(commands, layout::MOMENT_FRAME)
}

/// Records a frame and returns its commands, without replaying them on the mock. The frame that
/// makes the array again copies the old layers and writes a light's image in one submit, which the
/// mock's write-after-use rule rejects although the copy and the image take different layers.
fn record_commands<B: FrameBuilder>(
    world: &mut World<B>,
    structure_changed: bool,
) -> Vec<(Op, Vec<u32>)> {
    world.record(structure_changed);
    let commands = world.commands();
    world.frame += 1;
    commands
}

/// A light's first image makes the shared array again: the frame that makes it binds it in every
/// camera view's frame group, and only the frame after that destroys the old array.
fn a_light_image_makes_the_array_again_and_the_frame_groups_bind_it<B: FrameBuilder>(
    mut world: World<B>,
) {
    // A blended surface draws in the moment layer, whose frame group carries the same array.
    world.add_object_with(&base_sphere(0.5, [8, 8]), Shading::Lit, feature::BLEND);
    world.renderer.settings_mut().set_moment_transparency(true);
    let first = record_commands(&mut world, true);
    let old = shared_array(&first, FIRST_IMAGE_LAYER);
    assert!(
        bound_moment_arrays(&first)
            .iter()
            .all(|&array| array == old),
        "the moment frame group binds the old array first"
    );

    // One image gives the array room for four, and the mip levels that the images need.
    let probe_layers = world.renderer.settings().probes().probe_layers();
    let tables = world.renderer.settings_mut().light_tables_mut();
    assert!(tables.image_texels_mut(1, IMAGE_SIZE).is_some());
    assert_eq!(
        tables.finish_image(1, probe_layers),
        Some((FIRST_IMAGE_LAYER + 1) as f32)
    );
    let second = record_commands(&mut world, false);
    let new = shared_array(&second, FIRST_IMAGE_LAYER + 4);
    assert_ne!(old, new, "the image makes the array again");
    let bound = bound_arrays(&second);
    assert!(!bound.is_empty(), "the camera views bind the array again");
    assert!(
        bound.iter().all(|&array| array == new),
        "every frame group binds the new array, not {old}: {bound:?}"
    );
    let moment = bound_moment_arrays(&second);
    assert!(
        !moment.is_empty(),
        "the moment frame group binds the array again"
    );
    assert!(
        moment.iter().all(|&array| array == new),
        "the moment frame group binds the new array, not {old}: {moment:?}"
    );

    // The old array goes only after the frame that bound the new one drew.
    let third = record_commands(&mut world, false);
    assert!(
        operands(&third, Op::DestroyTexture).contains(&vec![old]),
        "the old array goes"
    );
    assert!(
        bound_arrays(&third).iter().all(|&array| array != old),
        "no frame group binds the old array"
    );
    assert!(
        bound_moment_arrays(&third)
            .iter()
            .all(|&array| array != old),
        "no moment frame group binds the old array"
    );
}

#[test]
fn a_light_image_makes_the_array_again_and_the_frame_groups_bind_it_on_webgpu() {
    a_light_image_makes_the_array_again_and_the_frame_groups_bind_it(World::build(
        GpuDrivenRenderer::new(RendererConfig::default()),
    ));
}

#[test]
fn a_light_image_makes_the_array_again_and_the_frame_groups_bind_it_on_webgl2() {
    a_light_image_makes_the_array_again_and_the_frame_groups_bind_it(World::build(
        CpuCulledRenderer::new(CpuCulledConfig::default()),
    ));
}

#[test]
fn a_finished_pixel_image_shows_after_a_gpu_reset() {
    let mut tables = LightTables::default();
    // The sketch has the place but is still writing, so the light keeps its color.
    tables.image_texels_mut(6, IMAGE_SIZE).unwrap();
    assert_eq!(tables.image_records(0).collect::<Vec<_>>(), vec![(6, 0.0)]);
    let record = tables.finish_image(6, 0).unwrap();
    assert_eq!(
        tables.image_records(0).collect::<Vec<_>>(),
        vec![(6, record)]
    );
    // A held frame starts as after a GPU loss, which clears the flag that the array holds the
    // texels. A finished picture from pixels still shows, because the frame that names it uploads
    // it again before it draws.
    tables.reset_gpu();
    assert_eq!(
        tables.image_records(0).collect::<Vec<_>>(),
        vec![(6, record)]
    );
}

/// The compute pipelines of the light clustering pass and of its depth reduction.
const CLUSTER_TEMPLATES: [u32; 4] = [
    template::LIGHT_FIT,
    template::LIGHT_COUNT,
    template::LIGHT_PLACE,
    template::LIGHT_WRITE,
];
const DEPTH_TEMPLATES: [u32; 4] = [
    template::LIGHT_DEPTH_CLEAR,
    template::LIGHT_DEPTH_CLEAR_MS,
    template::LIGHT_DEPTH,
    template::LIGHT_DEPTH_MS,
];

/// The templates of the compute pipelines that a frame's list creates.
fn compute_templates(commands: &[(Op, Vec<u32>)]) -> Vec<u32> {
    operands(commands, Op::CreateComputePipeline)
        .into_iter()
        .map(|o| o[1])
        .collect()
}

/// A first frame whose scene holds no point, spot or area light dispatches no light clustering, so
/// it creates none of its pipelines and never waits for them. They come in the first frame after
/// the thread that draws has drawn one, so a light that comes later finds them built.
#[test]
fn a_first_frame_without_local_lights_leaves_the_clustering_pipelines_behind_it() {
    let mut world = World::new();
    world.add_sun(1);
    world.pipelines_built = 0;
    let first = compute_templates(&record_commands(&mut world, true));
    assert!(first.contains(&template::CULL), "{first:?}");
    for template in CLUSTER_TEMPLATES.iter().chain(&DEPTH_TEMPLATES) {
        assert!(!first.contains(template), "{template} in {first:?}");
    }
    // The thread that draws has not drawn yet: the next frame waits as the first does.
    let waiting = compute_templates(&record_commands(&mut world, false));
    assert!(waiting.is_empty(), "{waiting:?}");
    world.pipelines_built = 1;
    let behind = compute_templates(&record_commands(&mut world, false));
    for template in CLUSTER_TEMPLATES.iter().chain(&DEPTH_TEMPLATES) {
        assert!(behind.contains(template), "{template} in {behind:?}");
    }
    // A point light that comes later creates no pipeline: its frame finds them made.
    world.add_point([0.0, 2.0, 0.0], 10.0);
    world.pipelines_built = 3;
    let later = compute_templates(&record_commands(&mut world, true));
    assert!(
        later
            .iter()
            .all(|t| !CLUSTER_TEMPLATES.contains(t) && !DEPTH_TEMPLATES.contains(t)),
        "{later:?}"
    );
}

/// A first frame with a point light creates the clustering pipelines, and those of the depth
/// reduction only while the GPU fits the clusters' slices to the measured depth.
#[test]
fn a_first_frame_with_a_point_light_creates_what_it_dispatches() {
    for fit in [false, true] {
        let mut world = World::new();
        world.renderer.settings_mut().set_light_fit(fit);
        world.add_point([0.0, 2.0, 0.0], 10.0);
        world.pipelines_built = 0;
        let first = compute_templates(&record_commands(&mut world, true));
        for template in CLUSTER_TEMPLATES {
            assert!(
                first.contains(&template),
                "fit {fit}: {template} in {first:?}"
            );
        }
        for template in DEPTH_TEMPLATES {
            assert_eq!(
                first.contains(&template),
                fit,
                "fit {fit}: {template} in {first:?}"
            );
        }
    }
}
