//! Replays draw lists that the real WebGPU frame builder records.

use null3d_core::handle::Handle;
use null3d_core::instances::BatchTable;
use null3d_core::jobs::JobSystem;
use null3d_core::morph::MorphWeights;
use null3d_core::scene::{Command, SceneStorage, flags};
use null3d_core::snapshot::FrameSnapshot;
use null3d_gpu::drawlist::{Op, format, vertex};
use null3d_render::arrays::{MeshArrays, from_arrays};
use null3d_render::camera::Perspective;
use null3d_render::debug_lines::LineStore;
use null3d_render::frame::{FrameBuilder, FrameInput, NO_MESH};
use null3d_render::geometry::{Geometry, box_geometry};
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::graph::RenderScale;
use null3d_render::materials::{MapSlot, Shading};
use null3d_render::skinning;
use null3d_render::textures::{Sampling, TextureDesc};
use null3d_replay::{ReplayOptions, ReplayState, TraceBridge, TraceEntry, decode};

const LENS: Perspective = Perspective {
    fov_degrees: 60.0,
    near: 0.1,
    far: 100.0,
    shift: [0.0; 2],
};

struct Fixture {
    jobs: JobSystem,
    scene: SceneStorage,
    batches: BatchTable,
    snapshot: FrameSnapshot,
    renderer: Box<GpuDrivenRenderer>,
    frame: u32,
    lines: LineStore,
    morphs: MorphWeights,
    canvas: (u32, u32),
}

fn base_format(g: Geometry) -> Geometry {
    let base = vertex::stride(0) as usize;
    Geometry {
        format: 0,
        vertices: g
            .vertices
            .chunks(g.stride())
            .flat_map(|v| &v[..base])
            .copied()
            .collect(),
        indices: g.indices,
    }
}

fn grid(columns: u32, rows: u32) -> Geometry {
    let mut positions = Vec::new();
    let mut uvs = Vec::new();
    let mut indices = Vec::new();
    for y in 0..=rows {
        for x in 0..=columns {
            positions.extend_from_slice(&[x as f32, y as f32, 0.0]);
            uvs.extend_from_slice(&[x as f32 / columns as f32, y as f32 / rows as f32]);
        }
    }
    let row = columns + 1;
    for y in 0..rows {
        for x in 0..columns {
            let (a, b) = (y * row + x, (y + 1) * row + x);
            indices.extend_from_slice(&[a, a + 1, b, b, a + 1, b + 1]);
        }
    }
    let arrays = MeshArrays {
        positions: (&positions[..]).into(),
        uvs: Some((&uvs[..]).into()),
        indices: Some(&indices),
        compute_normals: true,
        ..MeshArrays::default()
    };
    from_arrays(&arrays, &JobSystem::new(0)).unwrap()
}

fn map_desc(size: u32) -> TextureDesc {
    TextureDesc {
        width: size,
        height: size,
        depth: 1,
        format: format::RGBA8_UNORM_SRGB,
        mipmaps: true,
        levels: 1,
        sampling: Sampling::default(),
    }
}

