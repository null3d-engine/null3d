---
id: concepts/lod
title: Levels of detail
summary: "LOD groups; levels that meshes made in code plan on the job workers; generated LODs; cluster patches; staged downloads; per-instance selection; small-object hiding."
---

# Levels of detail

An object far from the camera covers few pixels. Its full mesh then costs vertex work that no one sees. A level of detail is a simpler copy of the mesh with fewer triangles. The copy differs from the full mesh by a small distance, its error.

<details>
<summary>Technical details: Levels of detail at a glance</summary>

```mermaid
flowchart LR
    base["Base mesh<br/>2,000 triangles"] --> l1["Level 1<br/>error e1"]
    l1 --> l2["Level 2<br/>error e2"]
    l2 --> l3["Level 3<br/>error e3"]
    pick["Each frame, each object<br/>and each instance row"] --> rule{"its switch distance<br/>under the distance<br/>from the camera?"}
    rule -->|"coarsest level<br/>that passes"| draw["Draws that level"]
    rule -->|"the bound covers<br/>under a pixel,<br/>or lies outside its band"| hide["Draws nothing"]
```

</details>

Where that distance covers less than about a pixel on the screen, the copy looks the same as the full mesh.

A mesh with levels draws one of them per frame in every object and every instance row that uses it. The engine picks the level on the GPU on WebGPU, and on its job workers on WebGL2. Both use the same rule, so a level switches in at the same distance on every GPU path.

![A dense mixed forest at golden hour, under a cloudy sky.](../images/concepts/lod/forest.webp)

