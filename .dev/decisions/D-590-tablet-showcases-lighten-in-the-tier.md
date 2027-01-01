# D-590: The showcases and the water add-on lighten in the lowest quality tier

Status: decided and built: the water add-on's lighter surface and the Creek's and the Island's tier
cuts, in the shared stage and the scenes. The tablet at `b46617d14b` started the Creek and the
Island on WebGPU with no E1307, but the plan's pages did not settle before their measure began and
their rates missed the floors; the run measured loading, not settled play. The probe grid cut, the
Creek's prepass cut and the longer wait for a settled scene are built, and the tablet run at the
next tip is pending.

Summary: After the first AAA look and the second pass, the Adreno 619 refused the water add-on's
WebGPU pipeline with E1307, on the Creek and the Island alike, and the scenes drew well under their
floors in the same impaired sessions. The lowest quality tier now draws a lighter water surface:
no loops that read the scene depth, no cone gather of the mirror, no white-water strands or bubble
lace, no bent view of the bed, no state grid, no rain rings and no wind crests. The Creek also clears
its air and hardens its sun shadows and draws no litter decals, and the Island also clears its haze,
uses the analytic sky, turns its cloud shade and harbour status off, dries its terrain's shore band
and thins its far shadow cascades. The four presets keep their look.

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
BrowserStack Automate, running the `small-tablet` plan. Results and record files are in
`.dev/tested-devices/galaxy-tab-a9-plus-sm-x216b-chrome/`.

