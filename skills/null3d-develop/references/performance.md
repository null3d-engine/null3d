# Performance in null3D

Measure first, then change one thing, then measure again. Read `guides/performance` and `guides/phones` in the engine docs for the version you use; this file gives the working method.

## Contents

1. Where frame time goes
2. Budgets
3. How to measure
4. Symptoms, causes and fixes
5. Phones and tablets
6. Memory
7. Quality presets, the governor and your own systems
8. Per-frame code that allocates nothing
9. Objects during play
10. Advice written for other engines
11. Start-up and staged loading
12. Caching across visits
13. Reviewing a scene

## 1. Where frame time goes

A frame has three kinds of cost, and each has its own fixes.

| Cost | Where it runs | Grows with | Typical fixes |
| --- | --- | --- | --- |
| Sketch code | Sketch worker | Your `onUpdate` loops, allocations, messages | Typed-array loops, no allocation, fewer messages |
| Engine CPU work | Job workers and the sketch worker | Moving objects, hierarchy depth, animation, culling and light lists on WebGL2 | Static objects, instances, fewer levels, fewer point and spot lights |
| GPU work | GPU | Pixels, shader cost, overdraw, shadow maps, draw buckets, hidden objects, vertices of far meshes | Pixel-ratio cap, presets, cheaper materials, levels of detail, which meshes made in code plan on their own at their first draw, or `mesh.buildLevels()` and `mesh.setLevels`, fewer shadowed lights, `gpuOcclusion` where walls hide many objects, `depthPrepass` for heavy overdraw on WebGPU (section 7) |

On WebGPU, compute passes on the GPU cull the objects and list the lights of each cluster. Clusters are the cells of the view that clustered lighting uses. On WebGL2, the job workers do both on the CPU. So many objects and many point or spot lights cost CPU time on WebGL2, and GPU time on WebGPU. On WebGPU at Medium and above, the slices fit the depth that the surfaces in view span, so a cluster lists fewer lights than on WebGL2. A light that a pixel does not reach adds nothing, so both paths light the scene alike (`concepts/lighting`).

In pipelined mode the render worker draws frame N while the sketch worker computes frame N+1. The slower of the two sets the frame rate. The figures of `engine.measure()` show both.

Sketch code is usually the largest CPU cost, so tune it first. In the S1 benchmark (100,000 boxes that `onUpdate` moves every frame, Chrome, MacBook Pro), the sketch's update took 2.18 ms per frame. The engine's own steps took 0.14 ms on the sketch worker, the render worker 0.15 ms, and 16 job workers 0.45 ms together. The engine docs page `guides/performance` has the full split.

Put performance-sensitive work in Rust. The engine's per-frame loops run in Rust, and your TypeScript is an interface to them: it writes arrays and makes calls. For work that grows with the scene, use the engine's bulk calls, which cover every object in one call. For a loop that no engine call covers, build a Rust WebAssembly module and run it on the job workers with `runTask` (`api/tasks`). A task answers between frames, so a loop that must affect the current frame belongs in the engine's own calls. Keep setup, wiring and page logic in TypeScript.

## 2. Budgets

At 60 frames per second a frame has 16.7 ms. Plan to use at most about 70% of it, because phones slow down when they heat up.

| Target | Frame | Sketch code | Engine CPU (per thread) | GPU |
| --- | --- | --- | --- | --- |
| 60 fps desktop | 16.7 ms | 4 ms | 6 ms | 12 ms |
| 60 fps phone | 16.7 ms | 3 ms | 5 ms | 11 ms |
| 30 fps phone (battery saver) | 33.3 ms | 6 ms | 10 ms | 22 ms |

These numbers are starting points. The engine docs page `guides/performance` holds the measured values for each release.

### Start gates

A start has gates of its own, beside the frame gates. They are hard lines. A first view past one does not meet its budget, and the fix is the scene's.

| Gate | Phone, Low |
| --- | --- |
| First frame from navigation | 20 s at 20 Mbit/s; 22 s at 10 Mbit/s when the first view downloads 10 MiB or less |
| First view's download, its own files only | 20 MiB; 10 MiB at 10 Mbit/s |
| First view's textures on the GPU | 80 MiB; 64 MiB at 10 Mbit/s |
| First frame's pipelines | 24 |
| Placed triangles | 750,000 |
| Draw calls | 200 at most |

A tablet starts at Medium and keeps the 1,008 MiB texture cap. The phone's first-view gates apply to it; the engine has no separate tablet limit.

A desktop starts at High, where the larger texture budget holds the first view. Its pipelines build far faster, so its gate is 10 s on a developer's computer with a GPU of its own. The engine's demos meet it.

The first view's 80 MiB is a share of Low's 256 MiB texture budget. The rest of the scene loads after the first frame in later residency groups. The 24 pipelines are the first frame's count, not the scene's.

Choose the first-view set when you plan the scene, at the mock-up stage, before the final assets are made. A set chosen after the bake is a cut. The props and surfaces that made the mock-up read are already in the atlas.

Splitting them then costs the picture or the schedule. The plan names the first view's models, textures, materials and pipelines, and the later groups take the rest.

`bunx @null3d/cli assets budget` checks a scene file's download, resident textures, pipelines, triangles and draws before the page runs (`cli/null3d`, "assets budget"). It cannot check a time. `bunx @null3d/cli bench start --budget start-budget.json` checks a production build's first-frame time, pipeline count and first-frame bytes (`cli/null3d`, "bench start"). Its `maxFirstFrameBytes` counts every request before the first frame, the engine's files too, so it is larger than the first view's own download. Read the budget model and its rates in `guides/start-time#budget-a-start`.

## 3. How to measure

Time a production build, never a development build. Development builds run checks in every frame. Some read every static object, so a large scene times slower than it ships. Find out which build the page runs before you trust a figure:

| The page comes from | Build |
| --- | --- |
| `bunx vite build` with the null3D plugin, served by `bunx vite preview`; `bunx @null3d/cli bench frames` | Production |
| The CDN build's `lib/index.js` | Production |
| `bunx vite`, the dev server; `bunx @null3d/cli shot` and `test` | Development |
| The CDN build's `lib-dev/index.js` | Development |
| Engine code built without the null3D plugin, by another bundler or with no bundler at all | Development |

To check a page you did not build, call a setter on an object after its `destroy()`. Only a development build throws E1101 (`concepts/handles`). The engine docs pages `getting-started/cdn` and `guides/performance` give the detail.

1. Measure the running page with `await engine.measure(5)`. It returns CPU time per thread and phase, and GPU time where the device has GPU timer queries. It also returns the frame rates, draw calls, uploaded bytes, rebuilds and pipelines. Its `textures` field gives texture memory against the budget.

   The phase `update` is your code, and `commands`, `transforms`, `batches`, `cull`, `record`, `upload` and `replay` are the engine's. The preset is in `engine.mode.preset`.

   In the sketch, `debug.stats(true)` shows the frame rates and CPU time per thread and phase on the canvas. A click on its frame rate opens a card. It shows each thread's time and the GPU's time against the target frame rate, split into your code and the engine's work.

   A line names what holds the frame rate back. It also shows memory and the triangles and objects drawn. `?stats` in the page's address shows it too.
2. Run the repeatable benchmark: `bunx @null3d/cli bench frames --gpu webgpu,webgl2`. It builds the project for production and runs the page 5 times for 30 seconds, each after a warm-up. It prints the median and the spread of CPU time per frame by thread, GPU time and frame rates, and saves each run's phases in `bench.json`. Use it before and after a change, on the same computer.
3. Read numbers in the sketch: `debug.frameStats()` returns the overlay's figures, as means over the last half second. It allocates nothing, so a sketch can read it every frame, for example to log slow frames. A day cycle moves the time with `timeOfDay(hour, {}, day)`, which fills the `day` object of the first call instead of making one.
4. Profile JavaScript in the browser's performance panel. Sketch code runs in the worker named `null3d-sketch`; look there, not on the main thread. With `sketchThread: 'main'` it runs on the main thread.
5. Check the WebGL2 path: add `?gpu=webgl2` to the URL. Phones without WebGPU use this path, and it does more CPU work (culling on job workers).
6. In a production build on WebGPU, `engine.measure()` counts only the triangles of the draws that the CPU issues. The sketch's call of `debug.frameStats()`, or an open stats card, adds the rest. A scene that the GPU culls can then show almost no triangles (`api/stats`).
7. On WebGL2 the engine times the GPU where the browser has `EXT_disjoint_timer_query_webgl2`, as most desktop browsers do. There `gpuMs` covers the whole frame, and `gpuPassMs` is empty. Without timer queries, as on most phones, `gpuMs` is null. Judge the GPU there by the completed rate, `completedFps`, and by `gpuLatencyMs` (`api/stats`).
8. Warm up, keep the page visible and the screen unlocked, and compare runs at the same `refreshHz`. The `guides/performance` page explains each figure and how to measure fairly.

Read three frame rates together:

| Figure | What it counts |
| --- | --- |
| `refreshHz` | The display's refresh rate, as the engine measured it |
| `presentedFps` | Frames the renderer presented. It can look healthy while the GPU falls behind |
| `completedFps` | Frames the GPU finished. The engine tracks every frame |
| `perSecond` | Both rates for each whole second, which show when a long run's rate fell |

The lower of `presentedFps` and `completedFps` is the rate users see. The engine lets at most two frames wait on the GPU. When the GPU is the bottleneck, both rates fall below `refreshHz` together, and `gpuLatencyMs` stays near two frame intervals. When the sketch or the engine's CPU work is the bottleneck, the busiest thread's `cpuMs` is near the frame interval instead.

## 4. Symptoms, causes and fixes

