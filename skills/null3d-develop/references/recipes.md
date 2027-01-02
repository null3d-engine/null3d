# null3D recipes

Each recipe states the goal, gives the code, explains why it is written that way, and names the docs pages to read. Code runs in `sketch.ts` unless it says `page.ts`.

## Contents

1. Start a new project
2. Orbit camera around a model
3. Load a glTF model and play its animations
4. Thousands of moving objects
5. Pool short-lived objects such as bullets
6. Click to select, with an outline
7. HTML labels above objects
8. Loading screen with progress and warm-up
9. HTML settings panel that controls the scene
10. Day and night: sun, sky and environment
11. Physics with a library in the sketch worker
12. Minimap with a second camera
13. Screenshots
14. Video on a surface, with frames from the page
15. A screen drawn on a canvas
16. Custom full-screen effect
17. Very large worlds
18. Move a player with keys, a gamepad or touch
19. Camera that follows a moving object
20. Water and mirror floors with a reflection
21. Fire, smoke and sparks with particles
22. Terrain from a height field
23. Outdoor land with an edge the camera never sees
24. Trees that sway in the wind
25. A game whose simulation a server replays
26. Sound that fits the scene
27. Flags, awnings and laundry in the wind

## 1. Start a new project

`bunx @null3d/cli create` writes a whole project, with the agent rules and hook. Pick the template closest to the request (`getting-started/project-structure`):

- `empty`: a scene of your own.
- `product`: a product viewer.
- `game`: a game that keys, a gamepad and touch control.

```sh
bunx @null3d/cli create my-project --template product
cd my-project && bun install
```

To add null3D to an existing Vite project instead, install the packages yourself:

```sh
mkdir my-project && cd my-project
bun add @null3d/engine
bun add -d vite @null3d/vite-plugin
```

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import null3d from '@null3d/vite-plugin';

export default defineConfig({ plugins: [null3d()] });
```

Add `index.html` with a canvas that CSS sizes and a module script for `page.ts`. Then write `page.ts` and `sketch.ts` as SKILL.md section 2 shows. Run `bunx vite`, and open the address it prints. The Vite plugin sends the cross-origin isolation headers, so the threaded build runs. It also compiles the sketch for its worker and the WGSL in your code. It caches each compiled shader in `node_modules/.cache/null3d-shaders`, so a later build is fast. `bunx @null3d/cli create my-game` makes these files from a template. A build's files in `assets/` carry a content hash, so a host may cache them for a year. Docs: `getting-started/install`, `getting-started/first-scene`, `getting-started/hosting`.

A game starts in either build. Do not gate Play on `crossOriginIsolated`. The engine falls back to the single-threaded build by itself. Read `engine.capabilities.threaded` to record the build a run used.

Where the page embeds frames from another site that you cannot change, send `Document-Isolation-Policy: isolate-and-credentialless` in place of the two headers. Chrome desktop 137+ and Android 146+ isolate the page; Firefox and Safari run single-threaded (`getting-started/hosting`).

For a site that has its own build, such as Gatsby, Next.js or webpack, build the engine and sketch as one Vite folder. Put it in the site's static files. Load it with `import(/* webpackIgnore: true */ ENTRY)`, where `const ENTRY = '/scene/entry.js'`. An address written in the `import()` itself fails TypeScript's check with TS2307, which stops `next build`.

Vite adds no tags to such a page, so add them at the site's build from `head['entry.js']` in the folder's `null3d-files.json`. The first file becomes `<script type="module" src>` before the page's other scripts, without `async`, which makes Safari run it too late, and each other file `<link rel="modulepreload" href>`, all with the folder's address in front. In Next.js's App Router, a server component calls `preinitModule(early, { as: 'script' })` and `preloadModule(file)` from `react-dom`, not elements, which repeat each link. Without the tags, the core's download waits for every script.

Pass state with `sketchData` and `postToSketch`, receive progress with `onSketchMessage`, and use `setPaused`, `detach`, `attach` and `destroy` across routes. Record the shader list against the site and choose the isolation header (`guides/existing-websites`).

## 2. Orbit camera around a model

```ts
import { defineSketch } from '@null3d/engine';
import { createOrbitControls } from '@null3d/controls';

export default defineSketch(async (ctx) => {
  const { scene, geometry, materials } = ctx;
  const camera = scene.createPerspectiveCamera({ fov: 45, position: [3, 2, 5], target: [0, 1, 0] });
  scene.setActiveCamera(camera);
  scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3 });
  scene.createAmbientLight({ intensity: 0.4 });
  scene.createMesh({ mesh: geometry.box(), material: materials.standard({ color: '#4a8cff' }), position: [0, 1, 0] });
  const controls = createOrbitControls(ctx, camera, {
    target: [0, 1, 0], enableDamping: true, dampingFactor: 0.08,
    minDistance: 1.5, maxDistance: 12, maxPolarAngle: Math.PI * 0.49,
  });
  return { onUpdate(dt) { controls.update(dt); } };
});
```

Controls read forwarded input inside the sketch worker, so the sketch adds no DOM listeners. On the page, give the canvas `touch-action: none` in its CSS, and stop its wheel events from scrolling and zooming the page: `canvas.addEventListener('wheel', (e) => e.preventDefault(), { passive: false })`. Damping only works when `update(dt)` runs every frame, and it takes the same time at every frame rate. Docs: `api/controls`.

## 3. Load a glTF model and play its animations

```ts
const heroPrefab = await assets.loadGltf('/models/hero.glb');  // parsed in a worker
const hero = scene.instantiate(heroPrefab, { position: [0, 0, 0], dynamic: true, castShadows: true });
const sword = hero.find('Sword');           // this copy's mesh named Sword, which follows its bone
const anim = hero.animator();               // the copy's group plays the file's clips: heroPrefab.clips
anim.playBlend({ idle: 0, walk: 1.4, run: 4 }); // clips at speeds in m/s; their steps stay in time

let speed = 0;
return {
  onUpdate(dt) {
    const target = input.isDown('KeyW') ? (input.isDown('ShiftLeft') ? 4 : 1.4) : 0;
    speed += (target - speed) * Math.min(1, 6 * dt);  // ease toward the speed the keys ask for
    anim.setBlend(speed);                   // engine memory: free to set every frame
    hero.translate(0, 0, -speed * dt);
    debug.skeleton(hero);                   // development builds draw the joints
  },
};
```

For a crowd, start each copy at its own time, `copy.animator().play('walk', { time: k * 0.37 })`, so the copies do not step in time. Give the copies the camera sees from far a longer pose interval with `copy.animator().setUpdateInterval(quality.governor.farAnimationInterval)`, and hold the near ones at 1. The job workers then sample and blend the far copies less often. For a jump or an attack, `anim.crossFade('jump', 0.15, { loop: false })` takes over the layer, and `anim.playBlend(...)` with a `fade` brings the blend back at the step it had. To switch a walk and a run without sliding the feet through a mix of both gaits, give the play `transition: 'inertial'`. It samples only the new clip, and the pose that the layer leaves eases into it at its own speed. It needs a fade above 0. A new scene should use it for `play` with a fade. `crossFade` always cross-fades, so it shows the mix of both clips while the fade runs. Clips side by side at weights you set come from `anim.play(name, { weight })` and `anim.setWeight(name, w)`. To aim a walking character, turn its spine chain toward the target with `anim.lookAt(target, AIM, weight)`, where `AIM` is a frozen `{ joints: ['Spine', 'Chest', 'Neck'], limit }`. Do not turn the whole object to aim. `anim.setJointRotation(joint, q, weight)` and `anim.addJointRotation(joint, q, weight)` turn one joint on top of the clips. They hold until `anim.clearJoint(joint)`, and calling them every frame allocates nothing.

The joints of a model's skins, and every node that its clips move, become the copy's skeleton, not objects. So `hero.find('Hips')` finds nothing, and a crowd costs one object per mesh. A mesh that the file puts under a bone, such as a sword in a hand, follows its joint; hide it with `sword.setVisible(false)`. The job workers put every clip at the engine's key rate while `loadGltf` waits, so no frame stalls. Every copy shares the prefab's meshes, materials and textures, so load a model once and instantiate it many times. For hundreds of still props, `scene.createInstances(prefab, count)` draws them with batches, and one row places a whole copy. Optimize models first with `bunx @null3d/cli assets optimize models/ public/models/`: integer vertices, clips at the engine's key rate, and KTX2 textures in a `textures` folder beside each `.glb`. Its clips load with a copy, not a resample. In a Vite project, `import heroUrl from './models/hero.glb?optimized'` runs the same steps, cached, and gives the URL for `loadGltf`. Cross-fade or play a blend on state changes only; calling `play` every frame restarts blending work, while `setBlend` and `setWeight` cost nothing. Keep a switch's options and blend points in `Object.freeze` constants: the animator reads a frozen object once, so the switch allocates nothing. A face's morph targets load with the model. The call `(hero.find('Face') as Mesh).setMorphWeight('Smile', 0.8)` sets a weight by name. The file's clips animate the weights too, blended with the ones you set. Set weights in `onUpdate` freely; it allocates nothing. Docs: `api/assets`, `api/animation`, `guides/assets-pipeline`.

## 4. Thousands of moving objects

```ts
import { defineSketch, math } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials }) => {
  scene.setActiveCamera(scene.createPerspectiveCamera({ fov: 60, far: 300, position: [0, 40, 90], target: [0, 10, 0] }));
  scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3 });
  scene.createAmbientLight({ intensity: 0.4 });
  const N = 10_000;
  const boids = scene.createInstances(geometry.cone({ radius: 0.1, height: 0.3, radialSegments: 8 }), N, {
    material: materials.standard({ color: '#e0e0e0' }),
    dynamic: true,
  });
  const vel = new Float32Array(N * 3);        // your own data, next to the engine's arrays
  const start = boids.positions;
  for (let i = 0; i < N; i++) {
    start[i * 3] = math.randFloat(-50, 50); start[i * 3 + 1] = math.randFloat(0, 20); start[i * 3 + 2] = math.randFloat(-50, 50);
    vel[i * 3] = math.randFloat(-1, 1); vel[i * 3 + 2] = math.randFloat(-1, 1);
  }
  return {
    onUpdate(dt) {
      const p = boids.positions;              // read the view each frame: engine memory can grow
      for (let i = 0; i < N * 3; i++) p[i] += vel[i] * dt;   // no allocation, no setters
    },
  };
});
```

A dynamic batch uploads all rows every frame, so no `markDirty` call is needed. Small objects need few triangles, so the cones have 8 sides instead of the default 32. Keep per-object data (velocity, health) in your own typed arrays indexed by row. The batch's arrays are views of engine memory, which can grow when you create meshes or batches, so read them in each frame. Docs: `concepts/instances`, `concepts/static-dynamic`.

## 5. Pool short-lived objects such as bullets

```ts
import { defineSketch, math } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials, input }) => {
  scene.setActiveCamera(scene.createPerspectiveCamera({ fov: 60, position: [0, 3, 12], target: [0, 0, -10] }));
  const MAX = 512;
  const bullets = scene.createInstances(geometry.sphere({ radius: 0.05 }), MAX, {
    material: materials.unlit({ color: '#ffee88' }), dynamic: true,
  });
  bullets.setActiveCount(0);
  const life = new Float32Array(MAX);
  const dir = new Float32Array(MAX * 3);
  let active = 0;
  let cooldown = 0;

  function fire() {
    if (active === MAX) return;
    const i = active++;
    const p = bullets.positions;
    p[i * 3] = 0; p[i * 3 + 1] = 0; p[i * 3 + 2] = 0;
    dir[i * 3] = math.randFloatSpread(0.4); dir[i * 3 + 1] = math.randFloat(0, 0.3); dir[i * 3 + 2] = -1;
    life[i] = 2;
  }

  return {
    onUpdate(dt) {
      cooldown -= dt;
      if (cooldown <= 0 || input.wasPressed('Space')) { fire(); cooldown = 0.05; }
      const p = bullets.positions;
      for (let i = 0; i < active; i++) {
        life[i] -= dt;
        if (life[i] <= 0) {                 // swap-remove: copy the last live row over this one
          const last = --active;
          p.copyWithin(i * 3, last * 3, last * 3 + 3);
          dir.copyWithin(i * 3, last * 3, last * 3 + 3);
          life[i] = life[last];
          i--;
          continue;
        }
        p[i * 3] += dir[i * 3] * 30 * dt; p[i * 3 + 1] += dir[i * 3 + 1] * 30 * dt; p[i * 3 + 2] += dir[i * 3 + 2] * 30 * dt;
      }
      bullets.setActiveCount(active);
    },
  };
});
```

No objects are created or destroyed during play. `setActiveCount` draws only the live rows, so keep them at the front of the arrays. Unlit bullets need no lights. Docs: `concepts/instances`.

## 6. Click to select, with an outline

```ts
post.set({ outline: { color: '#ffcc00', width: 3 } });   // a crisp line, width in CSS pixels

