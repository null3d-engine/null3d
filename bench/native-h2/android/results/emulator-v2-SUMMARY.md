# Emulator validation: binding v2 on Android

This summary covers the emulator runs of the v2 host with the final bundles. It is not a phone
result.

- APK: `bench/native-h2/android/app/build/outputs/apk/debug/app-debug.apk`
- APK SHA-256: `973f9577bd11bbc29308e8bb7e2de320925a469c5c77a7596e68d61d182b1139`
- APK size: 27,060,779 bytes
- Embedded replay bundle: `798e3d938b575908daf674717ea9f6ae5be04ea9eaac89356aa6e7507d3e78d2`, 652,067 bytes
- Embedded scene bundle: `311ff605ddd888acb6e83a0a1da0778dc287ac7237f321350e542520bfaa7f11`, 1,390,760 bytes
- Embedded driver: `72a8c1442f5b8c921e26a70a2c776bee7a7d404250f357f65d9ef3bd6e010ead`
- Device: emulator `h2-bench`, Android 16 (API 36), arm64-v8a
- Engine: JavaScriptCore r294992
- Settings: 300 frames, 30 warm-up, 3 repeats, 20 corpus passes

| Run | Log | Result |
| --- | --- | --- |
| No JIT | `emulator-v2-973f957-no-jit.log` | `emulator-v2-973f957-no-jit-h2-result.json` |
| JIT | `emulator-v2-973f957-jit.log` | `emulator-v2-973f957-jit-h2-result.json` |

| Run | Mode | Median ms | p95 ms | Mean ms | Calls/frame | Sink | Bytes/frame | Fields/frame |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| no JIT | js | 0.586 | 2.048 | 0.819 | 0 | 0 | - | - |
| no JIT | nativeHook | 1.088 | 1.189 | 1.110 | 1,455 | 698,644,500 | - | - |
| no JIT | nativeObjects | 2.984 | 3.233 | 3.073 | 1,455 | 12,269,400 | 40,898 | 0 |
| no JIT | nativePacked | 6.755 | 9.311 | 6.968 | 1,455 | 16,462,800 | 54,876 | 9,647 |
| JIT | js | 0.299 | 1.129 | 0.431 | 0 | 0 | - | - |
| JIT | nativeHook | 0.542 | 0.640 | 0.557 | 1,455 | 698,644,500 | - | - |
| JIT | nativeObjects | 2.216 | 4.124 | 2.752 | 1,455 | 12,269,400 | 40,898 | 0 |
| JIT | nativePacked | 3.603 | 5.998 | 3.636 | 1,455 | 16,462,800 | 54,876 | 9,647 |

Checks, both runs:

- Every mode: `commandCount` 1,425, `drawCallsPerFrame` 614, `skippedDrawsPerFrame` 0, and the sum
  of the method entries in `gpuCallsPerFrame` (excluding `nativeCalls` and `nativeSink`) is 1,455.
- The three native modes report 1,455 calls per frame; `js` reports 0 and a zero sink.
- `nativeObjects.nativeCallSink` is 12,269,400 and `nativeBytesPerFrame` is 40,898.
- `nativePacked.nativeCallSink` is 16,462,800, `nativeBytesPerFrame` is 54,876 and
  `nativeFieldCount` is 9,647.
- `packedHeaderMismatches` is 0: packed word 0 named the op argument on every call.
- `packedFieldMismatches` is 0: every packed call consumed exactly the payload that word 1
  declares.
- The corpus reports 257 calls and 15,839 fields per pass, 96,226 object bytes and 140,196 packed
  bytes. Warm medians: no JIT object 1.690 ms, packed 8.558 ms; JIT object 1.943 ms, packed
  1.626 ms.
- `nativeHook.nativeCallTotal` is 1,440,834, unchanged from v1.

The bundle reports `nativeObjects.nativeFieldCount` as 0 for an external object host by design.
The exact object byte total still proves the host read the same 9,647 fields.

The shared emulator made the JIT run noisy: `nativeObjects` per-repeat medians were 2.058, 2.799
and 2.897 ms, and `nativePacked` per-repeat medians 3.434, 3.683 and 3.495 ms. The table reports
the medians over all measured frames.

The emulator is not the phone. The phone runs are in `s24plus-v2-SUMMARY.md` and use the same
pinned APK. Earlier `emulator-*` records came from superseded bundles and are not accepted.
