---
id: api/reference/impostors
title: "Impostors (@null3d/impostors): API reference"
generated: true
summary: "Every export of the Impostors (@null3d/impostors) API, from the engine's doc comments."
---

# Impostors (@null3d/impostors): API reference

> [Impostors (@null3d/impostors)](../impostors.md) explains these exports. The engine's doc comments make this page.

## `bakeImpostorAtlas`

Source: [packages/impostors/src/bake.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/bake.ts).

```ts
function bakeImpostorAtlas(options: ImpostorBakeOptions): ImpostorBake
```

Import from `@null3d/impostors`.

Draws `parts` from every cell of `atlas` into the color and surface atlases, which it returns.

The bake is arithmetic over the arrays. It gives the same pixels on every device, so both GPU paths draw one card.

| Parameter | Description |
| --- | --- |
| `options` | The grid, the cells' size and the parts. |

Returns: The two atlases and the size of a card.

## `checkImpostorVersion`

Source: [packages/impostors/src/atlas-file.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/atlas-file.ts).

```ts
function checkImpostorVersion(version: unknown, name: string): void
```

Import from `@null3d/impostors`.

Throws when a baked atlas has another version than this package draws. `loadImpostorAtlas` calls it. Call it yourself when your own file describes the atlases, because pictures of another version draw a wrong outline and wrong light without an error.

| Parameter | Description |
| --- | --- |
| `version` | The version that your file holds. |
| `name` | The file's name or address, for the error. |

## `createImpostors`

Source: [packages/impostors/src/batch.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/batch.ts).

```ts
function createImpostors(ctx: ImpostorContext, options: ImpostorOptions): ImpostorBatch
```

Import from `@null3d/impostors`.

Makes a batch of impostor cards: one card per position, drawn from the three atlas views nearest the direction from the card toward the eye, and lit by the scene's lights. The cards need no `update` call: the material reads the eye from the frame's camera.

A card's turn, in `turn`, turns its views and its light by the same angle about the world's up, so a turned tree hands over to a card whose crown matches it. A batch that casts the sun's shadow cuts that shadow to the crown's shape, and a batch that receives shadows reads them at the surface that it shows.

## `Direction`

Source: [packages/impostors/src/octahedral.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/octahedral.ts).

```ts
type Direction = readonly [number, number, number];
```

Import from `@null3d/impostors`.

A direction, three numbers. It need not have length 1: this module makes it unit length.

## `EDGE_BAND`

Source: [packages/impostors/src/hand-over.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/hand-over.ts).

```ts
const EDGE_BAND: 0.08
```

Import from `@null3d/impostors`.

The share of a draw range's edge distance over which the engine dithers that edge. The dither's phase comes from each copy's own source. The mesh and the card are different sources, so their phases differ: a card that faded in while the mesh faded out would drop the pixels that both left out, and the background would show through the crown.

## `encodeImpostorSurface`

Source: [packages/impostors/src/surface.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/surface.ts).

```ts
function encodeImpostorSurface(normal: Direction, depth: number, outline = 1, out: Uint8Array = new Uint8Array(4)): Uint8Array
```

Import from `@null3d/impostors`.

Writes the surface atlas's texel for a point of a view: the normal's x and y in the view's space, where x and y lie across and up the picture and z points at the viewer, the point's depth from the view's front, 0, to its back, 1, and its place about the view's outline: one half on the outline, more inside the object and less outside. `out` takes the four bytes, and is returned, so a bake writes one buffer without allocating.

Give a normal of length 1, or the mean of several, which is shorter. Its z goes into the color atlas's alpha, as the byte `Math.round((z * 0.5 + 0.5) * 255)`.

## `farCellGroups`

Source: [packages/impostors/src/merge.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/merge.ts).

```ts
function farCellGroups(centers: readonly (readonly [number, number, number])[], cellSize: number): number[][]
```

Import from `@null3d/impostors`.

Groups copies by the grid cell of their centers: the cell a center falls in is its position divided by `cellSize` and rounded down, along each axis. Merge each group into one mesh, so a large world draws a few meshes instead of one per copy. Centers that share a cell, in the order they were given, come back as one list.

## `FarPart`

Source: [packages/impostors/src/merge.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/merge.ts).

