//! Parity of the Rust replay loop with the frame builder's recorded lists and the WebGPU mock
//! backend: the same draw lists produce the same ordered operations and counters.

mod support;

use null3d_gpu::drawlist::Op;
use null3d_gpu::mock::{MockBackend, MockTrace};
use null3d_replay::{ReplayOptions, ReplayState, TraceBridge, TraceEntry, decode};
use support::Fixture;

#[derive(Debug, Clone, PartialEq, Eq)]
struct Event {
    op: Op,
    operands: Vec<u32>,
}

fn from_trace(entry: &TraceEntry) -> Event {
    let (op, operands) = match entry {
        TraceEntry::CreateBuffer { id, size, usage } => {
            (Op::CreateBuffer, vec![*id, *size, *usage])
        }
        TraceEntry::WriteBuffer {
            id,
            offset,
            source,
            size,
        } => (Op::WriteBuffer, vec![*id, *offset, *source, *size]),
        TraceEntry::DestroyBuffer { id } => (Op::DestroyBuffer, vec![*id]),
        TraceEntry::CreateTexture { operands } => (Op::CreateTexture, operands.clone()),
        TraceEntry::DestroyTexture { id } => (Op::DestroyTexture, vec![*id]),
        TraceEntry::CreateTextureView { operands } => (Op::CreateTextureView, operands.clone()),
        TraceEntry::CreateBindView { operands } => (Op::CreateBindView, operands.clone()),
        TraceEntry::CreateSampler { operands } => (Op::CreateSampler, operands.clone()),
        TraceEntry::CreateBindGroup { operands } => (Op::CreateBindGroup, operands.clone()),
        TraceEntry::ClearBuffer { id, offset, size } => {
            (Op::ClearBuffer, vec![*id, *offset, *size])
        }
        TraceEntry::WriteTexture { operands } => (Op::WriteTexture, operands.clone()),
        TraceEntry::UploadImage { operands } => (Op::UploadImage, operands.clone()),
        TraceEntry::ReleaseImage { id } => (Op::ReleaseImage, vec![*id]),
        TraceEntry::ResizeCanvas { width, height } => (Op::ResizeCanvas, vec![*width, *height]),
        TraceEntry::CreateRenderPipeline { operands } => {
            (Op::CreateRenderPipeline, operands.clone())
        }
        TraceEntry::CreateComputePipeline { operands } => {
            (Op::CreateComputePipeline, operands.clone())
        }
        TraceEntry::DestroyPipeline { id } => (Op::DestroyPipeline, vec![*id]),
        TraceEntry::SetRenderPipeline { id, ready, .. } => {
            assert!(ready, "the parity trace expects ready pipelines");
            (Op::SetPipeline, vec![*id])
        }
        TraceEntry::SetComputePipeline { id, ready } => {
            assert!(ready, "the parity trace expects ready pipelines");
            (Op::SetComputePipeline, vec![*id])
        }
        TraceEntry::BeginRenderPass { operands, .. } => (Op::BeginRenderPass, operands.clone()),
        TraceEntry::EndRenderPass => (Op::EndRenderPass, Vec::new()),
        TraceEntry::SetBindGroup {
            index,
            group,
            offsets,
            rebuild: _,
        } => {
            let mut operands = vec![*index, *group, offsets.len() as u32];
            operands.extend_from_slice(offsets);
            (Op::SetBindGroup, operands)
        }
        TraceEntry::SetVertexBuffer {
            slot,
            buffer,
            offset,
            size,
        } => (Op::SetVertexBuffer, vec![*slot, *buffer, *offset, *size]),
        TraceEntry::SetIndexBuffer {
            buffer,
            format,
            offset,
            size,
        } => (Op::SetIndexBuffer, vec![*buffer, *format, *offset, *size]),
        TraceEntry::SetViewport {
            x,
            y,
            width,
            height,
            min_depth,
            max_depth,
        } => (
            Op::SetViewport,
            vec![
                *x,
                *y,
                *width,
                *height,
                min_depth.to_bits(),
                max_depth.to_bits(),
            ],
        ),
        TraceEntry::SetScissor {
            x,
            y,
            width,
            height,
        } => (Op::SetScissor, vec![*x, *y, *width, *height]),
        TraceEntry::Draw {
            vertices,
            instances,
            first_vertex,
            first_instance,
        } => (
            Op::Draw,
            vec![*vertices, *instances, *first_vertex, *first_instance],
        ),
        TraceEntry::DrawIndexed {
            indices,
            instances,
            first_index,
            base_vertex,
            first_instance,
        } => (
            Op::DrawIndexed,
            vec![
                *indices,
                *instances,
                *first_index,
                *base_vertex as u32,
                *first_instance,
            ],
        ),
        TraceEntry::DrawIndexedIndirect { buffer, offset } => {
            (Op::DrawIndexedIndirect, vec![*buffer, *offset])
        }
        TraceEntry::BeginComputePass { label, scope } => {
            (Op::BeginComputePass, vec![*label, *scope])
        }
        TraceEntry::EndComputePass => (Op::EndComputePass, Vec::new()),
        TraceEntry::Dispatch { x, y, z } => (Op::Dispatch, vec![*x, *y, *z]),
        TraceEntry::ClearTexture {
            texture,
            base_layer,
            layer_count,
        } => (Op::ClearTexture, vec![*texture, *base_layer, *layer_count]),
        TraceEntry::CopyBufferToBuffer {
            source,
            source_offset,
            destination,
            destination_offset,
            size,
        } => (
            Op::CopyBufferToBuffer,
            vec![
                *source,
                *source_offset,
                *destination,
                *destination_offset,
                *size,
            ],
        ),
        TraceEntry::CopyTextureToTexture { operands } => {
            (Op::CopyTextureToTexture, operands.clone())
        }
        TraceEntry::CopyTextureToBuffer { operands } => (Op::CopyTextureToBuffer, operands.clone()),
        TraceEntry::ReadBuffer {
            buffer,
            offset,
            size,
            destination,
            slot,
        } => (
            Op::ReadBuffer,
            vec![*buffer, *offset, *size, *destination, *slot],
        ),
        TraceEntry::GenerateMipmaps { texture, layer } => {
            (Op::GenerateMipmaps, vec![*texture, *layer])
        }
        TraceEntry::GenerateTexture { operands } => (Op::GenerateTexture, operands.clone()),
        TraceEntry::SkyMapStep { operands } => (Op::SkyMapStep, operands.clone()),
        TraceEntry::ProbeFilter { operands } => (Op::ProbeFilter, operands.clone()),
        TraceEntry::CopyIntoImage { operands } => (Op::CopyIntoImage, operands.clone()),
        TraceEntry::Submit => (Op::Submit, Vec::new()),
    };
    Event { op, operands }
}

