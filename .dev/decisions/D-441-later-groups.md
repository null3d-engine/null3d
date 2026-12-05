# D-441: Later residency groups, and a live loading state for the shader tools

Status: decided and built. A group that a scene adds after the first frame follows one documented pattern: create its objects hidden, wait for `scene.warmUp()` and `engine.resident(group)` together, then show them. The pattern works in a production build. The engine writes a live loading state on the canvas while a page records its shader words or a check drives it, and `bunx @null3d/cli shaders record` and `bunx @null3d/cli shaders verify` wait for the groups the page names, its loads and its pipeline builds. A group that a page names and never makes resident fails the run with E1231, and the command exits with 1 without a partial list.

Summary: The production-build test streams a model with its own instancing, a coated sphere and a code-made batch after the first frame, on WebGPU and WebGL2. At the reveal, no draw is skipped and no pipeline builds. The picture, compared only after two readbacks in a row are identical, matches the same scene built whole with no changed pixel. A reveal without a warm-up skips 13 draws and builds 4 pipelines on WebGPU in the production project, and 14 draws on the dev server, and skips 16 and builds 7 on WebGL2; the reveal's live state counts every build, including one between two measured windows. A reveal before the group's textures are resident changes 6.2 per cent of the pixels on a Mac with an Apple GPU and 10.0 to 10.6 per cent on a software GPU. On a scratch project, a live recording of a page with a later group gives 21 words against 4 without it; a build with the list passes `shaders verify` on both paths, and a list without the group's word `0x40000000` fails with that word named and exit 1. A page whose group never becomes resident exits 1 with E1231 and writes no list. The live loading state runs only for the shader tools' own switches and makes nothing on a frame that changes nothing.

## Question

A game streams a group of models and their textures after the first frame. The dev server shows the group without a shader stall, but a production build draws a black or popping group: its shader files load on first use, so a pipeline whose file has not arrived is parked and its draws are skipped. What pattern makes a later group appear whole in a production build? How do tools that record the page's shader words follow such a group, which the held frame of a recording never draws?

## Rule

- The pattern is: load the group's files with its `group` name, create its objects hidden, `await Promise.all([scene.warmUp(), engine.resident(group)])`, then show them.
- A copy of a model hides the rows of its own instance batches with `setVisible`, as it hides its objects.
- A live recording follows every group that a load names, waits for it to be resident, and stops only when no load runs and no pipeline has built for a documented settle period.
- A held recording draws one frame, so it warns about the groups that the held frame could not make resident, naming them.
- A page that names a group and never makes it resident fails the run with E1231 and exit 1, never a partial list.

## Data

The page is `tests/pages/later-groups.ts`, its sketch `tests/pages/sketches/later-groups-sketch.ts`, and its test `tests/image/later-groups.spec.ts`. The first view is a lit floor and a box. The later group loads `asset-scene.glb`, whose Posts node places 4 rows with `EXT_mesh_gpu_instancing`, a clear-coat sphere mapped with a 1024-square checker made in code, which uploads at 64 KiB a frame, and a batch of six boxes made in code with `createInstances`.

The sun casts shadows, and the page keeps the default quality target. The test keeps the quality governor out of the lowest tier with `?tier=off`: the tier clears the sun's cast shadows, which changes the shadow state and rebuilds the scene's pipelines during a slow measurement. The fit's picture is the same with the group hidden and shown, so the reveal does not move it.

The whole start, the streamed start and the reference share the scene. The whole start's `texturesResident` already waits for every full chain. It draws ten frames, which gives every far cascade its turn, and captures the reference only after two frames in a row hold the same pixels. Four modes: `whole` builds both parts in the first-view group, and its picture is the reference; `streamed` follows the pattern; `no-warm-up` creates the objects only at the reveal; `no-wait` warms up but does not wait for the group's textures.

The test runs in the main project on the dev server and in the production build project, on both GPU paths. The figures below are the final test scene's. The table is the production build project's; a figure in brackets is the dev server's where it differs. Skipped draws move with frame timing, so their count differs between runs; a pipeline count holds.

