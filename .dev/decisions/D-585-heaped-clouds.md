# D-585: The volumetric clouds are heaps of round lumps with solid bodies

Status: decided and built, for the clouds of the five flat keys and for the layered clouds, on every
preset that marches them. A Mac measured its GPU time. [D-586](D-586-stored-clouds.md) changes the layered
clouds' towers and where their light comes from. The owner approved the High cloud and shared-grid
pairs for the Creek and Island scenes on 2027-01-02. <!-- outside date -->

Summary: The noise field holds round lumps, and the marches use them to build heads with dark folds
between them. The bodies are 5 and 4 times as dense to the eye as to their shadows. In six test
views, the layered march reads the noise from 33% less often to 8% more often than the even march
before it. The march of the flat keys reads it about two and a half times as often, because it also marches toward the
light, reads two sizes of lumps and takes short steps near the horizon.

## Question

How do the volumetric clouds on High and Ultra get crisp, heaped surfaces, clear light and shade, and
strong color, on WebGPU and WebGL2, without a new texture or a new setting?

## Rule

- The clouds of the flat keys and the layered clouds share one technique and one noise field.
- Low and Medium keep their pictures. They draw the flat layer or the layers' planes, which use no
  noise field.
- The settings keep their names, ranges and meaning.
- A cloud of a given depth keeps the strength of its shadow.
- The march shows no rings and no steps, and its grain goes as the history averages the frames.

## Data

The figures come from the WebGL2 shader, compiled for the CPU and drawn at 480 x 270 with 32 steps.
They count work and compare pictures. They are not GPU times.

Reads of the noise field for each pixel of the layered clouds:

| View | Even march | This march |
| --- | --- | --- |
| Near a tower | 145 | 104 |
| Over a deck from 3 km up | 381 | 257 |
| From the ground | 133 | 97 |
| The Sea of Cloud demo at sunset | 434 | 400 |
| The demo at 16:30 | 363 | 370 |
| The demo at noon | 326 | 354 |

Three of these views, drawn at 960 x 540 on the CPU with and without the step that crosses the clear
air between towers, take 16 to 43% less time with it. At 480 x 270, fewer than one pixel in 150 changes by
more than 4 levels, all at the edges of far clouds.

Against a march of 384 steps, the demo at 16:30 is off by a mean of 0.3 levels of 255 at 16
steps and at 32.

On an Apple GPU, the first build of this march cut notches into the clouds of the demo, where two thin
heads overlap. Its first step behind a surface was 17 m long there, and it passed over the rim of a
head. More steps did not help, as they share that first step. The first step is now a tenth of the depth
that a full cloud needs, in place of about a third. Against a march of very short steps, the error of
that crop fell from 5.1 to 1.4 levels, and of the whole view from 3.6 to 1.9. The short steps would each
read the light, so thin ones wait and share one read. Against the longer first step, that costs
8 to 10% more reads in the demo's views, 26% more under a default storm, and 87% more under a storm of
four times the density. The other views of the table change by 2% or less.

The short steps count on the density of the densest layer at their own height. With the densest layer
of the whole sky, a thin fog under a dense cirrus sheet took steps so short that rays ran out of them: at
32 steps, 28% of its light was lost. Now such a sky reads the noise 529 times for a ray, against 1,827
before the short steps. A ray may also take four times its even steps, in place of twice. That costs
less than 1% at 32 steps. At a setting of 8, it brings the rays of the demo that are far off from 331 of
8,000 down to 61.

Far from the camera a march can step over a whole cloud, and a march of more steps with the same
shortest step cannot show it. So 6,000 random rays near the horizon were compared with a sum of the
field at every 20 m of the ray. A ray misses its cloud where it draws more than half of the light behind
too much. The first number is the reads for a ray, the second the rays that miss:

| Clouds | Even march, 32 steps | This march, 32 steps | Even march, 48 steps | This march, 48 steps |
| --- | --- | --- | --- | --- |
| Sea of Cloud demo | 305, 30 | 464, 8 | 435, 7 | 467, 7 |
| Cumulus of size 700, 500 m deep | 460, 4 | 487, 3 | 647, 0 | 487, 4 |
| Default cumulus | 552, 0 | 485, 11 | 742, 0 | 485, 9 |
| Cumulus of size 900 | 598, 22 | 713, 17 | 822, 3 | 733, 5 |

The shortest step of this march first grew with the distance alone. It then missed 42, 402, 28 and 319 of
these rays at 32 steps, and in a picture of the size of 700 it left 5% of the clouded pixels open. The
bound by the size of the clouds leaves 0.1% open. It adds 3 to 4% to the time of the demo's views and of
the tower's on the CPU.

The clouds of the flat keys read the noise 68 to 89 times for each pixel in three views at a cover of
0.4 and 0.5, against 24 to 36 before. The Creek and the Skyway draw these clouds. A still view reuses
its history, so it does not pay this in every frame. Fewer steps cost less and lose thin lumps: at 24
steps the reads fall by about a quarter, and the grain and the error rise by two thirds or more. The
owner accepts some extra GPU time in these demos for the better look, so the march keeps its steps.
Creek and Island set 24 cloud steps and a shared screen grid at a quarter of the render size in
their own High scenes for issue #942, while the shared High preset keeps 32 steps and a half-size
grid and Ultra keeps 48 and half size. On 2027-01-02 the owner looked at the High pairs: the Island
clouds at 32 steps beside 24 at the opening view and at 225 s (`942-island-clouds-opening-detail-pair.png`
and `942-island-cloud-crop-pair.png`), the Creek clouds at 32 beside 24 at the opening view
(`942-creek-clouds-detail-pair.png`), the Island occlusion and shared grid at half size beside a
quarter at 225 s (`942-island-ao-crop-pair.png`), and the Creek occlusion and shared grid at half
size beside a quarter at 90 s (`942-creek-ao-crop-pair.png`), and said, "The after images so far
all look great." <!-- outside date -->

The earlier engine-wide High change on this branch was rewritten by message only: `077b6290f5` and
`136df69fd1` have the same tree, `a358cbc98d7322f966423ded714a2915490d7b41`, and differ only by the
added `GPU-Checked:` trailer.

The first build of this march lost the small far clouds. On an Apple GPU, the view of
`tests/image/cloud-grain.spec.ts` was 5.3 levels off its reference, against 0.4 before the round lumps
and a limit of 2. Three causes added up, and the CPU shows each. The figures are the root mean square
error of the clouds' opacity in that view from 1.4 to 8 degrees above the horizon, against a march of 256
steps at the noise's full detail:

| Change, each with those above it | Error | Reads |
| --- | --- | --- |
| The first build | 0.15 | 107 |
| Shorter first steps behind a surface, closer reads of the banks, more steps for a long ray | 0.13 | 127 |
| A pixel's footprint across the ray, in place of its long shape on the clouds' plane | 0.11 | 129 |
| Up to 128 full steps near the horizon, in place of 64 | 0.03 | 155 |

About 0.02 of the last figure is the noise of the measure. In the three views of the table below, the
settled picture is 0.8 to 1.1 levels off a march of 240 steps, where the first build was 4.0 to 6.8 off.
The first build read the noise 46 to 75 times for each pixel there. The figures of this build on a GPU
are not measured yet.

An independent check drew four views by even steps, 500 for each ray, with the banks read at every step.
Against it, the error from 3 to 8 degrees falls by 8 to 10 times in three of the views, and by 4 times
in the last.

The horizon pays most for this. At a cover of 0.15, a ray 5 degrees up reads the noise 115 times, where
it read 46. Below half a degree it reads 116 times, against 30, although the fade at the horizon leaves
at most 6% of the clouds there. Fewer steps in that fade save 1 to 2% of a view, so the march has no rule
for it. The dearest ray of all reads 779 times, against 407.