Interface `FarPart`.

Import from `@null3d/impostors`.

One copy of a mesh in a merge: its arrays, and the transform that places it. The transform is a column-major 4 by 4 matrix, as `mat4` writes; without one the copy stays where its arrays are.

| Member | Description |
| --- | --- |
| `readonly arrays: MeshArrays` | The mesh's arrays, as `geometry.fromArrays` takes them. |
| `readonly transform?: Mat4Like` | Where the copy sits. The default is the origin, with no turn and no scale. |

## `frameDirection`

Source: [packages/impostors/src/octahedral.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/octahedral.ts).

```ts
function frameDirection(frame: number, atlas: OctahedralAtlas, out: [number, number, number] = [0, 0, 0]): Direction
```

Import from `@null3d/impostors`.

The direction that the view of a cell was drawn from, as a unit direction: the cell's place on the grid's lines across the views' square. The outer cells look along the horizon, and an odd grid's middle cell looks straight down from above. A lone column stands on the square's right edge and a lone row on its top edge, so their views look along the horizon too, and a grid of one cell holds the view from the front, from +z. `impostorFrame` of the result gives `frame` again.

## `HAND_OVER_GROUPS`

Source: [packages/impostors/src/hand-over.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/hand-over.ts).

```ts
const HAND_OVER_GROUPS: 4
```

Import from `@null3d/impostors`.

The groups that a plant's trees hand over in, and how far either side of the plant's switch distance the groups' switches spread, as a share of it. The groups are what keeps one frame from taking every tree's mesh at once: a tree's own swap is as it was, but the trees around it swap a little before or after it, so a view loses one group's cards a frame instead of all of them.

## `HAND_OVER_SPREAD`

Source: [packages/impostors/src/hand-over.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/hand-over.ts).

```ts
const HAND_OVER_SPREAD: 0.06
```

Import from `@null3d/impostors`.

The share of the hand-over distance that the groups' switches spread either side of it, so the first group swaps a little early and the last a little late and the change is spread over a short stretch of travel rather than landing in one frame.

## `handOverCards`

Source: [packages/impostors/src/hand-over.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/hand-over.ts).

```ts
function handOverCards(cards: InstanceBatch, earliestSwitch: number): void
```

Import from `@null3d/impostors`.

Starts a batch of cards early enough that they stand at full coverage before the earliest mesh group that hands over to them begins to thin. Write the cards' turns and sizes before this call.

## `handOverDistance`

Source: [packages/impostors/src/hand-over.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/hand-over.ts).

```ts
function handOverDistance(size: HandOverSize): number
```

Import from `@null3d/impostors`.

The distance at which an object of `size.height` meters covers `size.pixels` pixels of the view: the hand-over distance that puts the swap at one screen size, whatever the screen, the render scale or the object. A tree keeps its mesh while it stands taller than that, and hands over to its card once the card's difference is small.

## `handOverMeshes`

Source: [packages/impostors/src/hand-over.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/hand-over.ts).

```ts
function handOverMeshes(meshes: InstanceBatch, switchDistance: number, start = 0): void
```

Import from `@null3d/impostors`.

Draws a group of near meshes from `start` up to its switch distance, where the engine dithers the range's far edge out.

## `HandOverSize`

Source: [packages/impostors/src/hand-over.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/hand-over.ts).

Interface `HandOverSize`.

Import from `@null3d/impostors`.

The size that a hand-over is measured by: an object `height` meters tall that covers `pixels` pixels of a view `renderHeight` pixels high, whose vertical field of view is `fov` degrees.

| Member | Description |
| --- | --- |
| `readonly height: number` | The object's height, in meters. |
| `readonly pixels: number` | The height on the screen, in pixels, at which the cards take over. |
| `readonly fov: number` | The view's vertical field of view, in degrees. |
| `readonly renderHeight: number` | The view's height, in the pixels that `pixels` counts: `viewRows(ctx)` for a size that looks the same on a plain and on a dense screen, or the view's drawn pixels. |

## `handOverSwitches`

Source: [packages/impostors/src/hand-over.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/hand-over.ts).

```ts
function handOverSwitches(switchDistance: number, count = HAND_OVER_GROUPS, spread = HAND_OVER_SPREAD): number[]
```

