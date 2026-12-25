---
id: api/feature-draws
title: Add-on feature draws
summary: "scene.addFeatureDraw turns a draw feature description into a draw of your WGSL, your vertices, your uniforms and the description's sort place, on both GPU paths and in every thread mode; scene.addFeatureInstances repeats that shape once for each row of a batch."
---

# Add-on feature draws

`scene.addFeatureDraw` draws a shape that an add-on declares. It records in the main view alone, at the opaque, the transparent or the resolve point.

<details>
<summary>Technical details: Add-on feature draws at a glance</summary>

```mermaid
flowchart LR
    description["defineFeature<br/>frame 'transparent', kind 'draw'"] --> create["scene.addFeatureDraw"]
    shader["Your WGSL"] --> create
    vertices["Your vertices"] --> create
    uniforms["Your uniforms"] --> create
    create --> object["A scene object<br/>your shader, your vertex format"]
    object --> list["The frame's draw list"]
    list --> gpu["WebGPU or WebGL2"]
```

</details>

The add-on gives the WGSL, the vertex data of one shape, and the uniforms that change its look. The description says where the draw records, and the band and order say where a blended draw sorts. The engine makes the mesh, the material and the scene object, and records them in the frame's draw list like the scene's other objects. The draw therefore reaches WebGPU and WebGL2, in the pipelined, low-latency and single-threaded modes, with the same picture.

This is the adapter for a [feature description](features.md) with `kind: 'draw'`. The description carries the sorting and the resources; the shader, the vertex format and the uniforms are the draw's own declaration, which this call takes. The engine's [feature-draws adapter](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/feature-draws.ts) places the draw.

## One soft point

The page's examples draw this quad:

```ts
const PLANE = {
  positions: new Float32Array([-0.2, -0.2, 0, 0.2, -0.2, 0, 0.2, 0.2, 0, -0.2, 0.2, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
  colors: new Float32Array([1, 0.3, 0.2, 1, 1, 0.3, 0.2, 1, 1, 0.3, 0.2, 1, 1, 0.3, 0.2, 1]),
  indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
};
```

```ts
import { defineFeature, defineSketch } from '@null3d/engine';

const points = /* wgsl */ `
struct Uniforms {
  softness: f32,
  gain: f32,
}

fn surface(input: SurfaceInput) -> Surface {
  var s = defaultSurface(input);
  let away = length(input.uv - vec2f(0.5)) * 2.0;
  let cover = 1.0 - smoothstep(1.0 - max(material.softness, 1e-4), 1.0, away);
  s.baseColor = vec3f(0.0);
  s.emissive = input.vertexColor.rgb * (material.gain * cover);
  s.alpha = cover;
  return s;
}
`;

export default defineSketch(async ({ scene }) => {
  scene.setActiveCamera(scene.createPerspectiveCamera({ position: [0, 0, 9] }));
  const description = defineFeature({
    name: 'points',
    frame: 'transparent',
    kind: 'draw',
  });
  const draw = await scene.addFeatureDraw(description, {
    shader: points,
    vertices: PLANE,
    uniforms: { softness: 1, gain: 1.5 },
  });
  // Later, from any frame: move or change the draw.
  draw.object.setPosition(1, 0, 0);
});
```

