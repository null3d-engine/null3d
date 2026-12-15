# H2 native port: measurement report

Date: 2026-12-02. Scope: the replay, descriptor binding and scene benchmarks in `bench/native-h2/`, plus the Dawn binding spikes on iOS and Android and the device runs. The branch is `hiddentao/h2-native-spike`; PR #697 holds the benchmarks and the spikes.

## Bottom line

A Creek-like scene is doable on a native host. The engine's architecture transfers: the Rust core is already native-capable, the TypeScript scene layer is a thin write path, and the draw-list replay is a command stream that suits a native WebGPU implementation. The measurements put the JavaScript parts at a small cost and locate the real expense at the native boundary, where batching, a pass cache and render bundles cut it enough to fit both budgets on the target devices.

The strongest single result is the iPhone 17, interpreted, with the object binding: 1.462 ms for the replay plus 1,455 descriptor calls. Its 1,000-object scene stress is 2.374 ms, so the pair is 3.84 ms; at Creek's object count the scene is lower, but the 4 ms budget is tight and needs a Creek-sized device scene. The Android S24+ with its compiler and the optimized bundling path records a frame in 0.65 to 1.78 ms, and the whole frame estimate is 1.3 to 2.5 ms inside the 8 ms budget.

The caveats are real. A captured desktop Creek frame shows the synthetic workload understates instancing by about ten times and render passes by about seven, so the figures bound a low-instance variant rather than a settled Creek frame. The scene figures are TypeScript plus a JavaScript core stub, not the Rust core. The real binding runs a recorded trace, not the engine's live recorder. GPU and presentation time are outside the figures. The final screen image from the display pass is unresolved. The zero-copy core memory bridge is proven on the iPhone simulator, the Android emulator and the iPad 2018 running interpreted on the device; the S24+ repeat is pending. iOS has no `SharedArrayBuffer`, so the core must stay single-threaded there.

## What was measured

Three layers, each isolating a cost:

1. **Replay.** The engine's real `WebGPUBackend.replay` over a synthesized 1,425-command, 614-draw frame against a mock GPU. It measures the JavaScript replay and a number-only native call.
2. **Descriptor binding.** The same replay with one host call per mock GPU method, carrying the real WebGPU arguments. Two shapes: `nativeObjects` reads the descriptor fields from JavaScript objects; `nativePacked` packs the fields into one `Uint32Array` that the host decodes.
3. **Scene.** The engine's real `SketchRunner.step` over the real `Scene` API, with a JavaScript stand-in for the native core, in three modes: TypeScript with no core compute, a faithful JavaScript core surrogate, and the update plus a copied draw list.

The synthetic workload is a low-instance variant. A separate capture of one real Creek steady frame recorded every WebGPU call in desktop Chrome: 1,620 calls and 420 draws on the direct path, or 2,415 calls and 1,009 indirect draws, with 16,536 instance rows, 34 render passes and 5.3 million triangles. The synthetic frame has 606 rows, five passes and 7,261 triangles. The capture is in `notes/h2-creek-capture.md`.

Two real-binding spikes then connect the replay to a real GPU: Dawn on Metal for iOS and Dawn on Vulkan for Android. They draw a triangle from JavaScriptCore, then record and submit the steady frame from a packed trace with handle ids, real shaders and the real resources, and read the result back through JavaScriptCore.

## Device matrix: descriptor binding

Median and p95 in milliseconds per frame, with the final bundle `798e3d93`. Every mode reports 1,425 commands, 614 draws, zero skipped draws and 1,455 calls.

| Device | Runtime | Replay | Number-only | Object | Packed |
| --- | --- | ---: | ---: | ---: | ---: |
| iPhone 17 | JSC, no JIT | 0.479 | 0.984 | 1.462 | 3.467 |
| iPad Pro 11-inch 2018 | JSC, no JIT | 1.063 | 3.016 | 5.051 | 8.174 |
| Galaxy S24+ | JSC, no JIT | 1.066 | 2.192 | 6.404 | 14.786 |
| Galaxy S24+ | JSC, JIT | 0.536 | 1.289 | 4.886 | 5.376 |
| Pixel 9 | JSC, no JIT | 1.157 | 2.394 | 6.881 | 16.541 |
| Android emulator | JSC, no JIT | 0.590 | 1.088 | 2.984 | 6.755 |
| Android emulator | JSC, JIT | 0.319 | 0.520 | 2.216 | 3.603 |
| iPhone 17 simulator | JSC, host JIT | 0.021 | 0.445 | 0.463 | 0.456 |

