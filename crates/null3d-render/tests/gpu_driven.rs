//! The WebGPU frame builder, checked through the mock backend, which rejects what a real GPU
//! would, and by decoding the lists it records.

mod common;

use std::collections::HashMap;

use common::{BATCH_ROWS, SCENE_CAPACITY, World, base_sphere, count, far_out};
use null3d_core::handle::Handle;
use null3d_core::layers::DEFAULT_LAYERS;
use null3d_core::levels::Switch;
use null3d_core::lights::{POINT_CONE, VisibleLight, kind};
use null3d_core::scene::{Command, NO_PARENT, flags};
use null3d_core::world::SphereArrays;
use null3d_gpu::drawlist::{
    NO_TARGET, Op, buffer_usage, format, layout, resource_kind, sizes, template,
};
use null3d_gpu::mock::MockBackend;
use null3d_render::camera::Perspective;
use null3d_render::effects::{EFFECT_FLOATS, EffectMaps};
use null3d_render::frame::FrameBuilder;
use null3d_render::gpu_driven::test_ids::{INSTANCE_BUCKETS, MATRICES, SOURCE_LAYERS};
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::light_grid::{CLUSTER_PARAMS_BYTES, DEFAULT_GRID};
use null3d_render::view::{Fullscreen, PassSource, View, ViewId, ViewNames, ViewTarget};

const MATRIX_BYTES: u32 = 48;
/// Where a view's culling parameters hold the runs of the cell order: after the header, which ends
/// with the large-bucket list word and its padding.
const RANGES: u32 = sizes::CULL_HEADER_BYTES;

/// A view's part of a frame's list, found by following what its commands name.
#[derive(Debug)]
struct ViewCommands {
    /// The buffers its culling group binds, by binding: its parameters, the matrices, the bucket
    /// table, the bucket records, its compacted instances, its indirect draws and the layer table.
    culling: [u32; 7],
    /// The operands of the render pass that executes its bundle.
    pass: Vec<u32>,
    /// The buffers its bundle draws from: compacted instances and indirect draws.
    instances: Vec<u32>,
    indirect: Vec<u32>,
}

/// Each view's commands in a frame that culls and draws every view, in the order they cull. A
/// view's bundle is the one that draws from the compacted instances that its culling writes.
fn views_of(commands: &[(Op, Vec<u32>)]) -> Vec<ViewCommands> {
    let groups: HashMap<u32, [u32; 7]> = commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateBindGroup && o[1] == layout::CULL)
        .map(|(_, o)| (o[0], std::array::from_fn(|binding| o[5 + 5 * binding])))
        .collect();
    let mut bundles: HashMap<u32, (Vec<u32>, Vec<u32>)> = HashMap::new();
    let mut recording = None;
    let mut dispatched = Vec::new();
    let mut ordered = 0;
    let mut culled = false;
    let mut orders = false;
    let mut bound = 0;
    let mut pass = Vec::new();
    let mut executed = Vec::new();
    for (op, o) in commands {
        match op {
            Op::BeginBundle => recording = Some(o[0]),
            Op::EndBundle => recording = None,
            Op::SetVertexBuffer if o[0] == 1 => {
                let bundle = bundles.entry(recording.unwrap()).or_default();
                bundle.0.push(o[1]);
            }
            Op::DrawIndexedIndirect => {
                let bundle = bundles.entry(recording.unwrap()).or_default();
                bundle.1.push(o[0]);
            }
            Op::SetBindGroup if recording.is_none() => {
                bound = o[1];
                culled = false;
            }
            // Each culling dispatch is followed, on the same group, by the dispatch that orders
            // the copies it wrote, and by the two that place a large bucket's copies through its
            // table.
            Op::Dispatch if culled => {
                if !orders {
                    ordered += 1;
                    orders = true;
                }
            }
            Op::Dispatch => {
                dispatched.push(groups[&bound]);
                culled = true;
                orders = false;
            }
            Op::BeginRenderPass => pass = o.clone(),
            Op::ExecuteBundles => executed.push((pass.clone(), o[1])),
            _ => {}
        }
    }
    assert_eq!(dispatched.len(), executed.len(), "one culling per bundle");
    assert_eq!(ordered, dispatched.len(), "each culling orders its copies");
    dispatched
        .into_iter()
        .map(|culling| {
            let (pass, bundle) = executed
                .iter()
                .find(|(_, bundle)| bundles[bundle].0.first() == Some(&culling[4]))
                .cloned()
                .expect("a bundle draws what the view culls");
            let (instances, indirect) = bundles[&bundle].clone();
            ViewCommands {
                culling,
                pass,
                instances,
                indirect,
            }
        })
        .collect()
}

#[test]
fn two_views_cull_into_buffers_of_their_own_and_draw_their_own_bundles() {
    let mut world = World::new();
    // A second camera to the right of the first and nearer: it sees the objects at x = -1 and 1
    // and the batch at the origin, but not the one at x = -3.
    let side = world.add_view([5.0, 0.0, 6.0]);
    world.record(true);
    MockBackend::default()
        .replay(world.renderer.list(1).words())
        .unwrap();
    let commands = world.commands();
    let views = views_of(&commands);
    let [camera, other] = &views[..] else {
        panic!("two views: {views:?}");
    };

    // Both views cull the same sources and bucket tables, into buffers of their own, which
    // each frame fills from new parameters and reset indirect draws.
    assert_eq!(camera.culling[1..4], other.culling[1..4]);
    for binding in [0, 4, 5] {
        assert_ne!(camera.culling[binding], other.culling[binding]);
    }
    let written = |buffer: u32| {
        commands
            .iter()
            .any(|(op, o)| *op == Op::WriteBuffer && o[0] == buffer)
    };
    for view in &views {
        assert!(written(view.culling[0]) && written(view.culling[5]));
        // Its bundle draws every bucket from the view's own compacted instances and indirect
        // draws.
        assert_eq!(view.instances, [view.culling[4]; 3]);
        assert_eq!(view.indirect, [view.culling[5]; 3]);
    }
    // The camera's render pass resolves into the canvas. The side view's draws into an image of
    // its own, which resolves for the copy into its target. The textures: the color and depth
    // targets, the side view's image and target, the shadow map and the shadow atlas, one texel
    // each while no light casts shadows, the table of specular terms, the blank array of
    // reflection probes, the materials' custom values, the environment's blank cube, the blank
    // textures that stand in for ambient occlusion and for the copy that surfaces which let light
    // through sample, the views' cell offsets, the white texel that the side view's texture shows
    // until it draws, the row values texture of instance batches, one texel row while no batch has
    // row values, the first joints of skinned objects, one texel row while nothing is skinned, and
    // the distance ranges of every source.
    assert_eq!(camera.pass[1], 0);
    assert_ne!(other.pass[1], NO_TARGET);
    assert_eq!(count(&commands, Op::CreateTexture), 19);
    // Each view writes its cell offsets into a row of its own.
    let rows: Vec<u32> = offsets_writes(&commands, offsets_texture(&commands))
        .iter()
        .map(|&(row, _)| row)
        .collect();
    assert_eq!(rows.len(), 2);
    assert_ne!(rows[0], rows[1]);

    // Each view's culling tests its own frustum: the side view's leaves out the object at
    // x = -3, which the camera sees. A frustum is relative to its view's camera, so each sphere
    // moves by the offset from that camera to the sphere's cell.
    let spheres = world.scene.world(1).spheres();
    let sees = |view: ViewId, object: usize| {
        let slot = world.scene.resolve(world.objects[object]).unwrap() as usize;
        let frame = world.renderer.view_frame(view).unwrap();
        let cell = world.scene.cell_table().coords(world.scene.cells()[slot]);
        let [x, y, z] = frame.camera.offset_to(cell);
        frame.frustum.contains_sphere(
            spheres.xs[slot] + x,
            spheres.ys[slot] + y,
            spheres.zs[slot] + z,
            spheres.radii[slot],
        )
    };
    assert!(sees(ViewId::CAMERA, 0) && !sees(side, 0));
    assert!(sees(ViewId::CAMERA, 1) && sees(side, 1));
    assert!(sees(ViewId::CAMERA, 2) && sees(side, 2));
}

#[test]
fn the_frame_runs_the_passes_of_the_render_graph_and_compiles_it_only_when_they_change() {
    let mut world = World::new();
    let mut mock = MockBackend::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    let steps = |world: &World| -> Vec<Vec<String>> {
        let graph = world.renderer.render_graph();
        let plan = graph.plan().unwrap();
        plan.steps()
            .iter()
            .map(|step| {
                plan.passes(step)
                    .iter()
                    .map(|&pass| graph.pass_name(pass).to_owned())
                    .collect()
            })
            .collect()
    };
    // The light clustering and culling passes, then the scene's render pass, which resolves into
    // the canvas while the final pass, which has no work, stays off.
    assert_eq!(
        steps(&world),
        [vec!["LightClusters", "Culling"], vec!["Opaque", "Resolve"]]
    );
    let graph = world.renderer.render_graph();
    assert!(!graph.is_enabled(graph.find_pass("Final").unwrap()));
    for frame in 2..=10 {
        world.frame = frame;
        world.record(false);
        mock.replay(world.renderer.list(frame).words()).unwrap();
    }
    assert_eq!(world.renderer.render_graph().compiles(), 1);

    // A new view adds its culling pass to the compute pass, and a render pass of its own.
    world.frame = 11;
    world.scene.begin_frame(11);
    world.add_view([5.0, 0.0, 6.0]);
    world.record(true);
    mock.replay(world.renderer.list(11).words()).unwrap();
    assert_eq!(
        steps(&world),
        [
            vec!["LightClusters", "Culling", "Culling1"],
            vec!["Opaque1"],
            vec!["Copy1"],
            vec!["Opaque", "Resolve"],
        ]
    );
    assert_eq!(world.renderer.render_graph().compiles(), 2);
    // Each view culls, then orders the copies that it kept: in place, and for the batch's bucket,
    // which holds more copies than one workgroup sorts, through its table in two more passes.
    assert_eq!(count(&world.commands(), Op::Dispatch), 8);
}

