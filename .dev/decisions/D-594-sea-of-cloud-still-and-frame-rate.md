# D-594: The sea-of-cloud clouds hold still at still and keep 60 frames a second

Status: decided and built, and the owner accepted the softer High look. The SwiftShader pictures
await a CI run. Measured on an Apple M3 Max in Chrome.

Summary: The sea-of-cloud demo drew 2.1 frames a second at High on the desktop Mac and showed blocky
clouds, soft off-colour patches on their faces and shapes that kept changing at still. It now holds
60 frames a second at High: the sketch keeps the scene within 100 thousand pixels at one device pixel
per CSS pixel, the clouds take even shares of the sky's and the ground's light in place of the
stored cells' shares, and the light store draws one depth march in place of nine. The shading cuts
brighten the clouds and give up the folds' shade (mean luma 114.6 to 172.0), and the lower pixel
budget softens the edges; the owner accepted the softer High look. At still the
clouds hold their shapes, the Timelapse slider runs x1 to x300, and a history frame that sees only
a tick of the sky's clock marches every pixel.

## Question

Why did the sea-of-cloud demo show clouds in blocks, shapes that moved at still, off-colour patches
on the cloud faces and a Timelapse slider of x10 to x600, and how does it hold 60 frames a second
on a desktop Mac while it keeps its look and the layered clouds it teaches?

## Rule

