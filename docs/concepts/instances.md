---
id: concepts/instances
title: Instances and batching
summary: "createInstances; typed-array views; markDirty; automatic batching; per-row colors and values."
---

# Instances and batching

An instance batch draws one mesh with one material many times. Each copy is a row in the batch's typed arrays, with its own position, rotation and scale. Sketch code writes the rows straight into engine memory, with no call per row. The engine then computes and culls the rows in bulk, on its job workers or on the GPU.

<details>
<summary>Technical details: Instances and batching at a glance</summary>

```mermaid
flowchart LR
    code["Sketch code writes rows<br/>into typed arrays"] --> rows[("Batch rows<br/>positions, rotations, scales")]
    rows --> update["The engine's update<br/>dynamic: every row<br/>static: marked rows"]
    update --> world[("A world matrix and<br/>a bounding sphere per row")]
    world --> cull["Culling, row by row,<br/>in each view"]
    cull --> draw["Draws grouped by<br/>mesh and material"]
```

</details>

Use a batch for many copies that you move in loops, such as particles, bullets, crowds, trees and rocks. Use separate objects from `scene.createMesh` when each copy needs a name, a parent or its own setters.

![A field of about 100,000 columns in one instance batch at golden hour, with hover cars streaming above it.](../images/concepts/instances/instances.webp)

One dynamic batch: the sketch writes every column's height in every frame.

## Create a batch

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials }) => {
  const camera = scene.createPerspectiveCamera({ position: [0, 30, 60], target: [0, 0, 0] });
  scene.setActiveCamera(camera);
  scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3 });

  const rocks = scene.createInstances(geometry.sphere({ radius: 0.2 }), 10_000, {
    material: materials.standard({ color: '#8a8a8a' }),
  });
  const positions = rocks.positions;
  for (let i = 0; i < rocks.count; i++) {
    positions[i * 3] = (Math.random() - 0.5) * 100;
    positions[i * 3 + 2] = (Math.random() - 0.5) * 100;
  }
});
```

`scene.createInstances(mesh, count, options)` takes these options:

| Option | Default | What it does |
| --- | --- | --- |
| `material` | None: it is required | The material of every row |
| `dynamic` | `false` | `true` recomputes and uploads every row in use, in every frame. A static batch updates only the rows that you mark. |
| `colors` | `false` | `true` adds a `colors` array: a color for each row, which tints it |
| `values` | `false` | `true` adds a `values` array: four numbers for each row, which a custom material reads |
| `layers` | `1`, layer 0 | The [layers](render-layers.md) of every row, as a 32-bit mask |
| `origin` | `[0, 0, 0]` | The point that every row's position is relative to, kept at full precision: [Batch origins](large-worlds.md#batch-origins) |
| `castShadows` | `false` | `true` makes every row cast shadows: [Shadows](shadows.md) |
| `receiveShadows` | `false` | `true` makes shadows fall on every row |
| `occluder` | `true` | `false` keeps rows from hiding what lies behind them in GPU occlusion culling on WebGPU: [Which objects hide others](culling.md#which-objects-hide-others) |
| `ranges` | `false` | `true` adds a `ranges` array: a start and an end distance for each row, so each row draws in a band of its own: [Distance bands](lod.md#distance-bands) |

`count` is the batch's capacity, which never changes. All rows draw at first. A new batch computes every row in its first frame, so rows that you write before that frame need no mark.

`scene.createInstances(prefab, count, options)` draws many copies of a whole model that `assets.loadGltf` loaded. It takes no material, and makes one batch for each mesh of the model. The batches share one set of rows, so each row places a whole copy. [Models and copies](../api/scene.md#models-and-copies) shows it.

The call and its options are in [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

## The row arrays

| Array | Floats per row | What each row holds | A new row holds |
| --- | --- | --- | --- |
| `positions` | 3 | The position (x, y, z) | 0, 0, 0 |
| `rotations` | 4 | The rotation as a quaternion (x, y, z, w) | 0, 0, 0, 1 |
| `scales` | 3 | The scale on each axis | 1, 1, 1 |
| `colors` | 4 | A linear color (r, g, b, a), with `colors: true` only | 1, 1, 1, 1 |
| `values` | 4 | Four numbers of your own, with `values: true` only | 0, 0, 0, 0 |
| `ranges` | 2 | A start and an end distance, with `ranges: true` only | 0 and infinity |

Row `i` starts at index `i * 3` in an array of 3 floats per row, and at `i * 4` in an array of 4. Rows have no parent, so each position is in world space, relative to the batch's `origin` ([scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts)). Far from the world's origin, give the batch an origin near its rows, so their 32-bit positions stay small and precise.

Mark the rows whose entries in the `ranges` array you change with `markDirty`, as for the other arrays. Culling and the kept shadows then take the new ranges in the next frame. On WebGPU, the GPU's culling reads them from the draw layout in [layout.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/gpu_driven/layout.rs), so an entry that you do not mark may not show until the engine rebuilds its draw tables. Row `i` starts at index `i * 2`.

The arrays are `Float32Array` views of engine memory, made in [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) and updated in [instances.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/instances.rs). The engine's memory can grow when the scene grows: new meshes, batches, materials and lights, and textures made or updated from data. In the single-threaded build, growth empties every older view, and a write to an empty view does nothing. So read the arrays from the batch each time you use them, such as at the start of `onUpdate`. Do not keep them from the setup. A read allocates nothing while the memory keeps its size.

To turn rows, write unit quaternions, whose length is 1. The engine uses a quaternion within about one per cent of unit length exactly as written, so a rounded rotation such as `[0, 0.38, 0, 0.92]` does not move. The engine does not correct an error inside that band: it can stretch or shear the row by up to about four per cent. The engine scales a quaternion further from unit length to unit length, so a mistyped one turns its row without stretching it. The [math helpers](../api/math.md) make unit quaternions without allocating:

```ts
const q = quat.create(); // a scratch quaternion, made once
const up = [0, 1, 0]; // the turn axis, made once

