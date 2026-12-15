use null3d_gpu::drawlist::{
    NO_TARGET, Op, buffer_usage, compare, filter, format, index_format, pass_flags, resource_kind,
    state_flags, template, texture_usage, view,
};
use null3d_replay::trace::{PipelineSlot, TraceBridge};
use null3d_replay::{
    BridgeError, Op as ReplayOp, ReplayErrorKind, ReplayOptions, ReplayState, TraceEntry, decode,
};

const MEM: u64 = 1 << 20;

fn drawing() -> ReplayOptions {
    ReplayOptions::drawing(MEM)
}

#[derive(Default)]
struct List(Vec<u32>);

impl List {
    fn new() -> Self {
        Self::default()
    }

    fn push(&mut self, op: Op, operands: &[u32]) -> &mut Self {
        self.0
            .push(op as u32 | (((operands.len() + 1) as u32) << 8));
        self.0.extend_from_slice(operands);
        self
    }

    fn words(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.0)
    }
}

const TEX_USAGE: u32 = texture_usage::COPY_SRC
    | texture_usage::COPY_DST
    | texture_usage::TEXTURE_BINDING
    | texture_usage::RENDER_ATTACHMENT;

fn pipeline_operands(id: u32, flags: u32) -> Vec<u32> {
    vec![
        id,
        template::INSTANCED_LIT,
        0,
        format::RGBA8_UNORM,
        format::NONE,
        1,
        flags,
        0,
        0,
        0,
    ]
}

fn begin_pass_9() -> Vec<u32> {
    vec![
        0,
        NO_TARGET,
        NO_TARGET,
        0,
        0,
        0,
        0,
        0,
        pass_flags::CLEAR_COLOR,
    ]
}

fn begin_pass_11(label: u32, scope: u32) -> Vec<u32> {
    vec![
        0,
        NO_TARGET,
        NO_TARGET,
        0,
        0,
        0,
        1.0f32.to_bits(),
        1.0f32.to_bits(),
        pass_flags::CLEAR_COLOR | pass_flags::STORE_COLOR,
        label,
        scope,
    ]
}

fn texture_operands(id: u32, layers: u32, format: u32, mips: u32, view_dim: u32) -> Vec<u32> {
    vec![id, 4, 4, layers, format, TEX_USAGE, 1, mips, view_dim]
}

fn sampler_operands(id: u32) -> Vec<u32> {
    vec![
        id,
        0,
        0,
        0,
        filter::LINEAR,
        filter::NEAREST,
        filter::LINEAR,
        0.0f32.to_bits(),
        1000.0f32.to_bits(),
        compare::NONE,
        1,
    ]
}

