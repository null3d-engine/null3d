# D-466: The volumetric clouds average their march over frames

Status: decided and built, for the cloud grain fix. The camera's clouds blend each frame's march
into a history and stop marching once it settles. The march reads the noise at the pixel's
footprint, and the flat layer fades the octaves that a pixel cannot resolve. Both widen a cloud's
edge by the detail they leave out.

While the clouds drift, each frame marches one block of pixels in 16 at least and moves the rest of
the history with the drift. [D-555](D-555-clouds-in-turns.md) holds that rule. The figures below, in
the summary too, come from its first form, which marched a quarter of the pixels.

Summary: Against a reference of 256 frames of 256 steps, the settled clouds differ by 0.34 levels
of 255 on WebGPU and 0.29 on WebGL2. Before the fix they differed by 2.80 and 2.84. A held
view's clouds then cost nothing, and a turning view's cost 2.7 ms on WebGPU's High at 1280 x 720,
against 1.2 ms before. Clouds that drift over a held view cost 0.85 ms.

## Question

How does the sky's volumetric cloud tier ([D-297](D-297-volumetric-clouds.md)) draw distant clouds
without grain at their soft edges? It must do so on WebGPU and WebGL2, with or without temporal
anti-aliasing, at a known cost.

## The cause

A report of a pool game's sky showed a still grain at the soft edges of distant clouds. It was
worst from 3 to 20 degrees above the horizon. Five things added to it:

- The march's per-pixel start hashed the float bits of the pixel's position, with the row's bits
  shifted over the column's. Neighbouring pixels share most of those bits, and the shift drops the
  row's exponent. The report measured the grain's correlation two pixels down at 0.27 and across at
  0.05.
- The start never changed between frames, so the grain stood still and no anti-aliasing removed it.
- Toward the horizon each ray crosses the slab at a long slant, so 32 steps leave each step long.
- The march read the noise's own voxels at every distance. Far away, a pixel spans many voxels,
  and one read of them changes from pixel to pixel.
- A cloud's soft edge and its silver lining turn small changes of the noise into large changes of
  light. The edge therefore shows the most grain.

## Rule

The report set the bar. On WebGPU and WebGL2, a held camera's settled clouds, over the band from 3
to 20 degrees above the horizon:

- differ from a reference by less than 2 levels of 255, as a root mean square. The reference
  averages 256 frames of a 256-step march;
- show fine detail at the clouds' soft edges at most 1.5 times that of the open sky;
- show the same correlation two pixels down as two pixels across, within 0.05.

A camera that turns must not smear or crawl. The per-pixel seed must differ for every pixel of a
2048 x 2048 target.

Clouds that drift at the default cloud speed under a still camera must cost no more than main's
march. That is 1.18 ms on WebGPU's High at 1280 x 720 on an Apple M5 Max. They must keep the
settled clouds' look: no grain at the soft edges, and no smear, lag or crawl.

Two of the report's measures fail the reference itself, so the test reads them as their intent asks.
Near the horizon the view flattens the clouds, so their edges run across the screen. The reference's
own fine detail therefore correlates 0.058 two pixels down and 0.488 across on WebGPU. On WebGL2 the
open sky carries less dither, and the reference's edges show 1.712 times its fine detail.
`tests/image/cloud-grain.spec.ts` therefore checks:

- the root mean square difference from the reference, under 2 levels;
- the ratio of fine detail at soft edges to open sky, at most 1.5. Where the reference's own ratio
  is higher, at most 5% above it;
- the fine detail at soft edges, at most 5% above the reference's;
- the correlations of the grain, the picture's fine detail less the reference's, within 0.05;
- just after the camera turns and stops, a difference from the settled view under 2 levels. The
  fine detail at soft edges then stays at most 1.5 times the reference's;
- just after the clouds drift at the default speed under the still camera, a difference from the
  settled view under 1 level. The drift runs forward, back and forward to where it started. The
  fine detail at soft edges then stays at most 1.1 times the reference's.

Fine detail is a pixel's luminance less the mean of its 3 x 3 neighbourhood. A soft edge is a pixel
where the reference's clouds change the clear sky by 5% to 50% of their largest change. Open sky is a
pixel where they change it by less than half a level.

## Data

The cloud grain test's scene, settled, over the band from 3 to 20 degrees above the horizon. Levels
are of 255. The grain is the picture's fine detail less the reference's.

