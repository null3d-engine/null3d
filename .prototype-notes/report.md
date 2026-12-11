# Leaf thinning prototype: Island trees

S = `/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad`

## Summary

Each tree now keeps its own leaf cards at every distance. As a tree gets smaller on screen, cards drop out one at a time, and the cards that stay grow to keep the crown's cover. Each card shrinks away over about a fifth of the distance, so no card pops. The mesh levels are cut-down copies of the same card list. The engine switches to one only after the shader has already shrunk every card it drops, so a level switch changes no pixel.

- Smoothness: thinning adds no step larger than the full leaves' own frame-to-frame noise. Measured against the full leaves, the trees' largest mass steps are 3.5 to 4.6 points, apart from the holm oak's 7.3, which comes from one noisy frame of the full leaves. The group-card build steps by 8 to 20 points at its switches (olive 20, cypress 9, stone pine 8).
- Look: single trees and groves look close to the full leaves out to the far-card switch. The group cards look lighter and blurrier.
- Cost: on the road drive, thinning draws 24.0 M triangles a frame, the full leaves 26.0 M and the group cards 12.8 M. The group cards also took 2.5 to 4.5 ms less GPU time in the cleanest runs. Thinning keeps every card until a card is 8 to 12 pixels wide, at 90 to 160 m, while the group cards switch at 86 m. A 20 px start brings thinning to 17.5 M triangles, with a coarser look past 200 m.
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

### Files changed in my copy

The copy is `$S/preview-thin`, detached at `ba99672af`. The full diff against that commit, with the new files, is in `$S/leaf-thin.patch`. Before my own changes, I copied these files from the main worktree as you asked: build.ts, common.py, island.py, packages.ts, bake.ts, card-groups.js and .d.ts, planner.js, the engine's package.json, levels.js, card-levels.js, textures.js, report.js and blender-models.ts. I also copied trees.ts, card-pair.ts and the card-pair sketch, so that my starting point matches the group-card preview.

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
| `tests/pages/card-pair.ts`, `tests/pages/sketches/card-pair-sketch.ts` | Thinning and its tuning options, `?src` and `?reach`, and a log line with each plant's cards, start distance, level distances and ranking time. |

### How to run it

The dev server for port 7303 is stopped. Start it with:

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
