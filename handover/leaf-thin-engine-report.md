# Leaf thinning in the engine: running report

Branch: hiddentao/island-tree-lod-transitions. Worktree: /Users/ram/orca/workspaces/null3d/encantado.

## Built, no GPU needed

- Engine: keep share per copy per frame in the Rust level pass (CPU lists and WebGPU cull), from
  the median card's size on the screen; shadow views use the camera's share; level switch kind for
  card levels; bounds grow; no pieces for card meshes. Every mesh template and custom material
  thins by a vertex hook (CARDS permutation bit, first-use feature `cards`).
- Shader builds: 68,030 GLSL and 27,465 WGSL (main 63,156 and 24,226), so +4,874 and +3,239.
  BUILD_BUDGET raised and recorded in .dev/implementation-notes.md.
- Shared card planner (packages/engine/levels/cards.js): ranking, anchors, prefix levels, floor,
  median size. Used by the job workers and the asset tool.
- Code meshes: `levels: { cards: true }`. Loader: `_CARD` attribute and `NULL3D_cards` extras.
- Asset tool `--lod`: finds cut-out card lists that cover their box at least 1.25 times; writes
  record, prefix levels over base vertices, extras; `--no-cards`.
- Demos: Island trees.ts drops its leaf level reshaping; plants in wind uses `levels: { cards: true }`;
  Island and Creek sample scripts build no leaf levels in Blender (builds in scratchpad/leaf-builds).
- Docs: D-466, lod.md, geometry.md, cli/null3d.md, assets-pipeline.md, add-ons.md,
  quality-presets.md, surface-functions.md, README, api-quickref skill, error pages E1206 and E1221,
  D-137 and D-310 card sections.

## Commits pushed

- a9524480a perf(shaders): split the combination tables only where they outgrow their size
  (254 WebGL2 tables become 53; pipelined WebGL2 start 463,432 B gzip, 4,536 B under its limit).
- 8da76cdeb feat(engine): thin leaf cards by their size on the screen.
- 3c225d379 feat(cli): rank leaf cards into levels that the engine thins.
- 3c011d5a0 feat(samples): write the Island and Creek leaves full for the leaf-card step
  (pine needle mats are a node of their own; .dev/sample-content.md updated).

## Reviewer findings fixed after the push (working tree)

- F5: a mesh whose vertices hold card records but no measured cards (before its plan, after new
  positions, or when the plan finds none) drew nothing. Its buckets now carry a card that keeps
  every card whole, so both culling paths list a share of 1. Render unit test added.
- F13: spot and point light tiles kept the thinning of an old camera position. Tiles now draw every
  card whole with the base level; the sun's cascades keep the camera's share. Test on both builders.
- F2: a card mesh made in code asks for the card shader file at once. Unit test added.

## Measurement tools (ready, waiting for the GPU)

- The card comparison page takes `?sweep=near:far:step`, `?tilt=`, `?shadows=on`, `?preset=` and
  `?thinning=` (0 for full leaves), and reports each frame's crown mass, value and drawn triangles
  in one page load. Driver: scratchpad/leaf-sweep.ts; table: scratchpad/leaf-sweep-report.py.
- Sample folder with the new builds swapped in: scratchpad/leaf-samples (made by
  scratchpad/mirror2.ts), manifest copy scratchpad/leaf-stage-manifest.json.

## Tests so far

- Engine TS: runtime levels 28/28, glTF parse/load 171/171, cache 18/18 (cache layout raised to 2).
- CLI assets: all suites pass; optimize 23/23.
- Rust: core, render, gpu, shaders pass; clippy clean; shader generator 17/17.
- Examples (Island, plants in wind, shared): 362/362.

## Waiting for the GPU

Measurements (each plant alone every 5 m from 20 to 300 m, shadows, High), pictures, cost against
main on Island and Creek, card tree picture redraw (`asset-card-level`), docs shots whose sources
moved (impostor sheet of the card tree, Island, plants in wind), GPU check.

## Open points for the lead

- Pine pad bodies sit in the needle mesh and stay at every level; a helper is splitting them.
- Maple wood differs from the pinned build because of the Blender version (5.2.0).
- The Island preview option names an unimported `stage` (old bug).
- The Island demo change needs the new sample files pinned.

## GPU phase (started 2026-12-11 evening)

- Fault found and fixed (uncommitted yet): the planner moved each card's growth point along the
  crown box's shape, which flattened far crowns. Olive lost 8-14% of its mass against the full
  leaves at 220-300 m, holm oak 3-7%. Tested variants on the Island trees, 100-300 m (mass vs full
  leaves at 280 m): box-shape pull olive -12.6%, no pull +14.1%, straight-in pull (the prototype's
  rule) -7.7%; with the prototype's median reach -7.5%. The prototype's own olive with pull 0, 0.5
  and 1: +11%, -5%, -20% at 260 m, so the result is very sensitive to the pull, and 0.5 straight in
  matches the prototype. Planner now points the growth point straight out from the crown's middle.
  Test added (fails on the old code). D-466 record paragraph updated.
