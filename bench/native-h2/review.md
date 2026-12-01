# H2 native replay measurement: adversarial review

Date: 2026-12-01. Scope: the replay benchmark, the iOS and Android apps, the runner, the recorded results, and the notes. I read the code and result files, unzipped the app packages, checked the engine source at commit `3b83250`, and re-ran the Node worker in both modes on the review host.

The short answer: the replay measurement is real and the numbers reproduce, but the result is a replay cost, not a frame cost. The mock is a lower bound by construction and not a fair model of the native binding. The workload is synthesized and conservative on draw count, not representative in the full sense. The iPhone result is the real H2 interpreter case and is plausible. The primary Android records are the exact-bundle r294992 phone runs. The older r250231 phone runs, with a downleveled bundle, are a labelled cross-check. The emulator logs on disk are the older build and are not the primary.

## Claim table

| # | Claim | Verdict | Evidence |
| --- | --- | --- | --- |
| 1 | The bundle runs the engine's real `WebGPUBackend.replay`, not a synthetic stand-in. | CONFIRMED | The harness imports `packages/engine/src/gpu/webgpu/backend.ts`; the bundle contains `class WebGPUBackend` and a `replay` loop that matches the engine source; the shader stub changes only pipeline creation, which is in the unmeasured setup list. |
| 2 | The mock GPU is a fair lower bound; a no-op call model is enough to judge the 4 ms budget. | REFUTED as "fair"; CONFIRMED only as a lower bound by exclusion | The mock no-ops about 1,450 calls per frame, including about 1,410 numeric pass calls and about 40 descriptor calls. It excludes the JS-to-native binding cost, upload copying, descriptor conversion, readback completion, and GPU work. The 3.53 ms left on iPhone is enough only if the binding stays below roughly 1.5 to 2 microseconds per call, before the scene update. |
| 3 | The workload is representative: 614 draws against Creek's 164 to 320. | UNCERTAIN; conservative on draw count, not representative in the full sense | The lists are synthesized, not captured. The frame has no pipeline creation, no first-use shader load, no image or mip upload, no texture streaming, and no scene update or draw-list recording. The 7,261-triangle and 606-instance figures exclude the eight indirect draws. Creek's recorded draw range is asserted but not recorded in the repository. |
| 4 | The iPhone result is the real H2 case: in-process JavaScriptCore, no JIT, no WKWebView. | CONFIRMED | `BenchmarkRunner.swift` creates a `JSContext` on a background queue; the binary links `JavaScriptCore.framework`, not WebKit; the entitlements have no `dynamic-codesigning`. The result reports 1,425 commands, 614 draws and 900 samples, and the embedded bundle hash matches the canonical bundle. The 0.472 ms is 1.4 times Node `--jitless`; the simulator JIT result is 22.5 times faster, close to V8's 21 times JIT-to-jitless ratio. |
| 5 | The Android result is valid; the emulator is not a phone. JSC_useJIT=false disables the JIT. | REFUTED as the primary; CONFIRMED for the exact-bundle phone results | The primary Android records are the r294992 exact-bundle build (`4f5f1650`): Galaxy S24 1.009 ms p50 and 1.075 p95; Pixel 9 1.157 and 1.771, from the device log, with `jit: false`, 1,425 commands, 614 draws and 0 skipped. The r250231 build (`26276e2f`, downleveled bundle `bb098b2d`) gives 1.176/1.596 and 1.394/1.792 and is a labelled cross-check only. The emulator logs on disk are the older r250231 build and are not the primary. |
| 6 | The Node JIT figure is 10 times faster than the browser's 0.16 ms replay; explain the gap and whether the benchmark undercounts. | CONFIRMED there is a gap; REFUTED that the two figures are comparable | The 0.16 ms figures are not a like-for-like replay. One is total CPU for a 70-draw scene; the other is a replay phase for a 2-draw scene with 4.8 MB of uploads. The browser's replay phase is 0.04 to 0.21 ms for 100 to 1,134 draws. The Node JIT figure is a pure-JS mock that V8 can inline and partly eliminate. It undercounts the real browser replay. |
| 7 | The pass criteria are not met yet. | CONFIRMED | The replay alone is 11.8 percent of the 4 ms iPhone budget and 12.6 to 14.5 percent of the 8 ms Android budget. The scene update, native binding, first-use work, and GPU time are unmeasured. The pass cannot be claimed from this data. |
| 8 | Traceability is consistent; no placeholder result contaminated the runs. | CONFIRMED, with build churn | Bundle `5beec6de`, IPA `ce0923c3`, primary Android APK `4f5f1650` (27,060,712 bytes, r294992), cross-check APK `26276e2f` (r250231, downleveled bundle `bb098b2d`), commit `3b83250`. The primary apps embed the canonical 581,028-byte bundle. Android results come from the device log with full counts and name the uploaded app hash. The r250231 records are in a separate labelled file. No placeholder result is present. The local APK hash churned through `e706bc11` and now matches the uploaded `4f5f1650`. |
| 9 | The PR can claim a measured H2 replay cost, not a measured H2 frame. | CONFIRMED | The statement and the forbidden statements are set out below. |

