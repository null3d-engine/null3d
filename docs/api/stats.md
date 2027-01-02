---
id: api/stats
title: Stats overlay and frame measurement
summary: "The stats overlay, its cards and figures; debug.frameStats and @null3d/engine/stats; engine.measure and its frame metrics; the memory figures and GPU time."
---

# Stats overlay and frame measurement

The stats overlay shows the engine's frame figures over the canvas's top-right or bottom-right corner, and `debug.frameStats` gives the sketch the same figures. On the page, `engine.measure` measures the running engine. This page also covers the figures that the browser gives, the memory registers and a panel that shows another engine's figures in the same form. [Debug drawing and views](debug.md) covers the lines, the debug views and the in-page inspector.

## Stats overlay and frame figures

The stats overlay sits over the top-right corner of the canvas, or over its bottom-right corner when the `corner` option asks. Its header is a button with a ring gauge and the frame rate as a number, such as `58`. The open card shows the same rate with its unit. The overlay is drawn by [stats-panel.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats-panel.ts) and [overlay.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/overlay.ts), from the figures of [stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/stats.ts).

<details>
<summary>Technical details: Stats overlay and frame measurement at a glance</summary>

```mermaid
flowchart LR
    threads["Each engine thread writes<br/>a few numbers per frame"] --> buffer["The frame figures buffer"]
    buffer --> header["The overlay's header:<br/>the frame rate"]
    buffer --> card["The overlay's card:<br/>four tabs of figures"]
    buffer --> sketch["debug.frameStats()<br/>in the sketch"]
    page["The page's own meters:<br/>heap, page memory"] --> card
```

</details>

A click on it, or Enter or Space while it has the focus, opens a card of figures and closes the card again. At the top right the card opens under the header, and at the bottom right above it. The card holds four tabs, which show one group of figures at a time. Four ways show the overlay:

- `createEngine({ stats: true })` shows it from the first frame.
- `engine.stats(true)` on the page shows it, and `engine.stats(false)` hides it.
- The `?stats` switch in the page's address shows it, and `?stats=off` hides it. `?stats=collapsed` and `?stats=open` show it with its card closed or open. The switches `?stats=top-right` and `?stats=bottom-right` show it in that corner. A comma joins a start state and a corner: `?stats=collapsed,bottom-right`. Production builds read the switch only when the Vite plugin's `urlSwitches` option is on.
- `debug.stats(true)` in the sketch shows it, and `debug.stats(false)` hides it.

The three calls also take options in place of `true`:

| Option | What it sets | Default |
| --- | --- | --- |
| `collapsed` | True starts the overlay with its card closed, so only the header shows | `false` |
| `corner` | The canvas's corner that the header sits in: `'top-right'` or `'bottom-right'` | `'top-right'` |

```ts
const engine = await createEngine({
  canvas,
  sketch: new URL('./sketch.ts', import.meta.url),
  stats: { collapsed: true, corner: 'bottom-right' },
});
```

The page and the sketch show and hide the same overlay, and the last call wins, from either side. So the sketch's `debug.stats(false)` hides an overlay that the page showed, and the page's `engine.stats(false)` hides one that the sketch showed. Options add up: a call changes only the options that it names, and an overlay that shows again keeps them. Each `debug.stats` call sends a message to the page, so call it when the choice changes, not in every frame.

The page draws the overlay and updates it four times a second. A held engine for image tests shows no overlay.

The header stays in the corner when the card opens, and the card opens under it or above it, aligned to the right. At the bottom right, the header sits at the bottom of the part of the canvas that is on screen. So a canvas taller than the screen, or a full-screen canvas under a phone browser's toolbar, still shows it. There it keeps clear of a phone's home bar, on a page whose viewport reaches under it (`viewport-fit=cover`).

The card's height stops at the room on screen beside the header, and the figures under its tabs scroll past that. The header of the card and its tabs always show. The room is the screen's, so a card over a small canvas can run past the canvas onto the page.

### The card

Four tabs show one section at a time: `Frame`, `Memory`, `Steps` and `Systems`.

