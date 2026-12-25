//! Replays draw lists that the real WebGPU frame builder records.

mod support;

use null3d_gpu::drawlist::Op;
use null3d_replay::{ReplayOptions, ReplayState, TraceBridge, TraceEntry, decode};
use support::Fixture;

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

fn record_two_frames(fixture: &mut Fixture) -> (Vec<u32>, Vec<u32>) {
    let first = fixture.record(true);
    fixture.frame = 2;
    if fixture.images_to_arrive() > 0 {
        fixture.arrive_image();
    }
    let second = fixture.record(false);
    (first, second)
}

#[test]
fn recorded_frames_replay_through_the_state_machine() {
    let mut fixture = Fixture::simple();
    let (frame1, frame2) = record_two_frames(&mut fixture);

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
fn recorded_creek_profile_replays_through_the_state_machine() {
    let mut fixture = Fixture::creek();
    let (frame1, _frame2) = record_two_frames(&mut fixture);
    let ops = ops_of(&frame1);
    for op in [
        Op::CreateBuffer,
        Op::WriteBuffer,
        Op::CreateTexture,
        Op::CreateRenderPipeline,
        Op::CreateComputePipeline,
        Op::CreateBindGroup,
        Op::BeginRenderPass,
        Op::BeginBundle,
        Op::EndBundle,
        Op::ExecuteBundles,
        Op::DrawIndexedIndirect,
        Op::BeginComputePass,
        Op::SetComputePipeline,
        Op::Dispatch,
        Op::EndComputePass,
        Op::EndRenderPass,
        Op::SetPipeline,
        Op::SetBindGroup,
        Op::SetVertexBuffer,
        Op::SetIndexBuffer,
        Op::Submit,
    ] {
        assert!(ops.contains(&op), "Creek's list lacks {op:?}");
    }

    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    replay(
        &mut state,
        &mut bridge,
        &frame1,
        ReplayOptions::drawing(u64::MAX),
    );
    let stats = *state.stats();
    assert!(stats.draw_calls >= 20, "{stats:?}");
    assert!(stats.dispatches >= 1, "{stats:?}");
    assert!(stats.upload_bytes > 0, "{stats:?}");
    assert_eq!(stats.submits, 1);
}

#[test]
fn recorded_frames_replay_load_only_and_capture() {
    let mut fixture = Fixture::simple();
    let (frame1, _) = record_two_frames(&mut fixture);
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
