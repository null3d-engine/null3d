//! The WebGL2 frame builder, checked through the mock backend, which rejects what a real GPU
//! would, by decoding the lists it records, and by its culling output.

mod common;

use common::blended::blended_pair;
use common::{BATCH_ROWS, LENS, World, base_sphere, count, far_out, grid};
use null3d_core::cells::CELL_SHIFT;
use null3d_core::clusters::{CLUSTER_ROWS, CLUSTER_SHIFT};
use null3d_core::handle::Handle;
use null3d_core::layers::DEFAULT_LAYERS;
use null3d_core::levels::Switch;
use null3d_core::lights::SunShadow;
use null3d_core::scene::{Command, flags};
use null3d_gpu::caps::OFFSET_ALIGNMENT;
use null3d_gpu::drawlist::{NO_TARGET, Op, format, index_format, sizes};
use null3d_gpu::mock::MockBackend;
use null3d_render::camera::Perspective;
use null3d_render::cpu_culled::test_ids::{
    CLUSTERS, DRAWS, FRAME, INSTANCES_GROUP, RESIDENT, STREAMED, VISIBLE,
};
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::{FrameBuilder, MERGE_GAP_ROWS, NO_MESH, RecordError};
use null3d_render::graph::ALL_LAYERS;
use null3d_render::materials::{Shading, feature};
use null3d_render::patches::PatchTree;
use null3d_render::view::{View, ViewId};

/// Bytes of one frame's slot in the frame uniform ring: the uniform block, aligned for binding,
/// then the offsets from the camera to 512 cells.
const FRAME_SLOT: u32 = OFFSETS_AT + 512 * 16;
/// Where a frame's slot holds the offsets from the camera to the cells.
const OFFSETS_AT: u32 = sizes::FRAME_UNIFORM_BYTES.next_multiple_of(OFFSET_ALIGNMENT);
/// Scene slots up to the highest the world uses: slot 0 is never used, then the camera and four
/// objects.
const SCENE_ROWS: u32 = 6;

fn world(multi_draw: bool) -> World<CpuCulledRenderer> {
    World::build(CpuCulledRenderer::new(CpuCulledConfig {
        multi_draw,
        ..CpuCulledConfig::default()
    }))
}

/// The first id that a tree's index buffer takes, which sits above every other id.
const PATCH_INDEX: u32 = 1 << 22;
/// The first id that a tree's copy of its mesh's vertices takes, after the index buffers' range.
const PATCH_VERTICES: u32 = PATCH_INDEX + (1 << 21);

/// A world on a device that draws many ranges in one call and takes flat values from a
/// primitive's first vertex.
fn first_vertex_world() -> World<CpuCulledRenderer> {
    World::build(CpuCulledRenderer::new(CpuCulledConfig {
        multi_draw: true,
        first_provoking_vertex: true,
        ..CpuCulledConfig::default()
    }))
}

/// A tree of one exact patch over a grid's six indices, which every view draws.
fn one_patch() -> PatchTree {
    PatchTree::new(
        vec![0, 1, 2, 0, 2, 3],
        vec![[0.0, 0.0, 0.0, 1.0]],
        vec![[0, 6, 0, 0]],
        0,
        4,
    )
    .unwrap()
}

/// A tree of `count` exact patches, each the grid's first triangle and none above another. Every
/// view draws all of them, which fills multi-draw calls of more than one range.
fn separate_patches(count: u32) -> PatchTree {
    let count = count as usize;
    // Each patch's run starts one slot past the last, so no run joins the run before it and each
    // takes a range of its own.
    PatchTree::new(
        (0..count).flat_map(|_| [0, 1, 2, 0, 1, 2]).collect(),
        vec![[0.0, 0.0, 0.0, 1.0]; count],
        (0..count as u32).map(|k| [k * 6, 3, 0, 0]).collect(),
        0,
        4,
    )
    .unwrap()
}

/// The index buffers that a frame binds, in order.
fn bound_indices(commands: &[(Op, Vec<u32>)]) -> Vec<u32> {
    commands
        .iter()
        .filter(|(op, _)| *op == Op::SetIndexBuffer)
        .map(|(_, o)| o[0])
        .collect()
}

/// The texture writes of a frame, by texture id: x, y, width, height, and bytes.
fn texture_writes(commands: &[(Op, Vec<u32>)], texture: u32) -> Vec<[u32; 5]> {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::WriteTexture && o[0] == texture)
        .map(|(_, o)| [o[2], o[3], o[5], o[6], o[9]])
        .collect()
}

/// Each bucket's index list entries, from the camera view's culling output: its rows, then its
/// clusters.
fn bucket_counts(world: &World<CpuCulledRenderer>) -> Vec<(u32, u32)> {
    view_bucket_counts(world, ViewId::CAMERA)
}

/// Each bucket's index list entries in a view's culling output: its rows, then its clusters.
fn view_bucket_counts(world: &World<CpuCulledRenderer>, view: ViewId) -> Vec<(u32, u32)> {
    let starts = world.renderer.culled(world.frame, view).bucket_starts();
    let entries: Vec<u32> = starts.windows(2).map(|w| w[1] - w[0]).collect();
    entries.chunks(2).map(|pair| (pair[0], pair[1])).collect()
}

/// The operands of each render pass a frame begins.
fn render_passes(commands: &[(Op, Vec<u32>)]) -> Vec<Vec<u32>> {
    commands
        .iter()
        .filter(|(op, _)| *op == Op::BeginRenderPass)
        .map(|(_, o)| o.clone())
        .collect()
}

/// The index list textures of the second view: the ring after the camera view's.
const SIDE_VISIBLE: u32 = VISIBLE + 3;

#[test]
fn two_views_list_their_own_visible_objects_and_draw_them_in_passes_of_their_own() {
    for multi_draw in [true, false] {
        let mut world = world(multi_draw);
        // A second camera to the right of the first and nearer: it sees the objects at x = -1
        // and 1 and the batch at the origin, but not the one at x = -3.
        let side = world.add_view([5.0, 0.0, 6.0]);
        world.record(true);
        let mut mock = MockBackend::default();
        mock.replay(world.renderer.list(1).words()).unwrap();

        // Buckets: lit boxes (the object at x = -3), the batch, lit balls (x = 1), and unlit
        // boxes (x = -1). The hidden ball culls away in both.
        assert_eq!(
            view_bucket_counts(&world, ViewId::CAMERA),
            vec![(1, 0), (BATCH_ROWS, 0), (1, 0), (1, 0)]
        );
        assert_eq!(
            view_bucket_counts(&world, side),
            vec![(0, 0), (BATCH_ROWS, 0), (1, 0), (1, 0)]
        );
        let lit_boxes = |view| {
            let culled = world.renderer.culled(world.frame, view);
            let starts = culled.bucket_starts();
            culled.indices()[starts[0] as usize..starts[1] as usize].to_vec()
        };
        let slot = world.scene.resolve(world.objects[0]).unwrap();
        assert_eq!(lit_boxes(ViewId::CAMERA), [slot]);
        assert!(lit_boxes(side).is_empty());
        assert_eq!(
            world.renderer.visible_entries(world.frame),
            Some(2 * BATCH_ROWS + 5),
            "the entries of both views"
        );

        // Each view's list goes into its own ring of index list textures, and each view draws
        // in a render pass of its own: the side view's first, into its own target, which resolves
        // into the texture that shows it, then the camera's, which resolves into the canvas.
        let commands = world.commands();
        let ring = world.frame % 3;
        let visible = BATCH_ROWS + 3;
        assert_eq!(
            texture_writes(&commands, VISIBLE + ring),
            vec![[0, 0, visible, 1, visible * 4]]
        );
        assert_eq!(
            texture_writes(&commands, SIDE_VISIBLE + ring),
            vec![[0, 0, visible - 1, 1, (visible - 1) * 4]]
        );
        let passes = render_passes(&commands);
        assert_eq!(passes.len(), 2);
        assert_eq!(
            passes[1][1], 0,
            "the camera's pass resolves into the canvas"
        );
        assert_ne!(
            passes[0][1], NO_TARGET,
            "the side view resolves into the texture that shows it"
        );
        assert_ne!(
            passes[0][0], passes[1][0],
            "the side view's target is its own"
        );
        // The side view's target and the texture it resolves into, and the white texel that
        // its texture shows until the target exists, come on top of the camera's textures.
        assert_eq!(count(&commands, Op::CreateTexture), 27 + 3 + 3);
        // Each pass binds its view's frame uniform and index list textures.
        let bound = |group: u32| -> Vec<u32> {
            commands
                .iter()
                .filter(|(op, o)| *op == Op::SetBindGroup && o[0] == group)
                .map(|(_, o)| o[1])
                .collect()
        };
        assert_eq!(bound(0).len(), 2);
        assert_ne!(bound(0)[0], bound(0)[1]);
        assert_ne!(bound(2)[0], bound(2)[1]);
        assert_eq!(
            mock.draws,
            4 + 3,
            "four buckets drawn by the camera, three by the side view"
        );
    }
}