The card's own header keeps these figures in view on every tab: the mode's symbol, the display's symbol, the display's refresh rate and the target with its interval, such as `120 Hz ≥60 fps · 16.7 ms` (or `60 fps · 16.7 ms` where the target is the display's full rate).

| Tab | What it shows |
| --- | --- |
| `Frame` | One work bar per engine thread and one for the GPU, against the target. Below them, the `Held back by` line, which shows while the rate is below the target. Then the frame rate, and the counts of draw calls, triangles and objects per frame. The last line names the GPU path, the quality preset and the render scale |
| `Memory` | The engine's memory, the GPU's textures and buffers, and the page's JavaScript heap, as one bar with a legend. Under it, the memory of the whole page and its workers, as the browser counts it. Then what the scene takes of each [fixed limit](../concepts/quality-presets.md#fixed-limits) of the preset |
| `Steps` | One row for each add-on feature that reports figures: its name, its GPU time beside it, and under them its settings, its budget and its memory. Then one row for each pass of the frame that the GPU timed, such as `opaque` or `bloom 2`, with its GPU time per frame |
| `Systems` | Development builds only: one row for each engine table and allocator, with the bytes that it uses, reserves and has used at most. A build that reports none says so |

The overlay updates every tab on each refresh, so a tab shows current figures the moment it is chosen. It gathers nothing extra for a tab that does not show: the figures come from the frame records that the engine writes anyway and from the same GPU timing pass, whichever tab is open.

### The target

The overlay judges each frame against the engine's own [target frame rate](../concepts/quality-presets.md#the-target-frame-rate): the one that the calibration and the quality governor defend. It is a minimum of 60 frames a second, or the display's refresh rate where that is lower, unless the page's `targetFps` option sets another. The `?fps=` switch, which limits the frame rate, caps it too. The engine still draws at the display's full rate when the GPU allows it.

So on a 120 Hz display the card reads `120 Hz ≥60 fps · 16.7 ms`: the engine draws up to 120 frames per second and defends 60. With `targetFps: 'display'`, the same card reads `120 fps · 8.3 ms`.

### The work bars

Each thread has its own bar, because the threads run at the same time. The bars come in this order: `Sketch`, `Drawing`, `Jobs`, `Page`, then `GPU`. A thread that the engine's thread mode does not run has no bar. Every bar spans twice the target's interval, so the target's dark mark sits in the middle of each.

Where the display refreshes faster than the target, a faint second mark shows the display's interval, such as 8.3 ms at 120 Hz. Each bar is colored by who did the work:

- Your code: the sketch's own callbacks, the `update` phase.
- Engine: every other phase on the thread, such as commands, culling, recording, uploads and replay.
- GPU: the GPU's time, from one frame in eleven.

A bar stacks parts only where the parts add up to the time beside it. A thread's phases run one after another, so they stack. The `Jobs` bar shows the slowest job worker, with the count of job workers that run beside its name, such as `Jobs ×6`.

The engine starts job workers only as the work grows, so a small scene shows no `Jobs` bar. The job workers share one step of the frame, and the frame waits for the slowest of them. So a sum or a mean would mislead.

### The thread modes

| Mode | Symbol | Bars |
| --- | --- | --- |
| Pipelined (the default) | Three staggered bars | The sketch worker prepares one frame while the render worker draws the one before. Each thread has its own bar, and each must fit the target on its own |
| Low latency | A clock | One thread prepares and then draws each frame. One bar, `Sketch + drawing`, stacks your code, the engine's sketch steps, then the drawing, and must fit the target |
| Single thread | A clock | Without shared memory, the page's thread prepares and draws each frame. It shows as one `Sketch + drawing` bar too |

### The colors

A work bar's parts are blue for your code, purple for the engine's work, and green for the GPU. The memory bar keeps those meanings: purple for the engine's memory, green for the GPU's textures and buffers, and blue for the page's JavaScript heap.

A work bar's time is green below 80% of the target's interval, amber up to the interval, and red past it. The ring gauge in the header fills with the frame rate as a share of the target. It is green from 90% of the target, the share that a preset must hold in the calibration. It is amber from 75%, and red below. The timing is in [frame-target.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/frame-target.ts).

<details>
<summary>Technical details: the overlay's layout and keyboard use</summary>

The card is 360 pixels wide and takes its height from the tab that shows, so a short tab leaves no empty card. Switching tabs can therefore make the card taller or shorter.

A click on a tab shows it, the arrow keys move between tabs, and Home and End go to the first and last.

The display symbol is a button whose tooltip explains the figures, as the mode's symbol does. The mode's symbol is a button too: its tooltip shows while the pointer is on the symbol or the symbol has the keyboard's focus, and a tap shows or hides it.

The chrome is amber: the active tab's underline, the header's border and the whole-page note's dot mark it. Only the header button, the card's two symbols, its tab buttons and figures that scroll take the pointer.

Drags anywhere else on the overlay reach the canvas.

</details>

### Held back by

While the frame rate is below 90% of the target, a line under the GPU bar names the bar furthest past the target's mark: `Held back by: GPU`, `Drawing`, `Sketch`, `Sketch + drawing`, `Jobs` or `Page`. When no bar passes the mark, it reads `Held back by: outside the engine`. The rest of the page's code, or the browser, then holds the frame back.

### The add-ons' rows

A feature that an add-on declares with `settings`, `budget`, `gpu` or `memory` gets one row in the Steps tab, such as `water  gpu 0.42 ms  reflectionEvery 1  budget 1.7 of 1.7 ms`. The row names the feature, its one GPU timing scope, its own settings, its budget and the memory that it reports. The budget shows now and at full quality. A feature names its GPU scope with the render passes that carry its work, and the overlay adds up their time.

A feature whose work records inside a pass of the engine's own reads `gpu not measured`. On WebGL2 no pass is timed alone, so every feature reads that. [Add-on feature descriptions](features.md#stats) explains the figures.

### Figures that the browser gives

The frame rate, the work bars, the engine's and the GPU's memory and the counts show in every browser that runs the engine. The page's JavaScript heap comes from `performance.memory`, and the whole page's memory from `performance.measureUserAgentSpecificMemory`. Some browsers have neither. Where the browser lacks one, the overlay leaves it out, and the memory total adds up what it lists.

Where the GPU path has no timer queries, the GPU bar reads `not measured` and stays empty.

### Frame figures in the sketch

`debug.frameStats()` gives the sketch the engine's figures that the overlay shows. Each figure per frame is a mean over the frames of the last window, about half a second of presented frames. The figures change when a window ends. Only the page can measure its JavaScript heap and its memory, so those figures show only on the overlay. The counts of triangles and objects arrive late where the GPU culls on WebGPU, as [Triangles and objects](#triangles-and-objects) explains. [FrameStats](reference/stats.md#framestats) lists every figure. Its `materials` figure counts the places of the table of materials in use, as `engine.measure` does, so a sketch can show that a change made no new material.

```ts
export default defineSketch(({ debug, page, time }) => {
  debug.stats(true);
  let next = 5;
  return {
    onUpdate() {
      const stats = debug.frameStats();   // allocates nothing, so it can run every frame
      if (stats.frames > 0 && time.now >= next) {
        next = time.now + 5;
        // JSON gives a copy that keeps this window's figures, for the page to log or upload.
        page.post('stats', JSON.parse(JSON.stringify(stats)));
      }
    },
  };
});
```

The figures are timed in [stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/stats.ts).

### Triangles and objects

The engine counts every draw of every pass on the thread that draws. That covers shadow maps, the depth prepass, the passes that shade and the passes of post effects. three.js's `renderer.info` counts triangles the same way, so the two figures compare.

- A draw of triangles adds its vertices or indices over 3, times its instances. A draw of lines adds no triangles.
- A draw adds its instances to `objects`. So an object counts once in each pass that draws it. A box that casts shadows into 4 cascades counts 5 times, and 6 with the depth prepass. Each part of a mesh with several materials counts once, because each part is an object of its own.
- Where the GPU culls on WebGPU, only the GPU knows how many objects it drew. The engine copies those counts back from the GPU on one frame in eleven. It does so while the overlay's card is open, and after the sketch's first call of `debug.frameStats()`.
- A development build copies them back in any case, so that it can warn about copies that the culling shader drops. The counts arrive a few frames late, and each frame adds the newest of them. Until they arrive, the WebGPU figures count only the draws that the CPU issues.
- A device that draws directly culls on the CPU, as [Culling](../concepts/culling.md#how-each-path-culls) explains. It issues a draw for each group of objects that it keeps, with the instance count that it found. So it knows the triangles and objects at once, with no counts to wait for. The figures on that path never read as zero while the scene draws.
- So in a production build where the GPU culls, `engine.measure` counts only the draws that the CPU issues. That changes once the card is open or the sketch has called `debug.frameStats()`. A scene that the GPU culls can then show almost no triangles. Call `debug.frameStats()` once in the sketch to count them all, at the cost that [Cost](#cost) gives.

### Memory figures

| Figure | Where it comes from |
| --- | --- |
| `Engine` | The size of the engine's WebAssembly memory, which every engine thread shares. It holds the scene and grows as the scene needs, up to the memory maximum |
| `GPU textures` | The GPU bytes of every texture and render target that the engine holds, as `gpuTextureBytes` gives them |
| `GPU buffers` | The GPU bytes of every buffer that the engine holds, as `gpuBufferBytes` gives them |
| `JS heap` | The JavaScript heap of the page's own thread, from `performance.memory`, where the browser gives it |
| Whole page | The memory of the whole page and its workers, from `performance.measureUserAgentSpecificMemory`, where the browser gives it |

The memory bar's parts add up to the total beside `Memory`. The whole page's figure is not that total, so it has its own line. Beside the browser's figure, the overlay gives the figure with the shared memory counted once.

`measurePageMemory()` from `@null3d/engine/stats` takes one measurement the same way, for a page that wants the browser's own breakdown. Until the first one ends, the line reads `measuring`. The page asks for one measurement at a time. If the browser never answers, the line hides. The page's meters are in [page-meters.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/debug/page-meters.ts).

<details>
<summary>Technical details: how the page measures its memory</summary>

The browser counts a shared memory once for each thread that holds it. Every engine thread holds the engine's WebAssembly memory, so the browser's figure counts it many times. The browser answers once every worker has run the measurement, or after about a minute.

While a measurement runs, the engine's idle job workers leave the job loop to run it, so it does not wait on them. They still come back for frame jobs and background tasks.

Chrome can take many seconds to answer. The workers go on resampling a loaded model's clips meanwhile, so a load does not wait for the answer. When no answer comes within two minutes of the first request, the page asks no more for the rest of its life. An answer that comes later still shows.

</details>

### Memory by system

`Memory by system` is a development build's list of each engine table and allocator. Each row gives three figures: the bytes that the area uses, reserves and has used at most. Each figure's tooltip gives its exact bytes.

The register runs only while the card is open, and only in a development build, so a production page pays nothing for it. The figures name faults that a single memory total hides: a table that keeps a high-water mark after a scene shrinks shows in its peak, and an arena that grew for a frame shows the same.

<details>
<summary>Technical details: the tables of Memory by system</summary>

The rows cover the scene's own rows and world output, the instance batches, the grid cells, the level table and the frame builder's bucket-key scratch. After them come the shadow casters' table, the other draw tables, the upload arenas, the recorded draw lists and the animation table.

</details>

### GPU memory

The thread that draws keeps two running totals of the GPU memory that the engine holds. It adds an object's bytes when it creates the object, and takes them away when it frees it. So the figures cost nothing to read, and nothing walks the scene to find them.

- `GPU textures` counts the scene's textures, the render targets and their multisampled copies, and the depth and shadow maps. It also counts the targets of post effects, the environment's maps and color grading tables, and the textures that copies and mip levels pass through.
- `GPU buffers` counts vertices and indices, instance rows, uniforms and storage, and the buffers of GPU culling and indirect draws. It also counts upload staging and the readbacks of GPU timings and culled counts.

A texture counts every mip level of every layer, as the GPU stores it. A compressed texture counts whole blocks of texels, a multisampled target counts each sample, and 24-bit depth counts 4 bytes per texel. The figures have these limits:

- They count the size that the engine asks for. A driver may round an object up to its own alignment, and no browser reports that.
- The canvas's own image belongs to the browser, so the figures leave it out.
- They also leave out a texture that lives only during one step, such as a capture's target.
- A phone's tiled GPU may keep a multisampled target in its tile memory alone. The figure still counts it.

### Cost

- With the overlay hidden and no call of `debug.frameStats()`, the figures cost the frame almost nothing. The engine's threads write them anyway, for `engine.measure`. The counts of triangles and objects add a few operations per draw call.
- With the card closed, the overlay costs nothing more. Its header reads the frame rate from the frame intervals that the engine records anyway. It times nothing on the GPU, reads nothing back and measures no memory.
- While the card is open, the engine times one frame in eleven on the GPU, as `engine.measure` does. On WebGPU it also copies the counts of the culled draws back on those frames. The sketch thread publishes the memory of textures and meshes in the first frame that samples, then every eighth frame. The thread that draws copies its two GPU memory totals each frame, and the page measures its own memory. Closing the card stops all of it.
- While `engine.measure` runs, the sketch thread publishes the memory of textures and meshes in every frame. The thread that draws copies its totals in every frame too. That costs the frame a few calls into the engine core, and it stops when the measurement ends.
- The sketch's first call of `debug.frameStats()` turns the same sampling on for the rest of the engine's life. Reading the figures allocates nothing, so a sketch can call it every frame. The engine's allocation benchmark checks it in every frame.
- The overlay's code downloads at its first showing, and the figures' code at the first call of `debug.frameStats()` or the overlay's first showing. Pages that never call them download neither.
- Both work in every build, production builds included. A development build's figures include the cost of its development checks, so read frame times from a production build ([Measure fairly](../guides/performance.md#measure-fairly)).
- The overlay lives in a shadow root with its own style sheet, so the page's styles do not change it. It works under a Content Security Policy without `'unsafe-inline'`.

### The same overlay for another engine

`@null3d/engine/stats` exports the overlay's panel, its figure types, a text layout of the figures and the page's meters. A page that draws with another engine, such as three.js, shows its own figures in the same panel. The same code measures both engines' page figures, so a comparison of the two stays fair. The [battle comparison](https://github.com/null3d-engine/null3d/tree/main/examples/compare/battle) shows the panel over its three.js half.

`new StatsPanel(canvas, options)` puts the panel over the canvas's top-right corner, as the engine puts its overlay. Its header button opens and closes the card. The option `collapsed: true` starts it closed. The option `corner: 'bottom-right'` puts it over the canvas's bottom-right corner.

The callback `onToggle` tells the page when it opens or closes, so the page measures its costly figures only while the card is open. [StatsPanel](reference/stats.md#statspanel) lists every call.

The panel judges the figures against the engine's own target: 60 frames a second, or the display's refresh rate where that is lower. A page that sets null3D's `targetFps` to another rate passes the same highest target as `maxTargetFps`, in `showRate` and in `frame`. A figure that the page does not know is `null`, and the card leaves it out.

```ts
import { PageMemorySampler, StatsPanel } from '@null3d/engine/stats';

const pageMemory = new PageMemorySampler();
const panel = new StatsPanel(canvas, {
  collapsed: true,
  onToggle: (collapsed) => (collapsed ? pageMemory.stop() : pageMemory.start()),
});

// Call it four times a second with the figures that your own frame loop collected.
panel.follow();
panel.update(
  { heading: 'three.js WebGLRenderer', presentedFps, cpuMs, drawCalls, triangles },
  { refreshHz: 60, gpuTimer: false, mode: 'one-thread', bothSteps: 'main' },
);
```

The [battle comparison's stats helper](https://github.com/null3d-engine/null3d/blob/main/examples/lib/stats-three.ts) builds these figures for three.js.

`statsText(figures)` lays out the same figures as lines of text, for a page that prints them in an element of its own or in a log.

## Frame measurement

`engine.measure(seconds)` on the page measures the running engine for that many seconds. It returns a `FrameMetrics` object. That holds CPU time per frame by thread and step, GPU time per frame and per pass, frame rates, uploads and draw calls. It also holds memory, the material table's places, texture memory, load times and the frame rates of each second.

Each figure that varies from frame to frame comes as `Percentiles`: the median, the 95th and 99th percentiles, the mean and the number of frames.

Each thread writes a few numbers per frame into a buffer that the page reads, so a measurement costs the frame almost nothing. GPU timing runs only while the page measures or the stats overlay samples, and only on one frame in eleven. The engine tracks every frame that the GPU finishes, all the time, because it holds new frames back while two are unfinished. The [FrameSummary reference](reference/stats.md#framesummary) lists the frame's figures, and the [FrameMetrics reference](reference/stats.md#framemetrics) lists the measurement's own.

[Performance guide](../guides/performance.md#measure-fairly) explains how to measure fairly.

### Example: measure a running scene

```ts
import { createEngine } from '@null3d/engine';

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const engine = await createEngine({ canvas, sketch: new URL('./sketch.ts', import.meta.url) });
await engine.firstFrame;
// Let the browser optimize the per-frame code before you measure.
await new Promise((resolve) => setTimeout(resolve, 5000));
const stats = await engine.measure(10);
console.log(`busiest thread: ${stats.cpuMs.median.toFixed(2)} ms per frame`);
console.log(`presented ${stats.presentedFps.toFixed(1)} frames per second`);
for (const part of stats.gpuPassMs ?? []) {
  console.log(`GPU, ${part.name}: ${part.ms.median.toFixed(3)} ms`);
}
```

The measured figures are in [frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts), and the [comparisons' helper](https://github.com/null3d-engine/null3d/blob/main/examples/lib/compare.ts) calls `engine.measure` for the two engines.

### Limits

`limits` gives what the scene takes of each [fixed limit](../concepts/quality-presets.md#fixed-limits) of its quality preset, as the last frame of the measurement left it. It is null when no frame ran during the measurement. A test can check that a scene stays within the limits, and that none of them lowered its quality:

```ts
const { limits } = await engine.measure(1);
if (!limits) throw new Error('no frame ran during the measurement');
for (const cost of [limits.textures, limits.geometry, limits.shadows, limits.pixels]) {
  expect(cost.used).toBeLessThanOrEqual(cost.limit);
  expect(cost.cut).toBe(false);
}
```

| Cost | What it counts |
| --- | --- |
| `textures` | The GPU bytes that `textures.residentBytes` counts, without the targets of render passes |
| `geometry` | The GPU bytes of every mesh: vertices, indices and morph deltas |
| `shadows` | The GPU bytes of the directional lights' shadow map and of the atlas of spot and point lights |
| `pixels` | The pixels of the canvas |

Each cost has four fields. `used` is what the scene takes. `asked` is what it would take without the limit, and `limit` is the most that it may take, or `Infinity` for no limit. `cut` is true while the scene draws with less than it asks for, to stay within the limit.

`asked` counts content alone, and `used` counts everything that is in GPU memory. So `asked` can be the smaller of the two: the buffers of the meshes keep room to grow, texture arrays keep free layers, and a texture that the scene let go stays for some frames.

A model that [downloads finer levels later](assets.md) can wait for room under the geometry limit. `geometry.asked` then counts the level that waits, and `cut` is true. It cannot count the levels after that one, because the model asks for them only once this one draws. The geometry figure leaves out the tables that a mesh's cluster tree adds, which the overlay's GPU buffers count.

### Texture memory

`textures` gives the GPU memory of the scene's textures, in bytes, as the last frame of the measurement left it. It is null when no frame ran during the measurement, as in a hidden tab, because the figures would then be old. A test can check that a scene stays under its texture budget:

```ts
const { textures } = await engine.measure(1);
if (!textures) throw new Error('no frame ran during the measurement');
expect(textures.residentBytes).toBeLessThan(96 * 1024 * 1024);
```

| Figure | What it counts |
| --- | --- |
| `usedBytes` | Every texture that the scene holds, with each mip level that the GPU holds: images, data, KTX2 files, light maps, environment maps and grading tables |
| `residentBytes` | `usedBytes`, the free layers of the [texture arrays](textures.md#texture-arrays), and an array's old GPU texture until the next frame frees it. The texture memory budget counts this figure, as `quality.textureMemory.bytes` does |
| `budgetBytes` | The budget: the quality setting `textureMemoryMiB` in bytes, or `Infinity` on Ultra on desktops |
| `kinds.maps` | The 2D maps of `usedBytes`: images, data, KTX2 files and light maps |
| `kinds.environment` | The cube textures of `usedBytes`: environment maps, cube backgrounds and the sky's light |
| `kinds.volumes` | The 3D textures of `usedBytes`, such as color grading tables |
| `gpuBytes` | Every texture that the engine holds on the GPU, as the overlay's `GPU textures` line counts it: the scene's textures, render targets, shadow maps and the textures of render passes. The browser makes the canvas's own drawing buffer, so no figure counts it |

The figures have these limits:

- No figure splits the maps by material slot, such as base color or normal maps. One texture can fill several slots of several materials, so a texture has no slot of its own. Sum `texture.bytes` over the textures that you give each slot instead.
- A texture counts once a frame gives it room on the GPU. This can come before its texels upload, so wait for `engine.texturesResident` before a measurement that judges a budget.
- A texture whose largest levels the budget dropped counts at its smaller size ([GPU memory](textures.md#gpu-memory)).
- While a texture loads levels again at another size, the GPU holds it at both sizes, and every figure counts both. The old size stops counting when the new levels take its place, a frame after they arrive. The budget sees the same bytes, so the figure that a test checks is the one that the budget compares.
- `gpuBytes` comes from the thread that draws, a frame or two apart from the other figures. Compare it with them only while the scene's textures stay still.
- That thread draws each frame after the sketch thread computes it. So a short measurement on a slow GPU can get the other figures and no frame drawn, and `gpuBytes` is then null.
- `gpuBytes` also counts the engine's own short-lived textures, so it can move by a few tens of kilobytes between measurements of a still scene. On WebGL2 it also counts the spare texture through which the GPU makes mip levels. That texture is as large as the largest image of its format, and it stays after the textures that used it go.

The figures are 64-bit numbers, so a total above 4 GiB keeps its value.

### GPU time

`gpuMs` and `gpuPassMs` need GPU timer queries. Some WebGPU devices offer timestamp queries. On WebGL2, most desktop browsers offer `EXT_disjoint_timer_query_webgl2` and most phones do not; there `gpuMs` covers the frame as a whole, and `gpuPassMs` is empty. Without timer queries both are null.

`gpuMs` is the latest pass end less the earliest pass begin. A tile GPU overlaps the spans of its passes. Each pass's figure in `gpuPassMs` is therefore what it adds to the frame: its end less the latest end of the passes before it. Where a pass began while those still ran, the figure starts at their latest end. The copies, the passes, any `later passes` and `between passes` cover `gpuMs` when the browser timed every pass. `between passes` holds the gaps between passes and the start mark's own time. A pass that the GPU left untimed is left out. In a run that samples passes in turns, the first pass of each turn is left untimed on purpose, so the parts leave it out.

A browser gives no period for its timestamps. So `gpuStepMs` finds the step between them as the greatest common divisor of the offsets that the timer reads back. It is null when they look exact.

Start Chrome with `--enable-webgpu-developer-features --disable-dawn-features=timestamp_quantization` to turn off its timestamp rounding.

`gpuPassMs` splits `gpuMs` into the parts of the frame, in the order the GPU runs them. Each pass is named by what it draws for, so a figure belongs to a named pass and not to the slot that it happened to land in:

| Part | What it is |
| --- | --- |
| `copies` | Copies recorded before the frame's first pass, where the browser times them |
| `compute` | The compute passes that the browser times together, such as the culling passes on WebGPU |
| `shadow cascade 1`, `shadow tile 2`, `shadow hero` | A shadow pass, by what casts into it |
| `opaque`, `transparent`, `final` | The camera's passes, by what they draw |
| `bloom 0`, `ambient occlusion 2`, `depth of field 1` | A step of a post effect, by its place in the effect's chain |
| `between passes` | The gaps between passes and the start mark's own time, in a frame of more than one pass where the browser times every pass |

A pass's figure is the time it adds to the frame. A tile GPU can begin a pass while the passes before it still run. The figure starts at the latest end of the passes before it instead. The `later passes` figure is added after the timed passes in the same way. So the parts of a frame cover its time when the browser timed every pass.

A pass whose role has a place among the passes of that role, such as a shadow cascade, prints it. A role without a place, such as `final`, prints only its name. A pass whose role is the same in each frame keeps its name where the number of passes before it changes.

A pass that skips frames, such as a shadow map that is kept, has figures of the frames where it ran alone. To see what it adds to a frame, multiply its mean by `ms.count / stats.gpuMs.count`, the share of the timed frames where it ran. The timer times each pass of a frame one by one, up to sixty-four passes. Any passes after them share one figure, named `later passes`, which is what they add to the frame.

These figures time the GPU's work only. Work that the browser does outside the passes shows in `gpuLatencyMs` and in the frame rates.

## Related pages

- [Performance guide](../guides/performance.md#measure-fairly): how to measure a scene fairly.
- [Debug drawing and views](debug.md): lines, debug views and the in-page inspector.
- [Add-on feature descriptions](features.md#stats): a feature's own figures in the overlay.
- [Render graph](../concepts/render-graph.md): the passes that the graph dump lists.

## API reference

[The API reference](reference/stats.md) lists every export of this page with its type and description. The engine's doc comments make it.

The `debug.stats` and `debug.frameStats` members are on the [Debug interface](reference/debug.md#debug).
