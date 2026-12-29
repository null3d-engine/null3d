# D-560: A light reference for Creek and Island

Status: decided and built.

Summary: `bun tools/light-reference.ts` compares the engine's light in Creek and Island with light that a slow tracer follows through every bounce. The engine casts the tracer's rays at the running scene. It also draws the color and the glow of each surface, so no material needs a reader of its own. White cards on walls and ground give the figures.

## Question

The two test rooms of [D-547](D-547-area-lights-rough-diffuse-and-light-reference.md) show how much light the probe grid loses after its first bounce. How can a test-only tracer show the same in Creek and Island? Their surfaces take their colors from maps, vertex colors and shaders of their own. Sun, sky, lamps and lit windows light them.

## Rule

- The tracer follows light through every bounce. The light comes from the sky, the sun or moon, the lamps and the glowing surfaces.
- It uses the engine's own rules for a surface: the rough diffuse shape, the light that the shine takes from the diffuse part, and the shine itself.
- It costs no page anything. It lives under `tests/` and `tools/`.
- A new house, prop or material in a scene needs no change in it.
- The engine and the tracer agree wherever the engine's light is exact.

## Design

`tests/pages/light-reference.ts` runs the scene's own sketch inside `light-reference-sketch.ts`. The sketch lets the scene settle, stops its updates and then works in four steps.

1. **The engine's light.** White, matte cards stand flat against walls and ground. Such a card shows the light itself. The engine draws them with its shadows, ambient occlusion, probe grid and screen-space bounce light. The tone curve, bloom, fog and cloud shade are off. The step repeats with the screen-space bounce light off, where a preset has it on.
2. **The sky.** The engine draws a white ball far above the scene, under the environment and the lights with no place. A fit to the ball gives the light from each direction as nine harmonics, as many as the engine's diffuse light holds. The sky then counts in the engine's units, with every factor of the hour in it.
3. **The surfaces.** The engine draws the scene around the eye three times: under one even white light, in an even white surround, and with every light off. The last picture is each surface's glow. The first, less the glow and over the share that the shine leaves, is its diffuse color. A mirror sends back the surround and not the even light, so the second less the first is the mirror. Each pixel's ray finds its surface, and what the pictures show goes into a store by object, side and place.
4. **The tracer.** `tests/lib/light-tracer.ts` follows paths from each card. `scene.raycastBatchFaces` casts them against the scene's triangles. Each surface looks up its color, mirror and glow in the store, and takes its roughness from its material's row in the engine's memory.

A lookup tries the surface's own quarter meter first, then the mean of its object on that side, then the mean of all surfaces that face the same way. The report counts how often each answered, because the first is exact and the last is a guess.

The tracer sums the light in 16 parts: four sources by the surfaces met, which are none, one, two, or three and more. Each path ends by chance once it is faint, and the paths that stay carry its share, so the mean does not move. A path meets 64 surfaces at most, and the result counts the paths that the limit cuts. The result names its standard error.

### Rules of the scenes

- **Leaf cards** have holes that a ray cannot see. The engine draws the plants' layer alone before black and before white, and what the white adds came through holes. The tracer lets the same share of rays pass each card, by kind of plant.
- **A lamp's flame** is black and glows. The lamp's light already stands for it, so the flame gives none. Surfaces within half a meter of a lamp do not shade it, because they are its own glass and frame.
- **Lights with no place**, such as hemisphere lights, count as part of the sky. A ray that leaves the scene takes them. The engine adds them everywhere, also in a closed corner, so a part of the engine's surplus in deep shade is theirs.
- **Mist, fireflies and other things in the air** are in no picture, and no ray meets them.
- **A card must be in plain view.** The page checks each card under the even white light and stops with the card's name when something stands before it.

## Look

No page draws differently. The reference only measures.

## Options rejected

