# H2 replay benchmark on Android

This folder holds a minimal Android app that runs the H2 replay benchmark in an embedded
JavaScriptCore. It measures the Android replay case: the same draw-list replay that the iOS app
measures, against a mock device, with no GPU work.

## The two measured builds

| Role | Engine | APK SHA-256 | APK size | Embedded replay asset |
| --- | --- | --- | --- | --- |
| Primary Android matrix | JavaScriptCore r294992 | `4f5f1650df0501de53246eb5a2e8d4b3d2f2bc7a64da39042e29c86c025de57b` | 27,060,712 | canonical `5beec6de…`, 581,028 bytes |
| Conservative cross-check | JavaScriptCore r250231 | `26276e2f1885df1086f4f81491b82b9ed9cc96a45bdf959a9935869965e9aeda` | 7,226,104 | ES2017 downlevel `bb098b2d…`, 599,991 bytes |

Both are accepted. They run the same benchmark workload and report identical counters: 300
frames, 30 warmup, 3 repeats, 900 samples, 1425 commands per frame, 614 draws per frame,
4 dispatches, 7261 triangles, 606 instances, 171940 upload bytes, 225024 workload bytes and
0 skipped draws.

The primary app is on BrowserStack as
`bs://d3564dc7486b375af5f7ba9fbec01ffa14bc340b`. The cross-check app is
`bs://7b7f2b7559e51086fc37be76006fe9bddc6adac7`.

The current APK adds the native-call measurement described below to the primary build. Its
SHA-256 is `72f34bcb059e86c0cd5602b26b67635fa6b3667030888e9e4db916216f62a004` (27,060,712
bytes) and its phone run is still to come. It embeds the rebuilt bundle `8719a14c…` (590,843
bytes), which adds `Null3DReplayBench.runModesJSON` and the native-call op ids. One launch
returns both modes in one result line.

## Engine and JIT mode

- Primary engine: JavaScriptCore r294992 from `jsc-android` 294992.0.0
  (`org.webkit:android-jsc-intl`). Cross-check engine: JavaScriptCore r250231 from
  `jsc-android` 250231.0.0 (`org.webkit:android-jsc`). Both are arm64-v8a and are loaded in
  process through the C API and a small JNI layer.
- The default run is the conservative case with no JIT. `MainActivity` calls
  `nativeCreateContext(false)`; the native side sets `JSC_useJIT=false`, `JSC_useDFGJIT=false`
  and `JSC_useFTLJIT=false` before the first JavaScriptCore call. JavaScriptCore reads these
  options while it initializes the VM, so each mode needs a new process.
- The optimistic case with the JIT is the same app started with the `jit` intent extra. It
  leaves the options at their defaults.
- JavaScriptCore's C API has no call that reports the active JIT mode. The app records the
  requested mode in its metadata and passes `runtime` (`android-jsc-nojit` or
  `android-jsc-jit`) into the benchmark result.

## Bundle

The current benchmark is `bench/native-h2/replay/replay-bench.js`: 590,843 bytes, SHA-256
`8719a14c922efdf9332900ba208b8dc490e5b449804633c9d5a3074a34da330b`. It adds the `native`
option, the `__h2NativeCall` op ids and the `nativeCallsPerFrame` fields to the earlier
581,028-byte bundle. The measured workload is unchanged: 1425 commands, 614 draws per frame
and 0 skipped draws.

- The phone matrix used the earlier 581,028-byte bundle
  `5beec6de2f7148a80ba1bd57d6c991de2b142fc5020605c02ee23821c6bd7c2c`, embedded unchanged in
  the r294992 primary app.
- The r250231 cross-check app embeds an ES2017 downlevel of that earlier bundle: 599,991
  bytes, SHA-256 `bb098b2da50871793115d8ce480f33d7ef9423b5a3656bc2a36ae955f8f147d2`. The
  r250231 parser rejects optional chaining and nullish coalescing; the downlevel turns them
  into equivalent conditionals and changes no benchmark logic. The counters are identical.
- The current native-measurement APK embeds `8719a14c…` unchanged.

The app evaluates the bundle, which defines `globalThis.Null3DReplayBench`, and calls its
synchronous `runJSON(options)`. `assets/driver.js` also accepts a plain global entry function
and pumps a promise result through a small `setTimeout` queue, so a future asynchronous entry
point still works.

