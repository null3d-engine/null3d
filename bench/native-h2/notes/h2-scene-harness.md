# H2 scene harness: the per-frame TypeScript pipeline on a JavaScript core stub

Date: 2026-12-02. Scope: the scene-update benchmark proposed in `h2-scene-analysis.md` section 6,
built and run in Node. Repository state: the `h2-native-spike` worktree. No tracked engine code was
changed.

## Bottom line

- The bundle `bench/native-h2/scene/scene-bench.js` runs the real `SketchRunner.step` over the real
  `Scene` API with a JavaScript stand-in for the core. It is 1,385,501 bytes,
  SHA-256 `a9e1718ff5cc2c6360dc1fca3145f00caccb6a940241ff07769fecf730f8f596`.
- All three modes complete, their checksums agree across repeats, and the phase split is reported.
- At `N = 1000`, `M = 4096`, on Node 22 with V8's JIT, the `ts` mode's busy time is 0.134 ms per
  frame (p95 0.153 ms). The `update` phase is 0.131 ms of it. The other phases are under 2 µs each.
- The per-object slope is 57 ns per object in `ts` and 57 ns in `ts-faithful`. The fixed per-frame
  work is about 74 µs.
- The structural command costs 24.3 ns per record: 23.5 ns for the setter, ring write and publish,
  and 0.7 ns for the ring consumption.
- A steady frame makes 20 calls into the stub. The ledger names all of them.
- These are TypeScript-plus-stub figures. They are not Rust-core figures.

## What was built

`bench/native-h2/scene/` holds the harness, and `bench/native-h2/tools/build-scene.ts` builds it.
The source is five modules:

- `src/stub-core.ts` implements the memory layout and the frame calls, and counts every call.
- `src/workload.ts` builds the scene and writes the per-frame motion.
- `src/mock-replay.ts` is a counter-only backend for the integrated replay mode.
- `src/harness.ts` builds the runner, runs the modes, reads the engine's metrics and returns JSON.
- `src/entry.ts` publishes `globalThis.Null3DSceneBench.run(options)`, which returns JSON text.

The bundle mirrors `tools/build-replay.ts`: `Bun.build`, target `browser`, format `iife`, splitting
off, and the existing `replay/src/shaders-stub.ts` substituted for the generated shader module. It
defines `__NULL3D_DEV__` as false, so the release path runs and the development-only checks and
debug drawing stay out of the figures. It also defines `import.meta.url` as a plain string: asset
loaders that the benchmark never runs still name their files through it, and a classic script cannot
parse the module-only expression.

The bundle carries no live dynamic import, no `import.meta` expression and no Node global. The two
remaining `import.meta` words are inside error-message strings. Node loads the bundle as a CommonJS
classic script, which proves the syntax.

## How the measurement works

The harness builds a `SketchCore` exactly as the runner tests do: one `ArrayBuffer` behind a plain
memory object, a control block, a metrics buffer, the Medium quality start with no preset check, and
the test device and capabilities. It constructs `SketchRunner`, then builds the workload through
`runner.context`, then attaches `{ onUpdate }` and calls `runner.step(timestamp)` in a loop.

The engine's own `endPhase` writes each phase into the metrics buffer. After the measured frames,
`MetricsReader.readWritten` reads the records without turning the costly GPU sampling on, and the
harness filters to the measured frame numbers. Percentiles use the engine's `percentiles` function.
Three repeats run in one process, each with a fresh runner, memory and scene. The result pools the
frames for the percentiles and also keeps each repeat's percentiles.

The one difference from the analysis plan: the harness skips the promise-returning
`SketchRunner.setup` wrapper, because the bundle entry must return JSON synchronously. The wrapper
sets the setup timer, the texture cache store and `setUp`, and it calls the sketch's setup function.
None of those is part of the measured per-frame path. The real `step`, `frame`, phases, publishing
and scene API are unchanged. This is not the Scene-plus-manual-calls fallback; the real runner is
bundled and stepped.

## Modes and results

Node 22.19.0 with V8's JIT. `N = 1000`, `M = 4096`, 45 warm-up frames, 180 measured frames, 3
repeats. Times are milliseconds per frame; each cell is median / p95.

