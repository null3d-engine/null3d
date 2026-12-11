# Leaf thinning prototype: Island trees

S = `/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad`

## Summary

Each tree now keeps its own leaf cards at every distance. As a tree gets smaller on screen, cards drop out one at a time, and the cards that stay grow to keep the crown's cover. Each card shrinks away over about a fifth of the distance, so no card pops. The mesh levels are cut-down copies of the same card list. The engine switches to one only after the shader has already shrunk every card it drops, so a level switch changes no pixel.

- Smoothness: thinning adds no step larger than the full leaves' own frame-to-frame noise. Measured against the full leaves, the trees' largest mass steps are 3.5 to 4.6 points, apart from the holm oak's 7.3, which comes from one noisy frame of the full leaves. The group-card build steps by 8 to 20 points at its switches (olive 20, cypress 9, stone pine 8).
- Look: single trees and groves look close to the full leaves out to the far-card switch. The group cards look lighter and blurrier.
- Cost: on the road drive, thinning draws 24.0 M triangles a frame, the full leaves 26.0 M and the group cards 12.8 M. The group cards also took 2.5 to 4.5 ms less GPU time in the cleanest runs. Thinning keeps every card until a card is 8 to 12 pixels wide, at 90 to 160 m, while the group cards switch at 86 m. A 20 px start brings thinning to 17.5 M triangles, with a coarser look past 200 m.
- Cover at a distance: through the Island's wind material, full crowns keep 107 to 126% of their near cover out to 3 times the distance where they are 100 px wide. A plain cut-out keeps only 1 to 2% there. Cover-keeping mips add 3 to 42% on top of the wind material's boost, which overshoots, so thinning should use one or the other, not both.
- Hand-over to the far picture card: this is now the largest step that is left, in every version. The far card has 12 to 42% less dark mass than the crown it replaces. Thinning does not cause that step and does not fix it.

## What I built

1. **Build.** In my copy, the Island build writes the full leaves with no lower leaf levels: no group cards. It still bakes the far picture cards (`tools/samples/blender/island.py`).
2. **Ranking, at load time.** `examples/lib/leaf-thinning.ts` (new) does this once for each plant:
   - It reads the leaf mesh back from the engine.
   - It finds each card: the triangles that share vertices.
   - It ranks the cards with farthest-point sampling over their middles. Each next card is the one farthest from all cards ranked before it. Every leading share of the order therefore spreads evenly over the crown, with no clumps.
   - It sorts the vertices and triangles by rank. It writes each card's middle and rank into the mesh's 4-float vertex record, which the shader reads as `input.vertexRecord`.
   - It builds one mesh, plus lower levels that keep the first 70, 50, 35, 25, 18, 12.5 and 9% of the triangles. The levels share the base mesh's vertices through `geometry.fromLevel`.
3. **Shrink and grow, in the wind material's vertex code** (`examples/lib/sway.ts`):
   - Keep fraction: k = clamp((start / distance)², floor, 1). "distance" is the distance from the camera to the near side of the crown's bounding sphere, divided by the tree's scale. "start" is the distance where a median card spans a set number of pixels: 12 px, or 8 px for the cypress. So the number of kept cards per pixel of crown stays constant. The floor is 1/16.
   - Shrink: a card whose rank is between k and k / 0.7 shrinks to its own middle on a smooth curve. Cards ranked past k / 0.7 have zero size.
   - Grow: kept cards grow about their middles by 1/√(the share still drawn). Each grown card also moves toward the crown's middle by half of its extra reach ("pull 0.5"), so the outline does not swell. Pull 0 made the crowns too heavy, and pull 1 made them too light (see the tuning records under "Pictures").
   - Wind sway is added after this, as before.
4. **Shadows.** The engine runs the material's vertex function in its shadow-caster build. So the shadow cards shrink and grow with the drawn cards, and the shadow passes use the camera's distance for levels. No engine change was needed.
5. **Fewer triangles.** Each lower level switches in at start / √(share × 0.7) × 1.03. At that distance the shader has already shrunk every card past the level's share to nothing, so the cut changes no pixel. The level switches have no fade band.
6. **Far picture card.** This is unchanged. Trees hand over at 260 m on High and the oleander at 70 m, with the Island's four groups spread ±6%. `?fade=on` turns the engine's dithered band back on for this hand-over. Island turns the band off by default, and so does this prototype.

### Page options (Island demo and the card comparison page)

| Option | Effect |
|---|---|
| (default) | Thinning is on in the Island demo. |
| `?thin=off` | The full leaves at every distance (the Island demo). |
| `?thin=on` | Thinning on the card comparison page. |
| `?thinpx=N` | The card width in pixels where thinning starts. The default is 12, and 8 for the cypress. |
| `?pull=X` | How far grown cards move inward, from 0 to 1. The default is 0.5. |
| `?floor=X`, `?band=X` | The card comparison page only: the lowest keep share and the shrink band. |
| `?fade=on` | The dithered band at the hand-over to the far card (the Island demo). |
| `?src=7302` (Island) or `?src=http://localhost:7302` (card page) | Loads the plant files from another server, such as the group-card build, for a comparison with the same code. Use `&thin=off` with it in the Island demo. |
| `?still` | Holds the Island camera at the route time `?at=`. |
| `?reach=2.2` | The card page only: stretches the level errors the way the Island's High preset does, so the group-card levels switch where they do in the demo. |
| `?cover=wind` or `?cover=unlit` | The card page only: the leaves alone, black and unlit on a white sky, through the wind material or the engine's plain cut-out. |
| `?leafmap=plain` or `?leafmap=cover` | The card page only: draws the leaves with a leaf map from `tests/pages/cover/` in place of the file's own. |
| `?figures=on` | The card page only: logs the frame's mean triangles and draw calls every 30 frames. |

