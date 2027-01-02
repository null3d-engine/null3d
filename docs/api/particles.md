---
id: api/particles
title: "Particles (@null3d/particles)"
summary: "createParticles: emitters, bursts and sub-emitters; closed-form GPU motion; soft particles; flipbooks made in code. createLeaves: leaves that settle, float and blow away. createHeatShimmer: air that wobbles over hot ground, roofs and fire."
---

# Particles (@null3d/particles)

The `@null3d/particles` package makes particle systems: sparks, fire, smoke, dust, rain, falling leaves, fireflies and magic. A system is an emitter and a buffer of particles. [Leaves that settle](#leaves-that-settle) are a kind of their own, and [heat shimmer](#heat-shimmer) bends the picture behind hot air. The emitter decides where and when particles are born. The GPU moves each particle, turns it and changes its color and size over its life.

<details>
<summary>Technical details: Particles at a glance</summary>

```mermaid
flowchart LR
    update["system.update()<br/>in onLateUpdate"] --> births["Records of the particles<br/>born in the frame"]
    births --> buffer["The particle buffer<br/>in engine memory"]
    buffer --> gpu["The vertex shader works out<br/>each particle at its age"]
    gpu --> screen["Quads in the<br/>transparent pass"]
```

</details>

The GPU works out each particle in closed form, from its birth and its age. The engine's core writes each particle's record once, when the particle is born. The sketch starts the frame and reads settings, but runs no loop over the births. No pass simulates the particles.

So a system of a million particles costs the CPU one call in a frame, and it draws the same on WebGPU and WebGL2. A held frame at a given time is the same whatever frames came before it.

![A campfire in an autumn glade at dusk, with flames, embers, fireflies and fallen leaves.](../images/api/particles/campfire.webp)

Four particle systems and leaves that settle, in one sketch.

The package's source is [`packages/particles`](https://github.com/null3d-engine/null3d/tree/main/packages/particles), and the demo's effects are in [sketch.ts](https://github.com/null3d-engine/null3d/blob/main/examples/particles/sketch.ts).

```sh
bun add @null3d/particles
```

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';
import { createParticles, particleTextures } from '@null3d/particles';

export default defineSketch(async (ctx) => {
  const { scene, textures } = ctx;
  scene.setActiveCamera(scene.createPerspectiveCamera({ position: [0, 2, 6], target: [0, 1, 0] }));
  const sparks = await createParticles(ctx, {
    ...particleTextures.spark(textures),
    position: [0, 0.5, 0],
    rate: 200,
    lifetime: [0.6, 1],
    shape: { type: 'sphere', radius: 0.05 },
    speed: [2, 4],
    gravity: [0, -9.8, 0],
    facing: 'velocity',
    stretch: 0.04,
    size: [0.03, 0.05],
    colors: ['#ffb060', '#ffd090'],
    intensity: 4,
    colorOverLife: ['#ffffff', '#ff7030'],
    alphaOverLife: [1, 0],
  });
  return {
    onLateUpdate() {
      sparks.update();
    },
  };
});
```

- Pass the whole sketch context, `ctx`, as the first argument. The system reads its scene, and the frame's step from its clock.
- Call `update()` once per frame in `onLateUpdate`. There, objects' world places are the frame's, so an emitter that follows a moving object starts its particles where the object is now.
- `update(dt)` steps by `dt` seconds in place of the frame's step.
- `update` allocates nothing, once the table of a system with sub-emitters has grown.

## Emitters

An emitter gives birth to particles at a steady `rate` per second, in `bursts`, or both. Births fall at even times through each frame, so a stream looks the same at 30 and 120 frames per second. The add-on's [system.ts](https://github.com/null3d-engine/null3d/blob/main/packages/particles/src/system.ts) makes the emitter and its buffer.

| Option | What it does | Default |
| --- | --- | --- |
| `rate` | Particles born per second. Change `system.rate` at any time. | 0 |
| `bursts` | `{ time, count, interval?, cycles? }`: `count` particles at `time` seconds, then every `interval` seconds. | none |
| `lifetime` | Seconds that each particle lives, a number or `[min, max]`. | 1 |
| `shape` | Where particles are born: `point`, `sphere`, `cone`, `box` or `disc`. | `point` |
| `speed` | The start speed in meters per second, a number or `[min, max]`. | 1 |
| `direction`, `spread` | The way particles set off from a point, box or disc, and a random angle around it. | up, 0 |
| `velocity` | A velocity that every particle adds at birth. | none |
| `duration`, `loop` | Seconds of emission, and whether to start again after them. | no end, true |
| `prewarm` | Starts as if the system had run for its longest lifetime. | false |
| `capacity` | The most particles alive at once. The default fits the rate and bursts. | |
| `seed` | The seed of the random numbers. | 1 |

A `sphere` sends particles outward from its center. A `cone` sends them up within its `angle`, as a fountain or a flame does. Call `system.burst(count)` to add a burst at any time. Set `system.emitting = false` to stop the emitter, and live particles live out their lives.

### Where particles live

By default, particles live in the space of the system's object. Moving the object, or its `parent`, moves every particle with it, as the flame of a torch that a character carries does.

With `follow: object`, the system emits from that object's place and turn, and particles stay in the world where they were born. A moving emitter then leaves a trail, as smoke from a torch or a jet's exhaust does. Births between two frames fall between the object's two places, so fast trails stay smooth.

### Sub-emitters

A sub-emitter is another system that bursts where a particle of this system dies or first meets the ground. A firework's rocket bursts into sparks, and a raindrop splashes.

```ts
const sparkle = await createParticles(ctx, { lifetime: 1.2, speed: [3, 5], shape: { type: 'sphere', radius: 0.1 } });
const rockets = await createParticles(ctx, {
  rate: 0.8,
  lifetime: 1.4,
  speed: 14,
  gravity: [0, -9.8, 0],
  subEmitters: [{ system: sparkle, on: 'death', count: 120, inheritVelocity: 0.3 }],
});
```

Update the sub-emitter's system after its parent's in each frame, so its bursts start in the same frame.

## Motion

The GPU moves each particle in closed form. Every vector is in the space of the system's object. The engine's [particles.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/particles.ts) holds the motion, and [particle.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/particle.wgsl) works it out on the GPU.

| Option | What it does | Default |
| --- | --- | --- |
| `gravity` | An acceleration, in meters per second squared. | None |
| `drag`, `wind` | How fast, per second, particles take on the wind's velocity. Smoke and leaves drift with it. `wind` is one velocity for the whole system; `windField` gives the fluid wind instead. | 0, still air |
| `turbulence` | How far simplex noise moves each particle from its path, in meters. `turbulenceScale` sets the swirls' size, and `turbulenceSpeed` how fast they change. | 0 |
| `groundHeight`, `groundMode` | A ground plane where particles `bounce` (up to twice, with `restitution` and `friction`), `stick` or `kill`. | None, `bounce` |

### Wind

A system can read the [wind add-on](wind.md)'s field, so dust, motes, smoke and rain move with the same gusts as the plants around them. Give the field as `windField`, and call the wind's `update()` before the system's `update()` in each frame.

```ts
import { createWind } from '@null3d/wind';

const camera = scene.createPerspectiveCamera({ position: [0, 2, 6], target: [0, 1, 0] });
scene.setActiveCamera(camera);
const wind = createWind(ctx, { camera });
const smoke = await createParticles(ctx, {
  ...particleTextures.smoke(textures),
  rate: 30,
  lifetime: 4,
  drag: 0.6,
  windField: wind.field,
});

return {
  onLateUpdate() {
    wind.update();
    smoke.update();
  },
};
```

The particle shader samples the field once for each particle at the place where the particle passes. That air replaces `wind`, so the system's fixed wind stands aside while a field is given. A particle takes the air's own displacement over its age, which costs one texture read in the vertex shader. It cannot ride a gust along its path, because it keeps no speed of its own. A system without a field costs no texture read. To drive a particle buffer yourself, see [The wind field](../concepts/particle-buffer.md#the-wind-field).

A page that drives a particle buffer itself calls `buffer.setWind(field, time.now)` after `wind.update()`, and `buffer.setWind(undefined, time.now)` to remove the field. Give the sketch time, which the field's gust and swirl read.

<details>
<summary>Technical details: why the field is given in every frame</summary>

The field's box follows the camera, and its newest state changes in every frame. So the add-on gives the field to the core in every frame.

</details>

## Look

| Option | What it does | Default |
| --- | --- | --- |
| `size`, `sizeOverLife` | The start size in meters, `[min, max]`, and a curve that scales it over life. | 0.1, 1 |
| `colors` | The color at birth, or two colors that each particle mixes at random. Colors take a hex string or number in sRGB, or three linear components. | White |
| `colorOverLife`, `alphaOverLife` | A tint over life that multiplies the birth color, and the alpha over life. | White throughout, 1 throughout |
| `intensity`, `opacity` | Factors on the color and the alpha. An intensity above 1 makes light that blooms, as fire and sparks need. The particles demo draws its campfire without bloom: the fire's glow comes from its light and the additive particles alone. With `lit`, the intensity is the light that the particles give off, and its default is 0. | 1, 1 |
| `lit` | Lights the particles with the scene ([Lit particles](#lit-particles)). Set it when you create the system. | false |
| `roundness`, `scattering` | With `lit`, how round a particle looks and how much light it sends on forward. | 0.7, 0.3 |
| `joined`, `joinGap` | Joins the particles into a strip ([Trails](#trails)), and the longest pause in seconds that it bridges. | false, 0.25 |
| `lights` | Point lights that ride on the particles ([Sparks that give light](#sparks-that-give-light)): `count`, `intensity` and `range`. | none |
| `maxScreenSize` | The most of the view's height that one particle covers, from 0 to 1. A larger one draws smaller. 0 sets no limit. | 0 |
| `rotation`, `spin` | The start turn in radians and the spin in radians per second, each `[min, max]`. | None, none |
| `facing` | `camera`, `velocity` (stretched by `stretch`, for sparks and rain), `ground` (flat, for ripples) or `tumble` (for leaves). | `camera` |
| `blending` | `additive` for fire, sparks and glows, or `normal` for smoke and leaves. | `additive` |
| `map`, `flipbook` | A texture, or a grid of frames that each particle plays through. | No map, no flipbook |
| `softness` | Fades particles where they near the surfaces behind them, over this distance in meters. | 0 |
| `nearFade` | Fades particles within this distance of a perspective camera, so none fills the view. | 0 |

Curves over life give values at even steps from birth to death, and the GPU blends between steps. Each curve keeps up to 16 steps.

Without a map, each particle is a soft round dot. `particleTextures` makes textures in code, so a page downloads no image for them. The add-on's [textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/particles/src/textures.ts) makes them. Each function takes the sketch's `textures`, and returns a map with its flipbook to spread into the options.

| Texture | Use |
| --- | --- |
| `particleTextures.glow` | Fireflies, embers and magic: a soft glow with a bright core. |
| `particleTextures.spark` | Sparks and tracers, with the `velocity` facing. |
| `particleTextures.smoke` | Smoke, dust and steam: sixteen frames of a puff that billows and thins. |
| `particleTextures.flame` | Fires and torches: sixteen frames of a flame tongue. |
| `particleTextures.rain` | Rain, with the `velocity` facing. |
| `particleTextures.leaves` | Falling leaves and petals: four leaf shapes, one per particle. |

### Soft particles

A particle that crosses the ground or a wall shows a hard line where it cuts into it. With `softness`, the particle fades out as it nears the surface behind it. The engine's [particle_depth.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/particle_depth.wgsl) holds that fade.

The camera's view then copies its opaque depth once per frame, after its opaque objects, and the copy costs one full-screen pass. Frames without a soft system copy nothing. Views other than the camera's draw particles without the fade. The Low preset turns the `softParticles` quality setting off, so phones keep one render pass and draw particles with hard edges.

### Lit particles

Smoke, mist, spray and dust take their look from the light around them. With `lit: true`, a system's particles are bright in the sun, dark in shade and colored by the lamps near them:

```ts
const mist = await createParticles(ctx, {
  lit: true,
  blending: 'normal',
  rate: 20,
  lifetime: [4, 6],
  size: [1, 2],
  colors: '#dfe6ea',
  opacity: 0.4,
  roundness: 0.4,
  scattering: 0.6,
  softness: 0.5,
});
```

The colors then say how much light a particle scatters, as a material's color does. Keep them below white. These lights reach a lit particle:

- the main directional light, with its shadows, the shade of the clouds and the far hills' shadow where the scene sets a height map
- the other directional lights, the ambient and hemisphere lights, and the environment
- the light probe grid, so mist under a roof stays dark
- the strongest point and spot lights that reach the system, up to eight

`roundness` gives each particle a lit side and a dark side. Give smoke a high value and thin haze a low one. `scattering` sends light on in its own direction, so mist glows in front of the sun or a lamp. A flame that lights its own smoke needs two systems: an unlit one for the flame, and a lit one for the smoke. A particle that glows and also takes light has an `intensity` above 0.

Limits of the light on particles:

- Lamps shine through walls onto particles. A particle reads the shadows of the main directional light alone. Give an indoor lamp a `range` that ends at its room's walls.
- Rectangle and tube lights do not light particles, and neither does the picture that a spot light projects.
- Each system picks its eight lamps for the whole of it. Split a system that spans many lamps into smaller ones.
- A shadow's edge across one particle is as soft as the particle is wide.

<details>
<summary>Technical details: where the light is worked out</summary>

The vertex shader works out the light at each corner of a particle's quad, and the GPU blends it across the quad. A pixel of a lit particle therefore costs what a pixel of a plain one costs. Each corner takes one read of the shadow map, the clouds' shade through the surfaces' cubic blend, and the far hills' trace past the last cascade. The probe grid takes four reads for each of two directions.

The engine's core weighs the lamps of each view for each system. A lamp counts by its light at the nearest edge of the system's bounding sphere, and by its size on the screen. When more than eight reach the system, a lamp that enters or leaves the list fades over a few frames. The first lit system downloads the shaders. The library module is [particle_light.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/particle_light.wgsl).

</details>

### Trails

With `joined: true`, a system's particles join into one strip, in the order of their births. Give the system an object to `follow`, and the strip is a smooth trail behind it: the light trail of a car, the vapor of a jet or the streak of a blade.

```ts
const trail = await createParticles(ctx, {
  joined: true,
  follow: car,
  rate: 30,
  speed: 0,
  lifetime: 1.2,
  size: [0.2, 0.2],
  sizeOverLife: [1, 0.3],
  colors: '#ff3a12',
  intensity: 4,
  alphaOverLife: [1, 0],
});
```

The size is the strip's width. The colors and the curves over life run along the strip, so it narrows and fades toward its old end. Wind, drag and turbulence move the strip as they move particles. The strip reaches the followed object in each frame, also between two births, and stays where the emitter stopped when the system pauses or its `duration` ends, and `lit: true` lights it.

- More births make a rounder curve. Give a car on a straight road 10 a second, and a blade 60.
- A pause of the emitter longer than `joinGap`, 0.25 seconds by default, leaves a gap. Set `emitting` to false before you move the object to another place, and back to true after the gap has passed.
- A strip faces the camera, or lies flat on the ground with `facing: 'ground'`, as a skid mark does.
- A strip takes no `map`, `flipbook` or spin. `createParticles` throws E1217 for a `map`.
- One system is one strip. A second car needs a second system.

### Sparks that give light

Give a system `lights`, and point lights ride on its particles, so sparks and embers light what is near them:

```ts
const sparks = await createParticles(ctx, {
  capacity: 64,
  bursts: [{ time: 0, count: 64, interval: 3 }],
  speed: [2, 5],
  lifetime: [0.6, 1],
  gravity: [0, -9.8, 0],
  colors: '#ffb060',
  intensity: 5,
  colorOverLife: ['#ffffff', '#ff5a20'],
  alphaOverLife: [1, 0],
  lights: { count: 4, intensity: 2, range: 4 },
});
```

Each light follows one particle, also through a wind field, takes its color and fades with its alpha and the system's `opacity`. A light stays with its particle to the end, so no light jumps. The lights are shared out over the system's `capacity`: while half of the capacity lives, half of the lights shine. Keep the capacity close to the number of particles that live at once. A system has up to 16 lights, and a higher `count` gives 16. `destroy()` removes them with the system. Each one costs what any point light costs, so 2 to 6 are enough for a burst. They cast no shadows.

## Drawing

A system is one scene object, with one draw of all its particles. The particles blend and write no depth. The system sorts among the other blended objects by its bounds.

Its own particles draw in the order they were born, so `additive` blending, which needs no order, suits most effects. With `normal` blending, keep particles soft and faint, as smoke is.

The system keeps its object's culling sphere around its live particles, from where they were born and how far they can move. Particles do not cast shadows. Lights reach them only in a [lit system](#lit-particles). Fog fades them as it fades other surfaces. Additive particles fade out in fog, and others take on its color.

A system draws its quads from its own records, not from a mesh, so it has no levels of detail.

`system.set(values)` changes the motion and the look at any time. `system.destroy()` removes the system and its particles.

## Leaves that settle

A particle of `createParticles` follows from its birth alone, so it cannot remember where it landed. `createLeaves` makes the other kind: leaves that keep their place. They fall from the crowns, slide until the ground holds them, and gather in hollows and against stones. On water they drift with the current and go over a waterfall. A gust lifts them again.

```ts
// sketch.ts: leaves from two trees, on ground that a function describes.
import { defineSketch } from '@null3d/engine';
import { createLeaves } from '@null3d/particles';
import { createWind } from '@null3d/wind';

const height = (x: number, z: number) => 0.2 * Math.sin(x * 0.5) * Math.cos(z * 0.5);

export default defineSketch(async (ctx) => {
  const camera = ctx.scene.createPerspectiveCamera({ position: [0, 2, 8], target: [0, 0, 0] });
  ctx.scene.setActiveCamera(camera);
  ctx.scene.createDirectionalLight({ direction: [-0.4, -1, -0.3], intensity: 3, castShadows: true });
  const wind = createWind(ctx, { camera, air: { speed: 2 } });
  const leaves = await createLeaves(ctx, {
    from: [
      { at: [-3, 5, 0], radius: 2.5 },
      { at: [4, 6, -2], radius: 3, colors: ['#c8451f', '#d9912a'] },
    ],
    ground: { size: 40, height },
    wind: wind.field,
    stones: [{ at: [1, 0.4, 1], radius: 0.5 }],
    count: 2000,
  });
  return {
    onLateUpdate() {
      wind.update();
      leaves.update();
    },
  };
});
```

The leaves take the scene's lights, shadows and light probes, and cast shadows. They look the same on WebGPU and WebGL2. The same `seed` gives the same leaves at the same time, at every frame rate.

| Option | What it sets | Default |
| --- | --- | --- |
| `from` | The crowns: the middle `at`, the `radius` in meters, and `colors` of a crown's own. A wide crown sheds more leaves. | None: give `from`, `laid` or both |
| `laid` | Leaves that you lay yourself ([Leaves that you lay](#leaves-that-you-lay)). They need `camera`. | None |
| `ground` | The ground: its `size` in meters, which leaves that fall need, its `center`, and `height(x, z)`, which returns `NaN` where there is none. `terrain.ground()` is one. `samples` sets how fine the leaves' own map of it is. | `samples`: one about every 30 cm |
| `water` | The water, or a list of waters, that `createWater` returns. | None |
| `wind` | The wind add-on's `field`. Without one the air stands still. | None |
| `stones` | Stones and trunks as upright cylinders: the middle of the top `at`, and the `radius`. Give a stone's `height(x, z)`, the height of its surface or `NaN` beside it, and leaves lie on its top as well. | None |
| `count` | The leaves of the crowns. They and the `laid` ones are 16,384 at most. | 3,000 |
| `moving` | The most leaves that move at once, up to 2,048. | 512 |
| `rate` | The leaves that fall each second. More fall while the wind or the water has carried many away, so the ground stays covered. | 6 |
| `size`, `shade` | The length of a leaf in meters, and the shade of its color, each `[min, max]`. | [0.035, 0.09], [0.55, 0.95] |
| `colors` | The colors. Each leaf takes one of them. | Red, orange and brown |
| `dry` | The share of the leaves that are dry. They are brown, whatever `colors` says, and curl the most. | A third |
| `fall` | How fast a leaf sinks through still air, in meters a second. | 0.9 |
| `rise` | How high a leaf lies over `height`, in meters. Raise it where grass or moss covers the ground. | 0.002 |
| `shape` | `maple`, `oak`, `chestnut`, `oval`, or `willow`, which is narrow as an olive's leaf is. Or an outline of your own ([Leaves that you lay](#leaves-that-you-lay)). | `maple` |
| `under` | The color of the undersides, such as the silver of an olive's leaf. | A paler, duller shade of each leaf's color |
| `veins` | How strongly the ribs and side veins of the leaves show, from 0 for plain blades to 1. | 1 |
| `detail` | How far away the shape keeps its triangles, as a factor. 0.5 halves the distances at which it gets simpler. | 1 |
| `mesh`, `material` | A mesh of your own, one unit long and flat across x and z, as high as the driest leaf curls, and a material of your own that draws both sides. | The shape, and a plain leaf |
| `castShadows`, `layers`, `seed` | Whether the leaves cast shadows, their layers, and the start of their random numbers. | true, layer 0, 1 |

- Call `wind.update()` before `leaves.update()`, once in each frame.
- The promise resolves when the leaves lie as the wind would leave them. A worker prepares them, so call `createLeaves` early in the setup and wait for it last.
- When no leaf is free to fall, one that lies under others shrinks into the ground, and after those the oldest one. The choice never reads the camera.
- The leaves heap up in hollows, at the foot of stones and along the water's edge, and lie over each other there, up to seven deep. A leaf that finds no room goes on beside the heap, or shrinks into it. On the water they collect behind stones and in pools that the current does not reach.
- The veins need no picture: the leaf's shader draws them from the shape's texture coordinates. They are pale on the lit side and dark where the light shines through, and fade out where they get thinner than a pixel. With a `mesh` of your own, give `veins` only when its coordinates run as the shape's do: u across the leaf, with the rib at 0.5, and v from 0 at the tip toward the stem.
- Light shines through each leaf in the leaf's own color. To load the shaders for it before the first frame, list `'translucency'` in `createEngine`'s `preload` option. See [Light through thin surfaces](material-layers.md#light-through-thin-surfaces).
- Leaves stay down in the ordinary wind, long gusts included, and only a few of them stir. `wind.gust` and a wind that grows stronger later lift more: a gust of strength 14 lifts about one leaf in ten near it. When a stronger wind stays, the leaves that settle in it hold against it. The leaves do not feel `wind.push`.
- A leaf slides down a slope that is steeper than about 40 degrees, and comes to rest at its foot or in a crease.
- Call `createLeaves` again for leaves of another kind. Each set has its own `count` and `moving`.
- The leaves gather by a map of the ground. A step or a gap that is narrower than the map's samples does not hold them.
- `leaves.batches` gives the instance batches, and `leaves.destroy()` removes them.

### Leaves that you lay

Give `laid` to put leaves in places of your choice, such as between roots, along a wall or on steps. They lie there from the first frame, with no fall before it. They work with and without `from`:

```ts
const olive = await createLeaves(ctx, {
  shape: 'willow',
  under: '#b4b8a4',
  colors: ['#6f7a4c', '#8a7a48'],
  ground: { height },
  wind: wind.field,
  camera,
  laid: [
    { at: [2, 0.1, 3], loose: 1 },
    { at: [2.4, 0.6, 3.1], normal: [0.2, 1, 0], size: 0.05, color: '#a9743a', loose: 0 },
  ],
});
```

- `at` is the point under the leaf. The leaf keeps that height, whatever `ground.height` says there, so it can lie on a step or a wall. It leans with `normal`. Leaves that touch lie over each other.
- `loose` goes from 0 to 1. At 0 no wind lifts the leaf, and it only trembles. At 1 a gust carries it away, and it then moves as a fallen leaf does.
- `ground.height` tells where a leaf that a gust carried off comes down. A leaf that leaves the map around its place, 4 m past the last leaf there, is lost.
- The leaves can lie anywhere in a wide scene. Those within 8 m of each other form one place, and only places that the `camera` can see leaves at take part in the frame. When the camera comes back to a place, its leaves lie as you laid them.
- The wind lifts leaves in the 32 places nearest to the camera. Each of those has its own map of the ground. On open ground full of leaves they reach about 30 m from the camera. Farther out, leaves lie and tremble. After a jump of the camera to another spot, every leaf there shows at once, and its places can lose leaves to a gust once their maps are ready, one after another. That takes a few seconds at 60 frames a second.
- For a camera under a parent, such as one on a car, call `leaves.update()` in `onLateUpdate`. The engine knows such a camera's place in the world from the first frame on, so the setup fills the maps about the world's origin, and those near the camera follow in the first seconds.
- The leaves call `ground.height` while the sketch runs, for these maps: about 500 times in a frame, and not at all once the maps near the camera are ready. So keep it quick.
- A place shows up to 150, 350, 1,000 and 16,384 of its leaves from Low to Ultra, spread evenly over the place.

A shape of your own is an outline: the points of one side of the blade, each as its distance from the middle rib and its place along the rib, from the tip to the stem.

```ts
const birch = { side: [[0, 6], [0.8, 3], [1.9, 1.2], [1.6, 0.2], [0, 0]] } as const;
```

The first and the last point lie on the rib. One place on the rib has to see every point past no other part of the outline. `ribs` names up to two points that a side rib runs to, and `joint` the place on the rib where the ribs meet. The add-on makes the bend of the blade, the shapes for far away and the veins from it.

### What the leaves cost

A leaf at rest costs almost no processor time and no upload, only its triangles. It trembles in the vertex shader. A place of laid leaves that is out of the draw distance costs one distance test and draws nothing. The memory does not grow with the size of the scene: the maps of the ground take at most 7 MB, and each leaf less than half a kilobyte. A leaf in motion costs both, so `moving` sets the price of a frame. Each preset draws the leaves out to a distance of its own: 30, 45, 70 and 100 m from Low to Ultra. Leaves in motion cast shadows out to 4, 5, 7 and 10 m. Leaves at rest cast them out to 2, 2.5, 3 and 4 m: such a shadow lies close under its leaf, so from farther away it is thinner than a texel of the shadow map.

A maple leaf of six centimeters has 105 triangles from close by, 17 from about two and a half meters away, 6 from about five, and 2 from about fourteen. The other shapes have 39 to 97 from close by. The shadow maps and the leaves in motion start at 17. `detail` moves these distances, and `castShadows: false` takes the leaves out of the shadow maps. A planar reflection draws the leaves once more. Give `layers` a layer that the reflection leaves out, and give that layer to the camera and the light as well. Leaves of a `mesh` of your own keep the levels that you give it.

## Heat shimmer

Hot air bends light, so what lies behind it wobbles. `createHeatShimmer` draws that over sunny paving, roofs, sand and fire. You place boxes of hot air in the world. Each pixel follows its line of sight, and bends more the more hot air it crosses. A far road therefore shimmers, and the ground at your feet stays still.

```ts
// sketch.ts: a hot road that starts to shimmer 20 m away.
import { defineSketch } from '@null3d/engine';
import { createHeatShimmer } from '@null3d/particles';

export default defineSketch((ctx) => {
  const { scene, geometry, materials } = ctx;
  const camera = scene.createPerspectiveCamera({ position: [0, 1.7, 0], target: [0, 1.5, -20] });
  scene.setActiveCamera(camera);
  scene.createMesh({
    mesh: geometry.box({ width: 200, height: 0.1, depth: 200 }),
    material: materials.unlit({ color: '#8a8378' }),
  });
  const shimmer = createHeatShimmer(ctx, camera, {
    air: [{ position: [0, 0, -60], size: [80, 2, 100] }],
    start: 20,
  });
  const sun = 0.8; // The sun's strength, from your own time of day.
  return {
    onLateUpdate() {
      shimmer.update(sun);
    },
  };
});
```

| Option | What it sets | Default |
| --- | --- | --- |
| `air` | One to three boxes of hot air. `position` is the middle of the box's floor, where the air is hottest. `size` is its width, height and depth in meters. The air cools to nothing at the top. | None: give one or more |
| `air[].size` | The bend grows with the share of the box that a line of sight crosses. So a small fire bends the picture as much as a wide road. Past 200 m, a wider box counts as 200 m wide. | None: give one |
| `air[].strength` | How strongly this box bends the picture, next to the others. | 1 |
| `start` | The distance from the camera, in meters, under which no air bends the picture. | 0 |
| `ripple` | The length of a ripple in meters, for hot air near the camera. | 0.1 |

- Call `shimmer.update(strength)` once in each frame, after the camera moves. Without a call the air keeps the camera's last place. For a camera under a parent, such as one on a car, call it in `onLateUpdate`, after the car moves in `onUpdate`. In `onUpdate` the air follows such a camera one frame behind, and in the first frame it takes the world's origin. Every parent of the camera has a scale of 1, because the boxes are in meters. The strength scales every box: 1 is a hot day. Lower it as the sun sinks or a cloud passes.
- Give paving one wide, low box, 1 to 3 m high. Give a roof a box that starts at its ridge or its flat top. Give a fire a narrow box, about twice as high as its flames, and a strength of 2 to 4. A strength of 4 with a ripple of 0.4 m makes visible waves over a sunlit square.
- A camera that walks through the hot air needs a `start` of about 20, so nothing close by moves.
- What stands in front of the hot air keeps its place and its edge, if it writes depth. The tip of a thing one pixel wide can still bend. Particles, sprites and glass with `depthWrite: false` bend with the picture behind them. A see-through thing that writes depth hides the shimmer behind it. The bend also fades out at the picture's edge.
- The ripples follow the sketch's time, so a paused sketch holds them. They belong to directions in the world, so they do not stick to the screen when the camera turns.
- Mirrors and reflection probes show no shimmer. A [second view](../guides/multiple-views.md) on the canvas is part of the picture that the effect bends, so it can wobble with the main camera's air.
- The boxes stand level, with their sides along x and z. They stay as they were made: a later change of the lists that you passed changes nothing.
- `shimmer.destroy()` removes it.

The shimmer is one of at most 8 [custom effects](post.md#custom-effects) that a frame can run. It draws one full-screen pass, so its cost follows the size of the picture, whatever stands in the scene. A pixel that the air bends costs more than one that it leaves alone. A lower strength saves nothing until it reaches 0, where the effect leaves the frame and costs nothing. So give a slow device a strength of 0, not a low one. Like every custom effect it needs HDR color, and it stays off on a device without it. It works with MSAA, FXAA and temporal anti-aliasing. The [heat shimmer demo](https://github.com/null3d-engine/null3d/tree/main/examples/heat-shimmer) shows it over a sunlit square, with a key that turns it off and on and a choice of hot or gentle air. Its hot air starts at the red posts, so the far paving, wall and roofs wave while the posts and the near paving stay straight. The [Island showcase](https://github.com/null3d-engine/null3d/blob/main/examples/showcase/island/shimmer.ts) lowers the strength with the sun, and leaves the shimmer out at the Low preset. The shader is in [heat.wgsl](https://github.com/null3d-engine/null3d/blob/main/packages/particles/src/heat.wgsl).

## Limits and errors

`createParticles` throws [E1108](../errors/E1108.md) for a capacity or a system that the scene cannot take. The [particle buffer's limits](../concepts/particle-buffer.md#limits) give the capacity range and the systems a scene holds, sub-emitter systems included. It throws [E1406](../errors/E1406.md) when the particle code does not download.

`createLeaves` throws the add-on's own error 2700 for an option that it cannot use, and 2701 for an `update` after `destroy`. A leaf stays where it lies when the ground, the water or a stone moves. `createHeatShimmer` throws the same two.

## Speed

Each live particle costs the GPU one quad, whose vertex shader works out its state. The core's [particles.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/particles.ts) writes 32 bytes per birth, and the engine uploads only the records born in the frame.

A system with a large capacity costs vertex work for every record, live or not, so size `capacity` for the particles you need.

A system that runs for hours adds no long frame.

<details>
<summary>Technical details: birth times and the sub-emitter table</summary>

The GPU keeps birth times as 32-bit floats. So every 1,024 seconds, a system moves the time that its birth times count from. It rewrites the records' birth times 16,384 at a time, one share per frame. A system with sub-emitters keeps a table of the events to come, 80 bytes per event. It starts small and doubles while the system warms up, up to one event per sub-emitter for each particle.

</details>

## Related pages

- [The particle buffer](../concepts/particle-buffer.md): the engine table that holds a system's particles, for emitters that you write yourself.
- [Sprites](sprites.md): quads that the sketch moves itself, one per row.
- [Points](points.md): squares of one size.
- [Materials](materials.md): blending and depth writes.
- [The three.js mapping](../porting/threejs-mapping.md): particles beside three.js's ways of making them.
- [Emitters, flipbooks and look](https://github.com/null3d-engine/null3d/tree/main/examples/particles): a campfire glade with flames, embers, smoke, fireflies and leaves that settle.
- [Heat shimmer](https://github.com/null3d-engine/null3d/tree/main/examples/heat-shimmer): hot air bends the view over a sunlit square.
- [Wind field shared with plants](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/creek): the leaves that fall from the trees move in the wind field.

## API reference

[The API reference](reference/particles.md) lists every export of this page with its type and description. The engine's doc comments make it.