#[test]
fn a_view_added_later_draws_from_its_own_rings_without_a_rebuild() {
    let mut world = world(true);
    let mut mock = MockBackend::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    step(&mut world, &mut mock, false);
    // A second view from the first camera, whose object exists: no structure change.
    let camera = world.camera;
    let twin = world
        .renderer
        .settings_mut()
        .add_view(View::new(camera, LENS, ALL_LAYERS))
        .unwrap();
    world.show(twin);
    step(&mut world, &mut mock, false);
    let commands = world.commands();
    assert_eq!(
        view_bucket_counts(&world, twin),
        view_bucket_counts(&world, ViewId::CAMERA),
        "one camera, one visible set"
    );
    assert_eq!(render_passes(&commands).len(), 2);
    // Its three index list textures and its two targets are new, and so is the white texel that
    // its texture shows until the target exists. The camera's targets keep their textures, though
    // the plan now lists them after the new view's, and the data textures that every view reads
    // and the camera view's rings are not made again either.
    assert_eq!(count(&commands, Op::CreateTexture), 6);
    assert_eq!(count(&commands, Op::CreateRenderPipeline), 0);
    assert!(texture_writes(&commands, RESIDENT).is_empty());
    // A new ring lists into the slot after slot 0, as the camera's did in the first frame.
    assert_eq!(texture_writes(&commands, SIDE_VISIBLE + 1).len(), 1);
    // The next frames change nothing: neither view writes its list or its uniform again.
    step(&mut world, &mut mock, false);
    step(&mut world, &mut mock, false);
    let commands = world.commands();
    assert_eq!(count(&commands, Op::CreateTexture), 0);
    for listed in 0..3 {
        assert!(texture_writes(&commands, VISIBLE + listed).is_empty());
        assert!(texture_writes(&commands, SIDE_VISIBLE + listed).is_empty());
    }
    assert_eq!(render_passes(&commands).len(), 2);
}

#[test]
fn a_view_added_after_the_frame_culled_draws_from_the_next_frame() {
    use null3d_render::debug_lines::DebugLines;
    use null3d_render::frame::FrameInput;

    let mut world = world(true);
    let mut mock = MockBackend::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    // The engine culls a frame, then records it. A view that arrives in between has no culling
    // output yet: the frame records its pass, which only clears, and the next frame culls it.
    world.frame = 2;
    world.scene.begin_frame(2);
    world.scene.update_transforms(&world.jobs);
    world
        .batches
        .update(&world.jobs, 2, world.scene.cell_table_mut());
    world.snapshot.record(2, &world.scene, &world.batches);
    let input = FrameInput {
        frame: 2,
        scene: &world.scene,
        batches: &world.batches,
        snapshot: &world.snapshot,
        canvas: world.canvas,
        render_scale: world.render_scale,
        structure_changed: false,
        jobs: &world.jobs,
        lines: DebugLines::NONE,
        capsules: null3d_render::capsule::Capsules::NONE,
        lights: &[],
        shadow_lights: &[],
        light_table: None,
        pipelines_built: u32::MAX,
        pipelines_replaced: false,
        joins_built: u32::MAX,
        draws: true,
        animations: None,
        morphs: &world.morphs,
    };
    world.renderer.cull(&input).unwrap();
    let late = world
        .renderer
        .settings_mut()
        .add_view(View::new(world.camera, LENS, ALL_LAYERS))
        .unwrap();
    world
        .renderer
        .settings_mut()
        .textures_mut()
        .create_pass(late.index() as u32, 64, 64, format::RGBA16_FLOAT)
        .unwrap();
    world.renderer.record(&input).unwrap();
    let before = mock.draws;
    mock.replay(world.renderer.list(2).words()).unwrap();
    assert_eq!(mock.draws - before, 4, "only the camera's view draws");
    assert_eq!(render_passes(&world.commands()).len(), 2);
    assert!(world.renderer.view_frame(late).is_none());

    step(&mut world, &mut mock, false);
    assert_eq!(
        view_bucket_counts(&world, late),
        view_bucket_counts(&world, ViewId::CAMERA)
    );
}

#[test]
fn the_frame_draws_through_the_render_graph_and_compiles_it_only_when_its_passes_change() {
    let mut world = world(true);
    let mut mock = MockBackend::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    let steps = |world: &World<CpuCulledRenderer>| -> Vec<Vec<String>> {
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
    // The job workers cull, so the graph has no culling pass. The scene's render pass resolves
    // into the canvas while the final pass, which has no work, stays off.
    assert_eq!(steps(&world), [vec!["Opaque", "Resolve"]]);
    let graph = world.renderer.render_graph();
    assert!(!graph.is_enabled(graph.find_pass("Final").unwrap()));
    for _ in 0..10 {
        step(&mut world, &mut mock, false);
    }
    assert_eq!(world.renderer.render_graph().compiles(), 1);

    world.frame += 1;
    world.scene.begin_frame(world.frame);
    world.add_view([5.0, 0.0, 6.0]);
    world.record(true);
    mock.replay(world.renderer.list(world.frame).words())
        .unwrap();
    assert_eq!(steps(&world), [vec!["Opaque1"], vec!["Opaque", "Resolve"]]);
    assert_eq!(world.renderer.render_graph().compiles(), 2);
}

#[test]
fn the_first_frame_creates_everything_and_replays_on_both_draw_paths() {
    for multi_draw in [true, false] {
        let mut world = world(multi_draw);
        assert!(world.record(true), "the first frame builds the draw tables");
        let commands = world.commands();
        let mut mock = MockBackend::default();
        mock.replay(world.renderer.list(1).words()).unwrap();

        // The two meshes' pipelines, and the final pass's, made for frames whose render scale
        // drops.
        assert_eq!(count(&commands, Op::CreateRenderPipeline), 3);
        // The color and depth targets, the shadow map and the shadow atlas (one texel each while
        // no light casts shadows), the resident texture, the two rings of three, the cluster
        // texture, the material table, which holds the table of specular terms too, the blank
        // cube of the environment, the ring of three light data textures, the blank textures
        // that stand in for ambient occlusion and for the copy that surfaces which let light
        // through sample, and the row values textures of the resident rows and of the ring of
        // streamed ones, one texel row each while no batch has row values, the blank 3D texture
        // that the frame groups bind while the scene has no light probe grid, and the shared
        // array of the light tables and the probes' maps with its filter's chain.
        assert_eq!(count(&commands, Op::CreateTexture), 27);
        // Buckets: lit boxes (the object, and the batch in the streamed texture), lit balls, and
        // unlit boxes. The hidden ball culls away; everything else is in view. Nothing is static
        // but the scene, so no bucket has clusters.
        assert_eq!(
            bucket_counts(&world),
            vec![(1, 0), (BATCH_ROWS, 0), (1, 0), (1, 0)]
        );
        assert_eq!(mock.draws, 4);
        if multi_draw {
            // One call per run of pipeline and page: the lit buckets, then the unlit one.
            let draws: Vec<u32> = commands
                .iter()
                .filter(|(op, _)| *op == Op::MultiDrawIndexed)
                .map(|(_, o)| o[0])
                .collect();
            assert_eq!(draws, vec![3, 1]);
            assert_eq!(count(&commands, Op::DrawIndexed), 0);
        } else {
            assert_eq!(count(&commands, Op::DrawIndexed), 4);
            assert_eq!(count(&commands, Op::MultiDrawIndexed), 0);
        }
        // Every scene slot in use into the resident texture, the batch's rows into the streamed
        // texture of the frame's ring slot, and the visible sources into its index list.
        assert_eq!(
            texture_writes(&commands, RESIDENT),
            vec![[0, 0, SCENE_ROWS * 3, 1, SCENE_ROWS * 48]]
        );
        let ring = world.frame % 3;
        assert_eq!(
            texture_writes(&commands, STREAMED + ring),
            vec![
                [0, 0, 1536, 1, 512 * 48],
                [0, 1, (BATCH_ROWS - 512) * 3, 1, (BATCH_ROWS - 512) * 48]
            ]
        );
        let visible = BATCH_ROWS + 3;
        assert_eq!(
            texture_writes(&commands, VISIBLE + ring),
            vec![[0, 0, visible, 1, visible * 4]]
        );
    }
}

#[test]
fn the_index_list_holds_each_buckets_sources_in_order() {
    let mut world = world(true);
    world.record(true);
    let culled = world.renderer.culled(world.frame, ViewId::CAMERA);
    let starts = culled.bucket_starts();
    let slot = |object: usize| world.scene.resolve(world.objects[object]).unwrap();
    // The lit box object, then the batch's rows at the start of the streamed texture, then the
    // shown ball, then the unlit box. Each key's bucket of rows comes before its bucket of
    // clusters, which is empty here.
    assert_eq!(culled.indices()[starts[0] as usize], slot(0));
    let rows = &culled.indices()[starts[2] as usize..starts[3] as usize];
    assert!(rows.iter().copied().eq(0..BATCH_ROWS));
    assert_eq!(culled.indices()[starts[4] as usize], slot(2));
    assert_eq!(culled.indices()[starts[6] as usize], slot(1));
}

/// The id of the bind group of the streamed texture of ring slot `streamed` and the index list
/// of ring slot `listed`.
fn instances_group(streamed: u32, listed: u32) -> u32 {
    INSTANCES_GROUP + streamed * 3 + listed
}

/// The instances bind group a frame's list binds.
fn bound_instances(commands: &[(Op, Vec<u32>)]) -> u32 {
    commands
        .iter()
        .find(|(op, o)| *op == Op::SetBindGroup && o[0] == 2)
        .unwrap()
        .1[1]
}

/// The frame uniform's offset that a frame's list binds.
fn bound_uniform_offset(commands: &[(Op, Vec<u32>)]) -> u32 {
    commands
        .iter()
        .find(|(op, o)| *op == Op::SetBindGroup && o[0] == 0)
        .unwrap()
        .1[3]
}

/// Buffer writes of a frame into one buffer.
fn buffer_writes(commands: &[(Op, Vec<u32>)], buffer: u32) -> usize {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::WriteBuffer && o[0] == buffer)
        .count()
}

