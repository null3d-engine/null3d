# D-466: Leaf-card levels that look like their tree

Status: decided by the owner, who chose the asset tool's own group cards over a guide alone. Built: the Island's plants draw their lower levels as group cards from the Blender script, and the impostor bake takes `samples`. Pending: the shared module and the asset tool's step below, the Island and Creek builds on that step, the bake's coverage rule, and the docs.

Summary: A lower level of a leaf-card crown draws one flat card for each even patch of the full crown's cards, on a generated picture that holds copies of the full crown's own pictures at their own size. A leaf then keeps its size and shape at every level, and the outline keeps its size: on the Island's holm oak at 201 m, the coarsest level covered 18% more pixels than the full crown before and covers 13% fewer now, inside the same box.

## Question

How does a level of a leaf-card crown draw fewer triangles and still read as the same tree at the distance where it switches in?

## Rule

At its switch distance, a level must show the full crown's leaves at their own size, the full crown's outline within a few pixels, and the full crown's cover and brightness within a tenth. A level that draws the leaves larger, or past the outline, reads as another tree, whatever its triangle count.

## The cause

Every leaf-card level in the repository thinned the crown's cards and grew the kept ones, so the crown kept its cover:

- The Island's and Creek's Blender scripts kept one card in 3 to 16 and grew each 1.5 to 3.7 times. The leaf picture grew with its card, so a level showed leaves two to four times their size.
- The scripts drew each level's cards from a random stream of its own, so a kept card took another facing, picture and shade.
- A card grew from its base outward, so the grown cards stood past the crown's outline as flaps.
- The kept cards came from the list's order, so the crown thinned in clumps.
- The planner's card step (`thinCards`, [D-137](D-137-lod-groups.md#trees-with-leaf-cards)) keeps every second card along a space-filling curve and grows it by the square root of two about its middle. Its error is the size of a dropped card, so by default it switches where a whole card spans one or two pixels, and the growth stays under a pixel. It shows where the governor raises `lodThreshold`, where a bias pulls levels in, and where an author gives the levels nearer errors.

The Island's far cards baked from the first lower level, not the full plant, at one sample a texel. A texel spans about 12 cm and a leaf about 5 cm, so each texel showed a whole leaf or a gap: the cards were speckled, and the stone pine's trunk stepped.

## Data

The card comparison page (`tests/pages/card-pair.html`) drew each plant alone at each level and as its far card, with `?level=`, `?tilt=8`, `?shadows=on` and `?preset=high`, in a 1,080-pixel square at a 45 degree view. The distances are the High preset's switches: 86 m and 201 m, the levels' errors of 0.03 m and 0.07 m stretched 2.2 times, and the card hand-over at 260 m. A script counted every pixel that differs from the sky and their mean luminance. It ran in headless Chrome for Testing on an Apple M5 Max, with nothing else drawing. Before is main at `2f4d59401` with the pinned samples `83a7462cf`. After is the Blender script and bake of `ba99672af`, before the coverage rule. Each figure is the coarsest level's share of the full crown's.

| Plant and distance | Covered pixels, before | After | Box, before | After | Luminance, before | After |
| --- | --- | --- | --- | --- | --- | --- |
| Holm oak, 201 m | 118% | 87% | 114% x 104% | 94% x 96% | 101% | 100% |
| Holm oak, 260 m | 120% | 87% | 116% x 107% | 96% x 97% | 106% | 104% |
| Stone pine, 201 m | 109% | 79% | 116% x 106% | 94% x 99% | 88% | 112% |
| Olive, 201 m | 116% | 83% | 112% x 107% | 98% x 95% | 106% | 104% |
| Cypress, 201 m | 119% | 91% | 116% x 101% | 94% x 99% | 102% | 99% |

The far card from the full plant covers 63% of the stone pine's full-crown pixels at 260 m, and the card from the first level covered 70%. Its cut-out drops every texel that the crown covers less than half.

## Look

The group cards look better: the leaves keep their size and the outline holds, where the thinned levels showed large leaf flags and flaps past the crown. The cover still falls short by a tenth or more, and the stone pine's coarsest level is a tenth too bright; the tuning below closes both.

## Decision

The shared step below builds every leaf-card level of a textured cut-out card list.