| Symptom in `engine.measure` | Likely cause | Fix |
| --- | --- | --- |
| High "update" time | Heavy sketch code | Loop over typed arrays; move work to `onFixedUpdate` at a lower rate; spread AI over frames |
| Periodic spikes in "update" | Garbage collection | Remove allocations from per-frame code: no `new`, literals or closures; use scratch arrays |
| High "transforms" | Many dynamic objects or deep hierarchies | Make objects static when they rarely move; flatten hierarchies; use instance batches |
| Frame time grows with each skinned character | Many skinned characters | Fewer shadow cascades, since each shadow pass skins the characters again (`guides/performance`). Give far characters a longer pose interval with `animator.setUpdateInterval`, and read `quality.governor.farAnimationInterval` for the value the preset and governor ask for (`api/animation#crowds`). Identical characters do not share poses: each one samples its own |
| High "cull" on WebGL2 | Many objects checked on the CPU | Instances; static batches, which WebGL2 culls 64 rows at a time once they stop changing; static scenery in a world over several grid cells, whose cells out of view are skipped whole (`concepts/culling`); larger static groups; layer masks |
| Objects behind walls or buildings still cost GPU time on WebGL2 | No blocker meshes | Run the asset tool on level geometry so it makes blocker meshes; call `setOccluder(true)` on large custom walls (`concepts/culling`) |
| Low `occludedEntries` on WebGL2 though buildings merged into one mesh per material fill the view | A blocker mesh past 4,096 triangles blocks nothing | Merge by area as well as by material. Below that limit a merged mesh blocks part by part: each connected part by its own distance (`concepts/culling`) |
| High "upload" bytes | Dynamic batches or objects that rarely change | Static batches with `markDirty(start, count)` for the rows that changed |
| On WebGL2, `uploadBytes` far above 4 times `visibleEntries` when only the camera moves | Dynamic batches: every frame uploads each active row's 48-byte matrix, visible or not | Make still batches static, and mark only the changed rows (`guides/performance`) |
| The GPU keeps drawing a scene that holds still, so a phone stays warm | Something changes every frame, or the view cannot blend: bloom, outlines, automatic or local exposure, screen-space reflections, temporal anti-aliasing, volumetric fog, particles, custom effects or materials, a material with `toneMapped: false`, the physical sky, sharpening, or a canvas that keeps its alpha | Stop per-frame changes once nothing moves; a still view without those blends into a sharper picture and stops drawing after about a second (`concepts/post-processing`) |
| `rebuilds` above zero during play, with upload and replay spikes in the same frames | Objects, meshes, materials or batches created, destroyed or changed during play: each such frame rebuilds the draw tables and uploads the matrices of the new and moved batches. On WebGL2 it uploads every matrix | Create during setup; hide and show with `setVisible` and pool with `setActiveCount`, which do not rebuild (`guides/performance`) |
| High "replay" or draw calls | Too many mesh and material combinations | Share materials; keep textures to a few power-of-two sizes, as `bunx @null3d/cli assets optimize` does; merge small static meshes offline |
| GPU time high, CPU low | Pixels or shader cost | Lower `maxPixelRatio`; cheaper materials; fewer shadowed lights; avoid large transparent areas; give smoke and spray a `maxScreenSize` |
| GPU time falls much with `?aa=fxaa`, on a page that asks for MSAA or draws Ultra | MSAA multiplies the cost of light, so it is dear in a heavy scene and almost free in a light one | Leave the preset's FXAA, which every preset below Ultra uses, or make the light cheaper. Keep `antialias: 'msaa'` for wires, fences, railings, thin twigs and text in the scene: FXAA breaks lines thinner than a pixel into dots, more so in motion (`concepts/quality-presets#anti-aliasing`) |
| High "cull" or "record" with many blended objects | Every frame culls and sorts each view's blended objects on the job workers, and on WebGPU writes each visible one's data | Use `alphaMode: 'mask'` for cut-out shapes, which draw with the opaque objects; keep `'blend'` for what must show through; put blended particles in one instance batch with one material, which draws in few calls when nothing crosses it (`concepts/materials`) |
| Hitch when something new appears, or it appears a moment late | A rebuild (`rebuilds` above zero), or a pipeline build (`pipelines` above zero) | Create materials and objects during loading; create a later stage hidden, `await scene.warmUp()`, then show it |
| Hitch while loading during play | Uploads and decoding | Load before play, or stream smaller files; the per-frame upload budget spreads uploads, and `quality.set({ uploadBytesPerFrame })` lowers it |
| 30 frames per second on a 60 Hz display, with the busiest thread's `cpuMs` a little over one refresh | In pipelined mode, a frame that misses one refresh waits for the next | Cut the CPU work below the refresh interval. Or measure `latency: 'low'`: on a warm Galaxy S24+ it showed 40 frames per second where pipelined mode showed 32. On the iPad keep pipelined mode (`guides/performance`) |
| Frame rate drops after a few minutes on a phone | Heat | Aim for 70% of the budget; test 10-minute runs. The governor, which phones and tablets run by default, lowers a sketch's budgets and the render scale in turn, a budget's step first, then the live shadow settings; lighten your own work in `quality.onChange` by `quality.governor.steps` |

## 5. Phones and tablets

