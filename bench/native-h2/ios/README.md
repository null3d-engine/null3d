# H2 replay benchmark: iOS app with JavaScriptCore

A small UIKit app that loads either of two H2 benchmark bundles into a JavaScriptCore context and
runs it on a background thread. The binding path measures four steady modes and the descriptor
corpus: the replay alone, the v1 numeric hook, the v2 object hook and the v2 packed hook. The scene
path measures the engine's TypeScript per-frame pipeline on a JavaScript core stub. The app logs one
line per result set and writes the full JSON to its Documents folder. An XCUITest target and the
shared `bench/native-h2/runner/` BrowserStack runner can read the result without a person tapping
the screen.

## Status

Working in the simulator and on the iPad Pro 11-inch 2018, with binding bundle `798e3d93`
(652,067 bytes) and scene bundle `311ff605` (1,390,760 bytes). The iPad runs JavaScriptCore without
a JIT and is the phone-case record. The binding path remains the default, and the packed mode
decodes every field rather than scanning words. The signed development IPA is built, installed and
run on the iPad. Device records are in `artifacts/ipadpro2018-device-*.json`; both simulator and
device figures are in `../notes/h2-ios-v2.md`.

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
- Packed mode reads word 1 for the payload word count, verifies word 0 equals the op, loads the
  field table from `Null3DReplayBench.nativeFields`, and decodes every field from the payload. It
  fails the call if the op word differs, a field is unknown or mistyped, or the walk does not
  consume exactly the declared payload. It returns the bytes of the header and payload it read.
- Property-name atoms are cached once per context. No `JSValue`, object or view is kept after a
  call returns.
- The v1 `__h2NativeCall` block and its figures are unchanged.

The byte convention is the bundle's: the same field walk packs, reads back and reads a JavaScript
object. The simulator and iPad hosts return exactly the bundle's JavaScript-reader figures, 40,898
bytes per frame for `nativeObjects` and 54,876 for `nativePacked`.

## Simulator result

iPhone 17 simulator, iOS 27.0, in-process JavaScriptCore with the host JIT. 30 warm-up frames, 300
measured frames, 3 repeats. Figures in milliseconds per frame.

| Mode | Median | p95 | Mean | Calls/frame | Bytes/frame | Fields/frame |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `js` | 0.021 | 0.067 | 0.033 | 0 | - | - |
| `nativeHook` | 0.445 | 0.479 | 0.447 | 1,455 | - | - |
| `nativeObjects` | 0.463 | 0.519 | 0.474 | 1,455 | 40,898 | 9,647 |
| `nativePacked` | 0.456 | 0.496 | 0.497 | 1,455 | 54,876 | 9,647 |

Every mode reports 1,425 commands, 614 draws, 0 skipped draws and a per-method call sum of 1,455.
The v2 sinks are non-zero: 12,269,400 for `nativeObjects` and 16,462,800 for `nativePacked` over the
300 measured frames of the last repeat. The full JSON is
`artifacts/simulator-modes-v2-2026-12-02.json`.

What each mode measures:

- `nativeObjects` reads each descriptor through the JavaScriptCore object API. It includes property
  lookup, array indexing, number and boolean conversion, string conversion and data samples. It has
  no pack.
- `nativePacked` includes the bundle's JavaScript pack into the reused view plus the native decode
  of every field from contiguous words. It has no per-property object access.
- The two modes are not a decomposition of one another. Their difference mixes packing against
  object access, so it does not isolate field-read cost and no per-field cost is derived from it.

The harness reports the object-mode field count as 0 because it does not track an external object
host. The host's own counter reads 9,902,547 fields over the run, and the packed decoder reads the
same total. Removing the corpus (21 passes of 15,839 fields) and three setup replays leaves
9,550,530 over 990 frames, which is 9,647 per frame.

## Device result: iPad Pro 2018, no JIT

