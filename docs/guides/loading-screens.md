---
id: guides/loading-screens
title: Loading screens and warm-up
summary: "The progress loader and its phases; determinate and indeterminate bars; sub-bars for work that runs at the same time; the download list; preload; onProgress; loads one after another; failure, retry and reset; accessibility; tests; scene.warmUp; shader files that load up front; later texture groups; a reduced first map; the preset check during play, before it or once at a game's first run; upload budgets; frames that upload without drawing; switching presets behind a loading screen."
---

# Loading screens and warm-up

A progress loader covers the canvas while the engine starts and the sketch loads its files. It names the step that the viewer waits for and shows a value only when the step has a measured total. It hides once the first frame is drawn and every texture is on the GPU.

<details>
<summary>Technical details: Loading screens and warm-up at a glance</summary>

```mermaid
flowchart LR
    start["createEngine starts<br/>the core and the sketch"] --> preload["The sketch's listed files download<br/>while the engine starts"]
    preload --> setup["The setup reports progress and<br/>builds its scene from the files"]
    setup --> warm["await scene.warmUp():<br/>the GPU builds its pipelines"]
    warm --> load["Frames that upload without drawing<br/>run until the maps are on the GPU"]
    load --> first["createEngine, engine.firstFrame and<br/>engine.texturesResident resolve: remove the loading screen"]
    first --> uploads["When a pass, probe or pick keeps the frames drawing:<br/>textures upload over the first frames"]
    first --> check["The preset check in the first frames of play:<br/>a lighter preset if the GPU is slow,<br/>skipped on a repeat visit"]
```

</details>

Then comes warm-up: the GPU builds a pipeline for each kind of object in the scene. When the engine chose the quality preset itself, it then checks that the GPU draws the scene fast enough at that preset. By default it checks in the first moments of play, so the loading screen does not wait for it.

## The progress loader

