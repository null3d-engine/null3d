//! The transparent pass on both frame builders: objects and batch rows whose material blends leave
//! the opaque pass, and draw after it in the camera's render pass, farthest first, with a lower
//! render order before a higher one. Rows of a batch sort one by one, and neighbors in the sorted
//! order that share a bucket draw together. Checked through the mock backend, which rejects what a
//! real GPU would, and by decoding the lists: each blended mesh has its own index count, so the
//! order of the draws shows the order of the objects.

mod common;

use std::collections::HashMap;

use common::World;
use common::blended::{BOX, GRID, PLANE, add_blended, add_scene, blended_pair};
use common::skinned::column;
use common::{LENS, Rng, base_box, base_format, base_sphere, grid};
use null3d_core::animation::Play;
use null3d_core::cells::CELL_SIZE;
use null3d_core::handle::Handle;
use null3d_core::jobs::JobSystem;
use null3d_core::scene::{Command, flags};
use null3d_gpu::caps::Capabilities;
use null3d_gpu::drawlist::{Op, format, state_flags};
use null3d_gpu::mock::MockBackend;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::debug_view::DebugView;
use null3d_render::frame::{CanvasOutput, FrameBuilder, NO_MESH};
use null3d_render::geometry::box_geometry;
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig, sorted_instances};
use null3d_render::graph::ALL_LAYERS;
use null3d_render::materials::{Shading, feature};
use null3d_render::output::{Antialias, SceneColor};
use null3d_render::scope;
use null3d_render::still::MAX_SAMPLES;
use null3d_render::view::{CanvasRect, View, ViewId, ViewTarget};

/// The pipelines' state flags, by pipeline id, which the lists create.
#[derive(Default)]
struct States(HashMap<u32, u32>);

impl States {
    /// Notes the pipelines that a list creates, and returns each draw of a blended pipeline in the
    /// camera's render pass, outside bundles: its index count and its instances, in order.
    fn blended_draws(&mut self, commands: &[(Op, Vec<u32>)]) -> Vec<(u32, u32)> {
        let mut draws = Vec::new();
        let (mut pass, mut in_bundle, mut blended) = (0, false, false);
        for (op, o) in commands {
            match op {
                Op::CreateRenderPipeline => {
                    self.0.insert(o[0], o[6]);
                }
                Op::BeginRenderPass => pass += 1,
                Op::BeginBundle => in_bundle = true,
                Op::EndBundle => in_bundle = false,
                Op::SetPipeline if !in_bundle => {
                    blended = self.0[&o[0]] & state_flags::BLEND != 0;
                }
                Op::DrawIndexed if !in_bundle && blended && pass == 1 => draws.push((o[0], o[1])),
                _ => {}
            }
        }
        draws
    }

    /// True when a bundle sets a blended pipeline, which only the transparent pass may.
    fn bundles_blend(&self, commands: &[(Op, Vec<u32>)]) -> bool {
        let mut in_bundle = false;
        commands.iter().any(|(op, o)| match op {
            Op::BeginBundle => {
                in_bundle = true;
                false
            }
            Op::EndBundle => {
                in_bundle = false;
                false
            }
            Op::SetPipeline => in_bundle && self.0[&o[0]] & state_flags::BLEND != 0,
            _ => false,
        })
    }
}

/// Records a frame and replays it through the mock backend.
fn step<B: FrameBuilder>(world: &mut World<B>, mock: &mut MockBackend, structure_changed: bool) {
    world.record(structure_changed);
    mock.replay(world.renderer.list(world.frame).words())
        .unwrap();
    world.frame += 1;
}

fn check<B: FrameBuilder>(mut world: World<B>, name: &str) {
    let blended = add_scene(&mut world);
    let mut mock = MockBackend::default();
    let mut states = States::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    let commands = world.commands();
    let sphere = blended.sphere;
    // The far grid row, the box, the sphere, the two near grid rows together, then the plane.
    assert_eq!(
        states.blended_draws(&commands),
        [(GRID, 1), (BOX, 1), (sphere, 1), (GRID, 2), (PLANE, 1)],
        "{name}"
    );
    assert!(!states.bundles_blend(&commands), "{name}");
    let made: Vec<u32> = states.0.values().map(|&s| s & state_flags::BLEND).collect();
    for mode in [
        state_flags::BLEND_NORMAL,
        state_flags::BLEND_ADDITIVE,
        state_flags::BLEND_MULTIPLY,
    ] {
        assert!(made.contains(&mode), "{name}: blend {mode}");
    }
    world.frame = 2;

    // A higher render order draws the box last, at any depth.
    world
        .scene
        .apply_commands(
            &[Command::set_render_order(blended.box_object, 1.0)],
            world.frame,
        )
        .unwrap();
    step(&mut world, &mut mock, false);
    assert_eq!(
        states.blended_draws(&world_commands(&world)),
        [(GRID, 1), (sphere, 1), (GRID, 2), (PLANE, 1), (BOX, 1)],
        "{name}: render order"
    );

    // A grid row moved behind the camera leaves the pass, and the other near row draws alone.
    let rows = world.batches.get_mut(blended.batch).unwrap();
    rows.positions_mut()[5] = 40.0;
    rows.mark_dirty(1, 1).unwrap();
    step(&mut world, &mut mock, false);
    assert_eq!(
        states.blended_draws(&world_commands(&world)),
        [(GRID, 1), (sphere, 1), (GRID, 1), (PLANE, 1), (BOX, 1)],
        "{name}: culled row"
    );

    // In the normals view nothing blends, so the pass sorts no rows, and keeps none of the frame
    // before.
    assert!(
        world
            .renderer
            .settings_mut()
            .set_debug_view(DebugView::Normals)
    );
    step(&mut world, &mut mock, true);
    assert_eq!(
        states.blended_draws(&world_commands(&world)),
        [],
        "{name}: normals view"
    );

    // Once the last blended object and batch are gone, the pass sorts no rows either.
    assert!(world.renderer.settings_mut().set_debug_view(DebugView::Lit));
    let gone = blended.objects.map(Command::destroy);
    world.scene.apply_commands(&gone, world.frame).unwrap();
    world
        .batches
        .destroy(blended.batch, world.frame, world.scene.cell_table_mut())
        .unwrap();
    step(&mut world, &mut mock, true);
    assert_eq!(
        states.blended_draws(&world_commands(&world)),
        [],
        "{name}: nothing blends"
    );
}

/// The commands of the frame that recorded last.
fn world_commands<B: FrameBuilder>(world: &World<B>) -> Vec<(Op, Vec<u32>)> {
    let frame = world.frame - 1;
    null3d_gpu::drawlist::decode(world.renderer.list(frame).words())
        .map(|c| {
            let c = c.unwrap();
            (c.op, c.operands.to_vec())
        })
        .collect()
}