#[test]
fn a_frame_without_a_camera_clears_and_resolves_the_canvas_only() {
    use null3d_core::handle::Handle;

    let mut world = World::new();
    world
        .renderer
        .settings_mut()
        .set_camera(Handle::NONE, common::LENS);
    world.record(true);
    MockBackend::default()
        .replay(world.renderer.list(1).words())
        .unwrap();
    let commands = world.commands();
    assert_eq!(count(&commands, Op::BeginComputePass), 0);
    assert_eq!(count(&commands, Op::ExecuteBundles), 0);
    let tail: Vec<Op> = commands[commands.len() - 3..]
        .iter()
        .map(|(op, _)| *op)
        .collect();
    assert_eq!(tail, [Op::BeginRenderPass, Op::EndRenderPass, Op::Submit]);
}

#[test]
fn the_first_frame_creates_everything_and_a_valid_frame_replays() {
    let mut world = World::new();
    world.record(true);
    let commands = world.commands();
    MockBackend::default()
        .replay(world.renderer.list(1).words())
        .unwrap();

    // Lit and unlit, and the final pass's, made for frames whose render scale drops.
    assert_eq!(count(&commands, Op::CreateRenderPipeline), 3);
    // Culling and the three passes that order its copies, the fit and the three steps of light
    // clustering, and the depth reduction's clear and reduce for each of its two depth builds.
    // The cluster levels' pass waits for a tree of cluster patches before it builds its pipeline,
    // whose shader loads on first use, and this world holds none.
    assert_eq!(count(&commands, Op::CreateComputePipeline), 12);
    assert_eq!(count(&commands, Op::ResizeCanvas), 1);
    // The color and depth targets, the shadow map and the shadow atlas, one texel each while no
    // light casts shadows, the blank array that holds the light tables and the probes' maps, the
    // materials' custom values, the environment's blank cube, the blank textures that stand in for
    // ambient occlusion and for the copy that surfaces which let light through sample, the views'
    // cell offsets, the row values texture of instance batches, the first joints of skinned
    // objects, the distance ranges of every source, and the blank 3D texture that the frame groups
    // bind while the scene has no light probe grid.
    assert_eq!(count(&commands, Op::CreateTexture), 16);
    // Buckets: box lit (one object and the batch), box unlit, ball lit; the hidden ball draws
    // nowhere.
    assert_eq!(count(&commands, Op::DrawIndexedIndirect), 3);
    assert_eq!(count(&commands, Op::ExecuteBundles), 1);
    // The first frame uploads every matrix in use: the scene's slots up to the highest one used
    // (slot 0 is never used, then the camera and four objects), then the batch's active rows at
    // their place after every scene slot.
    let sources = SCENE_CAPACITY + 1 + BATCH_ROWS;
    let dispatch = commands.iter().find(|(op, _)| *op == Op::Dispatch).unwrap();
    assert_eq!(dispatch.1, vec![sources.div_ceil(128), 1, 1]);
    let matrix_writes: Vec<&Vec<u32>> = commands
        .iter()
        .filter(|(op, o)| *op == Op::WriteBuffer && o[0] == MATRICES)
        .map(|(_, o)| o)
        .collect();
    assert_eq!(matrix_writes.len(), 2);
    assert_eq!(matrix_writes[0][3], 6 * MATRIX_BYTES);
    assert_eq!(matrix_writes[1][1], (SCENE_CAPACITY + 1) * MATRIX_BYTES);
    assert_eq!(matrix_writes[1][3], BATCH_ROWS * MATRIX_BYTES);
    // The GPU culls, so the CPU never learns how many entries are visible.
    assert_eq!(world.renderer.visible_entries(world.frame), None);
}

#[test]
fn after_a_gpu_reset_the_next_frame_replays_on_a_new_device() {
    let mut world = World::new();
    let mut lost = MockBackend::default();
    world.record(true);
    lost.replay(world.renderer.list(1).words()).unwrap();
    let first = world.commands();
    world.frame = 2;
    world.record(false);
    lost.replay(world.renderer.list(2).words()).unwrap();

    world.renderer.reset_gpu();
    world.frame = 3;
    world.record(false);
    MockBackend::default()
        .replay(world.renderer.list(3).words())
        .unwrap();
    let again = world.commands();

    for op in [
        Op::CreateRenderPipeline,
        Op::CreateComputePipeline,
        Op::CreateBuffer,
        Op::CreateTexture,
        Op::ResizeCanvas,
        Op::ExecuteBundles,
    ] {
        assert_eq!(count(&again, op), count(&first, op), "{op:?}");
    }
    let writes = |commands: &[(Op, Vec<u32>)]| {
        commands
            .iter()
            .filter(|(op, _)| *op == Op::WriteBuffer)
            .map(|(_, o)| o[0])
            .collect::<std::collections::BTreeSet<u32>>()
    };
    assert_eq!(writes(&again), writes(&first));
    // A new device lacks every texture the frame writes, so the frame must make each of them
    // again. The replay above already refuses a write into a texture that it does not hold.
    let textures = |commands: &[(Op, Vec<u32>)]| {
        commands
            .iter()
            .filter(|(op, _)| *op == Op::WriteTexture)
            .map(|(_, o)| o[0])
            .collect::<std::collections::BTreeSet<u32>>()
    };
    assert_eq!(textures(&again), textures(&first));
    for texture in textures(&again) {
        assert!(
            again
                .iter()
                .any(|(op, o)| *op == Op::CreateTexture && o[0] == texture),
            "the frame writes texture {texture} without making it again"
        );
    }
}

#[test]
fn a_steady_frame_uploads_only_changed_rows_and_replays_the_same_bundle() {
    let mut world = World::new();
    let mut mock = MockBackend::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    world.frame = 2;
    world.record(false);
    mock.replay(world.renderer.list(2).words()).unwrap();
    let commands = world.commands();

    assert_eq!(count(&commands, Op::CreateBuffer), 0);
    assert_eq!(count(&commands, Op::BeginBundle), 0);
    assert_eq!(count(&commands, Op::CreateTexture), 0);
    // The dynamic batch changes every row; the static objects and the camera do not move.
    let matrix_writes: Vec<&Vec<u32>> = commands
        .iter()
        .filter(|(op, o)| *op == Op::WriteBuffer && o[0] == MATRICES)
        .map(|(_, o)| o)
        .collect();
    assert_eq!(matrix_writes.len(), 1);
    assert_eq!(matrix_writes[0][1], (SCENE_CAPACITY + 1) * MATRIX_BYTES);
    assert_eq!(matrix_writes[0][3], BATCH_ROWS * MATRIX_BYTES);
    assert_eq!(count(&commands, Op::ExecuteBundles), 1);

    // A moved camera changes its world matrix, but it draws nothing, so nothing uploads for it.
    world.frame = 3;
    world.scene.begin_frame(3);
    world
        .scene
        .set_position(world.camera, [0.0, 0.5, 20.0])
        .unwrap();
    world.record(false);
    mock.replay(world.renderer.list(3).words()).unwrap();
    let scene_writes = world
        .commands()
        .into_iter()
        .filter(|(op, o)| *op == Op::WriteBuffer && o[0] == MATRICES)
        .filter(|(_, o)| o[1] < (SCENE_CAPACITY + 1) * MATRIX_BYTES)
        .count();
    assert_eq!(scene_writes, 0);
}

#[test]
fn a_new_canvas_size_resizes_the_canvas_and_its_targets_in_the_same_frame() {
    let mut world = World::new();
    let mut mock = MockBackend::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    world.frame = 2;
    world.canvas = (800, 600);
    world.record(false);
    mock.replay(world.renderer.list(2).words()).unwrap();
    let commands = world.commands();
    let resize = commands
        .iter()
        .position(|(op, _)| *op == Op::ResizeCanvas)
        .unwrap();
    assert_eq!(commands[resize].1, vec![800, 600]);
    let pass = commands
        .iter()
        .position(|(op, _)| *op == Op::BeginRenderPass)
        .unwrap();
    assert!(resize < pass);
    assert_eq!(count(&commands, Op::CreateTexture), 2);
}

#[test]
fn a_structure_change_rebuilds_the_buckets() {
    let mut world = World::drawing_all();
    let mut mock = MockBackend::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    // The shown ball takes the box mesh: it moves from the ball bucket to the lit box bucket, and
    // the bucket count stays three.
    world.frame = 2;
    world.scene.begin_frame(2);
    let ball = world.objects[2];
    world
        .scene
        .apply_commands(&[null3d_core::scene::Command::set_mesh(ball, 1)], 2)
        .unwrap();
    assert!(world.scene.take_structure_changed());
    world.record(true);
    mock.replay(world.renderer.list(2).words()).unwrap();
    let commands = world.commands();
    assert_eq!(count(&commands, Op::BeginBundle), 1);
    assert_eq!(count(&commands, Op::DrawIndexedIndirect), 3);
    // Slices, in key order: lit boxes (two objects and the batch), lit balls (the hidden one),
    // unlit boxes.
    let slices: Vec<u32> = commands
        .iter()
        .filter(|(op, o)| *op == Op::SetVertexBuffer && o[0] == 1)
        .map(|(_, o)| o[3] / 64)
        .collect();
    assert_eq!(slices, vec![2 + BATCH_ROWS, 1, 1]);
}

