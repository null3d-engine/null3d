# D-125: The per-frame allocation check runs in CI on SwiftShader

Status: decided by the owner, and built. The settings come from trial runs on CI's machines (below). Task: CI.

Summary: CI's `allocation` job runs `bun run bench:allocation` on S1, once on WebGPU and once on WebGL2. It runs in every full CI run: each pull request that is not documentation-only, each push to main and each run started by hand. On SwiftShader it draws 1,000 boxes and counts the frames that S1 steps. It keeps its own budgets for three places that the browser fills between frames. The browser optimizes after fewer calls there, so 1,200 frames of warm-up do the work of 3,600. A job takes about 4 minutes, against 17 to 18 with the full warm-up.

## Question

Without a CI job, the check runs only by hand and in a Mac's gate. A change can then make it fail on main without anyone seeing it. Pull request #457 did so when it moved each GPU path's drawing step to a file of its own. Should CI run the check, and how, when CI has no real GPU?

## Rule

The job must catch a place of the engine's frame code that starts to allocate each frame, on each GPU path. It must pass when the engine's frame code allocates nothing, so a red job means a real fault. It must take no longer than the browser test shards, 8 to 12 minutes, so it does not hold back CI.

## Data

| Run | Setting | WebGPU | WebGL2 |
| --- | --- | --- | --- |
| Mac, SwiftShader | S1 with 100,000 boxes | 0.2 drawn frames a second, 2.7 page frames | not run |
| Mac, SwiftShader | S1 with 1,000 boxes | 6.0 drawn frames a second, 20.6 page frames | not run |
| CI 37947471151 | 1,200 frames, the page's timed run | hung: the page stopped the engine before the warm-up ended | the same |
| CI 37950911631 | 3,600 frames, Mac budgets | 1,000 boxes passed; 100 boxes failed on the completion tracker's clock reading, 19.4 of 4 bytes | failed on the browser's own objects: `(IDLE)` 195 to 220 of 48 bytes, `(JS)` 86 to 121 of 24 |
| CI 37953912207 | 1,200 frames, 1,000 boxes | failed on unoptimized code: the canvas view's helper, 11 to 39 of 4 bytes | failed on unoptimized code: the sketch's phase timer, 45 to 62 of 4 bytes |
| CI 37956553296 | 3,600 frames, 1,000 boxes, CI budgets | 2 of 2 passed, warm-up 897 and 1,055 s | 1 of 2 passed, warm-up 998 s. The other warmed up in 519 s, then hung in its samples until the job's 50 minutes ran out |
| CI 37979009491 | The same, with a one-minute limit on each call to the browser | 2 of 4 passed, in 11 and 18 minutes. 2 failed after their samples: a mouse or key press never returned | 4 of 4 passed, in 17 to 18 minutes |
| CI 38010789676 | The browser's compilers take a function after 100 and 500 calls, not 400 and 3,000. 600 and 900 frames, 2 jobs each | 600: 0 of 2 passed, in 4.3 minutes. 900: 0 of 2 passed, in 5.3 to 5.5 minutes, only on the canvas view's helper, `targetView`, 6.7 and 23.5 of 4 bytes | 600: 0 of 2 passed, in 2.5 minutes. 900: 2 of 2 passed, in 5.4 to 5.6 minutes |
| CI 38013393828, #467 | 1,200 frames with the lower counts | Passed in 4.2 minutes: warm-up 187 s, sketch worker 276 bytes per frame, render worker 512 | Passed in 3.9 minutes: warm-up 181 s, sketch worker 289 bytes per frame, render worker 328 |

How the data was produced: `.github/workflows/alloc-experiment.yml` on a branch that was not merged, on GitHub's Linux machines with 4 processors. Each job ran the check alone.

SwiftShader draws far fewer frames than the browser asks for. The page's own frame count was 3 to 10 times the engine's, so the check counts the frames that S1's sketch steps on SwiftShader. In the passing runs, every place of the engine's frame code stayed within a Mac's budget. Only the browser's objects between tasks and the completion tracker's clock reading went over. The browser calls the render worker at the display's rate, several times per drawn frame.