iPad Pro 11-inch 2018 (`iPad8,1`), iOS 26.7, interpreted JavaScriptCore, UDID
`00008027-000639021E07002E`. 30 warm-up frames, 300 measured frames, 3 repeats. Figures in
milliseconds per frame.

| Mode | Median | p95 | Mean | Calls/frame | Sink | Bytes/frame | Fields/frame |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `js` | 1.063 | 1.129 | 1.074 | 0 | 0 | - | - |
| `nativeHook` | 3.016 | 3.082 | 3.012 | 1,455 | 534,356,778,750 | - | - |
| `nativeObjects` | 5.051 | 5.292 | 5.146 | 1,455 | 12,269,400 | 40,898 | 9,647 |
| `nativePacked` | 8.174 | 10.234 | 8.364 | 1,455 | 16,462,800 | 54,876 | 9,647 |

Every mode reports 1,425 commands, 614 draws, 0 skipped draws and a per-method call sum of 1,455.
The packed run completed with the expected field and byte totals, so the decoder did not fail. The
result's `nativeObjects.nativeFieldCount` is 0 because the harness does not track an external object
host; the 9,647 is the packed field walk. The device is 6.8 times the simulator for `nativeHook`, 10.9 times for `nativeObjects` and 17.9 times
for `nativePacked`; the `js` replay alone is 50 times slower because it runs interpreted.

On the device the packed mode is slower than the object mode: the bundle's JavaScript packing loop
runs interpreted and dominates the native field decode, while the object mode pays native
JavaScriptCore property access. This is a mechanism difference, not a field-access delta.

Device corpus, 257 calls and 15,839 fields per pass:

| Mode | Calls | Fields | Bytes | Cold (ms) | Warm median (ms) | Warm p95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `nativeObjects` | 257 | 15,839 | 96,226 | 4.423 | 3.903 | 3.976 |
| `nativePacked` | 257 | 15,839 | 140,196 | 9.619 | 9.446 | 9.524 |

Records: `artifacts/ipadpro2018-device-binding-2026-12-02.json` and
`artifacts/ipadpro2018-device-scene-2026-12-02.json`.

## Scene mode

The app has a mode switch with `Binding v2` and `Scene`. Binding v2 is selected by default and runs
exactly as before. `Scene` evaluates `bench/native-h2/scene/scene-bench.js` and calls
`globalThis.Null3DSceneBench.run(options)` with N = 1000, M = 4096, 180 measured frames, 45 warm-up
frames and 3 repeats. For automation, `xcrun simctl launch <udid> <bundle> --scene` starts in scene
mode; `--binding` starts in binding mode.

**Every scene figure is the TypeScript pipeline plus a JavaScript core stub. It is not a
Rust-core figure.** The result carries this label, and the screen shows it under the mode switch.

iPhone 17 simulator, iOS 27.0, host JIT, N = 1000, M = 4096, 45 warm-up frames, 180 measured
frames, 3 repeats. Figures in milliseconds per frame.

| Mode | Busy median | Busy p95 | Update median | Update p95 | Transforms | Batches | Replay |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ts` | 0.142 | 0.161 | 0.137 | 0.154 | 0.001 | 0.001 | - |
| `ts-faithful` | 0.121 | 0.134 | 0.107 | 0.119 | 0.009 | 0.003 | - |
| `ts-faithful-replay` | 0.121 | 0.131 | 0.107 | 0.117 | 0.008 | 0.003 | 0.003 |

Every mode reports `motionChanged` and `frameToFrameChanged` true, the scene views match the stub
addresses, the dirty bits clear, and the checksums agree across repeats. The `ts` checksum is
3,438,678,040; the faithful modes share 1,881,422,701. Each frame makes 20 calls into the stub. The
detail suite gives a per-object slope of 38.9 ns and a command-record cost of 8.57 ns. These are
simulator JIT figures.

The scene bundle is 1,390,760 bytes, SHA-256
`311ff605ddd888acb6e83a0a1da0778dc287ac7237f321350e542520bfaa7f11`. The full simulator result is
`artifacts/scene-modes-2026-12-02.json`.

On the iPad, no JIT, the same settings:

| Mode | Busy median | Busy p95 | Update median | Update p95 | Transforms | Batches | Replay |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ts` | 5.521 | 5.622 | 5.477 | 5.564 | 0.007 | 0.004 | - |
| `ts-faithful` | 6.809 | 7.052 | 5.385 | 5.618 | 1.369 | 0.011 | - |
| `ts-faithful-replay` | 6.914 | 7.048 | 5.496 | 5.611 | 1.370 | 0.011 | 0.045 |

