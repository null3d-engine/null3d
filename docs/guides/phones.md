---
id: guides/phones
title: Phones and tablets
summary: "Pixel-ratio caps; memory budgets; heat; testing on real devices."
---

# Phones and tablets

A null3D sketch runs on current phones and tablets with no changes, on WebGPU or on WebGL2. Phones have small GPUs, sharp screens and little memory, and they slow down when they heat up. The quality presets set how much work the engine does on each device. This guide says what the engine does on a phone or a tablet, and how to test your sketch on one.

## The preset on a phone

The engine tells a phone from a tablet or a desktop by its main pointer and its screen's smaller edge ([device-hints.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/device-hints.ts), [chooser.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/chooser.ts)). A phone starts at a lighter preset than a tablet, and a tablet at a lighter one than a desktop. WebGL2, which many phones use, caps the preset further. [Quality presets](../concepts/quality-presets.md) lists how the engine chooses, and each preset's settings.

Read the preset in your sketch from `ctx.quality.preset`, and keep your own values per preset in one table:

```ts
const CROWD = { low: 40, medium: 120, high: 400, ultra: 1000 };
export default defineSketch(({ quality }) => {
  const people = CROWD[quality.preset];
  // ...
});
```

Do not force a heavier preset on phones. When a player picks one in a menu, switch to it with `quality.setPreset` in the sketch ([Quality API](../api/quality.md#switching-presets)). Compatibility mode still caps it at Medium, and `quality.highest` names the cap. The engine keeps that choice for the next start, so do not pass the `preset` option as well, which wins over it. [A quality menu for the player](../cookbook/index.md#a-quality-menu-for-the-player) holds the whole code. The [instancing demo](https://github.com/null3d-engine/null3d/tree/main/examples/instances) draws a 101 x 101 grid of columns on Low, and 317 x 317 above it.

Low, the phone's preset, leaves out the costliest work:

- Ambient occlusion draws nothing on Low and Medium, even when the sketch turns it on.
- Bloom's chain starts from a base of 64 pixels, an eighth of the base on the other presets.
- FXAA smooths edges, as on every preset below Ultra. It breaks lines thinner than a pixel into dots. Pass `antialias: 'msaa'` where thin lines carry the picture, and measure the frame rate on the phone ([Anti-aliasing](../concepts/quality-presets.md#anti-aliasing)). A phone or tablet on WebGPU without transient attachments draws FXAA even then. Its multisampled targets would stay in memory, and Safari's GPU process has a small budget.
- On WebGL2, each object keeps only its 8 largest morph target weights.
- On WebGL2, the depth prepass draws on every preset. In the S4 benchmark on an iPad, it took Low from 38 to 60 frames per second ([Performance guide](performance.md#the-depth-prepass)).

[Quality presets](../concepts/quality-presets.md#the-settings-of-each-preset) lists every setting of each preset ([presets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/presets.ts)).

## Pixel ratio

The GPU fills every device pixel of the canvas, and a screen's device pixels grow with the square of its pixel ratio. So the pixel ratio is the largest cost you can cap. A full-screen canvas on a phone of 390 x 844 CSS pixels fills:

| Pixel ratio | Device pixels | Compared with a ratio of 2 |
| --- | --- | --- |
| 3, the phone's own | 2.96 million | 2.25 times |
| 2 | 1.32 million | the same |
| 1.5 | 0.74 million | 0.56 times |

The engine caps the ratio at the preset's value, which is lowest on the Low preset. The `maxPixelRatio` option of `createEngine` sets another cap, and `quality.set({ maxPixelRatio })` changes it during play, for example from a setting in your menu.

## Render scale

When frames take too long, the engine draws the scene at a lower render scale ([governor.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/governor.ts)): a part of the canvas's width and height. It then scales the image up to the canvas. On the Low preset, the scale can drop to 0.5, a quarter of the pixels.

If frames still miss the target there, the [lowest quality tier](../concepts/quality-presets.md#the-lowest-quality-tier) takes it to a third. Frames that take four times their budget or longer go there in a few seconds, and a tablet with 4 GB of memory or less starts there on its first run. It rises again when the frames have time to spare. [Quality presets](../concepts/quality-presets.md#dynamic-resolution) explains when the scale moves.

Text and fine lines in the scene get softer at a lower scale. The anti-aliasing works at the render size. The final pass then scales the image up to the canvas with an edge-aware upscaler.

Thin geometry suffers most. Stair treads, roof edges and railings break into stripes when the scene has less than one device pixel per CSS pixel. Pass `minPixelRatio: 1` to `createEngine` to stop the scale there.

A page that caps `maxPixelRatio` below the preset's cap gets that floor by default. [Thin geometry at a low render scale](../concepts/quality-presets.md#thin-geometry-at-a-low-render-scale) shows the fault and the settings that prevent it.

Draw your interface in HTML over the canvas, or in an [overlay](../api/overlays.md), which the engine draws at the canvas's own pixels. Both stay sharp at every render scale. To keep the whole canvas on a device, set `quality.set({ minRenderScale: 1 })`. The savings of the pixel ratio cap and the render scale multiply. At a ratio of 1.5 and a scale of 0.5, the phone above fills 0.19 million pixels.

### A sharp interface over a softer scene

An [overlay](../api/overlays.md) draws at the canvas's pixel ratio, and the scene at that ratio times the render scale. So a game can draw its menus at the phone's full ratio while the scene fills fewer pixels:

```ts
// The canvas has up to 3 device pixels per CSS pixel. The scene draws at most half of them across
// and half of them down, and the governor can lower it to a third.
quality.set({ maxPixelRatio: 3, maxRenderScale: 0.5, minRenderScale: 0.34 });
```

On the phone above, the scene then fills 0.74 million pixels at the scale of 0.5, as it does at a ratio of 1.5 with the whole canvas. The canvas itself has 2.96 million pixels, and the last step of the frame fills them all. It scales the image up, and then the overlay draws. That step costs GPU time and memory bandwidth in every frame, with an overlay or without one. Compare a `maxPixelRatio` of 2 and of 3 on the phones that you support ([Testing on real devices](#testing-on-real-devices)).

## Shadows

A directional light's shadows draw the shadow casters once for each cascade, into a map whose texels the GPU fills each frame. The preset sets the cascade count and the map size of each light whose options name neither. Low draws fewer cascades than Medium, with smaller maps, and blends fewer texels at each shadow's edge.

So leave `cascades` and `mapSize` out of the light's `shadow` options, and phones draw lighter shadows by themselves. [Shadows](../concepts/shadows.md#settings) lists the options, and [Quality presets](../concepts/quality-presets.md#the-settings-of-each-preset) each preset's values.

<details>
<summary>Technical details: how a shadow map stores depth</summary>

The shadow map stores each depth in 16 bits, which takes half the memory of 32-bit depths.

</details>

## Memory

### How much memory a tab gets

A phone closes a tab that uses too much memory, with no warning. The engine's tab memory test grew one kind of GPU memory in a tab, in steps of 32 MiB, until the tab died:

| Device and browser | GPU textures | GPU buffers |
| --- | --- | --- |
| 11-inch iPad Pro, Safari, WebGPU | 2,016 MiB | 2,528 MiB |
| 11-inch iPad Pro, Safari, WebGL2 | 2,528 MiB | 2,496 MiB |
| Galaxy S24+, Chrome, WebGL2 | 7,296 MiB | 7,616 MiB |

No allocation failed first, and no error came. A scene holds its textures, buffers, render targets and WebAssembly memory at once, and a device with less memory gives a tab less.

So the quality preset's texture memory budget ([budget.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/textures/budget.rs), [chooser.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/chooser.ts)) keeps textures under 256 MiB on Low and 512 MiB on Medium. On phones and tablets, no preset gives textures more than 1,008 MiB, and no option raises that. The iPad's WebGPU path can stop answering at 512 MiB of GPU buffers, though not in every run. Keep a scene's GPU buffers under half the point in the table.

### The engine's WebAssembly memory

On a page with worker threads, the engine's threads share one WebAssembly memory, whose maximum the preset sets to 1024 MiB, the supported maximum.

A page can ask for a larger maximum, up to 4096 MiB, but each value above 1024 MiB is a measurement on one device. An 11-inch iPad Pro ran Safari to 2592 MiB and closed the tab at 2624 MiB. A Galaxy S24+ filled the 4096 MiB cap.

A software renderer can refuse memory earlier. Test a larger maximum on the devices you ship to. The browser reserves address space for the whole maximum, and every other engine and WebAssembly module on the page shares what is left. [Page API: createEngine](../api/engine.md#memory) says when to ask for more.

### Use less memory

To use less memory, share meshes and materials, draw many copies with instance batches, and create objects during setup. `engine.measure` reports the WebAssembly memory in use. [Performance: memory peak](performance.md#memory-peak) shows how to read a scene's distance from its limit.

### Textures

Textures take GPU memory too. A texture of 1024 x 1024 texels takes about 5.3 MiB with its mip levels. When the textures pass their budget ([budget.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/textures/budget.rs)), the engine drops the largest mip levels of textures from files, and loads them again once room returns. The sketch reads the memory and the dropped levels in `quality.textureMemory`, and [Quality presets](../concepts/quality-presets.md#texture-memory) explains the order.

A texture that the sketch makes from an image or from data keeps its levels, so free one that the scene no longer needs with `texture.destroy()`. On phones and tablets the engine keeps a copy of each texture's texels after the upload, so the maps come back after a GPU loss. The copy costs about the image's size again. `createEngine({ keepTextureCopies: false })` frees it ([GPU tiers and backends](../concepts/backends.md#when-the-gpu-goes-away)). [Textures](../api/textures.md#gpu-memory) gives the sizes.

Load large textures from KTX2 files. `bunx @null3d/cli assets optimize` encodes them ([The asset pipeline](assets-pipeline.md)). Phones and tablets have the ASTC and ETC2 formats, so a KTX2 texture stays compressed on the GPU. The same 1024 x 1024 texture then takes about 1.3 MiB. [Textures](../api/textures.md#ktx2-files) covers KTX2 files.

<details>
<summary>Technical details: encoding KTX2 textures by hand</summary>

The same texture takes 0.7 MiB in ETC2 without alpha. Encode the mip levels into the file, as `basisu -mipmap` does, because the GPU cannot make them for compressed texels. Use UASTC for normal maps and detailed color maps, and ETC1S where the download must stay small. `texture.format` tells which format the device got.

</details>

### A second engine on the page

A page that starts a second engine, for example in a single-page app, waits for the first engine's `destroy()` promise ([memory-pool.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/memory-pool.ts)). The page keeps the first engine's shared memory for about 30 seconds, and the second engine takes it. So the browser need not give new memory. When the browser refuses memory at the start, the engine tries again for about 45 seconds. Then it fails with [E1109](../errors/E1109.md). `onProgress` reports `memory-wait` after 10 seconds, so the page can tell the user ([Engine](../api/engine.md#the-running-engine)).

### Large scenes

The scene's object tables start small and double as the scene grows. On a Galaxy S25 or a Pixel 9, a growth from 16,383 to 32,767 objects took 2.4 to 5.3 ms. For a large scene, set `createEngine`'s `expectedObjects` option, so the tables never grow during play ([Objects during play](performance.md#objects-during-play)).

### After a crash

When the tab crashes during a start, the next start of the sketch runs one preset lower ([start-marker.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/start-marker.ts)). A second crash in a row starts it at Low. [Quality presets](../concepts/quality-presets.md#starts-that-crashed-the-tab) explains the note that the engine keeps for this. The page reads the count in `engine.mode.crashedStarts`.

### A page in the back-forward cache

On phones and tablets, the engine gives back its GPU device while the browser keeps the page in its back-forward cache. It starts a new one when the page comes back ([Page API](../api/engine.md#the-running-engine)).

## Heat

A phone lowers its clock speeds when it heats up, often after a few minutes of play. Leave room for it: aim for about 70% of the frame budget, and test runs of 10 minutes. In the engine's benchmarks, a warm Galaxy S24+ took about 70% longer per frame than a cool one. The [Performance guide](performance.md#measure) also shows how to measure the frame.

When frames still take too long, the frame-budget governor lowers the quality step by step. It runs by default on phones and tablets, at every preset. The `quality.onChange` handlers run after each shadow step, so the sketch can lighten its own work too ([Quality presets](../concepts/quality-presets.md#the-frame-budget-governor)).

Tablets heat up too. A warm iPad can drop from 60 to about 45 frames per second at Medium, and Low holds 60 ([Quality presets](../concepts/quality-presets.md#how-the-engine-chooses-a-preset)).

<details>
<summary>Technical details: what the governor lowers, and measured heat on an iPad</summary>

The governor lowers a sketch's budgets and the render scale first. It then lowers the level of detail threshold, the far shadow cascades, the shadow filter, bloom's base and ambient occlusion's size. After those, it lowers screen-space reflections, contact shadows, far characters' update interval and the volumetric fog.

The warm 11-inch iPad Pro took about 17 ms of GPU time per S4 frame at Medium, against about 12.6 ms a minute earlier. It ran at about 45 frames per second. At Low, it held 60 frames per second after 5 minutes of warm-up.

</details>

## Power

A view that holds still stops drawing after about a second ([still.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/still.rs)). The engine first blends the still frames into a sharper picture, then the GPU rests until something changes ([Still-camera accumulation](../concepts/post-processing.md#still-camera-accumulation)). A product viewer that waits for a tap therefore uses little power between taps. A view that changes every frame, through an animation, particles or a moving camera, draws every frame as before.

## Touch input

The engine reads touches as it reads the mouse ([input.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/input.ts)): the first finger presses `Mouse0`, and `input.touches` lists every finger on the canvas. A tap on an object calls its `click` handler, as a mouse click does ([Pointer events on objects](../api/input.md#pointer-events-on-objects)). The [picking demo](https://github.com/null3d-engine/null3d/tree/main/examples/picking) shows such a handler.

A canvas that takes touch gestures needs `touch-action: none` in its CSS. Without it, the browser scrolls or zooms the page, and it cancels the touch. [Input](../api/input.md#touches) explains touches and pinches.

```css
canvas { touch-action: none; }
```

## Custom materials

A phone compiles each custom material's shaders on its own, at about 0.3 s for each lit one on an iPhone 13. A computer hides this cost. Keep the first view's custom materials few, and merge those that differ only in values ([What a custom material costs on a phone](custom-shaders.md#what-a-custom-material-costs-on-a-phone)). [Fewer shader programs, a faster start](start-time.md#fewer-shader-programs-a-faster-start) lists what makes a phone compile one more.

## Networks and repeat visits

On a phone, a start is mostly downloads, the round trips between them, and the GPU's pipeline builds. A host that compresses every file, `.wasm` included, and lets the browser keep the build's files saves seconds. So does a sketch that starts its downloads together and draws before its large models arrive. The [Island showcase sketch](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/island) does both. [A fast start](start-time.md) gives each step, with measured times on real phones.

A first view with few pipelines saves more on a phone: 55 pipelines took 10.9 seconds to build on a Galaxy Tab A9 Plus.

Phones often lose their network. A game that must play offline caches the engine's files and its own in a service worker, as [Offline play](offline-play.md) shows. The engine keeps each transcoded KTX2 texture in its [cache of derived data](../api/assets.md#the-cache-of-derived-data), so a repeat visit skips the transcoder. On phones that saves less time than on a tablet, because other start work takes most of a phone's start.

## When the GPU's driver refuses a shader

A phone's GPU driver can refuse to build one pipeline, such as a custom material's, though the shader is valid. The engine then builds that pipeline once more, alone. When the driver refuses it again, the engine leaves that pipeline's objects out of the frame and draws on. It reports [E1307](../errors/E1307.md) once, which does not stop the engine. A validation error, and a refused pipeline of a full-screen pass, still stop drawing with [E1404](../errors/E1404.md) ([Debugging](debugging.md)).

On a Galaxy Tab A9 Plus, the driver refused the island demo's far tree cards, and the island drew on without them ([A fast start](start-time.md#where-the-time-goes)).
## Browsers on iPhone and iPad

Every browser on iPhone and iPad runs Safari's WebKit engine. null3D needs Safari 18 or later there, and `createEngine` fails with [E1306](../errors/E1306.md) on an older version ([browser-check.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/browser-check.ts)). [GPU tiers and backends](../concepts/backends.md#minimum-browsers) says why.

## Testing on real devices

Check every rendering mode and the whole camera path, with repeats, as [Testing your sketch](testing.md#check-every-rendering-mode) describes.

Desktop browsers that emulate a phone show neither its GPU nor its heat, so test on the phones and tablets that your audience uses. [Choose the devices that your game supports](choose-devices.md) says which ones to pick, where to rent them, and what to do with the results.

- Serve the page over HTTPS, or reach it as `localhost` over USB. A secure origin is what makes WebGPU available. On a network address over plain HTTP, the engine silently falls back to WebGL2, which draws every preset with its own techniques and costs. [Hosting and cross-origin isolation](../getting-started/hosting.md#during-development) shows both.
- Install the root of the page's certificate on the device. Chrome keeps no file in its cache from a site whose certificate it accepted after a warning. Every load is then as slow as a first visit.
- Check the preset that the engine chose in `engine.mode.preset`. The capability report in `engine.report` holds the facts that it chose from: `coarsePointer`, `screenMinEdge` and `deviceMemoryGB`.
- Add `?preset=low`, `?preset=medium`, `?preset=high` or `?preset=ultra` to the page's address to test each preset on one device. Compatibility mode still caps the preset at Medium. The switch also starts outside the lowest quality tier, so on a tablet with 4 GB of memory or less `?preset=low` draws a heavier first frame than a player gets. Add `&tier=lowest` there to start as the player's game does.
- Add `?aa=msaa` or `?min-ratio=1` to compare the picture and the frame rate with another anti-aliasing mode or pixel floor. `engine.quality` says what the frames draw with.
- Add `?gpu=webgl2` to test the WebGL2 path, which many phones use.
- Start with a cool, charged device, with its battery saver off and its display at a fixed refresh rate.
- Debug the page on the device from your computer. For Chrome on Android, turn on USB debugging on the phone, and open `chrome://inspect` in Chrome on the computer. For Safari on an iPhone or iPad, turn on Web Inspector in Safari's advanced settings on the device. Then open the device from the Develop menu of Safari on a Mac. [Debugging](debugging.md) covers the console and the engine's errors.

## Related pages

- [Overlays](../api/overlays.md): menus and text at the canvas's own pixels.
- [Choose the devices that your game supports](choose-devices.md): from your test runs to the store's rules.
- [Quality presets](../concepts/quality-presets.md): how the engine chooses a preset, and each preset's settings.
- [Quality API](../api/quality.md): the preset and settings in the sketch.
- [Performance guide](performance.md): measuring the frame and fixing slow frames.
- [3D scenes on content pages](content-pages.md): the page without the scene, for product pages.
