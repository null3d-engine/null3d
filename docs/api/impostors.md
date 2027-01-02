---
id: api/impostors
title: Impostors (@null3d/impostors)
summary: "createImpostors: far objects as camera-facing cards that blend the three stored views nearest the camera and light from baked normals; mergeFarGeometry: one mesh per far grid cell."
---

# Impostors

A far object covers few pixels, so its triangles cost work that no one sees. An impostor draws it as one baked card that faces the eye, with the world's up kept upright in its plane.

![A pine wood on rolling hills in the late afternoon sun, seen from over its crowns.](../images/api/impostors/impostors-forest.webp)

The Impostors demo: tree models near and cards far out, and boulders as meshes, merged cells and cards. The hand-overs are made to be invisible.

<details>
<summary>Technical details: Impostors at a glance</summary>

```mermaid
flowchart LR
    views["bakeImpostorAtlas draws<br/>the mesh from each cell's direction"] --> atlas["Two atlases: the octahedral<br/>grid of colors, and the grid<br/>of normals and depths"]
    atlas --> cards["createImpostors:<br/>one instance batch of cards<br/>that face the eye<br/>with the world upright"]
    eye["The frame's camera"] --> blend["The card's material blends<br/>the three nearest views,<br/>turns them by the copy's turn<br/>and lights them"]
    blend --> cards
    copies["Many copies of a mesh,<br/>a far level of detail"] --> merge["mergeFarGeometry:<br/>one mesh per far grid cell"]
```

</details>

A level of detail cuts the triangles but keeps one draw per object. An impostor goes further. A bake draws the object from many directions into atlases ahead of time.

Far away, the object draws as one card that faces the eye. The card blends the three stored views nearest the camera. The light falls on it from the normals the bake stored, so a card follows the scene's sun. Many cards draw in one instance batch.

