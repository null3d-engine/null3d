//! The depth prepass of both frame builders, checked through the mock backend and by decoding the
//! lists they record: each camera view draws its opaque objects' depth first, in the render pass
//! that then shades them, and the pairs whose depth the prepass cannot draw the same way shade as
//! they would without it. WebGPU replays a bundle of the depth template's prepass builds. WebGL2
//! draws the same calls twice, first with each shading pipeline's own build and the prepass bit.

mod common;

use std::collections::HashMap;

use common::{World, grid};
use null3d_gpu::drawlist::{Op, layout, permutation, state_flags, template, vertex};
use null3d_gpu::mock::MockBackend;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::FrameBuilder;
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::materials::{CustomShading, MapSlot, Shading, feature};
use null3d_render::mirror::Mirror;
use null3d_render::view::{View, ViewTarget};

/// A frame's operations with their operands.
type Commands = Vec<(Op, Vec<u32>)>;

/// What a pipeline draws, from the operands of the command that creates it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    /// The depth template's prepass build.
    Depth,
    /// A shading template's build with the prepass bit, which WebGL2 draws with that build's
    /// vertex shader alone.
    OwnVertexShader,
    /// A shading pipeline that draws only where the prepass found its depth.
    AfterPrepass,
    /// A shading pipeline that draws at the prepass's depth or nearer, and writes depth as it would
    /// without a prepass: a masked pair whose prepass keeps a fragment only where the mask keeps
    /// every sample of it.
    NearOrEqual,
    /// A shading pipeline that tests and writes depth as it would without the prepass.
    Shading,
}

/// Each pipeline that the commands create, by id.
fn pipelines(commands: &[(Op, Vec<u32>)]) -> HashMap<u32, Kind> {
    commands
        .iter()
        .filter(|(op, _)| *op == Op::CreateRenderPipeline)
        .map(|(_, o)| {
            let (template, bits, state) = (o[1], o[2], o[6]);
            let kind = if bits & permutation::PREPASS != 0 {
                assert_eq!(
                    state & (state_flags::NO_COLOR_WRITE | state_flags::DEPTH_EQUAL),
                    state_flags::NO_COLOR_WRITE
                );
                if template == template::SHADOW_DEPTH {
                    Kind::Depth
                } else {
                    Kind::OwnVertexShader
                }
            } else if state & state_flags::DEPTH_EQUAL != 0 {
                assert_eq!(
                    state & state_flags::NO_DEPTH_WRITE,
                    state_flags::NO_DEPTH_WRITE
                );
                Kind::AfterPrepass
            } else if state & state_flags::DEPTH_OR_EQUAL != 0 {
                assert_eq!(state & state_flags::NO_DEPTH_WRITE, 0);
                Kind::NearOrEqual
            } else {
                Kind::Shading
            };
            (o[0], kind)
        })
        .collect()
}

/// The world, with a masked object and a blended object besides its own, drawn by a builder with
/// the prepass or without it, after a first frame and a steady one that replay on the mock.
struct Frames {
    /// The pipelines that the first frame created.
    kinds: HashMap<u32, Kind>,
    /// The kinds of the pipelines that each bundle sets, by bundle id.
    bundles: HashMap<u32, Vec<Kind>>,
    /// The steady frame's commands.
    steady: Commands,
}

/// A custom material whose WGSL names the coverage that its mask tests, so its shadow caster and
/// its depth prepass have builds that test that alpha.
fn masked_custom() -> Shading {
    Shading::Custom(CustomShading {
        template: template::CUSTOM_FIRST,
        attributes: vertex::UV0,
        base_color: true,
        textures: 0,
        transmission: false,
        row_values: false,
        caster: true,
        object_ids: false,
        shapes_depth: false,
        unlit: false,
        reads_clock: true,
    })
}

/// The test world, with a masked object, a masked custom material's object and a blended object
/// besides its own, drawn by `renderer`.
fn world_with<B: FrameBuilder>(renderer: B) -> World<B> {
    let mut world = World::build(renderer);
    world.add_object_with(&grid(1, 1), Shading::Lit, feature::ALPHA_MASK);
    world.add_object_with(
        &grid(1, 1),
        masked_custom(),
        feature::ALPHA_MASK | feature::CASTER_COVERAGE,
    );
    world.add_object_with(&grid(1, 1), Shading::Unlit, feature::BLEND);
    world
}