## Claim detail

### 1. Real replay path

`bench/native-h2/replay/src/harness.ts:5` imports `WebGPUBackend` from the engine source. The bundle has the class at `replay/replay-bench.js:3247` and the loop at `:4212`. The bundled loop matches `packages/engine/src/gpu/webgpu/backend.ts:1579`, including the accept and skip rules, the indirect-copy path, the staging route, the bind group epoch, and the counters.

The shader stub is a module substitution. `tools/build-replay.ts:25` maps `generated/shaders` to `replay/src/shaders-stub.ts`. The harness also passes its own shader proxy as the fourth backend argument, so the pipeline templates resolve through that proxy. Pipeline creation happens in the setup list: three render pipelines and one compute pipeline (`tools/make-workload.ts:183-226`). The steady frame has no pipeline command, and `pipelinesPerFrame` is 0. The shader text is never read in the steady frame, and `skippedDrawsPerFrame` is 0, so the mock pipelines are present.

The caveat is the one the README gives. The pipeline objects and shader modules are stubs. The steady replay sees the mock pipeline handle, not a compiled pipeline. The pipeline layouts and descriptors are built by the real `Pipelines` code from code-defined layouts, so bind group creation uses the real layout table. The cost of shader compilation and first-use pipeline building is outside the measurement.

### 2. Mock GPU as a lower bound

`harness.ts:173-341` defines the mock. Every pass method increments one counter. `createBindGroup` returns `{}` and ignores its entries (`:293`). `createRenderPipeline` and `createComputePipeline` return one shared object (`:306-321`). The queue's `writeBuffer` increments a counter and copies nothing (`:329`). The mock does no validation. The replay README says so, and the current top README says it counts calls and does no GPU work.

The per-frame call total from the result is 1,453. About 1,412 are pass calls that take numbers or nothing: setPipeline 9, setBindGroup 164, setVertexBuffer 604, setIndexBuffer 6, setViewport 2, setScissor 2, draw 1, drawIndexed 605, drawIndexedIndirect 8, dispatch 4, endRenderPass 5, endComputePass 2. About 41 take a descriptor or an array: createBindGroup 6, writeBuffer 13, writeTexture 2, beginRenderPass 5, beginComputePass 2, copyBufferToBuffer 10, copyTextureToBuffer 1, clearBuffer 1, submit 1.

The real binding must cross the JS-to-native boundary for each call and consume each argument. The benchmark adds none of that. It also does not copy the 171,940 upload bytes on the direct route; the staging route copies them only on the frames that choose it. It does not wait for the two readback maps per frame; their promises do not run during the synchronous frame loop.

How much room is left? The iPhone replay is 0.472 ms against a 4 ms budget, so 3.53 ms remain. A per-call cost of 0.1 microseconds adds 0.15 ms; 0.5 adds 0.73 ms; 1.0 adds 1.45 ms; 2.0 adds 2.91 ms. The binding and the scene update must both fit in the remaining time. The pass is not demonstrated until both are measured. The browser evidence suggests the low end is more likely: its real replay phase is 0.21 ms for 1,134 draws with JIT and native calls. That is not a JSC interpreter, but it shows that a native call per command is not automatically several milliseconds.

