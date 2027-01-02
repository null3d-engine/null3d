# D-586: The layered clouds' towers are heaps of bubbles, and their light is stored

Status: decided and built on WebGPU and WebGL2, for the layered clouds on every preset that marches
them. Measured on an Apple M5 Max.

Summary: A texture drawn once holds the shapes of the towers: stacks of round bubbles that swell and
shrink. A second part of the texture holds the light round the camera, so a lit point reads it once
instead of marching toward the light. In the views of the test program, the share of the noise reads
that the light takes falls by a fifth to a half, and a tower now shades the clouds beside it.

## Question

How do the towers of the layered clouds get the heaped heads of a real cumulus, and how does the march
pay less for their light, on WebGPU and WebGL2, without a new setting?

## Rule

- The owner asked for both changes, and accepts some extra GPU time for the better look. The stored
  light should win some of it back.
- Low and Medium keep their pictures. They draw the layers' planes and make no store.
- The settings of the layers keep their names, ranges and meaning.
- No shader gets a new binding. WebGL2's second bind group has no free slot.

## Data

The figures come from the WebGL2 shader, compiled for the CPU and drawn at 480 x 270 with 32 steps.
They count work. The GPU times stand below. The first two columns are the reads of the noise field for each
pixel, with the light's own share in brackets. The last is the reads of the stored texture, which is
flat and costs less for each read than the noise field.

| View | [D-585](D-585-heaped-clouds.md) | This march | Reads of the store |
| --- | --- | --- | --- |
| Near a tower | 104 (20) | 108 (14) | 153 |
| Over a deck from 3 km up | 257 (122) | 196 (63) | 73 |
| From the ground | 97 (24) | 82 (12) | 27 |
| The Sea of Cloud demo at sunset | 400 (119) | 347 (61) | 187 |
| The demo at 16:30 | 370 (89) | 346 (60) | 187 |
| The demo at noon | 354 (73) | 344 (58) | 187 |

The towers are larger now, so more of each view is cloud.

A whole draw of the stored light reads the noise 6 to 25 million times, by the number of layers and
towers. That is 46 to 193 reads for each pixel of these small pictures, and 3 to 12 for each pixel at
1920 x 1080. A slow change draws a quarter of it in a frame, and a still sky draws none.
At 1920 x 1080, where drifting clouds march a sixteenth of the pixels in a frame, a quarter adds 12 to 48
reads to each marched pixel. A light that moves fast, as in a day of a minute, pays that in every frame, which
takes back most of the gain there. The bubbles
take about a second on four CPU threads, once.

An Apple M5 Max drew these views at 1920 x 1080. Each cell gives the mean time of a frame in
milliseconds, before this change and with it.

| View | WebGPU High | WebGPU Ultra | WebGL2 High | WebGL2 Ultra |
| --- | --- | --- | --- | --- |
| The Sea of Cloud demo at sunset | 95 to 74 | 109 to 82 | 99 to 74 | 103 to 70 |
| The demo at noon | 101 to 77 | 101 to 76 | 88 to 69 | 87 to 63 |
| The demo, a day in one minute | 92 to 71 | 98 to 71 | 90 to 66 | 90 to 65 |
| Near a tower, a still view | 1.18 to 1.18 | 1.07 to 1.08 | 1.25 to 1.26 | 3.85 to 3.91 |

The three heavy views take 21 to 32% less time. The still view draws from its history, so it costs the
same. The figures near a tower come from a build just before the change to the end of the march.