fn frames(depth_prepass: bool) -> Frames {
    let config = RendererConfig {
        depth_prepass,
        ..RendererConfig::default()
    };
    let mut world = world_with(GpuDrivenRenderer::new(config));
    let mut mock = MockBackend::default();
    let first = world.step(&mut mock, true);
    let kinds = pipelines(&first);
    let mut bundles: HashMap<u32, Vec<Kind>> = HashMap::new();
    let mut recording = None;
    for (op, o) in &first {
        match op {
            Op::BeginBundle => recording = Some(o[0]),
            Op::EndBundle => recording = None,
            Op::SetPipeline if recording.is_some() => bundles
                .entry(recording.unwrap())
                .or_default()
                .push(kinds[&o[0]]),
            _ => {}
        }
    }
    let steady = world.step(&mut mock, false);
    Frames {
        kinds,
        bundles,
        steady,
    }
}

/// The commands of the first render pass of a list.
fn first_render_pass(commands: &[(Op, Vec<u32>)]) -> &[(Op, Vec<u32>)] {
    let begin = commands
        .iter()
        .position(|(op, _)| *op == Op::BeginRenderPass)
        .unwrap();
    let end = begin
        + commands[begin..]
            .iter()
            .position(|(op, _)| *op == Op::EndRenderPass)
            .unwrap();
    &commands[begin..end]
}

#[test]
fn the_camera_replays_its_depth_bundle_before_its_opaque_bundle_in_one_render_pass() {
    let Frames {
        kinds,
        bundles,
        steady,
    } = frames(true);
    let pass = first_render_pass(&steady);
    let executed: Vec<u32> = pass
        .iter()
        .filter(|(op, _)| *op == Op::ExecuteBundles)
        .map(|(_, o)| o[1])
        .collect();
    assert_eq!(
        executed.len(),
        2,
        "the depth bundle, then the opaque bundle"
    );
    // The depth bundle draws the solid objects with the depth template and the masked pairs with
    // their own template's build, which tests their mask. The opaque bundle shades the solid
    // buckets after the prepass, and draws the masked pairs, custom and standard, at the depth
    // that the prepass found or nearer.
    let depth = &bundles[&executed[0]];
    assert!(!depth.is_empty());
    assert!(depth.contains(&Kind::Depth));
    assert!(
        depth
            .iter()
            .all(|&kind| kind == Kind::Depth || kind == Kind::OwnVertexShader)
    );
    let opaque = &bundles[&executed[1]];
    assert!(opaque.contains(&Kind::AfterPrepass));
    assert!(opaque.contains(&Kind::NearOrEqual));
    assert!(!opaque.contains(&Kind::Shading));
    assert!(!opaque.contains(&Kind::Depth));
    // The blended object draws after both bundles, with a shading pipeline that tests depth as
    // it would without the prepass.
    let last_bundle = pass
        .iter()
        .rposition(|(op, _)| *op == Op::ExecuteBundles)
        .unwrap();
    let blended: Vec<Kind> = pass[last_bundle..]
        .iter()
        .filter(|(op, _)| *op == Op::SetPipeline)
        .map(|(_, o)| kinds[&o[0]])
        .collect();
    assert_eq!(blended, [Kind::Shading]);
}

