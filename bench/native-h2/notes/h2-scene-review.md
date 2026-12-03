# H2 scene harness review

Date: 2026-12-02. Scope: `bench/native-h2/scene/`, `bench/native-h2/tools/build-scene.ts`,
`bench/native-h2/scene/results-node.json` and `bench/native-h2/notes/h2-scene-harness.md`, checked
against `h2-scene-analysis.md` section 6 and `h2-next-design-review.md` section 1. No harness code,
result or recorded figure was changed. Reproduction runs wrote only to `/tmp`.

## Verdict

The structural claim holds: the bundle really constructs and steps the real `SketchRunner` over the
real `Scene`, with a JavaScript stub for the core, in three modes, and every result carries the
TypeScript-plus-stub label. The recorded headline figures reproduce (checksums exactly, slope and
intercept within about 2%, command cost within about 1.5%), but the workload treats the frame step
as absolute time, so the scene is static after the first frame, and the determinism checksum hashes
mostly constant inputs. The numbers are usable as indicative TypeScript-half figures after those
defects and the wording are corrected; they are not safe to publish as they stand.

## Claim table

| Claim | Verdict | Evidence |
| --- | --- | --- |
| The bundle constructs the real `SketchRunner` over the real `Scene`. | Confirmed | Imports at `scene/src/harness.ts:7-29`; construction at `:279-303`; `runner.step` at `:333` and `:343`; `SketchRunner` and `Scene` are the engine modules, not copies. |
| It uses no `Scene`-plus-manual-calls fallback. | Confirmed | The only engine entry is `SketchRunner.step`; `runner.context` supplies the scene at `harness.ts:323`. `SketchRunner.setup` is skipped (`h2-scene-harness.md:57-62`), not the runner. |
| The core is a JavaScript stand-in, and the figure is not a Rust-core figure. | Confirmed | `scene/src/stub-core.ts`; `FIGURE_LABEL` at `harness.ts:35-36`; the label is in each mode and in the result limitations. |
| `ts` is no-op core compute with a faithful memory protocol. | Confirmed with caveat | `beginFrame` consumes the ring (`stub-core.ts:509-523`), `updateTransforms` clears dirty bits (`:558-562`), `recordFrame` writes zero words (`:632-643`). `worldMatrix` is identity plus position (`:485-498`), and `markBatchDirty` loops per row (`:693-700`), so "no compute" is approximate. |
| `ts-faithful` composes world matrices, applies commands and copies batch rows. | Confirmed | `applyCommand` at `:525-555`; `composeWorld` at `:568-615`; `updateBatches` at `:618-629`. Culling and recording remain absent. |
| `ts-faithful-replay` copies a captured list and walks it with a counter-only backend. | Confirmed | `recordFrame` copies `this.captured` (`:632-643`); `MockReplayBackend.replay` walks headers (`scene/src/mock-replay.ts:50-64`); `FrameReplay.prepare/replay` at `packages/engine/src/render/scene-renderer.ts:149` and `:160`. |
| The stub ledger names every call made during measurement. | Confirmed | `unlistedCalled` is empty in every mode and every run (`results-node.json:228`, `:669`, `:1119`, `:1901`, `:2265`). The classification is inaccurate (defect 3). |
| The scene arrays moved four times and the moved-count protocol ran. | Confirmed with caveat | `sceneMoves: 4` in every mode (`results-node.json:131`, `:572`, `:1022`); `CoreMemory` receives `arraysMovedAddress()` (`packages/engine/src/sketch/runner.ts:841`). Nothing asserts that the engine's views were rebuilt after each move (defect 7). |
| The phase split is the engine's own timers. | Confirmed | `endPhase` at `runner.ts:1649`; phase endings at `:2529`, `:2645`, `:2656`, `:2685`, `:2719`, `:2780`. |
| The per-object slope and intercept are derived correctly from the sweep. | Confirmed | Recomputing from `results-node.json:1404` gives 56.92 ns and 73 610 ns for `ts`, 56.75 ns and 78 068 ns for `ts-faithful`. Only `N` varies: `M`, frames, warm-up, repeats and toggle are fixed (`harness.ts:526-549`). |
| The command cost is derived correctly from the probe. | Confirmed arithmetically, not verifiable from the result | Formula at `harness.ts:565-577`. The raw `many` and `without` medians are not stored, so 24.25 ns cannot be recomputed from the committed file (defect 5). |
| Checksums are real determinism checks. | Not supported as stated | The checksum samples only the x component of each vector (`scene/src/workload.ts:173-181`), and the workload's values are frozen (defect 1). It confirms repeat consistency, not scene correctness (defect 2). |
| The no-JIT figure is a Node V8 proxy, not the iPhone. | Confirmed | `h2-scene-harness.md:95-112`; `README.md:104`; `run-node.ts:28-34`. |
| The bundle has no live dynamic import, no `import.meta` expression and no Node global. | Confirmed | The two `import.meta.url` occurrences are inside one error-message string; the one `import(` is inside a worker-source string; no `process`, `require` or `Buffer`. |
| The bundle is 1,385,501 bytes with the stated SHA-256. | Confirmed | `shasum -a 256` matches `a9e1718f…f8f596`; a rebuild from the current tree from the repo root is byte-identical. |
| Upload, GPU time and pacing are absent. | Confirmed | `h2-scene-harness.md:220-230`; `README.md:95-105`; `RunResult.limitations` in each run. |
| The figures reproduce. | Confirmed | A full rerun (180 frames, 45 warm-up, 3 repeats) gives checksums `663889791` in every mode, exactly the recorded value; slope 57.33/57.08 ns; command cost 23.93 ns. |