| Measure | Old engine | Fixed engine | Reference | Device and browser |
| --- | --- | --- | --- | --- |
| Difference from the reference, WebGPU | 2.800 | 0.343 | 0 | Apple M5 Max, Chrome for Testing |
| Grain at soft edges, WebGPU | 3.153 | 0.362 | 0 | Apple M5 Max, Chrome for Testing |
| Fine detail, soft edges over open sky, WebGPU | 5.232x | 1.498x | 1.482x | Apple M5 Max, Chrome for Testing |
| Grain's correlation down and across, WebGPU | 0.202, 0.090 | 0.043, 0.045 | none | Apple M5 Max, Chrome for Testing |
| Difference from the reference, WebGL2 | 2.839 | 0.292 | 0 | Apple M5 Max, Chrome for Testing |
| Grain at soft edges, WebGL2 | 3.557 | 0.360 | 0 | Apple M5 Max, Chrome for Testing |
| Fine detail, soft edges over open sky, WebGL2 | 7.270x | 1.748x | 1.712x | Apple M5 Max, Chrome for Testing |
| Grain's correlation down and across, WebGL2 | 0.239, 0.030 | 0.048, 0.048 | none | Apple M5 Max, Chrome for Testing |

Just after the camera turns and stops, the fixed clouds differ from the settled view by 0.447 levels
on WebGPU and 0.428 on WebGL2. At half the render scale they differ from the reference by 1.482 and
1.283 levels, against 2.920 and 2.836 before.

The next table gives the drifting clouds just after 240 frames of drift at the default speed under
the still camera. The drift runs forward for a quarter of the frames, back for half and forward
again. The clouds move up to 0.44 pixels in a frame.

The march of every pixel keeps 4 frames. The march in turns marched a quarter of the pixels in each
frame when these figures were taken, and kept 16 marches of each pixel. It marches one block in 16
now ([D-555](D-555-clouds-in-turns.md)), and nobody has taken the figures again. Levels are of 255.

| Measure | March of every pixel | March in turns | Device and browser |
| --- | --- | --- | --- |
| Difference from the settled view, WebGPU | 0.405 | 0.426 | Apple M5 Max, Chrome for Testing |
| Fine detail at soft edges over the reference's, WebGPU | 1.10x | 1.05x | Apple M5 Max, Chrome for Testing |
| Grain at soft edges, WebGPU | 0.594 | 0.514 | Apple M5 Max, Chrome for Testing |
| Difference from the settled view, WebGL2 | 0.381 | 0.368 | Apple M5 Max, Chrome for Testing |
| Fine detail at soft edges over the reference's, WebGL2 | 1.12x | 1.04x | Apple M5 Max, Chrome for Testing |
| Grain at soft edges, WebGL2 | 0.580 | 0.475 | Apple M5 Max, Chrome for Testing |
| Difference from the settled view at half the scale, WebGPU and WebGL2 | 0.521, 0.514 | 0.471, 0.459 | Apple M5 Max, Chrome for Testing |

The drifted picture's difference from the settled view shows no blocks. Over the march's 8 x 8
blocks, the variance of its mean is 0.0094 on WebGPU and 0.0072 on WebGL2. Over blocks offset by
half a block, it is 0.0093 and 0.0076.

The clouds' cost, in ms per frame, on WebGPU's High at 1280 x 720 on the same device. It is the
frame's GPU time with clouds less the time without them. The fixed engine's figure is the mean of
two runs, which agree within 1%.

| Scene | Camera | Old engine | Fixed engine |
| --- | --- | --- | --- |
| Open sky | Held | 1.18 | 0.00 |
| Open sky | Turning | 1.18 | 2.69 |
| A wall over three quarters of the view | Held | 0.45 | 0.00 |
| A wall over three quarters of the view | Turning | 0.45 | 2.58 |
| Open sky | Held, clouds drifting | 1.18 | 0.85 |
| A wall over three quarters of the view | Held, clouds drifting | 0.45 | 0.74 |

Drifting clouds marched every pixel before the march in turns. They then cost 2.74 ms over the open
sky and 2.61 ms behind the wall, the turning figure.

The maps of the sky that light the scene and its reflections change the scenery they light. The
table gives each scene's mean change from main's picture, in the channel that moves most, with the
camera's clouds as the fix draws them.

| Scene | Maps of filtered noise, 16 steps | Maps of full detail, 16 steps | Maps of full detail, 256 steps |
| --- | --- | --- | --- |
| demo-instances, red | 7.71 | 5.09 | 5.44 |
| demo-time-of-day, red | 9.78 | 6.75 | 7.16 |
| demo-creek, blue | 3.46 | 3.45 | 3.66 |

How the data was produced: the cloud grain test writes each path's pictures and figures. The old
engine's figures come from main's build with the same page, against the fixed engine's reference.
The cost comes from the cloud cost test, with no other test browser running. The drift's figures
for the march of every pixel come from the grain fix's build with the same page. Each drifting cost
is the mean of two runs of the test's drifting state, which agree within 2%. The 1-minute load
stood from 2.1 to 7.9 as each page opened.

