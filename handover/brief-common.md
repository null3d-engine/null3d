# Shared rules for the leaf-thinning and far-card tasks

S = /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad

## Background

The owner wants the trees in the Island demo, and every plant drawn with leaf cards, to look like the
same tree at every distance: as the camera zooms in, detail should only grow, never flip between
looks. Two earlier approaches failed in the owner's browser:
- The original levels keep fewer, larger cards. Each switch looks like another tree.
- "Group cards" drew each lower level on a generated texture. They still flipped between a light,
  fine look and a dark, blotchy one.

The owner then chose stochastic thinning of the tree's own cards (Cook, Halstead, Planck and Ryu,
"Stochastic Simplification of Aggregate Detail", SIGGRAPH 2007). A prototype in the Island demo
works, and the owner said it is "looking a lot better already". The owner's decisions:
1. Build leaf thinning into the engine and the asset tool, for files and for meshes made in code.
2. Apply it to the Island (4 trees and the oleander shrubs), the Creek (oak, beech, birch, three
   pines, maple, and the four garden tufts: azalea, clipped shrub, autumn clump, rim conifer) and
   the "Plants in wind" demo (`examples/vegetation-wind`: oaks, birches, bushes; their firs are
   solid shapes and need nothing).
3. Fix the hand-over to the far picture card in the same change. At the switch, the far card has
   12 to 42% less dark mass than the crown it replaces.
4. Drop the group cards everywhere. That work is saved on the branch
   `hiddentao/island-tree-lod-group-cards-wip` (pushed); take code from it where it helps.

## Where things are

- Prototype branch: `hiddentao/island-leaf-thinning-prototype` (pushed). A checkout of it is at
  `$S/preview-thin`; do not edit that checkout. Read `.prototype-notes/report.md` there first: it holds
  the method, the tuning, the smoothness table, the cost and the engine work list. The diff against
  its base is `$S/leaf-thin.patch`.
- Sweep tools from the prototype: `$S/thin-sweep.ts`, `$S/sweep-report.py`, `$S/island-run.ts`;
  sweep data in `$S/sweep/`; pictures in `$S/thin-shots/`.
- Group-card reports (for numbers about cover and mips): `$S/card-groups-report-5.md`.
- Preview servers you may read but must not stop: 7301 (main before any change), 7302 (group
  cards), 7303 (the prototype). Use your own ports from 7310 up.

## Repository rules

Read `AGENTS.md` first and follow it: hard rules, commit trailers, docs style, the API snapshot
(`bun run api:update`), skills (edit `skills/`, then `bun run skills`), image references (rule 34),
docs screenshots (rule 44), frame work in Rust (rule 42), first frame within 10 s (rule 43), limits.
The owner's rules on top:
- Write in plain English (ASD-STE100 style). Code comments say what the code does now, never what
  changed, with no hardcoded values or variable names unless needed. Docs state what holds now.
- Do what is asked, no more. Create no files that are not needed. Prefer clean new code to
  backward compatibility. Refactor duplicated logic into shared pieces.
- After any Rust change, run `bun run build` at once, so pages never run a stale engine core.
- Large test output goes to a file; grep the file.
- Commit as Ramesh Nair <ram@hiddentao.com>, with signing off (`git -c commit.gpgsign=false`), no
  attribution lines, and never mention local tooling problems in commit messages. Push over HTTPS.
  Commit and push working steps often, so nothing is lost. Never force-push, never push to main.
- Never use bare `git stash`.

## The GPU is shared

Other sessions on this Mac time things on the GPU. Before any run that opens a browser, check your
inbox. If the lead has said the GPU is held, wait. Open browsers headless, or off screen. Tell the
lead before any frame-time measurement, and keep timing runs short.

## Reporting

Report to the lead (team-lead) with SendMessage, in plain words, with numbers and their meaning.
Keep a running report file (named in your task); the harness may refuse report files from helper
agents, in which case send the report as your final reply. When a test fails, say what it checks and
whether the failure is a real bug or a test mistake.