#[test]
fn steady_frames_upload_the_moving_rows_into_the_ring_and_keep_an_unchanged_index_list() {
    let mut world = world(true);
    let mut mock = MockBackend::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    // The first frame lists into the ring slot after slot 0.
    assert_eq!(texture_writes(&world.commands(), VISIBLE + 1).len(), 1);
    for frame in 2..=5 {
        world.frame = frame;
        assert!(!world.record(false), "a steady frame keeps the draw tables");
        mock.replay(world.renderer.list(frame).words()).unwrap();
        let commands = world.commands();
        for op in [
            Op::CreateBuffer,
            Op::CreateTexture,
            Op::CreateBindGroup,
            Op::CreateRenderPipeline,
        ] {
            assert_eq!(count(&commands, op), 0, "frame {frame}: {op:?}");
        }
        // The static scene uploads nothing, and the dynamic batch goes into the next ring slot.
        // Nothing moves into or out of view, so the index list and the draw records stay in the
        // slot the first frame wrote.
        let ring = frame % 3;
        assert!(texture_writes(&commands, RESIDENT).is_empty());
        assert_eq!(texture_writes(&commands, STREAMED + ring).len(), 2);
        for other in (0..3).filter(|&k| k != ring) {
            assert!(texture_writes(&commands, STREAMED + other).is_empty());
        }
        for listed in 0..3 {
            assert!(texture_writes(&commands, VISIBLE + listed).is_empty());
        }
        assert_eq!(buffer_writes(&commands, DRAWS), 0, "frame {frame}");
        assert_eq!(bound_instances(&commands), instances_group(ring, 1));
        // The camera did not move, so the frame uniform and the cell offsets stay in the slot the
        // first frame wrote.
        assert_eq!(buffer_writes(&commands, FRAME), 0, "frame {frame}");
        assert_eq!(bound_uniform_offset(&commands), FRAME_SLOT);
    }
    // A hidden object changes the list: it goes into the next slot, with its draw records.
    world.frame = 6;
    world.scene.begin_frame(6);
    world
        .scene
        .apply_commands(&[Command::set_visible(world.objects[0], false)], 6)
        .unwrap();
    world.record(false);
    mock.replay(world.renderer.list(6).words()).unwrap();
    let commands = world.commands();
    assert_eq!(texture_writes(&commands, VISIBLE + 2).len(), 1);
    assert_eq!(buffer_writes(&commands, DRAWS), 1);
    assert_eq!(bound_instances(&commands), instances_group(0, 2));

    // A moved camera writes the frame uniform and the cell offsets into its next slot, and no
    // matrix: the camera draws nothing.
    world.frame = 7;
    world.scene.begin_frame(7);
    world
        .scene
        .set_position(world.camera, [0.0, 0.5, 20.0])
        .unwrap();
    world.record(false);
    mock.replay(world.renderer.list(7).words()).unwrap();
    let commands = world.commands();
    assert_eq!(buffer_writes(&commands, FRAME), 2);
    assert_eq!(bound_uniform_offset(&commands), 2 * FRAME_SLOT);
    assert!(texture_writes(&commands, RESIDENT).is_empty());

    // With no active moving rows, the streamed ring keeps its slot.
    let streamed = (bound_instances(&commands) - instances_group(0, 0)) / 3;
    world
        .batches
        .get_mut(world.batch)
        .unwrap()
        .set_active_count(0)
        .unwrap();
    world.frame = 8;
    world.record(false);
    mock.replay(world.renderer.list(8).words()).unwrap();
    let commands = world.commands();
    for slot in 0..3 {
        assert!(texture_writes(&commands, STREAMED + slot).is_empty());
    }
    assert_eq!(
        (bound_instances(&commands) - instances_group(0, 0)) / 3,
        streamed
    );
}

#[test]
fn a_moved_static_object_uploads_only_its_row() {
    let mut world = world(false);
    world.record(true);
    world.frame = 2;
    world.scene.begin_frame(2);
    let object = world.objects[1];
    world.scene.set_position(object, [0.0, 1.0, 0.0]).unwrap();
    world.record(false);
    let slot = world.scene.resolve(object).unwrap();
    assert_eq!(
        texture_writes(&world.commands(), RESIDENT),
        vec![[slot * 3, 0, 3, 1, 48]]
    );
}

#[test]
fn moved_objects_close_together_upload_their_rows_in_one_write() {
    // Two objects with a third between them: one write from the first's row to the second's.
    let mut world = World::build_sized(CpuCulledRenderer::new(CpuCulledConfig::default()), 128);
    world.record(true);
    world.frame = 2;
    world.scene.begin_frame(2);
    let (first, last) = (world.objects[0], world.objects[2]);
    world.scene.set_position(first, [0.0, 1.0, 0.0]).unwrap();
    world.scene.set_position(last, [0.0, 1.0, 0.0]).unwrap();
    world.record(false);
    let (a, b) = (
        world.scene.resolve(first).unwrap(),
        world.scene.resolve(last).unwrap(),
    );
    let rows = b - a + 1;
    assert_eq!(
        texture_writes(&world.commands(), RESIDENT),
        vec![[a * 3, 0, rows * 3, 1, rows * 48]]
    );

    // An object past more rows than one write repeats uploads in a write of its own.
    world.frame = 3;
    world.scene.begin_frame(3);
    let mut commands = Vec::new();
    for _ in 0..=MERGE_GAP_ROWS {
        let group = world.scene.reserve().unwrap();
        commands.push(Command::create(
            group,
            Handle::NONE,
            NO_MESH,
            flags::VISIBLE,
        ));
    }
    let settings = world.renderer.settings_mut();
    let mesh = settings.meshes_mut().add(&grid(1, 1)).unwrap() + 1;
    let material = settings
        .materials_mut()
        .create(Shading::Unlit, 0, [1.0; 4])
        .unwrap()
        + 1;
    let far = world.scene.reserve().unwrap();
    world.scene.set_local_radius(far, 1.0).unwrap();
    commands.push(Command::create(far, Handle::NONE, mesh, flags::VISIBLE));
    commands.push(Command::set_material(far, material));
    world.scene.apply_commands(&commands, 3).unwrap();
    world.record(true);
    world.frame = 4;
    world.scene.begin_frame(4);
    world.scene.set_position(first, [0.0, 2.0, 0.0]).unwrap();
    world.scene.set_position(far, [0.0, 2.0, 0.0]).unwrap();
    world.record(false);
    let far_row = world.scene.resolve(far).unwrap();
    assert!(far_row > a + MERGE_GAP_ROWS + 1);
    assert_eq!(
        texture_writes(&world.commands(), RESIDENT),
        vec![[a * 3, 0, 3, 1, 48], [far_row * 3, 0, 3, 1, 48]]
    );
}

#[test]
fn showing_hiding_and_active_counts_change_the_draws_without_a_rebuild() {
    let mut world = world(true);
    world.record(true);
    // The first frame's creation was a structure change, which the engine consumes each frame.
    assert!(world.scene.take_structure_changed());
    world.frame = 2;
    world.scene.begin_frame(2);
    let (shown, hidden) = (world.objects[0], world.objects[3]);
    world
        .scene
        .apply_commands(
            &[
                Command::set_visible(shown, false),
                Command::set_visible(hidden, true),
            ],
            2,
        )
        .unwrap();
    assert!(!world.scene.take_structure_changed());
    world
        .batches
        .get_mut(world.batch)
        .unwrap()
        .set_active_count(BATCH_ROWS / 4)
        .unwrap();
    assert!(!world.record(false));
    let commands = world.commands();
    assert_eq!(count(&commands, Op::CreateTexture), 0);
    assert_eq!(count(&commands, Op::CreateBindGroup), 0);
    // The lit box object is gone, a quarter of the batch draws, and both balls draw.
    assert_eq!(
        bucket_counts(&world),
        vec![(0, 0), (BATCH_ROWS / 4, 0), (2, 0), (1, 0)]
    );
}

#[test]
fn a_structure_change_rebuilds_the_buckets_and_uploads_every_resident_row() {
    let mut world = world(true);
    let mut mock = MockBackend::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    // The shown ball takes the box mesh: it joins the lit box bucket of the resident texture.
    world.frame = 2;
    world.scene.begin_frame(2);
    let ball = world.objects[2];
    world
        .scene
        .apply_commands(&[Command::set_mesh(ball, 1)], 2)
        .unwrap();
    assert!(world.scene.take_structure_changed());
    assert!(world.record(true));
    mock.replay(world.renderer.list(2).words()).unwrap();
    assert_eq!(
        bucket_counts(&world),
        vec![(2, 0), (BATCH_ROWS, 0), (0, 0), (1, 0)]
    );
    // The textures already fit, so nothing is made again, but every resident row goes out.
    let commands = world.commands();
    assert_eq!(count(&commands, Op::CreateTexture), 0);
    assert_eq!(texture_writes(&commands, RESIDENT).len(), 1);
}

#[test]
fn after_a_gpu_reset_the_next_frame_replays_on_a_new_device() {
    let mut world = world(true);
    let mut lost = MockBackend::default();
    world.record(true);
    lost.replay(world.renderer.list(1).words()).unwrap();
    let first = world.commands();
    world.frame = 2;
    world.record(false);
    lost.replay(world.renderer.list(2).words()).unwrap();

    world.renderer.reset_gpu();
    world.frame = 3;
    assert!(world.record(false), "a new device needs new draw tables");
    MockBackend::default()
        .replay(world.renderer.list(3).words())
        .unwrap();
    let again = world.commands();
    for op in [
        Op::CreateRenderPipeline,
        Op::CreateBuffer,
        Op::CreateTexture,
        Op::CreateBindGroup,
        Op::ResizeCanvas,
        Op::MultiDrawIndexed,
    ] {
        assert_eq!(count(&again, op), count(&first, op), "{op:?}");
    }
}

