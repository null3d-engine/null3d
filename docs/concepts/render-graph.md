---
id: concepts/render-graph
title: The render graph
summary: "Declared reads and writes; automatic order; transient memory; validation errors; the text dump."
---

# The render graph

null3D draws each frame as a series of passes. A pass is one job for the GPU, such as culling the objects that a camera cannot see, or drawing the scene from the camera. Each pass declares what it reads and what it writes. The render graph reads these declarations before a frame draws.

<details>
<summary>Technical details: The render graph at a glance</summary>

```mermaid
flowchart LR
    objects[("objects")] --> culling["Culling<br/>on WebGPU, except on direct draws"] --> visible[("visible instances")]
    visible --> opaque
    visible -.-> prepass
    subgraph scene["One render pass"]
        prepass["Depth prepass<br/>when on"]
        opaque["Opaque"]
        transparent["Transparent"]
        resolve["Resolve<br/>8-bit path with MSAA"]
    end
    prepass -.-> depth
    opaque --> color[("scene color")]
    opaque --> depth[("scene depth")]
    color --> transparent
    depth --> transparent
    transparent --> final["Final pass<br/>HDR path, or FXAA or none"] --> canvas[("canvas")]
    transparent -.-> resolve -.-> canvas
```

</details>

It puts the passes in order and plans the textures they draw into.

