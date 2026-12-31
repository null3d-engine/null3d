# D-470: Leaf-card levels that look like their plant

Status: accepted. Built: the rank, the record, the keep share in the Rust core and the culling shader, the card switch, the thinning in every mesh template and in custom materials, the loader's card data, the asset tool's card step, the card plan of meshes made in code, and the Island's and Creek's builds of their full leaves, the docs pages, and the measurements against the prototype's. Card builds come only beside the mask builds, lamp tiles thin by their own texels, a custom material asks only for the mesh attributes that its WGSL reads, and the ranks follow each card's share of the crown's area, which holds every crown's cover without a per-plant value. Pending: the measured cover check against ±5%, the final models with Blender 5.3.1 and their pin, the cost runs on the Island and Creek, and the redrawn pictures. The prototype on branch `hiddentao/island-leaf-thinning-prototype` (`3522c2e3d`) did the thinning in the Island's wind material alone.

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

The engine's runs use the same machine and page, the Island's files from this record's card step, and a start of 12 pixels. The page pins the render scale, turns the governor off and draws every distance in one load. It skips the sky pixels within the final pass's dither, which on WebGL2 alone added about three times the crown's mass. WebGL2 then draws the olive's full leaves within 1% of WebGPU's covered pixels and 7% of its mass, at 220 m and 280 m.

A step is the change between neighbouring distances 5 m apart. A drift is thinning against the full leaves at one distance.

| Plant | Full leaves, largest step: mass, luminance | Thinning against full leaves, largest step | Largest mass drift | Largest cover drift | Triangles at 300 m, full to thinned |
| --- | --- | --- | --- | --- | --- |
| Stone pine | 3.4%, 2.7 | 3.0 points, 2.0 luminance | +7.5% at 245 m | +2.4% at 215 m | 7,158 to 4,878 |
| Olive | 3.5%, 2.7 | 2.6 points, 2.7 luminance | -6.0% at 295 m | -4.6% at 255 m | 5,469 to 1,301 |
| Holm oak | 2.6%, 2.9 | 1.1 points, 1.8 luminance | -2.2% at 295 m | -2.9% at 285 m | 13,239 to 3,642 |
| Cypress | 2.6%, 2.8 | 0.9 points, 1.8 luminance | +7.6% at 280 m | +9.5% at 290 m | 17,969 to 9,342 |
| Oleander, up to its far card at 70 m | 0.8%, 2.3 | 1.6 points, 0.7 luminance | +3.3% at 70 m | +2.9% at 70 m | no level by 70 m |

No plant steps by more than its full leaves' own noise where the Island draws it. Past its far card, the oleander is a crown of under 300 pixels. There it steps by 4.5 points and 9.0 luminance, against its full leaves' 4.5% and 5.8, and covers 12.6% more at 300 m. Its full leaves' flowers fade into the leaves there, and the grown cards keep them pink.

The stone pine's needle mats stay at every share, so its far triangles fall least.

The growth point sets the far crowns' mass. Each trial built the Island's files again and drew each plant every 20 m from 100 m to 300 m. A cell gives the largest drift of thinning's mass from the full leaves', and its distance.

| Growth point | Stone pine | Olive | Holm oak | Cypress | Oleander |
| --- | --- | --- | --- | --- | --- |
| The card's middle | +17.3% at 300 m | +14.1% at 280 m | +15.8% at 300 m | +16.8% at 260 m | not drawn |
| Out along the crown box's ellipsoid, 0.5 of the reach | -5.4% at 300 m | -13.9% at 260 m | -6.6% at 300 m | -4.3% at 200 m | not drawn |
| Straight out, 0.5 of the reach, as the prototype | +5.5% at 240 m | -9.1% at 300 m | -5.2% at 300 m | +5.2% at 280 m | -13.1% at 240 m |
| Straight out, 0.3 of the reach | +8.3% at 300 m | +5.9% at 180 m | +3.0% at 300 m | +9.8% at 300 m | +6.2% at 120 m |
| Straight out, 0.4 of the reach | +6.7% at 300 m | -4.8% at 300 m | -1.5% at 280 m | +7.6% at 280 m | -7.3% at 240 m |

