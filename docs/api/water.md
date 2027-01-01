---
id: api/water
title: "Water (@null3d/water)"
summary: "createWater: a river and a lake from one shape, with waves that the current carries, ripples, caustics, foam, rain rings, waves and foam that objects push and that keep their state, a soft shore that reads the scene's depth or the shape's bed, a reflection whose cadence follows the preset, and createUnderwater for the view from below the surface. createWaterfall: a fall from a river's lip, with spray and mist. createOcean: an open sea of spectra transformed on the GPU, which also reads a state grid and breaks on a shore with a wash that dries."
---

# Water (@null3d/water)

![A clear river with boulders, reeds and trees on its banks, running down a wooded valley.](../images/api/water/water-demo.webp)

The water demo.

`@null3d/water` draws the water in a scene. A river follows a line, and a lake fills an outline, and both come from one description. The surface has long waves that the current carries downstream, and finer ripples in its normal. It draws caustics on the bed, foam around what breaks the surface, and a shore that fades where the bed rises to meet it. Foam also lies along the last few centimeters of depth, where waves wash the shore or a fast current runs along the bank. Calm, still water has none, and the foam fades out where it would be thinner than a pixel.

<details>
<summary>Technical details: Water at a glance</summary>

```mermaid
flowchart LR
    shape["A river's middle line,<br/>or a lake's shore"] --> body["The body: depth,<br/>current, bounds"]
    body --> mesh["A surface mesh,<br/>with the current in it"]
    body --> material["One water material:<br/>waves, caustics, foam"]
    mirror["A reflection pass"] --> material
    bed["The scene's depth,<br/>or the shape's bed"] --> material
    material --> screen["The water"]
    preset["The quality preset"] --> mirror
    camera["A camera under the surface"] --> under["createUnderwater"]
```

</details>

A reflection pass mirrors the banks and the sky, and redraws as often as the quality preset affords. The mirror softens where the waves lie finer than a pixel covers, since their tilt still scatters the light. A bank seen through ripples meets the surface on a soft edge, while water close to the camera stays glassy. A compact bright source, such as the sun in a clear sky, draws once rather than at each sample of the widened mirror. The same surface draws from below, and `createUnderwater` gives the view from under the water its color, its bend and its caustics.

Rivers, lakes and waterfalls draw on WebGPU and WebGL2.

`createWaterfall` draws a fall from a river's lip, with spray at the lip, mist down the fall and a plume of mist at its foot.

`createOcean` draws an open sea instead. Its waves come from wave spectra, and the GPU transforms them into heights in every frame. The bands of swell and chop then move on their own, and the surface reads the slopes that the transform writes. Its reflection takes the same cadence as the river's: the preset's and the governor's at rest, and every frame while the camera that `update()` follows moves or turns.

The package is built on the engine's public API. Its source is [`packages/water`](https://github.com/null3d-engine/null3d/tree/main/packages/water). Its surface and underwater shaders ship compiled, so your build does not compile them, and the package needs no extra setup for them.

A waterfall's spray comes from `@null3d/particles`, which the package lists as a peer dependency. It loads with the first fall that makes spray.

```sh
bun add @null3d/water @null3d/particles
```

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';
import { createWater } from '@null3d/water';

