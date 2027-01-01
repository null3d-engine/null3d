---
id: api/engine
title: "Page API: createEngine"
summary: "createEngine options and start errors; memory; the material table; capabilities and mode; pausing, detaching, failures, measuring, captureFrame, messages, pointer lock, swapping the scene and destroy."
---

# Page API: createEngine

`createEngine` starts the engine on a canvas and runs a sketch. It returns an `Engine`, the page's handle on the running engine. The page keeps the HTML, and the sketch builds the scene in a worker of its own. The page's calls are in [engine.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/engine.ts).

```ts
// page.ts
import { createEngine } from '@null3d/engine';

const canvas = document.querySelector('canvas')!;
try {
  const engine = await createEngine({
    canvas,
    sketch: new URL('./sketch.ts', import.meta.url),
    onProgress: (stage, progress) => console.log('start:', stage, progress), // core-download, core, sketch, first-frame
  });
  engine.onFailure((error) => console.error(error.code, error.message));
  await engine.firstFrame; // the first frame is on the screen
  await engine.texturesResident; // every material's map is on the GPU: remove the loading screen
} catch (error) {
  // The browser cannot run the engine, or the engine stopped before its first frame: show the page
  // without the scene.
}
```

## The start

`createEngine` tests what the browser offers, and picks the build and the GPU path (tier) from those tests, not from browser or GPU names. One later choice on WebGPU does read names: a start-up measurement of the draw path runs only on an Apple GPU in WebKit ([Never branch on GPU names](../concepts/backends.md#never-branch-on-gpu-names)). It starts the engine's threads, loads the sketch module and runs the sketch's setup. It resolves once the setup has run. The start's stages are in [engine.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/engine.ts), [browser-check.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/browser-check.ts) and [loader.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/loader.ts).

### Wait for the first frame

`engine.firstFrame` resolves once the GPU has finished the first frame that draws. If the engine stops drawing before that frame, `engine.firstFrame` rejects with the failure that ended its frames, such as [E1404](../errors/E1404.md) when the thread that draws fails. A destroy before the first frame rejects it with [E1420](../errors/E1420.md).

While the first view's textures still upload, the engine first records frames that run the scene's texture uploads and creations without drawing, on every device. The promise then waits for the first frame with draws. The `?load-frames=off` switch makes every frame draw instead. The textures of a later [residency group](#residency-groups) upload after the first frame, over frames that draw.

`engine.texturesResident` resolves once every texture of the scene holds its full mip chain on the GPU. A large compressed texture uploads a band of rows per frame. Its material draws with its base color alone until the first map ends, which can follow the first frame by several frames.

A progressive texture's full chain follows its reduced first map, so the promise waits for that too. The upload frames draw nothing, so this promise can resolve just before `engine.firstFrame`.

Await both promises before the page reports the scene ready. A scene with no texture, or only small ones, resolves the second promise as the first frame arrives, so the wait adds nothing there. It rejects with the same failures as `engine.firstFrame`.

It also rejects with [E1109](../errors/E1109.md) when a texture waits to upload while every frame fails for engine memory for 10 seconds. The scene then shows no map, so the page reports the stall rather than waiting for ever. The engine keeps running, and the uploads finish when memory frees. The rejection comes at once, also while a calibration runs.

When the engine chooses the preset itself, the game's first run on the device [calibrates](../concepts/quality-presets.md#the-calibration) it, and `engine.presetChecked` resolves when the calibration ends. A scene that the setup loads itself is calibrated before play, and `createEngine` waits for it. The first frame is then on the screen before `createEngine` resolves. A later start takes the stored result instead, and runs no calibration until the result is due for one [again](../concepts/quality-presets.md#calibrating-again): after play showed lasting headroom, or once the result is old. With a fixed preset, `engine.presetChecked` resolves with `createEngine`.

When work that the sketch named fails during the setup ([E1448](../errors/E1448.md)), the calibration ends with no result, the game plays at the device's preset, and the next start calibrates again.

### Wait for the whole scene

`engine.settled` resolves once the scene has finished loading after its first frame. It waits for the first frame, then for every texture of every residency group to hold its full chain, every load to end, every pipeline to finish building, a calibration to end, and every piece of work that the sketch names with [`ctx.engine.settleAfter`](sketch.md#the-engine-field). All of these must hold for a short quiet time, so a scene whose next load starts just as one ends does not settle between them. The canvas then takes the `data-null3d-settled` [readiness mark](../guides/testing.md#readiness-marks).

`engine.sceneBuilt` resolves at the same point without waiting for the calibration. It takes the `data-null3d-scene-built` readiness mark.

Use it when the check runs during play and the loader should not wait for it. If the check later lowers the preset, pipelines or the render scale can change after `sceneBuilt` resolves. Await `engine.settled` when the picture must stay final. It rejects for the same failures as `engine.settled`, at once, also while the check runs.

On a first run, the calibration of a scene that names later work begins at this point. A game that hides its loader here starts the [calibration](../concepts/quality-presets.md#the-view-to-calibrate-with) itself.

Await `engine.settled` to hold a loading screen until nothing on the screen changes or sharpens any more. Await `engine.firstFrame` and `engine.texturesResident` instead to show the scene as soon as its first view is ready, and let the rest arrive in view.

```ts
// main.ts: the loading screen covers the whole load
const engine = await createEngine(canvas, { sketch: './sketch.ts' });
try {
  await engine.settled;
} catch (error) {
  // The scene misses a part, or the engine stopped
  showMessage(error instanceof Error ? error.message : String(error));
}
loader.remove();
```

It does not wait for a model's levels that load as the camera comes close, which may never load, or for a still camera's frames to blend. A held frame settles with the first frame, and a replay with its last frame. It resolves once per start: a load after it, or a scene that `swapScene` brings in, does not reopen it. It rejects as `engine.texturesResident` does.

It also rejects with [E1448](../errors/E1448.md) when work that the sketch named with `ctx.engine.settleAfter` before the scene settled rejects. The scene then misses a part, and the engine keeps drawing. Catch the rejection, because a page that awaits `engine.settled` with no catch keeps its loading screen for good. The canvas takes neither of the two readiness marks after such a failure.

`onSketchError` receives the work's own error once, at the failure, and `engine.sceneBuilt` rejects then too. For work that fails during the setup, both come when the setup ends. A [calibration](../concepts/quality-presets.md#the-calibration) that measures holds the rejection of `engine.settled` until it ends. Thus, a loading screen that leaves at the rejection does not show a preset change.

A check or a calibration that still waits for the scene to settle stops at the failure, with no result, and `engine.settled` rejects at once. A texture stall follows the same rule.

After a stall, the engine can still find the scene settled once memory frees. The canvas then takes the two readiness marks, though `engine.sceneBuilt` and `engine.settled` stay rejected. A calibration that the game starts after that measures the scene.

The quiet time counts the sketch's own clock, so a paused engine, or a page in a hidden tab, does not settle until it runs again. A promise given to `settleAfter` that never ends holds the signal for good. A page that must show its scene in the end can stop waiting after a limit of its own, and show what is drawn then.

### Residency groups

A scene can load more textures than its first view shows. Give the rest a group of their own, and the first frame waits for the first view's textures alone. Each texture load takes a `group` option, a name of your choice, and so does a texture that the sketch makes in code ([Textures](textures.md#options)). A load that names no group belongs to `'first-view'`.

The loads that take the option are `assets.loadGltf`, `loadTexture`, `loadEnvironment`, `loadCubemap`, `loadLightMap`, `loadLut` and `loadLightProbeGrid`.

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ assets, scene }) => {
  const hall = assets.loadGltf('/models/hall-v2.glb'); // the first view
  const props = assets.loadGltf('/models/props-v2.glb', { group: 'detail' });
  scene.instantiate(await hall);
  void props.then((prefab) => scene.instantiate(prefab)); // the props stand as they land
});
```

```ts
// page.ts
await engine.firstFrame;
await engine.resident(); // the first view's maps are on the GPU: remove the loading screen
await engine.resident('detail'); // the props' maps are on the GPU too
```

The first frame, and the upload-only frames before it, wait for the first view's first maps alone. The textures of a later group upload after them, over frames that draw. The groups upload in the order that the scene first named them.

Inside a group, a texture's first map uploads before any full chain, then by the load's `priority`, higher first. Until its first map arrives, a later texture draws as if its material had no map.

`engine.resident(group)` resolves the first time that the group's first maps are all on the GPU. Then no load of the group runs, and none of its textures waits for its first map. A progressive texture's hidden full chain does not hold the wait.

With no group, the call waits for the first view. It covers every load of the group that the setup calls, awaited or not.

`engine.resident(group, { full: true })` resolves when every full chain of the group is up, so no texture of the group still draws a reduced first map. Each group keeps one wait of each kind. The wait ignores the levels that the memory budget drops for its own reasons, and a later budget reload does not reopen it.

A memory budget's load again of a texture counts as a full-chain wait. `resident(group, { full: true })` waits for its swap; the wait for the first maps does not.

A later group's first maps upload behind the first view's full chains, because group order comes first. So a later group's residency includes those full chains.

A group that no load has named yet waits until a load names it and its textures arrive. So a group whose loads start after the first frame resolves too. Each group resolves once, for the start, and a later load of the group does not reopen it. The promise rejects as `engine.texturesResident` does.

`engine.texturesResident` covers every load that the setup calls, in every group. So a page that waits for it also waits for the later groups. A page with a later group hides its loading screen at `engine.firstFrame` and `engine.resident()` instead.

A load that starts after the setup counts only when it starts before the promise resolves. When a scene starts a group's loads at the first frame, the promise can resolve with the first view, before those loads start.

In the sketch, `ctx.engine.resident(group)` reads the group as it is at the call. It resolves at the first frame after the call where the group is resident. So a call after a new wave of loads waits for that wave ([The engine field](sketch.md#the-engine-field)).

The `texture-decode` and `texture-upload` stages of `onProgress` give their group in `group`, and each group counts its own loads. The first view's stages count the loads that start before `engine.texturesResident` resolves. A later group's stages count its loads at any time. So a page can show a bar for the group after the loading screen has gone ([Report the start's progress](#report-the-starts-progress)).

A development build warns once of a wait for a group that no load or texture names, on the page or in the sketch. The warning comes after 30 seconds of the scene's time. The count starts at the first frame, or at the wait when the wait comes later. Without the warning, a misspelled name would wait for ever.

The loads and textures of one scene name at most 30 groups, the first view among them. A load or a texture that names a 31st group throws [E1226](../errors/E1226.md). A call that gets a name that is not a non-empty string throws it too.

Both waits take an options object, which holds `full` alone. A development build refuses any other option, or a `full` that is not a boolean, with [E1213](../errors/E1213.md).

### Progressive detail

A load can draw a reduced first map, so the first frame shows that texture at a lower level of detail. Set `progressive: true` on `loadTexture` or `loadGltf`. The load uploads a chain without its largest `holdBackLevels` levels first, and the full chain follows from the same download and swaps in ([Textures](textures.md#options)).

It acts on the file loads alone, through those two calls. A KTX2 file's data counts as a file load. `textures.fromData` brings one level and holds nothing. `fromImageBitmap`, `fromCanvas` and `fromVideo` make one whole image or follow a live source. There the option does nothing.

```ts
const prop = assets.loadTexture('/textures/prop.png', {
  group: 'detail',
  progressive: true,
  holdBackLevels: 2,
});
```

The default holds back one level, so the first map is half the size each way. A page that waits for `engine.resident()` draws the reduced chains. A page that waits for `engine.texturesResident` draws the full ones. A load's `priority`, from -128 to 127, orders its textures among one group's own; the first view's first maps still go first.

<details>
<summary>Technical details: the full chain and engine memory</summary>

The full chain comes from the data that the load already has. A KTX2 or data texture keeps its copy in engine memory, and its first map reads the levels past the held ones. An image file's first map is a resize of the decoded image, made once while the load runs. The full chain uploads the original decode.

A progressive texture downloads its file once.

After the setup, a later group's load waits for the earlier groups. It waits until no earlier group has a load that runs or a full chain that is not up.

So a group's decoded data leaves engine memory before the next group's data arrives. The peak follows the largest group rather than the whole scene. The setup's own loads and hold mode are not gated.

The gate bounds the engine's WebAssembly memory, not the page's or a worker's JavaScript heap. An image's decoded pixels travel to the render worker, so they are not part of that figure.

</details>

<details>
<summary>Technical details: downloads and shared textures</summary>

Until the first frame, a later group's download starts only while no other download runs, and at most two run at once. From the first frame on, each one starts at once. They ask the browser for a low fetch priority.

Over HTTP/1.1, the large files that the setup starts still share the connections with the first frame's shader files. So start those files at the first frame ([A fast start](../guides/start-time.md#draw-the-first-frame-before-the-large-models)).

A texture that the loads of two groups share joins the earlier group. It keeps that group after the earlier load lets it go. When a first view's load needs a file that a later load downloads, that download starts at once, at the first view's priority. The groups are in [residency.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/residency.ts), and the downloads in [downloads.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/downloads.ts).

</details>

### Report the start's progress

`onProgress` reports each stage of the start:

- `core-download`, as the engine core's file downloads, with the bytes that have arrived and the
  length that the server announced;
- `core`, once the engine core is compiled and the GPU paths are tested;
- `calibration`, while a game's first run finds its preset;
- `sketch`, after the sketch's setup, and after a calibration before play;
- `texture-decode` and `texture-upload`, while each residency group's texture loads decode and reach the GPU;
- `pipelines`, from `core` until the scene has settled, while the GPU builds the pipelines that the scene needs;
- `first-frame`, once the GPU has finished the first frame after the setup. It does not wait for a calibration.

The texture stages report as the loads progress, so a decode can come before `sketch`. The setup's `scene.warmUp()` and the first frame build most of the pipelines, so `pipelines` fills the wait after the last upload.

The handler's second argument carries a stage's figures: `done` and `total`, in bytes, for
`core-download`, and in textures for `texture-decode` and `texture-upload`. For `pipelines`, they
are the pipelines that are built out of those that started to build since `core`. For `first-frame`,
both are the pipelines that the GPU built up to and including the first frame, with the unit
`pipelines`. That is the count of `load.firstFramePipelines`. For `calibration`, they are the
milliseconds that have passed out of the most that it takes, and `preset` names the preset that it
tests. The handler gets the figures only while
the stage has them.

The total is 0 when the response announced no length, so a page shows no fraction then.

Both texture stages count against the textures that the group's loads started. For
`texture-decode`, `done` counts the textures that finished decoding or failed. For `texture-upload`,
`done` counts the first maps that the GPU holds, and the failed textures. A total grows only when a
load starts or a model names its images, never as decodes land.

The upload stage can report after `createEngine` resolves, because textures upload over the frames
that follow the setup. A page that shows these stages on a secondary bar draws "Decoding textures 37
of 69" without counting the sketch's loads itself.

A texture stage also gives `perSecond`, `etaSeconds`, `fraction` and `current`. `perSecond` is the
textures that the stage finished each second. It comes from the stage's recent reports.
`etaSeconds` is the time that its known work needs at that rate.

`fraction` is the group's share of done work, from 0 to 1, for a bar. Each texture weighs its texel
bytes, and its full chain counts. A texture that has not decoded, or a load that runs, weighs the
mean of the textures that decoded. The fraction never falls, and it is 1 only once no load of the
group runs and every texture of it holds its full chain. A bar that follows it never fills while
a texture uploads or a model still loads.

The upload stage counts texel bytes too. `texelBytesTotal` is the full-level bytes of the textures
that decoded so far. `texelBytesDone` counts a texture's full-level bytes once its full chain is on
the GPU, or once it was destroyed. While a reduced first map waits for its full chain, it counts the
reduced chain's bytes. The done bytes reach the total once the group has settled.

`current` names the item that the stage waits for: its `address`, its `reason`, the `seconds` that it
has waited, and `stalled`. The address is a file's address, or a label such as `<gltf> image 3` for
an image that a model embeds. A load that names no texture yet gives its own file's address, and an
environment made from pixels gives the call's name, `assets.environmentFromData`. The
reason is one of these:

| Reason | The item waits for |
| --- | --- |
| `turn` | The groups before its own, which must have no load running and hold their full chains. A later group's files download only then. |
| `load` | Its file, which downloads and parses before the load names its textures, or the rest of the load after them. |
| `decode` | Its data, which downloads, decodes or transcodes. |
| `upload` | Its first map's share of the frame upload budget. |
| `first-frame` | The first frame, before the full chain of a reduced first map uploads. |
| `full-chain` | The full chain's share of the frame upload budget. |

`stalled` is true when the stage has made no progress for 30 seconds. A wait for a turn or for the
first frame is by design, so it never stalls. Progress in one stage does not clear the other's stall.

A group reports once a second while any of its work remains: a load that runs, a decode, a first map
or a full chain. The wait then grows, and the stall appears without another count change.

The page warns in the console when no report arrives for 30 seconds while a group has work left.
The warning names the last item and its reason. A development build also says which part of the
start the scene is in: its setup has not started, or it still builds a number of GPU programs, or
neither, and then the thread that loads may be blocked. A group's report of a `fraction` of 1 ends its part of the watch, and a group that finishes after the
start does not warn.

Before `core`, `memory-wait` comes when the browser has refused the engine's memory for 10 seconds. A browser can hold memory that an earlier engine used for a while after it stops, and Safari at times held it for 40 seconds. The engine keeps trying for about 45 seconds in all, then fails with E1109. Show the user that the start takes longer than usual.

A worker's script, or a file that the script imports, can fail to load now and then. The engine starts a second copy of such a worker before it reports the failure. It calls `onWorkerRetry` with the worker's role and the address of its script, and warns in the console. The start waits while that copy loads. On a slow line, a copy can fail because the engine's core takes the bytes, and then the engine starts a further copy. When a copy fails sooner, or stays silent for 90 seconds after the core's last byte, the start rejects with [E1405](../errors/E1405.md), whose message names the worker and its script. Engine files from another origin, such as a CDN, get no second copy ([The engine's files on a CDN](../getting-started/hosting.md#the-engines-files-on-a-cdn)).

An `AbortSignal` in `signal` cancels a start in progress. Then `createEngine` stops the engine's threads and rejects with the signal's reason. It also ends a start that waits for the engine on its canvas to stop. That stop goes on.

### Start errors

`createEngine` rejects with an `EngineError` when the engine cannot start:

| Code | Cause |
| --- | --- |
| [E1407](../errors/E1407.md) | The `hold` option or the `?hold=` switch gives a time that is not a number of seconds from 0 to 600. |
| [E1415](../errors/E1415.md) | The sketch would run on the page's main thread, where another engine still runs its sketch. |
| [E1419](../errors/E1419.md) | The canvas belongs to another engine that has not stopped, or its worker drew for an engine with other thread options. |
| [E1213](../errors/E1213.md) | An option is out of its range: `preset`, `targetFps`, `maxPixelRatio`, `minPixelRatio`, `antialias` or a shadow option. It can also be `depthPrepass`, `momentTransparency`, `gpuOcclusion`, `softwareOcclusion`, `morphTargets`, `cloudSteps`, `textureMemoryMiB`, `geometryMemoryMiB`, `shadowMemoryMiB` or `maxPixels`. It can also be `expectedObjects`, `maxLabels` or `maxLabels3d`. The options table gives each range. `sketchData` that is not plain JSON data, or that takes more than 64 KiB as JSON, also fails with it, and so does a `debug` field of the wrong kind. |
| [E1409](../errors/E1409.md) | The `memory` option asks for a maximum that is not a whole number of MiB from 256 to 4096. |
| [E1303](../errors/E1303.md) | The browser runs WebAssembly without SIMD. |
| [E1306](../errors/E1306.md) | The browser runs the WebKit engine of a Safari before 18: Safari 17 or older, or any browser on iOS or iPadOS 17 or older. |
| [E1301](../errors/E1301.md) | The browser has no usable GPU path, or no path that `gpu` or `?gpu=` asks for. |
| [E1308](../errors/E1308.md) | The build ships only one GPU path's shaders, and this device or `?gpu=` needs the other ([Choosing a tier for testing](../concepts/backends.md#choosing-a-tier-for-testing)). |
| [E1406](../errors/E1406.md) | An engine file did not download: the core's WebAssembly file, or a worker's script, as the message names. |
| [E1418](../errors/E1418.md) | The page's Content-Security-Policy blocks WebAssembly: its `script-src` lacks `'wasm-unsafe-eval'`. |
| [E1422](../errors/E1422.md) | The page's Content-Security-Policy blocks the sketch module or an engine worker ([Content-Security-Policy](../getting-started/hosting.md#content-security-policy)). |
| [E1423](../errors/E1423.md) | An engine file from another origin came without a CORS header ([Files from other sites](../getting-started/hosting.md#files-from-other-sites)). |
| [E1109](../errors/E1109.md) | The browser refused the engine's memory, even after about 45 seconds of tries. |
| [E1402](../errors/E1402.md) | The engine core's file comes from another build than the engine's JavaScript. Every build checks that the threaded core imports shared memory, and development builds also check each function. |
| [E1438](../errors/E1438.md) | A worker's script, or the core that it runs, comes from another engine build than the page. The message names both versions. Install every `@null3d` package at one version, delete `node_modules/.vite` and `node_modules/.cache/null3d-shaders`, and restart. |
| [E1410](../errors/E1410.md) | The sketch module did not load, at the first import or the second: it did not download, or its code threw an error while it loaded. |
| [E1435](../errors/E1435.md) | The `?replay=` switch names a file that is not a recording of this sketch. |
| [E1401](../errors/E1401.md) | The sketch module's default export is not `defineSketch(...)`. |
| [E1214](../errors/E1214.md) | An option of `defineSketch` is out of its range. |
| [E1405](../errors/E1405.md) | An engine thread did not start. |
| [E1404](../errors/E1404.md) | An engine thread, or the drawing on the page, failed during the start. For example, the GPU had no memory for the first frame's textures. A worker that fails before it is ready reports E1405 instead. |
| [E1302](../errors/E1302.md) | The browser took the GPU away during the start, and no new device started. |
| [E1408](../errors/E1408.md) | In hold mode, the sketch or the engine failed before the engine read the held frame back. |

An error that the sketch's setup throws also rejects the start ([Sketch API](sketch.md#the-setup-function)).

## Options

`canvas` and `sketch` are required. `sketch` is the address of the sketch module, usually `new URL('./sketch.ts', import.meta.url)`. The options and their checks are in [engine.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/engine.ts).

The engine reads these switches only in development builds; [Switches for tests](../guides/testing.md#switches-for-tests) says how a production build turns them on.

`sketchData` gives the setup a start state, such as the section that the address names ([Start data](page.md#start-data)).

The canvas takes its size from CSS. The engine sizes the canvas's drawing buffer to that size times the screen's pixel ratio, up to the cap that `maxPixelRatio` or the preset sets.

- A canvas that no CSS sizes shows its drawing buffer at one CSS pixel per buffer pixel, so each new buffer would make it larger. The engine sets the CSS width and height that the canvas shows when the engine starts.
- The drawing buffer is never wider or taller than `engine.capabilities.maxCanvasSize`. That is 8,192 pixels on WebGPU and 4,096 in its compatibility mode. On WebGL2 it is the smallest of the device's texture, renderbuffer and viewport limits. A larger canvas draws at a lower pixel ratio, which `engine.viewport.pixelRatio` in the sketch reports. So does a canvas with more pixels than the preset's [`maxPixels`](../concepts/quality-presets.md#fixed-limits).

| Option | Default | What it does |
| --- | --- | --- |
| `preset` | `'auto'` | The quality preset, which the engine chooses for the device unless the page names one: [Quality presets](../concepts/quality-presets.md). The `?preset=` switch wins over it. |
| `calibrationScreen` | `true` | `false` turns off the engine's own card during the calibration of a first run, for a game that shows its own screen, or for a page's background scene behind a still picture: [The calibration screen](../concepts/quality-presets.md#the-calibration-screen) |
| `storageKey` | The page's address without its query and fragment | The name under which the browser keeps the player's preset and the result of the first run's calibration. A new build can change the sketch's address, and a page that picks its game from its query shares one address. Give a fixed name, such as `'my-game'`, to keep both at every address, and one name for each game of a gallery |
| `targetFps` | 60, or the display's rate where that is lower | The minimum frame rate that the engine defends, which never limits the frame rate. `'display'` defends the display's full rate, such as 120 or 144 for a game. A whole number sets the minimum to that rate: [Quality presets](../concepts/quality-presets.md#the-target-frame-rate). The `?target-fps=` switch wins over it. |
| `maxPixelRatio` | The preset's cap | Caps the screen's pixel ratio that the engine draws at, in place of the preset's cap |
| `minPixelRatio` | 1 where `maxPixelRatio` is below the preset's cap, and no floor otherwise | The fewest device pixels per CSS pixel that the scene draws at, from 0 up. The render scale stops there: [A floor in CSS pixels](../concepts/quality-presets.md#a-floor-in-css-pixels). The `?min-ratio=` switch wins over it. |
| `antialias` | The preset's mode | `'msaa'`, `'fxaa'` or `'none'`, in place of the preset's anti-aliasing mode, which is MSAA on Ultra and FXAA below it. Ask for `'msaa'` where thin lines carry the picture, such as wires, fences or text: [GPU tiers and backends](../concepts/backends.md#color-and-anti-aliasing-on-each-tier). The `?aa=` switch wins over it. |
| `hdr` | The device's path | `false` draws the scene into 8-bit color, where each material's shader applies the output transform, instead of HDR color, which the final pass tone maps. Both paths honor a material's `toneMapped: false`, and the 8-bit path also honors it on a blended surface: [Materials that keep their display color](../concepts/color-management.md#materials-that-keep-their-display-color). The `?hdr=off` switch takes that path too. |
| `hdrDisplay` | `false` | `true` shows light brighter than white on an HDR screen, and `{ brightest }` sets how bright it goes, from 1 to 16 times white: 4 by default. Everything up to white draws as on every other screen. It needs WebGPU, an HDR screen, and a browser whose canvas shows such light. Elsewhere the page draws its usual picture. `engine.capabilities.hdrDisplay` says which. See [Light brighter than white](../concepts/color-management.md#light-brighter-than-white) |
| `shadowTiles`, `shadowTileSize`, `pointLightShadows` | The preset's values | The shadows of spot and point lights, in place of the preset's settings: [Shadows](../concepts/shadows.md#settings). Each is fixed while the engine runs. |
| `cloudSteps` | The preset's value | The steps of each ray of the sky's volumetric cloud tier, in place of the preset's value: 0 draws the flat layer, and a number above 0 the volumetric clouds, at that many steps. A page on Low or Medium, or in compatibility mode, which stops at Medium, reaches the tier with this option or with `quality.set`. The tier's noise and shaders load at its first use: [Quality API](quality.md#settings). |
| `shadowCascades`, `shadowMapSize`, `heroTileSize`, `gpuOcclusion`, `morphTargets`, `softwareOcclusion` | The preset's values | These settings, in place of the preset's values: [Quality API](quality.md#settings). |
| `textureMemoryMiB`, `geometryMemoryMiB`, `shadowMemoryMiB`, `maxPixels` | The preset's limits | Lower limits on the memory of textures, meshes and shadow maps, and on the canvas's pixels. A value above the preset's own counts as the preset's own: [Fixed limits](../concepts/quality-presets.md#fixed-limits). |
| `raiseLimits` | None | Raises the fixed limits that it names, such as `{ textureMemoryMiB: 1536 }`, on every preset whose own limit is lower. The preset then no longer promises its speed, so measure first: [Raising a fixed limit](../concepts/quality-presets.md#raising-a-fixed-limit). |
| `depthPrepass` | `true` on WebGL2 and `false` on WebGPU, on every preset | `true` draws the depth of the opaque objects before they are shaded: [The depth prepass](../concepts/quality-presets.md#the-depth-prepass). The `?prepass=` switch wins over it. |
| `momentTransparency` | `false` on every preset | `true` blends the camera's blended surfaces in a layer that needs no sort, and draws those surfaces twice: [Moment transparency](materials.md#moment-transparency). It stays fixed while the engine runs. The `?moments=` switch wins over it. |
| `keepTextureCopies` | `true` on phones and tablets, `false` on desktops | `true` keeps the engine's copy of each texture's texels after their upload, so a texture draws with its map again after the browser takes the GPU away. It costs about one more copy of each image in memory: [When the GPU goes away](../concepts/backends.md#when-the-gpu-goes-away). With it, the engine also gives its GPU back while the page sits in the browser's back-forward cache. |
| `gpu` | `'auto'` | Forces a GPU path, for tests only. The `?gpu=` switch in the page's address wins over it, and also takes `compat` for WebGPU's compatibility mode. |
| `powerPreference` | `'high-performance'` | Picks the GPU on a device that has two. `'low-power'` saves battery. The engine's start-up tests of the GPU run on the GPU that it picks. |
| `latency` | `'pipelined'` | The latency mode, `'pipelined'` or `'low'`: [Architecture](../concepts/architecture.md#latency-modes). The `?latency=` switch wins over it, and the single-threaded build ignores it. Where no worker can draw, the engine runs pipelined. |
| `transparent` | false | Makes a see-through canvas: [A transparent canvas](#a-transparent-canvas) |
| `largeWorld` | false | Keeps the positions of objects exact at any distance from the origin, for scenes the size of a planet: [Large worlds and precision](../concepts/large-worlds.md#large-world-mode) |
| `sketchThread` | `'worker'` | The thread that runs the sketch. `'main'` runs it on the page's main thread, where it can reach the DOM: [Where the sketch runs](../concepts/architecture.md#where-the-sketch-runs). The `?sketch-thread=` switch wins over it, and the single-threaded build always runs the sketch on the main thread. |
| `memory` | `{ maximumMiB: 1024 }` | The most memory that the engine's threads share: [Memory](#memory) |
| `expectedObjects` | None | The objects that the scene starts with room for, from 1 to 1,048,575, in place of 1,023. A scene that knows its size never grows its tables during play: [Scene limits](scene.md#limits). |
| `maxLabels` | `4096` | The most labels that the sketch tracks at once, from 1 to 65,536: [Labels that follow objects](ui.md). |
| `maxLabels3d` | `256` | The most labels whose `transform` is `'world'` or `'billboard'`, which are planes of the scene, from 0 to 65,536: [Labels as planes of the scene](ui.md#labels-as-planes-of-the-scene). |
| `onProgress` | None | Reports each stage of the start, and a download stage's bytes |
| `sketchData` | None | Start data that the sketch's setup reads as `ctx.data`, before the first frame and in hold mode. It takes plain JSON data, up to 64 KiB as JSON, and another value fails with [E1213](../errors/E1213.md). A recording keeps it: [Start data](page.md#start-data) |
| `onSketchMessage` | None | Receives the sketch's messages from the start of its setup: [Messages](page.md) |
| `onSketchError` | None | Receives each distinct error that the sketch's frame code throws while the engine runs, and the failure of work that the sketch named with `ctx.engine.settleAfter`: [The running engine](#the-running-engine) |
| `debug` | None | The debug view and light-map switches that a development build starts with, before the sketch's setup: `{ view, lightMaps, lightMapDirections, metalEnvironment }`. The `?view=`, `?lightmaps=`, `?lightmap-direction=` and `?metal-env=` switches win over the fields that they set, and a release build ignores the option: [The debug start option](debug.md#the-debug-start-option) |
| `onWorkerRetry` | None | Called once when the engine starts a second copy of a worker whose script did not load: [The start](#the-start) |
| `signal` | None | Cancels the start |
| `hold` | None | Holds the sketch at a time for image tests: [Testing your sketch](../guides/testing.md). The `?hold=` switch wins over it. |
| `input` | true | `false` keeps the engine from listening for input, for a page whose input another library records. The sketch's `ctx.input` then stays at rest, and `requestPointerLock()` fails with [E1426](../errors/E1426.md): [Input off](input.md#input-off) |
| `preload` | None | Features whose shaders load before the first frame, such as `['skinning', 'bloom']`, for a game that must fetch nothing while it plays. Each feature's shaders otherwise download the first time the sketch uses it: [Loading screens](../guides/loading-screens.md). A name that the engine does not know throws [E1421](../errors/E1421.md). |
| `leaveOut` | None | Kinds of lighting that the scene never uses, whose code the material shaders then leave out on every GPU path, so a phone compiles them sooner: `'local_lights'`, `'area_lights'`, `'environment'`, `'probes'`, `'screen_light'`, `'screen_reflections'` and `'shadow_catcher'`. A development build throws [E1449](../errors/E1449.md) when the sketch uses one of them, and, once the scene settles, names the kinds that the scene has not used and the list does not name. An empty list asks for that note alone: [Leave out lighting that the scene never uses](../guides/start-time.md#leave-out-lighting-that-the-scene-never-uses) |
| `still` | true | `false` draws every frame of a view that holds still, which otherwise blends its frames into a sharper picture and then stops drawing until something changes: [Still-camera accumulation](../concepts/post-processing.md#still-camera-accumulation). The `?still-camera=off` switch turns it off too. |
| `stats` | false | `true` shows the stats overlay from the first frame, `{ collapsed: true }` shows it with its card closed, and `{ corner: 'bottom-right' }` puts it over the canvas's bottom-right corner: [Stats overlay and frame figures](stats.md#stats-overlay-and-frame-figures). The `?stats` switch shows it too, and `?stats=off` hides it. A held engine shows no overlay. |

A value outside its range fails the start with [E1213](../errors/E1213.md), except `memory`, which fails with [E1409](../errors/E1409.md).

## A transparent canvas

With `transparent: true`, the page shows through wherever no object draws. The canvas holds premultiplied alpha, the form that browsers composite. The sketch can still set a background with `scene.setBackground`, which makes the canvas opaque again.

![Glass panes over an embedded web page that shows through a see-through canvas.](../images/api/engine/transparent-canvas.webp)

A see-through canvas over a page, with a depth-only plane.

```ts
const engine = await createEngine({
  canvas,
  sketch: new URL('./sketch.ts', import.meta.url),
  transparent: true,
});
```

Use it to put a model over the page's own background, such as a product on a marketing page. [Color management](../concepts/color-management.md#transparent-canvases) covers how the edges of objects blend with the page. The [depth-only holdout demo](https://github.com/null3d-engine/null3d/tree/main/examples/depth-only) shows the pattern. The demos' shared [runner](https://github.com/null3d-engine/null3d/blob/main/examples/lib/run.ts) starts the engine with the option, not the demo's sketch.

## Memory

On a page with worker threads, the engine's threads share one WebAssembly memory, which holds the scene. The memory's maximum is 1024 MiB on every quality preset, the supported maximum.

The `memory` option accepts a whole number of MiB from 256 to 4096. A value above 1024 is a measurement on one device, not a promise that another device gives it. This asks for 1024 MiB, the default:

```ts
const engine = await createEngine({ canvas, sketch, memory: { maximumMiB: 1024 } });
```

The measured devices differ. An 11-inch iPad Pro ran Safari to 2592 MiB and closed the tab at 2624 MiB. A Galaxy S24+ filled the 4096 MiB cap in Chrome and in Brave.

A software renderer can refuse memory earlier. Test any larger maximum on the devices that you ship to.

The browser reserves address space for the whole maximum when the engine starts, and the memory grows into it as the scene needs. Every other engine and WebAssembly module on the page, such as a physics engine, shares the address space that is left. So a larger maximum leaves less room for them. In Safari on an iPad Pro, a page holds the memories of 6 engines at 1024 MiB, and of 3 at 4096 MiB.

Ask for more only when a scene needs it. A scene that needs more memory than the maximum fails with [E1109](../errors/E1109.md). A maximum that is not a whole number of MiB from 256 to 4096 fails the start with [E1409](../errors/E1409.md).

<details>
<summary>Technical details: how much memory a scene takes</summary>

- Each instance row takes about 210 bytes of engine memory, so rows alone fill 1024 MiB at about 5 million. Leave room for the meshes and the rest of the scene, or ask for a larger maximum.
- Each place for an object takes about 267 bytes in the scene's tables.
- While the tables grow, the old and the new tables both take memory for a moment.

</details>

The single-threaded build's memory is not shared. It grows as the scene needs, so the option does not change it. The `?memory=<MiB>` switch in the page's address wins over the option, for tests.

## The material table

The engine holds up to 1,024 materials at once, on both GPU paths and on every device. Unlike `memory`, `textureMemoryMiB` and `maxLabels`, the table has no option: `createEngine` cannot size it. `engine.capabilities.maxMaterials` gives the number, and `engine.measure()` reports the places in use as `materials.used`. A material past the limit fails with [E1501](../errors/E1501.md). [Material limits](materials.md#limits) says what takes a place and when a destroyed material gives its place back.

## What the engine reports

- `engine.capabilities` gives the GPU path that the engine chose and what that path offers: its tier, its features and limits, HDR, depth, the most objects it draws and the most materials it holds. [EngineCapabilities](reference/engine.md#enginecapabilities) lists every field. [GPU tiers and backends](../concepts/backends.md) explains each.
- `engine.mode` gives how the engine runs on this device: its build, its threads, its quality preset and its memory maximum. [EngineMode](reference/engine.md#enginemode) lists every field. `presetCheck` is null while a calibration runs during play, and `engine.presetChecked` resolves when it ends. The job workers start as the work grows ([Architecture](../concepts/architecture.md#when-the-job-workers-start)).
- `engine.quality` gives how the engine draws now: the preset, the anti-aliasing mode, the canvas's pixel ratio, the render scale, and whether the [lowest quality tier](../concepts/quality-presets.md#the-lowest-quality-tier) applies. Each read gives a new snapshot of the newest frame. [EngineQuality](reference/engine.md#enginequality) lists every field.
- `engine.report` holds every result of the start's tests, as plain JSON.
- `deviceKind(readDeviceHints())` gives `'phone'`, `'tablet'` or `'desktop'` before the engine starts, from the same hints that pick the preset. [device-hints.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/device-hints.ts) reads them.

A page or a device test reads `engine.quality` to say why a picture looks as it does:

```ts
const { preset, antialias, pixelRatio, renderScale, lowestTier } = engine.quality;
// Device pixels per CSS pixel that the scene draws at, before the final pass scales it up.
const scenePixelRatio = pixelRatio * renderScale;
console.log(preset, antialias, scenePixelRatio, lowestTier); // 'low', 'fxaa', 0.75, false
```

The mode in `antialias` is the one that draws. It can differ from the option, as on a phone that is asked for MSAA and [would keep its targets in memory](../concepts/backends.md#color-and-anti-aliasing-on-each-tier).

In compatibility mode, the mode can also change during play. The engine measures whether the screen-space bounce light shows before it trades FXAA for MSAA, and it measures again after the lighting, the scene or the view changes as a whole. `antialiasSettled` is false until that measure answers for the scene as it stands. A test that compares frames across a change of lighting waits for it, because edges look different under each mode.

These values are in [engine.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/engine.ts), [capabilities.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/capabilities.ts) and [limits.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/limits.ts).

## The running engine

These calls are in [engine.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/engine.ts), and the stats figures in [frame-stats.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/frame-stats.ts).

### Pause and detach

- `setPaused(true)` stops the sketch's frames, and `setPaused(false)` resumes them. The first step after a pause is 0 seconds.
- `detach()` takes the canvas off the page and pauses the engine, and `attach(container)` puts it back. Use them when a single-page app leaves the view with the canvas and comes back. The engine keeps its threads, its GPU resources and the scene.

### Raise the preset's limits

`raiseLimits(limits)` raises the fixed limits of the quality presets from the next frame on, as the option of the same name does at the start. It replaces all the limits that the page raised before, and `raiseLimits()` takes every raise back. It throws [E1213](../errors/E1213.md) for a name that is no limit, or a value that the limit does not take. A sketch has no such call: [Raising a fixed limit](../concepts/quality-presets.md#raising-a-fixed-limit).

### Failures and sketch errors

- `onFailure(handler)` receives a failure after the start. A failure that ends the frames reaches these handlers before the `onStop` handlers. The first handler that attaches after a failure that no handler heard still receives it, and the engine also logs the failure to the console. The handler is the only place where these failures show: no promise rejects for them. [Failures after the start](#failures-after-the-start) lists each code and what happens next.
- A page may start again once after E1404, whose cause can pass. E1438 and E1424 are deterministic: a retry meets them again until the caches are purged and the page reloads. After `destroy()` the canvas is reusable, so a retry starts a new engine on the same canvas.
- `onStop(handler)` calls the handler once, when the engine stops drawing for good. That happens as `destroy()` begins, or at a failure after which it draws no new frames. At such a failure, the `onFailure` handlers hear it first.
- A handler added after that runs at once. A handler that throws reaches the console, and the other handlers and the stop go on. Use it to end the page's own work for the engine, such as a frame loop that sends the sketch messages. It returns a function that removes the handler.
- `onGpuChange(handler)` calls the handler with `'lost'` when the GPU went away, and with `'ready'` once the GPU has finished the first frame after it. `'ready'` never comes when the GPU is gone for good, which `onFailure` and `onStop` report. A handler that is added while the GPU is away hears `'lost'` soon after the call. A handler that throws reaches the console, and the engine goes on. It returns a function that removes the handler. [When the GPU goes away](../guides/loading-screens.md#when-the-gpu-goes-away) shows what to do at each.
- `onSketchError(handler)` receives each distinct error that the sketch's frame code threw, or a core call in a frame, and the engine keeps drawing. A frame's failure arrives again when it comes back after 30 frames in a row drew, such as E1109 after the scene freed memory. It also receives the failure of work that the sketch named with [`ctx.engine.settleAfter`](sketch.md#the-engine-field). The `measure()` call counts each frame whose update failed in `updateErrors`, and leaves it out of `updatedFps`.
- Without a handler, the error reaches the console, and the `onSketchError` option adds a handler from the start. A handler that throws reaches the console, and the other handlers and the engine go on.
- `simulateGpuLoss()` acts out a loss of the GPU, so you can test how the page handles one. The engine starts a new GPU device and draws the whole scene again, and the `onGpuChange` handlers hear both steps.

### Failures after the start

| Code | What happens next |
| --- | --- |
| [E1302](../errors/E1302.md) | The browser took the GPU away, and no new device started, or the GPU was lost again and again. The engine stops drawing new frames. `error.gpu` says why, and `'too-heavy'` there means that this device cannot draw the scene: [When the scene is too heavy](../guides/loading-screens.md#when-the-scene-is-too-heavy-for-the-device). Otherwise destroy the engine, and start again when the player asks for it. |
| [E1404](../errors/E1404.md) | An engine thread, or the drawing on the page, failed. The engine stops drawing new frames: destroy it and start again. |
| [E1424](../errors/E1424.md) | A file of a custom shader's builds that a pipeline needs did not download. The engine stops drawing new frames: destroy it and start again. |
| [E1438](../errors/E1438.md) | A job worker's script, or the core that it runs, comes from another engine build than the page. The engine stops drawing new frames: the page cannot run on with two builds. Install every `@null3d` package at one version, delete both caches, and reload. |
| [E1405](../errors/E1405.md) | A job worker did not start. The engine draws on without that worker's share of the work. |
| [E1304](../errors/E1304.md) | The GPU ran out of memory. The engine draws on without the objects that failed. |
| [E1305](../errors/E1305.md) | The GPU rejected the engine's work. The engine draws on without the objects that failed. |
| [E1307](../errors/E1307.md) | The GPU's driver refused a pipeline of the scene's objects or particles twice. The engine draws on without those that failed. |

### Measure and capture

- `measure(seconds)` measures the running engine: CPU time per frame by thread, GPU time, frame intervals, uploads, draw calls, memory, the material table's places and load time. [Performance guide](../guides/performance.md) explains the numbers, and [Texture memory](stats.md#texture-memory) the texture figures. It measures whatever build the page runs. In a development build, the development checks add to the CPU times, so time a production build ([Measure fairly](../guides/performance.md#measure-fairly)).
- `stats(true)` shows the stats overlay over the canvas, and `stats(false)` hides it: [Stats overlay and frame figures](stats.md#stats-overlay-and-frame-figures). Options in place of `true` set whether the card starts closed and the canvas's corner that the overlay sits in, on a shown overlay too. The sketch's `debug.stats` shows and hides the same overlay, and the last call from either side wins.
- `capture()` resolves with a PNG image of the next frame that the engine draws: [Screenshots](#screenshots).
- `captureFrame()` returns the pixels of the next frame that the engine draws, as RGBA8 rows, top row first. Tests use it: [Testing your sketch](../guides/testing.md).

<details>
<summary>Technical details: how captureFrame reads a frame</summary>

The thread that draws waits for its frame loop to take a new frame, then draws that frame again offscreen and reads it back. So captures back to back give newer frames, even on a slow GPU whose readback holds that thread up. In hold mode it returns the held frame and draws nothing. On a transparent canvas the pixels keep their premultiplied alpha. When the browser takes the GPU away, `captureFrame()` and `capture()` wait for the new device and give the next frame that it draws, or reject with [E1302](../errors/E1302.md) when none starts.

</details>

- `saveRecording()` resolves with the recording of the session so far, or `undefined` when the page records none. A page records with the `?record` switch, and `?replay=<file>` plays a saved recording: [Record a session that went wrong](../guides/testing.md#record-a-session-that-went-wrong).
- `inspect(call, args)` runs an inspection call against the live scene, for the in-page inspector and the MCP server. The method exists only in a development build, which carries the channel, and a production build leaves it out. Code that uses it checks for it first: `await engine.inspect?.('objects')`. [Debugging](../guides/debugging.md#the-in-page-inspector) shows the calls.

<details>
<summary>Technical details: the inspection calls</summary>

`inspect` takes `objects`, `object`, `setObject`, `setMaterial`, `stats`, `errors`, `graph`, `setQuality`, `highlight` and `info`. The call runs between frames, in the thread that runs the sketch, and returns a JSON-safe value. The page answers `capture` itself, with `{ png, bytes }`: the PNG image of the next frame as base64 text, and its size in bytes.

</details>

### Messages, labels, video and pointer lock

- `postToSketch` and `onSketchMessage` send and receive [messages](page.md).
- `labels.bind(id, element)` moves an HTML element over the label that the sketch tracks under `id`: [Labels that follow objects](ui.md).
- `registerVideo(video, { name, maxSize, frameRate })` shows a video element on the page as a texture in the sketch, which makes it with `textures.fromVideo(name)`: [Video textures](../guides/video-textures.md). The page sends one image per frame that the video presents, scaled to `maxSize`, 512 texels by default. The call returns a function that stops the frames.
- `requestPointerLock()` locks the pointer to the canvas, for [first-person controls](controls.md#pointer-lock) and games that turn with the mouse, as [pointer-lock.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/pointer-lock.ts) holds it. Call it in a click or key handler: browsers lock the pointer only right after the user acts. It resolves once the lock begins. It fails with [E1425](../errors/E1425.md) when the browser refuses the lock: on a phone, in a frame without `allow-pointer-lock`, or just after the user pressed Esc. `{ unadjustedMovement: true }` asks for raw mouse movement; a browser that cannot give it refuses the lock with the same error.
- While the lock holds, the sketch's `input.pointer.locked` is true. The user ends the lock with Esc, and the page with `document.exitPointerLock()`. Destroying the engine ends a lock that it took or that its input read.

<details>
<summary>Technical details: pointer lock in edge cases</summary>

On an engine started with `input: false`, the code that records the page's input locks the canvas itself. Destroying the engine then leaves that lock.

</details>

### Destroy

- `destroy()` stops the engine and its threads, and the engine cannot start again. The sketch's `onDestroy` runs first, and every later call from the sketch's code fails with [E1420](../errors/E1420.md). Wait for its promise before you start another engine on the same page. The canvas and its memory pass to a new engine in [ownership.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/ownership.ts) and [memory-pool.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/memory-pool.ts).

### Destroy and start again

A new engine can start on the canvas of an engine that you destroyed. Its start waits until the old engine has stopped, so it can begin before `destroy()` resolves. React's StrictMode needs this, because it starts an effect twice on one `<canvas>`. A canvas that a worker drew on stays with that worker. The stop waits for that worker to free its GPU objects. On WebGL2 it waits for the GPU to finish the frames that it was given, so on a slow GPU `destroy()` can take seconds. It waits 30 s at most. A worker that has not answered by then, as on a GPU that hangs, ends. `destroy()` then resolves and logs a warning. A start on that canvas fails with [E1419](../errors/E1419.md), which names the 30 s, and so does a start that waited for the stop. Put a new canvas element in its place. A new engine that asks for low latency on such a canvas runs pipelined, and `engine.mode.latency` says so. One whose sketch would draw where the canvas cannot go fails with [E1419](../errors/E1419.md). Use a new canvas element to change the thread options. That worker ends when the canvas leaves the page or the page goes away.

It also ends when the browser refuses memory for a new engine while no engine runs on the canvas. A new engine on its canvas then fails with [E1419](../errors/E1419.md), as on a canvas whose engine still runs.

The page keeps the memory that a stopped engine's threads shared for about 30 seconds, and the next engine with the same maximum takes it. Call `destroy({ release: true })` when the page will not start the engine again soon: the browser can then free the memory at once. An engine whose threads did not all stop cleanly leaves no memory to reuse. The single-threaded build's memory is not shared, and the page keeps its core for the next engine.

In Safari, a stopped engine's canvas that stays in the page keeps the engine's memory, 1 GiB by default, until that worker ends. A new engine that needs the room gets it, but other code does not: a page that also loads a large WebAssembly module can run out of room. So remove the canvas from the page once you are done with it.

<details>
<summary>Technical details: memory and the GPU when a page goes away</summary>

React's StrictMode, route changes and hot reloads destroy and create the engine again. Such a page then asks the browser for no new memory, because the stopped engine's memory is reused. Safari can refuse a new memory for some seconds after a page drops one. The page keeps at most 2 memories, and their RAM stays in use until a new engine takes one, the 30 seconds end, or the page goes away.

A page that goes away without `destroy()`, such as a page in a frame that your app removes, still gives back the engine's memory. When the page hides, the engine wakes its job workers and ends their loops. Safari never frees the memory of a worker that it stops while the worker waits for work.

Without this, an iPad would run out of room after a few such pages. A page that the browser brings back from its back-forward cache runs on, with the job workers' share of the work on the sketch thread.

Where the engine keeps texture copies, as phones and tablets do by default, it gives its GPU back while the browser keeps the page in its back-forward cache. The thread that draws destroys its textures, its buffers and its device. When the page shows again, it starts a new device, as after a GPU loss, and builds every pipeline again before the scene shows. The cached page then leaves its GPU memory to the next page.

</details>

Each `on...` call returns a function that removes its handler.

## Change the scene without a cold start

`engine.swapScene(options)` replaces the scene of a running engine. It keeps the engine's workers,
its WebAssembly core, its GPU device, its texture decoder and its canvas, so the new scene skips the
core download and compile, the worker start, the device request and every pipeline that its shaders
share with the old scene. Use it to switch between venues, models or sketch modules in one page.
[Loading screens](../guides/loading-screens.md#change-the-scene-without-a-cold-start) shows a loader
for it. Its stages are in [runner.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/runner.ts) and [engine.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/engine.ts).

```ts
await engine.swapScene({
  sketch: new URL('./venue.ts', import.meta.url),
  sketchData: { venue: 'atrium' },
  onProgress: (stage, progress) => {
    if (stage === 'texture-decode' && progress) show('Decoding textures', progress.done, progress.total);
  },
});
// The new scene's first frame is on the canvas.
```

The call frees the old scene, then runs the new sketch's setup over the same engine. The old sketch's
`onDestroy` runs first, while its scene still exists. `sketchData` becomes the new setup's `ctx.data`,
the new sketch's `time` starts at 0, and its `engine.firstFrame` resolves at the new scene's first
frame. The call resolves once that frame has drawn with every pipeline that it needs.

A setup's materials, meshes, textures and loaded resources belong to that setup. The swap frees
every one that an earlier setup made, even when the same sketch module runs again, so the new setup
makes its own. A setup that reuses a material from an earlier setup gets
[E1101](../errors/E1101.md), whose message names the swap. Keep options and texture descriptions in
a page cache, and build new objects from them in each setup.

The swap destroys the old scene's objects before its materials. So the old materials' places in
the material table are free before the new setup runs ([Material limits](materials.md#limits)).

<details>
<summary>Technical details: what a swap frees and what it keeps</summary>

The engine frees the old objects, instance batches, geometry, materials, textures, render passes,
lights and models. Its own render targets and its shadow atlas stay, because the next scene reuses
them; the old scene's lights give up their shadow casters and tiles as they are destroyed.

</details>

`onProgress` reports `prepare` while the new sketch module loads before anything is freed, then
`dispose`, `setup` and `first-frame`, and the `texture-decode` and `texture-upload` counts of the new
setup. A handler that throws reaches the console, and the swap goes on.

The old scene stays in two cases:

- The new sketch's module does not load, or `signal` aborts before the swap frees the old scene. The
  call rejects, and the old scene keeps drawing.
- The new setup throws. The call rejects with the setup's engine error. Any other error arrives as
  [E1405](../errors/E1405.md), whose message holds it, and the engine draws an empty scene: the
  half-built scene is freed, never shown. The engine still runs, so a later swap can succeed.

The call runs swaps one at a time; a second call waits for the first. It fails with
[E1427](../errors/E1427.md) while the engine is paused, while the calibration measures the scene, in
hold mode, a replay or a recording, or when a swap already runs.

A few things a swap cannot reuse or unload, so know when to restart instead:

- The old sketch's JavaScript module stays loaded, and its module-level timers and listeners end only
  if its `onDestroy` ends them. A sketch that registers event handlers, timers or
  `assets.onProgress` handlers should remove them in `onDestroy`.
- A custom shader's compiled module stays on the thread that draws. A page that swaps through many
  sketches with distinct custom shaders pays a little memory for each. The pipelines of a sketch's
  custom materials are freed when those materials go.
- The engine's options stay as they were: the quality preset, the canvas, the antialias mode, the
  memory maximum, the thread mode and the input mode. A scene that needs another value of one of
  them destroys the engine and starts a new one.
- The engine cannot unload a sketch's code or an add-on's code. A page that must free them restarts
  the engine.

A swap skips the fixed start, not the new scene's own build, downloads and decodes, which cost the
same in a swap and in a cold start. Measure your scene with `engine.measure` before and after a
swap, or time `swapScene` beside a `destroy()` and a new `createEngine` on the same page.

## Screenshots

`engine.capture()` resolves with an image of the next frame that the engine draws, as a PNG `Blob`. The page cannot read a frame from the canvas itself: a worker usually draws on it, and the browser clears it after each frame. The capture calls are in [engine.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/engine.ts) and [frame-image.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/frame-image.ts).

```ts
shotButton.onclick = async () => {
  const blob = await engine.capture();
  const link = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(blob),
    download: 'shot.png',
  });
  link.click();
};
```

The thread that draws reads the frame back from the GPU and encodes the image. When a worker draws, the page's thread does no work for it. The image has the size that the engine draws at, in pixels. It is opaque, as the canvas is, unless the engine draws on a [transparent canvas](#a-transparent-canvas): then the image keeps the frame's alpha.

- While the engine is paused, the image shows the frame on the canvas.
- In hold mode, the image shows the held frame. The page keeps that frame's pixels, so the GPU draws nothing more for the image.
- A page in a hidden tab draws no frames, so its image comes when the tab shows again.
- When no new frame comes within a second or two, such as after an error stopped the sketch, the image shows the frame drawn last.
- After `destroy()`, `capture()` fails with [E1414](../errors/E1414.md). So does a capture whose frame the engine could not read back or encode. On WebGPU, the message names the cause when the GPU gives one: a lost device with its reason, or too little GPU memory.
- A capture also fails when the thread that draws gives no answer within the engine's wait. That wait is twice the time that a frame's pipelines may take, and the message names it and the time. The wait counts only the time that the page shows. A page in a hidden tab draws no frames, so it keeps its whole wait until the tab shows again.
- When the GPU was lost while the engine is paused, a capture waits for the engine to resume. It fails when the engine stays paused for longer than a frame's pipelines may take.

## Add-on versions

An add-on package ships in step with the engine and pins the version that it was built for. It reads the engine's `VERSION` as it loads, and a page that mixes two versions stops with [E1432](../errors/E1432.md) before it draws. The message names the add-on, its version and the engine version. The check is in [version.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/version.ts).

```sh
bunx @null3d/cli upgrade   # every null3D package takes one version
```

[The `null3d` command](../cli/null3d.md#upgrade) says what the command reads and writes.

An add-on of your own makes the same check as it loads, so that a page which runs another engine version stops the same way:

```ts
import { checkAddonVersion } from '@null3d/engine/version';