fn every_webgpu_opcode_list() -> Vec<u32> {
    let mut list = List::new();
    list.push(
        Op::CreateBuffer,
        &[
            1,
            1024,
            buffer_usage::VERTEX | buffer_usage::INDEX | buffer_usage::COPY_DST,
        ],
    )
    .push(
        Op::CreateBuffer,
        &[2, 256, buffer_usage::STORAGE | buffer_usage::COPY_DST],
    )
    .push(
        Op::CreateBuffer,
        &[3, 256, buffer_usage::MAP_READ | buffer_usage::COPY_DST],
    )
    .push(
        Op::CreateTexture,
        &texture_operands(10, 1, format::RGBA8_UNORM, 2, view::D2_ARRAY),
    )
    .push(
        Op::CreateTexture,
        &texture_operands(11, 1, format::RGBA8_UNORM, 1, view::D2_ARRAY),
    )
    .push(
        Op::CreateTexture,
        &[
            12,
            8,
            8,
            6,
            format::RGB9E5_UFLOAT,
            texture_usage::COPY_DST,
            1,
            1,
            view::CUBE,
        ],
    )
    .push(Op::CreateTextureView, &[13, 10, 0, 0])
    .push(Op::CreateBindView, &[14, 10, 0, 1])
    .push(Op::CreateSampler, &sampler_operands(4))
    .push(
        Op::CreateBindGroup,
        &[5, 0, 1, 0, resource_kind::BUFFER, 1, 0, 0],
    )
    .push(Op::WriteBuffer, &[1, 0, 16, 32])
    .push(Op::WriteTexture, &[10, 0, 0, 0, 0, 4, 4, 1, 64, 64])
    .push(Op::UploadImage, &[10, 0, 0, 0, 0, 2, 2, 99, 0, 0, 0])
    .push(Op::ReleaseImage, &[99])
    .push(Op::CreateRenderPipeline, &pipeline_operands(20, 0))
    .push(Op::CreateRenderPipeline, &pipeline_operands(22, 0))
    .push(Op::CreateComputePipeline, &[30, template::CULL, 0])
    .push(Op::DestroyPipeline, &[22])
    .push(Op::GenerateMipmaps, &[10, 0])
    .push(Op::CopyIntoImage, &[10, 0, 11, 0, 2, 1])
    .push(Op::GenerateTexture, &[12, 77])
    .push(Op::SkyMapStep, &{
        let mut words = [0u32; 31];
        words[0] = 12;
        words[1] = 78;
        words
    })
    .push(Op::ProbeFilter, &[10, 11, 0, 79, 13, 13, 13, 13, 13, 13])
    .push(Op::BeginBundle, &[50, format::RGBA8_UNORM, format::NONE, 1])
    .push(Op::SetPipeline, &[20])
    .push(Op::SetBindGroup, &[0, 5, 1, 256])
    .push(Op::SetVertexBuffer, &[0, 1, 0, 0])
    .push(Op::SetIndexBuffer, &[1, index_format::UINT32, 0, 0])
    .push(Op::DrawIndexed, &[3, 1, 0, 0, 0])
    .push(Op::Draw, &[3, 2, 0, 0])
    .push(Op::DrawIndexedIndirect, &[2, 0])
    .push(Op::EndBundle, &[])
    .push(Op::BeginRenderPass, &begin_pass_11(7, 8))
    .push(
        Op::SetViewport,
        &[0, 0, 640, 360, 0.0f32.to_bits(), 1.0f32.to_bits()],
    )
    .push(Op::SetScissor, &[0, 0, 640, 360])
    .push(Op::SetPipeline, &[20])
    .push(Op::SetBindGroup, &[0, 5, 1, 256])
    .push(Op::SetVertexBuffer, &[0, 1, 0, 0])
    .push(Op::SetIndexBuffer, &[1, index_format::UINT32, 0, 0])
    .push(Op::Draw, &[6, 2, 0, 0])
    .push(Op::DrawIndexed, &[9, 3, 0, (-1i32) as u32, 0])
    .push(Op::DrawIndexedIndirect, &[2, 0])
    .push(Op::ExecuteBundles, &[1, 50])
    .push(Op::EndRenderPass, &[])
    .push(
        Op::BeginRenderPass,
        &[
            0,
            NO_TARGET,
            NO_TARGET,
            0,
            0,
            0,
            1.0f32.to_bits(),
            1.0f32.to_bits(),
            pass_flags::CLEAR_COLOR,
            11,
            42,
            43,
        ],
    )
    .push(Op::EndRenderPass, &[])
    .push(Op::BeginComputePass, &[21, 22])
    .push(Op::SetComputePipeline, &[30])
    .push(Op::Dispatch, &[2, 3, 4])
    .push(Op::EndComputePass, &[])
    .push(Op::ClearBuffer, &[2, 0, 16])
    .push(Op::ClearTexture, &[10, 0, 1])
    .push(Op::CopyBufferToBuffer, &[1, 0, 2, 0, 16])
    .push(
        Op::CopyTextureToTexture,
        &[10, 0, 0, 0, 0, 11, 0, 0, 0, 0, 2, 2, 1],
    )
    .push(
        Op::CopyTextureToBuffer,
        &[10, 0, 0, 0, 0, 2, 0, 256, 2, 2, 2],
    )
    .push(Op::ReadBuffer, &[3, 0, 16, 512, 7])
    .push(Op::ResizeCanvas, &[800, 600])
    .push(Op::DestroyBuffer, &[1])
    .push(Op::DestroyTexture, &[11])
    .push(Op::Submit, &[]);
    list.words()
}

#[test]
fn replays_every_webgpu_opcode_and_counts_its_work() {
    let words = every_webgpu_opcode_list();
    let ops: Vec<Op> = decode(&words).map(|command| command.unwrap().op).collect();
    for op in Op::ALL {
        assert!(
            op == Op::MultiDrawIndexed || ops.contains(&op),
            "the test list lacks {op:?}"
        );
    }
    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    state
        .execute(&words, 0, words.len(), drawing(), &mut bridge)
        .unwrap();

    let stats = *state.stats();
    assert_eq!(stats.objects, 10);
    assert_eq!(stats.pipelines, 3);
    assert_eq!(stats.upload_bytes, 112);
    assert_eq!(stats.draw_calls, 6);
    assert_eq!(stats.instances, 8);
    assert_eq!(stats.triangles, 16);
    assert_eq!(stats.dispatches, 1);
    assert_eq!(stats.skipped_draws, 0);
    assert_eq!(stats.submits, 1);

    let trace = bridge.trace();
    assert!(trace.contains(&TraceEntry::CreateBuffer {
        id: 1,
        size: 1024,
        usage: buffer_usage::VERTEX | buffer_usage::INDEX | buffer_usage::COPY_DST,
    }));
    assert!(trace.contains(&TraceEntry::WriteBuffer {
        id: 1,
        offset: 0,
        source: 16,
        size: 32,
    }));
    assert!(trace.contains(&TraceEntry::ReadBuffer {
        buffer: 3,
        offset: 0,
        size: 16,
        destination: 512,
        slot: 7,
    }));
    assert!(trace.contains(&TraceEntry::BeginRenderPass {
        operands: begin_pass_11(7, 8),
        label: 7,
        scope: 8,
    }));
    assert!(trace.contains(&TraceEntry::BeginRenderPass {
        operands: vec![
            0,
            NO_TARGET,
            NO_TARGET,
            0,
            0,
            0,
            1.0f32.to_bits(),
            1.0f32.to_bits(),
            pass_flags::CLEAR_COLOR,
            11,
            42,
            43,
        ],
        label: 42,
        scope: 43,
    }));
    assert!(trace.contains(&TraceEntry::SetBindGroup {
        index: 0,
        group: 5,
        offsets: vec![256],
        rebuild: false,
    }));
    assert!(trace.contains(&TraceEntry::Draw {
        vertices: 6,
        instances: 2,
        first_vertex: 0,
        first_instance: 0,
    }));
    assert!(trace.contains(&TraceEntry::DrawIndexed {
        indices: 9,
        instances: 3,
        first_index: 0,
        base_vertex: -1,
        first_instance: 0,
    }));
    assert!(trace.contains(&TraceEntry::Dispatch { x: 2, y: 3, z: 4 }));
    assert!(trace.contains(&TraceEntry::SkyMapStep {
        operands: {
            let mut words = [0u32; 31];
            words[0] = 12;
            words[1] = 78;
            words.to_vec()
        },
    }));
    assert!(trace.contains(&TraceEntry::ProbeFilter {
        operands: vec![10, 11, 0, 79, 13, 13, 13, 13, 13, 13],
    }));
    assert!(trace.contains(&TraceEntry::Submit));
}