export default defineSketch(async (ctx) => {
  const { scene } = ctx;
  const camera = scene.createPerspectiveCamera({ position: [0, 3, 12], target: [0, 0, 0] });
  scene.setActiveCamera(camera);
  scene.createDirectionalLight({ direction: [-0.4, -1, -0.3], intensity: 3 });
  scene.setEnvironment(await ctx.assets.skyEnvironment());

  const water = createWater(ctx, {
    shapes: {
      kind: 'river',
      middle: [[-60, 0], [-30, 3], [0, 0], [30, -2]],
      halfWidth: 3,
      depth: 1.2,
      speed: 0.5,
    },
  });

  return {
    onUpdate() {
      water.update();
    },
  };
});
```

## The shape

`shapes` takes one shape or a list of them. The list shares one material and one reflection, so a river that runs into a lake costs one surface and one mirror. The package's [shape.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/shape.ts) makes the bodies.

### Where bodies meet

Each body has a mesh of its own, so where a river runs into a lake the two meshes overlap. There
each point of the surface belongs to one body. A lake owns the water inside its shore, and a river
the water outside every lake. The other mesh skips the point, so the water never draws twice there.
The package's [junction.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/junction.ts) holds the meeting.

<details>
<summary>Technical details: how the meeting blends</summary>

The river's waves give way to the lake's still water over about 3 m on each side of the meeting.
The surface lies flat within a few meters of it. Both meshes carry the river's current there, so
their waves agree on every pixel and leave no seam. A small map over each meeting holds these
values, which the add-on makes once, when it builds the meshes.

</details>

### A river

| Field | Takes | Default | What it sets |
| --- | --- | --- | --- |
| `kind` | `'river'` | Required | The kind of body |
| `middle` | At least two points as `[x, z]` in meters | Required | The middle line, from the source to the mouth. The current runs in the direction that the points give |
| `halfWidth` | A number, or one for each middle point, above 0 | Required | The half width at each point, in meters. The bed rises to the surface a third of the half width beyond it |
| `depth` | A number, one for each point, or a function of the point and the distance along the river | 1 | The depth under the middle line, in meters below the surface |
| `speed` | A number from 0, in meters a second | 0.35 | How fast the current runs downstream. 0 stills the water. A `current` function replaces it |
| `current` | A function of `x` and `z` that returns a velocity `[x, z]` in meters a second | None | The current at any point, where it does not follow the middle line. The surface carries its waves with it |
| `currentInto` | A function of a point list and an `out` pair, which writes the velocity | None | The same current for a frame's path: it passes no fraction as an argument and builds no tuple |
| `bed` | A function of `x` and `z` that returns a depth in meters | None | The depth of the bed at any point, where it does not follow the width and the depth. The surface reads it when the call is given `bed: 'shape'` |
| `mesh` | `{ step, across, reach }` | The call's `mesh` | This body's mesh detail, in place of the call's |
| `lips` | `{ start, end }`, each a lip as `{ lip, direction, lipForm }` | None | The edges that the river falls over, at the first or the last point of `middle`. The surface ends on the lip's line. See [an uneven lip](#an-uneven-lip) |

### A lake

| Field | Takes | Default | What it sets |
| --- | --- | --- | --- |
| `kind` | `'lake'` | Required | The kind of body |
| `shore` | At least three points as `[x, z]` in meters, in order around the lake | Required | The shore's outline |
| `depth` | A number from 0, or a function of the point and its distance from the shore | 2 | The depth of the deepest point, in meters below the surface |
| `shoreWidth` | A number above 0, in meters | 2 | How far from the shore a lake with one depth reaches it |
| `bed` | A function of `x` and `z` that returns a depth in meters | None | The depth of the bed at any point, where it does not follow the shore and the shore width. The surface reads it when the call is given `bed: 'shape'` |
| `mesh` | `{ cell }` | The call's `mesh` | This body's mesh detail, in place of the call's |

A lake holds still water. Its mesh reaches two grid cells past the shore. So the water fades
against the scene's own ground where that ground meets it, even a little past the outline. Both
kinds answer the same questions through `waterBody(shape)`: where the water reaches, the depth of
the bed at a point, and the current there.

## The water's options

| Option | Takes | Default | What it sets |
| --- | --- | --- | --- |
| `shapes` | A shape or a list of shapes | Required | The bodies of water that the surface draws |
| `level` | A number, in meters | 0 | The height of the water's surface |
| `foam` | A `FoamMap` | None | The map of the foam around what breaks the surface. `foamMap(ctx, obstacles, { origin, size })` makes one |
| `foamOpacity` | A number from 0 to 1 | 1 | How much of the water a full fleck of foam or white water covers. At 1 the foam is thick white water. A lower value draws thin foam: the bed shows through it, and close up it breaks into lace. The lace fades in between 1 and 0.75. `createWater` refuses a value outside the range |
| `ripple` | A number from 0 | 1 | The height of the ripples, as a factor of their base height |
| `waveAmplitude` | A number from 0 | 1 | The height of the long waves and of the wind's lift, as a factor of their base height. The fine ripples keep the strength that `ripple` gives them, so a small value gives a nearly flat surface that still ripples |
| `softness` | A number above 0, in meters | 0.12 | The gap to the bed over which the water fades at a shore |
| `colorAlongView` | A number from 0 to 1 | 0 | The share of the water's color at a low view that reads the whole way the view runs through the water, not its depth. A view from above keeps the depth. A wide sea takes a little, so a low view shows no sharp outline of the bed in the distance |
| `reflectionEvery` | A frame count from 1 to 16 for each preset | 2 on Low and Medium, 1 on High and Ultra | The frames between two draws of the reflection. The frame-budget governor, where it runs, doubles it while frames take too long. It counts while the camera stands still: a moving camera draws the reflection in every frame |
| `reflectionFollowsBudget` | `true` or `false` | `true` | Whether the frame-budget governor may raise `reflectionEvery`. Between draws the water shows the reflection of an older camera, so on a moving camera a raised count reads as a lag. `false` keeps the count |
| `layers` | A 32-bit mask | The camera's layers | The layers that the reflection draws. Leave out what lies on or under the water |
| `reflectionScale` | `1`, `0.5` or `0.25` | The quality preset's `reflectionScale`: 0.25 on Low, 0.5 on Medium and High, 1 on Ultra | The reflection's size as a share of the render size each way |
| `mesh` | `{ step, across, cell, reach }` | 2, 16, 2 and 1.36 | The meters between two cross sections along a river, the sections across it, a lake's grid cell, and how far past a river's half width its mesh reaches as a factor |
| `bed` | `'scene'` or `'shape'` | `'scene'` | Where the surface reads the depth of the bed: the copy of the scene's depth behind each pixel, or the depth that each shape describes |
| `material` | The standard material values | None | The surface's material, such as its volume's tint. The surface works its own thickness and transmission out, so it takes no value for those |
| `camera` | A `Camera` | None | The camera that the reflection follows. While it moves or turns, the reflection draws in every frame, so a moving view shows no mirror of an older one; a still camera keeps the cadence above. Without one, the cadence holds whatever the view does |
| `wind` | A wind field's `texture`, `origin`, `size`, `air` and `steadyAt` | None | The wind that lifts a long, low swell on the surface and shifts its crest. The surface works the air out once for each vertex. A field without `steadyAt` throws an error |
| `windRipple` | A number from 0 to 3.99 | 0 | The slope that the wind raises in short crests of its own, at a feature of a few tenths of a meter. At 0 the surface's waves run with their clocks alone |
| `rain` | A number from 0 to 1 | 0 | How hard rain falls on the surface. Each drop rings the surface where it lands. 0 draws no rings and costs nothing |
| `state` | A `WaterState` or its options | None | A grid that keeps short ripples, wakes and drifting foam between frames. `createWaterState` makes one, and a water may make its own from options. Without one the surface has no grid and pays nothing |

The package's [water.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/water.ts) reads these options, and [water.wgsl](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/water.wgsl) draws the surface.

## The foam around what breaks the water

`foamMap(ctx, obstacles, options)`, in [foam.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/foam.ts), makes the map that the surface breaks into flecks. Each obstacle
is a mark `{ x, z, r }` at the water's surface. The map holds how near every point lies to a mark,
from 1 at its edge to 0 a little way off. It stretches that reach toward +x, so the foam trails
there: the map takes the water to run along +x.

| Option | Takes | Default | What it sets |
| --- | --- | --- | --- |
| `origin`, `size` | Two numbers each, in meters | Required | The world area that the map covers |
| `width`, `height` | Texels | 1024, 224 | The map's texels along x and along z |
| `reach` | A finite number above 0, in meters | 0.35 | How far the foam reaches around a mark that gives no reach of its own |
| `trail` | A number, in meters | 1.6 | How far the foam trails toward +x behind a mark. 0 or less leaves a ring |

A mark takes a `reach` of its own, in meters, in place of the map's. So one water can foam further
around some of its stones than around others. A mark without one keeps the map's reach. A reach
on the map or on a mark that is not a finite number above 0 stops the call.

A mark also takes a `strength`, from 0 to 1, and 1 is the default. At 1 the flecks nearly cover the
water at the mark's edge. A lower strength keeps only the strongest flecks, so clear water shows
between them. Give the marks of a wake less strength the further they lie from the stone.

A mark can also be `solid`, from 0 to 1. It turns the foam there into white water, as where a stream
breaks over a step in its bed: strands that lie along the current, with gray blue troughs and torn
edges, and clear water between them. Give the marks where the water breaks a high value and the marks
downstream of them less, so the white water thins into flecks.

Without `solid`, the foam follows the current. Where the water runs, the foam is white water. It is
closed beside the stone and right behind it, and it opens into lace downstream. The slower the stream,
the less foam it has: near a standstill only broken islands are left. Where the water stands, the foam
lies in flecks. A value that you give holds in any water, so `solid: 0` keeps flecks in a fast stream.

Within a few meters of the camera, solid foam shows its bubbles. Thick white patches stay near the
place where the water breaks, and the bubbles stream through them with the current. Toward their
edges the bubbles open into a lace of threads, and the threads break into short pieces over clear
water. White water covers about the same share of the water at every distance. Foam piles up on the
side of a stone that meets the current. The extra work runs only where solid foam lies close to the
camera.

You can also draw a map yourself or load one from a picture. The water reads the red channel of your
texture and ignores the rest, so a gray picture works. To use solid foam in your own map, put its
share in the green channel and set `solid: true` on the `FoamMap`. A share in the blue channel counts
only where the water runs, so leave that channel at 0 if you do not want it.

The foam reaches `trail × (1 + r / reach)` meters toward +x from a mark, so a mark with a shorter
reach trails further in proportion to its radius.

## Ripples, wakes and foam with a memory

`createWater` and `createOcean` take a `state` option that gives the surface a grid which keeps its state from frame to frame. Objects push the grid: boats, falling water, a fish rising, a fountain's streams. The surface reads the grid's height as short ripples in its normal, and the foam that the grid holds as foam that drifts with the current and thins out. Without `state` the surface has no grid and the page pays nothing for it.

Give the water or the sea the options for a grid, or a grid that `createWaterState` made to share between surfaces. A water that makes its own grid also gives it the current of its shapes, so foam drifts with the river or the lake.

```ts
// sketch.ts
const water = createWater(ctx, {
  shapes,
  state: { origin: [-60, -20], size: [120, 40], width: 256, height: 96 },
});