return {
  onUpdate() {
    const rotations = birds.rotations; // birds is the dynamic batch
    for (let i = 0; i < birds.count; i++) {
      const a = time.now * 0.5 + i;
      quat.setAxisAngle(q, up, -a); // turn each bird about the vertical axis
      rotations.set(q, i * 4);
    }
  },
};
```

Rows that you write in `onUpdate` show in that frame.

## Static and dynamic batches

| | Static batch (the default) | Dynamic batch |
| --- | --- | --- |
| Recomputed | Only the rows that you mark with `markDirty` | Every row in use, in every frame |
| Uploaded to the GPU | The marked rows, once | Every row in use, in every frame |
| Best for | Rows that rarely move, such as trees, rocks and buildings | Rows that move in most frames |

The engine does not see a write to a static batch until you mark the rows. `markDirty(start, count)` marks `count` rows from row `start`. With no arguments it marks every row, and with one argument it marks the rows from `start` to the end:

```ts
// In the setup:
const trees = scene.createInstances(treeMesh, 5_000, { material: bark }); // static
const q = quat.create();

// Later, in onUpdate: the tree in row 42 falls over.
quat.setAxisAngle(q, [1, 0, 0], Math.PI / 2);
trees.rotations.set(q, 42 * 4);
trees.markDirty(42, 1); // recompute and upload row 42 only
```

A mark past the batch's capacity throws [E1108](../errors/E1108.md). Development builds also find rows that changed without a mark and raise [E1110](../errors/E1110.md), which names the row. Sprite and point batches get the same check, and release builds leave it out. The mark and the check are in [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) and [unmarked-writes.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/unmarked-writes.ts). A dynamic batch needs no marks, because it recomputes every row in use in every frame. [Static and dynamic objects](static-dynamic.md) compares what each kind uploads. The [terrain demo](https://github.com/null3d-engine/null3d/tree/main/examples/terrain) writes its boulders into a static batch and marks them once. The [custom shader inputs demo](https://github.com/null3d-engine/null3d/tree/main/examples/shader-inputs) does the same for its crystal spiral.

<details>
<summary>Technical details: how the unmarked-write check works</summary>

Before each batch update the check notes the marked rows. It then compares up to 4,096 drawn rows a frame, over all static batches, with the values it read before. The next frame takes the next rows, so a write is found within a few frames at a bounded cost per frame.

</details>

## Pools: draw only the rows in use

`setActiveCount(n)` draws only the first `n` rows. Size a batch for the most rows it will ever need, and keep the rows in use at the front of its arrays. A new active count is cheap: the engine recomputes the rows that come into use, and keeps its draw tables.

```ts
const bullets = scene.createInstances(geometry.sphere({ radius: 0.05 }), 1_000, {
  material: materials.unlit({ color: '#ffd23f' }),
  dynamic: true,
});
let live = 0;
bullets.setActiveCount(0);

function fire(x: number, y: number, z: number): void {
  if (live === bullets.count) return; // every row is in use
  const p = bullets.positions;
  p[live * 3] = x;
  p[live * 3 + 1] = y;
  p[live * 3 + 2] = z;
  live++;
  bullets.setActiveCount(live);
}

