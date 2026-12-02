# H2 binding v2 on Android

Status: the host implements the v2 contract and passes every check on the emulator. The Galaxy
S24+ phone runs are not done: the device is offline and adb does not list it. The phone section
states what remains.

## App, bundle and records

- APK: `bench/native-h2/android/app/build/outputs/apk/debug/app-debug.apk`
- APK SHA-256: `72f28b3dab6d46ea81cd863e11d999dcb388d1ed1c7314a1a868bd2eba0916d6`
- APK size: 27,060,712 bytes, arm64-v8a debug build
- Package `dev.null3d.h2bench`, activity `dev.null3d.h2bench.MainActivity`
- Engine: JavaScriptCore r294992 from `jsc-android` 294992.0.0
- Bundle: `bench/native-h2/replay/replay-bench.js`, 649,708 bytes, SHA-256
  `e46237ea1fc7a35feb0fe24735075472168090824556e7974e27db8be384830f`
- The APK embeds that bundle unchanged; the `assets/replay-bench.js` hash inside the APK is the
  same `e46237ea…`. `assets/driver.js` is `72a8c1442f5b8c921e26a70a2c776bee7a7d404250f357f65d9ef3bd6e010ead`.

Validation runs, emulator Android 16 (API 36), arm64-v8a, one fresh process each:

| Run | Raw log | Raw result |
| --- | --- | --- |
| No JIT | `bench/native-h2/android/results/emulator-v2-no-jit.log` | `bench/native-h2/android/results/emulator-v2-no-jit.json` |
| JIT | `bench/native-h2/android/results/emulator-v2-jit.log` | `bench/native-h2/android/results/emulator-v2-jit.json` |

The summary that names the pinned APK, both runs and every check is
`bench/native-h2/android/results/emulator-v2-SUMMARY.md`. The phone placeholder is
`bench/native-h2/android/results/s24plus-v2-PENDING.txt`.

The phone records will be added at the same paths with `s24plus-v2-…` names when the device is
attached.

## Hooks

The app installs three callbacks on the JavaScriptCore global object before it evaluates the
bundle:

- `__h2NativeCall(op, a, b, c)` is the v1 hook, unchanged. It converts up to four numbers, counts
  the call and returns their sum. The v2 modes never call it, so `nativeCallTotal` for the
  `nativeHook` mode stays 1,440,834.
- `__h2NativeCallObject(op, ...args)` receives the mock method's real arguments, up to eight, in
  their original positions. It reads every field that `Null3DReplayBench.nativeFields` lists for
  the op, in that order, and returns the logical bytes it read.
- `__h2NativeCallPacked(op, view)` receives the reused `Uint32Array`. It reads word 1 for the
  payload length, reads only those payload words, and returns the whole view's bytes,
  `(payload + 2) × 4`.

The object ledger follows the bundle's codec. A property read costs one field. An integer, boolean
or single-precision number costs four bytes and a double eight. A required string costs two fields
and its length word plus two bytes per UTF-16 code unit; an optional string adds a presence field.
A data sample costs its length word plus one word per four sampled bytes. Strings are converted to
UTF-8, and typed arrays and array buffers are read through their backing bytes. The host keeps no
`JSValue` after a call.

## Emulator validation results

One launch runs `js`, `nativeHook`, `nativeObjects`, `nativePacked` and the corpus. Every mode
reports 1,425 commands, 614 draws and 0 skipped draws, and every per-method map sums to 1,455.

Median and p95 in milliseconds per frame, 300 frames, 30 warm-up, 3 repeats.

