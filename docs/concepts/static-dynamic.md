---
id: concepts/static-dynamic
title: Static and dynamic objects
summary: "When to mark objects static; setters versus direct array writes; dirty ranges."
---

# Static and dynamic objects

> A single object takes no direct array writes: move it with its setters.

```mermaid
flowchart TB
    subgraph static["Static object (the default)"]
        s1["A setter call"] --> s2["Marks the object dirty"] --> s3["Recomputed in that frame"] --> s4["Uploaded once,<br/>then left on the GPU"]
    end
    subgraph dynamic["Dynamic object"]
        d1["Every frame"] --> d2["Recomputed,<br/>with no dirty checks"] --> d3["Uploaded again"]
    end
```

Every scene object is static or dynamic. The engine recomputes a static object only when you change it, and recomputes a dynamic object in every frame. Mark each object by how often it moves, and the engine does the least work for it.

## The two kinds

| | Static | Dynamic |
| --- | --- | --- |
| Recomputed | Only in a frame where a setter marked it dirty, or where its parent moved | Every frame |
| GPU data | Uploaded once, then left alone | Uploaded every frame |
| Culling in a scene over several [grid cells](culling.md#grid-cells) | Skipped with its whole cell when the cell is out of view, unless a parent above it is dynamic | Tested in every view, every frame |
| Best for | Scenery, buildings, a door that opens now and then | Characters, projectiles, anything that moves most frames |

Objects are static unless you create them with `dynamic: true`. Cameras are the exception: they are dynamic unless you pass `dynamic: false`. `setDynamic` changes the kind from the next frame:

```ts
const door = scene.createMesh({ mesh: doorMesh, material: wood }); // static
door.setRotationEuler(0, Math.PI / 2, 0); // marks it dirty: recomputed and uploaded once

const hero = scene.createMesh({ mesh: heroMesh, material: skin, dynamic: true });
const rock = scene.createMesh({ mesh: rockMesh, material: stone });
rock.setDynamic(true); // it starts rolling
```

A change of kind rebuilds the engine's draw tables in the frame that it takes effect. So choose the kind at creation where you can ([Objects during play](../guides/performance.md#objects-during-play)).

The loop over dynamic objects has no dirty checks and no branches, which suits objects that change in most frames. In a frame where a static object does not change, the engine neither recomputes nor uploads it.

Grid cells are 1,024 m wide, so a scene within 512 m of the origin fits in one cell, and culling skips no cell ([Culling](culling.md#skipping-cells-out-of-view)). In a larger scene, two things keep a cell from being skipped:

- A static object that is never culled, after `setFrustumCulled(false)`, keeps its whole cell in view.
- A static object that a setter moves grows its cell's box. The box shrinks again only when an object changes cells or the draw tables rebuild.

## Hidden objects

An object under a hidden object draws nothing, so the engine stops recomputing it, dynamic or static. It recomputes it in the first two frames after the hide, once for each of its two world buffers, and then leaves it alone. Such an object uploads nothing, and its moves cost only the setter calls. In the frame that shows the hidden object again, every object under it is recomputed, so it draws in its right place at once.

```ts
const spares = scene.createGroup();
spares.setVisible(false);
// 10,000 moving parts under the hidden group cost almost nothing per frame.
const arm = scene.createMesh({ mesh: armMesh, material: steel, parent: spares, dynamic: true });
```

Two things still work under a hidden object:

- The world getters, such as `getWorldPosition`, give the object's place. They work it out from the local transforms of the object and its parents when you call them.
- A camera keeps moving with its parents, so a camera on a hidden body still gives its view. Its parents keep updating too.

The object that you hide keeps updating as before. Only the objects under it stop.

## Setters and direct writes

Move a mesh, a camera or a group with its setters, such as `setPosition`. Every setter marks its object dirty, and the engine recomputes a static object only in a frame where a setter marked it.

Development builds check this rule in every frame:

- A static object that changes without a setter raises [E1110](../errors/E1110.md), which names the object.
- A static [instance batch](instances.md#static-and-dynamic-batches) row that changes without a `markDirty` mark raises the same error.
- A live engine logs the error once and carries on. Hold mode ([Testing your sketch](../guides/testing.md#hold-mode)) stops at it, so a test fails at once.
- Release builds leave the check out.

<details>
<summary>Technical details: how the static check runs</summary>

Before the engine recomputes objects, it compares the position, rotation and scale of each static object with its last values. It compares the bounding sphere too. In a sketch with `onLateUpdate`, it checks again before it recomputes what that callback moved.

Batch rows take turns, at most 4,096 a frame over all batches, so a scene of many rows reports a write within a few frames. The check reads every static object in each frame. In the S2 benchmark, a scene graph of 5,096 objects, it cost about 0.06 ms per frame on WebGPU on a MacBook Pro. On WebGL2 it cost about 0.03 ms per frame.

</details>

Instance batches are where sketch code writes the engine's arrays directly. A loop writes a batch's rows into its typed arrays, with no call per row. Such a write skips every setter, so the engine cannot see it. A dynamic batch needs no mark, because it uploads every row in every frame. A static batch uploads only the rows you mark with `markDirty`. The development check finds a row that you forgot to mark ([Instances and batching](instances.md#static-and-dynamic-batches) tells how).

## Dirty ranges in instance batches

An instance batch is one mesh and one material drawn many times, with one row per copy. Your code writes the rows straight into the batch's typed arrays:

```ts
// A dynamic batch uploads every row in every frame.
const birds = scene.createInstances(birdMesh, 10_000, { material: feathers, dynamic: true });

// In onUpdate:
const p = birds.positions; // Float32Array, 3 floats per row
for (let i = 0; i < birds.count; i++) p[i * 3 + 1] += 0.5 * dt;
```

A static batch uploads only the rows you mark:

```ts
const trees = scene.createInstances(treeMesh, 5_000, { material: bark }); // static

trees.positions[42 * 3 + 1] = 3; // move row 42
trees.markDirty(42, 1); // upload one row, starting at row 42
```

Each row has its own bounds, so culling works per instance. A batch whose rows you mark in most frames loses the WebGL2 savings, because a marked frame tests it row by row ([Culling](culling.md#how-each-path-culls) explains). The [terrain demo](https://github.com/null3d-engine/null3d/tree/main/examples/terrain) marks its boulders this way: it writes them into a static batch and calls `markDirty`.

On WebGPU, each moving row uploads its 48-byte world matrix in every frame, so 100,000 moving boxes upload 4.8 MB per frame. The same boxes standing still in a static batch upload no matrices after the first frame.

## Why it matters on phones

On the WebGL2 path, which many phones use, static objects keep their data on the GPU. A frame uploads no matrices for them, only the list of what is visible.

The list has a 4-byte entry for each visible object or batch row, where a full matrix takes 48 bytes. A static batch at rest takes one entry for each visible group of 64 nearby rows. So 100,000 visible rows of such a batch need about 1,600 entries, or about 6 KB. A frame whose list matches the previous frame's list uploads no list. Marking objects static when they do not move keeps these savings.

## Related pages

- [Handles and objects](handles.md): what a setter writes to.
- [Instances and batching](instances.md): instance batches in full.
- [A dynamic instance batch](https://github.com/null3d-engine/null3d/tree/main/examples/instances): 100,000 columns whose heights the sketch rewrites every frame.
- [A static batch with marked rows](https://github.com/null3d-engine/null3d/tree/main/examples/terrain): the terrain demo writes its boulders into a static batch and marks them once.
- [Architecture: threads and the frame](architecture.md): where in the frame the engine recomputes objects.
- [GPU tiers and backends](backends.md): how each GPU path draws.