/// The frame groups that a frame's commands create with the layout of the parallax builds.
fn parallax_frame_groups(commands: &[(Op, Vec<u32>)]) -> usize {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateBindGroup && o[1] == layout::FRAME_PARALLAX)
        .count()
}

/// The camera's frame group of the parallax builds exists only while some material takes
/// parallax. A first such material, after the camera's view first drew, makes it in the frame
/// whose buckets bind it, and a steady frame after that makes it no more.
#[test]
fn a_first_material_with_parallax_makes_the_frame_group_of_the_parallax_builds() {
    let mut world = World::new();
    let mut mock = MockBackend::default();
    let plain = world.step(&mut mock, true);
    assert_eq!(parallax_frame_groups(&plain), 0);
    world.step(&mut mock, false);
    world.add_parallax(4);
    let first = world.step(&mut mock, true);
    assert_eq!(parallax_frame_groups(&first), 1);
    let steady = world.step(&mut mock, false);
    assert_eq!(parallax_frame_groups(&steady), 0);
}

/// Writes to the bucket table in a frame's commands: offset and byte count.
fn bucket_table_writes(commands: &[(Op, Vec<u32>)]) -> Vec<(u32, u32)> {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::WriteBuffer && o[0] == INSTANCE_BUCKETS)
        .map(|(_, o)| (o[1], o[3]))
        .collect()
}

#[test]
fn showing_or_hiding_an_object_rewrites_its_entry_without_a_rebuild() {
    let mut world = World::new();
    let mut mock = MockBackend::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    // The first frame's creation was a structure change, which the engine consumes each frame.
    assert!(world.scene.take_structure_changed());
    for (frame, object, visible) in [(2, 3, true), (3, 0, false)] {
        world.frame = frame;
        world.scene.begin_frame(frame);
        let handle = world.objects[object];
        world
            .scene
            .apply_commands(
                &[null3d_core::scene::Command::set_visible(handle, visible)],
                frame,
            )
            .unwrap();
        assert!(!world.scene.take_structure_changed());
        world.record(false);
        mock.replay(world.renderer.list(frame).words()).unwrap();
        let commands = world.commands();
        assert_eq!(count(&commands, Op::BeginBundle), 0);
        assert_eq!(count(&commands, Op::CreateBuffer), 0);
        let slot = world.scene.resolve(handle).unwrap();
        assert_eq!(bucket_table_writes(&commands), vec![(slot * 4, 4)]);
    }
}

#[test]
fn a_new_active_count_rewrites_the_rows_without_a_rebuild() {
    let mut world = World::new();
    let mut mock = MockBackend::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    world.frame = 2;
    let half = BATCH_ROWS / 2;
    world
        .batches
        .get_mut(world.batch)
        .unwrap()
        .set_active_count(half)
        .unwrap();
    world.record(false);
    mock.replay(world.renderer.list(2).words()).unwrap();
    let commands = world.commands();
    assert_eq!(count(&commands, Op::BeginBundle), 0);
    assert_eq!(count(&commands, Op::CreateBuffer), 0);
    // The batch's rows follow the scene's slots; the rows past the new count are hidden.
    let base = SCENE_CAPACITY + 1;
    assert_eq!(
        bucket_table_writes(&commands),
        vec![((base + half) * 4, half * 4)]
    );
}

#[test]
fn the_source_limit_follows_the_device_storage_binding() {
    use null3d_gpu::drawlist::sizes;
    use null3d_render::frame::grown_size;
    use null3d_render::gpu_driven::{MAX_USEFUL_BINDING_BYTES, PORTABLE_MAX_SOURCES, max_sources};

    // Every WebGPU device: the default binding holds the instances of 2,097,152 sources.
    let portable = sizes::PORTABLE_STORAGE_BINDING_BYTES;
    assert_eq!(PORTABLE_MAX_SOURCES, 2_097_152);
    assert_eq!(PORTABLE_MAX_SOURCES * sizes::INSTANCE_STRIDE, portable);
    // A larger binding raises the limit until one culling dispatch is full.
    let one_dispatch = u32::from(u16::MAX) * sizes::CULL_WORKGROUP_SIZE;
    assert_eq!(max_sources(2 * portable), 2 * PORTABLE_MAX_SOURCES);
    assert_eq!(max_sources(MAX_USEFUL_BINDING_BYTES), one_dispatch);
    assert_eq!(max_sources(u32::MAX - 3), one_dispatch);
    assert_eq!(
        one_dispatch * sizes::INSTANCE_STRIDE,
        MAX_USEFUL_BINDING_BYTES
    );
    // Buffers grow with room to spare, but never past the binding.
    assert_eq!(grown_size(1000, portable), Some(1536));
    for binding in [portable, MAX_USEFUL_BINDING_BYTES] {
        let full = max_sources(binding) * sizes::INSTANCE_STRIDE;
        assert_eq!(grown_size(full, binding), Some(binding));
        assert_eq!(grown_size(full - 1000, binding), Some(binding));
        // A need past the binding is refused, never rounded up into a buffer the device cannot
        // bind.
        assert_eq!(grown_size(full + 256, binding), None);
    }
}

#[test]
fn a_scene_past_the_device_limit_is_refused_with_that_limit() {
    use null3d_gpu::drawlist::sizes;
    use null3d_render::frame::RecordError;
    use null3d_render::gpu_driven::RendererConfig;

    let device = |sources: u32| RendererConfig {
        storage_binding_bytes: sources * sizes::INSTANCE_STRIDE,
        ..RendererConfig::default()
    };
    let sources = SCENE_CAPACITY + 1 + BATCH_ROWS;
    let mut roomy = World::with_config(device(sources));
    assert_eq!(roomy.renderer.max_sources(), sources);
    roomy.try_record(true).unwrap();
    let mut tight = World::with_config(device(sources - 1));
    assert_eq!(
        tight.try_record(true),
        Err(RecordError::TooManySources { limit: sources - 1 })
    );
}

#[test]
fn pipelines_follow_the_shading_model_and_objects_sharing_a_mesh_and_material_share_one_draw() {
    use null3d_core::handle::Handle;
    use null3d_core::scene::{Command, flags};
    use null3d_render::materials::Shading;

    // The world's meshes, in the order it adds them.
    const BOX: u32 = 1;
    const BALL: u32 = 2;
    let mut world = World::new();
    let add = |world: &mut World, mesh: u32, material: u32, commands: &mut Vec<Command>| {
        let object = world.scene.reserve().unwrap();
        world.scene.set_local_radius(object, 0.9).unwrap();
        commands.push(Command::create(object, Handle::NONE, mesh, flags::VISIBLE));
        commands.push(Command::set_material(object, material));
    };
    let lit = |world: &mut World, shade: f32| {
        world
            .renderer
            .settings_mut()
            .materials_mut()
            .create(Shading::Lit, 0, [shade, 0.5, 0.5, 1.0])
            .unwrap()
            + 1
    };
    let mut commands = Vec::new();
    // Ten separate objects with the box mesh and one shared material, and ten balls with a lit
    // material each.
    let shared = lit(&mut world, 0.0);
    for _ in 0..10 {
        add(&mut world, BOX, shared, &mut commands);
    }
    for k in 0..10 {
        let own = lit(&mut world, k as f32 / 10.0);
        add(&mut world, BALL, own, &mut commands);
    }
    world.scene.apply_commands(&commands, 1).unwrap();
    world.record(true);
    let first = world.commands();
    // Pipelines depend on the shading model, not on materials: lit, unlit, the final pass, the
    // culling pass and the three passes that order its copies, light clustering's fit and three
    // steps, and the depth reduction's clear and reduce for each of its two depth builds. The
    // cluster levels' pass waits for a tree, and this world holds none.
    assert_eq!(count(&first, Op::CreateRenderPipeline), 3);
    assert_eq!(count(&first, Op::CreateComputePipeline), 12);
    // One draw per mesh and material: the world's three, one for the ten boxes, one per ball.
    assert_eq!(count(&first, Op::DrawIndexedIndirect), 3 + 1 + 10);

    // A material and an object added later rebuild the draw tables, but build no pipeline.
    world.frame = 2;
    let mut later = Vec::new();
    let new = lit(&mut world, 1.0);
    add(&mut world, BOX, new, &mut later);
    world.scene.begin_frame(2);
    world.scene.apply_commands(&later, 2).unwrap();
    world.record(true);
    let second = world.commands();
    assert_eq!(count(&second, Op::CreateRenderPipeline), 0);
    assert_eq!(count(&second, Op::DrawIndexedIndirect), 3 + 1 + 10 + 1);
}

/// Writes of a frame into a view's culling parameters, the buffer `params`: offset and byte count.
fn cull_params_writes(commands: &[(Op, Vec<u32>)], params: u32) -> Vec<(u32, u32)> {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::WriteBuffer && o[0] == params)
        .map(|(_, o)| (o[1], o[3]))
        .collect()
}

/// The texture of cell offsets that a frame's culling groups bind, after their buffers.
fn offsets_texture(commands: &[(Op, Vec<u32>)]) -> u32 {
    let group = commands
        .iter()
        .find(|(op, o)| *op == Op::CreateBindGroup && o[1] == layout::CULL)
        .map(|(_, o)| o)
        .expect("the frame binds a culling group");
    assert_eq!(group[3 + 9 * 5 + 1], resource_kind::TEXTURE);
    group[3 + 9 * 5 + 2]
}

/// Writes of a frame into the texture of cell offsets: the view's row and the cells it writes.
fn offsets_writes(commands: &[(Op, Vec<u32>)], texture: u32) -> Vec<(u32, u32)> {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::WriteTexture && o[0] == texture)
        .map(|(_, o)| (o[3], o[5]))
        .collect()
}

