---
id: api/sketch
title: "Sketch API: defineSketch and the context"
summary: "The context object: the start data, scene, assets, materials, geometry, textures, input, time, engine, quality, post, render, page, ui, debug; the callbacks; the options, with the download list."
---

# Sketch API: defineSketch and the context

In null3D, a 3D scene is called a sketch. A sketch module builds the scene and updates it every frame, and its default export is `defineSketch(setup)`. The engine loads the module, calls `setup` once with the sketch's context, and then calls the callbacks that `setup` returns. The engine defines a sketch in [define-sketch.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/define-sketch.ts).

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials, input, page }) => {
  const camera = scene.createPerspectiveCamera({ position: [0, 2, 6], target: [0, 0, 0] });
  scene.setActiveCamera(camera);
  scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3 });
  const ball = scene.createMesh({
    mesh: geometry.sphere({ radius: 0.5 }),
    material: materials.standard({ color: '#4a8cff' }),
    dynamic: true, // it moves in most frames
  });
  page.post('ready');

  let x = 0;
  return {
    onUpdate(dt) {
      if (input.isDown('ArrowLeft')) x -= 3 * dt;
      if (input.isDown('ArrowRight')) x += 3 * dt;
      ball.setPosition(x, 0, 0);
    },
  };
});
```

## Where the sketch runs

The page passes the module's address to `createEngine`, and the engine loads the module in the sketch worker. The sketch worker has no `document` and no `window`, so the page keeps the HTML and the two sides talk through [messages](page.md). On a page without cross-origin isolation, the engine runs the sketch on the page's own thread, with the same API ([Hosting and cross-origin isolation](../getting-started/hosting.md)). The [hold mode demo](https://github.com/null3d-engine/null3d/tree/main/examples/hold-mode) runs the same sketch with a held frame.

Code at the top of the module can run before the engine has started, so it must not call the engine ([E1403](../errors/E1403.md)).

A module whose default export is not `defineSketch(...)` fails the start with [E1401](../errors/E1401.md). A module that does not load fails it with [E1410](../errors/E1410.md): the module did not download, or its code threw an error while it loaded. The engine imports a module that does not load once more, after a short wait, so a short break in the network does not fail the start.

<details>
<summary>Technical details: how the engine loads the module</summary>

The console notes the second import. Only a second failure gives E1410, with the first failure's reason. Code at the top of the module runs once, when the module loads, before the engine calls `setup`. The engine loads the module while it downloads its core, in the sketch worker or, in the single-threaded build, on the page. So the module's own imports and its top-level code take no time of their own on a slow network. Code there can also run when the start fails.

Work there must not need the engine. Every call that makes scene data goes through the setup's context. Work that needs no engine, such as a large table that the first view reads, can run there and overlap the download.

In hold mode, a replay and a recording, the engine loads the module only after it has started and seeded the thread's random numbers. There, code at the top of the module draws the same numbers from `Math.random` on every run ([Testing](../guides/testing.md#hold-mode)).

</details>

## The setup function

The engine calls `setup` once, with the context, before the first frame. `setup` returns the callbacks, or nothing when the sketch needs no frame callback. It can also be `async` and return them through a promise, for example to await data first. The first frame waits for the promise, and `createEngine` resolves only after it. [define-sketch.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/define-sketch.ts) holds the setup's type and the context.

The setup reads the page's start data as `ctx.data`. It holds what the page knows before the scene starts, such as the section that its address names. With `defineSketch<Data>(setup)`, its type is `Data | undefined`. It is `undefined` when the page passes no `sketchData`. [Start data](page.md#start-data) shows both sides. The setup runs in the sketch worker, where `window` and `document` do not exist, so the page reads its query string and passes it here.

An error that `setup` throws ends the start: `createEngine` rejects with it. An engine error keeps its code, such as [E1204](../errors/E1204.md) for a color the engine cannot read. Any other error arrives as [E1405](../errors/E1405.md), with its message, in every build.

## The callbacks

Each frame runs the callbacks in this order, and each callback is optional. [runner.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/runner.ts) runs the order, and [define-sketch.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/define-sketch.ts) holds the callbacks' types:

| Callback | When it runs | Use it for |
| --- | --- | --- |
| `onFixedUpdate(step)` | Once for each fixed step that falls due, so 0 or more times per frame, before `onUpdate` | Simulation that must step the same at any frame rate, such as physics |
| `onUpdate(dt)` | Once per frame, before the engine updates transforms | Input, movement and game logic |
| `onLateUpdate(dt)` | Once per frame, after the engine updates transforms and before it culls and draws | Cameras that follow objects, and other code that needs the frame's world positions |

`step` is the length of a fixed step in seconds, 1/60 at the default rate. `dt` is the frame's step in seconds, the same value as `time.dt`. It is 0 in the first frame and after a pause, and it is never longer than a quarter second. [Time](time.md) gives the details.

`onDestroy()` runs once when the engine stops, on the sketch's thread, before its workers stop. It also runs when the page swaps the scene with `engine.swapScene`. Remove the timers, event listeners and message handlers that the sketch added outside the engine there. After it, every call to the engine fails with [E1420](../errors/E1420.md).

## When changes show

Setters take effect at once. Changes that `onFixedUpdate` and `onUpdate` make show in the frame that the engine draws next. Creating, destroying and reparenting objects take effect when the engine processes the frame, after `onUpdate` returns ([Scene](scene.md#when-changes-take-effect)).

In `onLateUpdate`, world positions already hold the frame's changes, so `getWorldPosition` gives the place where the frame draws an object. Setters that `onLateUpdate` calls also show in the same frame. Before it culls and draws, the engine updates the objects that they move and the objects below them. A camera that follows an object there does not lag a frame behind it.

The engine runs this second update only for a sketch with `onLateUpdate`, and then only for the objects that it moved and the objects below them. Structural changes that `onLateUpdate` makes, such as creating an object, take effect in the next frame.

## The context

The context's type is in [define-sketch.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/define-sketch.ts).

| Field | What it holds |
| --- | --- |
| `data` | The page's start data, or `undefined` when it passes none: [Start data](page.md#start-data) |
| `scene` | Objects, cameras, lights and instance batches: [Scene](scene.md). The background, the environment and the fog: [Sky, environment and fog](environment.md) |
| `geometry` | Mesh generators, such as `geometry.box` and `geometry.sphere`: [Geometry](geometry.md) |
| `materials` | Material factories: [Materials](materials.md) |
| `textures` | Textures from decoded images and from data: [Textures](textures.md) |
| `assets` | Downloads of textures, JSON and binary files, with preloads and progress: [Assets](assets.md) |
| `input` | Pointer, touch, keyboard and gamepad input, and action maps: [Input](input.md) |
| `post` | Post-processing: tone mapping, exposure, bloom, ambient occlusion, reflections and custom effects: [Post-processing API](post.md) |
| `render` | The sketch's own render passes, such as a camera that draws into a texture: [Render graph API](render.md) |
| `quality` | The quality preset that the engine runs, and its settings: [Quality API](quality.md) |
| `time` | Sketch time in seconds, the frame's step and the frame number: [Time](time.md) |
| `engine` | The canvas's size, and what the device can do: [The engine field](#the-engine-field) |
| `preferences` | What the user's system asks of every page, such as less motion: [Accessibility](../guides/accessibility.md) |
| `page` | Messages to and from the page: [Messages between sketch and page](page.md) |
| `ui` | HTML labels that follow scene objects: [Labels that follow objects](ui.md) |
| `debug` | Lines, boxes, spheres, axes, grids, frustums and lights, drawn for one frame in development builds: [Debug drawing and views](debug.md) |

Materials, meshes, textures and the resources that `assets` loads belong to the setup that made or loaded them. `engine.swapScene` frees every one that an earlier setup made, even when the same sketch module runs again, so each setup makes its own. A setup that reuses a material from an earlier setup gets [E1101](../errors/E1101.md), whose message names the swap. Keep a cache of options and texture descriptions instead of the objects themselves.

## The engine field

The field's type is in [define-sketch.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/define-sketch.ts).

`engine.viewport` holds the canvas's size in CSS pixels, as `width` and `height`. Its `pixelRatio` gives the device pixels per CSS pixel that the engine draws with. That is the display's ratio, capped by the `maxPixelRatio` setting of [`ctx.quality`](quality.md). It is lower on a canvas too large for the GPU's largest texture at that ratio.

The engine reads the size at the start of each frame, so it stays the same throughout a frame. The object changes in place, so read its fields when you need them.

`engine.capabilities` holds the values of `engine.capabilities` on the page: the GPU path, its optional features and limits, the depth mode, and the most objects the device draws. [Page API: createEngine](engine.md#what-the-engine-reports) describes them. Check a capability before you use an optional feature, and never check GPU or browser names.

`engine.held` is true when the engine steps the sketch itself, as hold mode and a replay do. It is false when the sketch runs live. Unlike `time.held`, it is true for the whole session, the setup included, and in a replay too.

A sketch that returns before its scene is complete waits for it when this is true. A held frame or a replay then shows the finished scene. A live page starts the work without awaiting it, and the result appears as it lands.

`engine.firstFrame` is a promise that resolves once the GPU has finished the engine's first frame, as `engine.firstFrame` does on the page. Unlike the page's promise, it never resolves when the engine stops first. Start the downloads that the first frame does not need when it resolves; they then leave the network to the first frame's own files, such as its shaders. Never await the promise in the setup, because the first frame waits for the setup. Where the browser's pipeline builds stall the frames and the sketch marked work with `settleAfter(work, { beforeFirstFrame: true })`, it resolves once the first frame's pipelines are built, before that frame shows, and the page shows it once that work and its builds have ended ([Draw the first frame before the large models](../guides/start-time.md#draw-the-first-frame-before-the-large-models)). The [Creek showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/creek) waits for it before it loads its models on a live page.

<details>
<summary>Technical details: firstFrame in hold mode and replays</summary>

A frame number is no such signal: the thread that draws can still be drawing the first frame while the sketch runs the second. In hold mode and a replay, the promise resolves once the engine has stepped the sketch to its last frame. No frame follows that one, so the work that it starts never changes what those modes show.

</details>

```ts
export default defineSketch(({ scene, engine }) => {
  // A portrait screen gets a wider view, so the scene still fits across it.
  const portrait = engine.viewport.height > engine.viewport.width;
  const camera = scene.createPerspectiveCamera({ fov: portrait ? 75 : 50, position: [0, 2, 6] });
  scene.setActiveCamera(camera);
});
```

A scene that adds far scenery after the first frame starts its download then, and in hold mode loads it in the setup:

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ assets, engine, scene }) => {
  const addForest = async () => scene.instantiate(await assets.loadGltf('models/forest.glb'));
  // Build the first view here.
  if (engine.held) await addForest(); // a held frame shows the finished scene
  else void engine.firstFrame.then(addForest).catch((error) => console.error(error)); // the forest appears as it lands
});
```

