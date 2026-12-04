# D-442: Count a scene's load with the engine's own rules

Status: decided and built. `bunx @null3d/cli assets budget` reports a scene's load by class and for its first view. The engine shares its texture memory rules with it as `@null3d/engine/texture-memory`. On a game's real scene it reproduces the game's own load table, and every difference has a stated cause. Pages that load the same files measure the command's texture figure to within 4 bytes, on WebGPU and on WebGL2.

Summary: The command counts downloads, GPU and engine memory of the textures, pipelines, and placed triangles and draws, each by the engine's own code. On the Falmouth venue of Velvet Pool it gives the game's 430 files and 466.9 MiB, and 224.9 MiB for the first view. Its phone texture memory is 483.7 MiB against the game's 483.5 MiB. A page that loads the same files measures 4 bytes more.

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
| Pipelines, first view (main and shadow) | 23 (17 and 6) | 23 (15 and 8 signatures) | 23 (17 and 6) | 23 (15 and 8) |
| Pipelines, whole scene | 33 (24 and 9) | 37 (22 and 15) | 33 (24 and 9) | 37 (22 and 15) |

Each class's download, files and phone GPU memory equal the game's figures in both states, except the props class, which is 0.17 MiB higher. That difference is one file, an ETC1S texture with alpha.

On a phone the engine makes it 8-bit ETC2, 349,552 bytes with its ten levels. The game's tool counts every ETC1S file at 4 bits a texel, 174,763 bytes. The engine's whole 4 x 4 blocks at the smallest levels add the last 0.004 MiB.

The game's task that measured its first frame on WebGPU at the Low preset decoded 63 render pipelines. With the engine of this branch's base, all 33 of the command's keys for the whole scene are among them. The 17 other rows of a template that a model can take come from the page's own code. They are the cue, the balls, the markers, the probe's stand-ins of the table and lamp, the village lights, and the table rail's coated material.

In the list from the engine 0.1.8 that the game ships, the stove glass's two rows write no depth. A material that a page builds writes depth unless the page turns that off, in 0.1.8 as now. So the likely cause is that under 0.1.8 the glass drew with the file's own blended material, which writes no depth.

Two pages checked the texture figure against the engine itself, one by the builder and one by the reviewer. Each loaded the 92 models and 2 light maps of the section 3 state, placed each model once, and read `engine.measure().textures`. The texture memory budget was above the scene's total, so no level was dropped. Both ran in Chrome for Testing on a Mac's GPU, with the engine of commit cbac18e99, once on each GPU path:

| GPU path | Command | `usedBytes` | Textures that match by format, size and bytes |
| --- | --- | --- | --- |
| WebGPU: ASTC and ETC2 (`astc`) | 762,060,064 | 762,060,068 | 334 of 334 |
| WebGL2: BC7 (`bc7`) | 890,424,736 | 890,424,740 | 334 of 334 |

The builder's page read the figures after each class, and each class equals the command's figure to the byte. The 4 bytes more join the class that loads first, whichever it is. They are the engine's white placeholder texel, a 1 x 1 RGBA8 texture. The engine makes it the first time a material with maps leaves a slot empty.

The reviewer's page also loaded the whole scene with the phone's copies kept, and then without them. The engine's memory reached 1,072 and 1,080 MiB on WebGPU, and 1,187 and 1,188 MiB on WebGL2. With no models it held 10 MiB.

Each texture's data waits in engine memory until it uploads, and the whole scene loads before its first frame. So the peak is the texture data, 726.8 or 849.2 MiB, with the meshes and the engine's own data, copies or not.

With the WebGL2 depth prepass, the section 3 scene needs 18 prepass pipelines for the whole scene. The depth template's keys would give 11.

## Look

The options draw nothing, so they look the same.

## Decision

The command counts each figure as the engine does, and states each rule in its report and in [the command's docs](../../docs/cli/null3d.md#assets-budget).

- GPU memory is counted per GPU path, the set of compressed formats that a device has: `bc7`, `astc`, `etc2` and `rgba8`. The KTX2 header reader, the choice of format and the byte count are the engine's own. They moved into `packages/engine/textures/`, exported as `@null3d/engine/texture-memory`, and the engine's texture store and KTX2 loader read the same modules.
- A texture is what the engine makes: one for each image and each way that the slots sample it. An image that no slot reads is neither downloaded nor counted.
- Engine memory is its own figure. A KTX2 file's levels and a light map's texels wait there until the upload, and a phone's copy stays there after it. A PNG's or JPEG's data and copy are the browser's decoded image. The report checks the scene's data and copies against the page's maximum, 1,024 MiB by default, where the engine stops with E1109.
- Pipeline keys come from the asset tool's key code, which follows the engine core's key. A key is the template, the permutation bits, the vertex format and the draw state. The vertex format holds each attribute's number type. The scene file states what no model file holds: the probe grid, the shadow lights and the depth prepass. It also gives the materials that the page gives each model.
- With a depth prepass, the keys follow WebGL2's. A draw whose depth the prepass draws shades where its depth equals the prepass's, and its prepass draws with the draw's own build.
- The placed triangles and draws are the budget figure: what each file's scene draws at full detail, times the placements. A second figure counts every level of detail of each file once, times the placements, as the game's tool does. In the section 3 state the room's lower levels alone hold 574,796 triangles.
- A file that several models name counts in the first view when a model of the first view names it. It counts under the class of the first such model.

Options rejected:

- Rates per codec, as the game's tool counts: 8 bits a texel for UASTC, 4 for ETC1S, four thirds for the mip chain. They give one figure for every device. WebGL2 on a Mac has BC formats alone, so both codecs become BC7 there. The section 3 state's room then takes 288.0 MiB, not 240.0 MiB. The rates also miss an ETC1S file with alpha and a file whose sides are not whole blocks.
- A copy of the engine's formulas in the asset tool. A copy drifts when the engine changes, and the shared module is the engine's own code.
- The phone copies inside the GPU figure. They are other memory, with another limit, and only phones and tablets keep them.
- Engine memory past the maximum as a failed limit. The meshes share that memory and the command does not count them, so a figure under the maximum does not show that a page fits.
- Material signatures for pipelines, as the game's tool counts. The engine's key does not change with a material's map roles, emissive color or most extensions. It does change with the vertex format, received shadows and the probe grid. In the section 3 state the signatures give 15 and 8 for the first view, where the keys give 17 and 6.
- Every level of detail as the budget figure. The engine draws one level of a model at a time, so that sum is not what a frame draws.
- A shared file under the first model that names it, in the scene file's order. A first-view file could then fall outside the first view.
- The pipelines of the page's own meshes, post effects and compute passes. No model file holds them, so the tool cannot count them; the report names what it leaves out.

## Consequences

- `packages/cli/src/assets/budget.js` holds the command, registered beside `assets audit` in `packages/cli/src/assets.js`. `shaders.js` gives each draw's keys in the main, shadow and prepass passes.
- The budget file of `assets audit` takes `load` limits at the top and in each class, for the first view and the whole scene.
- [The command's docs](../../docs/cli/null3d.md#assets-budget) and the skill's `references/performance.md` describe the command, which bytes count as GPU memory, and which as engine memory. [Textures](../../docs/api/textures.md) names `@null3d/engine/texture-memory`.
