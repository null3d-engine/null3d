# D-557: Mip levels of cut-out maps that keep their cover

Status: decided. The asset tool and the impostor bake make the levels. Task: none.

Summary: The asset tool scales the alpha of each mip level of a leaf map up. The material's cutoff then keeps the share of the map that it keeps at the full size. The olive's map kept 16% of its texels at the full size and 3% at the 16-pixel level. It now keeps 16% there, at the same size of file.

## Question

A map of leaves is cut by its alpha. A mip level averages the leaves with the gaps around them. So a small level's alpha falls under the cutoff, and the cut drops the leaves. Should the maps' levels keep the cover, and where should that happen?

## Rule

A plant keeps the crown that it shows close up. Leaf-card thinning ([D-470](D-470-look-alike-leaf-card-levels.md)) holds a plant's mass within 10% of its full leaves', so the full leaves must be right first. The change may not thin any plant. No material may lose a texel that a plain level shows, whatever its cutoff and whatever else reads the map. It may not make files clearly larger, and may not touch blended or packed maps.

## Data

The share of the map that a cutoff of 0.5 keeps at each level, read back from the encoded file. The share counts 4 by 4 points a texel between the texels, as a GPU reads them. Each cell gives the plain level, then the new one. The levels are of 1,024-pixel maps. The shade tree's are of a 2,048-pixel map, and the flowers' of a 512-pixel one.

| Map | Full size | 64 px | 32 px | 16 px | 8 px | 4 px | 2 px | Bytes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Olive | 0.16 | 0.15, 0.16 | 0.11, 0.16 | 0.03, 0.16 | 0.00, 0.19 | 0.00, 0.16 | 0.00, 0.12 | 147,870 to 148,874 |
| Cypress | 0.27 | 0.26, 0.27 | 0.24, 0.25 | 0.20, 0.27 | 0.07, 0.27 | 0.00, 0.26 | 0.00, 0.25 | 148,968 to 148,011 |
| Holm oak | 0.34 | 0.35, 0.35 | 0.36, 0.36 | 0.34, 0.35 | 0.22, 0.31 | 0.00, 0.42 | 0.00, 0.25 | 164,729 to 164,305 |
| Stone pine | 0.28 | 0.28, 0.28 | 0.29, 0.27 | 0.27, 0.29 | 0.14, 0.27 | 0.00, 0.24 | 0.00, 0.25 | 164,441 to 163,619 |
| Oleander | 0.28 | 0.28, 0.28 | 0.26, 0.28 | 0.23, 0.28 | 0.15, 0.27 | 0.00, 0.30 | 0.00, 0.31 | 156,018 to 156,010 |
| Shade tree | 0.20 | 0.19, 0.20 | 0.15, 0.20 | 0.12, 0.20 | 0.03, 0.25 | 0.00, 0.14 | 0.00, 0.25 | 552,013 to 545,613 |
| Flowers | 0.47 | 0.46, 0.47 | 0.46, 0.46 | 0.44, 0.45 | 0.38, 0.46 | 0.05, 0.47 | 0.00, 0.44 | 48,525 to 48,142 |
| Maples | 0.25 | 0.26, 0.26 | 0.25, 0.24 | 0.21, 0.25 | 0.10, 0.25 | 0.00, 0.28 | 0.00, 0.25 | 184,745 to 184,862 |

The last level is one texel, which shows nothing here. The color of a level's leaf is the mean of the leaves alone.

The crown's mass comes from a model on the CPU. It draws the plant's own cards with the files' levels, trilinear filtering and a hard cut, at 1,080 rows with cards that thin from 12 pixels. The table gives mass times distance squared, against the plain levels' at 30 m. That value holds level for a plant that does not change:

| Plant, distance | Plain levels, full | Plain levels, thinned | New levels, full | New levels, thinned |
| --- | --- | --- | --- | --- |
| Olive, 30 m | 1.00 | 1.00 | 1.03 | 1.03 |
| Olive, 60 m | 0.90 | 0.90 | 1.02 | 1.02 |
| Olive, 120 m | 0.63 | 0.69 | 1.03 | 1.04 |
| Olive, 200 m | 0.45 | 0.70 | 1.04 | 1.05 |
| Olive, 300 m | 0.40 | 0.71 | 1.05 | 1.03 |
| Holm oak, 200 m | 0.82 | 0.98 | 0.94 | 0.99 |
| Holm oak, 300 m | 0.63 | 0.95 | 0.95 | 0.98 |
| Stone pine, 200 m | 0.88 | 0.94 | 1.02 | 0.99 |
| Stone pine, 300 m | 0.75 | 1.01 | 1.11 | 1.06 |

The card comparison page drew the plants on a software GPU in WebGL2, on High with shadows, every 10 m from 30 m to 300 m. With the new levels, against each plant's own full leaves at 30 m:

| Distance | Olive, full leaves | Olive, thinned | Holm oak, full leaves | Holm oak, thinned |
| --- | --- | --- | --- | --- |
| 60 m | 0.97 | 0.97 | 0.95 | 0.95 |
| 90 m | 0.95 | 0.95 | 0.93 | 0.94 |
| 120 m | 0.94 | 0.96 | 0.91 | 0.95 |
| 150 m | 0.94 | 0.96 | 0.90 | 0.95 |
| 200 m | 0.89 | 0.91 | 0.85 | 0.92 |
| 250 m | 0.87 | 0.91 | 0.84 | 0.92 |
| 300 m | 0.86 | 0.90 | 0.83 | 0.90 |