`engine.resident(group)` resolves once every texture of a [residency group](engine.md#residency-groups) holds its texels on the GPU. With no group, it waits for the first view. A group that no load has named yet waits until one does.

The page's call resolves once, for the start. This call reads the group as it is at the call instead. It resolves at the first frame after the call where no load of the group runs and none of its textures waits to upload. So a scene that streams its content in waves can wait for each wave under one group name.

The check runs at each frame after the setup returns, so never await it in the setup. It never resolves when the engine stops first, or for a scene that `engine.swapScene` replaced.

```ts
// sketch.ts, during play: a wave of props stands once its maps are on the GPU
const wave = await Promise.all(files.map((file) => assets.loadGltf(file, { group: 'props' })));
await engine.resident('props');
for (const prefab of wave) scene.instantiate(prefab);
```

`engine.settleAfter(work)` holds the page's [`engine.sceneBuilt` and `engine.settled`](engine.md#wait-for-the-whole-scene) until `work` ends. Name the work that the engine cannot see on its own: plants that the sketch grows over many frames, a later group that it loads after the first frame, a `scene.warmUp()` of objects that show later, or an add-on's streamed content. Call it in the setup, or before the work's first wait, so the scene never settles in the gap before it. Work named after the scene has settled does not reopen it. A swap ends the holds of the scene that it replaces, so the new scene names its own work. A promise that never ends holds the signal for good, so name work that ends, or end it with a time limit of your own.

```ts
// sketch.ts, in the setup: the loading screen stays until the later group is in
engine.settleAfter(
  engine.firstFrame.then(() => assets.loadGltf('/models/props.glb', { group: 'props' })),
);
```

When `work` rejects, the scene misses a part:

- `engine.sceneBuilt` and `engine.settled` reject with [E1448](../errors/E1448.md), whose message holds the work's own message. A signal that has resolved stays resolved.
- [`onSketchError`](engine.md#failures-and-sketch-errors) receives the failure once, and so does the console. This is all that happens for work that the sketch named after the scene settled.
- The [calibration of a first run](../concepts/quality-presets.md#the-calibration) gives no result, and the next start tries again. Only a calibration that has already switched the preset goes on to its end.
- `onSketchError` hears of the failure and `engine.sceneBuilt` rejects at once, or when the setup ends for work that fails during the setup. A calibration that measures holds the rejection of `engine.settled` until it ends. Thus, a loading screen that leaves at the rejection does not show a preset change. A calibration that still waits for the scene to settle stops at the failure, with no result.
- The engine keeps drawing.
- Hold mode stops with [E1408](../errors/E1408.md), because the held frame would miss the part. Its steps run with no wait, so the engine hears of the rejection at the held frame. With the motion debug view, it hears at the step before that frame, which draws too. For work that failed in the setup, it hears before the first step.

Work that rejects after `destroy()` began, or after `engine.swapScene` replaced its scene, reports nothing. A setup that fails, for example because it awaits the work, reports only its own error: `createEngine` or `engine.swapScene` rejects. Where the scene can do without the work, catch its rejection in the sketch. The scene then settles without it, and the engine takes the work as done:

```ts
// sketch.ts: the scene is whole without its birds
engine.settleAfter(
  engine.firstFrame.then(() => loadBirds(assets)).catch((error) => console.warn('no birds', error)),
);
```

A sketch that catches the error only to log it must throw it again, or the engine takes the work as done.

`engine.onGpuChange(handler)` calls the handler with `'lost'` when the GPU went away, and with `'ready'` once the GPU has finished the first frame after it, as `engine.onGpuChange` does on the page. The handler runs between frames, because no frame runs while the GPU is away. Save the game and stop its sound at `'lost'`. Do not wait for `'ready'`: it never comes when the GPU is gone for good, and only the page hears that. A handler that throws reports through the page's `onSketchError`, and the engine goes on. A scene swap removes the old scene's handlers. [When the GPU goes away](../guides/loading-screens.md#when-the-gpu-goes-away) shows the sketch and the page together.

## Options

`defineSketch` takes options after the setup function. They set the fixed steps, which [Time](time.md#fixed-steps) explains, the files that the setup loads, and where the cache keeps derived data. The time options are in [clock.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/clock.ts).

| Option | Default | What it sets |
| --- | --- | --- |
| `fixedRate` | 60 | Fixed steps per second of sketch time, a number above 0: how often `onFixedUpdate` runs |
| `maxFixedSteps` | 8 | The most fixed steps that one frame runs, a whole number from 1 up, after a slow frame |
| `calibrateOnCall` | false | `true` when the sketch starts the calibration of a first run itself, with `quality.calibrate()`, as a game that opens with a menu does: [The view to calibrate with](../concepts/quality-presets.md#the-view-to-calibrate-with) |
| `lowestTier` | true | `false` keeps the governor out of its [lowest quality tier](../concepts/quality-presets.md#the-lowest-quality-tier), as the page's `?tier=off` switch does. The tier cuts the render scale, bloom, reflections and the cost of shadows. Set it when the sketch's own code, not the GPU, makes frames slow: the cuts cannot make that code faster. A swap to such a sketch leaves the tier too. On a tablet with 4 GB of memory or less at Low, the next swap to a sketch without the option starts in the tier again, unless the governor is off. |
| `cache` | the engine's own store | Where loads keep data that they make from files, such as transcoded KTX2 textures: a `CacheStore`, or `false` for none ([Choosing a store](assets.md#choosing-a-store)). The page's `?derived-cache=off` switch keeps none. A swap takes the new sketch's store. |
| `downloads` | none | The files that the setup loads, which start to download as soon as the module has loaded ([The download list](#the-download-list)) |
| `serialLoadWarning` | true | False turns off a development build's warning for a load that waited for another one ([Loads one after another](#loads-one-after-another)) |
| `lightingCheck` | `'warn'` | What the scene's lighting check does with a visible mesh that draws black (W1446), that lacks the texture coordinates of its light map (W1443), or that a shadow-casting local light stands too close to (W1447). `'warn'` warns in a development build, `'error'` throws E1439 in every build, and `'off'` checks nothing ([The lighting check](scene.md#the-lighting-check)) |

```ts
export default defineSketch(setup, { fixedRate: 120 });
```

An option out of its range fails the start with [E1214](../errors/E1214.md), before the engine calls `setup`.

### The download list

A setup that awaits its files one after another waits for each download in turn. The `downloads` option names the files that the setup loads, so they download before the setup asks for them:

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';

const SHIP = 'models/ship.glb';
const SKY = 'env/harbor.ktx2';

export default defineSketch(
  async ({ assets, scene }) => {
    const [ship, sky] = await Promise.all([assets.loadGltf(SHIP), assets.loadEnvironment(SKY)]);
    scene.setEnvironment(sky);
    scene.instantiate(ship);
  },
  { downloads: [SHIP, SKY] },
);
```

A live start begins the downloads as soon as the module has loaded. That is often before the engine's core has arrived, so the files download while the engine starts. The setup's loads take the bytes that arrived or are on their way, and nothing downloads twice. Each address resolves against the page's address, as the loading calls' addresses do.

- List the files in the order that the setup needs them. Two download at a time, so the engine's own files, such as the shaders of the first frame, still find free connections to the server. A load of a later file moves it to the front of the list. While loads wait for listed files, up to four download at once, which still leaves connections for the engine's own files.
- Name only the files that the first frame waits for. A file that loads after the first frame takes bandwidth from the files that the first frame needs. Start its load when `engine.firstFrame` resolves instead ([The engine field](#the-engine-field)).
- A file that no load takes costs its download, and its bytes stay in memory until the engine stops. Nothing decodes it.
- Hold mode, a replay and a recording download each file at its load, as without the list, so their runs stay the same.
- `assets.onProgress` counts the listed files, also the bytes that arrived before the setup added the handler.

An entry that is not a file's address, such as an empty string, fails the start with [E1214](../errors/E1214.md). A listed file that does not download fails the load that takes it with [E1411](../errors/E1411.md). [runner.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/runner.ts) reads the list, and [downloads.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/downloads.ts) keeps its files.

### Loads one after another

A development build watches the setup's loads. Sometimes a load starts its download only after another load's file has arrived, while no other file downloads. The console then shows one warning that names both files. The two files could have downloaded together, and the first frame waited for the gap. Start both loads before you await either, as `Promise.all` does above, or name both files in `downloads`.

When the second file's address comes from the first file, as a level file names its models, the order is needed. A JSON file that holds the second file's name passes without a warning. For other such cases, pass `serialLoadWarning: false`.

<details>
<summary>Technical details: what the warning watches</summary>

An environment that the engine makes with no file counts as an earlier load too. A load that starts only after `assets.builtinEnvironment` or `assets.skyEnvironment` has finished could have started beside it. The engine watches only the loads of a live setup, not a model's own files and not loads after the first frame. A production build has no warning.

</details>

## Example: a camera that follows a moving object

```ts
import { defineSketch, vec3 } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials, time }) => {
  const camera = scene.createPerspectiveCamera({ fov: 50 });
  scene.setActiveCamera(camera);
  scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3 });
  const car = scene.createMesh({
    mesh: geometry.box({ width: 1, height: 0.5, depth: 2 }),
    material: materials.standard({ color: '#e8554e' }),
    dynamic: true,
  });
  const at = vec3.create(); // made once, reused in every frame

  return {
    onUpdate() {
      car.setPosition(Math.sin(time.now) * 10, 0.25, Math.cos(time.now) * 10);
    },
    onLateUpdate() {
      car.getWorldPosition(at); // where this frame draws the car
      camera.setPosition(at[0], at[1] + 3, at[2] + 8);
      camera.lookAt(at[0], at[1], at[2]);
    },
  };
});
```

The camera moves in `onLateUpdate`, after the car's move in `onUpdate` reached its world position. In `onUpdate`, `getWorldPosition` would give the car's place in the previous frame, and the camera would trail it. The [input demo](https://github.com/null3d-engine/null3d/tree/main/examples/input) follows its walking robot with a camera in `onLateUpdate`.

## Errors in callbacks

An error that a callback throws does not stop a live engine. The engine logs each distinct error once in the console, and calls the callback again when it next runs. An error in one fixed step does not skip the fixed steps after it. Hold mode stops at the first error instead ([Testing your sketch](../guides/testing.md)).

## Related pages

- [Your first scene](../getting-started/first-scene.md): a page and a sketch that run together.
- [Time](time.md): the step, sketch time and fixed steps.
- [Page API: createEngine](engine.md): the page's side of the engine.
- [Architecture: threads and the frame](../concepts/architecture.md): which thread runs what.

## API reference

[The API reference](reference/sketch.md) lists every export of this page with its type and description. The engine's doc comments make it.