#[test]
fn load_only_frames_skip_draws_dispatches_bundles_and_probe_filters() {
    let mut list = List::new();
    list.push(Op::CreateRenderPipeline, &pipeline_operands(20, 0))
        .push(Op::CreateComputePipeline, &[30, template::CULL, 0])
        .push(Op::BeginBundle, &[50, format::RGBA8_UNORM, format::NONE, 1])
        .push(Op::SetPipeline, &[20])
        .push(Op::Draw, &[3, 1, 0, 0])
        .push(Op::EndBundle, &[])
        .push(Op::BeginRenderPass, &begin_pass_9())
        .push(Op::SetPipeline, &[20])
        .push(Op::Draw, &[6, 2, 0, 0])
        .push(Op::DrawIndexed, &[9, 1, 0, 0, 0])
        .push(Op::DrawIndexedIndirect, &[1, 0])
        .push(Op::ExecuteBundles, &[1, 50])
        .push(Op::EndRenderPass, &[])
        .push(Op::BeginComputePass, &[])
        .push(Op::SetComputePipeline, &[30])
        .push(Op::Dispatch, &[2, 2, 2])
        .push(Op::EndComputePass, &[])
        .push(Op::ProbeFilter, &[10, 11, 0, 79, 13, 13, 13, 13, 13, 13])
        .push(Op::GenerateTexture, &[12, 77])
        .push(Op::SkyMapStep, &[0; 31])
        .push(Op::Submit, &[]);
    let words = list.words();
    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    state
        .execute(
            &words,
            0,
            words.len(),
            ReplayOptions::load_only(MEM),
            &mut bridge,
        )
        .unwrap();
    let stats = *state.stats();
    assert_eq!(stats.pipelines, 2);
    assert_eq!(stats.draw_calls, 0);
    assert_eq!(stats.dispatches, 0);
    assert_eq!(stats.skipped_draws, 0);
    assert_eq!(stats.submits, 1);
    let trace = bridge.trace();
    assert!(!trace.iter().any(|entry| matches!(
        entry,
        TraceEntry::Draw { .. }
            | TraceEntry::DrawIndexed { .. }
            | TraceEntry::DrawIndexedIndirect { .. }
            | TraceEntry::Dispatch { .. }
            | TraceEntry::ProbeFilter { .. }
    )));
    assert_eq!(
        trace
            .iter()
            .filter(|entry| matches!(entry, TraceEntry::SetRenderPipeline { .. }))
            .count(),
        1,
        "the bundle's commands do not replay"
    );
    assert!(trace.contains(&TraceEntry::GenerateTexture {
        operands: vec![12, 77],
    }));
    assert!(trace.contains(&TraceEntry::SkyMapStep {
        operands: vec![0; 31],
    }));
}

#[test]
fn capture_skips_existing_buffers_and_copies_into_read_targets() {
    let mut list = List::new();
    list.push(
        Op::CreateBuffer,
        &[1, 256, buffer_usage::STORAGE | buffer_usage::COPY_SRC],
    )
    .push(
        Op::CreateBuffer,
        &[2, 256, buffer_usage::STORAGE | buffer_usage::COPY_DST],
    )
    .push(
        Op::CreateBuffer,
        &[3, 256, buffer_usage::MAP_READ | buffer_usage::COPY_DST],
    )
    .push(
        Op::CreateTexture,
        &texture_operands(10, 1, format::RGBA8_UNORM, 1, view::D2),
    )
    .push(Op::CopyBufferToBuffer, &[1, 0, 2, 0, 16])
    .push(Op::CopyBufferToBuffer, &[1, 0, 3, 0, 16])
    .push(
        Op::CopyTextureToBuffer,
        &[10, 0, 0, 0, 0, 3, 0, 256, 1, 1, 1],
    )
    .push(Op::ReadBuffer, &[3, 0, 16, 128, 5])
    .push(Op::Submit, &[]);
    let words = list.words();
    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    state
        .execute(&words, 0, words.len(), drawing(), &mut bridge)
        .unwrap();
    assert_eq!(state.stats().objects, 4);
    bridge.clear_trace();
    state.reset_stats();
    state
        .execute(
            &words,
            0,
            words.len(),
            drawing().with_capture(true),
            &mut bridge,
        )
        .unwrap();
    assert_eq!(state.stats().objects, 1);
    assert_eq!(state.stats().submits, 1);
    assert_eq!(
        bridge.trace(),
        &[
            TraceEntry::CreateTexture {
                operands: texture_operands(10, 1, format::RGBA8_UNORM, 1, view::D2),
            },
            TraceEntry::CopyBufferToBuffer {
                source: 1,
                source_offset: 0,
                destination: 2,
                destination_offset: 0,
                size: 16,
            },
            TraceEntry::Submit,
        ]
    );
}