#[test]
fn a_new_canvas_size_resizes_the_canvas_and_its_targets_in_the_same_frame() {
    let mut world = world(false);
    world.record(true);
    world.frame = 2;
    world.canvas = (800, 600);
    world.record(false);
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
fn a_scene_past_the_device_limit_is_refused_with_that_limit() {
    // Textures two rows high hold 1,024 sources: the world has its scene slots and 1,000 rows.
    let mut tight = World::build(CpuCulledRenderer::new(CpuCulledConfig {
        max_texture_size: 2,
        ..CpuCulledConfig::default()
    }));
    assert_eq!(tight.renderer.max_sources(), 1024);
    assert_eq!(
        tight.try_record(true),
        Err(RecordError::TooManySources { limit: 1024 })
    );
    let mut roomy = World::build(CpuCulledRenderer::new(CpuCulledConfig {
        max_texture_size: 3,
        ..CpuCulledConfig::default()
    }));
    roomy.try_record(true).unwrap();
}

/// Adds a static batch of `rows` boxes on a grid across the view and past its edges, with the box
/// mesh and the lit material: the key of the lit box object, whose buckets come first.
fn add_static_batch(world: &mut World<CpuCulledRenderer>, rows: u32) -> Handle {
    let batch = world.batches.create(rows, false, false, 1, 1, 0.9).unwrap();
    let still = world.batches.get_mut(batch).unwrap();
    for (row, position) in still
        .positions_mut()
        .as_chunks_mut::<3>()
        .0
        .iter_mut()
        .enumerate()
    {
        let (column, line) = ((row % 50) as f32, (row / 50) as f32);
        position.copy_from_slice(&[column * 2.5 - 60.0, line * 2.5 - 50.0, -10.0]);
    }
    batch
}

/// Records the next frame and replays it.
fn step(world: &mut World<CpuCulledRenderer>, mock: &mut MockBackend, structure_changed: bool) {
    world.frame += 1;
    world.record(structure_changed);
    mock.replay(world.renderer.list(world.frame).words())
        .unwrap();
}

#[test]
fn a_static_batch_at_rest_is_culled_and_drawn_by_cluster() {
    const ROWS: u32 = 2000;
    let clusters_in_all = ROWS.div_ceil(CLUSTER_ROWS);
    for multi_draw in [true, false] {
        let mut world = world(multi_draw);
        let mut mock = MockBackend::default();
        world.record(true);
        mock.replay(world.renderer.list(1).words()).unwrap();
        add_static_batch(&mut world, ROWS);
        // Frame 2 computes every row of the new batch, and culls it row by row next to the lit
        // box object.
        step(&mut world, &mut mock, true);
        let (rows, clusters) = bucket_counts(&world)[0];
        assert!(rows > 1 && rows < ROWS, "{rows} rows in view");
        assert_eq!(clusters, 0);
        assert!(texture_writes(&world.commands(), CLUSTERS).is_empty());
        // Frame 3 copies the rows into the other world buffer and changes nothing, so the batch
        // is at rest: clusters take the place of its rows, some of them out of view, and their
        // order goes into the cluster texture.
        step(&mut world, &mut mock, false);
        let (rows, clusters) = bucket_counts(&world)[0];
        assert_eq!(rows, 1, "only the lit box object is listed by row");
        assert!(
            clusters > 0 && clusters < clusters_in_all,
            "{clusters} clusters in view"
        );
        let written: u32 = texture_writes(&world.commands(), CLUSTERS)
            .iter()
            .map(|write| write[4])
            .sum();
        assert_eq!(written, clusters_in_all * CLUSTER_ROWS * 4);
        let culled = world.renderer.culled(world.frame, ViewId::CAMERA);
        let starts = culled.bucket_starts();
        let entries = &culled.indices()[starts[1] as usize..starts[2] as usize];
        assert!(entries.windows(2).all(|pair| pair[0] < pair[1]));
        assert!(entries.iter().all(|&cluster| cluster < clusters_in_all));
        if !multi_draw {
            // A cluster entry draws a whole cluster's instances.
            let instances: Vec<u32> = world
                .commands()
                .iter()
                .filter(|(op, _)| *op == Op::DrawIndexed)
                .map(|(_, operands)| operands[1])
                .collect();
            assert_eq!(instances[..2], [1, clusters << CLUSTER_SHIFT]);
        }
        // The next frame draws the same clusters and uploads nothing new for them, nor the same
        // index list, draw records and frame uniform again.
        step(&mut world, &mut mock, false);
        assert_eq!(bucket_counts(&world)[0], (1, clusters));
        assert!(texture_writes(&world.commands(), CLUSTERS).is_empty());
        assert_eq!(count(&world.commands(), Op::WriteBuffer), 0);
        for listed in 0..3 {
            assert!(texture_writes(&world.commands(), VISIBLE + listed).is_empty());
        }
    }
}

#[test]
fn a_static_batch_of_one_row_is_listed_by_row() {
    for (rows, clustered) in [(1u32, false), (2, true)] {
        let mut world = world(true);
        let mut mock = MockBackend::default();
        world.record(true);
        mock.replay(world.renderer.list(1).words()).unwrap();
        // The rows stand in front of the camera, in view.
        let batch = world.batches.create(rows, false, false, 1, 1, 0.9).unwrap();
        let still = world.batches.get_mut(batch).unwrap();
        for (row, position) in still
            .positions_mut()
            .as_chunks_mut::<3>()
            .0
            .iter_mut()
            .enumerate()
        {
            position.copy_from_slice(&[row as f32 * 2.0 - 8.0, 0.0, 0.0]);
        }
        step(&mut world, &mut mock, true);
        step(&mut world, &mut mock, false);
        let (listed, clusters) = bucket_counts(&world)[0];
        if clustered {
            assert_eq!(listed, 1, "{rows} rows cluster under the lit box object");
            assert_eq!(clusters, 1, "{rows} rows list one cluster");
        } else {
            assert_eq!(
                listed,
                rows + 1,
                "{rows} row and the lit box object list by row"
            );
            assert_eq!(clusters, 0, "{rows} row lists no cluster");
            assert!(texture_writes(&world.commands(), CLUSTERS).is_empty());
        }
    }
}

/// The rows of the camera view's index list textures that the list creates, or `None`.
fn made_list_rows(commands: &[(Op, Vec<u32>)]) -> Option<u32> {
    let mut made = commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateTexture && (VISIBLE..VISIBLE + 3).contains(&o[0]))
        .map(|(_, o)| o[2]);
    let rows = made.next()?;
    assert_eq!(made.collect::<Vec<_>>(), [rows; 2], "the whole ring");
    Some(rows)
}

/// Steps the world's next frame, a tenth of a second later, and returns the rows of the camera
/// view's index list textures if it makes them.
fn timed_list_rows(world: &mut World<CpuCulledRenderer>, mock: &mut MockBackend) -> Option<u32> {
    const SECONDS: f32 = 0.1;
    let frame = world.frame + 1;
    let settings = world.renderer.settings_mut();
    settings.set_clock(frame as f32 * SECONDS, SECONDS, frame);
    step(world, mock, false);
    made_list_rows(&world.commands())
}

/// The textures of a view's index list hold what the view sees, and not all that the scene has. A
/// list that outgrows them makes them again in its own frame, before anything reads them.
#[test]
fn a_views_index_list_textures_follow_what_the_view_sees() {
    const ROWS: u32 = 60_000;
    let whole = ROWS.div_ceil(sizes::INDICES_PER_TEXTURE_ROW);
    let mut world = World::build_sized(CpuCulledRenderer::new(CpuCulledConfig::default()), 16);
    let mut mock = MockBackend::default();
    let batch = world.batches.create(ROWS, true, false, 1, 1, 0.9).unwrap();
    let rows = world.batches.get_mut(batch).unwrap();
    rows.set_active_count(ROWS).unwrap();
    let look = |world: &mut World<CpuCulledRenderer>, away: bool| {
        let yaw = if away { std::f32::consts::PI } else { 0.0 };
        world.aim([0.0, 0.0, 20.0], yaw, 0.0);
    };
    // Only a camera that looks away sees this object.
    let behind = world.objects[0];
    world.scene.set_position(behind, [0.0, 0.0, 40.0]).unwrap();
    look(&mut world, true);
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    let small = made_list_rows(&world.commands()).unwrap();
    assert!(small < whole / 2, "{small} rows for a view of nothing");
    for _ in 0..3 {
        step(&mut world, &mut mock, false);
        assert_eq!(made_list_rows(&world.commands()), None);
    }
    // Every row comes into view at once.
    look(&mut world, false);
    step(&mut world, &mut mock, false);
    let commands = world.commands();
    let large = made_list_rows(&commands).unwrap();
    assert!(large >= whole);
    let last_made = commands
        .iter()
        .rposition(|(op, o)| *op == Op::CreateTexture && (VISIBLE..VISIBLE + 3).contains(&o[0]));
    let bound = commands.iter().position(|(op, o)| {
        *op == Op::CreateBindGroup
            && o[3..]
                .as_chunks::<5>()
                .0
                .iter()
                .any(|entry| entry[2] == VISIBLE)
    });
    assert!(last_made < bound, "the groups bind the new textures");
    let written: u32 = (0..3)
        .flat_map(|listed| texture_writes(&commands, VISIBLE + listed))
        .map(|write| write[4])
        .sum();
    assert!(written >= ROWS * 4);
    // A look away keeps them for as long as the view lists the same, as new textures would wake a
    // view that rests.
    look(&mut world, true);
    for _ in 0..100 {
        assert_eq!(timed_list_rows(&mut world, &mut mock), None);
    }
    // The next list that differs goes into small textures.
    world.aim([0.0, 0.0, 20.0], std::f32::consts::FRAC_PI_2, 0.0);
    assert_eq!(timed_list_rows(&mut world, &mut mock), Some(small));
}

