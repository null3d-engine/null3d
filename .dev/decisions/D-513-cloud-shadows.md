# D-513: Shadows of the sky's clouds

Status: decided and built. The GPU cost is still to be measured on a quiet computer. Task: AAA technique 20.

Summary: `scene.setCloudShadows()` draws one small map of the light that the clouds let through, and every surface that the sun lights reads it. The reading code joins the materials' shaders on first use, so a scene without it draws its materials with the same shader bytes as before.

## Question

How do the clouds of the sky shade the land and the sea as they pass, on every GPU path? Each patch must lie where its cloud puts it. A scene that does not ask for the shade must pay nothing.

## Rule

- The shade takes its shape, place and drift from the clouds that the sky draws. No second pattern.
- It falls on everything the sun lights: custom materials, terrain, water, and objects whose `receiveShadows` is off. It never dims a lamp or an unlit material. The sky's own light dims by its own rule ([D-515](D-515-sky-light-under-clouds.md)).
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

The table holds for clouds that draw flat, on Low and Medium. The marched clouds of High and Ultra are denser to the eye than to the map ([D-585](D-585-heaped-clouds.md)): 5 times for the layers and 4 times for the flat keys. A marched cloud that hides 90% of the blue leaves 74% or 69% of the light. A sheet, such as cirrus, draws at the map's own density on every preset, so the table holds for it.

The map and the sky place the same clouds. This was measured while both had one density. On High, the cloud along 25 rays toward the sky was read from the picture and turned into its shade by the rule below. The light on the ground at the foot of each ray was then read too. For a cumulus layer, the two differ by 0.008 of the sun's light on average and 0.046 at most. For the clouds of the five flat keys they differ by 0.009 and 0.036.

## Decision

- One map of 256 x 256 texels, in the spare layer of the array that already holds the light tables. No group of bindings grows. Its four channels are the sky's four layers, so a point can leave out the layers that it stands over.
- Each texel is one ray of the sun. The map lies across the rays, so its width covers every point within the shadows' distance, at any height and under a low sun. A map flat on the ground was rejected: a hill under a low sun reads far outside it. The map follows the camera in whole texels, so a place on the ground always reads the same ray while the sun stands still.
- The map's grid turns with the sun about a point near the camera. About the scene's origin, a turn of 0.02 degrees would move the grid by 70 units under a camera 200,000 units away, so the soft edges would flicker as the sun moves. When the camera enters another texel, the point moves to another corner of the same grid, so a camera that travels under a still sun changes nothing.
- The clouds of the five flat keys cast the shadows of what the preset draws: the marched slab where `cloudSteps` is above 0, and the flat layer elsewhere. The two fields differ, so one shadow for both would lie under open sky on High.
- The volumetric fog's sunlight takes the mean light that the map measures, the same as far land. The fog's light step reads it for each cell, so fog above a layer stays in the sun. The apply step adds the sun's light past the grid's reach, and it has no access to the map. The grid therefore gives up its last slice under clouds, and that tile carries the shade to the apply step. The grid's reach then ends where that slice began, so every other slice keeps its place and lamps glow as before. Lamps in the last 6.2% of the fog's distance on Medium, 3.1% on High and 2.1% on Ultra lose their glow. On WebGL2 and in compatibility mode, High and Ultra lose 6.2% too, because their grid there has Medium's depth. The sun's glow of that stretch before the sky goes with it. Rejected: spreading the slices that are left over the whole distance. The grid reads a lamp's light at a few points, which then moved, and in the test scene the brightest pixel of a lamp's glow went from 215 to 231 of 255 on High. This needs no new bindings and no new pipeline kinds, only a second build of each fog step, which a scene without cloud shadows never compiles. Measured from above, fog over black land beside white land without fog, as the part of the light that is left with the clouds' shadows on: broken cumulus 0.67 for the fog and 0.69 for the land, towers 0.73 and 0.76, the flat clouds of Medium 0.69 and 0.71, a thick layer on WebGL2 0.41 and 0.46. The rejected way works the shade out on the processor from coverage and depth: it gave the fog 0.53, 0.50, 0.62 and 0.26 in the same views. A read of the map itself in each cell would show shafts, and that is not built.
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
- From a sun of 12 degrees to one of 5 degrees, the distance that the patches reach shrinks to nothing, so the whole scene takes the mean light. The shade itself fades out only below the horizon. Under 5 degrees, the clouds pass the light that they pass at 5. The first version let the shade fade out from 12 to 5 degrees. A sky with 95% cover then gave a sun at 5 degrees its full beam, with clear shadows of trees under a closed sky.
- Past the shadows' distance, each layer gives its mean light in place of the map's. A fade to full sun was rejected: under a sky with six tenths of cloud, the land past the distance stood as a bright band below the horizon. A far mountain above a layer still stands in the sun.
- The map measures that mean itself. A block of 4 x 4 texels in its first corner, which no receiver within the distance reads, holds the mean light of 256 rays. They go through the same clouds by the same code, so the mean holds for every kind, layer, tower and sun height. A formula of coverage and depth was built first and rejected: it left out the sun's height and the towers, and gave 0.83 for a sky of towers whose drawn map held 0.49. Under a sun of 5 degrees or less, the frame draws this block alone. A draw list counts rows from the top, and WebGL2 stores the bottom row first, so there the viewport moves to put the block in the texels that the shaders read.
- The rays span about 18 cloud widths round the camera. The mean of the map's own texels was rejected, because the map is too small for it: a layer's coverage changes over about 13 cloud widths, 32 km for the default cloud, and the map spans 8 km. Far land would then brighten and darken with each bank that passes. The rays keep their places in the clouds, and the weight of each falls to 0 before it leaves the square, so the mean has no step as the camera moves or the clouds drift.
- The flat clouds of the five keys fade out toward the horizon in the sky. Their shadows leave that fade out, because it would thin the shadows with the distance from the scene's origin.

## Consequences

- [Sky, fog and environment light](../../docs/api/environment.md#shadows-of-the-clouds) explains the options and the limits.
- A scene that turns the shadows on after its first frame builds its shaders again in the background.
- Any edit of `light_surface`'s contact shadows, or of the functions that read the sun's shadow, must keep the names that the join replaces. The shader build and a unit test check it.
