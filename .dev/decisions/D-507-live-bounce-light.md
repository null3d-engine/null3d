# D-507: The probe grid's bounce follows the sun, the moon and the sky

Status: decided. The owner approved the feature, and it is built on WebGPU, in compatibility mode and on WebGL2. A second, coarse grid level is not built. The cost of a frame is not measured yet, so nothing here says that it is free.

Summary: `bakeProbes` with `liveBounce` lights the surroundings with a plain white sky, and stores what they send back and the sky by direction. Each frame multiplies that by the live sky and the directional lights, so one bake serves every hour. Against exact rays, the average error of the light in shade fell in Creek from 96% to 45% in the early morning and from 66% to 34% later. In Island, with the town's own colors, it rose a little: from 31% to 35% in the square and from 41% to 44% in a lane. The option is off by default, and a grid without it draws as before inside its box.

## Question

[D-146](D-146-light-probe-grid.md)'s bake counts no sun, so sunlit ground sends no light into the shade. How does the grid's bounce follow the sun, the moon and the sky with no new bake, no new shader build and no new texture?

## Rule

The error against exact rays falls, light does not leak more through walls, a grid without the option draws the same bytes, and a scene without a grid pays nothing.

## Data

The error is the average distance from the exact light at points in shade, as a share of the exact light. The exact light comes from rays that test the sun's shadow at each hit. "Before" is the demo with no grid. The two live columns store the sky as one number, or by direction in four numbers.

| Place and hour | Before | Live, sky as one number | Live, sky by direction |
| --- | --- | --- | --- |
| Creek, rock and ground, 24 s of the day's cycle | 96% | 45% | 45% |
| Creek, rock and ground, 84 s | 66% | 39% | 34% |
| Creek, plants, 24 s | 24% | 14% | 8% |
| Creek, plants, 84 s | 14% | 11% | 7% |
| Creek, rock, dusk at 74 s | 45% | 17% | 16% |
| Creek, plants, dusk at 74 s | 44% | 18% | 14% |
| Island, square | 31% | 36% | 35% |
| Island, lane | 41% | 42% | 44% |

The Island rows use the town's own colors. An earlier run with darker colors fell from 38% to 34% in the square and from 89% to 48% in the lane, so the gain there depends on the colors.

How the data was produced: the two demos drew on WebGPU in the pinned Chrome for Testing on a Mac, with probes 2 m apart in Creek and 3 m apart in Island. Rays in Island met solid objects only, because the leaf cards have parts that do not show.

## Look

The coordinator accepted the pictures of Creek at 84 s and of Island's square and lane. Storing the sky by direction takes the blue out of walls that face away from the open sky. On the church's front in Island, the ratio of blue to red was 1.34 to 1.35 before, and is 0.90 to 0.98 now. The exact ratio is 0.92 to 1.01.

## Decision

The feature meets the rule in Creek. It breaks it in Island, where the average error rose, and at thick walls. It ships as an option, for Creek's gain and for the color of Island's shade.

1. **The bake lights the surroundings with a white sky.** Each hit sends back its color times the share of the sky that it sees, from eight rays. The frame multiplies that by the light that the live sky and the directional lights put on level ground, with a part that turns with the light's direction. No number in the model is fitted to a picture. [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) uses the same idea.
2. **The factors are frame uniforms.** There is no new permutation and no new binding.
3. **The sky is stored by direction, in the texture's fourth part.** Four numbers take the place of the validity and the sky's share, so the grid still takes 32 bytes a probe and four reads. An enclosed probe holds the average of the open probes around it. The gain is on plants, and in Creek at 84 s. Other places gain nothing or lose a little.
4. **It is an option.** A room that a fixed HDRI lights keeps D-146's bake, which reads the HDRI by direction.
   The bake follows the light through later bounces too, and the frame multiplies their sum as it multiplies the first one ([D-565](D-565-later-bounces-in-the-probe-bake.md)). The figures here are those of one bounce.
