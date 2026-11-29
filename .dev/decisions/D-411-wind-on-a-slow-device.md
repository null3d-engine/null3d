# D-411: The wind's field on a slow device

Status: decided and built in `packages/wind/src/wind.ts`: Low's rows step a page's own grid, and a live frame's cycles have a cap. The rows are [D-283](D-283-fluid-wind-cost.md)'s smallest grid row, which the owner accepted; the cap is this record's choice. Pending: no CI run has drawn the allocation check's field at 64 texels with these rows.

Summary: A page's own grid at Low makes 150 runs of the pass a second, where it made 1,320, and the governor lightens it. A live frame runs at most 2 cycles at a 66 ms step, 3 at 33 ms and 5 at 16 ms. On this Mac's SwiftShader at Low, a 64-texel field's WebGL2 frame fell from 48.9 to 36.1 ms, and Medium, High and Ultra run as before.

## Question

A page that names its own wind grid keeps it at Low, the preset of the slowest devices. What should that field cost there? How many cycles may one frame run on a device where a cycle takes longer than its step?

## Rule

- Low is the cheapest preset. Its field costs no more than the cheapest row that keeps a field, within Low's 0.5 ms a frame ([D-283](D-283-fluid-wind-cost.md)).
- The frame-budget governor can lighten every field that runs.
- A device whose frames all stay under a fifteenth of a second runs all of its air. A device that holds the preset check's target draws such frames, apart from a hitch. A 30 Hz display at Ultra owes 2 to 4 cycles a frame and keeps all of them.
- Any frame longer than that runs at most the cap and drops the rest. That covers a hitch on a healthy device, and a slow frame of a page whose preset the check did not choose.
- Air that a frame cannot run is dropped, never owed ([D-265](D-265-wind-field-first-stage.md)).
- A held frame still runs the air of the whole hold, up to ten seconds, so held pictures keep their air.

## Data

Every figure below comes from a local probe on this Mac, an Apple M3 Max with 36 GB, through the job queue. The probe opens S1 with 1,000 boxes and the field of the `--wind` switch, as `bun run bench:allocation` does. It waits for the scene and the preset check, then counts S1's frames over a window. A probe-only wrapper around `setPassSteps`, never committed, counts the runs and cycles of each frame's pass and the air that ran.

SwiftShader runs take CI's flags, a pixel ratio of 0.5 and a 45-second window. The preset check picks Low there on both paths. Real-GPU runs take Chrome for Testing 156 on the Mac's GPU at 60 Hz and a 30-second window.

Other sessions' jobs ran beside every run, at loads of 2 to 26, so a frame time moves by a few milliseconds between runs. The before runs used main's add-on at `cc7c724cc`, and the after runs this record's.

The field at Low on SwiftShader, at the grid that the page names. A cycle is the pressure runs and 2 more. "Most" is the most cycles that one frame ran.

| Path and grid | Frame before (ms) | Runs a frame before | Most before | Frame after (ms) | Runs a frame after | Most after |
| --- | --- | --- | --- | --- | --- | --- |
| WebGL2, no field | 34.6 | | | 35.3 | | |
| WebGL2, 16 texels | 40.2 | 53.1 | 12 | 35.0 | 5.3 | 1 |
| WebGL2, 64 texels | 48.9 | 64.6 | 5 | 36.1 | 5.5 | 1 |
| WebGL2, 128 texels | 124.7 | 164.3 | 12 | 37.8 | 5.7 | 1 |
| WebGPU, no field | 23.8 | | | 23.8 | | |
| WebGPU, 16 texels | 24.5 | 32.3 | 5 | 25.0 | 3.8 | 1 |
| WebGPU, 64 texels | 25.4 | 33.5 | 4 | 24.4 | 3.7 | 1 |
| WebGPU, 128 texels | 38.4 | 50.7 | 6 | 24.2 | 3.7 | 1 |

Before, every runs count was a multiple of 22: the add-on's 1/60 s cycle of 20 pressure runs. At 64 texels on WebGL2 that is 64.6 runs at 20.4 frames a second, or 1,320 runs a second. After, it is 5.5 runs at 27.7 frames a second, 152 runs a second, which is Low's 150.

