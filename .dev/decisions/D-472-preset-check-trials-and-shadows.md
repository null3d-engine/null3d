# D-472: The preset check settles, trials each step, and keeps the sun's shadows

Status: the preset check that this record describes is gone: the calibration of a first run is the only measurement of a preset that the engine chose ([D-489](D-489-calibration-at-first-run.md)), and it keeps the passing share and the rule of a 10% gain. As built before that: decided and built. The check waits for the scene to settle and a warm-up, measures a sustained window, lowers at most one step, and takes back a step that gains too little. A desktop with core WebGPU trials Ultra after a comfortable High. A preset that the visitor picks in the sketch's controls is stored and runs at the next start without a check. The lowest quality tier keeps the sun's cast shadows on, and does not enter where the render-scale floor is the whole canvas. The tests and docs are updated. D-392's jump to Low, D-415's 250 ms grace and 500 ms window, and D-382's shadow cut are replaced. A phone or a tablet goes up from its preset only in the calibration of a first run. Every setting of a lighter or heavier trial now follows its preset, apart from GPU occlusion ([D-489](D-489-calibration-at-first-run.md)).

The step down in that calibration judges each step against the last preset that the steps kept. A step that gains less than 10% leads on to the next lighter preset. The kept preset comes back where no lighter preset gains 10% on it. It also comes back where one holds without that gain.

So a device that gains nothing from a lighter picture keeps its own, as this record asks. On an Apple M3 Max at 1440 by 900 with a pixel ratio of 2, Creek drew High at 18 frames a second. Medium drew 20 and Low 60. A rule that stopped at the first step left 2 of 5 runs at High.

Summary: A transient miss fell a capable desktop from Ultra to the lowest tier, which switched the sun's shadows off and on and dropped the render scale, while the preset name stayed the same. The check now measures settled, warmed-up play over 1.5 s, lowers one step at most, and keeps a step only when it gains 10% more frames. Ultra is tried from a comfortable High and kept only when it holds. The tier keeps shadows on, and Ultra never enters it.

## Question

A 45.5 s Ultra recording showed two abrupt luma steps, +2.35 levels at 36.7 s and -2.35 at 42.6 s, lasting frames, while the HUD still said Ultra. The viewer also saw the picture drop resolution while the preset name stayed High or Ultra. Creek sometimes started at Low on a desktop that later ran Ultra at 71 frames a second, because a loaded check could drop more than one step. Island ran Low and High at similar rates, so a lowering cost picture and gained little. Which rules should the check and the lowest tier follow?

## Rule

1. The check waits until nothing loads, uploads or builds for 300 ms, then warms the settled scene up for 3 s. It never measures the setup's own slow frames.
2. It measures a sustained window of 1.5 s, and reads the lower of the presented and completed rates.
3. A check lowers at most one step from the preset that it started with, so it never falls from High to Low in one check.
4. After a lowering, the check measures again. A step that does not reach 10% more frames per second is taken back, and the check stops lowering for that start.
5. On a desktop with core WebGPU, a High that holds 98% of the target or more trials Ultra. Ultra is kept, and stored, only when it holds the target. Otherwise High comes back and the check stops.
6. A check that takes a preset back ends once that preset draws at play's rate again, for 4 s at most. A page that waits for `engine.presetChecked` then measures steady play.
7. A preset that the visitor picks with `quality.setPreset` in the sketch's controls is stored per sketch and capped by the GPU path's highest preset. The next start runs it without a check. A crashed start can still lower it.
8. The lowest quality tier keeps the sun's cast shadows on. It takes its savings from the render scale, bloom, reflections and a shorter shadow lookup ([D-523](D-523-small-tablets.md)). It does not enter where the render-scale floor is already the whole canvas, as at Ultra, where a transient miss would otherwise drop the scale from the whole canvas to a third. Desktops leave the governor off by default, so during play they reach no tier unless a sketch turns it on ([D-474](D-474-governor-on-phones-and-tablets.md)).

## Data

How the data was produced: the examples page on the development server at `http://localhost:6183/examples/`, in Orca's embedded headless browser, on a MacBook Pro with 18 logical cores and 32 GB of memory, an Apple metal-3 GPU, Chrome 156 (Electron 45.4.1), at a pixel ratio of 1. The page read the engine with `?bench`, through `engine.mode`, `engine.measure()` and `engine.inspect('stats')`, and read the HUD's Shadows control as its `aria-pressed` state. The machine was loaded by other sessions; each run records the 1-minute load average.

| Run | Load (1 min) | Check rounds, completed fps | Ended at | After the check |
| --- | --- | --- | --- | --- |
| Creek, `?bench&check=fresh` | 24.8 | High 105.1, Ultra 81.9 | Ultra | 4 s later: Ultra at 90.7 fps, render scale 1, HUD Shadows on |
| Creek, repeat of `?bench` | 12.99 | Reused a stored High result, `reused: true` | High | 5 s later: High at 118.1 fps, render scale 1, HUD Shadows on |
| Island, `?bench&check=fresh` | 13.0 | High 38.6, Medium 46.0 | Medium | 3 s later: Medium at 34.7 fps under the load |
| Island, `?bench&check=fresh`, after the load eased | 11.1 | High 72.6, Ultra 68.9 | Ultra | 3 s later: Ultra at 62.4 fps, render scale 1, HUD Shadows on |

