---
id: api/scene
title: Scene
summary: "Creating objects; models and copies; find; multiple views of one scene; background, environment, reflection probes, fog, sky; the light probe grid; the material override; warmUp."
---

# Scene

The scene holds everything the engine draws: the objects, the camera that the canvas shows, the lights and the background. A sketch gets it as `scene` in its setup function, and creates everything through it. Wrong options throw one of the codes in [Errors](#errors).

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials }) => {
  scene.setBackground('#101418');
  const camera = scene.createPerspectiveCamera({ fov: 60, position: [0, 4, 10], target: [0, 0, 0] });
  scene.setActiveCamera(camera);
  scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3 });
  scene.createAmbientLight({ intensity: 0.4 });

  const box = geometry.box();
  const red = materials.standard({ color: '#e8554e' });
  const left = scene.createGroup({ name: 'left', position: [-3, 0, 0] });
  scene.createMesh({ mesh: box, material: red, parent: left });
  scene.createMesh({ mesh: geometry.sphere({ radius: 0.6 }), material: red, parent: left, position: [0, 1.5, 0] });

  // 25 flat tiles: one batch that draws the box 25 times.
  const floor = scene.createInstances(box, 25, { material: materials.standard({ color: '#5bc27a' }) });
  for (let i = 0; i < 25; i++) {
    floor.positions.set([((i % 5) - 2) * 1.2, -1.5, (Math.floor(i / 5) - 2) * 1.2], i * 3);
    floor.scales.set([1, 0.2, 1], i * 3);
  }
  floor.markDirty();
});
```

## What the scene creates

| Call | Creates |
| --- | --- |
| `createGroup(options)` | A `Group`: an empty object that holds other objects |
| `createMesh({ mesh, material, ...options })` | A `Mesh`: an object that draws a mesh with a material |
| `createInstances(mesh, count, { material })` | An `InstanceBatch`: `count` copies of one mesh with one material |
| `instantiate(prefab, options)` | A `PrefabInstance`: a group that holds a copy of a model that `assets.loadGltf` loaded |
| `createInstances(prefab, count, options)` | An `InstanceBatch` whose rows each draw a whole copy of a model |
| `clone(object)` | A copy of an object and of every object below it |
| `createPerspectiveCamera(options)` | A `PerspectiveCamera` that the scene can draw from |
| `createOrthographicCamera(options)` | An `OrthographicCamera`, whose view is a box, that the scene can draw from |
| `createView({ camera, rect })` | A `SceneView` that draws the scene again from another camera, into a rectangle of the canvas: [Multiple views](#multiple-views) |
| `createDirectionalLight(options)` | A `DirectionalLight`: light from one direction, like sunlight |
| `createPointLight(options)` | A `PointLight`: light from a point in every direction, out to its range |
| `createSpotLight(options)` | A `SpotLight`: light from a point in a cone, out to its range |
| `createRectAreaLight(options)` | A `RectAreaLight`: light from a glowing rectangle, out to its range: [Lights](lights.md) |
| `createTubeLight(options)` | A `TubeLight`: light from a glowing tube, out to its range: [Lights](lights.md) |
| `createHemisphereLight(options)` | A `HemisphereLight`: light from the sky above and the ground below |
| `createAmbientLight(options)` | An `AmbientLight`: the same light on every surface |
| `createReflectionProbe(options)` | A `ReflectionProbe` that lights the surfaces inside its box with the scene around a point: [Reflection probes](#reflection-probes) |
| `createSprites(options)` | A batch of camera-facing quads, after an `await`: [Sprites](sprites.md) |
| `createPoints(options)` | A batch of points, after an `await`: [Points](points.md) |
| `createLines(options)` | A batch of wide lines, after an `await`: [Lines](lines.md) |
| `createParticleBuffer(options)` | A `ParticleBuffer`, a table of particles that the GPU moves, after an `await`. The [particles add-on](particles.md)'s emitters fill it: [The particle buffer](../concepts/particle-buffer.md) |
| `addFeatureDraw(description, options)` | A draw that an add-on's feature description declares, after an `await`: [Add-on feature draws](feature-draws.md) |
| `addFeatureInstances(description, options)` | A draw of many copies of one shape that an add-on's feature description declares, after an `await`: [Add-on feature draws](feature-draws.md#many-copies-of-one-shape) |
| `addComputeInstances(description, options)` | A draw of instances from the add-on's own GPU buffer, after an `await`: [Add-on instance draws](feature-instances.md) |
| `createVertexDraw(options)` | A draw of a custom material over a vertex count, with no mesh data: [Draws from a vertex count](vertex-draws.md) |

Groups, meshes, cameras and lights take the same object options: `name`, `position`, `rotation`, `scale`, `parent`, `dynamic` and `layers`. [Objects and transforms](objects.md) describes them.

`createMesh` also takes `castShadows` and `receiveShadows`, which [Shadows](../concepts/shadows.md) explains. It takes `occluder` too, which [Culling](../concepts/culling.md) explains. `createInstances` takes `colors: true` and `values: true` for a color and four values per row: [Instances and batching](../concepts/instances.md).

Meshes come from `geometry` and materials from `materials` in the sketch context. One mesh and one material can serve any number of objects. The calls live in the [scene module](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

## Models and copies

`scene.instantiate(prefab, options)` creates the objects of a model that [`assets.loadGltf`](assets.md#gltf-models) loaded. It returns a `PrefabInstance`: a group that holds the copy of the file's nodes. The `options` place that group as they place any object. Every copy shares the model's meshes, materials and textures, so a second copy costs only its objects.

The call is in [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) and [prefab.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/prefab.ts).

The [glTF models demo](https://github.com/null3d-engine/null3d/tree/main/examples/gltf-model) loads a model with `assets.loadGltf` and places it with `scene.instantiate`; the [character demo](https://github.com/null3d-engine/null3d/tree/main/examples/character) copies one with animators.

`castShadows` and `receiveShadows` apply to every mesh of the copy, and to every row of the instance batches of nodes with instancing of their own. The `layers` option puts every object of the copy and every row of its instance batches on its mask. The engine reserves the places of all the copy's objects with one call, and queues their changes as one batch. So no frame shows part of a copy.

The instance batches of nodes with instancing of their own, in `copy.batches`, take their place in the world when the copy is made. They do not follow the group. To move them, write their rows again and call `markDirty`, or make a new copy.

`destroy()` on the copy's group removes the whole copy, with its instance batches. Objects that you put under it later become roots.

```ts
const ship = await assets.loadGltf('/models/ship.glb');
const fleet = [0, 1, 2].map((k) => scene.instantiate(ship, { position: [k * 6, 0, 0], castShadows: true }));
const turret = fleet[0].find('Turret'); // this copy's object of the node named Turret
turret?.rotateY(0.5);
```

`instance.find(name)` gives the copy's object of a node, by the node's name in the file. `scene.find` searches every object. When several copies share a name, it gives the first copy's object.

`scene.clone(object)` copies an object and every object below it, with their meshes, materials, lights, cameras and settings. The copy goes under the same parent, so it starts in the same place. It uses the same path as `instantiate`: one call and one batch of changes for the whole tree. Instance batches are not objects, so `clone` leaves them out.

[scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) holds it.

The settings include each mesh's draw range and each light's picture. A copied picture takes one of the places that [light pictures](lights.md#spot-light-maps) share. The handlers that `on` added and the animations that `scene.animateProperty` started stay with the source. A copy of a directional light names the source's object as its hero shadow, even when `clone` copies that object too.

`scene.createInstances(prefab, count, options)` draws many copies of a model with instance batches, one for each mesh of the model. The batches share one set of rows, so each row places a whole copy. Write the returned batch's `positions`, `rotations` and `scales` as for a batch of one mesh. [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) holds the batch of a model too.

Each mesh keeps its place in the model. The model's lights are left out. A model with no meshes, or with instancing of its own, throws [E1417](../errors/E1417.md). Give `createInstances` one of its meshes and a material instead, from `prefab.find(name)`.

```ts
const tree = await assets.loadGltf('/models/tree.glb');
const forest = scene.createInstances(tree, 500); // trunk and leaves move together
for (let i = 0; i < 500; i++) forest.positions.set([Math.random() * 100, 0, Math.random() * 100], i * 3);
forest.markDirty();
```

## Finding objects by name

`scene.find(name)` returns the first object created with that name that is not destroyed, or `undefined` when no object has it. Names need not be unique. The scene keeps an index of names, so the call costs the same in a scene of any size. [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) holds `find` and `listObjects`.

```ts
import type { Mesh } from '@null3d/engine';

