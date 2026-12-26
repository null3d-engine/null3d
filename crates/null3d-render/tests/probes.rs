//! Reflection probes on both frame builders: a probe adds the six capture views, captures once
//! the thread that draws holds the filter's generator, and filters in the same frame, between the
//! capture views' passes and the camera's. Checked through the mock backend, which also checks
//! that the probes' textures and the filter's command are valid on both paths.

mod common;

use common::{World, grid, pass_draws};
use null3d_gpu::drawlist::Op;
use null3d_gpu::mock::MockBackend;
use null3d_gpu::pass_role::{self, PassRole};
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::{CanvasOutput, FrameBuilder};
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::materials::{Shading, feature};
use null3d_render::output::{Antialias, OutputUniform, SceneColor};
use null3d_render::probes::ProbeSettings;
use null3d_render::view::{ViewFrame, ViewId};

/// The filter commands that a frame records, with the place of each among the frame's commands.
fn filters(commands: &[(Op, Vec<u32>)]) -> Vec<(usize, Vec<u32>)> {
    commands
        .iter()
        .enumerate()
        .filter(|(_, (op, _))| *op == Op::ProbeFilter)
        .map(|(k, (_, o))| (k, o.clone()))
        .collect()
}

fn check_probes<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    world.step(&mut mock, true);
    let views = world.renderer.settings().views().len();
    let probe = ProbeSettings {
        low: [-5.0, -5.0, -5.0],
        high: [5.0, 5.0, 5.0],
        capture: [0.0, 1.0, 0.0],
        ..ProbeSettings::default()
    };
    let settings = world.renderer.settings_mut();
    settings.set_probe(0, probe).unwrap();
    assert_eq!(
        settings.views().len(),
        views + 6,
        "a probe adds six capture views"
    );
    let generator = settings.textures_mut().take_image_id();
    settings.probes_mut().set_generator(generator);

    // Until the thread that draws holds the filter's generator, no probe captures.
    let commands = world.step(&mut mock, true);
    assert!(filters(&commands).is_empty());
    assert!(world.renderer.settings().probes().waiting());

    // Once it arrived, the probe captures as soon as its views' targets exist: on WebGPU, once
    // the pipeline that copies a view's image into its target is built. It filters in the frame
    // that captures, before the camera's passes, so that frame's surfaces read it.
    mock.provide_generator(generator);
    let taken = world.frame - 1;
    world
        .renderer
        .settings_mut()
        .textures_mut()
        .sync(generator, taken);
    let mut commands = Vec::new();
    let mut found = Vec::new();
    for _ in 0..3 {
        commands = world.step(&mut mock, false);
        found = filters(&commands);
        if !found.is_empty() {
            break;
        }
        assert!(world.renderer.settings().probes().waiting());
    }
    assert_eq!(found.len(), 1, "one filter in the frame that captures");
    let (place, words) = &found[0];
    assert_eq!((words[2], words[3]), (0, generator));
    let passes_before = commands[..*place]
        .iter()
        .filter(|(op, _)| *op == Op::BeginRenderPass)
        .count();
    let passes_after = commands[*place..]
        .iter()
        .filter(|(op, _)| *op == Op::BeginRenderPass)
        .count();
    assert!(
        passes_before >= 6,
        "the capture views draw before the filter"
    );
    assert!(passes_after >= 1, "the camera draws after it");
    assert!(!world.renderer.settings().probes().waiting());

    // A probe that captures once records no filter after.
    assert!(filters(&world.step(&mut mock, false)).is_empty());

    // A probe that captured once captures again on request, as after an object around it moved,
    // and the frame that captures filters before the camera's passes.
    world.renderer.settings_mut().probes_mut().capture(0);
    let mut found = Vec::new();
    for _ in 0..3 {
        commands = world.step(&mut mock, false);
        found = filters(&commands);
        if !found.is_empty() {
            break;
        }
    }
    assert_eq!(
        found.len(),
        1,
        "a probe that captures once captures again on request"
    );
    let (place, words) = &found[0];
    assert_eq!((words[2], words[3]), (0, generator));
    let passes_after = commands[*place..]
        .iter()
        .filter(|(op, _)| *op == Op::BeginRenderPass)
        .count();
    assert!(
        passes_after >= 1,
        "the camera draws after the filter of a capture on request"
    );
    assert!(!world.renderer.settings().probes().waiting());

    // The last probe takes its views with it, and the frames after still replay.
    world.renderer.settings_mut().remove_probe(0);
    assert_eq!(world.renderer.settings().views().len(), views + 6);
    assert!(
        world.renderer.settings().views()[views..]
            .iter()
            .all(|view| view.is_removed())
    );
    world.step(&mut mock, true);
    world.step(&mut mock, false);
}

