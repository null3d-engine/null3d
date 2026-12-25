# D-515: The sky's light under clouds that cast shadows

Status: decided and built. Task: AAA technique 20.

Summary: While the clouds cast shadows ([D-513](D-513-cloud-shadows.md)), the engine lowers the sky's diffuse light and the sun's part of the live bounce to what clouds of that cover and depth let through. It is one value for the whole view, worked out on the processor in each frame. The clouds' shadows then hold the sun's straight beam alone. The lit shaders do not change.

## Question

The sky draws a cloud from below as bright as a thin cloud is, whatever its depth and the sun's height. `assets.skyEnvironment()` takes that brightness as light, so a closed layer gives the ground up to seven times the diffuse light of a clear sky. With the cloud shadows on, the direct sun falls to a fifth, and the scene still looks like open shade on a bright day. How does the light of the ground follow the clouds?

## Rule

- Thin or few clouds change almost nothing.
- A full, thick cover leaves the light of an overcast day: 0.3 to 1.2 on level ground with the sun 50 degrees high, and about 0.1 to 0.35 at 15 degrees, in the units of a light's intensity.
- The light moves smoothly with the cover, the depth and the sun's height. It has no step where the shadows end, and stays as it was at night.
- The clouds never dim the sky's light twice, and `intensity` scales this shade together with the shadows.
- With the cloud shadows off, every picture and every shader keeps its bytes.

## Data

The sky's diffuse light on level ground, from the harmonics of the sky's own map. "Drawn" is the light that the drawn sky holds. "Left" is that light times the share. "Bounce" is the share of the sun that the live bounce keeps, in a scene that takes its environment from this sky. No layer here has towers, and the clouds are drawn in depth.

| Cumulus, `density` 0.4 | 50°: drawn | left | bounce | 15°: drawn | left | bounce |
| --- | --- | --- | --- | --- | --- | --- |
| none | 0.28 | 0.28 | 100% | 0.18 | 0.18 | 100% |
| a quarter, 700 m deep | 0.63 | 0.62 | 100% | 0.39 | 0.38 | 100% |
| half, 700 m deep | 0.98 | 0.86 | 79% | 0.60 | 0.48 | 76% |
| three quarters, 700 m deep | 1.33 | 0.93 | 39% | 0.81 | 0.39 | 36% |
| whole, 100 m deep | 0.68 | 0.67 | 87% | 0.42 | 0.40 | 83% |
| whole, 700 m deep | 1.68 | 0.90 | 26% | 1.03 | 0.21 | 25% |
| whole, 2,500 m deep | 1.86 | 0.71 | 8% | 1.13 | 0.10 | 8% |

The part of the ground in shade under one layer 700 m deep without towers, against the layer's `coverage`. Each value is the mean of drawn pictures for two seeds and suns 20 and 50 degrees high, with the shade at full cover as 1.

| `coverage` | 0.1 | 0.2 | 0.3 | 0.4 | 0.5 | 0.6 | 0.7 | 0.8 | 0.9 | 1 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Clouds drawn in depth | 0 | 0 | 0.03 | 0.12 | 0.34 | 0.66 | 0.88 | 0.96 | 0.99 | 1 |
| Flat clouds | 0.01 | 0.04 | 0.10 | 0.19 | 0.31 | 0.46 | 0.61 | 0.76 | 0.86 | 1 |

The model follows the two-stream solution that the cloud shadows use, so the shade and the diffuse light come from one model of a cloud.

## Decision

