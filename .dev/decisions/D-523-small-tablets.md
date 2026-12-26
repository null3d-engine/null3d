# D-523: A tablet with 4 GB of memory starts small, and the showcases have a floor there

Status: decided and built: the start of a small tablet, the shorter shadow lookup, the lighter showcases, and the `small-tablet` device plan. Creek and Skyway reach 10 frames a second on a Galaxy Tab A9 Plus, and the island does not. Two parts have no figure from the tablet: the island's trees without received shadows, and a run of the plan itself, whose limits come from the same scenes in a hand-made run.

Summary: A tablet that reports 4 GB or less starts at Low, on a canvas of one device pixel per CSS pixel, in the lowest quality tier, with the depth prepass on WebGPU. With lighter shadows, clouds and wind in that tier, a Galaxy Tab A9 Plus (Adreno 619) draws Creek at 10.6 to 10.9 frames a second, the island at 6.1 to 8.0 and Skyway at 12.4 to 16.7, on WebGPU and WebGL2. Release 0.3.5 draws them at 1 to 3, or loses the GPU.

## Question

The release's showcases do not play on a tablet with 4 GB of memory. What must the engine and the scenes change, so that such a tablet draws each of them, and so that a heavier scene shows up in a test?

## Rule

- No start on such a tablet may lose the GPU. The driver ends the page's GPU after a frame of about 2 seconds, and the browser then gives the page no adapter for about 2 minutes.
- A showcase plays at 10 frames a second or more there. Where it cannot, the plan's floor for it stands just under what it does.
- The engine never picks a preset from the GPU's name. The device's memory, pointer and screen decide.
- The four presets keep their look on every other device. The tier may look plainer (D-382).

## Data

The Galaxy Tab A9 Plus (SM-X216B, Adreno 619, 4 GB, Android 14, Chrome 152), 800 by 1112 CSS pixels, with the scene's camera moving. The engine chose every setting itself, and the governor went to a third of the canvas in each run.

| Scene and GPU path | Release 0.3.5 | This build | GPU time of a frame | GPU memory |
| --- | --- | --- | --- | --- |
| Creek, WebGPU | the driver refuses the water (E1307), then the GPU goes away (E1302) | 10.9 fps | 76 ms | 141 MiB |
| Creek, WebGL2 | not measured | 10.6 fps | no timer | not measured |
| Island, WebGPU | 1.1 fps at Low | 6.1 and 7.9 fps | 145 and 117 ms | 351 MiB |
| Island, WebGL2 | 0.9 fps at Low | 8.0 fps | no timer | not measured |
| Skyway, WebGPU | 1 to 3 fps at Low | 12.4 fps | not measured | 85 MiB |
| Skyway, WebGL2 | 1 to 3 fps at Low | 16.7 fps | no timer | not measured |

The two island figures come from two runs at different points of its camera's path.

What each change is worth on the same tablet, on WebGPU, with the render scale pinned:

| Change | Scene | Without | With |
| --- | --- | --- | --- |
| A third of the canvas's width and height in place of a half | Creek | 3.4 fps | 4.8 fps |
| No read of the sun's shadow map at all, as a bound for the lookup's cost | Creek | 4.8 fps | 7.2 fps |
| The depth prepass | Island | 4.7 fps | 7.9 fps |
| No wind at all, as a bound for the wind's cost | Creek | 5.7 to 6.9 fps | 8.4 fps |
| Every surface in one plain color, as a bound for the shading's cost | Island | 6.1 fps | 14.9 fps |

Changes that gain nothing there: coarser levels of detail and thinner leaf cards (5.7 fps in Creek), and no light from the environment map (5.8 fps in Creek).

How the data was produced: a production build of the three demos, opened in a BrowserStack Automate session of the tablet. Each run let the scene settle for 50 seconds or more, then counted frames for 6 to 8 seconds. The GPU times come from timestamp queries around each pass.

## Look

Below Low's own look only the tier changes, and it exists for devices that cannot draw Low. In the tier, shadow edges are harder, Creek's cloud sea is one sheet in place of a marched volume, Creek's water mirrors no plants, and no shadow falls on a plant's own leaves. Pictures of both scenes at a third of the canvas show the leaves only slightly brighter. Plants there all lean with one wind, so no gust travels across a wood. At the presets, Skyway's street lamps reach 32 m at Low in place of 64 m, where a lamp gives less than a tenth of its brightest.