A march of fewer than about 16 steps cannot follow the noise near the horizon. With the pixel's narrow
footprint alone, it would hit a cloud on few rays and miss it on most, and lose more of the far clouds
than before. The march therefore blurs what a step passes beyond one texel of the noise, or
beyond 0.7 of the setting's own step where that is longer. A low setting then draws a soft bank there. The
root mean square error of the opacity at a cover of 0.42, from 1.4 to 3 degrees and from 3 to 8:

| Steps | Before this march | Without the blur | With it |
| --- | --- | --- | --- |
| 2 | 0.25, 0.66 | 0.49, 0.66 | 0.02, 0.24 |
| 4 | 0.04, 0.63 | 0.43, 0.42 | 0.01, 0.17 |
| 8 | 0.05, 0.35 | 0.25, 0.25 | 0.01, 0.16 |
| 16 | 0.02, 0.16 | 0.07, 0.11 | 0.02, 0.11 |
| 32 | 0.01, 0.14 | 0.03, 0.04 | 0.03, 0.04 |

A blur that began at half a texel made the sky's environment maps worse, which march 16 steps at most.
It wiped out the lumps, whose reads stand for far wider parts of the noise.

On an Apple M5 Max, the clouds and the sky took these times in each frame on High. Each figure is the middle
of three rounds, with the finished march against `main` before it:

| Demo | Camera | Before, ms | Now, ms |
| --- | --- | --- | --- |
| Creek, flat keys | still | 0.31 | 0.91 |
| Creek, flat keys | flying | 0.32 | 0.71 |
| Island, layered | still | 7.69 | 8.77 |
| Island, layered | flying | 6.01 | 6.57 |

The whole frame of the Creek went from 25.0 to 26.0 ms with a still camera and from 22.9 to 23.2 ms in flight.
The Island went from 32.6 to 33.5 ms, and from 29.7 to 29.4 ms. In flight, the Island's rounds on `main` lie
between 6.01 and 8.85 ms, so its small change there says nothing. An earlier build, without the last reads near
the horizon, drew the Island in less time than the `main` of its day.

The grain test on the same GPU gives these levels of 255, on WebGPU and WebGL2. The first two rows are over
their limits on both builds, and nearer to them now ([gaps](../gaps.md)):

| Layered clouds | Limit | Before | Now |
| --- | --- | --- | --- |
| Drifting sea, from its settled view | 2 | 4.000, 3.977 | 2.088, 2.082 |
| Pattern of the grain along the horizon, a correlation | 0.15 | 0.400, 0.412 | 0.221, 0.224 |
| Settled view, from the reference | 4 | 1.555, 1.540 | 3.396, 3.353 |
| Half scale, just after a turn | 6 | 4.162, 4.328 | 5.567, 5.468 |
| Half scale, just after a drift | 6.5 | 4.497, 4.377 | 5.632, 5.718 |

Three views at 384 x 216 give the grain of one march, the root mean square against 48 marches with
other starts:

| March of the flat keys | Grain, levels of 255 |
| --- | --- |
| Before, with blurred clouds | 0.1 to 0.2 |
| Round lumps with even steps | 4.3 to 6.9 |
| Round lumps with the chosen steps | 0.6 to 0.8 |

The share of the sky that the flat keys' clouds hide, at a density of 0.5:

| Cover | Height of the view | Before | Now |
| --- | --- | --- | --- |
| 0.4 | 64 degrees | 0.27 | 0.28 |
| 0.4 | 17 degrees | 0.48 | 0.44 |
| 0.4 | 6 degrees | 0.79 | 0.66 |
| 0.6 | 64 degrees | 0.77 | 0.59 |
| 0.6 | 6 degrees | 0.99 | 0.96 |
| 0.8 | 64 degrees | 0.98 | 0.91 |

These shares come from the first build of the march. The far clouds that came back add 0.06 at a cover of
0.4 and 6 degrees, and at most 0.01 in the other rows.

