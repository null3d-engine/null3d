//! The WebAssembly entry point: an export for each of the engine's calls (`null3d-engine`), with the
//! call's name in JavaScript. `build.rs` writes them from the calls' Rust signatures.

#![allow(
    clippy::too_many_arguments,
    reason = "each export has the arguments of its call"
)]

use wasm_bindgen::prelude::*;

include!(concat!(env!("OUT_DIR"), "/calls.rs"));
