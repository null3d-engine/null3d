# H2 scene harness: the per-frame TypeScript pipeline on a JavaScript core stub

Date: 2026-12-02. Scope: the scene-update benchmark proposed in `h2-scene-analysis.md` section 6,
built and run in Node, then corrected after `h2-scene-review.md`. Repository state: the
`h2-native-spike` worktree. No tracked engine code was changed.

## Bottom line

- The bundle `bench/native-h2/scene/scene-bench.js` runs the real `SketchRunner.step` over the real
  `Scene` API with a JavaScript stand-in for the core. It is 1,390,760 bytes,
  SHA-256 `311ff605ddd888acb6e83a0a1da0778dc287ac7237f321350e542520bfaa7f11`. `.gitignore`
  excludes it.
- The workload now accumulates the frame step into absolute sketch time, so every object and the
  camera move every frame. The full-component checksum confirms both motion over the window and
  motion between adjacent frames.
- At `N = 1000`, `M = 4096`, on Node 22 with V8's JIT, the `ts` mode's busy time is 0.184 ms per
  frame (p95 0.215 ms). The `update` phase is 0.180 ms of it. The no-JIT proxy gives 1.675 ms
  (p95 1.739 ms).
- The per-object slope is 67.8 ns per object with the JIT and 781 ns without it. The intercepts are
  116.6 µs and 838.1 µs. These are TypeScript-half figures, not target-device figures.
- The structural command costs 24.6 ns per record with the JIT and 288.8 ns without it. The probe
  medians and per-repeat range are stored, so both figures can be recomputed.
- A steady frame makes 20 calls into the stub with the JIT, and 20.02 without it.
- These are TypeScript-plus-stub figures. The `ts-faithful` mode is a JavaScript surrogate, not an
  upper bound on the native core.

## What was built

`bench/native-h2/scene/` holds the harness, and `bench/native-h2/tools/build-scene.ts` builds it.
The source is five modules:

- `src/stub-core.ts` holds the memory layout, the frame calls and the ledger.
- `src/workload.ts` builds the scene and writes the per-frame motion.
- `src/mock-replay.ts` is a counter-only backend for the integrated replay mode.
- `src/harness.ts` builds the runner, runs the modes, reads the engine's metrics and returns JSON.
- `src/entry.ts` publishes `globalThis.Null3DSceneBench.run(options)`, which returns JSON text.

The build mirrors `tools/build-replay.ts`: `Bun.build`, target `browser`, format `iife`, splitting
off, and the existing `replay/src/shaders-stub.ts` substituted for the generated shader module. It
defines `__NULL3D_DEV__` as false, so the release path runs. It defines `import.meta.url` as a plain
string, because a classic script cannot parse the module-only expression.

The bundle carries no live dynamic import, no `import.meta` expression and no Node global. The two
remaining `import.meta` words are inside error-message strings, and the only `import(` is inside a
worker-source string. Node loads the bundle as a CommonJS classic script.

The bundle still includes `shared/wasm.ts` as dead code, so it is not WebAssembly-free. The measured
path never calls it.

`build-scene.ts` runs `tools/make-workload.ts` when the gitignored
`replay/src/workload.generated.ts` is absent. A fresh checkout therefore needs no extra step beyond
the build command.

## How the measurement works

The harness builds a `SketchCore` as the runner tests do: one `ArrayBuffer` behind a plain memory
object, a control block, a metrics buffer, the Medium quality start with no preset check, and the
test device and capabilities. It constructs `SketchRunner`, then builds the workload through
`runner.context`, then attaches `{ onUpdate }` and calls `runner.step(timestamp)` in a loop.

The engine's own `endPhase` writes each phase into the metrics buffer. After the measured frames,
`MetricsReader.readWritten` reads the records without turning the costly GPU sampling on, and the
harness filters to the measured frame numbers. Percentiles use the engine's `percentiles` function.
Three repeats run in one process, each with a fresh runner, memory and scene. The result pools the
frames for the percentiles and keeps each repeat's percentiles.

The one difference from the analysis plan: the harness skips the promise-returning
`SketchRunner.setup` wrapper, because the bundle entry must return JSON synchronously. The wrapper
sets the setup timer, the texture cache store and `setUp`, and calls the sketch's setup function.
None of those is part of the measured per-frame path. The real `step`, `frame`, phases, publishing
and scene API are unchanged.