- Test on a real phone. Desktop browsers with device emulation do not show phone GPU or heat behavior.
- The first frame's pipeline builds are a phone's largest start cost. They took 1.8 to 5.4 s for 46 to 62 pipelines on a Galaxy S25. A Galaxy Tab A9 Plus took 23.5 s for 63. An iPhone 17 took 11.8 to 16.5 s for the large demos, and a MacBook Pro 0.1 to 0.7 s. Keep the first view's pipelines few (section 11, "A slow first load").
- Many phones run the WebGL2 path (for example Samsung Exynos phones in Chrome 154). Budget for it. On that path, Chrome can draw nothing while it builds programs, so a warm-up can freeze the whole page for seconds. Keep the effects: the presets turn off the costly ones on Low. Build the ones that Low keeps, such as bloom, behind the loading screen (`guides/start-time`).
- On the WebGL2 path, job workers hide objects that sit behind blocker meshes. The asset tool's `assets optimize` gives one to each mesh that encloses space, and checks that it lies inside the mesh. It skips blended, alpha-masked, skinned and flat meshes. To keep a mesh from blocking, put `"occluder": false` in its glTF extras. In the scene, use `instantiate(model, { occluder: false })` or `setOccluder(false)`. Blockers on small props cost job worker time and hide little (`guides/assets-pipeline`).
- The asset tool stores positions in 16,384 steps across each mesh. A mesh that spreads small parts over hundreds of meters, such as a city's buildings merged by material, then moves their corners by centimeters. Put `"quantizePositions": false` in that mesh's glTF extras to keep its positions as floats (`guides/assets-pipeline`).
- Pixel ratio is the largest GPU lever: a ratio of 3 draws 2.25 times the pixels of a ratio of 2. Presets cap it; do not raise the cap on phones.
- Judge detail by its size to the eye, in CSS pixels. A dense screen shows each leaf card and small triangle through more pixels, so a limit in device pixels draws much more there for a gain that few people see. Tiny triangles also cost most with MSAA. Thin dense foliage before you drop an effect, and compare the pictures at full size (`concepts/lod#leaf-cards`). Hand far plants to impostor cards at a height in CSS pixels: `renderHeight: viewRows(ctx)` in `handOverDistance`. A triangle of a few pixels pays for its light two or three times, also behind a depth prepass.
- Dynamic resolution is on by default on phones and tablets, through the governor. When frames run over budget, the engine draws the scene at a lower render scale. The scale goes down to the preset's `minRenderScale`, 0.5 on Low, and to a third in the governor's lowest tier. It then scales the image up to the canvas. Where the mode is FXAA, FXAA smooths the smaller image first, and the scaling sharpens what it gets. Read it in `quality.renderScale`. `quality.set({ minRenderScale: 1 })` turns it off. `minPixelRatio: 1` on `createEngine` stops it at 1 device pixel per CSS pixel instead, also in the lowest tier. A page that caps `maxPixelRatio` below the preset's cap has that floor by default. One value for both `minRenderScale` and `maxRenderScale` fixes the scale (`concepts/quality-presets`). Draw text and interface in HTML over the canvas, which stays sharp.
- Stripes or dashes on stair treads, roof edges, railings or wires on a phone mean that the scene has too few pixels for them. Read `engine.quality` on the page: `pixelRatio * renderScale` below 1 is the cause, and `minPixelRatio: 1` fixes it. If thin lines still break at 1, FXAA missed them: every preset below Ultra draws with FXAA, on every device. Pass `antialias: 'msaa'`, and measure what it costs. Try both with `?min-ratio=1` and `?aa=msaa` (`concepts/quality-presets#thin-geometry-at-a-low-render-scale`).
- The engine starts phones and tablets on lighter presets than desktops. WebGPU's compatibility mode runs at most Medium. The page reads the preset in `engine.mode.preset`, and `?preset=low` fixes one for a test (`concepts/quality-presets`).
- A page that draws different content on a phone or a tablet than on a desktop asks the engine rather than testing screen width again: `readDeviceHints()` reads the page's hints and `deviceKind()` turns them into `'phone'`, `'tablet'` or `'desktop'`, the same answer the preset chooser used at the start.
- Tablets start at Medium, or at Low with 4 GB of memory or less. A warm tablet can run Medium or High below 60 fps. S4 fell to about 45 fps at Medium on an iPad Pro. At Low it held 60 fps after 5 minutes of warm-up. When a steady rate matters more than sharp shadows, pass `preset: 'low'` to `createEngine`.
- After a start that crashed the tab, the engine starts one preset lower, and at Low after two. A phone that ran out of memory shows it in `engine.mode.crashedStarts`.
- Where the GPU refuses a shader of the engine on a WebGPU path that the engine chose (E1309), the next start in the page draws with WebGL2 on a new canvas. Wrap the start in `startWithFallback(canvas, (canvas) => createEngine({ canvas, ... }))`, which does that second start. Show an error text only after it rejects: one shown inside the function stays over the scene of the second start. For later visits the engine keeps one note for the site: at once for a text of the driver's compiler that is known to last, and otherwise after a second failure in another page load, ten minutes or more later. It ends with a new version of the browser or of null3D. `engine.mode.webgpuRefusal` gives the reason. A named `gpu` keeps its path.
- The calibration finds the preset where the engine chooses it, at a game's first run on every device, and we highly recommend it. It waits for the scene to settle, then measures each preset for about a second, twice when it misses by a little, for 6 seconds at most (8 when it must still measure the preset below a clear miss): it climbs while a preset holds the target frame rate, to High at most (Medium in WebGPU's compatibility mode), and steps down from a starting preset that misses. Each kept step must gain 10% more frames; a step that gains less leads on to the next lighter preset, and where none gains, the calibration goes back. Behind the loading screen its target is the full rate, 60 at most, so a phone that slows its display under a still loading screen still calibrates against 60; on a display that truly runs at 30 Hz, a preset holds there where the GPU's work for each frame (from its timer where it has one) and the CPU's work for each frame both fit 60's frame time, and the governor follows the display in play. A calibration that the game calls during play, with its view shown, calibrates against such a display's 30. A desktop starts at High, so it stays there or steps down; Ultra runs only where the page names it. Build the first view and load its textures in the setup, or the calibration measures an empty scene. `engine.mode.presetCheck` shows what it measured once `engine.presetChecked` resolves (`concepts/quality-presets`). A scene that the setup loads is calibrated before play, behind the loading screen. To hide the loading screen before a later calibration ends, await `engine.sceneBuilt`; it resolves without waiting for the calibration, and the preset can still change after it. A later start in the same browser takes the stored result, unless the page has `?check=fresh`. It calibrates again from the stored preset after play kept lasting headroom for 30 s (every setting of the preset on, frames at the target, the GPU's work for each frame within 60% of the frame's time on average, from its timer where it has one, or half of the frames within it on WebGL2; a hitch passes, more than one quarter second in twenty over the line does not), or once the result is 4 weeks old and 5 starts ran it; a run that ends at the same preset doubles both waits, up to 16 times. Never during play, and never for a fixed preset or the player's pick. A preset that the player picks in the game's settings is kept and runs at the next start, and the calibration never overrides it. Fixing a preset with the `preset` option is the developer's choice, for a test, a capture, a saved choice or a design, and runs no calibration.
- A player's preset choice goes through `quality.setPreset`. It waits for the new preset's pipelines behind the last frame, so call it from a menu or a loading screen. The `skippedDraws` figure of `engine.measure()` counts draws that a building pipeline kept from drawing. It stays at 0 when warm-ups come first.
- Shadows: leave `cascades` and `mapSize` out of a light's `shadow` options, so the preset sets them: two cascades of 1,024 texels on Low, for phones. Keep `distance` no longer than the scene needs. Far cascades draw every few frames by preset. On every preset they draw sooner once a caster in them may have moved by a texel of their map, so moving shadows never trail visibly. Fast objects, and swaying materials that give no `setSwaySpeed`, make them draw almost every frame. A pass that writes a caster's displacement map or mask map draws each shadow map that holds the caster again while it runs, up to 12 spot and point light tiles a frame, and so does an animated value that shapes a caster: `displacementScale`, the `opacity`, `alphaCutoff` or UV transform of a masked surface, or a uniform of a custom material that cuts its shadow. The same value again costs nothing. A clock uniform that only colors such a material costs these draws too, so read `frame.time` for its color. A `fn coverage` that reads `frame.time` draws no resting shadow map again, so its shadow stays old: give it the time through a uniform. A custom material with `castsStill: true` keeps its shadow beside such a pass. Leave `castShadows` off such a surface where its shadow does not matter. Set `followMovingCasters: false` to keep their turns where moving objects stay far and small; their shadows then trail by up to the interval less one frame. Raise `farCascadeInterval` to draw them less often, and set `shadowFilter: 3` for cheaper edges. On WebGPU, High and Ultra keep the casters that never move in a second map (`keepStillShadows`), so a cascade draws only the moving ones again. Mark only what moves as `dynamic`. A sun that turns in every frame gives that saving away, and one that moves in steps keeps it. So does a still caster whose row or material changes in every frame. The kept maps take only the memory that the other shadow maps leave of the preset's limit. Cascades of 4,096 texels or a full shadow atlas can cost them, so prefer the preset's `mapSize`. A shadowed spot light draws its casters into one tile of the shadow atlas, and a point light into six. Low and Medium turn point light shadows off and give the atlas fewer tiles, so avoid shadowed point lights on phones.
- Transparent and additive effects covering the screen (smoke, glass) cost the most on phone GPUs.
- A planar reflection draws the scene again, even while its surface is out of sight. Give your own reflection pass `shownBy`, the boxes of the surfaces that show it, and it rests while no camera sees them. The water add-on does this itself. `createTerrain`, or `scene.createGroundCover` for ground of your own, also lets it rest while a hill hides the water. Buildings and trees do not count (`api/render`).
- For a large rock, cliff or ruin drawn as many copies, run the asset tool with `--lod`. It sorts each large level into pieces, and each copy skips the pieces that lie outside the view or face away from the camera (`concepts/lod`). A mesh made in code of 32,768 triangles or more gets the same pieces with its planned levels. A smaller mesh that many copies draw, such as a building kit's walls, gets a piece for each way it faces. It gets them even with levels set by hand, or from a file that holds one copy and the page copies many times. Build such a kit square to its own axes, so its sides face the six ways that the pieces start from. Keep the material single-sided where it can be: a double-sided material keeps the pieces that face away.
- A large model's levels can download apart from it. The asset tool's `--lod --stages` keeps the coarsest level in the file and writes each finer level beside it. The loader draws the coarse level at once and refines it as the rest arrive.
- `--clusters --stages` streams a cluster tree the same way. The file holds the tree's first band, and each later band appends patches below it. The tree refines as the bands arrive.
- The loader also holds back a level that the camera never draws. A phone then saves the downloads that its preset would not show, and fetches the level once the camera comes close.
- `assets.loadGltf(url, { maxLevels })` stops after that many levels, so a page whose camera never shows the finest level downloads none of it (`concepts/lod`).
- Memory is tight: a 4 GB iPad reports a 256 MB largest buffer and closes tabs that use too much. Share materials, destroy textures you no longer need, and load large textures from KTX2 files, which stay compressed on the GPU. Between levels, destroy the old level's copies, then `prefab.destroy()`: the next level reuses the memory (`api/assets`).
- Levels of detail that come as separate files of one texture atlas: optimize them in one run of `bunx @null3d/cli assets optimize`. The run pads the atlas once, around the islands of every level, and writes one texture set. The engine then holds one texture for every model that names a file, and frees it with the last of them. Each level optimized alone gets its own set, and the GPU holds them all (`guides/assets-pipeline` "Models that share a picture", `api/assets` "Textures that models share").
- The examples' shared textures demo (`examples/shared-textures/`) shows the texture memory of three levels with one shared texture, and with one texture per level.
- To hold a scene to a texture budget, a test waits for `engine.texturesResident`. Then it checks `textures.residentBytes` of `engine.measure(1)` against the budget. The field is null when no frame ran during the measurement, as in a hidden tab. Its `kinds` split the used bytes into 2D maps, cube textures and 3D textures, never by material slot (`api/stats`).
- To hold a folder of models to a texture budget before publishing, run `bunx @null3d/cli assets audit <folder> --budget <file.json>`. Its budget file sorts models, loose images and light maps into classes by path globs, each with a largest image side and a byte total. It can also refuse images inside a model, unread images, and pure black in base color maps. It fails a KTX2 image whose padding mark promises a fill but whose space keeps black, and `--fail-black-share` or `--fail-dark-share` gates the rest. The command exits with 1 on a failure (`cli/null3d`, "assets audit").
- To see what a scene costs to load before it runs, list its models in a scene file. Give their copies, the first view, shadows, and the materials that the page gives them. Then run `bunx @null3d/cli assets budget <scene.json> --budget <file.json>`. For each class and the whole scene, it gives the downloads, the textures' GPU memory on each GPU path, the pipelines, and the triangles and draws. Its GPU bytes are the figure that `textures.usedBytes` of `engine.measure()` gives.
- The same report gives the engine memory of a load. It adds the meshes' vertex and index data, and the engine's base of about 10 MiB, to the texture data that waits for its upload. Phones keep the texture data there as copies.
- It checks that sum against the engine's maximum: 1,024 MiB by default. When the `memory` option of `createEngine()` asks for more, up to 4,096, give the same figure as the budget file's `load.memoryMaximumMiB`. A page past the maximum stops with E1109.
- With a budget file, a first view over the maximum fails the command, and so does a whole scene on the phone paths. Elsewhere a whole scene over it warns, as a page can load the rest in steps. Without a budget file the command only reports, and nothing fails.
- The sum leaves out the page's own data and the buffers of loading, which took 139 to 218 MiB more in a measured game scene. A margin under 218 MiB shows as `warn`, never as a pass. Measure such a page's peak with `engine.measure().memory.wasmBytes`.
- `assets budget` counts the pipelines at a preset on WebGPU and on WebGL2. The preset is `--preset`, or the scene file's `preset`. The engine's preset table decides where each API draws a depth prepass, and WebGL2 draws it on every preset.
- From High, WebGPU draws the prepass for the page's ambient occlusion, the sun's contact shadows, or bounce light, which a plain probe grid turns off and one with `liveBounce` keeps. From Medium, it draws it for screen-space reflections. The scene file states these facts of the page: `sunShadows`, `probeGrid` and `post`. Leave `probeGrid` out for a grid with `liveBounce`.
- On desktops and laptops, WebGPU also runs occlusion culling on High and Ultra. Its occluders draw depth in pipelines of their own, one for each prepass depth key, and the WebGPU count holds them. Phones and tablets draw none.
- `assets budget` counts no pipeline of the page's own meshes, post effects or compute passes. The budget file's `load` limits fail the command with exit code 1 (`cli/null3d`, "assets budget").
- 4096 x 4096 textures cost sixteen times the texels of 2048. Give them only to the hero surfaces that the camera comes close to, and keep the set within the preset's `textureMemoryMiB` budget.
- A 4096 texture takes about 21.3 MiB with BC7 or ASTC, so four material sets of three maps take about 256 MiB. A larger `textureMemoryMiB` does not raise the preset's budget: a scene that needs more names Ultra, or the page raises the limit with `raiseLimits`.
- Fixed limits: Low, Medium and High each cap the GPU memory of textures (`textureMemoryMiB`), of meshes (`geometryMemoryMiB`) and of shadow maps (`shadowMemoryMiB`), and the canvas's pixels (`maxPixels`). They are the same in every scene. A page or a sketch can lower one with the setting's name. Ultra has none on desktops. Only the page raises one, with `raiseLimits: { textureMemoryMiB: 1536 }` in `createEngine` or `engine.raiseLimits({ ... })`. That holds on every preset whose own limit is lower, and the preset then no longer promises its speed. So shrink the content first, measure, and raise last. Phones and tablets keep 1,008 MiB of textures all the same. Past a limit the quality drops: coarser mip levels, coarser levels of detail, smaller shadow maps, a lower pixel ratio. So give every large mesh levels of detail. `(await engine.measure(1)).limits` gives each cost as `{ used, asked, limit, cut }`, where `asked` is the cost without the limit. A development build warns once at the first cut of each limit. In a test, check that no `cut` is true at the presets you ship (`concepts/quality-presets` "Fixed limits").
- Texture memory budget: it is 256 MiB on Low, and at most 1,008 MiB on any phone or tablet. Past it, the engine drops up to 3 of the largest mip levels of textures from files (`assets.loadTexture`, glTF). It drops first where no view needs the detail, then from the textures unseen the longest, then from the largest. It loads the levels again from the file once room returns. Textures from `fromImageBitmap` or `fromData` never drop, so keep big ones in files. The phone cap stays under half the memory at which an iPad's tab died (`concepts/quality-presets`).
- Repeat visits: the engine keeps transcoded KTX2 textures and parsed glTF models in its cache of derived data. A repeat visit skips the transcoder, and a repeat load of a model skips its parse. The model's images still decode. Keep data that the sketch generates at load, such as a terrain, in a namespace of the same cache: `assets.cache(name, version)`. A miss costs only the work it saves, so make the data on every miss (`api/assets`, `getting-started/hosting` "Caches between visits").
- The engine's own store reads fastest. A sketch may pass a store of its own to `defineSketch`'s `cache` option, such as `indexedDbCache()` from `@null3d/engine/cache`, or `false` for none (`api/assets`). The glTF worker reaches only the engine's store, so a store of the sketch's own and `false` also keep parsed models out of the cache.
- For comparison runs, fix the refresh rate at 60 Hz and start with a cool, charged device (engine docs `guides/phones`).

