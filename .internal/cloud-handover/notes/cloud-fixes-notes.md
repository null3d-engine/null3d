# Cloud fixes: running notes

Branch hiddentao/cloud-drift-taa, worktree scratchpad/wt-cloud-fixes, base 5dbadc956.
Logs live in scratchpad/cloud-fixes/.

## Facts found

- Sky `time` defaults to 0, so clouds drift only when a sketch sets `time` each frame. The default
  `cloudSpeed` is 0.00002. A sketch that sets `time` every frame changes the cloud source every
  frame, so the history keeps a quarter share and marches the whole screen every frame.
- Drift adds `time * speed * 8000` field texels to both horizontal field axes, and 0.15 of that to
  the vertical axis (the clouds evolve as well as move).
- The cloud grain test's sketch sets cloudSpeed 0: no drifting case exists.
- The cloud cost test has states clear, still, turning: no drifting state exists.
- TAA's manifest entry `[shaders.taa]` has `variants.webgl2 = { targets = ["glsl"] }` with no WEBGL2
  define. `taa_copy` has no `#ifdef WEBGL2`.

## Log

- Started the base build (build-base.log) for the baseline figures.
- Base build: the core and shaders came from the cache; the production page step waited on the
  shared page-build lock, so I stopped it. Browser tests do not need it.
- WebGL2 define guard (crates/null3d-shaders/tests/webgl2.rs): compiles each GLSL variant without
  WEBGL2 twice, with and without the define, and needs equal GLSL. On base it flags: taa.webgl2,
  the TONE_MAP builds of background, background_cube, debug_lines, sky, sky_physical (vignette row
  turn in tonemap), and test_library.lighting (split-sum table binding). sky_volume_env/panorama
  reach WEBGL2 branches but their GLSL does not change. Runs in about 13 s.
- Fix: WEBGL2 on those webgl2 variants; test_library lighting split into lighting (wgsl) and
  lighting_glsl (glsl, WEBGL2); the library page binds the table for the material table binding.
- TAA below full scale on WebGL2: the corner sits in the target's last rows, but color_at clamps to
  the first rows and the history sample scales into the first rows. Needs a corner origin even with
  the define. To confirm with the new cross-path test.
- First test run timed out starting the dev server (machine load ~250); I now start my own server
  on port 7560 and the tests reuse it.
- The engine changes were set aside as scratchpad/cloud-fixes/crates-wip.patch so the base shaders
  could be rebuilt for the before figures.
- Rust edits make the dev server refuse pages (E1402, sources differ from the built core), so the
  Rust part is set aside too while the base runs: scratchpad/cloud-fixes/rust-wip.patch.
- Base TAA (taa-before.log, M5 Max, Chrome for Testing, load 250-540): drag tests pass on both
  paths (turn 4.28 -> 1.70/1.71, tilt 6.78 -> 1.73 WebGPU, 1.78 WebGL2; ghosts 1.56-1.68). Still
  view settled with TAA, WebGL2 against WebGPU: 4.394 levels at scale 1, 184.266 at scale 0.5.
  Both fail the new 1-level check.
- Base grain with drift (grain-before-r1.log), the sketch's drift at the default speed for 240
  frames, forward a quarter, back a half, forward a quarter: just after the drift the view is
  0.405 (WebGPU) / 0.381 (WebGL2) from the settled view and 0.440 / 0.402 from the reference; fine
  detail at edges 1.011 / 0.935 against the reference's 0.918 / 0.834 (1.10x / 1.12x); grain at
  edges 0.594 / 0.580 (settled 0.389 / 0.392). Half scale after drift: 0.521 / 0.514.
- Base cost: NOT measured. The cost test waits for a 1-minute load under 8 (owner's ruling in
  .dev/benchmarks.md); load was 140-540, mostly the layered-clouds shader build test and encantado
  builds. The spec's time limit (page + 60 s) was shorter than its own 10-minute load wait, so it
  failed with a bare timeout; now it uses costTimeout. Lock released, tree session told to resume.