#[test]
fn a_masked_custom_material_draws_its_own_depth_build_in_the_prepass_bundle() {
    let mut world = world_with(GpuDrivenRenderer::new(RendererConfig {
        depth_prepass: true,
        ..RendererConfig::default()
    }));
    let mut mock = MockBackend::default();
    let first = world.step(&mut mock, true);
    let steady = world.step(&mut mock, false);
    // The masked standard material draws its depth with its own build too, so both bind the
    // frame's group.
    check_depth_groups(&first);
    // The custom material's pipelines: the one that shades, and the one that draws its depth.
    let custom: Vec<(u32, Vec<u32>)> = first
        .iter()
        .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[1] == template::CUSTOM_FIRST)
        .map(|(_, o)| (o[0], o.clone()))
        .collect();
    let depth = custom
        .iter()
        .find(|(_, o)| o[2] & permutation::PREPASS != 0)
        .expect("the masked custom material has a depth prepass build");
    let shading = custom
        .iter()
        .find(|(_, o)| o[2] & permutation::PREPASS == 0)
        .expect("the masked custom material has a shading build");
    // The prepass build keeps the pair's mask, writes no color and draws the pair's own vertex
    // shader, and it writes depth for a fragment that the mask keeps whole. The shading then
    // draws at that depth or nearer, and writes depth as it would without a prepass.
    assert_eq!(depth.1[2], shading.1[2] | permutation::PREPASS);
    assert_eq!(
        depth.1[6] & (state_flags::NO_COLOR_WRITE | state_flags::ALPHA_TO_COVERAGE),
        state_flags::NO_COLOR_WRITE
    );
    assert_eq!(
        shading.1[6] & state_flags::DEPTH_OR_EQUAL,
        state_flags::DEPTH_OR_EQUAL
    );
    assert_eq!(shading.1[6] & state_flags::NO_DEPTH_WRITE, 0);
    let depth_id = depth.0;
    let kinds = pipelines(&first);
    let mut bundles: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut recording = None;
    for (op, o) in &first {
        match op {
            Op::BeginBundle => recording = Some(o[0]),
            Op::EndBundle => recording = None,
            Op::SetPipeline if recording.is_some() => {
                bundles.entry(recording.unwrap()).or_default().push(o[0])
            }
            _ => {}
        }
    }
    // It draws in the depth bundle, before the pass that shades it.
    let depth_bundle = bundles
        .iter()
        .find(|(_, ids)| ids.contains(&depth_id))
        .map(|(&bundle, _)| bundle)
        .expect("the depth build draws in a bundle");
    assert!(
        bundles[&depth_bundle]
            .iter()
            .all(|id| matches!(kinds[id], Kind::Depth | Kind::OwnVertexShader)),
        "the depth bundle holds no shading pipeline"
    );
    let pass = first_render_pass(&steady);
    let executed: Vec<u32> = pass
        .iter()
        .filter(|(op, _)| *op == Op::ExecuteBundles)
        .map(|(_, o)| o[1])
        .collect();
    assert_eq!(
        executed.first(),
        Some(&depth_bundle),
        "the depth bundle draws first"
    );
}

#[test]
fn a_masked_standard_material_draws_its_own_depth_build_in_the_prepass_bundle() {
    let mut world = World::build(GpuDrivenRenderer::new(RendererConfig {
        depth_prepass: true,
        ..RendererConfig::default()
    }));
    world.add_object_with(&grid(1, 1), Shading::Lit, feature::ALPHA_MASK);
    let mut mock = MockBackend::default();
    let first = world.step(&mut mock, true);
    let steady = world.step(&mut mock, false);
    // The masked standard material's pipelines include the one that draws its depth. The world's
    // own objects draw with the standard material too, without a mask.
    let masked: Vec<(u32, Vec<u32>)> = first
        .iter()
        .filter(|(op, o)| {
            *op == Op::CreateRenderPipeline
                && o[1] == template::INSTANCED_LIT
                && o[2] & permutation::ALPHA_MASK != 0
        })
        .map(|(_, o)| (o[0], o.clone()))
        .collect();
    let depth = masked
        .iter()
        .find(|(_, o)| o[2] & permutation::PREPASS != 0)
        .expect("the masked standard material has a depth prepass build");
    let shading = masked
        .iter()
        .find(|(_, o)| o[2] & permutation::PREPASS == 0)
        .expect("the masked standard material has a shading build");
    // The prepass draws the build that shades the pair, every bit kept, so it drops the fragments
    // that the shading drops. It writes no color. A pair with alpha to coverage then shades at
    // that depth or nearer and writes depth as it would without a prepass. A pair whose cut keeps
    // a fragment whole or not at all shades only at that depth.
    assert_eq!(depth.1[2], shading.1[2] | permutation::PREPASS);
    assert_eq!(
        depth.1[6] & (state_flags::NO_COLOR_WRITE | state_flags::ALPHA_TO_COVERAGE),
        state_flags::NO_COLOR_WRITE
    );
    let coverage = permutation::ALPHA_COVERAGE | permutation::SAMPLE_MASK;
    let after = if shading.1[2] & coverage != 0 {
        state_flags::DEPTH_OR_EQUAL
    } else {
        state_flags::DEPTH_EQUAL | state_flags::NO_DEPTH_WRITE
    };
    assert_eq!(
        shading.1[6]
            & (state_flags::DEPTH_OR_EQUAL
                | state_flags::DEPTH_EQUAL
                | state_flags::NO_DEPTH_WRITE),
        after
    );
    let depth_id = depth.0;
    let kinds = pipelines(&first);
    let mut bundles: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut recording = None;
    for (op, o) in &first {
        match op {
            Op::BeginBundle => recording = Some(o[0]),
            Op::EndBundle => recording = None,
            Op::SetPipeline if recording.is_some() => {
                bundles.entry(recording.unwrap()).or_default().push(o[0])
            }
            _ => {}
        }
    }
    // It draws in the depth bundle, before the pass that shades it.
    let depth_bundle = bundles
        .iter()
        .find(|(_, ids)| ids.contains(&depth_id))
        .map(|(&bundle, _)| bundle)
        .expect("the depth build draws in a bundle");
    assert!(
        bundles[&depth_bundle]
            .iter()
            .all(|id| matches!(kinds[id], Kind::Depth | Kind::OwnVertexShader)),
        "the depth bundle holds no shading pipeline"
    );
    let pass = first_render_pass(&steady);
    let executed: Vec<u32> = pass
        .iter()
        .filter(|(op, _)| *op == Op::ExecuteBundles)
        .map(|(_, o)| o[1])
        .collect();
    assert_eq!(
        executed.first(),
        Some(&depth_bundle),
        "the depth bundle draws first"
    );
}

