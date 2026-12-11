# D-466: Leaf-card levels that look like their plant

Status: proposed. Built: nothing yet in the engine; the prototype on branch `hiddentao/island-leaf-thinning-prototype` (`3522c2e3d`) did the thinning in the Island's wind material alone. Pending: everything under Decision, the cost runs on the Island and Creek, and the docs.

Summary: A mesh of leaf cards draws fewer of its own cards as it gets smaller on the screen. The engine keeps a share of the cards from the object's size on the screen, shrinks each dropped card away to a point over a band, and grows the kept cards so the crown keeps its cover. Its lower levels are prefixes of one rank order, which switch in only once the shader has shrunk every card they drop. In the prototype, no plant stepped by more than the full leaves' own noise (3.5 to 4.6 points of mass), where the group cards stepped by 8 to 20 points.

## Question

How does a mesh of leaf cards draw fewer triangles as it gets smaller on the screen, with no visible step, with its leaves, outline and cover as the full crown shows them, for any material and from a file or from code?

## Rule

- No step: between two distances 5 m apart, a plant drawn alone changes its covered pixels and its mean luminance by no more than the full leaves change with no levels at all.
- The look: the outline stays within a few pixels of the full crown's, the cover and brightness within a tenth, at every distance up to the far card.
- One value: the share of cards that an object keeps comes from its size on the screen, the same size that picks its levels, so a level switch and the thinning never disagree. A shadow shows the cards that the camera sees.
- No per-plant number where a rule can do the work.

## Data

The prototype's runs, on an Apple M5 Max in headless Chrome for Testing, WebGPU, on the High preset. The card comparison page (`tests/pages/card-pair.html`) drew each Island plant alone, with shadows, every 5 m from 20 m to 300 m, and a script counted the pixels that differ from the sky and their mean luminance. "Points" are points of the full leaves' mass. "Full leaves" draws the full crown at every distance; "group cards" is `ba99672af`; "thinning" is the prototype at a start of 12 pixels, 8 for the cypress.

| Plant | Full leaves, largest mass step | Thinning against full leaves | Group cards against full leaves |
| --- | --- | --- | --- |
| Stone pine | 4.5% | 4.6 points, 1.8 luminance | 8.1 points, 4.1 luminance |
| Olive | 5.0% | 3.5 points, 1.5 luminance | 20.0 points, 4.3 luminance |
| Holm oak | 3.8% | 7.3 points (one noisy frame of the full leaves), 1.6 luminance | 3.8 points, 1.6 luminance |
| Cypress | 2.9% | 4.2 points, 1.5 luminance | 9.3 points, 1.6 luminance |
| Oleander, up to its far card at 70 m | 6.7% | within 2% | 6.5 points, 7.4 luminance |

The Island's road drive, 72 s from route time 130 s, at 1,600 by 900 pixels, read from the demo's statistics every 2 s:

| Version | Triangles a frame | GPU time, mean (90th percentile) |
| --- | --- | --- |
| Full leaves, two runs | 26.0 M / 25.9 M | 11.8 (17.0) / 12.6 (17.1) ms |
| Thinning from 12 pixels, two runs | 23.9 M / 24.0 M | 9.6 (13.1) / 12.5 (18.1) ms |
| Thinning from 20 pixels | 17.5 M | 11.9 (19.6) ms |
| Group cards, two runs | 12.8 M / 12.8 M | 7.1 (8.4) / 8.1 (8.6) ms |

Other sessions shared the GPU, so the same build varied by up to two times between runs. The triangle counts repeat to within 1%.

The cards' size against the crown's, from the pinned Island files: the median card's size over the middle of the crown box's three sides.

| Plant | Cards | Median card | Crown box | Ratio |
| --- | --- | --- | --- | --- |
| Cypress | 1,743 | 0.85 m | 3.8 x 14.1 x 3.8 m | 0.22 |
| Oleander | 320 | 0.47 m | 2.5 x 2.7 x 2.5 m | 0.19 |
| Stone pine | 701 | 1.48 m | 12.3 x 3.7 x 12.6 m | 0.12 |
| Olive | 520 | 0.86 m | 8.1 x 4.1 x 7.7 m | 0.11 |
| Holm oak | 1,318 | 1.02 m | 10.3 x 7.2 x 9.5 m | 0.11 |

## Look

Thinning looks better: it keeps the full crown's look out to the far card with no step, where the group cards step at their switches and look lighter and blurrier. The group cards cost less, by about half the triangles and 2.5 to 4.5 ms of GPU time in the cleanest runs. Hard rule 40 takes the better look; the cost runs below find the cheapest thinning that keeps it.

## Decision