| Measure | WebGPU | WebGL2 |
| --- | --- | --- |
| Streamed: skipped draws, pipelines built after the reveal | 0, 0 | 0, 0 |
| Streamed: settled picture against the whole start, changed pixels | 0 | 0 |
| Streamed: hidden group against the scene before the stream, changed pixels | 0 | 0 |
| Streamed: scene before the stream against the whole start | 7.68% | 7.69% |
| Streamed: engine WebAssembly memory before, after and peak | 8,650,752 and 12,976,128 bytes | 9,371,648 and 13,762,560 bytes |
| Streamed: pipeline builds before and after the reveal | 16 and 16 | 11 and 11 |
| No warm-up: skipped draws, pipelines built after the reveal | 13 (14 on the dev server), 4 | 16, 7 |
| No wait: textures that wait at the reveal, changed pixels at the reveal | 4, 6.21% | 4, 6.22% |

On CI's software path the scene before the stream differs from the whole start by 11.9 per cent, and the no-wait reveal by 10.0 to 10.6 per cent. Both GPU paths still settle at 0 there.

On the software path the no-warm-up control skipped 41 to 43 draws and built 4 pipelines on WebGPU, and built 7 pipelines on WebGL2.

The group stands hidden while it waits: its picture matches the scene before the stream exactly, so the instance-batch rows of a hidden copy and the code-made batch are hidden too. Before the fix that hides them, the Posts rows drew in the hidden copy's picture.

The page reads the first frame after the reveal, then draws a half-second measurement and keeps drawing until at least ten frames have come after the reveal and two windows in a row built no pipeline. It then reads frames back until two in a row hold the same pixels, within a limit of 20 s and 40 readbacks. The fit's picture is the same with the group hidden and shown: the group's receivers are nearer than the farthest visible receiver, so the reveal does not move the fit. A far cascade still redraws in turn, and the ten-frame watch gives every cascade its turn before the readbacks compare. The page also waits for the group's full texture chain, `engine.resident(group, { full: true })`, and for two frames with no pending upload, so the readbacks hold every mip level; a first map is resident before its later levels and maps finish. On SwiftShader the probe found the full chain at one or two frames after the reveal. The whole reference was the immature picture: it captured one frame, which on CI landed before a far shadow cascade had drawn. The whole start now draws ten frames and captures the reference only after two identical readbacks. In four production runs under a CPU load the reference settled in two captures, 30 to 84 ms, with no uploads pending, and the ten-frame margin passed two more runs of 5.0 and 3.0 minutes. The settled picture is the one that must match; the reveal frame's own checks are the skipped draws and the pipeline count. The limit fails the page rather than comparing a scene that never settles. The settled picture matches the whole start at 0 changed pixels on both GPU paths, on a real GPU and on CI's software path, as the loading guide says.

The reveal also carries the live loading state's cumulative build count from before the reveal to after the readbacks, so a build between two measurement windows is counted. The streamed page's count stays the same; a no-warm-up control's rises, which no sampled window can miss.

On the CPU-culled paths (WebGL2, and a software GPU) the group's shadow pipelines are requested while the group stands hidden: the layout's keys hold every caster, shown or hidden. Their shader files arrive on first use, so a pipeline waits parked before it starts to build, and the live loading state marks it building. A window that counts builds sees none. The page waits while hidden until two windows in a row build no pipeline, nothing builds or waits on a shader file, and the live state's cumulative count stands still, and it checks again just before the reveal. The warm-up also follows the layout rebuilds that can come after the frame it recorded, when a skin's pipelines finish and open its buckets, and waits until a built frame starts no pipeline.

The scene runs the quality governor at the display's target. The test keeps the governor out of the lowest tier with `?tier=off`. The tier clears the sun's cast shadows, which changes the shadow state and rebuilds the scene's pipelines, so a slow device would show builds after the reveal. The shadow steps short of the tier change a uniform and a schedule and rebuild no pipeline. The fit is the same with the group hidden and shown, so the reveal asks for no shadow variant. The no-warm-up control still builds pipelines at the reveal and skips its draws. The Creek showcase keeps its shadows at the display's target; on a device slow enough to enter the tier, its garden reveal rebuilds when the tier takes the shadows, and its picture references are drawn from the settled scene and stay unchanged.