#[test]
fn a_masked_custom_material_stays_out_of_the_prepass_without_a_build_for_its_mask() {
    let mut world = World::build(GpuDrivenRenderer::new(RendererConfig {
        depth_prepass: true,
        ..RendererConfig::default()
    }));
    // The material has no coverage function and sets no alpha, so its shader has no build that
    // tests the mask, and the pair stays out.
    world.add_object_with(&grid(1, 1), masked_custom(), feature::ALPHA_MASK);
    let mut mock = MockBackend::default();
    let first = world.step(&mut mock, true);
    let custom: Vec<&Vec<u32>> = first
        .iter()
        .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[1] == template::CUSTOM_FIRST)
        .map(|(_, o)| o)
        .collect();
    assert!(!custom.is_empty(), "the material draws");
    assert!(
        custom.iter().all(|o| o[2] & permutation::PREPASS == 0),
        "no depth prepass build"
    );
}

/// A custom material that the engine's template builds, as WGSL with a surface function gives it,
/// or a whole shader of the sketch's.
fn opaque_custom(template: u32, whole_shader: bool) -> Shading {
    Shading::Custom(CustomShading {
        template,
        attributes: vertex::UV0,
        base_color: !whole_shader,
        textures: 0,
        transmission: false,
        row_values: !whole_shader,
        caster: false,
        object_ids: false,
        shapes_depth: false,
        unlit: false,
        reads_clock: true,
    })
}

/// The first frame of `renderer`'s world with an object of each of the `materials`, a shading and
/// its feature bits.
fn first_frame<B: FrameBuilder>(renderer: B, materials: &[(Shading, u32)]) -> Commands {
    let mut world = World::build(renderer);
    for &(shading, features) in materials {
        world.add_object_with(&grid(1, 1), shading, features);
    }
    world.step(&mut MockBackend::default(), true)
}

/// The templates of the pipelines that the commands create with the prepass bit, which the prepass
/// and the occluders' pass draw with, in order.
fn depth_templates(commands: &[(Op, Vec<u32>)]) -> Vec<u32> {
    let mut templates: Vec<u32> = commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[2] & permutation::PREPASS != 0)
        .map(|(_, o)| o[1])
        .collect();
    templates.sort_unstable();
    templates
}

#[test]
fn custom_materials_that_keep_their_vertices_add_no_depth_pipeline_on_webgpu() {
    let still = |n| (opaque_custom(template::CUSTOM_FIRST + n, false), 0);
    for gpu_occlusion in [false, true] {
        let builder = || {
            GpuDrivenRenderer::new(RendererConfig {
                depth_prepass: true,
                gpu_occlusion,
                ..RendererConfig::default()
            })
        };
        // The mock replays each frame, so it also checks that a bundle binds the groups that the
        // depth template's pipeline reads. A standard object on the same mesh takes the same
        // depth pipelines as the custom ones.
        let standard = first_frame(builder(), &[(Shading::Lit, 0)]);
        let custom = first_frame(
            builder(),
            &[(Shading::Lit, 0), still(0), still(1), still(2)],
        );
        let depth = depth_templates(&custom);
        assert!(!depth.is_empty());
        assert_eq!(depth, depth_templates(&standard));
        assert!(depth.iter().all(|&t| t == template::SHADOW_DEPTH));
        let shading = pipelines(&custom)
            .values()
            .filter(|&&kind| kind == Kind::AfterPrepass)
            .count();
        let before = pipelines(&standard)
            .values()
            .filter(|&&kind| kind == Kind::AfterPrepass)
            .count();
        assert_eq!(
            shading,
            before + 3,
            "each custom material shades on its own"
        );
    }
}