5. **`layers` leaves plants out of the bake,** so leaves shade no probe.
6. **Screen-space bounce light stays on beside a live grid.** It takes the place of the grid's own bounce first, and of its sky only past that ([D-284](D-284-screen-space-bounce-light.md)).
7. **The grid's texture carries the mark of a live bounce.** Its numbers mean something else than a plain grid's, so a caller who had to pass the mark could draw a quarter of the light with no message.
8. **The bounce never goes below zero.** Four coefficients can give a surface that faces away from the light less than none, which would dim the lamps around it.
9. **The environment lights the world past the box.** The nearest edge probe would light all of it, and an edge probe inside a hill or a house sees almost no sky: on Island's beach, the sky's part came out about ten times too small. So the grid's light holds for one spacing past the last probes, and then fades out over the next. The bake rounds the number of probes, so they can stop half a spacing short of its box, and a much shorter hold would light the box's own walls from outside. In a closed room, the edge probes light on, so no sky enters it. A room counts as closed where the box holds probes in open space and none of them sees the sky. Probes past the box do not count, since rounding can put the last ones on the far side of a wall. A grid's file keeps that in its optional member `closed`.
10. **A file of a live grid holds half floats,** which halves its size. It names `live-bounce` and `half-float` in `requires` ([D-461](D-461-baked-light-version-and-features.md)).

Rejected:

- **A smaller step off the surface.** With no step, the error fell from 45% to 39% in Creek at 24 s and stayed at 34% in Island's square. Light through thin walls got worse, and outside walls became up to 0.15 to 0.20 of the sky too dark.
- **Light from the backs of leaves.** It changed no pixel by more than 3 of 255 levels.
- **Filling enclosed probes from the darkest neighbour, or reading open probes alone.** The lane's error rose to 49% and 50%. Reading open probes alone needs a fifth read.

## Limits

- **A closed room inside an outdoor grid takes a little sky light, through thick walls too.** The share of the sky where the exact share is 0:

  | Wall | Live grid | Plain grid |
  | --- | --- | --- |
  | 0.2 m | 0.065 | 0.068 |
  | 0.5 m | 0.060 | 0.052 |
  | 1 m | 0.042 | 0.023 |

  So the live grid breaks the leak rule at walls of 0.5 m and more. It ships with this limit, because the demos measured have no such room. A room can set `environmentDiffuse: false`.
- **Upright rock takes too much sky light with probes 2 m apart:** a share of 0.230 against an exact 0.158 in Creek at 24 s. Probes 1 m apart cut the error from 45% to 31%, with 55,233 probes in place of 7,569.
- **A surface more than one spacing past the last probes takes sky light that no wall blocks,** also under a box that ends too high above the ground. The box has to reach the ground and the walls.
- **A low sun in a street** makes the wall next to it a little too bright and the wall across from it a little too dim. The model takes the sky that a surface sees as a stand-in for the sun's shadow.
- **Clouds do not dim the sun's bounce.** The light's color in the frame's factors is the place for that.

## Figures

- **Bake:** 2.7 to 3.0 s for Creek's 7,569 probes, and 7.1 to 8.4 s for Island's 16,731, in a development build on a busy Mac. The first step took 106 to 111 ms in Creek, because it builds the ray search. The steps after it took about 5 ms each.
- **Not measured:** the frame's cost, on any device. `bun run bench:gpu-check` has not run on this feature.
- **Files after gzip:** 217 KB for Creek and 354 KB for Island's square.
- **Unchanged pictures:** nine sketches of plain grids drew the same bytes before and after the feature, on all three paths.

## Consequences

`packages/engine/src/scene/light-probes.ts` bakes and packs the grid, `baked-light.ts` reads and writes its file, and `probe_grid.rs` and `probe_grid.wgsl` light it. The image tests `probe-grid-live`, `probe-grid-live-low` and `probe-grid-live-file` hold its picture, and `probe-grid-foot.spec.ts` holds its light beside the screen's. The demos bake their files with `tools/bake-grid.ts`, again when their geometry or colors change.