The [impostors demo](https://github.com/null3d-engine/null3d/tree/main/examples/impostors) draws the far trees of a pine wood as cards from pictures that a build baked. It draws the wood's boulders three ways by distance: as instances near, as one merged mesh for each cell of ground in the middle, and as cards that the page bakes at its start far out.

Press T there to sweep the sun from morning to evening and back, and watch the far cards relight as the models do. Press L to draw the far trees as models instead, and compare. The [Island showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/island) draws its far trees as cards.

<details>
<summary>Technical details: how a card's turn and light follow its mesh</summary>

A card's turn about the world's up turns its views and its light by the same angle, so a turned tree hands over to a card whose crown matches it. The light stays on the tree's side as the camera moves: the card faces the eye, but its stored normal does not turn with the camera.

</details>

`@null3d/impostors` holds the cards and a second tool for far geometry. `mergeFarGeometry` writes many copies of a mesh into the arrays of one mesh. A whole grid cell of a forest or a skyline then draws in one draw.

## Install

The package is an add-on. Install it beside the engine, and import it where a sketch needs it. Its source is [`packages/impostors`](https://github.com/null3d-engine/null3d/tree/main/packages/impostors).

```sh
bun add @null3d/engine @null3d/impostors
```

## Create the cards

`createImpostors` makes one instance batch: one card per position, drawn by the package's material. Each card faces the eye about the object's vertical axis, with the world's up kept upright in its plane. So a card seen from above holds its mesh's size. The material blends the three atlas views nearest the direction from the card toward the eye.

Where the GPU reads a texture in its vertex stage, a card with a bake's `depth` is not a flat plate near the camera. It has nine corners along each side, and each corner moves along its own view ray to the depth that the surface atlas stores there. The picture on the screen stays the same, but neighboring crowns cut each other along their shapes, as their meshes do. A card under 40 pixels tall draws as one flat quad, where such cuts hardly show.

Where `EngineCapabilities.vertexTextures` is false, as on Adreno's WebGPU driver, every card draws as one flat quad from `cards-flat.wgsl`. That driver loses the device compiling a vertex stage that reads a texture, so this path has no relief.

The batch draws as any batch does, on WebGPU and WebGL2.

The card cuts out at its outline, which the surface atlas stores as distances. A far card reads the atlases' mipmaps, down to the level where a view is 32 pixels a side. Smaller levels would thin the crown, so a card less than about 32 pixels tall reads several texels a pixel. With MSAA, the card's material fades that cut with `alphaToCoverage: 'centered'` ([Alpha to coverage](materials.md#alpha-to-coverage)). The fade covers the share of each pixel that the cut keeps, so a card keeps its crown's cover as it shrinks.

The package's [cards.wgsl](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/cards.wgsl) draws them, or [cards-flat.wgsl](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/cards-flat.wgsl) where the GPU cannot read a texture in its vertex stage. [batch.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/batch.ts) makes the batch.

<details>
<summary>Technical details: why the cards draw both faces</summary>

The cards draw both faces, so a card seen from either side draws. A flat card culled from one side would cast no shadow, because the shadow pass draws casters with their front faces culled. 

The near card is a sheet of 128 triangles, with the flat quad of two triangles as its [lower level](../concepts/lod.md#give-a-mesh-its-levels-by-hand). The level's error is a fortieth of the card, so it switches in where that share covers less than the `lodThreshold` setting's pixels. That is under 40 pixels at a threshold of one pixel, and under 80 on Low. The sun's shadow maps draw the flat quad for every card, near ones too, because each sheet lies square to the sun and casts the same shadow. A `lodThreshold` or `lodShadowThreshold` of 0 turns levels off, so those maps then draw the sheet. As with every mesh with levels, a card whose bounds cover less than the threshold draws nothing.

A card with no `depth`, and one with `alphaMode: 'blend'`, is one quad at every distance. A painted picture stores no depth, and a blended card writes none.

</details>

```ts
import { createImpostors, loadImpostorAtlas } from '@null3d/impostors';
import { defineSketch } from '@null3d/engine';

export default defineSketch(async (ctx) => {
  const { scene, assets } = ctx;
  const camera = scene.createPerspectiveCamera({ position: [0, 8, 30], target: [0, 3, 0] });
  scene.setActiveCamera(camera);

  // `bunx @null3d/cli assets impostor models/pine.glb --out public/trees`
  // writes the atlas files ahead of time. `bakeImpostorAtlas` makes them in the sketch.
  const pine = await loadImpostorAtlas(assets, 'trees/pine-impostor.json');
  const positions = new Float32Array(20_000 * 3);
  const turns = new Float32Array(20_000);
  for (let i = 0; i < 20_000; i++) {
    positions.set([(i % 100) * 2 - 100, 0, Math.floor(i / 100) * 2 - 100], i * 3);
    turns[i] = (i % 8) * 0.25;
  }
  const trees = createImpostors(ctx, { ...pine, positions, turn: turns, alphaMode: 'mask' });
});
```

The options give the atlases, the cards and their look:

| Option | What it gives | Default |
| --- | --- | --- |
| `color`, `surface` | The two atlases, with one cell for each view | Required |
| `atlas` | The cells of the atlases, across and down | Required |
| `positions` | Three world numbers for each card | Required |
| `turn` | Each card's turn about the world's up, in radians | 0 |
| `size` | The width and height of each card, in world units | The atlas's cells, one unit each |
| `tint` | A color that multiplies every card's view | None |
| `roughness`, `metalness` | How the cards light, as the standard material's options | The standard material's |
| `leafLight` | The light that the leaves let through, as the bake gives it. Use it with `receiveShadows` | None |
| `alphaMode` | How a card uses its alpha | `mask` |
| `alphaCutoff` | The outline value under which a masked card draws nothing. A lower one widens the card's shape | 0.5 |
| `room` | How many times taller a view's picture is than a card's height | 1 |
| `depth` | The object's depth along a view on a card of `size`, which its stored depth spans | The card's width |
| `offset` | The middle of the object's bounds in its own frame, where every view's picture is centered | Half the card's height, which centers a painted picture |
| `layers` | The layers every card is on, as a 32-bit mask | 1, layer 0 |
| `castShadows` | Whether the cards cast the sun's shadow | false |
| `receiveShadows` | Whether other objects' shadows fall on the cards | false |
| `castsStill` | Whether a card's caster stays still while the sun does | true |

The cards need no per-frame call. The material reads the eye from the frame's camera, so a camera that flies through the forest changes what every card shows with nothing written on the CPU. That is also why the cards take world positions: the engine draws everything relative to the camera, so a forest far from the world's origin keeps the precision of 32-bit floats.

The cards are a static batch. After you change cards' positions, sizes, turns or colors through `trees.batch`, call `trees.markDirty(start, count)` for those cards. The batch uploads them, and the next frame draws them where they now stand. A card's turn is the row's first value, in radians about the world's up.

`trees.setViews(1)` draws each card from its nearest view alone. That reads each atlas once instead of three times, and it hops from view to view as the eye turns. The default, `setViews(3)`, blends the three nearest views. A field of cards far away saves its blend's cost with one view, where a seam between views shows little.

The blend mixes the three views' colors, normals and depths by their weights, and it blends their outlines too. The surface atlas's alpha holds how far each texel lies from its view's outline. The card blends the three distances and cuts once, so its outline is clean and moves from one view's to the next one's as the eye moves. The shadow caster cuts the same blended outline, from three reads, or one with `setViews(1)`.

A tall tree is shorter in a view from above than in a level one. Before the card reads the three views, it stretches each one up or down, so that all three have the height that the tree has from the camera. Their outlines then agree much better, and no dots stand around the top and foot of a cypress. The card finds that height from the bake's `size` and `room`. A picture with no `room` keeps its own height.

A view that is empty at a pixel gives it no color, normal or depth. Only the views that show the tree there take part.

A distance is as fine as the atlas's texels. A twig or a gap thinner than one texel has no distance of its own, so between two views it can fade, or join the leaves beside it. Bake more texels for a plant whose thin parts matter, or keep its mesh for longer. A thin trunk can also look a pixel or two wider on the card, most of all where it meets the crown in a view from above.

A blended outline is also not the true outline of the angle between two views. A wide flat crown shows it most. In a test with a five by five grid, up to 26% of such a crown's cover lay off its mesh's outline at the worst angle. A smooth slim tree stayed within a few percent. The Island's leafy cypress stayed within about 15%.

The light suffers too: between two views, the crown's bright top and its darker side mix near the rim. In that test the light lay 17 to 20 steps of 255 off on average. At a stored view the light is right. Bake more views, or hand over farther away, when a flat crown looks wrong. [Bake several views, not one side](#bake-several-views-not-one-side) gives the cost of each step.

Block compression makes the distances coarser still. On three baked trees at 128 texels a view, UASTC and ETC1S moved some texels across the outline: 2.5% to 9.2% of the texels that the tree covers. Keep the surface atlas as PNG for a plant with thin twigs.

The `depth` option is the object's depth along a view, in world units, on a card of `size`: the distance that the surface atlas's stored depth spans. A card that receives shadows reads that depth to place its shadow lookup at the surface it shows. A card that `trees.batch.scales` makes taller or shorter than `size` scales its depth with its height, so pass the bake's `depth` with the bake's `size`.

A bake's picture is taller than the card by its `room`, and its `offset` places the picture's middle on the middle of the object's bounds. The picture reaches below the card's origin and, seen from above, out along the ground, and a middle off the origin reaches farther still. So each card's culling sphere holds the picture's reach from the origin, for cards of the shape of `size`.

A card's light comes from the scene's lights, as a mesh's does. The surface atlas holds each view's normal, so the sun lights the side of the tree that it would light on the mesh. `roughness` and `metalness` set how the cards light, as the standard material's options do.

Give the cards the bake's `roughness`. Leaves less rough than 1 show part of the sun's light as highlights. A fully matte card misses them, so it is darker in the sun than its mesh.

Give the cards the bake's `leafLight` too. Leaves that let light through glow when the sun stands behind the tree, and a card without it stays dark there. The card uses the same light as a material with [`diffuseTransmission`](material-layers.md#light-through-thin-surfaces). The trunk and the branches let no light through. Set `receiveShadows: true` on these cards, as on the tree. Only the side of the crown toward the sun then passes the sun's light on, and it fades toward the crown's middle. A card that receives no shadows passes the sun's light everywhere, as a tree that receives none, and its whole crown glows. The light from the sky passes everywhere on both.

### Cast and receive shadows

The cards cast a shadow only if you ask. Give the batch `castShadows: true` and a layer that the sun draws. To keep the caster off the camera's layers, make a second batch from the same options and rows on a layer that only the sun draws, and add that layer to the sun's mask. A caster that no camera draws pays nothing on the camera. When you use a second batch, keep the rows of both batches in step: write and mark the other too.

![Crown-shaped shadows on the ground from a batch of cards that only the light draws.](../images/api/impostors/impostor-shadow.webp)

Card shadows from a caster-only batch.

In the shadow pass each card turns toward the sun and cuts the crown's shape from its stored outline. A batch with `receiveShadows: true` takes the shadows of other objects at the surface that the stored depth shows, not at its own plane. It does not take its own cast, so bake the crown's shade into the color with `occlusion`. `castsStill` holds the caster still while the sun stands still, so the far shadow cascades stay cached. Pass `castsStill: false` when the scene turns cards from frame to frame, and their casters draw whenever their maps do.

Cards receive shadow-map shadows only; contact shadows leave them out.

<details>
<summary>Technical details: how cards cast and receive shadows</summary>

A card's caster is one flat sheet through the middle of the picture, square to the sun. Under a high sun the sheet leans, and it would shade the lower half of the crown that the card shows. So the card reads the sun's shadow from in front of its sheet. The lookup moves along the sun's ray, by half the object's `depth` at the most. It stays at the same place in the shadow map, so a wall or a hill between the tree and the sun still shades the card.

An object that stands behind the sheet, such as a post against the back of the crown, casts no sun shadow on the card. Nor does an object just in front of the sheet, in the thin gap that the lookup skips, such as a sign in the middle of the crown. The shadows of point and spot lights read the card's own surface: the moved corners near the camera, and the flat quad far away.

A mesh does take the cast of a flat sheet. Let the sheet stand in only for trees that draw as cards, or the lower half of the mesh darkens.

A card takes the shadow map's shadows alone: the contact shadows' march takes a flat card for a solid wall, as it takes a leaf card.

</details>

## The atlas and its cells

`octahedralAtlas(views)` gives the squarest grid that holds at least `views` views, as `{ columns, rows }`. The cells count from the top left, along each row and then down, as an image's rows do. The rows of the texture run from the bottom up, as `textures.fromData` reads them. The package's [octahedral.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/octahedral.ts) holds these calls.

`frameDirection(frame, atlas)` gives the direction a cell's view is drawn from. `impostorFrame(direction, atlas)` gives the cell a direction shows. A bake walks `frameDirection` over every frame. The cards pick their cells as `impostorFrame` does. The two agree on every cell, because they are inverses.

The views cover the upper half of the sphere, from the horizon to straight up. A far object is seen from about level, from every side, and seldom from below. A camera below the horizon sees the level views.

<details>
<summary>Technical details: how the views cover the sky above the object</summary>

The upper half of the sphere folds onto the square about the vertical axis. Straight up lands on the square's middle and the horizon on its edge. The views stand on the grid's lines, which span the square. So the outer ring of cells looks along the horizon.

A five by five grid holds 16 level views, 18 to 27 degrees apart. It also holds 8 views 45 to 55 degrees up and one from straight above. A grid of one cell holds the view from the front, from +z.

Every view but the one from straight above keeps the world's up upright in its picture, as the card does. The view from straight above has no upright, so the bake lays its picture with the object's +x up. The card turns that picture by the eye's heading before it reads it. So the crown from above lines up with its mesh from every side.

</details>

A bake needs the direction of each cell and one view per cell, looking from that direction at the object. `bakeImpostorAtlas` draws them all on the CPU, so every GPU path gets the same two atlases.

## The surface atlas

The second atlas holds what the card's light needs, in the cells of the first. Red and green are the parts of the point's normal across and up the picture. Blue is the point's depth from the view's front, 0, to its back, 1. Alpha is its distance from the view's outline. One half lies on the outline, and 0 lies up to an eighth of the view's side outside the object. The bake brings that end closer for a crown of loose leaves. Inside, 1 lies as deep, or along the middle of a thinner part. A trunk a few texels wide then stays whole between two views.

The normal's third part, toward the viewer, lies in the color atlas's alpha. Each part runs from -1 at 0 to 1 at 255. The card turns the normal into the object's frame, and then by the copy's own turn, so a turned copy lights correctly.

A texel that covers leaves of many directions holds their mean normal, which is shorter the more they differ. The atlases' mipmaps shorten it further. Leaves that face apart take less of the sun together than one flat surface does. So the card dims the sun by that length. The package's [surface.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/surface.ts) writes it.

`encodeImpostorSurface(normal, depth, outline, out)` writes the four bytes of the surface atlas. For atlases that you make yourself, give it a normal of length 1, and store `Math.round((normal[2] * 0.5 + 0.5) * 255)` in the color atlas's alpha. For a picture that you paint, 1 inside and 0 outside is enough when every view shows the same shape. Views of different shapes need the distances, or the card jumps between them. `bakeImpostorAtlas` calls it for each texel of each cell. The card reads the depth to place its shadow lookup at the surface it shows.

The bake also returns `depth`, the distance that the stored depth spans in every view. It is the width of the sphere about the view's middle that holds the object. The card's own plane lies halfway through it.

It returns `roughness` too, the parts' weighted roughness. Pass it to `createImpostors` as `roughness`.

For parts with a `diffuseTransmission`, it returns `leafLight`: the share, the color, and a `mask` of three numbers that tells a leaf from wood by its color. The atlases have no free channel, so the card works the mask out for each point from the color that it reads anyway. The mask is as good as the difference between the two colors. Where wood has the color of the leaves, it lets light through too.

The demo's bake in [`examples/impostors/forest.ts`](https://github.com/null3d-engine/null3d/blob/main/examples/impostors/forest.ts) shows the whole loop.

## Bake the atlases

`bakeImpostorAtlas(options)` draws a mesh from every cell's direction into the color and surface atlases. It takes the grid, the texels on each side of a cell, the parts that make the object, and the object's bounds in its own frame. A part gives its positions, normals, texture coordinates and indices, and its color: either vertex colors or a color map, with an optional coverage map. A part that draws leaves names the leaf atlas's cell and draws both sides.

A part also gives its material's `roughness`, 1 by default. The bake weights each part's roughness by the share of the views that it covers.

A part of leaves gives its material's `diffuseTransmission` and `diffuseTransmissionColor`, so the card lets the same light through. The default lets none through.

```ts
import { bakeImpostorAtlas, octahedralAtlas } from '@null3d/impostors';

const bake = bakeImpostorAtlas({
  atlas: octahedralAtlas(25),
  texels: 64,
  parts: [{ positions, normals, uvs, indices, color: { width, height, data } }],
  min: [-1.2, 0, -1.1],
  max: [1.1, 7.4, 1.3],
});
const color = textures.fromData({ ...bake.color, colorSpace: 'srgb', mipmaps: true });
const surface = textures.fromData({ ...bake.surface, colorSpace: 'linear', mipmaps: true });
```

Give both atlases mipmaps, as here. Without them, a far card reads single texels, and leaves that catch a low sun sparkle.

The bake is arithmetic over the arrays. It gives the same pixels on every device, and it needs no GPU pass, so a scene's fog and lights never color the picture. The package's [bake.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/bake.ts) holds the bake.

The bake returns the card's `size`. Its width holds the object's widest horizontal reach from the bounds' middle, either way. Its height is that of the object's top above its origin.

It returns the middle of the bounds as `offset`, which every view is centered on. Pass it to `createImpostors` as `offset`: the card turns it by its own turn and scales it with its own scale, so the picture stands over the crown that it replaces, also when the crown leans off its trunk or reaches below the origin.

`samples` draws each texel from a finer grid of samples, from 1, the default, to 8 on each side. A leaf or a twig thinner than a texel then keeps its share of the picture, where at one sample it would fill the texel or miss it. A texel takes the mean color, normal and depth of the samples that the object covers, and the share of its samples that the object covers as its coverage.

The bake then makes each texel whole or empty. A texel stays covered when its coverage passes a threshold, which an even pattern spreads over the view. So each part of the view keeps the object's cover there, at any sample count. A sparse rim stays a scatter of texels as wide as the object, and a dense core keeps its gaps.

The bake then stores each texel's distance from the outline of that picture. An empty texel within an eighth of the view's side takes the color, normal and depth of the nearest covered one, since the card's outline can pass there between two views.

A leaf that only one of three views shows can still pass the blended cut, so a crown of loose leaves would draw too full between its views. The card's soft edge adds a little more. The bake works out that cover from its own views, at about the size where a card takes over. Then it lets the distances outside the outlines fall off faster, until the cover agrees with the object's own.

A solid object keeps most of the wide fall-off. In a browser test, a crown of loose leaves stays within 10% of its mesh's cover from 2 to 25 degrees up. The card reads nothing more for it, and the bake does it for every atlas with at least two rows and two columns.

`keep` thins a part's leaf cards before the bake, from the share of the cards to keep, past 0 and up to 1. A part with `records` draws only the cards that the share keeps: the cards under the share grow about the anchors that the records hold, and the next ones shrink away over the band past it, exactly as the engine thins a leaf-card mesh. Pass the share that the mesh keeps where it hands over to the card, so the picture shows the crown that the hand-over replaces. A part without records draws whole, and the default is 1.

`mip` reads a part's maps at a smaller texture level, from 0 up, the default. The bake filters the color map in linear light and the coverage map in its own values, as the GPU filters the mesh's mipmapped maps. Bake at the level that the mesh's maps reach where it hands over, so the card loses the thin leaves and the color detail that the small mesh has lost. Each level of the coverage map is scaled so that its cut keeps the share that the full map's cut keeps, counted over the whole map. The asset tool scales [a cut-out map's mip levels](../guides/assets-pipeline.md#cut-out-maps) in the same way, so the card and the mesh lose no leaves. A plain average of the leaves and the gaps around them would fall under the cutoff. The map stops at the last level that can still hold half of that share.

`occlusion` bakes the crown's own shelter into the color, from 0, the default, to 1. A flat card has no inner crown shading, so its middle reads as light as its rim. The bake casts a fixed spread of rays over the hemisphere above each covered texel's surface, and darkens the texel by the share that the object's own parts block. A cut-out leaf lets a ray through its clear texels, as the mesh's leaves pass the light. `occlusionReach` sets how far a ray reaches, as a share of the radius of the sphere that holds the object; the default is 0.5. Pass about 0.7 for a far crown, and check the card beside its mesh as [Make a card read as its mesh](#make-a-card-read-as-its-mesh) says.

Bake a crown of fine leaves from its full mesh at the hand-over's share and texture level, with `samples: 4`, rather than from a lower level with fewer, larger leaves. The card then shows the crown that it replaces, with the same outline and the same share of sky through it.

A card at scale 1 stands where its mesh stands: on the object's origin, turned about its vertical axis. Each view is centered on the middle of the object's bounds, which the card places by its `offset`. So the card's picture lies where the mesh draws from every side, also for a crown that leans off its trunk or a root below the origin.

Each view's picture is taller than the card, so that the object fits from every angle, from the side through to straight above. The picture's height is the diameter of the sphere about the view's middle that holds the object's bounds. A part below the origin, such as a sunk root, lies inside that sphere, so it stays in the picture.

The bake's `room` is the factor between the two: the picture's height divided by the card's height. Pass it to `createImpostors` as `room`. A picture that you paint to fit its card takes the default, 1.

## Load a baked atlas

A bake in the sketch costs time at each start. `bunx @null3d/cli assets impostor` runs the same bake ahead of time, on a glTF model. It writes a JSON file and the two atlases as PNG images ([the `null3d` command](../cli/null3d.md#assets)). `loadImpostorAtlas(assets, url)` loads the three files, through the package's [load.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/load.ts) and [atlas-file.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/atlas-file.ts). It returns the two textures, the grid, and the card's `size`, `room`, `depth`, `offset` and `roughness`. For a model whose leaves let light through, it also returns `leafLight`. These are the fields that `createImpostors` takes from a bake:

```sh
bunx @null3d/cli assets impostor models/pine.glb --out public/trees
```

```ts
import { loadImpostorAtlas } from '@null3d/impostors';

const pine = await loadImpostorAtlas(assets, 'trees/pine-impostor.json');
```

The images load from the JSON file's folder, with their mipmaps. The color atlas loads in sRGB, and the surface atlas loads linear. The files hold the same texels as a bake in the sketch, for the same model, grid and texels. The loader throws when the JSON file is not an impostor atlas file. It also throws for a version of the format that the package does not read. Bake the model again with the command of the same version. If your own JSON file describes the atlases, store the `version` of the bake's file in it, and pass that number to `checkImpostorVersion` before you load the images.

The command reads the model's base color factors and textures, alpha modes and cutoffs, and double-sided flags. It also reads the share and the color of `KHR_materials_diffuse_transmission`, without its textures. A base color texture must be a PNG or JPEG image, so bake the source model, not the one that `assets optimize` wrote with KTX2 textures. A part that needs more, such as a leaf atlas's cells, bakes in the sketch with `bakeImpostorAtlas`.

The bake stores each point's normal in the frame of its picture. At draw time the card turns that normal into the object's frame and by the copy's turn, and lights it, so a turned copy lights as its turned mesh does. The bake reads the mesh's own normals, and makes them where the part gives none. On the back face of a part that draws both sides, it turns the normal toward the eye, as the engine's materials do.

## Make a card read as its mesh

A card that draws a different picture from its mesh reads as another species at the hand-over. The difference shows most in how the crown lights, not in its outline. A card baked as one side view, with one normal over each face, lights brighter and flatter than its mesh, because it lights as no surface of the tree does. The check below tells you how to measure a card.

The bake decides the result:

- Bake the mesh that the card replaces. Use the full level when the card stands for it, or the
  coarsest level that draws before it, at the size that the card draws.
- Bake the color unlit, in sRGB, and with no sun. The engine lights the card, so a baked sun doubles
  the light and fixes it to one hour.
- Store a normal for every texel, in the frame of its picture, in the surface atlas. Without it a card
  catches the sun everywhere. It reads flat and bright, and its trunk lights like a crown.
- Bake the crown's own shelter into the color with `occlusion`. A flat card otherwise lights its
  middle as brightly as its rim, where the mesh's crown shades its inside.
- Give the leaves' part the `diffuseTransmission` that its mesh draws with, and pass the bake's
  `leafLight` to the cards, with `receiveShadows: true`. Without the light, a card seen against the
  sun is darker than its mesh.
- Set `occlusion` for each kind of tree.
  [Find the occlusion for a new tree](#find-the-occlusion-for-a-new-tree) gives the steps.
- Store enough views that no direction lies far from one, and choose the texels in a cell against
  the card's apparent size. [Bake several views, not one side](#bake-several-views-not-one-side)
  gives the numbers.
- Take the bake's `size`, and stand each card where its mesh stands. A card at scale 1 stands on the
  object's origin and turns about its vertical axis, as the mesh does.
- Bake the views with `bakeImpostorAtlas` unless the card never covers more than a few tens of
  pixels. A hand-painted side view shows the same picture from every side, and a hand-painted top
  picture on a horizontal plane reads as a flat plate at a shallow sight. A card at 140 to 215
  pixels needs the engine's bake.
- Check a card beside its mesh before accepting it. Draw both at one pose under one light, and crop
  each to the same size. Compare the mean color per channel within 10 per cent. Compare the
  silhouette's area within 10 per cent, and the crown's shading spread within 25 per cent. A card
  outside those limits reads as another tree at the distance where it appears.

### Find the occlusion for a new tree

Each kind of crown needs its own `occlusion`. Measure it against the tree's mesh in your scene's own light. Fit it again for a scene with another sky, since the share of the light that the sky gives sets how much of the shade shows. The [bake command](../cli/null3d.md#assets) takes it as an option, and `bakeImpostorAtlas` takes it as `occlusion`:

```sh
bunx @null3d/cli assets impostor models/pine.glb --out public/trees \
  --views 25 --texels 128 --samples 4 --keep 0.3 --mip 3 \
  --occlusion 0.7
```

First choose what the card shows, because the occlusion holds only for the bake settings that you measured it with. After a change of the views, the texels, `--samples`, `--keep`, `--mip` or the model, measure again.

- `--samples 4` keeps thin leaves at their share of the picture.
- `--keep` is the share of its leaf cards that the mesh still draws where the card takes over. [Leaf cards](../concepts/lod.md#leaf-cards) gives the rule that sets it. The share holds on every screen where the hand-over takes its rows from `viewRows`. Leave it out for a mesh that does not thin its leaves.
- `--mip` is the texture level that the leaves reach there. Each level halves the texture. Take the level at which one texel covers about one pixel.

Then fit the light:

1. Bake the card with an occlusion of 0.7, as above.
2. Draw the mesh and the card at the size where the card takes over. Turn on the shadows, and turn off the fog, the bloom, the automatic exposure and the tone mapping. Keep every pixel below white, and put a black background behind them.
3. Take pictures of each at a high sun and at a low sun. For each sun, turn the camera around the plant and take about nine angles.
4. Turn the pixels into linear light and add up the light of the plant alone. Then divide the card's light by the mesh's, and take the mean over the angles.
5. Raise the occlusion when the card is too bright, and lower it when the card is too dark. Bake again and measure again.

Aim for a mean within 15% at each sun. The light of a card changes evenly with the occlusion, so two bakes, at 0 and at 1, give the value between them. A single angle with the sun ahead of the camera can lie further off, because a few lit leaves on a dark crown give most of the light there. A crown can also show pale patches low down with the sun ahead, where the card has no leaves to shade it. Judge by the pictures at the end.

A loose, deep crown can stay too bright at an occlusion of 1, because its leaves also shade each other from the sun. Bake such a tree in a sketch, and lower the `tint` and the `diffuseTransmission` of its leaves' part by one factor.

For a plant much smaller than 80 pixels, compare the card with the mesh at the same distance through a longer lens. A small mesh loses thin parts between its pixels.

## Bake several views, not one side

A card's picture is what the player sees of the object, so it should hold as many views as the
card's apparent size needs. Two numbers decide the picture:

- **Views.** On four by four, a direction lies at most 39 degrees from its nearest view. Five by
  five holds it to 33.5 degrees, and ten by ten to 15. More views smooth the blend as the eye turns.
  A far crown wants about five by five, and a card the size of a landmark wants ten by ten.
  A tree with a bare trunk under a flat crown takes seven by seven, or 49 views, and so does any thin
  trunk under a wide or loose crown. On five by five the trunk draws too wide under the crown, and
  can end above the ground. The trunk of a test tree with a flat crown ends 8% of the tree's height
  too high on five by five, and within 3% on seven by seven.
- **Texels.** A cell's texels should cover the card's pixels about one for one. A card 80 pixels
  across wants 32 to 64 texels a cell, and one 215 pixels across wants about 128 to 256. The atlas
  grows with the square of the texels, and each object takes two atlases.

More views cost memory and download, and no time in the frame: the card reads three views from any grid. This is one plant at 128 texels a cell, both atlases with their mipmaps. The download is the two PNG files of the Island's stone pine, the smallest, and cypress, the largest:

| Views | GPU memory | Download |
|---|---|---|
| 25, five by five | 4.2 MB | 0.30 to 0.67 MB |
| 49, seven by seven | 8.2 MB | 0.58 to 1.29 MB |

An atlas holds at most 4,096 texels a side: the grid's columns (or rows) times the texels. A larger bake throws a `RangeError`. The package's calls throw a `RangeError` for input out of range, with no engine error code.

<details>
<summary>Technical details: the Island's card budget</summary>

The Island's five plants bake their full meshes at 128 texels a cell and four samples a side. The stone pine and the olive take seven by seven views, because their trunks are thin and their leaves loose. The other three take five by five. That is about 28.8 MB of texture for all five.

</details>

```ts
import { bakeImpostorAtlas, octahedralAtlas } from '@null3d/impostors';

const bake = bakeImpostorAtlas({
  atlas: octahedralAtlas(25), // five by five views, 16 of them level
  texels: 128, // a card up to about 215 pixels across
  parts: [
    {
      positions,
      normals,
      uvs,
      indices,
      colors, // the vertex colors that the mesh's material multiplies in
      color: leafMap, // the base color picture, sRGB
      coverage: leafAlpha, // the same picture's alpha, linear, in blue
      alphaCutoff: 0.5,
      doubleSided: true,
      roughness: 0.7, // the material's roughness, which the cards then light with
      diffuseTransmission: 0.1, // the light that passes through the leaves, as their material's
      diffuseTransmissionColor: [0.7, 1, 0.3],
    },
  ],
  min,
  max,
});
const color = textures.fromData({ ...bake.color, colorSpace: 'srgb', wrap: 'clamp', mipmaps: true });
const surface = textures.fromData({ ...bake.surface, colorSpace: 'linear', wrap: 'clamp', mipmaps: true });
// Pass the bake's own figures to createImpostors, with the sketch's context: atlas: bake.atlas,
// size: bake.size, room: bake.room, depth: bake.depth, offset: bake.offset, roughness:
// bake.roughness and leafLight: bake.leafLight.
```

## Hand the near meshes over to the cards

`handOverToCards(meshes, cards, switchDistance, start)` sets the distance bands of a batch of near meshes and the batch of their cards. Call it once at setup, after you write the cards' sizes. `handOverDistance({ height, pixels, fov, renderHeight })` gives the distance at which an object of `height` meters covers `pixels` pixels of a view: hand over there, so the swap happens at one screen size whatever the object. A tree keeps its mesh while it stands taller than that.

Give `renderHeight` the rows from `viewRows(ctx)`. They count CSS pixels where the screen has more pixels than that, up to the `cardPixelRatio` [quality setting](../concepts/quality-presets.md). On Medium and High, a dense screen then swaps at the size to the eye of a plain one, and draws its many small far triangles no farther out. Low and Ultra set `cardPixelRatio` to 1, so a dense screen swaps there in drawn pixels. A card that stands taller in drawn pixels than its atlas cell has texels looks softer than its mesh. The engine thins [leaf cards](../concepts/lod.md#leaf-cards) by the same count, so the mesh holds the same share of its leaves at the swap on every screen. For a swap in drawn pixels, give `renderHeight` your own number. The package's [hand-over.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/hand-over.ts) holds it.

The Island showcase hands every plant over this way: each plant stands 40 pixels tall at its swap, following its own height and the rows of the view. One card per species is baked at that size, so the card carries the crown that the mesh shows there on any screen and at any quality preset.

![Three pines in the hand-over band with full crowns.](../images/api/impostors/impostor-handover.webp)

Each pine draws as its mesh and its card at once, and no sky shows through the crowns.

```ts
import { handOverToCards } from '@null3d/impostors';

// The cards from the example above, and the same trees as meshes: same order, places and turns.
const meshes = scene.createInstances(treeMesh, 20_000, { material: bark });
meshes.positions.set(positions);
meshes.markDirty();
handOverToCards(meshes, trees.batch, 300);
```

The meshes draw from `start`, 0 by default, up to the switch. A coarser level's batch passes the start of its own band. The cards start a little before the switch, so the two overlap.

<details>
<summary>Technical details: how the two dither bands avoid gaps</summary>

The engine dithers the last `EDGE_BAND` share of that range out, 8 per cent of it. The cards start earlier, by as much as the largest card's size and both edges need. Their own dithered edge then ends before the mesh's edge begins to thin.

The mesh and the card are different sources, so their dither phases differ. If both edges fell on the same distances, some pixels would drop out of both, and the sky would show through the crown. With the bands apart, each pixel that a mesh's dither drops shows its card. A tree moves from its mesh to its card with one dither.

</details>

To draw every tree as its mesh again, call `trees.batch.setActiveCount(0)` and `meshes.setDrawRange(0, Infinity)`. `Infinity` as the far edge means no far edge. The demo's L key does this.

## Merged far geometry

`mergeFarGeometry(parts)` writes copies of a mesh's arrays into the arrays of one mesh, each copy moved by its own transform. It returns `MeshArrays` for `geometry.fromArrays`. The package's [merge.ts](https://github.com/null3d-engine/null3d/blob/main/packages/impostors/src/merge.ts) holds it.

- Positions and indices are always kept. Attach normals, texture coordinates, colors and tangents when every copy has them.
- A copy's normals turn by the inverse transpose of its transform, so a stretched copy keeps its shading.
- Its tangents turn with it, so its normal map lights from the right side.
- A mirrored copy, such as one scaled by -1 along an axis, gets its triangles' winding reversed and its tangents' sign flipped. So its front faces stay outward.

```ts
import { farCellGroups, mergeFarGeometry } from '@null3d/impostors';

// The arrays that made each mesh's far level, and where each copy sits.
const centers = trees.map((tree) => tree.position);
for (const group of farCellGroups(centers, 64)) {
  const merged = mergeFarGeometry(group.map((i) => ({
    arrays: treeFarArrays,
    transform: place(trees[i]),
  })));
  scene.createMesh({ mesh: geometry.fromArrays(merged), material });
}
```

`farCellGroups(centers, cellSize)` groups copies by the cell of the grid their centers fall in, so each group becomes one mesh. The detailed levels stay for what is near, and the merged far meshes draw as single objects.

The merged arrays carry `levels: 'pieces'`, because a cell already draws each copy's coarsest level. So the engine plans no levels of its own for a cell's mesh. A cell of 32,768 triangles or more still sorts its triangles into pieces by space at its first draw, so the view leaves out the parts of the cell that lie outside it. Give the cell `{ ...merged, levels: true }` to plan levels for it anyway, or `levels: false` for neither.

## Costs and limits

- A far card is one quad. Where the GPU reads textures in its vertex stage, a card of 40 pixels or more is a sheet of 128 triangles whose 81 corners read the surface atlas three times each. Its material blends the three nearest views at each pixel, or one with `setViews(1)`.
- A static batch needs no per-frame call. The material reads the eye from the frame's camera, so a camera that moves changes every card's picture with nothing written on the CPU.
- A caster-only batch draws only in the light's pass, so it pays nothing in the camera's view.
- Each object takes two atlases of `columns × texels` by `rows × texels` pixels, at four bytes a texel, and a third more for their mipmaps. The atlases grow with the square of the texels. The bake of an Island plant's full mesh at the Island's grid, at four samples a side, takes about one to three and a half seconds. Of that, matching the card's cover takes about 0.02 seconds for 25 views at 128 texels, and 0.05 for 49. It grows with the number of views: about 0.11 seconds for 100 views at 128 texels, and 0.27 for 256 at 64. These are the times of a repeated bake. A page's first bake takes longer, because the browser has not optimized the code yet: about 0.07 seconds for 25 views and 0.14 for 49. A page that bakes while it loads can notice the larger grids, so bake those ahead of time.
- A card that stands far away needs fewer texels and fewer views. Lower both for a phone's memory and its bake time.

<details>
<summary>Technical details: what a field of cards costs a frame</summary>

The engine's impostor cost check times a field of 152 cards at 1,600 by 900 pixels on a MacBook Pro, at the High preset. It costs 1.02 ms a frame on WebGPU and its compatibility mode, and 1.34 ms on WebGL2.

</details>

## Related pages

- [Levels of detail](../concepts/lod.md): the pieces and levels that a card stands in for.
- [Geometry](geometry.md): `mergeFarGeometry` and `geometry.fromArrays`.
- [Instances and batching](../concepts/instances.md): the batch that draws the cards.
- [The `null3d` command](../cli/null3d.md#assets): the `assets impostor` bake.
- [The impostors demo](https://github.com/null3d-engine/null3d/tree/main/examples/impostors): a pine wood whose far trees and boulders are cards.

## API reference

[The API reference](reference/impostors.md) lists every export of this page with its type and description. The package's doc comments make it.