checkAddonVersion('my-addon', '0.2.0'); // the engine version this build was made for
```

The `@null3d/engine/version` entry holds the version checks and no page code or shader modules. An add-on that only returns data, such as `@null3d/geometry`, therefore loads in plain Node and Bun as well as in a page. The main entry exports the same calls.

### Add-ons from other developers

An add-on that ships on its own schedule declares the range of plugin interface versions that it works with, instead of one engine version. The plugin interface is the set of public calls and hooks that an add-on builds against. Its version is a whole number, `PLUGIN_INTERFACE_VERSION`, which changes only when a stable hook changes. It does not change with every engine release.

```ts
import { checkPluginInterface } from '@null3d/engine/version';

checkPluginInterface('my-addon', { min: 1, max: 2 }); // the interface versions this build works with
```

A page whose engine has an interface version outside that range stops with [E1433](../errors/E1433.md) before it draws. The message names the add-on, the range it declares and the engine's interface version. Install the add-on release that matches the engine's interface, or run the engine version that the add-on declares. A single-version range, such as `{ min: 1, max: 1 }`, pins one interface exactly.

An add-on that claims a namespace gives the range in [`declareAddonNamespace()`](features.md#namespaces) instead, as `pluginInterface: { min, max }`, and the claim runs the same check. Use the direct call for an add-on that claims no namespace.

The engine's own add-ons need no range. They ship in step with the engine and use `checkAddonVersion`, above.

## Related pages

- [Your first scene](../getting-started/first-scene.md): a page and a sketch that run together.
- [Sketch API: defineSketch and the context](sketch.md): the sketch's side of the engine.
- [Hosting and cross-origin isolation](../getting-started/hosting.md): the headers that let the engine run threaded.
- [3D scenes on content pages](../guides/content-pages.md): fallbacks, stills until the scene has settled, and pausing on product pages.
- [Color management](../concepts/color-management.md): HDR color, tone mapping and transparent canvases.
- [Large worlds](https://github.com/null3d-engine/null3d/tree/main/examples/large-world): a drive along a road on the Earth's surface, with the option on. The demos' [shared runner](https://github.com/null3d-engine/null3d/blob/main/examples/lib/run.ts) passes the option.
- [Input from the page](https://github.com/null3d-engine/null3d/tree/main/examples/replay): the engine starts with input off, and the demo's page takes the keys and the pointer lock.

## API reference

[The API reference](reference/engine.md) lists every export of this page with its type and description. The engine's doc comments make it.
