# D-56: Shader files that load on first use

Status: decided and built. The files of builds that need several features were decided by the coordinator for the owner (ruling C). The shader build's cache of entries follows the owner's priority on build speed. Task: M2-R11.

Summary: A `[first_use.<feature>]` table in the shader manifest gives a feature's templates and bits files of their own, which a page downloads on the feature's first use, and a build that needs several features goes into files for that set. A start shader file takes 17.7 to 19.4 KB after Brotli, against 27.6 to 30.0 KB with every build in it. Full-screen passes and passes whose output others read keep to what they had until their pipelines are built, and a production build holds one copy of each shader file.

## Question

Every M2 feature adds templates or permutation bits to the shader files that a page downloads at its start ([D-13](D-13-shader-variants.md)). So a page that never draws a sprite, a line or a skinned mesh still downloads their builds. It also parses them before its first frame. How do a feature's shader builds reach only the pages that use the feature? And what must a feature's passes do while its builds are on the way?

## Rule

- A feature that a page does not use adds nothing to its start ([D-14](D-14-js-budget.md), the chunk rule for M2). That holds for its shader builds as for its code.
- The copy of the opaque scene color is a feature of its own, `color_copy`, apart from the transparent-material builds that read it. The steps that sample the frame before read it: glass, screen-space reflections, and the bounce light that a preset draws. A page whose preset draws that light downloads the copy during its start, while it draws no glass. A page that draws glass downloads the material builds. Neither pays for the other's file. The start does not preload the copy's file or the ambient occlusion one when the preset's ray count is above zero, because that count alone does not mean the light draws: it also needs the scene color stored in HDR, no light probe grid and no debug view, so a preload keyed on the count would fetch both files on the 8-bit path that never draws it. A page that draws the light fetches them at its first frame instead, which costs one round trip.
- Each shader file of a feature that loads on first use stays within its limits after Brotli, after gzip and uncompressed. The owner sets them, and D-14 records them.
- No frame draws a feature half done. A pass whose pipelines wait for their file must not leave the canvas without a frame. And no pass may draw vertices that another pass has not written yet.
- The image tests draw the same images on all three tiers.
- The thread that draws allocates nothing per frame in steady state.

## Data

All sizes are after Brotli at quality 11, after gzip at level 9, and uncompressed. They are from the engine test page's production build. `bun run build` prints them in units of 1,024 bytes. The feature files' sizes are from the merge of main at 62add54f, with morph targets. There, each WebGL2 stage is written from its own entry point ("Builds that differ in one stage" below). The limits of a first-use file at that commit were 24 KB after Brotli, 224 KB after gzip and 1,536 KB uncompressed.

### The start

Main is at 7f272ddd here, as `bun run build:check-size` built it. That size report has no gzip column.

| What a page downloads at its start | Main | This record |
| --- | --- | --- |
| Each start shader file, after Brotli | 27.6 to 30.0 KB | 17.7 to 19.4 KB |
| Each start shader file, after gzip | not measured | 109.2 to 214.6 KB |
| Each start shader file, uncompressed | 1,840 to 3,597 KB | 846 to 1,368 KB |
| A pipelined page's start, after Brotli | 113.1 KB | 104.6 KB |
| A pipelined page's start, after gzip | 529 KB, with M2-R14's columns on main | 311.6 KB |
| A pipelined page's start, uncompressed | 3,871 KB | 1,652 KB |

A page parses less than half the shader text of main before its first frame. With main's ambient occlusion, M2-R14's gzip budget for the start, 448 KB, holds only with this record's grouping.

### The files that load on first use

Each feature has one file for each GPU path and each value of the device's fixed bits that its builds vary in. A page downloads one of them, the first time it uses the feature.

| Feature | Files | Brotli | gzip | Uncompressed | What it holds |
| --- | --- | --- | --- | --- | --- |
| `skinning` | 12 | 14.6 to 18.2 KB | 129.1 to 207.3 KB | 896 to 1,271 KB | The skinning pass, and every SKIN build of the mesh templates and the shadow pass, with MORPH or without |
| `morph` | 8 | 14.4 to 16.3 KB | 115.9 to 171.4 KB | 910 to 1,042 KB | The WebGL2 MORPH builds without SKIN ([D-51](D-51-morph-targets.md)). WebGPU morphs in the skinning pass and has none |
| `lines` | 6 | 5.8 to 7.8 KB | 6.7 to 9.0 KB | 33 to 44 KB | The `line` and `line_lit` templates ([D-46](D-46-wide-lines.md)) |
| `sprites` | 6 | 3.1 to 4.9 KB | 3.7 to 5.8 KB | 33 to 48 KB | The `sprite` and `sprite_map` templates ([D-37](D-37-sprites.md)) |
| `bloom` | 4 | 4.7 to 5.1 KB | 5.5 to 6.0 KB | 31 to 35 KB | Bloom's steps, and the final pass's BLOOM builds ([D-21](D-21-effect-chain.md)) |
| `ao` | 2 | 2.9 to 3.2 KB | 3.4 to 3.6 KB | 17 to 23 KB | Ambient occlusion's depth, horizon and denoise steps |
| `color_copy` | 4 | 0.7 to 0.8 KB | 0.8 to 0.9 KB | 1.8 to 2.1 KB | The copy of the opaque scene color that glass, screen-space reflections and the preset's bounce light sample |
| `background` | 4 | 1.0 to 2.2 KB | 1.1 to 2.5 KB | 3 to 7 KB | The texture background |
| `texcoords` | 6 | 1.5 to 3.9 KB | 1.8 to 4.4 KB | 5 to 21 KB | The engine's own test template, which only test pages use |