### Time base

`onUpdate` receives the frame's step in seconds. The workload adds that step to an absolute sketch
time and passes the absolute time to the S1 motion and camera paths, which expect `t` in seconds.
The first frame's step is 0, so the last measured frame lands at `(warmup + frames - 1) / 60` s:
3.733 s with the JIT options and 2.483 s with the no-JIT options.

### Checksums

`checksum` hashes every component of the engine's scene position, rotation and scale arrays, every
component of the batch's row arrays, and, in the faithful modes, every component of every live
object's composed world matrix. It does not sample one component with a stride.

- `checksum`, recorded per repeat, also folds in the elapsed time. Its value must agree across
  repeats of one mode. It differs between `ts` and `ts-faithful` by design, because the faithful
  mode hashes nonzero world matrices.
- `motionChanged` compares the checksum without the time before and after the measured frames.
- `frameToFrameChanged` compares it after the first and second measured frames. A frozen scene
  cannot pass either check.
- `viewsMatch` compares the engine's current scene view addresses with the stub's addresses after
  the last scene move. Together with `sceneMoves`, this shows that the engine rebuilt its views
  rather than trusting the counter alone.
- `dirtyClear` confirms that the last transform update left every dirty bit clear.

For the recorded options, each mode's checksum is stable across its repeats and across separate
Node processes with the same options. It is not expected to match between runtimes or between the
JIT options and the no-JIT options, because the frame counts and elapsed times differ.

## Modes and results

Node 22.19.0 with V8's JIT. `N = 1000`, `M = 4096`, 45 warm-up frames, 180 measured frames, 3
repeats. Times are milliseconds per frame; each cell is median / p95.

| Phase | `ts` | `ts-faithful` | `ts-faithful-replay` |
| --- | --- | --- | --- |
| update | 0.1801 / 0.2099 | 0.1878 / 0.2129 | 0.1875 / 0.2173 |
| commands | 0.0004 / 0.0007 | 0.0003 / 0.0005 | 0.0002 / 0.0003 |
| transforms | 0.0007 / 0.0011 | 0.0107 / 0.0123 | 0.0107 / 0.0120 |
| batches | 0.0004 / 0.0007 | 0.0028 / 0.0031 | 0.0027 / 0.0034 |
| cull | 0.0004 / 0.0007 | 0.0003 / 0.0005 | 0.0003 / 0.0005 |
| record | 0.0015 / 0.0025 | 0.0010 / 0.0017 | 0.0015 / 0.0019 |
| **busy (total frame)** | **0.1842 / 0.2145** | **0.2035 / 0.2297** | **0.2032 / 0.2324** |
| replay | not run | not run | 0.0032 / 0.0043 |
| wall around `step` | 0.1847 / 0.2150 | 0.2040 / 0.2303 | 0.2035 / 0.2329 |

The `ts` figure is the TypeScript-half figure. It is not the scene-update cost on iOS; the no-JIT
proxy is the closer one for that question, and even that proxy is V8, not JavaScriptCore.

The `update` phase holds the object setters, batch row writes, the structural toggle and the camera
move. The property track runs in `animate()` and is charged to `transforms`, not `update`.

`ts-faithful` adds 0.0107 ms of world-matrix composition and 0.0028 ms of batch row copying. That is
the JavaScript surrogate's cost, not the Rust core's. It omits cull and record work and its ratio to
the Rust core is unknown, so it is not an upper bound.

The per-repeat `ts` update medians are 0.1753, 0.1809 and 0.1839 ms, a range of 0.0086 ms. The
`update` difference between `ts` and `ts-faithful`, 0.0077 ms, is inside that spread. The meaningful
surrogate cost is the transforms and batches difference, not the update difference. The other
phases are under 2 µs each.

### Proxy run without a JIT

Node 22.19.0 with `--jitless`, 30 warm-up frames, 120 measured frames, 2 repeats. This run carries
the same modes, N sweep and command probe.