### Files changed in my copy

The copy is `$S/preview-thin`, based on `ba99672af`. Its branch `hiddentao/island-leaf-thinning-prototype` holds the prototype (commit `ba9eb7ab1`) and the cover-measure changes with these notes in `.prototype-notes/` (commit `3522c2e3d`), both pushed. The full diff against `ba99672af`, with the new files, is in `$S/leaf-thin.patch` (31 files, the notes and the binary maps left out). Before my own changes, I copied these files from the main worktree as you asked: build.ts, common.py, island.py, packages.ts, bake.ts, card-groups.js and .d.ts, planner.js, the engine's package.json, levels.js, card-levels.js, textures.js, report.js and blender-models.ts. I also copied trees.ts, card-pair.ts and the card-pair sketch, so that my starting point matches the group-card preview.

My own changes:

| File | Change |
|---|---|
| `tools/samples/blender/island.py` | No group-card levels for the leaves. The wood keeps its levels, and the far-card bake is unchanged. |
| `tools/samples/manifest.json` | The sample hashes of the new build, written by the mirror script. |
| `packages/engine/src/scene/mesh-read.ts` (new), `packages/engine/src/index.ts` | `readMeshArrays(mesh)` reads a loaded mesh's arrays back from the core. It uses the internal level-planning read. |
| `examples/lib/leaf-thinning.ts` (new) | Card finding, ranking, sorting, the vertex record, and the lower levels. |
| `examples/lib/sway.ts` | The thinning vertex code, the thinning settings, and a second complete shader text. |
| `examples/lib/blender-models.ts` | Passes the thinning settings to the wind material. |
| `examples/showcase/island/trees.ts` | Thins each plant's leaves at load. The band fade is turned off unless `?fade=on`. |
| `examples/showcase/island/models.ts` | The per-plant pixel threshold (cypress 8 px). The plant files can come from another server. |
| `examples/showcase/island/sketch.ts` | The `?thin`, `?thinpx`, `?pull`, `?fade`, `?src` and `?still` options. |
| `tests/pages/card-pair.ts`, `tests/pages/sketches/card-pair-sketch.ts` | Thinning and its tuning options, `?src`, `?reach`, `?cover`, `?leafmap` and `?figures`, and a log line with each plant's cards, start distance, level distances and ranking time. |
| `examples/lib/sway.ts`, `examples/lib/blender-models.ts` (cover view) | A setting that draws the wind material black and matte, for the cover measure. |
| `packages/cli/src/assets/encoder.js`, `encoder-pool.js`, `packages/engine/levels/card-groups.js` and `.d.ts` | Taken unchanged from branch `hiddentao/island-tree-lod-group-cards-wip` (`84a1f8ed2`): the encoder's cover-keeping mip path. Its tests (`encoder`, `padding-model`, `levels` and `card-levels`, with `tests/lib/cutout-cover.ts`) came with it: 54 pass. |
| `tests/pages/cover/*.ktx2` (new, binary, not in the patch) | The olive's and the stone pine's leaf maps encoded again, with ordinary and with cover-keeping mips. `$S/make-cover-maps.ts` writes them again. |

### How to run it

The dev server on port 7303 serves this copy, and the owner uses it now. To start it again:

```
cd /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/preview-thin && NULL3D_HTTPS=0 NULL3D_PORT=7303 NULL3D_SAMPLES_DIR=/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/thin-samples bun run dev
```

- Demo: `http://localhost:7303/examples/index.html?demo=island&preset=high`. Add `&thin=off` for the full leaves, or `&thin=off&src=7302` for the group-card build's plants. Port 7302 must be running for the last one.
- One plant: `http://localhost:7303/tests/pages/card-pair.html?mode=mesh&kind=olive&dist=200&shadows=on&preset=high&thin=on`.

## Smoothness

**Method.** Each plant stands alone on the card comparison page at 20 to 300 m, in 5 m steps. Shadows are on, the preset is High, and the camera is tilted 8°. I measured 285 points for each version (`$S/thin-sweep.ts`).
- **Mass** is the sum of each pixel's darkness against the sky. Mass × distance² is flat for a plant that does not change.
- **Luminance** is the mean brightness of the pixels the plant covers.
- Full leaves only: port 7303 with no thinning. **Thinning:** port 7303 with `thin=on`. **Group cards:** the group-card build's plant files, served by port 7302 and loaded into the same page with `src=` and `reach=2.2`. I checked that its levels switch at the demo's distances on High.
- "Against full leaves" divides each version's mass by the full leaves' mass at the same distance, and subtracts the full leaves' luminance. This removes the steps that all three versions share: the wood's levels and a shadow change near 190 m that is also in the full leaves.

The data is in `$S/sweep/{full,thin,groups}.jsonl`. The table comes from `$S/sweep-report.py` and is also in `$S/sweep/table.md`.

![mass and luminance against distance](thin-shots/sweep-plot.png)

`$S/thin-shots/sweep-plot.png`: each plant's mass × distance² as a share of the full leaves' median (left), and its luminance (right).

Mass steps are in % of the neighbours' mean. Luminance is on a 0 to 255 scale. "pts" are points of the share of the full leaves' mass.

