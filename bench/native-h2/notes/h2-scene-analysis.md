# H2 scene boundary analysis: the per-frame TypeScript pipeline

Date: 2026-12-02. Scope: the per-frame path from the TypeScript scene API to the Rust
core and the draw-list replay. Repository state: `h2-native-spike` at `13ef987c0`. No
tracked code was changed. All line numbers are from this state.

## Bottom line

- The per-frame entry point is `SketchRunner.step()`, which calls the private
  `SketchRunner.frame()`. The frame runs eight timed phases: `update`, `commands`,
  `transforms`, `batches`, `cull`, `record`, and then `replay` on the thread that draws.
- TypeScript does **not** walk the scene graph per frame. It holds wrapper objects, names,
  parent/child mirrors and flags. Positions, rotations, scales, world matrices, culling,
  batching and draw-list recording live in the Rust core.
- TypeScript writes transforms straight into the core's per-slot arrays and writes
  structural changes into a 16-byte-record command ring. Both are ordinary typed-array
  writes into the core's memory, not function calls.
- A steady frame makes about 16 numeric calls into the core. That count does not grow with
  the number of objects. Per-object cost is typed-array writes in JavaScript.
- Draw-list **recording** is a core function (`recordFrame`). TypeScript only calls it,
  then publishes the list address and word count. There is no TypeScript draw-list
  recorder to measure. The TypeScript-side "record" cost is one crossing plus the
  publishing stores.
- Draw-list **replay** is the TypeScript path that already runs in the JSC harness, and the
  existing benchmark measures it.
- A JSC harness can run the whole TypeScript half with a JavaScript core stub. It cannot
  measure the Rust core's apply, transform, batch, cull or record work. Any result must be
  labelled "TypeScript plus stub", with a stub ledger.

## 1. What runs per frame in TypeScript

### 1.1 Entry points

| Entry point | Where | Role |
| --- | --- | --- |
| `runPipelined(sketch, control, fault)` | `packages/engine/src/sketch/runner.ts:519` | The live frame loop of the sketch thread. Steps once the drawing thread has taken the frame before. |
| `SketchRunner.step(timestamp)` | `runner.ts:2098` | Public one-frame entry. Advances the clock and returns the new frame number. |
| `SketchRunner.frame(play = true)` | `runner.ts:2565` | Private body that runs the eight phases. |
| `FrameReplay.prepare(frame)` / `replay(frame)` | `packages/engine/src/render/scene-renderer.ts:149` and `:160` | The drawing thread's per-frame entry over the published draw list. |
| `WebGPUSceneRenderer.drawFrame` | `packages/engine/src/render/webgpu-renderers.ts:246` | Calls `frames.replay` at `:257`. |
| `WebGL2SceneRenderer.drawFrame` | `packages/engine/src/render/webgl2-renderers.ts:238` | Calls `frames.replay` at `:242`. |

### 1.2 The phases, in order

The engine times each phase with `FrameRecorder` (`packages/engine/src/shared/metrics.ts:317`)
and the constants in `packages/engine/src/shared/phase.ts:9-21`.

1. **Update** (`Phase.Update`, ended at `runner.ts:2645`). In TypeScript:
   - input ring read (`input.beginFrame`), pointer events dispatched to object handlers
     (`:2604` and `:2614`);
   - reduced-motion and quality change handling (`:2607-2618`);
   - budget follow (`followBudgets`, `:2621`, defined at `:1983`);
   - animation events from the previous frame (`scene.animations?.dispatch`, `:2623`);
   - fixed steps and `onUpdate(dt)` callbacks (`:2629-2642`);
   - `scene.pollReadiness()` before the frame takes its room (`:2650`).
2. **Commands** (`Phase.Commands`, ended at `runner.ts:2656`):
   - `glue.prepareJobs()` (`:2648`);
   - `glue.beginFrame(frame, timeMs, stepUs)` (`:2654`) applies every queued command
     record in the core;
   - `core.refresh()` picks up a memory growth or array move.
