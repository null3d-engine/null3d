---
id: api/debug
title: Debug drawing and stats
summary: "debug.line, box, sphere, arrow, axes, grid, frustum, light and skeleton; the stats overlay, debug.frameStats and @null3d/engine/stats; engine.measure and its figures; debug.view, the ?view switch and add-on views; debug.shadowCamera; the in-page inspector and engine.inspect."
---

# Debug drawing and stats

Debug drawing shows where things are in the scene: lines, boxes, spheres, arrows, axes, grids, camera frustums, lights and skeletons. Debug views draw the whole scene with one debug shading, such as its normals, its wireframe or its shadows. The overlay of `debug.stats` shows the engine's frame figures over the top-right or bottom-right corner of the canvas, and `debug.frameStats` gives them to the sketch. On the page, `engine.measure` measures the running engine.

The debug calls are in [frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

## Debug drawing

![A grid, a box, a sphere, two sets of axes, an arrow, a line, a camera frustum and a light, drawn as thin lines over a small scene.](../images/api/debug/debug-shapes.webp)

Debug drawing.

```mermaid
flowchart LR
    calls["ctx.debug calls<br/>in onUpdate"] --> points["The frame's points:<br/>64-bit positions and colors"]
    points --> relative["The core moves each point<br/>relative to the camera"]
    relative --> pass["One draw of every line,<br/>after the opaque objects"]
```

`ctx.debug` draws lines into the scene for one frame. Call it in `onUpdate` in every frame that needs the drawing. Each call adds the lines of its shape.

<details>
<summary>Technical details: how the lines draw</summary>

When the frame draws, the engine moves each point relative to the camera in 64-bit floats. Then it draws every line in one call, after the opaque objects. So lines stay precise far from the origin, as objects do, and objects in front of a line hide it. The extra frame that [hold mode](../guides/testing.md#hold-mode) draws for a pass that reads the frame before runs no `onUpdate`, so it draws the lines of the last `onUpdate` again.

</details>

```ts
export default defineSketch(({ scene, materials, geometry, debug }) => {
  const sun = scene.createDirectionalLight({ direction: [-1, -2, -1] });
  const crate = scene.createMesh({
    mesh: geometry.box(),
    material: materials.standard({ color: '#e8554e' }),
    dynamic: true,
  });
  const lookout = scene.createPerspectiveCamera({ position: [6, 2, 0], target: [0, 0, 0], far: 20 });
  return {
    onUpdate() {
      debug.grid(10, 10);
      debug.axes(crate);                                   // follows the crate as it moves and turns
      debug.box([-0.6, -0.6, -0.6], [0.6, 0.6, 0.6], '#ff0000');
      debug.arrow([0, 2, 0], [1, 0, 0], 1.5);
      debug.frustum(lookout);
      debug.light(sun, { position: [0, 3, 0] });
    },
  };
});
```

| Call | What it draws | Default color |
| --- | --- | --- |
| `line(from, to, color)` | A line between two points | Yellow |
| `box(min, max, color)` | The 12 edges of a box that lines up with the world's axes | Yellow |
| `sphere(center, radius, color)` | Three circles around the center, one in each plane of the world's axes | Yellow |
| `arrow(origin, direction, length, color)` | A line from `origin` with a head at its tip, 1 meter long unless `length` says otherwise | Yellow |
| `axes(target, size)` | The x, y and z axes, at a position or on an object, 1 meter long unless `size` says otherwise | Red, green and blue |
| `grid(size, divisions, options)` | A square grid on the horizontal plane, `size` meters wide, with `divisions` cells along each side: 10 meters and 10 divisions by default | Gray, darker through the center when `divisions` is even |
| `frustum(camera, color)` | The near and far planes of a camera's view, and the edges between them | Orange |
| `light(light, options)` | A directional light: a square that faces the light, and an arrow in the direction its light travels | The light's color |
| `skeleton(object, color)` | The joints of an animated object: a line from each joint of a skin to its parent joint | Blue at the joint, green at its parent |

`grid` takes `center`, `color` and `centerColor`, gray (`'#888888'`) and darker gray (`'#444444'`) by default. `light` takes `position`, `size` in meters (1 by default) and `color`.

Colors take the same forms as material colors: a hex string such as `'#ff0000'`, a number such as `0xff0000`, or three linear components from 0 to 1. Positions are in world space, in arrays such as `[x, y, z]` or typed arrays.

### Objects and cameras

`debug.axes(object)`, `debug.frustum(camera)`, `debug.light(light)` and `debug.skeleton(object)` draw at the object's place in the frame that draws them. A skeleton takes the pose that the frame's [animation](animation.md) step gave its joints. A light draws where it stands unless its `position` option gives another place, which suits a directional light, whose position does not change its light. They wait until the engine has updated the frame's transforms and poses, so they never trail a moving object by one frame.

A camera's frustum takes the shape of the canvas, as its view does.

### Release builds

Debug drawing works in development builds only. In a production build, every drawing call and `debug.view` do nothing. The build holds neither the drawing code nor the shaders of the lines and the views. The calls themselves still run.

So work that only feeds debug drawing still costs time: wrap it in `if (import.meta.env.DEV)`, which Vite sets to false in production builds. The stats overlay and `debug.frameStats` work in every build.

### Limits

- Lines are one pixel wide on every GPU, because WebGPU draws lines no wider. For wide lines, use [lines](lines.md).
- Lines test depth: an object in front of a line hides it.
- A frame draws at most 131,072 lines. The engine leaves out the lines after that, and warns once in the console.
- A frame without debug drawing runs no debug pass, uploads nothing and allocates nothing.

## Debug views

```mermaid
flowchart LR
    view["debug.view('normals')"] --> core["Every mesh's pipeline<br/>takes the debug shading"]
    core --> frame["The next frame draws the view,<br/>clears to black, no tone mapping"]
```

`debug.view(name)` draws every mesh with one debug shading in place of its material, from the next frame on. `debug.view('lit')` draws the materials again.

```ts
export default defineSketch(({ debug, input }) => {
  const views = [
    'lit',
    'normals',
    'depth',
    'overdraw',
    'wireframe',
    'shadows',
    'motion',
    'levels',
  ] as const;
  let shown = 0;
  return {
    onUpdate() {
      if (input.wasPressed('KeyV')) {
        shown = (shown + 1) % views.length;
        debug.view(views[shown]);
      }
    },
  };
});
```

| View | What it shows |
| --- | --- |
| `'lit'` | The materials' own shading, as without a debug view |
| `'normals'` | Each surface's normal in world space as a color: x as red, y as green and z as blue, each from -1 to 1 as 0 to 1 |
| `'depth'` | The distance from the camera as a gray: white at the near plane, black at the far plane. A perspective camera's distance takes a logarithmic scale, so near and far objects both show. An orthographic camera's scale is linear |
| `'overdraw'` | Light that each surface adds to the pixels it covers, with no depth test. Bright pixels are covered many times, so they cost the most shading. The [8-bit path](../concepts/color-management.md#the-8-bit-path) adds the light after the sRGB encoding, so layers brighten faster there |
| `'wireframe'` | The edges of each triangle as lines one pixel wide, in the material's color |
| `'shadows'` | How much of the main directional light's shadow falls on each surface, as a gray: black in full shadow, white in full light. The gray is the factor that lit shading multiplies the sun's light by. A surface that faces away from the sun is black, as no sunlight reaches it. A surface that receives no shadows, or whose material takes no light, is white |
| `'motion'` | How far each pixel's surface moved on the screen since the last frame, the camera's move included, as a color. The hue gives the direction: red to the right, yellow-green downward, cyan to the left and violet upward. The brightness gives the length, full at 16 pixels. A still pixel is black. Moving objects, instance batch rows, skinned and morphed meshes and the vertex offsets of custom materials all show their motion. See-through surfaces show the motion of what lies behind them |
| `'levels'` | One color for each [level of detail](../concepts/lod.md) that a draw picks: blue for the base mesh, then green, yellow, orange, red, purple and cyan for the first six lower levels, and gray for every level past them. Where two levels hand over in a fading band, a dither mixes the two colors. A source that the size rule or a draw range hid draws at its base level in a striped magenta marker, so the view shows what the culling dropped instead of a hole |

- A debug view clears to black and hides the background texture. It uses no tone mapping and no exposure, so its colors reach the canvas as the table gives them. The motion view colors every pixel, the background too, and a background that the camera's turn moves shows that motion.
- The motion view shows the engine's motion vectors, which [the render graph](../concepts/render-graph.md#motion-vectors) explains. While it shows, the engine keeps the last frame's transforms and skinning results on the GPU. In other frames it keeps nothing and draws no motion pass. In [hold mode](../guides/testing.md#hold-mode) the engine draws the frame before the held one too, so the held frame shows one step of motion.
- The shading views ignore what a material changes: maps, vertex colors, alpha, blending, depth options and custom shaders, vertex offsets included. A mesh keeps its place and the faces it culls.
- The first frame of a view builds its GPU pipelines, so objects can be missing from a few frames after a change.
- The wireframe view keeps an edge list for each mesh once it has shown, which takes twice the GPU memory of the mesh's triangle indices.
- The levels view reads the level of each draw from the culling that picks it. Each level is a bucket of its own, so the view needs no shader for each material. Its first frame builds the pipelines that carry the level code, so the levels can be missing for a few frames after a change.
- `debug.cullingSpheres(true)` draws the bounding sphere that culling tests for each of the first 128 objects whose mesh has levels, until `debug.cullingSpheres(false)`. Use it beside the levels view to see why the size rule hid a copy.
- It reads the mesh's own sphere around the object's origin, so it does not draw the sphere that `setBounds` gave an object. Instance batch rows draw no sphere. `debug.cullingSpheresDrawn()` gives the spheres that the last frame drew, which is zero while the switch is off, so a page can tell that the switch drew them rather than nothing.
- Debug views work in development builds only. In a release build, `debug.view` does nothing, and the build holds none of the views' shaders or drawing code. A few small parts stay, because the engine shares them: the scene's traversal of objects whose meshes have levels, and the culling's level code. Together they add about 2.4 KB after Brotli to a single-threaded build, and less to a pipelined one. In a development build, a name that the engine does not know, and that no add-on feature registers, fails with [E1213](../errors/E1213.md).

![Copies of one mesh at growing distances, each in its level's color: blue, green, yellow and orange.](../images/api/debug/levels-view.webp)

The levels view.

### The view from the address

`?view=<name>` picks any debug view on any page, as `?stats` does: in development builds, and in a production build only when the Vite plugin's `urlSwitches` option is on. The views themselves draw in development builds only, as the section above says. A person, or `bunx @null3d/cli shot --page '/your-page?view=levels'`, can then see any demo's levels with no code change. A name that no view has draws the materials.

The [forest demo](https://github.com/null3d-engine/null3d/tree/main/examples/forest) shows its levels with `?view=levels`.

### Views from add-ons

An add-on adds a view of its own through the `debugViews` field of its [feature description](features.md#the-fields). Each view gives its name and a `set` callback, which hears when the view starts and stops. The add-on draws the view itself, with its own materials or its own debug drawing. Picking an add-on's view clears the engine's own view, so the two never draw together.

A name that no feature has registered yet clears it too. A view's name must not name one of the engine's views, and each name belongs to one add-on. The [water demo](https://github.com/null3d-engine/null3d/tree/main/examples/water) registers a view of its own, which `?view=water-bounds` shows.

```ts
host.add(
  defineFeature({
    name: 'terrain',
    debugViews: [
      {
        name: 'terrain-blocks',
        set: (active) => {
          blocks.watchLevels(active);
        },
      },
    ],
  }),
);
```

### Watch the shadow cascades from elsewhere

`debug.shadowCamera(camera)` places the main directional light's [shadow cascades](../concepts/shadows.md) from another camera. The active camera still draws the frame. Keep the active camera still, and move and turn the other one as a player would. In the `'shadows'` view, a shadow edge that crawls or shimmers then shows at once.

Nothing else in the frame moves. `debug.shadowCamera()` with no camera places the cascades from the active camera again.

```ts
export default defineSketch(({ scene, debug, time }) => {
  const player = scene.createPerspectiveCamera({ position: [0, 2, 8], target: [0, 0, 0] });
  const watcher = scene.createPerspectiveCamera({ position: [0, 2, 8], target: [0, 0, 0] });
  scene.setActiveCamera(watcher);
  debug.shadowCamera(player);
  debug.view('shadows');
  return {
    onUpdate() {
      player.setPosition(Math.sin(time.now * 0.2) * 0.05, 2, 8);  // a slow sway
    },
  };
});
```

The cascades keep their boxes and their split distances from the other camera's view, so they fall where they fall in that camera's own frames. In a release build the call does nothing.

## Stats overlay and frame figures

```mermaid
flowchart LR
    threads["Each engine thread writes<br/>a few numbers per frame"] --> buffer["The frame figures buffer"]
    buffer --> header["The overlay's header:<br/>the frame rate"]
    buffer --> card["The overlay's card:<br/>four tabs of figures"]
    buffer --> sketch["debug.frameStats()<br/>in the sketch"]
    page["The page's own meters:<br/>heap, page memory"] --> card
```

The stats overlay sits over the top-right corner of the canvas, or over its bottom-right corner when the `corner` option asks. Its header is a button with a ring gauge and the frame rate, such as `58 fps`.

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

The card's height stops at the room on screen beside the header, and the figures under its tabs scroll past that. The header of the card and its tabs always show. The room is the screen's, so a card over a small canvas can run past the canvas onto the page. Only the header button, the card's two symbols, its tab buttons and figures that scroll take the pointer.

Drags anywhere else on the overlay reach the canvas.

### The card

The card is 360 pixels wide and takes its height from the tab that shows, so a short tab leaves no empty card. Switching tabs can therefore make the card taller or shorter. Four tabs show one section at a time: `Frame`, `Memory`, `Steps` and `Systems`.

A click on a tab shows it, the arrow keys move between tabs, and Home and End go to the first and last. The card's own header keeps these figures in view on every tab: the mode's symbol, the display's symbol, the display's refresh rate and the target with its interval, such as `120 Hz ≥60 fps · 16.7 ms` (or `60 fps · 16.7 ms` where the target is the display's full rate).

| Tab | What it shows |
| --- | --- |
| `Frame` | One work bar per engine thread and one for the GPU, against the target. Below them, the `Held back by` line below the target rate and the counts of draw calls, triangles and objects per frame. The last line names the GPU path, the quality preset and the render scale |
| `Memory` | The engine's memory, the GPU's textures and buffers, and the page's JavaScript heap, as one bar with a legend. Under it, the memory of the whole page and its workers, as the browser counts it |
| `Steps` | One row for each add-on feature that reports figures: its name, its GPU time beside it, and under them its settings, its budget and its memory. Then one row for each pass of the frame that the GPU timed, such as `opaque` or `bloom 2`, with its GPU time per frame |
| `Systems` | Development builds only: one row for each engine table and allocator, with the bytes that it uses, reserves and has used at most. A build that reports none says so |

The overlay updates every tab on each refresh, so a tab shows current figures the moment it is chosen. It gathers nothing extra for a tab that does not show: the figures come from the frame records that the engine writes anyway and from the same GPU timing pass, whichever tab is open.

### The target

The overlay judges each frame against the engine's own [target frame rate](../concepts/quality-presets.md#the-target-frame-rate): the one that the preset check and the quality governor defend. It is the display's refresh rate, at most 60 frames a second, unless the page's `targetFps` option asks for more. The `?fps=` switch caps it too. The engine still draws at the display's full rate when the GPU allows it.

So on a 120 Hz display the card reads `120 Hz ≥60 fps · 16.7 ms`: the engine draws up to 120 frames per second and defends 60. With `targetFps: 'display'`, the same card reads `120 fps · 8.3 ms`.

The display symbol is a button whose tooltip explains the figures, as the mode's symbol does.

### The work bars

Each thread has its own bar, because the threads run at the same time. The bars come in this order: `Sketch`, `Drawing`, `Jobs`, `Page`, then `GPU`. A thread that the engine's thread mode does not run has no bar. Every bar spans twice the target's interval, so the target's dark mark sits in the middle of each.

Where the display refreshes faster than the target, a faint second mark shows the display's interval, such as 8.3 ms at 120 Hz. Each bar is colored by who did the work:

- Your code: the sketch's own callbacks, the `update` phase.
- Engine: every other phase on the thread, such as commands, culling, recording, uploads and replay.
- GPU: the GPU's time, from one frame in eleven.

A bar stacks parts only where the parts add up to the time beside it. A thread's phases run one after another, so they stack. The `Jobs` bar shows the slowest job worker, with the count of job workers that run beside its name, such as `Jobs ×6`.

The engine starts job workers only as the work grows, so a small scene shows no `Jobs` bar. The job workers share one step of the frame, and the frame waits for the slowest of them. So a sum or a mean would mislead.

### The thread modes

The first symbol is a button whose tooltip explains the mode. The tooltip shows while the pointer is on the symbol or the symbol has the keyboard's focus, and a tap shows or hides it.

| Mode | Symbol | Bars |
| --- | --- | --- |
| Pipelined (the default) | Three staggered bars | The sketch worker prepares one frame while the render worker draws the one before. Each thread has its own bar, and each must fit the target on its own |
| Low latency | A clock | One thread prepares and then draws each frame. One bar, `Sketch + drawing`, stacks your code, the engine's sketch steps, then the drawing, and must fit the target |
| Single thread | A clock | Without shared memory, the page's thread prepares and draws each frame. It shows as one `Sketch + drawing` bar too |

### The colors

A work bar's parts are blue for your code, purple for the engine's work, and green for the GPU. The memory bar keeps those meanings: purple for the engine's memory, green for the GPU's textures and buffers, and blue for the page's JavaScript heap. The chrome is amber: the active tab's underline, the header's border and the whole-page note's dot mark it.

A work bar's time is green below 80% of the target's interval, amber up to the interval, and red past it. The ring gauge in the header fills with the frame rate as a share of the target. It is green from 90% of the target, the share that a preset must hold in the preset check. It is amber from 75%, and red below.

### Held back by

While the frame rate is below 90% of the target, a line under the GPU bar names the bar furthest past the target's mark: `Held back by: GPU`, `Drawing`, `Sketch`, `Sketch + drawing`, `Jobs` or `Page`. When no bar passes the mark, it reads `Held back by: outside the engine`. The rest of the page's code, or the browser, then holds the frame back.

### The add-ons' rows

A feature that an add-on declares with `settings`, `budget`, `gpu` or `memory` gets one row in the Steps tab, such as `water  gpu 0.42 ms  reflectionEvery 1  budget 1.7 of 1.7 ms`. The row names the feature, its one GPU timing scope, its own settings, its budget and the memory that it reports. The budget shows now and at full quality. A feature names its GPU scope with the render passes that carry its work, and the overlay adds up their time.

A feature whose work records inside a pass of the engine's own reads `gpu not measured`. On WebGL2 no pass is timed alone, so every feature reads that. [Add-on feature descriptions](features.md#stats) explains the figures.

### Figures that the browser gives

The frame rate, the work bars, the engine's and the GPU's memory and the counts show in every browser that runs the engine. The page's JavaScript heap comes from `performance.memory`, and the whole page's memory from `performance.measureUserAgentSpecificMemory`. Some browsers have neither. Where the browser lacks one, the overlay leaves it out, and the memory total adds up what it lists.

Where the GPU path has no timer queries, the GPU bar reads `not measured` and stays empty.

### Frame figures in the sketch

`debug.frameStats()` gives the sketch the engine's figures that the overlay shows. Each figure per frame is a mean over the frames of the last window, about half a second of presented frames. The figures change when a window ends. Only the page can measure its JavaScript heap and its memory, so those figures show only on the overlay.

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

| Figure | What it is |
| --- | --- |
| `frames`, `seconds` | The presented frames of the window and its length. Both are 0 before the first window ends |
| `presentedFps` | Frames per second that the engine presented |
| `completedFps` | Frames per second that the GPU finished. Below `presentedFps`, the GPU limits the frame rate |
| `updateErrors` | Frames of the window whose scene update did not run to its end, because the sketch's code or a core call in a frame threw. Those frames still present. The overlay shows a warning line while it is above 0 |
| `cpuMs` | CPU time per frame of the busiest thread, in milliseconds |
| `threads` | Each engine thread's name, its CPU time per frame, and the time of each phase, as `engine.measure` names them |
| `gpuMs` | GPU time per frame in milliseconds, from one frame in eleven, or null without timer queries. It is the latest pass end less the earliest pass begin, because a tile GPU overlaps the passes |
| `gpuStepMs` | The step between the GPU's timestamps in milliseconds, when the browser rounds them, or null when they look exact. It is the greatest common divisor of the offsets that the timer reads back |
| `gpuSteps` | The GPU time per frame of each pass that the GPU timed one by one, in the frame's order, each with the step's name and its time. The passes after the seven that the engine times one by one share one figure, named `later passes`, which no scope names. Empty on WebGL2, which times the whole frame alone |
| `drawCalls`, `uploadBytes` | Draw calls and bytes uploaded to the GPU, per frame |
| `triangles`, `objects` | Triangles and objects drawn per frame, over every pass |
| `wasmBytes` | The size of the engine's WebAssembly memory |
| `textureBytes`, `meshBytes` | The GPU memory of the scene's textures and of its meshes, as `quality.textureMemory.bytes` and `geometry.memoryBytes` give them |
| `gpuTextureBytes`, `gpuBufferBytes` | The GPU memory of every texture and of every buffer that the engine holds, render targets and shadow maps included ([GPU memory](#gpu-memory)) |
| `textureBudgetBytes`, `droppedLevels` | The texture memory budget, and the largest mip levels that the budget dropped |
| `memoryAreas` | The memory register's figures, three per area in the card's order: each area's reserved, used and peak bytes. All zero where no page asked for a report |
| `tier`, `preset`, `renderScale` | The GPU path, the quality preset, and the share of the canvas's size that the scene draws at |

### Triangles and objects

The engine counts every draw of every pass on the thread that draws. That covers shadow maps, the depth prepass, the passes that shade and the passes of post effects. three.js's `renderer.info` counts triangles the same way, so the two figures compare.

- A draw of triangles adds its vertices or indices over 3, times its instances. A draw of lines adds no triangles.
- A draw adds its instances to `objects`. So an object counts once in each pass that draws it. A box that casts shadows into 4 cascades counts 5 times, and 6 with the depth prepass. Each part of a mesh with several materials counts once, because each part is an object of its own.
- On WebGPU, the GPU culls most objects itself, and only the GPU knows how many it drew. The engine copies those counts back from the GPU on one frame in eleven. It does so while the overlay's card is open, and after the sketch's first call of `debug.frameStats()`.
- A development build copies them back in any case, so that it can warn about copies that the culling shader drops. The counts arrive a few frames late, and each frame adds the newest of them. Until then, the WebGPU figures count only the draws that the CPU issues.
- So in a production build on WebGPU, `engine.measure` counts only the draws that the CPU issues, unless the card is open or the sketch has called `debug.frameStats()`. A scene that the GPU culls can then show almost no triangles. Call `debug.frameStats()` once in the sketch to count them all, at the cost that [Cost](#cost) gives.

### Memory figures

| Figure | Where it comes from |
| --- | --- |
| `Engine` | The size of the engine's WebAssembly memory, which every engine thread shares. It holds the scene and grows as the scene needs, up to the memory maximum |
| `GPU textures` | The GPU bytes of every texture and render target that the engine holds, as `gpuTextureBytes` gives them |
| `GPU buffers` | The GPU bytes of every buffer that the engine holds, as `gpuBufferBytes` gives them |
| `JS heap` | The JavaScript heap of the page's own thread, from `performance.memory`, where the browser gives it |
| Whole page | The memory of the whole page and its workers, from `performance.measureUserAgentSpecificMemory`, where the browser gives it |

The memory bar's parts add up to the total beside `Memory`. The whole page's figure is not that total, so it has its own line. Beside the browser's figure, the overlay gives the figure with the shared memory counted once.

`measurePageMemory()` from `@null3d/engine/stats` takes one measurement the same way, for a page that wants the browser's own breakdown. Until the first one ends, the line reads `measuring`. The page asks for one measurement at a time. If the browser never answers, the line hides.

<details>
<summary>Technical details: how the page measures its memory</summary>

The browser counts a shared memory once for each thread that holds it. Every engine thread holds the engine's WebAssembly memory, so the browser's figure counts it many times. The browser answers once every worker has run the measurement, or after about a minute.

While a measurement runs, the engine's idle job workers leave the job loop to run it between frame jobs, so it does not wait on them. When no answer comes within two minutes of the first request, the page asks no more for the rest of its life. An answer that comes later still shows.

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
- The sketch's first call of `debug.frameStats()` turns the same sampling on for the rest of the engine's life. Reading the figures allocates nothing, so a sketch can call it every frame. The engine's allocation benchmark checks it in every frame.
- The overlay's code downloads at its first showing, and the figures' code at the first call of `debug.frameStats()` or the overlay's first showing. Pages that never call them download neither.
- Both work in every build, production builds included. A development build's figures include the cost of its development checks, so read frame times from a production build ([Measure fairly](../guides/performance.md#measure-fairly)).
- The overlay lives in a shadow root with its own style sheet, so the page's styles do not change it. It works under a Content Security Policy without `'unsafe-inline'`.

### The same overlay for another engine

`@null3d/engine/stats` exports the overlay's panel, its figure types, a text layout of the figures and the page's meters. A page that draws with another engine, such as three.js, shows its own figures in the same panel. The same code measures both engines' page figures, so a comparison of the two stays fair. The [battle comparison](https://github.com/null3d-engine/null3d/tree/main/examples/compare/battle) shows the panel over its three.js half.

`new StatsPanel(canvas, options)` puts the panel over the canvas's top-right corner, as the engine puts its overlay. Its header button opens and closes the card. The option `collapsed: true` starts it closed. The option `corner: 'bottom-right'` puts it over the canvas's bottom-right corner.

The callback `onToggle` tells the page when it opens or closes, so the page measures its costly figures only while the card is open.

- `showRate(frames, fps, refreshHz, maxTargetFps?)` shows the frame rate in the header.
- `update(figures, frame)` shows a set of figures in the card. `frame` gives the display's refresh rate, whether the GPU's work is timed, and how the threads share each frame. A renderer that prepares and draws each frame on one thread passes `mode: 'one-thread'`. It names that thread in `bothSteps`.
- `follow()` keeps the panel on the canvas's corner and the card within the screen. Call it as the figures come.
- `setCollapsed(collapsed)` opens or closes the card from code, `setCorner(corner)` moves the panel to the other corner, and `remove()` takes the panel off the page.

The panel judges the figures against the engine's own target: the display's refresh rate, at most 60 frames a second. A page that sets null3D's `targetFps` to a higher rate passes the same highest target as `maxTargetFps`, in `showRate` and in `frame`. A figure that the page does not know is `null`, and the card leaves it out.

```ts
import {
  PageMemorySampler,
  pageHeapBytes,
  StatsPanel,
} from '@null3d/engine/stats';

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const pageMemory = new PageMemorySampler();
const panel = new StatsPanel(canvas, {
  collapsed: true,
  onToggle: (collapsed) => (collapsed ? pageMemory.stop() : pageMemory.start()),
});

// Call it four times a second with the figures that your own frame loop collected.
function showFigures(fps: number, cpuMs: number, info: { calls: number; triangles: number }) {
  panel.follow();
  panel.update(
    {
      heading: 'three.js WebGLRenderer',
      frames: 30,
      presentedFps: fps,
      completedFps: null,
      cpuMs,
      threads: [{ name: 'main', busyMs: cpuMs }],
      gpuMs: null,
      drawCalls: info.calls,
      uploadBytes: null,
      triangles: info.triangles,
      objects: null,
      memory: {
        wasmBytes: null,
        gpuTextureBytes: null,
        gpuBufferBytes: null,
        jsHeapBytes: pageHeapBytes(),
        page: pageMemory.page,
      },
      mainThread: null,
    },
    { refreshHz: 60, gpuTimer: false, mode: 'one-thread', bothSteps: 'main' },
  );
}
```

`statsText(figures)` lays out the same figures as lines of text, for a page that prints them in an element of its own or in a log.

## Frame measurement

`engine.measure(seconds)` on the page measures the running engine for that many seconds. It returns a `FrameMetrics` object. That holds CPU time per frame by thread and step, GPU time per frame and per pass, frame rates, uploads and draw calls. It also holds memory, load times and the frame rates of each second.

Each figure that varies from frame to frame comes as `Percentiles`: the median, the 95th and 99th percentiles, the mean and the number of frames.

Each thread writes a few numbers per frame into a buffer that the page reads, so a measurement costs the frame almost nothing. GPU timing runs only while the page measures or the stats overlay samples, and only on one frame in eleven. The engine tracks every frame that the GPU finishes, all the time, because it holds new frames back while two are unfinished. The [FrameSummary reference](reference/debug.md#framesummary) lists the frame's figures, and the [FrameMetrics reference](reference/debug.md#framemetrics) lists the measurement's own.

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

### GPU time

`gpuMs` and `gpuPassMs` need GPU timer queries. Some WebGPU devices offer timestamp queries. On WebGL2, most desktop browsers offer `EXT_disjoint_timer_query_webgl2` and most phones do not; there `gpuMs` covers the frame as a whole, and `gpuPassMs` is empty. Without timer queries both are null.

`gpuMs` is the latest pass end less the earliest pass begin, not the sum of the passes' own times. A tile GPU overlaps the spans of its passes, so a sum counts the shared time more than once. A browser gives no period for its timestamps, so `gpuStepMs` finds the step between them as the greatest common divisor of the offsets that the timer reads back. It is null when they look exact.

Start Chrome with `--enable-webgpu-developer-features --disable-dawn-features=timestamp_quantization` to turn off its timestamp rounding.

`gpuPassMs` splits `gpuMs` into the parts of the frame, in the order the GPU runs them. Each pass is named by what it draws for, so a figure belongs to a named pass and not to the slot that it happened to land in:

| Part | What it is |
| --- | --- |
| `copies` | Copies recorded before the frame's first pass, where the browser times them |
| `compute` | The compute passes that the browser times together, such as the culling passes on WebGPU |
| `shadow cascade 1`, `shadow tile 2`, `shadow hero` | A shadow pass, by what casts into it |
| `opaque`, `transparent`, `final` | The camera's passes, by what they draw |
| `bloom 0`, `ambient occlusion 2`, `depth of field 1` | A step of a post effect, by its place in the effect's chain |
| `between passes` | The time from the end of one pass to the start of the next, in a frame of more than one pass where the browser times every pass |

A pass whose role has a place among the passes of that role, such as a shadow cascade, prints it. A role without a place, such as `final`, prints only its name. A pass whose role is the same in each frame keeps its name where the number of passes before it changes.

These figures time the GPU's work only. Work that the browser does outside the passes shows in `gpuLatencyMs` and in the frame rates.

## The in-page inspector

`?inspect` opens a panel at the left edge of the page, over the canvas, that lists the scene's objects, outlines the one you select and edits its fields. On the page, `engine.inspect(call, args)` runs the same calls from your own code, and `window.__null3dInspector` holds them for [the MCP server](../guides/debugging.md#the-mcp-server), which lets a coding agent read and change the scene. These exist in a development build only. A held page or a replay publishes no bridge and opens no panel.

[The in-page inspector](../guides/debugging.md#the-in-page-inspector) lists the calls.

## Related pages

- [Performance guide](../guides/performance.md#measure-fairly): how to measure a scene fairly.
- [Debugging](../guides/debugging.md): the inspector, the MCP server and common failures.
- [Add-on feature descriptions](features.md#stats): a feature's own figures in the overlay.
- [Render graph](../concepts/render-graph.md): the passes that the graph dump lists.

## API reference

[The API reference](reference/debug.md) lists every export of this page with its type and description. The engine's doc comments make it.
