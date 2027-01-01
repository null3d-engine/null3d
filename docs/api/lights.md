---
id: api/lights
title: Lights
summary: "Directional, point, spot, hemisphere, ambient, rectangle and tube lights; shadow options."
---

# Lights

A light is a scene object, like a mesh or a camera. It has a position, a rotation, a parent and layers, and `setVisible` and `destroy` work on it. Each kind of light has a class and a create call of its own. The standard material reflects lights, and the unlit material ignores them.

The light calls are in [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, time }) => {
  const sun = scene.createDirectionalLight({ direction: [-1, -2, -1], color: '#fff4e0', intensity: 3 });
  scene.createAmbientLight({ intensity: 0.4 });
  const lamp = scene.createPointLight({ name: 'lamp', position: [0, 2, 0], range: 8, intensity: 20, dynamic: true });

  return {
    onUpdate() {
      // The sun circles the scene, and the lamp bobs up and down.
      const angle = time.now * 0.2;
      sun.setDirection(Math.cos(angle), -1, Math.sin(angle));
      lamp.setPosition(0, 2 + Math.sin(time.now), 0);
    },
  };
});
```

## Kinds of light

| Call | Class | Light | Its own options |
| --- | --- | --- | --- |
| `createDirectionalLight(options)` | `DirectionalLight` | Parallel light from one direction, like sunlight | `direction`, `castShadows`, `shadow`, `intensityUnit` |
| `createPointLight(options)` | `PointLight` | Light from a point in every direction, out to its range | `range` (required), `decay`, `castShadows`, `shadow`, `intensityUnit` |
| `createSpotLight(options)` | `SpotLight` | Light from a point in a cone, out to its range | `range` (required), `angle`, `penumbra`, `decay`, `direction`, `target`, `map`, `castShadows`, `shadow`, `intensityUnit` |
| `createHemisphereLight(options)` | `HemisphereLight` | Light from the sky above and the ground below | `skyColor`, `groundColor`, `intensityUnit` |
| `createAmbientLight(options)` | `AmbientLight` | The same light on every surface | `intensityUnit` |
| `createRectAreaLight(options)` | `RectAreaLight` | Light from a glowing rectangle, out to its range | `range` (required), `width`, `height`, `direction`, `target`, `image` |
| `createTubeLight(options)` | `TubeLight` | Light from a glowing tube, out to its range | `range` (required), `length`, `radius`, `direction`, `target` |

Every light takes `color` and `intensity`, except the hemisphere light, which takes `skyColor`, `groundColor` and `intensity`. Every light also takes the options of every object: `name`, `position`, `rotation`, `scale`, `parent`, `dynamic` and `layers`. [Objects and transforms](objects.md) describes them.

The light classes are in [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts), the frame's light table in [lights.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/lights.rs), and the shading in [lighting.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/lighting.wgsl).

## Where a light points

Directional, spot and rectangle lights send their light along their -Z axis, the way a camera looks. A tube light runs along its -Z axis.

- The `direction` option and `setDirection` turn that axis to a direction relative to the light's parent.
- `lookAt` turns it toward a point.
- A spot, rectangle or tube light's `target` option does the same when you create the light.
- The default points straight down, (0, -1, 0).
- Parents turn a light with them, as they turn any object.

A directional light's position does not matter: only its direction does. The sky of a hemisphere light lies along its +Y axis, which points straight up until you turn the light. Its position does not matter either.

A light's scale changes neither its range, its cone nor its size.

## Color, intensity and units

Each color is a hex string or a number, which are sRGB, or three linear components from 0 to 1. The default is white. The intensity scales the color, and the default is 1. A hemisphere light's intensity scales both of its colors.

The intensity of a point or spot light is in candela. A directional light's intensity is in lux: the light that reaches a surface facing it. Take a white directional light with an intensity of π, about 3.14, and no ambient light. A rough surface that faces it shows nearly its full color. [Lighting](../concepts/lighting.md#units-and-exposure) covers the units in full.

The `intensityUnit` option names another unit for the intensity and for `setIntensity`:

| Light | `intensityUnit` | What the engine does |
| --- | --- | --- |
| Point | `'lumen'` | Divides by 4π, the whole sphere |
| Spot | `'lumen'` | Divides by π at any cone angle, so a narrower cone keeps its brightness |
| Directional, hemisphere, ambient | `'lux'` | Nothing: these lights take lux already |

A light in lumens with no `intensity` gives 1 lumen. Development builds throw [E1213](../errors/E1213.md) for a unit that the light does not take; a production build ignores the unit. Lights in real units need a camera exposure to match, such as `post.set({ ev100: 15 })` for a sunny day:

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, post }) => {
  // Real units: a sun of 100,000 lux and an 800-lumen bulb, with a camera set for a sunny day.
  post.set({ ev100: 15 });
  scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 100_000, intensityUnit: 'lux' });
  scene.createPointLight({ position: [0, 2, 0], range: 8, intensity: 800, intensityUnit: 'lumen' });
});
```

