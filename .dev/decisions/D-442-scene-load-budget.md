# D-442: Count a scene's load with the engine's own rules

Status: decided and built. `bunx @null3d/cli assets budget` reports a scene's load by class and for its first view. The engine shares its texture memory rules with it as `@null3d/engine/texture-memory`.

The engine also shares the preset table's rows that decide the depth prepass, occlusion culling and the memory maximum as `@null3d/engine/quality-presets`. On a game's real scene the command reproduces the game's own load table, and every difference has a stated cause. Pages that load the same files measure the command's texture figure to within 4 bytes, on WebGPU and on WebGL2.

Summary: The command counts downloads, GPU and engine memory, pipelines and placed triangles and draws, each by the engine's own code. On the Falmouth venue of Velvet Pool it gives the game's 430 files and 466.9 MiB, and 224.9 MiB for the first view. Its phone texture memory is 483.7 MiB against the game's 483.5 MiB, and a page measures 4 bytes more.

At High on a desktop's WebGPU it counts 55 pipelines for the models' draws, each in the engine's own list of 101. Its engine memory sum is 139 to 218 MiB under the peak of a page that loads the whole scene at once. So a margin under 218 MiB warns.

## Question

How does a tool count what a scene costs to load, so that its figures are what the engine does on each kind of device? How do they stay so when the engine changes?

## Rule

- Each figure comes from the code that the engine runs, shared as a module or read from the engine's key code. A copy of a formula is not allowed, because it drifts from the engine.
- On a real scene, the tool gives the figures of the game's own table where both count the same thing. A stated rule explains each difference.
- The texture figure equals `engine.measure().textures.usedBytes` of a page that loads the same files.

## Data

The scene is the Falmouth venue of the game Velvet Pool, with its scene file made from the game's own registry. The figures compare the command with the game's tool `tools/load-budget.ts falmouth`, on scratch copies of two states of the game. The command ran from branch `feat/assets-budget`.

- The state of the game's load plan, section 3: game commit 7a93e649 with the asset files of assets commit 901dce9, from before the texture caps.
- The current state: the same game commit and tools, with assets commit 5a930050.

| Figure | Command, section 3 state | Game's tool, section 3 state | Command, current | Game's tool, current |
| --- | --- | --- | --- | --- |
| Files and download, whole scene | 430, 466.9 MiB | 430, 466.9 MiB | 430, 367.2 MiB | 430, 367.2 MiB |
| Files and download, first view | 112, 224.9 MiB | 112, 224.9 MiB | 112, 199.0 MiB | 112, 199.0 MiB |
| Phone GPU memory, first view, with the 70 MiB estimate | 483.7 MiB | 483.5 MiB | 395.4 MiB | 395.3 MiB |
| Phone GPU memory, whole scene, with the estimate | 796.8 MiB | 796.6 MiB | 516.3 MiB | 516.1 MiB |
| Desktop (BC) GPU memory, whole scene, with the estimate | 919.2 MiB | not counted | 584.2 MiB | not counted |
| Texture data in engine memory, whole scene, desktop and phone | 849.2 and 726.8 MiB | not counted | 514.2 and 446.3 MiB | not counted |
| Copies that phones keep, first view and whole scene | 413.7 and 726.8 MiB | not counted | 325.4 and 446.3 MiB | not counted |
| Placed triangles and draws, first view | 774,987 in 82 | not counted | 774,987 in 82 | not counted |
| Every level of detail, first view | 1,388,621 in 210 | 1,388,621 in 210 | 1,388,621 in 210 | 1,388,621 in 210 |
| Meshes in engine memory, first view and whole scene | 21.4 and 124.8 MiB | not counted | 21.4 and 124.8 MiB | not counted |
| Engine memory sum, whole scene, desktop and phone | 984.1 and 861.7 MiB | not counted | 649.1 and 581.2 MiB | not counted |
| Pipelines, first view, WebGPU at Medium (main and shadow) | 23 (17 and 6) | 23 (15 and 8 signatures) | 23 (17 and 6) | 23 (15 and 8) |
| Pipelines, whole scene, WebGPU at Medium | 33 (24 and 9) | 37 (22 and 15) | 33 (24 and 9) | 37 (22 and 15) |
| Pipelines, whole scene, WebGPU at High on desktops | 55 (24, 9, 11 prepass and 11 occluders) | not counted | 55 | not counted |
| Pipelines, whole scene, WebGL2 at every preset | 51 (24, 9 and 18 prepass) | not counted | 51 | not counted |

Each class's download, files and phone GPU memory equal the game's figures in both states, except the props class, which is 0.17 MiB higher. That difference is one file, an ETC1S texture with alpha.