## Defects, ranked

### High

1. **The workload passes the frame step where absolute time is expected, so the scene is static.**
   `makeUpdate` returns `(seconds) => …` and calls `s1Camera(seconds, …)` and computes
   `Math.sin(speed * seconds + phase)` (`scene/src/workload.ts:109-152`). The engine calls
   `onUpdate?.(dt)` (`packages/engine/src/sketch/runner.ts:2640`), and `dt` is the frame step
   (about 1/60 s), not sketch time (`define-sketch.ts:40-46`; `clock.ts:49-55`). S1's functions
   expect absolute time `t` (`bench/scenes/spec.ts:213-238`), and the browser driver passes
   `time.now` as `t` (`bench/pages/scene-code/s1.ts:13-16`). Consequence: after the first frame,
   every object's position/rotation/scale and the camera are constant; the per-frame setters still
   run, so the slope is indicative, but the scene does not move, the camera does not orbit, and
   the claim "each moved every frame" (`README.md:37-44`) is false. Fix: accumulate time
   (`workload.time += seconds` or `frames / 60`) and re-measure.

2. **The checksum does not check the scene state.**
   `checksum` samples with stride 3 and 4 (`scene/src/workload.ts:173-181`), so it reads only the
   x component of each position, the x component of each quaternion, and the x component of each
   scale. The workload changes position y, quaternion y and scale x; only scale x varies, and with
   defect 1 even that is constant. The hash is effectively constants plus `workload.frames` and
   `workload.visible` (`:182-183`). It cannot detect a broken setter, a wrong rotation or a stale
   view. The note's claim that "the checksums of the scene state agree" (`h2-scene-harness.md:91-93`)
   is true but much weaker than a reader will infer. Fix: hash every component of the scene arrays,
   the batch arrays and the composed world matrices (faithful modes), and a changing time.

### Medium

3. **The ledger calls 49 members "implemented with real work", but many do nothing.**
   `IMPLEMENTED` at `scene/src/stub-core.ts:27-77`; the note at `h2-scene-harness.md:167`. At least
   these return constants or perform no work in every mode: `cullFrame` (0), `drawTablesRebuilt`
   (false), `cellsRefused` (0), `visibleEntries` (0), `occludedEntries` (0), `patchRanges`
   (`CORE_NOT_COUNTED`), `frameRests` (false), `planEpoch` (0), `setPerspectiveCamera` /
   `setOrthographicCamera` (0), `setMemoryMaximum` (undefined), `setPixelRatio`, `setShadowTiles`
   and `setMorphTargets` (0), the five `setMaterial*` calls (0), `engineVersion` ("stub") and
   `isThreadedBuild` (false). `worldMatrix` in `ts` is identity plus position, not a composition.
   Split the ledger into "state or memory work", "constant answer" and "no-op", and say which are
   surrogates.

