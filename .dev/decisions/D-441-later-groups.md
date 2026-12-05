# D-441: Later residency groups, and a live loading state for the shader tools

Status: decided and built. A group that a scene adds after the first frame follows one documented pattern: create its objects hidden, wait for `scene.warmUp()` and `engine.resident(group)` together, then show them. The pattern works in a production build. The engine writes a live loading state on the canvas while a page records its shader words or a check drives it, and `bunx @null3d/cli shaders record` and `bunx @null3d/cli shaders verify` wait for the groups the page names, its loads and its pipeline builds. A group that a page names and never makes resident fails the run with E1231, and the command exits with 1 without a partial list.

Summary: The production-build test streams a model with its own instancing and a coated sphere after the first frame, on WebGPU and WebGL2. At the reveal, no draw is skipped and no pipeline builds. The settled picture matches the same scene built whole to 0 changed pixels. A reveal without a warm-up builds 4 pipelines on WebGPU and 7 on WebGL2, with 6 and 16 skipped draws. A reveal before the group's textures are resident changes 5.5 to 7.1 per cent of the pixels. On a scratch project, a live recording of a page with a later group gives 21 words against 4 without it; a build with the list passes `shaders verify` on both paths, and a list without the group's word `0x40000000` fails with that word named. A page whose group never becomes resident exits 1 with E1231 and writes no list.

## Question

A game streams a group of models and their textures after the first frame. The dev server shows the group without a shader stall, but a production build draws a black or popping group: its shader files load on first use, so a pipeline whose file has not arrived is parked and its draws are skipped. What pattern makes a later group appear whole in a production build? How do tools that record the page's shader words follow such a group, which the held frame of a recording never draws?

## Rule

- The pattern is: load the group's files with its `group` name, create its objects hidden, `await Promise.all([scene.warmUp(), engine.resident(group)])`, then show them.
- A copy of a model hides the rows of its own instance batches with `setVisible`, as it hides its objects.
- A live recording follows every group that a load names, waits for it to be resident, and stops only when no load runs and no pipeline has built for a documented settle period.
- A held recording draws one frame, so it warns about the groups that the held frame could not make resident, naming them.
- A page that names a group and never makes it resident fails the run with E1231 and exit 1, never a partial list.

## Data

The page is `tests/pages/later-groups.ts`, its sketch `tests/pages/sketches/later-groups-sketch.ts`, and its test `tests/image/later-groups.spec.ts`. The first view is a lit floor and a box. The later group loads `asset-scene.glb`, whose Posts node places 17 rows with `EXT_mesh_gpu_instancing`, and a clear-coat sphere mapped with a 512-square checker made in code, which uploads at 64 KiB a frame. Four modes: `whole` builds both parts in the first-view group, and its picture is the reference; `streamed` follows the pattern; `no-warm-up` creates the objects only at the reveal; `no-wait` warms up but does not wait for the group's textures.

The test runs in the main project on the dev server and in the production build project, on both GPU paths. The figures below are the production build project's, at commit 70b3b280b; the dev server's agree within one skipped draw.

| Measure | WebGPU | WebGL2 |
| --- | --- | --- |
| Streamed: skipped draws, pipelines built after the reveal | 0, 0 | 0, 0 |
| Streamed: settled picture against the whole start, changed pixels | 0 | 0 |
| Streamed: hidden group against the scene before the stream, changed pixels | 0 | 0 |
| Streamed: scene before the stream against the whole start | 7.1% | 7.1% |
| Streamed: engine WebAssembly memory before, peak | 9.8 MB, 9.8 MB | 10.6 MB, 10.6 MB |
| No warm-up: skipped draws, pipelines built after the reveal | 6, 4 | 16, 7 |
| No wait: textures that wait at the reveal, changed pixels at the reveal | 4, 6.2% | 4, 5.5% |

The group stands hidden while it waits: its picture matches the scene before the stream exactly, so the instance-batch rows of a hidden copy are hidden too. Before the fix that hides them, the Posts rows drew in the hidden copy's picture.

The pictures compare the first frame after the reveal, and a settled picture taken one 0.5 s measurement later. The settled picture is the one that must match: the engine's shadow fit follows the scene's bounds, and the two starts reach the same fit over the frames after the reveal. Comparing the first frame instead left a 248-pixel difference on the shaded edges of the model, which the fit explains.

The scratch project is `/Users/ram/dev/vp-scratch/later/project`. It links the worktree's engine and Vite plugin, and a Vite config resolves their source under `null3d-source`. Its page loads a later group named `detail` from the setup and adds its objects after the first frame. A live recording of the page gives 21 words; the same page with `?later=off` gives 4, so 17 words come from the later group. A production build with the list passes the check on both GPU paths. A build with a list that lacks `0x40000000`, the group's coated-shader word, fails with:

```
MISSING / on webgpu: the permutation word 0x40000000
MISSING / on webgl2: the permutation word 0x40000000
```