fn from_mock(entry: &MockTrace) -> Event {
    let operands = if entry.op == Op::BeginComputePass {
        let label = entry.operands.first().copied().unwrap_or(0);
        let scope = entry.operands.get(1).copied().unwrap_or(0);
        vec![label, scope]
    } else {
        entry.operands.clone()
    };
    Event {
        op: entry.op,
        operands,
    }
}

fn trace_events(entries: &[TraceEntry]) -> Vec<Event> {
    entries.iter().map(from_trace).collect()
}

fn mock_events(entries: &[MockTrace]) -> Vec<Event> {
    entries.iter().map(from_mock).collect()
}

fn is_draw(op: Op) -> bool {
    matches!(op, Op::Draw | Op::DrawIndexed | Op::DrawIndexedIndirect)
}

/// The number of draws that the mock backend's model counts in a list: every draw command in the
/// words, including those of a bundle it records, and none for the bundles that it executes.
fn mock_model_draws(words: &[u32]) -> u64 {
    let mut total = 0;
    for command in decode(words) {
        let command = command.unwrap();
        if is_draw(command.op) {
            total += 1;
        } else if command.op == Op::MultiDrawIndexed {
            total += u64::from(command.operands[0]);
        }
    }
    total
}

struct Parity {
    /// Draws that the Rust loop counted but the mock backend's model did not.
    extra_draws: u64,
}

fn check_parity(
    label: &str,
    words: &[u32],
    state: &ReplayState,
    bridge: &TraceBridge,
    mock_before: (u32, u32, u32),
    mock: &MockBackend,
) -> Parity {
    let rust = trace_events(bridge.trace());
    let model = mock_events(mock.trace());
    assert_eq!(rust, model, "{label}: the ordered operations differ");

    let stats = state.stats();
    let draw_events = rust.iter().filter(|event| is_draw(event.op)).count() as u64;
    let dispatch_events = rust.iter().filter(|event| event.op == Op::Dispatch).count() as u64;
    let submit_events = rust.iter().filter(|event| event.op == Op::Submit).count() as u64;
    assert_eq!(stats.draw_calls, draw_events, "{label}: draw calls");
    assert_eq!(stats.dispatches, dispatch_events, "{label}: dispatches");
    assert_eq!(stats.submits, submit_events, "{label}: submits");

    let (draws_before, dispatches_before, submits_before) = mock_before;
    let model_draws = u64::from(mock.draws - draws_before);
    let model_dispatches = u64::from(mock.dispatches - dispatches_before);
    let model_submits = u64::from(mock.submits - submits_before);
    assert_eq!(
        model_draws,
        mock_model_draws(words),
        "{label}: mock draw model"
    );
    assert_eq!(
        model_dispatches, stats.dispatches,
        "{label}: mock dispatch count"
    );
    assert_eq!(model_submits, stats.submits, "{label}: mock submit count");
    assert!(
        stats.draw_calls >= model_draws,
        "{label}: the mock cannot count more draws than the replay"
    );
    Parity {
        extra_draws: stats.draw_calls - model_draws,
    }
}

