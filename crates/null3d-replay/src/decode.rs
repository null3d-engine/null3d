//! Decoding and operand validation for draw-list words.

use crate::error::{ReplayError, ReplayErrorKind};
use null3d_gpu::drawlist::Op;

/// One validated draw-list command and the operands that follow its header word.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Instruction<'a> {
    pub op: Op,
    /// The command's operand words, without the header.
    pub operands: &'a [u32],
    /// Index of the command's header word in the decoded slice.
    pub word: usize,
}

impl Instruction<'_> {
    /// The total words the command occupies, including its header.
    pub fn length(&self) -> usize {
        self.operands.len() + 1
    }

    /// Index of the word that follows the command.
    pub fn next_word(&self) -> usize {
        self.word + self.length()
    }

    /// The operand at `index`, read as a little-endian 32-bit float.
    pub fn f32_at(&self, index: usize) -> f32 {
        f32::from_bits(self.operands[index])
    }
}

/// The operands of a command whose length is fixed, or a description of the length it needs.
fn exact(operands: &[u32], count: usize, expected: &'static str) -> Result<(), &'static str> {
    if operands.len() == count {
        Ok(())
    } else {
        Err(expected)
    }
}

/// Checks that `operands` follows the shape of `op`.
pub fn validate_operands(op: Op, operands: &[u32]) -> Result<(), &'static str> {
    match op {
        Op::CreateBuffer => exact(operands, 3, "3 operands"),
        Op::WriteBuffer => exact(operands, 4, "4 operands"),
        Op::DestroyBuffer => exact(operands, 1, "1 operand"),
        Op::CreateTexture => exact(operands, 9, "9 operands"),
        Op::DestroyTexture => exact(operands, 1, "1 operand"),
        Op::ResizeCanvas => exact(operands, 2, "2 operands"),
        Op::CreateRenderPipeline => exact(operands, 10, "10 operands"),
        Op::CreateComputePipeline => exact(operands, 3, "3 operands"),
        Op::CreateBindGroup => {
            let Some(count) = operands.get(2).copied() else {
                return Err("3 + 5 * entry count operands");
            };
            let expected = usize::try_from(count)
                .ok()
                .and_then(|count| count.checked_mul(5))
                .and_then(|entries| entries.checked_add(3));
            if expected == Some(operands.len()) {
                Ok(())
            } else {
                Err("3 + 5 * entry count operands")
            }
        }
        Op::ClearBuffer => exact(operands, 3, "3 operands"),
        Op::WriteTexture => exact(operands, 10, "10 operands"),
        Op::CreateSampler => exact(operands, 11, "11 operands"),
        Op::CreateTextureView => exact(operands, 4, "4 operands"),
        Op::UploadImage => exact(operands, 11, "11 operands"),
        Op::GenerateMipmaps => exact(operands, 2, "2 operands"),
        Op::BeginRenderPass => {
            if (9..=12).contains(&operands.len()) {
                Ok(())
            } else {
                Err("9 to 12 operands")
            }
        }
        Op::SetPipeline => exact(operands, 1, "1 operand"),
        Op::SetBindGroup => {
            let Some(count) = operands.get(2).copied() else {
                return Err("3 + offset count operands");
            };
            let expected = usize::try_from(count)
                .ok()
                .and_then(|count| count.checked_add(3));
            if expected == Some(operands.len()) {
                Ok(())
            } else {
                Err("3 + offset count operands")
            }
        }
        Op::SetVertexBuffer => exact(operands, 4, "4 operands"),
        Op::SetIndexBuffer => exact(operands, 4, "4 operands"),
        Op::Draw => exact(operands, 4, "4 operands"),
        Op::DrawIndexed => exact(operands, 5, "5 operands"),
        Op::DrawIndexedIndirect => exact(operands, 2, "2 operands"),
        Op::ExecuteBundles => {
            let Some(count) = operands.first().copied() else {
                return Err("1 + bundle count operands");
            };
            let expected = usize::try_from(count)
                .ok()
                .and_then(|count| count.checked_add(1));
            if expected == Some(operands.len()) {
                Ok(())
            } else {
                Err("1 + bundle count operands")
            }
        }
        Op::EndRenderPass => exact(operands, 0, "no operands"),
        Op::MultiDrawIndexed => exact(operands, 4, "4 operands"),
        Op::SetViewport => exact(operands, 6, "6 operands"),
        Op::SetScissor => exact(operands, 4, "4 operands"),
        Op::BeginBundle => exact(operands, 4, "4 operands"),
        Op::EndBundle => exact(operands, 0, "no operands"),
        Op::BeginComputePass => {
            if operands.len() <= 2 {
                Ok(())
            } else {
                Err("0 to 2 operands")
            }
        }
        Op::SetComputePipeline => exact(operands, 1, "1 operand"),
        Op::Dispatch => exact(operands, 3, "3 operands"),
        Op::EndComputePass => exact(operands, 0, "no operands"),
        Op::CopyBufferToBuffer => exact(operands, 5, "5 operands"),
        Op::CopyTextureToTexture => exact(operands, 13, "13 operands"),
        Op::CopyTextureToBuffer => exact(operands, 11, "11 operands"),
        Op::ReleaseImage => exact(operands, 1, "1 operand"),
        Op::DestroyPipeline => exact(operands, 1, "1 operand"),
        Op::ReadBuffer => exact(operands, 5, "5 operands"),
        Op::GenerateTexture => exact(operands, 2, "2 operands"),
        Op::SkyMapStep => exact(operands, 31, "31 operands"),
        Op::ProbeFilter => exact(operands, 10, "10 operands"),
        Op::CreateBindView => exact(operands, 4, "4 operands"),
        Op::ClearTexture => exact(operands, 3, "3 operands"),
        Op::CopyIntoImage => exact(operands, 6, "6 operands"),
        Op::Submit => exact(operands, 0, "no operands"),
    }
}