## 6. Memory

| Item | Rough cost | How to reduce |
| --- | --- | --- |
| 2048 x 2048 RGBA8 texture with mipmaps | about 22 MB on the GPU | A KTX2 file, 4 to 8 times smaller on the GPU |
| Same texture as ASTC, BC7 or ETC2 | about 3 to 6 MB | Encode with `basisu -mipmap`, or `bunx @null3d/cli assets optimize` |
| 4096 x 4096 RGBA8 texture with mipmaps | about 85.3 MiB on the GPU | A KTX2 file, about 10.7 MiB with ETC2 or 21.3 MiB with ASTC or BC7 |
| 4096 x 4096 KTX2 texture | about 10.7 MiB with ETC2, about 21.3 MiB with ASTC or BC7 | Set `--max-texture-size 4096` for a hero surface only; keep the other maps at 2048 |
| One static object | a few hundred bytes of engine data | Instances for many copies |
| One instance row | About 210 bytes of engine memory, 300 with per-row colors or values (plus 32 bytes of GPU memory), plus your own arrays | Only the columns you need; colors and values only where the batch needs them |
| A new mesh, instance batch, or mesh drawn with a new material, during play | A one-time growth of engine memory in the next frame | Create them during setup; size a batch for its most rows and show fewer with `setActiveCount` |
| Directional light shadows: one map per cascade, 2048 x 2048 at 2 bytes per texel by default | about 8 MB per cascade, 24 MB for the default 3 cascades; up to twice that on High and Ultra on WebGPU, which keep a second map of still casters while all shadow maps stay within 256 MiB (High) | Fewer cascades and a smaller `mapSize` in the light's `shadow` option on phones; `quality.set({ keepStillShadows: false })` |
| Spot and point light shadows: one atlas tile per spot light, six per point light | 1 MB per 512 x 512 tile, 4 MB per 1024 x 1024 tile | The preset sets the tile count and size; fewer shadowed lights |

A scene's engine memory peaks in its first frame, which copies every mesh. E1109 in a first frame means that peak did not fit. Compare `(await engine.measure(5)).memory.wasmBytes` with `engine.mode.memoryMaximumMiB`, once normally and once with `?direct=on` in the address. The direct draw path needs the most. A timing test at start-up can pick it on Apple GPUs in Safari, and in the browsers of iPhone and iPad. Memory does not shrink, so the reading is the peak. The engine keeps the last 8 MiB under the limit for its own small requests. Fix a scene that comes close by sharing meshes and creating fewer, or by lowering a terrain's `maxLevel`, and ask for a larger maximum last.

A texture that waits to upload holds the scene's materials back while the frames fail for memory. If that lasts for 10 seconds of the scene's time, `engine.texturesResident` rejects with E1109. The engine keeps running, and the uploads finish when memory frees. A page that waits for the signal shows the failure instead of waiting for ever.

The engine uploads the first view's textures in frames that draw nothing, until they are on the GPU. The engine resolves `engine.firstFrame` at the first drawn frame. That frame holds a map for every texture of the first view, at the reduced level where the texture is progressive. This holds on a GPU and on a software renderer.

Put the textures that the first view does not need in a later residency group, with `{ group: 'detail' }` on their loads. The first frame does not wait for them, and they upload after it, over frames that draw (`api/engine`, "Residency groups").

A frame still draws when a reflection or bounce pass reads the frame before. It also draws when it holds a probe's first capture or a recapture the page asked for, or when it has temporal anti-aliasing on. A preset with those features uploads around drawn frames.

An `always` probe's own turn does not keep a frame drawing. An upload-only frame can skip that recapture, and its map keeps the last capture until the probe's next turn. The switches `?load-frames=off` and `?load-frames=on` force the behavior in development. Without a switch the engine keeps the upload-only frames on.

The texture stages of `onProgress` report a stage that makes no progress for 30 seconds as stalled, and name the texture that waits. That flag marks a slow or stopped load, not memory exhaustion. E1109 rejects first, after 10 seconds of scene time when every frame fails for memory.

The supported maximum is 1024 MiB. A larger value of the `memory` option, up to 4096 MiB, is a measurement on one device. A software renderer can refuse memory earlier, so test it on the devices that you ship to.

`engine.measure()` reports the engine's WebAssembly memory and the JavaScript heaps in `memory`. In the sketch, `textures.memoryBytes` gives the GPU memory that textures hold. `quality.textureMemory` gives it with the budget and the dropped levels, and `debug.frameStats()` reports them as `textureBytes`, `textureBudgetBytes` and `droppedLevels`.

The number of objects and instance rows one scene can draw depends on the GPU path and the device. On WebGPU every device draws 2,097,152, and a device with larger GPU buffers draws more, up to 8,388,480. On WebGL2 the number follows the largest texture the device allows. It is 1,048,576 at the 2,048 pixels that every WebGL2 device allows, 2,097,152 at 4,096, and at most 8,388,608. For the device the page runs on, `engine.capabilities.maxInstances` gives the number. Past it, the call fails with E1501. With worker threads, engine memory stops at 1 GiB by default, about 5 million rows; past that, the call fails with E1109. The `memory` option of `createEngine` accepts up to 4096 MiB, but 1024 MiB is the supported maximum (`api/engine`). A larger maximum leaves less address space for other engines and WebAssembly modules on the page. Raise it only for a scene that needs it, and test it on the devices that you ship to. In development builds the engine warns once when a scene passes the number that every device of its GPU path draws. That is 2,097,152 on WebGPU and 1,048,576 on WebGL2. The engine picks the GPU path for each device. So test a scene of more than 1,048,576 on both paths, on the devices your users have.

One engine holds up to 1,024 materials, on both GPU paths and on every device, and no option changes it (`api/materials`). A material past it fails with E1501.

A destroyed material holds its place only while an object, a batch, a mesh's level or the override uses it. The place comes back when the last user lets go, with no frame between. So a setup that replaces materials and destroys the old ones never holds both sets. A place freed in `onLateUpdate` comes back when the engine has recorded that frame's draws. `engine.swapScene()` frees the old scene's places before the new setup runs.

A loaded model takes a place for each of its file's materials. A material takes more when its parts differ in vertex colors, flat shading or light maps. With a normal map or a coat normal map, tangents count too. Give objects that look alike one material. `engine.measure()` reports `materials.used` of `materials.capacity`, `debug.frameStats().materials` gives the places in use to the sketch, and development builds warn once at 768.

## 7. Quality presets, the governor and your own systems

The engine starts each device on one of four presets: Low, Medium, High or Ultra (`concepts/quality-presets`). Phones start at Low, tablets at Medium and desktops at High. WebGPU's compatibility mode runs at most Medium. When the page names no preset, every device calibrates at the game's first run: it goes up from its preset while each holds the target frame rate, up to High, steps down from one that misses, and keeps the result until headroom or age calibrates it again.

The preset sets the pixel ratio, the render scale, textures, shadows, effects, occlusion culling, anti-aliasing and the memory maximum. Read the settings from the docs, never from memory. `api/quality` links the full list. It says what each setting takes, and whether it changes during play, only with the preset, or only at the start. `concepts/quality-preset-tables` gives each preset's value.

The presets do not apply the light caps `maxLights` and `maxLightsPerCluster`. A light's own `cascades` and `mapSize`, in its `shadow` options, replace the preset's. The `concepts/quality-presets` page gives the GPU memory that each preset's shadow map and shadow atlas take.

- The sketch reads the preset in `quality.preset`, the heaviest that the GPU path allows in `quality.highest`, and the page in `engine.mode.preset`. Only `quality.setPreset` changes it during play, and it waits for the new preset's pipelines. Call it from a menu or a loading screen. A menu shows the presets above `quality.highest` as unavailable, with the reason.
- `quality.set({ ... })` changes any setting that changes during play, for example from a settings menu, such as `quality.set({ maxPixelRatio: 1.5, fogSlices: 32, depthPrepass: false })`. A setting that changes only with the preset or is fixed at the start, or a value out of range, throws E1213. `createEngine` options replace the presets' values of those, such as `antialias`, `shadowCascades` and `gpuOcclusion`.
- Do not raise the preset of a phone in code. Every device finds its preset at a game's first run by default; give the game a fixed `storageKey`. Once the scene has loaded, the calibration tries other presets for up to 8 seconds. It keeps the last one that held, until the player picks another with `quality.setPreset` (`concepts/quality-presets`). Give the game's quality menu "Automatic" (`quality.setPreset('auto')`, with `quality.choice` as the mark). Build the game's busiest view in the setup, since the calibration measures only that view. A game that opens with a menu passes `calibrateOnCall: true` to `defineSketch` and calls `await quality.calibrate()` with that view on screen. Check each preset that your users can get with `?preset=low` to `?preset=ultra`.

### The governor

The frame-budget governor keeps the frame rate when the scene is too heavy for the device. It is on by default on phones and tablets, and off on desktops, at every preset. A phone slows down as it heats up, so it needs the guard during play. A desktop keeps the picture that the calibration settled on, and drops frames when it gets busy.

