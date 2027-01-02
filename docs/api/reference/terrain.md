---
id: api/reference/terrain
title: "Terrain (@null3d/terrain): API reference"
generated: true
summary: "Every export of the Terrain (@null3d/terrain) API, from the engine's doc comments."
---

# Terrain (@null3d/terrain): API reference

> [Terrain (@null3d/terrain)](../terrain.md) explains these exports. The engine's doc comments make this page.

## `createHeightfield`

Source: [packages/terrain/src/heightfield.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/heightfield.ts).

```ts
function createHeightfield(options: HeightfieldOptions): Heightfield
```

Import from `@null3d/terrain`.

Makes a height field. See `Heightfield`.

## `createTerrain`

Source: [packages/terrain/src/terrain.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/terrain.ts).

```ts
function createTerrain(context: SketchContext, options: TerrainOptions): Terrain
```

Import from `@null3d/terrain`.

Makes a terrain: a height field drawn as a quadtree of blocks with a splat-mapped surface. Call `terrain.update(eye)` with the camera's world position when it moves, and read `heightAt` and `normalAt` to place what stands on the ground. `terrain.destroy()` frees it.

## `Heightfield`

Source: [packages/terrain/src/heightfield.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/heightfield.ts).

Class `Heightfield`.

Import from `@null3d/terrain`.

The height field that a terrain builds every block from: the height of a square piece of ground, sampled once and read back with bilinear interpolation.

| Member | Description |
| --- | --- |
| `readonly size: number` | The width and depth of the square, in meters. |
| `readonly resolution: number` | The samples along each side. |
| `readonly min: number` | The lowest sample of the ground, in meters. |
| `readonly max: number` | The highest sample of the ground, in meters. |
| `readonly heights: Float32Array` | The samples of the ground, row by row, from `z = -size / 2` upward. |
| `sample(col: number, row: number): number` | The sample at the column `col` and the row `row`, clamped to the square, so a reader just outside the ground gets the edge's height. An index below 0 or past the resolution takes the nearest edge's sample. |
| `heightAt(x: number, z: number): number` | The height of the ground at a point, in meters. A point between samples takes the bilinear interpolation of the four around it, and a point outside the square takes the edge's height. Allocates nothing. |
| `slopeAt(x: number, z: number): number` | The size of the ground's slope at a point, as the rise over the run: 0 on flat ground and about 1 at a 45 degree slope. Reads the field around the point, so it costs four `heightAt` calls. Allocates nothing. |
| `normalAt(x: number, z: number, out: number[] \| Float32Array): void` | The unit normal of the ground at a point, written into `out` as x, y and z. Reads the field around the point, so it costs four `heightAt` calls. Allocates nothing. |
| `writeNormalMap(resolution: number, data: Uint8Array): void` | Writes the ground's normals into a square image of `resolution` texels along each side, row by row from `z = -size / 2` upward, as four bytes per texel: the normal's x and z, each from -1 to 1 as 0 to 255, then two bytes that hold no value. A surface rebuilds the y from the unit length. The slope is read with the same central differences as `normalAt`, so every block of every level shades from one picture of the ground rather than from its own vertices. Allocates nothing beyond what the caller gives. |

## `HeightfieldOptions`

Source: [packages/terrain/src/heightfield.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/heightfield.ts).

Interface `HeightfieldOptions`.

Import from `@null3d/terrain`.

Options for `createHeightfield`.

| Member | Description |
| --- | --- |
| `size: number` | The width and depth of the square, in meters, centered on the origin. |
| `resolution?: number` | The samples along each side, from 2 up. The default is 256. A function's height is read once at each sample; a typed array must hold `resolution * resolution` heights already. |
| `height: ((x: number, z: number) => number) \| Float32Array` | The height of the ground at a point, in meters. A function is read once per sample. A `Float32Array` holds the samples row by row, from `z = -size / 2` upward, sampled with `resolution` heights per row. |

## `SplatFunction`

Source: [packages/terrain/src/splat.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/splat.ts).

```ts
type SplatFunction = (x: number, z: number, out: number[]) => void;
```

Import from `@null3d/terrain`.

A weight of each layer at a point, written into `out` as red, green, blue and alpha.

## `Terrain`

Source: [packages/terrain/src/terrain.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/terrain.ts).

Class `Terrain`.

Import from `@null3d/terrain`.

A ground drawn as a quadtree of blocks. `createTerrain` makes one.

