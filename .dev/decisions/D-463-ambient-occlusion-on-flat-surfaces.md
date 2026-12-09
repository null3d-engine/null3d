# D-463: Ambient occlusion on flat surfaces

Status: decided and built: the horizon search of ambient occlusion reads each sample's depth along the searching texel's depth slope. Found in the time-of-day demo.

Summary: The horizon search now predicts each sample's depth along the surface's slope, as contact shadows do, instead of reading its half-size texel's one depth, which made flat surfaces occlude themselves. That false occlusion veiled floors and walls, and it moved with the render scale: the time-of-day demo's far sea jumped by up to 7.75 levels of 255 in one frame, against 0.41 now, at the same GPU time.

## Question

The time-of-day demo recorded frame by frame showed a full-width band of far sea, y 450 to 540 of 1080, darken by 7.75 levels in one frame at about hour 18.35, and brighten by 5.09 at hour 18.0. Its edges were screen rows, so the band was a range of depth along the view. It lay past the sun's 60 m shadow distance, so the cascades could not draw it. What makes it, and what fixes it without losing an effect?

## What causes it

- The hour does not. A recording that skipped straight to 8.2 s scene time showed the band already in its later state at 8.3 s. The recorder steps the scene's clock, but the frame-budget governor judges real frame times, and a captured frame waits for a screenshot. Logging `quality.renderScale` and `quality.governor` every frame in the same take showed the render scale step from 1 to 0.95 at 4.90 s, to 0.90 at 6.65 s and to 0.85 at 8.4167 s, with no other step. The band jumps landed one captured frame after each of them (-0.42, +5.09, -7.75 levels). The hours matched only because the recorder paces every take the same.
- Ambient occlusion makes the band. With the render scale held at 1, the governor stepped the far cascades instead, and the band did not jump. When it then dropped ambient occlusion, the band rose 7.18 levels in one frame while the sea below it moved 0.32. With the hour held at 18.35 and the scale forced in turns: ambient occlusion darkened the sea from the horizon down to y 545 at a scale of 0.85, and only down to y 447 at 0.90.
- The horizon search reads the depth of the texel under each sample at the sample's own place on the screen (three.js's GTAO does the same with a full-size depth). Our copy is half size and holds the depth of one pixel per texel, sample 0 under MSAA. On a level surface 8 m below a camera, depth changes by about 1.3 m per texel at 80 m and 5 m at 240 m. A sample read at its texel's depth then lies off the surface, and half of those lie toward the camera, where they raise the horizon. A model of the search on the CPU (exact depths: no occlusion; texel depths: 15% occlusion up to the horizon) agrees. Which rows the lifted samples reach before the thickness test drops them depends on the texels' size, so the band moved with the render scale.
- Every flat surface took some of the same false occlusion, not only grazing ones. In the ambient occlusion test scene, a floor and a wall with shapes on them, it darkened most of the floor and the wall evenly, and more at a lower ambient occlusion scale, where the texels are larger.

## Rule

- No false occlusion on a flat surface, at any render scale.
- Keep the occlusion of real creases and contacts as three.js's GTAOPass draws them, and keep the technique's look elsewhere.
- No undefined slope at any picture size, down to one pixel across or down.
- No new pass or texture, and no cost that the GPU timer can tell from noise in the frame's time.

## Options

| Option | Verdict |
| --- | --- |
| Turn ambient occlusion off in the demo, or fade it with distance | Rejected. It drops the effect to hide an engine fault, and any level ground at a distance has the same fault. |
| Hold the render scale | Rejected. The governor needs it, and the false occlusion stays, only steady. |
| Read the depth at the texel's own point (`texel_uv`) instead of the sample's place | Rejected. The sample leaves the search's line, and a flat surface then occludes itself from the side. |
| A full-size depth copy | Rejected. Four times the copy's memory and reads, and it only halves the error. |
| The depth at the sample's place, predicted along the searching texel's depth slope | Chosen. Depth values change linearly across the screen over a flat surface, so the surface's own samples land on it. A sample on another surface moves by at most one texel's worth of the slope. Contact shadows use the same prediction (D-135), and now share the one slope that each texel computes. |

## Data

