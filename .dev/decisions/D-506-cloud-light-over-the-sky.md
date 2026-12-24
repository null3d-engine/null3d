# D-506: How volumetric clouds blend over the sky and find a tower's surface

Status: decided and built.

Summary: A volumetric cloud's light is weighted by its opacity once, and the cloud takes the background fog's color as the sky behind it does. One library function, `fogged_cloud`, does both for the three cloud shaders. An add-on's sky layer takes the fog in the same way. The layered clouds place a tower's surface with a short walk around the coarse entry, which costs less than a walk along the whole ray and changes at most one pixel in 10,000 of the test scenes.

## Question

How does the draw put the clouds' march over the sky, with the background's fog and the tone curve?

## Rule

A half-opaque cloud over a sky is half the cloud's light and half the sky's. A cloud in fog that hides the background shows the fog's color, as the sky does. Every cloud shader follows the same rule, and so does an add-on's sky layer.

## Data

The march returns light that already holds the cloud's opacity. The draw multiplied that light by the opacity again, so a pixel with opacity `a` kept `a * a` of the cloud's light over `1 - a` of the sky. A pixel at half opacity showed half of the cloud light that it should.

The draw also dimmed the cloud by the background fog's share and added none of the fog's color. At a share of 1, the clouds drew black over a sky that had taken the fog's color.

The sky layer shader (`background_layer.wgsl`) had the fog fault alone. Its add-on gives the color and the coverage apart, so nothing weighted the color twice.

Two checks hold the rule:

- `fog::fogged_cloud` in the shader library test holds a half-opaque cloud of known light, with no fog and in full fog, a nearly clear pixel and a dense cloud. It checks the function, and not the draws that call it.
- `tests/image/cloud-fog.spec.ts` draws the analytic, physical and layered skies in fog that hides the background, and holds the sky to one color. It draws a sky layer that covers the sky in the same fog. It fails with the old blend, whose blocks of pixels range from black to 144 levels of 255.

The sky map that lights the scene (`sky_volume_env.wgsl` and `sky_volume_panorama.wgsl`) adds the march's light to the sky's share as it is. It has neither fault.

### The search for a tower's surface

The march finds a coarse entry into a tower, then places the surface in fine detail. It did so with a walk of 16-meter steps from the near end of the ray, up to 1,024 of them. A crossing counted only within 45 meters of the coarse entry.

The proof stopped that walk after 10 steps, so it saw only the first 160 meters of the layers. The scenes are a flat mirror under towers and the test sky of `clouds-layers`, at 1600 x 900 on High with WebGPU, against the full walk:

| Search | Pixels that change, mirror | Pixels that change, towers | Largest change, in levels of 255 |
| --- | --- | --- | --- |
| Stopped after 10 steps | 0.012% | 0.425% | 24 |
| Only within 60 meters of the coarse entry | none | 0.010% | 25 |
| No surface at all | under 0.001% | 0.011% | 92 |

So the picture does not need the long walk. The few pixels that change lie at the towers' edges. The short search and the full walk also drew six scenes on WebGPU, in compatibility mode and on WebGL2. The scenes are a flat mirror, rippled water, rippled water under drifting clouds, a turning camera, the towers, and a sea of cloud from above. Only the towers changed: 0.010% of the pixels on each path, by 29 levels at most.

The mirror scene gave the time of the reflection pass, on a MacBook Pro in Chrome with WebGPU at High. The two searches ran in turns on one build, five rounds each, and the table gives the medians. Other work ran on the machine, at a load of 8 to 33, so the figures are rough:

| Reflection | Whole-ray walk | Short search |
| --- | --- | --- |
| 800 x 450 | 23.1 ms | 19.3 ms |
| 400 x 225 | 10.7 ms | 8.1 ms |
| 800 x 450, the camera turning | 28.0 ms | 19.5 ms |

Each turning round holds only two or three readings.

## Look

The new blend looks better. Thin edges lose their dark outline, and far clouds fade into the haze at the horizon. A sky with thin clouds draws them brighter than before.

The short search for a tower's surface looks the same as the long walk. Four cheaper marches look worse. Half and a third of the steps draw contour lines in a cloud's body, and so does a march without its short steps at the edge. A mirror whose clouds draw at half or a quarter of its size shows softer cloud edges, and changes 7% and 17% of its pixels by more than 4 levels. Both stay steady while the camera turns.

## Decision

The sky layer passes its color through `fogged_background` before the tone curve. A layer that only adds light, such as an aurora, fades into the haze in the same way.

`fogged_cloud` divides the march's light by the opacity, takes the result through `fogged_background`, and returns the opacity for the blend. The draw applies the tone curve to that color and multiplies by the opacity once. The tone curve therefore reads the cloud's own light on the 8-bit path too.

The division takes an opacity of at least 0.001. A pixel under that stays nearly clear, because the blend still uses its true opacity.

Rejected: blending the march's light as it is, with the fog's color added by the opacity. It gives the same picture on the HDR path. On the 8-bit path the tone curve would read the light already dimmed by the opacity, so thin clouds would take a different curve from thick ones.

The layered march looks for a tower's fine surface within 60 meters of the coarse entry. A ray without a coarse entry looks for none. Every view that marches the layers gains, not only a mirror.

Rejected for the march:

- Fewer steps, and no short steps at the edge: contour lines in the clouds.
- Three light steps in place of six: the saving is too small to change the light.

A reflection draws its clouds at its own size. Half that size each way would need a cloud pass of its own for each reflection, which was not built or timed. A whole reflection of 400 x 225 bounds the gain: at most 58% off the time at 800 x 450.

## Consequences

Every picture with volumetric clouds changes at the clouds' thin edges, and more where a scene gives its background fog. Scenes that raised the clouds' coverage or density against the dark edges may lower them.