| Member | Description |
| --- | --- |
| `readonly ready: Promise<void>` | Resolves once the ground's first selection is built and draws, or the ground ends first. A setup that calls `update` with the first view's camera position and awaits it draws its first frame with the ground in place. Without that, the first frames draw before the ground's first blocks are built, and show what lies under them. |
| `readonly size: number` | The width and depth of the ground, in meters. |
| `readonly heightfield: Heightfield` | The height field, for a caller that wants to read it directly. |
| `ground(): TerrainGround` | The ground for objects that blend into it: pass it to `groundPicture` of `@null3d/engine/ground`, whose options it holds, with a smaller `size` and a `center` for one place of a wide ground. It holds the patches, the wetness and the ground's color as they are at the call. It needs the `maps` option. |
| `readonly drawn: number` | How many blocks the ground draws: none while it is hidden. |
| `readonly triangles: number` | How many triangles the ground draws, with each block's skirt. |
| `readonly building: boolean` | True while the camera's newest selection is still being built, over the next frames. |
| `heightAt(x: number, z: number): number` | The height of the ground at a point, in meters, with bilinear interpolation between the samples of the height field. Allocates nothing. |
| `normalAt(x: number, z: number, out: number[] \| Float32Array): void` | The unit normal of the ground at a point, written into `out` as x, y and z, for placing an object that stands on the ground. Allocates nothing. |
| `update(eye: Vec3Like): void` | Picks the blocks to draw for a camera whose world position `eye` holds, as x, y and z. The ground picks again when the camera crosses a cell of the finest level, rises by one such cell, or draws through a different field of view or buffer height, so a still camera costs no work. The selection and the block build run in the add-on's WebAssembly module on the engine's job workers, so this call only asks for them. A new selection builds at most `blocksPerUpdate` blocks in one task, the first selection builds every block it needs, and the ground draws the selection it had until the new one is built. A block that the new selection needs takes the mesh of one that it left out. Call it in `onUpdate` with the camera's position from `getPosition`. For a camera under a parent, call it in `onLateUpdate` with `getWorldPosition`, which gives the origin in the setup and in the first `onUpdate`. Give the place in an array you keep: an array crosses the call as it is, where two fractions make the browser box each of them into an object. |
| `setTint(tint: readonly [number, number, number]): void` | Multiplies every layer's color, so a scene darkens its open ground with the hour: white leaves the ground as its maps give it. It sets the material's own color, which every block shares, so a value that holds still costs nothing. |
| `setMorph(enabled: boolean): void` | Turns the block morph on or off, from the next frame. The ground reads the selection's scale again with the last view, so a page that compares the look or measures the cost needs no new selection. |
| `setVisible(visible: boolean): void` | Shows or hides the whole ground, for a camera high above it. |
| `destroy(): void` | Destroys the ground: every block's object and mesh, and the material's own textures. |

## `TerrainGround`

Source: [packages/terrain/src/ground-source.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/ground-source.ts).

Interface `TerrainGround`.

Import from `@null3d/terrain`.

The ground as `groundPicture` of `@null3d/engine/ground` takes it. `terrain.ground()` gives it.

| Member | Description |
| --- | --- |
| `readonly size: number` | The width and depth of the ground, in meters. |
| `readonly resolution: number` | The samples along each side of the ground's height field. |
| `readonly height: (x: number, z: number) => number` | The height of the ground at a point, in meters. |
| `readonly weights: SplatFunction` | The weight of each layer at a point, written into `out`. |
| `readonly tint: (x: number, z: number, out: number[]) => void` | What the ground's color and its patches multiply the maps by at a point, written into `out`: a linear red, green and blue, and the factor of the roughness, which water lowers. |
| `readonly wetness?: (x: number, z: number) => number` | How much water darkens the ground at a point, from 0 to 1. Dry ground has none. |
| `readonly maps: TerrainMaps` | The layers' packed maps. |
| `readonly layers: readonly TerrainLayer[]` | The ground's layers, which say how they read the maps. |

## `TerrainLayer`

Source: [packages/terrain/src/material.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/material.ts).

Interface `TerrainLayer`.

Import from `@null3d/terrain`.

One layer of the ground's surface: a tiled color map, and how rough it is. A ground with the `maps` option takes the layer's maps from there, and the layer says how they show.

