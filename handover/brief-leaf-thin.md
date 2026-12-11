# Task A: leaf thinning in the engine and the asset tool

Read `$S/brief-common.md` first. Work in the main worktree
`/Users/ram/orca/workspaces/null3d/encantado`, branch `hiddentao/island-tree-lod-transitions`
(HEAD 6667a599d: main's base plus the far-card bake's `samples` option). Another builder works on
the far-card hand-over in its own worktree (`$S/far-card`, branch `hiddentao/island-far-card-match`)
and touches `packages/impostors` and `tools/samples/blender/impostor-cards.ts`; leave those to it.
Running report: `$S/leaf-thin-engine-report.md`.

## Finish line

1. Any leaf-card mesh, from a file or made in code, thins its own cards with distance as the
   prototype does: a fixed rank per card whose every leading share spreads evenly over the crown;
   a keep share from the object's size on screen; dropped cards shrink to their middles over a band;
   kept cards grow so the crown keeps its cover, pulled inward so the outline holds; shadows thin
   the same way; lower levels are rank-ordered prefixes that switch in only after the shader has
   shrunk every card they drop, so no switch changes a pixel.
2. The keep share is worked out once per object per frame in the Rust core, in the pass that picks
   levels (`crates/null3d-render/src/levels.rs`), from the object's size on screen: resolution,
   field of view and render scale, and the quality preset's `lodThreshold`. The prefix level is
   chosen from the same value, and the shader reads it, so they cannot disagree. Shadow views use
   the camera's value. This replaces the prototype's distance-only rule, which assumed a 1080 px
   frame and the Island's view.
3. Any material thins, the built-in ones and `materials.shader` materials with their own vertex
   code (the Island's and the Creek's wind material, `examples/lib/sway.ts`), with no copy of
   shader text by the author. The prototype needed two full copies of the wind shader.
4. The asset tool (`bunx @null3d/cli assets optimize --lod`, `packages/cli/src/assets/levels.js`)
   finds leaf-card meshes, ranks the cards, sorts vertices and triangles by rank, stores each card's
   middle and rank, writes the prefix levels so they share the base mesh's vertices, and stores
   what the runtime needs (such as the median card size). The loader keeps all of it. One ranking
   implementation serves the asset tool and the runtime (the pattern of `packages/engine/levels/`).
   Ranking must be fast on the largest crowns: the prototype's farthest-point order is quadratic.
5. Meshes made in code: `levels: { cards: true }` / `buildLevels({ cards: true })` use the same
   thinning and replace today's "keep a share and enlarge it" card plan.
6. Cull bounds grow by the kept cards' reach, so a grown card is never culled early. Cached shadow
   cascades do not show stale thinning (redraw on a change of the keep share past a small step, or
   show it cannot be seen).
7. Per-mesh control where a plant needs it: the prototype's cypress frayed at a 12 px start and
   needed 8 px. Prefer a rule that needs no per-plant number; if one is needed, make it an option.
8. Demos: the Island (trees.glb, shrubs.glb), the Creek (trees, pines, maples, garden tufts) and
   "Plants in wind" (oaks, birches, bushes, which today use hand-made levels in
   `examples/vegetation-wind/crowns.ts`) use the engine's thinning. Rebuild the Island and Creek
   models with the asset tool (`tools/samples/blender/island.ts`, `creek.ts`, with
   `BLENDER=/Applications/Blender.app/Contents/MacOS/Blender`, `--models` to build some). Keep the
   builds in `$S/leaf-builds/`. The lead publishes them to the sample-assets repository; until then,
   test with `NULL3D_SAMPLES_DIR` and the mirror script `$S/mirror.ts` (read it first).
9. Measure, on the card comparison page and in the demos, the same way the prototype did
   (each plant alone every 5 m from 20 to 300 m, shadows on, High): no step larger than the full
   leaves' own noise against the full leaves; and pictures of single plants and groves. Check the
   Creek and "Plants in wind" too.
10. Cost. The prototype drew 24.0 M triangles a frame on the Island road drive, against 26.0 M for
    the full leaves and 12.8 M for the group cards, and the group cards used about 2.5 to 4.5 ms
    less GPU time a frame (noisy). The thinning starts late (cards 8 to 12 px wide, at 94 to 160 m).
    Measure the engine version against main (port 7301) on the Island and the Creek, and find the
    cheapest settings that keep the look. Do not accept a large slowdown silently: report the
    trade-off, with numbers, before you settle it. The far-card builder may move the hand-over
    closer once its card matches the crown; keep the start of thinning a setting so the two fit.
11. Whether the full leaf maps need cover-keeping mip levels is not settled (see
    `$S/card-groups-report-5.md`, "Correction"). The prototype builder will measure it; the lead
    will tell you the result. Do not add it before then.
12. Docs and guidance: rewrite `.dev/decisions/D-466-look-alike-leaf-card-levels.md` as the record of
    this design (it was never merged; reuse its number; take what still holds from the backup
    branch's copy). Update `docs/concepts/lod.md`, `docs/api/geometry.md`, `docs/cli/null3d.md`,
    `docs/guides/assets-pipeline.md` and any page that describes card levels; the skill
    references; `bun run api:update`; `bun run skills`.
13. Tests: unit tests for ranking, prefix levels, the keep share (Rust), bounds, the loader and the
    asset tool; a browser check of the smoothness on the card comparison page; the image references
    and docs screenshots of every demo whose picture moves (rules 34 and 44); `bun run check`,
    `bun run limits` and the GPU check that AGENTS.md asks for a change to how the GPU draws.
14. Commit in working steps on this branch, with the trailers AGENTS.md asks for, and push.

## How to work

- First write the design into the D-466 record and send the lead a short summary: the file data,
  the API, where the keep share lives, the shader hook, the runtime path, bounds, shadows, and what
  you will remove. Your reviewer reads it at the same time. Then build.
- Delete what the new design replaces; do not keep old card-level code for compatibility.
- Send the lead a short progress note when a part works, and at once if something blocks you.