- Leave the default unless the user asks for another. For a steady frame rate on every device, put `quality.set({ governor: true })` in the setup.
- The sketch's choice holds while the calibration changes the preset. `quality.setPreset` resets it to the device's default, so if players can switch presets, set it again: `quality.onChange(() => { if (!quality.settings.governor) quality.set({ governor: true }); })`. Keep the test, which stops the handler from calling itself.
- On a desktop nothing hides a heavy scene during play: measure the frame rate there, and cut the cost.

Where it runs, it defends a minimum of 60 frames per second, or the display's rate where that is lower. The minimum never limits the frame rate. A game on a 120 or 144 Hz display can defend the full rate with `createEngine({ targetFps: 'display' })`, at the cost of lighter presets (`concepts/quality-presets`). It judges the frames four times a second, by the slower of the presented and the completed rates. So it also sees a GPU that falls behind while the renderer keeps presenting. A GPU that falls behind also slows the frame callbacks, which read as a slower display. So the target falls only while the GPU keeps up, as on a display that saves power.

The governor steps down when a second of frames averages under 95% of the target rate, such as 57 at 60. It takes one step at a time, from a sketch's budgets and the render scale in turn, a budget's step first, in the order that `concepts/quality-presets#the-frame-budget-governor` lists.

It raises the settings in the reverse order, each after about 5 seconds with time to spare, so quality does not flicker. A step up that falls behind within 30 seconds doubles the wait before the governor tries that setting again, up to 80 seconds. At 57 to 59 frames per second, the settings stay where they are. The governor takes no step in the first 2 seconds, or while textures wait to upload or shaders build. It takes a shadow step only where a light casts shadows. It never changes the preset or the settings fixed at the start.

Read the current render scale in `quality.renderScale`, and the shadow settings that frames draw with in `quality.governor`. After each shadow step, `quality.onChange` runs, and `quality.governor.steps` counts the steps past the render scale. Lighten your own systems there. To measure the scene's own cost on a phone or tablet, turn the governor off: `quality.set({ governor: false })`. The scene then draws at `maxRenderScale`, with the shadow settings as set.

When the render scale has held at its floor for about 5 seconds and the frames still miss, the governor enters its lowest quality tier. Frames at four times their budget or longer take it there within a few seconds. A tablet that reports 4 GB of memory or less starts there with no calibration, until play has kept lasting headroom at Low. The scale's floor falls to a third, and bloom turns off. Reflection passes draw at a quarter of the render size, and WebGL2 draws no depth prepass. The sun's cast shadows stay on, with one shadow map read a pixel and far cascades drawn every 8th frame, so the HUD and the picture agree. `quality.governor.lowest` is true while it applies. The governor leaves the tier when the frames keep room through the window that raises a step. A sketch that its own thread limits gains nothing from the tier: pass `lowestTier: false` to `defineSketch`. `?tier=off` keeps the tier out for a test, and `?tier=lowest` starts in it.

### The depth prepass

With the depth prepass, each camera view first draws the depth of its opaque objects. The opaque pass then shades each pixel once, for its nearest surface. The prepass costs a second pass over the objects' vertices. Both GPU paths draw it, with the same image as without it. Blended objects stay out of the prepass. Custom shaders that use `discard` or write their own depth stay out too. Custom materials and sprites join it too. On WebGPU, an opaque custom material without a `vertexOffset` shares the engine's depth shader, so it adds no pipeline there. One with an offset draws with its own vertex shader, so its offset keeps its depth. Masked surfaces of the standard and basic materials join it too, on every GPU path. Their levels of detail join it while they fade, and so do custom materials whose shader names their mask. On WebGL2 a masked custom material that reads the scene's depth stays out. Ambient occlusion, contact shadows and bounce light read the prepass. So a masked surface that stays out takes them only where the prepass holds a surface at its own depth. A leaf on the ground takes them, and a petal in front of open grass does not (`concepts/post-processing`).

On WebGL2, every preset turns it on. On Apple GPUs, a depth prepass restores early rejection of hidden pixels in WebGL2. In the S4 benchmark on an iPad, the prepass took WebGL2 from 38 to 60 frames per second on Low. On Medium it went from 17 to 37. Android phones kept their frame rates with it. Do not turn it off on WebGL2 unless you measure the scene on an iPhone or iPad.

On WebGPU, every preset leaves it off: the GPU removes hidden surfaces itself, so the prepass only adds work. S2 is a benchmark scene with little overdraw. In Chrome on a MacBook Pro, the prepass raised its GPU time per frame on WebGPU from 0.28 ms to 0.40 ms. Turn it on there with `createEngine({ depthPrepass: true })` only after you compare the scene's GPU time with `?prepass=on` and `?prepass=off`.

Two opaque surfaces at exactly the same depth show the one drawn last with the prepass, and the one drawn first without it. The engine chooses the draw order, so an exact tie has no defined winner, and it may differ between GPU paths. Give overlapping surfaces, such as decals, a depth bias. Engine docs: `concepts/quality-presets`.

### GPU occlusion culling

With `gpuOcclusion` on, each camera draws the depth of the large opaque objects and instance rows that showed in its last frame, and builds a depth pyramid from it. Then it draws only the objects that show. The image matches the image without it, and no object shows a frame late. The GPU picks the objects that hide others, so nothing needs a mark; `setOccluder(false)` keeps one out. High and Ultra turn it on for desktops, and phones and tablets keep it off. It runs only on WebGPU. Engine docs: `concepts/culling`.

A check during play turns its passes off while they hide less than a tenth of the objects in view or make the GPU's frame longer, so open scenes lose almost nothing. It pays where walls, hills and large objects hide many detailed objects, such as the streets of a city. Compare the scene's GPU time with `?occlusion=on` and `?occlusion=off`. Shadow passes and see-through objects do not use it.

### Half precision

The scene shaders can do their color math at half precision: lighting, tone mapping and sRGB encoding. Positions, depth and shadow lookups keep full precision. It stays off on both GPU paths. On a WebGL2 phone it saved no frame time and moved shadow edges. On an iPad's WebGPU path it saved under 2% of the GPU time. `?half=on` turns it on to measure a scene. WebGPU takes it only on devices with the `shader-f16` feature. `engine.capabilities.halfPrecision` says what the engine took. Custom materials always use full precision. There is no `createEngine` option for it.

### Your own systems

Keep your own values per preset in one table. Apply them in the setup, and again in `quality.onChange`, which runs when a setting changes. Your systems get budgets of their own through `setBudget`:

```ts
const ai = quality.setBudget({ name: 'ai', ms: 2, min: 0.25, onScale: (s) => { thinkers = Math.round(200 * s); } });  //
const RAIN = { low: 2000, medium: 5000, high: 10000, ultra: 10000 };  // one table, keyed by preset
rain.setActiveCount(RAIN[quality.preset]);
quality.onChange(() => { rain.setActiveCount(RAIN[quality.preset]); });
```

`onScale` receives the budget's scale when you register it, and after each change. 1 means full quality. All budgets share one scale that moves in steps of 0.25, down to each budget's `min`. When frames run long and the governor runs, it lowers the budgets one step before each render-scale step. On desktops the scale stays 1 unless the sketch turns the governor on. So your systems scale down before the render scale reaches `minRenderScale`. It raises them in the reverse order. `ai.ms` is `ms` times the scale. Use it as the time limit for work that you spread over frames, such as path searches. The engine does not time your system. Keep the callbacks cheap; they run when the scale changes, not every frame. Engine docs: `api/quality`.

### Know what a value costs

- Write the number itself in the table, such as `rocks: 3000`, never a level name that each builder reads its own way. Write `null` for a feature that a preset leaves out, and do not create it. A custom effect costs its full-screen pass whatever its uniforms say (`guides/performance`).
- In `quality.onChange` and a budget's `onScale`, change only values: active counts, uniforms and update rates. Creating objects or materials there rebuilds the draw tables, and can build pipelines, on a device that is already behind.
- Know what a value multiplies before you change it. A count costs in a straight line. A grid's columns and rows, and a texture's edge, cost with their square. A spacing between scattered objects changes their count with its inverse square: twice the spacing leaves a quarter of them.
- Count before you choose. Keep generation in plain modules that import nothing from the engine (`references/testing-and-debugging.md`, section 3), and print the count for each candidate value under `bun test`. That takes seconds, where a look in the browser takes minutes.
- Find each value's floor: the point where a lower value shows as a fault, such as a jagged silhouette. Cut elsewhere once a value reaches it.
- Choose Low's values by what a phone still shows. At Low's pixel ratio, distant props and fine scatter often cover less than a pixel, so leave them out. Scaling every value by one factor keeps paying for what nobody sees.
- Spend detail on the objects that make the silhouette, and keep the rest plain. Choosing by importance often saves more than choosing by distance.
- Test the table with `bun test`: each value moves one way from Ultra to Low, and each stays in the range that its builder accepts. The first catches an edit that makes a lighter preset heavier. The second catches a value that a builder refuses and silently skips.

## 8. Per-frame code that allocates nothing

Apply these habits to `onUpdate` and everything it calls.

- Read vectors by index: `const x = v[0]`. Never destructure an array or typed array in per-frame code; `const [x, y, z] = v` makes an iterator on every read.
- Write elements into arrays you already have. `axis.set([0, 1, 0])` builds a new array on every call.
- Build lookup tables and scratch arrays once, in setup or at module level, never inside a function that runs every frame.
- Use `Math.sqrt(x * x + y * y + z * z)` for a length, not `Math.hypot`.
- Keep scratch lists at a fixed length. `list.length = 0` frees the storage, and the next write allocates it again.
- Make no closures, `async` wrappers or promise chains per frame. Keep closures out of per-frame functions, even in a branch that rarely runs. Until the browser optimizes the function, the variables a closure captures are allocated on every call. Move such a branch into its own function.
- A light's, the camera's, a line's and the background's setters allocate nothing, a color included: call them from a small function of their own, as a game's update does. The controls write a camera's pose with `camera.setPose(position, rotation)` from the arrays that hold it, so no number crosses the call.
- A material's `set` is for setup. It reads its numbers from an options object, and the browser boxes a read where it cannot keep the fields unboxed. Change a value that a frame changes with `material.setUniform(name, value)`, which takes the number or the color itself, a custom material's WGSL uniforms included. A line material's `set` allocates nothing: keep one options object and change its values in place.
- Send per-frame task inputs and answers (`runTask`), and per-frame messages between page and sketch, as arrays or typed arrays, never as objects (`api/tasks`, `api/page`).
- Judge allocation after about 30 seconds of play. Until the browser optimizes a function that runs once per frame, the decimal numbers it computes are allocated.

## 9. Objects during play