The ellipsoid's rule pointed most cards of a wide, low crown up or down, so the grown cards flattened its top. A larger pull makes the far crown lighter: the prototype's olive drifted +11%, -5% and -20% at 260 m with pulls of 0, 0.5 and 1. A pull of 0.4 straight out gives the smallest worst drift, 7.6%, against 9.8% at 0.3 and 13.1% at 0.5.

The demos' views against main differ in leaf detail alone, at 1,600 by 900 pixels on the High preset; main also lacks this branch's far cards. The Island's road drive at route times 130 s and 165 s differs in 24.1% and 20.1% of its pixels by more than 8 levels. Its mean luminance stays within 0.4 levels. The Creek's opening view differs in 8.9%, within 0.6 levels, and Plants in wind's in 0.1%, with its triangles within 0.2% of main's.

## Look

Thinning looks better: it keeps the full crown's look out to the far card with no step, where the group cards step at their switches and look lighter and blurrier. The group cards cost less, by about half the triangles and 2.5 to 4.5 ms of GPU time in the cleanest runs. Hard rule 40 takes the better look; the cost runs below find the cheapest thinning that keeps it.

## Decision

**The rank.** A tool finds the cards of a mesh: the pieces of triangles that share vertices, each a quad, a folded quad or a tent of four triangles. It orders them by farthest-point sampling over their middles: the first card is the one nearest the middle of the cards' box, and each next card is the one farthest from every card before it. Every leading share of the order then spreads evenly over the crown. The order is exact and fast: a grid of the middles and a heap of each card's distance to the ranked set, where a new card updates only the cards within the largest distance left, which takes about n log n steps in place of the prototype's n squared. The pieces that are not cards, such as a pine's needle pads or a branch, rank first and stay at every share.

**The record.** Each vertex holds a card record of four values: the card's anchor and its rank, the share of the crown's card area that the cards before it and half of it cover, times 65,536 and capped under it. The rank follows area rather than count, so the shader's cover rule holds for each plant: the cards that a share drops cover that share of the crown's area, and the kept cards grow by the root that replaces exactly that area, even where a plant's cards differ in size. The order still comes from the farthest-point rank, so every leading share spreads evenly over the crown. The record takes the vertex attribute that a morphed mesh's morph data takes, at location 8, so a mesh holds one or the other; a `CARDS` bit in the vertex format says which. It is stored as floats, or as whole 16-bit numbers where the positions are quantized, in the positions' own steps. The anchor lies on the line from the crown's middle through the card's middle, outward of the card's middle by 0.4 of the card's reach, and no farther than keeps the card's middle from passing the crown's middle at the largest growth. Each mesh also holds the median card size and its floor, the least share of its card area it keeps.

**The thinning, in the vertex shader.** With `k` the object's keep share and `r` the vertex's rank:

- A card ranked past `k` shrinks over a band: `keep = 1 - smoothstep(k, k / 0.7, r)`.
- The cards still drawn cover a share `drawn = min(1, k + 0.3714 (min(k / 0.7, 1) - k))`, and every card grows by `grow = keep / sqrt(drawn)`.
- The vertex moves to `anchor + (position - anchor) * grow`.

Growing about the anchor moves a grown card's middle toward the crown's middle by 0.4 of its extra reach, so the outline holds. The trials of the growth point in the data set that pull. A dropped card shrinks to its anchor, inside its own reach. A piece that is not a card holds its own position as anchor and rank 0, so it never moves. A material's own vertex offset, such as the wind, adds to the thinned position and reads the vertex as the mesh holds it.