- New builds with that rule: scratchpad/leaf-builds2 (island, creek) and staged by samples folder in
  scratchpad/leaf-stage2. Island trees.glb 1,545,080 B, shrubs.glb 211,492 B; Creek trees
  4,374,420 B, pines 3,000,424 B, garden 1,078,080 B, maples 2,199,184 B (Blender 5.2.0).
- WebGL2 note: the page's mass sum carries a large sky baseline on WebGL2 (olive 280 m: 496
  against 133 on WebGPU), with the same covered pixels; the absolute leaf change matches WebGPU.
  The mass sum will skip sky pixels within the dither.

## Growth point settled, measurements (2026-12-11, 21:00)

- Pull tuned: straight out from the crown's middle at 0.4 of the card's reach (commit 12d093253,
  pushed). Trials (largest mass drift vs full leaves, 100-300 m every 20 m): middle +14..+17%;
  ellipsoid 0.5 olive -13.9%; straight 0.5 oleander -13.1%; straight 0.3 cypress +9.8%; straight
  0.4 worst +7.6% (cypress). Table in D-466 data section.
- Builds with 0.4: scratchpad/leaf-builds3 (unpadded, for publishing): Island trees.glb
  1,545,012 B, shrubs.glb 211,532 B; Creek trees 4,374,196, pines 3,000,396, garden 1,078,068,
  maples 2,199,148 B (Blender 5.2.0). Staged by samples folder in scratchpad/leaf-stage3 (Island
  files there are padded for the dev server only).
- Island sweep with 0.4 (leaf-sweep/island-pull04.jsonl, 20-300 m every 5 m, shadows, High,
  WebGPU): thinning's largest step against full leaves: pine 3.0 pts, olive 2.6, holm 1.1,
  cypress 0.9, oleander to 70 m 1.6; full leaves' own noise 2.6-3.5%. Luminance step against full
  1.8-2.7 (full's own 2.7-2.9). Worst drift: pine +7.5%, olive -6.0%, holm -2.2%, cypress +7.6%
  (cover +9.5%). Oleander past its far card strays (cover +12.6% at 300 m), never drawn there.
- Pictures: leaf-pics/sheet-island.png (single plants 100-280 m, full vs thinned);
  leaf-groves/island-{130,165}-{main,thin}.png (road drive; 24.1% / 20.1% pixels >8 levels,
  mean lum within 0.4); leaf-groves/creek-default-{main,thin}.png (8.9%, crop
  creek-maple-crop.png); leaf-groves/vegetation-wind-*.png (0.1%, triangles 76.1k vs 76.2k).
- GPU hold seen at 20:54 (scratchpad/gpu-hold). Two one-minute headless runs fell inside it
  before I saw it; they could not open a page. Browser work stopped.
- Browser test tests/image/leaf-thinning.spec.ts rewritten (olive, 30-300 m every 10 m, both
  WebGPU and WebGL2; drift within 10%, share step within the full leaves' own step). Not yet run.
- Waiting on the lead: frame-time runs (asked), GPU free, sample files pinned.

## Fixes during the second hold (21:05-21:40)

- Unit tests (before the guard stopped runs): 4 failures, all from this branch:
  1. shader library: vertex::mesh_record and vertex::card_place had no GPU case. Cases 127, 128
     added (test_library.wgsl, shader-library-cases.ts with a reference from the definition).
  2. core call rule: setMeshCards took fractions; now reads size and floor from the call values
     (wasm lib.rs, core.ts, resources.ts, runtime-levels.test.ts mock). 31/31 engine tests pass.
  3. asset tool card tree bytes: changed by the pull 0.4 commit; regenerate the fixture
     (packages/cli optimize.test.ts) and redraw asset-card-level references (GPU).
  4. Firefox plan over 10 min (10.57): no manifest change on this branch; check against main.
- F14 (reviewer, blocking): WebGL2 card mesh without levels drew nothing. Fixed in
  cpu_culled/cull.rs (rows look up when any link picks, as the direct path). New render test
  fails before, passes after. Core + render tests: 1,453 passed, 0 failed before the guard.
- Objection 5 (staged files) already closed in code (card_share cap on both paths). Objection 1
  (governor): detail steps excluded; render-scale step = 10% share change, answered.
- Custom material builds: lead's ruling (via reviewer notes) not received directly; asked the
  lead to confirm "card builds only where the WGSL names alpha" (gives 240 / 273 exactly).
- Guard script gpu-guard.sh (from the lead's session) kills this session's cargo test, bun test,
  browsers while gpu-hold stands (till ~21:39). No builds or tests until then.
- Pending after the hold: bun run build (Rust changed), cargo tests, unit tests, fixture
  regenerate, Firefox plan check, commit F14 + core-call + shader cases.
