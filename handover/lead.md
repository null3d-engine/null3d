# Island tree LOD work: lead handover (2026-12-11, about 22:40)

## Goal (owner)

The island trees (and the creek trees and the "Plants in wind" demo) must look like one tree at every distance. Detail gets gradually better as the camera nears, with no flip between looks, from the far card through every mesh level.

Scope: all island plants (holm oak, stone pine, olive, cypress, oleander), all creek plants, and the "Plants in wind" demo (examples/vegetation-wind). Out of scope: the Levels-of-detail forest, the impostors demo pine, bamboo, grass.

## Owner decisions, in order

- Same change fixes island and creek. Engine-level fix, docs and agent skills updated.
- Group cards (option B) were built, tried by the owner, and rejected: they still flip between looks. All group-card code is dropped.
- Chosen: stochastic leaf-card thinning (Cook 2007). Each card gets a fixed rank. The keep share is k = clamp((start/E)^2, floor, 1). Dropped cards shrink, kept cards grow. Levels are rank-ordered index prefixes. Shadows use the camera's share. The owner saw the prototype and said "looking a lot better already".
- 14:10: fix the far-card hand-over in the same change; drop group cards everywhere.
- 17:08, option 1: the alpha-to-coverage fade centred on the cutoff is a per-material setting, `alphaToCoverage: 'centered'`, off by default. three.js's fade stays the default, so the parity scenes stay unchanged. Impostor cards, leaf meshes with card data and the Island and Creek wind materials turn it on.
- 17:15: once everything is done, commit, push, open ONE PR, and squash merge it when CI passes.
- 17:25: the lead may also merge the sample-assets PR that publishes the rebuilt Island and Creek models, once its check passes.
- The owner allowed a startup size raise if needed.
- Release: 0.2.9 ships without this work. When this PR merges, tell the cloud-grain session ("Volumetric cloud edge grain in sky"); it makes the next release.

Open question to the owner, not yet answered: an older fault outside this change. A custom material on a mesh without texture coordinates draws nothing, with no warning, on main and on the branch. Fix it here, or leave it for separate work? (Repro in leaf-thin-engine-review.md, "Older fault, outside this change".)

## Branches

- `hiddentao/island-tree-lod-transitions`: the leaf-thinning engine work, worktree /Users/ram/orca/workspaces/null3d/encantado. Builder: leaf-thin-engine. Its head is in handover/leaf-thin-engine.md.
- `hiddentao/island-far-card-match`: the far cards (impostors), worktree in the old lead's scratchpad (far-card/). Builder: far-card-match. Its head is in handover/far-card-match.md.
- `hiddentao/island-leaf-thin-engine-snapshot`: an older backup of the leaf work. Ignore it unless something is lost.
- `hiddentao/island-lod-handover`: this folder (notes, reviews, scripts, summaries).

## Rulings the lead made (keep them)

