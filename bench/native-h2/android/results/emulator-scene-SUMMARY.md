# Emulator validation: scene benchmark on Android

This summary covers the emulator runs of the corrected scene benchmark. It is not a phone result
and it is not a Rust-core figure: the label is "TypeScript pipeline plus a JavaScript core stub;
this is not a Rust-core figure."

- APK: `bench/native-h2/android/app/build/outputs/apk/debug/app-debug.apk`
- APK SHA-256: `f91b5cdd51a7509b3746766e8e5263332acb2122273eacc6c2845760d3cb3550`
- APK size: 27,060,779 bytes
- Scene bundle: `311ff605ddd888acb6e83a0a1da0778dc287ac7237f321350e542520bfaa7f11`, 1,390,760 bytes,
  built from commit `df03584ed`
- Device: emulator `h2-bench`, Android 16 (API 36), arm64-v8a
- Engine: JavaScriptCore r294992
- Settings: N=1000, M=4096, 180 measured frames, 45 warm-up frames, 3 repeats, detail on

| Run | Log | Result |
| --- | --- | --- |
| No JIT | `emulator-scene-f91b5cd-no-jit.log` | `emulator-scene-f91b5cd-no-jit-h2-scene-result.json` |
| JIT | `emulator-scene-f91b5cd-jit.log` | `emulator-scene-f91b5cd-jit-h2-scene-result.json` |

| Run | Mode | Busy median ms | Busy p95 ms | Wall median ms | Crossings/frame |
| --- | --- | ---: | ---: | ---: | ---: |
| no JIT | ts | 4.367 | 4.711 | 4.369 | 20.04 |
| no JIT | ts-faithful | 5.295 | 5.574 | 5.298 | 20.04 |
| no JIT | ts-faithful-replay | 5.359 | 5.656 | 5.362 | 20.04 |
| JIT | ts | 1.166 | 2.519 | 1.168 | 20.01 |
| JIT | ts-faithful | 1.157 | 1.402 | 1.158 | 20.01 |
| JIT | ts-faithful-replay | 1.117 | 1.217 | 1.118 | 20.01 |

Motion and consistency checks, both runs:

- Every mode reports `motionChanged`, `frameToFrameChanged`, `viewsMatch` and `dirtyClear` true.
- Every repeat reports `motionChanged` true.
- Every mode is deterministic across its three repeats, applies one command record per frame and
  4,096 instance rows, and reports four scene-array moves.
- The label matches the TypeScript-plus-stub label in every result.
- The no-JIT run settled after about 76 s and the JIT run after about 18 s.

The command-record cost is 603.52 ns per record no-JIT (577.18 update, 26.33 commands) and 142.42 ns
with the JIT (134.32 update, 8.10 commands). The per-object slope is about 1,821 ns no-JIT and
about 331 ns with the JIT in the `ts` mode.

The first scene bundle `a9e1718f…` was superseded because it treated the frame delta as absolute
time and its checksum sampled one component per vector. No result from that bundle is recorded.
The corrected bundle accumulates absolute sketch time and hashes every component.

This is the TypeScript scene pipeline plus a JavaScript core stub on the emulator. It is not the
native Rust core, not a phone, and not a GPU measurement. The S24+ scene run is pending; see
`s24plus-v2-PENDING.txt`.