This draws one point. For a cloud, put one square per point in the vertex arrays, or draw many copies of this shape with `scene.addFeatureInstances`, as [Many copies of one shape](#many-copies-of-one-shape) shows.

![Two clouds of colored discs: small, firm discs behind and larger, soft discs in front.](../images/api/feature-draws/feature-draw-clouds.webp)

An opaque and a blended feature draw.

## The description

`addFeatureDraw` reads these fields of the description. The [feature description page](features.md) gives the others: `name`, `outputs`, `provides` and the callbacks.

| Field | What a draw takes |
| --- | --- |
| `kind` | `'draw'`. Any other kind throws E1223. |
| `frame` | `'opaque'`, `'transparent'` or `'resolve'`. A draw records at one of these three points. |
| `band` | `'before'`, `'normal'` or `'after'`. It places the draw against the pass's other blended objects. |
| `order` | The place inside the band. A lower number draws first. |
| `views` | `['main']`. The adapter refuses another view rather than drawing in the wrong one. |
| `reads` | None. The draw binds no scene resource from its description, so a read throws E1223. Read the opaque scene's depth with the material's `sceneInputs`, as [The payload](#the-payload) says. |
| `writes` | None. A draw writes no scene resource, so a write throws E1223. Its objects draw into the camera's image. |

The frame point and the material's blending must agree. With `'opaque'`, the draw needs an `opaque` or `mask` alpha mode. With `'transparent'` or `'resolve'`, it needs the `blend` alpha mode, which is the default for those frames. A draw that names the other one throws E1223, because the engine would draw it in a pass that the description never named.

## The shader

`shader` takes the same compiled WGSL that `materials.shader` takes: a surface function that keeps the engine's lighting, or a full shader with a `@vertex` and a `@fragment` entry point. The plugin compiles it to WGSL and to GLSL ES 3.00, so the draw works on both GPU paths. [Custom shaders](../guides/custom-shaders.md) describes both forms.

A surface function reads the draw's vertex colors as `input.vertexColor` when the vertices have colors. The adapter turns `vertexColors` on for them, so each vertex's color multiplies the surface's base color and emissive light.

## The vertex format

`vertices` holds the arrays of one shape, as `geometry.fromArrays` takes them: `positions`, `normals`, `uvs`, `uvs1`, `colors`, `tangents` and `indices`. The arrays fix the draw's vertex format and its bounds. A surface function needs `uvs`; a full shader reads the attributes at the engine's locations, which the plugin gives in [Custom shaders](../guides/custom-shaders.md#full-shaders).

Geometries are shared, so the engine allocates the draw's buffers once and draws them with the whole scene's draw list. `draw.updateVertices` writes new values into one attribute, and the next frame uploads them. Keep the arrays that you made the vertices with, as `mesh.updateVertices` asks.

## The payload

The uniforms that the add-on declares in `struct Uniforms` are the draw's payload. `uniforms` gives their first values, and `draw.setUniform(name, value)` or `draw.set(values)` changes them at any time without allocating. A uniform reaches the WGSL as `material.<name>`, in a surface function or a full shader. [Surface functions](../shaders/surface-functions.md#uniforms) gives the types and the 32-number limit.

The draw also takes the material's values, such as `color`, `alphaMode`, `blending`, `depthWrite`, `doubleSided`, `map` and `sceneInputs`, with the same names and meanings as `materials.shader`. A texture that its WGSL declares comes from `textures`, as `materials.shader` takes it. `sceneInputs: ['sceneDepth']` lets a blended draw read the opaque scene's depth behind it ([Materials](materials.md#the-scene-behind-a-surface)). It is the one way that a draw reads a scene resource, and the description's `reads` stay empty.

## Where it sorts

A draw's vertex data and material draw as one scene object. The engine culls it by its bounds and draws it once per view that sees it:

- `'opaque'` draws with the pass's other opaque objects, in the engine's own order, which the depth test decides.
- `'transparent'` draws with the blended objects, back to front. The description's band and order place it among them, as `mesh.setRenderOrder` does: `draw.setRenderOrder(order)` changes the place later.
- `'resolve'` blends after the camera's other blended objects. Use it for a draw of soft, heavily overlapping surfaces. A glass or a particle in front of such a draw shows behind it, and a mesh's anti-aliased edge in front of it can show a faint fringe. With one sample, other views and frames before the layer's shaders are ready, the draw blends in the transparent pass, back to front with the other blended objects.

<details>
<summary>Technical details: how the resolve point blends</summary>

While the scene has more than one sample per pixel (MSAA), the camera draws such surfaces back to front into a layer of one sample per pixel, tested against a one-sample copy of the opaque depth, and blends the layer over the scene. Thousands of overlapping blended cards, such as Gaussian splats, then cost one blend per pixel instead of one per sample.

</details>

The draw's scene object, `draw.object`, takes the other object calls, such as `setPosition`, `setRotation`, `setScale` and `setLayers`. Its `setCastShadows(true)` makes the draw cast the shadows of every light that casts them, and its `setReceiveShadows(true)` makes the draw receive them. The draw's own `setVisible` shows and hides it. The draw's own `destroy()` frees its object, its material and its vertices, where `draw.object.destroy()` frees the object alone.

## Many copies of one shape

`scene.addFeatureInstances` draws the same declaration many times. It takes the options of
`addFeatureDraw`, and `instances`, the number of copies. Each copy is a row of an instance batch,
with its own place, rotation, scale, color and four values, which you write in `draw.batch`:

```ts
const cloud = await scene.addFeatureInstances(description, {
  shader: points,
  vertices: PLANE,
  instances: 40_000,
  rows: { colors: true, values: true },
  uniforms: { gain: 1.5 },
});
// Each row places one copy, and colors it. A row's color reaches the shader as the vertex color.
const { positions, rotations, scales, colors, values } = cloud.batch;
for (let i = 0; i < cloud.batch.count; i++) {
  values.set([0.5, 1, 0, 0], i * 4); // four numbers of yours for each row, read as `object.values`
}
```

- The engine culls the rows and, for a blended material, sorts them back to front in each view on
  its job workers, on both GPU paths. A draw of many blended copies therefore needs no sort of its
  own.
- `rows.colors` adds a linear RGBA color for each row, which multiplies the material's color and
  opacity. `rows.values` adds four numbers of yours, which a surface function reads as
  `object.values`. `rows.dynamic` uploads every row in every frame.
- `draw.setCount(count)` draws only the first rows, and `draw.batch` gives the row arrays and their
  calls. Write the rows that draw, then `draw.batch.markDirty(0, count)` for a batch that is not
  dynamic.
- `origin` gives the point that every row's position is relative to, as `scene.createInstances`
  takes it.

## Limits

- The adapter places the main view alone. A scene pass and a reflection pass do not draw a feature draw, and a description that names one throws E1223.
- A draw has one shape and one material, repeated once for each row. A scene that draws a different shape for each copy needs another hook.
- An opaque set whose live count a compute pass writes on the GPU, such as grass that the GPU culls, needs [compute instances](feature-instances.md). Those draw at the opaque point only, so a blended set such as splats stays with this hook.
- The draw binds no scene resource from its description, so a description that names a read or a write throws E1223. The description's `outputs` and `provides` stay with the [feature registry](features.md): the draw provides no lighting slot.

## Errors

| Code | Cause |
| --- | --- |
| [E1223](../errors/E1223.md) | A description that the draw adapter cannot place: another kind, another frame point, another view, a scene resource in `reads` or `writes`, or an alpha mode that draws in the other pass. |
| [E1206](../errors/E1206.md) | Vertex data that makes no mesh, as `geometry.fromArrays` reports it. |
| [E1215](../errors/E1215.md), [E1216](../errors/E1216.md), [E1217](../errors/E1217.md) | WGSL that the plugin did not compile, a uniform or a texture that the WGSL does not declare, or an option that the material does not take. |
| [E1406](../errors/E1406.md) | The draw adapter did not download. |

## Related pages

- [Building an add-on](../guides/add-ons.md): the package rules and the check.
- [Add-on feature descriptions](features.md): the one description shape, its fields and its registry.
- [Custom shaders](../guides/custom-shaders.md): the WGSL that the plugin compiles, surface functions and full shaders.
- [Surface functions](../shaders/surface-functions.md): the surface input, the surface record, uniforms and textures.
- [Render graph API](render.md): the sketch's own passes, which draw into textures.
- [Many copies and the resolve point](https://github.com/null3d-engine/null3d/tree/main/examples/splats): the splats add-on's [system.ts](https://github.com/null3d-engine/null3d/blob/main/packages/splats/src/system.ts) makes the draw, with its instances at the resolve point.

## API reference

[The API reference](reference/feature-draws.md) lists every export of this page with its type and description. The engine's doc comments make it.