The browser's optimizing compiler takes a function after 3,000 calls by default, and frame code gets one call per frame. So the full warm-up needs 3,600 frames. With lower counts, 600 frames left a callback of the sketch worker unoptimized, at 14.3 of 4 bytes. At 900 frames the only place over budget was `targetView`. It makes the view of the canvas's texture, a browser object that each frame needs, and a Mac's budget of `colorView` covers it. With the lower counts the browser does not inline it into `colorView`, so it counts the view under its own name.

## Decision

- The job runs on SwiftShader with 1,000 boxes. Each frame runs the same engine code whatever the count.
- On SwiftShader the browser's compilers take a function after 100 and 500 calls, and the warm-up is 1,200 frames. That is a third more than the 900 that passed, against the 600 that failed. With the full counts, 1,200 frames were too few.
- `targetView` gets the budget of `colorView`, 48 bytes, on every machine, since the same view counts in one or the other.
- Three budgets change on SwiftShader only: the render worker's `(IDLE)` to 512 bytes, its `(JS)` to 256, and the completion tracker's `giveUpStalled` to 256. All other budgets are a Mac's.
- A place over its budget in both samples takes a third sample and is judged by the least of the three; budgets stay the same. When the browser installs optimized code during a sample, a burst of its compiler's objects counts in the sketch worker's unnamed root place. In a logged CI-mode run, the one sample in which 4 optimized functions were installed held 35 KB there, and the 3 samples in which none were installed held nothing. On a slow machine such bursts landed in both samples and failed the wind check of #745, at 13.2 and 84.4 bytes per frame against 4.
- The check reads its counts outside the samples: each reading runs a script in a worker, whose objects would count in the unnamed root place.
- The page runs as a demo, which runs until the page closes, so no timer of the page stops the engine.
- Each call to the browser after the warm-up has a time limit of one minute, and names its step when it runs out. A stalled run fails fast and says where.
- A mouse or key press that never returns gives a warning, not a failure. It stopped 3 of 12 trial jobs after their samples, while S1 went on stepping. The summary line counts the input steps in the samples.
- The plain job also runs `--setters --middle-tier`. `--setters` calls each setter that a sketch may call in every frame, with fractions and colors, and changes the background color in every frame. CI's lower compile counts take the setter step to the browser's top tier, where main's step, before its fix, passed with 26.3 and 29.1 bytes per frame. `--middle-tier` raises the top tier's call count to 4,000, above the run's frames, so code that runs once a frame stays on the middle tier, as a Mac's run keeps it. There, main's step read 69.4 bytes per frame on WebGPU and 66.5 on WebGL2, and its uniform check 22.5 and 15.4, all over budget, and the fixed code passes. Holding the whole run off the top tier instead flags the frame loop's phase timer, about 80 bytes per frame from its clock readings. In `--middle-tier` the transform update, which runs once a frame, read 9.5 bytes per frame against 4 in CI: the middle tier copied the phase timer into it, with its clock reading. So the frame reads the clock for its phases only while a reader collects them, and in hold mode. Main's last full run ended 19 minutes after the allocation jobs, so the step adds no time to a run.
- By the owner's ruling, the WebGPU clear color has a budget with `--setters` of 36 bytes per frame: three number objects of 12 bytes, for frames where the background color changes. WebGPU takes the clear color as a dictionary of numbers, so a fraction that changes must exist as a number object. Parts that start as `null` make it when the engine stores them, and parts that start as numbers make it when the browser reads them. A color given as an array of four numbers costs more, because the browser reads the array as a sequence: the WebGPU replay read 495.6 bytes per frame, against 331.9 and 22.2 for the color's parts with the dictionary. In CI's mode the place read 6.9 bytes per frame on main and 21.2 on the setter fix, and the check judges the sample where a place allocated least. A run whose background stays the same, `--hemisphere` among them, keeps the budget of 4: the clear color's budget sits in a table that only `--setters` reads.
- The job runs in every full CI run: each pull request that is not documentation-only, each push to main and each run started by hand ([D-379](D-379-one-pull-request-per-piece-of-work.md), [D-413](D-413-docs-only-pull-request-run.md)). A documentation-only pull request skips it.