4. **The no-JIT run has no N sweep and no command probe, so the proxy per-object and per-record
   figures are missing and the note does not say so.**
   `JITLESS_OPTIONS` sets `detail: false` (`run-node.ts:28-34`); the jitless result has neither
   `sweep` nor `commandCost`. The 57 ns/object and 24.3 ns/record figures are V8 JIT figures, but
   the slope and command sections (`h2-scene-harness.md:116-163`) do not repeat that qualifier.
   For the iOS JavaScriptCore question, the no-JIT proxy is the relevant one, and it has no slope
   or record cost. Fix: run the sweep and probe with `--jitless`, or label those figures "V8 JIT
   only" in the sections themselves.

5. **The command cost cannot be recomputed from the committed result.**
   `harness.ts:565-577` computes the cost from the `many` and `without` probe runs but stores only
   the derived three numbers (`results-node.json:1683`). The probes are not in `modes` or `sweep`.
   A full rerun gives 23.93 ns against the recorded 24.25 (about 1.3%), but a short run (60 frames,
   1 repeat) gives 19.46 ns, about 20% lower, so the figure is sensitive to sample size. Store the
   probe medians and a per-repeat range.

6. **Provenance is incomplete.**
   `results-node.json:3` records `commit: 8e8341cba`, the parent of the harness commit `df03584ed`;
   the harness was uncommitted when measured. The bundle (`scene/scene-bench.js`) and the captured
   workload (`replay/src/workload.generated.ts`) are gitignored; the scene README's Build section
   (`README.md:48-52`) omits the `bun bench/native-h2/tools/make-workload.ts` step that a fresh
   checkout needs. The bundle is reproducible from the current tree (we rebuilt the exact hash from
   the repo root), but the documented steps are incomplete. Record the harness commit or "dirty",
   the bundle hash and the generated-workload hash in the result; add the generation step.

7. **Measurements the plan asked for are missing.**
   `h2-scene-analysis.md` section 6.4 asks for allocations; section 6.6 asks about bundle size and
   start time. Neither is measured. The note's "What could not be measured"
   (`h2-scene-harness.md:220-230`) does not list them. Also, only the moved-count half of the
   growth protocol is exercised: the 64 MiB `ArrayBuffer` never grows, so `CoreMemory.grown()` and
   the memory-growth re-view path do not run. Only the scene arrays move (`sceneMoves: 4`). Nothing
   asserts that the engine's views were rebuilt after a move, so the claim "exercises the
   moved-count protocol" rests on the counter rather than on an observed view change.

8. **Two wordings overclaim.**
   `README.md:30` calls the `ts` figure "the primary H2 figure"; it is a TypeScript-half figure and
   the H2 iOS question needs the no-JIT proxy. `README.md:31` calls `ts-faithful` "an upper bound";
   it omits cull and record work, and the surrogate/Rust ratio is unknown, so it is a surrogate, not
   a bound. `h2-scene-harness.md:81` repeats "the primary one".

### Low

9. **The property track is attributed to the `update` intercept, but it runs in `transforms`.**
   The note says the intercept is "the batch's 4096 rows, the camera, the property track, the toggle
   and the per-frame engine overhead" (`h2-scene-harness.md:131-133`). `properties.step` runs in
   `animate()` and is charged to `Phase.Transforms` (`runner.ts:2650-2658`, ending at `:2529`).

10. **The stub's per-row `markBatchDirty` loop is charged to `update` and not disclosed.**
    `InstanceBatch.markDirty` calls the stub (`packages/engine/src/scene/scene.ts:3183-3185`) from
    the workload's update callback; the stub loops over every row (`stub-core.ts:693-700`). The
    real core marks the range a 64-bit word at a time (`crates/null3d-core/src/bitset.rs:107-128`).
    The loop is about 1.5 µs per frame in isolation at `M = 4096`, roughly 1% of the `ts` update,
    and it is a surrogate cost, not TypeScript. The note lists it as one crossing only.

11. **Per-repeat spread is not discussed.**
    The `perRepeat` data (`results-node.json:251`) shows `ts` update medians of 0.1213, 0.1362 and
    0.1353 ms, about a 12% spread. That is larger than the `ts`-versus-`ts-faithful` update
    difference (0.0062 ms). The note reports three decimals without the spread and compares modes.
    Report per-repeat ranges and avoid small update differences.

12. **The no-JIT mode comparison is slightly asymmetric.**
    `GovernorLoop.frame` (`packages/engine/src/quality/governor.ts:1302-1355`) closes a 250 ms
    window in the slower faithful runs, which calls `shadowCasters` and `hasLevels` once; the
    faster `ts` run stays under 250 ms. The ledger shows this (`crossingsPerFrame: 20.02` for
    jitless faithful) while the note states 20. Use the same frame-time coverage or account for it.

