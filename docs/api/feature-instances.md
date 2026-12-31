---
id: api/feature-instances
title: Add-on instance draws
summary: "scene.addComputeInstances draws a capacity of instances from your own buffer, with a count that the GPU writes, on WebGPU, and an instance batch that the CPU fills on WebGL2."
---

# Add-on instance draws

`scene.addComputeInstances` draws one shape once for each live instance. It records in the main view alone, at the opaque point.

<details>
<summary>Technical details: Add-on instance draws at a glance</summary>

```mermaid
flowchart LR
    description["defineFeature<br/>frame 'opaque', kind 'draw'"] --> create["scene.addComputeInstances"]
    shader["Your WGSL"] --> create
    vertices["Your shape"] --> create
    create --> buffers["Your count and instance buffers"]
    buffers --> compute["Your compute pass<br/>writes the count and the instances"]
    compute --> convert["The engine's conversion<br/>world rows to camera-relative rows"]
    convert --> list["The frame's draw list<br/>the count copied into the indirect draw"]
    list --> gpu["WebGPU<br/>the GPU's count drawn"]
    create --> batch["WebGL2<br/>an instance batch the CPU fills"]
```

</details>

On WebGPU the live count comes from GPU memory. On WebGL2 the sketch gives it, with `draw.setInstances` or `draw.setCount`. Use it for a large set whose count a compute pass writes each frame, such as foliage that the pass places and culls. The add-on's compute writes the count word and the per-instance rows, and the engine draws exactly that many instances.

This is the adapter for a [feature description](features.md) with `kind: 'draw'` and `frame: 'opaque'`. The description places the draw; the options give the shape, the shader and the capacity. The engine's [feature-instances adapter](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/feature-instances.ts) places the draw.

## A draw of quads

![Six rows of seven discs that a compute pass placed and counted.](../images/api/feature-instances/compute-instances.webp)

The GPU writes the rows and the count.

```ts
import { defineFeature, defineSketch } from '@null3d/engine';

const quads = /* wgsl */ `
#import null3d::mesh::{InstanceIn, clip_position, find_instance, finish}
#import null3d::vertex::mesh_position

struct Varyings {
  @builtin(position) clip: vec4f,
  @location(0) color: vec4f,
}

@vertex
fn vs(@location(0) position: vec3f, i: InstanceIn) -> Varyings {
  let found = find_instance(i);
  var out: Varyings;
  out.clip = clip_position(found, mesh_position(position) * 0.1);
  out.color = vec4f(1.0, 0.6, 0.2, 1.0);
  return out;
}

@fragment
fn fs(in: Varyings) -> @location(0) vec4f {
  return finish(in.color, in.clip.xy);
}
`;

export default defineSketch(async ({ scene }) => {
  scene.setActiveCamera(scene.createPerspectiveCamera({ position: [0, 0, 9] }));
  const description = defineFeature({
    name: 'foliage',
    frame: 'opaque',
    kind: 'draw',
  });
  const draw = await scene.addComputeInstances(description, {
    shader: quads,
    vertices: {
      positions: new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]),
      indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
    },
    capacity: 100_000,
    count: 0,
  });
  // The add-on's compute pass binds draw.instances and draw.counts, then writes them each frame.
  // With no compute pass, `setInstances` writes the rows on both paths; an add-on's compute pass
  // replaces it on WebGPU.
  const row = new Float32Array(16);
  row[0] = 1; row[5] = 1; row[10] = 1; // an identity matrix, in the first three rows
  row[3] = 0; row[7] = 0; row[11] = 0; // the translation, in each row's w
  row[12] = draw.materialIndex; // the first id word names the draw's material
  draw.setInstances(row, 1);
});
```

## The description

`addComputeInstances` reads these fields of the description. The [feature description page](features.md) gives the others: `name`, `outputs`, `provides` and the callbacks.