#[test]
fn bind_groups_rebuild_when_a_named_texture_is_made_again() {
    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    let first = List::new()
        .push(
            Op::CreateTexture,
            &texture_operands(10, 1, format::RGBA8_UNORM, 1, view::D2),
        )
        .push(Op::CreateBindGroup, &[5, 0, 0])
        .push(Op::BeginRenderPass, &begin_pass_9())
        .push(Op::SetBindGroup, &[0, 5, 0])
        .push(Op::SetBindGroup, &[0, 5, 0])
        .push(Op::EndRenderPass, &[])
        .push(Op::Submit, &[])
        .words();
    state
        .execute(&first, 0, first.len(), drawing(), &mut bridge)
        .unwrap();
    fn rebuilds(bridge: &TraceBridge) -> Vec<bool> {
        bridge
            .trace()
            .iter()
            .filter_map(|entry| match entry {
                TraceEntry::SetBindGroup { rebuild, .. } => Some(*rebuild),
                _ => None,
            })
            .collect()
    }
    assert_eq!(rebuilds(&bridge), [false, false]);
    assert_eq!(state.texture_epoch(), 0);

    bridge.clear_trace();
    let replaced = List::new()
        .push(
            Op::CreateTexture,
            &texture_operands(10, 1, format::RGBA8_UNORM, 1, view::D2),
        )
        .push(Op::BeginRenderPass, &begin_pass_9())
        .push(Op::SetBindGroup, &[0, 5, 0])
        .push(Op::SetBindGroup, &[0, 5, 0])
        .push(Op::EndRenderPass, &[])
        .push(Op::Submit, &[])
        .words();
    state
        .execute(&replaced, 0, replaced.len(), drawing(), &mut bridge)
        .unwrap();
    assert_eq!(rebuilds(&bridge), [true, false]);
    assert_eq!(state.texture_epoch(), 1);

    bridge.clear_trace();
    let view_only = List::new()
        .push(Op::CreateTextureView, &[13, 10, 0, 0])
        .push(Op::BeginRenderPass, &begin_pass_9())
        .push(Op::SetBindGroup, &[0, 5, 0])
        .push(Op::EndRenderPass, &[])
        .push(Op::Submit, &[])
        .words();
    state
        .execute(&view_only, 0, view_only.len(), drawing(), &mut bridge)
        .unwrap();
    assert_eq!(rebuilds(&bridge), [false]);
    assert_eq!(state.texture_epoch(), 1);

    bridge.clear_trace();
    let remade_after_destroy = List::new()
        .push(Op::DestroyTexture, &[10])
        .push(
            Op::CreateTexture,
            &texture_operands(10, 1, format::RGBA8_UNORM, 1, view::D2),
        )
        .push(Op::BeginRenderPass, &begin_pass_9())
        .push(Op::SetBindGroup, &[0, 5, 0])
        .push(Op::EndRenderPass, &[])
        .push(Op::Submit, &[])
        .words();
    state
        .execute(
            &remade_after_destroy,
            0,
            remade_after_destroy.len(),
            drawing(),
            &mut bridge,
        )
        .unwrap();
    assert_eq!(rebuilds(&bridge), [false]);
    assert_eq!(state.texture_epoch(), 1);
}

#[test]
fn pipelines_that_build_skip_draws_and_dispatches_until_ready() {
    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::with_auto_ready(false);
    let building = List::new()
        .push(Op::CreateRenderPipeline, &pipeline_operands(20, 0))
        .push(
            Op::CreateRenderPipeline,
            &pipeline_operands(21, state_flags::LINE_LIST),
        )
        .push(Op::CreateComputePipeline, &[30, template::CULL, 0])
        .push(Op::BeginRenderPass, &begin_pass_9())
        .push(Op::SetPipeline, &[20])
        .push(Op::Draw, &[6, 2, 0, 0])
        .push(Op::DrawIndexed, &[9, 3, 0, 0, 0])
        .push(Op::DrawIndexedIndirect, &[1, 0])
        .push(Op::SetPipeline, &[21])
        .push(Op::Draw, &[6, 2, 0, 0])
        .push(Op::EndRenderPass, &[])
        .push(Op::BeginComputePass, &[])
        .push(Op::SetComputePipeline, &[30])
        .push(Op::Dispatch, &[2, 2, 2])
        .push(Op::EndComputePass, &[])
        .push(Op::Submit, &[])
        .words();
    state
        .execute(&building, 0, building.len(), drawing(), &mut bridge)
        .unwrap();
    let stats = *state.stats();
    assert_eq!(stats.pipelines, 3);
    assert_eq!(stats.skipped_draws, 4);
    assert_eq!(stats.draw_calls, 0);
    assert_eq!(stats.dispatches, 0);
    assert!(bridge.trace().contains(&TraceEntry::SetRenderPipeline {
        id: 20,
        ready: false,
        lines: false,
    }));
    assert!(bridge.trace().contains(&TraceEntry::SetComputePipeline {
        id: 30,
        ready: false,
    }));

    bridge.set_render_pipeline_slot(21, PipelineSlot::Ready { lines: true });
    bridge.set_compute_pipeline_slot(30, PipelineSlot::Ready { lines: false });
    bridge.clear_trace();
    state.reset_stats();
    let ready = List::new()
        .push(Op::BeginRenderPass, &begin_pass_9())
        .push(Op::SetPipeline, &[21])
        .push(Op::Draw, &[6, 2, 0, 0])
        .push(Op::DrawIndexed, &[9, 3, 0, 0, 0])
        .push(Op::EndRenderPass, &[])
        .push(Op::BeginComputePass, &[])
        .push(Op::SetComputePipeline, &[30])
        .push(Op::Dispatch, &[2, 2, 2])
        .push(Op::EndComputePass, &[])
        .push(Op::Submit, &[])
        .words();
    state
        .execute(&ready, 0, ready.len(), drawing(), &mut bridge)
        .unwrap();
    let stats = *state.stats();
    assert_eq!(stats.skipped_draws, 0);
    assert_eq!(stats.draw_calls, 2);
    assert_eq!(stats.instances, 5);
    assert_eq!(stats.triangles, 0, "line lists do not count triangles");
    assert_eq!(stats.dispatches, 1);
    assert!(bridge.trace().contains(&TraceEntry::SetRenderPipeline {
        id: 21,
        ready: true,
        lines: true,
    }));
    assert!(bridge.trace().contains(&TraceEntry::SetComputePipeline {
        id: 30,
        ready: true,
    }));
}