Overhead at a cover of 0.6, the clouds hide 0.59 of the sky, where they hid 0.77. Their mean shadow is an
eighth deeper at a cover of 0.4, and a tenth to a fifth shallower at 0.5 and 0.6.

## Decision

- **The field.** Two of its four channels hold lumps: the height of the highest of many overlapping
  balls, one in each cell of a grid. That gives round heads with sharp creases. The other two
  channels, the shape and the coverage, stay smooth noise. The field keeps its size and format.
- **The surface.** A cloud's body comes from the smooth channels. Large lumps swell from it, then
  smaller ones. A lump swells only where a body is near, so no ball floats loose. The layered clouds
  add a third size near the camera, where a pixel can show it.
- **The body.** The eye sees a denser cloud than the shadow map and the ground's light do. A solid
  cloud shows its surface, where a thin one shows a blur of its whole depth. The shadows keep the
  settings' own density, so a cloud of the same depth casts the same shadow. A thin marched cloud
  therefore shades less than it hides.
- **The layered march.** Outside the clouds, a step is as long as the noise takes at the least to
  reach a cloud. The shortest step grows with the distance, but it never passes more than half a texel of
  the noise of the smallest clouds. In the air over the bodies, one step crosses to the next tower, by the towers' places
  that the march of [D-555](D-555-clouds-in-turns.md) works out. A step that ends inside a cloud is halved five times to find the surface. Behind it,
  the first step takes a small depth of cloud, so it passes over no thin rim, and later steps take more.
  Thin steps wait and share one read of the light. No step passes the floor
  or the top of a layer. None climbs through more than a fifth of a body, except where the last steps
  of a ray share out a long way that is left. A step inside a cloud is as
  long as a pixel is wide at the least, but it keeps the same two limits: on a small picture, one
  step otherwise passes a whole thin sheet. A sheet 80 m deep then draws whole from 16 steps on, where
  the march before it missed part of it even at 48.
  A setting from 1 to 7 marches as 8 does. At 4, the steps passed over most clouds of a layer 300 m
  deep seen from above, and at 8 every cloud of that view stands.
- **The flat keys' march.** Its steps through clear air are short close to a cloud and long far from
  one. One halving finds the surface. Steps of one length drop thin lumps between two reads, and
  each pixel then drops others. Behind the surface the steps grow from a tenth of a full one. Near the
  horizon a ray crosses many times more of the slab, so it takes up to 128 full steps. A pixel there
  covers a long strip of the clouds' plane, but the ray walks along that strip. The noise's detail
  therefore follows the pixel's width across the ray, and a step too long for the noise blurs it. A step that adds little to the
  pixel takes the shade of the step before it, and the small lumps are read only near the threshold.
- **Near full cover.** A layer's body gets a core that no lump can cut, from a cover of 0.85 up, so a
  cover of 1 closes the sky. The map of the shadows takes the same core, or sunny patches stay on the
  ground under a closed sky.
- **A tower's side.** The body's own round top blends into the side of the tower. The side is
  otherwise a smooth wall that no lump can move, because the noise crosses its whole range there
  within 40 m.
- **The light.** One read close to each point sees every size of lump, so each lump shades the fold
  beside it. A read straight above dims the sky's light in folds and under overhangs. The flat keys'
  clouds take two reads toward each light in place of a shade that only grew along the view.
- **The light that the lumps take.** The lumps of the flat keys' clouds shade each other, which took a
  quarter of the brightness of the physical sky. `CLOUD_SHADED` raises the light that these clouds
  take in, so the march keeps 0.90 of the flat layer's brightness.
- **The glow of a light behind.** The sun and the moon glow through a cloud by the settings' own
  density, as the shadows count it. By the denser body that the eye sees, a cloud of a medium density
  would show no glow at all. The layers' planes, such as cirrus, already draw at the settings' density,
  so the draw works out their share again and counts it as it is.