#[test]
fn each_view_writes_its_cell_offsets_into_its_own_row_of_a_float_texture() {
    // Each culling thread reads its own cell's offset. The Galaxy S25's driver read a table in the
    // uniform parameters at one thread's index for all of them, so the offsets sit in a texture.
    let mut world = World::new();
    world.move_far_out();
    world.record(true);
    let commands = world.commands();
    let texture = offsets_texture(&commands);
    let created = commands
        .iter()
        .find(|(op, o)| *op == Op::CreateTexture && o[0] == texture)
        .map(|(_, o)| o.clone())
        .expect("the frame creates the texture of cell offsets");
    assert_eq!([created[1], created[4]], [512, format::RGBA32_FLOAT]);
    // The camera's view, row 0, uses the origin cell and the far cell.
    assert_eq!(offsets_writes(&commands, texture), vec![(0, 2)]);
}

#[test]
fn far_from_the_origin_only_the_camera_offsets_upload_when_the_camera_moves() {
    let mut world = World::new();
    let mut mock = MockBackend::default();
    // The objects and the camera 1,000 km out; the batch's rows stay at the origin.
    world.move_far_out();
    let camera = world.camera;
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    let far = world.far_cell();
    for &object in &world.objects {
        let slot = world.scene.resolve(object).unwrap() as usize;
        assert_eq!(world.scene.cells()[slot], far);
    }
    // The planes, then the runs of the cell order that the view culls: the far cell's still
    // objects and the batch's moving rows, which follow them, joined into one. The offsets from
    // the camera to the two cells in use go into the view's row of the offsets texture.
    let params = vec![(0, RANGES), (RANGES, 16)];
    let buffer = views_of(&world.commands())[0].culling[0];
    let texture = offsets_texture(&world.commands());
    assert_eq!(cull_params_writes(&world.commands(), buffer), params);
    assert_eq!(offsets_writes(&world.commands(), texture), vec![(0, 2)]);

    for frame in 2..=5 {
        world.frame = frame;
        world.scene.begin_frame(frame);
        let x = frame as f32 * 0.25;
        world
            .scene
            .set_position(camera, far_out(x, 0.5, 20.0))
            .unwrap();
        world.record(false);
        mock.replay(world.renderer.list(frame).words()).unwrap();
        let commands = world.commands();
        // The static objects keep their matrices on the GPU, and the camera draws nothing: only the
        // batch's rows, after every scene slot, upload.
        let scene_writes = commands
            .iter()
            .filter(|(op, o)| *op == Op::WriteBuffer && o[0] == MATRICES)
            .filter(|(_, o)| o[1] < (SCENE_CAPACITY + 1) * MATRIX_BYTES)
            .count();
        assert_eq!(scene_writes, 0, "frame {frame}");
        assert!(bucket_table_writes(&commands).is_empty(), "frame {frame}");
        assert_eq!(
            cull_params_writes(&commands, buffer),
            params,
            "frame {frame}"
        );
        assert_eq!(
            offsets_writes(&commands, texture),
            vec![(0, 2)],
            "frame {frame}"
        );
    }
}

#[test]
fn an_object_that_moves_into_another_cell_rewrites_its_entry() {
    let mut world = World::new();
    let mut mock = MockBackend::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    let buffer = views_of(&world.commands())[0].culling[0];
    assert_eq!(
        cull_params_writes(&world.commands(), buffer),
        vec![(0, RANGES)]
    );
    let texture = offsets_texture(&world.commands());
    assert_eq!(offsets_writes(&world.commands(), texture), vec![(0, 1)]);

    world.frame = 2;
    world.scene.begin_frame(2);
    let object = world.objects[0];
    world
        .scene
        .set_position(object, [0.0, 0.0, -2_000.0])
        .unwrap();
    world.record(false);
    mock.replay(world.renderer.list(2).words()).unwrap();
    let slot = world.scene.resolve(object).unwrap();
    let commands = world.commands();
    // Its matrix, now relative to its new cell, and its entry, which names that cell, upload.
    assert_eq!(bucket_table_writes(&commands), vec![(slot * 4, 4)]);
    assert!(commands.iter().any(|(op, o)| {
        *op == Op::WriteBuffer && o[0] == MATRICES && o[1] == slot * MATRIX_BYTES
    }));
    // Two runs of the cell order: the origin cell's still objects and the batch's moving rows. The
    // moved object's cell, out of view, lies between them.
    assert_eq!(
        cull_params_writes(&commands, buffer),
        vec![(0, RANGES), (RANGES, 2 * 16)]
    );
    assert_eq!(offsets_writes(&commands, texture), vec![(0, 2)]);
}

/// A WebGPU world spread over 5 x 5 grid cells, with room for `objects` more scene objects, and
/// its static batch.
fn spread_world(objects: u32, rows: u32) -> (World, Handle) {
    let renderer = GpuDrivenRenderer::new(RendererConfig::default());
    let mut world = World::build_sized(renderer, objects + 16);
    let batch = world.spread(objects, rows, 11);
    world.record(true);
    (world, batch)
}

/// The first source of each batch: after the scene's slots, the world's moving batch, then the
/// spread world's static batch.
fn batch_bases(world: &World) -> [u32; 2] {
    let scene_rows = world.scene.capacity() + 1;
    [scene_rows, scene_rows + BATCH_ROWS]
}

/// How many times the camera view's culling pass tests each source in the last frame.
fn tested(world: &World) -> HashMap<u32, u32> {
    let mut tested = HashMap::new();
    for source in world.renderer.culled_sources(ViewId::CAMERA) {
        *tested.entry(source).or_insert(0) += 1;
    }
    tested
}

#[test]
fn each_view_culls_the_sources_of_the_cells_it_can_see_and_every_moving_source() {
    const OBJECTS: u32 = 400;
    const ROWS: u32 = 6000;
    let (mut world, batch) = spread_world(OBJECTS, ROWS);
    let [moving_base, still_base] = batch_bases(&world);
    let sources = still_base + ROWS;
    let mut all_tested = 0;
    for k in 0..10 {
        let k = k as f32;
        world.frame += 1;
        world.scene.begin_frame(world.frame);
        let at = [
            (k * 731.0) % 4000.0 - 2000.0,
            10.0,
            (k * 1173.0) % 4000.0 - 2000.0,
        ];
        world.aim(at, k * 0.9, (k * 0.7).sin() * 0.15);
        world.record(false);
        let tested = tested(&world);
        assert!(
            tested.values().all(|&n| n == 1),
            "pose {k}: a source tested twice"
        );
        // The moving batch's rows are always tested; of the rest, cells out of view leave some.
        let still = sources - BATCH_ROWS;
        let still_tested = tested.len() as u32 - BATCH_ROWS;
        assert!(
            still_tested < still,
            "pose {k}: {still_tested} of {still} other sources tested"
        );
        all_tested += still_tested;
        // Every source whose sphere is in the frustum moved into its cell is tested, and so is
        // every row of the moving batch.
        let frame = *world.renderer.view_frame(ViewId::CAMERA).unwrap();
        let table = world.scene.cell_table();
        let in_view = |spheres: SphereArrays<'_>, row: usize, cell: u32| {
            let offset = frame.camera.offset_to(table.coords(cell));
            let [x, y, z, r] = [spheres.xs, spheres.ys, spheres.zs, spheres.radii].map(|v| v[row]);
            frame.frustum.moved_by(offset).contains_sphere(x, y, z, r)
        };
        let parity = world.scene.parity();
        let scene_spheres = world.scene.world(parity).spheres();
        let mut seen = 0;
        for &object in &world.objects {
            let slot = world.scene.resolve(object).unwrap();
            if in_view(
                scene_spheres,
                slot as usize,
                world.scene.cells()[slot as usize],
            ) {
                seen += 1;
                assert!(tested.contains_key(&slot), "pose {k}: object {slot}");
            }
        }
        let still = world.batches.get(batch).unwrap();
        let rows = still.world(parity).spheres();
        for row in 0..ROWS {
            if in_view(rows, row as usize, still.cells()[row as usize]) {
                seen += 1;
                let source = still_base + row;
                assert!(tested.contains_key(&source), "pose {k}: row {row}");
            }
        }
        assert!(seen > 0, "pose {k} sees nothing");
        let moving = moving_base..moving_base + BATCH_ROWS;
        assert!(
            moving
                .into_iter()
                .all(|source| tested.contains_key(&source))
        );
    }
    let every = 10 * (sources - BATCH_ROWS);
    assert!(all_tested * 3 < every, "{all_tested} of {every} tested");
}

