---
id: api/terrain
title: "Terrain (@null3d/terrain)"
summary: "createTerrain: a height field drawn as a camera-centered quadtree of blocks, lit per pixel from baked normals, with a height-blended splat surface, and heightAt and normalAt for placing objects."
---

# Terrain (@null3d/terrain)

![A hilly valley at golden hour drawn by the terrain add-on, with snow on the far ridge.](../images/api/terrain/terrain-demo.webp)

The terrain demo.

The `@null3d/terrain` package draws a height field as terrain. It divides the ground into a quadtree of blocks. A block near the camera draws a fine grid, and a block far away draws a coarse grid over more ground. The ground near the camera then keeps its detail, and the far hills stay cheap.

<details>
<summary>Technical details: Terrain at a glance</summary>

```mermaid
flowchart LR
    height["A height field<br/>from a function or a map"] --> tree["A camera-centered quadtree<br/>picks the blocks"]
    tree --> blocks["Each block a mesh,<br/>morphed toward its parent"]
    blocks --> splat["One splat-mapped material<br/>blends up to four layers"]
    splat --> screen["The ground"]
```

</details>

Every pixel takes its normal from a map baked over the whole ground, so a coarse block still shows the relief of the hills. One material blends up to four tiled color layers over every block by a splat map, and each layer's own height shows it through its neighbors where two layers meet.

The package is built on the engine's public API. Its source is [`packages/terrain`](https://github.com/null3d-engine/null3d/tree/main/packages/terrain). Its surface function ships compiled, so your build does not compile it, and the package needs no extra setup for it.

```sh
bun add @null3d/terrain
```

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';
import { createTerrain, terrainTextures } from '@null3d/terrain';

const ground = (x: number, z: number) => 20 * Math.sin(x * 0.02) * Math.cos(z * 0.02);

