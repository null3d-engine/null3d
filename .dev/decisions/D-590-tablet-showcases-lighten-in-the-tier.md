# D-590: The showcases and the water add-on lighten in the lowest quality tier

Status: decided and built: the water add-on's lighter surface, the shared stage's aerial-perspective
switch, the Creek's and the Island's tier cuts and the longer wait for a settled page. The tablet at
`b46617d14b` and at `ef854a534e` built the water pipeline on every page with no E1307. The plan's
floors are still missed: at `ef854a534e` the settled Creek pages drew 1.16 and 1.35 frames a second,
the Island 3.60 on WebGPU and 0.78 on WebGL2, and the Island on WebGL2 held 453.2 MiB of its 440.
The next cuts are being chosen from the per-pass figures below.

Summary: after the first AAA look and the second pass, the Adreno 619 refused the water add-on's
WebGPU pipeline with E1307 on the Creek and the Island alike, and both scenes drew far under their
floors. The lowest quality tier now draws a lighter water surface without the loops that read the
scene depth, the cone gather of the mirror, the white-water strands, the bubble lace, the bent view
of the bed, the state grid read, the rain rings and the wind crests. The generated WGSL of the
lighter surface is 4.05% larger than the WGSL that built at `3f2ddf2ed9`, and its generated GLSL
fragment is 3.1% smaller; the tablet runs are what confirm that the lighter pipeline builds. The
Creek also clears its air, loses its far haze, hardens its sun shadows, hides its litter decals,
drops its probe grid and draws no depth prepass on WebGPU. The Island also clears its haze, uses the
analytic sky, stops its far sun shadows and its cloud shade, thins its far shadow cascades, drops
its probe grid, pauses its sea's state grid and lowers its anisotropic filtering. The four presets
keep their look.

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
| `b46617d14b` (the lighter water surface) | no E1307, 0.62 fps, scene not settled, 161.2 MiB | 1.06 fps, scene not settled, 166.9 MiB | no E1307, 0.29 fps, scene not settled, 385.3 MiB | 0.21 fps, GPU lost once, scene not settled, 337.6 MiB |
| `ef854a534e` (probe grid and Creek prepass cuts, 120 s wait) | no E1307, 1.16 fps, scene settled, 160.8 MiB | no E1307, 1.35 fps, scene settled, 165.2 MiB | no E1307, 3.60 fps, scene not settled, 397.0 MiB | no E1307, 0.78 fps, GPU lost once, scene not settled, 453.2 MiB, over 440 |

The `f17592adbd` and `fa249e0323` WebGL2 pages ran after the WebGPU refusals in the same browser
session, and the session reported 1x1 canvases and lost the GPU once, so their rates do not stand as
clean measurements.

The run at `b46617d14b` (run 20270101-115943) had no E1307: both WebGPU pages built the water
pipeline and ran. All four Creek and Island pages reported `sceneSettled` false, where the run at
`3f2ddf2ed9` reported it true: the demo-frames page waited at most 30 seconds after the first frame
for the scene's loading card to clear, and the heavier scenes had not cleared it by then. The
Creek WebGPU page's single GPU sample took 656 ms, of which the depth prepass took 557 ms for 1.26M
triangles; the run at `3f2ddf2ed9` drew 1.57M triangles through that prepass in 37 ms.

The run at `ef854a534e` (run 20270101-124528) waited up to 120 seconds for the scenes to settle.
The tier applied on all four pages: `lowestTier` was true, the preset was Low and the render scale
was 0.38 on the Creek WebGPU page and 0.33 on the others. Both Creek pages settled and both Island
pages did not. The Creek WebGPU page's frame took 863 ms: the GPU spent 712 ms in the main view's
opaque pass and 35.6 ms in the reflection view's opaque pass, which draws at a sixteenth of the
pixels, so the opaque cost follows the pixels and lies in the fragment shading. The later passes
took 84.6 ms and the shadow cascades 15 ms. The sketch worker took 24 ms a frame and the render
replay a few milliseconds, so the page's own threads do not limit it. The Island WebGPU page's
frames took 262 ms, with 250 ms of GPU time: 160 ms in the prepass and 72 ms in the later passes,
on 1.18M triangles while the scene was still growing. The Island WebGL2 page drew 2.99M triangles a
frame and held 453.2 MiB, over the 440 limit, and the browser took the GPU away once. Skyway passed
on both paths (12.31 and 14.40 fps), so the device and session were not impaired.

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
this Mac.

## Look

In the tier the water shows its waves, the foam round stones, a sharp single-tap mirror, the
caustics and the soft shore, without the white-water strands, the bubble lace, the mirror's gather
and the bent bed. The Creek's tier air is clear with no far haze, hard shadow edges and no litter
decals; the Island's clear air, analytic sky and dry shore band read plainer, as D-382 allows below
Low. The four presets draw the fuller look unchanged.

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
   ends, the baked probe grid is not loaded and draws no samples, and the WebGPU depth prepass
   turns off. The existing plants, cloud sea and water cuts stay.
