# D-524: Heat shimmer as an effect of the particles add-on

Status: decided and built. `createHeatShimmer` draws on WebGPU, compatibility mode and WebGL2. Its picture test passes on each path with no anti-aliasing, FXAA, MSAA and temporal anti-aliasing, and its frame path allocates nothing. The view from under the water draws the same picture to the byte with the shared waves. The core's WebAssembly files and the production build's worker scripts have the same bytes as without the change, so the engine's core and workers gain no byte from them.

Summary: `createHeatShimmer` of `@null3d/particles` bends the picture behind boxes of hot air. It is a custom effect over the scene's color and depth, so the engine has no code for it. The waves of the bend are the shader library's `null3d::bend`, which the view from under the water uses too.

## Question

Air wobbles over hot paving, roofs and fire. How does a scene get that on every GPU path, with no cost for a scene that does not ask for it?

## Rule

- Things in front of the hot air, and the picture's edge, keep their places.
- The far ground bends and the near ground does not, with no setting for distance alone.
- The same look on WebGPU, compatibility mode and WebGL2, with each kind of anti-aliasing.
- The code of the bend exists once.

## Decision

- **Place.** The effect belongs to the particles add-on, beside smoke and fire. It runs in the chain of custom effects: after temporal anti-aliasing, and before depth of field, motion blur and bloom. So it bends the finished picture, and leaves no trail in the history. The chain runs in the camera's view alone, so mirrors and probes show no shimmer.
- **Hot air.** The scene places up to three level boxes. The heat falls evenly from the floor to the top. So the heat along a line of sight is its length in the box times the heat at the middle of that length, with no steps to add up. Three boxes fill the 32 numbers that an effect holds.
- **Distance.** The bend grows with the length of the line in the hot air, up to the thing that the pixel shows, and levels off. A flat view over a far road crosses much of it, and a steep view of near ground little.
- **Near things.** A pixel that shows a thing before the hot air has no hot air on its line. Where the bent place shows a thing nearer than the hot air, the pixel keeps its own color. Without this test a post in front of the air shows a second, wavering rim.
- **Ripples.** The waves belong to directions in the world and rise with time. Their size is a power of two, blended with the next one, so they join up over a full turn of the view.
- **The shared bend.** An add-on's shader can import only the engine's library, so the waves live there as `null3d::bend`. The library is part of the shader compiler, and a page downloads only the compiled effect.

## Options ruled out

- A pass of the engine: it would add code to every page, for a look that few scenes want.
- A bend inside the materials: each hot surface would need its own shader, and air over a roof has no surface.
- A height band over all of the world: it bends the air in the shade too. One wide, low box does the same where the scene wants it.

## Consequences

The docs page of the particles add-on describes the effect, and the skills name it as a technique. `tests/image/heat-shimmer.spec.ts` checks the rules on the three paths.