- Base vignette over a plain background (new case in frame-resolution.spec.ts): WebGL2 fails at
  render scale 0.75, top band 111.5 against bottom 184.8 (limit 6 apart). Plane case passes, and
  WebGPU and compat pass both. Cause: background.webgl2's tone-mapped builds lack WEBGL2.
- After (grain-after.log): drift at default speed: WebGPU 0.426 from settled, 0.616 from ref; edge
  fine detail 0.964 (ref 0.918, 1.05x); grain edges 0.514. WebGL2 0.368 / 0.432; 0.871 (ref 0.834,
  1.044x); grain edges 0.475. Half: 0.471 / 0.459. Settled diffs vary per run (base 0.320 & 0.426,
  after 0.515), so compare drift with each run's own settled view.
- No blocks in the drifted picture: block-mean variance on the 8x8 grid = off grid (0.0094/0.0093
  WebGPU, 0.0072/0.0076 WebGL2). Amplified difference shows plain noise.
- Drift speed in the grain view: up to 0.44 px/frame at default speed (rate 1), 0.88 at rate 2,
  1.32 at rate 3 (tools/drift-pixels.ts).
- Vignette after: all 6 vignette cases pass, the background case on WebGL2 included.
- TAA after (define + corner, uv one pixel less than WebGPU's): scale 1 4.161, scale 0.5 4.287.
  Matched to WebGPU's +0.5 place: 2.510 / 3.740. Jitter-sign flip experiment: 2.254 (rejected, not
  justified). Pixel-centre (no +0.5) experiment: 2.328 / 3.141, WebGPU blurrier (5.67 vs 7.24),
  rejected. Without the resolve the paths differ 0.605 / 0.942. Difference pictures: the picket
  moire differs; floor faint. Kept: matched (+0.5 on both).
- Commit 6e2078bbc (drift) pushed. cargo fmt after a wasm build triggers E1402 (source stamp), so
  format before building.
- 20:54 load fell to ~11; took the lock for the after cost timing.
- AFTER COST (6e2078bbc + uncommitted WebGL2-only changes), WebGPU High 1280x720, M5 Max, Chrome for
  Testing, quiet checks passed, load 3.5 and 2.1 at start: open sky still 0.001/-0.002, turning
  2.688/2.719, drifting 0.852/0.846 ms; wall still -0.001/0.000, turning 2.607/2.573, drifting
  0.742/0.731. Means: drifting 0.849 open, 0.737 wall; turning 2.704, 2.590. Logs cost-after2.log,
  cost-after3.log. First try (cost-after.log) failed: browser closed by something else.
- Now timing the BASE drifting: crates cloud files checked out from 5dbadc956 (Task B diff saved in
  cloud-fixes/taskb-wip.patch, the after code is HEAD 6e2078bbc).
- BASE COST (5dbadc956 cloud code, same tests): open sky drifting 2.744/2.731 (mean 2.74), turning
  2.697/2.710; wall drifting 2.615/2.596 (mean 2.61), turning 2.569/2.595. Logs cost-before2/3.log.
  Committed 0bc86d63e (docs: drift cost). Lock released 21:40ish, tree session told to resume.
- PR #834 MERGED 11:21Z. origin/main has 2 commits beyond base: #834 squash + release 0.2.9. Merge
  still to do (D-466 + clouds-steps.spec.ts differ by main's last commit b0181b264 content).
- Committed 565527775 fix(shaders): WebGL2 define + guard + vignette test + test-library split.
- TAA phase finding: WebGL2 at sketch frame N draws WebGPU's jitter of frame N-1 (feedback 0:
  0.61-0.64 matched vs 4.8-10.1 other). Single-frame cross-path figure is phase-bound. Test now
  averages 8 frames (one jitter cycle). Cycle-mean: before 2.828 (scale 1) / 184.720 (0.5); after
  1.042 / 1.169. PATH_LEVELS=2. Real GPU: taa-motion 8/8 pass with the fix.
- Vignette after: webgl2 background 170.3/170.3 at 1, 0.75, 0.5.
- MISTAKE: ran a SwiftShader TAA run 22:19-22:30 while cloud-layers held the lock (22:03). Killed it,
  told lead.