#[test]
fn the_cell_order_follows_creates_destroys_and_moves_between_cells() {
    const OBJECTS: u32 = 60;
    const ROWS: u32 = 500;
    let (mut world, batch) = spread_world(OBJECTS, ROWS);
    let [moving_base, still_base] = batch_bases(&world);
    // A camera high above the square, looking straight down, sees all of it.
    let lens = Perspective {
        fov_degrees: 120.0,
        near: 1.0,
        far: 20_000.0,
        shift: [0.0; 2],
    };
    world.renderer.settings_mut().set_camera(world.camera, lens);
    let (sin, cos) = std::f32::consts::FRAC_PI_4.sin_cos();
    let step = |world: &mut World, structure_changed: bool| {
        world.frame += 1;
        world.scene.begin_frame(world.frame);
        world.aim([0.0, 3000.0, 0.0], 0.0, 0.0);
        world
            .scene
            .set_rotation(world.camera, [-sin, 0.0, 0.0, cos])
            .unwrap();
        world.record(structure_changed);
        tested(world)
    };
    // Each drawn source is tested once. The pass takes the still sources cell by cell, then the
    // moving ones.
    let check = |world: &World, tested: &HashMap<u32, u32>| {
        assert!(tested.values().all(|&n| n == 1));
        for &object in &world.objects {
            let slot = world.scene.resolve(object).unwrap();
            assert!(tested.contains_key(&slot), "object {slot} is left out");
        }
        for source in moving_base..still_base + ROWS {
            assert!(tested.contains_key(&source), "source {source} is left out");
        }
        let rows = world.batches.get(batch).unwrap();
        let (scene, parents) = (&world.scene, world.scene.parents());
        let still_cell = |source: u32| -> Option<u32> {
            if source >= still_base {
                return Some(rows.cells()[(source - still_base) as usize]);
            }
            let mut at = source;
            while at < moving_base {
                if scene.flags()[at as usize] & flags::DYNAMIC != 0 {
                    return None;
                }
                match parents[at as usize] {
                    NO_PARENT => return Some(scene.cells()[source as usize]),
                    parent => at = parent,
                }
            }
            None
        };
        let cells: Vec<Option<u32>> = world
            .renderer
            .culled_sources(ViewId::CAMERA)
            .into_iter()
            .map(still_cell)
            .collect();
        let end = cells
            .iter()
            .rposition(Option::is_some)
            .map_or(0, |at| at + 1);
        assert!(
            cells[..end].iter().all(Option::is_some),
            "a moving source among still ones"
        );
        let still: Vec<u32> = cells[..end].iter().flatten().copied().collect();
        assert!(
            still.windows(2).all(|w| w[0] <= w[1]),
            "still sources out of cell order"
        );
    };
    let tested = step(&mut world, false);
    check(&world, &tested);

    // A new object, and a destroyed one.
    let made = world.scene.reserve().unwrap();
    world
        .scene
        .set_position(made, [1900.0, 0.0, -1900.0])
        .unwrap();
    world.scene.set_local_radius(made, 1.0).unwrap();
    let gone = world.objects.remove(3);
    let gone_slot = world.scene.resolve(gone).unwrap();
    let commands = [
        Command::create(made, Handle::NONE, 1, flags::VISIBLE),
        Command::set_material(made, 1),
        Command::destroy(gone),
    ];
    world
        .scene
        .apply_commands(&commands, world.frame + 1)
        .unwrap();
    world.objects.push(made);
    let tested = step(&mut world, true);
    check(&world, &tested);
    let made_slot = world.scene.resolve(made).unwrap();
    assert_ne!(made_slot, gone_slot);
    assert!(tested.contains_key(&made_slot));
    assert!(
        !tested.contains_key(&gone_slot),
        "the destroyed object is still culled"
    );

    // A still object and a still row move into other cells, with no structure change.
    let slot = world.scene.resolve(world.objects[0]).unwrap() as usize;
    let before = world.scene.cells()[slot];
    world
        .scene
        .set_position(world.objects[0], [-2400.0, 0.0, 2400.0])
        .unwrap();
    let rows = world.batches.get_mut(batch).unwrap();
    rows.positions_mut()[..3].copy_from_slice(&[2400.0, 0.0, 2400.0]);
    rows.mark_dirty(0, 1).unwrap();
    let tested = step(&mut world, false);
    assert_ne!(world.scene.cells()[slot], before);
    check(&world, &tested);
}

/// Writes to the layer table in a frame's commands: offset and byte count.
fn layer_table_writes(commands: &[(Op, Vec<u32>)]) -> Vec<(u32, u32)> {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::WriteBuffer && o[0] == SOURCE_LAYERS)
        .map(|(_, o)| (o[1], o[3]))
        .collect()
}

#[test]
fn new_layers_rewrite_the_layer_table_without_a_rebuild() {
    let mut world = World::new();
    let mut mock = MockBackend::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    assert!(world.scene.take_structure_changed());
    // The first frame writes the mask of every source: the scene's slots, then the batch's rows.
    let sources = SCENE_CAPACITY + 1 + BATCH_ROWS;
    assert_eq!(
        layer_table_writes(&world.commands()),
        vec![(0, sources * 4)]
    );
    // The culling tests the camera's view against the mask of a new camera: layer 0.
    let view_layers = |world: &World| world.renderer.view_frame(ViewId::CAMERA).unwrap().layers;
    assert_eq!(view_layers(&world), DEFAULT_LAYERS);

    // An object moves to layer 1, and the camera draws layers 0 and 1. Only the object's mask
    // uploads, and the view's culling and its pass in the render graph take the new mask.
    world.frame = 2;
    let object = world.objects[1];
    world
        .scene
        .apply_commands(&[Command::set_layers(object, 0b10)], 2)
        .unwrap();
    assert!(!world.scene.take_structure_changed());
    world
        .renderer
        .settings_mut()
        .set_layers(ViewId::CAMERA, 0b11);
    assert!(!world.record(false));
    mock.replay(world.renderer.list(2).words()).unwrap();
    let commands = world.commands();
    assert_eq!(count(&commands, Op::BeginBundle), 0);
    assert_eq!(count(&commands, Op::CreateBuffer), 0);
    let slot = world.scene.resolve(object).unwrap();
    assert_eq!(layer_table_writes(&commands), vec![(slot * 4, 4)]);
    assert!(bucket_table_writes(&commands).is_empty());
    assert_eq!(view_layers(&world), 0b11);
    let graph = world.renderer.render_graph();
    assert_eq!(graph.pass_layers(graph.find_pass("Opaque").unwrap()), 0b11);

    // The batch moves to layer 2: every one of its rows takes the mask, active or not.
    world.frame = 3;
    world
        .batches
        .get_mut(world.batch)
        .unwrap()
        .set_layers(0b100);
    assert!(!world.record(false));
    mock.replay(world.renderer.list(3).words()).unwrap();
    let base = SCENE_CAPACITY + 1;
    assert_eq!(
        layer_table_writes(&world.commands()),
        vec![(base * 4, BATCH_ROWS * 4)]
    );

    // A frame that changes no mask writes none.
    world.frame = 4;
    world.record(false);
    mock.replay(world.renderer.list(4).words()).unwrap();
    assert!(layer_table_writes(&world.commands()).is_empty());
}

#[test]
fn each_view_culls_with_its_own_layers() {
    let mut world = World::new();
    let side = world.add_view([5.0, 0.0, 6.0]);
    world.renderer.settings_mut().set_layers(side, 0b1010);
    world.record(true);
    MockBackend::default()
        .replay(world.renderer.list(1).words())
        .unwrap();
    // Both views cull the same layer table, each with its own mask.
    let views = views_of(&world.commands());
    assert_eq!(views[0].culling[6], SOURCE_LAYERS);
    assert_eq!(views[1].culling[6], SOURCE_LAYERS);
    let layers = |view| world.renderer.view_frame(view).unwrap().layers;
    assert_eq!(layers(ViewId::CAMERA), DEFAULT_LAYERS);
    assert_eq!(layers(side), 0b1010);
}

#[test]
fn the_gpu_lists_the_lights_in_frames_whose_lights_changed() {
    let light = |z: f32| VisibleLight {
        position: [0.0, 0.0, z],
        range: 3.0,
        color: [1.0; 3],
        decay: 2.0,
        direction: [0.0; 3],
        cone_cos: POINT_CONE[0],
        penumbra_cos: POINT_CONE[1],
        kind: kind::POINT,
        light: 1,
        shadow: 0.0,
        ..VisibleLight::default()
    };
    let dispatches = |world: &World| -> Vec<Vec<u32>> {
        world
            .commands()
            .into_iter()
            .filter(|(op, _)| *op == Op::Dispatch)
            .map(|(_, operands)| operands)
            .collect()
    };
    // The bytes of each upload of the light clustering parameters, and of the light list that
    // follows it.
    let uploads = |world: &World| -> Vec<[u32; 2]> {
        let writes: Vec<u32> = world
            .commands()
            .into_iter()
            .filter(|(op, _)| *op == Op::WriteBuffer)
            .map(|(_, o)| o[3])
            .collect();
        writes
            .windows(2)
            .filter(|pair| pair[0] == CLUSTER_PARAMS_BYTES)
            .map(|pair| [pair[0], pair[1]])
            .collect()
    };
    let both = vec![[CLUSTER_PARAMS_BYTES, 2 * sizes::LIGHT_RECORD_BYTES]];
    let mut world = World::new();
    let mut mock = MockBackend::default();
    world.lights = vec![light(-5.0), light(-9.0)];
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    // The CPU uploads the light list and the parameters. The GPU fits the slices in one
    // workgroup, fills the grid in three steps (a run of tiles of each slice, then every cluster
    // in one workgroup, then the runs of tiles again), reduces the depth in a clear and a
    // dispatch, and culls the view and orders the copies that it kept, the batch's large bucket
    // through its table.
    assert_eq!(uploads(&world), both);
    let tiles = [DEFAULT_GRID.tiles().div_ceil(128), DEFAULT_GRID.slices, 1];
    let found = dispatches(&world);
    assert_eq!(found.len(), 10);
    assert_eq!(
        found[..4],
        [vec![1, 1, 1], tiles.to_vec(), vec![1, 1, 1], tiles.to_vec()]
    );

    // Nothing uploads while the lights and the view stay, but the GPU fills the grid again, in
    // case the thread that draws skipped the dispatches of pipelines it was still building.
    world.frame = 2;
    world.record(false);
    mock.replay(world.renderer.list(2).words()).unwrap();
    assert!(uploads(&world).is_empty());
    assert_eq!(dispatches(&world).len(), 10);

    // A light that moves uploads the list again.
    world.frame = 3;
    world.lights[1] = light(-8.0);
    world.record(false);
    mock.replay(world.renderer.list(3).words()).unwrap();
    assert_eq!(uploads(&world), both);
    assert_eq!(dispatches(&world).len(), 10);

    // Without lights the shaders skip the grid, and the GPU fills none: the view's culling and the
    // order of its copies remain.
    world.frame = 4;
    world.lights.clear();
    world.record(false);
    mock.replay(world.renderer.list(4).words()).unwrap();
    assert_eq!(dispatches(&world).len(), 4);
    let frame = world.renderer.view_frame(ViewId::CAMERA).unwrap();
    assert_eq!(frame.uniform.cluster_grid[2], 0.0);
}