Import from `@null3d/impostors`.

The switch distances of `count` groups, spread evenly either side of `switchDistance`: the first group hands over earliest and the last latest, and their mean is the switch distance itself. A group draws its meshes up to its own distance, so a camera crossing the plant's hand-over meets one group's switch after another.

## `handOverToCards`

Source: [packages/impostors/src/hand-over.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/hand-over.ts).

```ts
function handOverToCards(meshes: InstanceBatch, cards: InstanceBatch, switchDistance: number, start = 0): void
```

Import from `@null3d/impostors`.

Hands one group of near meshes over to its far cards. The meshes draw up to `switchDistance`, and the cards start early enough that their own dithered edge ends before the meshes' edge begins to thin. So each pixel that a mesh drops shows its card at full coverage, and the background never shows through. Write the cards' turns and sizes before this call, and call it at setup.

A plant that hands over in groups calls `handOverCards` once with the earliest group's switch, so the cards stand behind every group, and `handOverMeshes` once for each group's own distance.

| Parameter | Description |
| --- | --- |
| `meshes` | The batch of near meshes, whose rows stand at the same places as the cards' rows. |
| `cards` | The card batch, such as `ImpostorBatch.batch`. |
| `switchDistance` | The distance from the camera at which these trees hand over, in meters. |
| `start` | The distance from which the meshes draw, in meters: 0 for a batch that draws from the camera out, or the start of a coarser level's own band. |

## `IMPOSTOR_FILE_FORMAT`

Source: [packages/impostors/src/atlas-file.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/atlas-file.ts).

```ts
const IMPOSTOR_FILE_FORMAT: 'null3d-impostor'
```

Import from `@null3d/impostors`.

The `format` field of an impostor atlas file.

## `ImpostorAtlasFile`

Source: [packages/impostors/src/atlas-file.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/atlas-file.ts).

Interface `ImpostorAtlasFile`.

Import from `@null3d/impostors`.

What an impostor atlas file holds: the bake's grid and figures, and the names of its two images.

| Member | Description |
| --- | --- |
| `readonly format: typeof IMPOSTOR_FILE_FORMAT` | Always `"null3d-impostor"`. |
| `readonly version: number` | The format's version: 6. |
| `readonly atlas: OctahedralAtlas` | The cells across and down. |
| `readonly texels: number` | The texels on each side of a cell. |
| `readonly color: string` | The color atlas's PNG file, next to this file: sRGB color, with the normal's part toward the viewer in alpha. |
| `readonly surface: string` | The surface atlas's PNG file, next to this file: linear normals, depth and outline distances. |
| `readonly size: readonly [number, number]` | The card's width and height at scale 1, as the bake's `size`. |
| `readonly room: number` | How much taller a view's picture is than the card's height, as the bake's `room`. |
| `readonly depth: number` | The object's depth along a view, in world units, as the bake's `depth`. |
| `readonly offset: readonly [number, number, number]` | The middle of the object's bounds in its own frame, where every view centres its picture, as the bake's `offset`. |
| `readonly roughness: number` | The roughness that the cards light with, from 0 to 1, as the bake's `roughness`. |
| `readonly leafLight?: ImpostorLeafLight` | The light that the object's leaves let through, as the bake's `leafLight`, where they let any. |
| `readonly min: readonly [number, number, number]` | The object's bounds in its own frame: the smallest corner. |
| `readonly max: readonly [number, number, number]` | The object's bounds in its own frame: the largest corner. |

## `ImpostorBake`

Source: [packages/impostors/src/bake.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/bake.ts).

Interface `ImpostorBake`.

Import from `@null3d/impostors`.

The two atlases that a bake writes: the color in sRGB, with the normal's part toward the viewer in alpha, and the surface in linear color, as `createImpostors` takes them.