The object shape is the candidate on every device without a compiler. The packed shape pays a JavaScript packing loop on every call, and an interpreter makes that expensive: on the S24+ it is 14.8 ms against 6.4 for the object shape; on the Pixel 9, 16.5 against 6.9. With a compiler the two shapes converge, and their order is within the run-to-run spread.

The iPhone 17 is the target device and the object binding is 1.462 ms there. The number-only call is 0.984 ms, so reading the descriptor fields adds about 0.48 ms. The packed shape fits at the median (3.467) but not at p95 (4.657).

The iPad 2018 and Pixel 9 without a compiler exceed the 4 ms and 8 ms budgets respectively with the object binding alone, before the scene. They are older or slower devices than the iPhone 17 and S24+ targets.

## Replay on phones

The original four-phone matrix, no JIT: iPhone 17 replay 0.498 ms and with 1,455 number-only calls 1.001; iPad Pro 13 2025 0.451 and 0.950; Galaxy S24 1.147 and 2.217; Pixel 9 1.177 and 2.362. The Android phones with the JIT: S24 0.295 and 1.195; Pixel 0.573 and 1.391. The number-only call is a lower bound, not a binding; the descriptor shapes measure the real argument surface.

## Scene update

At 1,000 moved objects on Node 22, the TypeScript path costs 0.184 ms with the V8 JIT and 1.675 ms without. The per-object slope is 68 ns with the JIT and 781 ns without; the fixed cost is 0.12 and 0.84 ms. A steady frame makes 20 calls into the core, and the count does not grow with the object count.

On the devices, at the same 1,000-object stress count: S24+ 2.639 ms with the JIT and 9.568 without; Android emulator 1.136 and 4.463; iPhone simulator 0.142; iPhone 17 2.374 (faithful 3.058, replay 3.074); iPad 2018 5.521, interpreted.

Creek has 67 objects, 41 batches and about 5,990 instance rows, and its steady frame moves only the camera and writes uniforms. At Creek's object counts the moving variant is about 0.12 to 0.17 ms with the JIT and 0.87 to 1.25 ms without, from the Node and emulator slopes. That is an estimate, not a measured Creek frame, and the figures are TypeScript plus the stub.

## Real binding: Dawn on Metal and Vulkan

The iOS spike links a pinned Dawn build with the Metal backend and creates a `CAMetalLayer` surface. The Android spike links the same Dawn release with Vulkan and uses an `ANativeWindow` surface. Both draw a triangle from a JavaScriptCore callback, which proves the platform, build, surface and callback path.

The steady frame then records and submits for real. On the iOS simulator: 1,455 calls, 614 draws, five render passes, 162 bind groups, all uploads and zero validation errors. The native decode is 0.028 ms; recording costs 0.6 to 0.7 ms and the submit 0.24 to 0.28 ms. Setup compilation and creation costs about 0.75 s once, dominated by shader and pipeline creation.

On the iPad 2018, interpreted: decode 0.068 ms, record 1.920 ms and submit 0.551 ms, with the same command counts and zero validation errors.

On the S24+ with real Vulkan (Samsung Xclipse 940, RDNA 3), the baseline record is 5.7 to 9.2 ms and moves with the phone's thermal state. The breakdown found the cost was not per-call descriptor work:

| Phase | Baseline share |
| --- | ---: |
| Render pass begin (attachment work) | 39 to 45% |
| Set bind group | 25 to 32% |
| Copies and uploads | 8 to 17% |
| Everything else | Small |

Two optimizations changed the picture:

- **Pass cache.** Keeping the attachment views and pass setup removes the pass-begin cost: the S24+ record falls from 5.88 to 9.16 ms to 2.57 to 3.23 ms.
- **Render bundles.** One bundle per render pass, recorded on the first frame and re-executed on later frames, cuts the bind-group phase from 1.55 ms to 0.037 ms. The bundle record is 0.65 to 1.78 ms; the main frame is 0.65 to 0.70 ms.

The picture does not support these runs. The lit result has the checksum `45748149181973379` on the iOS simulator, SwiftShader Vulkan and Xclipse Vulkan, and that is the checksum of 1,280 x 720 pixels of opaque black. The final texture on the iPad and the simulator is all zeros (`11929556525502169987`). The devices accept and run the commands with no validation error, and what the commands draw is not shown. The decode, record and submit times are processor times, and they stand. A GPU time or queue wait from this frame is the time of the submitted commands, not the cost of a drawn frame.