Make the downlevel from the canonical file with:

```sh
cd <repo root>
bunx esbuild bench/native-h2/replay/replay-bench.js --target=es2017 --format=iife \
  --outfile=bench/native-h2/android/app/src/main/assets/replay-bench.js
```

## Binding v2 hooks

The app installs three callbacks on the JavaScriptCore global object before it evaluates the
bundle. All three stay for the life of the context, and the bundle picks the one its current mode
needs.

- `__h2NativeCall(op, a, b, c)` is the v1 numeric hook, unchanged. It converts up to four numbers,
  counts the call and returns their sum.
- `__h2NativeCallObject(op, ...args)` receives the mock GPU method's real arguments in their
  original positions, up to eight. It reads every field that `Null3DReplayBench.nativeFields`
  lists for the op, including nested descriptor objects, arrays, typed arrays and strings. It
  returns the number of logical bytes it read.
- `__h2NativeCallPacked(op, view)` receives one reused `Uint32Array` over one buffer. Word 0 is
  the op, word 1 the payload word count and the rest the op's fields in order. It reads the
  payload and returns the bytes of the whole view it consumed, `(payload + 2) × 4`.

The object reader counts one field for each property it reads. A required string costs two fields
and its length word plus two bytes per UTF-16 code unit; an optional string adds a presence field;
an integer, boolean or single-precision number costs four bytes and a double eight; a data sample
costs its length word plus one word per four sampled bytes. The host does no GPU work and keeps no
`JSValue` after the call.

One launch calls `Null3DReplayBench.runModesJSON` once. The result has five keys: `js`,
`nativeHook`, `nativeObjects`, `nativePacked` and `corpus`. Each mode reports `nativeHost`
(`external` on the device), `nativeCallsPerFrame`, `nativeCallSink`, and for the descriptor modes
`nativeBytesPerFrame` and `nativeFieldCount`. The corpus reports cold and warm passes for both
descriptor modes with its own call, field and byte counts.

The steady-frame checks are:

| Check | Expected |
| --- | --- |
| `commandCount` in every mode | 1,425 |
| `drawCallsPerFrame` in every mode | 614 |
| `skippedDrawsPerFrame` in every mode | 0 |
| `nativeCallsPerFrame` in the three native modes | 1,455 |
| Sum of the per-method map in every mode | 1,455 |
| `nativeObjects.nativeCallSink` | 12,269,400 (40,898 per frame) |
| `nativePacked.nativeCallSink` | 16,462,800 (54,876 per frame) |
| `nativePacked.nativeFieldCount` | 9,647 |
| Corpus per pass, both modes | 256 calls, 15,834 fields |
| Corpus object mode bytes | 94,218 |
| Corpus packed mode bytes | 136,184 |

The bundle reports `nativeObjects.nativeFieldCount` as 0 when the object host is external: its
external object path does not accumulate the field counter, while the packed path counts through
the packer. The object-mode byte total still proves that the host read the same 9,647 fields,
because the byte ledger is a function of the same walk.

The v2 modes include the bundle's JavaScript proxy and, in packed mode, the JavaScript packing
cost. They bound the descriptor conversion and transfer, not a real WebGPU binding or GPU work.


## Build

Requirements: Android SDK with platform 36, build-tools 36, NDK 28.2.13676358, CMake 3.22.1,
JDK 17. The Gradle wrapper is in this folder.

```sh
cd bench/native-h2/android
scripts/fetch-jsc.sh          # downloads the AAR, writes libjsc.so and the C headers
./gradlew :app:assembleDebug
```

The checked-in `scripts/fetch-jsc.sh` selects r294992, and the checked-in asset is the canonical
bundle, so a default build produces the current APK `72f34bcb…` (27,060,712 bytes) at
`app/build/outputs/apk/debug/app-debug.apk`. This build contains the native-call hook and runs
both variants. The earlier phone matrix used `4f5f1650…`, with the same engine and without the
hook. To build the conservative r250231 cross-check app, set
`VERSION="250231.0.0"` in the fetch script, run it, replace the asset with the downleveled
file, set the engine label in `MainActivity` to r250231, and rebuild.

`scripts/fetch-jsc.sh` writes third-party files under `app/src/main/jniLibs/` and
`app/src/main/cpp/include/`; both stay out of git.

