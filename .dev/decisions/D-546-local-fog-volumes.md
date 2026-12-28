# D-546: Local fog volumes add mist inside a box

Status: decided and built. Task: local fog volumes and uneven fog.

Summary: a scene can place up to 8 axis-aligned boxes in the volumetric fog, each with its own
density, color, soft edge, noise and drift. The box's density joins the height fog inside the grid
cells it touches, so the existing sun, sky, lamp and shadow lighting shades it and depth hides it.
In the test view the box reads 77.6 levels against 0.1 without it, the wall in front hides it, the
wall behind keeps it, and a shadow cuts the side behind the caster from 81.3 to 64.5 levels. Only
the volumetric fog path draws volumes: Low and the flat surface fog do not.

## Question

The volumetric fog has one density field, fixed by height and noise, across the whole view. How can
a scene put mist in one hollow, doorway or waterfall foot and leave the rest of the air clear,
without a new fog model or a break in the fog's lighting and depth?

## Rule

- Mist lies inside its volume and leaves the air outside it unchanged.
- The volume joins the same fog and takes the same sun, sky, lamp and shadow light.
- Geometry in front hides the volume, and a volume in front of geometry sits on that geometry's
  depth.
- The box edge is soft, and low step counts do not show the box faces.
- Volumes work where volumetric fog works: Medium and High presets, on WebGPU, compatibility mode
  and WebGL2. Low flat fog draws none.
- The CPU work stays small and each scene needs no new bind group.

## Data

Mac Chrome, WebGPU, compatibility mode and WebGL2, page `tests/pages/local-fog.ts` at 640 by 360,
a box at `[0, 8, -40]` of size `[20, 12, 16]` (half extents `[10, 6, 8]`), density 0.035, white or
`#ff6040`, light 0.8, volumetric intensity 0.6, 64 slices unless noted. Levels are the mean of an
8-bit luma region:

| Test | Volume off | Volume on |
| --- | --- | --- |
| Inside the box, center region | 0.1 | 77.6 |
| Outside the box, corner region | 0.1 | 0.1 |
| White color, center region (R, G, B) | 0.1, 0.1, 0.1 | 77.6, 77.6, 77.6 |
| Tinted `#ff6040`, center region (R, G, B) | 0.1, 0.1, 0.1 | 77.6, 23.4, 12.5 |
| Wall at `[0, 8, -20]`, in front of the box | 0.1 | 0.1 |
| Wall at `[0, 8, -80]`, behind the box | 0.1 | 77.6 |
| Shadow caster, sunlit left and shaded right regions | 0.1, 0.1 | 81.3, 64.5 |
| Light intensity 0, center and outside | 0.1, 0.1 | 0.1, 0.1 |
| Soft edge at 32 slices and softness 6, 15 sample columns | 0.1 at the ends | 0.1, 0.2, 8.8, 43.5, 71.7, 77.3, ... 55.4, 31.0, 5.2, 0.1 |
| Noise 0 versus noise 1: interior spread, ratio spread, mean change | noise 0: 3.27 | noise 1: 2.93, ratio 0.0356, change 3.65 |

All 15 checks pass on the three GPU paths and on Chromium's SwiftShader. The figures are WebGPU;
compatibility mode reads 77.8
levels inside, with 81.7 and 64.5 at the shadow sides, and WebGL2 reads 77.5 inside, with 81.4 and
64.5. Compatibility mode moves from its 8-bit start to HDR color for the volumetric fog, so it draws
the volume as WebGPU does.

The edge profile falls over the configured softness of 6 units, the 6-unit half-height along the
box's 12-unit shortest side, and is zero outside the box. The noise test compares noise 0 and
noise 1 at noise scale 0.2 over nine blocks in the box's flat interior. The brightness spread is
3.27 with noise off and 2.93 with noise on, and the mean brightness changes by 3.65 levels. The
spread of the noisy-to-even brightness ratios is 0.0356 (compatibility mode 0.0355, WebGL2 0.0361):
the noise varies across the box, where a uniform multiplier would give 0.

Rust tests in `crates/null3d-render/src/fog_volume.rs` mirror the shader and check:

- density is zero outside the box, full inside and falls across the soft face;
- up to 8 volumes sum, and their noise stays in range, drifts and stays fixed to the box when the
  camera moves;
- a line through the box integrates to density times its soft length;
- centers pack relative to the camera and an over-limit count clamps to 8.

`packages/engine/src/scene/fog.test.ts` checks the JS packing order, defaults, linear color and
range validation (8 volumes, positive size, density and noise limits, softness limits, drift and
noise scale).

