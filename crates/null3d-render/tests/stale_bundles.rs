//! The recorded bundles of the WebGPU frame builder after a change of the canvas's samples. A
//! preset change moves the canvas between MSAA and FXAA, and the layouts change in one frame. A
//! view that waits for its pipelines in that frame must record its bundle once it draws again: the
//! old one names the old samples, the old pipelines and the old places of the draws. The same holds
//! for a shadow cascade that leaves the frame and comes back.
#![allow(clippy::disallowed_methods)] // Native job workers are threads.

mod common;

use std::collections::BTreeSet;

use common::{World, base_sphere, sun_shadow};
use null3d_core::scene::{Command, flags};
use null3d_gpu::caps::Capabilities;
use null3d_gpu::drawlist::{Op, format};
use null3d_gpu::mock::MockBackend;
use null3d_render::frame::{CanvasOutput, FrameBuilder};
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::materials::{Shading, feature};
use null3d_render::motion_blur::MotionBlur;
use null3d_render::outline::Outline;
use null3d_render::output::{Antialias, SceneColor};

#[test]
fn every_bundle_that_draws_was_recorded_after_the_change_of_the_samples() {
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
    // The views that draw only in some frames: motion, outline, tone and skin.
    world.renderer.allow_motion(true, true);
    let settings = world.renderer.settings_mut();
    settings.set_motion_blur(Some(MotionBlur::default()));
    settings.set_motion_blur_samples(8);
    settings.set_outline(Some(Outline::default()));
    settings.set_subsurface_taps(17);
    let sphere = base_sphere(0.5, [8, 6]);
    world.add_object_with(&sphere, Shading::Unlit, feature::NO_TONE_MAP);
    world.add_object_with(&sphere, Shading::Lit, feature::SUBSURFACE);
    let outlined = Command::set_flags(world.objects[0], flags::OUTLINED, flags::OUTLINED);
    let frame = world.frame;
    world.scene.apply_commands(&[outlined], frame).unwrap();

    let mut first: Option<BTreeSet<u32>> = None;
    for antialias in [
        Antialias::Fxaa,
        Antialias::Msaa,
        Antialias::Fxaa,
        Antialias::Msaa,
    ] {
        world.renderer.set_canvas_output(HDR, antialias);
        let (mut recorded, mut drawn) = (BTreeSet::new(), BTreeSet::new());
        for frame in 0..10 {
            // The page names the change in its first frame alone. The mock refuses a bundle of
            // other samples than its pass.
            for (op, operands) in world.step(&mut mock, frame == 0) {
                match op {
                    Op::BeginBundle => {
                        recorded.insert(operands[0]);
                    }
                    Op::ExecuteBundles if frame > 0 => {
                        drawn.extend(&operands[1..1 + operands[0] as usize]);
                    }
                    _ => {}
                }
            }
        }
        let old: Vec<_> = drawn.difference(&recorded).collect();
        assert!(old.is_empty(), "{antialias:?}: bundles {old:?} are old");
        let all = first.get_or_insert_with(|| drawn.clone());
        assert_eq!(*all, drawn, "{antialias:?}: every view draws again");
    }
    // The camera's view, two for the motion view, and one each for the outline, tone and skin views.
    let views = first.map_or(0, |drawn| drawn.len());
    assert!(views >= 6, "only {views} bundles draw");
}

#[test]
fn a_cascade_that_comes_back_records_what_changed_while_it_was_away() {
    let mut world = World::build(GpuDrivenRenderer::new(RendererConfig::default()));
    let mut mock = MockBackend::with_capabilities(Capabilities::MSAA_FLOAT16);
    world.cast_sun_shadows(4);
    for frame in 0..6 {
        world.step(&mut mock, frame == 0);
    }
    let settings = world.renderer.settings_mut();
    settings.set_sun_shadow(Some(sun_shadow(2)));
    world.step(&mut mock, false);
    // A new object moves the draws' places while cascades 2 and 3 are away.
    world.add_object(&base_sphere(0.5, [8, 9]), Shading::Lit);
    let (mut recorded, mut drawn) = (BTreeSet::new(), BTreeSet::new());
    for frame in 0..10 {
        if frame == 3 {
            // A light's own setting names no change of the structure.
            let settings = world.renderer.settings_mut();
            settings.set_sun_shadow(Some(sun_shadow(4)));
        }
        for (op, operands) in world.step(&mut mock, frame == 0) {
            match op {
                Op::BeginBundle => {
                    recorded.insert(operands[0]);
                }
                Op::ExecuteBundles => drawn.extend(&operands[1..1 + operands[0] as usize]),
                _ => {}
            }
        }
    }
    let old: Vec<_> = drawn.difference(&recorded).collect();
    assert!(old.is_empty(), "bundles {old:?} are old");
    assert!(drawn.len() >= 5, "only {drawn:?} draw");
}