| Phase (median) | `ts` | `ts-faithful` | `ts-faithful-replay` |
| --- | --- | --- | --- |
| update | 1.6615 | 1.6403 | 1.6399 |
| commands | 0.0016 | 0.0021 | 0.0021 |
| transforms | 0.0030 | 0.4635 | 0.4617 |
| batches | 0.0014 | 0.0046 | 0.0046 |
| cull | 0.0016 | 0.0018 | 0.0018 |
| record | 0.0055 | 0.0059 | 0.0067 |
| **busy** | **1.6748** | **2.1301** | **2.1224** |
| replay | not run | not run | 0.0190 |

Without a JIT the update phase, which is mostly JavaScript math and typed-array writes, is about
9 times slower. The surrogate's matrix composition is about 0.46 ms at `N = 1000`. The replay walk
is about 6 times slower.

## Per-object slope

From the `update` phase at `N = 1, 100, 1000, 10000`, with `M = 4096` fixed. Times are the median
`update` in milliseconds.

| `N` | `ts`, JIT | `ts-faithful`, JIT | `ts`, no JIT | `ts-faithful`, no JIT |
| --- | --- | --- | --- | --- |
| 1 | 0.1167 | 0.1250 | 0.8389 | 0.8507 |
| 100 | 0.1244 | 0.1274 | 0.9228 | 0.9329 |
| 1000 | 0.1832 | 0.1897 | 1.6477 | 1.6381 |
| 10000 | 0.7948 | 0.8134 | 8.652 | 8.639 |

Slope between the ends:

- `ts`, JIT: 67.8 ns per object, intercept 116.6 µs.
- `ts-faithful`, JIT: 68.8 ns per object, intercept 124.9 µs.
- `ts`, no JIT: 781 ns per object, intercept 838.1 µs.
- `ts-faithful`, no JIT: 779 ns per object, intercept 849.9 µs.

The intercept is the fixed work: the batch's 4096 rows, the camera, the toggle and the per-frame
engine overhead. The property track is charged to `transforms`, not this intercept. The slope is the
per-object setter and math cost. The `ts` and `ts-faithful` slopes agree because the faithful
composition is charged to `transforms`.

## What this means for a Creek-sized frame

This is an estimate, not a measurement. `h2-creek-profile.md` counts 67 scene objects and about
5,990 live instance rows, and records that its steady frame moves only the camera and writes
uniforms: no instance row and no mesh transform changes. The estimate below applies this
benchmark's moving pattern at Creek's counts, so it is a moving-variant stress figure, not Creek's
real steady update.

The measured `update` line is `intercept + slope x N`:

- JIT: 116.6 µs fixed + 67.8 ns per moved object.
- No-JIT: 838.1 µs fixed + 781 ns per moved object.

The fixed intercept already includes the M = 4096 row loop for positions, rotations, scales and
`markDirty`. A Creek-sized row count scales that part by 5,990 / 4,096 = 1.46. It does not scale
the camera, the toggle and the engine overhead, which are also in the intercept. Because the result
stores only the whole intercept, the estimate is a range between two bounds:

- Low, the intercept unchanged and 36 moved objects (three dozen): about 119 µs JIT, 866 µs no-JIT.
- High, the whole intercept scaled by 1.46 and 36 moved objects: about 173 µs JIT, 1.25 ms no-JIT.

A realistic value lies between the bounds, because only the row part of the intercept scales. For
24 to 60 moved objects, the slope part changes by only about 2.4 µs with the JIT and 28 µs without
it, so the object-count uncertainty is smaller than the row-scaling uncertainty.

These estimates are TypeScript plus the JavaScript stub. They are not the native core's cost, and
they are not a target-device frame time.

## Crossings

A steady frame makes 20 calls into the stub. The analysis note's steady-frame table lists 16. The
extra four are two `textureStat` reads from the governor's loading check and the texture budget
check, `worldMatrix` from `FrameCameras.record`, and `markBatchDirty` from the batch workload.

The no-JIT modes average 20.02 calls per frame because the slower run crosses one 250 ms governor
window in each repeat, and that window's judgement calls `shadowCasters` and `hasLevels` once. The
JIT run ends before a window closes.

The prior iPhone crossing figure of 346 ns would put 20 crossings at 6.9 µs, or 3.8% of the 0.184 ms
JIT `ts` frame and 0.4% of the 1.675 ms no-JIT frame. That is a sanity reference from a different
machine and a different call path, not a measurement here.

