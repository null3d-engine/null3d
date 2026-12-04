# D-435: A production build lists and counts the same first-frame pipelines as the dev server

Status: decided and built. Task: none.

Summary: The stored pipeline list and `load.firstFramePipelines` now hold the same pipelines, up to and including the first frame that draws. Equal WGSL shares one template in every build, and a start stores one list, even when its GPU is lost. A game's 645 words on the dev server against 926 in production came from a preset switch that its production build ignored, and such a build now says so at start.

## Question

A game on release 0.1.8 stored 645 words of first-frame pipelines on the dev server and 926 in its production build, for the same scene. What made the two differ? And what makes both builds store, and count, the same pipelines?

## Rule

- For one scene, preset and GPU path, the dev server and a production build store equal decoded lists.
- `load.firstFramePipelines` equals the number of pipelines in the stored list, up to the list's limit of 512, and the first-frame progress report carries it.
- A start stores one list. A GPU loss or a restored page after the list is stored leaves it as the start wrote it, and a GPU loss before the first frame leaves the list to the new device.

## Data

A render pipeline takes 10 words of the list and a compute pipeline takes 3.

The game's own stored lists:

| Where | Preset in the list's conditions | Words | Render | Compute | Pipelines |
| --- | --- | --- | --- | --- | --- |
| Dev server | Low | 645 | 63 | 5 | 68 |
| Production preview, opened with `?preset=low` | High | 926 | 89 | 12 | 101 |

A copy of the game on release 0.1.8, at Low through the game's own start option, which every build reads. Every start ran on WebGPU with workers, and every list carries the same conditions:

| Run | Starts | Words | Pipelines | `firstFramePipelines` | Writes of the list |
| --- | --- | --- | --- | --- | --- |
| Dev server | 3 | 645 | 68 | 68 | 1 |
| Production build | 3 | 645 | 68 | 68 | 1 |
| Production build, CPU 4x slower, 20 Mbit/s, 100 ms | 1 | 645 | 68 | 68 | 1 |
| The game's own production build | 2 | 645 in one start; the other failed with E1109 before a frame | 68 | not read | 1 |
| Production build, GPU loss after the start | 1 | 645, then 677 | 68, then 74 | 68 | 2 |

The dev and production lists of each start pair match row for row. After the GPU loss, the new device stored 6 pipelines that the start did not build: four compute passes of the lights' depth and two render pipelines.

The same copy with this change's engine and plugin, packed as the publish job packs them:

| Run | Starts | Words | Pipelines | `firstFramePipelines` | Writes of the list |
| --- | --- | --- | --- | --- | --- |
| Dev server | 2 | 645 | 68 | 68 | 1 |
| Production build | 2 | 645 | 68 | 68 | 1 |
| Production build, `?preset=low` in the address, GPU loss after the start | 1 | 645 | 68 | 68 | 1 |

All five lists match row for row. The start with the switch wrote the warning 258 ms after navigation, naming `preset`. Against release 0.1.8's list, two rows differ in one bit of their pipeline state. This change does not alter how a pipeline's state is made, so the two rows come from the engine's other changes since that release.

The parity test page: five meshes, two of them with materials that one function makes from one WGSL literal, two textures, a point light, and no warm-up:

| GPU path | This change: pipelines in both builds | This change: the count | The count and list end as they were |
| --- | --- | --- | --- |
| WebGPU | 14 (5 render, 9 compute) | 14 | count 4, list 10 |
| WebGL2 | 9 (9 render) | 9 | count 0, list 9 |

With the old template sharing, the production build drew the two materials with two templates and the dev server with one.

How the data was produced: an Apple M3 Max with 14 cores and 36 GB, macOS 26.2, headless Chromium 159 through Playwright, a new profile for each start, at 1280 x 720 and a pixel ratio of 1. Each game run waited for the game's ready mark and 5 s more, then read the stored list, each write of it, and `engine.measure()`. The throttled run set CPU and network limits through the DevTools protocol, as the game's own timing tool does.

The test page's figures come from `tests/image/pipeline-parity.spec.ts`, run in the production build project. The right-hand column undid the list end and the count in a scratch build of this branch. Other checkouts' jobs ran on the machine at the same time.

## Look

The options look the same: the change alters only which pipelines the engine lists and counts.

## Decision

The game's 926 words came from its timing tool. It opened the production page with `?preset=low`. A production build reads the engine's address switches only when the Vite plugin's `urlSwitches` option is on, so that start drew at High. Its stored list says `high`. On the copy, with the preset set through a start option, both builds stored 645 words.