The phrase "fair lower bound" is wrong. The mock is a lower bound because it removes work. It is not a fair estimate of the missing work.

### 3. Workload representativeness

The counts are internally consistent. `workload.json` and `results-node.json` agree on 1,425 commands, 614 draws, 4 dispatches, 606 instances, 7,261 triangles, 171,940 upload bytes, 0 pipelines and 0 skipped draws. The frame command sum is 1,425. The GPU call counts show the 15 bundle draws and the 2 bundle setPipeline, setBindGroup, setVertexBuffer and setIndexBuffer calls. The draw count is 590 indexed draws, 8 indirect draws, 15 bundle draws, and 1 full-screen draw.

The workload is conservative on draw count. Creek's recorded frames are said to make 164 to 320 draws, so 614 is 1.9 to 3.7 times that. The comparison is asserted in `replay/README.md:89` and `notes/h2-replay.md:109`, but no result file in this worktree records the Creek figures or their source. That is a traceability gap.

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

The mix is a judgement call. The README says so. The correct claim is "plausible, and conservative on draw count", not "representative".

### 4. iPhone result

The app uses a plain `JSContext` on a global queue (`BenchmarkRunner.swift:70`). The binary links `JavaScriptCore.framework` and not WebKit. The entitlements contain only the application identifier, the team identifier, and `get-task-allow`. There is no `dynamic-codesigning` entitlement, so the app cannot use the JSC JIT on a device. The simulator run has the JIT and gives 0.021 ms; the device gives 0.472 ms. That 22.5 times ratio is close to the Node V8 JIT-to-jitless ratio of 21 times, which supports the no-JIT interpretation.

The result comes from the real bundle. It reports 1,425 commands, 614 draws, 225,024 workload bytes, 900 samples, 0 skipped draws and 0 pipelines. The IPA embeds `replay-bench.js` at 581,028 bytes with SHA-256 `5beec6de...`, the same as the canonical bundle. A placeholder could not produce these counts.

The 0.472 ms is plausible against Node `--jitless` 0.337 ms. The iPhone 17 is faster than the Android phones, and its interpreter is 1.4 times the V8 interpreter on an M5 Max. The final record and the earlier artifact both give 0.472 ms. A still earlier runner session gave 0.467 ms, so the run-to-run spread is about 1 percent. The iPad gives 0.458 ms.

Two qualifications. The result is read from the screen, not the device log, because App Automate's iOS log does not carry the app's NSLog line. The app's summary is what the screen shows, so this is app output, not a placeholder. But only the compact summary is captured. The full JSON with `gpuCallsPerFrame` and `commandsByOp` stays on the screen and is not saved. The app also does not directly report the JIT state; the no-JIT conclusion rests on the platform rule, the entitlements, and the simulator ratio.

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

The no-JIT to JIT ratio is 2.9 times on the r294992 emulator (0.604/0.208) and 3.17 times on the r250231 emulator. Both ratios are plausible for this call-heavy workload. A ratio alone is not proof of the mode; the integer probe is the better check. The phone runs are no-JIT only, so the phone JIT case is not measured.

What must be re-measured on the S24 and Pixel: the JIT mode with a reliable mode check, at least two fresh runs per mode for variance, the binding overhead, and the full frame. Use the exact-bundle r294992 build, not the cross-check. A second APK whose default is the JIT mode, or a runner intent extra, is needed.

### 6. The 10 times gap

The comparison is not like for like. There are two candidate sources for the 0.16 ms figure.

`bench/results/20261005-095055-bench.json` records a Chrome 154 run on the M5 Max for scene s4: `cpuMs` median 0.16, `ownWorkMs` 0.145, `updateMs` 0.015, `drawCalls` 70. That is total CPU per frame for a 70-draw scene, not a replay-only figure.