Some calls rebuild the scene's draw tables in the frame they take effect: the bundle is recorded again. WebGPU then uploads the matrices of the scene's objects and of the batches that are new or moved in the tables. WebGL2 uploads every matrix. Others upload only what they changed. The engine docs page `guides/performance` has the full table.

- Cheap: moving objects, writing batch arrays, `setVisible`, and `setActiveCount`.
- Rebuilds: creating or destroying objects and batches, `setMaterial`, `setParent` and `setDynamic`.
- Create everything a level needs during setup. Hide with `setVisible` instead of destroying.
- Hide spare objects under a hidden parent. Objects under a hidden object stop updating, dynamic ones too, so a pool of hidden moving parts costs almost nothing per frame (`api/objects`).
- Pool bullets, particles and pickups in a batch sized for its most rows. Show the live ones with `setActiveCount`, and keep them at the front of the arrays.
- For a look that changes often, such as a highlight, keep two objects and swap their visibility.
- Check `engine.measure()`: `rebuilds` above zero during play means one of the rebuilding calls ran.

## 10. Advice written for other engines

Performance advice written for other engines assumes things that do not hold in null3D. The engine docs page `guides/performance` answers the questions behind it.

| Advice | In null3D |
| --- | --- |
| Merge meshes to cut draw calls | Objects that share a mesh and material already share one draw. Merge only different small static meshes, to cut buckets |
| Share materials so objects share a shader | Every material already shares its pipeline. Share materials anyway: each mesh and material pair is its own draw |
| Compile shaders before the first frame | The first frame waits for its pipelines. Wait for `engine.firstFrame`; warm up later stages with `scene.warmUp()` |
| Download every shader before play | Many features download their shaders on first use, such as skinning, bloom and the sky. `guides/first-use-shaders` lists every such feature by the name that `preload` takes, and when its shaders download; read it rather than guess the names. A masked object casts no shadow until `'cutout'` loads. For a game that must fetch nothing during play, list them: `createEngine({ preload: ['skinning', 'bloom'] })`. They then load, and compile where the files allow, before the first frame. Create the scene's own objects in the setup and `await scene.warmUp()` for the pipelines that depend on materials, which also downloads each file of a custom material's builds that those pipelines need, such as its builds that skin. Leave the list out otherwise: each listed file grows the start |
| Turn off matrix updates for still objects | Objects are static by default and cost nothing until a setter changes them |
| Set a needs-update flag after a change | Setters mark changes themselves |
| Track GPU completion yourself | `engine.measure` reports `completedFps` and `gpuLatencyMs` |
| Limit the frames in flight | The engine holds them to two |
| Count `requestAnimationFrame` callbacks for the frame rate | A callback keeps firing while the GPU falls behind. Take the lower of `presentedFps` and `completedFps` from `engine.measure` |
| Write an adaptive-quality loop of your own | The governor already lowers the render scale, then detail, shadows and effects, and a second loop fights it. It runs on phones and tablets, and `quality.set({ governor: true })` runs it on desktops. Lighten your own systems in `quality.onChange` and through `quality.setBudget` |
| Pick a device class from `deviceMemory`, `hardwareConcurrency`, GPU limits or the user agent | The engine picks the preset from the main pointer and the screen's smaller edge, and lowers it after a crash. Read `quality.preset` |
| Resize the shadow map or change sample counts when frames run long | A setting that changes only with the preset throws E1213 in `quality.set`. The live settings are uniforms and target sizes, so changing them builds no pipeline |
| Move the renderer into a worker with `transferControlToOffscreen` | The engine draws from a worker already. Give `createEngine` a canvas that no code has drawn on: a canvas with a context cannot move to a worker |
| Yield with `setTimeout(0)` or a `MessageChannel` while the scene builds | The setup runs in the sketch worker, so the page stays responsive. In the single-threaded build the setup runs on the page's main thread, so split long setup work into short slices. `runTask` still runs in a task worker there. After the first frame, build in a task on the job workers, or in slices per frame (section 11) |
| Cache compiled shaders between visits | No page can store or read the browser's compiled shaders. Time a first visit with `?shaders=fresh` (section 11) |

## 11. Start-up and staged loading

The visitor waits for the setup. `createEngine` resolves after it, and the first frame waits for its pipelines (`guides/loading-screens`). On a first run, the calibration adds up to 8 seconds to the wait, once the scene has settled. So what the setup builds decides when anything shows.

A test page on a software renderer, such as CI's SwiftShader, needs a smaller start. Pass `preset: 'low'`, give the canvas a small CSS size, and set `maxPixelRatio: 1`.

Wait for `engine.texturesResident` with a timeout of minutes, never for `engine.firstFrame` alone. A live page uploads its textures over many frames that SwiftShader draws slowly. A screenshot test instead uses `?hold`, which uploads the whole scene in the one frame it draws.

- Build the first view in the setup, with its textures, and leave the rest for later. The calibration measures the scene that the setup built, so include everything that the first view shows, far scenery in view too.
- Name the first view's files in `defineSketch(setup, { downloads: [...] })`, in the order that the setup needs them. They start to download as soon as the module has loaded, often before the core has arrived. The setup's loads take them with no second download. Two download at a time, so the engine's own files keep free connections. A load of a later file moves it to the front, and up to four download while loads wait for them (`api/sketch`, "The download list"). Hold mode, replays and recordings ignore the list.
- Start the setup's loads together, before the first `await`, as with `Promise.all`. Each `await` between two loads adds the second file's whole download to the start. A development build warns once, naming both files, when a load started only after another's file arrived with nothing else downloading. Turn it off with `serialLoadWarning: false` only when the second address comes from the first file.
- Start the files of later stages after the first frame, not in the setup, and leave them out of `downloads`. A page has six connections to an HTTP/1.1 server. Large files that the setup starts can hold all six while the first frame's shader files wait. Start them in `ctx.engine.firstFrame.then(...)`, which resolves once the GPU has finished the first frame. A frame count is no such signal: the second frame's update can run while the first still draws. Never await it in the setup. Where `engine.held` is true, load them in the setup instead: hold mode and replays resolve it only after their last frame (`api/sketch`, "The engine field").
- The engine loads the sketch module while it downloads its core. So the module's imports and the code at its top level run in that time. Work for the first view that reads nothing from the engine can run there, not in the setup. A height grid or a placement table is such work. Create no engine object at the top of the module: every such call goes through the setup's context. Hold mode, replays and recordings run that code after the engine starts, with seeded random numbers.
- Add each later stage whole, in the order the visitor reaches them: create its objects hidden, `await Promise.all([scene.warmUp(), ctx.engine.resident(group)])`, then show them. A stage that appears piece by piece looks broken, and an object whose pipeline is still building draws nothing.
- Warm up a stage of cheap objects before a heavy stage shows. A warm-up shares the GPU with the frames, and on a slow GPU each frame of a heavy stage can take seconds (`guides/loading-screens`).
- Size each batch for the rows of the finished scene, and reveal rows with `setActiveCount`. Destroying an earlier stage's batch to make a larger one rebuilds the draw tables and uploads the matrices of every batch after it again (on WebGL2, every matrix).
- Swap in one run of code. Put no `await` between hiding the old objects and showing the new ones, or a frame can show neither.
- Create every light during setup. A light that appears later starts at intensity 0 and rises with its stage. Creating a light during play rebuilds the draw tables, and the scene's first rectangle or tube light changes its shaders (`guides/performance`).

A large model can stage itself. A file that the asset tool wrote with `--stages` draws its coarsest level at once, and refines as the rest arrive (section 5).

Generation after the first frame shares the sketch worker with every frame, so one long loop delays the next frame. Heavy generation belongs in a Rust module on the job workers, through `runTask`, whose answer arrives between frames (SKILL.md section 4, rule 13). Work that stays in the sketch splits into a fixed count of items per frame. A time limit would make hold mode's frame depend on the computer's speed (`references/testing-and-debugging.md`, section 2). A budget lowers the count when frames run long:

```ts
// sketch.ts, in the setup. Keep placeRocks in a plain module, so a test runs it over the whole range.
const ROCKS = 40_000;
const rocks = scene.createInstances(rockMesh, ROCKS, { material: rockMaterial });
rocks.setActiveCount(0);                     // the rocks show whole, once all are placed
let placed = 0;
let perFrame = 2_000;
const building = quality.setBudget({ name: 'rocks', ms: 2, min: 0.25, onScale: (s) => { perFrame = Math.round(2_000 * s); } });  //
return {
  onUpdate() {
    if (placed === ROCKS) return;
    const to = Math.min(ROCKS, placed + perFrame);
    placeRocks(rocks.positions, placed, to);  // writes rows placed to to-1 of the static batch
    placed = to;
    if (placed < ROCKS) return;
    rocks.markDirty(0, ROCKS);
    rocks.setActiveCount(ROCKS);
    building.remove();
  },
};
```

A plain function over a range of indexes serves tests and frames alike. A generator would do the same, but it makes a result object at every step, which SKILL.md section 4, rule 1, forbids in `onUpdate`.

Measure the start:

- A first visit and a repeat visit take different paths. A repeat visit takes the stored calibration and the stored list of the first frame's pipelines. It also takes the transcoded textures, the browser's compiled shaders, Chrome's compiled engine core and your own cache (section 12). A first visit can take the pipeline list that the build ships for its sketch (`pipelineList`). On WebGL2, a start draws one hidden pixel with each program before the first frame. Once earlier visits found that builds ahead stall the page, as in Safari on an iPhone, later visits build and draw nothing ahead. Chrome on Android keeps too few compiled pipelines for a large scene, so there the stored list does the work. The GPU builds the last visit's pipelines while the engine downloads and the setup runs (`guides/loading-screens` "Repeat visits"). Time both from navigation, with the production build on Chrome's Slow 4G profile.
- Reproduce a first visit in a new browser profile, or with `?check=fresh&builds=fresh&shaders=fresh&derived-cache=off` (`references/testing-and-debugging.md`, section 4). Never plan a start that holds only when the browser's caches hit.
- `engine.measure()` gives the start's times in `load`, and the page thread's long tasks in `mainThread`. The figure `load.drawingStart` says when the thread that draws had its GPU device, its shader file, the core and its renderer. A slow GPU start then shows apart from a slow download. Also click a page control while the engine starts, and time its answer: a page with no long tasks can still answer slowly.

Keep the network clear for the engine. Profile the whole page first, because the page's own downloads share the connection with the engine's:

- Ship only the data and translations that the page shows. A page bundle that carries more delays the engine's own downloads.
- Turn off route prefetching on the page with the scene, and on connections that report `saveData`. Prefetches compete with the engine for the connection.
- Add a `<link rel="preconnect">` for each other origin that the start contacts, such as a CDN for models.
- Start no engine on pages without a scene. In a framework app, check in the network panel when the core's `.wasm` download starts and when `createEngine` runs. Code that waits for hydration, such as a `useEffect` alone, starts both late: start from a script in the server's HTML (`guides/existing-websites#start-before-hydration`). The engine starts the chosen GPU path's renderer and shader files after its probe, while the core downloads.

### A slow first load

For "the app is slow to load" or "make it start faster on phones", measure first. Time a production build, served as the user's host serves it, cold and then warm, on Chrome's Slow 4G profile. `bunx @null3d/cli bench start --profile phone-20,desktop` times cold starts of the project's production build by itself: it prints the median of each readiness mark, the first frame's pipelines, and every request's bytes, protocol and compression, and `--budget` fails a mark that comes too late (`cli/null3d`, "bench start"). Its CPU slowdown reaches the page's thread alone, never the engine's workers, and the GPU and its texture formats stay the computer's, so time the setup and the pipeline builds on a real phone too. Its medians leave out each profile's first run, which can compile shaders that later runs take from the GPU driver's cache, and print it apart (`guides/start-time`, "Time a start on an Android phone"). Never time a start on the Vite dev server. On a simulated phone link it took 27 to 85 s, where the production build took 4.6 to 25.7 s. Never time one in Chrome on a device that accepted the page's certificate after a warning: Chrome then keeps no file in its cache. Then read the network panel and `engine.measure()`'s `load` against this table (`guides/start-time`):

| What you see | Cause | Fix |
| --- | --- | --- |
| The core's `.wasm` transfers about 1.6 MB | The host sends `.wasm` uncompressed | Brotli or gzip for every file, `.wasm` and the shader files included: 0.5 MB with Brotli (`getting-started/hosting`). The plugin's own `vite preview` and dev server already compress |
| The core's `.wasm` arrives with `br` and transfers well over 500 kB | The host compresses on the fly at a quicker level, as Cloudflare Pages does | Measure it with `bench start --url`. Write copies at the best level with the plugin's `precompress` option, and have the host send them (`getting-started/hosting#compress-the-files-in-the-build`) |
| A repeat visit asks for build files again, with `304` answers | `no-cache` on hashed files, or `Vary: Origin` on same-origin files | `immutable` for `assets/` and for hashed or versioned addresses of your own, `no-cache` for the HTML and every other address |
| In Chrome, a repeat visit's `load.coreMs` stays as long as a first visit's | No compiled core kept: a `.wasm` type other than plain `application/wasm`, `no-store`, a first visit of under a few seconds, or Chrome 156 or earlier | `Content-Type: application/wasm` with nothing after it, and cacheable headers (`references/testing-and-debugging.md`, section 8) |
| Protocol `http/1.1`, with long Queueing or Stalled times | Six connections shared by the page, every worker and every download | A host or CDN with HTTP/2 or HTTP/3. The plugin's `http2: true` option serves the dev server and `vite preview` over HTTP/2, off by default because Safari on an iPad can stall on it |
| The core's download starts only after the page's scripts ran | No early core script: a page that Vite did not build, a CDN page, or an HTML step that dropped the plugin's tag | Keep the plugin's tag first in the head. A page of Gatsby, Next.js or a CMS adds the files of `head` in the build's `null3d-files.json` (`guides/existing-websites`). A CDN page adds `lib/page/early-core.js` itself (`getting-started/cdn`). Never add a `<link rel="preload">` for the core |
| Downloads start one after another, with idle gaps between them | The setup awaits each file before it starts the next. A development build warns once when it sees this | Name the first view's files in `defineSketch`'s `downloads`, and start the setup's loads together before the first `await` (`api/sketch`, "The download list") |
| The first frame's shader files wait behind model downloads | Large files started in the setup hold all six HTTP/1.1 connections. A lower fetch priority does not help | Start the files that the first view does not need when the sketch's `engine.firstFrame` resolves. Await them in the setup only when `engine.held` is true |
| The loading screen waits for large models | The setup awaits files that the first view does not need | Build the first view, and add the models as they land after the first frame |
| A long task in the sketch worker before the setup starts | Work at the sketch module's top level that outlasts the core's download, or that runs after it in hold mode | Keep its result in `assets.cache`, make it at build time, or move the loop to `runTask`. Top-level code must not call the engine (E1403) |
| A long gap from the setup's end to the first frame on a phone | The first frame's pipelines: 1.8 to 5.4 s for 46 to 62 pipelines on a Galaxy S25, 10.9 s for 55 on a Galaxy Tab A9 Plus | Fewer different shader programs in the first view, with the same techniques (section 13, "Content that costs builds"). A warm-up at the setup's end only moves this wait. One that starts early, before the setup paints and places, hid 0.5 s of it on a Pixel 9 and nothing on two iPhones (`guides/loading-screens#what-a-warm-up-does-for-a-first-visit`). A first view without point, spot or area lights skips the light clustering's 4 to 8 pipelines on WebGPU, and one at the whole render scale skips the upscale's pipeline: both build behind the first frame (`guides/start-time`, "Pipelines on phones"). A repeat visit builds them early from the engine's stored list, since Chrome on Android keeps only about 2 MB of a site's compiled pipelines. Safari reuses its compiled shaders. Name the kinds of lighting that the scene never uses in `createEngine`'s `leaveOut`: on WebGPU it cut this gap from 8.7 to 7.0 s on an iPhone 17 Pro Max, and from 2.1 to 1.5 s on a Pixel 9, on first visits (`guides/start-time#leave-out-lighting-that-the-scene-never-uses`) |
| The preset changes in front of the viewer after the loading screen left | The calibration of a first run, in a scene that names later work with `settleAfter`, behind a loading screen that left early | Keep the loading screen until `engine.settled`, or start the calibration yourself with `calibrateOnCall` and `quality.calibrate()` at a busy view; a background scene sets `calibrationScreen: false` and keeps its still picture until `engine.presetChecked` |
| The offline cache slows the first visit, and each visit after until it is complete | The service worker downloads its list during the start | Register it after `engine.firstFrame`, and cache only what the game needs |

Start the first view's downloads at the top of the setup, and a live page's large models after its first frame. A held frame or a replay starts and awaits them all in the setup:

```ts
// sketch.ts, in the setup
page.post('loading', { text: 'Downloading the garden' });
const statue = assets.loadGltf(STATUE);                       // the first view's file starts now
if (engine.held) void assets.preload(FOREST).catch(() => {}); // a held start loads the rest now too
// ... build the first view here ...
scene.instantiate(await statue);
const addForest = async () => {
  for (const url of FOREST) scene.instantiate(await assets.loadGltf(url));
};
if (engine.held) await addForest();                          // the held frame shows the finished scene
else void engine.firstFrame.then(addForest).catch((error) => console.error(error)); // starts once the first frame has drawn
```

The sketch's `engine.firstFrame` resolves once the GPU has finished the first frame. It never rejects, and stays pending when the engine stops first. The page's `engine.firstFrame` rejects then. Never await it in the setup, which the first frame waits for. Never use a frame number in its place either. The thread that draws can still be drawing the first frame while the sketch runs the second.

Both GPU paths take the pipelines that a frame after the first adds. On a device without `KHR_parallel_shader_compile`, such as Chrome on some Android phones, WebGL2 programs compile one at a time between frames, the drawn ones first, and each compile can hold a frame for most of a second.

A calibration that the player leaves gives no result, and the next start calibrates again. A page that vanished during the calibration costs one lighter start first (`concepts/quality-presets`, "After the calibration").

A repeat visit builds the last visit's first-frame pipelines from the engine's stored list as soon as each shader arrives. On a Galaxy S25 that brought the island's repeat visit from 3.81 s to 1.56 s, from the setup's end to the first frame. The list names each custom template by its content key and place, so it still matches when materials load in another order. Ship recorded lists for first visits with the Vite plugin's `pipelineList` option (`bunx @null3d/cli shaders record --pipelines pipeline-lists.json`). Each sketch takes its own list alone. Every page downloads the whole file, so record the sketches that build many pipelines. A stale, broken or missing list never stops a scene. On WebGL2 a start also draws one hidden pixel with each program before the first frame, except where builds ahead stall the page. Add `?builds=fresh` to time a first visit's builds (`guides/loading-screens`, "Repeat visits").

The list holds every pipeline that the GPU built up to and including the first frame that draws, and `load.firstFramePipelines` counts the same pipelines. The dev server and a production build store the same list for one scene and preset. To compare them, set the preset in both: a production build ignores `?preset=` without the plugin's `urlSwitches` option, and says so in the console. `urlSwitches: false` keeps the switches off without the warning, for a game whose own address settings share a switch's name, such as `?fps=` (`guides/start-time`, "Pipelines on phones"; `guides/testing`).

Inside the null3D repository, `bun run bench:startup` times the engine's own start on Slow 4G, with the drawing thread's device, shader file and renderer. It applies the profiles of `bench start` through the same code.

## 12. Caching across visits

A repeat visit keeps the stored calibration, the transcoded textures and the arrays that the sketch wrote to `assets.cache`.
A new cache version deletes the older entries, so change the version when the bytes change. A repeat visit cannot read bytes from an older version.

Build the height field in the setup. For the rock scatter, create the batch with `setActiveCount(0)`, place the first view's rows, then add the rest over frames. Do not fill all 40,000 rows in the setup.

Each layer keeps something different, and most are in place already:

| Layer | Keeps | Set up by |
| --- | --- | --- |
| The HTTP cache | The build's files, models and textures | The host: a long lifetime for hashed files (`getting-started/hosting`) |
| Chrome's code cache | The machine code that Chrome compiled from the engine core, written once a visit has run a few seconds past its start (Chrome 157 and later) | The host: `.wasm` files sent as `Content-Type: application/wasm`, with nothing after it, and kept by the HTTP cache (`getting-started/hosting`, "Let Chrome keep the compiled core") |
| The stored calibration | The preset that the calibration chose, and the player's pick | The engine, in the page's `localStorage` (`concepts/quality-presets`) |
| The cache of derived data | Data that the engine and add-ons make from files, such as each KTX2 file's transcoded texels, and the arrays that your sketch makes | The engine, with no setup. `assets.cache(name, version)` gives your sketch a namespace of its own (`api/assets`, "The cache of derived data") |
| Compiled shaders | Shaders that the browser compiled before, also after a site release or an engine update that leaves their text the same | The browser alone: no page can store or read them (`guides/start-time#a-visit-after-a-release`) |
| Offline files | The build and your own files | Your service worker (`guides/offline-play`) |
| A view of a single-page app | The running engine | `engine.detach()` and `engine.attach()` (`references/content-pages.md`) |
| A scene change in one page | The running engine: its workers, WebAssembly core, GPU device, texture decoder and shared pipelines | `engine.swapScene` (`api/engine`, "Change the scene without a cold start") |
| Back and forward | The whole page | The browser (`references/content-pages.md`) |