fn snapshot(mock: &MockBackend) -> (u32, u32, u32) {
    (mock.draws, mock.dispatches, mock.submits)
}

fn replay_pair(
    fixture: &mut Fixture,
    label: &str,
    frames: &[Vec<u32>],
    stored_bundles_from_second: bool,
) {
    let options = ReplayOptions::drawing(u64::MAX);
    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    let mut mock = MockBackend::default();
    fixture.provide_images(&mut mock);
    mock.trace_enabled(true);
    for (index, words) in frames.iter().enumerate() {
        state.reset_stats();
        bridge.clear_trace();
        let before = snapshot(&mock);
        mock.replay(words)
            .unwrap_or_else(|error| panic!("{label} frame {}: {error:?}", index + 1));
        state
            .execute(words, 0, words.len(), options, &mut bridge)
            .unwrap_or_else(|error| panic!("{label} frame {}: {error}", index + 1));
        let parity = check_parity(
            &format!("{label} frame {}", index + 1),
            words,
            &state,
            &bridge,
            before,
            &mock,
        );
        assert!(
            !bridge
                .trace()
                .iter()
                .any(|entry| matches!(entry, TraceEntry::SetBindGroup { rebuild: true, .. })),
            "{label} frame {}: no texture is replaced, so no group is rebuilt",
            index + 1
        );
        if index == 0 || !stored_bundles_from_second {
            assert_eq!(
                parity.extra_draws,
                0,
                "{label} frame {}: bundles recorded and run in the same list match the mock",
                index + 1
            );
        } else {
            assert!(
                parity.extra_draws > 0,
                "{label} frame {}: a stored bundle's draws are extra to the mock model",
                index + 1
            );
        }
        mock.clear_trace();
    }
}

#[test]
fn creek_profile_matches_the_mock_backend_trace_and_counters() {
    let mut fixture = Fixture::creek();
    let first = fixture.record(true);
    fixture.frame = 2;
    let second = fixture.record(false);
    replay_pair(&mut fixture, "creek", &[first, second], true);
}

#[test]
fn synthetic_recorded_frames_match_the_mock_backend_trace_and_counters() {
    let mut fixture = Fixture::simple();
    let first = fixture.record(true);
    fixture.frame = 2;
    fixture.arrive_image();
    let second = fixture.record(false);
    replay_pair(&mut fixture, "simple", &[first, second], true);
}

#[test]
fn capture_trace_matches_the_mock_backend() {
    let mut fixture = Fixture::simple();
    let first = fixture.record(true);
    let options = ReplayOptions::drawing(u64::MAX).with_capture(true);
    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    let mut mock = MockBackend::default();
    fixture.provide_images(&mut mock);
    mock.trace_enabled(true);
    let plain = ReplayOptions::drawing(u64::MAX);
    state
        .execute(&first, 0, first.len(), plain, &mut bridge)
        .unwrap();
    mock.replay(&first).unwrap();
    mock.clear_trace();
    bridge.clear_trace();
    state.reset_stats();
    let before = snapshot(&mock);
    state
        .execute(&first, 0, first.len(), options, &mut bridge)
        .unwrap();
    mock.replay_capture(&first).unwrap();
    check_parity("capture", &first, &state, &bridge, before, &mock);
    assert!(
        bridge
            .trace()
            .iter()
            .any(|entry| matches!(entry, TraceEntry::SetBindGroup { rebuild: true, .. })),
        "the capture recreates a texture. The replay rebuilds its bind group from its epoch, \
         which the mock backend does not model, and its trace still matches once that flag is \
         left out."
    );
}

#[test]
fn load_only_difference_from_the_mock_backend_is_explicit() {
    let mut fixture = Fixture::simple();
    let first = fixture.record(true);
    let mut state = ReplayState::new();
    let mut bridge = TraceBridge::new();
    let mut mock = MockBackend::default();
    mock.trace_enabled(true);
    mock.replay(&first).unwrap();
    let drawing = mock.trace().to_vec();

    state
        .execute(
            &first,
            0,
            first.len(),
            ReplayOptions::load_only(u64::MAX),
            &mut bridge,
        )
        .unwrap();
    let stats = *state.stats();
    assert_eq!(stats.draw_calls, 0);
    assert_eq!(stats.dispatches, 0);
    assert_eq!(stats.skipped_draws, 0);
    let loaded = trace_events(bridge.trace());
    assert!(!loaded.iter().any(|event| is_draw(event.op)));
    assert!(!loaded.iter().any(|event| event.op == Op::Dispatch));
    assert!(drawing.iter().any(|event| is_draw(event.op)));
    assert!(drawing.iter().any(|event| event.op == Op::Dispatch));
    assert!(
        loaded.len() < mock_events(mock.trace()).len(),
        "the load-only trace leaves out the draws and dispatches that the mock backend runs"
    );
}