export default defineSketch(async (ctx) => {
  const { scene, textures } = ctx;
  // A camera above the ground. The first-scene guide adds the light.
  const camera = scene.createPerspectiveCamera({ fov: 55, position: [0, 40, 120], target: [0, 0, 0] });
  scene.setActiveCamera(camera);

  const layers = terrainTextures(textures, { seed: 1 });
  const terrain = createTerrain(ctx, {
    size: 800,
    height: ground,
    camera,
    layers: [
      { map: layers.grass, tile: 6, roughness: 1, heightFrom: 'alpha' },
      { map: layers.rock, tile: 7, roughness: 0.85, heightFrom: 'alpha' },
    ],
  });

  // Made once, outside onUpdate, so a frame allocates nothing.
  const at = [0, 0, 0];
  // The first view's blocks build before the first frame, so it never draws without its ground.
  camera.getWorldPosition(at);
  terrain.update(at);
  await terrain.ready;
  return {
    onUpdate() {
      camera.getWorldPosition(at);
      terrain.update(at);
    },
  };
});
```

[`TerrainOptions`](reference/terrain.md#terrainoptions) lists every option with its default, [`TerrainLayer`](reference/terrain.md#terrainlayer) every layer field, and [`Terrain`](reference/terrain.md#terrain) every member of the object that `createTerrain` returns.

The blocks build on the engine's job workers, in the frames after `update` asks for them. A setup that returns without them draws its first frames with no ground, and the background shows where it should be. So call `update` once in the setup with the first view's camera position, and await `terrain.ready`, which resolves once the ground's first selection is built and draws. A camera that moves while the first selection builds never cuts it short: the ground builds the newest view after it. A page with a loading screen that should not hold its first frame passes `terrain.ready` to `ctx.engine.settleAfter` instead, so the screen stays until the ground is in.

Options out of range throw an `Error` at `createTerrain`, which carries no engine code; [`TerrainOptions`](reference/terrain.md#terrainoptions) gives each range.

## How it works

`createTerrain` samples a height field once, into a flat array of heights. The height comes from a function of x and z, or from a `Float32Array` height map. A map holds `resolution` × `resolution` heights in meters (256 × 256 by default), row by row from the ground's −z edge. Later reads, such as `heightAt`, interpolate between the four samples around the point.

The terrain draws on WebGPU and on WebGL2.

The ground is a quadtree. The root block covers the whole ground with a coarse grid. A block splits into four while one of its cells would show more screen error than the ground allows. The selection and block build that ship are in [lib.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-terrain/src/lib.rs).

The error is the size of that cell projected through the camera's field of view. A narrow view therefore keeps detail farther out. A camera high above the ground draws the ground under it coarser. The camera's distance to each block's own height box sets that projection too.

The `error` option sets the allowed error in pixels. The default follows the quality preset's `lodThreshold`, so Low draws coarser blocks and Ultra draws finer ones. `maxLevel` sets the finest level. The default of 6 puts the camera's own block at about a meter of detail over a 1,200 meter ground.

Each block is one mesh whose vertices carry the heights. The height field never changes shape after `createTerrain`. Once a block is made, the engine reuses it. The terrain picks its blocks again when the camera crosses a cell of the finest level, rises by one such cell, or draws through a different lens or buffer size. A still camera therefore costs no work at all.

Every pixel lights from a normal map that `createTerrain` bakes from the height field's slopes. A far block covers ground in cells larger than the height samples, so its own vertices cannot show the small hills. The normal map keeps that relief at every distance. Set `bakedNormals: false` to light from the mesh's own normals instead.

A map laid from above stretches into streaks on a steep face, so `steepFaces`, off by default, maps the third layer, the rock, from the sides there, for two more samples of that map.

Each block morphs toward its parent block's surface as the camera pulls away. A block hands over to its parent at the distance where the parent's own cell would no longer show the allowed error. `morph: false` switches each block at once instead.

The quadtree is the ground's levels of detail, so each block mesh takes `levels: false`, and the engine plans no levels of its own for it.

A skirt hangs from the edge of each block to close the seam between blocks of different detail. On a very steep seam a thin sliver of skirt can still show.

<details>
<summary>Technical details: the morph and the skirt</summary>

Over the last part of the approach, the block's vertices move to the parent grid's heights, so the two surfaces match when the switch comes and the ground does not pop. The parent grid is triangulated the same way, so a block whose morph is complete has exactly the parent's surface. The morph adds no draw and no work in a frame: each block carries the parent's height at each vertex in its own vertex record, written when the block is built or reused.

The selection does not restrict neighbors, so two blocks that meet can differ by more than one level. The morph ends on a block's own parent, which cannot match a neighbor two levels coarser, so the skirt still covers that seam.

</details>

## Layers and the splat map

The ground's material blends up to four layers. Each layer is a tiled color map with its own repeat distance and roughness. A splat map, one channel per layer, gives the weight of each layer at each point. The package's [terrain.wgsl](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/terrain.wgsl) shades it.

A layer also carries a height at each texel. Its map's brightness gives that height by default, or its alpha channel where `heightFrom` says `'alpha'`. The four maps that `terrainTextures` makes keep a height in their alpha channel, so give their layers `heightFrom: 'alpha'`. At a boundary between two layers, the heights push one through the other.

Rock then shows through the grass in ragged patches rather than in a smooth cross-fade. `contrast` sets how strongly a layer's height scales its weight, from 0 to 1. The default is 1, and 0 blends by the splat map's weights alone.

The default splat map, which [splat.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/splat.ts) makes, comes from the ground itself. Grass takes the low, gentle ground, soil the higher dry ground, rock the steep slopes, and snow the ground above. Give `splat`, a function of x and z that writes the four layer weights into `out`, to set the weights yourself. `terrainTextures` makes the four layer maps in code, or give any `Texture` from `textures.fromData` or `assets`.

## Placing things on the ground

The terrain carries no collision. Read `heightAt(x, z)` and `normalAt(x, z, out)` to place anything that stands on the ground, and to set its upright direction. Both allocate nothing, so a frame may call them freely.

## Hiding and tinting the ground

`terrain.setVisible(false)` hides the ground, and `setVisible(true)` shows the current selection again. `terrain.setTint(color)` multiplies the ground's own colors, white by default, so a scene can take the ground down with the hour at night without changing its day look.

## Speed

A terrain draws one mesh per visible block. The blocks near the camera are the most and the finest, and the few coarse blocks cover the rest. A 1,200 meter ground at the default settings draws about 200 blocks, near 130,000 triangles, from a camera near the ground. That figure is for a picture 1,080 pixels tall. A taller picture draws more and finer blocks, and a shorter one draws fewer.

A higher camera or a wider field of view draws fewer and coarser blocks, and the Low preset draws coarser blocks than High. A block splits or merges only when the camera moves far enough to need other blocks.

The quadtree selection and the block build run in the add-on's own WebAssembly module. The task is [terrain-task.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/terrain-task.ts), and the crate is [lib.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-terrain/src/lib.rs). The module runs on the engine's job workers, so `update` only asks for the work. A crossing can need tens of new blocks. The ground draws its last complete selection until the new one is built, and `terrain.building` is true meanwhile. `blocksPerUpdate` caps each task's blocks, at 16 by default.

The ground keeps at most `maxBlocks` block meshes, 512 by default, and reuses them as the view moves. Lower it to cap the ground's memory; it takes 16 or more.

<details>
<summary>Technical details: how blocks build on the job workers</summary>

The first selection builds every block that it needs, over a few tasks. A block that the view leaves gives up its mesh to the next block that the ground needs. A terrain that follows a moving camera therefore builds meshes only until it holds `maxBlocks` of them.

The arrays that the tasks fill are made once and shared. A frame whose camera stays in its cell allocates nothing. A frame whose camera crosses a cell starts a task, which allocates what any `runTask` call allocates.

</details>

<details>
<summary>Technical details: what the terrain downloads and holds</summary>

The add-on's WebAssembly module is about 3 KB after Brotli. The first page that draws terrain downloads it, once. The normal map is `resolution` × `resolution` RGBA8 texels with mipmaps. At the default 256 it holds about 256 KB, and about 341 KB with its mipmaps.

</details>

A sketch that never imports `@null3d/terrain` ships no terrain code and starts no terrain work. The package follows the engine's add-on rules: its surface function ships compiled, and the selection and build module loads when a terrain first picks its blocks.

## Related pages

- [Geometry](geometry.md): meshes from arrays, and the generators.
- [Textures](textures.md): `textures.fromData`, wraps and mipmaps.
- [Materials](materials.md): the standard material and custom surfaces.
- [Particles](particles.md): the other add-on of the same kind.
- [The three.js mapping](../porting/threejs-mapping.md): terrain beside three.js's ways of making ground.
- [Terrain](https://github.com/null3d-engine/null3d/tree/main/examples/terrain): a 1.2 km valley with grass, soil, rock and snow blended by height and slope.
- [Used in a large scene](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/island): the Island showcase sets `steepFaces` and passes its own `splat` function.

## API reference

[The API reference](reference/terrain.md) lists every export of this page with its type and description. The engine's doc comments make it.