function remove(row: number): void {
  live--;
  // Move the last row in use into the gap, so the rows in use stay at the front.
  bullets.positions.copyWithin(row * 3, live * 3, live * 3 + 3);
  bullets.setActiveCount(live);
}
```

Keep each row's own data, such as a velocity, in your own typed arrays in the same row order, and move it the same way. An active count past the capacity throws [E1108](../errors/E1108.md). [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) holds the active count. The [instancing demo](https://github.com/null3d-engine/null3d/tree/main/examples/instances) sets its active count from the quality preset and fills the rows from the middle out.

`destroy()` removes a batch at once and frees its rows. After it, stop using the batch and every array that you read from it. Its calls throw [E1101](../errors/E1101.md), and so do its array getters, such as `positions`, in every build. An array that you read before the destroy can point at memory that the engine gives to another batch.

## Culling

Each row has its own bounding sphere. Its center is the mesh's own center (`mesh.center`), moved by the row's transform, and its radius is the mesh's radius times the row's largest scale. A vertex shader that moves rows far from their origins, as traffic along a lane does, needs `setBoundingRadius(r)`. Without it, the engine culls rows that are still on the screen. The call rebuilds the engine's draw tables, so make it at setup.

In development builds, a value that is not finite throws [E1203](../errors/E1203.md), and a radius of 0 or below throws [E1108](../errors/E1108.md). [Culling](culling.md#how-each-path-culls) explains how each GPU path culls. The row bounds are in [instances.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/instances.rs), the batch calls in [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts), and the grouping of nearby rows in [clusters.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/clusters.rs).

`batch.setFrustumCulled(false)` turns culling off for a batch, so every row draws in every view. It suits a batch whose own count decides what draws, such as an add-on's. A change recomputes every row's bounds and takes effect in the frame that makes it; it rebuilds no draw table.

<details>
<summary>Technical details: how rows are culled</summary>

- Each view culls row by row.
- On WebGPU a compute pass culls, and on direct-draw devices the job workers cull.
- The rows of a blended material are culled one by one on the job workers, on both paths, and sorted back to front.
- On WebGL2 a static batch at rest is tested in groups of 64 nearby rows inside one grid cell. A group that is partly in view draws whole, and the GPU clips the rows outside.
- Both paths skip the rows of static batches in grid cells out of view.
- On WebGL2, a frame that marks a static batch, and the frame after it, test that batch row by row with no cell skipped.

</details>

## Automatic batching

The engine groups what it draws by mesh and material. Objects from `scene.createMesh` and batch rows that share a mesh and a material draw together. They share instanced or indirect draws. So 500 crates from `createMesh` with one mesh and one material draw as cheaply as a batch of 500 rows. The grouping is in [layout.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/gpu_driven/layout.rs). Some groups split:

- On WebGPU, an object with bounds of its own from `setBounds` draws apart from the others.
- On WebGPU, an object with a level bias of its own from `setLevelBias` draws apart in the same way.
- On WebGPU, each object that the skinning pass skins or that has morph targets draws apart. Its pose gives it bounds of its own ([Skinned meshes](../api/animation.md#skinned-meshes) and [Morph targets](../api/animation.md#morph-targets)).
- Objects that are never culled draw apart from the culled ones, in a group of their own for each mesh and material.
- Objects and rows that receive shadows draw with other pipelines than those that do not, so they draw apart from them.
- On WebGL2, the rows of a dynamic batch and of a static batch at rest draw apart from objects with the same mesh and material.

Blended objects and rows draw in the transparent pass, sorted back to front. The [factory comparison](https://github.com/null3d-engine/null3d/tree/main/examples/compare/factory) builds each robot arm from separate meshes, and tells how null3D draws parts that share a mesh and a material together.

The difference is the sketch's own work on the CPU:

| | Separate objects | An instance batch |
| --- | --- | --- |
| Moving one | A setter call, such as `setPosition` | A write to the arrays, with no call |
| Hierarchy | Parents and children | None: each row is in world space |
| Identity | A name and a handle each | A row number |

## Calls that rebuild the draw tables

Some calls change the scene's structure. The next frame then rebuilds the engine's draw tables, which costs more than a normal frame. Creating or destroying a batch or an object rebuilds them, and so do a batch's `setDrawRange` and `setBoundingRadius`. A batch's `setCastShadows`, `setReceiveShadows` and `setOccluder` rebuild them when the value changes. Row writes, `setActiveCount` and `setLayers` never rebuild. [Objects during play](../guides/performance.md#objects-during-play) lists what each call costs, and which calls rebuild.

So create batches in the setup, and pool rows during play instead of creating batches.

## Per-row colors

`colors: true` adds a `colors` array, with a linear RGBA color for each row, white at first. The color multiplies the material's base color and opacity, as a mesh's vertex colors do. It also tints the [light through a thin surface](../api/material-layers.md#light-through-thin-surfaces), so each leaf of a batch glows in its own color. A white material shows each row's color, and a row's alpha below a masked material's cutoff hides the row. Convert an sRGB color, such as a hex string, with the color helpers in [Math helpers](../api/math.md).

![Five instance batches of eight rows each, every row in its own color, beside one gray row of the same material without colors.](../images/concepts/instances/per-row-colors.webp)

Row colors multiply the material's color.

```ts
import { color, defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials }) => {
  scene.setActiveCamera(scene.createPerspectiveCamera({ position: [0, 4, 12], target: [0, 0, 0] }));
  scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3 });
  const balls = scene.createInstances(geometry.sphere({ radius: 0.4 }), 10, {
    material: materials.standard({ color: '#ffffff' }),
    colors: true,
  });
  const rgba = new Float32Array([1, 1, 1, 1]); // a scratch color, made once
  for (let i = 0; i < balls.count; i++) {
    balls.positions[i * 3] = (i - 4.5) * 1.1;
    color.fromHsl(rgba, i / balls.count, 0.8, 0.5); // a linear color
    balls.colors?.set(rgba, i * 4);
  }
});
```

A static batch draws a new color after `markDirty`, as it draws a new position. A material that lets light through draws its rows in its own color. The color array is in [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

## Per-row values

`values: true` adds a `values` array, with four numbers for each row, 0 at first. A [custom material](../guides/custom-shaders.md) reads its row's numbers as `object.values`, a `vec4f`, in its `vertexOffset` and `surface` functions. Use them for whatever changes from row to row: a phase of the wind, an age, a tint or a size. Objects from `scene.createMesh`, and batches without values, read zeros. The [instancing demo](https://github.com/null3d-engine/null3d/tree/main/examples/instances) draws its hover cars with the traffic lanes add-on, whose batches use values and whose shader moves each car.

```ts
import { defineSketch } from '@null3d/engine';

