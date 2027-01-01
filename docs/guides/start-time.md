---
id: guides/start-time
title: A fast start
summary: "Where a page's start goes, on a simulated phone link and on real phones; a budget model with the rates to plan it; compression, cache headers, the compiled core and HTTP/2 on the host; the early core script; what the engine does while the core downloads; downloads of the first view and of the rest, residency groups and progressive first maps for the textures that the first view does not need or needs at less detail; reading a model's materials once; the calibration of a first run; pipelines on phones; testing and measuring a start, with bench start and on an Android phone."
---

# A fast start

A visitor waits from the moment the page's address loads until the first frame shows. Most of that wait is downloads, the round trips between them, and on a phone the GPU's pipeline builds. A round trip takes 150 to 560 ms on a phone's network, so each download that waits for another one adds that much. The host, the page and the sketch each decide part of the start.

<details>
<summary>Technical details: A fast start at a glance</summary>

```mermaid
flowchart LR
    html["The HTML page"] --> early["The early script<br/>starts the core's download"]
    html --> scripts["The page's scripts<br/>call createEngine"]
    early --> core["The engine core<br/>downloads and compiles"]
    scripts --> during["While the core downloads:<br/>workers, the sketch module,<br/>the GPU device, the shader file"]
    during --> setup["The setup downloads<br/>and builds the first view"]
    core --> setup
    setup --> frame["The first frame<br/>builds its pipelines"]
    frame --> later["Large models, and the<br/>calibration of a first run"]
```

</details>