| Plant | Version | Largest mass step | at | Largest luminance step | at | Against full leaves: largest mass step | Against full leaves: largest luminance step |
|---|---|---|---|---|---|---|---|
| Stone pine | Full leaves only | 4.5% | 250-255 m | 3.2 | 185-190 m | - | - |
| Stone pine | Thinning | 4.1% | 200-205 m | 3.6 | 185-190 m | 4.6 pts (255-260 m) | 1.8 (260-265 m) |
| Stone pine | Group cards | 6.9% | 230-235 m | 4.1 | 200-205 m | 8.1 pts (230-235 m) | 4.1 (200-205 m) |
| Olive | Full leaves only | 5.0% | 185-190 m | 2.0 | 180-185 m | - | - |
| Olive | Thinning | 4.7% | 45-50 m | 2.3 | 185-190 m | 3.5 pts (255-260 m) | 1.5 (170-175 m) |
| Olive | Group cards | 24.1% | 200-205 m | 4.2 | 200-205 m | 20.0 pts (200-205 m) | 4.3 (200-205 m) |
| Holm oak | Full leaves only | 3.8% | 190-195 m | 2.6 | 190-195 m | - | - |
| Holm oak | Thinning | 4.2% | 295-300 m | 2.5 | 190-195 m | 7.3 pts (295-300 m) | 1.6 (255-260 m) |
| Holm oak | Group cards | 3.4% | 185-190 m | 2.6 | 190-195 m | 3.8 pts (290-295 m) | 1.6 (85-90 m) |
| Cypress | Full leaves only | 2.9% | 200-205 m | 2.8 | 190-195 m | - | - |
| Cypress | Thinning | 4.0% | 190-195 m | 3.4 | 185-190 m | 4.2 pts (195-200 m) | 1.5 (205-210 m) |
| Cypress | Group cards | 6.8% | 200-205 m | 3.1 | 185-190 m | 9.3 pts (200-205 m) | 1.6 (225-230 m) |
| Oleander | Full leaves only | 6.7% | 190-195 m | 3.7 | 215-235 m | - | - |
| Oleander | Thinning | 10.5% | 265-270 m | 3.2 | 220-225 m | 5.2 pts (80-85 m) | 4.2 (210-215 m) |
| Oleander | Group cards | 9.0% | 260-265 m | 3.9 | 290-295 m | 6.5 pts (215-235 m) | 7.4 (215-235 m) |

How to read it:
- The noise floor: the full leaves change by up to 3 to 7% of mass and 2 to 4 luminance between neighbouring distances, with no leaf levels at all. That is pixel sampling at small sizes, plus the shared shadow change near 190 m. A step at or below that size cannot be seen as a step.
- Thinning: against the full leaves, the stone pine, olive and cypress stay within 3.5 to 4.6 points, which is inside that noise. The holm oak's largest, 7.3 points at 295-300 m, comes from one frame of the full leaves that reads 3% high. Its luminance stays within 1.5 to 1.8 of the full leaves step to step. No step lines up with a level switch. The holm oak's first switch at about 168 m, checked every 2 m, keeps its luminance at 27.5 to 28.4.
- Group cards: they step where their levels switch:
  - olive: 20 points at 200-205 m, and the crown gets brighter by 8 luminance;
  - cypress: 9 points at 200 m;
  - stone pine: 8 points near 90 m and again at 230 m.
  The holm oak's group cards switch with no clear mass step.
- Slow drift: thinned crowns drift slowly from the full leaves past the start distance, with no step:
  - holm oak: 2 to 4% less mass past 200 m;
  - cypress: 2 to 4% more mass past 220 m;
  - stone pine: about 3% more mass past 220 m;
  - olive: about 1.5 luminance darker between 100 and 190 m.
- Oleander: it hands over to its far card at 70 m on High, so only 35-70 m matters in the demo. There, thinning stays within 2% of the full leaves. Past 100 m the oleander is under 50 px tall and the numbers are mostly noise. Some points at 20-30 m and 220-230 m are missing because the page found no plant in the frame.

### Does the thinning engage on the card page?

Yes. The plot you saw early in the sweep held only the stone pine up to about 80 m. Its thinning starts at 160 m, so there the two lines must match exactly.

The table below gives, for each distance:
- the keep share k: the shader's formula, with the logged start distance and the distance to the near side of the crown;
- the cards still drawn at any size;
- the level the engine draws: the deepest one whose logged switch distance is under that distance;
- the leaf triangles that level holds. Every card in these files is 4 triangles: olive 2,080 triangles for 520 cards, stone pine 2,804 for 701, holm oak 5,272 for 1,318, cypress 6,972 for 1,743, oleander 1,280 for 320.

The last two columns are measured. Mass and luminance stay close to the full leaves while the triangles fall to a quarter, for example the olive at 260 m.

The full-leaves version does not thin. Its page draws the leaves with the plain wind shader, whose thinning function returns zero. It never logs a thinning line, and its mass and luminance part from the thinning version past each start distance.