At 128 texels on WebGL2 the old field fed on itself. A frame ran 7.5 cycles on average and up to 12, and the page drew 8 frames a second against 28 without the field.

CI's runners drew 64 texels that way in run 46229010349 ([Benchmarks](../benchmarks.md#allocation-and-profiling)). A forced Medium at 128 texels on WebGL2 drew 53.1 ms frames before the change. It ran 14.5 runs a frame, so Medium cost less than Low.

At Low's 66 ms step, 604 of 1,286 WebGL2 frames and 1,118 of 1,800 WebGPU frames ran no cycle at 16 texels. The rest ran one cycle each.

The real GPU at each preset, with the page's 64-texel grid. The rows of Medium, High and Ultra did not change, and no frame reached the cap.

| Path and preset | Cycles a frame before | Most before | Cycles a frame after | Most after | Cap |
| --- | --- | --- | --- | --- | --- |
| WebGPU Medium | 0.50 | 1 | 0.51 | 1 | 3 |
| WebGPU High | 0.51 | 1 | 0.51 | 1 | 3 |
| WebGPU Ultra | 1.04 (84 of 1,800 frames ran 2) | 2 | 1.04 (85 of 1,800 ran 2) | 2 | 5 |
| WebGL2 Medium | 0.25 | 1 | 0.25 | 1 | 2 |
| WebGPU Low | none | | 0.25 | 1 | 2 |

WebGL2 caps High at Medium, so its High run drew Medium's figures. Every run held 60 frames a second.

The real GPU at a fixed frame rate (`?fps=`), with the add-on's cap. 15 frames a second is the preset check's floor, a quarter of a 60 Hz target. "Air" is the share of the sketch time that the cycles covered. It reads within one step of the whole window, so 0.999 is no loss.

| Path, preset and rate | Cycles a frame | Frames by cycles | Most | Cap | Air |
| --- | --- | --- | --- | --- | --- |
| WebGPU Ultra, 30 fps | 2.08 | 1: 87, 2: 664, 3: 136, 4: 13 | 4 | 5 | 1.000 |
| WebGPU Ultra, 15 fps | 4.16 | 3: 13, 4: 354, 5: 83 | 5 | 5 | 0.998 |
| WebGPU Medium, 15 fps | 2.02 | 1: 10, 2: 421, 3: 19 | 3 | 3 | 1.000 |
| WebGPU Low, 15 fps | 1.01 | 0: 4, 1: 438, 2: 8 | 2 | 2 | 0.999 |
| WebGL2 Medium, 15 fps | 1.01 | 0: 1, 1: 444, 2: 5 | 2 | 2 | 0.999 |
| WebGL2 Low, 15 fps | 1.01 | 0: 7, 1: 433, 2: 11 | 2 | 2 | 0.999 |

A 30 Hz display at Ultra owes up to 4 cycles in a frame. A late frame also carries the part of a step that the frame before left. At 15 frames a second Ultra lost about 0.2% of its air, in the few frames longer than 80 ms. No other row lost any.

The cap on a device where one cycle takes longer than its step. This Mac's SwiftShader with a 512-texel grid stands in for it: a run there costs more than a run at 64 texels on CI's runners. A probe-only switch set the cap to none, to the add-on's rule, or to one cycle a frame. The engine's own step of at most a quarter of a second held every run.

"Sketch time" is the share of the wall clock that the sketch's time covered. "Air" is the share that the field's cycles covered. Loads ran from 14 to 31.