#[test]
fn blended_objects_draw_back_to_front_after_the_opaque_ones_on_webgpu() {
    check(World::new(), "WebGPU");
}

#[test]
fn blended_objects_draw_back_to_front_after_the_opaque_ones_on_webgl2() {
    let config = CpuCulledConfig {
        multi_draw: false,
        ..CpuCulledConfig::default()
    };
    check(World::build(CpuCulledRenderer::new(config)), "WebGL2");
}

#[test]
fn multi_draw_joins_the_sorted_draws_of_one_pipeline_in_one_call() {
    let config = CpuCulledConfig {
        multi_draw: true,
        ..CpuCulledConfig::default()
    };
    let mut world = World::build(CpuCulledRenderer::new(config));
    add_scene(&mut world);
    world.record(true);
    MockBackend::default()
        .replay(world.renderer.list(1).words())
        .unwrap();
    let commands = world.commands();
    // Each run draws with another pipeline than its neighbors', so each is a call of its own.
    let mut states = States::default();
    states.blended_draws(&commands);
    let mut blended = false;
    let calls = commands
        .iter()
        .filter(|(op, o)| {
            if *op == Op::SetPipeline {
                blended = states.0[&o[0]] & state_flags::BLEND != 0;
            }
            *op == Op::MultiDrawIndexed && blended
        })
        .count();
    assert_eq!(calls, 5);
}

/// Each draw of the camera's transparent pass, outside bundles: its index count, its instances,
/// and the faces that its pipeline culls.
fn blended_faces(commands: &[(Op, Vec<u32>)]) -> Vec<(u32, u32, u32)> {
    let faces = state_flags::CULL_NONE | state_flags::CULL_FRONT;
    let mut states = HashMap::new();
    let (mut pass, mut in_bundle, mut state) = (0, false, 0);
    let mut draws = Vec::new();
    for (op, o) in commands {
        match op {
            Op::CreateRenderPipeline => {
                states.insert(o[0], o[6]);
            }
            Op::BeginRenderPass => pass += 1,
            Op::BeginBundle => in_bundle = true,
            Op::EndBundle => in_bundle = false,
            Op::SetPipeline if !in_bundle => state = states[&o[0]],
            Op::DrawIndexed if !in_bundle && state & state_flags::BLEND != 0 && pass == 1 => {
                draws.push((o[0], o[1], state & faces));
            }
            _ => {}
        }
    }
    draws
}

/// A double-sided box that blends draws its back faces, then its front faces, as three.js draws
/// it. With `forceSinglePass` a sphere draws once with both faces, and a batch of double-sided
/// grids draws each run's back faces before its front faces.
fn check_faces<B: FrameBuilder>(mut world: World<B>, name: &str) {
    let both = feature::DOUBLE_SIDED;
    let box_mesh = base_format(box_geometry(1.0, 1.0, 1.0, [1, 1, 1]).unwrap());
    let sphere_mesh = base_sphere(0.5, [8, 6]);
    let sphere = sphere_mesh.indices.len() as u32;
    let (mesh, material) = blended_pair(&mut world, &box_mesh, both);
    add_blended(&mut world, mesh, material, -5.0);
    let (mesh, material) = blended_pair(&mut world, &sphere_mesh, both | feature::SINGLE_PASS);
    add_blended(&mut world, mesh, material, 0.0);
    let (mesh, material) = blended_pair(&mut world, &grid(2, 2), both);
    let batch = world
        .batches
        .create(2, false, false, mesh, material, 1.5)
        .unwrap();
    let rows = world.batches.get_mut(batch).unwrap();
    rows.positions_mut()
        .copy_from_slice(&[0.0, 0.0, 2.0, 0.0, 0.0, 3.0]);
    rows.set_active_count(2).unwrap();
    world.record(true);
    MockBackend::default()
        .replay(world.renderer.list(1).words())
        .unwrap();
    let (back, front, none) = (state_flags::CULL_FRONT, 0, state_flags::CULL_NONE);
    let draws = blended_faces(&world.commands());
    let expected = [
        (BOX, 1, back),
        (BOX, 1, front),
        (sphere, 1, none),
        (GRID, 2, back),
        (GRID, 2, front),
    ];
    assert_eq!(draws, expected, "{name}");
}

#[test]
fn double_sided_blended_meshes_draw_back_faces_first_on_webgpu() {
    check_faces(World::new(), "WebGPU");
}

#[test]
fn double_sided_blended_meshes_draw_back_faces_first_on_webgl2() {
    let config = CpuCulledConfig {
        multi_draw: false,
        ..CpuCulledConfig::default()
    };
    check_faces(World::build(CpuCulledRenderer::new(config)), "WebGL2");
}

/// The records offset that each draw of the camera's transparent pass binds, outside bundles.
fn blended_records(commands: &[(Op, Vec<u32>)]) -> Vec<u32> {
    let mut states = HashMap::new();
    let (mut pass, mut in_bundle, mut state, mut records) = (0, false, 0, 0);
    let mut offsets = Vec::new();
    for (op, o) in commands {
        match op {
            Op::CreateRenderPipeline => {
                states.insert(o[0], o[6]);
            }
            Op::BeginRenderPass => pass += 1,
            Op::BeginBundle => in_bundle = true,
            Op::EndBundle => in_bundle = false,
            Op::SetPipeline if !in_bundle => state = states[&o[0]],
            Op::SetBindGroup if !in_bundle && o[0] == 1 && o[2] == 1 => records = o[3],
            Op::DrawIndexed if !in_bundle && state & state_flags::BLEND != 0 && pass == 1 => {
                offsets.push(records);
            }
            _ => {}
        }
    }
    offsets
}

/// On WebGL2 a run's front faces draw from the records of its back faces, so each run writes one
/// aligned block of records, not two.
#[test]
fn a_runs_front_faces_reuse_the_records_of_its_back_faces_on_webgl2() {
    let config = CpuCulledConfig {
        multi_draw: false,
        ..CpuCulledConfig::default()
    };
    let mut world = World::build(CpuCulledRenderer::new(config));
    let box_mesh = base_format(box_geometry(1.0, 1.0, 1.0, [1, 1, 1]).unwrap());
    // Two materials, so the boxes sort into two runs.
    for z in [-5.0, 0.0] {
        let (mesh, material) = blended_pair(&mut world, &box_mesh, feature::DOUBLE_SIDED);
        add_blended(&mut world, mesh, material, z);
    }
    world.record(true);
    MockBackend::default()
        .replay(world.renderer.list(1).words())
        .unwrap();
    let offsets = blended_records(&world.commands());
    assert_eq!(offsets.len(), 4, "two runs, each in two draws");
    assert_eq!(
        offsets[0], offsets[1],
        "the far box's two draws share their records"
    );
    assert_eq!(
        offsets[2], offsets[3],
        "the near box's two draws share their records"
    );
    assert_ne!(offsets[1], offsets[2], "each run has records of its own");
}

