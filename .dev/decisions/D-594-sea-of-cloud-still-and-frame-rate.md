# D-594: The sea-of-cloud clouds hold still at still and keep 60 frames a second

Status: decided and built. The owner accepted the softer render size at High and approved the
corrected shading on the new pair. The SwiftShader pictures await a CI run. Measured on an Apple M3
Max in Chrome.

Summary: The sea-of-cloud demo drew 2.1 frames a second at High on the desktop Mac and showed blocky
clouds, soft off-colour patches on their faces and shapes that kept changing at still. It now holds
60 frames a second at High: the sketch keeps the scene within 100 thousand pixels at one device pixel
per CSS pixel, the clouds take even shares of the sky's and the ground's light in place of the
stored cells' shares, and the light store draws one depth march in place of nine. The lower pixel
budget softens the edges, and the shading stays within a few levels of the old picture (mean red,
green and blue 144.8, 114.2 and 102.5 against 140.0, 108.8 and 97.1). The owner accepted the softer
render size and approved the corrected shading. At still the clouds hold their shapes, the Timelapse
slider runs x1 to x300, and a history frame that sees only a tick of the sky's clock marches every
pixel.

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
- No test wait, tolerance or CI limit is raised, with one recorded exception: the SwiftShader-to-
  real-GPU difference of `cloud-shadows-valley` that `software-differences.ts` keeps as data.
  SwiftShader draws the flat cloud layer there and its picture is unchanged, while the marched
  picture moved from 39.34 to 40.41 per cent away from it, so the entry's allowance goes from 40
  to 41: at 40 the reference check fails with the measured 40.41 per cent.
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
| Final sketch, 100 thousand pixels | 7.6 | 1512 x 860 | 0.277 | 100 k | 60.0 | 12.5, 15.9 |
| Final sketch, 100 thousand pixels | 7.5 | 1512 x 860 | 0.277 | 100 k | 60.0 | 11.3, 13.8 |
| Final sketch, 120 thousand pixels | 8.4 | 1512 x 860 | 0.304 | 120 k | 59.4 | 12.6, 19.4 |
| Final sketch, 120 thousand pixels | 9.3 | 1512 x 860 | 0.304 | 120 k | 55.6 | 23.8, 32.8 |
| Final sketch, no pixel budget | 10.5 | 1512 x 860 | 1 | 1.3 M | 13.9 | 133.6, 143.1 |

The budget sweep rows ran the sketch with the canvas capped at one device pixel per CSS pixel and a
single budget in place of the preset's, one run each, before the light store was corrected. The
clouds' pass reads 27.2 ms at 360 thousand pixels, 19.5 at 200 thousand, 12.9 at 140 thousand and
11.0 at 100 thousand: about a tenth of a microsecond for each pixel it marches. A run with the cloud
march turned off read 2.1 ms of GPU time (marked spoiled by another process's seven cores, so it is
a ceiling). The light store's pass read 0.1 ms in those 60 frames a second rows; it redraws one of
its four rows only when the light has moved enough to see, and each row is eight tiles.

The final sketch rows ran with the corrected store, which draws the eight tiles of each row it
names. At 100 thousand pixels, with the page opened at High: the two 5 s readings drew 299 frames
each, every one within 18.69 ms, with the whole frame at 12.5 and 11.3 ms median (p95 15.9 and 13.8
ms, longest 16.3 and 16.5 ms). The clouds' pass read 11.0 and 9.9 ms, and the light
store's 0.3 and 0.4 ms. Both readings are clean. At 120 thousand pixels the readings drew 59.4
frames a second at load 8.4 (296 frames, one of 33 ms; whole frame 12.6 ms) and 55.6 at load 9.3
(whole frame 23.8 ms, inflated while the machine was busy). At full scale, with no pixel budget,
the demo drew 13.9 frames a second at load 10.5: whole-frame GPU 133.6 ms, the clouds' pass 69.5 ms
and the light store's 45.8 ms, since at that frame rate the sky's clock has moved far enough for
every light draw to be a full redraw.