## The job system's clock

The sketch thread times the parallel loops that it hands out, to decide when to ask for job workers ([D-126](D-126-lazy-job-workers.md)). Each timed loop reads the browser's clock twice through the wasm glue's clock wrapper (`__wbg_now`), which makes a number object below the top tier. In CI's `--middle-tier` step on WebGPU the wrapper read 7.5 bytes per frame against 4, and 10.7 in its other sample.

By the owner's choice, the loops stay untimed until a frame hands out at least 8 items (`JOB_TIMED_ITEMS` in `packages/engine/src/sketch/runner.ts`). The core counts the items with no clock. From the next frame on, the sketch thread times every frame, and each window judges 30 timed frames, as the old rule did, which timed every frame. S1 with the check's 1,000 boxes hands out 2 items a frame, so it reads no clock: with the change, CI's middle-tier step showed no allocation at the wrapper on either path. On a Mac with an Apple GPU, S1 with 100,000 boxes hands out 98 items a frame and still times its loops, where the top tier makes no object: 0.5 bytes per frame.

### The cut-off keeps the decisions

On a Mac with an Apple GPU, with every frame timed, each benchmark scene and each showcase app recorded its windows of 30 frames: the items that each frame handed out, the time that each frame spent in its loops, and whether the window asked for job workers.

| Scene | Windows | Items a frame | Loop time a frame (µs) | Windows that asked |
| --- | --- | --- | --- | --- |
| S1, 1,000 boxes, CI's mode, WebGPU | 9 | 2 (most 2) | 7 to 25 | 0 |
| S1, 1,000 boxes, CI's mode, WebGL2 | 11 | 2 (most 2) | 7 to 22 | 0 |
| S1-cells, WebGPU | 9 | 0 to 7 (most 98) | 0 to 71 | 0 |
| S1, 100,000 boxes, WebGPU | 12 | 98 | 131 to 943 | 3 |
| S1, 100,000 boxes, WebGL2 | 4 | 150 | 254 to 1,102 | 4 |
| S1 with `--wind`, WebGPU | 6 | 98 | 134 to 264 | 3 |
| S3, WebGPU | 9 | 260 to 261 (most 280) | 3 to 31 | 0 |
| S4, WebGPU | 9 | 5,219 | 10 to 21 | 0 |
| S5, WebGPU | 3 | 6,004 | 232 to 404 | 3 |
| S5, WebGL2 | 9 | 6,004 | 129 to 241 | 3 |
| S6, WebGPU | 10 | 18,148 to 19,089 (most 19,135) | 29 to 626 | 1 |
| Creek, WebGPU | 12 | 0 to 6,572 | 0 to 5,391 | 1 |
| Creek, WebGL2 | 12 | 0 to 5,036 | 0 to 2,086 | 1 |
| Island, WebGPU | 21 | 29,244 to 160,870 | 352 to 2,741 | 21 |
| Island, WebGL2 | 14 | 1,761 to 16,268 | 1,107 to 3,333 | 14 |
| Skyway, WebGPU | 12 | 0 to 1,924 | 0 to 395 | 1 |
| Skyway, WebGL2 | 12 | 0 to 1,925 | 0 to 348 | 1 |

How the data was produced: builds that counted each frame's handed-out items in the core and logged each window, at the head of #747 before the change; one run of each benchmark scene with `bench:allocation`, and of each showcase app from the examples build, on an 18-core Mac with an Apple GPU in Chrome for Testing; and the two CI-mode runs with `CI=1 --setters --middle-tier`. Other benchmark runs shared the processor during the nine full-size scene runs, which makes their loop times higher, the first windows most of all. A showcase app's windows go on after every job worker has been asked for, so each app gave at least 12.