`bench/research/group-culling/results/medium-occlusion-bench/round1-forced-20261104-093345-bench/summary.json` records `render-worker.replay` at 0.16 ms for scene s1. That run has `drawCalls` 2 and `uploadBytes` 4,801,548. The same summary has replay 0.21 ms for 1,134 draws, 0.04 ms for 101 draws, and 0.08 ms for 112 draws. So the 0.16 ms is a real browser replay phase, but it is upload-dominated, not draw-dominated. It is not the same workload as 614 draws and 172 KB of uploads.

The Node JIT 0.016 ms is a pure-JS mock. The mock methods are monomorphic and tiny. V8 can inline them, keep the counters in registers, and, where the mock ignores an argument, eliminate the argument construction. A real browser's WebGPU methods are native and cannot be inlined or elided. The browser also copies upload data and consumes descriptors. The 0.016 ms is therefore not evidence about a real browser replay, and it is not evidence about an embedded V8 with a native binding.

Does the benchmark undercount the real cost? Yes, for the JIT case, by an unknown but large factor. The jitless and interpreter cases are closer because the interpreter cannot optimize the mock work away, but they still omit the native binding and the upload copying. The iPhone 0.472 ms is the useful interpreter figure. The browser's 0.21 ms for 1,134 draws with JIT and native calls is a useful fast reference, not a substitute for the iPhone measurement.

### 7. Pass criteria

The study budget is about 4 ms on iPhone and about 8 ms on the target Android phone for replay plus scene update.

The replay alone is 0.472 ms on iPhone, 11.8 percent of 4 ms. It is 1.009 ms on the Galaxy S24 and 1.157 ms on the Pixel 9, 12.6 and 14.5 percent of 8 ms. The replay is not the likely bottleneck.

The unmeasured pieces are the native binding, the scene update, first-use pipeline and shader work, and GPU time. The largest unknown is the scene update. Browser data on an M5 Max with a JIT shows update, transform, and record phases from 0.02 ms to 2.4 ms depending on the scene. An interpreter on a phone can be slower. The binding cost is smaller but not zero: about 1,450 calls per frame at 0.1 to 2 microseconds each is 0.15 to 2.9 ms.

The headroom on iPhone is 3.53 ms. That is enough for a modest binding and a modest scene update, and not enough for a large one. The Android headroom is 6.8 to 7.0 ms, so the Android pass is more likely, but the same unknowns apply. The pass criteria are not met until a combined frame is measured.

### 8. Traceability

The artifact hashes are consistent:

- Bundle: 581,028 bytes, SHA-256 `5beec6de2f7148a80ba1bd57d6c991de2b142fc5020605c02ee23821c6bd7c2c`. The same bytes are inside the iOS IPA and the primary Android APK.
- iOS IPA: `ce0923c317b0dfb4646e195c6283bb218b5102b3493a89e346fc553cc0989eed`, matching `runner/apps.json` and the result records.
- Primary Android APK: `4f5f1650df0501de53246eb5a2e8d4b3d2f2bc7a64da39042e29c86c025de57b`, 27,060,712 bytes, engine r294992, with the canonical asset. The local APK now hashes the same value; an earlier local hash `e706bc11...` was transient and was not uploaded.
- Cross-check Android APK: `26276e2f1885df1086f4f81491b82b9ed9cc96a45bdf959a9935869965e9aeda`, 7,226,104 bytes, engine r250231, with the ES2017-downleveled asset `bb098b2d...` at 599,991 bytes. The old APK is not on disk, so this hash rests on the record. It is in a separate labelled file.
- Commit: `3b832509241ed69b95572592c88c3c783a1760df`, matching the checkout HEAD.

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

