# Review: leaf thinning in the engine and the asset tool (Task A)

Reviewer of builder `leaf-thin-engine`. Review copy: `$S/review-leaf-thin-engine` (detached, from the
builder's pushed branch). Ports 7380 and up.

Status: my copy holds 12d093253 plus the builder's uncommitted work (`$S/wt-builder-10.patch`)
and its local plant files, built. Verdict so far: NOT READY. F14 fixed in the builder's
uncommitted work (CONFIRMED in browser and by test), F16 closed.

Final verdict checklist (each must land and be checked):
1. Lamp shadows thinned by the lamp's own shadow-map pixels: camera walk, grove shadow triangles no
   more than the same crowns without cards, the WebGL2 lone-crown check.
2. Card builds only for cut-out materials that draw card meshes: material test counts back to
   main's 240 / 273; a custom cut-out material on cards still thins and never vanishes; a custom
   opaque one draws whole; both paths.
3. Cover within +-5% of the full leaves at every distance for every plant, on High and on Low,
   with per-plant grow values from the asset tool.
4. The maples rebuilt with Blender 5.3.1; the final plant build with a matching sample list from
   the builder; the final review runs on that build (growth points checked in the files).
5. Thinned levels sharing one index buffer view.
6. Wind materials: the file's roughness, no alpha boost, the centred fade (after the lead merges
   the far-card branch).
7. The Creek scene loading the pines' bodies nodes.
8. Firefox's CI parts set to what the model needs after the card-build cut.
9. The Island drive difference against main explained (thinning on, off, and a repeat), and
   D-466's sentence fixed to match.
10. Redrawn card tree picture references and the rewritten stored card tree (builder reports both
   sets moved 1.34% to 1.39% of pixels; asset tool tests 23 of 23): check when committed.
11. The plant files published and pinned at the end (lock and list committed together).

## Baseline before the change (6667a599d, my copy, built)

