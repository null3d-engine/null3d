---
id: api/raycast
title: Raycasting and spatial queries
summary: "raycast, raycastAny, raycastAll, raycastBatch, overlap queries, pointer events on objects."
---

# Raycasting and spatial queries

A raycast finds where a ray meets the scene's objects. An overlap query finds the objects inside a sphere or a box. Every query tests the triangles of objects and instance rows. Raycasts also hit [sprites, points and lines](#sprites-points-and-lines) where they draw. The engine keeps a tree over the scene's objects and a tree over each mesh's triangles. So a query tests only the few triangles near it.

<details>
<summary>Technical details: Raycasting and spatial queries at a glance</summary>

```mermaid
flowchart LR
    query["A ray, a sphere<br/>or a box"] --> scene["The scene's trees:<br/>static and dynamic objects"]
    scene -->|"objects whose<br/>boxes it meets"| mesh["Each object's mesh tree,<br/>in the mesh's own space"]
    mesh -->|"triangles near<br/>the query"| test["Exact triangle tests"]
    test --> hits["Hits, written into<br/>your own objects"]
```

</details>

The query calls are in [queries.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/queries.ts).

Queries run in the sketch, on the scene. They write their results into objects and arrays that you create once, so a query in every frame allocates nothing. The engine's allocation benchmark checks it in every frame. The [picking demo](https://github.com/null3d-engine/null3d/tree/main/examples/picking) finds the shape under the pointer through `object.on`, which casts the ray itself. The demos' shared [interact.ts](https://github.com/null3d-engine/null3d/blob/main/examples/lib/interact.ts) casts a ray with `scene.raycast` for the pointer.

```ts
import { defineSketch, type RaycastHit, vec3 } from '@null3d/engine';

/** The drone's own layer, which its ray leaves out. */
const DRONE = 1 << 1;

export default defineSketch(({ scene, geometry, materials, time }) => {
  // A camera, a ground and a drone on the drone layer.
  const drone = scene.createMesh({
    mesh: geometry.sphere({ radius: 0.3 }),
    material: materials.standard({ color: '#e8554e' }),
    dynamic: true,
    layers: DRONE,
  });

  // Made once, reused in every frame.
  const from = vec3.create();
  const down = vec3.set(vec3.create(), 0, -1, 0);
  const hit: RaycastHit = { object: null, instance: -1, point: vec3.create(), normal: vec3.create(), distance: 0, triangle: -1 };
  const options = { maxDistance: 50 };

  return {
    onUpdate() {
      vec3.set(from, Math.cos(time.now) * 5, 20, Math.sin(time.now) * 5);
      // Straight down onto the ground: the drone floats one meter above what it passes over.
      const ground = scene.raycast(from, down, options, hit) ? (hit.point[1] as number) : 0;
      drone.setPosition(from[0], ground + 1, from[2]);
    },
  };
});
```

The drone sits on layer 1, and the ray tests layer 0, the default. So the ray never hits the drone itself.

## Raycasts

The raycast and overlap calls are in [queries.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/queries.ts).

| Call | Returns |
| --- | --- |
| `scene.raycast(origin, direction, options, hit)` | True on a hit, with the closest hit written into `hit` |
| `scene.raycastAny(origin, direction, options)` | True when the ray hits anything. It stops at the first hit it finds, so it is the fastest raycast. Use it for line of sight |
| `scene.raycastAll(origin, direction, options, hits)` | The number of hits, written into `hits` nearest first: one hit for each triangle that the ray crosses |

A ray starts at `origin` and runs along `direction`, which needs no unit length. Both are arrays of three numbers. The ray hits nothing behind its origin.

`options` is `undefined` or an object with optional `layers`, `maxDistance`, `pointThreshold` and `lineThreshold`. The default tests layer 0 alone, with no distance limit and no thresholds. [RaycastOptions](reference/raycast.md#raycastoptions) lists them.

A hit has `object`, `instance`, `point`, `normal`, `distance` and `triangle`, and the optional `uv` and `hasUv`. The normal is the unit normal of the hit triangle, on the side that faces the ray's origin. [RaycastHit](reference/raycast.md#raycasthit) lists every field.

`uv` holds where the ray crossed the surface. It blends the three corners' texture coordinates,
weighted by how much of each corner the point lies under. A decal uses it to place itself, and an
in-world screen turns a click into a pixel of its image.

`raycast` sets `hit.object` to `null` after a miss, and leaves the other fields as they were. `raycastAll` fills the first entries of `hits` and returns how many it filled. When the array is too short, it adds hit objects to it. It leaves the entries after the hits as they were, so read only the first ones.

## Rays from the pointer

For clicks and hover on objects, `object.on('click', handler)` casts the ray itself. [Pointer events on objects](input.md#pointer-events-on-objects) describes it.

For a ray of your own, such as one that tests only some layers, `camera.screenToRay(x, y, ray)` writes the ray through a point on the canvas. Pass `input.pointer.x` and `input.pointer.y`, and the ray comes from the frame that was on screen at the pointer's event. Over a view from `scene.createView`, cast the ray with `view.screenToRay` instead, and `scene.viewAt(x, y)` finds that view ([Multiple views](../guides/multiple-views.md#picking-in-a-view)).

```ts
const ray = { origin: vec3.create(), direction: vec3.create() };   // made once
// in onUpdate:
if (input.wasPressed('Mouse0')) {
  camera.screenToRay(input.pointer.x, input.pointer.y, ray);
  if (scene.raycast(ray.origin, ray.direction, { layers: GROUND }, hit)) moveTo(hit.point);
}
```

## Batches of rays

The call `scene.raycastBatch(rays, options, out)` casts many rays at once, on the job workers. Its `rays` array holds six numbers per ray: its origin, then its direction. Its `out` object holds typed arrays with one entry per ray, or three numbers per ray for points and normals. The batch walk through the trees is in [query.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/bvh/query.rs).

Only `distances` is required, and the call fills each other array that you give. It returns how many rays hit something. In a batch of a model with several materials, `parts` gives the place of the hit part, and 0 is the first.

```ts
const COUNT = 1000;
const rays = new Float64Array(COUNT * 6);   // origin x, y, z, then direction x, y, z
const out = {
  distances: new Float32Array(COUNT),        // -1 where a ray hits nothing
  objects: new Array(COUNT).fill(null),
  instances: new Int32Array(COUNT),
  parts: new Int32Array(COUNT),             // -1 for an object and for a miss
  points: new Float32Array(COUNT * 3),
  normals: new Float32Array(COUNT * 3),
};
const hitCount = scene.raycastBatch(rays, { maxDistance: 100 }, out);
```

Each ray's result is the closest hit that `raycast` gives for it. Use a batch for many rays in one frame, such as sensors, lidar or visibility checks for a crowd.

## Pixel-exact picking

`scene.pick(x, y)` finds the object that the camera draws there. It answers through a promise. The engine draws the pick in a frame. The result comes back from the GPU later. Give `x` and `y` as CSS pixels from the canvas's top-left corner. `camera.screenToRay` takes them the same way. The pick's queue and readback are in [picks.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/picks.ts), and the showcases' camera helper calls it in [cinematic.ts](https://github.com/null3d-engine/null3d/blob/main/examples/lib/cinematic.ts).

```ts
// In a click handler: the answer arrives one or more frames later.
scene.pick(240, 180).then((hit) => {
  if (!hit) return;
  const uv = hit.hasUv ? hit.uv : undefined;
  console.log(hit.object, hit.instance, uv);
});
```

The pick draws each object's id into a small image around the point, then reads the id back. So a pick is exact to the pixel only when every source in the scene can draw into that image. Picks are exact on WebGPU and WebGL2 alike.

One sprite, point or line in the scene, one material that blends, uses `transmission` or uses `alphaMode: 'hash'`, or one custom material that masks or has no vertex offset, makes every pick a raycast. That raycast tests triangles: it ignores masks, tests skinned characters in their bind pose, and uses the camera of the frame that last ran. In [hold mode](../guides/testing.md), which runs no frame loop, a pick is a raycast too. So is a pick whose id the browser fails to read back from the GPU.

### What a pick finds

- Meshes of the engine's materials, on the camera's layers, where they draw opaque.
- Custom materials with a vertex offset, whose pick builds move each vertex as the surface draws.
- Each row of an instance batch, named by `object` and `instance`.
- Skinned and morphed characters, as their last frame's pose places them.

### Texture coordinates

A hit carries `uv` and `hasUv`, as a raycast's hit does. `uv` holds where on the surface the pixel landed, in the mesh's first texture coordinates. It blends them across the hit triangle's three corners. `hasUv` says whether the surface has such coordinates. Read `hasUv` first: `uv` holds nothing to read when it is false.

The coordinates stay the mesh's own. A repeated texture reports values past 1, and a material's `uvTransform` does not move them.

<details>
<summary>Technical details: how a pick finds its texture coordinates</summary>

A ray through the same point finds them, from the camera of the frame that recorded the pick. So a pick and a raycast on one point give one answer. A ray that names another object than the pixel did leaves `hasUv` false. The pick then keeps the object that the pixel showed.

</details>

The point is tested at the pixel that the camera draws, not at a projected triangle. A surface thinner than a pixel picks where its pixels are. An engine material with `alphaMode: 'mask'` picks by its mask. So a ray through a cut-out hole finds what lies behind the hole. The frame that records the pick draws it, so the camera of that frame answers. A camera that moves meanwhile can differ from the frame that the click saw.

A skinned or morphed character draws a different shape than the mesh that the ray tests. So does a custom material that moves its vertices in its shader. Their coordinates can therefore differ from the pose that the frame drew.

### Timing and cost

A pick costs one more draw of the camera's opaque objects, one read of four bytes, and one raycast for the texture coordinates. A pick answers in a frame after the one that records it.

A pick waits while the engine is paused or detached, and answers in the first frame after it resumes. For an answer at once, cast a ray with `camera.screenToRay` and `scene.raycast`.

<details>
<summary>Technical details: what a pick costs</summary>

Picks wait in a queue of their own, because a frame records one read.

</details>

### When a pick answers null or fails

A pick before the first frame casts a ray from the active camera instead, as a raycast does. Without an active camera it answers `null`. A hidden object, an object off the camera's layers, and a pixel that no object covers answer `null` too.

A pick after `engine.destroy()`, or one still waiting when the engine stops, is rejected with [E1420](../errors/E1420.md).

A pick that waits for its read when the browser takes the GPU away is rejected with [E1436](../errors/E1436.md). The engine starts a new device, but the frame that recorded the pick drew on the lost one, so the read never lands. Ask for the pick again: the new device answers a new pick. A pick still queued behind it goes to the new device in its turn.

## Overlap queries

| Call | Returns |
| --- | --- |
| `scene.overlapSphere(center, radius, options, out)` | The number of objects with a triangle within `radius` meters of `center` |
| `scene.overlapBox(min, max, options, out)` | The number of objects with a triangle inside the box from `min` to `max`, or crossing it. The box's sides lie along the world's axes |

Each entry of `out` gets an `object` and an `instance`, in no set order. `out` fills as the hits of `raycastAll` do. `options` takes `layers`.

```ts
const nearby: OverlapHit[] = [];             // made once
const count = scene.overlapSphere(center, 3, { layers: ENEMIES }, nearby);
for (let i = 0; i < count; i++) {
  const { object, instance } = nearby[i];
  // ...
}
```

An overlap query tests triangles. A long wall counts only where its surface reaches the volume, even when its bounding sphere reaches farther. A volume entirely inside a closed mesh touches none of its triangles, so the query does not find that mesh.

## Sprites, points and lines

A ray hits [sprites](sprites.md), [points](points.md) and [lines](lines.md) where they draw:

| Row | A ray hits it |
| --- | --- |
| A sprite | Where the ray crosses its quad, which faces the camera |
| A point | Where the ray crosses its square, which faces the camera |
| A point, with `pointThreshold` | When the ray passes within the threshold of the point's position, whatever its size |
| A line segment | When the ray passes within half the line's width of it, in pixels on the screen or in meters |
| A line segment, with `lineThreshold` | When the ray passes within the threshold of the segment, whatever its width |

A hit's `instance` is the row: the sprite, the point, or the segment. Segment `i` of a strip or a loop joins points `i` and `i + 1`, and the last segment of a loop joins the last point to the first. Segment `i` of a batch of segments joins points `2i` and `2i + 1`. A hit's `triangle` is -1.

Sprites face the camera, and sizes in pixels depend on it. So these raycasts need a camera. `scene.raycast` and the other raycasts use the active camera. A pointer event's ray uses the camera of the frame on screen at the event.

Without an active camera, rays miss sprites, points without `pointThreshold` and lines sized in pixels. A row sized in pixels is hit only between the camera's near and far planes, where the camera draws it.

The hit on a sprite or a point's square is the point where the ray crosses it, and its normal faces the camera. A hit near a line, or near a point within a threshold, is the ray's closest point to it. Its distance is that point's distance along the ray, and its normal points back along the ray. A ray hits a dashed line in its gaps too, and a sprite or a point where its map is clear.

`pointThreshold` and `lineThreshold` make small points and thin lines easier to click. Neither has a default: without one, rays hit what draws.

```ts
// Each star is 3 pixels wide. A click within 0.5 m of a star selects it.
const stars = await scene.createPoints({ positions, size: 3, sizeAttenuation: false });
const options = { pointThreshold: 0.5 };
let selected = -1;
// in onUpdate:
camera.screenToRay(input.pointer.x, input.pointer.y, ray);
if (input.wasPressed('Mouse0') && scene.raycast(ray.origin, ray.direction, options, hit)) {
  if (hit.object === stars) selected = hit.instance;
}
```

Overlap queries do not find sprites, points or lines.

## What queries test

- Each object and instance row with a mesh, on the query's layers. Groups, cameras and lights have no mesh. Raycasts also test the sprites, points and line segments in use on the query's layers.
- Each triangle as its material draws it: front faces only, or both faces for a material with `doubleSided: true`. A material with `colorWrite: false`, `depthWrite: false` and `shadowSide: 'both'` only casts shadows, so queries skip its objects.
- Shown objects only. A hidden object is never hit.
- No object of an [overlay](overlays.md), on whatever layers the query names. An overlay draws over the scene, in units of its own.
- The positions of the last frame's update. A move, a new object or a destroy in your `onUpdate` counts from the next frame. In `onLateUpdate`, queries see this frame's positions, but rows of instance batches still have the last frame's positions.
- Before the first frame, a query applies the objects that `setup` has created and their transforms. A bake that `setup` runs therefore sees the scene as `setup` has built it. Moves that `setup` makes after its first query count from the first frame.

A custom material's vertex offset moves vertices on the GPU only, so queries test the mesh's own positions. In the same way, a skinned character is tested in its bind pose, the pose of its mesh before animation, moved by its object's matrix. A ray through its animated arm can miss, and a ray through the place where the arm rests in the bind pose can hit.

## Input that queries refuse

Every query checks its input before the engine runs it, in development and production builds alike. The one exception is `scene.pick`, which checks its point in development builds only. A check that passes costs a few comparisons. A query that gets input it cannot use throws an error that names the call and the value:

| Input | Error |
| --- | --- |
| A number that is NaN or infinite, in a point, a direction or the rays of a batch | [E1203](../errors/E1203.md) |
| A direction of length 0 | [E1108](../errors/E1108.md) |
| An origin, a center or a box corner past ±3.4 × 10^38, the range of 32-bit floats | [E1108](../errors/E1108.md) |
| A negative or NaN `maxDistance`, threshold or radius, or a threshold or radius past 3.4 × 10^38 | [E1108](../errors/E1108.md) |
| A box whose lowest corner lies above its highest | [E1108](../errors/E1108.md) |
| A `rays` array whose length is not a multiple of 6, or an `out` array too short for the rays | [E1108](../errors/E1108.md) |
| A layer mask that does not fit 32 bits | [E1207](../errors/E1207.md) |
| A point of `scene.pick` that is NaN or infinite, in development builds | [E1203](../errors/E1203.md) |

A direction can have any length above 0, from 10^-300 to 10^300. The engine makes it a unit vector in 64-bit numbers before the ray runs.

## How queries find objects

- The first query that meets the box around a mesh builds that mesh's tree, which takes about 20 bytes per triangle. A large mesh can make that query slow. A mesh that no query comes near costs no tree.
- The rows of an instance batch take over 130 bytes each in the scene's trees, from the first query on one of the batch's layers. So put plants and small props on a layer of their own, and name in `layers` only what a query must hit.
- Static objects are cheap to move. Creating or destroying objects rebuilds the static tree at the next query.
- Dynamic objects, dynamic batches, sprites, points and lines are rebuilt in each frame that runs a query. A large dynamic batch of particles adds to each such frame. A frame without queries builds nothing.
- A raycast on layers that hold pixel-sized sprites, points or lines costs more. Keep them on their own layers to keep other raycasts fast.
- A ray costs about the same in a large scene as in a small one.
- Objects thousands of kilometers from the origin get the same precision as objects near it.

<details>
<summary>Technical details: the query trees</summary>

The trees are in the core's [bvh folder](https://github.com/null3d-engine/null3d/tree/main/crates/null3d-core/src/bvh).

The engine keeps two levels of trees, in its WebAssembly core. One tree per mesh, over its triangles. Two trees sit over the scene's objects and instance rows. The tree over static objects is built once, and again only after objects are created or destroyed. When a static object moves, the engine adjusts the boxes of its tree instead.

The tree over dynamic objects is built again in each frame that runs a query, from all their positions at once. It holds the rows of dynamic batches too, also sprites, points and lines, on every layer.

Each node of a tree has four children, so one SIMD instruction tests a ray against four boxes. A query walks the scene's trees to the objects whose boxes it meets. Then it moves the ray into each object's own space and walks that object's mesh tree. Each object's box comes from its mesh's box, so it holds every triangle.

A three.js `Raycaster` tests each object's bounding sphere in turn, so its rays cost more as the scene grows. The trees hold sprites, points and line segments too. A row sized in pixels takes more room in the world the farther it lies from the camera. A threshold reaches past what a row draws. So when the query's layers hold such rows, the raycast grows each box of the trees as it walks them. A raycast on layers without them costs no more.

The trees give the same hits as testing every triangle of every object in turn. The engine stores positions relative to grid cells, and each query moves its origin into each cell's frame in 64-bit numbers.

</details>

## Related pages

- [The cookbook](../cookbook/index.md#walk-to-the-point-that-the-user-clicks): a recipe that moves a character to the clicked point.

## API reference

[The API reference](reference/raycast.md) lists every export of this page with its type and description. The engine's doc comments make it.
