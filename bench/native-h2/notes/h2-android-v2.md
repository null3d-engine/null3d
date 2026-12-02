# H2 binding v2 and scene benchmark on Android

Status: the host implements the v2 contract and the scene path, and both pass on the emulator with
the final bundles. The Galaxy S24+ phone runs are not done: the device is offline and adb does not
list it. The phone section states what remains.

## App, bundles and records

- APK: `bench/native-h2/android/app/build/outputs/apk/debug/app-debug.apk`
- APK SHA-256: `973f9577bd11bbc29308e8bb7e2de320925a469c5c77a7596e68d61d182b1139`
- APK size: 27,060,779 bytes, arm64-v8a debug build
- Package `dev.null3d.h2bench`, activity `dev.null3d.h2bench.MainActivity`
- Engine: JavaScriptCore r294992 from `jsc-android` 294992.0.0
- Replay bundle: `bench/native-h2/replay/replay-bench.js`, 652,067 bytes, SHA-256
  `798e3d938b575908daf674717ea9f6ae5be04ea9eaac89356aa6e7507d3e78d2`
- Scene bundle: `bench/native-h2/scene/scene-bench.js`, 1,390,760 bytes, SHA-256
  `311ff605ddd888acb6e83a0a1da0778dc287ac7237f321350e542520bfaa7f11`, built from the corrected
  source at commit `7b74a4b2b`
- Both bundles are embedded unchanged. The APK's `assets/replay-bench.js` and
  `assets/scene-bench.js` hashes equal the two above. `assets/driver.js` is
  `72a8c1442f5b8c921e26a70a2c776bee7a7d404250f357f65d9ef3bd6e010ead`.

Emulator validation runs, Android 16 (API 36), arm64-v8a, one fresh process each:

| Run | Raw log | Raw result |
| --- | --- | --- |
| Binding, no JIT | `bench/native-h2/android/results/emulator-v2-973f957-no-jit.log` | `bench/native-h2/android/results/emulator-v2-973f957-no-jit-h2-result.json` |
| Binding, JIT | `bench/native-h2/android/results/emulator-v2-973f957-jit.log` | `bench/native-h2/android/results/emulator-v2-973f957-jit-h2-result.json` |
| Scene, no JIT | `bench/native-h2/android/results/emulator-scene-973f957-no-jit.log` | `bench/native-h2/android/results/emulator-scene-973f957-no-jit-h2-scene-result.json` |
| Scene, JIT | `bench/native-h2/android/results/emulator-scene-973f957-jit.log` | `bench/native-h2/android/results/emulator-scene-973f957-jit-h2-scene-result.json` |

The summaries are `bench/native-h2/android/results/emulator-v2-SUMMARY.md` and
`bench/native-h2/android/results/emulator-scene-SUMMARY.md`. The phone placeholder is
`bench/native-h2/android/results/s24plus-v2-PENDING.txt`.

The earlier `emulator-*` records were produced by superseded APKs and bundles. The four records
above are the accepted emulator records; they all name APK `973f9577…`.

## Binding hooks

The app installs three callbacks on the JavaScriptCore global object before it evaluates the
replay bundle:

- `__h2NativeCall(op, a, b, c)` is the v1 hook, unchanged. It converts up to four numbers, counts
  the call and returns their sum. The v2 modes never call it, so `nativeCallTotal` for the
  `nativeHook` mode stays 1,440,834.
- `__h2NativeCallObject(op, ...args)` receives the mock method's real arguments, up to eight, in
  their original positions. It reads every field that `Null3DReplayBench.nativeFields` lists for
  the op, in that order, and returns the logical bytes it read.
- `__h2NativeCallPacked(op, view)` receives the reused `Uint32Array`. It reads word 1 for the
  payload length, checks that word 0 equals the `op` argument and fails the call with a JavaScript
  error when it does not, reads the payload words, and returns the whole view's bytes,
  `(payload + 2) × 4`.

The object ledger follows the bundle's codec. A property read costs one field. An integer, boolean
or single-precision number costs four bytes and a double eight. A required string costs two fields
and its length word plus two bytes per UTF-16 code unit; an optional string adds a presence field.
A data sample costs its length word plus one word per four sampled bytes. Strings are converted to
UTF-8, and typed arrays and array buffers are read through their backing bytes. The host keeps no
`JSValue` after a call.

The scene path does not install or call these hooks.

## Emulator binding results

One launch runs `js`, `nativeHook`, `nativeObjects`, `nativePacked` and the corpus. Every mode
reports 1,425 commands, 614 draws and 0 skipped draws, and every per-method map sums to 1,455.

Median and p95 in milliseconds per frame, 300 frames, 30 warm-up, 3 repeats.