let selected: (typeof units)[number] | null = null;
let clicked = false;
for (const unit of units) {
  unit.on('click', () => {
    clicked = true;
    selected?.setOutlined(false);
    selected = unit;
    unit.setOutlined(true);
    page.post('selected', { name: unit.name });
  });
}
// in onUpdate: a click on nothing clears the selection. Handlers run before onUpdate.
if (input.wasReleased('Mouse0') && !clicked && selected) {
  selected.setOutlined(false);
  selected = null;
}
clicked = false;
```

A click goes to the closest object under the pointer that the camera draws. So a wall in front of a unit takes the click, and the unit behind it stays unselected. A drag that turns the camera is no click. On a model, put the handler on the group that `scene.instantiate` returns: clicks on its parts go on up to it. Each click casts its ray from the frame that was on screen, and a frame with no handlers casts none.

A ray of your own skips objects that should not block, such as effects:

```ts
const PICKABLE = 1 << 1;
const WORLD = 1 << 2;   // walls and terrain: they block the ray
for (const u of units) u.setLayers(1 | PICKABLE);   // layer 0 stays on so cameras still draw it
for (const wall of walls) wall.setLayers(1 | WORLD);
const unitSet = new Set(units);
const ray = { origin: vec3.create(), direction: vec3.create() };
const hit: RaycastHit = { object: null, instance: -1, point: vec3.create(), normal: vec3.create(), distance: 0, triangle: -1 };
// in onUpdate:
if (input.wasPressed('Mouse0')) {
  camera.screenToRay(input.pointer.x, input.pointer.y, ray);
  if (scene.raycast(ray.origin, ray.direction, { layers: PICKABLE | WORLD }, hit) && unitSet.has(hit.object)) {
    /* select hit.object */
  }
}
```

The ray tests units and the walls and terrain on `WORLD`, and returns the nearest hit. Effects stay off both layers, so they never block the ray. Create `ray`, `hit` and `unitSet` once. Docs: `api/input` (pointer events on objects), `api/raycast`, `concepts/render-layers`, `api/post`.

A hit on a mesh with texture coordinates also carries `uv`, where on the surface the ray landed, and `hasUv` says whether to read it. So a click on an in-world screen becomes a pixel of the image it shows, with no plane maths in the sketch:

```ts
screen.on('click', (event) => {
  if (!event.hasUv) return;
  const px = Math.floor((event.uv[0] as number) * IMAGE_WIDTH);
  const py = Math.floor((1 - (event.uv[1] as number)) * IMAGE_HEIGHT);   // uv's y runs up
  page.post('screenTap', { px, py });
});
```

For a unit pick, use `scene.raycast` with a layer mask; it tests only the units on that layer. `scene.pick` tests a pixel and takes no layer filter.

For a pixel-exact pick, use `scene.pick`. It tests the pixel that the camera draws, such as a thin wire or a leaf with a cut-out mask. It answers one or more frames later:

```ts
if (input.wasPressed('Mouse0')) {
  void scene.pick(input.pointer.x, input.pointer.y).then((hit) => {
    if (hit?.object !== target || !hit.hasUv || !hit.uv) return;
    // The mesh's own texture coordinates, as a raycast on the same point gives them.
    const u = hit.uv[0] as number;
    const v = hit.uv[1] as number;
  });
}
```

The hit carries `uv` and `hasUv` as a raycast's hit does. Repeated textures give values past 1, and a material's `uvTransform` leaves them alone. A scene with a custom material that has no vertex offset, such as your own whole shader, answers its picks with a raycast. So does a masked custom material. A custom material with a vertex offset is picked where it draws, because the engine's pick build repeats the offset. A material with `alphaMode: 'hash'`, a blend, a transmissive material, a sprite, a point or a line answers with a raycast too. A raycast tests triangles, so it ignores masks. A pick that waits for its read when the browser takes the GPU away rejects with E1436: ask again on the new device. Docs: `api/raycast#pixel-exact-picking`.

## 7. HTML labels above objects

```ts
// sketch.ts
ui.trackLabel(unit, `hp-${id}`, { offset: [0, 2.2, 0] });
page.post('hp', { id, value: 80 });           // only when the value changes
```

```ts
// page.ts: labelsLayer is a div over the canvas with position: absolute; inset: 0; pointer-events: none
const el = document.createElement('div');
el.id = `hp-${id}`;
el.className = 'hp';
labelsLayer.appendChild(el);
const unbind = engine.labels.bind(`hp-${id}`, el);   // centers el over the label; unbind() stops it
engine.onSketchMessage((type, d) => { if (type === 'hp') document.getElementById(`hp-${d.id}`)!.textContent = String(d.value); });
```

The sketch places each label with each frame's camera. The page moves the element over it in the frame on screen, so labels never run ahead of the image. Only value changes travel as messages: keep the last sent value and compare before you call `page.post`. The engine sets `visibility: hidden` while the object is hidden, off the camera's layers, or outside its near and far planes. The offset is in the object's own space, so it turns and scales with the object. The engine holds 4,096 labels by default (`createEngine({ maxLabels })`); more fail with E1219. Docs: `guides/ui-overlays`, `api/ui`.

For a panel that turns with the scene, or text that always faces the camera, give the label a transform. The element is then a plane of the scene, and the scene's units are its CSS pixels. The page binds it the same way.

```ts
ui.trackLabel(panel, 'panel-name', { transform: 'world', offset: [0, 1.4, 0] });   // turns with the panel
ui.trackLabel(head, 'title', { transform: 'billboard', rotation: 0.1 });           // faces the camera
```

The engine moves a plane's element into a container of its own inside the element's parent, and writes its matrix. Keep that parent over the canvas. Planes count against `createEngine({ maxLabels3d })`, 256 by default.

To show a page under the drawn scene, start the engine with `createEngine({ transparent: true })`, put the labels' layer below the canvas, and set no background. A plane at the page writes its depth and no color with `materials.unlit({ colorWrite: false })`, so the scene behind the page never draws over it, while a glass object in front still shows the page through itself. Size the plane like the label: an element's CSS pixels are the scene's units. Docs: `guides/ui-overlays#a-page-under-the-scene`, `api/materials#invisible-surfaces-that-hide`.

## 8. Progress loader, loading screen and warm-up

Every scene ships with a progress loader. It covers the canvas until the engine draws its first frame. It names each phase and shows a value only when the phase has a measured total. A product or marketing page is the exception: it shows its text and stills of the scene from the first paint, with no loader (`references/content-pages.md`).

The loader reports these phases, in this order:

| Phase | Signal | Measure |
| --- | --- | --- |
| Start the engine | `onProgress` reports `core-download`, `memory-wait` and `core` | `core-download` has a total while the server announces a length |
| Download the assets | `assets.onProgress` gives the bytes loaded and the bytes expected | Has a total while the server announces a length |
| Decode the assets | `onProgress` reports `texture-decode` with counts, and the sketch may post a phase of its own | The textures that decoded or failed, out of those that the group's loads started; the total grows only as a load starts or a model names its images. `perSecond` and `etaSeconds` give the rate and the time left |
| Upload the textures | `onProgress` reports `texture-upload` with counts, texel bytes and `fraction` | The first maps the GPU holds, out of the textures that started. Draw the bar from `fraction`: the group's share of done work, weighted by texel bytes, full chains and running loads included. It never falls and is 1 only once the group settled. `current` names the waiting item with its `reason` (`turn`, `load`, `decode`, `upload`, `first-frame` or `full-chain`), and `stalled` turns true after that stage has made no progress for 30 s |
| Build the scene | The sketch posts a phase before it creates the objects | Indeterminate, or a count of steps that the sketch knows |
| Prepare the GPU | The sketch posts a phase before `await scene.warmUp()`, and `onProgress` reports `pipelines` | The pipelines built, out of those that started to build |
| Ready | The sketch posts its last message | The loader still waits for `engine.firstFrame` and `engine.texturesResident` |

A determinate phase has a total, so its bar fills by the share done. An indeterminate phase has no total, so its bar moves and the phase name carries the meaning. Never make a number from a timer or from the phase's place in the start.