| Plant | Distance | Keep share k | Cards drawn at any size | Level drawn (share of cards) | Leaf triangles drawn | Full leaves: triangles | Mass, thinning / full | Luminance, thinning − full |
|---|---|---|---|---|---|---|---|---|
| Stone pine | 100 m | 1.00 | 701 of 701 | full | 2804 | 2804 | 1.000 | +0.0 |
| Stone pine | 140 m | 1.00 | 701 of 701 | full | 2804 | 2804 | 1.000 | +0.0 |
| Stone pine | 180 m | 0.86 | 701 of 701 | full | 2804 | 2804 | 1.017 | -0.8 |
| Stone pine | 220 m | 0.57 | 568 of 701 | full | 2804 | 2804 | 1.031 | -2.7 |
| Stone pine | 260 m | 0.40 | 403 of 701 | 0.7 | 1964 | 2804 | 1.008 | -2.2 |
| Stone pine | 300 m | 0.30 | 300 of 701 | 0.5 | 1404 | 2804 | 1.024 | -3.3 |
| Olive | 100 m | 0.96 | 520 of 520 | full | 2080 | 2080 | 1.006 | -0.3 |
| Olive | 140 m | 0.48 | 356 of 520 | full | 2080 | 2080 | 1.020 | -1.1 |
| Olive | 180 m | 0.29 | 212 of 520 | 0.5 | 1040 | 2080 | 1.047 | -1.3 |
| Olive | 220 m | 0.19 | 141 of 520 | 0.35 | 728 | 2080 | 0.980 | -0.5 |
| Olive | 260 m | 0.13 | 100 of 520 | 0.25 | 520 | 2080 | 0.951 | -0.5 |
| Olive | 300 m | 0.10 | 75 of 520 | 0.18 | 376 | 2080 | 1.043 | -1.6 |
| Holm oak | 100 m | 1.00 | 1318 of 1318 | full | 5272 | 5272 | 1.000 | -0.1 |
| Holm oak | 140 m | 0.67 | 1266 of 1318 | full | 5272 | 5272 | 0.971 | -0.4 |
| Holm oak | 180 m | 0.40 | 752 of 1318 | 0.7 | 3692 | 5272 | 0.992 | -0.1 |
| Holm oak | 220 m | 0.26 | 498 of 1318 | 0.5 | 2636 | 5272 | 1.000 | -0.4 |
| Holm oak | 260 m | 0.19 | 354 of 1318 | 0.35 | 1848 | 5272 | 0.965 | +0.9 |
| Holm oak | 300 m | 0.14 | 264 of 1318 | 0.25 | 1320 | 5272 | 1.018 | -0.3 |
| Cypress | 100 m | 1.00 | 1743 of 1743 | full | 6972 | 6972 | 0.999 | +0.0 |
| Cypress | 140 m | 1.00 | 1743 of 1743 | full | 6972 | 6972 | 1.000 | +0.0 |
| Cypress | 180 m | 0.63 | 1579 of 1743 | full | 6972 | 6972 | 1.006 | -0.5 |
| Cypress | 220 m | 0.42 | 1041 of 1743 | 0.7 | 4884 | 6972 | 1.012 | +1.1 |
| Cypress | 260 m | 0.30 | 738 of 1743 | 0.5 | 3488 | 6972 | 1.030 | +1.1 |
| Cypress | 300 m | 0.22 | 550 of 1743 | 0.35 | 2444 | 6972 | 1.044 | +1.9 |
| Oleander | 40 m | 1.00 | 320 of 320 | full | 1280 | 1280 | 1.000 | +0.0 |
| Oleander | 60 m | 0.75 | 320 of 320 | full | 1280 | 1280 | 1.005 | +0.5 |
| Oleander | 80 m | 0.42 | 190 of 320 | 0.7 | 896 | 1280 | 0.971 | +1.4 |
| Oleander | 100 m | 0.26 | 121 of 320 | 0.5 | 640 | 1280 | 0.934 | +2.6 |

The engine's own counts confirm the table. With the card page's `&figures=on`, the engine logs its mean triangles a frame over every pass (`$S/figures-check.ts`, shadows off, rows in `$S/sweep/figures.jsonl`). At every one of the 28 distances below, the drop from the full leaves to the thinning is exactly twice the worked-out drop in leaf triangles. Twice, most likely because the leaves draw in two passes: a depth pass and the color pass. So the engine draws the worked-out level at each distance, and at the distances where the table says "full", it draws the full leaves in both versions. The full-leaves version's count stays the same at every distance, so it does not thin.

| Plant | Distance | Worked-out level | Engine: triangles a frame, full leaves | Engine: triangles a frame, thinning | Drop | Worked-out leaf drop × 2 |
|---|---|---|---|---|---|---|
| Stone pine | 100 m | full | 5,783 | 5,783 | 0 | 0 |
| Stone pine | 140 m | full | 5,783 | 5,783 | 0 | 0 |
| Stone pine | 180 m | full | 5,783 | 5,783 | 0 | 0 |
| Stone pine | 220 m | full | 5,783 | 5,783 | 0 | 0 |
| Stone pine | 260 m | 0.7 | 5,783 | 4,103 | 1,680 | 1,680 |
| Stone pine | 300 m | 0.5 | 5,783 | 2,983 | 2,800 | 2,800 |
| Olive | 100 m | full | 4,419 | 4,419 | 0 | 0 |
| Olive | 140 m | full | 4,419 | 4,419 | 0 | 0 |
| Olive | 180 m | 0.5 | 4,419 | 2,339 | 2,080 | 2,080 |
| Olive | 220 m | 0.35 | 4,419 | 1,715 | 2,704 | 2,704 |
| Olive | 260 m | 0.25 | 4,419 | 1,299 | 3,120 | 3,120 |
| Olive | 300 m | 0.18 | 4,419 | 1,011 | 3,408 | 3,408 |
| Holm oak | 100 m | full | 10,695 | 10,695 | 0 | 0 |
| Holm oak | 140 m | full | 10,695 | 10,695 | 0 | 0 |
| Holm oak | 180 m | 0.7 | 10,695 | 7,535 | 3,160 | 3,160 |
| Holm oak | 220 m | 0.5 | 10,695 | 5,423 | 5,272 | 5,272 |
| Holm oak | 260 m | 0.35 | 10,695 | 3,847 | 6,848 | 6,848 |
| Holm oak | 300 m | 0.25 | 10,695 | 2,791 | 7,904 | 7,904 |
| Cypress | 100 m | full | 14,515 | 14,515 | 0 | 0 |
| Cypress | 140 m | full | 14,515 | 14,515 | 0 | 0 |
| Cypress | 180 m | full | 14,515 | 14,515 | 0 | 0 |
| Cypress | 220 m | 0.7 | 14,515 | 10,339 | 4,176 | 4,176 |
| Cypress | 260 m | 0.5 | 14,515 | 7,547 | 6,968 | 6,968 |
| Cypress | 300 m | 0.35 | 14,515 | 5,459 | 9,056 | 9,056 |
| Oleander | 40 m | full | 2,759 | 2,759 | 0 | 0 |
| Oleander | 60 m | full | 2,759 | 2,759 | 0 | 0 |
| Oleander | 80 m | 0.7 | 2,759 | 1,991 | 768 | 768 |
| Oleander | 100 m | 0.5 | 2,759 | 1,479 | 1,280 | 1,280 |

