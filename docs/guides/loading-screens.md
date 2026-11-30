---
id: guides/loading-screens
title: Loading screens and warm-up
summary: "The progress loader and its phases; determinate and indeterminate bars; sub-bars for work that runs at the same time; the download list; preload; onProgress; loads one after another; failure, retry and reset; accessibility; tests; scene.warmUp; shader files that load up front; the preset check during play or before it; upload budgets; switching presets behind a loading screen."
---

# Loading screens and warm-up

```mermaid
flowchart LR
    start["createEngine starts<br/>the core and the sketch"] --> preload["The sketch's listed files download<br/>while the engine starts"]
    preload --> setup["The setup reports progress and<br/>builds its scene from the files"]
    setup --> warm["await scene.warmUp():<br/>the GPU builds its pipelines"]
    warm --> first["createEngine, engine.firstFrame and<br/>engine.texturesResident resolve: remove the loading screen"]
    first --> uploads["Textures upload over<br/>the first frames"]
    first --> check["The preset check in the first frames of play:<br/>a lighter preset if the GPU is slow,<br/>skipped on a repeat visit"]
```

A progress loader covers the canvas while the engine starts and the sketch loads its files. It names the step that the viewer waits for and shows a value only when the step has a measured total. It hides once the first frame is drawn and every texture is on the GPU.

Then comes warm-up: the GPU builds a pipeline for each kind of object in the scene. When the engine chose the quality preset itself, it then checks that the GPU draws the scene fast enough at that preset. By default it checks in the first moments of play, so the loading screen does not wait for it.

## The progress loader

Every scene ships with a progress loader. The page starts with the loader over the canvas, and the loader stays until `engine.firstFrame` and `engine.texturesResident` resolve.

The loader reports these phases, in this order:

| Phase | Signal | Measure |
| --- | --- | --- |
| Start the engine | `onProgress` reports `core-download`, `memory-wait` and `core` | `core-download` has a total while the server announces a length |
| Download the assets | `assets.onProgress` gives the bytes loaded and the bytes expected | Has a total while the server announces a length |
| Decode the assets | `onProgress` reports `texture-decode` with counts, and the sketch may post a phase of its own | A count of the texture loads that started, which grows as the sketch starts more. It covers the loads of files; a texture made from data is not a load |
| Upload the textures | `onProgress` reports `texture-upload` with counts | A count of the textures the GPU holds, out of those that decoded |
| Build the scene | The sketch posts a phase before it creates the objects | Indeterminate, or a count of steps that the sketch knows |
| Prepare the GPU | The sketch posts a phase before `await scene.warmUp()` | Indeterminate: the call reports no count |
| Ready | The sketch posts its last message | The loader still waits for `engine.firstFrame` and `engine.texturesResident` |

A determinate phase has a total, so its bar fills by the share done. An indeterminate phase has no total, so its bar moves and the phase name carries the meaning. Never make a number from a timer or from the phase's place in the start.