// Each frame, for a boat or another thing that pushes the water.
water.state?.push({ x: boatX, z: boatZ, radius: 2.5, strength: 2, foam: 0.4 });
water.update();
```

`createWaterState(ctx, options)` makes a grid alone; `createWater` and `createOcean` take it as `state` too. The grid is a world-anchored box. Its edges fade the state to nothing, so the box does not reflect waves back into the water. Keep the pushed places inside the box.

| Option | Takes | Default | What it sets |
| --- | --- | --- | --- |
| `origin`, `size` | Two numbers each, in meters | Required | The world area that the grid covers |
| `width`, `height` | Whole numbers from 8 to 512 | By preset, from the box | Fixed texels along x and z. Without them the preset chooses the grid's long side and the box's aspect the other. The lightest preset gives 64 texels and the heaviest 256 on WebGPU and 192 on WebGL2; the governor lowers the size while frames run long |
| `speed` | A finite number from 0, in meters a second | 1.2 | The speed of a ripple across the grid. The call refuses a speed, timestep and texel size that the solver cannot hold steady |
| `damping` | A finite number from 0, in each second | 0.8 | How fast a wave's velocity fades |
| `foamLife` | A finite number above 0, in seconds | 6 | The time over which foam halves when nothing feeds it |
| `flow` | A current with `currentAt(x, z, out)` | The water shapes' current | The current that foam drifts along. A sea has none unless the page gives one |
| `dt` | A finite number above 0, in seconds | 1/60 | The time that one solver run advances |
| `steps` | A whole number from 1 to 8 | By preset | The most runs that one drawn live frame records. The preset gives 2, 3, 4 and 5 on WebGPU and 2, 2, 3 and 4 on WebGL2, and the governor lowers the cap while frames run long |

Each push lasts for one frame: call `push` again every frame while a thing pushes. A steady push gives an acceleration in meters a second squared. An impulse gives a velocity jump in meters a second, and takes `impulse: true`. Push an impulse once: when a frame records no run, the impulse waits for the next frame that does.

| Push field | Takes | Default | What it sets |
| --- | --- | --- | --- |
| `x`, `z` | Numbers, in meters | Required | The push's middle in the world |
| `radius` | A finite number from 0.001, in meters | Required | How far the push reaches |
| `strength` | A finite number | Required | The upward acceleration at the middle, or a velocity jump for an impulse |
| `foam` | A number from 0 to 1 | 0 | How much foam the push feeds |
| `impulse` | `true` or `false` | `false` | True for a one-frame impulse, such as a fish rising |

One frame takes 256 pushes at most; one more throws an error. `state.setSteps(n)` sets the most runs that one drawn live frame records, where 0 pauses the solver; `state.clearPushes()` drops pushes that have not reached the grid yet.

The solver follows the sketch's clock with the fixed `dt`. Each drawn live frame records the whole runs that the time since the last one owes, up to the frame's cap: a 120 Hz page records one run every other frame, a 30 Hz page two, and a frame longer than the cap drops the runs beyond it. A held frame, a replay and the first frame after a long pause run the time they owe up to 10 seconds, so the picture carries the state that the hold built. `state.runs` gives the runs recorded since the grid was made. Across presets and the governor, the grid is a feature of the water add-on: `waterStateGrid` sets the long side in texels, `waterStateSteps` the live cap, and the feature's budget lets the governor lower both while frames run long. A change of the grid's size makes its pass and texture again, so a custom reader takes `state.texture` again after a preset or governor change. The technique stays on; only its resolution and runs follow the budget.

Each push's place travels to the GPU as a share of the grid's box rather than a world coordinate, so half precision keeps it within about a twentieth of a texel at the presets' sizes. A push outside the box is not held inside it: keep pushed places inside the box and clear of its six-texel border fade.

The grid keeps four numbers in each texel: height in meters, vertical velocity in meters a second, foam thickness and the foam's age in seconds. It runs as one pass with history: a compute pass on WebGPU and in compatibility mode, and a fragment pass with the same solver on WebGL2. A page whose surface has a grid shows it; the pass runs while a material reads the texture. A custom water shader reads `state.texture` as `texture_2d_array<f32>`, names the layer that `state.texture.layer` gives, and reads the height from red, the velocity from green, the foam from blue and the age from alpha. Call `state.update()` once each frame after the pushes, and `state.destroy()` when the grid goes. On a WebGL2 device whose float targets fail the engine's probe, the grid keeps no pass: `state.pass` is undefined, `width`, `height` and `size` are 0, `texture` is a neutral black texel, pushes are ignored, and the surface draws with no state.

## Wind on the surface

Give `createWater` the field that [the wind add-on](wind.md)'s `createWind` makes, and the surface lifts a long, low swell under the air and shifts its crest with the gust. The surface works out the [steady field](wind.md#what-the-field-is) once for each vertex. So the swell answers the wind, its swirl and its gusts, but no push and no wake, which only the grid holds.

```ts
import { createWind } from '@null3d/wind';

const wind = createWind(ctx, { camera, box: 128 });
const water = createWater(ctx, { shapes, wind: wind.field });

return {
  onUpdate() {
    wind.update();
    water.update();
  },
};
```

`createWater` takes a plain texture and its box, so the water package does not import the wind add-on. A page can connect any field that gives a texture with the same layout, names the near corner of its box in `origin`, and answers `steadyAt`, the steady air at a place. `surfaceHeight` and the view from under the water use that answer, so they follow the surface that the wind lifts. The shader reads `air` at half precision, so a field of your own should round its settings in the same way. A surface that names no field still declares the field's textures, which it never reads.

`waveAmplitude` scales the lift that the wind gives the surface, along with the long waves. A slow stream can therefore keep a nearly flat surface, with fine ripples. Its wind field still moves the plants and the leaves around it.

A field's lift rides on a long swell, which suits a lake or a river. A pool, a basin or a fountain is small beside that swell, so the lift reads there as one flat tilt of the whole surface. Give such a body a `windRipple` and the surface takes the air in short crests of its own, a few tenths of a meter apart, so its reflection moves with the gusts that sway the trees. It is 0 by default, which leaves every other surface as it was.

The crests cost one read of the field for each pixel, so a wide lake keeps the default and lets its swell answer the wind.

```ts
const pool = createWater(ctx, {
  shapes,
  wind: wind.field,
  windRipple: 1,
  ripple: 0,
});
```

## Rain on the surface

Give `createWater` a `rain` amount, or call `water.setRain(amount)` while the scene runs, and each
raindrop rings the surface where it lands. A ring grows and fades in about a second, and the rings
drift downstream with the current. They bend the surface's mirror and its highlights, as real rain
does. A light rain rings a few of the surface's cells, and a downpour rings all of them.

![Raindrop rings on a lake beside a pale post and a dark stone.](../images/api/water/water-rain.webp)

Rain on the surface.

```ts
const water = createWater(ctx, { shapes, rain: 0 });

