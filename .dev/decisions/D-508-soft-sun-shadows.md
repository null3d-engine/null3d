# D-508: Soft sun shadow edges, and ground that casts from both sides

Status: decided and built. The GPU cost is still to be measured on a quiet computer. Task: AAA technique 6.

Summary: A directional light's `angularSize` widens each shadow edge with the gap to its caster. Its shader code joins the materials on first use, so a scene without it draws with the same shader bytes as before. Ground casts from both sides with `shadowSide: 'both'`, which keeps a low sun out of the hills.

## Question

How does the sun's shadow stay sharp at a post's foot and soften toward its top, on every GPU path, at no cost to a scene that does not ask for it? And how does ground cast a shadow without stripes and without letting a low sun through?

## Rule

- The width of an edge is a length in the world, equal in every cascade.
- An edge holds no noise and does not shimmer as the camera moves.
- With the option off, the shipped shaders keep their bytes.
- No ground stripes itself, and none lets the sun into a hill's shadow.

## Data

Ground trial, WebGPU. "Stripes" is the share of the near and the far ground that shadows itself wrongly. "Kept" is the depth of a small stone's shadow against today's single-sided cast, which is 100%. The sun stands at the given height, and the ground is folded.

| Way to stop the stripes | Sun 6 degrees: stripes near, far | Sun 45 degrees: stripes near, far | Kept at 45 degrees, four stones |
| --- | --- | --- | --- |
| Double-sided, no lift | 74%, 53% | 80%, 62% | 98, 88, 101, 103% |
| Lift by a small share of a texel | 0.2%, 1.1% | 77%, 61% | 93, 83, 100, 98% |
| Lift by a large share of a texel | 0%, 0% | 1.1%, 21% | 60, 51, 65, 60% |
| Compare with the raised plane | 35%, 43% | 0.6%, 7.0% | 86, 75, 87, 88% |
| Raised plane and small lift | 0.2%, 1.0% | 0.4%, 5.6% | 83, 71, 87, 85% |
| Single-sided cast | 0%, 0% | 0%, 0% | 100% |

The single-sided cast has no stripes, but it stores only the faces that turn from the sun. Rays traced through the same ground give the share of the picture that it lights wrongly at the worst sun height, on WebGL2 in four views. The option `shadowSide: 'both'` draws both faces into the map and moves them away from the light.

| Cast | Wrongly lit, three worst views | Wrongly dark |
| --- | --- | --- |
| Single-sided | 0.85%, 7.09%, 0.07% | up to 0.001% |
| `shadowSide: 'both'` | 0.04%, 0.10%, 0.03% | up to 0.022% |

On WebGPU, the option leaves 0.03 to 0.16% wrongly lit. Double-sided ground with the option is wrongly dark nowhere.

How the data was produced: trial sketches of a folded ground with stones and posts, drawn on a Mac with an Apple GPU, and a ray trace of the same meshes. `terrain-cellar.spec.ts` keeps the result.

## Look

The taps keep fixed places in the shadow map. So an edge holds no grain and does not swim, where a pattern that turns in each pixel would need many frames to blend. An angular size of 0.02 is the largest that looks clean. Above it, wide edges show ripples. With a low sun, the real sun's size also smooths the comb teeth that hard edges show on a slope.

## Decision