The loader hides once `engine.firstFrame` and `engine.texturesResident` resolve, not at the last message. The message says that the scene is built. The promises say that the GPU has finished the first frame and that every map reached it. `engine.texturesResident` also rejects when a texture waits to upload while every frame fails for memory for 10 seconds. The loader then shows E1109 instead of waiting for ever.

A scene whose loads name a later residency group hides the loader at `engine.resident()` instead. The reason: `engine.texturesResident` covers every group that the setup loads. The later group's `texture-upload` reports can drive a small bar after the loader has gone.

A scene whose first view draws progressive textures hides the loader at `engine.firstFrame` and `engine.resident()` too. Its first maps are on the GPU. The full chains swap in behind the loader from the same downloads.

`engine.texturesResident` waits for every full chain. A loader that waits for it holds the screen longer than the first picture needs. Wait for `engine.resident(group, { full: true })` only where the detail matters before the next step. A still capture is such a step.

A loader that should stay until nothing on the screen changes any more, such as a showcase's or a demo's, waits for `engine.settled`. It resolves once the first frame has drawn, every chain is full, no load runs, no pipeline builds, and every promise that the sketch gave `ctx.engine.settleAfter` has ended. Name in the setup the work that the engine cannot see: growth over many frames, a later group loaded in `engine.firstFrame.then`, an add-on's streaming such as `terrain.ready`. Give the start a fixed share of the bar, fill the rest from the later counts, and hold the bar below 100% until `engine.settled` resolves. A promise that never ends holds the signal for good, and a paused engine or a hidden tab does not settle until it runs again. So a loader that must show the scene in the end stops waiting after a limit of its own, and shows what is drawn then.

```ts
// sketch.ts, in the setup
engine.settleAfter(engine.firstFrame.then(() => loadProps(assets)));
// main.ts: always catch, or the loader stays up for good
// import { EngineError } from '@null3d/engine';
try {
  await engine.settled;
  loader.hide();
} catch (error) {
  const code = error instanceof EngineError ? error.code : undefined;
  if (code === 'E1109' || code === 'E1448') loader.hide(); // the engine draws the rest
  else if (code !== 'E1420') loader.fail(String(error)); // E1420: the page destroyed it
}
```

Work that rejects before the scene settled makes `engine.sceneBuilt` reject with E1448 at once, and `onSketchError` hears the work's own error once. For work that fails during the setup, both come when the setup ends.

The signal `engine.settled` rejects with E1448 too, but while a calibration measures, that rejection waits until it ends. So the presets never change after the loader left. A calibration that still waits for the scene stops at the failure, and `engine.settled` then rejects at once.

Add `.catch()` in the sketch to work that the scene can do without, and the scene settles without it. Hold mode stops at a failure that no `.catch()` takes.

### Sketch: name the phases

The `downloads` option starts the first view's files as the module loads. The setup counts their bytes, waits for them, then decodes and builds. It posts each phase with `page.post('loading', ...)`.

```ts
// sketch.ts, in the setup
// const LEVEL = '/scene/level.json';
// const GROUND = '/textures/ground.ktx2';
// defineSketch(setup, { downloads: [LEVEL, GROUND] });
const phase = (text: string) => page.post('loading', { text });

phase('Downloading the scene files');
assets.onProgress((loaded, total) =>
  // With no length announced there is no total, so the page shows no fraction.
  // The listed files count too, also the bytes that arrived before this handler.
  page.post('loading', {
    text: 'Downloading the scene files',
    value: total > 0 ? loaded / Math.max(total, loaded) : undefined,
  }),
);
await assets.preload([LEVEL, GROUND]);        // the list started them; this waits for the bytes

phase('Decoding the scene files');
const [level, ground] = await Promise.all([
  assets.loadJson(LEVEL),                     // takes the bytes from memory, then parses
  assets.loadTexture(GROUND),                 // takes the bytes from memory, then decodes
]);

phase('Building the scene');
// Create the scene's objects from the level and its textures here.

phase('Preparing the GPU');
await scene.warmUp();                         // build every pipeline before the first frame

page.post('loading', { text: 'Ready' });
```

- A percentage comes from measured work. `onProgress` reports the engine core's bytes, and `assets.onProgress` reports the scene's files. Keep the largest value shown within a phase. A new phase starts a new measure.
- A file that fails counts as done, so the bar still reaches its end. The failed load rejects with an error that says what went wrong.
- `onProgress` reports `memory-wait` when the browser has refused the engine's memory for 10 s. The engine then tries for about 35 s more before E1109. Show a message that the start takes longer than usual.

### Page: draw the bar

Pass `onSketchMessage` to `createEngine`, so it hears the setup's messages. A handler added after `createEngine` resolves hears them only once the setup ends, which is too late for a progress bar. Set `aria-valuenow` only on a determinate phase.

```html
<div id="loading" class="loader">
  <p id="loading-label" aria-live="polite">Starting the scene</p>
  <div id="loading-bar" role="progressbar" aria-labelledby="loading-label"
       aria-valuemin="0" aria-valuemax="100">
    <div id="loading-fill"></div>
  </div>
  <button id="loading-retry" type="button" hidden>Try again</button>
</div>
```

```ts
// page.ts
// import { createEngine, type Engine } from '@null3d/engine';
const loading = document.querySelector<HTMLElement>('#loading')!;
const label = document.querySelector<HTMLElement>('#loading-label')!;
const bar = document.querySelector<HTMLElement>('#loading-bar')!;
const fill = document.querySelector<HTMLElement>('#loading-fill')!;
const retry = document.querySelector<HTMLButtonElement>('#loading-retry')!;
let phase = '';
let shown = 0;
let visibleSince = 0;
let run = 0;
let engine: Engine | undefined;

const show = (text: string, value?: number) => {
  if (text !== phase) { phase = text; shown = 0; } // a new phase is a new measure
  label.textContent = text;
  bar.setAttribute('aria-valuetext', text);
  if (value === undefined) {                      // no total: a moving bar
    bar.removeAttribute('aria-valuenow');
    fill.classList.add('moving');
    fill.style.width = '100%';
    return;
  }
  shown = Math.max(shown, value);                 // the value never moves back within a phase
  bar.setAttribute('aria-valuenow', String(Math.round(shown * 100)));
  fill.classList.remove('moving');
  fill.style.width = `${shown * 100}%`;
};

const fail = (error: Error) => {                  // the real error, never a stuck bar
  loading.hidden = false;
  label.textContent = error.message;
  bar.setAttribute('aria-valuetext', error.message);
  bar.removeAttribute('aria-valuenow');
  fill.classList.remove('moving');
  fill.style.width = '0%';
  retry.hidden = false;
};

const start = async () => {
  const id = ++run;
  phase = '';
  shown = 0;
  visibleSince = performance.now();
  loading.hidden = false;
  retry.hidden = true;
  show('Starting the scene');
  try {
    await engine?.destroy();                      // a new scene, tab or model starts clean
    engine = undefined;
    const old = document.querySelector('canvas')!;
    const canvas = document.createElement('canvas');
    canvas.className = old.className;             // a canvas that drew with WebGPU never draws with WebGL2
    old.replaceWith(canvas);
    engine = await createEngine({
      canvas,
      sketch: new URL('./sketch.ts', import.meta.url),
      onProgress: (stage, progress) => {
        if (id !== run) return;
        if (stage === 'core-download')
          show('Downloading the engine', progress?.total ? progress.done / progress.total : undefined);
        if (stage === 'memory-wait') show('Waiting for graphics memory');
        if (stage === 'core') show('Preparing the engine');
      },
      onSketchMessage: (type, data) => {
        if (id !== run || type !== 'loading') return;
        const message = data as { text?: string; value?: number };
        show(message.text ?? '', message.value);
      },
    });
    engine.onFailure((error) => { if (id === run) fail(error); });
    await Promise.all([engine.firstFrame, engine.texturesResident]);
    if (id !== run) return;
    const left = Math.max(0, 400 - (performance.now() - visibleSince));
    if (left > 0) await new Promise((resolve) => setTimeout(resolve, left));
    if (id !== run) return;
    loading.hidden = true;
  } catch (error) {
    if (id === run) fail(error as Error);
  }
};
```

