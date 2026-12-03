# H2 native-call proxy: adversarial audit

Date: 2026-12-02. Scope: the `__h2NativeCall` proxy in `replay/src/harness.ts`, the iOS JavaScriptCore block, the Android C callback, the runner checks, and the recorded emulator and simulator results. The bundle is frozen at `8719a14c922efdf9332900ba208b8dc490e5b449804633c9d5a3074a34da330b` (590,843 bytes). I did not change the bundle, the harness or the apps.

The proxy is a clean marginal-cost measurement of one generic native callback per hooked mock GPU method. It is not a measurement of the native WebGPU binding. The 1,455 call count is correct for the hooked surface, the hook cannot be optimised away, and both modes use the same workload and counters. The delta is attributable to the hook plus a small amount of harness bookkeeping and a warm-up order effect. The per-call figure is a useful crossing estimate, not a bound on the binding.

## Evidence

- Android emulator, JavaScriptCore r294992, no JIT, 30/300/3, `android/results/emulator-5554-two-mode.log`: JS 0.622 ms median and 2.115 p95; nativeHook 1.042 ms and 1.651 p95; delta 0.420 ms; 1,455 hook calls per frame; 288.66 ns per call; `nativeCallTotal` 1,440,834; `nativeCallSink` 698,644,500. Both modes report 1,425 commands, 614 draws and zero skipped draws.
- iOS simulator, simulator JIT, 30/300/3, `ios/artifacts/simulator-modes-2026-12-02.json`: JS 0.025 ms; nativeHook 0.452 ms; delta 0.427 ms; 1,455 calls; about 293 ns per call; `nativeCallSink` 534,356,778,750. The host total is 1,440,834 in the simulator record.
- Node JS-only, `replay/results-node.json`: 0.017 ms with JIT and 0.339 ms with `--jitless`. `nativeCallsPerFrame` is 0. The sum of `gpuCallsPerFrame` is 1,455.
- Phone runs are still pending. The emulator and simulator are not the phone.

The two hook costs, 288.66 and about 293 ns per call, agree within about 2 percent across a no-JIT emulator and a JIT simulator. That is expected if the callback is dominated by the native hop, not by the JavaScript engine. It also means the per-call figure is stable enough to use as a first estimate.

## Findings ranked by severity

### S1 (High). The delta is the cost of adding a hook to the mock, not the cost of a native binding replacing the mock

The JS-only mode runs the mock method's body: the counter increment and the object handling. The native mode runs the same body plus `nativeCalls++`, `nativeSink += hook(...)` and the hook call. A real H2 binding would replace the mock method with a native method. It would not pay the JS mock's counter increment, and it would pay its own conversion and recording work. The delta is therefore neither a strict lower bound nor a strict upper bound on the real binding cost.

Fix or limit: call the result the hook cost, not the binding cost. Use it to estimate the crossing only. A binding measurement needs a native method that replaces the mock, not one added inside it. The PR must say this.

### S2 (High). The 1,455 count covers the hooked surface, not every JavaScript-to-native call in the frame

The old mock count was 1,453. The new count adds `createCommandEncoder` (1) and `finish` (1), so the hooked surface is 1,455. The Node and Android `gpuCallsPerFrame` maps sum to 1,455, and the Android native mode reports `nativeCalls` 1,455. That part is consistent.

The count omits calls that a real binding would receive:

- The two `ReadBuffer` commands call `GPUBuffer.mapAsync` once per frame. The mock's `mapAsync` is a JavaScript promise, and it is not hooked. A real binding crosses native for each map.
- The read completion calls `getMappedRange` and `unmap`. The mock's promise callbacks do not run during the synchronous loop, so these calls are not counted or measured.
- The staging ring maps and unmaps buffers on the frames that use it. The mock's `unmap` is not hooked.
- `GPUTexture.createView` is a native call in a real binding. It is used in setup, outside the measured frame, so it does not change the steady count, but the setup hook calls are also outside `nativeCallsPerFrame`.

Fix or limit: hook `GPUBuffer.mapAsync`, `getMappedRange`, `unmap` and `GPUTexture.createView`, or state that 1,455 is the count for the hooked device, pass, queue and encoder surface only. The complete per-frame count is at least 1,457 with the two maps, plus any staging map and unmap. Do not divide the full binding cost by 1,455 and call it complete.

### S3 (High). The iOS summary can drop `nativeCallSink`, but the runner requires it

`BenchmarkRunner.compactModes` drops `nativeCallSink` from both modes when the encoded line exceeds 900 bytes. The simulator line is about 870 bytes, so the sink survives. The device line has the same keys and similar values, and is close to the limit. The runner's `modeProblems` requires `nativeCallSink > 0` for the native mode. If the device line crosses 900 bytes, the app drops the sink and the runner rejects a valid native result.

Fix or limit: keep the sink and drop a less important scalar such as `meanMs` or `minMs`, or relax the runner to accept `native === true` and `nativeCallsPerFrame === 1455` when the sink is absent. A third option is to read the full JSON from a file. The current simulator result does not fail, but the margin is about 30 bytes.