- Every small demo holds 60 frames a second at its default look on a desktop, the owner's rule for
  the small demos (#933).
- The demo keeps its look and what it teaches: the physical sky's layered sea and towers, the
  stored light and the tower bubbles. A lower buffer resolution, fewer march steps or a lighter
  preset are allowed; a weaker look is not.
- No test and no CI limit is raised.
- Still on the Movement slider holds the clouds' shapes, and the Timelapse slider runs from x1 to
  x300 (the owner's rule).

## Data

### The frame rate

Each row is one `engine.measure(5)` reading of the demo through `tests/pages/demo-device.html` in
Chrome for Testing 156 on an M3 Max (12 cores), viewport 1512 x 860, WebGPU, High. The M3 Max
desktop measured; the device pixel ratio is 2. "Load" is the machine's 1-minute load as the page
opened; the readings marked quiet had no other process over one core. "Scene pixels" is the
drawing buffer at the render scale, where the cloud march draws. The readings ran the measure
script of the #933 sweep's notes (`bun --conditions=null3d-source measure.ts --demos sea-of-cloud
--seconds 5`) against this worktree's development server. The before run took the branch's commit
b4083812ec as it stood; the others ran this change's tree.

| Run | Load | Drawing buffer | Render scale | Scene pixels | Frames/s | GPU ms (median, p95) |
| --- | --- | --- | --- | --- | --- | --- |
| The coordinator's sweep, main of the branch | 12.2 | 3024 x 1720 | 1 | 5.2 M | 2.1 | 439.0 |
| This worktree before the change | 5.7 | 3024 x 1720 | 1 | 5.2 M | 5.1 | 369.2, 384.9 |
| Budget sweep: 360 thousand pixels | 11.6 | 1512 x 860 | 0.526 | 360 k | 34.0 | 41.1, 60.9 |
| Budget sweep: 200 thousand pixels | 12.0 | 1512 x 860 | 0.392 | 200 k | 52.3 | 26.3, 35.0 |
| Budget sweep: 140 thousand pixels | 13.5 | 1512 x 860 | 0.328 | 140 k | 60.0 | 12.7, 15.6 |
| Budget sweep: 100 thousand pixels | 11.7 | 1512 x 860 | 0.277 | 100 k | 60.0 | 10.5, 14.1 |
| Final sketch, default page (High chosen) | 9.3 | 1512 x 860 | 0.277 | 100 k | 60.0 | 11.4, 15.5 |
| Final sketch, 120 thousand pixels | 7.2 | 1512 x 860 | 0.304 | 120 k | 60.0 | 13.2, 19.2 |
| Final sketch, 120 thousand pixels | 7.7 | 1512 x 860 | 0.304 | 120 k | 53.0 | 15.5, 37.8 |
| Final sketch, 100 thousand pixels, other browsers on the GPU | 5.5 to 6.8 | 1512 x 860 | 0.277 | 100 k | 43.5 to 55.4 | 13.7 to 27.7 |
| Final sketch, no pixel budget | 7.7 | 1512 x 860 | 1 | 1.3 M | 12.7 | 141.8, 162.9 |

The budget sweep rows ran the sketch with the canvas capped at one device pixel per CSS pixel and a
single budget in place of the preset's, one run each. The clouds' pass reads 27.2 ms at 360
thousand pixels, 19.5 at 200 thousand, 12.9 at 140 thousand and 11.0 at 100 thousand: about a tenth
of a microsecond for each pixel it marches. A run with the cloud march turned off read 2.1 ms of
GPU time (marked spoiled by another process's seven cores, so it is a ceiling). The light store's
pass read 0.1 ms in the 60 frames a second rows; it redraws one of its four rows only when the
light has moved enough to see.

The final sketch's default page opened at High by its own calibration. The clouds' pass read 11.1
ms (median) and 12.4 ms at its longest, the whole frame 11.4 ms (median) and 18.2 ms at its
longest, and the page drew 299 frames in the 5 s, all within 18.66 ms. That reading is marked
spoiled by one other process at 1.03 cores (a bun process, on the CPU), while the GPU's own pass
spans stayed as stated. The 120 thousand pixel reading at load 7.2 in the table also held 60
frames a second.

The machine was shared with other work throughout, and the frame rate moved with it: the same
default page read 60.0 frames a second at load 9.3, and the three readings taken while other
browsers and the Metal compiler were busy read 43.5 to 55.4 at 100 thousand pixels and 53.0 at 120
thousand, with whole-frame GPU medians of 13.7 to 27.7 ms and pass spans of 16 to 39 ms that the
demo does not own (its copies and ambient occlusion spans wait on the same queue). Those readings
do not judge the demo. The 100 thousand pixel budget was chosen over 120 thousand for the extra
margin its default reading leaves (11.4 ms of a 16.7 ms frame against 13.2 ms).

### The causes

- **The blocks.** The cloud history stores the marched pixels of a frame and marches a share of them
  in turns while the clouds drift. A camera among the clouds marches every pixel, but when the wind
  stood still and only the sky's clock ticked, the layered sky's `way_to` returned a drift of zero:
  the history treated the frame as no movement and mixed blocks of the old shapes with the new. At
  60 times real speed and 2 to 5 frames a second, each frame changed the clouds by many minutes of
  their life. `way_to` now returns no drift when the computed drift is zero, so a frame whose shapes
  changed marches every pixel (`crates/null3d-render/src/cloud_history.rs`).
- **Still moved.** The cloud clock advanced by the timelapse's speed whatever the Movement slider
  held, so at still the towers kept growing and the fine detail kept boiling. The clock now advances
  by the timelapse's speed times a reshaping factor that is 0 at still and 1 from the gentler wind
  upward, so the opening wind keeps its speed. Still also stops the wind.
- **The off-colour patches.** The stored light held, in two channels, the shares of the sky's and the
  ground's light that reach each place through cloud, and the cloud's shading mixed its ambient
  light between 0.3 and 1 (sky) and 0.4 and 1 (ground) by those shares. The light's cells are
  128 x 128 across the store round the camera: 207 to 265 m near the eye, wider than the clouds'
  50 to 300 m lobes. A lobe therefore took the share of whichever cell it stood in, and flat patches
  of a lobe-sized tint showed against their neighbours, edged by the thin dark creases where two
  cells met. A second, smaller source was one extra density read 25 m from the point, which shaded
  the smallest lumps from a single lump's edge and greyed parts of sunlit faces. It also cost about
  half the cloud march. The ambient shares are now constants, 0.8 for the sky's light and 0.7 for
  the ground's: the ambient light falls on every point alike, and the march's own depth shades the
  folds.
- **The slider.** The timelapse slider ran from x10 to x600 with a default of x60. It now runs from
  x1 to x300, step 1, with marks at x1, x60, x150 and x300, and keeps its opening of x60.

### The look

At 1512 x 860 at High the held frame before the change draws the towers with mauve shaded sides,
cream lit tops and soft blue-grey patches across the shaded faces. After it the faces read much
brighter and flatter: mean red, green and blue rise from 140.0, 108.8 and 97.1 to 209.2, 165.7 and
125.2, and 75 per cent of the pixels move by more than 25 levels. The change is the shading, not the
pixel budget: the same held frame at full scale draws the same colours as at 100 thousand pixels
(mean difference 1.6 levels). Removing the read 25 m toward the light took away the shade that each
lump threw on the fold beside it, so the folds no longer separate and the shadows lose their mauve.
The picture is smoother and shows no off-colour patches, and it gives up most of the folds' shading.
The pixel budget then softens the edges: the live view draws the scene at 100 thousand pixels (419
x 238 on a 1512 x 860 window at High, a render scale of 0.277). The march fills the view and each
marched pixel costs about a tenth of a microsecond, so 60 frames a second leaves about 100 thousand
pixels for a frame of 16.7 ms; keeping the lump read would cost about half the march again. Whether
this trade keeps the look the owner expects is for the owner, with the before and after pictures.

## Decision

- **The pixel budget.** `CLOUD_PIXELS` is 60 thousand at Low, 90 thousand at Medium and 100 thousand
  at High and Ultra. The render scale is the square root of the budget over the canvas's pixels, at
  most 1 and at least 0.25, and the canvas is drawn at one device pixel per CSS pixel. The sketch
  recomputes it when the canvas changes. On a small canvas the scale is 1; the 320 x 180 held frame
  of the image tests draws at full scale on every preset.
- **The shading.** The stored light keeps the depth toward the stronger of the sun and the moon
  alone. `fs_light` draws that one march in place of nine, and the cloud takes constant ambient
  shares. `NEAR_READS` is 1 and the lump read is gone. `LEAST_SHADED` is 0.3.
- **The history.** A layered frame with no drift marches every pixel.
- **The controls.** Still holds the cloud clock and the wind; the timelapse runs x1 to x300 and
  opens at x60.

## Rejected

- **Keeping the full-scale picture.** At the 1.3 million scene pixels of a 1512 x 860 canvas at
  full scale the demo drew 12.7 frames a second, with a whole-frame GPU time of 141.8 ms and the
  clouds' pass at 67.1 ms: nine times what 60 frames a second leaves. At 3024 x 1720 it drew 5.1
  frames a second. No lowering of steps or shading the march measured came near that gap.
- **Ambient shares from the stored light.** The cells are wider than the lobes, so the shares tint
  whole lobes unevenly; a share at a finer cell would need a larger store or another march per lit
  point. The even shares keep the light smooth.
- **The light close by in two reads with the lump read.** The lump read cost about half the march
  and greyed the faces.
- **A timelapse of x10 to x600.** The owner asked for x1 to x300.

## Consequences

- The demo's live picture softens as described. On a 1512 x 860 window at High the scene draws at
  419 x 238.
- Ten pictures change on the real GPU: `clouds-layers`, `clouds-layers-sea`, `clouds-near-tower`,
  `mirror-clouds`, `mirror-clouds-water`, `mirror-clouds-drift`, `mirror-clouds-turn`,
  `cloud-shadows-layers` and `demo-sea-of-cloud` in each of the three GPU paths, and
  `cloud-shadows-valley` on WebGPU. The towers' shading changes in every picture of marched layered
  clouds. The SwiftShader references follow from CI. `cloud-shadows-valley`'s entry in
  `software-differences.ts` rises from 39.34 to 40.43 per cent, as SwiftShader draws flat clouds
  that stay as they were while the marched picture's shading moves.
- `crates/null3d-render/src/cloud_history.rs` gains a case; the core wasm stays within its budget
  (582,255 bytes of Brotli against 582,656).
- [D-586](D-586-stored-clouds.md) now describes the store without the shares, with one near read.
- Not measured: the production build's frame rate on this Mac; WebGL2's frame rate on a desktop; the
  SwiftShader pictures.

## Owner ruling

On 2026-01-02 the owner looked at the full-size pair pictures sea-of-cloud-before.png,
sea-of-cloud-after.png and sea-of-cloud-after-scale1.png in the coordinator's pairs folder
(`coord/pairs`, kept outside the repository) and accepted the softer High look. <!-- outside date -->