**The keep share, in the Rust core.** The level rule (`null3d_core::levels`) holds a card factor, `cards = height * |p11| / (2 * pixels)`, from the render height, the field of view and the render scale, with `pixels` the new quality setting `cardThinning` times the preset's own `lodThreshold`: the pixels that a median card spans where thinning starts. The governor's raise of the threshold stays out of the factor, so a step of the governor never thins every plant at once; it raises only the other levels' threshold. `pixels` also takes the density of the drawn picture, the pixel ratio times the render scale, from 1 up to the setting `cardPixelRatio`: 1 on Low, 2 on Medium and High, 1 on Ultra. The distance is the camera's distance to the nearest point of the copy's bounding sphere, or 1 for an orthographic camera, whose scale alone sets a card's size. The keep share is `k = clamp((size * scale * cards / (bias * distance))^2, floor, 1)`, with `size` the median card in the mesh's units, `scale` the copy's scale and `bias` its level bias. A median card then spans `pixels` from there on, and the kept cards per pixel of crown stay even. A start of 0 turns thinning off. The prototype's start of 12 pixels is the presets' value until the cost runs set it.

**The levels.** Each lower level keeps a leading share `s` of the ranked cards, from 70%, 50%, 35%, 25%, 18%, 12.5% and 9% down to the mesh's width floor, and draws the base mesh's own vertices with an index list of its own: the triangles of its cards, in the cache order. The base keeps its own order. `s` is the share of the crown's card area that the level's leading cards cover, which their ranks give. A level's switch is a new kind beside error, distance and coverage, with the value `size * 1.03 / sqrt(0.7 s)` in the mesh's units: the level draws once the keep share falls to `0.7 s / 1.03^2`, so the shader has already shrunk every card the level drops, and the switch changes no pixel. Its switch distance is that value times `scale * cards / bias`, which the culling compares with the same nearest-point distance. A copy that draws a level keeps no more than the level's share, so a level that the rule picks for another reason, such as a light's own size rule, never grows cards past what it holds. Card levels never fade.

**Where it runs.** The keep share comes from the same distance and in the same pass that picks the copy's level: in `crates/null3d-core/src/culling.rs` for the copies that the CPU culls and the direct path, and in `cull.wgsl` for the copies that the GPU culls. A test holds the two equal. Each copy carries its share to the vertex shader in its record: on WebGPU in the first-joint word of the instance record, which a thinned build never skins with, and in the CPU's lists as the second word of the copy's pair, which holds a fading level's fade in its low half and the share in its high half.

**The shader builds.** A new permutation bit, `CARDS`, adds the record's attribute and the thinning. It takes the value of `DEPTH_MULTISAMPLED`, which no mesh template lists, as D-156 allows. The mesh templates of the shading (lit, standard maps, unlit), the casters and the prepass, motion, picking, and the outline and tone masks list it; so do custom materials, including those with vertex code of their own, whose code reads the thinned position. `CARDS` never builds with skins, morph targets, the alpha hash, index-read instances, transmission, the weighted layer, the clear coat and sheen, or relief maps. It builds only beside the mask bit (`ALPHA_MASK`), so a card mesh drawn by an opaque material builds no thinning and draws every card whole. A custom material whose WGSL never names alpha has no `CARDS` builds at all: its builds return to 240, and to 273 with a vertex offset. Its builds load on first use, with the first mesh whose cards thin or the first file that holds one, so a page without card meshes downloads none of them. A pair whose build cannot take the bit, such as a blended material or a debug view, draws the full mesh at every distance, unthinned. The bit adds about 10% to the repository's shader builds, 95,481 against 86,444. The shader index that every page downloads at its start names each mix of the card feature with the others, 34 in each language, which adds about 900 bytes after gzip to the WebGL2 start. The split of the combination tables by size ([D-191](D-191-shared-text-split-by-feature-family.md)) pays that back: with both, the pipelined WebGL2 start measures 463,432 bytes after gzip, against 468,058 with the card mixes and one split depth.

