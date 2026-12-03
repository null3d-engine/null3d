# H2 native replay measurement: adversarial review

Date: 2026-12-01, updated 2026-12-02 with the native-call binding run. Scope: the replay benchmark, the iOS and Android apps, the runner, the recorded results, the native-call proxy and the binding run. I read the code and result files, unzipped the app packages, checked the engine source, and re-ran the Node worker in both modes on the review host.

The short answer: the replay measurement is real and the numbers reproduce, but the result is a replay cost, not a frame cost. The mock is a lower bound by construction and not a fair model of the native binding. The workload is synthesized, heavier on draw count and far lighter on instancing, not representative in the full sense. The iPhone result is the real H2 interpreter case and is plausible. The primary Android records are the exact-bundle r294992 phone runs. The older r250231 phone runs, with a downleveled bundle, are a labelled cross-check. The emulator logs on disk are the older build and are not the primary. The native-call proxy is now measured on all four devices. It adds one four-integer native call per hooked mock GPU method. It measures the hook, not the real WebGPU marshalling, and the full binding is still unmeasured.

## Claim table

| # | Claim | Verdict | Evidence |
| --- | --- | --- | --- |
| 1 | The bundle runs the engine's real `WebGPUBackend.replay`, not a synthetic stand-in. | CONFIRMED | The harness imports `packages/engine/src/gpu/webgpu/backend.ts`; the bundle contains `class WebGPUBackend` and a `replay` loop that matches the engine source; the shader stub changes only pipeline creation, which is in the unmeasured setup list. |
| 2 | The mock GPU is a fair lower bound; a no-op call model is enough to judge the 4 ms budget. | REFUTED as "fair"; CONFIRMED only as a lower bound by exclusion | The mock no-ops about 1,455 calls per frame, including about 41 descriptor calls. It excludes the real WebGPU binding, upload copying, descriptor conversion, readback completion, and GPU work. A four-integer native-call hook was measured separately: 0.503 ms on iPhone, 0.499 on iPad, 1.070 on S24 and 1.185 on Pixel for 1,455 calls. That is the hook cost, not the binding cost. |
| 3 | The workload is representative: 614 draws against Creek's recorded 87 to 358. | UNCERTAIN; heavier on draw count, far lighter on instancing, not representative in the full sense | The lists are synthesized, not captured. The frame has no pipeline creation, no first-use shader load, no image or mip upload, no texture streaming, and no scene update or draw-list recording. The 7,261-triangle and 606-instance figures exclude the eight indirect draws. The recorded Creek frames make 87 to 358 draws; the phone High run makes 149 draws and 2.07M triangles; the derived High model is 184 to 187 passes. The workload's 606 counted instances are about ten times fewer than Creek's 5,990 active rows. |
| 4 | The iPhone result is the real H2 case: in-process JavaScriptCore, no JIT, no WKWebView. | CONFIRMED | `BenchmarkRunner.swift` creates a `JSContext` on a background queue; the binary links `JavaScriptCore.framework`, not WebKit; the entitlements have no `dynamic-codesigning`. The result reports 1,425 commands, 614 draws and 900 samples, and the embedded bundle hash matches the canonical bundle. The 0.472 ms is 1.4 times Node `--jitless`; the simulator JIT result is 22.5 times faster, close to V8's 21 times JIT-to-jitless ratio. |
| 5 | The Android result is valid; the emulator is not a phone. JSC_useJIT=false disables the JIT. | REFUTED as the primary; CONFIRMED for the exact-bundle phone results | The primary Android records are the r294992 exact-bundle build (`4f5f1650`): Galaxy S24 1.009 ms p50 and 1.075 p95; Pixel 9 1.157 and 1.771, from the device log, with `jit: false`, 1,425 commands, 614 draws and 0 skipped. The r250231 build (`26276e2f`, downleveled bundle `bb098b2d`) gives 1.176/1.596 and 1.394/1.792 and is a labelled cross-check only. The emulator logs on disk are the older r250231 build and are not the primary. |
| 6 | The Node JIT figure is 10 times faster than the browser's 0.16 ms replay; explain the gap and whether the benchmark undercounts. | CONFIRMED there is a gap; REFUTED that the two figures are comparable | The 0.16 ms figures are not a like-for-like replay. One is total CPU for a 70-draw scene; the other is a replay phase for a 2-draw scene with 4.8 MB of uploads. The browser's replay phase is 0.04 to 0.21 ms for 100 to 1,134 draws. The Node JIT figure is a pure-JS mock that V8 can inline and partly eliminate. It undercounts the real browser replay. |
| 7 | The pass criteria are not met yet. | CONFIRMED | The paired replay alone is 12.5 percent of the 4 ms iPhone budget and 14.3 to 14.7 percent of the 8 ms Android budget. The four-integer hook adds 12.6 percent on iPhone and 13.4 to 14.8 percent on Android. The real WebGPU marshalling, scene update, first-use work and GPU time are unmeasured. The pass cannot be claimed from this data. |
| 8 | Traceability is consistent; no placeholder result contaminated the runs. | CONFIRMED, with build churn | Replay matrix: bundle `5beec6de`, IPA `ce0923c3`, primary Android APK `4f5f1650` (27,060,712 bytes, r294992), cross-check APK `26276e2f` (r250231, downleveled bundle `bb098b2d`), commit `3b83250`. The primary apps embed the canonical 581,028-byte bundle. Android results come from the device log with full counts and name the uploaded app hash. The r250231 records are in a separate labelled file. No placeholder result is present. The local APK hash churned through `e706bc11` and now matches the uploaded `4f5f1650`. Binding run: bundle `8719a14c`, iOS app `0cc54324`, Android app `72f34bcb`; see the native-call section. |
| 9 | The PR can claim a measured H2 replay cost, not a measured H2 frame. | CONFIRMED | The statement and the forbidden statements are set out below. |

## Claim detail

### 1. Real replay path

`bench/native-h2/replay/src/harness.ts:5` imports `WebGPUBackend` from the engine source. The bundle has the class at `replay/replay-bench.js:3247` and the loop at `:4212`. The bundled loop matches `packages/engine/src/gpu/webgpu/backend.ts:1579`, including the accept and skip rules, the indirect-copy path, the staging route, the bind group epoch, and the counters.