| Run | Mode | Median | p95 | Calls/frame | Sink | Bytes/frame | Fields/frame |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| no JIT | `js` | 0.586 | 2.048 | 0 | 0 | - | - |
| no JIT | `nativeHook` | 1.088 | 1.189 | 1,455 | 698,644,500 | - | - |
| no JIT | `nativeObjects` | 2.984 | 3.233 | 1,455 | 12,269,400 | 40,898 | 0 |
| no JIT | `nativePacked` | 6.755 | 9.311 | 1,455 | 16,462,800 | 54,876 | 9,647 |
| JIT | `js` | 0.299 | 1.129 | 0 | 0 | - | - |
| JIT | `nativeHook` | 0.542 | 0.640 | 1,455 | 698,644,500 | - | - |
| JIT | `nativeObjects` | 2.216 | 4.124 | 1,455 | 12,269,400 | 40,898 | 0 |
| JIT | `nativePacked` | 3.603 | 5.998 | 1,455 | 16,462,800 | 54,876 | 9,647 |

The sinks are the sums over the 300 measured frames of the last repeat. The byte figures equal the
bundle's reference: 40,898 bytes per frame in object mode and 54,876 in packed mode. The packed
field count is the bundle's 9,647 per frame. The object field count is 0 because the bundle's
external object path does not accumulate fields; the equal byte total proves the host read the
same 9,647 fields, because the byte ledger is a function of the same walk.

The host checks the packed header and the payload consumption. Both runs report
`packedHeaderMismatches` 0 and `packedFieldMismatches` 0, so every packed call named the right op
in word 0 and the host consumed exactly the payload that word 1 declares. The Android host is an
independent decoder of the packed fields; its matching sink and clean header are the cross-check
on the bundle's packer.

The shared emulator makes the JIT run noisy: `nativeObjects` per-repeat medians were 2.058, 2.799
and 2.897 ms, and `nativePacked` per-repeat medians 3.434, 3.683 and 3.495 ms. The table reports
the medians over all measured frames, not a best repeat.

On the no-JIT emulator the object shape sits about 1.9 ms above the number-only hook (2.984 ms
against 1.088 ms), and the packed shape about 5.7 ms above it (6.755 ms). The emulator is not the
phone. The earlier local check put the phone near twice the emulator on the v1 hook, so only the
phone rows can decide whether either descriptor shape fits the frame budget. No extrapolated phone
figure is given.

Corpus, 257 calls per pass, 20 warm passes. The corpus now includes one `createShaderModule` with
a realistic WGSL string:

| Run | Mode | Cold ms | Warm median ms | Warm p95 ms | Fields/pass | Bytes/pass |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| no JIT | object | 2.421 | 1.690 | 1.783 | 15,839 | 96,226 |
| no JIT | packed | 11.778 | 8.558 | 8.987 | 15,839 | 140,196 |
| JIT | object | 9.642 | 1.943 | 2.407 | 15,839 | 96,226 |
| JIT | packed | 2.666 | 1.626 | 2.060 | 15,839 | 140,196 |

The corpus counts are the bundle's own, computed from the same fresh descriptors and the reused
resource objects. The host runs every corpus call, but the corpus does not feed the host's return
into a sink.

## Scene benchmark path

A launch with `--ez scene true` evaluates `assets/scene-bench.js` instead of the replay bundle and
calls `globalThis.Null3DSceneBench.run(options)`. The default options are `n` 1000, `m` 4096,
`frames` 180, `warmup` 45 and `repeats` 3; the `options` intent extra can override any of them. The
bundle's `detail` default stays on, so the N sweep and the command-record measurement also run.
The result is a synchronous JSON string, logged as one `H2SCENE:` line and saved as
`h2-scene-result.json` beside the binding result.

The Gradle build copies `bench/native-h2/scene/scene-bench.js` from a generated asset directory
into the APK on every build. The scene source is not edited.

Every scene result carries the label `TypeScript pipeline plus a JavaScript core stub; this is not
a Rust-core figure.` It is never a native-core figure. The log line carries the same JSON and
therefore the same label.

The Android JavaScriptCore build does not expose `Atomics` by default. The scene harness uses
`Atomics.store` on its control slots, so a scene launch without the shared-array-buffer option
fails with `ReferenceError: Can't find variable: Atomics`. The host sets
`JSC_useSharedArrayBuffer=true` before it creates a context for the scene path only. The binding
path leaves the option at its default, so its environment is unchanged. This is a port constraint:
the same app on an engine that exposes `Atomics` does not need the option.

The first scene bundle `a9e1718f…` was superseded by the adversarial review because it treated the
frame delta as absolute time, so the objects did not move, and its checksum sampled one component
per vector. Its run is not recorded. The corrected bundle `311ff605…` accumulates absolute sketch
time and hashes every component, and it adds `motionChanged`, `frameToFrameChanged`, `viewsMatch`
and `dirtyClear` to the result.

