---
id: api/render
title: Render graph API
summary: "render.addPass for scene passes, reflection passes, full-screen passes and compute passes of your own WGSL that write into textures; half and quarter render sizes; the outline mask as an input; switching and removing passes; render.dumpGraph."
---

# Render graph API

`ctx.render` adds passes of your own to the engine's [render graph](../concepts/render-graph.md). A scene pass draws the scene from a second camera into a texture. `textures.fromPass` gives that texture to materials and sprites, so a minimap, a security camera's screen or a portal shows it.

<details>
<summary>Technical details: Render graph API at a glance</summary>

```mermaid
flowchart LR
    map["Scene pass 'minimap'<br/>from the map camera"] --> texture[("texture 'minimap'")]
    texture --> material["A material's map:<br/>textures.fromPass(pass)"]
    material --> opaque["The camera's passes"]
    opaque --> final["Final pass"] --> canvas[("canvas")]
```

</details>

The pass calls are in [render.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/render.ts).

A reflection pass draws the camera's view mirrored across a plane, for water and polished floors ([Reflection passes](#reflection-passes)). A full-screen pass runs WGSL of your own over a texture, such as a blur step or a texture that the GPU paints ([Full-screen passes](#full-screen-passes)). A compute pass runs a compute shader over a storage texture that materials, effects and passes sample in the same frame ([Compute passes](#compute-passes)). The render graph orders the passes, plans their memory and checks them as one.

## A minimap

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, materials, geometry, textures, render }) => {
  const mapCamera = scene.createOrthographicCamera({ height: 40, near: 1, far: 100, position: [0, 50, 0] });
  mapCamera.setRotationEuler(-Math.PI / 2, 0, 0);
  const map = render.addPass({ kind: 'scene', camera: mapCamera, writes: 'minimap', size: [256, 256] });
  const screen = materials.unlit({ map: textures.fromPass(map) });
  scene.createMesh({ mesh: geometry.plane({ width: 2, height: 2 }), material: screen, position: [0, 1, -4] });
  return {};
});
```

## Scene passes

`render.addPass({ kind: 'scene', ... })` adds a pass from the next frame on and returns a `RenderPass`. The pass calls are in [render.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/render.ts).

![A monitor on a wall shows a night camera's grainy view of the yard behind it.](../images/api/render/security-camera.webp)

A scene pass's texture on a material.

| Option | Meaning | Default |
| --- | --- | --- |
| `kind` | `'scene'`: the pass draws the scene's objects from `camera`. | Required |
| `camera` | The camera that the pass draws from. Its lens takes the texture's shape, so a perspective camera's aspect ratio follows `size`. | Required |
| `writes` | The name of the pass's texture. Other passes name it in `reads`, and `render.dumpGraph()` and errors show it. | Required |
| `size` | The texture's size in pixels, as `[width, height]`, from 1 to `textures.maxSize`. | Give `size` or `scale` |
| `scale` | The texture's size as a share of the render size each way: `1`, `0.5` or `0.25`. The camera's aspect ratio follows the canvas. | Give `size` or `scale` |
| `name` | The pass's name in `render.dumpGraph()` and errors. | `writes` |
| `layers` | The layers of the objects that the pass draws, as a 32-bit mask. | The camera's layers |
| `every` | The pass draws in one frame of every `every`, from the first, and the texture keeps its last image between. | 1: every frame |
| `reads` | The textures of other scene passes that the objects of this pass may show, by their `writes` names. | None |
| `clearColor` | The color that the texture clears to before the pass draws. Its linear components run from 0 to 65504. With it, the pass draws no background. | The scene's background, drawn |
| `clearAlpha` | The alpha that the texture clears to with `clearColor`, from 0 to 1. | 1 |

- A pass runs only while something shows its texture: a texture from `textures.fromPass`, or another running pass that names it in `reads`. A pass that nothing shows costs nothing, not even its texture's memory.
- A pass texture has the scene's samples, and no FXAA. With MSAA the pass draws with the same 4 samples, then resolves. With FXAA, which Low, Medium and High use, the texture keeps one sample per pixel and stepped edges, because FXAA smooths the finished canvas alone. To smooth them, give the pass a `size` twice as large each way as it shows on screen, or pass `antialias: 'msaa'` to `createEngine`.
- A pass never draws an object whose material shows its own texture. So a mirror does not show itself, and a minimap's screen does not appear in the minimap. It also leaves out an object that shows the texture of another scene pass that it does not name in `reads`. To show a mirror in a mirror, add a second pass for it.
- A texture that is ready before the scene draws needs no name in `reads`. A compute or full-screen pass makes such a texture when neither it nor a pass that it reads draws or reads the scene. So plants that sway with the [wind add-on](wind.md) show in every mirror, scene pass and reflection probe. Grass that a compute pass places, on WebGPU and in compatibility mode, shows in none of them, as [instances from a feature](feature-instances.md#limits) draw in the camera's view and the shadow views alone.
- A pass with a `scale` fills its whole texture at any render scale, so a material samples it from 0 to 1 across. Its texture follows the render size: when the engine lowers the render scale to keep up, the texture shrinks with it, and the pass costs less too.
- Passes of every kind share the scene's 32 views with the views of `scene.createView` and with reflection probes. A scene with a probe gives its captures 6 views. The camera takes one view, so at most 31 passes draw at once, and fewer beside other views or a probe. A 32nd pass throws E1220, and a pass with no free view throws [E1501](../errors/E1501.md).

<details>
<summary>Technical details: the pass texture's color and row order</summary>

The texture holds linear color, after the exposure and before the tone curve. On most devices it holds high dynamic range color. A material that shows it, such as an unlit material, multiplies it by the exposure again.

So at an exposure of 1 the camera gets the light that the pass saw. At another exposure, give an unlit material a `color` of 1 divided by the exposure, which may go past 1. The final pass then maps the light as it maps the rest of the scene. That `color` stops at 65504, so this works up to an EV100 of about 15.7 with `exposure` at 1 ([Lighting](../concepts/lighting.md#units-and-exposure)).

Devices that draw 8-bit color tone map in each material's shader: compatibility mode with MSAA, and WebGL2 devices without float targets ([Color management](../concepts/color-management.md)). In compatibility mode the engine turns the pass's colors back to linear as it fills the texture. But they stay tone mapped, so the material that shows the texture applies the tone curve a second time.

With the default curve the image then looks a little lighter in the middle tones. On WebGL2 devices without float targets the texture holds display color, so the image looks brighter and flatter.

The image stands upright on a plane, with v = 0 at its bottom row. A reflection pass's texture on the HDR WebGPU path is the exception: its rows start at the top, so read it with `reflection_uv`.

</details>

### What a scene pass draws

A scene pass draws the scene's objects with their materials, the sun and its shadows where the camera's shadow cascades reach. It draws the ambient and hemisphere lights, the environment's light and the fog. It also draws the point, spot and area lights that its camera sees. Such a light casts its shadow in the pass when the camera's view gives it one. A light that only the pass sees casts no shadow there.

It draws the scene's background behind the objects, the sky included. With a `clearColor`, the texture clears to that color and shows no background, which suits a minimap. It culls each frame in one pass, without occlusion culling.

A pass leaves out what only the camera's view draws:

- [ambient occlusion](post.md#ambient-occlusion);
- [decals](materials.md#how-decals-draw);
- the copy that [transmission](material-layers.md#how-it-draws) reads, so glass shows the environment's light;
- the [weighted blending](materials.md#weighted-blending) layer, so its surfaces draw farthest first, as `'normal'` ones;
- the copy of [the scene behind a surface](materials.md#the-scene-behind-a-surface), so a depth read gives 0;
- an add-on's [instance draws](feature-instances.md#limits);
- the light shafts of the [volumetric fog](../concepts/environment.md#volumetric-fog).

## Reflection passes

![A red box, a green box, a blue ball and a yellow post mirrored in a polished floor under a blue sky.](../images/api/render/reflection-mirror.webp)

A reflection pass on a mirror floor.

```mermaid
flowchart LR
    camera["The camera's view"] --> mirror["Reflection pass 'water':<br/>the view mirrored across the plane,<br/>clipped at the plane"]
    mirror --> texture[("texture 'water'")]
    texture --> water["The water's custom material:<br/>reflection_uv, then s.reflection"]
    water --> opaque["The camera's passes"]