const grass = /* wgsl */ `
fn vertexOffset(input: VertexInput) -> vec3f {
    // Each blade sways in its own phase, more at its tip.
    let bend = sin(frame.time * 2.0 + object.values.x) * 0.2 * input.uv.y * input.uv.y;
    return vec3f(bend, 0.0, 0.0);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor *= mix(vec3f(0.2, 0.5, 0.1), vec3f(0.8, 0.7, 0.2), object.values.y);
    return s;
}
`;

export default defineSketch(({ scene, geometry, materials }) => {
  scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3, castShadows: true });
  const blades = scene.createInstances(geometry.plane({ width: 0.05, height: 0.6, heightSegments: 4 }), 10_000, {
    material: materials.shader({ wgsl: grass, color: '#ffffff', doubleSided: true }),
    values: true,
    castShadows: true,
  });
  const { positions, values } = blades;
  for (let i = 0; i < blades.count; i++) {
    positions.set([(Math.random() - 0.5) * 30, 0.3, (Math.random() - 0.5) * 30], i * 3);
    values?.set([Math.random() * Math.PI * 2, Math.random(), 0, 0], i * 4);
  }
});
```

A batch that casts shadows casts them with its material's vertex offset, so the shadows of the grass sway with the grass. The shadows of such a material draw again in every frame, as the shadows of moving objects do.

Rows with colors or values draw with shader builds of their own, which a page downloads with its first such batch. The rows show from the frame after the builds arrive. A masked batch tests its alpha as the same material does without rows: against its cutoff, by alpha to coverage, or by the alpha hash. The `values` array is in [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts), and `input.instance` in [shaders.toml](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/shaders.toml).

### A row's place and its batch's id

A custom material also reads each row's place in its batch as `input.instance`, from 0, in its `vertexOffset` and `surface` functions. It needs no `values` array: a hue, a phase or a size that follows from the row's place costs the sketch nothing. Every row reads its batch's id as `object.id`, which is `batch.shaderId` in the sketch. [Built-in shader inputs](../shaders/builtins.md#object) describes both.

## Rows that arrive in chunks

An add-on can give the engine rows that arrive in pieces, such as the chunks of a Gaussian splat cloud. A chunk row writer stores each chunk in the engine's memory once. In each frame it then packs the rows that you choose into the batch, in the engine's core. So the sketch copies no rows and runs no loop over them.

1. `const writer = await batch.createChunkRows()` makes the writer. Its code loads on first use.
2. `writer.reserve(count)` makes room for `count` chunks. Call it again when the cloud gets more chunks.
3. `writer.write(slot, chunk)` stores one chunk when it arrives. Do not call it in a frame.
4. `writer.pack(counts)`, in each frame where the chosen rows change, takes one count for each slot. It writes the first `counts[slot]` rows of each chunk into the batch, in slot order, sets the batch's active count and returns that count. Rows past the batch's capacity are left out with no error, so size the batch for the most rows that a frame packs.
5. `writer.forget(slot)` drops one chunk, so it takes no row.
6. `writer.destroy()` frees the chunks.

The batch must own its rows' transforms. A part of a model, or a sprite or line batch, takes no chunked rows.

An add-on writes the chunks through [chunk-rows.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/chunk-rows.ts), and the core keeps them in [chunk_rows.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/chunk_rows.rs). The [splats add-on](https://github.com/null3d-engine/null3d/blob/main/packages/splats/src/system.ts) packs its chunks this way; the [splats demo](https://github.com/null3d-engine/null3d/tree/main/examples/splats) draws it.

## Limits

- Every row of a batch casts and receives shadows alike: give `castShadows` and `receiveShadows` to `createInstances`, or call `batch.setCastShadows(true)` and `batch.setReceiveShadows(true)`. Both are false by default. [Shadows](shadows.md) explains them. Sprite, point and line batches take no shadows.
- An engine holds up to 512 instance batches, sprite, point and line batches included. One more throws [E1102](../errors/E1102.md). A batch of a model takes one batch for each of its meshes.
- Every row counts toward the device's limit of objects and instance rows, whether it draws or not. `engine.capabilities.maxInstances` gives the limit. Each batch of a model counts its rows, so 1,000 copies of a model of five meshes count 5,000 rows. The places in the scene's object tables count toward the limit too, used or not. They start at 1,024, or at one more than `expectedObjects` when `createEngine` sets it ([Engine options](../api/engine.md#options)). They double as the scene grows. So the batches of a scene hold at most the limit less those places. A `createInstances` call that would pass it throws [E1501](../errors/E1501.md).
- Each row takes about 210 bytes of engine memory, or about 300 with colors or values. When the engine cannot get more memory, `createInstances` throws [E1109](../errors/E1109.md). Rows with colors or values also take 32 bytes each of GPU memory.
- On WebGL2 the limit follows the largest texture the device allows. A device whose textures reach only 2,048 pixels, the least that WebGL2 allows, draws 1,048,576. That leaves 1,047,552 rows for batches beside a scene of up to 1,023 objects. [GPU tiers and backends](backends.md#the-portable-budget) gives the numbers.
- Development builds warn once in the console when a scene passes the number that every device of its GPU path draws. On WebGPU that is 2,097,152, the most that devices with WebGPU's default limits draw. On WebGL2 it is 1,048,576. The engine picks the GPU path for each device, so test a scene past 1,048,576 on both paths.
- A row costs the mesh's vertices in every pass that draws it. Many rows of a detailed mesh therefore cost more than their pixels suggest. A hull of 72 vertices drawn 30,000 times is 2,160,000 vertex shader runs for one pass. A depth prepass draws the rows again, because the reflections and ambient occlusion turn one on. Share each vertex between the faces that meet at it where the shading allows a smooth surface. The same mesh with 24 vertices does a third of that work.

The 512-batch cap is in [runner.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/runner.ts) and [limits.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/limits.ts); the row memory is in [instances.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/instances.rs).

## Related pages

- [Static and dynamic objects](static-dynamic.md): what each kind recomputes and uploads.
- [Handles and objects](handles.md): separate objects, and per-object data in your own arrays.
- [Scene](../api/scene.md): `createInstances`. [The API reference of instance batches](../api/reference/scene.md#instancebatch) lists every member of `InstanceBatch` and every option of `createInstances`.
- [Math helpers](../api/math.md): vectors, quaternions and colors for rows.
- [Sprites](../api/sprites.md): batches of quads that face the camera, with the same rows, marks and limits.
- [Points](../api/points.md): batches of squares of one size that face the camera, made of sprite rows.
- [Lines](../api/lines.md): batches of segments between points, with marks and limits of the same kind.
- [The instance batch demo](https://github.com/null3d-engine/null3d/tree/main/examples/instances): 100,000 columns in one batch, whose heights the sketch writes in each frame.