The shader stub is a module substitution. `tools/build-replay.ts:25` maps `generated/shaders` to `replay/src/shaders-stub.ts`. The harness also passes its own shader proxy as the fourth backend argument, so the pipeline templates resolve through that proxy. Pipeline creation happens in the setup list: three render pipelines and one compute pipeline (`tools/make-workload.ts:183-226`). The steady frame has no pipeline command, and `pipelinesPerFrame` is 0. The shader text is never read in the steady frame, and `skippedDrawsPerFrame` is 0, so the mock pipelines are present.

The caveat is the one the README gives. The pipeline objects and shader modules are stubs. The steady replay sees the mock pipeline handle, not a compiled pipeline. The pipeline layouts and descriptors are built by the real `Pipelines` code from code-defined layouts, so bind group creation uses the real layout table. The cost of shader compilation and first-use pipeline building is outside the measurement.

### 2. Mock GPU as a lower bound

`harness.ts:173-341` defines the mock. Every pass method increments one counter. `createBindGroup` returns `{}` and ignores its entries (`:293`). `createRenderPipeline` and `createComputePipeline` return one shared object (`:306-321`). The queue's `writeBuffer` increments a counter and copies nothing (`:329`). The mock does no validation. The replay README says so, and the current top README says it counts calls and does no GPU work.

The per-frame call total from the new result is 1,455. About 1,412 are pass calls that take numbers or nothing: setPipeline 9, setBindGroup 164, setVertexBuffer 604, setIndexBuffer 6, setViewport 2, setScissor 2, draw 1, drawIndexed 605, drawIndexedIndirect 8, dispatch 4, endRenderPass 5, endComputePass 2. About 41 take a descriptor or an array: createBindGroup 6, writeBuffer 13, writeTexture 2, beginRenderPass 5, beginComputePass 2, copyBufferToBuffer 10, copyTextureToBuffer 1, clearBuffer 1, submit 1. The last two are createCommandEncoder and finish.

The real binding must cross the JS-to-native boundary for each call and consume each argument. The benchmark adds none of that. It also does not copy the 171,940 upload bytes on the direct route; the staging route copies them only on the frames that choose it. It does not wait for the two readback maps per frame; their promises do not run during the synchronous frame loop.

How much room is left? The paired iPhone replay is 0.498 ms against a 4 ms budget, so 3.50 ms remain before the hook. The measured four-integer hook adds 0.503 ms, leaving 3.00 ms for the real binding and the scene update. A real binding with object and descriptor marshalling adds more than the hook. The browser evidence suggests the hook's low end is plausible: its real replay phase is 0.21 ms for 1,134 draws with JIT and native calls. That is not a JSC interpreter, but it shows that a native call per command is not automatically several milliseconds.

The phrase "fair lower bound" is wrong. The mock is a lower bound because it removes work. It is not a fair estimate of the missing work.

### 3. Workload representativeness

The counts are internally consistent. `workload.json` and `results-node.json` agree on 1,425 commands, 614 draws, 4 dispatches, 606 instances, 7,261 triangles, 171,940 upload bytes, 0 pipelines and 0 skipped draws. The frame command sum is 1,425. The GPU call counts show the 15 bundle draws and the 2 bundle setPipeline, setBindGroup, setVertexBuffer and setIndexBuffer calls. The draw count is 590 indexed draws, 8 indirect draws, 15 bundle draws, and 1 full-screen draw.

The recorded Creek frames make 87 to 358 draws, depending on device, preset and path; the phone High run records 149 draws and 2.07M triangles, and the derived High model is 184 to 187 passes. The workload's 614 draws is 1.7 to 7.1 times the recorded range and about 4.1 times the phone High run. The docs now cite the recorded range; the earlier 164 to 320 figure had no recorded source. The workload's 606 counted instances are about ten times fewer than Creek's 5,990 active rows, so it is heavier on draw count but far lighter on instancing. It is not a Creek scene-update workload.

The workload omits much of a real frame:

- No pipeline creation in the steady frame. The setup creates four, and first-use shaders are never loaded.
- No image upload, mip generation, texture-to-texture copy, probe filter, or texture streaming. Two small `WRITE_TEXTURE` commands are included.
- Bind group churn is present but light: six groups are made again per frame. A scene with more texture epochs or materials can remake more.
- No scene update, transform update, batching, culling, or draw-list recording. The frame is pre-recorded and replayed.
- No direct upload copying. `queue.writeBuffer` is a counter increment.
- No readback completion. The two reads map mock buffers whose promises resolve after the synchronous loop.
- No GPU time, driver time, presentation, surface acquire, or canvas resize.
- No native WebGPU binding.

The published triangle and instance figures also undercount the frame. The backend's counters exclude indirect draws because their counts are GPU-written. The workload's indirect buffer sets every 32-bit word to 36 (`tools/make-workload.ts:316`), so each of the eight indirect draws asks for 36 indices and 36 instances. A real GPU would add about 3,456 triangles and 288 instances. The replay cost per indirect draw does not change, but the stated "7,261 triangles and 606 instances per frame" is not the whole frame.

The mix is a judgement call. The correct claim is "plausible for draw count, far lighter on instancing", not "representative".

### 4. iPhone result

The app uses a plain `JSContext` on a global queue (`BenchmarkRunner.swift:70`). The binary links `JavaScriptCore.framework` and not WebKit. The entitlements contain only the application identifier, the team identifier, and `get-task-allow`. There is no `dynamic-codesigning` entitlement, so the app cannot use the JSC JIT on a device. The simulator run has the JIT and gives 0.021 ms; the device gives 0.472 ms. That 22.5 times ratio is close to the Node V8 JIT-to-jitless ratio of 21 times, which supports the no-JIT interpretation.

The result comes from the real bundle. It reports 1,425 commands, 614 draws, 225,024 workload bytes, 900 samples, 0 skipped draws and 0 pipelines. The IPA embeds `replay-bench.js` at 581,028 bytes with SHA-256 `5beec6de...`, the same as the canonical bundle. A placeholder could not produce these counts.

The 0.472 ms is plausible against Node `--jitless` 0.337 ms. The iPhone 17 is faster than the Android phones, and its interpreter is 1.4 times the V8 interpreter on an M5 Max. The final record and the earlier artifact both give 0.472 ms. A still earlier runner session gave 0.467 ms, so the run-to-run spread is about 1 percent. The iPad gives 0.458 ms.