```

`render.addPass({ kind: 'reflection', ... })` draws what a mirror on a plane shows. It draws the camera's view, mirrored across the plane, into a texture of the render size or a part of it. Everything below the plane is clipped, so a riverbed or the floor's underside never shows in the reflection. A custom material reads the texture where its surface shows on the screen. It gives the color to the engine's lighting as the surface's `reflection` ([Surface functions](../shaders/surface-functions.md#reflections)). The mirrored draw is in [mirror.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/mirror.rs).

```ts
import { defineSketch } from '@null3d/engine';

const mirrorFloor = /* wgsl */ `
#import null3d::reflection::{reflection_uv}

var mirror: texture_2d<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let clip = camera.viewProjection * vec4f(input.relativePosition, 1.0);
    let uv = reflection_uv(clip, vec2f(0.0));
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, uv, 0.0).rgb, 1.0);
    return s;
}
`;

export default defineSketch(({ scene, materials, geometry, textures, render }) => {
  // A camera, a light and something to reflect.
  const reflection = render.addPass({ kind: 'reflection', writes: 'floor', plane: { point: [0, 0, 0] } });
  const floor = materials.shader({
    wgsl: mirrorFloor,
    color: '#20242a',
    roughness: 0.05,
    textures: { mirror: textures.fromPass(reflection) },
  });
  const ground = scene.createMesh({ mesh: geometry.plane({ width: 20, height: 20 }), material: floor });
  ground.setRotationEuler(-Math.PI / 2, 0, 0);
  return {};
});
```

| Option | Meaning | Default |
| --- | --- | --- |
| `kind` | `'reflection'`: the pass draws the camera's view mirrored across `plane`. | Required |
| `plane` | The plane: `point`, a point on it in the world, and `normal`, toward the side that the reflection shows. The normal need not have length 1. | Required; `normal` is up, `[0, 1, 0]` |
| `writes` | The name of the pass's texture, as for a scene pass. | Required |
| `scale` | The texture's size as a share of the render size each way: `1`, `0.5` or `0.25`. | The quality preset's `reflectionScale` |
| `every` | The pass draws in one frame of every `every`, from the first, and the texture keeps its last image between. | 1: every frame |
| `shownBy` | The boxes in the world, `{ min, max }`, that hold the surfaces which show the reflection ([Reflections out of sight](#reflections-out-of-sight)). | None: the pass draws whatever the cameras see |
| `name` | The pass's name in `render.dumpGraph()` and errors. | `writes` |
| `layers` | The layers of the objects that the pass draws, as a 32-bit mask. | The camera's layers, which it follows |
| `reads` | The textures of other scene passes that the objects of this pass may show, as for a scene pass. | None |
| `clearColor` | The color that the texture clears to, behind the scene's background, as for a scene pass. | The scene's background color |
| `clearAlpha` | The alpha that the texture clears to with `clearColor`, from 0 to 1. | 1 |

- The pass follows the active camera, its lens and the canvas's shape, so it needs no camera of its own. Its texture follows the render size: `RenderPass.width` and `height` are 0.
- The texture holds the mirrored image, turned around across x. `reflection_uv` from `null3d::reflection` finds the upright place of a surface point in it on every GPU path. It takes the point's clip position. `rippled_reflection` finds what a rippled surface mirrors, from the surface's normal. The lookup decides from the shader permutation, not from the pass that the texture comes from. Read only a reflection pass's texture with it: a scene pass's texture would look flipped on the HDR WebGPU path.
- The pass clips the scene at the plane with the projection's near plane, so the clip costs nothing in any shader. An object that crosses the plane shows only its part above the plane.
- When the camera stands on the plane or below it, the pass draws nothing, and its texture keeps its last image.
- A material that shows the pass's texture never draws in the pass, so the water does not reflect itself.
- With `every` above 1, the reflection lags a moving camera in the frames between draws. Use it where the camera moves slowly.
- The pass culls the scene once more, with the plane as its near plane, and without occlusion culling.

The [meshes-from-arrays demo](https://github.com/null3d-engine/null3d/blob/main/examples/mesh-arrays/sketch.ts) shows the full scene.

### What a reflection draws

A reflection draws the scene's objects with their materials, and the scene's background: the color, texture, environment, cube map or sky that `scene.setBackground` sets. It draws the sun, its shadows where the camera's shadow cascades reach, the ambient and hemisphere lights, the environment's light and the fog.

Fog and the sky's haze thicken along the whole way from the camera to the mirror and on to the object. The mirror's material adds the first part, so leave its `fog` on. The reflection adds the rest.

It draws the point, spot and area lights that the mirrored view sees, as a scene pass does. A light casts its shadow in the reflection when the camera's view gives it one. A reflection leaves out what a scene pass leaves out ([What a scene pass draws](#what-a-scene-pass-draws)).

<details>
<summary>Technical details: a reflection on the 8-bit path</summary>

Devices that draw 8-bit color apply the tone curve twice to a reflection, as to a scene pass's texture. The reflected sky looks a little grayer there.

</details>

### Reflections out of sight

A reflection costs a second drawing of the scene, even while no camera sees the surface that shows it. Name that surface with `shownBy`, and the pass rests while it is out of sight:

```ts
const water = render.addPass({
  kind: 'reflection',
  writes: 'pond',
  plane: { point: [0, 0, 0] },
  shownBy: [{ min: [-20, -0.5, -20], max: [20, 0.5, 20] }],
});
```

A pass at rest costs no GPU work: the engine skips its culling, its clouds and its draws. The first frame that shows a box draws the pass, whatever its cadence, also after a cut. So the surface never shows an old image.

- Give each box room for the surface's waves. An object outside the boxes that shows the reflection may show an old image.
- Give a long or bent surface several boxes, at most 64. The engine joins the boxes past that number into the last one.
- `render.setPassShownBy(pass, boxes)` gives new boxes when the surface moves, as often as once a frame. An empty list says that nothing shows the reflection, and no list ends the test.
- The camera's view counts, and so does each view that draws into a part of the canvas. A pass whose texture another pass or a post effect reads never rests.
- The pass draws once before it first rests.

Ground can hide a surface too. [The terrain add-on](terrain.md) tells the engine about its ground, so a lake behind a hill costs no reflection. For ground of your own, call [`scene.createGroundCover`](reference/scene.md#scene). Give it the lowest height of the ground in each cell of a grid, then say how the ground draws with `show`:

```ts
const cover = scene.createGroundCover({ size: 400, cells: 128, lows });
cover.show(2);  // the ground's vertices stand 2 meters apart
```

Call `cover.hide()` while the ground does not draw. The test runs on the CPU before each frame draws, with the matrices of that frame. It does not see that a building or a tree hides a surface. It also stops early where it would take long, as in the middle of a wide bowl of land. The reflection then draws.

[The water add-on](water.md) names the surfaces of its rivers, lakes and seas.

### Cost of a reflection

A reflection draws the scene a second time. Its cost follows its pixels and the part of the scene that it sees. At half the render size each way it shades a quarter of the pixels. Each quality preset gives it a share of the render size. Low takes a quarter, Medium and High take half, and Ultra takes the whole size. When the engine lowers the render scale to keep up, the reflection's texture shrinks with it, so the reflection costs less too. The reflection draws each object once: it leaves out the [depth prepass](../concepts/quality-presets.md#the-depth-prepass) that the camera's view may have.

The reflection picks its [levels of detail](../concepts/lod.md#how-the-engine-picks-a-level) for its own pixels. At half the render size it draws coarser levels than the camera's view, so it draws fewer triangles too. It leaves out a [small object](../concepts/lod.md#small-objects) only where the camera's view would, so a far lamp keeps its reflection. At the full render size it draws the levels that the camera would.

On High and Ultra, a sky with volumetric clouds marches them for the reflection too. The first two reflections of a scene keep their clouds from frame to frame, as the camera's view does. Each frame then marches one block of their pixels in sixteen, and the pixels that the last frame did not see. A fast flight, a slow machine, and a reflection that draws once in several frames march more blocks in each picture. After a cut, the reflection's first picture marches every pixel. A camera among the clouds, or a sun near the horizon that moves, makes every picture march every pixel, as in the camera's view. Each of the two reflections also holds two half-float pictures of its own size in GPU memory for this.

A third reflection, and one of an orthographic camera, marches every pixel of its sky in each frame. These costs and the memory follow the reflection's pixels, so a smaller `scale` cuts them.

Take S1, the swarm benchmark, with water under 100,000 boxes. On a MacBook Pro on WebGPU, the reflection added about 0.6 ms of GPU time per frame at half size, and 0.7 ms at full size. On WebGL2 it added 0.2 to 0.4 ms.

Small objects such as S1's boxes cost the reflection their vertices at any size, so its size matters most where large surfaces fill its pixels.

## Full-screen passes

![A white ball with a warm orange glow around it, among colored boxes on a grey floor.](../images/api/render/fullscreen-glow.webp)

The outline mask blurred at half size and added by an effect.

```mermaid
flowchart LR
    mask[("outline mask")] --> glow["Full-screen pass 'glow':<br/>blurs the mask at half size"]
    glow --> texture[("texture 'glow'")]
    texture --> effect["Custom effect:<br/>adds the glow to the scene color"]
    effect --> final["Final pass"]