/// Each recorded pass carries the scope of the step that it records, which the page names in the
/// stats overlay and a feature adds up.
#[test]
fn each_pass_names_the_step_that_it_records() {
    let mut world = World::new();
    add_scene(&mut world);
    world.record(true);
    MockBackend::default()
        .replay(world.renderer.list(1).words())
        .unwrap();
    let commands = world.commands();
    let render: Vec<u32> = commands
        .iter()
        .filter(|(op, _)| *op == Op::BeginRenderPass)
        .map(|(_, o)| if o.len() == 12 { o[11] } else { o[10] })
        .collect();
    // The scene's opaque and blended objects share one GPU render pass, which is the opaque step.
    assert!(
        render.contains(&scope::of(scope::OPAQUE, 0)),
        "an opaque pass: {render:?}"
    );
    let compute: Vec<u32> = commands
        .iter()
        .filter(|(op, _)| *op == Op::BeginComputePass)
        .map(|(_, o)| o[1])
        .collect();
    // The frame's compute work shares one pass, which the first step names.
    assert!(
        !compute.is_empty(),
        "a frame with GPU culling draws a compute pass"
    );
    // Every pass names a step: none is left unattributed in a frame of one view.
    assert!(render.iter().all(|&id| id != scope::NONE), "{render:?}");
    assert!(compute.iter().all(|&id| id != scope::NONE), "{compute:?}");
}

/// Each render pass of a list, by its GPU scope, with the index counts that it draws outside
/// bundles and the number of full-screen triangles that it draws.
fn passes_by_scope(commands: &[(Op, Vec<u32>)]) -> Vec<(u32, Vec<u32>, usize)> {
    let mut passes: Vec<(u32, Vec<u32>, usize)> = Vec::new();
    let mut in_bundle = false;
    for (op, o) in commands {
        match op {
            Op::BeginRenderPass => {
                let code = if o.len() == 12 { o[11] } else { o[10] };
                passes.push((code, Vec::new(), 0));
            }
            Op::BeginBundle => in_bundle = true,
            Op::EndBundle => in_bundle = false,
            Op::DrawIndexed if !in_bundle => {
                if let Some(pass) = passes.last_mut() {
                    pass.1.push(o[0]);
                }
            }
            Op::Draw if o[0] == 3 && o[1] == 1 => {
                if let Some(pass) = passes.last_mut() {
                    pass.2 += 1;
                }
            }
            _ => {}
        }
    }
    passes
}

/// A blended material that asks for the one-sample layer draws there, and only there, once the
/// layer's pipelines are built, while another blended material keeps the transparent pass. The
/// layer has a render pass of its own, and its composite draws in the transparent one. The mock
/// backend checks that each pipeline fits the targets of the render pass it draws in.
fn check_single_layer<B: FrameBuilder>(mut world: World<B>, name: &str) {
    let sphere_mesh = base_sphere(0.5, [8, 6]);
    let sphere = sphere_mesh.indices.len() as u32;
    let (mesh, material) = blended_pair(&mut world, &sphere_mesh, 0);
    world
        .renderer
        .settings_mut()
        .materials_mut()
        .set_single_layer(material - 1, true)
        .unwrap();
    add_blended(&mut world, mesh, material, 0.0);
    let box_mesh = base_format(box_geometry(1.0, 1.0, 1.0, [1, 1, 1]).unwrap());
    let (mesh, material) = blended_pair(&mut world, &box_mesh, 0);
    add_blended(&mut world, mesh, material, -5.0);
    let mut mock = MockBackend::default();
    step(&mut world, &mut mock, true);
    // Until the layer's pipelines are built, the sphere blends in the transparent pass.
    let first = passes_by_scope(&world_commands(&world));
    assert!(
        first.iter().all(|(code, ..)| *code != scope::SINGLE),
        "{name}: {first:?}"
    );
    assert!(
        first.iter().any(|(_, draws, _)| draws.contains(&sphere)),
        "{name}: the sphere draws before the layer is built"
    );
    for _ in 0..3 {
        step(&mut world, &mut mock, false);
    }
    let passes = passes_by_scope(&world_commands(&world));
    let layer: Vec<_> = passes
        .iter()
        .filter(|(code, ..)| *code == scope::SINGLE)
        .collect();
    assert_eq!(layer.len(), 1, "{name}: {passes:?}");
    let (_, draws, copies) = layer[0];
    assert_eq!(draws, &[sphere], "{name}: the layer draws the sphere alone");
    assert_eq!(*copies, 1, "{name}: the layer copies the depth first");
    let transparent = passes
        .iter()
        .position(|(code, ..)| *code == scope::of(scope::TRANSPARENT, 0))
        .expect("a transparent render pass");
    let at_layer = passes
        .iter()
        .position(|(code, ..)| *code == scope::SINGLE)
        .unwrap();
    assert!(
        at_layer < transparent,
        "{name}: the layer draws before the transparent pass"
    );
    let (_, draws, composites) = &passes[transparent];
    assert!(draws.contains(&BOX), "{name}: {draws:?}");
    assert!(!draws.contains(&sphere), "{name}: {draws:?}");
    assert_eq!(*composites, 1, "{name}: the composite joins the pass");
}

#[test]
fn a_material_of_the_one_sample_layer_draws_in_it_on_webgpu() {
    check_single_layer(World::new(), "WebGPU");
}

/// Without multi-draw, each WebGL2 draw names its index count, as the check reads it.
#[test]
fn a_material_of_the_one_sample_layer_draws_in_it_on_webgl2() {
    let config = CpuCulledConfig {
        multi_draw: false,
        ..CpuCulledConfig::default()
    };
    check_single_layer(World::build(CpuCulledRenderer::new(config)), "WebGL2");
}

// ---------------------------------------------------------------------------------------------
// The sorted instance upload: a frame writes the buffer only when its bytes would differ.

/// True when a frame's list writes `buffer`.
fn wrote(commands: &[(Op, Vec<u32>)], buffer: u32) -> bool {
    commands
        .iter()
        .any(|(op, o)| *op == Op::WriteBuffer && o[0] == buffer)
}

