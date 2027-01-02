# D-550: A tablet with 4 GB of memory starts small, and the showcases have a floor there

Status: decided and built: the start of a small tablet, the shorter shadow lookup, the lighter showcases, and the `small-tablet` device plan. Creek and Skyway reach 10 frames a second on a Galaxy Tab A9 Plus, and the island does not. The plan ran on the tablet at `3f2ddf2ed9` as `--only` the two Creek and Island pages, and passed the capabilities check and all four of those pages, matching the figures below; that run did not include Skyway. [D-590](D-590-tablet-showcases-lighten-in-the-tier.md) adds the water add-on's lighter surface and the Creek's and the Island's further tier cuts.

Summary: A tablet that reports 4 GB or less starts at Low, on a canvas of one device pixel per CSS pixel, in the lowest quality tier, with the depth prepass on WebGPU. With lighter shadows, clouds and wind in that tier, a Galaxy Tab A9 Plus (Adreno 619) draws Creek at 10.6 to 12.2 frames a second, the island at 5.9 to 8.0 and Skyway at 12.4 to 17.2, on WebGPU and WebGL2. Release 0.3.5 draws them at 1 to 3, or loses the GPU.

## Question

The release's showcases do not play on a tablet with 4 GB of memory. What must the engine and the scenes change, so that such a tablet draws each of them, and so that a heavier scene shows up in a test?

## Rule

- No start on such a tablet may lose the GPU. The driver ends the page's GPU after a frame of about 2 seconds, and the browser then gives the page no adapter for about 2 minutes.
- A showcase plays at 10 frames a second or more there. Where it cannot, the plan's floor for it stands just under what it does.
- The engine never picks a preset from the GPU's name. The device's memory, pointer and screen decide.
- The four presets keep their look on every other device. The tier may look plainer (D-382).

## Data

The Galaxy Tab A9 Plus (SM-X216B, Adreno 619, 4 GB, Android 14, Chrome 152), 800 by 1112 CSS pixels, with the scene's camera moving. The engine chose every setting itself, and the governor went to a third of the canvas in each run. The first runs came before the last fixes of the scenes, and the last runs after them.

| Scene and GPU path | Release 0.3.5 | First runs | Last runs | First picture | GPU memory |
| --- | --- | --- | --- | --- | --- |
| Creek, WebGPU | the driver refuses the water (E1307), then the GPU goes away (E1302) | 10.9 fps | 12.1 fps | 32 s | 141 MiB |
| Creek, WebGL2 | not measured | 10.6 fps | 12.2 fps | 19 s | 139 MiB |
| Island, WebGPU | 1.1 fps at Low | 6.1 and 7.9 fps | 7.9 fps | 54 s | 356 MiB |
| Island, WebGL2 | 0.9 fps at Low | 8.0 fps | 5.9 and 6.0 fps | 29 and 27 s | 387 and 391 MiB |
| Skyway, WebGPU | 1 to 3 fps at Low | 12.4 fps | 13.6 fps | 20 s | 83 MiB |
| Skyway, WebGL2 | 1 to 3 fps at Low | 16.7 fps | 17.2 fps | 15 s | 90 MiB |

In the first runs, a frame took the GPU 76 ms in Creek and 117 to 145 ms on the island, on WebGPU. The island's figures differ with the point of its camera's path. The time of the first picture includes the tool that carries the build to the tablet: the engine itself starts after 6 to 16 s of it.

The tier has to be there from the start. With `?preset=low`, which starts Creek at Low outside the tier, the browser lost the GPU before or soon after the first picture on both paths.

The island's main memory needs watching on WebGL2. In one of its last two runs, a frame failed three times about a minute after the start, because the engine got no more memory (E1109). It drew on. In the other run the engine's memory reached 557 MiB of its 1024 MiB after 90 seconds, with no failure.

What each change is worth on the same tablet, on WebGPU, with the render scale pinned:

| Change | Scene | Without | With |
| --- | --- | --- | --- |
| A third of the canvas's width and height in place of a half | Creek | 3.4 fps | 4.8 fps |
| No read of the sun's shadow map at all, as a bound for the lookup's cost | Creek | 4.8 fps | 7.2 fps |
| The depth prepass | Island | 4.7 fps | 7.9 fps |
| No wind at all, as a bound for the wind's cost | Creek | 5.7 to 6.9 fps | 8.4 fps |
| Every surface in one plain color, as a bound for the shading's cost | Island | 6.1 fps | 14.9 fps |

Changes that gain nothing there: coarser levels of detail and thinner leaf cards (5.7 fps in Creek), and no light from the environment map (5.8 fps in Creek).

How the data was produced: a production build of the three demos, opened in a BrowserStack Automate session of the tablet. Each of the first runs let the scene settle for 50 seconds or more, then counted frames for 6 to 8 seconds. The last runs took the steps of the `small-tablet` plan: 20 seconds after the scene settled, then a count of 10 seconds. The GPU times come from timestamp queries around each pass.

## Look