impl Fixture {
    fn new() -> Self {
        let mut renderer = Box::new(GpuDrivenRenderer::new(RendererConfig::default()));
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(16);
        let batches = BatchTable::with_capacity(4);

        let box_mesh = base_format(box_geometry(1.0, 1.0, 1.0, [1, 1, 1]).unwrap());
        let box_mesh = renderer.settings_mut().meshes_mut().add(&box_mesh).unwrap() + 1;
        let lit = renderer
            .settings_mut()
            .materials_mut()
            .create(Shading::Lit, 0, [1.0, 0.0, 0.0, 1.0])
            .unwrap()
            + 1;

        let grid_mesh = base_format(grid(2, 2));
        let grid_mesh = renderer
            .settings_mut()
            .meshes_mut()
            .add(&grid_mesh)
            .unwrap()
            + 1;
        let texture = renderer
            .settings_mut()
            .textures_mut()
            .create(map_desc(16))
            .unwrap();
        renderer
            .settings_mut()
            .textures_mut()
            .set_image(texture, 16, 16, 0)
            .unwrap();
        let mapped = renderer
            .settings_mut()
            .materials_mut()
            .create(Shading::UnlitMap, 0, [1.0; 4])
            .unwrap();
        renderer
            .settings_mut()
            .materials_mut()
            .set_map(mapped, MapSlot::BaseColor, texture, false)
            .unwrap();
        let mapped = mapped + 1;

        let camera = scene.reserve().unwrap();
        scene.set_position(camera, [0.0, 0.0, 10.0]).unwrap();
        let mut commands = vec![Command::create(
            camera,
            Handle::NONE,
            NO_MESH,
            flags::VISIBLE,
        )];
        for (mesh, material, x) in [(box_mesh, lit, -1.5), (grid_mesh, mapped, 1.5)] {
            let object = scene.reserve().unwrap();
            scene.set_position(object, [x, 0.0, 0.0]).unwrap();
            scene.set_local_radius(object, 1.5).unwrap();
            commands.push(Command::create(object, Handle::NONE, mesh, flags::VISIBLE));
            commands.push(Command::set_material(object, material));
        }
        scene.apply_commands(&commands, 1).unwrap();

        let settings = renderer.settings_mut();
        settings.set_still_enabled(false);
        settings.set_camera(camera, LENS);
        settings.set_sun([-1.0, -2.0, -1.0], [3.0, 3.0, 3.0]);
        settings.set_ambient([0.4, 0.4, 0.4]);

        Self {
            jobs,
            scene,
            batches,
            snapshot: FrameSnapshot::with_capacity(256),
            renderer,
            frame: 1,
            lines: LineStore::default(),
            morphs: MorphWeights::new(),
            canvas: (640, 360),
        }
    }

    fn arrive_image(&mut self) {
        self.renderer
            .settings_mut()
            .textures_mut()
            .sync(1, self.frame - 1);
    }

    fn record(&mut self, structure_changed: bool) -> Vec<u32> {
        let frame = self.frame;
        let jobs = &self.jobs;
        if frame > 1 {
            self.scene.begin_frame(frame);
        }
        {
            let settings = self.renderer.settings();
            skinning::update_bounds(
                &mut self.scene,
                None,
                &self.morphs,
                settings.meshes(),
                settings.materials(),
                settings.override_material(),
            );
        }
        self.scene.update_transforms(jobs);
        self.batches
            .update(jobs, frame, self.scene.cell_table_mut());
        self.snapshot.record(frame, &self.scene, &self.batches);
        let input = FrameInput {
            frame,
            scene: &self.scene,
            batches: &self.batches,
            snapshot: &self.snapshot,
            canvas: self.canvas,
            render_scale: RenderScale::FULL,
            structure_changed,
            jobs,
            lines: self.lines.lines(),
            lights: &[],
            shadow_lights: &[],
            light_table: None,
            pipelines_built: frame,
            draws: true,
            animations: None,
            morphs: &self.morphs,
        };
        self.renderer.cull(&input).unwrap();
        self.renderer.record(&input).unwrap();
        self.lines.clear();
        self.renderer.list(frame).words().to_vec()
    }
}

fn ops_of(words: &[u32]) -> Vec<Op> {
    decode(words)
        .map(|command| command.expect("recorded command decodes").op)
        .collect()
}

fn replay(
    state: &mut ReplayState,
    bridge: &mut TraceBridge,
    words: &[u32],
    options: ReplayOptions,
) {
    state
        .execute(words, 0, words.len(), options, bridge)
        .expect("recorded frame replays");
}

