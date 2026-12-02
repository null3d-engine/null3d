# H2 iOS worker status

Status: device run accepted. The hardened build `0cc54324` is the measured
build for both iOS devices.

Updated: 2026-12-02

## Measured build

- .ipa: `bench/native-h2/ios/build/export/H2Bench.ipa`, copy
  `bench/native-h2/ios/artifacts/H2Bench-summary-hardening-2026-12-02.ipa`.
- .ipa SHA-256:
  `0cc5432473c5c335d797d630c364e17542c35102b93ff64f0b1df0be7198e76d`,
  84,926 bytes.
- BrowserStack app URL: `bs://9af8b75b473b8f37923c8ac137f64581c216a58d`.
- Bundle: `bench/native-h2/replay/replay-bench.js`, 590,843 bytes, SHA-256
  `8719a14c922efdf9332900ba208b8dc490e5b449804633c9d5a3074a34da330b`.
- Commit: `1ca31215771629bfd68e36d1195e01bf3989eb2f`.
- Record: `/Users/ram/orca/workspaces/null3d/h2-native-spike/bench/native-h2/ios/artifacts/results-binding-2026-12-02.json`
  (copy of `bench/native-h2/runner/results-binding.json`, build
  `h2-native-binding-2026-12-02-ios-hardened`).

The app installs the native hook and calls `runModesJSON` once. One launch
produces both modes, and one `H2RESULT:` object carries both under `js` and
`nativeHook`.

The compact summary uses only this fixed list, for each mode: `mode`,
`runtime`, `medianMs`, `p95Ms`, `frames`, `commandCount`, `drawCallsPerFrame`,
`skippedDrawsPerFrame`, `nativeCallsPerFrame`, `nativeCallSink`. Nothing is
dropped for width, so the sink is always present.

A length check is compiled into the build and runs before every measurement.
With a 19-digit sink, a 64-character runtime and six-digit counters, the worst
case is 645 bytes against a cap of 900, logged as
`H2SUMMARYCHECK: 645 bytes, cap 900`. A failure stops the run. The real line is
about 500 bytes.

## Device result

Both devices, iOS 26, in-process JavaScriptCore with no JIT, 30 warm-up and
300 measured frames, 3 repeats, 1,455 native calls per frame:

| Device | JS-only median | With calls median | Delta | Per call |
| --- | --- | --- | --- | --- |
| iPhone 17 | 0.498 ms | 1.001 ms | 0.503 ms | 346 ns |
| iPad Pro 13 2025 | 0.451 ms | 0.950 ms | 0.499 ms | 343 ns |

iPhone 17 p95: 0.948 ms without calls, 1.129 ms with calls; mean 0.569 and
1.014 ms. iPad Pro 13 2025 p95: 0.523 ms without calls, 1.001 ms with calls;
mean 0.461 and 0.955 ms. Both modes report 1,425 commands, 614 draws and zero
skipped draws per frame. Both sessions returned `ok` from the screen source
with `nativeCallSink` present.

Sessions:
- iPhone 17: `https://app-automate.browserstack.com/builds/359503d6f16bd7ee66ad283ecb6e11346ed62e44/sessions/f18ccbe48655195c8f68be60974fc5f3438f9b0b`
- iPad Pro 13 2025: `https://app-automate.browserstack.com/builds/359503d6f16bd7ee66ad283ecb6e11346ed62e44/sessions/6e36409c13c6c72fcecde3c39bee519db6140607`

## Result line

One `NSLog` line, marker exactly `H2RESULT:`, then one JSON object with `js`
and `nativeHook`. This is a real simulator line; the device times differ, the
shape and keys do not:

```
H2RESULT: {"nativeHook":{"nativeCallSink":534356778750,"drawCallsPerFrame":614,"frames":300,"medianMs":0.41899999999999998,"nativeCallsPerFrame":1455,"commandCount":1425,"skippedDrawsPerFrame":0,"p95Ms":0.45300000000000001,"runtime":"javascriptcore-ios","mode":"nativeHook"},"js":{"commandCount":1425,"medianMs":0.023,"nativeCallSink":0,"drawCallsPerFrame":614,"nativeCallsPerFrame":0,"p95Ms":0.074999999999999997,"runtime":"javascriptcore-ios","skippedDrawsPerFrame":0,"frames":300,"mode":"js"}}
```

JSON key order can vary. The same text is the first line of the on-screen
result view, followed by the full JSON. App Automate's iOS device log does not
carry the app's own NSLog lines, so the runner reads the screen.

## Supporting simulator run

Simulator JIT, not the record. 30 warm-up frames, 300 measured frames,
3 repeats:

| Mode | Median | p95 | Calls per frame |
| --- | --- | --- | --- |
| js | 0.023 ms | 0.075 ms | 0 |
| nativeHook | 0.419 ms | 0.453 ms | 1,455 |

Repeated launches gave native-hook medians from 0.41 to 0.49 ms. The record is
`bench/native-h2/ios/artifacts/simulator-modes-2026-12-02.json`.

## Earlier JS-only device matrix

Measured with the earlier 581,028-byte bundle (SHA-256
`5beec6de2f7148a80ba1bd57d6c991de2b142fc5020605c02ee23821c6bd7c2c`) and
app SHA-256
`ce0923c317b0dfb4646e195c6283bb218b5102b3493a89e346fc553cc0989eed`:

| Figure | iPhone 17 | iPad Pro 13 2025 |
| --- | --- | --- |
| Median | 0.467 ms | 0.458 ms |
| p95 | 0.604 ms | 0.600 ms |

This was the replay alone, with no native binding and no JIT. It is kept for
context.

## Build

```
xcodebuild -project H2Bench.xcodeproj -scheme H2Bench -configuration Release -destination 'generic/platform=iOS' -archivePath build/H2Bench.xcarchive archive -allowProvisioningUpdates DEVELOPMENT_TEAM=7YJQA645M2
xcodebuild -exportArchive -archivePath build/H2Bench.xcarchive -exportPath build/export -exportOptionsPlist ExportOptions.plist -allowProvisioningUpdates
```

The Xcode project references the canonical
`bench/native-h2/replay/replay-bench.js` and copies it into the app at build
time. There is no `ios/Resources` copy to drift.

## Notes

- No blockers. A local paired iPad was locked, so device runs went through
  BrowserStack.
- The hook takes four integers. Numeric pass calls match that shape; descriptor
  calls pass integer fields rather than argument objects, so their real
  conversion cost is higher and the native figure is a lower bound for them.