The loader hides once `engine.firstFrame` and `engine.texturesResident` resolve, not at the last message. The last message says that the scene is built. The promises say that the GPU has finished the first frame and that every map is in place. A loader that hides at the message shows a blank canvas; [the first frame](#the-first-frame) gives the promises' failures.

`onProgress` also reports `sketch` after the setup and `first-frame` when the GPU finishes the first frame. The page uses the promises to hide the loader, so a handler for those stages is optional. The `texture-decode` and `texture-upload` stages count textures rather than bytes, so a page can show a finer bar, such as "Decoding textures 37 of 69", without counting the sketch's loads itself. The upload stage can report after `engine.firstFrame`, because textures upload over the frames that follow.

Two trade-offs apply. A file whose server announces no length needs a manifest or a size request for a total, which is one extra round trip. A minimum visible time holds the loader for a short moment after a fast start.

### Post the phases from the sketch

The `downloads` option starts the first view's files as the sketch module loads. The setup counts their bytes, waits for them, then decodes and builds. It posts each phase through `ctx.page.post`, which the page receives with `onSketchMessage`.

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';

const LEVEL = '/scene/level.json';
const GROUND = '/textures/ground.ktx2';

export default defineSketch(
  async ({ assets, page, scene }) => {
    const phase = (text: string) => page.post('loading', { text });

    phase('Downloading the scene files');
    assets.onProgress((loaded, total) =>
      page.post('loading', {
        text: 'Downloading the scene files',
        value: total > 0 ? loaded / Math.max(total, loaded) : undefined,
      }),
    );
    // The list started these downloads. This call waits for their bytes.
    await assets.preload([LEVEL, GROUND]);

    phase('Decoding the scene files');
    // The loads take the bytes from memory, so this step parses and decodes only.
    const [level, ground] = await Promise.all([
      assets.loadJson(LEVEL),
      assets.loadTexture(GROUND),
    ]);

    phase('Building the scene');
    // Create the scene's objects from the level and its textures here.

    phase('Preparing the GPU');
    await scene.warmUp();

    page.post('loading', { text: 'Ready' });
  },
  { downloads: [LEVEL, GROUND] },
);
```

List the files in the order that the setup needs them, and name only the files that the first frame waits for. Two listed files download at a time, so the engine's own files, such as the first frame's shaders, still find free connections. When the setup loads a listed file that has not started, that file goes first; it starts at once, unless four listed files already download. [The download list](../api/sketch.md#the-download-list) gives the rules.

Start the files that the first frame does not need when the sketch's `engine.firstFrame` resolves. They then leave the network to the first frame's files ([The engine field](../api/sketch.md#the-engine-field)). For a later stage that loads during play, `assets.preload` downloads its files together when the call runs.

The handler gets the bytes downloaded so far and the bytes expected so far. The total is the length of each response that announced one, so it grows as the scene starts more files. A file that fails counts as done, so the bar still reaches its end. The failed load rejects with an error that says what went wrong ([Assets](../api/assets.md) covers the loading calls and their errors).

A development build warns once when a load started its download only after another load's file had arrived. The warning names both files. Start both loads before you await either, as `Promise.all` does above, or name both in `downloads`. When the second address comes from the first file's contents, pass `serialLoadWarning: false` to turn the warning off ([Loads one after another](../api/sketch.md#loads-one-after-another)).

A start can also wait for memory. When the browser has refused the engine's memory for 10 seconds, `onProgress` reports `memory-wait`. The engine then tries for about 35 seconds more, so tell the user that the start takes longer than usual.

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
import { createEngine, type Engine } from '@null3d/engine';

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

/** Shows a phase and its share of the phase's own work. */
const show = (text: string, value?: number) => {
  if (text !== phase) {
    phase = text;
    shown = 0;
  }
  label.textContent = text;
  bar.setAttribute('aria-valuetext', text);
  if (value === undefined) {
    bar.removeAttribute('aria-valuenow');
    fill.classList.add('moving');
    fill.style.width = '100%';
    return;
  }
  shown = Math.max(shown, value);
  bar.setAttribute('aria-valuenow', String(Math.round(shown * 100)));
  fill.classList.remove('moving');
  fill.style.width = `${shown * 100}%`;
};

/** Shows the real error and offers a retry. */
const fail = (error: Error) => {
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
    await engine?.destroy();
    engine = undefined;
    engine = await createEngine({
      canvas: document.querySelector('canvas')!,
      sketch: new URL('./sketch.ts', import.meta.url),
      onProgress: (stage, progress) => {
        if (id !== run) return;
        if (stage === 'core-download')
          show('Downloading the engine', progress?.total ? progress.done / progress.total : undefined);
        if (stage === 'memory-wait') show('Waiting for graphics memory');
        if (stage === 'core') show('Preparing the engine');
      },
      onSketchMessage: (name, data) => {
        if (id !== run || name !== 'loading') return;
        const message = data as { text?: string; value?: number };
        show(message.text ?? '', message.value);
      },
    });
    engine.onFailure((error) => {
      if (id === run) fail(error);
    });
    await Promise.all([engine.firstFrame, engine.texturesResident]);
    if (id !== run) return;
    // A short minimum keeps a fast start from flashing.
    const left = Math.max(0, 400 - (performance.now() - visibleSince));
    if (left > 0) await new Promise((resolve) => setTimeout(resolve, left));
    if (id !== run) return;
    loading.hidden = true;
  } catch (error) {
    if (id === run) fail(error as Error);
  }
};

retry.addEventListener('click', () => void start());
void start();
```

Give the fill a CSS transition on its width, so a determinate value does not jump. Give the moving class a stripe animation. Under `prefers-reduced-motion`, stop the stripe and change phases at once.

The handler that `engine.onSketchMessage` adds after `createEngine` resolves hears the setup's messages late, once the setup ends. That is too late for a progress bar. Pass `onSketchMessage` to `createEngine` instead.

### Sub-bars for work that runs beside the main bar

A single bar cannot show work that runs at the same time. The engine downloads its core while the sketch downloads scene files, and the setup may build objects while files still arrive. The demos draw a main bar for the whole start, with one sub-bar for each stream that runs beside it. The streams group the phases above: the engine's start, the scene's files and the scene's build.

The main bar moves through fixed shares of the start. A counted stream fills its share, and an uncounted stream eases toward its share over time. The ease is a summary, not a measurement: the sub-bar for an uncounted phase stays indeterminate.

The main bar never reaches 100% before the first frame. Hold it just below full, then fill it when `engine.firstFrame` and `engine.texturesResident` resolve.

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
- A shader file that a pipeline needs and did not download fails the thread that draws with E1424. A GPU that is lost and not replaced fails with E1302, and a failed engine thread with E1404. `engine.onFailure` hears each of them. After E1302, E1404 or E1424 the engine draws no new frames, so destroy it before the retry.
- A `firstFrame` rejection means that the engine stopped before its first frame. Destroy the engine, then retry.

A new scene, tab or model resets the loader. A change of scene in the same page should call `engine.swapScene` instead of destroying the engine: [Change the scene without a cold start](#change-the-scene-without-a-cold-start) shows its loader. When the page does start a new engine, reset the phase and the bar before the start, and destroy the old engine first. Ignore a failure or a message from the old engine, so the loader never shows the previous scene's progress. The reference page tags each start with a number and checks it in the handlers.

The browser tab itself is different. A hidden tab draws no frames, so `engine.firstFrame` waits until the page shows again. Keep the loader and its phase; do not restart the engine. When the page comes back, the first frame follows ([A fast start](start-time.md) gives the numbers).

## Small duties of the bar

- Keep the loader up for a short minimum after the start, such as 400 ms. A fast load then does not flash. The trade-off is that every fast scene waits that minimum.
- Give the fill a CSS transition on its width. Show no determinate bar until its phase reports a value. A cached file can arrive at once, and the bar then fills at once, which is true. The bar never sits empty and then paints full in the same frame.
- Keep the canvas covered until `engine.firstFrame` and `engine.texturesResident` resolve. A canvas that shows earlier draws nothing until that frame, and its materials can lack their maps for a few frames more.
- The bar is a `progressbar`, with `aria-valuemin`, `aria-valuemax` and a phase name. A determinate phase also sets `aria-valuenow`, and an indeterminate phase removes it. When the figures change often, announce a coarse percentage and the active phases in one live line.

## Test the loader

A scene's tests cover the loader as well as the scene:

- A unit test of the message shape. The sketch's `loading` message holds a text string and an optional value. The value is a finite number from 0 to 1, or absent.
- A unit test of the phase handling. A new phase resets the value to 0. A value never falls within a phase. An absent value removes the fraction.
- A unit test of the stream routing. A `files` message goes to the files stream, and a `build` message goes to the scene stream. A new phase in a stream replaces the old one. A counted phase at its end leaves no bar.
- A browser test that the loader appears, advances, and disappears at the first frame. It reads the `progressbar` role and the phase name, not a screenshot. It waits for the app's own first-frame hook, never a fixed sleep.
- A browser test of a failed asset. Fail one asset's request, then check that the loader shows the error and the retry, and that no bar stays stuck.

## Pipelines and warm-up

The GPU draws each object with a pipeline: compiled shaders, and the drawing state that goes with them.

One pipeline serves every object with the same shading model, vertex format and set of material features. A bump map or an alpha mask is one such feature. A thousand materials that share those, and their fixed options, share one pipeline, so a scene needs few pipelines, often fewer than ten. [Performance guide](performance.md#how-the-engine-batches-builds-pipelines-and-times-frames) lists what sets pipelines apart.

Pipelines take time to build. In the engine's warm-up test, a scene of ten pipelines took up to 0.4 seconds to build in Chrome and Safari on a MacBook Pro. It took 0.8 seconds on WebGPU in Firefox.

The engine's benchmark scenes need 2 to 4 pipelines each. In the engine's warm-up time test, they took these times on a phone and a tablet:

| Device and GPU path | First visit | Repeat visit |
| --- | --- | --- |
| 11-inch iPad Pro, Safari, WebGPU | 21 to 31 ms | 21 to 32 ms |
| 11-inch iPad Pro, Safari, WebGL2 | 35 to 53 ms; S4 0.41 s | 35 to 61 ms |
| Galaxy S24+, Chrome, WebGL2 | 45 to 115 ms | 29 to 88 ms |

On a first visit, the browser compiles every shader. On a repeat visit, it reuses what it compiled before. The S4 benchmark, a town with a shadow-casting sun, was the slowest scene on each device.

A larger scene needs many more pipelines, because each pass, effect and custom material adds its own. A custom material's shader holds the whole lit shading code around its own function, so its pipelines are among the slowest to build. On a phone, a showcase scene's first frame builds 45 to 63 pipelines, which take most of the start. The build takes a few seconds on a fast phone, and up to about 24 seconds on a slow tablet.

Safari reused its compiled shaders on a repeat visit. Chrome's own cache of compiled pipelines on Android is too small to keep a scene's worth. The engine's stored list does the work, as [Repeat visits](#repeat-visits) says. [A fast start](start-time.md#pipelines-on-phones) gives each figure.

The engine builds pipelines without blocking any thread:

- On WebGPU, the browser builds each pipeline in the background.
- On WebGL2, the browser compiles each program in the background where it has the `KHR_parallel_shader_compile` extension. Chrome, Safari and Brave have it on the Mac, and Safari and Brave have it on the iPad. Firefox does not, and neither does Chrome on some Android phones, such as the Galaxy S24+. There, the first draw with a program waits for its compile.

The first frame waits until every pipeline that it needs is built, so it shows the whole scene. After the first frame, the engine draws each frame at once. An object whose pipeline is still building draws nothing until the pipeline is built, and the rest of the scene draws as usual. The engine's own passes give the first frame only the pipelines that it draws with. Their other pipelines build in the background once the first frame shows. An example is the light clustering of a scene without point, spot or area lights ([A fast start](start-time.md#pipelines-on-phones)). A `scene.warmUp()` after the first frame waits for them too.

### Repeat visits

The engine keeps a list of the pipelines that the first frame of each sketch built, in the page's `localStorage`. On the next start in the same browser, the thread that draws builds them as soon as it has its GPU. The engine downloads and the setup runs meanwhile. On a slow tablet, the list cut the island showcase's repeat-visit wait by more than half ([A fast start](start-time.md#pipelines-on-phones)). The [Island showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/island) is that scene.

## The first frame

`engine.firstFrame` resolves once the GPU has finished the first frame after the setup, with every pipeline built. It rejects when the engine stops drawing first, with the failure that ended its frames. So a loading screen that waits for it can say why the scene never came.

`engine.texturesResident` resolves once every texture of the scene holds its texels on the GPU. A large compressed texture takes several frames to upload, and its material draws with its base color alone until the upload ends. Hide the loader only after both promises resolve, so the first frame a visitor sees holds every map. A scene without textures resolves the second promise as the first frame arrives, so the wait adds nothing there. It rejects with the same failures as `engine.firstFrame`.

The promise of `createEngine` resolves once the sketch's setup has run. Either can come first. So remove the loading screen only once both have resolved, as the page above does. Neither waits for the preset check, unless the page asks for the check before play, as the next section says.

A setup function that awaits `scene.warmUp()` after it creates the scene, as the sketch above does, lets the engine build the pipelines while the setup runs. The engine then draws the first frame as soon as they are built.

## The preset check

When the page leaves the quality preset to the engine, the engine checks its choice in the first frames of play. For about three quarters of a second, it measures the frame rate while the sketch plays. The sketch's `onUpdate`, its input and its animations run as usual.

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

<details>
<summary>Technical details: what the check costs on each device</summary>

The engine's warm-up time test measured this on an 11-inch iPad Pro, with the check before play. Each benchmark scene and demo showed its first frame about 1 second after the call to `createEngine`. It took about 2 seconds when the check lowered the preset once. On a Galaxy S24+, the same test showed the first frame after 0.23 to 0.43 seconds. In the examples' production build in Chrome on a MacBook Pro, the instances demo's loading screen left 0.49 seconds after navigation on a first visit. With the check before play, it left after 1.18 seconds.

In the warm-up time test on the iPad, the first frame of a repeat visit showed after 0.25 to 0.52 seconds.

</details>

The engine stores the check's result in the page's `localStorage`. A repeat visit in the same browser on the same device takes that result. Its setup runs at the checked preset, and the check does not run. Only the first visit, and the first after a week, runs the check.

A viewer who leaves during the check loses none of the presets it measured. The next visit starts at the preset that the check had lowered to, and its check goes on from there. [Quality presets](../concepts/quality-presets.md#repeat-visits) says when a stored result applies, and [Caches between visits](../getting-started/hosting.md#caches-between-visits) shows the other caches that a repeat visit uses.

So build the whole first view in the setup, with its textures. The check measures the scene from its first frame, and waits while textures upload. A sketch whose setup leaves the scene empty gets a preset that the scene may not hold.

## Textures after the loading screen

A texture returns at once, and its texels go to the GPU over the frames that follow. Each frame uploads no more texel bytes than the quality preset's upload budget, so a scene with many large textures does not stall a frame. Until a texture's texels arrive, its material draws with its color alone. [Textures](../api/textures.md) says how uploads work.

Keep the textures of the first view small, so the first frames show them. A texture that arrives over the first frames shows its material's color until its texels upload, so a large texture appears after the first frame.

## A later loading stage

Objects created during play need pipelines too, when their shading model and vertex format are new to the scene. To show a new stage complete, create its objects hidden, warm up, then show them:

```ts
// sketch.ts, during play
const pieces = level.map((part) =>
  scene.createMesh({ mesh: part.mesh, material: part.material, position: part.position }),
);
for (const piece of pieces) piece.setVisible(false);
await scene.warmUp(); // every pipeline that the scene needs is built
for (const piece of pieces) piece.setVisible(true);
```

`scene.warmUp()` builds the pipelines of every object in the scene, hidden objects too, and resolves once they are all built. The scene keeps drawing while it waits. Without a warm-up, each new object appears when its pipeline is built, which can be a few frames after the others.

<details>
<summary>Technical details: how many pipelines one new object adds</summary>

An object of a new kind can need more than one pipeline. Where the scene draws the depth prepass, the object also gets a depth pipeline. On a computer's WebGPU at High and Ultra it gets a third, for the occlusion culling's depth pass. So `engine.measure()` can count 2 or 3 pipelines for one new object ([The depth prepass](../concepts/quality-presets.md#the-depth-prepass)).

</details>

In hold mode, the engine draws one frame, which waits for its pipelines, so `scene.warmUp()` resolves at once.

A warm-up shares the GPU with the frames that the scene draws while it waits. So warm up the stages of cheap objects before a heavy stage shows. On a slow GPU, each frame of a heavy stage can take seconds, and every warm-up after it waits that long too.

In SwiftShader, a software GPU, a hero object's richer materials warmed up in 1.3 seconds before a city showed. After the city showed, the same warm-up took more than 20 seconds.

## Loading everything up front

Most shaders come with the engine's start. The shaders of a feature that many games leave out download the first time the sketch uses it. So a page that never uses the feature never downloads them. [Shaders that load on first use](first-use-shaders.md) lists every such feature and the moment its shaders download. For example, `'skinning'` downloads with the first skinned mesh, and `'bloom'` when `post.set` turns bloom on.

Each feature has a file for each GPU path and each device's settings, and each file takes at most 128 KB after Brotli. Shaders that need two such features, such as a skinned mesh with a hashed material, sit in a file of their own. A page downloads it only when it uses both.

A model that `assets optimize` wrote carries a list of the features its draws need. The engine asks for those files as it reads the model, so such a model needs no `preload` entry ([The asset pipeline](assets-pipeline.md#the-shader-list)). A new object draws once its pipelines are built, as on any first use. The skinned meshes of a model, and an effect, appear whole in one frame.

<details>
<summary>Technical details: how the first-use shader files are split</summary>

A WebGL2 file is larger than its WebGPU twin, and many WebGL2 files take more than 32 KB. The engine starts the download as soon as it knows the sketch needs it. A glTF file with skins or morph targets starts it while the engine reads the file, so the download runs beside the texture decode.

</details>

A game that must fetch nothing while it plays lists its features in `createEngine`:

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
<summary>Technical details: what a preload list builds before the first frame</summary>

Their shaders compile before the first frame, as far as the files alone allow. On the Mac, a list of three features added about 70 ms to the start. On WebGL2 the feature's first objects then draw at once. On WebGPU a new object's pipeline still needs the scene's targets and its material's state, so it can take a frame to build. Skinned meshes wait for their pipelines in the same way: which ones they need depends on their materials.

</details>

To build those too before the loading screen goes, create the objects in the setup and `await scene.warmUp()`, as [A later loading stage](#a-later-loading-stage) shows. The `createEngine` call throws [E1421](../errors/E1421.md) for a name it does not know.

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

A page that switches between venues, models or sketch modules can replace the scene of a running engine. `engine.swapScene` keeps the engine's workers, core, GPU device, texture decoder and canvas, and frees the old scene before the new setup runs. The call resolves once the new scene's first frame has drawn. [Page API](../api/engine.md#change-the-scene-without-a-cold-start) gives the contract; this section shows the loader.

```ts
// page.ts
const PHASES: Record<string, string> = {
  prepare: 'Opening the next scene',
  dispose: 'Closing the scene before it',
  setup: 'Building the scene',
  'first-frame': 'Drawing the scene',
};

async function changeScene(sketch: URL, sketchData?: unknown): Promise<void> {
  showLoader();
  showPhase(PHASES.prepare ?? 'Preparing the next scene');
  try {
    await engine.swapScene({
      sketch,
      sketchData,
      onProgress: (stage, figures) => {
        if ((stage === 'texture-decode' || stage === 'texture-upload') && figures) {
          const verb = stage === 'texture-decode' ? 'Decoding' : 'Uploading';
          showPhase(
            `${verb} textures ${figures.done} of ${figures.total}`,
            figures.total > 0 ? figures.done / figures.total : undefined,
          );
          return;
        }
        showPhase(PHASES[stage] ?? stage);
      },
    });
    hideLoader(); // the new scene's first frame is on the canvas
  } catch (error) {
    showError(error as Error);
  }
}
```

The stage order is `prepare`, `dispose`, `setup`, then `first-frame`, with the texture counts during the setup. `prepare` loads the new sketch module while the old scene still draws. An abort through the call's `signal` before `dispose` keeps the old scene; a new scene is the only one after `dispose` begins, so an abort then is ignored and the swap finishes.

A failure before `dispose` shows the same scene that was on screen: the module did not load, or the call was cancelled. A setup that throws frees what it made and draws an empty scene, so the loader should offer a retry or a full restart. The engine keeps running, so another `swapScene` can succeed.

The texture counts can keep reporting after `swapScene` resolves, because the last textures upload over the frames that follow. Hide the loader at the promise; keep a secondary bar, or a line of text, for the remaining uploads if the scene needs them to look right.

Restart the engine instead when the page needs a different engine option, such as the quality preset, the canvas, the antialias mode or the memory maximum. Restart it too when it must unload the old sketch's code or its add-ons: a swap keeps the old sketch's module loaded, and its module-level timers and listeners end only when its `onDestroy` ends them. A page that swaps through many sketches with distinct custom shaders also pays a little memory for each on the thread that draws.

## Measure the warm-up

`engine.measure()` reports the first frame's warm-up in its `load` figures:

| Figure | What it is |
| --- | --- |
| `load.warmUpMs` | Time from the start of the first frame's pipeline builds until none was building |
| `load.firstDrawMs` | Time the first frame's draw took, with the compiles that it waited for |
| `load.firstFramePipelines` | The pipelines that the first frame built |
| `load.drawingStart` | When the thread that draws got its GPU device, its shader file, the core and its renderer, in milliseconds from the page's navigation. It shows which of them held up the first frame |
| `pipelines` | The pipelines built during the measurement, which stays at 0 in steady play |
| `skippedDraws` | Draws that frames skipped because their pipeline was still building, so their objects were missing. A warm-up before new objects show keeps it at 0 |

Where a browser compiles WebGL2 programs without the extension, `load.warmUpMs` is about 0, and `load.firstDrawMs` holds the compile time instead. Their sum is the time that the pipelines hold up the first frame on every browser.

## Related pages

- [A fast start](start-time.md): the host's part of a start, downloads that start together, and a first frame before the large models.
- [Sketch API](../api/sketch.md#the-download-list): the download list, and the warning for loads one after another.
- [Assets](../api/assets.md): `assets.preload`, `assets.onProgress` and the loading calls.
- [Textures](../api/textures.md): how texture uploads work.
- [Performance guide](performance.md): what makes the GPU build a pipeline, and the costs of a frame.
- [Engine](../api/engine.md): `createEngine`, `engine.firstFrame`, `engine.texturesResident` and `engine.measure`.
- [Scene](../api/scene.md): `scene.warmUp`.
- [The cookbook](../cookbook/index.md#a-loading-screen-for-models): a recipe for the sketch's side of a loading screen.
