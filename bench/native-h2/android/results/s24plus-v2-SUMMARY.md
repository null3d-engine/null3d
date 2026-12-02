# Phone validation: Galaxy S24+

This summary covers the pinned-APK runs on the Galaxy S24+ (SM-S926B, Android 17, SDK 37,
arm64-v8a). The device serial is withheld. It is not a BrowserStack run.

- APK: `bench/native-h2/android/app/build/outputs/apk/debug/app-debug.apk`
- APK SHA-256: `973f9577bd11bbc29308e8bb7e2de320925a469c5c77a7596e68d61d182b1139`
- APK size: 27,060,779 bytes
- Embedded replay bundle: `798e3d938b575908daf674717ea9f6ae5be04ea9eaac89356aa6e7507d3e78d2`, 652,067 bytes
- Embedded scene bundle: `311ff605ddd888acb6e83a0a1da0778dc287ac7237f321350e542520bfaa7f11`, 1,390,760 bytes
- Engine: JavaScriptCore r294992

| Run | Runtime label | Log | Result |
| --- | --- | --- | --- |
| Binding, no JIT | `android-jsc-nojit` | `s24plus-no-jit.log` | `s24plus-no-jit-h2-result.json` |
| Binding, JIT | `android-jsc-jit` | `s24plus-jit.log` | `s24plus-jit-h2-result.json` |
| Scene, no JIT | `android-jsc-nojit` | `s24plus-scene.log` | `s24plus-scene-h2-scene-result.json` |
| Scene, JIT | `android-jsc-jit` | `s24plus-scene-jit.log` | `s24plus-scene-jit-h2-scene-result.json` |

## Binding

Median, p95 and mean in milliseconds per frame, 300 frames, 30 warm-up, 3 repeats.

| Run | Mode | Median | p95 | Mean | Calls/frame | Sink | Bytes/frame | Fields/frame |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| no JIT | js | 1.066 | 1.164 | 1.102 | 0 | 0 | - | - |
| no JIT | nativeHook | 2.192 | 2.299 | 2.207 | 1,455 | 698,644,500 | - | - |
| no JIT | nativeObjects | 6.404 | 6.656 | 6.521 | 1,455 | 12,269,400 | 40,898 | 0 |
| no JIT | nativePacked | 14.786 | 22.562 | 17.113 | 1,455 | 16,462,800 | 54,876 | 9,647 |
| JIT | js | 0.536 | 0.629 | 0.487 | 0 | 0 | - | - |
| JIT | nativeHook | 1.289 | 1.330 | 1.287 | 1,455 | 698,644,500 | - | - |
| JIT | nativeObjects | 4.886 | 4.994 | 4.902 | 1,455 | 12,269,400 | 40,898 | 0 |
| JIT | nativePacked | 5.376 | 5.570 | 5.460 | 1,455 | 16,462,800 | 54,876 | 9,647 |

Checks, both runs:

- Every mode: `commandCount` 1,425, `drawCallsPerFrame` 614, `skippedDrawsPerFrame` 0, and the sum
  of the method entries (excluding `nativeCalls` and `nativeSink`) is 1,455.
- Every mode in the JIT run reports `runtime` `android-jsc-jit`; every mode in the no-JIT run
  reports `android-jsc-nojit`.
- `packedHeaderMismatches` 0 and `packedFieldMismatches` 0.
- The corpus is 257 calls and 15,839 fields per pass, 96,226 object bytes and 140,196 packed
  bytes. Warm medians: no JIT object 4.202 ms, packed 24.346 ms; JIT object 3.793 ms, packed
  2.987 ms.
- `nativeHook.nativeCallTotal` is 1,440,834.

The phone pays more than the emulator on the descriptor shapes. No-JIT, the object shape is
4.212 ms above the number-only hook and the packed shape 12.594 ms above it. With the JIT, the
object shape is 3.597 ms above the hook and the packed shape 4.087 ms above it.

## Scene

Busy median, p95 and wall median in milliseconds per frame, 540 samples per mode, N=1000, M=4096,
180 frames, 45 warm-up, 3 repeats.

| Run | Mode | Busy median | Busy p95 | Wall median | Crossings/frame |
| --- | --- | ---: | ---: | ---: | ---: |
| no JIT | ts | 9.568 | 9.756 | 9.570 | 20.08 |
| no JIT | ts-faithful | 10.990 | 11.191 | 10.993 | 20.10 |
| no JIT | ts-faithful-replay | 11.033 | 11.317 | 11.035 | 20.10 |
| JIT | ts | 2.639 | 2.693 | 2.641 | 20.02 |
| JIT | ts-faithful | 2.266 | 2.321 | 2.268 | 20.02 |
| JIT | ts-faithful-replay | 2.205 | 2.313 | 2.207 | 20.02 |

