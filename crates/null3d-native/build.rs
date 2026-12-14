//! Writes the C functions, one for each of the engine's calls, for `src/lib.rs` to include, and the
//! header that declares them, which a test compares with the copy in `include/`.

use std::path::Path;
use std::{env, fs};

/// The text around the functions of the header.
const HEADER: &str = "src/null3d.h.in";

fn main() {
    println!("cargo::rerun-if-changed={HEADER}");
    let out = env::var_os("OUT_DIR").expect("cargo names the output folder");
    let out = Path::new(&out);
    let calls = null3d_bindings::Calls::read();
    let text = fs::read_to_string(HEADER).expect("the header's text is beside this script");
    fs::write(out.join("calls.rs"), calls.native()).expect("the output folder takes the functions");
    fs::write(out.join("null3d.h"), calls.header(&text))
        .expect("the output folder takes the header");
}