### S4 (Medium). The four-integer signature undercounts arguments and descriptor conversion

The harness calls `hook(op, a, b, c)`. The real methods take more:

- `drawIndexed` takes five numbers. The hook passes `indexCount`, `instanceCount` and `firstIndex`, and drops `baseVertex` and `firstInstance`.
- `setViewport` takes six numbers. The hook passes three and drops `height`, `minDepth` and `maxDepth`.
- `setScissorRect` takes four numbers. The hook passes three and drops `height`.
- `copyBufferToBuffer` takes two buffer handles and three numbers. The hook passes the three numbers only.
- `createBindGroup` takes a bind group layout handle and an array of entries. The frame makes six groups of 19 entries each, 114 resource bindings per frame. The hook passes only the entry count.
- `beginRenderPass` takes a descriptor with color and depth attachments. The hook passes two counts.
- `createBuffer`, `createTexture`, `writeBuffer` and `writeTexture` take descriptors or data views. The hook passes a few integer fields.
- `writeBuffer` uploads 171,940 bytes per frame on the direct route. The hook passes no data and copies nothing.

Fix or limit: state that the numeric signature is a floor for the numeric pass calls and a large undercount for descriptor calls. A second proxy mode that passes real objects and data views, or a real binding measurement, is needed before the delta can stand for the binding. The iOS note already says the native figure is a lower bound for descriptor calls; the PR must carry that caveat.

### S5 (Medium). The call ids are unused, and the runner checks only the total

`NATIVE_OPS` exports a stable id for each mock method, but the iOS block and the Android callback ignore the id. They sum the arguments and return the total. The runner checks `nativeCallsPerFrame === 1455`; it does not compare that total with the sum of `gpuCallsPerFrame`. The Android full result has the per-method map, so the check is possible. The iOS compact summary drops the map, so the check is not possible from the screen result.

A missed hook on one method and a duplicate on another could still total 1,455. The per-method counters in `gpuCallsPerFrame` are the stronger check.

Fix or limit: in the harness, assert that `calls.nativeCalls` equals the sum of the per-method `gpuCalls` counters when native. In the runner, do the same on the full result. For iOS, include a `gpuCallTotal` in the compact summary or read the full JSON. Optionally have the host record per-id counts so the distribution can be checked.

### S6 (Medium). The `native` default can silently turn a JS-only run into native mode

`run` sets `useNative = options.native ?? typeof provided === 'function'`. The iOS and Android hosts install the hook before the script runs. The `runModes` wrapper passes `native: false` for the JS run and `native: true` for the native run, and the driver calls `runModesJSON`, so the current results are correctly separated. The runner also checks the `native` flag and the counters. The default is still a footgun: a host that installs the hook and calls `runJSON` without `native: false` gets the native mode under a JS-looking call.

Fix or limit: make `native` explicit and opt-in, or install the hook only for the native run. Keep the runner's flag and counter checks. The current path is safe; the default is not.

### S7 (Medium). The fixed JS-then-native order biases the delta

`runModes` always runs JS first and native second in one process. The native run benefits from the JS run's warm interpreter and caches. The Android emulator shows the effect: the JS per-repeat medians are 0.889, 0.619 and 0.581 ms, while the native per-repeat medians are 1.051, 1.050 and 1.034 ms. The JS median of 0.622 ms is inflated by its cold first repeat; the native run starts warm. The 0.420 ms delta is therefore a little low.

Fix or limit: alternate the mode order across repeats, or run the modes in separate processes. If that is not possible, report per-repeat deltas and state that the delta uses a cold JS baseline and a warm native run. The effect is small relative to the hook cost but is real.

### S8 (Low). The host callback adds work that a real binding would not have

The Android callback converts up to four arguments with `JSValueToNumber`, increments an atomic counter and returns a number. The iOS block converts the arguments to `Int32`, increments a Swift counter and returns a number. A real binding has its own conversion and recording work, and it may use a specialised entry point instead of a generic callback. The atomic counter and the generic callback are extra; the missing descriptor work is much larger. The net is ambiguous.

Fix or limit: state that the per-call figure is a proxy. If a bound is needed, measure a real binding or a per-method native entry point. Do not present the generic callback as the cheapest possible binding.

### S9 (Low). The bundle changed, so the old JS-only figures are not the baseline

The measured bundle is now `8719a14c` at 590,843 bytes, not the earlier `5beec6de` at 581,028 bytes. The new bundle adds the hook branches and the `createCommandEncoder` and `finish` counters. The JS-only mode pays for the branches and the extra counters. The simulator JS-only median moved from about 0.021 to 0.025 ms. The Android emulator JS-only median is 0.622 ms. The old iPhone 0.472 ms, S24 1.009 ms and Pixel 1.157 ms were measured with the earlier bundle and are not the paired baseline.

Fix or limit: use the JS-only mode from the same `runModesJSON` result as the baseline. Record the bundle hash `8719a14c` in every binding result. Do not subtract the old replay figures from the new native figures.

### S10 (Low). The iOS summary does not carry the host total or the per-method map