- **A reader of each material in TypeScript.** Island's surfaces come from many shaders with maps, and a second copy of each would drift from the first without a failing test.
- **The bake's `albedo` callback.** It gives three mean colors for a whole town. The reference would then share the bake's error and could not show it.
- **Metal from the material's own value.** Scanned models set a metalness of 1 and let a map take it out. Creek's stone gate then counted as stone and mirror at once, and sent back 1.3 times the light that reached it.
- **A tracer in a compute shader.** The engine's rays run on the job workers already, and WebGL2 has no compute shaders.
- **The sky from its picture.** The visible sky and the light that a scene takes from it differ by a factor for each hour (`environmentAt`), which the ball includes.

## Limits

- The sky's light is as smooth as the engine's own: nine harmonics, with no sharp horizon. They fall below zero in places, and the tracer keeps that, because the engine's own sum does. Cut off at zero, a sky that is white above and black below comes out about 2% too bright on a wall.
- Rays meet each mesh's own triangles. Vertex movement in a shader, a character's pose and skins do not show.
- A material whose map or shader changes its roughness counts with the value of its options. Its mirror keeps its share of even light, but it spreads that light too far or too little.
- An occlusion map darkens a surface's color and its mirror here, as it darkens the engine's own even light. By the engine's formula, a color of 0.6 with an occlusion of 0.6 counts as 0.48. Light that a crack swallows is lost in the real wall too, but the figure is the map's and not a measurement.
- Every lamp casts shadows in the tracer. A lamp with no shadows in the engine lights the far side of a wall there, as Island's street lamps do, so the engine can show more light than the tracer at night.
- A lamp that the scene leaves dark, because its pool of lights follows the eye, gives no light in either figure.
- Light through leaves, water and glass counts as light that a matte surface sends back.
- A surface that no picture shows takes a mean color. The survey looks in seven directions from the eye, so a spot covers its surroundings and not the next street.
- The figures hold for the diffuse light on a surface. Reflections in water and glass are not compared.

## Data

DATA

## Tests

- `tests/lib/light-tracer.test.ts` holds the tracer against light known another way. The box room's own tracer agrees bounce by bounce. A closed ball gives plain sums for a glowing wall, a sun and a lamp through every bounce, and a white rough ball keeps all light. The engine's formula gives point, spot, rectangle and tube lights. The shader library's cases of `direct_light`, which every GPU path draws, give the rule of a surface.
- `tests/lib/light-survey.test.ts` and `tests/lib/light-scene.test.ts` hold the exposures, the fit of the sky and the store of surfaces. They also hold the holes of leaf cards, the flame rule and the reading of lights, mirrors and gloss.
- `tests/image/scene-light-reference.spec.ts` runs the whole page on WebGL2. In the red and green room, the total light at three cards is within 3% of the box room's tracer, which knows the walls' colors. In a court under a sun, a point light, a rectangle light and a hemisphere light, the engine's direct light and the traced one agree within 5% at four cards. A glowing panel's light is within 12% of a sum over its face. Walls whose map takes their metal out give the light of plain walls within 3%, and walls whose map keeps it send their light back by the mirror.
- Creek and Island have no test that draws them. The tool runs them by hand.

Fault probes: 40 faults planted in the tracer and the survey, one at a time, each failed a unit test. Among them are a tracer that stops after two bounces, a sun or a lamp that lights only the first surface, plain Lambert in place of the rough shape, and leaf cards that let nothing through. Two faults show only in the browser test: cards that take no shadow, and a hemisphere light that does not reach the ball. Metal read from the material's own value gave 3.68 there where 0.82 is right.

## Consequences

- `tools/light-reference.ts` measures a change to the engine's bounce light before and after. A new probe grid, a new bake or a new screen effect shows its gain in the same figures.
- [Light, shadow, sky and air](../aaa-light.md#measure-the-light-against-a-reference) says how to run it and read it.
- A new spot is one entry in `tests/lib/light-reference-scenes.ts`: an eye, a target and the directions of its cards.