// At setup: the sketch created a mesh named 'door' earlier.
const door = scene.find('door') as Mesh | undefined;
door?.setVisible(false);
```

`find` returns the general `Object3D` type. When you know which kind of object has the name, cast the result to its class, such as `Mesh`, to use its own calls. Look objects up at setup and keep them, rather than calling `find` in every frame.

`scene.listObjects()` returns every object of the scene that is not destroyed, in the order of their slots, as a new array. It walks the whole scene and allocates, so call it from tools and setup code, never in every frame.

## The camera and the background

The canvas shows the scene from the active camera, which `setActiveCamera` picks. It can be either kind of camera, and [Cameras](cameras.md) covers both lenses. Until you pick a camera, the canvas shows only the background. `setBackground` takes a color.

The default background is black, or the page behind a transparent canvas. Exposure and tone mapping change the background as they change the objects: [Color management](../concepts/color-management.md#the-background).

`setBackground` also takes a [texture](textures.md). The texture fills the camera's view behind every object. It stretches to the shape of the view. A texture that loads with the default `flipY` stands upright.

<details>
<summary>Technical details: how a background texture draws</summary>

The engine samples it with the texture's own filter and ignores its alpha. The texture draws behind every object, in the pixels that no object covers.

</details>

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  scene.setBackground('#20242a'); // shows until the picture is on the GPU
  scene.setBackground(await assets.loadTexture('/tex/sky.jpg'));
  return {};
});
```

The color set before a texture shows until the texture's texels are on the GPU, and again if you destroy the texture. A later color takes the place of the texture. The [background module](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/background.ts) draws both.

### Environments, cube maps and the sky

`setBackground` also takes four backgrounds that surround the scene:

- An environment from [`assets.loadEnvironment` or `assets.builtinEnvironment`](assets.md#environments). It can blur.
- A cube map of six images from [`assets.loadCubemap`](assets.md#cube-maps), a sky box.
- The analytic sky: `{ sky: { sunPosition } }`, the Preetham daylight model with a sun disc and drifting clouds.
- The physical sky: `{ atmosphere: { sunPosition } }`, the earth's air lit by the sun and the moon. The same air hazes distant objects ([The physical sky](#the-physical-sky)).

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  const sunset = await assets.loadEnvironment('/env/sunset.ktx2');
  scene.setEnvironment(sunset);
  // The same light behind the objects, blurred, dimmed and turned a quarter turn.
  scene.setBackground(sunset, { blur: 0.3, intensity: 0.7, rotation: [0, Math.PI / 2, 0] });
  return {};
});
```

| Option | Takes | Default | What it sets |
| --- | --- | --- | --- |
| `intensity` | Every background but a color | 1 | The factor of the background's light, 0 or more |
| `blur` | Environments | 0 | How much the background blurs, from 0 (sharp) to 1 |
| `rotation` | Environments and cube maps | `[0, 0, 0]` | The background's turn, as Euler angles in radians in the order X, Y, Z |

An environment's map holds its light blurred for each roughness. So the background reads the level of the blur's roughness. A blurred background costs no more than a sharp one. The background and `setEnvironment` are separate: a scene can show one environment and take its light from another.

A cube map shows its six images without blur, and it does not light the scene.

The analytic sky takes these settings:

| Setting | Default | What it sets |
| --- | --- | --- |
| `sunPosition` | `[0, 0.0349, -0.9994]` | A point toward the sun. Its direction places the sun. The default puts the sun 2 degrees over the horizon, toward -Z |
| `turbidity` | 2 | The haze in the air |
| `rayleigh` | 1 | The scattering by the air's molecules, which makes the sky blue |
| `mieCoefficient` | 0.005 | The scattering by haze |
| `mieDirectionalG` | 0.8 | How much the haze scatters toward the sun, from 0 to below 1 |
| `cloudCoverage` | 0.4 | The share of the sky that clouds cover, from 0 to 1. 0 draws no clouds |
| `cloudDensity` | 0.4 | How solid the clouds are |
| `cloudElevation` | 0.5 | The height of the clouds, from 0 to 1 |
| `cloudScale` | 0.0002 | The size of the clouds' pattern. Larger values make smaller clouds |
| `cloudSpeed` | 0.00002 | How fast the clouds drift as `time` grows |
| `time` | 0 | The time in seconds that moves the clouds, such as the sketch's time |
| `showSunDisc` | true | Whether the sky shows the sun's disc |

The quality preset's [`cloudSteps`](../concepts/quality-preset-tables.md#settings-of-each-preset) chooses which layer draws: Low and Medium draw the flat layer, and High and Ultra draw volumetric clouds, ray marched through a noise volume. Both read the same settings above, so a setting keeps its meaning when the preset changes. A `cloudSteps` of 0 draws the flat layer.

WebGL2 and compatibility mode stop at Medium, so they draw the flat layer unless the page sets `cloudSteps` above 0, with `quality.set({ cloudSteps: 32 })` or the `cloudSteps` option of `createEngine`. The tier's noise and shaders load at its first use, and a page on the flat presets downloads neither.

The analytic sky is drawn by [sky.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/sky.wgsl), and the volumetric clouds by [sky_volume.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/sky_volume.wgsl).

The sky's environment map takes the clouds too, with two limits. A map marches at most 16 steps. It draws them only when the page starts with `cloudSteps` above 0, because the map picks the tier's shaders at the page's start. To show clouds in reflections on WebGL2, give the `cloudSteps` option of `createEngine`.

Two more settings add a second sky, which `timeOfDay` uses to fade the moon's sky in as night falls:

| Setting | Default | What it sets |
| --- | --- | --- |
| `secondSunPosition` | `[0, 1, 0]` | A point toward the second sky's sun. The second sky has the first sky's air and clouds |
| `secondSkyWeight` | 0 | The weight of the second sky's light beside the first sky's. 0 draws no second sky and costs nothing |

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, time }) => {
  const sun: [number, number, number] = [0, 0.1, -1];
  const settings = { sunPosition: sun, turbidity: 10, rayleigh: 3, time: 0 };
  const sky = { sky: settings };
  return {
    onUpdate() {
      // The sun rises and sets, and the clouds drift with the sketch's time.
      sun[1] = 0.1 + 0.05 * Math.sin(time.now * 0.1);
      settings.time = time.now;
      scene.setBackground(sky);
    },
  };
});
```