`motionChanged` and `frameToFrameChanged` are true in every mode, the views match, the dirty bits
clear, and the checksums agree. The device detail suite gives 2,331 ns per object and 881 ns per
command record. The full device result is `artifacts/ipadpro2018-device-scene-2026-12-02.json`.

## Corpus (simulator, JIT)

The corpus is 257 fresh descriptor calls per pass, with 20 warm passes after one cold pass. Figures
per pass.

| Mode | Calls | Fields | Bytes | Cold (ms) | Warm median (ms) | Warm p95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `nativeObjects` | 257 | 15,839 | 96,226 | 1.138 | 0.665 | 0.726 |
| `nativePacked` | 257 | 15,839 | 140,196 | 0.642 | 0.438 | 0.563 |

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

The Xcode project references the canonical bundles at
`bench/native-h2/replay/replay-bench.js` and `bench/native-h2/scene/scene-bench.js` directly, so
there are no second copies to drift.

## Result reporting

The app logs these lines on one launch:

```
H2RESULT: {"js":...,"nativeHook":...}
H2V2RESULT: {"nativeObjects":...,"nativePacked":...}
H2CORPUS: {"callsPerPass":256,"passes":20,"object":...,"packed":...}
H2HOST: {"objectCalls":...,"objectFields":...,"objectBytes":...,"packedCalls":...}
H2FILE: /path/to/Documents/h2-result-v2.json
H2SCENE: {"version":"1","runtime":"javascriptcore-ios","label":"...","modes":{...}}
H2SCENEFILE: /path/to/Documents/h2-scene-result.json
```

The `H2SCENE:` line carries the full scene JSON. The system log can truncate a line that long; the
file holds the complete result.

The `H2RESULT:` line keeps the hardened v1 summary: `mode`, `runtime`, `medianMs`, `p95Ms`,
`frames`, `commandCount`, `drawCallsPerFrame`, `skippedDrawsPerFrame`, `nativeCallsPerFrame` and
`nativeCallSink`, with no field dropped for width. The v2 line adds `nativeBytesPerFrame`,
`nativeFieldCount` and `nativeHost` to the same fixed list. The corpus line carries its own calls,
fields, bytes and times. The host line carries the native readers' counters: object fields and
bytes, packed fields, words and bytes, and the packed failure count.

On every launch the app checks the widest possible line against its cap: 900 bytes for the v1 line,
900 for the v2 line and 900 for the corpus line. The checks log `H2SUMMARYCHECK`,
`H2V2SUMMARYCHECK` and `H2CORPUSCHECK`. A failure stops the run instead of sending a line the log
could cut. The full binding result is written to `Documents/h2-result-v2.json`, and the full scene result to
`Documents/h2-scene-result.json`.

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

### BrowserStack App Automate (alternative, not used)

The shared runner uploads the app, launches it with Appium, waits for the result, and writes one
record per device:

```bash
node bench/native-h2/runner/run.mjs \
  --app bench/native-h2/ios/build/export/H2Bench.ipa \
  --platform ios --only iphone17 \
  --out bench/native-h2/ios/build/browserstack-results.json
```

Credentials come from `BROWSERSTACK_USERNAME` and `BROWSERSTACK_ACCESS_KEY`.