**The rank.** A tool finds the cards of a mesh: the pieces of triangles that share vertices, each a quad, a folded quad or a tent of four triangles. It orders them by farthest-point sampling over their middles: the first card is the one nearest the middle of the cards' box, and each next card is the one farthest from every card before it. Every leading share of the order then spreads evenly over the crown. The order is exact and fast: a grid of the middles and a heap of each card's distance to the ranked set, where a new card updates only the cards within the largest distance left, which takes about n log n steps in place of the prototype's n squared. The pieces that are not cards, such as a pine's needle pads or a branch, rank first and stay at every share.

**The record.** Each vertex holds a card record of four values: the card's anchor and its rank, the card's place in the order over the card count. The anchor lies outward of the card's middle, away from the crown's middle, by half the card's reach, and no farther than keeps the card's middle from passing the crown's middle at the largest growth. The direction is measured in the crown box's own proportions, so a column's cards pull toward its axis. Each mesh also holds the median card size and its floor, the least share it keeps.

**The thinning, in the vertex shader.** With `k` the object's keep share and `r` the vertex's rank:

- A card ranked past `k` shrinks over a band: `keep = 1 - smoothstep(k, k / 0.7, r)`.
- The cards still drawn cover a share `drawn = min(1, k + 0.3714 (min(k / 0.7, 1) - k))`, and every card grows by `grow = keep / sqrt(drawn)`.
- The vertex moves to `anchor + (position - anchor) * grow`.

Growing about the anchor moves a grown card's middle toward the crown's middle by half its extra reach, as the prototype's pull of one half does, so the outline holds. A dropped card shrinks to its anchor, inside its own reach. A piece that is not a card holds its own position as anchor and rank 0, so it never moves. A material's own vertex offset, such as the wind, adds to the thinned position and reads the vertex as the mesh holds it.

**The keep share, in the Rust core.** The level rule (`null3d_core::levels`) turns the object's error distance into the error that spans the threshold's pixels there, `E = distance * bias / (scale * factor)`, where the factor holds the render height, the field of view, the render scale and the governed `lodThreshold`. The keep share is `k = clamp((size / (start * E))^2, floor, 1)`, with `size` the median card and `start` the new quality setting `cardThinning`: the pixels that a median card spans, at a threshold of one pixel, where thinning starts. A median card then spans `start` times the threshold's pixels from there on, and the kept cards per pixel of crown stay even. A start of 0 turns thinning off. The prototype's start of 12 pixels is the first setting the cost runs try.

**The levels.** The card step sorts the triangles by rank. Each lower level keeps a leading share `s` of the cards, from 70%, 50%, 35%, 25%, 18%, 12.5% and 9% down to the mesh's floor, and draws the base mesh's own vertices. A level's switch is a new kind beside error, distance and coverage: it draws while `k <= 0.7 s / 1.03^2`, so the shader has already shrunk every card the level drops, and the switch changes no pixel. The rule turns that into a switch distance, `size * 1.03 / sqrt(0.7 s) * scale * factor / (bias * start)`, so the culling compares it with the error distance as it compares an error level's. Card levels never fade. Each level's index list in a file reads the start of the base mesh's own, so the levels add no bytes to the file.

**Where it runs.** The keep share comes from the same error distance and in the same pass that picks the copy's level: in `crates/null3d-core/src/culling.rs` for the copies that the CPU culls and the direct path, and in `cull.wgsl` for the copies that the GPU culls, as that shader picks their levels today. A test holds the two equal. Each copy carries its share to the vertex shader in its record: on WebGPU in the joint word of the instance record, which a thinned build never skins with, and on WebGL2 as the second word of the copy's pair in the index list, as a fading level carries its fade.

**The shader builds.** A new permutation bit, `CARDS`, adds the record's attribute and the thinning. It takes the value of `DEPTH_MULTISAMPLED`, which no mesh template lists, as D-156 allows. The mesh templates of the shading (lit, standard maps, unlit), the casters and the prepass, motion, picking, and the outline and tone masks list it; so does the template of custom materials. `CARDS` builds only with `ALPHA_MASK`, since every leaf card cuts out, and never with skins, morph targets, index-read instances, transmission, weighted blending, layers, displacement, parallax or bump. Its builds load on first use, as transmission's do, so a page without card meshes downloads none of them. A pair whose build cannot take the bit, such as a blended material or a debug view, draws the full mesh at every distance, unthinned.

**Shadows.** A light's view picks each thinned copy's level and keep share with the camera's rule, from the camera's factor and position, which its culling parameters carry. Its own rule still hides a copy too small for its map. A far cascade that keeps its layer for its interval holds the shares of its last draw: 2 to 4 frames on the presets. At 20 m/s, 4 frames at 60 frames a second, 94 m away, where the first plant starts to thin, a share changes by 2.8%, the same lag that the cascade's level picks have today. The measurements check that the lag shows no step.