### The physical sky

`{ atmosphere }` draws the sky of the earth's air. The air scatters the sun's light by Rayleigh scattering (its molecules) and Mie scattering (its haze), and ozone absorbs some of it. So the sky is deep blue overhead and paler near the horizon. The sun reddens as it sets, and the earth's shadow rises opposite it.

After sunset the sky keeps a twilight that fades over about 12 degrees of the sun's fall.

The same air lies between the camera and each object. It dims what lies behind it and adds the light that it scatters toward the camera, so far hills turn blue and pale, and warm toward the sun. This is the aerial perspective. It applies to every material that takes fog, before the fog.

A material with `fog: false` takes neither.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  // An evening sun over a scene whose units are meters, with the haze three times the real air's.
  scene.setBackground({
    atmosphere: { sunPosition: [0, 0.12, -1], aerialPerspective: 3, cloudCoverage: 0.3 },
  });
  scene.setEnvironment(await assets.skyEnvironment());
  scene.createDirectionalLight({ direction: [0, -0.12, 1], color: '#ffc58f', intensity: 2.5 });
  return {};
});
```

| Setting | Default | What it sets |
| --- | --- | --- |
| `sunPosition` | `[0, 0.342, -0.94]` | A point toward the sun. The default puts the sun 20 degrees over the horizon |
| `sunIntensity` | 3.6 | The sun's light above the air. The air dims it to about 3.2 for a high sun |
| `showSunDisc` | true | Whether the sky shows the sun's disc |
| `rayleigh` | 1 | The factor of the scattering by the air's molecules, which makes the sky blue |
| `haze` | 1 | The factor of the haze, which whitens the sky and glows around the sun |
| `ozone` | 1 | The factor of ozone, which keeps the twilight sky blue |
| `mieDirectionalG` | 0.8 | How much the haze scatters toward the light, from 0 to below 1 |
| `groundAlbedo` | 0.3 | The share of light that the ground under the horizon reflects |
| `altitude` | 0 | The height of the scene's y = 0 above the ground, in meters |
| `metersPerUnit` | 1 | The meters in one unit of the scene |
| `aerialPerspective` | 1 | The factor of the haze on objects: 0 for none, 1 for the real air. More makes a small scene look as large as a landscape |
| `cloudCoverage`, `cloudDensity`, `cloudElevation`, `cloudScale`, `cloudSpeed`, `time` | As the analytic sky's | The clouds, lit by the physical sky's sun, moon and sky. The preset's `cloudSteps` chooses the flat layer or the volumetric clouds, as for the analytic sky |
| `moonPosition` | `[0, 1, 0]` | A point toward the moon |
| `moonIntensity` | 0 | The moon's light above the air. It lights the air as the sun does, and the sky shows its disc, lit from the sun's side. 0 draws no moon |
| `stars` | 0 | The stars' brightness. They show only where the sky is dark enough. 0 draws no stars |

The sky's light is in the units of a directional light's intensity, so the exposure that suits the scene's lights suits the sky. It does not move a light: set the main light's direction and color with it, or take them from [`timeOfDay`](#time-of-day).

The quality setting [`physicalSky`](../concepts/quality-presets.md) is off on Low. There the analytic sky stands in, with the same sun, moon, air and clouds, matched to the physical sky's brightness. The haze on objects stays. The first physical sky downloads its shaders, `'physical_sky'`, and the view shows the background color until its tables are drawn.

The sky lights nothing by itself. [`assets.skyEnvironment()`](assets.md#environments) makes an environment of it, which follows the sky's settings as they change: [Lighting and environment](../concepts/lighting.md#sky-and-backgrounds) shows how.

### Rules for every background

The first background of each kind downloads its shaders, `'background'`, `'sky'` or `'physical_sky'`, and the view shows the background color until they are built. [Loading screens](../guides/loading-screens.md#loading-everything-up-front) shows how to load them before the first frame.

Each call sets every option and every setting, and one left out takes its default. The settings are values, not shader builds, and the call allocates nothing. So a sketch can move the sun or turn a cube map in every frame. The engine's allocation benchmark checks it.

Each background draws behind every object, in the pixels that no object covers, and exposure and tone mapping change it with the rest of the scene. An orthographic camera's view rays are parallel, so an environment, a cube map or the sky fills its view with one color. The color set before an environment or a cube map shows until its texels are on the GPU, and again after you destroy it.

A value out of its range, `blur` on a background that is not an environment, `rotation` on a texture or the sky, or a background that was destroyed throws one of the codes in [Errors](#errors). [Lighting and environment](../concepts/lighting.md#sky-and-backgrounds) says how each background draws, and what it costs.

### Sky layers

`scene.setSkyLayer(description, { wgsl })` draws an add-on's own layer over the sky: the top of the sky, a second layer of clouds, an aurora or a space backdrop. The description is a [feature description](features.md): it names the feature and records at the `'background'` point, as a `'draw'`, provides `'sky'`, and draws in the `'main'`, `'scenePass'` and `'reflection'` views. The layer binds no scene resource, so a description that names a read or a write throws E1223.

![Green aurora curtains over dark pines, mirrored in a frozen lake.](../images/api/scene/aurora-sky-layer.webp)

A sky layer from the aurora add-on.

The layer's WGSL declares `fn skyLayer(input: SkyLayerInput) -> SkyLayer` and the null3D Vite plugin builds it into the engine's sky-layer template, which owns the box around the camera, the bindings, the depth state and the blend. The layer draws right after the background, in the pixels that no object covers, on WebGPU, WebGL2 and in compatibility mode.

```ts
import { defineFeature, defineSketch } from '@null3d/engine';
import curtain from './curtain.wgsl';