| Member | Description |
| --- | --- |
| `readonly atlas: OctahedralAtlas` | The grid that the bake drew. |
| `readonly color: { width: number; height: number; data: Uint8Array; }` | The color atlas: its texels, and their grid. |
| `readonly surface: { width: number; height: number; data: Uint8Array; }` | The surface atlas: its texels, and their grid. |
| `readonly size: readonly [number, number]` | The world size of one card's quad at scale 1: the width that holds the object's widest horizontal reach from the bounds' middle either way, and the height of its top above its origin. The card stands on the object's origin, where the mesh stands, and its picture's middle lies at `offset`. |
| `readonly room: number` | How many times taller a view's picture is than `size`'s height, which holds the object from every view: `createImpostors` takes it as `room`. |
| `readonly offset: readonly [number, number, number]` | The middle of the object's bounds in its own frame, where every view centres its picture. `createImpostors` takes it as `offset`, so a card whose mesh stands on its origin shows the picture where the mesh is, also when the crown leans off its trunk or reaches below the origin. |
| `readonly depth: number` | The object's depth along a view, in world units: twice the farthest reach of its bounds from the view's middle. The surface atlas stores each point's depth over this distance in every view, with the card's plane at one half, and a card that receives shadows reads them where the depth puts the surface it shows. |
| `readonly roughness: number` | The roughness that the cards light with: the parts' roughness, each weighted by the share of the views that it covers. `createImpostors` takes it as `roughness`, so a crown of glossy leaves keeps their highlights on its card. |
| `readonly leafLight?: ImpostorLeafLight` | The light that the object's leaves let through, or undefined where no part lets any through. `createImpostors` takes it as `leafLight`, so a card seen against the sun glows as its mesh does. |

## `ImpostorBakeMap`

Source: [packages/impostors/src/bake.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/bake.ts).

Interface `ImpostorBakeMap`.

Import from `@null3d/impostors`.

A map that a bake samples: its pixels, four bytes a texel in the first row first, and the cell that a part draws.

| Member | Description |
| --- | --- |
| `readonly width: number` | Texels across. |
| `readonly height: number` | Rows down. The first row is the texture's row at v = 0. |
| `readonly data: Uint8Array \| Uint8ClampedArray` | Four bytes a texel, the first row first. |
| `readonly cell?: readonly [number, number]` | The cell that the part samples, counted from the top left. The default is (0, 0). |
| `readonly cells?: readonly [number, number]` | The cells across and down. The default is one by one. |
| `readonly tiles?: number` | How many times the map repeats over the part's texture coordinates. The default is 1. |
| `readonly wrap?: 'clamp' \| 'repeat'` | How a place past the map reads: clamp by default, or repeat. |

## `ImpostorBakeOptions`

Source: [packages/impostors/src/bake.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/bake.ts).

Interface `ImpostorBakeOptions`.

Import from `@null3d/impostors`.

What `bakeImpostorAtlas` takes: the grid, its cells' size, and the object.

| Member | Description |
| --- | --- |
| `readonly atlas: OctahedralAtlas` | The cells across and down. A bake draws a view in every cell. |
| `readonly texels: number` | The texels on each side of a cell, a whole number from 1. |
| `readonly parts: readonly ImpostorBakePart[]` | The parts that the bake draws, in any order: the depth decides what shows. |
| `readonly min: readonly [number, number, number]` | The object's bounds in its own frame: the smallest corner. |
| `readonly max: readonly [number, number, number]` | The object's bounds in its own frame: the largest corner. |
| `readonly samples?: number` | The samples on each side of a texel, a whole number from 1 to 8; the default is 1. Each texel keeps the mean color, normal and depth of the samples that the object covers, and the share of all its samples that the object covers as its coverage, so thin leaves and twigs smaller than a texel keep their share of the picture instead of showing or vanishing whole. A sample that a part's map covers past its cutoff counts whole, as the cut-out mesh draws it. At any number of samples, each view's texels then turn whole or empty, so that each part of the view keeps the object's cover there (`spreadCover`). An empty texel near the object takes the color, normal and depth of the nearest covered one with no coverage, so the card's edge keeps the object's color. |
| `readonly keep?: number` | The share of the leaf cards to keep, from 0 to 1; the default is 1. A part with records thins by the engine's rule: the cards ranked under the share draw whole, the next ones shrink away over the band past it, and the kept cards grow about their anchors, so the crown keeps its cover. Bake at the share that the mesh shows where it hands over to the card, so the picture shows the same crown that the hand-over replaces. The bake draws the grown cards within the bounds that the caller gives. |
| `readonly occlusion?: number` | How strongly the crown's own shading darkens the picture, from 0 (off) to 1; the default is 0. A texel darkens by the share of the hemisphere above its surface that the object itself blocks, so a leaf in the crown's middle darkens and one at its outside stays bright, as the mesh's own shading shows. A flat card otherwise reads its middle as bright as its rim. |
| `readonly occlusionReach?: number` | How far each occlusion ray reaches, as a share of the radius of the sphere about the bounds' middle that holds the object; the default is 0.5. A shorter reach shades only the tight gaps, and a longer one shades a leaf that a neighbour far away covers. |