#[test]
fn bundle_replay_errors_report_the_inner_command() {
    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    let record = List::new()
        .push(Op::CreateRenderPipeline, &pipeline_operands(20, 0))
        .push(Op::BeginBundle, &[60, format::RGBA8_UNORM, format::NONE, 1])
        .push(Op::SetPipeline, &[20])
        .push(Op::Draw, &[3, 1, 0, 0])
        .push(Op::EndBundle, &[])
        .push(Op::Submit, &[])
        .words();
    // The pipeline command takes 11 words, BeginBundle takes 5, so SetPipeline starts at word 16.
    assert_eq!(record[16] as u8, Op::SetPipeline as u8);
    state
        .execute(&record, 0, record.len(), drawing(), &mut bridge)
        .unwrap();

    let destroy = List::new()
        .push(Op::DestroyPipeline, &[20])
        .push(Op::Submit, &[])
        .words();
    state
        .execute(&destroy, 0, destroy.len(), drawing(), &mut bridge)
        .unwrap();

    let run = List::new()
        .push(Op::BeginRenderPass, &begin_pass_9())
        .push(Op::ExecuteBundles, &[1, 60])
        .push(Op::EndRenderPass, &[])
        .push(Op::Submit, &[])
        .words();
    let error = state
        .execute(&run, 0, run.len(), drawing(), &mut bridge)
        .unwrap_err();
    assert_eq!(error.op, Some(Op::SetPipeline));
    // The bundle now runs in a later list, so the word is the ExecuteBundles command there.
    assert_eq!(error.word, 10);
    assert_eq!(
        error.kind,
        ReplayErrorKind::Bridge(BridgeError::Missing {
            what: "render pipeline",
            id: 20,
        })
    );
}

#[test]
fn a_bundle_run_in_its_recording_list_reports_the_inner_word() {
    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    let list = List::new()
        .push(Op::CreateRenderPipeline, &pipeline_operands(21, 0))
        .push(Op::BeginBundle, &[61, format::RGBA8_UNORM, format::NONE, 1])
        .push(Op::SetPipeline, &[21])
        .push(Op::EndBundle, &[])
        .push(Op::DestroyPipeline, &[21])
        .push(Op::BeginRenderPass, &begin_pass_9())
        .push(Op::ExecuteBundles, &[1, 61])
        .push(Op::EndRenderPass, &[])
        .push(Op::Submit, &[])
        .words();
    // The pipeline command takes eleven words and BeginBundle five, so SetPipeline is word 16.
    assert_eq!(list[16] as u8, Op::SetPipeline as u8);
    let error = state
        .execute(&list, 0, list.len(), drawing(), &mut bridge)
        .unwrap_err();
    assert_eq!(error.op, Some(Op::SetPipeline));
    assert_eq!(error.word, 16);
    assert_eq!(
        error.kind,
        ReplayErrorKind::Bridge(BridgeError::Missing {
            what: "render pipeline",
            id: 21,
        })
    );
}