The levels of detail demo. [See the levels](#see-the-levels) shows how to view the level that the engine picks.

## How the engine picks a level

A level given by its error switches in where that error covers fewer pixels than the `lodThreshold` quality setting:

```text
pixels = error × scale × render height / (2 × distance × tan(field of view / 2))
```

The engine folds the render height, the field of view and the threshold into one number per view, the factor. A level switches in where error × scale × factor / distance falls under 1. The threshold is 1 pixel from Medium up, and 2 on Low. The render height includes the render scale.

So on a taller screen, or at a higher render scale, such a level switches in farther away.

When the frame-budget governor lowers the render scale, coarser levels draw. When frames still take too long, the governor doubles this threshold and the shadow maps' threshold together, twice at most. `quality.set({ governorLevels: false })` keeps it from doing so ([The frame-budget governor](quality-presets.md#the-frame-budget-governor)).

<details>
<summary>Technical details: the factor and the distance</summary>

The factor is the render height in pixels times the projection's `P[1][1]`, over twice the threshold in pixels. `P[1][1]` is 1 / tan(field of view / 2), so this form equals the formula above.

For a level given by its error, the distance runs from the camera to the center of the object's bounding sphere, less half the sphere's radius. It is capped at twice the distance to the sphere's nearest point. A level's error is its largest anywhere on the mesh. A large object therefore switches at a point between its near side and its middle. It does not turn coarse too early, and its far side does not keep detail that only its near side shows.

The cap keeps a camera standing on a large mesh measuring the surface below it. Half the radius of a ground two kilometers across would be hundreds of meters. The near side then shows an error of up to two pixels rather than one.

The rule is in [level-rule.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/level-rule.ts) and [levels.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/levels.rs).

</details>

A level given by its distance switches where the camera is that far from the object's nearest point. The camera's field of view, the screen height and the render scale do not move it. A level given by its coverage switches where the object's bounds cover that share of the render's height. A taller screen does not move that switch either.

An orthographic camera's pixels do not shrink with distance. So its levels given by an error follow the object's scale and the camera's zoom alone. A level given by a distance, and a distance band, measure the camera's distance to the object's nearest point in every view, so an orthographic camera still switches and hides them by that distance.

A level given by its distance or its coverage measures to the nearest point of the bounding sphere, as its author set it. Turning the camera never changes a level. A camera inside the bounds, or near its middle, measures almost no distance, so the object keeps its full detail. A view with a camera of its own, such as a render pass, picks with that camera.

Mirrors and the outline effect pick as the main camera does.

The same threshold hides an object of a mesh with levels that has nothing left to show. A bound that covers fewer pixels than the threshold draws nothing, and the mesh's last level holds no geometry. [Small objects](#small-objects) gives the distance and the fade.

Levels add no second copy of each object's data. Each view keeps about the room of one copy for each object and instance row that draws, whatever the number of levels and fading bands. A forest of 40,000 copies with four levels takes about 2.6 MB in a view.

## Levels of meshes made in code

A mesh made in code plans its levels the first time the scene draws it. It plans when it holds 4,096 triangles or more, or when it holds at least 256 triangles and its copies hold 65,536 triangles together.

A copy counts however the page made it: `scene.createMesh`, `scene.clone`, `scene.instantiate` or an instance batch. This holds whether `geometry.fromArrays` or a generator made it. A page's meshes and an add-on's plan alike. A mesh that no object draws plans nothing, and the plan sees the material that draws the mesh first.

The plan runs on the job workers, never in a frame, and the mesh draws its full shape until the levels arrive. It runs the same planner as the asset tool's `--lod`, with the same build of meshoptimizer's simplifier. So the same mesh gets the same levels in code as in a file. The copies that already draw the mesh then pick their levels, as the streamed levels of a file refine in place.

The planner is in [mesh-levels.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/mesh-levels.ts), and its task is in [levels-task.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/levels-task.ts).

```ts
const rock = geometry.fromArrays(rockArrays(20_000));
scene.createInstances(rock, 5_000, { material: stone }); // the first draw plans the levels
await rock.buildLevels(); // resolves with the levels once they are in
```

Each level about halves the triangles of the level above, down to a few dozen. It keeps its measured error, so it switches in at once where the error covers less than the `lodThreshold` setting's pixels. The threshold is live. The [frame-budget governor](quality-presets.md#the-frame-budget-governor), which lowers quality when frames run late, can raise it to 4 or 8 pixels, where such a switch shows.

A measured level then fades, as [Fading between levels](#fading-between-levels) describes.

The levels name the mesh's own vertices, so they cost indices alone. The mesh keeps its vertex and triangle order, so raycasts and `updateVertices` see the mesh as it was made. The [geometry page](../api/geometry.md#levels-of-detail) gives the `levels` option, which turns the plan off or on. It also names the meshes that plan none.

These are meshes that pose or move, meshes that a shader shapes, meshes whose vertices change, and meshes whose levels you set by hand.

A mesh of separate quads plans as any other mesh unless it asks for cards with `levels: { cards: true }`. The walls of a building kit are separate quads too, and thinning them as cards would cut holes in them. Without cards, a level drops only whole small pieces, such as a shutter's slats, where they cover under a pixel.

A mesh made in code with cards thins them: each level keeps every second card and grows it. Name the material that draws the cards, and the levels get group cards instead, as [Leaf cards made in code](#leaf-cards-made-in-code) describes.

## Give a mesh its levels by hand

`mesh.setLevels` takes up to 15 lower levels, from the most detailed down. Each level is another mesh with the base mesh's vertex attributes. Each gives the distance at which it switches in, in one of three ways:

- `error`: the largest distance between its surface and the base mesh's, in the units of the base mesh's positions. An object's scale multiplies it, so a switch moves with the object's size.
- `distance`: a distance in meters for an object of scale 1. It holds on every screen height and at every render scale.
- `coverage`: the share of the render's height that the object's bounds cover, from 0 to 1. It holds on every screen height too.

The [levels of detail demo](https://github.com/null3d-engine/null3d/tree/main/examples/forest) gives four kinds of tree made in code four levels each, with their errors, over 56,000 trees. On Low, the nearest 8,000 draw in full and the rest as cut-out cards. Press B to turn the hero fir's bias on and off, and L to turn levels off.

```ts
const tree = geometry.fromArrays(treeArrays(64));
tree.setLevels([
	{ mesh: geometry.fromArrays(treeArrays(24)), distance: 60 },
	{ mesh: geometry.fromArrays(treeArrays(8)), distance: 140 },
]);
// Every object and instance batch that draws the tree picks its level.
scene.createInstances(tree, 20_000, { material: bark });
```

The switch distances grow from level to level, whatever their measures. The `fov` option of `setLevels` checks that order when the mesh takes the levels. Each frame compares a level's error or coverage with the field of view of the view that draws it, so `fov` moves no switch. Levels set by hand win over planned ones: `setLevels` ends a plan that runs, and the planned levels go.

The asset tool works out each level's error for you, as the next section shows.

## A material per level

A level may name a material of its own, so a far level shades more cheaply. It can leave out the normal map, or use an opaque mask in place of an alpha-tested one:

```ts
const bark = materials.standard({ map: barkMap, normalMap: barkNormal });
scene.createMesh({ mesh: tree, material: bark });
const barkFar = materials.standard({ map: barkMap, roughness: 0.85 }); // no normal map
tree.setLevels([
	{ mesh: coarse, error: 0.02, material: barkFar },
	{ mesh: coarsest, error: 0.1, material: barkFar },
]);
```

A level without a material draws with the material of the level before it. The base level draws with the object's or the instance batch's material. A glTF file gives a level its own material when the level node's primitive names another material than the node's primitive. Each material draws in its own buckets, so the far levels' pipelines leave out what their materials do not use.

## Levels from the asset tool

`bunx @null3d/cli assets optimize --lod` adds levels to each mesh of 64 triangles or more, as [the asset pipeline](../guides/assets-pipeline.md#levels-of-detail) explains:

```sh
bunx @null3d/cli assets optimize models/ public/models/ --lod
```

The tool can also write each level as a separate download, so a model's coarse shape shows at once and finer detail arrives while the page draws it:

```sh
bunx @null3d/cli assets optimize models/ public/models/ --lod --stages
```

The model file then holds the full vertices and the coarsest level, and each finer level downloads from a file of its own. The engine draws each level as it arrives, and the copies that already draw the model refine in place. A level that the camera never draws costs no download, and a level that the camera starts to draw arrives. The loader looks again about every second and a half.

`assets.loadGltf` takes `maxLevels` to stop after that many levels, counting the file's own: a page whose objects never come close enough to show the finest level sets 1, and downloads less. [The asset pipeline](../guides/assets-pipeline.md#levels-as-separate-downloads) has the detail.

<details>
<summary>Technical details: when a staged level downloads</summary>

The loader holds back a level that the camera never shows. It fetches the stage after the file's own level at once. Then it keeps each finer stage until a view has drawn the level that the mesh has now. It waits about two seconds of drawn frames for that pick. A level that never draws cannot lead to a finer one. So the loader sets that stage and the finer ones aside, and their files do not download.

The engine decides from the levels that it picked, never from the device's name. The switch follows the camera, the render scale and the `lodThreshold` setting. What the loader set aside is not lost.

A camera that comes close enough to draw a level that the loader set aside brings the stage and the finer ones.

</details>

<details>
<summary>Technical details: how a file stores its levels</summary>

Each level has about half the triangles of the level above, down to a few dozen triangles. A mesh of a million triangles takes 15 levels to get there. Each level shares the mesh's vertices. The loader stores each level over the base mesh's own vertices, so the level costs the GPU its indices alone.

The tool orders the vertices coarsest level first, so a coarse level reads a stretch at the start of the vertex buffer.

Some levels keep a copy of their vertices instead. A level of cards brings positions of its own, and a level of group cards brings all its vertex streams. A level whose base mesh the engine had to split into parts cannot share them either.

Each level stores its error in the units of the mesh's own positions. The tool stores the levels with the `MSFT_lod` glTF extension.

Each node with levels keeps its errors in its extras, as `NULL3D_lod_error`. It also writes the screen coverage that each error implies, in `MSFT_screencoverage`, for a screen 1,080 pixels high.

The loader reads the coverage that comes beside an error to tell a measured error from a hand-set one. It reads the coverage alone as the measure for a file that holds no errors. `assets.loadGltf` gives each mesh its levels. So a model's copies and its instance batches pick their levels with no code.

Other glTF loaders draw the full mesh.

</details>

A measured error changes the picture by less than a pixel at a small threshold, so such a level switches at once there. The loader reads an error as measured only where the file also gives the coverage that the tool writes beside it. A file that gives errors alone holds switch distances that its author set by hand. Those levels fade, as levels given by a distance or a coverage do.

A file may bring its own levels, such as levels made in Blender, with errors in the units of the mesh's positions. `assets optimize` keeps them. It stores each level's positions in its base mesh's integer steps, and converts their errors to those steps.

## Leaf cards

A tree's crown is often a list of leaf cards. Each card is a separate quad that shows a leaf or a spray of leaves, cut out along the picture. A level with fewer cards must grow each one to keep the crown's cover, and a grown card shows larger leaves. The crown would then change its look at each level.

So `--lod` draws the levels of such a list as group cards. It does so when the list's material cuts out (`alphaMode` `MASK`) along a PNG or JPEG base color texture. Each level splits the cards into even patches of neighbours. A patch holds 2 cards at the first level, 4 at the next, and so on.

Each patch draws one flat card of two triangles. The card faces as its patch's cards face on average, and leans outward as far as they tilt. It lies on its own patch's cards, so a crown of layers, such as a pine's pads, keeps the gaps between them. A patch of one card keeps that card's own place, size and leaf picture.

The card draws a cell of a texture that the tool makes from the model's own leaf pictures. The cell holds copies of those pictures at their own size, each turned a little. The copies lie over one another until they cover as much of the cell as a leaf picture covers of itself. A leaf then keeps its size and shape at every level, and only the triangles fall.

A level draws only past the distance where its error spans about one pixel. So each level's cells hold about two texels for each pixel that its group card covers there. A level that starts to draw far away gets small cells, and the generated texture stays small.

Each level has 16 cells. A list of up to four leaf pictures, such as leaves and flowers, gives each picture cells of its own. A patch then draws a cell of the picture that most of its cards show. A list of more pictures mixes them all in every cell.

A flat crown, such as a stone pine's, has cards that mostly face up. Group cards that faced their patch's mean would show their edges from the side, and the crown would thin there. So the tool draws the full crown and each level at low resolution from 16 directions round it, level with it and from above. It picks the lean that gives the level the same share of the full crown's cover from both.

The tool then repaints the level's cells with more or fewer copies, up to two times. It keeps the painting whose cover comes nearest the full crown's. A list whose level still misses that cover by more than a tenth, from the side or from above, keeps the thinning. A picket fence does, since its pickets stand apart in one row.

A far crown reads the generated texture's smaller mip levels. A plain mip level averages each thin leaf with the bare texels round it, and the average falls below the alpha cutoff. So the tool makes the generated base color texture's mip levels itself. Each one scales its alpha, so that as much of it passes the cutoff as of the top level.

The tool then draws each level through those mip levels, from its switch distance out to twice that, or to the next level's switch. There the level must keep three quarters of the full crown's cover. A list whose level misses that keeps the thinning, and the report gives the distance.

The levels draw with a copy of the list's material, whose textures name the generated ones. Each texture that reads the first texture coordinates, a normal map too, gets a generated texture with the same layout. These encode with the model's other textures. A level of group cards has its own vertex streams, in the base list's formats, so the engine keeps a copy of them.

The generated base color texture always encodes in UASTC, since its mip levels are the tool's own. It downloads larger than ETC1S, but takes the same GPU memory as ETC1S with alpha.

A generated texture gives each level a square of 4 by 4 cells. Five levels of the smallest cells fit in 512 × 256 texels, about 0.2 MB of GPU memory with mip levels in a compressed format. A texture holds at most 4,096 × 2,048 texels, about 11 MB, which is two levels of the largest cells.

Any other list of cards keeps the thinning: each level keeps every second card and grows it. This holds for an opaque list, a list with no texture, and a texture that the tool cannot read, such as a KTX2 file. It also holds for a list whose textures move their coordinates with `KHR_texture_transform`, and for cards that repeat their texture, as a fence's boards do. The same goes for cards that show more than 64 parts of a texture atlas.

The tool's report names each list of cards that keeps the thinning, and why. The file that `--report` writes lists them in the model's `thinnedCards` field.

<details>
<summary>Technical details: how the tool builds the group cards</summary>

The step is plain JavaScript in the engine's [card-groups.js](https://github.com/null3d-engine/null3d/blob/main/packages/engine/levels/card-groups.js), and the asset tool's [card-levels.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/assets/card-levels.js) writes its levels into the file.

- The farthest card middles seed the patches, and 8 rounds of k-means even them out. From the second round, a step along a patch's mean facing counts as much as three times a step across it. So a patch keeps to one layer of the crown.
- A group card runs along the texture direction of the card nearest its patch's middle. Its sides are the patch's mean card sides times the square root of the level's cards for each group card.
- Each corner needs one of its own patch's card middles within 0.85 of a mean card size, measured across the patch's mean facing. A corner that finds none comes in along one side or both, in steps of a fifth down to two fifths. Its texture coordinates come in with it, so the leaves keep their size.
- Each corner's height, along the patch's mean facing, is that of the highest card that holds it up. The card lies flat at the least of those heights. So it keeps to its patch's layer, and a crown's layers keep their gaps.
- The lean tips the card toward the way in which its cards' facings spread most, away from the crown's middle. Its sine is the less of the cards' mean tilt and their depth along the facing over the card's size, times a scale. It never passes that depth over the size, so the lean spans no more than the patch's own depth.
- A group card's vertex takes the patch's mean color and the mean of its cards' normals. Its tangent runs along the texture's u, with the handedness that most of the patch's cards give. Cards that face the group card's way decide it, and the others break a tie. Every other stream, such as a wind weight, takes the value of the nearest card vertex.
- A card of its own is flat, even when the full card is a tent or folded. Each of its vertices takes every stream of the full card's nearest vertex.
- A level's cell side is the power of two at or above twice its group card's size over its error. It stays within 32 texels and half the side of the largest leaf picture, up to 512, and within the level above's.
- All levels share one generated texture for each of the material's textures. When their grids would need more than 4,096 × 2,048 texels, the coarsest level of the largest cells halves its cells, until they fit. A texture wider than `--max-texture-size` scales down with its cells, so the default of 2,048 halves a 4,096-wide texture's smallest cells to 16 texels.
- A copy's side is the cell's side over the square root of the level's cards for each group card. It then scales by the size of one of its picture's cards against their mean. It turns by an angle with a spread of about 30 degrees, and its brightness follows the spread of the cards' vertex colors.
- A copy's middle stays its whole reach from the cell's edge, so the copy stays whole. That gap stops at three tenths of the cell's side, which leaves the middles room to spread.
- The step reads the leaf pictures from the 8-bit maps. It keeps one copy of each picture of each map as floats, at most twice the first level's cell side. It halves those copies until together they hold at most 8 million texels, which is 128 MiB. A list whose cards show more than 64 parts of the texture, or repeat it, takes no group levels.
- The copies spread over the cell along the plastic sequence. They stop when the texels past the material's alpha cutoff cover the share that the leaf picture covers, times the level's coverage scale. A cell covers at most half of what that share leaves bare. With up to eight leaf pictures, a level that has patches of one card gives each picture a cell that holds it once.
- The cover measure draws each crown in a picture 128 pixels square, from 8 directions round it level and 8 from 30 degrees above. A pixel counts when a triangle covers its middle and the texture's alpha there passes the material's cutoff.
- The tool tries lean scales of 0, 0.5, 1, 1.5 and 2. It then tries two more between the pair whose side and above shares cross. The first repaint scales the coverage by the gap in mean cover to the power of 1.5. The second follows the line through the last two.
- After the repaints, each level's cover from the side and from above must lie within a tenth of the full crown's. Before them, the step measures the group cards as if every texel covered. When even that falls short by more than a tenth, it skips the repaints. It stops at the first level that misses, and the report gives that level's two shares.
- The generated base color texture's mip levels start as plain means of the four texels above. Each color weighs its texels by their alpha, in linear light. For each block of 4 by 4 texels, the step takes 16 bilinear samples per texel, as a GPU reads them. It scales the block's alpha so that its share of samples past the cutoff matches the share of the top level's texels past it there.
- The cutoff then falls halfway between the least sample that passes and the highest that fails, so a lossy encode moves few samples across it. BasisU makes its own mip levels from the top level, so the tool encodes each level alone in UASTC and joins them.
- The distant check draws each level at 1, 1.5 and 2 times its switch distance. It skips a distance past the next level's switch, or where the crown spans fewer than 32 pixels. Each triangle reads the mip level that its texels per pixel pick, as a sampler without anisotropic filtering does, blended with the next. The level must keep three quarters of the full crown's own cover.
- A level that misses that passes when it keeps three quarters of the full crown's cover at the same distance. The full crown there reads mip levels of its own leaf pictures that keep their cover.
- A cell draws at twice its side and halves, and its colors lie over one another in linear light. Texels that no copy covers take the color of the nearest covered texel, so the mip levels keep no dark fringe. A copy turns a normal map's x and y with it. The color's coverage decides which copy lies on top in every texture.
- A seeded generator makes every choice, so a model gives the same file each time.

</details>

## Leaf cards made in code

A crown of leaf cards made in code gets group cards too. Give its plan the material that draws the cards:

```ts
const leaves = materials.standard({ map: leafMap, alphaMode: 'mask', doubleSided: true });
const crown = geometry.fromArrays({ positions, normals, uvs, indices, levels: false });
scene.createMesh({ mesh: crown, material: leaves });
const levels = await crown.buildLevels({ cards: true, material: leaves });
```

`levels: { cards: true, material: leaves }` in the arrays does the same at the first draw. The engine waits until the material's maps are on the GPU, and reads their texels back. A job worker then runs the asset tool's step on the cards and the texels, with the same seed. Each level gets a mesh of its own, and all levels draw with one copy of the material, which reads the generated textures.

The material must be a standard material that cuts out (`alphaMode: 'mask'`) along a base color `map` at the first texture coordinates. The mesh needs float positions, and texture coordinates of floats or 16-bit fractions.

A material with a `uvTransform`, a map's own transform or a displacement map keeps the thinning. So does a map of layers, a video or a render pass, and colors multiplied by alpha. A development build warns with the reason. It also warns with the step's reason for a crown that the step refuses, as [Leaf cards](#leaf-cards) describes.

The lower levels draw with the copy for every object that draws the mesh, whatever the object's own material. A call of `setLevels`, `updateVertices` or `destroy` frees the copy and its textures.

The copy takes the material's later `set` calls. Of its `setMaps` calls, the copy takes only maps at the second texture coordinates, such as a light map. Its maps at the first coordinates hold the cells.

Hold mode and replays draw no frame before the held one. So they read no texels, and the levels thin the cards.

The work costs more than a file's group cards, which the asset tool builds before the page loads. So use the asset tool for a model's leaves. These figures come from the Island's tree crowns in headless Chrome on a Mac, on both GPU paths:

- Time: a crown of 1,000 to 3,500 cards takes 0.6 to 1 second from the call to the levels. On a machine busy with other work, it took up to 3 seconds, and once 5. The step runs on a job worker, so no frame waits for it. In every thread mode, no engine thread spent more than 3 ms on a frame during a plan.
- GPU memory: the generated textures are RGBA8 with mip levels, not compressed. A texture of 512 × 256 texels takes 0.7 MB, four times a compressed one, and the largest, 4,096 × 2,048, takes 45 MB.
- Download: the step loads with the first plan that asks for group cards. It takes about 12 KB after Brotli on the job workers and 2 KB on the sketch's thread. The read code takes 1 KB on the thread that draws, and loads with the first read.

<details>
<summary>Technical details: how the engine reads the maps</summary>

- The thread that draws reads a texture's first level into 8-bit RGBA, rows from the top. An RGBA8 texture copies straight out. Every other format, a KTX2 file's compressed one too, draws into an RGBA8 target first.
- A texture in sRGB, such as a base color map, reads as sRGB bytes. A linear texture, such as a normal map, reads as linear bytes, with no conversion.
- A read waits until the texture's full mip chain is on the GPU. A texture whose largest levels the memory budget dropped reads at the size that the GPU holds.
- At most two reads start in one frame. In each frame, the thread that draws copies out at most 2 MiB of texels. So a large map spreads its copy over a few frames.
- On a cross-origin isolated page, the texels go to shared memory, and plans that wait for one texture share one read. A read that gets no answer within 1,200 frames fails, and the levels thin the cards.
- The engine keeps textures of one size in a texture array. The first texture of a size makes an array of up to four layers, at most 8 MiB. So the Island's crowns, whose generated textures are 256 × 256 or 512 × 256 texels, each added 1.4 to 2.8 MB of GPU memory.
- On the Island's crowns, the levels match the asset tool's card for card. Their cover from the side and from 30 degrees above lies within 4 points of the asset tool's. Drawn on the GPU, each level covers 93% to 115% of the full crown's pixels.

</details>

## Cluster levels

A level covers the whole mesh at one detail. A mesh that is close at one end and far at the other picks one detail for all of it. A cluster tree splits the mesh into patches of about 128 triangles instead. Each patch has its own error and its own bounds.

One mesh can then draw fine triangles near the camera and coarse ones far from it. Its near and far parts switch detail separately.

The asset tool builds the tree with `--clusters`, as [the asset pipeline](../guides/assets-pipeline.md#cluster-levels) explains. It splits a large static mesh into patches, then simplifies groups of patches into the patches above them. Every patch's indices name the mesh's own vertices, so the tree adds no vertex. It costs about twice the mesh's indices.

A view draws a patch while the patch's own error passes its threshold and the error of the patch above it does not.

Each error is tested at the distance to its own patch's bounds. A patch that fails the threshold is too coarse for that distance, so the walk descends into its children. The chosen patches are the frontier of that one rule.

A patch's bounds hold its children's bounds, and its error is at least theirs. So a patch never passes where one of its children fails, and the patches cover the mesh once. Neighbors of different detail meet at their edges with no gap.

A tree can stream as a model loads, with `--clusters --stages`. The model file then holds the tree's first band, and that band draws the first picture. Each later band downloads from a file of its own. A band appends its patches below the patches that already arrived, so the tree refines as the bands come and no new object appears.

The patches that a page holds always form a whole tree from the root.

A patch whose children have not arrived draws where the camera is close, so the first picture is coarse and still covers the whole surface. The loader holds a band until a view draws a patch of the band above it. `maxLevels` counts a band as it counts a level. [The asset pipeline](../guides/assets-pipeline.md#levels-as-separate-downloads) has the detail.

<details>
<summary>Technical details: how each path draws the patches</summary>

The engine draws a tree's patches on both GPU paths, in the camera's view and in each shadow map. On WebGPU, a compute pass picks the patches that a view draws, copies their indices into a list of the view's own, and the view draws them in one draw. A view that sees none of a mesh's patches draws none of it.

The pass runs three dispatches: one to test each patch, one to add the counts up, and one to copy the indices that draw. The list takes four bytes an index. The engine counts the indices that each view picks in each frame, and sizes the view's list to them with room to spare.

On WebGL2, the job workers walk the tree for each view with the same rule, where the device has `WEBGL_multi_draw` (Chrome and Safari). Each chosen patch is a range of the mesh's tree in one multi-draw call, so a frame uploads ranges and no triangles. Ranges that are neighbors in the tree's index list merge, so a frame makes fewer calls.

The engine splits a mesh of more than 65,535 vertices into parts, because a draw's 16-bit indices reach no further. On WebGPU such a mesh still draws its patches. The engine puts all of its parts in one vertex buffer, one after another. The tree's 32-bit indices reach every vertex there. That buffer holds at most 128 MiB, the default size of a storage binding: about 4 million vertices of 32 bytes.

The trees that a scene draws also share 128 MiB of indices, about 33 million. They share at most 65,535 patches too, which a mesh of about 4 million triangles fills.

On WebGL2, a vertex buffer holds at most 65,535 vertices, so a mesh of more vertices lies in several buffers. Its tree then draws from a copy of the mesh's vertices that the tree keeps for itself, with 32-bit indices. The copy costs the mesh's vertex bytes a second time: 12 MB for a ground of a million vertices of 12 bytes.

This needs the `WEBGL_provoking_vertex` extension, which Chrome offers, and WebKit, Safari's engine. Without the extension's first-vertex rule, Chrome on a Mac would copy the tree's whole index list before each range it draws. A tree of a mesh in one buffer draws its patches either way.

A shadow map draws a caster's patches where the camera's view draws the same object's tree, and the caster's whole levels elsewhere.

The patches are in [patches.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/patches.rs), and the cluster pass in [clusters.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/gpu_driven/clusters.rs).

</details>

## Pieces of a large level

A copy that the view cuts through, or that turns half its surface away from the camera, still draws every triangle of its level. So `--lod` also sorts each level of 32,768 triangles or more into 8 to 16 pieces. Each piece faces about one way and has its own bounds. The file stores them in `NULL3D_pieces`, and other viewers draw the same triangles in the new order.

The pieces are in [pieces.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/pieces.rs) and, for a mesh made in code, [level-pieces.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/level-pieces.ts).

Each copy picks its level as before. It then skips each piece of that level that lies outside the view. In the camera's own view it also skips each piece whose triangles all face away from the camera. With GPU occlusion culling on, it skips each piece that the occluders hide as well.

The picture is the same as without pieces. A material that draws both faces keeps every piece that faces away, and so does a copy that is mirrored or stretched. Each piece adds a draw to its level, so a smaller level keeps whole unless many copies draw it.

<details>
<summary>Technical details: when a level gets pieces</summary>

A smaller list gets pieces only where the way it faces makes them pay, since the view seldom cuts a small copy. Many copies must draw it: a list of 1,024 to 32,767 triangles whose copies hold 65,536 triangles or more together. Its triangles must also fall into a few tight facing groups, as a building's sides, tops and undersides do.

Such a list gets one piece for each of up to six ways that it faces. One more piece holds the triangles that face between them, such as a pot's or a sloped cap's. Each copy then skips the sides that face away from the camera. The group must let each copy skip a quarter of the list's triangles or more, over views from all around.

The asset tool stores such pieces whatever copies the file places, since a page may copy a file's mesh many times. The engine counts the copies that the scene draws of each mesh. Until they pay, the list draws whole, with no draw more. A file's mesh whose smaller list holds no pieces, as from an older file, plans them on the job workers once its copies pay.

A mesh made in code gets pieces with its planned levels. The plan on the job workers sorts the mesh and each of its levels of 32,768 triangles or more into pieces, as `--lod` does. The mesh keeps its own triangles in their order, so raycasts and `updateVertices` see it as it was made.

A mesh that one object draws, such as a ground around the camera, gets pieces of its own too. They draw a sorted copy of its indices, which shares its vertices. Copies of a large mesh draw their full mesh only near the camera, so they keep the pieces of their levels and spare that copy. The copy of a smaller list's indices costs little, so a smaller mesh that many copies draw gets pieces of its own as well.

A list whose triangles mostly face one way, such as a ground, a road or a wall, splits by space alone, so the view cuts the pieces that it leaves out.

A mesh whose levels are set by hand plans no levels. It still plans facing pieces of its own list at its first draw when it holds under 32,768 triangles and many copies draw it. A town's house walls are such meshes.

</details>

During play, the engine also checks what each mesh's pieces leave out in the camera's view. A mesh whose pieces leave out too little draws whole, and tries its pieces again now and then. Each switch rebuilds the draw tables.

<details>
<summary>Technical details: the check that keeps pieces only where they pay</summary>

The check counts the triangles that the copies in view would draw whole, and those that their pieces draw. Each window of 60 frames that brought at least 3 counts gives a verdict: the pieces stay while they leave out at least 20% of those triangles. A window in which no copy is in view keeps the mode. Every 600 frames, a mesh drawn whole takes its pieces again for one window. The probes of every mesh drawn whole fall on the same frames, so they share one rebuild. The check runs on every GPU path. [`piece_check.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/piece_check.rs) holds it.

</details>

`levels: 'pieces'` asks for pieces alone: a mesh of 32,768 triangles or more sorts into pieces by space at its first draw, as the impostors' merged far cells do. A mesh with `levels: false` gets no pieces.

## The bias of one object

`setLevelBias` raises or lowers the threshold for one object, as the inverse of Godot's `lod_bias`: a Godot bias of 2 is about a null3D bias of 0.5. The bias divides the factor that picks the levels. A bias above 1 draws each switch at a nearer distance, and a bias below 1 keeps the object's detail:

```ts
hero.setLevelBias(0.5); // the hero keeps its detail twice as far out
scenery.setLevelBias(2); // the scenery turns coarse twice as soon
```

The same factor moves the distance at which the object hides. A detailed hero object therefore stays visible farther out. The default is 1. The bias belongs to the object, so two objects that draw one mesh keep different detail.

A change rebuilds the engine's tables of what it draws. In a scene without levels the bias does nothing.

## Fading between levels

A level that switches in at once can pop. The engine fades only where a switch would show:

- A level with a measured error, which the asset tool writes and a mesh made in code plans, changes the picture by under a pixel at a small threshold. It switches at once there, so it pays for no second draw.

  When the governor raises the threshold above about one and a half pixels, the switch shows, and the level fades then. A preset's own threshold, Low's two pixels among them, never makes it fade. A file's error counts as measured only where the file also gives the coverage that the tool writes beside it.
- A level given by a distance, by a coverage or by a hand-set error changes the picture more. It fades at every threshold.

A fading level hands over in a short band past its switch distance. The band is 8% of the distance long, and the old level and the new one both draw in it. A 4 × 4 dither pattern gives each pixel to one of them, and the share of the new level grows across the band.

Each copy shifts the pattern by a phase from a hash of the copy, so neighboring copies do not line up into one grid. The two levels of a band take the same phase, so no pixel draws twice. Nothing sorts.

```ts
// A hand-set error fades by default. This one switches at once while the threshold stays small.
mesh.setLevels(levels, { fade: false });
// One level decides for itself.
mesh.setLevels([{ mesh: low, distance: 80, fade: false }]);
```

Once the governor raises the threshold above about one and a half pixels, the engine fades a level whose switch is an error that would otherwise switch at once, whatever the level says, because the switch shows at that size. The band costs a second draw there. It costs nothing at a smaller threshold, or at a preset's own threshold, so Low's phones pay for no fade until their frames run late.

The fragments that the dither drops cost a tile GPU, such as a phone's or an Apple GPU's, its hidden-surface removal. So only the objects inside a band draw with the dither. The shader builds of the bands download with the first mesh whose levels fade. These builds follow the level, whatever the `lodFade` quality setting, because a hand-set level pops without them.

[Custom materials](../shaders/surface-functions.md) fade too, through their own builds, which download with the material's first use. Three kinds switch at once: a material that tests its mask by the [alpha hash](../api/materials.md#alpha-modes), a skinned material, and a material whose displacement moves its vertices.

One add-on morphs a level instead of fading it. The terrain add-on moves each block's vertices toward its parent block's surface over the last part of the approach. The block then matches its parent when the selection hands over. It writes the target in the mesh's four-number vertex record, which its own custom material's `vertexOffset` reads.

The morph adds no draw and writes no vertex in a frame.

The impostors add-on's hand-over from meshes to cards fades with the dither instead. The cards stand at full coverage before the meshes thin out, so no pixel drops out of both. File meshes keep the dither too: the asset tool's simplifier records no mapping between one level's vertices and the next.

## Small objects

An object far away can cover less than a pixel. Its levels then save vertex work, but the object still draws a fragment or two that no one sees. The engine hides it: the mesh's last level holds no geometry. Only a mesh with levels has that last level, so a mesh without levels draws at every distance.

The rule reads the object's bounding sphere, at the distance that a level given by its error measures. The number of pixels that its world diameter covers follows from the same factor as every level's switch distance:

```text
pixels = diameter × factor / distance
```

The object hides where its diameter gives fewer pixels than the `lodThreshold` setting, that is past the distance diameter × factor. The render height, the render scale and the governor's doubled threshold all feed the factor, so they move the hide distance too. An orthographic camera hides an object by its diameter and the camera's zoom alone.

The object draws nothing past the band that follows the hide distance. That band, 8% of the hide distance long, thins the coarsest level out with the same dither. A shrinking object then fades away instead of popping. The band needs a fading build, which a level that fades has.

A mesh whose levels all switch at once, which a small threshold keeps, disappears at the hide distance.

A shadow map hides a caster whose bounds cover fewer of the map's texels than the `lodShadowThreshold` setting. A pebble 1 cm across draws nothing in a cascade whose texels are 2 cm wide, wherever the camera stands. The shadow passes draw no band.

## Distance bands

`setDrawRange` gives a band of distances in which a mesh, an instance batch or one of its rows draws. It works as Godot's visibility range and Bevy's `VisibilityRange` do:

```ts
stone.setDrawRange(8, 120); // nothing nearer than 8 m, nothing past 120 m
grass.setDrawRange(0, 60); // a far edge only
```

The mesh draws only while the camera's distance to its nearest point lies inside the band. Each edge fades inside the range over an 8% band, through the same dither. A stone then fades in as it comes near and out as it passes. An `end` of `Infinity` gives no far edge, so `setDrawRange(0, Infinity)` draws at every distance, the same as no range at all.

A mesh that lies outside its band costs no draw on either GPU path. The `lodFade` quality setting turns these edges off on Low, where the dither costs tile GPUs their hidden-surface removal. A row's own range, in the array that `ranges: true` makes for a batch, overrides the batch's. Write that array at setup ([The row arrays](instances.md#the-row-arrays) section explains why).

## See the levels

The development build draws a levels view: `debug.view('levels')` from the sketch, or `?view=levels` in a page's address. Each draw takes a color for its level, from blue for the base mesh to cyan for the sixth lower level. Every level past it draws gray.

Where two levels hand over in a fading band, the view dithers the two colors, so the band shows. A source that the size rule or a draw range hid draws at its base level in a checked magenta marker, at the place it would have drawn. The view then shows what the culling dropped, rather than a hole.

The view reads the level that the culling picks, so it needs no shader for each material. `debug.cullingSpheres(true)` draws the bounding sphere that culling tests for each object whose mesh has levels, up to the first 128 objects, so a sphere that hid by its size shows where it lies. It draws in a development build only. An add-on registers a view of its own through the `debugViews` field of its [feature description](../api/features.md#the-fields).

## Shadows

Each shadow map picks its casters' levels in its own texels. A cascade of the sun's shadows is an orthographic view, so its texels have one size at every distance. A caster's level draws there while its error covers fewer of the cascade's texels than the `lodShadowThreshold` quality setting. A spot or point light's tile measures from the light, as a camera measures from its eye.

The setting is 1 texel on every preset. Low's smaller maps have larger texels, so they pick coarser levels already.

The choice does not depend on the camera. Far cascades and the tiles of spot and point lights keep their depth between draws. That depth stays right as the camera moves. A cascade picks the same level for a caster while the camera moves inside it.

The normal bias moves each receiver up to one texel along its surface's normal. A caster's level that errs by less than a texel stays within that offset, so it does not shadow its own surface. A near cascade, whose texels are small, draws a near caster at a fine level, and a far cascade draws the same caster coarser.

A cluster tree picks its patches in each shadow map by the same rule. Each cascade and tile draws its own cut through the tree: fine patches where its texels are small, and coarse ones where they are large. The camera's cut is never reused for a shadow map.

Distance bands, and levels given by a distance or by screen coverage, keep the camera's distance in the shadow maps too, as their authors set them for the camera. Shadow maps draw no fading band.

## Cards beyond the levels

A level of detail keeps one draw and one mesh per object. Far past the last level, an object can draw as a card instead: a quad that stands upright, turns to the eye, and shows a picture of the object.

The picture should come from a bake of several views with the engine's baker, so the card holds the object from every side. A hand-painted side view belongs only on a card that never covers more than a few pixels. The `@null3d/impostors` add-on draws those cards, and a distance band on the meshes hands the object over to them. [Impostors](../api/impostors.md#bake-several-views-not-one-side) shows the bake.

The card's light comes from the scene, through the stored normal, so a sun that moves relights the cards exactly as it relights the meshes. A copy's turn about the world's up turns its views and its light too, so a turned tree hands over to a card whose crown matches it.

A camera that moves around the tree does not turn its light. The card turns to the eye, and the stored normal turns only with the tree. A card casts the crown's shape, and takes the shadows that fall on the surface it shows, when the sketch asks for it.

<details>
<summary>Technical details: how a card stores the object</summary>

The bake folds the views onto an octahedral grid, in a color atlas and a surface atlas of normals and depths. Each card blends the three stored views nearest the direction from the card toward the eye, so the picture changes smoothly as the camera moves rather than jumping between views.

</details>

`setDrawRange` fades a band's edges with the dither, so the hand-over from a mesh to its cards need not pop. The impostors add-on's `handOverToCards` sets the two bands for a batch of meshes and its cards. It starts the cards early enough that their own dithered edge finishes first.

The mesh and the card are different sources, so their dither phases differ. The card must already cover every pixel that the mesh will drop. [Impostors](../api/impostors.md#hand-the-near-meshes-over-to-the-cards) gives the calls. The impostors demo draws a forest three ways by distance.

## Errors

| Code | Cause |
| --- | --- |
| [E1221](../errors/E1221.md) | `setLevels` got levels that the mesh cannot take, or `buildLevels` was called on a mesh with joints, morph targets or a vertex record |
| [E1406](../errors/E1406.md) | The level planner did not load or run, so `buildLevels` rejects |
| [E1420](../errors/E1420.md) | The engine stopped while a mesh still planned its levels |
| [E1108](../errors/E1108.md) | In development builds, `setLevelBias` got a bias that is not above 0, or `setDrawRange` a start below 0 or not below its end |

## Limits

- Morphed objects, and materials that blend or let light through, draw their base mesh at every distance. A skinned object draws a level while the level names the base mesh's own vertices, as the asset tool's levels do. Masks with the `'hash'` alpha mode switch levels at once, with no fading band, and so does a distance band.
- A mesh that one copy draws takes its cluster tree. A mesh that several copies draw at once draws its whole levels, because the walk picks the patches of one copy. An instance batch draws whole levels too, even with one row. A mesh that page code draws in an instance batch gets a tree but draws its whole levels.
- A WebGL2 browser without `WEBGL_multi_draw`, such as Firefox, draws a mesh's whole levels instead. On WebGL2 without `WEBGL_provoking_vertex`, a mesh split into several vertex buffers draws its whole levels too.
- A mesh whose vertex buffer would need more than 128 MiB draws whole levels. So does a tree that needs more than 128 MiB of indices, about 33 million, or more than 65,535 patches.
- The WebGPU path that draws objects directly draws whole levels, because it has no cluster pass. Meshes that a skin or a morph target bends, and meshes whose material blends or masks, keep whole levels too. A tree from an older asset tool draws as whole levels.
- A list that faces every way, such as a rough rock, gets no facing pieces, and neither does one whose material blends. The engine plans none for a material that draws both faces either. A list that faces mostly one way, such as a ground, stays whole.
- A mesh of more than 32 parts gets no pieces, and a mesh with `levels: false` gets none. A surface that blends or lets light through, such as water, draws whole in the transparent pass, so it takes no pieces.

## Related pages

- [The geometry reference](../api/reference/geometry.md): `setLevels`, `buildLevels` and their options.
- [Quality and the governor](../api/quality.md): the `lodThreshold` and related settings.
- [The asset pipeline](../guides/assets-pipeline.md#levels-of-detail): the levels that `assets optimize` writes.
- [Impostors](../api/impostors.md): cards beyond the last level.
- [Shadows](shadows.md): the shadow threshold that follows the level threshold.
- [The forest demo](https://github.com/null3d-engine/null3d/tree/main/examples/forest): trees made in code with levels given by hand.
- [The impostors demo](https://github.com/null3d-engine/null3d/tree/main/examples/impostors): a forest drawn three ways by distance.
- [The terrain demo](https://github.com/null3d-engine/null3d/tree/main/examples/terrain): a 1.2 km valley whose far hills draw as coarser blocks.
