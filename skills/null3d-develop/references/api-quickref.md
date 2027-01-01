# null3D API quick reference

This is the API of null3D 0.1.0. Before using a part, read its docs page, as SKILL.md section 1 explains. Each heading names the doc ID with the full reference.

## Contents

1. Page: createEngine
2. Sketch: defineSketch and the context
3. Scene
4. Objects and transforms
5. Instance batches
6. Cameras
7. Lights
8. Geometry
9. Materials
10. Textures
11. Assets
12. Animation
13. Raycasting and queries
14. Input and controls
15. Post-processing
16. Render graph
17. Quality
18. Messages and UI
19. Debug
20. Math, color and time
21. Tasks on the job workers

## 1. Page: createEngine (`api/engine`)

```ts
import { createEngine } from '@null3d/engine';

const engine = await createEngine({
  canvas,                                        // HTMLCanvasElement, sized by CSS
  sketch: new URL('./sketch.ts', import.meta.url),   // the sketch module
  preset: 'auto',        // the default, highly recommended: the engine chooses, and a game's first run calibrates on every device; 'low' | 'medium' | 'high' | 'ultra' fixes the preset, as the developer's choice, and runs no calibration; later starts calibrate again from the stored preset after 30 s of lasting headroom in play or once the result is 4 weeks old with 5 starts; compatibility mode runs at most 'medium'
  targetFps: 'display',  // the minimum frame rate that the calibration and governor defend, never a limit: 'display' for 120 or 144 Hz games, or a whole number; default 60, or the display's rate where lower
  calibrationScreen: true,   // the default: the engine's small card over the canvas during the calibration of a first run, at most 6 s after the scene settles, or 8 s after a clear miss; false when the game draws its own from onProgress's 'calibration' stage, or for a page's background scene behind a still picture
  storageKey: 'my-game',     // the name of the player's pick and the calibration's result in localStorage; default the page's address, without its query and fragment address, which a new build can change
  maxPixelRatio: 2,      // cap for devicePixelRatio in place of the preset's cap
  minPixelRatio: 1,      // fewest device pixels per CSS pixel that the scene draws at: a floor for the render scale that follows the pixel ratio; default 1 where maxPixelRatio is below the preset's cap, else none; 0 takes it away
  antialias: 'msaa',     // 'msaa' | 'fxaa' | 'none' in place of the preset's mode: MSAA on Ultra, FXAA below it on every device. Ask for 'msaa' where thin lines carry the picture (wires, fences, railings, thin twigs, text in the scene). A phone or tablet on WebGPU without transient attachments draws FXAA even then
  depthPrepass: false,   // true draws opaque depth first, so each pixel shades once; presets: on for WebGL2, off for WebGPU
  gpuOcclusion: false,   // false keeps the GPU from skipping what large opaque objects hide (WebGPU only); on at High and Ultra on desktops
  softwareOcclusion: false,  // the same on WebGL2, on the job workers; presets leave it off; measure before keeping it
  keepTextureCopies: true,   // default true on phones and tablets, false on desktops: keep each texture's copy, so its map comes back after a GPU loss; false frees the copy. With copies, a page in the back/forward cache gives its GPU back (concepts/backends)
  shadowTiles: 8, shadowTileSize: 512, pointLightShadows: false,  // spot and point light shadows; the preset sets each
  heroTileSize: 2048,    // texels on each side of a hero shadow's tile: 1024, 2048 or 4096; the preset sets it
  shadowCascades: 3, shadowMapSize: 2048,  // directional shadows for each light whose shadow options name none: 1 to 4 cascades, 512 to 4096 texels; the preset sets each
  morphTargets: 8,       // WebGL2: the most morph weights drawn per object, 1 to 256; the preset sets it; WebGPU draws every weight
  cloudSteps: 32,        // volumetric cloud steps at start, 0 to 64 (0 draws the flat layer); the preset sets it: 0 on Low and Medium
  textureMemoryMiB: 200, geometryMemoryMiB: 100, shadowMemoryMiB: 8, maxPixels: 2_000_000, // lower the preset's fixed limits on textures, meshes, shadow maps and canvas pixels; a larger value counts as the preset's own; Ultra has none on desktops
  raiseLimits: { textureMemoryMiB: 1536 }, // raise those limits on purpose, on every preset whose own is lower; the preset's speed no longer holds, so measure first; phones and tablets keep 1,008 MiB of textures
  momentTransparency: false,  // true blends blended surfaces in the moment transparency layer, with no sort; every preset leaves it off
  gpu: 'auto',           // 'auto' | 'webgpu' | 'webgl2' (testing only)
  powerPreference: 'high-performance',   // the default; 'low-power' saves battery on devices with two GPUs
  latency: 'pipelined',  // or 'low'; 'pipelined' is the default
  memory: { maximumMiB: 1024 },          // the default and supported maximum; values to 4096 are per-device measurements (E1409 outside 256 to 4096)
  maxLabels: 4096,                       // the default; labels that ui.trackLabel holds at once, 1 to 65,536
  maxLabels3d: 256,                      // the default; labels that are planes of the scene, 0 to 65,536
  expectedObjects: 22000,                // the scene starts with room for this many objects (default 1,023) and never grows in play; it grows on its own past it
  onProgress: (stage, progress) => {},   // 'core-download' with progress { done, total, unit: 'bytes' }, 'core', 'sketch' after the setup (and after a calibration before play), 'calibration' with { done, total, unit: 'ms', preset } during a first run's calibration, 'texture-decode' and 'texture-upload' with { done, total, unit: 'textures', group } while each group's textures decode and reach the GPU, both out of the textures that the group's loads started (a decode can come before 'sketch'), 'pipelines' with { done, total, unit: 'pipelines' } from 'core' until the scene settles, then 'first-frame' with { done, total, unit: 'pipelines' }, the count of load.firstFramePipelines; 'memory-wait' before 'core' if the browser refuses memory for 10 s. A texture stage also gives perSecond, etaSeconds, texelBytesDone/texelBytesTotal (upload), fraction (the group's share of done work, 0 to 1, by texel bytes with full chains, never falls, 1 only once settled: draw a bar from it), and current { address, reason, seconds, stalled } with reason 'turn' | 'load' | 'decode' | 'upload' | 'first-frame' | 'full-chain'; stalled turns true after that stage has made no progress for 30 s, never for a turn or the first frame, and a group reports once a second while any of its work remains
  onSketchMessage: (type, data) => {},     // sketch messages from the start of setup, such as load progress
  onSketchError: (error) => {},            // each distinct error the sketch's own code threw in a frame, or that work named with ctx.engine.settleAfter rejected with; the engine keeps drawing
  debug: { view: 'lightmap-zero', lightMaps: true, lightMapDirections: false, metalEnvironment: 'off' },  // development only: the view and light-map switches from before the setup; ?view=, ?lightmaps=, ?lightmap-direction= and ?metal-env= win field by field
  onWorkerRetry: (worker, script) => {},   // a worker's script did not load and the engine started a second copy; the console warns too
  signal: controller.signal,             // abort to cancel the start; createEngine then rejects
  hold: 1.5,             // image tests: step the sketch to 1.5 s, draw that one frame, and run no frame loop
  input: false,          // another library records the input: no listeners, no pointer capture, ctx.input stays at rest
  transparent: false,    // true for a see-through canvas, with premultiplied alpha
  hdrDisplay: false,     // true shows light past white brighter, on an HDR screen with WebGPU
  hdr: true,             // false draws the 8-bit path; both paths honour toneMapped: false, apart from a blended surface on the HDR path
  sketchThread: 'worker',  // or 'main': sketch code on the page's thread, for DOM-heavy apps and debugging
  largeWorld: false,     // true for planet-scale scenes: setters keep positions exact far out
  preload: ['skinning', 'bloom'],  // features whose shaders load before the first frame, for games that fetch nothing in play (E1421 for an unknown name)
  leaveOut: ['local_lights', 'area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],  // lighting the scene never uses, so phones compile less on every GPU path; with any list, even [], a development build lists the unused kinds once the scene settles, and using a named kind throws E1449 there
  stats: true,           // the stats overlay from the first frame, or { collapsed: true }; ?stats shows it too, ?stats=off hides it
  still: true,           // the default: a view that holds still sharpens itself, then stops drawing; false draws every frame, as ?still-camera=off does
});
// createEngine rejects with an EngineError when the browser cannot run the engine (error.code)

await engine.firstFrame;                 // the GPU finished the first frame; rejects with the failure when the engine stops drawing first
await engine.texturesResident;           // every full mip chain is on the GPU: now remove the loading screen or the detail bar; rejects with E1109 on a sustained upload stall
await engine.resident();                 // the first view's first maps alone, for a scene whose loads name a later group: remove the loading screen here instead
await engine.resident('detail');         // the first maps of the loads with { group: 'detail' }; once, for the start
await engine.resident('detail', { full: true }); // the group's full chains: no texture of it still draws a reduced map
engine.postToSketch('difficulty', { level: 2 });            // an optional third argument lists transferables
const off = engine.onSketchMessage((type, data) => { /* ... */ }); // the first handler also gets earlier messages
off();                                   // every on... call returns a function that removes its handler
const stopFrames = engine.registerVideo(video, { name: 'intro', maxSize: 512 }); // the sketch follows it with textures.fromVideo('intro'); stopFrames() stops the frames
engine.detach();                         // single-page apps: canvas off the page, engine paused, scene kept
engine.attach(container);                // canvas back on the page; the engine resumes with no new start
engine.raiseLimits({ maxPixels: 30_000_000 }); // replaces the page's raiseLimits; without an argument, each limit is the preset's own again; no ctx.quality call raises one
engine.setPaused(true);                  // the first step after resuming counts no time
await engine.swapScene({ sketch, sketchData, onProgress, signal }); // replace the scene in place: workers, core, GPU device and canvas stay; resolves at the new scene's first frame. Stages: prepare, dispose, setup, texture-decode/upload, first-frame. A module that fails or an abort before dispose keeps the old scene; a setup that throws leaves an empty scene (E1427 while paused, checking the preset, in hold/replay/record, or during another swap)
engine.capabilities;  // { tier: 'webgpu' | 'webgpu-compat' | 'webgl2', threaded, features, limits, hdr, maxInstances, maxMaterials, maxCanvasSize, depth, directDraws, drawPath }
engine.mode;          // { build, latency, sketchThread, renderThread, jobWorkers, hold, preset, presetCheck, crashedStarts, memoryMaximumMiB, renderFallback, keepTextureCopies }
engine.quality;       // how the newest frame drew: { preset, antialias, antialiasSettled, pixelRatio, renderScale, lowestTier }; a new snapshot at each read
const metrics = await engine.measure(5);          // CPU time per thread and phase, GPU time, frame rates, memory, materials.used of materials.capacity, textures.residentBytes of textures.budgetBytes
//   metrics.updatedFps: frames per second whose scene update ran to its end; metrics.updateErrors: frames whose update threw
engine.stats(true);                               // the stats overlay on or off from the page, or options; the sketch's debug.stats shares it
const frame = await engine.captureFrame();        // the next frame's { width, height, pixels, frame }: RGBA8 rows, top row first; frame is the sketch frame it drew
engine.onFailure((error) => { /* error.code: E1302 GPU lost for good (error.gpu.cause 'too-heavy': this device cannot draw the scene, offer a smaller one; 'lost': another end), E1404 engine thread failed, E1438 two engine builds met; E1304 GPU out of memory, E1305 GPU rejected work; E1307 GPU driver refused a pipeline twice, its objects are missing */ });
engine.onStop(() => { /* once: destroy() began, or E1302, E1404, E1424 or E1438 ended the frames, after onFailure heard it; end the page's own loop */ });
engine.onGpuChange((state) => { /* 'lost': the GPU went away, show a panel; 'ready': the first frame after it is done. No 'ready' when the GPU is gone for good: onFailure hears E1302, then onStop */ });
engine.onSketchError((error) => { /* the sketch's update threw, or its named work (ctx.engine.settleAfter) failed, which before the scene settled also rejects engine.settled with E1448; the engine keeps drawing, and measure().updateErrors counts the failed updates; a handler that throws reaches the console */ });
engine.simulateGpuLoss();                         // acts out a driver reset; the engine recovers
await engine.destroy();                 // workers stop; wait before this page starts another engine. A new engine can start on the same canvas. Retry a failed start once, after E1404 or E1309 only, on a new canvas element: E1438 and E1424 stay until the caches are purged and the page reloads
await engine.destroy({ release: true }); // also frees the memory that the page keeps about 30 s for the next engine

const image = await engine.capture();             // PNG Blob of the next frame; E1414 after destroy()
const file = await engine.saveRecording();       // the ?record session so far as bytes, or undefined when the page does not record
await engine.inspect?.('objects');               // development builds only, so check that it exists: objects, object, setObject, setMaterial, stats, errors, graph, setQuality, highlight, info, lighting (the scene's lighting report); the page answers capture with { png, bytes }
const unbind = engine.labels.bind('hp-12', element);   // element follows the sketch's label 'hp-12'
await engine.requestPointerLock();                // in a click handler, for first-person controls; E1425 when refused, E1426 with input: false
// engine.registerVideo(video, { name }) shows a video element in the sketch, with textures.fromVideo (recipe 14)
```

In hold mode, `createEngine` resolves after the held frame, and `engine.captureFrame()` returns that frame. The page's `?hold=<seconds>` switch does the same and wins over the option (`guides/testing`).