All of this is conditional on a steady draw list. A changing draw list must re-record its bundles or use the direct path.

## Budget picture

- **iPhone 17, 4 ms high-refresh budget.** Object binding 1.462 ms plus the 1,000-object scene stress 2.374 ms is 3.84 ms, which fits with almost no headroom. At Creek's object count the scene is lower, but that figure is not measured on the device; the fixed row work and engine overhead may still be significant. The real Dawn record on the iPad class is 1.92 ms, so an iPhone-class real frame with the replay and scene is roughly 3.5 to 4 ms. The budget is tight and needs a Creek-sized device scene and an iPhone real-binding run. An iPhone 17 attempt on BrowserStack did not launch the app on their device, so the real-binding figure still comes from the iPad. The packed shape does not fit at p95. At 60 fps both are comfortable.
- **iPad 2018, 4 ms.** The object binding alone is 5.05 ms, over the budget before the scene; at 60 fps there is room.
- **Galaxy S24+, 8 ms.** With the JIT the object binding is 4.886 ms; with the optimized Dawn path the record is 0.65 to 1.78 ms, so the whole frame is 1.3 to 2.5 ms with a Creek-sized scene. Without the JIT the object binding is 6.4 ms and the scene estimate pushes it over.
- **Pixel 9, 8 ms.** The no-JIT object binding is 6.881 ms and over the budget; the JIT case was not measured.
- **Android emulator.** The optimized record is 0.67 to 1.16 ms; the emulator is not a phone.

A captured Creek frame changes the scaling. On the direct path the replay sees 1,620 calls, about 1.14 times the synthetic, and the indirect path sees 2,415, about 1.7 times. A real binding sees that call count, not 1,455, so the iPhone number-only lower bound becomes 0.56 to 0.84 ms. The object binding would scale from 1.462 ms to about 2.5 ms at the indirect count, so it plus the 1,000-object scene stress exceeds 4 ms; at 60 fps both fit. The frame also has 34 render passes, not five: the pass cache and the one-bundle-per-pass plan must cover 34 pass begins and 34 candidate bundles, though the 28 fullscreen post passes carry one draw each. The captured frame's instancing, 16,536 rows across passes, also leaves the synthetic's instanced path untested.

The scene's conservative moving stress at 1,000 objects adds 2.2 to 2.6 ms on the S24+ with the JIT, still inside 8 ms. The no-JIT stress is 9.6 to 11.0 ms and misses on its own, but that is not Creek's steady update.

## Zero-copy core memory

The key feasibility question for the native core is answered: JavaScriptCore can wrap native memory as an ArrayBuffer with no copy on both platforms, on a device as well as a simulator. The native pointer, the buffer pointer and the typed-array pointer are the same address, and writes cross both ways. All 15 runs pass on the macOS host, the iPhone 17 simulator, the iPad 2018 device, and the Android emulator with and without the JIT.

The wrap cost is flat with size: 16 MiB wraps in 0.5 to 4.2 µs on the JIT hosts and 10.3 µs on the iPad, far below a copy. A wrap can trigger a collection, so the medians ranged from 0.5 to 440 µs. Refreshing the engine's six scene views for 1,000 rows costs 0.19 µs on the iOS simulator, 2.25 µs on the iPad, 1.5 µs on the Android emulator with the JIT, and 5.9 µs without it. The per-call growth check, which the engine makes on every core call, costs 0.32 µs on the iPad against 0.008 µs on the simulator; that is the figure to watch on a no-JIT device.

Two constraints shape the engine's memory layer. iOS has no `SharedArrayBuffer`, so the core must be single-threaded there. Growth must swap the buffer inside the native call before it returns; the old buffers are not detached and live until collection. Reserving a large address range and committing more pages on growth keeps the same pointer, copies nothing and refreshes the engine's views correctly on both platforms: the iPad kept its base pointer across growth with a 0.91 µs commit, and the moved-count path stepped the generation without a re-wrap.

The engine changes are small and stay at the memory boundary: pass a plain `{ buffer }` object with a data property, update it synchronously on growth, always increase the length or bump the moved counter, keep the moved count where the engine reads it, never free the old block at growth, and never pass raw pointers through JavaScript because Android tags them. The scene and sketch layers need no API change.

## Limitations

