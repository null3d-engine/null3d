# H2 native measurement

This folder measures the JavaScript cost of the H2 route. H2 keeps the engine's TypeScript scene API and draw-list replay, makes the Rust core native, and connects the replay to Metal or Vulkan through a native WebGPU binding. The open question is whether the interpreted JavaScript is fast enough on iPhone, where a third-party app gets no JIT.

Three benchmarks measure separate parts. The replay benchmark runs the engine's real `WebGPUBackend.replay` over a synthesized frame against a mock GPU that counts calls and does no GPU work. The descriptor benchmark passes the replay's real WebGPU arguments to a native-style host in two shapes. The scene benchmark runs the engine's real per-frame scene pipeline with a JavaScript stand-in for the native core. Each result is a lower bound on a frame, not a frame time.

## Result

All four device results were accepted by the runner. The primary matrix runs JavaScriptCore with the JIT off; a separate JIT pass on the two Android phones is described below. Every run uses 30 warm-up frames and 300 measured frames per repeat, 3 repeats, and reports 1,425 commands and 614 draws per frame, with zero skipped draws. Each launch measured the replay alone and the same replay with the native-call hook.

| Device | System | Replay alone | p95 replay | With 1,455 calls | p95 with calls | Added | Per call |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| iPhone 17 | iOS 26 | 0.498 ms | 0.948 ms | 1.001 ms | 1.129 ms | 0.503 ms | 346 ns |
| iPad Pro 13 2025 | iOS 26 | 0.451 ms | 0.523 ms | 0.950 ms | 1.001 ms | 0.499 ms | 343 ns |
| Samsung Galaxy S24 | Android 16 | 1.147 ms | 1.601 ms | 2.217 ms | 2.366 ms | 1.070 ms | 735 ns |
| Google Pixel 9 | Android 17 | 1.177 ms | 1.416 ms | 2.362 ms | 2.445 ms | 1.185 ms | 814 ns |

The medians and the p95 come from the same sessions as the replay-alone figures. The emulator and the conservative cross-check are recorded in `android/README.md`.

The hook takes four numbers and does no GPU work: it counts the call and returns their sum. A real binding converts descriptors, buffers and textures and then issues the native call, so the added figures are lower bounds on the binding cost, not measurements of it.

The replay plus the calls is about 1.0 ms on the iPhone and the iPad, and 2.2 to 2.4 ms on the two Android phones. The scene update is still outside all four figures.

The Android phones pay 2.5 to 2.8 times the emulator per call. The emulator measured 289 ns per call; the Galaxy S24 pays 735 ns and the Pixel 9 pays 814 ns.

The replay alone is about 11 to 12 percent of a 4 ms iPhone budget and 14 to 15 percent of an 8 ms Android budget. With the calls it is 24 to 25 percent of the iPhone budget and 28 to 30 percent of the Android budget.

A JIT pass on the two Android phones lowers both parts. With the JIT on, the Galaxy S24 replay is 0.295 ms and the Pixel 9 is 0.573 ms; with the 1,455 calls they are 1.195 and 1.391 ms, or 619 and 562 ns per call. That is about 15 to 17 percent of the 8 ms Android budget, against 28 to 30 percent with the JIT off. The phone JIT rows are in `runner/results-binding-jit.json`; the no-JIT table above stays the primary matrix. The iPhone has no JIT, so its interpreter figure remains the tighter constraint.

The replay result alone does not show that H2 meets either budget. The descriptor, scene and real-binding sections below bound more of the frame, but the integrated frame is still missing. The remaining pieces are:

- the integrated frame, with update, record, replay, binding and submit in one loop over a real GPU;
- a Creek-shaped workload rebuilt from the captured frame;
- first-use shader and pipeline creation, texture streaming and mip generation;
- direct upload copying, readback completion, GPU and driver time, presentation and frame pacing.

For reference, Node 22.19.0 on an Apple M5 Max gives about 0.02 ms with V8's JIT and 0.34 ms with `--jitless`. The Node JIT figure is a pure-JavaScript mock that V8 can inline and partly eliminate, so it is not comparable to a browser or to an embedded V8 with a native binding.

The workload is synthesized, not captured, and it is a low-instance variant. A captured desktop Creek frame has 420 direct or 1,009 indirect draws, 16,536 instance rows across passes and 34 render passes; the synthetic frame has 614 draws, 606 rows and five passes. Its triangle and instance counts exclude the eight indirect draws, whose counts are GPU-written. The capture is in `notes/h2-creek-capture.md`.

## Descriptor binding

