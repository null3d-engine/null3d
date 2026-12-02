# H2 native replay measurement

This folder measures the JavaScript cost of the H2 route. H2 keeps the engine's TypeScript scene API and draw-list replay, makes the Rust core native, and connects the replay to Metal or Vulkan through a native WebGPU binding. The open question is whether the interpreted JavaScript replay is fast enough on iPhone, where a third-party app gets no JIT.

The benchmark isolates the replay and the JavaScript-to-native call boundary. It runs the engine's real `WebGPUBackend.replay` over a synthesized frame with a mock GPU that counts calls and does no GPU work. A lowered native-call hook times the JavaScript-to-native crossing for every call, with four numeric arguments and no GPU work. It does not measure the scene update, the descriptor conversion of a real WebGPU binding, the native core, upload copying or GPU time. A result here is a replay and call-boundary cost, not a frame time.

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

The result does not show that H2 meets either budget. The missing pieces are:

- the real native WebGPU binding, which converts the descriptors that the four-number hook skips;
- the scene update, transform, batching, culling and draw-list recording;
- first-use shader and pipeline creation, texture streaming and mip generation;
- direct upload copying, readback completion, GPU and driver time, presentation and frame pacing.

For reference, Node 22.19.0 on an Apple M5 Max gives about 0.02 ms with V8's JIT and 0.34 ms with `--jitless`. The Node JIT figure is a pure-JavaScript mock that V8 can inline and partly eliminate, so it is not comparable to a browser or to an embedded V8 with a native binding.

The workload is synthesized, not captured. It has more draws than the recorded Creek frames, 87 to 358 with 149 on the phone High run, but about ten times fewer instances, 606 against 5,990, so its command mix is a judgement call. Its triangle and instance counts exclude the eight indirect draws, whose counts are GPU-written.

## Layout

- `replay/`: the benchmark source, the workload generator, the Node results and the device call-cost results.
- `ios/`: the Swift app with in-process JavaScriptCore.
- `android/`: the Kotlin app with in-process JavaScriptCore.
- `runner/`: the BrowserStack App Automate upload and run scripts, and the device records.
- `review.md`: the adversarial review of the measurement.

## Build and run

The bundle and the generated workload are build products and are not committed.

```sh
bun bench/native-h2/tools/build-replay.ts
node bench/native-h2/replay/run-node.ts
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
3. The workload is synthesized. It has more draws than the recorded Creek frames but about ten times fewer instances, so its command mix is a judgement call.
4. The shader text is stubbed at permutation zero. Pipeline creation and first-use shader loading are outside the steady frame.
5. The mock counts calls, does not validate them, does not copy direct upload data and does not complete the readback maps.
6. The iPhone no-JIT state rests on the platform rule and the app's entitlements, not on a runtime query.
7. The Android no-JIT state is requested with `JSC_useJIT=false`, and the JIT state with an intent extra. The app reports the requested mode, and its integer probe supports it; no independent runtime query proves the mode.
8. The iPhone result is read from the app's on-screen summary because App Automate's iOS device log omits the app's own log line. The binding run parsed the full wrapper from the screen; the app's log line is still the compact summary.
9. Run-to-run variance is not fully characterized: one Node host, one run per emulator mode, one run per phone.
10. The bundle is unminified. A production build can change interpreter behavior.

## Next measurements

1. The real WebGPU binding, which converts descriptors and objects, in place of the four-number hook. This turns the lower bound into a measured binding cost.
2. The real scene update, transform, batch, cull and record phases on the same runtime.
3. An integrated frame with update, record, replay, binding and submit, on a real GPU.
4. Repeats and an independent mode query for the Android JIT case on a phone.
5. A captured Creek frame in place of the synthesized workload.
6. The full iOS result object, including the per-call maps, saved through a file or the test log.
