---
id: guides/shader-builds
title: Ship only the shaders you draw with
summary: "Recording the permutation words that your pages draw with, building only their shader builds, and shipping a subset of the GPU paths."
---

# Ship only the shaders you draw with

Name a list of the shader permutation words that your pages draw with, and a production build copies only their builds. An app that controls its browser frame can also ship one GPU path.

## Build only the shader permutations you draw with

The engine's shader set holds every build of every permutation word, which is thousands of files and gigabytes. A page downloads only the few files that its device needs. A production build still copies every file into its output, and the host stores them all. A list of the words that your pages draw with makes the build copy only the builds of those words.

The list is a text file with one hexadecimal word on each line. A word leaves out the bits that a device fixes when it starts: the draw index and tone mapping in the shader. So one list serves every device. Every recording also lists the shader that scales the picture up to the canvas. It also lists the shaders that fade each object that the page shows between its [levels of detail](../concepts/lod.md). A desktop may never draw with these, but a phone needs them when the frame-budget governor lowers the render scale and the detail. Record the list again after you update the engine. The build keeps each listed word's builds for every value of those bits.

The list belongs to one set of pages. A project that adds a scene records again, because the build compiles only what the list holds. `bun run build` without a list is a full build. The build then warns with the number of files that it copied and their size, and names the command that records a list.

### When to ship the full set

A list holds only the words that a recording saw. An app whose content arrives while it runs cannot record its words, because nobody knows that content at build time. Examples are models that users upload, a catalogue from a CMS, and glTF files from another server. A new model can need a word that no recording saw, and the page that draws it then stops.

Build such an app without a list. The build copies the whole set, and each page still downloads only the files that its device needs.

An app whose content is all in the build can ship a list. Keep the list complete:

- Run `bunx @null3d/cli shaders verify` against the production build with the list. It drives every page on each GPU path and fails when the engine reports a missing word. [Check the production build](#check-the-production-build) shows the command.
- Run your browser tests against the production build with the list too. A missing word leaves the pipeline or pass without its shader, and the engine reports the word. [Record from your browser tests](#record-from-your-browser-tests) shows how the same tests can write the list.
- Record again after you add a feature, a material or a level. The dev server also warns about a word that the list lacks, as [When the list lacks a word](#when-the-list-lacks-a-word) says.

### Record the list

`shaders record` loads your pages in a headless browser and writes the words that their pipelines ask for ([shader-record.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/shader-record.js)). Run it in the project's folder. It starts the project's own Vite dev server:

```sh
bunx @null3d/cli shaders record --page / --live /
```

A project that [`bunx @null3d/cli create`](../cli/null3d.md#create) made has two scripts for this in its `package.json`: `bun run shaders:record` and `bun run shaders:verify`. Both open `/`. For more pages, name every one at the end: `bun run shaders:record --live / --live /level-2.html`.

A held page (`--page`) loads in hold mode at the low, high and ultra quality presets, on WebGPU, in its compatibility mode and on WebGL2. Ultra adds the shaders of MSAA, which the presets below it do not draw with ([Anti-aliasing](../concepts/quality-presets.md#anti-aliasing)). A preset turns on a few bits, and each GPU path lists bits of its own. WebGL2 has the morph targets, and WebGPU has the instance index. A device without full WebGPU draws in compatibility mode, which lacks some of WebGPU's features, so its builds ask for words of their own.

A live page (`--live`) loads at every quality preset on each GPU path, because a page can switch between the presets while it runs, and draws until its word set stops growing. It draws at least fifteen seconds, then until five seconds pass with no new word, and at most sixty seconds. `--live-ms`, `--settle-ms` and `--max-ms` set those times. The recorder presses every button of the page's controls HUD, when it has one, so the words of those states reach the list.

Without either option, the command records `/` both ways. It writes `shader-permutations.txt`, or the file that `--out` names. Add `--pipelines <file>` to write the first-frame pipeline list in the same run ([Ship the first frame's pipelines for a first visit](#ship-the-first-frames-pipelines-for-a-first-visit)). [The `null3d` command](../cli/null3d.md#shaders-record) lists every option.

Some states arrive only after the page has drawn for a while. An idle camera can turn a mesh into a level of detail's fading band. A day and night cycle can change the look. A stage can load after the first frame.

Give such a page a longer `--live-ms`, and a longer `--max-ms`, so the recorder is still drawing when the state arrives.

A state that waits for a visitor's action needs a person or a test. Play it with `--manual`, or drive it from a browser test, as [Record by hand](#record-by-hand) and [Record from your browser tests](#record-from-your-browser-tests) show. A project can also give the recorder its own steps with `--steps <file>`. Such a module's function of `{ page, log, path }` drives the page, so the same steps record and verify its states.

A page that builds more of its scene as the visitor scrolls needs `--scroll`. The recorder then scrolls each live page down to its end, one window's height at a time. After each step, it waits until the page has asked for nothing for half a second. The option `--scroll-dwell <ms>` also rests each step for a state that arrives with time.

So each stage that a scroll reveals has loaded its shaders, and its pipelines have asked for their words.

A game page that starts its engine on a click needs `--live` pages and `--click <selector>`, such as `--click "#play"`. Pages that another server serves take `--base <url>`. That server must serve a development build, because a production build ignores the recording switch. The [existing-websites guide](existing-websites.md#record-the-shader-list) gives the full sequence for a site.

A state that no page reaches during the recording goes into the list by hand. An example is a feature that a visitor turns on later. Add its word with `--extra`, or add a line to the file:

```sh
bunx @null3d/cli shaders record --page / --extra 0x00000010
```

`0x00000010` is the alpha mask bit, for a masked material that a visitor's action shows. A word that you add by hand leaves out the device bits, as the recorded words do.

Each run adds its words to the list that `--out` names, once each, in order. So each level or mode of a game can be recorded in a run of its own into one list. The `--replace` option writes the run's words alone, for a list that starts afresh.

A material whose shaders the list lacks draws nothing, and the console names the missing word or shader file. The shaders of two features together are a file of their own. A list that holds a morphed mesh and a leaf that lets light through still lacks a morphed leaf. So record a page that draws one, on a build of the full set: a build with a shorter list can record no more than its own words.

### Record at setup

A game that creates every material and object variant at setup, hidden, records nearly every word in one load. Its setup creates the objects that later states show, hides them, and awaits `scene.warmUp()`, as [Loading screens](loading-screens.md#a-later-loading-stage) advises. The engine asks for the pipelines of hidden objects too, and each request reaches the recording. So the words are listed even on WebGL2 without `KHR_parallel_shader_compile`, where a warm-up in the setup leaves the hidden objects' compiles until after the first frame ([A later loading stage](loading-screens.md#a-later-loading-stage)). A hidden object with a clear coat added its 16 words to a scene's list, held and live, with or without the warm-up.

A game that loads its levels on demand can add a switch of its own that loads every level at setup, such as `?all-levels`. Record with that switch, such as `--page '/?all-levels'`. Ship the game without it.

### Record by hand

`--manual` opens one page in a browser window on your own screen, with the recording switch. Play through every menu, setting, level and mode that the page offers. Then press Enter in the terminal, and the command adds the words to the list. Ctrl-C asks whether to discard them.

```sh
bunx @null3d/cli shaders record --manual --gpu webgpu --preset low
bunx @null3d/cli shaders record --manual --gpu webgpu --preset medium
bunx @null3d/cli shaders record --manual --gpu webgpu --preset high
bunx @null3d/cli shaders record --manual --gpu webgpu --preset ultra
# Then the same on --gpu webgl2, and on --gpu compat, which caps at medium.
```

Run it on each GPU path at every preset, as the automatic run records a live page. A path and a preset each turn on words of their own. The `--live <path>` option names another page than `/`. A recording covers one load of the page.

A reload or a link to another page starts a new recording, and the command says so. Record each page in a run of its own: each run adds to the list.

### Record from your browser tests

A project's own browser tests already drive its states. `@null3d/cli/shaders` adds the words that a test reached to the list. Open the page with the recording switch, drive it, then save:

```ts
// tests/record-shaders.spec.ts, a Playwright test
import { saveRecordedWords, withRecordingSwitch } from '@null3d/cli/shaders';
import { test } from '@playwright/test';

test('plays the first level', async ({ page }) => {
  await page.goto(withRecordingSwitch('/?gpu=webgl2&preset=low'));
  // ... the steps that play the level ...
  await saveRecordedWords(page, 'shader-permutations.txt');
});
```

The `saveRecordedWords` call ends the page's recording, waits until the engine publishes its words, and adds them to the list. With `{ replace: true }` it writes them alone. The page must run a development build, such as the dev server. A production build ignores the recording switch, unless the plugin's `urlSwitches` option is on.

Run the tests on each GPU path at every preset, as the switches in the address above do for one of them.

The test browser must take the WebGPU path, or the WebGPU words never reach the list. [Testing your sketch](testing.md#the-browser-and-the-gpu-path) gives the setup.

### Ship the first frame's pipelines for a first visit

A repeat visit builds the first frame's pipelines ahead of their commands. The engine keeps a list of them in the browser's storage, with the start's conditions: the GPU path, fixed shader bits, preset and canvas format. A first visit has no stored list. To build its pipelines ahead too, record a pipeline list and ship it with the page.

`shaders record --pipelines <file>` writes the pipeline list in the same run as the shader permutation list. It reads each page's first-frame pipeline list, with the page's sketch and the start's GPU path, fixed shader bits and preset. A start with no stored list uses the list that the file holds for its own sketch and conditions:

```sh
bunx @null3d/cli shaders record --page / --live / --pipelines pipeline-lists.json
```

Name the file in the plugin's options. The path is relative to Vite's root:

```ts
// vite.config.ts
import null3d from '@null3d/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [null3d({ pipelineList: 'pipeline-lists.json' })],
});
```

The build ships the file with the page only when it is there. No build starts a browser, and the dev server ships no list. Every page of the build downloads the whole file, so record the pages whose sketches build many pipelines, and leave small ones out.

The file is JSON with `version` 1 and a `lists` array. Each entry holds its `sketch`, its `conditions` and its `list` of `commands`. A sketch goes by a short hash of its file's path from Vite's root, so record the list again after you move the file. Two addresses of one sketch that differ only in their query share its lists. A command names an engine template by its number, or a custom material's or effect's template by the content key of its shader and its place in that key's group. A list still matches when custom materials finish loading in another order.

A stale, broken or missing list never stops a scene. The engine skips unknown entries without a message in production, and builds a missing pipeline when its command comes. Record the list again after a scene gains a material, a feature or a level.

On WebGL2, a start also draws one hidden pixel with each program before its first frame, so the driver finishes each shader during the load rather than in the first frames ([A fast start](start-time.md#pipelines-on-phones)). Where builds ahead stall the page, such as Safari on an iPhone, the engine builds and draws nothing ahead. WebGPU and its compatibility mode draw no hidden pixels.

### Build with the list

Name the list in the plugin's options ([shader-list.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/shader-list.ts)). The path is relative to Vite's root:

```ts
// vite.config.ts
import null3d from '@null3d/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [null3d({ shaders: { list: 'shader-permutations.txt' } })],
});
```

A production build then copies only the builds of the listed words. A shader file whose builds the list leaves out gives way to one small module that holds no build. A table of shared paragraphs keeps only the paragraphs that the listed builds of the shader set read. The build compiles none of the engine's shaders.

The list narrows your own custom materials, effects and tone curves too. A custom material builds into every variant of the standard material, on both GPU paths. With a list, the build compiles, holds and ships only the variants of the listed words. A set with no listed variant is not written, such as a material's skinned builds where no mesh skins.

A production build writes each set of a custom shader's variants as a file of its own beside the bundle. The bundler never reads these files, so they cost the build no memory of their size. The build prints what it wrote, such as:

```text
null3D: wrote 484 files of custom shader builds, 361 MB: the builds of the 285 permutation words of shader-permutations.txt.
```

An add-on package can ship its custom materials, effects and tone curves already compiled, with every variant, as the null3D add-ons do. A build with a list keeps only the listed variants of each, too. An add-on that ships `.wgsl` files is compiled with your own shaders, for the listed words alone.

The null3D website has about 40 modules of custom materials and a list of 285 words. Narrowing its custom materials to the list cuts its build without a shader cache from 282 s to 117 s. It also cuts its add-ons' compiled materials from 118 MB to 64 MB.

With its list, the website's build peaks at 4.3 GB of memory with no shader cache. With the engine's shader set already cached, it peaks at 4.4 GB. The plugin of release 0.1.8 peaked at 10.6 GB and 7.7 GB for the same build, with the same list.

Two parts of the build make the difference:

- The sets beside the bundle keep the custom shaders' text out of the bundler's memory.
- The engine's shader set streams to disk one file at a time, so the build never holds the whole set. That is most of the difference between the two cases.

The build takes the engine's set from the release asset, or from the folder that `NULL3D_ENGINE_SHADERS` names.

The dev server serves the whole set, so a recording sees every word. It compares each word that a page draws with against the list, as [When the list lacks a word](#when-the-list-lacks-a-word) says.

The build prints what it copied, such as:

```text
null3D: copied 218 shader files, 17 MB: the builds of the 6 permutation words of shader-permutations.txt.
```

A build without a list warns with the size of the whole set, which it copies.

A list names words alone. A listed word keeps its builds in every shader that has one, in the files of features that your pages never use too. The word without any bit set keeps the most, because the engine's own passes and the passes of many features draw with it. Every page draws with it, so a list without `0x00000000` stops the build.

With null3D 0.1.0's shader set, the builds copied these shader files:

| List | Shader files | Size |
| --- | --- | --- |
| None, so the whole set | 7,597 | 4,115 MB |
| The 270 words of null3D's examples | 795 | 257 MB |
| The 6 words of a small scene | 218 | 17 MB |

### When the list lacks a word

A listed word that no shader build of the project holds stops the build, and the message names the word. The builds are those of the engine's set and of the project's own shaders, such as its custom materials and its add-ons' shaders. Such a word comes from a typing mistake, or from a list that another version of the engine recorded. Record the list again.

A page that asks for a word that the list lacks draws without it. A pipeline whose word is missing draws nothing, and an engine pass whose shader is missing does nothing. A later pass that reads a skipped pass's target draws from a blank target, so that part of the scene can be lost. The engine reports the word once and keeps drawing.

Your own custom materials, effects and tone curves work the same way. A build has no variant of theirs for a word outside the list. So a page that draws one of them with an unlisted word gets the engine's message for that word, as for the engine's own shaders. The message names the custom material, such as `custom material 137`.

A shader file that fails to load leaves the pipeline or pass without its shader. The engine warns once and draws without it. When the file holds the shaders that join custom effects, each effect draws a pass of its own instead, and the warning says so.

A table of shared shader paragraphs can also fail to load, and that fault is not a missing word. The browser reports that the module "does not provide an export named ...". This happens to a page that an older version of the plugin built: its modules name a fixed table file. A mixed deploy can then pair that page with a table from another build.

Recording the list again does not fix it. Rebuild the page with this version of the plugin, or purge those files from the host's cache. Each table's name carries a hash of its content, so a current build never asks for an old table.

The engine publishes each missing word on `window.__null3dMissingWords`, and logs it once:

```text
null3D: engine template 7 asks for the permutation word 0x00000010, which the shader list lacks. The engine draws without it. Record the pages again with bunx @null3d/cli shaders record.
```

One missing word has another cause. On WebGL2, a full shader that takes the joints or the weights itself has no build for an animated mesh, and no list can hold one. The message then names the shader and the change that it needs:

```text
null3D: custom material 137 takes the joints or the weights itself, at locations 6 and 7, so WebGL2 has no build of it for an animated mesh, and the mesh stays out of the picture. Take those inputs out of its vertex entry point, and find the instance with find_instance from null3d::mesh, which holds the skin on WebGL2.
```

### Check the production build

`shaders verify` builds your project for production with its shader list, serves the build, and drives each page on each GPU path ([shader-verify.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/shader-verify.js)). It fails when the engine reports a word that the list lacks:

```sh
bunx @null3d/cli shaders verify --live / --live /game.html --steps ./steps.mjs
```

`--base <url>` checks a build that another server holds. Build it with `null3d({ urlSwitches: true })`, so that it reads the check's switches. `--gpu` narrows the paths, and `--click`, `--scroll` and `--steps` drive a page's states.

The command names each missing word, the page and the path. A page that does not load, start or take its drive fails the check too, unless the device lacks that GPU path. Run it in CI before the build ships, with the same list, so a missed word fails there and not in front of a player. [The null3D command](../cli/null3d.md#shaders-verify) lists every option.

The dev server names such a word before a build ships the page. It still draws with the whole set, and with every variant of your own custom shaders. A word of the engine's shaders and a word of your own get the same warning. When a page first draws with a word that the list lacks, the terminal and the browser's console show it:

```text
null3D: /level.html draws with the permutation word 0x00000010, which the shader list shader-permutations.txt lacks. The dev server draws it, but a production build with this list skips the pipeline or pass that asks for the word and reports it. Record the page again with bunx @null3d/cli shaders record, add the word by hand with bunx @null3d/cli shaders record --extra 0x00000010, or check the build with bunx @null3d/cli shaders verify.
```

The terminal shows each word once, until the list changes. The dev server reads the list again after each change, so a word that a new recording adds stops the warning at once. A recording run shows no warning, because it adds its words to the list.

Record again after a scene gains a feature that turns on a new permutation bit.

The file that the asset command writes into a model, `asset.extras.NULL3D_shaders`, names the bits that the model turns on. The list of words that your pages draw with is different: it holds whole words. [Loading screens](loading-screens.md#loading-everything-up-front) describes the model's list.

## Ship a subset of the GPU paths

The engine draws with WebGPU where the browser offers it, and with WebGL2 everywhere else ([GPU tiers and backends](../concepts/backends.md)). A production build copies the shaders of both paths, so a host or a desktop app stores both. Most of that is the WebGL2 half: GLSL text is about nine tenths of the shader set's bytes.

A deployment that knows which paths its devices offer can ship a subset of them. An Electron app ships Chromium, and Chromium draws with WebGPU where the device lets it. A kiosk, a game inside a WebView, and a game that requires Chrome all know the same. Such a build drops the other path's shader files, and its app package holds no WebGL2 shader files.

The build, the app package and the installer get smaller. The download shrinks too, wherever a visitor downloads the whole app. That covers an Electron installer, an archive of the site, and the files that a service worker caches for offline play. A page's own start download does not change, because a page already downloads one path's files.

Ship a subset only when every device that runs the app offers the paths it keeps. A page on a device without WebGPU stops with [E1308](../errors/E1308.md), and the engine cannot fall back. Check the devices and the operating systems that the app ships on, with a run of `navigator.gpu` or `engine.capabilities.tier` on each.

```ts
// vite.config.ts
import null3d from '@null3d/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [null3d({ shaders: { gpuPaths: ['webgpu'] } })],
});
```

The option takes `'webgpu'` and `'webgl2'`, and it must include `'webgpu'`. The shader compiler builds every shader for WebGPU, so a project's own shaders and its add-ons' shaders have no other form. That leaves `['webgpu']` as the one path a build can ship, and leaving the option out ships both.

A build with the option does these things:

- It copies only the WebGPU files of the engine's shader set. The set keeps its module of loader tables, which name the WebGL2 files, so those tables resolve to one empty module instead.
- It compiles your own custom shaders and their materials for WebGPU alone, and drops the WebGL2 sets of a custom material, effect or sky layer.
- It drops the WebGL2 builds of an add-on package's compiled shaders.
- It writes the shipped paths into the engine's marker module, which is how the engine knows its build's choice.

The examples' production build, with the whole set and no list, shows the difference:

| GPU paths that the build ships | Shader files | Size |
| --- | --- | --- |
| Both, the default | 8,689 | 4,118 MB |
| WebGPU alone | 1,967 | 330 MB |

The files that remain of the dropped path are eight stub modules of about 60 bytes. Each stands in for a module that a page would load by name, and a page never reads one on the WebGPU path.

The option combines with `shaders.list`: a build with both copies only the listed words' builds of the shipped path.

The dev server keeps both paths, so you can test the other one with `?gpu=webgl2`. When a page draws with a path that a production build does not ship, the dev server warns. It warns in its terminal and in the browser's console, once for each page.

Test the production build on the shipped path before you ship it. Run your browser tests against it, and check that each page draws. A test that forces the other path with `?gpu=webgl2` fails with E1308, which is the message that a device without WebGPU shows.

The build still holds the JavaScript of both GPU paths, which is a small part of the engine's code. It also holds the engine's own passes' GLSL text, which is in the shared shader module. An add-on that a page loads from a CDN at run time keeps both paths, because the plugin narrows only what the build bundles.

## Related pages

- [The asset pipeline](assets-pipeline.md): the `assets` command, which writes a model's own shader words into its extras.
- [The `null3d` command](../cli/null3d.md#shaders-record): every option of `shaders record` and `shaders verify`.
- [Add null3D to an existing website](existing-websites.md#record-the-shader-list): the full sequence for a site.
- [GPU tiers and backends](../concepts/backends.md): the path that a device draws with.
- [Loading screens and warm-up](loading-screens.md): when a pipeline arrives.