// When a storm starts:
water.setRain(1);
```

The rings follow the wet surface of [the weather example add-on](https://github.com/null3d-engine/null3d/tree/main/examples/addons/weather). Each cell of a grid about a meter
wide takes one drop at a time, with its place and its moment from the cell's hash. They give way where
one pixel covers more than a ring's line, so far water does not shimmer. Rain is off by default.
While it is off, the surface skips the rings' work.

## The water object

`createWater` returns an object. Call `update()` once in each frame, after the wind's `update()` and after the camera moves. A camera
that jumps to the water later in the frame shows one picture with an old reflection.

It follows the camera, so the reflection draws in every frame while the view moves or turns. For a camera on a boat, call it in `onLateUpdate` ([A camera on a boat](#a-camera-on-a-boat)). It applies the lowest quality tier's reflection cadence, and passes the wind field's gusts to the surface. [The API reference](reference/water.md#water) lists every member.

`surfaceHeight` and `currentAt` use the body that the point lies over, so a boat, a leaf or a
swimmer floats and drifts with the water under it. Where a river meets a lake, `currentAt` gives the
current of the body that owns the point, and `surfaceHeight` follows the flat, mixed surface there.
A frame's view that asks for both takes `sampleAt(place, out)`: `place` holds x, z and the time,
and `out` takes the height and the current. An `out` of six numbers also takes the waves' height
factor, and the height and the phase of the swell that the wind lifts. An `out` of seven ends with 1
where a body covers the point, and 0 where none does. The lists carry the fractions, so the call
allocates nothing.

The height is exact at the mesh's vertices. Between two vertices the surface draws a flat triangle,
which cuts across the short waves. So a buoy can stand a little above or below the drawn water. A
finer `mesh` closes that gap, and a smaller `waveAmplitude` shrinks it in proportion:

| Meters between vertices, `cell` or `step` | Usual gap at `waveAmplitude` 1 | 95% of places stay within |
|---|---|---|
| 2, the default | 15 mm | 43 mm |
| 1 | 9 mm | 26 mm |
| 0.5 | 3 mm | 9 mm |
| 0.25 | 1 mm | 3 mm |

Half the spacing makes four times the triangles, so give a fine mesh to a small body, or to one that
the view comes close to. The table's river also gets more sections `across` it at each step.

A camera half in the water needs a fine mesh too. On the default mesh it can see a wedge of dry bed
between the drawn water and the waterline. A finer mesh makes the wedge thinner, by the table above.

The object's `level`, `ripple`, `waveAmplitude` and `windLift` hold the numbers that the surface was made with. Code that
moves many floating things gives them to its own form of the waves, in place of a call for each thing.

## The tint of the water

The surface lets the bed's light through. The attenuation then takes a share of that light, for
each meter that it travels. The surface measures the travel as the depth of the bed under the
point. The water's own volume reaches from its surface down to that bed. So the tint of a shallow
creek follows its depth, and the caller sets how fast the tint gathers.

`attenuationColor` is the color that the light takes after `attenuationDistance` meters. A clear
creek takes a pale color over a distance of several meters. Most of the bed's light then reaches
the eye at every point, and a little more of it over the shallows. A dark color over a distance
shorter than the bed is deep takes most of that light away.

The water then reads as an opaque slab
of its color, with no bed under it. The surface works out its own thickness and transmission, so
those two values do not apply here.

The bend of the view through the surface follows the depth too, but it levels off at about 0.3 m of
water, and it ends at every waterline. A longer bend would land on stones and boats from far around,
and draw their outlines a second time. The color still follows the whole depth. Close to a rock or a
boat that stands out of the water, the bend shrinks, so the bed runs on up to it without a jump.

With `bed: 'scene'`, the bend also follows the depth of the place that it shows, so a round stone
under the water shows once. Each pixel of water then reads the picture's depth once more, and five
times more beside a stone.

Every pixel of water also reads the depth twice to find what stands out of the water nearby. Close to
such a thing it reads six times more. Far water, whose bend is under a pixel, skips those reads.
With `bed: 'shape'`, a pixel over a stone or a boat's hull reads the depth once more.

## The view from under the water

`createUnderwater(ctx, camera, water, options)` adds an effect while the camera is near or under the
water's surface, and removes it when the camera rises or leaves the water's outline. The effect reads each pixel's line of sight
from the camera's near plane. A camera half under the water then splits the picture at the
waterline.

A lake's outline is its `shore`. The surface reaches a few meters past it, to meet the bank. Draw the
shore where the water really ends: past it the camera counts as dry, also under the surface.

It bends the light with the current's slow wobble, plays caustics over the bed, and swallows the
light with distance into the water's own color.

The package's [underwater.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/underwater.ts) adds the effect.

| Option | Takes | Default | What it sets |
| --- | --- | --- | --- |
| `density` | A number from 0 | 0.07 | How much of the light the water swallows for each meter along the view |
| `color` | Three numbers from 0 to 1 | `[0.22, 0.42, 0.4]` | The water's own color, as a share of the air's color at the horizon |
| `absorption` | Three numbers from 0 | `[1, 1, 1]` | How fast the water swallows red, green and blue, as factors of `density`. Real water swallows red first, so `[2, 0.8, 0.7]` turns far things blue green |
| `mirror` | A number from 0 to 1 | 0 | How strongly the surface's underside mirrors the bed outside the window overhead. It suits a bed up to about 10 m under the surface |
| `bedCaustics` | A number from 0 | 1 | The share of the caustics that the effect lays over the bed and the things under the surface. The surface itself takes none. Give 0 when the bed's own material draws them |
| `ready` | A number, in meters | 0.6 | How near above the surface the camera comes before the effect is added |
| `release` | A number, in meters | 1 | How far above the surface the camera goes before the effect is removed |

Call `update(air, caustics)` in each frame with the light of the air at the horizon and the light of
the caustics. The view reads the sketch's time from the context that made it, so the waterline
follows the surface. Call it after the camera moves. For a camera on
a boat, call it in `onLateUpdate` ([A camera on a boat](#a-camera-on-a-boat)). The surface seen from below shows the world above through a window overhead,
and turns the light back past that window's edge.

With `mirror`, that turned-back light shows the bed and the stones. The effect finds them in the
picture itself, so a thing outside the view has no mirror image. Past a side of the picture, the bed
at that side stands in, blurred and half lost in the water's color.

The mirror suits water that a camera can see across. The image of a thing fades between about 9 m
and 20 m from the surface that mirrors it. The mirror also fades with distance from the camera, and
past 40 m the water's color alone stands there. At the default `density`, water 30 m thick keeps
about an eighth of the light, so the water itself hides that end. In much clearer water, or over a
deeper bed, the surface far off reads as the plain color of the water.

`createUnderwater` throws an error for a `mirror` outside 0 to 1. It also throws for a `bedCaustics`
or an `absorption` below 0 or without a finite value.

The camera under the water adds the effect, and sets the caustics on the bed:

```ts
import { createUnderwater } from '@null3d/water';

const underwater = createUnderwater(ctx, camera, water);
const caustics: [number, number, number] = [0.6, 0.55, 0.4];
water.setCaustics(caustics);

return {
  onUpdate() {
    underwater.update([0.7, 0.85, 1], caustics);
  },
};
```

## Waterfalls

![A creek falling from a cliff's lip in a white column into mist.](../images/api/water/waterfall.webp)

A waterfall.

```mermaid
flowchart LR
    lip["A river's lip,<br/>its current and a drop"] --> path["The path of<br/>falling water"]
    path --> sheet["A column of water:<br/>streaks that ride the water"]
    path --> spray["Spray, mist<br/>and a plume"]
    sheet --> fall["The waterfall"]
    spray --> fall
