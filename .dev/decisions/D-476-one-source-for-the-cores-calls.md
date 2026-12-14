# D-476: One source for the core's calls, and a native heap that keeps 32-bit addresses

Status: decided. Built: the shared engine crate, both bindings, the C header, the native heap and the Android link. Pending: the JavaScript binding over the C header. Task: A1 of the [native port plan](../native-port.md).

Summary: The Rust signatures of the engine's 322 calls are the one source of the WebAssembly exports and of the C interface `null3d.h`. A native library keeps the core's memory in one reserved range of 4 GiB, which starts at a multiple of 4 GiB, so each address stays a 32-bit place in it.

## Question

TypeScript drives the core through 322 functions. Native apps need the same functions in C. What is the one source of both, and how does a 64-bit process keep the 32-bit addresses that the functions give?

## Rule

- A call, a type or a name that changes in one binding changes in the other in the same build, or the build fails.
- The web build keeps its speed, and its size within the size check's limits.
- Nobody writes a second list of the calls by hand.
- Each address that a call gives means the same thing to TypeScript on both platforms.

## Data

The calls: 322 functions, counted by the generator in the engine's source, and by `WebAssembly.Module.exports` in both built cores. Their 587 arguments are 466 `u32`, 60 `bool`, 28 `f32`, 21 `f64`, 3 `i32`, 7 texts and 2 float arrays. Three give text, and 42 give an address. No call has a build condition of its own.

| Measure | Before | With the shared crate and the native heap |
| --- | --- | --- |
| Threaded core, raw bytes | 2,088,359 | 2,089,228 |
| Threaded core after Brotli | 623.6 KB | 623.5 KB |
| Single-threaded core, raw bytes | 2,079,501 | 2,080,371 |
| Single-threaded core after Brotli | 622.2 KB | 622.1 KB |
| Instructions in the threaded core | 848,986 | 849,070 |
| Instructions in the single-threaded core | 847,959 | 848,043 |

How the data was produced: `bun tools/build-wasm.ts --sizes-only` at efe05b351 and at this record's commit, on an Apple silicon Mac. `wasm-dis` listed each core's instructions, and a script counted them.

## Look

The pictures do not change: the same core records the same draw lists.

## Decision

**The source is the Rust code.** Each public function at the top of `crates/null3d-engine/src/lib.rs` is one call. `null3d-bindings` reads the file with `syn`, the parser that wasm-bindgen's own macros use. The build scripts of both bindings run it:

- `null3d-wasm` gets one `#[wasm_bindgen]` export for each call.
- `null3d-native` gets one `extern "C"` function for each call, and the header `null3d.h` with the calls' comments. The header also lists every name in a macro, so a C++ binding makes its table of functions from the header alone.

The build stops, with the call's name, at a type that a binding cannot carry. It also stops at a build condition on one call. It stops at a public function in a module or a macro, at a public module in another file, and at a public re-export. Each of these would get no export. The generator names the support modules that the bindings use (`constants`, `heap`, `host`), and each carries `#[doc(hidden)]`. Any other public module in another file, hidden or not, stops the build.

Rejected sources:

- **A list in a file of its own, such as TOML.** It repeats 322 signatures that the compiler already checks, and each new call then changes two files.
- **wasm-bindgen's TypeScript declarations.** They call every number `number`, so a C header could not tell `u32` from `f32`.
- **cbindgen.** It makes a header from `extern "C"` functions, which somebody must first write by hand.

**The engine sits in a crate of its own.** The logic was in the WebAssembly crate, which a native library cannot use. Both bindings now only wrap `null3d-engine`. The clock, the request for job workers and the console go through its `host` module. The web build calls the browser's functions there directly, as before.

**The native heap is one range of 4 GiB that starts at a multiple of 4 GiB.** The low 32 bits of a pointer into it are then the byte's place in the range. The code that makes an address is the same on both platforms. The range takes address space at the start, and memory only as the heap grows. The base never moves. The same allocator fills the range, with the same reserve, the same declared maximum and the same E1109.

Rejected: an address table, which costs a lookup in every hot setter, and 64-bit addresses, which would change every call, every draw list and the TypeScript that reads them.

State that TypeScript reads in place must lie inside the range. A native library's static data does not, so that state goes on the heap there (`placed.rs`). Each address passes one function, which stops a native build where the values lie outside the range.

**32-bit Android is out.** A 32-bit process has at most 4 GiB of addresses for everything, so it cannot reserve this range. `armeabi-v7a` would need a smaller range and a subtraction at each address. The native heap refuses to compile there. The recommendation is to ship `arm64-v8a` and `x86_64` alone.

## Consequences

- A new call needs one public function in `crates/null3d-engine/src/lib.rs`. The exports follow at the next build. `NULL3D_UPDATE_GENERATED=1 cargo test -p null3d-native` writes the header again, and the same test fails while the header is old.
- Git keeps the header, for the reason in [D-105](D-105-generated-files-out-of-git.md).
- A native program starts the job workers' threads itself. It ends their loops with `null3d_stop_job_workers`, because `Atomics.notify` reaches no native thread.
- A native library takes sines, powers and logarithms from the system, so the last digits of a result can differ from the web build's.
- `bun run test:native` records what the WebAssembly core does in six sketches and in scripts that use each call. It makes the same calls on the native library and compares every result, error, draw list and byte that TypeScript reads. It fails when no recording has a call work, when the header and the library list different functions, or when either core has a call that the other lacks. A call works only when it runs and leaves the thread's last error clear, since a stale error stays after a success. Each recording carries the web core's build kind, sources stamp and file hash. The test refuses a web core from other sources, prints both sides' build facts, and checks that each side reports the build kind it came from.
- That comparison is exact, because its library is built with `web-math`, a feature that takes the mathematics of the web build. Nobody ships that library. A shipped library takes the system's mathematics instead. Measured on macOS and arm64 Android, a shipped library differs from the web core in uploaded float bytes in three or four sketches, where a result ends in another last digit. No returned number differed in those recordings. The comparison declares no exception for these and does not measure a shipped library.
- A panic ends a native process, where a page only loses its engine.
