# D-565: Later bounces in the probe bake, and a factor for baked lamps

Status: decided and built in the bake, the file format, the renderer and the lit shader. The baked files of Creek and Island hold one bounce until their new bakes land.

Summary: `bakeProbes` follows light through eight bounces, where it held one. Against exact rays, the middle of a wall in a lane of Island's colors goes from 80% to 99% of its light. A grid that holds the later bounces says so, and its light then takes the ambient occlusion without the formula that warms pale corners, so no corner takes that light twice. `lampIntensity` dims the baked lamps by the hour, and at 0 the shader skips their three reads.

## Question

A grid of one bounce loses the light that goes from wall to wall ([D-547](D-547-area-lights-rough-diffuse-and-light-reference.md)). How does the grid hold that light, how do pale corners not take it twice, and how does a scene whose lamps burn at night bake them?

## Rule

- The light at a wall comes closer to exact rays that follow every bounce.
- The later bounces cost nothing at run time, on any path.
- A grid file with no mark of later bounces draws as before.
- A lamp baked at its full light gives nothing by day.

## Data

### Rooms, on the processor

`tests/lib/light-reference.ts` traces paths through a room under an even white sky, and `bakeRoom` bakes the engine's own live grid of the same room. The table gives the grid's light as a share of the exact light.

| Place | Grid of one bounce | Grid of every bounce |
| --- | --- | --- |
| White room, 6 x 6 x 3 m, walls of albedo 0.7: middle of a wall | 81% | 95% |
| The same: middle of the floor | 78% | 87% |
| Lane, 4 m wide and 8 m high, Island's plaster and paving, probes 3 m apart: a wall at 4 m | 80% | 99% |
| The same: a wall at 0.7 m | 83% | 108% |
| The same: middle of the paving | 83% | 100% |

The exact light with one bounce alone is 79% of the whole light at the lane's wall at 4 m, and 70% at 0.7 m. So a grid without error would still lose that much with one bounce.

How the data was produced: a script over `bakeRoom` and `traceRoom` with 65,536 paths at each point and 128 bake rays. The unit test `tests/lib/light-reference.test.ts` repeats the wall rows with 16,384 paths.

How many bounces: at the lane's wall at 4 m, the light is 0.146 with one bounce, then 0.167, 0.175, 0.179 with two, three and four, 0.181 with six and 0.181 with eight and with twelve.

## Look

More light in the shade of pale walls, in the walls' own color, is the better look, because it is nearer to the exact light. No option turns it off by default.

## Decision

1. **Each later bounce lights the hit surfaces with the grid of the bounce before.** The bake casts the probes' own rays again. At each hit it reads the last bounce from the grid as the shader reads it at a pixel, half a spacing along the normal, and adds what the surface's color sends back. The grid holds the sum. Each bounce fills the enclosed probes before the next one reads them.
2. **Eight bounces, or fewer.** The bake stops once a bounce adds less than a thousandth of the light. `bounces` takes 1 to 16. A color above 1 counts as 1 in a later bounce, or the light would grow without end.
3. **The hour colors the sum.** The live sky and sun multiply the later bounces as they multiply the first one ([D-507](D-507-live-bounce-light.md)), so they need no numbers of their own.
4. **In a bake without `liveBounce`, only lamps and glowing surfaces go on.** Each hit there takes the environment's light from the whole sky, with nothing in its way ([D-146](D-146-light-probe-grid.md)). That extra light stands in for the later bounces, and more on top would count it twice.
5. **The mark turns the warm-corner fit off.** The fit of Jimenez and others puts back the light that the walls of a pale corner send to each other. A grid with later bounces holds that light. The texture carries the mark, and the frame's uniform holds it as 2 more in `origin.w`, so no binding, permutation or uniform grows. The grid's light takes the plain occlusion by the grid's own weight, so the fit returns past the box. Ambient and hemisphere lights keep the fit, because the bake counts neither.
6. **A file names `later-bounces` in `requires`.** An engine that does not know the mark would warm the corners twice, so it refuses the file. An older file has no mark, and keeps the fit.
7. **`lampIntensity` scales the fixed block.** `scene.setLightProbeGrid` takes it with no allocation. A plain grid mixes its lamps into its coefficients, so it refuses a factor other than 1.
8. **`emissive` and `lampClearance` let the bake see a demo's lamps.** Island's windows glow in a shader of their own, which the bake cannot run, so the demo gives their mean light. Each lamp of the two demos stands inside a lantern, which casts no shadow of it on the screen, so the bake lets the light through what stands that near.

Rejected:

- **Paths that go on from each hit.** Each probe would need many more rays for the same noise, since every path ends in one direction. The grid of the last bounce is smooth already.
- **Keeping the hits of the first bounce.** For Island's 33,345 probes of 64 rays, their places, normals and colors would take 77 MB. Casting the rays again costs a ninth of the first bounce's rays.
- **The fit beside later bounces, at half strength.** Nothing measured supports a share.
- **A factor for each lamp.** The grid would need three more reads a pixel for each group of lamps.

## Limits

- **The foot of a narrow lane's wall comes out up to 8% too bright**, because probes 3 m apart in a lane 4 m wide are too coarse there.
- **The middle of a white floor stays 13% too dark.** The first bounce loses most of that, by its four numbers for each color.
- **The sun's later bounces lean as its first one does.** The factor turns with the sun's side, and light that met several walls has lost that side.
- **Light past the box's edge is lost**, since no probe there holds the last bounce.
- **All baked lamps share one factor.** Island's windows go dark one by one after bedtime, and their bounce keeps the evening's share.

## Consequences

- `packages/engine/src/scene/light-probes.ts` bakes the bounces, `baked-light.ts` reads and writes the mark, `probe_grid.rs` and `probe_grid.wgsl` carry the two new values, and `lit.wgsl` chooses the shade.
- `bake.done` counts every bounce, and `bake.step(n)` bakes one bounce of n probes.
- The picture test `probe-grid-live-later` holds the look. The other tests of the grid bake one bounce, so each still shows its own subject.
- `bun tools/bake-grid.ts --check` compares a demo's grid with exact light on the demo's own surfaces.