```

`createWaterfall(ctx, options)` makes a waterfall that falls from a river's lip. It turns over the lip as a curve of clear water. The curve stands up to 26 cm out from a square edge, whatever the width: about 5% of the width of a fall 5 m wide, and half the width of a fall 0.5 m wide. Over its first meters the water draws in by default to about a quarter of the lip's width, so a notch as wide as the lip shows rock beside it. The `narrow` option changes that. It hangs close to the rock under the brink, and fades where it nears a wall or a ledge behind it. The package's [waterfall.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/waterfall.ts) makes it. [fall.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/fall.ts) draws the column.

The sheet's material moves each streak with the water from the sketch's time alone, so the fall costs the CPU nothing in a frame. Spray froths at the lip, and a plume of mist rises at its foot.

<details>
<summary>Technical details: how the fall is shaped and lit</summary>

The water rolls over the lip as a smooth glassy tongue and arcs out. It then drops almost straight, as falling water does while the air slows it.

Below the tongue it turns white: a solid column of rough round ropes, with soft gray shade between them and clumps of froth that ride down with the water. Broken sheets a hand or two wide run down the column, with a few finer strands between them, and the froth tears their edges. Its outline tears into lobes and wisps, and its sides wander and break into separate ropes as it falls. Over the last part of its drop it breaks up into clumps and dissolves into a broad mist, about four times its width, that draws over its foot, so it never lands and never ends in a line.

A streak rides down at the water's own speed, and it stretches as the water speeds up. The fall is one closed column with an oval section. It is thin under the brink and deepens out from the cliff over its first few meters as it falls, so the fall has a solid body from the side as well as from the front. Its outline thins and tears wherever the view grazes it, so no side shows a clean edge. Small drops fly off the column.

White water scatters the light that reaches it from all round. So the column takes the sky's light as a surface facing up does, and gives back a share of the air's light that `setLight` names, as the mist beside it does, so it reads as the lightest thing beside it. The scene's light lights the column.

</details>

The spray and the mist are systems of [`@null3d/particles`](particles.md), which the water package depends on.

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';
import { createWater, createWaterfall } from '@null3d/water';

export default defineSketch(async (ctx) => {
  // A camera above the lip, and the scene's light, as the first-scene guide makes them.

  // The creek runs along +x and ends at the lip.
  const water = createWater(ctx, {
    shapes: { kind: 'river', middle: [[-40, 0], [0, 0]], halfWidth: 2.8, depth: 0.7, speed: 1.4 },
  });
  const fall = await createWaterfall(ctx, {
    lip: [0, 0],
    direction: [1, 0],
    halfWidth: 2.8,
    speed: 1.4,
    drop: 18,
  });

  return {
    onUpdate() {
      water.update();
    },
    onLateUpdate() {
      fall.update();
    },
  };
});
```

End the river's own surface at the lip. The river shows through the fall's first water, so its bed and
its foam run on to the edge. Over about the last 30 cm the fall's own clear water thickens from nothing and
takes over. So the river and the fall meet without a seam.

### An uneven lip

A lip is one straight line until you give it a form. Water over rock leaves from an edge with notches,
so give a natural fall a `lipForm`. It is a list of points across the water, each with how far the
lip stands out there. Give the same lip to the river and to the fall, and both follow one line:

```ts
const lip = {
  lip: [0, 0],
  direction: [1, 0],
  // Meters across, from the water's left to its right, and meters out past the straight line.
  lipForm: [[-2.8, 0], [-1.6, 0.05], [-1.4, -0.15], [-1, -0.12], [-0.9, 0.04], [1.1, 0], [1.3, -0.18], [2.8, 0]],
} as const;
const water = createWater(ctx, {
  shapes: { kind: 'river', middle: [[-40, 0], [0, 0]], halfWidth: 2.8, speed: 1.4, lips: { end: lip } },
});
const fall = await createWaterfall(ctx, { ...lip, halfWidth: 2.8, speed: 1.4, drop: 18 });
```

The lip may point aside from the river's end, and the river then ends on the slanted line. A notch, or the
slant over the river's width, must stay short of the river mesh's last `step`. Each point adds a vertex to the river's
end and two columns to the fall, so a dozen or two are enough.

| Option | Takes | Default | What it sets |
| --- | --- | --- | --- |
| `lip` | `[x, z]` in meters | Required | The middle of the lip, where the river's surface ends and the water falls |
| `direction` | `[x, z]` | Required | The way the water runs over the lip. Its length does not matter |
| `lipForm` | A list of `[across, out]` in meters, in order across | A straight line | How far the lip stands out at places across it, from the water's left to its right. A notch stands out by less than 0. See [an uneven lip](#an-uneven-lip) |
| `halfWidth` | A number above 0, in meters | Required | Half the river's width at the lip |
| `level` | A number, in meters | 0 | The height of the water's surface at the lip |
| `speed` | A number above 0, in meters a second | 1.2 | The current at the lip. It sets how far the water leaps out from the lip's line: at 1.2 m/s the back of the column is 0.6 m out 2 m down and 1.3 m out 13 m down. A wall that leans out further meets the water, and the column fades near the rock. Give the speed at the lip itself |
| `drop` | A number above 0, in meters | Required | How far the fall drops below the lip. A gathered stream thins into mist from about the middle of the drop, and a wide sheet over its last third |
| `spread` | A number from 0 | 0.3 | How far each side of the sheet widens for each meter that the water falls, once it has fallen a few meters: while it still falls as a stream it spreads little, and lower down it opens into a veil. At 0.3 a creek 5 m wide that falls 13 m is about three quarters as wide as the creek halfway down, and half as wide again at its foot |
| `narrow` | A number from 0 to below 1 | 0.75 | The share of the lip's width that the water draws in over its first meters. At 0.75 the water leaves a wide lip like a funnel and falls as one narrow stream, with bare rock on both sides. At 0.4 it falls as a band a little over half as wide as the lip. At 0.1 it falls as a curtain almost as wide as the lip, and `spread` then widens it toward the foot |
| `apron` | A number above 0, in meters | 0.4 | How far up the river the fall's sheet lies on the river's surface. Its clear water thickens from nothing at about 0.7 of that way to `clearColor` at the edge. A long apron hides the river's bed before the edge |
| `fadeBelow` | A number, in meters | None | The world height of a cloud sea, a fog bank or a mist that the fall drops into. A cloud that draws before the fall does not hide it, so below this height the fall vanishes itself, each clump at its own depth. The water breaks up and bursts into mist over the part of the drop above it |
| `fadeDepth` | A number above 0, in meters | 2.5 | How far below `fadeBelow` the last of the water vanishes. At 2.5 the fall ends in a short, torn hem at the cloud's top. At 6 a tall fall melts slowly into the mist that climbs round its foot; set `fadeBelow` higher then, so the water is gone where the cloud starts |
| `clearColor` | Linear red, green and blue | `[0.05, 0.075, 0.068]` | The color of the clear water that bends over the edge, before it turns white. The default is a dark gray green. Give it the color of the river above, and the river runs over the edge with no line between the two |
| `clearDepth` | A number above 0, in meters | 0.7 | How far down the water stays clear. At 0.7 it turns white soon after the edge. At 1.5 clear water runs well down the drop first. A fall with a low `narrow` parts into strands that turn white at heights of their own, from just under the edge to about twice this depth. A small value, such as 0.1, brings white water up to the edge |
| `stones` | Up to 4 pairs of a place and a half width, in meters | none | The stones that stand on the edge and part the water. The place counts from the lip's middle to the water's right. Below each stone the fall has a notch between white threads of water. Each thread ends at a depth of its own, from a quarter of a stone width to two stone widths down, so the notch has a ragged foot. Close to the camera, loose drops fall through it. The option draws no stone: place your own at the same spots, sunk in the bed |
| `spray` | A number from 0 to 3 | 1 | The spray and the mist, as a factor of the fall's own. At 0 the fall makes no particles, and neither `@null3d/particles` nor the engine's particle code loads |
| `mist` | A number from 0 to 3 | 1 | The mist round the fall's foot and the plume that rises from it, as a factor of the fall's own, which `spray` scales too. At 0 the fall makes neither, for a scene whose own cloud draws the mist at the fall's foot: puffs lit apart from that cloud draw a gray patch over it |
| `layers` | A 32-bit mask | Layer 0 | The layers that the sheet and the spray draw on |
| `wind` | A wind field, such as `createWind`'s `field` | None | The air that carries the mist |
| `material` | The standard material values | None | The sheet's material, such as the color of its white water. Leave `forceSinglePass` off: in one draw the sheet's back and front take turns on top, and squares show |
| `mesh` | `{ across, down }` | 24 and 40 | The sections round the column, and its rows from the lip to the foot |

