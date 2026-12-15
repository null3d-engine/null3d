use null3d_gpu::drawlist::{
    Op, compare, filter, format, index_format, pass_flags, resource_kind, view,
};
use null3d_replay::{ReplayErrorKind, command_at, decode, decode_range, validate_operands};

fn words(commands: &[(Op, &[u32])]) -> Vec<u32> {
    let mut out = Vec::new();
    for &(op, operands) in commands {
        out.push(op as u32 | (((operands.len() + 1) as u32) << 8));
        out.extend_from_slice(operands);
    }
    out
}

fn valid_operands(op: Op) -> Vec<u32> {
    match op {
        Op::CreateBuffer => vec![1, 16, 0x20],
        Op::WriteBuffer => vec![1, 0, 0, 8],
        Op::DestroyBuffer => vec![1],
        Op::CreateTexture => vec![1, 4, 4, 1, format::RGBA8_UNORM, 0x17, 1, 1, view::D2],
        Op::DestroyTexture => vec![1],
        Op::ResizeCanvas => vec![64, 64],
        Op::CreateRenderPipeline => vec![1, 1, 0, format::RGBA8_UNORM, format::NONE, 1, 0, 0, 0, 0],
        Op::CreateComputePipeline => vec![1, 16, 0],
        Op::CreateBindGroup => vec![1, 0, 1, 0, resource_kind::BUFFER, 2, 0, 0],
        Op::ClearBuffer => vec![1, 0, 8],
        Op::WriteTexture => vec![1, 0, 0, 0, 0, 4, 4, 1, 0x100, 64],
        Op::CreateSampler => vec![
            1,
            0,
            0,
            0,
            filter::LINEAR,
            filter::LINEAR,
            filter::LINEAR,
            0,
            0x3f80_0000,
            compare::NONE,
            1,
        ],
        Op::CreateTextureView => vec![10, 1, 0, 0],
        Op::UploadImage => vec![1, 0, 0, 0, 0, 4, 4, 7, 0, 0, 0],
        Op::GenerateMipmaps => vec![1, 0],
        Op::BeginRenderPass => vec![
            0,
            null3d_gpu::drawlist::NO_TARGET,
            null3d_gpu::drawlist::NO_TARGET,
            0,
            0,
            0,
            0,
            0,
            pass_flags::CLEAR_COLOR,
        ],
        Op::SetPipeline => vec![1],
        Op::SetBindGroup => vec![0, 1, 1, 256],
        Op::SetVertexBuffer => vec![0, 1, 0, 0],
        Op::SetIndexBuffer => vec![1, index_format::UINT32, 0, 0],
        Op::Draw => vec![3, 1, 0, 0],
        Op::DrawIndexed => vec![3, 1, 0, 0, 0],
        Op::DrawIndexedIndirect => vec![1, 0],
        Op::ExecuteBundles => vec![1, 5],
        Op::EndRenderPass => vec![],
        Op::MultiDrawIndexed => vec![1, 0x100, 0x200, 0x300],
        Op::SetViewport => vec![0, 0, 64, 64, 0, 0x3f80_0000],
        Op::SetScissor => vec![0, 0, 64, 64],
        Op::BeginBundle => vec![5, format::RGBA8_UNORM, format::NONE, 1],
        Op::EndBundle => vec![],
        Op::BeginComputePass => vec![10, 20],
        Op::SetComputePipeline => vec![1],
        Op::Dispatch => vec![2, 3, 4],
        Op::EndComputePass => vec![],
        Op::CopyBufferToBuffer => vec![1, 0, 2, 0, 8],
        Op::CopyTextureToTexture => vec![1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 4, 4, 1],
        Op::CopyTextureToBuffer => vec![1, 0, 0, 0, 0, 2, 0, 256, 4, 4, 4],
        Op::ReleaseImage => vec![7],
        Op::DestroyPipeline => vec![1],
        Op::ReadBuffer => vec![1, 0, 16, 0x100, 5],
        Op::GenerateTexture => vec![1, 7],
        Op::SkyMapStep => vec![0; 31],
        Op::ProbeFilter => vec![1, 2, 0, 7, 3, 4, 5, 6, 7, 8],
        Op::CreateBindView => vec![10, 1, 0, 1],
        Op::ClearTexture => vec![1, 0, 1],
        Op::CopyIntoImage => vec![1, 0, 2, 0, 4, 1],
        Op::Submit => vec![],
    }
}

#[test]
fn every_opcode_decodes_with_its_recorded_shape() {
    let commands: Vec<(Op, Vec<u32>)> =
        Op::ALL.iter().map(|&op| (op, valid_operands(op))).collect();
    let pairs: Vec<(Op, &[u32])> = commands
        .iter()
        .map(|(op, operands)| (*op, operands.as_slice()))
        .collect();
    let list = words(&pairs);
    let decoded: Vec<Op> = decode(&list).map(|command| command.unwrap().op).collect();
    assert_eq!(decoded, Op::ALL);
    for op in Op::ALL {
        assert_eq!(validate_operands(op, &valid_operands(op)), Ok(()), "{op:?}");
    }
}

#[test]
fn float_operands_read_from_their_bit_patterns() {
    let operands = [0u32, 0x3f80_0000, 0xbf00_0000];
    let list = words(&[(Op::SetViewport, &[0, 0, 64, 64, operands[0], operands[1]])]);
    let command = command_at(&list, 0, list.len()).unwrap();
    assert_eq!(command.f32_at(4), 0.0);
    assert_eq!(command.f32_at(5), 1.0);
    let negative = words(&[(Op::SetViewport, &[0, 0, 64, 64, 0, operands[2]])]);
    let command = command_at(&negative, 0, negative.len()).unwrap();
    assert_eq!(command.f32_at(5), -0.5);
}