3. **Transforms** (`Phase.Transforms`, ended at `runner.ts:2529`):
   - `animate(stepUs)` (`:2657`, defined `:2539`): `glue.updateAnimations(stepUs)`
     (`:2547`) for clips and morphs, then `scene.properties.step(dt)` (`:2552`) which
     samples every `animateProperty` track and writes through the real setters
     (`packages/engine/src/scene/property-animation.ts:269` and `:358`;
     `writeProperty` at `packages/engine/src/scene/scene.ts:3528`);
   - `updateTransforms(false)` (`:2658`, defined `:2520`): development checks, then
     `glue.updateTransforms()` (`:2527`), then `core.refresh()`.
4. **Update, second time** when `onLateUpdate` exists (`runner.ts:2661-2666`):
   the sketch moves objects, then `glue.updateLateTransforms()` (`:2526`).
5. **Batches** (`Phase.Batches`, ended at `runner.ts:2685`):
   `glue.updateBatches(frame)` (`:2680`).
6. **Cull** (`Phase.Cull`, ended at `runner.ts:2719`):
   read canvas size and GPU epoch, `glue.syncTextures(...)` (`:2692`), `glue.resetGpu()`
   on an epoch change (`:2698`), texture budget and progress checks
   (`:2703-2705`), pipeline-built slot and join failure (`:2706-2709`), render scale,
   `glue.gpuFrameTime(...)` for completed timings (`:2711`), still-view switch, then
   `glue.cullFrame(frame, width, height, scale, built)` (`:2717`).
7. **Record** (`Phase.Record`, ended at `runner.ts:2780`):
   - debug draw flush in development builds (`:2720-2727`);
   - `glue.recordFrame(frame, width, height, scale, built)` (`:2728`) records the upload
     list and the draw list in core memory;
   - `renderScale` slot (`:2731`);
   - `scene.keepFrameCamera(frame, width, height)` (`:2734`);
   - `ui.project(frame, width, height)` places every label (`:2737`);
   - counters: `drawTablesRebuilt`, `visibleEntries`, `occludedEntries`, `patchRanges`
     (`:2741-2746`);
   - optional memory figures (`:2755-2761`);
   - publish the draw list: `glue.drawListAddress(parity)`, `glue.drawListWords(frame)`,
     `drawListFrame`, `frameRests`, `FrameEpoch`, `planEpoch`, `FramePlan`
     (`:2765-2774`), and `PipelineHold` on a restart (`:2778`);
   - `core.refresh()`, `endPhase(Phase.Record)` (`:2780`), `record.commit(...)` (`:2782`).
8. **Replay** (`Phase.Replay`, `packages/engine/src/render/webgpu-renderers.ts:259` and
   `packages/engine/src/render/webgl2-renderers.ts:248`). This runs on the thread that
   draws, not the sketch thread.

### 1.3 Setters that a sketch calls per frame

- Transforms: `setPosition` (`scene.ts:1147`), `setPose` (`:1163`), `setRotation`
  (`:1197`), `setRotationEuler` (`:1212`), `setScale` (`:1225`), `translate` (`:1291`),
  `rotateX/Y/Z` (`:1260-1270`) write directly into `scene.views` and set a dirty bit.
- `writePosition` (`scene.ts:4089`) and `writePositionFrom` (`:4067`) write the position
  array. `markDirty` (`:4112`) sets one bit in the dirty words.
- Structural changes write one 16-byte command record: `setParent` (`:1377`),
  `setVisible` (`:1423`), `setLayers` (`:1437`), `setDynamic` (`:1456`), `destroy`
  (`:1484`), flags (`:1517`), `setMaterial` (`:1724`), `setMesh` (`:1743`),
  `setRenderOrder` (`:1816`), `setLevelBias` (`:1841`), `setDrawRange` (`:1859`).
  `Scene.command` is at `:4118`, `reserveCommands` at `:4128`, `writeCommand` at `:4141`,
  `publishCommands` at `:4151`.
- Instance batches: a sketch writes `batch.positions`, `batch.rotations` and
  `batch.scales` (typed arrays at `scene.ts:2976-2988`), then calls `markDirty`
  (`:3183`). A static batch uploads marked rows; a dynamic batch uploads all rows.