```

`render.addPass({ kind: 'fullscreen', ... })` runs WGSL of your own for each pixel of a texture. The WGSL is a [custom effect's](post.md#custom-effects): it declares `fn effect(input: EffectInput) -> vec4f`, and one compiled WGSL serves both. A pass reads an input image of the camera's view, the scene's depth and textures of its own, and writes its texture, which materials, effects and other passes read. The pass code is in [effect.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/effect.wgsl) and [fullscreen.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/fullscreen.rs).

```ts
import { defineSketch } from '@null3d/engine';

const glowFromMask = /* wgsl */ `
fn effect(input: EffectInput) -> vec4f {
    let texel = 1.0 / effectInputSize();
    var sum = 0.0;
    for (var y = -3; y <= 3; y++) {
        for (var x = -3; x <= 3; x++) {
            sum += effectColor(input.uv + vec2f(f32(x), f32(y)) * 3.0 * texel).r;
        }
    }
    return vec4f(vec3f(2.0, 1.1, 0.3) * sum / 49.0, 1.0);
}
`;

// addGlow, the effect that adds the pass's texture back, is in the details block below.

export default defineSketch(({ textures, render, post }) => {
  // An outlined object, a camera and lights. Width 0 draws the mask alone.
  post.set({ outline: { width: 0 } });
  const glow = render.addPass({ kind: 'fullscreen', wgsl: glowFromMask, writes: 'glow', scale: 0.5, input: 'outlineMask' });
  post.addEffect({ wgsl: addGlow, textures: { glow: textures.fromPass(glow) } });
  return {};
});
```

<details>
<summary>Technical details: the effect that adds the pass's texture back</summary>

```wgsl
var glow: texture_2d<f32>;

