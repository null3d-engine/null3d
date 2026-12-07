# D-445: The demos load their detail behind the first view

Status: decided and built. Task K of the Velvet Pool first-frame work. The card's close moved from the first frame to the settled scene in [D-449](D-449-loading-card-waits-for-settled-scene.md).

Summary: The demos that load files use the loading features of 0.2.0 where they help. The glTF demo's model takes a progressive first map. The environment demo's studio map and the island's streamed models load in later groups. The held pictures stay within their references' tolerance, and every demo's first frame stays under ten seconds.

## Question

Which demos in `examples/` have detail that their first view does not need? Which ones have first-view textures large enough to show a reduced map first? What does each change do to the demo's start?

## Rule

- A demo's first frame waits only for what it draws. Work that the first frame does not need loads after it, or in a later residency group. [The examples guide](../examples.md#the-starts-ten-seconds) states this rule.
- A large first-view texture takes `progressive: true` where the upload time is worth a softer first moment.
- Streamed content loads in a later residency group. Its textures then upload behind the first view's, and its progress shows under the demo's title.
- A demo that a benchmark or a three.js comparison runs loads everything before it starts. The owner set that rule for task K, and it covers `compare/`.
- A held frame, a replay and `?grown` load the models in the first view. Their picture stays within the reference's tolerance, and the reference stays unchanged.

## Data

Each start is a production build of `examples/`. `bench start` opened it cold in a new browser with `--page '/?demo=<name>' --profile phone-20,desktop --runs 3`. The table gives the median of the two runs after the first, in ms from navigation.

The before runs ran at 22:37 to 22:41 with load averages 6.1 to 7.9. The after runs ran at 22:41 to 22:46 with 5.9 to 10.7. The machine has 14 cores. The JSON is in the task's evidence folder, in a scratch folder outside the repository.

| Demo | Profile | Before: first frame | After: first frame | Change |
| --- | --- | ---: | ---: | ---: |
| gltf-model | phone-20 | 6,492.8 | 6,137.0 | −355.8 ms, 5.5 per cent |
| gltf-model | desktop | 430.3 | 479.0 | +48.7 ms, 11.3 per cent |
| environment | phone-20 | 4,525.6 | 3,966.8 | −558.8 ms, 12.3 per cent |
| environment | desktop | 641.9 | 455.5 | −186.4 ms |
| island | phone-20 | 4,670.4 | 4,510.4 | −160.0 ms |
| island | desktop | 2,349.0 | 2,355.4 | +6.4 ms |

The other marks around each change:

| Demo | Profile | Mark | Before | After |
| --- | --- | --- | ---: | ---: |
| gltf-model | phone-20 | upload-done | 6,471.7 | 6,114.8 |
| gltf-model | phone-20 | textures-resident | 6,471.7 | 6,680.7 |
| gltf-model | desktop | upload-done | 538.5 | 485.4 |
| gltf-model | desktop | textures-resident | 538.5 | 619.7 |
| environment | phone-20 | bytes before the first frame | 8.23 MB | 6.91 MB |
| environment | phone-20 | setup-end | 4,228.1 | 3,680.7 |
| island | phone-20 | first frame's pipelines | 52 | 50 |
| island | desktop | first frame's pipelines | 69 | 69 |

The glTF demo's first frame on a phone waits for four 2048-square maps to upload. A progressive first map leaves out each map's largest level. The upload that the first frame waits for shrinks, and the full chains follow. The phone start loses 356 ms. `textures-resident` moves after the first frame, which is its meaning.

On a desktop the uploads are not the gate. The reduced copies add about 49 ms to the setup, and the ten-second bar absorbs it. The option stays for the phone, where the loading budget matters.

The environment demo's studio map is not in the first view. It shows at the second step, four seconds in. Loading it after the first frame removes its 1.3 MB from the start. It also takes its decode and filter off the setup, which is 547 ms of the phone start.

Until the load finishes, the studio's step shows the sunset.