- Property animation: `scene.animateProperty` returns a track that the runner steps every
  frame; the track writes through the same setters (`writeProperty`, `scene.ts:3528`).

### 1.4 What TypeScript does not do per frame

- It does not compose world matrices. `glue.updateTransforms` does
  (`crates/null3d-core/src/scene.rs:1758`).
- It does not cull. `glue.cullFrame` does.
- It does not compact or upload instance batches. `glue.updateBatches` does.
- It does not record the draw list. `glue.recordFrame` calls
  `crates/null3d-wasm/src/lib.rs:1317`, which calls the renderer's `record`.
- It does not iterate the object table. The only per-frame loops are over input events,
  property animations, a small readiness list, labels and per-job-worker records.

## 2. Boundary to the Rust core

The interface is `CoreGlue` in `packages/engine/src/shared/core.ts:25`, not
`packages/engine/src/scene/namespaces.ts` (that file is the add-on namespace registry).
The Rust side exports 302 functions, 305 `js_name` bindings, from
`crates/null3d-wasm/src/lib.rs`. The frame path uses a small numeric subset.

### 2.1 Two kinds of crossing

1. **Numeric function calls.** Arguments are integers or booleans; the return is a status
   or an address. `beginFrame(frame, timeMs, stepUs)`, `updateTransforms()`,
   `updateBatches(frame)`, `cullFrame(frame, width, height, scale, built)` and
   `recordFrame(frame, width, height, scale, built)` follow this shape
   (`shared/core.ts:130-153`). No objects, no strings and no arrays pass through the
   frame path.
2. **Shared linear memory.** TypeScript gets addresses once and keeps typed-array views:
   - scene arrays: `sceneArrays(field)` (`core.ts:101`) returns
     positions, rotations, scales, radii, centres, position cells and dirty words
     (`scene.ts:1059-1073`);
   - command ring: `commandRing(RING_FIELD_RECORDS | CAPACITY | WRITE_INDEX | READ_INDEX)`
     (`core.ts:120`), records of `COMMAND_WORDS = 4` words
     (`generated/core.ts:19,132-135`);
   - call values: `callValues()` (`core.ts:119`), 11 `f64` numbers
     (`CALL_VALUE_COUNT`, `generated/core.ts:419`);
   - world matrix: `worldMatrix(handle)` and `worldMatrixAddress()` (`core.ts:112-114`),
     12 `f64` numbers, rows of a 3×4 matrix with the translation from the origin in 64 bits;
   - instance batch arrays: `batchArrays(id, field)` and `markBatchDirty`
     (`scene.ts:2964-2978`, `:3183`);
   - morph weights: `morphWeightsAddress`, `morphWeightsFirst`.

So the data does not cross per object or per call. The JavaScript and the core read and
write the same buffer. This is the property that makes the boundary cheap, and it is the
property a native H2 core must keep: the native core must read the same memory that the
JavaScript typed-array views cover.

### 2.2 Crossings in a steady frame

Base path, with no animations, no late update, no job workers and no debug work:

| # | Call | Line in `runner.ts` |
| --- | --- | --- |
| 1 | `prepareJobs()` | 2648 |
| 2 | `beginFrame(frame, timeMs, stepUs)` | 2654 |
| 3 | `updateTransforms()` | 2527 |
| 4 | `updateBatches(frame)` | 2680 |
| 5 | `cellsRefused()` | 2681 |
| 6 | `syncTextures(arrived, taken)` | 2692 |
| 7 | `cullFrame(frame, width, height, scale, built)` | 2717 |
| 8 | `recordFrame(frame, width, height, scale, built)` | 2728 |
| 9 | `drawTablesRebuilt()` | 2741 |
| 10 | `visibleEntries(frame)` | 2742 |
| 11 | `occludedEntries(frame)` | 2743 |
| 12 | `patchRanges(frame)` | 2746 |
| 13 | `drawListAddress(parity)` | 2765 |
| 14 | `drawListWords(frame)` | 2766 |
| 15 | `frameRests()` | 2768 |
| 16 | `planEpoch()` | 2772 |