> Measured the H2 draw-list replay on real devices. On iPhone 17 (iOS 26), using in-process JavaScriptCore without a JIT, the engine's real `WebGPUBackend.replay` processed a synthesized 1,425-command frame with 614 draws and 172 KB of uploads against a mock GPU in 0.472 ms median and 0.561 ms p95 over 900 measured frames. On Galaxy S24 and Pixel 9 with JavaScriptCore r294992 and JIT off, the same replay took 1.009 ms and 1.157 ms median. An older r250231 build with a downleveled copy of the same bundle gives 1.176 ms and 1.394 ms median as a cross-check. The primary Android app embeds the canonical bundle unchanged; the cross-check app embeds the downleveled copy. The result measures the JavaScript replay only. It excludes the native WebGPU binding, the scene update, first-use shader and pipeline work, texture streaming, upload copying, GPU and driver time, and presentation. The workload is synthesized and heavier in draw count than Creek's recorded 164 to 320 draws, but its command mix is a judgement call. The mock counts calls and does no GPU work. The result is a lower bound on the replay plus the omitted work, not a frame time, and it does not show that the 4 ms iPhone or 8 ms Android budget is met.

The PR must not say:

- "H2 costs 0.47 ms per frame", "the frame budget is met", "60 fps is assured", or any frames-per-second figure derived from the replay.
- "The native binding is negligible." It is unmeasured.
- "The workload is representative of Creek." It is synthesized and conservative on draw count only.
- "The 7,261 triangles and 606 instances are the whole frame." They exclude the eight indirect draws.
- "Android JIT is measured on a phone." The phone runs are no-JIT; the JIT case is measured only on the emulator.
- "`JSC_useJIT=false` is proven to disable the JIT on the phone." The setting is requested. The new integer probe supports the emulator no-JIT state; the phone JIT case is not measured.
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
| iPhone 17, JSC no JIT | 0.472 ms median, 0.561 p95 (primary record and artifact) | Real in-process JSC replay over the mock | Not a frame; no binding, update or GPU |
| iPad Pro 13 2025, JSC no JIT | 0.458 ms median, 0.600 p95 | Same case on a tablet | Tablet, not a phone |
| Android emulator, r250231 logs on disk | 0.708/2.403 no-JIT; 0.223/0.998 JIT | Old emulator build, logs on disk | Not a phone, not the primary |
| Android emulator, r294992 notes | 0.604/1.778 no-JIT; 0.208/0.908 JIT | Reported in `android/README.md` | No matching logs saved; not the primary |
| Galaxy S24, exact bundle r294992 | 1.009/1.075 | Primary phone | Not a full frame |
| Pixel 9, exact bundle r294992 | 1.157/1.771 | Primary phone | Not a full frame |
| Galaxy S24, r250231 downlevel | 1.176/1.596 | Cross-check | Not the primary |
| Pixel 9, r250231 downlevel | 1.394/1.792 | Cross-check | Not the primary |

The iPhone replay is fast enough that it is unlikely to be the limiting part of the 4 ms budget. The open question is the scene update and the binding. The Android phones give 6.8 to 7.0 ms of headroom against 8 ms, so the same open question applies with more room.

The iPhone result is credible. The Android emulator result is credible as an emulator result and should not be presented as a phone result. The primary Android phone results are the exact-bundle r294992 runs. The r250231 phone results are the conservative cross-check.

The workload is heavier than Creek on draw count. That makes the replay figure pessimistic for a Creek draw count, not optimistic. It does not make the omitted parts smaller. The omitted parts are the risk.

## Limitations the PR must state

1. The measurement is the JavaScript draw-list replay against a mock GPU. It is not a frame time.
2. The native WebGPU binding, the scene update, the Rust core, GPU and driver time, presentation, and frame pacing are outside it.
3. The workload is synthesized. It is conservative on draw count compared with Creek's reported 164 to 320 draws, but its command mix is a judgement call and its triangle and instance counts exclude the indirect draws.
4. The shaders are stubbed at permutation zero. Pipeline creation and first-use shader loading are outside the steady frame.
5. The mock no-ops GPU calls, does not validate them, does not copy direct upload data, and does not complete the readback maps.
6. The iPhone result uses in-process JavaScriptCore without the JIT. The no-JIT state rests on the platform rule and the entitlement check, not on a runtime query.
7. The primary Android no-JIT state is requested with `JSC_useJIT=false`. The r294992 integer probe supports the mode; the float probe does not. The JIT-on-phone case is not measured.
8. The Android emulator is not a phone. The emulator logs on disk are the older r250231 build. The phone results are no-JIT only.
9. The iPhone result is read from the screen, and only the compact summary is saved. The full per-call maps are not captured.
10. The Node JIT figure is a pure-JS mock result. It is not a browser result and not an embedded-V8-with-binding result.
11. One host and one session for the Node reference; one run per mode for the emulator; one run per phone. Run-to-run variance is not fully characterized.
12. The primary Android app uses JavaScriptCore r294992. The r250231 cross-check uses an older engine and a downleveled bundle. The two builds differ in both engine and syntax, so they are not a controlled engine comparison.
13. The local Android APK hash churned through `e706bc11` before the current `4f5f1650`. The result records name the uploaded hash, not a local build.
14. The bundle is unminified. A production build can change interpreter and JIT behavior.