Two qualifications. The result is read from the screen, not the device log, because App Automate's iOS log does not carry the app's NSLog line. The app's summary is what the screen shows, so this is app output, not a placeholder. The earlier replay record captured only the compact summary. The binding record's `raw` contains the full JSON, because the runner parsed the full object from the screen; the app's log line is still the compact summary. The app also does not directly report the JIT state; the no-JIT conclusion rests on the platform rule, the entitlements, and the simulator ratio.

### 5. Android result

The primary Android matrix is the exact-bundle build. The APK is `4f5f1650df0501de53246eb5a2e8d4b3d2f2bc7a64da39042e29c86c025de57b`, 27,060,712 bytes, with JavaScriptCore r294992 from `jsc-android` 294992.0.0. Its `assets/replay-bench.js` is the canonical 581,028-byte bundle, SHA-256 `5beec6de...`. The runner records in `runner/results.json` name the uploaded app `bs://d3564dc7486b375af5f7ba9fbec01ffa14bc340b`, the APK hash, and the embedded asset hash. The results come from the device log with `jit: false`:

| Device | p50 | p95 | Mean | Per-repeat medians |
| --- | ---: | ---: | ---: | --- |
| Galaxy S24 | 1.009 | 1.075 | 1.033 | 0.999, 1.009, 1.028 |
| Pixel 9 | 1.157 | 1.771 | 1.292 | 1.669, 1.161, 1.117 |

Both report 1,425 commands, 614 draws and 0 skipped draws. The S24 is flat. The Pixel's first repeat is high at 1.669 ms; the later repeats settle near 1.12 ms. The 900-sample median is 1.157 ms, so the first-repeat cost is part of the recorded figure.

The older r250231 build is a cross-check, not the primary. The APK is `26276e2f1885...`, 7,226,104 bytes. The r250231 app uses the ES2017-downleveled copy of the canonical bundle, 599,991 bytes, SHA-256 `bb098b2d...`. Its records are in `runner/results-r250231-crosscheck.json`, with `kind: older-engine (ES2017-downleveled) cross-check` and a note that it is not the primary matrix. The figures are Galaxy S24 1.176/1.596 and Pixel 9 1.394/1.792. The downlevel caveat applies to this cross-check only. The primary `4f5f1650` app parses the canonical `5beec6` bundle unchanged. The old APK is no longer on disk, so its asset hash rests on the record and is not re-verified here.

The exact-bundle primary is about 14 to 20 percent faster than the r250231 cross-check. The builds differ in both the engine and the bundle syntax, so the difference cannot be assigned to the engine alone. The cross-check still shows that a downleveled copy of the same workload and an older engine do not change the conclusion.

The local APK hash churned. One report saw `e706bc11...`; the current local APK hashes `4f5f1650...` and matches the uploaded app. The records name the uploaded hash, which is the correct rule. A local build that was not uploaded must not be named in a result. The worker reports also contradicted each other about whether r250231 or r294992 was final. The current records and `notes/h2-android.md` resolve to r294992 primary and r250231 cross-check. The PR must follow that resolution.

The emulator is not the primary. The logs on disk are the older r250231 build: no-JIT 0.708/2.403 and JIT 0.223/0.998. `android/README.md` reports r294992 emulator figures of 0.604/1.778 no-JIT and 0.208/0.908 JIT, but no matching logs are saved under `android/results/`, so those figures are reported rather than traceable. One team report also gave 0.566/2.024 and 0.302/1.054. The emulator figures moved across reports, so they should not be used as evidence.

The app defaults to no JIT (`MainActivity.java:58`). `h2jsc.cpp:104-113` sets `JSC_useJIT=false`, `JSC_useDFGJIT=false`, and `JSC_useFTLJIT=false` before `JSGlobalContextCreate`. The old r250231 probe did not separate the modes. The new r294992 integer probe separates them, 37.0 ms no-JIT against 11.2 ms JIT. The float probe does not separate them, 15.2 against 14.0. The integer probe supports the no-JIT state of the primary phone runs. The float probe is not a mode check.

The no-JIT to JIT ratio is 2.9 times on the r294992 emulator (0.604/0.208) and 3.17 times on the r250231 emulator. Both ratios are plausible for this call-heavy workload. A ratio alone is not proof of the mode; the integer probe is the better check. The phone JIT case is now measured on both phones; the app reports the requested mode and the integer probe supports it.

What must be re-measured on the S24 and Pixel: at least two fresh runs per mode for variance, an independent JSC mode query, the real binding marshalling, and the full frame. Use the exact-bundle r294992 build, not the cross-check. The JIT pass now runs through the intent extra on that build.

### 6. The 10 times gap

The comparison is not like for like. There are two candidate sources for the 0.16 ms figure.

`bench/results/20261005-095055-bench.json` records a Chrome 154 run on the M5 Max for scene s4: `cpuMs` median 0.16, `ownWorkMs` 0.145, `updateMs` 0.015, `drawCalls` 70. That is total CPU per frame for a 70-draw scene, not a replay-only figure.

`bench/research/group-culling/results/medium-occlusion-bench/round1-forced-20261104-093345-bench/summary.json` records `render-worker.replay` at 0.16 ms for scene s1. That run has `drawCalls` 2 and `uploadBytes` 4,801,548. The same summary has replay 0.21 ms for 1,134 draws, 0.04 ms for 101 draws, and 0.08 ms for 112 draws. So the 0.16 ms is a real browser replay phase, but it is upload-dominated, not draw-dominated. It is not the same workload as 614 draws and 172 KB of uploads.

The Node JIT 0.016 ms is a pure-JS mock. The mock methods are monomorphic and tiny. V8 can inline them, keep the counters in registers, and, where the mock ignores an argument, eliminate the argument construction. A real browser's WebGPU methods are native and cannot be inlined or elided. The browser also copies upload data and consumes descriptors. The 0.016 ms is therefore not evidence about a real browser replay, and it is not evidence about an embedded V8 with a native binding.

Does the benchmark undercount the real cost? Yes, for the JIT case, by an unknown but large factor. The jitless and interpreter cases are closer because the interpreter cannot optimize the mock work away, but they still omit the native binding and the upload copying. The iPhone 0.472 ms is the useful interpreter figure. The browser's 0.21 ms for 1,134 draws with JIT and native calls is a useful fast reference, not a substitute for the iPhone measurement.