## `ImpostorBakePart`

Source: [packages/impostors/src/bake.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/bake.ts).

Interface `ImpostorBakePart`.

Import from `@null3d/impostors`.

One part that a bake draws: its mesh arrays and what colors its surface.

| Member | Description |
| --- | --- |
| `readonly positions: ArrayLike<number>` | The vertices' positions, three numbers each, in the object's frame. |
| `readonly normals?: ArrayLike<number>` | The vertices' normals, three numbers each. They are made where the part leaves them out. |
| `readonly uvs?: ArrayLike<number>` | The vertices' texture coordinates, two numbers each, where a map is drawn. |
| `readonly colors?: ArrayLike<number>` | The vertices' colors, three or four numbers each, linear. A fourth number is the vertex's coverage. |
| `readonly indices: ArrayLike<number>` | The triangles' vertices, three each. |
| `readonly color?: ImpostorBakeMap` | The color map, in sRGB, that the part samples. Its alpha is not the coverage. |
| `readonly coverage?: ImpostorBakeMap` | The coverage map, linear: its blue holds the coverage. |
| `readonly tint?: readonly [number, number, number]` | A linear color that multiplies the part's own color. The default is white. |
| `readonly alphaCutoff?: number` | The coverage under which nothing draws. The default is 0.5. |
| `readonly doubleSided?: boolean` | True to draw both sides of the part's triangles and light the back ones. |
| `readonly roughness?: number` | The part's roughness, from 0 (a mirror) to 1 (fully matte), as its material's. The default is 1. |
| `readonly diffuseTransmission?: number` | The share of the part's diffuse light that passes through to its other side, from 0 to 1, as its material's `diffuseTransmission`. The default, 0, lets no light through. |
| `readonly diffuseTransmissionColor?: readonly [number, number, number]` | The linear color of the light that passes through the part, as its material's. The default is white. |
| `readonly records?: ArrayLike<number>` | The part's leaf-card records, four numbers each as the engine's plan gives them: the point that the vertex's card grows about, then the card's rank in the crown's card area, in parts of 65536. A bake with a `keep` share thins the cards exactly as the engine does, so the card shows the crown that the mesh shows at that share. A part without records draws whole. |
| `readonly mip?: number` | The smaller texture level that the part's maps are read at, 0 or more; the default is 0. The bake filters the color map in linear light and the coverage map in its own values, as the mesh's mipmapped maps are filtered. Bake at the level that the mesh's maps reach where it hands over to the card, so the card loses the thin leaves and the color detail that the small mesh has lost, rather than drawing the full-resolution crown. Each level of the coverage map is scaled up so that its cut keeps the share that the full map's cut keeps, as the asset tool scales the levels of a cut-out map; a plain average would lose the leaves. |

## `ImpostorBatch`

Source: [packages/impostors/src/batch.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/batch.ts).

Class `ImpostorBatch`.

Import from `@null3d/impostors`.

A batch of impostor cards, which `createImpostors` makes. The cards need no per-frame work: the material reads the eye from the frame's camera and picks each card's views itself. Write the cards' positions, sizes, turns or colors through `batch`, then call `markDirty` for those cards.

| Member | Description |
| --- | --- |
| `readonly batch: InstanceBatch` | The instance batch whose rows are the cards. |
| `readonly count: number` | The number of cards. |
| `setViews(views: 1 \| 3): void` | Sets how many atlas views a card draws: the three nearest it, which blend so no seam shows as the eye turns, or its nearest view alone, which is cheaper and hops from view to view. The default is three. |
| `markDirty(start = 0, count = this.batch.count - start): void` | Marks `count` cards from `start` as changed, after you write their positions, sizes or colors through `batch`. The default marks every card. |
| `destroy(): void` | Removes the cards and frees their rows, their quad and their material. The atlases stay, since other cards can draw with them. The cards are not valid after this. |

