# D-560: A light reference for Creek and Island

Status: decided and built.

Summary: `bun tools/light-reference.ts` compares the engine's light in Creek and Island with light that a slow tracer follows through every bounce. The engine casts the tracer's rays at the running scene and draws the color and the glow of each surface for it, so no material needs a reader of its own. White cards on walls and ground give the figures.

## Question

The two test rooms of [D-547](D-547-area-lights-rough-diffuse-and-light-reference.md) show how much light the probe grid loses after its first bounce. How can a test-only tracer show the same in Creek and Island? Their surfaces take their colors from maps, vertex colors and shaders of their own. Sun, sky, lamps and lit windows light them.

## Rule

- The tracer follows light through every bounce, from the sky, the sun or moon, the lamps and the glowing surfaces.
- It uses the engine's own rules for a surface: the rough diffuse shape, the light that the shine takes from the diffuse part, and the shine itself.
- It costs no page anything. It lives under `tests/` and `tools/`.
- A new house, prop or material in a scene needs no change in it.
- The engine and the tracer agree wherever the engine's light is exact.

## Design

`tests/pages/light-reference.ts` runs the scene's own sketch inside `light-reference-sketch.ts`. The sketch lets the scene settle, stops its updates and then works in four steps.

1. **The engine's light.** White, matte cards stand flat against walls and ground. Such a card shows the light itself. The engine draws them with its shadows, ambient occlusion, probe grid and screen-space bounce light. The tone curve, bloom, fog and cloud shade are off. The step repeats with the screen-space bounce light off, where a preset has it on.
2. **The sky.** The engine draws a white ball far above the scene, under the environment and the lights with no place. A fit to the ball gives the light from each direction as nine harmonics, the same nine that the engine's diffuse light holds. So the sky counts in the engine's own units, with every factor of the hour in it.
3. **The colors.** The engine draws the scene around the eye twice: under one even white light, and with every light off. The second picture is each surface's glow. The first, less the glow and over the share that the shine leaves, is its diffuse color. Each pixel's ray finds its surface, and the color goes into a store by object, side and place.
4. **The tracer.** `tests/lib/light-tracer.ts` follows paths from each card. `scene.raycastBatchFaces` casts them against the scene's triangles. Each surface looks up its color and glow in the store, and takes its gloss from its material's row in the engine's memory.

A lookup tries the surface's own quarter meter first, then the mean of its object on that side, then the mean of all surfaces that face the same way. The report counts how often each answered, because the first is exact and the last is a guess.

The tracer sums the light in 16 parts: four sources by the surfaces met, which are none, one, two, or three and more. Each path ends by chance once it is faint, and the paths that stay carry its share, so the mean does not move. A path meets 64 surfaces at most, and the result counts the paths that the limit cuts. The result names its standard error.

### Rules of the scenes

- **Leaf cards** have holes that a ray cannot see. The engine draws the plants' layer alone before black and before white, and what the white adds came through holes. The tracer lets the same share of rays pass each card, by kind of plant.
- **A lamp's flame** is black and glows. The lamp's light already stands for it, so the flame gives none. Surfaces within half a meter of a lamp do not shade it, because they are its own glass and frame.
- **Lights with no place**, such as hemisphere lights, count as part of the sky. A ray that leaves the scene takes them. The engine adds them everywhere, also in a closed corner, so a part of the engine's surplus in deep shade is theirs.

## Options rejected

- **A reader of each material in TypeScript.** Island's surfaces come from many shaders with maps, and a second copy of each would drift from the first without a failing test.
- **The bake's `albedo` callback.** It gives three mean colors for a whole town. The reference would then share the bake's error and could not show it.
- **A tracer in a compute shader.** The engine's rays run on the job workers already, and WebGL2 has no compute shaders.
- **The sky from its picture.** The visible sky and the light that a scene takes from it differ by a factor for each hour (`environmentAt`), which the ball includes.

## Limits

- The sky's light is as smooth as the engine's own: nine harmonics, with no sharp horizon.
- Rays meet each mesh's own triangles. Vertex movement in a shader, a character's pose and skins do not show.
- A material whose shader changes its roughness or metalness counts with the values of its options.
- Light through leaves, water and glass counts as light that a matte surface sends back.
- A surface that no picture shows takes a mean color. The survey looks in seven directions from the eye, so a spot covers its surroundings and not the next street.
- The figures hold for the diffuse light on a surface. Reflections in water and glass are not compared.

## Data

DATA

## Tests

- `tests/lib/light-tracer.test.ts` holds the tracer against light known another way: the box room's own tracer bounce by bounce, a closed ball whose light is a plain series, a white rough ball that must keep all light, and the engine's formula for point, rectangle and tube lights.
- `tests/lib/light-survey.test.ts` and `tests/lib/light-scene.test.ts` hold the exposures, the fit of the sky, the store of colors, the holes of leaf cards, the flame rule and the reading of gloss.
- `tests/image/scene-light-reference.spec.ts` runs the whole page on WebGL2. In the red and green room, the total light at three cards is within 3% of the box room's tracer, which knows the walls' colors. In a court under a sun, a point light, a rectangle light and a hemisphere light, the engine's direct light and the traced one agree within 5% at four cards. A glowing panel's light is within 12% of a sum over its face.
- Creek and Island have no test that draws them. The tool runs them by hand.

Fault probes: 25 faults planted in the tracer and the survey, one at a time, each failed a unit test. They include a tracer that stops after two bounces, a shine that keeps its light in the diffuse part, leaf cards that let nothing through, and a flame that lights twice. Two faults showed only in the browser test: cards that take no shadow, and a hemisphere light that does not reach the ball.

## Consequences

- `tools/light-reference.ts` measures a change to the engine's bounce light before and after. A new probe grid, a new bake or a new screen effect shows its gain in the same figures.
- [Light, shadow, sky and air](../aaa-light.md#measure-the-light-against-a-reference) says how to run it and read it.
- A new spot is one entry in `tests/lib/light-reference-scenes.ts`: an eye, a target and the directions of its cards.
