# Review of PR #835 (sea-of-cloud demo)

Branch hiddentao/sea-of-cloud-demo at 59f45b186. Reviewer: fresh, did not write the work.

## Notes as I go

- Diff: examples/demos.ts (+15), examples/sea-of-cloud/{sketch.ts,panel.ts,panel.test.ts}, .dev/examples.md (+12/-1), three chrome-real-gpu references. No engine file changes.
- Design notes say this is "phase 0": camera under the clouds, one layer, no towers. The owner's request (sea of cloud from above, several layers, cumulus and cumulonimbus growing) is NOT delivered; the design notes say so, the PR body does not.
- Engine path: sketch -> scene.setBackground({atmosphere: sky}) with cloudCoverage/Density/Scale/Speed/Elevation/time -> background.ts values -> background.rs cloud_place -> lib/cloud_volume.wgsl cloud_march. quality.set({cloudSteps:64}) (max allowed 64) turns on the march on Low/Medium/WebGL2/compat. No demo-only cloud shader. CONFIRMED engine clouds.
- All slider values stay inside the engine's ranges (coverage clamped 0.02..1, density 0.075..2.0, scale 4.8e-5..3e-4 > 0, haze 0.2..4 >= 0). No NaN path: applyCloudControl drops non-finite numbers; tick only adds finite numbers; modulo by constants.
- WRAP claim checked: drift = time*speed*8000 texels; 8000 s * 0.00002 * 8000 = 1280 = 20 tiles of FIELD_SIZE 64; vertical drift*0.15 = 192 = 3 tiles. TRUE for the volume march. The wrap does not reset the cloud history (clouds change every frame anyway, cloud_history.rs keeps MOVING_FRAMES).
- quality.set marks cloudSteps as the sketch's own; the start-up preset check's lower() keeps it. The page never calls setPreset for non-showcase demos. OK.
- Unit tests: 7 of 7 pass (bun test --conditions=null3d-source examples/sea-of-cloud).
- Docs style --all: exit 0. Two warnings on the new lines (.dev/examples.md:628 36-word sentence, :630 31-word sentence). Warnings do not block.
- Reference pictures (webgpu, webgl2): an orange cloud ceiling seen from BELOW, sun at the horizon, dark ground. Not a sea of cloud.

## Findings

1. PUBLISHED SUMMARY IS FALSE (examples/demos.ts:533): "the clouds catch its light on their tops while their bases stay in shade". The camera is under the layer and sees only bases; and the engine's shade is exp(-3*depth) along the VIEW ray, not toward the sun (cloud_volume.wgsl ~line 224), which the design notes' own gap table says ("Sunlit and backlit faces shade alike"). Same false claim in sketch.ts:3-4 comment. The summary also omits the size and haze controls that a later commit added. Severity: medium (website text).
2. OWNER'S REQUEST NOT MET, and the PR body does not say so: view is under the clouds, one layer, no cumulus towers or cumulonimbus, no growth beyond a cover/density sine. The design notes call this "phase 0" and list each gap; the PR body says only "with the engine's options as they are today". The folder and name "sea-of-cloud" describe a view this demo cannot show. Severity: high for the owner's goal; it is a scope question, not a code bug.
3. DOCS RULES BROKEN (medium-low). .dev/docs.md:120 "A feature's page links to the demos that show it": docs/api/environment.md (volumetric clouds text at :84-98 and Related pages at :533-545) does not link examples/sea-of-cloud. AGENTS.md "Docs and skills" rule 7 and .dev/pull-requests.md:30-36: the pitfall the demo found (changing cloudSpeed while `time` is large jumps the field; keep cloudSpeed fixed and drive `time` from your own clock) is written only in .dev/examples.md, not in docs/api/environment.md or skills/null3d-develop references.
4. HOUR DIAL SNAPS BACK WHILE PLAYING (low). panel.ts:78 wraps any hour >= 19.5 into the loop on the next frame. Probe: dial 21 -> 18.00, 22 -> 19.00, 23.9 -> 17.90 after one frame. The dial's tip (panel.ts:172) says "Turn the dial to any hour". Night can only be shown while paused.
5. UNMEASURED COST (low-medium risk). 64 steps on every preset, phones included; cloud_step_count doubles steps below 20 degrees up (MOST_STEPS 2), which is most of this view (camera looks ~11 degrees up, fov 35). Clouds change every frame while playing, so the march never settles (cloud_history.rs MOVING_FRAMES). The governor cannot lower a setting the sketch owns. No phone/WebGL2 timing; Mac figures are owed.
6. NITS. sketch.ts:62-63 "a frame makes no garbage" but each frame makes `{ atmosphere: sky }` and `{ exposure }` (same as the atmosphere demo). demos.ts:534 `controls: []` against the type's doc "A demo with neither leaves it out" (vegetation-wind does the same). panel.test.ts:55-66 title says it keeps the speed setting fixed but never asserts cloudSpeed. sketch.ts:101 `ctx.time.now - last` equals the `dt` argument. Style warnings at .dev/examples.md:628 and :630 (long sentences).

## Dusk exposure probe (timeOfDay physical, heading -0.25)
18:00 exp 3.78 -> demo 7.09; 18:30 3.94 -> 44.6; 18:45 2.24 -> 22.1; 19:00 1.17 -> 1.54. No NaN at any hour; sun vector unit length.

## Claims checked TRUE
- Engine's own volumetric clouds, no demo-only cloud drawing.
- Controls stay in engine ranges; no NaN even with huge dt (probe).
- Wrap at 8000 s = 20 and 3 whole tiles of the 64-texel field; no visible jump; no history reset.
- Speed change cannot jump the field (cloudSpeed fixed; time is own drift clock).
- Loop 16:30-19:30, ~90 s at x120, opens 17:49; eight tabs; sketch 117 lines.
- Sketch-owned cloudSteps survives the start-up preset check (quality.ts lower()).
- 7/7 panel tests pass; typecheck 41 projects pass; demo-list tests 81 pass; biome clean on changed files; check-references fails only on 3 missing SwiftShader pictures; merge c479e49b2 has no own edits; branch contains origin/main.
- Docs style --all exit 0.

## Not verified (needs GPU)
Mac pictures pass 3 of 3; #834 moved 6.2%; software timing 39-43 s; six shader words; no console errors.

## CI (run 48780557856, in progress at review time)
All finished jobs pass (commits, PR title, rust-lint, fuzz, passes, size-base, browser-caches, shader-entries 16/16). docs-checks, rust-tests, shader-compiler skipped by path filters. Browser, heavy, Safari jobs still running. Expected failure: demo-sea-of-cloud on SwiftShader (3 missing references). Unknown: Safari/Firefox compare with the Mac set.

## Verdict
Not ready. The code is sound. Fix the false summary (and add size/haze to it), add the docs link and the cloudSpeed guidance to docs and skill, and get the owner's yes to merging phase 0 (view from below, one layer) under the name sea-of-cloud. Then add the software pictures.