fn effect(input: EffectInput) -> vec4f {
    let light = textureSampleLevel(glow, glowSampler, effectPassUv(input.uv), 0.0).rgb;
    return vec4f(input.color.rgb + light * input.color.a, input.color.a);
}
```

</details>

| Option | Meaning | Default |
| --- | --- | --- |
| `kind` | `'fullscreen'`: the pass runs `wgsl` for each pixel of its texture. | Required |
| `wgsl` | WGSL that the null3D Vite plugin compiled, which declares `fn effect(input: EffectInput) -> vec4f`. | Required |
| `writes` | The name of the pass's texture, as for a scene pass. | Required |
| `size` | The texture's size in pixels, as `[width, height]`. | Give `size` or `scale` |
| `scale` | The texture's size as a share of the render size each way: `1`, `0.5` or `0.25`. The texture shrinks and grows with the render scale. | 1, without `size` |
| `input` | The image that the pass reads: `'sceneColor'`, the scene's color as the camera's passes leave it, before custom effects and bloom, or `'outlineMask'`, the [outline](post.md#outlines)'s mask. | None: transparent black |
| `textures` | The texture of each `var name: texture_2d<f32>;` that the WGSL declares, by name, or a texture of one or more layers for a `var name: texture_2d_array<f32>;` declaration: textures from files or data, or other passes' textures from `textures.fromPass`. | None: white |
| `uniforms` | The first value of each field of the WGSL's `struct Uniforms`, by name. | 0 for each field |
| `every` | The pass draws in one frame of every `every`, and the texture keeps its last image between. | 1: every frame |
| `name` | The pass's name in `render.dumpGraph()` and errors. | `writes` |

- `input.uv` and `input.pixel` place the pixel on the pass's own texture, from the top left. `input.size` is that texture's size. `input.color` is the input image at the same place, read with a linear filter.
- `effectColor(uv)` and `effectPixel(pixel)` read the input image at other places, as an effect reads its image. `effectInputSize()` gives the input image's size in pixels, which a pass at half size needs to step one pixel of its input. The depth functions, such as `effectDistance(uv)`, read the scene's depth.
- `render.setPassUniform(pass, name, value)` changes a uniform from the next frame on. It allocates nothing. The textures are fixed when the pass is added.
- A pass runs only while something shows or reads its texture: a material, a custom effect, another pass's `textures`, or a scene pass's `reads`.
- A pass with an `input`, or whose WGSL reads the depth, runs after the camera's passes. A custom effect that reads its texture sees the pass's image of the same frame. A material that shows it shows the image of the frame before.
- With `input: 'outlineMask'`, red holds the outlined objects' coverage and green the parts that nothing hides. Blue marks the surfaces that keep their display color, which the HDR path's final pass reads, so read red and green alone. The mask draws while outlines are on and an object is outlined, or while a material with `toneMapped: false` draws on the HDR path. `width: 0` draws the mask without the engine's line.

<details>
<summary>Technical details: a full-screen pass's color and row order</summary>

A pass texture holds its image's bottom row first, as materials sample it. To read another pass's texture at the place `input.uv`, sample it at `effectPassUv(input.uv)`, as the glow effect above does. A reflection pass's texture on the HDR WebGPU path starts at the top row instead: read it at `input.uv`.

The pass texture holds high dynamic range color where the device draws it, as a scene pass's texture does. On devices that draw 8-bit color, values above 1 clip, and the `'sceneColor'` input holds display color, after the tone curve.

</details>

## Compute passes

`render.addPass({ kind: 'compute', ... })` runs a compute shader over a texture of its own. The shader fills the texture as a storage texture, and materials, effects and other passes sample it in the same frame. The render graph orders the pass before its readers, so no copy and no wait is needed. The compute pass is in [compute.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/compute.rs), and the call that adds it is in [render.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/render.ts).

```ts
import { defineFeature, defineSketch } from '@null3d/engine';

const waves = /* wgsl */ `
@group(0) @binding(0) var<uniform> block: ComputeBlock;
@group(0) @binding(1) var field: texture_storage_2d_array<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
    let size = vec2u(block.drawn.xy);
    if (id.x >= size.x || id.y >= size.y) { return; }
    let p = vec2f(id.xy) / vec2f(size);
    let height = sin(p.x * 30.0) * cos(p.y * 24.0);
    textureStore(field, vec2i(id.xy), 0, vec4f(0.5 + 0.5 * height, 0.0, 0.0, 1.0));
}
`;

