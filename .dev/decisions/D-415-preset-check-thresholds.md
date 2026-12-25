# D-415: The preset check's thresholds

Status: the preset check that this record describes is gone: the calibration of a first run is the only measurement of a preset that the engine chose ([D-489](D-489-calibration-at-first-run.md)), and it keeps the passing share and the rule of a 10% gain. As built before that: proposed by M1-G3, and built. Built: the check, with the thresholds in `quality/check.ts`, which `concepts/quality-presets` prints. When the engine chooses the preset itself, it checks the choice after the sketch's setup. It draws the scene that the setup built, and measures the lower of the presented and completed rates. It lowers the preset by one until a preset holds the target. [D-472](D-472-preset-check-trials-and-shadows.md) replaces the 250 ms grace and the 500 ms window with a settle wait, a 3 s warm-up and a 1.5 s sustained window. Task: M1-G3. The calibration of a first run uses the same target and passing share with shorter times ([D-489](D-489-calibration-at-first-run.md)).

Summary: The preset check holds a preset at 90% of a target of at most 60 frames per second. It waits for the scene to settle, warms up for 3 seconds and measures a 1.5 second window, and it checks only a preset that the engine chose, never Low. [D-472](D-472-preset-check-trials-and-shadows.md) replaced the first grace and window.

## Question

How does the engine check the preset that it chose, and when does a preset hold?

## Rule

The check measures after the scene settles and a 3 second warm-up, and a preset holds at 90% of a target of at most 60 frames per second. A change of preset gets a 500 ms grace, and each preset gets a 1.5 second window.

## Proposed values

| Threshold | Proposed | Why |
| --- | --- | --- |
| Target | The measured refresh rate, at most 60 frames per second, and at most the `?fps=` rate | A 120 Hz iPad or Mac plays smoothly at 60. A higher target would push those devices to lighter presets |
| A preset holds at | 90% of the target | At 60 Hz, a 500 ms window with two dropped frames still holds; three do not |
| Settle before the first measurement | 300 ms with nothing loading, uploading or building, and a 30 s limit | The setup seconds can run far slower than play, so the check does not measure them |
| Warm-up before the first measurement | 3 s | Shaders compile and models upload during the setup, and the frames after it can still run slower than play |
| Grace after a preset change | 500 ms, plus up to 2 s while textures wait to upload | The first frames after a change carry a rebuilt shadow map, and a new pixel ratio reaches the canvas a frame or two later |
| Measurement | 1.5 s per preset | About 90 frames at 60 Hz |
| Lowering | One step at most, taken back when the lighter preset gains under 10% | A step that gains little costs picture quality for no frames |
| Upward trial | From High at 98% of the target, on core WebGPU | A desktop that holds High comfortably may hold Ultra |
| Presets checked | Only a preset that the engine chose, never Low, and never above a visitor's pick | A preset that the page, `?preset=` or hold mode fixes stays. Low has no lighter preset |

[D-124](D-124-target-frame-rate.md) settles the target on 120 Hz displays: the default stays at 60, and a page can defend the display's full rate with the `targetFps` option.

## Data

Headless Chrome 154 through Playwright on a MacBook Pro M5 Max, with a Mac's GPU. The canvas was 320 x 180 at a pixel ratio of 1, so each preset drew the same pixels. Other helpers built and tested on the same Mac.

A light scene held the target. The engine test page's empty scene measured 60 presented and 60 completed frames per second on WebGPU and WebGL2, in 3 of 3 runs each. The call to `createEngine` then took 991 to 1,045 ms with the check, and 144 to 279 ms with `?preset=` fixing the preset. The first frame was done at 164 to 303 ms in both cases. So the check before play adds about 0.8 s before `createEngine` resolves, and nothing before the first frame. During play, the default of [D-386](D-386-preset-check-during-play.md), it adds nothing before either. On the iPad, [D-13](D-13-shader-variants.md#device-warm-up-times-t-26)'s warm-up time runs found about 1 s for each preset measured. With [D-17](D-17-stored-preset-check.md), a repeat visit takes the check's stored result and skips this time.

A heavy scene, 32,768 of the GPU-bound page's spheres, missed the target at every preset:

| Path | Chosen | Rounds (presented / completed fps) | Runs |
| --- | --- | --- | --- |
| WebGPU | High | High 31.0 / 29.6, Medium 24.0 / 23.3, Low 18.6 / 18.2 | Low |
| WebGL2 | Medium | Medium 28.1 / 28.2, Low 20.0 / 20.1 | Low |

The same scene with `?preset=` and no check, measured in 0.5 s windows after `createEngine` resolved, fell over its first 2 seconds and then held:

| Path | Lower rate in each 0.5 s window, fps |
| --- | --- |
| WebGPU | 28, 25, 21, 18, 18, 18, 19, 17, 19, 20 |
| WebGL2 | 27, 24, 21, 19, 19, 19, 19, 20, 21, 21 |

So the check's first round saw this GPU-bound scene about 50% faster than steady play. The rounds fell only because the scene slowed; the presets differ only in the pixel ratio cap here. A device near the threshold could keep a preset that play then misses. A longer grace would catch this, at the cost of loading time.

CI's software GPU drew 8 spheres at 1 to 6 frames per second, so the check lowered High or Medium to Low on every path.

## Open for the owner

- The grace and the window. A 1.5 s grace would let the scene above settle before the measurement, and would add about 1.25 s to each start that checks. Shorter windows cut the cost, and measure fewer frames.
- Dynamic resolution (M1-G4) lets a preset hold its target at a lower render scale. The check measures at the full scale, so it may lower a preset that dynamic resolution could have saved. M1-G6's S4 traces gave no reason to change the target or the share ([D-417](D-417-preset-values.md)).

## The live shadow-map resize test

Not built. The shadow maps draw (#134), but no setting that changes during play resizes them. The governor's shadow steps change how often the far cascades redraw and the filter's size, never a map's size. So the shadow map size stays fixed while a preset runs. It changes only through `quality.setPreset` or `quality.set`, whose first frame waits for its pipelines and targets. The test becomes a condition only if the governor or a live setting comes to resize a shadow map.

## Consequences

- `quality.setPreset` in the sketch changes every setting. `quality.set` takes the settings fixed while a preset runs too, and changes them the same way. The control block's pipeline hold (`Slot.PipelineHold`) makes two frames wait for their pipelines. One is the first frame that records with the new settings. The other is the frame whose `quality.onChange` handlers hear of the change. A change in a frame's own update holds that frame. The promise resolves once the frame after the change is taken.
- The frames of a check before play, and the frames of warm-ups in the setup, run none of the sketch's code. The engine numbers them with its own frames, but the sketch's `time.frame` and the pointer's frame count only the frames that run the sketch. A check during play ([D-386](D-386-preset-check-during-play.md)) measures frames of play, which run it.
- `FrameSummary.skippedDraws` counts the draws that a building pipeline kept from drawing. The preset change test holds it at 0 on every GPU path and thread mode.
- The check's code (`sketch/preset-check.ts`) loads after the first frame, as D-14's option B proposes. The size report prints its files apart from the downloads before the first frame.