## Run on a device or emulator

The app runs the benchmark as soon as it starts and writes:

- the metadata on logcat tag `H2RESULT`, level I, message prefixed `H2META:`
- one result on logcat tag `H2RESULT`, level I, message prefixed `H2RESULT:` followed by one
  JSON object with five keys: `js`, `nativeHook`, `nativeObjects`, `nativePacked` and `corpus`.
  Every mode carries `runtime`, `frames`, `medianMs`, `p95Ms`, `commandCount` 1425,
  `drawCallsPerFrame` 614, `skippedDrawsPerFrame` 0 and its call counts. The three native modes
  also carry `nativeCallsPerFrame` 1455 and a non-zero `nativeCallSink`; the two descriptor modes
  carry `nativeBytesPerFrame` and `nativeFieldCount`. The corpus carries cold and warm passes.
  `js` alone reports `nativeCallsPerFrame` 0 and `nativeCallSink` 0.
- the JIT probe on logcat tag `H2RESULT`, level I, message prefixed `H2PROBE:`
- the same JSON to `Android/data/dev.null3d.h2bench/files/h2-result.json`; the line is about
  8.3 KB, so logcat may split it, and the file is the reliable copy.

With `--ez scene true` the app instead evaluates the scene bundle and writes one `H2SCENE:` line
on logcat tag `H2RESULT` and `Android/data/dev.null3d.h2bench/files/h2-scene-result.json`.

```sh
adb install -r app/build/outputs/apk/debug/app-debug.apk

# conservative: no JIT
adb shell am start -W -n dev.null3d.h2bench/.MainActivity
adb logcat -d -s H2RESULT:I
adb pull /sdcard/Android/data/dev.null3d.h2bench/files/h2-result.json

# optimistic: JIT
adb shell am start -W -n dev.null3d.h2bench/.MainActivity --ez jit true

# scene benchmark: TypeScript plus a JavaScript core stub
adb shell am start -W -n dev.null3d.h2bench/.MainActivity --ez scene true
adb pull /sdcard/Android/data/dev.null3d.h2bench/files/h2-scene-result.json
```

Package: `dev.null3d.h2bench`. Launch activity: `dev.null3d.h2bench.MainActivity`.

`scripts/run-device.sh [APK]` runs binding v2 without the JIT, binding v2 with the JIT, and the
scene benchmark on `$SERIAL` (default `emulator-5554`). It saves the logcat and the pulled result
files under `results/`. Each mode is a fresh process.

Benchmark options are a JSON object in the `options` intent extra, for example
`--es options '{"frames":300,"warmup":30,"repeats":3}'`. The scene path defaults to N=1000,
M=4096, 180 frames, 45 warm-up frames and 3 repeats; the same extra overrides them.

## Run on BrowserStack

The runner in `bench/native-h2/runner` uploads the APK and reads the `H2RESULT` marker from the
device log:

```sh
cd bench/native-h2/android
node ../runner/run.mjs --app app/build/outputs/apk/debug/app-debug.apk --platform android \
  --only galaxys24,pixel9 --build h2-android-jsc --parallel 2 --wait 300 --save-logs \
  --out results/browserstack-results.json
```

A run with `--dry-run` checks the account, the plan and the device names without starting a
session.

## Results

### Binding v2, descriptor modes

The current APK is `973f9577bd11bbc29308e8bb7e2de320925a469c5c77a7596e68d61d182b1139` (27,060,779
bytes). It embeds the final replay bundle `798e3d93…` (652,067 bytes) and the corrected scene
bundle `311ff605…` (1,390,760 bytes). One launch runs all four binding modes and the corpus. The
emulator (Android 16, API 36, arm64-v8a) validation runs are
`results/emulator-v2-973f957-no-jit-h2-result.json` and
`results/emulator-v2-973f957-jit-h2-result.json`:

