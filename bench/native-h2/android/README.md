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
  JSON object with two keys: `js` and `nativeHook`. Both objects carry `runtime`, `frames`,
  `medianMs`, `p95Ms`, `commandCount` 1425, `drawCallsPerFrame` 614,
  `skippedDrawsPerFrame` 0 and `nativeCallsPerFrame` (0 for `js`, 1455 for `nativeHook`).
  `nativeHook` also carries `nativeCallTotal`, `deltaMedianMs` and `nativeNanosPerCall`.
- the JIT probe on logcat tag `H2RESULT`, level I, message prefixed `H2PROBE:`
- the same JSON to `Android/data/dev.null3d.h2bench/files/h2-result.json`

```sh
adb install -r app/build/outputs/apk/debug/app-debug.apk

# conservative: no JIT
adb shell am start -W -n dev.null3d.h2bench/.MainActivity
adb logcat -d -s H2RESULT:I

# optimistic: JIT
adb shell am start -W -n dev.null3d.h2bench/.MainActivity --ez jit true
```

Package: `dev.null3d.h2bench`. Launch activity: `dev.null3d.h2bench.MainActivity`.

`scripts/run-device.sh [APK]` runs both modes on `$SERIAL` (default `emulator-5554`) and saves
the logcat under `results/`. Each mode is a fresh process.

Benchmark options are a JSON object in the `options` intent extra, for example
`--es options '{"frames":300,"warmup":30,"repeats":3}'`.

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