A point or spot light ends at its `range`, in meters. It has no default, because the engine finds the lights near each surface by their ranges. Its light fades with distance by `decay`, and the default, 2, is the physical rate.

A spot light's `angle` goes from its direction to the edge of its cone, in radians, up to π/2, and the default is π/3. Its `penumbra`, from 0 to 1, is the part of the cone over which the light fades out toward the edge.

Every setter allocates nothing, `setColor` and `setGroundColor` included. So `onUpdate` can call `setIntensity`, `setColor`, `setDirection`, `setRange` and the others in every frame.

## Which lights reach surfaces

- Surfaces show up to four directional lights that are visible and share a layer with the camera: the first four you created. The first one lights and casts the shadows. The next three light as fill and rim lights, without shadows. A fifth directional light gives no light.
- Every ambient light that is visible and shares a layer with the camera adds its light.
- Point and spot lights light the surfaces that their ranges reach. Each frame the engine finds the ones whose ranges reach into the camera's view. It lists each one in the clusters of the view that it reaches. The camera lists up to 1,024 of them, the nearest, and up to 128 in each cluster.
- The clusters share an index list of 65,536 entries. Past it, a cluster keeps the lights first in the list. Clusters further from the camera lose lights first. [Lighting](../concepts/lighting.md#clustered-forward-shading) explains clusters.
- Rectangle and tube lights light the surfaces that their ranges reach, in the same clusters. The quality preset's `areaLights` caps how many one frame shades: 4 on Low, 8 on Medium, 16 on High and 32 on Ultra. Past it, the ones that give the camera the most light shade: the brightest and largest for their distance. A light that joins or leaves them fades over a few frames, so none switches on or off at once. [Area lights](#area-lights) says more.
- Every hemisphere light that is visible and shares a layer with the camera adds its light. [Hemisphere lights](#hemisphere-lights) says how.
- Without lights, standard materials draw black.

To turn a light off, hide it with `setVisible(false)`, set its intensity to 0, or destroy it. A light lights a camera's view only when their layer masks share a bit. [Render layers](../concepts/render-layers.md) explains masks. The light's mask also picks the objects that cast its shadows: an object on a layer that the light lacks casts none ([Layers and shadows](../concepts/render-layers.md#layers-and-shadows)).

## Area lights

A rectangle light glows over its whole area, like a shop window, a screen or a studio's soft box. A tube light glows along a tube, like a neon sign or a fluorescent lamp. A point light gives a shiny surface a small dot of light. An area light gives it the light's whole shape, stretched along the surface as on a wet street, and lights a rough surface softly. The engine shades them with linearly transformed cosines. [light_grid.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/light_grid.rs) caps and fades them, [area_lights.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/area_lights.wgsl) holds the shading, and [switches.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/switches.rs) turns that shading on once their tables and builds arrive.

<details>
<summary>Technical details: how area lights are shaded</summary>

The method is that of Heitz, Dupuy, Hill and Neubelt. The engine's tables are in [area-light-tables.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/area-light-tables.ts).

</details>

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, materials, geometry }) => {
  // A wet street: a dark, smooth ground that shows each light's shape.
  const street = materials.standard({ color: '#202428', roughness: 0.15 });
  scene.createMesh({ mesh: geometry.plane({ width: 20, height: 20 }), material: street, rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] });
  // A warm window, 3 m by 2 m, that faces down the street along +Z.
  scene.createRectAreaLight({ position: [0, 2, -4], direction: [0, 0, 1], width: 3, height: 2, range: 15, color: '#ffd29a', intensity: 8 });
  // A pink neon tube, 2 m long, that runs across the street above it.
  scene.createTubeLight({ position: [0, 3.5, 0], direction: [1, 0, 0], length: 2, range: 8, color: '#ff4fa8', intensity: 40 });
});
```

- The intensity is the brightness of the light's surface, in nits. A larger light of the same intensity gives more light.
- On a rough surface, a rectangle or tube light uses the sun's rough diffuse rule, averaged over the light ([Rough surfaces](materials.md#rough-surfaces)). Its diffuse light leaves out the share that the surface's shine reflects.
- A rectangle light's light leaves the side that its -Z axis points to. Surfaces behind it get none. `width` runs along its X axis and `height` along its Y axis, and both default to 1 meter.
- A tube light shines all around. `length` runs along its -Z axis, and defaults to 1 meter. `radius` defaults to 0.025 meters, a thin neon tube. The ends of the tube add no light, which a thin tube does not show.
- Area lights need a `range`, as point and spot lights do. The light fades to nothing at the range from the light's middle. Pick the distance where the light no longer matters.
- `setSize`, `setRange`, `setDirection` and `setIntensity` take effect in the next frame and allocate nothing.
- Area lights cast no shadows. Use a spot light beside one for a shadow.
- An area light costs each surface it reaches several times what a point light costs. The quality preset's `areaLights` caps how many one frame shades.
- The engine downloads the area lights' tables and the builds of the lit shaders that shade area lights with the first area light. Area lights give light once both have arrived, and the scene draws as before meanwhile. `createEngine`'s `preload` takes `'area_lights'` to download the builds before the first frame. A failed download reports [E1431](../errors/E1431.md).
- Area lights light every GPU path in the same way: WebGPU, WebGPU's compatibility mode and WebGL2.
- Scene passes and reflection passes draw area lights too, with their pictures. The `areaLights` cap applies to each pass on its own.

A rectangle light can show a picture over its area, such as a shop window or a screen. The `image` option and `setImage({ width, height, data })` take sRGB pixels, four bytes each, top row first. The light then varies over its area: a puddle shows the picture, and a rough wall gets its blurred colors.

The color and intensity tint the picture, and the light gives out its intensity times the picture's average color. A mostly dark picture, such as thin neon tubes on black, lights little around it, so paint a faint glow around the tubes to light more. Pictures follow the same limits as [spot light maps](#spot-light-maps).

`setImage(null)` goes back to one color. A new picture allocates and takes up to a few tens of milliseconds, so set it at setup or now and then. A copy that [`scene.clone`](scene.md#models-and-copies) makes shows the same picture from the same place, as for [spot light maps](#spot-light-maps).

<details>
<summary>Technical details: what area lights download</summary>

The tables are a file of 19 KB. A scene without area lights downloads neither the tables nor the builds, and its shaders carry no code for them.

</details>

## Hemisphere lights

A hemisphere light gives a cheap fill light from the sky and the ground. A surface that faces up gets the sky color, and a surface that faces down gets the ground color. A surface between them gets a blend. The blend follows the angle between the surface's normal and the light's +Y axis. The light is diffuse only: it gives no highlights. [frame_data.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/frame_data.rs) sums the lights, and [lit.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lit.wgsl) gives the light to the surface.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, time }) => {
  scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 2 });
  const fill = scene.createHemisphereLight({ skyColor: '#9ec5ff', groundColor: '#5a4632', intensity: 0.8 });

  return {
    onUpdate() {
      // The fill light swells and fades. setIntensity allocates nothing, so it can run every frame.
      fill.setIntensity(0.6 + 0.2 * Math.sin(time.now));
    },
  };
});
```