| Run | Mode | Median | p95 | Calls/frame | Sink | Bytes/frame | Fields/frame |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| No JIT | `js` | 0.586 ms | 2.048 ms | 0 | 0 | - | - |
| No JIT | `nativeHook` | 1.088 ms | 1.189 ms | 1,455 | 698,644,500 | - | - |
| No JIT | `nativeObjects` | 2.984 ms | 3.233 ms | 1,455 | 12,269,400 | 40,898 | 0 |
| No JIT | `nativePacked` | 6.755 ms | 9.311 ms | 1,455 | 16,462,800 | 54,876 | 9,647 |
| JIT | `js` | 0.299 ms | 1.129 ms | 0 | 0 | - | - |
| JIT | `nativeHook` | 0.542 ms | 0.640 ms | 1,455 | 698,644,500 | - | - |
| JIT | `nativeObjects` | 2.216 ms | 4.124 ms | 1,455 | 12,269,400 | 40,898 | 0 |
| JIT | `nativePacked` | 3.603 ms | 5.998 ms | 1,455 | 16,462,800 | 54,876 | 9,647 |

Every mode reports 1,425 commands, 614 draws and 0 skipped draws. Both runs report
`packedHeaderMismatches` 0 and `packedFieldMismatches` 0, so every packed call named the right op
in word 0 and consumed exactly its declared payload. The corpus is 257 calls and 15,839 fields per
pass, 96,226 object bytes and 140,196 packed bytes. The summary is
`results/emulator-v2-SUMMARY.md`. The shared emulator made the JIT run noisy; the table reports the
medians over all measured frames, not a best repeat.

On the no-JIT emulator the object shape is about 1.9 ms and the packed shape about 5.7 ms above
the number-only hook. The emulator is not the phone; the phone rows below decide the budget. The
phone run used the same pinned APK and record names that start `s24plus-`; the note
`bench/native-h2/notes/h2-android-v2.md` carries the full record.

### Scene benchmark

A launch with `--ez scene true` evaluates `assets/scene-bench.js` and calls
`Null3DSceneBench.run(options)`. The defaults are N=1000, M=4096, 180 measured frames, 45 warm-up
frames and 3 repeats; the `options` intent extra can override them. The result is a synchronous
JSON string, logged as one `H2SCENE:` line and saved as `h2-scene-result.json`. Every result
carries the label `TypeScript pipeline plus a JavaScript core stub; this is not a Rust-core
figure.` The Gradle build copies the scene bundle into the APK at build time and does not edit the
scene source.

The Android JavaScriptCore build needs `JSC_useSharedArrayBuffer=true` for `Atomics`; the app sets
it only for scene contexts, so the binding environment is unchanged. The first scene bundle was
superseded because its frame clock and checksum were wrong; its run is not recorded. The corrected
bundle `311ff605…` adds `motionChanged`, `frameToFrameChanged`, `viewsMatch` and `dirtyClear` to
the result. The emulator validation runs are
`results/emulator-scene-973f957-no-jit-h2-scene-result.json` and
`results/emulator-scene-973f957-jit-h2-scene-result.json`:

| Run | Mode | Busy median | Busy p95 | Wall median | Crossings/frame |
| --- | --- | ---: | ---: | ---: | ---: |
| No JIT | `ts` | 4.463 ms | 4.701 ms | 4.465 ms | 20.04 |
| No JIT | `ts-faithful` | 5.450 ms | 5.703 ms | 5.454 ms | 20.05 |
| No JIT | `ts-faithful-replay` | 5.519 ms | 5.733 ms | 5.523 ms | 20.06 |
| JIT | `ts` | 1.136 ms | 2.867 ms | 1.137 ms | 20.01 |
| JIT | `ts-faithful` | 1.118 ms | 1.269 ms | 1.119 ms | 20.01 |
| JIT | `ts-faithful-replay` | 1.107 ms | 1.210 ms | 1.108 ms | 20.01 |

Every mode reports `motionChanged`, `frameToFrameChanged`, `viewsMatch` and `dirtyClear` true, so
the scene moves every frame and the checksum sees it. Every mode is deterministic, applies one
command record and 4,096 instance rows per frame, and reports four scene-array moves. The summary
is `results/emulator-scene-SUMMARY.md`. These are TypeScript-plus-stub figures on the emulator,
not phone figures and not a Rust-core figure.

### Phone results, Galaxy S24+

The S24+ (SM-S926B, Android 17, arm64-v8a) ran the same pinned APK. The JIT run reports
`android-jsc-jit` in every mode; the no-JIT run reports `android-jsc-nojit`.

Binding, median and p95:

