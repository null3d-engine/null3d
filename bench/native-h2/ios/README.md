# H2 replay benchmark: iOS app with JavaScriptCore

A small UIKit app that loads the H2 replay benchmark into a JavaScriptCore context and runs it on
a background thread. One launch measures four steady modes and the descriptor corpus: the replay
alone, the v1 numeric hook, the v2 object hook and the v2 packed hook. The app logs one line per
result set and writes the full JSON to its Documents folder. An XCUITest target and the shared
`bench/native-h2/runner/` BrowserStack runner can read the result without a person tapping the
screen.

## Status

Working in the simulator with bundle `e46237ea` (649,708 bytes). The simulator uses the host JIT,
so its figures are a functional check, not the iPhone case. The signed development IPA is built and
in `artifacts/`. **No device run has been done.** The simulator result, the per-mode figures, the
corpus figures, the IPA hash and the deviations are in `../notes/h2-ios-v2.md`.

## Modes and hooks

| Mode | Hook | Call shape |
| --- | --- | --- |
| `js` | none | The replay alone |
| `nativeHook` (v1) | `globalThis.__h2NativeCall(op, a, b, c)` | Four integers |
| `nativeObjects` | `globalThis.__h2NativeCallObject(op, ...args)` | The method's real arguments in their original positions, up to 8 |
| `nativePacked` | `globalThis.__h2NativeCallPacked(op, view)` | One reused `Uint32Array` over a shared buffer |

The bundle calls each v2 hook once per hooked mock GPU method. The hook returns the logical bytes
it read; the harness adds the return to its sink and reports it as bytes per frame.

## What the host reads

`H2Bench/NativeBindingHooks.swift` implements both callbacks with the C function API
(`JSObjectMakeFunctionWithCallback`), not a Swift block. The C callback avoids a per-call
autoreleased `JSValue` wrapper and matches the Android host.

- Object mode reads every field the bundle exports in `Null3DReplayBench.nativeFields`, in that
  order, with `JSObjectGetProperty`, `JSObjectGetPropertyAtIndex`, `JSValueToNumber`,
  `JSValueToStringCopy` and the typed-array API. Scalars cost four logical bytes, an `f64` costs
  eight, a string costs its length word plus two bytes per UTF-16 unit, an optional field costs a
  presence word, and a data sample costs its length word plus its 32-bit words.
- Packed mode reads word 0 for the op, word 1 for the payload word count, and only that many
  further words. It returns the bytes of the header and payload it read.
- Property-name atoms are cached once per context. No `JSValue`, object or view is kept after a
  call returns.
- The v1 `__h2NativeCall` block and its figures are unchanged.

The byte convention is the bundle's: the same field walk packs, reads back and reads a JavaScript
object. The simulator host returns exactly the bundle's JavaScript-reader figures, 40,898 bytes per
frame for `nativeObjects` and 54,876 for `nativePacked`.

## Simulator result

iPhone 17 simulator, iOS 27.0, in-process JavaScriptCore with the host JIT. 30 warm-up frames, 300
measured frames, 3 repeats. Figures in milliseconds per frame.

| Mode | Median | p95 | Mean | Calls/frame | Bytes/frame | Fields/frame |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `js` | 0.022 | 0.066 | 0.032 | 0 | - | - |
| `nativeHook` | 0.438 | 0.465 | 0.440 | 1,455 | - | - |
| `nativeObjects` | 0.461 | 0.530 | 0.476 | 1,455 | 40,898 | 9,647 |
| `nativePacked` | 0.294 | 0.332 | 0.392 | 1,455 | 54,876 | 9,647 |

Every mode reports 1,425 commands, 614 draws, 0 skipped draws and a per-method call sum of 1,455.
The v2 sinks are non-zero: 12,269,400 for `nativeObjects` and 16,462,800 for `nativePacked` over the
300 measured frames of the last repeat. The full JSON is
`artifacts/simulator-modes-v2-2026-12-02.json`.

The v1 hook enters a Swift block; both v2 hooks enter a C callback. A comparison across that
boundary mixes the callback mechanism with the argument shape. Within the C-callback family the
object reader costs 0.167 ms per frame more than the packed reader, about 17 ns per field. The packed
figure being below the v1 hook does not show that a packed binding is cheaper than a numeric call.

The harness reports the object-mode field count as 0 because it does not track an external object
host. The host's own counter reads 9,902,442 fields over the run. Removing the corpus (21 passes of
15,834 fields) and three setup replays leaves 9,550,530 over 990 frames, which is 9,647 per frame.

## Corpus

The corpus is 256 fresh descriptor calls per pass, with 20 warm passes after one cold pass. Figures
per pass.

| Mode | Calls | Fields | Bytes | Cold (ms) | Warm median (ms) | Warm p95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `nativeObjects` | 256 | 15,834 | 94,218 | 1.344 | 0.726 | 0.809 |
| `nativePacked` | 256 | 15,834 | 136,184 | 0.412 | 0.250 | 0.305 |

The corpus builds fresh descriptors and arrays on every call, so it includes allocation and
polymorphic shape cost. The packed bytes are larger because one UTF-16 code unit takes one 32-bit
word.

## v1 device result (kept for reference)

The hardened v1 build `0cc54324` ran on iPhone 17 and iPad Pro 13 2025 with bundle `8719a14c`: JS
0.498 and 0.451 ms, with 1,455 calls 1.001 and 0.950 ms. The app and record are in `artifacts/`.
That result uses the four-integer block only. It does not include descriptor conversion.

## JavaScriptCore configuration

- A plain in-process `JSContext`. No WebKit, no JavaScriptCore entitlement, no remote inspector.
- On a real iOS device this is the interpreted case. Apple gives the JIT only to WebKit, so a
  third-party app runs JavaScriptCore in interpreter mode.