export default defineSketch(({ scene, materials, geometry, textures, render }) => {
  const field = render.addPass({
    kind: 'compute',
    description: defineFeature({
      name: 'waves',
      frame: 'background',
      kind: 'compute',
      outputs: { waves: { default: 'black' } },
    }),
    wgsl: waves,
  });
  const water = materials.unlit({ map: textures.fromPass(field) });
  scene.createMesh({ mesh: geometry.plane({ width: 8, height: 8 }), material: water });
  return {};
});
```

| Option | Meaning | Default |
| --- | --- | --- |
| `kind` | `'compute'`: the pass runs `wgsl` once for each workgroup of its dispatch. | Required |
| `description` | A [feature description](features.md) from `defineFeature`. Its `frame` sets the [frame point](features.md#frame-points) where the pass runs. Its one output names the texture that the pass writes. A pass with `buffers` publishes none. It reads and writes no scene resource. | Required |
| `wgsl` | WGSL that the null3D Vite plugin compiled, with a `@compute` entry point. | Required |
| `format` | The texture's format: `'rgba16float'` for high dynamic range color, `'r32float'` for one number per pixel, or `'rgba8unorm'` for 8-bit color. | `'rgba16float'` |
| `history` | The pass keeps two states, and each run reads the state of the run before. See [State between runs](#state-between-runs). | `false` |
| `layers` | The array layers of each state, from 1 to 256, or 128 at most with `history`. A `'writes'` dispatch runs one workgroup along z for each layer. A WebGL2 page draws each layer, up to 32. | 1 |
| `steps` | The runs that a frame records, swapping the two states between them: a whole number from 0 to 65535, where 0 keeps the states as they are. `render.setPassSteps` changes it. A pass without `history` runs once. | 1 |
| `workgroupSize` | The invocations along each axis of a workgroup: x and y up to 128, z up to 64, and at most 128 in all. It must match the shader's `@workgroup_size`. | The shader's `@workgroup_size` |
| `dispatch` | `'writes'` covers the texture: the size divided by the workgroup size, rounding up. Three whole numbers, each from 1 to 65535, give the workgroup counts along each axis. | `'writes'` |
| `size` | The texture's size in pixels, as `[width, height]`. | Give `size` or `scale` |
| `scale` | The texture's size as a share of the render size each way: `1`, `0.5` or `0.25`. | 1, without `size` |
| `textures` | Up to 6 textures that the shader samples, in the order of its map slots: from files or data, or other passes' textures from `textures.fromPass`. | None: white |
| `values` | Up to 32 numbers, which the shader reads as eight vectors in its block. | 0 |
| `fallback` | The fragment form of the pass, which a WebGL2 page runs in its place. | None |
| `buffers` | The two buffers of one instance draw that the pass fills, in binding order: the draw's count word, then its per-instance rows. A pass with buffers has no texture, publishes no output, gives its dispatch counts, and runs on WebGPU alone. | None |
| `every` | The pass runs in one frame of every `every`, and the texture keeps its last image between. | 1: every frame |
| `name` | The pass's name in `render.dumpGraph()` and errors. | The output's name |

The [ocean demo](https://github.com/null3d-engine/null3d/blob/main/examples/ocean/sketch.ts) has the whole sketch, with a WebGL2 fallback.

### What the shader declares

The shader declares its own bindings. Group 0 holds the pass's block at binding 0 and its storage texture at binding 1:

```wgsl
struct ComputeBlock {
    size: vec4f,
    clock: vec4f,
    inverseProjection: mat4x4f,
    u0: vec4f,
    u1: vec4f,
    u2: vec4f,
    u3: vec4f,
    u4: vec4f,
    u5: vec4f,
    u6: vec4f,
    u7: vec4f,
    drawn: vec4f,
    bloom: vec4f,
}

@group(0) @binding(0) var<uniform> block: ComputeBlock;
@group(0) @binding(1) var output: texture_storage_2d_array<rgba16float, write>;
```

- The block holds the render size in `size.xy` and the canvas size in `size.zw`. It holds the sketch time in `clock.x` and the seconds since the frame before in `clock.y`. `inverseProjection` is the inverse of the camera's projection, `u0` to `u7` are the eight vectors of `values`, and `drawn.xy` is the texture's size in texels. It is the same block that a full-screen pass gives its WGSL.
- The storage texture is read as an array of one layer, as every pass texture is sampled. Write layer 0.
- Group 1 binds the `textures` option in the order that the array gives it. A texture array sits at each binding from 0, then each one's sampler after every texture, then the displacement map's array and sampler. A texture that the option leaves out samples as white.
- Read each texture from the layer that the engine gives you, not from layer 0. Textures of one size share a texture array, so yours can lie in any layer of it. The block's last numbers hold the layers, from the end: `u7.w` for the first texture and `u7.z` for the second, down to `u6.z` for the sixth. Leave those numbers out of `values`. For a texture of several layers, add your own layer to the number. It is -1 while the texture is not on the GPU, so let the pass write nothing then:

  ```wgsl
  let layer = i32(block.u7.w);
  if (layer < 0) { return; }
  let texel = textureLoad(source, vec2i(id.xy), layer, 0);
  ```

### Reading the texture in the same frame

- `textures.fromPass(pass)` gives the texture to a material's map, a custom effect's `textures`, or another pass's `textures`. The material shows the pass's image of the same frame when the pass runs before the camera's passes, as `frame: 'background'` or `'opaque'` does. A custom effect that reads it also sees the same frame.
- A custom material's vertex offset that reads the texture orders the pass before every pass that draws the material: the camera's passes, the shadow views, the motion pass and a pick. A tree and its shadow therefore move with the same data. A pass at `'resolve'` or `'post'` draws after the scene, so no shadow or motion pass reads it.
- The feature description's [frame point](features.md#frame-points) sets one ordering rule. At `'resolve'` or `'post'`, the pass reads the scene color, so it runs after the camera's passes. At `'background'`, `'opaque'` or `'transparent'`, the passes that sample its texture order it.
- `render.setPassUniforms(pass, values)` changes the values from the next frame on. The array's first number takes `u0`'s first component. It allocates nothing, so a sketch can change the values every frame.
- A pass runs only while something shows or reads its texture. A pass that nothing reads costs nothing. Switch it with `render.setPassEnabled(pass, false)` while your feature's `ready` says it draws nothing, and set its values from the feature's settings.
- The texture holds zeros until the pass runs, so a reader sees the output's `'black'` or `'transparent'` default. Give the output `'white'` and the call throws E1223.

### State between runs

A solver reads the state that its step before wrote. Give the pass `history: true` and it keeps two
states in its texture, as two ranges of array layers: the first state's layers, then the second's.
Each run writes one state and reads the other, and the frame swaps them between runs.

The shader declares the state of the run before at binding 2 and reads it with `textureLoad`:

```wgsl
@group(0) @binding(2) var history: texture_2d_array<f32>;

