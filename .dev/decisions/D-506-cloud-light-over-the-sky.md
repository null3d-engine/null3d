# D-506: How volumetric clouds blend over the sky

Status: decided and built.

Summary: A volumetric cloud's light is weighted by its opacity once, and the cloud takes the background fog's color as the sky behind it does. One library function, `fogged_cloud`, does both for the three cloud shaders. On the 8-bit path, the cloud and the sky mix as light, before the tone curve. An add-on's sky layer takes the fog in the same way.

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

## Look

The new blend looks better. Thin edges lose their dark outline, and far clouds fade into the haze at the horizon. A sky with thin clouds draws them brighter than before.

## Decision

The sky layer passes its color through `fogged_background` before the tone curve. A layer that only adds light, such as an aurora, fades into the haze in the same way.

`fogged_cloud` divides the march's light by the opacity, takes the result through `fogged_background`, and returns the opacity for the blend. The library function `cloud_over_sky` gives the three draws their color for the blend. On the HDR path that is the cloud's light times its opacity, once.

The 8-bit path has the sky in the target after the tone curve. A mix of two colors after the curve is darker and grayer than the curve of the mixed light, so half-opaque clouds before a bright sky drew gray. There the draw reads the sky's own light again and mixes it with the cloud's. It puts the mix through the tone curve and takes off the share of the sky that the blend keeps. The target then holds the color that the HDR path shows. This costs one more read of the sky for each pixel, on that path alone.

The sky behind the clouds comes from the function that draws it, for each kind of sky. The analytic sky's clouds take their soft light from the same function, with one change: the air scatters as much light away from the sun as toward it, at twice the strength. The sky's own formula is much darker opposite the sun, and with it the clouds there would be nearly black under a low sun. One factor on that formula cannot cure this, because the loss follows the direction.

A star, a moon or the sun's disc behind a cloud is in the target and not in that read of the sky, so it keeps the plain blend.

The division takes an opacity of at least 0.001. A pixel under that stays nearly clear, because the blend still uses its true opacity.

Rejected: blending the march's light as it is, with the fog's color added by the opacity. It gives the same picture on the HDR path. On the 8-bit path the tone curve would read the light already dimmed by the opacity, so thin clouds would take a different curve from thick ones.

## Consequences

Every picture with volumetric clouds changes at the clouds' thin edges, and more where a scene gives its background fog. Scenes that raised the clouds' coverage or density against the dark edges may lower them.
