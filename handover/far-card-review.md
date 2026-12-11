# Review of Task B: the far picture card matches the crown it replaces

Reviewer: far-card reviewer. Builder: far-card-match. Branch `hiddentao/island-far-card-match`.
My copy: `$S/review-far-card` (detached at the pushed branch head). My scripts: `$S/review-far/`.

Status (2026-12-11, about 22:40, paused for handover by the lead): ea31582e7, da9827759, 8050a9103
and 292d09605 reviewed, in code and on the GPU. Waiting for the builder's dithered build (each
pixel takes one of the three views at random by its weight, in place of the cut average). Nothing
of mine is running; my servers are stopped.

## Handover: where the review stands and what comes next

`$S` is `/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad`.
It is a local scratch folder, not in git.

Open findings at 8050a9103 (details in the section "Review of 8050a9103" below):
1. Height step, BLOCKER, confirmed on the GPU and on the CPU. The three-view blend is cut at the
   cut-off, so it shows the heavier view's outline. The stone pine's card cover jumps 42-56% between
   24 and 26 degrees of camera height. Narrow-lens target fails: stone pine at 15 / 20 / 40 degrees
   (-19.1 / -23.0 / +19.5); at 40, olive +8.5, holm oak +5.3, cypress -17.0; at 60, cypress +13.5,
   oleander +6.9. Builder's fix in progress: the dithered view choice.
2. The view from straight above has one fixed rotation, confirmed on the GPU (88 degrees: the
   outlines overlap well at one turn of four). Lead's ruling: the card turns its own lookup for the
   top view. Sent to the builder.
3. Twice the switch on WebGPU High: oleander +5.3 unlit, olive -7.1 lit. Real fails (lead), sent by
   the lead.
4. The samples list on the branch still points at the base bake; the Island's card list carries no
   format version. Must land with the final commit.
5. Question to the builder, not yet answered: was the upper-half layout measured against a
   whole-sphere layout with a vertical pole?
6. Still to verify at the end: the lead's five points (experiment switches out, tests/pages/cover not
   committed, picture references and docs screenshots updated, edge texels of solid parts kept, the
   one-GPU figures out of the cover test's comment), and the per-material centred fade (off by
   default; on for impostor cards, leaf meshes with card data and the Island/Creek wind materials;
   three.js parity scenes unchanged).

Rulings in force (all from the lead):
- Measure: dark mass in linear light, display values (sRGB) beside it.
- Cover (unlit): card against the plain crown near (30 m, 20 m for the oleander) times distance
  squared; at camera heights other than 8 degrees, against the narrow-lens target. That target is
  the plain mesh at the switch distance through a lens of 5.473 degrees (13.50 for the oleander;
  Low 9.470 / 23.40), so it keeps its near size and detail with the far view's perspective.
- Light (lit): how much light brightens the card against how much it brightens the plain mesh at
  the same distance (lit mass / unlit mass, card against mesh), combined with the cover figure.
  Report the card against the near crown beside it. The plain mesh's own cover loss with distance
  is the leaf side's fault, not a target.
- Pass bar: the mean of the turns within 5%, each single turn within 10%, and, in the sweep every
  2 degrees from 10 to 34, no step over 5% between neighbouring heights, on High, Low and WebGL2.
- Turns: 22.5, 45, 67.5, 135, 225 and 315.
- WebGL2 past the switch passes within the cut-out cover test's allowance of 0.85 to 1.2 (stone
  pine +7.4, oleander +7.7, olive +6.8 so far): state it in the verdict as a known path difference.
- Lit runs use the Island's shadow reach: 600 m on High and WebGL2, 250 m on Low (page switch
  `shadist`). The page's own default does not reach 260 m.
- Ask the lead before any frame-timing run. Obey GPU holds: the guard (`$S/gpu-guard.sh`, flag file
  `$S/gpu-hold`) stops browsers and builds; start nothing until the lead writes "GPU free".
- Stop and report at the end of any stage that fails.

Staged plan for the dithered build (`$S/review-far/run-dither.sh <name> <stage>`, server port 7381),
in this order, stopping at a stage that fails:
1. `step-high`: the 2-degree sweep, 10 to 34 degrees, High, all five plants, cards and narrow-lens
   targets. Summary: `bun $S/review-far/sum-step.ts $S/review-far/runs/<name>-tiltstep-high`.
2. `heights`: High at 0, 15, 20, 30, 40 and 60 degrees, unlit and lit with the 600 m reach.
   Summaries: `bun sum-tgt.ts runs/<name>-h<tilt>-unlit runs/<name>-t<tilt>` (cover against the
   narrow-lens target) and `bun sum-lit.ts runs/<name>-h<tilt> litreach` (light).
3. `step-lowgl`: the 2-degree sweep on Low and WebGL2 (no targets). Summary: `sum-step.ts
   runs/<name>-tiltstep-low` and `-gl`.
