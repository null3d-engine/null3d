# D-546: Local fog volumes add mist inside a box

Status: decided and built. Task: local fog volumes and uneven fog.

Summary: a scene can place up to 8 axis-aligned boxes in the volumetric fog, each with its own
density, color, soft edge, noise and drift. The box's density joins the height fog inside the grid
cells it touches, so the existing sun, cloud-shade, lamp and shadow lighting shades it and depth
hides it. In the test view the box reads 77.6 levels against 0.1 without it, the wall in front hides it, the
wall behind keeps it, and a shadow cuts the side behind the caster from 81.3 to 64.5 levels. Only
the volumetric fog path draws volumes: Low and the flat surface fog do not.

## Question

The volumetric fog has one density field, fixed by height and noise, across the whole view. How can
a scene put mist in one hollow, doorway or waterfall foot and leave the rest of the air clear,
without a new fog model or a break in the fog's lighting and depth?

## Rule

- Mist lies inside its volume and leaves the air outside it unchanged.
- The volume joins the same fog and takes the same sun, cloud-shade, lamp and shadow light.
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
| Soft edge at 32 slices and softness 6, 29 sample columns | 0.1 at the ends | 0.1, 0.1, 0.1, 0.2, 2.7, 15.0, 33.9, 53.1, 67.9, 75.6, 78.4, ... 51.2, 38.7, 23.3, 9.1, 1.3, 0.2, 0.1, 0.1; largest step 0.245 of peak (hard edge 0.429) |
| Noise 0 versus noise 1: interior spread, ratio spread, mean change | noise 0: 3.27 | noise 1: 3.33, ratio 0.0427, change 4.41 |
| Density 0, center region | 0.1 | 0.1 |
| Slices 0 (Low), center region | 0.1 | 0.1 |
| `volumetric: false`, center region | 0.1 | 0.1 |

All 18 checks pass on the three GPU paths and on Chromium's SwiftShader. The figures are WebGPU; compatibility mode reads 77.8
levels inside, with 81.7 and 64.5 at the shadow sides, and WebGL2 reads 77.5 inside, with 81.4 and
64.5. Compatibility mode moves from its 8-bit start to HDR color for the volumetric fog, so it draws
the volume as WebGPU does.

The edge profile falls over the configured softness of 6 units, the 6-unit half-height along the
box's 12-unit shortest side, and is zero outside the box. Its largest step between 10-pixel columns
is 0.245 of its peak, where the same box with softness 0 has a step of 0.429 of its peak
(compatibility mode 0.251 against 0.444, WebGL2 0.244 against 0.429); the test requires the soft
profile's sharpness below three quarters of the hard one's. The noise test compares noise 0 and
noise 1 at noise scale 0.2 over nine blocks in the box's flat interior. The brightness spread is
3.27 with noise off and 3.33 with noise on, and the mean brightness changes by 4.41 levels. The
spread of the noisy-to-even brightness ratios is 0.0427 (compatibility mode 0.0417, WebGL2 0.0421):
the noise varies across the box, where a uniform multiplier would give 0. Moving the box by
`[1.5, 0, 0]` while the camera stays changes the noisy-to-even brightness ratio at the nine interior blocks by
0.0232 (compatibility mode 0.0237, WebGL2 0.0227), so the noise travels with the box; a
camera-relative noise field gives 0.0000. Zero density draws 0.1, slices 0 draws 0.1, and
`volumetric: false` draws 0.1, on all three paths.

Rust tests in `crates/null3d-render/src/fog_volume.rs` mirror the shader and check:

- density is zero outside the box, full inside and falls across the soft face;
- up to 8 volumes sum, and their noise stays in range, drifts along its vector and stays fixed to
  the box when the camera moves;
- a line through the box integrates to density times its soft length;
- centers pack relative to the camera and an over-limit count clamps to 8.

`packages/engine/src/scene/fog.test.ts` checks the JS packing order, defaults, linear color and
range validation (8 volumes, positive size, density and noise limits, softness limits, drift and
noise scale).

Fault probes:

- Planting the old behavior at the packing step (volumes still validate but the core receives
  count 0) fails 15 of the 18 browser checks on the three GPU paths; the three Low and off checks
  pass because volumes draw nothing there either way. Inside the box reads 0.1, where the inside
  check needs a difference above 5 levels; the tinted color check fails because green and blue stay
  at 0.1; the wall-behind and shadow checks read 0.1; the soft profile stays flat at 0.1 and the
  noise change is 0.
- Planting a hard edge (fall 1) fails the edge check 3/3 on the three paths: the softness 6 and
  softness 0 profiles match, sharpness 0.429 / 0.444 / 0.429 against the normal soft 0.245 / 0.251
  / 0.244.