## `ImpostorContext`

Source: [packages/impostors/src/batch.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/batch.ts).

Interface `ImpostorContext`.

Import from `@null3d/impostors`.

What `createImpostors` needs of the sketch: the scene, and the factories it draws with.

| Member | Description |
| --- | --- |
| `readonly scene: Scene` | The scene that the cards join, and that the material reads the frame's camera from. |
| `readonly materials: Materials` | The sketch's materials factory, which makes the card material. |
| `readonly geometry: { fromArrays(arrays: MeshArrays): MeshGeometry; }` | The sketch's geometry factory, which makes the quad that every card draws. |
| `readonly engine: { readonly capabilities: Pick<EngineCapabilities, 'vertexTextures'>; }` | The engine, whose capabilities say whether the GPU can read a texture in a vertex shader. Where it cannot, cards draw without the relief that shapes their corners by the atlas's stored depth: the Adreno WebGPU driver loses the device compiling a vertex stage that reads a texture. Every sketch context has the engine. |

## `impostorFrame`

Source: [packages/impostors/src/octahedral.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/octahedral.ts).

```ts
function impostorFrame(direction: Direction, atlas: OctahedralAtlas): number
```

Import from `@null3d/impostors`.

The cell of an atlas that shows the view nearest `direction`, as a frame counted from the atlas's top left, along each row and then down. A view was drawn from the direction a cell names, so a bake that walks `frameDirection` over every frame and this agree on every cell. A direction from below the horizon shows the level view beside it, and one of length 0 the view from straight up.

## `ImpostorLeafLight`

Source: [packages/impostors/src/bake.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/bake.ts).

Interface `ImpostorLeafLight`.

Import from `@null3d/impostors`.

The light that passes through an object's leaves on its card, as a bake finds it from the parts.

| Member | Description |
| --- | --- |
| `readonly share: number` | The share of the leaves' diffuse light that passes through them, from 0 to 1. |
| `readonly color: readonly [number, number, number]` | The linear color of the light that passes through. |
| `readonly mask: readonly [number, number, number]` | What tells the leaves from the wood by their color alone: the leaves' part of a point is this vector's dot product with the point's linear color over the sum of that color's channels, held within 0 to 1. |

## `ImpostorOptions`

Source: [packages/impostors/src/batch.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/batch.ts).

Interface `ImpostorOptions`.

Import from `@null3d/impostors`.

Options of `createImpostors`: the atlases, the cards and their look.