/// True when a frame's list makes `buffer` again.
fn made_again(commands: &[(Op, Vec<u32>)], buffer: u32) -> bool {
    commands
        .iter()
        .any(|(op, o)| *op == Op::CreateBuffer && o[0] == buffer)
}

/// Adds a camera at `position` and a view that draws it into the top right quarter of the canvas.
fn add_second_view(world: &mut World, position: [f32; 3]) -> ViewId {
    let camera = world.scene.reserve().unwrap();
    world.scene.set_position(camera, position).unwrap();
    world
        .scene
        .apply_commands(
            &[Command::create(
                camera,
                Handle::NONE,
                NO_MESH,
                flags::VISIBLE,
            )],
            world.frame,
        )
        .unwrap();
    let rect = CanvasRect {
        x: 0.5,
        y: 0.0,
        width: 0.5,
        height: 0.5,
    };
    let view = View::new(camera, LENS, ALL_LAYERS).with_target(ViewTarget {
        rect: Some(rect),
        ..ViewTarget::default()
    });
    world.renderer.settings_mut().add_view(view).unwrap()
}

/// Records the world's frames until a frame after a write writes no sorted instances, and returns
/// the bytes of the last write.
fn settle(world: &mut World, mock: &mut MockBackend, frames: u32) -> Vec<u8> {
    let mut written = Vec::new();
    for k in 0..frames {
        world.step(mock, k == 0);
        let bytes = world
            .renderer
            .captured_sorted_instances(ViewId::CAMERA)
            .to_vec();
        if !bytes.is_empty() {
            written = bytes;
        } else if !written.is_empty() {
            break;
        }
    }
    written
}

#[test]
fn a_large_still_row_set_writes_once_and_then_skips() {
    // The job workers cull and sort a large set of rows, which a still camera must order the same
    // way every frame; otherwise the items would change and nothing would be saved.
    let workers: &'static JobSystem = Box::leak(Box::new(JobSystem::new(4)));
    let mut world = World::new();
    world.workers = Some(workers);
    let (mesh, material) = blended_pair(&mut world, &grid(1, 1), 0);
    let count = 20_000;
    let batch = world
        .batches
        .create(count, false, false, mesh, material, 1.0)
        .unwrap();
    let mut rng = Rng::new(11);
    let rows = world.batches.get_mut(batch).unwrap();
    for row in 0..count as usize {
        let position = [rng.range(-30.0, 30.0), 0.0, rng.range(-60.0, 10.0)];
        rows.positions_mut()[row * 3..row * 3 + 3].copy_from_slice(&position);
    }
    rows.set_active_count(count).unwrap();
    let mut mock = MockBackend::default();
    let buffer = sorted_instances(ViewId::CAMERA);
    world.renderer.capture_sorted_instances(true);

    world.step(&mut mock, true);
    let bytes = world
        .renderer
        .captured_sorted_instances(ViewId::CAMERA)
        .len();
    assert!(bytes > 0, "the batch shows");
    assert_eq!(bytes % 64, 0, "{bytes} bytes of 64-byte instances");
    for k in 0..10 {
        let commands = world.step(&mut mock, false);
        assert!(
            !wrote(&commands, buffer),
            "frame {k}: the sort repeats, so the pass writes nothing"
        );
    }
}

#[test]
fn a_still_camera_over_blended_rows_writes_the_sorted_instances_once() {
    let mut world = World::new();
    let blended = add_scene(&mut world);
    let mut mock = MockBackend::default();
    let buffer = sorted_instances(ViewId::CAMERA);
    world.renderer.capture_sorted_instances(true);

    let commands = world.step(&mut mock, true);
    assert!(wrote(&commands, buffer), "the first frame writes");
    let mut bytes = world
        .renderer
        .captured_sorted_instances(ViewId::CAMERA)
        .to_vec();
    assert_eq!(bytes.len(), 6 * 64, "one instance for each visible row");
    for k in 0..12 {
        let commands = world.step(&mut mock, false);
        assert!(
            !wrote(&commands, buffer),
            "frame {k}: a still camera writes no instances"
        );
        assert!(
            !made_again(&commands, buffer),
            "frame {k}: nor makes the buffer"
        );
        assert!(
            world
                .renderer
                .captured_sorted_instances(ViewId::CAMERA)
                .is_empty()
        );
    }

    // A row moves: its matrix changes, so the pass writes the whole buffer again.
    let rows = world.batches.get_mut(blended.batch).unwrap();
    rows.positions_mut()[4] = -6.0;
    rows.mark_dirty(1, 1).unwrap();
    let commands = world.step(&mut mock, false);
    assert!(wrote(&commands, buffer), "a moved row writes");
    let moved = world
        .renderer
        .captured_sorted_instances(ViewId::CAMERA)
        .to_vec();
    assert_ne!(moved, bytes, "the moved row's bytes differ");
    let commands = world.step(&mut mock, false);
    assert!(!wrote(&commands, buffer), "and then it is still again");

    // A row moves across the view at the same depth: the items keep their order, and only its
    // matrix changes.
    let rows = world.batches.get_mut(blended.batch).unwrap();
    rows.positions_mut()[3] = 1.5;
    rows.mark_dirty(1, 1).unwrap();
    let commands = world.step(&mut mock, false);
    assert!(
        wrote(&commands, buffer),
        "a row moving across the view writes"
    );
    let commands = world.step(&mut mock, false);
    assert!(!wrote(&commands, buffer), "and then it is still again");

    // An object moves across the view at the same depth, which its world row records.
    world
        .scene
        .set_position(blended.objects[1], [1.5, 0.0, 0.0])
        .unwrap();
    let commands = world.step(&mut mock, false);
    assert!(
        wrote(&commands, buffer),
        "an object moving across the view writes"
    );
    let commands = world.step(&mut mock, false);
    assert!(!wrote(&commands, buffer), "and then it is still again");

    // The active count changes which rows draw.
    let rows = world.batches.get_mut(blended.batch).unwrap();
    rows.set_active_count(2).unwrap();
    let commands = world.step(&mut mock, false);
    assert!(wrote(&commands, buffer), "a shorter active count writes");
    bytes = world
        .renderer
        .captured_sorted_instances(ViewId::CAMERA)
        .to_vec();
    assert_eq!(bytes.len(), 5 * 64, "one row left the pass");
    let rows = world.batches.get_mut(blended.batch).unwrap();
    rows.set_active_count(3).unwrap();
    let commands = world.step(&mut mock, false);
    assert!(wrote(&commands, buffer), "so does a longer one");

    // A hidden object leaves the pass, and showing it again writes.
    world
        .scene
        .apply_commands(
            &[Command::set_visible(blended.objects[2], false)],
            world.frame,
        )
        .unwrap();
    let commands = world.step(&mut mock, false);
    assert!(wrote(&commands, buffer), "a hidden object writes");
    world
        .scene
        .apply_commands(
            &[Command::set_visible(blended.objects[2], true)],
            world.frame,
        )
        .unwrap();
    let commands = world.step(&mut mock, false);
    assert!(wrote(&commands, buffer), "showing it again writes");
    let commands = world.step(&mut mock, false);
    assert!(!wrote(&commands, buffer), "and then it is still again");
}

