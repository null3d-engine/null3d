# Fresh check of the cloud grain fix (PR 834, branch hiddentao/fix-volumetric-cloud-grain)

Checker: a fresh agent, not the author. Head checked: ecdeecdfc. Nothing edited, committed or pushed.

## Verdict

REFUSED on one finding (F1, minor, small fix). Every acceptance figure reproduces on this Mac's GPU,
and I could not break the seed, the start, the steps' cap, the mip chain, the flat layer's filter, the
WebGL2 corner or the half-float rounding. The reformulated checks are honest (see "The
reformulation").

## Findings

### F1. The settled history ignores the physical sky's camera height (minor, new with this change)

- `crates/null3d-render/src/cloud_history.rs:66-69`: `CloudSource` holds only the background
  settings and the step count.
- `crates/null3d-render/src/frame.rs:3210`: `CloudView.view_proj` is the camera-relative matrix
  (`view.rs:657`, `relative_view_projection`), so it leaves out the camera's position by design.
- `crates/null3d-render/src/physical_sky.rs:503`: the physical sky's uniform takes
  `BOTTOM_RADIUS + height`, the camera's height, into `values.view.x`.
- `crates/null3d-shaders/wgsl/sky_volume_physical.wgsl:45,51`: the cloud march's light reads
  `values.view.x` through `through_air` (sun and moon light at the camera) and `sky_view` (the
  zenith ambient).
- `cloud_history.rs:193-210`: with neither `CloudView` nor `CloudSource` changed, `changed` and
  `new_clouds` stay false, and after 64 frames `marches` is false.

Concrete failure: the physical sky with the volumetric tier, a camera held for 64 frames, then
raised by kilometres without turning (a lift, a launch or crane shot, a flight cut scene). The cloud
step never marches again. The clouds keep the light of the starting height, while the physical sky
behind them redraws its tables for the new height (`physical_sky.rs:500-530`). On main the clouds
marched in every frame, so this is new. The analytic sky's clouds do not depend on the camera's
position, so only the physical sky is affected. A turn of any size marches again and catches up in
about four frames, so the fault shows only on a pure vertical move. The visible size grows with the
change of height. The sky view table already redraws past a 2% or 10 m change.

Fix: put the physical sky's camera radius, or the sky view key's height, into what the history
compares, for example a field of `CloudSource` that `cloud_frame` fills from the physical sky's
shown height. Add a unit test: a still view, then a changed height, gives a frame that marches.

## The reformulation (D-466, Rule section): honest and justified

The literal checks of the finish line, from this run (WebGPU / WebGL2):

| Literal check | Tier | Reference | Main (old tier) |
| --- | --- | --- | --- |
| Band RMS difference < 2 levels | 0.342 / 0.292 pass | 0 | 2.800 / 2.839 fail |
| Fine detail, edges over open sky <= 1.5x | 1.498 pass / 1.748 fail | 1.481 pass / 1.712 fail | 5.232 / 7.270 fail |
| Picture's fine-detail correlation down vs across, within 0.05 | 0.061 vs 0.465 / 0.041 vs 0.563 fail | 0.058 vs 0.488 / 0.048 vs 0.585 fail | 0.193 vs 0.125 / 0.230 vs 0.061 fail |

- The reference itself fails the literal correlation check on both paths and the literal ratio on
  WebGL2. No faithful picture of this scene can pass them. The clouds' edges run along the horizon,
  so their own fine detail correlates across. On main, grain masked that structure, which is why
  main's literal correlation gap looks smaller than the fix's.
- The tier tracks the reference within 1 to 2% on every literal figure: the ratio is 1.498 against
  1.481, and 1.748 against 1.712.
- The reformulated checks fail main by wide margins, so they still catch the original fault:
  - the grain's correlation, 0.202 against 0.090 on WebGPU and 0.239 against 0.030 on WebGL2;
  - the fine detail at the edges, 3.245 against the reference's 0.918;
  - the band difference, 2.80.
- D-466 and the pull request body both state the change and give the literal figures. Nothing is
  hidden. The owner set the literal bar, so the owner should still say yes to the reformulation in
  so many words.
- The test compares distinct pictures. The tier and the reference differ by 0.975 levels over the
  whole frame. I recomputed every printed figure from the written PNGs with my own code, and they
  match to the third decimal.

## Checks run

1. `NULL3D_PORT=5391 NULL3D_PRODUCTION_PAGES=skip NULL3D_CLOUD_COST=1 bun run test:browser --
   cloud-grain.spec.ts --workers=1` on the Apple M5 Max, headless: 2 of 2 pass (55 s).
   - WebGPU: difference 0.342; grain at the edges 0.362, correlation 0.042 down and 0.045 across;
     ratio 1.498 against the reference's 1.481; 0.447 levels from the settled view just after the
     turn; 1.482 at half the render scale, and 0.620 after a turn there.
   - WebGL2: difference 0.292; grain at the edges 0.359, correlation 0.049 down and 0.048 across;
     ratio 1.748 against the reference's 1.712; 0.428 just after the turn; 1.283 at half the render
     scale, and 0.623 after a turn there.
   - Log:
     /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-wobbegong/f1edd2aa-1ac9-4b37-862d-d6c012ea1ec5/scratchpad/check/grain-run.log
2. `cd tests && bun test lib/shader-library.test.ts`: 13 of 13 pass, the per-pixel hash test among
   them.
   - The test hashes every one of the 4,194,304 pixels of a 2048 x 2048 target with the TypeScript
     reference `pixelHash`, which is the same PCG as `noise.wgsl:9-13` over the same packing as
     `noise.wgsl:39-41`. It sorts the values and finds no repeat.
   - The GPU's own `pixel_hash` is held to that reference bit for bit by the new shader library case
     (`shader-library-cases.ts`, `noise::pixel_hash`). The corners, (65535, 65535) and random pixels
     are among the cases.
   - The packing is one-to-one below 65,536 and the PCG maps one word to one word, so the hash is
     unique by construction too.
3. `cargo nextest run -p null3d-render -E 'test(cloud)'`: 15 of 15 pass.
4. `bun tools/hooks/check-trailers.ts origin/main..HEAD`: "trailers OK".
   - The GPU-Checked line measures 72a0b0255 (the merge base) to 7e93858aa. The commit after it,
     ecdeecdfc, changes no file.
5. `bun test packages/engine/src/gpu/webgl2/programs.test.ts`: 18 of 18 pass.
   - Every uniform block stays below binding point 24. The cloud block sits at slot 24 and is read
     as a texture through the existing `copyOfBlock`, and `backend.ts:3200` never binds it as a
     uniform block.
   - Texture units stay within 16; the most is 15, in a decal shader.
6. Pictures. I compared main's references with the branch's numerically and looked at
   demo-atmosphere (WebGPU and WebGL2), demo-time-of-day, clouds-volume, clouds-physical,
   time-of-day-night and cloud-grain. The changes are plausible:
   - The horizon band dims, as the energy-conserving step predicts. The old step added
     lit·R·τ for each step; the new one adds lit·R·(1−e^−τ), which matches the old at small τ.
   - Lit scenes are 0.3 to 4 levels darker on the mean.
   - WebGPU and WebGL2 tier pictures differ by 1.1 levels RMS, the same as their clear skies (1.0).
     So WebGL2 is not mirrored or offset.
7. A coverage check of my own, a script in the scratchpad that changes no repository file: held
   frames of `clouds-sketch.ts?mode=sky` at 640 x 360 on WebGPU.
   - The tier against `?cloud-reference` (256 steps, full detail): the mean differs by 0.07 to 0.38
     levels in every band of rows. The tier does not thin distant clouds. Main's bright band of
     horizon wisps is absent from the reference too, so that band was the overbright step.
   - The flat layer at 1x against 4x the pixels, box-filtered: the mean differs by 0.017 levels or
     less in every band of rows. The flat layer's filter keeps its coverage.

## Code checked and cleared

- **Seeds.** No float-bit seed is left in any WGSL file. The screen step, the `fs` of other views,
  the environment map (`sky_volume_env.wgsl:108`) and the panorama (`sky_volume_panorama.wgsl:90`)
  all use `cloud_start(vec2u(position.xy), …)`.
- **Start.** Six ordered-dither levels, turned by the hash, then the hash bits, plus frame·0x9e3779b9.
- **Steps.** `cloud_step_count` is clamped to 1 to 2 times the setting, so the cap is there. The
  maps march at most 16 x 2 steps.
- **Mip chain.** Seven levels of the 64³ field, with a trilinear sampler (`cloud_noise.rs:80-93`,
  mip filter LINEAR, max LOD 6). The level is picked from the footprint scaled to each step's
  distance. The lost-variance tables match the field (renderer test).
- **Flat layer.** Its octave fade and edge widening reduce to main's smoothstep when no variance is
  lost (`atmosphere.wgsl` `cloud_body` with lost = 0).
- **Half floats.** `cloud_round_half` clamps to 65504 and rounds stochastically to the exact
  half-float grid, subnormals included. No infinity can be stored.
- **Reprojection.**
  - A held camera reads its own texel centre exactly (Catmull-Rom weights of 0, 1, 0, 0).
  - WebGL2's convention is consistent: `cloud_corner_origin` puts the corner at the last rows, and
    `Size::Full` passes get the scaled viewport (`frame_graph.rs:7319-7343`). A changed render
    scale reads the last corner (`frame.last`).
- **Resets.**
  - A new canvas, new textures, new clouds after more than 4 still frames, an orthographic turn,
    and a frame that draws nothing all reset or keep the history as their unit tests say.
  - The step's or the composite's pipeline being unbuilt falls back to marching in the draw.
- **Views.** Only `ViewId::CAMERA` draws from the history. Mirror and canvas views march in the
  draw.

## Notes, not defects

- **N1. Below the band.** From 1 to 3 degrees above the horizon, the settled tier differs from the
  reference by 2.4 to 3.3 levels RMS. It is brighter by 0.5 to 1.2 on the mean, so the dark clouds
  are a little thinner there, with a maximum of 20 levels.
  - This is outside the owner's band of 3 to 20 degrees, and main was 4.6 to 8.5 there. It is an
    improvement, not a regression.
- **N2. Just after a turn.** The grain at the edges is 0.68 levels (settled 0.36, main 3.15). Its
  correlation is 0.063 down and −0.056 across, a gap of 0.12.
  - The spec checks correlation only for the settled view, as the finish line asks.
  - The amplitude is under one 8-bit level, so no crawl is visible.
  - The turn test's 2-level bar would only just catch a missing reprojection. By my estimate, an
    exponential trail at a share of 0.25 and 2 px per frame gives about 2.1 levels. The measured
    0.45 shows the reprojection works.
- **N3. Cost when clouds drift.** Clouds with `cloudSpeed` above 0 and a running `time` never settle.
  They pay the turning cost in every frame with a still camera: 2.69 ms against main's 1.18 ms on
  High at 1280 x 720.
  - The cost no longer scales with the visible sky. With a wall over three quarters of the view it
    is 2.58 ms against 0.45 ms on main.
  - The docs say drifting clouds never settle. The pull request's line "A held view's clouds then
    cost nothing" holds only for still clouds. Give the owner this case for the cost decision.
- **N4. Any texture remake restarts the history** (`frame_graph.rs:5022-5029`), even when the
  histories kept their slots. For example, a mirror view's scaled texture is remade at each new
  render scale. The result is one frame of a single march, then convergence. It is harmless but
  coarse.
- **N5. SwiftShader references.** The branch changes no SwiftShader reference. clouds-volume,
  clouds-physical, clouds-ultra and clouds-environment pin `cloudSteps=32` on every path, and their
  Mac pictures move by 3.7 to 9.2 levels RMS. The default tolerance's maxDiffRatio is 0.005.
  - Expect CI's SwiftShader image shards to need those references from CI as well, not only
    cloud-grain's.
  - CI run 48747648477 was still pending at the time of this check, with no failures yet.

## Second check: the fix for F1 (uncommitted, in the working tree)

Verdict: ACCEPTED. F1 is closed. With it, nothing in this check blocks the pull request. Nothing
was edited, committed or pushed.

What the fix does: the history's key for "what lights the clouds" now holds the height that the
physical sky's tables were last drawn for (`frame.rs:3215-3222`, `cloud_history.rs:66-86`). Plain
and stand-in skies give no height.

Tests run, after the lead's full renderer run had ended (1311 of 1311 passed, 4 skipped):
- `cargo test -p null3d-render --lib cloud`: 14 of 14 pass. One new test checks that a settled
  history marches again, with no old light kept, when the height changes.
- `cargo test -p null3d-render --test physical_sky`: 9 of 9 pass. They include the new test on
  both frame builders, which checks that a camera raised 3 km over settled clouds marches again
  within 3 frames.
- I did not revert the fix to see the new test fail, as I may not edit. By reading the code, it
  would fail without the fix: the camera's position is not part of the history's key, so only the
  height can start the march again.

Answers to the lead's three questions:

1. **Lag.** The light is stale for one frame at most, in every case I found.
   - The tables are recorded before the cloud step in the same frame on both builders
     (`gpu_driven/mod.rs:2644` before `:3694`, `cpu_culled/mod.rs:2264` before `:2613`). So any
     frame that marches uses the new tables. Only a held frame shows the old light, and the next
     frame sees the new height and marches with no old light kept.
   - Tables that wait for a frame that draws: the table's height changes only when it draws
     (`physical_sky.rs:466-468`, `:509-530`). While the tables are not ready, the cloud step cannot
     draw from the history and the history is forgotten (`gpu_driven/mod.rs:2734-2737`), so the
     clouds start again when the tables are ready.
   - A change in the air: it is part of the background, so the key changes in the same frame, and
     that frame's march already uses the new tables.
   - Physical sky turned off: the stand-in gives no height. Some to None is a real change. Turning
     it on again gives the ground's height for one frame (`frame.rs:3294-3297`), then the table's
     height. This is a second change that blends at a half share; that frame's march used the
     right tables, so the result is correct.
2. **Stand-in and plain skies.** Neither can report a height. Both store an analytic sky, and the
   height setter writes only into a physical sky (`sky_maps.rs:679-683`). A debug view stops the
   tables but leaves the stored height as it was, so no change is reported.
3. **A small bob inside the hold.** It settles. The table keeps its drawn height while the camera
   stays within 10 m or 2% of it (`physical_sky.rs:496-502`). The key's view leaves out the
   camera's position, so nothing else changes.

New note:
- **N6. A climbing camera pulses with grain.** Each crossing of the hold more than 4 frames after
  the last restarts the history at full share (`cloud_history.rs:203-209`, the rule for new clouds
  after still clouds). Each crossing therefore shows one frame of a single march, as noisy as main
  in every frame, then settles again.
  - Near the ground the hold is 10 m. Climbing at about 9 to 120 m/s at 60 fps (a drone, a lift, a
    plane) restarts every 5 to 64 frames. The mean noise variance over the cycle is 0.18 to 0.46 of
    one march, against 0.14 when clouds keep a quarter share.
  - Slower climbs give one grain flash per crossing.
  - This is still better than main, and better than the stale light that F1 left. A possible
    change: a small change in height keeps a quarter share, as moving clouds do, and only a large
    jump starts again.
- Commit gate: the fix touches no shader or engine drawing file, so it needs no new GPU check line.