## Next measurement for a full H2 frame

1. Binding overhead. Build a JSC host that exposes the same WebGPU method surface as native functions, consumes the same arguments, and does no GPU work. Run the same 1,425-command frame on iPhone 17, Galaxy S24 and Pixel 9. This isolates the JS-to-native cost. Include the direct upload copying and the descriptor conversion.
2. Scene update. Run the engine's real sketch update, transform, batch, cull and draw-list recording for a Creek-like scene on the same JSC runtime, or instrument a full native host. Report the phase times separately.
3. Integrated frame. Measure update, recording, replay, binding and submit in one loop on device, with a real GPU. Report p50, p95, CPU and GPU, and separate the first frame with pipeline and shader creation from the steady state.
4. Android JIT on phones. Use the exact-bundle r294992 build. Add a JIT-by-default APK or a runner intent extra, verify the mode independently, and run each mode at least twice.
5. Captured workload. Replace the synthesized list with a captured Creek frame, or record the Creek draw count, command mix and source in the repository. Fix the indirect buffer's argument words and report the full triangle and instance counts.
6. Full iOS result. Save the full JSON, including `gpuCallsPerFrame` and `commandsByOp`, through a file or the XCUITest instrumentation log instead of only the screen summary.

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

Apps and docs:

- The worker reports contradicted each other about the final Android build. One called the r250231 downlevel build final; the current records and `notes/h2-android.md` make the r294992 exact-bundle build `4f5f1650` primary and the r250231 build a cross-check. The PR must use the current records.
- The local Android APK hash churned through `e706bc11` and now matches the uploaded `4f5f1650`. A result must name the uploaded hash; the current records do.
- The emulator logs on disk are the older r250231 build. `android/README.md` reports r294992 emulator figures whose logs are not saved. Save the logs or mark the figures as reported.
- The primary Android app embeds the canonical bundle; the r250231 cross-check app embeds the downleveled copy. Keep that distinction and do not apply the downlevel caveat to the primary.
- `bench/native-h2/README.md:24` still says the replay is 14.7 to 17.4 percent of the 8 ms Android budget. The primary Android numbers 1.009 and 1.157 ms are 12.6 and 14.5 percent. Update it to match the records. The same README says the emulator probe did not confirm the mode; the new integer probe does, while the float probe does not.
- `android/README.md:165` says the mock device "validates and counts" GPU calls. It counts only, as the replay README and the current top README say.
- `notes/h2-replay.md` is stale; it still says the on-device measurements are not done. `notes/h2-runner.md` is current.
- `ios/README.md` points to `artifacts/results-device-matrix-2026-12-01.json`. That file holds the older r250231 Android records, not the primary matrix. Point it to `runner/results.json` or regenerate it.
- The iOS app saves only the compact summary. Save the full JSON.
- The iOS artifact session time predates the recorded upload time. The runner notes explain it as the reused iPhone run; state that in the record.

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

The replay measurement is real, reproducible, and useful. It shows the interpreted replay is a small part of the 4 ms iPhone and 8 ms Android budgets. It does not show that H2 meets either budget, because the native binding and the scene update are the larger unknowns. The PR must present a replay cost, with the mock and workload limits, and must not present a frame time.
