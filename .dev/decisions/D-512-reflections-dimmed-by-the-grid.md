# D-512: A live probe grid dims the environment's reflection where the sky is closed off

Status: decided. The coordinator approved the rule from pictures and exact rays. It is built on WebGPU, in compatibility mode and on WebGL2. The cost of a frame is not measured yet.

Summary: Standard materials read how much sky a live probe grid sees along the reflection. The closed share of the environment's reflection goes away, and the light of the surroundings takes its place. Against exact rays, the average error of that light fell in all twelve cases measured. For smooth surfaces in an Island lane, it fell from 118% to 86%.

The error is still large. A probe holds soft light in four numbers, so it cannot tell a dark wall from a bright road close by. In the same lane with scanned surfaces, 40% of the smooth pixels ended further from the exact light than before. A grid without a live bounce changes no reflection.

## Question

The environment's reflection knows no walls, so wet stone in a dark alley shines as if under the open sky. Can the probe grid of [D-507](D-507-live-bounce-light.md), which holds the sky by direction, take that light away?

## Rule

- The error against exact rays falls in each place and at each roughness.
- A surface in the open keeps its reflection.
- A grid without a live bounce draws the same bytes.
- There is no new shader build, binding or texture read.

## Data

The error is the average distance from the exact light along the reflection, as a share of the average exact light. Before and after:

| Place and hour | Roughness 0.15 | Roughness 0.4 | Roughness 0.7 |
| --- | --- | --- | --- |
| Creek, 24 s of the day's cycle | 160% to 113% | 142% to 95% | 111% to 74% |
| Creek, 84 s | 71% to 61% | 61% to 49% | 53% to 41% |
| Island, lane | 118% to 86% | 90% to 56% | 71% to 44% |
| Island, the same lane with scanned surfaces and a stronger sun | 95% to 74% | 65% to 46% | 43% to 36% |

Single surfaces show where it misses. The numbers are the light along the reflection at roughness 0.15. The first lane has plain colors, and the second has scanned surfaces and a stronger sun:

| Surface | What it mirrors | Lane | Before | After | Exact |
| --- | --- | --- | --- | --- | --- |
| A large window | The shaded wall of the next house, 2 m away | First | 0.325 | 0.146 | 0.013 |
| A large window | The same wall | Second | 0.513 | 0.191 | 0.084 |
| A car door | Mostly bright surfaces 2.5 m to 3.5 m away | First | 0.366 | 0.118 | 0.204 |
| A car door | The same surfaces | Second | 0.498 | 0.209 | 0.443 |
| A painted door | The sunlit side of the street, 7.5 m away | Second | 0.468 | 0.314 | 0.559 |

So a surface that faces a sunlit place can end further from the exact light than before, as both doors do in the second lane. In that lane, 40% of the pixels ended further away at roughness 0.15, 37% at 0.4 and 45% at 0.7. Pixels that mirror something bright lose most: their error rose from 22% to 38% at roughness 0.15. Pixels that mirror something dark gain more than those lose.

The cause is the probes' four numbers for each color. Two calculations agree on it. The first took the exact light around points in the second lane, and the second took a plain lane with exact boxes. In both, four numbers can lose much of a sunlit place even when they hold the exact light at the surface itself:

| Where | Exact light along the reflection | Exact light held in four numbers at the surface |
| --- | --- | --- |
| Car door in the second lane | 0.49 | 0.44 |
| Painted door in the second lane | 0.56 | 0.22 |
| Plain lane, a door 0.9 m from a wall that mirrors a sunlit road | 0.24 to 0.26 | 0.09 to 0.15 |
| Plain lane, a wall that mirrors a sunlit wall | 0.18 to 0.33 | 0.07 to 0.09 |

Closer probes do not cure that. A bake of the lane with probes 2 m apart changed the error of the whole view by 1, 2 and 4 points. The car door rose from 0.209 to 0.289 and the painted door from 0.314 to 0.375, and two windows that should be dark became brighter too. That bake had 53,824 probes and took 26 s, against 16,731 probes and 8 s.

How the data was produced: the two demos drew on WebGPU in the pinned Chrome for Testing on a Mac. The probes stood 2 m apart in Creek and 3 m apart in Island. At each point, 64 rays followed the lobe of the roughness, and each hit took the sun and the sky that it sees. Those rays stop after one bounce, so the exact value at a wall in shade is a little too low. Plants are left out. The cone for level surfaces came after these runs, so the table leaves it out. It changes level surfaces alone. The rays gave every wall one color and all ground another, so the exact values in the second lane are approximate.

Two checks cover the surfaces that must not change:

- **A plain grid:** ten sketches with a plain grid drew the same bytes with and without the change, on each of the three paths. Two of them show a smooth metal box beside the grid. The same box beside a live grid changed.
- **A surface in the open:** the metal box over open ground kept 99.8% of its reflection beside a live grid. In a street between red walls it kept 18%, and its light turned 1.45 times as red.

A puddle shows what the sky's direction is worth. The table gives a smooth puddle seen from above, in a gray lane 3 m wide between walls 6 m tall, under an even sky of 0.4. The middle comes from pictures and the mean error from a calculation with exact rays, with probes 2 m apart:

| Puddle seen from above | Light in the middle | Mean error over the puddle, roughness 0.05 | The same at 0.4 |
| --- | --- | --- | --- |
| Exact | 0.400 | | |
| No dimming | 0.401 | 60% | 100% |
| The probes' soft sky alone | 0.106 | 83% | 47% |
| With the cone of point 2 in the decision | 0.221 | 71% | 24% |