Conditional crossings: `updateAnimations(stepUs)` when any clip or morph runs
(`runner.ts:2547`); `updateLateTransforms()` when `onLateUpdate` exists (`:2526`);
`resetGpu()` on a GPU epoch change (`:2698`); `setStillEnabled(...)` on a setting change
(`:2715`); `gpuFrameTime(frame, busyUs)` for completed GPU timings (`:2711`);
`takeJobBusyUs(k)` once per job worker (`:2788`); `takeHandedUs()` in `followBudgets`
(`:1734`); `setPixelRatio()` on a resize (`:1641`);
`textureStat(...)` when live textures are checked (`:2703-2705`).

A write through a setter costs no crossing: a few `Float32Array` stores and one dirty-word
store. A structural command costs two `Atomics.load`s, four word stores and one
`Atomics.store` (`scene.ts:4128-4153`).

### 2.3 Who holds the scene graph

The runtime graph is the core's. TypeScript holds:

- an `Object3D` wrapper with the handle, name, a `parentObject` mirror and a
  `childObjects` set (`scene.ts:1084-1106`), which `setParent` updates at once
  (`:1362-1393`);
- a `flags` and `layerMask` mirror (`:1104`, `:1106`);
- `objectSlots` and `batchSlots` arrays for queries (`:3839`, `:3843`);
- no transform values. `Object3D` has no position, rotation or scale fields. Every read
  and write goes to `scene.views`.

The core holds the per-slot transforms, the object levels and order, world matrices,
bounds, culling structures, instance batches and the draw tables. Structural commands
mirror the TypeScript change into the core at `beginFrame`.

This split means a JSC harness that uses the real `scene.ts` writes the same bytes as
production. It just cannot run the code that consumes them.

## 3. Boundary to the GPU backend

The draw list lives in core memory, one list per frame parity. The core records it; the
sketch thread publishes its location; the drawing thread replays it.

1. The core records the list. `recordFrame` is at `crates/null3d-wasm/src/lib.rs:1317`.
   It writes into a `DrawList` (`crates/null3d-gpu/src/drawlist.rs:2780`), two lists by
   parity. Each command is a header word `op | (length << 8)` followed by operands.
2. The sketch thread publishes:
   - address: `Slot.DrawListAddress0 + parity` (`shared/slot.ts:26`),
   - words: `Slot.DrawListWords0 + parity` (`:29`),
   - frame: `Slot.DrawListFrame0 + parity` (`:36`),
   - rest, epoch, plan and hold words (`:52`, `:90`, `:138`, `:202-204`).
   The stores are at `runner.ts:2765-2774`. `drawListAddress` and `drawListWords` are the
   Rust exports at `crates/null3d-wasm/src/lib.rs:1437` and `:1443`.
3. The drawing thread reads the slots and replays:
   - `FrameReplay.restOf(frame)` (`scene-renderer.ts:282`) reads the address and word count
     and finds where the draw section starts after the pipeline-creation section;
   - `FrameReplay.replay(frame)` (`:160`) takes `this.views.heap(Uint32Array)` and
     `heap(Float32Array)` over the engine memory, then calls
     `backend.replay(words, floats, from, this.end, words.buffer)` (`:169`);
   - `WebGPUBackend.replay` (`packages/engine/src/gpu/webgpu/backend.ts:1579`) decodes the
     header (`op = header & 0xff`, `length = header >>> 8`, `:1594-1595`) and issues GPU
     calls. WebGL2 has its own backend with the same list contract.
4. The existing benchmark feeds the same function with a synthesized list:
   `bench/native-h2/replay/src/harness.ts:831-850` creates a `WebGPUBackend` and calls
   `backend.replay(...)` over lists decoded from `workload.generated.ts`. That is the
   confirmed input to the measured replay.

## 4. What a JSC harness can run, and the stub surface

### 4.1 What can run

