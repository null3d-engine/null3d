# D-546: Local fog volumes add mist inside a box

Status: decided and built.

Summary: a scene can place up to 8 axis-aligned boxes in the volumetric fog, each with its own
density, color, soft edge, noise and drift. The box's density joins the height fog inside the grid
cells it touches, so the existing sun, cloud-shade, lamp and shadow lighting shades it, depth
hides it, and the color behind it dims. In the test view the box reads 77.6 levels against 0.1 without it, the wall in front hides it, the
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
- Mist dims what lies behind it by its density, and the scene's own fog dims it once.
- The box edge is soft, and low step counts do not show the box faces.
- Volumes work where volumetric fog works: Medium and High presets, on WebGPU, compatibility mode
  and WebGL2. Low flat fog draws none.
- The CPU work stays small and each scene needs no new bind group.

## Data

Mac Chrome, WebGPU, compatibility mode and WebGL2, at 640 by 360 over a black scene,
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

The figures came before the mist dimmed what lies behind it, which a black scene does not show. They
are WebGPU; compatibility mode reads 77.8
levels inside, with 81.7 and 64.5 at the shadow sides, and WebGL2 reads 77.5 inside, with 81.4 and
64.5. Compatibility mode moves from its 8-bit start to HDR color for the volumetric fog, so it draws
the volume as WebGPU does.

The edge profile falls over the configured softness of 6 units, the 6-unit half-height along the
box's 12-unit shortest side, and is zero outside the box. Its largest step between 10-pixel columns
is 0.245 of its peak, where the same box with softness 0 has a step of 0.429 of its peak
(compatibility mode 0.251 against 0.444, WebGL2 0.244 against 0.429). The noise test compares noise 0 and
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

Cost: each lit cell of the volumetric grid runs the loop over its active boxes. An active box costs
a box test, and one that contains the cell with noise adds one value-noise sample; an unused slot
costs nothing. While a scene has volumes, each pixel of the apply step also works out
the scene's own fog up to its surface, two exponentials and a division. Only the volumetric path has
the lit grid; without volumes the loop runs no density test and the apply step skips that work.

`tests/pages/local-fog-cost.ts` and `tests/image/local-fog-cost.spec.ts`, gated by
`NULL3D_LOCAL_FOG_COST`, time the same fog scene with the volumes off and on in turns at
1920 by 1080. On Mac Chrome, WebGPU, M3 Max, 3 rounds of 2 s, quiet run (load 5.5 to 6.7), before the
apply step dimmed what lies behind a box:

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
on the M3 Max and a cost not certified for phones; one volume or boxes at one spot adds 0.10 to
0.23 ms. No phone run was made: scaling the High delta to a phone GPU 3 to 5 times slower puts
eight large noisy boxes at about 3.3 to 5.5 ms, so the docs advise one or two noisy local boxes
on phones and noise only on the volumes that need it.

Without volumes, against the engine before them: Medium held (3.27 to 3.30 ms and 7.96 to 8.10 ms on
two benchmark scenes, within the noise), and so did one scene at High (11.25 to 11.50 ms). The other
High scene went from 3.21 to 3.79 ms, 17.9% more against a noise of 4.2%. The boxes cannot be the
cause: that scene has linear fog, so it draws neither the light step nor the apply step, and no
other shader holds the boxes' code or their settings. No second run settles where the time went. A
scene with volumetric fog and no box pays the longer settings block and one comparison for each cell.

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
5. **The mist's part of the grid's share dims the color behind it.** The surface shaders have dimmed
   each surface by the scene's own fog, so the apply step divides that fog, in closed form, out of the
   share that the grid holds, and multiplies the color by the rest. A small floor on both sides of the
   division takes the share to one where the scene's fog alone hides the surface. Rejected: a second
   sum for the mist alone, which needs another channel or texture; the grid's whole share, which would
   dim the scene twice by its own fog; and no dimming, which keeps a bright wall behind thick mist at
   its full brightness. The haze of the scene's own fog in front of a box dims with the box, since the
   surface's color holds it already.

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
- On WebGL2 a device with no HDR render target draws no volumetric fog; compatibility mode moves to
  HDR color for the volumetric fog and draws the volume.
- The fog uniform block grows to 768 bytes, which it fills: a later field must raise `BUFFER_BYTES`.
- The picture tests `local-fog-mist` and its variants draw the box alone, tinted, behind and in front
  of a bright wall, in fog of the scene's own, in shadow, with a wide soft edge and with noise that
  moves with it. `local-fog-no-slices` holds the scene without slices against the scene without a box.
  `tests/image/local-fog-cost.spec.ts`, gated by `NULL3D_LOCAL_FOG_COST`, measures the cases above.