4. `main`: 8 degrees, High, Low and WebGL2, at the switch and twice it, unlit and lit with the
   Island's reach, plus narrow-lens targets. Summaries: `bun sum-lit.ts runs/<name>-<preset>
   litreach` and `bun sum-tgt.ts runs/<name>-<preset>-unlit runs/<name>-t8-<preset>`.
About 3,600 pictures in all: roughly 1 hour for the sweeps, 50 minutes for the heights and 35 minutes
for the 8-degree runs. Run the scripts from `$S/review-far`.

Before-figures for comparison: `runs/v3-*` (8050a9103). Summaries: `runs/v3-summary.txt`,
`runs/v3-lit-summary.txt`, `runs/v3t-sum-a.txt`, `runs/v3t-sum-b.txt`,
`runs/v3-tiltstep-high-sum.txt`. The builder's own runs are in `$S/far-runs/`.

How to set up my copy on the builder's new commit:
1. `cd $S/review-far-head && git fetch origin hiddentao/island-far-card-match && git checkout -f
   --detach <commit>`. My copy now holds 8050a9103 with my changes; its full state is in
   `review-far/head-state-8050-backup.patch`.
2. Apply my page and switch changes: `git apply -3 $S/review-far/rev-switches-8050.patch`. They touch
   `examples/lib/sway.ts`, `packages/impostors/src/batch.ts`, `packages/impostors/src/cards.wgsl`,
   `tests/pages/card-pair.ts` and `tests/pages/sketches/card-pair-sketch.ts`. They add the page
   switches `tilt`, `turn`, `shadows`, `lights`, `views`, `a2c`, `leafmap`, `boost`, `level`, `centre`,
   `pan`, `shadist` (sun shadow reach with the Island's biases) and `fov` (lens angle); `card-pair.ts`
   must pass `shadist` and `fov` through to the sketch. Resolve conflicts by keeping the builder's
   code and adding the switches. In the sketch, `number()` must treat a missing query as missing.
3. If the builder's commit has no per-material centred fade yet, copy
   `$S/review-far/cutout-centred.wgsl` over `crates/null3d-shaders/wgsl/lib/cutout.wgsl`. Custom
   materials compile through `packages/vite-plugin/dist`, which holds its own copy of the shader
   library: rebuild it (`bun run build`) or copy the builder's rebuilt `dist`. A dev-server restart
   is not enough.
4. Rebake: `cd $S/review-far && mkdir <build> && cp wip-build/trees.glb wip-build/shrubs.glb <build>/
   && bun --conditions=null3d-source rebake.ts $S/review-far-head $S/far-builds/raw <build>`. Then
   `cmp` each file with the builder's `far-builds/<fixN>`.
5. Mirror the samples: `cp -R samples-v3 samples-<build>`, copy the rebaked files into
   `samples-<build>/83a7462cfe70b56b981f29d5cb2164785612b89c/sources/showcase/island/`, and copy the
   builder's `far-builds/manifest-<fixN>.json` over `tools/samples/manifest.json` in my copy (check
   its hashes against the rebake).
6. Start the server: `cd $S/review-far-head && NULL3D_HTTPS=0 NULL3D_PORT=7381
   NULL3D_SAMPLES_DIR=$S/review-far/samples-<build> bun run dev`.
7. Check before the long runs: unit tests (`bun test --conditions=null3d-source
   ./packages/cli/src/assets/impostor.test.ts ./packages/impostors/src`), the API check (`bun
   tools/api-surface.ts`), the fuzz target (`bun --conditions=null3d-source tests/fuzz.ts --only
   typescript --target impostor-atlas`), and one smoke sweep that the switches take effect (the
   narrow-lens picture must be about 8 times larger than the plain one).

Earlier history follows.

## Lead's rulings

- The Creek check is dropped: the Creek has no far cards, and adding them is out of scope.
- The Island material's alpha boost is the demo's rule. The builder fixes the package's own losses
  (R2 to R5) against a crown drawn with a plain cut-out material, and reports the boost's effect (R1)
  apart. The leaf side decides whether the boost stays or gives way to cover-keeping mip levels.
- The reference crown is the plain cut-out crown drawn with leaf maps whose mip levels keep their
  cover (`cardCoverMips` from `hiddentao/island-tree-lod-group-cards-wip`, as the prototype's cover
  measure uses). The Island's boosted crown and the plain crown with ordinary mips are reported as two
  separate gaps.
  So my check of the fix is: the card against that reference, within the crown's own noise, at the
  switch and beyond; plus the two separate gaps.

- Ruling after the GPU figures: the target is the plain crown's mass at 30 m (20 m for the oleander)
  times distance squared. The builder makes the alpha-to-coverage fade an engine-wide fix in the
  cut-out path (leaves and cards), and fixes the slab. I check that the plain crown and the card both
  hold that target from near to 400 m, on Low, Medium and High, WebGPU and WebGL2.

- Ruling after the forecast: judge the card alone against the target, the plain crown at 30 m
  (20 m for the oleander) drawn with the same fix. The plain crown's fade with distance is a
  leaf-side figure, which the lead passes to the leaf builder. Keep holding the builder to the
  stone pine's bake and slab fixes (R4, R7, R3). The three.js mapping page must follow the fade
  change (sent to the builder).

- Measure (lead, 2026-12-11): judge dark mass in linear light and report the display-value (sRGB)
  figure beside it. Passed to far-card-match and leaf-thin-engine with the recipe (`lin.ts`).

- Lit gap (lead, 2026-12-11): closed if all five plants hold within 3% in linear light; the 5 to 8
  points lighter in display values go in the verdict as a known figure. Before the commit the
  builder must close five points: experiment switches out, the leaf-map folder not committed,
  picture references and docs screenshots updated, edge texels of solid parts kept as they are
  (required), and the one-GPU figures out of the cover test's comment.
- Exact lit figures with `fix3`, linear, at the switch / far: olive -0.1 / -0.2, stone pine -2.8 /
  -0.6, cypress -0.7 / -0.7, holm oak -2.8 / -3.3, oleander +3.2 / -2.0. To measure again on the
  commit, as the edge-texel change moves the bake.
- Band (lead, 2026-12-11): the oleander's +3.2% and the holm oak's -3.3% pass. Judge the commit's
  run by the brief's 3 to 5% band in linear light.

## The reference crown's own leaf maps

I made cover-keeping and plain leaf maps for all five plants with the prototype's
`$S/make-cover-maps.ts` (the encoder's `keepCover` option), in `$S/review-far/cover/`, log in
`make.log` there. Share of texels past the cutoff by mip level (full size, then mips 4, 5, 6, 7):

| Map | Full | Built mips 4/5/6/7 | Cover-keeping 4/5/6/7 |
|---|---|---|---|
| Cypress | 0.363 | 0.369 / 0.363 / 0.371 / 0.250 | 0.357 / 0.377 / 0.395 / 0.281 |
| Holm oak | 0.366 | 0.370 / 0.354 / 0.355 / 0.250 | 0.366 / 0.379 / 0.371 / 0.266 |
| Olive | 0.184 | 0.187 / 0.197 / 0.168 / 0.125 | 0.186 / 0.197 / 0.199 / 0.250 |
| Stone pine | 0.139 | 0.117 / 0.110 / 0.117 / 0.141 | 0.147 / 0.136 / 0.152 / 0.203 |
| Oleander | 0.255 | 0.254 / 0.258 / 0.227 / 0.234 | 0.256 / 0.260 / 0.262 / 0.281 |

The trees read mip 6 to 7 at their switch. So the built mips already keep most of the cover to mip 6
and lose a quarter to a third at mip 7. The cover-keeping maps count more texels than full size at
mip 7 (olive +36%, stone pine +46%), because the encoder keeps the filtered cover block by block,
not the texel count. Before the reference crown judges the card, its own mass times distance squared
must be flat from near (mip 4 or finer) to past the switch. Otherwise the reference itself is off.

## GPU measurements of the causes, at the base (my copy, before any fix)

Setup: my copy at 6667a599d with reviewer switches only (`review-far-card`, uncommitted): the card
comparison page with the builder's page options, plus `a2c=off` (card without alpha to coverage),
`views=1`, `leafmap=cover` (my cover-keeping leaf maps), `boost=off` (the leaf material's alpha boost
at zero, through a new uniform; the material's own `cutout` switch also drops the leaf alpha, so it is
not a boost switch), `level=0` (the full crown). Samples: the brief's `build-new5` build, mirrored to
`$S/review-far/samples-before`. Server port 7380. High, WebGPU, real GPU, headless, 1080 px, 8 degree
tilt, lights off so the frame shows cover alone. Tool: `$S/review-far/sweep.ts` (the builder's sweep,
pointed at my copy). Data: `$S/review-far/runs/causes{1,2,3}.jsonl`, pictures beside them.

Dark mass times distance squared, in millions (near is 30 m, 20 m for the oleander):

| Plant | Plain crown near (the tree) | Plain crown, cover-keeping mips, at switch | Island crown (boost) at switch | Card at switch | Card, hard cut | Card, one view |
|---|---|---|---|---|---|---|
| Olive (260 m) | 13.4 | 4.8 | 18.5 | 11.5 | 15.8 | 11.5 |
| Stone pine (260 m) | 23.0 | 16.1 | 26.4 | 16.6 | 22.1 | 17.5 |
| Cypress (260 m) | 27.8 | 21.7 | 31.3 | 25.4 | 28.7 | 26.2 |
| Holm oak (260 m) | 42.8 | 33.4 | 45.6 | 39.4 | 43.1 | 39.7 |
| Oleander (70 m) | 2.24 | 1.74 | 2.63 | 1.87 | 2.40 | 1.89 |

What the table shows:
- Card against the Island crown at the switch: olive -38%, stone pine -37%, cypress -19%, holm oak
  -14%, oleander -29%. This reproduces the brief's gap (measured lit, with shadows).
- R2 confirmed on the GPU, and the largest loss inside the package: alpha to coverage keeps x0.73
  (olive), x0.75 (stone pine), x0.78 (oleander), x0.89 (cypress), x0.91 (holm oak) of the hard-cut
  card at the switch, and x0.66 to x0.86 at 400 m (110 m for the oleander). The CPU model predicted
  x0.75 to x0.92. So the card fades with distance.
- The hard-cut card is flat past the switch (olive 15.8, 15.7 at 400 m; holm oak 43.1, 43.0) and
  within -4% to +15% of the near plain crown (olive +15%, oleander +7%, cypress +3%, holm oak +1%,
  stone pine -4%).
- R3 is small on the GPU: one view against three adds 5% (stone pine), 3% (cypress), 0 to 1% (the
  others).
- **The lead's reference fails its own check.** The plain crown with cover-keeping mips loses 22 to 64%
  of its mass from near to the switch (olive 13.4 to 4.8, stone pine 23.0 to 16.1, others -22%), and
  more past it. With the built mips it loses more again (olive 3.3, cypress 17.8 at the switch). In
  the picture (`$S/review-far/runs/olive260.png`, left) the plain crown at the switch is a grey
  stipple: its own alpha to coverage fades it, as the card's does. So it cannot judge the card. The
  tree's own mass is the near crown's (first column).
- The Island crown at the switch stands above the tree: olive +38%, oleander +17%, stone pine +15%,
  cypress +13%, holm oak +7%. Its boost already adds 7 to 17% at 30 m.

Other paths at the base (olive and stone pine, `runs/low.jsonl`, `runs/webgl2.jsonl`; "near" is the
plain crown with the built mips, so at the switch it shows that crown's fade, not the tree):

| Path | Plant | Near crown 30 m | Island at switch | Card at switch | Card, hard cut | Card at 400 m |
|---|---|---|---|---|---|---|
| Low, WebGPU | Olive | 15.3 | 19.3 | 14.5 | 14.5 | 13.2 |
| Low, WebGPU | Stone pine | 24.4 | 30.5 | 20.6 | 20.6 | 19.2 |
| High, WebGL2 | Olive | 13.6 | 17.9 | 12.2 | 16.1 | 11.2 |
| High, WebGL2 | Stone pine | 23.0 | 26.4 | 17.2 | 22.0 | 15.2 |

- Low has no alpha to coverage, so the card equals its hard cut there, as expected. The Island crown
  on Low is fuller than on High (stone pine 30.5 against 26.4), so the card's gap to it on Low is
  -25% (olive) and -32% (stone pine).
- WebGL2 on High agrees with WebGPU within 6%: the same alpha-to-coverage loss (olive x0.75, stone
  pine x0.78 at the switch).

New finding from the pictures (not yet measured apart):

### R7. Cover keeping turns a sparse fringe into a solid core

`keepCover` sets one threshold per view, so the texels whose filtered cover is highest pass and the
sparse ones drop: the view keeps its total cover but becomes a solid slab with no fringe. At 30 m the
stone pine's card crown (`$S/review-far/runs/pine30.png`, right) is a solid band with smooth edges,
narrower and shallower than the crown (box 436 px wide against 510 to 531 px for the meshes), with
the canopy's lower needles gone. Far away the same cover in a solid core looks smaller and harder
than a sparse crown.

## Forecast of the ruled fix (emulated in my copy, before the builder's code)

I emulated a fade centred on the cutoff by adding half the alpha's change across the pixel before
the engine's fade, in the leaf material and in the card material (`centre=on`). The builder's code
may differ; these are a forecast. High, WebGPU, lights off, `runs/centre{1,2}.jsonl`.

| Plant | Plain crown near (new target) | Card at switch / 400 m | Plain crown, built mips, switch / 400 m | Plain crown, cover-keeping mips, switch / 400 m | Island crown near / switch / 400 m |
|---|---|---|---|---|---|
| Olive | 15.6 | 15.1 (-3%) / 14.4 (-7%) | 5.3 (-66%) / 2.8 (-82%) | 10.6 (-32%) / 8.9 (-43%) | 17.0 / 19.3 / 19.3 |
| Stone pine | 24.1 | 21.2 (-12%) / 21.1 (-12%) | 17.9 (-26%) / 11.8 (-51%) | 23.8 (-1%) / 22.1 (-8%) | 26.7 / 30.2 / 31.4 |
| Cypress | 28.4 | 28.3 (0%) / 27.3 (-4%) | 24.0 (-15%) / 12.3 (-57%) | 27.7 (-2%) / 27.6 (-3%) | 29.8 / 31.8 / 32.0 |
| Holm oak | 44.7 | 42.7 (-4%) / 41.7 (-7%) | 36.1 (-19%) / 22.1 (-51%) | 41.2 (-8%) / 39.6 (-11%) | 46.1 / 46.1 / 45.9 |
| Oleander (20, 70, 110 m) | 2.45 | 2.31 (-6%) / 2.31 (-6%) | 2.15 (-12%) / 1.76 (-28%) | 2.38 (-3%) / 2.22 (-9%) | 2.73 / 2.97 / 3.11 |

- The centred fade fixes the card's fade: the card is flat past the switch (within 1 to 5%) and
  within 0 to 7% of the new target for four plants. The stone pine stays 12% short, and 22% short at
  30 m: that is the bake's own loss (R4, R7, R3), which the fade does not touch.
- The centred fade does not make the plain crown hold the target. With the built leaf mips it loses
  15 to 66% at the switch and 28 to 82% at 400 m; with cover-keeping mips the olive still loses 32% and
  43%, the holm oak 8% and 11%. That loss is in the leaf textures' mip levels, not in the fade, so the
  lead's check of the plain crown to 400 m needs the leaf side too.
- The fade also moves every cut-out on Medium and up. Here it raises the near plain crowns by 2 to 16%
  (olive 13.4 to 15.6), and the Island crowns at the switch by 1 to 14% (stone pine 26.4 to 30.2,
  oleander 2.63 to 2.97). The Island crown grows with distance: stone pine +18% and olive +14% from
  30 to 400 m. The leaf-thinning work is tuned against the old look.

## Review of ea31582e7 (the bake)

Setup: a second copy, `$S/review-far-head`, detached at ea31582e7, with my reviewer switches
applied. I baked the Island's cards from `$S/far-builds/raw` with that commit
(`bun $S/review-far/rebake.ts <copy> <raw> <out>`, out `$S/review-far/head-build`). Every atlas and
figure file is byte-for-byte the same as the builder's `$S/far-builds/fix1`. Unit tests: 85 pass, 0
fail (`bun test --conditions=null3d-source ./packages/cli/src/assets/impostor.test.ts
./packages/impostors/src`, log `$S/review-far/unit-head2.log`).

Card size, old bake against new (builder's `far-builds/base` against `fix1`, the same raw models):

| Plant | Width (m) | Height (m) | Picture height (m) | Depth (m) | Texels kept on the crown |
|---|---|---|---|---|---|
| Stone pine | 17.59 to 20.14 | 13.01 to 12.64 | 21.87 to 24.17 | 12.58 to 24.17 | 79% |
| Olive | 11.20 to 12.28 | 7.15 to 6.78 | 13.29 to 14.40 | 8.14 to 14.40 | 84% |
| Cypress | 5.41 to 5.90 | 14.30 to 13.98 | 15.29 to 15.76 | 3.84 to 15.76 | 89% |
| Oleander | 3.52 to 3.66 | 2.67 to 2.32 | 4.42 to 4.74 | 2.51 to 4.74 | 90% |
| Holm oak | 14.01 to 14.10 | 10.65 to 10.31 | 17.60 to 17.88 | 10.30 to 17.88 | 98% |

Every plant reaches below its origin (0.3 to 0.4 m), so the old card stood that much too high. The
stone pine's crown leans off its trunk, so its picture must now reach the far side of the axis.

Objections sent to the builder:
- B1. The trunk axis costs texels (table). Another way keeps both: bake about the bounds' middle,
  store its offset from the origin, and move the card by that offset turned and scaled per card in
  the vertex shader.
- B2. R7 is not only inside the switch. With a 45 degree view, a new stone pine texel spans one pixel
  at 246 m at 1080 px, 328 m at 1440 px, 492 m at 2160 px (before: 223, 297, 446 m). The first group
  hands over at 244 m on High and 141 m on Low. So on Low, and on High at 1440 px or more, the card's
  texels are larger than pixels at the switch.
- B3. Picture references and docs shots move (rules 34, 44): impostor-turn and its three forms,
  impostor-handover, impostor-shadow, the Impostors demo, the docs shots of the forest, the atlas
  pair, the hand-over and the asset tool's output. None moved in the commit.
- B4. The asset tool refuses a model wholly below its origin. A model with its origin at its middle
  bakes a picture up to 1.5 times as tall (44% fewer texels). Its page in `docs/cli/null3d.md` says
  neither.
- B5. Culling (from the code). A card is culled by its quad's sphere: centre halfway up the quad,
  radius 0.707 x the larger of width and height (`crates/null3d-core/src/instances.rs`, radius times
  the largest axis scale). The old card stood on the lowest point, so all it drew lay in the quad. Now
  the part below the origin lies outside it. A tall thin model (0.3 as wide as tall) with its origin
  at its middle: sphere radius 0.35 H at 0.25 H up, but the model reaches 0.75 H from that centre.
  The Island's plants reach only 0.3 to 0.4 m below the origin, inside their spheres. Fix: the batch's
  `setBoundingRadius` from the picture, with a unit test.
- Nit: one comment line at the top of `bake.ts` is about 150 characters.

GPU check of ea31582e7 (High, WebGPU, lights off, 8 degree tilt; the builder's base bake on port 7380
from `review-far-card`, my rebake on port 7381 from `review-far-head`, both with the builder's base
near models; data `runs/head-{b,h}-{trees,shrubs}.jsonl`, `runs/place-{b,h}-*.jsonl`, table script
`compare-head.py`). Mass times distance squared in millions; "fade" is my emulation of the centred
fade (`centre=on`); the target is the plain crown near with that fade.

| Plant | Target | Card, centred fade, switch / far: base bake | Same, new bake | Card, today's fade, switch / far: new bake |
|---|---|---|---|---|
| Olive | 15.57 | 15.09 (-3%) / 14.44 (-7%) | 15.67 (+1%) / 15.38 (-1%) | 11.83 (-24%) / 10.91 (-30%) |
| Stone pine | 24.14 | 21.23 (-12%) / 21.14 (-12%) | 23.51 (-3%) / 23.51 (-3%) | 19.55 (-19%) / 18.20 (-25%) |
| Cypress | 28.43 | 28.25 (-1%) / 27.33 (-4%) | 28.98 (+2%) / 29.02 (+2%) | 26.55 (-7%) / 26.12 (-8%) |
| Holm oak | 44.71 | 42.72 (-4%) / 41.66 (-7%) | 43.17 (-3%) / 43.08 (-4%) | 39.96 (-11%) / 38.88 (-13%) |
| Oleander | 2.45 | 2.31 (-6%) / 2.31 (-6%) | 2.35 (-4%) / 2.31 (-6%) | 1.95 (-20%) / 1.78 (-27%) |

Far is 400 m (110 m for the oleander). Near (30 m), the new stone pine card is still 12% short (21.20).

- With a centred fade, the new bake holds every card within 6% of the target from the switch to far,
  and the stone pine moves from -12% to -3%. Without it, the cards still lose 7 to 30%.
- Placement fixed sideways: the stone pine card's middle was 54 px (1.2 m) beside the crown's at
  30 m, now 1 px; the olive's 20 px, now 0. At the switch every card's middle is within 0.6 px of the
  Island crown's, except the stone pine, 2.2 px low.
- R7 remains on the stone pine: at the switch its card is 64 x 70 px against 64 x 74 (plain crown)
  and 68 x 74 (Island crown); at 30 m 440 px wide against 488 and 510. The cypress card's tip is
  0.7 m short at 30 m (top 29 px low), in the hard cut too, so the bake drops the thin tip.
- The far-cards demo's code-made pine (my page switch `kind=demo-pine&scale=13`, the demo's own
  bake run in the page, its standard material for the mesh; `runs/demo-{b,h}.jsonl`). Mass x d^2 in
  millions, mesh / card today / card hard cut / card with the centred fade:
  60 m 46.2 / 48.0 / 49.2 / 49.3; 360 m (the demo's switch) 43.6 / 45.0 / 49.1 / 48.5;
  600 m 42.7 / 42.1 / 49.8 / 47.0. The base bake gives the same within 2%. So with the centred fade
  the demo's card is 11% heavier than its mesh at the switch and 10% at 600 m (today +3% and -1%);
  against the near mesh it is +5% and +2%. The opaque mesh itself loses 6 to 8% from 60 m out.
  Placement: the new card lines up sideways (left edge 453 px, as the mesh; base 444 px). The card
  drops the thin spire tip: at 360 m it is 43 rows tall against 47 for the mesh, at 60 m its top is
  24 px (1.1 m) low.
- Found while reading (before this task): the card's shadow lookup moves by the batch's `depth`
  alone, not times each card's scale (`cards.wgsl`, `shadowOffset`). The Island's cards stand near
  scale 1, but the demo scales its cards 9 to 17 times and passes the depth at scale 1, so its
  offset is 9 to 17 times too short.
- The plain crown with the builder's built leaf mips and the centred fade, switch / far against near
  (leaf-side figure): olive -70% / -84%, stone pine -32% / -58%, cypress -16% / -59%, holm oak
  -20% / -52%, oleander -12% / -29%.
- Uncommitted material, read only: the card adds its own half-change shift on top of the engine's
  now-centred fade (double shift); the per-texel view pick re-picks per pixel when the card moves on
  screen, with no temporal smoothing on any preset (sparkle risk). Both sent.

## Review of the builder's second step (uncommitted at the time)

The builder's working copy: the engine's fade centred on the cutoff in `cutout.wgsl`
(`saturate((alpha - cutoff) / fwidth + 0.5)`), and a bake that spreads each view's coverage into
whole texels with Roberts' R2 thresholds (`spreadCover`, in place of `keepCover`). The card keeps
the three-view blend (the working copy still had the per-texel pick and the card's own shift as its
default; the builder measured with the experiment bits set).

Setup: I applied only the builder's `cutout.wgsl` and `bake.ts` changes to `review-far-head`, on top
of my switches (card = blend, no own shift; `centre` off). My rebake from the raw models matches the
builder's `far-builds/fix2` byte for byte. Atlases: 2.7 MB for the five plants, against 3.6 MB at
the base.

Trap found: a WGSL library change reaches built-in materials when the dev server restarts, but
custom materials (the cards, the sway leaves) compile with the shader compiler in
`packages/vite-plugin/dist`, which holds its own copy of the library and is rebuilt only by
`bun run build`. My first sweep used the old compiler: the Island crown's picture was byte-identical
to the old fade's (`runs/stale/`). I then used the builder's rebuilt compiler (shader crate changes
identical to mine). Check: olive at 260 m, linear light, card 30.91, hard cut 30.80, card with the
card's own extra shift 36.77 (+19%: the double shift is real).

Measure: linear light (display-linear, decoded from the captured sRGB picture), sRGB in brackets.
The base gap restated in linear light, card against the Island crown at the switch: olive -38%
(sRGB -37%), stone pine -37% (-34%), cypress -19% (-19%), holm oak -13% (-13%), oleander -31% (-29%).

Card against the plain crown near (30 m, 20 m), both with the new fade, at the switch / far
(400 m, 110 m), percent, linear (sRGB). Data `runs/wip-<path>-*.jsonl`, table `wip-table.sh`:

| Plant | High WebGPU | High WebGL2 | Low WebGPU (no A2C) | High compat |
|---|---|---|---|---|
| Olive | +5 (+2) / +5 (+1) | +6 (+2) / +11 (+4) | +4 (-1) / +2 (-8) | +7 (+4) / +8 (+4) |
| Stone pine | 0 (-4) / +2 (-4) | +5 (0) / +1 (-3) | +9 (-1) / +1 (-10) | +6 (+1) / +8 (+1) |
| Cypress | +3 (+1) / +2 (+1) | +5 (+3) / +7 (+5) | +3 (-1) / +4 (-2) | +4 (+2) / +5 (+3) |
| Holm oak | -2 (-3) / -2 (-4) | -1 (-3) / +2 (0) | -3 (-6) / -3 (-8) | 0 (-2) / 0 (-2) |
| Oleander | +2 (-2) / -3 (-7) | +2 (-3) / +1 (-5) | +3 (-1) / +2 (-7) | +3 (0) / +3 (-2) |

Medium draws the same pictures as High on this unlit page (byte-identical). Near (30 m) the stone
pine card is still 9 to 11% short on every path; the others are within 5%.

- Box at the switch, High: stone pine card 66 x 71 px against plain 64 x 74 and Island 69 x 75 (the
  slab is mostly gone; before 64 x 70 against 68 x 74).
- Leaf-side figure, plain crown with the new fade, High, switch / far against near (linear):
  olive -53% / -78%, stone pine -22% / -47%, cypress -11% / -42%, holm oak -14% / -35%,
  oleander -5% / -19%. The Island crown at the switch: olive +27%, stone pine +26%, cypress +13%,
  holm oak +4%, oleander +27%.
- Near look: at 30 m the spread texels make the trunk's and limbs' edges ragged, and the crown's
  fringe a scatter of blocks (`runs/pine30-wip.png`, right). At the switch on High the card looks
  much more like the Island crown than the old slab (`runs/pine260-wip.png`).
- Motion (camera moving sideways in eighths of a pixel, mean change of a covered pixel's sRGB
  luminance from step to step, `runs/motion-wip.jsonl`): olive card 7.55 against Island crown 4.16
  and plain crown 7.39; stone pine card 4.50 against Island crown 4.53. The old bake's olive card
  with the old fade gave 7.66, so the spread texels add no sparkle. The olive card still changes
  1.8 times as much as its crown (no mip levels on the atlas).

### Open points on the second step (sent to the builder)

1. Lit with shadows (High, WebGPU), the card is lighter than the plain crown near, at the switch /
   far, linear (sRGB): olive -6 (-13) / -6 (-15), stone pine -4 (-11) / -2 (-10), cypress -1 (-6) /
   -1 (-6), holm oak -4 (-8) / -5 (-9), oleander +1 (-5) / -4 (-10). The hard-cut card shows the
   same gap, so it is light, not cover. The finish line asks for 3 to 5% in dark mass and mean
   brightness: the olive and the stone pine are outside it in display values. The newest bake
   (back faces' normals toward the eye, the builder's `fix3`, which my rebake matches byte for
   byte) may change this; to measure when the GPU is free (`samples-w3`).
2. WebGL2 and compatibility mode run heavy far out: olive +11% (WebGL2, 400 m), olive and stone
   pine +8% (compat, 400 m), in linear light; within 5% in display values. Their hardware resolves
   a part-covered pixel in display values, so it is a path property that the Island crown shares.
3. Experiment code in shipped files: `examples/lib/sway.ts` reads `__swayA2c`, `__swayNormal`,
   `__swayOrm` and `__swayBoost` from `globalThis` and has an `EXPERIMENT:` comment. The test
   pages `card-pair.ts` and its sketch carry many `EXPERIMENT:` switches.
4. `tests/pages/cover/` (untracked) holds about 3.7 MB of KTX2 leaf maps from the leaf-map
   experiment. It must not be committed unless a test needs it.
5. Picture references and docs screenshots (rules 34 and 44): none updated yet. The fade change
   moves every mask picture drawn with MSAA, and the bake moves every card picture.
6. The cover test's comment quotes one GPU's figures (0.37 to 0.47, 1.13). The owner's rule is that
   comments describe behaviour without hard figures; the decision record is the place for them.
7. The bake test checks each part's share in whole texels, but not the cut the card draws without
   MSAA (Low): under the bilinear filter an isolated whole texel cut at one half covers about 0.61
   of a texel. At Low's own switch the GPU result is within +2 to +6%, so this matters only where
   texels grow larger than pixels.

Newest bake (`fix3`: back faces' normals turned toward the eye), lit with shadows, High WebGPU,
card against the plain crown near, at the switch / far, linear (sRGB), `runs/wip-lit3-*.jsonl`:
olive 0 (-7) / 0 (-9), stone pine -3 (-10) / -1 (-9), cypress -1 (-5) / -1 (-5), holm oak -3 (-6) /
-3 (-7), oleander +3 (-2) / -2 (-7). In linear light all within 3%. In display values the faded
card is 5 to 8 points lighter than the hard-cut card (olive hard cut +1 (-3)), because its
part-covered pixels count less in display values: the measure ruling decides this. Unlit results
do not change with `fix3` (lights off draws black silhouettes).

2160 px frame, High, unlit, linear (sRGB), card at 260 m against the plain crown near at 30 m:
olive +4 (+1), stone pine 0 (-2). The card's crown is as solid inside its outline as the Island
crown's (80% solid pixels against 82%; plain crown 63%, `crownfill.ts`). The trunk's edge is
notched: the bake makes each part-covered edge texel whole or empty at random, so an edge loses
its place within the texel where texels are as large as pixels (`runs/k4-pine.png`).

Far-cards demo pine (`demo-pine`, scale 20, unlit, High), card against the mesh at 60 m times d²:
card +4 / +2 / +1% at 60 / 360 / 600 m (the mesh itself -7% and -9% far). The demo bakes at one
sample, so the new bake changes nothing there. Its card is 8 to 9% short at the tip and blocky at
60 m, as before (64 texels a cell); the demo only shows cards far off.

Motion on Low at its switch (150 m, no alpha to coverage, `runs/motion-low.jsonl`), mean change
per eighth-pixel step: olive card 5.14 against Island crown 3.47 and plain crown 10.76; stone pine
card 3.39 against Island crown 3.70. The whole-or-empty texels add no sparkle without MSAA either.

Download: card pictures 3635 KB at the base, 3046 KB at ea31582e7, 2765 KB with `fix3`.

Unit tests with the builder's newest bake: 85 pass, 0 fail
(`bun test --conditions=null3d-source ./packages/cli/src/assets/impostor.test.ts
./packages/impostors/src`). The cover test passed on SwiftShader and on the real GPU in the
builder's logs (`far-builds/cover-spec-sw.log`, `cover-spec-gpu.log`).

Low and Medium at their own switches (unlit, linear, card against plain crown near): Low 150 m
olive +6, stone pine +2, cypress +3, holm oak -2, oleander (40 m) +2; Medium 200 m olive +3, stone
pine +2, cypress +2, holm oak -2, oleander (55 m) 0. A 2160 px frame could not run: the GPU hold
began first.

## Review of da9827759 (light fix: back faces, roughness, file version 2, spread cover)

Setup: `review-far-head` moved to da9827759 with my test switches, and the centred fade kept in
`cutout.wgsl` to stand in for the coming per-material setting, which the owner's ruling turns on for
cards and leaves. Server 7381 on `samples-d` (my rebake of this commit).

Verified:
- My rebake from the commit matches the builder's `fix5` byte for byte. Its pictures equal `fix3`;
  the card files gain `roughness`: cypress 0.701, holm oak 0.643, olive 0.739, stone pine 0.734,
  oleander 0.709.
- Unit tests (`impostor.test.ts` and `packages/impostors/src`): 86 pass, 0 fail. API snapshot check
  passes. Fuzz target `impostor-atlas`: 10000 cases, 0 faults.
- An old card file is refused by its version first, with a message to bake again.
- Docs, D-274, the CLI page and the skill quick reference state the roughness and the back-face
  normal correctly.

Lit dark mass, High WebGPU, shadows on, card against the plain crown near, linear (sRGB),
`runs/wip-litd-*`: at the switch / far, olive -0.4 (-7.3) / -0.5 (-8.7), stone pine -3.4 (-10.9) /
-1.2 (-9.8), holm oak -4.0 (-7.5) / -4.5 (-8.8), cypress -2.0 (-7.4) / -2.0 (-7.6), oleander +2.4
(-2.7) / -2.4 (-7.7). All inside the 3 to 5% band. Against `fix3` (no roughness) the cards are
about 1 point lighter: holm oak -2.8 to -4.0 at the switch, cypress -0.7 to -2.0.

Lit on the other paths at this commit (shadows on; card against the plain crown near, linear
(sRGB); `runs/wip-litgl-*`, `runs/wip-litlow-*`):
- High WebGL2, switch / 400 m (oleander 70 / 110 m): olive +1.2 (-6.7) / +6.8 (-3.1), stone pine
  +3.1 (-5.6) / -1.6 (-9.0), holm oak -3.1 (-6.7) / +0.4 (-4.3), cypress +0.5 (-4.4) / +3.1
  (-2.2), oleander +2.6 (-2.7) / +2.2 (-3.3). The olive at 400 m is 1.8 points past the band
  (WebGL2's own alpha to coverage runs heavy, as unlit).
- Low (no MSAA, so the card is its hard cut), Low's switch 150 m / 400 m (oleander 40 / 110 m):
  olive +2.4 (-4.1) / -3.3 (-15.1), stone pine -1.2 (-8.5) / -3.6 (-17.2), holm oak -4.6 (-8.4) /
  -6.2 (-13.3), cypress -1.5 (-7.0) / +0.2 (-8.7), oleander +2.4 (-0.6) / -2.2 (-11.1). The holm
  oak at 400 m is 1.2 points past the band. Display values run 9 to 17 points lighter far out on
  Low, where only FXAA makes part-covered pixels.

Points (minor, none blocks the commit):
1. Two sources of roughness. The bake reads the file's factor (leaves 0.62 to 0.70, bark 1), but
   the Island draws its leaves at the wind material's default of 0.85, because it passes no
   roughness, and its bark at 1 times the bark map. So the card is glossier than the crown it
   replaces. With 0.85 given to the card, its dark mass moves 0.3 to 0.8 points toward the crown
   (`runs/wip-litr-*`). The Island's sample tool also ignores a roughness texture, where the asset
   tool multiplies by its mean, so the two bake paths differ for the same model.
2. The commit message says each card takes its plain crown's light within 6% at 30 m. Not
   reproduced in my lit frame (sun with shadows, camera tilted 8 degrees): by the builder's own
   light measure (one minus lit over unlit darkness), the cards at 30 m are 21% (olive) to 58%
   (cypress) brighter than the plain crowns. The cypress card at 30 m has a pale sheen on its upper
   half and a sharp light step across its middle (`runs/cypress30-lit.png`); the step predates
   this commit, and the Island crown shows a like step at 260 m (`runs/cypress260-lit.png`). At the
   switch the light share is within -1 to +12%. Cards only draw from the switch out.
3. The asset tool's roughness from a metallic-roughness texture has no test. The CLI docs do not
   say that this texture must be PNG or JPEG too: a model with a WebP roughness map now fails
   where it baked before. The mean covers the whole texture, texels that no part uses included.
4. At this commit the Island still loads the pinned samples: base-bake cards whose file has no
   roughness, so they light matte. The samples must be published again (open point 3).

## R8. From half of all directions the card shows views 18 degrees too high (confirmed on GPU and in code)

Severity: high (blocks the verdict). Predates this work (the octahedral layout is on main), but the
finish line covers it.

Found by a camera-turn sweep (`runs/wip-highturn-*`, lit, shadows, High WebGPU, at da9827759). All
earlier sweeps used turn 0 only: the test sketch's `number()` returns 0 for a missing parameter,
because `Number(null)` is 0, so the 45-degree default never applied. Card at 260 m against the
plain crown near at the same turn, linear:

| Plant | 0 | 45 | 135 | 225 | 315 |
|---|---|---|---|---|---|
| Olive | -0.4 | -0.8 | -7.0 | -5.4 | -7.0 |
| Stone pine | -3.4 | -5.4 | -11.9 | +25.6 | +35.0 |
| Holm oak | -4.0 | -6.9 | +0.8 | -0.5 | -10.2 |
| Cypress | -2.0 | -0.8 | -4.0 | -4.1 | -4.7 |

From 225 and 315 degrees the stone pine's flat umbrella shows as a deep dome
(`runs/pine315-far.png`, `runs/pine315-near.png`).

Cause: `octahedralCode` (cards.wgsl) and `frameOf` / `frameDirection` (octahedral.ts) fold the
direction in the tree's frame with z as the pole, but y is up. The half of the horizon in front of
+z lies along the atlas's middle row (views at 0 degrees). The half behind -z folds onto the square's
left and right edges, whose nearest cell centres are at 18 degrees elevation. The card's cells and
weights for an eye 8 degrees up (my trace of `cellsAt`): turns 0 to 180 use 0-degree views within
about 15 degrees of azimuth; turn 225 uses cells at 18 degrees, 27 and 63 degrees off; turn 270 one
cell at 18 degrees, 18 off; turn 315 cells at 18 degrees, 27 off. The back half barely blends, so
its views pop as the camera moves. The Island turns stands at random over the full circle
(`turn: turn * 6.3`), so about half its cards meet the poor side.

Unlit (cover alone, High WebGPU, `runs/wip-unlitturn-*`), stone pine card against the plain crown
near at the same turn: turn 45, -2.4% at 260 m, -16.4% at 30 m; turn 315, +48.0% at 260 m, +13.8% at
30 m. So the gap is cover: the 18-degree view shows more of the canopy's top.

Base against current, unlit, High WebGPU, card at 260 m against the plain crown near at the same
turn, linear (`runs/turn-7380-*`, `runs/turn-7381-*`; the current run was cut by a GPU hold):
stone pine base 0 -25.3, 90 -29.9, 180 -25.2, 270 +25.7; da9827759 0 -0.1, 90 -8.0, 180 +1.1, 270
+45.1. Olive base -15.1 / -18.0 / -20.5 / -5.6; da9827759 0 +4.9, 90 +5.9. The jump from the poor
side (about 50 points for the pine) is in the base; the builder's fixes moved every turn by about
+25 points. Lead: in this task; vertical pole required, upper-half map if it measurably helps; all
verdict figures at four or more turns, lit and unlit, on High, Low and WebGL2. Test sketch's
missing-parameter default fixed in my copies; the builder fixes its branch.

Baseline before the view fix: da9827759, unlit, High WebGPU, card at the switch against the plain
crown near at the same turn, linear (sRGB), `runs/dturn-unlit-*`:

| Plant | 45 | 135 | 225 | 315 | Mean |
|---|---|---|---|---|---|
| Stone pine | -2.4 (-6.1) | -9.7 (-10.7) | +38.7 (+34.2) | +48.0 (+42.6) | +18.7 |
| Olive | +2.8 (-0.2) | -2.7 (-5.2) | +9.1 (+5.5) | +8.3 (+3.6) | +4.4 |
| Holm oak | -4.2 (-5.6) | +3.6 (+1.7) | +5.5 (+3.9) | -4.5 (-6.2) | +0.1 |
| Cypress | +3.2 (+1.8) | +1.0 (-1.1) | +1.4 (-0.1) | +1.1 (-0.6) | +1.7 |
| Oleander | +1.5 (-1.6) | +1.2 (-0.8) | +1.6 (-3.9) | +7.8 (+3.4) | +3.0 |

Suggested fix: pole on the vertical axis, preferably a hemi-octahedral map of the upper half (trees
are not seen from below), which gives every azimuth the same coverage and twice the views for the
atlas. Then rerun every check at several camera turns.

Low holm oak at 400 m, lit, four turns (lead's noise check): 45 -8.2, 135 +1.6, 225 -0.2, 315
-10.2; mean -4.2 (with turn 0, -4.6). Passes under the lead's rule. A repeat of one pose gives the
same picture to the byte, so the spread is the light side, not noise.

Lead's ruling: the WebGL2 olive at +6.8% at 400 m passes as a known path difference (that path's
own alpha to coverage).

## Review of 8050a9103 (views about the vertical axis) and 292d09605 (asset tool roughness)

Copy: `$S/review-far-head` detached at 8050a9103 with my switches and the centred fade; server 7381
on `samples-v3` (my rebake, `v3-build`). Previous copy state kept in
`review-far/head-state-da98-backup.patch`.

Verified (no GPU):

- Rebake from raw (`rebake.ts`) matches `far-builds/fix6` byte for byte, all 14 files. The builder's
  samples list (`far-builds/manifest-fix6.json`) matches those hashes.
- Unit tests: 90 pass, 0 fail (`runs/unit-v3.log`). API check: all 15 packages match
  (`runs/api-v3.log`). Fuzz `impostor-atlas`: 10000 cases, 422 read, 9578 refused, 0 faults.
- Mapping: the TS `viewPlaceInto` / `frameDirection` and the WGSL `viewPlace` / `cellsAt` agree
  (rotated hemi-octahedral square; `|x|+|z| = max(|u|,|v|)`, so `frameDirection` inverts it). Below
  the horizon a direction takes its level place; continuous at the horizon, so no pop there.
- Docs figures, my own computation (`review-far/viewgap.ts`): worst angle to the picked view 39.2
  (4x4), 33.4 (5x5), 15.2 (10x10) degrees; 5x5 has 16 level views 18.4 to 26.6 degrees apart and
  rings at 45.0, 54.7 and 90 degrees. Matches docs/api/impostors.md and D-274.
- Commit message's unlit means equal the builder's run files (`runs/builder-turn1.txt`).
- 292d09605: a roughness map that is not PNG or JPEG now keeps the factor alone; docs say so. Reads
  right. (A KTX2 model still fails on its base colour map first, as documented.)

Open points (sent to the builder 19:1x; blocker copied to the lead):

1. Blocker, from the builder's own run files (tilt 8, four turns, `far-runs/turn1-*`), not yet
   rerun by me. Lit, linear (sRGB): High at the switch stone pine -5.6 (-12.2), olive -4.3 (-11.1),
   holm oak -5.7 (-10.4), cypress -1.6, oleander +5.3; at twice the switch olive -8.2 (-15.7), holm
   oak -5.0, stone pine -4.7, oleander +6.3. Low at 150/40 m: olive -5.4, holm oak -4.9, stone pine
   -3.0, cypress -1.0, oleander +2.9. Unlit passes (High -2.7 to +4.7; Low -2.2 to +3.9). Lit runs 3
   to 6 points below unlit for the trees.
2. New, CONFIRMED ON GPU (19:42; `runs/v3-top88-unlit`, `runs/top88-stone-pine.png`,
   `runs/top88-oleander.png`; outline overlap by `shapecmp.ts`): from 88 degrees up the card shows
   the same picture at every camera turn while the mesh turns. Overlap card/plain at 260 m (70 m
   oleander), turns 0/90/180/270: oleander 52/53/84/54, stone pine 39/44/70/44, cypress
   70/74/86/77, holm oak 83/81/91/82; only turn 180 (eye on the tree's -x side) lines up. Lead's
   ruling: real; the card turns its own lookup (sent to the builder). The view from straight above
   has one fixed rotation. `viewFrame` gives it up = tree +x (no upright part); the card's frame turns with the
   camera's azimuth (`cardFrame`), so the top picture lines up only for an eye on the tree's -x side
   and blends in turned by up to 180 degrees elsewhere. It carries a quarter or more of the weight
   above about 60 degrees. The old layout had no exact top view on odd grids. Suggested fix: map the
   card point into each picked view's own picture axes, or turn the top cell by the eye's azimuth.
3. Heights: the builder's runs and mine use tilt 8. At 8 degrees about a quarter of the weight goes
   to the 45 to 55 degree ring; nothing lies between 0 and 45 degrees. To measure: 0, 20, 40, 60.
4. The samples list in the branch still points at the base bake. The Island's card list carries no
   format version, so old pictures would load into the new layout silently. Must land with the
   final commit.
5. Question: was the upper-half layout measured against a whole-sphere layout with the vertical pole
   (the lead's "if it measurably helps")?

GPU runs (`review-far/run-v3.sh`, stages top, main, split, tilt; 19:19 to 20:41; no failed page).
Summaries: `runs/v3-summary.txt` (`sum-v3.ts`), `runs/v3-lit-summary.txt` (`sum-lit.ts`). My High
unlit and lit means equal the builder's to 0.1.

Lead's ruling (19:2x): unlit (cover) against the near crown times d²; lit against the plain mesh at
the switch distance, with the near-crown figure beside it; band 5%. The plain mesh at the switch has
lost 10 to 55% of its cover (leaf side), so I judge its light part only: light = (card lit / card
unlit) / (plain lit / plain unlit) at the same distance and pose; ruled = cover x light. Sent to the
lead for confirmation.

Means over turns 45/135/225/315, tilt 8, linear (switch / twice the switch):

| Plant | High unlit | High lit ruled (near) | Low unlit | Low lit ruled (near) | GL unlit | GL lit ruled (near) |
|---|---|---|---|---|---|---|
| Stone pine | -2.2 / -1.0 | -3.2 / -1.0 (-5.6) | 0.0 | -2.2 (-3.0) | +0.5 / +7.4 F | -1.0 / +6.5 F (-2.3) |
| Olive | +1.6 / -2.7 | -0.9 / -7.1 F (-4.3) | -0.2 | -1.2 (-5.4) | +4.3 / +0.8 | -3.0 / 0.0 (-0.6) |
| Holm oak | -2.7 / -2.0 | -3.5 / -1.7 (-5.7) | -2.2 | -4.4 (-4.9) | -1.3 / -0.9 | -2.6 / -3.3 (-4.0) |
| Cypress | +2.5 / +1.7 | +2.0 / +0.9 (-1.6) | +3.0 | +0.7 (-1.0) | +2.9 / +1.9 | +1.4 / -1.8 (-1.1) |
| Oleander | +4.7 / +5.3 F | +3.7 / +1.9 (+5.3) | +3.9 | +3.5 (+2.9) | +4.0 / +7.7 F | +2.0 / +3.3 (+4.9) |

Camera height, unlit, High, switch, against the near crown: 0 degrees pine -7.3 F; 20 degrees pine
-19.4 F, cypress +6.2 F, oleander +12.2 F; 40 degrees pine +12.1 F, olive +7.8 F, cypress -10.5 F,
oleander +25.2 F; 60 degrees pine -10.9 F, cypress +23.9 F, oleander +43.8 F. Caveat: the near
crown's perspective moves the target at steep heights; rerun against a narrow-lens target
(`run-v3b.sh fov`, `sum-tgt.ts`).

Lead's rulings (20:5x): lit reading confirmed; pass rule = four-turn mean within 5% and each turn
within 10%; WebGL2 past the switch (pine +7.4, oleander +7.7) passes under the cover test's
0.85-1.2 allowance; High oleander +5.3 and lit olive -7.1 at twice the switch are real fails (sent
by the lead); camera-height set at 0/15/20/30/40/60, High, lit and unlit; hold the High and WebGL2
four-turn rerun until the fade commit lands.

Narrow-lens target (`runs/v3t-sum-a.txt`; plain mesh at the switch distance through a lens of
5.473 degrees, 13.5 for the oleander, so it keeps its near size and detail with the far view's
perspective). Card unlit, High, mean (single turns), linear:
- 0 degrees: pine +4.1, olive +2.3, holm oak +0.6, cypress +1.2, oleander +2.6. Pass.
- 8 degrees: pine -4.6 (turn 315 -10.7 FAIL by the single-turn rule, turn 45 -8.1), olive +2.4,
  holm oak 0.0, cypress +1.3, oleander +4.1.
- 20 degrees: pine -23.0 FAIL (-21.9/-20.6/-23.3/-26.0); olive +1.3, holm oak -0.8, cypress +1.8,
  oleander +1.2 pass. The near crown misled at steep heights: oleander +12.2 against it, +1.2
  against the narrow lens; near crown against narrow lens at 0 degrees: pine +13.1.
Sent to the builder with three fix options (closer grid lines near the horizon, seven by seven, or
a dithered view choice in place of the averaged coverage); copied to the lead.

Cause, confirmed on the CPU (`review-far/blendcut.ts v3-build`): the atlas's texels are whole or
empty, so after the 2x2 mip average a texel that one view alone covers keeps about that view's
weight, and the cut at 0.5 keeps it only where that weight passes one half. The blend shows the
heavier view's outline. Stone pine along azimuth 45 (level view col 4 row 2; view above col 3 row
2, +156% cover): weight 0.59 on the level view (a camera at 20 degrees) cut blend -3% against the
level view, dithered +64%; 0.50/0.50 cut +82%; 0.41 cut +73%. So the pine's far cover jumps by about
85% as the camera rises past about 24 degrees: a pop. Olive +32% between the two views, holm oak
+19%, cypress -38%. Sent to the builder and the lead. GPU sweep every 2 degrees from 10 to 34 queued
(`run-v3d.sh`, `runs/v3-tiltstep`).

Lead's pass bar (22:0x): in the sweep every 2 degrees from 10 to 34, no step between neighbouring
heights above 5% of cover, at four turns, on High, Low and WebGL2. Before figures (today's build,
High, unlit, stone pine and olive only, as the lead asked; `runs/v3-tiltstep-high-sum.txt`):
stone pine largest step +42.9/+55.8/+55.5/+41.7 (turns 45/135/225/315), all between 24 and 26
degrees; turn 45 cover 344 ... 376 at 24, 540 at 26, 730 at 34; picture
`runs/tiltstep-pine-24-26.png` (22/24/26/28: flat umbrella, then dome). Olive +3.6/+6.1/+4.5/+6.6
(22 to 28). Both fail. Full sweep for the fixed build: `run-step-full.sh <name>`, `sum-step.ts`.

Narrow-lens target, further heights (`runs/v3t-sum-b.txt`), High unlit, means: 15 degrees pine
-19.1 F, others pass; 40 degrees pine +19.5 F, olive +8.5 F (turn 315 +14.4), holm oak +5.3 F,
cypress -17.0 F, oleander +1.1; 60 degrees cypress +13.5 F, oleander +6.9 F, pine +3.4, olive +1.8,
holm oak -1.7. Low 8 degrees: all pass (pine -3.2, worst turn -8.3). Low lit with the Island's 250 m
reach, ruled: pine -1.0, olive -1.0, holm oak -3.6, cypress +1.8, oleander +2.1; worst turn -7.9;
all pass. Stopped by the 22:03 hold: 30-degree target, lit runs per height, one-view check
(`run-v3e.sh`). Lead (22:1x): dropped on today's build, since the dithered build replaces the
blend.

Plan for the builder's dithered build (lead's ruling): six turns (22.5, 45, 67.5, 135, 225, 315);
pass bar = mean within 5%, each turn within 10%, no step over 5% between neighbouring heights.
`review-far/run-dither.sh <name> [step|heights|main|all]`:
- step: full 2-degree sweep 10 to 34, High, Low, WebGL2, narrow-lens target on High
  (`sum-step.ts runs/<name>-tiltstep-<preset>`);
- heights: 0/15/20/30/40/60 on High, unlit against the narrow-lens target
  (`sum-tgt.ts runs/<name>-h<tilt>-unlit runs/<name>-t<tilt>`), lit with the 600 m reach
  (`sum-lit.ts runs/<name>-h<tilt> litreach`);
- main: 8 degrees, High/Low/WebGL2, unlit and lit with the Island's reach, targets
  (`sum-lit.ts runs/<name>-<preset> litreach`, `sum-tgt.ts runs/<name>-<preset>-unlit runs/<name>-t8-<preset>`).
About 3,600 pictures. Before running: move `review-far-head` to the build with my switches
(`sway.ts`, `batch.ts`, `cards.wgsl`, `card-pair.ts`, `card-pair-sketch.ts` incl. `shadist`/`fov`),
rebake and compare with the builder's atlases, mirror the samples, restart 7381, and check whether the
centred fade emulation is still needed (the per-material fade commit).

Test gap: the page's shadows do not reach 260 m (lit and no-shadow masses equal to the byte for card
and plain at 260 m; differ at 70 m). The Island's reach is 600 m (High) and 250 m (Low). Switches
`shadist` and `fov` added to my copy of the page (and passed through `card-pair.ts`); one pose with
reach 600 moved the card 0.4%. Rerun lit at four turns with the Island's reach (`run-v3b.sh shadow`).

## Findings, most severe first

### R1. The mesh at the switch is much fuller than the silhouette that the bake records (confirmed on CPU)

The Island's leaves draw with the demo's sway material (`examples/lib/sway.ts`). Its surface grows the
leaf map's alpha with the mip level that it reads: alpha times (1 + 0.25 x mip). The bake
(`bakeImpostorAtlas`, called from `tools/samples/blender/impostor-cards.ts`) reads the leaf map at full
size with no boost. So the bake stores the full-size cut-out, and the mesh at the switch draws a fuller
one.

Model: `bun $S/review-far/leaf-mip.ts $S/far-builds/raw/trees.glb 260` (and `shrubs.glb 70`), on the
card comparison page's view (1080 px, 45 degrees). Share of the leaf map past the cutoff:

| Leaf map | Mip read at the switch | Boost | Full size | At that mip, no boost | At that mip, boosted (mesh) |
|---|---|---|---|---|---|
| Cypress (260 m) | 6.9 | x2.72 | 36.3% | 26.2% | 64.6% (x1.78) |
| Holm oak (260 m) | 6.6 | x2.65 | 36.5% | 28.6% | 64.8% (x1.78) |
| Olive (260 m) | 6.9 | x2.72 | 18.4% | 10.3% | 45.1% (x2.45) |
| Stone pine (260 m) | 6.1 | x2.52 | 13.9% | 10.0% | 23.5% (x1.69) |
| Oleander (70 m) | 5.8 | x2.46 | 25.5% | 23.1% | 36.5% (x1.43) |

The figures per leaf card do not carry over to the crown one for one, because leaves overlap. But
the olive has the largest boost and the largest gap (-42%), and the dense holm oak the smallest
(-12%). The prototype's `cover-texels.txt` in the scratchpad gives the same shares from the built
maps (olive at 16 texels: 0.168 plain, 0.359 boosted).

Consequence for the fix: the boost belongs to a demo material, not to the package. A plain engine
material with a cut-out has no boost, and its far mesh is *thinner* than full size (column "no
boost"). So a blanket "make the card fuller" in the package would be wrong for every user who does
not use the sway material. The fix has to say which far look the card matches, or the bake has to
take that look from its caller.

### R2. Alpha to coverage thins the card, and more so as it gets smaller (confirmed on CPU)

The card material is a `mask` material, so it takes alpha to coverage by default on Medium, High and
Ultra (MSAA). The engine fades coverage from 0 at the cutoff to 1 over `fwidth(alpha)`. The atlas has
no mip levels (`loadImpostorAtlas` and the Island load it with `mipmaps: false`), so a far card reads
1.5 to 5 texels a pixel and its alpha changes sharply from pixel to pixel: much of it lands on the
fade.

Model: `bun $S/review-far/card-a2c.ts <colour png> <w> <h> <room> <dists>` on the atlases the brief
measured (`build-new5`, the same files as `thin-samples`). Cover of the card's area, middle row of
views, four pixel phases:

| Card | Switch: alpha to coverage / hard cut | 1.5 x | 2.3 x |
|---|---|---|---|
| Cypress | x0.92 | x0.90 | x0.82 |
| Holm oak | x0.92 | x0.89 | x0.85 |
| Olive | x0.75 | x0.71 | x0.65 |
| Stone pine | x0.81 | x0.72 | x0.65 |
| Oleander (70, 120, 200 m) | x0.84 | x0.78 | x0.72 |

So the card fades with distance on MSAA presets even with no mips. Low (FXAA) has no alpha to
coverage, so a fix in the coverage fade moves Medium and up but not Low. Both must be checked.

### R3. The blend of three views thins sparse crowns (confirmed on CPU, worst case)

Each view's cut is tuned alone by `keepCover`. The material blends three views' alphas, then cuts.
Where the views do not overlap, a texel covered in one view reads about one third and drops. Model at
equal weights (the worst case; the real weights vary with the direction), hard cut, against the mean
of the three views' own covers: stone pine x0.71, olive x0.91, holm oak x0.97, cypress and oleander
x1.00. The builder's `?views=1` page option measures this on the GPU.

### R4. The bake under-counts cover where the leaf map's alpha is below 1 (confirmed on CPU, small)

`resolve` sums each covered sample's alpha, not 1, although the doc comment says "the share of all
its samples that the object covers". A sample that passes the cutoff draws on the mesh, so it should
count whole. Mean alpha of the texels that pass: stone pine 0.924, olive 0.978, cypress 0.986, holm
oak 0.987, oleander 0.991. So the pine's card loses about 8% of its cover in the bake, the others 1
to 2%. `keepCover` then holds the cut to that smaller sum.

### R5. Bakes at one sample skip the cover keeping and the edge fill (confirmed in code)

`bakeImpostorAtlas` runs `resolve`, and with it `keepCover` and `fillEdge`, only when `samples > 1`.
The asset tool (`null3d assets impostor`, `packages/cli/src/assets/impostor.js`) and the far-cards
demo (`examples/impostors/forest.ts`) bake at the default of one sample. Neither gets the cover
keeping. "Every user of far cards gets the fix" needs these two paths in the check, and the asset
tool's files in the tests.

### R6. Scope gaps in the brief (to the lead)

- The Creek has no far cards on this base. `createImpostors` is not used anywhere under
  `examples/showcase/creek`, and `git log -S createImpostors -- examples/showcase/creek` on this branch
  is empty. The finish line asks to check "the Creek's far cards".
- The base commit (6667a599d) took the measurement options out of the card comparison page
  (`?shadows`, `?tilt`, `?preset`, `?pixels`), so `$S/thin-sweep.ts` does not run on it. The builder
  has put some of them back in its working copy, uncommitted.
- The brief's figures came from the prototype's page with shadows on, High, and an 8 degree tilt,
  and from the `build-new5` atlases, not the pinned samples' atlases (these are an older bake:
  olive colour atlas 151 KB pinned against 300 KB measured).

## What I will check when the fix lands

- Each cause measured on the GPU, apart: lights off (cover alone), lights on without shadows, and with
  shadows; one view against three; alpha to coverage on and off; the mesh with and without the boost.
- The card's dark mass and brightness against the crown at the switch and at 1.5 and 2.3 times it,
  for all five Island plants, on Low and High, WebGPU and WebGL2, at 1080 px and at the Island's own
  canvas size.
- The far-cards demo (solid code meshes, standard material, one sample, 64 texels): the fix must not
  make its cards fuller than its meshes.
- An asset-tool bake of a cut-out model with a plain material.
- Motion: a fix that hard-cuts the alpha, or picks a view per texel, can shimmer as the camera moves.
  Stills cannot show that. A short capture at the switch while the camera moves. Tool ready:
  `bun $S/review-far/motion.ts --server <url> --kind <plant> --dist <m> --steps 8 --step 0.125
  --variants '...'` (camera moves sideways in eighths of a pixel, page switch `pan`). Baseline at
  ea31582e7, olive at 260 m, mean change of a covered pixel's luminance from step to step: card
  (three-view blend) 7.66, card hard cut 5.03, Island crown 5.93, plain crown 9.01.
- Shadows of the cards (their caster tests the same alpha), the first frame, the load time, the
  atlas size in the download and in GPU memory if mips are added.
- Tests, image references and docs screenshots for every picture that moves (rules 34 and 44), the
  API snapshot, docs and skills.
