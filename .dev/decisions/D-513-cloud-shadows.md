# D-513: Shadows of the sky's clouds

Status: decided and built. The GPU cost is still to be measured on a quiet computer. Task: AAA technique 20.

Summary: `scene.setCloudShadows()` draws one small map of the light that the clouds let through, and every surface that the sun lights reads it. The reading code joins the materials' shaders on first use, so a scene without it draws with the same shader bytes as before.

## Question

How do the clouds of the sky shade the land and the sea as they pass, on every GPU path? Each patch must lie where its cloud puts it. A scene that does not ask for the shade must pay nothing.

## Rule

- The shade takes its shape, place and drift from the clouds that the sky draws. No second pattern.
- It falls on everything the sun lights: custom materials, terrain, water, and objects whose `receiveShadows` is off. It never dims a lamp, the sky's light or an unlit material.
- A place above a cloud stays in the sun.
- The patches hold still while the camera moves.
- With the feature off, the shipped shaders keep their bytes and no pass runs.

## Data

What each way to hide the map's texels costs. "Reads" counts the texture reads of each lit pixel. "Steps" counts the march's steps for one layer under a high sun, over the whole map.

| Way | Reads | Steps in a redraw | Look |
| --- | --- | --- | --- |
| 256 texels, bilinear | 1 | 786,432 | Square corners and straight sides on small patches |
| 512 texels, bilinear | 1 | 3,145,728 | The same corners at half the size |
| 256 texels, a blur pass of 9 reads | 1 | 786,432, and 589,824 reads | Fewer corners, a second target and pass |
| 256 texels, cubic B-spline | 4 | 786,432 | No corners |

A step reads the cloud field two to five times. A low sun takes up to 32 steps in place of 12.

How strongly a cloud holds back light, per kilometer of its depth at a wavelength of 0.55 micrometers. The figures are from [Hess, Koepke and Schult](https://www.cfa.harvard.edu/hitran/HITRAN2012/Aerosols/papers/hess_opac_1998.pdf), "Optical Properties of Aerosols and Clouds: The Software Package OPAC". It is in the Bulletin of the American Meteorological Society 79, 1998, pages 831 to 844.

| Cloud in the paper | Per km | Water, g per cubic meter |
| --- | --- | --- |
| Stratus, continental | 59.5 | 0.28 |
| Stratus, maritime | 41.8 | 0.30 |
| Cumulus, continental, clean | 72.2 | 0.26 |
| Cumulus, continental, polluted | 121.8 | 0.30 |
| Cumulus, maritime | 53.9 | 0.44 |
| Cirrus, three kinds | 0.07 to 0.66 | not given here |

The paper also names a stratocumulus: the polluted cumulus's drops, 400 in place of 1,300 in each cubic centimeter. That gives 37.5 per km.

| Our kind | Per km for the shade | Factor on the drawn cloud |
| --- | --- | --- |
| Stratus | 50.7, the mean of the two | 4.2 |
| Stratocumulus, altocumulus | 37.5 | 3.1 |
| Cumulus, cumulonimbus, the five flat keys | 63.1, the mean of the two clean ones | 5.3 |
| Cirrus | as drawn | 1 |

The paper lists no altocumulus and no storm cloud. Those two rows are our choice of the nearest kind.

With the sun 55 degrees high, a cloud of depth 5 leaves 74% of the sun's light on the ground. A depth of 10 leaves 55%, 20 leaves 37% and 40 leaves 22%.

## Decision

- One map of 256 x 256 texels, in the spare layer of the array that already holds the light tables. No group of bindings grows. Its four channels are the sky's four layers, so a point can leave out the layers that it stands over.
- Each texel is one ray of the sun, named by its place at the scene's height 0. The map follows the camera in whole texels, so a place on the ground always reads the same ray.
- The map draws again, whole, only when the clouds, the sun or the texel under the camera change. A map drawn part by part would show the parts as steps when the clouds move fast.
- Receivers blend with a cubic B-spline in four reads, for the reasons in the table.
- The shade is the light that a real cloud passes, from the two-stream solution for a cloud that scatters and does not absorb. Its asymmetry is 0.865, the paper's figure for most water clouds. Dimming the sun by the depth alone would leave the ground black under every thick cloud.
- The shade counts more depth than the sky draws, by the factors above. The sky draws 12 per km at a density of 1, so that its march of long steps finds the soft edges. At that depth, a cumulus 300 meters deep would leave the ground 82% of the light of a sun 55 degrees high. A real one leaves 38%.
- The reading code joins the shaders as text, as the soft edges do ([D-508](D-508-soft-sun-shadows.md)). An object that receives no object shadows takes the same build with that lookup replaced by the clouds alone. The material's feature word has no free bit, so this is a flag of the pipeline.
- Where the sky's clouds do not march, the map takes each layer as a sheet. It then needs no noise field, so it draws on every preset.
- Clouds of the five flat keys follow the camera as a picture does. Their shadows stay with the scene, as if the camera stood at its origin. A shadow that follows the camera was rejected: the ground would swim under every step.
- `clouds` names layers for the shadows alone. It serves a scene that draws its own clouds. A texture as the map was rejected: it would need a binding and a second way to state wind and height.
- The shadows fade out from a sun of 12 degrees to one of 5 degrees.

## Consequences

- [Sky, fog and environment light](../../docs/api/environment.md#shadows-of-the-clouds) explains the options and the limits.
- The volumetric fog's sun light does not take the shadows. Its shader is not one that the join reaches.
- A scene that turns the shadows on after its first frame builds its shaders again in the background.
- Any edit of `light_surface`'s contact shadows, or of the functions that read the sun's shadow, must keep the names that the join replaces. The shader build and a unit test check it.