Against the full leaves at the same distance, the thinned olive is at most 4 % heavier, and the thinned holm oak at most 10.4 %, at 260 m. The leaf-card thinning allows 10 %, so the holm oak misses it by 0.4 points there. From 180 m to 300 m its share climbs slowly, so this is no noise. There the full holm oak has lost a sixth of its mass, and the thinned one a twelfth. So the thinned crown is the nearer of the two to the crown at 30 m.

The thinning test also bounds each step of that share by the full leaves' own largest step, with the olive alone. From 250 m to 260 m in WebGL2, the olive's share fell by 0.0332, and the bound was 0.0318. There the full crown rose by 1.1 % and the thinned one fell by 2.2 %, and each is an ordinary step for its crown. WebGPU, compatibility mode, and WebGL2 at a pixel ratio of 2 stayed inside their bounds over 180 m to 300 m. No GPU has drawn the test yet.

Maps made of even leaves test the scale itself. The share of its goal that the lowest level over 8 texels keeps, before and after the encode:

| Map | Before | UASTC | ETC1S |
| --- | --- | --- | --- |
| Twigs, 512 px | 1.00 | 0.99 | 0.75 |
| Twigs, 1,024 px | 1.00 | 0.99 | 0.82 |
| Needles, 512 px | 1.00 | 0.97 | 0.68 |
| Needles, 1,024 px | 1.00 | 0.98 | 0.71 |

How the data was produced: `bun tools/samples/cut-levels.ts` on the pinned sample files, a script that read the files' vertices and decoded levels, and `tests/pages/card-pair.html` with its `sweep` option.

## Decision

The asset tool makes the levels ([cut-levels.js](../../packages/cli/src/assets/cut-levels.js)). For each level it resizes the full map, then finds the scale of the alpha at which the cut keeps the full size's share. The share counts points between the texels, since a GPU cuts by the alpha that it mixes there.

- **The scale never falls under 1.** A plain level can keep more than the full size does, as a cloth with small holes. A scale under 1 would then bring its alpha down to the cutoff, where rounding clears whole levels. So such a level stays as it is.
- **Each cut counts with its own cutoff.** The engine cuts the map's alpha times the alpha of the base color factor, so the map itself is cut at the cutoff over that factor. When several materials read a map, each gives a scale and the largest one counts. The others then show a little more, and none shows less.
- **A level moves clear of the cutoff.** A texture format moves a stored alpha by up to about six steps of 255. A mostly solid level whose cover hangs on that range moves up by it. One that shows under three quarters of its goal and would fill up within it moves down. A level that meets its goal stays, since every texel of an even map lies in that range, and a step down would clear half of its leaves.
- **The levels of 8 texels and less gain contrast.** ETC1S spreads its error over blocks of 16 texels, and such a level holds one to four blocks. With alpha near the cutoff, the holm oak's 4-pixel level filled to twice its share, and the olive's went empty. So the alpha moves away from the cutoff, by twice as much at 8 by 8 texels and four times more at each level below. The mix between two texels meets the cutoff in the same place, so the shape stays. The leaves of those levels have harder edges and full alpha. A map with several cutoffs gets no contrast, since it would push alpha past one of them.
- **A shrunk map keeps its source's share.** `--max-texture-size` averages leaves with gaps too, so the goal comes from the map before it shrinks.
- **A clear texel keeps the map's color.** It takes the plain average of the colors there. A mix of two texels at a leaf's edge then meets no black.

It applies to a base color map that masked materials alone read. ETC1S keeps its format: the encoder takes the levels as separate pictures of one Basis file, with one set of codebooks, and the tool writes its data as a KTX2 file. UASTC levels join as the roughness bake's do.

`--plain-cut-outs` names the materials whose maps keep plain levels. A shader that grows the alpha of small levels itself needs it, as the grown leaves would otherwise count twice. The sample build names the needles of the Creek's pines and of the garden's rim, whose material does so.

The impostor bake scales the coverage map's level in the same way, so a far card shows the crown that the mesh hands over.

Rejected:

- **Growing the alpha in the shader.** Each plant needs its own number, chosen by eye, and every pixel pays for it.
- **UASTC levels for these maps.** The olive's file grows from 148 to 305 KB for the same cover.
- **A lower cutoff.** It fattens the leaves close up and moves the level where they vanish by one.
- **Levels made on the GPU.** The engine makes plain levels for maps that load as PNG. The same scale there needs a count of each level's texels at load. Models carry KTX2 files, so the tool covers them.
- **A scale for each part of an atlas.** The tool cannot tell which texels belong to one leaf. An atlas takes one scale, so thin leaves beside dense ones still fade first.
- **A rule for strict patterns.** Every texel of a small level of a regular fence or lace holds the same alpha, so it shows whole or not at all.
- **The alpha of vertex colors in the cutoff.** It changes from vertex to vertex, so no one share holds for it.

## Consequences

- `packages/cli/src/assets/cut-levels.js` holds the measure and the scale. `encoder.js` writes the levels and marks the file with `null3d.alphaCutoff`, `textures.js` finds the maps, and `pad` keeps the levels.
- `packages/impostors/src/bake.ts` scales a coverage map's level to its full share.
- `tools/samples/cut-levels.ts` gives a packed sample model such levels where Blender is not at hand. It starts from the stored full size, which changes under 0.1% of the texels' side of the cut.
- A far crown draws more pixels than with plain levels.
- An app that raises a cutoff at run time cuts more than the levels were made for, as with plain levels. In the levels of 8 texels and less, the contrast makes that step sharper.
- `docs/guides/assets-pipeline.md`, `docs/api/impostors.md` and the `null3d-develop` skill describe the levels.