3. **The Island lightens in the tier.** The shared stage's fog and lit shafts turn off, the aerial
   perspective clears, the sun's shadow edges harden, the physical sky gives way to the analytic
   sky, the cloud shade turns off and its shadow map is unset, the far shadow cascades draw every
   eighth frame, the far sun shadows stop (`landShadowSteps` 0), the anisotropic filtering drops to
   Low's own value of 2 and returns to the sketch's own value of 16 after the tier, the baked probe
   grid is not loaded, the sea's state grid is deferred or paused, and the terrain's wet band and
   the hills' far height map are left out when the terrain is made. The existing planting and
   water cuts stay.
4. **The live cuts come back when the tier ends and apply on a runtime tier entry.** These are the
   water and sea surfaces and their state grids, the shared stage's fog, shafts and aerial
   perspective, the sun's angular size, the cloud shade, the probe grid, the Creek's litter decals
   and depth prepass, the Island's far sun shadow steps, anisotropic filtering and the engine's own
   tier settings. Two Island cuts are made only when the terrain is created: the terrain's wet band
   and the hills' far height map. A runtime tier entry does not remove them, and a tier start keeps
   the wet band dry after the tier ends; the far height map draws nothing under Low's own zero far
   shadow steps. The shared stage gains `setAerialPerspective`, which changes the factor of the
   air's haze on far objects.
5. **The Creek draws no depth prepass in the tier.** D-550 measured no gain from it in the Creek's
   garden, and each opaque pixel saves its depth write. The Island keeps its prepass, which D-550
   measured at a 68% gain there. The sketch restores its GPU path's own value when the tier ends.
6. **Neither showcase draws a baked probe grid in the tier.** The grid took four to seven 3D texture
   reads in every lit pixel, and its file and shader family loaded and built for nothing in the
   tier. The tier lights ambient from the environment map alone, as it did at `3f2ddf2ed9`.
7. **The demo-frames page waits up to 120 seconds for a scene to settle.** The heavier scenes build
   their models' pipelines and upload their textures for about a minute after the first frame on
   the tablet, and the measure must cover settled play. The plan's 20-second settle, 10-second
   measure, limits and figures are unchanged.
8. **The engine's tier cuts, the plan's limits and D-550's present figures stay unchanged.**

Rejected:

- **Removing the heavy water work everywhere.** The four presets would lose the look that the
  first AAA pass gave them, and the other devices build its shader without trouble.
- **Only cutting the tier's fog, shadows and decals.** They do not change the water material's
  pipeline, which the tablet refuses at start, whatever the tier draws.
- **Deferring the fix until a device bisect names the exact construct in the driver.** The lighter
  surface removes the added loops and reads, the tier needs its cuts for the frame rate anyway,
  and the tablet runs at `b46617d14b` and `ef854a534e` confirm that the lighter pipeline builds.

## Consequences

- `packages/water/src/water-lowest.wgsl`, `packages/water/src/water.ts`,
  `packages/water/src/ocean.ts` and `packages/water/src/water-lowest.wgsl.d.ts`.
- `examples/lib/stage.ts` (`setAerialPerspective`), `examples/lib/tier-wishes.ts` (the visitor's
  fog and shaft wishes across the tier) and `examples/lib/showcase-effects.ts` (a scene hears the
  shafts press, so it can refuse it in the tier).
- `tests/pages/demo-frames.ts` (the wait for a settled scene, 120 seconds).
- `examples/showcase/creek/` (`parts.ts`, `plants.ts`, `cover.ts`, `sketch.ts`) and
  `examples/showcase/island/` (`parts.ts`, `land.ts`, `sea.ts`, `sketch.ts`).
- Tests: `packages/water/src/water.test.ts` (the lighter surface's declarations and missing heavy
  work), `packages/water/src/cadence.test.ts` (the material swap and restore, the live texture of a
  resized grid, owned and shared state grids in the tier, and the sea's state grid),
  `examples/lib/tier-wishes.test.ts` and `examples/lib/showcase-effects.test.ts` (the visitor's
  wishes, the shafts refusal), `examples/showcase/creek/tier.test.ts`,
  `examples/showcase/island/tier.test.ts` and `examples/lib/stage.test.ts` (the aerial
  perspective's tier switch). The sketches' handlers for the live cuts, the creation-time cuts and
  the start ask are not covered by unit tests; the browser smoke and the device run cover them.
- Docs: [Quality presets](../../docs/concepts/quality-presets.md) describes the scenes' and the
  water add-on's tier cuts, and the water add-on's API reference states what the lighter surface
  ignores.
- Still owed: the `small-tablet` plan passes on the Galaxy Tab A9 Plus. At `ef854a534e` the tier
  applies and the Creek settles, but its frame spends 712 ms in the opaque pass; the next cuts or
  the next probe must name what that pass draws. The Island's WebGL2 memory went over its limit by
  13 MiB, and its GPU went away once.