- The scene uses a JavaScript core stub. The Rust core's transform, batch, cull and record work is absent or a surrogate, and the figures are never native-core figures.
- The binding spikes run a packed trace, not the engine's live recorder; the real binding's object and descriptor conversion is approximated by the trace and the handle table.
- The iPhone 17 real-binding attempt on BrowserStack did not launch the app on their device, so the iPhone real-Dawn row is missing; the iPad device row and the simulator carry the real-binding figures.
- GPU and driver time, presentation, frame pacing and first-frame pipeline or shader cost are outside the figures. The recorded frame's GPU wait is synthetic work whose picture is solid black.
- The final display image is unresolved: the final group is never created, so the final shader does not sample the lit result. The lit resolve is a real texture, and it reads back solid black.
- The zero-copy bridge is proven on the simulators, the emulator and the iPad 2018 interpreted; no Android phone row exists yet. Its wrap costs 0.5 to 4.2 µs at 16 MiB on the JIT hosts and 10.3 µs on the iPad, and a wrap can trigger a collection. iOS has no `SharedArrayBuffer`, so the core must be single-threaded there; growth must swap the buffer inside the native call, and the engine's moved-count refresh costs 0.19 to 5.9 µs.
- Phone figures need thermal control: the same S24+ app moved between 3.1 and 14 ms across launches.
- Most rows are one session. The S24+ binding and scene rows have a second session; the desktop and simulator rows have repeats.
- The workload is synthesized and is a low-instance variant. A captured desktop Creek frame has 420 direct or 1,009 indirect draws, 16,536 instance rows across passes and 34 render passes, against 614 draws, 606 rows and five passes in the synthetic frame. The capture is desktop Chrome on Metal, not a phone. Its 420 to 1,009 draws differ from the 149-draw phone High record because that record comes from a vegetation test, not the grown scene this capture recorded, so the two are not directly comparable.

## Recommendation

Use Dawn as the primary WebGPU implementation, with wgpu as the fallback. Dawn is the reference implementation and the reference WGSL compiler, and it already ships from native hosts on both platforms. The spike proved the build, surface and callback paths on both mobile platforms, with a triangle that was read back. It showed that the recorded frame's commands run there, and not that they draw the right picture.

Design the binding as a batched command path, not one native call per method:

1. Record the frame's commands into a packed buffer with handle ids, and submit one command buffer per frame.
2. Cache the render pass attachment views and pass setup.
3. Use render bundles for the stable render-pass commands; keep the compute passes direct.
4. Cache pipelines and bind groups; the frame's six bind-group creations are cheap, but descriptor-set work and pass begins are not.
5. Control the phone's thermal state for any comparison.

The host layer then needs the platform surface, frame timing, input, audio, assets, image decode and the zero-copy core memory bridge. The engine's hot logic does not need a rewrite; the work is at the boundaries.

## Next milestones

1. **Integrated frame.** Run the engine's real scene update, record, replay, binding and submit in one loop on the S24+ and the iPhone class, with a real GPU. This is the first true frame measurement.
2. **Zero-copy on the phone.** The bridge is proven on the iOS simulator, the Android emulator and the iPad 2018 interpreted, with the growth path and the engine's real views; repeat it on the S24+.
3. **Creek-shaped workload.** Rebuild the workload from the captured frame: 34 passes, about 1,000 indirect or 420 direct draws, 16,536 instance rows and 5.3 million triangles. Then run the integrated frame on a phone with controlled thermal state. Check the grown scene on a phone against this capture; the 149-draw record came from a vegetation test.
4. **Full binding.** Replace the trace with the engine's live recorder and the real descriptor path, including uploads and the async readback bridge.

## Artifacts

- `bench/native-h2/README.md`: the benchmark summary and the device tables.
- `bench/native-h2/review.md`: the adversarial review of the replay measurement.
- `bench/native-h2/notes/h2-binding-v2.md`: the descriptor contract, ABI and Node proof.
- `bench/native-h2/notes/h2-scene-harness.md`: the scene modes, phases and Creek-sized estimate.
- `bench/native-h2/notes/h2-dawn-ios-spike.md` and `h2-dawn-android-spike.md`: the real binding, the phase breakdowns and the optimizations.
- `bench/native-h2/notes/h2-native-binding-options.md`: the Dawn versus wgpu comparison.
- `bench/native-h2/notes/h2-zero-copy-bridge.md` and `bench/native-h2/zero-copy-spike/`: the core memory bridge and its device evidence.
- `bench/native-h2/notes/h2-creek-capture.md` and `bench/native-h2/creek-capture/`: the real Creek command mix and the recorder.
- `bench/native-h2/runner/`: the BrowserStack runner, the apps and the final device records.
- PR #697: the branch `hiddentao/h2-native-spike`.