| Member | Description |
| --- | --- |
| `readonly color: Texture` | The color of every view, in sRGB: one cell per view, in the cells of `atlas`. Its alpha holds the part of the normal toward the viewer, from -1 at 0 to 1. Give both atlases mipmaps. Without them, a far card reads single texels, and leaves that catch the sun sparkle. |
| `readonly surface: Texture` | The surface of every view, in the same cells as `color`: red and green hold the parts of the normal across and up the picture, from -1 at 0 to 1, blue its depth from the view's front to its back, and alpha how far the texel lies from the view's outline: one half on it, more inside and less outside. `bakeImpostorAtlas` writes one. |
| `readonly atlas: OctahedralAtlas` | The cells of the atlases: the frames across and down. |
| `readonly positions: ArrayLike<number>` | The cards: three numbers each, x, y and z, in world units. Each stands on its position, like a tree on the ground. Their count is the batch's size. |
| `readonly turn?: ArrayLike<number>` | The turn of each card about the world's up, in radians, one number a card. A bake draws each view in the tree's local frame, so a turned copy picks the views its turned mesh would show and lights from the normal that the turn gives it. The default turns every card by 0. |
| `readonly size?: number \| readonly [number, number]` | The width and height of every card, in world units. One number makes a square card. The default is the atlas's cells, one unit each, which suits a bake at one unit per cell. |
| `readonly tint?: ColorInput` | A color that multiplies every card's view. |
| `readonly roughness?: number` | The roughness that the cards light with, as the standard material's. |
| `readonly leafLight?: ImpostorLeafLight` | The light that the object's leaves let through: the bake's `leafLight`. The default is none. With `receiveShadows`, only the crown's side toward the sun passes the sun's light on. Without it, the whole crown does, as an object that receives no shadows. |
| `readonly metalness?: number` | The metalness that the cards light with, as the standard material's. |
| `readonly alphaMode?: 'opaque' \| 'blend' \| 'mask'` | How the cards use their alpha: `mask` by default, since a bake cuts its object out. |
| `readonly room?: number` | How many times taller a view's picture is than a card's height: the bake's `room`. The default, 1, is a picture that fills its card. |
| `readonly alphaCutoff?: number` | The outline value under which a masked card draws nothing. The default, 0.5, is the outline, and a lower one widens the card's shape. |
| `readonly layers?: number` | The layers every card is on, as a 32-bit mask. The default, 1, is layer 0. |
| `readonly depth?: number` | The object's depth along a view on a card of `size`, in world units: the distance that the surface atlas's stored depth spans. A card that receives shadows reads them where that depth puts the surface that it shows, rather than on its own plane, so its own cast does not fall on it. A card that `batch.scales` makes taller or shorter than `size` scales its depth with its height. Pass the bake's `depth` with the bake's `size`. The default is the card's width, for a painted picture with no stored depth. |
| `readonly offset?: readonly [number, number, number]` | The middle of the object's bounds in its own frame, which every view's picture is centred on: the bake's `offset`. The card moves its picture by that offset, turned about the world's up by the card's turn and scaled with the card, so a crown that leans off its trunk or reaches below the origin stands where its mesh does. Pass the bake's `offset` with the bake's `size`. The default centres the picture halfway up the card, where a picture painted to fill its card stands. |
| `readonly castShadows?: boolean` | True makes the cards cast the sun's shadow, cut to the crown's shape that the bake stored. A card batch that only casts draws on a layer that the light sees and no camera does, so it costs nothing in the camera's view. The default is false. |
| `readonly receiveShadows?: boolean` | True makes the shadows of other objects fall on the cards. The default is false. |
| `readonly castsStill?: boolean` | True keeps the cards' casters in place while the sun stands still, so a far shadow cascade stays cached. The default is true, which suits a card that turns to the eye of each pass. A scene that turns a card whose batch casts from frame to frame moves its caster while the light stands still, and the far cascades then keep a stale shadow: pass false for such a scene. |

## `LoadedImpostorAtlas`

Source: [packages/impostors/src/load.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/load.ts).

Interface `LoadedImpostorAtlas`.

Import from `@null3d/impostors`.

A baked atlas that `loadImpostorAtlas` loaded: the fields that `createImpostors` takes from a bake, so a sketch spreads it into the options.

| Member | Description |
| --- | --- |
| `readonly color: Texture` | The color atlas, in sRGB, with its mipmaps. |
| `readonly surface: Texture` | The surface atlas, linear, with its mipmaps. |
| `readonly atlas: OctahedralAtlas` | The cells across and down. |
| `readonly size: readonly [number, number]` | The card's width and height at scale 1. |
| `readonly room: number` | How much taller a view's picture is than the card's height. |
| `readonly depth: number` | The object's depth along a view, in world units. |
| `readonly offset: readonly [number, number, number]` | The middle of the object's bounds in its own frame, where every view centres its picture. |
| `readonly roughness: number` | The roughness that the cards light with, so they light as the mesh does. |
| `readonly leafLight?: ImpostorLeafLight` | The light that the object's leaves let through, where they let any. |

## `loadImpostorAtlas`

Source: [packages/impostors/src/load.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/load.ts).

```ts
function loadImpostorAtlas(assets: Pick<Assets, 'loadJson' | 'loadTexture'>, url: string | URL): Promise<LoadedImpostorAtlas>
```

Import from `@null3d/impostors`.

Loads an impostor atlas file that `bunx @null3d/cli assets impostor` wrote, with its two images.

The images load from the JSON file's folder. The result holds the fields that `createImpostors` takes from a bake:

```ts
 const pine = await loadImpostorAtlas(assets, 'pine-impostor.json');
 const trees = createImpostors(ctx, { ...pine, positions, alphaMode: 'mask' });
```

