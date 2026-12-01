# H2 replay benchmark: iOS app with JavaScriptCore

A small UIKit app that loads the H2 draw-list replay benchmark into a
JavaScriptCore context and runs it on a background thread. One launch produces
both modes: the replay alone, and the replay with a native call at every mock
GPU method. One `H2RESULT:` line carries both, under the keys `js` and
`nativeHook`. An XCUITest target and the shared `bench/native-h2/runner/`
BrowserStack runner can read it without a person tapping the screen.

## Status

Working. The measured build is the hardened app `0cc54324` with the
590,843-byte bundle `8719a14c`. On iPhone 17 and iPad Pro 13 2025, iOS 26, with
no JIT, the replay alone took 0.498 and 0.451 ms; with 1,455 native calls per
frame it took 1.001 and 0.950 ms, about 346 and 343 nanoseconds per call.

## Earlier JS-only device run

Both devices ran the same .ipa on iOS 26 with in-process JavaScriptCore and no
JIT, at commit `3b832509241ed69b95572592c88c3c783a1760df`, with the
581,028-byte bundle (sha256
`5beec6de2f7148a80ba1bd57d6c991de2b142fc5020605c02ee23821c6bd7c2c`) and app
sha256 `ce0923c317b0dfb4646e195c6283bb218b5102b3493a89e346fc553cc0989eed`.
30 warm-up and 300 measured frames, 3 repeats (900 samples):

| Figure | iPhone 17 | iPad Pro 13 2025 |
| --- | --- | --- |
| Median | 0.467 ms | 0.458 ms |
| p95 | 0.604 ms | 0.600 ms |
| Mean | 0.487 ms | 0.482 ms |
| Min / max | 0.420 / 1.987 ms | 0.418 / 1.240 ms |
| Per-repeat medians | 0.469 / 0.472 / 0.464 ms | 0.485 / 0.463 / 0.448 ms |
| Commands / draws per frame | 1425 / 614 | 1425 / 614 |

An earlier first-pass iPhone 17 session gave median 0.472 ms and p95 0.561 ms,
so run-to-run spread is small. Both iOS devices stay well below the 4 ms frame
budget for the replay alone.

Reference runs from `bench/native-h2/replay/results-node.json` on an Apple M5
Max: Node with JIT 0.016 ms median, 0.105 ms p95; Node with `--jitless`
0.337 ms median, 0.353 ms p95. The iPhone interpreter is about 1.4 times the
desktop jitless median. This measures the replay alone, against a mock GPU.
See the replay README for the workload and its limits.

The binding result record is `artifacts/results-binding-2026-12-02.json`
(copy of `../runner/results-binding.json`). The earlier JS-only matrix is
`artifacts/results-device-matrix-2026-12-01.json`. Session links are in
`bench/native-h2/notes/h2-ios.md`.

## Native-call pass

The measured build is
`artifacts/H2Bench-summary-hardening-2026-12-02.ipa`, sha256
`0cc5432473c5c335d797d630c364e17542c35102b93ff64f0b1df0be7198e76d`, 84,926
bytes, BrowserStack app `bs://9af8b75b473b8f37923c8ac137f64581c216a58d`. It
bundles the 590,843-byte replay benchmark (sha256
`8719a14c922efdf9332900ba208b8dc490e5b449804633c9d5a3074a34da330b`), which
exposes the native hook. The device run passed on both iOS devices.

Device result, 30 warm-up and 300 measured frames, 3 repeats, 1,455 calls per
frame:

| Device | JS-only median | With calls median | Delta | Per call |
| --- | --- | --- | --- | --- |
| iPhone 17, iOS 26 | 0.498 ms | 1.001 ms | 0.503 ms | 346 ns |
| iPad Pro 13 2025, iOS 26 | 0.451 ms | 0.950 ms | 0.499 ms | 343 ns |

Both sessions returned ok with `nativeCallSink` present. Session links are in
`bench/native-h2/notes/h2-ios.md`.

The app defines `__h2NativeCall` as a JavaScriptCore
block with the signature `@convention(block) (Int32, Int32, Int32, Int32) ->
Int32`. It increments a counter and returns the sum of its arguments plus that
counter. It does no GPU work and touches no GPU state.

The app installs the block, then calls `runModesJSON` once. The bundle runs the
JS-only mode with the hook disabled and the native mode with it enabled. For
the native mode it calls the block once at every mock GPU method, passing an
operation code and up to three numeric operands. It adds the return value to a
sink and reports `nativeCallsPerFrame`, `nativeCallSink` and `native: true`.
The JS-only mode reports zero for all three.

Simulator figures with the simulator JIT, same 30/300/3 method:

| Mode | Median | p95 | Calls per frame |
| --- | --- | --- | --- |
| js | 0.025 ms | 0.072 ms | 0 |
| nativeHook | 0.452 ms | 0.483 ms | 1,455 |

The simulator adds about 0.43 ms for 1,455 binding calls, about 0.3
microseconds per call. Repeated simulator launches gave native-hook medians
from 0.41 to 0.49 ms. The interpreted run on a phone paid about 0.35
microseconds per call, as the device table above shows. The workload counters
stay at 1,425 commands and 614 draws per frame, with zero skipped draws, in
both modes.

This models a numeric binding call. Descriptor methods pass integer fields
rather than argument objects, so their real marshalling cost is higher. Treat
the native-call result as a lower bound for those calls.

## JavaScriptCore configuration

- A plain in-process `JSContext`. No WebKit, no JavaScriptCore entitlement, no
  remote inspector.
- On a real iOS device this is the interpreted case. Apple gives the JIT only
  to WebKit, so a third-party app runs JavaScriptCore in interpreter mode.
  That is the case this benchmark exists to measure.