On a phone the engine makes it 8-bit ETC2, 349,552 bytes with its ten levels. The game's tool counts every ETC1S file at 4 bits a texel, 174,763 bytes. The engine's whole 4 x 4 blocks at the smallest levels add the last 0.004 MiB.

The game's task that measured its first frame on WebGPU at the Low preset decoded 63 render pipelines. That list came from the branch that fixed the pipeline lists, at a base four commits before this branch's base. Those commits change CI, WebGL2 cluster memory, custom material values and `assets audit`, and none changes pipelines. All 33 of the command's keys for the whole scene are among the 63.

The engine on main now counts every distinct pipeline up to the first frame that draws. With it, at commit 9ecad1ab4, two cold starts of the game again counted 68 pipelines, 63 render and 5 compute. Their lists hold the same 68 rows as the earlier list.

The 17 other rows of a template that a model can take come from the page's own code. They are the cue, the balls, the markers, the probe's stand-ins of the table and lamp, the village lights, and the table rail's coated material.

At High, two cold starts of the same game copy at commit 9ecad1ab4 counted 101 pipelines on WebGPU, in Chrome for Testing on a Mac. They were 89 render and 12 compute, and both lists hold the same rows. The command's 55 keys for that copy's scene are all among them:

| Pass | Engine rows | The command's keys |
| --- | --- | --- |
| Main | 40 | 24 |
| Shadow | 10 | 9 |
| Depth prepass, at the scene's samples | 11 | 11 |
| Occluders, depth alone at one sample | 11 | 11 |
| Sky, bloom, ambient occlusion, final passes, lines, particles, copies and custom materials | 17 | not counted |
| Compute | 12 | not counted |

The prepass and the occluders share their 11 keys. The engine builds each key twice, once for each pass's targets. The 16 main rows and 1 shadow row that the command does not count are the page's own meshes and materials, as at Low. The compute rows add the light clustering's depth fit and occlusion culling's 3 passes to Low's 5.

In the list from the engine 0.1.8 that the game ships, the stove glass's two rows write no depth. A material that a page builds writes depth unless the page turns that off, in 0.1.8 as now. So the likely cause is that under 0.1.8 the glass drew with the file's own blended material, which writes no depth.

Two pages checked the texture figure against the engine itself, one by the builder and one by the reviewer. Each loaded the 92 models and 2 light maps of the section 3 state, placed each model once, and read `engine.measure().textures`. The texture memory budget was above the scene's total, so no level was dropped. Both ran in Chrome for Testing on a Mac's GPU, with the engine of commit cbac18e99, once on each GPU path:

| GPU path | Command | `usedBytes` | Textures that match by format, size and bytes |
| --- | --- | --- | --- |
| WebGPU: ASTC and ETC2 (`astc`) | 762,060,064 | 762,060,068 | 334 of 334 |
| WebGL2: BC7 (`bc7`) | 890,424,736 | 890,424,740 | 334 of 334 |

The builder's page read the figures after each class, and each class equals the command's figure to the byte. The 4 bytes more join the class that loads first, whichever it is. They are the engine's white placeholder texel, a 1 x 1 RGBA8 texture. The engine makes it the first time a material with maps leaves a slot empty.

The reviewer's page also loaded the whole scene with the phone's copies kept, and then without them. The engine's memory reached 1,072 and 1,080 MiB on WebGPU, and 1,187 and 1,188 MiB on WebGL2. With no models it held 10 MiB.

The builder's page measured the engine's WebAssembly memory with `engine.measure().memory.wasmBytes`, without copies, at commit 53af19d43:

| Load | WebGPU (`astc`) | WebGL2 (`bc7`) |
| --- | --- | --- |
| No models, after the first frame | 10,682,368 bytes (10.2 MiB) | 9,240,576 bytes (8.8 MiB) |
| Every model and light map at once | 1,053.5 MiB | 1,123.3 MiB |
| One class at a time, each after the last one's upload | 507.9 MiB | 521.6 MiB |
| The command's sum: texture data, meshes and base | 861.7 MiB | 984.1 MiB |

The command's base is the larger of the two empty pages. Against the pages that load at once, the sum is 191.8 and 218.3 MiB under on WebGPU. On WebGL2 it is 139.2 and 203.9 MiB under. The reviewer's peaks give the larger figures.

The sum leaves out what no model file holds: the scene's tables of objects and instance rows. It also leaves out the buffers that loading takes for a moment, and the gaps between what the allocator holds. WebAssembly memory never shrinks, so the buffers of loading stay in the peak.

Loaded one class at a time, each class's data leaves engine memory after its upload. The next class reuses it, so the peak falls to about half.

A probe then loaded each class alone on a fresh WebGPU page, at commit 9ecad1ab4. It read how far engine memory grew above the class's sum:

| Class | Model files | KTX2 files | Above the sum |
| --- | --- | --- | --- |
| Light maps | none, and 75.0 MiB of light map files | none | 0.1 MiB |
| Room | 17.5 MiB | 98.8 MiB | 45.6 MiB |
| Table | 1.1 MiB | 18.4 MiB | 5.1 MiB |
| Hero props | 13.5 MiB | 14.1 MiB | 32.1 MiB |
| Props | 88.2 MiB | 101.5 MiB | 137.7 MiB |
| Outdoor | 5.3 MiB | 33.5 MiB | 17.9 MiB |

The part grows with the model files' bytes. A fit gives about 1.46 times them plus 11 MiB, and misses the five classes by up to 9 MiB. The classes alone sum to 238.5 MiB, more than the gap of the whole scene at once, as loads at once share some memory. That gap also moved by 65 MiB between two WebGL2 pages of the same scene.

So the command does not count the part. It takes the largest gap measured, 218 MiB, as an uncounted allowance. A margin under the maximum that is smaller than the allowance shows as `warn`, "within the uncounted allowance". The report prints the measured 139 to 218 MiB after its engine memory lines.

The sum fits the default maximum of 1,024 MiB on both paths, with 162.3 MiB left on `astc` and 39.9 MiB on `bc7`. Both margins are under the allowance, so both warn. The measured peaks pass the maximum, and fit the 1,280 MiB that the game's page asks for with the `memory` option.

The depth prepass follows the preset. Falmouth's page turns ambient occlusion on, and its venue has no sun.

On WebGPU, ambient occlusion draws from High, so High draws the prepass with the depth template. That gives 11 prepass pipelines for the whole scene. The sun's contact shadows give the same 11.

On desktops, High also runs occlusion culling, whose occluders take 11 more: 55 in all. Phones and tablets keep occlusion culling off, so they need 44.

WebGL2 draws its prepass on every preset with each draw's own build: 18 prepass pipelines and 51 in all. The probe grid keeps the bounce light off, so no prepass writes its surface term.

## Look

The options draw nothing, so they look the same.

## Decision

