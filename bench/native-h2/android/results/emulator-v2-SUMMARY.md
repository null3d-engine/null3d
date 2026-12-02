# Emulator validation: binding v2 on Android

This summary covers the emulator runs of the v2 host. It is not a phone result.

- APK: `bench/native-h2/android/app/build/outputs/apk/debug/app-debug.apk`
- APK SHA-256: `72f28b3dab6d46ea81cd863e11d999dcb388d1ed1c7314a1a868bd2eba0916d6`
- APK size: 27,060,712 bytes
- Embedded bundle: `e46237ea1fc7a35feb0fe24735075472168090824556e7974e27db8be384830f`, 649,708 bytes
- Embedded driver: `72a8c1442f5b8c921e26a70a2c776bee7a7d404250f357f65d9ef3bd6e010ead`
- Device: emulator `h2-bench`, Android 16 (API 36), arm64-v8a
- Engine: JavaScriptCore r294992
- Settings: 300 frames, 30 warm-up, 3 repeats, 20 corpus passes

| Run | Log | Result |
| --- | --- | --- |
| No JIT | `emulator-v2-no-jit.log` | `emulator-v2-no-jit.json` |
| JIT | `emulator-v2-jit.log` | `emulator-v2-jit.json` |

| Run | Mode | Median ms | p95 ms | Mean ms | Calls/frame | Sink | Bytes/frame | Fields/frame |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| no JIT | js | 0.596 | 2.014 | 0.887 | 0 | 0 | - | - |
| no JIT | nativeHook | 1.102 | 1.276 | 1.129 | 1,455 | 698,644,500 | - | - |
| no JIT | nativeObjects | 2.994 | 3.270 | 3.084 | 1,455 | 12,269,400 | 40,898 | 0 |
| no JIT | nativePacked | 6.755 | 9.312 | 6.977 | 1,455 | 16,462,800 | 54,876 | 9,647 |
| JIT | js | 0.293 | 1.134 | 0.460 | 0 | 0 | - | - |
| JIT | nativeHook | 0.539 | 0.652 | 0.557 | 1,455 | 698,644,500 | - | - |
| JIT | nativeObjects | 2.022 | 2.224 | 2.058 | 1,455 | 12,269,400 | 40,898 | 0 |
| JIT | nativePacked | 2.354 | 2.539 | 2.378 | 1,455 | 16,462,800 | 54,876 | 9,647 |

Checks, both runs:

- Every mode: `commandCount` 1,425, `drawCallsPerFrame` 614, `skippedDrawsPerFrame` 0, and the sum
  of the method entries in `gpuCallsPerFrame` (excluding `nativeCalls` and `nativeSink`) is 1,455.
- The three native modes report 1,455 calls per frame; `js` reports 0 and a zero sink.
- `nativeObjects.nativeCallSink` is 12,269,400 and `nativeBytesPerFrame` is 40,898.
- `nativePacked.nativeCallSink` is 16,462,800, `nativeBytesPerFrame` is 54,876 and
  `nativeFieldCount` is 9,647.
- `packedFieldMismatches` is 0: every packed call consumed exactly the payload that word 1
  declares.
- The corpus reports 256 calls and 15,834 fields per pass, 94,218 object bytes and 136,184 packed
  bytes. Warm medians: no JIT object 2.444 ms, packed 9.644 ms; JIT object 1.558 ms, packed
  1.525 ms.
- `nativeHook.nativeCallTotal` is 1,440,834, unchanged from v1.

The bundle reports `nativeObjects.nativeFieldCount` as 0 for an external object host by design.
The exact object byte total still proves the host read the same 9,647 fields.

The emulator is not the phone. The S24+ runs are pending; see `s24plus-v2-PENDING.txt`.