#[test]
fn each_depth_draw_on_webgpu_waits_for_the_pipeline_that_shades_its_surface() {
    let still = |n| (opaque_custom(template::CUSTOM_FIRST + n, false), 0);
    let moves = (
        opaque_custom(template::CUSTOM_FIRST + 2, false),
        feature::MOVING_VERTICES,
    );
    let materials = [(Shading::Lit, 0), still(0), still(1), moves];
    for gpu_occlusion in [false, true] {
        let commands = first_frame(
            GpuDrivenRenderer::new(RendererConfig {
                depth_prepass: true,
                gpu_occlusion,
                ..RendererConfig::default()
            }),
            &materials,
        );
        check_depth_groups(&commands);
        let templates: HashMap<u32, (u32, bool)> = commands
            .iter()
            .filter(|(op, _)| *op == Op::CreateRenderPipeline)
            .map(|(_, o)| (o[0], (o[1], o[2] & permutation::PREPASS != 0)))
            .collect();
        // What the depth draws wait for, by the template that shades, and how often.
        let mut waits: HashMap<u32, usize> = HashMap::new();
        for (_, set) in commands.iter().filter(|(op, _)| *op == Op::SetPipeline) {
            let (own, depth) = templates[&set[0]];
            assert_eq!(set.len(), if depth { 2 } else { 1 }, "{set:?}");
            if !depth {
                continue;
            }
            let (shading, of_depth) = templates[&set[1]];
            assert!(!of_depth, "{set:?} waits for a pipeline that draws depth");
            assert!(own == shading || own == template::SHADOW_DEPTH);
            *waits.entry(shading).or_default() += 1;
        }
        // Each custom material's own pipeline, in the prepass and in the occluders' pass.
        let each = 1 + usize::from(gpu_occlusion);
        for n in 0..3 {
            assert_eq!(waits[&(template::CUSTOM_FIRST + n)], each, "{waits:?}");
        }
    }
}

/// Checks that each draw which writes depth alone in the bundles binds the layout that its pipeline
/// reads as its first group: the depth layout for the depth template, and the frame's for a
/// template that draws its own depth. A GPU refuses the frame otherwise.
fn check_depth_groups(commands: &[(Op, Vec<u32>)]) {
    let mut templates = HashMap::new();
    let mut layouts = HashMap::new();
    let (mut group, mut pipeline, mut checked) = (0, 0, 0);
    for (op, o) in commands {
        match op {
            Op::CreateRenderPipeline if o[2] & permutation::PREPASS != 0 => {
                templates.insert(o[0], o[1]);
            }
            Op::CreateBindGroup => {
                layouts.insert(o[0], o[1]);
            }
            Op::BeginBundle => (group, pipeline) = (0, 0),
            Op::SetBindGroup if o[0] == 0 => group = o[1],
            Op::SetPipeline => pipeline = o[0],
            Op::DrawIndexedIndirect => {
                let Some(&template) = templates.get(&pipeline) else {
                    continue;
                };
                let expected = if template == template::SHADOW_DEPTH {
                    layout::DEPTH
                } else {
                    layout::FRAME
                };
                assert_eq!(layouts[&group], expected, "template {template}");
                checked += 1;
            }
            _ => {}
        }
    }
    assert!(checked > 0, "no bundle draws depth");
}

#[test]
fn a_masked_custom_material_that_keeps_its_vertices_draws_its_own_depth_on_webgpu() {
    // The depth template cannot test the mask, so the pair's own build draws, and the mock checks
    // that the bundle binds the frame's group for it.
    let masked = (
        opaque_custom(template::CUSTOM_FIRST, false),
        feature::ALPHA_MASK | feature::CASTER_COVERAGE,
    );
    for gpu_occlusion in [false, true] {
        let commands = first_frame(
            GpuDrivenRenderer::new(RendererConfig {
                depth_prepass: true,
                gpu_occlusion,
                ..RendererConfig::default()
            }),
            &[masked],
        );
        check_depth_groups(&commands);
        // Its cuts hide nothing for certain, so the occluders' pass leaves it out.
        let own = depth_templates(&commands)
            .iter()
            .filter(|&&t| t == template::CUSTOM_FIRST)
            .count();
        assert_eq!(own, 1);
    }
}