Everything in the TypeScript half can run in an in-app JavaScriptCore context:

- `SketchRunner` construction, setup and `step()`;
- the real `scene.ts` setters, views, dirty bits and command ring;
- property animation, input, labels, quality and governor bookkeeping;
- the publish step into the control block;
- the real `FrameReplay` and `WebGPUBackend.replay` with a mock GPU, which the existing
  benchmark already does.

What cannot run is the Rust core's work: apply, transform update, world matrices, bounds,
batching, culling and draw-list recording. The project treats the iOS JSC context as
unable to run WebAssembly (`bench/native-h2/notes/h2-next-design-review.md:9-12`). A
faithful JavaScript stub is a JavaScript surrogate, not the Rust core.

### 4.2 Memory surface

At runtime the engine reads only `memory.buffer` and its `byteLength`:

- `MemoryViews` reads `memory.buffer` (`packages/engine/src/shared/memory-views.ts:45-75`);
- `memoryBytes` reads `memory.buffer.byteLength` (`:27`);
- `CoreMemory` reads the same (`packages/engine/src/scene/memory.ts:56`).

A plain object `{ buffer: arrayBuffer }` cast to `WebAssembly.Memory` is therefore enough.
No `WebAssembly` global is needed. Allocate one fixed `ArrayBuffer` (or
`SharedArrayBuffer` for the control block) and hand out fixed byte addresses. Keep the
addresses 4-byte aligned; keep `callValues` and the world matrix 8-byte aligned.

Sizes to lay out:

- scene arrays: `rows = sceneCapacity() + 1`; positions `rows*3` `f32`, rotations `rows*4`
  `f32`, scales `rows*3` `f32`, radii `rows` `f32`, centres `rows*3` `f32`, dirty words
  `ceil(rows/32)` `u32` (`scene.ts:1061-1072`);
- command ring: a power of two of records, each 4 `u32` words. The runner asks for
  `COMMAND_CAPACITY = 1 << 16` (`runner.ts:173`), so a 1 MiB ring;
- `callValues`: 11 `f64`; world matrix: 12 `f64`;
- morph weights and batch arrays: whatever the workload creates;
- draw-list buffers for both parities;
- the upload arena and staging words if the workload touches textures or batches.

### 4.3 Stub ledger

The stub must implement every `CoreGlue` member that the measured path reaches. A
`Proxy` that returns `0` for everything else, as the runner tests do
(`packages/engine/src/sketch/runner.test.ts:112-170`), is enough to keep the path running,
but it hides the core work. The harness must declare which of these are implemented and
which are no-ops.

**Must be real for the measured path to behave like production:**

| Member | Signature | Semantics |
| --- | --- | --- |
| `initEngine` | `(...20 args) -> number` | Return 0. |
| `sceneCapacity` | `() -> number` | Fixed capacity for the workload. |
| `sceneArrays` | `(field) -> address` | Return the address of each array in the stub memory. |
| `commandRing` | `(field) -> address/number` | Records address, power-of-two capacity, write-index address, read-index address. |
| `callValues` | `() -> address` | 11 `f64` block. |
| `arraysMovedAddress` | `() -> address` | A `u32` counter. Increment it whenever the stub moves a viewed array without changing the buffer. Return 0 only for a fixed-size scene, and say so. |
| `reserveObject` / `reserveObjects` | `() -> handle` / `(count) -> address` | Hand out slot-based handles. Maintain the slot-to-row map. |
| `worldMatrix` / `worldMatrixAddress` | `(handle) -> status` / `() -> address` | Compose local TRS through the parent chain and write 12 `f64` row-major values. Return 0. |
| `beginFrame` | `(frame, timeMs, stepUs) -> number` | Consume the ring from `read` to `write`, apply the commands the workload uses, then set `read = write`. **This is required: otherwise the ring fills and `reserveCommands` throws E1102.** |
| `updateTransforms` / `updateLateTransforms` | `() -> number` | Clear the dirty words. Compose world matrices if the harness reads them. Return 0. |
| `updateBatches` | `(frame) -> number` | Return 0; optionally copy row arrays. |
| `cullFrame` | `(frame, width, height, scale, built) -> number` | Return 0. A faithful stub can build a visible list; a no-op stub returns an empty one. |
| `recordFrame` | `(frame, width, height, scale, built) -> number` | Return 0 and set the parity list length. A no-op writes zero words; a "replay integration" stub copies a captured list. |
| `drawListAddress` / `drawListWords` | `(parity) -> address` / `(frame) -> number` | Address and length of the parity list. |
| `frameRests`, `planEpoch`, `drawTablesRebuilt`, `cellsRefused` | `() -> number` | Return 0 (or `false`). |
| `visibleEntries`, `occludedEntries`, `patchRanges` | `(frame) -> number` | Return 0 or `CORE_NOT_COUNTED`. |
| `syncTextures` | `(arrived, taken) -> void` | No-op. |
| `gpuFrameTime` | `(frame, busyUs) -> void` | No-op unless GPU timing is simulated. |
| `takeJobBusyUs`, `takeHandedUs` | `(index) -> number` / `() -> number` | Return 0. |
| `timeHandedLoops`, `prepareJobs`, `setStillEnabled`, `resetGpu` |  | No-op or status 0. |
| `updateAnimations` | `(stepUs) -> number` | Return 0 when the stub does not animate. |
| `lastErrorCode`, `lastErrorDetail` | `() -> number` / `(index) -> number` | Return 0 when no call failed. |