Main with the second pass of the Creek and the Island (#961) was then merged in, and the same Mac measured
both sides again at High. The Island takes 25.1 ms in place of 23.8 on WebGPU, 5% more, in each of three
rounds. On WebGL2 it takes 50.0 in place of 50.1, from few readings. The Sea of Cloud at sunset takes 64.4
in place of 87.3 on WebGPU, and 63.0 in place of 85.0 on WebGL2.

A step of the march may go as far as the bubbles say that no tower stands. A test on the CPU found that a
ray going down could step up to 250 m into the foot of a tower, because the foot widens on the way. The
way now allows for that. In three views, at most 2 pixels in 10,000 change by more than 8 levels.

## Decision

- **The bubbles.** A tower is a column of nine large balls. Fourteen smaller balls grow out of each, and
  six smaller ones again out of each of those. Every ball below the first size swells, rises and
  shrinks on a beat of its own. `cloud_bubbles.wgsl` draws the distance to them once, for four kinds
  of tower. The four channels hold four moments of the beat, and a tower reads between them, so it
  boils and no frame draws the bubbles again.
- **A tower.** Each tower takes one of the kinds, turned by a random angle. Its foot spreads over the
  layer's body. It shrinks at its birth and at its end. The lumps of the noise stand on the bubbles, at
  a size that follows the layer's own. An old storm tower joins a flat anvil at its head.
- **The steps.** The distance to the bubbles tells the march how far it may go. It replaces the way
  through the clear air between towers, which [D-585](D-585-heaped-clouds.md) worked out from the
  towers' places. Close to a tower the shortest step is 0.4 of the usual one, or thin heads show
  striped specks.
- **The stored light.** 32 slices of 128 x 128 texels hold, round the camera, the depth of cloud toward the
  stronger of the sun and the moon ([D-594](D-594-sea-of-cloud-still-and-frame-rate.md) takes the shares
  of the sky's and the ground's light out of the store). The cells grow with the distance from the camera.
  The slices stand in the layers alone. Each body and its towers take slices by the square root of their
  depth. With even shares, a hard line showed at the foot of a tower.
- **The end of the march.** The march stops when a cloud lets less than a hundredth of the light behind
  it through. That cloud then counts as solid. With the rest let through, the bright sea of cloud far
  behind a dark tower drew a faint level line across its foot.
- **The light close by. A cell is too coarse for the folds of a cloud. The march therefore still reads the
  first 250 m toward the light itself, or 0.7 of a cell where that is longer, in one read. The store
  gives the rest, up to 5 km.
- **When it draws.** A jump of the clouds, the light or the camera's height draws all of the light in that
  frame. A slow change draws one of its four rows in a frame, so the light lags by at most four frames. A
  row waits until the clouds moved by about 6 m, or the light by 0.01 degrees, as nobody sees less. In a
  wind of 10 m/s at 60 frames a second, a row then draws once in about 36 frames.
- **One texture.** The clouds' own draw has no free binding. The store takes the place of the sky's multiple
  scattering table, which no cloud shader reads. A draw cannot read its own target, so a second
  texture holds the bubbles alone, for the draw of the light and for the map of the clouds' shadows.
- **The shadows.** The map of the clouds' shadows marches the same towers. It waits for the bubbles, so no
  frame shows the shadow of other towers. Where the analytic sky stands in for the physical sky, the
  layers shade as sheets.
- **The clouds of the flat keys.** They keep their light. It takes two reads for a step and no march, so a
  store would save little and cost a texture.

## Rejected

- **A real 3D texture.** WebGL2 cannot draw all of its slices in one pass. Slices side by side draw in one.
- **Bubbles worked out for each pixel.** One place takes the distance to hundreds of balls.
- **Light in even slices.** The slices of the demo stood 34 m apart in the deck and 590 m apart in the
  towers, and the change drew a line.

## Consequences

- Every picture with marched layered clouds changes where it holds towers. The towers are wider and stand
  as whole heaps, where they were eroded columns.
- Each core file grows by 0.8 to 2.4 KB after Brotli, so both download budgets rose
  ([D-510](D-510-core-budget-503-kb.md#decision)).
- The store takes 12 MB of GPU memory while layered clouds march, and none otherwise.
- A tower shades the clouds beside it, up to 5 km away. The clouds still draw no light shafts
  ([gaps](../gaps.md)).
- [D-468](D-468-layered-clouds.md) and [D-585](D-585-heaped-clouds.md) describe the towers, their steps and
  the march of their light as they were before.