/// One draw of a bundle as the bundle has set it up: its pipeline's template and permutation, the
/// buffer of its instances at vertex slot 1 with the byte range it binds, and the groups after the
/// frame's.
#[derive(Debug)]
struct BundleDraw {
    template: u32,
    permutation: u32,
    instances: u32,
    range: std::ops::Range<u32>,
    groups: [u32; 3],
}

/// Every indirect draw that the frame's bundles record.
fn bundle_draws(commands: &[(Op, Vec<u32>)]) -> Vec<BundleDraw> {
    let pipelines: HashMap<u32, (u32, u32)> = commands
        .iter()
        .filter(|(op, _)| *op == Op::CreateRenderPipeline)
        .map(|(_, o)| (o[0], (o[1], o[2])))
        .collect();
    let (mut pipeline, mut instances, mut groups) = (0, 0, [0; 3]);
    let mut range = 0..0;
    let mut draws = Vec::new();
    for (op, o) in commands {
        match op {
            Op::BeginBundle => (pipeline, instances, groups) = (0, 0, [0; 3]),
            Op::SetPipeline => pipeline = o[0],
            Op::SetVertexBuffer if o[0] == 1 => {
                instances = o[1];
                range = o[2]..o[2] + o[3];
            }
            Op::SetBindGroup if (1..=3).contains(&o[0]) => groups[o[0] as usize - 1] = o[1],
            Op::DrawIndexedIndirect => {
                let (template, permutation) = pipelines[&pipeline];
                draws.push(BundleDraw {
                    template,
                    permutation,
                    instances,
                    range: range.clone(),
                    groups,
                });
            }
            _ => {}
        }
    }
    draws
}

#[test]
fn with_index_instances_the_culled_buckets_draw_source_indices_beside_the_index_group() {
    use null3d_gpu::drawlist::{permutation, sizes, template, vertex};
    use null3d_render::materials::{CustomShading, Shading};

    for index_instances in [false, true] {
        let mut world = World::with_config(RendererConfig {
            index_instances,
            ..RendererConfig::default()
        });
        world.cast_sun_shadows(2);
        // The shown objects cast shadows and receive them.
        let both = flags::CAST_SHADOWS | flags::RECEIVE_SHADOWS;
        let commands: Vec<_> = world.objects[..3]
            .iter()
            .map(|&object| Command::set_flags(object, both, both))
            .collect();
        world.scene.apply_commands(&commands, world.frame).unwrap();
        // A custom material reads the culling shader's copies, with the switch or without.
        let custom = Shading::Custom(CustomShading {
            template: template::CUSTOM_FIRST,
            attributes: vertex::UV0,
            base_color: true,
            textures: 0,
            transmission: false,
            row_values: false,
            caster: false,
            object_ids: false,
            shapes_depth: false,
        });
        world.add_object(&common::grid(1, 1), custom);
        let mut mock = MockBackend::default();
        let commands = world.step(&mut mock, true);

        // The resources that each bind group of a layout binds, by binding, after the group's id.
        let groups_of = |kind: u32| -> Vec<Vec<u32>> {
            commands
                .iter()
                .filter(|(op, o)| *op == Op::CreateBindGroup && o[1] == kind)
                .map(|(_, o)| {
                    let buffers = (0..o[2] as usize).map(|b| o[5 + 5 * b]);
                    std::iter::once(o[0]).chain(buffers).collect()
                })
                .collect()
        };
        // Each view's culling group binds the same nine buffers, the cell offsets texture, the
        // skin firsts texture and the distance ranges texture with the switch or without: the
        // indices share the compacted instance buffer.
        let culling = groups_of(layout::CULL);
        assert_eq!(culling.len(), 3, "the camera and two cascades: {culling:?}");
        assert!(culling.iter().all(|group| group.len() == 1 + 12));
        // With the switch, each view's index group binds its culling parameters, the matrices, the
        // bucket tables of the layout it draws and the cell offsets texture, as its culling group
        // does.
        let indexed = groups_of(layout::INSTANCE_INDEX);
        assert_eq!(indexed.len(), if index_instances { 3 } else { 0 });
        for group in &indexed {
            let cull = culling.iter().find(|c| c[1] == group[1]).unwrap();
            assert_eq!(group.len(), 1 + 5);
            assert_eq!(group[1..5], cull[1..5]);
            assert_eq!(group.last(), cull.get(10));
        }

        let draws = bundle_draws(&commands);
        for draw in &draws {
            let reads_index = draw.permutation & permutation::INSTANCE_INDEX != 0;
            let engine_template = draw.template < template::CUSTOM_FIRST;
            assert_eq!(reads_index, index_instances && engine_template, "{draw:?}");
            // Every draw reads its view's compacted instance buffer. One that reads indices binds
            // its view's index group right after the frame's: these templates sample no maps.
            let view = culling
                .iter()
                .find(|c| c[5] == draw.instances)
                .unwrap_or_else(|| panic!("a view's compacted buffer: {draw:?}"));
            if reads_index {
                let group = indexed.iter().find(|g| g[1] == view[1]).unwrap();
                assert_eq!(draw.groups[0], group[0], "{draw:?}");
            }
        }
        // In each view's buffer, the index slices start after the last copy slice, at whole
        // entries, and fit in the buffer.
        for view in &culling {
            let in_view = || draws.iter().filter(|d| d.instances == view[5]);
            let reads_index = |d: &&BundleDraw| d.permutation & permutation::INSTANCE_INDEX != 0;
            let copies_end = in_view()
                .filter(|d| !reads_index(d))
                .map(|d| d.range.end)
                .max()
                .unwrap_or(0);
            let size = commands
                .iter()
                .filter(|(op, o)| *op == Op::CreateBuffer && o[0] == view[5])
                .map(|(_, o)| o[1])
                .next_back()
                .unwrap();
            for draw in in_view().filter(reads_index) {
                assert!(
                    draw.range.start >= copies_end,
                    "{draw:?} after {copies_end}"
                );
                assert_eq!(draw.range.start % sizes::INDEX_STRIDE, 0);
                assert!(draw.range.end <= size, "{draw:?} in {size} bytes");
            }
        }
        // The scene's lit and unlit buckets in the camera's bundle, and the casters' in each
        // cascade's, read indices; the custom material's bucket reads copies.
        let by_index = draws
            .iter()
            .filter(|d| d.permutation & permutation::INSTANCE_INDEX != 0)
            .count();
        assert!(draws.iter().any(|d| d.template >= template::CUSTOM_FIRST));
        if index_instances {
            assert!(by_index >= 3 + 2, "{draws:?}");
        } else {
            assert_eq!(by_index, 0);
        }
    }
}

#[test]
fn the_direct_path_culls_on_the_cpu_and_draws_each_bucket_with_its_count() {
    let mut world = World::with_config(RendererConfig {
        direct_draws: true,
        ..RendererConfig::default()
    });
    world.record(true);
    MockBackend::default()
        .replay(world.renderer.list(world.frame).words())
        .unwrap();
    let commands = world.commands();
    // No culling dispatch reads the buckets, and no draw reads an indirect buffer: the CPU
    // counted each bucket's instances before the frame recorded.
    assert!(
        !commands
            .iter()
            .any(|(op, o)| *op == Op::CreateBindGroup && o[1] == layout::CULL),
        "the direct path binds no culling group"
    );
    assert_eq!(count(&commands, Op::DrawIndexedIndirect), 0);
    let counts: Vec<u32> = commands
        .iter()
        .filter(|(op, _)| *op == Op::DrawIndexed)
        .map(|(_, o)| o[1])
        .collect();
    assert!(!counts.is_empty(), "the frame draws its buckets");
    // The camera sees the batch's rows and the objects that draw, so a bucket of the box and the
    // lit material counts them both.
    assert!(
        counts.iter().any(|&instances| instances > BATCH_ROWS),
        "{counts:?}"
    );
    // The visible instances went into the buffer that each draw reads at vertex slot 1, which
    // the frame uploaded.
    let visible: Vec<u32> = commands
        .iter()
        .filter(|(op, o)| *op == Op::SetVertexBuffer && o[0] == 1)
        .map(|(_, o)| o[1])
        .collect();
    assert!(!visible.is_empty(), "a draw binds its view's instances");
    for buffer in visible {
        assert!(
            commands
                .iter()
                .any(|(op, o)| *op == Op::WriteBuffer && o[0] == buffer),
            "the frame uploads the instances that the draws read"
        );
    }
}

#[test]
fn the_direct_path_uploads_each_bucket_s_visible_copies() {
    let mut world = World::with_config(RendererConfig {
        direct_draws: true,
        ..RendererConfig::default()
    });
    world.record(true);
    let commands = world.commands();
    // The buffer that a draw binds at vertex slot 1 holds the view's copies, and the frame
    // writes them there.
    let visible: Vec<u32> = commands
        .iter()
        .filter(|(op, o)| *op == Op::SetVertexBuffer && o[0] == 1)
        .map(|(_, o)| o[1])
        .collect();
    assert!(!visible.is_empty(), "a draw binds its view's instances");
    let writes: Vec<(u32, u32)> = commands
        .iter()
        .filter(|(op, o)| *op == Op::WriteBuffer && visible.contains(&o[0]))
        .map(|(_, o)| (o[1], o[3]))
        .collect();
    // Every bucket that draws sends its copies up on their own, so the frame never holds a copy
    // of each row that a bucket could draw. The world draws three buckets.
    assert!(
        writes.len() > 1,
        "each bucket's copies go up in a write of their own: {writes:?}"
    );
    for (offset, size) in writes {
        assert_eq!(offset % sizes::INSTANCE_STRIDE, 0, "{offset}");
        assert_eq!(size % sizes::INSTANCE_STRIDE, 0, "{size}");
    }
}

