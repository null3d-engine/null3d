# D-590: The showcases and the water add-on lighten in the lowest quality tier

Status: decided and built: the water add-on's lighter surface, the shared stage's aerial-perspective
switch, the Creek's and the Island's tier cuts, the plain tier materials of both scenes and the
longer wait for a settled page. The tablet at `b46617d14b` and at `ef854a534e` built the water
pipeline on every page with no E1307. The plan's floors are still missed: at `ef854a534e` the
settled Creek pages drew 1.16 and 1.35 frames a second, the Island 3.60 on WebGPU and 0.78 on
WebGL2, and the Island on WebGL2 held 453.2 MiB of its 440. The figures below name the costs: the
Creek's opaque pixels in its custom ground and rock shaders, and the Island's loading that does not
finish in 120 seconds. The plain tier materials and the Island's omitted traffic are built; the
tablet run at the next tip is pending.

Summary: after the first AAA look and the second pass, the Adreno 619 refused the water add-on's
WebGPU pipeline with E1307 on the Creek and the Island alike, and both scenes drew far under their
floors. The lowest quality tier now draws a lighter water surface without the loops that read the
scene depth, the cone gather of the mirror, the white-water strands, the bubble lace, the bent view
of the bed, the state grid read, the rain rings and the wind crests. The generated WGSL of the
lighter surface is 4.05% larger than the WGSL that built at `3f2ddf2ed9`, and its generated GLSL
fragment is 3.1% smaller; the tablet runs are what confirm that the lighter pipeline builds. The
Creek also clears its air, loses its far haze, hardens its sun shadows, hides its litter decals,
drops its probe grid, draws no depth prepass in the tier and draws its ground and rocks with the
engine's plain lit material over their vertex colors. The Island also clears its haze, uses the
analytic sky, stops its far sun shadows and its cloud shade, thins its far shadow cascades, pauses
its sea's state grid, lowers its anisotropic filtering, draws its town, cliffs, lawn, objects and
coast stones with the plain lit material and draws no people or vehicles. The four presets keep
their look.

## Question

Why did the tablet start to refuse the water add-on's pipeline, and what may the lowest quality
tier drop so that the Creek and the Island play there again without moving the four presets?

## Rule

- [D-550](D-550-small-tablets.md) rule 6: the scenes lighten in the tier, and the four presets keep
  their look on every other device. [D-382](D-382-lowest-quality-tier.md) lets the tier look
  plainer than Low.
- The plan's limits and D-550's recorded figures stay as they are.
- The tier must not ask for the shaders of the features that it cuts when it starts, so a tablet
  does not download or build them.
- A page whose scene has not settled when its measure begins fails the plan: its figures describe
  a loading scene, not play.

## Data

The Galaxy Tab A9 Plus (SM-X216B, Adreno 619, 4 GB, Android 14, Chrome 152.0.7977.54), through
BrowserStack Automate, running the `small-tablet` plan. The record files are in
`.dev/tested-devices/galaxy-tab-a9-plus-sm-x216b-chrome/`:
`20270101-102438` at `3f2ddf2ed9`, `20270101-094440` and `20270101-110253` at `f17592adbd`,
`20270101-085319` at `fa249e0323`, `20270101-115943` at `b46617d14b` and `20270101-124528` at
`ef854a534e`.

