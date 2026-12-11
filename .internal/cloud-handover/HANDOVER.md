# Cloud work handover, 11 December 2026

The owner paused this work in one session and handed it to a new one. Everything the new session
needs is in git: this branch (`hiddentao/cloud-work-handover`) and the branches named below. The
notes under `notes/` are the helpers' own working notes; their local paths point at a machine that
the new session may not have, so read them for the figures and reasoning only.

Read `AGENTS.md` and the guides in `.dev/` before any change. The owner's own rules for how to
report progress are in their user instructions.

## 1. Done

- **Grain fix**, pull request #834, merged into main as `e8195e2f3`. Decision record
  `.dev/decisions/D-466-cloud-grain.md`. It averages the volumetric clouds over frames, gives each
  pixel a march start that moves each frame, filters the noise to the pixel's footprint and bounds
  the light per step. A settled view is within 0.34 levels (WebGPU) and 0.29 (WebGL2) of a
  256-frame, 256-step reference. It changed no public option; only test pages gained a
  `cloud-reference` query option.
- **Release 0.2.9** is tagged (release commit `e5d1e5d8c`). Only `@null3d/baked-light` 0.2.9 reached
  npm: it is a new package, and the owner published its first version by hand. The owner chose not
  to publish the other 14 packages at 0.2.9.
- **Release 0.2.10** is tagged on main at `d8c5d6920`. It holds the same changes as 0.2.9. Release
  run 48802863735: its release job passed, and its npm job was still running at handover. The
  owner set up npm trusted publishing for `@null3d/baked-light` (workflow `release.yml`).

## 2. First thing to do: finish the 0.2.10 release

1. Check run 48802863735. Then check that npm serves 0.2.10 for all 15 packages, for example
   `npm view @null3d/engine version`.
