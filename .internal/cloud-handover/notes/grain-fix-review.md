# Adversarial review: cloud grain fix (6edc7cdd2 against f78821e4f)

Scope: `git diff f78821e4f 6edc7cdd2` on hiddentao/fix-volumetric-cloud-grain. No GPU, picture or
timing tests were run (the GPU is in use). Every claim below says whether it was verified by
running a check, verified by reading the code, or only suspected.

## Checks run

| Check | Result |
| --- | --- |
| `cargo test -p null3d-render --lib` | 709 pass, 0 fail, 2 ignored |
| `cargo clippy --workspace --all-targets -- -D warnings` | clean |
| `bun tools/typecheck.ts` | 41 TypeScript projects pass |
| `bun test` slot.test.ts, switches.test.ts, tests/lib/shader-library.test.ts | 75 pass, 0 fail |
| `bun test packages/engine/src/gpu/webgpu/pipelines.test.ts` | 11 pass, 0 fail |
| WebGL2 uniform-block slot test (programs.test.ts, "keeps uniform blocks within the binding points"), six parts | FAILS in 2 of 6 parts: `sky_volume.webgl2.accumulate.fragment` and `sky_volume.webgl2_tone_map.accumulate.fragment`. A part stops at its first failure, so the physical builds may fail too behind them. |
| Scratch script: every uniform block of the generated sky_volume / sky_volume_physical GLSL builds against `MIN_UNIFORM_BLOCK_SLOTS` | the cloud step's block sits at slot 24 in all four WebGL2 builds |
| `bun tools/hooks/check-trailers.ts f78821e4f..6edc7cdd2` | FAILS (exit 1): no `GPU-Checked:` trailer; 10 docs screenshots changed without a redraw or a `Screenshots-Checked:` trailer |

## Findings, most severe first

### 1. HIGH: the WebGL2 cloud block sits on binding slot 24, past the 24 slots every device gives

- Where: `crates/null3d-shaders/wgsl/lib/cloud_volume.wgsl:277`
  (`@group(2) @binding(0) var<uniform> cloud_frame: CloudFrame`).
  The slot is `GROUP_BASES[2] + 0 = 24` (`packages/engine/src/gpu/webgl2/programs.ts`, `slotOf`).
  The engine's own floor is `MIN_UNIFORM_BLOCK_SLOTS = 24`, so valid slots are 0 to 23.
- Scenario: WebGL2 with `cloudSteps` above 0. The docs list this as a supported option
  (docs/api/environment.md:86). The page's backend calls `uniformBlockBinding(program, i, 24)` and
  `bindBufferRange(UNIFORM_BUFFER, 24, ...)`. On a device whose `MAX_UNIFORM_BUFFER_BINDINGS` is
  24, both calls fail with INVALID_VALUE and no exception, and the block stays on binding 0. That
  is the frame block. The cloud step and the composite then read the frame's values as the cloud
  block: wrong matrices, size, share and sequence.
  - The cloud step writes garbage into the history.
  - The composite's `textureLoad` reads at the wrong place.
  - The clouds are wrong or missing.
- Devices: I believe, without having checked, that ANGLE on D3D11 (Chrome and Edge on Windows)
  and ANGLE on Metal (Chrome on macOS) report exactly 24. If so, this hits most desktop WebGL2
  users.
- Verified by running:
  - The scratch script walked the generated GLSL modules.
  - The repository's own test fails (`packages/engine/src/gpu/webgl2/programs.test.ts:131`,
    "keeps uniform blocks within the binding points"), on `sky_volume.webgl2.accumulate.fragment`
    and `sky_volume.webgl2_tone_map.accumulate.fragment`. This test is in the heavy checks, so CI
    fails too.
- Fix: move the cloud block into a group whose base leaves the binding below 24. One option is
  the free bindings of the clouds' group 1 (the noise and the sampler use 6 and 7). Another is to
  lay out the history group so its uniform sits below 24. Keep the texture and sampler in group 2.
  The programs test then passes.

### 2. HIGH: on WebGL2 below a render scale of 1, the cloud step marches the wrong directions and reads the wrong history rows