### 7. Pass criteria

The study budget is about 4 ms on iPhone and about 8 ms on the target Android phone for replay plus scene update.

The paired replay alone is 0.498 ms on iPhone, 12.5 percent of 4 ms. It is 1.147 ms on the Galaxy S24 and 1.177 ms on the Pixel 9, 14.3 and 14.7 percent of 8 ms. The replay is not the likely bottleneck.

The four-integer hook adds 0.503 ms on iPhone, 1.070 ms on the S24 and 1.185 ms on the Pixel. Replay plus hook is 1.001, 2.217 and 2.362 ms, or 25.0 percent of 4 ms and 27.7 to 29.5 percent of 8 ms.

The real WebGPU marshalling, the scene update, first-use pipeline and shader work, and GPU time are unmeasured. The largest unknown is the scene update. Browser data on an M5 Max with a JIT shows update, transform, and record phases from 0.02 ms to 2.4 ms depending on the scene. An interpreter on a phone can be slower. The real binding is higher than the four-integer hook: the frame has 41 descriptor calls, 114 bind group entries and 172 KB of uploads that the hook does not convert.

The headroom after replay plus hook is 3.00 ms on iPhone and 5.6 to 5.8 ms on Android. The pass criteria are not met until the real binding and the scene update are measured.

### 8. Traceability

The artifact hashes are consistent:

- Bundle: 581,028 bytes, SHA-256 `5beec6de2f7148a80ba1bd57d6c991de2b142fc5020605c02ee23821c6bd7c2c`. The same bytes are inside the iOS IPA and the primary Android APK.
- iOS IPA: `ce0923c317b0dfb4646e195c6283bb218b5102b3493a89e346fc553cc0989eed`, matching `runner/apps.json` and the result records.
- Primary Android APK: `4f5f1650df0501de53246eb5a2e8d4b3d2f2bc7a64da39042e29c86c025de57b`, 27,060,712 bytes, engine r294992, with the canonical asset. The local APK now hashes the same value; an earlier local hash `e706bc11...` was transient and was not uploaded.
- Cross-check Android APK: `26276e2f1885df1086f4f81491b82b9ed9cc96a45bdf959a9935869965e9aeda`, 7,226,104 bytes, engine r250231, with the ES2017-downleveled asset `bb098b2d...` at 599,991 bytes. The old APK is not on disk, so this hash rests on the record. It is in a separate labelled file.
- Replay matrix commit: `3b832509241ed69b95572592c88c3c783a1760df`, the checkout HEAD when the replay results were recorded. The binding run is at `1ca31215...`; the Android binding rows keep `23d82e92...`.
- Binding run pins: bundle `8719a14c...`, iOS app `0cc54324...`, Android app `72f34bcb...`.

The Android device logs carry `H2META` with `jit: false`, the full `H2RESULT` object, 1,425 commands, 614 draws, and no error line. The runner's source is `device-log`. The primary records name the uploaded app hash and the canonical asset hash. The r250231 records carry the downleveled asset hash and a note that they are not the primary matrix.

The iOS records carry `source: screen` and the compact summary. The iOS README explains that App Automate's iOS device log omits the app's own NSLog line, so the screen is the intended path. The summary values match the app schema and the expected counts. There is no evidence of a placeholder: the old placeholder was about 4 KB, while the embedded bundle is 581 KB and the result reports the real workload.

The defects are documentary and timing-related:

- The iOS artifact session started at `2026-12-01T15:47:06.790Z`, but `runner/apps.json` records the iOS upload at `2026-12-01T15:47:32.068Z`. The runner notes say the iPhone record is the iOS worker's earlier run, reused as directed, so the order is explained by reuse rather than a new upload. The record should say that more plainly.
- The worker reports contradicted each other about the final Android build. One said the r250231 downlevel build was final; the current `runner/results.json` and `notes/h2-android.md` make the r294992 exact-bundle build `4f5f1650` primary and the r250231 build a cross-check. The PR must use the current records, not the earlier report.
- The local Android APK hash churned through `e706bc11...`; the current local APK matches the uploaded `4f5f1650...`. A result must name the uploaded hash, not a local file that was never uploaded. The current record does.
- The emulator logs on disk are the older r250231 build, while `android/README.md` reports r294992 emulator figures whose logs are not saved. Save the new logs or mark those figures as reported.
- `notes/h2-replay.md` still says the on-device measurements are not done. It is stale.
- `ios/README.md` points to `artifacts/results-device-matrix-2026-12-01.json`. That file exists but records the older r250231 Android app and the downleveled bundle. The primary matrix is `runner/results.json`. Update the pointer or the file.
- The primary Android app embeds the canonical bundle, so the downlevel caveat does not apply to it. The r250231 cross-check app uses the downleveled copy, but the old APK is not on disk. Keep that distinction in the PR and rebuild the old APK if its asset hash needs verification.
- `results-node.json` says the best run is an upper bound under load. The least-interfered run is the closest to the true figure, not an upper bound.

### 9. PR language

The PR may say this:

> Measured the H2 draw-list replay on real devices. On iPhone 17 (iOS 26), using in-process JavaScriptCore without a JIT, the engine's real `WebGPUBackend.replay` processed a synthesized 1,425-command frame with 614 draws and 172 KB of uploads against a mock GPU in 0.498 ms median over 900 measured frames. On Galaxy S24 and Pixel 9 with JavaScriptCore r294992 and JIT off, the paired replay took 1.147 ms and 1.177 ms median. A four-integer native-call hook added 0.503 ms on iPhone 17, 0.499 on iPad, 1.070 on Galaxy S24 and 1.185 on Pixel, or 346, 343, 735 and 814 ns per call. The hook measures one native crossing per hooked mock GPU method. It does not pass or marshal WebGPU objects, bind group entries, render pass descriptors, texture or buffer descriptors or data views, so the real binding cost is higher. The replay plus hook is 1.001 ms on iPhone and 2.217 and 2.362 ms on the Android phones, not a frame time. An older r250231 build with a downleveled copy of the same bundle gives 1.176 ms and 1.394 ms median as a replay cross-check. The result measures the JavaScript replay and the four-integer hook. It excludes the real WebGPU marshalling, the scene update, first-use shader and pipeline work, texture streaming, upload copying, GPU and driver time, and presentation. The workload is synthesized; it has more draws than the recorded Creek frames (87 to 358; 149 on the phone High run) but about ten times fewer instances (606 against 5,990), so its command mix is a judgement call. The mock counts calls and does no GPU work. The result is not a frame time and it does not show that the 4 ms iPhone or 8 ms Android budget is met.