| Phase | `ts` | `ts-faithful` | `ts-faithful-replay` |
| --- | --- | --- | --- |
| update | 0.1308 / 0.1457 | 0.1370 / 0.1469 | 0.1371 / 0.1456 |
| commands | 0.0004 / 0.0006 | 0.0003 / 0.0005 | 0.0002 / 0.0003 |
| transforms | 0.0007 / 0.0012 | 0.0118 / 0.0125 | 0.0107 / 0.0122 |
| batches | 0.0004 / 0.0007 | 0.0028 / 0.0030 | 0.0028 / 0.0031 |
| cull | 0.0005 / 0.0008 | 0.0004 / 0.0005 | 0.0004 / 0.0005 |
| record | 0.0012 / 0.0021 | 0.0012 / 0.0017 | 0.0016 / 0.0022 |
| **busy (total frame)** | **0.1340 / 0.1526** | **0.1531 / 0.1650** | **0.1529 / 0.1622** |
| replay | not run | not run | 0.0032 / 0.0041 |
| wall around `step` | 0.1345 / 0.1549 | 0.1535 / 0.1654 | 0.1533 / 0.1626 |

The `ts` figure is the primary one. The `update` phase holds the object setters, batch row writes,
the structural toggle and the camera move. `transform`, `batches`, `cull` and `record` are nearly
free because the stub does little or nothing there.

`ts-faithful` adds 0.0118 ms of world-matrix composition and 0.0028 ms of batch row copying. That is
the JavaScript surrogate's cost, not the Rust core's.

`ts-faithful-replay` adds 0.0032 ms for the real `FrameReplay` and a walk of 1425 commands. The list
is copied into the parity buffer by `recordFrame`.

The checksums of the scene state agree across all three repeats in every mode. The stub applied one
command record per measured frame, and the scene arrays moved four times during setup, which
exercises the moved-count protocol.

### Proxy run without a JIT

Node 22.19.0 with `--jitless`, 30 warm-up frames, 120 measured frames, 2 repeats, the modes alone:

| Phase (median) | `ts` | `ts-faithful` | `ts-faithful-replay` |
| --- | --- | --- | --- |
| update | 1.608 | 1.581 | 1.571 |
| commands | 0.0016 | 0.0021 | 0.0021 |
| transforms | 0.0030 | 0.463 | 0.462 |
| batches | 0.0014 | 0.0046 | 0.0046 |
| cull | 0.0015 | 0.0018 | 0.0018 |
| record | 0.0050 | 0.0055 | 0.0063 |
| **busy** | **1.620** | **2.068** | **2.058** |
| replay | not run | not run | 0.019 |

The update phase, which is mostly JavaScript math and typed-array writes, is about 12 times slower
without a JIT. The surrogate's matrix composition is about 0.46 ms at `N = 1000`. The replay walk is
6 times slower.

## Per-object slope

From the `update` phase at `N = 1, 100, 1000, 10000`, with `M = 4096` fixed. Times are the median
`update` in milliseconds.

| `N` | `ts` | `ts-faithful` |
| --- | --- | --- |
| 1 | 0.0737 | 0.0781 |
| 100 | 0.0801 | 0.0863 |
| 1000 | 0.1314 | 0.1389 |
| 10000 | 0.6428 | 0.6456 |

Slope between the ends:

- `ts`: 56.9 ns per object, intercept 73.6 µs.
- `ts-faithful`: 56.7 ns per object, intercept 78.1 µs.

The intercept is the fixed work: the batch's 4096 rows, the camera, the property track, the toggle
and the per-frame engine overhead. The slope is the per-object setter and math cost. The two slopes
agree because the faithful composition is charged to the `transforms` phase, not `update`.

## Crossings

A steady frame makes 20 calls into the stub:

| Call | Calls per frame |
| --- | --- |
| `textureStat` | 2 |
| `markBatchDirty`, `prepareJobs`, `beginFrame`, `updateTransforms`, `updateBatches`, `cellsRefused`, `syncTextures`, `cullFrame`, `recordFrame`, `worldMatrix`, `drawTablesRebuilt`, `visibleEntries`, `occludedEntries`, `patchRanges`, `drawListAddress`, `drawListWords`, `frameRests`, `planEpoch` | 1 each |

The analysis note's steady-frame table lists 16. The extra four are two `textureStat` reads (the
governor's loading check and the texture budget check), `worldMatrix` from `FrameCameras.record`,
and `markBatchDirty` from the batch workload. The count does not grow with `N`: it is 20 at `N = 1`
and at `N = 10 000`.

The prior iPhone crossing figure of 346 ns would put 20 crossings at 6.9 µs, or 5.2% of the 0.134 ms
`ts` frame and 0.4% of the 1.62 ms no-JIT frame. That is a sanity reference from a different machine
and a different call path, not a measurement here.

## Command-record cost

A probe writes 4096 `setVisible` records per frame; a second run writes none. The difference,
divided by 4096, gives:

- `update`: 23.50 ns per record (the setter, visibility flag, ring write and publish).
- `commands`: 0.74 ns per record (the stub's ring consumption).
- **total: 24.3 ns per record.**

The core's apply is absent in the `ts` mode, so this is the TypeScript record cost plus a walk of
the ring. A faithful number would add the JavaScript apply cost, not a Rust figure.

## Stub ledger

Implemented with real work (49): `initEngine`, `engineVersion`, `isThreadedBuild`, `sceneCapacity`,
`arraysMovedAddress`, `sceneArrays`, `reserveObject`, `reserveObjects`, `worldMatrix`,
`worldMatrixAddress`, `callValues`, `commandRing`, `beginFrame`, `updateTransforms`,
`updateLateTransforms`, `updateBatches`, `cullFrame`, `recordFrame`, `drawListAddress`,
`drawListWords`, `drawTablesRebuilt`, `cellsRefused`, `visibleEntries`, `occludedEntries`,
`patchRanges`, `frameRests`, `planEpoch`, `createBatch`, `batchArrays`, `markBatchDirty`,
`createShapeMesh`, `meshRadius`, `meshCenter`, `meshVertexCount`, `meshFormat`, `meshMemoryBytes`,
`createMaterial`, `setMaterialValue`, `setMaterialValues`, `setMaterialMap`, `setMaterialFlag`,
`setMaterialDisplacement`, `setPerspectiveCamera`, `setOrthographicCamera`, `setMemoryMaximum`,
`setPixelRatio`, `setShadowTiles`, `setMorphTargets`, `initSync`.

No-op (42): `lastErrorCode`, `lastErrorDetail`, `prepareJobs`, `syncTextures`, `gpuFrameTime`,
`takeJobBusyUs`, `takeHandedUs`, `timeHandedLoops`, `resetGpu`, `setStillEnabled`,
`setTextureOption`, `setLightDefault`, `setCanvasOutput`, `setRenderScaling`, `setBatchActiveCount`,
`setBatchUnculled`, `setBatchBounds`, `setBatchDrawRange`, `setBatchLayers`, `setBatchShadows`,
`updateAnimations`, `destroyBatch`, `addSceneView`, `setOcclusionBuffer`, `setOcclusionReadSlot`,
`holdOcclusionCheck`, `allowMotion`, `readsLastFrame`, `holdsFrameBefore`, `shadowCasters`,
`hasLevels`, `probesWaiting`, `lightImagesWaiting`, `textureStat`, `takeTextureReload`,
`pickCoversScene`, `pickFrame`, `memoryEpoch`, `memoryAreas`, `updateMemoryRegister`,
`reserveDebugLines`, `drawDebugLines`.

Unlisted and called: none. The Proxy fallback answers any other member with 0, `false` or an empty
string, so the frame path cannot fail on a member the ledger does not name.

The measured path's semantic pieces:

- **Scene memory.** One 64 MiB buffer. The scene arrays start at 64 objects and double as needed.
  Each move copies the old values and steps a 32-bit moved-count word, which the engine's
  `CoreMemory.refresh` reads to rebuild its views.
- **Command ring.** A 65,536-record ring, four words each, with the read and write indices the scene
  expects. `beginFrame` eats every record and sets the read index to the write index.
- **Dirty bits.** `updateTransforms` clears them. It composes world matrices only in the faithful
  modes.
- **Batch rows.** Each batch keeps its positions, rotations and scales in the buffer. The faithful
  modes copy all rows into a packed array and clear the dirty words.
- **Draw list.** Both parities have a 4 MiB region. The no-op modes set the word count to 0. The
  replay mode copies the captured list and publishes its count.

## Differences from the analysis plan

1. `SketchRunner.setup` is skipped, as described above, to keep the entry synchronous. The measured
   `step` path is the real one.
2. The integrated mode's recorded list comes from the committed replay workload
   (`replay/workload.generated.ts`, 8090 words, 1425 commands). It is synthesized from the draw-list
   operand order, not captured from this scene and not captured from a browser.
3. The integrated mode uses a counter-only `SceneBackend`, not `WebGPUBackend`. It walks each op
   header and counts commands. It proves the publication and `FrameReplay` plumbing, not the GPU
   replay, which the replay benchmark already measures.
4. The command cost uses a 4096-record probe rather than the one-record toggle, because one record
   is below the frame noise. The main workload still writes one per frame.
5. The development flag is false, so this is the release path, not the runner tests' development
   path. The analysis note allows this, provided the ledger says so.

## What could not be measured

- The Rust core's apply, transform, batch, cull and record work.
- The native WebAssembly boundary and the native memory model.
- GPU time, driver time, presentation, frame pacing and upload bytes. No drawing thread runs.
- The native WebGPU binding.
- The iPhone itself. Node is a desktop proxy, and `--jitless` is a closer proxy only.

The native-core feasibility question, whether a native core can expose its arrays to JavaScript
without a copy, is not answered here. The harness writes into the same memory the engine views, so it
does show that the TypeScript half assumes such a shared buffer.
