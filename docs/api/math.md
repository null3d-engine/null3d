---
id: api/math
title: Math helpers
summary: "vec3, quat, mat4 and color on plain arrays; math.clamp, lerp, damp and a random generator that hold mode seeds; the maths entry and createMath for a deterministic simulation."
---

# Math helpers

The math helpers work on plain arrays, in the style of the gl-matrix library. A helper that makes a vector, a rotation, a matrix or a color writes it into the array you pass first, `out`. It also returns that array. The helpers allocate nothing, so create your arrays once in the setup and reuse them in every frame.

The helpers are in [create-math.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/math/create-math.ts).

```ts
import { vec3 } from '@null3d/engine';

const offset = vec3.create();          // [0, 0, 0], made once
vec3.set(offset, 1, 2, 3);
vec3.add(offset, offset, [0, 1, 0]);   // offset is now [1, 3, 3]
const length = vec3.length(offset);
```

The engine exports five groups of helpers: `vec3` for vectors, `quat` for rotations, `mat4` for matrices, `color` for colors and `math` for single numbers. They work in the sketch and on the page. A simulation that a server replays imports the exact ones from the [maths entry](#the-maths-entry-for-a-deterministic-simulation). A bundler keeps only the helpers that your code calls, so a sketch that calls `vec3.add` downloads that one function. The vector, rotation and matrix helpers are in [vec3.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/math/vec3.ts), [quat.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/math/quat.ts) and [mat4.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/math/mat4.ts); the rest are in the [math folder](https://github.com/null3d-engine/null3d/tree/main/packages/engine/src/math).

## Arrays

- A helper reads the first elements of each array it gets: 3 for a vector, 4 for a quaternion and 16 for a matrix. Tuples such as `[0, 1, 0]`, plain arrays and typed arrays all work.
- `out` can also be an input, as in `vec3.normalize(v, v)`. Each helper reads its inputs before it writes.
- `vec3.create()`, `quat.create()` and `mat4.create()` make new arrays, so call them in the setup, never in `onUpdate`.
- Make the arrays that helpers write into with `create()`. An array literal of whole numbers, such as `[0, 0, 0]`, also works. But in Chrome, a helper that has written a fraction into such an array then makes a small object on every call. The `create()` functions make arrays that hold fractions from the start.
- A helper reads an array from its start. To work on one row of an instance batch, copy the row into a scratch vector with `vec3.set`, and copy the result back.

## Example: an object that chases a point

```ts
import { defineSketch, quat, vec3 } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials, time }) => {
  const camera = scene.createPerspectiveCamera({ position: [0, 6, 12], target: [0, 0, 0] });
  scene.setActiveCamera(camera);
  scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3 });
  const drone = scene.createMesh({
    mesh: geometry.box({ width: 0.4, height: 0.2, depth: 0.8 }),
    material: materials.standard({ color: '#e8554e' }),
    dynamic: true,
  });

  // Scratch arrays: made once, reused in every frame.
  const goal = vec3.create();
  const position = vec3.create();
  const facing = quat.create();

  return {
    onUpdate(dt) {
      vec3.set(goal, Math.cos(time.now) * 4, 1, Math.sin(time.now) * 4);
      // Close a share of the gap that suits the frame's step, as math.damp does for one number.
      vec3.lerp(position, position, goal, 1 - Math.exp(-3 * dt));
      quat.lookAt(facing, position, goal);
      drone.setPosition(position[0], position[1], position[2]);
      drone.setRotation(facing[0], facing[1], facing[2], facing[3]);
    },
  };
});
```

The [vector and quaternion math demo](https://github.com/null3d-engine/null3d/tree/main/examples/math) moves 300 drones with the same helpers, as the rows of one instance batch. There, each drone's place comes from `time.now` alone, so a held frame shows what the live demo shows at that time. Each drone follows a lamp's path at a lag of its own, on a turning ring of its own. Its places a moment before and after give its heading, its lean and its bank, and `quat.fromEuler` turns it by those angles.

## Conventions

- Units are meters and radians. Convert degrees with `math.degToRad`.
- Coordinates are right-handed, with +Y up, as in glTF.
- A quaternion is (x, y, z, w), in the order that `setRotation` and instance batches use.
- A matrix stores its 16 numbers column by column, as WebGPU does. Elements 12, 13 and 14 hold the translation.
- `quat.lookAt` turns an object's +Z axis toward a point, as a mesh's `lookAt` does. Cameras and lights look down their -Z axis, so swap the eye and the target for them.
- `quat.fromEuler` takes radians and an axis order: `'XYZ'`, `'YXZ'`, `'ZXY'`, `'ZYX'`, `'YZX'` or `'XZY'`. The default, `'XYZ'`, turns about the object's own X axis, then its Y axis, then its Z axis. gl-matrix's `fromEuler` takes degrees.

## Colors

The color helpers give linear RGB, the color space that the engine lights in. The color options of materials, lights and the background take hex colors, which are sRGB, and convert them for you. They take three linear components as they are, so the helpers' results go straight into them. The colors of an instance batch are linear too, so convert sRGB colors with the helpers first. They are in [color.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/math/color.ts):

```ts
// In the setup: a color for each box.
const boxes = scene.createInstances(geometry.box(), 100, {
  material: materials.standard(),
  colors: true, // a linear RGBA color per row, white to start
});
const rgb = vec3.create();
const colors = boxes.colors as Float32Array;
for (let i = 0; i < boxes.count; i++) {
  color.fromHsl(rgb, i / boxes.count, 0.7, 0.5); // a new hue for each box
  colors.set(rgb, i * 4);
}
boxes.markDirty();
color.fromHex(rgb, '#ff8800'); // the linear RGB of an sRGB hex color
```

Each row's color multiplies its material's base color and opacity, as [Instances and batching](../concepts/instances.md#per-row-colors) explains. `color.fromHsl` and `color.fromHex` write three numbers, so a row keeps its alpha. The call `color.fromHex` throws [E1204](../errors/E1204.md) for a string or number that is no hex color. The [sprites and lines demo](https://github.com/null3d-engine/null3d/tree/main/examples/sprites-lines) turns hex colors to linear RGB with `color.fromHex` for its neon helix and its sparks.

## Random numbers

`math.random()` gives a number from 0 up to but not including 1, as `Math.random` does. Each thread has one generator, in [random.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/math/random.ts); the sketch's seeding is in [random.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/random.ts):

- It starts from an unpredictable seed, so a live sketch draws new numbers on every run.
- `math.seed(n)` starts it again from the seed `n`, and the same numbers follow on every run.
- Hold mode seeds it before the sketch loads, and makes `Math.random` draw from it too. A held frame is then the same on every run. See [Testing your sketch](../guides/testing.md).
- `math.randFloat`, `math.randInt` and `math.randFloatSpread` draw their numbers from it.

The [hold mode demo](https://github.com/null3d-engine/null3d/tree/main/examples/hold-mode) calls `math.seed(2)` and draws the same stone texture on every run.

## The maths entry, for a deterministic simulation

A simulation that a server replays must give the same bits on every JavaScript engine, and may not use page APIs. It imports its helpers from the maths entry, never from `@null3d/engine`:

- `@null3d/engine/math/vec3`, `/quat`, `/mat4` and `/math` hold every helper of the namespace of that name that uses exact arithmetic alone. Each is the main entry's own function.
- `@null3d/engine/math` holds `createMath` and the array types, exported through [index.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/math/index.ts) and built in [create-math.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/math/create-math.ts).

The example uses the `dmath` entry of the outside package `@clockwork2/engine`.

```ts
import { createMath } from '@null3d/engine/math';
import * as quat from '@null3d/engine/math/quat';
import { acos, cos, exp, sin } from '@clockwork2/engine/dmath'; // an exact math library

const exact = createMath({ sin, cos, acos, exp }); // once, at load
const turn = exact.quat.setAxisAngle(quat.create(), [0, 1, 0], 0.5);
```

The entry leaves out the helpers that need a sine, a cosine, an arc cosine or an exponential, which `Math` computes differently on different engines. They are `quat.setAxisAngle`, `fromEuler`, `rotateX`, `rotateY`, `rotateZ` and `slerp`, `vec3.angle` and `math.damp`. The call `createMath({ sin, cos, acos, exp })` builds those eight on the functions that you pass, with the main entry's arithmetic. It throws [E1213](../errors/E1213.md) when one of the four is not a function.

It also leaves out the random helpers, which start from `Math.random`, and `color`. [Using null3D with a deterministic simulation](../guides/deterministic-simulation.md) lists each sub-path's helpers, and says what else stays out of a simulation. The [deterministic simulation demo](https://github.com/null3d-engine/null3d/tree/main/examples/replay) imports from this entry and steps its orb hunt by ticks; its simulation is in [sim.ts](https://github.com/null3d-engine/null3d/blob/main/examples/replay/sim.ts).

## Related pages

- [A deterministic simulation](../guides/deterministic-simulation.md): the maths entry that repeats a run.
- [Instances and batching](../concepts/instances.md#per-row-colors): per-row colors from the maths helpers.
- [Testing your sketch](../guides/testing.md): a seeded run in a test.
- [Time API](time.md): the clock and the frame's time.

## API reference

[The API reference](reference/math.md) lists every export of this page with its type and description. The engine's doc comments make it.