**Setup and per-resource calls that the Proxy may no-op:** `setMemoryMaximum`,
`setShadowTiles`, `setMorphTargets`, `allowMotion`, `setTextureOption`, `setLightDefault`,
`setPixelRatio`, `setCanvasOutput`, `setRenderScaling`, and the quality setters that the
runner constructor calls (`runner.ts:839-940`). Batch and mesh creation calls (`createBatch`,
`createMorphWeights`, `meshCenter`, `batchArrays`, `markBatchDirty`) matter only when the
workload creates batches or morphs.

### 4.4 Semantics that change the result

- **Ring consumption.** `beginFrame` must advance the read index. A stub that does not
  fails on a full ring.
- **Dirty bits.** `updateTransforms` must clear them, as the core does. Development
  builds check for writes without `markDirty` in the runner (`runner.ts:2522` and
  `:2677`), and the harness should run the release path or keep the stub consistent.
- **Moved-count protocol.** If the stub grows or moves the scene arrays, it must bump
  `arraysMovedAddress`; otherwise `CoreMemory.refresh()` misses the move and the views go
  stale. A fixed-size stub avoids this path. The design review correctly calls that out as
  a shortcut (`h2-next-design-review.md:47-53`).
- **Handles.** The low `HANDLE_SLOT_BITS = 20` bits are the slot
  (`generated/core.ts:137`). Destroyed handles must not alias a live slot.
- **Atomics.** The control block uses `Atomics` on an `Int32Array`. Use a
  `SharedArrayBuffer` if the JSC build refuses `Atomics` on a plain `ArrayBuffer`.
- **No WASM import at load.** The bundle must not pull in `page/loader.ts`,
  `shared/wasm.ts` or the generated shader module. The replay build already substitutes
  the shader module (`bench/native-h2/tools/build-replay.ts:25-31`).

### 4.5 Attribution

The stub's own work is inside the `commands`, `transforms`, `batches`, `cull` and
`record` phases. Report two modes:

- **no-op stub**: measures the TypeScript setters, command-ring writes, publishing and
  the call overhead; core work absent;
- **faithful stub**: measures a JavaScript implementation of the core loops; it is a
  surrogate, not the Rust core.

Do not subtract the stub silently. Report the ledger and the mode next to every figure.

## 5. Existing CPU timing to reuse

The engine already times exactly the phases the H2 harness needs.