- A shader file that a pipeline needs and did not download fails the thread that draws with E1424. A GPU that is lost and not replaced fails with E1302. A failed engine thread fails with E1404, and a worker of another engine build with E1438. `engine.onFailure` hears each. After E1302, E1404, E1424 or E1438 the engine draws no new frames, so destroy it before a new start. Retry at most once, after E1404 or E1309 only, on a new canvas element: after E1309, where the GPU refused a shader on WebGPU, the next start draws with WebGL2, and a canvas that drew with WebGPU never can (E1419). E1438 and E1424 need a cache purge and a reload. A page that needs no other retry uses `startWithFallback(canvas, start)`, as the starter projects do: `start` gets the canvas and returns the engine, and may run twice.
- `createEngine` rejects when the browser cannot run the engine. Examples are Safari before 18 and every iPhone or iPad browser before iOS 18 (E1306), and a browser without WebAssembly SIMD (E1303). Show a message or a still image in place of the canvas.
- A `firstFrame` rejection means that the engine stopped before its first frame. Destroy the engine, then retry.
- `warmUp` resolves once every pipeline that the scene needs is built, hidden objects included. For a later loading stage, create its objects hidden, await `Promise.all([scene.warmUp(), engine.resident(group)])`, then show them, so nothing appears late or stalls a frame.
- A new scene, tab or model resets the loader. For a scene change in the same page, call `engine.swapScene`; see [Change the scene in place](#change-the-scene-in-place). When the page does start a new engine, destroy the old one first, and ignore a failure or a message from the old engine.
- A hidden browser tab draws no frames, so `engine.firstFrame` waits until the page shows again. Keep the loader and its phase; do not restart the engine.

### Change the scene in place

`engine.swapScene({ sketch, sketchData, onProgress, signal })` frees the old scene and runs the new sketch's setup over the same engine. The workers, WebAssembly core, GPU device, texture decoder, canvas and shared pipelines stay, so the reload skips the core download and compile, the worker start and the device request. The call resolves once the new scene's first frame has drawn with its pipelines. Show the loader, and hide it at the promise.

```ts
// page.ts
await engine.swapScene({
  sketch: new URL('./venue-b.ts', import.meta.url),
  sketchData: { venue: 'atrium' },
  onProgress: (stage, figures) => {
    if ((stage === 'texture-decode' || stage === 'texture-upload') && figures)
      showPhase(`${stage === 'texture-decode' ? 'Decoding' : 'Uploading'} textures ${figures.done} of ${figures.total}`, figures.done / Math.max(1, figures.total));
    else showPhase(stage);
  },
});
hideLoader();
```

- Stages: `prepare` loads the new module while the old scene draws; `dispose` frees the old scene; `setup` runs the new one; `texture-decode` and `texture-upload` count its textures; `first-frame` marks the frame the promise waits for. Upload counts can continue after the promise resolves. Each texture report gives a rate, an estimate and the group's `fraction`. Its `current` names the waiting item and its `reason`, and `stalled` turns true after that stage stalls for 30 s.
- A module that fails to load, or a `signal` abort before `dispose`, keeps the old scene and rejects. An abort after `dispose` is ignored, so the swap finishes.
- A setup that throws frees what it made and leaves an empty scene; the engine keeps running, so retry or restart.
- Materials, meshes, textures and loaded resources belong to the setup that made them. A swap frees all of them, so build new ones in each setup. A setup that reuses one from an earlier setup gets E1101 that names the swap: cache options and texture descriptions, not the objects.
- E1427 when the engine is paused, the calibration measures, the engine is in hold mode, a replay or a recording, or another swap runs. Swaps queue: a second call waits for the first.
- The old sketch's module stays loaded, and its module-level timers, listeners and `assets.onProgress` handlers end only in its `onDestroy`. Custom shader modules also stay on the drawing thread. Restart the engine instead when it needs another engine option, or must unload the code.

### Sub-bars for streams that run together

A single bar cannot show work that runs at the same time. The demos draw a main bar for the whole start. They draw one sub-bar for each stream: the engine's start, the scene's files and the scene's build.

The main bar moves through fixed shares. A counted stream fills its share, and an uncounted stream eases toward its share. Hold the main bar just below full until the first frame. The ease is a summary, not a measurement.

Each stream holds one phase at a time. A new phase replaces the old one. A counted phase that reaches its end disappears, so a finished bar never stays. A phase has a key, the text, an optional detail line and an optional value.

The sketch marks the stream in an app-level field. The demos use `kind: 'files'` for downloads and `kind: 'build'` for counted build work. A message without a kind names an uncounted scene phase. The page sends engine stages to the engine stream and sketch messages to their stream.

```ts
page.post('loading', {
  kind: 'files',
  text: 'Downloading the scene files',
  detail: `${loaded} of ${total} bytes`,
  value: total > 0 ? loaded / Math.max(total, loaded) : undefined,
});
page.post('loading', { kind: 'build', text: 'Building the scene', value: built / steps });
page.post('loading', { text: 'Preparing the GPU' }); // uncounted
```

A stream without a total keeps its bar moving. A counted phase shows whole percent, and the figure never falls within a phase. A scene's total can grow as it starts more files, so hold the last percentage.

The demos hide the visual bars and percentage from assistive technology. One live line names the start, the main percentage rounded to ten, and the active phase names. A reader hears a few updates, not every chunk.

### Small duties

- Hold the loader for a short minimum, such as 400 ms after the start. A fast load then does not flash. The trade-off is that every fast scene waits that minimum.
- Give the fill a CSS transition on its width, so a determinate value does not jump. Show no determinate bar until its phase reports a value. A bar that sits empty and then paints full in the same frame looks like a fault.
- Keep the canvas covered until `engine.firstFrame` and `engine.texturesResident` resolve. A canvas that shows earlier draws nothing until that frame.
- The bar is a `progressbar`, with `aria-valuemin`, `aria-valuemax` and a phase name. A determinate phase sets `aria-valuenow`, and an indeterminate phase removes it. When figures change often, announce a coarse percentage and the active phases in one live line. Under `prefers-reduced-motion`, stop the moving stripe.
- A file whose server announces no length needs a manifest or a size request for a total, which is one extra round trip.

### Tests the loader needs

- A unit test of the message shape. The `loading` message holds a text string and an optional value. The value is a finite number from 0 to 1, or absent.
- A unit test of the phase handling. A new phase resets the value to 0. A value never falls within a phase. An absent value removes the fraction.
- A unit test of the stream routing. A `files` message goes to the files stream, and a `build` message goes to the scene stream. A new phase replaces the old one. A counted phase at its end leaves no bar.
- A browser test that the loader appears, advances, and disappears at the first frame. Read the `progressbar` role and the phase name, not a screenshot. Wait for the app's first-frame hook, never a fixed sleep.
- A browser test of a failed asset. Fail one asset's request, then check that the loader shows the error and the retry, and that no bar stays stuck.

Docs: `guides/loading-screens#the-progress-loader`, `api/engine`, `api/sketch`.

## 9. HTML settings panel that controls the scene

```ts
// page.ts (any UI library works here, including lil-gui)
const gui = new GUI();
const settings = { sun: 3, spin: true };
gui.add(settings, 'sun', 0, 6).onChange((v: number) => engine.postToSketch('sun', v));
gui.add(settings, 'spin').onChange((v: boolean) => engine.postToSketch('spin', v));
```

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials, page }) => {
  scene.setActiveCamera(scene.createPerspectiveCamera({ fov: 50, position: [0, 1.5, 4], target: [0, 0, 0] }));
  const sun = scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3 });
  scene.createAmbientLight({ intensity: 0.4 });
  const cube = scene.createMesh({ mesh: geometry.box(), material: materials.standard({ color: '#4a8cff' }), dynamic: true });
  let spin = true;
  page.onMessage((type, value) => {
    if (type === 'sun') sun.setIntensity(value as number);
    if (type === 'spin') spin = value as boolean;
  });
  return { onUpdate(dt) { if (spin) cube.rotateY(dt); } };
});
```

UI libraries need the DOM, so they live on the page. Each change sends one message, and the sketch keeps the value until the next one. Docs: `guides/ui-overlays`, `api/page`.

### A menu that the engine draws

Use HTML for forms, long text and anything that a screen reader must read. Use an overlay for a game's own menus, scores and icons. It draws over the finished picture at the canvas's own pixels, so its text stays sharp at every render scale and keeps its sRGB colors.

```ts
import { defineSketch } from '@null3d/engine';

const MENU = 1 << 8;

export default defineSketch(({ scene, geometry, materials, textures }) => {
  scene.setActiveCamera(scene.createPerspectiveCamera({ position: [0, 2, 8], target: [0, 0, 0] }));
  const overlay = scene.createOverlay({ layers: MENU });   // one unit is one CSS pixel; the origin is the top left; y points up
  const canvas = new OffscreenCanvas(256, 64);
  const paint = canvas.getContext('2d')!;
  paint.font = '24px sans-serif';
  paint.fillStyle = '#ffffff';
  paint.fillText('New game', 16, 40);
  const label = scene.createMesh({
    mesh: geometry.plane({ width: 256, height: 64 }),
    material: materials.unlit({ map: textures.fromCanvas(canvas, { mipmaps: false }), alphaMode: 'blend' }),
    position: [148, -52, 0],                                // y is negative inside the canvas
    layers: MENU,
  });
  label.setRenderOrder(1);                                  // lower orders draw first; there is no depth test
  overlay.setEnabled(true);                                 // false hides the menu and keeps its objects out of the scene
  return {};
});
```

Draw long lists and words as rows of one instance batch with `colors` and `values`, over an atlas that the sketch paints. An overlay draws unlit materials and custom materials with `fn unlit`. Lit materials, lines and particles draw nothing there (E1227). Keep the scene cheap under a sharp menu with `quality.set({ maxPixelRatio: 3, maxRenderScale: 0.5 })`, and measure the full-size canvas on the phone. Docs: `api/overlays`, `guides/phones#a-sharp-interface-over-a-softer-scene`.

## 10. Day and night: sun, sky and environment

```ts
import { emptyTimeOfDay, timeOfDay } from '@null3d/engine';

const skyLight = await assets.skyEnvironment();     // the sky's light; it follows setBackground({ sky })
const sun = scene.createDirectionalLight({ castShadows: true });
const day = emptyTimeOfDay();                       // filled in place by every call below
const sky = { ...timeOfDay(15).sky, cloudCoverage: 0.3 };
let hours = 15;
return {
  onUpdate(dt) {
    hours = (hours + dt / 10) % 24;                  // a 4-minute day
    timeOfDay(hours, {}, day);                        // sun or moon, sky, fog and exposure of the hour
    Object.assign(sky, day.sky);
    scene.setBackground({ sky }, { intensity: day.skyIntensity });
    scene.setEnvironment(skyLight, { intensity: day.skyIntensity });
    sun.setDirection(...day.light.direction);
    sun.setColor(day.light.color);
    sun.setIntensity(day.light.intensity);
    scene.setFog({ color: day.fog.color, density: 0.01, sunGlow: day.fog.sunGlow });
    post.set({ exposure: day.exposure });
  },
};
```

Move the sun in every frame, with the exact hour. Do not round the hour, or set the sun only when the hour has moved on a few minutes. The sun's shadows and the light shafts in the fog then stand still and jump in one frame. Two minutes of the clock turn the sun half a degree, and a low sun's shadows move far for that. `timeOfDay(hours, {}, day)` writes into one object, so the cycle allocates nothing.

At sunset the light's intensity reaches 0. It stays 0 until the sun is 5 degrees down, turns to the moon in that time, and then grows slowly. Add no light of your own from the sun's side after sunset: it reads as a flash or a second sunset. `skyIntensity` dims the sky to a deep blue. Then the sunset's sky fades into a navy night sky lit from the moon, whose disc the sky draws. Copy every field of `day.sky` each time: it holds the moon's sky as a second sky while night falls. The sky lights nothing by itself, so the sun light and the sky's environment light the scene.

An ambient or hemisphere light that stands for the sky follows the hour too. A fixed one lights sand, walls and roads as brightly under a starry sky as at noon. Scale it and cool it at night, and keep a faint share so shadows keep their shape. Choose exposure at the hour the scene shows longest. A demo stage gives the share of a town's lamps as `stage.lamps`. Docs: `concepts/lighting` ("A scene that shows a time of day").

For a landscape, use the physical sky instead. Its air hazes far hills blue and pale, its twilight lasts after sunset, and at night it shows the moon's phase and the stars. Pass `{ model: 'physical' }`, then in place of the two `setBackground` and `setEnvironment` lines and the fog:

```ts
const day = timeOfDay(hours, { model: 'physical' });
scene.setBackground({ atmosphere: { ...day.atmosphere, cloudCoverage: 0.3, aerialPerspective: 2 } });
```