/// Decodes and validates the command at `word`, which must end by `end`.
pub fn command_at(words: &[u32], word: usize, end: usize) -> Result<Instruction<'_>, ReplayError> {
    if word >= end || end > words.len() {
        return Err(ReplayError::new(word, None, ReplayErrorKind::Truncated));
    }
    let header = words[word];
    let length = (header >> 8) as usize;
    let code = (header & 0xff) as u8;
    let op = Op::from_u8(code);
    let fits = length != 0 && word.checked_add(length).is_some_and(|next| next <= end);
    if !fits {
        return Err(ReplayError::new(word, op, ReplayErrorKind::Truncated));
    }
    let Some(op) = op else {
        return Err(ReplayError::new(
            word,
            None,
            ReplayErrorKind::UnknownOp(code),
        ));
    };
    let operands = &words[word + 1..word + length];
    validate_operands(op, operands).map_err(|expected| {
        ReplayError::new(
            word,
            Some(op),
            ReplayErrorKind::Operands {
                expected,
                found: operands.len(),
            },
        )
    })?;
    Ok(Instruction { op, operands, word })
}

/// Walks the commands in a words slice or range.
#[derive(Clone, Debug)]
pub struct Decoder<'a> {
    words: &'a [u32],
    at: usize,
    end: usize,
}

impl<'a> Decoder<'a> {
    /// The current word index.
    pub fn word(&self) -> usize {
        self.at
    }
}

impl<'a> Iterator for Decoder<'a> {
    type Item = Result<Instruction<'a>, ReplayError>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.at >= self.end {
            return None;
        }
        match command_at(self.words, self.at, self.end) {
            Ok(instruction) => {
                self.at = instruction.next_word();
                Some(Ok(instruction))
            }
            Err(error) => {
                self.at = self.end;
                Some(Err(error))
            }
        }
    }
}

/// Decodes the commands of `words`.
pub fn decode(words: &[u32]) -> Decoder<'_> {
    Decoder {
        words,
        at: 0,
        end: words.len(),
    }
}

/// Decodes the commands in `start..end`.
pub fn decode_range(words: &[u32], start: usize, end: usize) -> Result<Decoder<'_>, ReplayError> {
    if start > end || end > words.len() {
        return Err(ReplayError::new(
            start,
            None,
            ReplayErrorKind::Range {
                start,
                end,
                words: words.len(),
            },
        ));
    }
    Ok(Decoder {
        words,
        at: start,
        end,
    })
}
