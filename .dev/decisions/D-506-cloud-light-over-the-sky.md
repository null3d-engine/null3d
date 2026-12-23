# D-506: How volumetric clouds blend over the sky

Status: decided and built.

Summary: A volumetric cloud's light is weighted by its opacity once, and the cloud takes the background fog's color as the sky behind it does. One library function, `fogged_cloud`, does both for the three cloud shaders.

## Question

How does the draw put the clouds' march over the sky, with the background's fog and the tone curve?

## Rule

A half-opaque cloud over a sky is half the cloud's light and half the sky's. A cloud in fog that hides the background shows the fog's color, as the sky does. Every cloud shader follows the same rule.

## Data

The march returns light that already holds the cloud's opacity. The draw multiplied that light by the opacity again, so a pixel with opacity `a` kept `a * a` of the cloud's light over `1 - a` of the sky. A pixel at half opacity showed half of the cloud light that it should.

The draw also dimmed the cloud by the background fog's share and added none of the fog's color. At a share of 1, the clouds drew black over a sky that had taken the fog's color.

The two checks below fail with the old blend:

- `fog::fogged_cloud` in the shader library test holds a half-opaque cloud of known light, with no fog and in full fog, a nearly clear pixel and a dense cloud.
- `tests/image/cloud-fog.spec.ts` draws the analytic, physical and layered skies in fog that hides the background, and holds the sky to one color.

The sky map that lights the scene (`sky_volume_env.wgsl` and `sky_volume_panorama.wgsl`) adds the march's light to the sky's share as it is. It has neither fault.

## Look

The new blend looks better. Thin edges lose their dark outline, and far clouds fade into the haze at the horizon. A sky with thin clouds draws them brighter than before.

## Decision

`fogged_cloud` divides the march's light by the opacity, takes the result through `fogged_background`, and returns the opacity for the blend. The draw applies the tone curve to that color and multiplies by the opacity once. The tone curve therefore reads the cloud's own light on the 8-bit path too.

The division takes an opacity of at least 0.001. A pixel under that stays nearly clear, because the blend still uses its true opacity.

Rejected: blending the march's light as it is, with the fog's color added by the opacity. It gives the same picture on the HDR path. On the 8-bit path the tone curve would read the light already dimmed by the opacity, so thin clouds would take a different curve from thick ones.

## Consequences

Every picture with volumetric clouds changes at the clouds' thin edges, and more where a scene gives its background fog. Scenes that raised the clouds' coverage or density against the dark edges may lower them.