| Run | Mode | Median | p95 | Calls/frame | Sink |
| --- | --- | ---: | ---: | ---: | ---: |
| no JIT | js | 1.066 ms | 1.164 ms | 0 | 0 |
| no JIT | nativeHook | 2.192 ms | 2.299 ms | 1,455 | 698,644,500 |
| no JIT | nativeObjects | 6.404 ms | 6.656 ms | 1,455 | 12,269,400 |
| no JIT | nativePacked | 14.786 ms | 22.562 ms | 1,455 | 16,462,800 |
| JIT | js | 0.536 ms | 0.629 ms | 0 | 0 |
| JIT | nativeHook | 1.289 ms | 1.330 ms | 1,455 | 698,644,500 |
| JIT | nativeObjects | 4.886 ms | 4.994 ms | 1,455 | 12,269,400 |
| JIT | nativePacked | 5.376 ms | 5.570 ms | 1,455 | 16,462,800 |

Every mode: 1,425 commands, 614 draws, 0 skipped, header and payload mismatches 0, corpus 257
calls and 15,839 fields per pass. The object sink is 40,898 bytes per frame and the packed sink
54,876 with 9,647 fields.

Scene, busy median and p95:

| Run | ts | ts-faithful | ts-faithful-replay |
| --- | ---: | ---: | ---: |
| no JIT | 9.568 / 9.756 ms | 10.990 / 11.191 ms | 11.033 / 11.317 ms |
| JIT | 2.639 / 2.693 ms | 2.266 / 2.321 ms | 2.205 / 2.313 ms |

Every scene mode reports `motionChanged`, `frameToFrameChanged`, `viewsMatch` and `dirtyClear`
true and is deterministic across its repeats. The records are
`results/s24plus-{no-jit,jit}-h2-result.json` and
`results/s24plus-scene{-jit}-h2-scene-result.json`; the summary is
`results/s24plus-v2-SUMMARY.md`. A second fresh session per mode was run with
`s24plus-run2-` names; its variance table is in the same summary. The first records were not
modified.

### Primary Android matrix, r294992 exact-bundle build, no JIT

APK SHA-256 `4f5f1650df05...`, 300 frames, 30 warm-up frames, 3 repeats, 900 measured frames.
Both sessions read the result from the device log.

| Device | OS | Runtime field | Median | p95 | Mean | Min | Max |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Samsung Galaxy S24 (SM-S921B) | Android 16.0 | `android-jsc-nojit` | 1.009 ms | 1.075 ms | 1.033 ms | 0.914 ms | 3.638 ms |
| Google Pixel 9 | Android 17.0 | `android-jsc-nojit` | 1.157 ms | 1.771 ms | 1.292 ms | 0.998 ms | 9.989 ms |

Per repeat medians: Galaxy S24 0.999, 1.009, 1.028 ms; Pixel 9 1.669, 1.161, 1.117 ms. Both
are about 1.0-1.2 ms per frame against the 8 ms Android budget.

Sessions:

- Galaxy S24: https://app-automate.browserstack.com/builds/fe31f7b804d70c3442936c1f8d7268b0d9f0654f/sessions/49480983d333c8cfbb56f1b7a6871c9fa262abe8
- Pixel 9: https://app-automate.browserstack.com/builds/fe31f7b804d70c3442936c1f8d7268b0d9f0654f/sessions/c2edb5884dc6c8e33afa21d7234ed747cafc4b07

### Conservative cross-check, r250231 build, no JIT

APK SHA-256 `26276e2f1885...`, same settings, same counters, downleveled asset:

| Device | OS | Runtime field | Median | p95 | Mean | Min | Max |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Samsung Galaxy S24 (SM-S921B) | Android 16.0 | `android-jsc-nojit` | 1.176 ms | 1.596 ms | 1.202 ms | 0.963 ms | 4.225 ms |
| Google Pixel 9 | Android 17.0 | `android-jsc-nojit` | 1.394 ms | 1.792 ms | 1.416 ms | 1.023 ms | 6.842 ms |

Per repeat medians: Galaxy S24 1.065, 1.200, 1.200 ms; Pixel 9 1.215, 1.395, 1.408 ms.

Sessions:

- Galaxy S24: https://app-automate.browserstack.com/builds/b902ba0d058a02dcf57d73cacacb684688ee54e8/sessions/834973505a10d038dc88d2fe24a92885cf70d3f9
- Pixel 9: https://app-automate.browserstack.com/builds/b902ba0d058a02dcf57d73cacacb684688ee54e8/sessions/cf65b590f7b573db45829026350b617509f247e2