Budget the start first, so the plan names its largest term ([Budget a start](#budget-a-start)). Then take the steps that shorten it, in the order of the start:

1. [Compress every file](#compress-every-file), `.wasm` included.
2. [Let the browser keep the files](#let-the-browser-keep-the-files).
3. [Serve over HTTP/2](#serve-over-http2).
4. [Keep the early core script](#keep-the-early-core-script), and create the engine as soon as the page can.
5. [Start the first view's downloads at the top of the setup](#start-the-first-views-downloads-at-the-top-of-the-setup).
6. [Draw the first frame before the large models](#draw-the-first-frame-before-the-large-models).
7. [Keep the first view's pipelines few](#pipelines-on-phones), and [leave out lighting that the scene never uses](#leave-out-lighting-that-the-scene-never-uses).
8. [Start an offline cache only after the first frame](#cache-for-offline-play-after-the-first-frame).
9. [Test a production build](#test-a-production-build), and [measure the start](#measure-a-start).

## Where the time goes

The engine's demos were timed as a production build over a simulated phone connection. It had 150 ms for each round trip and 10 Mbit/s, and the browser's cache was empty. These are the steps of a first visit today, with what each costs when it is skipped:

| Step | Cost when skipped | What shortens it |
| --- | --- | --- |
| The HTML page | 0.5 s | Three round trips on a new connection: TCP, TLS and the request. [Serve over HTTP/2](#serve-over-http2) |
| The engine core | 2.3 s | 2.0 MB of WebAssembly on 0.3.5 with no compression, and 1.6 MB in the next release. [Compress every file](#compress-every-file) makes that about 0.5 MB |
| The sketch module's imports | 0.6 to 1.0 s | Three or four rounds of imports, one after another. [The import chain, asked for at once](#what-the-engine-does-while-the-core-downloads) |
| The sketch module's top-level code | 1.2 s in one scene | Terrain built as the module loaded. [Start the first view's downloads early](#start-the-first-views-downloads-at-the-top-of-the-setup) |
| The scene's own files | 22 s in one scene | 18 MB of models in two batches. [Draw the first frame before the large models](#draw-the-first-frame-before-the-large-models) |
| The first frame's pipelines | 0.7 to 1.3 s | Shaders compiled while the last files downloaded. [Keep the first view's pipelines few](#pipelines-on-phones) |

With these steps applied, the engine's demos draw the first frame in 2.7 to 7.6 seconds over that link. On real phones, they draw it in 3.5 to 39 seconds. The block below gives each demo's figure.

<details>
<summary>Technical details: measured starts on a simulated phone link and on real phones</summary>

Each figure is the median of three loads, in seconds to the first finished frame. A cold load starts with an empty cache, and a reload comes after a first visit of 30 seconds.

Over HTTP/1.1:

| Demo and load | Time |
| --- | --- |
| Small demo, cold | 2.9 s |
| Skyway, cold | 3.5 s |
| Island, cold | 7.6 s |
| Creek, cold | 4.3 s |
| Island, reload | 2.2 s |
| Creek, reload | 1.3 s |

Over HTTP/2:

| Demo and load | Time |
| --- | --- |
| Small demo, cold | 2.7 s |
| Skyway, cold | 2.8 s |
| Island, cold | 7.0 s |
| Creek, cold | 3.3 s |
| Island, reload | 2.4 s |
| Creek, reload | 0.9 s |

The same demos ran on real phones, over a tunnel of about 100 ms for each round trip and 4 to 9 Mbit/s. A first visit in a fresh session drew its first frame in these times:

| Device | Small demo | Skyway | Island | Creek |
| --- | --- | --- | --- | --- |
| Galaxy S25, Chrome | 3.5 to 7.3 s | 5.7 s | 8.1 s | 5.7 s |
| Pixel 9, Chrome | 4.0 s | 6.5 s | 13.4 s | 8.7 s |
| Galaxy Tab A9 Plus, Chrome | 11.3 s | 17.7 s | 39 s | 31 s |
| iPhone 17, Safari | 8.9 s | 17.2 s | 20.4 s | 11.1 s |

On the Galaxy Tab A9 Plus, the creek demo lost its GPU in 2 of 6 loads. The iPhone 17's repeat visits drew their first frame in 0.4 to 3.1 seconds. The small demo's times follow the tunnel's speed, which differed between the two runs.

</details>

A phone's processor makes the largest difference from a computer. The first frame's pipeline builds take seconds there, as [Pipelines on phones](#pipelines-on-phones) shows. The Galaxy Tab A9 Plus failed to build one custom material's pipeline in the creek demo, and on repeat visits of the island.

The engine builds a pipeline that the driver refuses once more, alone. When the driver refuses it again, the engine leaves that pipeline's objects out and draws on, with [E1307](../errors/E1307.md), which does not stop it. So the island draws on that tablet without its far tree cards, at 1.1 frames a second at Low.

In the run whose pipeline build was refused, the creek demo reached its first frame at 71 seconds. The tablet then ran out of GPU memory 4 seconds later ([E1302](../errors/E1302.md)).

## Budget a start

A start's wait is the sum of its steps. Add each term before you cut anything, so the plan names the largest one:

```text
T = t_engine + D / B + M / R_d + V / R_u + P * c + t_build + t_draw
```

| Term | What it counts |
| --- | --- |
| `t_engine` | The engine's start with the page's own script: the GPU probe, the core's download and compile, and the workers |
| `D / B` | The first view's download bytes `D`, at the link's rate `B` |
| `M / R_d` | The meshes that the setup parses and uploads as buffers, `M` bytes, at the decode rate `R_d` |
| `V / R_u` | The first view's texture bytes on the GPU `V`, at the upload rate `R_u` |
| `P * c` | The first frame's pipelines `P`, at the cost `c` of one build |
| `t_build` | The setup's own work: instantiation, materials, placement and a baked probe grid |
| `t_draw` | The first frame's draw |

The rates below are for a mid-range phone at Low. Measure your page for its own figures, because one scene's bytes and build differ from another's:

| Rate | Value to plan with | Basis |
| --- | --- | --- |
| `B` | 2.4 MiB/s (20 Mbit/s), or 1.2 MiB/s (10 Mbit/s) | The engine's phone runs used 4 to 9 Mbit/s over a tunnel. `bench start`'s `phone-20` profile applies 20 Mbit/s with 100 ms round trips |
| `R_d` | About 60 MiB/s for meshes and KTX2 files, about 12 MiB/s for PNG | Planning figures for the CPU decode, not measurements. A mesh's parse and a KTX2 decode both run on the CPU. PNG is the slowest of the common image decodes. Image decode runs beside the download, so the model counts the meshes here and the textures in `V` |
| `R_u` | About 100 MiB/s | Low lets a frame upload 2 MiB, and frames that only upload run at about 50 per second |
| `c` | About 0.12 s | A Pixel 9 built 45 to 63 pipelines in 3.1 to 6.7 s |
| `t_engine` | About 5 s | The engine's small demo drew its first frame at 4.0 s on a Pixel 9, and a page adds its own scripts and UI |
| `t_draw` | About 0.3 s | One frame at the render scale that the first view pins |

At those rates, the example below comes to about 19.8 s. It downloads 20 MiB and holds 40 MiB of meshes and 80 MiB of textures. It also builds 24 pipelines before a 1.8 s scene build.

```text
5.0 + 20 / 2.4 + 40 / 60 + 80 / 100 + 24 * 0.12 + 1.8 + 0.3 = 19.8 s
```

The download is the largest term on a phone. Of the terms that the scene decides, the pipelines are the next largest. Cut the largest term first.

`bunx @null3d/cli assets budget` gives a scene's download, textures, pipelines, triangles and draws before the page runs ([A scene's load](../cli/null3d.md#assets-budget)). `bunx @null3d/cli bench start --profile phone-20` measures a production build's terms ([Measure a start](#measure-a-start)).

### Cut the download

Compress every file, serve it over HTTP/2 and keep hashed files cacheable ([compression](#compress-every-file), [HTTP/2](#serve-over-http2), [caching](#let-the-browser-keep-the-files)). Then load only what the first view draws. The next two sections cut the bytes and the wait for them.

### Wait only for the first view's textures

Give the textures that the first view does not draw a later residency group with the `group` option of their loads:

```ts
const props = assets.loadGltf('/models/props.glb', { group: 'detail' });
```

The first frame and its upload-only frames wait for the first view's textures alone. A later group's textures upload after them, in the order that the scene named their groups. On the page, `engine.resident()` waits for the first view's textures and `engine.resident('detail')` waits for the later group.

The loading screen hides at `engine.firstFrame` and `engine.resident()`. A small bar can follow the later group's `texture-upload` reports. [Residency groups](../api/engine.md#residency-groups) gives the order and the waits, and [Textures that the first view does not need](loading-screens.md#textures-that-the-first-view-does-not-need) shows the loader.

A scene without groups behaves as a single first view, because every load joins it without the option.

To add a later group after the first frame, create its objects hidden. Wait for `scene.warmUp()` and `engine.resident(group)` together, then show them ([A later loading stage](loading-screens.md#a-later-loading-stage)).

### Draw a reduced first map

A first view's texture can skip its largest levels at first. Set `progressive: true` on `loadTexture` or `loadGltf`, and `holdBackLevels` names how many of the largest levels the first map leaves out:

```ts
const ground = assets.loadTexture('/textures/ground.ktx2', {
  progressive: true,
  holdBackLevels: 2, // the first map is a quarter of the size each way
});
```

The first frame draws the reduced chain. The full chain follows into a hidden texture and swaps in, from the copy that the engine holds, so the file downloads once. The default holds back one level, which halves the size each way.

A group's full chains wait for `engine.resident(group, { full: true })`, and `engine.texturesResident` waits for every full chain. [Textures](../api/textures.md#options) gives the option and its error.

A reduced first map saves bytes on the GPU and the upload time, but it downloads no less. Use it for the first view's large surfaces, where a blurred first moment is better than a longer wait.

### Read a model's materials once

A page that reads a model's material data again pays a round trip for each model. A loader asks for the head of a glTF file by range request, often the first 128 KiB. When the JSON chunk runs past that range, the loader asks again for the whole file, and the page downloads the model twice. A large model can hold such a chunk.

Read the materials from the parsed prefab instead. `prefab.materialValues` gives each material's name, values and maps in the file's order, and `prefab.mapsOf(material)` gives a material's textures:

```ts
const hall = await assets.loadGltf('/models/hall.glb');
const light = await assets.loadLightMap('/light/hall.json', { uvSet: 1 });
for (const entry of hall.materialValues) {
  // entry.name, entry.values and entry.maps hold the material as the file gives it.
  if (entry.unlit) continue;
  for (const material of entry.materials) material.setMaps({ lightMap: light.texture });
}
```

`material.setMaps` changes a material in place, so a rebuild makes no new material and no new pipeline ([Changing the maps](../api/materials.md#changing-the-maps)). [The materials of a model](../api/assets.md#the-materials-of-a-model) gives both fields.

## Compress every file

The host's compression decides the size of the start's largest downloads. Send every file of the build with Brotli where the host has it, and with gzip where it does not. A device loads one start shader file, picked by what its GPU supports:

| File | As it is | gzip | Brotli |
| --- | --- | --- | --- |
| The largest WebGL2 start shader file | 1.4 MB | 0.21 MB | 0.06 MB |
| The largest WebGPU start shader file | 0.47 MB | 0.09 MB | 0.04 MB |

The engine core's `.wasm` file takes about 0.5 MB with Brotli ([Send the files with Brotli](../getting-started/hosting.md#send-the-files-with-brotli)).

The null3D Vite plugin compresses in both of its servers ([compress.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/compress.ts)). `vite preview` compresses the build's files and models with Brotli, `.wasm` included, for every visitor. The dev server compresses its answers to other devices, such as a phone on the network, and leaves `localhost` as it is.

Models compress less, because their textures are compressed already. Brotli saved 0 to 25% on most of the demos' models, and 74% on one. The asset tool, `bunx @null3d/cli assets optimize`, makes models smaller to download before the host compresses them ([The asset pipeline](assets-pipeline.md)).

## Let the browser keep the files

A repeat visit is fast when the browser keeps what the first visit downloaded. Vite names each file in `assets/` with a hash of its content. Serve those files as immutable, and the HTML page so that the browser checks it each time, as [Hosting](../getting-started/hosting.md#let-browsers-keep-the-build-files) shows. A repeat visit then downloads only the page.

The engine also keeps the work done on those files. A repeat load of a glTF model reads its parsed data from the cache of derived data and skips the parse. Its images still decode. [Caches between visits](../getting-started/hosting.md#caches-between-visits) lists each cache.

- A file served with `no-cache` costs one round trip on every visit, even when it has not changed. Give your own large files, such as models, a hash or a version in their addresses, such as `statue-v3.glb`, and serve those addresses as immutable. Serve every other address with `no-cache`, so a changed file never shows its old copy.
- Send the build's files as [Hosting](../getting-started/hosting.md#let-browsers-keep-the-build-files) shows, including the header that lets Chrome keep the compiled core ([let Chrome keep the compiled core](../getting-started/hosting.md#let-chrome-keep-the-compiled-core)).

On the engine's test page, a repeat visit took 160 ms to the first frame with the compiled core kept. It took 176 to 180 ms with only the file kept. Chrome recompiled 3 functions in the first case, and 273 in the second.

### A visit after a release

A returning visitor keeps the compiled shaders when you release the site again, and when the release brings a new engine version. The browser finds them by the shader's own content, and the engine keeps its list of pipelines. Only the files whose content changed download again. So keep the site on the same address, because a new domain starts every visitor from nothing.

The wait from the setup's end to the first frame, on the engine's first-visit test scene with 10 custom materials, three runs each:

| Device and GPU path | First visit | Repeat visit | First visit after a site release | First visit after the update from 0.3.5 to the next release |
| --- | --- | --- | --- | --- |
| iPhone 17 Pro Max, Safari, WebGPU | about 9 s | 0.1 s | 0.1 to 0.2 s | 0.1 to 0.2 s |
| iPhone 13, Safari, WebGL2 | 8.0 to 9.2 s | 5.2 to 5.5 s | 4.8 to 4.9 s | 5.0 to 5.3 s |
| Pixel 9, Chrome, WebGPU | 1.9 to 2.0 s | 1.2 to 1.5 s | 1.6 to 1.7 s | 1.6 s |
| Galaxy S23, Chrome, WebGPU | 1.5 to 1.6 s | 1.1 to 1.2 s | 1.2 to 1.4 s | 1.2 to 1.4 s |

A release that changes a shader builds that shader again. An engine version can change the shaders of all lit materials, so measure a returning visit after an engine update.

## Serve over HTTP/2

Over HTTP/1.1, a browser opens at most six connections to a host. The page, every engine worker and every download share them. A large download holds a connection, and the other requests wait in a queue. Over HTTP/2 or HTTP/3, one connection carries every request at once. Cloudflare Pages, Netlify, Vercel and most CDNs serve HTTP/2. The network panel's Protocol column shows `h2` or `h3` for each file.

The null3D Vite plugin serves its dev server over HTTP/1.1, because Safari on an iPad sometimes stalls over HTTP/2. Its `http2: true` option serves HTTP/2 for other browsers ([During development](../getting-started/hosting.md#during-development)).

<details>
<summary>Technical details: HTTP/2 on the dev server</summary>

Over the simulated phone connection, HTTP/2 cut a small demo's first visit from the dev server from 13.8 to 7.2 seconds. Its reload fell from 11.7 to 4.7 seconds.

</details>

## Keep the early core script

A production build with the null3D Vite plugin adds a small script to the head of each page that starts the engine ([early-core.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/early-core.ts), [index.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/index.ts)). The script starts the core's download as soon as the HTML arrives, before the page's own scripts have downloaded and run. It picks the build that `createEngine` will pick, and the engine takes its download. In the engine's startup benchmark on Slow 4G, the first frame came 0.2 seconds sooner on a MacBook Pro. On a Galaxy S24+ it came about 0.3 seconds sooner.

- Keep the script as the first tag in the page's head. A step that rewrites the built HTML must keep its `<script type="module">` tag as it is. With `async` added, Safari can run it after the page's own scripts.
- Add no `<link rel="preload">` for the core. The HTML cannot know which build the device takes, and a wrong guess downloads 0.5 MB more. Safari can also download the core twice.
- Create the engine as soon as the page can. A page that waits for something else first, such as a framework's hydration, delays every step that the engine takes while the core downloads.
- The dev server's pages have no early script.
- Vite adds the script only to the HTML pages that it builds. [Start the downloads from the page's head](existing-websites.md#start-the-downloads-from-the-pages-head) shows how a page of Gatsby, Next.js or a CMS adds it.
- A page that loads the engine from a CDN adds the script itself, as [A page with no bundler: the CDN build](../getting-started/cdn.md#start-the-core-early) shows.

## What the engine does while the core downloads

`createEngine` starts the rest of the start while the core downloads:

- It starts the sketch worker and the render worker, and the sketch worker imports the sketch module with all its imports.
- It tests the GPU, then asks for the WebGPU device and downloads the chosen GPU path's renderer files, their static dependencies and its device shader file together. The Vite plugin writes their list into the early core script. The list is grouped by GPU path, drawing role and device settings, so no extra request is needed to find them.
- It downloads the files of the features that `createEngine`'s `preload` lists. A build with a [shader list](shader-builds.md#build-only-the-shader-permutations-you-draw-with) also names those files in the early core script, with the files of the sketch's custom materials. The engine then asks for them in the same round as the renderer's files. Without a list, it finds them one after another, and a material's file only once the setup makes the material.
- It downloads the job workers' script, so a job worker that starts later takes it from the cache.

So when the core arrives, the setup starts almost at once.

Because the sketch worker imports the sketch module during the download, the module's top-level code runs before the engine has started. It also runs when the start fails.

Work there must not need the engine: a call that makes scene data before the core starts fails with [E1403](../errors/E1403.md). Work that needs no engine can run there and overlap the download, such as a height grid that the first view reads. Hold mode, a replay and a recording load the module only after the engine has started. There, such work still holds up the setup ([Sketch API](../api/sketch.md)).

The Vite plugin also writes into the built sketch module every file that the module reaches through its imports. So the sketch worker asks for all of them as soon as the module arrives. It needs no round trip for each step of the chain. A sketch's code then arrives in about 2 rounds instead of 4 to 6. Over HTTP/1.1 the six connections still queue those files, so the gain there is small.

<details>
<summary>Technical details: the engine package's sideEffects field</summary>

The engine's package declares no `sideEffects` list. A build with one started more slowly.

</details>

`engine.measure()` reports when the thread that draws had its device, its shader file and its renderer, in `load.drawingStart` ([Measure a start](#measure-a-start)).

## Start the first view's downloads at the top of the setup

A download that the setup starts after an `await` waits for that `await`, and the connection can stand idle meanwhile. So start every file that the first view needs on the setup's first lines, and await each one only where the scene needs it:

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';

const STATUE = '/models/statue-v3.glb';

export default defineSketch(async ({ assets, page, scene }) => {
  page.post('loading', { text: 'Downloading the statue' });
  // Both downloads start now, together.
  const statue = assets.loadGltf(STATUE);
  const sky = assets.loadEnvironment('/env/evening-v2.ktx2');

  // Build what needs no file while the files download.
  const camera = scene.createPerspectiveCamera({ position: [0, 2, 8], target: [0, 1, 0] });
  scene.setActiveCamera(camera);
  scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3 });

  scene.setEnvironment(await sky);
  scene.instantiate(await statue);
});
```

`assets.preload` does the same for files that later code loads: it starts every download at once, and each later load takes its file from memory. A load of a file that is still downloading waits for that download, and starts no second one.

The engine's add-ons follow the same rule. The sound add-on downloads its recordings beside its mixer, and the splats add-on starts its decoder and its selection beside its first file.

Post the first loading message on the setup's first line, so the loading screen names the scene's own work from the start.

Name the first view's files in the `downloads` option of `defineSketch`, in the order that the setup needs them: `defineSketch(setup, { downloads: [...] })` ([downloads.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/downloads.ts)). They start to download as soon as the sketch module loads, often before the core has arrived.

<details>
<summary>Technical details: how the download list is scheduled</summary>

Two files download at a time, at a low priority, so the engine's own files still find free connections. A load that waits for a listed file moves it to the front, and up to four then download at once ([runner.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/runner.ts)). Hold mode, replays and recordings ignore the list ([The download list](../api/sketch.md#the-download-list)).

</details>

Over the simulated phone link, the creek demo's eleven models took 21.3 seconds with the download list. They took 25.9 seconds without it, with every model drawn before the first frame. With nothing downloading before the first frame, it took 0.2 seconds with the list and 3.3 seconds without. The [character demo](https://github.com/null3d-engine/null3d/tree/main/examples/character) starts its two loads together, after it builds the courtyard.

List only the files that the first frame needs, and start the rest from `engine.firstFrame`, as the next section shows. A development build warns once in a live start when a scene's own load started only after another one finished, with nothing else downloading. Pass `serialLoadWarning: false` to turn the warning off where the second address comes from the first file.

## Draw the first frame before the large models

The first frame waits for the setup. When the setup awaits a large model, the visitor sees the loading screen for the whole download. So build the first view in the setup, and let the large models that it does not need arrive after the first frame. Each one appears as it lands.

Start those downloads after the first frame, not in the setup. Over HTTP/1.1, large files that the setup starts take all six connections, and the first frame's own shader and code files wait behind them. A lower fetch priority does not help: the large files take the free connections before the shader requests exist. Started with the setup, a scene's 2.85 MB of town models made its first frame 0.7 to 1.0 seconds later.

On the simulated phone link, the creek demo's first frame takes 5.7 seconds when its large models come after it. It takes 25.7 seconds when the setup waits for them. The [Creek showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/creek) draws its first frame before its large models arrive.

In the sketch, `engine.firstFrame` resolves once the GPU has finished the first frame, as `engine.firstFrame` does on the page. Unlike the page's promise, it never rejects: when the engine stops first, it stays pending. Start the later downloads when it resolves:

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';

const FOREST = '/models/forest-v2.glb';

export default defineSketch(async ({ assets, engine, scene }) => {
  // Build the first view here.

  const addForest = async () => {
    // A later residency group: its textures upload after the first view's.
    scene.instantiate(await assets.loadGltf(FOREST, { group: 'detail' }));
  };
  // A held frame or a replay waits for the forest, so it shows the finished scene.
  if (engine.held) await addForest();
  else void engine.firstFrame.then(addForest).catch((error) => console.error(error)); // the forest appears as it lands
});
```

Where the browser's pipeline builds stall the frames, as Safari's do on a first visit, a later load's builds freeze play: on an iPhone, the Creek's plants froze it for about 8 seconds. Mark such work with `engine.settleAfter(work, { beforeFirstFrame: true })`, as the Creek marks its plants and its garden. A probe while the first frame waits for its pipelines finds the stall. The sketch's `engine.firstFrame` then resolves once that frame's pipelines are built, and the frame does not show yet. The marked work starts, and its pipelines build behind the loading screen. While the hold lasts, the engine downloads its glTF loader, its KTX2 transcoder and the sketch's custom materials beside the first frame's own builds, so marked work that loads models does not wait for them after the first frame. The transcoder compiles once the first frame's own pipelines are built, so that compile does not slow them. The first frame shows once no marked work runs and no pipeline builds, or 45 seconds after the first frame's pipelines were built. The page shows its first frame later, by the downloads and the builds in series, and play then never freezes for them. Work that is not marked, and every browser whose builds do not stall, keep the first frame as early as before.

Give those loads a later [residency group](../api/engine.md#residency-groups) with the `group` option, as the Creek does. Their textures then upload after the first view's textures. The `texture-upload` reports that name the group let the page show their progress after the loading screen has gone. On the page, `engine.resident()` waits for the first view's textures alone, and `engine.resident('detail')` waits for the later group.

On a host that serves HTTP/2, the setup can also start a later group's loads. The first frame does not wait for their textures. Until it draws, their downloads wait for the first view's downloads, two at a time and at a low priority. Over HTTP/1.1 they still share the six connections with the first frame's shader files, so start them at the first frame there.

Never await `engine.firstFrame` in the setup, because the first frame waits for the setup. A frame number is no such signal. The thread that draws can still be drawing the first frame while the sketch runs the second ([The engine field](../api/sketch.md#the-engine-field)).

`engine.held` is true in hold mode and in a replay, so tests still draw the finished scene. A held start that waits for many files starts them all on the setup's first line with `assets.preload`. It then builds the scene in one fixed order. The Island demo takes a `?grown` switch that does the same on a live page. A page that measures frame rates then measures the finished scene.

While the engine holds frames or replays, the sketch's `assets` calls run one at a time, in the order the sketch made them. So the held picture never depends on which file lands first ([Hold mode](testing.md#hold-mode)).

A scene that streams its content, such as a splat scan, can draw once the parts nearest the camera are in. The rest then stream in after the first frame. The engine's splat demo drew its first frame after 8.8 seconds that way, over the simulated phone connection. It took 29.1 seconds when it waited for every part. The [splats demo](https://github.com/null3d-engine/null3d/tree/main/examples/splats) streams the scan's nearest chunks first.

A model that appears after the first frame draws once its pipelines are built, on both GPU paths. On WebGPU the engine gives the browser a few pipelines at a time: one for each processor that the browser reports, and at least four. Where the browser builds them one after another, as Safari on an iPhone does, the engine notices that and gives it two at a time. The pipelines that a frame draws with go first. So a model that arrives with many others can wait for its turn. Without `KHR_parallel_shader_compile`, as in Chrome on some Android phones, the WebGL2 programs compile one at a time between frames, and the programs that a frame draws with go first. Each compile can hold a frame for most of a second on such a phone, and an object whose program waits draws nothing until its turn. To show a later group of models whole, load it in a later residency group, create its objects hidden, and wait for `scene.warmUp()` and `engine.resident(group)` together, as [A later loading stage](loading-screens.md#a-later-loading-stage) shows. The wait works in a production build too, where the shader files of a new material load on first use.

On such a phone, a `scene.warmUp()` after the first frame waits for every program in the queue, not only for the ones that its objects need. The queue also holds the programs of hidden objects that the scene created before, and they compile first. While the frames draw, the queue compiles one program before each frame, and a warm-up does not speed it up. Each program takes about 0.35 to 0.8 seconds on a Pixel 9. So 10 hidden programs take some 5 seconds, and 250 take well over a minute. `engine.settled` waits for the same queue, so a loading screen that awaits it waits for the programs of hidden objects too. So start a warm-up for a later area well before the player gets there, or create fewer hidden objects up front.

The queue also builds a program again when its shader changes in play, as when a light first takes an `angularSize`, the first clouds cast shadows or a first material gets wet. The old program draws until the new one is ready, so nothing disappears and no frame waits for more than one compile. The objects in view change first.

The same holds for work that the first view does not need. Light maps that a scene can draw without, such as a sky's environment, need not be awaited: hand them over when they land. Make a map that only one mode of the page uses, such as a studio's room light, when that mode is first picked.

## The calibration

When the engine picks the quality preset itself, a game's first run on a device calibrates it. The calibration takes 6 seconds at most after the scene has settled, or 8 after a preset that misses the target clearly. A scene that the setup loads itself is measured before play, so `createEngine` waits for it behind the loading screen ([The calibration](../concepts/quality-presets.md#the-calibration)). A later start runs the stored result, and adds no time, until the result is due for a [calibration again](../concepts/quality-presets.md#calibrating-again).

A page or a tool that measures steady play waits for `engine.presetChecked`, because the calibration can change the preset inside the measured window.

## Pipelines on phones

Building the first frame's pipelines is the largest processor cost of a start on a phone. Each pipeline is one compile on the device's GPU driver. A repeat visit builds them faster, because the browser and the engine keep what they compiled.

- Keep the first view's shader programs few. [Fewer shader programs, a faster start](#fewer-shader-programs-a-faster-start) lists what makes a new one, and what to do.
- Warm up behind the loading screen, so play builds no pipeline ([Loading screens and warm-up](loading-screens.md#pipelines-and-warm-up)).
- Time the start on the phones and tablets of your audience. A desktop browser that emulates a phone builds pipelines at the computer's speed.
- Read the development build's console on the phone. When a first frame waits 3 seconds or longer for its pipelines, the engine warns, and names the shaders that took longest by the file that holds them ([build-times.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/gpu/build-times.ts)).

A phone on the WebGL2 path pays more for each later stage. On a Galaxy S24 with Samsung's Xclipse GPU, Chrome has no WebGPU, so a page draws with WebGL2. There, a city stage of a content page took 5.3 seconds to warm up, on a repeat visit too.

Chrome drew nothing on the page during that warm-up, so the screen froze for 2 to 4 seconds at a time. No loading animation can move through such a freeze.

Each effect in the first frame adds programs to that warm-up. Low draws no depth of field and no lit fog, so a phone's first frame builds neither. Warm up the effects that stay on at Low, such as bloom, behind the loading screen with the rest of the first view.

On a content page, keep stills in the scene's place while the later stages build. Show the canvas once they have all built ([3D scenes on content pages](content-pages.md#show-stills-until-the-scene-has-built)).

The engine's own passes add pipelines too, and the first frame builds only those that it draws with:

- On WebGPU, the pass that lists each cluster's point, spot and area lights takes 4 compute pipelines. Where the GPU fits the clusters to the measured depth (`lightFit`), it takes 4 more. A first frame whose scene holds none of these lights leaves them out.
- The final pass's second step scales a lower render scale up to the canvas, and takes 1 pipeline on both paths. A first frame at the whole render scale that does not sharpen leaves it out.

The pipelines that the first frame leaves out build in the background once the GPU has finished that frame. A browser that builds pipelines one after another, as Safari does, would otherwise build them before it shows the frame. So a light or a lower render scale that comes later finds them built. In the engine's start bench, a small lit page's first frame at Low builds 4 pipelines on each path. With the light clustering and the second step, it would build 9 on WebGPU and 5 on WebGL2.

A light that comes while they still build lights nothing until they are built. A lower render scale draws at the whole scale meanwhile. So create the lights of the first view in the setup.

The engine keeps a list of the pipelines that a sketch's first frame needed, in the page's `localStorage` ([pipeline-store.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/pipeline-store.ts)). On the next start, the thread that draws builds each of those pipelines as soon as its shader arrives, while the engine downloads and the setup runs ([early-builds.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/gpu/early-builds.ts)). Hold mode, replays and recordings neither read nor store the list, and `?builds=fresh` turns it off ([Repeat visits](loading-screens.md#repeat-visits)).

A custom template in the list is named by the content key of its shader and its place in that key's group, not by its template number. The number follows the order in which the custom materials finish loading, so it can move between starts. The key holds the same from start to start, even when two materials load in another order.

The list holds each pipeline that the GPU built up to and including the first frame that draws. That includes the pipelines of the frames before it, which only upload the setup's textures. `load.firstFramePipelines` and the `first-frame` progress report count the same pipelines, and the list holds up to 512 of them. A start stores one list. After a lost GPU device, or when the page comes back from the browser's back and forward cache, the engine draws again and keeps the list that the start stored. A GPU lost before the first frame leaves the list to the new device.

A first visit has no stored list. A project can ship one with its page: record a pipeline list with `bunx @null3d/cli shaders record --pipelines pipeline-lists.json`, and name it in the Vite plugin's `pipelineList` option ([Ship the first frame's pipelines for a first visit](shader-builds.md#ship-the-first-frames-pipelines-for-a-first-visit)). The file holds a list for each sketch, GPU path, set of fixed shader bits and preset, and the build ships it only when the file is there. A sketch without a list of its own builds each pipeline when its command comes, and never takes another sketch's. A stale, broken or missing list does no harm: the engine skips unknown entries without a message in production, and builds a missing pipeline when its command comes.

On WebGL2, a start also draws one hidden pixel with each program before its first frame, so the driver finishes each shader during the load instead of in the first frames. The hidden draw uses the pipeline's target formats, sample count, blend and write masks, depth and vertex layout. A fence waits between two hidden draws: a frame draws one waiting program, and the next frame waits until that draw's fence has finished before it draws another. Its code is a file of its own, about 2.3 KB after Brotli, which a WebGL2 start downloads after its renderer. It frees its GL objects and stops once the first frame shows. Builds ahead can stall the page, as in Safari on an iPhone. A visit that finds a stall stops them. Once the visits have found that builds ahead stall the page, later visits build and draw nothing ahead, and they download no hidden-draw code. Now and then one visit tries again. WebGPU and its compatibility mode draw no hidden pixels. `?builds=fresh` still draws them, since they warm shaders alone and build no pipeline ahead.

### Fewer shader programs, a faster start

The number of different shader programs in a scene sets the wait of a first visit on a phone. The number of objects does not. A thousand stones of one material share one lit program, and ten materials with WGSL of their own need ten or more.

The browser compiles each program on the device, the first time a visitor comes. Safari compiles them one after another. Chrome compiles several at a time, so the same scene waits for less time there. Fewer programs shorten the wait in every browser.

On an iPhone 18 Pro with Safari, a first visit to the Island demo built 200 pipelines, and the last one ended after about 150 seconds.

A program has a vertex stage, which places the mesh, and a pixel stage, which colors it. The lit pixel stage is the costly one, because it holds the engine's whole lighting code. On WebGPU, Safari compiles a stage that several programs share once. WebGL2 links every pair of stages. On WebGPU in Safari's engine on a MacBook Pro, one more program took:

| What is new in it | Time |
| --- | --- |
| A lit pixel stage that no other program has | 0.45 to 0.51 s |
| Nothing but its blending, depth or culling state | 0 to 4 ms |

On a Mac with an M3 Max, the Island demo's 154 programs at Low took about 38 seconds to build with 93 different pixel stages. With 105, they took about 44 seconds. The pictures stay equal to the byte, or differ in a few pixels by one or two levels on one path.

#### What makes a new program

| In the scene | What it adds |
| --- | --- |
| The material's kind: standard, unlit, or custom | A program for each kind. Sprites, lines, particles and decals are kinds of their own |
| WGSL of your own | A program for each different text. Materials of the same text share it |
| Texture maps | One program for the standard materials without a map, and one for those with any map. Which maps a material has does not matter, apart from the rows below. Unlit materials, sprites, particles and decals split in the same way. A material with `anisotropy` takes the shader with maps |
| A normal map on a mesh with tangents | A program beside that of a mesh without them |
| `bumpMap`, `displacementMap`, `parallax` | A program for each mix |
| `alphaMode: 'mask'` or `'hash'`, and `alphaToCoverage` | A program for each way to cut the surface out |
| `blending: 'weighted'` | A program that writes the weighted layer |
| `transmission`, `diffuseTransmission` | A program for each |
| A clear coat, a sheen, iridescence or anisotropy | One program for all four |
| `subsurfaceRadius` | On High and Ultra, a second program, which draws the light under the surface. On Low and Medium, a program with the lookup, whose code loads the first time such a material draws there |
| `receiveShadows` | While a light casts shadows, a program for the lit objects that take them, and one for those that do not |
| `castShadows` | Depth programs that the solid casters share, and others for cut-out casters, with and without a base color map |
| Rectangle and tube lights | Another program for each standard lit surface of the scene, from the first such light on |
| Skins and morph targets | On WebGL2, a program beside that of a still mesh. WebGPU poses most of them in a compute pass, and they then share the still mesh's program |
| Vertex colors, instance colors and row values | On WebGPU, another vertex stage. A lit surface keeps its pixel stage. On WebGL2, and for unlit surfaces and decals, a whole program |
| Leaf cards that thin out with distance | A program beside that of a mesh without them, in the picture and in the shadows |
| Levels of detail that fade | A program for the fade of each material that has such a level |
| A displacement map, or a vertex offset or a cut-out in your WGSL | Programs of its own for its shadows, and for the depth prepass and motion where they run |
| A post effect | The programs of its passes |
| The quality preset | The passes and effects that it turns on, each with its programs |

These rows multiply. A cut-out material with and without a coat, on objects with and without shadows, needs four programs.

These make no new program:

- Colors, roughness, and every other value that `set` changes. Uniforms of your own are such values.
- The pictures in the textures, and their size.
- More objects, more instances and more materials with the same features.
- Point and spot lights. Every lit program holds their code already, so their number and settings do not count. On WebGPU, the first one adds the compute passes that list the lights ([Pipelines on phones](#pipelines-on-phones)). [Leave out](#leave-out-lighting-that-the-scene-never-uses) the kinds that the scene never uses, which makes each program smaller.
- Blending with `'normal'`, `'additive'` or `'multiply'`, `doubleSided`, and the depth options. They make another pipeline, but it shares its program in the picture. Where one-sided and two-sided objects both cast shadows, the shadows need one more small depth program.

#### What to do

This removes copies of shaders, and no technique of the picture:

- Share materials of one kind, and change values. Give a wall and a roof one set of features, with a color and roughness of their own.
- Tint copies with instance colors or vertex colors, in place of materials with another WGSL.
- Write few custom materials, and give each one uniforms. Five kinds of rock can be one WGSL with five sets of values. Put their pictures in one texture array, and let a uniform choose the layer ([Textures in WGSL](../shaders/surface-functions.md#textures)).
- Give the odd material what its neighbors have. Where the other standard materials have maps, give the one without them a plain white base color map. It then needs no program of its own, on a mesh with texture coordinates. The surface reads its maps in every frame, so do not do this for one that fills the screen. Give the solid objects of one material the same `receiveShadows`.
- Keep a feature to the surfaces that show it. A coat of 0 has the program of a coat.
- Create the lights, materials and effects of the first view in the setup. Their programs then build behind the loading screen, and not while the visitor looks ([Loading screens and warm-up](loading-screens.md#pipelines-and-warm-up)).

#### Count them

- `(await engine.measure(1)).load.firstFramePipelines` gives the pipelines up to the first frame. The canvas holds the same figure in `data-null3d-pipelines-count`.
- `onProgress` reports the stage `'pipelines'` until the scene has settled. Its last `total` counts the later stages' builds too.
- `bunx @null3d/cli bench start` prints the first frame's count of a production build, and its [budget](../cli/null3d.md#bench-start) can fail a build that goes over it.
- A development build warns in the console when one shader of your own has 12 builds or more. It does not count the builds of standard and unlit materials.

The figures count pipelines, and pipelines that differ only in state share a program. So they are the upper limit of the programs. Compare a scene with itself, at the same preset and on the same GPU path.

### One shader, many builds

The GPU compiles a custom shader once for each different way that the scene draws with it. The number grows quickly, because the ways multiply:

- **Material features**: a cut-out, a coat, vertex colors, a level-of-detail fade.
- **Object features**: shadows that fall on the object, and instance colors, which an instance batch has with `colors: true`.
- **The mesh's vertex layout** on WebGPU: which attributes the mesh holds, such as a second UV set or tangents.
- **The pass**: the shadow maps and the depth prepass use builds of their own. On WebGPU, an opaque custom material without a `vertexOffset` shares the prepass's build with the engine's own materials.

One plant shader in an engine demo needed 18 builds. On an iPhone 17, they held the picture still for about 8 seconds. A computer hides this, so a development build counts the builds of each shader. From 12 builds, it warns in the console and says how many layouts, features and passes they come from ([build-times.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/gpu/build-times.ts)).

To need fewer builds:

- Give the meshes that share a shader the same attributes. Export every model of a kind with the same set.
- Give those attributes the same number format too, because a UV set in 32-bit floats and one in 16-bit integers make two layouts. The asset tool keeps floats for a UV set with a value outside 0 to 1, or with triangles too narrow for 16 bits. It keeps floats for vertex colors with a value above 1 too. Store such colors at half strength, and double them again with each copy's instance color.
- Give every batch of a shader `colors: true`, or none. White changes no color. On WebGPU a lit surface shares its pixel stage either way, so this saves vertex stages there, and whole programs on WebGL2. In the demo above, this step alone cut 18 builds to 12.
- Pass a choice as a uniform where both sides cost little, instead of making a second material with another option.
- Keep a cut-out apart from solid parts. The cut-out test on solid parts slows every frame on a phone.
- Build what the first view needs behind the loading screen, and warm up later stages one at a time ([A later loading stage](loading-screens.md#a-later-loading-stage)).

### Leave out lighting that the scene never uses

Each lit material's shader holds the code of every kind of light, and the phone compiles all of it, used or not. Name the kinds that the scene never uses in `createEngine`'s `leaveOut` option ([left-out.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/left-out.ts)):

```ts
const engine = await createEngine({
	canvas,
	sketch,
	leaveOut: ['local_lights', 'area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
});
```

| Name | What the scene then cannot use |
| --- | --- |
| `'local_lights'` | Point and spot lights, those of glTF files among them |
| `'area_lights'` | Rectangular area lights and tube lights |
| `'environment'` | The environment's light |
| `'probes'` | Reflection probes and light probe grids |
| `'screen_light'` | Ambient occlusion, contact shadows, capsule shadows and bounce light |
| `'screen_reflections'` | Screen-space reflections |
| `'shadow_catcher'` | The shadow catcher material |

- A scene that uses none of the kinds it names draws the same picture. The quality preset's own contact shadows and bounce light turn off with `'screen_light'`, so compare the picture at each preset.
- Give `leaveOut: []` to find the kinds. Once the scene first settles, a development build names in the console the kinds that the scene has not used and the list does not name. A page without the option hears nothing. Name only the kinds that no part of the app turns on later.
- A development build throws [E1449](../errors/E1449.md) when the sketch uses a kind that the list names. A production build reports E1449 once in the console and draws without that light.
- The list holds for the engine's whole life, on WebGPU and WebGL2, so no shader builds again while the scene plays.

The engine's first-visit test scene has 10 custom materials in its first view. On WebGPU, with the area lights, the environment, the probes, the screen's light and reflections and the shadow catcher left out, the wait from the setup's end to the first frame fell, on the release that follows 0.3.5:

| Phone and visit | Whole lighting | Left out |
| --- | --- | --- |
| iPhone 17 Pro Max, Safari, first visit | 8.7 s | 7.0 s |
| Pixel 9, Chrome, first visit | 2.1 s | 1.5 s |
| Pixel 9, Chrome, repeat visit | 1.4 s | 0.7 s |
| Galaxy S23, Chrome, first visit | 1.8 s | 1.1 s |
| Galaxy S23, Chrome, repeat visit | 1.1 s | 0.5 s |

A real homepage that uses environment light left out the area lights, the screen's light and the shadow catcher. From opening the page to its first frame, the median of three visits, on the same release:

| Phone and visit | Whole lighting | Left out |
| --- | --- | --- |
| iPhone 17 Pro Max, Safari, first visit | 14.7 s | 13.7 s |
| Pixel 9, Chrome, first visit | 7.6 s | 7.0 s |
| Pixel 9, Chrome, repeat visit | 6.0 s | 5.5 s |

<details>
<summary>Technical details: pipeline builds on phones, and what the stored list saves</summary>

In the engine's warm-up test, a scene of ten pipelines took up to 0.4 seconds to build in Chrome and Safari on a MacBook Pro, and 0.8 seconds on WebGPU in Firefox. The engine's benchmark scenes need 2 to 4 pipelines each.

The demos built these pipelines for their first frame, on a first visit:

| Device | Small demo | Skyway | Island | Creek |
| --- | --- | --- | --- | --- |
| Galaxy S25 | 0.4 s | 1.8 s | 4.1 s | 5.4 s |
| Pixel 9 | 0.9 s | 3.1 s | 6.0 s | 6.7 s |
| Galaxy Tab A9 Plus | 2.8 s | 10.9 s | 23.5 s | failed |
| iPhone 17 | 2.4 s | 11.8 s | 13.1 s | 16.5 s |
| MacBook Pro | 0.1 s | 0.2 s | 0.3 s | 0.7 s |

The phones built 16 to 17, 53 to 55, 61 to 63 and 45 to 46 pipelines for the four demos. A MacBook Pro built 31, 73, 84 and 73 at its higher preset, in a fraction of the time.

On a repeat visit, Safari reused its compiled shaders, and the iPhone 17 built each demo's pipelines in 0.2 seconds or less. In Chrome on Android, the small demo built its pipelines 4 to 5 times faster, and the larger demos built theirs no faster.

Chrome on Android keeps about 2 MB of a site's compiled WebGPU pipelines between visits, and 128 KB on a low-end phone. A computer keeps 6 MB. A scene with many large shaders overflows it, so the engine keeps a list of its own.

The list is kept for each sketch, GPU path, set of the device's shader bits, preset and canvas format. A new release of the site or of the engine keeps it when the null3D Vite plugin builds the site: the plugin names each sketch by its source file. Moving or renaming that file starts a new list, and so does a new file name in a build without the plugin. A list from an older release costs at most some builds that no frame takes. The dev server and a production build store the same list for the same scene and preset. A production build ignores the `?preset=` switch unless the Vite plugin's `urlSwitches` option is on. Without the option, it says so in the console. So compare two lists only when their conditions name the same preset.

A scene that changed since the last start builds some pipelines that no frame takes, and its first frame stores a new list. Before the first frame, the engine also builds in the background the pipelines that the frame's list asks for partway through. Identical pipelines share one build.

These figures run from the setup's end to the first frame:

| Demo and device | Without the list | With the list |
| --- | --- | --- |
| Island, Galaxy S25, first visit | 5.79 s | 3.77 s |
| Island, Galaxy S25, repeat visit | 3.81 s | 1.56 s |
| Skyway, Galaxy S25, repeat visit | 2.29 s | about 1.5 s |
| Creek, Galaxy S25, repeat visit | 4.78 s | about 3.0 s |
| Island, Galaxy Tab A9 Plus, repeat visit | 23.6 s | 8.8 to 11.2 s |

</details>

## Cache for offline play after the first frame

A service worker that caches the build for offline play downloads files of its own. When it starts at the page's load, its downloads share the connection with the start. A worker that caches every file of a large build makes every first visit slower, and every repeat visit too until its cache is complete. On the engine's demo page, a worker that cached every file sent about 1,570 requests and 820 MB over the start's connections.

- Register the service worker once `engine.firstFrame` has resolved.
- Cache only what the game needs: its pages, the start's files and the features that it uses, as [Offline play](offline-play.md) shows ([offline.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/offline.ts)).
- Keep the list small. The call `cache.addAll` keeps nothing until every file of its list has arrived. A visitor who leaves early then starts the list again on the next visit.

## Test a production build

Judge a start only on a production build that a host serves as above. The Vite dev server sends each module as a file of its own, and asks the browser to check every module on each load. Each engine thread loads its own copy of each module. Over the simulated phone connection, the dev server took 27 to 85 seconds to the first frame. The production build took 4.6 to 25.7 seconds.

A phone or tablet that tests the page must trust its certificate. Chrome keeps no file in its cache from a site whose certificate it accepted after a warning. Every load then downloads every file again: a reload of the dev server took 30 seconds instead of 15. Install the certificate's root on the device, as [During development](../getting-started/hosting.md#during-development) shows.

A browser that drives the test must draw WebGPU on the real GPU, or it measures WebGL2 or a software GPU. [Testing your sketch](testing.md#the-browser-and-the-gpu-path) gives the browser setup.

## Measure a start

`engine.measure()` gives the start's times in its `load` figures ([metrics.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/metrics.ts), [Performance guide](performance.md#measure)):

| Figure | What it is |
| --- | --- |
| `load.coreMs` | From the start of `createEngine` until the core was downloaded and compiled |
| `load.probeMs` | From the start of `createEngine` until the probe of the GPU paths finished |
| `load.drawingStart` | When the thread that draws got its WebGPU adapter and device, its shader file, the core and its renderer, in milliseconds from the page's navigation |
| `load.engineStartMs` | How long `createEngine` took, with the setup, and with a calibration before play |
| `load.firstFrameMs` and `load.firstFrameDoneMs` | From the page's navigation until the first frame was submitted, and until the GPU finished it |
| `load.warmUpMs` and `load.firstFramePipelines` | How long the first frame's pipelines took to build, and how many distinct pipelines the GPU built up to and including the first frame |
| `load.firstFrameSkippedDraws` | How many draws the first frame skipped because their pipelines were still building. Each one is an object missing from the first picture. The engine holds the first frame until its pipelines are built, so the figure is 0 |

A timing tool that cannot call `engine.measure()` reads the start from the canvas instead. At each step of the start, the engine writes a [readiness mark](testing.md#readiness-marks). A mark is a data attribute with a fixed name, such as `data-null3d-first-frame`, and a performance mark of the same name.

Each mark holds the step's time from the page's navigation. The marks go from the engine's start through the core, the setup, the texture decodes and uploads, and the pipelines, to the first frame.

`bunx @null3d/cli bench start` reads those marks for you ([The `null3d` command](../cli/null3d.md#bench-start)). It builds your project for production and loads the page cold, in a new browser each time, under a named profile such as `phone-20`: a phone's screen and touch, 20 Mbit/s with 100 ms round trips, and the page's thread 4 times slower. It prints the median of each mark, the first frame's pipelines, and every request's bytes, protocol and compression. With a budget file, it fails when a mark comes too late:

```sh
bunx @null3d/cli bench start --profile phone-20,desktop --budget start-budget.json
```

In the browser's developer tools, pick the Slow 4G profile. Time a first visit with the cache turned off, then a repeat visit with it on:

- In the network panel, check the transferred size of the core's `.wasm` file and of the shader files. A transferred size equal to the size means no compression.
- Check the Protocol column for `h2` or `h3`.
- In each request's timing, a long Queueing or Stalled time means the six connections of HTTP/1.1 are full.
- Look along the waterfall for gaps with nothing downloading, and for downloads that start only when another one ends.
- On a repeat visit, every build file should come from the cache. A `304` answer is a round trip that immutable files avoid.
- In the Performance panel, look for long tasks in the sketch worker before the setup's first message.

Chrome's network throttling does not slow a service worker's own downloads. Its CPU throttling slows the page's thread alone: Chrome refuses it in a worker, and the engine's setup and drawing run in workers. So time the setup's work and the pipeline builds on a real phone, through remote debugging.

### Time a start on an Android phone

Chrome on an Android phone runs the page with the phone's own CPU and GPU. Your computer's Chrome reads its timeline through USB:

1. On the phone, turn on the developer options, then USB debugging in them. Connect the phone to your computer with a USB cable, and allow the computer on the phone.
2. Build the project and serve the build: `bunx vite build`, then `bunx vite preview`. Run `adb reverse tcp:4173 tcp:4173`, so the phone's `localhost:4173` reaches the preview. A page on `localhost` is a secure context, so it gets WebGPU and its threads without a certificate. With the plugin's `https` option on, the preview serves HTTPS, and the phone must trust its certificate ([During development](../getting-started/hosting.md#during-development)).
3. Open `localhost:4173` in Chrome on the phone. On the computer, open `chrome://inspect/#devices` in Chrome, and select **inspect** under the phone's tab.
4. For a cold start, open the Application panel, select **Storage**, then **Clear site data**. That removes the stored pipeline list too. In the Network panel, turn on **Disable cache**. Chrome's own shader cache and the phone's GPU driver keep their compiled shaders, since they belong to the browser and not to the site. So after the first start, each start builds its pipelines from warm caches, as on a Mac ([Time a start fairly](../cli/null3d.md#time-a-start-fairly)). Read those starts as visits by someone whose phone has compiled the page's shaders before.
5. Reload the page. In the Console, read the marks of the start:

```js
Object.fromEntries(
  [...document.querySelector('canvas[data-null3d-engine-start]').attributes]
    .filter((attribute) => attribute.name.startsWith('data-null3d-'))
    .map((attribute) => [attribute.name.slice(12), attribute.value]),
);
```

The Performance panel shows the same marks on its Timings track, as `null3d-first-frame` and the others. Record a reload there to see which thread took the time. Repeat steps 4 and 5 for each cold start.

With `adb reverse`, every download crosses the USB cable from your computer's preview, not the phone's Wi-Fi or mobile network. These steps time the phone's CPU and GPU on a fast link. To time a phone network as well, do one of these:

- In the inspector's Network panel, add a custom throttling profile of 20 Mbit/s down, 5 Mbit/s up and 100 ms of latency, and select it. Chrome applies it to the page and to every worker, as `bench start` applies its profiles, and a worker that a worker starts gets a link of its own at the same rate ([bench start](../cli/null3d.md#bench-start)).
- Serve the build from a host that the phone reaches over its own network, such as a test deploy, and open that address on the phone.

<details>
<summary>Technical details: how the engine's own start is timed</summary>

The engine's repository times its own start with `bun run bench:startup`. It loads the engine's test page cold and warm in Chrome, under the `slow-4g` profile by default. Its profiles are the ones that `bench start` uses, applied by the same code ([profiles.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/bench/profiles.js)). On a phone, only a profile's network applies. It prints the median of each stage, with the drawing thread's device, shader file and renderer.

</details>

## Related pages

- [Hosting and cross-origin isolation](../getting-started/hosting.md): compression, cache headers and the compiled core.
- [Offline play](offline-play.md): the service worker that caches the game's files.
- [Loading screens and warm-up](loading-screens.md): progress, warm-up and the calibration.
- [Quality presets](../concepts/quality-presets.md#the-calibration): the calibration's rules.
- [Phones and tablets](phones.md): networks and repeat visits.
- [Network use](../getting-started/network-use.md): what the engine downloads, and when.