#[test]
fn a_probe_captures_when_made_and_again_on_request_on_both_paths() {
    check_probes(World::new());
    check_probes(World::build(CpuCulledRenderer::new(CpuCulledConfig {
        multi_draw: true,
        ..CpuCulledConfig::default()
    })));
}

/// The draws of the six views that capture a probe, over an object beside the capture point with a
/// material of `features` where there is one.
fn capture_draws<B: FrameBuilder>(mut world: World<B>, features: Option<u32>) -> usize {
    if let Some(features) = features {
        world.add_object_at(&grid(1, 1), Shading::Unlit, features, [3.0, 1.0, 0.0]);
    }
    let mut mock = MockBackend::default();
    let mut commands = world.step(&mut mock, true);
    let settings = world.renderer.settings_mut();
    let first = settings.views().len() as u32;
    settings.set_probe(0, probe_at(0.0)).unwrap();
    let generator = settings.textures_mut().take_image_id();
    settings.probes_mut().set_generator(generator);
    commands.extend(world.step(&mut mock, true));
    mock.provide_generator(generator);
    let taken = world.frame - 1;
    let textures = world.renderer.settings_mut().textures_mut();
    textures.sync(generator, taken);
    for _ in 0..3 {
        let frame = world.step(&mut mock, false);
        let captured = !filters(&frame).is_empty();
        commands.extend(frame);
        if captured {
            break;
        }
    }
    assert!(!world.renderer.settings().probes().waiting());
    let faces = (first..first + 6).map(|view| pass_role::label(PassRole::Opaque, view));
    let passes = pass_draws(&commands);
    faces
        .map(|face| passes.iter().rfind(|(label, _)| *label == face).unwrap().1)
        .sum()
}

#[test]
fn a_probe_leaves_out_an_object_that_only_casts_shadows() {
    fn check(draws: impl Fn(Option<u32>) -> usize) {
        let without = draws(None);
        assert!(draws(Some(feature::CASTS_BOTH_FACES)) > without);
        assert_eq!(draws(Some(feature::ONLY_CASTS)), without);
    }
    check(|features| capture_draws(World::new(), features));
    check(|features| {
        let renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
        capture_draws(World::build(renderer), features)
    });
}

/// The probe slots whose filter a frame records.
fn filtered(commands: &[(Op, Vec<u32>)]) -> Vec<u32> {
    filters(commands)
        .into_iter()
        .map(|(_, words)| words[2])
        .collect()
}

/// A probe whose box is centred at `x`, as a held scene's two probes stand side by side.
fn probe_at(x: f64) -> ProbeSettings {
    ProbeSettings {
        low: [x - 4.0, -5.0, -5.0],
        high: [x + 4.0, 5.0, 5.0],
        capture: [x, 1.0, 0.0],
        ..ProbeSettings::default()
    }
}

