# H2 native replay measurement

This folder measures the JavaScript cost of the H2 route. H2 keeps the engine's TypeScript scene API and draw-list replay, makes the Rust core native, and connects the replay to Metal or Vulkan through a native WebGPU binding. The open question is whether the interpreted JavaScript replay is fast enough on iPhone, where a third-party app gets no JIT.

The benchmark isolates the replay. It runs the engine's real `WebGPUBackend.replay` over a synthesized frame with a mock GPU that counts calls and does no GPU work. It does not measure the scene update, the native WebGPU binding, the native core, upload copying or GPU time. A result here is a replay cost, not a frame time.

## Result

All runs are JavaScriptCore with the JIT off, 30 warm-up frames and 300 measured frames per repeat, 3 repeats. Every run reports 1,425 commands and 614 draws per frame, with zero skipped draws.

| Device | System | Median | p95 |
| --- | --- | ---: | ---: |
| iPhone 17 | iOS 26 | 0.472 ms | 0.561 ms |
| iPad Pro 13 2025 | iOS 26 | 0.458 ms | 0.600 ms |
| Samsung Galaxy S24 | Android 16 | 1.009 ms | 1.075 ms |
| Google Pixel 9 | Android 17 | 1.157 ms | 1.771 ms |

The Android phone matrix uses the exact-bundle build: JavaScriptCore r294992 with the canonical 581,028-byte bundle embedded unchanged. An earlier build with JavaScriptCore r250231 and an ES2017 downlevel of the same bundle is a conservative cross-check: Galaxy S24 1.176 ms median and 1.596 ms p95; Pixel 9 1.394 ms median and 1.792 ms p95. Both builds report the same workload counters.

For reference, Node 22.19.0 on an Apple M5 Max gives 0.016 ms with V8's JIT and 0.337 ms with `--jitless`. The Node JIT figure is a pure-JavaScript mock that V8 can inline and partly eliminate, so it is not comparable to a browser or to an embedded V8 with a native binding.

## What the result shows and does not show

The replay alone is 11.8 percent of a 4 ms iPhone budget and 14.7 to 17.4 percent of an 8 ms Android budget. The replay is not the likely bottleneck.

The result does not show that H2 meets either budget. The missing pieces are:

- the native WebGPU binding: about 1,450 calls per frame, each crossing JavaScript to native code;
- the scene update, transform, batching, culling and draw-list recording;
- first-use shader and pipeline creation, texture streaming and mip generation;
- direct upload copying, readback completion, GPU and driver time, presentation and frame pacing.

The workload is synthesized, not captured. It is conservative on draw count: 614 draws against Creek's recorded 164 to 320. Its command mix is a judgement call. Its triangle and instance counts exclude the eight indirect draws, whose counts are GPU-written.

## Layout

- `replay/`: the benchmark source, the workload generator and the Node results.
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

1. The measurement is the JavaScript draw-list replay against a mock GPU. It is not a frame time.
2. The native WebGPU binding, the scene update, the Rust core, GPU and driver time, presentation and frame pacing are outside it.
3. The workload is synthesized. It is conservative on draw count, but its command mix is a judgement call.
4. The shader text is stubbed at permutation zero. Pipeline creation and first-use shader loading are outside the steady frame.
5. The mock counts calls, does not validate them, does not copy direct upload data and does not complete the readback maps.
6. The iPhone no-JIT state rests on the platform rule and the app's entitlements, not on a runtime query.
7. The Android no-JIT state is requested with `JSC_useJIT=false`. The emulator probe did not confirm the mode, so the phone JIT case is not measured.
8. The iPhone result is read from the app's on-screen summary because App Automate's iOS device log omits the app's own log line. Only the compact summary is saved.
9. Run-to-run variance is not fully characterized: one Node host, one run per emulator mode, one run per phone.
10. The bundle is unminified. A production build can change interpreter behavior.

## Next measurements

1. A JavaScriptCore host that exposes the same WebGPU method surface as native functions and consumes the same arguments. This isolates the JavaScript-to-native binding cost.
2. The real scene update, transform, batch, cull and record phases on the same runtime.
3. An integrated frame with update, record, replay, binding and submit, on a real GPU.
4. The Android JIT case on a phone, with an independent mode check.
5. A captured Creek frame in place of the synthesized workload.
6. The full iOS result object, including the per-call maps, saved through a file or the test log.