The descriptor modes drive the same 1,425 commands and 614 draws, but each hooked mock GPU method calls a host function with the real WebGPU arguments. `nativeObjects` reads the descriptor fields from the JavaScript objects. `nativePacked` packs the fields into one `Uint32Array`, and the host decodes the payload. The final bundle is 652,067 bytes, SHA-256 `798e3d93…`. Every mode reports 1,455 calls, 1,425 commands, 614 draws and zero skipped draws. The object and packed byte totals, 40,898 and 54,876 per frame, match across Node, iOS and Android.

| Host | Mode | Median | p95 |
| --- | --- | ---: | ---: |
| Galaxy S24+, no JIT | replay alone | 1.066 ms | 1.164 ms |
| Galaxy S24+, no JIT | number-only hook | 2.192 ms | 2.299 ms |
| Galaxy S24+, no JIT | object shape | 6.404 ms | 6.656 ms |
| Galaxy S24+, no JIT | packed shape | 14.786 ms | 22.562 ms |
| Galaxy S24+, JIT | replay alone | 0.536 ms | 0.629 ms |
| Galaxy S24+, JIT | number-only hook | 1.289 ms | 1.330 ms |
| Galaxy S24+, JIT | object shape | 4.886 ms | 4.994 ms |
| Galaxy S24+, JIT | packed shape | 5.376 ms | 5.570 ms |
| Android emulator, no JIT | replay alone | 0.586 ms | 2.048 ms |
| Android emulator, no JIT | number-only hook | 1.088 ms | 1.189 ms |
| Android emulator, no JIT | object shape | 2.984 ms | 3.233 ms |
| Android emulator, no JIT | packed shape | 6.755 ms | 9.311 ms |
| Android emulator, JIT | replay alone | 0.299 ms | 1.129 ms |
| Android emulator, JIT | number-only hook | 0.542 ms | 0.640 ms |
| Android emulator, JIT | object shape | 2.216 ms | 4.124 ms |
| Android emulator, JIT | packed shape | 3.603 ms | 5.998 ms |
| iPhone 17 simulator, JIT | replay alone | 0.021 ms | - |
| iPhone 17 simulator, JIT | number-only hook | 0.445 ms | - |
| iPhone 17 simulator, JIT | object shape | 0.463 ms | - |
| iPhone 17 simulator, JIT | packed shape | 0.456 ms | - |
| iPad Pro 11-inch 2018, no JIT | replay alone | 1.063 ms | 1.129 ms |
| iPad Pro 11-inch 2018, no JIT | number-only hook | 3.016 ms | 3.082 ms |
| iPad Pro 11-inch 2018, no JIT | object shape | 5.051 ms | 5.292 ms |
| iPad Pro 11-inch 2018, no JIT | packed shape | 8.174 ms | 10.234 ms |
| iPhone 17, no JIT | replay alone | 0.479 ms | 0.596 ms |
| iPhone 17, no JIT | number-only hook | 0.984 ms | 1.063 ms |
| iPhone 17, no JIT | object shape | 1.462 ms | 1.741 ms |
| iPhone 17, no JIT | packed shape | 3.467 ms | 4.657 ms |
| Pixel 9, no JIT | replay alone | 1.157 ms | 1.264 ms |
| Pixel 9, no JIT | number-only hook | 2.394 ms | 2.456 ms |
| Pixel 9, no JIT | object shape | 6.881 ms | 10.983 ms |
| Pixel 9, no JIT | packed shape | 16.541 ms | 31.581 ms |

These are the emulator, the iPhone simulator, the S24+, the iPad 2018, the iPhone 17 and the Pixel 9. The simulator has a host JIT. On the iPhone 17 the object shape is 1.462 ms and packed 3.467; the object shape plus a Creek-sized scene is about 2 ms, inside the 4 ms budget, while packed's p95 of 4.657 ms exceeds it. On the S24+ the object shape is 6.404 ms without the JIT and 4.886 with it; packed is 14.786 and 5.376. On the iPad 2018 without a JIT the object shape is 5.051 and packed 8.174. On the Pixel 9 without a JIT the object shape is 6.881 and packed 16.541. The packed shape pays JavaScript packing on every call, which an interpreter makes expensive. The object shape is the candidate. A second session moved the no-JIT medians by at most 4 percent and the JIT descriptor medians by 10 to 12 percent, which is about the gap between the two shapes; their order is close with the JIT.

The real WebGPU binding adds resource creation, descriptor-set work, submission and GPU time, so these figures are lower bounds on the binding.

## Scene update

`scene/` runs the engine's real `SketchRunner.step` over the real `Scene` API, with a JavaScript stand-in for the native core. It reports the engine's own phases and three modes: the TypeScript path with no core compute, a faithful JavaScript core surrogate, and the update plus a copied draw list. Every figure is TypeScript plus the stub, never the Rust core.