- No window of a showcase app that asked for job workers handed out fewer than 1,761 items a frame, on island with WebGL2. Each other app asked first in a window at load, with 1,924 items a frame or more. The slowest frame of the showcase that handed out fewer than 8 items took 19 µs, with 7 items, on island with WebGL2.
- On a Mac with an Apple GPU, any cut-off from 3 to 98 keeps every recorded decision: 3 is the smallest that leaves the check's frames, with 2 items each, untimed.
- The engine takes 8. The time of an item varies by more than 300 times between scenes: about 0.03 µs in S5 and S6, and 2.5 to 10 µs in S1, 2.5 in its steady windows. A phone 3 to 4 times slower spends 7.5 to 10 µs on one of S1's items, so it reaches the 200 µs a frame that asks for job workers at 20 to 27 items, which a cut-off near 98 would hide. A frame below 8 hands out at most 7 such items, at most 70 µs on that phone: under the threshold by about 3 times. The cut-off also sits 4 times above the check's 2 items, whose frames took 7 to 25 µs in CI's mode.

### Frames that alternate

A scene whose heavy loops run every other frame must be judged on its heavy frames too. So once a frame reaches the cut-off, every later frame is timed, and the window starts on the next frame: it always holds 30 consecutive timed frames. A rule that counted untimed light frames as no work and left out the untimed heavy frame would read 16 light frames for every 14 heavy ones when a light frame comes first: with 420 µs heavy frames, 196 µs a frame, against the 210 that timing every frame reads, so it would not ask for job workers.

### Loops with few heavy items

A loop that hands out one item for each run of rows, each mesh or each band can take long with few items. On a Mac with an Apple GPU, loops of this kind were timed on each call, at each place that calls them, on the benchmark scenes and the showcase:

| Loop | Calls with fewer than 8 items | Slowest call with fewer than 8 items |
| --- | --- | --- |
| The bucket cull, one item for each run of up to 4,096 rows (`culling.rs`) | 6,206 of 8,191 | 3,069 µs with 5 items, S6 with WebGL2 |
| The mesh trees' build, one item for each mesh (`bvh/query.rs`) | 16 of 35 | 5,635 µs with 2 items, at load |
| The batches' row update, one item for each 1,024 rows (`instances.rs`) | 14 of 1,060 | 100 µs with 7 items, island with WebGPU |

A frame of the bucket cull with 2 to 7 runs can take 3 ms on a Mac with an Apple GPU, far over the threshold, and yet hand out fewer than 8 items. A cut-off in items cannot tell these frames from the check's frames. The other one-item loops did not run below 8 items, or no frame ran them in the recorded scenes: the light grid's slices, the depth sort's runs and chunks, the occlusion bands, and the tasks of the scene's spatial tree.

### Tests

- `asks for the job workers that timing every frame asked for, in the windows recorded on the benchmark scenes` replays the recorded windows through the frame loop. It checks that the loop asks for the same job workers, and that the runs whose frames stay under the cut-off never time a loop. With the cut-off at 99 it fails on S1.
- `asks for job workers in the same window as timing every frame did, when heavy frames alternate with empty ones` replays heavy frames of 420 and 400 µs, 400 being the threshold's edge, every other frame, heavy first and empty first. In each case both rules ask in their first window. A rule that timed only the frames after a frame with enough items fails it.
- `times no parallel loops, and so reads no clock, while each frame hands out too few items` checks that frames under the cut-off never start the timing. The core's test checks that its untimed loops read no clock.

## Consequences

- `.github/workflows/ci.yml` has the `allocation` job, and `ci-passed` lets it skip on a documentation-only pull request.
- `bench/allocation.ts` holds `SWIFTSHADER_COUNT`, `SWIFTSHADER_JS_FLAGS`, `SWIFTSHADER_WARMUP_FRAMES` and `SWIFTSHADER_BUDGETS`. The job's time limit is 15 minutes. The benchmark page's `frames` switch publishes the count of frames that S1 steps.
- [Benchmarks](../benchmarks.md#allocation-and-profiling) and [Branches and parallel work](../pull-requests.md#cis-jobs) describe the job.