| Member | Description |
| --- | --- |
| `map?: Texture` | The layer's color map, in sRGB, which repeats across the ground. Every layer needs one, but on a ground with the `maps` option, which reads none of them. |
| `tile?: number` | The meters that one repeat of the map covers. The default is 8. |
| `roughness?: number` | The layer's roughness, from 0 to 1, which multiplies its roughness map. The default is 1. |
| `contrast?: number` | How strongly the layer's own height scales its weight, from 0 to 1: rocks show through the grass at a boundary instead of fading into it. The default is 1, and 0 blends by the splat map's weights alone. |
| `heightFrom?: 'brightness' \| 'alpha'` | Where the layer's height comes from at each texel: its map's brightness, the default, or the map's alpha channel for a map that keeps a height there. The maps that `terrainTextures` makes keep one in alpha. A ground with the `maps` option always reads the alpha channel. |
| `normalStrength?: number` | How strongly the layer's normals tilt the light, from 0 to 2. The default is 1. It needs the `maps` option. |
| `farTile?: number` | The meters that one repeat of the maps covers far away, where the detail of `tile` has shrunk out of sight. A distant slope then keeps its relief, and only the pixels between the two read both. It is from 1.25 to 31 times `tile`, and the ground rounds it to a quarter of `tile`. It suits rock and snow, whose detail looks alike at any size. The default is none. It needs the `maps` option. |
| `hideRepeat?: boolean` | True reads the layer's maps from shifted places, patch by patch, so the eye finds no repeat. Pixels where two patches meet read the maps twice. The default is true. It needs the `maps` option. |
| `variation?: number` | How much the ground's `variation` changes the layer, from 0 to 1. The default is 1. It needs the `maps` option. |
| `porosity?: number` | How much water darkens the layer where the ground is wet, from 0 for a dense rock to 1 for soil and sand. The default is 1. It needs the `maps` option. |

## `TerrainLayerMaps`

Source: [packages/terrain/src/layer-maps.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/layer-maps.ts).

Interface `TerrainLayerMaps`.

Import from `@null3d/terrain`.

One layer's own maps, for `terrainMaps` to pack.

| Member | Description |
| --- | --- |
| `color: TerrainMapSource` | The layer's color in sRGB. Its alpha holds the height, unless `height` gives one. |
| `height?: TerrainMapSource` | The layer's height, in the red channel. The default is the color map's alpha. |
| `normal?: TerrainMapSource` | The layer's tangent-space normals. Green points toward rising v, the way that rows of bytes run. An image file whose green points to its top, as glTF and OpenGL store normals, is right as `assets.loadImageBitmap` loads it, since it puts the image's top row last. Without normals, the slope of the height gives them. |
| `occlusionRoughness?: TerrainMapSource` | The layer's occlusion in red and its roughness in green, as glTF packs them. Without it, the height's hollows give the occlusion, and the roughness is 1. |
| `relief?: number` | How far the height rises, as a share of the tile's width, which sets how steep the normals that come from it are. The default is 0.03: a tile of 5 meters then rises by 15 centimeters. |

## `TerrainLayerName`

Source: [packages/terrain/src/layer-samples.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/layer-samples.ts).

```ts
type TerrainLayerName = 'grass' | 'soil' | 'rock' | 'snow' | 'sand';
```

Import from `@null3d/terrain`.

A layer of the ground that `terrainMaps` makes in code.

## `terrainMaps`

Source: [packages/terrain/src/layer-maps.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/layer-maps.ts).

```ts
function terrainMaps(textures: SketchContext['textures'], options: TerrainMapsOptions = {}): Required<TerrainMaps>
```

Import from `@null3d/terrain`.

Packs the material maps of a ground's layers for the `maps` option of `createTerrain`: a color, a height, a normal, a roughness and an occlusion for each layer. A name makes a layer in code, and the same seed gives the same maps on every run. Maps of your own go beside it, and the height gives the maps that you leave out. Call it once in the setup, and destroy both textures after the terrain that draws with them.

## `TerrainMaps`

Source: [packages/terrain/src/layer-maps.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/layer-maps.ts).

Interface `TerrainMaps`.

Import from `@null3d/terrain`.

The packed maps of a ground's layers, for the `maps` option of `createTerrain`. `terrainMaps` makes them, and two textures that you packed yourself, with one layer for each layer of the ground, serve as well.

| Member | Description |
| --- | --- |
| `color: Texture` | The layers' colors in sRGB, with their heights in alpha. |
| `surface?: Texture` | The layers' surfaces, in linear color: the normal's x in red and its y in green, the roughness in blue and the occlusion in alpha. Without it, the layers light as flat ground. |