The command counts each figure as the engine does, and states each rule in its report and in [the command's docs](../../docs/cli/null3d.md#assets-budget).

- GPU memory is counted per GPU path, the set of compressed formats that a device has: `bc7`, `astc`, `etc2` and `rgba8`. The KTX2 header reader, the choice of format and the byte count are the engine's own. They moved into `packages/engine/textures/`, exported as `@null3d/engine/texture-memory`, and the engine's texture store and KTX2 loader read the same modules.
- A texture is what the engine makes: one for each image and each way that the slots sample it. An image that no slot reads is neither downloaded nor counted.
- Engine memory is its own figure. A KTX2 file's levels and a light map's texels wait there until the upload, and a phone's copy stays there after it. A PNG's or JPEG's data and copy are the browser's decoded image.
- Phones also keep a copy of a texture that the page makes from its own texels, such as the game's cloth and cue maps. The command cannot see how a page makes its textures. So it leaves them out of engine memory and the copies.
- Each model file's meshes count once in engine memory, at their size after decompression. A constant adds the engine's own base, the larger of the two empty pages above.
- The sum of texture data, meshes and base is checked against the page's maximum, for each kind of device on each GPU path that it takes. The maximum is the budget file's `load.memoryMaximumMiB`, or else the preset's `memoryMaximumMiB`, 1,024 MiB on every preset. A first view over it fails, because it loads before the first frame.
- A whole scene over the maximum fails on phones and tablets (`astc` and `etc2`), because they keep the data as copies. On desktops and laptops (`bc7`, `astc` and `rgba8`) it warns, because a page can load the rest in steps. A Mac on WebGPU takes `astc` and keeps no copies, so the rule follows the kind of device, not the path.
- A margin under the maximum that is smaller than the uncounted allowance, 218 MiB, warns. It is never a pass, and it does not fail the run. Only the counted bytes over the maximum fail.
- The budget file's `load.gpuPaths` names the GPU paths that a project supports. A check on another path is reported, and cannot fail the run. A budget file without it supports every path, so a project gives up a kind of device only by naming the paths that it keeps.
- Without a budget file the command only reports. It prints every engine memory line, `rgba8` included, and nothing fails. The `rgba8` path fails the Falmouth first view, at 1,638.3 MiB in the section 3 state and 1,220.3 MiB now, as the engine would stop there.
- Pipeline keys come from the asset tool's key code, which follows the engine core's key. A key is the template, the permutation bits, the vertex format and the draw state. The vertex format holds each attribute's number type.
- The scene file states what no model file holds: the probe grid, the lights' shadows and the effects that the page turns on. It also gives the materials that the page gives each model.
- The command counts the pipelines at a preset on WebGPU and on WebGL2. The engine's preset table and the scene's facts decide where each API draws a depth prepass, as `FrameGraph::depth_prepass` does. The causes are the preset's own prepass, ambient occlusion, contact shadows, the bounce light and screen-space reflections.
- On desktops and laptops, WebGPU also runs occlusion culling where the preset table's `gpuOcclusion` row turns it on: High and Ultra. Its occluders draw the depth template's prepass keys in a pass of depth alone and one sample, so they are pipelines of their own. The WebGPU count holds them there.
- A draw whose depth the prepass draws shades where its depth equals the prepass's. WebGPU's prepass draws with the depth template, and WebGL2's with each draw's own build.
- The preset table's rows that the command reads live in plain JavaScript, `packages/engine/quality/settings.js`, which the engine's table takes them from. Node runs the module as it stands in the asset tool. The asset tool's type check reads it against its declared types, so a row whose values leave its choices fails.
- The placed triangles and draws are the budget figure: what each file's scene draws at full detail, times the placements. A second figure counts every level of detail of each file once, times the placements, as the game's tool does. In the section 3 state the room's lower levels alone hold 574,796 triangles.
- A file that several models name counts in the first view when a model of the first view names it. It counts under the class of the first such model.

Options rejected:

- Rates per codec, as the game's tool counts: 8 bits a texel for UASTC, 4 for ETC1S, four thirds for the mip chain. They give one figure for every device. WebGL2 on a Mac has BC formats alone, so both codecs become BC7 there. The section 3 state's room then takes 288.0 MiB, not 240.0 MiB. The rates also miss an ETC1S file with alpha and a file whose sides are not whole blocks.
- A copy of the engine's formulas in the asset tool. A copy drifts when the engine changes, and the shared module is the engine's own code.
- The phone copies inside the GPU figure. They are other memory, with another limit, and only phones and tablets keep them.
- A whole scene over the maximum as a failure on every path. Without copies, a page that loads in steps reuses the memory: the Falmouth scene peaked at about half its all-at-once figure.
- The copy rule keyed on the GPU path. A Mac on WebGPU takes the `astc` path and keeps no copies, so a whole scene that it can load in steps would fail there.
- Only the paths that a project supports by default. A project would then miss a kind of device without saying so.
- The occluders left out of the count. The game's High list holds 11 of them beside the 11 prepass pipelines.
- A pass for any margin under the maximum. The Falmouth sum passed with 162.3 MiB to spare on `astc`, and the pages that loaded it peaked over the maximum.
- One switch in the scene file for the depth prepass. WebGPU draws it at High for ambient occlusion, so one switch cannot describe both APIs at a preset.
- The memory maximum in the scene file. It is a limit that the page chooses, so the budget file holds it with the other limits.
- A count of the part not counted, from the model files' bytes. The fit holds for one scene on one GPU path, and the figure of a whole scene changes between loads.
- The preset table from the engine's built library. Node cannot run the table's TypeScript as it stands in the asset tool, and the built library exists only in a package.
- Material signatures for pipelines, as the game's tool counts. The engine's key does not change with a material's map roles, emissive color or most extensions. It does change with the vertex format, received shadows and the probe grid. In the section 3 state the signatures give 15 and 8 for the first view, where the keys give 17 and 6.
- Every level of detail as the budget figure. The engine draws one level of a model at a time, so that sum is not what a frame draws.
- A shared file under the first model that names it, in the scene file's order. A first-view file could then fall outside the first view.
- The pipelines of the page's own meshes, post effects and compute passes. No model file holds them, so the tool cannot count them; the report names what it leaves out.

## Consequences

- `packages/cli/src/assets/budget.js` holds the command, registered beside `assets audit` in `packages/cli/src/assets.js`. `shaders.js` gives each draw's keys in the main, shadow, prepass and occluder passes, for each kind of prepass.
- `packages/engine/quality/settings.js` holds the shared rows, exported as `@null3d/engine/quality-presets`. The engine's `presetValue` reads every row with its `settingValue`.
- The engine's code imports `textures/` and `quality/` by relative address, so the engine package ships both folders, and so does the CDN build (`tools/lib/cdn.ts`). A test of the CDN build checks that it carries each folder that the engine's code imports from.
- The budget file of `assets audit` takes `load` limits at the top and in each class, for the first view and the whole scene. Its top `load` also takes `memoryMaximumMiB`.
- [The command's docs](../../docs/cli/null3d.md#assets-budget) and the skill's `references/performance.md` describe the command, which bytes count as GPU memory, and which as engine memory. [Textures](../../docs/api/textures.md) names `@null3d/engine/texture-memory`, and [Quality presets](../../docs/concepts/quality-presets.md#the-depth-prepass) names `@null3d/engine/quality-presets`.
