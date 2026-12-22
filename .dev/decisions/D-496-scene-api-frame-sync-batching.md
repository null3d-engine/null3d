# D-496: Batch one frame's scene API writes in one core call

Status: decided and built in PR #902. The acceptance count ruling below is final. The public scene API, the sketches and the JS host do not change.

Summary: TypeScript records one frame's scene API writes in a memory block, and the core applies it at a few flush points. Steady Creek crosses the scene API 13 times a frame instead of 82, and all core calls fall from 104 to 35. Gains are small: the web wrapper adds 0.016 ms a frame, and the phone Update phase falls 0.04 to 0.21 ms.

## Question

How do a frame's scene API writes reach the core with fewer crossings? The public scene API, the sketches and the order that the core sees stay the same.

## Rule

The lead's acceptance count ruling is final:

1. The writes that a frame makes through the scene API reach the core in 2 flushes.
2. Scene API crossings are 82 -> 13 per frame. Reads stay direct or cached, as the plan allows.
3. Total raw calls are 104 -> 35 per frame. The remaining 22 calls are runner and runtime calls outside this candidate.
4. The runner calls stay unbatched. This candidate does not batch them.

The design rules:

5. A frame's scene API writes go into a fixed block of 512 records of 12 u32 words in engine memory. The core exports `sceneBatchAddress` and `flushSceneBatch(records)`.
6. The record operations are material value, material values, particle frame emit, particle value mark and background source. Material values are copied from the call values before a later setter overwrites them.
7. Any core call outside the record set flushes the block first. Read-only calls that recorded writes cannot change do not flush.
8. The sketch runner calls the raw glue, so every raw frame entry has an explicit flush barrier and the cache invalidations of that phase:
    - Flush at frame start, before `prepareJobs`, before and after the transforms and late transforms, before `updateBatches`, `syncTextures`, `cullFrame` and `recordFrame`.
    - Invalidate world matrices after transforms and batch updates, texture layers after texture and cull work, and reads at frame start.
    - Particle bounds updates run after the flush that applies their emit. Same-buffer writes or reads and sub-emitter target writes flush a pending emit first.
    - Background values flush a pending background source before a new values write. Texture layers and world matrices cache only until a core call that can change them. A core without a nonzero batch address keeps direct calls.
9. No scene batch path allocates in a frame. The proxy forwards exact arguments through `Reflect.apply` without rest arrays, including when another proxy wraps the core. Layer and matrix caches and the callback queue keep their storage under epoch counters and counts.

## Data

Crossing counts over 300 steady Creek web frames at Low, single thread, from the per-call wrapper on the raw glue (`logs/measure-batch3.out` and `logs/measure-batch4.out` at head `83788f028`):

| Core call | Before | After |
| --- | ---: | ---: |
| `setMaterialValues` | 29 | 0 (batched) |
| `emitParticleFrame` | 16 | 0 (batched) |
| `setBackgroundSource` | 1 | 0 (batched) |
| `flushSceneBatch` | 0 | 2 |
| `textureLayer` | 23 | 1 |
| `worldMatrix` | 6 | 3 |
| `textureStat` (scene API) | 5 | 5 |
| `raycast` | 1 | 1 |
| `meshMemoryBytes` | 1 | 1 |
| **Scene API subtotal** | **82** | **13** |
| Runner and runtime calls | 22 | 22 |
| **Total** | **104** | **35** |

- Before scene API: 82 = 29 + 23 + 16 + 5 + 6 + 1 + 1 + 1.
- After scene API: 13 = 2 + 3 + 5 + 1 + 1 + 1.
- The writes are 29 material values, 16 particle emits and 1 background source, applied in 2 flushes.
- Runner and runtime calls, 22 before and after: `prepareJobs`, `beginFrame`, `updateTransforms`, `updateLateTransforms`, `updateBatches`, `cellsRefused`, `syncTextures`, `cullFrame`, `recordFrame`, `drawTablesRebuilt`, `materialsTaken`, `materialsWaiting`, `visibleEntries`, `occludedEntries`, `patchRanges`, `drawListAddress`, `drawListWords`, `frameRests`, `planEpoch` (1 each) plus 3 direct `textureStat` reads in `SketchRunner.publishMemory()`. Total `textureStat` is 8 before and after.

Web self time, Chrome 156 production build of Creek at Low, single thread, source-mapped, 8 s profile windows. Three interleaved pairs of base `d3e07ad5e` and head `db3599252`, run on a Mac under the shared GPU lock with machine load averages 2.7 to 4.1. Medians per 8 s window (`web/scene-batch/low-single-final-*.json`):

| Measure | Base | After |
| --- | ---: | ---: |
| Core glue JS | 0.32 ms | 0.45 ms |
| Core wasm bodies | 113.4 ms | 107.4 ms |
| Engine TS wrapper | 6.17 ms | 13.90 ms |
| Busy | 342.4 ms | 347.4 ms |
| Measure CPU median | 0.665 ms | 0.695 ms |
| Frame | 16.67 ms | 16.67 ms |

