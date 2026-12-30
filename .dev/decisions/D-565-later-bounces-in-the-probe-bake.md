# D-565: Later bounces in the probe bake, and a factor for baked lamps

Status: decided and built in the bake, the file format, the renderer and the lit shader. The baked files of Creek and Island hold one bounce and no lamps.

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

`tests/lib/light-reference.ts` traces paths through a room under an even white sky. `light-probes-reference.test.ts` bakes the engine's own live grid of the same room. The table gives the grid's light as a share of the exact light.

| Place | Grid of one bounce | Grid of every bounce |
| --- | --- | --- |
| White room, 6 x 6 x 3 m, walls of albedo 0.7: middle of a wall | 81% | 101% |
| The same: middle of the floor | 77% | 92% |
| Lane, 4 m wide and 8 m high, Island's plaster and paving, probes 3 m apart: a wall at 4 m | 80% | 99% |
| The same: a wall at 0.7 m | 83% | 108% |
| The same: middle of the paving | 83% | 99% |

The exact light with one bounce alone is 78% of the whole light at the lane's wall at 4 m, and 70% at 0.7 m. So a grid without error would still lose that much with one bounce.

How the data was produced: a script over the test's own room bake and tracer, with 65,536 paths at each point and 128 bake rays. The unit test repeats the wall rows with 16,384 paths.

How many bounces: at the lane's wall at 4 m, the light is 0.146 with one bounce, then 0.167, 0.175, 0.179 with two, three and four, 0.181 with six and 0.181 with eight and with twelve.

### Rooms, drawn

`room-bounce-sketch.ts` draws the white room and the room with a red and a green wall. The figures are linear light on the floor, on WebGL2 at High on SwiftShader, at 240 x 180 pixels.

| Place | One bounce | Every bounce | Every bounce, with the screen's light | Exact |
| --- | --- | --- | --- | --- |
| White room, mean of five floor points, red | 0.358 | 0.451 | 0.446 | 0.481 |
| Red wall's side: red, green, blue | 0.333, 0.285, 0.277 | 0.418, 0.321, 0.300 | 0.426, 0.298, 0.285 | 0.446, 0.353, 0.338 |
| Green wall's side: red, green, blue | 0.297, 0.337, 0.292 | 0.333, 0.422, 0.317 | 0.310, 0.432, 0.305 | 0.355, 0.449, 0.346 |

So the white floor's gap falls from 26% to 6%. In [D-547](D-547-area-lights-rough-diffuse-and-light-reference.md)'s run, one bounce with the screen's light left 22.5%.

How the data was produced: `light-reference.spec.ts`'s pages, with `?bounces=1` for the first column.

### Creek and Island

`bun tools/bake-grid.ts --check` takes 500 points on a demo's own surfaces, and follows 256 paths from each through every bounce, with the bake's own colors and layers under a white sky. "Lane" holds the points on an upright surface with another one facing it at most 8 m in front. "Narrow" holds those that see at most a quarter of the sky. The light is the green share of a white sky's own.

| Place | Points | Exact bounced light, first and later | Grid of one bounce | Grid of every bounce | Error at a point, before and after |
| --- | --- | --- | --- | --- | --- |
| Island, lane | 22 | 0.073 + 0.023 | 0.061, 64% of the exact light | 0.075, 78% | 38%, 28% |
| Island, narrow | 95 | 0.042 + 0.012 | 0.046, 86% | 0.055, 102% | 34%, 32% |
| Island, all | 500 | 0.037 + 0.009 | 0.033, 73% | 0.040, 88% | 34%, 28% |
| Creek, lane | 60 | 0.031 + 0.004 | 0.031, 88% | 0.034, 97% | 47%, 45% |
| Creek, narrow | 99 | 0.028 + 0.005 | 0.034, 102% | 0.038, 115% | 41%, 42% |
| Creek, all | 500 | 0.028 + 0.003 | 0.025, 80% | 0.027, 87% | 40%, 39% |

So later bounces are 24% of the bounced light in Island's lanes, and 15% or less in Creek, whose stone is dark. The error that is left comes from the first bounce and the probes' spacing. In narrow places, the sky's own light in the grid is about twice the exact one (0.176 against 0.081 in Island). That is the leak that [D-507](D-507-live-bounce-light.md) lists, and it is larger there than all of the later light.

How the data was produced: both demos' `?grown` pages in Chromium on SwiftShader, which casts the bake's rays on the processor. Two bakes of Island gave the same file.

| New file | Bytes | After gzip, new and old | Texture, new and old |
| --- | --- | --- | --- |
| Creek | 585,660 | 349 KB, 235 KB | 0.45 MB, 0.26 MB |
| Island | 2,578,988 | 1,696 KB, 868 KB | 2.23 MB, 1.10 MB |

The growth is the lamps' own block. The files load after the first picture's own, behind the loading card.

### Cost

- **A frame:** later bounces add none, because the grid holds one sum. `lampIntensity` above 0 costs three more reads of the grid in each lit pixel, and 0 skips them behind a test of a uniform. A change of the factor writes 15 numbers and makes one call to the core. No GPU timing of these reads on a real GPU exists here.
- **A bake:** a later bounce casts a ninth of a live bake's first rays, so eight bounces cast at most 1.8 times the rays of one.
- **Size:** the four core WebAssembly files change by -145 to +345 bytes after Brotli, which is the noise of the file's layout. Before compression they grow by 71 to 79 bytes.