- The first Creek run kept Ultra by the upward trial: High reached 105.1, comfortably above 58.8, and Ultra held 81.9 against a target of 60.
- The first Island run lowered High by one step only, to Medium, and kept it: 46.0 frames a second against 38.6 is a gain of 19%. It did not fall to Low. The same scene then ran at 67.2 fps once the other tab closed, so the measurement caught a loaded moment. The second start confirms a lowering before it is reused, so one such measurement does not hold the device lower.
- The second Island run kept Ultra by the upward trial: High reached 72.6, and Ultra held 68.9. Three seconds of play at Ultra read 62.4.

The tier and the shadows:

| Run | Load (1 min) | Preset and target | What was seen |
| --- | --- | --- | --- |
| Creek, `?bench&preset=ultra&target-fps=display` | 10.0 to 11.95 | Ultra, target 144 | 12 s of 45 to 58 fps at the whole render scale: render scale stayed 1, and the HUD Shadows stayed on |
| Creek, `?bench&preset=high&target-fps=display` | 10.0 to 11.95 | High, target 144 | The render scale fell below High's 0.75 floor, toward the tier's third, while the preset stayed High and the HUD Shadows stayed on at every sample |

At Ultra the render scale's floor is the whole canvas, so the governor's ordinary scale step has no room. Without the rule, 5 s at that floor while frames miss enters the tier, which drops the scale to a third and, before this change, cut the shadows. The 12 s sample shows no entry. At High the tier still enters and takes resolution, but the shadows never switch off, so the HUD and the picture agree.

A visitor pick was tested on Creek. `engine.postToSketch('quality', 'medium')` reached the controls' `quality.setPreset('medium')`, which stored `null3d.preset:…` as `medium`. A reload of the same address ran Medium with `engine.mode.presetCheck` null, at 81.2 fps with the HUD Shadows on: no check measured it.

## Look

At Ultra the picture keeps its resolution and its shadows through a transient miss, so no luma step appears. At High the tier still softens the picture, as dynamic resolution already does, but the shadows no longer blink. A lowering that gains too little no longer changes the picture: the check takes it back. The upward trial shows Ultra only where it held for the sustained window.

## Decision

Take the rules above.

- The settle wait is the runner's own settled state: no loads, no texture waits and no pipeline builds, and during play no named work. Before play, work that a sketch names for after the first frame cannot run yet, and the full texture chains wait for that frame, so they do not hold the check. The check cannot await `engine.settled`, which waits for the check to end.
- The wait after a take-back is the one that a lowering already had. Without it, the check ended at the first frame of the restored preset, which was still making its GPU objects. The render scale test then counted 35 new objects in steady play, where it allows none (CI run 49209693138). With the take-back forced on a Mac's SwiftShader, WebGL2 counted 55 in 3 runs of 3. With the wait it counted none in 3 of 3.
- The one-step cap uses the preset that the check starts with, which is the stored or requested preset. A resumed check may take one more step from its own start.
- The 10% gain is `CHECK_GAIN_SHARE`; the comfort for the upward trial is `CHECK_COMFORT_SHARE` at 98%.
- The result records `endedAt`, so a check that took a step back ends at the preset it restored, not at the round that missed.
- `CheckStore` confirms a result at once when it held its start preset or rose above it. A lowering still needs the second start (D-471).
- `lowestTierCuts` no longer sets `castShadows`. `lowestReady` requires the render-scale floor to be below the whole canvas.
- A sketch's `setPreset` marks the update with the preset as the visitor's choice, which the page stores. The page reads it only when it chooses the preset itself, caps it by the GPU path and applies the crash caps.

## Alternatives rejected

- Keep the shadows but cut more elsewhere in the tier. The tier keeps the render scale, bloom and reflection cuts; the remaining cuts cost more look than they save, and switching the shadows off and on read as a flash in the picture.
- Enter the tier at Ultra with shadows kept. The scale drop from the whole canvas to a third is still a cliff on a transient miss, and the picture changes while the name stays Ultra.
- Store only results that lowered the preset, and leave the visitor's pick unpersisted. A visitor who picks High on a strong desktop would meet the automatic choice again at every start.
- Let the check overrule the visitor's pick. The pick is deliberate, and the viewer can lower it again if the device cannot hold it.

## Consequences

- `quality/check.ts`: the new times and shares, `holdsComfortably`, `improved` and `roundRate`; `CHECK_FAR_SHARE` and `farBelowTarget` are gone.
- `sketch/preset-check.ts`: the settle and warm-up, the sustained window, the one-step lowering, the take-back, and the upward trial.
- `quality/presets.ts`: `presetAfterMiss` lowers one step; the tier keeps the shadows.
- `quality/governor.ts`: no tier entry at a whole-canvas floor, whether `minRenderScale` or `minPixelRatio` sets it ([D-496](D-496-pixel-ratio-floor.md)).
- `page/check-store.ts`: `endedAt` and the stored visitor choice.
- `page/engine.ts` and `sketch/quality.ts`: the visitor choice reaches the next start, and a sketch's `setPreset` marks it.
- `sketch/runner.ts`: the settled state and the upward trial's device facts.
- Tests: the check, the store, the governor, the presets, the quality API, the runner and the showcase controls.
- Docs: [Quality presets](../../docs/concepts/quality-presets.md#the-calibration), the generated check rules and the develop skill's performance reference.
