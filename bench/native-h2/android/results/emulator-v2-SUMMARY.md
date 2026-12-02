# Emulator validation: binding v2 on Android

This summary covers the emulator runs of the v2 host with the corrected bundles. It is not a phone
result.

- APK: `bench/native-h2/android/app/build/outputs/apk/debug/app-debug.apk`
- APK SHA-256: `f91b5cdd51a7509b3746766e8e5263332acb2122273eacc6c2845760d3cb3550`
- APK size: 27,060,779 bytes
- Embedded replay bundle: `000bfc025c4bcdafb5326e095b9e38d0563ae65f52dc42442d1f45ff1164e2cf`, 650,651 bytes
- Embedded scene bundle: `311ff605ddd888acb6e83a0a1da0778dc287ac7237f321350e542520bfaa7f11`, 1,390,760 bytes
- Embedded driver: `72a8c1442f5b8c921e26a70a2c776bee7a7d404250f357f65d9ef3bd6e010ead`
- Device: emulator `h2-bench`, Android 16 (API 36), arm64-v8a
- Engine: JavaScriptCore r294992
- Settings: 300 frames, 30 warm-up, 3 repeats, 20 corpus passes

| Run | Log | Result |
| --- | --- | --- |
| No JIT | `emulator-v2-f91b5cd-no-jit.log` | `emulator-v2-f91b5cd-no-jit-h2-result.json` |
| JIT | `emulator-v2-f91b5cd-jit.log` | `emulator-v2-f91b5cd-jit-h2-result.json` |

| Run | Mode | Median ms | p95 ms | Mean ms | Calls/frame | Sink | Bytes/frame | Fields/frame |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| no JIT | js | 0.590 | 1.686 | 0.762 | 0 | 0 | - | - |
| no JIT | nativeHook | 1.003 | 1.121 | 1.023 | 1,455 | 698,644,500 | - | - |
| no JIT | nativeObjects | 2.825 | 3.098 | 2.906 | 1,455 | 12,269,400 | 40,898 | 0 |
| no JIT | nativePacked | 6.543 | 9.024 | 6.751 | 1,455 | 16,462,800 | 54,876 | 9,647 |
| JIT | js | 0.319 | 1.034 | 0.423 | 0 | 0 | - | - |
| JIT | nativeHook | 0.520 | 0.590 | 0.531 | 1,455 | 698,644,500 | - | - |
| JIT | nativeObjects | 1.951 | 2.129 | 1.973 | 1,455 | 12,269,400 | 40,898 | 0 |
| JIT | nativePacked | 2.195 | 2.356 | 2.212 | 1,455 | 16,462,800 | 54,876 | 9,647 |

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
- The corpus reports 256 calls and 15,834 fields per pass, 94,218 object bytes and 136,184 packed
  bytes. Warm medians: no JIT object 2.421 ms, packed 9.139 ms; JIT object 1.493 ms, packed
  1.433 ms.
- `nativeHook.nativeCallTotal` is 1,440,834, unchanged from v1.

The bundle reports `nativeObjects.nativeFieldCount` as 0 for an external object host by design.
The exact object byte total still proves the host read the same 9,647 fields.

The emulator is not the phone. The S24+ runs are pending; see `s24plus-v2-PENDING.txt`. Earlier
`emulator-v2-*` records came from superseded bundles and are not accepted.