The PR must not say:

- "H2 costs 0.50 ms per frame", "the frame budget is met", "60 fps is assured", or any frames-per-second figure derived from the replay.
- "The native binding is measured." Only a four-integer hook is measured; the real WebGPU marshalling is not.
- "The native binding is negligible." The hook alone adds 0.503 ms on iPhone and 1.070 to 1.185 ms on the Android phones; the real binding is higher.
- "The binding costs 0.5 ms on iPhone or 1.1 ms on Android." Those are the hook figures, not the binding.
- "The native hook includes WebGPU object or descriptor marshalling." It does not; it passes four integers.
- "The iPhone frame costs 1.00 ms." That is the replay plus the hook, not a frame.
- "The workload is representative of Creek." It is synthesized, heavier on draw count and about ten times lighter on instancing.
- "The 7,261 triangles and 606 instances are the whole frame." They exclude the eight indirect draws.
- "The Android JIT label is proof that the JIT engaged." The app reports the requested mode. The integer probe is the evidence.
- "`JSC_useJIT=false` is proven to disable the JIT on the phone." The setting is requested. The new integer probe supports the requested state, but no independent query proves it.
- "The mock validates the commands." It counts them.
- "The browser replay is 0.16 ms." That figure is a different scene and, in one record, total CPU rather than a replay phase.
- "The Node JIT result stands for an embedded V8 on Android." The mock calls are inlinable JavaScript; a native binding changes the cost.
- "The earlier r250231 phone figures are the final Android matrix." They are a labelled cross-check; the r294992 exact-bundle records are primary.
- "The primary Android app uses a downleveled bundle." It embeds the canonical bundle. The r250231 cross-check app is the downleveled one.
- "The emulator figures are the phone results." The emulator is not a phone, and the logs on disk are the older build.

## Corrected interpretation of the numbers

| Measurement | Value | What it is | What it is not |
| --- | --- | --- | --- |
| Node 22.19.0, V8 JIT | 0.016 ms median, 0.105 p95 | Pure-JS mock replay, 614 draws, 1,425 commands | Not a browser or embedded-V8 replay with a native binding |
| Node 22.19.0, `--jitless` | 0.337 ms median, 0.353 p95 | V8 interpreter proxy | Not JavaScriptCore and not the iPhone |
| iPhone 17, JSC no JIT (earlier bundle) | 0.472 ms median, 0.561 p95 (primary record and artifact) | Real in-process JSC replay over the mock | Not a frame; no binding, update or GPU |
| iPad Pro 13 2025, JSC no JIT (earlier bundle) | 0.458 ms median, 0.600 p95 | Same case on a tablet | Tablet, not a phone |
| Android emulator, r250231 logs on disk | 0.708/2.403 no-JIT; 0.223/0.998 JIT | Old emulator build, logs on disk | Not a phone, not the primary |
| Android emulator, r294992 notes | 0.604/1.778 no-JIT; 0.208/0.908 JIT | Reported in `android/README.md` | No matching logs saved; not the primary |
| Galaxy S24, exact bundle r294992 (earlier bundle) | 1.009/1.075 | Primary phone | Not a full frame |
| Pixel 9, exact bundle r294992 (earlier bundle) | 1.157/1.771 | Primary phone | Not a full frame |
| Galaxy S24, r250231 downlevel | 1.176/1.596 | Cross-check | Not the primary |
| Pixel 9, r250231 downlevel | 1.394/1.792 | Cross-check | Not the primary |
| Four-integer native hook (paired `8719a14c` run) | +0.503 iPhone, +0.499 iPad, +1.070 S24, +1.185 Pixel; 346/343/735/814 ns/call | One generic native call per hooked mock method | Not the WebGPU binding; no object or descriptor marshalling, no GPU |

The iPhone replay plus four-integer hook is 1.001 ms, leaving 3.00 ms of the 4 ms budget. The S24 and Pixel are 2.217 and 2.362 ms, leaving 5.8 and 5.6 ms of 8 ms. The remaining unknowns are the real WebGPU marshalling and the scene update. The four-integer hook is not the full binding.

The iPhone result is credible. The Android emulator result is credible as an emulator result and should not be presented as a phone result. The primary Android phone results are the exact-bundle r294992 runs. The r250231 phone results are the conservative cross-check.

The workload is heavier than Creek on draw count but about ten times lighter on instancing. The replay figure is pessimistic for a draw-count-only comparison and optimistic for the instancing work; it is not a Creek scene-update figure. The omitted parts are the risk.

## Native-call proxy: four-device results

The binding run adds a `__h2NativeCall` hook to every mock GPU method. The hook takes an op id and up to three numbers, returns a number, and the harness adds the return to a sink. It is a four-integer call. It does not pass or marshal a WebGPU object, a bind group entry, a render pass descriptor, a texture or buffer descriptor, a data view or a buffer handle. It is not a real WebGPU binding.

The run uses the frozen bundle `8719a14c...` (590,843 bytes), the hardened iOS app `0cc54324...` (84,926 bytes) and the uploaded Android app `72f34bcb...` (27,060,712 bytes). All four sessions are in `runner/results-binding.json`, and the runner accepted all four.

| Device | Replay p50 | With hook p50 | p95 with hook | Delta | ns/call |
| --- | ---: | ---: | ---: | ---: | ---: |
| iPhone 17 | 0.498 | 1.001 | 1.129 | +0.503 | 346 |
| iPad Pro 13 2025 | 0.451 | 0.950 | 1.001 | +0.499 | 343 |
| Galaxy S24 | 1.147 | 2.217 | 2.366 | +1.070 | 735 |
| Pixel 9 | 1.177 | 2.362 | 2.445 | +1.185 | 814 |

The replay values are the paired JS-only modes from the same run, not the earlier `5beec6de` figures. Both modes report 1,425 commands, 614 draws and zero skipped draws. The native mode reports 1,455 hook calls per frame. The per-repeat medians are flat on the phones: iPhone JS 0.498/0.509/0.475 and native 0.973/1.011/1.007; iPad JS 0.445/0.464/0.450 and native 0.940/0.957/0.948; S24 JS 1.166/1.127/1.153 and native 2.205/2.235/2.191; Pixel JS 1.166/1.167/1.197 and native 2.360/2.377/2.354. The JS-first order effect is small here. It was larger on the emulator.