Thinning adds 14 draw calls a frame at every distance (29 against 15). That is 7 prefix levels × 2 passes, which suggests that the engine issues a draw for each level of a GPU-culled mesh, even when the level is not chosen. It does not change with distance. I did not measure its cost, because the run held no frame timing.

**The hand-over to the far card (measured apart, `mode=card`, `$S/sweep/card-*.jsonl`).** Mass × d² of the far card against each version, at the switch distance:

| Plant (switch) | Far card | Full leaves | Thinning | Group cards |
|---|---|---|---|---|
| Stone pine (260 m) | 12.7 M, lum 48.6 | 19.3 M (card -34%) | 19.5 M (card -35%) | 18.8 M (card -33%) |
| Olive (260 m) | 6.4 M, lum 74.1 | 11.0 M (-42%) | 10.5 M (-39%) | 7.2 M (-11%) |
| Holm oak (260 m) | 31.8 M, lum 32.3 | 36.2 M (-12%) | 34.9 M (-9%) | 33.3 M (-5%) |
| Cypress (260 m) | 19.2 M, lum 40.6 | 23.8 M (-19%) | 24.5 M (-22%) | 21.6 M (-11%) |
| Oleander (70 m) | 1.38 M, lum 51.5 | 2.01 M (-31%) | 2.02 M (-31%) | 1.96 M (-30%) |

The far card is thinner than every mesh version. The group cards look closer for the olive only because they have already lost that mass at 200 m. This is now the largest step that is left, and the fix belongs in the far-card bake.

## Pictures

All are in `$S/thin-shots/`. I looked at each one.

- One plant at six distances: `holm-oak-distances.png`, `olive-distances.png`, `stone-pine-distances.png`, `cypress-distances.png`. The rows are full leaves, thinning and group cards, at 80, 120, 160, 200, 240 and 280 m, at 2× zoom. `oleander-distances.png` shows 40-70 m, with its far card at 70 m last.
  - Thinning looks like the full leaves at every distance. Past 200 m it is a little clumpier, with slightly larger leaf clusters, and the olive is a little darker.
  - I saw no band of half-shrunk cards. The shrink spreads over many cards at different ranks, so no ring or layer shows.
  - Leaves do not look too large at 12 px. At a 40 px start, cards grew 2 to 3 times and the crowns looked blocky (an early test, `thin-shots/probe/`).
  - The group cards look smoother, lighter and blotchier past 200 m. The olive's crown thins visibly.
- The hand-over to the far card: `*-handover.png` shows full, thinning, group cards and the far card, at 260 m and 3× zoom. The far card's crown is clearly thinner and smaller than all three.
- Groves in the demo: `grove/`. The camera is held at a route time (`?still&at=`), so the three versions show the same view. Each version is a separate page load, so the wind and the waves differ.
  - `grove/forest-063.png`: the hillside forest under the tower, stacked as full leaves, then thinning, then group cards. Thinning keeps the full leaves' leaf texture, a little darker. The group cards are lighter and softer.
  - `grove/sheet-020.png`, `sheet-050.png`, `sheet-078.png`, `sheet-112.png`: full, thinning and group cards side by side at four other route times.
  - `grove/fade-020.png`: thinning without and with `?fade=on`.
- The road drive with thinning: `demo/thin-*.png`, at route times 134 to 194 s.
- Tuning records: `cal2/` (olive and holm oak, pull 0, 0.5 and 1) and `px/` (12 px against 20 px), taken with an earlier set of lower levels. The `px/` pictures still show the flat-card lower levels that I dropped, so they are a little darker than the final version.

Popping: I could not see a pop in the held pictures or in the sweeps, and the numbers show no step at a level switch. I did not record a video. The owner should drive the demo to judge motion.

## Cost

**Method.** The Island demo on High at 1600×900, headless Chrome on this Mac's GPU (WebGPU). The camera route runs from 130 s for 72 s; that is the road drive through the forest under the north cliffs. I read the demo's own stats panel every 2 seconds (34 samples per run) with `$S/island-run.ts`, and summed them with `$S/stats-sum.py`. I ran the three versions in turn, twice:
- Group cards: the build on port 7302.
- Thinning: port 7303.
- Full leaves: port 7303 with `thin=off`.

The data is in `$S/thin-shots/cost/*-stats.json`.