#[test]
fn a_camera_moving_along_its_axis_rewrites_the_instances_with_the_same_items() {
    let mut world = World::new();
    add_scene(&mut world);
    let mut mock = MockBackend::default();
    let buffer = sorted_instances(ViewId::CAMERA);
    world.renderer.capture_sorted_instances(true);
    let bytes = settle(&mut world, &mut mock, 4);

    // The blended rows lie on the camera's axis, so a camera that moves along the axis keeps
    // their order and their items, and moves every cell offset.
    for k in 1..=5 {
        world
            .scene
            .set_position(world.camera, [0.0, 0.0, 20.0 - 0.25 * k as f32])
            .unwrap();
        let commands = world.step(&mut mock, false);
        assert!(
            wrote(&commands, buffer),
            "step {k}: a camera moving along its axis writes"
        );
        let next = world
            .renderer
            .captured_sorted_instances(ViewId::CAMERA)
            .to_vec();
        assert_ne!(next, bytes, "step {k}: the offsets moved the bytes");
    }
}

#[test]
fn a_material_swap_rewrites_the_instances() {
    let mut world = World::new();
    let blended = add_scene(&mut world);
    let mut mock = MockBackend::default();
    let buffer = sorted_instances(ViewId::CAMERA);
    world.renderer.capture_sorted_instances(true);
    let bytes = settle(&mut world, &mut mock, 4);

    let swapped = world
        .renderer
        .settings_mut()
        .materials_mut()
        .create(
            Shading::Unlit,
            feature::BLEND | feature::ADDITIVE,
            [0.2, 0.9, 0.4, 0.5],
        )
        .unwrap()
        + 1;
    world
        .scene
        .apply_commands(
            &[Command::set_material(blended.box_object, swapped)],
            world.frame,
        )
        .unwrap();
    let commands = world.step(&mut mock, true);
    assert!(wrote(&commands, buffer), "a material swap writes");
    let after = world
        .renderer
        .captured_sorted_instances(ViewId::CAMERA)
        .to_vec();
    assert_ne!(after, bytes, "the instance names another material");
    let commands = world.step(&mut mock, false);
    assert!(!wrote(&commands, buffer), "and then it is still again");
}

#[test]
fn an_origin_shift_rewrites_the_instances_with_an_unchanged_sort() {
    let mut world = World::new();
    let blended = add_scene(&mut world);
    let mut mock = MockBackend::default();
    let buffer = sorted_instances(ViewId::CAMERA);
    world.renderer.capture_sorted_instances(true);
    settle(&mut world, &mut mock, 4);

    // Move the camera, every blended object and the batch one cell along the view's axis. Their
    // order and their bytes relative to the camera stay; the cells and their offsets change.
    let shift = CELL_SIZE;
    world
        .scene
        .set_position(world.camera, [0.0, 0.0, 20.0 + shift])
        .unwrap();
    for (object, z) in blended.objects.iter().zip([-5.0, 0.0, 5.0]) {
        world
            .scene
            .set_position(*object, [0.0, 0.0, z + shift])
            .unwrap();
    }
    world
        .batches
        .get_mut(blended.batch)
        .unwrap()
        .set_origin([0.0, 0.0, f64::from(shift)]);
    let commands = world.step(&mut mock, false);
    assert!(wrote(&commands, buffer), "an origin shift writes");
    let commands = world.step(&mut mock, false);
    assert!(!wrote(&commands, buffer), "and then it is still again");
}

#[test]
fn a_buffer_made_again_is_written_with_the_same_visible_items() {
    let mut world = World::new();
    add_scene(&mut world);
    let mut mock = MockBackend::default();
    let buffer = sorted_instances(ViewId::CAMERA);
    world.renderer.capture_sorted_instances(true);
    let before = settle(&mut world, &mut mock, 4);

    // Add blended objects outside the view. They raise the row count, so the buffer must be made
    // again, while the same rows stay visible and their instances stay the same bytes.
    let (mesh, material) = blended_pair(&mut world, &base_box(), 0);
    let mut remade = false;
    for k in 0..12 {
        add_blended(&mut world, mesh, material, -500.0 - k as f32);
        let commands = world.step(&mut mock, true);
        if made_again(&commands, buffer) {
            remade = true;
            assert!(
                wrote(&commands, buffer),
                "frame {k}: a buffer made again is written"
            );
            let after = world
                .renderer
                .captured_sorted_instances(ViewId::CAMERA)
                .to_vec();
            assert_eq!(
                after, before,
                "frame {k}: the same rows write the same bytes"
            );
        }
        // A frame that made no buffer may still write, because a new object rebuilds the layout.
        // The next frame, however, has nothing new to write.
        let commands = world.step(&mut mock, false);
        assert!(
            !wrote(&commands, buffer),
            "frame {k}: the pass is still again"
        );
        if remade {
            break;
        }
    }
    assert!(remade, "the row count outgrew the buffer");
    let commands = world.step(&mut mock, false);
    assert!(!wrote(&commands, buffer));
}

#[test]
fn a_gpu_that_starts_again_writes_the_instances() {
    let mut world = World::new();
    add_scene(&mut world);
    let mut mock = MockBackend::default();
    let buffer = sorted_instances(ViewId::CAMERA);
    world.renderer.capture_sorted_instances(true);
    settle(&mut world, &mut mock, 4);

    world.renderer.reset_gpu();
    let commands = world.step(&mut mock, true);
    assert!(
        made_again(&commands, buffer),
        "the new device makes the buffer"
    );
    assert!(
        wrote(&commands, buffer),
        "the first frame of the new device writes"
    );
    let commands = world.step(&mut mock, false);
    assert!(!wrote(&commands, buffer), "and then it is still again");
}

#[test]
fn a_resize_writes_no_instances() {
    let mut world = World::new();
    add_scene(&mut world);
    let mut mock = MockBackend::default();
    let buffer = sorted_instances(ViewId::CAMERA);
    world.renderer.capture_sorted_instances(true);
    settle(&mut world, &mut mock, 4);

    // The projection moves, not the rows, so the buffer holds its bytes.
    world.canvas = (800, 450);
    let commands = world.step(&mut mock, false);
    assert!(!wrote(&commands, buffer), "a resize writes no instances");
    assert!(!made_again(&commands, buffer), "nor makes the buffer");
}

