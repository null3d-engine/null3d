---
id: api/scene
title: Scene
summary: "Creating objects; models and copies; find; multiple views of one scene; the active camera; the material override; capsule shadows; the lighting report and check; warmUp."
---

# Scene

The scene holds everything the engine draws: the objects, the camera that the canvas shows and the lights. A sketch gets it as `scene` in its setup function, and creates everything through it. Wrong options throw one of the codes in [Errors](#errors).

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
| `createReflectionProbe(options)` | A `ReflectionProbe` that lights the surfaces inside its box with the scene around a point: [Reflection probes](environment.md#reflection-probes) |
| `createSprites(options)` | A batch of camera-facing quads, after an `await`: [Sprites](sprites.md) |
| `createPoints(options)` | A batch of points, after an `await`: [Points](points.md) |
| `createLines(options)` | A batch of wide lines, after an `await`: [Lines](lines.md) |
| `createParticleBuffer(options)` | A `ParticleBuffer`, a table of particles that the GPU moves, after an `await`. The [particles add-on](particles.md)'s emitters fill it: [The particle buffer](../concepts/particle-buffer.md) |
| `addFeatureDraw(description, options)` | A draw that an add-on's feature description declares, after an `await`: [Add-on feature draws](feature-draws.md) |
| `addFeatureInstances(description, options)` | A draw of many copies of one shape that an add-on's feature description declares, after an `await`: [Add-on feature draws](feature-draws.md#many-copies-of-one-shape) |
| `addComputeInstances(description, options)` | A draw of instances from the add-on's own GPU buffer, after an `await`: [Add-on instance draws](feature-instances.md) |
| `createVertexDraw(options)` | A draw of a custom material over a vertex count, with no mesh data: [Draws from a vertex count](vertex-draws.md) |
| `createGroundCover(options)` | A `GroundCover`: it draws nothing, and tells the engine which water your own ground hides, so the water's reflection rests: [Reflections out of sight](render.md#reflections-out-of-sight) |

Groups, meshes, cameras and lights take the same object options: `name`, `position`, `rotation`, `scale`, `parent`, `dynamic` and `layers`. [Objects and transforms](objects.md) describes them.

`createMesh` also takes `castShadows` and `receiveShadows`, which [Shadows](../concepts/shadows.md) explains. It takes `occluder` too, which [Culling](../concepts/culling.md) explains. `createInstances` takes `colors: true` and `values: true` for a color and four values per row: [Instances and batching](../concepts/instances.md).

Meshes come from `geometry` and materials from `materials` in the sketch context. One mesh and one material can serve any number of objects. The calls live in the [scene module](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

## Models and copies

`scene.instantiate(prefab, options)` creates the objects of a model that [`assets.loadGltf`](assets.md#gltf-models) loaded. It returns a `PrefabInstance`: a group that holds the copy of the file's nodes. The `options` place that group as they place any object. Every copy shares the model's meshes, materials and textures, so a second copy costs only its objects.

The call is in [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) and [prefab.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/prefab.ts).

The [glTF models demo](https://github.com/null3d-engine/null3d/tree/main/examples/gltf-model) loads a model with `assets.loadGltf` and places it with `scene.instantiate`; the [character demo](https://github.com/null3d-engine/null3d/tree/main/examples/character) copies one with animators.

`castShadows` and `receiveShadows` apply to every mesh of the copy, and to every row of the instance batches of nodes with instancing of their own. The `layers` option puts every object of the copy and every row of its instance batches on its mask. The engine reserves the places of all the copy's objects with one call, and queues their changes as one batch. So no frame shows part of a copy.

The instance batches of nodes with instancing of their own, in `copy.batches`, take their place in the world when the copy is made. They do not follow the group. To move them, write their rows again and call `markDirty`, or make a new copy.

`copy.setVisible(false)` hides the whole copy: its group, every object that the copy holds, and the rows of its instance batches. Each batch keeps the row count that it drew with, and `copy.setVisible(true)` draws that count again.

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

The settings include each mesh's draw range and each light's picture. A copied picture shares its source's place among the [light pictures](lights.md#spot-light-maps), so it takes none of the 32 places. The handlers that `on` added and the animations that `scene.animateProperty` started stay with the source. A copy of a directional light names the source's object as its hero shadow, even when `clone` copies that object too.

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

## The camera

The canvas shows the scene from the active camera, which `setActiveCamera` picks. It can be either kind of camera, and [Cameras](cameras.md) covers both lenses. Until you pick a camera, the canvas shows only the background, which [Sky, environment and fog](environment.md#the-background) covers.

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

## Lights

Each light is an object, so a scene can hold many, and each call creates another. Without lights, standard materials draw black. [Lights](lights.md) covers each kind, and which of them light surfaces.

## Decals

A decal is a mesh of `geometry.box()` with a `materials.decal` material, which projects its look onto the opaque surfaces in the box ([Decals](materials.md#decals)). `scene.setDecalLayers(mask)` sets the layers whose objects decals mark, as [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) holds it. An object that is also on a layer outside the mask shows no decals ([Objects that show no decals](materials.md#objects-that-show-no-decals)). The default is every layer.

## Capsule shadows

`scene.setCapsuleShadows(capsules, count)` gives the scene capsules whose soft shadows darken the ambient light on the ground and on walls near them. A person who stands in shade then has a dark patch at the feet ([Capsule shadows](../concepts/post-processing.md#capsule-shadows)).

`capsules` holds seven numbers for each capsule, in meters: the two ends of its segment in world space, `ax, ay, az, bx, by, bz`, then its radius. The ends are the centers of the capsule's two end balls. For a standing person, put the lower end one radius above the ground, so the ball rests on the ground around the feet. Put the upper end one radius below the top of the head.

`count` is how many of the array's capsules draw, all of them by default. Each call replaces the capsules. So a sketch fills one typed array of its own in each frame, and the call allocates nothing. Null or a count of 0 removes them. Leave out people far from the camera, whose patch covers a few pixels.

```ts
const capsules = new Float32Array(18 * 7);
// Each frame: write the two ends and the radius of each person's capsule.
scene.setCapsuleShadows(capsules, people);
```

`scene.setCapsuleShadowStrength(strength)` sets how much of the ambient light a capsule hides at most, from 0 to 1. It starts at 0.6 and stays until another call sets it. At 0 the shadows turn off. While ambient occlusion is on, its `ao.intensity` scales the patch as well.

The shadows draw on every quality preset, with or without ambient occlusion. They stay off on a device without float render targets. They also stay off where the page's [`leaveOut`](../guides/start-time.md) names `'screen_light'`, and a development build then throws [E1449](../errors/E1449.md).

## Drawing every mesh with one material

`scene.overrideMaterial = material` draws every mesh and instance batch of the main pass with that material, in place of each object's own, as [scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts) holds it. Each object keeps its mesh, its place and its instances. A batch draws all of its rows with the override. Set the property to `null` to draw each object with its own material again.

Sprites, points, lines and particle systems keep their own materials. The shadow maps also keep each object's material, so a masked object still cuts its shadow. A sprite, point or line material throws E1224.

The change reaches the frame after the call, and that frame rebuilds the engine's draw tables. After that the override adds no draw call and no pipeline beyond the materials it replaces. For the built-in debug views, use `debug.view` instead.

## The lighting report

`scene.lightingReport()` lists every mesh that the scene draws, with the paths by which light reaches it. A mesh with no path draws black, and the report finds it before a frame shows it.

The call returns a promise. Its first call downloads the report's rules, which every build has, and later calls reuse them. The report reads the values that the sketch set, so every build gives the same report. The call allocates, so call it in a test, a setup or a debug panel, and not in each frame.

The report holds:

- `environment`: whether the scene has an environment, and its intensity.
- `reflectionProbes`: the number of reflection probes that light the scene.
- `probeGrid`: whether the scene has a light probe grid, its intensity and its `environmentWeight`.
- `materials`: each material that draws a listed mesh. An entry gives the material's name, its kind, its meshes and its light map, with the map's address, `uvSet`, intensity, bake scale and direction. It also gives `envIntensity`, `environmentDiffuse`, `probeReflections`, the metalness, the roughness, the emissive strength and the transparency.
- `meshes`: each mesh object and each part of an instance batch, hidden or not. An entry gives its name, material, light paths and light map's address, whether it is visible, and the lights that reach it.
- `warnings`: W1443, W1446 and W1447 for each visible mesh or light that raises them, each with a message that names it. W1447 names a shadow-casting spot or point light that stands within 1 world unit of a large surface that receives shadows. The gap is measured to the mesh's world bounding sphere, and a light inside those bounds is not named.

A material's name is the `name` option of its create call, or the model file's name for it. A material without a name shows as `material <n>`, with its number among the engine's materials ([Material names](materials.md#material-names)).

A light map's address is the file that `assets.loadLightMap` loaded. Textures have no names, so a light map that no file load made has no address. A destroyed light map does not count.

A mesh is visible when neither it nor a parent is hidden, and a camera draws one of its layers. Its mesh must also have the vertex attributes that its material reads.

### Light paths

A path counts only where it reaches a part of the material that carries its color. A material has a diffuse part when its color is above black, and its metalness is below 1 or a metalness map can lower it. It has a colored reflection when its color is above black and its metalness is above 0. A dielectric's reflection takes no color of its own, so it is not a path.

| Path | Where the light comes from |
| --- | --- |
| `lightMap` | The material's light map, at an intensity above 0, on a diffuse part. The mesh needs texture coordinates. A mesh with only its first set reads a map of the second set at its first, and W1443 names it. |
| `emissive` | The material's emissive color, at an emissive intensity above 0. |
| `environment` | The scene's environment, at an intensity above 0, on a material whose `envIntensity` is above 0. It lights a colored reflection, and a diffuse part whose `environmentDiffuse` is not false. |
| `probeGrid` | The scene's light probe grid, at an intensity and an `environmentWeight` above 0, on a diffuse part whose `environmentDiffuse` is not false. The material's `envIntensity` does not scale it. |
| `reflectionProbe` | A reflection probe whose box, grown by its blend, meets the mesh's bounds. It lights as the environment does, on a material whose `probeReflections` is not false. A decal takes none. |
| `directLights` | A scene light with an intensity above 0 and a color above black, in the view of a camera that draws the mesh. An ambient or hemisphere light counts only on a diffuse part. |
| `transmission` | The material lets light through from the scene behind it. |
| `unlit` | An unlit material, which draws its color as it is. |
| `custom` | A custom material, whose own WGSL decides its light. |

A metal takes no light from a light map, a probe grid or an ambient light. So a metal under a light map alone draws black: give it an environment or a reflection probe. A material with `environmentDiffuse: false` drops the diffuse light of the environment, the reflection probes and the probe grid. A dielectric with that option and no other path draws black.

The probe grid's `environmentWeight` is the share of the environment's diffuse light that the grid takes. At 1, the environment gives a diffuse part no light. Every lit standard material reads the grid, whatever else its surface draws: a rectangle or tube light in the scene, transmission, weighted blending, a clear coat or sheen, or a bump, displacement or parallax map.

A view draws the first four directional lights that share a layer with it, in the order of their creation. A dark light still takes its place among the four. A point, spot, rectangle or tube light counts where its range meets the mesh's bounds, and on every row of an instance batch. A light reaches a mesh only when a camera that draws the mesh shares a layer with the light, as [Render layers](../concepts/render-layers.md) explains.

The rules judge places as the last transform update left them. They do not judge shadows, a spot light's cone or an area light's face. So a path is the least that a lit mesh needs, and a mesh with a path can still draw dark. A material whose color is black carries no color, and a shadow catcher draws none of its own, so neither raises W1446.

The check also names a spot or point light that casts shadows within 1 world unit of a large mesh that receives shadows (W1447). That is 1 m in a scene in meters, as [Scene units](../concepts/shadows.md#scene-units) explains.

The gap is measured to the mesh's world bounding sphere, so its bounds must reach at least as far as the light stands from them. A light that lies inside those bounds has no measured gap and is not named. A camera that draws the mesh must share a layer with the light, as the engine asks before it lights the mesh. The light's tile then covers that surface at a scale where the surface can shadow itself, and `?view=shadows-local` shows the result.

Raising the light's `bias` and `normalBias`, or moving it further away, clears it. The check judges mesh objects, not the rows of an instance batch, which have no bounds of their own. Moving a light or a mesh does not run the check; the report judges places again when it is called.

A test can assert the rules of its own scene from the report. This one checks a light-mapped page. The page keeps an environment, each metal takes its light, each dielectric has an `envIntensity` of 0, and no visible mesh draws black:

```ts
const report = await scene.lightingReport();
expect(report.environment.on).toBe(true);
for (const material of report.materials) expect(material.envIntensity > 0).toBe(material.metalness === 1);
expect(report.meshes.filter((mesh) => mesh.visible && mesh.paths.length === 0)).toEqual([]);
```

In a development build, the inspector's `lighting` call gives the same report: `await engine.inspect?.('lighting')`. A release build has no inspector, so a test there asks the sketch for the report through [messages](page.md):

```ts
// sketch.ts
page.onMessage(async (name) => {
  if (name === 'lighting') page.post('lighting', await scene.lightingReport());
});

// The test, on the page
const report = new Promise((resolve) => engine.onSketchMessage((name, data) => name === 'lighting' && resolve(data)));
engine.postToSketch('lighting');
```

### The lighting check

The `lightingCheck` option of [`defineSketch`](sketch.md#options) applies the same rules while the sketch runs. The check runs when the setup ends, before the first frame. It runs again before the next frame after a change that can move a path. Such a change is to a mesh, a material, a light, a camera, a probe, the environment or a batch's count of rows.

Moving a mesh or a light does not run the check. The check judges places when it runs, and `scene.lightingReport()` judges them again whenever a test asks. A frame with no change compares two counts and the length of a list.

| Value | What the check does |
| --- | --- |
| `'warn'`, the default | A development build warns once for each mesh or light, and for each cause. A release build checks nothing, and downloads none of the rules. |
| `'error'` | Every build throws E1439, which names the mesh or the light, the material of a mesh, and the cause. A fault when the setup ends fails the start, and a later fault reaches `onSketchError`. |
| `'off'` | The check does nothing. The report still works. |

Where the check runs, the engine downloads its rules while the setup runs. When the download fails, `'warn'` prints the cause once and skips the check, and `'error'` fails the start with [E1406](../errors/E1406.md). With `'error'`, light the scene in the setup, or wait there for the loads that light it. A light map or an environment that arrives after the setup ends leaves the first check a black mesh.

The `lightMapUvCheck` option of `assets.loadGltf` is a different check. It finds the triangles that collapse in the second set of texture coordinates of a node that draws a light map, when the model loads. The lighting check finds a mesh that has no second set, as the scene draws it.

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
| [E1101](../errors/E1101.md) | A call on an object that was destroyed. |
| [E1102](../errors/E1102.md) | A scene past its object, change-queue, animation-table or batch-table limit, or a copy that does not fit. |
| [E1103](../errors/E1103.md) | A mesh, material or model that another engine made, or a parent from another engine. |
| [E1104](../errors/E1104.md) | A parent loop: `setParent` given the object itself or one of its descendants. Development builds throw for a self-parent; release builds skip and log it, as a queued loop. |
| [E1108](../errors/E1108.md) | A number out of its range. Development builds throw it. |
| [E1109](../errors/E1109.md) | The engine's memory cannot hold a growth. |
| [E1112](../errors/E1112.md) | A `clone` of a spot light whose map comes from a texture that `texture.destroy()` destroyed. The copy keeps its color, and the next frame reports it. |
| [E1203](../errors/E1203.md) | A number that is not finite. Development builds throw it. |
| [E1207](../errors/E1207.md) | A layers mask that is not a 32-bit layer mask ([Render layers](../concepts/render-layers.md)). |
| [E1213](../errors/E1213.md) | A value that a call does not take, such as a camera or rectangle that a view does not take. Development builds throw it. |
| [E1224](../errors/E1224.md) | The material override set to a sprite, point or line material. |
| [E1417](../errors/E1417.md) | `createInstances(prefab, ...)` on a model with no meshes or with instancing of its own. |
| [E1439](../errors/E1439.md) | With `lightingCheck: 'error'`, a visible mesh that draws black or lacks the texture coordinates of its light map ([The lighting check](#the-lighting-check)). |
| [E1501](../errors/E1501.md) | Past the scene's limit of objects and instance rows, or of views. A `clone` of a light whose picture finds no free place also reports it at the next frame, and the copy keeps its color. |

## Related pages

- [Objects and transforms](objects.md): the calls that every object has.
- [Handles and objects](../concepts/handles.md): how objects keep their data in the engine's memory.
- [Static and dynamic objects](../concepts/static-dynamic.md): what the `dynamic` option changes.
- [Materials](materials.md) and [Geometry](geometry.md): what a mesh draws.
- [Loading screens and warm-up](../guides/loading-screens.md): waiting for the scene's pipelines.
- [Assets and prefabs](../concepts/assets.md): models from glTF files, and what a prefab shares.
- [Sky, fog and environment light](../concepts/environment.md): the environment, the sky, the fog and the time of day.
- [Multiple views](../guides/multiple-views.md): one scene drawn from two cameras in the same frame.
- [Instance batches](https://github.com/null3d-engine/null3d/tree/main/examples/instances): 100,000 columns in one batch at golden hour.
- [Decals](https://github.com/null3d-engine/null3d/tree/main/examples/decals): road paint, posters and stains projected onto a street.
- [The material override](https://github.com/null3d-engine/null3d/tree/main/examples/objects): the Look button draws the whole stage in one material.

## API reference

[The API reference](reference/scene.md) lists every export of this page with its type and description. The engine's doc comments make it. The `Scene` methods that set the background, the environment, the fog and the sky are documented in [Sky, environment and fog](environment.md).
