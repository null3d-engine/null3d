# D-297: The sky's volumetric cloud tier

Status: decided. The tier is a ray march through a noise field, drawn over both skies and in
their environment maps, and published as the `cloudSteps` quality setting. Task: M3-F11.

Summary: On the High and Ultra presets the sky draws volumetric clouds in place of the flat layer:
a ray marched through a noise volume, drawn as a second blended draw over the sky and in the sky's
environment map, from the same cloud settings and with the same meaning. The noise field and the
tier's four shaders are made for the page and load at the tier's first use, so a page on the flat
tiers downloads none of them. A new live quality setting, `cloudSteps`, publishes the tier's cost
and lets a page reach it on a lighter preset.

## Question

D-173's cloud ruling says that the sky's High tier and above draw volumetric clouds, behind the
same cloud settings that draw the flat layer on Low and Medium. What draws them, where
does its cost sit, how do the tiers differ without two places for one feature, and what keeps a page
that never draws them from paying?

## Rule

- **One tier of the core sky, not a second feature.** The same `scene.setBackground` cloud settings
  drive both layers: `cloudScale`, `cloudSpeed`, `cloudCoverage`, `cloudDensity`, `cloudElevation`
  and `time`. A setting keeps its meaning on every tier: coverage still bounds the share of the sky
  that clouds cover, density their solidity, elevation their height, scale their size, speed and time
  their drift. The sky's block keeps the page's coverage, because the march reads it, and each sky
  shader leaves its flat layer out from the step count, so no frame draws both.
- **The flat tiers download nothing.** The tier is four shaders of its own. The manifest's
  `[first_use.clouds]` family holds the two backgrounds, and the two sky-map steps are first-use
  entries of their own. The noise field is a 64-cube that the renderer generates and uploads on
  the tier's first frame. The sky's own shaders and the environment generator's shader stay as
  they were.
- **The cost is a setting.** `cloudSteps` is a live quality setting: Low 0, Medium 0, High 32,
  Ultra 48. 0 draws the flat layer; above 0 the sky marches that many steps along each ray. The
  preset table publishes it, so the tier's cost is visible beside the settings it trades against.
  WebGPU and WebGL2 draw it on High and Ultra. Compatibility mode stops at Medium, so a page
  there, and a page on a lighter preset, reaches the tier through the setting.
- **Both skies, and their maps.** The analytic sky and the physical sky each draw the march over
  their own light, and each sky map's steps draw it, at most 16 a ray, in the same place of the map
  that the flat layer took: the generator's `sky` step for the analytic sky, and its `panorama` step
  for the physical
  sky, which reads the panorama that the physical pass filled without its flat layer.
- **The clouds light the scene as the flat layer did.** The CPU diffuse light keeps its model of the
  flat layer, driven by the same settings. The lights, the shadows and the fog therefore keep the
  meaning that a page's settings had: the sun's and moon's light on the clouds, the cloud's shade
  overhead and the air's fade at the horizon.
- **Each sky feeds the march light on its own scale.** The march's extinction removes nine units of
  light per unit of density while its scattering adds 1.6, so an opaque cloud reflects
  `CLOUD_REFLECTANCE` of the light it takes in. The analytic sky's own light is large enough that
  its march stays bright at that reflectance.
  The physical sky feeds the march its own radiance, the light of the scene rather than a model
  value, so `sky_volume_physical.wgsl` and `sky_volume_panorama.wgsl` scale it by the reciprocal.
  Without it the physical clouds reflect a fifth of their light and draw dark over the bright sky;
  the flat layer reflects nearly all of it, and the tier keeps that look.

## Data

| Preset | `cloudSteps` | What draws |
| --- | --- | --- |
| Low | 0 | The flat layer, a few reads of two-dimensional noise |
| Medium | 0 | The flat layer |
| High | 32 | The march, 32 steps along each ray |
| Ultra | 48 | The march, 48 steps along each ray |

The noise field is 64 x 64 x 64 RGBA8 texels, 1 MiB, made on the CPU in the browser at the tier's
first frame and uploaded once. It holds a cloud's shape, two sizes of round lumps and the coverage
across the sky, each a tiling noise, so the march wraps it without a seam
([D-585](D-585-heaped-clouds.md)).

The march jitters its first step by a hash of the pixel, so the steps do not band; the seed does not
move between frames, so the jitter adds no temporal noise.

## Look

The volumetric tier looks better than the flat layer, so the presets above Medium draw it (hard rule
40). The flat layer is one plane of two-dimensional noise. Every part of a cloud carries the same
light, and its edge is a cut line. The march gives the deck a height. A cloud's top catches the
light, its base stays in shade, and round lumps stand on its surface. A light behind it rims that
edge. The same settings put the banks of clouds in the same place on both tiers, at the same size.
The march breaks each bank into heaped clouds a third as wide.

