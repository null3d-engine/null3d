---
id: api/terrain
title: "Terrain (@null3d/terrain)"
summary: "createTerrain: a height field drawn as a camera-centered quadtree of blocks, lit per pixel from baked normals, with a height-blended splat surface, full material maps for each layer, wide variation and wet ground, and heightAt and normalAt for placing objects."
---

# Terrain (@null3d/terrain)

![The shore of a still mountain lake with grass, birches and boulders, wet at the water's edge, with rocky hills behind it.](../images/api/terrain/terrain-demo.webp)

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
  camera.getPosition(at);
  terrain.update(at);
  await terrain.ready;
  return {
    onUpdate() {
      camera.getPosition(at);
      terrain.update(at);
    },
  };
});
```

[`TerrainOptions`](reference/terrain.md#terrainoptions) lists every option with its default, [`TerrainLayer`](reference/terrain.md#terrainlayer) every layer field, and [`Terrain`](reference/terrain.md#terrain) every member of the object that `createTerrain` returns.

The blocks build on the engine's job workers, in the frames after `update` asks for them. A setup that returns without them draws its first frames with no ground, and the background shows where it should be. So call `update` once in the setup with the first view's camera position, and await `terrain.ready`, which resolves once the ground's first selection is built and draws. A camera that moves while the first selection builds never cuts it short: the ground builds the newest view after it. A page with a loading screen that should not hold its first frame passes `terrain.ready` to `ctx.engine.settleAfter` instead, so the screen stays until the ground is in.

Options out of range throw an `Error` at `createTerrain`, which carries no engine code; [`TerrainOptions`](reference/terrain.md#terrainoptions) gives each range.

For a camera under a parent, such as one on a car, read `camera.getWorldPosition` and call `update` in `onLateUpdate`, after the car moves in `onUpdate`. The world getters give `[0, 0, 0]` in the setup and in the first `onUpdate`, so give the setup's `update` a place that you know.

## How it works

`createTerrain` samples a height field once, into a flat array of heights. The height comes from a function of x and z, or from a `Float32Array` height map. A map holds `resolution` × `resolution` heights in meters (256 × 256 by default), row by row from the ground's −z edge. Later reads, such as `heightAt`, interpolate between the four samples around the point.

The terrain draws on WebGPU and on WebGL2.

The ground is a quadtree. The root block covers the whole ground with a coarse grid. A block splits into four while one of its cells would show more screen error than the ground allows. The selection and block build that ship are in [lib.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-terrain/src/lib.rs).

The error is the size of that cell projected through the camera's field of view. A narrow view therefore keeps detail farther out. A camera high above the ground draws the ground under it coarser. The camera's distance to each block's own height box sets that projection too.

The `error` option sets the allowed error in pixels. Its default is 35 times the quality setting's `lodThreshold`, so Low draws coarser blocks than the other presets. A `lodThreshold` of 0 keeps the last positive threshold the ground saw. A ground created while it is 0 uses a threshold of 1 pixel until one appears. An error of 0 keeps the finest level everywhere. `maxLevel` sets the finest level, whose default of 6 puts the camera's own block at about a meter of detail over a 1,200 meter ground.

Each block is one mesh whose vertices carry the heights. The height field never changes shape after `createTerrain`. Once a block is made, the engine reuses it. The terrain picks its blocks again when the camera crosses a cell of the finest level, rises by one such cell, or draws through a different lens or buffer size. A still camera therefore costs no work at all.

Every pixel lights from a normal map that `createTerrain` bakes from the height field's slopes. A far block covers ground in cells larger than the height samples, so its own vertices cannot show the small hills. The normal map keeps that relief at every distance. Set `bakedNormals: false` to light from the mesh's own normals instead.

A map laid from above stretches into streaks on a steep face, so `steepFaces`, off by default, maps the third layer, the rock, from the sides there, for two more samples of that map. With [full material maps](#full-material-maps) it maps every layer from the sides, and only the pixels of steep faces pay for it.

Each block morphs toward its parent block's surface as the camera pulls away. A block hands over to its parent at the distance where the parent's own cell would no longer show the allowed error. `morph: false` switches each block at once instead.

The quadtree is the ground's levels of detail, so each block mesh takes `levels: false`, and the engine plans no levels of its own for it.

A skirt hangs from the edge of each block to close the seam between blocks of different detail. On a very steep seam a thin sliver of skirt can still show.

The ground also hides water from the engine's reflection passes. While a hill stands between the camera and all of a lake, the lake's reflection rests ([Reflections out of sight](render.md#reflections-out-of-sight)). `terrain.setVisible(false)` ends this with the ground.

The ground draws both of its sides, and both cast shadows. Its hills shadow the land behind them, and a cellar, a tunnel or a cave below it stays dark. Where the ground's border rises above its lowest point, a wall that only the shadow maps show hangs from the border. It keeps a low sun from shining in under a hill that ends there. The terrain sets [`shadowSide: 'both'`](../concepts/shadows.md#ground-that-casts-shadows) on its material for this, and so can a ground mesh of your own. Rays from below hit the ground too, and pass through the wall. From under the ground, a thin line of sunlight can show where a skirt meets the ground above it. Give a room its own ceiling to hide the skirts.

The ground gives the scene its height field for the sun's shadow past the last cascade, so far hills and mountains shade the land beyond the shadow distance and show in the volumetric fog's air. Medium and above draw this shadow. `farShadows: false` leaves the scene's own height map alone. [Shadows from a height map](../concepts/shadows.md#shadows-from-a-height-map) gives the rule and its limits.

A bank or a ditch that is narrow beside the spacing of the height samples can show dark triangles in a low sun. Raise `resolution` until a few samples cross the narrow part.

<details>
<summary>Technical details: the morph and the skirt</summary>

Over the last part of the approach, the block's vertices move to the parent grid's heights, so the two surfaces match when the switch comes and the ground does not pop. The parent grid is triangulated the same way, so a block whose morph is complete has exactly the parent's surface. The morph adds no draw and no work in a frame: each block carries the parent's height at each vertex in its own vertex record, written when the block is built or reused.

The selection does not restrict neighbors, so two blocks that meet can differ by more than one level. The morph ends on a block's own parent, which cannot match a neighbor two levels coarser, so the skirt still covers that seam.

</details>

## Layers and the splat map

The ground's material blends up to four layers. Without `maps`, each layer is a tiled color map with its own repeat distance and roughness. A splat map, one channel per layer, gives the weight of each layer at each point. The package's [terrain.wgsl](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/terrain.wgsl) shades it.

A layer also carries a height at each texel. Its map's brightness gives that height by default, or its alpha channel where `heightFrom` says `'alpha'`. The four maps that `terrainTextures` makes keep a height in their alpha channel, so give their layers `heightFrom: 'alpha'`. At a boundary between two layers, the heights push one through the other.

Rock then shows through the grass in ragged patches rather than in a smooth cross-fade. `contrast` sets how strongly a layer's height scales its weight, from 0 to 1. The default is 1, and 0 blends by the splat map's weights alone.

The default splat map, which [splat.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/splat.ts) makes, comes from the ground itself. Grass takes the low, gentle ground, soil the higher dry ground, rock the steep slopes, and snow the ground above. Give `splat`, a function of x and z that writes the four layer weights into `out`, to set the weights yourself. `terrainTextures` makes the four layer maps in code, or give any `Texture` from `textures.fromData` or `assets`.

## Full material maps

A color map alone lights the ground as if it were flat between the height samples. Give `maps`, and each layer also brings a normal, a roughness and an occlusion. Stones then catch a low sun, and hollows stay dark. `terrainMaps` makes the maps in code or packs your own:

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';
import { createTerrain, terrainMaps } from '@null3d/terrain';

const ground = (x: number, z: number) => 12 * Math.sin(x * 0.02) * Math.cos(z * 0.02);

export default defineSketch(async (ctx) => {
  const { scene, textures } = ctx;
  const camera = scene.createPerspectiveCamera({ position: [0, 14, 60], target: [0, 0, 0] });
  scene.setActiveCamera(camera);
  scene.createDirectionalLight({ direction: [-0.8, -0.5, -0.3], intensity: 3 });

  const maps = terrainMaps(textures, { layers: ['grass', 'soil', 'rock', 'sand'] });
  const terrain = createTerrain(ctx, {
    size: 600,
    height: ground,
    camera,
    maps,
    layers: [
      { tile: 4 },
      { tile: 4 },
      { tile: 10, farTile: 80, porosity: 0.6 },
      { tile: 4, variation: 0.5 },
    ],
    steepFaces: true,
    variation: true,
    wetness: { height: -6, band: 1.5 },
  });

  const eye = [0, 14, 60];
  terrain.update(eye);
  await terrain.ready;
  return {
    onUpdate() {
      camera.getPosition(eye);
      terrain.update(eye);
    },
  };
});
```