// `id.z` is the layer within the state, from 0 to the pass's layers less one.
let before = textureLoad(history, vec2i(id.xy), id.z, 0);
```

Binding 1 holds the state that this run writes, so the shader writes layer `id.z` as it does without
history. A run of 40 Jacobi steps is one pass of `steps: 40`; the frame records 40 dispatches and
swaps the views between them.

```ts
const pressure = render.addPass({
  kind: 'compute',
  description: defineFeature({
    name: 'pressure',
    frame: 'background',
    kind: 'compute',
    outputs: { pressure: { default: 'black' } },
  }),
  wgsl: jacobi,
  format: 'r32float',
  size: [128, 128],
  history: true,
  steps: 40,
});
render.setPassSteps(pressure, 24);  // from the next frame on
```

A material or an effect that declares the texture as `texture_2d<f32>` samples the state that the
last run wrote. A reader that wants both states declares it as `texture_2d_array<f32>` and names the
layers: the first state holds the first `layers` layers, and the second the layers after them.
`texture.layer` gives the first layer of the state that the last run wrote.

A reader of the array names the newest state without counting runs. A run writes the state that the
run before read, so after an odd number of runs the last run wrote the state that the frame started
from.

`render.resetPass(pass)` starts the states again from empty. The next frame clears every layer
before the pass's first run, and after each run the state counts from zero again. A lost device also
starts the states empty, as it starts every texture, so a pass begins again from its seed.

A pass that does not run keeps the state that its last run wrote, as it keeps its image.

A history pass costs about three to four times one state. Size it for its grid, not the canvas. `render.dumpGraph()` does not list the state textures, so count them beside the textures that it lists.

<details>
<summary>Technical details: the memory of a history pass</summary>

On the WebGPU paths the target holds both states as `layers * 2` layers, and the pass keeps two state textures of `layers` layers each: four times the texels of one state. On WebGL2 the fragment form keeps both states in the target's layers and adds one scratch texture of one layer. Before each layer's run, the engine copies the state that the run reads into the scratch.

That is `layers * 2 + 1` layers in all. For a pass of one layer, that is three times the texels of one state.

At `rgba16float` such a pass takes 32 bytes for each texel of one state on the WebGPU paths and 24 on WebGL2. At `r32float` it takes 16 and 12. One layer of 128 by 128 takes 512 KiB on the WebGPU paths and 384 KiB on WebGL2. One layer of 256 by 256 takes 2 MiB and 1.5 MiB.

The largest pass, 4096 by 4096 (the most that `textures.maxSize` allows), would take 512 MiB on the WebGPU paths, which no page should choose by accident.

</details>

<details>
<summary>Technical details: the copy after a history pass's runs</summary>

On the WebGPU paths, each frame that runs the pass copies both states into the target's layers after its runs. That copy moves twice the texels of one state.

</details>

### Reading a region back

`render.readPass(pass, region)` reads a small region of a compute pass's texture, through a promise. The reads are in [pass-reads.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/pass-reads.ts) and [readback.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/readback.rs):

```ts
const { data, width, height, frames } = await render.readPass(field, {
  x: 0, y: 0, width: 8, height: 8,  // texels, counted from the pass's first row and column
});
// Four numbers for each texel, row by row from the pass's first row.
const red = data[(3 * width + 2) * 4];
```

- A region is at most 64 texels each way. `data` holds red, green, blue and alpha for each texel:
  8-bit color reads as a share of 255, and a float format gives the values the pass wrote.
- `layer` names a layer, and it defaults to the state that the pass wrote last. Read one layer of a
  pass of several layers by naming it.
- A stopped pass gives back the last texels that it wrote, because its texture keeps them.
- Throws E1220 for a pass of another kind, a region that is not whole texels, or one larger than 64
  each way. A region that reaches past the pass's texture rejects the promise with E1220, without a
  frame copying it.
- A read that waits when the engine stops, or a call after it stopped, rejects with
  [E1420](../errors/E1420.md).
- A canvas that shrinks between the call and the frame that copies the region skips the
  copy, so the call fails after 240 frames rather than reading past the edge; a page sees the same
  E1220 as a slow read that never lands, and cannot tell the two apart. A pass with no texture gives
  no answer either.
- A read whose bytes the browser fails to give back rejects with E1220 too. Call it again.

<details>
<summary>Technical details: how a read finds its region</summary>

A frame copies the region after the pass's runs, and the GPU puts its bytes in engine memory. The sketch's frame loop answers the promise, so no thread waits. The answer comes one or more frames after the call, and `frames` gives how many.

The rows count as the pass's shader numbers them: the row that its compute form writes at index 0 is the region's first row, on every path. A material shows the image with v = 0 at its bottom row ([Scene passes](#scene-passes)). A full-screen pass reads it at `effectPassUv(input.uv)` ([Full-screen passes](#full-screen-passes)).

On WebGL2 the fragment form writes the pass's own `format`, so a read gives the same values as on WebGPU.

</details>

### WebGL2

WebGL2 has no compute shaders. A WebGL2 page runs the `fallback` WGSL as a full-screen pass. It gets the same values, textures, size, scale and pace. A pass with `history` runs its fragment form once for each step. The fragment form reads the state of the run before as `input.color`. That holds the state's texels at the pixel.

A fragment form writes the same texels as the compute form, so a read by `render.readPass` and a chain of passes give the same values on every path.

A pass of several layers draws each layer in a pass of its own. `input.layer` gives the layer that the draw writes, from 0. Up to 32 layers work on WebGL2, and a pass of more throws E1220. The WebGPU paths draw up to 128 with history and 256 without. The values keep their positions: the fields of the fragment form's `struct Uniforms` start at the same floats as the compute block's `u0`.

Give no fallback when the work needs atomics or shared memory. A fragment shader cannot do those, and neither can it write to a place that the shader chooses. Without a fallback, the pass runs on WebGPU only, and `render.addPass` throws E1220 on WebGL2.

### A pass that fills an instance draw's buffers

`buffers: [draw.counts, draw.instances]` makes the pass write the two buffers of an instance draw from [`scene.addComputeInstances`](feature-instances.md) instead of a texture. The description publishes no output. The pass gives its workgroup counts, such as `[1, 1, 1]` for a shader that writes every instance in one workgroup. A pass fills one target: its texture, or the draw's two buffers.

The shader declares the block at binding 0, the count word at binding 1 and the instance rows at binding 2:

```wgsl
@group(0) @binding(0) var<uniform> block: ComputeBlock;
@group(0) @binding(1) var<storage, read_write> counts: atomic<u32>;
@group(0) @binding(2) var<storage, read_write> instances: array<vec4f>;
```

Each row is four `vec4f`: the three rows of an instance's world matrix, with its translation in each row's `w`, then its ids. The engine copies the count word into the draw's indirect arguments after the pass. The count that the shader writes is then the count that the draw renders. The draw reads the rows through its vertex stage.

Such a pass can join the scene during play without a pause: the frames go on while its shader builds. Until the pass has run, the draw shows the count that you gave it, so leave that count at 0 if the pass writes the rows or the count. A pass that you switch off before its shader is built still runs once, as soon as the engine knows that every shader is built. It then takes the values that it had while it was on. It may run twice in that case, so let each run write the whole count and every row, instead of adding to them. A pass that you remove before its shader is built never runs, so switch it off instead, and remove it later. The rows stay after the run, but each frame starts from the sketch's own count, so give the count with [`draw.setCount`](feature-instances.md) when you stop the pass. When another kind of pass joins during play, the picture stands still until every shader that the scene needs is built.

## Switching and removing passes

- `render.setPassEnabled(pass, false)` stops a pass from the next frame on. Its texture keeps the last image that it drew. It keeps it through a change of quality preset too, while the texture's shape and size stay the same. When the change moves between HDR and 8-bit color, a stopped full-screen pass draws once into its new texture, with its values as they stand. A compute pass's stored state survives a change of the edge smoothing, such as from MSAA to FXAA.
- `render.setPassEvery(pass, every)` makes a pass draw in one frame of every `every`, from the next frame on, and its texture keeps the last image that it drew in between. It compiles nothing, so a sketch may change the cadence whenever the quality preset or the frame budget moves, as often as once a frame. A cadence of 1 draws every frame. In [hold mode](../guides/testing.md#hold-mode) every pass draws in every frame, so a held frame never shows a pass's older picture. The call allocates nothing.
- Switch a pass when a feature starts or stops, and pace it with `render.setPassEvery`.
- `render.setPassShownBy(pass, boxes)` names the surfaces that show a reflection pass, so it rests while no camera sees them ([Reflections out of sight](#reflections-out-of-sight)).
- `render.removePass(pass)` removes a pass and destroys the textures that `textures.fromPass` made of it. On the WebGPU paths, the next frame also destroys the two state textures of a pass with `history`. A pass that you add later starts with empty states. On WebGL2, the one-layer scratch texture of the fragment form stays until another fallback pass takes its place. A pass that is only switched off keeps its states and their memory.
- `pass.live` is false after `removePass`, and `pass.enabled` gives the switch.

<details>
<summary>Technical details: how a switch changes the plan</summary>

Until a pass has been on for a frame, it is out of the plan while off, and switching it on compiles the render graph. After that, its passes stay in the plan while it is off, so the switch compiles nothing. This holds for a pass with a cadence too, though its turn may not have come while it was on.

</details>

## The graph as text

`render.dumpGraph()` returns the whole render graph as Graphviz DOT text: the engine's passes and yours, in the order they run, grouped into the GPU's render passes. Each texture shows its format, size, sample count and the texture that it uses. Passes that are switched off show dashed, and so do passes that nothing reads, with the words "culled: nothing uses its output". Paste the text into a Graphviz viewer to see it as a picture. The graph and its text dump are in [frame_graph.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/frame_graph.rs) and [graph.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/graph.rs).

```ts
console.log(render.dumpGraph());
```

## Cost

- A scene pass culls the scene and draws it again, at its own size. A 256 by 256 minimap costs far less than the main view. A pass at the canvas's size costs about as much as the main view.
- On WebGPU, a full-screen copy turns each scene pass's image upright, at one texel read per texel of the texture. A reflection pass on the HDR WebGPU path draws into its texture directly, and `reflection_uv` turns its lookups. The 8-bit path keeps the copy for it, which also decodes the display color. WebGL2 draws each view upright directly, and a full-screen pass writes its image upright on both paths.
- A full-screen pass costs one triangle over its texture, plus what its WGSL reads, as an effect's pass does: about 0.05 ms of GPU time over the whole canvas on a MacBook Pro ([custom effects](../guides/custom-passes.md#cost)). At half the size each way it shades a quarter of the pixels.
- Each pass texture takes memory for its texels, and for its samples with MSAA, while something shows it.
- To save time, switch a pass off in frames where its image need not change.
- The first frame after `render.addPass` waits until the pass's pipelines are built, and the canvas keeps the last frame meanwhile. Add passes in the setup, and switch them with `render.setPassEnabled` during play.

## Errors

| Code | Cause |
| --- | --- |
| [E1220](../errors/E1220.md) | An option that a pass does not take, or a call given something that is not a pass of the right kind. The list under the table gives each cause. |
| [E1215](../errors/E1215.md) | A full-screen pass's WGSL that the null3D Vite plugin did not compile as an effect, or a compute pass's WGSL without a `@compute` entry point. |
| [E1216](../errors/E1216.md) | A uniform or a texture that the full-screen pass's WGSL does not declare, or a value of the wrong kind. |
| [E1223](../errors/E1223.md) | A compute pass whose feature description is not a compute feature, has no frame point, records in another view, reads or writes a scene resource, or publishes anything but one output whose default is `'black'` or `'transparent'`. |
| [E1501](../errors/E1501.md) | A pass with no free view. Passes, the views of `scene.createView` and a reflection probe's captures share 32 views. |
| [E1502](../errors/E1502.md) | A name in `reads` that no pass writes. Or `render.removePass` on a pass whose texture another pass reads. |
| [E1503](../errors/E1503.md) | A `writes` name that the engine's own passes write, such as `sceneColor`. |
| [E1504](../errors/E1504.md) | A pass that reads its own texture, or passes that read each other's textures. |
| [E1505](../errors/E1505.md) | A pass whose targets one GPU render pass cannot hold together, such as a target of another size. |
| [E1101](../errors/E1101.md) | A call on a pass that `render.removePass` removed. |
| [E1420](../errors/E1420.md) | A `render.readPass` after the engine stopped, or one that waits when it stops. |

Development builds alone check the options of scene, reflection and full-screen passes, and the option names, `name` and `every` of a compute pass. So test a pass in a development build. Every build checks the names that passes write, the pass count, and a compute pass's size, `values`, `textures` and buffers. On WebGPU it also checks the compute shader's options, and on WebGL2 the fallback and the layer count.

The causes of E1220:

- **Any pass:** a `writes` or `name` that another pass has, or a 32nd pass. Both a `size` and a `scale`.
- **Scene passes:** a scene pass with neither a `size` nor a `scale`.
- **Reflection passes:** a plane without a point, a normal of no length, or a `scale` or `every` that it does not take. A box of `shownBy` whose `min` lies above its `max`, or that lacks a corner. A call to `render.setPassShownBy` on a pass of another kind.
- **Full-screen passes:** an `input` other than `'sceneColor'` or `'outlineMask'`.
- **Compute passes:** a compute pass on WebGL2 with no fallback, a workgroup size that a device cannot run, or a format that a compute pass does not write. A compute pass with `history` and an instance draw's buffers, `steps` above one without `history`, more than 128 layers with history, or more than 32 layers on WebGL2. A call to `render.setPassSteps` or `render.resetPass` on a pass of another kind, or more than one step of a pass without history.
- **Compute pass shaders:** a `workgroupSize` other than the shader's `@workgroup_size`, or neither of them. A workgroup past 128 invocations, or past 128 along x or y or 64 along z. A dispatch count outside 1 to 65535, `steps` outside 0 to 65535, or a `history` that is not true or false. More than 32 `values`, a value that does not stay finite as a 32-bit float, or more than 6 `textures`.
- **Compute passes with buffers:** buffers on WebGL2, buffers that are not the two of one instance draw, or the same buffer twice. A `format`, `size`, `scale` or `fallback` beside `buffers`, or a dispatch that is not three workgroup counts.
- **`render.readPass`:** a region that is not whole texels from 0, larger than 64 each way, or past the pass's texture. A layer that is not a whole number, or a pass of another kind.
- **A call given the wrong argument:** something that is not a render pass, given to `render.setPassEnabled`, `render.removePass`, `render.setPassUniform`, `render.setPassUniforms`, `render.setPassSteps`, `render.resetPass`, `render.readPass` or `textures.fromPass`, or a pass of another kind given to them.

The core checks the whole graph when `render.addPass`, `render.removePass` or `textures.fromPass` changes it, so the call that breaks the graph throws.

## Related pages

- [Custom passes and render targets](../guides/custom-passes.md): render-to-texture with examples, reflections, a water recipe, full-screen passes and custom effects.
- [Multiple views](../guides/multiple-views.md): a second camera drawn into a rectangle of the canvas, for split screens and picture in picture.
- [Scene](../api/scene.md#multiple-views): `scene.createView`.
- [Surface functions](../shaders/surface-functions.md#reflections): the surface's `reflection`.
- [The render graph](../concepts/render-graph.md): how the graph orders passes and plans their memory.
- [Textures](textures.md): `textures.fromPass`.
- [The cookbook](../cookbook/index.md#a-screen-that-shows-another-camera): a recipe that draws a camera to a screen.
- [Cameras](cameras.md): perspective and orthographic cameras.
- [The security camera demo](https://github.com/null3d-engine/null3d/tree/main/examples/security-camera): a camera on a pole sweeps a yard behind a wall, and a monitor shows what it sees.
- [The ocean demo](https://github.com/null3d-engine/null3d/tree/main/examples/ocean): it adds three compute passes that transform its wave spectra each frame.
- [The meshes-from-arrays demo](https://github.com/null3d-engine/null3d/tree/main/examples/mesh-arrays): a reflection pass mirrors an island in the water, and a custom material reads it.
- [The vegetation-wind demo](https://github.com/null3d-engine/null3d/tree/main/examples/vegetation-wind): its pass keeps history, and the grass add-on's pass fills instance buffers.

## API reference

[The API reference](reference/render.md) lists every export of this page with its type and description. The engine's doc comments make it.