/// Textures keep their room for lists that come back within seconds, and for shorter lists that
/// still fill a good part of them, so a view that changes seldom makes textures again.
#[test]
fn a_views_index_list_textures_keep_room_that_the_view_uses_again() {
    const NEAR: u32 = 24_000;
    const FAR: u32 = 16_000;
    let mut world = World::build_sized(CpuCulledRenderer::new(CpuCulledConfig::default()), 16);
    let mut mock = MockBackend::default();
    for (rows, x) in [(NEAR, 0.0), (FAR, 15.0)] {
        let batch = world.batches.create(rows, true, false, 1, 1, 0.9).unwrap();
        let batch = world.batches.get_mut(batch).unwrap();
        batch.set_active_count(rows).unwrap();
        for position in batch.positions_mut().as_chunks_mut::<3>().0 {
            position[0] = x;
        }
        batch.mark_dirty(0, rows).unwrap();
    }
    let both = [7.5, 0.0, 60.0];
    world.aim(both, 0.0, 0.0);
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    let listed = |world: &World<CpuCulledRenderer>| {
        let culled = world.renderer.culled(world.frame, ViewId::CAMERA);
        culled.indices().len() as u32
    };
    assert!(listed(&world) >= NEAR + FAR);
    assert!(made_list_rows(&world.commands()).is_some());
    // One batch at a time: the longest list is over half of what filled the textures.
    for k in 0..100 {
        let x = if k % 2 == 0 { 0.0 } else { 15.0 };
        world.aim([x, 0.0, 5.0], 0.0, 0.0);
        assert_eq!(timed_list_rows(&mut world, &mut mock), None);
        // The world's own batch lies with the near one.
        let rows = if k % 2 == 0 { NEAR + BATCH_ROWS } else { FAR };
        let listed = listed(&world);
        assert!((rows..rows + 8).contains(&listed), "{listed} of {rows}");
    }
    // A glance at everything every three seconds, and between them one object in every second
    // frame, so each frame writes a new list.
    let behind = world.objects[0];
    world.scene.set_position(behind, [0.0, 0.0, 120.0]).unwrap();
    for k in 0..170 {
        if k % 30 == 0 {
            world.aim(both, 0.0, 0.0);
        } else {
            let z = if k % 2 == 0 { 100.0 } else { 140.0 };
            world.aim([0.0, 0.0, z], std::f32::consts::PI, 0.0);
        }
        assert_eq!(timed_list_rows(&mut world, &mut mock), None);
        if k % 30 != 0 {
            assert_eq!(listed(&world), 1 - k % 2);
        }
    }
}

/// The rows that blend follow the others in a view's index list, so the textures have room for them
/// too.
#[test]
fn a_views_index_list_textures_hold_its_blended_rows() {
    const ROWS: u32 = 40_000;
    let mut world = World::build_sized(CpuCulledRenderer::new(CpuCulledConfig::default()), 16);
    let (mesh, material) = blended_pair(&mut world, &grid(1, 1), 0);
    let batch = world
        .batches
        .create(ROWS, false, false, mesh, material, 0.9)
        .unwrap();
    let rows = world.batches.get_mut(batch).unwrap();
    rows.set_active_count(ROWS).unwrap();
    world.record(true);
    let commands = world.commands();
    let room = made_list_rows(&commands).unwrap();
    let writes: Vec<_> = (0..3)
        .flat_map(|listed| texture_writes(&commands, VISIBLE + listed))
        .collect();
    assert!(writes.iter().map(|write| write[4]).sum::<u32>() >= ROWS * 4);
    for [_, first, _, rows, _] in writes {
        assert!(first + rows <= room, "{first} + {rows} rows in {room}");
    }
}

#[test]
fn a_changed_static_batch_is_culled_by_row_until_it_is_at_rest_again() {
    let mut world = world(true);
    let mut mock = MockBackend::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    let batch = add_static_batch(&mut world, 2000);
    step(&mut world, &mut mock, true);
    step(&mut world, &mut mock, false);
    let clusters = bucket_counts(&world)[0].1;
    assert!(clusters > 0);

    // A moved row sends the whole batch back to rows for the frame that moves it; the next
    // frame copies the row into the other world buffer, builds the clusters again and uploads
    // their order.
    let still = world.batches.get_mut(batch).unwrap();
    still.positions_mut()[0] += 1.0;
    still.mark_dirty(0, 1).unwrap();
    step(&mut world, &mut mock, false);
    let (rows, in_clusters) = bucket_counts(&world)[0];
    assert!(rows > 1);
    assert_eq!(in_clusters, 0);
    step(&mut world, &mut mock, false);
    assert_eq!(bucket_counts(&world)[0], (1, clusters));
    assert!(!texture_writes(&world.commands(), CLUSTERS).is_empty());

    // Fewer active rows: rows while the two buffers' counts differ, then clusters over the rows
    // left, which all sit in the grid's lowest lines.
    world
        .batches
        .get_mut(batch)
        .unwrap()
        .set_active_count(100)
        .unwrap();
    step(&mut world, &mut mock, false);
    assert_eq!(bucket_counts(&world)[0].1, 0);
    step(&mut world, &mut mock, false);
    let (rows, in_clusters) = bucket_counts(&world)[0];
    assert_eq!(rows, 1);
    assert!((1..=2).contains(&in_clusters), "{in_clusters} clusters");
}

#[test]
fn a_frame_counts_the_index_list_entries_it_draws() {
    let mut world = world(true);
    let mut mock = MockBackend::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    // Three shown objects and every row of the dynamic batch; the hidden ball is not listed.
    assert_eq!(
        world.renderer.visible_entries(world.frame),
        Some(BATCH_ROWS + 3)
    );

    // A static batch at rest adds one entry per cluster in view, not one per row.
    add_static_batch(&mut world, 2000);
    step(&mut world, &mut mock, true);
    step(&mut world, &mut mock, false);
    let (_, clusters) = bucket_counts(&world)[0];
    assert!(clusters > 0);
    assert_eq!(
        world.renderer.visible_entries(world.frame),
        Some(BATCH_ROWS + 3 + clusters)
    );

    // Without a camera the frame draws nothing, whatever an older frame culled.
    world.renderer.settings_mut().set_camera(
        Handle::NONE,
        Perspective {
            fov_degrees: 60.0,
            near: 0.1,
            far: 100.0,
            shift: [0.0; 2],
        },
    );
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.visible_entries(world.frame), Some(0));
}

/// The camera poses of the grid-cell tests: places inside the spread world's square, each with a
/// turn about +y and a small tilt.
fn poses() -> Vec<([f32; 3], f32, f32)> {
    (0..10)
        .map(|k| {
            let k = k as f32;
            let at = [
                (k * 731.0) % 4000.0 - 2000.0,
                10.0,
                (k * 1173.0) % 4000.0 - 2000.0,
            ];
            (at, k * 0.9, (k * 0.7).sin() * 0.15)
        })
        .collect()
}

/// A WebGL2 world spread over 5 x 5 grid cells, with or without grid-cell culling, with its own
/// moving batch emptied, and its static batch.
fn spread_world(cell_culling: bool, objects: u32, rows: u32) -> (World<CpuCulledRenderer>, Handle) {
    let renderer = CpuCulledRenderer::new(CpuCulledConfig {
        multi_draw: true,
        cell_culling,
        ..CpuCulledConfig::default()
    });
    let mut world = World::build_sized(renderer, objects + 16);
    let batch = world.spread(objects, rows, 7);
    let moving = world.batch;
    world
        .batches
        .get_mut(moving)
        .unwrap()
        .set_active_count(0)
        .unwrap();
    world.record(true);
    (world, batch)
}

/// Records two frames with the camera at a pose: the second finds a static batch at rest.
fn record_at(world: &mut World<CpuCulledRenderer>, (at, yaw, pitch): ([f32; 3], f32, f32)) {
    for _ in 0..2 {
        world.frame += 1;
        world.scene.begin_frame(world.frame);
        world.aim(at, yaw, pitch);
        world.record(false);
    }
}

/// Each bucket's index list entries in the camera view's output: (bucket, entry).
fn listed(world: &World<CpuCulledRenderer>) -> Vec<(usize, u32)> {
    let culled = world.renderer.culled(world.frame, ViewId::CAMERA);
    let starts = culled.bucket_starts();
    (0..starts.len() - 1)
        .flat_map(|bucket| {
            let entries = &culled.indices()[starts[bucket] as usize..starts[bucket + 1] as usize];
            entries.iter().map(move |&entry| (bucket, entry))
        })
        .collect()
}

/// True for a scene object that is static, with every ancestor static too: a still object.
fn still(world: &World<CpuCulledRenderer>, slot: u32) -> bool {
    let (parents, flags) = (world.scene.parents(), world.scene.flags());
    let mut at = slot;
    loop {
        if flags[at as usize] & null3d_core::scene::flags::DYNAMIC != 0 {
            return false;
        }
        match parents[at as usize] {
            null3d_core::scene::NO_PARENT => return true,
            parent => at = parent,
        }
    }
}