#[test]
fn recorded_bundles_outlive_the_replay_that_recorded_them() {
    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    let record = List::new()
        .push(Op::CreateRenderPipeline, &pipeline_operands(20, 0))
        .push(Op::BeginBundle, &[60, format::RGBA8_UNORM, format::NONE, 1])
        .push(Op::SetPipeline, &[20])
        .push(Op::SetBindGroup, &[0, 5, 1, 256])
        .push(Op::SetVertexBuffer, &[0, 1, 0, 0])
        .push(Op::SetIndexBuffer, &[1, index_format::UINT16, 0, 0])
        .push(Op::DrawIndexed, &[12, 2, 0, 0, 0])
        .push(Op::EndBundle, &[])
        .push(Op::Submit, &[])
        .words();
    state
        .execute(&record, 0, record.len(), drawing(), &mut bridge)
        .unwrap();
    assert_eq!(state.stats().draw_calls, 0);
    bridge.clear_trace();
    state.reset_stats();

    let run = List::new()
        .push(Op::BeginRenderPass, &begin_pass_9())
        .push(Op::ExecuteBundles, &[1, 60])
        .push(Op::EndRenderPass, &[])
        .push(Op::Submit, &[])
        .words();
    state
        .execute(&run, 0, run.len(), drawing(), &mut bridge)
        .unwrap();
    assert_eq!(
        bridge.trace(),
        &[
            TraceEntry::BeginRenderPass {
                operands: begin_pass_9(),
                label: 0,
                scope: 0,
            },
            TraceEntry::SetRenderPipeline {
                id: 20,
                ready: true,
                lines: false,
            },
            TraceEntry::SetBindGroup {
                index: 0,
                group: 5,
                offsets: vec![256],
                rebuild: false,
            },
            TraceEntry::SetVertexBuffer {
                slot: 0,
                buffer: 1,
                offset: 0,
                size: 0,
            },
            TraceEntry::SetIndexBuffer {
                buffer: 1,
                format: index_format::UINT16,
                offset: 0,
                size: 0,
            },
            TraceEntry::DrawIndexed {
                indices: 12,
                instances: 2,
                first_index: 0,
                base_vertex: 0,
                first_instance: 0,
            },
            TraceEntry::EndRenderPass,
            TraceEntry::Submit,
        ]
    );
    assert_eq!(state.stats().draw_calls, 1);
    assert_eq!(state.stats().instances, 2);
    assert_eq!(state.stats().triangles, 8);

    let overwrite = List::new()
        .push(Op::BeginBundle, &[60, format::RGBA8_UNORM, format::NONE, 1])
        .push(Op::Draw, &[3, 1, 0, 0])
        .push(Op::EndBundle, &[])
        .push(Op::Submit, &[])
        .words();
    state
        .execute(&overwrite, 0, overwrite.len(), drawing(), &mut bridge)
        .unwrap();
    bridge.clear_trace();
    state.reset_stats();
    state
        .execute(&run, 0, run.len(), drawing(), &mut bridge)
        .unwrap();
    assert_eq!(
        bridge.trace(),
        &[
            TraceEntry::BeginRenderPass {
                operands: begin_pass_9(),
                label: 0,
                scope: 0,
            },
            TraceEntry::Draw {
                vertices: 3,
                instances: 1,
                first_vertex: 0,
                first_instance: 0,
            },
            TraceEntry::EndRenderPass,
            TraceEntry::Submit,
        ]
    );

    bridge.clear_trace();
    state.reset_stats();
    state
        .execute(
            &run,
            0,
            run.len(),
            ReplayOptions::load_only(MEM),
            &mut bridge,
        )
        .unwrap();
    assert_eq!(state.stats().draw_calls, 0);
    assert_eq!(
        bridge.trace(),
        &[
            TraceEntry::BeginRenderPass {
                operands: begin_pass_9(),
                label: 0,
                scope: 0,
            },
            TraceEntry::EndRenderPass,
            TraceEntry::Submit,
        ]
    );
}

#[test]
fn render_and_compute_pass_labels_and_scopes_follow_the_command_length() {
    let early_pass = vec![
        0,
        NO_TARGET,
        NO_TARGET,
        0,
        0,
        0,
        0,
        0,
        pass_flags::CLEAR_COLOR,
        77,
    ];
    let mid_pass = vec![
        0,
        NO_TARGET,
        NO_TARGET,
        0,
        0,
        0,
        0,
        0,
        pass_flags::CLEAR_COLOR,
        88,
        99,
    ];
    let full_pass = vec![
        0,
        NO_TARGET,
        NO_TARGET,
        0,
        0,
        0,
        0,
        0,
        pass_flags::CLEAR_COLOR,
        11,
        111,
        222,
    ];
    let list = List::new()
        .push(Op::BeginRenderPass, &begin_pass_9())
        .push(Op::EndRenderPass, &[])
        .push(Op::BeginRenderPass, &early_pass)
        .push(Op::EndRenderPass, &[])
        .push(Op::BeginRenderPass, &mid_pass)
        .push(Op::EndRenderPass, &[])
        .push(Op::BeginRenderPass, &full_pass)
        .push(Op::EndRenderPass, &[])
        .push(Op::BeginComputePass, &[])
        .push(Op::EndComputePass, &[])
        .push(Op::BeginComputePass, &[5])
        .push(Op::EndComputePass, &[])
        .push(Op::BeginComputePass, &[6, 7])
        .push(Op::EndComputePass, &[])
        .push(Op::Submit, &[])
        .words();
    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    state
        .execute(&list, 0, list.len(), drawing(), &mut bridge)
        .unwrap();
    let passes: Vec<(u32, u32)> = bridge
        .trace()
        .iter()
        .filter_map(|entry| match entry {
            TraceEntry::BeginRenderPass { label, scope, .. } => Some((*label, *scope)),
            _ => None,
        })
        .collect();
    assert_eq!(passes, [(0, 0), (77, 0), (88, 99), (111, 222)]);
    let computes: Vec<(u32, u32)> = bridge
        .trace()
        .iter()
        .filter_map(|entry| match entry {
            TraceEntry::BeginComputePass { label, scope } => Some((*label, *scope)),
            _ => None,
        })
        .collect();
    assert_eq!(computes, [(0, 0), (5, 0), (6, 7)]);
}