1. **The clouds count as one sheet.** The layers above the camera give one cover and one mean depth. The depth takes the factor of the cloud shadows, so a cloud that shades the ground more also dims the sky more.
2. **The share is a ratio of two lights.** One is the light that comes down through the sheet: the direct sun and the clear sky's light, each by the two-stream solution, with what the ground sends back up and the clouds return. The other is the light that the drawn sky already holds, from its cover and the brightness that the engine draws clouds with. So clouds that the sky's map already holds count once. Clouds that a scene names for the shadows alone, over a clear sky, seldom dim its light: a thick cloud under a high sun passes about as much as a blue sky gives.
3. **It never brightens.** Where the clouds would pass more light than the sky holds, the light stays.
4. **It starts as the clouds close.** Separate small clouds stand in the sun, and their sides light the ground as they are drawn. The share takes effect smoothly from a tenth of the sky under cloud to nine tenths.
5. **It fades with the shadows, once the sun is below the horizon.** From a sun 20 degrees high to one 10 degrees below the horizon, the light on level ground under a closed sky falls at each step. The sky's share uses the sun of the sky, so a moon that casts the light changes nothing. The bounce uses the light that casts the shadows.
6. **The shadows leave the scattered light out.** The sky's light holds what the clouds scatter down, so the shadow map must not give it a second time from the sun's direction. Before this, a tree under a cover of 95% cast a sharp shadow: in Island's square at Midday, sunlit paving was 1.8 times as bright as shaded paving. The map mixes from the whole light under a cloud to the straight beam alone, by how far the drawn sky's own clouds close. Each layer has its own share, from the clouds at its height and above, because it shades only what lies under it. So a peak between a closed layer and a cirrus sheet loses only what the cirrus takes, and the camera's height and the scene's `altitude` change nothing. Land above all the clouds keeps its full sun, because the shadows leave out the clouds under a point. Clouds that a scene names for its shadows alone take one share for all layers, from the whole of the drawn sky. It takes no part in a scene whose environment is not the sky's, or whose sky is clear. The gaps keep the full sun. Fog and far land read the same map.
7. **The bounce takes two factors.** Its sky part follows the harmonics, which the share has already scaled. Its sun part takes the mean of the sun under the sheet, without the scattered light that the sky's part holds, as the shadow map does. Only the clouds over the grid's lowest probes count, so a grid in a valley takes the shade of the clouds above it, and a grid on a peak over the clouds keeps its sun. No part takes both. Without the sky's light, a closed layer 700 m deep leaves the bounce about half the sun.
8. **The share belongs to the light on screen.** The sky's map fills over many frames and then eases to its new light, so the light lags behind the clouds. The cover and the depth of the clouds are those of the sky that gave the light, and through an ease the old and the new share mix by the light that each sky adds. A sky that closes or clears at once then moves the ground's light in step with the map. The sun is the one of the present frame.
9. **The environment's `intensity` counts.** The shadows leave out only as much scattered light as the environment gives back: a third of it at an `intensity` of 0.33, and none at 0.
10. **Towers shade the sun's part of the bounce.** A tower stands high over its layer, so its shadow grows long under a low sun. The share counts the shadows of a layer's towers by their mean width, height and life. They leave the sky's share alone. A layer with towers in every cell, 2,500 m wide clouds and a `density` of 0.4 was drawn once with towers and once without. The towers took 5% of the sun at 20 degrees, 3.5% at 50 and 4% at 80, and the share takes 6%, 4% and 3%.
11. **The bounce counts the ground in shade, not the cover.** A cover of 0.3 shades almost no ground, and a cover of 0.8 shades nearly all of it. So each layer's cover passes through a curve first: one for clouds drawn in depth, one for flat clouds. Both stay within 0.05 of the measured parts. The sky's share keeps the cover, because the sky's light depends on the clouds seen in it.

Rejected:

- **Lower the brightness of the drawn clouds.** It changes the picture of every scene with clouds, also without the shadows.
- **A share for each place, from the shadow map.** The diffuse light under a cloud comes from the whole sky, so a hard patch in it would be wrong. A blurred one needs another read in every lit pixel.
- **Dim reflections as well.** They would no longer match the sky that the eye sees beside them.

## Consequences

- Lights that a scene sets by hand stay as they are: an ambient light, a hemisphere light, an HDRI. The docs say so.
- The gap between two clouds dims as much as the ground under them.