The engine declares its own passes. The [`frame_graph.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/frame_graph.rs) module lists them. A sketch adds scene passes of its own with `render.addPass`, and `render.dumpGraph()` prints the graph ([Render graph API](../api/render.md)). The [`render.ts`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/render.ts) module serves those calls.

In the diagram, boxes are passes and cylinders are data. An arrow into a pass shows what it reads, and an arrow out of a pass shows what it writes.

The opaque and transparent passes share one render pass on the GPU. The final pass takes the scene color to the canvas. On the 8-bit path with MSAA, the resolve pass can take its place, along the dotted arrows. It shares the opaque and transparent passes' render pass.

[The final pass and the resolve pass](#the-final-pass-and-the-resolve-pass) says when.

## The engine's passes

| Pass | Kind | Reads | Writes |
| --- | --- | --- | --- |
| Light clustering | Compute, on WebGPU only | The point and spot lights of the camera's view and of each scene pass that sees one, and the depth range that the light depth pass measured | The list of lights of each cluster of each view, and the fitted slice bounds in its header |
| Light depth | Compute, on WebGPU only, with the `lightFit` setting (on from Medium up), while the camera sees a local light | The camera view's scene depth | The nearest and farthest depth that the next frame's light clustering fits its slices to |
| Culling | Compute, one pass per view (the camera's, and each shadow cascade's and tile's), on WebGPU unless the device draws directly | The world matrix and bounds of every object and instance | The view's visible instances and draw counts |
| Skinning | Compute, on WebGPU only, while the scene has meshes that the vertex shaders do not skin, such as morphed meshes | The meshes' vertices, joints and morph weights | A buffer of skinned vertices, which the shadow and scene passes draw |
| Shadow | Scene, one pass per shadow cascade and per tile of the shadow atlas, in the frames in which it draws | The visible casters of its view | Its layer of the shadow map or of the shadow atlas |
| Depth prepass | Scene, one pass per view, with the `depthPrepass` setting | The view's visible instances | The scene depth |
| Opaque | Scene, one pass per view | The view's visible instances (on WebGPU), the lights of each cluster, and the shadow map and atlas | The scene color and depth |
| Occluders | Scene, one pass per camera view, on WebGPU with the `gpuOcclusion` setting | The instances that showed in the view's last frame | The occluders' depth |
| Depth pyramid | Compute, one pass per camera view, on WebGPU with the `gpuOcclusion` setting | The occluders' depth | The view's depth pyramid |
| Late culling | Compute, one pass per camera view, on WebGPU with the `gpuOcclusion` setting | The world matrix and bounds of every object, and the depth pyramid | The view's visible instances and draw counts |
| Debug lines | Scene, in development builds, in frames with debug drawing | The frame's lines | The scene color and depth |
| Transmission copy | Fullscreen, one pass for the camera, while a surface lets light through, or screen-space reflections or the bounce light are on | The scene color and depth as the opaque pass leaves them | A copy of the opaque color, with blurred levels |
| Transparent | Scene, one pass per view, on while some object blends | The view's blended objects, sorted back to front on the job workers | The scene color and depth |
| Depth copy | Fullscreen, one pass for the camera, while a blended object whose custom material reads the scene's depth draws, or a soft particle fades near it | The opaque scene depth | A copy of it, one texel for each pixel |
| Motion culling | Compute, on WebGPU only, while a pass reads the motion vectors | The world matrix of every opaque object and instance in this frame and the last | The instances that moved, with both matrices |
| Motion | Scene, while a pass reads the motion vectors | The objects that moved, and the last frame's transforms, joints, morph weights and skinned vertices | The motion vectors, tested against the scene depth |
| Motion view | Fullscreen, in development builds, with `debug.view('motion')` | The motion vectors and the scene depth | The scene color |
| A sketch's scene pass | Scene, one per `render.addPass({ kind: 'scene' })`, with its culling and transparent passes | The view's visible instances, the textures it names in `reads`, and those that are ready before the scene draws | Its texture, which the graph keeps between frames |
| A sketch's view | Scene, one opaque and one transparent pass per `scene.createView`, with its culling, after the camera's passes | The view's visible instances | A rectangle of the camera's scene color, and a depth of its own |
| Copy | Fullscreen, one per scene pass, on WebGPU only | The scene pass's image | Its texture, with the rows turned around |
| A sketch's full-screen pass | Fullscreen, one per `render.addPass({ kind: 'fullscreen' })` | Its input image, the scene depth if its WGSL reads it, and the textures of other passes that it reads | Its texture, which the graph keeps between frames |
| A sketch's compute pass | Compute, one per `render.addPass({ kind: 'compute' })` | The textures of other passes that it reads | Its texture, a storage texture that the pass writes and that the graph keeps between frames |
| Resolve | Resolve, on the 8-bit path with MSAA, while the render scale cannot drop below 1 and no effect needs the final pass | The scene color | The canvas |
| Final pass | Fullscreen. Runs when any of these holds: the scene draws HDR color; the anti-aliasing is FXAA or none; the render scale can drop below 1; an effect needs it | The scene color | The canvas |

The table lists the core passes. Each effect adds passes of its own while it is on. These are ambient occlusion, screen-space reflections, the bounce light, decals and the transparency layers. So are subsurface scattering, volumetric fog, custom effects, temporal anti-aliasing, depth of field, bloom, automatic exposure, local exposure, outlines and the still accumulation.

The pick pass runs when a page asks what is under a pixel. [The post-processing chain](post-processing.md) describes most of them, and `render.dumpGraph()` lists every pass of a frame.

On WebGL2 the job workers cull the objects and list the lights of each cluster before the frame draws. So the graph has no compute passes there. A shadow pass draws its casters' depth from the light. The opaque pass reads that depth, so every shadow pass runs before it.

[Shadows](shadows.md) says when each cascade and each tile draws.

With the depth prepass on, each view draws the depth of its opaque objects first, in the render pass that then shades them. The opaque pass then shades only the nearest surface at each pixel. [Quality presets](quality-presets.md#the-depth-prepass) says when the prepass saves time.

With GPU occlusion culling on, each camera view's culling pass keeps the large objects that showed in its last frame. The occluders' pass draws their depth into a target of its own, and the depth pyramid pass reads it. The late culling pass tests every object in view against the pyramid, and writes the visible instances again. The occluders' pass must read them before that write.

The depth prepass, where it runs, and the opaque pass then draw what the late culling pass kept. [Culling](culling.md#gpu-occlusion-culling-on-webgpu) describes the method.

## Views and a sketch's passes

A view is the scene seen from one camera, culled on its own. On WebGPU each view has a culling pass, and on WebGL2 the job workers list the visible objects of each view. A start-up measurement can pick direct draws on an Apple GPU in Safari, or in any browser on iPhone and iPad ([Culling](culling.md#how-each-path-culls)). There the job workers list them on WebGPU too.

The camera's view draws the scene color and depth, and the scene color reaches the canvas. Each scene pass that a sketch adds has a view of its own, which draws into its texture. The camera's passes read the texture of every scene pass that a material shows, so those passes run first.

A view that a sketch adds with `scene.createView` draws after the camera's passes. It draws into a rectangle of the camera's scene color through the viewport and the scissor. It has a depth target of its own, so its image covers the camera's there.

WebGPU draws an image's top row first, and materials sample the bottom row at v = 0. So on WebGPU a copy pass turns each pass's image over into its texture. WebGL2 draws the rows in that order already. A reflection view on the HDR WebGPU path is the exception.

It draws into its target directly, and `reflection_uv` turns the rows of the lookups that read it.

A full-screen pass that a sketch adds is a view without a camera. It draws one triangle over its texture, and its shader writes the rows bottom first on both paths, so it needs no copy.

A pass that reads only other passes' textures runs before the passes that read its own. A pass that reads the scene color, the outline mask or the scene depth runs after the camera's passes. So the camera's passes do not read its texture in the same frame: a material that shows it shows the frame before. A custom effect that reads it runs after it.

A compute pass that a sketch adds is a view without a camera too. Its shader writes its texture as a storage texture. A material, an effect or another pass samples that texture in the same frame, because the graph orders the pass before them. A custom material's vertex offset that reads it also draws it in the material's shadow, motion and pick passes.

So the graph orders the pass before those too.

## The final pass and the resolve pass

Where the scene draws HDR color, the final pass reads it and draws the canvas. It applies the exposure and the tone mapping, and encodes the color for the display. In the FXAA anti-aliasing mode it also smooths the edges.

Some devices cannot draw float targets in the anti-aliasing mode. There the scene shaders tone map their own output into an 8-bit target. With MSAA the resolve pass then runs instead of the final pass, while no effect needs the final pass ([Color management](color-management.md#the-8-bit-path) lists them). It draws nothing: the scene's render pass resolves its multisampled color straight into the canvas.

The frame then needs no extra pass, copy or texture.

With FXAA or none, the final pass reads the 8-bit target and keeps its colors. [Color management](color-management.md) covers both paths.

## Why passes are declarations

By default, your sketch code runs in the sketch worker and the render worker draws. The render worker never runs sketch code, so a pass cannot be a function that the engine calls while it draws. A pass is data instead. It gives its kind, the size it draws at, and what it reads and writes.

Because passes are declarations, the engine can:

- check every pass before a frame draws, and report each mistake with an error code
- order the passes from what they read and write
- let neighboring passes share one render pass, and let temporary targets share memory
- switch passes on and off with no new code
- skip passes whose output nothing uses
- print the whole graph as text for people and agents to read

## How the graph orders passes

The [`graph.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/graph.rs) module holds the ordering rules, and [`graph/compile.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/graph/compile.rs) compiles a frame's plan. Two rules decide the order:

1. Passes that write one target run in the order they were declared. The first one that draws into it in a frame clears it, and each later one draws over what the earlier ones left.
2. A pass that reads a target or a buffer runs after every pass that writes it, so it sees what they wrote.

The exception is the occluders' pass. It reads the visible instances before late culling writes them again. So a pass that reads a resource "so far" runs after the writers declared before it, and before the writers declared after it.

Where the rules leave a choice, the graph first runs a pass that can join the open render or compute pass. Next it runs a compute pass: compute passes never share a render pass, so running them early keeps later render passes whole. After that it takes the first pass in the order of declaration.

For example, the resolve pass reads the scene color, so it runs after the opaque pass that draws it. The order holds even when the resolve pass is declared first. On WebGPU the opaque pass reads the visible instances, so the culling pass runs before it.

A sketch's scene pass follows the same rule. The graph runs it before the camera's passes, because a material reads its texture:

```ts
// A scene pass draws the security camera's view into a texture, and the monitor shows it.
const size = [512, 288] as const;
const feed = render.addPass({ kind: 'scene', camera: security, writes: 'security', size });
const shown = { feed: textures.fromPass(feed) };
const screen = materials.shader({ wgsl: monitor, roughness: 0.15, textures: shown });
```

[The security camera demo](https://github.com/null3d-engine/null3d/tree/main/examples/security-camera) shows the whole sketch.

## Targets and memory

A target is a texture that passes draw into. The [`graph.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/graph.rs) module plans them. A temporary target lives for one frame, and the pass that creates it sets its size. That size is the render size, half or a quarter of it, the canvas size, or a fixed size in pixels.