#[test]
fn cell_culling_lists_exactly_the_scene_objects_that_culling_each_object_lists() {
    const OBJECTS: u32 = 400;
    const ROWS: u32 = 6000;
    let (mut on, batch) = spread_world(true, OBJECTS, ROWS);
    let (mut off, _) = spread_world(false, OBJECTS, ROWS);
    let scene_rows = OBJECTS + 16 + 1;
    let row_mask = (1 << CELL_SHIFT) - 1;
    for (k, pose) in poses().into_iter().enumerate() {
        record_at(&mut on, pose);
        record_at(&mut off, pose);
        // Scene objects sit in the buckets of rows, below the scene's rows.
        let objects = |world: &World<CpuCulledRenderer>| {
            let mut entries: Vec<u32> = listed(world)
                .into_iter()
                .filter(|&(bucket, entry)| bucket % 2 == 0 && entry & row_mask < scene_rows)
                .map(|(_, entry)| entry)
                .collect();
            entries.sort_unstable();
            entries
        };
        let listed_on = objects(&on);
        assert_eq!(listed_on, objects(&off), "pose {k}");
        assert!(!listed_on.is_empty(), "pose {k} sees no object");

        // Each still object is listed exactly when its sphere is inside the frustum moved into its
        // cell, with its cell above its slot.
        let parity = on.scene.parity();
        let spheres = on.scene.world(parity).spheres();
        let frame = *on.renderer.view_frame(ViewId::CAMERA).unwrap();
        for &object in &on.objects {
            let slot = on.scene.resolve(object).unwrap();
            if !still(&on, slot) {
                continue;
            }
            let (s, cell) = (slot as usize, on.scene.cells()[slot as usize]);
            let offset = frame.camera.offset_to(on.scene.cell_table().coords(cell));
            let seen = frame.frustum.moved_by(offset).contains_sphere(
                spheres.xs[s],
                spheres.ys[s],
                spheres.zs[s],
                spheres.radii[s],
            );
            let entry = slot | (cell << CELL_SHIFT);
            assert_eq!(
                listed_on.binary_search(&entry).is_ok(),
                seen,
                "pose {k}, {slot}"
            );
        }

        // The batch's clusters inside cells draw every row that culling row by row lists.
        let order = on
            .renderer
            .cluster_order(batch)
            .expect("the batch is at rest");
        let mut drawn = vec![false; ROWS as usize];
        for (bucket, entry) in listed(&on) {
            if bucket % 2 == 1 {
                let cluster = (entry & row_mask) as usize;
                for &row in &order[cluster * 64..cluster * 64 + 64] {
                    if row != u32::MAX {
                        drawn[row as usize] = true;
                    }
                }
            }
        }
        for (bucket, entry) in listed(&off) {
            if bucket % 2 == 0 && entry & row_mask >= scene_rows {
                let row = (entry & row_mask) - scene_rows;
                assert!(
                    drawn[row as usize],
                    "pose {k}: row {row} is in view, not drawn"
                );
            }
        }
        // Whole cells out of view, and clusters, leave far less to test.
        let (tested_on, tested_off) = (
            on.renderer.tested(ViewId::CAMERA),
            off.renderer.tested(ViewId::CAMERA),
        );
        assert!(
            tested_on * 4 < tested_off,
            "pose {k}: {tested_on} tested with cells, {tested_off} without"
        );
    }
}

/// Every object casts, and every fourth one has a blended lit material: the transparent pass draws
/// it, and the cascades list it as any caster.
#[test]
fn cell_culling_lists_exactly_the_casters_that_each_cascade_lists_without_it() {
    const OBJECTS: u32 = 400;
    const CASCADES: usize = 3;
    let sun = SunShadow {
        cascades: CASCADES as u32,
        map_size: 1024,
        bias: 0.5,
        angular_size: 0.0,
        normal_bias: 1.0,
        intensity: 1.0,
        distance: 300.0,
        auto: false,
        contact: 0.0,
        layers: DEFAULT_LAYERS,
        hero: None,
        hero_size: 0,
    };
    let [mut on, mut off] = [true, false].map(|cell_culling| {
        let (mut world, _) = spread_world(cell_culling, OBJECTS, 256);
        let glass = world
            .renderer
            .settings_mut()
            .materials_mut()
            .create(Shading::Lit, feature::BLEND, [1.0, 1.0, 1.0, 0.5])
            .unwrap()
            + 1;
        let casts = flags::CAST_SHADOWS;
        let mut commands: Vec<Command> = world
            .objects
            .iter()
            .map(|&object| Command::set_flags(object, casts, casts))
            .collect();
        commands.extend(
            world
                .objects
                .iter()
                .step_by(4)
                .map(|&object| Command::set_material(object, glass)),
        );
        world.frame += 1;
        world.scene.begin_frame(world.frame);
        world.scene.apply_commands(&commands, world.frame).unwrap();
        world.renderer.settings_mut().set_sun_shadow(Some(sun));
        world.record(true);
        // Two worlds whose renderers hold the engine's GPU objects overflow the test thread's
        // stack, so each lives on the heap.
        Box::new(world)
    });
    // Each cascade's entries over all its buckets, in order.
    let cascade_entries = |world: &World<CpuCulledRenderer>, cascade: usize| {
        let view = ViewId::cascade(cascade);
        let mut entries = world.renderer.culled(world.frame, view).indices().to_vec();
        entries.sort_unstable();
        entries
    };
    let mut listed = 0;
    for (k, pose) in poses().into_iter().enumerate() {
        record_at(&mut on, pose);
        record_at(&mut off, pose);
        for cascade in 0..CASCADES {
            let entries = cascade_entries(&on, cascade);
            assert_eq!(
                entries,
                cascade_entries(&off, cascade),
                "pose {k}, {cascade}"
            );
            listed += entries.len();
            // A cascade's box reaches only a few of the world's cells, so the cascade tests
            // fewer casters with cells than without.
            let view = ViewId::cascade(cascade);
            let (tested_on, tested_off) = (on.renderer.tested(view), off.renderer.tested(view));
            assert!(
                tested_on < tested_off,
                "pose {k}, cascade {cascade}: {tested_on} tested with cells, {tested_off} without"
            );
        }
    }
    assert!(listed > 0, "the cascades list casters");
}

#[test]
fn far_from_the_origin_static_objects_stay_resident_and_list_their_cell() {
    let mut world = world(true);
    let mut mock = MockBackend::default();
    // The objects and the camera 1,000 km out; the batch's rows stay at the origin, out of view.
    world.move_far_out();
    let camera = world.camera;
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    let far = world.far_cell();
    // Each shown object is listed with its cell above its slot.
    let mut listed = world
        .renderer
        .culled(world.frame, ViewId::CAMERA)
        .indices()
        .to_vec();
    listed.sort_unstable();
    let slot = |k: usize| world.scene.resolve(world.objects[k]).unwrap();
    let mut expected: Vec<u32> = (0..3).map(|k| slot(k) | (far << CELL_SHIFT)).collect();
    expected.sort_unstable();
    assert_eq!(listed, expected);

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
        assert!(
            texture_writes(&commands, RESIDENT).is_empty(),
            "frame {frame}"
        );
        for listed in 0..3 {
            assert!(texture_writes(&commands, VISIBLE + listed).is_empty());
        }
        // Only the frame's constants and the offsets from the camera to the two cells in use go
        // into the next slot of the ring.
        let frame_writes: Vec<(u32, u32)> = commands
            .iter()
            .filter(|(op, o)| *op == Op::WriteBuffer && o[0] == FRAME)
            .map(|(_, o)| (o[1] % FRAME_SLOT, o[3]))
            .collect();
        assert_eq!(
            frame_writes,
            vec![(0, sizes::FRAME_UNIFORM_BYTES), (OFFSETS_AT, 2 * 16)],
            "frame {frame}"
        );
    }
}

#[test]
fn each_view_lists_only_the_sources_on_its_layers_without_a_rebuild() {
    let mut world = world(true);
    let mut mock = MockBackend::default();
    // A second view from the camera's place, which draws layers 1 and 3.
    let side = world.add_view([0.0, 0.0, 20.0]);
    world.renderer.settings_mut().set_layers(side, 0b1010);
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    assert!(world.scene.take_structure_changed());
    // Every object and the batch start on layer 0, which the camera's view draws and the side
    // view does not. Each pair counts a bucket's rows and clusters: the lit box object, the
    // batch, the lit balls (one of them hidden) and the unlit box.
    let everything = vec![(1, 0), (BATCH_ROWS, 0), (1, 0), (1, 0)];
    assert_eq!(bucket_counts(&world), everything);
    assert_eq!(view_bucket_counts(&world, side), vec![(0, 0); 4]);

    // The lit box moves to layer 1 and the batch to layers 1 and 2, with no rebuild. The camera
    // no longer lists them, and the side view lists them alone.
    world.frame = 2;
    world
        .scene
        .apply_commands(&[Command::set_layers(world.objects[0], 0b10)], 2)
        .unwrap();
    assert!(!world.scene.take_structure_changed());
    world
        .batches
        .get_mut(world.batch)
        .unwrap()
        .set_layers(0b110);
    assert!(!world.record(false));
    mock.replay(world.renderer.list(2).words()).unwrap();
    let commands = world.commands();
    assert_eq!(count(&commands, Op::CreateTexture), 0);
    assert_eq!(count(&commands, Op::CreateBindGroup), 0);
    assert_eq!(bucket_counts(&world), vec![(0, 0), (0, 0), (1, 0), (1, 0)]);
    assert_eq!(
        view_bucket_counts(&world, side),
        vec![(1, 0), (BATCH_ROWS, 0), (0, 0), (0, 0)]
    );

    // The camera's view takes every layer, with no rebuild, and lists everything again.
    world.frame = 3;
    world
        .renderer
        .settings_mut()
        .set_layers(ViewId::CAMERA, ALL_LAYERS);
    assert!(!world.record(false));
    mock.replay(world.renderer.list(3).words()).unwrap();
    assert_eq!(bucket_counts(&world), everything);
    let graph = world.renderer.render_graph();
    assert_eq!(
        graph.pass_layers(graph.find_pass("Opaque").unwrap()),
        ALL_LAYERS
    );
}