### Emulator, Android 16 (API 36), arm64-v8a

Both builds report the same 1425 commands, 614 draws per frame and 0 skipped draws.

| Build | Mode | Median | p95 | Mean |
| --- | --- | --- | --- | --- |
| Primary, r294992 | No JIT | 0.604 ms | 1.778 ms | 0.835 ms |
| Primary, r294992 | JIT | 0.208 ms | 0.908 ms | 0.369 ms |
| Cross-check, r250231 | No JIT | 0.708 ms | 2.403 ms | 1.046 ms |
| Cross-check, r250231 | JIT | 0.223 ms | 0.998 ms | 0.431 ms |

### Native call cost

The bundle's `runModesJSON` runs both modes in one call and returns `{"js":…,"nativeHook":…}`.
With the hook active, each mock GPU method calls `globalThis.__h2NativeCall(op, a, b, c)` once
and adds the return value to a sink; the `js` run disables the hook. The host installs
`__h2NativeCall` as a JavaScriptCore C callback: it converts the numeric arguments, increments
a native counter, returns their sum, and does no GPU work.

One JavaScriptCore context evaluates the bundle, calls `runModesJSON` once with the default
no-JIT setting, 300 frames, 30 warm-up frames and 3 repeats, and returns both results on one
line. The current APK is `72f34bcb…` (27,060,712 bytes), bundle `8719a14c…` (590,843 bytes).

| Variant | Runtime label | Median | p95 | Mean |
| --- | --- | --- | --- | --- |
| JS-only (`js`) | `android-jsc-nojit` | 0.622 ms | 2.115 ms | 0.859 ms |
| Native calls (`nativeHook`) | `android-jsc-nojit` | 1.042 ms | 1.651 ms | 1.145 ms |

The native run made 1,455 calls in a measured frame, and 1,440,834 calls in total over setup,
warm-up and measured frames. The median frame grew by 0.420 ms, about 289 ns per
JavaScript-to-native call on this emulator.

The hook converts only numbers and ignores the real WebGPU descriptors and objects. A real
binding marshals more data and costs more per call. The figure is the added boundary cost on
the emulator, not a native WebGPU method and not a phone measurement.

### Local Galaxy S24+ cross-check

This is a local device check, not part of the BrowserStack matrix. The current APK
`72f34bcb…` ran on a Samsung Galaxy S24+ (SM-S926B, Android 17) over adb, once with the JIT
off and once with `--ez jit true`. Both modes came from the one-line result; each reports
1,425 commands, 614 draws per frame and 0 skipped draws.

| Mode | Runtime label | Replay median | Replay p95 | Native-hook median | Native-hook p95 | Added | Per call |
| --- | --- | --- | --- | --- | --- | --- | --- |
| No JIT | `android-jsc-nojit` | 1.146 ms | 1.613 ms | 2.230 ms | 2.336 ms | +1.084 ms | 745 ns |
| JIT | `android-jsc-jit` | 0.515 ms | 0.683 ms | 1.342 ms | 1.435 ms | +0.827 ms | 568 ns |

The JIT run confirms that the JIT engages on a phone: the replay is about 2.2 times faster and
the per-call binding cost falls from about 745 ns to 568 ns. Each run made 1,455 native calls
in a measured frame, with a sink of 698,644,500 and 1,440,834 calls in total over setup,
warm-up and measured frames.

Records: `results/s24plus-nojit-2026-12-02.json` and
`results/s24plus-jit-2026-12-02.json`.

## Limitations

- The mock device counts GPU calls; it does no GPU work. The result is a lower
  bound on the replay cost, not a frame time.
- The emulator is not a phone. Its CPU and memory system differ from a Galaxy S24 or a Pixel.
- The cross-check app's bundle is a syntax-downleveled copy because the r250231 parser cannot
  parse the canonical file. The downlevel is mechanical and the counters are identical, but
  the asset is not byte-identical to the iOS bundle.
- The r250231 cross-check engine is from 2021. Current iOS JavaScriptCore is newer.
- The JIT probe's float loop did not separate the modes; the mode claim comes from the
  JavaScriptCore option override, the integer probe, and the replay result itself.