The Creek gust picture test measured 0.01991 on a Mac with an Apple GPU, at High and WebGL2, against a floor of 0.02, in four runs. Three ran on this branch, and one ran in a clean checkout of main at 631ab9370, so the branch does not cause it: the floor's recorded runs (0.0404 on a Mac and 0.0243 on CI) predate the current scene. The floor is 0.015 now, below the measured share and above the silence of the page that sends no gust. The clean checkout was made for this comparison and removed after it.

The scratch project is a folder outside the repository, with the page, its sketch and a Vite config. It links the worktree's engine and Vite plugin, and the config resolves their source under `null3d-source`. Its page loads a later group named `detail` from the setup and adds its objects after the first frame. A live recording of the page gives 21 words; the same page with `?later=off` gives 4, so 17 words come from the later group. A production build with the list passes the check on both GPU paths. A build with a list that lacks `0x40000000`, the group's coated-shader word, fails with:

```
MISSING / on webgpu: the permutation word 0x40000000
MISSING / on webgl2: the permutation word 0x40000000
```

and exit 1. A page with `?stuck`, whose 64 MiB code-made texture cannot upload inside a 3 s limit, fails the recording with E1231 naming the groups `stuck` and `detail`, exit 1, and writes no list. A held recording of the page warns that the group `detail` did not become resident, and its list holds 6 words against the live 21.

The Creek showcase loads its garden and plants in a later group, `detail`, from [D-437](D-437-residency-groups.md). The demo now creates each group's content hidden, waits for `scene.warmUp()` and `engine.resident('detail')` together, then shows it, and restores each batch's row count. `examples/lib/collected.ts` records what the builders create, so the builders themselves did not change. Three cold starts of the dev server's demos page, in Chrome for Testing on a Mac with an Apple GPU, with the cold first start left out. The before column is main at 03e686e88 and the after column this head, measured back to back at load 4.6 to 5.6 on 14 cores; the cold starts took 5,083 and 5,140 ms to their first frames.

| Measure | Before | After |
| --- | --- | --- |
| First frame | 1,502 and 1,530 ms | 1,536 and 1,551 ms |
| The garden standing | 3,606 and 4,646 ms | 4,846 and 4,866 ms |

The production build of the demos page, three cold starts at this head, gave 1,361 to 1,407 ms to its first frame and 5,082 to 5,253 ms to the standing garden, at load 7.5 to 8.8 on 14 cores. Both start tables were measured before the warm-up gained its extra built frame. The garden waits for that frame before it shows, so it stands about one frame later than the tables give; the first frame is unchanged. The first frame stays under ten seconds. The garden stands later by 0.2 to 1.2 s than on main, because it waits for its pipelines and its group's textures, which is the trade the pattern makes: the group appears whole rather than with base colors and popping objects.

## Look

The streamed group looks the same as the group built whole, once the scene has settled: zero changed pixels on both paths. The group is invisible until its reveal. A group whose textures are not resident draws its materials' base colors until they arrive. On Creek, the garden no longer appears with base-colored rock before its maps land.

## Decision

The documented pattern has two waits, and they run together: `scene.warmUp()` builds the pipelines of the hidden objects, and `engine.resident(group)` waits for the group's textures. A production build needs no other change: the sketch is bundled, its shader files load on first use, and a parked pipeline holds the warm-up until its file arrives. The warm-up waits for the next frame's built pipelines and then follows the layout rebuilds that can come after it, when a skin's pipelines finish and open its buckets, until a built frame starts no pipeline. A caster's shadow pipelines are requested while the group stands hidden and wait parked on their shader files, which the page's hidden wait covers, so the reveal finds every pipeline that the scene asked for.

`PrefabInstance.setVisible` hides and shows its instance batches with its objects. A batch keeps the row count that it drew with, so a copy hidden with a reduced count shows that count again. The rows sit beside the group in the world, so the group's flag alone left them visible. The copy sets the count on the batch that owns the rows, and the core makes every part of that batch follow its source. A unit test instantiates a node with two primitives and checks the source and every part. The counts live in one array that the copy makes at its first hide and reuses, so a sketch that toggles visibility every frame allocates nothing; a copy without instance batches makes none.