1. **Patches.** A level with one card for every `every` cards splits the cards' middles into patches of about `every` neighbours each: the farthest middles seed the patches, and rounds of k-means even them out. A step along a patch's facing counts three times a step across it, so a patch keeps to one layer of a layered crown. Each patch draws one quad of two triangles. A folded card has four triangles, so a level keeps one leaf triangle in twice `every`: a quarter at 2 and an eighth at 4.
2. **The card.** It faces as its patch's cards face on average and runs along its nearest card's texture direction. It is the square root of `every` times their mean size, so the patches cover the crown with the same overlap as the full cards. Only its own patch's cards hold a corner: a card middle within 0.85 of a card across the facing, more than half a card's diagonal, so a lone card keeps its whole area. The card lies flat at the lowest height that holds its corners, so it never climbs to the layer above, and a crown of layers keeps the gaps between them. A corner that finds no card comes in along one side or both, in steps of a fifth down to two fifths, and its texture coordinates come in with it, so the leaves keep their size. A corner that finds none even then stays where it is: at the coarsest levels, about a tenth of the corners reach past the cards below them. A patch of one card draws that card in its own place and size.
3. **Its vertices.** The color is the patch's mean, and the normal the mean of its cards' normals, or the card's own corners' for a patch of one. The tangent's handedness is the vote of the patch's cards that face as the group card does. Every other stream, such as a wind weight, takes the value of the nearest card vertex.
4. **The cover.** The step draws the full crown and each level from 16 directions, 8 around it level and 8 from 30 degrees above, at 128 pixels a side, and counts the pixels past the material's cutoff. A flat-topped crown's group cards face up, so from the side they cover less than its tilted cards. So each group card leans out toward the way its cards' facings spread, by the least of their mean tilt and the patch's depth over the card's size, times a scale that the step chooses so the side and top covers match. The step then scales the cells' coverage and paints again, at most three times in all, until the level's mean cover is within a fiftieth of the full crown's. A list whose levels miss its own full cards' cover by more than a tenth, from the side or from above, keeps the planner's thinning.
5. **The picture.** The levels' cells lie in one generated texture, a grid of 16 cells for each level. A level draws only past its switch, where one pixel spans about its error, so a cell's side is the power of two at or above twice the group card's size over the level's error: two texels a pixel there. The side stays between 32 and 512 texels, within half the side of the largest source rectangle, and no larger than the level above's. The whole texture stays within 4,096 by 2,048 texels: past that, the coarsest level of the largest cells halves its cells. A cell holds copies of the full crown's own texture rectangles, each at the inverse of the square root of `every` of the cell's side, with the full crown's spread of sizes, turned up to about 30 degrees. Each copy stays whole inside its cell. The copies spread evenly over the cell along the plastic sequence and lie one over another until they cover as much of it as their source rectangles cover of theirs. The cell draws at twice its size and halves. Colors are laid over in linear light, and the empty texels take the nearest colors, so the mip levels keep no dark fringe. A card list with up to four distinct rectangles, such as the oleander's leaves and flowers, paints cells of each one alone, and a patch draws a cell of its most common one. A list with more mixes them in every cell. A patch of one card draws a cell that holds its own rectangle once. The step reads the source pictures from their 8-bit maps when it needs them, and holds float copies of their rectangles at no more than twice the largest cell's side, 128 MiB in all.
6. **The material.** The levels draw with a copy of the card list's material whose textures name the generated ones. Every texture that reads the first texture coordinates gets the same layout: a tangent-space normal map turns each copy's x and y with the copy, and the color's coverage decides which copy shows on top in every map.
7. **The far card.** The bake draws the full plant, at four samples a side for each texel, and keeps the share of each texel's samples that the plant covers as its coverage. It then scales each view's coverage so that the share of the view past the cut-out's cutoff of one half matches the share that the plant covers, as Castaño's coverage-preserving mipmaps do. It measures that share as the GPU reads the view, through the bilinear filter at four points a side for each texel, since the filter softens a lone covered texel below the cutoff.

The asset tool runs the step on every card list whose material cuts out (`MASK`) with a base color texture that the tool decodes, with `every` at 2, 4, 8 and on, and the errors of the planner's card step, so its levels switch where they do now. Any other card list keeps the planner's thinning, and so does a list that the step refuses: one whose cards show more than 64 texture rectangles, one whose texture repeats across a card, one with a position that is not a finite number, and one whose levels miss the cover. The tool's report names each such list with its reason. A mesh made in code runs the same step when `mesh.buildLevels` or its `levels` option names the material that draws its cards. The engine reads that material's textures back from the GPU, runs the step on the job workers, and gives each level its own mesh and a copy of the material. The step's code downloads only when a plan asks for it. Such levels cost what the asset tool pays once at build time: a second or two of worker time for each crown while the full crown draws, and generated textures that stay uncompressed on the GPU, at four times the memory of a compressed one. The Island's and Creek's builds run the same step on the full leaves that Blender writes, with their own `every` and errors, after the far-card bake, which draws the full leaves. Those errors come from the scripts, so the build stores them alone, with no screen coverage, and the engine fades their levels as it fades the models' wood.

Rejected:

- **A guide alone.** The planner's thinning hides under a pixel at the default threshold, so a guide that teaches authors to paint group pictures would cover most scenes. The owner chose the step itself, so that every leaf-card model gets look-alike levels, under the governor and a bias too.
- **Thinning with smaller growth.** Any growth enlarges the leaf picture, and no growth leaves holes.
- **Tiling the leaf picture across a grown card in the shader.** The repeats show as a grid, and every leaf material would need a texture rectangle per vertex.
- **A unique picture for each patch.** The Island's holm oak has 659 patches at its first level: 659 cells of 256 texels would take 43 million texels.

## Consequences

- `packages/engine/levels/card-groups.js`, with its types, holds the patches, the cards and the painting as plain arrays, beside the planner, so the asset tool and the sample builds share one implementation. The planner's card shapes take the tent of five vertices and four triangles too.
- The engine's runtime level plan takes the material, reads its textures back, runs the step on the job workers from a chunk of its own, and frees the levels' textures and materials with the levels.
- `packages/cli/src/assets/levels.js` plans and stores the group levels: their own vertex streams, the copied material and the generated textures, before the textures encode.
- `tools/samples/blender/island.py` and `creek.py` write only the full leaves; `tools/samples/blender/build.ts` runs the step; `common.py` loses its own patch code.
- `docs/concepts/lod.md`, `docs/api/geometry.md`, `docs/api/impostors.md`, `docs/cli/null3d.md` and the `null3d-develop` skill describe the group levels, the far bake from the full mesh, and `samples`.
- The Island's and Creek's tree pictures and the asset tool's card-level picture are drawn again.