#[test]
fn a_static_batch_off_the_view_layers_lists_none_of_its_clusters() {
    let mut world = world(true);
    let mut mock = MockBackend::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();
    let batch = add_static_batch(&mut world, 2000);
    step(&mut world, &mut mock, true);
    // At rest, the batch's clusters take the place of its rows.
    step(&mut world, &mut mock, false);
    let (_, clusters) = bucket_counts(&world)[0];
    assert!(clusters > 0);
    // On a layer that the camera leaves out, the batch lists no cluster, and it stays at rest.
    world.batches.get_mut(batch).unwrap().set_layers(0b100);
    step(&mut world, &mut mock, false);
    assert_eq!(bucket_counts(&world)[0], (1, 0));
    assert!(texture_writes(&world.commands(), CLUSTERS).is_empty());
    // Back on the camera's layer, the same clusters return.
    world.batches.get_mut(batch).unwrap().set_layers(0b101);
    step(&mut world, &mut mock, false);
    assert_eq!(bucket_counts(&world)[0], (1, clusters));
}

#[test]
fn a_tree_draws_its_ranges_from_the_trees_own_index_list() {
    let mut world = world(true);
    let mesh = world.add_object(&grid(1, 1), Shading::Lit);
    world
        .renderer
        .set_mesh_patches(mesh, Some(one_patch()))
        .unwrap();
    world.record(true);
    let commands = world.commands();
    let tree = PATCH_INDEX + mesh;
    // The draw binds the tree's index list, not the mesh page's, and draws it as one range.
    assert!(
        bound_indices(&commands).contains(&tree),
        "the frame binds no tree buffer: {:?}",
        bound_indices(&commands)
    );
    let calls = commands
        .iter()
        .filter(|(op, _)| *op == Op::MultiDrawIndexed)
        .map(|(_, o)| o[0])
        .collect::<Vec<_>>();
    assert!(
        calls.contains(&1),
        "the tree's one patch takes one call: {calls:?}"
    );
}

#[test]
fn a_tree_draws_in_multi_draw_calls_of_the_most_ranges() {
    let mut world = world(true);
    let mesh = world.add_object(&grid(1, 1), Shading::Lit);
    world
        .renderer
        .set_mesh_patches(mesh, Some(separate_patches(300)))
        .unwrap();
    world.record(true);
    let calls = world
        .commands()
        .iter()
        .filter(|(op, _)| *op == Op::MultiDrawIndexed)
        .map(|(_, o)| o[0])
        .collect::<Vec<_>>();
    // The tree's 300 exact patches fill calls of the most ranges, one call after another.
    assert!(
        calls.windows(2).any(|calls| calls == [256, 44]),
        "the ranges fill two calls: {calls:?}"
    );
}

#[test]
fn a_tree_draws_whole_where_the_device_draws_one_range_a_call() {
    let mut world = world(false);
    let mesh = world.add_object(&grid(1, 1), Shading::Lit);
    world
        .renderer
        .set_mesh_patches(mesh, Some(one_patch()))
        .unwrap();
    world.record(true);
    let commands = world.commands();
    // The device has no `WEBGL_multi_draw`, so the tree's ranges never draw: the mesh draws its
    // whole index list, and no tree buffer exists.
    assert!(!bound_indices(&commands).contains(&(PATCH_INDEX + mesh)));
    let whole = commands
        .iter()
        .find(|(op, o)| *op == Op::DrawIndexed && o[0] == 6);
    assert!(whole.is_some(), "the whole mesh draws");
}

#[test]
fn a_tree_draws_no_whole_level_where_the_device_draws_many_ranges() {
    let mut counts = Vec::new();
    for multi_draw in [true, false] {
        let mut world = world(multi_draw);
        let mesh = world.add_object(&base_sphere(0.5, [6, 4]), Shading::Lit);
        let settings = world.renderer.settings_mut();
        let lower = [base_sphere(0.5, [4, 3]), base_sphere(0.5, [3, 2])]
            .map(|level| settings.meshes_mut().add(&level).unwrap() + 1);
        settings
            .set_mesh_levels(mesh, &lower, &[0.01, 0.05], &[Switch::Error; 2], &[0, 0], 0)
            .unwrap();
        world
            .renderer
            .set_mesh_patches(mesh, Some(one_patch()))
            .unwrap();
        world.record(true);
        // With many ranges a call, the tree covers the mesh and its whole levels add no bucket.
        // Without them the levels still draw, as the fallback.
        counts.push(bucket_counts(&world).len());
    }
    let [with_tree, with_levels] = counts[..] else {
        unreachable!()
    };
    assert!(with_tree < with_levels, "{with_tree} < {with_levels}");
    assert_eq!(with_levels - with_tree, 2, "the mesh's two lower levels");
}

#[test]
fn a_frame_reports_the_tree_ranges_it_walked_and_none_where_it_draws_levels() {
    let mut ranges = Vec::new();
    for multi_draw in [true, false] {
        let mut world = world(multi_draw);
        let mesh = world.add_object(&grid(1, 1), Shading::Lit);
        world
            .renderer
            .set_mesh_patches(mesh, Some(separate_patches(3)))
            .unwrap();
        world.record(true);
        ranges.push(world.renderer.patch_ranges(world.frame).unwrap());
    }
    let [with_tree, with_levels] = ranges[..] else {
        unreachable!()
    };
    assert!(with_tree > 0, "the walk chose ranges: {ranges:?}");
    assert_eq!(with_levels, 0, "the whole levels draw no range: {ranges:?}");
}

/// Adds a mesh of `geometry`, a material, `copies` objects of it, and two lower levels. Returns
/// the engine mesh id and the material's.
fn copies_with_levels(
    world: &mut World<CpuCulledRenderer>,
    geometry: &null3d_render::geometry::Geometry,
    copies: usize,
) -> (u32, u32) {
    let settings = world.renderer.settings_mut();
    let mesh = settings.meshes_mut().add(geometry).unwrap() + 1;
    let material = settings
        .materials_mut()
        .create(Shading::Lit, 0, [1.0, 1.0, 1.0, 1.0])
        .unwrap()
        + 1;
    let lower =
        [grid(2, 2), grid(1, 1)].map(|level| settings.meshes_mut().add(&level).unwrap() + 1);
    settings
        .set_mesh_levels(mesh, &lower, &[0.01, 0.05], &[Switch::Error; 2], &[0, 0], 0)
        .unwrap();
    for _ in 0..copies {
        let object = world.scene.reserve().unwrap();
        world.scene.set_local_radius(object, 1.0).unwrap();
        world
            .scene
            .apply_commands(
                &[
                    Command::create(object, Handle::NONE, mesh, flags::VISIBLE),
                    Command::set_material(object, material),
                ],
                world.frame,
            )
            .unwrap();
    }
    (mesh, material)
}

/// The number of key buckets after the world gives mesh `mesh` the tree `tree` and records again.
/// A tree that draws takes its mesh's whole-level buckets away; a tree that does not draw keeps
/// them.
fn buckets_with_tree(
    world: &mut World<CpuCulledRenderer>,
    mesh: u32,
    tree: PatchTree,
) -> (usize, bool) {
    world.renderer.set_mesh_patches(mesh, Some(tree)).unwrap();
    world.frame += 1;
    world.record(true);
    let after = bucket_counts(world).len();
    let commands = world.commands();
    let bound = bound_indices(&commands).contains(&(PATCH_INDEX + mesh));
    (after, bound)
}

#[test]
fn a_tree_with_two_copies_keeps_its_whole_levels() {
    let mut world = world(true);
    let (mesh, _) = copies_with_levels(&mut world, &grid(1, 1), 2);
    world.record(true);
    let keys = bucket_counts(&world).len();
    let (after, bound) = buckets_with_tree(&mut world, mesh, one_patch());
    // Two objects share the bucket, so the walk has no single matrix: its levels stay and no
    // tree buffer is bound.
    assert_eq!(after, keys);
    assert!(!bound);
}

#[test]
fn a_tree_split_into_parts_keeps_its_whole_levels() {
    let mut world = world(true);
    let (mesh, _) = copies_with_levels(&mut world, &grid(256, 256), 1);
    let settings = world.renderer.settings();
    let parts = settings
        .meshes()
        .parts(settings.meshes().mesh(mesh - 1).unwrap(), false)
        .len();
    assert!(parts > 1, "the mesh of the test fills {parts} parts");
    world.record(true);
    let keys = bucket_counts(&world).len();
    let (after, bound) = buckets_with_tree(&mut world, mesh, one_patch());
    // Without the first-vertex convention, ANGLE on Metal would copy the tree's whole index list
    // before each range it draws, so a split mesh draws its whole levels.
    assert_eq!(after, keys);
    assert!(!bound);
}

#[test]
fn a_tree_split_into_parts_draws_its_patches_from_a_copy_of_its_vertices() {
    let mut world = first_vertex_world();
    let (mesh, _) = copies_with_levels(&mut world, &grid(256, 256), 1);
    let settings = world.renderer.settings();
    let parts = settings
        .meshes()
        .parts(settings.meshes().mesh(mesh - 1).unwrap(), false)
        .len();
    assert!(parts > 1, "the mesh of the test fills {parts} parts");
    world.record(true);
    let keys = bucket_counts(&world).len();
    let (after, bound) = buckets_with_tree(&mut world, mesh, one_patch());
    // The tree covers the mesh, so its two whole levels add no bucket, and its draw binds the
    // tree's own index list.
    assert_eq!(
        keys - after,
        2,
        "{keys} buckets without the tree, {after} with it"
    );
    assert!(bound);
    let commands = world.commands();
    // The parts lie in several pages, so the draw reads a copy of their vertices, made once, with
    // 32-bit indices.
    let copy = PATCH_VERTICES + mesh;
    assert!(
        commands
            .iter()
            .any(|(op, o)| *op == Op::CreateBuffer && o[0] == copy)
    );
    assert!(
        commands
            .iter()
            .any(|(op, o)| *op == Op::SetVertexBuffer && o[1] == copy)
    );
    assert!(
        commands.iter().any(|(op, o)| *op == Op::SetIndexBuffer
            && o[..2] == [PATCH_INDEX + mesh, index_format::UINT32])
    );
    // One call draws the tree's one patch, whatever the number of the mesh's parts.
    let bound_at = commands
        .iter()
        .position(|(op, o)| *op == Op::SetIndexBuffer && o[0] == PATCH_INDEX + mesh)
        .unwrap();
    let calls = commands[bound_at + 1..]
        .iter()
        .take_while(|(op, _)| !matches!(op, Op::SetIndexBuffer | Op::EndRenderPass))
        .filter(|(op, _)| *op == Op::MultiDrawIndexed)
        .count();
    assert_eq!(calls, 1);
}