export default defineSketch(({ scene, time }) => {
  scene.setBackground({ sky: { cloudCoverage: 0.1 } });
  const description = defineFeature({
    name: 'curtain',
    frame: 'background',
    kind: 'draw',
    provides: ['sky'],
    views: ['main', 'scenePass', 'reflection'],
  });
  const layer = scene.setSkyLayer(description, { wgsl: curtain, sun: 0.2 });
  return {
    onUpdate() {
      layer.set({ opacity: 0.8 + 0.2 * Math.sin(time.now) });
    },
  };
});
```

| Option | Takes | Default | What it sets |
| --- | --- | --- | --- |
| `wgsl` | Compiled WGSL that declares `fn skyLayer` | | The layer's function, from a `.wgsl` file or a tagged template literal |
| `opacity` | 0 to 1 | 1 | How much of the layer's color draws, which multiplies its coverage |
| `sun` | 0 to 1 | 0 | The share of the sun that the layer hides. The core sky dims its disc and glow by the rest |
| `refresh` | seconds | 1 | How often the sky's environment map captures a layer that its clock moves. Give 0 for a layer that stands still |

The layer's function reads one input and returns one value:

| Field | What it holds |
| --- | --- |
| `SkyLayerInput.direction` | The fragment's view ray in the world, from the camera |
| `SkyLayerInput.clouds` | The core sky's cloud coverage, density, elevation and scale, as the four numbers |
| `SkyLayerInput.time` | The sketch time in seconds |
| `SkyLayerInput.sun` | The share of the sun that the layer hides, from 0 to 1 |
| `SkyLayer.color` | The layer's linear color, which the pass tone maps with the scene's exposure |
| `SkyLayer.coverage` | How much of the pixel the layer covers, from 0 to 1. 0 draws nothing there |

A layer declares no uniforms, textures or bindings of its own: the engine binds the frame and the layer's values, and the add-on's numbers are constants in its WGSL. It draws in the camera's view, in scene passes and in reflections, and it draws nothing where the background draws nothing, as in a debug view. A second call replaces the layer, `set` changes its values, and `scene.clearSkyLayer()` removes it and gives the core sky its full sun back.

The layer reaches the sky's environment map as well as the background, so every place that a sky is seen shows it. A lake or a window reflects the layer, and the diffuse light that the sky gives the scene carries its color. So the layer lights the ground under it.

A fill spreads over some twenty frames, one stage a frame. A layer that its clock moves sets `refresh`, in seconds, to tell the map how often to capture it again. The map starts one fill each `refresh` seconds, so a shorter time follows a faster layer. A layer with `refresh: 0` stands still and costs one fill for each change.

<details>
<summary>Technical details: how a sky layer reaches the environment map</summary>

The engine builds the layer's WGSL a second time into the shader that fills the map's cube faces. A small pass sums a level of the map onto the nine coefficients of its diffuse light. The engine reads them back once for each fill. The read is asynchronous and runs in no frame, so nothing waits. A fill that cannot start while another runs starts on a later frame. None of this is the add-on's work, and the light matches the reflections because it comes from them. At the default of one second, that is about 20 stage draws a second.

</details>

Until the first capture of a new layer lands, the scene keeps the core sky's own light, and a frame or two passes before the map's light follows its texels. The [aurora example add-on](https://github.com/null3d-engine/null3d/tree/main/examples/addons/aurora) draws one, over a frozen lake that reflects it. The layer's contract is in [sky_layer.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/sky_layer.wgsl), and the [background module](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/background.ts) draws it.

## Multiple views

`scene.createView({ camera, rect })` draws the scene again from another camera, into a rectangle of the canvas, after the camera's view and in the same frame. Use it for a split screen or a picture in picture. `rect` is `[x, y, width, height]` as fractions of the canvas's width and height from its top-left corner, so `[0.5, 0, 0.5, 1]` is the right half.

```ts
export default defineSketch(({ scene }) => {
  const main = scene.createPerspectiveCamera({ fov: 55, position: [6, 5, 9], target: [0, 1, 0] });
  scene.setActiveCamera(main);
  const close = scene.createPerspectiveCamera({ fov: 70, position: [0, 1.4, 2.5], target: [1, 1.4, 0] });
  // A picture in picture in the canvas's top-right corner.
  const inset = scene.createView({ camera: close, rect: [0.69, 0.02, 0.29, 0.32] });
  // setRect changes the rectangle from the next frame on, and allocates nothing.
  inset.setRect([0.5, 0, 0.5, 1]);
  return {};
});
```

The view's camera gives its layer mask, as the active camera's does, and the view follows the camera's layers when they change. The rectangle's shape sets the camera's aspect ratio, so objects keep their proportions in a half-width view. `setCamera` changes the view's camera, `setRect` changes its rectangle, and `destroy` removes the view.

Each view culls the scene on its own, and draws it at its rectangle's pixels with its own depth. The sun's and the spot lights' shadows, the environment's light and the fog cost nothing more than the camera's view.

A view costs one more cull and one more scene draw. The camera's view still draws the whole canvas first, with the canvas's aspect ratio, so a split screen of two half-width views draws the scene three times: once across the canvas underneath and once for each half. A picture in picture draws it twice. The rectangle follows the render scale, as the camera's view does, so a lower scale lowers a view's cost too.

A small rectangle costs little on a phone. Bloom's threshold and the tone curve see the whole image once.

<details>
<summary>Technical details: how a view draws</summary>

On every GPU path and in every thread mode the view draws in the same frame as the camera's view. The final image takes the tone mapping, the effects and bloom once. On the 8-bit path the view writes display color into the camera's image. The resolve pass or the final pass draws it to the canvas.

</details>

A view's objects take no ambient occlusion or screen-space reflections, which shade the camera's view. The camera's volumetric fog and outline are added to the whole image after the views draw, so they also reach a view's rectangle. An object whose material shows a render pass's texture does not draw in a view, as it does not draw in another pass.

`camera.screenToRay` and `camera.worldToScreen` map the whole canvas. `view.screenToRay` and `view.worldToScreen` map the view's image, and `scene.viewAt(x, y)` finds the view under a point ([Multiple views](../guides/multiple-views.md#picking-in-a-view)). A scene and its passes share 32 views, the camera's included; `scene.createView` throws [E1501](../errors/E1501.md) when none is free.

[Multiple views](../guides/multiple-views.md) covers split screens, picture in picture and their cost.

## The environment

`setEnvironment` lights the scene with an environment map from [`assets.loadEnvironment`, `assets.builtinEnvironment` or `assets.skyEnvironment`](assets.md#environments). Standard materials reflect it, sharply when smooth and blurred when rough, and take its diffuse light. `setEnvironment(null)` removes it. The background stays as `setBackground` set it.

```ts
const sunset = await assets.loadEnvironment('/env/sunset.ktx2');
scene.setEnvironment(sunset, { intensity: 0.8, rotation: [0, Math.PI / 2, 0] });
```

| Option | Default | What it sets |
| --- | --- | --- |
| `intensity` | 1 | The factor of the environment's light, 0 or more |
| `rotation` | `[0, 0, 0]` | The environment's turn, as Euler angles in radians in the order X, Y, Z |

Each call sets both options, and an option left out takes its default. The call allocates nothing, so a sketch can turn the environment in every frame. The engine's allocation benchmark checks it. A material's `envIntensity` scales the light on that material.

The scene draws without a file's environment until its map is on the GPU. The built-in room's map and the sky's map are whole in the first frame that uses them. The sky's map follows the sky background: after a change that shows, the scene takes the new light up to 19 frames later, and a smaller change waits for its next step. The scene draws without the environment again after `environment.destroy()`.

Development builds throw E1203, E1108 and E1213 for values that they refuse, and every build throws E1101 for an environment that was destroyed ([Errors](#errors)). [Lighting and environment](../concepts/lighting.md#environment-maps) says how the environment lights a surface, and what it costs.

## The light probe grid

`setLightProbeGrid` lights the scene with a grid of irradiance probes, so light that changes with a surface's place, bounced from colored walls or sky, reaches it. Each probe holds L1 spherical harmonics of the light that its surroundings bounce back. Standard materials read the grid per pixel, with four filtered reads each. Its light takes the place of the environment's diffuse light, and the environment keeps its reflections.

A grid baked elsewhere passes in through `LightProbeGridData`, which packs its coefficients and its two masks into the texture. Each probe holds four RGB coefficients, 12 numbers: L0, then L1 along y, z and x. It also holds a validity and a sky visibility. The validity is 1 where the probe stands in open space and 0 where geometry encloses it, which stops its light leaking through the wall around it.

The sky visibility is the share of the sky that its rays reached.

A grid that a tool outside the engine baked can also come from a file: [`assets.loadLightProbeGrid`](assets.md#baked-light) reads the [baked light file](../guides/baked-light-data.md) format and gives the options below, with the texture already made. `assets.lightProbeGridFile` writes that format from a grid that `bakeProbes` made.

```ts
const grid = new LightProbeGridData(
  new Float32Array([-12, 0, -12]), // origin
  new Float32Array([1, 2, 1]), // spacing in meters
  [25, 5, 25], // probes along each axis
  baked, // 25 * 5 * 25 * 12 numbers
  valid, // one number per probe, 0 to 1
  sky, // one number per probe, 0 to 1
);
scene.setLightProbeGrid({
  texture: grid.toTexture(textures),
  origin: grid.origin,
  spacing: grid.spacing,
  counts: grid.counts,
});
```

| Option | Default | What it sets |
| --- | --- | --- |
| `texture` | required | The `rgba16float` 3D texture of the probes' coefficients and masks, from `LightProbeGridData.toTexture` |
| `origin` | required | The grid's corner of least x, y and z, in the world. This and the next two take an array or a typed array |
| `spacing` | required | The distance between probes along each axis, in meters |
| `counts` | required | The probes along each axis, each 2 or more |
| `intensity` | 1 | The factor of the grid's light, 0 or more. A factor of 0 gives none of it |
| `environmentWeight` | 1 | The share of the environment's diffuse light that the grid takes over, 0 to 1 |

`bakeProbes` bakes a grid in the browser. A ray that reaches the sky counts toward the probe's sky visibility, which the live environment's light multiplies at draw time, weighted by how much the surface faces the sky above the horizon, so a change of the hour needs no new bake.

<details>
<summary>Technical details: how the bake works</summary>

The bake casts directions from each probe with `scene.raycastBatch`, testing both faces of every triangle. A ray that meets a surface's back adds nothing to the probe.

</details>

A probe that more than half of its rays leave through back faces stands inside geometry. The bake gives it no validity, and fills it from the probes around it.

Where a ray hits a surface's front, `albedo` gives the surface's color for one colored bounce: the surface sends back that share of the environment's light at its normal, as a matte surface does. The bake counts no lamps, so the grid holds one colored bounce, its occlusion of the sky and which probes are enclosed.

| Option | Default | What it sets |
| --- | --- | --- |
| `box` | required | The box the probes cover, in the world, as `min` and `max` corners |
| `spacing` | 2 | The distance between probes along each axis, in meters, or one number for every axis. The grid starts at the box's least corner and takes as many probes as fit, at least two along each axis |
| `samples` | 64 | The directions cast from each probe, 8 to 1024 |
| `distance` | the box's diagonal | How far a ray reaches before it counts as the sky, in meters |
| `environment` | none | The environment whose light a hit surface sends back. Without one, the bake counts no bounce light |
| `environmentOptions` | those of `scene.setEnvironment` | The intensity and rotation that `scene.setEnvironment` got, so the bounce matches the scene |
| `albedo` | none | A function that gives a hit surface's color. Without it, the bake holds sky visibility and validity alone |

`bake.step(n)` bakes up to n probes, 4 by default, and returns true once every probe is baked. `bake.done` counts the probes baked so far. `bake.grid` holds the result. `bake.finish()` bakes the rest at once and returns the grid.

Bake a few probes a frame so a loading screen can show progress.

```ts
import { bakeProbes, defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  const environment = await assets.skyEnvironment();
  const bake = bakeProbes(scene, {
    box: { min: [-12, 0, -12], max: [12, 8, 12] },
    spacing: [1, 2, 1],
    environment,
  });
  return {
    onUpdate() {
      if (!bake.step(4)) return;
      // Then set the grid as above.
    },
  };
});
```

A texture that is not a 3D texture throws [E1222](../errors/E1222.md): make the grid's texture with `LightProbeGridData.toTexture()`. The grid takes 32 bytes of GPU memory per probe, plus a padding slice at either end of each sub-volume, and each lit pixel reads it four times. [Lighting and environment](../concepts/lighting.md#light-probe-grid) gives the grid's limits, what takes its light, and how its shaders load. The [light probe module](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/light-probes.ts) builds it.

## Reflection probes

`createReflectionProbe` lights the surfaces inside a box with the scene around a point, in place of the environment. A polished floor then reflects the room's walls where they stand. [Lighting and environment](../concepts/lighting.md#reflection-probes) says how probes capture, blend and cost.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets, input }) => {
  scene.setEnvironment(await assets.builtinEnvironment('room'));
  // The hall, and the smaller shop inside it, which wins where the boxes overlap.
  scene.createReflectionProbe({ box: { min: [-10, 0, -6], max: [10, 5, 6] }, blend: 2 });
  const shop = scene.createReflectionProbe({
    box: { min: [2, 0, -2], max: [6, 3, 2] },
    position: [4, 1.2, 0],
    blend: 0.5,
  });
  return {
    onUpdate() {
      // The shop's window display changes on a key: capture it again in a frame soon.
      if (input.wasPressed('KeyR')) shop.capture();
    },
  };
});
```

