# Task B: make the far picture card match the crown it replaces

Read `$S/brief-common.md` first. Work in your own worktree `$S/far-card`, branch
`hiddentao/island-far-card-match`, made from 6667a599d (main's base plus the far-card bake's
`samples`, `keepCover` and `fillEdge`). Run `bun install` and `bun run build` there first, then push
the branch (its first push failed before the install). Another builder adds leaf thinning to the
engine in the main worktree; leave the engine's level code, the asset tool's levels and the demos'
leaf code to it. Running report: `$S/far-card-report.md`.

## The problem

Far plants hand over from their mesh to an octahedral picture card (`packages/impostors`): baked in
the build (`tools/samples/blender/impostor-cards.ts`, `bakeImpostorAtlas`), drawn by the package's
material, with `handOverToCards` and a dithered band. On the Island (High) trees switch at 260 m and
the oleander at 70 m. The prototype measured the dark mass (each pixel's darkness against the sky,
summed) times distance squared, at the switch, for one plant alone on the card comparison page
(`tests/pages/card-pair.html`, `mode=card` against `mode=mesh`):

| Plant (switch) | Far card | Full leaves |
|---|---|---|
| Stone pine (260 m) | 12.7 M, lum 48.6 | 19.3 M (card -34%) |
| Olive (260 m) | 6.4 M, lum 74.1 | 11.0 M (-42%) |
| Holm oak (260 m) | 31.8 M, lum 32.3 | 36.2 M (-12%) |
| Cypress (260 m) | 19.2 M, lum 40.6 | 23.8 M (-19%) |
| Oleander (70 m) | 1.38 M, lum 51.5 | 2.01 M (-31%) |

The card is thinner and smaller than the crown. This step is now the largest one left on the zoom.

## Finish line

1. Find the causes, measured, not guessed. Candidates: cover lost in the bake or in the atlas's mip
   levels (alpha averaged below the cutoff; alpha to coverage drawing alpha near the cutoff as part
   of a pixel; see `$S/card-groups-report-5.md` for the same effect on leaf maps, and
   `cardCoverMips` in `packages/engine/levels/card-groups.js` on the backup branch for a
   cover-keeping mip method); the card's size or placement; the blend of three views; lighting
   (the live crown darkens itself through the shadow map and the sky light; the card lights from
   stored normals); the fade band.
2. Fix them in the package (bake, material, loader), so every user of far cards gets the fix, not
   only the Island. At the switch distance and beyond it (the card must not fade as its mips get
   smaller), the card's dark mass and its mean brightness stay within the full crown's own noise
   between neighbouring distances (about 3 to 5%). Check all five Island plants, the Creek's far
   cards, and the far-cards demo (`examples/impostors`).
3. Then find how close the hand-over can move with no visible step, per preset, and the triangles
   and GPU time that saves on the Island road drive. Report the numbers; do not change the
   switch distances in the demos until the lead agrees, because the leaf-thinning builder tunes
   against them.
4. Pictures: each plant at the switch, crown against card side by side, before and after; and a
   grove in the demo across the switch.
5. Tests: unit tests for the bake and material changes; image references and docs screenshots for
   every picture that moves (rules 34 and 44); docs (`docs/api/impostors.md` and any page that
   describes the hand-over), the skill references, `bun run api:update`, `bun run skills`.
6. Commit in working steps on your branch with the trailers AGENTS.md asks for, and push. The lead
   merges your branch into the main branch at the end.

## How to work

- First measure and send the lead a short note on the causes, with numbers, and your plan. Your
  reviewer reads it at the same time. Then fix.
- Rebuilt Island and Creek models go in `$S/far-builds/`. To test them in a page, use
  `NULL3D_SAMPLES_DIR` and the mirror script `$S/mirror.ts` (read it first).