/// The direct path's instance buffer binds at vertex slot 1 and no group reads it, so the device's
/// largest buffer bounds it, not its largest storage binding. A mesh that switches to a level in a
/// fading band draws every copy through the fade buckets of both levels, so the compacted layout
/// holds each copy twice and reaches past the binding, while the sources still fit the binding that
/// they must obey.
#[test]
fn the_direct_path_sizes_its_instance_buffer_past_the_storage_binding() {
    /// The box mesh that the world's first objects draw, by engine id.
    const BOX: u32 = 1;
    let binding = 1024 * 1024;
    let rows = 15_000;
    let mut world = World::with_config(RendererConfig {
        direct_draws: true,
        storage_binding_bytes: binding,
        ..RendererConfig::default()
    });
    // A lower level that switches 18.5 meters from the camera, inside its fading band at 20
    // meters, so every row at the origin takes a copy in both levels' fade buckets.
    let lower = world
        .renderer
        .settings_mut()
        .meshes_mut()
        .add(&base_sphere(0.5, [8, 6]))
        .unwrap()
        + 1;
    world
        .renderer
        .settings_mut()
        .set_mesh_levels(BOX, &[lower], &[18.5], &[Switch::Distance], &[0], 0b10)
        .unwrap();
    let slot = world.scene.slots().resolve(world.objects[0]).unwrap() as usize;
    let material = world.scene.materials()[slot];
    let batch = world
        .batches
        .create(rows, false, false, BOX, material, 0.9)
        .unwrap();
    let batch = world.batches.get_mut(batch).unwrap();
    batch.set_active_count(rows).unwrap();
    world.record(true);
    let commands = world.commands();
    let visible = commands
        .iter()
        .find(|(op, o)| *op == Op::SetVertexBuffer && o[0] == 1)
        .map(|(_, o)| o[1])
        .expect("a draw binds its view's instances");
    let size = commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateBuffer && o[0] == visible)
        .map(|(_, o)| o[1])
        .next_back()
        .expect("the frame makes the buffer that the draw reads");
    // The compacted layout reaches past the binding, so its buffer must hold more than a binding
    // may.
    let written = commands
        .iter()
        .filter(|(op, o)| *op == Op::WriteBuffer && o[0] == visible)
        .map(|(_, o)| o[1] + o[3])
        .max()
        .expect("the frame uploads the copies that the draws read");
    assert!(
        written > binding,
        "the compacted layout ends at {written} bytes, inside the {binding}-byte storage binding"
    );
    assert!(
        size > binding,
        "the instance buffer holds {size} bytes, past the {binding}-byte storage binding"
    );
}

/// The cluster pass binds the scene's patch table and its indices whole, so the storage binding
/// bounds them. The direct path records no cluster pass and reads neither table, so it builds
/// neither and draws the tree's mesh from its whole triangle list. A tree whose index table passes
/// the binding records there, and the culled path draws its mesh whole too rather than fail the
/// frame at the binding.
#[test]
fn a_direct_path_frame_builds_no_cluster_table() {
    use null3d_gpu::drawlist::template;
    use null3d_render::gpu_driven::cluster_table_buffers;
    use null3d_render::materials::Shading;
    use null3d_render::patches::PatchTree;

    /// The indices of one patch, past the binding below at four bytes each.
    const INDICES: u32 = 300_000;
    let binding = 1024 * 1024;
    let tree = || {
        PatchTree::new(
            [0, 1, 2].repeat(INDICES as usize / 3),
            vec![[0.0, 0.0, 0.0, 1.0]],
            vec![[0, INDICES, 0, 0]],
            0,
            4,
        )
        .expect("a tree over the grid's four vertices")
    };
    let world = |direct_draws: bool| {
        let mut world = World::with_config(RendererConfig {
            direct_draws,
            storage_binding_bytes: binding,
            ..RendererConfig::default()
        });
        let mesh = world.add_object(&common::grid(1, 1), Shading::Lit);
        world
            .renderer
            .set_mesh_patches(mesh, Some(tree()))
            .expect("a tree of one patch, which the mesh's bucket draws");
        world
    };
    let (patches, indices) = cluster_table_buffers();

    let mut direct = world(true);
    direct
        .try_record(true)
        .expect("the direct path builds no cluster table, so its size does not bound the frame");
    assert!(
        !direct
            .commands()
            .iter()
            .any(|(op, o)| *op == Op::CreateBuffer && (o[0] == patches || o[0] == indices)),
        "the direct path made a cluster table"
    );

    let mut culled = world(false);
    culled
        .try_record(true)
        .expect("the culled path draws a tree past the binding whole rather than fail its frame");
    assert!(
        !culled
            .commands()
            .iter()
            .any(|(op, o)| *op == Op::CreateComputePipeline && o[1] == template::CLUSTER),
        "the culled path draws no patch of a tree past the binding"
    );
}

#[test]
fn a_material_that_keeps_its_display_color_draws_the_tone_mask() {
    use null3d_gpu::drawlist::template;
    use null3d_render::frame::CanvasOutput;
    use null3d_render::gpu_driven::view_frame;
    use null3d_render::materials::{Shading, feature};
    use null3d_render::output::{Antialias, SceneColor};

    // The HDR path, whose final pass reads the mask. The 8-bit path applies the flag in the
    // material's own shader and draws no mask.
    let config = RendererConfig {
        canvas: CanvasOutput {
            scene_color: SceneColor::from_format(format::RGBA16_FLOAT),
            antialias: Antialias::None,
            transparent: false,
        },
        ..RendererConfig::default()
    };
    for direct_draws in [false, true] {
        let config = RendererConfig {
            direct_draws,
            ..config
        };
        let mut world = World::build_sized(GpuDrivenRenderer::new(config), 64);
        world.add_object_with(
            &base_sphere(0.5, [8, 6]),
            Shading::Unlit,
            feature::NO_TONE_MAP,
        );
        let mut mock = MockBackend::default();
        let mut made = Vec::new();
        let mut drew = false;
        let mut uploaded = false;
        // The tone view's frame uniform, asked of the builder rather than pinned here, so the
        // numbering can move without this test reading the wrong buffer.
        let frame = view_frame(ViewId::TONE);
        for _ in 0..4 {
            let commands = world.step(&mut mock, true);
            made = commands
                .iter()
                .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[1] == template::TONE_MASK)
                .map(|(_, o)| o[0])
                .collect();
            drew = commands
                .iter()
                .any(|(op, o)| *op == Op::SetPipeline && made.contains(&o[0]));
            uploaded = commands
                .iter()
                .any(|(op, o)| *op == Op::WriteBuffer && o[0] == frame);
            if drew {
                break;
            }
        }
        assert!(
            !made.is_empty(),
            "the engine makes the tone mask's pipeline for the material's bucket, direct draws {direct_draws}"
        );
        assert!(
            drew,
            "the mask pass draws the material's bucket with the tone mask's pipeline, direct draws {direct_draws}"
        );
        assert!(
            uploaded,
            "the tone view reads the camera's frame, so its vertices reach the scene's places, direct draws {direct_draws}"
        );
    }
}

#[test]
fn a_skinned_object_with_its_own_bias_draws_from_a_bucket_of_its_own() {
    // Two skinned objects of one mesh share a bucket, whose sphere holds both, so one instanced
    // draw covers them. A bucket holds one threshold bias, so an object that sets a bias of its own
    // must draw from a bucket of its own: the shader reads the bias from the bucket alone, and
    // before this it read the shared bucket's 1 and ignored the object's.
    let mut world = World::new();
    let first = world.add_skinned([-1.0, 0.0, 0.0]);
    let second = world.add_twin(first, [1.0, 0.0, 0.0]);
    // The first frames build the skinned pipelines, so compare two frames that both draw them.
    world.record(true);
    world.frame += 1;
    world.record(true);
    let shared = count(&world.commands(), Op::DrawIndexedIndirect);
    world
        .scene
        .apply_commands(&[Command::set_level_bias(second, 0.5)], world.frame)
        .unwrap();
    world.frame += 1;
    world.record(true);
    assert_eq!(
        count(&world.commands(), Op::DrawIndexedIndirect),
        shared + 1,
        "the biased skinned object draws from a bucket of its own"
    );
}

/// The matrix buffer as the lists leave it on the GPU: each write's rows, read from the core's
/// memory that the write names.
#[derive(Default)]
struct GpuMatrices {
    rows: Vec<[f32; 12]>,
    /// The rows that the last list wrote.
    written: usize,
}

impl GpuMatrices {
    fn replay(&mut self, world: &World) {
        let parity = world.scene.parity();
        let mut sources = vec![world.scene.world(parity).matrices()];
        let batches = world.batches.iter();
        sources.extend(batches.map(|(_, batch)| batch.world(parity).matrices()));
        self.written = 0;
        for (op, o) in world.commands() {
            if op == Op::CreateBuffer && o[0] == MATRICES {
                self.rows = vec![[f32::NAN; 12]; (o[1] / MATRIX_BYTES) as usize];
            } else if op == Op::WriteBuffer && o[0] == MATRICES {
                let (first, bytes) = ((o[1] / MATRIX_BYTES) as usize, o[3] as usize);
                let rows = sources
                    .iter()
                    .find_map(|rows| {
                        // A list holds the low half of an address.
                        let at = o[2].wrapping_sub(rows.as_ptr() as usize as u32) as usize;
                        rows.get(at / 4..(at + bytes) / 4)
                    })
                    .expect("the write reads the core's matrices");
                for (row, matrix) in rows.as_chunks::<12>().0.iter().enumerate() {
                    self.rows[first + row] = *matrix;
                    self.written += 1;
                }
            }
        }
    }