2. If the npm job failed, read why. The release guide (`.dev/releases.md`, "When a release fails
   partway") says to run the Release workflow again with `publish-tag` set to `0.2.10`; it skips
   the versions that npm already has. Do not delete or move a tag.
3. Tell the owner the version (0.2.10), that the grain fix changed no public option, and that the
   pool game on 0.2.8 can move to it.

## 3. Next engine pull request: layered clouds, drift cost and TAA fix

The owner wants ONE pull request holding both branches below. Owner decisions:

- The layered clouds are opt-in. Today's clouds and their keys stay the default, unchanged.
- The Medium preset keeps the flat cloud layer.
- Merge `hiddentao/cloud-drift-taa` into `hiddentao/layered-clouds` at the end, after both have
  merged main.

### hiddentao/cloud-drift-taa, last commit `ebe460616`

- `6e2078bbc`: drifting clouds under a still camera march a quarter of the pixels each frame and
  keep 16 marches per pixel. GPU time on High, 1280x720, quiet machine: drifting sky 2.74 ms before,
  0.85 ms after (main's settled march costs 1.18 ms); with a wall over three quarters of the view
  2.61 ms before, 0.74 ms after; a turning camera 2.70 and 2.59 ms; a settled view costs nothing.
  Grain after a drift: 0.43 levels from the settled view (WebGPU), 0.37 (WebGL2); edge detail 1.05x
  and 1.04x the reference's.
- `565527775`: every WebGL2 shader build gets the WEBGL2 define; 7 builds lacked it. A sky's
  vignette on WebGL2 below full scale is centred again.
- `ebe460616` (work in progress): the TAA resolve change for WebGL2, its motion test and a draft
  decision record (`.dev/decisions/D-467-webgl2-define-guard.md`). The helper measured a settled
  WebGL2 view within about 1 level of WebGPU at full and half render scale, against 2.8 and 185
  levels before; all 8 checks of its test passed on the real GPU.
- Left: check the work-in-progress commit, merge main, redraw any pictures that moved, write the
  docs, skill and limits passes properly, and finish the decision record.

### hiddentao/layered-clouds, last commit `3a92d62a4`

- `5b1148652`: layered clouds in the physical sky. Up to four layers at real heights, marched from
  the camera's place and height, so a deck can lie below the camera. Towers grow, stand and decay
  on their own clocks, and old storm towers spread into anvils. New shader
  `crates/null3d-shaders/wgsl/sky_volume_layers.wgsl`; the page API is in
  `packages/engine/src/scene/background.ts`.
- `3a92d62a4` (work in progress): later changes to the layers, the docs, the grain test and a draft
  look test.
- Grain on WebGPU passes the settled check: 1.69 levels from the reference. Two checks still fail:
  one while the camera turns, one at half render scale.
- Not yet measured: the GPU cost. The design estimates 3 to 5 ms per frame on High.
- Left: fix the two failing grain checks, then time the cost, then tests, docs, landing checks.
  The notes in `notes/cloud-layers-notes.md` list the remaining items.

### Then

1. Merge main into both branches, then merge `hiddentao/cloud-drift-taa` into
   `hiddentao/layered-clouds`.
2. Run the GPU check (`bun run bench:gpu-check`) on the combined branch, in a quiet window.
3. Have a fresh agent that did not write the work try to disprove it (the owner's rule).
4. Open the one pull request, get CI green, then ask the owner before merging.

## 4. Sea-of-cloud timelapse demo, pull request #835 (draft)

- Demo branch `hiddentao/sea-of-cloud-demo`, last commit `21c67aff1`. Design notes and the
  frame-rate script on `hiddentao/sea-of-cloud-report`, last commit `25bd410f6`
  (`.internal/sea-of-cloud/design.md`, `.internal/sea-of-cloud/tools/fps.ts`).
- It is phase 0: the camera under one cloud layer, looking up. A fresh review's fixes are in
  (`notes/demo-verdict.md` lists them).
- Owner decision: hold it open as a draft until the layered clouds merge. Then merge main in and
  build the full scene: the camera above a sea of cloud, several layers, growing cumulus and
  cumulonimbus towers, and layer thickness controls. Then set its cloud steps, redraw the pictures,
  time the frame rates, get a fresh review, and only then mark it ready. Do not merge without the
  owner.
- CI run 48796276295: one job lost its browser session before drawing; its rerun had not ended.

## 5. Creek clouds, branch hiddentao/fix-creek-cloud-grain, last commit `d82751152`

- Owner decisions: Creek keeps its own cloud code and does not move onto the engine's clouds. Its
  grain is fixed in its own pull request. The owner also wants Creek's clouds to move and change
  shape like a timelapse: billows that drift, grow, boil and fade.
- Measured cause of the grain: each pixel searches for its ray's entry into the cloud with only 4
  halvings, and each pixel starts from a different random point, so neighbours land on entry points
  metres apart and get different shading. With 8 halvings the far view's fine detail falls from 1.68
  to 1.51 times the reference's, and the far-tower box from 1.79 to 1.54 (the limit is 1.5).
  Sharper texture filtering makes it worse.
- Second finding: the bright spray at the near fall's foot draws about 9 levels too dark, because
  the steps there are too coarse. That puts the opening view 5.6 levels from the reference (limit
  2), 93% of it in the bottom 80 rows.
- `d82751152` (work in progress) holds the test page `tests/pages/creek-clouds.{html,ts}` with its
  reference mode, the diagnostic switches in the cloud code and a draft grain test. The capture and
  figure scripts are in `creek-grain-tools/` on this branch.
- Left: send the owner a short plan for the motion and its main risk before building it; fix the
  grain so it holds while the clouds move and while the camera moves; fix the spray; add an image
  test; time Creek on High before and after; open the pull request; have a fresh agent try to
  disprove it; the owner decides the merge.

## 6. The tree LOD fix

Another session, "LOD work handoff", owns the Island tree LOD work. The owner first wanted it in the
release, then chose to ship 0.2.10 without it. It will go into the next release; that session
expects it to merge on 12 December, midday at the earliest. Introduce yourself to it, and send it
any GPU hold requests.

## 7. Sharing the machine's GPU

- GPU timing needs the machine's 1-minute load under 8 (`.dev/` benchmarks guide), and no other
  test browser on the GPU. Never time at macOS background priority.
- Run one timing window at a time, and only when the timing can start at once. Ask the LOD session
  to hold its browsers, builds and commits, and pause your own helpers. Tell everyone the moment it
  ends.
- Close only the browsers and servers you started, by process id. Never use a command that closes
  every Chrome for Testing browser. Use the pinned Chrome for Testing, headless or off screen;
  never the installed Google Chrome.
- `timing-tools/` holds the helpers' wait-for-quiet and browser-watch scripts.
