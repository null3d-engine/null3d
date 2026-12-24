# D-496: The render scale has a floor in device pixels per CSS pixel

Status: decided and built. The setting, the page's snapshot of its quality, the two address switches, their tests, the docs and the skills are in place.

Summary: `minPixelRatio` stops the render scale at a number of device pixels per CSS pixel, on every device and after each resize. A page that caps its pixel ratio below the preset's cap gets a floor of 1. The floor also holds in the lowest quality tier, but not after crashed starts or a lost GPU. The page reads what its frames draw with in `engine.quality`.

## Question

`minRenderScale` is a part of the canvas, so its effect depends on the canvas's pixel ratio. A home page capped its phones at a ratio of 1. The governor took the scale to Low's 0.5, and to a third in the lowest tier. Stair treads and roof edges broke into stripes.

The page could not name the floor that it wanted, and it could not see which quality its frames had. How does a page say how few pixels are too few, and what does a page get that says nothing?

## Rule

1. The floor means the same on each device, so its unit is device pixels per CSS pixel.
2. The engine follows the canvas's ratio. A sketch does not need code for each frame.
3. A page that names no floor and no cap keeps the frame rate that the presets give today.
4. The floor never makes the engine fail to start or to come back.

## Data

The lowest pixel density of the scene, in device pixels per CSS pixel:

| Page's cap | At Low's lowest scale, 0.5 | In the lowest tier, a third | With the default floor |
| --- | ---: | ---: | ---: |
| 1.5, Low's own cap | 0.75 | 0.5 | no floor: 0.75 and 0.5 |
| 1 | 0.5 | 0.33 | 1 |
| 0.75 | 0.38 | 0.25 | 0.75 |

How the data was produced: the presets' values multiplied out. `packages/engine/src/quality/presets.test.ts`, `packages/engine/src/quality/governor.test.ts` and `packages/engine/src/sketch/runner.test.ts` hold the rules, and `tests/image/quality.spec.ts` reads the two extremes from a running page on WebGPU and WebGL2.

## Look

The floor looks better at every setting: a line one CSS pixel wide stays whole. The picture in [Thin geometry at a low render scale](../../docs/concepts/quality-presets.md#thin-geometry-at-a-low-render-scale) shows one view at a third of the scale and at the whole canvas. The cost is frame rate on a phone that cannot hold its target. That page keeps its other savings: the budgets, the shadows and the effects.

## Decision

- **A setting, `minPixelRatio`, on `createEngine` and in `quality.set`.** 0 is no floor, and every preset has 0. The engine divides it by the canvas's ratio and rounds the scale up, so the scene never falls below the floor. The higher of this floor and `minRenderScale` holds, up to `maxRenderScale`. In the lowest tier it raises only the tier's own cap, never a `maxRenderScale` that the sketch chose.
- **A page that caps `maxPixelRatio` below the preset's cap gets a floor of 1**, or of its cap where that is lower. Such a page chose its pixels already, and the governor multiplied that saving a second time. `minPixelRatio: 0` takes the default away. A sketch that sets `minRenderScale` itself takes it away too, because it named the floor that it wants.
- **The floor holds in the lowest tier**, and in a start with `?tier=lowest`. A floor that ends where the picture is worst would not help the page that asked for it. Where the floor is the whole canvas, the tier does not start, as [D-472](D-472-preset-check-trials-and-shadows.md) rules for a `minRenderScale` of 1.
- **The floor does not hold after two crashed starts or a lost GPU** ([D-485](D-485-gpu-lost-and-ready-event.md)). There the alternative to a small picture is no picture. It holds again once the governor leaves the tier. A start in the tier then also stops giving its own cap of a third to the presets that `quality.setPreset` picks.
- **`engine.quality` is a snapshot** of the preset, the anti-aliasing mode that draws, the canvas's ratio, the render scale and the tier. The thread that runs the sketch writes them to the shared control block when the settings change and with each frame. So a read costs no message, and it is right before the first frame too.
- **`?min-ratio=` and `?aa=`** replace the two `createEngine` options. A sketch's own `quality.set` still wins, as over the option.

Rejected:

- **A default floor for every page.** Low draws at 0.75 at its lowest scale, and at 0.5 in the tier. A floor of 1 would take most of the governor's room on the phones that need it most.
- **No default at all.** Every page that caps its ratio at 1 would meet the stripes first and search for the setting afterwards.
- **`data-` attributes on the canvas.** They would write to the page's document during play, on a canvas that the page owns. A test reads `engine.quality` as easily.

## Consequences

- `packages/engine/src/quality/governor.ts` keeps the settings' range apart from the range that it draws in. `setPixelFloor` gives the floor, and every entry to the tier and exit from it works out the range again.
- `packages/engine/src/sketch/runner.ts` gives the governor the floor when the settings or the canvas's ratio change. It tells the core that the scale can drop only when that changes.
- A phone page whose floor is the whole canvas draws the final pass in one step, without the 8-bit target of the two-step upscale.
- The benchmark pages, and the test pages that drive the render scale, cap the ratio at 1 for a fixed canvas. They pass `minPixelRatio: 0`, so their runs still exercise the scale.