So a production build now writes one console warning at start when the page's address holds engine switches that the build ignores, while the Vite plugin's `urlSwitches` option is unset. The warning names them and the option that reads them. An explicit `urlSwitches: false` ignores the switches without the warning, as the CDN build's production entry does. The switch reader itself names the switches it reads, so the warning never names a game's own setting such as `?mode=`. A game's own setting can share a name with a switch, such as `?view=` or `?fps=`, so the warning only names the switches and does not call the address wrong, and such a game sets the option to false.

Four faults in the engine could also make the two builds, or the list and the count, disagree. This change fixes each:

- A function that makes a material from tagged WGSL unpacks a new compiled value at each call. The dev server shared one template between such values through its hot update key, which names the file and the literal. A production build has no hot update key, so it took a template for each call, and each template builds its own pipelines. The plugin now gives each compiled value a content key in every build: the first 22 characters of the base64url SHA-256 of the value's records and build texts. WGSL that compiles to the same shader shares a template through the key, wherever it comes from.
- A material's builds hold tens of megabytes of text, mostly the same texts again. So the hash takes each text as it is, without joining them, and each text of 1 KB or more once. On the test pages' largest material, 80 MB of JSON, a key takes 35 ms; the JSON of the whole shader, hashed, took 88 ms.
- Compute passes and custom effects share templates by the content key too. Before, each compiled value of theirs took its own template in every build.
- On the dev server the hot update key still carries edits. Only a custom material's WGSL takes a hot update; an edit of a compute pass or an effect reloads the page. A module that runs again after a hot update holds WGSL with a new content key, and it takes its hot update key's templates. New WGSL under a key that no hot update reached takes a template of its own.
- A hot update key names one place: a `.wgsl` file, whatever imports it, or one literal of a script. An edit of a file that several modules import therefore swaps live and reaches all their materials. An edit of a place whose compiled shader another place also holds reloads the page, because a swap would change the other place's materials too. A swap unlinks its templates from the content key of the WGSL before it, so a module that loads later with that WGSL takes templates of its own.
- The list ended at the first frame that the thread that draws replayed. That can be a frame that only uploads the setup's textures, before the frame that draws has built its pipelines. On the test page the list held 10 of the 14 pipelines on WebGPU. The list now ends at the first frame that draws, and holds the pipelines that the upload frames built before it.
- `load.firstFramePipelines` counted only the builds of the first frame that the page showed. WebGL2 links its programs in the earlier frames, so the count read 0 or 1 where the list held 9. The count now comes from the same listing as the list, with the same rule for repeats. It counts past the list's limit of 512, where the list stops.
- The renderer that replaces a lost GPU device, or a renderer started again after a page restore, listed its own first frame and stored the list over the start's. That list holds pipelines that the play built, which the next start then builds before its first frame. A start now stores one list. A renderer that replaces another lists only while the start has stored none, as after a GPU loss during the setup's warm-up.

The `first-frame` progress report carries the count: `{ done, total, unit: 'pipelines' }`, with both figures equal to the count.

Options rejected:

- Read the preset switch in production builds by default. A link would then change how a shipped game runs, which the `urlSwitches` option exists to prevent.
- Share templates through the hot update key in production builds too. The key would put source paths in the bundle, and equal WGSL in two files would still take two templates.
- Keep counting the shown frame's own builds and add a second figure for the list. A page would then have two counts for one start, and the WebGL2 count would stay wrong.
- Let a restarted thread store its list after the start stored one. Its pipelines answer the state of the play at the loss, not the start's first frame.
- Never let a restarted thread store a list. A start whose GPU was lost before its first frame would then store none, and the next visit would build every pipeline after its setup.

## Consequences

- `packages/vite-plugin/src/material-builds.ts` adds the content key to every packed WGSL value, and `hot.ts` reloads the page for a hot update whose WGSL another key shares. The plugin's types carry the optional `key`.
- `packages/engine/src/scene/shader-templates.ts` shares templates by the content key for materials, compute passes and effects. On the dev server it falls back to the hot update key once a hot update reached that key, and a hot update unlinks the key's templates from their content keys.
- `gpu/early-builds.ts` returns the distinct count with the list. `render/scene-renderer.ts` ends the list at the first frame that draws, and the renderers report the count, which `shared/metrics.ts` records.
- `render/draw.ts` gives a restarted renderer the listing only while the start has stored no list.
- `page/switches.ts` names the switches that an address holds and decides a start's switches and warning from the option; `shared/dev.ts` gives the option as the build set it, and `page/engine.ts` warns once.
- `tests/image/pipeline-parity.spec.ts` runs in the production build project and in CI's first production part.
- The readiness marks (D-436) write `load.firstFramePipelines` as the canvas's `data-null3d-pipelines-count`, so that attribute carries the same count.
- The docs pages `guides/start-time`, `api/engine` and `guides/testing`, and the skill's quick reference, describe the count, the list's end and the warning. The testing guide's table of readiness marks gives the count's meaning.