| Piece | Where | What it gives |
| --- | --- | --- |
| `Phase` constants | `packages/engine/src/shared/phase.ts:9-21` | `Update`, `Commands`, `Transforms`, `Batches`, `Cull`, `Record`, `Upload`, `Replay`. |
| `FrameRecorder` | `packages/engine/src/shared/metrics.ts:317` | One record per frame: phase times, counters, GPU figures. |
| `SketchRunner.endPhase` | `packages/engine/src/sketch/runner.ts:1649` | Adds the time since the previous phase. Called at `:2529` (transforms), `:2645` (update), `:2656` (commands), `:2685` (batches), `:2719` (cull), `:2780` (record). |
| `Phase.Replay` timing | `webgpu-renderers.ts:259`, `webgl2-renderers.ts:248` | The drawing thread's replay time. |
| `engine.measure(seconds)` | `packages/engine/src/page/engine.ts:930` and `:3773` | Returns `FrameMetrics` with per-thread, per-phase percentiles. |
| `summarizeFrames` | `packages/engine/src/page/frame-stats.ts:456-475` | Builds `threads[name].phases`. |
| `summarizeRuns` | `packages/cli/src/protocol.js:158-202` | Flattens to `phases["sketch-worker.update"]`, `threadsMs`, and `updateMs`. |
| Benchmark report | `bench/lib/report.ts:105-132` | Consumes the phases; the "Scene update" column is only the sketch's `update` phase. |
| Page timing helper | `bench/pages/lib/measure.ts:30-44` | A frame function may return its own update time. |
| CPU profile split | `bench/lib/profile.ts:37-140` | Splits a DevTools profile into engine, core (WebAssembly) and browser time, useful to separate TS from core. |
| Runner test harness | `packages/engine/src/sketch/runner.test.ts:112-380` | A complete fake-core driver of `SketchRunner.step()`. This is the ready-made harness skeleton. |
| Replay benchmark sampling | `bench/native-h2/replay/src/harness.ts:813-866` | Warm-up, measured frames, percentiles and counters. |

Important: in `engine.measure`, `update` is the sketch's own callbacks. Transform, batch,
cull and record are separate phases on the same thread. The bench report's "Scene update"
number is not the sum of those phases. The H2 harness should report all six.

## 6. Harness plan

### 6.1 Smallest real-engine entry point

`SketchRunner.step(timestamp)` (`runner.ts:2098`), driven synchronously in a loop, with
`SketchRunner` built exactly as `runner.test.ts` builds it:

- a `SketchCore` (`runner.ts:184`) with:
  - `glue`: the JavaScript stub;
  - `memory`: `{ buffer }` over one `ArrayBuffer`;
  - `control`: `controlViews(createControlBuffer(shared))`;
  - `device`, `quality`, `capabilities`, `threads`, and the no-op senders;
- a metrics buffer from `createMetricsBuffer(false, 0)`;
- a `QualityStart` with no `check`, as `MEDIUM` in `runner.test.ts:237`, so the setup
  starts no preset check;
- a sketch from `defineSketch((ctx) => callbacks)`.

This is the smallest entry point that runs the real `frame()` sequence, including the
real `beginFrame`, `updateTransforms`, `updateBatches`, `cullFrame` and `recordFrame`
calls, the real setters and the real command ring.

A lower-level alternative is `Scene` plus manual calls to `beginFrame`,
`updateTransforms`, `updateBatches`, `cullFrame`, `recordFrame`. It has fewer imports but
is not the real frame sequence: it omits input, quality, property stepping, labels and
publishing. Use it only if the runner cannot be bundled.

Do not use `runPipelined` for this measurement. It adds asynchronous waits and a drawing
thread that the CPU question does not need. The runner tests use it only where they need
the live loop.

### 6.2 Workload

One sketch that exercises each TypeScript path:

1. `N` groups or meshes created in setup. Each frame, move all `N` with `setPosition`,
   `setRotationEuler` and `setScale`, so the array-write and dirty-bit path dominates.
   Vary `N` (for example 1, 100, 1,000, 10,000) to get a per-object slope.
2. One structural toggle, such as `setVisible` on a group every frame or a parent change
   every 60 frames, to exercise the command ring and `publishCommands`.