The readings before the store was corrected are not the corrected build's: that build's
per-slice vertex shader drew one tile for each of the first four slices, all in row 0, while the
draw named rows, and it gave 11.4 ms at 100 thousand pixels and 60.0 frames a second at 120
thousand pixels at load 7.2.

The machine was shared with other work throughout, and the frame rate moved with it. The 100
thousand pixel budget was chosen over 120 thousand for the margin its readings leave (11.3 to 12.5
ms of a 16.7 ms frame against 12.6 to 23.8 ms).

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
  folds. With every slice of the store drawn, these two changes leave the picture a few levels
  brighter; they do not account for the much larger brightening of the earlier build below.
- **The slider.** The timelapse slider ran from x10 to x600 with a default of x60. It now runs from
  x1 to x300, step 1, with marks at x1, x60, x150 and x300, and keeps its opening of x60.

### The look

With the store corrected, the held frame at 1512 x 860 at High moves little from the old picture:
mean red, green and blue go from 140.0, 108.8 and 97.1 to 144.8, 114.2 and 102.5 (mean luma 114.6
to 119.9), the mean absolute difference is 6.3 levels of 255, 37.3 per cent of the pixels move by
more than 8 levels and 3.1 per cent by more than 25 levels. The same held frame at full scale draws
the same colours as at 100 thousand pixels (mean difference 1.2 levels), so the visible change is
the softness of the render scale: 419 x 238 on a 1512 x 860 window at High, a render scale of
0.277. The faces shade smoothly without the grey and blue-grey patches, and the picture is a few
levels brighter: the ambient shares no longer darken the folds, and the removed lump read no
longer throws the smallest lumps' shade. Together they account for the shift of about five levels.
On the 320 x 180 test pictures the nine redrawn tests' references move from a mean absolute
difference of 1.5 to 5.8 levels per picture, with 0.3 to 3.6 per cent of pixels past 25 levels;
`demo-sea-of-cloud` moves most, its mean red, green and blue higher by 4.7, 5.3 and 5.4 levels.
`cloud-shadows-layers` moved one mean level from the base picture and does not move between the
two builds.

An earlier build of this change wrote only the first four of the store's 32 slices, so the far
depth of most cloud heights read zero and the clouds came out far brighter and flatter (mean red,
green and blue 209.2, 165.7 and 125.2, 75 per cent of pixels past 25 levels). That fault, not the
removed lump read, was the larger cause of the bright, flat picture in the first pair. The
corrected store draws the eight tiles of each row it names, and the pair pictures outside the
repository and the references come from that build.

## Decision

- **The pixel budget.** `CLOUD_PIXELS` is 60 thousand at Low, 90 thousand at Medium and 100 thousand
  at High and Ultra. The render scale is the square root of the budget over the canvas's pixels, at
  most 1 and at least 0.25, and the canvas is drawn at one device pixel per CSS pixel. The sketch
  recomputes it when the canvas changes. On a small canvas the scale is 1; the 320 x 180 held frame
  of the image tests draws at full scale on every preset.
- **The shading.** The stored light keeps the depth toward the stronger of the sun and the moon
  alone. `fs_light` draws that one march in place of nine, and the cloud takes constant ambient
  shares. `NEAR_READS` is 1 and the lump read is gone. `LEAST_SHADED` is 0.3. The light's vertex
  shader draws one 128-texel tile for each slice, so the renderer draws a row of eight tiles (48
  vertices) for each row it names, and every one of the 32 slices is written.
- **The history.** A layered frame with no drift marches every pixel.
- **The controls.** Still holds the cloud clock and the wind; the timelapse runs x1 to x300 and
  opens at x60.

## Rejected

- **Keeping the full-scale picture.** At the 1.3 million scene pixels of a 1512 x 860 canvas at
  full scale the demo drew 13.9 frames a second, with a whole-frame GPU time of 133.6 ms, the
  clouds' pass at 69.5 ms and the light store's at 45.8 ms: eight times what 60 frames a second
  leaves. At 3024 x 1720 it drew 5.1 frames a second. No lowering of steps or shading the march
  measured came near that gap.