A page that switches between venues, models or sketches calls `engine.swapScene`, not `destroy` and `createEngine`. The swap keeps the engine's start, so a dev-build measurement of a small scene on a real GPU took 20 to 40 ms for a swap on either GPU path, against 110 to 170 ms for a cold start on the same page; the engine's WebAssembly memory stayed the same size. The scene's own files, decodes and build cost the same either way, so a heavy scene saves the same fixed start, not a share of its own build. Measure your scene by timing both. The old sketch's module, timers and listeners stay: end them in `onDestroy`, and restart the engine instead when it needs another engine option or must unload a sketch's code. A setup's materials, meshes, textures and loaded resources belong to that setup, and a swap frees all of them, so each setup builds its own. Cache their options and descriptions, never the objects.

Keep the data that your sketch generates at load in a namespace of the engine's cache. `guides/content-pages` shows the read path. Cache only what comes back exactly as it went in:

| Data | Cache it? |
| --- | --- |
| Arrays your code computes: positions, indices, heights, scatter rows, noise fields | Yes, as the bytes of typed arrays |
| Pixels read back from a 2D canvas, such as an `OffscreenCanvas` texture | No. The canvas stores partly transparent pixels premultiplied, so they come back changed, and browsers differ. A nearly equal texture hides the fault until it shows |
| Engine objects: meshes, materials, textures, batches | No. Store the arrays that made them, and make them again, such as with `geometry.fromArrays` |
| What the GPU made: environments, pass textures | No. Make them again |

Rules for a namespace of your own:

1. A hit and a miss run the same code after the lookup, so the two cannot build different scenes.
2. Name the namespace for what makes the data, and give it the version of the bytes it makes. Change the version whenever the same key would give other bytes. In a production build, `import.meta.url` names the sketch's file with a hash of its content, so it serves as the version. The first call with a new version deletes the name's older entries.
3. Key each entry by every input that changes the output and that the version does not cover: a data file that the sketch fetches, the quality preset, a seed or a size. Use the file's version or a hash of its bytes.
4. `get` never rejects. It answers `undefined` on a miss, a failed read, an entry that fails its check, and when the cache is off. Make the data on every such answer. The bytes may be a view of a larger buffer, so copy them before you read them as another typed array.
5. `put` returns at once, and the write starts after the call, off the sketch's frames. So it needs no timer and no message from the page. Leave the bytes unchanged until its promise resolves. A write that fails is dropped, and the next visit generates the data again.
6. Skip the cache in development, where `import.meta.url` holds no hash.
7. Code that resolves after the engine stops must not call it, because calls after `engine.destroy()` throw E1420. Set a flag in `onDestroy`, and check it in the cache's callbacks.
8. Test the cache: build the scene's arrays with the cache and without it, and compare them. The `?derived-cache=off` switch turns the whole cache off.

```ts
// sketch.ts: the heights of one terrain tile, from the cache or made again.
const tiles = assets.cache('my-game/terrain', import.meta.url);

async function tile(x: number, z: number): Promise<Float32Array> {
  const key = `${WORLD_SEED}:${x}:${z}`;
  const stored = import.meta.env.DEV ? undefined : await tiles.get(key);
  if (stored) return new Float32Array(stored.slice().buffer);
  const heights = makeHeights(WORLD_SEED, x, z);
  if (!import.meta.env.DEV) void tiles.put(key, new Uint8Array(heights.buffer));
  return heights;
}
```

What browsers keep, and for how long (MDN, "Storage quotas and eviction criteria"):

- The engine's cache keeps every namespace within one budget: a tenth of the storage that the browser allows the origin. Past it, the cache deletes the entries used longest ago.
- An origin may use up to about 60% of the disk in Chromium browsers and in Safari. Firefox gives the smaller of 10% of the disk and 10 GiB per site, or 50% once the site's storage is persistent.
- `localStorage` holds about 5 MiB of text per origin, and no worker can reach it. The engine keeps its crash note and the stored calibration there.
- Safari deletes the storage that scripts wrote for a site that the visitor has not tapped or clicked in seven days of browser use. A web app on the Home Screen counts its own days of use. So a returning Safari visitor may find every cache empty.
- When the disk runs short, browsers delete whole origins, the least recently used first, unless the origin's storage is persistent. Your entries, the engine's texels and the stored calibration go together.
- Do not call `navigator.storage.persist()` for a cache. Firefox asks the visitor, and losing a cache costs only one slower visit.

## 13. Reviewing a scene

An optimization pass covers the load, the frames and the content. The content is how the scene is made and set up: its meshes, materials, textures, instances, levels, lights and effects. Content often holds the larger gain, so do not stop at the code. `guides/performance#an-optimization-pass` lists each check, the figure that shows the fault and the change that fixes it.

1. Run the development build and read the whole console. It names faults that a production build hides, such as a first frame that waits long for its pipelines, and one shader that is built many times.
2. Measure a production build on the slowest phone in scope. Without a phone, say that the phone's figures are missing.
3. Take the checks of the load, then those of the frames. Change one thing, measure again, and keep the change only when the figure moved and the picture still looks right.
4. Report the figure before and after for each change, those that did not help too.

### Content that costs builds

The count of different shader programs sets a phone's first wait, not the count of objects. In Safari's engine on a MacBook Pro, a new lit pixel stage took about 0.5 s, and a pipeline that differed only in blending, depth or culling took 0 to 4 ms. Keep every technique, and make fewer variants of its materials. `guides/start-time#fewer-shader-programs-a-faster-start` has the whole table.

| Makes a new program | Makes none |
| --- | --- |
| Each different WGSL text | Values and uniforms, set with `set` |
| Standard materials with a map beside ones without any | Which maps, their pictures and their size |
| Mask, hash, weighted blending, transmission, diffuse transmission, coat or sheen, bump, displacement, parallax | `'normal'`, `'additive'` and `'multiply'` blending, `doubleSided` and depth options share their program in the picture; one-sided and two-sided casters together need one more small shadow depth program |
| Objects with `receiveShadows` beside ones without, in one material | More objects, instances or materials with the same features |
| The first area light, for every standard lit surface | More point and spot lights |
| Shadow casters: solid, cut-out, and each displaced or custom moving one | |
| Fading levels, and leaf cards that thin out | |
| On WebGL2, skins; and vertex colors, instance colors and row values on every surface. On WebGPU, vertex colors, instance colors and row values on unlit surfaces and decals | Most skins on WebGPU. On a WebGPU lit surface, colors and row values add only another vertex stage |

When you design a scene's materials:

1. List the looks, then group them by WGSL and option set. Merge groups that differ only in numbers, colors or pictures.
2. Write one WGSL for each family, such as rock or bark, with uniforms and a texture array for the variants.
3. Give a standard material without maps a plain white `map` when its neighbors have maps, unless it fills the screen.
4. Give the solid objects of one material the same `receiveShadows`.
5. Create the first view's materials, lights and effects in the setup, so the programs build behind the loading screen.
6. Count: `(await engine.measure(1)).load.firstFramePipelines`, or `bunx @null3d/cli bench start`. The figure counts pipelines, so it is the upper limit of the programs. The console's warning from 12 builds covers your own WGSL only.

A phone compiles a custom shader once for each mix of material options, instance colors, vertex layout and pass. One plant shader needed 18 builds, and an iPhone 17 drew nothing for 8 seconds. The console warns from 12 (`guides/start-time#one-shader-many-builds`).

```ts
// WRONG: two builds of one shader, for a tint that only one batch uses. WebGL2 links two programs.
scene.createInstances(fern, 200, { material: plant, colors: true });
scene.createInstances(shrub, 80, { material: plant });

// RIGHT: one build. The rows of `shrub` stay white, which changes no color.
scene.createInstances(fern, 200, { material: plant, colors: true });
scene.createInstances(shrub, 80, { material: plant, colors: true });
```

Export models that share a shader with the same vertex attributes too. Keep every vertex color at or below 1: the asset tool packs those into bytes and leaves others as floats, which makes a second vertex layout. Put the strength past 1 in the instance colors. Keep cut-out leaves and solid parts in separate materials, because the cut-out test slows solid parts on every frame.

### Questions for the review

Ask these in order, because each answer changes what the next one means.

1. How was the frame rate measured? Trust `engine.measure` or `bunx @null3d/cli bench frames`, which take the lower of the presented and completed rates. A count of frame callbacks can show 60 while the GPU finishes far fewer. Do this on a real phone, at the preset phones get.
2. Which preset ran, and what did the governor lower? Read `engine.mode.preset`, `quality.renderScale` and `quality.governor.steps`. Measure with `quality.set({ governor: false })` to see the scene's own cost.
3. How many passes walk the scene in a frame? Count the shadow cascades and tiles that draw, scene passes, the depth prepass, outlines and custom effects before you count triangles (`guides/performance`).
4. What builds or rebuilds during play? `rebuilds`, `pipelines` or `skippedDraws` above zero points to section 9. A skipped draw is a pipeline still building.
5. What does the page show with JavaScript off, after a failed start and after a crash? Does the headline stay visible, with stills in the scene's place until the scene has built and, on a weak device, passed a speed check? Does the scene pause off screen with an `IntersectionObserver`, and come to rest under reduced motion? Is the canvas `aria-hidden`, and does the page pass `powerPreference: 'low-power'` (`references/content-pages.md`)?
6. What happens on a repeat visit and on back navigation? Time both visits (section 11), and check each layer of section 12.
7. Where does the page's thread block during the start, and how long are its long tasks? Read `mainThread` from `engine.measure`, and click a control while the engine starts.
8. What does Low draw? The engine's presets lower or turn off the effects, so the scene leaves none out itself. Read the scene's own table per preset, and check that its counts, such as particles and grass, fall on Low.