The largest after Brotli and uncompressed is the skinning file for WebGL2 with the draw index, the 8-bit path and half precision. It takes 76% of the Brotli limit, 80% of the gzip limit and 83% of the uncompressed one. The largest after gzip is the skinning file for WebGPU with the 8-bit path and half precision, at 93% of that limit.

Limits in the start budget's proportions, 80 KB after gzip and 576 KB uncompressed, were rejected. The skinning files take more than twice that, though they take two thirds of the Brotli limit. Shader text compresses far better than code. A start shader file is about 70 times smaller after Brotli, and the engine's code 3 to 4 times. So the owner gives each first-use file limits on the scale of one start shader file.

### Builds that differ in one stage

The MORPH bit (M2-C5) changes only the vertex shader of the WebGL2 mesh templates and the shadow pass. `ALPHA_MASK` and `RECEIVE_SHADOWS` change only the fragment shader. A module writes a stage's text once when builds share it. But the translator, naga, writes every function and named constant of the module into each stage. That includes those that only the other stage calls. It also numbers local names across the whole module. So a function that only the vertex shader of a MORPH build calls renames the fragment shader's locals, as `k_1` becomes `k_4`. Builds that differ in one stage then share neither stage's text.

So the build writes each GLSL stage from a copy of the module that holds only that stage's entry point and what it uses. It also drops the constants that the text no longer names. A bit that changes only one stage then leaves the other stage's text as it is. The builds, the programs that WebGL2 links and the GPU's work stay the same. The test "a bit that changes only the vertex shader leaves the fragment shader as it is" checks it on a small shader.

On the merge of main at 62add54f, each WebGL2 skinning file held 70 builds: the SKIN builds, and the builds with both SKIN and MORPH. The draw index, the 8-bit path and half precision are fixed for each file, and no build varies in the count of morph targets. The material bits multiply the rest:

| Template | Bits that vary in the file | SKIN builds | SKIN and MORPH builds |
| --- | --- | --- | --- |
| `lit` | `VERTEX_COLOR`, `ALPHA_MASK`, `RECEIVE_SHADOWS` | 8 | 8 |
| `standard_maps` | the same and `VERTEX_TANGENT` | 16 | 16 |
| `unlit` and `unlit_map` | `VERTEX_COLOR`, `ALPHA_MASK` | 4 each | 4 each |
| `shadow_depth` | `CASTER_OFFSET` | 2 | 2 |
| `outline_mask` | `OUTLINE_VISIBLE` | 2 | none |

From one module for both stages, the 70 builds took 107 texts, and no fragment shader of a SKIN build matched its SKIN and MORPH twin's. With each stage from its own entry point, they take 60 texts: 25 vertex shaders and 35 fragment shaders. One module for both stages took the skinning file past two of the limits at that commit:

| Largest WebGL2 skinning file | Brotli | gzip | Uncompressed |
| --- | --- | --- | --- |
| Without morph targets | 16.1 KB | 199.4 KB | 1,325 KB |
| With the MORPH builds, one module for both stages | 20.0 KB | 428.2 KB | 2,865 KB |
| With the MORPH builds, each stage from its own entry point | 18.2 KB | 179.0 KB | 1,271 KB |
| The limits at that commit | 24 KB | 224 KB | 1,536 KB |

Every file of WebGL2 shrinks with each stage from its own entry point, the start's too:

| Largest WebGL2 file on that merge, one module to each stage's own entry point | Brotli | gzip | Uncompressed |
| --- | --- | --- | --- |
| Start file | 19.2 to 18.1 KB | 216.1 to 160.6 KB | 1,390 to 1,034 KB |
| Morph file | 17.0 to 16.3 KB | 217.5 to 171.4 KB | 1,399 to 1,042 KB |
| A pipelined page's start | 106.7 KB, the same | 314.8 to 270.5 KB | 1,680 to 1,324 KB |

So a page parses a WebGL2 start of 1,324 KB, against 1,680 KB from one module for both stages.

Two other ways were weighed:

- Fewer builds, with the bits as uniforms or loop bounds. The morph loop already runs to each vertex's count of entries. So a SKIN build could morph a mesh without targets in zero steps. But every skinned vertex would read a morph attribute and branch, and every skinned draw would bind two more textures. The SKIN builds without MORPH are the ones that every skinned character draws with. The same holds for skinning in the MORPH builds. Joining them would give each vertex work that the separate builds do not. And the file would still hold every material bit.
- Fragment shaders shared with the start file. Every fragment shader of the skinning and morph files is also in the start file of the same device. So a feature's file could name it there. That would take each of those files to about 250 KB uncompressed. But the loader would need to resolve such names. The files fit without it, so it is not done.