**Shadows.** The near cascade of the sun's shadows, the camera and the lenses that read the camera's view pick each thinned copy's level and keep share with the camera's rule, from the camera's factor and position, which its culling parameters carry. A light's own rule still hides a copy too small for its map, and the camera's card levels stop at the mesh's floor. A spot or point light's tile keeps its depth while the camera moves, so it thins by the tile's own texels: a median card starts to thin where it covers `cardThinning` texels of the tile's map. A share that follows the camera would go stale there. A far cascade of the sun's shadows thins by its own texels and a mirror by its own pixels. Each may go below the mesh's floor, down to the crown's width floor, while the kept cards grow so their outer edge moves by about one of its own texels or pixels more. The levels, the bound growth and the figures are in [D-539](D-539-leaf-crowns-below-the-floor-in-far-maps-and-mirrors.md). A far cascade that keeps its layer for its interval holds the shares of its last draw: 2 to 4 frames on the presets. At 20 m/s, 4 frames at 60 frames a second, 94 m away, where the first plant starts to thin, a share changes by 2.8%, the same lag that the cascade's level picks have today. The measurements check that the lag shows no step.

**Bounds.** The core grows a card mesh's bounds when its cards start to thin: the largest distance from the middle to any vertex at no growth and at the largest growth, `1 / sqrt(floor)`. Every view culls with them. A card mesh takes no pieces, since its cards grow past the bounds that pieces hold.

**The floor.** A narrow crown frays when its grown cards are wide against it: the cypress did at a start of 12 pixels. Each mesh's floor holds a grown card under a share of the crown's width: `floor = max(1/16, (card / (0.45 * width))^2)`, with the width the middle of the crown box's three sides. On the Island's plants this keeps 1/16 for the olive and holm oak, and gives the stone pine 0.071, the oleander 0.17 and the cypress 0.24, with no number of their own. On the Creek it keeps 1/16 for every tree and garden tuft but the rim conifer, 0.105. The card page sets the 0.45 against the cypress. A per-mesh option is added only if the rule fails there. The planner and the loader also write the lower card levels down to the width floor, so a far shadow map or a mirror can pick them; the camera's pick stops at the fixed floor.

**Files.** The asset tool's `--lod` runs the card step on every mesh whose one cut-out triangle list is mostly separate cards, after it reorders the vertices and before it quantizes them, and `--no-cards` turns it off. A list counts when its cards, added up, cover the largest face of their box at least 1.25 times: a crown's cards overlap, from about one and a half times for a low clump of broad leaves to 30 times for a dense tree, where a floor, a wall or a fence of separate quads covers it once at most. A blended list, a skinned or morphed mesh, a mesh with levels of its own and a mesh with two card lists keep their cards, and the tool's report names each with its reason. The tool writes the record as the `_CARD` attribute, inside the quantizing box, which holds the anchors too. It writes the prefix levels with `MSFT_lod`: the card list of each level names its own index list, and the mesh's other lists name the base's, which the loader draws whole. Each level also takes an error at which a reader that picks levels by error switches it where the engine does at the default start. The node's `NULL3D_cards` extras hold the card size in the stored units, the floor and each level's share. A card mesh keeps its levels in the file when the tool stages the others. The loader reads `_CARD` and `NULL3D_cards`, makes the card list's mesh thin, and gives its levels their shares. The Island and Creek builds run the same step on the full leaves, which their Blender scripts write alone; a pine's solid needle mats are a node of their own, with their own levels.

**Meshes in code.** `levels: { cards: true }` makes the mesh with a card record, whose anchors are the positions until the plan arrives, and plans its cards on the job workers with the same module. It asks for the `CARDS` builds at once, so they download while the plan runs. The plan writes the record, starts the thinning and sets the prefix levels over the base's vertices. `mesh.buildLevels()` plans a card mesh's cards again; `buildLevels({ cards: true })` refuses a mesh made without them. A card mesh refuses targets, since its record takes their place, and new positions stop its thinning until the next plan. A mesh whose record holds no measured cards, before its plan, after new positions, or when the plan finds none, lists a share of 1 for each copy, so it draws every card whole. That replaces the planner's card plan, which kept every second card and grew it by the square root of two.

**The cost runs.** On the Island and Creek, against main on the same machine: triangles and GPU time with the start at 12, 16 and 20 pixels, with a band of 0.2 against 0.3, and with prefix shares about a fifth apart against the list above. A finer list draws fewer shrunk triangles: a level now draws up to about 1.8 times the triangles of its share. The record gives the trade-off with figures before a preset value is set.

