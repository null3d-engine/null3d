//! Still-camera accumulation on both frame builders: a view whose scene stops changing blends its
//! frames into a kept history and then rests, a change draws at once and starts again, and a page
//! that turns the accumulation off never blends or rests. Checked by replaying each frame's list
//! on the mock backend, so every frame's commands find the objects they use.

mod common;

use std::collections::HashMap;

use common::World;
use null3d_core::scene::{Command, flags};
use null3d_gpu::caps::Capabilities;
use null3d_gpu::drawlist::{Op, format, permutation, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::{CanvasOutput, FrameBuilder};
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::graph::RenderScale;
use null3d_render::motion_blur::MotionBlur;
use null3d_render::output::{Antialias, SceneColor};
use null3d_render::shadow_tiles::TileSettings;
use null3d_render::shadows::ShadowQuality;
use null3d_render::still::MAX_SAMPLES;

/// The seconds between frames.
const STEP: f32 = 1.0 / 60.0;

/// The world drawn by each frame builder into HDR targets in the `antialias` mode, with the render
/// scale free to drop below the whole canvas: WebGPU's, then WebGL2's with multi-draw. The world's
/// instance batch keeps its rows every frame, so a still view of it settles.
fn worlds(antialias: Antialias) -> (World<GpuDrivenRenderer>, World<CpuCulledRenderer>) {
    let canvas = CanvasOutput {
        scene_color: SceneColor::from_format(format::RGBA16_FLOAT),
        antialias,
        transparent: false,
    };
    let mut webgpu = World::build_still(GpuDrivenRenderer::new(RendererConfig {
        canvas,
        ..RendererConfig::default()
    }));
    let mut webgl2 = World::build_still(CpuCulledRenderer::new(CpuCulledConfig {
        canvas,
        multi_draw: true,
        ..CpuCulledConfig::default()
    }));
    for settings in [
        webgpu.renderer.settings_mut(),
        webgl2.renderer.settings_mut(),
    ] {
        settings.set_render_scaling(true);
        settings.set_still_enabled(true);
    }
    (webgpu, webgl2)
}

/// A device that draws into HDR targets with MSAA.
fn device() -> MockBackend {
    MockBackend::with_capabilities(Capabilities::MSAA_FLOAT16)
}

/// What one stepped frame saw of the signals that decide whether a view settles, so a view that
/// never rests says which one held it back.
#[derive(Clone, Copy)]
struct Seen {
    frame: u32,
    samples: u32,
    transforms: bool,
    batches: bool,
    words: u64,
    len: usize,
}

/// A hash of a frame's draw-list words: two frames of one parity that repeat their words hash the
/// same.
fn words_hash(words: &[u32]) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for &word in words {
        hash = (hash ^ u64::from(word)).wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// Records the world's next frame with the clock moved on, replays it on `device`, and returns
/// its commands.
fn step<B: FrameBuilder>(world: &mut World<B>, device: &mut MockBackend) -> Vec<(Op, Vec<u32>)> {
    step_seen(world, device).0
}

/// As [`step`], with what the frame saw of the still signals.
fn step_seen<B: FrameBuilder>(
    world: &mut World<B>,
    device: &mut MockBackend,
) -> (Vec<(Op, Vec<u32>)>, Seen) {
    step_of(world, device, STEP)
}

/// As [`step_seen`], for a frame that took `seconds`.
fn step_of<B: FrameBuilder>(
    world: &mut World<B>,
    device: &mut MockBackend,
    seconds: f32,
) -> (Vec<(Op, Vec<u32>)>, Seen) {
    world.frame += 1;
    let frame = world.frame;
    world
        .renderer
        .settings_mut()
        .set_clock(frame as f32 * STEP, seconds, frame);
    world.record(frame == 1);
    device.replay(world.renderer.list(frame).words()).unwrap();
    let seen = Seen {
        frame,
        samples: world.renderer.still().samples(),
        transforms: world.scene.changed().any(),
        batches: world.batches.changed(),
        words: words_hash(world.renderer.list(frame).words()),
        len: world.renderer.list(frame).words().len(),
    };
    (world.commands(), seen)
}

/// The draw calls of a frame.
fn draws(commands: &[(Op, Vec<u32>)]) -> usize {
    commands
        .iter()
        .filter(|(op, _)| matches!(op, Op::Draw | Op::DrawIndexed))
        .count()
}

/// True when a frame creates the accumulation's pipeline.
fn creates_accumulation(commands: &[(Op, Vec<u32>)]) -> bool {
    commands.iter().any(|(op, operands)| {
        *op == Op::CreateRenderPipeline && operands[1] == template::ACCUMULATE
    })
}

/// The frames a still view may take to rest: one blended frame per sample, plus the frames the
/// first blend waits for and the frames after a change.
const REST_FRAMES: u32 = MAX_SAMPLES + 16;

/// Steps `frames` frames of a view that rests and checks that it keeps resting, its count grows,
/// and it draws nothing: the converged image is held while nothing changes.
fn holds<B: FrameBuilder>(world: &mut World<B>, device: &mut MockBackend, frames: u32) {
    let before = world.renderer.still().samples();
    for _ in 0..frames {
        step(world, device);
        assert!(
            world.renderer.still().rests(),
            "a resting view keeps resting while nothing changes"
        );
    }
    assert!(
        world.renderer.still().samples() > before,
        "the still count grows while the view rests"
    );
}

/// Steps the world until its view rests, and returns the frames that took. Fails after more frames
/// than a still view needs, and names what each of the last frames saw.
fn rest<B: FrameBuilder>(world: &mut World<B>, device: &mut MockBackend) -> u32 {
    let mut seen = Vec::new();
    for frames in 1..=REST_FRAMES {
        let (_, entry) = step_seen(world, device);
        if world.renderer.still().rests() {
            return frames;
        }
        seen.push(entry);
    }
    for entry in &seen[seen.len().saturating_sub(10)..] {
        eprintln!(
            "frame {} (parity {}): {} samples, transform {} batches {} {} words {:#018x}",
            entry.frame,
            entry.frame & 1,
            entry.samples,
            entry.transforms,
            entry.batches,
            entry.len,
            entry.words
        );
    }
    panic!(
        "the view did not rest within {REST_FRAMES} frames: {} samples",
        world.renderer.still().samples()
    );
}

fn accumulates_rests_and_draws_a_change_at_once<B: FrameBuilder>(mut world: World<B>) {
    let mut device = device();
    let first = step(&mut world, &mut device);
    let moving = draws(&first);
    assert_eq!(world.renderer.still().samples(), 0);
    // The frames of a still view blend: the blend draws one triangle into the history, and the
    // still build draws in place of the final pass. The pipeline comes earlier, so no frame that
    // blends makes a GPU object.
    let mut blended = None;
    let mut asked = false;
    for _ in 0..REST_FRAMES {
        let commands = step(&mut world, &mut device);
        if world.renderer.still().samples() >= 2 {
            assert!(
                !creates_accumulation(&commands),
                "a frame that blends creates no pipeline"
            );
            blended = Some(draws(&commands));
            break;
        }
        asked |= creates_accumulation(&commands);
    }
    assert!(
        asked,
        "the accumulation's pipeline is asked for before a frame blends"
    );
    assert_eq!(blended, Some(moving + 1), "a still frame blends its color");
    rest(&mut world, &mut device);
    holds(&mut world, &mut device, 8);

    // A moved object draws in the next frame, unblended, and the view accumulates again.
    let object = world.objects[0];
    world.scene.set_position(object, [0.0, 3.0, 0.0]).unwrap();
    step(&mut world, &mut device);
    assert_eq!(world.renderer.still().samples(), 0, "a change starts again");
    assert!(!world.renderer.still().rests());
    rest(&mut world, &mut device);
    holds(&mut world, &mut device, 8);
}

fn rests_under_a_sun<B: FrameBuilder>(mut world: World<B>, far_interval: u32) {
    let mut device = device();
    let casts = flags::CAST_SHADOWS;
    let commands: Vec<Command> = (world.objects.iter())
        .map(|&object| Command::set_flags(object, casts, casts))
        .collect();
    world.scene.apply_commands(&commands, world.frame).unwrap();
    world.cast_sun_shadows(3);
    let quality = ShadowQuality {
        far_interval,
        ..ShadowQuality::default()
    };
    world.renderer.settings_mut().set_shadow_quality(quality);
    rest(&mut world, &mut device);
    holds(&mut world, &mut device, 8);
}

#[test]
fn a_still_view_rests_whatever_the_far_cascades_interval_is() {
    for far_interval in 1..=8 {
        let (webgpu, webgl2) = worlds(Antialias::Msaa);
        rests_under_a_sun(webgpu, far_interval);
        rests_under_a_sun(webgl2, far_interval);
    }
}

fn a_replaced_pipeline_starts_again<B: FrameBuilder>(mut world: World<B>) {
    let mut device = device();
    rest(&mut world, &mut device);
    // The new version draws the same list, so nothing else tells the view that its picture changed.
    world.pipelines_replaced = true;
    step(&mut world, &mut device);
    assert_eq!(
        world.renderer.still().samples(),
        0,
        "the history starts again"
    );
    world.pipelines_replaced = false;
    step(&mut world, &mut device);
    let state = world.renderer.still();
    assert_eq!(
        (state.samples(), state.weight()),
        (1, 1.0),
        "the next frame replaces it"
    );
    rest(&mut world, &mut device);
    holds(&mut world, &mut device, 8);
}

#[test]
fn a_still_view_starts_again_when_a_new_version_of_a_pipeline_takes_over() {
    let (webgpu, webgl2) = worlds(Antialias::Msaa);
    a_replaced_pipeline_starts_again(webgpu);
    a_replaced_pipeline_starts_again(webgl2);
}

#[test]
fn a_still_view_accumulates_rests_and_draws_a_change_at_once() {
    let (webgpu, webgl2) = worlds(Antialias::Msaa);
    accumulates_rests_and_draws_a_change_at_once(webgpu);
    accumulates_rests_and_draws_a_change_at_once(webgl2);
}

#[test]
fn a_still_view_rests_below_the_whole_canvas_and_with_fxaa() {
    for antialias in [Antialias::Fxaa, Antialias::None] {
        let (mut webgpu, mut webgl2) = worlds(antialias);
        webgpu.render_scale = RenderScale::from_thousandths(500);
        webgl2.render_scale = RenderScale::from_thousandths(500);
        let mut webgpu_device = device();
        rest(&mut webgpu, &mut webgpu_device);
        holds(&mut webgpu, &mut webgpu_device, 8);
        let mut webgl2_device = device();
        rest(&mut webgl2, &mut webgl2_device);
        holds(&mut webgl2, &mut webgl2_device, 8);
    }
}

/// Steps a world with motion blur on through frames of uneven length: the view rests, an object that
/// moves wakes it, and it rests again.
fn rests_with_motion_blur<B: FrameBuilder>(mut world: World<B>) {
    let mut device = device();
    let settings = world.renderer.settings_mut();
    settings.set_motion_blur(Some(MotionBlur::default()));
    settings.set_motion_blur_samples(16);
    let mut blurs = false;
    for moved in [false, true] {
        if moved {
            let object = world.objects[0];
            world.scene.set_position(object, [0.0, 3.0, 0.0]).unwrap();
        }
        for k in 0..REST_FRAMES {
            let seconds = STEP * (1.0 + 0.1 * (k % 5) as f32);
            let (commands, _) = step_of(&mut world, &mut device, seconds);
            blurs |= commands.iter().any(|(op, operands)| {
                *op == Op::CreateRenderPipeline && operands[1] == template::MOTION_BLUR_GATHER
            });
            assert!(!moved || k > 0 || world.renderer.still().samples() == 0);
        }
        assert!(blurs, "motion blur draws");
        assert!(
            world.renderer.still().rests(),
            "a still view with motion blur rests, moved {moved}: {} samples",
            world.renderer.still().samples()
        );
    }
}

#[test]
fn a_still_view_rests_while_motion_blur_is_on() {
    let (mut webgpu, mut webgl2) = worlds(Antialias::Msaa);
    webgpu.renderer.allow_motion(true, true);
    webgl2.renderer.allow_motion(true, true);
    rests_with_motion_blur(webgpu);
    rests_with_motion_blur(webgl2);
}

/// The permutation of each render pipeline that a frame's commands create, by the pipeline's id.
fn note_pipelines(commands: &[(Op, Vec<u32>)], permutations: &mut HashMap<u32, u32>) {
    for (op, operands) in commands {
        if *op == Op::CreateRenderPipeline {
            permutations.insert(operands[0], operands[2]);
        }
    }
}

/// The permutations of the pipelines that a frame's last render pass into the canvas draws with.
fn canvas_permutations(commands: &[(Op, Vec<u32>)], permutations: &HashMap<u32, u32>) -> Vec<u32> {
    let begin = commands
        .iter()
        .rposition(|(op, operands)| {
            *op == Op::BeginRenderPass && (operands[0] == 0 || operands[1] == 0)
        })
        .expect("a frame draws into the canvas");
    commands[begin..]
        .iter()
        .take_while(|(op, _)| *op != Op::EndRenderPass)
        .filter(|(op, _)| *op == Op::SetPipeline)
        .map(|(_, operands)| permutations[&operands[0]])
        .collect()
}

/// Steps a still view below the whole canvas until it rests, and checks that each frame that
/// blends draws the canvas with the upscale: the history holds color at the render size, in the
/// corner of a target of the canvas's size, which a build without the upscale leaves black.
fn scales_its_still_color_up<B: FrameBuilder>(mut world: World<B>) {
    world.render_scale = RenderScale::from_thousandths(950);
    let mut device = device();
    let mut permutations = HashMap::new();
    let mut blended = 0;
    for _ in 0..REST_FRAMES {
        let commands = step(&mut world, &mut device);
        note_pipelines(&commands, &mut permutations);
        if world.renderer.still().rests() {
            break;
        }
        if world.renderer.still().samples() < 2 {
            continue;
        }
        blended += 1;
        let drawn = canvas_permutations(&commands, &permutations);
        assert!(
            !drawn.is_empty() && drawn.iter().all(|p| p & permutation::UPSCALE != 0),
            "a frame that blends below the whole canvas scales its color up into the canvas"
        );
    }
    assert!(blended > 0, "the view blends before it rests");
    assert!(world.renderer.still().rests(), "the view rests");
}

#[test]
fn a_still_view_below_the_whole_canvas_scales_its_color_up() {
    let (webgpu, webgl2) = worlds(Antialias::None);
    scales_its_still_color_up(webgpu);
    scales_its_still_color_up(webgl2);
}

fn moving_camera_never_blends<B: FrameBuilder>(mut world: World<B>) {
    let mut device = device();
    let camera = world.camera;
    for k in 0..MAX_SAMPLES + 8 {
        world
            .scene
            .set_position(camera, [0.0, 0.0, 20.0 + k as f32 * 0.01])
            .unwrap();
        step(&mut world, &mut device);
        assert_eq!(world.renderer.still().samples(), 0, "frame {k}");
    }
}

#[test]
fn a_moving_camera_never_blends() {
    let (webgpu, webgl2) = worlds(Antialias::Msaa);
    moving_camera_never_blends(webgpu);
    moving_camera_never_blends(webgl2);
}

fn turned_off_never_blends<B: FrameBuilder>(mut world: World<B>) {
    world.renderer.settings_mut().set_still_enabled(false);
    let mut device = device();
    let first = step(&mut world, &mut device);
    assert!(!creates_accumulation(&first));
    for k in 0..MAX_SAMPLES + 8 {
        step(&mut world, &mut device);
        assert_eq!(world.renderer.still().samples(), 0, "frame {k}");
    }
}

#[test]
fn a_page_that_turns_the_accumulation_off_never_blends() {
    let (webgpu, webgl2) = worlds(Antialias::Msaa);
    turned_off_never_blends(webgpu);
    turned_off_never_blends(webgl2);
}

fn frames_that_load_only_never_blend<B: FrameBuilder>(mut world: World<B>) {
    let mut device = device();
    world.draws = false;
    step(&mut world, &mut device);
    for k in 0..8 {
        step(&mut world, &mut device);
        assert_eq!(world.renderer.still().samples(), 0, "frame {k}");
    }
    // The frames that draw then accumulate from the start.
    world.draws = true;
    let mut samples = Vec::new();
    for _ in 0..4 {
        step(&mut world, &mut device);
        samples.push(world.renderer.still().samples());
    }
    assert_eq!(
        samples[0], 0,
        "the first frame that draws has nothing to compare"
    );
    assert!(samples[3] > 0, "{samples:?}");
}

#[test]
fn frames_that_load_only_never_blend_into_the_history() {
    let (webgpu, webgl2) = worlds(Antialias::Msaa);
    frames_that_load_only_never_blend(webgpu);
    frames_that_load_only_never_blend(webgl2);
}

/// The control slot that GPU occlusion culling's reads of its counts raise.
const READ_SLOT: u32 = 60;
/// Frames between two trials of GPU occlusion culling's check.
const CHECK_PERIOD: u32 = 120;

/// True when a frame's commands create GPU occlusion culling's first phase, which they do once an
/// object may hide others.
fn creates_occlusion(commands: &[(Op, Vec<u32>)]) -> bool {
    commands.iter().any(|(op, operands)| {
        *op == Op::CreateComputePipeline && operands[1] == template::OCCLUSION_EARLY
    })
}

#[test]
fn a_still_view_rests_with_gpu_occlusion_culling_and_its_check() {
    let mut world = World::build_still(GpuDrivenRenderer::new(RendererConfig {
        canvas: CanvasOutput {
            scene_color: SceneColor::from_format(format::RGBA16_FLOAT),
            antialias: Antialias::Msaa,
            transparent: false,
        },
        gpu_occlusion: true,
        ..RendererConfig::default()
    }));
    world.renderer.settings_mut().set_still_enabled(true);
    world.renderer.set_occlusion_read_slot(READ_SLOT);
    let mut device = device();
    let first = step(&mut world, &mut device);
    assert!(creates_occlusion(&first), "the objects may hide others");
    // The check's trials and its copies of the counts would record other commands, and each
    // frame's counts name their frame: a view that rests must keep resting past several trials.
    rest(&mut world, &mut device);
    holds(&mut world, &mut device, 3 * CHECK_PERIOD);

    // A moved object draws at once, and the view rests again.
    let object = world.objects[0];
    world.scene.set_position(object, [0.0, 3.0, 0.0]).unwrap();
    step(&mut world, &mut device);
    assert_eq!(world.renderer.still().samples(), 0, "a change starts again");
    rest(&mut world, &mut device);
    holds(&mut world, &mut device, 3 * CHECK_PERIOD);
}

/// True when the commands dispatch the order pass of the culled copies, with the templates of the
/// compute pipelines that the frames so far created, which the commands extend.
fn orders(commands: &[(Op, Vec<u32>)], created: &mut HashMap<u32, u32>) -> bool {
    let mut pipeline = 0;
    let mut ordered = false;
    for (op, operands) in commands {
        match op {
            Op::CreateComputePipeline => {
                created.insert(operands[0], operands[1]);
            }
            Op::SetComputePipeline => pipeline = created[&operands[0]],
            Op::Dispatch => ordered |= pipeline == template::CULL_ORDER,
            _ => {}
        }
    }
    ordered
}

#[test]
fn a_still_view_accumulates_no_frame_whose_copies_wait_for_the_order_passes() {
    let (mut world, _) = worlds(Antialias::Msaa);
    let mut device = device();
    let mut created = HashMap::new();
    let mut ordered = false;
    // The thread that draws keeps one frame behind, so every late pipeline, the order passes
    // among them, builds behind the first frame. No frame accumulates before the camera orders
    // its copies.
    for _ in 0..REST_FRAMES {
        world.pipelines_built = world.frame - 1;
        let commands = step(&mut world, &mut device);
        ordered |= orders(&commands, &mut created);
        if world.renderer.still().samples() > 0 {
            assert!(
                ordered,
                "a frame accumulated before the camera ordered its copies"
            );
        }
    }
    assert!(ordered);
    world.pipelines_built = u32::MAX;
    rest(&mut world, &mut device);
}

/// The frame that the order passes are held back to: enough frames before it for a still view to
/// rest, were unordered frames allowed to accumulate.
const ORDER_HELD_UNTIL: u32 = 40;

#[test]
fn a_still_view_accumulates_no_frame_while_the_order_passes_are_held_back() {
    let (mut world, _) = worlds(Antialias::Msaa);
    let mut device = device();
    let mut created = HashMap::new();
    let mut first_ordered: Option<u32> = None;
    let mut most = 0;
    // The graph asks for the still view's pipelines under the same condition as the culling asks
    // for the order passes, the thread that draws having drawn a frame, so the frame inputs alone
    // always build the two together, and the still view could not accumulate an unordered frame
    // even without its own rule. The hook holds back only the order passes, as a change that
    // split the two requests would: every other pipeline builds one frame behind, and each frame
    // before the order passes are built draws its copies unordered.
    world.renderer.hold_order_until(ORDER_HELD_UNTIL);
    for _ in 0..REST_FRAMES {
        world.pipelines_built = world.frame;
        let commands = step(&mut world, &mut device);
        if orders(&commands, &mut created) {
            first_ordered.get_or_insert(world.frame);
        }
        if first_ordered.is_none() {
            most = most.max(world.renderer.still().samples());
        }
    }
    assert!(first_ordered.is_some_and(|frame| frame > ORDER_HELD_UNTIL));
    assert_eq!(most, 0, "an unordered frame accumulated");
    assert!(
        world.renderer.still().samples() > 0,
        "the ordered frames accumulate"
    );
    world.pipelines_built = u32::MAX;
    rest(&mut world, &mut device);
}

/// The index list textures of WebGL2 get smaller some seconds after a view stops needing their room.
/// That changes the frame's draw list, so a view that rests must leave it for a frame that draws.
/// The camera looks at the rows and then away, alone or under a sun. A spot light keeps the tile that
/// it drew once, so with a camera that never moves, its view stays out of the later frames.
#[test]
fn a_view_that_rests_keeps_resting_with_large_list_textures() {
    const ROWS: u32 = 60_000;
    #[derive(Clone, Copy, PartialEq)]
    enum Light {
        None,
        Sun,
        Spot,
    }
    for light in [Light::None, Light::Sun, Light::Spot] {
        let (_, mut world) = worlds(Antialias::None);
        let batch = world.batches.create(ROWS, false, false, 1, 1, 0.9).unwrap();
        let rows = world.batches.get_mut(batch).unwrap();
        rows.set_active_count(ROWS).unwrap();
        rows.set_shadows(flags::CAST_SHADOWS);
        match light {
            Light::None => {}
            Light::Sun => {
                world.add_sun(2);
            }
            Light::Spot => {
                world
                    .renderer
                    .settings_mut()
                    .set_tile_settings(TileSettings {
                        tiles: 12,
                        size: 512,
                        point_shadows: true,
                    });
                world.add_spot([0.0, 8.0, 0.0], 30.0);
            }
        }
        let mut device = device();
        world.aim([0.0, 0.0, 20.0], 0.0, 0.0);
        for _ in 0..4 {
            step(&mut world, &mut device);
        }
        if light != Light::Spot {
            world.aim([0.0, 0.0, 20.0], std::f32::consts::PI, 0.0);
        }
        rest(&mut world, &mut device);
        // Many times as long as a view remembers its longest list.
        holds(&mut world, &mut device, 1200);
    }
}