The island's live page already loaded its trees, town models and people after the first frame. They now name the group `detail` and take progressive maps. The first frame is unchanged, within the measurement's noise. The desktop reads 6 ms apart.

 The phone's three runs read 4,611.5 to 4,732.4 ms before and 4,492.2 to 4,776.9 ms after, which overlap. The first frame's pipeline count reads 52 before and 50 in the after runs whose first frame came earliest. The set of pipelines built before the first frame moves with the timing. The change adds none.

The other demos keep their loading. The character and look-at demos' only texture is a 1024-square map of 13.8 KB. Its reduction would save a few frames of upload and cost a softer map.

The shared-textures demo's three copies read one texture and all show at once. The baked-light demo's model comes from memory. The splats demo streams its chunks through its add-on, which the texture groups do not cover.

The benchmarks and the three.js comparisons keep everything loaded, per the owner's exception. The Creek showcase already carries the later-group pattern from [D-441](D-441-later-groups.md).

The sound demo loads its rain, stream and two thunder files when the speaker button starts the sound. The skyway showcase loads its hover, passing, rain and thunder loops the same way. The creek and island showcases load their wind, water and leaf loops the same way, beside the models above. These are audio files, not textures or models, so no residency group, priority or progressive map applies, and their starts do not change.

The remaining demos load no file, so no loading feature applies to them either.

The asset audit sized the models' images. The BoomBox carries four 2048-square maps, and the island's plants and people carry KTX2 atlases. The Knight carries one 1024-square map of 13.8 KB. No demo has a scene file for a load-budget report, so `bench start` gives their measured starts instead.

The readiness marks need no loader code. `createEngine` writes each mark on the demo's canvas. `bench start` read the marks in the table above from the pages alone. The examples loader already waits on `engine.firstFrame` and counts a later group's `texture-upload` reports.

## Look

The image tests `demo-gltf-model`, `demo-environment` and `demo-island` pass on WebGPU, WebGL2 and compatibility mode: 9 of 9, and their references stay unchanged. The reviewer drew the three held frames at the base and at the branch. The environment shot is byte-identical. The glTF shot is byte-identical once hold mode loads every level. 

The island shot differs on 18.71 per cent of its pixels: 12.03 per cent at 1-2 levels, 6.26 per cent at 3-8 levels and 0.42 per cent past 8 levels, largest 27 of 255. Two base draws in different sessions differ by up to 50 levels, so the island's held frame is not repeatable across sessions; its difference sits within the image test's tolerance.

The glTF demo's live first moment is a little softer until the full chains swap. That is the progressive first map's trade. A held frame loads the model without the progressive option, so its picture matches its reference.

## Decision

- `examples/gltf-model/sketch.ts` loads the model with `{ progressive: true }` in live play. A held frame loads every level, because it draws before a progressive full chain swaps in.
- `examples/environment/sketch.ts` waits for the sunset and the generated sky. It then loads the studio map after `engine.firstFrame` in the group `studio`. A step whose map has not arrived shows the sunset.
- `examples/showcase/island/` gives the live page's model loads the group `detail` and `progressive: true`. Its model loaders take an optional `LoadGltfOptions`. The live path passes it, and the held path leaves it out.

Rejected:

- Progressive maps on the Knight, for a 13.8 KB texture. The reduction costs a softer map for a few frames of upload.
- A residency group on the shared-textures demo. All three pots show at once, and one texture serves them.
- Later groups on the benchmarks and comparisons. They measure a complete scene, and the owner's exception bars just-in-time loading there.
- A progressive first map on the glTF demo's held frame. A held frame draws before the full chain swaps in. It drew the reduced map and moved the docs picture by 9.4 per cent of its pixels. The sketch leaves the option out in hold mode.
- Loading the studio map in the setup in the later group. The filter runs in the next drawn frame, which is the first frame. The first frame would wait for it anyway.

## Consequences

- The demos: the three sketches above, and the island's four model files and two loaders, take the options. No engine, public API, docs page or skill changes.
- The references stay unchanged and the nine picture tests pass. The held frames stay within their references' tolerance.
- The measured starts: the glTF demo 6.14 s and the environment demo 3.97 s on `phone-20`, the island 4.51 s. All are under the ten-second bar.