- On the simulator JavaScriptCore uses the host JIT. Simulator numbers show that the app works, but
  they are not the iPhone case.
- The context runs on one background queue. JavaScript never touches the main thread.
- The app injects the globals that a browser would provide: `console.log/info/warn/error`, a
  monotonic `performance.now()`, and minimal `global`, `setTimeout` and `clearTimeout` shims.

## Benchmark interface

The app installs the three hooks, then calls:

```js
globalThis.__h2NativeCall = nativeCallBlock;
globalThis.Null3DReplayBench.runModesJSON({
  warmup: 30,
  frames: 300,
  repeats: 3,
  runtime: "javascriptcore-ios"
});
```

It returns one JSON object with `js`, `nativeHook`, `nativeObjects`, `nativePacked` and `corpus`.
The v1 hook must be installed before the call, because the v1 mode requires it. To use a different
entry, edit `invocationSource` and `entryPointName` in `H2Bench/BenchmarkRunner.swift`.

The script must be a classic script that `evaluateScript` can run. It must not use ES modules,
`import`, `import.meta` or dynamic `import()`. The app does not provide `require`, `module` or
`process`.

The Xcode project references the canonical bundle at `bench/native-h2/replay/replay-bench.js`
directly, so there is no second copy to drift.

## Result reporting

The app logs these lines on one launch:

```
H2RESULT: {"js":...,"nativeHook":...}
H2V2RESULT: {"nativeObjects":...,"nativePacked":...}
H2CORPUS: {"callsPerPass":256,"passes":20,"object":...,"packed":...}
H2HOST: {"objectCalls":...,"objectFields":...,"objectBytes":...,"packedCalls":...}
H2FILE: /path/to/Documents/h2-result-v2.json
```

The `H2RESULT:` line keeps the hardened v1 summary: `mode`, `runtime`, `medianMs`, `p95Ms`,
`frames`, `commandCount`, `drawCallsPerFrame`, `skippedDrawsPerFrame`, `nativeCallsPerFrame` and
`nativeCallSink`, with no field dropped for width. The v2 line adds `nativeBytesPerFrame`,
`nativeFieldCount` and `nativeHost` to the same fixed list. The corpus line carries its own calls,
fields, bytes and times. The host line carries the native reader's counters: the object fields and
bytes, and the packed words and bytes.

On every launch the app checks the widest possible line against its cap: 900 bytes for the v1 line,
900 for the v2 line and 900 for the corpus line. The checks log `H2SUMMARYCHECK`,
`H2V2SUMMARYCHECK` and `H2CORPUSCHECK`. A failure stops the run instead of sending a line the log
could cut. The full result is written to `Documents/h2-result-v2.json`.

App Automate's iOS device log does not carry the app's own NSLog lines, so the runner reads the
result from the on-screen view. The on-screen object is the v1 summary followed by the full JSON.

## Build

Requirements: Xcode with an iOS SDK, a development signing identity, and the `xcodeproj` Ruby gem.
The gem ships with the Homebrew CocoaPods install; `tools/generate_project.rb` finds it there.

```bash
bash scripts/build-ipa.sh
```

This regenerates `H2Bench.xcodeproj`, archives for `generic/platform=iOS` and exports to
`build/export/H2Bench.ipa`. The signing team defaults to `7YJQA645M2`; override with
`H2_DEVELOPMENT_TEAM`.

The project is generated from the sources. Do not edit `project.pbxproj` by hand. Add Swift files
to `H2Bench/` or `H2BenchUITests/` and run `ruby tools/generate_project.rb`.

## Run

### Local simulator (functional check)

```bash
bash scripts/run-simulator.sh
```

It builds, boots a simulator, installs, launches, and prints the `H2RESULT:` line. The full result
is in the app's Documents folder. Simulator results use the JIT and are not the iPhone measurement.

### BrowserStack App Automate (the measured path)

The shared runner uploads the app, launches it with Appium, waits for the result, and writes one
record per device:

```bash
node bench/native-h2/runner/run.mjs \
  --app bench/native-h2/ios/build/export/H2Bench.ipa \
  --platform ios --only iphone17 \
  --out bench/native-h2/ios/build/browserstack-results.json
```

Credentials come from `BROWSERSTACK_USERNAME` and `BROWSERSTACK_ACCESS_KEY`.

### Real device

Install the .ipa with Xcode, Apple Configurator, or:

```bash
xcrun devicectl device install app --device <UDID> build/export/H2Bench.ipa
```

The device must be unlocked and in Developer Mode.

## Files

- `H2Bench/` — the app: lifecycle, runner, v2 binding hooks, screen.
- `H2BenchUITests/` — the XCUITest that reads the result.
- `scripts/build-ipa.sh` — archive and export.
- `scripts/run-browserstack.sh` — XCUITest path on BrowserStack.
- `scripts/run-simulator.sh` — local functional check.
- `tools/generate_project.rb` — project generator.
- `artifacts/` — the signed IPAs, the simulator record and the v1 runner record.

## Limitations

- A mock GPU is not a GPU. This measures JavaScript execution of the replay and the cost of the
  host callbacks, not the scene update, the Rust core or GPU time.
- The v2 instrumentation wraps the mock objects in a proxy. That proxy cost is inside the v2
  figures and outside `js` and `nativeHook`.
- The v2 modes read the fields the bundle exports. `vertex.constants`, `premultipliedAlpha`,
  `minBindingSize` and `hasDynamicOffset` are not in that set, as the bundle note records.
- The simulator uses the JIT. The device case is interpreted and is not measured here.
- The corpus calls the hooks directly. It does not drive the engine replay or the mock device.
- The device IPA is built and signed but not run. No phone figures exist for the v2 modes.