## Decision

1. **A tablet that reports 4 GB or less is a small tablet.** A browser reports the memory in steps, so a tablet with a little more memory can read 4 GB and count as one. It starts at Low. Low draws its canvas at one device pixel per CSS pixel at most. Every picture buffer has the canvas's size at any render scale, so the canvas is the budget that counts. The texture budget of [D-12](D-12-memory-budgets.md) stays, since the scenes hold less than Low's share of it.
2. **Its first start begins in the lowest quality tier and runs no calibration.** So does each later start at Low with no calibration behind it, whoever chose Low. The `?preset=` switch and hold mode keep Low's own picture, since a test asks for them. A sketch with `lowestTier: false` keeps its word too: its author says that the tier cannot help it. A calibration draws its first frames at the whole render scale, which takes seconds there and loses the GPU. After 30 seconds of lasting headroom, the next start calibrates. A result that ran Low far too slowly waits for the same headroom, whatever its age ([D-489](D-489-calibration-at-first-run.md)).
3. **The governor goes to the floor in one step where the frames miss by far.** Four times the budget or longer counts as far, when the smaller picture could not make up for it. Outside the tier the miss must last two judged seconds. A stored calibration that ran Low under a quarter of its target starts the next run in the tier.
4. **The tier's shadows cost less.** A `shadowFilter` of 1 reads the shadow map once for each pixel. Far cascades draw every 8th frame. The sun's shadows stay on ([D-472](D-472-preset-check-trials-and-shadows.md)).
5. **A small tablet that starts in the tier draws the depth prepass on WebGPU**, unless the page chose otherwise. The island gains 68%. Creek gains nothing from it, since most of its picture is cut-out leaves, which stay out of the prepass.
6. **The scenes lighten in the tier.** The engine keeps the last frame on screen as the tier begins or ends, until the pipelines that the scene's handlers ask for are built, so a plant whose shadows switch never drops out. The plants of every demo take one wind that the CPU works out once a frame, because their shader worked out the field's noise and gusts at every vertex, in the shadow maps too. Creek draws its cloud as a sheet. No shadow falls on the plants of Creek and the island. The island's sea reads its height at fewer places. This replaces the rule of [D-382](D-382-lowest-quality-tier.md) that the tier keeps the planting and the cloud sea whole: a tablet that cannot draw them needs the lighter ones.
7. **The `small-tablet` device plan guards the result.** It opens the three scenes as a visitor does, on both GPU paths. Each scene has a floor for its rate and a limit for its GPU memory, `SMALL_TABLET_LIMITS`: 8 fps and 192 MiB for Creek, 5 fps and 440 MiB for the island, 10 fps and 128 MiB for Skyway. A lost GPU or an engine failure fails it too.

Rejected:

- **One rate and one memory limit for all three.** The island holds four times Skyway's memory and plays at half its rate. A limit that the island passes would let Skyway double.
- **A lower texture budget for small tablets.** No scene ran out of texture memory, and streaming coarser maps would blur every other scene on these tablets.
- **Coarser levels of detail or fewer cards in the tier.** They gain nothing, as the data shows: the pixels cost the time.
- **The sun's shadows off in the tier.** D-472 rejects it for the flash that it draws.

## Consequences

- `packages/engine/src/quality/`: `smallTablet` and `slowLowest` in the chooser, `capPixels` and `LOWEST_TIER_SHADOWS` in the presets, and the far miss in the governor.
- `crates/null3d-shaders/wgsl/lib/shadows.wgsl`: `sun_quick`. `lib/lights.wgsl`: a pixel skips the lights of its cluster that do not reach it. `final.wgsl`: the upscale reads twelve texels only at an edge.
- `examples/lib/sway.ts` holds the one wind, and `examples/showcase/` the scenes' cuts.
- Docs: [Quality presets](../../docs/concepts/quality-presets.md), [Shadows](../../docs/concepts/shadows.md) and [Phones](../../docs/guides/phones.md). [Devices](../devices.md#the-small-tablet-plan) describes the plan.
- The island's shading is the next cost to cut: with plain colors it reaches 14.9 fps.