- Planting camera-relative noise (sampling `relative` instead of the box offset) fails the
  anchoring check 3/3: box-shift ratio change 0.0000 on each path against 0.0232 / 0.0237 / 0.0227
  normal, even though the noise spread and change stay high (ratio 0.1085 to 0.1103, change 9.99 to
  10.17).

Cost: each lit cell of the volumetric grid runs the loop over its active boxes. An active box costs
a box test, and one that contains the cell with noise adds one value-noise sample; an inactive slot
costs only the loop comparison. Only the volumetric path has the lit grid; without volumes the loop
runs no density test.

`tests/pages/local-fog-cost.ts` and `tests/image/local-fog-cost.spec.ts`, gated by
`NULL3D_LOCAL_FOG_COST`, time the same fog scene with the volumes off and on in turns at
1920 by 1080. On Mac Chrome, WebGPU, M3 Max, 3 rounds of 2 s, quiet run (load 5.5 to 6.7):

| Case | Off ms | On ms | Delta |
| --- | --- | --- | --- |
| High, 64 slices, 8 large boxes, noise 1 | 2.81 | 3.90 | +1.09 (+39%) |
| High, 64 slices, 8 large boxes, noise 0 | 2.80 | 2.99 | +0.19 |
| High, 64 slices, 1 large box, noise 1 | 2.76 | 2.99 | +0.23 |
| High, 64 slices, 8 small boxes at one spot, noise 1 | 2.87 | 2.97 | +0.10 |
| Medium, 32 slices, 8 large boxes, noise 1 | 1.95 | 2.40 | +0.45 (+23%) |
| Compat High, 64 slices, 8 large boxes, noise 1 | 2.17 | 3.54 | +1.37 |
| WebGL2 High, 64 slices, 8 large boxes, noise 1 | 7.54 | 8.94 | +1.40 |

Another run read High 8 large noisy boxes as 2.555 to 3.687 ms (+1.13) and Medium as 1.964 to
2.303 ms (+0.34); the High figure repeats within 0.04 ms and the Medium one varies with the
short-frame cost. The one-noise-sample field halved the High case from the two-octave prototype's
+2.20 ms. Eight large noisy boxes remain the worst case the API allows: 39 per cent of a High frame
on this Mac and a cost not certified for phones; one volume or boxes at one spot adds 0.10 to
0.23 ms. No phone run was made: scaling the High delta to a phone GPU a third to a half as fast
puts eight large noisy boxes at about 3.5 to 5.5 ms, so the docs advise one or two noisy local
boxes on phones and noise only on the volumes that need it.

With zero volumes the judged GPU check at 2890829998 against the parent e82c571038, on benchmark
pages that place no local volumes, passed: s4 medium 3.27 to 3.30 ms (+0.6%, same, noise 0.9%);
s6 medium 7.96 to 8.10 ms (+1.8%, same, noise 1.9%); s4 high 3.21 to 3.79 ms (+17.9%, same, noise
4.2%); s6 high 11.25 to 11.50 ms (+1.1%, same, noise 0.5%). That measurement is on the final
shader; the per-cell cost of volumes has the separate cost page above.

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
   samples one value noise around 1, anchored to the box so camera motion does not slide it; at
   noise 1 the multiplier stays from 0.2 to 1.8 of density, so it never turns into holes or
   spikes. Positive drift moves the field toward its vector.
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
  box is shaded by the sun, the cloud shade and the scene lamps the fog already uses.

## Consequences

- `scene.setFog({ volumes: [...] })` takes up to 8 volumes; `fogVolumeValues` and `setFogVolumes`
  export the packing block. The engine's fog shader adds a loop over the active count.
- Local fog is available at Medium and High only; Low and flat fog ignore it silently.
- On WebGL2 a device with no HDR render target draws no volumetric fog, and the spec skips it there;
  compatibility mode moves to HDR color for the volumetric fog and draws the volume.
- The fog uniform block grows to 768 bytes. The largest start download is 268,862 of 279,552 bytes
  after Brotli, 10,690 left.
- The API page, the environment concept page, the AAA look guide and its skill copy, the
  technique table and the quick reference describe the option and its noise cost guidance.
- `tests/image/local-fog.spec.ts` runs 18 checks on the three GPU paths: inside and outside,
  density 0, color, depth, shadow and light, soft edge compared with a hard edge, noise spread,
  camera-shifted noise, slices 0 and volumetric off. `tests/image/local-fog-cost.spec.ts`, gated by
  `NULL3D_LOCAL_FOG_COST`, measures the single-sample noise cost cases above.
- This branch and the fog-haze branch both touch the fog shaders and `fog_volume.rs`; they must be
  merged together with both sets of fields kept.