The render size is the canvas size at the render scale, which [dynamic resolution](quality-presets.md#dynamic-resolution) moves.

The engine makes each target of a relative size at the canvas's size, and passes draw into its top-left corner at a lower scale. So a new scale needs no new texture. The engine's scene color and depth are temporary targets.

A kept target holds its contents from one frame to the next, in a texture of its own. The kept targets of [custom passes](../api/render.md) with a `scale`, reflections included, are the exception: each texture takes the render size's share, and a new scale makes it again, so materials read it whole.

Temporary targets share memory when their lifetimes do not overlap. Such targets must also need the same format, size, sample count and usage. For example, a blur can pass an image through three half-size targets in a row. The first one is done before the third one starts, so the two share one texture.

The blur then needs two half-size textures instead of three.

The graph gives each texture only the usage it needs.

<details>
<summary>Technical details: how the graph plans each texture's use</summary>

The graph works out how each texture is used: as a render target, as a texture that shaders sample, or as compute storage. A texture that is only a render target never takes a sampled usage, and the reverse.

</details>

## Scene inputs

A custom material or an add-on feature can read scene resources that the frame makes before it draws:

| Input | What it holds | Made where | Who can read it |
| --- | --- | --- | --- |
| `'sceneColor'` | The scene's color before the tone curve | The camera's opaque and transparent passes | Full-screen effects |
| `'sceneDepth'` | The scene's depth | The camera's opaque pass | Full-screen effects and custom materials |
| `'normals'` | The surface normals | No pass makes them | No reader |
| `'motionVectors'` | How far each pixel's surface moved since the last frame | The motion pass, while temporal anti-aliasing is on or the motion debug view shows it | The engine's temporal resolve and the motion debug view; no custom material, effect or add-on pass |

A feature declares the inputs in its `reads` ([Add-on feature descriptions](../api/features.md#scene-resources)). Only a full-screen effect binds a read, of the scene's color and depth. Every adapter refuses a read that it does not bind with E1223, so a read of `'normals'` fails when the feature is placed.

Only a full-screen effect binds a write too, of the scene's color. Every other adapter refuses a write with E1223. The frame point, band and order place a feature, and its `reads` and `writes` say what its adapter binds or refuses.

No custom material, full-screen effect or add-on pass gets the motion vectors bound. A custom material declares `sceneInputs: ['sceneDepth']` and reads the depth with `sceneDepth` or `sceneDistance` ([Materials](../api/materials.md#the-scene-behind-a-surface)).

A blended material that reads the depth binds a copy of it, one texel for each pixel. The frame makes the copy after the opaque pass and before the transparent pass, so the material never samples the depth target that its own pass writes. While the copy does not exist, a draw binds one texel at the far plane and reads 0:

- in the opaque pass, which runs before the copy;
- in a scene pass or a reflection pass, whose view has no copy of its own.

The frame makes the copy while a material that reads it draws, or while a particle system fades near the surfaces behind it, whatever the quality preset says. A frame with neither makes no copy, no target and no draw.

## Motion vectors

Motion vectors record how far each pixel's surface moved on the screen since the last frame. Temporal anti-aliasing uses them when a sketch turns it on with `post.set({ taa })`, and [motion blur](post-processing.md#motion-blur) with `post.set({ motionBlur })`. No custom effect reads the motion vectors. The motion debug view, `debug.view('motion')`, reads them.

The [`motion.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/motion.rs) module records the pass, and [`motion.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/motion.wgsl) draws it.

The motion pass runs after the transparent pass. It draws only the opaque objects that moved into a target of two 16-bit floats per pixel, with the scene's depth as its depth test.

<details>
<summary>Technical details: how the motion pass finds what moved</summary>

- Objects that a setter or a parent moved, and instance batch rows that changed. On WebGPU a culling pass compares each instance's world matrix with the last frame's and keeps the ones that differ. On WebGL2 the pass draws the camera's draw calls again, without those that hold nothing that changed.
- Skinned and morphed meshes, and custom materials with a vertex offset, in every frame. A vertex offset runs twice: with this frame's time and with the last frame's, so grass that sways in the wind records its sway.
- Masked materials cut the same holes as in the opaque pass. See-through objects write no depth, so they draw no motion.

The target clears to 0 and holds each surface's own motion beyond what the camera's move explains. So a still surface needs no draw. A reader adds the camera's part from the depth and the last frame's camera, and the motion view shows the sum.

To find the motion, the engine keeps the last frame's world matrices, joints, morph weights and skinned vertices on the GPU. At the end of each frame it copies the changed parts there. While no pass reads the motion vectors, none of these passes runs, the engine keeps no last frame's data, and the motion shaders never download.

</details>

Some WebGL2 devices cannot draw the target. There no motion pass runs, and a reader gets the camera's part alone.

## Phone GPUs

Phone GPUs draw in tiles, and copying tiles between the chip and memory takes much of their time. The graph keeps that copying low.

<details>
<summary>Technical details: how the graph keeps tile copies low</summary>

- Neighboring passes that draw into the same targets share one render pass, so the targets stay on the chip between them. The opaque pass and the resolve pass share one render pass this way.
- A render pass stores a target only when a later pass or frame needs it. With MSAA, the engine's render pass resolves the multisampled scene color into a texture for the final pass. On the 8-bit path, it resolves the color straight into the canvas instead. It then discards the multisampled color and the depth, so neither goes to memory.
- A pass that reads the scene color so far, such as the copy for glass, reflections or bounce light, splits the scene's render pass in two. With MSAA, the first part then resolves into a texture of its own, and the last part into the texture that the final pass samples. The first texture takes 4 bytes per pixel of the render size, or 8 with `rgba16float`. Some GPU drivers lose parts of the picture when both resolves go into one texture.
- A target that lives within one render pass takes the transient attachment usage where the browser offers it. The multisampled color and the depth are such targets. The GPU can then keep it in tile memory and never give it memory of its own.

</details>

## Switching passes on and off

The graph can switch a pass on or off with no new declarations. A pass that is off counts as absent. The engine switches its final pass and its resolve pass this way, from the format of the scene color and the anti-aliasing mode. `render.setPassEnabled` switches a sketch's pass, whose texture then keeps its last image.

Once a sketch's pass has been on for a frame, switching it off only skips its recording. The plan stays, so a pass that draws every few frames compiles nothing and makes no target.

## Passes that nothing uses

Some passes are optional: a sketch's scene passes and the passes that serve them. An optional pass runs only while a running pass uses what it writes. The graph culls the others when it compiles, and the passes that only fed them, and their kept textures take no memory. A culled pass counts as switched off.

A scene pass whose texture no material shows costs nothing. [`graph/compile.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/graph/compile.rs) holds the cull.

After a batch of changes, the graph compiles once, before the next frame draws. While nothing changes, it keeps its plan. Compiling reuses the graph's memory, so switching passes allocates no memory in the frame loop.

## Checks

The graph checks the passes each time it compiles, and reports each problem as an error with a code. [`graph/error.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/graph/error.rs) holds the checks:

| Code | Problem |
| --- | --- |
| [E1502](../errors/E1502.md) | A pass uses a target or buffer that no pass creates, or reads one that no running pass writes. |
| [E1503](../errors/E1503.md) | Two passes create the same target, or a pass creates a target that the graph keeps. |
| [E1504](../errors/E1504.md) | The passes form a cycle, so no order works. |
| [E1505](../errors/E1505.md) | A pass draws into targets that cannot share one render pass, or a resolve pass cannot resolve its target into the canvas. Or its color targets pass the budget of every device: 4 targets, of 32 bytes per sample in all. |

The passes that a sketch adds get the same checks. The core checks them when `render.addPass`, `render.removePass` or `textures.fromPass` changes the graph, so the call that breaks the graph throws the error, with the passes and targets by name. An error among the engine's own passes alone is an engine bug.

## The text dump

`render.dumpGraph()` returns the compiled graph as Graphviz DOT text. Paste the text into any Graphviz viewer to see it as a picture. [`graph/dot.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/graph/dot.rs) writes the dump.

- Each render or compute pass that the GPU runs is a box around the passes it runs.
- The number before each pass is its place in the order.
- Each render pass lists its targets, with how it loads and stores each one.
- Each target shows its format, its size and the texture it uses.
- Passes that are off show as dashed boxes, and so do culled passes, marked "culled: nothing uses its output".

Part of the dump of the engine's passes on WebGPU, on a device that draws HDR color:

```dot
digraph "render graph" {
  graph [rankdir=LR, fontname="Helvetica", fontsize=10];
  subgraph "cluster 1" {
    label="compute pass";
    "pass LightClusters" [shape=box, label="1. LightClusters\ncompute pass"];
    "pass Culling" [shape=box, label="2. Culling\ncompute pass"];
  }
  subgraph "cluster 2" {
    label="render pass: full size, 4 samples\nsceneColor: clear, discard, resolve\nsceneDepth: clear, discard";
    "pass Opaque" [shape=box, label="3. Opaque\nscene pass, full size, all layers"];
  }
  subgraph "cluster 3" {
    label="render pass: canvas size\ncanvas: clear, store";
    "pass Final" [shape=box, label="4. Final\nfullscreen pass, canvas size"];
  }
  "pass Resolve" [shape=box, style=dashed, label="Resolve\nresolve pass, full size, off"];
  "resource sceneColor" [shape=ellipse, label="sceneColor\nrg11b10ufloat, full size, 4 samples\ntexture 0: attachment\nresolves into texture 1: attachment, sampled"];
  "pass Opaque" -> "resource sceneColor" [label="creates"];
  "resource sceneColor" -> "pass Final";
  "pass Final" -> "resource canvas";
}
```

## Related pages

- [Architecture: threads and the frame](architecture.md): which thread records the passes and which one draws them.
- [Render layers](render-layers.md): the layer masks that decide what a pass draws.
- [Quality presets, dynamic resolution and frame budgets](quality-presets.md): the settings that switch passes and scale the render size.
- [Shadows](shadows.md): the shadow cascades.
- [Render graph API](../api/render.md): adding passes and printing the graph.
- [The security camera demo](https://github.com/null3d-engine/null3d/tree/main/examples/security-camera): a scene pass that draws a second camera's view for a monitor.
- [Multiple views](https://github.com/null3d-engine/null3d/tree/main/examples/multiple-views): one scene drawn from two cameras in the same frame, split across the canvas or in an inset.