| Path and preset | Cap | Frame (ms) | Cycles a frame | Sketch time | Air |
| --- | --- | --- | --- | --- | --- |
| WebGL2 Low, no field | | 36.8 | | | |
| WebGL2 Low | none | 388.0 | 3.78 | 0.644 | 0.644 |
| WebGL2 Low | rule, 2 | 298.0 | 2 | 0.824 | 0.443 |
| WebGL2 Low | 1 | 201.8 | 1 | 0.808 | 0.327 |
| WebGL2 Medium | none | 762.8 | 3.80 | 0.328 | 0.328 |
| WebGL2 Medium | rule, 2 | 391.3 | 2 | 0.639 | 0.337 |
| WebGL2 Medium | 1 | 213.3 | 1 | 0.993 | 0.309 |
| WebGPU Low, no field | | 27.5 | | | |
| WebGPU Low | none | 165.5 | 2.36 | 0.941 | 0.941 |
| WebGPU Low | rule, 2 | 132.4 | 1.85 | 1.000 | 0.921 |
| WebGPU Low | 1 | 86.9 | 0.95 | 1.000 | 0.718 |
| WebGPU Medium | none | 1,451.7 | 7.58 | 0.172 | 0.172 |
| WebGPU Medium | rule, 3 | 737.8 | 3 | 0.339 | 0.134 |
| WebGPU Medium | 1 | 152.0 | 1 | 0.937 | 0.217 |

With no cap, each frame ran every cycle that the clock's quarter-second step allowed. The frames grew until the clock held them: a Medium frame on WebGPU took 1.45 s and ran 7.6 cycles. The page's own time then ran at a sixth of the wall clock, because each frame's step stops at a quarter of a second.

The rule halved the Medium frames on both paths and doubled the page's own time. On WebGL2 it kept about the same air in each wall second, 0.34 of it against 0.33. On WebGPU the air fell from 0.17 to 0.13. At Low on WebGL2 it cut the frame from 388 to 298 ms, and the air from 0.64 to 0.44 of the wall clock.

One cycle a frame gave the fastest frames, but it would cut a healthy 30 Hz display at Ultra, which owes up to 4.

## Look

Medium's row looks better than Low's. Its 16 pressure runs keep the air from piling up better than 8, and it steps twice as often on WebGPU. The readers blend the field's two states, so a slower field still moves smoothly ([D-265](D-265-wind-field-first-stage.md)).

Medium's row breaks Low's budget of 0.5 ms a frame where it was measured. [D-283](D-283-fluid-wind-cost.md) models it at 0.77 ms on the Mac's WebGL2.

That record measured 2.77 ms for 22 runs on the iPhone's busiest thread. At that rate, Medium's 540 runs a second would cost about 1.1 ms there. Low's 150 cost about 0.3 ms.

Low's own row is the cheaper form of the same field, so it keeps the look within the budget (hard rule 40). The governor lightens it further.

The cap trades how the air moves against how fast the frames come. Without it, a device whose cycle takes longer than its step draws a few frames a second, and its air keeps the sketch's pace. With it, the frames keep coming, and the grid's air runs slower than the sketch's time in each frame that passes the cap. A page at a few frames a second looks worse than a wake that drifts slowly, so the cap looks better.

A device whose frames stay under a fifteenth of a second does not reach the cap, so its air looks as it did. A hitch drops a few cycles once. One frame of a quarter of a second at Medium on WebGPU owes 7 cycles and runs 3. One of a tenth of a second at Ultra owes 6 and runs 5.

## Decision

Low's step and pressure rows become 66 ms and 8 on both GPU paths, [D-283](D-283-fluid-wind-cost.md)'s smallest grid row. Low's grid row stays 0, so Low keeps no field of its own. The two rows step only a grid that a page names. That field runs 10 runs a cycle 15 times a second, 150 runs a second, against Medium's 540 on WebGPU and 270 on WebGL2.

The governor lightens that field as it does every row. The step doubles to 132 ms, then stops at 133, and the pressure scales to 6, 4 and 2. The two settings' ranges start at 1, since every row now steps.

A live frame runs at most `liveCycles(step)` cycles: the most that a frame of a fifteenth of a second can owe. The count includes the part of a step that the frame before left. That is 2 at 66 ms, 3 at 33 ms, 5 at 16 ms and 1 at the governor's 128 to 133 ms.

A fifteenth of a second is a quarter of a 60 Hz target. Below that rate the engine's preset check moves a device straight to Low. A device that holds the check's target draws far shorter frames, so only a hitch meets the cap there.

The check runs only when the engine chooses the preset. A page that names its own preset keeps it on a slow device. Its frames meet the cap whenever they pass a fifteenth of a second.