#[test]
fn views_add_remove_and_reuse_their_sorted_instance_buffers() {
    let mut world = World::new();
    add_scene(&mut world);
    let mut mock = MockBackend::default();
    let camera_buffer = sorted_instances(ViewId::CAMERA);
    world.renderer.capture_sorted_instances(true);

    let first = add_second_view(&mut world, [0.0, 0.0, 6.0]);
    let buffer = sorted_instances(first);
    assert_ne!(buffer, camera_buffer);
    world.renderer.check_graph().unwrap();
    let commands = world.step(&mut mock, true);
    assert!(wrote(&commands, camera_buffer));
    assert!(wrote(&commands, buffer), "the view writes its instances");
    for _ in 0..4 {
        let commands = world.step(&mut mock, false);
        assert!(!wrote(&commands, buffer), "the view is still");
    }

    // A removed view draws nothing, and the place keeps no state that a new view can use.
    world.renderer.settings_mut().remove_view(first);
    let commands = world.step(&mut mock, false);
    assert!(!wrote(&commands, buffer));

    let second = add_second_view(&mut world, [0.0, 0.0, 7.0]);
    assert_eq!(second, first, "the new view takes the removed view's place");
    world.renderer.check_graph().unwrap();
    let commands = world.step(&mut mock, true);
    assert!(
        wrote(&commands, buffer),
        "a reused place writes its own camera's instances"
    );
    let commands = world.step(&mut mock, false);
    assert!(!wrote(&commands, buffer));
}

#[test]
fn a_skinned_row_s_joint_base_moving_rewrites_the_instances() {
    let mut world = World::new();
    world.make_room_for_crowd(2);
    // Two animated instances of the same skeleton, whose joints start at different places in the
    // joint table. The blended row starts on the second, so its first-joint word is the second
    // instance's first joint.
    let animations = world.animations.as_mut().unwrap();
    let first = animations.add_instance(0).unwrap();
    let second = animations.add_instance(0).unwrap();
    animations.play(first, 0, Play::default()).unwrap();
    animations.play(second, 0, Play::default()).unwrap();
    let (mesh, material) = {
        let settings = world.renderer.settings_mut();
        let mesh = settings.meshes_mut().add(&column()).unwrap() + 1;
        let material = settings
            .materials_mut()
            .create(Shading::Lit, feature::BLEND, [1.0, 1.0, 1.0, 0.6])
            .unwrap()
            + 1;
        (mesh, material)
    };
    let row = world.scene.reserve().unwrap();
    world.scene.set_position(row, [0.0, 0.0, 0.0]).unwrap();
    world
        .scene
        .apply_commands(
            &[
                Command::create(row, Handle::NONE, mesh, flags::VISIBLE),
                Command::set_material(row, material),
                Command::set_skin(row, Some(second)),
            ],
            world.frame,
        )
        .unwrap();
    // The skin holds its pose, so only a change of its joint base moves its bytes.
    world.animation_step = 0.0;

    let mut mock = MockBackend::default();
    let buffer = sorted_instances(ViewId::CAMERA);
    world.renderer.capture_sorted_instances(true);
    let before = settle(&mut world, &mut mock, 20);
    assert_eq!(before.len(), 64, "the blended row alone");
    let first_joint = u32::from_le_bytes(before[13 * 4..14 * 4].try_into().unwrap());
    assert!(first_joint > 0, "the row starts after the first instance");

    // The row itself does not move, but its instance now names the first instance's joints.
    world
        .scene
        .apply_commands(&[Command::set_skin(row, Some(first))], world.frame)
        .unwrap();
    let commands = world.step(&mut mock, true);
    assert!(
        wrote(&commands, buffer),
        "a moved joint base writes the instances"
    );
    let after = world
        .renderer
        .captured_sorted_instances(ViewId::CAMERA)
        .to_vec();
    assert_eq!(
        u32::from_le_bytes(after[13 * 4..14 * 4].try_into().unwrap()),
        0,
        "the row now starts at the first instance's first joint"
    );
    let commands = world.step(&mut mock, false);
    assert!(!wrote(&commands, buffer), "and then it is still again");
}

/// The world that the still tests drive: an HDR canvas, whose accumulation the default 8-bit
/// canvas turns off, with the page's accumulation on.
fn still_world() -> World {
    let canvas = CanvasOutput {
        scene_color: SceneColor::from_format(format::RGBA16_FLOAT),
        antialias: Antialias::Msaa,
        transparent: false,
    };
    let mut world = World::build_still(GpuDrivenRenderer::new(RendererConfig {
        canvas,
        ..RendererConfig::default()
    }));
    world.renderer.settings_mut().set_still_enabled(true);
    world
}

/// A device that draws into HDR targets with MSAA.
fn still_device() -> MockBackend {
    MockBackend::with_capabilities(Capabilities::MSAA_FLOAT16)
}

#[test]
fn a_still_view_over_blended_rows_rests_without_writing_and_a_change_writes_once() {
    let mut world = still_world();
    let blended = add_scene(&mut world);
    let mut mock = still_device();
    let buffer = sorted_instances(ViewId::CAMERA);
    world.renderer.capture_sorted_instances(true);

    // Step until the view rests. A frame that rests is taken without drawing, so a write in one
    // would never reach the buffer: every rested frame must write nothing.
    let mut model = Vec::new();
    let mut rested = false;
    for k in 0..(MAX_SAMPLES as usize + 30) {
        let commands = world.step(&mut mock, k == 0);
        let bytes = world
            .renderer
            .captured_sorted_instances(ViewId::CAMERA)
            .to_vec();
        assert_eq!(
            wrote(&commands, buffer),
            !bytes.is_empty(),
            "frame {k}: the capture and the list agree"
        );
        if world.renderer.still().rests() {
            rested = true;
            assert!(
                bytes.is_empty(),
                "frame {k}: a rested frame writes no instances"
            );
        } else if !bytes.is_empty() {
            model = bytes;
        }
    }
    assert!(rested, "the view rests over blended rows");
    assert!(!model.is_empty(), "the buffer holds the rows");

    // A change draws at once, writes the instances, and then they are still again as the view
    // accumulates once more. The write-then-skip pair costs at most a restart or two.
    world
        .scene
        .set_position(blended.objects[0], [0.0, 0.0, -4.0])
        .unwrap();
    let commands = world.step(&mut mock, false);
    assert!(wrote(&commands, buffer), "a change during a rest writes");
    assert!(!world.renderer.still().rests(), "and ends the rest");
    let mut after = 0;
    for k in 0..(MAX_SAMPLES as usize + 30) {
        let commands = world.step(&mut mock, false);
        if wrote(&commands, buffer) {
            after += 1;
        }
        if world.renderer.still().rests() {
            assert!(!wrote(&commands, buffer), "frame {k} rested");
            break;
        }
    }
    assert!(world.renderer.still().rests(), "the view rests again");
    assert_eq!(
        after, 0,
        "the pass wrote no more instances after the change"
    );
}