Each grain run settles its own reference. Two runs of the grain fix's build put the settled view
0.32 and 0.43 levels from it on WebGPU. So the drift's figures compare each run's drifted view
with that run's own settled view and reference.

Both tests run with `NULL3D_CLOUD_COST=1 bun run test:browser -- <spec>`, where the spec is
`cloud-grain.spec.ts` or `cloud-cost.spec.ts`. The maps' figures come from `bun run test:images` on
the three scenes. Each run changed the maps' steps or noise.

## Look

The fixed clouds look better. Their soft edges carry no grain, and the settled clouds match the
reference within half a level. The grain test writes the settled view, the view just after a turn
and the reference to `test-results/cloud-grain` for each path. The `cloud-grain` image test keeps a
held frame of the same scene as a reference picture on each path.

Scenes lit by a sky of marched clouds draw darker, by 3 to 7 levels where the sky lights most. A map
of 256 steps draws them darker still, so the fixed maps stand nearer the true light than main's did.

## Decision

- **The seed.** The start reads `pixel_hash`, a PCG hash of the pixel's 16-bit column and row
  packed into one integer. It is a bijection on those integers, so every pixel of a 2048 x 2048
  target gets its own value. `tests/lib/shader-library.test.ts` checks that.
- **The start.** A six-level ordered pattern, turned per square by the hash, spreads the starts
  evenly over each square of pixels. Each frame moves every start by the golden ratio's share of a
  step, so the frames' starts cover the step evenly.
- **The steps.** A ray's step count grows as its slant lengthens toward the horizon, up to twice
  the preset's steps. [D-585](D-585-heaped-clouds.md) raised that to 128 steps for High and Ultra. Each step adds the light that its length can hold, so few steps and many
  converge on the same clouds.
- **The history.** A full-screen step before the camera's opaque pass blends the frame's march into
  one of two histories. It finds the last frame's pixel by direction, since the clouds stand at the
  sky's distance. A still view averages its frames evenly and stops marching after 64. A camera
  that turns or flies marches in turns ([D-555](D-555-clouds-in-turns.md)).
- **A new history.** Layered clouds start the history again at every change of their settings. The
  flat keys do so after clouds that kept their settings for more than four frames, still or
  drifting. Where their settings change in most frames, they march every pixel, and after the first
  change keep three quarters of the history. Drifting clouds never settle. A frame that draws nothing, as a frame that
  only loads, leaves the history as it was.
- **The camera's height.** The physical sky's tables light the clouds as the camera's height sees
  them. The step reads the height that the last frame drew the tables for, since it runs before the
  frame records them. The short steps of a climbing camera's tables keep the history, while a long
  jump starts it again.
- **Drifting clouds.** A sketch that moves the sky's time moves the clouds by the time times the
  speed, at every height of the slab. The history finds the last frame's clouds in the direction
  that the drift leads back to, along the flat layer's place `d.xz / d.y`. That holds exactly at
  the layer's plane, in the middle of the slab, and nearly so above and below it.
- **Drift in turns.** While the clouds drift, each frame marches some 8 x 8 blocks of each square
  of four blocks a side, in an order that a hash of the square turns. The other pixels keep their
  history, moved with the drift. Under a still view each pixel of the flat keys' clouds
  averages up to 16 of its marches, and one of layered clouds keeps the newest.
  [D-555](D-555-clouds-in-turns.md) sets how many blocks a frame marches and how far the clouds may
  move before the history starts again. It replaces the first form of this rule, which marched a
  quarter of the pixels under a drift of up to a pixel in a frame, and every pixel past that.
- **Mirrors.** The first two planar reflections keep histories of their own, at the size of their
  pictures. A mirror sees the same clouds in the directions that it shows, so its step takes the
  matrix of those directions and the camera's drift. It steps only in the frames that draw it, and
  follows the rules of D-555 from one of them to the next. Each history holds two half-float
  targets: 21 MB for a mirror at half of a 3024 x 1720 canvas.
- **Other views.** A probe's capture, a scene pass, a third mirror and an orthographic camera's
  mirror march every frame, without the history.
- **WebGL2.** WebGL2 gives uniform blocks only the binding points below 24, and the first two bind
  groups take them all. The step's block sits in the third group, so the WebGL2 build reads it as a
  texture, which the backend copies from the block. WebGL2 also draws a smaller frame into the last
  rows of its targets, so the step places the drawn corner on each path.