The sink values are deterministic. The iOS sink is `534,356,778,750` on both iPhone and iPad. The iOS block returns the sum of four arguments plus its own counter. The counter increments once per hook call through setup, warm-up and measurement. The identical sink on both devices means the call sequence and the call count up to the measured frames are identical. The Android sink is `698,644,500` on both S24 and Pixel. The Android callback returns the sum of the arguments without a counter. The identical sink on both devices means the measured argument sum is identical. Both Android records also report `nativeCallTotal` 1,440,834, which proves the total hook count is identical. The cross-platform sinks differ because the two host functions differ, not because the workload differs. Equal iOS and Android sinks would be suspicious; they are not equal.

The 1,455 count is the old 1,453 plus `createCommandEncoder` and `finish`. Both modes' `gpuCallsPerFrame` maps sum to 1,455, and the native map's `nativeCalls` is 1,455. The Android `nativeCallTotal` 1,440,834 is 384 setup calls plus 990 frames (three repeats of 30 warm-up and 300 measured) times 1,455. The hook cannot be optimised away: the callback is native, its return feeds the sink, the sink is non-zero, and the per-method map matches the total. The hook fires once per hooked mock method.

The accepted flags are justified for the checks the runner makes: both modes present, 300 frames, JS `native: false` with zero calls and zero sink, native `native: true` with 1,455 calls and a positive sink, 1,425 commands, 614 draws and zero skipped draws, and the `gpuCallsPerFrame` sum of 1,455 when the full map is present. The hardened iOS rows are accepted, both from the screen: iPhone 0.498 to 1.001 and iPad 0.451 to 0.950, both with sink `534,356,778,750`, 1,455 calls, 1,425 commands, 614 draws and zero skipped. The iOS record now pins the hardened app `0cc54324...` (84,926 bytes); the earlier `6a05352f...` sessions are replaced. The Android local APK matches the uploaded `72f34bcb...`. The top-level and iOS rows carry the binding commit `1ca31215...`; the Android rows keep `23d82e92...` because they were not rerun. The accepted flags still do not verify the app hash or the embedded bundle; that check is manual.

What the delta bounds:

- The hook cost: 346 and 343 ns per call on the two iOS devices, 735 and 814 ns per call on the two Android phones. The four-integer hook adds 0.503, 0.499, 1.070 and 1.185 ms per frame.
- The iPhone replay plus hook is 1.001 ms, 25.0 percent of the 4 ms budget. The S24 and Pixel are 2.217 and 2.362 ms, 27.7 and 29.5 percent of the 8 ms budget. The remaining headroom is 3.00 ms on iPhone and 5.8 and 5.6 ms on Android.
- The real WebGPU binding is not measured. The frame has 41 descriptor calls, including six bind groups with 19 entries each, five render pass descriptors, 13 buffer writes with data views and two texture writes. It has 114 bind group entries and 172 KB of uploads. The numeric hook does not convert any of them. It also omits the two per-frame `GPUBuffer.mapAsync` calls, the read `getMappedRange` and `unmap`, validation, per-method dispatch, command recording and GPU time. The real binding is higher than the hook.
- The hook is a crossing estimate. If the real binding costs two to four times the hook per call, the iPhone binding is about 1.0 to 2.1 ms, leaving 1.5 to 2.5 ms of the 4 ms budget for the scene update. The pass is not proven.

Severity of the binding findings:

- High: the delta is the cost of adding a hook to the mock, not the cost of a real binding replacing it. It includes harness bookkeeping and excludes object and descriptor marshalling.
- High: 1,455 is the hooked surface, not all native crossings. The two per-frame `mapAsync` calls and the read `getMappedRange` and `unmap` are not hooked.
- Resolved: the earlier `6a05352f` build could drop `nativeCallSink` when the line exceeded 900 bytes. The hardened `0cc54324` build keeps a fixed field list that includes the sink and checks the widest summary against the cap, so the truncation risk is fixed. The earlier sessions were unaffected because their line was about 870 bytes and the sink was present.
- Medium: the hardened compact summary omits the `native` flag, which the runner's `modeProblems` requires. The runner read the full JSON from the screen for these rows, so the accepted rows carry `native` and passed. A summary-only parse would fail; add the flag or infer the mode from the `mode` label.
- Medium: the four-integer signature undercounts arguments and descriptors. `drawIndexed` drops two numbers, `setViewport` drops three, `setScissorRect` drops one, and the descriptor calls pass counts rather than objects.
- Medium: the call ids are still unused by the hosts. The runner now checks the `gpuCallsPerFrame` sum when the full map is present, and the iOS full JSON and the Android results carry it, so these rows were checked. The per-method distribution is not checked against the expected map, and the compact summary drops the map. A missed hook on one method could hide behind a duplicate on another.
- Medium: the `native` default turns a JS-only run into native mode when the hook is installed. The `runModes` wrapper and the runner flag checks keep the current results safe; the default is still a footgun.
- Medium: the modes always run JS first. The phone per-repeat data is flat, so the effect is small; the emulator showed a larger cold-start effect.
- Low: the host callback adds an atomic or counter increment, argument conversion and a generic callback. The per-call figure is a proxy, not the cheapest possible binding.
- Low: the new bundle is not the old baseline. Use the paired JS-only mode, not the earlier `5beec6de` figures.

## Android JIT pass

The same Android APK ran with the JIT requested through an intent extra. The app reports the requested mode as `android-jsc-jit` or `android-jsc-nojit`, and the runner rejects a mode whose label differs from the expected one, so a launch that ignores the extra fails rather than passing as a JIT run. The label comes from the requested mode, not from an independent JSC query. The app's integer probe, logged after the benchmark, separates the modes and supports the label.

| Device | Replay p50 | With hook p50 | Delta | ns/call |
| --- | ---: | ---: | ---: | ---: |
| Galaxy S24 | 0.295 | 1.195 | +0.900 | 619 |
| Pixel 9 | 0.573 | 1.391 | +0.818 | 562 |