#[test]
fn a_custom_material_that_places_its_own_vertices_draws_its_own_depth_on_webgpu() {
    let moves = (
        opaque_custom(template::CUSTOM_FIRST, false),
        feature::MOVING_VERTICES,
    );
    let whole = (opaque_custom(template::CUSTOM_FIRST + 1, true), 0);
    for gpu_occlusion in [false, true] {
        let commands = first_frame(
            GpuDrivenRenderer::new(RendererConfig {
                depth_prepass: true,
                gpu_occlusion,
                ..RendererConfig::default()
            }),
            &[moves, whole],
        );
        let depth = depth_templates(&commands);
        // One for the prepass, and with occlusion culling one for the occluders' pass.
        let each = 1 + usize::from(gpu_occlusion);
        for template in [template::CUSTOM_FIRST, template::CUSTOM_FIRST + 1] {
            assert_eq!(
                depth.iter().filter(|&&t| t == template).count(),
                each,
                "{depth:?}"
            );
        }
    }
}

#[test]
fn webgl2_draws_the_depth_of_every_custom_material_with_its_own_vertex_shader() {
    let commands = first_frame(
        CpuCulledRenderer::new(CpuCulledConfig {
            depth_prepass: true,
            ..CpuCulledConfig::default()
        }),
        &[(opaque_custom(template::CUSTOM_FIRST, false), 0)],
    );
    let depth = depth_templates(&commands);
    assert!(depth.contains(&template::CUSTOM_FIRST), "{depth:?}");
    assert!(!depth.contains(&template::SHADOW_DEPTH), "{depth:?}");
}

#[test]
fn without_the_prepass_no_pipeline_draws_depth_alone_or_tests_for_equal_depth() {
    let Frames { kinds, steady, .. } = frames(false);
    assert!(kinds.values().all(|&kind| kind == Kind::Shading));
    let pass = first_render_pass(&steady);
    let executed = pass
        .iter()
        .filter(|(op, _)| *op == Op::ExecuteBundles)
        .count();
    assert_eq!(executed, 1);
}

/// The first frame for an opaque custom material, whose fragment stage shapes its own depth or not.
fn custom_frame<B: FrameBuilder>(renderer: B, shapes_depth: bool) -> Commands {
    let mut world = World::build(renderer);
    let Shading::Custom(custom) = CustomShading::standard(template::CUSTOM_FIRST) else {
        unreachable!("the shading of a custom material");
    };
    let shading = Shading::Custom(CustomShading {
        shapes_depth,
        ..custom
    });
    world.add_object_with(&grid(1, 1), shading, 0);
    world.step(&mut MockBackend::default(), true)
}

/// The permutation bits and state of each pipeline that `commands` creates for the custom material.
fn custom_builds(commands: &Commands) -> Vec<(u32, u32)> {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[1] == template::CUSTOM_FIRST)
        .map(|(_, o)| (o[2], o[6]))
        .collect()
}

/// How many WebGPU depth draws in `commands` wait for the custom material's shading pipeline.
fn custom_depth_draws(commands: &Commands) -> usize {
    let pipelines: HashMap<u32, (u32, bool)> = commands
        .iter()
        .filter(|(op, _)| *op == Op::CreateRenderPipeline)
        .map(|(_, o)| (o[0], (o[1], o[2] & permutation::PREPASS != 0)))
        .collect();
    let shading = pipelines
        .iter()
        .filter(|(_, p)| p.0 == template::CUSTOM_FIRST && !p.1)
        .map(|(&id, _)| id)
        .collect::<Vec<_>>();
    assert_eq!(shading.len(), 1, "one custom shading pipeline");
    commands
        .iter()
        .filter(|(op, o)| *op == Op::SetPipeline && o.len() == 2 && o[1] == shading[0])
        .count()
}

