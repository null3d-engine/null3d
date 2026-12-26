# D-416: The governor's thresholds, and a sketch's own budgets

Status: proposed by M1-G5, kept by M1-G6 from the S4 traces of the three devices, and changed by M1-K5. The stress test passes, and the Safari runs that have run pass. A sketch's own budgets are decided by the owner, as M2-P3 proposed. Pending: the owner's answer on a CPU-bound scene and on low-latency mode; the iPad's governor plan with `?render=main`; the A/B run of its display checks; and the walk with a budget on a phone or tablet. Task: M1-G5, M1-K5, M2-R3, M2-P3.

Summary: The governor steps the render scale first, then the far cascades, the shadow filter and bloom, and steps up only after 5 s with room. Each step down needs a second over the budget, and each setting keeps its own wait. A sketch's own systems share one scale in steps of 0.25, and a budget's step comes before the render scale's. On a slow GPU, play starts at the render scale that the calibration's GPU time asks for, or at the one that an earlier visit settled at where that is higher.

## Question

How does the governor decide a step down and a step up, and how do a sketch's own systems scale with it?

## Rule

A step down needs a second over the budget, and a step up needs 5 s with room. The render scale steps first, then the shadow and effect settings. A sketch's budgets take turns with the render scale, and a budget's step comes first.

## Proposed values

The governor keeps the thresholds of dynamic resolution (M1-G4) for every step. Each scales from the measured refresh rate, with a target of at most 60 frames per second:

| Rule | Value |
| --- | --- |
| Over budget | Over the last second, the longer of the mean presented and completed intervals averages over the budget divided by 95%: a rate under 57 at a target of 60. Every window of that second is also over 102%, so a single stall does not count. Or every window of the second has a GPU delay of 200% or more |
| Step down | After 1 s over budget |
| Room to spare | Intervals within 102% of the budget on average since the room started, with a GPU delay within 125% in each window |
| Step up | After 5 s with room. Each setting keeps its own wait. A step up is on trial for 30 s: a step down from its setting in that time doubles the wait before the next step up into it, up to 80 s. A step down after the trial sets that setting's wait back to 5 s |
| Settle after a step | 1 s |
| First render scale | The whole scale, or lower where the calibration timed the GPU over the target's frame ([below](#the-first-render-scale-of-play)) |
| Grace | 2 s after the first frame, after a pause, and while textures wait to upload |
| Order | Render scale in steps of 0.05, then the far cascades' interval doubled up to 8, then the shadow filter from 5 to 3, then bloom's samples halved down to a quarter while bloom is on (M2-F1). Up in the reverse order. A sketch's budgets step by 0.25 in turn with the render scale, a budget's step first (M2-P3, below) |

Why this order: the render scale lightens the GPU's work on every pixel, whatever the scene holds. A step of the scale also makes no GPU object. Scene passes draw into the top-left corner of targets that keep the canvas's size. So a new scale needs no texture, view, bind group or pipeline. The shadow steps help only a scene whose shadows cost much, so they come after the scale has reached `minRenderScale`. Bloom's steps come last (M2-F1, [D-21](D-21-effect-chain.md)). A lower render scale already shrinks bloom's targets with the scene's. Bloom's samples change only a uniform, so a step makes no GPU object. Fewer samples read the same kernels more coarsely. The glow keeps its size, but faint steps show in it, so these steps come last.

A step up only after about five seconds under 80% of the budget, as M1-G4 proposed, never comes. A presented interval never falls below the refresh period, so a frame interval under 80% of the budget never happens at the display's rate. The GPU delay is no better. A WebGL2 fence's time rounds up to the next frame callback, and Firefox reports WebGPU completions a display frame late. So "room" means frames at the target rate with a GPU delay within 125% of the budget. The failed-step-up rule then keeps the settings below the point where frames fall behind.

## Data

The stress test (`tests/pages/governor.html`) on a Mac in Chrome, both GPU paths, 60 Hz:

- The walk took every step down, one every 1.9 to 2 s, and every step back up, one every 6 s. No frame stuck: the 99th percentile of presented intervals was 50 ms under the load and 16.7 ms after it. No pipeline built and no draw was skipped. Each capture's largest block difference from the first frame was about 2 to 6 levels. A frame drawn without its shadows differs by about 113.
- The hold grew the plane's loop until the lower rate fell under 45 fps, at about 33,000 to 66,000 steps per pixel. The governor then held 55 to 60 fps in the last 15 seconds, at render scales of 0.5 to 0.8. At the heavier load it reached 0.5, tried 0.55 once, fell behind and stepped back within 2 s.
- A Mac's software GPU draws the scene at about 40 fps on WebGL2 without a load, and passes the walk with `?fps=30`. CI's takes 300 to 400 ms for some frames, so CI skips both stages.

The S24+ passed both stages on WebGL2.

On the iPad (Safari 26.6), the governor's inputs need the fixes below; its rules do not. Without them, the iPad failed all 4 pages:

- The hold: the page held 44 to 46 fps against the 60 fps target for the last 15 seconds on both paths. The render scale never dropped. Safari runs a drawing worker's frame callbacks from a timer, which slows while the worker waits for the GPU. The refresh meter read the slow callbacks as a slow display, and the budget grew with the frames. In Playwright's WebKit on a Mac, the meter read 29 to 48 Hz under the load. The page's own callbacks kept the display's 72 Hz.
- The walk: each step went down in order. Only 1 of the 4 steps came back up on WebGPU, and none on WebGL2. At 60 fps, Safari's timer skips a callback about every 16th frame, so some intervals are 31 ms. In WebKit, `?fps=60` holds the frames as a 60 Hz display does. There, quarter-second windows measured 97% to 105% of the budget. A window over 102% started the 5 seconds of room again every second or two.