So the smooth puddle still ends a little further from the exact light than with no dimming, and the rougher one ends much closer.

Dry ground needs the cone to fade out. The next table gives the mean error on level ground at a roughness of 0.95, from the same kind of calculation, with probes 2 m apart:

| Place | The cone at every roughness | The cone gone from a roughness of 0.8 |
| --- | --- | --- |
| Lane 3 m wide, from above | 142% | 11% |
| The same lane, looking along it | 108% | 18% |
| Street 12 m wide | 32% | 17% |
| Beside one wall | 25% | 7% |
| Under one tree, looking down | 65% | 10% |
| Grove with gaps, looking down | 217% | 27% |
| Courtyard 8 m wide | 76% | 12% |
| Floor inside a door | 91% | 58% |
| Open ground | 0% | 0% |

In the lane, the exact light falls from 0.250 at a roughness of 0.05 to 0.117 at 0.95. With the cone at every roughness it rose from 0.216 to 0.282, and now it falls to 0.108.

Creek shows it at noon, in a strip of shaded ground beside a boulder. Before the picture's color work, the strip's blue went from 1.49 times its red to 0.95 times.

## Look

The folds of Creek's cliffs get a slightly deeper shade. In Island's lane, window glass that faces a wall loses a blue reflection of a sky that it does not see. No pixel became brighter.

## Decision

The rule is met.

1. **The share of open sky is the sky that the probes see along the reflection, over the sky that open ground sees that way.** So a surface in the open keeps the whole reflection. A reflection toward the ground takes the openness of the horizon under it.
2. **A level surface that mirrors the sky overhead reads that sky as a soft cone.** The probes' four numbers spread a lane's strip of sky over the walls beside it, so a puddle turned dark. The cone fades in over the height of the reflection and over how level the mesh is. It is whole up to a roughness of 0.4 and gone from 0.8, because rough ground reflects a wide lobe, which the probes' soft sky describes.
3. **The probes' own light along the reflection takes the closed share's place,** with the frame's sun, moon and sky. Without it, a metal in a street would turn black.
4. **It uses the four reads that the diffuse light already makes.**
5. **Other reflections stay as they are:** the light in a reflection probe's box, mirrors, wet and glossy decals, and the coat of a clear-coated material. Screen-space reflections stay where they find an object. Where they find none, the dimmed sky shows.
6. **`environmentWeight` fades it in,** with the grid's diffuse light. Past the grid's box, the dimming fades out with that light ([D-507](D-507-live-bounce-light.md)), so nothing outside is dimmed.

Rejected:

- **Less dimming on smooth surfaces.** With half the dimming at roughness 0, the error at roughness 0.15 rose. It went from 113% to 129% in Creek at 24 s, from 61% to 64% at 84 s, and from 86% to 95% in the lane.
- **The surroundings' whole light on top of the dimmed sky.** The error rose in all twelve cases.
- **The cone at every roughness.** Dry ground under trees kept nearly the whole blue sky, though the probes there see about half of it. So shaded ground at noon looked navy.
- **A sharper cone for the sky overhead,** half as wide at its edge. The puddle's middle came to 0.237 in place of 0.221. But an arc showed across the puddle, and rings showed on wet cobbles. Without the limit to level surfaces, a metal ball got a bright patch with an edge.

## Limits

- **A probe holds soft light in four numbers, so it cannot tell a dark wall from a bright road close by.** Closer probes do not change that. A smooth surface that faces a sunlit wall or road comes out too dark.
- **A puddle seen along a lane is too dark,** because it mirrors the sky near the lane's end, which the probes cannot tell from the walls beside it. In the test lane of the puddle, the strip of sky fell from 0.053 to 0.014, where a reflection probe gives 0.051. Seen from above, the puddle keeps a part of its strip.
- **A wet floor just inside a door is too dark.** Under an even sky of 0.4, with probes 2 m apart and a roughness of 0.05, the floor came to 0.068 against an exact 0.240. With no dimming it came to 0.400. The mean error was 94%, and 67% with no dimming.
- **Probes far apart leave a rough puddle too bright.** With probes 6 m apart, the puddle in the lane, seen from above at a roughness of 0.4, came to 0.361 against an exact 0.200. The error was 80%, and 100% with no dimming. With probes 2 m apart it was 24%.
- **The end of the cone costs a little in some places.** At a roughness of 0.8, the error on a lane's floor seen along the lane went from 14% to 32%, and in a street 12 m wide from 17% to 22%. On a floor inside a door at 0.7 it went from 48% to 58%.
- **A hard border between damp and dry ground stands out more.** On white metal in the lane, stripes of roughness 0.3 and 0.95 differ 2.5 to 1, where they differed 1.6 to 1. Exact rays give about 1.9 to 1.
- **A reflection probe gives the true mirror image,** the strip of sky included. Screen-space reflections do not repair the sky: a ray that finds no object falls back to the dimmed sky.
- **A clear coat keeps the environment's whole reflection,** and so do wet and glossy decals, which read no grid. They still shine in shade.

## Consequences

`probe_grid.wgsl` gives the open share and the surroundings' light, and `lit.wgsl` applies them. `probe-grid-reflection.spec.ts` holds the reflection in a street and in the open, the direction and the smooth bottom of a ball by a wall, the sky strip of a puddle with a reflection probe, and the smaller share of the sky that rough ground keeps. It draws all three paths.
