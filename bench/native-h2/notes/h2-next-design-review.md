# H2 next-phase design audit: scene update and binding v2

Date: 2026-12-02. Scope: the proposed scene-update benchmark and the proposed descriptor-consuming binding. No code was changed. The separate scene-boundary analysis note is not in the worktree yet, so the boundary check below uses `packages/engine/src/scene/scene.ts` and `packages/engine/src/scene/memory.ts` directly. When the analysis note lands, compare its boundary with the same code points.

## 1. Scene update on iOS

### What the benchmark can measure

An in-app JavaScriptCore context on iOS cannot run WebAssembly. Apple gives the JIT to WebKit, not to a third-party app, and WebAssembly needs executable memory. The Rust core therefore cannot run in the iOS app. The proposed scene benchmark stubs the core in JavaScript. With that stub, a scene benchmark measures:

- The TypeScript scene API: setters for position, rotation, scale, visibility, layers, flags, materials, lights, cameras and batches.
- The TypeScript math and bookkeeping around those setters: matrix composition, quaternion conversion, colour conversion, bounds, dirty-bit marking and view writes.
- Structural changes: the 16-byte command records written into the ring, the ring write index and the publish step.
- The JavaScript core stub: whichever parts of the core's apply, update, cull, batch or memory-move work the stub implements in JavaScript.
- Draw-list recording and upload preparation, if the benchmark calls the engine's real recorder rather than a hand-written loop.
- The binding, if the benchmark integrates binding v2.

### What it cannot measure

- The native Rust core's actual work: the apply of structural records, transform and bounds update, culling, batch compaction, instance work, draw-table construction, the job workers, SIMD and the native memory model.
- The WebAssembly boundary and the native memory model. The stub can imitate memory growth and array moves in JavaScript, but that measures the stub, not the native core.
- The native WebGPU binding's real object and descriptor marshalling unless binding v2 is integrated.
- GPU time, driver time, presentation and frame pacing.
- The iOS app cannot measure the native core at all. A native-core figure needs a native host or an embedded runtime with a working WebAssembly or native core path, not an in-app JavaScriptCore stub.

The PR must not present a scene benchmark run against the JavaScript stub as the native core cost. It measures the TypeScript scene and record work plus the stub. If the stub is a no-op, the core cost is absent. If the stub is a faithful JavaScript implementation, the number is a JavaScript surrogate, not the Rust core.

### Boundary check against the engine code

`scene.ts:3` states the split: setters write straight into engine memory; structural changes go into the command ring as 16-byte records, which the engine applies when the next frame starts.

- `scene.ts:1059-1073` builds the scene views from `core.f32`, `core.i32` and `core.u32` over addresses that `glue.sceneArrays` and `glue.commandRing` return. The arrays are positions, rotations, scales, radii, centres, dirty words and records.
- `scene.ts:4113-4150` marks dirty rows, checks ring capacity, writes a record as `[op, handle, a, b]` and publishes the records.
- `memory.ts` defines `CoreMemory`, which holds a `CoreGlue` and a `WebAssembly.Memory`. Every core call that can grow the memory goes through `checkGrowth`; views are remade when the memory grows or when the core's moved count changes. The moved count is the core's word for arrays that move inside the memory when the scene grows.
- The `glue` object is the core's wasm exports. On iOS the stub replaces it. The stub must implement every `CoreGlue` method the measured path calls, including the growth and move protocol, or the TypeScript views go stale.

A scene benchmark that uses the real `scene.ts` path must keep these three pieces visible:

1. The TypeScript setter and record work.
2. The JavaScript stub's apply and update work.
3. The memory views and the moved/growth protocol.

If the stub is a no-op, report that. If the stub implements the core loops, report that. A single "scene update" number that mixes the two is not attributable.

The proposed benchmark also needs a fixed boundary with the draw-list recorder. The browser's phases separate `sketch-worker.update`, `transforms`, `batches`, `cull`, `record` and `upload`. The scene benchmark should report the same split. If the benchmark's `record` phase calls a different recorder than the engine's, the result does not map to the browser phases.

The fixed-size shortcut is a failure mode. If the benchmark never grows the scene or the memory, the `checkGrowth`, `refresh` and moved-count paths are not exercised. Those paths run in the real scene. A benchmark that avoids them measures a simpler path.

### What the analysis note should confirm

- Which `CoreGlue` methods the stub implements, which it no-ops, and which the scene benchmark calls.
- How the stub provides the `WebAssembly.Memory` surface and the moved-count word.
- Whether the benchmark measures the real `scene.ts` setters and the real draw-list recorder, or a reduced copy.
- Whether the scene is fixed-size or grows during the measured frames.
- Why the native Rust core cannot run in the iOS app, and which native host would measure it.

## 2. Binding v2 alternatives

Passing a JavaScript descriptor object to a native callback and reading its fields with the JavaScriptCore object API is a plausible binding shape. It is not the only shape, and the three named modes do not bound the same cost.

