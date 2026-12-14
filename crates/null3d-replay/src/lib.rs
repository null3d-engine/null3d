//! Native replay of the engine's WebGPU draw lists.
//!
//! The renderer records each frame's GPU commands as 32-bit words in engine memory. This crate
//! decodes those words, validates their command shapes and scopes, and owns the replay state that
//! does not depend on GPU objects: bundles, skip flags, bind-group texture epochs and counters. It
//! calls [`ReplayBridge`] for each GPU operation; the native host implements that trait over the
//! Dawn bridge, and tests use [`trace::TraceBridge`].

pub mod bridge;
pub mod c_api;
pub mod decode;
pub mod error;
pub mod state;
pub mod trace;

pub use bridge::{RenderPipelineBinding, ReplayBridge};
pub use decode::{Decoder, Instruction, command_at, decode, decode_range, validate_operands};
pub use error::{BridgeError, ReplayError, ReplayErrorKind};
pub use null3d_gpu::drawlist::Op;
pub use state::{ReplayOptions, ReplayState, ReplayStats};
pub use trace::{PipelineSlot, TraceBridge, TraceEntry};