/// A held scene records every frame before the thread that draws draws one, so no pipeline is
/// built when any held frame records, and the held frame starts on a fresh device. The hold records
/// a second frame while a probe waits for its first capture, so both probes should filter across
/// those two frames. The test started from the round 26 checker's reproduction.
fn check_two_probes_capture_in_held_frames<B: FrameBuilder>(name: &str, mut world: World<B>) {
    let mut mock = MockBackend::default();
    world.step(&mut mock, true);
    let settings = world.renderer.settings_mut();
    settings.set_probe(0, probe_at(-3.0)).unwrap();
    settings.set_probe(1, probe_at(3.0)).unwrap();
    let generator = settings.textures_mut().take_image_id();
    settings.probes_mut().set_generator(generator);
    world.step(&mut mock, true);
    mock.provide_generator(generator);
    let taken = world.frame - 1;
    world
        .renderer
        .settings_mut()
        .textures_mut()
        .sync(generator, taken);

    // Live frames, every pipeline built as each frame records: both probes capture in turn.
    let mut live = Vec::new();
    for _ in 0..6 {
        live.extend(filtered(&world.step(&mut mock, false)));
    }
    assert!(
        live.contains(&0) && live.contains(&1),
        "{name}: live, both probes capture: {live:?}"
    );

    // The held frame: a fresh device, as hold mode's reset gives, and no frame drawn yet.
    world.pipelines_built = 0;
    world.renderer.reset_gpu();
    let mut fresh = MockBackend::default();
    fresh.provide_generator(generator);
    let taken = world.frame - 1;
    world
        .renderer
        .settings_mut()
        .textures_mut()
        .sync(generator, taken);
    let mut held = Vec::new();
    for _ in 0..2 {
        held.extend(filtered(&world.step(&mut fresh, false)));
    }
    assert!(
        held.contains(&0) && held.contains(&1),
        "{name}: the two held frames capture both probes, but filtered {held:?}"
    );
    assert!(!world.renderer.settings().probes().waiting());
}

#[test]
fn two_probes_both_capture_in_the_held_frames() {
    check_two_probes_capture_in_held_frames("gpu-driven", World::new());
    check_two_probes_capture_in_held_frames(
        "cpu-culled",
        World::build(CpuCulledRenderer::new(CpuCulledConfig {
            multi_draw: true,
            ..CpuCulledConfig::default()
        })),
    );
}

/// An `always` probe's capture filters its six faces into its map. A frame that draws nothing
/// skips the capture's draws, so the faces hold the clear color; both GPU backends therefore skip
/// the filter too, and the map keeps the texels of its last capture. Nothing else in the recorded
/// frame may write the map, or a load-only frame would change it.
fn check_always_filter_keeps_map<B: FrameBuilder>(name: &str, mut world: World<B>) {
    let mut mock = MockBackend::default();
    world.step(&mut mock, true);
    let settings = world.renderer.settings_mut();
    let probe = ProbeSettings {
        low: [-5.0, -5.0, -5.0],
        high: [5.0, 5.0, 5.0],
        capture: [0.0, 1.0, 0.0],
        always: true,
        ..ProbeSettings::default()
    };
    settings.set_probe(0, probe).unwrap();
    let generator = settings.textures_mut().take_image_id();
    settings.probes_mut().set_generator(generator);
    world.step(&mut mock, false);
    mock.provide_generator(generator);
    let taken = world.frame - 1;
    world
        .renderer
        .settings_mut()
        .textures_mut()
        .sync(generator, taken);

    let mut commands = Vec::new();
    let mut found = Vec::new();
    for _ in 0..6 {
        commands = world.step(&mut mock, false);
        found = filters(&commands);
        if !found.is_empty() {
            break;
        }
    }
    assert_eq!(
        found.len(),
        1,
        "{name}: the always probe captures with one filter"
    );

    let (place, words) = &found[0];
    let map = words[0];
    let faces = &words[4..10];
    assert!(
        !faces.contains(&map),
        "{name}: the filter writes the probe's map, not one of its faces"
    );
    let mut sorted = faces.to_vec();
    sorted.sort_unstable();
    assert!(
        sorted.windows(2).all(|pair| pair[0] != pair[1]),
        "{name}: the filter reads six different faces: {faces:?}"
    );

    // Beyond the bind-group definitions that read it, the map is named only by the filter. A
    // load-only frame skips that filter, so no command in its replay writes the map and it keeps
    // its texels.
    let written: Vec<(usize, Op)> = commands
        .iter()
        .enumerate()
        .filter(|(k, (op, o))| *k != *place && *op != Op::CreateBindGroup && o.contains(&map))
        .map(|(k, (op, _))| (k, *op))
        .collect();
    assert!(
        written.is_empty(),
        "{name}: beyond the bind groups, only the probe filter may name the map {map}, so a \
         skipped filter leaves it unchanged, but {written:?} name it"
    );
}

