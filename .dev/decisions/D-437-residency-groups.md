# D-437: Residency groups, so the first frame waits for the first view's textures alone

Status: decided and built. Every texture load and every texture made in code takes a `group`, and the core counts the waiting textures of each group. The first-frame hold and upload-only frames wait for the first view's group alone, and `engine.resident(group)` waits for a group on the page and in the sketch. Pending: a priority within a group, a wait for full detail, and groups that a scene adds after its start.

Summary: A test scene has 438 textures, 60 of them in the first view's group. Its first view was on the GPU at sketch frame 16, while 374 of the other 378 textures still waited. The first frame drew at frame 19 with all 60 first-view maps, and the rest arrived by frame 111, on both GPU paths. The Creek showcase's models moved to a later group, and its median first frame stayed at 1,424 ms before and 1,433 ms after.

## Question

The first frame waits until every texture that the setup loaded is on the GPU: the upload-only frames run while any texture waits. A scene that loads more than its first view shows makes the visitor wait for textures that the first frame does not draw. How does a scene draw its first view once that view's textures are on the GPU, while the rest upload after it?

## Rule

- A scene that names no group behaves as before: every texture belongs to the first view.
- The first frame waits for the first view's textures, and never for another group's.
- The page and the sketch can wait for each group by name, and the start's progress reports say which group they count.
- No frame allocates for the groups, and the per-group count lives in the core beside the upload queue.
- The design leaves room for a priority within a group, a wait for full detail, and groups that a scene adds after its start.

## Data

The test is `tests/image/texture-residency.spec.ts`, on the page `tests/pages/texture-groups.ts`. The scene places 438 textures on a grid of quads, 60 in the first view's group and 378 in a later group. Its upload budget takes about four textures a frame, and a quad whose map is not on the GPU draws its magenta base color.

The page runs in three modes. The setup awaits every load in the first mode, and the first view's loads alone in the second. In the third, the later group's loads start at the first frame. Once that group is resident, a second wave of 40 loads goes into it, and the sketch waits for the group again.

| Measure | WebGPU | WebGL2 |
| --- | --- | --- |
| First view resident: sketch frame, and the later textures that still wait | 16, 374 of 378 | 16, 374 of 378 |
| First frame: sketch frame, and its cells that draw a first-view map, a later map, magenta | 19: 60, 16, 362 | 19: 60, 16, 362 |
| Every texture resident: sketch frame | 111 | 111 |
| Only the first view awaited: later loads landed when the setup returned | 0 of 378 | 0 of 378 |
| Later loads at the first frame: every-texture signal, later loads start, later group resident | 3,713, 4,346 and 6,414 ms | 378, 871 and 3,063 ms |
| Second wave: frames from the sketch's wait to its answer, loads landed, textures waiting | 11, 40 of 40, 0 | 11, 40 of 40, 0 |

The runs were headless in Playwright's Chromium with SwiftShader at commit 36d75e57e, so the figures measure behavior, not speed. All 10 residency tests pass on both GPU paths. A review run at 74b4ba6be in Chrome on a Mac's GPU gave the same frames. With the hold changed back to wait for every group, its first frame drew no magenta cell on either path, and the test failed.

The Creek showcase loads its 11 model files after its first frame. Its models now load in a later group, `'detail'`, and the demos page counts that group's textures in a bar under the demo's title. Six cold starts of each production build alternated at `localhost`, in Chrome for Testing on a Mac's GPU. Each start had a fresh profile, with service workers blocked.

| Measure | Before | After |
| --- | --- | --- |
| First frame | 1,424 ms | 1,433 ms |
| The whole garden standing | 4,647 ms | 4,665 ms |
| Every texture of the later group on the GPU | none | 5,028 ms |

The figures are medians from navigation. The load average was 7.98 at the start and 6.31 at the end. Both builds showed two modes of the garden's time, near 1.85 s and near 4.66 s, in two of six starts each. The after build predates a style change that gave the bar's track a fixed width, which changes no time.

