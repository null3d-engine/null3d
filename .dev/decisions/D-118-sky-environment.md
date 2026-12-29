# D-118: Environment light from the generated sky, and time of day

Status: decided and built. Task: M2-EX14; the rule for when a map draws again is M3-R10. The cloud devices have run only the plan of 7 stages, not the 20 stages.

Summary: `assets.skyEnvironment()` makes an environment of the sky that `scene.setBackground({ sky })` draws, and the map follows the sky with no further call. The engine core refreshes it in 20 stages, one a frame, so no frame waits for the whole map. Each stage draws one cube face or a few, and on a software GPU the longest stage takes under 6 ms. Frames draw with the old map until the last stage hands the new levels over. Over the next 20 frames, the map's levels and its diffuse light blend into the new ones, an even share a frame, so a moving sun never steps the reflections ([Blending each refresh in](#blending-each-refresh-in)). The new light starts to show 20 frames after the move's frame, and shows in full 39 frames after it. A map draws again only for a change that a viewer would see, and once more when its sun comes to rest. The helper `timeOfDay(hours or preset)` works out the sun, the sky, the main light, the fog, an ambient light and the exposure from one value. It returns values, which the sketch applies to its own objects. At night the sky's own sun stands at the moon's place, so the night sky is a dim navy blue, not black. As night falls, the sunset's sky fades straight into the moon's sky ([The night sky](#the-night-sky)).

## Question

The showcase scenes need light that follows the time of day ([D-117](D-117-showcase-features-before-1-0.md)). Without a map of its own, the generated sky lights nothing: only the room and files make environments. How does the sky light the scene, matching its background? How does that light follow a moving sun without a long frame? And what helper sets a whole time of day from one value?

## Rule

- The environment shows the background's sky: the same sun, turbidity, Rayleigh, Mie and clouds.
- A sun move refreshes the light, and no frame waits for the whole map.
- No allocation per frame while the sun moves ([AGENTS.md](../../AGENTS.md#hard-rules), hard rule 1).
- The code that a page downloads at its start does not grow. Without the sky map, the pipelined start takes 137.5 KB of 140 KB after Brotli.
- Each level of the map lies within half a step of 255, on average, of the same sky filtered as finely as a file's map.

## Options

### The call

| Option | What a sketch writes | Verdict |
| --- | --- | --- |
| A: `assets.skyEnvironment()`, a map of the scene's sky | `scene.setEnvironment(await assets.skyEnvironment())`, then only `setBackground({ sky })` as the sun moves | Chosen |
| B: an option of the sky background, such as `setBackground({ sky }, { light: true })` | One call | Rejected. The map needs its code and shaders first, so the light would come some frames late, with no promise to wait on. The environment's options and a blurred sky background would need a second way |
| C: `assets.skyEnvironment(settings)` and `environment.update(settings)` | Each change twice: once for the background, once for the map | Rejected. Two copies of the sky's settings can drift apart |

Option A works as `builtinEnvironment` works. The call resolves once the code and shaders are ready, and the next frame has the whole map. The map is an `Environment`, so `setEnvironment`'s intensity and rotation work, and so does an environment background's blur.

three.js makes the same light with `pmremGenerator.fromScene(sceneWithSky)`. It makes it again with another call after each change, as its ocean example does. Here no call is needed. Before the scene's first sky background, the map shows the sky's defaults, the sun of three.js's sky example.

The map leaves out the sun's disc. The scene's directional light gives the sun's own light, and a disc in the map would light every surface twice. The disc is 0.018 degrees wide, and a texel of the map's sharpest level is about 0.35 degrees. So the disc would show in few texels, and flicker as the sun moves.

### How a refresh spreads over frames

[D-66](D-66-step-sizes.md) makes the room and HDR maps whole at load, in one go. On the cloud phones, steps there cost 368 to 651 ms in all, against 39 to 116 ms in one go. The filter's small levels took up to 8,192 directions per texel, and a split step cannot be shorter than one texel's loop.

A sky map refreshes during play, so it cannot take one long frame at each move of the sun. Three choices keep its steps few and short:

1. **Each level of the chain comes from the sky itself.** The room's chain halves each level from the one before, so each level waits for the one before. The sky's draw averages 1, then 2 x 2 directions of the sky over each texel of each level, so every level draws at once. Against a chain of 16 x 16 directions per texel, the map's levels moved by less than 0.05 steps of 255.
2. **Fewer filter directions.** The sky has no sun disc and no small bright light. So the filter takes 128 directions at level 1, and twice as many at each smaller level, up to 2,048. That is a quarter of a file's map.
3. **The core runs the stages.** The engine core records one draw-list command per stage (`SkyMapStep`, opcode 55, in `crates/null3d-gpu/src/drawlist.rs`). There are 20 stages, split by cube faces ([Stages by faces](#stages-by-faces)):
   - Stages 0 to 5 each draw one face of the cube into every level of the chain, in one render pass, and into the map's level 0.
   - Stages 6 to 18 filter the levels: level 1 in 6 stages of one face, level 2 in 3 stages of 2 faces, level 3 in 2 stages of 3 faces, and levels 4 and 5 in one stage each.
   - Stage 19 copies all six levels into the map.

Until the last stage, the new levels wait in a buffer that frames do not read. So no frame draws a half-made map. The first fill records all 20 stages in one frame, the frame after the generator's code arrives, as for the room. Its last stage copies the levels into the map. A refresh records one stage a frame, and its last stage hands the levels to a blend ([Blending each refresh in](#blending-each-refresh-in)). A change during a refresh waits until it ends. Then the next refresh starts with the sky as it is then.

The thread that draws plans the stages (`skyStages` in `packages/engine/src/gpu/environment-steps.ts`), and both GPU paths follow that one plan. The core only counts them: `assets.skyEnvironment()` passes the count, which a unit test checks against the plan.

The core records the stages and the blend's steps, so it knows how far each frame's levels have come. It eases the diffuse light by the same share in the same frame. So reflections and diffuse light change together. The new light enters at the hand-over, never when its capture lands. A fill's light capture can land a frame or two before the copy. A map that took it then stepped its diffuse light ahead of the levels that frames still drew.

A first refresh at a lower size, then a finer one, is not needed: every stage stays under about 1.1 ms on a Mac, and under 6 ms on a software GPU.

On WebGL2 a stage packs its texels into pixel pack buffers, as the room does. Firefox on a Mac fills such a buffer late ([implementation notes](../implementation-notes.md#browser-faults)), so the room's generator waits for the GPU after each pack. The sky map unpacks a buffer only in a later stage. That stage asks a fence whether the GPU has run the packs. It waits for the GPU only when the GPU has not, and after a frame it has. The first fill, whose stages share one frame, waits as the room does.

### Stages by faces

A stage that filters a whole level is too long on a phone. The Galaxy S24 takes 6.09 ms for the filter of level 1, past the line of 4 ms ([Data](#data)). So the stages split by cube faces.

| Option | Verdict |
| --- | --- |
| Each stage draws whole faces, and no filtered level shares a stage with another | Chosen |
| One stage per level: 7 stages, for the sky, the five filtered levels and the copy | Rejected. Level 1's stage takes 6.09 ms on the Galaxy S24, and 27 to 30 ms on a software GPU |
| Pack the faces of levels 3 and 4, then 4 and 5, into shared stages: 19 stages | Rejected. On a Mac, those mixed stages cost the most: 1.25 and 0.79 ms of WebGL2's GPU time |
| Split a texel's directions over frames, with partial sums in a float target | Not done. Only this would shorten level 5 (below), at the cost of a float target and more stages |

The plan weighs a face of level `k` as its texels times its directions per texel: `(size >> k)² × 2^k`. Each level splits into as few stages as keep each one within the weight of one face of level 1. Level 1 takes 6 stages of one face, level 2 three of 2 faces, level 3 two of 3 faces, and levels 4 and 5 one each.

A small level has too few texels to fill a GPU. Its time then follows its directions per texel, not its texels, so two such draws in a row add up. That is why the packed plan's mixed stages cost the most. The S24's figures fit this: its stages 3, 4 and 5 took 2.95, 3.59 and 4.81 ms. Its copy stage draws nothing and took 2.63 ms. Less that, they took about 0.3, 1.0 and 2.2 ms, which double as the directions per texel double. So no split by faces can shorten level 5.

Both plans ran on a Mac, with the load at 7 to 9. The 7 stages ran at main's dc0bce314, and the 20 stages for pull request #460 (commit `3b6cd82ba`), whose log is not kept. Each figure is the median of 16 refreshes. The table gives the costliest stage of each plan, and the whole map at once.

| Path | 7 stages: costliest | 20 stages: costliest | Whole map, 7 stages | Whole map, 20 stages |
| --- | --- | --- | --- | --- |
| Mac, WebGPU | 1.06 ms (level 4) | 1.00 ms (level 4) | 9.6 ms | 14.0 ms |
| Mac, compatibility mode | 1.31 ms (level 4) | 1.07 ms (level 4) | 9.5 ms | 13.5 ms |
| Mac, WebGL2, from the call to the GPU's end | 1.39 ms (level 4) | 1.53 ms (levels 3 and 4) | 10.5 ms | 14.2 ms |
| Mac, WebGL2, timer queries | 0.70 ms (levels 3 and 4) | 0.69 ms (levels 3 and 4) | | |
| SwiftShader, WebGPU | 27.31 ms (level 1) | 5.70 ms (a face of level 1) | 183 ms | 174 ms |
| SwiftShader, compatibility mode | 27.25 ms (level 1) | 5.82 ms (a face of level 1) | 162 ms | 166 ms |
| SwiftShader, WebGL2, timer queries | 30.26 ms (level 1) | 4.92 ms (a face of level 1) | | |

- A Mac's GPU gains nothing. Its stages cost about 1 ms either way: most of a stage's time there does not grow with its texels. Its GPU time of a whole refresh doubles: on WebGL2's timer queries, from 3.1 ms to 6.6 ms, spread over 20 frames.
- The software GPU pays for texels, as a phone's GPU does. Its costliest stage falls to a fifth or a sixth. Its whole refresh costs about the same: 73.6 ms and 66.7 ms of WebGL2's GPU time.
- The split does not change the light. The levels lie as far from the finer filter in both plans, to the last digit (see [The filter's directions](#the-filters-directions)).
- On WebGL2 the browser puts off the upload of the map from its pixel buffer. It runs it when a draw reads the map, or when a later call writes the buffer. The engine's frame reads the map just after the copy. A test page that does not read it charges the upload to the next refresh's first stage. That stage then takes 1.85 ms of GPU time on a Mac, against 0.21 ms for the next face. So the test page reads the map after the copy, as a frame does, in both plans' runs above.

### Blending each refresh in

A map that swapped its levels in at once stepped every reflection at each refresh. The Lighthouse demo moves its sun in every frame, and its sea is a smooth standard material (roughness 0.3) that mirrors the sky. Its sea dropped by up to 13 levels of 255 in one frame at every swap, about 3 times a second, against about 0.3 levels in a frame between swaps. The diffuse light already eased in over 20 frames, so only the reflections stepped. The owner chose a cross-fade of the reflections over the same span as the diffuse light.

| Option | Verdict |
| --- | --- |
| Blend steps in the generator: after the hand-over, one small draw a frame moves every level of the map a share of the way toward the new levels | Chosen |
| Keep the old levels in a second cube, and let every material mix the two cubes by a weight a frame | Rejected. Every material's environment sample would change, and the frame's group of bindings would gain a cube on both paths. That rebuilds the whole shader set and doubles the reflection's texture reads while a blend runs, for one kind of environment |

How the blend runs:

- **The hand-over.** A refresh's last stage copies the finished levels into a cube of new levels beside the map, in place of the map. That frame draws with the old map.
- **The steps.** Each of the next 20 frames draws every level of the map from the map and the new levels, a share of the way between them, and copies the result into the map. Step `k` of `n` moves `1 / (n - k + 1)` of what is left, so the map holds `k / n` of the way after it, and the new levels exactly after the last. The map itself holds the old levels, so the blend needs one more cube, not two.
- **Shared-exponent texels.** The map is `rgb9e5ufloat`, which no path renders into. The blend's draw packs its texels into the stages' `rgba8unorm` target, as every stage does, and the texels go into the map through a buffer. On WebGPU each level goes through the strip that the chain uses, in the same frame. On WebGL2 a pack and its unpack never share a frame ([implementation notes](../implementation-notes.md#browser-faults)). So the hand-over draws step 1, and each step unpacks the step that the frame before drew, then draws the next. Both paths show step `k` in the same frame.
- **Beside the next refresh.** A blend writes only the map, so the next refresh can run during it. A refresh takes 20 frames, so its hand-over comes in the frame of the blend's last step at the earliest. The core records the blend's step first in its frame.
- **The first fill** still copies into the map at once, so the first frame that draws with the map has its light.
- **A capture** that draws the frame again (`engine.captureFrame()`) skips the blend's steps, since the map already holds that frame's step. A step moves the map from where it stands, so running it twice would move it twice.
- **The numbering.** A blend's steps are `SkyMapStep` commands numbered after the fill's stages: the hand-over is stage 20 and step `k` is stage `20 + k`. A step names no sky. The thread that draws reads the step from the number (`blendStep` in `packages/engine/src/gpu/environment-steps.ts`).

The cost while the sun moves is a fill's stage and a blend step a frame. The sky map cost test (`tests/image/sky-map-cost.spec.ts`) times the hand-over and each step after the fill's stages. It ran on the M-series MacBook Pro, in Chrome, on the branch's code before its commit (base cc54533c9), with the 5-minute load at 10. Each figure is the median of 8 refreshes:

| Path | Each blend step, from its call to the GPU's end | The hand-over | A fill's stages, for comparison |
| --- | --- | --- | --- |
| WebGPU | 0.35 to 0.40 ms | 0.28 ms | 0.37 to 0.88 ms |
| Compatibility mode | 0.34 to 0.36 ms | 0.28 ms | 0.33 to 0.86 ms |
| WebGL2 | 0.63 to 0.70 ms; the last, which only unpacks, 0.88 ms | 0.74 ms | 0.62 to 1.37 ms |
| WebGL2, timer queries | 0.05 to 0.06 ms; the last 0.02 ms | 0.04 ms | 0.13 to 0.51 ms |

A step's time from its call to the GPU's end is mostly the wait for the GPU's end, which every stage pays: by WebGL2's timer queries a step takes a tenth of a fill's stage. So a frame that runs both pays about a tenth more than before.

**On screen.** A frame-exact recording of the Lighthouse demo at dusk (6.3 s from 3.83 s in, at High, 30 frames a second, on the same Mac in Chrome on WebGPU) measured the mean light of a patch of sea, x 0 to 500 and y 850 to 1,050. Before the blend, the patch dropped by 1.1 to 11.3 levels of 255 in one frame at each swap, every 10 frames, against a median of 0.26 levels between swaps. With the blend, no frame stands out from those around it. The largest change in one frame is 2.4 levels, in an even slide of about 20 frames while the sun sets fastest. The spread of the whole frame's change from one frame to the next fell from 2.23 to 0.15.

The blend keeps a cube of the map's levels, 2.1 MB, on both paths. WebGL2 also keeps a pixel pack buffer of 2.1 MB for the step on its way into the map. The engine counts both in its GPU memory figures.

### The diffuse light

| Option | Verdict |
| --- | --- |
| The GPU sums the coefficients from a small level, and the engine reads them back | Rejected. A readback arrives frames later, through a path that each GPU path would need, for 27 numbers |
| The core works them out on the CPU from the same sky model | Chosen |

The core holds a port of the shaders' sky model (`sky_light.rs`), clouds included. It sums the sky over 6 x 8 x 8 squares of a cube, each weighed by its solid angle. It splits the squares within about 32 degrees of the sun into 4 x 4, because the haze's glow there is narrow and bright.

On 12 squares a side without that split, a sun on the horizon puts the coefficients up to 6.4% of the first one off. With the split, they lie within 1.6% of the first coefficient on a grid of 192, for a high sun and for a sun on the horizon. The sum takes about 0.1 ms on a Mac, once per refresh, in the core's frame code, with no allocation.

### The filter's directions

This test compares the sky map with the same sky filtered with 1,024 directions at level 1 and a chain of 16 x 16 directions. It runs on WebGPU, as [D-19](D-19-environment-maps.md) compares the room with the asset tool's map: each channel tone mapped, in steps of 1/255, mean and 99th percentile. The sky had clouds and its sun 11.5 degrees up, the narrowest glow of the test's skies.

| Filter | Level 1 | Level 2 | Level 3 | Level 4 | Level 5 |
| --- | --- | --- | --- | --- | --- |
| 64 directions at every level | 0.29 / 2.62 | 1.18 / 6.19 | 1.74 / 6.81 | 2.55 / 9.50 | 6.34 / 18.68 |
| 64 at level 1, doubled at each level | 0.29 / 2.62 | 0.73 / 3.95 | 0.57 / 2.23 | 0.36 / 1.71 | 0.47 / 2.20 |
| 128 at level 1, doubled at each level (chosen) | 0.17 / 1.67 | 0.30 / 2.17 | 0.33 / 1.38 | 0.19 / 0.85 | 0.19 / 0.74 |
| 1,024 at level 1, with a chain of 2 x 2 or 4 x 4 | 0.01 / 0.19 | 0.01 / 0.23 | 0.02 / 0.26 | 0.02 / 0.29 | 0.05 / 0.35 |

The last row shows that the chain's directions barely matter, and the filter's do. The chosen filter keeps each level's total light within 0.4% of the finer map's. SwiftShader gave the same figures within 0.01.

## Data

The figures in this section come from the plan of 7 stages, one per level. [Stages by faces](#stages-by-faces) compares them with the 20 stages. All Mac figures come from Chrome on a Mac (Apple M5 Max), while other work ran (load 10 to 15), in the runs of pull request #450 (commit `08177b22e`), whose logs are not kept. The sky map test page (`tests/pages/sky-map-cost.ts`) times 8 refreshes with a sun that moves. It times each stage from its call until the GPU has finished it, on a queue with no other work. WebGL2 also gives its timer queries' GPU times.

| Path | Stage 0: the sky | Stages 1 to 5: one level each | Stage 6: the copy | The whole map at once |
| --- | --- | --- | --- | --- |
| Mac, WebGPU | 0.49 ms | 0.42 to 0.65 ms | 0.30 ms | 10.0 ms |
| Mac, compatibility mode | 0.52 ms | 0.44 to 0.74 ms | 0.27 ms | 9.7 ms |
| Mac, WebGL2, from the call to the GPU's end | 0.84 ms | 0.65 to 1.42 ms | 0.55 ms | 10.3 ms |
| Mac, WebGL2, timer queries | 0.46 ms | 0.35 to 0.69 ms | 0.01 ms | |
| SwiftShader on a Mac, WebGL2 timer queries | 10.5 ms | 27.8, 13.6, 6.9, 3.3 and 1.9 ms | 0.14 ms | |

Without one render pass for the whole chain, stage 0 takes 0.96 ms on WebGPU. On the software GPU, stage 1 costs most: its level has the most texels. On a slow phone, that stage is the one to watch. On WebGL2, these runs' stage 0 took the upload of the refresh before it ([Stages by faces](#stages-by-faces) says why).

**Cloud devices, a rough guide.** The device runner's `sky` plan ran both test pages on BrowserStack Automate at ea5cb60eb: runs `20261009-030547-sky` and `20261009-030816-sky`. Neither browser gave WebGL2 timer queries. So every figure runs from the stage's call until the GPU has finished it. On a Mac, that wait added 0.3 to 0.7 ms to each stage. The cloud's Galaxy S24 has no WebGPU adapter, so it ran WebGL2 only. Its display ran at 30 Hz.

| Device and path | Stage 0: the sky | Stages 1 to 5: one level each | Stage 6: the copy | The whole map at once |
| --- | --- | --- | --- | --- |
| iPad 10th (A14), Safari 27, WebGPU | 3.12 ms | 3.48, 2.94, 3.24, 2.08 and 1.58 ms | 1.08 ms | 89.3 ms |
| iPad 10th, compatibility mode | 5.02 ms | 4.08, 4.08, 3.84, 2.80 and 2.12 ms | 1.42 ms | 30.1 ms |
| iPad 10th, WebGL2 | 3.50 ms | 3.40, 1.94, 1.46, 1.50 and 1.22 ms | 0.70 ms | 111.6 ms |
| Galaxy S24 (Xclipse 940), Chrome 152, WebGL2 | 3.96 ms | 6.09, 3.84, 2.95, 3.59 and 4.81 ms | 2.63 ms | 50.2 ms |

Each figure is the median of 8 refreshes. The longest single stages were 7.97 ms on the S24 (stage 4) and 8.28 ms on the iPad in compatibility mode (stage 3).

- As on the software GPU, the first filter stage is the S24's slowest, at 6.09 ms. It passes the line of 4 ms that splits a stage by faces. So do the S24's stage 5 (4.81 ms) and the iPad's stage 0 in compatibility mode (5.02 ms). Stage 5 filters the second smallest level, so much of the S24's time there is the wait for the GPU's end, not the filter. Timer queries would tell the two apart, and neither phone has them. On WebGL2, the stage 0 of both devices may also have taken the upload of the refresh before it, as a Mac's did.
- On every path of both devices, the new sky's light showed 6 frames after the move, as on a Mac.
- The cloud devices have not run the 20 stages.

**Time to the new light.** The sky refresh test (`tests/image/sky-refresh.spec.ts`) moves the sun and captures every frame after the move, with the drawing held to 20 frames a second. On all three tiers, the mirror sphere's reflection and the rough sphere's diffuse light keep the old light for the move's frame and the next 19. From the 20th frame after the move, both move a twentieth of the way a frame, in linear light, and show the new light whole from the 39th frame. At 60 frames a second, that is 333 ms and 650 ms from the move. When a refresh is under way at the move, the new light can take up to 39 frames to start. Before the blend, both showed the new light whole from the 19th frame; with 7 stages, from the 6th frame.

**A sky that keeps moving** past a step faster than a fill takes keeps the map drawing, one stage a frame. That costs under 1.1 ms of GPU time per frame on a Mac. A sketch that moves the sun in steps pays only after each step ([A map draws again only for a change that shows](#a-map-draws-again-only-for-a-change-that-shows)).

**Memory.** Beside its 2 MB map, a sky map keeps its chain of 9 levels (2.1 MB), the cube of new levels that a blend reads (2.1 MB) and the texture that the stages draw into (1,536 x 511 texels, 3.1 MB). It also keeps its levels on their way into the map: on WebGPU a buffer of 2.1 MB and a strip of 1.6 MB, on WebGL2 three pixel pack buffers of 2.1 MB. That is about 11 MB in all on WebGPU and 13 MB on WebGL2. The engine counts them in its GPU memory figures, and frees them with the map.

**Allocation.** `bun run bench:allocation --sky-environment` lights S1 with the sky's environment and moves the sun in every frame. So a stage that draws runs in 19 of every 20 frames. The sky map's places stay within their budgets on both paths. Each stage makes one object that the browser returns: on WebGPU its render pass's encoder, 15 bytes per frame on average, and on WebGL2 its fence, 15 bytes per frame. Three places need care to allocate nothing:

- The image table's `generator()` returns a new pair, so the stage command reads the code with `generatorCodeFor()`, which makes none.
- A `for...of` loop over a step's targets allocates in the render worker's stage, so the stage uses an index loop.
- The WebGL2 backend forgets its bindings after the room's generator. Setting `length = 0` makes the arrays grow again with the next draws. `fill(undefined)` takes Chrome's slow path of `fill` on these sparse arrays, at 390 bytes per frame. A loop that stores `undefined` in each entry allocates nothing ([implementation notes](../implementation-notes.md#hot-paths-without-allocation)).

**Download size**, against main's build, after Brotli:

| File | Main | This change |
| --- | --- | --- |
| The pipelined start | 137.5 KB | 137.7 KB |
| `js/sketch-worker.js` | 45,891 bytes | 46,009 bytes (+0.3%) |
| `js/render-worker.js` | 35,738 bytes | 35,907 bytes (+0.5%) |
| The environment generators' code, `js/*-environment-generator.js` | 2,801 bytes | 4,508 bytes (+61%) |
| The environment shaders, `js/shaders-environment-*.js` | 4,833 to 4,925 bytes | 7,073 to 7,220 bytes (+46%) |
| The sky's shaders, `js/shaders-sky-*.js` | 3,785 to 4,898 bytes | 3,970 to 5,091 bytes (+4 to 5%) |
| The core, `null3d_bg.wasm` | 342,842 bytes | 346,801 bytes (+1.2%) |

The start grows by about 290 bytes. That is the call `assets.skyEnvironment`, which must exist before its first use, and each backend's handling of the stage command and of the map's cleanup. The rest of the work loads with the generators' code on first use. `timeOfDay` lies in the start's module, but no start file holds it: a page that does not import it drops it. The sky's shaders grow because they call the shared module `null3d::atmosphere` with its settings in a struct. Their pixels stay the same: the sky image tests pass against references made without the module.

## Time of day

| Option | Verdict |
| --- | --- |
| A function that returns the values of a time of day | Chosen |
| A call that applies them, such as `scene.setTimeOfDay(hours, { sun, fog })` | Rejected. It would need the sketch's light, its fog's curve and density, and the post settings, and it would overwrite them. Scenes differ in all three |
| A recipe in the docs only | Rejected. The values need the sky model in code. The showcase scenes and ports of three.js's time-of-day presets all need them |

`timeOfDay(time, { heading, noonElevation, noonSide })` takes an hour from 0 to 24, or a preset:

- `afternoon`, 15:00;
- `goldenHour`, 17:36, with the sun 5 degrees up;
- `blueHour`, 18:24, with the sun 5 degrees down;
- `night`, 23:00.

The sun rises toward +X, stands toward -Z at noon, 60 degrees up by default, and sets toward -X. `heading` turns that path about +Y. `noonSide: 'south'` leans the path so the noon sun stands toward +Z, as a scene north of the equator sees it.

How it works out each value:

- **The sky's air.** Turbidity goes from 2.5 to 4 and Rayleigh from 1.2 to 2 as the sky's sun nears the horizon, which warms a low sun. Under a moon above 45 degrees, the night has the air of a high sun. The model is made for a sun, so a low moon would draw a sunset's glow on its side. The sky 10 degrees up toward a moon at 13 degrees would be 30 times brighter than at midnight. So as the moon sinks to 15 degrees, Rayleigh falls to 0.8 and the haze's Mie coefficient from 0.005 to 0.0002. The dusk's air clears to these values from 4 to 8 degrees after sunset, before the moon's sky fades in. The sky toward the moon then stays blue and under four times its midnight brightness.
- **The sky's brightness.** three.js's sky reaches about 5 at the horizon by day. Lights take colors from 0 to 1, and a bright sun is about 3. So by day `skyIntensity` is 0.15, which brings the sky into the lights' range. The sun then outshines the sky's diffuse light about two to one.
- **The sky at dusk.** three.js's sky dims a hundredfold as its sun reaches the horizon, and goes dark about 2 degrees below it. So below 8 degrees, the sky's average light follows a table. It is 0.03 at sunset, 0.008 at 6 degrees down (blue hour) and 0.003 at 12 degrees down (night), in log space between them. Under the horizon, the sky keeps its own sun at 1.2 degrees down, which keeps the sunset's glow. From 6 to 12 degrees down the moon's sky fades in over it ([The night sky](#the-night-sky)).
- **The main light.** By day it is the sun, colored by the air that its light crosses: three.js's extinction in the sun's direction. Its intensity is 3.2 times its brightest channel. It fades over the last 6 degrees to the horizon, and is 0 once the sun has set. The moon stands opposite the sun, so it rises as the sun sets: a cool white of intensity 0.4. Its light starts at 0 with the sun 5 degrees down and is full at 21 degrees down. One directional light serves both. Between the two it gives no light, and only then does it turn ([The sun and the moon set](#the-sun-and-the-moon-set)).
- **The fog's color.** It is the sky's light 3 degrees up, averaged all around, times `skyIntensity`. At dusk it turns to the sky's average color, since only the sunset's side glows. The look of every day-cycle scene was tuned with a color past 1 scaled down to 1, and the owner kept that scale ([D-491](D-491-colors-of-light-above-1.md#day-cycle-fog)).
- **The ambient light.** It is the sky's light 35 degrees up, averaged all around, about its average over the sky. An ambient light of π times that lights a surface as that sky does. A scene lit by the sky's environment needs none.
- **The exposure.** It is 1 above 15 degrees, 2 at sunset, 3 at 6 degrees down and 3.5 at night, linear between them.

The image tests `time-of-day-*` draw the four presets with the sky's environment, the sun or the moon, fog and the exposure. Spheres from mirror to rough show the light, on all three tiers.

### The night sky

A sky whose own sun sinks under the horizon at night is black. three.js's sky gives no sun light past its cutoff, about 2.3 degrees down. What is left is its flat night term, a gray of 0.1 times the air's extinction. Take the sun 3 degrees down and the dusk table's average at 0.0015. At an exposure of 3.5, the tone curve maps that gray to black. The night sky then shows sRGB (4, 4, 3) at the zenith and (3, 3, 2) at 35 degrees up. Its horizon is (0, 0, 0), and its fog (3, 3, 2).

So the night sky is lit as by day, from the moon's place, and dimmed with `skyIntensity`. This is the "day for night" sky of film. That light is blue, and luminance weighs blue little, so the sky shows as a navy blue. The sky's average luminance follows the dusk table, whose night value is 0.003 (see below).

How the sky gets from the sunset's sky to the moon's sky:

| Option | Verdict |
| --- | --- |
| A: turn the sky's sun along the arc between them from 6 to 12 degrees down | Rejected. The arc crosses the horizon and passes over the zenith. `skyIntensity` scales the sky's average to the table, so a low sun's glow and a high sun's glow both flare. Halfway, the horizon on the sunset's side reached sRGB (254, 238, 208), and 12 minutes of the day later the zenith reached (51, 88, 123) |
| B: switch at 12 degrees down | Rejected. One frame jumps from the dark gray sky to the navy one |
| C: in steps of the sun's height: sink the sky's sun past the cutoff so the sunset's glow fades out, move it to the moon's side there, then raise it to the moon's place | Rejected by the owner. It ran for 12 minutes of the day near black (sRGB (13, 13, 11) down to black), and then a dim warm glow rose on the moon's horizon as the sun rose there, like a second sunset |
| D: draw two skies and fade the sunset's sky straight into the moon's sky | Chosen by the owner, from contact sheets and animations of C and D on the time-of-day test scene and the lighthouse demo. No frame goes dark, and no warm glow rises on the moon's side |

How option D works, by the real sun's height:

- Above 6 degrees down, the sky is the sunset's sky, its sun held at 1.2 degrees down. The second sky, the moon's, takes 0.2% of the light, enough for the rising moon's disc to show.
- From 6 to 12 degrees down, the sky background draws a second sky, the moon's, and adds its light to the first. The share of the moon's sky rises with a smoothstep from 0 to 1. Each sky is scaled so that its average alone matches the dusk table, and each takes its share. The air clears from the sunset's haze to the moon sky's clear air. The fog and the ambient light add both skies' colors in the same shares.
- Below 12 degrees down, the sky is the moon's sky alone. Its sun is the moon's place, and the second sky's weight is 0.

The sky's settings carry the second sky as `secondSunPosition` and `secondSkyWeight`, the weight of its light beside the first sky's. The background's uniform block and the sky map's settings had spare values. The second sun goes in two of them as a heading and an elevation, and the weight in the last. The background and the sky map's chain run the sky model a second time only while the weight is above 0. So a sky with no second sky costs nothing more.

The core's diffuse light adds the second sky's coefficients at the weight, since they are linear in the light.

At dawn the same blend runs the other way. A unit test samples the day from 18:18 to 19:00 and from 5:00 to 5:42. Each sky's light, the air, the fog, the ambient light and the exposure change by steps that shrink fivefold with the time step. So no value jumps.

The owner chose the night sky's brightness from three levels (1x, 2x, 3x) at 21:00. The dusk table's night value is 0.003, twice the lowest level's 0.0015.

The night sky's figures, from the helper's sky model with three.js's ACES curve at an exposure of 3.5, at 23:00:

| Where | sRGB, sun sunk 3 degrees | sRGB, moon's sky at 0.0015 | sRGB, moon's sky at 0.003 (chosen) |
| --- | --- | --- | --- |
| Zenith | (4, 4, 3) | (0, 1, 7) | (0, 4, 18) |
| 35 degrees up, toward the moon | (3, 3, 2) | (2, 11, 27) | (5, 26, 52) |
| Horizon, toward the moon | (0, 0, 0) | (22, 39, 47) | (43, 71, 82) |
| Horizon, away from the moon | (0, 0, 0) | (7, 18, 24) | (19, 37, 46) |
| Fog | (3, 3, 2) | (0, 3, 12) | (1, 9, 27) |

The ambient light's color is (0.13, 0.38, 1), a dim blue. The sky's environment gets the same blue from the same sky, and its diffuse light matches. The sky's sun disc draws a small moon in the main light's direction. Its light is the sun's disc times `skyIntensity`, bright enough for bloom to give it a halo. The disc rises from the horizon as the sun sets. `showSunDisc: false` hides it.

### The sun and the moon set

The owner's rule: once the sun has set it does not show, also to a camera that sees under the horizon, and it lights nothing until it rises again. The same holds for the moon.

- **The disc.** The sky's shader draws the disc only above the horizon, so the line cuts a sinking disc. The edge of the cut is as soft as the disc's own. The sky under the horizon keeps the glow of the air at the horizon, as three.js's sky does.
- **The light.** `timeOfDay` gives no main light from the moment the sun's middle reaches the horizon until the sun is 5 degrees down, in both models. The light turns from the sun's place to the moon's in that time.
- **The brightness.** After sunset the scene's light, times the exposure, falls once to its least and then only rises to midnight. A moon that is already 25 degrees up at sunset breaks this: the main light then goes from 0 to more than half its golden hour strength within half an hour. The picture flashes. So the moon has no lowest height.

Dawn is the mirror of dusk. The unit tests of `timeOfDay` walk the whole day in small steps for these rules, and `set-sun.spec.ts` looks under the horizon on each GPU path.

## A map draws again only for a change that shows

A refresh for every change of the sky would keep a map drawing in every frame while its sun moves. It would draw forever while its clouds drift, even with a still sun. So a map draws again only when its sky moves past a step that a viewer would see. One last fill captures the sky exactly when its sun comes to rest.

### The rule

Each frame, a map compares the sky it holds with the scene's sky, in the values that its draws read:

- **The suns.** Each sun, the second sky's included, stands within half a degree of the map's. The comparison uses the sine of the turn, from the cross product. A cosine rounds a turn under two degrees to 1 on a sun hundreds of thousands of units away, which is exactly the turn that a map weighs. It would read every small turn as no turn at all. The test that steps a sun by a tenth of a degree fails with it.
- **The colors.** Each value lies within a fiftieth of the map's, relative to the larger. For the analytic sky these are the Rayleigh coefficient that the shader scatters by (the setting less what a sun sunk far below the horizon takes from it), the turbidity, the Mie coefficient and its directional factor, the cloud scale, speed, coverage, density and elevation, the second sky's weight, and the gain that matches the analytic sky to the physical one that it stands in for. The physical sky adds its sun's and moon's lights, its stars, its haze, its ozone, its ground albedo, its altitude, the scene's scale and the camera's height. A height under half a kilometer counts as half a kilometer, so a camera near the ground climbs 10 meters, as the physical sky's own tables wait for.
- **The clouds.** Their pattern drifts by less than a tenth of a cell. The shaders read the pattern at a thousand times the clock times the speed, so at three.js's speed a tenth of a cell is about five seconds. A sky that draws no clouds keeps as still as it likes.
- **The sun's disc flag counts for nothing.** A map draws no disc, since the scene's directional light gives the sun's own light.

A sun that stops between two steps would leave the map up to half a degree behind for good. So a sky whose values held from the frame before counts as at rest, and a map that does not hold it exactly then starts one last fill. The clouds are left out of that test: they drift on their own, and their step draws the map again anyway.

The rule lives in `MapSky::compares` in `crates/null3d-render/src/sky_maps.rs`. The analytic sky and the physical sky's panorama both follow it, and the panorama is drawn only in a frame whose fill starts.

A map that shows a sky layer fills for the layer as well as for the sky. It fills when the layer is installed, replaced, removed or changes its values, and every `refresh` seconds that the layer asks for, one second by default, counted from the end of the fill before. A fill cannot start until the last one ends, so a layer at the default rate fills about 45 times a minute at 60 frames a second, and its map draws a stage in 15 of every 60 frames: a fill of 20 frames, then 60 frames of waiting. The figures below are for a map with no layer ([D-242](D-242-sky-layers.md)).

### What it saves

A fill takes 20 frames, one stage a frame, so a map can start a new one only after the last ends. The unit test `a_day_cycle_draws_the_sky_map_only_for_the_frames_its_sun_steps` (`crates/null3d-render/tests/sky_maps.rs`) counts the frames that record a stage, at 60 frames a second with the built-in map's stages, for a sketch that writes its sky in every frame. It counts 1,800 frames, half a minute, and prints each case's count. One fill every 20 frames gives the fills a minute. [Benchmarks](../benchmarks.md#sky-map-refreshes) shows the command and its output, and commit `78626b299` records the run behind the table. Without the rule, every one of those frames draws a stage.

| Sun | Frames that drew a stage, of 1,800 | Fills a minute | Share of the frames |
| --- | --- | --- | --- |
| Still, with the default clouds drifting | 100 | 10 | 6% |
| An hour a day, 0.1 degrees a second | 100 | 10 | 6% |
| A ten-minute day, 0.6 degrees a second | 700 | 70 | 39% |
| The showcase's Auto day, 80 seconds, at 4.5 degrees a second | 1,794 | 179 | 100% |
| A day a minute, at 6 degrees a second | 1,796 | 179 | 100% |

A stage costs about 1 ms of GPU time on a MacBook Pro (the sections above). So a still sky with drifting clouds gives back about 0.93 ms of every frame, and an hour-long day the same. The ten-minute day gives back about 0.6 ms. A day a minute keeps the map drawing in every frame, because a fill of 20 frames cannot take the place of a step every 5 frames. [Benchmarks](../benchmarks.md#sky-map-refreshes) says how to take the counts again.

### Prices

- A map can show a sun up to half a degree, a color up to a fiftieth, and its clouds up to a tenth of a cell, away from the picture's. The sky step test weighs those steps in the picture: it sinks the sun from 8 to 6.5 degrees above the horizon, where its light changes fastest, in three half-degree steps, and no two frames may lie more than 8 levels of 255 apart. The light must also move in at least three steps, so a map that drew the sweep in one go fails it. In one run for commit `08b523c61`, whose log is not kept, each step measured 3 to 4 levels, and the sweep moved the light about 11 levels. That run covered WebGPU, compatibility mode and WebGL2, on a Mac's GPU and on its software GPU.
- A sun that crosses a step in under 20 frames keeps the map drawing in every frame. That is 1.5 degrees a second and faster, and it covers the showcase's own day cycle.
- A scene whose sun rests while its clouds drift keeps clouds in its reflections that stand up to five seconds behind the sky's own. The alternative draws the map in every frame for as long as the page runs.

## Decision

- `assets.skyEnvironment()` makes the map of the scene's sky, which follows the sky with no call. The core refreshes it in 20 stages split by cube faces, one a frame, and blends each refresh's levels and diffuse light in over the next 20 frames.
- The sky map's filter takes 128 directions at level 1, and its chain 2 x 2 directions.
- A map draws again only for a change that a viewer would see, and once more when its sun comes to rest.
- `timeOfDay` returns the values of a time of day, and the docs show how to apply them.

## Consequences

- The cloud's S24 and iPad 10th have run only the plan of 7 stages ([Data](#data)). Three of its stages passed 4 ms there, by figures that include the wait for the GPU's end. They are the S24's stages 1 and 5 on WebGL2, and the iPad's stage 0 in compatibility mode. The `sky` plan has not run the 20 stages on the cloud's S24, nor on the owner's S24+ (WebGPU and WebGL2) and iPad. The S24's level 5 may still pass 4 ms, since no split by faces shortens it. Only a split of each texel's directions over frames would.
- A refresh takes 20 frames, and its blend 20 more, so the light starts to follow a moved sun about 330 ms later at 60 frames a second, and is whole about 650 ms later. On a Mac, the 20 stages take twice the GPU time of 7, though no frame's share grows.
- A sun that moves in every frame pays a blend step in each frame beside a fill's stage. The blend's steps have not run on phones.
- Each sky map keeps about 11 MB of GPU memory for its stages and its blend, 13 MB on WebGL2. A second sky map is rarely useful, since every sky map shows the one sky.
- A held frame fills its sky map whole in one frame, so no blend step runs in it. The light shafts picture follows the demo's exact hour.
- The sky model has three copies: the shaders' `null3d::atmosphere`, the core's `sky_light.rs` for the diffuse light, and the clear sky in `time-of-day.ts`. A change to three.js's sky must change all three. The sky refresh test and the time-of-day image tests compare the first two, through the rough sphere's diffuse light.
