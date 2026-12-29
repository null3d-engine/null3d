# D-583: Mip levels of cut-out maps that keep their cover

Status: decided. The asset tool and the impostor bake make the levels. The five showcase models with such maps are built again but not published, and the far cards need a new bake in Blender; both wait for the look on a GPU. Task: none.

Summary: The asset tool scales the alpha of each mip level of a leaf map until the material's cutoff keeps the share of the map that it keeps at the full size. The olive's map kept 16% of its texels at the full size and 3% at the 16-pixel level, and now keeps 15% there, at 4% fewer bytes.

## Question

A map of leaves is cut by its alpha. A mip level averages the leaves with the gaps around them, so a small level's alpha falls under the cutoff and the cut drops the leaves. Should the maps' levels keep the cover, and where should that happen?

## Rule

A plant keeps the crown that it shows close up. Leaf-card thinning ([D-470](D-470-look-alike-leaf-card-levels.md)) holds a plant's mass within 10% of its full leaves', so the full leaves must be right first. The change may not thin any plant, may not make files larger, and may not touch blended or packed maps.

## Data

The share of the map that a cutoff of 0.5 keeps at each level, read at 4 by 4 points a texel between the texels, as a GPU reads it. Each cell gives the plain level and the scaled one. The levels are of 1,024-pixel maps, the shade tree's of a 2,048-pixel one, and the flowers' of a 512-pixel one.

| Map | Full size | Level 4 | Level 5 | Level 6 | Level 7 | Bytes |
| --- | --- | --- | --- | --- | --- | --- |
| Olive | 0.163 | 0.151, 0.162 | 0.106, 0.160 | 0.029, 0.150 | 0.000, 0.205 | 147,870 to 142,318 |
| Cypress | 0.267 | 0.264, 0.269 | 0.240, 0.263 | 0.201, 0.271 | 0.068, 0.251 | 148,968 to 147,808 |
| Holm oak | 0.335 | 0.348, 0.337 | 0.357, 0.333 | 0.343, 0.344 | 0.219, 0.383 | 164,729 to 160,138 |
| Stone pine | 0.279 | 0.277, 0.283 | 0.287, 0.268 | 0.269, 0.258 | 0.141, 0.283 | 164,441 to 163,679 |
| Oleander | 0.283 | 0.278, 0.287 | 0.260, 0.284 | 0.228, 0.274 | 0.146, 0.295 | 156,018 to 146,750 |
| Shade tree | 0.203 | 0.196, 0.202 | 0.191, 0.207 | 0.147, 0.197 | 0.121, 0.201 | 552,013 to 514,140 |
| Maples | 0.249 | 0.257, 0.247 | 0.253, 0.239 | 0.214, 0.248 | 0.104, 0.178 | 184,745 to 172,763 |
| Flowers | 0.468 | 0.455, 0.462 | 0.436, 0.451 | 0.376, 0.495 | 0.047, 0.371 | 48,525 to 45,337 |

The crown's mass, from a model on the CPU that draws the plant's own cards with trilinear filtering and a hard cut, at 1,080 rows with cards that thin from 12 pixels.

| Plant, distance | Thinned against full, plain levels | Thinned against full, scaled levels | Thinned crown, scaled against plain |
| --- | --- | --- | --- |
| Olive, 120 m | +10.0% | +1.1% | +52% |
| Olive, 200 m | +54.8% | +2.9% | +53% |
| Olive, 300 m | +76.5% | +2.1% | +45% |
| Holm oak, 200 m | +18.5% | +2.1% | +1% |
| Holm oak, 300 m | +52.4% | +2.3% | +4% |
| Stone pine, 200 m | +7.6% | -1.5% | +4% |
| Stone pine, 300 m | +35.9% | -2.4% | +4% |

The card comparison page drew the olive on a software GPU in WebGL2, on High with shadows, every 10 m from 30 m to 300 m. Each cell gives the crown's mass times distance squared, against the plain levels' at 30 m, which holds level for a plant that does not change:

| Distance | Plain levels, thinned | Scaled levels, full | Scaled levels, thinned |
| --- | --- | --- | --- |
| 30 m | 1.00 | 1.04 | 1.04 |
| 60 m | 0.84 | 1.00 | 1.00 |
| 90 m | 0.64 | 0.98 | 0.98 |
| 120 m | 0.53 | 0.96 | 0.98 |
| 200 m | 0.51 | 0.90 | 0.94 |
| 300 m | 0.52 | 0.84 | 0.91 |

With the scaled levels, thinning stayed within 8.2% of the full leaves at every distance, and moved by at most 2.3 points between neighbors, against the full leaves' own 2.8%. The thinned crown is never heavier than close up, so the growth of the kept cards stays as it is.

The two tables of the crown come from levels that an earlier step count of the same search made; the olive's differ from the final ones by at most 0.008 of the map in the levels that the crown reads.

How the data was produced: `bun tools/samples/cut-levels.ts` on the pinned sample files, and a script that read the files' vertices and decoded levels.

## Look

The scaled levels look right by the figures: the olive keeps its mass from close up to far away, where the plain levels lose half of it by 120 m. The far olive gets visibly fuller, so pictures of both are compared by eye before the new files are published.

## Decision

The asset tool makes the levels ([cut-levels.js](../../packages/cli/src/assets/cut-levels.js)). For each level it resizes the full map, then finds the scale of the alpha at which the cut keeps the full size's share. The share counts points between the texels, since a GPU cuts by the alpha that it mixes there. The colors keep the plain filter.

It applies to a base color map that masked materials alone read, with their lowest cutoff. ETC1S keeps its format: the encoder takes the levels as separate pictures of one Basis file, with one set of codebooks, and the tool writes its data as a KTX2 file. UASTC levels join as the roughness bake's do.

The impostor bake scales the coverage map's level in the same way, so a far card shows the crown that the mesh hands over.

Rejected:

- **Growing the alpha in the shader.** The Creek's pines do it, with a factor chosen by eye for one map. Each plant needs its own number, and every pixel pays for it.
- **UASTC levels for these maps.** The olive's file grows from 148 to 305 KB for the same cover.
- **A lower cutoff.** It fattens the leaves close up and moves the level where they vanish by one.
- **Levels made on the GPU.** The engine makes plain levels for maps that load as PNG. The same scale there needs a count of each level's texels at load. Models carry KTX2 files, so the tool covers them.

## Consequences

- `packages/cli/src/assets/cut-levels.js` holds the measure and the scale; `encoder.js` writes the levels and marks the file with `null3d.alphaCutoff`; `textures.js` finds the maps; `pad` keeps the levels.
- `packages/impostors/src/bake.ts` scales a coverage map's level to its full share.
- `tools/samples/cut-levels.ts` gives a packed sample model such levels where Blender is not at hand. It starts from the stored full size, which changes under 0.1% of the texels' side of the cut.
- The needles of the Creek's pines and of its rim keep their maps, since their material grows the alpha itself. The garden's tufts blend. Ferns, hostas, shrubs, the climbing plants and the Creek's old trees keep their cover already.
- A far crown draws more pixels, so the scenes' times are measured again before the files are published.
- `docs/guides/assets-pipeline.md`, `docs/api/impostors.md` and the `null3d-develop` skill describe the levels.
