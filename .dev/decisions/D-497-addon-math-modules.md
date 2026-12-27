# D-497: The wind, water and particles add-ons run their scene math in their own WebAssembly modules

Status: decided and built. Task: none.

Summary: The wind, water and particles add-ons move their per-frame CPU math into WebAssembly modules that their packages ship. Each module loads in the background when its add-on starts, and the TypeScript form stays as the loading and test fallback. The public APIs, sketches and pictures do not change. Add-on self time falls by 0.006 ms a frame at Low and High on the web.

## Question

The wind, water and particles add-ons work out small per-frame values in TypeScript. Wind samples the analytic air, turns long gusts into forces and builds the solver's uniform values. Water finds the nearest river segment, gives wave heights and turns the camera into the underwater view. Particles advance their emission clock and invert emitter matrices.

Where should this per-frame math run, and how should a page load it?

## Rule

Hard rule 42 puts per-frame work in Rust. D-279 and D-285 put an add-on's Rust work in a WebAssembly module of its own, not in a new public core call. Rule 12 limits an add-on to the engine's public entry points, and D-223 freezes the public API. The choice must keep the same numbers, keep the start download unchanged, and load no module in a page that does not use the add-on.

## Data

Web profiler self time for the add-on packages, in ms a frame. Each figure divides Chrome's self time for the add-on owner by the profiled frames.

| Measure | TypeScript before | WebAssembly after | Run and device |
| --- | --- | --- | --- |
| Add-on self time, Low | 0.013 | 0.007 | 277 and 567 profiled frames; Chrome 156 on macOS |
| Add-on self time, High | 0.020 | 0.014 | 202 and 189 profiled frames; Chrome 156 on macOS |
| Busy frame time, Low | 0.833 | 0.780 | 554 and 304 plain frames in 10 s |
| Busy frame time, High | 1.445 | 1.528 | 155 and 133 plain frames in 10 s |

The GPU on this computer showed 99% use by another process through the runs. Plain frame rates therefore varied between runs, and total busy frame time does not show a saving above that noise. The add-on owner time is the figure for the moved code. The profiled busy totals moved by between -0.05 and +0.08 ms, in both directions, while the add-on share fell by 0.006 ms. The rest of the add-on time belongs to code that this change does not move, such as waterfall updates, the reflection cadence, water texel writes and sound.

The modules that the packages ship, in bytes. Brotli is the count that a page downloads.

| Module | Before, raw / Brotli | After, raw / Brotli | Change, Brotli |
| --- | --- | --- | --- |
| `dist/wind.wasm` | 27,081 / 10,795 | 28,954 / 11,375 | +580 |
| `dist/water.wasm` | none | 24,661 / 9,778 | +9,778 |
| `dist/particles.wasm` | none | 14,785 / 5,834 | +5,834 |

A page with all three add-ons loads 16,192 more bytes after Brotli across their packages. None of those bytes is in the engine's core files or its start budget, whose measured headroom stays at 6,656 bytes.

Phone steady probes, in ms a frame. Each figure is the median of three 15 s sessions for each side.

| Phone measure | TypeScript before | WebAssembly after | Change |
| --- | ---: | ---: | ---: |
| CPU median, Low | 10.500 | 10.375 | -0.125 |
| Update phase median, Low | 1.561 | 1.543 | -0.018 |
| CPU median, High | 17.765 | 14.145 | -3.620 |
| Update phase median, High | 2.051 | 1.983 | -0.068 |

The session ranges are wider than these differences: CPU was 10.33 to 10.77 ms before and 10.26 to 17.01 ms after at Low, and 12.95 to 18.64 ms before and 13.26 to 18.15 ms after at High. The Update phase was 1.44 to 1.58 ms before and 1.42 to 1.82 ms after at Low, and 1.90 to 2.13 ms before and 1.97 to 2.14 ms after at High. The phone shows no saving above session noise. The estimate of 0.2 to 0.5 ms a frame was for the whole add-on share; this change moves about half of it, which scales to about 0.06 to 0.09 ms on the phone.