| Field | What an instance draw takes |
| --- | --- |
| `kind` | `'draw'`. Any other kind throws E1223. |
| `frame` | `'opaque'`. The adapter places no transparent instance draw. |
| `views` | `['main']`. The adapter refuses another view. |
| `reads` | None. The draw binds no scene resource, so a read throws E1223. |
| `writes` | None. The draw writes no scene resource, so a write throws E1223. |
| `band`, `order` | Read, but the opaque pass orders its own draws. |

## The options

| Option | What it gives |
| --- | --- |
| `shader` | The draw's WGSL, which `materials.shader` takes. A full shader finds its instance with `find_instance`, as [Custom shaders](../guides/custom-shaders.md) describes. |
| `vertices` | The arrays of one shape, as `geometry.fromArrays` takes them. |
| `capacity` | The most instances that the draw holds, which sizes its buffers. It is a whole number from 1 to 1,048,576. |
| `count` | The count at the first frame. The default is 0. |
| `layers` | The layers of the draw, as a 32-bit mask. The default, 1, is layer 0. |

The draw's material is opaque. The options take the material's other values, such as `color` and `doubleSided`, with the names that `materials.shader` gives them.

## The buffers

`draw.instances` and `draw.counts` are the engine's buffers for the draw. A compute pass binds them with its `buffers` option, which takes the draw's two handles in binding order:

- `draw.instances` holds `capacity` rows of 16 floats each. Each row is three world-matrix rows, with the translation in each row's `w`, then the ids. The engine's instance buffers hold the same shape. The vertex shader reads a row by `instance_index` through `find_instance`. The first id is the index of the draw's material in the engine's table, which `draw.materialIndex` gives; a compute pass that writes the rows writes it there, so the vertex shader finds the draw's material.
- `draw.counts` holds one 32-bit word: the count that the draw renders.

The engine's vertex shaders read an instance matrix relative to the camera. On WebGPU the engine converts the world rows to that space on the GPU, once for each draw in each frame. The conversion is in [feature_instances.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/feature_instances.rs), with [feature_rows.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/feature_rows.wgsl).

The rows that you write stay world rows, so a camera that moves costs no upload. The engine keeps a second buffer of `capacity` rows for the converted rows, which doubles the memory that the draw's instances take.

<details>
<summary>Technical details: a fill shader that writes one row</summary>

```wgsl
@group(0) @binding(0) var<storage, read_write> counts: atomic<u32>;
@group(0) @binding(1) var<storage, read_write> instances: array<vec4f>;

@compute @workgroup_size(1)
fn main() {
  for (var i = 0u; i < 16u; i++) { instances[i] = vec4f(0.0); }
  instances[0] = vec4f(1.0, 0.0, 0.0, 0.0);
  instances[5] = vec4f(0.0, 1.0, 0.0, 0.0);
  instances[10] = vec4f(0.0, 0.0, 1.0, 0.0);
  instances[12] = vec4f(0.0, 0.0, 0.0, 0.0); // the draw's material index goes here
  atomicStore(&counts, 1u);
}
```

</details>

```ts
render.addPass({
  kind: 'compute',
  description: defineFeature({ name: 'fill', frame: 'opaque', kind: 'compute', band: 'before' }),
  wgsl: fill,
  buffers: [draw.counts, draw.instances],
  dispatch: [1, 1, 1],
});
```

The shader declares the count as `var<storage, read_write> counts: atomic<u32>;` and the rows as `var<storage, read_write> instances: array<vec4f>;`, at the pass group's two fixed storage bindings. A pass fills one target: its texture, or the draw's two buffers. A pass that fills buffers gives its workgroup counts, because it has no target size to divide.

The add-on's compute writes the count each frame. The engine copies the word into the draw's indirect arguments after the compute pass. It does so before the pass that draws. The count that the GPU writes is then the count that the GPU draws. A hidden draw copies nothing, so it draws nothing.

## The count and the instances without compute

WebGL2 has no compute shaders and no storage buffers. There the draw is an instance batch that the CPU fills, and the same shader reads the same instances:

![Standing discs, counted on the GPU, cast shadows on the ground.](../images/api/feature-instances/instances-shadow.webp)

The page fills 64 rows but counts 42; only 42 cast shadows.

```ts
draw.setInstances(rows, liveCount); // rows of 16 floats each, as draw.instances holds them
draw.setCount(liveCount);
```

On WebGL2, each row's matrix is split into a position, a rotation and a scale that the batch's rows carry. A matrix with shear does not split, so keep the rotation and the scale apart.

A row may mirror the shape, with a negative determinant. On WebGPU the count and the rows live on the GPU, so one draw shows them all and culls the same faces of each. Give the material `doubleSided: true` when some rows mirror the shape, or those rows show their inside.

`draw.setCount(n)` works on both paths. On WebGPU it is the count of a frame that the add-on's compute has not written yet. The compute's word replaces it in the same frame. The camera's view and every shadow view draw the word's count. An instance that the GPU counts therefore casts its shadow by that same count.

## Rules

- Run the add-on's compute in `band: 'before'`, as the example does.
- Create the draw in the sketch's setup, or later: a draw that arrives after the first frame draws from the next frame on, on every device.
- Keep the add-on's count at or under `capacity`.

## Limits

- The draw records at the opaque point, and its feature records in the main view alone. The engine still draws the object into the shadow views of the lights that it casts into. The adapter places no transparent instance draw, and none in a reflection or a scene pass.
- The draw records only while the description's `ready` callback answers true. The sketch's thread asks it once each frame. While it answers false the engine records no draw, no count copy and no conversion for it, and draws none of its rows on WebGL2.
- The engine does not cull the draw by the camera's frustum or layers. Your compute's cull, or your count, decides what draws. `draw.setVisible(false)` stops it, and so does a hidden parent.
- The engine does not bound the count. Past `capacity`, the GPU reads past the end of the buffer.
- The conversion uses the main view's camera, so every view, the shadows included, reads the rows converted for that camera.
- The shadow views cull the faces that point away from the light. A thin surface, such as a leaf or a standing disc, therefore casts nothing while the light reaches its back. Give such a draw `doubleSided` to cast from either side.
- On an Apple GPU in Safari, or in any browser on iPhone and iPad, the engine can draw the scene directly, with no indirect draws. `engine.capabilities.directDraws` is then true (see [GPU tiers and backends](../concepts/backends.md)). The first frame sets the path. A scene that holds such a draw by then takes the path that culls on the GPU. A draw that arrives later keeps an indirect draw of its own, and the rest of the scene stays direct.
- The draw binds no scene resource, so a description that names a read or a write throws E1223. The description's `outputs` and `provides` stay with the [feature registry](features.md).

## Errors

| Code | Cause |
| --- | --- |
| [E1223](../errors/E1223.md) | A description that the adapter cannot take, such as a `kind` other than `'draw'`, a `frame` other than `'opaque'`, a view other than `'main'`, or a scene resource in `reads` or `writes`; or a capacity outside 1 to 1,048,576, or a first `count` above it. |
| [E1108](../errors/E1108.md) | `setCount` or `setInstances` got a count outside 0 to the capacity, fewer than 16 floats an instance, or values that the draw does not take. |

## Related pages

- [Building an add-on](../guides/add-ons.md): the package rules and the check.
- [Feature descriptions](features.md): the description that places the draw.
- [Add-on draws](feature-draws.md): a draw over its own vertices, rather than a capacity of instances.
- [Compute passes](render.md#compute-passes): the pass that writes the count and the rows.
- [Grass](grass.md): the add-on's [grass.ts](https://github.com/null3d-engine/null3d/blob/main/packages/grass/src/grass.ts) draws with instance draws.
- [Compute instances in use](https://github.com/null3d-engine/null3d/tree/main/examples/vegetation-wind): the grass add-on draws its blades this way in the Plants in wind demo.

## API reference

[The API reference](reference/feature-instances.md) lists every export of this page with its type and description. The engine's doc comments make it.
