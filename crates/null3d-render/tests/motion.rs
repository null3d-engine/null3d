//! The motion pass (decision record D-140) on the WebGL2 frame builder, checked through the mock
//! backend by decoding the lists it records: a scene object that moved draws its motion in the
//! next frame, and a frame where it stands still leaves it out.

mod common;

use common::World;
use null3d_gpu::caps::Capabilities;
use null3d_gpu::drawlist::{Op, format, permutation, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::debug_view::DebugView;
use null3d_render::frame::{CanvasOutput, FrameBuilder};
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::motion_blur::MotionBlur;
use null3d_render::output::{Antialias, SceneColor};
use null3d_render::taa::Taa;

type Commands = [(Op, Vec<u32>)];

/// The draw calls of the frame's motion pass: the draws after each motion pipeline is set.
fn motion_draws(commands: &Commands, motion: &mut Vec<u32>) -> usize {
    let mut draws = 0;
    let mut drawing = false;
    for (op, operands) in commands {
        match op {
            Op::CreateRenderPipeline
                if operands[1] == template::MOTION || operands[2] & permutation::MOTION != 0 =>
            {
                motion.push(operands[0]);
            }
            Op::SetPipeline => drawing = motion.contains(&operands[0]),
            Op::EndRenderPass => drawing = false,
            Op::DrawIndexed | Op::MultiDrawIndexed | Op::DrawIndexedIndirect if drawing => {
                draws += 1
            }
            _ => {}
        }
    }
    draws
}

fn world(hold: bool) -> World<CpuCulledRenderer> {
    let mut world = World::build(CpuCulledRenderer::new(CpuCulledConfig::default()));
    world.renderer.allow_motion(true, true);
    world
        .renderer
        .settings_mut()
        .set_debug_view(DebugView::Motion);
    if hold {
        // Hold mode records the frame before the held one and the held one before the thread
        // that draws has drawn any frame.
        world.pipelines_built = 0;
    }
    world
}

fn check(hold: bool) {
    let mut world = world(hold);
    let mut mock = MockBackend::with_capabilities(Capabilities::MSAA_FLOAT16);
    let mut motion = Vec::new();
    let object = world.objects[0];
    // Still frames first, while the motion view's pipeline builds and the motion pass fills its
    // copies of the last frame's data; then one frame that moves the object, then still ones.
    let mut draws = Vec::new();
    for frame in 0..8 {
        if frame == 4 {
            world.scene.set_position(object, [-3.0, 1.0, 0.0]).unwrap();
        }
        let commands = world.step(&mut mock, frame == 0);
        draws.push(motion_draws(&commands, &mut motion));
    }
    eprintln!("hold {hold}: motion pipelines {motion:?}, draws by frame {draws:?}");
    assert!(
        draws[4] > draws[3] && draws[7] == draws[3],
        "hold {hold}: the moved object draws its motion in its frame alone, beside the world's calls that always move ({draws:?})"
    );
}

#[test]
fn a_moved_scene_object_draws_its_motion_in_the_next_frame() {
    check(false);
}

#[test]
fn a_moved_scene_object_draws_its_motion_in_hold_mode() {
    check(true);
}

#[test]
fn webgpu_motion_tables_exist_when_the_first_use_pipelines_finish() {
    for late in [false, true] {
        let mut world = World::new();
        let mut mock = MockBackend::with_capabilities(Capabilities::MSAA_FLOAT16);
        world.renderer.allow_motion(true, true);
        if late {
            for frame in 0..4 {
                world.step(&mut mock, frame == 0);
            }
        }
        world
            .renderer
            .settings_mut()
            .set_debug_view(DebugView::Motion);
        let mut pipelines = Vec::new();
        let mut draws = 0;
        for frame in 0..8 {
            let commands = world.step(&mut mock, !late && frame == 0);
            draws += motion_draws(&commands, &mut pipelines);
        }
        assert!(
            draws > 0,
            "motion must draw after its pipelines finish, late={late}"
        );
    }
}

/// The motion draws of a world with temporal anti-aliasing on and no other reader of the motion,
/// in frames where an object moves.
fn draws_beside_the_resolve<B: FrameBuilder>(mut world: World<B>) -> usize {
    let mut mock = MockBackend::with_capabilities(Capabilities::MSAA_FLOAT16);
    world.renderer.allow_motion(true, true);
    let mut pipelines = Vec::new();
    let object = world.objects[0];
    let mut step = |world: &mut World<B>, frame: u32| {
        world
            .scene
            .set_position(object, [-3.0 + frame as f32 * 0.1, 1.0, 0.0])
            .unwrap();
        let commands = world.step(&mut mock, frame == 0);
        motion_draws(&commands, &mut pipelines)
    };
    let before: usize = (0..4).map(|frame| step(&mut world, frame)).sum();
    assert_eq!(before, 0, "no pass reads the motion yet");
    world.renderer.settings_mut().set_taa(Some(Taa::default()));
    (4..12).map(|frame| step(&mut world, frame)).sum()
}

#[test]
fn the_temporal_resolve_reads_the_motion_of_a_moved_object() {
    let canvas = CanvasOutput {
        scene_color: SceneColor::from_format(format::RGBA16_FLOAT),
        ..CanvasOutput::default()
    };
    let webgpu = draws_beside_the_resolve(World::with_config(RendererConfig {
        canvas,
        ..RendererConfig::default()
    }));
    assert!(webgpu > 0, "WebGPU draws the object's motion");
    let webgl2 = draws_beside_the_resolve(World::build(CpuCulledRenderer::new(CpuCulledConfig {
        canvas,
        ..CpuCulledConfig::default()
    })));
    assert!(webgl2 > 0, "WebGL2 draws the object's motion");
}

/// True when the frame copies one source into two places: the motion pass then fills both of its
/// copies of the last frame's data, which it does only where they missed something.
fn fills(commands: &Commands) -> bool {
    let mut copies: Vec<(u32, u32)> = commands
        .iter()
        .filter_map(|(op, o)| match op {
            Op::CopyBufferToBuffer => Some((o[0], o[2])),
            Op::CopyTextureToTexture => Some((o[0], o[5])),
            _ => None,
        })
        .collect();
    copies.sort_unstable();
    copies.dedup();
    copies.windows(2).any(|pair| pair[0].0 == pair[1].0)
}

/// The motion pass waits for a frame after a change of the canvas's samples. An object that moves in
/// that frame and then stands still must not keep its old place in the copies, or the blur smears it
/// for as long as it stands. The WebGL2 builder draws the pass in the frame of the change itself.
#[test]
fn webgpu_copies_take_what_moved_while_the_pass_waited() {
    const HDR: SceneColor = SceneColor::from_format(format::RGBA16_FLOAT);
    let mut world = World::build(GpuDrivenRenderer::new(RendererConfig {
        canvas: CanvasOutput {
            scene_color: HDR,
            antialias: Antialias::Fxaa,
            transparent: false,
        },
        ..RendererConfig::default()
    }));
    let mut mock = MockBackend::with_capabilities(
        Capabilities::MSAA_FLOAT16.union(Capabilities::RG11B10_RENDERABLE),
    );
    world.renderer.allow_motion(true, true);
    let settings = world.renderer.settings_mut();
    settings.set_motion_blur(Some(MotionBlur::default()));
    settings.set_motion_blur_samples(8);
    let still: Vec<bool> = (0..10)
        .map(|frame| fills(&world.step(&mut mock, frame == 0)))
        .collect();
    assert!(
        still.contains(&true) && !still[6..].contains(&true),
        "{still:?}"
    );

    world.renderer.set_canvas_output(HDR, Antialias::Msaa);
    let object = world.objects[0];
    world.scene.set_position(object, [0.3, 0.2, 0.0]).unwrap();
    let filled: Vec<bool> = (0..10)
        .map(|frame| fills(&world.step(&mut mock, frame == 0)))
        .collect();
    assert!(
        !filled[0] && filled[1] && !filled[2..].contains(&true),
        "the frame after the wait fills the copies, and no later one: {filled:?}"
    );
}