`createWaterfall` returns a promise of a waterfall object, since the particle code downloads on
first use. Call its `update()` once in each frame, in `onLateUpdate`, after the wind steps. [The API reference](reference/water.md#waterfall) lists every member.

A fall that lies past the edge of a water's surface does not show in that water's mirror. Put it on
a layer that the water's `layers` option leaves out, so the reflection pass skips it.

## The ocean

![A wooden sailing boat on an open sea with steep waves, under a cloudy evening sky.](../images/api/water/ocean.webp)

The water add-on fills the sea's heights with compute passes every frame.

```mermaid
flowchart LR
    spectrum["Wave spectra,<br/>a layer for each band"] --> chain["The transform:<br/>14 butterfly passes,<br/>then the heights in meters"]
    chain --> sea["The sea's material:<br/>heights, slopes, foam"]
    reflection["A reflection pass"] --> sea
    sea --> ocean["The sea"]
```

`createOcean(ctx, { camera })` makes an open sea. Its waves come from two or three bands of wave
spectra. A band is a square tile of the sea whose waves are a sum of plane waves. A spectrum gives
each wave an amplitude from the wind, and a seeded random number gives its phase.

The package's [ocean.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/ocean.ts) makes the sea, [spectrum.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/spectrum.ts) makes its bands, and [fft.wgsl](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/fft.wgsl) holds the transform.

The add-on transforms each band's spectrum into the height of the sea every frame, with compute
passes that a material reads in the same frame. Each axis takes seven radix-2 butterfly stages, and
the transform runs on the GPU, not the page's thread. On WebGL2 the same chain draws as fragment
passes. One material sums the bands at their own scales, so a long swell, a wind sea and chop move
together.

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';
import { createOcean } from '@null3d/water';

export default defineSketch(async (ctx) => {
  const { scene } = ctx;
  const camera = scene.createPerspectiveCamera({ position: [0, 12, 40], target: [0, 2, 0] });
  scene.setActiveCamera(camera);
  scene.createDirectionalLight({ direction: [-0.4, -1, -0.3], intensity: 3 });
  scene.setEnvironment(await ctx.assets.skyEnvironment());
  const ocean = createOcean(ctx, { camera });
  return {
    onUpdate() {
      ocean.update();
    },
  };
});
```

### The ocean's options

| Option | Takes | Default | What it sets |
| --- | --- | --- | --- |
| `camera` | A camera | Required | The camera that the sea's mesh follows |
| `level` | A number, in meters | 0 | The height of the sea's surface |
| `bands` | Two or three `OceanBand` values | A swell, a wind sea and chop | Each band's tile in meters, its significant wave height, its wind's speed and heading, and its seed |
| `reach` | A number above 0, in meters | 3000 | How far past the camera the mesh reaches |
| `segments` | A whole number above 0 | 256 | The mesh's segments each way. The cells grow with distance, so the camera keeps fine waves |
| `foam` | A number above 0, in meters | 1.1 | The height at which foam breaks on a crest |
| `softness` | A number above 0, in meters | 0.12 | The gap to the bed over which the water fades at a shore |
| `body` | `{ color, distance }` | None | The light that deep water scatters back: a linear color, and the depth in meters at which it hides about two thirds of the bed, above 0 and 12 by default |
| `glow` | A number from 0 | 0 | How strongly a low sun shines through the tops of the waves ([Light through the waves](#light-through-the-waves)) |
| `reflectionEvery` | A frame count from 1 to 16 for each preset | 2 on Low and Medium, 1 on High and Ultra | The frames between two draws of the reflection. It counts while the camera stands still: a moving camera draws the reflection in every frame |
| `reflectionFollowsBudget` | `true` or `false` | `true` | Whether the frame-budget governor may raise `reflectionEvery`. Between draws the sea shows the reflection of an older camera, so on a moving camera a raised count reads as a lag. `false` keeps the count |
| `layers` | A 32-bit mask | The camera's layers | The layers that the reflection draws |
| `reflectionScale` | `1`, `0.5` or `0.25` | The quality preset's `reflectionScale`: 0.25 on Low, 0.5 on Medium and High, 1 on Ultra | The reflection's size as a share of the render size each way |
| `material` | The standard material values | None | The surface's material, such as the water's tint and its thickness |
| `state` | A `WaterState` or its options | None | A grid that keeps short ripples, wakes and drifting foam between frames. Without one the sea has no grid and pays nothing |
| `shore` | An `OceanShore` | None | A shore where the swell slows, stands up and breaks, and a wash that runs up the sand and leaves a wet line that dries. Without one the sea draws none of this and runs no shore code |

`OCEAN_BANDS` holds the default bands. Give a band of your own to change the sea: a wider tile
holds longer waves, and a taller significant height lifts them further.

### The color of deep water

Clear water over a deep bed shows that bed, or the empty space where the scene has none. Real water
scatters light back, so the deep has a color of its own. `body` gives the sea that color:

```ts
// sketch.ts
const ocean = createOcean(ctx, {
  camera,
  body: { color: [0.03, 0.06, 0.105], distance: 8 },
  material: { color: '#ffffff', attenuationColor: '#38b9e4', attenuationDistance: 12 },
});
```

The two colors stay apart. The water scatters `body.color`, and the bed's light passes through the
material's `color` and its attenuation. At each depth the sea shows a share of both, so a bay runs
from sand through turquoise to blue with no gray between. The open sea needs no floor under it.

Keep a little red in `body.color`. The default tone curve strengthens color, and a deep blue with
almost no red falls outside what the screen can show. Its red then stops at black, and a line
follows one depth around the bay. In the example, a red of 0.03 beside a blue of 0.105 has no line in
daylight.

Weaker light needs more red, and 0.044 keeps this color free of the line at dusk too. A longer
`distance` also needs more: the bed's green and blue then reach deeper, where the red has gone.

The sea bends the view of its bed by about 0.3 m of water at most, since a longer bend would draw a
boat's outline a second time. Close to a boat or a rock the bend shrinks, as in a river. Its color
still follows the whole depth.

The sea's default `color` is dark and darkens the bed at every depth, so the example sets a white
one. The scene's lights light the water's own color, so it darkens at night. From below, the surface
leaves that color out and absorbs nothing. The sky and what stands above the sea show through, in
the tint of the material's `color`, so the dark default darkens them too. The color and the distance hold for the life of the sea: to change them, destroy it and
make another.

The mesh ends at `reach`, and its cells grow with distance. A longer reach makes the cells near the
camera larger too, so a preset with few `segments` loses its fine waves. Give `horizon` instead: the
last ring of cells alone then runs on to that distance, for no extra triangles. Use it where a high
camera sees the sea end before the sky. A light's `'auto'` shadow distance grows with it, so give that
light a fixed `distance`.

### Shore waves and the wash

A sea with a `shore` breaks its swell on a beach. The sea bakes a map of the shore once at setup
from `depthAt`, the depth of the water at a point: positive under the surface, zero or negative on
dry land. The map holds the depth and the travel time of the swell from the waterline. The swell
slows in the shallows, so the fronts of its breakers follow the depth contours and curve toward the
shore. Each breaker stands up as the bed rises, breaks in white water, and its foam spreads behind
the crest.

The wash follows the same clock. Each swash runs up the sand and drains, and the wet film that it
leaves dries over `dryTime`. The farthest height that is still wet is the decaying reach of the
recent swashes, so the damp wet line stays after the water has drained and narrows between waves.
The sea draws a finer mesh of its own along the breakers and another for the wash on the sand; the
sea's own surface hands the shallow band to them and cross-fades where the water deepens past the
break. The sea draws first at full cover and the surf blends over it, so the two leave one coverage
of the water; neither writes depth where they overlap. All of it draws on WebGPU, in compatibility
mode and on WebGL2, and it adds no pass.

```ts
const ocean = createOcean(ctx, {
  camera,
  shore: {
    origin: [-120, -60],
    size: [240, 120],
    depthAt: (x, z) => SEA_LEVEL - groundHeight(x, z),
  },
});
```

`bakeShoreMap`, `surfMesh`, `washMesh`, `shoreEdge` and the shape functions are exported for a page
that bakes or tests its own map. `ocean.shore` gives the baked map and shape. `ocean.heightAt`
includes the shore wave.

| Option | Takes | Default | What it sets |
| --- | --- | --- | --- |
| `origin` | `[x, z]` in meters | Required | The world point that the map's first corner covers |
| `size` | `[x, z]` in meters | Required | The world size that the map covers |
| `width`, `height` | Whole numbers from 8 to 512 | 256 | The map's texels each way |
| `depthAt` | A function of `x` and `z` that returns meters | Required | The water's depth at a point: positive under the surface, negative on land. The map is baked from it once, and the surf and wash meshes take their heights from it |
| `period` | A number of at least 0.5 seconds | 9 | The seconds between two breakers |
| `breakHeight` | A number above 0, in meters | 0.9 | The height that a breaker reaches at its break |
| `breakDepth` | A number of at least 0.2, in meters | 3 | The depth at which the swell starts to break |
| `runUp` | A number above 0, in meters | 1.2 | The meters above the waterline that the swash runs up the sand |
| `dryTime` | A number above 0, in seconds | 12 | The seconds over which the wet film dries |

The map's outer 6% of each side fades the shore's waves, foam and wash to nothing, and the sea draws
its own surface past the fade. Keep the whole active band inside the box's inner 88% on every side:
the water where the surf mesh ends past the break, and the sand that the wash reaches. The Island
bay's box is 640 m on a side at 384 texels (1.67 m a texel), with the beach's waterline 114 m in
from every edge, past the 38.4 m fade.

`createOcean` registers a `shore` feature beside its `ocean` feature. Its setting `shoreMesh` aims at
the meters between surf and wash mesh vertices: 3.2 on Low, 2.4 on Medium, 1.6 on High and 1.2 on
Ultra. The mesh builder rounds the aim to a whole number of the map's texels, at least one texel,
and the frame-budget governor doubles the aim up to 9.6 while frames run long. Its budget is 1.5,
1.5, 2.0 and 2.0 ms a frame from Low to Ultra, with a quarter as the governor's floor. Call
`ocean.setShoreDrawn(false)` to leave the surf, the wash and the shore's shader terms out at run
time for speed, and `ocean.setShoreDrawn(true)` to draw them again; the lowest quality tier leaves
them out until the tier ends. The sea's `heightAt` still includes the shore wave.

### Light through the waves

A wave is thin at its top. When the sun stands low behind it, light passes through and the crest glows green. `glow` draws that light:

```ts
// sketch.ts
const ocean = createOcean(ctx, {
  camera,
  body: { color: [0.016, 0.046, 0.066], distance: 1.4 },
  glow: 0.4,
});
```

The light shows on the side of a wave that turns away from the sun, where the camera looks toward the sun. It grows with the height of the wave against `foam`, and foam covers it. A high sun shines down into the deep, so the glow fades as the sun climbs. It takes its color and its strength from the scene's main directional light, and it is gone when that light sets.

About 0.4 suits a natural sea. More than 1 looks like colored glass. The glow does not know the depth of the water, and an object's shadow does not darken it. Rivers and lakes from `createWater` have no glow.

### The ocean object

`createOcean` returns an object. Call `update()` once in each frame, after the camera moves. It moves the mesh about the camera, and follows it for the reflection's cadence, which draws in every frame while the view moves. For a camera on a boat, call it in `onLateUpdate` ([A camera on a boat](#a-camera-on-a-boat)). [The API reference](reference/water.md#ocean) lists every member.

`heightAt(x, z)` gives the sea's height at a world place, in meters, at the sketch time. The sketch's thread transforms each band five times a second and blends between by the heights and their speeds. So a read in every frame costs little, and the height never jumps. It stays within one to two millimeters of the bands' exact sum. `update()` works out the next heights ahead, one band in a frame, while a page reads. A boat or a camera floats by reading `heightAt`. A mesh that follows the camera keeps fine waves
near the eye and spends its vertices far away.

## A camera on a boat

Give the camera the boat as its `parent`. Move the boat in `onUpdate`, and call the `update` of the
water, the sea and the view from under the water in `onLateUpdate`:

```ts
return {
  onUpdate() {
    boat.setPosition(x, water.surfaceHeight(x, z, ctx.time.now), z);
  },
  onLateUpdate() {
    water.update();
    underwater.update(air, caustics);
  },
};
```

- In `onUpdate` they follow such a camera one frame behind, because the engine has not yet moved it with
  the boat. The waterline across the lens then stands beside the surface that the frame draws. In the
  first frame they take the world's origin as the camera's place.
- A move of the boat or of the camera in `onLateUpdate` itself reaches them one frame later.
- For the view from under the water, every parent of the camera has a scale of 1. A camera under a
  scaled parent measures distance in the parent's units, and the effect counts in meters. To draw a
  boat's model at a scale, put the model and the camera side by side under a group of scale 1.
- Change the camera's parent in `onUpdate`. After `setParent(null, { keepWorld: true })`, the camera has its new place in `onLateUpdate`, and until then its own position is still the one on the boat.
- The reflection draws in every frame while the boat moves, also where the preset draws every second one.

## Costs and limits

- **A shore's memory and cost.** The shore map is one `rgba16float` texture of `width` by
  `height` texels, 8 bytes a texel: 1.125 MiB for a 384 by 384 map. The surf and wash meshes aim
  for cells about 1.6 m across at High over the breaker band and the sand that the wash reaches,
  rounded to a whole number of the map's texels and never smaller than one texel; the `shoreMesh`
  setting gives the aim, from 3.2 m on Low to 1.2 m on Ultra, and the governor doubles it, up to
  9.6 m. They draw with the materials of the add-on. The map is baked once at setup; nothing
  allocates in a frame. The wet line needs no state: the wash shader works out the drying from the
  swash's own clock at its eight most recent peaks, in a loop of eight steps. An older peak can
  matter only when `dryTime` is beyond about 28 periods, where the wet line stops widening with a
  longer dry time.
- **The scene's depth.** The surface declares `sceneInputs: ['sceneDepth']` and its textures. The
  engine gives a depth-reading material room for its own maps; an engine that refuses them stops
  the call with E1217. The depth gives the water its depth behind each pixel, so a shore fades
  against the bank. With `bed: 'shape'`, the mesh carries each vertex's bed depth in its vertex
  colors and the surface reads that instead, for a bed that the scene states rather than draws. A
  stone that stands nearer than that bed still gives the water over it the color of its own depth.
- **Tight bends.** A river may turn more tightly than its half width. On the inside of such a bend,
  each row of the mesh ends where the next one would cross it, so the surface does not fold over its
  own back. The rows of the rest of the bend cover the water there. Give a sharp hairpin more than one
  point. A single corner of more than 90 degrees can still fold where the rows lie about half the
  river's width apart, or further.
- **Which depth to use.** Keep `'scene'` where the shape does not know its bed, such as a lake on a
  terrain, or where piers, boats and fish stand in the water. Use `'shape'` where each shape
  describes its bed, such as a stream with a `bed` function. It reads the picture's depth less often,
  while `'scene'` turns water that hangs over an edge dark.
- **The reflection.** The pass draws the scene a second time, with the rows in the package's [cadence.ts](https://github.com/null3d-engine/null3d/blob/main/packages/water/src/cadence.ts). It draws every other frame on Low and Medium, and every frame on High and Ultra, and every frame while the camera moves or turns. A moving view never shows a mirror of an older one, and the cadence returns when the view settles.
- **The reflection's limits.** When frames take too long, the frame-budget governor, where it runs, doubles the wait, up to every 16th frame. While the lowest quality tier applies, a still camera draws the reflection every 16th frame whatever the preset and the governor give; leaving the tier gives the budget back.
- **Water out of sight.** While no camera sees the water, its reflection does not draw. A camera that turns away hides the water, and so does a hill of the [terrain add-on](terrain.md). The first frame that shows the water again draws the reflection ([Reflections out of sight](render.md#reflections-out-of-sight)).
- **Things over the water.** A bridge or a branch that hangs over the water can leave a little of its color on the water just behind it. In rough water, it can also leave faint streaks far behind it, up to the far shore. Things that stand in the water leave no color just behind them.
- **The reflection's cost in the overlay.** The stats overlay shows the cadence as `reflectionEvery`, the pass's GPU time and its share of a frame as the water row's budget, and its memory. The pass costs no pipeline of its own, and its texture goes with `destroy`.
- **Levels of detail.** The river, lake and ocean meshes take `levels: false`, because the waves
  move their vertices in the shader. The engine plans no levels for them.
- **Transmission.** The surface lets light through, so the engine copies the scene's colors in the
  frame that the water draws. The water draws both faces.
- **See-through things over the water.** Water draws before the other blended objects, at the order
  -0.5, so spray, petals and mist over it show wherever they are. An object with an order of -1 or
  less draws before the water, which then paints over it.
- **See-through things behind the water.** That copy holds the opaque scene only. Blended clouds, mist
  and particles are missing from what shows through the water, and the water hides them. A river's
  end that hangs over open air shows as a flat strip against the clouds. Let the bed reach out under
  the last row of the river.
- **Nothing before its first use.** A page that never creates water downloads none of the add-on.
- **A waterfall.** It draws one blended mesh, a closed column of just over 2,000 triangles at the
  default detail. For a fall 2.5 m wide that drops 10 m, each of its particle systems holds a few
  hundred large puffs at most; a taller or wider fall makes more. The column reads the copy
  of the scene's depth. The puffs blend over the pixels that they cover, so lower `spray` where a
  phone's frame is short.
- **One way to make water.** Use this package rather than a hand-written custom material, so a
  scene's water has one owner.
- **One water a page.** The add-on registers one water feature, so a page makes its water with one
  `createWater` call. Give that call every body that shares the surface and the reflection. An
  ocean is a feature of its own, so a page may draw a river and a sea.
- **The ocean's transform.** A sea adds 14 butterfly passes, one pass that puts the heights in
  meters and one reflection pass. Those 16 passes take 16 of the 31 passes that a sketch may add,
  so leave room for the sketch's own. Each transform pass runs on a 128 by 128 grid, with a band
  to a layer, and the reflection draws at the reflection scale. The stats overlay names the
  add-on's ocean row and its budget, and the frame's GPU time holds the transform's share.
- **A state grid.** The grid adds one pass of the sketch's 31, with history, while a surface shows
  its texture. Its memory is 32 bytes for each texel of one state on WebGPU and in compatibility
  mode, and 24 on WebGL2: at full quality the 256 by 256 grid takes 2 MiB or 1.5 MiB, and the
  lightest preset's 64 by 64 grid takes 128 KiB or 96 KiB. A flow map takes 32 KiB, and the push
  list takes 4 KiB. Each texel reads its own state and four neighbours, five more texels for the
  foam's advection where a flow map is set, and two texels for every push that the frame holds, up
  to 512 reads at the 256-push cap: a harbour with 32 steady pushes and no flow reads 69 texels a
  run. The work
  runs once for each texel of the grid, not each pixel of the picture. The preset rows and the
  governor choose the grid's size and the runs a frame records; a surface without `state` makes no
  pass, keeps no grid and draws as it did before.

<details>
<summary>Technical details: what the water's memory figure counts</summary>

The overlay's memory figure holds the mesh arrays, the map of where bodies meet, and the foam texture that the add-on made. The reflection target is the render graph's.

</details>

<details>
<summary>Technical details: the fall's particle systems</summary>

The fall adds four particle systems: a froth at the lip, the drops thrown off the column, the mist that the fall dissolves into, and the plume at its foot.

</details>

## Related pages

- [Custom passes and render targets](../guides/custom-passes.md): the reflection pass, the custom
  material and the underwater effect that this add-on builds on.
- [Surface functions](../shaders/surface-functions.md#the-scenes-depth): the scene's depth in a
  custom material.
- [Quality API](quality.md): the preset and the frame-budget governor.
- [Rivers and lakes](https://github.com/null3d-engine/null3d/tree/main/examples/water): a river winds down a valley into a lake, and the camera dives under it.
- [The ocean](https://github.com/null3d-engine/null3d/tree/main/examples/ocean): three bands of wave spectra, transformed by compute passes every frame.
- [Waterfalls](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/creek): the fall is one part of the Creek showcase, which also runs a creek, a spring pool and an underwater view.

## API reference

[The API reference](reference/water.md) lists every export of this page with its type and description. The engine's doc comments make it.
