//! Capsule shadows in both frame builders, checked through the mock backend, which refuses a draw
//! whose groups, buffers or targets do not fit its pipeline. People walk into the camera's reach and
//! out of it, so the capsules of a scene come and go while it plays. The first ones ask for the
//! pipelines of the screen texture's steps, which the frame draws without until they are built. After
//! that a capsule that comes back, or the last one that leaves, builds none.

mod common;

use common::{World, count};
use null3d_gpu::caps::Capabilities;
use null3d_gpu::drawlist::{Op, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::ao::Ao;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::FrameBuilder;
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};

/// The capsules of `people` people side by side, `step` meters into their walk.
fn walk(people: usize, step: f64) -> Vec<f64> {
    (0..people)
        .flat_map(|k| {
            let x = k as f64;
            [x, 0.25, step, x, 1.35, step, 0.25]
        })
        .collect()
}

/// The instances that the capsules' pipeline draws in a frame's `commands`, or `None` when the
/// frame has no such draw. `pipeline` is the id of the pipeline, once a frame created it.
fn drawn(commands: &[(Op, Vec<u32>)], pipeline: &mut Option<u32>) -> Option<u32> {
    let mut set = false;
    for (op, o) in commands {
        match op {
            Op::CreateRenderPipeline if o[1] == template::CAPSULE => *pipeline = Some(o[0]),
            Op::SetPipeline => set = Some(o[0]) == *pipeline,
            Op::Draw if set => return Some(o[1]),
            _ => {}
        }
    }
    None
}

/// Plays a scene whose people come, walk, leave and come back, with ambient occlusion where
/// `occluded` says so.
fn come_and_go<B: FrameBuilder>(renderer: B, occluded: bool) {
    let mut world = World::build(renderer);
    if occluded {
        world.renderer.settings_mut().set_ao(Some(Ao::default()));
    }
    let mut mock = MockBackend::with_capabilities(Capabilities::MSAA_FLOAT16);
    let mut pipeline = None;
    for frame in 0..6 {
        let commands = world.step(&mut mock, frame == 0);
        assert_eq!(drawn(&commands, &mut pipeline), None);
    }
    assert_eq!(pipeline, None, "no capsules, no pipeline");

    world.capsules = walk(3, 0.0);
    let first = world.step(&mut mock, false);
    // The frame that asks for the pipelines draws the scene as before.
    assert_eq!(drawn(&first, &mut pipeline), None);
    assert!(pipeline.is_some());
    world.step(&mut mock, false);
    for step in 0..4 {
        world.capsules = walk(3, f64::from(step));
        let steady = world.step(&mut mock, false);
        assert_eq!(drawn(&steady, &mut pipeline), Some(3));
        for op in [
            Op::CreateRenderPipeline,
            Op::CreateTexture,
            Op::CreateBuffer,
            Op::CreateBindGroup,
        ] {
            assert_eq!(count(&steady, op), 0, "a walk makes nothing new: {op:?}");
        }
    }

    for people in [0, 2, 0, 1] {
        world.capsules = walk(people, 0.0);
        for frame in 0..4 {
            let commands = world.step(&mut mock, false);
            assert_eq!(count(&commands, Op::CreateRenderPipeline), 0);
            if occluded {
                assert_eq!(count(&commands, Op::CreateTexture), 0);
            }
            if frame > 0 {
                let capsules = (people > 0).then_some(people as u32);
                assert_eq!(drawn(&commands, &mut pipeline), capsules);
            }
        }
    }
}

#[test]
fn webgpu_builds_the_pipelines_of_capsules_that_come_and_go_once() {
    for occluded in [false, true] {
        let renderer = GpuDrivenRenderer::new(RendererConfig::default());
        come_and_go(renderer, occluded);
    }
}

#[test]
fn webgl2_builds_the_pipelines_of_capsules_that_come_and_go_once() {
    for occluded in [false, true] {
        let renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
        come_and_go(renderer, occluded);
    }
}