A cloud on either tier carries the same light. Over the top two-fifths of the physical clouds scene
the march draws 0.90 of the flat layer's brightness on the software GPU, with the blend of
[D-506](D-506-cloud-light-over-the-sky.md) and the round lumps of [D-585](D-585-heaped-clouds.md).
Without the reciprocal of the march's reflectance it draws far darker.
`tests/image/physical-cloud-brightness.spec.ts` draws both and measures the ratio. A light that leaves the physical clouds dark then fails before any reference
picture can record it.

The tier's own cost is inside the High preset's budget on the devices measured. No effect is
dropped to meet a frame budget. A device that cannot hold it lowers its preset, as the governor and
the preset check already do. The flat layer keeps every setting's meaning there.

## Decision

A second draw in the background pass, after the sky, in the same place and depth state, with
premultiplied alpha. A cloud shader of each sky kind draws the box that the sky draws and blends its
light over the sky's. The environment maps take the tier in their own step shaders, packed as the
other steps pack their texels.

The march sits in a slab along each ray whose height follows the elevation setting, and it samples
the same pattern that the flat layer samples, so a bank of clouds of the same setting stands in the
same place on both tiers and at the same size.

The sky's uniform block keeps the page's coverage, because the march reads it. A sky shader
therefore leaves its flat layer out from the block's step count, not from a zeroed coverage: the
analytic sky zeroes the coverage in its own copy of the settings, and the physical sky and its
panorama skip their flat layer while the step count is above 0.

The clouds of a reflected sky take their light from the sky that they cover: the analytic map's
clouds read the analytic sky's sun, air and overhead light, and the physical panorama's clouds read
the panorama's own color. A reflected sky is filtered for a roughness before anyone sees it, so the
simpler light of the panorama costs nothing that a viewer can see.

## Consequences

- The noise field is made on the first frame that the tier draws, before the sky maps record,
  because a page that had a sky background keeps a live map whose stages can still choose the cloud
  step while the background is a texture, and those stages bind the field. Gating the field on a
  sky background broke exactly that case: the map fell back to the flat layer where it had drawn
  its clouds, and the draw list named a texture that did not exist, so the gate was reverted.
- A page on Low or Medium downloads no cloud shader and makes no noise field. The engine test that
  a page which uses no feature that loads on first use downloads none of their files covers the
  family.
- `quality.set({ cloudSteps })` changes the sky during play. The sky's environment map keeps the
  tier its page started with, because the map picks its cloud shaders at the page's start, so a
  page that starts at 0 keeps a flat map for the whole run while its view marches. A download that
  fails reports that the environment generator's code did not download, so a broken deployment
  fails loudly instead of drawing a cloudless sky.
- The tier's environment step draws the same sky as the view: a second sky adds its light at its
  weight in the map's step as it does in the view's, the clouds take the combined overhead light,
  and a zero step count keeps the flat layer in the map.

- The view's clouds still take their sun and their overhead light from the first sky alone, in
  `sky_volume.wgsl` and `sky_volume_physical.wgsl`, while the environment map's clouds now take
  both skies. At night the view's clouds therefore miss the moon's light that the reflections
  carry. That asymmetry is not intended: both shaders should read the second sky's weight as the
  map's step does, and it waits as its own change because it moves the night pictures and needs its
  own measurement. Without the first term the map lost the
  moon's sky at night while the view kept it; without the second it lost the flat layer at every
  step count where the march drew nothing.
- A sky layer (D-242) draws after the cloud tier's draw, so an aurora stands over the clouds. The
  layer's draw is that branch's; the background pass's cloud draw comes before it.
- The image tests `clouds-volume` and `clouds-flat` compare the High tier with the flat layer of the
  same scene, on all three GPU paths and on both reference sets.
- A comparison with three.js pins `cloudSteps` to 0, because three.js draws the flat layer and the
  tier has no twin there. The scene, the light and every other effect stay as the comparison draws
  them, so the two pictures still judge the engine against three.js.
- The software renderer draws the flat layer on every image page that sets no step count of its
  own, because a software GPU cannot afford the march on every page that shows a sky. The tier's
  own six tests set their counts and draw the march on every path, so the tier's software drawing is
  judged there and the rest of the software set keeps the cost it had.
- The demo showcase's sky shows the tier (M3-J3).

## Alternatives rejected

- **An add-on that draws its own clouds.** Rejected by D-173's cloud ruling: two places for one
  feature, with two sets of settings.
- **The march inside the sky's own shader.** A flat-tier page downloads the sky's first-use file, so
  it would download the march and its noise with it.
- **A marching cloud that ignores the flat layer's pattern.** The tier would move every cloud when a
  page's preset changes, and a setting would not keep its meaning.
