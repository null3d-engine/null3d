# H2 replay benchmark: iOS app with JavaScriptCore

A small UIKit app that loads the H2 draw-list replay benchmark into a
JavaScriptCore context and runs it on a background thread. The result appears
on screen and in the system log under the `H2RESULT:` marker. An XCUITest
target and the shared `bench/native-h2/runner/` BrowserStack runner can both
read it without a person tapping the screen.

## Status

Working. The app ran the real replay benchmark on a real iPhone 17, iOS 26,
through BrowserStack App Automate on 2026-12-01. Result: 0.46 to 0.47 ms
median and 0.60 ms p95 per replayed frame on iPhone 17 and iPad Pro 13 2025,
at 300 measured frames, 30 warm-up frames and 3 repeats.

## Result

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

The device-matrix record is `artifacts/results-device-matrix-2026-12-01.json`. The combined iOS and Android matrix is `../runner/results.json`.
Session links and the earlier record are in
`bench/native-h2/notes/h2-ios.md`.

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
globalThis.Null3DReplayBench.run({
  warmup: 30,
  frames: 300,
  repeats: 3,
  runtime: "javascriptcore-ios"
});
```

It accepts `runJSON` in place of `run`. To use a different entry, edit
`invocationSource` and `entryPointName` in `H2Bench/BenchmarkRunner.swift`.

The script must be a classic script that `evaluateScript` can run. It must not
use ES modules, `import`, `import.meta` or dynamic `import()`. The app does not
provide `require`, `module` or `process`.

The Xcode project references the canonical bundle at
`bench/native-h2/replay/replay-bench.js` directly, so there is no second copy
to drift.

## Result reporting

The full benchmark result is about 2 KB. One system-log entry is cut near
1 KB, and a screen reader may cut a long text value, so the app prints and
shows a compact summary first:

```
H2RESULT: {"runtime":"javascriptcore-ios","frames":300,...}
```

The summary keeps every scalar field and the per-repeat medians, and drops the
large command and GPU-call maps. The full JSON is shown below it on screen.
The app logs the summary with NSLog and puts the same line at the top of the
result view.

App Automate's iOS device log does not carry the app's own NSLog lines, so the
runner reads the result from the on-screen view. The NSLog line still serves
local runs and the XCUITest path, and the on-screen summary is what makes the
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
  only, not the scene update, the Rust core, the native WebGPU binding or GPU
  time.
- One device and one OS version. BrowserStack re-signs the development build.
- The compact summary is what the runner reads. The full per-call maps stay on
  the app screen.