The fixes (#222): the metrics hold the page's display rate once a worker's callbacks have matched no display's rate. Room is the mean since the room started. Options rejected:

- A looser room line for each window. At 105% it would count 57 fps as room.
- The highest rate measured since the start. It would miss a real drop of the display's rate, such as a low power mode at 30 Hz.

In WebKit with the fixes, the walk took every step down and back up on both paths, one step up every 6 s. The hold lowered the scale to 0.5 on WebGPU and 0.7 on WebGL2. Chrome on a Mac still passed all 4 pages.

With the fixes, the iPad passed all 4 pages (`bun tests/real-browsers.ts --plan governor --lan ipad-safari`). The refresh rate held 60 Hz in every measurement:

| Stage | Path | Result |
| --- | --- | --- |
| Walk | WebGPU | All 9 steps, down and back up |
| Walk | WebGL2 | All 9 steps, down and back up |
| Hold | WebGPU | Lowest scale 0.85; the last 15 seconds at 57 to 60 fps |
| Hold | WebGL2 | Lowest scale 0.65; the last 15 seconds at 59 to 61 fps |

## Drawing on the page's thread (M2-R3)

#222's fix needs a thread that does not draw. With `?render=main`, the page draws on its own thread, and its callbacks are the only display clock. Safari 26.6.2 on a Mac, 72 Hz display, without the fix below (`--plan governor --switches render=main Safari`):

- The hold on WebGL2 failed. The meter read 34 to 35 Hz, so the budget grew to 29 ms, and the render scale never dropped. The last 15 seconds held 33 to 35 fps.
- The hold on WebGPU passed. Safari's page callbacks kept 72 Hz on that path.
- A probe logged each callback's interval. Idle, before the load, they came 13 to 15 ms apart. Under the load, they came 26 to 36 ms apart, spread evenly, at no refresh. No frame was unfinished on the GPU at any callback. So the callbacks wait for the GPU, and their timing tells nothing of the display.
- After one callback that drew nothing, the next came part of a refresh later, and 8 such intervals read 120 Hz. After a second callback that drew nothing, all the intervals but one measured 13 to 15 ms.

The fix measures the display from the interval after two callbacks in a row that drew nothing. While all the callbacks come slower than 90% of the display rate, the thread makes such a pair after a stretch of frames. The stretch starts at 30 and doubles while the display keeps its rate. Callbacks never come faster than the display, so a faster measurement of all the callbacks raises the display rate at once. The metrics hold the display rate. The thresholds:

- Two quiet callbacks: one measured part of a refresh, as above.
- A first stretch of 30 frames: a check costs about two refreshes of one frame. Under the hold's load that is under 2% of the frame rate, and none once the governor brings the frames back to the display rate.
- The stretch doubles with each measurement that finds the display's rate unchanged, up to 240 frames. A page can stay slower than the display for good. S4 on the warm iPad at Medium runs at about 45 fps once the governor has run out of steps. Pairs after every 30 frames would cost it up to two refreshes in every 32 callbacks for as long as it runs. After every 240 frames, the pairs cost under 1%.
- 125% of the display's period: a quiet interval this long or longer suggests a slower display, and the stretch starts at 30 again. So a window moved to a slower screen shows in about as many checks as a first measurement. The stretch also starts at 30 again after a measurement of a changed rate.
- 8 intervals per measurement: under load, one comes per check, so the 32 of the callbacks' meter would take half a minute.
- At least 60 Hz to compare with, until the quiet intervals have measured the display. Callbacks slowed from the first frame would otherwise pass for the display.
- 90%: callbacks at the display's rate measure within a few percent of it.

Rejected:

- The highest rate measured since the start, as for #222: it misses a real drop, such as a low power mode at 30 Hz.
- The rate measured before the first frame alone. A scene too heavy from its first frame would never be measured right, nor a display that changes later.
- Longer pauses to measure: each would show as a stall.
- A fixed stretch of 30 frames: it costs a page that stays slow for good the most, and the display rarely changes.

With the fix, the governor plan with `?render=main` passed 4 of 4 in Safari on a Mac, in three runs. The refresh rate held 72 Hz in every measurement. The last run (`20261005-093503-governor`):

| Stage | Path | Result |
| --- | --- | --- |
| Walk | WebGPU | All 9 steps, down and back up |
| Walk | WebGL2 | All 9 steps, down and back up |
| Hold | WebGPU | Lowest scale 0.75; the last 15 seconds at 58 to 60 fps |
| Hold | WebGL2 | Lowest scale 0.75; the last 15 seconds at 57 to 65 fps |

Other runs of the same code:

- Chrome with `?render=main` passed 4 of 4, at 120 Hz in every measurement.
- Safari in the default mode, where a worker draws, passed 4 of 4.
- Safari in single-threaded mode (`?threads=off`) passed 4 of 4, and every measurement read 72 Hz (`20261005-093142-governor`). There the start leaves no quiet pair, and the load slows the callbacks before the first check. Without the rise to the callbacks' faster rate, the walk's first 6 to 8 seconds of load read 28 Hz.

The iPad run of the same plan decides the task (`bun tests/real-browsers.ts --plan governor --switches render=main --lan ipad-safari`).

No Mac run covers the doubling stretch. The unit tests copy Safari's callback timing. The stretch reaches 240 frames while the display keeps its rate. A display that turns from 72 to 30 Hz is measured within 800 callbacks. At the longest stretch, 8 checks would take some 1,900. `?display-check=off` stops the checks, so a run can measure their cost. The A/B run on the iPad has not run ([Device runs](../devices.md#the-governor-plan)). It plays S4 at Medium with the governor off and `?render=main`, with the checks on and off in turn.

## How three.js handles it

three.js draws at the pixel ratio that the app sets with `renderer.setPixelRatio`, and never changes it by itself. A change of pixel ratio resizes the canvas's drawing buffer, and the app resizes its own render targets to match. three.js lowers no shadow setting by itself either.

Dynamic resolution is left to the app. In React Three Fiber, drei's `PerformanceMonitor` watches the frame rate and calls the app back when it falls or rises. The app then sets the pixel ratio. drei's `AdaptiveDpr` lowers the pixel ratio while React Three Fiber's performance state is low. That state falls when something calls its `regress()`, for example camera controls that move.

null3D builds the loop in, so an app gets it with no code of its own. The governor lowers the render scale first, then the shadow settings, and raises them again only after seconds with room to spare. A failed step up doubles its next wait, so the settings do not swing. Each step changes no GPU object, and the governor allocates nothing. A sketch reads the steps in `quality.governor`, and the live setting `governor` turns the loop off.

## Open for the owner

- The shadow steps help only a scene whose shadows cost much. The render scale helps only a GPU-bound scene. A CPU-bound scene walks down every step for nothing. The governor could undo a step that did not shorten the frames.
- A slow sketch on the thread that draws slows the frame callbacks, as in low latency and single-threaded modes. The refresh meter reads them as a slower display. The budget then grows, and the governor misses the overload. M2-R3's measurement covers single-threaded mode, where the page's thread draws. Low latency mode, where a worker draws, is open.

## The warm iPad's gate at Low (M1-K5)

Built by M1-K5: the iPad's rerun at Low held 60 fps in 300 of 300 seconds (below).

The gate's S4 run at Low failed on the warm iPad at the gate commit `3b79b9da`. Safari 26.6.2 on WebGPU, 5 minutes of warm-up, then 5 measured minutes (run `20261003-145142-bench`):

| Figure | Value |
| --- | --- |
| Seconds that held 95% of 60 fps | 49 of 300 (16%) |
| Frame rate | 55.7 fps on average, both presented and completed. The median interval was 18.0 ms, 108% of the budget |
| Render scale | 0.85 for 279 seconds, at 54 to 57 fps. 0.8 for 20 seconds, at 57 to 60 fps, all of them held |
| Steps | One step down to 0.8 at second 59, and one step back up to 0.85 at second 80 |
| GPU time | 14.09 ms per frame at 0.85 (median, timestamp queries), against 12.65 ms at the full scale in the passing run `20261003-073734-bench`, which started cool |
| GPU delay | 17.8 ms from submit to done (median), 107% of the budget |

The run failed on a gap between two lines:

- The benchmark report counts a second as held at 95% of the target or more: 57 fps at 60.
- The governor at that commit counted a window as over budget at 110% of the budget or more: 54.5 fps or slower. Room needed 102% or less: 58.8 fps or faster.
- From 54.5 to 57 fps, the gate counted a miss, and the governor saw neither an overload nor room. It held still. At 0.85 the iPad ran at 55 to 56 fps, inside that gap.
- The governor does not judge GPU time against the budget. It judges the slower of the presented and completed rates, and the GPU delay. The delay was 107% of the budget, under both the 125% of room and the 200% of a queue.
- The one step down came from a run of 54 fps windows, which crossed 110% by chance. At 0.8 the frames averaged 58.5 fps, 102.6% of the budget. The 5 seconds of room came only after 20 seconds, when the frames held 59 to 60 for a while. At 0.85 the frames fell to 55 fps again, which was not over the 110% line. So the step up never counted as failed, and no step down followed.

The WebGL2 run `20261003-140903-bench` passed, with 293 of 300 seconds held. Its render scale moved between 0.6 and 0.65 nine times. Each step up to 0.65 held the target at first, then fell to 55 to 57 fps 15, 15, 10 and 2 seconds later. With a trial of 3 s, only the last of these counted as a failed step up and doubled the wait. The governor tried 0.65 again after 13 to 45 seconds each time.

The fix (M1-K5):

- One line for the governor and the reports: `HELD_PERCENT`, 95, in `packages/engine/src/shared/stats.ts`. The report's summary reads it, and so does the governor. The governor steps down when the last second's mean frame rate falls under it. So it cannot rest where the report counts a miss.
- Each window of that second must also be over the room line, 102%. A quarter second of stalled frames among frames at the full rate takes the second's mean past the line. A lower setting does not help a stall, so it takes no step.
- A queue on the GPU still needs every window of the second at a delay of 200% or more.
- A step up is on trial for 30 seconds. A step down from its setting in that time counts as its failure, and doubles the wait before the next step up into that setting.
- Each setting keeps its own wait and its own trial. In a replay of the WebGL2 run, the governor tried 0.7 from 0.65, fell back, and then 0.65 itself fell behind. With one shared trial, the step back from 0.7 ended the trial of 0.65, and the wait started again from 5 seconds. A shared wait also slows every later step up, also into settings that never failed.

Options rejected:

- A lower line for each window, such as 105%, with every window of the second over it. Safari's worker timer makes windows at the full rate measure 97% to 105% ("Data" above). The line would sit at the edge of that noise. It also judges quarters, not the seconds the report counts. At 56 to 57 fps, one window under the line would start the second again, and the governor could rest at a missed rate.
- The mean of the last second alone. The governor's own test of a pause caught it: 0.7 s of frames at half the rate stepped the scale down. One stalled window does the same.
- GPU time against the budget. At 0.85 the GPU took 14.1 ms, under the 16.7 ms budget, while the frames came every 18 ms. The frame rate is what the gate measures. Many WebGL2 devices give no GPU time.
- A single remembered scale that failed. In the WebGL2 replay, tries of 0.7 and of 0.65 alternate, and one memory loses the other.
- A longer trial with one shared wait. It fixes the late failures, but not the case of the two alternating scales above.

The unit tests replay both runs. Each second of a replay comes at the rate that the run measured at the governor's scale, in the run's order. The rates of the scales that a run never measured are assumptions. Above them it is 50 fps, as the warm-up stepped down past them, and below them 60 fps. The replays give each frame a GPU delay of one frame, which always leaves room. In the WebGL2 run the median delay was 30.7 ms, over the 125% of room. So the device has room less often, and tries fewer steps up than its replay.

| Replay | Seconds held | Steps |
| --- | --- | --- |
| WebGPU, 300 s from 0.85 | 297 of 300 (99%), against 49 in the run | Down to 0.8 after 1 s. One try of 0.85 at second 21, which fell back after 2 s. Then 0.8 to the end: at 57 to 60 fps it never has the room for a step up |
| WebGL2, 600 s from 0.65 | 583 of 600 (97%), with 8 seconds lost to tries of 0.7, whose rate the run never measured | Each visit of 0.65 replays the run's next visit, then 56 fps. The stays at 0.6 before each try of 0.65 grew: 5, 10, 20, 41, then 81 s. The run's stays were 13, 45, 15 and 33 s |

The device rerun decides the gate: S4 at Low on the iPad, Safari, WebGPU, with 5 minutes of warm-up and 5 measured minutes.

```sh
bun tests/real-browsers.ts --plan bench --lan ipad-safari --scenes s4 --pages null3d-webgpu --runs 1 --seconds 300 --switches preset=low
```

On fdf14a28, with each setting's own wait, the rerun took 6 steps and held 60 fps in 300 of 300 seconds (run 20261006-040336-bench, [Releases](../releases.md)). M2-R6's audit counted the iPad's governor swings in the M1 gate's runs of S4 at Low: 34 steps on 03a1ad198 against 8 on 5309dba5. They were on WebGPU, not WebGL2, and all of them moved the render scale between 0.75 and 0.9. The rerun shows that the swings do not return, so the governor needs no change for them. The GPU time rose from 12.65 to 14.1 ms while the scale fell; a follow-up measures the render scale on tile-based GPUs ("Follow-ups" below).

React Three Fiber's drei has the same problem in `PerformanceMonitor`. It counts the swings between its bounds, and after `flipflops` swings it calls `onFallback` and stops. null3D's governor keeps trying, but each failed setting waits longer, up to 80 s, so a scene that gets lighter still gets its quality back.

## Budgets for a sketch's own systems (M2-P3)

Decided by the owner, as M2-P3 proposed. Not run yet: the walk with a budget on a phone or a tablet.

A game registers a budget for a system of its own with `quality.setBudget({ name, ms, min, onScale })`, and gets a scale from 0 to 1. The governor lowers it with its other live steps. The task's rule: a registered system scales down before the render scale reaches its floor, by a rule that the docs give.

### Rule

- All budgets share one scale. It moves in steps of 0.25: 1, 0.75, 0.5, 0.25 and 0. Each budget takes that scale, but never less than its `min`. The governor takes steps down to the lowest `min` of all budgets.
- Down: while the budgets and the render scale can both go lower, they take turns, and a budget's step comes first. So the order is budget, scale, budget, scale. Once the render scale is at its floor, the budgets take the steps they have left. Then the shadow and effect steps follow.
- Up: the reverse order. The shadow and effect steps come back first. Then the budgets' steps that came after the scale's floor come back. Then the render scale and the budgets take turns, and the budgets' first step comes back last.
- Each budget step is one of the governor's levels, with the same waits and trials as a render scale step. A step down needs a second over budget, and a step up 5 s with room. A failed step up doubles the wait.
- `ms` is the system's time per frame at full quality, as the game gives it. The engine does not measure the system. The budget's `ms` then gives the time that the system may take now: `ms` times the scale. A game that spreads work over frames, such as path searches, uses that time as its limit.
- `onScale` runs when the budget is set, and at the start of each frame after the scale moves. The `quality.onChange` handlers do not run for a budget step.

Take a sketch range of 1 to 0.5, which has 10 scale steps, and a budget with `min` 0. The budget reaches 0 after 8 steps, at a render scale of 0.8. With a range of one scale step, the budget still takes its first step before the scale's. With a fixed scale, as at Ultra, the budgets take all of their steps before the shadow steps.

### Why this rule

- A game registers a budget for work that it accepts to lower. The render scale makes every pixel softer, whatever the scene holds. So the game's own systems go down first.
- The governor cannot tell which work makes the frames slow. A CPU-bound frame does not get faster at a lower render scale, and a GPU-bound frame does not get faster with fewer AI updates. Taking turns tries both kinds of step early. When one step does not help, the next step is of the other kind. The open question above notes that a CPU-bound scene otherwise walks down every step for nothing.
- One shared scale keeps the steps few. The governor takes at most 4 budget steps, however many budgets the game registers.
- Steps of 0.25 keep the walk short. Each step down needs about 2 s (1 s over budget, 1 s to settle), and each step up at least 6 s. Four steps add about 8 s before the render scale reaches its floor. Steps of 0.1 would add 20 s.

### Options rejected

- Budgets after the render scale's floor, as the shadow steps are. The game's systems would scale down only after every pixel had become softer. This fails the task's rule.
- All budget steps before the render scale. A GPU-bound scene would take 4 steps that do not help, about 8 s, before the scale moves.
- Turns with the render scale first. With a range of one scale step, the scale reaches its floor before any budget step, which fails the rule. A budget's step first costs a GPU-bound scene one step, about 2 s.
- A scale and steps for each budget, in order of `ms`. Three budgets would take 12 steps, and the governor still could not tell which system is slow.
- The engine measures each system, with a call that wraps it, and lowers only the systems over their `ms`. Each wrapped call costs clock readings and a function call in every frame, and the frame rate already tells when to lower. A later task can add it if games need it.
- The `quality.onChange` handlers for budget steps. Those handlers apply per-preset tables. The budgets step more often than the shadow settings, and `onScale` reaches only the system that moved.

### Data

The unit tests in `quality/governor.test.ts` walk the ladder with budgets of 4, 3 and 2 steps. The render scale ranges are 1 to 0.8, one step, and one fixed scale. In each, the budgets take a step before the render scale reaches its floor. The steps up pass the same states in the reverse order. Without budgets, the ladder is the one above. In one test, the sketch's own system makes the frames slow until the budgets' second step. The governor rests at that step, with the render scale one step down.

The browser test's walk (`tests/pages/lib/governor.ts`) registers a budget with a floor of 0.5. Its load spins the sketch's thread at every scale, so no step helps. The walk expects 6 steps down and back up: budget, scale, budget, scale, the far cascades, the filter.

The walk passed on WebGPU and WebGL2 in Chrome on a Mac's GPU, with all 46 tests of `governor.spec.ts` and `quality.spec.ts`. No phone or tablet has run the walk with a budget.

## The first render scale of play

### Rule

At the end of a calibration, the engine reads the last round of the preset that it keeps. Where the preset missed the target and the GPU's work took longer than the target's frame, play starts at a lower render scale. The work is the GPU timer's figure. The timer has to time half the frames of the round, ten at most and three at least (`gpuSamplesFor`), since a slow round has few frames. Without that figure, the work is the shorter of the GPU's delay and the time between two completed frames, where that is at least twice the CPU's work. That stand-in has two costs. A frame that waits for the display's next refresh reads longer than its GPU work, so at 60 Hz play can start lower than the timer would ask for. And the CPU's work leaves out the browser's own GPU process, so a scene with many draws can pass as one that the GPU holds. In both cases the scale climbs back in play. About 40% of the GPU's time counts as fixed, and the rest follows the pixels. The scale is the one at which the sum fits the target's frame. Where the CPU's work takes longer than that frame, the sum only has to fit the CPU's time: a lower scale would blur the picture and gain no frame. The scale lands on a whole step of 0.05, and never under the range's floor.

Play then corrects a measurement that was wrong. When no step came for 10 s of judged frames (`SETTLED_AFTER_MS`), the scale has settled, and the store keeps it with the result. The next visit that runs the result starts at the higher of that scale and the one that the round gives, so a stored scale only repairs a measurement that was too low. A step up waits 5 s, so a scale that still climbs has not settled. Each visit stores only the first scale at which it settles: that one fits the view that a visit starts with, on a device that is not yet hot. The lowest tier's scale is never stored, and a new calibration drops the stored scale. A visit that ends while the scale still climbs stores nothing, so the next one climbs again.

A lower stored scale changes nothing. It comes from a hot device, or from a scene whose CPU work holds the frames, where fewer pixels gain nothing. Such a start would also stay low: frames that hold the target at 58.5 of 60 per second leave no room for a step up.

Each visit works out the first scale from the stored round again. A first scale stays whole in these cases:

- The preset held the target in its round, whatever the GPU's time says. A GPU can work on two frames at once.
- The timer gave no figure, and the GPU's delay is less than twice the CPU's work. The round then does not tell which of the two holds the frames.
- The CPU's work takes as long as the GPU's. Fewer pixels would not help.
- The device draws on the CPU, or the governor is off.
- The sketch fixes the render scale.

In play, the scale still moves by one step at a time.

### Data

Island at Low on a Pixel 9 in Chrome, with a target of 30 frames per second. The calibration's round at the whole scale read 66.8 ms of GPU time and 27.3 ms of CPU work. The loading card went away 86 s after the start. The governor then took 73 s to walk from the whole scale to 0.5, since it took a step back and waited. Before 0.5, play ran at 13.3 frames per second. In the first 50 s at 0.5 it ran at 19.4, with 36 ms of GPU time.

Half the scale draws a quarter of the pixels. With 67 ms at the whole scale and 36 ms at half, the fixed part is 0.38 of the whole.

A simulation of the real governor on that phone's times gives 18.5 s for the walk when no step is taken back. With views that change the GPU's time by 15%, the limit of 110% took steps back: half the walks took 31 s or more, and a tenth took 56 s or more. With a limit of 150% for steps of the render scale (rule 2 of [D-237](D-237-governor-slow-frames.md)), the median and the slowest tenth both took 18.5 s. The first scale leaves no walk at all.

A later Pixel 9 visit to Island gave a round without a timer figure: 9.7 completed frames per second in 1.2 s, a delay of 119.9 ms and 30.5 ms of CPU work. The rule then asked for 10 timed frames in every round and read a missing figure as work that fits. Play started at the whole scale, at 7 to 11 frames per second, and reached 0.33 after 42 s. On an iPad Pro, Medium's round at 2.9 frames per second had no figure for the same reason.

### Options rejected

- The GPU's delay on its own, where the timer gave no figure. It counts the wait behind the frame before too. The time between two completed frames bounds it, since the GPU works on frame after frame there.
- Larger steps in play. A scale that jumps is easy to see, and frames in play give no GPU time to work a size out from.
- Only the scale that the stored round gives, on every visit. A round that a busy phone slowed would then start each visit up to 50 s of steps below the scale that its play holds.
- The stored scale on its own, also where it is lower than the round's. One hot visit would then blur every later one, and a scene that the CPU holds back would start at the floor.
- The last scale at which a visit settles. A phone that grew hot, or a heavy last view, would start the next visit with a blur that it does not need.
- No step of the render scale while the GPU's time fits the target and the CPU's does not. Such a step only costs sharpness. The GPU's timer is off during play, so the rule needs it on for every phone, and it needs another way into the lowest tier, which waits for the scale's floor. On the Pixel 9 both times were over the target, so the rule would have skipped no step there.
