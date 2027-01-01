---
id: concepts/backends
title: GPU tiers and backends
summary: "WebGPU core, compatibility mode and WebGL2; color, anti-aliasing and depth on each tier; capability flags; the portable budget; never branching on GPU names."
---

# GPU tiers and backends

null3D draws with WebGPU where the browser offers it, and with WebGL2 everywhere else. The same sketch code runs on both, with no backend checks in it. So one sketch works in every current browser on computers, tablets and phones.

<details>
<summary>Technical details: GPU tiers and backends at a glance</summary>

```mermaid
flowchart TD
    start["Page loads: the engine runs feature tests"] --> adapter{"Does the browser give<br/>a WebGPU adapter?"}
    adapter -- "yes, with core features" --> core["WebGPU core"]
    adapter -- "yes, compatibility mode only" --> compat["WebGPU compatibility mode"]
    adapter -- "no" --> gl["WebGL2"]
```

</details>

The engine picks the tier once, at startup, from feature tests. It tests the thread that will draw: where a worker draws, the engine picks the best tier that the worker can use. Where no worker can draw, the page draws in pipelined mode, even when the page asks for low latency ([Architecture](architecture.md#where-the-sketch-runs)). After two starts in a row that crashed the tab on WebGPU, the engine starts on WebGL2. A page that names a GPU path keeps it ([Quality presets](quality-presets.md#starts-that-crashed-the-tab)).

A phone's GPU driver can refuse a shader that the browser accepted. The engine then stops drawing and reports [E1309](../errors/E1309.md) with the driver's reason. In some browsers it tries once more, reports [E1307](../errors/E1307.md) and draws on without the objects. A canvas that gave out a WebGPU context can never draw with WebGL2, and the engine cannot replace your page's canvas. So the page starts once more on a new canvas, and the engine then draws with WebGL2. `startWithFallback` does both:

```ts
// page.ts
import { createEngine, startWithFallback } from '@null3d/engine';

const engine = await startWithFallback(document.querySelector('canvas')!, async (canvas) => {
  const engine = await createEngine({ canvas, sketch: new URL('./sketch.ts', import.meta.url) });
  engine.onSketchMessage((name, data) => showScore(name, data));
  return engine;
});
```

- It resolves once the first frame has drawn. On every other device it runs your function once.
- After E1309 it destroys the failed engine, puts a copy of the canvas in place, and runs your function again. The copy has the id, the classes and the attributes that the canvas had before the start. The player sees the loading screen for longer, and then the scene.
- Your function may run twice, and the sketch's setup with it. Leave out what may happen only once, such as a message to your server that a game began: do that after `startWithFallback` resolves.
- Show an error text only after `startWithFallback` rejects. A text that your function shows, such as one from `engine.onFailure`, stays over the scene that the second start draws.
- The copy has none of the listeners that your page put on the first canvas. Add them inside your function, to the canvas that it gets, or after the start, to the canvas that stands in the page then. Do not keep the first canvas in a variable.
- Any other failure rejects at once. So does a failure of the second start, and its message names both failures. Show a text or a picture in the canvas's place then. The projects that `bunx @null3d/cli create` writes do so in `src/failure.ts`.
- The GPU may also refuse a shader after the first frame, when the scene first needs it. `engine.onFailure` then hears E1309. Destroy the engine and call `startWithFallback` again with a new canvas.

### What the engine remembers

After E1309 the page's own memory moves each later start in that page to WebGL2. It needs no storage and ends with the page. For later visits the engine keeps one note for the whole site in the page's `localStorage`:

- The engine writes the note only where it chose WebGPU by itself. A page that names a GPU path keeps that path.
- Only a refused shader of the engine counts. A lost GPU, a full memory, a page that closes and a shader of your sketch leave no note.
- Some texts of a driver's compiler are known to come at every start. One such failure writes the note at once.
- Any other failure may pass. It takes a second one, in another page load and at least ten minutes after the first. The note then lasts one week. When the scene that failed draws in between, the engine forgets the first failure.
- The note ends with a new version of the browser or of null3D, and on another GPU. The engine then tries WebGPU again. A new GPU driver alone does not end the note.
- A scene may draw everything with lit materials of your own, whose WGSL holds the engine's lighting. A driver that refuses them leaves no note, because the engine cannot tell whose code it refused. The console names the material. To draw with WebGL2 there, start again on a new canvas with `gpu: 'webgl2'`.
- `engine.mode.webgpuRefusal` gives the reason while a start draws with WebGL2 for it, and `null` otherwise. The console warns at each such start. A page that stays open for hours can read it and offer the player a reload, which tries WebGPU again unless the note exists.
- The development server keeps no note, so a shader that you repair gets its next try on the same path when the page loads again.

To try WebGPU again before that, remove the note in the browser's console and reload the page:

```js
localStorage.removeItem('null3d.path');
```

The tests are in [capabilities.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/capabilities.ts) and [caps.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-gpu/src/caps.rs). [engine.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/engine.ts) picks the tier.

Other pages call the tier the GPU path. `engine.capabilities.tier` says which one the engine started on ([tier.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/tier.ts)).

## The three tiers

| Tier | Where it runs | What it gives | Main limits |
| --- | --- | --- | --- |
| WebGPU core | Chrome and Edge 113+ on Windows, macOS and ChromeOS; Chrome 121+ on Android 12+ with ARM, Qualcomm or Intel GPUs; Safari 26 on macOS, iOS and iPadOS; Firefox 141+ on Windows and 147+ on Apple silicon Macs | Compute shaders, indirect draws, render bundles, storage buffers | Optional features differ from device to device |
| WebGPU compatibility mode | Chrome 146+ on devices that have only OpenGL ES 3.1 or Direct3D 11 | Compute shaders and indirect draws on older GPUs | About 45% of these devices allow no storage buffers in vertex shaders; 16-bit float targets cannot use MSAA; uniform bindings stop at 16 KB |
| WebGL2 | Every other supported browser: iPhones and iPads on iOS and iPadOS 18, Android phones without WebGPU (including phones with Samsung Xclipse GPUs), Firefox on Android and Linux | Instancing, uniform buffers, MSAA | No compute shaders, no indirect draws, no storage buffers |

Browser support changes often, so this table can go out of date. At run time, the engine's feature tests decide.

![The same sphere gallery drawn on WebGPU, WebGPU compatibility mode and WebGL2.](../images/concepts/backends/three-tiers.webp)

One sketch on each tier. Compatibility mode runs at most the Medium preset, so it looks a little softer.

## How each path draws

On WebGPU, the GPU culls the scene itself. The engine records one draw for each group of objects that share a pipeline, a mesh and a material, and replays these draws every frame. The GPU fills in each draw's count. The CPU's cost per frame grows with the number of those groups, and stays almost flat as the object count grows. A start-up measurement can pick a direct-draw path instead. There the job workers cull on the CPU, and each group draws with the count they found ([Culling](culling.md#how-each-path-culls)).

On WebGL2 there are no compute shaders, so the job workers cull on the CPU ([Culling](culling.md#how-each-path-culls)). Where the browser has the `WEBGL_multi_draw` extension, one call draws each group with the same shading, texture maps and mesh buffer. Firefox lacks the extension, so there each group takes one call.

While textures still upload, the engine records frames after the setup that run the scene's resource commands without drawing, on every device. Uploads then reach the GPU at the budget's pace, rather than once per drawn frame. The first drawn frame holds a map for every texture of the first view, at the reduced level where the texture is progressive. The textures of a later [residency group](../api/engine.md#residency-groups) upload after it, over frames that draw.

Every resource creation, upload, copy and mip generation still runs; only the draws, dispatches and render bundles do not. A frame still draws when a reflection or bounce pass reads the frame before. It also draws when it holds a probe's first capture or a recapture the page asked for, or when it has temporal anti-aliasing on.

An `always` probe's own turn does not keep a frame drawing: an upload-only frame can skip that recapture. Its map keeps the last capture until the probe's next turn.

<details>
<summary>Technical details: how WebGL2 uploads a frame</summary>

The job workers group the visible objects the same way as on WebGPU. Each object's matrix sits in a data texture on the GPU, which a frame updates only where matrices changed. Dynamic instance batches write theirs each frame into the next of three textures. So a frame never writes a texture that the GPU may still read.

Each frame lists the visible objects, 4 bytes each, and uploads the list only when it changed. The `visibleEntries` figure of `engine.measure` counts the entries of each frame's list. A static instance batch that has stopped changing is culled in groups of 64 nearby rows, with one test and one list entry per group. A group partly in view draws all its rows, and the GPU clips the ones outside. On both paths, a scene spread over several grid cells skips the still objects of the cells out of view first ([Culling](culling.md)).

</details>

Every feature works on both paths, or its page describes its WebGL2 fallback. The page downloads only the renderers and the shaders of the path that it draws with. Other work differs by path too:

| Work | WebGPU | WebGL2 |
| --- | --- | --- |
| Lists of the lights of each cluster | A compute pass on the GPU | The job workers |
| Culling for shadow cascades and shadow tiles | A compute pass for each, on the GPU | The job workers |
| Sorting see-through objects back to front | The job workers | The job workers |
| [Skinning](../api/animation.md#skinned-meshes) | The vertex shader of each pass that draws the mesh, with copies of one mesh and material in one instanced draw | The same |
| [Morph targets](../api/animation.md#morph-targets) | The skinning pass, once per frame, with every weight | The vertex shader of each pass, with the preset's count of each object's largest weights. Its shaders load with the first morphed mesh |
| The [depth prepass](quality-presets.md#the-depth-prepass) | Off on every preset. Drawn when `depthPrepass` is on, with a shader that computes positions only | On for every preset, as it restores early rejection of hidden pixels on Apple GPUs. Drawn with each material's own vertex shader |
| [Occlusion culling](culling.md#gpu-occlusion-culling-on-webgpu) | On the GPU, in two phases, when `gpuOcclusion` is on | On the job workers, against marked blockers, when `softwareOcclusion` is on ([Culling](culling.md#software-occlusion-culling-on-webgl2)) |
| [GPU time](../api/stats.md#gpu-time) in `engine.measure` | Where the device has timestamp queries, with a part for each pass | Where the browser has `EXT_disjoint_timer_query_webgl2`, as most desktop browsers do and most phones do not. It times the whole frame, with no part for each pass |

Shadows, skinned and morphed meshes, debug views and custom materials draw the same on both paths. The one exception: on WebGL2, a custom material draws a morphed mesh in its shape at rest. A debug view's wireframe draws an edge list of each mesh, because neither API fills triangles as lines.

## Quality presets on each tier

WebGPU and WebGL2 run every [quality preset](quality-presets.md), from Low to Ultra, as the engine, the page, the `?preset=` switch or `quality.setPreset` picks it. Where WebGL2 lacks a feature that a heavier preset uses, that preset draws the closest look the tier has. [Every preset on WebGPU and WebGL2](quality-presets.md#every-preset-on-webgpu-and-webgl2) lists each one.

WebGPU's compatibility mode runs on a reduced GPU, so it runs at most the Medium preset, even when the page, the `?preset=` switch or `quality.setPreset` asks for more. So on that tier the preset's pixel ratio cap is at most 2. Its anisotropic filtering cap is at most 4x, and its texture upload budget at most 4 MiB per frame. An option that the page sets, such as `maxPixelRatio`, still replaces the preset's value.

## Color and anti-aliasing on each tier

The anti-aliasing mode smooths the jagged edges of objects. The quality preset picks it, on every tier and every kind of device: FXAA on Low, Medium and High, and MSAA on Ultra ([Anti-aliasing](quality-presets.md#anti-aliasing)). The `antialias` option of `createEngine` replaces the preset's mode. A change of the mode builds the scene's targets and pipelines again, so the engine changes it only in the cases below.

Three cases move it while the engine runs. The mode follows the preset, so a change from another preset to Ultra moves it to MSAA, and a change back moves it to FXAA. A change between Low, Medium and High keeps FXAA, and so does the calibration, which never picks Ultra. A mode that the page's option names stays on every preset. In compatibility mode with MSAA, the first effect that needs HDR color moves the engine to FXAA. So does bounce light or a skin blur that the page or the sketch turns on, once it will draw ([The post-processing chain](post-processing.md#effects-on-devices-without-hdr-color)). On WebGPU, a phone or tablet whose device reports no transient attachments draws with FXAA even at Ultra or where the page asks for MSAA, because its multisampled targets stay in memory and Safari's GPU process has a small budget.

| Mode | How the frame draws it |
| --- | --- |
| `msaa` | The opaque pass draws 4 samples per pixel into color and depth targets the size of the canvas, and its render pass averages them. Edges and thin lines come out smooth. WebGL2 lets every device draw at least 4 samples. |
| `fxaa` | The opaque pass draws one sample per pixel. The final pass finds edges by their contrast, and blends each pixel on an edge with its neighbors along the edge. It needs less memory and bandwidth than MSAA. It blurs thin lines a little, and lines thinner than a pixel break into dots. |
| `none` | The opaque pass draws one sample per pixel, and nothing smooths the edges. |

<details>
<summary>Technical details: the moment layer's edges</summary>

The moment transparency layer draws its surfaces at one sample per pixel, whatever the mode. While a sketch turns `momentTransparency` on, SMAA 1x smooths the layer's edges under the share that its moments cover. MSAA's samples keep smoothing the opaque geometry around them. SMAA reads the color, so it works on every tier and replaces no other mode. It runs only under that share, so it does not soften edges that MSAA already smoothed.

</details>

The scene's color target differs from tier to tier:

| Tier | Scene color | How it reaches the canvas |
| --- | --- | --- |
| WebGPU core | `rg11b10ufloat` where the device can draw into it and the canvas is opaque; `rgba16float` elsewhere | The final pass applies the exposure and the tone mapping, encodes sRGB and dithers, into the canvas. With MSAA, the render pass first averages the samples into a texture. |
| WebGPU compatibility mode | With MSAA, 8 bits per channel. With FXAA or none, as on core WebGPU. | With MSAA, each shader tone maps and encodes its own result. The render pass averages the samples into the canvas, or into a texture that the final pass copies while the render scale can drop below 1 or an effect needs the final pass. With FXAA or none, as on core WebGPU. |
| WebGL2 | `RGBA16F` where the float target test passes; 8 bits per channel elsewhere. With `?scene-format=rg11b10`, `R11F_G11F_B10F` where the canvas is opaque and that format passes the test too | As on core WebGPU with the float target. Without it, each shader tone maps its own result. MSAA then averages the samples as in compatibility mode. With FXAA or none, the final pass reads the color as it is, and FXAA smooths its edges. |

Where the render scale can drop below 1, the final pass runs in two steps. It scales the image up with GSR 1 ([The post-processing chain](post-processing.md#below-the-whole-canvass-render-scale)). On phones and tablets the render scale can drop by default, so there the final pass usually runs.

High dynamic range (HDR) color keeps light brighter than white until the tone mapping. It needs a float target that the GPU can draw into, with 4 samples for MSAA. Compatibility mode allows no MSAA on 16-bit float targets, so there MSAA takes the 8-bit path, and FXAA and none keep HDR color.

<details>
<summary>Technical details: the float target test on WebGL2</summary>

Some WebGL2 devices draw into no float target at all. On WebGL2, `engine.report.webgl2.floatRenderTargets` gives the result of the engine's test for `RGBA16F`, `RGBA32F` and `R11F_G11F_B10F`. The target must be complete and keep values above 1. For MSAA it must also take 4 samples. The scene color format of each tier is chosen in [limits.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/limits.ts).

</details>

Both paths show the same colors. Edges differ a little, because the 8-bit path averages MSAA's samples after the tone mapping. FXAA compares and blends colors as the tone mapping would show them on both paths, so bright edges stay smooth ([Color management](color-management.md#the-8-bit-path)).

<details>
<summary>Technical details: render targets on tiled phone GPUs</summary>

Phone GPUs draw in tiles, and each write of a tile back to memory costs time and power. So each render pass discards the targets that no later pass reads: the depth, and with MSAA the samples once they are averaged. Chrome 146 and later also offer transient attachments. Where the browser has them, those targets take that usage, so they can stay in the GPU's tile memory. `engine.report.webgpu.transientAttachments` says whether the browser has them. On WebGL2 the engine tells the driver the same with `invalidateFramebuffer`.

</details>

## Depth on each tier

The engine draws reversed depth: the near plane stores 1 and the far plane stores 0. Floating-point numbers are most precise near 0, where reversed depth puts far surfaces. Standard depth stores 0 at the near plane instead. Far from the camera it runs out of precision, and two close surfaces flicker through each other (z-fighting).

| Tier | Depth | Surfaces 1 cm apart stay apart |
| --- | --- | --- |
| WebGPU | Reversed, in a 32-bit float buffer | Out to 10 km |
| WebGL2 with the `EXT_clip_control` extension | Reversed, in a 32-bit float buffer | Out to 10 km |
| WebGL2 without it | Reversed, in WebGL2's range from -1 to 1 | Out to about 250 m |

WebGL2 maps depth into a range from -1 to 1, which loses most of the precision that reversed depth gives. The `EXT_clip_control` extension sets the range from 0 to 1, as on WebGPU.

In the engine's tests, Chrome, Safari and Brave have it on a MacBook Pro. So do Chrome on a Galaxy S24+, and Safari and Brave on an iPad Pro. Firefox on macOS does not. Without the extension, the engine keeps reversed depth in the range from -1 to 1. In every browser tested, that fought in fewer pixels than standard depth.

The distances come from the engine's depth precision test on a MacBook Pro, with the camera's near plane at 0.1 m. The field `engine.capabilities.depth` says which depth the device draws: `reversed`, or `reversed-gl` on WebGL2 without the extension. In both, depth textures such as [shadow maps](shadows.md) hold the same values as on WebGPU. Shaders that read depth then work the same on every tier. The `?depth=standard` switch below gives a third value, `standard`.

## Capability flags

The engine reads what the device can do at startup and exposes it as `engine.capabilities`. [The API reference of the engine](../api/reference/engine.md#enginecapabilities) lists its members.

The `features` field lists the WebGPU adapter's optional features. On WebGL2 it lists the extensions that the engine asks for and the browser has. The `limits` field gives the WebGPU adapter's limits, and is empty on WebGL2. The engine acts on these tests:

- the tier itself, which gives compute shaders and indirect draws on WebGPU
- each texture compression family: BC, ETC2 and ASTC
- multi-draw on WebGL2 (`WEBGL_multi_draw`)
- GPU timer queries on WebGPU (`timestamp-query`)
- rendering into 16-bit and 32-bit float textures, and into the packed `R11F_G11F_B10F` format, on WebGL2 (`engine.report.webgl2.floatRenderTargets`)
- transient attachments on WebGPU (`engine.report.webgpu.transientAttachments`)

On an Apple GPU in WebKit, the engine also measures whether direct draws are faster than its indirect draws. WebKit is the engine of Safari and of every browser on iPhone and iPad. It checks each indirect draw at a fixed cost, which direct draws do not pay. The measurement is in [draw-path-probe.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/gpu/webgpu/draw-path-probe.ts).

That is not a capability flag. The `directDraws` field reports the choice, and it is false on WebGL2, which always draws directly. The `drawPath` field says why the engine took its path, and it is reported in [limits.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/limits.ts). On other devices it is `not-apple-gpu-in-webkit`, since they skip the measurement.

`hdr` says whether the engine took the HDR path ([Color and anti-aliasing on each tier](#color-and-anti-aliasing-on-each-tier)). `hdrDisplay` says whether the canvas shows [light brighter than white](color-management.md#light-brighter-than-white) on an HDR screen.

Code that uses an optional feature checks this object first. A sketch reads the same values in its context, as `ctx.engine.capabilities`.

## The portable budget

The WebGPU path stays inside WebGPU's default limits, and inside compatibility mode's limits where those are lower. Anything beyond them needs a capability flag and a fallback. Some of the numbers the engine plans around:

| Limit | Budget |
| --- | --- |
| Bind groups | 4 (the engine uses all 4) |
| Compute threads per workgroup | 128 |
| Uniform binding size | 16 KB |
| Color attachments | 4 |
| Texture size | 4096 pixels for loaded textures. The canvas and the render targets of its size reach 8,192 pixels on core WebGPU and 4,096 in compatibility mode (`engine.capabilities.maxCanvasSize`) |
| Texture array layers | 256 |
| Buffer size | 256 MB |
| Storage binding size | 128 MB |
| Storage bindings in a vertex shader | None in compatibility mode, which allows none by default. Per-instance data reaches vertex shaders through vertex buffers |
| Storage buffers in a fragment shader | 3, below compatibility mode's 4 |
| Objects and instance rows in one scene | 2,097,152, since each takes 64 bytes of a storage binding |

These budgets are in [drawlist.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-gpu/src/drawlist.rs) and [gpu_driven/mod.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/gpu_driven/mod.rs); the array-layer count is in [textures.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/textures.rs). The storage bindings of each shader stage come from the bind group layouts in [pipelines.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/gpu/webgpu/pipelines.ts).

The storage binding is the one limit the engine raises past this budget. When a device offers larger storage bindings and buffers, the engine asks for them. A scene there can hold more objects and instance rows, up to the 8,388,480 that one culling pass covers. `engine.capabilities.maxInstances` gives the number for the device. A call that would take a scene past it fails with [E1501](../errors/E1501.md).

On WebGPU, development builds warn once when a scene passes 2,097,152, because a device with the default limits refuses that scene.

On WebGL2 the limit follows the largest texture the device allows. Each object's matrix takes 3 texels of a data texture, 512 matrices to a texel row. That is 2,097,152 objects and instance rows at 4,096 pixels, and 8,388,608 at 16,384. Larger textures hold no more, because the list of visible objects can name at most 8,388,608. WebGL2 promises at least 2,048 pixels, which holds 1,048,576.

`engine.capabilities.maxInstances` gives the number on WebGL2 too. On WebGL2, development builds warn once when a scene passes 1,048,576, because a device with the smallest textures refuses that scene.

Engine memory holds the rows too. A page with worker threads gives the engine 1 GiB by default. That is the supported maximum, and it holds about 5 million instance rows. The `memory` option of `createEngine` accepts up to 4 GiB, but each larger value is a measurement on one device ([Page API](../api/engine.md#memory)). A call that needs more memory than the engine can get fails with [E1109](../errors/E1109.md).

A 2018 iPad Pro on iPadOS 26 reports almost exactly WebGPU's default limits, which makes it a good test that the budget holds.

## Never branch on GPU names

Some browsers hide the GPU's name. Firefox on macOS reports every adapter detail as empty, and Brave can hide them by design. A name also does not tell you which features the engine turned on. Read `engine.capabilities` instead.

The engine itself reads a name only to work around a measured cost of one browser on one kind of GPU. The direct draw path is such a case. It runs only on an Apple GPU in WebKit, where the engine measures it faster. A noisy measurement on another device then cannot pick it.

## Devices with two GPUs

Some laptops have a separate graphics chip next to the one built into the processor. The engine asks the browser for the faster one. `createEngine({ powerPreference: 'low-power' })` asks for the one that saves battery instead. The browser treats either as a request. The engine's capability check and its renderer ask for the same GPU, so the reported features and limits match the GPU that draws. A device with one GPU ignores the option.

## Ship one GPU path

A production build can ship the shaders of one path alone. It suits a deployment whose browser always offers that path. The engine then refuses a tier that the build lacks, with [E1308](../errors/E1308.md), even where the browser offers it.

`engine.report` still describes the browser, and `engine.capabilities.tier` still names the path that the page draws with. The Vite plugin's `shaders.gpuPaths` option makes such a build, and the build is smaller than one of both paths ([Ship a subset of the GPU paths](../guides/shader-builds.md#ship-a-subset-of-the-gpu-paths)).

## Choosing a tier for testing

`createEngine({ gpu: 'webgl2' })` forces a tier, and so do the URL switches `?gpu=webgpu`, `?gpu=compat` and `?gpu=webgl2`. A device can then test every path it supports. Use them for testing only; in production, let the engine choose. The [Testing guide](../guides/testing.md#switches-for-tests) lists many of the switches.

Other switches make one device test the paths of other devices. They cover copied uploads, shader compiles without the parallel compile extension, the 8-bit color path, each WebGL2 depth mode and each compressed texture family. The engine reads them in development builds, or in a production build with the Vite plugin's `urlSwitches` option on.

Copied uploads test a browser that refuses to read the shared memory, so it gets a copy of each upload ([Architecture](architecture.md#one-frame)). The switches `?load-frames=on` and `?load-frames=off` force or stop the frames that upload without drawing. Without a switch the engine records them on every device.

The switch `?depth=` forces a WebGL2 depth mode: `reversed`, `reversed-gl` or `standard`, where the near plane stores 0 and the far plane 1. A browser without `EXT_clip_control` cannot draw `reversed`, so it draws its own mode instead. Shadow maps hold the same depth values as on WebGPU in `reversed` and `reversed-gl`. In `standard` they would hold them the other way around, so WebGL2 draws no shadows in that mode.

<details>
<summary>Technical details: the packed scene color format</summary>

The switch `?scene-format=` picks the HDR scene color's format where the device can draw it. The value `rg11b10` takes the packed small float format of 4 bytes a pixel, and `rgba16f` takes 16-bit floats of 8 bytes. The small format keeps 6 bits of mantissa in red and green and 5 in blue, against 10 in a 16-bit float. The scene shaders dither each write into that format, so a smooth light keeps its level and does not band. On WebGL2 it serves measurements of its cost and of banding in dark gradients. Without the switch, WebGL2 keeps `RGBA16F`: on the phones measured, the small format drew no faster.

</details>

## When the GPU goes away

A WebGPU device can be lost, for example after a driver reset, and so can a WebGL2 context. The thread that draws then makes a new device, or waits for the context to come back. It draws the whole scene again from data the engine kept. Whatever came from a file loads its file again: a texture, a light map, a light probe grid, an environment map, a cube map or a color grading table. The loss handling is in [loss.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/render/loss.ts), and the recovery in [recovery.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/render/recovery.ts).

On a phone or a tablet the engine also keeps a copy of each texture's texels after their upload, so those maps come back too. The `keepTextureCopies` option of `createEngine` turns that on or off on any device ([Page API](../api/engine.md#options)). Keeping the copies costs about one more copy of each image in memory. Where no copy is kept, such a texture of your own draws without its map until the sketch gives it texels again, or its `remake` function does ([Textures](../api/textures.md#when-the-browser-takes-the-gpu-away)).

The sketch worker keeps running, so your sketch's state survives. If no new device starts, or the GPU is lost again and again, also in the lowest quality tier, the engine stops drawing and reports [E1302](../errors/E1302.md). The error's `gpu` field says whether the scene is too heavy for the device ([When the scene is too heavy](../guides/loading-screens.md#when-the-scene-is-too-heavy-for-the-device)).

`onGpuChange` tells the page and the sketch when the GPU went away, and when the first frame after that is done. [When the GPU goes away](../guides/loading-screens.md#when-the-gpu-goes-away) shows a game that saves and shows a panel.

The engine also gives the GPU away itself while the browser keeps the page in its back-forward cache, where it keeps texture copies. A cached page would otherwise hold all its GPU memory, and on a phone with little memory the next page could lack it. When the page shows again, the thread that draws makes a new device and draws the scene again, as after a loss. This counts as no loss.

## The age of devices

We support devices first sold in the last five years. Older devices may work, but we do not test them or promise that they work. The age counts from the first day that the model was sold in any country, not from the day that you bought yours.

The engine does not read a device's age, and it blocks no device for it. An older device whose browser meets the [minimum version](#minimum-browsers) still starts.

[Tested devices](tested-devices.md) lists the models that pass the engine's device tests.

## Minimum browsers

| Browser | Minimum version |
| --- | --- |
| Safari on macOS, iOS and iPadOS | 18 |
| Chrome and Edge | 91 |
| Firefox | 89 |

WebAssembly SIMD sets the minimums of Chrome, Edge and Firefox. In an older browser, and in Safari before 16.4, `createEngine` fails with [E1303](../errors/E1303.md) instead of taking a slow path. The page can then show its own message.

Safari 16.4 and 17 pass the engine's feature tests, but the engine meets faults there that no test finds in advance. So null3D does not support Safari before 18, and `createEngine` fails there with [E1306](../errors/E1306.md) before it starts a worker or asks for memory. Every browser on iPhone and iPad runs Safari's WebKit engine, so Chrome, Edge and Firefox on iOS and iPadOS before 18 fail the same way. The browser check is in [browser-check.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/browser-check.ts).

<details>
<summary>Technical details: how the engine detects old Safari</summary>

On a phone with 4 GB of memory, Safari 17 refused the engine's shared memory. Its WebGL2 compiler also rejected a shader of the standard material. A page that the null3D Vite plugin builds still starts the core's download as its HTML arrives, and leaves it unread.

The check reads the browser's user agent. An `AppleWebKit/` number of 600 or more marks Apple's WebKit, and the check then reads Safari's `Version/` part, or else the iOS or iPadOS version. Chrome, Edge, Samsung Internet and Firefox on other systems give no such number, so the check passes them.

The check is in [browser-check.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/browser-check.ts).

</details>

On a cross-origin isolated page, the engine runs worker threads, which wait for each other with `Atomics.waitAsync`. Firefox has it from version 145. In older versions, the threads wake each other with messages instead. The switch `?wake=message` does the same in any browser, for tests.

## Related pages

- [Architecture: threads and the frame](architecture.md): the render worker that owns the GPU.
- [Hosting and cross-origin isolation](../getting-started/hosting.md): the headers that turn on worker threads.