and exit 1. A page with `?stuck`, whose 64 MiB code-made texture cannot upload inside a 3 s limit, fails the recording with E1231 naming the groups `stuck` and `detail`, exit 1, and writes no list. A held recording of the page warns that the group `detail` did not become resident, and its list holds 6 words against the live 21.

The Creek showcase loads its garden and plants in a later group, `detail`. Both waits were already there from [D-437](D-437-residency-groups.md): its models load after the first frame, and the demo now waits for the group before its garden and plants stand, so they appear with their maps. Three cold starts of the demos page, in Chrome for Testing on this Mac's GPU, with the first start's cold Vite transform left out:

| Measure | Before | After |
| --- | --- | --- |
| First frame | 1,548 and 1,564 ms | 1,564 and 1,588 ms |
| The garden standing | 4,768 and 4,783 ms | 3,956 and 5,022 ms |

The first frame stays under ten seconds. The garden's time is within run-to-run noise, because the group's textures were largely uploaded when its files arrived.

## Look

The streamed group looks the same as the group built whole, once the scene has settled: zero changed pixels on both paths. The group is invisible until its reveal. A group whose textures are not resident draws its materials' base colors until they arrive. On Creek, the garden no longer appears with base-colored rock before its maps land.

## Decision

The documented pattern has two waits, and they run together: `scene.warmUp()` builds the pipelines of the hidden objects, and `engine.resident(group)` waits for the group's textures. A production build needs no other change: the sketch is bundled, its shader files load on first use, and a parked pipeline holds the warm-up until its file arrives.

`PrefabInstance.setVisible` hides and shows its instance batches with its objects. A batch keeps the row count that it drew with, so a copy hidden with a reduced count shows that count again. The rows sit beside the group in the world, so the group's flag alone left them visible.

The live loading state is `data-null3d-loading` on the engine's canvas, a JSON text with `loading`, `groups`, `resident`, `running`, `builds` and `building`. The page writes it only when the page records its shader words (`?permutations=record`) or a check drives it (`?bench`), and removes it when the engine stops. The sketch thread reports each group as a load or a texture names it and the groups whose loads run. The drawing thread publishes a cumulative pipeline build count in two new control slots, `PipelinesBuilding` and `PipelinesStarted`, so a build that starts and ends between two reads is visible. The count is cumulative rather than a sampled flag because the alternative lost builds.

`bunx @null3d/cli shaders record` and `bunx @null3d/cli shaders verify` call `waitForLoads`: every group that the page named is resident, no load runs, and `builds` has not changed for `--settle-ms`. They read a page's words only after that. A page that writes no live state, such as a build that ignores the switch, keeps the old behavior. The held path reads the state once, after the words, and warns about the named groups that are not resident, the first view aside: the held frame draws the first view's objects, so their pipelines are asked for.

E1231 is the tools' error, not an engine runtime error. It names the group that stayed not resident, or the load or pipeline that kept the page loading, and both commands exit 1 without writing a list. A page that fails with E1231 gets no second try, since the second try waits the same time again.

Rejected:

- Counting the pipelines built after the reveal from the stored first-frame list, or from a sampled building flag. A parked pipeline or one built between reads would be missed. The live state counts every started build, and the test measures every window until no pipeline builds for two windows.
- A separate attribute for the pipeline count. One state, one read: the tools compare its `builds` across polls.
- Waiting only for the word set to stop growing, as the tools did. A later group can draw words that the first view already recorded, so its words add nothing while its group still loads. The groups are what the tools follow now.
- Reporting a held recording's missed groups as an error. Hold mode cannot draw a later group by design, so the warning names the groups and the live command covers them.
- A second try for a group that never becomes resident.
- Hiding a copy's batches by giving each row a hidden layer, or by a parent group. Batch rows carry their own layers, and the prefab's batches are not children.

## Consequences

- Public: `PrefabInstance.setVisible` is in the API snapshot and in [Models and copies](../../docs/api/scene.md#models-and-copies). The canvas attribute `data-null3d-loading` is a tool contract in [shaders record](../../docs/cli/null3d.md#shaders-record). The two control slots are internal.
- The engine: `scene/scene.ts` hides a copy's batch rows. `page/live-loading.ts` holds the state, `render/scene-renderer.ts` publishes the builds, and `sketch/runner.ts`, `workers/protocol.ts` and `workers/sketch-worker.ts` carry the group messages.
- The tools: `packages/cli/src/shader-loading.js` holds the read and the wait; `shader-record.js` and `shader-verify.js` call it. E1231 is the tools' code.
- Docs and skills: [A later loading stage](../../docs/guides/loading-screens.md#a-later-loading-stage) shows the pattern, the start-time guide names it, and the CLI page gives both commands' waits and the attribute. The agent skill's testing note names the later groups.
- Task D (D-440) owns progressive mip upload and freeing a group's texture data after upload. This task reports the streamed test's engine memory only, which is small because its scene is small. The 438-texture page's peak is D-440's to give.