### Copies in a production build

Vite bundles each worker on its own. So a module that two bundles load with `import()` becomes a file in each. Review finding R8-09 measured this: a production build wrote each shader file twice, for the page's renderer and for the render worker. A fresh project held 24 such files of 1.7 to 3.4 MB, about 60 MB in all. The two copies differed in 2 bytes.

So the shader build writes each device module as plain JavaScript. The main module imports it by its address: `new URL('./shaders-wgsl.js', import.meta.url)`. The null3D plugin keeps such a module from becoming a `data:` address. A bundler copies a file that an address names once, however many bundles name it. It does the same for the core's glue.

| Engine test page's production build | Shader files | Their size | Every file, without source maps |
| --- | --- | --- | --- |
| Two copies, with this record's grouping | 100 | 51.7 MB | 55.0 MB |
| One copy of each | 50 | 26.5 MB | 29.8 MB |

`bun run test:packages --keep` builds a fresh Vite project from the packed packages. The review measured 65 MB in 70 files there, about 60 MB of it in 24 shader files. With one copy of each, its `dist/` holds 30 MB in 103 files. Of that, 26.5 MB is in 50 shader files: one copy of each start file and of each feature's files.

### A feature turned on during play

These are the bloom switch test's figures, in Chrome 154 on a Mac's GPU. Bloom's file downloads and its pipelines build, while the frames keep the final pass without bloom:

| Tier | Frames until bloom drew | Milliseconds | Longest frame interval across the change, 99th percentile | Skipped draws |
| --- | --- | --- | --- | --- |
| WebGPU | 4 to 11 | 64 to 180 | 16.67 ms | 0 |
| Compatibility mode | 2 | 98 to 295 | 88.7 ms, from the move to HDR color that bloom needs there, as D-21 measured | 0 |
| WebGL2 | 3 to 4 | 63 | 16.67 to 21.0 ms | 0 |

The ranges span runs with a Mac idle and runs beside other test suites. With bloom's builds in the start file, D-21 measured 3 frames and 46 to 48 ms.

The skinning test adds skinned meshes during play, on all three tiers. No frame skips a draw across the change, and the page downloads the skinning file once. The frame after the change matches the same scene whose meshes stand from the start, within 0.2% of the pixels.

## Options

| Option | The start | When a feature first runs | Cost |
| --- | --- | --- | --- |
| A: every build in the start files (D-13) | Grows with every feature | Nothing to wait for | Every page pays for every feature, and parses it before its first frame |
| B: a file for each feature, which the shader manifest declares | Only the builds that every scene can use | One download, of 1 to 16 KB, then the pipelines build | Each feature's passes must wait for their pipelines without a gap in the frame |
| C: a file for each template | Each template the page draws is a request | As B | Many requests at the start, each with its round trip: every scene draws several templates |
| D: WGSL text and a translator in the page | The translator, about 844 KB after Brotli | Translate, then build | Far over the budget, as D-13 found |

## Decision

Option B.

### How a feature declares its shader file

A table in the shader manifest, `crates/null3d-shaders/shaders.toml`, names a feature and what loads with it:

```toml
[first_use.lines]
shaders = ["line", "line_lit"]

[first_use.skinning]
shaders = ["skin"]
bits = ["SKIN"]
```

- `shaders` lists templates whose every build belongs to the feature.
- `bits` lists permutation bits that a device does not fix. Every build of any template with one of them needs the feature. Examples are the final pass's BLOOM builds and every template's SKIN builds.
- A build needs the feature of its template and the feature of each of its bits that a table names. A build that needs no feature stays in the start files. One that needs one feature goes into that feature's files. One that needs several goes into files of their own ([Builds that need several features](#builds-that-need-several-features)).

Each feature gets a file, such as `generated/shaders-skinning-wgsl.js`, for each value of the device's fixed bits that its builds vary in. Then `DeviceShaderSet` loads one the first time a pipeline asks for one of its builds. It adds the file's builds to the variants that the backends hold. Meanwhile the pipeline waits, as a custom material's pipeline waits for its shader. Before the first frame, the frame waits with it. After it, frames go on, and the pipeline's draws draw nothing until it is built. On WebGPU, a compute pipeline whose file has not arrived waits in the same way.

### Draw once built

A draw that waits for its pipeline draws nothing. That is right for an object of its own, such as a sprite batch or a line batch. It appears once it is built, as a texture appears once its texels arrive. It is wrong in three cases. There, the passes keep to what they had until every pipeline they need is built. `PipelineCache::built` says when. It compares the frame that created a pipeline with the newest frame drawn with every pipeline built.