- Where:
  - `crates/null3d-shaders/wgsl/lib/cloud_volume.wgsl:290-296` (`cloud_pixel_direction`, the WEBGL2
    branch)
  - `:407-412` (`cloud_accumulate`'s WEBGL2 reprojection)
  - `:349-362` (`cloud_history_filtered`'s clamp to `[0.5, corner - 0.5]`)
- Why: the histories are kept at `Size::Full` (`crates/null3d-render/src/frame_graph.rs:4447`).
  `set_render_area` (`frame_graph.rs:7336-7343`) sets a viewport of `[0, 0, w, h]`. The WebGL2
  backend flips it (`packages/engine/src/gpu/webgl2/backend.ts`, `setViewport`:
  `bottom = passHeight - y - height`). So the corner is drawn in rows `[H - h, H)`, counted from
  the bottom. `.dev/implementation-notes.md:291-292` states this. Bloom had the same bug.
- What breaks at a scale of 0.5 (`H = 2h`):
  - `position.y` runs over `[h, 2h)`, so `uv.y = position.y / h` runs over `[1, 2)` and
    `ndc.y = 2 uv.y - 1` runs over `[1, 3)`. Every pixel marches a direction above the top of the
    view. The clouds shown are those a whole view height higher, and the horizon cut is in the
    wrong place.
  - At 0.75 the shift is two thirds of the view.
- The reprojection reads with `texel = uv * corner`. Its uv counts from the bottom of the corner,
  but it is applied from row 0. The Catmull-Rom clamp holds the reads in rows `[0, h)`. The
  history the last frame wrote is in rows `[H - h, H)`. So a moving frame blends stale or empty
  rows into the picture.
- The composite (`cloud_stored`, `textureLoad` at `position`) and the still frame's
  `texel = position * corner / size` keep the right rows. Only the direction and the reprojected
  read are wrong.
- When it happens: whenever the frame-budget governor lowers the scale. The governor is on at
  every preset (`packages/engine/src/quality/presets.ts`). It also happens when a page sets
  `renderScale` below 1.
- Why the tests miss it: `tests/pages/sketches/cloud-grain-sketch.ts` pins the scale at 1, and
  there the formulas are right.
- Verified by reading: the viewport flip, the corner rows and the formulas. Suspected: the
  on-screen look. It is not drawn, because the GPU is busy.
- Fix:
  - On WebGL2, turn the row first: `from_top = size.w - position.y`. Then use
    `uv.y = from_top / size.y` and the WebGPU formula.
  - For history reads, map a place from the top `t` to the row `size.w - t`. Clamp to
    `[size.w - last.y + 0.5, size.w - 0.5]`.
  - Add a WebGL2 case at a scale of 0.5 to the grain test.

### 3. MEDIUM: the moving-camera cost rises, and no GPU time was measured

- Where: `crates/null3d-shaders/wgsl/sky_volume.wgsl:141-146` (`fs_accumulate`), and the same entry
  in `sky_volume_physical.wgsl`.
- What changed:
  - Before, the march ran in the background draw at `Place::Last`, only on pixels that passed the
    depth test (sky pixels).
  - The cloud step now runs before the opaque pass, with no depth. It marches every pixel of the
    drawn corner.
  - `clouds_toward` computes `sky_whole`, `through_air` and `clear_sky` for every pixel before
    `cloud_march` returns early below the horizon (`cloud_volume.wgsl:178`).
  - Pixels that look up at geometry (buildings, trees, hills, an interior's ceiling) march the
    full ray, which nobody sees.
  - Horizon rays can take up to twice the steps (`cloud_step_count`).
- Effect: a game camera moves on most frames, so it marches every frame. Compared with the old
  path, the cost grows by about one over the share of the sky in the image, plus the setup cost on
  every pixel.
- The still-view saving is real, but it covers only a camera that holds still and clouds that do
  not drift.
- What is missing:
  - The commit has no `GPU-Checked:` trailer. The gate fails, verified by running.
  - The decision record gives no GPU time.
  - `tests/image/cloud-cost.spec.ts` measures a sky-only page with still clouds on WebGPU High.
    That is the best case for the new path.
- Verified by reading the code. The size of the cost change is suspected, not measured.
- Fix: measure before and after with a scene that is mostly geometry and a moving camera, on
  WebGPU and WebGL2. Consider a depth mask from the last frame, or a test against the far plane
  in the cloud step.

### 4. MEDIUM: the docs promise a still view settles and stops marching, but drifting clouds never settle

- Where: `docs/api/environment.md:88-90` at 6edc7cdd2. The logic is in
  `crates/null3d-render/src/cloud_history.rs:190-209`.
- Scenario: the docs' own example (`environment.md:115-116`) sets `settings.time = time.now` every
  frame. With a non-zero `cloudSpeed`, the cloud source differs in every frame.
  - `changed` holds, so the history keeps `MOVING_FRAMES` (4) frames.
  - The step marches in every frame, at a share of 1/4.
  - The settled 64-frame picture never forms, so less grain is removed. The march never stops,
    so the clouds never cost "almost nothing".
- The paragraph says that "a change of the clouds' settings ... starts the blend again". It does
  not say that clouds drifting with `time` count as such a change in every frame. Hard rule 19
  wants limits stated.
- Verified by reading.
- Fix:
  - State the limit in the docs.
  - Or, better, reproject by the drift offset. The drift is a known translation of the noise, so
    the history could stay valid.

### 5. MEDIUM to LOW: a source that changes on most frames, but not all, resets the history again and again

- Where: `crates/null3d-render/src/cloud_history.rs:195-200` (`renewed`).
- Logic: `renewed` holds when `frames > MOVING_FRAMES` and the source changed. A frame with no
  change raises `frames` from 4 to 5. The next change then resets to `frames = 1`, which is the
  raw single march.
- Scenario: a 30 Hz input (a dragged cloud-cover slider) or a fixed-step simulation that sets
  `time` every other frame on a 60 or 120 Hz display. The frame counts cycle
  1, 2, 3, 4, 4, 5, 1, ... Each 1 is a frame of full, unfiltered grain, so the grain flickers at
  about a sixth of the frame rate.
- Verified by reading and by stepping through the logic by hand. The flicker on screen is
  suspected.
- Fix: renew only after the source has held still for more than a few frames, or keep a count of
  unchanged frames apart from `frames`.

### 6. LOW: frames that only load drop the history while textures stream

- Where: `crates/null3d-render/src/cpu_culled/mod.rs:3644-3651` and
  `crates/null3d-render/src/gpu_driven/mod.rs:4721-4728` (`reads_last_frame`).
- Scenario: while textures stream, the engine skips the draws of frames that only load, unless
  `reads_last_frame()` holds. That covers SSR, bounce and TAA on HDR. It does not cover the
  clouds.
  - On a skipped frame, the cloud step is not drawn.
  - `forget_clouds` runs (`cpu_culled/mod.rs:2363-2365`, and the same in gpu_driven), so the
    history restarts.
  - During a long load the clouds keep showing single-march grain.
- Verified by reading.
- Fix: add `self.graph.clouds_on()` to `reads_last_frame` in both renderers.

### 7. LOW: the history keeps light before exposure in half floats

- Where: the `cloud_history::FORMAT` RGBA16F targets, and `cloud_round_half` in
  `cloud_volume.wgsl:377`.
- Scenario: the physical sky's cloud light peaks at about 0.3 to 0.37 times `sunIntensity`. A
  real sun of about 128,000 lux gives about 47,000, under the half-float limit of 65,504 with
  about 30% to spare. A brighter `sunIntensity` stores infinity, and the blend and the composite
  then show white or NaN.
- Verified by reading. The peak factor is estimated by reading.
- Fix: clamp to 65,504 before the store, or store the light times the exposure.

### 8. LOW (an existing pattern): the texture maker can swap kept targets with no new texture

- Where: `crates/null3d-render/src/frame_graph.rs` (`make_textures`, about lines 6515-6672).
- Scenario: the maker matches slots by descriptor. When a change of the plan reorders kept
  targets of the same descriptor, and nothing is made or destroyed, `textures_made` stays false.
  One cloud history then holds the other's content, or another RGBA16F target's.
- A settled cloud history never blends that away, because it stops marching. TAA has the same
  pattern, but its blend wipes the error out within a few frames.
- Suspected. I found no path that triggers it.

### 9. Process and docs

- The commit gate fails, verified by running `bun tools/hooks/check-trailers.ts f78821e4f..6edc7cdd2`:
  - There is no `GPU-Checked:` trailer, which the shader change needs.
  - 10 docs screenshots read changed shaders with no redraw and no `Screenshots-Checked:` trailer
    (levels-view, grass-presets, grass-shadow and 7 more).
- `.dev/decisions/D-466-cloud-grain.md` is untracked, so it is not in the commit.
  - It says WebGPU and WebGL2 meet the bar. Findings 1 and 2 show that WebGL2 does not, below a
    scale of 1 or on 24-slot devices.
  - It gives no GPU time.
  - It says that "the engine's production build drops" the reference switch. The TypeScript side
    is guarded by `DEV` (`packages/engine/src/page/switches.ts`, `engine.ts`, `runner.ts`). The
    Rust export `set_cloud_reference` still ships in every wasm build, but production TypeScript
    cannot reach it. A small inaccuracy only.
- The `cloud-grain` picture test has no references yet. The commit's `Limits-Checked:` line says
  so.

## Checked and found sound

Each item was verified by reading, unless it says otherwise.

- Object ids in both renderers:
  - `CLOUD_STEP`, `CLOUD_HISTORY_SAMPLER` and `CLOUD_HISTORY_GROUPS` (+2) chain into the ids after
    them.
  - Every later range is derived from the one before, so nothing overlaps.
  - The fixed bases (`FALLBACK_IDS = 1 << 20`, `PATCH_INDEX = 1 << 22`, `COMPUTE_PIPELINES`) sit
    far past the shift.
- Step order and parity:
  - `Clouds0` reads history 1 as it stands so far. `Clouds1` reads history 0.
  - `draws(Role::Clouds(p))` holds only on the frame's parity, and the other step is left out
    whole.
  - The composite binds the group of the parity just written.
- Still-camera accumulation:
  - A settled frame records the same list, the block included.
  - The jitter lives in the frame's `jitter` field, not in `view_proj`, so the compare stays
    equal. Accumulation can start two frames after the clouds settle.
- GPU loss: `reset_gpu` sets the canvas to (0, 0). All textures are made again,
  `textures_made` → `clouds.restart()`, and `CloudHistoryState` resets through the canvas
  compare.
- `cloudSteps` switching between 0 and above 0 goes through declaring the steps again and
  `textures_made`.
- An orthographic camera always takes a share of 1 when it changes.
- Group 2 is set again for objects after the camera's sky draw:
  - cpu_culled: `opaque::record` calls `bind_view` first.
  - gpu_driven direct draws: `DrawGroups::default()` starts with nothing bound, so the first draw
    that reads group 2 sets it.
  - Render bundles do not inherit pass state.
- The Rust `Block` (192 bytes, `repr(C)`) matches the WGSL `CloudFrame`: two mat4x4f, then four
  vec4u.
- The derivatives (`fwidth` for the footprint) run in uniform control flow, before any branch.
- `cloud_round_half` handles 0, subnormals (exponent floor of -14), negative input (clamped) and
  alpha (capped at 1).
- The Catmull-Rom weights sum to a positive value (about 0.984 at f = 0.5), and the result is
  divided by the sum.
- Rule 29: the new pixel hash is the integer `pcg`. Rule 42: no TypeScript frame loop was added.
- The development switch:
  - `cloudReference` is `DEV && params.has(...)`, and every TypeScript use is guarded by `DEV`.
  - The new slot `CloudReference = 71` is unique, with `SLOT_COUNT = 72`. The slot tests pass,
    verified by running.
- The new WebGPU layout `LAYOUT_CLOUD_HISTORY` passes the pipeline layout tests, verified by
  running.

## Summary, ranked by severity

1. HIGH, verified by running. On WebGL2 the cloud step's uniform block sits on slot 24, past
   the 24 slots a device must give. The repository's own WebGL2 slot test fails on it, so CI
   fails. On devices that give exactly 24 (likely most desktop Chrome),
   the block reads the frame's values, and the clouds are garbage.
2. HIGH, verified by reading. On WebGL2 below a render scale of 1, the cloud step marches
   directions above the view, and it reprojects into the wrong rows of the history. The governor
   lowers the scale at every preset. The tests pin the scale at 1.
3. MEDIUM, verified by reading, not measured. A moving camera now marches every pixel, the ones
   behind geometry included. The commit has no GPU-Checked trailer and no GPU time.
4. MEDIUM, verified by reading. Clouds that drift with `time` (the docs' own example) never
   settle. They keep 4 frames and march every frame, against what the docs promise.
5. MEDIUM to LOW, verified by reading. A source that changes on most frames resets the history to
   raw grain every few frames.
6. LOW. While textures stream, the skipped frames keep dropping the history.
7. LOW. The light stored before exposure in half floats can overflow above a sun of about
   175,000 lux.
8. LOW, suspected, an existing pattern. Kept targets can swap with no new texture, and a settled
   history never blends that away.
9. Process. The trailer gate fails twice (GPU-Checked and Screenshots-Checked). The decision
   record is not committed and overstates WebGL2 support. The picture references are missing.
