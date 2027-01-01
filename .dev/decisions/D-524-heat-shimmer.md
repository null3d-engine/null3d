# D-524: Heat shimmer as an effect of the particles add-on

Status: decided and built. `createHeatShimmer` draws on WebGPU, compatibility mode and WebGL2, and its frame path allocates nothing. The Island showcase draws it over its town. On an Apple M3 Max at High, its pass takes 0.56 to 0.91 ms of GPU time a frame over the Island route by day. The phone cost is not measured.

Summary: `createHeatShimmer` of `@null3d/particles` bends the picture behind boxes of hot air. It is a custom effect over the scene's color and depth, so the engine has no code for it. The waves of the bend are the shader library's `null3d::bend`, which the view from under the water uses too.

## Question

Air wobbles over hot paving, roofs and fire. How does a scene get that on every GPU path, with no cost for a scene that does not ask for it?

## Rule

- Things in front of the hot air, and the picture's edge, keep their places.
- The far ground bends and the near ground does not, with no setting for distance alone.
- The same look on WebGPU, compatibility mode and WebGL2, with each kind of anti-aliasing.
- The code of the bend exists once.

## Decision

- **Place.** The effect belongs to the particles add-on, beside smoke and fire. It runs in the chain of custom effects: after temporal anti-aliasing, and before depth of field, motion blur and bloom. So it bends the finished picture, and leaves no trail in the history. Mirrors and probes draw with no effects, so they show no shimmer. A second view on the canvas draws into the scene's color before the chain, so the main camera's air can bend it.
- **Hot air.** The scene places up to three level boxes. The heat falls evenly from the floor to the top. So the heat along a line of sight is its length in the box times the heat at the middle of that length, with no steps to add up. Three boxes fill the 32 numbers that an effect holds.
- **Distance.** The bend grows with the length of the line in the hot air, up to the thing that the pixel shows, and levels off. The length counts as a share of the box, so a line through a fire bends as much as one over a road. A share of a very wide box would leave a desert almost still, so a box counts as at most 200 m wide. A flat view over a far road crosses much of it, and a steep view of near ground little.
- **Near things.** A pixel that shows a thing before the hot air has no hot air on its line. Where the bent place shows a thing nearer than the hot air, the pixel keeps its own color. The read of the color blends four pixels, and MSAA blends a thing's edge into the pixel beside it. So the check reads the depth at the corners of two squares round the bent place, half a pixel and one and a half pixels out. A check of one pixel leaves thin lines of a post's color beside it: 761 pixels of a 1280 x 720 picture of the test scene with MSAA, 501 with no anti-aliasing and 566 with temporal anti-aliasing. The wider check leaves none in that scene. It does not read every pixel of the outer square, so the smooth tip of a thing one pixel wide can still bend. Things that write no depth bend too. Where boxes overlap or stand in line, the check guards what stands before the box that bends the pixel most. A pixel beside a near thing also keeps its color, so the thing keeps its smooth edge. FXAA runs after the effect and blends the bent picture into such an edge.
- **Ripples.** The waves belong to directions in the world, change with time and rise. Round the eye a direction is its turn and its rise, both as angles. A tangent for the rise would squeeze the ripples of a steep view: to a quarter of their length at 60 degrees down. The turn crowds together straight up and down, so there the waves lie on the ground plane instead, with a soft blend between the two. Those waves change and do not rise, because rising air there comes toward the eye. Their size is a power of two, blended with the next one, so they join up over a full turn of the view.
- **The shared bend.** An add-on's shader can import only the engine's library, so the waves live there as `null3d::bend`. The library is part of the shader compiler, and a page downloads only the compiled effect.
- **Cost.** The effect is one full-screen pass. Each pixel reads the color and the depth once, and each pixel that the air bends reads the depth twelve more times and the color once more. So the price follows the size of the picture and the share that shows hot air, and not the strength. At strength 0 the pass leaves the frame.
- **The Island's presets.** The town's air bends at full strength on Medium, High and Ultra, and not at all on Low. The strength does not change the price, so a weaker shimmer on a preset would save nothing. Low is the preset of phones, where a full-screen pass costs the most. The air bends from 60 m on, by day alone: no pass runs from dusk to early morning.

## Options ruled out

- A pass of the engine: it would add code to every page, for a look that few scenes want.
- A bend inside the materials: each hot surface would need its own shader, and air over a roof has no surface.
- A height band over all of the world: it bends the air in the shade too. One wide, low box does the same where the scene wants it.

## Consequences

The docs page of the particles add-on describes the effect, and the skills name it as a technique.

- **Pictures.** `heat-shimmer` and `heat-shimmer-taa` of the image test manifest hold the rules on the three paths. Five pixels of their 57,600 may change. Each of these faults changes more, on WebGL2: no check of the bent place 123, a check of one pixel 110, no smooth edge beside a near thing 19, no fade at the picture's edge 32, no `start` 582, and a clock that stands still 1,003. The second picture looks down from a camera under a turned parent, with a shifted lens and three boxes. There, each of these changes 292 or more: a camera turned the wrong way, a lens shift of the wrong sign, the sides of a box swapped, and ripples with no ground plane.
- **Garbage.** `tests/image/heat-frame-alloc.spec.ts` finds no allocation in the frame path.
- **Under the water.** That view draws the same bytes with the shared waves as with waves of its own, on WebGPU, compatibility mode and WebGL2.
- **The engine.** Every file of the engine that the size report measures, the core and the workers among them, has the same size with and without the waves in the library.
- **Cost on a device.** On an Apple M3 Max at High, a canvas of 1512 x 860 CSS pixels at a pixel ratio of 2 (3024 x 1720), the shimmer's pass takes 0.56 to 0.91 ms of GPU time a frame on the Island route by day, on the view held at 35 s and over the flight from 35 to 55 s, running in 91 to 97 per cent of frames. The frame takes 68 to 101 ms through the same runs as the GPU's clock state changes, and the frame time with and without `?shimmer=off` overlaps within that spread. No phone was measured. The GPU check of the branch against main at b8d3eb3e28..e56e36551d passes: S4 and S6 at Medium and High, and S4 at High as shipped, each keep the same GPU time within its noise (s4 medium 3.12 to 3.15 ms, s6 medium 8.45 to 8.43 ms, s4 high 4.48 to 5.62 ms, s6 high 10.36 to 10.43 ms, s4 high as shipped 2.91 to 3.60 ms).
