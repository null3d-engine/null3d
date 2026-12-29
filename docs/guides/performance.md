---
id: guides/performance
title: Performance guide
summary: "Measuring; the frame budget on computers, phones and tablets; common causes of slow frames and their fixes."
---

# Performance guide

null3D is built to be faster than three.js. It beats three.js in five of its six comparison scenes, S1, S1-static, S2, S3, S4 and S5 ([the one it loses](#moving-objects-cost-uploads)).

It keeps its own work per frame small, so your sketch code usually decides how long a frame takes. This guide shows where frame time goes, how to write per-frame code that stays fast, and how to measure. The figures come from the engine's benchmark scenes, which the engine's repository runs with `bun run bench:run`.

This guide covers the frames. [A fast start](start-time.md) covers the wait before the first frame: the host, the downloads and the setup.

## Measure first

Measure before you change anything, so you know which cost matters. Call `engine.measure(5)` for figures over a window, or run `bunx @null3d/cli bench frames` to measure a production build with no test code. Measure in every rendering mode and preset, over the whole camera path, with repeats: [Testing your sketch](testing.md#check-every-rendering-mode) says how. [Measure](#measure) below explains the frame rates and the GPU time, and links the rest.

The figures here name the path and preset that each one measured. On a page that fell back to WebGL2 they mean nothing: that path runs different code. [Testing your sketch](testing.md#the-browser-and-the-gpu-path) says how a test browser draws WebGPU on the real GPU.

## An optimization pass

Work through these checks when a scene is slow to start or slow to draw. Take them in order, change one thing, and measure again. Many of them change how the content is made or set up, and not the code.

Run the pass on a development build first, because its console names faults that a production build does not. Take the figures from a production build, on the slowest phone that you support.

### The load

| Check | What shows it | What to change |
| --- | --- | --- |
| The page starts the engine late | The time from navigation to `createEngine` | Start it from a script in the server's HTML, before the framework runs ([Start before hydration](existing-websites.md#start-before-hydration)) |
| Files are large or arrive one after another | `bunx @null3d/cli bench start`, and the network panel | Compress every file, add the build's `head` files, and optimize models and textures ([A fast start](start-time.md), [The asset pipeline](assets-pipeline.md)) |
| The first view waits for content that it does not show | The files that load before `engine.firstFrame` | Move far models and large maps to a later stage ([A later loading stage](loading-screens.md#a-later-loading-stage)) |
| The first frame needs many pipelines | `load.firstFramePipelines`, and the console's warning for a long wait | Use fewer materials with their own WGSL and fewer sets of options, with the same techniques ([Fewer shader programs](start-time.md#fewer-shader-programs-a-faster-start)) |
| One shader is built many times | The console's warning, which counts the vertex layouts, features and passes | Give the meshes one set of attributes and the materials one set of options ([One shader, many builds](start-time.md#one-shader-many-builds)) |
| Shaders hold lighting that the scene never uses | No point, spot or area lights, probes or screen-space reflections in the scene, which a development build lists once the scene settles when `leaveOut` is given, even empty | Name them in `leaveOut` ([Leave out lighting](start-time.md#leave-out-lighting-that-the-scene-never-uses)) |

### The frames

| Check | What shows it | What to change |
| --- | --- | --- |
| Which side is slow | The CPU time of each thread and `gpuMs`, in `engine.measure(5)` | Take the rows below for that side first |
| The sketch's own code | A high `update` step, or spikes in it | Loop over typed arrays and allocate nothing ([Per-frame code](#write-per-frame-code-that-allocates-nothing)) |
| The scene changes its structure in play | `rebuilds` or `pipelines` above zero | Create during setup, then show, hide and pool ([Objects during play](#objects-during-play)) |
| Still things are dynamic | `uploadBytes` in a scene that holds still | Make objects and batches static, and mark the rows that change ([Moving objects cost uploads](#moving-objects-cost-uploads)) |
| Too many draws | `drawCalls` | Repeat meshes as instances, share materials, and merge small static meshes ([Batching](#what-does-the-engine-batch-by-itself)) |
| Too much geometry | `triangles`, against the size of the objects on the screen | Give file meshes levels of detail, and simplify what never fills the view ([Levels of detail](../concepts/lod.md)) |
| Too many layers of pixels | GPU time that falls with a smaller canvas | Cut out leaves with `alphaMode: 'mask'` instead of blending, keep large see-through surfaces few, and cap the pixel ratio ([See-through objects](#see-through-objects)) |
| Lights and shadows | GPU time that falls with shadows off | Fewer lights that cast shadows, and shorter light ranges ([Point and spot lights](#point-and-spot-lights), [Shadows](#shadows)) |
| Post effects | GPU time that falls with each effect off | Keep the effects on, and let the [quality presets](../concepts/quality-presets.md) and the governor lower or turn them off ([Post effects](#post-effects-and-scene-passes)) |
| Memory | The peak, against the device's limit | Smaller compressed textures, indexed meshes, and rays that test only the `layers` they need ([Memory peak](#memory-peak), [Raycasts](../api/raycast.md)) |

A check that changes the picture needs a look at the picture too. Compare the views before and after, and keep the change only when the scene still looks right.

### Find what a slow view costs

When the GPU is the slow side, a few effects often make most of the cost. They differ from scene to scene, and an effect that looks costly can cost almost nothing. So measure each one before you change it:

1. Hold the camera still on one slow view. Turn the governor off with `quality.set({ governor: false })`, so every reading draws the same settings.
2. Take a first reading with `engine.measure(5)`.
3. Change one setting, read again, and put the setting back. Do this for each effect in the view.
4. Repeat the first reading at the end. If it moved, something else changed during the run, so discard the readings and start again.
5. Read the effects below again with the camera moving and turning, along the same path in each reading. On a phone or a tablet, turn the governor on again after the last reading.

A held view can hide what the same view costs in motion, or cost more than it:

- Clouds that hold still stop their march after about a second, and drifting clouds march a part of their pixels in each frame. A camera that turns marches every pixel ([Clouds](../api/environment.md#environments-cube-maps-and-the-sky)).
- A view where nothing changes can stop drawing, so a reading finds few frames or none ([Still-camera accumulation](../concepts/post-processing.md#still-camera-accumulation)).
- Where nothing moves, the sun's far shadow maps draw in every frame. In motion they can draw less often.
- Water can draw its mirror in some frames only while the camera holds still, as its `reflectionEvery` option says.

Add `?still-camera=off` to the page's address for readings of a held view. The view then draws every frame, and the far shadow maps keep the rate of a moving view. The switch does not keep the clouds or the water's mirror at their full cost, so read those with the camera moving and turning.

Compare two figures of each reading, because each one can mislead:

- `intervalMs` is the time between frames. A display shows a frame only at its own refresh steps, so a small saving may not show here.
- The sum of the times in `gpuPassMs` is the GPU's work, pass by pass. Passes that overlap count twice in the sum, and a pass that draws in some frames only moves it.

The engine times seven passes of a frame one by one, and the passes after them share the part `later passes`. So in a scene with many passes, compare the sums of the two readings, not single parts. Only one frame in eleven is timed, so measure a slow scene for longer. WebGL2 gives no times for each pass, and a device without timer queries gives none at all ([GPU time](../api/stats.md#gpu-time)).

Do not lower the resolution in place of this search. Half the resolution alone may not reach the frame rate.

### What to look at first

These parts of a picture often cost the most GPU time. Before you turn an effect off, check whether a lower setting saves enough, and compare the pictures. [Quality preset tables](../concepts/quality-preset-tables.md#settings-of-each-preset) gives each preset's values.

| Look at | What controls its cost |
| --- | --- |
| Soft shadow edges, from a sun with an `angularSize` | `softShadowSamples`, the samples that blend each edge ([Soft edges](../concepts/shadows.md#soft-edges-that-follow-the-distance)) |
| The sun's shadow maps | The number of cascades, their size and how often the far ones draw ([Shadows](#shadows)) |
| Volumetric clouds | `cloudSteps`, the steps of each ray through the clouds. 0 draws a flat layer instead |
| A planar mirror, such as water | The mirror's size: `reflectionScale`, as a quality setting or as the water's own option, which wins over the setting. The mirror draws the scene a second time, with its lights, shadows and sky, so its size is a strong control. The water's `layers` leave out what the mirror need not show ([Water](../api/water.md)) |
| Layers of cut-out plants | Fewer or smaller plants in view. No quality setting thins the layers near the camera. `cardThinning` saves triangles, not layers: the leaf cards that stay grow to keep the cover ([Leaf cards](../concepts/lod.md#leaf-cards)) |
| Anti-aliasing over dense plants | The `antialias` option of `createEngine`. `'msaa'` draws 4 samples in each pixel. `'fxaa'` draws one, and breaks lines thinner than a pixel ([Anti-aliasing](../concepts/quality-presets.md#anti-aliasing)) |

## Measure

For a quick look while the scene runs, add `?stats` to the page's address, or call `debug.stats(true)` in the sketch ([overlay.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/overlay.ts)). The overlay's header shows the frame rate. Its card shows each thread's CPU time and the GPU's time against the engine's target frame rate, with your code apart from the engine's work. It also shows memory, draw calls, triangles and objects drawn, and what holds the frame rate back ([Stats overlay and frame measurement](../api/stats.md#stats-overlay-and-frame-figures)).

While the card is open, the engine times one frame in eleven on the GPU, which costs a little GPU time. For figures that you compare between changes, measure.

`engine.measure(seconds)` on the page records every frame for that many seconds and returns these figures ([metrics.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/metrics.ts)). The [FrameSummary reference](../api/reference/stats.md#framesummary) gives each frame's figures, such as the CPU and GPU times, the presented and completed rates, the rebuilds and the pipelines built. The [FrameMetrics reference](../api/reference/stats.md#framemetrics) adds the measurement's own: its length, memory, the material table's places, the start's `load` figures and the slow frames. The start's own figures are in [Measure a start](start-time.md#measure-a-start).

The sketch worker's steps are `update`, `commands`, `transforms`, `batches`, `cull` and `record`, and the render worker's is `replay`. A thread's time less its `update` step is the engine's own work on that thread.

`engine.measure(seconds, { slowMs: 50 })` reports each frame that breaks the ceiling, with the frame's own figures rather than an average over many frames. Each slow frame gives the pass that stalled rather than the passes of a nearby sampled frame: add `?gpu-samples=every` to the page's address, and the engine times every drawn frame instead of one in eleven. The timing costs the draw, so a rate taken with it is not the device's rate.

<details>
<summary>Technical details: why the window's first frame is the scene's</summary>

The measuring code itself loads before the window opens, so the window's first frame is the scene's own and not the engine's bookkeeping.

</details>

To measure your page with no code, run `bunx @null3d/cli bench frames` in your project's folder. It builds the project for production and opens the page in a headless browser with the `?bench` switch. That switch publishes the running engine as `window.__null3dEngine`. Then `bench` takes 5 fresh runs of 30 seconds, each after 5 seconds of warm-up.

It prints the median and the spread of the figures that `engine.measure` returns ([The `null3d` command](../cli/null3d.md#bench-frames)).

Chrome adds shared memory, such as the engine's own, to each worker's heap figure. A render worker whose own heap is 1.4 MB can show as 52 MB. The `jsHeapNote` field says when the figures cover only the page.

<details>
<summary>Technical details: how Chrome measures the heap</summary>

Chrome measures the heap of the page and its workers only when every worker answers, or after a minute. While a measurement runs, the engine's idle job workers stop waiting in the job loop and answer it between frame jobs, so a sample takes about a second.

</details>

### The presented rate, the completed rate and GPU time

Three figures show whether the GPU keeps up:

- `presentedFps` counts the frames that the renderer presented. A frame callback keeps firing at the display rate while the GPU falls behind. So this count alone can look healthy while the screen shows fewer frames.
- `completedFps` counts the frames that the GPU finished. The engine tracks every frame.
- `gpuMs` is the GPU's working time within a frame, where the device has timestamp queries. It is not the time from submit to screen. The engine measures it on one frame in eleven. Timing every frame would cost the drawing thread about as much as drawing a small scene. Eleven is a prime above the longest far cascade interval, so the timed frames take in every turn of the far cascades.

The lower of the two rates is the rate that users see. The engine lets at most two frames wait unfinished on the GPU. So when the GPU falls behind, the presented rate falls to the completed rate, and `gpuLatencyMs` stays near two completed frame intervals. A rate below `refreshHz` with `gpuLatencyMs` near two frame intervals means that the GPU limits the frame rate.

On a device without GPU timers, such as most phones on WebGL2, `completedFps` and `gpuLatencyMs` are the GPU's only signal.

Firefox reports finished WebGPU frames to the engine about a frame late. There the limit holds back frames that the GPU has already finished, which costs frame rate when the GPU is busy.

<details>
<summary>Technical details: Firefox's WebGPU frame rate</summary>

In a GPU-bound test on a Mac, Firefox's WebGPU path drew 15% fewer frames at a load that used 60% of the GPU. Under heavier load it drew far fewer. Firefox's WebGL2 path lost none.

</details>

The engine checks a WebGL2 fence at each frame callback and, after each submit, every tenth of the time between submits up to six tenths of it, after the report delay, so there `gpuLatencyMs` rounds up to the first check that found the frame finished. `gpuLatencyMs` holds the report delay on every GPU path: the time that the news of a finish takes, which `reportDelayMs` gives. The engine measures it before its first frame with work that asks the GPU for nothing. In Safari, a worker that draws with WebGPU waits for the GPU at the end of each frame, so there `gpuLatencyMs` stays near one frame interval. Some GPUs, such as Apple's, work on two frames at once, so a frame's `gpuMs` can be longer than the time between completed frames.

## Measure fairly

- Measure a production build, as your users get it. Development builds check each call's arguments. In each frame they also check every static object, and a share of the rows of static batches. In the S2 benchmark on a MacBook Pro, the check of static objects cost about 0.06 ms per frame on WebGPU. It cost 0.03 ms on WebGL2. These checks grow with the scene, so a large scene pays more.
- Know which build a page runs. `vite build` with the null3D plugin makes a production build, and so does the CDN build's production entry, `lib/index.js`. These run as development builds: the Vite dev server, `bunx @null3d/cli shot` and `test`, and the CDN build's development entry, `lib-dev/index.js`. So does engine code built without the null3D plugin, or with no bundler at all ([A page with no bundler: the CDN build](../getting-started/cdn.md#production-and-development-entries)).
- To compare null3D with three.js, time a production build of each engine, on the same page size and the same computer.
- Start a measurement of steady play once `engine.presetChecked` has resolved. On a first run the calibration can change the preset after the first frame, inside your window ([The calibration](../concepts/quality-presets.md#the-calibration)). `bunx @null3d/cli bench frames` waits for it.
- Let the sketch run for several seconds before you measure, so that the browser has optimized your per-frame code.
- Keep the page visible, the screen unlocked and the display awake. Safari stops running a page while a Mac is locked.
- Compare runs at the same display refresh rate. `refreshHz` records it with each measurement. Runs at 120 and at 144 frames per second differed by about 10% for both engines.
- To compare displays with different refresh rates, add `?fps=60` to the page's address. The engine then draws 60 frames per second on any display of 60 Hz or more.
- The engine lets at most two frames wait on the GPU. To see what a browser does without that limit, add `?queue=off` to the page's address. `?queue=3` lets three frames wait.
- Chrome rounds GPU times to a coarse privacy grid unless you start it with `--enable-webgpu-developer-features --disable-dawn-features=timestamp_quantization`. `gpuStepMs` gives the step when a browser still rounds. It is the greatest common divisor of the offsets that the engine reads back.
- In Safari, a worker's frame callbacks run from a timer of about 15 ms, not from the display. The engine holds its frames to the display's rate, which the page measures, and `refreshHz` reports that rate.
- Chrome started with `--disable-gpu-vsync --disable-frame-rate-limit` has no frame cap. It calls a drawing worker thousands of times a second, and the engine then draws each frame as soon as it is ready. `refreshHz` there reports the rate of the page's own frame callbacks, often 48, which says nothing about the screen.
- Compare engines in the same browser, one run after another.

## Memory peak

A scene's memory peaks in its first frames, which copy every mesh of the scene to the GPU, and a moving camera adds to the peak in the frames after them. The peak differs by draw path. A start-up timing test picks the path on Apple GPUs in Safari, and in the browsers of iPhone and iPad. A scene with 84 MiB of meshes peaks at about 205 MiB on the indirect path and about 270 MiB on the direct path at the High preset.

WebAssembly memory never shrinks, so a reading after the camera has moved is the peak:

```ts
const { memory } = await engine.measure(5);
const peak = (memory.wasmBytes ?? 0) / 2 ** 20;
console.log(`${Math.round(peak)} of ${engine.mode.memoryMaximumMiB} MiB`);
```

`?stats=open` in the page's address shows the same figure. Measure with `?direct=on` in the address as well, because that path needs the most.

The engine keeps the last 8 MiB under the limit for its own small requests. A scene that reaches them stops with [E1109](../errors/E1109.md) in its next frame, even though the peak itself fits. Its frames go on stopping until it frees enough memory to give that room back, for example by destroying an instance batch. Then they draw again, and a stop after 30 frames in a row have drawn reports E1109 again.

The engine takes the room back in blocks of up to 4 MiB, and each block needs one unbroken stretch of free memory. Memory freed only in smaller pieces does not bring the frames back.

A texture that waits to upload holds the scene's materials back while the frames fail for memory. When this lasts for 10 seconds of the scene's time, `engine.texturesResident` rejects with [E1109](../errors/E1109.md). A page that waits for its maps then reports the stall instead of waiting for ever. The engine keeps running, and the uploads finish when memory frees.

So keep the peak well under the limit on both paths, and test on the devices you ship to, because a browser can refuse memory before the limit.

When a scene comes too close:

- Share meshes, and create fewer of them. Each mesh passes through the first frame, and a copy drawn with an instance batch takes no mesh of its own.
- Lower a terrain's finest level: one level finer costs about twice the ground's mesh memory.
- Ask for a larger maximum with the [memory option](../api/engine.md#memory) of `createEngine`. It takes more of the page's address space, so do this last.

## Where frame time goes

```mermaid
flowchart LR
    subgraph sketch["Sketch worker"]
        update["Your onUpdate"] --> steps["Engine steps:<br/>commands, transforms,<br/>batches, culling, recording"]
    end
    subgraph jobs["Job workers"]
        parallel["Matrices, and culling<br/>on WebGL2, in parallel"]
    end
    subgraph render["Render worker"]
        replay["Uploads and<br/>draw-list replay"]
    end
    steps --> parallel --> steps
    steps --> replay --> gpu["GPU"]
```

A frame has three kinds of cost:

| Cost | Where it runs | Grows with |
| --- | --- | --- |
| Your sketch code | The sketch worker | Your loops over objects |
| The engine's own work | The sketch worker, the job workers and the render worker | Moving objects, uploads and draw lists |
| GPU work | The GPU | Pixels, shaders and the instances drawn |

The busiest thread sets the frame rate. In the default pipelined mode, the sketch worker computes one frame while the render worker draws the frame before it.

This is how one frame of the S1 benchmark splits ([s1-sketch.ts](https://github.com/null3d-engine/null3d/blob/main/bench/pages/null3d/s1-sketch.ts)). S1 has 100,000 boxes, and its `onUpdate` moves every box in every frame. It ran in Chrome with WebGPU on a MacBook Pro:

| Thread and step | CPU time per frame |
| --- | --- |
| Sketch worker: the sketch's update | 2.18 ms |
| Sketch worker: the engine's steps | 0.14 ms |
| Render worker | 0.16 ms |
| 16 job workers, all together | 0.45 ms |

The update calls `Math.sin` or `Math.cos` three times per box ([spec.ts](https://github.com/null3d-engine/null3d/blob/main/bench/scenes/spec.ts)), about 20 nanoseconds per box. Make your own loops tight before you look at the engine.

`bunx @null3d/cli bench frames` measures a production build, which leaves out the development checks. In such a build on the same Mac, S1's busiest thread took 1.90 ms per frame with WebGPU and 2.03 ms with WebGL2. The engine's own work on that thread was 0.16 ms and 0.23 ms.

## The frame budget

At 60 frames per second a frame has 16.7 ms, and at 120 frames per second it has 8.3 ms. The busiest thread must finish its work inside that time. Phones slow down as they heat up, so plan to use at most about 70% of the budget there.

S1 used 2.3 ms of the busiest thread's time for 100,000 moving boxes. That leaves most of a 120 Hz frame for more sketch code.

### Phones and tablets

The benchmarks run S1 with 240,000 boxes on phones and tablets. On the Galaxy S24+, the same frame took about 70% longer once the phone was warm, and the sketch's own update took most of each frame. On the iPad the GPU sets the rate: it took about 28 ms per frame, longer than the CPU's 15.5 ms.

On the warm phone, low-latency mode drew more frames than pipelined mode: 40.4 against 32.5 frames per second. On the iPad, low-latency mode held its target rate in only about half of its seconds, so keep the default pipelined mode there.

S1 tests the engine's limits with far more moving objects than an app needs. The S4 benchmark is closer to an app: a town of 5,000 still objects and 200 moving vehicles. It has textured standard materials, a sun that casts shadows, 16 point lights and fog. It runs at the preset that the engine picks for the device, and the engine kept the full render scale and every setting on both devices.

<details>
<summary>Technical details: the S1 and S4 runs on phones and tablets</summary>

The S1 run, with 240,000 boxes:

| Device, browser and GPU path | CPU time per frame, busiest thread | Frames per second |
| --- | --- | --- |
| Galaxy S24+, Chrome, WebGL2, cool | 13.3 ms | 57 |
| Galaxy S24+, Chrome, WebGL2, warm | 22.1 to 22.8 ms | 30 |
| iPad Pro, Safari, WebGPU | 15.5 ms | 28 |
| iPad Pro, Safari, WebGL2 | 15.6 ms | 29 |

The warm phone showed 30 frames per second, half the display's rate. In pipelined mode, a frame that takes a little longer than one refresh waits for the next one, as [Latency modes](../concepts/architecture.md#latency-modes) explains. Low-latency mode draws each frame in the sketch worker, right after its update. In another run on the warm phone, each frame took about 21 ms of CPU time.

The S4 run:

| Device, browser and GPU path | CPU time per frame, busiest thread | Seconds at 60 frames per second |
| --- | --- | --- |
| Galaxy S24+, Chrome, WebGL2, 10 minutes | 4.3 ms | Every second |
| iPad Pro, Safari, WebGPU | 0.18 ms | Every second |

[The presented rate, the completed rate and GPU time](#the-presented-rate-the-completed-rate-and-gpu-time) shows how to find the busier side.

</details>

### Quality presets

The engine picks a [quality preset](../concepts/quality-presets.md) for each device when it starts ([chooser.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/chooser.ts)). It picks Low on phones, Medium on tablets and High on computers. Compatibility mode caps it at Medium. A warm tablet can run Medium below 60 frames per second, so name Low on tablets where a steady rate matters most ([Quality presets](../concepts/quality-presets.md#how-the-engine-chooses-a-preset)).

When the page names no preset, the engine checks its choice after the first frame. It measures the frame rate of the scene that the setup built, and lowers the preset until one holds the target.

The preset sets every quality setting, from the pixel ratio cap to the effects' sizes ([presets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/presets.ts), [Quality preset tables](../concepts/quality-preset-tables.md#settings-of-each-preset)).

WebGL2 draws the depth prepass on every preset, and no preset turns on occlusion culling there.

The pixel ratio cap often decides GPU time on a phone, because the GPU shades each device pixel. Low caps the ratio at 1.5, which fills a quarter of the pixels of a phone screen at ratio 3.

Measure at the presets that your users get. `engine.mode.preset` names the preset that runs, and the `?preset=low` switch fixes one for a test.

When frames take too long during play on a phone or a tablet, the frame-budget governor ([governor.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/governor.ts)) lowers the render scale, together with any budgets that the sketch registers. Then it lowers the detail, shadow and effect settings one step at a time ([Quality presets](../concepts/quality-presets.md#the-frame-budget-governor) lists the steps). It hides some of a slow scene's cost. To measure the scene's own cost, turn it off with `quality.set({ governor: false })`, so every run draws the same frames. Desktops leave it off by default, so a scene that is too heavy there drops frames: measure it, and cut its cost.

## Put performance-sensitive work in Rust

The engine's per-frame loops run in Rust, compiled to WebAssembly. Your TypeScript is an interface to them: it sets values, writes arrays and makes calls. A loop of your own in `onUpdate` runs in JavaScript. Rust has more headroom on work that grows with the scene.

The loop runs as compiled code and crosses no JavaScript boundary for each object.

So put per-object work, per-frame math over many objects, and any loop whose cost grows with the scene in Rust:

- Use the engine call that covers the whole batch. Write an instance batch's arrays, and let the engine's transform, animation, culling and sorting steps run.
- No engine call covers some loops. Build a Rust WebAssembly module for those, and run it on the job workers through `runTask` ([Tasks on the job workers](../api/tasks.md)).

A task's answer arrives between frames. A loop that must affect the frame it runs in belongs in the engine's own calls, not in a task.

Keep setup, wiring and page logic in TypeScript. They run once or rarely, so they leave the frame budget alone. The engine's calls that rebuild scene tables cost the frame they take effect in, so make them at setup ([Objects during play](#objects-during-play)).

## Write per-frame code that allocates nothing

Garbage collection pauses the thread that allocated the memory. The render worker runs no sketch code, so your garbage cannot delay drawing. It can still delay your next frame. These habits keep per-frame code free of new objects:

- Read vectors by index. `const [x, y, z] = v` walks an iterator for each read, so write `const x = v[0]` instead.
- Write into arrays that you already have. `axis.set([0, 1, 0])` builds a new array on every call, so set the three elements one at a time.
- Build lookup tables once, outside the functions that run every frame.
- Compute a vector's length with `Math.sqrt(x * x + y * y + z * z)`. `Math.hypot` is slower in hot code.
- Keep reused arrays at their size. Setting `length = 0` frees an array's storage, so the next write allocates it again.
- Do not wrap a browser promise in an `async` function every frame. Each call makes a promise of its own.
- Keep closures out of functions that run every frame, even in a branch that rarely runs. Until the browser optimizes the function, the variables a closure captures are allocated on every call. Move such a branch into a function of its own.
- A light's, the camera's, a line's and the background's setters write their numbers into the engine's memory. They allocate nothing, a color included. Call them from a small function of their own, as a game's update does. A line material's `set` allocates nothing too.
- A material's `set` is for setup: it reads its numbers from an options object, and the browser boxes a read where it cannot keep the fields unboxed.
- Change a value that a frame changes with `material.setUniform(name, value)`, which takes the value itself. Change a camera's pose with `camera.setPose(position, rotation)` from arrays that you keep outside the frame function.

```ts
const offset = new Float32Array(3);

// Runs every frame: no new arrays and no options objects.
function updateGlow(material, time, boxes, count) {
  material.setUniform('glow', Math.sin(time) * 0.5 + 0.5);
  offset[0] = 0.01;
  offset[1] = 0.02;
  offset[2] = 0.03;
  for (let i = 0; i < count; i += 1) {
    boxes[i * 3] += offset[0];
    boxes[i * 3 + 1] += offset[1];
    boxes[i * 3 + 2] += offset[2];
  }
}
```

<details>
<summary>Technical details: why some calls allocate in hot code</summary>

The browser inlines a setter that a small function calls. A setter that the browser does not inline returns its decimal numbers as heap objects.

</details>

Decimal numbers are a special case. Until the browser optimizes a function, the numbers it computes are stored as small objects. Code that runs once per frame gets optimized only after thousands of frames, so judge allocation after about 30 seconds of play. The [vertex updates demo](https://github.com/null3d-engine/null3d/tree/main/examples/vertex-updates) rewrites its pool's arrays every frame and passes them to `mesh.updateVertices`, which allocates nothing.

## Objects during play

The engine keeps each scene's draw tables and every object's matrix on the GPU, and on WebGPU a draw bundle too. A draw bundle is a recorded list of a frame's draws, and a bucket is a group of objects that one draw call draws ([What does the engine batch by itself?](#what-does-the-engine-batch-by-itself)). Some calls change the tables, and a frame with such a change rebuilds them. On WebGL2 it uploads every matrix: 4.8 MB in one frame at 100,000 instances. On WebGPU it records the bundle again. It uploads the matrices of the scene's objects and of each batch that is new or that got another place in the tables.

Other calls upload only what they changed. `measure` counts the rebuilding frames in `rebuilds`, which stays at zero in steady play.

| Call | Cost in the frame it takes effect |
| --- | --- |
| `setPosition`, `setRotation`, `setScale`, the other transform setters, and writes to a batch's arrays | The changed matrices |
| `setVisible` | The matrix and 4-byte draw entry of the object and of each object under it |
| `setActiveCount` | The 4-byte draw entry of each row that starts or stops drawing |
| `setLayers` | No rebuild: each view tests the new mask from the next frame |
| `setOccluder` | On a mesh, no rebuild: the camera's blockers change from the next frame. On an instance batch, a rebuild |
| `setRenderOrder` | Nothing |
| `material.set` | The material's row of 608 bytes, and a custom material's row of the same 608 bytes. Changes to several materials in one frame upload every row from the first to the last |
| Creating or destroying an instance batch, or an object of any kind, lights included | A rebuild, and engine memory can grow in the next frame |
| `setMaterial`, `setMesh`, `setParent`, `setDynamic`, `setBounds` and `setFrustumCulled`, on a mesh | A rebuild |
| A batch's `setFrustumCulled` | The bound of every row, and no rebuild |
| `scene.overrideMaterial`, set or cleared | A rebuild. Every mesh of the main pass then shares the override's buckets, so the draw calls fall |
| `setCastShadows` and `setReceiveShadows`, on meshes and on lights | A rebuild |
| `setLevelBias`, which changes the bucket that the object draws from | A rebuild |
| `setDrawRange`, on a mesh or an instance batch, and a batch's `setBoundingRadius` | A rebuild |
| `setOutlined`, and `post.set` with `outline` turned on or off | A rebuild |
| `texture.update()` with an image of another size, and `texture.destroy()` | A rebuild |
| A new [debug view](../api/debug.md#debug-views), in development builds | A rebuild |
| `setMorphWeight` | The object's weights. On WebGPU, the skinning pass morphs the mesh again |
| `post.set` that turns bloom or ambient occlusion on or off, and `post.addEffect` or `post.removeEffect` | New passes. The scene keeps drawing without the new pass until its pipelines are built, so the effect shows a few frames later |
| `render.addPass`, `render.removePass` | New passes, and the pass's texture. After `addPass`, the picture stands still until every pipeline that the scene needs is built, unless the pass [fills an instance draw's buffers](../api/render.md#a-pass-that-fills-an-instance-draws-buffers) |
| `render.setPassEnabled`, `post.setEffectUniform`, `scene.setBackground` and `scene.setEnvironment` | Nothing: they change values that the GPU reads. The first background of each kind builds one pipeline |

An object's setter that rebuilds does so even when the value does not change. An instance batch's `setCastShadows`, `setReceiveShadows` and `setOccluder` rebuild only when the value changes.

These habits keep play free of rebuilds:

- Create every object, batch, mesh and material a level needs during setup or behind a loading screen. The engine sizes its memory for the scene it holds, so one created during play makes engine memory grow in the next frame.
- The scene's object tables ([scene.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/scene.rs)) start with room for 1,023 objects, and double when the scene is three quarters full. A small start saves memory for a scene that does not need more ([Limits](../api/scene.md#limits)). A growth copies the tables. From 16,383 to 32,767 objects, it took 1 ms in Chrome on a MacBook Pro. It took 2.4 to 5.3 ms on a Galaxy S25 and a Pixel 9. For a large scene, give `createEngine` the `expectedObjects` option, so the tables start at their size ([Engine](../api/engine.md#options)).
- Hide and show objects with `setVisible` instead of destroying and creating them.
- Pool short-lived things, such as bullets and particles, in an instance batch sized for the most rows it will ever need. Show fewer with `setActiveCount`, and keep the live rows at the front of the arrays.
- For a look that changes often, such as a highlight, keep two objects and swap their visibility. Keep `setMaterial` and `setMesh` for rare changes.
- Give bounds of your own with `setBounds` to few objects, and set them once: each call rebuilds the draw tables. On WebGPU, each object with bounds of its own takes a draw of its own. Objects that share a mesh and a material share one draw.
- Give a threshold bias with `setLevelBias` to few objects too, such as a hero object. On WebGPU, each object with a bias of its own takes a draw of its own.
- Every row of a batch counts toward the scene's limit of objects and instance rows, active or not. On WebGPU every device draws 2,097,152. On WebGL2 the limit follows the largest texture the device allows. It is 1,048,576 at 2,048 pixels, the least that WebGL2 allows. For the device the page runs on, `engine.capabilities.maxInstances` gives the limit (E1501).

  The places in the scene's object tables count toward it too, so batches hold at most the limit less those places. Engine memory holds about 5 million rows (E1109). So size each batch for the rows it uses.
- Check with `measure`. A `rebuilds` count above zero during play points to one of the calls whose cost is a rebuild in the table. New passes show in `pipelines`, not in `rebuilds`.

The [factory comparison](https://github.com/null3d-engine/null3d/tree/main/examples/compare/factory) changes its robot arms during play, in both engines.

## How the engine batches, builds pipelines and times frames

Performance advice written for other engines often assumes things that do not hold here. These are null3D's answers to the questions that such advice depends on.

### What makes the GPU build a pipeline?

The material's kind, standard, unlit or custom, and the [options that it fixes](../api/materials.md#options-fixed-at-creation) when you create it, apart from `flatShading` and `fog`. Each custom material's WGSL is a shader of its own.

The mesh's vertex format, and the pass's color format, depth format and sample count.

Other material values never do: materials are rows in one shared table. So a thousand standard materials in different colors share one pipeline for each vertex format. [Fewer shader programs, a faster start](start-time.md#fewer-shader-programs-a-faster-start) lists which options cost a shader, and which cost only a state. Tone mapping and exposure are values the shaders read, so changing them builds nothing. Shadow passes and the depth prepass build depth-only pipelines of their own. On WebGPU, opaque custom materials without a `vertexOffset` share the prepass's ([pipelines.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/pipelines.rs)).

### When are pipelines built?

In the background, from the first frame that draws a shading model with a vertex format, and again after the browser replaces the GPU. The first frame waits for its pipelines, and so does the first frame after `quality.setPreset`. After that, an object whose pipeline is still building draws nothing until it is built. `scene.warmUp()` resolves once every pipeline is built.

`measure` counts builds in `pipelines`, and the draws that a building pipeline kept from drawing in `skippedDraws`.

The engine's own passes build for the first frame only what it draws with. Their other pipelines build in the background once the first frame shows, as [A fast start](start-time.md#pipelines-on-phones) lists.

### What does the engine batch by itself?

Every object and instance row with the same shading model, mesh and material goes into one bucket, which one draw call draws. Separate objects from `createMesh` batch the same way as the rows of an instance batch.

<details>
<summary>Technical details: direct and indirect draws</summary>

On WebGPU the draw is indirect ([direct.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/gpu_driven/direct.rs)). On an Apple GPU in Safari, or in any browser on iPhone and iPad, a start-up measurement ([draw-path-probe.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/gpu/webgpu/draw-path-probe.ts)) can find direct draws clearly faster, and the engine then draws directly. `engine.capabilities.directDraws` says which path the engine took, and `engine.capabilities.drawPath` says why. A mesh over 65,535 vertices takes one draw per part, unless it draws its cluster patches, which take one draw.

</details>

### Which passes walk the scene?

- Culling, on the GPU on WebGPU and by the job workers on WebGL2.
- The opaque pass.
- A shadow pass for each cascade and shadow tile that draws.
- Each scene pass.
- The depth prepass when it is on, for the opaque objects only.
- The two outline mask draws.
- The occluder draw and second culling pass of GPU occlusion culling.
- The transparent pass.
- The final tone-map pass on the HDR path.

On WebGPU, a culling pass on the GPU tests each object and row against the view, and the opaque pass replays a draw bundle. The engine records the bundle again only when the scene's structure changes. On a device that draws the direct path, the job workers cull on the CPU as they do on WebGL2. On WebGL2 the job workers cull on the CPU, and the opaque pass draws the objects in view.

On both paths, culling first skips the still objects of grid cells out of view: [Large worlds](#large-worlds). [Architecture](../concepts/architecture.md#the-passes-of-a-frame) lists every pass.

### Does the engine know when the GPU finished a frame?

Yes, for every frame. It listens to the WebGPU queue, or checks a WebGL2 fence, and blocks no thread ([completion.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/gpu/completion.ts)). `measure` reports `completedFps` and `gpuLatencyMs`. Sketch code never waits for the GPU.

### How many frames can wait on the GPU?

Two ([loop.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/render/loop.ts)). While two frames are unfinished, the thread that draws takes no new frame, and the sketch worker waits for it. Without that limit, browsers let from 4 to more than 80 frames queue when the GPU falls behind, and each adds a frame of input lag.

### What must stay the same for the engine to reuse its work?

The scene's structure. A static object costs nothing until a setter changes it. The calls that rebuild the draw tables are listed in [Objects during play](#objects-during-play).

### Advice from other engines that does not apply

- **Merge meshes to cut draw calls.** Objects that share a mesh and a material already share one draw. Merging different small static meshes still cuts the number of buckets.
- **Share materials so objects share a shader.** Materials of one kind with the same fixed options already share a pipeline for each vertex format. Share materials anyway, because each mesh and material pair is its own bucket and draw.
- **Compile shaders before the first frame.** The first frame waits for its pipelines. Wait for `engine.firstFrame` and `engine.texturesResident` before you remove the first loading screen. A later loading stage does need a warm-up, as [Loading screens and warm-up](loading-screens.md) shows.
- **Turn off matrix updates for objects that do not move.** Objects are static by default, and a static object costs nothing per frame.
- **Mark a changed object for update.** Setters mark the change themselves.
- **Track GPU completion in your own code.** `measure` reports it.
- **Limit the frames that wait on the GPU.** The engine holds them to two.

## Moving objects cost uploads

Each dynamic instance uploads its 48-byte world matrix in every frame, so 100,000 moving boxes upload 4.8 MB per frame. A static batch uploads its matrices once and then nothing. The S1-static benchmark draws the same 100,000 boxes standing still. It uploads no matrices per frame.

In a production build in Chrome on a MacBook Pro, its busiest thread took 0.07 ms per frame with WebGPU and 0.05 ms with WebGL2.

S1-static is the one benchmark scene that three.js wins. Any WebGPU frame in Chrome costs about 0.075 ms of CPU time, even an empty one, and three.js's WebGL renderer draws the still boxes in about 0.07 ms. [Porting from three.js](../porting/threejs-overview.md) has the full comparison.

On WebGL2 the job workers cull, so a frame whose view changed also uploads its list of visible objects, at 4 bytes per entry. Each visible object or instance row is one entry, and so is each visible group of 64 rows in a static batch. The `visibleEntries` figure of `measure` counts them. Divide `uploadBytes` by it: when only the camera moves, the result is about 4 bytes. The GPU memory that holds these lists follows what the views see, not the number of objects in the scene.

Mark objects and batches static when they rarely move, and call `markDirty` for the rows that you change. See [Static and dynamic objects](../concepts/static-dynamic.md).

The render worker picks how each upload travels, so you do not need to. The [instancing demo](https://github.com/null3d-engine/null3d/tree/main/examples/instances) moves 100,000 columns this way, by rewriting their rows in every frame.

<details>
<summary>Technical details: how uploads travel</summary>

Uploads from 64 KiB up to 4 MiB have two routes: the direct write call, and staging buffers that the browser keeps mapped ([upload-routes.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/gpu/webgpu/upload-routes.ts)). The render worker times both on the device and uses the faster one. In Chrome the staging buffers are 3 to 6 times faster. In Safari the direct call is faster at every size. While shaders build, every upload takes the direct call, because Safari stops the frame at a staging buffer until the builds before it are done.

</details>

Textures upload in bands of rows, spread over frames. Each frame sends no more texel bytes than the preset's upload budget, from 2 MiB on Low to 16 MiB on Ultra. So loading many textures does not make one frame slow, but a large texture takes several frames to arrive. [Textures](../api/textures.md) covers the budget, and [Phones and tablets](phones.md) covers texture memory.

## Crowds and large scenes

Each frame's list of GPU commands grows with the scene, so no count of objects or draws stops a scene from drawing. The list grows in the first frame that needs more room and keeps that room, so later frames allocate nothing. A frame that cannot finish, for example when memory runs out, draws nothing. The canvas then keeps the last whole frame, and the error names the cause.

Animated characters also cost skinning work and memory ([skinning.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/skinning.rs)):

- Both paths skin each character in the vertex shader of each pass that draws it, so shadows skin a character again. A crowd costs GPU time in proportion to the vertices that each pass draws. A character out of every view costs no skinning work. Copies that share a mesh and a material draw in one instanced draw, custom materials included.
- On WebGPU, the skinning pass skins morphed characters once per frame instead, and each one draws on its own. It skips a character whose pose did not change since its last skin, such as one that stands still or whose clips are paused.
- Each copy that the skinning pass skins keeps its own skinned vertices in GPU memory, even when copies share a mesh. A knight of the S5 benchmark takes 20 bytes per vertex, with normals in 8 bits per component. Count this memory against the preset's GPU memory on phones.
- The skinning pass holds at most 1 GiB of skinned vertices on most devices. A crowd past it gets [E1501](../errors/E1501.md). [Limits of skinning](../api/animation.md#limits-of-skinning) lists every limit.
- The job workers sample and blend each character's clips in every frame. Give a far character more frames between its updates with [`animator.setUpdateInterval`](../api/animation.md#crowds), which saves the sampling and blending work on the frames it skips, and hold the ones near the camera at 1. The `farAnimationInterval` quality setting gives the interval for far characters, and the governor raises it when frames take too long.

For a large crowd, use models with fewer vertices, give far characters a longer update interval, and draw fewer shadow cascades on phones. The [battle comparison](https://github.com/null3d-engine/null3d/tree/main/examples/compare/battle) draws a crowd of soldiers and mechs in both engines, each with its own skeleton and animation.

## See-through objects

Blended objects draw after the opaque ones, farthest first, and a run of neighbors that share a mesh and a material draws together. Many blended objects therefore cost many draws. A double-sided blended material draws twice, back faces first, so its near side always covers its far side. Solid double-sided materials draw once.

The second draw costs about as much as the first. In the S2 benchmark with every box blended and double-sided, the transparent pass took 1.88 ms of GPU time on a Mac with one draw per box, and 4.09 ms with two. For flat surfaces, such as leaves and panes of glass, whose two faces never overlap on screen, set `forceSinglePass: true`. It saves the second draw: [Double-sided blended surfaces](../api/materials.md#double-sided-blended-surfaces).

Masked and hashed materials need no sort and no second draw, and neither do materials with alpha to coverage.

## Textures and memory

Textures take most of a scene's GPU memory. Each preset gives textures a memory budget ([budget.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/textures/budget.rs)). When the scene's textures pass it, the engine drops the largest mip levels of the largest textures. It loads them again when room comes back.

`quality.textureMemory` reports the bytes in use, the budget and the levels dropped ([Quality presets](../concepts/quality-presets.md#texture-memory)).

- Load large textures from KTX2 files. The GPU keeps them compressed, at a quarter or an eighth of the memory of plain RGBA. `bunx @null3d/cli assets optimize` encodes them ([The asset pipeline](assets-pipeline.md)).
- The engine keeps each transcoded KTX2 texture in its [cache of derived data](../api/assets.md#the-cache-of-derived-data), so a repeat visit skips the transcoder. On an iPad Pro, a repeat visit to the S6 benchmark's city, with its 120 textures, was ready 50% sooner. On phones in a device cloud it was ready about 6% sooner, because other start work takes most of their time.
- Destroy the textures that the scene no longer shows.

## Picking, labels, sprites and lines

- Pointer events on objects cast one ray for each event, only while some object has a handler. A raycast tests only the triangles near the ray, through a tree over each mesh ([mod.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/bvh/mod.rs)). The job workers build a mesh's tree when a query first meets the mesh, so a scene pays only for the trees of the meshes its queries come near. For large meshes, `assets optimize` stores the trees in the file, so their first query waits for no build ([Stored raycast trees](assets-pipeline.md#stored-raycast-trees)). The call `scene.raycastBatch` casts many rays at once on the job workers ([Raycasting](../api/raycast.md)).
- Labels move their HTML elements only when they move by half a CSS pixel or more. The page reads every label before it writes any style. So the page runs no layout between them ([Labels](../api/ui.md)).
- A sprite, point or line batch is one draw, whatever its size. Each sprite, point or segment costs about what an instance row costs, so the rules of [Moving objects cost uploads](#moving-objects-cost-uploads) apply to them too.
- On WebGL2, the vertex shader of each pass morphs a morphed mesh again, and each object keeps only its largest weights: 8 on Low. On WebGPU, the skinning pass morphs each mesh once per frame.

## Large worlds

The engine divides space into [grid cells](../concepts/culling.md#grid-cells) 1,024 m wide ([cells.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/cells.rs)). When a scene spreads over several cells, each view first tests each cell against its frustum. It then skips every still object of the cells out of view, and tests only the rest one by one. A still object is a static object whose parents are all static, or a row of a static instance batch.

The S1-cells benchmark spreads S1-static's 100,000 boxes over 8 x 8 cells, 8 km on each side. Its camera flies low over them, so a few cells are in view. In Chrome on a MacBook Pro:

- On WebGL2, cells cut the busiest thread's CPU time from 0.21 ms to 0.07 ms per frame. The list of visible objects fell from 1,517 entries to 79.
- On WebGPU the GPU culls, so the CPU time stayed at 0.10 ms. The culling pass took 0.025 ms of GPU time with cells, and 0.039 ms without them.

So in a large world, keep the objects that never move static, under static parents. A static object under a dynamic parent moves with it, so every view tests it. The `?cells=off` switch culls without cells, to compare. The [large world demo](https://github.com/null3d-engine/null3d/tree/main/examples/large-world) spreads static batches across several grid cells on a road 6,378 km from the origin.

## Point and spot lights

The engine lights each pixel with the point and spot lights of its cluster only, as [Lighting](../concepts/lighting.md#clustered-forward-shading) explains ([light_grid.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/light_grid.rs)). So a light costs GPU time only in the clusters that its range reaches:

- A pixel's cost grows with the lights whose ranges reach its cluster. Give each light the shortest range that keeps its look, because a longer range reaches more clusters.
- A light near the camera covers much of the screen, and its range reaches many clusters. Many large lights near the camera cost the most.
- Each frame the engine lists the lights of each cluster. On WebGPU a compute pass does it on the GPU, and the CPU only uploads the light list. Its pipelines come with the first frame only when the scene holds a point, spot or area light. Otherwise they build once the first frame shows, and a light that comes in the first frames after it lights nothing until they are built. On WebGL2 the job workers do it on the CPU. There, a few hundred small lights take a fraction of a millisecond, on the sketch thread alone when the work is small.
- A frame uploads its lights when the lights or the camera moved: 80 bytes for each light. On WebGL2 it also uploads the lists: 14 KB for the clusters, and 4 bytes for each light in each cluster. A still scene seen from a still camera uploads nothing.

The camera lists up to 1,024 point and spot lights in a frame, the ones nearest to it, and up to 128 in each cluster.

Rectangle and tube lights join the same clusters, and cost a pixel several times what a point light costs ([switches.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/switches.rs)).

- The quality preset's `areaLights` caps how many shade in a frame, the ones that give the camera the most light first. The caps are 4 on Low, 8 on Medium, 16 on High and 32 on Ultra.
- A light that crosses the cap fades over 8 frames, and while it fades, it shades beside the lights that the cap keeps.
- Give area lights short ranges, as for point lights.
- A pixel whose cluster holds no area light pays nothing for them. A scene without area lights draws with shaders that leave their code out.

<details>
<summary>Technical details: what an area light costs</summary>

Each area light takes two integrals over the light's outline, and the first area light of a pixel's cluster reads their tables. A light with an image adds two more reads.

</details>

The S3 benchmark lights 20,000 still boxes with 256 moving point lights. In Chrome on a MacBook Pro, the engine's own work took 0.07 ms per frame on WebGPU, where the GPU lists the lights. The compute pass that lists them took about 0.2 ms of GPU time. three.js's WebGL renderer cannot draw this scene on a Mac.

Its shader for 256 point lights needs more uniforms than the GPU gives a fragment shader. The [area lights demo](https://github.com/null3d-engine/null3d/tree/main/examples/area-lights) lights a wet street with rectangle windows and tube-light neon. The [night town comparison](https://github.com/null3d-engine/null3d/tree/main/examples/compare/night-town) puts many lights in both engines.

## Shadows

Each shadow cascade that draws in a frame costs a pass over its casters, and its culling ([shadows.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/shadows.rs)). The GPU culls on WebGPU, and the job workers on WebGL2. A tile of a spot or point light costs the same, but only in frames in which it draws again. Receivers read the shadow map several times per pixel.

[What shadows cost](../concepts/shadows.md#what-shadows-cost) gives the figures.

- Mark only the objects whose shadows matter as casters, with `castShadows`.
- Use fewer cascades, a smaller map or a shorter shadow distance.
- Raise `farCascadeInterval`, so the far cascades draw less often. This saves time while the camera moves and the far casters stand still. A far cascade with a moving caster still draws before its turn, unless `followMovingCasters` is off ([Update rates](../concepts/shadows.md#update-rates)).
- Give shadows only to the spot and point lights that need them, and keep their ranges short. A moving caster near a point light draws the tiles of the cube faces that it touches, one to three of six.

Where the governor runs, by default on phones and tablets, it lowers the far cascades' rate and the shadow filter when frames run long, after the render scale ([The frame-budget governor](../concepts/quality-presets.md#the-frame-budget-governor)).

## Post effects and scene passes

Each post effect adds full-screen work, which grows with the pixels drawn:

- Bloom draws a chain of small passes. In the engine's effect cost test, it added about 0.8 ms of GPU time per frame at 1920 x 1080 on a MacBook Pro. A smaller base, as on Low, costs less, and saves the most on phones ([The post-processing chain](../concepts/post-processing.md#what-bloom-costs)).
- Ambient occlusion adds the depth prepass and three passes at half size. In the engine's ambient occlusion scene on a MacBook Pro, it added 2.42 ms per frame, where three.js's `GTAOPass` added about 5.3 ms. Low and Medium leave it off.
- Each custom effect that reads other pixels costs a full-screen pass. The engine joins the effects that read only their own pixel, and can fold the last into the final pass ([Custom passes](custom-passes.md#cost)).
- A scene pass culls and draws the scene again, at the size of its texture. Keep the texture small, and give the pass a cadence with `render.setPassEvery` so it draws in some frames only. A pass that nothing shows costs nothing ([Render to a texture](custom-passes.md#drawing-less-often)).

The [post effects demo](https://github.com/null3d-engine/null3d/tree/main/examples/post-effects) chains several effects in one neon alley. The [security camera demo](https://github.com/null3d-engine/null3d/tree/main/examples/security-camera) draws a scene pass into a monitor.

## Occlusion culling

Occlusion culling skips the objects that lie wholly behind others. Each GPU path does this work in its own place, so each costs something different.

### Blockers on WebGL2

On WebGL2, the `softwareOcclusion` option of `createEngine` turns occlusion culling on, and every preset leaves it off. Objects marked with `setOccluder(true)` or the `occluder` option then hide what lies wholly behind them, and the GPU skips it. The job workers draw the blockers into a small depth buffer each frame ([occlusion.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/occlusion.rs)), so each blocker costs CPU time on them.

Mark a few large, solid objects that hide many others, such as the buildings along a street. Where the job workers' time grows, keep the small ones from blocking with `setOccluder(false)`, or with `"occluder": false` in the mesh's extras ([Blockers](assets-pipeline.md#blockers)). Then compare `occludedEntries` with `visibleEntries` in `measure`, and the job workers' time with the `softwareOcclusion` setting on and off. [Culling](../concepts/culling.md#software-occlusion-culling-on-webgl2) explains the method and its limits.

<details>
<summary>Technical details: what a blocker costs</summary>

A model from `assets optimize` blocks with every mesh that got a blocker, small props too. Each such blocker takes only a few dozen triangles, and the engine skips those under 2 pixels of the buffer.

</details>

### Occlusion culling on the GPU

On WebGPU, occlusion culling runs on the GPU, in two phases for each camera ([occlusion_check.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/gpu_driven/occlusion_check.rs)), and High and Ultra turn it on for desktops. The GPU picks the large opaque objects that hide others itself. It adds a depth draw of those objects, a depth pyramid and a second culling pass.

A check during play keeps these passes only while they hide at least a tenth of the objects in view and the GPU's frame gets no longer. `setOccluder(false)` keeps an object whose depth costs more than it hides out of the occluders. Compare `gpuMs` with `?occlusion=on` and `?occlusion=off` to see what it saves ([Culling](../concepts/culling.md#gpu-occlusion-culling-on-webgpu)).

## The depth prepass

With the depth prepass, the engine draws the depth of the opaque objects first. The opaque pass then shades each pixel once, for its nearest surface. It saves GPU time where objects hide many others and their shading costs much. It always costs a second pass over the vertices.

![A small test scene in the overdraw view, brighter where surfaces overlap under a see-through box.](../images/guides/performance/overdraw-view.webp)

The overdraw view.

On WebGL2, every preset draws the prepass. On Apple GPUs, a depth prepass restores early rejection of hidden pixels in WebGL2. In the S4 benchmark on an iPad, the prepass took WebGL2 from 38 to 60 frames per second on Low. On Medium it went from 17 to 37.

On Android phones it kept their frame rates. [Quality presets](../concepts/quality-presets.md#the-depth-prepass) gives the figures.

On WebGPU, every preset leaves it off. Ambient occlusion, contact shadows, bounce light and screen-space reflections read its depth, so the engine still draws it while one of them runs. Where surfaces overlap, as in dense plants, the prepass then pays for itself. If you turn off every effect that needs it, the opaque pass can take longer than before.

Where little overlaps, it only adds work. In the S2 benchmark in Chrome on a MacBook Pro, the prepass raised WebGPU's GPU time per frame from 0.28 ms to 0.40 ms. It doubled the draw calls, from 101 to 201. S2's trees hide few others, and their shading is cheap.

The `depthPrepass` option of `createEngine` replaces the preset's choice on either path. Measure your own scene with `?prepass=on` and `?prepass=off`, and compare `gpuMs`. `debug.view('overdraw')` shows where many surfaces cover one pixel, in development builds ([Debug drawing and views](../api/debug.md)).

## Browsers differ

S1's busiest thread took 1.74 ms per frame in Safari, 2.32 ms in Chrome and 4.42 ms in Firefox on the same Mac. Most of that time was the same update code. Test your sketch in each browser that your audience uses.

The engine starts one job worker for each logical core that the browser reports, less 2, and at least 1 ([switches.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/switches.ts)). Browsers report different numbers on the same device:

- Chrome and Firefox report every core: 18 on a MacBook Pro, so the engine starts 16 job workers there.
- Safari reports at most 8 logical cores, so the engine starts 6 job workers there.
- Brave can report fewer. With Shields on, it reported 3 cores on an iPad Pro, so the engine started 1 job worker.

## Related pages

- [The AAA look](aaa-look.md): the techniques to keep on while you remove other cost.
- [Quality presets](../concepts/quality-presets.md): the presets, the calibration and the frame-budget governor.
- [Stats API](../api/stats.md): the stats overlay and frame measurement.
- [Phones and tablets](phones.md): the budgets and tests on a phone.
- [A fast start](start-time.md): the pipelines and the first frame.
- [Culling](../concepts/culling.md): what leaves the frame.
- [The asset pipeline](assets-pipeline.md): optimized meshes and textures.