| Run | Mode | Median | p95 | Calls/frame | Sink | Bytes/frame | Fields/frame |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| no JIT | `js` | 0.596 | 2.014 | 0 | 0 | - | - |
| no JIT | `nativeHook` | 1.102 | 1.276 | 1,455 | 698,644,500 | - | - |
| no JIT | `nativeObjects` | 2.994 | 3.270 | 1,455 | 12,269,400 | 40,898 | 0 |
| no JIT | `nativePacked` | 6.755 | 9.312 | 1,455 | 16,462,800 | 54,876 | 9,647 |
| JIT | `js` | 0.293 | 1.134 | 0 | 0 | - | - |
| JIT | `nativeHook` | 0.539 | 0.652 | 1,455 | 698,644,500 | - | - |
| JIT | `nativeObjects` | 2.022 | 2.224 | 1,455 | 12,269,400 | 40,898 | 0 |
| JIT | `nativePacked` | 2.354 | 2.539 | 1,455 | 16,462,800 | 54,876 | 9,647 |

The sinks are the sums over the 300 measured frames of the last repeat. The byte figures equal the
bundle's reference: 40,898 bytes per frame in object mode and 54,876 in packed mode. The packed
field count is the bundle's 9,647 per frame. The object field count is 0 because the bundle's
external object path does not accumulate fields; the equal byte total proves the host read the
same 9,647 fields, because the byte ledger is a function of the same walk.

The host checks that every packed call consumes exactly the payload that word 1 declares. Both
runs report `packedFieldMismatches` 0, so the packed field walk in this host and the bundle's
packer agree for every steady-frame and corpus op. The JIT run's `js` maximum is 22.99 ms, a
scheduling spike; the medians are stable.

On the no-JIT emulator the object shape sits about 1.9 ms above the number-only hook (2.994 ms
against 1.102 ms), and the packed shape about 5.7 ms above it (6.755 ms). The emulator is not the
phone. The earlier local check put the phone near twice the emulator on the v1 hook, so only the
phone rows can decide whether either descriptor shape fits the frame budget. No extrapolated phone
figure is given.

Corpus, 256 calls per pass, 20 warm passes:

| Run | Mode | Cold ms | Warm median ms | Warm p95 ms | Fields/pass | Bytes/pass |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| no JIT | object | 2.918 | 2.444 | 2.579 | 15,834 | 94,218 |
| no JIT | packed | 9.683 | 9.644 | 10.551 | 15,834 | 136,184 |
| JIT | object | 2.959 | 1.558 | 1.687 | 15,834 | 94,218 |
| JIT | packed | 1.889 | 1.525 | 1.702 | 15,834 | 136,184 |

The corpus counts are the bundle's own, computed from the same fresh descriptors. The host runs
every corpus call, but the corpus does not feed the host's return into a sink.

## Phone runs

Not done. The S24+ (serial withheld) was on adb at 14:19 and then dropped. It did not return:
`adb devices` listed only the emulator, and its remote-debugging link was offline. The placeholder
record is `bench/native-h2/android/results/s24plus-v2-PENDING.txt`; it holds no measurement. The
prepared command is:

```sh
cd bench/native-h2/android
SERIAL=<device-serial> scripts/run-device.sh
```

That runs the APK once with no JIT and once with `--ez jit true`, each a fresh process. The full
JSON for each run is pulled from
`/sdcard/Android/data/dev.null3d.h2bench/files/h2-result.json` and saved under `results/`. The
acceptance checks are the table in `bench/native-h2/notes/h2-binding-schema.md` section 8: 1,455
calls in each v2 mode, a non-zero sink equal to the bytes read, 1,425 commands, 614 draws, 0
skipped, a per-method sum of 1,455, and the corpus figures above.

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
- **The v2 figures include JavaScript work.** The bundle wraps the mock objects in a proxy for the
  v2 modes, and packed mode pays the JavaScript packing cost. The figures bound the descriptor
  conversion and transfer, not a real WebGPU binding, driver or GPU.
- **Mode order is fixed.** The bundle runs `js`, `nativeHook`, `nativeObjects`, `nativePacked`,
  then the corpus in one process. Later modes see warm caches; the result has per-repeat medians
  but no paired ordering delta.
- **The desktop reference is not the phone.** The Node figures in `h2-binding-v2.md` and the
  emulator figures above use different hosts. Only the phone rows belong in the phone comparison.