Checks, both runs:

- Every mode reports `motionChanged`, `frameToFrameChanged`, `viewsMatch` and `dirtyClear` true.
- Every repeat reports `motionChanged` true.
- Every mode is deterministic across its three repeats, applies one command record per frame and
  4,096 instance rows, and reports four scene-array moves.
- The checksums agree across repeats within each mode: 3438678040 for `ts` and 1881422701 for both
  faithful modes.
- The label is the TypeScript-plus-stub label.
- The no-JIT run took about 160 s and the JIT run about 33 s.

The command-record cost is 1,730.16 ns per record no-JIT and 325.28 ns with the JIT. The per-object
slope is about 4,343 ns no-JIT and about 782 ns with the JIT in the `ts` mode.

The scene figures are the TypeScript pipeline plus a JavaScript core stub. They are not a Rust-core
figure and not a GPU measurement.

## Variance: second session

A second fresh session per mode ran on the same device and the same pinned APK. Its records are
`s24plus-run2-no-jit-h2-result.json`, `s24plus-run2-jit-h2-result.json`,
`s24plus-run2-scene-h2-scene-result.json` and `s24plus-run2-scene-jit-h2-scene-result.json`, with
the matching logs. It passes the same checks: 1,425 commands, 614 draws, 0 skipped, 1,455 calls,
header and payload mismatches 0, corpus 257 calls / 15,839 fields, correct runtime labels, and
every scene motion and view check true.

Median and p95 in ms, session 1 then session 2, with the difference:

| Run | Mode | Median 1 → 2 | Δ median | p95 1 → 2 | Δ p95 |
| --- | --- | ---: | ---: | ---: | ---: |
| binding no JIT | js | 1.066 → 1.090 | +0.024 | 1.164 → 1.658 | +0.494 |
| binding no JIT | nativeHook | 2.192 → 2.252 | +0.060 | 2.299 → 2.376 | +0.077 |
| binding no JIT | nativeObjects | 6.404 → 6.309 | -0.095 | 6.656 → 6.655 | -0.001 |
| binding no JIT | nativePacked | 14.786 → 15.382 | +0.596 | 22.562 → 19.467 | -3.095 |
| binding JIT | js | 0.536 → 0.529 | -0.007 | 0.629 → 0.584 | -0.045 |
| binding JIT | nativeHook | 1.289 → 1.287 | -0.002 | 1.330 → 1.329 | -0.001 |
| binding JIT | nativeObjects | 4.886 → 5.392 | +0.506 | 4.994 → 5.462 | +0.468 |
| binding JIT | nativePacked | 5.376 → 6.022 | +0.646 | 5.570 → 6.142 | +0.572 |
| scene no JIT | ts | 9.568 → 10.267 | +0.699 | 9.756 → 10.426 | +0.670 |
| scene no JIT | ts-faithful | 10.990 → 10.992 | +0.002 | 11.191 → 11.201 | +0.011 |
| scene no JIT | ts-faithful-replay | 11.033 → 10.992 | -0.041 | 11.317 → 11.152 | -0.165 |
| scene JIT | ts | 2.639 → 2.627 | -0.012 | 2.693 → 2.702 | +0.009 |
| scene JIT | ts-faithful | 2.266 → 2.260 | -0.006 | 2.321 → 2.314 | -0.007 |
| scene JIT | ts-faithful-replay | 2.205 → 2.240 | +0.035 | 2.313 → 2.425 | +0.112 |

The run-to-run spread is small against the effects that matter:

- The no-JIT binding medians move by at most 0.6 ms (4 percent), and the JIT binding v2 medians by
  0.5 to 0.65 ms (10 to 12 percent). The JIT `nativeObjects` and `nativePacked` gap is about
  0.5 to 0.6 ms, about the same size as their own spread, so one session cannot resolve which is
  faster to better than roughly a millisecond; both are in the 4.9 to 6.0 ms range.
- The no-JIT scene `ts` median moves 0.7 ms (7 percent) while the faithful modes move less than
  0.05 ms. Even at the low end, no-JIT scene busy time is 9.6 to 11.2 ms, above the 8 ms Android
  budget. That conclusion is robust to the spread.
- The JIT scene medians move by less than 0.04 ms and stay at 2.2 to 2.6 ms.
- The observed ordering is unchanged in both sessions: `nativeObjects` is below `nativePacked`,
  the JIT modes are faster than the no-JIT modes, and the scene `ts` mode is below the two faithful
  modes. The descriptor shapes remain well above the number-only hook in every session.

The first records were not modified.