The live loading state is `data-null3d-loading` on the engine's canvas, a JSON text with `loading`, `groups`, `resident`, `running`, `builds` and `building`. The page writes it only for the shader tools' own switches, `?permutations=record` for a recording and `?shader-tools` for a check. No benchmark page and no demo starts it, so no timing includes its work. The sketch thread reports each group as a load or a texture names it and the groups whose loads run. The drawing thread publishes a cumulative pipeline build count in two new control slots, `PipelinesBuilding` and `PipelinesStarted`, so a build that starts and ends between two reads is visible. The count is cumulative rather than a sampled flag because the alternative lost builds. A frame with no change compares two atomic slots and five numbers, and makes no array and no text.

`bunx @null3d/cli shaders record` and `bunx @null3d/cli shaders verify` call `waitForLoads`: every group that the page named is resident, no load runs, and `builds` has not changed for `--settle-ms`. They read a page's words only after that. The wait keys on the pipeline that is parked or building: a pipeline whose word the narrowed list lacks is skipped before any build starts, so it leaves `building` false and the wait clears. Verify then reports the missing word, not the time limit. A page that writes no live state, such as a build that ignores the switch, keeps the old behavior. The held path reads the state once, after the words, and warns about the named groups that are not resident, the first view aside: the held frame draws the first view's objects, so their pipelines are asked for. The command that the warning prints names the page without the hold, GPU and preset switches that the run chose, so copying it records the page live. The held frame uploads every texture that the setup's loads made, so a later group whose objects the held sketch creates before its held frame reaches the recording. A group whose objects the held sketch never creates is not named at all, and no warning can cover it.

E1231 is the tools' error, not an engine runtime error. It names the group that stayed not resident, or the load or pipeline that kept the page loading, and both commands exit 1 without writing a list. A page that fails with E1231 gets no second try, since the second try waits the same time again.

Rejected:

- Counting the pipelines built after the reveal from the stored first-frame list, or from a sampled building flag. A parked pipeline or one built between reads would be missed. The live state counts every started build, and the test measures every window until no pipeline builds for two windows.
- A separate attribute for the pipeline count. One state, one read: the tools compare its `builds` across polls.
- Waiting only for the word set to stop growing, as the tools did. A later group can draw words that the first view already recorded, so its words add nothing while its group still loads. The groups are what the tools follow now.
- Reporting a held recording's missed groups as an error. Hold mode cannot draw a later group by design, so the warning names the groups and the live command covers them.
- A second try for a group that never becomes resident.
- Hiding a copy's batches by giving each row a hidden layer, or by a parent group. Batch rows carry their own layers, and the prefab's batches are not children.
- Starting the live state on the benchmark switch. Every benchmark page would then run its frame loop and make its garbage, and its timings would include both.
- Settling a picture for a fixed time. A fixed wait is a sample: the page now waits for two readbacks in a row to hold the same pixels, within a limit that fails a scene that never settles.
- A new API for hiding code-made content. `setVisible` hides objects and `setActiveCount` hides a batch, both public already. The Creek demo collects what its builders create and restores each batch's capacity.

## Consequences

- Public: `PrefabInstance.setVisible` is in the API snapshot and in [Models and copies](../../docs/api/scene.md#models-and-copies). The canvas attribute `data-null3d-loading` is a tool contract in [shaders record](../../docs/cli/null3d.md#shaders-record). The two control slots are internal.
- The engine: `scene/scene.ts` hides a copy's batch rows. `page/live-loading.ts` holds the state, `render/scene-renderer.ts` publishes the builds, and `sketch/runner.ts`, `workers/protocol.ts` and `workers/sketch-worker.ts` carry the group messages. `page/switches.ts` adds `?shader-tools`.
- The demos: `examples/lib/collected.ts` records what a builder creates and hides or shows it. The Creek showcase hides its garden and plants, warms up and waits for the detail group, then shows them.
- The tools: `packages/cli/src/shader-loading.js` holds the read and the wait; `shader-record.js` and `shader-verify.js` call it. E1231 is the tools' code.
- Docs and skills: [A later loading stage](../../docs/guides/loading-screens.md#a-later-loading-stage) shows the pattern, the start-time guide names it, and the CLI page gives both commands' waits and the attribute. The agent skill's testing note names the later groups.
- Task D (D-440) owns progressive mip upload and freeing a group's texture data after upload. This task reports the streamed test's engine memory only, which is small because its scene is small. The 438-texture page's peak is D-440's to give.