| Parameter | Description |
| --- | --- |
| `assets` | The sketch's asset loader. |
| `url` | The JSON file's address. |

Returns: The two atlases and the bake's figures.

## `mergeFarGeometry`

Source: [packages/impostors/src/merge.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/merge.ts).

```ts
function mergeFarGeometry(parts: readonly FarPart[]): MeshArrays
```

Import from `@null3d/impostors`.

Merges copies of a mesh into the arrays of one mesh, moving each copy by its own transform. The result holds every vertex and triangle of every copy, with each copy's indices moved to point at its own vertices. Give it to `geometry.fromArrays`.

Every copy must carry the same attributes, and each attribute must hold the same numbers per vertex in every copy. An attribute that any copy lacks is left out of the result. Positions are always carried, and indices are made for a copy that has none.

A copy's normals turn by the inverse transpose of its transform's upper left 3 by 3, as normals turn, so a stretched copy keeps its shading. Its tangents turn by the upper left 3 by 3 itself. A mirrored copy, whose transform has a negative determinant, gets its triangles' winding reversed and its tangents' fourth number negated, so its front faces stay outward and its normal map keeps its sense. Throws a RangeError for arrays that do not fit together.

## `nearestFrame`

Source: [packages/impostors/src/octahedral.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/octahedral.ts).

```ts
function nearestFrame(direction: Direction, directions: readonly Direction[]): number
```

Import from `@null3d/impostors`.

The view of a list of directions that faces the camera most: the one whose direction has the largest dot product with `direction`. Use it when a bake holds views that are not an octahedral grid, such as 12 views a tool picked. It returns -1 for an empty list.

## `octahedralAtlas`

Source: [packages/impostors/src/octahedral.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/octahedral.ts).

```ts
function octahedralAtlas(views: number): OctahedralAtlas
```

Import from `@null3d/impostors`.

The squarest grid of cells that holds at least `views` views, as `{ columns, rows }`. The grid can hold more cells than `views`, and every cell shows a direction. Give the result to a bake, which draws a view in each cell, and to `createImpostors`, which shows them.

## `OctahedralAtlas`

Source: [packages/impostors/src/octahedral.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/octahedral.ts).

Interface `OctahedralAtlas`.

Import from `@null3d/impostors`.

The cells of an impostor atlas: `columns` across and `rows` down, as a sprite atlas.

| Member | Description |
| --- | --- |
| `readonly columns: number` | The frames across the atlas, from 1. |
| `readonly rows: number` | The frames down the atlas, from 1. |

## `octahedralCells`

Source: [packages/impostors/src/octahedral.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/octahedral.ts).

```ts
function octahedralCells(atlas: OctahedralAtlas): number
```

Import from `@null3d/impostors`.

The number of cells of an octahedral atlas: `columns` times `rows`. A bake draws a view in each of them, because each shows a direction.

## `viewRows`

Source: [packages/impostors/src/hand-over.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/hand-over.ts).

```ts
function viewRows({ engine, quality }: ViewRowsContext): number
```

Import from `@null3d/impostors`.

The height of the canvas in the pixels that a hand-over counts. A dense screen shows a plant at the same angle through more pixels, so a hand-over in drawn pixels keeps the mesh there to twice the distance or more. These rows count CSS pixels where the picture has more drawn pixels than that, up to the `cardPixelRatio` quality setting, as the engine counts them when it thins leaf cards. So a card takes over at one size to the eye, from a mesh of one share of its leaves. Give the rows to {@link handOverDistance}, and read them again when the canvas or the quality changes. A page that wants its hand-over in drawn pixels gives its own height.

## `ViewRowsContext`

Source: [packages/impostors/src/hand-over.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/hand-over.ts).

Interface `ViewRowsContext`.

Import from `@null3d/impostors`.

What {@link viewRows} reads: a sketch's context has all of it.

| Member | Description |
| --- | --- |
| `readonly engine: { readonly viewport: Pick<SketchViewport, 'height' \| 'pixelRatio'>; }` | The engine, for the canvas's height and pixel ratio. |
| `readonly quality: { readonly renderScale: number; readonly settings: Pick<QualitySettings, 'cardPixelRatio'>; }` | The quality settings in effect, and the share of the canvas that the scene draws at. |