3. One instance batch of `M` rows: write `positions`, `rotations` and `scales` each frame
   and call `markDirty`, to exercise the row-array path.
4. One `animateProperty` track, to exercise `PropertySystem.step`.
5. One camera move per frame.

The shared benchmark scenes in `bench/scenes/spec.ts` already define deterministic
motion and camera paths (for example `createS1`, `s1InstanceAt`, `s1Camera` at
`:190-244`). Reuse one so the workload matches the browser benchmark.

### 6.3 Modes

| Mode | Stub work | What it measures |
| --- | --- | --- |
| `ts` | No-op core functions. `recordFrame` writes 0 words. | TypeScript setters, command ring, property stepping, publishing and 16 crossings. |
| `ts-faithful` | Apply the ring, update world matrices, clear dirty bits, copy instance rows. | The same TypeScript plus a JavaScript surrogate of the core loops. |
| `ts-faithful-replay` | `recordFrame` copies a captured draw list; a mock GPU replays it through `FrameReplay`. | The integrated update, publish and replay path. The recording is copied, not generated. |

Run warm-up frames, then measured frames. Report per-phase percentiles (update, commands,
transforms, batches, cull, record) plus total frame time, allocations and p95/p99.

### 6.4 What to report

- The six phases per frame, as medians and p95, by mode.
- The per-object slope from the `N` sweep. The intercept is the fixed per-frame TS work;
  the slope is the per-object array-write cost.
- The command-record cost from the structural toggle, in nanoseconds per record.
- The crossing count and its share, using the existing 346 ns/343 ns iPhone figure as a
  sanity check.
- The stub ledger: implemented, no-op and measured functions.
- A clear statement: the native core's apply, transform, batch, cull and record work is
  absent or is a JavaScript surrogate. Do not compare the figure with a native-core
  figure.

### 6.5 Build and run

Mirror `bench/native-h2/tools/build-replay.ts`:

- bundle the harness entry with `Bun.build`, `target: 'browser'`, `format: 'iife'`,
  `naming: 'scene-bench.js'`;
- substitute `generated/shaders` with the existing `replay/src/shaders-stub.ts`;
- expose one global entry, such as `Null3DSceneBench.run(options) -> JSON string`;
- embed the workload parameters, not a captured scene file, unless the captured draw
  list mode is used;
- load the bundle in the existing iOS JSC app pattern (`bench/native-h2/ios`), on a
  background thread, with `JIT` off.

The bundle will be larger than the replay bundle because it includes the runner, the
scene, quality, textures and input code. Check that no dynamic import remains in the
output; Bun inlines them when splitting is off, as the replay bundle does.

### 6.6 Open questions to settle before building

- Whether the in-app JSC context allows `Atomics` on a non-shared `ArrayBuffer`. If not,
  use a `SharedArrayBuffer` for the control block.
- Whether the bundle size and start time stay acceptable on the test device.
- Which captured draw list to use for the integrated mode. The repository has no
  representative recorded frame; the only committed list is the 45-word fuzz seed
  `tests/fixtures/fuzz/drawlist/frame.bin`. A browser capture is needed, or the replay
  mode keeps the synthesized list and labels it as such.
- Whether a native core can expose its arrays as an `ArrayBuffer` on iOS without a copy.
  That is the key feasibility question for the native H2 route; the TypeScript half
  assumes it.

## References

- `packages/engine/src/sketch/runner.ts` — the frame loop and phases.
- `packages/engine/src/scene/scene.ts` — the scene API, arrays and command ring.
- `packages/engine/src/scene/memory.ts` — `CoreMemory`, growth and moved-count protocol.
- `packages/engine/src/shared/core.ts` — `CoreGlue`.
- `packages/engine/src/render/scene-renderer.ts` — `FrameReplay`.
- `packages/engine/src/gpu/webgpu/backend.ts` — `replay`.
- `crates/null3d-wasm/src/lib.rs` — the core's frame exports.
- `crates/null3d-core/src/scene.rs` — the core's transform update.
- `bench/native-h2/notes/h2-next-design-review.md` — the boundary checks this note
  answers.