The band is the mean luma (0 to 255) of x 0 to 500, y 450 to 540 of each frame; "below" is y 565 to 600. Frame-exact recordings: `record-exact-sweep.ts`, the time-of-day demo at `?preset=high`, 1920 x 1080, installed Chrome headless on WebGPU, Apple M-series GPU (`apple metal-3`), 2 drawn frames per captured frame, 189 frames from scene time 3.83 s, with the sky set once so that sky map refreshes do not move the sea (the demo's other settings follow the hour each frame). Engine: origin/main `8eb01afc9`, then the same tree with the fix in `ao.wgsl`. The recordings step their own clock, so the pictures do not depend on load.

| Measure | Before | After |
| --- | --- | --- |
| Largest band step in one frame | -7.75 (frame 135, scale 0.90 to 0.85) | 0.41 (frame 3) |
| Band step at the scale step 0.95 to 0.90 (frame 82) | +5.09 | -0.21, as its neighbors |
| Band step at the scale step 1 to 0.95 (frame 30) | -0.42 | -0.06 |
| Band steps over 1 level | 2 | 0 |
| Median band step | 0.17 | 0.16 |
| Ambient occlusion's darkening of the sea, y 450 to 540, hour held at 18.35, scale 0.85 | -3.7 levels | none over 0.2 |
| The same at scale 0.90 | none in y 450 to 540, -0.6 to -3.0 in y 410 to 445 | none over 0.2 |

The ambient occlusion test scene, `tests/pages/sketches/ao-sketch.ts`, as the picture tests draw it on the same Mac's GPU on WebGPU, 640 x 360, against its own picture with ambient occlusion off. Both builds drew each picture twice, alike to the pixel. The other two paths give figures within 0.5 points of these.

| Picture | Pixels darkened by 5 levels or more, before | After | Mean darkening, before | After |
| --- | --- | --- | --- | --- |
| `ao-default` | 2.3% | 2.0% | 0.38 | 0.30 |
| `ao-wide`, a wider search | 16.3% | 3.5% | 2.32 | 0.56 |
| `ao-scale-50`, ambient occlusion at half the render size | 41.0% | 4.0% | 4.77 | 0.69 |
| `ao-quarter`, at a quarter | 31.6% | 4.0% | 3.79 | 0.60 |

After the fix the scene's occlusion is about the same at every ambient occlusion scale and search width, as it should be. Before it, the share grew tenfold from full size to half size.

GPU time, from `engine.measure(5)` three times per page, three rounds that alternate origin/main's `ao.wgsl` and the fixed one in the same tree, the live demo at `?preset=high&bench` with `quality.set({ governor: false })`, the same Chrome and GPU, a 5-minute load of 6 to 16:

| Measure | Before | After |
| --- | --- | --- |
| Frame rate at the 60 Hz cap | 60.0 (59.8 to 60.0) | 60.0 (59.8 to 60.0) |
| GPU time per frame, frame cap off | 2.06 ms (1.94 to 4.22) | 2.06 ms (1.80 to 2.15) |
| The horizon step, frame cap off | 0.391 ms (0.359 to 0.766) | 0.408 ms (0.327 to 0.420) |
| Frames per second, frame cap off | 567 (347 to 591) | 567 (562 to 591) |

The horizon step costs about 0.02 ms more, within the spread of its runs, and the frame's GPU time does not change. At the 60 Hz cap the GPU's clock changes from run to run, so the GPU times there spread from 3.1 to 6.0 ms either way and compare nothing. Runs with the governor on compare nothing either: it set another render scale in different runs.

## Look

The far sea keeps the sky's even light, with no band that comes and goes. Difference pictures of ambient occlusion on and off, at a render scale of 0.85, show the house's base, the roof's eaves and the boulders' contacts, and no occlusion over the open sea: within 0.2 levels, ambient occlusion leaves every row of the open sea as it is without it, at scales 0.85 and 0.90. In the test scene, no even gray lies over the floor and the wall. The dark rims at the shapes' bases, the crease under the wall and the shade between the shapes stay. The demos are lighter where they have open flat ground: 54% of the time-of-day demo's held picture by a mean of 5 levels, and 6% of the decals demo's street.

Contacts, in the test scene at 640 x 360 without antialiasing, on a Mac with an Apple GPU on WebGPU: the mean share of light that ambient occlusion takes from the line where the large sphere meets the floor (x 318 to 354, y 198 to 205), and from open floor (x 250 to 500, y 250 to 290) and open wall (x 220 to 520, y 15 to 80). three.js's figures come from its GTAOPass twin of the scene (`bench/pages/threejs/ao.ts`). "Search alone" is the horizon step's own occlusion, with the denoise left out of the build.

| Build | `ao-wide` contact | `ao-default` contact | `ao-wide` open floor and wall |
| --- | --- | --- | --- |
| three.js | 14.3% | 8.6% | 0.0% |
| Sample depths from the texel alone, search alone | 20.3% | 12.1% | 0.7% |
| Sample depths from the texel alone, with the denoise | 15.5% | 7.4% | 0.7 to 0.8% |
| Sample depths along the slope, search alone | 13.0% | 9.3% | 0.0% |
| Sample depths along the slope, with the denoise | 8.6% | 5.6% | 0.0% |

The search keeps a round contact's shade near three.js's. The denoise takes about a third of it, with either search. With the old search, the false occlusion that it added made up the loss. The denoise's share is a matter of the denoise, not of the search. Two ways to keep sphere samples off the searching surface's slope, which a review suggested, moved the contact by 0.3 points at most. One way kept the prediction only for samples within a quarter, a tenth, a half or one and a half of a texel's depth step of the searching texel's plane. The other used a tolerance of 0.1% of the depth. `tests/image/ao-shade.spec.ts` holds the contact and the open floor and wall within bounds on every tier: with the blur that D-462 records, the contact keeps 5.8% to 6.1% and 9.5% to 10.0% on a Mac with an Apple GPU, where three.js darkens it by 8.6% and 14.3%, so the shipped look is about two thirds of three.js's there.

## Decision

`surface_under` in `crates/null3d-shaders/wgsl/ao.wgsl` takes the searching texel's depth slope (`depth_slope`) and predicts each sample's depth at its own place from the depth that its texel holds. The horizon step computes the slope once and passes it to the search and to the contact shadows' march. The far plane's depth stays as the copy holds it.

`depth_slope` takes, on each axis, the neighbour whose depth lies nearer, and divides by the distance to that neighbour's pixel. At the corner's edges it takes the neighbour inside the corner, as the rebuilt normal does: the depth copy clamps reads to the corner, so a neighbour outside reads the edge texel's own depth and stands for the edge texel's own pixel, which leaves no distance to divide by. A corner one texel across or down, as a picture one or two pixels wide or high gives, has no neighbour on that axis, and its slope along it is 0. Without that guard the slope divided 0 by 0, and SwiftShader's WebGL2 darkened a picture 160 x 2 pixels by up to 77 levels.

The rebuilt normal takes the cross product of the depth differences to its neighbours, so such a corner left it no direction either, and a picture one or two pixels wide or high darkened by up to 177 levels on every path. The horizon step now keeps the light where the steps' corner is narrower than two texels, as the far plane does, and `rebuilt_normal` keeps a defined normal when its cross product has no length. The corner guard's branch runs only at a corner one texel across, so no other picture moves.

## Consequences

- docs/concepts/post-processing.md says, under how ambient occlusion draws, that samples follow the surface's slope, so a flat surface does not hide itself at any render scale.
- The real-GPU pictures (a Mac with an Apple GPU) of `ao-wide`, which `ao-identity-effect` and `ao-prepass-color-clear` share, and of the decals demo on WebGPU moved past their tolerance and are drawn again. The other ambient occlusion pictures moved within it.
- `tests/image/ao-shade.spec.ts` measures ambient occlusion against the scene without it on every tier: dark dots at the image's edges (D-21), the open floor and wall at the full and the scaled render sizes, the large sphere's contact, the wall's dots beside the shapes and the bar's front, and pictures one or two pixels wide or high.
- A frame-by-frame recording of a live page runs the frame-budget governor on its real frame times. Its render-scale steps show as one-frame jumps that line up with whatever the scene does at that moment, which hid this cause behind the hour. docs/guides/testing.md, which already says to turn the governor off for captures, now says so, and the develop skill's troubleshooting table has a row for it.