/// A shader that discards pixels or writes its own depth has another depth than its triangles, so
/// nothing draws its depth with its vertex stage alone: neither the prepass nor the occluders' pass
/// of occlusion culling. A custom material that keeps its vertices shares the engine's depth
/// template on WebGPU, so its depth draws there wait for its shading pipeline.
#[test]
fn a_custom_shader_that_shapes_its_depth_stays_out_of_the_prepass_and_hides_nothing() {
    let gpu = |depth_prepass, gpu_occlusion, shapes_depth| {
        let config = RendererConfig {
            depth_prepass,
            gpu_occlusion,
            ..RendererConfig::default()
        };
        custom_frame(GpuDrivenRenderer::new(config), shapes_depth)
    };
    let cpu = |shapes_depth| {
        let config = CpuCulledConfig {
            depth_prepass: true,
            ..CpuCulledConfig::default()
        };
        custom_frame(CpuCulledRenderer::new(config), shapes_depth)
    };
    let after_prepass = state_flags::DEPTH_EQUAL | state_flags::NO_DEPTH_WRITE;
    for (depth_prepass, gpu_occlusion) in [(true, false), (false, true)] {
        let plain = gpu(depth_prepass, gpu_occlusion, false);
        let shaped = gpu(depth_prepass, gpu_occlusion, true);
        let plain_builds = custom_builds(&plain);
        assert_eq!(
            plain_builds
                .iter()
                .filter(|(bits, _)| bits & permutation::PREPASS != 0)
                .count(),
            0,
            "the shared depth template draws its depth: {plain_builds:?}"
        );
        assert_eq!(
            plain_builds
                .iter()
                .any(|(_, state)| state & after_prepass == after_prepass),
            depth_prepass,
            "the plain material shades after the prepass when there is one: {plain_builds:?}"
        );
        assert_eq!(
            custom_depth_draws(&plain),
            1,
            "one depth draw for the plain material"
        );
        let shaped_builds = custom_builds(&shaped);
        assert_eq!(
            shaped_builds.len(),
            1,
            "one build, which shades: {shaped_builds:?}"
        );
        let (bits, state) = shaped_builds[0];
        assert_eq!(bits & permutation::PREPASS, 0);
        assert_eq!(state & after_prepass, 0);
        assert_eq!(
            custom_depth_draws(&shaped),
            0,
            "no depth draw for the shaped material"
        );
    }
    let plain = custom_builds(&cpu(false));
    assert!(
        plain
            .iter()
            .any(|(bits, _)| bits & permutation::PREPASS != 0),
        "{plain:?}"
    );
    assert!(
        plain
            .iter()
            .any(|(_, state)| state & after_prepass == after_prepass),
        "{plain:?}"
    );
    let shaped = custom_builds(&cpu(true));
    assert_eq!(shaped.len(), 1, "one build, which shades: {shaped:?}");
    let (bits, state) = shaped[0];
    assert_eq!(bits & permutation::PREPASS, 0);
    assert_eq!(state & after_prepass, 0);
}

/// The first frame and a steady frame of the WebGL2 builder, with the prepass or without it.
fn webgl2_frames(depth_prepass: bool, multi_draw: bool) -> (Commands, Commands) {
    let mut world = world_with(CpuCulledRenderer::new(CpuCulledConfig {
        depth_prepass,
        multi_draw,
        ..CpuCulledConfig::default()
    }));
    let mut mock = MockBackend::default();
    let first = world.step(&mut mock, true);
    (first, world.step(&mut mock, false))
}

#[test]
fn webgl2_draws_the_depth_of_each_opaque_draw_with_its_own_vertex_shader_first() {
    for multi_draw in [true, false] {
        let (first, steady) = webgl2_frames(true, multi_draw);
        let kinds = pipelines(&first);
        let created: HashMap<u32, &[u32]> = first
            .iter()
            .filter(|(op, _)| *op == Op::CreateRenderPipeline)
            .map(|(_, o)| (o[0], o.as_slice()))
            .collect();
        let set: Vec<u32> = first_render_pass(&steady)
            .iter()
            .filter(|(op, _)| *op == Op::SetPipeline)
            .map(|(_, o)| o[0])
            .collect();
        let order: Vec<Kind> = set.iter().map(|id| kinds[id]).collect();
        // The prepass draws first, the masked draws among them. The opaque pass then shades the
        // solid draws only at the prepass's depth, and the masked ones at that depth or nearer
        // where alpha to coverage leaves an edge part covered.
        let shading = order
            .iter()
            .position(|&kind| kind != Kind::OwnVertexShader)
            .unwrap();
        assert!(shading > 0, "{order:?}");
        assert!(order[shading..].contains(&Kind::AfterPrepass));
        assert!(!order[shading..].contains(&Kind::OwnVertexShader));
        // The masked standard material and the masked custom material each draw a depth build
        // of their own in the prepass, with their mask's bit.
        for template in [template::INSTANCED_LIT, template::CUSTOM_FIRST] {
            let masked_depth = set[..shading].iter().any(|id| {
                let o = created[id];
                o[1] == template
                    && o[2] & (permutation::ALPHA_MASK | permutation::PREPASS)
                        == permutation::ALPHA_MASK | permutation::PREPASS
            });
            assert!(masked_depth, "no masked depth build of template {template}");
        }
        assert!(!order.contains(&Kind::Depth));
        // Each prepass pipeline is a build of a shading pipeline that draws after it, with the
        // prepass bit: the same template, bits and vertex format, so the same vertex shader.
        for id in &set[..shading] {
            let depth = created[id];
            let twin = set[shading..].iter().map(|id| created[id]).any(|o| {
                o[1] == depth[1]
                    && o[2] | permutation::PREPASS == depth[2]
                    && o[7] == depth[7]
                    && o[6] & (state_flags::DEPTH_EQUAL | state_flags::DEPTH_OR_EQUAL) != 0
            });
            assert!(twin, "no shading pipeline follows prepass pipeline {id}");
        }
    }
}

