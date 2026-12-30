//! The bind groups that the WebGL2 frame builder makes: each buffer range must lie inside its
//! buffer. The skin pass has a frame group of its own, which reads the camera's light textures and
//! its list of reflection probes; the lists hold a slot for each camera view, so a group that took
//! the skin view's place instead read past the lists and the draw failed.
#![allow(clippy::disallowed_methods)] // Native job workers are threads.

mod common;

use std::collections::HashMap;

use common::{World, base_sphere};
use null3d_gpu::caps::Capabilities;
use null3d_gpu::drawlist::{Op, format, layout as bind_layout, resource_kind, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::{CanvasOutput, FrameBuilder};
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::materials::{Shading, feature};
use null3d_render::output::{Antialias, SceneColor};

const HDR: SceneColor = SceneColor::from_format(format::RGBA16_FLOAT);

/// A canvas of HDR color with `antialias`.
fn canvas(antialias: Antialias) -> CanvasOutput {
    CanvasOutput {
        scene_color: HDR,
        antialias,
        transparent: false,
    }
}

/// A world of HDR color, where the subsurface blur draws.
fn scattering() -> World<CpuCulledRenderer> {
    with_skin(World::build(CpuCulledRenderer::new(CpuCulledConfig {
        canvas: canvas(Antialias::None),
        multi_draw: true,
        ..CpuCulledConfig::default()
    })))
}

/// Gives `world` the blur's quality setting, and an object whose material scatters light.
fn with_skin<B: FrameBuilder>(mut world: World<B>) -> World<B> {
    world.renderer.settings_mut().set_subsurface_taps(17);
    world.add_object_with(&base_sphere(0.5, [8, 6]), Shading::Lit, feature::SUBSURFACE);
    world
}

#[test]
fn every_bind_group_buffer_range_lies_inside_a_buffer_the_frame_made() {
    let mut world = scattering();
    let mut mock = MockBackend::default();
    let mut sizes: HashMap<u32, u32> = HashMap::new();
    let mut checked = 0;
    for _ in 0..3 {
        let commands = world.step(&mut mock, true);
        for (op, operands) in &commands {
            if *op == Op::CreateBuffer {
                sizes.insert(operands[0], operands[1]);
            }
        }
        for (op, operands) in &commands {
            if *op != Op::CreateBindGroup {
                continue;
            }
            let (group, layout) = (operands[0], operands[1]);
            for entry in operands[3..].as_chunks::<5>().0 {
                let [binding, kind, id, offset, size] =
                    [entry[0], entry[1], entry[2], entry[3], entry[4]];
                if kind != resource_kind::BUFFER || size == 0 {
                    continue;
                }
                let buffer = sizes.get(&id).unwrap_or_else(|| {
                    panic!("group {group} of layout {layout}, binding {binding}, names buffer {id}, which no frame made")
                });
                assert!(
                    offset + size <= *buffer,
                    "group {group} of layout {layout}, binding {binding}: the range {offset} plus {size} passes the buffer of {buffer} bytes"
                );
                checked += 1;
            }
        }
    }
    assert!(checked > 0, "the frames made no buffer ranges to check");
}

/// The templates of the blur's down step that the frame draws with, and the layouts of the groups
/// that it made for that step. The step reads the scene's depth, so both name the depth's samples.
fn down_steps(
    world: &mut World<GpuDrivenRenderer>,
    mock: &mut MockBackend,
    templates: &mut HashMap<u32, u32>,
) -> (Vec<u32>, Vec<u32>) {
    let (mut drawn, mut bound) = (Vec::new(), Vec::new());
    for (op, operands) in world.step(mock, true) {
        match op {
            Op::CreateRenderPipeline => {
                templates.insert(operands[0], operands[1]);
            }
            Op::SetPipeline => drawn.extend(templates.get(&operands[0]).filter(|name| {
                [
                    template::SUBSURFACE_COMPOSITE,
                    template::SUBSURFACE_COMPOSITE_MS,
                ]
                .contains(name)
            })),
            Op::CreateBindGroup
                if [
                    bind_layout::SUBSURFACE_COMPOSITE,
                    bind_layout::SUBSURFACE_COMPOSITE_MS,
                ]
                .contains(&operands[1]) =>
            {
                bound.push(operands[1]);
            }
            _ => {}
        }
    }
    (drawn, bound)
}

/// A preset change moves the canvas between MSAA and FXAA while the page runs. The blur's last step
/// reads the scene's depth, so on WebGPU it needs its other pipeline and its other bind group.
#[test]
fn the_blur_follows_a_change_of_the_depth_samples_both_ways() {
    let mut world = with_skin(World::build(GpuDrivenRenderer::new(RendererConfig {
        canvas: canvas(Antialias::Fxaa),
        ..RendererConfig::default()
    })));
    let mut mock = MockBackend::with_capabilities(
        Capabilities::MSAA_FLOAT16.union(Capabilities::RG11B10_RENDERABLE),
    );
    let mut templates = HashMap::new();
    for antialias in [
        Antialias::Fxaa,
        Antialias::Msaa,
        Antialias::Fxaa,
        Antialias::Msaa,
    ] {
        world.renderer.set_canvas_output(HDR, antialias);
        let (mut drawn, mut bound) = (Vec::new(), Vec::new());
        for _ in 0..4 {
            let (steps, groups) = down_steps(&mut world, &mut mock, &mut templates);
            drawn.extend(steps);
            bound.extend(groups);
        }
        let (step, layout) = if antialias == Antialias::Msaa {
            (
                template::SUBSURFACE_COMPOSITE_MS,
                bind_layout::SUBSURFACE_COMPOSITE_MS,
            )
        } else {
            (
                template::SUBSURFACE_COMPOSITE,
                bind_layout::SUBSURFACE_COMPOSITE,
            )
        };
        assert!(
            !drawn.is_empty() && drawn.iter().all(|&name| name == step),
            "{antialias:?}: the blur draws with templates {drawn:?}, not {step}"
        );
        assert!(
            !bound.is_empty() && bound.iter().all(|&made| made == layout),
            "{antialias:?}: the blur's groups have layouts {bound:?}, not {layout}"
        );
    }
}