- **The flat keys' sizes.** The banks of cloud keep the flat layer's sizes. The clouds in a bank are
  half as wide. A cloud as wide as its bank fills the view as a haze. At a third of the width, with
  lumps nearly as large as the clouds, a sky of a low cover falls apart into crumbs. The banks also
  move the coverage by half as much again as before, so clear sky parts them. Near full cover they
  move it less, and a small lift closes the last gaps.
- **The demo.** The day's grade of Sea of Cloud keeps a low floor and most of the color. A high floor
  washes out the light and shade of the clouds.

- **The sheets near the horizon.** A pixel there covers a strip of a cirrus sheet many times longer than
  it is wide, and one read finds or misses a streak. While the clouds or the camera move, a pixel holds one
  march, so the picture changed when it settled. The draw now takes up to four reads over the pixel's height,
  from about 14 degrees down. In a CPU model of the grain test at half scale, the error of the sheet alone
  falls from 3.8 to 2.3 levels, and of a sea of cloud from 5.5 to 2.0 with the fix below. On WebGL2's software
  GPU the test's turn at half scale falls from 6.05 to 5.41. More reads gain nothing.
- **Soft outlines for clouds a few pixels tall.** Rejected. An outline that fades over a pixel lowers that error by
  a tenth at most, and moves the far clouds 7 to 25 levels away from a fine picture, where they stand at 4.
- **Wider limits in motion at half the render scale.** The owner accepted this for the sharper look. The
  layered case of the grain test allows 6 levels just after a turn, where it allowed 5, and 6.5 just after a
  drift, where it allowed 4.5. The software GPU reads 5.41 and 5.75 on WebGL2, and an Apple GPU 5.47 and 5.72. The rest of the error lies on the
  outlines: a pixel in motion holds one march, so a hard outline has steps until the view settles. The clouds stand
  in the same places and leave no trail. More marches at the outlines would smooth them, for more GPU time in
  every frame of motion. Nobody has measured that cost.
- **A plane that hides all of the light.** The glow near the sun takes a logarithm of the light that is left. A
  far deck can leave none, which gave no number and could draw black dashes under the horizon. The light is
  now held over zero there.
- **The branch's merge of #946.** The owner admitted merge `156e13c4c`, which holds 299 words of new work beside
  its conflict resolutions. `KNOWN_MERGES` in `tools/hooks/check-merges.ts` names it. `main` takes the branch as one
  commit, so the merge does not reach it.
- **Wider limits for software pictures.** On WebGL2 the software GPU draws the flat cloud layer in most tests, and the new
  clouds differ more from it. The owner raised four bounds in `tests/image/software-differences.ts`: 16% to 21% for
  `physical-sky-afternoon`, 5.3% to 11.2% for `cloth-near`, 2.7% to 5.7% for `settling-leaves-close`, and 0.5 to 0.6
  points for `mirror-clouds-turn`. A cloud's mirror image fills a whole block of the lake in `settling-leaves-close`, so
  its bound for one block went from 230 pixels to all 256.

## Consequences

- Every picture with volumetric clouds changes, in the view and in reflections. The sky's
  environment map changes for the flat keys alone, as the map of the layered clouds draws their planes.
- The clouds' edges are harder, so a change of the flat keys' coverage shows about twice as much there. The scan of the
  unit test finds 33 times its size at a density of 0.4, against 16 before. A scan ten times as fine
  finds 43 against 21, and 64 against 27 at a density of 1, all at the thinnest edges. The turns of [D-555](D-555-clouds-in-turns.md) count it 32 times. A
  weather that moves the coverage by 0.01 in a second therefore marches half of the pixels in each frame,
  where it marched a quarter.
- Small clouds of the flat keys still go missing at a large `cloudScale`. From 0.0004 to 0.002, twice to
  ten times the default, a cloud is about as small as a step, and the opacity in parts of the view is off by
  up to 0.22, where the default is off by 0.05 at most. The march before this one was off by up to 0.50.
- The figures of [D-466](D-466-cloud-grain.md) and [D-468](D-468-layered-clouds.md) for cost and
  grain come from the marches before this one.