`markBatchDirty` is a surrogate, not a TypeScript cost. The stub loops over every row, while the
real core marks a range a word at a time. At `M = 4096` the loop is a small part of the `update`
phase; the ledger names it as a surrogate.

## Command-record cost

A probe writes 4096 `setVisible` records per frame; a second run writes none. The difference,
divided by 4096, gives:

- JIT: `update` 23.87 ns per record, `commands` 0.72 ns per record, total 24.60 ns. The per-repeat
  total ranges from 23.43 to 25.05 ns.
- No JIT: `update` 272.79 ns per record, `commands` 15.96 ns per record, total 288.75 ns. The
  per-repeat total ranges from 288.07 to 288.19 ns.

The result stores both probe medians and the per-repeat totals, so each figure can be recomputed.
The core's apply is absent in the `ts` mode, so this is the TypeScript record cost plus a walk of
the ring. A faithful number would add the JavaScript apply cost, not a Rust figure.

## Stub ledger

The ledger splits the 91 known members into three groups. The counts come from the arrays, so they
cannot drift from the result:

- **Stateful work (25):** `initEngine`, `sceneCapacity`, `arraysMovedAddress`, `sceneArrays`,
  `reserveObject`, `reserveObjects`, `worldMatrix`, `worldMatrixAddress`, `callValues`,
  `commandRing`, `beginFrame`, `updateTransforms`, `updateLateTransforms`, `updateBatches`,
  `recordFrame`, `drawListAddress`, `drawListWords`, `createBatch`, `batchArrays`, `markBatchDirty`,
  `createShapeMesh`, `meshRadius`, `meshVertexCount`, `meshFormat`, `createMaterial`.
- **Constant answer (26):** `engineVersion`, `isThreadedBuild`, `initSync`, `cullFrame`,
  `drawTablesRebuilt`, `cellsRefused`, `visibleEntries`, `occludedEntries`, `patchRanges`,
  `frameRests`, `planEpoch`, `meshCenter`, `meshMemoryBytes`, `setPerspectiveCamera`,
  `setOrthographicCamera`, `setMemoryMaximum`, `setPixelRatio`, `setShadowTiles`,
  `setMorphTargets`, the five `setMaterial*` members, `lastErrorCode`, `lastErrorDetail`.
- **No-op (40):** `prepareJobs`, `syncTextures`, `gpuFrameTime`, `takeJobBusyUs`, `takeHandedUs`,
  `timeHandedLoops`, `resetGpu`, `setStillEnabled`, `setTextureOption`, `setLightDefault`,
  `setCanvasOutput`, `setRenderScaling`, `setBatchActiveCount`, `setBatchUnculled`,
  `setBatchBounds`, `setBatchDrawRange`, `setBatchLayers`, `setBatchShadows`, `updateAnimations`,
  `destroyBatch`, `addSceneView`, `setOcclusionBuffer`, `setOcclusionReadSlot`,
  `holdOcclusionCheck`, `allowMotion`, `readsLastFrame`, `holdsFrameBefore`, `shadowCasters`,
  `hasLevels`, `probesWaiting`, `lightImagesWaiting`, `textureStat`, `takeTextureReload`,
  `pickCoversScene`, `pickFrame`, `memoryEpoch`, `memoryAreas`, `updateMemoryRegister`,
  `reserveDebugLines`, `drawDebugLines`.

**Surrogates (7):** `beginFrame` (applies commands), `updateTransforms` and `updateLateTransforms`
(compose world matrices), `updateBatches` (copies rows), `recordFrame` (copies the list in replay
mode), `worldMatrix` (identity plus position in `ts`, composed matrix in the faithful modes), and
`markBatchDirty` (per-row loop). These stand in for core compute with JavaScript.

Unlisted and called: none. The Proxy fallback answers any other member with 0, `false` or an empty
string.

The measured path's semantic pieces:

- **Scene memory.** One 64 MiB buffer. The scene arrays start at 64 objects and double as needed.
  Each move copies the old values and steps a 32-bit moved-count word. `viewsMatch` confirms that
  the engine's views hold the stub's addresses after the last move.
- **Command ring.** A 65,536-record ring, four words each. `beginFrame` eats every record and sets
  the read index to the write index.
- **Dirty bits.** `updateTransforms` clears them, and `dirtyClear` confirms it after the last frame.
- **Batch rows.** Each batch keeps its positions, rotations and scales in the buffer. The faithful
  modes copy all rows into a packed array and clear the dirty words.