| Build | Creek WebGPU | Creek WebGL2 | Island WebGPU | Island WebGL2 |
| --- | --- | --- | --- | --- |
| `3f2ddf2ed9` (#938) | pass, 12.38 fps, 146.7 MiB | pass, 12.56 fps, 131.8 MiB | pass, 7.78 fps, 348.4 MiB | pass, 5.54 fps, 385.3 MiB |
| `f17592adbd` (#958) | fail, E1307 on the water material, 1.87 fps, 157.9 MiB | fail, 1.09 fps, 164.8 MiB | E1301, then a repeat run alone with E1307, 0.25 fps, 414.4 MiB | fail, 0.13 fps, 377.9 MiB |
| `fa249e0323` (main and the Skyway work) | fail, E1307 twice, 0.46 fps, 161.9 MiB | fail, 0.96 fps | fail, E1307 twice, 0.32 fps, 197.0 MiB | fail, 2.07 fps |
| `b46617d14b` (the lighter water surface) | no E1307, 0.59 fps, scene not settled, 161.2 MiB | 1.06 fps, scene not settled, 166.9 MiB | no E1307, 0.29 fps, scene not settled, 385.3 MiB | 0.21 fps, GPU lost once, scene not settled, 337.6 MiB |
| `ef854a534e` (probe grid and Creek prepass cuts, 120 s wait) | no E1307, 1.16 fps, scene settled, 160.8 MiB | no E1307, 1.35 fps, scene settled, 165.2 MiB | no E1307, 3.60 fps, scene not settled, 397.0 MiB | no E1307, 0.78 fps, GPU lost once, scene not settled, 453.2 MiB, over 440 |

The `f17592adbd` and `fa249e0323` WebGL2 pages ran after the WebGPU refusals in the same browser
session, and the session lost the GPU once, so their rates do not stand as clean measurements.

The run at `b46617d14b` (run 20270101-115943) had no E1307: both WebGPU pages built the water
pipeline and ran. All four Creek and Island pages reported `sceneSettled` false, where the run at
`3f2ddf2ed9` reported it true: the demo-frames page waited at most 30 seconds after the first frame
for the scene's loading card to clear, and the heavier scenes had not cleared it by then. The
Creek WebGPU page's single GPU sample took 656 ms, of which the depth prepass took 557 ms for 1.26M
triangles; the run at `3f2ddf2ed9` drew 1.57M triangles through that prepass in 37 ms.

The run at `ef854a534e` (run 20270101-124528) waited up to 120 seconds for the scenes to settle.
The tier applied on all four pages: `lowestTier` was true, the preset was Low and the render scale
was 0.38 on the Creek WebGPU page and 0.33 on the others. Both Creek pages settled within the 120
seconds: their page times were 103 and 113 s with first frames at 36.7 and 38.9 s, which leaves
about 35 to 40 s for settling, the 20-second settle, the 10-second measure and the scale read. Both
Island pages did not settle in the 120 seconds: their page times were 202 and 209 s, and their last
growth marks are not in that run's record. The page now reports the settle time in milliseconds and
the last growth mark. The run's `canvas` figures came from the page's canvas element after
`engine.destroy()`, so they are not the drawing buffer's size; the page now reads the drawing
buffer's pixels from the engine's figures before the destroy.

The Creek WebGPU page's frame took 863 ms: the GPU spent 712 ms in the main view's opaque pass and
35.6 ms in the reflection view's opaque pass, which draws at a sixteenth of the pixels, so the
opaque cost follows the pixels and lies in the fragment shading. The later passes took 84.6 ms and
the shadow cascades 15 ms. The sketch worker took 24 ms a frame and the render replay a few
milliseconds, so the page's own threads do not limit it. The Creek's depth prepass was on in the
run at `b46617d14b`, where the page drew 0.59 frames a second and the prepass alone took 557 ms;
the cutoff at `ef854a534e` raised the page to the settled 1.16 frames a second. The prepass cut is
therefore not the cause of the slow opaque pass, and the prepass stays off in the tier.

At `3f2ddf2ed9` the Creek drew 12.38 frames a second with 66 ms of GPU time: a depth prepass of
37 ms and the opaque shade behind it within 14 ms, at 0.15 µs a pixel or less. The scene was built
from the engine's lit materials. The first and second AAA passes added the Creek's scanned ground
and rock shaders (`examples/showcase/creek/land.ts`, `surfaces.ts`), with triplanar gradient
samples, up to eighteen texture reads a pixel, four-layer loops and noise, and the heavier sway
material with its bark, normal and occlusion maps. The opaqueness of the result is what costs the
Adreno 619 its time: the same scene shading at 5.7 µs a pixel is about 38 times the older cost per
pixel, while a desktop GPU, where the pixel work is 3 to 6 ms at full scale, shows a fraction of that
difference. The plain tier materials return the ground, rocks, town, cliffs, lawn, objects and
coast stones to the engine's lit material for the tier, and the plain plants drop the maps and
translucency that the tier's weak GPUs pay for in each leaf pixel.

The Island WebGPU page's frames took 262 ms, with 250 ms of GPU time: 160 ms in the prepass and 72
ms in the later passes, on 1.18M triangles and 729 draws while the scene was still growing. Its
settled scene draws 684 draws and 2.36M triangles on a desktop. The Island builds 129 pipelines in
all and only 35 to 43 at its first frame (the Creek builds 60 in all and 30 to 31 at its first
frame), so about 90 pipelines build after the first frame during the Island's growth, across the
three paced batches (trees, town, people and vehicles). The lowest tier now builds no people or
vehicles and draws the town's surfaces with the engine's lit material, which cuts that late work.
The Island WebGL2 page held 453.2 MiB, over its 440 limit: 235 MiB of textures and 218 MiB of
buffers, against 272 and 113 MiB at `3f2ddf2ed9`. The plain materials skip the objects' layered
maps, the omitted traffic holds no models or textures, and the next run reports the drawing
buffer's pixels and the growth marks, which show what remains.

The Skyway pages pass at 12.31 and 14.40 frames a second. Their measure reports 64 and 49 rebuilds,
which count the measured frames in which the engine rebuilt its draw tables after a structure
change; the Creek reported 74 rebuilds in 123 frames at `3f2ddf2ed9` and the Island 5 in 78. The
120-second wait ended about 3 to 4 seconds after the first frames of the Skyway pages, well within
the older 30-second cap, so the wait did not change their measured window; the earlier zero-rebuild
Skyway run was on the `skyway-aaa` branch, which changes 20 Skyway files.

The refused pipeline is the water add-on's material, `packages/water/src/water.wgsl`, in both
scenes: custom material 148 at `f17592adbd` and 152 at the branch tip for the Creek, and 152 and 157
for the Island, as the runner's template probe maps them. It failed twice, the second time alone,
with `CreateGraphicsPipelines failed with VK_ERROR_UNKNOWN`, and the device stayed up. `water.wgsl`
grew between `3f2ddf2ed9` and `f17592adbd` with the first AAA look (#915): it added the loops that
read the scene depth (`in_view`, `bend_beside`, `fitted_bend`), the white-water strands, the bubble
lace and the near foam. #958 did not touch it. The full shader has 7 `sceneDistance` reads, 13
`textureSample`s and 9 loops; the lighter one has 1, 4 and 1.

The generated shaders, compiled with the Vite shader compiler for the material's WebGPU build
(word 8388646) and its WebGL2 build (word 8388647):

| Shader | WGSL bytes | GLSL fragment bytes |
| --- | --- | --- |
| `3f2ddf2ed9` water surface | 148,349 | 193,973 |
| `f17592adbd` water surface | 203,465 | 252,042 |
| `0f6ed7c4a2` water surface | 209,121 | 265,165 |
| merged main, lighter surface | 154,355 | 187,915 |

The lighter WGSL is 6,006 bytes (4.05%) larger than the WGSL that built at `3f2ddf2ed9`, and its
GLSL fragment is 6,058 bytes (3.1%) smaller. The water's own dropped code accounts for
209,121 - 154,355 = 54,766 bytes of the difference from the full surface; the standard material
template's smallest custom-material variant measures 79,856 bytes of WGSL at the tip, so the rest of
the distance from `3f2ddf2ed9` lies in the shared template and other code that the water material
includes. The lighter surface is therefore not smaller than the known-good build on the WebGPU path,
and the exact construct or size limit that the driver refuses is not known. What is known is that
the lighter pipeline built on the tablet at `b46617d14b` and at `ef854a534e`.

Why the attribution points at the water shader: only the water material was refused, while the
other custom materials of both scenes built with the same template; the refusal repeated when the
pipeline built alone; the refusal appeared right after the commit that grew this material's
fragment; and the lighter surface, which removes the added loops and reads, built on the tablet.
The GPU memory stayed within the limits on every run except the Island WebGL2 page at `ef854a534e`,
and the refusal is not the memory-short refusal in [Driver bug reports](../driver-bugs.md): the
Island held 414.4 MiB at the refusal in its own session at `f17592adbd`, more than the 348.4 MiB it
held when the pipeline built at `3f2ddf2ed9`.

How the data was produced: the five builds ran the `small-tablet` plan through BrowserStack
Automate on the tablet. The shader sizes come from `compileMaterial` of the Vite shader compiler on
this computer.

## Look

In the tier the water shows its waves, the foam round stones, a sharp single-tap mirror, the
caustics and the soft shore, without the white-water strands, the bubble lace, the mirror's gather
and the bent bed. The Creek's tier air is clear with no far haze and hard shadow edges, its leaves
and needles leave no decals, and its ground and rocks show their vertex colors under the engine's
plain lit material. The Island's clear air, analytic sky, dry shore band, plain town and ground and
its still streets read plainer, as D-382 allows below Low. The four presets draw the fuller look
unchanged.

## Decision

1. **The water add-on draws a lighter surface while the lowest quality tier applies.** The new
   `packages/water/src/water-lowest.wgsl` declares the same uniforms and textures as the full
   surface. `createWater` picks it when the tier applies at creation and swaps the material when
   the tier begins or ends, freeing the material it leaves. The lighter surface drops the loops
   that read the scene depth (the mirror's look-aside and the bent view), the cone gather, the
   white-water strands, the bubble lace, the near foam, the state grid read, the rain rings and the
   wind crests in the fragment. The add-on's own state grid is not made while the tier draws, and a
   shared grid stops updating and reading for that water until the tier ends. On a tier change the
   swap takes the live texture of a grid that has resized before the next update. The sea add-on
   does the same for its owned state grid: it makes none at a tier start, makes it when the tier
   ends, and pauses a grid it shares.
2. **The Creek lightens in the tier.** The shared stage's fog and lit shafts turn off and the
   visitor's wishes come back when the tier ends, the aerial perspective clears, the sun's shadow
   edges harden (`angularSize` 0), the litter decals hide and are made on demand when the tier
   ends, the baked probe grid is not loaded and draws no samples, the WebGPU depth prepass turns
   off, and the ground and rocks draw with the engine's plain lit material over their vertex colors
   (`examples/showcase/creek/land.ts`, `surfaces.ts`). The plants keep their wind sway and draw
   without their bark, normal and occlusion maps, translucency or thickening
   (`examples/lib/sway.ts`). The existing cloud sea and water cuts stay.
3. **The Island lightens in the tier.** The shared stage's fog and lit shafts turn off, the aerial
   perspective clears, the sun's shadow edges harden, the physical sky gives way to the analytic
   sky, the cloud shade turns off and its shadow map is unset, the far shadow cascades draw every
   eighth frame, the far sun shadows stop (`landShadowSteps` 0), the anisotropic filtering drops to
   Low's own value of 2 and returns to the sketch's own value of 16 after the tier, the baked probe
   grid is not loaded, the sea's state grid is deferred or paused, the terrain's wet band and the
   hills' far height map are left out when the terrain is made, the town, cliffs, lawn, objects and
   coast stones draw with the engine's plain lit material (`examples/showcase/island/surfaces.ts`,
   `cliffs.ts`, `lawn.ts`, `objects.ts`, `town.ts`), the plants draw without their bark, normal
   and occlusion maps, translucency or thickening (`examples/lib/sway.ts`) and no people or
   vehicles are made. The existing planting and water cuts stay.
4. **The live cuts come back when the tier ends and apply on a runtime tier entry.** These are the
   water and sea surfaces and their state grids, the shared stage's fog, shafts and aerial
   perspective, the sun's angular size, the cloud shade, the probe grid (the grid is cleared on
   entry and shown at once on exit) and the Creek's litter decals and depth prepass, the Island's
   far sun shadow steps, anisotropic filtering and the engine's own tier settings. The cuts set
   only when the page starts in the tier are: the Island's terrain wet band and far height map; the
   plain ground, rock, town, cliff, lawn, object and coast-stone materials that choose their shader
   when the meshes are made; the plants' plain sway materials; and the Island's omitted people and
   vehicles. A runtime tier entry
   keeps the fuller materials and traffic; a tier start keeps them off after the tier ends, and its
   probe grid is made when the tier ends, with the bake file loaded then. The shared stage gains
   `setAerialPerspective`, which changes the factor of the air's haze on far objects.
5. **The Creek draws no depth prepass in the tier.** D-550 measured no gain from the prepass in the
   Creek's garden. In the tier it draws no prepass on either path: WebGL2 already drew none through
   the engine's tier settings, and the sketch turns it off on WebGPU too, so the depth-only draw of
   the opaque geometry leaves the frame; the shading pass still writes depth. The Island keeps its
   prepass, which D-550 measured at a 68% gain there. The sketch restores the path's own value (on
   for WebGL2, off for WebGPU) when the tier ends; a page's own `createEngine({ depthPrepass })`
   option is not kept across a tier exit.
6. **Neither showcase draws a baked probe grid in the tier.** The grid took four to seven 3D texture
   reads in every lit pixel, and its file and shader family loaded and built for nothing in the
   tier. The tier lights ambient from the environment map alone, as it did at `3f2ddf2ed9`. A grid
   that was showing is cleared on entry and shown again on exit, and a grid never made is made when
   the tier ends.
7. **The demo-frames page waits up to 120 seconds for a scene to settle, and the plan fails a page
   that has not settled.** The heavier scenes build their models' pipelines and upload their
   textures for about a minute after the first frame on the tablet, and the measure must cover
   settled play. The page reports the settle time and the last growth mark, and its drawing
   buffer's pixels. The plan's 20-second settle, 10-second measure, limits and figures are
   unchanged.
8. **The engine's tier cuts, the plan's limits and D-550's present figures stay unchanged.**

Rejected:

- **Removing the heavy water work everywhere.** The four presets would lose the look that the
  first AAA pass gave them, and the other devices build its shader without trouble.
- **Only cutting the tier's fog, shadows and decals.** They do not change the water material's
  pipeline, which the tablet refuses at start, whatever the tier draws.
- **Restoring the Creek's depth prepass in the tier.** At `b46617d14b` the prepass was on and the
  page drew 0.59 frames a second, the prepass alone taking 557 ms; the cutoff at `ef854a534e` raised
  the settled page to 1.16 frames a second. The slow opaque pass is the fragment shading.
- **Deferring the fix until a device bisect names the exact construct in the driver.** The lighter
  surface removes the added loops and reads, the tier needs its cuts for the frame rate anyway,
  and the tablet runs at `b46617d14b` and `ef854a534e` confirm that the lighter pipeline builds.

## Consequences

- `packages/water/src/water-lowest.wgsl`, `packages/water/src/water.ts`,
  `packages/water/src/ocean.ts` and `packages/water/src/water-lowest.wgsl.d.ts`.
- `examples/lib/stage.ts` (`setAerialPerspective`), `examples/lib/tier-wishes.ts` (the visitor's
  fog and shaft wishes across the tier), `examples/lib/showcase-effects.ts` (a scene hears the
  shafts press, so it can refuse it in the tier), `examples/lib/bounce-grid.ts` (show and clear
  for the tier), `examples/lib/sway.ts` (the plain tier plants) and `examples/lib/run.ts` (the
  message hook that reports a scene's growth).
- `tests/pages/demo-frames.ts` (the wait, the settle time and growth mark, and the drawing buffer's
  pixels), `tests/lib/plans.ts` and `tests/lib/device-checks.test.ts` (an unsettled page fails).
- `examples/showcase/creek/` (`parts.ts`, `plants.ts`, `cover.ts`, `land.ts`, `surfaces.ts`,
  `sketch.ts`) and `examples/showcase/island/` (`parts.ts`, `land.ts`, `sea.ts`, `surfaces.ts`,
  `cliffs.ts`, `lawn.ts`, `objects.ts`, `town.ts`, `sketch.ts`).
- Tests: `packages/water/src/water.test.ts`, `packages/water/src/cadence.test.ts`,
  `examples/lib/tier-wishes.test.ts`, `examples/lib/showcase-effects.test.ts`,
  `examples/lib/bounce-grid.test.ts`, `examples/showcase/creek/tier.test.ts`,
  `examples/showcase/island/tier.test.ts`, `examples/lib/stage.test.ts` and
  `tests/lib/device-checks.test.ts`. The sketches' handlers for the live cuts, the creation-time
  cuts and the start ask are not covered by unit tests; the browser smoke and the device run cover
  them.
- Docs: [Quality presets](../../docs/concepts/quality-presets.md), [Devices](../devices.md#the-small-tablet-plan),
  and the water add-on's API reference, guide and skill quickref.
- Still owed: the `small-tablet` plan passes on the Galaxy Tab A9 Plus. The next run reports the
  plain tier materials' effect on the Creek's opaque pass, the Island's settle time and growth
  marks, and the Island's drawing-buffer size and GPU memory.
