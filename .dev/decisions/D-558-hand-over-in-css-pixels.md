# D-558: A plant hands over to its flat card at a size in CSS pixels

Status: decided. Built and unit tested, and not timed on a GPU. Task: none.

Summary: A mesh hands over to its impostor card at a height on the screen. That height counts the rows that thin the leaf cards: CSS pixels where the picture has more drawn pixels than that, up to `cardPixelRatio`. A dense screen then swaps at the same size to the eye as a plain one, and one baked card holds the mesh's share of leaves on both.

## Question

The hand-over counted drawn pixels. On a screen of two pixels to a CSS pixel, a tree kept its mesh to twice the distance, down to half the size to the eye. Those far trees are what a wood costs: a leaf triangle there covers a few pixels, and the GPU shades 2 by 2 pixels for each. [D-470](D-470-look-alike-leaf-card-levels.md) thins the leaf cards by CSS pixels, so the mesh had thinned further at its swap than the baked card had. Which pixels should a hand-over count?

## Decision

1. `viewRows(ctx)` in `@null3d/impostors` gives the canvas's height in drawn pixels, divided by the pixels to each CSS pixel. The divisor lies from 1 to `cardPixelRatio`, as in the engine's own count for leaf cards.
2. A page gives these rows to `handOverDistance`. The distance that a page passes to `handOverToCards` stays the only thing that sets the bands, so a page's own height or distance always wins.
3. A picture of fewer drawn pixels than CSS pixels counts its drawn pixels, as before. Low and Ultra, whose `cardPixelRatio` is 1, also count drawn pixels, so a dense screen swaps there at a smaller size to the eye.
4. While a dense screen's render scale falls, the hand-over stays where it is until the picture has fewer drawn pixels than CSS pixels.

## Data

From a model that rasterizes the plants' own files at 1,720 rows behind a depth prepass, not from a GPU:

| | Olive | Holm oak | Cypress | A flat card |
| --- | --- | --- | --- | --- |
| Shader runs for each visible pixel | 2.8 | 2.2 | 3.2 | 1.1 to 1.2 |

## Rejected

- **A second atlas for dense screens.** It doubles the cards' memory, and the far trees stay meshes.
- **A setting of its own.** The leaf cards already have one for the same question, and two could disagree at the swap.

## Limits

- The figures above are a model's. No GPU has timed the passes with either count.
- The atlas holds one direction's crown for a cell of the sky. A card twice as tall in drawn pixels can show its flatness sooner, so on a dense screen the swap is easier to see than before.
- A cell of the Island's atlas has 128 texels a side. At two drawn pixels to a CSS pixel, the cypress hands over at 180 drawn pixels, so its card is magnified about 1.4 times and looks softer than its mesh. The other plants hand over at 80 drawn pixels and stay sharp.