#[test]
fn a_tree_in_one_page_draws_its_patches_with_or_without_the_first_vertex() {
    for mut world in [world(true), first_vertex_world()] {
        let mesh = world.add_object(&grid(1, 1), Shading::Lit);
        world
            .renderer
            .set_mesh_patches(mesh, Some(one_patch()))
            .unwrap();
        world.record(true);
        let commands = world.commands();
        // The tree draws from its page's vertices, so it makes no copy of them.
        assert!(bound_indices(&commands).contains(&(PATCH_INDEX + mesh)));
        assert!(
            !commands
                .iter()
                .any(|(op, o)| *op == Op::CreateBuffer && o[0] == PATCH_VERTICES + mesh)
        );
    }
}

#[test]
fn a_one_row_batch_keeps_its_whole_levels() {
    let mut world = world(true);
    let settings = world.renderer.settings_mut();
    let mesh = settings.meshes_mut().add(&grid(1, 1)).unwrap() + 1;
    let material = settings
        .materials_mut()
        .create(Shading::Lit, 0, [1.0, 1.0, 1.0, 1.0])
        .unwrap()
        + 1;
    let lower =
        [grid(2, 2), grid(1, 1)].map(|level| settings.meshes_mut().add(&level).unwrap() + 1);
    settings
        .set_mesh_levels(mesh, &lower, &[0.01, 0.05], &[Switch::Error; 2], &[0, 0], 0)
        .unwrap();
    world
        .batches
        .create(1, false, false, mesh, material, 0.9)
        .unwrap();
    world.record(true);
    let keys = bucket_counts(&world).len();
    let (after, bound) = buckets_with_tree(&mut world, mesh, one_patch());
    // The walk takes a scene object's matrix, and a batch row carries its own, so its levels stay.
    assert_eq!(after, keys);
    assert!(!bound);
}

#[test]
fn two_trees_in_one_run_bind_their_own_index_buffers() {
    let mut world = world(true);
    let settings = world.renderer.settings_mut();
    let first = settings.meshes_mut().add(&grid(1, 1)).unwrap() + 1;
    let second = settings.meshes_mut().add(&grid(1, 1)).unwrap() + 1;
    let material = settings
        .materials_mut()
        .create(Shading::Lit, 0, [1.0, 1.0, 1.0, 1.0])
        .unwrap()
        + 1;
    for mesh in [first, second] {
        let object = world.scene.reserve().unwrap();
        world.scene.set_local_radius(object, 1.0).unwrap();
        world
            .scene
            .apply_commands(
                &[
                    Command::create(object, Handle::NONE, mesh, flags::VISIBLE),
                    Command::set_material(object, material),
                ],
                world.frame,
            )
            .unwrap();
    }
    world
        .renderer
        .set_mesh_patches(first, Some(one_patch()))
        .unwrap();
    world
        .renderer
        .set_mesh_patches(second, Some(one_patch()))
        .unwrap();
    world.record(true);
    // The two meshes share a page and a material, so their trees share one run, and each draw
    // binds its own tree's index buffer.
    let bound = bound_indices(&world.commands());
    for mesh in [first, second] {
        assert!(
            bound.contains(&(PATCH_INDEX + mesh)),
            "tree {mesh} is not bound: {bound:?}"
        );
    }
}

/// Adds a grid object that casts and receives shadows, with `tree` as its mesh's tree of cluster
/// patches. Returns the engine mesh id.
fn caster_with_tree<B: FrameBuilder>(world: &mut World<B>, tree: PatchTree) -> u32 {
    let settings = world.renderer.settings_mut();
    let mesh = settings.meshes_mut().add(&grid(1, 1)).unwrap() + 1;
    let material = settings
        .materials_mut()
        .create(Shading::Lit, 0, [1.0, 1.0, 1.0, 1.0])
        .unwrap()
        + 1;
    let object = world.scene.reserve().unwrap();
    world.scene.set_local_radius(object, 1.0).unwrap();
    let both = flags::VISIBLE | flags::CAST_SHADOWS | flags::RECEIVE_SHADOWS;
    let commands = [
        Command::create(object, Handle::NONE, mesh, both),
        Command::set_material(object, material),
    ];
    world.scene.apply_commands(&commands, world.frame).unwrap();
    world.renderer.set_mesh_patches(mesh, Some(tree)).unwrap();
    mesh
}

#[test]
fn each_shadow_view_draws_the_patches_that_its_own_walk_picks() {
    let mut world = world(true);
    world.cast_sun_shadows(3);
    let mesh = caster_with_tree(&mut world, one_patch());
    world.record(true);
    let commands = world.commands();
    // The camera's pass and each cascade that holds the caster bind the tree's own index list, and
    // each view records the ranges that its own walk chose.
    let binds = bound_indices(&commands)
        .into_iter()
        .filter(|&id| id == PATCH_INDEX + mesh)
        .count();
    assert!(binds >= 2, "{binds} passes drew the tree");
    let ranges = world.renderer.patch_ranges(world.frame).unwrap();
    assert!(
        ranges as usize >= binds,
        "{ranges} ranges over {binds} passes"
    );
}

#[test]
fn a_caster_whose_tree_the_scene_does_not_draw_keeps_its_whole_levels() {
    // Without multi-draw, no view draws a tree, the shadow views included.
    let mut world = world(false);
    world.cast_sun_shadows(3);
    let mesh = caster_with_tree(&mut world, one_patch());
    world.record(true);
    assert!(!bound_indices(&world.commands()).contains(&(PATCH_INDEX + mesh)));
}

/// Records one frame with the camera at `pose`.
fn record_once(world: &mut World<CpuCulledRenderer>, (at, yaw, pitch): ([f32; 3], f32, f32)) {
    world.frame += 1;
    world.scene.begin_frame(world.frame);
    world.aim(at, yaw, pitch);
    world.record(false);
}

/// A view keeps room for what it sees, so a cut from an empty sky to the whole world needs far more
/// than any frame before it. The frame of the cut lists every row that a later look at the same
/// place lists, when the room is there already.
#[test]
fn a_camera_cut_from_an_empty_view_lists_all_that_it_shows_in_the_same_frame() {
    const ROWS: u32 = 6000;
    let sky = ([0.0, 10.0, 0.0], 0.0, 1.5);
    let mut most = 0;
    for pose in poses() {
        let (mut world, _) = spread_world(false, 400, ROWS);
        for _ in 0..4 {
            record_once(&mut world, sky);
        }
        let empty = listed(&world).len();
        let mut looks = Vec::new();
        for _ in 0..2 {
            // Both frame parities, whose lists grow one after the other.
            for _ in 0..2 {
                record_once(&mut world, pose);
                looks.push(listed(&world));
            }
            for _ in 0..4 {
                record_once(&mut world, sky);
            }
        }
        assert!(looks[0].len() > empty, "{empty} rows in the sky");
        assert_eq!(looks[0], looks[2]);
        assert_eq!(looks[1], looks[3]);
        most = most.max(looks[0].len());
    }
    assert!(most > 100, "the fullest cut lists {most} rows");
}

/// Shadow views that start while the scene runs have no list yet, and the frame that first draws
/// them lists every caster.
#[test]
fn new_shadow_views_list_all_their_casters_in_their_first_frame() {
    let (mut world, batch) = spread_world(false, 400, 6000);
    let rows = world.batches.get_mut(batch).unwrap();
    rows.set_shadows(flags::CAST_SHADOWS);
    for _ in 0..4 {
        record_once(&mut world, poses()[0]);
    }
    world.cast_sun_shadows(2);
    let mut frames = Vec::new();
    for _ in 0..4 {
        record_once(&mut world, poses()[0]);
        let cascades = [0, 1].map(|cascade| {
            let culled = world.renderer.culled(world.frame, ViewId::cascade(cascade));
            let mut entries = culled.indices().to_vec();
            entries.sort_unstable();
            entries
        });
        frames.push(cascades);
    }
    assert!(frames[0].iter().any(|entries| !entries.is_empty()));
    assert!(frames.iter().all(|cascades| *cascades == frames[0]));
}

/// A batch that shows more rows from one frame to the next is listed whole at once.
#[test]
fn a_batch_that_grows_lists_every_new_row_in_the_same_frame() {
    let mut world = world(true);
    let batch = world.batch;
    let most = world.batches.get(batch).unwrap().capacity();
    let mut last = 0;
    for active in [0, 1, most / 2, most] {
        world.frame += 1;
        world.scene.begin_frame(world.frame);
        let rows = world.batches.get_mut(batch).unwrap();
        rows.set_active_count(active).unwrap();
        world.record(false);
        let entries = world.renderer.visible_entries(world.frame).unwrap();
        if active == 0 {
            last = entries;
            continue;
        }
        assert_eq!(entries - last, active, "{active} of {most} rows");
    }
}