Every scene ships with a progress loader. The page starts with the loader over the canvas, and the loader stays until `engine.firstFrame` and `engine.texturesResident` resolve. A product or marketing page is the exception. Its text and stills of the scene show from the first paint, with no loader ([3D scenes on content pages](content-pages.md#show-stills-until-the-scene-has-built)).

The loader reports these phases, in this order:

| Phase | Signal | Measure |
| --- | --- | --- |
| Start the engine | `onProgress` reports `core-download`, `memory-wait` and `core` | `core-download` has a total while the server announces a length |
| Download the assets | `assets.onProgress` gives the bytes loaded and the bytes expected | Has a total while the server announces a length |
| Decode the assets | `onProgress` reports `texture-decode` with counts, and the sketch may post a phase of its own | `done` counts the textures that finished decoding or failed. `total` counts the textures that the group's loads started, and it grows only as a load starts or a model names its images. It covers the loads of files; a texture made from data is not a load |
| Upload the textures | `onProgress` reports `texture-upload` with counts, texel bytes and `fraction` | The first maps the GPU holds, out of the textures that started. `fraction` is the group's share of done work, weighted by texel bytes, full chains included. It never falls |
| Build the scene | The sketch posts a phase before it creates the objects | Indeterminate, or a count of steps that the sketch knows |
| Prepare the GPU | The sketch posts a phase before `await scene.warmUp()`, and `onProgress` reports `pipelines` | The pipelines that are built, out of those that started to build |
| Ready | The sketch posts its last message | The loader still waits for `engine.firstFrame` and `engine.texturesResident`, or `engine.resident()` for a scene with a later texture group |

A determinate phase has a total, so its bar fills by the share done. An indeterminate phase has no total, so its bar moves and the phase name carries the meaning. Never make a number from a timer or from the phase's place in the start.

The download phase covers every file that the loading calls fetch, whatever its type: images, models, environments, JSON, binary files, and each part of a split asset such as a baked light map. A parse or a build that has no count of its own is an indeterminate stage, which the sketch posts before it starts and which names the work.

The loader hides once `engine.firstFrame` and `engine.texturesResident` resolve, not at the last message. The last message says that the scene is built. The promises say that the GPU has finished the first frame and that every map is in place. A loader that hides at the message shows a blank canvas; [the first frame](#the-first-frame) gives the promises' failures.

A scene that loads a [later group of textures](#textures-that-the-first-view-does-not-need) hides the loader at `engine.resident()` instead, because `engine.texturesResident` also waits for that group.

`onProgress` also reports `sketch` after the setup. From `core` until the scene settles, it reports `pipelines` as the GPU builds them: the built ones out of those that started. The count also moves between the setup's end and the first frame, with no `scene.warmUp()`, so a loader can show that wait. It reports `first-frame` when the GPU finishes the first frame, with the number of pipelines that the frame needed. The page uses the promises to hide the loader, so a handler for those stages is optional.

The `texture-decode` and `texture-upload` stages count textures ([texture-progress.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/texture-progress.ts)). A page can then show a finer bar, such as "Decoding textures 37 of 69", without counting the sketch's loads itself.

The upload stage can report after `engine.firstFrame`, because textures upload over the frames that follow. With upload-only frames it can finish before that promise. Those frames draw nothing. `?load-frames=off`, or a frame that must draw, makes the uploads follow again.

A texture stage also gives a rate, an estimate, its texel bytes and the texture that it waits for. `perSecond` is the textures that the stage finished each second. It comes from the stage's recent reports. `etaSeconds` is the time that its known work needs at that rate.

The upload stage counts texel bytes too. `texelBytesTotal` is the full-level bytes of the textures that decoded so far. `texelBytesDone` counts a texture's full-level bytes once its full chain is on the GPU. While the full chain waits, it counts the reduced first map's chain.

`fraction` gives the group's share of done work from 0 to 1. A texture that has not decoded, or a load that runs, weighs the mean of the decoded textures. The fraction never falls, and it is 1 only once the group has settled.

`current` names the item that the stage waits for, with its `address`, its `reason` and the `seconds` that it has waited. The reason says what the item waits for:

| Reason | The item waits for |
| --- | --- |
| `turn` | An earlier group's full chains, before its load starts |
| `load` | Its file to download and parse |
| `decode` | Its data to decode |
| `upload` | The upload of its first map |
| `first-frame` | The first frame, before its full chain uploads |
| `full-chain` | The upload of its full chain |
 `stalled` is true when that stage has made no progress for 30 seconds. A wait for a turn or for the first frame never stalls.

Show the item's address and a note that the load takes longer than usual, rather than a bar that never moves. A group reports once a second while any of its work remains, its loads and full chains included. These figures therefore arrive without another count change. When no report arrives for 30 seconds while a group has work left, the page warns in the console and names the last item. In a development build the warning also says why: the scene's setup has not started, the scene still builds GPU programs, or the thread that loads may be blocked. On the first load after a shader change, the setup waits while the dev server [compiles the shaders](../getting-started/install.md#shader-compiles-and-the-cache).

An image that a glTF file holds inside itself, when it is not KTX2, decodes in the glTF worker while the file is read, so its decode count arrives when the parse ends. Embedded KTX2 data, images that a model names by address, and KTX2 files count one by one as each finishes. An embedded image names `<gltf> image 3` for its image 3, which tells it from a file. A stage's `current.address` uses that label, or a file's address.

Two trade-offs apply. A file whose server announces no length needs a manifest or a size request for a total, which is one extra round trip. A minimum visible time, such as 400 ms, holds the loader for a short moment after a fast start.

### Post the phases from the sketch

The `downloads` option starts the first view's files as the sketch module loads. The setup counts their bytes, waits for them, then decodes and builds. It posts each phase through `ctx.page.post`, which the page receives with `onSketchMessage`.

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';

const LEVEL = '/scene/level.json';
const GROUND = '/textures/ground.ktx2';

export default defineSketch(
  async ({ assets, page, scene }) => {
    page.post('loading', { text: 'Downloading the scene files' });
    await assets.preload([LEVEL, GROUND]); // the files listed below

    page.post('loading', { text: 'Building the scene' });
    // Create the scene's objects from the level and its textures here.

    page.post('loading', { text: 'Preparing the GPU' });
    await scene.warmUp();

    page.post('loading', { text: 'Ready' });
  },
  { downloads: [LEVEL, GROUND] },
);
```

List the files in the order that the setup needs them, and name only the files that the first frame waits for ([downloads.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/downloads.ts)). Two listed files download at a time, so the engine's own files, such as the first frame's shaders, still find free connections. When the setup loads a listed file that has not started, that file goes first; it starts at once, unless four listed files already download. [The download list](../api/sketch.md#the-download-list) gives the rules.

Start the files that the first frame does not need when the sketch's `engine.firstFrame` resolves. They then leave the network to the first frame's files ([The engine field](../api/sketch.md#the-engine-field)). For a later stage that loads during play, `assets.preload` downloads its files together when the call runs.

A byte bar reads the progress callback beside the download:

```ts
assets.onProgress((loaded, total) =>
  page.post('loading', {
    text: 'Downloading the scene files',
    value: total > 0 ? loaded / Math.max(total, loaded) : undefined,
  }),
);
```

The handler gets the bytes downloaded so far and the bytes expected so far. The total is the length of each response that announced one, so it grows as the scene starts more files. A file that fails counts as done, so the bar still reaches its end. The failed load rejects with an error that says what went wrong ([Assets](../api/assets.md) covers the loading calls and their errors).

A development build warns once when a load started its download only after another load's file had arrived ([serial-loads.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/serial-loads.ts)). The warning names both files. Start both loads before you await either, or name both in `downloads`. When the second address comes from the first file's contents, pass `serialLoadWarning: false` to turn the warning off ([Loads one after another](../api/sketch.md#loads-one-after-another)).

A start can also wait for memory. When the browser has refused the engine's memory for 10 seconds, `onProgress` reports `memory-wait`. The engine then tries for about 35 seconds more, so tell the user that the start takes longer than usual.

### Keep a stage for the wait after the setup

On a phone's first visit, the longest wait can come after the setup's last message, while the GPU builds the first frame's pipelines. A loader that says "ready" there looks broken. Measured on first visits, from the setup's end to the first frame:

| Device | GPU path | Engine | Wait |
| --- | --- | --- | --- |
| iPhone 17 Pro Max, a production site | WebGPU | 0.3.5 | 12 s |
| iPhone 13, the same site | WebGL2 | 0.3.5 | 23 to 24 s |
| iPhone 13, a test scene with 10 custom materials | WebGL2 | 0.3.5 | 20 to 21 s |
| iPhone 13, the same test scene | WebGL2 | after 0.3.5 | 8 to 9 s |

So give the bar one stage more than the setup has, and never fill it before `engine.firstFrame`. When the setup's last message arrives, name that stage, such as "Preparing the graphics". Then move it from the `pipelines` reports, whose `done` and `total` count the pipelines:

```ts
// page.ts, in the options of createEngine
onProgress: (stage, progress) => {
  if (stage === 'pipelines' && setupDone && progress)
    show('Preparing the graphics', progress.total ? progress.done / progress.total : undefined);
},
```

`setupDone` is a flag of the page, which it sets at the setup's last message. The total can grow while the count runs, so do not let the bar move back.

### Draw the bar on the page

The page passes `onSketchMessage` to `createEngine`, so it hears the messages that the sketch sends during its setup. It sets `aria-valuenow` only on a determinate phase. On an indeterminate phase, it removes the attribute, and the bar shows its moving form.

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
import { createEngine } from '@null3d/engine';

const el = (id: string) => document.getElementById(id)!;
const [loading, label, bar, fill] = ['loading', 'loading-label', 'loading-bar', 'loading-fill'].map(el);

const show = (text: string, value?: number) => {
  label.textContent = text;
  bar.setAttribute('aria-valuetext', text);
  bar.toggleAttribute('aria-valuenow', value !== undefined);
  if (value !== undefined) bar.setAttribute('aria-valuenow', String(Math.round(value * 100)));
  fill.classList.toggle('moving', value === undefined);
  fill.style.width = `${(value ?? 1) * 100}%`;
};

const engine = await createEngine({
  canvas: document.querySelector('canvas')!,
  sketch: new URL('./sketch.ts', import.meta.url),
  onProgress: (stage, progress) =>
    stage === 'core-download' &&
    show('Downloading the engine', progress?.total ? progress.done / progress.total : undefined),
  onSketchMessage: (_name, data) => show((data as any).text ?? '', (data as any).value),
});
await Promise.all([engine.firstFrame, engine.texturesResident]);
loading.hidden = true;
```

Give the fill a CSS transition on its width, so a determinate value does not jump. Give the moving class a stripe animation. Under `prefers-reduced-motion`, stop the stripe and change phases at once.

The handler that `engine.onSketchMessage` adds after `createEngine` resolves hears the setup's messages late, once the setup ends. That is too late for a progress bar. Pass `onSketchMessage` to `createEngine` instead.

### Sub-bars for work that runs beside the main bar

A single bar cannot show work that runs at the same time. The engine downloads its core while the sketch downloads scene files, and the setup may build objects while files still arrive. The demos draw a main bar for the whole start, with one sub-bar for each stream that runs beside it ([progress.ts](https://github.com/null3d-engine/null3d/blob/main/examples/lib/progress.ts), [run.ts](https://github.com/null3d-engine/null3d/blob/main/examples/lib/run.ts)). The streams group the phases above: the engine's start, the scene's files and the scene's build.

The main bar moves through fixed shares of the start. A counted stream fills its share, and an uncounted stream eases toward its share over time. The ease is a summary, not a measurement: the sub-bar for an uncounted phase stays indeterminate.

The main bar never reaches 100% before the first frame. Hold it just below full, then fill it when `engine.firstFrame` and `engine.texturesResident` resolve.

A later group's textures reach the GPU after the loader has gone. The demos count them in a small bar under the demo's title. The bar reads the `fraction` of the texture reports whose `group` is not `'first-view'`. The fraction never falls, so the bar never moves back, and it hides once the later groups' textures are all on the GPU.

Each stream holds one sub-bar at a time. A new phase in a stream replaces the old one, so a finished bar never stays on the card. A phase carries a key, the text, an optional detail line such as the bytes, and an optional value. A new key starts a new measure.

The sketch marks which stream a message belongs to. The demos use a `kind` field of the app's own message: `'files'` for the scene's downloads and `'build'` for the scene's counted build work. A message without a kind names an uncounted scene phase. The page sends each engine stage to the engine stream, and each sketch message to its stream.

```ts
// sketch.ts
page.post('loading', {
  kind: 'files',
  text: 'Downloading the scene files',
  detail: `${loaded} of ${total} bytes`,
  value: total > 0 ? loaded / Math.max(total, loaded) : undefined,
});
page.post('loading', {
  kind: 'build',
  text: 'Building the scene',
  detail: `${built} of ${steps}`,
  value: built / steps,
});
page.post('loading', { text: 'Preparing the GPU' }); // an uncounted scene phase
```

The page keeps one phase for each stream, and the main bar learns the counted share from the same messages:

```ts
// page.ts, in the message handler
type Stream = 'engine' | 'files' | 'scene';
const phases = new Map<Stream, { text: string; detail?: string; value?: number }>();
const showPhase = (stream: Stream, phase: { text: string; detail?: string; value?: number }) => {
  // A new phase replaces the old one, and a finished count leaves no bar.
  if (phase.value === undefined || phase.value < 1) phases.set(stream, phase);
  else phases.delete(stream);
  paint(); // redraw the main bar and the streams
};
const stream: Stream = message.kind === 'files' ? 'files' : 'scene';
showPhase(stream, message);
```

The `kind` field is the app's contract, not part of the engine API.

A stream without a total keeps its sub-bar moving. A stream with a total shows its percentage, rounded to whole percent, and the figure never falls within a phase. A scene's total can grow as it starts more files, so a fraction taken from the bytes so far can fall. Hold the last percentage instead.

Do not announce every byte. The demos hide the visual bars and percentage from assistive technology, and put one live line beside them. That line names the start, the main percentage rounded to ten, and the active phase names. A reader then hears a few updates, not one for every chunk.

<details>
<summary>Technical details: how the demos share and ease the main bar</summary>

The demos give the engine's download about a fifth of the main bar, and the scene's files fill most of the middle. The build fills the next part. A stretch without a count eases toward its ceiling with an exponential curve, so it slows near the end. These figures are a worked example: a scene with one large file may give the files stream more of the bar.

</details>

## Failure, retry and reset

An asset, shader or engine failure shows the real error and a retry, and never leaves a stuck bar.

- An asset load that fails rejects with an error that names the file and the cause. The sketch's setup throws, so `createEngine` rejects. Show `error.message` and the retry.
- A shader file that a pipeline needs and did not download fails the thread that draws with [E1424](../errors/E1424.md). A GPU that is lost and not replaced fails with [E1302](../errors/E1302.md), and a failed engine thread with [E1404](../errors/E1404.md). `engine.onFailure` hears each of them. After E1302, E1404, E1424 or E1438 the engine draws no new frames, so destroy it before a new start.
- A page and a worker of two engine builds fail the start with [E1438](../errors/E1438.md), which names both versions. A dependency cache can serve an older build beside a newer one. Install every `@null3d` package at one version, delete `node_modules/.vite` and `node_modules/.cache/null3d-shaders`, and restart. A deployed build needs a new build and a host cache purge.
- A retry is bounded: at most one, and only after E1404, whose cause can pass, or after [E1309](../errors/E1309.md), where the GPU refused a shader on WebGPU. E1438 and E1424 are deterministic, so a retry meets them again until the caches are purged and the page reloads.
- Every retry puts a new canvas element in place of the old one. After E1309 the next engine draws with WebGL2 ([GPU tiers](../concepts/backends.md)), and a canvas that drew with WebGPU never can: a start on it fails with [E1419](../errors/E1419.md). A page that needs no other retry can use [`startWithFallback`](../concepts/backends.md), which does this step alone.
- A `firstFrame` rejection means that the engine stopped before its first frame. Destroy the engine, then apply the bounded rule: retry only after E1404 or E1309.

A retry covers both a start that rejects and a failure after it. A start's error waits for the fix text, so its message holds the fix. A failure after the start gains the fix in the same message a moment later.

Show `error.docs` at once, and re-read the message when it changes. E1438 names the two caches to delete, and E1424 says to fix the deploy and reload.

```ts
// page.ts
import { createEngine, type Engine, type EngineError } from '@null3d/engine';

let engine: Engine | undefined;
let canvas = document.querySelector('canvas')!;
let retried = false;

/** Puts a new canvas element in place: one that drew with WebGPU can never draw with WebGL2. */
const renewCanvas = () => {
  const fresh = document.createElement('canvas');
  fresh.className = canvas.className;           // copy what your page's CSS and scripts need
  canvas.replaceWith(fresh);
  canvas = fresh;
};

/** True when the page may start again: once, and only after a failure that a new start can pass. */
const mayRetry = (error: EngineError) => {
  if (!['E1404', 'E1309'].includes(error.code) || retried) return false;
  retried = true;
  return true;
};

/** Shows a failure and its fix. A failure after the start gains the fix in the same message later. */
const showError = (error: EngineError, laterFix = false) => {
  showFallback(error.message, error.docs);
  if (!laterFix) return;
  const detail = error.message;
  const timer = setInterval(() => {
    if (error.message === detail) return;
    clearInterval(timer);                       // the fix arrived in the same message
    showFallback(error.message, error.docs);
  }, 100);
};

const start = async () => {
  // A failure after the start reaches onFailure and rejects firstFrame. One handler must own it.
  let handled = false;
  try {
    await engine?.destroy();                    // a new scene, tab or model starts clean
    engine = await createEngine({
      canvas,
      sketch: new URL('./sketch.ts', import.meta.url),
    });
    engine.onFailure((error) => {
      handled = true;                           // the failure handler owns this failure
      if (!mayRetry(error)) return showError(error, true);
      void engine?.destroy().then(() => {
        renewCanvas();
        return start();
      });
    });
    await Promise.all([engine.firstFrame, engine.texturesResident]);
    showScene();                                // hide the loader here
  } catch (error) {
    if (handled) return;                        // onFailure already handled it, and may retry
    if (!mayRetry(error as EngineError)) return showError(error as EngineError);
    await engine?.destroy();
    engine = undefined;
    renewCanvas();
    return start();
  }
};
```

`showFallback` shows the message and links its docs page, and `showScene` hides the loader.

[The retry test](https://github.com/null3d-engine/null3d/blob/main/tests/image/e1404-retry.spec.ts) proves that a page can start one more engine after a caught E1404, that a retry which fails again starts no third engine, and that E1438 and E1424 are not retried. [The fall back test](https://github.com/null3d-engine/null3d/blob/main/tests/image/path-fallback.spec.ts) proves the start with WebGL2 after E1309.

A new scene, tab or model resets the loader. A change of scene in the same page should call `engine.swapScene` instead of destroying the engine: [Change the scene without a cold start](#change-the-scene-without-a-cold-start) shows its loader. When the page does start a new engine, reset the phase and the bar before the start, and destroy the old engine first. Ignore a failure or a message from the old engine, so the loader never shows the previous scene's progress. The reference page tags each start with a number and checks it in the handlers.

The browser tab itself is different. A hidden tab draws no frames, so `engine.firstFrame` waits until the page shows again. Keep the loader and its phase; do not restart the engine. When the page comes back, the first frame follows ([A fast start](start-time.md) gives the numbers).

## When the GPU goes away

A driver reset, or a phone that needs its memory, can take the GPU away from a running game. The engine starts a new device and draws the scene again by itself. Until then the canvas shows nothing new, and on a phone that can take many seconds. `onGpuChange` tells the page and the sketch, each with a call of the same name:

| The handler hears | What happened | What to do |
| --- | --- | --- |
| `'lost'` | The GPU went away. No frame draws from here on. | Save the game, stop the sound, and show a panel of the page's own |
| `'ready'` | The GPU has finished the first frame after that. | Take the panel away, and start the sound again |

Do all of the saving at `'lost'`, and do not wait for `'ready'`. It never comes when the GPU is gone for good: when no new device starts, or when the GPU is lost again and again, also at the lowest quality level. `engine.onFailure` then hears [E1302](../errors/E1302.md), and the `engine.onStop` handlers run. Only the page hears those two. So the page, or the app around it, shows the end, and it tells the sketch if the sketch needs to know:

```ts
// page.ts
engine.onGpuChange((state) => {
  panel.hidden = state === 'ready';
});
engine.onFailure((error) => {
  if (error.code !== 'E1302') return;
  engine.postToSketch('gpu-gone');            // the sketch never hears this by itself
  panel.textContent =
    error.gpu?.cause === 'too-heavy'
      ? 'This device is not powerful enough for this scene.'
      : 'The graphics stopped. Your game is saved. Please start it again.';
});
```

```ts
// sketch.ts
export default defineSketch(({ engine, page }) => {
  const game = { level: 1 };
  engine.onGpuChange((state) => {
    if (state === 'lost') page.post('save', game); // the page stores it
  });
  page.onMessage((name) => {
    if (name === 'gpu-gone') console.log('the game ended at level', game.level);
  });
});
```

The sketch's `onUpdate` waits with the frames, and the first step after the wait counts a quarter of a second at most. So the game needs no pause of its own. Messages, timers and loads go on, and a change to the scene shows in the next frame. The sounds of [`@null3d/sound`](../api/sound.md#pauses-and-hidden-pages) fade out by themselves when the frames stop, and come back with them. Stop any other sound yourself.

To test both steps, call `engine.simulateGpuLoss()`.

When the pictures held for less than a minute, the engine starts the next device in [the lowest quality tier](../concepts/quality-presets.md#the-lowest-quality-tier), because a smaller picture often draws where the full one hangs. It does the same at the third loss within ten minutes. A preset that the player or the game fixed does not hold it back. The tier applies to this start only, and a fast computer leaves it after a few seconds. The engine stops and reports E1302:

- at the third loss in a row without a picture that held for a minute
- at the second loss in a row, when the device in the tier got a frame and never finished it. A device lost before it got a frame gets another start in the tier, and the third loss ends
- at a further loss in the tier, when the GPU had worked on one frame for a second or longer
- when the browser gives no new device.

A loss while the page is hidden does not count, if a picture had shown before. The engine then waits with the new device until the player is back.

### When the scene is too heavy for the device

`error.gpu` at E1302 says why the engine ended, with figures from this device:

| Field | What it holds |
| --- | --- |
| `cause` | `'too-heavy'` when the GPU was lost again after a start in the lowest tier, while it had worked on one frame for a second or longer. `'lost'` for any other end |
| `losses` | How often the GPU was lost since the engine started |
| `milliseconds` | The longest time that the GPU had a frame that it did not finish before the last loss. The frame's wait behind an earlier one is part of it. It is missing when the GPU had no such frame, or when the player was away |
| `preset`, `renderScale` | What the engine drew with at the last loss |

At `'too-heavy'`, say that this device cannot draw the scene, and offer a smaller scene or a way out. Some phone drivers take the GPU away when one frame works for too long. On the phones with an Adreno GPU that we measured, that happened at about two seconds. So a scene for weak phones has to stay well below that at the lowest tier.

Do not start the engine again by itself at E1302, whatever the cause. The GPU has just failed several times, and Chrome can refuse a new device to a site for two minutes after two losses.

The lowest tier can also end the losses and still draw too slowly to play. Then no error comes, because the engine does not know what rate your game needs. Count the frames in the sketch after a loss, and tell the page. Start the count once the new device has built its shaders, which `scene.warmUp()` waits for. Otherwise a fast device that builds for some seconds looks like a slow one. Start it again when the player comes back: the first frame after a pause or a hidden page has the step 0. Do not guess that from a long gap, as a weak device can need several seconds for each frame.

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';

const SLOW_MS = 200;        // a longer frame cannot be played: five frames a second
const WINDOW_MS = 10_000;   // how long to count

export default defineSketch(({ engine, scene, page, quality }) => {
  let count: { start: number; last: number; frames: number; slow: number } | undefined;
  let changes = 0;
  const begin = (now: number) => ({ start: now, last: now, frames: 0, slow: 0 });
  engine.onGpuChange(async (state) => {
    const change = ++changes;
    count = undefined;
    if (state !== 'ready') return;
    await scene.warmUp();
    if (change === changes) count = begin(performance.now());
  });
  return {
    onUpdate(dt) {
      if (!count) return;
      const now = performance.now();
      if (dt === 0) {
        count = begin(now); // back from a pause or a hidden page
        return;
      }
      const gap = now - count.last;
      count.last = now;
      count.frames++;
      if (gap > SLOW_MS) count.slow++;
      const time = now - count.start;
      if (time < WINDOW_MS || count.frames < 2) return;
      const tooFew = count.frames * SLOW_MS < time && count.slow * 2 > count.frames;
      if (tooFew && quality.governor.lowest)
        page.post('too-slow', {}); // the page shows its "not powerful enough" panel
      count = begin(now);
    },
  };
});
```

## Small duties of the bar

Show no determinate bar until its phase reports a value. A cached file can arrive at once, and the bar then fills at once, which is true. The bar never sits empty and then paints full in the same frame.

## Test the loader

A scene's tests cover the loader as well as the scene. The demos' own tests are in [progress.test.ts](https://github.com/null3d-engine/null3d/blob/main/examples/lib/progress.test.ts).

- A unit test of the message shape. The sketch's `loading` message holds a text string and an optional value. The value is a finite number from 0 to 1, or absent.
- A unit test of the phase handling. A new phase resets the value to 0. A value never falls within a phase. An absent value removes the fraction.
- A unit test of the stream routing. A `files` message goes to the files stream, and a `build` message goes to the scene stream. A new phase in a stream replaces the old one. A counted phase at its end leaves no bar.
- A browser test that the loader appears, advances, and disappears at the first frame. It reads the `progressbar` role and the phase name, not a screenshot. It waits for the app's own first-frame hook, never a fixed sleep.
- A browser test of a failed asset. Fail one asset's request, then check that the loader shows the error and the retry, and that no bar stays stuck.
- A browser test of the retry. A caught E1404 destroys the engine, and the new engine on a new canvas draws; E1438 and E1424 are not retried ([e1404-retry.spec.ts](https://github.com/null3d-engine/null3d/blob/main/tests/image/e1404-retry.spec.ts)).

## Pipelines and warm-up

The GPU draws each object with a pipeline: compiled shaders and the drawing state that goes with them. One pipeline serves every object with the same shading model, vertex format and set of material features, so a scene needs few. [Materials](../concepts/materials.md) explains what a pipeline is and what sets them apart.

Pipelines take time to build. A custom material's pipelines are among the slowest, because its shader holds the whole lit shading code around its own function. On a phone, a large scene's first frame spends seconds on its pipelines. The first frame waits until every pipeline that it needs is built. The engine's other passes build theirs in the background once the GPU has finished that frame, and a `scene.warmUp()` after the first frame waits for them too ([A fast start](start-time.md#pipelines-on-phones)).

### Repeat visits

On a repeat visit, the engine builds the first frame's pipelines from a stored list as soon as their shaders arrive, which saves the most on a slow tablet ([pipeline-store.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/pipeline-store.ts), [A fast start](start-time.md#pipelines-on-phones)).

## The first frame

`engine.firstFrame` resolves once the GPU has finished the first frame after the setup, with every pipeline built ([first-frame.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/first-frame.ts)). It rejects when the engine stops drawing first, with the failure that ended its frames. So a loading screen that waits for it can say why the scene never came.

`engine.texturesResident` resolves once every texture of the scene holds its texels on the GPU. A large compressed texture takes several frames to upload, and its material draws with its base color alone until the upload ends. Hide the loader only after both promises resolve, so the first frame a visitor sees holds every map. A scene without textures resolves the second promise as the first frame arrives, so the wait adds nothing there. It rejects with the same failures as `engine.firstFrame`.

It also rejects when a texture waits to upload while every frame fails for engine memory for 10 seconds. The loader then shows [E1109](../errors/E1109.md) instead of waiting for ever. The engine keeps running, and the uploads finish when memory frees.

A texture returns at once, and its texels go to the GPU over the frames that follow. Each frame uploads no more texel bytes than the preset's upload budget, so a scene with many large textures does not stall a frame. A large texture of the first view still makes `engine.texturesResident`, and with it the loading screen, wait longer, so keep the first view's textures small. [Textures](../api/textures.md) says how uploads work.

A drawn frame carries a texture upload at the preset's pace. So a texture uploaded only inside a drawn frame arrives slowly. After the setup, the engine records frames that run the scene's uploads and creations without drawing. It does so until every texture of the first view holds its first map on the GPU.

The engine resolves `engine.firstFrame` at the first frame that draws. That frame holds a map for every texture of the first view, at the reduced level where the texture is progressive. This holds on a GPU and on a software renderer.

Those upload-only frames clear the canvas to the background, which the loading screen covers. A GPU can upload between draws. The engine still holds the first drawn frame until every texture of the first view has its first map. Every material of that picture then draws with its map.

A visitor sees that background behind the loading screen until the upload span ends.

That wait is about 1.4 s on a Galaxy S25 and about 2.1 s on a Windows software renderer. The switch-off run drew an incomplete picture for that time instead. `?load-frames=off` makes every frame draw, and the maps then arrive over the first frames.

The `?load-frames=on` and `?load-frames=off` switches force the behavior on or off in development. Without a switch the engine keeps the upload-only frames on. A frame still draws when a reflection or bounce pass reads the frame before. It also draws when it holds a probe's first capture or a recapture the page asked for, or when it has temporal anti-aliasing on.

A preset with those features therefore uploads only around drawn frames. Keep such a scene's first view smaller, or use a preset without them.

An `always` probe's own turn does not keep a frame drawing. An upload-only frame can skip that recapture, and its map keeps the last capture until the probe's next turn.

The promise of `createEngine` resolves once the sketch's setup has run. Either can come first. So remove the loading screen only once both have resolved, as the page above does. Neither waits for the preset check, unless the page asks for the check before play, as the next section says.

A setup function that awaits `scene.warmUp()` after it creates the scene, as the sketch above does, lets the engine build the pipelines while the setup runs ([runner.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/runner.ts)). The engine then draws the first frame as soon as they are built.

### What a warm-up does for a first visit

An awaited warm-up at the end of the setup moves the wait for pipelines, and shortens it by little or nothing. Without one, the same pipelines build between the setup's end and the first frame. `onProgress` reports them there too. So use it to place the wait where your loader expects it.

A warm-up that starts early can run beside the setup's own work. This helps a scene that paints textures or places many objects in its setup:

1. Make the first view's materials, each with one mesh, and with small placeholder textures.
2. Call `scene.warmUp()` without `await`. It covers the objects that exist so far.
3. Paint the textures, and place the terrain and the instances. Swap the real maps in with [`setMaps`](../api/materials.md#changing-the-maps). A real map in a placeholder's place builds no new pipeline. A custom material keeps the maps that it was made with, so paint those first.
4. Await that warm-up, and then one last `scene.warmUp()`.

It can save at most the time of the setup's own work, and only where the browser builds pipelines meanwhile. The engine's first-visit test scene paints for 0.3 to 0.9 seconds. The table gives the time from the start of its setup to the first frame, on first visits.

The build came between 0.3.5 and the release after it. Each figure is the middle run, with the range:

| Phone | No warm-up | Warm-up at the end | Early warm-up |
| --- | --- | --- | --- |
| Pixel 9, Chrome, WebGPU, 6 runs | 2.6 s (2.5 to 2.7) | 2.5 s (2.4 to 2.5) | 2.1 s (2.0 to 2.2) |
| iPhone 17 Pro Max, Safari, WebGPU, 3 runs | 9.3 s (9.2 to 9.5) | 9.2 s (9.0 to 9.5) | 9.5 s (8.9 to 9.6) |
| iPhone 13, Safari, WebGL2, 3 runs | 10.3 s (9.8 to 10.6) | 10.0 s (9.7 to 10.0) | 10.4 s (10.1 to 11.0) |

The Pixel 9's figures leave out one step that waited for the network. The order gained nothing on the iPhones, and cost nothing beyond the spread of the runs.

To shorten the wait, give the phone fewer and simpler shaders: few custom materials in the first view, and [lighting that the scene never uses left out](start-time.md#leave-out-lighting-that-the-scene-never-uses).

### Textures that the first view does not need

A scene can put the textures that its first view does not show in a later [residency group](../api/engine.md#residency-groups), with the `group` option of its loads. The first frame and its upload-only frames then wait for the first view's textures alone. The later group uploads over the frames that follow. Hide the loader at `engine.firstFrame` and `engine.resident()`, which waits for the first view's group:

```ts
// page.ts
await Promise.all([engine.firstFrame, engine.resident()]);
hideLoader(); // the first view is complete
void engine.resident('detail').then(hideDetailBar); // the later textures are on the GPU too
```

`engine.texturesResident` covers every load that the setup calls, in every group. So a loader that waits for it also waits for the later group. When the later loads start at the first frame, the promise resolves with the first view, before they start.

A loader that should stay until nothing on the screen changes any more waits for `engine.settled` instead: [Hold the loader until the scene settles](#hold-the-loader-until-the-scene-settles).

Each page promise resolves once, for the start. For a scene that loads more during play, the sketch's `ctx.engine.resident(group)` reads the group as it is at the call. To show the later group whole when it arrives, see [A later loading stage](#a-later-loading-stage).

### A reduced first map

A first view's large surface can draw at a lower level of detail at first. Set `progressive: true` on its load, and its first map leaves out the largest levels:

```ts
const ground = assets.loadTexture('/textures/ground.ktx2', { progressive: true, holdBackLevels: 1 });
```

The first frame draws the reduced chain, and the full chain swaps in behind it from the same download. `holdBackLevels` takes 1, 2 or 3. One level halves the width and height, which is a quarter of the texels; two levels take a quarter of each, and three an eighth. The engine keeps a copy of the data until the full chain is up, so the file downloads once. [Textures](../api/textures.md#options) gives the option and its error.

A page that hides its loader at `engine.firstFrame` and `engine.resident()` draws the reduced chains. The full chains arrive after it. `engine.resident(group, { full: true })` waits for them, and `engine.texturesResident` waits for every full chain of every group. So a loader that waits for the second promise holds the screen longer than the first picture needs.

### Hold the loader until the scene settles

A scene that keeps loading after its first frame changes in view: a later group's maps sharpen, plants grow in, shaders build as new objects appear. A page that should show the scene only once all of this is over waits for `engine.settled`. It resolves once the first frame has drawn, every texture holds its full chain, no load runs, no pipeline builds, and every piece of work that the sketch named has ended, and all of this has held for a short quiet time ([Engine](../api/engine.md#wait-for-the-whole-scene)).

The engine sees its own loads, uploads and pipeline builds. Work of the sketch's own, such as plants that it grows over many frames, a later group that it loads in `engine.firstFrame.then`, or an add-on's streamed blocks, it cannot see. The sketch names that work with `ctx.engine.settleAfter(promise)` in the setup:

```ts
// sketch.ts, in the setup
engine.settleAfter(engine.firstFrame.then(() => loadProps(assets)));
engine.settleAfter(terrain.ready);
```

```ts
// main.ts
import { EngineError } from '@null3d/engine';

try {
  await engine.settled;
  loader.hide();
} catch (error) {
  const code = error instanceof EngineError ? error.code : undefined;
  // A texture stall, or named work that failed: the engine draws the rest of the scene.
  if (code === 'E1109' || code === 'E1448') loader.hide();
  // E1420: the page destroyed the engine itself.
  else if (code !== 'E1420') loader.fail(String(error));
}
```

Always catch the rejection, or the loader stays up for good. `engine.settled` rejects with [E1448](../errors/E1448.md) when work that the sketch named rejects, and the message says what failed. It rejects with [E1109](../errors/E1109.md) when a texture stalls for engine memory. In both cases the engine keeps drawing, so the page can show the scene without that part, or show the error.

The page's `onSketchError` receives the work's own error once: at the failure, or when the setup ends for work that fails during the setup. While the preset check or a calibration measures, the rejection of `engine.settled` waits until it ends. Thus, the presets do not change after the loader has left. A check or a calibration that still waits for the scene to settle stops at the failure, so the rejection then comes at once.

For work that the scene can do without, add a `.catch()` to the promise in the sketch, and the scene settles without it ([Sketch](../api/sketch.md#the-engine-field)).

When the preset check runs during play and the loader should not wait for it, await `engine.sceneBuilt` instead. It resolves at the same point without waiting for the check, and rejects for the same failures, at once. The check can lower the preset after it resolves, so await `engine.settled` when the loader must cover every change to the picture.

Keep counting on the bar after the first frame. Give the start a fixed share of it, such as seven tenths, and fill that share at the first frame. The later stages fill the rest: each group's `fraction`, the `pipelines` counts and the sketch's own counted messages. A group's fraction includes its full chains and its loads that wait their turn, and its part of the bar stays short of full until the group has settled. Hold the bar just below full until `engine.settled` resolves, so it never sits at 100% while work goes on.

The wait costs the time that the later work takes. Use it where a visitor watches the whole scene from the start, such as a showcase or a demo. A game that should be playable at once reveals at the first frame instead. A content page waits for `engine.settled` too, but behind stills of the scene, not a loader ([3D scenes on content pages](content-pages.md#show-the-canvas-once-the-scene-has-built)).

## The preset check

When the page leaves the quality preset to the engine, the engine checks its choice in the first frames of play ([preset-check.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/preset-check.ts), [check.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/check.ts)). For about three quarters of a second, it measures the frame rate while the sketch plays. The sketch's `onUpdate`, its input and its animations run as usual.

Where the GPU cannot hold the [target frame rate](../concepts/quality-presets.md#the-target-frame-rate), the engine lowers the preset and measures again. By default the target is the display's rate, up to 60 frames per second. Once the check has ended, `engine.presetChecked` resolves, and `engine.mode.preset` holds the preset that it chose.

So the loading screen goes at the first frame, and a lighter preset applies in front of the viewer. The pixel ratio, the shadows and the anti-aliasing change. The last frame stays on screen while the new preset's pipelines build. A page that would rather hide that change asks for the check before play:

```ts
// page.ts
const engine = await createEngine({
  canvas: document.querySelector('canvas')!,
  sketch: new URL('./sketch.ts', import.meta.url),
  presetCheck: 'before-play',
});
```

The engine then draws the scene that the setup built, and measures it before the sketch's `onUpdate` runs. The promise of `createEngine` resolves after the check, and the loading screen hides its frames. The viewer waits for them: the check takes most of the start on a tablet. During play, the first frame shows as soon as the GPU has drawn it. A phone starts at Low, which has no lighter preset, so the engine skips the check. [Quality presets](../concepts/quality-presets.md#the-preset-check) gives the rules.

A game can find its preset once instead, at its first run on the device: `presetCheck: 'first-run'` ([The calibration of a first run](../concepts/quality-presets.md#the-calibration-of-a-first-run)). It also tries heavier presets, so it runs on phones too, for 10 seconds at most. It waits until the scene has loaded, behind your loader, and those seconds start then. A setup that names later work with `engine.settleAfter` is measured after that work, just before `engine.settled` resolves. So hide the loader at `engine.settled`, with no time limit of your own. When that work fails, no calibration runs, and `engine.settled` rejects with E1448. A game that hides it earlier starts the calibration itself, with `calibrateOnCall` and `quality.calibrate()`, or the player sees the presets change during play. `onProgress` reports it as the `calibration` stage, in milliseconds. Take a loader that covers the canvas away at that stage, or show the stage in it. The engine's own card tells the player what runs, unless `calibrationScreen` is `false`.

<details>
<summary>Technical details: what the check costs on each device</summary>

The engine's warm-up time test measured this on an 11-inch iPad Pro, with the check before play. Each benchmark scene and demo showed its first frame about 1 second after the call to `createEngine`. It took about 2 seconds when the check lowered the preset once. On a Galaxy S24+, the same test showed the first frame after 0.23 to 0.43 seconds. In the examples' production build in Chrome on a MacBook Pro, the instances demo's loading screen left 0.49 seconds after navigation on a first visit. With the check before play, it left after 1.18 seconds.

In the warm-up time test on the iPad, the first frame of a repeat visit showed after 0.25 to 0.52 seconds.

</details>

The engine stores the check's result in the page's `localStorage`. A repeat visit in the same browser on the same device takes that result. Its setup runs at the checked preset, and the check does not run. Only the first visit, and the first after a week, runs the check.

A viewer who leaves during the check loses none of the presets it measured. The next visit starts at the preset that the check had lowered to, and its check goes on from there. [Quality presets](../concepts/quality-presets.md#repeat-visits) says when a stored result applies, and [Caches between visits](../getting-started/hosting.md#caches-between-visits) shows the other caches that a repeat visit uses.

So build the whole first view in the setup, with its textures. The check measures the scene from its first frame, and waits while textures upload. A sketch whose setup leaves the scene empty gets a preset that the scene may not hold.

## A later loading stage

Objects created during play need pipelines too, when their shading model and vertex format are new to the scene. A stage that downloads after the first frame needs its textures as well. To show a new stage complete, load its files in a later [residency group](../api/engine.md#residency-groups), create its objects hidden, wait for the warm-up and for the group, then show them:

```ts
// sketch.ts, during play
const group = 'detail';
const model = await assets.loadGltf('/venue/detail.glb', { group });
const copy = scene.instantiate(model, { position: [4, 0, 0] });
copy.setVisible(false);
await Promise.all([scene.warmUp(), engine.resident(group)]);
copy.setVisible(true);
```

During play, `scene.warmUp()` builds the pipelines of every object in the scene, hidden objects too, and resolves once they are all built. `engine.resident(group)` resolves once no load of the group runs and none of its textures waits to upload. The two waits run together, because the group's textures upload over frames that also build its pipelines. Then the objects show with their maps and their pipelines in one frame.

A warm-up in the setup, before the first frame, is different on WebGL2 without `KHR_parallel_shader_compile`, as in Chrome on some Android phones. It resolves once the objects that show in the first frame are built, so that hidden objects do not hold the first frame. Their programs compile one at a time in the frames after the first. An object that shows before its program's turn compiles it at its first draw, and that frame waits for the compile. To show hidden objects with no wait, await a second `scene.warmUp()` after the first frame, then show them ([Pipelines on phones](start-time.md#pipelines-on-phones)).

`engine.resident(group)` waits for each texture's first map. A picture compared later needs every mip level: `engine.resident(group, { full: true })` waits for the full chains.

A copy of a model hides the rows of its own instance batches with `setVisible`, as [Models and copies](../api/scene.md#models-and-copies) says. So a hidden copy draws nothing while it waits. A batch that the sketch makes in code is no object, so it hides by its active row count. Record the count it draws with, show the group, and put the count back:

```ts
// sketch.ts, during play
const batch = scene.createInstances(stone, STONES, { material, castShadows: true });
batch.positions.set(packedPositions);
batch.markDirty();
const rows = batch.count;
batch.setActiveCount(0);
await Promise.all([scene.warmUp(), engine.resident(group)]);
batch.setActiveCount(rows);
```

A group that mixes a model, meshes and code-made batches records each one's count and restores them together. The [Creek showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/creek) hides its garden and plants this way through the demo helper in [collected.ts](https://github.com/null3d-engine/null3d/blob/main/examples/lib/collected.ts).

The pattern works in a development build and in a production build. A production build compiles the sketch's module, finds the shader files that the scene needs, and loads them on first use like the dev server. Warm up after every file of the stage has arrived: a pipeline whose shader file has not arrived waits in a parked state, and the warm-up waits with it.

Without a warm-up, each new object appears when its pipeline is built, which can be a few frames after the others.

A group that casts shadows can move the sun's shadow edge after it shows. The automatic shadow fit follows the receivers in the camera's view; a hidden group's receivers are not counted until it shows, so a group that reaches farther than the scene's visible receivers moves the distance when it appears. The fit holds the distance from before the reveal for one step, and the far cascades take the group in over later frames.

A group's first map is resident before its later mip levels and maps finish uploading. A page that compares pictures waits for the group's full chain with `engine.resident(group, { full: true })`, lets at least ten frames draw after the reveal, and then waits for two readbacks in a row to hold the same pixels. Count the wait in frames, not seconds: a software GPU draws few frames a second, and ten frames there can take several seconds. The settled picture matches the same scene built whole at 0 changed pixels, on both GPU paths, on a real GPU and on CI's software path. The [Creek showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/creek) shows its garden after its loading overlay has gone, so the edge settles on screen; its picture references are drawn from the settled scene.

The later-groups test page's group is nearer than the farthest receiver in its view, so its reveal does not move the fit. The page keeps the lowest quality tier out with `?tier=off`, so a slow device's quality step does not rebuild the scene during the measurement.

On the CPU-culled paths, which are WebGL2 and a software GPU, a group's shadow pipelines are requested while the group stands hidden. Their shader files arrive on first use, so a pipeline can wait parked before it starts, and the live loading state marks it building. A page that must show the group without a build waits while the group stands hidden until two measurement windows in a row build no pipeline, nothing builds or waits on a shader file, and the build count stands still; it checks again just before showing. A parked pipeline would otherwise start to build at the reveal and skip its draws. `scene.warmUp()` also follows the layout rebuilds that can come after the frame it recorded, when a skin's pipelines finish, until a built frame starts no pipeline. `tests/pages/later-groups.ts` shows the wait.

The engine's quality governor, which phones and tablets run by default, lowers a preset's settings when frames fall below its target. A reveal's slow frames can step the quality down there.

The shadow steps short of the lowest tier change a uniform and a schedule and rebuild no pipeline. The lowest tier changes the render scale, bloom, the reflection passes' share and, on WebGL2, the depth prepass. The pipelines that those changes ask for build then, and their draws skip while they build. A page whose reveal must build nothing keeps the tier out with `?tier=off`, as the later-groups test page does. The Creek showcase's garden reveal draws from the settled scene, so its picture references stay unchanged.

A group's load names the group, so start the load when the stage begins. A page that records its shader words follows the groups it names: a live recording waits for every group, and shows a group that arrives after the first frame in its list. A held recording warns about the groups that its held frame could not make resident. [shaders record](../cli/null3d.md#shaders-record) gives the command.

<details>
<summary>Technical details: how many pipelines one new object adds</summary>

An object of a new kind can need more than one pipeline. Where the scene draws the depth prepass, the object also gets a depth pipeline. On a computer's WebGPU at High and Ultra it gets a third, for the occlusion culling's depth pass. So `engine.measure()` can count 2 or 3 pipelines for one new object ([The depth prepass](../concepts/quality-presets.md#the-depth-prepass)).

</details>

In hold mode, the engine draws one frame, which waits for its pipelines, so `scene.warmUp()` resolves at once. The engine uploads every texture that the setup's loads made before or in the held frame, so a held picture shows the whole scene the setup built. A group whose objects the held sketch never creates cannot reach the recording: no load names it there, and the recorder cannot warn about it.

A warm-up shares the GPU with the frames that the scene draws while it waits. So warm up the stages of cheap objects before a heavy stage shows. On a slow GPU, each frame of a heavy stage can take seconds, and every warm-up after it waits that long too.

In SwiftShader, a software GPU, a hero object's richer materials warmed up in 1.3 seconds before a city showed. After the city showed, the same warm-up took more than 20 seconds.

## Loading everything up front

Most shaders come with the engine's start. The shaders of a feature that many games leave out download the first time the sketch uses it. So a page that never uses the feature never downloads them. [Shaders that load on first use](first-use-shaders.md) lists every such feature and the moment its shaders download. For example, `'skinning'` downloads with the first skinned mesh, and `'bloom'` when `post.set` turns bloom on.

Each feature has a file for each GPU path and each device's settings, and each file takes at most 128 KB after Brotli ([shaders.toml](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/shaders.toml), [size-report.ts](https://github.com/null3d-engine/null3d/blob/main/tools/lib/size-report.ts)). Shaders that need two such features, such as a skinned mesh with a hashed material, sit in a file of their own. A page downloads it only when it uses both.

A model that `assets optimize` wrote carries a list of the features its draws need. The engine asks for those files as it reads the model, so such a model needs no `preload` entry ([The asset pipeline](assets-pipeline.md#the-shader-list)). A new object draws once its pipelines are built, as on any first use. The skinned meshes of a model, and an effect, appear whole in one frame.

<details>
<summary>Technical details: file sizes and when a download starts</summary>

A WebGL2 file is larger than its WebGPU twin, and many WebGL2 files take more than 32 KB. The engine starts the download as soon as it knows the sketch needs it. A glTF file with skins or morph targets starts it while the engine reads the file, so the download runs beside the texture decode.

</details>

A game that must fetch nothing while it plays lists its features in `createEngine` ([shader-preloads.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/shader-preloads.ts)):

```ts
// main.ts
const engine = await createEngine({
  canvas,
  sketch: new URL('./sketch.ts', import.meta.url),
  preload: ['skinning', 'bloom', 'lines'],
});
```

The listed files download beside the engine's own shaders, so the start waits only for the largest file. Their downloads start right after the engine tests the GPU, while the engine's core downloads. The list also loads the file of each pair or group of listed features whose shaders need them together. When the sketch turns a listed feature on during play, the engine downloads nothing.

<details>
<summary>Technical details: what a preload list compiles</summary>

A file holds a shader for each mix of features, and a scene draws with a few of them. So the first frame waits only for the shaders that it draws with, whatever the list names. On WebGL2, sprites, lines, decals and backgrounds compile right after the first frame, so the first ones that you add during play draw at once. That needs `KHR_parallel_shader_compile`, which Chrome on some Android phones lacks. Other objects that come during play can take a few frames to appear.

A full-screen effect, such as bloom, compiles when the sketch first turns it on, and joins the picture once it is ready. Without `KHR_parallel_shader_compile`, that compile holds one frame, and so does the first sprite, line, decal or background of a kind. `scene.warmUp()` builds objects and no effects. So turn on in the setup each effect that play must switch without a pause, and turn it off after the first frame. Later switches compile nothing.

</details>

To build objects before the loading screen goes, create the objects in the setup and `await scene.warmUp()`, as [A later loading stage](#a-later-loading-stage) shows. On WebGL2 without `KHR_parallel_shader_compile`, that warm-up builds only the objects that show in the first frame. For hidden objects there, await a second `scene.warmUp()` after the first frame, post a phase when it resolves, and hide the loader at that phase. The `createEngine` call throws [E1421](../errors/E1421.md) for a name it does not know.

The engine does not put every feature into the start's file. That file would then grow for every page, also for the pages that never use a feature. A list keeps the cost on the games that ask for it.

## A change of preset

A player who picks another preset in a menu changes pipelines and render targets. The `quality.setPreset` call builds them without a gap in the picture. The engine keeps the last frame on screen until the new preset's frame has all of its pipelines built. The promise resolves once that frame is on screen. A page can cover the canvas meanwhile, as a loading screen does:

```ts
// sketch.ts, in the setup
page.onMessage(async (name, preset) => {
  if (name !== 'preset') return;
  await quality.setPreset(preset as 'low' | 'medium' | 'high' | 'ultra');
  page.post('preset-ready', quality.preset);
});
```

[Quality API](../api/quality.md#switching-presets) says what the call changes. The [Island](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/island), [Creek](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/creek) and [Skyway](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/skyway) showcases change preset from a Quality menu while the last frame stays on screen.

## Change the scene without a cold start

A page that switches between venues, models or sketch modules can replace the scene of a running engine. `engine.swapScene` ([engine.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/engine.ts)) keeps the engine's workers, core, GPU device, texture decoder and canvas, and frees the old scene before the new setup runs. The call resolves once the new scene's first frame has drawn. [Page API](../api/engine.md#change-the-scene-without-a-cold-start) gives the contract; this section shows the loader.

```ts
// page.ts
async function changeScene(sketch: URL, sketchData?: unknown): Promise<void> {
  showLoader();
  showPhase('Preparing the next scene');
  try {
    await engine.swapScene({
      sketch,
      sketchData,
      onProgress: (stage) => showPhase(stage),
    });
    hideLoader(); // the new scene's first frame is on the canvas
  } catch (error) {
    showError(error as Error);
  }
}
```

<details>
<summary>Technical details: the stage names and the texture counts</summary>

```ts
const stageNames: Record<string, string> = {
  prepare: 'Opening the next scene',
  dispose: 'Closing the scene before it',
  setup: 'Building the scene',
  'first-frame': 'Drawing the scene',
};

// A fuller handler shows the texture counts during the setup.
onProgress: (stage, figures) => {
  if ((stage === 'texture-decode' || stage === 'texture-upload') && figures) {
    const verb = stage === 'texture-decode' ? 'Decoding' : 'Uploading';
    showPhase(
      `${verb} textures ${figures.done} of ${figures.total}`,
      figures.total > 0 ? figures.done / figures.total : undefined,
    );
    return;
  }
  showPhase(stageNames[stage] ?? stage);
},
```

</details>

The stage order is `prepare`, `dispose`, `setup`, then `first-frame`, with the texture counts during the setup. `prepare` loads the new sketch module while the old scene still draws. An abort through the call's `signal` before `dispose` keeps the old scene; a new scene is the only one after `dispose` begins, so an abort then is ignored and the swap finishes.

A failure before `dispose` shows the same scene that was on screen: the module did not load, or the call was cancelled. A setup that throws frees what it made and draws an empty scene, so the loader should offer a retry or a full restart. The engine keeps running, so another `swapScene` can succeed.

The texture counts can keep reporting after `swapScene` resolves, because the last textures upload over the frames that follow. Hide the loader at the promise; keep a secondary bar, or a line of text, for the remaining uploads if the scene needs them to look right.

Restart the engine instead when the page needs a different engine option, such as the quality preset, the canvas, the antialias mode or the memory maximum. Restart it too when it must unload the old sketch's code or its add-ons: a swap keeps the old sketch's module loaded, and its module-level timers and listeners end only when its `onDestroy` ends them. A page that swaps through many sketches with distinct custom shaders also pays a little memory for each on the thread that draws.

## Measure the warm-up

`engine.measure()` reports the first frame's warm-up in its `load` figures, which [Measure a start](start-time.md#measure-a-start) lists. The [LoadFigures reference](../api/reference/stats.md#loadfigures) gives each figure.

Where a browser compiles WebGL2 programs without the extension, `load.warmUpMs` is about 0, and `load.firstDrawMs` holds the compile time instead. Their sum is the time that the pipelines hold up the first frame on every browser.

A test or a timing tool that reads the page alone finds the same steps in the canvas's [readiness marks](testing.md#readiness-marks), such as `data-null3d-pipelines-ready` and `data-null3d-first-frame`. The page needs no test hook for them.

## Related pages

- [A fast start](start-time.md): the host's part of a start, downloads that start together, and a first frame before the large models.
- [Sketch API](../api/sketch.md#the-download-list): the download list, and the warning for loads one after another.
- [Assets](../api/assets.md): `assets.preload`, `assets.onProgress` and the loading calls.
- [Textures](../api/textures.md): how texture uploads work.
- [Performance guide](performance.md): what makes the GPU build a pipeline, and the costs of a frame.
- [Engine](../api/engine.md): `createEngine`, `engine.firstFrame`, `engine.texturesResident` and `engine.measure`.
- [Scene](../api/scene.md): `scene.warmUp`.
- [The cookbook](../cookbook/index.md#a-loading-screen-for-models): a recipe for the sketch's side of a loading screen.