#[test]
fn an_always_probe_filter_is_the_only_writer_of_its_map_on_both_paths() {
    check_always_filter_keeps_map("gpu-driven", World::new());
    check_always_filter_keeps_map(
        "cpu-culled",
        World::build(CpuCulledRenderer::new(CpuCulledConfig {
            multi_draw: true,
            ..CpuCulledConfig::default()
        })),
    );
}

/// Each builder's values for a view in the frame that recorded last.
trait Views {
    fn frame_of(&self, view: ViewId) -> ViewFrame;
}

impl Views for GpuDrivenRenderer {
    fn frame_of(&self, view: ViewId) -> ViewFrame {
        *self.view_frame(view).expect("the view has a camera")
    }
}

impl Views for CpuCulledRenderer {
    fn frame_of(&self, view: ViewId) -> ViewFrame {
        *self.view_frame(view).expect("the view has a camera")
    }
}

/// On the 8-bit path the capture views share the camera's pipelines, which tone map, so their
/// shaders store the light encoded and the filter's last word tells the backend to decode it:
/// without both, a surface that reflects the probe takes the tone curve twice. WebGPU's copy fills
/// sRGB targets, which its sampler decodes (word 1), and WebGL2's views draw the sRGB code into
/// their targets (word 2). On HDR color the views hold the light itself (word 0). The mock backend
/// checks the word against the faces' format too.
fn check_capture_encoding<B: FrameBuilder + Views>(name: &str, mut world: World<B>, word: u32) {
    let mut mock = MockBackend::default();
    world.step(&mut mock, true);
    let views = world.renderer.settings().views().len();
    let settings = world.renderer.settings_mut();
    settings.set_probe(0, probe_at(0.0)).unwrap();
    let generator = settings.textures_mut().take_image_id();
    settings.probes_mut().set_generator(generator);
    world.step(&mut mock, true);
    mock.provide_generator(generator);
    let taken = world.frame - 1;
    world
        .renderer
        .settings_mut()
        .textures_mut()
        .sync(generator, taken);
    let mut found = Vec::new();
    for _ in 0..6 {
        found = filters(&world.step(&mut mock, false));
        if !found.is_empty() {
            break;
        }
    }
    assert_eq!(found.len(), 1, "{name}: the probe captures");
    let encoded = word != 0;
    assert_eq!(
        found[0].1[10], word,
        "{name}: the filter reads the faces as their targets hold light"
    );
    let flagged = |view: ViewId| {
        world.renderer.frame_of(view).uniform.output.tone_mapping == OutputUniform::CAPTURE_RADIANCE
    };
    for index in views..views + 6 {
        assert_eq!(
            flagged(ViewId::from_place(index)),
            encoded,
            "{name}: capture view {index} stores light encoded only on the 8-bit path"
        );
    }
    assert!(
        !flagged(ViewId::CAMERA),
        "{name}: the camera's view draws the display's color"
    );
}

#[test]
fn capture_views_store_light_that_the_filter_decodes_on_the_8_bit_path_alone() {
    let hdr = CanvasOutput {
        scene_color: SceneColor::from_format(null3d_gpu::drawlist::format::RGBA16_FLOAT),
        antialias: Antialias::Fxaa,
        transparent: false,
    };
    let eight_bit = CanvasOutput {
        scene_color: SceneColor::EIGHT_BIT,
        antialias: Antialias::Msaa,
        transparent: false,
    };
    for (canvas, webgpu, webgl2) in [(eight_bit, 1, 2), (hdr, 0, 0)] {
        check_capture_encoding(
            "gpu-driven",
            World::build(GpuDrivenRenderer::new(RendererConfig {
                canvas,
                ..RendererConfig::default()
            })),
            webgpu,
        );
        check_capture_encoding(
            "cpu-culled",
            World::build(CpuCulledRenderer::new(CpuCulledConfig {
                canvas,
                multi_draw: true,
                ..CpuCulledConfig::default()
            })),
            webgl2,
        );
    }
}