fn error_for(list: &[u32], options: ReplayOptions) -> null3d_replay::ReplayError {
    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    state
        .execute(list, 0, list.len(), options, &mut bridge)
        .unwrap_err()
}

#[test]
fn malformed_scopes_and_bundles_are_rejected_with_their_word() {
    let draw = List::new().push(Op::Draw, &[3, 1, 0, 0]).words();
    let error = error_for(&draw, drawing());
    assert_eq!(error.word, 0);
    assert_eq!(error.op, Some(Op::Draw));
    assert_eq!(
        error.kind,
        ReplayErrorKind::Outside {
            needs: "a render pass"
        }
    );

    let set_group = List::new().push(Op::SetBindGroup, &[0, 1, 0]).words();
    let error = error_for(&set_group, drawing());
    assert_eq!(
        error.kind,
        ReplayErrorKind::Outside {
            needs: "a render pass or compute pass"
        }
    );

    let dispatch = List::new().push(Op::Dispatch, &[1, 1, 1]).words();
    let error = error_for(&dispatch, drawing());
    assert_eq!(
        error.kind,
        ReplayErrorKind::Outside {
            needs: "a compute pass"
        }
    );

    let end_render = List::new().push(Op::EndRenderPass, &[]).words();
    assert_eq!(
        error_for(&end_render, drawing()).kind,
        ReplayErrorKind::Outside {
            needs: "a render pass"
        }
    );
    let end_compute = List::new().push(Op::EndComputePass, &[]).words();
    assert_eq!(
        error_for(&end_compute, drawing()).kind,
        ReplayErrorKind::Outside {
            needs: "a compute pass"
        }
    );

    let nested_pass = List::new()
        .push(Op::BeginRenderPass, &begin_pass_9())
        .push(Op::BeginRenderPass, &begin_pass_9())
        .words();
    let error = error_for(&nested_pass, drawing());
    assert_eq!(error.word, 10);
    assert_eq!(
        error.kind,
        ReplayErrorKind::Busy {
            open: "a render pass"
        }
    );

    let pass_then_compute = List::new()
        .push(Op::BeginRenderPass, &begin_pass_9())
        .push(Op::BeginComputePass, &[])
        .words();
    assert_eq!(
        error_for(&pass_then_compute, drawing()).kind,
        ReplayErrorKind::Busy {
            open: "a render pass"
        }
    );

    let submit_in_pass = List::new()
        .push(Op::BeginRenderPass, &begin_pass_9())
        .push(Op::Submit, &[])
        .words();
    assert_eq!(
        error_for(&submit_in_pass, drawing()).kind,
        ReplayErrorKind::Busy {
            open: "a render pass"
        }
    );

    let viewport_in_compute = List::new()
        .push(Op::BeginComputePass, &[])
        .push(Op::SetViewport, &[0, 0, 1, 1, 0, 0])
        .words();
    assert_eq!(
        error_for(&viewport_in_compute, drawing()).kind,
        ReplayErrorKind::Outside {
            needs: "a render pass"
        }
    );

    let open_render = List::new()
        .push(Op::BeginRenderPass, &begin_pass_9())
        .words();
    let error = error_for(&open_render, drawing());
    assert_eq!(error.word, open_render.len());
    assert_eq!(
        error.kind,
        ReplayErrorKind::Unclosed {
            scope: "a render pass"
        }
    );

    let open_compute = List::new().push(Op::BeginComputePass, &[]).words();
    let error = error_for(&open_compute, drawing());
    assert_eq!(
        error.kind,
        ReplayErrorKind::Unclosed {
            scope: "a compute pass"
        }
    );

    let begin_bundle_in_pass = List::new()
        .push(Op::BeginRenderPass, &begin_pass_9())
        .push(Op::BeginBundle, &[5, format::RGBA8_UNORM, format::NONE, 1])
        .words();
    let error = error_for(&begin_bundle_in_pass, drawing());
    assert_eq!(error.word, 10);
    assert_eq!(
        error.kind,
        ReplayErrorKind::Busy {
            open: "a render pass"
        }
    );

    let end_bundle = List::new().push(Op::EndBundle, &[]).words();
    let error = error_for(&end_bundle, drawing());
    assert_eq!(error.kind, ReplayErrorKind::Outside { needs: "a bundle" });

    let nested_bundle = List::new()
        .push(Op::BeginBundle, &[5, format::RGBA8_UNORM, format::NONE, 1])
        .push(Op::BeginBundle, &[6, format::RGBA8_UNORM, format::NONE, 1])
        .push(Op::EndBundle, &[])
        .push(Op::EndBundle, &[])
        .words();
    let error = error_for(&nested_bundle, drawing());
    assert_eq!(error.word, 5);
    assert_eq!(error.kind, ReplayErrorKind::NestedBundle);

    let missing_end = List::new()
        .push(Op::BeginBundle, &[5, format::RGBA8_UNORM, format::NONE, 1])
        .words();
    let error = error_for(&missing_end, drawing());
    assert_eq!(error.word, 0);
    assert_eq!(error.kind, ReplayErrorKind::MissingEndBundle);

    let bad_bundle = List::new()
        .push(Op::BeginBundle, &[5, format::RGBA8_UNORM, format::NONE, 1])
        .push(Op::SetViewport, &[0, 0, 1, 1, 0, 0])
        .push(Op::EndBundle, &[])
        .words();
    let error = error_for(&bad_bundle, drawing());
    assert_eq!(error.word, 5);
    assert_eq!(error.op, Some(Op::SetViewport));
    assert_eq!(error.kind, ReplayErrorKind::BundleCommand(Op::SetViewport));

    let missing_bundle = List::new()
        .push(Op::BeginRenderPass, &begin_pass_9())
        .push(Op::ExecuteBundles, &[1, 99])
        .push(Op::EndRenderPass, &[])
        .words();
    let error = error_for(&missing_bundle, drawing());
    assert_eq!(error.word, 10);
    assert_eq!(error.op, Some(Op::ExecuteBundles));
    assert_eq!(error.kind, ReplayErrorKind::MissingBundle(99));
    let error = error_for(&missing_bundle, ReplayOptions::load_only(MEM));
    assert_eq!(error.kind, ReplayErrorKind::MissingBundle(99));

    let multi = List::new()
        .push(Op::MultiDrawIndexed, &[1, 256, 512, 768])
        .words();
    let error = error_for(&multi, drawing());
    assert_eq!(error.op, Some(Op::MultiDrawIndexed));
    assert_eq!(
        error.kind,
        ReplayErrorKind::Unsupported(Op::MultiDrawIndexed)
    );

    let missing_pipeline = List::new()
        .push(Op::BeginRenderPass, &begin_pass_9())
        .push(Op::SetPipeline, &[99])
        .push(Op::EndRenderPass, &[])
        .words();
    let error = error_for(&missing_pipeline, drawing());
    assert_eq!(error.word, 10);
    assert_eq!(error.op, Some(Op::SetPipeline));
    assert_eq!(
        error.kind,
        ReplayErrorKind::Bridge(BridgeError::Missing {
            what: "render pipeline",
            id: 99,
        })
    );

    let missing_compute = List::new()
        .push(Op::BeginComputePass, &[])
        .push(Op::SetComputePipeline, &[99])
        .push(Op::EndComputePass, &[])
        .words();
    let error = error_for(&missing_compute, drawing());
    assert_eq!(error.word, 1);
    assert_eq!(error.op, Some(Op::SetComputePipeline));
    assert_eq!(
        error.kind,
        ReplayErrorKind::Bridge(BridgeError::Missing {
            what: "compute pipeline",
            id: 99,
        })
    );
}