The core glue is below 0.5 ms per 8 s. The TS wrapper adds 0.016 ms a frame; the wasm bodies save 0.012 ms a frame. The net web CPU difference is about 0.015 to 0.03 ms a frame, near noise.

Phone steady probe on BrowserStack Pixel 9, Android 17. Stock APK from `39fe1c35b` sha256 `e6c29c85...`; candidate APK from native head `1c03ce029` sha256 `01b539a4...`. Three sessions per side per preset, 15 s, interleaved order A1 B1 B2 A2 A3 B3 (`phone/scene-batch-final/`):

| Measure (median) | Low stock | Low after | High stock | High after |
| --- | ---: | ---: | ---: | ---: |
| Update mean ms | 1.921 | 1.886 (-0.036) | 1.911 | 1.701 (-0.210) |
| Update median ms | 1.023 | 1.102 (+0.079) | 1.449 | 1.292 (-0.156) |
| CPU mean ms | 44.055 | 44.002 (-0.053) | 84.921 | 90.209 (+5.288) |
| Frame ms | 69.773 | 69.995 (+0.222) | 103.587 | 106.025 (+2.438) |
| GC count | 1 each | 1 each | 1 each | 1/0/0 |
| Draws / tris | 529/268950, 652/387624, 775/506306 | 529/268950 x2, 652/387622 | 1071 / 289086 | 1071 / 289086 |

All probes pass. High after session B2 is slow: its frame is 112.56 ms, its replay median is 100.61 ms, and its Update mean is 2.379 ms. Without B2, after Update mean is 1.602 and 1.703 ms.

CPU mean is 87.18 ms against stock 84.92 ms, and frame is 105.37 ms against 103.59 ms. The saved Update gain is below the 0.4 to 0.6 ms a frame estimate. Low is about -0.04 ms and High is about -0.21 ms, or -0.26 ms without the slow session.

Other evidence at head `db3599252`:

- Node wasm outputs: base direct, branch direct and branch batch produce identical material row (608 bytes). They also match in background values (85 f32), particle values (157 f32), particle records (64 x 32 bytes) and zero statuses (`web/scene-batch/node-wasm-parity.json`).
- Pictures: 14 held image-test frames across WebGPU and WebGL2 match by pixel SHA-256. The native Creek picture matches stock and candidate (RGBA sha256 `c20d440e...`, PNG sha256 `f36853f4...`).
- Allocations: production `bench/allocation.ts --scene s1 --n 1000 --seconds 2 --setters --particles --gpu webgpu` passes at base and head. Sketch worker is 279.9 -> 298.4 bytes a frame and render worker is 926.6 -> 922.9 bytes a frame. No scene batch place allocates.
- Native parity: the native parity test passes 324 functions in 11 recordings. It runs on a scratch branch from `origin/feat/native-android` `9d754bf43527280a4545727814975ff773459932` with these commits cherry-picked. Android APK private-data search and library checks pass.
- Size gate: `bun run build:check-size` passes. Only `js/page-particles.js` and `js/sketch-worker-particles.js` grow (+2.6%, +109 bytes each), explained by the trailers on `83788f028`. The wasm files stay under budget.

## Look

The options draw the same pictures. All 14 held web frames and the native Creek picture match exactly.

## Decision

The batch block with flush barriers is the choice.

- Rejected: batch every core call, including runner phase and query calls. Those calls belong to the runner and runtime, not the scene API, and the acceptance count ruling keeps them outside this candidate. It would replace raw runner calls with a larger frame-entry design.
- Rejected: add one core entry per setter. Each call still crosses once, so the crossing count does not fall.
- Rejected: flush after every setter or read to keep ordering simple. That defeats the batch and restores the crossings.
- Rejected: cache texture layers or world matrices without invalidation. Stale reads would draw or cull wrong. The cache lasts only until a core call that can change the value.
- Rejected: keep the direct calls. It avoids the web wrapper cost but leaves 82 scene API crossings and 46 more writes crossing separately on native.
- The gain is small, not the 0.4 to 0.6 ms a frame estimate. The ruling keeps the crossing reduction as the acceptance measure and records the actual costs beside it.

## Consequences

- Core: `crates/null3d-wasm/src/constants.rs` and `lib.rs` add the block constants, the batch apply loop and the `setBackgroundSource` shared path; the wasm test regenerates `packages/engine/src/generated/core.ts`.
- Engine: `scene/scene-batch.ts`, `scene/memory.ts`, `scene/particles.ts`, `scene/background.ts` and `sketch/runner.ts` record, flush, cache and invalidate as in rules 7 and 8. `shared/core.ts` adds the two glue entries.
- Tests: `scene-batch.test.ts` covers record order, value copy, callback order, background, read-only calls, particle flushes and caches; `scene-batch-core.test.ts` compares real wasm material rows.
- Public API, sketches, docs and skills do not change. The next maintainer keeps rule 8: any new raw core call in a frame needs its own flush and cache invalidation.