The five WebGPU pictures and the same five on WebGL2 are identical byte for byte:

| Picture test | WebGPU pixels SHA-256 | WebGL2 pixels SHA-256 |
| --- | --- | --- |
| `demo-creek` | `3e12e38bca5248115e72aa1189aef77d4e3cf54ce61e2b46aeb625f5e6929a7f` | `f4fa68f2f216c05995441c4ab90b0da3b3b9b53ae6d09d7fb1f003772580ca97` |
| `particles` | `7f068ffde84774668f0dcd2f2eda98782a573e47ef31625fd02be77eac0acd9b` | `1793820ae942135dc7a0213ea099bcb250460a84ef791d1147866311f155d23b` |
| `water-shores` | `d55f872301487e1fb7f6eb73ed0a4ca7f3af731a24c5db34da0227e73f23406f` | `48c7990de328eb93bfddb3c015e59a2cf36198bd98bbb4af5f0295002175e347` |
| `water-fall` | `a8ee7b5094f06ecd96032d63c6a0c4d45914f128ff31e44b339f592101c11328` | `ad91fd018a29e90cc03a62f3fefad3f2ed22563051599d93d6d01f68f11b46fd` |
| `wind-cards` | `a0cafd5df299d1a05af4ccc8405ae3ba2d17529c390f0864c83bc6e46e47abe2` | `524c740b8f33833a8b3052f07ab0d80617870be36a476639d3c99a932440604e` |

How the data was produced: each worktree built its production examples with `bunx vite build --config examples/vite.build.config.ts --sourcemap`. `profile-web.ts --conditions low-single,high-single --seconds 10 --profile-seconds 10` opened the Creek demo in Chrome for Testing on this computer's GPU. The before worktree was `origin/main` at 19d4b69e7. The after worktree was the branch `perf/addon-scene-math-rust`. The paired runs are the `final1` Low pair and the `final2` High pair. The plain windows of the two pairs ran at different times, and the machine's shared GPU load caused the uneven frame counts above. `web-sketch-stills.ts --tiers webgpu` and `--tiers webgl2` captured the five pictures on both builds.

Phone: `native-run.ts` ran the 15 s steady probe on a Google Pixel 9 with Android 17.0 through BrowserStack App Automate, three sessions each for the stock `final-34c4e1d92.apk` and a candidate APK built from a scratch worktree at native head 34c4e1d92. Both APKs carry the same native library and signing key. The candidate APK uses that branch's host `assetUrl` helper for the module address. Stock and candidate sessions alternated within each preset. Each cell above is the median of the three sessions' medians.

The parity tests compare the built modules with the TypeScript forms. Wind solver values, particle frame numbers and matrix inverses match bit for bit, including a not-a-number step and a degenerate matrix. Wind sampled velocities match within 1e-8, and water wave heights, river fields and underwater axes match within 1e-12. `cargo test -p null3d-wind-wasm -p null3d-water-wasm -p null3d-particles-wasm` runs 13 tests. `bun --conditions=null3d-source test packages/wind/src packages/water/src packages/particles/src` runs 236 tests, the parity tests among them.

## Look

Both forms draw the same picture. The five WebGPU stills and the five WebGL2 stills match byte for byte, so the look does not decide.

## Decision

Option (b): each add-on's scene math moves into the WebAssembly module that its package ships. The wind module already existed for its job-worker field, so `crates/null3d-wind-wasm` gains synchronous exports over the same arithmetic. Water and particles get crates of their own, `crates/null3d-water-wasm` and `crates/null3d-particles-wasm`. Each module imports nothing, exports raw C-ABI functions, and keeps its fixed buffers for the page's life. That keeps a frame's call free of allocation and of wasm-bindgen glue.

The package's `math-wasm.ts` fetches and compiles its module once in the background when its feature starts. It keeps a typed-array view of the module's buffers and calls the exports directly. Until the module loads, and in a test that reads the source from a file address, the existing TypeScript form gives the numbers. The module then replaces the TypeScript path without changing a public signature. Wind's existing job-worker field exports and request layout stay as they were.