- A full-screen pass. A final pass whose pipeline waits leaves the canvas without its frame. So the frame graph keeps the final pass without bloom until bloom's steps and the final pass's BLOOM build are built. Ambient occlusion's steps write a target that the opaque pass reads. So the frame graph adds the steps only once their pipelines are built, and only then does the opaque pass read their result. The depth prepass that they read runs once every opaque object has its pipelines for it.
- A pass whose output another pass reads. On WebGPU the skinning pass writes the vertices that the shadow, prepass, opaque and transparent passes draw. A draw before the skinning pass first runs would read vertices that it has not written. So `SkinnedGate` leaves skinned objects out of every layout until their pipelines are built: the skinning pass's, and every one that draws them. The layouts still ask for those pipelines, so the file loads and they build. Then the layouts take the skinned objects in. The main pass, the depth prepass, the shadow passes and the transparent pass show them in the same frame. On WebGL2, each pass skins in its own vertex shader with the SKIN builds. The same gate keeps those passes in step. Morph targets (M2-C5, [D-51](D-51-morph-targets.md)) go through the same gate. On WebGPU the skinning pass morphs them, so a morphed object waits for the skinning pass's pipeline. On WebGL2 each pass morphs in its vertex shader with the MORPH builds, which `[first_use.morph]` puts into files of their own.
- A setting that swaps the builds of every opaque object, such as contact shadows and bounce light, which add the depth prepass, or the fades between levels. The objects would vanish while the file loads. So the layouts ask for the new pipelines, and the objects and the prepass keep the old ones until all of them are built (`switches.rs`). An object whose new file never loads keeps the old build for good.

Before the first frame no case waits: that frame waits for every pipeline.

### What stays in the start files

- The mesh templates without SKIN: `lit`, `standard_maps`, `unlit` and `unlit_map`. Every scene draws with them, and custom materials build on `lit`.
- The shadow pass, the culling pass, light clustering and the mip levels, which most scenes run.
- The final pass without BLOOM.
- The opaque pass's reading of ambient occlusion. It is a branch on the frame's settings in the mesh templates, not a bit, as color grading is in the final pass.
- Color grading and the vignette. Their code is a branch on the final pass's settings, not a permutation bit. It adds 0.1 to 0.3 KB after Brotli, and 2.2 to 2.5 KB uncompressed, to each start shader file. That is the difference between the files built with it and without it. A file of its own would need a bit on the final pass. That bit would double the pass's builds in every start file, at about 2 KB after Brotli. And a page that turns grading on would show ungraded frames until the file arrived and the pipeline built. The code that reads grading tables already loads on first use (`page-lut.js`, D-14).

### Loading everything up front

Decided by the owner: a game can have every shader it needs before play starts, and fetch nothing during play.