Its `skyIntensity` is 1, so the environment takes no intensity. `aerialPerspective` scales the haze: 1 is the real air, which shows over kilometers, so a small scene takes more. Set `metersPerUnit` when the scene's units are not meters. Docs: `concepts/environment`, `api/environment`.

For clouds at real heights, such as a flight over a sea of cloud at sunset, give the physical sky `clouds` in place of `cloudCoverage`. Each layer has a kind and heights in meters, and `altitude` lifts the camera over them:

```ts
const clouds = {
  layers: [
    { kind: 'stratocumulus', base: 1500, coverage: 0.8 },
    { kind: 'cumulus', coverage: 0.3, towers: 0.4, top: 4500 },
  ],
  wind: 8,
} as const;
scene.setBackground({ atmosphere: { ...day.atmosphere, altitude: 3000, time: hours * 3600, clouds } });
```

`time` drifts the layers and grows and decays the towers, so a timelapse sets it faster than the clock. High and Ultra march the layers, at more GPU time than the five keys' clouds. Low and Medium draw each layer as a flat plane. `scene.setCloudShadows({ distance: 4000 })` lets the layers shade the land and the water as they pass. Docs: `api/environment` ("Layered clouds", "Shadows of the clouds").

## 11. Physics with a library in the sketch worker

```ts
import RAPIER from '@dimforge/rapier3d-compat';

await RAPIER.init();
const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
const N = 1000;
const crates = scene.createInstances(geometry.box({ width: 1, height: 1, depth: 1 }), N, {
  material: materials.standard({ color: '#a0703c' }), dynamic: true,
});
const bodies = Array.from({ length: N }, (_, i) =>
  world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation((i % 10) * 1.1, 5 + Math.floor(i / 10), 0)));
bodies.forEach((b) => world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5), b));

return {
  onFixedUpdate() {
    world.step();
    const p = crates.positions, r = crates.rotations;
    for (let i = 0; i < N; i++) {
      const t = bodies[i].translation(), q = bodies[i].rotation();
      p[i * 3] = t.x; p[i * 3 + 1] = t.y; p[i * 3 + 2] = t.z;
      r[i * 4] = q.x; r[i * 4 + 1] = q.y; r[i * 4 + 2] = q.z; r[i * 4 + 3] = q.w;
    }
  },
};
```

WebAssembly physics libraries run in workers. The fixed step keeps the simulation stable at any frame rate. Check the library's own docs for allocation: some return new objects from `translation()`; prefer bulk-read APIs where the library has them. Docs: `guides/physics`. Physics in the sketch only moves what the player sees. A game whose server replays its simulation keeps the physics that decides a result in that simulation (recipe 25).

## 12. Minimap with a second camera

```ts
const MAP = 1 << 2;                                    // layer for map-only markers
const mapCamera = scene.createOrthographicCamera({ height: 200, near: 1, far: 500, position: [0, 300, 0] });
mapCamera.setRotationEuler(-Math.PI / 2, 0, 0);        // look straight down, north at the top
mapCamera.setLayers(1 | MAP);
const pass = render.addPass({ kind: 'scene', camera: mapCamera, writes: 'minimap', size: [256, 256] });
const map = materials.unlit({ map: textures.fromPass(pass) });
// Show `map` on a screen in the world. The pass leaves the screen out of the map by itself.
```

To save GPU time, draw the map every few frames: `render.setPassEvery(pass, 4)`. Do not pace it with the switch. Until a pass has been on for a frame, it is out of the plan while off, and switching it on compiles the render graph. After that, the switch only skips its recording. `setPassEvery` compiles nothing at any time. For a view of the scene shown on the canvas itself, use `scene.createView({ camera, rect })` instead. It draws after the camera's view, into a rectangle of the canvas, for a split screen or a picture in picture. Each view culls the scene again and costs one more scene draw at its rectangle's pixels. Docs: `guides/multiple-views`, `guides/custom-passes`, `api/render`.

## 13. Screenshots

```ts
// page.ts
shotButton.onclick = async () => {
  const blob = await engine.capture();          // the next frame, as a PNG
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'shot.png' });
  a.click();
};
```

The thread that draws reads the frame back and encodes it, so the canvas needs no `preserveDrawingBuffer`. After `destroy()` the call fails with E1414. For tests, use `bunx @null3d/cli shot` or hold-mode tests instead (`references/testing-and-debugging.md`). Docs: `api/engine`.

## 14. Video on a surface

A video element lives on the page. `engine.registerVideo` follows it there, and `textures.fromVideo` in the sketch shows it. The page sends one `ImageBitmap` per frame that the video presents, scaled to `maxSize`. The engine closes the image once it is on the GPU:

```ts
// page.ts
const video = Object.assign(document.createElement('video'), { src: '/intro.mp4', muted: true, loop: true, playsInline: true });
// In the page but out of sight: an element that display: none hides may give no frame.
Object.assign(video.style, { position: 'absolute', left: '-10000px', width: '1px', height: '1px' });
document.body.append(video);
engine.registerVideo(video, { name: 'intro', maxSize: 512 });   // 512 x 288: 576 KiB a frame
await video.play();                                             // muted, so no click is needed
```

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials, textures }) => {
  scene.setActiveCamera(scene.createPerspectiveCamera({ fov: 50, position: [0, 0, 1.6], target: [0, 0, 0] }));
  // The first frame gives the texture its size. Create it at setup, so no pipeline compiles during play.
  const screen = textures.fromVideo('intro', { mipmaps: false });
  scene.createMesh({ mesh: geometry.plane({ width: 16 / 9, height: 1 }), material: materials.unlit({ map: screen }) });
});
```

Keep a frame within the preset's upload budget, 2 MiB on Low: a frame larger than that drops the frames that come during its upload. A video with sound needs a click before it plays. `texture.destroy()` or the function that `registerVideo` returns stops the frames. A cross-origin video needs `video.crossOrigin = 'anonymous'` and the server's CORS headers. Docs: `guides/video-textures`, `api/textures`.

## 15. A screen drawn on a canvas

An `OffscreenCanvas` is a texture, and a refresh uploads only the rectangle that changed. A score board is 512 square texels, and the score's rectangle refreshes at most 30 times a second.

```ts
const canvas = new OffscreenCanvas(512, 512);
const context = canvas.getContext('2d', { willReadFrequently: true })!;   // cheap pixel reads
const board = textures.fromCanvas(canvas, { refreshHz: 30 });
context.fillStyle = '#0c1420';
context.fillRect(0, 0, 512, 512);
context.font = 'bold 88px sans-serif';
scene.createMesh({ mesh: geometry.plane({ width: 2.2, height: 2.2 }), material: materials.unlit({ map: board }) });
// In onUpdate, when the score changes, paint the score's rectangle and refresh only that part:
context.fillRect(32, 32, 448, 96);
context.fillText(String(score), 32, 32);
board.refresh({ x: 32, y: 32, width: 448, height: 96 });                  // uploads only those texels
```

The rectangle counts from the canvas's top-left corner. `fromCanvas` puts the canvas's last row at the bottom of a plane, so the canvas stands upright. `refreshHz` caps the canvas reads. A call that comes sooner reads nothing. The next read covers both rectangles. A 256 x 256 rectangle is 256 KiB, well within the upload budget at 30 Hz. Ask for the 2D context with `willReadFrequently: true`. Docs: `api/textures#canvases`, `cookbook/index`.

The screens example add-on in `examples/addons/screens` wraps this pattern: `createScreen` draws its first picture in the setup, adds a refresh rate per screen, an LCD look by distance, a boot glitch, and `screen.pointOf(event)` for a click on the canvas. A screen's mesh is a plane with texture coordinates, so a click on it lands on a canvas pixel without plane maths. Docs: `guides/screens`.

## 16. Custom full-screen effect

```ts
const pixelate = /* wgsl */ `
  struct Uniforms { size: f32 }

  fn effect(input: EffectInput) -> vec4f {
    let px = max(uniforms.size, 1.0);
    let center = (floor(input.pixel / px) + 0.5) * px;   // the middle of this pixel's block
    return effectColor(center / input.size);
  }`;

const blocks = post.addEffect({ wgsl: pixelate, uniforms: { size: 4 } });
post.setEffectUniform(blocks, 'size', 8);
```

The effect runs on HDR color before bloom and the tone curve. The engine joins an effect that reads only its own pixel into the pass of the effect before it, at every render scale. It folds the last pass into the final pass while bloom, depth of field, FXAA and sharpening are off and the render scale cannot drop. So per-pixel looks can stay separate effects. An effect that calls `effectDepth` or `effectDistance` reads the scene's depth. Docs: `guides/custom-passes`, `api/post`, `references/shaders.md` section 6.

## 17. Very large worlds

```ts
// page.ts
await createEngine({ canvas, sketch, largeWorld: true });
```

```ts
// sketch.ts: keep vertex data small; put large coordinates in object positions and batch origins
const tileCenter = computeTileCenterEcef(x, y, zoom);          // JavaScript numbers are 64-bit
const tile = scene.createMesh({ mesh: buildTileRelativeTo(tileCenter), material });
tile.setPosition(tileCenter[0], tileCenter[1], tileCenter[2]); // stored as a cell plus a small offset

const trees = scene.createInstances(treeMesh, 5000, { material: bark, origin: tileCenter });
// trees.positions rows are relative to the origin, so they stay small and precise
```

The engine stores positions relative to cells 1,024 m wide, and each frame it sends the GPU one camera-to-cell offset per cell in use. So objects millions of meters from the origin do not jitter, and static objects stay on the GPU without re-uploads. With `largeWorld: true`, setters keep each position exact: without it, a position you set moves in steps of 0.5 m at the Earth's radius. Batch origins work in both modes. Vertex positions must be small offsets from their object's center, and batch rows small offsets from the batch origin. At most 512 cells are in use at once: keep thinly spread content under a few parents, which share their root's cell. When they run out, the console warns once, and new far content jitters. Docs: `concepts/large-worlds`.

