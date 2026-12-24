# D-513: Shadows of the sky's clouds

Status: decided and built. The GPU cost is still to be measured on a quiet computer. Task: AAA technique 20.

Summary: `scene.setCloudShadows()` draws one small map of the light that the clouds let through, and every surface that the sun lights reads it. The reading code joins the materials' shaders on first use, so a scene without it draws its materials with the same shader bytes as before.

## Question

How do the clouds of the sky shade the land and the sea as they pass, on every GPU path? Each patch must lie where its cloud puts it. A scene that does not ask for the shade must pay nothing.

## Rule

- The shade takes its shape, place and drift from the clouds that the sky draws. No second pattern.
- It falls on everything the sun lights: custom materials, terrain, water, and objects whose `receiveShadows` is off. It never dims a lamp, the sky's light or an unlit material.
- A place above a cloud stays in the sun.
- The patches hold still while the camera moves.
- With the feature off, every shader keeps its bytes, and no pass runs. The shader that draws the map is a file of its own, which downloads when the shadows first turn on.

## Data

What each way to hide the map's texels costs. "Reads" counts the texture reads of each lit pixel. "Steps" counts the march's steps for one layer under a high sun, over the whole map.

| Way | Reads | Steps in a redraw | Look |
| --- | --- | --- | --- |
| 256 texels, bilinear | 1 | 786,432 | Square corners and straight sides on small patches |
| 512 texels, bilinear | 1 | 3,145,728 | The same corners at half the size |
| 256 texels, a blur pass of 9 reads | 1 | 786,432, and 589,824 reads | Fewer corners, a second target and pass |
| 256 texels, cubic B-spline | 4 | 786,432 | No corners |

A step reads the cloud field two to five times. A low sun takes up to 32 steps in place of 12.

