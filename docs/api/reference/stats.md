---
id: api/reference/stats
title: "Stats overlay and frame measurement: API reference"
generated: true
summary: "Every export of the Stats overlay and frame measurement API, from the engine's doc comments."
---

# Stats overlay and frame measurement: API reference

> [Stats overlay and frame measurement](../stats.md) explains these exports. The engine's doc comments make this page.

## `DrawingStart`

Source: [packages/engine/src/page/frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

Interface `DrawingStart`.

When the thread that draws reached each step of its start, in `FrameMetrics.load.drawingStart`: milliseconds from the start of page navigation, or null for a step that it has not reached or does not take.

| Member | Description |
| --- | --- |
| `requestMs: number \| null` | The page's message after the probe arrived. The thread then started the downloads of its renderers and shader files, and on WebGPU the request for its device. |
| `adapterMs: number \| null` | Its WebGPU adapter arrived. Null on WebGL2. |
| `deviceMs: number \| null` | Its WebGPU device arrived. Null on WebGL2. |
| `shadersMs: number \| null` | The shader file of its device arrived. |
| `initMs: number \| null` | The core and the thread's setup arrived from the page. |
| `rendererMs: number \| null` | Its first renderer was built, so its frame loop could start. |

## `FrameMetrics`

Source: [packages/engine/src/page/frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

Interface `FrameMetrics`, which extends `FrameSummary`.

What `engine.measure` returns: the per-frame figures, memory, load time and download size.

| Member | Description |
| --- | --- |
| `seconds: number` | Length of the measurement. |
| `memory: MemoryStats` | The engine's WebAssembly memory and the JavaScript heap. |
| `load: LoadFigures` | How long the engine took to start and to draw its first frame, in milliseconds. |
| `gpuLosses: number` | Times the browser took the GPU away since the engine started, and the engine carried on with a new device. `simulateGpuLoss` counts too. |
| `materials: MaterialTableStats` | The material table's places that materials use, and how many it has. |
| `textures: TextureMemoryStats \| null` | The GPU memory of textures, against the texture memory budget, or null when no frame ran during the measurement, as in a hidden tab. |
| `limits: LimitStats \| null` | What the scene takes of each cost that the quality preset limits, beside its limit, or null when no frame ran during the measurement. |
| `downloadBytes: { wasm: number \| null; }` | Bytes of the engine's WebAssembly file as the page downloaded it. |
| `lostRecords: number` | Frame records the page read too late; nonzero means some frames are missing from the figures. |
| `completionSignal: 'queue' \| 'fence'` | How the renderer learned that the GPU finished a frame: its queue (WebGPU) or a fence (WebGL2). |
| `refreshHz: number \| null` | The display's refresh rate in hertz, as the thread that draws measured it, or null before then. |
| `reportDelayMs: number \| null` | The report delay in ms, or null before the thread that draws measured it: the time from the submit of work that asks the GPU for nothing to the news that it finished. `gpuLatencyMs` holds it in each frame's figure. The quality governor and the watch for lasting headroom leave it out of the GPU delays that they judge. |
| `mainThread: MainThreadStats \| null` | The page's own thread during the measurement, where the browser reports it, or null. |
| `perSecond: SecondRates[]` | The frame rates of each whole second of the measurement, in order. A long measurement shows here when and for how long the rate fell, which the rates of the whole measurement hide. |
| `slow?: SlowFrame[]` | Frames whose interval broke the `slowMs` that the page asked for, each with its own GPU parts, or absent when the page asked for none. |

## `FrameStats`

Source: [packages/engine/src/debug/stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats.ts).

Interface `FrameStats`.

Figures of the running engine, as `debug.frameStats()` returns them and the stats overlay shows them. Each figure per frame is a mean over the frames of the last window: about half a second of presented frames. The figures change when a window ends, and stay the same while the engine presents no frames.

| Member | Description |
| --- | --- |
| `readonly frames: number` | Frames that the engine presented in the window, or 0 before the first window ended. |
| `readonly seconds: number` | The window's length in seconds. |
| `readonly presentedFps: number` | Frames per second that the engine presented. |
| `readonly completedFps: number` | Frames per second that the GPU finished. Below `presentedFps`, frames queue on the GPU, and the display shows fewer than the presented rate suggests. |
| `readonly updateErrors: number` | Frames of the window whose scene update did not run to its end: the sketch's own code, or a core call in a frame, threw. The frames still present, so the rates hide it; the stats overlay shows this figure as a warning line while it is nonzero. |
| `readonly cpuMs: number` | Mean CPU time per frame of the busiest thread, in milliseconds. |
| `readonly threads: readonly FrameStatsThread[]` | CPU time per frame of each engine thread. |
| `readonly gpuMs: number \| null` | Mean GPU time per frame, in milliseconds, from the GPU's timer queries on one frame in eleven: the latest pass end less the earliest pass begin. A tile GPU overlaps the passes, so a sum of their own times would count the overlap again. Null where the GPU path has no timer queries, and until the first timed frame comes back. The window that has no timed frame keeps the figure of the window before it. |
| `readonly gpuStepMs: number \| null` | The step between the GPU's timestamps, in milliseconds, when the browser rounds them, or null when they look exact. It is the greatest common divisor of the offsets that the timer reads back, not a constant of the device. The window that has no timed frame keeps the figure of the window before it. |
| `readonly gpuSteps: readonly FrameStatsStep[]` | The GPU time per frame of each step of the frame that the GPU timed: the engine's own passes, by their step, and a sketch's pass by its place. A step's mean is per frame where it ran. `copies` comes first, then the passes the engine times one by one, in the order that the window first timed each, then any `later passes`. Each figure is what its pass adds to the frame, where a tile GPU overlaps the passes. The engine times one frame in eleven and each pass of it one by one, up to sixty-four passes. The passes after them share one figure, named `later passes`, which no scope names. A pass that the GPU left untimed stays out. A pass whose added time was 0 in every frame stays out too. The steps hold no `between passes`, so they leave out the gaps between passes and the start mark's own time, which `gpuMs` includes. Empty on WebGL2, which times the whole frame alone. |
| `readonly drawCalls: number` | Mean draw calls per frame, over every pass. |
| `readonly triangles: number` | Mean triangles drawn per frame, over every pass: shadow maps and the depth prepass count as well as the passes that shade. Lines count none. Where the GPU culls on WebGPU, the count of their triangles comes back from the GPU on one frame in eleven, a few frames late. |
| `readonly objects: number` | Mean objects drawn per frame, over every pass: each draw counts its instances, so an object counts once in each pass that draws it, such as a shadow cascade, and each part of a mesh with several materials counts once. Where the GPU culls on WebGPU, the count of the objects that it culls comes back from the GPU on one frame in eleven, a few frames late. |
| `readonly uploadBytes: number` | Mean bytes uploaded to the GPU per frame. |
| `readonly tier: Tier` | The GPU path the engine draws with. |
| `readonly preset: QualityPreset` | The quality preset that the engine runs. |
| `readonly renderScale: number` | The render scale of the newest frame: the share of the canvas's width and height that the scene draws at, from 0 to 1. Dynamic resolution moves it during play. |
| `readonly wasmBytes: number` | The size of the engine's WebAssembly memory at the window's end, in bytes. |
| `readonly materials: number` | The places of the table of materials that materials hold at the window's end, as `engine.measure` gives them in `materials.used`: every live material, the engine's own among them, and each destroyed material that something still uses. |
| `readonly textureBytes: number` | The GPU bytes that every texture takes at the window's end, with the free layers of their texture arrays: `quality.textureMemory.bytes`. |
| `readonly textureBudgetBytes: number` | The GPU bytes that textures may take: the quality setting `textureMemoryMiB` in bytes, or `Infinity` for no limit. |
| `readonly droppedLevels: number` | The largest mip levels that the texture memory budget dropped, over every texture. |
| `readonly meshBytes: number` | The GPU bytes that every mesh takes at the window's end: the shared vertex and index buffers, which keep room to grow, and the texture of morph target deltas, as `geometry.memoryBytes`. |
| `readonly gpuTextureBytes: number` | The GPU bytes of every texture that the engine holds at the window's end: the scene's textures, the render targets with their multisampled copies, the depth and shadow maps, the post effects' targets and the environment's maps. Each counts its mip levels, layers and samples as the GPU stores them. 0 until the thread that draws first publishes it. |
| `readonly gpuBufferBytes: number` | The GPU bytes of every buffer that the engine holds at the window's end: vertices, indices, instance rows, uniforms, the culling and indirect draw buffers, upload staging and the readbacks of the GPU's timings. 0 until the thread that draws first publishes it. |
| `readonly meshLimitBytes: number` | The GPU bytes that meshes may take: the quality setting `geometryMemoryMiB` in bytes, or `Infinity` for no limit. |
| `readonly droppedMeshLevels: number` | The levels of detail that the geometry memory limit dropped, over every mesh. |
| `readonly shadowBytes: number` | The GPU bytes that the shadow maps take at the window's end: the sun's cascades, and the atlas of the spot lights, the point lights and the hero object. |
| `readonly shadowLimitBytes: number` | The GPU bytes that shadow maps may take: the quality setting `shadowMemoryMiB` in bytes, or `Infinity` for no limit. |
| `readonly pixels: number` | The pixels of the canvas's drawing buffer: its width times its height. |
| `readonly pixelLimit: number` | The most pixels that it may have: the quality setting `maxPixels`, or `Infinity`. |
| `readonly memoryAreas: readonly number[]` | The memory register's figures at the window's end: three numbers per area, in the order of `MEMORY_AREA_NAMES`, the bytes that each reserves, uses and has used at most. All zero in a production build, or where no page asked for a report. |

## `FrameStatsStep`

Source: [packages/engine/src/debug/stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats.ts).

Interface `FrameStatsStep`.

The GPU time per frame of one step of the frame, as the stats overlay shows it and `debug.frameStats` returns it.

| Member | Description |
| --- | --- |
| `readonly name: string` | The step's name: what the pass draws for, such as `shadow cascade 0` or `opaque`, or a sketch pass's own name. |
| `readonly ms: number` | The step's GPU time per frame in milliseconds, over the frames the GPU timed that recorded the step. A step that some frames leave out, such as a reflection that draws every other frame, reports the time of the frames that draw it. |

## `FrameStatsThread`

Source: [packages/engine/src/debug/stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats.ts).

Interface `FrameStatsThread`.

One thread's CPU time per frame, in `FrameStats.threads`.

| Member | Description |
| --- | --- |
| `readonly name: string` | The thread, named as `engine.measure` names it: `main`, `sketch-worker`, `render-worker`, `job-0` and so on. |
| `readonly busyMs: number` | Mean CPU time per frame on this thread, in milliseconds. |
| `readonly phases: Readonly<Record<PhaseName, number>>` | Mean CPU time per frame of each phase, in milliseconds: 0 for a phase that runs elsewhere. |

## `FrameSummary`

Source: [packages/engine/src/page/frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

Interface `FrameSummary`.

Per-frame figures of a measurement: CPU time by thread, GPU time, frame intervals, uploads and draw calls.

| Member | Description |
| --- | --- |
| `frames: number` | Frames that the sketch computed and the renderer drew within the measurement. |
| `updatedFps: number` | Frames per second whose scene update ran to its end. A frame whose sketch update threw still presents, so `presentedFps` hides it, and this figure falls to 0 when every update fails. |
| `updateErrors: number` | Frames of the measurement whose scene update did not run to its end. |
| `cpuMs: Percentiles` | CPU time per frame of the busiest thread, the time that limits the frame rate. |
| `cpuMsAllThreads: Percentiles` | CPU time per frame summed over every thread. |
| `threads: Record<string, ThreadStats>` | Per thread, by name: `main`, `sketch-worker`, `render-worker`, `job-0` and so on. |
| `gpuMs: Percentiles \| null` | GPU time per frame, where the device has timestamp queries: the latest pass end less the earliest pass begin. A tile GPU overlaps the passes, so a sum of their own times would count the overlap again. Where the browser cannot time the commands before the first pass, the span starts at the first pass. On WebGL2 it needs the timer queries of `EXT_disjoint_timer_query_webgl2`, which most desktop browsers offer and most phones do not, and covers the frame's commands as a whole. The engine times one frame in eleven, which keeps the cost of measuring small and takes in every turn of the far shadow cascades. |
| `gpuPassMs: GpuPassStats[] \| null` | The parts of the GPU time per frame, in the order the frame runs them: the copies before the first pass, where the browser times them, each pass that the browser times, and the time between passes in frames where it times every pass. A pass's figure is what it adds to the frame: its end less the latest end of the passes before it, where a tile GPU began it while they still ran. Each pass is named by what it draws for, such as `shadow cascade 1` or `final`, with its place among the passes of that role where the role has one. A pass that names no role, as a list built by hand may not, keeps its kind and its place among the passes of that kind, such as `render 1`. The engine times each pass of a frame alone, up to sixty-four passes; in a frame with more passes than that, the passes after them share one part named `later passes`, which is what they add to the frame. The copies, the passes, any `later passes` and `between passes` cover `gpuMs` when the browser timed every pass. `between passes` holds the gaps between passes and the start mark's own time. A pass that the GPU left untimed is left out. Null where `gpuMs` is. On WebGL2 the frame has no parts, so the list is empty. |
| `gpuStepMs: number \| null` | The step between GPU times when the browser rounds its timestamps, or null when they look exact. It is the greatest common divisor of the offsets that the timer reads back, not a constant of the device. Chrome rounds its timestamps to a privacy grid unless a timing run turns the rounding off. |
| `intervalMs: Percentiles` | Time between presented frames. |
| `presentedFps: number` | Frames per second that the renderer presented. |
| `completedFps: number \| null` | Frames per second that the GPU finished. Below `presentedFps`, frames queue on the GPU, and the display shows fewer than the presented rate suggests. Null when no completion arrived. |
| `gpuLatencyMs: Percentiles \| null` | Time from a frame's submit to the GPU finishing it. The engine lets at most two frames wait unfinished on the GPU, so when the GPU falls behind, the figure grows to about two completed frame intervals. With a WebGL2 fence, the engine sees completion at the first check that found the fence signaled: after each submit, in steps of a tenth of the time between submits up to six tenths, each after the report delay, or at the next frame callback, so the figure rounds up to one of them. The figure ends when the thread that draws sees the finish, so it also counts the report delay, `reportDelayMs`, and time that the thread spends blocked. In Safari, the copy of a worker's frame to the page blocks the worker until the GPU has finished the frame. |
| `uploadBytes: Percentiles` | Bytes uploaded to the GPU per frame. |
| `drawCalls: Percentiles` | Draw calls per frame. |
| `triangles: Percentiles` | Triangles that the frame's draws drew, over every pass. |
| `visibleEntries: Percentiles \| null` | Entries per frame in the list of visible objects on WebGL2, where the job workers cull. Each visible object or instance row is one entry. So is each visible group of 64 rows in a static batch that has stopped changing. The list uploads 4 bytes per entry in each frame that changes it. Null on WebGPU, where the GPU culls and the CPU never learns the count. |
| `occludedEntries: Percentiles \| null` | Entries per frame that occlusion culling hid inside the camera's view. On WebGL2, the objects, instance rows and groups of rows that software occlusion culling took out of the list of visible objects. On WebGPU, the objects and rows that GPU occlusion culling hid in the newest frame whose counts the GPU sent back, and 0 while its check keeps the passes off. Null where neither runs. |
| `rebuilds: number` | Frames whose structure change rebuilt the draw tables: objects created or destroyed, meshes or materials changed, or batches created or destroyed. Steady play has none; showing or hiding objects and changing a batch's active count do not rebuild. |
| `pipelines: number` | GPU pipelines built during the measurement. A build can stall the frame it happens in. The engine builds its pipelines in the first frame, after a change of quality preset, and after the browser replaces the GPU, so steady play builds none. |
| `gpuObjects: number` | GPU buffers, textures, texture views, samplers and bind groups that the engine made during the measurement. Steady play makes none. A new render scale makes some only in two cases. While a reflection pass draws, it makes the pass's texture, and the bind groups made again with it. Where the scale could not drop before, as on desktops by default, the change that lets it drop makes the objects that scale the picture up. |
| `skippedDraws: number` | Draw commands that frames skipped during the measurement because their pipeline was still building, so the objects they draw were missing from those frames. `scene.warmUp()` before new objects show, and `quality.setPreset()`, keep it at 0. |

## `GpuPassStats`

Source: [packages/engine/src/page/frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

Interface `GpuPassStats`.

GPU time per frame of one part of the frame, in `FrameSummary.gpuPassMs`.

| Member | Description |
| --- | --- |
| `name: string` | The part: `copies` for the copies before the frame's first pass, a pass by what it draws for and its place among the passes of that role, such as `shadow cascade 1`, `opaque` or `shadow hero`, or `between passes`. |
| `ms: Percentiles` | GPU time per frame of the part. |

## `LimitedCost`

Source: [packages/engine/src/page/frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

Interface `LimitedCost`.

One cost of the scene beside the limit that the quality preset sets, in `FrameMetrics.limits`.

| Member | Description |
| --- | --- |
| `used: number` | What the scene takes at the measurement's end. |
| `asked: number` | What the scene would take without the limit. It counts content alone, so it can be smaller than `used`, which also counts the room that the buffers of the meshes keep to grow, the free layers of texture arrays and GPU textures on their way out. The geometry figure counts the finer level of a model that a view asked for and that waits for room, and not the levels after it. |
| `limit: number` | The most that it may take, or `Infinity` for no limit. |
| `cut: boolean` | True where the scene draws with less than it asks for, to stay within the limit: textures without their largest mip levels, meshes without their finest levels of detail, a finer level of a model that waits for room, smaller shadow maps, or a canvas at a lower pixel ratio. |

## `LimitStats`

Source: [packages/engine/src/page/frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

Interface `LimitStats`.

The costs that the quality preset limits, each beside its limit, as `engine.measure` gives them. Low, Medium and High have one number for each cost, the same in every scene. `used` stays past `limit` only for content that cannot shrink, which a development build names in a warning. It can pass `limit` for some frames while content loads, until enough levels went.

| Member | Description |
| --- | --- |
| `textures: LimitedCost` | The textures, in GPU bytes, against the setting `textureMemoryMiB`. |
| `geometry: LimitedCost` | The meshes' vertices, indices and morph deltas, in GPU bytes, against the setting `geometryMemoryMiB`. |
| `shadows: LimitedCost` | The shadow maps with the kept maps of still casters, in GPU bytes, against the setting `shadowMemoryMiB`. |
| `pixels: LimitedCost` | The canvas's drawing buffer, in pixels, against the setting `maxPixels`. |

## `LoadFigures`

Source: [packages/engine/src/page/frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

Interface `LoadFigures`.

The start's times in `engine.measure`'s figures: how long the engine took to download and compile its core, to start, and to draw its first frame, in milliseconds.

| Member | Description |
| --- | --- |
| `engineStartMs: number` | Time createEngine took. |
| `probeMs: number` | Time from the start of createEngine until the probe of the GPU paths finished. |
| `coreMs: number` | Time from the start of createEngine until the core was downloaded and compiled. |
| `firstFrameMs: number \| null` | Time from the start of page navigation to the submit of the first drawn frame. |
| `firstFrameDoneMs: number \| null` | Time from the start of page navigation until the GPU finished the first frame. |
| `warmUpMs: number \| null` | Time the first frame's GPU pipelines took to build, from the first build's start until none was building, or null before the first frame. Browsers that cannot build WebGL2 programs in the background report about 0, and the first frame's draw waits instead. |
| `firstDrawMs: number \| null` | Time the thread that draws spent on the first frame's draw, or null before the first frame. Where a browser cannot build WebGL2 programs in the background, it holds their compiles. |
| `firstFramePipelines: number \| null` | GPU pipelines that the first frame built, or null before the first frame: every distinct pipeline that the engine built up to and including the first frame that drew, the frames that only uploaded included. The list of pipelines that the engine keeps for the next start holds these pipelines, up to 512. |
| `firstFrameSkippedDraws: number \| null` | Draws that the first frame skipped because their GPU pipelines were still building, or null before the first frame. Each skipped draw is an object missing from the picture. The engine holds the first frame until the pipelines that it draws with are built, so the figure is 0. |
| `drawingStart: DrawingStart` | When the thread that draws reached each step of its start, in milliseconds from the start of page navigation. Right after the probe, the page tells that thread which GPU path and device to start, so it asks for its device and its shader files while the core downloads. A step that the thread has not reached, or does not take, is null. |
| `firstFramePreset: string` | The quality preset in force when the first frame was drawn: the one the engine starts with. It can differ from the preset the page ends on, because the engine's own calibration may step down afterwards, and the frame's pipelines are the ones its own preset builds. |

## `MainThreadStats`

Source: [packages/engine/src/page/frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

Interface `MainThreadStats`.

The page's own thread during a measurement: tasks that kept it busy for 50 ms or more, and the delay before the page handled input.

| Member | Description |
| --- | --- |
| `longTasks: number` | Tasks of 50 ms or more on the page's thread. |
| `longestTaskMs: number` | The longest of them, or 0 when there were none. |
| `inputDelayMs: Percentiles \| null` | Time from each input event to the page starting to handle it, or null without input. |

## `MainThreadWindow`

Source: [packages/engine/src/debug/page-meters.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/page-meters.ts).

Class `MainThreadWindow`.

Import from `@null3d/engine/stats`.

Watches the page's own thread in windows, one after another: its long tasks and its longest input delay. They come from the browser's long task and event timing entries, where the browser reports them.

| Member | Description |
| --- | --- |
| `take(): StatsMainThread \| null` | The long tasks and the longest input delay since the last call, or since the watch began, and starts the next window. Null where the browser does not report long tasks. |
| `stop(): void` | Stops watching. |

## `MaterialTableStats`

Source: [packages/engine/src/page/frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

Interface `MaterialTableStats`.

The places of the material table in `engine.measure`'s figures, as the newest frame left them. The table has as many places on both GPU paths and on every device, and no option changes it.

| Member | Description |
| --- | --- |
| `used: number` | The places that materials hold: every live material, the engine's own among them. A destroyed material that an object, a batch, a mesh's level or the scene's override material still uses holds its place too. |
| `waiting: number` | The places of `used` that destroyed materials hold because something still uses them. Each comes back the moment the last user lets its material go, with no frame between. A place that comes free in `onLateUpdate` comes back when the engine has recorded that frame's draws. |
| `capacity: number` | The most places the table has: 1,024, the same as `engine.capabilities.maxMaterials`. A new material past it fails with E1501. |

## `MeasureOptions`

Source: [packages/engine/src/page/frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

Interface `MeasureOptions`.

What a measurement reports beyond its own figures, when the page asks for it.

| Member | Description |
| --- | --- |
| `slowMs?: number` | A frame interval in milliseconds. Every frame that breaks it comes back in `FrameMetrics.slow`, with its own GPU parts. |

## `measurePageMemory`

Source: [packages/engine/src/debug/page-meters.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/page-meters.ts).

```ts
function measurePageMemory(): Promise<MemoryMeasurement> | undefined
```

Import from `@null3d/engine/stats`.

One measurement of the memory of the whole page and its workers, as the browser gives it: the page's request in flight, or a new one. Like the samples, it lets every engine's job workers run the measurement. Undefined where the browser offers no measurement, or after the page stopped asking because the browser left its first request unanswered.

## `MemoryMeasurement`

Source: [packages/engine/src/debug/page-meters.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/page-meters.ts).

Interface `MemoryMeasurement`.

Import from `@null3d/engine/stats`.

What the browser's measurement of the page's memory, `performance.measureUserAgentSpecificMemory`, resolves with: the bytes of the whole page, and the bytes of each part, with the scope and the script address of the thread that the part belongs to.

| Member | Description |
| --- | --- |
| `bytes: number` | The memory of the whole page and its workers, in bytes. |
| `breakdown: { bytes: number; attribution: { url?: string; scope?: string; }[]; types?: string[]; }[]` | Each part of the memory in bytes, with the threads that it belongs to, and its kinds, such as `JavaScript` or `DOM`, where the browser names them. |

## `MemoryStats`

Source: [packages/engine/src/page/frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

Interface `MemoryStats`.

Memory figures of a measurement.

| Member | Description |
| --- | --- |
| `wasmBytes: number \| null` | Size of the engine's WebAssembly memory at the end of the measurement. |
| `jsHeap: { bytes: number; byScope: Record<string, number>; } \| null` | JavaScript heap by global scope: the page and its workers when a measurement of them finished during the run, otherwise the page alone where the browser reports that. Chrome adds shared memory, such as the engine's own, to the figure of each worker that holds it, so worker figures overlap and can far exceed the worker's own heap. |
| `jsHeapSamples: { atSeconds: number; bytes: number; }[]` | Measurements of the page and its workers that finished during the run, for long runs. |
| `jsHeapNote: string \| null` | Why the heap figures cover only the page, or null when they also cover the workers that run JavaScript each frame. |

## `pageHeapBytes`

Source: [packages/engine/src/debug/page-meters.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/page-meters.ts).

```ts
function pageHeapBytes(): number | null
```

Import from `@null3d/engine/stats`.

The JavaScript heap of the page's own thread in bytes, from `performance.memory`, or null where the browser does not have it.

## `PageMemory`

Source: [packages/engine/src/debug/page-meters.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/page-meters.ts).

Interface `PageMemory`.

Import from `@null3d/engine/stats`.

The memory of the whole page and its workers, from the browser's own measurement, in `StatsMemory.page`.

| Member | Description |
| --- | --- |
| `readonly bytes: number \| null` | The page's memory in bytes, with a memory that several threads share counted once, or null until the first measurement ends. |
| `readonly browserBytes: number \| null` | The browser's own figure in bytes, which counts a shared memory once for each thread that holds it, or null until the first measurement ends. |

## `PageMemorySampler`

Source: [packages/engine/src/debug/page-meters.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/page-meters.ts).

Class `PageMemorySampler`.

Import from `@null3d/engine/stats`.

Samples the memory of the whole page and its workers, one measurement after another with a gap of a few seconds, where the browser offers the measurement. `page` holds the newest figures. At most one measurement is in flight on the page. When the browser leaves the first one unanswered for two minutes, the page asks no more, and `page` is null until an answer comes after all.

| Member | Description |
| --- | --- |
| `last: MemoryMeasurement \| undefined` | The newest measurement as the browser gave it, or undefined before the first. |
| `failure: string \| null` | Why the browser refused a measurement, or null. |
| `readonly page: PageMemory \| null` | The newest figures, or null where the browser offers no measurement, refused it, or left the first one unanswered for two minutes. |
| `start(): void` | Starts the samples. It does nothing where the browser offers no measurement. |
| `stop(): void` | Stops the samples. A measurement under way still ends, and its figures still count. |

## `SecondRates`

Source: [packages/engine/src/page/frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

Interface `SecondRates`.

The frame rates of one second of a measurement, in `FrameMetrics.perSecond`.

| Member | Description |
| --- | --- |
| `presentedFps: number` | Frames that the renderer presented in the second. |
| `completedFps: number \| null` | Frames that the GPU finished in the second, or null when no completion arrived at all. |

## `SlowFrame`

Source: [packages/engine/src/page/frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

Interface `SlowFrame`.

A frame whose interval broke a threshold, with the frame's own GPU parts rather than an average over frames. A page that hunts one long frame reads these.

| Member | Description |
| --- | --- |
| `frame: number` | The frame's index among the frames that the renderer drew. |
| `atMs: number` | Milliseconds from the start of the measurement to the frame's presentation. |
| `intervalMs: number` | The interval that broke the threshold: from the presentation before it to this one. |
| `beforeMs: number \| null` | The interval of the frame before, or null where the measurement holds none. |
| `afterMs: number \| null` | The interval of the frame after, or null where the measurement holds none. |
| `first: boolean` | Whether this is the first frame of the measurement. |
| `gpuMs: number \| null` | The GPU's time for the frame, or null where the timer did not time it. |
| `parts: { name: string; ms: number; }[] \| null` | The frame's own GPU parts, named as `gpuPassMs` names them, or null where it went untimed. |
| `threads: SlowFrameThread[]` | The CPU time of each engine thread in the frame, and the phases that it spent the time in. |

## `SlowFrameThread`

Source: [packages/engine/src/page/frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

Interface `SlowFrameThread`.

One engine thread's CPU time in a slow frame, and the phases that it spent the time in.

| Member | Description |
| --- | --- |
| `name: string` | The thread's name, as `FrameSummary.threads` names it. |
| `busyMs: number` | The thread's busy time in the frame. |
| `phases: { name: PhaseName; ms: number; }[]` | The phases that took time, in the order the engine's phases run. |

## `StatsCorner`

Source: [packages/engine/src/debug/stats-options.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats-options.ts).

```ts
type StatsCorner = 'top-right' | 'bottom-right';
```

The corner of the canvas that the stats overlay's header button sits in. At the top right the card opens under the button, and at the bottom right it opens above it.

## `StatsFigures`

Source: [packages/engine/src/debug/stats-text.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats-text.ts).

Interface `StatsFigures`.

Import from `@null3d/engine/stats`.

The figures that the stats overlay shows, in the form that `statsText` lays out. Means per frame are over the last window of frames, about half a second.

| Member | Description |
| --- | --- |
| `readonly heading: string` | The first line, such as the GPU path, the quality preset and the render scale. |
| `readonly frames: number` | Frames in the window, or 0 before the first window ended. |
| `readonly presentedFps: number` | Frames per second that reached the screen. |
| `readonly completedFps: number \| null` | Frames per second that the GPU finished, or null where the page does not know it. |
| `readonly updateErrors?: number` | Frames of the window whose scene update threw, where the page knows it. The frames still present, so a nonzero figure is shown as a warning line. |
| `readonly cpuMs: number` | Mean CPU time per frame of the busiest thread, in milliseconds. |
| `readonly threads: readonly StatsThread[]` | CPU time per frame of each thread. |
| `readonly gpuMs: number \| null` | Mean GPU time per frame, in milliseconds, or null where the GPU path cannot time frames. |
| `readonly gpuSteps?: readonly StatsGpuStep[]` | The GPU time per frame of each step of the frame that the GPU timed, in its order. A page that times no pass leaves it out. |
| `readonly drawCalls: number` | Mean draw calls per frame. |
| `readonly uploadBytes: number \| null` | Mean bytes uploaded to the GPU per frame, or null where the page does not know it. |
| `readonly triangles: number \| null` | Mean triangles drawn per frame, over every pass, or null where the page does not know it. |
| `readonly objects: number \| null` | Mean objects drawn per frame, over every pass, or null where the page does not know it. |
| `readonly memory: StatsMemory` | The memory figures. |
| `readonly memoryAreas?: readonly StatsMemoryArea[]` | The memory register's areas: the bytes that each engine table and allocator reserves, uses and has used at most. A page that shows no development figures leaves it out. |
| `readonly limits?: readonly StatsLimit[]` | The costs that the quality preset limits, each beside its limit. A page that knows none leaves it out. |
| `readonly mainThread: StatsMainThread \| null` | The page's own thread, or null where the browser does not report long tasks. |
| `readonly features?: readonly FeatureStats[]` | The add-on features' figures, each with the feature's GPU time, its settings, its budget and its memory. A page with no add-on feature leaves it out. |

## `StatsFrameMode`

Source: [packages/engine/src/debug/stats-panel.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats-panel.ts).

```ts
type StatsFrameMode = 'pipelined' | 'low' | 'single' | 'one-thread';
```

Import from `@null3d/engine/stats`.

How the threads of a renderer share each frame's work, which a symbol before the target explains: `'pipelined'` and `'low'` are null3D's latency modes, `'single'` is null3D's single-thread build, and `'one-thread'` is a renderer that prepares and draws each frame on one thread.

## `StatsGpuStep`

Source: [packages/engine/src/debug/stats-text.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats-text.ts).

Interface `StatsGpuStep`.

Import from `@null3d/engine/stats`.

One step of the frame's GPU work, in `StatsFigures.gpuSteps`.

| Member | Description |
| --- | --- |
| `readonly name: string` | The step's name, such as `shadows`, `bloom 2` or a sketch pass's own name. |
| `readonly ms: number` | The step's GPU time per frame in milliseconds. |

## `StatsLimit`

Source: [packages/engine/src/debug/stats-text.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats-text.ts).

Interface `StatsLimit`.

Import from `@null3d/engine/stats`.

One cost of the scene beside the limit that the quality preset sets, in `StatsFigures.limits`.

| Member | Description |
| --- | --- |
| `readonly name: string` | The cost's name, such as `textures`. |
| `readonly used: number` | What the scene takes now: bytes, or pixels where `unit` says so. |
| `readonly limit: number` | The most that it may take, or `Infinity` for no limit. |
| `readonly unit: 'bytes' \| 'pixels'` | What the two figures count. |

## `StatsMainThread`

Source: [packages/engine/src/debug/stats-text.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats-text.ts).

Interface `StatsMainThread`.

Import from `@null3d/engine/stats`.

The page's own thread over the last few seconds, in `StatsFigures.mainThread`.

| Member | Description |
| --- | --- |
| `readonly seconds: number` | The seconds that the figures cover. |
| `readonly longTasks: number` | Tasks of 50 ms or more on the page's thread. |
| `readonly longestTaskMs: number` | The longest of them in milliseconds, or 0 when there were none. |
| `readonly inputDelayMs: number \| null` | The longest time from an input event to the page starting to handle it, in milliseconds, or null when no input came. |

## `StatsMemory`

Source: [packages/engine/src/debug/stats-text.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats-text.ts).

Interface `StatsMemory`.

Import from `@null3d/engine/stats`.

Memory figures in bytes, in `StatsFigures.memory`. Each is null where the page cannot know it, and the overlay then shows `n/a`.

| Member | Description |
| --- | --- |
| `readonly wasmBytes: number \| null` | The size of the engine's WebAssembly memory, which every engine thread shares. |
| `readonly gpuTextureBytes: number \| null` | The GPU bytes of every texture and render target. |
| `readonly gpuBufferBytes: number \| null` | The GPU bytes of every buffer: vertices, indices, instances, uniforms and the like. |
| `readonly jsHeapBytes: number \| null` | The JavaScript heap of the page's own thread, where the browser has `performance.memory`. |
| `readonly page: PageMemory \| null` | The memory of the whole page and its workers, from the browser's own measurement, where the browser has `performance.measureUserAgentSpecificMemory`, on a cross-origin isolated page. |

## `StatsMemoryArea`

Source: [packages/engine/src/debug/stats-text.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats-text.ts).

Interface `StatsMemoryArea`.

Import from `@null3d/engine/stats`.

One area of the memory register, in `StatsFigures.memoryAreas`.

| Member | Description |
| --- | --- |
| `readonly name: string` | The area's name, such as `scene` or `upload arenas`. |
| `readonly reservedBytes: number` | The bytes that the area's tables reserve. |
| `readonly usedBytes: number` | The bytes of them that hold values. |
| `readonly peakBytes: number` | The most bytes that the area has used since the engine started. |

## `StatsOverlayOptions`

Source: [packages/engine/src/debug/stats-options.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats-options.ts).

Interface `StatsOverlayOptions`.

Options for the stats overlay, which `debug.stats`, `engine.stats` and the `stats` option of `createEngine` take in place of `true`. A field that a call leaves out keeps its last value.

| Member | Description |
| --- | --- |
| `collapsed?: boolean` | True shows only the overlay's header, a button with the frame rate. A click or the Enter or Space key on it shows and hides the other figures. The default is false: every figure shows. |
| `corner?: StatsCorner` | The corner of the canvas that the header button sits in. The default is `'top-right'`. At `'bottom-right'` the button sits at the bottom of the part of the canvas on screen, clear of a phone's home bar, and the card opens above it. |

## `StatsPanel`

Source: [packages/engine/src/debug/stats-panel.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats-panel.ts).

Class `StatsPanel`.

Import from `@null3d/engine/stats`.

The stats overlay's header and card over the top-right or bottom-right corner of a canvas, in the overlay's own look. The engine's overlay is one; a page that draws with another engine makes its own and fills it with its figures, so both show the same figures in the same place and look. The header's button opens and closes the card. Collapsed, the panel formats nothing but the frame rate.

| Member | Description |
| --- | --- |
| `readonly collapsed: boolean` | True while only the header shows. |
| `setCollapsed(collapsed: boolean): void` | Opens or closes the card, and tells `onToggle` when that changes. |
| `setCorner(corner: StatsCorner): void` | Moves the panel to another corner of the canvas. |
| `showRate(frames: number, fps: number, refreshHz: number, maxTargetFps = CHECK_MAX_FPS): void` | Shows the frame rate in the header: `frames` is 0 before the first window of frames ended. The rate is judged against null3D's target for the display's refresh rate, at most `maxTargetFps`. |
| `update(figures: StatsFigures, frame: StatsPanelFrame): void` | Shows a set of figures in the card. It does nothing while the panel is collapsed. |
| `follow(): void` | Keeps the panel on its corner of the canvas and the card's height within the screen, and hides the panel while the canvas is off the page. Call it a few times a second, as the figures come. |
| `remove(): void` | Takes the panel off the page. |

## `StatsPanelFrame`

Source: [packages/engine/src/debug/stats-panel.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats-panel.ts).

Interface `StatsPanelFrame`.

Import from `@null3d/engine/stats`.

How a panel judges and lays out one set of figures, in `StatsPanel.update`.

| Member | Description |
| --- | --- |
| `readonly refreshHz: number` | The display's refresh rate in hertz, or 0 before it is measured. The panel judges the figures against null3D's target: this rate, at most `maxTargetFps`. |
| `readonly maxTargetFps?: number` | The highest target frame rate, as null3D's `targetFps` setting and a frame rate cap allow. The default is null3D's own highest target without a setting. |
| `readonly gpuTimer: boolean` | True where the GPU path can time the GPU's work. The GPU bar otherwise says "not measured". |
| `readonly mode: StatsFrameMode` | How the threads share each frame's work. |
| `readonly bothSteps?: string` | The thread, by its name in `StatsFigures.threads`, that prepares and then draws each frame, where one thread does both. Its bar holds your code, the renderer's work and the drawing. |

## `StatsPanelOptions`

Source: [packages/engine/src/debug/stats-panel.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats-panel.ts).

Interface `StatsPanelOptions`.

Import from `@null3d/engine/stats`.

Options of a `StatsPanel`.

| Member | Description |
| --- | --- |
| `collapsed?: boolean` | True starts the panel with only its header, a button with the frame rate. The default is false. |
| `corner?: StatsCorner` | The corner of the canvas that the header button sits in. The default is `'top-right'`. At `'bottom-right'` the button sits at the bottom of the part of the canvas on screen, clear of a phone's home bar, and the card opens above it. |
| `onToggle?: (collapsed: boolean) => void` | Called when the panel opens or closes, with true for closed. A page samples its costly figures only while the panel is open. |

## `statsText`

Source: [packages/engine/src/debug/stats-text.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats-text.ts).

```ts
function statsText(figures: StatsFigures): string
```

Import from `@null3d/engine/stats`.

The stats overlay's text for a set of figures: one figure group per line, in a fixed order. A figure that the page cannot know shows as `n/a`.

## `StatsThread`

Source: [packages/engine/src/debug/stats-text.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats-text.ts).

Interface `StatsThread`.

Import from `@null3d/engine/stats`.

One thread's CPU time per frame, in `StatsFigures.threads`.

| Member | Description |
| --- | --- |
| `readonly name: string` | The thread's name. Threads named `job-0`, `job-1` and so on show as one line, with the busiest of them. |
| `readonly busyMs: number` | Mean CPU time per frame on this thread, in milliseconds. |
| `readonly phases?: Readonly<Record<string, number>>` | Mean CPU time per frame of each step of the frame on this thread, in milliseconds. |

## `TextureMemoryStats`

Source: [packages/engine/src/page/frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

Interface `TextureMemoryStats`.

The GPU memory of textures in `engine.measure`'s figures, in bytes, as the newest frame of the measurement left it. The texture memory budget compares `residentBytes` with `budgetBytes`.

| Member | Description |
| --- | --- |
| `usedBytes: number` | The bytes of the textures that the scene holds, with every mip level that the GPU holds. They are images, data, files, light maps, environment maps and grading tables. A texture whose largest levels the budget dropped counts at its smaller size, and at both sizes while it loads levels again. A texture counts once a frame gives it room on the GPU, which can be before its texels upload. |
| `residentBytes: number` | `usedBytes` with the free layers of the texture arrays, which wait for more textures of their size, and the old GPU texture of an array that grew or shrank, until the next frame frees it. The texture memory budget counts this figure, and `quality.textureMemory.bytes` gives it too. |
| `budgetBytes: number` | The bytes that textures may take: the quality setting `textureMemoryMiB` in bytes, or `Infinity` for no limit. |
| `kinds: { maps: number; environment: number; volumes: number; }` | `usedBytes` split by the kind of GPU texture: 2D maps, which images, data, files and light maps make; cube textures, which environment maps and cube backgrounds make; and 3D textures, which grading tables make. A map's material slot is not known, because one texture can fill several slots, so no split by slot exists. |
| `gpuBytes: number \| null` | Every texture that the thread that draws holds on the GPU: the textures above, and the render targets, shadow maps and textures of render passes, which no budget counts. It also counts the engine's short-lived textures, and on WebGL2 the spare texture through which the GPU makes mip levels, which stays after the textures that used it go. The browser makes the canvas's own drawing buffer, so this figure leaves it out. It is null when the thread that draws drew no frame during the measurement, which a short one on a slow GPU can see. |

## `ThreadStats`

Source: [packages/engine/src/page/frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

Interface `ThreadStats`.

One thread's CPU time per frame, in `FrameSummary.threads`.

| Member | Description |
| --- | --- |
| `busyMs: Percentiles` | CPU time per frame on this thread. |
| `phases: Partial<Record<PhaseName, Percentiles>>` | CPU time per frame of each phase that ran on this thread. |