## 18. Move a player with keys, a gamepad or touch

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials, input }) => {
  scene.setActiveCamera(scene.createPerspectiveCamera({ fov: 50, position: [0, 4, 10], target: [0, 0, 0] }));
  scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3 });
  scene.createAmbientLight({ intensity: 0.4 });
  const player = scene.createMesh({
    mesh: geometry.box({ width: 1, height: 1, depth: 1 }),
    material: materials.standard({ color: '#4a8cff' }),
    dynamic: true,
  });
  input.actions.define({
    left: ['KeyA', 'ArrowLeft', 'GamepadLeftStickLeft', 'GamepadDpadLeft'],
    right: ['KeyD', 'ArrowRight', 'GamepadLeftStickRight', 'GamepadDpadRight'],
    jump: ['Space', 'GamepadA'],
  });
  let x = 0, y = 0, vy = 0, fingers = 0;
  return {
    onUpdate(dt) {
      let steer = input.value('right') - input.value('left');            // -1 to 1
      // Touch: a finger on the left or right half steers, and a second finger jumps.
      if (input.pointer.isTouch && input.isDown('Mouse0')) steer = input.pointer.ndcX < 0 ? -1 : 1;
      const secondFinger = input.touches.length === 2 && fingers < 2;
      fingers = input.touches.length;
      if (y === 0 && (input.wasPressed('jump') || secondFinger)) vy = 6;
      vy -= 20 * dt;
      y = Math.max(0, y + vy * dt);
      if (y === 0) vy = 0;
      x += steer * 5 * dt;
      player.setPosition(x, y + 0.5, 0);
    },
  };
});
```

An action names the keys and buttons for one move, so keyboard and gamepad players share one code path. With `value`, a stick pushed part of the way steers slowly, and a key steers at full speed. Touch has no keys: the first finger presses `Mouse0` and moves `input.pointer`, and `input.touches` lists every finger. Give the canvas `touch-action: none` in the page's CSS, or the browser scrolls the page and cancels the touches. Input changes once per frame, before `onUpdate`, and a tap shorter than a frame still counts as a press. Docs: `api/input`.

## 19. Camera that follows a moving object

```ts
import { defineSketch, vec3 } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials, input }) => {
  const camera = scene.createPerspectiveCamera({ fov: 50 });
  scene.setActiveCamera(camera);
  scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3 });
  scene.createAmbientLight({ intensity: 0.4 });
  const player = scene.createMesh({
    mesh: geometry.box({ width: 1, height: 1, depth: 1 }),
    material: materials.standard({ color: '#4a8cff' }),
    dynamic: true,
  });
  const at = vec3.create();                  // scratch arrays, made once
  const eye = vec3.create();
  const offset = vec3.create();
  vec3.set(offset, 0, 4, 10);                // above and behind the player
  let x = 0;
  return {
    onUpdate(dt) {
      x += (input.value('ArrowRight') - input.value('ArrowLeft')) * 5 * dt;
      player.setPosition(x, 0.5, 0);
    },
    onLateUpdate() {
      player.getWorldPosition(at);           // this frame's position, after onUpdate moved it
      vec3.add(eye, at, offset);
      camera.setPosition(eye[0], eye[1], eye[2]);
      camera.lookAt(at[0], at[1], at[2]);
    },
  };
});
```

`onLateUpdate` runs after the engine updates transforms and before it culls and draws. So `getWorldPosition` gives the player's place in this frame, and the camera's move shows in the same frame. In `onUpdate` the same code reads the previous frame's place. The camera then trails the player by a frame, which shows as jitter at speed. For a softer follow, keep the camera's own position in a vector. Ease it toward `eye` with `vec3.lerp` and the factor `1 - Math.exp(-lambda * dt)`, where `dt` is the argument that `onLateUpdate` gets. Docs: `api/sketch`, `api/time`.

## 20. Water and mirror floors with a reflection

```ts
import { defineSketch } from '@null3d/engine';

const water = /* wgsl */ `
#import null3d::reflection::{rippled_reflection}

var mirror: texture_2d<f32>;

struct Uniforms { ripple: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz;
    let slope = vec2f(cos(p.x * 3.1 + frame.time * 1.3), cos(p.y * 4.7 + frame.time * 1.9)) * material.ripple;
    s.normal = normalize(vec3f(-slope.x, 1.0, -slope.y));
    let place = rippled_reflection(camera.viewProjection, input.relativePosition, s.normal, vec3f(0.0, 1.0, 0.0), 2.0);   // the ripples bend the reflection; 2 is about how far off the mirrored things stand
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, place.xy, 0.0).rgb, place.z);
    return s;
}
`;

export default defineSketch(({ scene, geometry, materials, textures, render }) => {
  scene.setBackground({ sky: { sunPosition: [0.4, 1, 0.5] } });
  scene.setActiveCamera(scene.createPerspectiveCamera({ position: [0, 2.5, 8], target: [0, 0.5, 0] }));
  scene.createDirectionalLight({ direction: [-0.4, -1, -0.5], intensity: 2.5 });
  scene.createMesh({ mesh: geometry.box(), material: materials.standard({ color: '#e03030' }), position: [0, 0.5, 0] });
  // The camera's view mirrored across the water's plane; nothing below the plane shows in it.
  const pass = render.addPass({ kind: 'reflection', writes: 'water', plane: { point: [0, 0, 0] } });
  const surface = materials.shader({
    wgsl: water,
    color: '#0b2a33',
    roughness: 0.05,
    uniforms: { ripple: 0.08 },
    textures: { mirror: textures.fromPass(pass) },
  });
  const plane = scene.createMesh({ mesh: geometry.plane({ width: 30, height: 30 }), material: surface });
  plane.setRotationEuler(-Math.PI / 2, 0, 0);
  return {};
});
```

The engine lights `s.reflection` with the material's Fresnel, so water reflects little straight down and much at a low angle. For a mirror floor, drop the ripples and give the material `metalness: 1, roughness: 0` (a dark polished floor keeps `metalness: 0`). The pass draws the sky, the sun's light and shadows, and the point, spot and area lights that it sees. The preset sets its size (`quality.set({ reflectionScale })`): pass `scale: 1` for a sharp mirror, or `every: 2` to draw it in every other frame. Depth tint, foam and soft shores: read the depth behind the sheet with `sceneInputs: ['sceneDepth']`. The water's depth is the gap between the sheet and the surface behind it: convert `input.fragCoord.z` with `engine_frame.camera_range` and subtract it from `sceneDistance(uv)`. Fade the alpha over the end of that gap and the shore ends softly. Or use the height-field water recipe in `guides/custom-passes`. For a river or a lake, use `createWater` from `@null3d/water` instead: one shape gives either body, with waves that the current carries, foam, a soft shore or a bed of the shape's own, caustics, a reflection whose cadence follows the preset, and `createUnderwater` for the view from below. A slow stream takes a small `waveAmplitude`, which leaves the surface nearly flat while its fine ripples stay. A pool, a basin or a fountain is small beside a long swell. Give such a body `windRipple`, and a gust shows as short crests of its own rather than one flat tilt of the whole surface. For wakes, ripples from a fall or a fish, and foam that drifts with the current and thins out, give the water or the sea a `state` grid (`createWaterState` makes one to share) and call `state.push({ x, z, radius, strength, foam, impulse })` each frame before `water.update()`; `water.state.texture` serves a custom water shader too. For swell that slows, stands up and breaks on a beach, with a wash that runs up the sand and leaves a wet line that dries, give the ocean a `shore`: the box of its map, and a `depthAt(x, z)` function that returns the water's depth in meters, positive under the surface and negative on land. The sea bakes the map once and draws its own surf and wash meshes over the sand, on every GPU path. Keep the whole active band inside the box's inner 88% on every side, because the outer 6% fades the shore to nothing; `ocean.setShoreDrawn(false)` leaves it out at run time for speed. Build water by hand only for a shape the add-on does not take. A custom material takes up to six textures of its own, also when it reads the depth, so the mirror joins it. Docs: `api/water`, `api/render`, `shaders/surface-functions`.

## 21. Fire, smoke and sparks with particles

```ts
import { defineSketch } from '@null3d/engine';
import { createParticles, particleTextures } from '@null3d/particles';

export default defineSketch(async (ctx) => {
  const { scene, geometry, materials, textures, post } = ctx;
  post.set({ bloom: { intensity: 0.4, threshold: 1 } });
  scene.setBackground('#10131a');
  scene.setActiveCamera(scene.createPerspectiveCamera({ position: [0, 1.8, 5], target: [0, 0.8, 0] }));
  scene.createAmbientLight({ intensity: 0.3 });
  const ground = scene.createMesh({ mesh: geometry.plane({ width: 20, height: 20 }), material: materials.standard({ color: '#2a2622' }) });
  ground.setRotationEuler(-Math.PI / 2, 0, 0);
  const fire = await createParticles(ctx, {
    ...particleTextures.flame(textures),
    rate: 60,
    lifetime: [0.5, 0.8],
    shape: { type: 'cone', radius: 0.25, angle: 0.2 },
    speed: [0.8, 1.4],
    size: [0.5, 0.7],
    sizeOverLife: [1, 0.7, 0.2],
    colors: ['#ffb35c', '#ff7a2a'],
    intensity: 4,
    alphaOverLife: [0, 1, 0],
    softness: 0.3,
  });
  const smoke = await createParticles(ctx, {
    ...particleTextures.smoke(textures),
    blending: 'normal',
    position: [0, 0.8, 0],
    rate: 10,
    lifetime: 4,
    shape: { type: 'disc', radius: 0.2 },
    speed: 0.6,
    drag: 0.5,
    wind: [0.4, 0.5, 0],
    turbulence: 0.3,
    size: [0.6, 0.8],
    sizeOverLife: [0.6, 2.5],
    colors: ['#3a3a40', '#2c2c30'],
    alphaOverLife: [0, 0.5, 0],
  });
  const sparks = await createParticles(ctx, {
    ...particleTextures.spark(textures),
    rate: 30,
    lifetime: [1, 1.6],
    shape: { type: 'cone', radius: 0.2, angle: 0.5 },
    speed: [1.5, 3],
    gravity: [0, -2, 0],
    turbulence: 0.2,
    facing: 'velocity',
    stretch: 0.05,
    size: [0.02, 0.03],
    colors: ['#ffb347', '#ff8c30'],
    intensity: 6,
    colorOverLife: ['#ffffff', '#ff5020'],
    alphaOverLife: [1, 0],
  });
  const systems = [fire, smoke, sparks];
  return {
    onLateUpdate() {
      for (const system of systems) system.update();
    },
  };
});
```

Additive blending (the default) suits fire, sparks and glows, which need no order. Smoke takes `blending: 'normal'`. `softness` fades particles where they meet the ground. `lit: true` lights smoke, mist and dust with the scene's sun, shadows, sky and lamps. Keep fire and sparks unlit, because they give light. `joined: true` with `follow` makes one smooth trail behind an object. `lights: { count, intensity, range }` lets sparks light what is near them. `maxScreenSize` bounds the cost of wide particles near the camera. With `follow: object`, a system emits from a moving object, and its particles stay in the world, as a torch's smoke trail does. Bursts, sub-emitters for fireworks and splashes, and the ground: `api/particles`.

## 22. Terrain from a height field

```ts
import { defineSketch } from '@null3d/engine';
import { createTerrain, terrainTextures } from '@null3d/terrain';

