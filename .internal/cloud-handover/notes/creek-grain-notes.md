# Creek cloud grain: notes and figures

Worktree: /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-wobbegong/f1edd2aa-1ac9-4b37-862d-d6c012ea1ec5/scratchpad/wt-creek-grain
Branch: hiddentao/fix-creek-cloud-grain (from main e5d1e5d8c, 0.2.9)

## Code read (before measuring)

- Creek's clouds: examples/showcase/creek/clouds.ts. One sphere round the camera, a custom
  material whose `unlit` marches the view ray through a height field built from a mipmapped billow
  map (512 texels at High, tile 160 m). High: 48 steps at most.
- Per-pixel start: white noise from pcg3d(pixel, frame.time*60), only 0.25*(0.6+start*0.01) m
  deep, far less than a step (clear-air steps grow with 0.07*t, so 20-40 m at 300-500 m).
- No history: TAA is off (no preset turns it on), still-camera accumulation skips custom materials.
  Each frame shows one march.
- Suspects to measure:
  1. fray map (uv = q/21) read at the footprint lod of the 160 m tile: about 2.9 mip levels too
     fine, so it aliases inside the disc round the cliff.
  2. Lighting read once at a hit point found by stepping and 4 bisections; at long range the hit
     point moves metres between neighbours, and `form` drives shade from 0.7 to 6.4 (x9).
  3. Isotropic lod at grazing angles (footprint along the ray much longer than across).
  4. alpha = 1 - exp(-density*stride) with stride up to 0.35+0.008 t, no light bound per step.
  5. Discrete branches: lit / relight / out-of-steps fallback.

## Figures

(to be filled)

### Tooling

- Test page tests/pages/creek-clouds.{html,ts}: Creek live, `still-route`, `view=`, the clouds held
  at `cloud-clock=8`; `cloud-reference` marches 8x shorter steps, 8x as many, with a new start
  within the first short step and a new place in the pixel each frame; `frames=128` averages.
  `without=clouds` hides the cloud sphere (dome stays). 1280x720, preset High, render scale 1.
- Driver: scratchpad/creek-grain/capture.ts (Chrome for Testing, real GPU, dev server :6573 HTTP).
- Figures: figures.py (whole view, masks from reference vs clear), roi.py (boxes), zoom.py.
- View A = the owner's view: view=22.2,15.2,45.9,-21.44,29.25,-44.08 (garden, sea, far towers).
- View C (route opening) moved during the reference despite still-route: use view= for it.

### Before, view A, 1280x720, High (22:00)

Whole cloud region (garden and moving pixels masked): RMS difference from the reference
1.58 (WebGPU) / 1.51 (WebGL2); fine detail at soft edges 1.27x / 1.20x the reference's. The region
is large, so these dilute the grain, which sits in the far towers and the sea's horizon.

Tower box 230,470-530,560 (WebGPU): diff 1.87, fine detail 1.21 vs reference 0.68 = 1.79x,
grain 1.17. Zoom shows a dither-like checker speckle on tower faces and edges.

### Diagnostic switches, tower box, WebGPU (fine ratio / grain / diff)

- before: 1.79 / 1.17 / 1.87
- no start jitter: 1.65 / 1.07 / 1.79
- 8 halvings of the edge search instead of 4: 1.54 / 0.91 / 1.32   <- biggest single effect
- 8 halvings + no jitter: 1.52 / 0.89 / 1.31
- light read at the grazing footprint (normal-based lod): 1.94 / 1.31 / 2.31 (worse)
- fray at its own lod: no change here (fray only inside 180 m)
- no out-of-steps fallback: no change; twice the steps: small change in the wide band only
Remaining after 8 halvings: hard, jagged tower sides (one sample per pixel against a reference
averaged over the pixel), and speckle along the towers' feet at the horizon.