At 1,000 moved objects on Node 22, the TypeScript path costs 0.184 ms with the JIT and 1.675 ms without it. The Galaxy S24+ costs 2.639 ms with the JIT and 9.568 ms without it; the Android emulator gives 1.136 and 4.463 ms; the iPhone simulator gives 0.142 ms. The iPhone 17 without a JIT gives 2.374 ms, and its faithful mode 3.058 ms. The iPad 2018 without a JIT gives 5.521 ms. The Node slope is 68 ns per object with the JIT and 781 ns without it; the fixed cost is 0.12 and 0.84 ms. A steady frame makes 20 calls into the core, and the count does not grow with the object count.

Creek moves only a few dozen objects per frame. At its counts the moving variant is about 0.12 to 0.17 ms with the JIT and 0.87 to 1.25 ms without it. Creek's own steady frame moves only the camera and writes uniforms.

On the S24+ without the JIT, the object binding plus the 1,000-object scene stress is 16.0 ms, over the 8 ms budget. At Creek's object count the scene is an estimate of about 2 ms, so the pair is about 8.4 ms before GPU work, over the budget. With the JIT the binding is 4.9 ms and the Creek-sized scene is a fraction of a millisecond, leaving room. Packed is over the budget without the JIT; with it, 5.4 ms is inside but leaves less room than the object shape. A second session moved the no-JIT scene by 0.7 ms and the JIT scene by less than 0.04 ms, so the budget picture holds. On the iPhone 17 the object binding is 1.462 ms and the 1,000-object scene stress 2.374 ms, which together are 3.84 ms; a Creek-sized scene is lower but is not measured on the device, so the 4 ms budget is tight and needs a Creek-sized device scene. Packed's p95 does not fit. On the iPad 2018 the object binding already exceeds the 4 ms high-refresh budget before the scene, while 60 fps has room. On the Pixel 9 without the JIT the object shape is over the 8 ms budget on its own.

## Creek capture

`creek-capture/` records one real steady frame of the showcase page in headless Chrome and keeps every WebGPU call. The direct path makes 1,620 calls and 420 draws with 16,536 instance rows; the default indirect path makes 2,415 calls and 1,009 draws. The frame has 34 render passes, 26 to 30 compute dispatches, 62 to 318 uploads and 5.3 million triangles, against five passes, four dispatches and 7,261 triangles in the synthetic frame. The capture is desktop Chrome on Metal, not a phone. Its draw count differs from the 149-draw phone High record because that record comes from a vegetation test, not the grown scene this capture recorded, so the two are not directly comparable. The note is `notes/h2-creek-capture.md`.

## Real binding spike

`dawn-spike/` and `dawn-android-spike/` link Dawn, the WebGPU implementation Chrome uses, with Metal on iOS and Vulkan on Android. Both draw a triangle driven from JavaScriptCore, and both record and submit the steady frame: 1,455 calls, 614 draws, five render passes, 162 bind groups, every upload, and zero validation errors. That shows that Metal and Vulkan accept and run the commands. It does not show what they draw. The lit resolve reads back the checksum 45748149181973379 on both platforms, which is the checksum of 1,280 x 720 pixels of opaque black. The GPU times that the spikes took from this frame, 2.820 ms on the iPad and 1.394 ms on the Galaxy S24, are therefore not the cost of a drawn frame (`notes/h2-fps-native-gpu.md`).

The native decode is 0.028 ms per frame; recording costs 0.6 to 0.7 ms and the submit 0.24 to 0.28 ms on the iOS simulator, which has a JIT. On the iPad 2018, interpreted, the warm decode is 0.068 ms, the record 1.920 ms and the submit 0.551 ms; that is the real binding cost on a no-JIT iOS device, about 2.4 times the simulator's decode and 1.5 times its record. On the S24+, real Vulkan records the frame in 5.7 ms stable; an opt-in pass cache cuts that to 2.70 to 3.23 ms by removing the pass-begin cost, and render bundles cut the bind-group phase from 1.55 ms to 0.037 ms. The bundle record is 0.65 to 1.78 ms. With the compiled replay and a Creek-sized scene the frame is about 1.3 to 2.5 ms; without the compiler it is 2.7 to 4.2 ms. Both are inside the 8 ms Android budget. The bundle path assumes a steady draw list; a changing list must be re-recorded. Without thermal control the phone moved between 3.1 and 14 ms, so its clock state must be held for future figures. The Android software GPU records in 1.5 ms. The record is 248 KB per frame.

The final display image is unresolved: the final group is never created, so the final shader does not sample the lit result. The final texture reads back all zeros, and the lit result itself is solid black, so no picture supports the binding proof. It rests on the command counts and the absence of validation errors. An iPhone 17 real-binding attempt on BrowserStack did not launch the app on their device; the iPad device row and the simulator carry the real-binding figures.

## Zero-copy core memory