| Mode | Mechanism | What it bounds | What it does not bound |
| --- | --- | --- | --- |
| `nativeObjects` | A JS descriptor object is passed to a native callback; the callback reads fields with `JSObjectGetProperty`, `JSValueToNumber`, `JSValueToStringCopy` and indexed access for arrays. | The per-field object access and conversion for the fields the callback reads. It includes property lookup, shape checks, string conversion and array traversal. | The real binding's validation, command recording, GPU resources and GPU time. It can overstate a packed binding or understate a binding that reads more fields. |
| `nativePacked` | The JS side packs the descriptor into a `Uint32Array`, `Float64Array` or `ArrayBuffer`; one native call reads the buffer. | The pack cost on the JS side plus the native read of contiguous data. It avoids per-property JavaScriptCore access. | The object-graph shape cost, strings not packed, and the real binding's work. It includes the packing cost, which the real TypeScript layer may not pay in the same form. |
| v1 numeric | One native call per GPU command with up to four numbers. | The per-command crossing and a small numeric conversion. | Descriptor objects, bind group entries, strings, arrays, data views and handles. It is the lower bound, not the binding. |
| Shared memory | A `SharedArrayBuffer` or a native-owned buffer is written by JavaScript and read by native code, with no per-command call. | The bulk write and read, once synchronization is included. | Per-command call overhead. It is a different architecture. JSC on iOS may not expose `SharedArrayBuffer` without specific configuration, so the mode may not be available. |
| Per-frame batched command buffer | The replay writes a command buffer into a typed array; one native call per frame submits it; native code decodes the commands. | The JS packing plus the native decode of a frame's commands. | Per-command crossing. It requires a different replay or a recording backend, because the current `WebGPUBackend.replay` calls methods one at a time. |

The three named modes isolate different costs:

- `nativeObjects` minus `nativePacked` estimates the object-property, string and array-access cost for the fields both modes read.
- `nativePacked` minus v1 estimates the packed-transfer cost against the per-command numeric call.
- v1 alone is a lower bound on the crossing. It is not the binding.

The modes must use the same workload, counters, warm-up, frame count and mode order or randomized order. Otherwise the comparison is confounded. The shared-memory and batched modes are architecture probes, not members of the same three-mode comparison; their totals include different work.

A real WebGPU binding also needs the field set the engine actually uses: formats, usages, sizes, entry counts, bind group entries with buffer, texture and sampler handles, render pass attachments, and strings such as entry points and labels. The proxy must read that set, not the smallest set that makes the benchmark run.

## 3. Failure modes that would make results misleading

- **Warm caches.** JavaScriptCore warms inline caches, property-lookup caches and native dispatch tables. The 30 warm-up frames may cover numeric calls but not polymorphic descriptor shapes. Compare cold and warm repeats, and report per-repeat figures.
- **Descriptor object reuse.** Reusing one descriptor object every frame keeps its shape monomorphic and lets the engine cache offsets. A real scene creates fresh descriptors, arrays and strings. Test both a reused object and fresh objects with varied shapes. Reuse makes `nativeObjects` look faster than the real path.
- **Garbage collection.** Descriptor objects, arrays, strings, typed arrays, wrappers and promises allocate. The synchronous frame loop does not drain read promises. Measure allocations and GC, report p95 and max, and use a read sink or drain between frames.
- **String conversion.** Entry points, formats, labels and shader code need UTF-8 conversion in the native callback. Short or interned strings understate the cost. Test string-heavy descriptors and the real field lengths.
- **Idempotent writes.** Writing the same bytes to the same buffer every frame can be cache-hot or deduplicated. The mock also copies nothing. Vary the data, the offsets and the handles, and measure the copy that a real binding performs.
- **Optional and polymorphic fields.** Descriptors with optional fields or arrays of different lengths change the property-access cost. Use the real shapes, not one fixed shape.
- **Specialised callbacks.** A callback that reads only the fields the benchmark needs is faster than a binding that validates every field. Read the real field set.
- **Mode order.** The current `runModes` runs JavaScript first and native second in one process. The native run is warm. Alternate the order across repeats or use separate processes; report paired deltas.
- **Median of medians.** The delta of two medians is an approximation. Pair the frames or report per-repeat deltas; the p95 may be dominated by GC.
- **Fixed handles and offsets.** Fixed ids and offsets let a native binding cache lookups. Vary them enough to exercise the lookup.
- **Shared-memory synchronization.** A shared-memory mode can be dominated by atomics and fencing rather than the binding. Measure the synchronization and state it.
- **Batched packing.** The packing cost can dominate the batch. The native decode may be optimised for the benchmark's op order. Report the packing, decode and total separately.
- **The stub is not the core.** A scene benchmark on an iOS JavaScriptCore stub measures the TypeScript scene and the stub, not the Rust core. Do not compare it with a native-core figure.
- **The v1 omissions carry over.** The two per-frame `mapAsync` calls, the read `getMappedRange` and `unmap`, and the setup and teardown calls are still outside the count unless the new proxy hooks them.

## Top findings

1. The iOS scene benchmark can measure the TypeScript scene and record work plus a JavaScript core stub. It cannot measure the native Rust core. The PR must label it as a TypeScript-plus-stub figure, not a core figure.
2. The scene boundary is `CoreMemory` and `CoreGlue` over a `WebAssembly.Memory`, with 16-byte command records and a moved-count protocol. A stub that does not implement that surface or the growth/move protocol changes the code path and the result.
3. The binding modes bound different costs: v1 is the crossing, `nativeObjects` is object-field access, `nativePacked` is the packed path, and the shared and batched modes are different architectures. No single mode is the full WebGPU binding.
4. Descriptor reuse, GC, string conversion and idempotent writes can reverse the ranking between modes. The benchmark needs reused and fresh shapes, allocation and GC reporting, string-heavy cases, and changing data.
5. The scene benchmark needs a stub ledger: which core methods are implemented, which are no-ops, and which frame phases are measured. Without that ledger, the result is not attributable.