## Look

The first view's textures are all on the GPU at the first frame, so the first view looks the same with groups as without. A later group's objects draw with their base color until their maps arrive. So a scene puts in a later group only what the first view does not show, or stands those objects later. A scene without groups looks as before.

## Decision

Groups have string names. Every texture load and texture made in code takes a `group` option, and the first view's group is the default. The core sorts its upload queue by group on insertion and keeps one waiting count per group. The upload-only frames and the first-frame hold read the first view's count alone.

The every-texture signal, `engine.texturesResident`, keeps its meaning: every load that the setup calls, in every group. The page's `engine.resident(group)` resolves once, for the start, as that signal does.

The sketch's `ctx.engine.resident(group)` reads the group at its call. It resolves at the first frame after the call where the group is resident. So a scene that streams its content in waves can wait for each wave under one name.

Until the first frame, a later group's downloads wait for the other downloads, at most two at once. After it, they start at once. They always ask for a low fetch priority.

A texture that loads of two groups share joins the earlier group and keeps it. A first view's load that needs a file that a later load downloads starts that download at once.

The fault: a load that the setup started and did not await counted only while the setup ran. So `engine.texturesResident` could resolve before the load's textures existed, or never. Each load now counts from its call to its end. Residency reads the running loads per group and the core's waiting counts.

Rejected:

- A priority number for each texture instead of named groups. The first frame needs a set of textures, not an order, and a number cannot be waited for by name. A priority within a group is a choice of its own.
- Live waits on the page. The page's signals describe the start. A scene that loads during play starts its loads in the sketch, where the live wait is.
- A group id for a wait's name at the call. The order of the waits then changed the upload order of the later groups. A wait for a group whose loads start at the first frame also looked empty. A wait keeps its name until a load names the group.
- A warning of an unnamed wait as soon as every named group was resident. It fired for a correct name whose loads start at the first frame. It now waits for the texture stall's period of 30 seconds. The count starts at the first frame, or at the wait when it comes later.
- Later downloads that wait for any other download for the life of the scene. One long download after the start, such as a music file, held back every later group.
- A shared texture in the group of the load that claimed it first. The first view could then wait for a later group's download.
- 32 groups, the bits of a `u32` mask. V8's small integers hold 31 bits, so a mask with group 30 or 31 set is a boxed number. With 32 groups, the allocation check's `--groups` switch found 11.6 bytes per frame on a Mac in the read of the core's waiting mask. With 30, every mask and its complement stay small integers.

## Consequences

- Public: `group` in `LoadGroupOptions` (`loadGltf`, `loadTexture`, `loadEnvironment`, `loadCubemap`, `loadLightMap`, `loadLut`, `loadLightProbeGrid`) and in `TextureOptions`. `engine.resident(group, options)` on the page and in the sketch, with `ResidentOptions`, which takes no option: a development build refuses any with E1213. `StartupProgress.group`. E1226 for a name that is not a non-empty string, and for a 31st group.
- The core: each texture carries its residency group beside its bind-group field. The store keeps a waiting count per group, and a texture's reload copy keeps its owner's group.
- The sketch thread: `scene/residency.ts` counts each load from its call to its end, per group. The runner, `sketch/runner.ts`, reports each group as it becomes resident. A development build warns once of a wait whose group no load names.
- Docs: [Page API: createEngine](../../docs/api/engine.md#residency-groups) holds the rules. The sketch, assets and textures pages follow them, with the loading-screens, start-time and testing guides and the backends page. The agent skill's loader rule, quick reference, recipes and performance notes name the groups.
- The readiness marks ([D-436](D-436-readiness-marks.md)): `decode-done` and `upload-done` cover the first view's group, the textures that the first frame waits for. `textures-resident` covers every group. A browser test holds a later group's file until the first frame and checks that `upload-done` comes first.
- The Creek showcase loads its models in the group `'detail'`. `examples/lib/run.ts` counts the later groups' textures in a bar under the demo's title.