Fault probes: planting the old behavior at the packing step (volumes still validate but the core
receives count 0) makes all 15 browser checks fail on the three GPU paths. Inside the box reads
0.1, equal to the volume-off read, where the inside check needs a difference above 5 levels; the
tinted color check fails because green and blue stay at 0.1; the wall-behind and shadow checks read
0.1; the soft profile stays flat at 0.1 and the noise change is 0.

Cost: each lit cell of the volumetric grid runs the loop over its active boxes. An active box costs
a box test, and one that contains the cell with noise adds two noise samples; an inactive slot
costs only the loop comparison. Only the volumetric path has the lit grid; without volumes the loop
runs no density test.

The judged GPU check against the parent e82c571038, on the benchmark pages that set no local
volumes, passed: s4 medium 3.23 to 3.27 ms (+1.2%, same, noise 2.2%); s6 medium 7.94 to 8.13 ms
(+1.3%, same, noise 1.1%); s4 high 3.71 to 3.33 ms (-20.1%, same, noise 10.7%); s6 high 11.02 to
11.23 ms (+1.2%, same, noise 0.8%). The benchmark pages do not place a volume, so the per-cell cost
of a scene with a volume has no device timing yet.

## Look

The box reads as a soft-sided patch of haze with no visible face at 64 slices. The color comes
from the volume's linear color while the lighting and shadows come from the existing fog light, so
a white box in white light matches the height fog and a tinted box keeps its tint. The shadow case
reads as a darker right side away from the light, and the noise case breaks up the even patch
without leaving its range. No demo scene uses a volume yet, so no picture in the docs moves.

## Decision

1. **Axis-aligned boxes, up to 8.** A box test is one subtraction and an absolute value per axis;
   its soft distance is the smallest face distance, and the grid's spline smooths cell boundaries.
   Volumes add density and color-weighted scattering inside the sampled cell, so the existing
   light, shadow, cloud and depth compositing apply without a new pass or bind group.
2. **Per-volume fields.** `center`, `size` (full side lengths; the core packs half extents),
   `density`, linear `color`, `softness`, `noise` amount, `noiseScale` and `drift` in world units a
   second. Left out, softness takes a quarter of the shortest side; 0 gives a hard edge. Noise
   mixes a two-octave value noise around 1, anchored to the box so camera motion does not slide
   it; at noise 1 the multiplier stays from 0.2 to 1.8 of density, so it never turns into holes
   or spikes.
3. **Extend the existing fog uniform block.** A count and time, plus a fixed array of 8 packed
   volumes, grow the block from 512 to 768 bytes. No new bind group.
4. **Volumetric fog only.** The volume joins the froxel grid where the fog is lit and composite
   steps already run. The flat Low preset keeps its closed-form height fog.

Rejected or left out:

- **Ellipsoids and capsules.** A box stays axis-aligned, so no inverse rotation or scale is
  needed per cell sample, and the soft minimum distance is one line. An ellipsoid needs a matrix
  inverse or scaled distance, and a capsule needs a segment distance; neither is in the fog grid
  today. Rotation is left out with them: an axis-aligned box needs no turn.
- **Volumes in the flat surface fog or at Low.** The flat fog integrates height density along the
  ray in closed form and composites in one pass; adding per-ray box intersections would touch
  every surface shader and its frame layout. Low has no lit grid, so mist would not get sun,
  shadow or lamp light; volumes wait for the volumetric preset, as the technique list says.
- **Volumes past the grid's far distance.** Cells stop at the fog distance, so a box beyond it
  draws nothing. This follows the fog's own far limit.
- **Volume self-shadowing or a separate phase function.** The volume adds density and scattering
  color to the same cells, so it uses the fog's existing lighting, shadows and phase.
- **Lights inside the volume other than the fog's lights.** There is no new light list; the
  box is shaded by the sun, sky and scene lamps the fog already uses.

## Consequences

- `scene.setFog({ volumes: [...] })` takes up to 8 volumes; `fogVolumeValues` and `setFogVolumes`
  export the packing block. The engine's fog shader adds a loop over the active count.
- Local fog is available at Medium and High only; Low and flat fog ignore it silently.
- On WebGL2 a device with no HDR render target draws no volumetric fog, and the spec skips it there;
  compatibility mode moves to HDR color for the volumetric fog and draws the volume.
- The fog uniform block grows to 768 bytes. The largest start download is 268,868 of 279,552 bytes
  after Brotli, 10,684 left.
- The API page, the environment concept page, the AAA look guide and its skill copy, the
  technique table and the quick reference describe the option.
- This branch and the fog-haze branch both touch the fog shaders and `fog_volume.rs`; they must be
  merged together with both sets of fields kept.