#[test]
fn memory_ranges_and_replay_bounds_are_checked() {
    let write = List::new().push(Op::WriteBuffer, &[1, 0, 4096, 16]).words();
    let error = error_for(&write, ReplayOptions::drawing(4096));
    assert_eq!(error.word, 0);
    assert_eq!(error.op, Some(Op::WriteBuffer));
    assert_eq!(
        error.kind,
        ReplayErrorKind::Memory {
            address: 4096,
            length: 16,
            available: 4096,
        }
    );

    let boundary = List::new()
        .push(Op::WriteBuffer, &[1, 0, 4080, 16])
        .push(Op::Submit, &[])
        .words();
    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    state
        .execute(
            &boundary,
            0,
            boundary.len(),
            ReplayOptions::drawing(4096),
            &mut bridge,
        )
        .unwrap();
    assert_eq!(state.stats().upload_bytes, 16);

    let texture_write = List::new()
        .push(Op::WriteTexture, &[10, 0, 0, 0, 0, 4, 4, 1, 4096, 64])
        .words();
    let error = error_for(&texture_write, ReplayOptions::drawing(4096));
    assert_eq!(error.op, Some(Op::WriteTexture));
    assert_eq!(
        error.kind,
        ReplayErrorKind::Memory {
            address: 4096,
            length: 64,
            available: 4096,
        }
    );

    let read = List::new()
        .push(Op::ReadBuffer, &[3, 0, 16, 4096, 5])
        .words();
    let error = error_for(&read, ReplayOptions::drawing(4096));
    assert_eq!(error.op, Some(Op::ReadBuffer));
    assert_eq!(
        error.kind,
        ReplayErrorKind::Memory {
            address: 4096,
            length: 16,
            available: 4096,
        }
    );

    let submit = List::new().push(Op::Submit, &[]).words();
    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    let error = state
        .execute(&submit, 0, submit.len() + 1, drawing(), &mut bridge)
        .unwrap_err();
    assert!(matches!(error.kind, ReplayErrorKind::Range { .. }));
    let error = state
        .execute(&submit, 1, 0, drawing(), &mut bridge)
        .unwrap_err();
    assert!(matches!(error.kind, ReplayErrorKind::Range { .. }));

    let truncated = vec![Op::CreateBuffer as u32 | (4 << 8), 1, 16];
    let error = error_for(&truncated, drawing());
    assert_eq!(error.word, 0);
    assert_eq!(error.op, Some(Op::CreateBuffer));
    assert_eq!(error.kind, ReplayErrorKind::Truncated);
}

#[test]
fn opcode_reexports_match_the_gpu_crate() {
    assert_eq!(ReplayOp::Draw as u8, Op::Draw as u8);
}
