---
id: api/reference/raycast
title: "Raycasting and spatial queries: API reference"
generated: true
summary: "Every export of the Raycasting and spatial queries API, from the engine's doc comments."
---

# Raycasting and spatial queries: API reference

> [Raycasting and spatial queries](../raycast.md) explains these exports. The engine's doc comments make this page.

## `OverlapHit`

Source: [packages/engine/src/scene/queries.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/queries.ts).

Interface `OverlapHit`.

An object that a query found: a scene object, or a row of an instance batch.

| Member | Description |
| --- | --- |
| `object: QueryTarget \| null` | The object or the batch of a row, or null after a raycast that hit nothing. |
| `instance: number` | The row of a batch: an instance row, a sprite, a point or a line's segment. -1 for an object. |

## `PickHit`

Source: [packages/engine/src/scene/picks.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/picks.ts).

Interface `PickHit`.

What a pick found: an object or the batch of a row, the row of an instance batch, and where on the surface the pixel landed.

| Member | Description |
| --- | --- |
| `object: QueryTarget` | The object or the batch of a row. |
| `instance: number` | The row of a batch, or -1 for an object of the scene. |
| `uv?: Vec2Like` | Where on the surface the pixel landed, as the first texture coordinates of the hit triangle blended across its three corners. Read `hasUv` first: the numbers mean nothing when it is false. |
| `hasUv?: boolean` | True when the picked surface has a first texture coordinate set, so `uv` holds where on the surface the pixel landed. False for a mesh that has no such coordinates, and when the ray that finds them met another source than the pick's. |

## `QueryOptions`

Source: [packages/engine/src/scene/queries.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/queries.ts).

Interface `QueryOptions`.

The options of every query.

| Member | Description |
| --- | --- |
| `layers?: number` | The layers to test, as a 32-bit mask like `Object3D.setLayers` takes. A query tests an object when their masks share a layer. The default is layer 0 alone, as for a camera. |

## `QueryTarget`

Source: [packages/engine/src/scene/queries.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/queries.ts).

```ts
type QueryTarget = Object3D | InstanceBatch | SpriteBatch | PointBatch | LineBatch;
```

What a query can find: an object, or the batch of a row. That batch is an instance, sprite, point or line batch.

## `RaycastBatchHits`

Source: [packages/engine/src/scene/queries.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/queries.ts).

Interface `RaycastBatchHits`.

The arrays that `scene.raycastBatch` fills: one entry per ray, or three numbers per ray for points and normals. Only `distances` is required; the call fills each other array you give.

| Member | Description |
| --- | --- |
| `distances: Float32Array \| Float64Array` | The distance to each ray's closest hit in meters, or -1 when the ray hits nothing. |
| `objects?: (QueryTarget \| null)[]` | The object or the batch of a row that each ray hit, or null. |
| `instances?: Int32Array` | The row of a batch that each ray hit, or -1. |
| `parts?: Int32Array` | The part of a batch that each ray hit: its place among the meshes and materials that the batch draws, 0 for a batch with one part. It is -1 for an object and for a miss. |
| `points?: Float32Array \| Float64Array` | Each hit's point in world space, three numbers per ray. |
| `normals?: Float32Array \| Float64Array` | Each hit triangle's unit normal in world space, facing the ray, three numbers per ray. |

## `RaycastHit`

Source: [packages/engine/src/scene/queries.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/queries.ts).

Interface `RaycastHit`, which extends `OverlapHit`.

A raycast's hit. Create one with `point` and `normal` arrays, and pass it to each raycast.

| Member | Description |
| --- | --- |
| `point: Vec3Like` | Where the ray hit, in world space. |
| `normal: Vec3Like` | The unit normal of the hit triangle in world space, on the side that faces the ray. A hit on a sprite or a point faces the camera; on a line, or within a threshold, it points back along the ray. |
| `distance: number` | The distance from the ray's origin to the hit, in meters. |
| `triangle: number` | The index of the hit triangle in its mesh, or -1 for a sprite, a point or a line. |
| `uv?: Vec2Like` | Where on the surface the ray hit, as the first texture coordinates of the hit triangle blended across its three corners. Give the hit object an array of two numbers, as it has arrays for `point` and `normal`, and every raycast fills it. Read `hasUv` first: the numbers mean nothing when it is false. |
| `hasUv?: boolean` | True when the raycast found a triangle with a first texture coordinate set, so `uv` holds where on the surface the ray hit. False for a hit on a sprite, a point or a line, and for a mesh that has no such coordinates. Every raycast writes it. |

## `RaycastOptions`

Source: [packages/engine/src/scene/queries.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/queries.ts).

Interface `RaycastOptions`, which extends `QueryOptions`.

The options of a raycast.

| Member | Description |
| --- | --- |
| `maxDistance?: number` | The farthest hit, in meters from the ray's origin. The default is no limit. |
| `pointThreshold?: number` | When set, a ray hits a point that it passes within this many meters of, whatever the point's size. By default a ray hits the square that a point draws. |
| `lineThreshold?: number` | When set, a ray hits a line that it passes within this many meters of, whatever the line's width. By default a ray hits a line within half its width. |
