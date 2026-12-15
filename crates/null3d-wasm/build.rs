//! Writes the WebAssembly exports, one for each of the engine's calls, for `src/exports.rs` to include.

use std::path::Path;
use std::{env, fs};

fn main() {
    let out = env::var_os("OUT_DIR").expect("cargo names the output folder");
    fs::write(
        Path::new(&out).join("calls.rs"),
        null3d_bindings::Calls::read().web(),
    )
    .expect("the output folder takes the exports");
}
