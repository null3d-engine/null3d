# Water for null3D

`@null3d/water` draws the water in a null3D scene. One shape describes a river that follows a line,
or a lake that fills an outline. The surface has waves and ripples that the current carries, and
caustics on the bed. It foams around what breaks the surface, and its shore fades against the bank.
It mirrors the banks and the sky, as often as the quality preset affords. A camera that dips under
the surface keeps it, and a second effect tints, bends and lights the view from below. A shape may
give the bed and the current as functions of any point, and may give its own mesh detail, for water
that a middle line and a width do not describe.

Rain, when a page turns it on with `rain` or `setRain`, rings the surface where its drops land,
and the rings drift with the current.

`createWaterfall` draws a fall from a river's lip. The water rolls over the lip as a glassy tongue
and drops almost straight. It turns white, parts into round ropes with torn edges, and from about
halfway down bursts into a cloud of mist, so it never lands. Its spray, mist and plume come from
`@null3d/particles`, which loads with the first fall that makes spray.

`createOcean` draws an open sea instead. Its waves come from two or three bands of wave spectra.
Compute passes transform each band into the height of the sea in every frame. One material sums the
bands at their own scales, lights their slopes, breaks foam on the crests and mirrors the sky.
WebGL2 draws the same chain as fragment passes, and each band's heights match the transform on the
page's thread there as they do on WebGPU.

## Install

```sh
bun add @null3d/water @null3d/particles @null3d/engine
```

The package needs `@null3d/engine` and `@null3d/particles` at the same version. The particles
add-on draws a waterfall's spray, mist and plume.

## Use

```ts
import { defineSketch } from '@null3d/engine';
import { createUnderwater, createWater, foamMap } from '@null3d/water';

export default defineSketch((ctx) => {
  const { scene, geometry, materials } = ctx;
  const camera = scene.createPerspectiveCamera({ position: [0, 3, 12], target: [0, 0, 0] });
  scene.setActiveCamera(camera);
  scene.createDirectionalLight({ direction: [-0.4, -1, -0.3], intensity: 3 });

  const water = createWater(ctx, {
    shapes: [
      {
        kind: 'river',
        middle: [[-60, 0], [-30, 3], [0, 0], [30, -2]],
        halfWidth: 3,
        depth: 1.2,
        speed: 0.5,
      },
      {
        kind: 'lake',
        shore: [[40, -20], [90, -14], [96, 12], [52, 22]],
        depth: 3,
        shoreWidth: 5,
      },
    ],
    foam: foamMap(ctx, [{ x: 0, z: 0.4, r: 0.6 }], {
      origin: [-60, -12],
      size: [160, 24],
    }),
  });
  const underwater = createUnderwater(ctx, camera, water);
  const caustics: [number, number, number] = [0.6, 0.55, 0.4];
  water.setCaustics(caustics);

  return {
    onUpdate() {
      underwater.update([0.7, 0.85, 1], caustics);
      water.update();
    },
  };
});
```

The mesh, the material and the reflection come from the shapes. Call `update` once in each frame,
so it draws the reflection in its turn. A shape resolves on its own with `waterBody(shape)`.

For a boat or a leaf that floats on the water, read `surfaceHeight` and `currentAt` at its point. A
frame that reads both takes `sampleAt(place, out)`, which writes the height and the current into
one list without allocating.

An open sea takes one call:

```ts
import { createOcean } from '@null3d/water';

const ocean = createOcean(ctx, { camera });
return {
  onUpdate() {
    ocean.update();
  },
};
```

The sea's mesh follows the camera, and its bands come from `OCEAN_BANDS`. Give `bands` two or three
bands of your own to change it, and read `heightAt(x, z)` where something floats.

A waterfall falls from the lip at a river's end. End the river's own surface there:

```ts
import { createWaterfall } from '@null3d/water';

const fall = await createWaterfall(ctx, {
  lip: [0, 0],
  direction: [1, 0],
  halfWidth: 2.8,
  speed: 1.4,
  drop: 18,
});
return {
  onLateUpdate() {
    fall.update();
  },
};
```

## The two bodies

A river takes the points along its middle, from its source to its mouth, its half width and its
depth. Its current runs along the middle line at `speed`. A lake takes the points around its shore.
It takes the depth of its deepest point, and how far from the shore the bed reaches that depth. Its
water is still. The bed under a point comes from the description. The surface reads the scene's own
depth where the bed is drawn, so a shore ends against the real bank.

A depth may be one number, one for each point of a middle line, or a function of the point. A river
may also take it as a function of the distance along the river. A lake may take it as a function of
the distance from its shore. A shape whose bed or current a middle line and a width do not describe
may give `bed(x, z)` and, for a river, `current(x, z)` as functions of any point. The surface then
reads that bed when the call is told `bed: 'shape'`, and carries its waves with that current.

A frame's path takes a river's current in the list form `currentInto(place, out)`. That form passes
no fraction as an argument and builds no tuple.

A current moves the whole wave set: each wave's direction turns into the current's frame, so the
crests keep every angle between them and all of them travel downstream. Still water keeps the
authored directions and each wave's own speed.

## Costs and limits

- The surface is a custom material that declares `sceneInputs: ['sceneDepth']` and its textures,
  among them the mirror and the foam map. The engine's depth input gives the water its depth behind
  each pixel, unless the call is told `bed: 'shape'` and reads the depth that each shape describes
  instead. The engine refuses the bindings when the build has no room for them. So a page needs an
  engine that takes a depth-reading material with textures.
- The reflection pass draws the scene a second time. Its cadence is every other frame on Low and
  Medium, and every frame on High and Ultra; `reflectionEvery` gives a cadence of the caller's own.
  The pass follows the preset as it changes.
- The surface lets light through with transmission. The engine therefore copies the scene's colors
  in the frame that the water draws. The surface draws both faces, so it shows from under the water.
- A waterfall draws one blended mesh, a closed column, and four particle systems. Its streaks move
  from the time alone, so a frame only steps the particles' emitters. The particles add-on and the
  engine's particle code load with the first fall that makes spray.
- The water costs no memory until a scene creates it. The add-on's code and its shaders load only
  when a sketch imports it.
- The ocean takes 16 of the 31 passes that a sketch may add. Its transform runs seven butterfly
  stages for each axis, then one pass puts the heights in meters. Each runs on a 128 by 128 grid
  with a band to a layer. The 16th pass is the ocean's reflection. A sketch that draws a sea leaves
  room for its own passes.

`@null3d/water` owns all water. A scene makes water with it, not with a hand-written custom
material. So there is one way to make water, with one set of settings.