- On the simulator JavaScriptCore uses the host JIT. Simulator numbers show
  that the app works, but they are not the iPhone case.
- The context runs on one background queue. JavaScript never touches the main
  thread.
- The app injects the globals that a browser would provide:
  - `console.log/info/warn/error`, which write to the system log with the
    `H2JSLOG:` prefix.
  - `performance.now()`, a monotonic clock from `DispatchTime`, in
    milliseconds with sub-microsecond resolution.
  - `global`, `setTimeout` and `clearTimeout` as minimal shims.

## Benchmark interface

The app calls:

```js
globalThis.__h2NativeCall = nativeCallBlock;
globalThis.Null3DReplayBench.runModesJSON({
  warmup: 30,
  frames: 300,
  repeats: 3,
  runtime: "javascriptcore-ios"
});
```

It returns `{"js": RunResult, "nativeHook": RunResult}` as one JSON string.
The hook must be installed before the call, because the native mode requires
it. To use a different entry, edit `invocationSource` and `entryPointName` in
`H2Bench/BenchmarkRunner.swift`.

The script must be a classic script that `evaluateScript` can run. It must not
use ES modules, `import`, `import.meta` or dynamic `import()`. The app does not
provide `require`, `module` or `process`.

The Xcode project references the canonical bundle at
`bench/native-h2/replay/replay-bench.js` directly, so there is no second copy
to drift.

## Result reporting

The app logs one line with both modes:

```
H2RESULT: {"js":{"runtime":"javascriptcore-ios","medianMs":...,"nativeCallsPerFrame":0,...},"nativeHook":{"runtime":"javascriptcore-ios","medianMs":...,"nativeCallsPerFrame":1455,...}}
```

The summary uses a fixed short field list and nothing else: `mode`, `runtime`,
`medianMs`, `p95Ms`, `frames`, `commandCount`, `drawCallsPerFrame`,
`skippedDrawsPerFrame`, `nativeCallsPerFrame`, `nativeCallSink`. No field is
dropped for width, and `nativeCallSink` is always present. The full result is
larger, so the screen shows the same compact object first and the full JSON
below it. The compact object is about 500 bytes and fits one screen read.

On every launch the app checks the widest possible summary, with a 19-digit
sink, a 64-character runtime and six-digit counters, against a 900-byte cap.
The worst case is 645 bytes, logged as `H2SUMMARYCHECK: 645 bytes, cap 900`.
A wider summary stops the run instead of sending a line the log could cut.

App Automate's iOS device log does not carry the app's own NSLog lines, so the
runner reads the result from the on-screen view. The NSLog line still serves
local runs and the XCUITest path, and the on-screen object is what makes the
remote run work.

## Build

Requirements: Xcode with an iOS SDK, a development signing identity, and the
`xcodeproj` Ruby gem. The gem ships with the Homebrew CocoaPods install;
`tools/generate_project.rb` finds it there.

```bash
bash scripts/build-ipa.sh
```

This regenerates `H2Bench.xcodeproj`, archives for `generic/platform=iOS` and
exports to `build/export/H2Bench.ipa`. The signing team defaults to
`7YJQA645M2`; override with `H2_DEVELOPMENT_TEAM`.

The project is generated from the sources. Do not edit `project.pbxproj` by
hand. Add Swift files to `H2Bench/` or `H2BenchUITests/` and run
`ruby tools/generate_project.rb`.

## Run

### BrowserStack App Automate (the measured path)

The shared runner uploads the app, launches it with Appium, waits for the
result, and writes one record per device:

```bash
node bench/native-h2/runner/run.mjs \
  --app bench/native-h2/ios/build/export/H2Bench.ipa \
  --platform ios --only iphone17 \
  --out bench/native-h2/ios/build/browserstack-results.json
```

Credentials come from `BROWSERSTACK_USERNAME` and `BROWSERSTACK_ACCESS_KEY`.
The runner reads the result from the screen, the live log or the device log.

Alternate path: `bash scripts/run-browserstack.sh` builds an XCUITest suite,
uploads it with the app and extracts `H2RESULT` from the instrumentation log.
It defaults to `iPhone 17 Pro-26`; set `H2_BS_DEVICE` for another device.

### Local simulator (smoke test only)

```bash
bash scripts/run-simulator.sh
```

It builds, boots a simulator, installs, launches, and prints the
`H2RESULT: {...}` line. Simulator results use the JIT and are not the iPhone
measurement.

### Real device

Install the .ipa with Xcode, Apple Configurator, or:

```bash
xcrun devicectl device install app --device <UDID> build/export/H2Bench.ipa
```

The device must be unlocked and in Developer Mode. A paired iPad could not be
used because it was locked when tried.

## Files

- `H2Bench/` — the app: lifecycle, runner, screen.
- `H2BenchUITests/` — the XCUITest that reads the result.
- `scripts/build-ipa.sh` — archive and export.
- `scripts/run-browserstack.sh` — XCUITest path on BrowserStack.
- `scripts/run-simulator.sh` — local smoke test.
- `tools/generate_project.rb` — project generator.
- `artifacts/` — the measured .ipa and its runner record.

## Limitations

- A mock GPU is not a GPU. This measures JavaScript execution of the replay
  and the cost of calling a host block, not the scene update, the Rust core,
  real argument marshalling or GPU time.
- The native hook takes four integers. Numeric pass calls match that shape;
  descriptor calls pass integer fields, so their real object conversion cost is
  not included. The native-call figure is a lower bound for those calls.
- Two iOS devices and one OS version. BrowserStack re-signs the development
  build.
- The screen summary is what the runner reads. The full per-call maps stay in
  the app screen text.