## `TerrainMapsOptions`

Source: [packages/terrain/src/layer-maps.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/layer-maps.ts).

Interface `TerrainMapsOptions`.

Import from `@null3d/terrain`.

What `terrainMaps` packs.

| Member | Description |
| --- | --- |
| `layers?: readonly (TerrainLayerName \| TerrainLayerMaps \| (() => TerrainLayerMaps))[]` | The ground's layers in the splat map's order, from one to four: the name of a layer that the add-on makes in code, or maps of your own. The default is grass, soil, rock and snow, which is the order of the ground's default splat map. A function that makes your maps lets the ground come back after the browser takes the GPU away: the add-on calls it again then, and keeps no maps in memory for it. A ground with maps that you give without a function comes back only where the page keeps texture copies (`keepTextureCopies`). |
| `size?: number` | The texels along each side of every map. The default is 512. |
| `seed?: number` | The seed of the layers made in code. The default is 1. |

## `TerrainMapSource`

Source: [packages/terrain/src/layer-maps.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/layer-maps.ts).

```ts
type TerrainMapSource = Uint8Array | Uint8ClampedArray | ImageBitmap;
```

Import from `@null3d/terrain`.

A map that `terrainMaps` packs: four bytes for each texel, row by row from v = 0, or a decoded image, which it scales to the maps' size. `assets.loadImageBitmap` gives such an image, with its color whole where its alpha is low. Load every map but the color with `colorSpace: 'linear'`.

## `TerrainOptions`

Source: [packages/terrain/src/terrain.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/terrain.ts).

Interface `TerrainOptions`.

Import from `@null3d/terrain`.

What `createTerrain` needs and what the ground may change.

| Member | Description |
| --- | --- |
| `size: number` | The width and depth of the ground, in meters, centered on the origin. |
| `height: ((x: number, z: number) => number) \| Float32Array` | The height of the ground at a point, in meters. A function is read once per sample of the height field. A `Float32Array` is a height map of `resolution` samples along each side, row by row from `z = -size / 2` upward. |
| `resolution?: number` | The samples along each side of the height field, from 2 up. The default is 256. |
| `layers: readonly TerrainLayer[]` | The layers of the surface, from one to four, which the splat map's channels weight. |
| `maps?: TerrainMaps` | The layers' full material maps, which `terrainMaps` packs: a color, a height, a normal, a roughness and an occlusion for each layer, in the layers' order. The ground then takes no `map` from its layers. The caller destroys both textures after the terrain. |
| `variation?: boolean \| TerrainVariation` | Wide patches of another tint, brightness and roughness over the ground. True takes the defaults. The default is none. It needs `maps`. |
| `wetness?: TerrainWetness` | Where water soaks the ground, by a height, a function of the place, or both. The default is none. It needs `maps`. |
| `splat?: SplatFunction` | The weight of each layer at a point, written into `out` as red, green, blue and alpha. The default puts grass on the low, gentle ground, soil on the drier higher ground, rock on the steep slopes and snow above. |
| `splatResolution?: number` | The texels along each side of the splat map. The default is 256. |
| `chunkQuads?: number` | The faces along each side of a block's grid. The default is 16. |
| `maxLevel?: number` | The finest level, from 0 to 15: a block covers `size / 2 ** maxLevel` meters. The default is 6. |
| `camera?: { readonly fov: number; }` | The camera whose field of view sets how far a block keeps its detail, which the ground reads when it picks blocks. Without one the ground assumes a vertical field of view of 50 degrees. |
| `error?: number` | The screen error, in pixels, above which a block splits into four. The default is 35 times the quality preset's `lodThreshold`, so the ground draws with that preset's detail: Low picks coarser blocks. 0 keeps the finest level everywhere. |
| `bakedNormals?: boolean` | True lights every pixel from a normal map baked over the ground, which shows relief that a coarse block's vertices cannot. The default is true; false lights from the mesh's own normals. |
| `steepFaces?: boolean` | True maps the third layer, the rock, from the sides on a steep face, where a map laid from above stretches into streaks. It costs two more samples of that map. With `maps`, every layer that a steep face shows maps from the sides, and only the pixels of such faces pay. The default is false. |
| `skirt?: number` | How far the skirt around each block hangs down, in meters. The default is four of the block's cells, which closes the seam against a neighbor up to a level or two coarser. |
| `morph?: boolean` | True moves each block toward its parent block's surface as the camera pulls away, so a block that hands over to a coarser one does not pop. The default is true. False switches each block at once and keeps the block's vertices as they are. |
| `metalness?: number` | How much the ground acts like a metal, from 0 to 1. The default is 0. |
| `castShadows?: boolean` | True makes the ground cast the shadows of the lights that cast them. The default is true. |
| `receiveShadows?: boolean` | True makes shadows fall on the ground. The default is true. |
| `farShadows?: boolean` | True gives the scene the ground's height map for the far sun shadow past the last cascade ([Shadows from a height map](../../concepts/shadows.md#shadows-from-a-height-map)), which falls on far hills and in the volumetric fog's air on Medium and above. The default is true. False leaves the scene's height map as it is. |
| `maxBlocks?: number` | The most meshes the ground holds, from 16 up: a block that a selection leaves out gives up its mesh to the next block that needs one, so the ground stops building meshes once it holds this many. Its meshes wait for a block again until the count passes this figure. The default is 512. |
| `blocksPerUpdate?: number` | The most new blocks that one task builds, from 1 up. A camera that crosses into a new cell may need tens of blocks, and building them all at once would stall the frame. The ground draws its last complete selection until the new one is built. The first selection builds every block that it needs, over a few tasks, since there is no ground to draw before it. The default is 16. |

