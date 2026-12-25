//! Errors from decoding a draw list and from replaying it.

use null3d_gpu::drawlist::Op;
use std::fmt;

/// A failure reported by the bridge that carries out GPU operations.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BridgeError {
    /// The draw list names a resource id that the session does not hold.
    Missing { what: &'static str, id: u32 },
    /// The bridge refused the command's values.
    Invalid(&'static str),
    /// The host bridge returned a failure status. The session holds its detail.
    Failed(i32),
}

impl fmt::Display for BridgeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Missing { what, id } => write!(f, "the session holds no {what} {id}"),
            Self::Invalid(rule) => f.write_str(rule),
            Self::Failed(status) => write!(f, "the host bridge failed with status {status}"),
        }
    }
}

/// The reason a draw list could not be decoded or replayed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ReplayErrorKind {
    /// A command header has no length or ends past the replay range's end.
    Truncated,
    /// The opcode names no command.
    UnknownOp(u8),
    /// The command's operands do not follow the command's shape.
    Operands {
        expected: &'static str,
        found: usize,
    },
    /// The command needs a scope that is not open.
    Outside { needs: &'static str },
    /// The command cannot run while another scope is open.
    Busy { open: &'static str },
    /// The replayed range ended with a pass still open.
    Unclosed { scope: &'static str },
    /// The range lies outside the words slice or ends before it starts.
    Range {
        start: usize,
        end: usize,
        words: usize,
    },
    /// A bundle has no matching end command.
    MissingEndBundle,
    /// A bundle holds another bundle.
    NestedBundle,
    /// A bundle holds a command that only a render pass can run. A stored bundle replayed by a
    /// later list reports that list's ExecuteBundles word and the stored inner command; the
    /// inner word offset is not exposed.
    BundleCommand(Op),
    /// `ExecuteBundles` names a bundle that was never recorded.
    MissingBundle(u32),
    /// The command belongs to a path other than native WebGPU replay.
    Unsupported(Op),
    /// An engine memory range lies outside the engine's memory.
    Memory {
        address: u32,
        length: u32,
        available: u64,
    },
    /// The bridge refused an operation.
    Bridge(BridgeError),
}

/// A draw-list error with the command's word index and opcode, when known.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReplayError {
    /// Index of the failing command's header word in the replayed words slice. For a failure
    /// inside a stored bundle replayed by another list, this is the ExecuteBundles word in the
    /// current list; the inner word offset is not exposed.
    pub word: usize,
    /// The failing command, when its opcode is known.
    pub op: Option<Op>,
    pub kind: ReplayErrorKind,
}

impl ReplayError {
    pub(crate) fn new(word: usize, op: Option<Op>, kind: ReplayErrorKind) -> Self {
        Self { word, op, kind }
    }
}

impl fmt::Display for ReplayError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let word = self.word;
        match &self.kind {
            ReplayErrorKind::Truncated => write!(f, "draw list is truncated at word {word}"),
            ReplayErrorKind::UnknownOp(op) => {
                write!(f, "unknown draw list command {op} at word {word}")
            }
            ReplayErrorKind::Operands { expected, found } => match self.op {
                Some(op) => write!(
                    f,
                    "command {op:?} at word {word} takes {expected}, found {found}"
                ),
                None => write!(f, "command at word {word} takes {expected}, found {found}"),
            },
            ReplayErrorKind::Outside { needs } => match self.op {
                Some(op) => write!(f, "command {op:?} at word {word} is outside {needs}"),
                None => write!(f, "command at word {word} is outside {needs}"),
            },
            ReplayErrorKind::Busy { open } => match self.op {
                Some(op) => write!(
                    f,
                    "command {op:?} at word {word} cannot run while {open} is open"
                ),
                None => write!(f, "command at word {word} cannot run while {open} is open"),
            },
            ReplayErrorKind::Unclosed { scope } => {
                write!(f, "the replay ended at word {word} with {scope} open")
            }
            ReplayErrorKind::Range { start, end, words } => {
                write!(
                    f,
                    "replay range {start}..{end} lies outside a words slice of length {words}"
                )
            }
            ReplayErrorKind::MissingEndBundle => {
                write!(f, "the bundle at word {word} has no end")
            }
            ReplayErrorKind::NestedBundle => {
                write!(f, "the bundle at word {word} holds another bundle")
            }
            ReplayErrorKind::BundleCommand(op) => {
                write!(f, "the bundle at word {word} holds {op:?}")
            }
            ReplayErrorKind::MissingBundle(id) => {
                write!(
                    f,
                    "draw list names bundle {id}, which does not exist, at word {word}"
                )
            }
            ReplayErrorKind::Unsupported(op) => {
                write!(
                    f,
                    "{op:?} is not supported on native WebGPU replay at word {word}"
                )
            }
            ReplayErrorKind::Memory {
                address,
                length,
                available,
            } => write!(
                f,
                "engine memory range {address} plus {length} bytes lies past the {available}-byte memory at word {word}"
            ),
            ReplayErrorKind::Bridge(error) => match self.op {
                Some(op) => write!(f, "the bridge refused {op:?} at word {word}: {error}"),
                None => write!(
                    f,
                    "the bridge refused the end of replay at word {word}: {error}"
                ),
            },
        }
    }
}

impl std::error::Error for ReplayError {}