#[test]
fn a_rested_view_records_only_bytes_that_the_buffer_already_holds() {
    // A dynamic blended object recomputes its world row every frame, which moves its stamp and so
    // the generation, yet its pose holds. The view settles and rests, and each rested frame
    // records a write of the same bytes that a drawn frame already put in the buffer. That write
    // never reaches the buffer, and the content it describes is the content the buffer holds.
    let mut world = still_world();
    let (mesh, material) = blended_pair(&mut world, &base_sphere(0.5, [8, 6]), 0);
    let object = world.scene.reserve().unwrap();
    world.scene.set_position(object, [0.0, 0.0, 0.0]).unwrap();
    world.scene.set_local_radius(object, 1.0).unwrap();
    world
        .scene
        .apply_commands(
            &[
                Command::create(object, Handle::NONE, mesh, flags::VISIBLE | flags::DYNAMIC),
                Command::set_material(object, material),
            ],
            world.frame,
        )
        .unwrap();
    let mut mock = still_device();
    world.renderer.capture_sorted_instances(true);
    let mut model = Vec::new();
    let mut rested = false;
    let mut rested_writes = 0;
    for k in 0..(MAX_SAMPLES as usize + 30) {
        world.step(&mut mock, k == 0);
        let bytes = world
            .renderer
            .captured_sorted_instances(ViewId::CAMERA)
            .to_vec();
        if !bytes.is_empty() {
            if rested {
                rested_writes += 1;
                assert_eq!(
                    bytes, model,
                    "frame {k}: a rested write describes the bytes the buffer holds"
                );
            }
            model = bytes;
        }
        rested |= world.renderer.still().rests();
    }
    assert!(rested, "the object holds its pose, so the view rests");
    assert!(
        rested_writes > 0,
        "a dynamic row recomputes every frame, so rested frames record its write"
    );
}

/// The objects and settings that a random run changes.
struct Shape {
    objects: [Handle; 3],
    batch: Handle,
    /// Keeps the mesh and material that added objects draw with, and a material to swap to.
    mesh: u32,
    material: u32,
    second: u32,
    /// The blended objects added by the run, which it can destroy again.
    extra: Vec<Handle>,
}

impl Shape {
    /// The object at `index`: one of the scene's three, or one that the run added.
    fn object(&self, index: usize) -> Handle {
        if index < 3 {
            self.objects[index]
        } else {
            self.extra[index - 3]
        }
    }
}

/// One change that a random run applies to both worlds.
#[derive(Clone, Copy, Debug)]
enum Change {
    MoveObject(usize, [f32; 3]),
    MoveRow(u32, [f32; 3]),
    Active(u32),
    Camera([f32; 3]),
    Rotate([f32; 4]),
    RenderOrder(usize, f32),
    Visible(usize, bool),
    Add(f32),
    Destroy(usize),
    Swap(usize, u32),
    ShiftCell(f32),
    Resize((u32, u32)),
}

/// Applies a change to both worlds, which hold the same shape, so their handles stay equal.
fn apply(change: Change, worlds: &mut [&mut World; 2], shape: &mut Shape) {
    match change {
        Change::MoveObject(index, position) => {
            let object = shape.object(index);
            for world in worlds.iter_mut() {
                world.scene.set_position(object, position).unwrap();
            }
        }
        Change::MoveRow(row, position) => {
            for world in worlds.iter_mut() {
                let batch = world.batches.get_mut(shape.batch).unwrap();
                let at = row as usize * 3;
                batch.positions_mut()[at..at + 3].copy_from_slice(&position);
                batch.mark_dirty(row, 1).unwrap();
            }
        }
        Change::Active(count) => {
            for world in worlds.iter_mut() {
                world
                    .batches
                    .get_mut(shape.batch)
                    .unwrap()
                    .set_active_count(count)
                    .unwrap();
            }
        }
        Change::Camera(position) => {
            for world in worlds.iter_mut() {
                world.scene.set_position(world.camera, position).unwrap();
            }
        }
        Change::Rotate(rotation) => {
            for world in worlds.iter_mut() {
                world.scene.set_rotation(world.camera, rotation).unwrap();
            }
        }
        Change::RenderOrder(index, order) => {
            let object = shape.object(index);
            for world in worlds.iter_mut() {
                world
                    .scene
                    .apply_commands(&[Command::set_render_order(object, order)], world.frame)
                    .unwrap();
            }
        }
        Change::Visible(index, visible) => {
            let object = shape.object(index);
            for world in worlds.iter_mut() {
                world
                    .scene
                    .apply_commands(&[Command::set_visible(object, visible)], world.frame)
                    .unwrap();
            }
        }
        Change::Add(z) => {
            let mut handles = [Handle::NONE; 2];
            for (k, world) in worlds.iter_mut().enumerate() {
                handles[k] = add_blended(world, shape.mesh, shape.material, z);
            }
            assert_eq!(handles[0], handles[1], "the worlds add the same slot");
            shape.extra.push(handles[0]);
        }
        Change::Destroy(index) => {
            let object = shape.object(index);
            for world in worlds.iter_mut() {
                world
                    .scene
                    .apply_commands(&[Command::destroy(object)], world.frame)
                    .unwrap();
            }
            shape.extra.retain(|&handle| handle != object);
        }
        Change::Swap(index, material) => {
            let object = shape.object(index);
            for world in worlds.iter_mut() {
                world
                    .scene
                    .apply_commands(&[Command::set_material(object, material)], world.frame)
                    .unwrap();
            }
        }
        Change::ShiftCell(z) => {
            // Move the camera, every blended object and the batch by `z` along the view's axis:
            // the geometry relative to the camera stays, and the cells change.
            let objects: Vec<Handle> = shape
                .objects
                .iter()
                .copied()
                .chain(shape.extra.iter().copied())
                .collect();
            for world in worlds.iter_mut() {
                let camera = world.scene.resolve(world.camera).unwrap() as usize;
                let slot = camera;
                let position = world.scene.positions()[slot * 3..slot * 3 + 3].to_vec();
                world
                    .scene
                    .set_position(world.camera, [position[0], position[1], position[2] + z])
                    .unwrap();
                for object in &objects {
                    let slot = world.scene.resolve(*object).unwrap() as usize;
                    let position = world.scene.positions()[slot * 3..slot * 3 + 3].to_vec();
                    world
                        .scene
                        .set_position(*object, [position[0], position[1], position[2] + z])
                        .unwrap();
                }
                let batch = world.batches.get_mut(shape.batch).unwrap();
                let origin = batch.origin();
                batch.set_origin([origin[0], origin[1], origin[2] + f64::from(z)]);
            }
        }
        Change::Resize(canvas) => {
            for world in worlds.iter_mut() {
                world.canvas = canvas;
            }
        }
    }
}