| Version | Triangles a frame (mean) | GPU ms, mean (90th percentile) | Frames a second, mean |
|---|---|---|---|
| Group cards, run 1 / 2 | 12.8 M / 12.8 M | 7.1 (8.4) / 8.1 (8.6) | 56 / 46 |
| Thinning, 12 px (8 px cypress), run 1 / 2 | 23.9 M / 24.0 M | 9.6 (13.1) / 12.5 (18.1) | 50 / 44 |
| Full leaves, run 1 / 2 | 26.0 M / 25.9 M | 11.8 (17.0) / 12.6 (17.1) | 49 / 43 |
| Thinning from 20 px, one run | 17.5 M | 11.9 (19.6) | 44 |
| Group cards, a third run, beside the 20 px run | 12.8 M | 13.4 (16.0) | 39 |

- Triangles are the firm figure: they repeat to within 1% between runs. On the road drive, thinning draws 8% fewer triangles than the full leaves, and the group cards draw 51% fewer.
- GPU times are rough: Other agents were using this machine, and the same build varied by up to 2× between runs: the group cards took 7.1 ms in one run and 13.4 ms in another. In the two cleanest rounds, the group cards took 2.5 to 4.5 ms less GPU time a frame than thinning. Thinning was never slower than the full leaves, so the extra vertex work costs nothing measurable.
- Why the saving is small: the road drive keeps most trees within 90 to 200 m. The group cards switch to fewer, larger cards at 86 m on High. Thinning keeps every card until a card is 12 px wide: 94 m for the olive, 110 m for the holm oak, 138 m for the cypress and 160 m for the stone pine. It cuts its first prefix level (70% of the cards) only at 1.5 times that distance. By the far-card switch at 260 m, a tree draws this share of its cards:

  | Plant | Share of cards drawn at 260 m |
  |---|---|
  | Olive | 25% |
  | Holm oak | 35% |
  | Cypress | 50% |
  | Stone pine | 70% |

- Cost against look: starting at 20 px (`?thinpx=20`) cuts the triangles to 17.5 M, but past 200 m the crowns look clumpier and darker (`thin-shots/px/`). The pixel threshold is the setting that trades cost against look.
- Lower levels with fewer triangles per card: I tried drawing each card in the lower levels as one flat quad of two triangles instead of its folded four. That saves half the triangles in the lower levels. But each level switch then darkened the crown by 3 to 4 luminance, because the fold's shading went away. So the lower levels keep the exact triangles, and a level switch changes nothing.
- Load time: Ranking takes 11 to 50 ms per plant on the main thread: 125 ms for all five plants. The full table is under "Known problems".

## Known problems

1. **The far-card hand-over** is the largest step that is left, in every version: the far card has 12-42% less mass (see above). `?fade=on` softens it with the engine's dithered band, but it cannot hide a change of that size.
2. **Thinning saves fewer triangles than the group cards** at middle distances, because it keeps every card until 90-160 m. Starting it earlier (`?thinpx=20`) saves more, but past 200 m the crowns look clumpier and darker (`thin-shots/px/`).
3. **The keep fraction uses distance, not size on screen.** It assumes the Island's 45° view and a 1080 px tall frame. At another resolution, render scale or field of view, the start distance is wrong. The shader and the level switches must use the same measure. If the engine ever moves distance levels with a quality setting, a level could switch before its cards have shrunk, and they would pop.
4. **Slow drift and darkening.** Thinned crowns drift by 2-4% of mass from the full leaves past 200 m, and the olive is about 1.5 luminance darker between 100 and 190 m. A rank order that favours the lighter outer cards made crowns too light and lost mass (exposure test in `cal/`), so it is not used.
5. **The cypress needs its own start (8 px).** At 12 px its narrow column frayed: the grown cards stuck out of the outline (`thin-shots/cyp/cypress-tune.png`).
6. **The oleander gains no triangle savings in the demo.** Its first level is at 74 m, after its 70 m hand-over to the far card.
7. **The bounds do not grow.** Grown cards can reach up to about 1.5 card widths outside the mesh's bounding sphere, at the floor with pull 0.5. A tree at the screen edge could be culled a frame early.
8. **Cached shadow cascades** keep the card sizes from the frame they were drawn. While the camera moves, a far cascade can show slightly stale thinning.
9. **Load time.** Ranking runs on the main thread, once per plant. It is quadratic in the number of cards: 16 ms for the olive (520 cards), 21 ms for the stone pine (701), 27 ms for the holm oak (1,318), 50 ms for the cypress (1,743) and 11 ms for the oleander (320). A build step would remove it.
10. **Prototype shortcuts.** The thinning lives in two complete copies of the wind shader, because the build-time shader compiler cannot join pieces of shader text. The mesh read-back uses an internal engine call.

## Engine and asset-tool work for a real feature

1. **Asset tool (build).** For each leaf mesh:
   - find the cards and rank them (farthest-point or another blue-noise order);
   - sort the vertices and triangles by rank;
   - write each card's middle and rank as a vertex attribute (a custom glTF attribute such as `_CARD`, 4 floats);
   - write the lower levels as index ranges that are prefixes of the same index buffer;
   - write the median card size in the file's extras;
   - drop the group-card step for these plants.

   This replaces the load-time read-back and ranking.