How strongly a real cloud holds back light, per kilometer of its depth at a wavelength of 0.55 micrometers. The figures are from [Hess, Koepke and Schult](https://www.cfa.harvard.edu/hitran/HITRAN2012/Aerosols/papers/hess_opac_1998.pdf), "Optical Properties of Aerosols and Clouds: The Software Package OPAC". It is in the Bulletin of the American Meteorological Society 79, 1998, pages 831 to 844. The sky draws 12 per km at a density of 1.

| Cloud in the paper | Per km |
| --- | --- |
| Stratus, continental and maritime | 59.5 and 41.8 |
| Cumulus, continental, clean and polluted | 72.2 and 121.8 |
| Cumulus, maritime | 53.9 |
| Cirrus, three kinds | 0.07 to 0.66 |

The light that a cloud leaves on the ground under a sun 55 degrees high, by how much of the blue the drawn cloud hides from below. "Published depth" counts a cumulus at the mean of the two clean figures, 5.3 times the drawn depth.

| Blue hidden | Published depth | Ten times the drawn depth, chosen |
| --- | --- | --- |
| 10% | 96% | 93% |
| 50% | 79% | 65% |
| 90% | 50% | 33% |
| 95% | 43% | 28% |
| 99% | 32% | 20% |

The sky and the map agree. On High, the cloud along 25 rays toward the sky was read from the picture and turned into its shade by the rule below. The light on the ground at the foot of each ray was then read too. For a cumulus layer, the two differ by 0.008 of the sun's light on average and 0.046 at most. For the clouds of the five flat keys they differ by 0.009 and 0.036.

## Decision

- One map of 256 x 256 texels, in the spare layer of the array that already holds the light tables. No group of bindings grows. Its four channels are the sky's four layers, so a point can leave out the layers that it stands over.
- Each texel is one ray of the sun. The map lies across the rays, so its width covers every point within the shadows' distance, at any height and under a low sun. A map flat on the ground was rejected: a hill under a low sun reads far outside it. The map follows the camera in whole texels, so a place on the ground always reads the same ray while the sun stands still.
- The map's grid turns with the sun about a point near the camera. About the scene's origin, a turn of 0.02 degrees would move the grid by 70 units under a camera 200,000 units away, so the soft edges would flicker as the sun moves. When the camera enters another texel, the point moves to another corner of the same grid, so a camera that travels under a still sun changes nothing.
- The clouds of the five flat keys cast the shadows of what the preset draws: the marched slab where `cloudSteps` is above 0, and the flat layer elsewhere. The two fields differ, so one shadow for both would lie under open sky on High.
- The volumetric fog's sunlight takes one shade for the whole view, which the processor works out from each layer's coverage and mean depth toward the sun. It is a mean over the clouds there and not the map's own value, which lives on the GPU alone. The fog's shader keeps its bytes. A map read in the fog's volume would show shafts, at a read for each cell.
- The pipelines that take the shadows stay in use at an `intensity` of 0. The lit objects draw with the old pipelines until all the new ones are built, in both directions, so a fade shows no gap.
- The map draws again, whole, only when the clouds, the sun or the texel under the camera change. A map drawn part by part would show the parts as steps when the clouds move fast.
- Receivers blend with a cubic B-spline in four reads, for the reasons in the table.
- The shade is the light that a real cloud passes, from the two-stream solution for a cloud that scatters and does not absorb. Its asymmetry is 0.865, the paper's figure for most water clouds. The narrow peak of light that a drop sends straight on counts as light that kept its way (the delta form). Without that, a thin cloud under a high sun passes more than all the light. Dimming the sun by the depth alone would leave the ground black under every thick cloud.
- The shade counts every cloud at ten times the depth that the sky draws, which is 120 per km at a density of 1. This is a choice of look by the coordinator. The first version took the published depth of each kind. On the terrain demo, a sky half full of white clouds then showed no patches to the eye. A cloud that hid nine tenths of the blue still left half of the sun. The eye expects such a cloud to leave a third or less. One factor for all kinds ties the shade to how opaque a cloud looks. The chosen depth is that of the polluted cumulus. Real cirrus shades far less than this.
- `intensity` goes up to 2. Above 1 it multiplies the depth once more, for the shade alone. The top still leaves light under every cloud, because the depth changes and not the light.
- The reading code joins the shaders as text, as the soft edges do ([D-508](D-508-soft-sun-shadows.md)). An object that receives no object shadows takes the same build with that lookup replaced by the clouds alone. The material's feature word has no free bit, so this is a flag of the pipeline.
- Where the sky's clouds do not march, the map takes each layer as a sheet. It then needs no noise field, so it draws on every preset.
- Clouds of the five flat keys follow the camera as a picture does. Their shadows stay with the scene, as if the camera stood at its origin. A shadow that follows the camera was rejected: the ground would swim under every step.
- `clouds` names layers for the shadows alone. It serves a scene that draws its own clouds. A texture as the map was rejected: it would need a binding and a second way to state wind and height.
- The shadows fade out from a sun of 12 degrees to one of 5 degrees.
- Past the shadows' distance, each layer gives its mean light in place of the map's. The processor works the mean out from the layer's coverage and depth, by the rule of the fog's shade. A fade to full sun was rejected: under a sky with six tenths of cloud, the land past the distance stood as a bright band below the horizon. The mean follows the layer's own coverage and not the banks near the camera, so far land does not change as the camera travels. A far mountain above a layer still stands in the sun.

The mean light of the rule against the drawn map, as a share of the light of open ground. The view looks down on 16 km of white ground under a sun 55 degrees high, and "flat" is the sky's own `cloudCoverage`:

| Coverage | Cumulus map | Stratocumulus map | Rule for layers | Flat map | Rule for flat clouds |
| --- | --- | --- | --- | --- | --- |
| 0.3 | 0.97 | 0.95 | 0.98 | 1.00 | 1.00 |
| 0.4 | 0.92 | 0.87 | 0.90 | 0.99 | 1.00 |
| 0.5 | 0.80 | 0.74 | 0.77 | 0.87 | 0.87 |
| 0.6 | 0.64 | 0.57 | 0.61 | 0.56 | 0.61 |
| 0.7 | 0.48 | 0.43 | 0.46 | 0.35 | 0.38 |
| 0.85 | 0.32 | 0.32 | 0.31 | 0.26 | 0.33 |

The table holds the clouds that the map marches. Flat sheets need a rule of their own: a sheet has a wide, soft rim, which stays thin however thick its middle is. The marched rule left up to 0.33 too little light under thick sheets, so far land lay in a dark strip on WebGL2 and on Medium. The rules for sheets come from the sheets' own formula, worked out on the processor with random noise over ten coverages, seven depths and four heights of the sun:

| Clouds | Mean error | Largest error | Largest error of the marched rule |
| --- | --- | --- | --- |
| Layers drawn as sheets | 0.02 | 0.04 | 0.33 |
| The sky's own clouds drawn flat | 0.02 | 0.05 | 0.35 |

A unit test repeats this for the layers. It uses noise of the same kind, not the GPU's own.

## Consequences

- [Sky, fog and environment light](../../docs/api/environment.md#shadows-of-the-clouds) explains the options and the limits.
- A scene that turns the shadows on after its first frame builds its shaders again in the background.
- Any edit of `light_surface`'s contact shadows, or of the functions that read the sun's shadow, must keep the names that the join replaces. The shader build and a unit test check it.