- Level unit tests (runtime levels, level task, levels, level rule, the asset tool's levels): 63 of
  63 pass (`$S/review-lte-base-unit.log`).
- The core's level-rule Rust tests: 32 of 32 pass (`$S/review-lte-base-cargo.log`).
- The build warns that `js/gltf-worker.js` has 142 bytes left of its budget and the WebGL2
  main-thread start 2,764 bytes (`$S/review-lte-build.log`).

## Design objections (D-466 at 1a5e8f83d), most severe first

Each is checked against the code at 6667a599d. "Confirmed" means I read the code that shows it; none
is a run yet, because nothing is built.

1. **A governor step pops every thinned plant at once (blocking).** The keep share reads the
   governed `lodThreshold`. The governor doubles it, up to twice (`presets.ts`, `governorLevels`).
   One doubling doubles E and quarters k in one frame: three quarters of the kept cards vanish and
   the rest grow 2x, on every plant at once. The record's own rule ("no step") fails at each step.
   Measured levels fade in this case today (`MEASURED_FADE_FROM`); thinning has no such band. Fix
   options: read the preset's own threshold for k, or move k toward a new threshold over a short
   time. The governor's render-scale steps move k too (by the square of the scale); measure that
   one. Confirmed in code.
2. **Card record at location 9 breaks the motion builds (blocking).** The motion build's last-frame
   rows sit at locations 13 to 15 (`lib/motion.wgsl`, `LastIn`). Moving the instance rows to 10 to
   13 collides with them, and moving those to 14 to 16 passes the 16-attribute limit (rule 6).
   CARDS never builds with skins, so locations 6 and 7 are free in every CARDS build: put the
   record there and move nothing. Confirmed in code.
3. **WebGL2 copies in a fade band need two words (blocking).** On WebGL2 a fade bucket's entry is a
   pair, entry then fade (`lib/mesh.wgsl`, `instance_lod`). A thinned copy inside a draw-range edge
   (the hand-over to the far card, with `lodFade` on, Medium and up) or the hide band needs its fade
   and its keep share. The design gives it one word. Confirmed in code.
4. **Spot and point light shadows go stale with no bound (blocking).** A shadow tile keeps its depth
   until a caster, light or structure changes (`shadow_tiles.rs`, "When a tile draws"). A
   camera-driven keep share changes none of those, so a tile keeps the shape of the share it drew
   with, however far the camera moves. The design covers only the sun's cascades. Confirmed in
   code.
5. **A staged file draws a sparse crown (blocking).** Prefix levels share the base mesh's vertices,
   so `--stages` may split them into downloads. While a finer stage is pending, or set aside
   because it never drew, the copy draws a coarser prefix at the keep share of its distance: the
   prefix's cards stay at their own size, and the crown shows holes. Fix: the culling writes
   `min(k, safe share of the level it drew)`, which is a no-op whenever the drawn level is the
   k-level, or card meshes stay out of stages. From code reading; to confirm in a run.
6. **The near side of a large card mesh over-thins (major).** k reads the error distance: halfway
   into the bounds, up to twice the nearest point. For one plant this is small. For one mesh that
   holds many plants (a hedge, a bed of tufts merged in Blender), k is up to four times too small at
   the near side. The card switch can read the nearest point instead, as distance and coverage
   levels do, with k from the same value.
7. **Non-leaf cut-out quads would thin from files (major).** "Mostly cards with a cut-out material"
   also fits fences, grates, railings and banners made of separate quads. Today's card step hides
   under a pixel; thinning from 12 pixels shows them losing panels. Needs an aggregate test (for
   example the cards' summed area against the crown box's projected area, so a single layer never
   thins), a number for "mostly", a report line for each thinned mesh, and an opt-out.
8. **Meshes made in code lose their triangle order (major).** Rank-sorted triangles change the
   `triangle` index that raycasts report (`queries.ts`, `RaycastHit.triangle`), against the promise
   in `docs/concepts/lod.md`. Keep the base mesh's order, add the record per original vertex, and
   give each prefix level its own index list. Say what `updateVertices` does to a card mesh (the
   record goes stale).
9. **A pair that cannot take CARDS must fall back in every view (major).** Blended leaves, debug
   views and the index-read test switch draw unthinned. Their level pick, and their casters, must
   then skip the prefix levels too, or a prefix drops cards that nothing shrank.
10. **Custom materials build twice the masked variants (cost).** Listing CARDS in the custom
    materials' template builds CARDS variants for every `materials.shader` material, on cards or
    not. Measure the build time and each material's module size.
11. **Size budgets (cost).** `js/gltf-worker.js` has 142 bytes left of its 18.5 KB budget, and the
    WebGL2 main-thread start 2,764 bytes (my build of 6667a599d). The `_CARD` reader and the new
    setting land there. Only the owner raises a budget.
12. **Record errors (minor).** The stone pine's floor by the record's formula is 0.071, not 1/16
    (1.48 / (0.45 x 12.3), squared). `DEPTH_MULTISAMPLED` is listed by the decal templates of
    `lit.wgsl`; rule 27 still holds while they do not list CARDS, but the record should say so and
    a test should hold it.
13. **Rank determinism and storage (minor).** Use squared distances and an index tie-break, so Bun
    and the browser's workers rank alike. Say how the rank is stored in the quantized type.
14. **Public API (question).** `level-rule.ts` exists so a scene that budgets triangles asks the
    engine's rule. Does it, `MeshLevel` and `mesh.levels` show the card switch and the keep share?

## What I check the design against (from the engine as it stands at 6667a599d)

These are the places where the prototype's method meets engine facts that the prototype did not
have to face. Each needs an answer in the design, or it becomes a finding.

1. **Where the keep share lives on WebGPU.** The level pick runs in the culling shader
   (`crates/null3d-shaders/wgsl/cull.wgsl`, `level_of`), not in Rust, on the GPU-driven path. Rust
   only counts copies there (`gpu_driven/copies.rs`, `pick_span` over a distance window). A copy is
   four `vec4u`: three matrix rows and (material, first joint, source, fade). No word is free. The
   keep share must reach the vertex shader per copy (rule 7: vertex buffers only), and the cull
   shader must compute the same value as Rust's rule, with a test that holds the two together
   (as `the_shaders_write_and_read_the_level_code_with_these_bits` does for the level code).
2. **WebGL2.** The CPU cull writes index entries into a texture; only fade buckets carry a second
   word (`lib/mesh.wgsl`, `instance_of`). Clustered batches (`shift` > 0) draw 2^shift rows per
   entry, so a per-row keep share does not exist there unless the design adds it. The shader's keep
   share and the picked prefix must come from the same value per entry.
3. **Shadow views.** Today a shadow view measures errors in its own texels
   (`LevelRule::for_light`, `frame.rs` `shadow_level_view`), so a cached far cascade stays valid
   while the camera moves. Two needs: the keep share in a shadow view must be the camera's (its
   factor from render height, `P[1][1]` and `lodThreshold`, which the light's rule does not carry),
   and the prefix level that a shadow view picks must come from that same camera value. A prefix
   picked by light texels can be coarser than the camera's keep share allows, which drops unshrunk
   cards from the shadow (a pop in the shadow only).
4. **Prefix switch measure.** A prefix level must switch from the keep share itself (for example a
   new switch kind whose value is the level's safe share), not from a fixed `distance` or `error`:
   a fixed distance ignores render height, field of view, render scale and `lodThreshold`, and the
   governor moves the threshold live. `Levels::set` checks the order of values per measure; a share
   falls from level to level. `pick`, `pick_both`, `pick_span` and the shader's `level_of` all need
   the new measure, and `pick_span`'s window must stay monotone.
5. **Bias.** A bucket's bias divides the level factor. It must move the keep share and the prefix
   pick together.
6. **Fades.** Prefix switches change no pixel, so they must not fade, even when the governor lifts
   the threshold past `MEASURED_FADE_FROM` (a second draw for nothing). The draw-range fade at the
   hand-over to the far card must still work on a thinned crown.
7. **Every build that draws the mesh thins the same way:** the colour templates (lit, standard maps,
   unlit, unlit map, subsurface, the moment and weighted transparent builds), the WebGPU depth
   prepass and the shadow casters in `shadow_depth.wgsl` (a separate file from `lit.wgsl`), the
   custom material's CASTER build, the motion build, the pick build and the debug views. The prepass
   and the colour pass must compute the same position bit for bit (`@invariant`), or the
   equal-depth test drops leaves.
8. **Custom materials.** Thinning must run for `materials.shader` materials with their own
   `vertexOffset`, with no shader copy by the author. The vertex record today is also the geomorph
   record and shares location 8 with morph data; the design must say what a custom material that
   reads `input.vertexRecord` sees on a card mesh.
9. **Limits.** A new permutation bit (rule 27), vertex attributes and inter-stage variables within
   WebGPU's default and compatibility limits (rule 6), and the shader manifest's size (size check).
10. **Bounds.** Cull spheres grow by the kept cards' reach. The level pick and the keep share read the
    same sphere (`nearest = |c| - r`), so growing it moves every switch of that mesh; the design must
    say which radius each reads.
11. **Cached shadow cascades.** Far cascades redraw only every few frames, or not at all with still
    casters (`shadows.rs`, update schedule). A camera-driven keep share changes a still caster's
    shape, so either the cascade redraws past a step in the keep share, or the design shows the
    staleness cannot be seen.
12. **Meshes made in code.** The docs promise that a mesh made in code keeps its vertex and triangle
    order, so raycasts and `updateVertices` see the mesh as it was made (`docs/concepts/lod.md`).
    Sorting vertices or triangles by rank breaks that for `levels: { cards: true }` unless the
    design keeps the order (prefix index lists of their own) or changes the promise.
13. **Card finding.** Cards must be found on welded positions, or a folded card whose halves do not
    share vertices splits into two cards that shrink to two middles. The planner refuses a whole list
    when one piece is not a card shape; Creek's garden tufts may hold other shapes. A file of
    separate cut-out quads that are not leaves (fences, grates, signs, building panels) must not
    thin: the design must say how the asset tool tells leaves from those.
14. **Ranking speed.** The prototype's farthest-point order is quadratic (50 ms for 1,743 cards).
    The replacement must keep "every leading share spreads evenly" and be fast on the largest crown.
15. **Rule 15.** Meshes with a vertex record take no planned levels today. A card mesh carries a card
    record and prefix levels; the rule's text, the planner's refusal and the docs must agree.
16. **Orthographic cameras and probe views.** The keep share needs a defined value where the error
    distance is 1 (orthographic), and for views with their own cameras.
17. **Far-card bake.** The bake runs on the CPU from mesh arrays (`packages/impostors/src/bake.ts`),
    so thinning cannot thin it, but a reordered file must still bake the full crown.
18. **Cost and size.** Four floats per vertex is 16 bytes; check the file and GPU memory growth, the
    download size, load time and the first frame (rule 43).

## Findings

### Builder's answers, uncommitted on 12d093253 (`$S/wt-builder-9.patch`), read during the GPU hold

- F14 fix by reading: `cpu_culled/cull.rs` ~802 `rows_look_up` now uses
  `links.iter().any(LevelLink::picks)`, and `picks()` = `has_next() || card.on()`, so a card
  bucket without levels reads its rows. Dropping the `level_buckets` test loses nothing in
  practice: a fade link (`levels.rs` `links_of` ~545) comes from a distance band (caught by the
  range checks) or a level hand-over (whose finer level has a next, so picks). New renderer test
  `a_card_mesh_without_levels_draws_its_copy_on_the_webgl2_path` (one object, card record, card
  size 0.1, floor 1/16, checks one copy draws). To run when the GPU is free: the test, and my
  browser repro (lone crown, batch, 8-card crown on WebGL2).
- Objection 5 (staged file draws a sparse crown): closed by reading. `LevelLink::card_share`
  (core `culling.rs` 896) and `cull.wgsl` `keep_share` 485-487 both cap the share at the drawn
  card level's `(size / value)^2`; in since 8da76cdeb.
- Objection 1 (governor pop): accepted by reasoning. The governor's detail steps stay out of the
  card factor; a render-scale step of 5% lowers every thinned plant's share by about 10% at once,
  like moving each plant about 5% farther (about 7.5 m at 150 m), where the measured step against
  the full leaves is 1 to 3 points of mass per 5 m. Other levels move the same way with the render
  scale. Not measured as a whole-scene step; I have no numbers that show it.
- `setMeshCards` now reads its two fractions from the call values (core-call rule).
- Not answered yet: the wind triangle claim and the Island drive differences (asked again).
- Builder's answers: (1) its "Plants in wind within 0.2% of main's" (76.1k main, 76.2k new)
  was taken WITH the one-mesh trees, on its working-tree server, default view. My demo-page
  medians over 180 frames show fewer than main (-1.7% WebGPU, -0.5% WebGL2). (2) The Island drive
  differences are not yet shown to be thinning alone: main also differs in the plant files and the
  leaves' level reach. It will measure thinning on, off, and a repeat, and fix D-466's sentence.
- Item 10, first look (uncommitted at 22:19, `$S/wt-builder-11.patch`): the six asset-card-level
  references are redrawn and `tests/image/local-references.json` says why (growth point moved;
  CI's own drawing replaces it if it differs). Old against new (`$S/refs/pngdiff.ts`, 640 x 360):
  real GPU WebGPU 2.13%, real GPU WebGL2 2.12%, SwiftShader WebGPU 2.13% of pixels moved by more
  than 8 levels, all within the tree's box (272,123 to 369,203). The builder's 1.34% to 1.39% is
  by another measure. Looked at both: the old crown has a few large dark squares sticking out of
  it; the new one is round, with smaller cards spread evenly. Better. Recheck when committed.
- F14 FIXED, CONFIRMED (`$S/review-wt10-*.log`, my copy on the builder's state): after
  `updateVertices`, WebGL2 lone crown 60 m 2,321 -> 2,603, 15 m 35,512 -> 35,512; batch of 40
  19,149 -> 22,697; 8-card crown 782 / 782 (all 0 before the fix). WebGPU 2,339 -> 2,602, 35,398,
  19,155 -> 22,758, 789 / 789. Same as the crowns without cards.
- Renderer level tests: 38 pass, 0 fail (`$S/review-wt10-cargo-levels.log`). With the old
  `level_buckets` line put back, the new test FAILS at levels.rs:354 (the copy is not drawn)
  (`$S/review-wt10-cargo-levels-unfixed.log`); fix restored after.

### Commit 12d093253 (straight-out growth point), read during the GPU hold

- `cards.js` in the commit is byte-for-byte my CPU-tested copy (`$S/pullcheck/cards-new.js`).
  Test name fixed ("by a share of its card reach"); the test checks the point lies on the line.
- D-466 now holds a trial table on the real Island plants (largest mass drift from 100 to 300 m):
  ellipsoid 0.5 olive -13.9%; straight out 0.5 oleander -13.1%; 0.3 cypress +9.8%; 0.4 worst
  +7.6% (cypress). Engine sweep at 0.4: worst mass drift +7.6% (cypress), worst cover drift +9.5%
  (cypress, 290 m), steps within the full leaves' own noise. F15 CLOSED: rule accepted.
- F17 (possible blocker, sent to the builder and the lead): no branch commit changes
  `tools/samples/manifest.json` or `lock.json` (last change #562; pin
  `83a7462cfe70b56b981f29d5cb2164785612b89c`). The working tree once held new sizes for Creek
  trees, pines, garden, maples and the Island shrubs and trees (`$S/wt-builder-8.patch`), since
  dropped. So other machines and CI build the old plant sources, not the full-leaf ones the
  measurements used; D-466's status says those builds are done. Pinning needs a push to
  the sample-assets repository and a re-pin (`.dev/sample-content.md` step 5).
  - Lead: known and planned as the lead's final step after both branches merge (one
    sample-assets change, its check, then the pin), owner approved. Not a blocker now; a missing
    pin at the end is. To check at the final verdict.
  - Until then I review against the builder's 0.4 builds (`$S/leaf-builds3`), served as the
    builder does: `NULL3D_SAMPLES_DIR=$S/leaf-samples` (mirror of the pin with the six files
    swapped in) and the list change `$S/manifest-stage3.patch` (from my 20:45 snapshot) applied
    in my copy. All six files match that list by size and SHA-256. The builder's own
    `$S/leaf-stage-manifest.json` is from an older build and does NOT match them.
  - The mirror holds `$S/leaf-builds3`: Creek files byte-for-byte; Island trees and shrubs have
    the same BIN chunk and the same parsed JSON, the JSON chunk padded with blank space (trees
    51,704 -> 52,692 bytes) to the listed size. Built 20:39-20:40, before commit 12d093253
    (21:04), from the working tree whose planner at 20:45 equals the commit. Anchor check on this
    build skipped on the lead's word: the final build gets it instead.
  - The files change again (per-plant grow values, Blender 5.3.1 maple rebuild). The final review
    runs on that last build, with a matching list from the builder.
- Open questions sent: the record's "Plants in wind ... triangles within 0.2% of main's" — with or
  without the uncommitted one-mesh wind trees (F16)? The Island drive differs from main in 24.1% /
  20.1% of pixels by more than 8 levels: shown to come from the far cards, not the thinning?

### Uncommitted work on d0fc11853 (`$S/wt-builder-8.patch`, 10 files plus the new leaf-thinning spec)

- F15 (to measure, sent): the growth point now lies on the line from the crown's middle through the
  card's middle, with a pull of 0.4 (`cards.js` CARD_PULL, `planCards`). Before, it followed the
  crown box's proportions with a pull of 0.5. On a tall, thin crown (cypress), a card high on the
  side now moves mostly downward, so its sideways growth is not pulled in, and the outline can
  bulge. D-466 says "the measurements below set that pull" but holds no such measurement. Asked
  for the cypress from the side and from above, both rules, with the new crown-darkness sweep.
  - MEASURED on the CPU (`$S/pullcheck/check.ts`, test crowns, both planners, the shader's
    placement, side and top views rasterized at one screen pixel per cell at each share; "spill" =
    covered cells past the full crown's outline grown by one cell, "bare" = full-crown cells left
    uncovered; at the floor share):
    - cypress shape (1,743 cards, 3.8 x 14.1 x 3.8 m, floor 0.163): side spill 2.4% old / 6.4%
      new, bare 2.9% / 1.6%; top spill 5.9% / 18.1% (`$S/pullcheck/cypress.txt`).
    - round crown (6 x 5 x 6 m, floor 0.063): side spill 1.6% / 3.5%, bare 10.1% / 5.5%
      (`$S/pullcheck/round.txt`).
    - flat crown (8 x 3 x 8 m): side spill 1.1% / 2.4%, bare 19.6% / 3.9%, cover -15.5% / +8.1%
      (`$S/pullcheck/flat.txt`).
  - So the new rule closes most gaps on round and flat crowns and costs some spill. On the cypress
    the side spill is about one pixel on a crown about 21 pixels wide at the floor, within the
    "few pixels" outline goal. The spill seen from above is larger. To confirm on the real cypress
    with the builder's sweep; not blocking on these numbers. CLOSED by 12d093253's trials.
- F16 (major if measured, sent): wind scene trees are now one leaf-card mesh each
  (`crownArrays`, `levels: { cards: true }`), so bark stays at full detail at every distance and
  far trees keep at least the floor share of cards. Card planner on the builder's arrays
  (`$S/windcount/count2.ts`): bark 228 / 168 / 48 / 168 triangles (oak, birch, fir, bush), cards
  340 / 420 / 420 / 120, floor 0.176 / 0.254 / 0.308 / 0.316. A far tree at the floor: 348 / 382
  / 307 / 244 triangles; the old coarsest level drew 128 / 136 / 112 / 60. The hill ring has 260
  oaks and 900 firs (80 to 340 m): about 134,000 -> 366,000 triangles before shadows, if they all
  sit at the coarsest step. Scene totals not measured yet: two tries of the demo frame page were
  stopped a few seconds in (exit 144: the lead's GPU-hold guard).
  - Lead requirement: the hill ring draws no more triangles than main at any distance.
  - Main (`$S/preview-before`, 2231feda1), demo frame page, `demo=vegetation-wind`, 3 s,
    `governor=off`, triangles per frame over 180 frames (`$S/review-wind-main-*.log`): WebGPU
    (High) median 6,824,812, range 6,809,102 to 6,868,012; WebGL2 (Medium) median 12,158,076,
    range 12,142,366 to 12,158,094.
  - After: my copy on 12d093253 plus `$S/wt-builder-10.patch` (same as patch 9) plus
    `$S/manifest-stage3.patch`, built (`$S/review-wt10-build.log`, passes): WebGPU (High) median
    6,710,764 (-114,048, -1.7%), WebGL2 (Medium) 12,101,792 (-56,284, -0.5%)
    (`$S/review-wind-after-*.log`). Fewer than main.
  - By distance (`$S/probe-files/review-wind*.ts`: 25 copies of one kind on an arc at each
    distance, scale 16, High preset, render scale 1, governor off, triangles per tree,
    `$S/review-windprobe-*.log`), 20/40/60/80/120/160/200/260/340 m:
    - main oak 908 at every distance, both paths; new oak 908 to 80 m, then WebGPU 640/487/466/
      466/466, WebGL2 602/476/466/466/466.
    - main fir 888 at every distance; new fir 888 to 80 m, then WebGPU 689/502/468/468/468,
      WebGL2 661/484/468/468/468.
  - So my estimate was wrong: main's hand-set levels never switch in for these trees at these
    distances (the full tree at 340 m), so main draws the most. F16 CLOSED: the new trees draw no
    more than main at any distance measured, and fewer from 120 m. The coarsest card level keeps
    466 / 468 triangles (share 0.35 with the bark), not the 348 / 307 floor estimate, since card
    levels come in fixed shares.
- Minor (sent): the card test page holds a debug crop helper and an undocumented `cropm` query
  (REMOVED in the working tree since); the planner test's name still says "half its card reach"
  (still open).
- Island trees: the leaves drop their hand-set level stretch and fade settings and thin from the
  file's cards; the wood keeps its levels. The leaf-thinning spec is new and not yet read.

### Custom materials on a card crown, baseline before the card-twins change (820479b91 build)

- MEASURED, green pixels (G > 40), test crown of 600 cards, `materials.shader` with a vertex
  offset along the normal, ambient light only (`$S/review-base-*.log`). "Moved" is after
  `updateVertices`. Columns: 20 m, 80 m, 160 m; planned / moved.
  - custom cut-out, cards: WebGPU 20,073/20,073, 1,239/1,548, 358/445; WebGL2 20,102/0,
    1,235/0, 355/0.
  - custom opaque, cards: the same numbers as cut-out on both paths, so an opaque custom material
    thins today.
  - standard, cards: WebGPU 20,034/20,034, 1,227/1,548, 358/444; WebGL2 20,038/0, 1,223/0, 354/0.
  - custom cut-out, no cards: WebGPU 20,073/20,073, 1,458/1,548, 431/445; WebGL2 20,102/20,102,
    1,447/1,525, 430/452.
- So today a custom material on a card mesh thins like the standard one (-15% at 80 m, -17% at
  160 m against no cards, as in F12), and on WebGL2 it vanishes after `updateVertices` (F14).
- After the change: custom cut-out with cards must still thin and must not vanish; custom opaque
  with cards should draw whole (the no-cards numbers) on both paths.
- Test setup note: `materials.shader` on the test crown drew nothing at all, with or without
  cards, until I gave the crown texture coordinates (`uvs=1`). The engine gives no warning.

### Older fault, outside this change: a custom material skips a mesh without texture coordinates in silence

- By reading, the same on main (`$S/preview-before`, 2231feda1) and on the branch:
  `CustomShading::standard` (`crates/null3d-render/src/materials.rs` ~139) sets the needed
  attributes to `vertex::UV0` for every custom material built on the standard template. The draw
  key (`frame.rs` 4479 on the branch, 4453 on main) is `((format & needs) == needs).then_some(..)`,
  so a mesh without texture coordinates gets no key and no draw. No warning names this: the only
  missing-texture-coordinate warning in `packages/engine/src/errors/warnings.ts` is for light maps.
- Repro: `geometry.fromArrays({ positions, normals, indices })` with no `uvs`, drawn with
  `materials.shader({ wgsl })` whose WGSL has a `vertexOffset` and a `surface` that returns
  `defaultSurface(input)`, ambient light only. It draws nothing on WebGPU and WebGL2, with no
  console line. With `uvs` added it draws (20,073 / 20,102 green pixels at 20 m). The same mesh
  with `materials.standard` draws.
- Browser check on main, CONFIRMED (`$S/preview-before` at 2231feda1, port 7391,
  `$S/review-main-*.log`), crown of 600 cards without cards in the mesh, 20 m, green pixels:
  custom opaque without texture coordinates 0 (WebGPU) / 0 (WebGL2); custom cut-out without
  them 0 / 0; custom opaque with them 20,073 / 20,102; standard without them 20,034 / 20,038.
  Console on main: one "Failed to load resource: 404" line that no page request accounts for
  (likely the browser's page icon), nothing about the mesh or the material. Same numbers as the
  branch, so an older fault outside this change. The lead reports it to the owner.

### Commit 820479b91 and the cost of whole casters in lamp tiles

- 820479b91 = the fix I tested as `$S/wt-builder-7.patch` (formatting and a geometry.md line
  differ). It does not hold the F14 fix. F13 fixed, F5 fixed on WebGPU only, F14 open.
- Cost, MEASURED (triangles per frame, `debug.frameStats().triangles`, 60 frames, WebGL2 exact;
  WebGPU the same differences with averaging): grove of 25 crowns (`leafCrown(3000, ...)`, 12,000
  triangles each) in a 5 x 5 grid 10 m apart, spot lamp at [0, 30, 0] moving 0.5 m every frame so
  its tile redraws each frame, camera at [0, 40, d] (`$S/review-grove-*.log`):
  - cards, lamp shadows off: 150 m 75,031; 40 m 344,431.
  - cards, lamp shadows on: 150 m 375,031; 40 m 644,431. Tile = 300,000 (every card, base level).
  - same crowns without cards: off 300,031, on 450,031. Tile = 150,000: the light's own rule picks
    the mesh's coarser automatic level, which card meshes never get in a tile (card factor 0).
  - So per tile redraw: 300,000 against about 75,000 with the camera's share at 150 m (4x) and
    150,000 for the same crowns without cards (2x). Paid only when the lamp or a caster moves.
  - Option: thin tile casters by the light's own view (card factor from the tile's texels, as its
    level rule already does). It does not follow the camera, so it cannot go stale, and card
    levels would switch in tiles too. GPU time not measured: needs the lead's window.

### Fix of F5, F13 and F2 (uncommitted on 3c011d5a0, `$S/wt-builder-7.patch`, 17 files)

- F5 by reading: `links_of` gives a CARDS bucket `Card::WHOLE` (size 1, floor 1) where the mesh has
  no measured card, so both paths write a share of 1; the key bit still comes from the format.
- F13 by reading: `shadow_rule` gives tiles `.without_cards()` (card factor 0, so share 1 and no card
  level); cascades keep the camera's share. Both paths call `shadow_rule` (cpu_culled 3288,
  gpu_driven 1585, 1696, 3326). Renderer test on both builders checks the factor is 0.
- F2 by reading: `Geometry.fromArrays` with `levels: { cards: true }` calls `shaders.need('cards')`;
  the runner passes its preloads.
- Build passes (`$S/review-wt7-build.log`).
- Rust tests on this tree (= 820479b91 in code): core, render and gpu 1,801 pass, 0 fail, 19
  ignored, 89 programs (`$S/review-wt7-cargo.log`); shader material tests 53 pass, 0 fail
  (`$S/review-wt7-cargo-material.log`).
- Bun unit tests on this tree (asset tool folder, card planner, level task, runtime levels, glTF
  parse, load and cache, presets, sketch quality, Blender sample build; 42 files): 879 pass, 0 fail
  (`$S/review-wt7-bun2.log`). A first run without `--conditions=null3d-source` (which
  `tests/unit.ts` passes) could not load `@null3d/impostors/atlas-file` in `impostor.test.ts`:
  my setup mistake, not a bug (`$S/review-wt7-bun.log`, 867 pass, 1 fail + 1 error for that file).
- The material tests pass because they now expect 432 and 489 builds;
  the lead does NOT accept those counts. Pending: card builds only for cut-out materials that draw
  card meshes, so a custom material without cards is back to main's 240 (273 with a vertex offset),
  and a custom material that draws a card mesh still thins (browser check on both paths).
- F13 FIXED, CONFIRMED IN BROWSER: spot walk 150 -> 15 m, lit ground walk = fresh exactly (WebGPU
  36,652, WebGL2 35,974), same as without cards; picture `$S/shots/spotwalk-cards-webgl2-150-1.png`
  shows the full crown. Sun walk still = fresh (140,297 / 140,295).
- F5 FIXED ON WEBGPU ONLY: 60 m 2,327 -> 2,602, 15 m 35,398 -> 35,398; batch 18,880 -> 22,758.
- F14 NEW, CONFIRMED (blocking, WebGL2): a CARDS bucket with a card but no lower level draws
  nothing when no other bucket in the scene has a level, a fade or a distance range. 60 m 2,296 ->
  0, 15 m 35,736 -> 0, batch 18,857 -> 0, 8-card crown 0 / 0 (it drew 782 before the fix: a
  regression). Cause: `cpu_culled/cull.rs` ~801 `rows_look_up` needs `layout.level_buckets`, which
  `layout.rs` ~1044 fills from next/fade links only; the plain path writes single words while the
  layout says pairs (`layout.rs:873`), so `opaque.rs:295` halves the count to 0 instances. Proof:
  one out-of-view plain crown with levels (`extra=1`) makes WebGL2 right: 2,296 -> 2,603, 35,512 ->
  35,512, 8-card 782 / 782 (`$S/review-wt7-extra-*.log`). Sent with a fix (rows look up when any
  link picks) and a test.

### Commits a9524480a, 8da76cdeb, 3c225d379, 3c011d5a0 (pushed)

- Same code as the fourth read (`$S/wt-builder-6.patch`), plus `crates/null3d-shaders/tests/material.rs`
  updated to accept 432 builds per custom material (main 240) and `.dev/sample-content.md`. The
  Island and plants-in-wind example changes stay uncommitted. F5 and F13 stand in the pushed branch.
- Size against main's build (`$S/preview-before/target/size-report.json`, 2231feda1): only
  `js/job-worker-levels.js` +20.1% and `js/task-worker-levels.js` +19.2% pass the 2% rule, both in
  8da76cdeb's Size-Growth. `js/page-gltf.js` +1.40% (+219 B) and `js/sketch-worker-gltf.js` +1.48%
  (+228 B), 80-93 B under the limit. 119 combination tables grew; `size-check.ts` exempts them.
- Rust tests on the fourth-read tree (`$S/review-wt5-cargo-all.log`, stopped after 99 programs, the
  last shader programs not run): 2,051 pass, 3 fail. The 3 are the custom-material tests with the
  old counts, which 3c225d379/8da76cdeb's `tests/material.rs` update. The repository build test
  passed, so the build count matches `BUILD_BUDGET` (68,030 / 27,465).
- Missing on the branch: the `asset-card-level` references (6 PNGs; the tree file changed in
  3c225d379), the docs shot from `asset-card-tree.glb` (shots.json source changed, no redraw, no
  Screenshots-Checked), and the GPU-Checked trailer.

### Fourth read (112 files, patch `$S/wt-builder-5.patch`, built in my copy)

Most severe first.

- F5 STILL OPEN, CONFIRMED IN BROWSER (blocking). Same probe, same numbers: 60 m WebGPU 2,327 -> 0,
  WebGL2 2,296 -> 0; 15 m 35,398 -> 0 and 35,512 -> 0. Control without cards unchanged
  (`$S/review-cards-probe-wt5.log`, `$S/review-cards-probe-wt5-plain.log`). `cards_of`
  (frame.rs:5034) still sets CARDS from the vertex format; `cull.wgsl` writes the share only where
  the bucket's card size is above 0 (lines 762, 838), so the copy reads 0. The mesh doc in
  `resources.ts` says such a mesh "draws every card whole" after a positions update; it does not.
  Sent to the builder with the fix (CARDS key bit only where a card is registered) and a test.
- F13 = objection 4, CONFIRMED IN BROWSER (blocking): spot-light shadow tiles keep the card share
  of the camera's position at their last draw. Probe `spot=1`: 600-card crown, cast and receive on,
  grey ground box at y = -5.1, spot at [5, 14, 2] aimed at [0, -5, 0], ambient 0.05, camera
  [0, 10, d] looking at [0, -5, 0]. Walk: d = 150, plan + 60 frames, jump to d = 15, 60 frames +
  500 ms, capture. Fresh: d = 15. Lit ground pixels (R > 60): WebGPU walk 34,850 / fresh 36,652;
  WebGL2 34,214 / 35,974. Without cards: walk = fresh exactly (36,652, 35,974). Pictures:
  `$S/shots/walk-cards-webgpu-150-1.png` (about 30 huge squares at 15 m) against
  `$S/shots/fresh-cards-webgpu-15-0.png` (full crown). Cause: `shadow_tiles.rs` marks tiles only
  for light, caster, pose, vertex or structure changes; a camera move marks none. Logs
  `$S/review-spot-*.log`. Sent with two fix options (mark on a share step past ~5%, or share 1 in
  spot and point tiles).
- Sun cascades CHECKED, no fault: same walk with a directional light (4 cascades, 300 m), lit
  pixels walk = fresh exactly with cards (140,297 WebGPU, 140,295 WebGL2), 60 frames after the
  jump (`$S/review-sun-*.log`, `$S/shots/sunwalk-cards-webgpu-150-1.png`).
- F5 sub-case CORRECTED, NOT REPRODUCED: an 8-card crown with `cards: true` (the plan returns
  `none()`) draws 789 / 782 green pixels on WebGPU / WebGL2, the same as without cards, before and
  after the move (`$S/review-cards-probe-wt5-few*.log`). The unplanned record has anchor = position,
  so `card_place` returns the position. It still runs `smoothstep(0, 0, 0)`, undefined by WGSL and
  GLSL; harmless on this Mac, a risk on other GPUs. The F5 fix covers it.
- F12 WARNING, MEASURED ON A TEST CROWN (not yet on real plants): cover falls 20-30% once thinning
  starts. Single `leafCrown(600, [4,3,4], 0.5)`, solid quads, 480 x 360, green pixels with cards
  against the same crown full (`$S/review-cards-sweep-{cards,plain}.log`). WebGPU: 20 m +0.0%,
  40 m +0.3%, 80 m -20.7%, 120 m -21.1%, 160 m -19.4%, 200 m -25.4%, 300 m -29.6%. WebGL2: 0.0,
  -0.2, -19.9, -21.0, -23.4, -25.7, -23.9%. Pictures `$S/shots/crop-one-*-webgpu-80-*.png`: about
  25 large cards with gaps, outline a little smaller. Drawn area matches the formula; the union is
  what drops. The prototype's real trees drifted 2-4% (alpha cut-outs through the wind material).
  Asked the builder for a solid-card case beside the real plants, and the mass table per plant.
- Instance batches (CONFIRMED working, with F5): 40 copies, 5 x 8 grid 30 m apart, thin per copy on
  both paths (`$S/shots/inst-*.png`); 18,880 green pixels against 22,758 full (-17%); WebGL2 within
  0.2% of WebGPU. The batch also goes to 0 after `updateVertices('positions')`.
- F11 MEASURED (download size, builder's builds of 16:37-16:44 in `$S/leaf-builds/`, against the
  pinned samples 83a7462c that main uses): Island trees 1,506,068 -> 1,545,224 B (+2.6%), shrubs
  226,160 -> 211,496 (-6.5%); Creek trees 4,298,484 -> 4,374,364 (+1.8%), pines 3,255,288 ->
  3,000,420 (-7.8%), maples 2,118,900 -> 2,199,012 (+3.8%), garden 1,211,140 -> 1,078,128
  (-11.0%). Net about -207 KB. Every leaf or tuft mesh has `_CARD` and `NULL3D_cards`; wood and
  bodies do not (`$S/review-leaf-summary.log`). Rebuild needed if the asset tool changed after.
- `cardThinning: 0` (by reading): share 1, card levels never switch in (`switch_distance` and
  `cull.wgsl` return infinity / 1e38).
- F2 DOWNGRADED to a first-frame delay (by reading and by the probe): only `gltf.ts:507` calls
  `shaders.need('cards')` early. For a mesh made in code, the drawing thread fetches the card file
  once the first frame names its pipeline (`shader-preloads.ts` says so), so the crown draws late,
  not never; my probe crown draws after its plan. The file is about 37 KB Brotli (99-106 KB gzip)
  on WebGL2 and 10-11 KB Brotli on WebGPU (`js/shaders-cards-*.js`), plus combined files for
  custom materials. Still asked for the early call from `fromArrays` with `levels: { cards: true }`.
- F10 FIXED (build passes, `$S/review-wt5-build.log`): WebGL2 pipelined start 463,432 B gzip, 4,536 B
  under budget; low latency 10,220 B left; main thread 8,743 B left; glTF worker 91 B left.
- F8 / F9: `BUILD_BUDGET` raised to GLSL 68,030 and WGSL 27,465, with the reason in the
  implementation notes (+4,874 GLSL, +3,239 WGSL builds, loaded on first use). The three
  custom-material tests in `material.rs` are not updated in the diff; rerun pending.
- Docs: `docs/concepts/lod.md` gains a "Leaf cards" section that matches the code (share formula,
  floor, band, switch at 0.7 s / 1.03 squared, shadows use the camera's share, governor left out).
  The example's API names exist (`createInstances(mesh, count, { material })`, `quality.set`).
- Island: the leaves now take every file level (the `LEVELS_DRAWN` cut and `LEVEL_REACH` stretch
  now apply to the wood only). The plant files come from `tools/samples/blender/island.py` and
  `creek.py`, which changed; the pictures need those samples built.

### State of the design objections in the working tree (read on 2026-12-11)

- 1, governor pop: OPEN. `LevelRule::with_cards` (core `levels.rs`) sets the card factor to
  `factor / pixels`; that factor holds `lodThreshold x detailFactor` (`runner.ts` setLevelQuality,
  1, 2 or 4) and the render-scaled height (`frame.rs` level_view_of, `level_scale`). k goes as the
  factor squared. Its comment states the intent. Asked for an eased factor per view.
- 2, vertex slot: CLOSED. The record sits at location 8, which only morph targets and a custom
  material's record (CUSTOM_TARGET) read; CARDS never builds with MORPH. Largest build: 14 of 16.
- 3, WebGL2 pair word: CLOSED. `card_word` packs a signed 16-bit fade and a 16-bit share.
- 4, spot and point tiles: OPEN. No change in `shadow_tiles.rs`.
- 5, staged files: OPEN. No clamp of k to the drawn level's share, in Rust or WGSL. Worse than a
  load gap: `loadGltf`'s `maxLevels` (`gltf.ts`, startStages) stops a node's downloads for good, so
  a page with `maxLevels: 2` would draw the 50% prefix near the camera, ungrown, forever.
- 9, fallback in every view: CLOSED. `Levels::eligible` refuses card levels without CARDS, and the
  caster, prepass, motion, pick, outline and tone keys carry the bit.

### Third read (86 files, patch `$S/wt-builder-3.patch`, asset tool, loader, code meshes)

Most severe first.

- F5 CONFIRMED IN BROWSER (blocking): a card crown made in code vanishes after
  `updateVertices('positions', ...)`, on both paths. Probe in my copy
  (`tests/pages/review-cards.{html,ts}`, `sketches/review-cards-sketch.ts`, driver
  `$S/review-cards-run.ts`, server port 7390, logs `$S/review-cards-probe-*.log`): 600-card
  `leafCrown`, `levels: { cards: true }`, count green pixels 60 frames after the plan, then after
  writing the same positions back. 60 m: WebGPU 2,327 -> 0, WebGL2 2,296 -> 0. 15 m: 35,398 -> 0
  and 35,512 -> 0. Control without cards: 2,463 -> 2,602 and 2,457 -> 2,603. Cause:
  `setLeafCards(undefined)` drops the card, the key keeps CARDS (`cards_of`), the copy carries k =
  0. The same state holds between `fromArrays` and the plan, and for good when the plan finds no
  cards (`levels-task.ts`: fewer than 16 cards, under half the triangles, or a flat mesh return
  `none()`), where the unplanned record meets `smoothstep(0, 0, 0)` (undefined) and WebGL2 batches
  read their words in the wrong places. By reading.
- F2 update: files call `shaders.need('cards')` while parsing (`gltf.ts`); code meshes never do,
  so a crown made in code draws nothing until the CARDS file arrives. Asked for the call; then
  measure the first frame.
- F8 and F9 (CONFIRMED by test): engine crates 2,071 pass, 4 fail
  (`$S/review-wt3-cargo-all.log`, `$S/review-wt3-material-fails.log`): the build count (GLSL
  68,030 / 66,996, WGSL 27,465 / 25,906) and three custom-material tests whose lists are out of
  date. They show each custom material compiling 432 variants against 240 (vertex offset: 489
  against 273); all 192 added carry CARDS, 96 of them without ALPHA_MASK. The material program ran
  353 s. D-466 now drops "only with ALPHA_MASK" and states +10% repository builds.
- F10 (CONFIRMED by build): the WebGL2 pipelined start is 468,053 B gzip against the 457 KB
  budget; the glTF worker has 82 B left (`$S/review-wt3-build.log`). The builder is moving the
  card shader index to first use.
- F11 (by reading, size): file card levels now carry index lists of their own; the base keeps its
  order. D-466's old "levels add no bytes" is gone; the card list's indices grow by the sum of the
  shares (up to about 2.2 times on seven levels). Measure the Island's leaf files against main.
- Asset tool: `CARD_COVER` is 1.25 (the builder had said 3); a double-layer fence of separate quads
  would pass. `--no-cards` exists, the report names thinned and skipped meshes, card meshes stay out
  of stages and cluster trees. Double-sided cards (two quads on the same corners) weld into one
  piece that is no card, so such crowns draw whole.
- F6 fixed: the runner passes cardThinning times lodThreshold.
- Unit tests (asset tool, levels, loader, presets, Blender build): 847 pass; one module error is
  my copy's missing built impostors package (`$S/review-wt3-bun.log`). The ranking speed test
  passed this time under load.
- D-466 status now reads "accepted".

### Second read of the working tree (43 files, patch `$S/wt-builder-2.patch`)

Tests on my copy: core levels 40 of 40, renderer levels 37 of 37, vertex formats 5 of 5, GPU crate 52
of 52 (`$S/review-wt2-*.log`). My probe now shows each bucket with its own words
(`$S/review-cards-probe2.log`).

Closed, checked in code: 1 (with_cards(height, pixels), no governed threshold), 5 (card_share
clamp per written bucket, Rust and WGSL), 6 (distances.level is the nearest point), F1, F3
(`cards_of` refuses a custom material that reads the record), bounds (`grow_for_cards`,
`setMeshCards` grows objects and batches).

Open:
- 4 spot and point tiles: builder pictures it first; asked for camera 150 m then 15 m.
- Render-scale steps still move k by the square of the height (brief asks for render scale); the
  builder measures a governor step.
- F5 (new, major, by reading): CARDS in a key comes from the vertex format alone, the link's card
  from `levels.card(base)`. A format with records and no registered card draws with k = 0 on
  WebGPU (joint word 0; `smoothstep(0, 0, rank)` undefined) and misreads singles as pairs on
  WebGL2. Asked: the CARDS bit only where the mesh or its base has a card; test both paths.
- F6 (new, minor): `runner.ts` passes cardThinning alone; the core and preset docs say it is times
  lodThreshold. Low does not thin nearer.
- F7 (edge): the clamp does not reach fade buckets (their links have no card switch).
- F8 (CONFIRMED by test): the shader build count passes its recorded figure. Full run of core,
  renderer and shaders: 1,948 pass, 1 fails (`$S/review-wt2-cargo-all.log`):
  `the_manifests_builds_stay_within_the_recorded_figure`, GLSL 68,030 against 66,996 (+1.5%),
  WGSL 27,465 against 25,906 (+6.0%). The repository build with every portability rule passes.
  Cargo stopped there; later shader test programs did not run. D-466's "only with ALPHA_MASK"
  is not enforced, so opaque CARDS builds exist in every mesh template and custom materials.

### F1. Pair words follow the base level, not the bucket written (major, CONFIRMED by test; FIXED, rechecked)

CPU culling decides one word count per row from the home bucket (`culling.rs`, `cards =
choice.thins(home)`, count pass and place pass), and `Picked::entries(home, codes, cards)` applies
it to every entry. The direct path decodes by the bucket written (`direct.rs`, write_bucket).

Reproduce: `crates/null3d-core/tests/review_cards.rs` in my copy (`cargo test -p null3d-core --test
review_cards -- --nocapture`, log `$S/review-cards-probe.log`). Base level at 3 m, level 1 at 10 m:
- base thins, level does not: the level's bucket gets `[1, 268435456]`, a pair, where its shader
  reads single entries. In a band, the level's plain fade bucket gets the packed word 268442009,
  which its shader reads as float bits (about 0, so the band draws wrong).
- base does not thin, level does: the level's bucket gets `[1]`, a single entry, where its CARDS
  shader reads pairs. In a band, its fade bucket gets the float bits of 0.2 (1045220560), which the
  CARDS shader decodes as fade -0.40 and share 0.24.
Reached by a set that mixes a card mesh with a level of another mesh or material, or a level whose
pair loses CARDS in `without_unbuilt_cards`. The Island's plants do not mix today. Fix: words per
entry, from the written bucket's link.

### F2. Trees may draw nothing until the CARDS shader file arrives (to measure)

`first_use.cards` (`shaders.toml`) says such a mesh draws nothing for a frame or two. On a slow link
longer, and on the Island every tree. Measure the first frame once the share is wired.

### F3. A custom material that reads the vertex record reads the card record (minor, by reading)

`lit.wgsl`: CUSTOM_TARGET and CARDS share location 8, and `vertex_input` passes the raw record
(unscaled for 16-bit records) as `input.vertexRecord`. The terrain material reads it. `cards_of`
(`frame.rs`) admits any custom material with row values.

### F4. Smaller, by reading

- The ranking module's speed test (`level-cards.test.ts`, 100,000 points under 1 s) failed at
  1.27 s while cargo built beside it (`$S/review-wt-cards-unit.log`); 10 of 11 pass. A wall-clock
  bound fails under load. Rerun alone to tell.

- Bounds are not grown yet; frustum culling and the hide rule still use the ungrown radius.
- An anchor lies outward by up to half a card's reach and can leave the positions' quantized box,
  so a 16-bit anchor clamps (asset-tool step, not written yet).
- `findCards` builds a text key per vertex; slow and large for a big mesh made in code.
- The levels debug view drops CARDS (debug views replace the bits), so it shows no card levels.
- The test that holds Rust and the culling shader equal compares with a Rust copy of the shader
  (`tests/levels.rs`, shader_pick), as the existing test does; the WGSL itself is not run.