| Option | Default | What it sets |
| --- | --- | --- |
| `box` | Required | `{ min, max }`: the box that the probe lights, from its corner of least x, y and z to the opposite one, in meters in the world |
| `position` | The box's center | The point that the probe captures the scene from |
| `blend` | 1 | How far beyond the box's sides the probe fades out, in meters. The probe lights its whole box. 0 gives a hard edge |
| `intensity` | 1 | The factor of the probe's light |
| `boxProjection` | true | Reflections meet the box's sides. false reads the probe as light from far away |
| `refresh` | `'once'` | `'once'` captures when the probe is made or moved, and on `probe.capture()`. `'always'` captures again and again, one probe a frame in turns |
| `layers` | The default layer | The layers of the objects that the captures draw |
| `priority` | 0 | Where boxes overlap, the higher priority wins, then the smaller box |

`probe.set(options)` sets every option again. A new position or new layers capture again. `probe.capture()` captures again in a frame soon after the call, as after an object around the probe moved. The surfaces in its box read the new map from that frame.

Without a call, a probe that refreshes once keeps its last map.

`probe.destroy()` removes the probe. Its box takes the light of other probes or of the environment from the next frame.

A scene has at most 16 probes, and their captures take 6 of the 32 views that the scene and its [passes](render.md) share. A scene past either limit throws [E1430](../errors/E1430.md). Each view reads at most 8 probes whose boxes it sees: the highest priority first, then the smallest box. An option that probes do not take, or a call on a probe that was destroyed, throws one of the codes in [Errors](#errors).

The [probe module](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/probes.ts) holds it.

## Fog

`setFog` covers every object in fog that thickens with its distance from the camera. The distance is the straight line from the camera to the point, so an object keeps its fog as the camera turns. A curve sets how the fog thickens:

- `'exponential'`, the default: an even haze. An object at distance d takes the fog color by a factor of 1 - exp(-density × d).
- `'exp2'`: thicker with the square of the distance, 1 - exp(-(density × d)²).
- `'linear'`: clear up to `near`, and hides objects from `far`, with a smooth change between them.

The fog can also thin with height, as mist lies in a valley, and glow toward the main directional light. `setFog(null)` removes the fog. The call allocates nothing, so a sketch can change the fog in every frame. The engine's allocation benchmark checks it, the volumetric fog included.

```ts
scene.setBackground('#b8c4d0');
scene.setFog({ color: '#b8c4d0', density: 0.04 });
// Mist on the ground that thins upward:
scene.setFog({ color: '#b8c4d0', density: 0.1, height: 0, heightFalloff: 0.5 });
// A low sun that lights the haze around it:
scene.setFog({ color: '#b8c4d0', density: 0.04, sunGlow: 1.5 });
```

| Option | Curves | Default | What it sets |
| --- | --- | --- | --- |
| `color` | All | none | The fog's color, in any form that `setBackground` takes |
| `curve` | All | `'exponential'` | How the fog thickens: `'exponential'`, `'exp2'` or `'linear'` |
| `density` | Exponential and exp2 | 0.01 | How fast the fog thickens, 0 or more. At 0.01, exponential fog hides about two thirds of an object 100 units away |
| `near` | Linear | 1 | The distance where the fog starts |
| `far` | Linear | 1000 | The distance from which the fog hides every object. It must be above `near` |
| `height` | All | 0 | The height where the fog has its `density`, or its `near` and `far` |
| `heightFalloff` | All | 0 | How fast the fog thins with height, 0 or more. The fog's density falls to about a third every 1 / `heightFalloff` units up, and grows below `height`. 0 keeps the fog the same at every height |
| `sunGlow` | All | 0 | How much of the main directional light the fog scatters toward the camera, 0 or more. Fog toward that light glows in its color |
| `sunGlowExponent` | All | 8 | How tightly the glow gathers around the light's direction, above 0. Higher values make a smaller glow |
| `background` | All | 0 | How much of the fog the sky and the background take, from 0 to 1. At 1 they take the fog of a surface at the camera's far plane, so the haze over the land continues over the sky it meets; 0 leaves them unfogged |

Height fog sums the fog along each line of sight. A view down into the mist then sees thick fog, and a view up sees clear air. The sun glow takes the color and the intensity of the scene's main directional light, so it follows the light as it moves. Shadows do not block the glow.

`background` mixes the scene's fog into the sky and the background, as if they stood at the camera's far plane. The haze over the land then runs on over the sky it meets, so a scene needs no haze sheet. It runs from 0 to 1 and defaults to 0.

At 0 the background takes no fog, and the background's color or the scene's own sheets must blend the edge; [Where the land ends](../concepts/lighting.md#where-the-land-ends) says how. A material created with `fog: false` keeps its color at every distance, as [Materials](materials.md#options-fixed-at-creation) says.

The engine mixes the fog into each pixel as it shades the pixel, before the tone mapping, so fog adds almost no work. The fog applies from the next frame. The `null3d::fog` module of the [shader library](../shaders/library.md#null3dfog) holds the same formulas for WGSL shaders, and the [fog module](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/fog.ts) holds the engine's own code, with its curves in [fog.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/fog.wgsl).

### Volumetric fog

With `volumetric`, the main directional light and the point and spot lights light the fog through their shadows. A low sun's light falls between trees in rays, and each lamp casts a glowing cone. `volumetric: true` takes the defaults.

```ts
scene.setFog({
  color: '#56606e',
  density: 0.03,
  heightFalloff: 0.1,
  sunGlow: 0.8,
  volumetric: { intensity: 2, anisotropy: 0.7, distance: 60 },
});
```

| Option | Default | What it sets |
| --- | --- | --- |
| `intensity` | 1 | How much of the lights' light the fog scatters toward the camera, 0 or more. At 1 it scatters as much as its density gives. Raise it for bolder rays |
| `anisotropy` | 0.6 | How much light the fog scatters forward, from -0.95 to 0.95. At 0 it scatters light evenly in every direction. Values toward 0.95 gather the light around the lights, as haze around a low sun does |
| `distance` | 100 | How far along the view the lit fog reaches, above 0. A shorter reach gives finer rays near the camera |

The lit fog takes the fog's `density` and `heightFalloff`, so it lights the same air that dims the objects. It takes `density` with every curve, the linear one too. While it draws, its own light of the sun replaces `sunGlow`, with the shadows. Past its `distance`, the fog still scatters the sun's light, without shadows, so no edge shows.

The lit fog needs HDR color. In WebGPU's compatibility mode with MSAA, turning it on moves the engine to HDR color with FXAA, as bloom does, once `fogSlices` is above 0. On a device with no HDR target, the fog keeps its sun glow. The quality setting `fogSlices` sets its detail: 32 slices on Medium, 64 on High and 96 on Ultra.

On Low it is 0, so phones draw the fog with its sun glow at no cost.

Surfaces that blend or let light through, such as water and glass, take the lit fog of the whole line of sight to the opaque surface behind them. [Lighting and environment](../concepts/lighting.md#volumetric-fog) says how it works and what it costs.

## Time of day

`timeOfDay(hours)` works out the settings of a time of day. They are the sky, the main light (the sun, or the moon at night), the fog's color and glow, an ambient light, the sky's intensity and the exposure. It takes an hour from 0 to 24, or a preset: `'afternoon'`, `'goldenHour'`, `'blueHour'` or `'night'`.

It returns plain values, which the sketch applies to its own objects. Pass its exposure to `post.set({ exposure })`, or set one of your own. At dusk and at night the default exposure shows the scene several times too dark.

A second argument takes `heading` and `noonElevation`. `heading` turns the sun's path about the up axis. `noonElevation` is the noon sun's height in radians, π/3 by default.

At night the sky is lit from the moon's place, a navy blue, and the sky's sun disc draws the moon. As night falls the sunset's sky fades straight into the moon's sky.

```ts
import { defineSketch, timeOfDay } from '@null3d/engine';

export default defineSketch(async ({ scene, assets, post }) => {
  const day = timeOfDay('afternoon');
  scene.setBackground({ sky: day.sky }, { intensity: day.skyIntensity });
  scene.setEnvironment(await assets.skyEnvironment(), { intensity: day.skyIntensity });
  scene.createDirectionalLight(day.light);
  scene.setFog({ color: day.fog.color, density: 0.01, sunGlow: day.fog.sunGlow });
  post.set({ exposure: day.exposure });
  return {};
});
```

With `{ model: 'physical' }`, the light, the ambient light and the exposure match the physical sky, and `day.atmosphere` holds its sun, its moon and its stars. The exposure then follows the sky's light, as an eye adapts: it rises through dusk and settles at night. The moon gives its most light at midnight, where it stands highest, and fades as it sinks toward dusk and dawn.

```ts
import { defineSketch, timeOfDay } from '@null3d/engine';

export default defineSketch(async ({ scene, assets, post }) => {
  const day = timeOfDay('goldenHour', { model: 'physical' });
  scene.setBackground({ atmosphere: { ...day.atmosphere, cloudCoverage: 0.3 } });
  scene.setEnvironment(await assets.skyEnvironment());
  scene.createDirectionalLight(day.light);
  post.set({ exposure: day.exposure });
  return {};
});
```

A third argument is an object that the call fills, in place of making one: `timeOfDay(hour, {}, day)` writes the new settings into `day`, so a day cycle that moves the time in every frame makes no settings object and no arrays of its own.

<details>
<summary>Technical details: what the per-frame calls allocate</summary>

The browser still makes an object of each fraction that one step of the sky model hands to another step that it has not inlined, as it does in any code of this size. The engine's allocation benchmark, [bench/allocation.ts](https://github.com/null3d-engine/null3d/blob/main/bench/allocation.ts), measures both.

</details>

`emptyTimeOfDay()` makes the first such object. The [atmosphere demo](https://github.com/null3d-engine/null3d/tree/main/examples/atmosphere) passes one and moves the hour with the pointer.

[Lighting and environment](../concepts/lighting.md#time-of-day) explains each value, the presets and the sun's path, and the [time-of-day module](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/time-of-day.ts) makes the values. A value that is not a finite number, or an unknown preset, throws a `RangeError`. The [time of day demo](https://github.com/null3d-engine/null3d/tree/main/examples/time-of-day) passes a whole day over a lighthouse in 40 seconds, and lights its windows and its lamp at dusk.

## Lights

Each light is an object, so a scene can hold many, and each call creates another. Without lights, standard materials draw black. [Lights](lights.md) covers each kind, and which of them light surfaces.

## Decals

A decal is a mesh of `geometry.box()` with a `materials.decal` material, which projects its look onto the opaque surfaces in the box ([Decals](materials.md#decals)). `scene.setDecalLayers(mask)` sets the layers whose objects decals mark, as [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) holds it. An object that is also on a layer outside the mask shows no decals ([Objects that show no decals](materials.md#objects-that-show-no-decals)). The default is every layer.

## Drawing every mesh with one material

`scene.overrideMaterial = material` draws every mesh and instance batch of the main pass with that material, in place of each object's own, as [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) holds it. Each object keeps its mesh, its place and its instances. A batch draws all of its rows with the override. Set the property to `null` to draw each object with its own material again.

Sprites, points, lines and particle systems keep their own materials. The shadow maps also keep each object's material, so a masked object still cuts its shadow. A sprite, point or line material throws E1224.

The change reaches the frame after the call, and that frame rebuilds the engine's draw tables. After that the override adds no draw call and no pipeline beyond the materials it replaces. For the built-in debug views, use `debug.view` instead.

## When changes take effect

Creating an object, `destroy`, `setParent`, `setVisible`, `setLayers` and `setDynamic` change the structure of the scene, and so do the mesh setters that queue a change: `setMaterial`, `setMesh`, `setCastShadows`, `setReceiveShadows`, `setRenderOrder`, `setFrustumCulled`, `setOutlined`, `setOccluder`, `setLevelBias` and `setDrawRange`, and so does `setBounds`. The engine queues these changes and applies them after `onUpdate` returns, before it updates transforms and draws. The frame drawn after the call shows the change. Some of them make the engine rebuild its draw tables, as the [performance guide](../guides/performance.md#objects-during-play) lists.

[scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) queues them, and the core applies them in [lib.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-wasm/src/lib.rs).

Values that the engine computes, such as the result of `getWorldPosition`, come from the engine's last transform update. In `onUpdate` they come from the previous frame. `onLateUpdate` sees this frame's values; [Sketch API](sketch.md#when-changes-show) gives its timing rules.

When the engine cannot apply a change, such as a parent loop (E1104), it skips that change and logs the error to the console. The rest of the queue still applies.

## Warm-up

The GPU draws each kind of object with a pipeline, which takes time to build. The first frame waits until its pipelines are built. After that, an object whose pipeline is still building draws nothing until it is built. A warm-up, `await scene.warmUp()`, resolves once every pipeline that the scene needs is built, hidden objects included.

So create a later loading stage hidden, warm up, then show it. [Loading screens and warm-up](../guides/loading-screens.md) shows the pattern.

## Instance batches

An instance batch is one object that draws many copies of one mesh with one material. Its rows live in typed arrays that sketch code writes directly, with no call per row. A static batch, the default, uploads the rows you mark with `markDirty`. A batch created with `dynamic: true` uploads every row in every frame.

Every row of a batch shares the batch's layers, which the `layers` option and `setLayers(mask)` set, as [Render layers](../concepts/render-layers.md) explains. Rows are relative to the batch's `origin`, which keeps rows precise far from the world's origin: [Batch origins](../concepts/large-worlds.md#batch-origins). An add-on whose rows arrive in chunks stores each chunk once with `batch.createChunkRows()`, which packs the chosen rows in the engine's core: [Rows that arrive in chunks](../concepts/instances.md#rows-that-arrive-in-chunks). [Instances and batching](../concepts/instances.md) explains batches in full.

## Limits

- A scene starts with room for 1,023 objects: groups, meshes, cameras and lights together. The start is small because a scene that does not need the room saves 6.2 to 6.5 MB of engine memory. When it needs more, it grows on its own. It doubles its room at the start of a frame once it is three quarters full. A create call that finds it full doubles it at once. A destroyed object frees its place when the frame applies the change. [lib.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-wasm/src/lib.rs) holds the capacity and its growth.
- Each growth copies the scene's tables, about 267 bytes per object, in one short pause. A scene that knows its size can start with room for every object, with the `expectedObjects` option of [`createEngine`](engine.md#options), and never grows during play.
- A scene holds up to 1,048,575 objects, the most that a handle can name. Past that, a create call throws E1102. A growth that the engine's memory cannot hold throws E1109. Each place counts toward the objects and instance rows that the GPU draws (`engine.capabilities.maxInstances`), and a growth past that limit throws E1501.
- The rows of an instance batch take none of those places. Batches have [their own limit](../concepts/instances.md#limits).
- The queue holds up to 65,536 changes between two frames, as [runner.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/runner.ts) and [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) set it. One more throws E1102. A group, camera or light takes one change, and a mesh two. A layers mask other than the default, morph targets, a render order or a level bias takes one more each. So one frame, or the part of a setup before its first query, creates at most about 32,000 meshes. Spread a larger build over several frames.
- Each copy of a model with clips or skins takes a place in the animation table, and its joints take places too, which [animation.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/animation.ts) and [skinning.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/skinning.rs) hold. The table starts with room for 1,024 animated objects and 65,536 joints. When a copy does not fit, it doubles what it lacks, in one short pause that copies the table. It holds up to 1,048,576 joints in all.
- That is the most that the joint texture holds on every WebGL2 device: about 24,000 copies of a character of 43 joints. A copy past that throws E1102, and a growth that the engine's memory cannot hold throws E1109. Either way, `instantiate` or `clone` then creates no part of the copy.

## Errors

| Code | Cause |
| --- | --- |
| [E1101](../errors/E1101.md) | A call on an object, background, environment or probe that was destroyed. |
| [E1102](../errors/E1102.md) | A scene past its object, change-queue, animation-table or batch-table limit, or a copy that does not fit. |
| [E1103](../errors/E1103.md) | A mesh, material or model that another engine made, or a parent from another engine. |
| [E1104](../errors/E1104.md) | A parent loop: `setParent` given the object itself or one of its descendants. Development builds throw for a self-parent; release builds skip and log it, as a queued loop. |
| [E1108](../errors/E1108.md) | A number out of its range, such as a negative blend or intensity, or a box whose `min` is not below its `max`. Development builds throw it. |
| [E1109](../errors/E1109.md) | The engine's memory cannot hold a growth. |
| [E1112](../errors/E1112.md) | A `clone` of a spot light whose map comes from a texture that `texture.destroy()` destroyed. The copy keeps its color, and the next frame reports it. |
| [E1203](../errors/E1203.md) | A number that is not finite. Development builds throw it. |
| [E1204](../errors/E1204.md) | A color that `setBackground` or `setFog` cannot read. |
| [E1207](../errors/E1207.md) | A layers mask that is not a 32-bit layer mask ([Render layers](../concepts/render-layers.md)). |
| [E1213](../errors/E1213.md) | A value that a call does not take, such as a background option on the wrong kind of background, a value that is not an environment, a camera or rectangle that a view does not take, or a probe option that probes do not take. Development builds throw it. |
| [E1215](../errors/E1215.md) | WGSL that the call cannot draw with, such as `setSkyLayer` given a module that the null3D Vite plugin did not compile. |
| [E1222](../errors/E1222.md) | A light-probe texture that is not a 3D texture. |
| [E1223](../errors/E1223.md) | A sky layer description that the call cannot take. |
| [E1224](../errors/E1224.md) | The material override set to a sprite, point or line material. |
| [E1417](../errors/E1417.md) | `createInstances(prefab, ...)` on a model with no meshes or with instancing of its own. |
| [E1430](../errors/E1430.md) | Past the scene's limit of 16 reflection probes. |
| [E1501](../errors/E1501.md) | Past the scene's limit of objects and instance rows, or of views. A `clone` of a light whose picture finds no free place also reports it at the next frame, and the copy keeps its color. |

## Related pages

- [Objects and transforms](objects.md): the calls that every object has.
- [Handles and objects](../concepts/handles.md): how objects keep their data in the engine's memory.
- [Static and dynamic objects](../concepts/static-dynamic.md): what the `dynamic` option changes.
- [Materials](materials.md) and [Geometry](geometry.md): what a mesh draws.
- [Loading screens and warm-up](../guides/loading-screens.md): waiting for the scene's pipelines.
- [Assets and prefabs](../concepts/assets.md): models from glTF files, and what a prefab shares.
- [Lighting and environment](../concepts/lighting.md#environment-maps): how an environment lights the scene.
- [The physical sky](https://github.com/null3d-engine/null3d/tree/main/examples/atmosphere): a day over a valley of ridges under the physical sky.
- [The cookbook](../cookbook/index.md#a-sky-with-a-moving-sun-and-fog): a recipe for a moving sun, fog and the sky.
- [Sky layers](https://github.com/null3d-engine/null3d/tree/main/examples/aurora): curtains of green and violet light over a frozen lake.
- [Multiple views](https://github.com/null3d-engine/null3d/tree/main/examples/multiple-views): one scene drawn from two cameras in the same frame.
- [Reflection probes](https://github.com/null3d-engine/null3d/tree/main/examples/reflection-probes): two rooms over one polished floor, each with a probe.
- [Volumetric fog](https://github.com/null3d-engine/null3d/tree/main/examples/light-shafts): sun rays and lantern cones in a pine wood at dusk.
- [The environment](https://github.com/null3d-engine/null3d/tree/main/examples/environment): spheres lit by an HDR file, an EXR file and the built-in room.
- [Instance batches](https://github.com/null3d-engine/null3d/tree/main/examples/instances): 100,000 columns in one batch at golden hour.
- [Decals](https://github.com/null3d-engine/null3d/tree/main/examples/decals): road paint, posters and stains projected onto a street.
- [The material override](https://github.com/null3d-engine/null3d/tree/main/examples/objects): the Look button draws the whole stage in one material.

## API reference

[The API reference](reference/scene.md) lists every export of this page with its type and description. The engine's doc comments make it.