A frame that owes more runs the cap and drops the rest: the solved time moves to now, as D-265's stall rule did. A held frame runs up to ten seconds of air, as before. So does a replay's drawn frame, since a replay draws only its end. The engine's `held` flag, true in hold mode and in a replay, decides it.

On a device whose frames take longer than the cap covers, the grid's air advances by the cap times the step in each frame. It runs at that share of the sketch's pace.

The grid's pull toward the analytic air acts once a cycle. That air holds the base wind, the swirl, the gusts and the pushes at the frame's time. So the grid follows the pushes and the gusts more loosely, a push leaves a fainter wake, and the wakes travel and fade more slowly.

The steady field, and every reader past the box, keep the sketch's time. At the stand-in above, the rule's air covered 0.44 of the wall clock at Low on WebGL2 and 0.92 on WebGPU. At Medium it covered 0.34 and 0.13.

Each option rejected, and why:

- Low's rows at 0, with the add-on's own 1/60 s cycle of 22 runs for a page's grid. That is 1,320 runs a second, the most of any row, and the governor's steps of 0 leave it there.
- Medium's row for the device's path at Low. It looks better, and it breaks Low's budget, as the Look section says.
- Low's rows at 0, with a Low field and a scale that the add-on applies itself. The governor scales only the declared rows. The add-on would keep a second copy of the governor's rules, and the overlay would read 0 for a field that runs.
- No live cap, with only the engine's quarter-second step. That is the loop that the data shows.
- A fixed cap of 1, 2 or 3 cycles. A 30 Hz display at Ultra owes up to 4 cycles a frame, so each of them drops air on a healthy device.
- A fixed cap of 5 cycles. It bounds nothing at Low, where 5 cycles of 66 ms pass the clock's quarter-second step. A slow Medium frame could run 5 cycles where a fifteenth of a second owes 3.
- A longer step in a slow frame, in place of dropped cycles. The step is the governor's setting. A step that followed the frame's length would pass the governor's 133 ms, and the solve would differ with the frame rate.
- Crediting only the cycles that ran, so later frames owe the rest. A slow device would never pay that debt ([D-265](D-265-wind-field-first-stage.md)).

## Consequences

- `packages/wind/src/wind.ts` declares the new rows and ranges. `owedSteps` applies the live cap through `liveCycles`. The add-on's own 1/60 s step and 20 pressure runs are gone, so every field steps at a row that the governor reads.
- `cadence.test.ts` holds Low's rows, Low as the cheapest field on each path, the governor's steps at Low and a page's grid at Low on both paths.
- `wind.test.ts` holds the live cap, a held frame's ten seconds and a replay's drawn frame. It holds frames up to a fifteenth of a second that never meet the cap, and a slow device whose frames stay bounded. With the cap switched off, the live cap's test and the slow device's test fail.
- The stress test, `tests/image/wind-stress.spec.ts`, judges whether a preset has a field by its grid. Low's pressure row is no longer 0.
- `docs/api/wind.md`, the package's README and the develop skill's API row give Low's rows, the cap and what a slow device's air does. D-283's addendum table and D-265's stall ruling point here.
- On SwiftShader the allocation check's wind switch keeps its 16-texel grid ([Benchmarks](../benchmarks.md#allocation-and-profiling)). On the Mac's SwiftShader its WebGL2 frames ran one cycle of 10 runs at most. Before, they ran up to 12 cycles of 22 runs.
- `CI=1 bun run bench:allocation --wind --gpu <path> --seconds 7`, CI's wind check, passes on the Mac's SwiftShader on both paths. The sketch worker read 1,160.4 bytes a frame on WebGL2 and 1,173.0 on WebGPU. The place closest to its budget was the loader's `run`, at 471.8 and 465.7 of 560 bytes a call. No budget needs to move.
- The pictures hold. Among the pictures drawn at Low, the Island and the still-air grass pictures name their own grid; the software GPU draws every showcase at Low. With `CI=1` on this Mac, they drew byte for byte the same with main's add-on and with this one. That covers `demo-island` on three tiers, the Island script's three states and the grass pictures.
- Every picture at another preset is a held frame, which the cap leaves alone, at rows that did not change.