The native core needs JavaScriptCore to read its arrays without a copy. `zero-copy-spike/` proves `JSObjectMakeArrayBufferWithBytesNoCopy` on the macOS host, the iPhone 17 simulator, the iPad 2018 device and the Android emulator: the native, buffer and typed-array pointers are the same address, and writes cross both ways. Wrapping 16 MiB costs 0.5 to 4.2 µs with a JIT and 10.3 µs on the iPad, interpreted; the engine's six scene views for 1,000 rows cost 0.19 µs on the simulator, 2.25 µs on the iPad and 1.5 to 5.9 µs on the emulator. Growth by committing reserved address space keeps the base pointer and copies nothing. iOS has no `SharedArrayBuffer`, so the core must be single-threaded there. The engine changes stay at the memory boundary and need no scene or sketch API change.

## Layout

- `replay/`: the replay and descriptor benchmark source, the workload generator, the Node results and the device call-cost results.
- `scene/`: the scene benchmark source, its Node results and how to read the phases.
- `ios/`: the Swift app with in-process JavaScriptCore.
- `android/`: the Kotlin app with in-process JavaScriptCore.
- `runner/`: the BrowserStack App Automate upload and run scripts, and the device records.
- `dawn-spike/` and `dawn-android-spike/`: the real WebGPU binding with Dawn on Metal and Vulkan.
- `zero-copy-spike/`: the core memory bridge, with host and device evidence.
- `creek-capture/`: the recorder for one real Creek frame and its captured command lists.
- `notes/`: the interfaces, the evidence notes and the reviews.
- `review.md`: the adversarial review of the replay measurement.

## Build and run

The bundles and the generated workload are build products and are not committed.

```sh
bun bench/native-h2/tools/build-replay.ts
bun bench/native-h2/tools/build-scene.ts
node bench/native-h2/replay/run-node.ts
bun bench/native-h2/replay/run-node-v2.ts
bun bench/native-h2/scene/run-node.ts
```

The iOS app is generated and built by:

```sh
bash bench/native-h2/ios/scripts/build-ipa.sh
```

The Android app is built by the Gradle wrapper in `bench/native-h2/android/`. Its `scripts/fetch-jsc.sh` downloads the JavaScriptCore library, and `scripts/run-device.sh` installs and runs it.

The device runs use BrowserStack App Automate:

```sh
node bench/native-h2/runner/upload.mjs <app>
node bench/native-h2/runner/run.mjs --dry-run
node bench/native-h2/runner/run.mjs
```

Credentials come from `BROWSERSTACK_USERNAME` and `BROWSERSTACK_ACCESS_KEY`, or from `~/.browserstack-user` and `~/.browserstack`. They are never printed or saved.

## Limits

1. The measurement is the JavaScript draw-list replay and a four-number native-call hook against a mock GPU. It is not a frame time.
2. The real native WebGPU binding, with its descriptor conversion and object marshaling, the scene update, the Rust core, GPU and driver time, presentation and frame pacing are outside it. The hook gives a lower bound on the binding cost.
3. The workload is synthesized and is a low-instance variant: 606 rows and five passes against 16,536 rows and 34 passes in a captured desktop Creek frame.
4. The shader text is stubbed at permutation zero. Pipeline creation and first-use shader loading are outside the steady frame.
5. The mock counts calls, does not validate them, does not copy direct upload data and does not complete the readback maps.
6. The iPhone no-JIT state rests on the platform rule and the app's entitlements, not on a runtime query.
7. The Android no-JIT state is requested with `JSC_useJIT=false`, and the JIT state with an intent extra. The app reports the requested mode, and its integer probe supports it; no independent runtime query proves the mode.
8. The iPhone result is read from the app's on-screen summary because App Automate's iOS device log omits the app's own log line. The binding run parsed the full wrapper from the screen; the app's log line is still the compact summary.
9. Run-to-run variance is not fully characterized: one Node host, one run per emulator mode, one run per phone.
10. The bundle is unminified. A production build can change interpreter behavior.
11. The descriptor binding figures are emulator and simulator figures, not phones. The simulator has a JIT; the phone does not.
12. The binding passes the fields the schema lists. Four engine fields are not read, and the binding is a proxy for a real WebGPU implementation.
13. The scene figures are TypeScript plus a JavaScript core stub, never the Rust core. Upload, GPU time and frame pacing are absent.
14. Android exposes `Atomics` only when the scene context enables the shared array buffer.

## Next measurements

1. An integrated frame with update, record, replay, binding and submit, on a real GPU.
2. A Creek-shaped workload rebuilt from the captured frame.
3. The iPhone real-Dawn binding, and the final display image.
4. The zero-copy bridge on the Galaxy S24+, and thermal control for phone figures.
