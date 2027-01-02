//! Overlays on both frame builders: the objects on an overlay's layers leave the scene and draw in
//! one pass that joins the render pass of the final pass, in the order of their render order, and a
//! change of them keeps a still view's accumulation. Checked by replaying each frame's list on the
//! mock backend, so every frame's commands find the objects they use.

mod common;

use std::collections::HashMap;

use common::{World, base_box, count, grid, map_desc};
use null3d_core::handle::Handle;
use null3d_core::scene::{Command, flags};
use null3d_gpu::caps::Capabilities;
use null3d_gpu::drawlist::{NO_TARGET, Op, format, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::background::{Background, BackgroundSource};
use null3d_render::camera::{Lens, Orthographic};
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::{CanvasOutput, FrameBuilder};
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::materials::{MapSlot, Shading, feature};
use null3d_render::output::{Antialias, SceneColor};
use null3d_render::overlay::OverlayCamera;
use null3d_render::still::MAX_SAMPLES;

/// The canvas, as a render pass names its target.
const CANVAS_TARGET: u32 = 0;
/// The layer of the menu.
const MENU: u32 = 1 << 8;
/// The templates that draw on overlays.
const OVERLAY_TEMPLATES: std::ops::RangeInclusive<u32> =
    template::OVERLAY_UNLIT..=template::OVERLAY_SPRITE_MAP;

/// The world drawn by each frame builder, into targets of `color` in the `antialias` mode.
fn worlds(
    color: u32,
    antialias: Antialias,
) -> (World<GpuDrivenRenderer>, World<CpuCulledRenderer>) {
    let canvas = CanvasOutput {
        scene_color: SceneColor::from_format(color),
        antialias,
        transparent: false,
    };
    let webgpu = World::build_still(GpuDrivenRenderer::new(RendererConfig {
        canvas,
        ..RendererConfig::default()
    }));
    let webgl2 = World::build_still(CpuCulledRenderer::new(CpuCulledConfig {
        canvas,
        multi_draw: true,
        ..CpuCulledConfig::default()
    }));
    (webgpu, webgl2)
}

/// Runs `check` on both frame builders, with each way that a frame ends.
macro_rules! on_both {
    ($color:expr, $antialias:expr, $check:expr) => {{
        let (mut webgpu, mut webgl2) = worlds($color, $antialias);
        $check(&mut webgpu);
        $check(&mut webgl2);
    }};
}

fn device() -> MockBackend {
    MockBackend::with_capabilities(Capabilities::MSAA_FLOAT16)
}

/// Makes an overlay of the menu's layer, as the engine's call does.
fn create_overlay<B: FrameBuilder>(world: &mut World<B>) -> u32 {
    let overlays = world.renderer.settings_mut().overlays_mut();
    let place = overlays.create(MENU, OverlayCamera::CssPixels).unwrap();
    world.scene.set_overlay_layers(MENU);
    world.batches.set_overlay_layers(MENU);
    place
}

/// Adds an unlit quad to the menu, with a mesh of `triangles` of its own, which tells its draw apart.
fn add_to_menu<B: FrameBuilder>(world: &mut World<B>, blended: bool, order: f32) -> Handle {
    let features = if blended { feature::BLEND } else { 0 };
    let object = world.add_object_at(&base_box(), Shading::Unlit, features, [10.0, -10.0, 0.0]);
    let commands = [
        Command::set_layers(object, MENU),
        Command::set_render_order(object, order),
    ];
    world.scene.apply_commands(&commands, world.frame).unwrap();
    object
}

/// Steps frames and remembers each pipeline's template, which the list names once.
struct Watch {
    device: MockBackend,
    templates: HashMap<u32, u32>,
}

/// What one frame drew on the canvas and off it.
#[derive(Debug, Default, PartialEq)]
struct Frame {
    passes: usize,
    /// The render passes that write the canvas.
    canvas_passes: usize,
    /// The templates of the draws in those passes, in order.
    on_canvas: Vec<u32>,
    /// The draws of overlay templates anywhere else.
    off_canvas: usize,
}

impl Watch {
    fn new() -> Watch {
        Watch {
            device: device(),
            templates: HashMap::new(),
        }
    }

    fn step<B: FrameBuilder>(&mut self, world: &mut World<B>, rebuilt: bool) -> Frame {
        let commands = world.step(&mut self.device, rebuilt);
        let mut frame = Frame {
            passes: count(&commands, Op::BeginRenderPass),
            ..Frame::default()
        };
        let (mut on_canvas, mut pipeline) = (false, 0);
        for (op, o) in &commands {
            match op {
                Op::CreateRenderPipeline => {
                    self.templates.insert(o[0], o[1]);
                }
                Op::BeginRenderPass => {
                    on_canvas =
                        o[0] == CANVAS_TARGET || (o[1] == CANVAS_TARGET && o[0] != NO_TARGET);
                    frame.canvas_passes += usize::from(on_canvas);
                }
                Op::SetPipeline => pipeline = o[0],
                Op::Draw | Op::DrawIndexed | Op::DrawIndexedIndirect | Op::MultiDrawIndexed => {
                    let template = self.templates.get(&pipeline).copied().unwrap_or(0);
                    if on_canvas {
                        frame.on_canvas.push(template);
                    } else if OVERLAY_TEMPLATES.contains(&template) {
                        frame.off_canvas += 1;
                    }
                }
                _ => {}
            }
        }
        frame
    }
}

/// The ends of a frame: the final pass after HDR color or 8-bit color, and the 8-bit resolve.
const WITH_FINAL_PASS: [(u32, Antialias); 3] = [
    (format::RGBA16_FLOAT, Antialias::None),
    (format::RGBA16_FLOAT, Antialias::Msaa),
    (format::CANVAS, Antialias::Fxaa),
];

#[test]
fn an_overlay_joins_the_render_pass_of_the_final_pass() {
    fn check<B: FrameBuilder>(world: &mut World<B>, color: u32, antialias: Antialias) {
        let mut watch = Watch::new();
        watch.step(world, true);
        let before = watch.step(world, false);
        create_overlay(world);
        add_to_menu(world, false, 0.0);
        watch.step(world, true);
        let with = watch.step(world, false);
        let name = format!("{color} {antialias:?}");
        assert_eq!(with.passes, before.passes, "{name}: no pass of its own");
        assert_eq!(with.canvas_passes, before.canvas_passes, "{name}");
        assert_eq!(with.on_canvas.len(), before.on_canvas.len() + 1, "{name}");
        assert_eq!(
            with.on_canvas.last(),
            Some(&template::OVERLAY_UNLIT),
            "{name}: it draws last"
        );
        assert_eq!(with.off_canvas, 0, "{name}: the scene draws none of it");
    }
    for (color, antialias) in WITH_FINAL_PASS {
        on_both!(color, antialias, |world: &mut _| check(
            world, color, antialias
        ));
    }
}

#[test]
fn a_frame_that_ends_with_a_resolve_draws_its_overlays_in_one_pass_more() {
    fn check<B: FrameBuilder>(world: &mut World<B>) {
        let mut watch = Watch::new();
        watch.step(world, true);
        let before = watch.step(world, false);
        create_overlay(world);
        add_to_menu(world, false, 0.0);
        watch.step(world, true);
        let with = watch.step(world, false);
        assert_eq!(with.passes, before.passes + 1);
        assert_eq!(with.on_canvas.last(), Some(&template::OVERLAY_UNLIT));
        assert_eq!(with.off_canvas, 0);
    }
    on_both!(format::CANVAS, Antialias::Msaa, check);
}

#[test]
fn a_hidden_overlay_and_an_empty_one_add_nothing_and_keep_their_objects_out_of_the_scene() {
    fn check<B: FrameBuilder>(world: &mut World<B>) {
        let mut watch = Watch::new();
        watch.step(world, true);
        let before = watch.step(world, false);
        let place = create_overlay(world);
        watch.step(world, true);
        assert_eq!(
            watch.step(world, false),
            before,
            "an overlay with no object"
        );
        add_to_menu(world, false, 0.0);
        watch.step(world, true);
        watch.step(world, false);
        let overlays = world.renderer.settings_mut().overlays_mut();
        overlays
            .change(place, |overlay| overlay.enabled = false)
            .unwrap();
        watch.step(world, false);
        assert_eq!(watch.step(world, false), before, "a hidden overlay");
    }
    on_both!(format::RGBA16_FLOAT, Antialias::None, check);
}

/// Steps the world with its clock until the view rests, and fails when it does not.
fn rest<B: FrameBuilder>(world: &mut World<B>, device: &mut MockBackend) {
    for _ in 0..MAX_SAMPLES + 16 {
        still_step(world, device, false);
        if world.renderer.still().rests() {
            return;
        }
    }
    panic!("the view did not rest");
}

fn still_step<B: FrameBuilder>(world: &mut World<B>, device: &mut MockBackend, rebuilt: bool) {
    let time = world.frame as f32 / 60.0;
    let frame = world.frame;
    world
        .renderer
        .settings_mut()
        .set_clock(time, 1.0 / 60.0, frame);
    world.step(device, rebuilt);
}

#[test]
fn a_change_of_an_overlay_alone_keeps_the_still_views_accumulation() {
    fn check<B: FrameBuilder>(world: &mut World<B>) {
        let mut device = device();
        world.renderer.settings_mut().set_still_enabled(true);
        let place = create_overlay(world);
        let menu = add_to_menu(world, true, 0.0);
        still_step(world, &mut device, true);
        rest(world, &mut device);
        let samples = world.renderer.still().samples();

        world.scene.set_position(menu, [30.0, -40.0, 0.0]).unwrap();
        still_step(world, &mut device, false);
        assert!(world.renderer.overlays_changed(), "the moved quad draws");
        let after = world.renderer.still().samples();
        assert!(
            after >= samples,
            "the count goes on: {samples} then {after}"
        );

        // Each parity holds its own copy of the quad's place, so a second frame may still upload.
        for _ in 0..3 {
            still_step(world, &mut device, false);
        }
        assert!(!world.renderer.overlays_changed(), "then nothing changes");
        assert!(world.renderer.still().rests());

        let overlays = world.renderer.settings_mut().overlays_mut();
        overlays
            .change(place, |overlay| overlay.enabled = false)
            .unwrap();
        still_step(world, &mut device, false);
        assert!(world.renderer.overlays_changed(), "a hidden overlay leaves");
        assert!(world.renderer.still().samples() >= after);

        // The scene's own change starts again.
        let object = world.objects[0];
        world.scene.set_position(object, [0.0, 3.0, 0.0]).unwrap();
        still_step(world, &mut device, false);
        assert_eq!(world.renderer.still().samples(), 0);
    }
    on_both!(format::RGBA16_FLOAT, Antialias::None, check);
}

#[test]
fn a_moving_group_and_a_moving_camera_of_an_overlay_keep_the_accumulation() {
    fn check<B: FrameBuilder>(world: &mut World<B>) {
        let mut device = device();
        world.renderer.settings_mut().set_still_enabled(true);
        // Both stay on the scene's layer, as the sketch makes them.
        let [group, camera] = [(); 2].map(|_| world.scene.reserve().unwrap());
        let create = |object| Command::create(object, Handle::NONE, 0, flags::VISIBLE);
        let commands = [create(group), create(camera)];
        world.scene.apply_commands(&commands, world.frame).unwrap();
        let place = create_overlay(world);
        let menu = add_to_menu(world, true, 0.0);
        let under = Command::set_parent(menu, group);
        world.scene.apply_commands(&[under], world.frame).unwrap();
        still_step(world, &mut device, true);
        rest(world, &mut device);
        let mut expect = |world: &mut World<B>, what: &str| {
            let samples = world.renderer.still().samples();
            still_step(world, &mut device, false);
            assert!(world.renderer.overlays_changed(), "{what} shows at once");
            for _ in 0..3 {
                still_step(world, &mut device, false);
            }
            assert!(!world.renderer.overlays_changed(), "{what}, then nothing");
            let after = world.renderer.still().samples();
            assert!(after >= samples, "{what}: {samples} samples, then {after}");
        };
        world.scene.set_position(group, [5.0, -9.0, 0.0]).unwrap();
        expect(world, "a group of the overlay's objects");

        let lens = Lens::Orthographic(Orthographic {
            height: 200.0,
            width: None,
            center: [0.0; 2],
            near: -10.0,
            far: 10.0,
            shift: [0.0; 2],
        });
        let overlays = world.renderer.settings_mut().overlays_mut();
        overlays
            .change(place, |overlay| {
                overlay.camera = OverlayCamera::Object(camera, lens);
            })
            .unwrap();
        expect(world, "a camera of the sketch's own");
        world.scene.set_position(camera, [3.0, 4.0, 0.0]).unwrap();
        expect(world, "a move of that camera");
    }
    on_both!(format::RGBA16_FLOAT, Antialias::None, check);
}

#[test]
fn a_still_view_whose_scale_can_drop_draws_its_overlays_in_the_same_render_pass() {
    fn check<B: FrameBuilder>(world: &mut World<B>, antialias: Antialias) {
        let mut watch = Watch::new();
        let settings = world.renderer.settings_mut();
        settings.set_still_enabled(true);
        settings.set_render_scaling(true);
        create_overlay(world);
        add_to_menu(world, false, 0.0);
        watch.step(world, true);
        rest(world, &mut watch.device);
        let object = world.objects[0];
        world.scene.set_position(object, [0.0, 3.0, 0.0]).unwrap();
        for _ in 0..8 {
            let frame = watch.step(world, false);
            assert_eq!(frame.canvas_passes, 1, "{antialias:?}: {frame:?}");
            assert_eq!(frame.on_canvas.last(), Some(&template::OVERLAY_UNLIT));
        }
        assert!(world.renderer.still().samples() > 0, "the view accumulates");
    }
    for antialias in [Antialias::None, Antialias::Msaa] {
        on_both!(format::RGBA16_FLOAT, antialias, |world: &mut _| check(
            world, antialias
        ));
    }
}

#[test]
fn a_texture_that_the_background_shows_too_is_not_the_overlays_alone() {
    fn check<B: FrameBuilder>(world: &mut World<B>) {
        const SIZE: u32 = 16;
        let mut device = device();
        world.renderer.settings_mut().set_still_enabled(true);
        create_overlay(world);
        let menu = add_to_menu(world, false, 0.0);
        let settings = world.renderer.settings_mut();
        let texture = settings.textures_mut().create(map_desc(SIZE)).unwrap();
        let material = (settings.materials_mut())
            .create(Shading::UnlitMap, 0, [1.0; 4])
            .unwrap();
        (settings.materials_mut())
            .set_map(material, MapSlot::BaseColor, texture, false)
            .unwrap();
        // The engine counts each object that takes a material.
        let materials = settings.materials_mut();
        materials.move_user(None, Some(material)).unwrap();
        let mapped = Command::set_material(menu, material + 1);
        world.scene.apply_commands(&[mapped], world.frame).unwrap();
        // Gives the texture new texels, and returns the samples of the resting view after them.
        let mut image = 0;
        let mut refresh = |world: &mut World<B>, rebuilt: bool| {
            still_step(world, &mut device, rebuilt);
            rest(world, &mut device);
            let textures = world.renderer.settings_mut().textures_mut();
            textures.set_image(texture, SIZE, SIZE, 0).unwrap();
            image += 1;
            world.arrive(&mut device, image, SIZE);
            still_step(world, &mut device, false);
            world.renderer.still().samples()
        };
        refresh(world, true);
        assert!(refresh(world, false) > 0, "the overlay alone shows it");
        let background = Background {
            source: BackgroundSource::Texture(texture),
            intensity: 1.0,
            blur: 0.0,
            rotation: [0.0; 3],
            sun_visibility: 1.0,
        };
        let settings = world.renderer.settings_mut();
        settings.set_background_source(Some(background));
        assert_eq!(refresh(world, false), 0, "the scene shows it too");
    }
    on_both!(format::RGBA16_FLOAT, Antialias::None, check);
}

/// The count of indices of each draw in the last pass, in order, without the final pass's own.
fn overlay_counts(commands: &[(Op, Vec<u32>)]) -> Vec<u32> {
    let last = commands
        .iter()
        .rposition(|(op, _)| *op == Op::BeginRenderPass);
    commands[last.unwrap()..]
        .iter()
        .filter_map(|(op, o)| match op {
            Op::DrawIndexed => Some(o[0]),
            _ => None,
        })
        .collect()
}

#[test]
fn objects_draw_in_the_order_that_the_sketch_sets() {
    /// Each quad has a mesh with its own count of indices, which tells the draws apart.
    fn check<B: FrameBuilder>(world: &mut World<B>) {
        let mut device = device();
        create_overlay(world);
        let mut orders = Vec::new();
        for (size, order) in [(2, 3.0), (3, -1.0), (4, 1.0)] {
            let object = world.add_object_at(
                &grid(size, 1),
                Shading::Unlit,
                feature::BLEND,
                [10.0, -10.0, 0.0],
            );
            let commands = [
                Command::set_layers(object, MENU),
                Command::set_render_order(object, order),
            ];
            world.scene.apply_commands(&commands, world.frame).unwrap();
            orders.push((object, order));
        }
        world.step(&mut device, true);
        let commands = world.step(&mut device, false);
        assert_eq!(overlay_counts(&commands), vec![18, 24, 12]);

        let first = Command::set_render_order(orders[0].0, -5.0);
        world.scene.apply_commands(&[first], world.frame).unwrap();
        let commands = world.step(&mut device, false);
        assert_eq!(overlay_counts(&commands), vec![12, 18, 24]);
    }
    let (mut webgpu, _) = worlds(format::RGBA16_FLOAT, Antialias::None);
    check(&mut webgpu);
    // One call for each draw, whose count of indices the list holds.
    let config = CpuCulledConfig {
        multi_draw: false,
        ..CpuCulledConfig::default()
    };
    check(&mut World::build_still(CpuCulledRenderer::new(config)));
}

#[test]
fn a_batch_on_an_overlay_shows_each_change_of_its_rows_and_rests_between_them() {
    fn check<B: FrameBuilder>(world: &mut World<B>) {
        let mut device = device();
        world.renderer.settings_mut().set_still_enabled(true);
        create_overlay(world);
        let settings = world.renderer.settings_mut();
        let mesh = settings.meshes_mut().add(&base_box()).unwrap() + 1;
        let material = (settings.materials_mut())
            .create(Shading::Unlit, feature::BLEND, [1.0; 4])
            .unwrap()
            + 1;
        let rows = world.batches.create(8, false, true, mesh, material, 0.9);
        let rows = rows.unwrap();
        world.batches.get_mut(rows).unwrap().set_layers(MENU);
        let set_rows = |world: &mut World<B>, count| {
            let batch = world.batches.get_mut(rows).unwrap();
            batch.set_active_count(count).unwrap();
        };
        set_rows(world, 8);
        still_step(world, &mut device, true);
        rest(world, &mut device);
        let samples = world.renderer.still().samples();
        let mut expect = |world: &mut World<B>, what: &str| {
            still_step(world, &mut device, false);
            assert!(world.renderer.overlays_changed(), "{what}");
            for _ in 0..3 {
                still_step(world, &mut device, false);
            }
            assert!(!world.renderer.overlays_changed(), "{what}, then nothing");
            let after = world.renderer.still().samples();
            assert!(after > samples, "{what}: {samples} samples, then {after}");
        };
        set_rows(world, 3);
        expect(world, "fewer rows");
        set_rows(world, 5);
        expect(world, "more rows");
        let batch = world.batches.get_mut(rows).unwrap();
        batch.colors_mut()[0] = 0.5;
        batch.mark_dirty(0, 1).unwrap();
        expect(world, "another color");
        set_rows(world, 0);
        expect(world, "no row");
        set_rows(world, 2);
        expect(world, "rows again");
        world.batches.get_mut(rows).unwrap().set_render_order(4.0);
        still_step(world, &mut device, false);
        assert!(world.renderer.still().samples() > samples);
    }
    on_both!(format::RGBA16_FLOAT, Antialias::None, check);
}

#[test]
fn an_overlay_takes_unlit_surfaces_and_no_lit_ones() {
    let (mut world, _) = worlds(format::RGBA16_FLOAT, Antialias::None);
    let settings = world.renderer.settings_mut();
    let mesh = settings.meshes_mut().add(&base_box()).unwrap() + 1;
    for (shading, draws) in [
        (Shading::Unlit, true),
        (Shading::Lit, false),
        (Shading::Particle, false),
    ] {
        let material = settings.materials_mut().create(shading, 0, [1.0; 4]);
        let material = material.unwrap() + 1;
        assert_eq!(
            settings.draws_on_overlay(mesh, material),
            draws,
            "{shading:?}"
        );
    }
    // An overlay poses no mesh, and a draw that makes its own vertices names its place itself.
    let [plain, posed, drawn] = [(); 3].map(|_| add_to_menu(&mut world, false, 0.0));
    let pose = Command::set_morph(posed, Some(0));
    world.scene.apply_commands(&[pose], world.frame).unwrap();
    let slot = |object| world.scene.resolve(object).unwrap();
    let settings = world.renderer.settings_mut();
    let draws = settings.vertex_draws_mut();
    draws.create(slot(drawn), 3, 1).unwrap();
    let on_overlay = [plain, posed, drawn]
        .map(|it| settings.slot_draws_on_overlay(&world.scene, slot(it) as usize));
    assert_eq!(on_overlay, [true, false, false]);
}