The change meets rule 42. Its measured gain is 0.006 ms a frame on the web, and the phone difference is inside session noise. The cost is the larger add-on modules.

Rejected:

- **A public core hook for add-on scene math.** It would add add-on-shaped calls to the frozen engine surface for one group of consumers, and its code would join every page's start. D-279 and D-285 already chose add-on modules for terrain and splats for these reasons.
- **Leaving the math in TypeScript.** Hard rule 42 asks for frame work in Rust, and the measured add-on self time is 0.013 to 0.020 ms a frame on the web.
- **A job-worker task for each call.** These calls answer synchronous per-frame queries from the sketch thread, such as `sample`, `waveHeight`, `contains` and `underwater.update`. A worker round trip would make them asynchronous and add a message to a scalar result. Wind's many-place `read` keeps its worker task.

## Consequences

- `crates/null3d-wind-wasm`, `crates/null3d-water-wasm` and `crates/null3d-particles-wasm` hold the Rust forms. `tools/build-addon-wasm.ts` builds all three with the release target and `wasm-opt -Oz`, and writes them to the packages' `dist` folders. `bun run build` and each package's `prepack` call it.
- The modules of water, wind, particles and leaves take and give their fractions through lists that they hold. Their calls pass whole numbers only, because the browser makes an object for each fraction that crosses into a module. [D-257](D-257-water-addon.md) gives the water's figures.
  - `packages/engine/src/shared/core-arguments.test.ts` reads the exported calls of every module's crate and refuses a fraction in either direction. Only the two calls that set the sound mixer up and start a sound may take one.
  - `tests/image/water-frame-alloc.spec.ts`, `air-frame-alloc.spec.ts`, `leaves-frame-alloc.spec.ts` and `cloth-frame-alloc.spec.ts` run the add-ons one frame at a time and allow no garbage. The water, wind and particles tests also expect the module's calls by name, since those add-ons run in TypeScript where a module does not load.
  - `setWind` of the engine's particle buffer takes the sketch's `time` object beside a number. The add-on gives the object, because a time given as a number is a fraction in a call, an object in each frame.
  - Two costs stay, both outside the modules. The cloth's request for its solver's next steps is a message to a worker, about 27 bytes a frame over all frames. A read of the wind at one place takes three numbers, so its caller makes an object for each fraction until the browser has built both as one piece.
- `crates/null3d-wave` holds the water's long waves as plain functions. The water module calls it, and anything that floats works out the same surface from it.
- `packages/wind/src/math-wasm.ts`, `packages/water/src/math-wasm.ts` and `packages/particles/src/math-wasm.ts` load the modules and expose the calls over their buffers. Water's river bodies upload their segments once, and particles' `readFollow` and `readEvents` run only when the system has a followed object or sub-emitters.
- Water's river segments live in a fixed 2,048-segment buffer in the module. That storage is append-only for the life of the page: a body's range is not released when its water is destroyed, and `river_reset` is exported only for the module's tests. A river body that does not fit in the remaining room uses the TypeScript form, which gives the same numbers. Wind and particles keep no table that grows with the scene.
- The package manifests and `tools/lib/packages.ts` list the module files and notices. Each tarball of `@null3d/wind`, `@null3d/water` and `@null3d/particles` carries its `dist/*.wasm` file, and the CDN build carries the files beside `lib`. `packages/particles/THIRD-PARTY-NOTICES.txt` and `packages/water/THIRD-PARTY-NOTICES.txt` join the wind one, and [third-party notices](../../docs/getting-started/third-party-notices.md) lists the Rust standard library in all three modules.
- No engine public API, shader, GPU call or draw list changes. The engine's API snapshots and start download stay the same, and the change needs no GPU-time check.
- The only URL difference is the loader address. Web builds resolve `../dist/<addon>.wasm` against the module's own URL. The native branch's packages resolve their modules with the host's `assetUrl` helper; the phone measurement used that form on a scratch worktree at native head 34c4e1d92.