### Direct device: iPad Pro 11-inch 2018

Target: iPad Pro (11-inch) 2018, `iPad8,1`, iOS 26.7, UDID `00008027-000639021E07002E`. Developer
Mode is enabled. The device runs JavaScriptCore without a JIT, so its figures are the phone case.

The app uses automatic development signing with team `7YJQA645M2`; the embedded profile is
`iOS Team Provisioning Profile: *`, team `7YJQA645M2`, expiring 2027-10-05, and its provisioned
device list contains the iPad UDID. `xcrun devicectl` is available (version 651.13.5).

When the iPad is connected, unlocked and trusted by this computer:

```bash
export H2_DEVICE_UDID=<the iPad UDID from `xcrun devicectl list devices`>
bash scripts/build-ipa.sh
bash scripts/run-device.sh binding
bash scripts/run-device.sh scene
```

The device run is done. The iPad records are
`artifacts/ipadpro2018-device-binding-2026-12-02.json` and
`artifacts/ipadpro2018-device-scene-2026-12-02.json`, from the signed IPA
`artifacts/H2Bench-binding-scene-2026-12-02.ipa` (403,216 bytes, SHA-256
`908f9d7f035f5348b4720b76e839ac64046db8fb4a96593107065de23e0d1167`).

`scripts/run-device.sh` checks the device state, rebuilds by default (set `H2_DEVICE_SKIP_BUILD=1`
to use the current IPA), uninstalls the old app unless `H2_DEVICE_KEEP_DATA=1`, installs the signed
IPA, launches with `--binding` or `--scene`, waits for the result in the app's Documents, and
copies it to a dated `artifacts/ipadpro2018-device-{binding,scene}-<date>.json`.

The underlying commands are:

```bash
xcrun devicectl device install app --device "$H2_DEVICE_UDID" build/export/H2Bench.ipa
xcrun devicectl device process launch --device "$H2_DEVICE_UDID" --terminate-existing \
  com.hiddentao.h2bench -- --binding
xcrun devicectl device copy from --device "$H2_DEVICE_UDID" \
  --domain-type appDataContainer --domain-identifier com.hiddentao.h2bench \
  --source Documents/h2-result-v2.json --destination /tmp/h2-result-v2.json
```

No BrowserStack session was used.

## Files

- `H2Bench/` — the app: lifecycle, binding and scene runners, v2 binding hooks, packed decoder,
  host globals, screen.
- `H2BenchUITests/` — the XCUITest that reads the result.
- `scripts/build-ipa.sh` — archive and export.
- `scripts/run-browserstack.sh` — XCUITest path on BrowserStack.
- `scripts/run-simulator.sh` — local functional check.
- `scripts/run-device.sh` — direct install and run on the connected iPad with devicectl.
- `tools/generate_project.rb` — project generator.
- `artifacts/` — the signed IPAs, the simulator records, the iPad records and the v1 runner record.

## Limitations

- A mock GPU is not a GPU. This measures JavaScript execution of the replay and the cost of the
  host callbacks, not the scene update, the Rust core or GPU time.
- The v2 instrumentation wraps the mock objects in a proxy. That proxy cost is inside the v2
  figures and outside `js` and `nativeHook`.
- The v2 modes read the fields the bundle exports. `vertex.constants`, `premultipliedAlpha`,
  `minBindingSize` and `hasDynamicOffset` are not in that set, as the bundle note records.
- The simulator uses the JIT; the iPad runs interpreted. Both records are separate and labelled.
- The corpus calls the hooks directly. It does not drive the engine replay or the mock device.
- The scene figures are the TypeScript pipeline plus a JavaScript core stub, never a Rust-core
  figure. The stub's loops are absent in `ts` and are a JavaScript surrogate in the faithful modes.
- The device IPA is built, signed and run on the iPad Pro 2018. No BrowserStack session was used.
