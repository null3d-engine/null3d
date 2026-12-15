# D-480: Shadow lengths in world units, with the meter as the engine's unit

Status: decided and built. The shadow lengths stay in world units, and the docs say so. The engine has no scene unit scale beside the physical sky's own.

Summary: The shadow `bias`, `normalBias` and `contactDistance` are lengths in world units, and so is the distance at which the lighting check names W1447. The engine takes a world unit as a meter, as glTF does. A scene built in another unit scales its models to meters or scales those values. A unit scale for the shadows alone would leave every other length in meters.

## Question

A game whose world unit is the inch gets the shadow defaults at 1/39.37 of the size they have in meters. `bias` 0.01 moves a surface 0.254 mm, `normalBias` 0.02 moves it 0.508 mm, `contactDistance` 0.3 reaches 7.6 mm, and W1447 names only a light within 1 inch. Should the engine scale these lengths by a scene unit, or keep them in world units and leave the scaling to the scene?

## Rule

There is one clear way to do each task (design principle 10). Every length that a user gives in one scene must be in one unit. So a setting's unit must hold for every feature that reads those lengths.

## Data

The engine reads world units as meters in many places beside the shadows:

| Feature | Length | Where it is stated |
| --- | --- | --- |
| Math helpers | Units are meters and radians | `docs/api/math.md`, Conventions |
| Point and spot lights | Candela, falling off with the square of the distance; `range` in meters | `docs/api/lights.md` |
| Directional shadows | `distance: 'auto'` is at least 1 m, and 200 m until a receiver shows | `docs/api/lights.md` |
| Depth of field | A focal length in millimeters, with world units counted as meters | `docs/api/post.md` |
| Subsurface scattering | `subsurfaceRadius` in world units taken as meters | `docs/api/material-layers.md` |
| Water, wind | Heights and areas in meters, speeds in meters a second | `docs/api/water.md`, `docs/api/wind.md` |
| Physical sky | `metersPerUnit`, the one scale, which the sky's scattering alone reads | `docs/api/environment.md` |

The sky's scale converts the scene's distances into a fixed model of the real air, whose heights and scattering lengths no user gives. So it changes no length that the user gives, and it keeps the rule. Every other length in the table comes from the user or from a default that the user can replace.

How the data was produced: a search of the published docs and the public types for the units of each length.

## Look

The options look the same once the lengths are right: a bias of 1 cm draws the same shadow whichever way it was given.

## Decision

The shadow lengths stay in world units, and the docs say so. The scene units section of `docs/concepts/shadows.md` gives a scene in another unit two ways. It can scale its models to meters, such as by 0.0254 for inches, so every shadow default holds. Its lights, cameras and other settings then take meters too, because a parent's scale moves a light but changes neither its range nor its size.

Or the scene can give each length in its own unit. W1447's distance then stays one world unit, and the page points to `?view=shadows-local`. Point and spot lights also need about 1,550 times the candela in inches, because light fades with the square of the distance in world units.

Rejected:

- **A scene unit scale for the shadow lengths alone.** A scene in inches would then get the right biases. Its light falloff, its ranges, the shadow distance floor, depth of field, subsurface scattering and the add-ons' lengths would stay in meters. One scene would hold two units, against the rule.
- **A scene unit scale for every length the engine reads.** It reaches every feature in the table, the add-ons and the shaders, and each light's falloff, since candela and lux count meters. A transform on the models gives less, since lights, cameras and settings keep their own lengths. But it gives the shadow defaults their meaning at no cost, and the docs say how.
- **A scene unit scale for the engine's defaults and thresholds alone, with the user's values in world units.** The shadow defaults and W1447 would then fit an inch scene. The light falloff, the shadow distance floor and every add-on's defaults would need the scale too, or the scene would mix scaled and unscaled defaults. That is the cost of the option above, for a smaller part of the lengths.
- **W1447's distance as a multiple of the light's bias.** The warning asks the user to raise the bias, which would raise the distance, so the warning would not clear.
- **W1447's distance in texels of the light's tile.** It changes the check that [D-455](D-455-shadow-acne-near-strong-local-lights.md) measured in meters, and the tile's texels change with the preset.

## Consequences

- The doc comments of `DirectionalShadowOptions` and `LightShadowOptions` in `packages/engine/src/scene/scene.ts` give `bias`, `normalBias` and `contactDistance` in world units, each default with its size in meters.
- `docs/concepts/shadows.md` holds the scene units section. `docs/api/lights.md` and the W1447 paragraph of `docs/api/scene.md` link to it.
- D-455's rule that a user's biases keep their meaning in meters reads a meter as one world unit, as this record does.