**Bounds.** The core grows a card mesh's radius when its record arrives: the largest distance from the middle to any vertex at no growth and at the largest growth, `1 / sqrt(floor)`. Every view culls with that radius.

**The floor.** A narrow crown frays when its grown cards are wide against it: the cypress did at a start of 12 pixels. Each mesh's floor holds a grown card under a share of the crown's width: `floor = max(1/16, (card / (0.45 * width))^2)`, with the width the middle of the crown box's three sides. On the Island's plants this keeps 1/16 for the stone pine, olive and holm oak, and gives the cypress about 0.24 and the oleander about 0.17, with no number of their own. The card page sets the 0.45 against the cypress. A per-mesh option is added only if the rule fails there.

**Files.** The asset tool's `--lod` runs the card step on every mesh whose pieces are mostly cards with a cut-out material, after it reorders the vertices and before it quantizes them. It writes the record as the `_CARD` attribute, in the positions' own quantized type, inside a box that holds the anchors too. It sorts the vertices and triangles by rank, writes the prefix levels with `MSFT_lod`, and writes the card size, the floor and each level's share as the `NULL3D_cards` extras of the node. The pieces step and the cache order leave such meshes in rank order. The loader reads `_CARD` and `NULL3D_cards` and keeps them. The Island and Creek builds run the same step on the full leaves, which their Blender scripts now write alone.

**Meshes in code.** `levels: { cards: true }` and `mesh.buildLevels({ cards: true })` rank the cards on the job workers with the same module, give the mesh its card record and rank-sorted triangles under the same mesh, and set the prefix levels. That replaces the planner's card plan, which kept every second card and grew it by the square root of two.

**The cost runs.** On the Island and Creek, against main on the same machine: triangles and GPU time with the start at 12, 16 and 20 pixels, with a band of 0.2 against 0.3, and with prefix shares about a fifth apart against the list above. A finer list draws fewer shrunk triangles: a level now draws up to about 1.8 times the triangles of its share. The record gives the trade-off with figures before a preset value is set.

Rejected:

- **Group cards** (the asset tool's patches of the full crown on a generated picture, `ba99672af`). They cost about half the triangles, but they step by 8 to 20 points at their switches and look lighter and blurrier.
- **The prototype's distance rule in the material.** It thins by distance alone, misses the resolution, render scale and threshold, needs a crown middle and reach per material, and its shadows need the material's own code.
- **The keep share in the vertex shader.** Every build would need the copy's distance and the camera's rule in every light's view; the culling already has both.
- **A record table read by vertex index.** WebGL2 has no storage buffers, and each draw would need the mesh's offset into the table.
- **A start of its own for each plant.** The cypress needed 8 pixels where the others take 12; the floor rule gives it the same protection from its own shape.
- **Flat quads in the lower levels.** They halve the lower levels' triangles, but each switch darkened the crown by 3 to 4 luminance in the prototype, since the fold's shading went.

## Consequences

- `packages/engine/levels/cards.js`, with its types, holds the card finder, the rank, the anchors, the floor and the prefix levels as plain arrays, beside the planner, for the asset tool and the job workers. The planner's card thinning (`thinCards`) goes, and its weld no longer marks lists as cards.
- `crates/null3d-gpu`: a vertex attribute for the card record at location 9, the instance attributes from location 10, and the `CARDS` bit with its apart list.
- `crates/null3d-core`: the keep share and the card switch in the level rule, the camera's factor in a light's rule, the per-copy share in the culling and the direct path, and the grown radius.
- `crates/null3d-render`: card data in each level set, the bit in each pair's keys, the share in each copy's record, and the camera rule in light views.
- `crates/null3d-shaders`: the thinning in `null3d::mesh`, read by every template that lists the bit; the bit in the custom materials' builds; a first-use table for it.
- `packages/engine`: the loader's `_CARD` and `NULL3D_cards`, the `cards` plan on the job workers, and the `cardThinning` quality setting.
- `packages/cli/src/assets/levels.js`: the card step, and the levels with their own positions go.
- `tools/samples/blender/island.py` and `creek.py` write the full leaves alone; the builds run the card step. The Island's stretch of its leaf levels' errors and the Plants in wind demo's hand-made leaf levels go.
- `docs/concepts/lod.md`, `docs/api/geometry.md`, `docs/api/quality.md`, `docs/cli/null3d.md`, `docs/guides/assets-pipeline.md`, `docs/guides/add-ons.md`, `docs/shaders/builtins.md`, `docs/shaders/surface-functions.md` and the `null3d-develop` skill describe the thinning.
- The Island's, Creek's and Plants in wind's pictures and the asset tool's card-level picture are drawn again.