- `createEngine({ preload: ['skinning', 'bloom', 'lines'] })` names features by their tables' names. The page checks each name against the generated `shader-features.ts`, which holds no shader text, and throws E1421 for one it does not know. The thread that draws starts each listed file's download beside the start's file, and the renderer starts once all have arrived. So the first frame comes after them, and no listed file downloads during play.
- On the 8-bit path, bloom moves the scene to HDR color, and its pipelines ask for builds without the tone mapping bit. Preloading bloom there also loads the start's builds and bloom's builds without that bit.
- Loaders and calls that know a feature is coming ask for its file at once, through `ShaderPreloads` (`scene/shader-preloads.ts`). A glTF file with skins asks for skinning as soon as it is parsed, while its textures decode. One with morph targets on meshes without skins asks for morph. WebGPU morphs in the skinning pass and has no morph file. So there the thread that draws loads skinning's file for morph, from the preload list or from the scene. The first sprite or line batch, a texture background, and `post.set` with bloom or ambient occlusion ask for theirs. The request travels to the thread that draws with the images and custom materials' shaders, and that thread loads the file at once. A model that the setup adds is then in the first frame, which waits for its pipelines. One that comes during play appears once its pipelines are built.
- A preloaded file's shaders start to build as soon as it arrives where that can spare the feature's first objects a compile during play. Before the first frame, that frame waits for them.
  - WebGL2 compiles a program once a pipeline asks for it, as WebGPU builds a pipeline. A file holds a build for each mix of its features, for the passes as well as for the objects, and the first frame would wait for those that nothing draws with.
  - Sprites, lines, decals, the backgrounds and the physical sky's tables have a few builds in a file. On WebGL2 they compile once the first frame is on the screen, where the browser compiles in the background, so the first ones that a sketch adds during play draw at once. A background needs this most: it replaces the one before it at once, so frames that waited for its program would show the plain background color.
  - WebGL2 leaves out every build of a shader of the scene's objects, whether it shades the objects, casts their shadows or marks them. Such a shader has a build for each mix of a material's features, spread over the files of features and of their mixes: 32 programs for `row_values`, 24 for `area_lights` and 8 for `bump`, and 2 for each mix of cards, the fade and alpha to coverage. A scene draws with a few of them, and the first frame would wait for all of them. The frame that first draws one starts its compile, or `scene.warmUp()` before that. The one build of particles with a map compiles when its file arrives. Such a system draws nothing until its map is live, so its first draw often comes after the first frame's other programs compiled together, and on a phone without background compiles it held that frame for a compile of its own. An earlier form of the rule left out only a shader with more than 2 builds in the file. On the first-visit page (`bench/research/first-visit`), which preloads `bump`, `row_values` and `sprites`, that form took the start from 91 programs and 7.05 MB of GLSL to 44 programs and 1.96 MB, counted in Chrome on a Mac; the scene uses 31 programs either way.
    - Creek at Medium was counted in Chrome on a Mac, with background compiles turned off, as its route played. A wrapper of the WebGL calls on the thread that draws counted the programs. At bbc067294, a main commit with the earlier form, it linked 105 programs and drew with 40 of them. With this rule, at the commit that records this count, it linked 56 and drew with the same 40.
    - The programs linked but never drawn fell from 65 to 16. The earlier form compiled ahead every build of a shader with 1 or 2 builds in its file, and Creek draws with none of them.
    - The 16 are full-screen passes. That rule still compiled every pass ahead, because a scene may turn one on at any frame. The passes wait for their pipelines now: a late pass joins the frame once its pipelines are built, so no frame lacks a picture. The background's passes do not wait so, and compile right after the first frame.
    - Five are builds of the final pass for other mixes of its effects. Three are the ambient occlusion's depth, horizon and denoise passes. Two are the bounce light's trace and denoise passes, and two are the screen-space reflections' depth reduction and trace. Two are passes of the light probes, a filter and a half-size step. One is the environment's sky pass, and one copies a texture's layers.
    - Each pipeline draws with the program of its own build, so the programs drawn are the same on both commits. A build that reads an input its meshes lack draws differently from the build without it: a vertex color build reads white through an interpolated value, which GLSL does not promise to be exact, and a row values build told that its draw brought none drew Creek's waterfall up to 22 levels apart.
    - A held frame of Creek at Medium on WebGL2, with the camera and the time fixed, is the same on both commits in every pixel.
  - WebGPU creates the shader modules of a feature's passes, such as bloom's, which their pipelines then share. It does so only until the first frame has drawn. That frame lets go of the modules that no pipeline took, and nothing would let go of a later one. In a file that arrives after that frame, a pass makes its module with its pipeline. WebGPU also builds the pipelines of the skinning pass and of occlusion culling, at any time. A render pipeline also needs the targets, the vertex format and the state of the objects that draw with it. Only the scene gives those, so `scene.warmUp()` builds them, as for any material.
  - WebGPU creates no module ahead for a shader that draws the scene's objects, from any feature's file. Such a shader has a build for each mix of a material's features, and a scene draws with a few of them. Each living module costs the GPU process the memory of its parsed code. The repair of 8 December for Safari's memory (#777) let go of unused modules once, at the first frame, so those of a later file stayed. Skinning's and morph targets' builds vary in every material bit. On the merge of main at 62add54f, each device's WebGPU skinning file held 34 to 39 builds, its WebGL2 one 70, and its morph file 34. A scene's materials draw with a few of them, so the preload compiles none of them, and `scene.warmUp()` builds the ones the scene uses.
- The cost was measured on a Mac in Chrome, with the preload test's scene. It started 5 times with the list of skinning, bloom and lines, and 5 times without, on the dev server. With the list, the first frame came at a median of 1,247 ms on WebGL2, against 1,176 ms without. On WebGPU it came at 1,207 ms, against 1,149 ms. So the list adds about 60 to 70 ms to the start. When the sketch then turned the three features on, WebGL2 skipped no draw in 5 runs of 5. WebGPU skipped 1 draw in each run, the line batch's first frame while its pipeline built.
- `ShaderPreloads.needAll` takes a list of features. M2-B5's list of what each asset needs, which the asset tool will record, can feed it.
- Bundling every feature into the start's file is not the default: it would grow every page's start, also the pages that never use a feature. A preload list puts the cost on the games that ask for it.

### Limits and copies

- Each file of a feature that loads on first use has its own limits (`FIRST_USE_SHADER_BUDGET` in `tools/lib/size-report.ts`, recorded in D-14). The size report lists each such file in a section of its own, and no start counts it.
- One copy of each shader file serves every bundle of a build, as "Copies in a production build" says.
- Each device module writes once each paragraph that several of its sources share. So a file that loads on first use is about a third of the size that it would have without the sharing, uncompressed ([D-13](D-13-shader-variants.md#paragraphs-that-sources-share)).
- A page that imports the engine but draws nothing still gets the files. Vite emits each worker and each address while it transforms the page's module, before it drops unused code. That needs the add-on and package work of [D-52](D-52-intent-parity.md), and is open.
- The engine's own test template, `texcoords`, loads on first use too, so no page downloads it. That settles review findings R7-04 and R5-16.

## Builds that need several features

**Question.** A build can need two features that load on first use, such as a SKIN build with `ALPHA_HASH`. In the files of one of its features, chosen by its lowest bit or by a table that claims such builds (`claims_shared_builds`, [D-82](D-82-transparency-parity.md)), it reaches pages that do not use its other feature. Displacement (M2-J4) has bit 26, above most features' bits. Its builds with skinning, morph targets, per-instance colors, transmission, alpha to coverage and the alpha hash would go into those features' files. That would grow 96 files of six features by 20% to 30%, about 5 to 6 KB each after Brotli. Every page that uses one of those features would pay it, with displacement or without.

**Rule.** A build needs the feature of its template and the feature of each of its bits that a table names.

- A build that needs no feature stays in the start files.
- A build that needs one feature goes into that feature's files.
- A build that needs several features goes into files of their own for that set of features, such as `shaders-hash-and-skinning-wgsl-half.js`. The file names list the features in alphabetical order, joined by `-and-`. No feature name may hold the word `and`, and the manifest check refuses one.
- A set of features without builds has no files. A set has one file for each value of the device's fixed bits that its builds vary in, as a single feature's files have.
- No table claims the builds of another feature.

**How the engine loads them.** The main shader module's `firstUseFile(shader, permutation)` gives the key of the file that holds a build: its features' names, sorted and joined by `+`, such as `hash+skinning`. A pipeline whose build is missing loads the file of that key, once, and nothing else.

The addresses of the combined files do not sit in the main module. There, 157 hashed file names would grow the renderer that every page loads at its start by about 2 KB after Brotli: 24% for the page's renderer and 18% for the render worker. So the addresses sit in small combination tables ([Combination tables](#combination-tables)). The engine loads a table the first time it needs a combined file. The main module keeps only the keys. Once a page has asked for the own file of each feature of a combined key, the table starts to download beside that file. A combined build then mostly waits for its own file alone. A preload, from `createEngine`'s `preload` list or from the sketch, loads each feature's own file. It also loads each file of several features once the preloads so far have named all of them (`filesFor` in `gpu/device-shaders.ts`). So a page that uses X and Y loads X's file, Y's file and the X and Y file, and no other. The offline file list (D-102) puts a file of several features under each of them, so a game that caches either feature has it.

**Figures.** Measured on the merge of main at 3f8825965, without displacement. The limits of a first-use file at that commit were 32 KB after Brotli, 320 KB after gzip and 1,536 KB uncompressed.

- The rule makes 157 files for 24 sets of features. The largest is the WebGL2 morph and skinning file with the draw index, tone mapping and half precision: 21.1 KB after Brotli, 45.1 KB after gzip and 406 KB uncompressed. That is 66%, 14% and 26% of the limits. The smallest, skinning with the test template, is 2.7 KB after Brotli.
- The sets with the most files are skinning, alpha to coverage, the alpha hash, level fades, transmission and morph targets in pairs and triples, 8 or 12 files each. The cutout shader's sets have 2 or 3 files each.
- No feature's own file grows. These shrink, after Brotli, as their combined builds move out:

| Feature | Files | Change after Brotli | Largest file, one file per feature to files of several features |
| --- | --- | --- | --- |
| `coverage` | 12 | -17% to -19% | 23.1 to 19.0 KB |
| `hash` | 12 | -17% to -19% | 24.0 to 19.8 KB |
| `lod_fade` | 12 | -15% to -19% | 23.4 to 19.8 KB |
| `transmission` | 12 | -10% to -15% | 22.6 to 19.4 KB |
| `skinning` | 12 | 0% to -10.5% | 22.7 to 21.7 KB |
| `cutout` | 3 | -41% to -58% | 9.3 to 3.9 KB |
| `sprites` | 6 | -16% to -24% | 6.4 to 5.4 KB |
| `texcoords` | 6 | 0% to -22% | 4.2 to 3.5 KB |

- The rule adds about 0.4 KB after Brotli to the renderer that every page loads at its start: 5.1% for the page's renderer, 5.0% for the sketch worker's and 3.8% for the render worker. About half is the keys of the combined files: 805 bytes uncompressed for both paths, about 0.2 KB after Brotli. The rest is the loader of the tables, the check that starts a table early, and the preload's choice of files. These cannot move into a file that loads on first use. A preload and the early check must know which combined files exist before any of them loads. Without the keys, a page would have to fetch a table as soon as it used two features, and most pages use bloom and ambient occlusion. It would then download 0.7 to 1.7 KB that it never reads. Each table takes 0.7 KB after Brotli for WebGPU and 1.7 KB for WebGL2 at that commit, and loads only with the first combined file.

**Files that pages fetch.** The demos ran for 12 seconds each in Chrome on a Mac, on the dev server, on both GPU paths. The count is the first-use shader files that each fetched, without the environment generator's. With each build of several features in the file of one of its features, a page fetches one file per feature.

| Page | Features | One file per feature | Files of several features |
| --- | --- | --- | --- |
| Battle comparison: skins and custom materials | 5 to 7 | 5 to 7 | 5 to 7 |
| Look-at: skins and per-instance colors | 5 | 5 | 5 |
| Animated characters | 4 | 4 | 4 |
| Objects, a plain page | 2 | 2 | 2 |
| Instancing | 3 | 3 | 3 |
| Creek: masks, level fades, sprites, transmission | 9 on WebGPU, 8 on WebGL2 | 9 and 8 | 11 and 10 |

Only Creek uses two features whose builds meet. It fetches the files of alpha to coverage with level fades and with sprites, and the WebGL2 or WebGPU table. Battle's count depends on how far its scene got in the 12 seconds. Battle and Creek did not start on the main build that the size check left. So their counts with one file per feature follow from the rule: one file per feature that the branch's run fetched.

**The cost of the table on first use.** Creek asks for the files of alpha to coverage, level fades and cutout in the same frame as the two combined ones. So the table cannot start earlier, and the combined files wait for it. On WebGL2 in three runs, the table took 7, 6 and 112 ms on the dev server. The combined files' last byte came 26, 33 and 0 ms after that of the level fades' file, which holds those builds when each build sits in one feature's file. On WebGPU it came 24, 22 and 16 ms after it. That is at most two frames at 60 Hz, once per page, while the masked plants' pipelines build. The table does not start at a page's first feature file: most pages that use skinning or sprites would then fetch a table that they never read.

### Combination tables

**Question.** A combination table holds one entry for each set of features that builds need together, and one module address for each value of the device's fixed bits. One table per GPU path outgrows the 96 KB cap of a file that loads after the start. The relief materials (M2-J4) add BUMP, DISPLACEMENT and PARALLAX builds, and their combined keys would grow the WebGL2 table to 310,974 bytes uncompressed.

**Rule.** The build writes one table for each GPU path, each value of the half-precision bit and each family of features, such as `shaders-glsl-combos-area-lights-and-bump-half.ts`. A family starts as the key's first feature. It splits by the next feature while its rendered table would pass 64 KB. The main module writes the depth of each split. The loader picks the half or full file by the half bit of the device's fixed bits, and imports the table of the family of the build that it asks for. A preload loads the table of each key that it expects, not every table. The keys stay in the main module, so the early preload check and the offline file list (D-102) need no table.

A table per shader was rejected. A device module file holds the builds that need one set of features, for every template that needs it, so the `lit` and `standard_maps` builds of a key share one file. A table per shader would list the same addresses twice and shrink nothing. The half bit and the family partition the addresses instead.

**Figures.** With the relief materials, the build writes 214 tables. The largest is 34,609 bytes uncompressed and 1,288 after Brotli, against caps of 96 KB and 16 KB. `bun run build:check-size` prints each beside its cap. D-191 gives the matching split of the paragraph tables, and D-190 the tooling change for M2-J4.

## The build compiles only the entries that changed

**Question.** A build that composes and compiles every entry of the manifest on each run, and compares the modules only afterwards, recompiles every entry for one edit. With the manifest's 54 entries, one `.wgsl` edit cost about 8 minutes on a Mac. The modules' cache in `tools/lib/shader-modules.ts` keys on a hash of every WGSL file. So the edit that causes the work changes its key, and that cache cannot help.

**Rule.** The build keys each entry on that entry's own inputs, and reuses the entry's compiled output when they are unchanged:

- the entry's file and source;
- the entry's table in the manifest: its pipelines, its variants, and each variant's defs, permutation bits and targets, as the build names its builds;
- every library module the entry imports, directly or through another module, with the text of each, so a change to a library module reaches exactly the entries that import it;
- the compiler's identity, a hash of the bytes of the compiled `shader-build` program, so a change that alters what the compiler writes misses every entry, and a change that leaves the program identical misses none ([D-248](D-248-shader-cache-compiler-program.md)).

The shared tables, `shaders.ts` and the feature and combination modules, are assembled from the entries' records on every run, which is cheap. An entry that is missing, unreadable or written under another key, or whose dependency's text changed, is a miss, and the entry compiles again. A folder that cannot be read or written costs the next run its work and nothing else.

The cache lives in `~/.cache/null3d/shader-cache/`, and every checkout on the machine shares it. Each folder's `compiler` file records a SHA-256 of the bytes of the compiled `shader-build` program that wrote its entries. A build reads the folder with its program's fingerprint, and the fullest one when several match. A folder that records none takes its fingerprint from the kept program. The source stamp of every compiler source names a new folder and forms CI's keys.

**Data.** All figures are the wall time of `cargo run -p null3d-shaders --bin shader-build -- --root .` on a Mac, with the cargo build warm. The machine was otherwise busy, so the figures carry some load. The manifest held 54 entries in these runs.

| What changed | Entries compiled | Entries reused | Time |
| --- | --- | --- | --- |
| Nothing, cold cache | 54 | 0 | 442.4 s |
| Nothing, warm cache | 0 | 54 | 10.6 s |
| One entry's file, `cull.wgsl`, which the two cull entries share | 2 | 52 | 10.4 s |
| The library module `lib/math.wgsl` | 31 | 23 | 356.0 s |

The 31 entries that import `null3d::math` include the two custom-material templates, which build every variant, so they are the dearest of the 54. The module reaches them through `null3d::lighting` and `null3d::area_lights`, so an edit to `math.wgsl` is the dearest library edit, close to a full build. The 23 entries that do not import it, directly or through another module, stay on disk.

The folder held 499 MB after the cold run, because an entry's record holds the WGSL and the GLSL with reflection of each of its builds. The warm run reads it in 10.6 s. A run with nothing changed does not reach the build at all: the modules' cache answers first. The folder is written once for each compiler stamp, and a later run rewrites only the entries that changed.

The program's fingerprint, measured with 79 entries: the source stamps `380d3d5b…` and `979c3102…` held the identical program `eb2e96fa…`, and the first held all 79 entries. A comment appended to `crates/null3d-gpu/src/drawlist.rs` then compiled 0 entries and reused 79, in 19 s. Changing `timer_mark.wgsl` from `@workgroup_size(1)` to `(2)` compiled 1 entry and reused 78, in 23 s. The generated modules changed for that entry alone.

**Options.**
- Keep the modules' cache alone and rebuild it whenever any WGSL file changes. It costs 442 s for any edit, however small.
- Key one cache entry on the whole manifest, as the modules' cache does. An edit to one shader would still miss every entry, so this saves nothing.
- Key each entry on its own file alone. A change to a shared library module would then serve a stale entry, so this is wrong.
- Name the folder by a stamp of every compiler source. A comment, a test or a layout constant that cannot change one generated WGSL line would then miss all 79 entries: 50 to 70 minutes on a Mac, holding the machine-wide lock.
- Key each entry on its file, its manifest table, the library modules it imports and the compiler program's bytes, as the rule says. This compiles exactly what changed.

**Decision.** Keep a per-entry cache, keyed on the entry's own inputs and the library modules it imports, in a folder that one compiler wrote, chosen by the bytes of its program. A hit skips the composition and the GLSL translation for that entry and reuses its recorded output. `--no-cache`, and `NULL3D_NO_SHADER_CACHE=1`, compile every entry again. The Vite plugin's own shader cache ([D-175](D-175-vite-plugin-shader-cache.md)) uses the same environment variable for the same reason.

**Consequences.**
- `crates/null3d-shaders/src/cache.rs` holds the cache, `crates/null3d-shaders/src/lib.rs` builds each entry through it, and `--cache`, `--stamp` and `--no-cache` reach `shader-build`.
- `tools/lib/shader-modules.ts` passes the folder and the compiler stamp, and turns the cache off for `NULL3D_NO_SHADER_CACHE=1`.
- The build output does not change. A warm run writes the same modules as a cold one, which the tests in `crates/null3d-shaders/tests/cache.rs` and `tests/cli.rs` check.
- [Branches and parallel work](../pull-requests.md#builds) notes the cache and its figures beside the repository's other caches.

## Consequences

- The shader manifest holds a `[first_use.<feature>]` table for each feature that loads on first use, such as `skinning`, `morph`, `lines`, `sprites`, `bloom`, `ao`, `background` and `texcoords`. The manifest's header says how to add one.
- The test "a preload list fetches every feature's shader file before the first frame" turns skinning, bloom and lines on during play. No shader file may download after the first frame. The line batch may skip draws until its pipeline is built, as any new object does.
- The test "a glTF file with skins fetches the skinning file before its model is added" checks the order of the request and the instantiation. It also checks that the first frame shows the model in its pose.
- Two tests check morph's file on WebGL2 and skinning's on WebGPU. The first is "a glTF file with morph targets fetches their shader file before its model is added". The second is "a preload list with morph targets fetches their shader file before the first frame". No shader file may download after the first frame.
- A third test checks E1421.
- [Loading screens](../../docs/guides/loading-screens.md#loading-everything-up-front) tells developers how to load everything up front, and the develop skill gives the option.
- The engine test "a page that uses no feature that loads on first use downloads none of their files" checks every feature's shader files too.
- The engine test "the first use of lines, sprites and background downloads its shader file once" checks those features' files. The bloom switch test checks bloom's file, and the skinning test checks skinning's.
- [Implementation notes](../implementation-notes.md#shader-files-that-load-on-first-use) say how a feature declares its file and which passes keep to the draw-once-built rule.
- D-13 and D-14 point here for the grouping and its figures.
- A feature that adds builds declares its own table:
  - A full-screen pass, such as outlines (M2-F4), declares a table with its templates. Its pass keeps the frame as it was until its pipelines are built, as bloom's and ambient occlusion's do in `FrameGraph::request_pipelines`.
  - A feature with a pass whose output the drawing passes read keeps its objects out of the layouts until their pipelines are built. `SkinnedGate` does so for skinned and morphed objects, which the skinning pass writes on WebGPU.
  - Compute templates, such as GPU occlusion culling's (M2-I1), wait for their file as the skinning pass's does. Such culling keeps the previous frame's results, or none, until its pipelines are built.
