# D-585: The volumetric clouds are heaps of round lumps with solid bodies

Status: decided and built, for the clouds of the five flat keys and for the layered clouds, on every
preset that marches them. The GPU time on real hardware is not measured yet.

Summary: The noise field holds round lumps, and the marches use them to build heads with dark folds
between them. The bodies are 5 and 4 times as dense to the eye as to their shadows. In six test
views, the layered march reads the noise 1 to 34% less often than the even march before it. The
march of the flat keys reads it about twice as often, because it also marches toward the light and
reads two sizes of lumps.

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
| Near a tower | 145 | 105 |
| Over a deck from 3 km up | 381 | 252 |
| From the ground | 133 | 99 |
| The Sea of Cloud demo at sunset | 434 | 372 |
| The demo at 16:30 | 363 | 339 |
| The demo at noon | 326 | 322 |

Three of these views, drawn at 960 x 540 on the CPU with and without the step that crosses the clear
air between towers, take 16 to 43% less time with it. At 480 x 270, fewer than one pixel in 150 changes by
more than 4 levels, all at the edges of far clouds.

Against a march of 384 steps, the demo at 16:30 is off by a mean of 1.0 levels of 255 at 16 steps,
and 0.7 at 32, 48 and 64.

Far from the camera a march can step over a whole cloud, and a march of more steps with the same
shortest step cannot show it. So 6,000 random rays near the horizon were compared with a sum of the
field at every 20 m of the ray. A ray misses its cloud where it draws more than half of the light behind
too much. The first number is the reads for a ray, the second the rays that miss:

| Clouds | Even march, 32 steps | This march, 32 steps | Even march, 48 steps | This march, 48 steps |
| --- | --- | --- | --- | --- |
| Sea of Cloud demo | 305, 30 | 445, 8 | 435, 7 | 448, 8 |
| Cumulus of size 700, 500 m deep | 460, 4 | 554, 5 | 647, 0 | 559, 5 |
| Default cumulus | 552, 0 | 464, 12 | 742, 0 | 518, 9 |
| Cumulus of size 900 | 598, 22 | 751, 21 | 822, 3 | 774, 8 |

The shortest step of this march first grew with the distance alone. It then missed 42, 402, 28 and 319 of
these rays at 32 steps, and in a picture of the size of 700 it left 5% of the clouded pixels open. The
bound by the size of the clouds leaves 0.1% open. It adds 3 to 4% to the time of the demo's views and of
the tower's on the CPU.

The clouds of the flat keys read the noise 46 to 75 times for each pixel in three views at a cover of
0.4 and 0.5, against 24 to 36 before. The Creek and the Skyway draw these clouds. A still view reuses
its history, so it does not pay this in every frame. Fewer steps cost less and lose thin lumps: at 24
steps the reads fall by a fifth, and the grain and the error rise by a half or more. The owner accepts
some extra GPU time in these demos for the better look, so the march keeps its steps.

Three views at 384 x 216 give the grain of one march, the root mean square against 48 marches with
other starts:

| March of the flat keys | Grain, levels of 255 |
| --- | --- |
| Before, with blurred clouds | 0.1 to 0.2 |
| Round lumps with even steps | 4.3 to 6.9 |
| Round lumps with the chosen steps | 0.6 to 0.9 |

The share of the sky that the flat keys' clouds hide, at a density of 0.5:

| Cover | Height of the view | Before | Now |
| --- | --- | --- | --- |
| 0.4 | 64 degrees | 0.27 | 0.28 |
| 0.4 | 17 degrees | 0.48 | 0.44 |
| 0.4 | 6 degrees | 0.79 | 0.66 |
| 0.6 | 64 degrees | 0.77 | 0.59 |
| 0.6 | 6 degrees | 0.99 | 0.96 |
| 0.8 | 64 degrees | 0.98 | 0.91 |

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
  each step takes about the same depth of cloud, and later steps take more. No step passes the floor
  or the top of a layer. None climbs through more than a fifth of a body, except where the last steps
  of a ray share out a long way that is left. A step inside a cloud is as
  long as a pixel is wide at the least, but it keeps the same two limits: on a small picture, one
  step otherwise passes a whole thin sheet. A sheet 80 m deep then draws whole from 16 steps on, where
  the march before it missed part of it even at 48.
  A setting from 1 to 7 marches as 8 does. At 4, the steps passed over most clouds of a layer 300 m
  deep seen from above, and at 8 every cloud of that view stands.
- **The flat keys' march.** Its steps through clear air are short close to a cloud and long far from
  one. Three halvings find the surface. Steps of one length drop thin lumps between two reads, and
  each pixel then drops others. Behind the surface the steps grow. A step that adds little to the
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

## Consequences

- Every picture with volumetric clouds changes, in the view and in reflections. The sky's
  environment map changes for the flat keys alone, as the map of the layered clouds draws their planes.
- The clouds' edges are harder, so a change of the flat keys' coverage shows about twice as much there. The scan of the
  unit test finds 33 times its size at a density of 0.4, against 16 before. A scan ten times as fine
  finds 43 against 21, and 64 against 27 at a density of 1, all at the thinnest edges. The turns of [D-555](D-555-clouds-in-turns.md) count it 32 times. A
  weather that moves the coverage by 0.01 in a second therefore marches half of the pixels in each frame,
  where it marched a quarter.
- The figures of [D-466](D-466-cloud-grain.md) and [D-468](D-468-layered-clouds.md) for cost and
  grain come from the marches before this one.