## `TerrainTextureOptions`

Source: [packages/terrain/src/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/textures.ts).

Interface `TerrainTextureOptions`.

Import from `@null3d/terrain`.

How to make the layer maps.

| Member | Description |
| --- | --- |
| `size?: number` | The texels along each side of every map. The default is 128. |
| `seed?: number` | The seed of the noise. The default is 1. |

## `terrainTextures`

Source: [packages/terrain/src/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/textures.ts).

```ts
function terrainTextures(textures: SketchContext['textures'], options: TerrainTextureOptions = {}): TerrainTextures
```

Import from `@null3d/terrain`.

Makes the four layer maps in code. Each is `size` texels across and repeats; the noise tiles, so the maps do too, and the same seed gives the same maps on every run. Each map keeps a height in its alpha channel, so a layer that reads its height from there pushes its clumps and stones through a neighbor at a boundary.

## `TerrainTextures`

Source: [packages/terrain/src/textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/textures.ts).

Interface `TerrainTextures`.

Import from `@null3d/terrain`.

The four layer maps, ready for `TerrainLayer.map`.

| Member | Description |
| --- | --- |
| `grass: Texture` | Dark green blades on a lighter green ground: the layer of the low, gentle ground. |
| `soil: Texture` | Dry brown earth with small stones: the layer of the higher, dry ground. |
| `rock: Texture` | Gray rock, broken into facets: the layer of the steep slopes. |
| `snow: Texture` | Near-white, faintly blue snow with a little grain: the layer of the high ground. |

## `TerrainVariation`

Source: [packages/terrain/src/maps-material.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/maps-material.ts).

Interface `TerrainVariation`.

Import from `@null3d/terrain`.

Wide patches of another tint, brightness and roughness over the ground, so a hill never reads as one flat color.

| Member | Description |
| --- | --- |
| `scale?: number` | The width of a patch in meters. The default is 45. |
| `tint?: readonly [number, number, number]` | The linear color that multiplies the ground where the noise peaks. Where it dips, the ground is divided by it, so the mean color holds. The default is a dry, warm tint. |
| `brightness?: number` | How far the brightness moves between patches, from 0 to 1. The default is 0.35. |
| `roughness?: number` | How far the roughness moves between patches, from 0 to 1. The default is 0.12. |

## `TerrainWetness`

Source: [packages/terrain/src/maps-material.ts](https://github.com/null3d-engine/null3d/blob/main/packages/terrain/src/maps-material.ts).

Interface `TerrainWetness`.

Import from `@null3d/terrain`.

Ground that water has soaked. It turns darker and smoother, and its color grows deeper. A place is as wet as the wetter of `height` and `at` makes it.

| Member | Description |
| --- | --- |
| `height?: number` | The height of the water's surface in meters. The ground at and below it is soaked. |
| `band?: number` | The meters above `height` over which the ground dries. The default is 1.5. |
| `at?: (x: number, z: number) => number` | How wet the ground is at a point, from 0 to 1. The terrain reads it once for each sample of the height field, when it is made. |
| `roughness?: number` | The roughness of soaked ground, from 0 to 1. The default is 0.16. |