- Percentage-closer soft shadows with fixed taps. A search finds the casters near the point, and their mean gap times the angular size sets the edge's width. An edge stops growing at a width of a meter or a gap of 100 m.
- A tap toward the disc's rim meets low casters that hide only the middle of the sun. Such a tap counts as dark at a tenth of the weight, and the other taps decide. Counting it as lit was rejected: a box that stands on the ground lies in the map at the ground's height, so light streaked into its shade. Counting it as dark at full weight was rejected: low things inside a wide edge drew smudges around themselves.
- The hero shadow's tile takes a second comparison for each tap to find the low casters. The cascades take no more reads.
- On WebGPU, the search leaves out the places where no caster can matter. A pass after the cascades keeps the highest caster of each square of 32 x 32 texels, in spare parts of the light tables' array (`sun_reach.rs`). The highest caster in the four squares around a point gives the widest cone that can hide its light there. In a model of the search, it finds the same casters at every point. A place that is left out no longer counts as open, so some points in deep shade count as fully shaded. In the model, the light then differs by more than 2% in 0.5% of the points at most under dense leaves, and in up to 1.9% of them under slats and roofs with small holes, always toward the dark. Counting such a place as open was rejected: it brings back the taps of the disc in closed shade.
- An edge is never narrower than 1.7 texels, and it passes that width only past a gap that grows with the texel: 3 m at 0.8 cm, 15 m at 4 cm, 90 m at 25 cm. Under lower casters the search always finds the narrowest edge, so it does not run. The receiver takes the filter of 3 texels, four reads, whose edge has the same width as the disc of 1.7 texels. The map of the highest casters tells how high the casters are, from the receiver's own cascade. Where the squares there are too small to hold every caster that matters, the next cascade whose squares do hold them tells it too. Where the widest edge covers at most 2 texels, no receiver of the cascade searches.
- The nearest of the three searches reads the same 16 texels as that filter. So a receiver that searches and finds the narrowest edge gets the same light as one that did not search, and no line shows where the two meet. From 1.7 to 2.2 texels, the filter gives way to the disc. A test runs the shader's own functions on the CPU and compares the two ways.
- The filter counts a low caster as dark at full weight, and the disc at a tenth. In a model at texels of 4 to 25 cm, the light under leaves then differs from the disc's by 2 to 5% of the sun's light (rms), and by 0.6% at the edges of slabs. Ultra's 32 taps keep the disc and the search for every edge.
- In a model of a garden with tall trees and the sun 38 degrees up, at least 97% of the pixels need no search. With the sun at 13 degrees it is 54 to 64%.
- The search shortens only where the texels are fine beside the widest edge. Worked out for open ground at High, a point reads 12 to 17 places in place of 28 where the texels measure 1 to 4 cm, and 24 to 28 where the cascades reach far. The core draws a cascade's part where casters up to 2 m of gap leave the narrowest edge, or for searches that leave out at least a third of their places on open ground. The shader takes that choice from the cascades' uniform block (`ShortSearches`). The pass costs about a millisecond, so it does not draw for a cascade that gains neither way.
- One pass draws the parts of up to three cascades, and a second one the fourth's. A pass after each cascade was rejected: each took over a millisecond at High on an M3 Max, whatever the size of the map.
- The pass draws only in frames with soft edges. A part that a search wants after its cascade drew without it draws before the frame's cascades. The first frame that has them again draws every cascade. So no part that a search reads is older than its cascade. A part that no search reads can grow old.
- A search that stops when its first reads agree was rejected: it misses thin casters, and in the same model up to 14% of the points under high leaves differ by more than 2%. WebGL2 draws no map of the highest casters, because no test there covers a pass into a layer that its materials also read. It leaves out the search in coarse cascades alone.
- `softShadowSamples` sets the taps: 0 on Low, which keeps the fixed filter, then 16, 24 and 32.
- The code is a text join. The engine loads the functions when a light first asks, and puts them in place of the fixed filter's in each shader that reads the sun's shadow. A build flag was rejected: it would double the shaders of every lit material. A branch in the shader was rejected: every scene would carry its code.
- Ground takes `shadowSide: 'both'`, a depth bias of the caster's pipeline that no shader sees.
- Lifts and raised planes in the receiver were rejected. With the sun at 45 degrees, the largest lift tried takes 35 to 49% of a stone's shadow and still leaves stripes. The raised plane alone still leaves stripes and thins the shadows.
- A cap on the tilted depth was rejected: it changed no pixel of the wrong light.
- Terrain hangs a wall from its border, which only the shadow maps show. Without it, a low sun shines in under a hill that the border cuts.

## Consequences

- `docs/concepts/shadows.md` explains the option and the recipe for ground. The terrain add-on sets both on its own.
- A scene that sets `angularSize` after its first frame keeps hard edges for a moment, while the new shaders build.
- Any edit of the shadow library must keep the functions that the join replaces. The shader build and a unit test check it.
- Where a triangle leans away from the sun but its smooth normals face it, the triangle still shades itself. A finer mesh is the remedy.
- Where a surface lies in the map itself, the weight of the low casters dims it at fine texels. In a model of the filter, a flat sheet that the sun meets at 79 degrees keeps 95% of its light at texels of 5 mm, 99% at 1 cm and all of it from 2 cm. With low casters counted as lit, it keeps all of it. The fixed filter leaves 79% at 5 mm.
