# Emulator validation: scene benchmark on Android

This summary covers the emulator runs of the corrected scene benchmark. It is not a phone result
and it is not a Rust-core figure: the label is "TypeScript pipeline plus a JavaScript core stub;
this is not a Rust-core figure."

- APK: `bench/native-h2/android/app/build/outputs/apk/debug/app-debug.apk`
- APK SHA-256: `973f9577bd11bbc29308e8bb7e2de320925a469c5c77a7596e68d61d182b1139`
- APK size: 27,060,779 bytes
- Scene bundle: `311ff605ddd888acb6e83a0a1da0778dc287ac7237f321350e542520bfaa7f11`, 1,390,760 bytes,
  built from commit `df03584ed`
- Device: emulator `h2-bench`, Android 16 (API 36), arm64-v8a
- Engine: JavaScriptCore r294992
- Settings: N=1000, M=4096, 180 measured frames, 45 warm-up frames, 3 repeats, detail on

| Run | Log | Result |
| --- | --- | --- |
| No JIT | `emulator-scene-973f957-no-jit.log` | `emulator-scene-973f957-no-jit-h2-scene-result.json` |
| JIT | `emulator-scene-973f957-jit.log` | `emulator-scene-973f957-jit-h2-scene-result.json` |

| Run | Mode | Busy median ms | Busy p95 ms | Wall median ms | Crossings/frame |
| --- | --- | ---: | ---: | ---: | ---: |
| no JIT | ts | 4.463 | 4.701 | 4.465 | 20.04 |
| no JIT | ts-faithful | 5.450 | 5.703 | 5.454 | 20.05 |
| no JIT | ts-faithful-replay | 5.519 | 5.733 | 5.523 | 20.06 |
| JIT | ts | 1.136 | 2.867 | 1.137 | 20.01 |
| JIT | ts-faithful | 1.118 | 1.269 | 1.119 | 20.01 |
| JIT | ts-faithful-replay | 1.107 | 1.210 | 1.108 | 20.01 |

Motion and consistency checks, both runs:

- Every mode reports `motionChanged`, `frameToFrameChanged`, `viewsMatch` and `dirtyClear` true.
- Every repeat reports `motionChanged` true.
- Every mode is deterministic across its three repeats, applies one command record per frame and
  4,096 instance rows, and reports four scene-array moves.
- The label matches the TypeScript-plus-stub label in every result.
- The no-JIT run settled after about 78 s and the JIT run after about 18 s.

The command-record cost is 661.47 ns per record no-JIT and 138.64 ns with the JIT. The per-object
slope is about 2,026 ns no-JIT and about 322 ns with the JIT in the `ts` mode.

The first scene bundle `a9e1718f…` was superseded because it treated the frame delta as absolute
time and its checksum sampled one component per vector. No result from that bundle is recorded.
The corrected bundle accumulates absolute sketch time and hashes every component.

The Android JavaScriptCore build does not expose `Atomics` by default. The app sets
`JSC_useSharedArrayBuffer=true` for the scene context only; without it the bundle fails with
`ReferenceError: Can't find variable: Atomics`.

This is the TypeScript scene pipeline plus a JavaScript core stub on the emulator. It is not the
native Rust core, not a phone, and not a GPU measurement. The S24+ scene run is pending; see
`s24plus-v2-PENDING.txt`.