- Any number of hemisphere lights add up. The engine sums them on the CPU into the ambient light and one color per world axis. So each pixel pays three multiply-adds, however many lights there are, and the same with none.
- `setIntensity`, `setColor` (the sky color) and `setGroundColor` take effect in the next frame. Turning the light turns its sky.
- An environment's light adds to the hemisphere lights' light. The environment's `intensity` and a material's `envIntensity` scale the environment's light, never a hemisphere light's. `envIntensity` also scales the reflection probes' light. This holds for every environment: a file's, the built-in room and the sky's.
- The occlusion map and ambient occlusion darken a hemisphere light's light, as they darken an ambient light's.
- Scene passes and reflection passes draw with the hemisphere lights too.

`timeOfDay` and the sky's environment already give the sky's light. A scene lit by the sky's environment needs no hemisphere light, or it gets the sky's light twice.

## Light from the sky

A directional light gives the sun's own light. The light of the sky around it comes from an environment. [`assets.skyEnvironment()`](assets.md#environments) makes one of the sky that `scene.setBackground({ sky })` draws, and it follows the sky as the sun moves.

[`timeOfDay`](environment.md#time-of-day) gives the sun's direction, color and intensity for an hour, and the sky that matches them. At night it gives the moon, and a navy sky lit from the moon's place. Between sunset and the moon's light its intensity is 0.

```ts
import { defineSketch, timeOfDay } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  const day = timeOfDay(16);
  scene.setBackground({ sky: day.sky }, { intensity: day.skyIntensity });
  scene.setEnvironment(await assets.skyEnvironment(), { intensity: day.skyIntensity });
  scene.createDirectionalLight({ ...day.light, castShadows: true });
  return {};
});
```

## Shadows

Only one directional light casts shadows: the first one you created among those that are visible and share a layer with the camera. It casts them when it has `castShadows: true` or after `setCastShadows(true)`.

The engine turns the shadows off while the quality setting `castShadows` is false. The engine draws the shadows again when the setting returns ([Quality presets](../concepts/quality-presets.md#the-lowest-quality-tier)).

On another directional light the option has no effect until that light becomes the first, for example when you hide or destroy the earlier ones. Objects need `castShadows` and `receiveShadows` of their own. The `shadow` option and `setShadow` set the light's cascades, map size, distance and biases, and `intensity`, how much of the shadow it draws, from 0 to 1:

```ts
const sun = scene.createDirectionalLight({
  direction: [-1, -2, -1],
  intensity: 3,
  castShadows: true,
  shadow: { cascades: 3, mapSize: 2048, distance: 100 },
});
sun.setShadow({ bias: 0.02, normalBias: 0.04 });
```

Each setting has a default, and `setShadow` changes only the settings you give it:

| Setting | Default | What it does |
| --- | --- | --- |
| `cascades` | The preset's `shadowCascades` | The cascades, from 1 to 4. More cascades keep shadows sharp further from the camera, and each draws the casters once more. |
| `mapSize` | The preset's `shadowMapSize` | Texels on each side of each cascade's layer: 256, 512, 1,024, 2,048 or 4,096. |
| `distance` | `'auto'` | How far from the camera, in meters along its view, shadows fall, or `'auto'` to follow the farthest visible receiver. `'auto'` is at least 1 m, and 200 m until a receiver comes into view. The camera's far plane ends them sooner. Shadows fade out over the last tenth of the distance. A camera under a scaled parent keeps the distance in meters. |
| `bias` | 0.01 | How far each receiving surface moves toward the light before its test, in world units. One texel of its cascade caps it, and its angle to the light scales it. |
| `normalBias` | 0.02 | How far each receiving surface moves along its mesh normal, before a normal map bends it, in world units. One texel of its cascade caps it, and its angle to the light scales it. |
| `angularSize` | 0 | The angle across the light's disc in radians, from 0 to 0.2. Above 0, each shadow's edge widens with the gap to its caster ([Shadows](../concepts/shadows.md#soft-edges-that-follow-the-distance)). The real sun is 0.0093. |
| `intensity` | 1 | How much of the light's shadow it draws, from 0 for none to 1 for all of it. The shader mixes each lookup toward full light by the rest, so shadows thin out without a new shader variant. |
| `contactDistance` | 0.3 | How far [contact shadows](../concepts/shadows.md#contact-shadows) reach from each surface toward the light, in world units. 0 turns them off for this light. |
| `hero` | None | The object that gets a [hero shadow](../concepts/shadows.md#a-hero-shadow) of its own, or `null` for none. |
| `heroTileSize` | The preset's `heroTileSize` | Texels on each side of the hero's tile: 1,024, 2,048 or 4,096. A larger tile keeps a larger object's shadow sharp. |

The biases and `contactDistance` are lengths in world units, and their defaults assume that a unit is a meter. In a scene built in another unit, such as inches, scale the models to meters or scale these values, as [Scene units](../concepts/shadows.md#scene-units) shows.

The `distance` default is `'auto'`. The engine follows the farthest surface that receives shadows in the camera's view, rounded up on a ladder. A small scene then gets sharper shadows without naming a distance.

Pass a number to fix it, as a port of a scene with its own shadow distance does. See [Shadows](../concepts/shadows.md#settings).

Spot and point lights cast shadows with `castShadows` too. Their `shadow` option and `setShadow` take the biases, `intensity` and `angularSize`:

```ts
const lamp = scene.createSpotLight({
  position: [0, 6, 0],
  target: [0, 0, 0],
  range: 15,
  intensity: 80,
  castShadows: true,
  shadow: { bias: 0.02, angularSize: 0.06 },
});
```

`angularSize` on a spot or point light is the angle in radians across its glowing part, from 0 to 0.2, as seen from a surface it lights; 0, the default, keeps the fixed filter. A 0.2 m globe 3 m away is about 0.067 rad. Above 0 each shadow edge widens with the gap to the caster, and the quality setting `softShadowSamples` sets the taps, with 0 on Low keeping the fixed filter. [Shadows](../concepts/shadows.md#soft-edges-that-follow-the-distance) gives the limits and the look.

Point lights cast them where the quality preset's `pointLightShadows` is on, as on High and Ultra.

The directional light also draws contact shadows: short shadows from the camera's depth where small objects touch the ground. Their reach is `contactDistance`, in world units: 0.3 by default, and 0 turns them off. They draw where the quality setting `contactShadowSteps` is above 0. That is on High and Ultra, and on Medium on WebGL2.

One object can get a shadow map of its own, fitted tightly to it, at several times the cascades' texel density. Name it with the `hero` option or `setHeroShadow`:

```ts
const car = scene.createMesh({ mesh: carMesh, castShadows: true, receiveShadows: true });
sun.setShadow({ hero: car });
// Back to the cascades alone.
sun.setHeroShadow(null);
```

The object must cast shadows.

- Its tile comes from the spot and point lights' shadow atlas and takes its last layer.
- Surfaces within its box along the light read the tile, and the cascades shadow everything else.
- The tile is 1,024, 2,048 or 4,096 texels on each side, set with `setHeroShadow(car, 4096)` or `heroTileSize`, with the quality preset's `heroTileSize` as the default.
- [A hero shadow](../concepts/shadows.md#a-hero-shadow) explains it.

[Shadows](../concepts/shadows.md) explains cascades, contact shadows, hero shadows, the shadow atlas of spot and point lights and the biases.

## Spot light maps

A spot light can project a picture over its cone, as a stage light throws a gobo pattern, a window throws its frame, or a projector shows an image. The `map` option and `setMap` take an engine texture, or sRGB pixels, four bytes each, top row first, as a rectangle light's `image` does. [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) holds the map's checks, and [light_tables.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/light_tables.rs) its shared table.

![A rose window projected on a wall by a spot light, over spheres on plinths.](../images/api/lights/spot-cookies.webp)

A spot light with a map. Its shadows cut the projected window.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, materials, geometry }) => {
  const ground = materials.standard({ color: '#c8ccd2', roughness: 0.8 });
  scene.createMesh({ mesh: geometry.plane({ width: 20, height: 20 }), material: ground, rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] });
  // A lamp that throws a dark cross over the ground: white, with a dark band down and across.
  const data = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < 16 * 16; i++) {
    const [x, y] = [i % 16, i >> 4];
    const dark = Math.abs(x - 7.5) < 1 || Math.abs(y - 7.5) < 1;
    data.set(dark ? [10, 10, 10, 255] : [255, 255, 255, 255], i * 4);
  }
  scene.createSpotLight({ position: [0, 6, 0], direction: [0, -1, 0], range: 15, angle: 0.6, intensity: 200, map: { width: 16, height: 16, data } });
});
```

- The picture fills the square that bounds the cone: a circle in the middle of the picture lands on the cone's edge, where the light ends.
- The picture's top row lies along the world's up. Aim the light first: turning the light turns the picture with it, and rolling the light about its own axis leaves the picture as it is.
- The color and intensity tint the picture: a dark part of it gives less light, and a red part gives red light. `setMap(null)` goes back to one color.
- The map is sRGB pixels, four bytes each with the top row first, or a texture. The engine copies a texture into the light's picture once, when its texels reach the GPU. A later change to the texture does not reach the light, so give a still texture.
- A video's texture and a render pass's texture change every frame. A 3D or cube texture holds more than one image, and a destroyed texture has no texels, so keep a texture until the light shows it. The engine also drops the largest mip levels of a texture when its memory budget is full. Each of these throws [E1112](../errors/E1112.md). Free texture memory by destroying another texture, or pass pixels instead.
- The engine keeps one shared table for the lights' pictures. It holds up to 32 pictures at once, and spot lights, rectangle lights and [lamp patterns](#patterns-of-real-lamps) share those places. A new picture takes up to a few tens of milliseconds, so set it at setup or now and then.
- A copy that [`scene.clone`](scene.md#models-and-copies) makes shows the light's picture from the same place, so copies take none of the 32. A new picture on one of them leaves the others as they are.
- Distance from the light adds no blur, so soften the picture's edges in the image itself for a soft pattern. On a wide cone's far wall, a small picture's texels grow larger than the screen's pixels, and it looks soft. Where its detail is finer than the pixels, as on a surface far from the camera, the picture blurs.
- The engine keeps each picture's detail up to 512 texels a side, and reduces a larger texture to that. It keeps room for four pictures once a scene has one.
- Spot light maps light every GPU path in the same way: WebGPU, WebGPU's compatibility mode and WebGL2. They add no texture to the lit shaders, because the pictures share a table that every lit surface already reads.

<details>
<summary>Technical details: picture size and memory</summary>

A small gobo therefore costs less memory than a detailed photograph of the same light. A picture of 128 x 128 texels a side takes about 0.2 MB with its mip levels. One of 512 x 512 takes about 2.8 MB. A scene with one detailed picture therefore takes about 11 MB.

</details>

A picture from an image file is one call:

```ts
const gobo = await assets.loadTexture('/gobo.png');
light.setMap(gobo);
```

Code that draws a picture, such as a canvas or a generated pattern, gives its sRGB pixels instead: `light.setMap({ width, height, data })`, four bytes each with the top row first. A `Float32Array` in `data` holds linear numbers in place of the sRGB bytes.

## Patterns of real lamps

A real lamp is not the same in every direction. A wall lamp throws a cone with a ring up the wall, and a street lamp throws most of its light along the road. Lamp makers publish this as a photometric file, with the ending `.ies`. `readLampFile` reads such a file into a pattern for a point light's `map`. It is in an entry point of its own, `@null3d/engine/lamps`, so a page that does not import it downloads none of it. [lamp-file.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/lamps/lamp-file.ts) is the reader.

![A wall lamp's two cones and ring on the wall, ceiling and floor, two street lamps with one pattern and one turned, a spot light's flat picture and a plain point light, with a post's shadow across the floor.](../images/api/lights/lamp-pattern.webp)

A wall lamp's cones and ring, two street lamps that share a pattern, and a spot light.

```ts
import { defineSketch } from '@null3d/engine';
import { readLampFile } from '@null3d/engine/lamps';

export default defineSketch(async ({ scene, materials, geometry }) => {
  const lamp = readLampFile(await (await fetch('/lamps/street.ies')).text());
  const ground = materials.standard({ color: '#8b8f96', roughness: 0.9 });
  scene.createMesh({ mesh: geometry.plane({ width: 60, height: 20 }), material: ground, rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] });
  // Three lamps along the road share one pattern, so they take one place.
  for (const x of [-20, 0, 20]) {
    scene.createPointLight({ position: [x, 6, 0], range: 25, color: '#ffd9a8', intensity: lamp.peak, map: lamp.pattern });
  }
});
```

- **Brightness.** The pattern holds the shape alone: it is 1 where the lamp is brightest. `lamp.peak` is the strength there in candela, with the file's factors applied, and `lamp.lumens` is the lamp's whole output. For the real level, give a light in candela `intensity: lamp.peak`. For a bulb of another output, scale it: `lamp.peak * lumens / lamp.lumens`. Leave `intensityUnit: 'lumen'` out, because it counts a light that is the same in every direction.
- **Direction.** Straight down in the file is the light's own -Y axis, so a light without a rotation hangs as the lamp does. The file's horizontal angle 0 is the light's -Z axis, and the angles run counterclockwise as seen from above. Turn the light about Y to lay a street lamp's wide side along the road. `lookAt` points the angle 0 at a place. A round lamp needs no turn. A parent with a mirrored scale turns the pattern and does not mirror it.
- **Places.** Lights that show the same `pattern` object share one of the 32 places, however many they are. Read each file once, and give its pattern to every such lamp. Do not change the pattern's numbers while a light shows it. A light that needs a new place when all 32 are taken throws [E1501](../errors/E1501.md), as any light picture does.
- **Spot lights.** `lamp.cone(angle)` makes a flat picture for the `map` of a spot light with that cone angle, up to 1.4 radians. For more such spot lights, copy the first with `scene.clone`: the copies share its place, and each other `map` takes one. Aim the spot light down for the lamp's own direction. It holds the light inside the cone alone. The picture follows the direction of the spot light and the world's up axis, and not a turn of the light about its own direction. To lay an uneven lamp along a road, use a point light.
- **Shadows and fog.** A point light with a pattern casts its shadows as before. [Lit fog](../concepts/environment.md) shows no light's picture: it glows by the light's cone alone, and evenly around a point light.
- **Size.** A pattern is a picture of the whole sphere, 128 pixels a side and about 0.2 MB with its mip levels. One of its pixels covers about 1.4 degrees, so a narrow beam comes out softer and lower at its peak. A beam 7 degrees wide keeps 97% of its peak, one of 4 degrees 91%, and one of 2 degrees 70%. The lumens stay those of the file.
- **No file.** `readLampFile` takes any text in the format, so a sketch can write a lamp of its own. The Creek and Island demos do so for their lanterns, whose light fades toward the roof and darkens a little under the base ([lantern-light.ts](https://github.com/null3d-engine/null3d/blob/main/examples/lib/lantern-light.ts)).
- **GPU paths.** The pattern looks the same on WebGPU, WebGPU's compatibility mode and WebGL2. The lit shaders read it where they read a spot light's map, so it adds no texture read to other lights.

The reader takes every edition of the format, ANSI/IES LM-63, with angles of photometric type C, which nearly all lamps for buildings and streets use. Types A and B, and broken files, throw [E1452](../errors/E1452.md) with the reason. Check a file's license before you publish it with your page.

## Errors

| Code | Cause |
| --- | --- |
| [E1101](../errors/E1101.md) | A call on a light that was destroyed. Development builds throw it. |
| [E1108](../errors/E1108.md) | A value out of its range, such as a range of 0 or below, an angle past π/2, a penumbra outside 0 to 1, a shadow intensity outside 0 to 1, a direction of (0, 0, 0), or a picture that the light cannot show. Development builds throw it. `lamp.cone(angle)` throws it in every build for an angle of 0 or below, or above 1.4 radians. |
| [E1112](../errors/E1112.md) | A spot light's map from a texture that cannot serve as one. |
| [E1203](../errors/E1203.md) | A number that is not finite. Development builds throw it. |
| [E1204](../errors/E1204.md) | A color that the call cannot read. |
| [E1213](../errors/E1213.md) | An `intensityUnit` that the light does not take. Development builds throw it. |
| [E1431](../errors/E1431.md) | The area lights' tables or shader builds did not download. |
| [E1452](../errors/E1452.md) | A lamp file that `readLampFile` cannot read. |
| [E1501](../errors/E1501.md) | A picture past the 32 places that the lights share. |

## Related pages

- [Lighting](../concepts/lighting.md): light units, and how the engine finds each frame's lights.
- [Scene](scene.md): creating lights.
- [Objects and transforms](objects.md): the calls that lights share with every object.
- [Materials](materials.md): the standard material, which lights shade, and the unlit material, which they do not.
- [Math helpers](math.md#colors): color conversions.
- [Area lights](https://github.com/null3d-engine/null3d/tree/main/examples/area-lights): rectangle windows and tube-light neon, whose whole shapes show in a wet street.
- [Spot light maps](https://github.com/null3d-engine/null3d/tree/main/examples/spot-cookies): a rose window and a window frame thrown across a dark hall.
- [Shadows from a hero map](https://github.com/null3d-engine/null3d/tree/main/examples/hero-shadow): a car with a shadow map fitted tightly to it, beside the cascades.
- [Contact shadows](https://github.com/null3d-engine/null3d/tree/main/examples/contact-shadows): the dark line where each pebble, blade and stone meets the sand.
- [Light from the sky](https://github.com/null3d-engine/null3d/tree/main/examples/time-of-day): a day passes over a lighthouse, and its windows light at dusk.
- [Point light shadows](https://github.com/null3d-engine/null3d/tree/main/examples/particles): a campfire whose point light casts shadows on High and Ultra.

## API reference

[The API reference](reference/lights.md) lists every export of this page with its type and description. The engine's doc comments make it.