## 2. Sketch: defineSketch and the context (`api/sketch`)

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async (ctx) => {
  const {
    scene, assets, materials, geometry, textures,
    input, time, quality, post, page, debug, engine, preferences,
    render, ui,  //
  } = ctx;
  // setup: create objects, load assets, await scene.warmUp()
  // preferences.reducedMotion: true when the user's system asks for less motion
  // preferences.onChange(() => { ... }) runs at the first frame after it changes; it returns a remover
  return {
    onFixedUpdate(step) {},  // 0 to n times per frame at a fixed rate (default 60 Hz), before onUpdate
    onUpdate(dt) {},         // once per frame, before transforms; dt is 0 after a pause, at most 0.25 s
    onLateUpdate(dt) {},     // after transforms, before culling: camera follow; its moves show this frame
    onDestroy() {},          // once, as the engine stops: remove timers and listeners; later calls throw E1420
  };
}, { fixedRate: 60, maxFixedSteps: 8 });  // optional; these are the defaults (E1214 out of range)
```

- `downloads: ['models/ship.glb', 'env/sky.ktx2']`, beside the other options, names the files that the setup loads. A live start begins them as soon as the module has loaded, two at a time in the list's order. The setup's loads take them with no second download. A load of a later file moves it to the front, with up to four at once. List only what the first frame waits for. An entry that is not an address throws E1214. Hold mode, replays and recordings ignore the list (`api/sketch`, "The download list").
- `lowestTier: false`, beside the other options, keeps the governor out of its lowest quality tier, as the page's `?tier=off` switch does. Use it when the sketch thread, not the GPU, limits the frames: the tier's smaller picture cannot help there (section 17).
- `serialLoadWarning: false` turns off a development build's warning for a setup load that started only after another load's file had arrived. Use it only when the second address comes from the first file.
- `lightingCheck: 'warn' | 'error' | 'off'` sets the scene's lighting check, which runs when the setup ends and before the next frame after a change; a move is not a change. It catches a visible mesh that draws black because no light path reaches it (W1446), one whose light map reads texture coordinates that the mesh lacks (W1443), and a shadow-casting spot or point light within 1 world unit of a large receiving surface (W1447), measured to the mesh's world bounds, so a light inside them is not named. `'warn'`, the default, warns once per mesh or light and cause in a development build, and a release build downloads none of its rules. `'error'` throws E1439 in every build, so an end-to-end test can fail on it: light the scene in the setup, or await the loads that light it. `'off'` checks nothing (`api/scene`, "The lighting check").

- `setup` can be `async`. The first frame waits for its promise, and `createEngine` resolves only after it. An error it throws makes `createEngine` reject.
- `ctx.engine.viewport` gives `{ width, height, pixelRatio }`: the canvas size in CSS pixels, and the pixel ratio the engine draws with. The engine reads them at the start of each frame. `ctx.engine.capabilities` holds the values of `engine.capabilities` on the page.
- `ctx.engine.firstFrame` resolves once the GPU has finished the first frame. Mark a later load whose builds would freeze play with `ctx.engine.settleAfter(work, { beforeFirstFrame: true })`: where pipeline builds stall the frames, as in Safari, `firstFrame` then resolves once that frame's pipelines are built, and the page shows the first frame once the marked work and its builds end (45 s at most). Start the downloads of later stages in its `then`, never with a frame count. Never await it in the setup, which the first frame waits for. Hold mode and replays resolve it after their last frame, so load what a held frame shows in the setup when `ctx.engine.held` is true.
- Residency groups: every texture load and code-made texture takes `group`, a name of your choice; `'first-view'` is the default. The first frame waits for the first view's textures alone. A later group uploads after them, in the order that the scene first named it. A scene names at most 30 groups (E1226).
- `ctx.engine.onGpuChange((state) => …)` hears `'lost'` when the GPU goes away and `'ready'` once the first frame after it is done. Save and stop the sound at `'lost'`, and do not wait for `'ready'`: it never comes when the GPU is gone for good, which only the page hears (`engine.onFailure`, E1302). (`guides/loading-screens`, "When the GPU goes away")
- `ctx.engine.resident(group)` reads the group at the call, and resolves at the first frame after it where the group is resident. So it waits for each new wave; never await it in the setup. A development build warns of a wait whose group no load names for 30 seconds, counted from the first frame or from a later wait. Add `{ full: true }` to wait for the group's full chains, so no texture still draws a reduced first map. (`api/engine`, "Residency groups")
- In `onLateUpdate`, `getWorldPosition` already gives this frame's positions, and setters show in the same frame. Structural changes made there, such as creating an object, wait for the next frame.
- Fixed steps fall due from sketch time. The first frame and the first after a pause run none. A frame runs at most `maxFixedSteps` and drops the rest. `time` keeps the frame's values during the steps, so count simulation time with `step`. Read `wasPressed` in `onUpdate`, because some frames run no fixed step.
- `rotation` takes a quaternion `(x, y, z, w)`. For a turn of `a` radians about an axis, put `sin(a/2)` along the axis and `cos(a/2)` in `w`. The engine scales one more than one per cent off unit length, so a mistyped quaternion still only turns the object.

## 3. Scene (`api/scene`)

| Call | Returns | Notes |
| --- | --- | --- |
| `scene.createGroup({ name, position, rotation, scale, parent, dynamic, layers })` | Group | Empty node for hierarchy |
| `scene.createMesh({ mesh, material, position, rotation, scale, parent, dynamic, layers, castShadows, receiveShadows, name })` | Mesh | Static unless `dynamic: true` |
| `scene.createInstances(mesh, count, { material, dynamic, colors, layers, origin, castShadows, receiveShadows })` | InstanceBatch; rows are relative to `origin`; shadow options hold for every row | Section 5 |
| `scene.instantiate(prefab, { name, position, rotation, scale, parent, dynamic, layers, castShadows, receiveShadows })` | PrefabInstance | A group holding one copy of a loaded glTF model, made with one batch of changes; `instance.find(name)` gives the copy's object of a node; `layers`, `castShadows` and `receiveShadows` reach every object of the copy and the rows of its instance batches; `instance.destroy()` removes the whole copy |
| `scene.clone(obj)` | same type | Copies the object and every object below it, lights and cameras included, under the same parent |
| `scene.find(name)` | Object3D or undefined | The first live object with the name; use at setup, not per frame |
| `scene.createPerspectiveCamera({ fov, near, far, position, target, layers })` | PerspectiveCamera | fov is vertical, in degrees. Cameras are dynamic by default |
| `scene.createOrthographicCamera({ height, near, far, position, target, layers })` | OrthographicCamera | Or left, right, top, bottom in place of height |
| `scene.setActiveCamera(camera)` | | The camera the canvas shows |
| `scene.createView({ camera, rect })` | SceneView | Draws the scene again from `camera` into a rectangle of the canvas, after the camera's view and in the same frame: a split screen or a picture in picture. `rect` is `[x, y, width, height]` as fractions from the canvas's top-left. `view.setCamera`, `view.setRect` (a layout change, not every frame), `view.destroy()`. `view.screenToRay`, `view.worldToScreen`, `view.contains` and `scene.viewAt(x, y)` pick in its image (`guides/multiple-views`) |
| `scene.createDirectionalLight(opts)`, `createPointLight`, `createSpotLight`, `createHemisphereLight`, `createAmbientLight` | Light | Section 7 |
| `scene.setBackground('#rrggbb')` or `scene.setBackground(texture)` | | Any color input (section 20), or a texture that fills the view behind every object, stretched to the view's shape |
| `scene.setBackground({ sky: { sunPosition, turbidity, rayleigh, mieCoefficient, mieDirectionalG, cloudCoverage, time } })` | | The Preetham daylight model with a sun disc and clouds; `api/environment` lists each setting and its default. Clouds move with `time` times `cloudSpeed`; `cloudCoverage: 0` draws none. To change their speed during play, keep `cloudSpeed` fixed and add `dt` times the speed factor to `time`: a new `cloudSpeed` makes the clouds jump. The High and Ultra presets draw volumetric clouds from the same settings, and `quality.set({ cloudSteps })` reaches them on any preset. The governor does not lower those steps; a `quality.setBudget` whose scale sets fewer steps lets it. Lights nothing by itself: `assets.skyEnvironment()` lights with it |
| `scene.setBackground({ atmosphere: { sunPosition, sunIntensity, haze, aerialPerspective, metersPerUnit, moonPosition, moonIntensity, stars, starMap, starTurn, cloudCoverage, time } })` | | The physical sky: Rayleigh, Mie and ozone, twilight, moon and stars. `starMap` takes real stars from `await assets.starMapFromData(list)`, and `timeOfDay(hours, { model: 'physical', starLatitude })` gives `starTurn`, which turns them. Its air also hazes distant objects (`aerialPerspective: 0` turns that off). The sun's light is in a directional light's units. The Low preset draws the analytic sky in its place. The High and Ultra presets draw volumetric clouds, as the analytic sky does. `clouds: { layers: [{ kind, base, thickness, coverage, density, size, towers, top, lifetime, opacity }], wind, windDirection, boil, growth, variety, definition, seed }` draws up to four layered cloud layers at real heights in meters in place of the five flat cloud keys: kinds `'stratus'`, `'stratocumulus'`, `'cumulus'`, `'cumulonimbus'` (towers with anvils), `'altocumulus'`, `'cirrus'` (a sheet). The camera can fly over them, with `altitude`. `time` drifts them and grows the towers. Presets with `cloudSteps` march them; the others draw each layer as a plane |
| `scene.setCloudShadows({ intensity, distance, height, clouds, time })` or `null` | | The sky's clouds shade the scene, off by default. They fall on everything the main directional light lights, also where `receiveShadows` is off, but not on unlit materials. The light needs no `castShadows`. Point it the way the sky's sun shines. Layered `clouds` of the atmosphere match their shadows everywhere; clouds from `cloudCoverage` stand at `height` and match near the origin alone. `clouds` here names layers that cast shadows and draw nowhere, for a scene with its own clouds or a plain background. As the sun sinks from 12 to 5 degrees above the horizon, the patches give way to one even shade, which stays until the sun has set, so lower `intensity` for a golden hour that must keep its full light. `distance` counts in every direction from the main camera, so raise it for a camera that flies high. Fade them with `intensity`, 0 to 2: 0 keeps the shaders ready, above 1 darkens the patches, `null` drops them. As the clouds close they also dim the light of `assets.skyEnvironment()` and of a live probe grid's bounce, by one value for the whole view; an ambient light, a hemisphere light or an HDRI that you set stays, so dim it yourself for a storm. The volumetric fog reads the cloud shade at each cell where the map reaches, so rays between the clouds show through it; past the map's distance it takes the mean, and its grid then ends one slice sooner, where lamps lose their glow. Do not also dim the sun by hand |
| `scene.setHeightMap({ size, resolution, heights, intensity })` or `null` | | The terrain height map that casts the sun's shadow past the last cascade. The square ground is centered on the origin, `size` meters along each side, with `resolution` samples along each side (2 to 4,096, default 256; above 256 blends down to 256). `heights` is a Float32Array of `resolution * resolution` meters, row by row from the ground's low z corner. `intensity` is 0 to 1, default 1. The map shades lit surfaces past the last cascade, terrain and water included, and the volumetric fog's air; it fades in over the last cascade's fade band and needs a shadow-casting directional light. It leaves surfaces with `receiveShadows` off, the sky, reflections, the bounce light and the fog past the volumetric grid's reach. `createTerrain` sets the scene's map by default (`farShadows: false` to opt out) and clears it on destroy only while the scene still holds its map. One map per scene. The trace takes up to `landShadowSteps` steps, longer where the ray is high above the ground (0, which draws none, 20, 24 or 32 from Low to Ultra), crossfades with the last cascade over its fade band, and the first call loads the shaders of the soft sun shadow edges. Docs `api/environment#shadows-from-a-height-map` |
| `scene.setSkyLayer(description, { wgsl, opacity, sun, refresh })` | `SkyLayer` | An add-on's own layer over the sky: auroras, a second layer of clouds, a space backdrop. The description is a feature description at the `'background'` point as a `'draw'`, with the `'sky'` slot and the three views. The WGSL declares `fn skyLayer(input: SkyLayerInput) -> SkyLayer`; the input holds the view ray, the core sky's clouds, the time and the share of the sun that the layer hides. Draws after the background on every path, and reaches the sky's environment map, so reflections show it and it lights the scene. `refresh` gives the seconds between the map's captures of a moving layer, or 0 for a still one. `layer.set({ opacity, sun, refresh })`, `scene.clearSkyLayer()` |
| `scene.setCapsuleShadows(capsules, count)` and `scene.setCapsuleShadowStrength(strength)` | | Soft dark patches on the ground and on walls near people in shade. Seven numbers per capsule: the two ends of its segment, which are the centers of its end balls, then its radius, in meters. For a standing person, put the lower end one radius above the ground and the upper end one radius below the top of the head. `count` is how many of the array's capsules draw, so a typed array filled each frame allocates nothing; `null` or 0 removes them. Give only the people near the camera. Strength is 0 to 1, 0.6 at start. Darkens the ambient and bounce light only, never the sun's. Where ambient occlusion darkens the same surface, the darker of the two counts, and `ao.intensity` scales both. Draws on every preset; needs float render targets (`concepts/post-processing#capsule-shadows`) |
| `scene.setEnvironment(env, { intensity, rotation })` | | env from `assets.loadEnvironment`, `assets.environmentFromData`, `assets.builtinEnvironment('room')` or `assets.skyEnvironment()`, or `null`. `rotation` is Euler angles in radians, in the order X, Y, Z. Allocates nothing, so it can turn every frame |
| `scene.createGroundCover({ size, cells, lows })` | GroundCover | Tells the engine about ground of your own that hides what is behind it, so a reflection pass with `shownBy` rests behind a hill. `lows` holds the lowest height of each of `cells` x `cells` cells, at most 512 a side. `cover.show(vertexSpacing)` starts it, `hide()` and `destroy()` end it. `createTerrain` does this for its ground (`api/render`) |
| `scene.setLightProbeGrid({ texture, origin, spacing, counts, intensity, environmentWeight, lampIntensity })` | | a grid of irradiance probes from an `rgba16float` 3D texture. Its light replaces the environment's diffuse light: the probes' baked bounce, plus the live environment's light times the sky each probe sees, weighted by how much the surface faces the sky. A probe that geometry encloses gives none, so light does not leak through walls. `lampIntensity` dims the baked lamps and glowing surfaces of a `liveBounce` grid: 0 by day, 1 at their full light. Set the same object again to change it. Pass `null` to remove it |
| `scene.createReflectionProbe({ box: { min, max }, position, blend, intensity, boxProjection, refresh, layers, priority })` | `ReflectionProbe` | Lights the surfaces in `box` with the scene around `position` (default: the box's center), in place of the environment, with box-projected reflections. At most 16. `refresh: 'once'` (default) or `'always'`. `probe.set(options)`, `probe.capture()`, `probe.destroy()`. Throws E1430 past 16 probes |
| `bakeProbes(scene, { box, spacing, samples, layers, liveBounce, environment, environmentOptions, albedo, bounces, emissive, lampClearance })` then `bake.step(n)` / `bake.grid.toTexture(textures)` | | bakes the grid in the browser over `scene.raycastBatch`: how much sky each probe sees, whether geometry encloses it, the colored light from `albedo` through 8 `bounces`, and the fixed bounce of visible point, spot, rectangle and tube lights on the bake's `layers` and constant standard-material `emissive` (with a visibility ray for every local light in range to its position or center, one center ray for an area light so off-center blockers do not partly shade it, opaque blockers including glass, and occlusion of glowing surfaces by the probe's own rays; multi-part instance batches use the hit part's material). The sky itself is not baked, so a new environment, rotation or intensity lights the grid again with no new bake. Give `environmentOptions` the intensity and rotation that the bounce should see. `spacing` is meters between probes, 2 by default. `step(n)` bakes one bounce of `n` probes and returns true when all are done. `albedo(object, instance, normal, fromSky)` can give the sky's light another color than lamps and later bounces. `emissive(object, instance, material)` gives the light of a glowing custom material, and `lampClearance` the meters around a lamp whose own lantern lets its light through. Light lamps that are dark by day before the bake. Set `liveBounce: true` for every outdoor scene with a sun: the sun, the moon and the sky then light the white-sky bounce in each frame, and `environment` is not read; lamp and emissive bounce stays fixed in a separate block, and screen-space bounce light bounces it further. Leave it off in a room that a fixed HDRI lights. Bake again when geometry, colors, lamps or emissive surfaces change, not for the sun or the hour. A live grid also dims the environment's reflection where walls close off the sky; for a true mirror image there, such as a puddle in a lane, use a reflection probe. `post.set({ ssr })` does not bring the sky back. Let `box` reach the ground and the walls: one spacing past the last probes, the grid fades out over the next spacing and the environment lights the rest. `layers` leaves out plants, moving objects and lights on other layers. Bake a large grid once, save it with `assets.lightProbeGridFile` and load it in a later group. Then pass `{ texture: bake.grid.toTexture(textures), origin, spacing, counts }` from `bake.grid` to `scene.setLightProbeGrid` |
| `scene.setBackground(env or cubemap, { blur, intensity, rotation })` | | An environment or a cube map around the scene. `blur` goes from 0 (sharp) to 1, and only environments blur, at no extra cost. `intensity` scales the light, and `rotation` turns it as `setEnvironment`'s does. Allocates nothing, so it can change every frame |
| `scene.setFog({ color, curve, density, near, far, height, heightFalloff, sunGlow, sunGlowExponent, volumetric, volumes, background })` or `null` | | Fog by straight-line distance from the camera. A `color` holds under every sky. Leave it out and the fog takes the sky's color: in each view direction while the physical sky draws, with the sky's own glow in place of `sunGlow`, and one color of the background on the Low preset, with `aerialPerspective: 0` or under any other background. `volumes` adds up to 8 boxes of local mist to the volumetric fog, which dim and tint what lies behind them: `{ center, size, density, color, softness, noise, noiseScale, drift }`, drawn only with `volumetric` on (Medium and up). `curve`: `'exponential'` (default, `density` 0.01), `'exp2'` or `'linear'` (`near`, `far`). `heightFalloff` above 0 thins the fog above `height`; `sunGlow` above 0 lights the fog toward the main directional light. `volumetric: true` or `{ intensity, anisotropy, distance }` lights the fog with the sun and the point and spot lights through their shadows (light shafts), in place of `sunGlow`; it needs HDR color and the quality setting `fogSlices` above 0 (Medium and up). An `intensity` above 1 acts only inside `distance`. Where a sea meets the sky, set `background: 1`, or a bright line can show at the horizon; under an atmosphere sky the sky keeps its gradient as it takes the fog. `background` (0 to 1, default 0) sets how much of the fog the background takes, the sky's clouds and layers included: at 1 it takes the fog of a surface at the camera's far plane, so the haze continues over the sky; at 0, give the background the fog's color. Materials opt out with `fog: false` |
| `scene.createSprites({ count, map, atlas, sizeAttenuation, center, dynamic, layers, origin, color, opacity, alphaMode, blending })` | Promise<SpriteBatch> | Camera-facing quads in one batch; the first call downloads the sprite code: typed arrays `positions` (3), `sizes` (2), `rotations` (1, radians), `colors` (4, linear), `frames` (1, atlas frame from the top left); `markDirty`, `setActiveCount`, `material.set`, as instance batches. Blends by default; `sizeAttenuation: false` gives sizes in CSS pixels. Docs `api/sprites` |
| `scene.createLines({ positions, colors, mode, width, worldUnits, dashed, dashSize, gapSize, dashScale, dashOffset, lit, dynamic, layers, origin, color, opacity, alphaMode, blending })` | Promise<LineBatch> | Segments between points in one batch, drawn as quads with round ends at any width; the first call downloads the line code. `mode`: `'strip'` (default), `'loop'` or `'segments'` (pairs). `width` in CSS pixels, or world units with `worldUnits`. Typed arrays `positions` (3 per point) and `colors` (3 per point, linear, 8 bits per channel); `markDirty` takes points; `setActiveCount` takes points; `setWidth`; `material.set` takes the dash values and, with `lit`, the standard values. Docs `api/lines` |
| `scene.createVertexDraw({ shader, vertices, instances, bounds, position, rotation, scale, layers, ...material options })` | VertexDraw | A draw with a custom material and a vertex count but no mesh data: the shader makes every vertex from `@builtin(vertex_index)` and `@builtin(instance_index)`, so a frame uploads nothing, whatever the copy count. Blends, so it draws in the transparent pass: `blending`, `depthWrite`, `doubleSided`. `bounds: { center, radius }` is the sphere that culls the whole draw, `setBounds(center, radius)`, `setCounts(vertices, instances)`, `draw.material.set`, `draw.object` for the placement calls, `destroy()`. `null3d::wrap::wrap_relative(p, half)` wraps a camera-relative position in a box around the camera. No textures, no shadow, no raycast. Docs `api/vertex-draws` |
| `scene.createPoints({ positions, colors, size, sizeAttenuation, map, dynamic, layers, origin, color, opacity, alphaMode, blending })` | Promise<PointBatch> | Squares of one size that face the camera, in one batch; each point is a sprite row, and the first call downloads the sprite code. `size` in world units, or CSS pixels with `sizeAttenuation: false`. `colors` takes 3 or 4 numbers per point (linear). Typed arrays `positions` (3) and `colors` (4, RGBA); `setSize`, `markDirty`, `setActiveCount`, `material.set`, as instance batches. Opaque by default; a disc `map` with `alphaMode: 'mask'` makes round points. About 215 bytes of engine memory per point. Docs `api/points` |
| `createParticles(ctx, { rate, bursts, lifetime, shape, speed, direction, spread, velocity, follow, subEmitters, gravity, drag, wind, windField, turbulence, groundHeight, groundMode, size, sizeOverLife, colors, colorOverLife, alphaOverLife, intensity, facing, stretch, spin, blending, map, flipbook, softness, nearFade, lit, roundness, scattering, maxScreenSize, joined, joinGap, lights: { count, intensity, range } })` from `@null3d/particles` | Promise<ParticleSystem> | A GPU particle system: the GPU moves each particle in closed form, and the engine's core writes the births in one call each frame. Call `system.update()` every frame in `onLateUpdate`; it allocates nothing. `shape`: `point`, `sphere`, `cone`, `box`, `disc`. `facing`: `camera`, `velocity` (sparks, rain), `ground`, `tumble` (leaves). `colors` takes one color input or two that particles mix; `intensity` above 1 blooms; curves over life up to 16 steps. `follow: object` leaves trails in the world. `windField` takes the wind add-on's field, so dust, motes, smoke and rain ride the same gusts as the plants; call `wind.update()` before `system.update()`. `particleTextures.glow`, `spark`, `smoke`, `flame`, `rain`, `leaves` make maps in code: spread them into the options. `system.burst(n)`, `system.rate`, `system.emitting`, `system.set(values)`, `system.destroy()`. Docs `api/particles` |
| `createImpostors({ scene, materials, geometry, engine }, { color, surface, atlas, room, positions, turn, size, tint, roughness, metalness, alphaMode, alphaCutoff, layers, depth, offset, leafLight, castShadows, receiveShadows, castsStill })`, `bakeImpostorAtlas({ atlas, texels, parts, min, max, samples, keep, occlusion, occlusionReach })`, `await loadImpostorAtlas(assets, url)` for the files of `bunx @null3d/cli assets impostor model.glb` (spread its result into `createImpostors`'s options), `mergeFarGeometry(parts)` `handOverToCards(meshes, cards, switchDistance, start)` and `handOverDistance({ height, pixels, fov, renderHeight: viewRows(ctx) })` from `@null3d/impostors` | ImpostorBatch, ImpostorBake, Promise<LoadedImpostorAtlas>, MeshArrays | Far objects as one instance batch of cards that stand upright and turn to the eye. The package's material blends the three atlas views nearest the camera and lights them from the normals that the surface atlas stores, so a sun that moves relights the cards with the meshes. There is no per-frame call: the material reads the eye from the frame's camera. `octahedralAtlas(views)` gives `{ columns, rows }`; `impostorFrame(direction, atlas)` and `frameDirection(frame, atlas)` are inverses that a bake and the cards share, and their views run from the horizon to straight up, with the outer ring of cells level; `encodeImpostorSurface(normal, depth, outline, out)` writes a surface texel, the parts of the normal across and up the picture in red and green, the depth in blue and the distance from the view's outline in alpha (one half on it, more inside); the normal's part toward the viewer goes into the color atlas's alpha as `Math.round((z * 0.5 + 0.5) * 255)`, and `bakeImpostorAtlas` does both. The cards blend those distances, so the outline moves smoothly between views; bake the atlas again when `loadImpostorAtlas` refuses an older file. `bakeImpostorAtlas` draws a mesh into the two atlases on the CPU, so every GPU path gets the same pixels; `samples` (1 to 8 a side) keeps leaves thinner than a texel at their share of the picture, so bake a leafy crown from its full mesh at the share its mesh keeps where it hands over (`keep`, with each part's card `records`) and at the map level that its leaves reach there (`mip`), with `samples: 4`, not from a lower level; `occlusion` (0 to 1, with `occlusionReach` as a share of the object's radius) bakes the crown's own shelter into the colour, since a flat card otherwise lights its middle as brightly as its rim, and a cut-out leaf lets a ray through its clear texels; the bake command takes the same settings as `--samples`, `--keep`, `--mip` (one level for every texture) and `--occlusion`, whose value holds only for the other bake settings that it was measured with; it returns `{ atlas, color, surface, size, room, depth, offset, roughness, leafLight }`, with the card's width and height, the object's depth along a view, the middle of the object's bounds as `offset` (which the card turns and scales so the picture stands over the crown, also when it leans off its trunk or reaches below the origin), and the parts' roughness weighted by what the views show, which the cards take as `roughness` so they light as glossy as the mesh. A part of leaves takes its material's `diffuseTransmission` and `diffuseTransmissionColor`; the bake then returns `leafLight`, which the cards take, with `receiveShadows: true`, so their crown glows against the sun as the mesh does; cards that receive no shadows glow all over. `castShadows` makes the cards cast the crown's shape, cut by the stored outline, and `receiveShadows` lets other objects' shadows fall on them; `depth` scales the stored depth that places a card's own shadow lookup, so it does not darken itself, and it moves the corners of a card of 40 pixels or more to that depth, so crowns that grow into each other cut along their shapes. The card's casters hold still while the sun does, so far cascades stay cached; a scene that turns its own cards every frame passes `castsStill: false`, or the far cascades keep a stale shadow. `batch.setViews(1)` draws the nearest view alone instead of blending three. `turn` is one angle a card, in radians about the world's up: it turns the card's views and its normal, so a turned tree matches its card from any camera, because the light follows the tree and not the camera. After you write `batch` rows, call `markDirty(start, count)`. `mergeFarGeometry([{ arrays, transform }])` writes copies of a mesh into one mesh's arrays, turning normals and tangents and reversing mirrored copies; `farCellGroups(centers, cellSize)` groups by grid cell. `handOverToCards(meshes, cards.batch, switchDistance, start)` hands a batch of near meshes over to its cards at the switch; `handOverDistance({ height, pixels, fov, renderHeight })` gives the distance at which an object of that height covers that many pixels, so the swap lands at one screen size on any screen: the cards start early enough that their dithered edge ends before the meshes' edge thins, so no pixel drops out of both; write the cards' sizes first, and call it at setup. `EDGE_BAND` is the share of a range's edge that the engine dithers. `alphaMode: 'mask'` cuts the cards out. Docs `api/impostors` |
| `createTerrain(ctx, { size, height, resolution, layers, splat, splatResolution, maps, variation, wetness, chunkQuads, maxLevel, camera, error, steepFaces, bakedNormals, skirt, morph, metalness, castShadows, receiveShadows, maxBlocks, blocksPerUpdate })` from `@null3d/terrain` | Terrain | A height field drawn as a camera-centered quadtree of blocks with a splat-mapped surface, built on public APIs. `height` is a function or a `Float32Array` height map; `layers` is one to four `{ map, tile, roughness, contrast, heightFrom }`, and each layer's own height pushes it through its neighbours at a boundary. `camera` gives the field of view that sets the split, which follows the preset's `lodThreshold` unless `error` names a screen error in pixels. Every pixel lights from normals baked over the ground; `bakedNormals: false` uses the mesh's own normals. Call `terrain.update(eye)` in `onUpdate` with the place from `camera.getPosition`, or in `onLateUpdate` from `getWorldPosition` for a camera under a parent (it gives the origin in the setup and the first `onUpdate`); it picks blocks again only when the camera crosses a cell, rises by one, or changes its lens. The selection and the block build run in the add-on's own WebAssembly module on the engine's job workers, one task building at most `blocksPerUpdate` new blocks, while the last complete ground stays on screen. Each block morphs toward its parent block's surface before it hands over, so the ground does not pop; `morph: false` switches at once. `terrain.setVisible(visible)`, `terrain.setMorph(enabled)`, `terrain.setTint(color)`, `terrain.building`, `terrain.heightAt(x, z)`, `terrain.normalAt(x, z, out)`, `terrain.drawn`, `terrain.triangles`, `terrain.destroy()`. `terrainTextures(textures, { size, seed })` makes grass, soil, rock and snow maps in code. For close or realistic ground, pass `maps: terrainMaps(textures, { layers: ['grass', 'soil', 'rock', 'sand'], size, seed })` in place of each layer's `map`: every layer then has a normal, a roughness and an occlusion too. A layer there is a name or `{ color, height, normal, occlusionRoughness, relief }`, as RGBA bytes or an `ImageBitmap`, or a function that returns those maps, which lets the ground come back after a GPU loss. With `maps`, layers also take `normalStrength`, `hideRepeat` (on by default), `farTile`, `variation` and `porosity`, `variation: true` lays wide patches over the ground, and `wetness: { height, band, at, roughness }` darkens and smooths ground near water. Destroy both textures of `maps` yourself. No collision. Docs `api/terrain` |
| `groundPicture(ctx, { size, center, resolution, height, maps, layers, weights, tint, wetness })` and `groundedMaterial(ctx, { ground, map, normalMap, surfaceMap, normalScale, repeat, color, vertexColors, roughness, metalness, heightFrom, height, edge, shadowSide })` from `@null3d/engine/ground` | GroundPicture, Material | Objects that wear the ground's own tiled maps near their foot, so no hard line shows. Spread `terrain.ground()` of a terrain with `maps` into `groundPicture`. The picture samples the ground once, and it throws without `maps`. The material takes all six texture slots, so the object brings `map` and one of `normalMap` and `surfaceMap`. `height` is the meters that the ground climbs, 0.18 by default. Give the object `receiveShadows: true`, so its foot is dark where the ground beside it is. Moving objects work; changing ground needs a new picture. A custom material reads `picture.textures` and `picture.uniforms` with `null3d::ground` of the shader library. |
| `await createGrass(ctx, { height, area, count, seed, clump, blades, segments, shapes, color, blade, maxSlope, mask, where, wind, sway, swayDistance, camera, drawDistance, shadowDistance, compute, translucency })` from `@null3d/grass` | Grass | Draws tufts of bent blades over a square of ground. The tufts stand on `height(x, z)`, skip ground steeper than `maxSlope` and the ground that `mask` refuses, and take their turn and size from integer hashes, so one seed places the same grass on every device. They grow in clumps that share a height, a lean and a color: `clump` is their spacing in meters, 0.5 by default, and 0 is for a mown lawn. `count` is the tufts at the High preset; Low, Medium and Ultra draw 0.35, 0.6 and 1.25 of it, and the engine's lowest quality tier draws 0.6 of the preset's share. Give `wind` the wind add-on's field and call `grass.setWindLayer(field)` in each frame; without a field the grass stands still. `blade: { widthAt(t), fold }` gives every blade one shape: its width in meters along its length and the degrees each half rises from the keel. Await the call in the sketch's setup. On WebGPU a compute pass builds the blade list and writes its count into the draw; WebGL2 fills one instance batch for each tuft shape. Give `compute: false` to keep the batch on both paths. Give the drawing `camera` to cull the tiles outside its view and thin the far tufts, whose blades widen so the ground stays covered; each view, a shadow cascade included, then culls the kept list to its own box, and WebGL2's vertex shader applies the same share and the same cull. With `camera`, a tuft under about one pixel tall draws nothing, and one under a shadow map's texel casts no shadow there, so most scenes need no range. On wide ground, `drawDistance` ends the grass and `shadowDistance` its shadows, in meters, each with a fade over the last fifth; do not call `setDrawRange` on `grass.batches`. The grass casts and receives the sun's shadows; give `swayDistance` so the blades past it stand still, such as `swayDistanceFor(preset)` from the same package (8, 16, 24 and 32 meters from Low to Ultra), and call `grass.setSwayDistance(distance)` when the preset changes. `translucency` lets light from behind shine through the tips, from 0 to 1, default 0.8: wild grass glows a little yellower and a mown lawn keeps its color, and the sun's shadow takes the glow away; 0 turns it off and draws the plain, cheaper shaders. Do not set that uniform on grass made with 0: the call raises no error and the blades only brighten toward their tips. `grass.fit(preset)` draws a preset's share. Docs `api/grass` |
| `createSplats(ctx, { data, url, origin, softness, extent, capacity })` from `@null3d/splats` | Promise<Splats> | Gaussian splats from an SPZ file, a splat stream index or a decoded cloud, cut into chunks with detail levels. Call `splats.update(eye)` once in each frame, with the camera's position from `camera.getPosition(eye)`, or in `onLateUpdate` from `getWorldPosition` for a camera under a parent (it gives the origin in the setup and the first `onUpdate`): the add-on's Rust task in a job worker chooses the prefixes that draw within the preset's budget (100k, 250k, 500k, 800k splats; half those counts on WebGL2), so a large cloud costs no per-frame sort on the sketch's thread, and the engine's core packs the chosen rows in its own memory. The engine culls and sorts the rows by depth, so the splats mix with meshes. A stream index names one SPZ file for each chunk, and the add-on downloads only the chunks that the selection wants, near first. `splats.setBudget(n)`, `splats.ready` (every chunk of a file, or the nearest megabyte of a stream's chunks, with the rest filling in), `splats.settle()` (the chosen splats are packed, and for a stream the chunks they need have arrived), `splats.drawn`, `splats.total`, `splats.loaded`, `splats.failed`, `splats.bytes`, `splats.loadedBytes`, `splats.destroy()`. `encodeSpz`, `chunkSplats` and `parseStreamIndex` make and read the stream's files. Importing the package makes `assets.loadGltf` read `KHR_gaussian_splatting` too. Only the first spherical-harmonic band's color is drawn, and it is the light captured with the splat, so the scene's lights do not relight it: make the scene's light match the capture. A chunk that draws part of itself grows the splats it keeps by the share of its surface that they leave uncovered, so a coarse level still covers its surface and a dense cloud barely grows. Splats draw unlit, so a scan's colors are the photographs': set `post.set({ toneMapping: 'none' })` in a scene that shows a scan as it was captured. The batch allocates its rows at the preset in use when the call resolves, so a scene that offers the Quality control at run time passes `capacity` for the highest preset it may reach. Docs `api/splats` |
| `createWind(ctx, { camera, box, grid, air })` from `@null3d/wind` | Wind | The air of a scene, in one field that plants, flags and smoke read. `camera` is required: the field's box follows its ground place. For a camera under a parent, call `wind.update()` in `onLateUpdate`. `box` is the box's width in meters; `grid`, when given, is the texels across each way and wins over the preset's row. Call `wind.update()` once in each frame. `wind.setBase(speed, heading)` sets the steady wind, `wind.gust([x, z], strength)` sends a gust whose wave travels along the heading, `wind.push([x, z], strength)` shoves the air where a body passes, `wind.setSurges({ strength, every, hold, turn })` turns on long gusts that blow hard for a few seconds from a heading of their own, then calm (`null` turns them off; a plant's material adds `wind_surge_spring` to swing back after each), `wind.sample(x, y, z, out)` gives the same air on the CPU, `wind.settings` reads the preset's resolved values and `wind.budget` the governor's share of the field's budget, and `wind.destroy()` removes the pass. A material reads `wind.field.texture` over `wind.field.origin` and `wind.field.size` with one texture read at each vertex. Beyond the box, and on a device without float targets, it works the air out from `wind.field.air`; the two WGSL blocks to copy are in `shaders/field.wgsl` of the package and on `api/wind`. A tree's own material reads the field in its vertex offset, as recipe 24 and `examples/lib/sway.ts` show; fade the sway out by the material's `swayDistance` so far shadow cascades keep their layers. The water add-on's `wind` option lifts a water surface; a reader takes a plain texture and its box, so it imports nothing from this add-on. The field keeps its state: a gust spreads, and a wake outlives the body that made it. The preset sets its step interval, pressure count and grid, and the frame-budget governor lightens them when frames take too long. A page's own grid at Low steps at Low's cheap rows, and a live frame runs a few field cycles at most, so a slow device keeps its frame rate while its air runs slower; a preset change that changes the grid makes a new texture, and Low keeps none (`field.size` 0). So in each frame compare `wind.field.texture` with the texture that your material has, and on a change call `material.setMaps({ wind: wind.field.texture })` and give `size` again. The grass, water and particles add-ons do this themselves. Docs `api/wind` |
| `createCloth(ctx, { camera, wind, air })` from `@null3d/cloth` | Cloth | Flags, awnings, laundry, sails, bunting and ropes in the wind. Call `cloth.update()` once in each frame, after `wind.update()`. `wind` takes the wind add-on's `createWind` result; without it, `air: { speed, heading, gust }` blows a plain wind. `cloth.flag({ at, size })`, `cloth.awning({ at, width, depth, drop, heading })`, `cloth.sheet({ corners, pins, pegs })`, `cloth.bunting({ from, to, sag, pennants })` and `cloth.rope({ from, to, sag, radius, hang })` each make a piece, or many from a list, and return a handle with `move(anchors, index)` and `destroy()`. Every cloth takes `color` or `colors`, `through` (the light that passes through), `mass`, `stiffness`, `ripple`, `exposure` (below 1 in a sheltered place) and `swayDistance`. `cloth.collider({ sphere })`, `{ capsule }` or `{ plane }` keeps solved cloth out of a shape. A worker solves the pieces near the camera, as many as the preset allows, and the vertex shader bends the rest. A sketch makes one cloth. A `move` on a sheet keeps the sheet's shape. Cloth does not tear, and pieces do not touch each other |
| `createSound(ctx, { listener, capacity, volume })` from `@null3d/sound` and `connectSound(engine, { startOnInput, muted })` from `@null3d/sound/page` | Sound, PageSound | Sound that follows the scene. `listener` is required, usually the camera. `sound.loop({ file, positional, near, far, muffle, level, rate, tone, position })` plays a file over and over; `positional: false` makes a bed in both ears, and a sound with no `near` and no `far` keeps the level the sketch sets. `sound.group({ file, count, voices, near, far })` plays one file from many members, and gives `voices` voices to the loudest where the listener stands; write members with `setPosition(i, x, y, z)`, `setLevel`, `setRate` and `setTone`, or in bulk through `positions`, `levels`, `rates` and `tones`. `sound.shot({ file, voices, near, far })` plays its file once per `play(x, y, z, level, rate)`, about 20 ms after the call. Level is 0 and up, rate 1 is the file's own pitch, tone runs from 0 (muffled) to 1. Call `sound.update()` once a frame in `onLateUpdate`. A sketch has one sound system at a time. On the page, call `connectSound(engine)` once after `createEngine`; call `start()` in a click, tap or key handler, or pass `startOnInput`. The page plays 32 voices at most, and nothing loads until the sound starts. The sound fades out and suspends while the engine is paused or the page hidden. Docs `api/sound`, `guides/audio` |
| `createWater(ctx, { shapes, level, foam, foamOpacity, ripple, waveAmplitude, windRipple, colorAlongView, softness, reflectionEvery, reflectionFollowsBudget, layers, reflectionScale, mesh, bed, material, camera, wind, rain, state })` and `createUnderwater(ctx, camera, water, { density, color, absorption, mirror, bedCaustics, ready, release })` from `@null3d/water` | Water, Underwater | A river or a lake from one shape. `shapes` takes one or more: `{ kind: 'river', middle: [[x, z], ...], halfWidth: number or per point, depth, speed, current, currentInto, bed, mesh, lips: { start, end } }` or `{ kind: 'lake', shore: [[x, z], ...], depth, shoreWidth, bed, mesh }`. A shape may give `bed(x, z)` and, for a river, `current(x, z)` returning a velocity, or `currentInto(place, out)` for a frame's path, and its own `mesh` detail. The surface draws waves that the current carries, ripples, caustics, foam, a shore that fades against the bed through the scene's depth, and a reflection whose cadence follows the preset (every other frame on Low and Medium). With `bed: 'shape'`, the surface reads the depth that the shapes describe instead. `waveAmplitude` scales the long waves and the wind's lift, so a slow stream stays nearly flat while its fine ripples remain. Give `camera` and the reflection draws in every frame while the view moves or turns, so it never lags behind the camera; in the lowest quality tier a still view draws it in every 16th frame. The surface takes the color of the bed's whole depth itself and bends the view by a limited part of it, so the material's tint is `attenuationColor` at `attenuationDistance`: a distance far above the water's depth leaves a shallow bed showing. Call `water.update()` each frame; `water.setCaustics([r, g, b])`; `rain` from 0 to 1, or `water.setRain(amount)` in a storm, rings the surface where drops land, and 0, the default, costs nothing; `water.surfaceHeight(x, z, t)` and `water.currentAt(x, z, out)` give the water at a point, and `water.sampleAt(place, out)` gives the height and the current in one call, with x, z and the time in `place`; `water.level`, `water.ripple`, `water.waveAmplitude`, `water.windLift`; `water.reflectionEvery`; `water.state`; `water.destroy()`. Give `state` a `WaterState` or its options to add a grid that holds ripples, wakes and drifting foam: objects call `water.state.push({ x, z, radius, strength, foam, impulse })` each frame before `water.update()`. `foamMap(ctx, obstacles, { origin, size })` makes the foam map from stones `{ x, z, r }`, each with an optional `reach`, `strength` (0 to 1) and `solid` (0 to 1) of its own. `solid` turns the flecks into white water. Without it, the foam is white water that opens downstream where a current runs, and flecks where the water stands; `solid: 0` keeps flecks everywhere. For a calm stream, give the wake's marks less strength further from the stone, and set `foamOpacity` near 0.5: the foam is then thin, and breaks into lace close up. `createUnderwater` adds the view from below near or under the surface: call `underwater.update(air, caustics)` each frame. For a realistic view, set `absorption: [2, 0.8, 0.7]`, so far things turn blue green, and `mirror: 1`, so the surface's underside mirrors the bed. `waterBody(shape)` resolves a shape alone. While the lowest quality tier applies the surface is a lighter one that ignores `rain`, `windRipple`, the foam's lace and solid white water, and the state grid: a grid the water owns is not made in the tier, and a shared grid keeps stepping for its page while the surface reads none of it. Docs `api/water` |
| `createWaterState(ctx, { origin, size, width, height, speed, damping, foamLife, flow, dt, steps })` from `@null3d/water` | WaterState, WaterStateOptions, WaterPush | A world-anchored history grid that keeps short ripples, wake slopes and drifting foam between frames. `origin` and `size` in meters box it. `width` and `height` fix its texels; without them the preset's long-side row sets the grid (64 to 256 texels on WebGPU, 64 to 192 on WebGL2) from the box's aspect, and the governor lowers it while frames run long. `speed` (1.2 m/s), `damping` (0.8/s), `foamLife` (6 s) and `dt` (1/60 s) set the solver; `steps` caps the runs a drawn live frame records, by default the preset's row, and the governor scales the cap. The solver follows the sketch's clock, so speed and foam life hold at any frame rate, and a held frame runs the time it owes up to 10 s. `flow` (`currentAt(x, z, out)`) carries foam downstream, and `createWater` gives it the body's current by default. Call `push({ x, z, radius, strength, foam, impulse })` each frame for a steady push, or once with `impulse: true` for a quick one, at most 256 a frame and inside the box, then `update()`. `state.texture` is the pass's two-state array and changes when the preset or governor changes the grid size; `state.texture.layer` names the newest state for a custom shader. `state.runs`, `state.setSteps(n)`, `state.setEnabled(on)`, `clearPushes()` and `destroy()`. On a WebGL2 device that fails the float-target probe the grid keeps no pass, its size is 0 and pushes are ignored. The water and ocean surfaces read it for their normals and foam. Docs `api/water` |
| `createLeaves(ctx, { from: [{ at, radius, colors }], laid: [{ at, normal, size, color, loose }], camera, ground: { size, center, samples, height }, water, wind, stones: [{ at, radius }], count, moving, rate, size, shade, colors, dry, fall, rise, shape, under, veins, detail, mesh, material, castShadows, layers, seed })` from `@null3d/particles` | Promise<Leaves> | Leaves that keep their place: they fall from the crowns, settle, gather in hollows and against stones, float on the water, go over a fall, and blow away in a gust. Lit, with shadows. Each leaf glows in its own color where light shines through it, and `veins` (1) sets how strongly its ribs show. `ground` takes `terrain.ground()`, `water` what `createWater` returns, `wind` the wind add-on's `field`. Call `wind.update()`, then `leaves.update()`, once each frame. `moving` (512) sets the price of a frame, `count` (3,000) the leaves in all. `laid` puts leaves in places of your own from the first frame, anywhere in a wide scene; `loose` 0 only trembles, 1 flies off in a gust. Use it for leaves that must lie on the ground; use `createParticles` for leaves that only fall. Docs `api/particles#leaves-that-settle` |
| `createHeatShimmer(ctx, camera, { air: [{ position, size, strength }], start, ripple })` from `@null3d/particles` | HeatShimmer | Air that wobbles over sunny paving, roofs, sand and fire. `air` takes 1 to 3 level boxes: `position` is the middle of the box's floor, `size` its `[width, height, depth]`. A line of sight bends more the more hot air it crosses, so far ground shimmers and near things stay still. `start` keeps the first meters still. Call `shimmer.update(strength)` once each frame after the camera moves (in `onLateUpdate` for a camera under a parent, which keeps a scale of 1), with a strength that follows the sun; 0 takes the effect out of the frame. A low strength costs as much as a high one, so give a slow device 0. Only things that write depth keep their place in front of the hot air. It is one of at most 8 custom effects. Docs `api/particles#heat-shimmer` |
| `createWaterfall(ctx, { lip, direction, lipForm, halfWidth, level, speed, drop, spread, narrow, apron, fadeBelow, fadeDepth, clearColor, clearDepth, stones, spray, mist, layers, wind, material, mesh })` from `@null3d/water` | Waterfall, WaterfallOptions | A fall from a river's lip: `lip` is the middle of the lip as `[x, z]`, `direction` the way the water runs over it, `halfWidth` the river's half width there, `level` its surface height, `speed` the current at the lip (at 1.2 m/s the water is 1.3 m out from the lip's line 13 m down, so the wall below must lean back further) and `drop` how far it falls, `apron` how far up the river its clear water starts to thicken over the river's own, 0.4 m by default, and `fadeBelow` the top of a cloud it sinks into. The water rolls over the lip as a glassy tongue and drops almost straight, then turns white in round ropes with torn edges, in streaks that ride with the water from the time alone, and over its lower half it dissolves into a broad mist at its foot. `spread` widens it as it falls. It makes spray, mist and a plume with `@null3d/particles`; `spray: 0` makes none, and `mist: 0` leaves the foot's mist to a cloud the scene draws. `lipForm: [[across, out], ...]` in meters gives the lip notches; it is straight by default. Give the same `{ lip, direction, lipForm }` to the river's `lips.end`, and both edges follow one line. Await it, end the river's own surface at the lip, and call `fall.update()` once each frame in `onLateUpdate`; `fall.setLight([r, g, b])` lights the unlit spray in each mood, `fall.setSpray(amount)` raises it for a storm, `fall.destroy()` removes it. Docs `api/water`. Low `narrow` keeps a wide sheet; `clearColor` and `clearDepth` set the clear water at the edge, so match the river; `stones` takes up to 4 `[across, halfWidth]` pairs that part the water, and you place the stone meshes yourself |
| `createOcean(ctx, { camera, level, bands, reach, horizon, segments, foam, softness, body, reflectionEvery, reflectionFollowsBudget, layers, reflectionScale, material, state, shore })` from `@null3d/water` | Ocean, OceanOptions, OceanShore | An open sea of two or three bands of wave spectra. The add-on transforms each band's spectrum into the sea's height with compute passes that the surface reads in the same frame, and with fragment passes on WebGL2. `bands` takes `{ tile, height, wind, direction, seed }`; `OCEAN_BANDS` holds the default swell, wind sea and chop. The camera follows a graded mesh, `reach` and `segments` size it, `foam` sets the crest height and `softness` the shore fade, `body: { color, distance }` gives deep water a linear color of its own that hides the bed (give `material.color` white with it, since the default tint darkens the bed), and the reflection's cadence follows the preset as the river's does, drawing in every frame while the camera moves. Call `ocean.update()` each frame; `ocean.heightAt(x, z)` gives the sea's height at a world place on this thread, transformed again only when the sketch time moves. The transform takes 15 of a sketch's 31 passes; `state` adds one more and gives the sea wakes and drifting foam that objects push. Give `shore: { origin, size, width, height, depthAt, period, breakHeight, breakDepth, runUp, dryTime }` for a beach: the sea bakes a map of the depth and travel time from `depthAt(x, z)` once at setup, slows and stands up its swell in the shallows, breaks it into white water, and draws a wash that runs up the sand and leaves a wet line that dries over `dryTime`; it adds no pass. Keep the active band inside the map's inner 88% on every side: the outer 6% of each edge fades the shore to nothing. The `shore` feature's `shoreMesh` setting aims at the meters between surf and wash vertices (3.2, 2.4, 1.6 and 1.2 from Low to Ultra), the governor doubles it up to 9.6, and `ocean.setShoreDrawn(false)` leaves the shore out at run time (the lowest quality tier does so until the tier ends). `bakeShoreMap`, `surfMesh`, `washMesh`, `shoreEdge`, `shoreWaveAt`, `shoreBreakAt`, `washNow` and `washEnvelope` are exported, and `ocean.shore` holds the baked map and shape. The lowest quality tier reads no sea state grid: an owned grid does not step in the tier and is made when the tier ends, and a shared grid keeps stepping with the sea's reads left out. Docs `api/water` |
| `await scene.lightingReport()` | Promise of LightingReport | Every drawn mesh and its light paths, in every build; the first call downloads the rules: `{ environment, reflectionProbes, probeGrid, materials, meshes, warnings }`. A mesh lists `{ name, slot, material, visible, paths, lightMap, lights }`, where a path is `'lightMap'`, `'emissive'`, `'environment'`, `'probeGrid'`, `'reflectionProbe'`, `'directLights'`, `'transmission'`, `'unlit'` or `'custom'`, and an empty list draws black. A material lists `{ name, kind, meshes, lightMap: { address, uvSet, intensity, scale, directional } or null, envIntensity, environmentDiffuse, probeReflections, metalness, roughness, emissiveStrength, transparency }`. A path counts only on a part that carries the material's color: a light map, the probe grid and fill lights on a diffuse part (color above black, and metalness below 1 or a metalness map), the environment and reflection probes on a metal's reflection or a diffuse part whose `environmentDiffuse` is not false. So a metal under a light map alone, and a dielectric with `environmentDiffuse: false` under an environment alone, draw black. A light's range and a probe's box limit the meshes they reach; a view keeps the first four directional lights; no mesh reads the probe grid beside a rectangle or tube light. Shadows are not judged, so a path is a minimum. `warnings` holds W1443, W1446 and W1447. It allocates: call it in tests and setups, not per frame; a release-build test asks the sketch to `page.post` it |
| `scene.overrideMaterial = material` or `null` | | Draws every mesh and instance batch of the main pass with the material, each keeping its mesh, place and instances. Sprites, points, lines and particle systems keep their own materials, and shadow maps keep each object's material. Throws E1224 for a sprite, point or line material |
| `scene.animateProperty(target, path, keyframes)` | PropertyAnimation | Animates one value of a light, a camera, a material or an object, and the engine writes it every frame. `path`: `'light.intensity'`, `'light.color'`, `'light.range'`, `'light.decay'`, `'light.angle'`, `'light.penumbra'`, `'camera.fov'` (degrees), `'camera.near'`, `'camera.far'`, `'camera.height'` (orthographic), a material value that `setUniform` takes, `'uvOffset'` or `'uvScale'` (two numbers each, where the material's maps sit on the texture coordinates), or `'position'`, `'rotation'`, `'scale'`, `'visible'`; the prefix is optional. `keyframes`: `{ times, values, interpolation, loop, speed, time, paused }`, where a key holds 1 number, 2 for the maps' offset or scale, 3 for a color, a position or a scale, 4 for a rotation, and a cubic key holds an in-tangent, the value and an out-tangent. The animation has `setTime`, `setSpeed`, `setPaused`, `setLoop`, `stop`, `time`, `playing` |
| `scene.raycast(...)` and other queries | | Section 13 |
| `await scene.warmUp()` | | Resolves when every pipeline the scene needs is built, hidden objects included |

## 4. Objects and transforms (`api/objects`)

Groups, meshes, cameras and lights are objects, and they share these calls.

```ts
obj.setPosition(x, y, z);            obj.getPosition(out);         // out: number[3] or Float32Array
obj.setPose(position, rotation);    // both from arrays: no number crosses the call, for a pose written every frame
obj.setRotation(qx, qy, qz, qw);     obj.getRotation(out);         // quaternion
obj.setRotationEuler(x, y, z, 'XYZ');                               // radians; order 'XYZ' (default), 'YXZ', 'ZXY', 'ZYX', 'YZX' or 'XZY', own axes in turn
obj.rotateX(a); obj.rotateY(a); obj.rotateZ(a);                     // about the object's own axes
obj.setScale(x, y, z);               obj.translate(x, y, z);       // along the object's own axes, scale ignored
obj.lookAt(x, y, z);                                                // cameras and lights look down -Z, other objects turn +Z to it
obj.getWorldPosition(out); obj.getWorldQuaternion(out); obj.getWorldMatrix(out);  // last frame; matrix column by column
obj.setParent(parent);               obj.setParent(parent, { keepWorld: true }); obj.setParent(null);
obj.getParent();                                                    // the parent, or null for a root object
obj.setVisible(false);               obj.setDynamic(true);
obj.setLayers(mask);                 obj.getLayers();              // bit n puts it on layer n; no rebuild
obj.destroy();                                                      // at the next frame; its children become roots
obj.name;                                                           // string, read-only after creation
mesh.setOutlined(true);              // with post.set({ outline }); a copy from scene.instantiate has it too
obj.on('click', fn); obj.off('click', fn);  // also 'pointerdown', 'pointerup', 'pointermove', 'pointerenter', 'pointerleave'; on parents too
obj.animator();                      // section 12
```

Meshes also have these calls. `setCastShadows` and `setReceiveShadows` are stored until shadows draw. `setRenderOrder` orders blended objects before their depth.

```ts
mesh.setMaterial(material);          mesh.setMesh(geometry);       // setMesh brings back the mesh's bounds
mesh.setCastShadows(true);           mesh.setReceiveShadows(true); // false by default
mesh.setRenderOrder(n);                                             // blended objects, lower first
mesh.setFrustumCulled(false);        mesh.setBounds(center, radius);  // center relative to the origin, before scale
mesh.setMorphWeight('Smile', 0.8);   mesh.getMorphWeight(0);       // by name or number; E1218 for a target it lacks
mesh.setOccluder(true);              // WebGL2: large solid meshes, such as buildings, hide what lies behind them; false stops the mesh hiding others on WebGPU too; batch.setOccluder too
mesh.shaderId;                       // the number a custom material reads as object.id
```

- Getters write into the `out` array you pass, so they allocate nothing. The world getters read the last frame the engine processed. Pass them a plain array or `Float64Array` to keep 64-bit positions.
- Use a setter for static objects; direct array writes are for dynamic objects and batches.
- A parent change with `keepWorld: true` works out the new local transform when the frame applies it, so set the object's transform first.
- These calls rebuild the draw tables, so make them at setup: `setMaterial`, `setMesh`, `setParent`, `setDynamic`, `setBounds`, `setFrustumCulled`, `setCastShadows` and `setReceiveShadows`.
- Blended objects draw after the opaque ones. They draw farthest first, by the center of their bounds. `setRenderOrder` sorts before depth does. An instance batch's rows sort one by one.

## 5. Instance batches (`concepts/instances`)

```ts
const rocks = scene.createInstances(geometry.sphere({ radius: 0.2 }), 10_000, {
  material: materials.standard({ color: '#888888' }),
  dynamic: true,              // uploads every row every frame; false = upload marked rows only
  colors: true,               // adds batch.colors (RGBA, linear, 4 floats per row); multiplies the base color
  values: true,               // adds batch.values (4 floats per row), read as object.values in custom WGSL
  layers: 1 << 2,             // every row is on layer 2; the default, 1, is layer 0
  origin: [0, 0, 0],          // rows are relative to this point; set it in large worlds
});

rocks.positions;   // Float32Array, 3 floats per row
rocks.rotations;   // Float32Array, 4 floats per row (quaternion x, y, z, w)
rocks.scales;      // Float32Array, 3 floats per row
rocks.colors;      // Float32Array, 4 floats per row, when colors: true
rocks.values;      // Float32Array, 4 floats per row, when values: true
rocks.shaderId;    // every row's object.id in custom WGSL; input.instance is the row
rocks.count;              // capacity
rocks.setActiveCount(n);  // draw only the first n rows (pooling)
rocks.setBoundingRadius(2400);  // every row's sphere, for vertices a shader moves
rocks.setFrustumCulled(false);  // every row draws in every view; takes effect at once, no rebuild
rocks.setLayers(mask);    // every row's layers; no rebuild (concepts/render-layers)
rocks.setCastShadows(true);  rocks.setReceiveShadows(true);  // every row; a change rebuilds the draw tables
rocks.markDirty(start, count);  // static batches: upload these rows
rocks.destroy();
```

The arrays are views of engine memory, which can grow when you create meshes or batches. Read them from the batch each time you use them, such as at the start of `onUpdate`, and do not keep them from the setup. A read allocates nothing.

`scene.createInstances(prefab, count, { dynamic, colors, layers })` draws a loaded model with one batch per mesh, which share their rows: write the returned batch's arrays, and one row moves every part of that copy. The model's lights are left out, and a model with instancing of its own throws E1417. Batches do not skin. A skinned mesh whose rest pose is not its bind pose draws in its bind pose, and development builds warn.

## 6. Cameras (`api/cameras`)

```ts
camera.setNearFar(near, far);     camera.near; camera.far;     // both kinds
camera.isOrthographic;            // false for PerspectiveCamera, true for OrthographicCamera
camera.setFov(deg);               camera.fov;                  // PerspectiveCamera
camera.setFocalLength(85);        camera.focalLength;          // the fov of that lens on a full-frame sensor; depth of field takes it
camera.setOrthoHeight(h);         camera.height; camera.width; // OrthographicCamera; width undefined while it follows the canvas
camera.setLensShift(x, y);        camera.lensShift;            // moves the view right and up by fractions of its size; keeps the perspective
camera.setLayers(mask);           // the layers it draws: objects whose masks share a layer with it
camera.screenToRay(x, y, ray);    // x, y in CSS pixels; ray = { origin: number[3], direction: number[3] }
camera.worldToScreen(p, out);     // out = [x, y, depth] in CSS pixels; depth < 0 means behind the camera
scene.viewAt(x, y);               // the view of scene.createView under the point, or undefined
view.screenToRay(x, y, ray);      // the ray through a point of the view's image, from the view's camera
view.worldToScreen(p, out);       // where p lies in the view's image; x, y count from the canvas's corner
```

A view's image has its own camera and the shape of its rectangle, so pick in it with `view.screenToRay`, not `camera.screenToRay`.

`screenToRay` at the position of `input.pointer` or a touch uses the camera of the frame on screen at that event. So a click during a fast pan picks what the user saw. Other points, and `worldToScreen`, use the camera of the frame that last ran. Call `worldToScreen` in `onLateUpdate` to line up with the frame being drawn.

An orthographic camera made with `height` follows the canvas's aspect ratio; one made with `left`, `right`, `top` and `bottom` keeps those edges, and `setOrthoHeight` scales them about their center.

To put the subject beside a page's text, shift the lens rather than turn the camera. `camera.setLensShift(-0.25, 0)` puts the camera's target three quarters of the way across. The picture is a crop of a wider view, so upright lines stay upright. Culling, shadows, picking, `screenToRay`, `worldToScreen`, labels and views all follow the shift.

## 7. Lights (`api/lights`)

```ts
const sun = scene.createDirectionalLight({ direction: [-1, -2, -1], color: '#fff4e0', intensity: 3,
  castShadows: true, shadow: { cascades: 3, mapSize: 2048, distance: 200, bias: 0.2, normalBias: 0.3 } });
scene.createAmbientLight({ color: '#ffffff', intensity: 0.4 });
scene.createPointLight({ position, color, intensity, range: 10, decay: 2 });   // range is required
scene.createSpotLight({ position, target, angle, penumbra, range: 20, decay, color, intensity,
  map, castShadows: true, shadow: { bias: 0.2, normalBias: 0.3 } });  // or direction; map is
scene.createHemisphereLight({ skyColor, groundColor, intensity });  // lights surfaces: sky from +Y, ground from below
scene.createRectAreaLight({ position, direction, width: 3, height: 2, range: 15, color, intensity });  // range is required; light leaves along -Z
scene.createTubeLight({ position, direction, length: 2, radius: 0.025, range: 8, color, intensity });  // the tube runs along -Z
const day = timeOfDay('goldenHour');  // or an hour: { sky, atmosphere, skyIntensity, light, fog, ambient, exposure }, plain values
timeOfDay(17.5, { model: 'physical' });  // values that match setBackground({ atmosphere: day.atmosphere })
const cycle = emptyTimeOfDay();             // a day cycle calls timeOfDay(hour, {}, cycle): fills it in place, no settings object
scene.createDirectionalLight(cycle.light);  // the sun by day, the moon after sunset
// every light also takes the node options: name, position, rotation, parent, dynamic, layers
// castShadows: directional, spot and point lights; point lights cast where pointLightShadows is on
sun.setShadow({ contactDistance: 0.3 });  // contact shadows' reach in world units, 0 = off; drawn where contactShadowSteps > 0 (High and Ultra, and Medium on WebGL2)

light.setIntensity(v); light.setColor(c);   // every light; call from a small step so the browser inlines it
light.setDirection(x, y, z);                 // directional, spot and area lights: the way the light travels, or the tube's axis
light.setRange(r); light.setDecay(d);        // point and spot lights; setRange on area lights too
rect.setSize(width, height); tube.setSize(length, radius);  // area lights; the object's scale does not size them
rect.setImage({ width, height, data });     // sRGB pixels shown over the light, top row first; null for one color
spot.setMap({ width, height, data });        // sRGB pixels projected over the cone; null for one color
point.setMap(readLampFile(text).pattern);    // a real lamp's pattern from an .ies file (@null3d/engine/lamps); null for even light
light.setAngle(a); light.setPenumbra(p);     // spot lights; angle in radians, up to π/2
light.setGroundColor(c);                     // hemisphere lights; setColor sets the sky
light.setCastShadows(true);                  // directional, spot and point lights
sun.setShadow({ cascades: 2, distance: 80 }); // directional lights; changes only the settings given
sun.setShadow({ distance: 'auto' });          // follow the farthest visible receiver (the default)
spot.setShadow({ bias: 1 });                  // spot and point lights take bias, normalBias and intensity alone
light.setVisible(false); light.destroy();    // lights are objects: section 4
```

- Directional and spot lights shine along their -Z axis, so `lookAt` aims them; a directional light's position does not matter. A hemisphere light's sky is its +Y axis.
- A directional light has no target. To aim it at a point, pass the point minus the light's position as `direction`, or call `lookAt`.
- A light lights a camera's view when their layer masks share a bit, and then lights every object in it. Its mask also picks the objects that cast its shadows. An object with `castShadows` on a layer that the light lacks casts nothing, with no warning, and the light shines through it. Give the light that layer too, such as `layers: 1 | INTERIOR` (`concepts/render-layers`). Without lights, standard materials draw black.
- A fixed shadow `distance` and a camera that zooms out: the whole subject leaves the range at once, so its shadows vanish and pop back. Keep the default, `distance: 'auto'`, or set the distance each frame from the camera's distance to the subject. Round it up on steps of 1.25 that fall a whole step late. The automatic distance measures to the far side of each receiver's bounds, so give far scenery `receiveShadows: false` (`concepts/shadows`).
- Units: point and spot lights take candela, and directional, hemisphere and ambient lights take lux. A directional light of intensity π, about 3.14, shows a rough surface that faces it at nearly its full color. For real units, give point and spot lights `intensityUnit: 'lumen'`, and set the camera with `post.set({ ev100: 15 })` for a sunny day (`concepts/lighting`).
- Area lights: `createRectAreaLight` for windows, screens and soft boxes, `createTubeLight` for neon and fluorescent tubes. Intensity is the surface's brightness in nits, so a larger light of the same intensity gives more light. Shiny surfaces show the light's whole shape. They need a `range` and cast no shadows. Each costs a surface several times a point light, so the preset's `areaLights` caps them per frame: 4 on Low to 32 on Ultra. The lights that give the camera the most light shade first, and a light fades across the cap. Put the lights that matter nearest the camera, or make them brightest. They light from the frame after their 19 KB table file downloads with the first one. A failed download reports E1431 (`api/lights`).
- Spot light maps: the `map` option and `setMap` take sRGB pixels, top row first, or an engine texture, such as one that `assets.loadTexture` returns, and the light projects them over its cone. The picture fills the square around the cone, so a circle in its middle lands on the cone's edge. Its top row follows the world's up, so aim the light rather than rolling it. Its colors and brightness tint the light. The engine copies a texture into its picture once, so a texture that changes every frame throws E1112. It keeps the picture's detail up to 512 texels a side with mip levels, and reduces a larger texture to that. A small gobo therefore costs less memory than a detailed photograph. Distance from the light adds no blur, so soften the image itself for a soft pattern, and give a far, wide wall more texels. Up to 32 pictures show at once, rectangle lights and lamp patterns included. Copies by `scene.clone` share their light's place. `setMap(null)` goes back to one color (`api/lights`).
- Real lamps: `const lamp = readLampFile(text)` from `@null3d/engine/lamps` reads a lamp maker's `.ies` file (LM-63, type C; other files throw E1452). Give a point light `map: lamp.pattern, intensity: lamp.peak`, in candela and without `intensityUnit`. The pattern is 1 at its brightest; for another bulb use `lamp.peak * lumens / lamp.lumens`. The file's straight down is the light's -Y axis, and its horizontal angle 0 is -Z, so turn a street lamp about Y to throw along the road. Read each file once and share the `pattern` object: all lights that show it take one of the 32 places. For a spot light use `map: lamp.cone(angle)` with the light's own `angle`. Lit fog does not show the pattern (`api/lights#patterns-of-real-lamps`).
- Point and spot lights light the surfaces their ranges reach, through clustered lighting, so keep each range as short as the look allows. Surfaces show up to four visible directional lights: the first one that shares a layer with the camera casts the shadows, and three more add fill and rim light. They also show every ambient light, every hemisphere light, and the point and spot lights. Hemisphere lights are diffuse only and add to an environment's light; the environment's `intensity` and a material's `envIntensity` do not scale them. A scene lit by the sky's environment needs no hemisphere light.
- Shadows: the first directional light you created among those visible and sharing a layer with the camera casts them when it has `castShadows`, from meshes with `castShadows` onto meshes with `receiveShadows`. Its cascades fit the camera's view and keep still edges as it turns. The nearest cascade draws every frame, and far ones every few frames (`farCascadeInterval`). A far one draws before its turn once a caster in it may have moved by a texel of its map: a dynamic object or row by the way it moved, a swaying plant by the speed its material gives with `material.setSwaySpeed(flat, perScale)`, in meters a second for the fastest vertex. `@null3d/grass` and `@null3d/cloth` give their own. A dynamic character with a skeleton or morph targets counts its limbs as if they moved by 3 m/s. A material with a vertex offset and no speed makes the far maps draw every frame. `followMovingCasters: false` keeps its turns, so far moving shadows trail by a few frames. Neighboring cascades blend over a band, a share of each cascade's length (`shadowCascadeBlend`, 0.1). `shadowFilter` softens edges over 3 or 5 texels. Both follow the preset. Defaults: the preset's `shadowCascades` and `shadowMapSize`, the automatic `distance`, bias 0.01 and normal bias 0.02. Both are in world units, which the engine takes as meters. One texel of the surface's cascade caps each, and the surface's angle to the light scales it. A scene in another unit scales its models to meters or scales the biases. The map stores 16-bit depth. In far cascades a smaller `bias` then acts as 1.5 depth steps, about 2 cm 200 m out. Unlit materials show no shadows. Both GPU paths draw them. Instance batches take `castShadows` and `receiveShadows` in `createInstances`, or `batch.setCastShadows(true)` / `setReceiveShadows(true)`, for every row; sprite, point and line batches take none (`concepts/shadows`).
- Dark stripes on a lit ground, or lit triangles inside a hill's shadow under a low sun: give the ground's material `shadowSide: 'both'`. An open ground casts wrongly without it, single-sided or `doubleSided`. `createTerrain` sets it already. For a glTF ground, copy the material: `ground.setMaterial(materials.standard({ ...file.values, ...file.maps, shadowSide: 'both' }))` with `file` from `prefab.materialValues` (`concepts/shadows`).
- Soft shadow edges: `shadow: { angularSize: 0.0093 }` on the sun widens each edge with the gap to the caster, in radians across its disc. A spot or point light takes the same option for its glowing part, such as 0.06 for a lamp globe. The default 0 keeps the fixed filter. The preset's `softShadowSamples` sets the samples of each edge, and 0, on Low, keeps the fixed filter.
- A hero shadow fits a map to one object: `sun.setShadow({ hero: object })`, with `castShadows` on that object. Surfaces near it read the tile instead of the cascades. It suits one subject in close-up; for several, aim a shadowed spot light at each. The tile is 1,024, 2,048 or 4,096 texels on each side. `heroTileSize` names one, and the preset defaults to the size that keeps a car four times finer than the cascades. A larger hero needs a larger tile. The tile sets the atlas's layer size, so a large tile takes more memory. `hero: null` turns it off (`concepts/shadows`).
- Spot and point light shadows: each spot light with `castShadows` takes a tile of the shared shadow atlas, and each point light six. Point lights cast only where the preset's `pointLightShadows` is on (High and Ultra), or with that `createEngine` option. Compatibility mode stops at Medium, so it casts none there unless the option turns them on. The preset's `shadowTiles` caps the tiles, and the lights that look largest on screen get them first. `shadowTileSize` sets each tile's texels. All three are `createEngine` options. A tile draws again only when its light moves, or a caster in its view moves, changes its layers or changes its pose. So still scenes cost nothing per frame, and at most 12 tiles draw again in a frame. The biases are in world units, and a spot or point light applies them in full. `shadowFilter` softens its edges too, and `angularSize` widens them with the gap to the casters (`concepts/shadows`).
- A shadowed light inside a closed mesh that casts lights nothing outside it, even through a `diffuseTransmission` material. A light moved through an object therefore darkens the scene in the frame it enters the mesh. Keep a shadowed light out of every closed caster. Give a lantern's shell or its lamp no `castShadows` (`concepts/shadows`).
- Close outside a closed caster is safe: its far side still goes into the light's shadows. The tiles clip only parts nearer the light than a thousandth of its range. An open sheet, such as a `doubleSided` leaf, or a shell thinner than that shows a hole in its shadow there (`concepts/shadows`).

## 8. Geometry (`api/geometry`)

`ctx.geometry` has `box`, `sphere`, `plane`, `cylinder`, `cone`, `torus`, `capsule`, `circle` and `ring`. Each takes named options, such as `geometry.sphere({ radius, widthSegments, heightSegments })`, and an option left out takes its default (`api/geometry` lists them). Each shape is centered on its origin, with positions, normals and texture coordinates. A mesh keeps the vertices its generator built, and has no call that turns, moves or scales them. So turn, move or scale the object: `floor.setRotationEuler(-Math.PI / 2, 0, 0)` lays a plane flat. The package `@null3d/geometry` adds `torusKnot`, `icosahedron`, `octahedron`, `tetrahedron`, `dodecahedron`, `polyhedron`, `lathe`, `extrude`, `shape` and `tube`, with named options too. Each returns arrays for `geometry.fromArrays`: `geometry.fromArrays(torusKnot({ radius: 1, tube: 0.4 }))`. It also has `Shape`, `Path`, the curves (such as `CatmullRomCurve3`) and `ShapeUtils`, with points as `[x, y]` or `[x, y, z]` arrays.

```ts
const mesh = geometry.fromArrays({
  positions,                // 3 numbers per vertex: a Float32Array or a number[]
  normals,                  // 3 per vertex, or computeNormals: true instead
  uvs, uvs1, colors,        // 2, 2, and 3 or 4 per vertex; colors are linear
  tangents,                 // 4 per vertex, or computeTangents: true (needs uvs)
  joints, weights,          // 4 per vertex each, together, for skinning
  targets,                  // 4 per vertex for a generated shape's level morph, which a custom material's vertex offset reads as input.vertexRecord; not with morphTargets
  indices,                  // Uint16Array, Uint32Array or number[]; omit for one triangle per 3 vertices
  morphTargets: { positions: [smile, blink], normals, names: ['Smile', 'Blink'] },  // deltas, 3 per vertex per target
  // morphTargets.colors: color deltas, as many per vertex as colors; morphed colors clamp to 0..1
});
mesh.center;                // the center of the box around the mesh's vertices, in its own space
mesh.radius;                // the distance from that center to the farthest vertex
mesh.morphTargets;          // the target count; mesh.morphTargetNames lists their names
mesh.destroy();             // after the objects and batches that use it, in the same frame or before; E1111 while one does
geometry.memoryBytes;       // GPU bytes of every mesh; destroyed meshes give their room to later ones
mesh.updateVertices('positions', positions, start, count);  // new values of every vertex, same array type; start/count pick vertices; no allocation
// a mesh made in code plans its own levels on the job workers at its first draw, when it holds 4,096
// triangles or more, or 256 or more whose copies hold 65,536; it draws whole until they arrive.
// `levels: false` in its arrays or generator options plans none, `levels: true` plans at once at any size,
// `levels: { cards: true }` makes a mesh of cut-out leaf cards that draws fewer, larger cards as it shrinks
// on the screen; no targets, morph targets or joints (E1206); quality.set({ cardThinning }) moves where it starts
await mesh.buildLevels();  // plan now, or await the plan that runs; E1221 for joints, morph targets, or cards: true on a mesh made without
// planned levels go at the first updateVertices, and when a material with displacementMap or vertexOffset draws the mesh
mesh.setLevels([{ mesh: mid, error: 0.02 }, { mesh: far, distance: 80, material: farShading }]);  // levels by hand, most detailed first; wins over a plan
// every object and batch of `mesh` draws the coarsest level whose switch the distance passes:
// error (in the mesh's units), distance (meters at scale 1) or coverage (a share of the screen height);
// a level given by distance or a hand-set error fades over a band; a measured error switches at once
// and fades only once the governor raises the threshold above about one and a half pixels;
// setLevels(levels, { fade: false }) or { fade } on one level switches it at once below that point; switches grow; E1221 for bad levels;
// a level's `material` shades its own way, and a level without one draws with the level before's
object.setLevelBias(0.5);   // this object's own threshold: below 1 keeps detail, above 1 turns coarse sooner
object.setDrawRange(8, 120);   // draw only between 8 m and 120 m, fading at each edge; Infinity as the end means no far edge; batch.setDrawRange too
```

Each attribute also takes the 8-bit and 16-bit integer arrays that glTF's `KHR_mesh_quantization` allows. The GPU keeps them as integers, at half or a quarter of the floats' size. Plain integers read as whole numbers; `{ array, normalized: true }` reads them as fractions: 0 to 1 when unsigned, -1 to 1 when signed. Normals and tangents take `Int8Array` or `Int16Array`, colors and weights `Uint8Array` or `Uint16Array`, and joints `Uint8Array`, `Uint16Array` or whole numbers. Integer positions keep their units, so scale the object to meters, as a glTF node does. A mesh keeps the attributes it gets in their types. Meshes whose attributes have the same types share GPU buffers, so pass only the attributes the materials use. Bad arrays throw E1206, and a generator option that is not a finite number throws E1203. `api/geometry` covers vertex formats and meshes over 65,535 vertices. `updateVertices` takes `positions`, `normals`, `uvs`, `uvs1`, `colors` and `tangents`. Update the normals with the positions, because the engine does not compute them again. The mesh keeps the bounding sphere it was made with, so give objects whose vertices move outside it bounds with `setBounds`. A mesh with joints or morph targets takes no updates. The first update rebuilds the draw tables once, so make it in the setup.

## 9. Materials (`api/materials`)

```ts
const paint = materials.standard({
  name: 'Paint',                               // every material takes one; material.name reads it, and the lighting report and its warnings show it; without one it shows as 'material <n>'
  color: '#e8554e',                            // base color (sRGB), converted to linear once
  metalness: 0, roughness: 1,                  // glTF metallic-roughness; these are the defaults
  emissive: '#000000', emissiveIntensity: 1,   // light the surface gives off itself
  ior: 1.5, specularIntensity: 1, specularColor: '#ffffff',  // a non-metal's reflection; these are the defaults
  transmission: 0, thickness: 0,              // glass and clear water: give transmission at creation to let light through; bends by ior, blurs by roughness
  transmissionMap: tmap, thicknessMap: tmap,  // linear: the red multiplies transmission, the green thickness; each keeps a row slot and samples a specular slot's array, so the specular maps may draw beside them
  attenuationColor: '#ffffff', attenuationDistance: Infinity,  // the volume's color over that distance
  diffuseTransmission: 0, diffuseTransmissionColor: '#ffffff',  // leaves, petals, ears: light behind shows on the front; give it at creation; the base color does not tint it, but each instance's color in a batch with colors does
  shadowTransmission: '#000000',              // the color a shadow this surface casts lets through, for stained glass, colored filters and thin cloth; black gives the gray shadow; thickness and attenuationColor absorb along the light
  subsurfaceRadius: 0, subsurfaceColor: '#ffffff',  // skin 0.012 and [1, 0.4, 0.25], wax, jade: light spreads under the surface; give it at creation; blurs on High and Ultra, lookup on Low and Medium
  clearcoat: 0, clearcoatRoughness: 0,        // car paint, varnish: give a layer option at creation to have the layers
  sheenColor: '#000000', sheenRoughness: 1,   // velvet and cloth; black gives no sheen; no light or specular maps and no diffuseTransmission with layers
  iridescence: 0, iridescenceIor: 1.3, iridescenceThicknessRange: [100, 400],  // soap bubbles, beetles, oil: a thin film tints the reflection; no light or specular maps and no coat or sheen maps
  anisotropy: 0, anisotropyRotation: 0,       // brushed metal: the highlight stretches along the tangent, which the mesh's tangents or the coordinates give; no map needed
  opacity: 1,                                  // part of the alpha that 'mask' tests and 'blend' blends
  doubleSided: false, vertexColors: false, flatShading: false,  // fixed at creation
  contactShadows: true,                        // fixed at creation; false on grass, leaf cards and other thin surfaces that crowd or sway, where contact shadows darken and flicker
  alphaMode: 'opaque', alphaCutoff: 0.5,       // 'mask' cuts out below the cutoff; 'hash' draws the share the alpha sets; 'blend' shows through
  alphaToCoverage: true,                       // with 'mask': MSAA smooths the cut edges; 'centered' keeps far foliage's cover
  forceSinglePass: false,                      // with 'blend' and doubleSided: one draw for both faces
  blending: 'normal',                          // with 'blend': 'normal', 'additive', 'multiply' or 'weighted'
  depthWrite: true, depthTest: true,           // fixed at creation
  colorWrite: true,                            // false writes depth and no color, so it hides what lies behind it
  depthBias: { constant: 0, slopeScale: 0 },   // moves the depth before the depth test, for decals
  wireframe: false,                            // each triangle's edges as lines, any material
  toneMapped: true,                            // false keeps the display color on both paths; a blended surface keeps the curve on the HDR path
});
const glow = materials.unlit({ color: '#ffcc00' });      // its color as it is, whatever the lights
paint.set({ roughness: 0.4 });  // changes only the options you pass; set() is for setup, several values at once
paint.setUniform('roughness', 0.4);  // one value per call and no allocation: the call for a value a frame changes
paint.setMaps({ lightMap: map.texture, lightMapDirection: map.directionTexture });  // changes maps in place, no new material; null takes one away, a map left out stays
paint.setSurfaceMasks({ moss: 0.4, wear: 0.8 });  // partial amounts, or false to turn the mask rules off while AO stays

const brick = materials.standard({   // setMaps changes the maps later; the mesh needs texture coordinates
  map: color,                        // sRGB texture; multiplies color (its alpha multiplies opacity)
  metalnessRoughnessMap: orm,        // linear: roughness in G, metalness in B, as glTF packs them
  aoMap: orm, aoMapIntensity: 1,     // linear: occlusion in R darkens ambient light
  aoMapDirectIntensity: 1,           // 0 to 1, default 0: the map also shades direct light in cracks; 1 for scanned stone, wood and ground
  // surfaceMasks: { texture, moss: 0.6, dirt: 0.5, rust: 0.4, wear: 0.7 },  // one linear RGBA bake from
  //   `assets masks`: AO in R, curvature in G, porosity in B, lowness in A; fills the aoMap slot
  //   (give aoMap or surfaceMasks, not both); rules for moss, dirt, rust and edge wear before light
  normalMap: normals, normalScale: [1, 1],   // linear, tangent space
  // bumpMap: heights, bumpScale: 1,          // linear; a normalMap wins over it
  // displacementMap: heights,                // linear; moves vertices along their normals,
  // displacementScale: 1, displacementBias: 0, // shadows and bounds follow; parallax: true adds
                                              // parallax occlusion mapping from the same map,
                                              // with the relief's own shade under a sun with shadows
  emissiveMap: glow, emissive: '#ffffff',    // sRGB; multiplies emissive times emissiveIntensity
  lightMap: baked, lightMapIntensity: 1,     // baked light; load it with loadLightMap(url, { uvSet: 1 })
  lightMapMinRadiance: 0.05,                 // the least light a texel draws, in the file's decoded light;
                                              // lifts a bake's darkest texels without a re-bake; default 0
  lightMapDirection: bakedDirection,         // a directional bake: its directionTexture, the light
                                              // map's own texture with the direction in its level 1;
                                              // bends the baked light with the normal map; a
                                              // direction below the surface or of zero length
                                              // never darkens it
  lightMapOffset: [0, 0], lightMapRepeat: [1, 1],  // a bake's own placement of the light map; set() changes it
  lightMapDecode: 'rgbm',                    // Needle's light maps: color times alpha times 8; set() changes it
  specularIntensityMap: spec, specularColorMap: tint,  // intensity in linear alpha; color in sRGB
  envIntensity: 1,                   // the environment's and the reflection probes' light on it
  probeReflections: true,            // the scene's reflection probes light it in their boxes
  environmentDiffuse: true,          // false: no diffuse light from around it, reflections kept,
                                     // for a light-mapped surface whose map holds that light
  uvTransform: { repeat: [4, 2], offset: [0, 0], rotation: 0 },  // every map; set() changes it
  hexTiling: { strength: 1, scale: 1 },      // or true; set on tiled stone, plaster and ground; three reads per surface map hide the repeat; strength 0 is off; bump, displacement (also beside a normal map and with or without parallax) and light maps, a mask and a hash keep the plain read
  mapUvTransforms: { emissiveMap: { repeat: [2, 2] } },  // one map's own, as a file gives it
});
// A decal: a mesh of geometry.box() with this material projects it onto every opaque surface in
// the box, lit there. The box's z axis points out of the surface; its x and y sides hold the map.
const decal = materials.decal({ map: color, normalMap: normals, metalnessRoughnessMap: orm,
  angleFade: [Math.PI / 3, (4 * Math.PI) / 9],   // fades on surfaces that turn away from its z axis
  edgeFade: 0.2 });                              // fades near both ends of the box along z
scene.createMesh({ mesh: geometry.box(), material: decal, position, rotation, scale: [2, 2, 0.5] });

const stripes = materials.shader({ ...standardOptions, wgsl, uniforms });  // any standard option but the maps; wgsl: a tagged /* wgsl */ literal or .wgsl import with fn surface, fn vertexOffset, fn lobe or some of them, or a full shader
stripes.set({ speed: 2, roughness: 0.3 });  // uniforms of struct Uniforms and standard values alike
const worn = materials.shader({ wgsl, textures: { detail, wear } });  // each `var detail: texture_2d<f32>;` of the WGSL, sampled with detailSampler
worn.setMaps({ detail: other, wear: null });  // changes them by name with no new material and no new shader; null samples as white; the same texture again does nothing
worn.destroy();   // objects that still use it draw nothing; its place frees once none does
```

- `materials.standard` shades with glTF's metallic-roughness model: diffuse light that turns flat and dry as `roughness` nears 1, a GGX highlight, and a table of split-sum terms for the environment's light.
- `hexTiling` hides a repeating surface map: three rotated, shifted copies on a triangular lattice blend by continuous cell weights, with each map's transform applied first. Set it by default practice on tiled stone, plaster and ground, and leave it off for directional maps, cloth weave, cutout cards, foam and decals. `strength` (0 to 1, default 1) sets each cell's turn and shift; `scale` (above 0, default 1) sets cells to map repeats, where larger makes smaller cells. A material with `bumpMap`, `displacementMap` (with or without `parallax`, also beside a `normalMap`) or `lightMap`, or with `alphaMode: 'mask'` or `'hash'`, keeps the plain read. `set({ hexTiling })` changes it live, so a scene can turn it off on a weak device.
- `fog: false` keeps a material's color out of the scene's fog (`scene.setFog`).
- `materials.shader` keeps the standard look and lighting, and a WGSL surface function changes the surface before the engine lights it. Every `materials.standard` option but the texture maps feeds `defaultSurface()`. `references/shaders.md` has the contract.
- A map reads the texture coordinates that its texture's `uvSet` names, and a mesh without a second set gives its first. A mesh without texture coordinates draws the material without its maps. A normal map takes its frame from the mesh's tangents (`computeTangents: true`) where the mesh has them. Otherwise it finds the frame from how the positions and texture coordinates change between pixels.
- `alphaMode: 'mask'` with `alphaCutoff` draws nothing where the alpha falls below the cutoff. A material with `transmission` keeps its mask: the cut-out decides which pixels draw, and the light from behind fills the rest. With `alphaMode: 'blend'`, the surface blends over what lies behind it, and `blending` picks `'normal'`, `'additive'` or `'multiply'`. Blended objects cost culling and sorting in every frame, so use `'mask'` for cut-out shapes. `blending: 'weighted'` blends smoke, dense particles and crossing panes in any order with weighted blended order-independent transparency, where the sort by object would pop. It draws as one layer over the camera's other see-through surfaces, and custom materials and materials with `transmission` do not take it (`api/materials#weighted-blending`). `depthWrite`, `depthTest` and `depthBias: { constant, slopeScale }` set the depth state.
- `alphaToCoverage`, on by default, smooths a mask's cut edges with MSAA, for foliage and fences. A custom material takes it, and the `'hash'` mode, only where its WGSL sets or reads `s.alpha`; its shadow then keeps the mask's holes. `false` gives hard cut edges. `'centered'` centers the fade on the cutoff, so leaves that read several texels a pixel far away keep the cover that they have near, where the default fade, as three.js's, thins them. Without MSAA, as on every preset below Ultra, it is a plain mask. The `'hash'` alpha mode draws a share of the surface that its alpha sets, in a pattern fixed to the mesh. Fades and crossing see-through surfaces then need no sort. A double-sided `'blend'` material draws its back faces, then its front faces, so a glass ball shows its far side. On flat surfaces, `forceSinglePass: true` saves that second draw.
- A surface function may set `s.diffuseNormal` to light the point's diffuse and ambient light by a normal of its own, as a crown of leaves does with the crown's outward normal. The specular, the reflection and the light through the point keep `s.normal`. It starts as the mesh's normal, and a material that never names it takes the single-normal path and pays nothing (`shaders/surface-functions`).
- `s.ambientNormal` lights the sky's light alone (ambient, hemisphere, environment and probes) by a bent normal, and leaves the sun on the other normals. Setting `s.occlusionByMinimum = true` joins a baked `s.occlusion` with ambient occlusion by the smaller of the two, so the shade counts once. `s.lampOffset` moves the place where point, spot and area lights light the surface, as `s.shadowOffset` moves the sun's shadow lookup. `s.faceShade = 1.0` fades the sun and the lamps out before the edge of the lit side, so a normal map with `shadowSide: 'both'` shows no saw-tooth edge there. `s.transmissionColor` colors the light that passes through by `s.transmission`, so `s.baseColor` colors only the scattered light, as on dusty stained glass. `s.diffuseTransmissionNormal` names the side that the light through a thin surface shows on, for grass whose `s.normal` leans up. Each costs only the materials whose WGSL names it (`shaders/surface-functions`).
- Full shaders work in `materials.shader`: a `@vertex` entry point that takes an `InstanceIn`, and a `@fragment` one (`guides/custom-shaders`). They take no textures.
- A custom material's `textures` option gives the textures that its WGSL declares, up to 6, fixed at creation. `references/shaders.md` section 4 has the rules. Standard texture maps do not reach `materials.shader`.
- `material.destroy()` frees a material that no object needs. Objects that still use it draw nothing, and later calls with it throw E1101. Its textures stay: destroy them apart.
- `envIntensity` scales the scene environment's light and the reflection probes' light on one standard material, times `setEnvironment`'s `intensity`. It does not scale the light probe grid. With `probeReflections: false`, a surface keeps the environment's light where it lies in a reflection probe's box, and `set()` changes it.
- A light map lights only the diffuse color, so a metal takes nothing from it. Light a light-mapped room's metals with a reflection probe over the room at `envIntensity: 1`. Give the light-mapped surfaces `environmentDiffuse: false`: the probe then adds their gloss and does not count the map's light twice (`guides/baked-light-data#indoor-metals`). The option keeps screen-space bounce light, which adds the bake's bounced light a second time; where that shows, `quality.set({ bounceRays: 0 })` turns it off.
- To make a light map from a Cycles bake, run `bunx @null3d/cli assets lightmap encode <radiance.exr> <map.json> --gltf <model>`, and `bunx @null3d/cli assets lightmap direction <model> <direction.json> --size 1024` for its direction. A Cycles `DIFFUSE` bake holds E/pi, so set `lightMapIntensity` to pi and `environmentDiffuse: false`; a matte dielectric then draws `diffuse color × map value × scale`. A physical map with a caustic tail takes an explicit `--scale`, because the atlas peak bounds the scale. A light list in z-up takes `--lights-axis z-up`, and `--no-range-cut` matches a bake that ignored ranges. A file's `version` is its major version: a reader accepts the current and the previous one, refuses an unknown name in `requires` and names it, and ignores `generator` and `extras` (`guides/baked-light-data#bake-in-blender`).
- A rough surface looks different under a light map and under the same live lamp: the live lamp makes it brighter from the lamp's side and darker from the other side, most where the light grazes it. The total light is the same, so do not correct the bake for it. To compare a bake with its lamps without this difference, use a material with `roughness: 0` and `specularIntensity: 0` (`guides/baked-light-data#rough-surfaces-in-baked-and-live-light`).
- The light map encoder's `--page-mask` masks a shared page from every model. The `--include <node>` option restricts a `--gltf` mask to the named scene nodes, and a name that matches no drawn node is refused. The `--min-radiance` option sets the decoded floor and is refused at or above the atlas peak. The `--require-unique-uvs` option refuses overlapping or zero-area charts (`guides/baked-light-data#bake-in-blender`).
- A texel whose decoded light is below the near-black line draws black though it is not zero. The line is about 0.0023 linear, midway between the decodes of sRGB bytes 7 and 8. So byte 7 is below it and byte 8 above. A dim exposure can draw the byte-8 step black too. So the load's `report` counts `dimmest` texels at or below about 0.0024 apart, and `assets lightmap-report` prints both shares. Give it `--min-radiance` the venue's calibrated line. `lightMapMinRadiance`, in the file's decoded units, lifts the texel. `debug.probePixel` gives the stored `radiance`, the material's `leastRadiance` and the `flooredRadiance` (`guides/baked-light-data`).
- A ground plane made with `materials.shadowCatcher({ color, opacity })` shows only the main directional light's shadow, where the mesh sets `setReceiveShadows(true)`. The default color is black.
- `set()` changes values cheaply at any time. A standard material's or a decal's maps change in place with `setMaps()`, which takes no new place in the table of 1,024 materials. A layer's maps need the layer at creation (`clearcoat: 0` and so on). The bump map, the displacement map and `parallax` stay as created, and a light map of another `scale` keeps the material's `lightMapIntensity` and `lightMapMinRadiance`.
- Other options that change the shader or the pipeline are fixed when you create the material. They are `doubleSided`, `vertexColors`, `flatShading`, `alphaMode`, `alphaToCoverage`, `forceSinglePass`, `blending`, `fog`, `toneMapped`, `contactShadows` and the depth options. So create each variant before play, and switch with `setMaterial`.

## 10. Textures (`api/textures`)

```ts
const tex = await assets.loadTexture('/tex/bricks.png', {  // PNG, JPEG, WebP or AVIF
  colorSpace: 'srgb',        // 'srgb' for color maps; 'linear' for normal, roughness, metalness, AO
  flipY: true,               // default: the image's top row at v = 1; glTF textures use false
  wrap: 'repeat',            // 'clamp' (default) | 'repeat' | 'mirror', or [u, v]
  filter: 'linear',          // or 'nearest'
  mipmaps: true,             // the default for images; false for data
  anisotropy: 8,             // 1 to 16; the default, 1, is off
  uvSet: 0,                  // which UV set the map uses: 0 or 1
  group: 'detail',           // residency group; the first frame waits only for 'first-view' (the default)
  priority: 0,               // -128 to 127, higher uploads first among the group's own; the first view's first maps still go first
  progressive: true,         // upload a reduced first map, then the full chain from the same file
  holdBackLevels: 1,         // 1 to 3: mip levels that the first map leaves out
  premultipliedAlpha: false, // true to store color multiplied by alpha
});
// KTX2 of ETC1S or UASTC data (basisu, toktx): the device's compressed format, with the file's mip levels
const floor = await assets.loadTexture('/tex/floor.ktx2', { wrap: 'repeat' }); // color space from the file
floor.format;              // 'astc-4x4-unorm' | 'bc7-rgba-unorm' | 'etc2-rgb8unorm' | 'etc2-rgba8unorm' | 'rgba8unorm'
// KTX2 of UASTC HDR data: 'bc6h-rgb-ufloat' with BC formats, else 'rgb9e5ufloat'; always linear
const lamp = await assets.loadTexture('/tex/lamp-hdr.ktx2');
// KTX2 rows stay as the file holds them (first row at v = 0): encode with basisu -y_flip for planes; no flipY
textures.fromData({ width, height, depth: 1, format: 'rgba8unorm', colorSpace: 'linear', data }); // 4 numbers per texel
textures.fromData({ width, height, format: 'rgba16float', data: new Float32Array(width * height * 4) });
textures.fromData({ width, height, sourceFormat: 'rgb8', flipY: true, data: rgb }); // 3 bytes per texel, first row at the top; no host copy
textures.fromData({ width, height, data: draw(), remake: draw }); // draw() returns the data again after a GPU loss, with no copy kept
// fromImageBitmap uploads the bitmap as it is: decode with imageOrientation: 'flipY' to stand upright
textures.fromImageBitmap(await createImageBitmap(offscreenCanvas, { imageOrientation: 'flipY' }));
// An OffscreenCanvas drawn in the sketch: refresh only the rectangle that changed, at most 30 times a second
const context = canvas.getContext('2d', { willReadFrequently: true })!;
const screen = textures.fromCanvas(canvas, { refreshHz: 30 });  // the canvas stands upright on a plane
screen.refresh({ x, y, width, height });  // uploads only that rectangle; screen.refresh() reads all of it
// A video element on the page: engine.registerVideo(video, { name, maxSize }) there, then
const video = textures.fromVideo('intro', { mipmaps: false });  // the page sends each frame it presents
tex.update(bitmap);        // a new size is fine; or tex.update(data) of the same size
tex.width; tex.height; tex.bytes;   // size and GPU memory
tex.droppedLevels;         // largest mip levels the memory budget dropped, 0 to 3; width and height stay
tex.destroy();
textures.memoryBytes; textures.maxSize;  // GPU bytes of every texture; the largest width or height
```

- Data rows go from the bottom up: the first row is at v = 0. `rgba8unorm` takes a `Uint8Array` or `Uint8ClampedArray`, and `rgba16float` a `Float32Array` or a `Uint16Array` of half floats. Bad data or options throw E1208.
- Textures return at once and upload over the next frames, within each frame's upload budget.
- `scene.setBackground(tex)` shows a texture behind every object. The color set before it shows until its texels are on the GPU.
- `textures.fromPass(pass)` gives the texture of a scene or reflection pass from `render.addPass` (section 16).
- `textures.fromCanvas(canvas, { refreshHz })` follows an `OffscreenCanvas`. Give the rectangle of the refresh in the canvas's coordinates. A 256 x 256 rectangle is 256 KiB, so a 30 Hz screen stays within the upload budget. The rectangle must lie inside the canvas.
- `textures.fromVideo(name)` follows the video that `engine.registerVideo(video, { name })` registered on the page. The page scales each frame to `maxSize`, 512 texels by default, and sends one image per presented frame; a paused video costs nothing. Keep a frame within the upload budget: 512 x 288 is 576 KiB. A cross-origin video needs `crossOrigin = 'anonymous'` and CORS headers.
- Cube maps come from `assets.loadCubemap`, section 11.

Use KTX2 for large textures, above all on phones: a compressed texel takes a quarter or an eighth of the GPU memory of RGBA8. Encode mip levels into the file (`basisu -mipmap`), since the GPU cannot make them for compressed texels. UASTC keeps more detail, and ETC1S makes smaller files. The first KTX2 file downloads the transcoder, about 365 KB after Brotli. A page without KTX2 files downloads none of it.

The engine keeps transcoded textures in its cache of derived data, so a repeat visit skips the transcoder. Nothing to set up. `defineSketch`'s `cache` option takes a store of your own (`api/assets`).

A texture from a KTX2 file takes no `update`.

On WebGL2 the maps of one standard material share six textures on the GPU. Maps of one size, format and sampling count once, but each KTX2 map counts on its own. Past six, the material draws without its specular maps, then its light map (`api/textures`). Pack occlusion, roughness and metalness into one map, as glTF does.

## 11. Assets (`api/assets`)

```ts
assets.onProgress((loaded, total, url) => page.post('loading', Math.min(1, loaded / Math.max(total, loaded))));  // every download counts, a model's own files and a split light map's parts too; returns a remover
await assets.preload(['/tex/bricks.png', '/level.json']);      // a later stage's files; the setup's go in defineSketch's downloads
const data = await assets.loadJson('/level.json');             // also loadBinary, loadTexture
const tiles = assets.cache('my-game/terrain', 3);             // a namespace of the cache of derived data, kept across visits
const stored = await tiles.get(key);                          // Uint8Array or undefined; never rejects. Make the data on every miss
void tiles.put(key, new Uint8Array(heights.buffer));          // writes after the call; a new version deletes the old version's entries
// defineSketch(setup, { cache: indexedDbCache() }) keeps the engine's data in IndexedDB; false keeps none. Your own CacheStore also works. Import indexedDbCache from '@null3d/engine/cache'

const bitmap = await assets.loadImageBitmap('/ui/logo.png', { colorSpace, flipY, premultipliedAlpha });
// relative addresses resolve against the page; errors: E1411 download, E1412 decode, E1413 CORS
const ship = await assets.loadGltf('/models/ship.glb');        // Prefab
const upload = await assets.loadGltf(userFile, { rewriteUrl: (a) => (a.origin === location.origin ? a : null) }); // check the addresses a user's model names
const coarseOnly = await assets.loadGltf('/forest.glb', { maxLevels: 1 }); // a --stages model: 1 draws only the level or band in the file; the loader holds back a level the camera never draws, and fetches it once the camera comes close
const checked = await assets.loadGltf('/room.glb', { lightMapUvCheck: 'error' }); // refuse a model whose second texture coordinates collapse triangles, for an asset test; 'warn', the default, logs one warning with the node names and counts in a development build, and 'off' skips the check
const street = await assets.loadGltf('/street.glb', { anisotropy: 8 }); // anisotropic filtering of every texture of the model, 1 to 16, capped by the preset's maxAnisotropy; glTF samplers carry none, and the default, 1, is off
// before shipping: bunx @null3d/cli assets uv-audit room.glb --strict takes one or more models, or --page for a shared page, and finds triangles without area, corners outside 0 to 1, overlapping pairs with their texel bounds, gaps below the margin, welds, and stacked copies; assets optimize --check-light-uvs=error fails a model whose light UVs the optimizer collapsed or moved
// bunx @null3d/cli assets texture-audit ship.glb names the UV islands that black or another color between them would give seams through mip levels, reads optimized KTX2 files, and exits 1 when one is at risk; --fail-dark-share gates shading painted into a base color map; assets optimize and assets pad fill that space
const stop = assets.registerGltfExtension({                     // an add-on draws a glTF extension's primitives; the parts join the model
  extensions: ['KHR_gaussian_splatting'],                       // load(data, makers) returns { mesh, material } or a list, from makers.geometry and makers.materials
  load: (data, makers) => ({ mesh: makers.geometry.box(), material: makers.materials.unlit({ color: [1, 1, 1] }) }),
});
stop();                                                          // unregisters the handler
ship.find('Turret');       // a node: { name, position, rotation, scale, mesh, material, occluder }
ship.find('Turret').maps;  // its material's textures by option name: { map, metalnessRoughnessMap, normalMap, aoMap, emissiveMap, ... }, for a material of your own
ship.materialValues;       // each file material in file order: { name, unlit, values, maps, materials }; materials lists every copy that draws it, standard materials once unlit is false; materials.standard({ ...values, ...maps }) draws as the model's; no second download
ship.mapsOf(material);     // the textures of any material that the load made, copies for vertex colors or missing tangents included
ship.bounds;               // { center, radius, min, max } of the whole model
ship.materials;            // the file's materials; set() changes every copy
ship.clips;                // clip names, which a copy's animator plays
const env = await assets.loadEnvironment('/env/sunset.ktx2');  // from `bunx @null3d/cli assets env`
const hdr = await assets.loadEnvironment('/hdri/sunset_2k.hdr');  // .hdr or .exr, filtered on the GPU at load
const own = await assets.environmentFromData({ width: 256, height: 128, data });  // pixels that you compute: a Float32Array of linear light, 3 or 4 numbers per pixel, equirectangular, top row first, middle column toward +X; leave data unchanged until it resolves. Faces are 256 texels: draw a sun as a soft glow a few degrees wide, since a small disc shows square texels, and give the lower half light, or metal turns black below
const room = await assets.builtinEnvironment('room');          // a white room with boxes and glowing panels for soft, neutral light, made on the GPU; no file. Ask while loading: the next frame makes it whole (50-110 ms on phones)
const skyLight = await assets.skyEnvironment();                 // the light of setBackground({ sky }); follows the sun, drawing again each half degree it turns, then once more when it stops
const sky = await assets.loadCubemap([px, nx, py, ny, pz, nz]);  // square faces toward +X, -X, +Y, -Y, +Z, -Z, for scene.setBackground
const lut = await assets.loadLut('/grade.cube');                // .cube or .3dl; lut.size, lut.title, lut.destroy()
const baked = await assets.loadLightProbeGrid('/light/grid.json');  // a probe grid baked elsewhere, ready for scene.setLightProbeGrid
const map = await assets.loadLightMap('/light/wall.json', { uvSet: 1 });  // a split light map: { scale, texture, direction, directionTexture }; texture goes to materials.standard({ lightMap }), and a directional map's directionTexture, which is that same texture with the direction in its second level, to its lightMapDirection. An rgb8 map stays an 8-bit texture at any scale: the material multiplies its lightMapIntensity by the file's scale. `padding` (default 8, in texels at the radiance's resolution) extends each lit island into the unlit space in memory, so mip filtering and a sample beside an island never read black; 0 turns it off. The map also gives `metadata` (the file's JSON, frozen, with members the engine does not read) and `warnings` ({ code, message }[]; assert the codes, not the text): every build raises W1444 for `proofOnly: true` and W1445 when the levels, with other light-map loads in progress, need more engine memory than is left under the maximum, or, with other light-map loads and the textures that the engine holds at the fewest levels that the budget can leave them, pass the texture budget, which drops no level of a light map or data texture (destroy those that the scene no longer draws), and its message gives the most that the load's arrays take on the JavaScript heap; a development build, or `report: true` in any build, downloads the checks on first use and raises W1440 (zero radiance in holes that the padding could not fill; a hole no mesh samples is harmless, and `bunx @null3d/cli assets lightmap-report --mesh` finds the sampled ones), W1441 (zero direction where the radiance is lit: those texels lose the normal map's relief) and W1442 (direction not unit length)
const measured = await assets.loadLightMap('/light/wall.json', { report: true, directionCheck: 'error' });  // report: { file, loaded, memory }, computed by @null3d/baked-light/stats, which a Node tool can import for the same figures (the engine re-exports it as @null3d/engine/light-map-stats), whose readLightMap(text) and readLightMapPayloads(file, radiance, direction?, directionSize?, padding?) refuse what the loader refuses and give the padded levels that it uploads, whose payloadAddress(name, metadataAddress) finds a page as the loader does, and whose zeroRegions(radiance) lists the holes that W1440 counts and radianceZeros(radiance) gives W1440's zero figures alone; sampleRadiance(out, radiance, u, v) reads as the GPU's filter does, and sampleRadianceAt(out, radiance, x, y) at a place in texels, where a texel's center reads that texel alone; each radiance figure also counts nearBlack texels, whose largest channel after the scale is below minRadiance (NEAR_BLACK_RADIANCE, midway between the decodes of sRGB bytes 7 and 8; nearBlack(r, g, b, line?) decides one value), dimmest texels, whose largest channel decoded at scale 1 is at or below sRGB byte 8 (BYTE8_RADIANCE), and nonFinite texels, which only a half-float page holds, and `bunx @null3d/cli assets lightmap-report --map <json> --mesh <glb>` fails a node whose share of zero or near-black samples passes --threshold, and `bunx @null3d/cli assets lightmap-diff <old.json> <new.json>` gives the radiance texels that got darker or lighter (radianceDiff, in steps of the sRGB curve at the larger of the two maps' scales, leaving out a texel that is not finite) and the directions that turned (directionDiff); directionCheck 'error' refuses a W1441 or W1442 fault with E1434 in every build, for an asset test; 'off' skips the direction checks; @null3d/baked-light/placement gives needleLightMap(NEEDLE_components) and needlePlacement(map), which read a Needle node's light map and place it as the engine does (the engine re-exports it as @null3d/engine/light-map-placement)
const file = await assets.lightProbeGridFile(grid);              // the same file format, from a grid that bakeProbes made
const made = await assets.lutFromData({ size: 17, data });      // 3 or 4 floats (0-1) per texel, red fastest as in .cube; domainMin, domainMax, title
ship.destroy();   // frees its meshes, materials, textures, skeleton and clips; destroy its copies first, else E1111
```

Every load runs outside the sketch's frames, so a frame never waits for a download or a decode. Loads of one address at the same time share one download.

## 12. Animation (`api/animation`)

```ts
const hero = scene.instantiate(await assets.loadGltf('/hero.glb')); // skins and clips load with the model
const anim = hero.animator();           // the copy's group animates; throws E1218 on an object without clips
anim.clips;                             // the clip names
anim.play('run', { fade: 0.2, loop: true, speed: 1 });  // loop: false holds the last frame
anim.crossFade('walk', 0.3);            // = play('walk', { fade: 0.3 }); the layer's other clips fade out
anim.play('run', { fade: 0.3, transition: 'inertial' }); // samples only the run: the walk carries on at its speed and eases in
anim.play('walk', { time: 0.4 });       // starts 0.4 s in, so a crowd steps out of time
anim.play('run', { weight: 0.3 });      // a weight joins the layer's clips instead of fading them out
anim.setWeight('run', 0.6);             // 0 or more, on a clip that plays; free to call every frame
anim.playBlend({ idle: 0, walk: 1.4, run: 4 }, { fade: 0.2 });  // a 1D blend: clips at points
anim.setBlend(speed);                   // free every frame; the blend's clips keep one phase
const RUN = Object.freeze({ fade: 0.3 }); // frozen options and points are read once: switches allocate nothing
anim.play('wave', { layer: 1, fade: 0.2 });              // layers 0 to 3; each replaces the pose below
anim.setLayerMask(1, 'Spine');          // upper body only: the joint and every joint below it
anim.setLayerWeight(1, 0.5);            // 0 to 1; free to call every frame
anim.play('breathe', { layer: 2, additive: true });      // adds its change from its first frame
anim.setTimeScale(0.5);                 // 0 pauses the object's clips
anim.setUpdateInterval(4);              // a far crowd: sample this copy's pose once in 4 frames; 1 is every frame
anim.updateInterval;                    // reads it back
const off = anim.onEvent('footstep', (e) => page.post('sfx', e.clip));  // also 'loop' and 'finished'
anim.stop('walk', { fade: 0.3 });
anim.stop();                            // every clip; the object holds its rest pose
const head = anim.joint('Head');        // a joint's index; throws E1218 for a name it lacks
anim.setJointRotation(head, q, 0.5);    // turn halfway from the animated rotation toward q
anim.addJointRotation('Spine', twist);  // turn on top of the clips, in the joint's own frame
anim.clearJoint(head);                  // rotations hold every frame until cleared; 8 per object
const AIM = Object.freeze({ joints: ['Spine', 'Neck', 'Head'], limit: 0.8 }); // radians per joint
anim.lookAt(target, AIM, weight);       // the chain aims its last joint at a world point
anim.lookAt(point);                     // keeps the chain; anim.lookAt(null) stops
const twin = scene.clone(hero);         // the clone gets an animator of its own
// Joints are not objects. Meshes under bones (a sword in a hand) follow their joints.
// Clips also animate a model's morph weights, blended with the weights that setMorphWeight sets.

// Joint overrides: anim.setJointRotation(joint, q, weight) until anim.clearJoint(joint).
// Property animation: a lamp's intensity pulses, and glTF's KHR_animation_pointer tracks play with the clip.
const pulse = scene.animateProperty(lamp, 'light.intensity', { times: [0, 1, 2], values: [0, 5, 0], loop: true });
pulse.setTime(0.5);                     // any time; setSpeed, setPaused, setLoop, stop
// A glTF file's KHR_animation_pointer tracks move lights, material values and node visibility
// through the animator: copy.animator().play(name) plays them with the clip's time and weights.
```

Sampling and blending run on job workers; there is no update call. Playing a clip that already plays keeps its time, so calling `play` again costs nothing. Event handlers get one reused object, so copy what you keep. They run at the start of the next frame, before `onUpdate`.

## 13. Raycasting and queries (`api/raycast`)

```ts
const ray = { origin: [0, 0, 0], direction: [0, 0, -1] };
const hit: RaycastHit = { object: null, instance: -1, point: vec3.create(), normal: vec3.create(), distance: 0, triangle: -1 };
const opts = { maxDistance: 100, layers: PICKABLE };   // layers default: layer 0 alone
camera.screenToRay(input.pointer.x, input.pointer.y, ray);   //
if (scene.raycast(ray.origin, ray.direction, opts, hit)) { /* hit.object, hit.point, hit.normal */ }
scene.raycastAny(origin, direction, opts);             // true or false; fastest: line of sight
const n = scene.raycastAll(origin, direction, opts, hits);   // every triangle hit, nearest first
scene.raycastBatch(rays, opts, { distances });         // 6 numbers per ray; job workers; -1 = miss
scene.overlapSphere(center, radius, opts, out);        // objects with a triangle in the sphere
scene.overlapBox(min, max, opts, out);                 // returns the count, as overlapSphere
scene.raycast(o, d, { pointThreshold: 0.2, lineThreshold: 0.1 }, hit);   // meters: hit points and lines this near the ray, whatever their size
sprites.on('click', (e) => select(e.instance));        // sprite, point and line batches take pointer events
scene.pick(x, y).then((picked) => { /* pixel-exact: the object drawn at a CSS pixel, or null; picked.uv and picked.hasUv give the texture coordinates */ });
```

Hit objects are the same wrappers you created. `hit.instance` is the row of a batch, and `hit.triangle` is the triangle's index in its mesh. A hit on a mesh with texture coordinates also carries `hit.uv`, where on the surface the ray landed, and `hit.hasUv` says whether to read it. A sprite, a point and a line have none. `scene.pick(x, y)` answers a promise a frame or more later with `{ object, instance, uv, hasUv }`, or `null`. `uv` is the mesh's first texture coordinates at the pixel. A raycast on the same point gives the same values. `hasUv` says whether to read `uv`. It tests the pixel that the camera draws: cut-out masks and surfaces thinner than a pixel answer as the image shows them. A scene with a custom material that has no vertex offset, such as your own whole shader, answers its picks with a raycast. So does a masked custom material. A custom material with a vertex offset is picked where it draws, because the engine's pick build moves it as the surface draws. A material with `alphaMode: 'hash'`, a blended or transmissive material, a sprite, a point or a line answers with a raycast too. A raycast ignores masks. A pick that waits for its read when the browser takes the GPU away rejects with E1436; ask again on the new device. Raycasts hit sprites, points and lines where they draw, through the active camera. Then `hit.object` is the batch, `hit.instance` the sprite, point or segment, and `hit.triangle` -1. Overlap queries skip them. Queries test triangles, front faces only unless the material is `doubleSided`, and never hit hidden objects. They see the positions of the last frame's update, or this frame's in `onLateUpdate`. In `setup`, before the first frame, a query first applies the objects that `setup` has created and their transforms. A bake there then sees the built scene. A skinned character is tested in its bind pose. A NaN, an infinite number or a direction of length 0 throws in every build (E1203, E1108), so guard computed rays. Create `ray`, `hit`, `opts` and the `hits` and `out` arrays once and reuse them: queries then allocate nothing. The first query after a mesh appears builds its tree, about 0.25 µs per triangle on the job workers. The asset tool's `--bvh <triangles>` stores the trees of large meshes in the file instead (default 20,000).

## 14. Input (`api/input`) and controls (`api/controls`)

```ts
input.pointer;          // { x, y (CSS pixels), ndcX, ndcY, buttons, dx, dy, dragDx, dragDy, wheel, pinch, isTouch, locked }
                        // per frame: dragDx/dragDy only while a button is held; wheel is vertical scroll alone; pinch is the trackpad-pinch part of wheel
input.isDown('KeyW');   // KeyboardEvent.code names; 'Mouse0' to 'Mouse4' (Mouse0 is also a tap); 'GamepadA'
input.wasPressed('Space'); input.wasReleased('Space');   // true for one frame; a tap between frames gives both
input.value('GamepadRT');                // 0 to 1: triggers and stick directions such as 'GamepadLeftStickLeft'
input.actions.define({ jump: ['Space', 'GamepadA'], fire: ['Mouse0', 'GamepadRT'] });
input.isDown('jump');   // actions work in every input call; an unknown name throws E1205
input.touches;          // fingers on the canvas, oldest first: { id, x, y, dx, dy }; changes in place

import { createMapControls, createOrbitControls } from '@null3d/controls';
const controls = createOrbitControls(ctx, camera, {   // each option is also a property; api/controls gives each default
  target: [0, 1, 0], enableDamping: true, dampingFactor: 0.08,
  minDistance: 2, maxDistance: 30, maxPolarAngle: Math.PI * 0.49, enablePan: true,
});
controls.update(dt);                    // every frame in onUpdate; true when the camera moved
vec3.set(controls.target, 0, 2, 0);     // change the target in place; set any property at any time
controls.rotateLeft(a); controls.pan(dx, dy); controls.dollyIn(0.9);   // from code: keys, a gamepad
controls.stop();                        // drop the motion damping still carries, as a handover to a route does
controls.listenToKeyEvents();           // the arrow keys pan, and turn with Shift; keys, keyPanSpeed, keyRotateSpeed
controls.saveState(); controls.reset(); // keep and restore the target, the position and an orthographic zoom
// zoomToCursor: true zooms the wheel and a pinch toward the pointer; cursor, minTargetRadius, maxTargetRadius limit the target
createMapControls(ctx, camera);         // pans over the ground
// createFlyControls(ctx, camera, { movementSpeed, rollSpeed, dragToLook, autoForward }): WASD RF move, arrows QE turn, the pointer steers
// createFirstPersonControls(ctx, camera, { movementSpeed, lookSpeed, pointerSpeed, minPolarAngle, maxPolarAngle }):
//   WASD walks, a drag looks; while input.pointer.locked the mouse's movement turns the view, with no drag
//   controls.moveForward(d); controls.moveRight(d); controls.getDirection(out); controls.lookAt(x, y, z)
// either camera kind: an orthographic camera zooms by its view height, within minZoom and maxZoom

import { createTransformControls, createDragControls } from '@null3d/controls';
const gizmo = createTransformControls(ctx, camera, { mode: 'translate', space: 'world' });
gizmo.attach(crate);                    // the handles follow this object; gizmo.detach() hides them
gizmo.update(dt);                       // every frame in onUpdate; true when it moved the object
gizmo.dragging; gizmo.axis;             // 'X' | 'Y' | 'Z' | 'XY' | 'YZ' | 'XZ' | 'XYZ' | 'E' | null
// mode: 'translate' | 'rotate' | 'scale'; space: 'world' | 'local' (a scale drag always uses local)
// showX/showY/showZ, and showXY/showYZ/showXZ for the plane handles; size; translationSnap, rotationSnap, scaleSnap; layers (30) and pickLayers (29)
// minX..maxZ clamp a move's position relative to the parent, after the snap, as three.js does
// the scene's objects still take pointer events under a handle: skip a click while gizmo.dragging is true
const dragger = createDragControls(ctx, camera, [crate, barrel], { layers: 1 });
dragger.update(dt);                     // true when it moved a held object
dragger.dragging; dragger.hovered;      // the object each names, or null
// a press drags the object over a plane that faces the camera; the right button turns it
```

Input changes once per frame, before `onUpdate`. Give a canvas that takes touch gestures `touch-action: none` in its CSS, or the browser scrolls the page and cancels the touches. When the wheel or a pinch zooms the camera, stop the page from scrolling and zooming with `canvas.addEventListener('wheel', (e) => e.preventDefault(), { passive: false })` on the page.

The option `input: false` of `createEngine` turns the engine's listening off, for a page whose input another library records. The engine then adds no pointer, key, wheel, focus or gamepad listener, and none for the pointer lock or for its input's page visibility. It captures no pointer and leaves the context menu alone. It keeps the listeners that take no input, such as the canvas watch's `visibilitychange` (`api/input#input-off`). The sketch's input stays at rest: every key, button and action is up, and `value` gives 0. There are no touches, the pointer rests at the canvas's top-left corner, and objects get no pointer events. The engine's `requestPointerLock()` fails with E1426, and the page's own input code locks the canvas. A development build warns once for each kind when the sketch reads `ctx.input`, gives an object a pointer event handler or imports `@null3d/controls`. A game whose simulation a server replays decides nothing from input, object events, raycasts or controls. None of them is in its input log (`guides/deterministic-simulation`).

## 15. Post-processing (`api/post`)

`toneMapping`, `exposure`, `autoExposure`, `localExposure`, `bloom`, `ao`, `ssr`, `dof`, `motionBlur`, `outline`, `lut`, `grading`, `vignette` and `sharpen` are built. A view whose scene stops changing sharpens itself and rests the GPU; `createEngine({ still: false })` draws every frame instead (`concepts/post-processing`). Lit fog is built as a scene setting, `scene.setFog({ volumetric })`, not a post effect. Contact shadows are a directional light's shadow option, `contactDistance`, not a post effect. The default tone mapping is `'agx-punchy'`, AgX with more contrast and color; use `'neutral'` for product views. Ambient occlusion draws where the quality setting `aoScale` is above 0: on High and Ultra, or after `quality.set({ aoScale: 0.5 })` on phones and tablets. Screen-space reflections draw where `ssrScale` is above 0: from Medium up, or after `quality.set({ ssrScale: 0.5 })` on phones. Screen-space bounce light draws where `bounceRays` is above 0: on High and Ultra, or after `quality.set({ bounceRays: 8 })` on phones and tablets. It replaces the environment's diffuse light by its share, and it draws beside a light probe grid with a live bounce. A plain grid turns it off. Depth of field draws where `dofSamples` is above 0: from Medium up, or after `quality.set({ dofSamples: 16 })` on Low. Motion blur draws on every preset, with fewer samples on Low. The engine does not turn it off by itself for `preferences.reducedMotion`, so the sketch does.

```ts
post.set({
  toneMapping: 'agx-punchy', // the default | 'agx' | 'neutral' | 'aces' | 'none'
  exposure: 1,
  ev100: 15,                // camera exposure for lights in real units; false turns it off
  autoExposure: { minEv: -6, maxEv: 2 },  // the eye adapts from the camera's exposure: metering, percentiles, centerWeight, speedUp, speedDown, compensation; false turns it off
  localExposure: { shadows: 0.7, highlights: 0.85 },  // lifts dark places and dims bright ones of one picture: the share of their distance from middle gray that each keeps, 1 for unchanged; shadows: 1 where black should stay black; false turns it off
  bloom: { intensity: 0.2, threshold: 1 },  // knee, blend ('mix' | 'add' | 'screen') and weights too; false turns it off
  ao: { radius: 0.5, intensity: 1 },     // counts hidden sky sectors; darkens only ambient light; false turns it off
  ssr: { maxDistance: 50, thickness: 0.5 },  // smooth opaque surfaces reflect the screen in place of the environment; intensity, maxRoughness (0.5) too; false turns it off
  dof: { aperture: 1.8, focusPoint: [0, 1, 0] },  // a camera lens: f-number, focusDistance or a world point, focalLength ('camera'), maxBlur, blades; false turns it off
  motionBlur: { shutter: 0.5, maxBlur: 0.05 },  // streaks of the camera's moves and of moving objects: sixtieths of a second that the shutter is open, and the longest streak as a share of the height; one length at every frame rate; false turns it off
  lut, lutIntensity: 0.8,                // a table from assets.loadLut or lutFromData, or false; LUTPass's meanings
  grading: { whiteBalance: { temperature: 5000 }, lift: [0, 0, 0], gamma: [1, 1, 1], gain: [1.04, 1.0, 0.94],
             saturation: 0.9, splitToning: { shadows: '#3a4a7a', highlights: '#f0c088', balance: 0, strength: 0.25 } },  // a colorist's controls baked into a table by a job worker; false turns it off
  vignette: { intensity: 1, size: 1 },   // darkens HDR color before the tone curve; falloff (2) and roundness (0) too; false turns it off
  outline: { color: '#ffcc00', width: 3 },  // a crisp line, width in CSS pixels, with small steps below Ultra unless antialias is 'msaa'; hiddenColor draws it around hidden parts; meshes opt in with setOutlined(true)
});
post.cut();   // in the update that jumps the camera a short way: that frame draws no motion blur, and temporal anti-aliasing starts again; the engine finds a large jump by itself
post.set({ toneMapping: curveWgsl });   // WGSL with fn toneCurve(color: vec3f) -> vec3f in place of a built-in curve
const fx = post.addEffect({ wgsl, uniforms: { size: 4 }, order: 0 });  // WGSL with fn effect(input: EffectInput) -> vec4f; per-pixel effects join into one pass, at most 8
post.addEffect({ wgsl: streakWgsl, bloomLevel: 2 });  // WGSL that calls effectBloom(input.uv) reads that level of bloom's chain: a streak or a glare without its own blur; draws in a pass of its own
const dof = await post.addFeatureEffect(description, { wgsl, uniforms: { focus: 8 } });  // an add-on's full-screen pass from a feature description at the 'resolve' point, reading the scene's color and depth and writing the color; it draws only while the description's ready() is true
post.setEffectUniform(fx, 'size', 8);   // allocates nothing
post.removeEffect(fx);                  //
```

## 16. Render graph (`api/render`)

```ts
const map = render.addPass({
  kind: 'scene',                     // a camera draws the scene into a texture
  camera: topCamera,
  writes: 'minimap',                 // the texture's name; other passes list it in reads
  size: [256, 256],                  // pixels
  layers: MAP_LAYER,                 // optional: the camera's layers by default
  clearColor: '#103050',             // optional: the scene's background color by default
});
const screen = materials.unlit({ map: textures.fromPass(map) });
render.setPassEnabled(map, false);   // stops drawing; keeps its last image; compiles nothing once it has been on
render.setPassEvery(map, 4);         // a cadence: draws one frame in four, compiles nothing
render.removePass(map);              // destroys its textures
render.dumpGraph();                  // Graphviz DOT text of the compiled graph, for debugging
const water = render.addPass({
  kind: 'reflection',                // the camera's view mirrored across a plane, clipped at the plane
  writes: 'water',
  plane: { point: [0, 0, 0] },       // normal: [0, 1, 0] by default
  scale: 0.5,                        // optional: the preset's reflectionScale by default
  every: 1,                          // optional: draw in one frame of every N
  shownBy: [{ min: [-20, -0.5, -20], max: [20, 0.5, 20] }], // the surfaces that show it, waves and all: it rests while no camera sees them
});
render.setPassShownBy(water, boxes); // new boxes when the surface moves; [] rests, no list always draws
const half = render.addPass({ kind: 'scene', camera: mapCamera, writes: 'half', scale: 0.5 }); // share of the render size
const blur = render.addPass({
  kind: 'fullscreen',                // an effect's WGSL (fn effect) over a texture of its own
  wgsl: blurWgsl,
  writes: 'blur',
  scale: 0.5,                        // or size: [w, h]
  input: 'outlineMask',              // optional: 'sceneColor' | 'outlineMask'
  textures: { map: textures.fromPass(half) },  // optional: var map: texture_2d<f32> in the WGSL
  uniforms: { radius: 3 },
});
render.setPassUniform(blur, 'radius', 4);   // allocates nothing
post.addEffect({ wgsl: addBlur, textures: { blur: textures.fromPass(blur) } }); // effects take textures too
const waves = render.addPass({
  kind: 'compute',                   // a compute shader fills a storage texture; WebGPU only
  description: defineFeature({
    name: 'waves', frame: 'background', kind: 'compute',
    outputs: { waves: { default: 'black' } },   // one output names the texture
  }),
  wgsl: spectrumWgsl,                // a whole shader with @compute; group 0 binding 0 is its block, binding 1 its texture_storage_2d_array
  format: 'rgba16float',             // or 'r32float' | 'rgba8unorm'
  workgroupSize: [8, 8, 1],          // the shader's @workgroup_size by default; at most 128 invocations
  dispatch: 'writes',                // or counts along each axis
  values: [time],                    // up to 32 numbers, read as eight vec4f in the block
  textures: [textures.fromPass(half)],          // group 1, in map-slot order
  fallback: { wgsl: wavesFragments }, // the fragment form that WebGL2 runs; without it, WebGL2 throws E1220
  history: true,                     // two states: each run reads the state of the run before
  layers: 1,                         // array layers of each state; WebGL2 draws them one at a time, up to 32
  steps: 40,                         // runs a frame, swapping the states; render.setPassSteps changes it
});
render.setPassUniforms(waves, [next]);  // allocates nothing
render.setPassSteps(waves, 24);         // allocates nothing
render.resetPass(waves);                // the next frame clears both states
const surface = materials.unlit({ map: textures.fromPass(waves) });  // reads the newest state
const { data, width, height, frames } = await render.readPass(waves, {
  x: 0, y: 0, width: 8, height: 8,      // at most 64 each way; layer: the newest state by default
});                                     // four floats for each texel, from the row the compute form writes at index 0, a few frames later
```

- A pass runs only while a texture shows it or another pass or effect reads it. Scene and reflection passes draw the sun, its shadows, the ambient and environment light and fog. They draw the point, spot and area lights their view sees, and the scene's background; a scene pass with `clearColor` shows that color instead. A light that only the pass sees casts no shadow there. No pass draws ambient occlusion. Below Ultra the texture of a scene or reflection pass, such as a minimap or a flat mirror, gets no edge smoothing, because FXAA smooths the finished canvas alone. Where its steps show, ask for `antialias: 'msaa'`, or give a scene pass a `size` twice as large each way as it shows on screen.
- A custom material reads a reflection with `reflection_uv` from `null3d::reflection` and sets `s.reflection` (`shaders/surface-functions`, recipe 20).
- A compute pass's texture is a storage texture on WebGPU. Materials, effects and passes sample it in the same frame, because the graph orders the pass before its readers. The shader reads the render size, the clock, the camera and its values from the block that a full-screen pass's WGSL also gets. The texture is read as a 2D array of one layer. WebGL2 runs the `fallback` fragment form, or the call throws when it gives none.
- `history: true` keeps two states in the texture's layers: the first state's layers, then the second's. Binding 1 of group 0 holds the state that this run writes, and binding 2 the state of the run before, which the shader reads with `textureLoad(history, coord, id.z, 0)`. Each run writes the state that the run before read, and a frame of `steps` runs swaps them. A `texture_2d<f32>` map samples the state that the last run wrote; a `texture_2d_array<f32>` map sees both states. `render.readPass` answers through a promise and defaults to the newest state. `texture.layer` gives the first layer of that state. A stopped pass keeps its state and its image. On WebGL2 the fragment form reads the previous state as `input.color`, and `input.layer` names the layer that the draw writes. WebGL2 draws up to 32 layers one at a time. The WebGPU paths draw up to 128 with history and 256 without.
- A full-screen pass's `input.uv` is (0, 0) at its top left. Pass textures hold their bottom row first: sample one at `effectPassUv(input.uv)`; a reflection pass's texture on the HDR WebGPU path starts at the top row, so sample it at `input.uv`. `effectInputSize()` is the input image's size. A pass that reads the scene (input or depth) runs after the camera: materials showing it see the frame before; effects see the same frame.

Passes are declarations: the engine checks them, orders them, and shares memory between their temporary textures. No sketch code runs during rendering.

## 17. Quality (`api/quality`)

```ts
quality.preset;                         // 'low' | 'medium' | 'high' | 'ultra': the preset the engine runs
quality.settings.maxPixelRatio;         // the settings in use; a write throws a TypeError, so change them with set()
quality.set({ maxPixelRatio: 1.5 });    // from the next frame; E1213 for another setting or value
quality.renderScale;                    // the part of the canvas's width and height the scene draws at now
quality.set({ minRenderScale: 0.5, maxRenderScale: 1 });  // the range dynamic resolution moves in; 1 and 1 turn it off
quality.set({ minPixelRatio: 1 });      // stops the scale at 1 device pixel per CSS pixel, in the lowest tier too, on every device
quality.set({ maxAnisotropy: 4, uploadBytesPerFrame: 2 * 1024 * 1024 });  // texture sampling cap, upload bytes per frame
quality.settings.antialias;             // 'msaa' | 'fxaa' | 'none', changes only with the preset; createEngine's option fixes it for every preset
quality.settings.depthPrepass;          // true when opaque depth draws first; changes during play
await createEngine({ canvas, sketch, momentTransparency: true });  // blend the blended surfaces in the moment layer, without the sort; off on every preset
quality.settings.gpuOcclusion;          // true when the GPU skips hidden opaque objects (High and Ultra on desktops); fixed at the start
quality.set({ shadowFilter: 5, farCascadeInterval: 1 });  // shadow edge softness, 3 or 5 texels (1 is the lowest tier's single read); far cascades every frame
quality.set({ followMovingCasters: false }); // far cascades keep their turns while dynamic casters move in them (on by default)
quality.set({ keepStillShadows: false });    // give up the second shadow map that holds the casters that never move (on at High and Ultra, WebGPU alone)
quality.set({ shadowCascadeBlend: 0.2 });  // blend each cascade into the next over its last 20% (0 hands over at once)
quality.set({ lodThreshold: 1, lodShadowThreshold: 1, cardThinning: 12, cardPixelRatio: 2, lodFade: true });  // levels of detail: pixels, shadow map texels, leaf card pixels where thinning starts (0 off), the pixel ratio up to which those count as CSS pixels (1 counts device pixels), distance band fades
quality.set({ landShadowSteps: 24 });  // most steps of each height-map far shadow ray: 0 (off), 20, 24 or 32 from Low to Ultraquality.governor.steps;                 // the governor's steps past the render scale; onChange runs after each
quality.governor.farCascadeInterval;    // the shadow settings drawn now, which the governor may lower
quality.governor.lowest;                // true in the lowest tier: the render scale's floor at a third (or at minPixelRatio's scale), and bloom off; the sun's shadows stay on, with one read a pixel
quality.set({ governor: true });        // the governor on every device; by default phones and tablets run it, desktops do not
quality.set({ governor: false });       // no governor: maxRenderScale, full budgets, and the shadow settings as set
quality.settings.shadowCascades;        // cascades of lights that name none; changes only with the preset, as shadowMapSize does
quality.settings.morphTargets;          // most morph weights per object on WebGL2, the largest; changes only with the preset
quality.set({ textureMemoryMiB: 200 }); // lower the preset's texture limit; it never raises it (only the page's raiseLimits does); past it, textures from files drop mip levels; geometryMemoryMiB, shadowMemoryMiB and maxPixels work alike
quality.textureMemory;                  // { bytes, budgetBytes, droppedLevels, droppedTextures }; onChange runs on drops
await quality.calibrate();              // a game with a menu: defineSketch(setup, { calibrateOnCall: true }), then this call with the busiest view on screen; true when it found a preset; false at once when a result, the player's pick or a fixed preset exists, and false after 10 s when the scene still loads
await quality.setPreset('auto');        // a menu's "Automatic": forgets the player's pick and runs the preset that the engine measured or would choose; quality.choice is 'auto' or the pick
await quality.setPreset('low');         // every setting takes Low's value, but for gpuOcclusion and the page's options; resolves once its frame is on screen
const PARTICLES = { low: 500, medium: 2000, high: 5000, ultra: 10000 };  // your values per preset, in one table
quality.onChange(() => { particles.setActiveCount(PARTICLES[quality.preset]); });
const ai = quality.setBudget({ name: 'ai', ms: 2, min: 0.25, onScale: (scale) => { aiRate = scale; } });  // the governor, where it runs, lowers it in steps of 0.25 before each render-scale step; ai.ms = 2 x scale; ai.remove()
engine.mode.preset;                     // on the page: the preset, crashedStarts and memoryMaximumMiB
await engine.presetChecked;             // the calibration has ended, or none runs: engine.mode.preset holds its choice
engine.mode.presetCheck;                // what the calibration measured: { from, targetFps, rounds, endedAt, reused }, or null (also while a calibration during play runs)
```

The page's `?preset=low` switch fixes the preset for tests, and it wins over the crash marker: a crashed start does not lower it. A preset that the page's option names starts one lower after a start that crashed the tab. When the engine chose the preset itself, the game's first run calibrates it: it climbs while each preset holds the frame rate, to High at most, and steps down from a starting preset that misses. A later start calibrates again from the stored preset after play kept lasting headroom, or once the result is old, never during play. It keeps the settings that the sketch changed with `quality.set`. `engine.presetChecked` resolves once the calibration ends. A scene that the setup loads itself is calibrated before play, and `createEngine` waits for it. The `setPreset` call keeps the last frame on screen until the new preset's pipelines are built. So call it from a menu or a loading screen. Dynamic resolution lowers the render scale by 0.05 after about a second over budget, and raises it after 5 seconds with time to spare. Hold mode draws at `maxRenderScale`. When the scale reaches `minRenderScale` and frames still run long, the frame-budget governor lowers more settings, one step at a time. It draws coarser levels of detail and far shadow cascades less often, then takes the lighter shadow filter. Then it halves bloom's base, lowers and then removes ambient occlusion, and lowers screen-space reflections and contact shadows. Last, it updates far characters' poses less often and halves the fog's slices. `quality.governor` reports each (`concepts/quality-presets`). When the scale has held at its floor for a while and frames still miss, the governor enters its lowest tier. There the scale's floor falls to a third, bloom turns off, and the sun's shadows stay on with one read of the map per pixel. A tablet that reports 4 GB of memory or less starts at Low in that tier, on a canvas of one device pixel per CSS pixel. `lowestTier: false` in `defineSketch`'s options, or `?tier=off`, keeps the tier out. The governor raises each setting again in the reverse order after a stable period.

## 18. Messages and UI (`api/page`, `api/ui`)

```ts
// sketch.ts
page.post('score', { value: 10 });      // an optional third argument lists transferables
const stop = page.onMessage((type, data) => { if (type === 'difficulty') level = data.level; });  // returns a remover
ui.trackLabel(unit, 'hp-12', { offset: [0, 2, 0] });   //
ui.trackLabel(panel, 'card', { transform: 'world', offset: [0, 1.4, 0] });      // a plane of the scene
ui.trackLabel(head, 'title', { transform: 'billboard', rotation: 0.1 });        // faces the camera
ui.untrackLabel('hp-12');                               //

// page.ts
engine.onSketchMessage((type, data) => { if (type === 'score') scoreEl.textContent = String(data.value); });
engine.postToSketch('difficulty', { level: 2 });
engine.labels.bind('hp-12', document.getElementById('hp-12')!);   //

// start data: the setup reads it before the first frame, also in hold mode. The setup runs in the sketch worker, where window and document do not exist: read the page's query in the page and pass it here
await createEngine({ canvas, sketch, sketchData: { level: 2, stop: 'city' } });   // plain JSON data, up to 64 KiB
defineSketch<{ level: number; stop: string }>(({ data }) => { level = data?.level ?? 1; });   // in sketch.ts: data is undefined without sketchData
```

Messages are fire-and-forget. Send events, not per-frame state. A message reaches the sketch only after its setup, so pass what the first frame needs as `sketchData`. A recording keeps the start data.

## 19. Debug (`api/debug`, `api/stats`)

```ts
// Call these in onUpdate: each call draws its lines for one frame.
debug.line([0, 0, 0], [1, 2, 0], '#ff0000');     // colors as for materials; yellow by default
debug.box(min, max, color); debug.sphere(center, radius, color);
debug.arrow(origin, direction, length, color);  // length 1 unless given
debug.axes(objectOrPosition, size);             // an object's axes follow it in the same frame
debug.grid(size, divisions, { center, color, centerColor });  // GridHelper's defaults, 10 and 10
debug.frustum(camera, color);                   // in the canvas's shape
debug.light(sun, { position, size, color });    // a directional light's direction
debug.skeleton(hero, color);                    // skin joints: blue at the joint, green at its parent

debug.stats(true);                       // overlay at the canvas's top right: fps, CPU ms per thread and phase, tier, preset, render scale; options { collapsed, corner: 'top-right' | 'bottom-right' }, a card of work bars against the target, GPU ms, memory, triangles, objects
const s = debug.frameStats();            // the same figures: s.presentedFps, s.completedFps, s.cpuMs, s.threads, s.drawCalls; s.gpuMs, s.gpuStepMs, s.triangles, s.objects, s.wasmBytes, s.meshBytes, s.gpuTextureBytes, s.gpuBufferBytes, s.materials (places in the material table)
debug.view('normals');                   // 'lit' | 'normals' | 'depth' | 'wireframe' | 'overdraw' | 'shadows' | 'shadows-local' | 'motion' | 'levels' | 'lightmap' | 'lightmap-direction' | 'lightmap-zero' | 'lightmap-weight' | 'environment-share', or a view that an add-on feature registers; 'lit' draws the materials again
const probe = await debug.probePixel(cssX, cssY); // development only, async: the picked surface, the light map's stored radiance, the material's least radiance and the floored radiance, the direction, the normals, the guarded direction and the weight, the environment's share, the maps by slot, the frame's pixel and a verdict; see section 5
debug.lightMaps(false);                  // every material without its light map; true draws them again (?lightmaps=off)
debug.lightMapDirections(false);         // every light map without its direction, so it lights evenly (?lightmap-direction=off)
debug.metalEnvironment('off');           // every metal without the environment's light; 'on' raises envIntensity to at least 1; 'material' gives the materials' own (?metal-env=)
debug.shadowCamera(player);              // place the sun's shadow cascades from another camera; no argument goes back
debug.cullingSpheres(true);              // the culling sphere of each of the first 128 objects whose mesh has levels, until false
debug.cullingSpheresDrawn();             // the spheres that the last frame drew: 0 while the switch is off, and in a release build
```

`?view=<name>` in a page's address picks a view with no code change. `'levels'` colors each draw by its level of detail, dithers a fading band's two colors, and marks a source that the size rule or a draw range hid. An add-on adds a view through the `debugViews` field of its feature description. Debug drawing and `debug.view` exist in development builds only. In a production build every drawing call and `debug.view` do nothing. The build holds none of their shaders or drawing code. The exceptions are one traversal of objects whose meshes have levels, the culling's level code, and the light-map switches' copy of the material rows in the engine core. A debug view replaces every material until the next call, clears to black and skips tone mapping. `'motion'` instead shows each pixel's motion since the last frame, camera included. Hue is the direction (red right, cyan left), and brightness the length, full at 16 pixels. It catches objects that jump, batch rows that teleport and vertex offsets that stutter. Lines are one pixel wide, and objects in front of them hide them. `debug.stats` and `debug.frameStats` work in every build. The figures are means over the last half second. They are 0 for about half a second after the first call. `frameStats()` allocates nothing, so you can call it every frame. The object changes, so copy it with `JSON.parse(JSON.stringify(s))` before you send it. Its first call turns on GPU timing on one frame in eleven for the engine's life. It also turns on the texture and mesh memory figures, and on WebGPU the GPU culling counts. Triangles and objects count every pass, shadow maps included, so an object counts once per pass that draws it. For percentiles of CPU and GPU time and memory, call `engine.measure(seconds)` on the page (section 1). A page that draws with another engine shows its own figures in the overlay's panel with `StatsPanel` from `@null3d/engine/stats`, or as text with `statsText`. On a development build, `?inspect` opens the in-page inspector, and `bunx @null3d/cli mcp` serves the same calls to an agent (`guides/debugging`).

The light-map views: `'lightmap'` shows each light map's light times its intensity, and `'lightmap-direction'` its direction as 0.5 + 0.5 × d (mid-gray for zero). The zero view, `'lightmap-zero'`, shows its exact zero texels in magenta and texels below the black threshold in red. In the light-map views, a material without a light map shows dark blue, and a mesh that lacks the light map's second set shows orange. `'lightmap-weight'` draws the direction's weight over two, after the normal map and the guard (mid-gray is 1, black removes the light and white doubles it). `'environment-share'` draws the share of the light that the environment and the reflection probes give, 0 to 1, before the exposure and the tone mapping. Both draw with the standard material's own shading, and a pair that another material draws shows dark blue.

`debug.probePixel(x, y)` reads one pixel, in a development build only: the object and triangle under it, the light map's stored radiance, the material's `leastRadiance` and the `flooredRadiance` after it, the direction, the mesh's and the shading normals, the guarded direction and the weight, the environment's share and irradiance, the material's maps by slot, the frame's pixel, and a `verdict` that names the first cause of a dark surface (`'near-black radiance'` after the floor, `'direction opposes the normal'`, `'metal with no environment'`, `'mesh lacks the light map UV set'`, `'no light regime'`, or null). It draws the lit channels for a few frames while it reads them, so the view flickers, and the development build keeps each light map's radiance payload in memory for it.

The light-map switches act in every view and never change a material's own values. So a later value, a map that finishes loading and a new material all draw with them.

## 20. Math, color and time (`api/math`, `api/time`)

```ts
import { vec3, quat, mat4, math, color } from '@null3d/engine';
const tmp = vec3.create();                // create once in the setup, reuse every frame
vec3.set(tmp, 1, 2, 3); vec3.add(tmp, tmp, other); vec3.normalize(tmp, tmp);
// Also vec3.copy, sub, multiply, scale, scaleAndAdd, negate, cross, lerp, min, max,
// transformQuat, transformMat4; and dot, length, squaredLength, distance, squaredDistance, angle.
quat.setAxisAngle(q, [0, 1, 0], angle); quat.fromEuler(q, x, y, z, 'XYZ'); quat.slerp(q, a, b, t);
quat.lookAt(q, eye, target);              // +Z toward the target, as a mesh looks
// Also quat.create, set, copy, identity, fromMat4, rotationTo, multiply, rotateX/Y/Z, invert, normalize, dot.
mat4.compose(m, position, rotation, scale); mat4.decompose(position, rotation, scale, m);
// Also mat4.create, identity, copy, multiply, invert.
math.clamp(v, lo, hi); math.lerp(a, b, t); math.damp(a, b, lambda, dt); math.degToRad(d);
// Also math.inverseLerp, mapLinear, smoothstep, radToDeg, euclideanModulo.
math.random(); math.seed(42); math.randFloat(lo, hi); math.randInt(lo, hi); math.randFloatSpread(r);
color.fromHex(out, '#ff8800');            // linear RGB from an sRGB hex value
color.fromSrgb(out, r, g, b); color.fromHsl(out, h, s, l); color.srgbToLinear(c); color.linearToSrgb(c);

time.now; time.dt; time.frame;            // seconds, the frame's step in seconds, frame counter
```

- Each helper writes its result into its first argument, `out`, and returns it. Inputs can be tuples such as `[0, 1, 0]`, plain arrays or typed arrays. Make `out` arrays with `create()`, never in per-frame code.
- Angles are in radians. `quat.fromEuler` takes the axis orders of `setRotationEuler`, `'XYZ'` by default; gl-matrix's function of that name takes degrees.
- `quat.lookAt` gives a mesh's rotation. For a camera or a light, which looks down -Z, swap `eye` and `target`.
- `math.random` draws from one generator per thread. `math.seed(n)` makes a run repeatable. Hold mode seeds it and routes `Math.random` to it.
- Color options take `'#rrggbb'` or `'#rgb'` strings and `0xrrggbb` numbers, which are sRGB, and `[r, g, b]` arrays, which are linear. The engine converts hex colors to linear once, when the call receives them. The `color` helpers give linear RGB, which color options and instance colors take.
- Components run from 0 to 1 for a lit `color`, the other reflectance colors and a light's color, which its `intensity` scales. A color that is light takes them from 0 to 65504: `setFog`, `setBackground`, `emissive` and a pass's `clearColor`. So does the `color` of unlit materials, sprites, points and unlit lines. `specularColor` takes any number from 0 to the largest 32-bit float. Outside its range, a color throws E1204.
- For a glow, give the hue in `emissive` (0 to 1) and the strength in `emissiveIntensity`. A `vec3f` uniform takes a hex color or any three finite numbers, which its shader reads as they are.

A simulation that a server replays imports its math from the maths entry, never from `@null3d/engine`. That bundle brings engine code with a top-level `FinalizationRegistry`, which a replaying engine's scan refuses. A bundler that keeps namespaces whole, such as Bun 1.3.11, also brings `Math.sin`, `Math.random` and page code:

```ts
import { createMath } from '@null3d/engine/math';          // createMath and the array types
import * as vec3 from '@null3d/engine/math/vec3';          // every vec3 helper but angle
import * as quat from '@null3d/engine/math/quat';          // create, set, copy, identity, fromMat4, lookAt, rotationTo, multiply, invert, normalize, dot
import * as mat4 from '@null3d/engine/math/mat4';          // every mat4 helper
import * as math from '@null3d/engine/math/math';          // clamp, lerp, inverseLerp, mapLinear, smoothstep, degToRad, radToDeg, euclideanModulo
import { acos, cos, exp, sin } from '@clockwork2/engine/dmath';  // an exact math library, imported by name
const exact = createMath({ sin, cos, acos, exp });         // once, at load
exact.quat.setAxisAngle(q, [0, 1, 0], a); exact.quat.fromEuler(q, x, y, z, 'YXZ'); exact.quat.slerp(q, a, b, t);
// Also exact.quat.rotateX/Y/Z, exact.vec3.angle and exact.math.damp: the main entry's arithmetic on the functions given.
```

- The sub-paths hold only helpers of exact arithmetic, each the main entry's own function. The eight that need a sine, a cosine, an arc cosine or an exponential come from `createMath`. Given `Math`'s functions, it gives the main entry's results bit for bit. It throws E1213 without one of the four.
- The random helpers and `color` are drawing only. A simulation draws random numbers from its own seeded generator.
- The sketch keeps the main entry's helpers and draws the state that the simulation sends; it never computes that state again (`guides/deterministic-simulation`).

## 21. Tasks on the job workers (`api/tasks`)

```ts
import { runTask, type Task } from '@null3d/engine';

const sort: Task = {
  name: 'splat-sort',                                   // an add-on's own name
  script: new URL('./sort-task.ts', import.meta.url),   // a module that exports run(input, wasm)
  wasm: [{ name: 'sort', url: new URL('./sort.wasm', import.meta.url), what: 'the sorter' }],
};
const answer = await runTask<[order: number[]]>(sort, [view], []);  // view: a SharedArrayBuffer
```

- The task runs in a job worker, never in the thread that runs the sketch. A frame never waits for it.
- An answer arrives between two frames, so its `then` callback runs before the next `onUpdate`, and that frame draws what the task wrote.
- A `SharedArrayBuffer` in the input is shared with the worker, not copied. Write it with `Atomics` while the task runs, and read it once the promise resolves.
- Tasks run at the same time in different job workers. Their answers come back in no fixed order.
- A task that runs every frame sends its input and answer as arrays or typed arrays (`api/tasks`). A task that runs seldom may pass objects.
- The build bundles the module that the task names, so it may be TypeScript. A browser cannot import raw TypeScript, so do not copy the file yourself.
- A failed task rejects with a `TaskFailure` whose `stage` is `'load'`, `'run'` or `'stopped'`. A WebAssembly file that does not download or compile rejects with an engine error.