| Build | Creek WebGPU | Creek WebGL2 | Island WebGPU | Island WebGL2 |
| --- | --- | --- | --- | --- |
| `3f2ddf2ed9` (#938) | pass, 12.38 fps, 146.7 MiB | pass, 12.56 fps, 131.8 MiB | pass, 7.78 fps, 348.4 MiB | pass, 5.54 fps, 385.3 MiB |
| `f17592adbd` (#958) | fail, E1307 on the water material, 1.87 fps | fail, 1.09 fps | fail, E1301 (no WebGPU left) | fail, 0.13 fps |
| `545eccbe09` (main and the Skyway work) | fail, E1307 twice, 0.46 fps | fail, 0.96 fps | fail, E1307 twice, 0.32 fps | fail, 2.07 fps |
| `b46617d14b` (the lighter water surface) | no E1307, 0.62 fps, scene not settled | 1.06 fps, scene not settled | no E1307, 0.29 fps, scene not settled | 0.21 fps, GPU lost once, scene not settled |

The `f17592adbd` and `545eccbe09` WebGL2 pages ran after the WebGPU refusals in the same browser
session, and the session reported 1x1 canvases and lost the GPU once, so their rates do not stand
as clean measurements. The GPU memory at `545eccbe09` was within the limits: Creek 161.9 to 167.4
MiB of 192 and the Island 197.0 to 393.6 MiB of 440.

The run at `b46617d14b` (run 20270101-115943 on the Galaxy Tab A9 Plus) had no E1307: both WebGPU
pages built the water pipeline and ran. All four Creek and Island pages reported `sceneSettled`
false, where the run at `3f2ddf2ed9` reported it true: the demo-frames page waits at most 30
seconds after the first frame for the scene's loading card to clear, and the heavier scenes had not
cleared it by then. The measure therefore covered loading. On the Creek WebGPU page, the first 14 seconds of the
per-second series reported no presented and no completed frame, the frame intervals ran up to
12.5 seconds, and the last six seconds showed 0.5 to 3 frames a second. The thread figures were
sound: the sketch worker took 26 ms a frame and the render replay 3.4 ms, while the GPU held a
frame for 1.27 seconds at the median, and the single GPU sample (656 ms) put 557 ms in the prepass
and 94 ms in the later passes. The Island WebGPU page measured before its trees and town had
landed (three frames, 617k triangles and 492 draws a frame). The Island WebGL2 page drew 24.5M
triangles a frame while its growth was under way (2.6M at `3f2ddf2ed9`), with the sketch worker at
272 ms (182 ms recording) and the render replay at 262 ms; its frames took over two seconds, and the
GPU went away once. The GPU memory stayed within the limits: Creek 161.2 to 166.9 MiB of 192 and
the Island 337.6 to 385.3 MiB of 440. Skyway WebGL2, last in the same session, drew 13.18 frames a
second; Skyway WebGPU was skipped only because the GPU lost on the Island WebGL2 page had not come
back.

The refused pipeline is the water add-on's material, `packages/water/src/water.wgsl`, in both
scenes: custom material 148 at `f17592adbd` and 152 at the branch tip for the Creek, and 152 and 157
for the Island, as the runner's template probe maps them. It failed twice, the second time alone,
with `CreateGraphicsPipelines failed with VK_ERROR_UNKNOWN`. The device stayed up.

The generated shaders, compiled with the Vite shader compiler for the material's WebGPU build:

| Shader | WGSL bytes | GLSL fragment bytes |
| --- | --- | --- |
| `3f2ddf2ed9` water surface | 148,349 | 193,973 |
| `f17592adbd` water surface | 203,465 | 252,042 |
| `0f6ed7c4a2` water surface | 209,121 | 265,165 |
| merged main, lighter surface | 154,355 | 187,915 |

The water's own fragment code grew because the first AAA look added the cone gather of the mirror
with its loops that sample the scene depth, the bent view of the bed with loops over the scene
depth, the white-water strands, the bubble lace and the near foam. The lighter surface keeps the
old surface's work and drops those additions, so its fragment is smaller than the one that built at
`3f2ddf2ed9`. The rest of the growth is the standard material template, which every custom material
of both scenes built with.

Why it points at the shader and not at memory: the refusal repeats when the pipeline builds alone,
the Island holds far less GPU memory at the refusal (197 to 394 MiB) than it did when the same
pipeline built at `3f2ddf2ed9` (348 MiB), and only the water material is refused while the other
custom materials of the scenes build. This differs from the memory-short refusal in [Driver bug reports](../driver-bugs.md).

How the data was produced: the three builds ran the `small-tablet` plan through BrowserStack
Automate on the tablet. The shader sizes come from `compileMaterial` of the Vite shader compiler
with the water material's permutation word 8388646 (WebGPU) and 8388647 (WebGL2), on this Mac.

## Look

In the tier the water shows its waves, the foam round stones, a sharp single-tap mirror, the
caustics and the soft shore, without the white-water strands, the bubble lace, the mirror's gather
and the bent bed. The Creek's tier air is clear with hard shadow edges and no litter decals; the
Island's clear air, analytic sky and dry shore band read plainer, as D-382 allows below Low. The
four presets draw the fuller look unchanged.

## Decision

1. **The water add-on draws a lighter surface while the lowest quality tier applies.** The new
   `packages/water/src/water-lowest.wgsl` declares the same uniforms and textures as the full
   surface. `createWater` picks it when the tier applies at creation and swaps the material when
   the tier begins or ends, freeing the material it leaves. The lighter surface drops the loops
   that read the scene depth (the mirror's look-aside and the bent view), the cone gather, the
   white-water strands, the bubble lace, the near foam, the state grid read, the rain rings and the
   wind crests in the fragment.
2. **The Creek lightens in the tier.** The shared stage's fog and lit shafts turn off, the sun's
   shadow edges harden (`angularSize` 0), and the litter decals are not created. The existing
   plants, cloud sea and water cuts stay.
3. **The Island lightens in the tier.** The shared stage's fog and lit shafts turn off, the aerial
   perspective clears, the sun's shadow edges harden, the physical sky gives way to the analytic
   sky, the cloud shade turns off, the far shadow cascades draw every eighth frame, the terrain's
   wet band is left out at creation, the hills' far shadows and the harbour's state grid are left
   out, and the anisotropic filtering starts at Low's own value. The existing planting and water
   cuts stay.
4. **Each cut is undone when the tier ends**, and the scene restores the visitor's fog and shaft
   wishes. The shared stage gains `setAerialPerspective`, which changes the factor of the air's
   haze on far objects.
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
  surface returns the water's fragment to the size that built on the tablet before the AAA look,
  and the tier needs its cuts for the frame rate anyway; the pending tablet run confirms it.

## Consequences

- `packages/water/src/water-lowest.wgsl`, `packages/water/src/water.ts` and
  `packages/water/src/water-lowest.wgsl.d.ts`.
- `examples/lib/stage.ts` (`setAerialPerspective`).
- `tests/pages/demo-frames.ts` (the wait for a settled scene, 120 seconds).
- `examples/showcase/creek/` (`parts.ts`, `plants.ts`, `sketch.ts`) and
  `examples/showcase/island/` (`parts.ts`, `land.ts`, `sketch.ts`).
- Tests: `packages/water/src/water.test.ts` (the lighter surface's declarations and missing heavy
  work), `packages/water/src/cadence.test.ts` (the material swap and restore across a tier change),
  `examples/showcase/creek/tier.test.ts`, `examples/showcase/island/tier.test.ts` and
  `examples/lib/stage.test.ts` (the aerial perspective's tier switch).
- Docs: [Quality presets](../../docs/concepts/quality-presets.md) describes the scenes' and the
  water add-on's tier cuts.
- Still owed: the `small-tablet` plan at the next built tip on the Galaxy Tab A9 Plus, with the
  three cuts and the longer wait above. If it passes, record its figures here and close the E1307
  entry in [Driver bug reports](../driver-bugs.md).