- **Draw list.** Both parities have a 4 MiB region. The no-op modes set the word count to 0. The
  replay mode copies the generated list and publishes its count.

Only the moved-count half of the growth protocol runs. The fixed buffer never grows, so
`CoreMemory.grown()` does not run and the memory-growth re-view path is untested.

## Differences from the analysis plan

1. `SketchRunner.setup` is skipped, as described above, to keep the entry synchronous. The measured
   `step` path is the real one.
2. The integrated mode's list comes from the generated replay workload
   (`bench/native-h2/tools/make-workload.ts` -> `replay/src/workload.generated.ts`; 8,090 words,
   1,425 commands, hash `482050090`). It is synthesized from the draw-list operand order, not
   captured from this scene and not captured from a browser. The result also records the SHA-256 of
   the generated file.
3. The integrated mode uses a counter-only `SceneBackend`, not `WebGPUBackend`. It walks each op
   header and counts commands. It proves the publication and `FrameReplay` plumbing, not GPU replay.
4. The command cost uses a 4096-record probe rather than the one-record toggle, because one record
   is below the frame noise. The main workload still writes one per frame.
5. The development flag is false, so this is the release path.
6. The no-JIT run now carries the sweep and the command probe, as the review asked.

## What could not be measured

- The Rust core's apply, transform, batch, cull and record work.
- The native WebAssembly boundary and the native memory model.
- GPU time, driver time, presentation, frame pacing and upload bytes. No drawing thread runs.
- Allocations, garbage collection and bundle start-up time on the target. The Node bundle load is
  recorded (about 10.7 ms JIT, 11.4 ms no-JIT) but it is a Node require, not a JavaScriptCore parse.
- The native WebGPU binding.
- The iPhone itself. Node is a desktop proxy, and `--jitless` is a closer proxy only.
- The memory-growth half of the growth protocol, because the buffer is fixed.
- `Atomics` on the non-shared control and metrics buffers on JavaScriptCore; it works in Node V8.

The native-core feasibility question, whether a native core can expose its arrays to JavaScript
without a copy, is not answered here. The harness writes into the same memory the engine views, so it
does show that the TypeScript half assumes such a shared buffer.

## Response to the review

1. **Clock.** Fixed: the update callback accumulates the step and passes absolute time. The scene
   moves every frame; `motionChanged` and `frameToFrameChanged` are true in every mode and repeat.
2. **Checksum.** Fixed: every component of the object arrays, batch rows and, in the faithful modes,
   the composed world matrices is hashed. Time is folded into the recorded value only, so the two
   motion checks cannot pass on time alone. `viewsMatch` and `dirtyClear` check the view rebuild and
   the dirty-bit clear.
3. **Ledger.** Fixed: split into 25 stateful, 26 constant-answer and 40 no-op members, with 7 named
   surrogates. The counts are computed from the arrays.
4. **No-JIT sweep and probe.** Fixed: the `--jitless` run now carries both. The slopes and record
   costs are reported separately for each runtime.
5. **Command cost provenance.** Fixed: the probe medians and per-repeat totals are stored.
6. **Provenance.** Fixed: `results-node.json` records the bundle SHA-256, the generated workload
   SHA-256, the commit, whether the tree was dirty, and each runtime's bundle load time. The README
   and the build tool handle the generated workload step.
7. **Allocations and growth.** Allocations and GC are listed as not measured. The moved-count half
   is exercised and checked with `viewsMatch`; the buffer-growth half is not.
8. **Wording.** `ts` is a TypeScript-half figure, not "the primary H2 figure". `ts-faithful` is a
   surrogate, not an upper bound. The per-repeat spread is reported and small update differences
   are not over-read.
9. **Property-track attribution.** Corrected: it runs in `transforms`, not the `update` intercept.
10. **`markBatchDirty`.** Disclosed as a surrogate charged to `update`.
11. **Per-repeat spread.** Reported, with the `ts` update range 0.1753-0.1839 ms.
12. **No-JIT crossing count.** Explained: 20.02 because of one governor window per repeat.
13. **Dead WASM loader and `Atomics`.** Stated in the limits.
14. **Generated workload wording.** Corrected, with the generator named.