Both modes report 1,425 commands, 614 draws, zero skipped draws and 300 frames, and every per-method map sums to 1,455. The JIT lowers the replay by 3.9 times on the S24 and 2.1 times on the Pixel, and the per-call cost falls from 735 to 619 ns on the S24 and from 814 to 562 ns on the Pixel. The replay plus the calls is 1.195 and 1.391 ms, about 15 and 17 percent of the 8 ms Android budget, against 28 and 30 percent with the JIT off. The iPhone has no JIT, so its 1.001 ms interpreter figure remains the harder constraint.

The JIT rows are in `runner/results-binding-jit.json`. The no-JIT matrix in `runner/results-binding.json` is unchanged and stays the primary Android matrix. The sessions are one run per device, so variance is not characterized.

## Limitations the PR must state

1. The measurement is the JavaScript draw-list replay against a mock GPU. It is not a frame time.
2. The real WebGPU object and descriptor marshalling, the scene update, the Rust core, GPU and driver time, presentation, and frame pacing are outside it. The four-integer native hook is measured separately.
3. The workload is synthesized. It has more draws than the recorded Creek frames (87 to 358; 149 on the phone High run) but about ten times fewer instances (606 against 5,990), so its command mix is a judgement call. Its triangle and instance counts exclude the indirect draws.
4. The shaders are stubbed at permutation zero. Pipeline creation and first-use shader loading are outside the steady frame.
5. The mock no-ops GPU calls, does not validate them, does not copy direct upload data, and does not complete the readback maps.
6. The iPhone result uses in-process JavaScriptCore without the JIT. The no-JIT state rests on the platform rule and the entitlement check, not on a runtime query.
7. The primary Android no-JIT state is requested with `JSC_useJIT=false`, and the JIT state with an intent extra. The r294992 integer probe supports both; the float probe does not. The phone JIT case is measured, but the app reports the requested mode and no independent query proves it.
8. The Android emulator is not a phone. The emulator logs on disk are the older r250231 build. The primary phone matrix is no-JIT; the phone JIT rows are a separate record.
9. The iPhone result is read from the screen. The binding record's `raw` is the full JSON, so the per-call maps are captured there; the app's log line is the compact summary.
10. The Node JIT figure is a pure-JS mock result. It is not a browser result and not an embedded-V8-with-binding result.
11. One host and one session for the Node reference; one run per mode for the emulator; one run per phone. Run-to-run variance is not fully characterized.
12. The primary Android app uses JavaScriptCore r294992. The r250231 cross-check uses an older engine and a downleveled bundle. The two builds differ in both engine and syntax, so they are not a controlled engine comparison.
13. The local Android APK hash churned through `e706bc11` before the current `4f5f1650`. The result records name the uploaded hash, not a local build.
14. The bundle is unminified. A production build can change interpreter and JIT behavior.
15. The native-call proxy passes an op id and up to three numbers. It does not marshal bind group entries, render pass descriptors, texture or buffer descriptors, data views, buffer handles or GPU objects. It is not a real WebGPU binding.
16. The four-integer hook adds 0.503 ms on iPhone, 0.499 on iPad, 1.070 on S24 and 1.185 on Pixel. The real binding is higher and unmeasured. The 1,455 count is the hooked surface; the two per-frame buffer map calls and the read getMappedRange and unmap are not hooked.
17. The top-level and iOS rows carry the binding commit 1ca31215; the Android rows keep 23d82e92 because they were not rerun. Use the bundle and app hashes. The hardened iOS app is 0cc54324; the earlier 6a05352f sessions are replaced. The artifact copy is `artifacts/H2Bench-summary-hardening-2026-12-02.ipa`; the build path has the same file.
18. The earlier iOS compact summary could drop `nativeCallSink` above 900 bytes. The hardened build keeps the sink and checks the cap, so that risk is fixed; the earlier sessions were unaffected. The hardened summary omits the `native` flag; the runner read the full JSON for these rows, so they passed. A summary-only parse would fail; add the flag or infer it from the mode.
19. The paired JS-only replay for the binding run is 0.498/1.147/1.177 ms, not the earlier 0.472/1.009/1.157 figures.
20. The primary phone binding matrix is no-JIT. The JIT rows are separate and rest on the app-reported mode label and the integer probe.

## Next measurement for a full H2 frame

1. Real binding marshalling. The four-integer hook is measured. Next, build a JSC host that passes real WebGPU objects and descriptors (bind group entries, render pass descriptors, buffer and texture descriptors, data views) to native functions that consume them. Measure the conversion on iPhone 17, Galaxy S24 and Pixel 9. The current hook is only a crossing estimate.
2. Scene update. Run the engine's real sketch update, transform, batch, cull and draw-list recording for a Creek-like scene on the same JSC runtime, or instrument a full native host. Report the phase times separately.
3. Integrated frame. Measure update, recording, replay, binding and submit in one loop on device, with a real GPU. Report p50, p95, CPU and GPU, and separate the first frame with pipeline and shader creation from the steady state.
4. Android JIT variance. Use the exact-bundle r294992 build and its intent extra. Run each mode at least twice and add an independent mode query.
5. Captured workload. Replace the synthesized list with a captured Creek frame, or record the Creek draw count, command mix and source in the repository. Fix the indirect buffer's argument words and report the full triangle and instance counts.
6. Full iOS result. The binding record's `raw` is the full JSON. Add a file or XCUITest log copy so the result does not depend on parsing the screen.

## Defects in the harness and the apps

Harness:

- `harness.ts:293` ignores bind group entries; V8 can eliminate the entry construction. The Node JIT number is optimistic beyond the general mock caveat.
- `harness.ts:306-321` returns one shared pipeline object; pipeline layout queries are not exercised.
- `harness.ts:475-476` forces `indirect.copying = true` through a private-field cast. It works, but the app and the benchmark should pass the option explicitly.
- `harness.ts:72-89` installs an iPhone `navigator` in every runtime. On Android this forces Apple's indirect-copy path, which the real Android host does not need. It is conservative, but the result JSON does not record it.
- `harness.ts:553-555` reports `gpuCallsPerFrame` and backend counts from the last repeat only, not from all 900 samples. The timings cover all samples; the counts do not. Document this or aggregate.
- The per-frame `writeBuffer` and `copyBufferToBuffer` counts are 12.997 and 10.003 because one measured frame took the staging route. The result looks like a bug and needs a note or integer rounding with the frame count.
- The two `READ_BUFFER` maps per frame do not drain during the synchronous loop. The read pool never recycles, and the read completion cost is excluded while the promise allocation is included. Set a read sink and drain the microtasks between frames, or use a synchronous mock map.
- `queue.writeBuffer` copies no bytes, so the direct upload path's data movement is excluded.
- The indirect buffer sets every word to 36 (`tools/make-workload.ts:316`). The frame's stated instance and triangle counts exclude the indirect draws. Correct the data and the counts.
- The old r250231 JIT probe in `android/app/src/main/assets/jit-probe.js` did not separate the modes. The new r294992 integer probe separates them, 37.0 ms no-JIT against 11.2 ms JIT; the float probe does not, 15.2 against 14.0. Keep the integer probe and do not present the float probe as a mode check.
- `results-node.json` calls the best run an upper bound under load. It is the least-interfered run, not an upper bound.