/// A run's two worlds, built the same way so each frame's layout, ids and handles match.
fn twins() -> (World, World, Shape) {
    let mut a = World::new();
    let mut b = World::new();
    let first = add_scene(&mut a);
    let second = add_scene(&mut b);
    assert_eq!(first.objects, second.objects);
    assert_eq!(first.batch, second.batch);
    let (mesh, material) = blended_pair(&mut a, &base_box(), 0);
    let (mesh_b, material_b) = blended_pair(&mut b, &base_box(), 0);
    assert_eq!((mesh, material), (mesh_b, material_b));
    let features = feature::BLEND | feature::ADDITIVE;
    let color = [0.2, 0.9, 0.4, 0.5];
    let swap = a
        .renderer
        .settings_mut()
        .materials_mut()
        .create(Shading::Unlit, features, color)
        .unwrap()
        + 1;
    let swap_b = b
        .renderer
        .settings_mut()
        .materials_mut()
        .create(Shading::Unlit, features, color)
        .unwrap()
        + 1;
    assert_eq!(swap, swap_b);
    a.scene.take_structure_changed();
    b.scene.take_structure_changed();
    let shape = Shape {
        objects: first.objects,
        batch: first.batch,
        mesh,
        material,
        second: swap,
        extra: Vec::new(),
    };
    (a, b, shape)
}

/// A random change from the sources that decide the instances.
fn change(rng: &mut Rng, shape: &Shape) -> Change {
    let objects = 3 + shape.extra.len();
    let pick = |rng: &mut Rng| (rng.next() * objects as f32) as usize % objects;
    match (rng.next() * 12.0) as u32 {
        0 => Change::MoveObject(
            pick(rng),
            [
                rng.range(-2.0, 2.0),
                rng.range(-1.0, 1.0),
                rng.range(-9.0, 9.0),
            ],
        ),
        1 => Change::MoveRow(
            (rng.next() * 3.0) as u32 % 3,
            [rng.range(-2.0, 2.0), 0.0, rng.range(-9.0, 9.0)],
        ),
        2 => Change::Active((rng.next() * 3.99) as u32),
        3 => Change::Camera([
            rng.range(-2.0, 2.0),
            rng.range(-1.0, 1.0),
            rng.range(12.0, 26.0),
        ]),
        4 => {
            let theta = rng.range(-0.3, 0.3);
            Change::Rotate([0.0, (theta * 0.5).sin(), 0.0, (theta * 0.5).cos()])
        }
        5 => Change::RenderOrder(pick(rng), rng.range(-1.0, 2.0)),
        6 => Change::Visible(pick(rng), rng.chance(0.6)),
        7 if shape.extra.len() < 6 => Change::Add(if rng.chance(0.7) {
            rng.range(-9.0, 9.0)
        } else {
            -600.0 - rng.range(0.0, 5.0)
        }),
        8 if !shape.extra.is_empty() => {
            let extra = (rng.next() * shape.extra.len() as f32) as usize % shape.extra.len();
            Change::Destroy(3 + extra)
        }
        9 => Change::Swap(
            pick(rng),
            if rng.chance(0.5) {
                shape.material
            } else {
                shape.second
            },
        ),
        10 if rng.chance(0.15) => Change::ShiftCell(if rng.chance(0.5) {
            CELL_SIZE
        } else {
            -CELL_SIZE
        }),
        11 if rng.chance(0.1) => Change::Resize(((rng.range(400.0, 900.0)) as u32, 360)),
        _ => Change::MoveObject(pick(rng), [rng.range(-2.0, 2.0), 0.0, rng.range(-9.0, 9.0)]),
    }
}

/// A frame of both worlds: the subject skips what it can, and the oracle writes every row. After
/// the frame the subject's buffer must hold exactly what a full write would put there.
fn check_frame(
    subject: &mut World,
    oracle: &mut World,
    subject_mock: &mut MockBackend,
    oracle_mock: &mut MockBackend,
    model: &mut Vec<u8>,
    structural: bool,
) {
    oracle.renderer.forget_sorted_instances();
    let _ = oracle.step(oracle_mock, structural);
    let expect = oracle
        .renderer
        .captured_sorted_instances(ViewId::CAMERA)
        .to_vec();
    let commands = subject.step(subject_mock, structural);
    let written = subject
        .renderer
        .captured_sorted_instances(ViewId::CAMERA)
        .to_vec();
    assert_eq!(
        wrote(&commands, sorted_instances(ViewId::CAMERA)),
        !written.is_empty(),
        "the capture and the list agree"
    );
    let wrote_now = !written.is_empty();
    if wrote_now {
        *model = written;
    }
    if expect.is_empty() {
        assert!(!wrote_now, "a frame with no rows writes none");
    } else {
        assert_eq!(
            *model, expect,
            "the buffer equals a full write of this frame's instances"
        );
    }
}

fn random_changes(seed: u64) {
    let (mut subject, mut oracle, mut shape) = twins();
    subject.renderer.capture_sorted_instances(true);
    oracle.renderer.capture_sorted_instances(true);
    let mut subject_mock = MockBackend::default();
    let mut oracle_mock = MockBackend::default();
    let mut rng = Rng::new(seed);
    let mut model: Vec<u8> = Vec::new();
    for step in 0..60 {
        let changes = 1 + (rng.next() < 0.5) as usize;
        let mut structural = step == 0;
        for _ in 0..changes {
            let change = change(&mut rng, &shape);
            apply(change, &mut [&mut subject, &mut oracle], &mut shape);
            let changed = subject.scene.take_structure_changed();
            assert_eq!(
                changed,
                oracle.scene.take_structure_changed(),
                "step {step}: the worlds see the same structure"
            );
            structural |= changed;
        }
        check_frame(
            &mut subject,
            &mut oracle,
            &mut subject_mock,
            &mut oracle_mock,
            &mut model,
            structural,
        );
    }
}

#[test]
fn the_sorted_instances_equal_a_full_write_through_random_changes() {
    for seed in 0..6 {
        random_changes(seed);
    }
}