/** Hills with a valley that runs along z, in meters. */
const ground = (x: number, z: number) =>
  30 * Math.sin(x * 0.012) * Math.cos(z * 0.01) + 8 * Math.sin(x * 0.05 + z * 0.03) +
  -20 * Math.exp(-(z * z) / (2 * 220 * 220));

export default defineSketch((ctx) => {
  const { scene, textures } = ctx;
  const camera = scene.createPerspectiveCamera({ fov: 55, near: 0.5, far: 4000, position: [0, 60, 320] });
  camera.lookAt(0, 10, 0);
  scene.setActiveCamera(camera);
  scene.createDirectionalLight({ direction: [-0.5, -1, -0.35], intensity: 3, castShadows: true, shadow: { distance: 260 } });
  scene.createAmbientLight({ intensity: 0.5 });

  const layers = terrainTextures(textures, { size: 128, seed: 7 });
  const terrain = createTerrain(ctx, {
    size: 1000,
    height: ground,
    resolution: 256,
    layers: [
      { map: layers.grass, tile: 6, roughness: 1, heightFrom: 'alpha' },
      { map: layers.soil, tile: 10, roughness: 1, heightFrom: 'alpha' },
      { map: layers.rock, tile: 7, roughness: 0.85, heightFrom: 'alpha' },
      { map: layers.snow, tile: 12, roughness: 0.7, heightFrom: 'alpha' },
    ],
    maxLevel: 6,
    camera,
  });

  // Seat an object on the ground with heightAt, since the terrain carries no collision.
  const at = [120, 0, -60];
  scene.createMesh({
    mesh: ctx.geometry.sphere({ radius: 3, widthSegments: 10, heightSegments: 6 }),
    material: ctx.materials.standard({ color: '#6d6559', roughness: 0.95, flatShading: true }),
    position: [at[0], terrain.heightAt(at[0], at[2]) + 3, at[2]],
    castShadows: true,
    receiveShadows: true,
  });

  const eye = [0, 0, 0];
  return {
    onUpdate() {
      // The ground follows the camera: fine blocks near it, coarse blocks far away.
      camera.getPosition(eye); // under a parent: getWorldPosition, in onLateUpdate
      terrain.update(eye);
    },
  };
});
```

The quadtree splits a block by the screen error of its cells. The camera's position, field of view and the preset's `lodThreshold` set that error, so a still camera costs no work. The quadtree walk and the block build run in the add-on's WebAssembly module on the engine's job workers. The thread that runs the sketch only starts them. Every pixel lights from normals that the add-on bakes over the ground, so the far hills keep their relief. Set `bakedNormals: false` to light from the mesh's own normals. Read `heightAt` and `normalAt` to place objects, and call `terrain.destroy()` to free the ground. The layers blend by a splat map that the add-on fills from the height and the slope by default. Each layer's own height pushes it through its neighbours at a boundary, and `contrast` sets how strongly. Give `splat` to paint the weights yourself. Each block also morphs toward its parent block's surface before it hands over, so the ground does not pop as the camera moves; `morph: false` switches each block at once. Docs: `api/terrain`. The ground also gives the scene its height field for the sun's shadow past the last cascade, so far hills and mountains shade the land and the volumetric fog's air; `farShadows: false` leaves the scene's own map alone (`api/environment#shadows-from-a-height-map`).

A color map alone looks flat up close. For ground that the camera walks on, use `maps: terrainMaps(textures, { layers: ['grass', 'soil', 'rock', 'snow'], seed: 7 })` in place of the four `map` fields. Add `steepFaces: true` for cliffs, `farTile` on rock, `variation: true`, and `wetness: { height: waterLevel }` beside water. `variation`, `wetness` and `farTile` need `maps`. For maps of your own, load the images with `assets.loadImageBitmap(url)`, and with `{ colorSpace: 'linear' }` for every map but the color.

Rocks, walls and roots on such ground show a hard line at their foot. Blend them in: `const ground = groundPicture(ctx, terrain.ground())`, then `groundedMaterial(ctx, { ground, map, normalMap, height: 0.18 })`, both from `@null3d/engine/ground`. `height` is how high the grass climbs in meters. The material uses all six texture slots, so the object brings two maps: `map`, and `normalMap` or a packed `surfaceMap` (normal x and y, roughness, occlusion). Sink each rock a little into the ground. For a wide terrain, pass `center` and `size` to cover the place where the camera comes close.

Sunlit ground casts no shadow on a room below it. Give a cellar or a tunnel a closed ceiling mesh with `castShadows: true`.

## 23. Outdoor land with an edge the camera never sees

Past the edge of the land, the camera sees the plain background below the horizon. Set the fog's `background` share to 1 to give the sky and the background the fog of a surface at the camera's far plane. The fog then blends that edge. At `background: 0` (the default) the background takes no fog, so hide the edge with geometry, and keep the camera inside it:

```ts
import { createOrbitControls } from '@null3d/controls';

const controls = createOrbitControls(ctx, camera, {
  target: [0, 2, 0],
  enableDamping: true,
  maxDistance: 60,       // the target's highest point plus this stays below the ring's lowest crest
  maxPolarAngle: 1.85,   // a little past level; the ground clamp stops the camera lower down
});
```

- A ring of hills or mountains stands around the land. Its lowest crest stands above the highest point the camera can reach, so every line of sight below the horizon meets ground.
- After `controls.update(dt)`, move `controls.target` back inside the land when a pan takes it out, and move the camera by the same amount. Lift a camera that dips under the ground along its orbit, at the same distance from the target. Then a push against the ground never pulls it closer.
- Where a valley must run out of the scene, stand a row of unlit, blended sheets across its far end, in the fog's color. Each hides more than the one before. Give them `fog: false` and `depthWrite: false`.
- Give far scenery `receiveShadows: false`. The automatic shadow distance measures to the far side of each receiver's bounds, so a far mountain that receives shadows makes the near shadows coarse.

Docs: `concepts/environment` (Where the land ends) has the ground clamp and the haze sheets in code, `api/controls`, `concepts/shadows`.

## 24. Trees that sway in the wind

null3D has no plant generator. Draw trees from a glTF model, such as one exported from Blender, or from a mesh that you build in code. Draw each species' copies as one instance batch, so the engine gives them levels of detail and culling.

To make the trees sway, give them one custom material whose vertex offset reads the wind add-on's field:

```ts
import type { Camera, SketchContext } from '@null3d/engine';
import { createWind } from '@null3d/wind';

/** The distance from the camera out to which the trees move, in meters. */
const SWAY_DISTANCE = 120;

/** Copies of one tree from a glTF file, swaying in the wind. Call `update` in each frame. */
export async function swayingTrees(
  ctx: SketchContext,
  camera: Camera,
  wgsl: string, // the wind page's sampling blocks, then a vertexOffset that reads the uniforms
  url: string,
  count: number,
) {
  const wind = createWind(ctx, { camera, box: 256 });
  const { field } = wind;
  const sway = ctx.materials.shader({
    wgsl,
    // Past this distance the offset is zero, so far trees and their cached shadows stand still.
    swayDistance: SWAY_DISTANCE,
    textures: { wind: field.texture },
    uniforms: {
      origin: field.origin,
      size: field.size,
      layer: field.texture.layer,
      base: field.air.base,
      gust: field.air.gust,
      swirl: field.air.swirl,
      sent: field.air.sent,
      surge: field.air.surge,
      swayDistance: SWAY_DISTANCE,
    },
  });
  let texture = field.texture;
  const model = await ctx.assets.loadGltf(url);
  const mesh = model.find('Tree')?.mesh;
  if (!mesh) throw new Error(`${url} has no node named Tree with a mesh`);
  // One batch for the species: write each copy's place, turn and size into its rows.
  const trees = ctx.scene.createInstances(mesh, count, { material: sway });
  return {
    trees,
    update() {
      // The field steps first, then the material takes its newest layer and the box's place.
      wind.update();
      // A preset change can make the grid again, with a new texture, or keep no grid.
      if (field.texture !== texture) {
        texture = field.texture;
        sway.setMaps({ wind: texture });
        sway.setUniform('size', field.size);
      }
      sway.setUniform('layer', texture.layer);
      sway.setUniform('origin', field.origin);
      sway.setUniform('sent', field.air.sent);
    },
  };
}
```

- Copy the two sampling blocks from the wind page into the material's WGSL, ahead of its `vertexOffset`.
- In `vertexOffset`, read the air at the tree's root, `object.position`, with `wind_reading` and `wind_sample`. Bend each vertex by its height share squared, so the foot stays put. The bend is in the world, and the offset is in the mesh's own space, so return `bend * object.normalMatrix`, with the matrix on the right. Without it, each turned copy leans its own way.
- For gusty weather, call `wind.setSurges({ strength: 8 })`: long gusts blow hard for a few seconds, each from a heading of its own. Add `wind_surge_spring(reading, 0.4, 0.2)` to the sampled air before the bend, so a tree overshoots as a gust arrives and swings back past rest as it dies. Give `surge` to the material again after `setSurges`.
- Fade the offset to nothing by `swayDistance`, and declare the same distance on the material. A far tree then stands still, and the far shadow cascades stay cached.
- In each frame, after `wind.update()`, call `wind.field.pace(spring, damping, pace)` and give the material the most that its tips move in a second: `tree.setSwaySpeed(flat, perScale)`. Take it from the offset's formula: the lean for each meter a second of air times `pace[1]`, plus the reach of each sine times its rate. Use `perScale` where the lean grows with the copy's scale. Without it the far shadow maps draw every frame, which is the largest shadow cost of a wood on a phone.
- Past the last level, draw the far trees as cards from `@null3d/impostors`.
- `handOverToCards(meshes, cards.batch, switchDistance)` sets the distance bands of the meshes and the cards. A tree then moves from its mesh to its card with one dither.