#[test]
fn truncated_headers_and_commands_are_reported_with_their_word() {
    let zero_length = vec![0u32];
    let error = command_at(&zero_length, 0, 1).unwrap_err();
    assert_eq!(error.word, 0);
    assert_eq!(error.kind, ReplayErrorKind::Truncated);

    let mut list = words(&[(Op::CreateBuffer, &[1, 16, 0x20])]);
    let start = list.len();
    list.push(Op::Draw as u32 | (5 << 8));
    list.extend_from_slice(&[1, 2, 3]);
    let commands: Vec<_> = decode(&list).collect();
    assert!(commands[0].is_ok());
    let error = commands[1].as_ref().unwrap_err();
    assert_eq!(error.word, start);
    assert_eq!(error.op, Some(Op::Draw));
    assert_eq!(error.kind, ReplayErrorKind::Truncated);
}

#[test]
fn unknown_opcodes_are_rejected() {
    let list = vec![99u32 | (1 << 8)];
    let error = command_at(&list, 0, 1).unwrap_err();
    assert_eq!(error.word, 0);
    assert_eq!(error.op, None);
    assert_eq!(error.kind, ReplayErrorKind::UnknownOp(99));
}

#[test]
fn wrong_operand_counts_name_the_shape_and_the_word() {
    let list = words(&[(Op::CreateBuffer, &[1, 16])]);
    let error = decode(&list).next().unwrap().unwrap_err();
    assert_eq!(error.word, 0);
    assert_eq!(error.op, Some(Op::CreateBuffer));
    assert_eq!(
        error.kind,
        ReplayErrorKind::Operands {
            expected: "3 operands",
            found: 2,
        }
    );

    let list = words(&[(Op::CreateBuffer, &[1, 16, 0x20]), (Op::Draw, &[1, 2, 3])]);
    let error = decode(&list).nth(1).unwrap().unwrap_err();
    assert_eq!(error.word, 4);
    assert_eq!(error.op, Some(Op::Draw));
    assert_eq!(
        error.kind,
        ReplayErrorKind::Operands {
            expected: "4 operands",
            found: 3,
        }
    );
}

#[test]
fn variable_length_commands_check_their_counts() {
    let bind_group = words(&[(Op::CreateBindGroup, &[1, 0, 1, 0, 0, 1, 0])]);
    let error = decode(&bind_group).next().unwrap().unwrap_err();
    assert_eq!(error.op, Some(Op::CreateBindGroup));
    assert!(matches!(error.kind, ReplayErrorKind::Operands { .. }));

    let overflow = words(&[(Op::CreateBindGroup, &[1, 0, u32::MAX, 0, 0, 1, 0, 0])]);
    let error = decode(&overflow).next().unwrap().unwrap_err();
    assert_eq!(error.op, Some(Op::CreateBindGroup));
    assert!(matches!(error.kind, ReplayErrorKind::Operands { .. }));

    let set_group = words(&[(Op::SetBindGroup, &[0, 1, 2, 256])]);
    let error = decode(&set_group).next().unwrap().unwrap_err();
    assert_eq!(error.op, Some(Op::SetBindGroup));
    assert!(matches!(error.kind, ReplayErrorKind::Operands { .. }));

    let bundles = words(&[(Op::ExecuteBundles, &[2, 5])]);
    let error = decode(&bundles).next().unwrap().unwrap_err();
    assert_eq!(error.op, Some(Op::ExecuteBundles));
    assert!(matches!(error.kind, ReplayErrorKind::Operands { .. }));

    let short_pass = words(&[(Op::BeginRenderPass, &[0; 8])]);
    let error = decode(&short_pass).next().unwrap().unwrap_err();
    assert_eq!(error.op, Some(Op::BeginRenderPass));
    assert!(matches!(error.kind, ReplayErrorKind::Operands { .. }));

    let long_pass = words(&[(Op::BeginRenderPass, &[0; 13])]);
    assert!(decode(&long_pass).next().unwrap().is_err());

    let long_compute = words(&[(Op::BeginComputePass, &[1, 2, 3])]);
    assert!(decode(&long_compute).next().unwrap().is_err());

    let short_sky = words(&[(Op::SkyMapStep, &[0; 30])]);
    let error = decode(&short_sky).next().unwrap().unwrap_err();
    assert_eq!(error.op, Some(Op::SkyMapStep));
    assert!(matches!(error.kind, ReplayErrorKind::Operands { .. }));
}

#[test]
fn command_ranges_are_checked_and_decoded() {
    let first = vec![1, 16, 0x20];
    let second = vec![3, 1, 0, 0];
    let list = words(&[
        (Op::CreateBuffer, &first),
        (Op::Draw, &second),
        (Op::Submit, &[]),
    ]);
    let range: Vec<Op> = decode_range(&list, 4, list.len())
        .unwrap()
        .map(|command| command.unwrap().op)
        .collect();
    assert_eq!(range, [Op::Draw, Op::Submit]);

    let error = decode_range(&list, 6, 5).unwrap_err();
    assert_eq!(
        error.kind,
        ReplayErrorKind::Range {
            start: 6,
            end: 5,
            words: list.len()
        }
    );
    let error = decode_range(&list, 0, list.len() + 1).unwrap_err();
    assert!(matches!(error.kind, ReplayErrorKind::Range { .. }));

    let error = command_at(&list, list.len(), list.len()).unwrap_err();
    assert_eq!(error.kind, ReplayErrorKind::Truncated);
}