- **Ambient shares from the stored light.** The cells are wider than the lobes, so the shares tint
  whole lobes unevenly; a share at a finer cell would need a larger store or another march per lit
  point. The even shares keep the light smooth.
- **The light close by in two reads with the lump read.** The lump read cost about half the march
  and greyed the faces.
- **One tile for each six vertices with a draw that names a row.** An earlier build paired a
  per-slice vertex shader with the renderer's row draws, so a full redraw wrote four slices of 32
  and the clouds lost the stored shade at most heights. The renderer now draws every column of
  each row it names.
- **A timelapse of x10 to x600.** The owner asked for x1 to x300.

## Consequences

- The demo's live picture softens as described. On a 1512 x 860 window at High the scene draws at
  419 x 238.
- Nine pictures change on the real GPU: `clouds-layers`, `clouds-layers-sea`, `clouds-near-tower`,
  `mirror-clouds`, `mirror-clouds-water`, `mirror-clouds-drift`, `mirror-clouds-turn` and
  `demo-sea-of-cloud` in each of the three GPU paths, and `cloud-shadows-valley` on WebGPU. The
  shading changes in the pictures whose clouds rise into the store's heights and are lit through
  it. All ten tests have SwiftShader references, 24 files: nine tests draw marched clouds on
  SwiftShader (23 files) and their pictures are owed to CI's next drawn run; `cloud-shadows-valley`
  draws the flat layer on SwiftShader and its picture does not move. Its entry in
  `software-differences.ts` moves from 39.34 to 40.41 per cent, and its allowance from 40 to 41.
- `cloud-shadows-layers` draws one cumulus layer at 500 to 800 m with its towers off, seen from
  above; the stored light's far read, at a point already above that low top, is near zero in both
  builds, so its picture does not move. Its three real-GPU references, redrawn from the corrected
  build, are byte-identical to the earlier ones, and it moved one mean level from the base
  picture. Its three SwiftShader references are among the 23 owed.
- The docs screenshots `api/scene/cloud-shadows` and `index/showcase-island` are redrawn, the first
  with the screenshot tool and the second at High on the examples page, as the Island showcase
  draws the sky's layered clouds. `guides/multiple-views/picture-in-picture` lists
  `examples/demos.ts` among its sources and shows no cloud scene; its picture holds.
- `crates/null3d-render/src/cloud_history.rs` gains a case; the core wasm stays within its budget
  (582,255 bytes of Brotli against 582,656).
- [D-586](D-586-stored-clouds.md) now describes the store without the shares, with one near read.
- Not measured: the production build's frame rate on this computer; WebGL2's frame rate on a desktop; the
  SwiftShader pictures.

## Owner ruling

On 2027-01-02 the owner looked at the full-size pair pictures sea-of-cloud-before.png,
sea-of-cloud-after.png and sea-of-cloud-after-scale1.png in the coordinator's pairs folder
(`coord/pairs`, kept outside the repository) and accepted the softer High look. <!-- outside date -->

That ruling covers the render-size softness only. The pictures the owner saw then came from a build
whose light store wrote four slices of 32, which made the clouds far brighter and flatter than the
shader intends. The pair pictures were then redone from the corrected store, which keeps the mauve
shadows and the folds' shape, and the owner ruled on them separately.

On 2027-01-02 the owner looked at the corrected pair, sea-of-cloud-before.png,
sea-of-cloud-after.png, sea-of-cloud-after-scale1.png and their close-up crops in the
coordinator's pairs folder (kept outside the repository), and said the volumetric clouds look
good: the corrected shading is approved. Its held frame at High reads mean red, green and blue
144.8, 114.2 and 102.5 against 140.0, 108.8 and 97.1 before, a mean difference of 6.3 levels; the
rest of the change is the softer render size at 100 thousand pixels. <!-- outside date -->