13. **The bundle carries dead WASM-loader code.**
    `shared/wasm.ts` is bundled (`function wasmAllowed`, `WebAssembly.compileStreaming`), although
    `h2-scene-analysis.md` section 4.4 said not to pull it in. It is unreachable in the measured
    path, so it is not a load failure, but the note should say so. Separately, `Atomics` on the
    non-shared control and metrics buffers (`createControlBuffer(false)`,
    `createMetricsBuffer(false, 0)`) is untested on JavaScriptCore.

14. **"The committed replay workload" is not committed.**
    `h2-scene-harness.md:209-211` cites `replay/workload.generated.ts`, which `.gitignore` excludes.
    The committed input is `replay/workload.json` plus `tools/make-workload.ts`. Say "the generated
    replay workload" and give the generator.

## Statements the PR must not make

- "The scene benchmark measures the native or Rust core." It measures TypeScript plus a stub.
- "0.134 ms is the scene-update cost on iOS or the iPhone." It is a Node V8 JIT figure with a stub;
  the no-JIT proxy is about 1.6 ms and is still V8, not JavaScriptCore.
- "57 ns per object is the per-object cost on the target device." It is a V8 JIT figure and the
  workload values are static.
- "24.3 ns per record is the core's command-apply cost." It is the TypeScript setter, ring write
  and ring walk in `ts`, measured with V8's JIT.
- "The 346 ns crossing estimate is measured here or on the iPhone." It is an imported sanity figure.
- "`ts-faithful` is an upper bound on the native core." It omits cull and record work, and the
  surrogate/Rust ratio is unknown.
- "The checksums prove the scene state is correct or deterministic." They prove repeat consistency
  over mostly constant inputs.
- "The replay mode measures GPU replay." It walks a copied, synthesized list with a counter-only
  backend.
- "The workload animates the S1 swarm and orbits the camera." The values are frozen at one step.
- "The bundle is WebAssembly-free." It carries dead WASM-loader code, though the measured path does
  not call it.
- "The benchmark grew the memory and exercised the growth path." It moved the scene arrays; the
  64 MiB buffer never grew.
- "Allocations, GC and bundle startup are covered." They are not measured.

## What to measure next

1. Fix the workload time base and the checksum, then re-run the recorded figures.
2. Run the N sweep and command probe under `--jitless`, and on the actual iOS JavaScriptCore host.
3. Run the bundle in the iOS host and verify `Atomics` on the non-shared control and metrics
   buffers, bundle parse/execute time, and the first-frame cost.
4. Measure allocations and GC per frame, and report p99/max.
5. Exercise the memory-buffer growth path (`CoreMemory.grown()`), and assert that the engine's view
   addresses equal the stub's current scene addresses after each move.
6. Add a native-core baseline on the same workload when the native core exists; do not compare the
   stub figure with it.
7. Report per-repeat and paired deltas; randomize mode order or use separate processes.
8. Record the bundle hash, the generated-workload hash, and the exact commit or dirty state in
   `results-node.json`.

## Reproduction

From `bench/native-h2/scene/`:

```sh
node node-worker.cjs verify /tmp/review-scene.json \
  '{"frames":60,"warmup":15,"repeats":1,"n":1000,"m":4096,"detail":true}'

node node-worker.cjs verify /tmp/review-scene-full.json \
  '{"frames":180,"warmup":45,"repeats":3,"n":1000,"m":4096,"detail":true}'
```

The short run gives `ts` busy 0.1183 ms and update 0.1136 ms, faithful transforms 0.0109 ms,
batches 0.0029 ms, replay 0.0033 ms, and a command cost of 19.46 ns. The full run gives `ts` busy
0.1372 ms and update 0.1338 ms, slopes 57.33 and 57.08 ns per object, intercepts 76.36 and
78.65 µs, a command cost of 23.93 ns, and checksums `663889791` in every mode and repeat, exactly
the recorded value. A rebuild of the bundle from the current tree with the documented
`Bun.build` settings, run from the repository root, is byte-identical to `scene-bench.js`
(SHA-256 `a9e1718ff5cc2c6360dc1fca3145f00caccb6a940241ff07769fecf730f8f596`, 1,385,501 bytes).