Leaf side:
- Cover band: within ±5% of the full leaves' cover at every distance, for every plant, on High and Low. The far card is held to the same target, so the hand-over step stays small. Fix per-plant differences with a grow value that the asset tool measures per plant when it ranks the cards (Cook's per-object correction). One shared pull value cannot fit dense and sparse crowns.
- No-step rule: passes (largest step between neighbouring 5 m distances is 0.9–3.0 points, under the full leaves' own noise).
- Lamp (spot and point) shadows: thin by the lamp's own shadow-map pixel size, not by the camera, and not drawn whole. Target: no more shadow triangles than the same crowns without cards (25-crown grove: 150,000 per redraw today).
- Shader builds: card builds only beside cut-out (alpha mask) builds, for engine templates and custom materials. A custom material whose code never names alpha gets no card builds (back to 240, and 273 with a vertex offset). An opaque material on a card mesh draws every card whole, never blank. Then set Firefox CI parts to what the part model needs after the cut (66 or 67), not 68.
- Thinned levels share one index bufferView (accessors with smaller counts).
- Wind materials: take the file's roughness, drop the alpha boost, use the centred fade (after the far-card merge).
- The Creek plant loader loads the pines' separate "bodies" nodes.
- Wind demo: passes (fewer triangles than main: WebGPU 1.7% fewer, WebGL2 0.5% fewer; no ring tree costs more at any distance). The decision record must cite that measurement, not the single default view.
- The Island drive's 20–24% pixel difference from main must be explained (thinning on, off, on again).
- Picture references: redraw once, after the final plant build and the fade.
- Sample builds need Blender 5.3. Blender 5.3.1 is unpacked at the old lead's scratchpad blender53/Blender.app/Contents/MacOS/Blender (SHA-256 verified). The maples were built with 5.2.0 and must be rebuilt.

Far side:
- Upper-half (hemi-octahedral) view map with a vertical pole by default; a full-sphere option for objects seen from below. Card file format v2 (roughness recorded; old files refused with a rebake message).
- Pass bar: the mean of the turns within 5%; each single turn within 10%; no step over 5% between neighbouring camera heights in a 2-degree sweep from 10 to 34 degrees. Use six turns: 22.5, 45, 67.5, 135, 225 and 315 (the four 45-degree turns look straight along stored views).
- Unlit cover is judged against the plain crown drawn from the switch distance through a narrow lens (the "narrow-lens target"). Lit: judge the light part against the plain mesh at the same distance, with the cover figure, and the near-crown figure beside it. Use the Island's shadow reach (600 m High, 250 m Low).
- WebGL2 past the switch may sit within the hardware alpha-to-coverage allowance (0.85–1.2, as the cutout-cover test sets).
- The height fault: the three-view blend is cut at the cutoff, so the card shows the heavier view's outline. Far stone pines jump +42 to +56% between 24 and 26 degrees (picture: review-far/tiltstep-pine-24-26.png). Fix: each pixel picks one view at random by weight (dither); colour and light still blend. Add the 7×7 view grid only if the dither still fails, and then at today's atlas size. Download budget: 2.77 MB, never more than main's 3.64 MB.
- After the dither passes: bake each view centred on the crown, with the offset in the card file (B1), still format v2.
- Redraws: the far builder redraws the Mac references that only its branch moves (impostor-*, impostors, demo-impostors, cutout-cover). The lead redraws Island, Creek and wind-demo pictures once, after the merge and the model publish. Software (SwiftShader) references come from a CI run with drawn images, accepted with `bun run images:review --ci <run> --accept`, per .dev/image-tests.md. Only the Island's script states are drawn locally, with a recorded reason.
- These pictures must NOT move once the fade is per material: alpha-coverage, alpha-coverage-shadows, custom-dissolve, custom-cutout, gltf-alpha-modes, gltf-transmission-mask, row-colors, points.

## Final steps (lead), once both builders are done and both reviewers pass

1. Merge hiddentao/island-far-card-match into hiddentao/island-tree-lod-transitions. Then turn on the centred fade for leaf meshes with card data and the wind materials.
2. Rebuild the Island and Creek models with Blender 5.3.1. Publish them through a sample-assets PR, wait for its check, and merge it (allowed). Then run `bun run samples:fetch --pin <commit>` and commit tools/samples/lock.json and tools/samples/manifest.json together.
3. Redraw the moved Mac picture references and screenshots (rules 34 and 44); take the software set from CI.
4. Run the checks, limits and `bun run bench:gpu-check` (GPU-Checked), and give each trailer: Docs-Checked, Skills-Checked, Limits-Checked, Size-Growth, GPU-Checked, Mac-References, Script-References, Screenshots-Checked.
5. Bring the owner the closer-hand-over choice with frame times (High at ¾ of the switch saves 21% of triangles, at ½ saves 44%). Time at 1.0 and 0.75 of the switch on the Island road drive. Clear the GPU with the cloud session first.
6. Commit, push, open one PR, watch CI in a subagent, and squash merge once CI passes. Tell the cloud-grain session it merged.

## GPU turn-taking with the cloud-grain session

That session ("Volumetric cloud edge grain in sky") and its helpers time on the same GPU. When it asks for a hold, stop our test browsers, and also builds, tests and commits if it asks for the load under 8. Reply "paused". Resume when it says so. Before any frame-timing run of ours, message it and wait for a quiet window.

handover/gpu-guard.sh is the guard used. Touch a hold file and it stops test browsers and test, build and sweep jobs whose working folder is this worktree or the old lead's scratchpad. Edit its folder patterns for your own scratchpad. Never match another session's folders; an earlier version did and closed the cloud session's timing browser. Never put the literal application name of the test browser in your own shell command while the guard runs, or the guard matches your shell.

## Preview servers left running (old lead's background shells)

7273 (main worktree dev server), 7301 (before), 7302 (group cards, obsolete), 7303 (the thinning prototype the owner used). The helpers' own servers are being stopped.

## Notes and scripts in this folder

- handover/leaf-thin-engine.md, handover/far-card-match.md: each builder's state and resume commands (written at pause).
- leaf-thin-engine-review.md: engine reviewer's findings and 11-item checklist.
- far-card-review.md: far reviewer's findings; review-far/ holds its scripts (run-dither.sh is the staged check for the dithered build; sum-step.ts summarises height steps; rev-switches-8050.patch is its comparison-page patch).
- leaf-thin-engine-report.md, leaf-thin-report.md: builder reports.
- brief-*.md: the briefs the agents were given.