- **The place in the pixel.** Each frame's ray passes through the middle of another cell of an 8 x
  8 grid in the pixel. Every run of 64 frames visits each cell once. A hash of the pixel turns the
  order, so the settled average covers the pixel's area evenly.
- **The rounding.** The history keeps half floats. The step rounds each value at random to the
  half float below or above it, in proportion to its distance from each. The GPU then stores it
  exactly, and light past the largest half float stores as that, not as infinity.
- **The detail.** The noise field has a level for each halving of its side. At each step the march
  reads the level whose voxels match half the pixel's footprint there. The frames' places in the
  pixel blend the rest.
- **The flat layer.** It fades each octave of its noise as the pixel grows past half a cell.
- **The edge.** Averaged noise loses its peaks, so fewer values pass the coverage's threshold, and
  distant clouds thin out. Each cloud's soft edge therefore widens by the variance that the pixel
  leaves out. The field's variance per level and the flat noise's variance are constants in the
  shaders, and renderer tests recompute both from the noise.
- **The maps that light the scene.** The maps of the sky for the scene's light and reflections march
  at the field's full detail. Each texel starts at its own share of a step, by the camera's pattern.
  Main's maps started a whole column of texels at one place, and each step added more light than it
  can hold.
- **Main's maps, measured.** Together those two faults lit the three scenes 3.7 to 7.2 levels
  brighter than maps of 256 steps.
- **The reference.** A development build's `?cloud-reference` marches 256 steps through a new place
  in the pixel each frame, at the noise's full detail, and averages 256 frames.

Rejected:

- **Temporal anti-aliasing alone.** It is off on many pages, and the report asked for clean clouds
  without it.
- **More steps alone.** Steps shorten the slant's gaps but leave the far noise's aliasing.
- **A blue-noise texture for the start.** It needs a file and a texture binding. The ordered pattern
  with the hash gives the same even spread from arithmetic.
- **Filtered noise without the edge's widening.** Distant clouds thin out: below 3 degrees the
  picture stood 9.3 levels brighter than the reference, where the dark clouds went missing.
- **The noise at the whole footprint, from the pixel's center.** It passes, but the settled clouds
  stand softer than the reference along the view, and their difference correlates across.
- **A march of every pixel under drifting clouds.** It costs what a turn costs in every frame.
- **A full march in one frame of four under drifting clouds.** It costs as much on average as the
  march in turns, but one frame in four takes the whole march, so the frame time jumps.
- **More than 16 marches of each pixel under drifting clouds.** The drift moves the history
  exactly only at the layer's plane. Clouds at the slab's floor and ceiling move by up to half as
  much again, and a history that averages more marches lags them further. The same holds for a
  camera that flies, so [D-555](D-555-clouds-in-turns.md) lets a flight keep one or two marches of
  each pixel and bounds the pixels that the clouds cross in a round of turns.
- **Filtered noise in the maps that light the scene.** A coarse level's even haze lets less light
  through than the clouds' gaps do. Two of the three scenes stood 2.3 and 2.6 levels darker than with
  maps of 256 steps.
- **The GPU's own rounding of the history.** A Mac's GPU rounds a half float one way. A long average
  of small steps drifts with it: 64 frames settled half a level darker than the reference in the band.
- **One place in the pixel for every pixel in a frame.** By arithmetic, the mean of any 64 frames
  of the R2 sequence misses the middle of the pixel by about 0.015 of a pixel. The whole settled
  picture shifts with it, and the grid has no such shift. The measured figures did not tell the two
  apart, because the rounding's drift was larger.

## Consequences

- The camera's clouds cost a full-screen step while they settle, a share of it while the camera
  moves or the clouds drift, and almost nothing once a still view settles. Hold mode draws one
  frame. The held pictures of the cloud tests therefore show the first frame's march, with one place in each pixel and one start.
- Drifting clouds never settle. They march some of the pixels in each frame, and every other pixel
  takes the full-screen step's read of the history ([D-555](D-555-clouds-in-turns.md)).
- Each step adds only the light its length can hold, so 32 and 48 steps draw nearly the same clouds.
  The steps test's floors fell to half of the new figures, a mean of 0.0003 per channel. A page drawn
  twice gives the same pixels, so the floors still catch an Ultra tier that draws High's march.
- The cloud and sky pictures, and the demos whose skies draw clouds, were drawn again. Scenes lit
  by a sky of marched clouds draw 3 to 7 levels darker where the sky lights most.
- `?cloud-reference` is a development switch: [Debugging](../../docs/guides/debugging.md) lists
  it, and the engine's production build drops it.
- The WebGL2 builds of the cloud shaders now carry the `WEBGL2` define. They need it for GL's
  bottom-up rows, which the history's reads follow.