Binding proxy:

- The proxy passes four integers and no objects. It does not convert the 41 descriptor calls, the 114 bind group entries or the 172 KB of uploads. The delta is the hook cost, not the binding cost.
- The 1,455 count omits the two per-frame `GPUBuffer.mapAsync` calls and the read `getMappedRange` and `unmap`. A real binding has more crossings.
- The call ids are unused; the runner checks the `gpuCallsPerFrame` sum when the full map is present, but not the per-method distribution; the compact summary drops the map. Add the distribution check and a compact call total.
- The top-level and iOS rows carry the binding commit `1ca31215`; the Android rows keep `23d82e92` because they were not rerun. Use the bundle and app hashes as the pins.
- The hardened iOS app `0cc54324` is the uploaded one; the earlier `6a05352f` sessions are replaced. The local build path matches `0cc54324`, and the artifact copy is `artifacts/H2Bench-summary-hardening-2026-12-02.ipa`.
- The runner's accepted flags check the two-mode counters, not the app hash or the embedded bundle. The bundle is recorded but not verified; add a hash check.
- The earlier iOS build could drop `nativeCallSink` above 900 bytes. The hardened `0cc54324` build keeps the sink and checks the cap, so that risk is fixed and the earlier sessions were unaffected. The hardened summary omits the `native` flag; the runner read the full JSON for these rows, so they passed. A summary-only parse would fail; add the flag or infer it from the `mode` label.
- The `native` default turns a JS-only run native when the hook is installed. `runModes` and the flag checks keep the current results safe.
- The modes run JS first. The phone per-repeat is flat, but alternate the order for a tighter delta.

Apps and docs:

- The worker reports contradicted each other about the final Android build. One called the r250231 downlevel build final; the current records and `notes/h2-android.md` make the r294992 exact-bundle build `4f5f1650` primary and the r250231 build a cross-check. The PR must use the current records.
- The local Android APK hash churned through `e706bc11` and now matches the uploaded `4f5f1650`. A result must name the uploaded hash; the current records do.
- The emulator logs on disk are the older r250231 build. `android/README.md` reports r294992 emulator figures whose logs are not saved. Save the logs or mark the figures as reported.
- The primary Android app embeds the canonical bundle; the r250231 cross-check app embeds the downleveled copy. Keep that distinction and do not apply the downlevel caveat to the primary.
- `bench/native-h2/README.md` now reports the paired binding-run budget shares. The earlier 14.7 to 17.4 percent line came from the original replay records, and the emulator-probe wording is updated.
- `android/README.md:165` says the mock device "validates and counts" GPU calls. It counts only, as the replay README and the current top README say.
- `notes/h2-replay.md` is current; `notes/h2-runner.md` is current.
- `ios/README.md` labels `artifacts/results-device-matrix-2026-12-01.json` as the earlier JS-only matrix and points the binding result at `artifacts/results-binding-2026-12-02.json`. The matrix file also holds the older r250231 Android rows, so the label matters.
- The iOS app logs only the compact summary. The binding run captured the full JSON from the screen, but a file or test-log copy would be more robust.
- The iOS artifact session time predates the recorded upload time. The runner notes explain it as the reused iPhone run; state that in the record.
- `tests/pages/creek-cascade-share.ts:4,44` documents `?without=grass`, but the Creek sketch only reads `plants`, `water` and `fog` (`examples/showcase/creek/sketch.ts:147`). A run with `?without=grass` removes nothing, so both sides of the movers-versus-still-casters comparison draw the same scene. The working switch is `?without=plants`. This is outside the H2 PR scope; fix it where the test page is owned.
- The top README and replay README now cite the recorded 87 to 358 draws and the phone High run. The untracked `notes/h2-replay.md` is updated locally.

## Reproduction

I ran `node-worker.cjs` directly so that the recorded `results-node.json` was not overwritten:

```
node node-worker.cjs repro-jit /tmp/h2-repro-jit.json 300 30 3
node --jitless node-worker.cjs repro-jitless /tmp/h2-repro-jitless.json 300 30 3
```

Host load was 3.89, 6.69 and 8.20 at the start. Results:

| Mode | Median | p95 | Mean | Per-repeat medians |
| --- | ---: | ---: | ---: | --- |
| JIT | 0.016 | 0.102 to 0.104 | 0.031 to 0.032 | 0.017, 0.016, 0.016; 0.017, 0.017, 0.016 |
| `--jitless` | 0.334 to 0.335 | 0.349 | 0.335 to 0.336 | 0.333 to 0.335 flat |

The recorded figures reproduce. The JIT median is stable at 0.016 ms. The jitless median is 0.334 to 0.335 ms, slightly below the recorded 0.337 ms. The recorded run had load 5.83, 16.86 and 11.25; this run had less load. The jitless result did not move much, so the shared host did not inflate the recorded jitless figure enough to change the interpretation.

The harness allocates the sample array once per repeat. The engine still allocates bind group entries and read objects in the steady frame, as the real replay does. The undrained read promises described above keep the read pool from recycling and add per-frame allocation that a real event loop would avoid.

## Bottom line

The replay measurement is real, reproducible, and useful. The four-integer hook adds 0.503 ms on iPhone and 1.070 to 1.185 ms on the Android phones, so replay plus hook is 1.001 ms on iPhone and 2.217 to 2.362 ms on Android. The real WebGPU object and descriptor marshalling and the scene update are the larger unknowns. The PR must present a replay cost and a hook cost, with the mock and workload limits, and must not present the hook as the binding or the result as a frame time.