2. **Loader.** Map the card attribute to the vertex record that materials read (`input.vertexRecord`). Load prefix levels as levels that share the base mesh's vertices (as `geometry.fromLevel` does). A mesh with a vertex record must keep the levels the file gives it.
3. **Material option.** A thinning option that any material can use, with start, floor, band, pull, the crown's middle, its radius and the card reach. One shader then serves both thinned and plain meshes. Or support a shared shader include, so the wind material does not need two complete copies.
4. **One keep fraction for each object.** The engine should compute k on the CPU in the same pass that picks levels:
   - from the object's size on screen (the resolution, field of view and render scale), with a quality knob for the governor;
   - stored in the instance data for the shader to read;
   - used to pick the prefix level from the same value.

   The shader and the level switch then cannot disagree, and shadow views read the same value. Today each side computes k on its own from distance.
5. **Shadow pass.** No change is needed for the cards to thin in shadows. The caster build already runs the vertex function. Cached far cascades should be redrawn when k changes by more than a small step.
6. **Bounds.** Grow each thinned object's cull bounds by the card reach × (1/√floor − 1) × (1 − pull).
7. **Far-card bake.** Make the far card's coverage and darkness match the crown at the switch distance, or move the switch to where they match. That step is now the largest that is left.
8. **Cut-out cover at a distance.** Keep one way of holding a cut-out crown's cover, not two. Today the wind material's alpha boost holds it (see the cover measure below). If the engine fixes the alpha-to-coverage fade, or the asset tool writes cover-keeping mips, the boost must go at the same time, or the crowns grow darker with distance.

## Cover of full crowns at a distance

This answers the question of whether full leaf crowns lose cut-out cover at a distance, and whether thinning needs cover-keeping mip levels.

**Where the cover-keeping encoder is.** The main worktree no longer has it: the group cards were dropped there. The encoder's cover-keeping mip path is on branch `hiddentao/island-tree-lod-group-cards-wip` (commit `84a1f8ed2`, whose parent is my copy's base). I took its `encoder.js`, `encoder-pool.js`, `textures.js` (already the same) and `card-groups.js` with its `.d.ts` into my copy. Only the asset tool loads `card-groups.js`, so the demo pages are unchanged. Neither my thinning build nor the group-card build on 7302 used cover-keeping mips, so the smoothness comparison above is fair.

**The maps.** `$S/make-cover-maps.ts` takes the olive's and the stone pine's leaf maps from the built trees file. It writes each again twice into `$S/preview-thin/tests/pages/cover/`: once with the encoder's ordinary mip levels ("plain", a control for the second encode) and once with cover-keeping mip levels ("cover").

**First numbers, from the texels (no GPU).** This is the share of texels at or over the 0.5 cut-off at each mip level. "mask" is a plain cut-out. "wind" applies the Island wind material's rule, which multiplies alpha by (1 + 0.25 × the mip level) to keep far leaves from fading.

The column heads are each mip level's side in texels.

| Map | Read as | 1024 | 256 | 64 | 32 | 16 | 8 |
|---|---|---|---|---|---|---|---|
| Olive as built | mask | 0.184 | 0.184 | 0.187 | 0.197 | 0.168 | 0.125 |
| Olive as built | wind | 0.184 | 0.200 | 0.241 | 0.271 | 0.359 | 0.469 |
| Olive cover-keeping | mask | 0.184 | 0.184 | 0.186 | 0.197 | 0.199 | 0.250 |
| Stone pine as built | mask | 0.139 | 0.130 | 0.117 | 0.110 | 0.117 | 0.141 |
| Stone pine as built | wind | 0.139 | 0.168 | 0.203 | 0.214 | 0.215 | 0.297 |
| Stone pine cover-keeping | mask | 0.140 | 0.153 | 0.147 | 0.136 | 0.152 | 0.203 |

What these numbers say:
- Through a plain cut-out, the stone pine's built map loses up to 21% of its cover by the 32-texel level, and the olive loses cover only below 32 texels.
- Cover-keeping mips keep the cover at or a little over level 0's down to 16 texels: olive 0.184 to 0.199, stone pine 0.136 to 0.156.
- The wind material's alpha rule already raises the cover at every smaller level, by more than the cover-keeping mips do. That would explain why the demo's pixel count barely changes while a model of a plain cut-out predicts a loss.

The texel shares do not say what the screen shows. The pictures below do.

**How the pictures were made.** The card page draws the leaves alone, black and matte, on a white sky (`&cover=wind` or `&cover=unlit`, with `&leafmap=plain|cover`). It uses the High preset, 1080 px square, with the camera 8° above the crown.
- `cover=wind` uses the Island's wind material with its alpha boost: what the demo and the thinning draw.
- `cover=unlit` uses the engine's plain unlit cut-out, two-sided, with alpha to coverage as the engine sets it by default.

Each picture's sum of (1 − luminance), against the sky, is its covered area in pixels. The tables give it in linear light, with the 8-bit sum you asked for in brackets. The screen blends a partly covered edge pixel in linear light, so the 8-bit sum counts a half-covered pixel as about a quarter. Both sums lead to the same answers.

The distances are 1, 1.5, 2 and 3 times the distance where the crown is 100 px wide: olive 97 to 291 m, stone pine 156 to 468 m. The last column is cover × distance², as a share of the same material and map at 30 m. 100% means the crown keeps the cover it has up close. Each column is against its own 30 m crown. At 30 m the wind material already covers 17 to 20% more than the plain cut-out, because its boost has started.

**Through the Island wind material, whose alpha grows in the smaller mip levels.**