**Dense screens.** A start in device pixels alone keeps a plant's cards to twice the distance on a screen with two device pixels to each CSS pixel, for the same picture to the eye. Counted on the CPU with no occlusion, at 3,024 by 1,720 pixels on High, a start at 24 pixels in place of 12 takes the leaf cards' triangles from 6.1 to 2.8 million in the Island's view over the town, and from 0.98 to 0.50 million in the Creek's view at 90 s. On an M3 Max, the opaque pass of the first view fell from 78.9 to 60.6 ms, and of the second from 42.9 to 39.5 ms. By eye at full size, the round trees and the cypresses look the same, the maples have slightly larger leaves, and the olives look fuller than before. A start at 36 pixels was too coarse, so the ratio stops at 2. The render scale counts in the density: with the pixel ratio alone, a scale of a half on such a screen would thin at twice the angle again. Medium takes High's ratio, since it would draw more cards than High without it. A target of a fixed size and a light's tile count their own texels.

Rejected:

- **Group cards** (the asset tool's patches of the full crown on a generated picture, `ba99672af`). They cost about half the triangles, but they step by 8 to 20 points at their switches and look lighter and blurrier.
- **The prototype's distance rule in the material.** It thins by distance alone, misses the resolution, render scale and threshold, needs a crown middle and reach per material, and its shadows need the material's own code.
- **The keep share in the vertex shader.** Every build would need the copy's distance and the camera's rule in every light's view; the culling already has both.
- **A record table read by vertex index.** WebGL2 has no storage buffers, and each draw would need the mesh's offset into the table.
- **A start of its own for each plant.** The cypress needed 8 pixels where the others take 12; the floor rule gives it the same protection from its own shape.
- **Flat quads in the lower levels.** They halve the lower levels' triangles, but each switch darkened the crown by 3 to 4 luminance in the prototype, since the fold's shading went.

## Consequences

- `packages/engine/levels/cards.js`, with its types, holds the card finder, the rank, the anchors, the floor and the prefix levels as plain arrays, beside the planner, for the asset tool and the job workers. The planner's card thinning (`thinCards`) goes, and its weld no longer marks lists as cards.
- `crates/null3d-gpu`: the card record at location 8 under the `CARDS` vertex format bit, and the `CARDS` permutation with its apart list.
- `crates/null3d-core`: the keep share and the card switch in the level rule, the camera's factor in a light's rule, the per-copy share in the culling and the direct path, and the grown bounds.
- `crates/null3d-render`: card data in each level set, the bit in each pair's keys, the share in each copy's record, and the camera rule in light views.
- `crates/null3d-shaders`: the thinning in `null3d::mesh`, read by every template that lists the bit; the bit in the custom materials' builds; a first-use table for it.
- `packages/engine`: the loader's `_CARD` and `NULL3D_cards`, the `cards` plan on the job workers, and the `cardThinning` quality setting. The core's level copies, which only the old card levels used, go.
- A custom material built from the standard material's template asks only for the mesh attributes that its WGSL reads: a mesh without texture coordinates draws with it when the shader never names them, where the renderer once dropped the draw in silence. A cut-out shader, or one that names the coordinates, still asks for them.
- `packages/cli/src/assets/levels.js`: the card step and its `--no-cards` option.
- `tools/samples/blender/island.py` and `creek.py` write the full leaves alone; the builds run the card step. The Island's stretch of its leaf levels' errors and the Plants in wind demo's hand-made leaf levels go.
- `docs/concepts/lod.md`, `docs/api/geometry.md`, `docs/api/quality.md`, `docs/cli/null3d.md`, `docs/guides/assets-pipeline.md`, `docs/guides/add-ons.md`, `docs/shaders/builtins.md`, `docs/shaders/surface-functions.md` and the `null3d-develop` skill describe the thinning.
- The Island's, Creek's and Plants in wind's pictures and the asset tool's card-level picture are drawn again.