To cover a hill with grass, use `@null3d/grass`. Await `createGrass(ctx, { height, area, count, seed, mask, wind, camera })` in the sketch's setup. It places tufts of bent blades on the ground by integer hash, in clumps that share a height, a lean and a color (`clump` is their spacing in meters, and 0 is for a mown lawn), so one seed gives the same grass on every device, and `grass.fit(preset)` draws a preset's share. Give `mask` the ground where grass may grow, so no tuft stands in the water or on a stone. Give `wind` the wind add-on's field, and call `grass.setWindLayer(field)` in each frame, so the grass bends with the trees and answers the same gusts. A page that gives no field grows grass that stands still. Give the drawing `camera` to cull the tiles outside its view and thin the far tufts, whose blades widen so the ground stays covered, and each view, a shadow cascade included, then culls the kept list to its own box. Tufts too small to see then draw nothing. For wide ground, `drawDistance` ends the grass and `shadowDistance` its shadows, in meters, with a fade. On WebGPU a compute pass builds the blade list and writes its count; WebGL2 fills one instance batch for each tuft shape. The grass casts and receives the sun's shadows, and `swayDistance` stops the blades past that distance so a far cascade that only the grass reaches stays cached. Take it from `swayDistanceFor(quality.preset)` in the same package, and give `grass.setSwayDistance` the new one when the preset changes. Light from behind shines through the blades by default, strongest at the tips, in the grass's own color; the sun's shadow takes that glow away. Set `translucency` from 0 to 1 to change it (the default is 0.8 and 0 turns it off), and keep the default for a low sun behind the field.

Docs: `api/wind` (the sampling blocks and the vertex offset), `api/impostors`, `concepts/instances`, `api/grass`.

## 25. A game whose simulation a server replays

The rules run in a simulation that steps by ticks from a seed and an input log, which a server replays to check a score. The simulation takes its math from the maths entry, and builds the helpers that need a sine or an exponential on an exact math library:

```ts
// sim.ts: no null3D import but the maths entry, and no page API
import { createMath } from '@null3d/engine/math';
import * as quat from '@null3d/engine/math/quat';
import * as vec3 from '@null3d/engine/math/vec3';
import { acos, cos, exp, sin } from '@clockwork2/engine/dmath'; // named, so the bundle keeps four functions

const exact = createMath({ sin, cos, acos, exp }); // once: it allocates the helpers
const turn = quat.create();
const forward = vec3.create();
export const state = { position: vec3.create(), heading: quat.create(), speed: 0 };

export function tick(input: { turn: number; thrust: number }): void {
  exact.quat.setAxisAngle(turn, [0, 1, 0], input.turn * 0.05);
  quat.multiply(state.heading, state.heading, turn);
  state.speed = exact.math.damp(state.speed, input.thrust * 12, 4, 1 / 60);
  vec3.transformQuat(forward, [0, 0, -1], state.heading);
  vec3.scaleAndAdd(state.position, state.position, forward, state.speed / 60);
}
```

The page starts the engine with its listening off, because another library records the input, and sends the state to the sketch after each tick:

```ts
// page.ts
const engine = await createEngine({ canvas, sketch: new URL('./sketch.ts', import.meta.url), input: false });
// After each tick of the simulation:
engine.postToSketch('state', Float64Array.of(...state.position, ...state.heading));
```

```ts
// sketch.ts, in the setup: draw the latest state; decide nothing here
const position = vec3.create();
const heading = quat.create();
page.onMessage((name, data) => {
  if (name !== 'state') return;
  const next = data as Float64Array; // the position, then the heading
  vec3.set(position, next[0], next[1], next[2]);
  quat.set(heading, next[3], next[4], next[5], next[6]);
});
// In onUpdate: ship.setPosition(position[0], position[1], position[2]); ship.setRotation(heading[0], heading[1], heading[2], heading[3]);
```

- Never import `@null3d/engine` in the simulation. Its bundle holds engine code with a top-level `FinalizationRegistry`, so a replaying engine's scan refuses it. A bundler that keeps namespaces whole also brings `Math.sin` and `Math.random` (`references/testing-and-debugging.md`, section 8).
- The sub-paths `@null3d/engine/math/vec3`, `/quat`, `/mat4` and `/math` hold the exact helpers. `createMath` builds `quat.setAxisAngle`, `fromEuler`, `rotateX`, `rotateY`, `rotateZ` and `slerp`, `vec3.angle` and `math.damp`. The random helpers and `color` are drawing only.
- Input, pointer events on objects, raycasts, controls and physics in the sketch are not in the input log. Anything that decides a result runs in the simulation: hit-test the recorded pointer against the simulation's own shapes, with its own camera.
- The sketch draws the state it gets, with the main entry's helpers. It never computes the state again: an exact library and `Math` can differ in the last bit.
- The state goes to the sketch once per tick, where rule 7 of the skill keeps other messages rare. Send only the numbers that the sketch draws, in a small typed array, and a new one each time. A display can draw more frames than there are ticks. Send the last two ticks' poses and how far the frame is between them, and blend them in the sketch with `vec3.lerp` and `quat.slerp`.
- `engine.requestPointerLock()` fails with E1426 on an engine with `input: false`. A development build warns once for each kind when the sketch reads `ctx.input`, gives an object a pointer event handler or imports `@null3d/controls`.

When the result depends on where the player looks, the look is input and the camera is the simulation's. The page locks the pointer itself and records the mouse's movement each tick, as whole counts. The simulation turns the counts into a yaw and a pitch, and the sketch sets its camera to the pose in the state. The examples' deterministic simulation demo (`examples/replay/`) plays and replays a run this way:

```ts
// page.ts: the page's own lock, and whole counts in the log
canvas.addEventListener('click', () => canvas.requestPointerLock());
let turn = 0;
canvas.addEventListener('pointermove', (event) => {
  if (document.pointerLockElement === canvas) turn += event.movementX;
});
// In each tick: a browser can report a fraction of a pixel, so the fraction waits for the next tick
const counts = Math.trunc(turn);
turn -= counts;
log.push(counts);
step(state, counts);
```

```ts
// sim.ts: the camera's rotation, with createMath's exact helper
state.yaw = math.euclideanModulo(state.yaw - counts * 0.0024, 2 * Math.PI);
exact.quat.fromEuler(state.look, state.pitch, state.yaw, 0, 'YXZ');
```

To ship the engine as a folder of files that the game's own module imports, build a two-line entry with Vite and the null3D plugin. The entry is `export { createEngine } from '@null3d/engine'` and `export const SKETCH = new URL('./sketch.ts', import.meta.url)`. Set `base: './'`, `build.modulePreload: false`, `preserveEntrySignatures: 'exports-only'` and `entryFileNames: 'entry.js'`. Record the game's shader permutation words with `bunx @null3d/cli shaders record`. It holds each page at the low and high presets and drives each live page at every preset, on each GPU path: WebGPU, its compatibility mode and WebGL2. Use `--live` pages and `--click <selector>` when the page starts its engine on a click, and `--base` for the game's own server. Record against a development build of the folder (`vite build --mode development`), because a production build ignores `?permutations`, `?gpu` and `?preset`. Then name the list in the folder's config, `null3d({ shaders: { list: 'shader-permutations.txt' } })`, and build it in production. The build copies only the listed words' shader builds, and compiles nothing. Without a list it copies the release asset's whole set, gigabytes in thousands of files, and warns. An app that controls its browser frame, such as an Electron app, can also ship a subset of the GPU paths: `shaders: { gpuPaths: ['webgpu'] }` drops the WebGL2 shader files, which are most of the set, and a device without WebGPU then fails with E1308. Its build, package and whole-app download shrink; a page's own start is unchanged. Check every device and system the app ships on first. Docs: `guides/deterministic-simulation`, `guides/shader-builds`.


## 26. Sound that fits the scene

Lay the sound out in `sketch.ts` with `createSound`, update it in `onLateUpdate`, and start it from the page's speaker button (`examples/lib/sound-button.ts` shows the page's half). Four rules keep a mix from reading as noise.

Give every source a reach that matches what makes it. A loop's `far` is the end of its audibility: waves near water, an engine near its car, and nothing across the map. A bed that reaches a kilometer makes an opening view over open water roar, so set the same distances for a demo that a listener would expect standing there.

Never write a level as a step. A car that stops keeps its voice until its speed crosses a threshold, and the level then snaps from running to silence. Write the level along a curve that passes through zero, such as a smoothstep up from standstill. Smooth what the scene writes over the frame's own time: `level += (target - level) * Math.min(1, dt * 6)`.

Count the voices of a group. Its voices add as power, so three points at full level sound about 5 dB louder than a loop's one file. Give a group's points a lower level than a loop's. Write massed ambience, such as a wood's leaves, a crowd or rain on roofs, as one loop. Its level follows the density around the camera, never one source for each object.

Leave a group's members at one rate unless each source really differs. Each voice plays the file from its own point, so the copies never sound in step and do not comb. Spreading the rates buys nothing, and the group's pitch then changes as the nearest members change.

Check the mix at fixed camera places, not by ear alone. The opening pose should be silent where nothing makes a sound, each place should lead with the sound its view shows, and no level should move faster between frames than a listener would expect. An app can read each voice's gain while it drives the scene, as the add-on's own tests do.

Docs: `guides/audio`, `api/sound`.

## 27. Flags, awnings and laundry in the wind

`createCloth` from `@null3d/cloth` makes each piece with one call. Do not write a solver in the sketch, and do not move cloth with a sine in a custom shader. Give it the page's wind, so that one gust crosses the plants and the cloth:

```ts
import { createCloth } from '@null3d/cloth';
import type { Camera, SketchContext } from '@null3d/engine';
import { createWind } from '@null3d/wind';

/** A lane with washing, two awnings and a flag. Call `update` in each frame. */
export function lane(ctx: SketchContext, camera: Camera) {
  const wind = createWind(ctx, { camera, box: 128 });
  const cloth = createCloth(ctx, { camera, wind });
  // A list of places shares one mesh and one material.
  cloth.awning({
    at: [
      [-3, 2.8, 0],
      [3, 2.8, 0],
    ],
    width: 2.4,
    depth: 1.2,
    colors: ['#f4efe2', '#a63a32'],
  });
  cloth.flag({ at: [0, 6, -2], size: [1.8, 1.2], colors: ['#4b2e5e', '#e6b23a'] });
  // Walls shelter the lane, and the cloth knows nothing of them: `exposure` weakens its wind.
  cloth.sheet({
    corners: [
      [-1, 2.4, 4],
      [1, 2.4, 4],
      [1, 1, 4],
      [-1, 1, 4],
    ],
    exposure: 0.4,
  });
  return {
    update() {
      wind.update();
      cloth.update();
    },
  };
}
```

A low sun behind a sheet shows the light that passes through it. Hang cloth between the camera and the sun where the scene allows.

Docs: `api/cloth`.