## Look

More light in the shade of pale walls, in the walls' own color, is the better look, because it is nearer to the exact light. No option turns it off by default.

## Decision

1. **Each later bounce lights the hit surfaces with the grid of the bounce before.** The bake casts the probes' own rays again. At each hit it reads the last bounce from the grid as the shader reads it at a pixel, half a spacing along the normal, and adds what the surface's color sends back. The grid holds the sum. Each bounce fills the enclosed probes before the next one reads them.
2. **Eight bounces, or fewer.** The bake stops once a bounce adds less than a thousandth of the light. `bounces` takes 1 to 16. A color above 1 counts as 1 in a later bounce, or the light would grow without end. `albedo` hears whether the light comes straight from the sky. Creek's crowns send back four times their own color of that light from below, which stands for light through the leaves, and their own color of a lantern's light and of every later bounce.
3. **The hour colors the sum.** The live sky and sun multiply the later bounces as they multiply the first one ([D-507](D-507-live-bounce-light.md)), so they need no numbers of their own.
4. **In a bake without `liveBounce`, only lamps and glowing surfaces go on.** Each hit there takes the environment's light from the whole sky, with nothing in its way ([D-146](D-146-light-probe-grid.md)). That extra light stands in for the later bounces, and more on top would count it twice.
5. **The mark turns the warm-corner fit off.** The fit of Jimenez and others puts back the light that the walls of a pale corner send to each other. A grid with later bounces holds that light. The texture carries the mark, and the frame's uniform holds it as 2 more in `origin.w`, so no binding, permutation or uniform grows. The grid's light takes the plain occlusion by the grid's own weight, so the fit returns past the box. A plain grid takes the mark only where no environment lit its surfaces: with one, the environment's part has no later bounce of its own, and a single faint lamp must not darken its corners. Ambient and hemisphere lights keep the fit, because the bake counts neither.
6. **A file names `later-bounces` in `requires`.** An engine that does not know the mark would warm the corners twice, so it refuses the file. An older file has no mark, and keeps the fit.
7. **`lampIntensity` scales the fixed block.** `scene.setLightProbeGrid` takes it with no allocation. A plain grid mixes its lamps into its coefficients, so it refuses a factor other than 1.
8. **`emissive` and `lampClearance` let the bake see a demo's lamps.** Island's windows glow in a shader of their own, which the bake cannot run, so the demo gives their mean light. Each lamp of the two demos stands inside a lantern. On the screen no lantern shades its lamp, but for the two lamps nearest Island's camera, whose spot light holds 26% of their light. So the bake lets the light through what stands that near.

Rejected:

- **Paths that go on from each hit.** Each probe would need many more rays for the same noise, since every path ends in one direction. The grid of the last bounce is smooth already.
- **Keeping the hits of the first bounce.** For Island's 33,345 probes of 64 rays, their places, normals and colors would take 77 MB. Casting the rays again costs a ninth of the first bounce's rays.
- **The fit beside later bounces, at half strength.** Nothing measured supports a share.
- **A factor for each lamp.** The grid would need three more reads a pixel for each group of lamps.

## Limits

- **The bounced light of Creek's narrow places comes out 15% too bright**, where one bounce gave 2% too much. The first bounce is too bright there already.
- **The corner of a white room comes out 27% too bright**, where one bounce gave 4% too little: at 0.2 m from two walls, the exact light is 0.348, and the grid gives 0.443. Probes 0.5 m apart cannot tell a corner from the room.
- **The foot of a narrow lane's wall comes out up to 8% too bright**, because probes 3 m apart in a lane 4 m wide are too coarse there.
- **The middle of a white floor stays 8% too dark.** The first bounce loses more than that, by its four numbers for each color, and the later bounces give a part of it back.
- **The sun's later bounces lean as its first one does.** The factor turns with the sun's side, and light that met several walls has lost that side.
- **Light from surfaces more than two spacings past the box is lost**, since no probe there holds the last bounce. In a closed room the edge probes stand for them.
- **In a plain grid that holds an environment and lamps, corners take the lamps' later light twice**: once from the grid and once from the fit.
- **A grid whose `environmentWeight` lies between 0 and 1 mixes the two shades by that weight**, and not by how much light each part gives.
- **All baked lamps share one factor.** Island's windows go dark one by one after bedtime, and their bounce keeps the evening's share.

## Consequences

- `packages/engine/src/scene/light-probes.ts` bakes the bounces, `baked-light.ts` reads and writes the mark, `probe_grid.rs` and `probe_grid.wgsl` carry the two new values, and `lit.wgsl` chooses the shade.
- `bake.done` counts every bounce, and `bake.step(n)` bakes one bounce of n probes.
- The picture test `probe-grid-live-later` holds the look of the later bounces and of the plain occlusion, on walls with an occlusion map. `probe-grid-lamps-dim` holds a lamp factor between 0 and 1. The other tests of the grid bake one bounce, so each still shows its own subject.
- `bun tools/bake-grid.ts --check` compares a demo's grid with exact light on the demo's own surfaces.