Below Low's own look only the tier changes, and it exists for devices that cannot draw Low. In the tier, shadow edges are harder, Creek's cloud sea is one sheet in place of a marched volume, Creek's water mirrors no plants, and no shadow falls on a plant's own leaves. Pictures of both scenes at a third of the canvas show the leaves only slightly brighter. Plants there all lean with one wind, so no gust travels across a wood. At the presets, Skyway's street lamps reach 32 m at Low in place of 64 m, where a lamp gives less than a tenth of its brightest.

## Decision

1. **A tablet that reports 4 GB or less is a small tablet.** A browser reports the memory in steps, so a tablet with a little more memory can read 4 GB and count as one. It starts at Low. Low draws its canvas at one device pixel per CSS pixel at most. Every picture buffer has the canvas's size at any render scale, so the canvas is the budget that counts. The texture budget of [D-12](D-12-memory-budgets.md) stays, since the scenes hold less than Low's share of it.
2. **Its first start begins in the lowest quality tier and runs no calibration.** So does each later start at Low with no calibration behind it, whoever chose Low. The `?preset=` switch and hold mode keep Low's own picture, since a test asks for them. A sketch with `lowestTier: false` keeps its word too: its author says that the tier cannot help it. A calibration draws its first frames at the whole render scale, which takes seconds there and loses the GPU. After 30 seconds of lasting headroom, the next start calibrates. A result that ran Low far too slowly waits for the same headroom, whatever its age ([D-489](D-489-calibration-at-first-run.md)).
3. **The governor goes to the floor in one step where the frames miss by far.** Four times the budget or longer counts as far, when the smaller picture could not make up for it. Outside the tier the miss must last two judged seconds. A stored calibration that ran Low under a quarter of its target starts the next run in the tier.
4. **The tier's shadows cost less.** A `shadowFilter` of 1 reads the shadow map once for each pixel. Far cascades draw every 8th frame. The sun's shadows stay on ([D-472](D-472-preset-check-trials-and-shadows.md)).
5. **A small tablet that starts in the tier draws the depth prepass on WebGPU**, unless the page chose otherwise. The island gains 68%. Creek gains nothing from it, since most of its picture is cut-out leaves, which stay out of the prepass.
6. **The scenes lighten in the tier.** The engine keeps the last frame on screen as the tier begins or ends, until the pipelines that the scene's handlers ask for are built, so a plant whose shadows switch never drops out. The plants of every demo take one wind that the CPU works out once a frame, because their shader worked out the field's noise and gusts at every vertex, in the shadow maps too. Creek draws its cloud as a sheet. No shadow falls on the plants of Creek and the island. The island's sea reads its height at fewer places. [D-590](D-590-tablet-showcases-lighten-in-the-tier.md) adds the water add-on's lighter surface and further cuts to the Creek and the island while the tier applies. This replaces the rule of [D-382](D-382-lowest-quality-tier.md) that the tier keeps the planting and the cloud sea whole: a tablet that cannot draw them needs the lighter ones.
7. **The `small-tablet` device plan guards the result.** It opens the three scenes as a visitor does, on both GPU paths. Each scene has a floor for its rate and a limit for its GPU memory, `SMALL_TABLET_LIMITS`: 8 fps and 192 MiB for Creek, 5 fps and 440 MiB for the island, 10 fps and 128 MiB for Skyway. A lost GPU or an engine failure fails it too.

Rejected:

- **One rate and one memory limit for all three.** The island holds four times Skyway's memory and plays at half its rate. A limit that the island passes would let Skyway double.
- **A lower texture budget for small tablets.** No scene ran out of texture memory, and streaming coarser maps would blur every other scene on these tablets.
- **Coarser levels of detail or fewer cards in the tier.** They gained nothing on the older scenes, where the pixels cost the time. With the AAA look the triangles and leaf overdraw grew, and the owner ruled that the lowest tier draws coarser detail: [D-590](D-590-tablet-showcases-lighten-in-the-tier.md) decision 8 gives the build and the measured figures.
- **The sun's shadows off in the tier.** D-472 rejects it for the flash that it draws.

## Consequences

- `packages/engine/src/quality/`: `smallTablet` and `slowLowest` in the chooser, `capPixels` and `LOWEST_TIER_SHADOWS` in the presets, and the far miss in the governor.
- `crates/null3d-shaders/wgsl/lib/shadows.wgsl`: `sun_quick`. `lib/lights.wgsl`: a pixel skips the lights of its cluster that do not reach it. `final.wgsl`: the upscale reads twelve texels only at an edge.
- `examples/lib/sway.ts` holds the one wind, and `examples/showcase/` the scenes' cuts. [D-590](D-590-tablet-showcases-lighten-in-the-tier.md) adds the water add-on's lighter surface, the scenes' further cuts and the shared stage's tier helpers.
- Docs: [Quality presets](../../docs/concepts/quality-presets.md), [Shadows](../../docs/concepts/shadows.md) and [Phones](../../docs/guides/phones.md). [Devices](../devices.md#the-small-tablet-plan) describes the plan.
- The island's shading is the next cost to cut: with plain colors it reaches 14.9 fps.
