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
    // A program that links the library looks for it by this name. Without it, the program would keep
    // the path that the library had on the computer that built it.
    let system = env::var("CARGO_CFG_TARGET_OS").expect("cargo names the target's system");
    if matches!(system.as_str(), "android" | "linux") {
        println!("cargo:rustc-cdylib-link-arg=-Wl,-soname,libnull3d_native.so");
    }
}