    /// Checks the matrix of every row that may draw.
    fn check(&self, world: &World) {
        let parity = world.scene.parity();
        let compare = |base: usize, matrices: &[f32], count: u32, what: &str| {
            let rows = matrices.as_chunks::<12>().0;
            for (row, matrix) in rows.iter().take(count as usize).enumerate() {
                let held = self.rows[base + row];
                assert_eq!(held, *matrix, "frame {}, {what}, row {row}", world.frame);
            }
        };
        let scene = world.scene.world(parity).matrices();
        for object in &world.objects {
            let slot = object.slot() as usize;
            compare(slot, &scene[slot * 12..], 1, "an object");
        }
        let mut base = world.scene.capacity() as usize + 1;
        for (_, batch) in world.batches.iter() {
            let active = batch.frame_active_count(parity);
            compare(base, batch.world(parity).matrices(), active, "a batch");
            base += batch.capacity() as usize;
        }
    }
}

/// Batches that join, leave, move, fill, hide and show during play, with frames that never reach
/// the GPU and a lost device between them, leave every row's matrix on the GPU. A batch that joins
/// after the others uploads its own rows, and theirs stay as they are.
#[test]
fn a_batch_that_joins_leaves_the_matrices_of_the_others_in_place() {
    const ROWS: u32 = 40;
    const MANY_ROWS: u32 = 20_000;
    // The world's own batch stands still, so its rows go up only when they must.
    let renderer = GpuDrivenRenderer::new(RendererConfig::default());
    let mut world = World::build_with(renderer, SCENE_CAPACITY, false);
    let mut gpu = GpuMatrices::default();
    let mut mock = MockBackend::default();
    let mut joined: Vec<Handle> = Vec::new();
    let mut rng = common::Rng::new(9);
    let mut structure = true;
    let (mut alone, mut grown) = (0, false);
    for step in 0..600 {
        let mut joins = false;
        let quiet = !structure;
        match (rng.next() * 8.0) as u32 {
            0 if joined.len() < 3 => {
                // One batch is so large that the matrices need a larger buffer.
                let grows = step > 300 && !grown;
                grown |= grows;
                let rows = if grows { MANY_ROWS } else { ROWS };
                let batch = world.batches.create(rows, false, false, 1, 1, 0.9);
                let batch = batch.unwrap();
                let rows = world.batches.get_mut(batch).unwrap();
                rows.positions_mut().fill(step as f32);
                rows.set_active_count(ROWS / 2).unwrap();
                joins = !grows && world.batches.iter().last().unwrap().0 == batch;
                joined.push(batch);
                structure = true;
            }
            1 if !joined.is_empty() => {
                let batch = joined.remove((rng.next() * joined.len() as f32) as usize);
                let cells = world.scene.cell_table_mut();
                world.batches.destroy(batch, world.frame, cells).unwrap();
                structure = true;
            }
            2 if !joined.is_empty() => {
                let rows = world.batches.get_mut(joined[0]).unwrap();
                rows.positions_mut()[3..9].fill(step as f32 + 0.5);
                rows.mark_dirty(1, 2).unwrap();
            }
            3 if !joined.is_empty() => {
                let rows = world.batches.get_mut(joined[0]).unwrap();
                rows.set_active_count(1 + (rng.next() * (ROWS - 1) as f32) as u32)
                    .unwrap();
            }
            4 => {
                let object = world.objects[step % 4];
                world
                    .scene
                    .set_position(object, [step as f32, 0.0, 0.0])
                    .unwrap();
            }
            5 => {
                let shown = if rng.chance(0.5) { flags::VISIBLE } else { 0 };
                let command = Command::set_flags(world.objects[1], flags::VISIBLE, shown);
                let frame = world.frame;
                world.scene.apply_commands(&[command], frame).unwrap();
            }
            6 if rng.chance(0.1) => {
                world.renderer.reset_gpu();
                mock = MockBackend::default();
                structure = true;
            }
            _ => {}
        }
        if rng.chance(0.1) {
            // A frame that stops before it records, so this step's change never reaches the GPU.
            structure = world.stop();
            world.frame += 1;
            continue;
        }
        // Only a rebuild compares rows, and a frame where nothing joins or leaves makes none.
        let rebuilt = world.record(structure);
        assert_eq!(rebuilt, structure, "frame {}", world.frame);
        mock.replay(world.renderer.list(world.frame).words())
            .unwrap();
        mock.finish_reads();
        gpu.replay(&world);
        gpu.check(&world);
        if joins
            && quiet
            && world
                .commands()
                .iter()
                .all(|(op, o)| *op != Op::CreateBuffer || o[0] != MATRICES)
        {
            let own = (ROWS / 2 + world.scene.slots().high_water()) as usize;
            assert!(gpu.written <= own + 2, "{} rows for {own}", gpu.written);
            alone += 1;
        }
        structure = false;
        world.frame += 1;
    }
    assert!(alone > 5, "{alone} batches joined alone");
    assert!(grown);
}

/// Adds a full-screen pass's view, which draws no scene.
fn add_full_screen_view(world: &mut World) {
    let pass = Fullscreen {
        template: template::CUSTOM_FIRST + 2,
        fallback: false,
        format: 0,
        history: false,
        layers: 1,
        steps: 1,
        reset: 0,
        source: PassSource::SceneColor,
        depth: false,
        values: [0.0; EFFECT_FLOATS],
        maps: EffectMaps::NONE,
    };
    let target = ViewTarget {
        size: Some((64, 64)),
        ..ViewTarget::default()
    };
    let names = ViewNames {
        pass: "Mine".into(),
        target: "mine".into(),
        reads: Vec::new(),
    };
    let view = world
        .renderer
        .settings_mut()
        .add_named_view(View::fullscreen(pass, target), names)
        .unwrap();
    world.show(view);
}

/// The buffers that a frame creates for views that draw the scene: each view's compacted instances
/// and its indirect draws.
fn scene_view_buffers(commands: &[(Op, Vec<u32>)]) -> Vec<u32> {
    let both = buffer_usage::VERTEX | buffer_usage::STORAGE;
    commands
        .iter()
        .filter(|(op, o)| {
            *op == Op::CreateBuffer && (o[2] & both == both || o[2] & buffer_usage::INDIRECT != 0)
        })
        .map(|(_, o)| o[0])
        .collect()
}

#[test]
fn a_view_that_stops_drawing_keeps_its_culling_buffers_and_draws_with_them_again() {
    let mut world = World::new();
    let side = world.add_view([5.0, 0.0, 6.0]);
    world.record(true);
    MockBackend::default()
        .replay(world.renderer.list(world.frame).words())
        .unwrap();
    let first = world.commands();
    let drawn = views_of(&first);
    assert_eq!(
        drawn.len(),
        2,
        "the camera and the second view cull and draw"
    );
    let kept = drawn[1].culling[4..6].to_vec();
    // The culling group that binds the second view's compacted instances.
    let group = first
        .iter()
        .find(|(op, o)| {
            *op == Op::CreateBindGroup && o[1] == layout::CULL && o[5 + 5 * 4] == kept[0]
        })
        .map(|(_, o)| o[0])
        .expect("a culling group binds the second view's instances");
    world.frame += 1;
    // A view switched off draws no scene frame, and keeps the buffers it has.
    world.renderer.settings_mut().set_view_enabled(side, false);
    world.record(true);
    let hidden = world.commands();
    assert!(
        scene_view_buffers(&hidden).is_empty(),
        "a view that rests makes no culling buffers"
    );
    assert!(
        hidden
            .iter()
            .all(|(op, o)| *op != Op::DestroyBuffer || !kept.contains(&o[0])),
        "a view that rests keeps the buffers it has: {kept:?}"
    );
    world.frame += 1;
    // Shown again, it culls with the group and buffers it kept, without making new ones.
    world.renderer.settings_mut().set_view_enabled(side, true);
    world.record(true);
    let shown = world.commands();
    assert!(
        scene_view_buffers(&shown).is_empty(),
        "a view shown again makes no new culling buffers"
    );
    let mut bound = 0;
    let mut culled = false;
    for (op, o) in &shown {
        match op {
            Op::SetBindGroup => bound = o[1],
            Op::Dispatch if bound == group => culled = true,
            _ => {}
        }
    }
    assert!(culled, "the second view culls with the group it kept");
}

#[test]
fn a_full_screen_view_takes_no_culling_buffers_of_its_own() {
    let mut world = World::new();
    world.record(true);
    let camera = scene_view_buffers(&world.commands());
    assert_eq!(
        camera.len(),
        2,
        "the camera has compacted instances and indirect draws: {camera:?}"
    );
    add_full_screen_view(&mut world);
    world.record(true);
    let after_full_screen = scene_view_buffers(&world.commands());
    assert!(
        after_full_screen.is_empty(),
        "a full-screen view made scene culling buffers: {after_full_screen:?}"
    );
    world.add_view([5.0, 0.0, 6.0]);
    world.record(true);
    let second = scene_view_buffers(&world.commands());
    assert_eq!(
        second.len(),
        2,
        "a second camera view gets compacted instances and indirect draws of its own: {second:?}"
    );
    assert!(second.iter().all(|id| !camera.contains(id)));
}