The layers keep the splat map's order. A layer of your own maps can also be a function that returns them. `terrainMaps` calls it again after the browser takes the GPU away, so the ground comes back without a copy in memory. With `maps` a layer needs no `map` of its own, and its height always comes from the packed maps. The heights blend the normals, the roughness and the occlusion with the same weights as the color. The normals tilt the ground along its own surface, so they stay right on a cliff that maps from the sides.

A layer in `terrainMaps` is a name or a set of maps:

- `'grass'`, `'soil'`, `'rock'`, `'snow'` and `'sand'` are made in code from the seed.
- Maps of your own take `color`, and optionally `height`, `normal` and `occlusionRoughness`. Each is an `ImageBitmap`, or RGBA bytes of `size` × `size` texels. The color's alpha holds the height unless `height` gives one, and `occlusionRoughness` holds occlusion in red and roughness in green, as glTF packs them.
- The occlusion also keeps the sun and the lamps [out of the ground's cracks](materials.md#cracks-in-direct-light), always at full strength. Pack it so that open ground is near white and only cracks are dark. A map that is dark all over takes light from the whole ground.
- Load images with `assets.loadImageBitmap`, and pass `colorSpace: 'linear'` for every map but the color. It puts an image's top row last, which is the order that normal maps from glTF and OpenGL tools need: their green points to the image's top.
- A plain `createImageBitmap` multiplies the color by the alpha, so an image with its height in alpha draws black in its hollows. Pass it `premultiplyAlpha: 'none'`, or use `assets.loadImageBitmap`, which keeps the color.
- Bytes start with the row at v = 0, and the green of a normal then points toward the later rows. Texels in glTF's own order start with the top row, so turn the rows over first.
- Where a layer has no normal or occlusion, `terrainMaps` makes them from its height, and `relief` sets how steep they are.

All the maps of one call share one `size`. The textures belong to you: destroy `maps.color` and `maps.surface` after the terrain.

These layer fields need `maps`:

| Field | Default | What it does |
| --- | --- | --- |
| `normalStrength` | 1 | Scales the layer's relief, from 0 to 2 |
| `hideRepeat` | `true` | Reads the maps from shifted places, patch by patch, so the eye finds no grid |
| `farTile` | None | A wider tile, in meters, that takes over where the detail of `tile` has shrunk out of sight |
| `variation` | 1 | How much the ground's `variation` changes the layer |
| `porosity` | 1 | How much water darkens the layer |

`farTile` keeps relief on distant slopes. It is from 1.25 to 31 times `tile`, and the ground rounds it to a quarter of `tile`. It suits rock and snow, whose detail looks alike at any size. Gravel at a wide tile would turn into boulders.

The splat map's weights need not add up to 1. The ground takes each as a share of their sum, so a tenth of every weight draws the same picture.

### Variation

`variation: true` lays wide patches of another tint, brightness and roughness over the ground, so a hill does not read as one flat color. Pass an object to set the patches' `scale` in meters, their `tint`, and how far the `brightness` and the `roughness` move. The mean color of the ground stays the same.

### Wet ground

`wetness` soaks the ground near water. Wet ground turns darker and smoother and keeps its hue, and its relief flattens under the film of water. Give `height`, the water's level, and `band`, the meters over which the ground dries above it. Or give `at`, a function of x and z from 0 to 1, for a stream bed or the splash of a waterfall. With both, the wetter one counts. The terrain calls `at` once for each height sample when it is made, so it costs nothing in a frame.

Low texels get wet first, so the edge of the wet ground follows the stones. The add-on draws no water itself; [`@null3d/water`](water.md) does. Standard materials draw the same albedo and roughness wet law on walls, rocks, hulls and posts with their own `wetness` option ([Wetness and waterlines](materials.md#wetness-and-waterlines)).

<details>
<summary>Technical details: how the maps are packed and read</summary>

A material takes at most six textures. The maps therefore sit in two texture arrays with one array layer for each ground layer. One holds color and height, and the other holds the normal's x and y, the roughness and the occlusion. A layer costs two reads however many maps it brings. The splat map, the baked normals with the wetness, and a small noise texture take three more slots.

A pixel skips each layer that has no weight there, and each side of a face that it does not show. The shifted reads take a second pair of samples only where two patches meet, and stop where a repeat covers fewer than four pixels. Only the pixels between `tile` and `farTile` read both. The package's [terrain-maps.wgsl](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/terrain-maps.wgsl) is the shader.

</details>

## Placing things on the ground

The terrain carries no collision. Read `heightAt(x, z)` and `normalAt(x, z, out)` to place anything that stands on the ground, and to set its upright direction. Both allocate nothing, so a frame may call them freely.

## Blending objects into the ground

A rock, a wall or a tree root can wear the terrain's own grass and soil near its foot, so no hard line shows where it meets the ground. `terrain.ground()` gives the terrain's height, layers, maps and tint to [`groundPicture`](ground.md), and `groundedMaterial` makes the object's material. The terrain needs `maps`.

```ts
import { groundedMaterial, groundPicture } from '@null3d/engine/ground';

const ground = groundPicture(ctx, terrain.ground());
const stone = groundedMaterial(ctx, { ground, map: stoneColor, normalMap: stoneNormal });
```

Call `terrain.ground()` again after `setTint`, since the picture holds the tint.

## Hiding and tinting the ground

`terrain.setVisible(false)` hides the ground, and `setVisible(true)` shows the current selection again. `terrain.setTint(color)` multiplies the ground's own colors, white by default, so a scene can take the ground down with the hour at night without changing its day look.

## Speed

A terrain draws one mesh per visible block. The blocks near the camera are the most and the finest, and the few coarse blocks cover the rest. A 1,200 meter ground at the default settings draws about 200 blocks, near 130,000 triangles, from a camera near the ground. That figure is for a picture 1,080 pixels tall. A taller picture draws more and finer blocks, and a shorter one draws fewer.

A higher camera or a wider field of view draws fewer and coarser blocks, and the Low preset draws coarser blocks than High. A block splits or merges only when the camera moves far enough to need other blocks.

The quadtree selection and the block build run in the add-on's own WebAssembly module. The task is [terrain-task.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/terrain-task.ts), and the crate is [lib.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-terrain/src/lib.rs). The module runs on the engine's job workers, so `update` only asks for the work. A crossing can need tens of new blocks. The ground draws its last complete selection until the new one is built, and `terrain.building` is true meanwhile. `blocksPerUpdate` caps each task's blocks, at 16 by default.

The ground keeps at most `maxBlocks` block meshes, 512 by default, and reuses them as the view moves. Lower it to cap the ground's memory; it takes 16 or more.

Full material maps cost GPU time for each pixel of ground, and memory. A terrain without `maps` draws with a smaller shader and never loads the larger one. Four layers at the default 512 texels hold about 11 MB with their mipmaps, and take a fraction of a second to make in the setup.

At 1600 × 900 on an Apple M5 Max, they added 0.15 to 0.8 ms of GPU time to each frame at High, and 0.15 to 0.6 ms at Low, by the GPU path and the view. Low and Medium read the maps fewer times. On Low, only the main layer at each place hides its repeat, and the maps look a little softer at a distance.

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
- [Ground blending](ground.md): rocks and walls that wear the terrain's maps near their foot.
- [Materials](materials.md): the standard material and custom surfaces.
- [Particles](particles.md): the other add-on of the same kind.
- [The three.js mapping](../porting/threejs-mapping.md): terrain beside three.js's ways of making ground.
- [Terrain](https://github.com/null3d-engine/null3d/tree/main/examples/terrain): a mountain lake in a 1.2 km valley, with full material maps, variation and a wet shore.
- [Used in a large scene](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/island): the Island showcase sets `steepFaces` and passes its own `splat` function.

## API reference

[The API reference](reference/terrain.md) lists every export of this page with its type and description. The engine's doc comments make it.