Emulator scene results, ms per frame over 540 measured samples (180 frames, 3 repeats), N=1000,
M=4096:

| Run | Mode | Busy median | Busy p95 | Wall median | Crossings/frame |
| --- | --- | ---: | ---: | ---: | ---: |
| no JIT | `ts` | 4.463 | 4.701 | 4.465 | 20.04 |
| no JIT | `ts-faithful` | 5.450 | 5.703 | 5.454 | 20.05 |
| no JIT | `ts-faithful-replay` | 5.519 | 5.733 | 5.523 | 20.06 |
| JIT | `ts` | 1.136 | 2.867 | 1.137 | 20.01 |
| JIT | `ts-faithful` | 1.118 | 1.269 | 1.119 | 20.01 |
| JIT | `ts-faithful-replay` | 1.107 | 1.210 | 1.108 | 20.01 |

Every mode reports `motionChanged`, `frameToFrameChanged`, `viewsMatch` and `dirtyClear` true, and
every repeat reports `motionChanged` true. Every mode is deterministic across its three repeats,
applies one command record per frame and 4,096 instance rows, and reports four scene-array moves.
The no-JIT run settled after about 78 s and the JIT run after about 18 s.

The command-record cost is 661.47 ns per record no-JIT and 138.64 ns with the JIT. The per-object
slope is about 2,026 ns no-JIT and about 322 ns with the JIT in the `ts` mode.

The `ts` mode is the TypeScript setters, command ring, property stepping, publishing and memory
protocol plus the cost of calling the stub; its core compute is absent. The faithful modes add a
JavaScript implementation of the core loops, which is a surrogate, not the Rust core. The
integrated mode also walks a captured draw list with a counter-only backend.

## Phone runs

Not done. The S24+ (serial withheld) was on adb at 14:19 and then dropped. It did not return:
`adb devices` listed only the emulator, and its remote-debugging link was offline. The placeholder
record is `bench/native-h2/android/results/s24plus-v2-PENDING.txt`; it holds no measurement.

Three runs are required with the pinned APK, each a fresh process:

```sh
cd bench/native-h2/android
SERIAL=<device-serial> scripts/run-device.sh
```

The script runs binding v2 without the JIT, binding v2 with the JIT, and the scene benchmark, and
pulls `h2-result.json` or `h2-scene-result.json` for each run. The acceptance checks for binding
are schema section 8: 1,455 calls in each v2 mode, a non-zero sink equal to the bytes read, 1,425
commands, 614 draws, 0 skipped, a per-method sum of 1,455, no packed header or payload mismatch,
and the corpus figures above. The scene run is accepted when every mode reports `motionChanged`,
`frameToFrameChanged`, `viewsMatch` and `dirtyClear` true, one record per frame and the same
crossing count, and the label is the TypeScript-plus-stub label.

## Deviations and failures

- **Object field count is 0 for an external host.** The bundle counts fields only in its
  JavaScript object reader and in the packer. For an external object host it reports 0, while the
  packed mode reports 9,647. This is a bundle limitation, stated in `h2-binding-v2.md`. The object
  byte total still matches the reference exactly, so the host's walk is the same.
- **Four engine fields are deliberately not read.** The schema leaves out `vertex.constants`,
  `premultipliedAlpha`, and the layout fields `minBindingSize` and `hasDynamicOffset`. The host
  does not read them; adding reads would widen the contract.
- **`setBindGroup` object mode does not read the offsets array length.** The schema note says it
  does; the executable codec reads the count, the start and that many elements. The host follows
  the codec. The frame and corpus byte totals match, so the difference changes no measured read.
- **The corpus discards the host's return.** It times the calls but reports the counts its codec
  computes. The host still executes every corpus call.
- **A clear value can be absent.** A loading color attachment has no `clearValue`. The host reads
  the four parts from the missing object as zero, as the codec does.
- **The scene path needs the shared-array-buffer option.** Without `JSC_useSharedArrayBuffer=true`,
  the scene bundle fails at `Atomics`. The host sets it for scene contexts only.
- **The scene bundle's first version is discarded.** Its clock and checksum were wrong; no result
  from `a9e1718f…` is recorded.
- **The v2 and scene figures include JavaScript work.** The bundle wraps the mock objects in a
  proxy for the v2 modes, and packed mode pays the JavaScript packing cost. The scene figures
  include the TypeScript pipeline and a JavaScript core stub. Neither is a real WebGPU binding,
  driver, GPU or native core.
- **Mode order is fixed.** The bundle runs `js`, `nativeHook`, `nativeObjects`, `nativePacked`,
  then the corpus in one process. Later modes see warm caches; the result has per-repeat medians
  but no paired ordering delta.
- **The desktop reference is not the phone.** The Node figures in `h2-binding-v2.md` and the
  emulator figures above use different hosts. Only the phone rows belong in the phone comparison.