| Plant | Distance | × 100 px distance | As built | Ordinary mips (control) | Cover-keeping mips | Cover-keeping against as built | Kept of the 30 m crown: as built / ordinary / cover-keeping |
|---|---|---|---|---|---|---|---|
| Olive | 97 m | 1.0 | 2858 (2718) | 2809 (2668) | 2952 (2826) | +3.3% | 108% / 106% / 112% |
| Olive | 146 m | 1.5 | 1309 (1244) | 1286 (1216) | 1377 (1322) | +5.2% | 112% / 110% / 118% |
| Olive | 194 m | 2.0 | 763 (716) | 748 (699) | 808 (771) | +6.0% | 115% / 113% / 122% |
| Olive | 291 m | 3.0 | 370 (349) | 359 (336) | 386 (370) | +4.3% | 126% / 122% / 131% |
| Stone pine | 156 m | 1.0 | 1657 (1576) | 1684 (1600) | 1977 (1882) | +19.3% | 109% / 110% / 123% |
| Stone pine | 234 m | 1.5 | 727 (674) | 751 (698) | 925 (877) | +27.3% | 107% / 110% / 130% |
| Stone pine | 312 m | 2.0 | 412 (373) | 431 (391) | 551 (523) | +33.7% | 108% / 113% / 138% |
| Stone pine | 468 m | 3.0 | 184 (157) | 196 (171) | 261 (245) | +41.9% | 108% / 115% / 146% |

Near crowns (as built / ordinary / cover-keeping): Olive at 30 m: 27620 / 27613 / 27649; Stone pine at 30 m: 41183 / 41352 / 43311.

**Through the engine's plain cut-out.**

| Plant | Distance | × 100 px distance | As built | Ordinary mips (control) | Cover-keeping mips | Cover-keeping against as built | Kept of the 30 m crown: as built / ordinary / cover-keeping |
|---|---|---|---|---|---|---|---|
| Olive | 97 m | 1.0 | 1362 (1196) | 1286 (1115) | 1586 (1400) | +16.5% | 62% / 59% / 75% |
| Olive | 146 m | 1.5 | 342 (270) | 305 (238) | 537 (441) | +57.2% | 35% / 32% / 58% |
| Olive | 194 m | 2.0 | 92 (66) | 71 (50) | 214 (157) | +132.5% | 17% / 13% / 41% |
| Olive | 291 m | 3.0 | 4 (2) | 2 (1) | 44 (25) | +1068.4% | 2% / 1% / 19% |
| Stone pine | 156 m | 1.0 | 908 (828) | 914 (826) | 1167 (1068) | +28.5% | 70% / 70% / 88% |
| Stone pine | 234 m | 1.5 | 249 (210) | 275 (232) | 412 (358) | +65.6% | 43% / 48% / 70% |
| Stone pine | 312 m | 2.0 | 71 (55) | 81 (64) | 180 (148) | +154.2% | 22% / 25% / 54% |
| Stone pine | 468 m | 3.0 | 2 (1) | 5 (3) | 46 (32) | +2629.4% | 1% / 3% / 32% |

Near crowns (as built / ordinary / cover-keeping): Olive at 30 m: 22922 / 22808 / 21966; Stone pine at 30 m: 35130 / 35114 / 35696.

Pictures: `$S/thin-shots/cover/olive-cover-grid.png` and `stone-pine-cover-grid.png`. Rows, top to bottom: wind material with the map as built, wind material with cover-keeping mips, plain cut-out as built, plain cut-out with cover-keeping mips. Columns: 1, 1.5, 2 and 3 times the 100 px distance. The single pictures are in the same folder. Rows: `$S/cover/*.jsonl`. Table: `$S/cover-table.py`.

**What the numbers say.**

1. **The demo's crowns do not lose cover at a distance.** Through the wind material, the full crown keeps 107 to 109% of its near cover for the stone pine and 108 to 126% for the olive, out to 3 times the 100 px distance. The boost slightly overshoots for the olive. This matches the demo's pixel count, which barely changes.
2. **A plain cut-out does lose it, as the CPU model says.** Without the boost, the full crown keeps 62 to 70% at 1 times the 100 px distance, 17 to 22% at 2 times, and 1 to 2% at 3 times. At 3 times, the olive covers 4 pixels where it should cover about 240. This agrees with the far-card reviewer's finding: alpha to coverage fades every cut-out crown with distance, and the wind material's boost makes up for it.
3. **Cover-keeping mips change the summed cover by more than 5%,** so by your rule the thinning needs them too. But they push in the wrong direction for the wind material.
   - Through the wind material: +3.3 to +6.0% for the olive and +19 to +42% for the stone pine. The stone pine then covers 123 to 146% of its near crown, so it darkens with distance.
   - Through a plain cut-out: +17% to more than ten times. They slow the fade but do not stop it: 75 to 88% kept at 1 times, 41 to 54% at 2 times, and 19 to 32% at 3 times.
4. **What this means for the thinning.** The thinning draws with the wind material, so today it needs no cover-keeping mips: the boost already holds the cover (see the smoothness table). Cover-keeping mips and the boost must not be used together, because together they overshoot. An engine fix for the alpha-to-coverage fade would also need the boost removed. Then cover-keeping mips alone would not be enough: they leave a plain cut-out at 19 to 32% at 3 times the 100 px distance.

The control column ("ordinary mips") is the same leaf map encoded again with ordinary mips. Through the wind material it stays within 7% of the map as built. Through the plain cut-out it stays within 11% out to 1.5 times the 100 px distance; past that the sums are too small to compare. The cover-keeping changes are much larger, so they come from the cover-keeping mips and not from the second encode.

## Runs still to do

None. The cover measure and the live triangle check are done, and their results are above. My second test server, on port 7304, is stopped. The owner's server on port 7303 is still running.