#[test]
fn webgl2_without_the_prepass_draws_each_opaque_draw_once() {
    let (first, _) = webgl2_frames(false, true);
    assert!(
        pipelines(&first)
            .values()
            .all(|&kind| kind == Kind::Shading)
    );
}

/// The kinds of the pipelines that a frame's first render pass draws with, in order: a mirror's,
/// which draws before the camera's. One object of the scene only casts shadows, which no view of
/// the scene draws.
fn mirror_kinds<B: FrameBuilder>(renderer: B) -> Vec<Kind> {
    let mut world = world_with(renderer);
    world.add_object_with(&grid(2, 2), Shading::Unlit, feature::ONLY_CASTS);
    let plane = Mirror::new([0.0, 0.0, 1.0], [0.0, 0.0, -9.0]).unwrap();
    let mirror = View::mirror(plane, Some(1), None).with_target(ViewTarget {
        whole: true,
        halvings: 1,
        ..ViewTarget::default()
    });
    let view = world.renderer.settings_mut().add_view(mirror).unwrap();
    let texture = world.show(view);
    world.add_object_with(&grid(2, 2), Shading::UnlitMap, 0);
    let materials = world.renderer.settings_mut().materials_mut();
    let floor = materials.len() - 1;
    materials
        .set_map(floor, MapSlot::BaseColor, texture, false)
        .unwrap();
    let mut mock = MockBackend::default();
    let first = world.step(&mut mock, true);
    let kinds = pipelines(&first);
    let mut bundles: HashMap<u32, Vec<Kind>> = HashMap::new();
    let mut recording = None;
    for (op, o) in &first {
        match op {
            Op::BeginBundle => recording = Some(o[0]),
            Op::EndBundle => recording = None,
            Op::SetPipeline => {
                if let Some(bundle) = recording {
                    bundles.entry(bundle).or_default().push(kinds[&o[0]]);
                }
            }
            _ => {}
        }
    }
    first_render_pass(&world.step(&mut mock, false))
        .iter()
        .flat_map(|(op, o)| match op {
            Op::ExecuteBundles => bundles[&o[1]].clone(),
            Op::SetPipeline => vec![kinds[&o[0]]],
            _ => Vec::new(),
        })
        .collect()
}

/// A mirror shades its objects without a depth prepass while the camera's view has one: each pair
/// that the prepass would draw takes a pipeline that writes its own depth, and a pair that stays
/// out of the prepass keeps its own.
#[test]
fn a_mirror_draws_each_object_once_while_the_camera_has_the_prepass() {
    let gpu = |mirror_prepass| {
        mirror_kinds(GpuDrivenRenderer::new(RendererConfig {
            depth_prepass: true,
            mirror_prepass,
            ..RendererConfig::default()
        }))
    };
    let cpu = |mirror_prepass| {
        mirror_kinds(CpuCulledRenderer::new(CpuCulledConfig {
            depth_prepass: true,
            mirror_prepass,
            ..CpuCulledConfig::default()
        }))
    };
    for (alone, with) in [(gpu(false), gpu(true)), (cpu(false), cpu(true))] {
        assert!(alone.contains(&Kind::NearOrEqual), "{alone:?}");
        assert!(alone.contains(&Kind::Shading), "{alone:?}");
        assert!(
            (alone.iter()).all(|kind| matches!(kind, Kind::NearOrEqual | Kind::Shading)),
            "{alone:?}"
        );
        assert!(with.contains(&Kind::AfterPrepass), "{with:?}");
        assert!(with.len() > alone.len(), "{with:?}");
    }
}
