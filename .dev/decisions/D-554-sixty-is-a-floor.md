# D-554: Every showcase holds 60 frames a second and its AAA look together at High

Status: decided by the owner. Built: the engine's minimum, the scenes without one of their own, and [the route check](../benchmarks.md#the-route-check), which names the scenes that it covers. No run of the check on the owner's MacBook is in the archive, so nothing here says that the scenes hold the floor.

Summary: At High, every showcase keeps the AAA look and holds 60 frames in every second of its camera route, by day, at a low sun and at night. A visible difference does not land without the owner's decision. `targetFps` is a minimum that the engine defends and never a limit. A stretch may lack one frame, because its border can cut one, so a steady 59 fails.

## Question

How fast must a showcase run at High, and may its look pay for the speed? Does the engine aim for that rate or hold back to it? How does a tool count a second, when frames do not start and end with it?

## Rule

- 60 is a floor. Higher is better, and no second of the route at High may fall under it, by day, at a low sun or at night.
- The engine never limits the frame rate and aims for none. It draws as fast as the display refreshes, and uses 60 only as the minimum by which it picks a preset.
- High always draws at full resolution, and keeps every technique on a desktop ([AAA rendering](../aaa-rendering.md)). Ultra has no speed target.
- A check may pass only what it measured. A second that nobody counted is no pass, and neither is a flight at another hour or resolution.

## Data

The sun's height over the horizon, in degrees, from each scene's own clock and heading:

| Hour of the scene's day | Creek | Island |
| --- | --- | --- |
| 17.5 | 6.5 | 23.7 |
| 18 | 0.0 | 11.0 |
| 19 | -13.0 | -8.7 |
| 22 | -48.6 | -22.4 |

How the data was produced: `timeOfDay` at the hour that `sunClock` gives, as `examples/lib/stage.ts` aims the sun. `bench/lib/route-scenes.test.ts` compares it with the sun of both real stages.

A display of 59.94 Hz shows 59 frames in some seconds and 60 in the others, and never fewer. A steady 59 loses one frame in every second.

Some lags of a route, worked out from the limit of 0.25 seconds on the step of one frame:

| Frames a second | Seconds of the route in 10 seconds |
| --- | --- |
| 4 or more | 10 |
| 3 | 7.5 |
| 2 | 5 |

## Look

The floor and the look hold together, so a repair of one never spends the other. [Hard rule 50](../../AGENTS.md#hard-rules) gives the order of a speed repair. These are its reasons:

- Work that no picture shows is free to remove, so it comes first.
- A viewer sees a showcase in motion. A difference that motion hides costs the look nothing, but only full-size pictures can show that it is hidden.
- A visible difference spends the look. It does not land without the owner's decision, and the owner sees the pictures and the gain first. Both need a trial build, so the rule stops the landing and not the trial.

Pairs of pictures from a real GPU prove the look of each speed repair. A still hides the trails and the flicker of an effect that reuses earlier frames, so such an effect needs pairs in motion.

## Decision

The owner ruled the floor, the look that it must keep, and that the engine sets no limit. The ruling covers Creek, Island, Skyway and every other showcase.

1. **The minimum.** `targetFps` sets the minimum that the calibration, the governor and the stats overlay defend. Without it the minimum is 60, or the display's rate where that is lower. Only `?fps=` holds the drawing back. [D-124](D-124-target-frame-rate.md) holds the option's rules.
2. **The scenes.** Creek and Island set no `targetFps`. A lower one would let the engine keep a preset that misses 60.
3. **The hours.** Day is the hour that a scene opens at. The low sun is its evening hour with the sun about 8 degrees up, worked out from its own clock and heading. Night is 22 h. One fixed hour for all scenes is rejected: at 19 h the sun is down in Creek and Island, and at 17.5 h it stands high in Island.
4. **A second.** A frame belongs to the second that it is presented in. At a steady 60, a border can move one frame into the next second, so a second needs 59.
5. **A stretch.** A border costs one frame in a stretch of any length. So `n` seconds may lack one frame of `60 n`, cut or dropped, and no more. On a faster display, seconds of 120 make up for a second of 59 beside them. A floor of 59 for each second alone is rejected, because a steady 59 passes it.
6. **A display just under 60 Hz.** From 59.5 Hz, a stretch needs the display's rate times its seconds, rounded down to whole frames, less the one at the border. The measured rate can stand 0.02 Hz over the true one. So on a display under 60.5 Hz, a stretch needs one frame less for each whole 50 seconds. A display under 59.5 Hz gives no figure.
7. **Every second counts.** A second that no frame ended counts as 0. No second at either end is forgiven.
8. **Proof of the flight.** The hour, the camera's mode and the route's clock come back from the scene's own controls. The canvas, the preset and the render scale come from the engine during the flight. A flight that differs from what was asked for gives no figure. At High, neither does one that WebGPU on a real GPU did not draw.
9. **The machine.** A 1-minute load of 8 before a flight gives no figure, as in every timing run. Neither does another process that uses more than one core. A limit on the load during a flight is rejected, because the page's own threads raise it ([Benchmarks](../benchmarks.md#what-a-report-measures)).
10. **A scene that falls behind.** The engine counts 0.25 seconds at most for a frame, so under four frames a second the route runs slower than the clock. When the work of the recorded frames explains the gap, the flight is a miss with its figures. When it does not, the clock moved for another reason and the flight gives no figure. A longer measurement is rejected, because a scene that slow has failed already.
11. **More tries.** A flight that the machine alone spoiled flies again, three times at most, and the run keeps each try. A miss is never flown again, because the best of several tries hides a real miss.

## Consequences

- On a true 60 Hz display, one dropped frame is nearly always a miss, whatever dropped it. The report gives the work of each missed second, so a reader can tell the scene from the display.
- `bench/route.ts` flies the routes, `bench/lib/route.ts` judges them and `bench/lib/route-scenes.ts` holds an entry for each scene. [The route check](../benchmarks.md#the-route-check) describes them.
- Only the whole check at High prints `pass`. The results archive refuses a run that lacks a flight.
- The controls of a showcase carry the governor's state in the `quality` group (`examples/lib/controls.ts`).
- Hard rule 50 of `AGENTS.md` states the floor, the order of a speed repair and its proof. A change that costs a scene of the check time runs the check before it lands.
- The frame loop's unit tests draw every callback of a 120 Hz display with a minimum of 60.