The Android result carries `nativeCallTotal`, `jsMedianMs`, `deltaMedianMs` and `nativeNanosPerCall`. The iOS compact summary carries the two medians, `nativeCallsPerFrame` and the sink, but not the host total or `gpuCallsPerFrame`. The simulator record has the host total, but that is a separate artifact, not the app's compact result.

Fix or limit: include a compact `gpuCallTotal` and the host total in the iOS summary, or have the app write the full JSON to a file the runner can read. Until then, the iOS per-method coverage and host total cannot be checked from the device record.

## What the delta does and does not bound

The delta is about 0.42 ms per frame for 1,455 hooked calls on both the Android emulator and the iOS simulator, or about 0.29 microseconds per call.

It bounds the cost of one generic native callback with up to four numeric arguments, plus the harness's JS counter and sink updates and the hook branch. The host counter and the non-zero sink prove the calls ran; the per-method maps and the 1,455 total match.

It does not bound the full binding cost. The frame has about 41 calls that take descriptors or data views, out of 1,455. The largest are six bind groups with 19 entries each, five render pass descriptors, 13 buffer writes with data views and two texture writes. If descriptor conversion costs 10 to 100 times a numeric call, the omitted cost is about 0.12 to 1.19 ms per frame. The real binding also validates, dispatches per method, records commands, resolves buffer handles, copies uploads and handles the readback maps. The per-call figure is a central estimate for the crossing; the full binding is higher and not measured.

For scale, 1,455 calls at 0.29 microseconds is 0.42 ms. At twice the per-call cost it is 0.84 ms; at four times, 1.68 ms; at eight times, 3.36 ms. On the iPhone, the paired JS-only replay is about 0.5 ms for this bundle, so a binding at four times the hook cost would use about 2.2 ms and leave about 1.8 ms of the 4 ms budget for the scene update. At eight times it would leave none. The Android 8 ms budget has more room. These figures are illustrative; the device runs and the descriptor proxy decide them.

## Checks for the phone results

1. Both modes report `frames` 300, `commandCount` 1,425, `drawCallsPerFrame` 614 and `skippedDrawsPerFrame` 0.
2. The JS mode reports `native: false`, `nativeCallsPerFrame: 0` and `nativeCallSink: 0`. The native mode reports `native: true`, `nativeCallsPerFrame: 1455` and a positive sink.
3. The sum of `gpuCallsPerFrame` is 1,455 in both modes. The native map's `nativeCalls` is 1,455; the JS map's is 0. Check the per-method distribution, not only the total.
4. The app and bundle hashes are the new ones: iOS app `6a05352f...` with bundle `8719a14c...`; Android app `72f34bcb...` with bundle `8719a14c...`. Do not mix the earlier `5beec6de`, `ce0923c3`, `4f5f1650` or `26276e2f` records into the binding result.
5. The iOS line includes `nativeCallSink`, or the runner accepts its absence. Check the line length.
6. Read the per-repeat medians. The JS first repeat is usually cold; the native run is second and warm. Report the per-repeat deltas or alternate the order. Do not use only the difference of overall medians.
7. On Android, `nativeCallTotal` should be 1,440,834 for setup plus 3 repeats of 30 warm-up and 300 measured frames: 384 setup calls plus 990 frames times 1,455. A different total means a different setup, frame count or hook coverage.
8. The phone is no-JIT. The hook cost is the native callback plus the interpreted JS call site; the simulator's JIT figure is not the phone figure.
9. The binding result must use the JS-only mode from the same run as its baseline, not the old `5beec6de` replay figures.
10. The PR must say the delta is the hook cost, not the full binding, and must not use it to claim the 4 ms or 8 ms frame budget.

## Limitations the PR must state

- The proxy makes one generic native call per hooked mock GPU method, with up to four numeric arguments. It does not implement the WebGPU object graph, bind group entries, render pass descriptors, texture and buffer descriptors, or data views.
- The proxy adds the hook to the JS mock. A real binding replaces the mock, so the delta is not a strict bound in either direction.
- The 1,455 count covers the hooked device, pass, queue and encoder methods. It omits the per-frame buffer map, get-mapped-range and unmap calls, and the setup and teardown calls.
- The proxy does not measure validation, per-method native dispatch, command recording, upload copying, readback completion, GPU time, driver time or presentation.
- The two modes run in one process, JS first. The order can bias the delta; the device record should show the per-repeat figures.
- The phone results are no-JIT. The JIT-on-phone case is not measured.
- The simulator and emulator are not the phone. Use their per-call figure only as a first estimate.

## Bottom line

The proxy is well built for what it measures. The hook cannot be optimised away, it fires once per hooked mock method, both modes use the same workload and counters, and the host total and per-method map are consistent. The 0.29 microsecond per-call figure is a useful estimate of one generic JSC native callback.

The proxy is not a measurement of the native WebGPU binding. It omits descriptor and object conversion, buffer map and unmap calls, validation, dispatch and recording. Its delta is a crossing estimate, not the binding cost, and the PR must not present it as the binding cost or as evidence that the frame budget is met.