#[test]
fn recorded_frames_replay_through_the_state_machine() {
    let mut fixture = Fixture::new();
    let frame1 = fixture.record(true);
    fixture.frame = 2;
    fixture.arrive_image();
    let frame2 = fixture.record(false);

    let ops1 = ops_of(&frame1);
    let ops2 = ops_of(&frame2);
    let mut all_ops = ops1.clone();
    all_ops.extend_from_slice(&ops2);
    for op in [
        Op::CreateBuffer,
        Op::WriteBuffer,
        Op::CreateTexture,
        Op::CreateRenderPipeline,
        Op::CreateComputePipeline,
        Op::CreateBindGroup,
        Op::CreateSampler,
        Op::BeginRenderPass,
        Op::SetPipeline,
        Op::SetBindGroup,
        Op::SetVertexBuffer,
        Op::SetIndexBuffer,
        Op::DrawIndexedIndirect,
        Op::BeginBundle,
        Op::EndBundle,
        Op::ExecuteBundles,
        Op::EndRenderPass,
        Op::BeginComputePass,
        Op::SetComputePipeline,
        Op::Dispatch,
        Op::EndComputePass,
        Op::Submit,
    ] {
        assert!(
            all_ops.contains(&op),
            "the recorded lists lack {op:?}: frame 1 has {ops1:?}, frame 2 has {ops2:?}"
        );
    }
    assert!(
        all_ops.contains(&Op::UploadImage),
        "frame 2 uploads the arrived image: {ops2:?}"
    );
    assert!(
        all_ops.contains(&Op::GenerateMipmaps),
        "frame 2 makes the arrived image's mip levels: {ops2:?}"
    );

    let options = ReplayOptions::drawing(u64::MAX);
    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    replay(&mut state, &mut bridge, &frame1, options);
    let first = *state.stats();
    assert!(first.draw_calls > 0);
    assert!(first.dispatches > 0);
    assert!(first.pipelines > 0);
    assert!(first.objects > 0);
    assert!(first.upload_bytes > 0);
    assert_eq!(first.submits, 1);
    assert!(
        bridge
            .trace()
            .iter()
            .any(|entry| matches!(entry, TraceEntry::DrawIndexedIndirect { .. }))
    );
    assert!(
        bridge
            .trace()
            .iter()
            .any(|entry| matches!(entry, TraceEntry::Dispatch { .. }))
    );
    assert!(
        bridge
            .trace()
            .iter()
            .any(|entry| matches!(entry, TraceEntry::SetRenderPipeline { ready: true, .. }))
    );

    state.reset_stats();
    bridge.clear_trace();
    replay(&mut state, &mut bridge, &frame2, options);
    let second = *state.stats();
    assert!(second.draw_calls > 0);
    assert!(second.dispatches > 0);
    assert!(second.upload_bytes > 0);
    assert_eq!(second.submits, 1);
    assert!(
        bridge
            .trace()
            .iter()
            .any(|entry| matches!(entry, TraceEntry::UploadImage { .. }))
    );
    assert!(
        bridge
            .trace()
            .iter()
            .any(|entry| matches!(entry, TraceEntry::GenerateMipmaps { .. }))
    );
}

#[test]
fn recorded_frames_replay_load_only_and_capture() {
    let mut fixture = Fixture::new();
    let frame1 = fixture.record(true);
    let options = ReplayOptions::drawing(u64::MAX);

    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    replay(
        &mut state,
        &mut bridge,
        &frame1,
        ReplayOptions::load_only(u64::MAX),
    );
    let stats = *state.stats();
    assert_eq!(stats.draw_calls, 0);
    assert_eq!(stats.dispatches, 0);
    assert_eq!(stats.skipped_draws, 0);
    assert!(!bridge.trace().iter().any(|entry| matches!(
        entry,
        TraceEntry::Draw { .. }
            | TraceEntry::DrawIndexed { .. }
            | TraceEntry::DrawIndexedIndirect { .. }
            | TraceEntry::Dispatch { .. }
    )));

    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    replay(&mut state, &mut bridge, &frame1, options);
    state.reset_stats();
    bridge.clear_trace();
    replay(&mut state, &mut bridge, &frame1, options.with_capture(true));
    assert!(
        !bridge
            .trace()
            .iter()
            .any(|entry| matches!(entry, TraceEntry::CreateBuffer { .. }))
    );
    assert!(!bridge.trace().iter().any(|entry| matches!(
        entry,
        TraceEntry::CopyTextureToBuffer { .. } | TraceEntry::ReadBuffer { .. }
    )));
}
