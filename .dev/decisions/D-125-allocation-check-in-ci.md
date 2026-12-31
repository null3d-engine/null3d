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
- A place over its budget in both samples takes a third sample, and the check judges it by the least of the three. The budgets stay the same.
- When the browser installs optimized code during a sample, a burst of its compiler's objects counts in the sketch worker's unnamed root place. In a logged CI-mode run, one sample installed 4 optimized functions and held 35 KB there. The 3 samples that installed none held nothing. On a slow machine such bursts can land in both samples: the wind check then reads 13.2 and 84.4 bytes per frame there, against 4.
- The check reads its counts outside the samples: each reading runs a script in a worker, whose objects would count in the unnamed root place.
- The page runs as a demo, which runs until the page closes, so no timer of the page stops the engine.
- Each call to the browser after the warm-up has a time limit of one minute, and names its step when it runs out. A stalled run fails fast and says where.
- A mouse or key press that never returns gives a warning, not a failure. It stopped 3 of 12 trial jobs after their samples, while S1 went on stepping. The summary line counts the input steps in the samples.
- The plain job also runs `--setters --middle-tier`. `--setters` calls each setter that a sketch may call in every frame, with fractions and colors. It also changes the background color in every frame.
  - CI's lower compile counts take the setter step to the browser's top tier. There, a setter step that makes a number object for each value passes, with 26.3 and 29.1 bytes per frame.
  - `--middle-tier` raises the top tier's call count to 4,000, above the run's frames. So code that runs once a frame stays on the middle tier, as in a Mac's run. There, such a setter step reads 69.4 bytes per frame on WebGPU and 66.5 on WebGL2, over budget. Its uniform check reads 22.5 and 15.4, also over budget.
  - The engine's setter step reads within its budgets.
  - Holding the whole run off the top tier instead flags the frame loop's phase timer, about 80 bytes per frame from its clock readings.
  - In `--middle-tier`, a phase timer that reads the clock in every frame puts 9.5 bytes per frame against 4 in the transform update. The middle tier copies the timer, with its clock reading, into that once-a-frame step. So the frame reads the clock for its phases only while a reader collects them, and in hold mode.
  - A full CI run ends about 19 minutes after the allocation jobs, so the step adds no time to a run.
- By the owner's ruling, the WebGPU clear color has a budget of 36 bytes per frame with `--setters`. That is three number objects of 12 bytes, for frames where the background color changes.
  - WebGPU takes the clear color as a dictionary of numbers, so a fraction that changes must exist as a number object. Parts that start as `null` make it when the engine stores them. Parts that start as numbers make it when the browser reads them.
  - A color given as an array of four numbers costs more, because the browser reads the array as a sequence. The WebGPU replay then reads 495.6 bytes per frame, against 331.9 and 22.2 for the color's parts with the dictionary.
  - In CI's mode the place reads 6.9 to 21.2 bytes per frame, and the check judges the sample where a place allocated least.
  - A run whose background stays the same, `--hemisphere` among them, keeps the budget of 4. The clear color's budget sits in a table that only `--setters` reads.
- The job runs in every full CI run: each pull request that is not documentation-only, each push to main and each run started by hand ([D-379](D-379-one-pull-request-per-piece-of-work.md), [D-413](D-413-docs-only-pull-request-run.md)). A documentation-only pull request skips it.

## The job system's clock

The sketch thread times the parallel loops that it hands out, to decide when to ask for job workers ([D-126](D-126-lazy-job-workers.md)). Each timed loop reads the browser's clock twice through the wasm glue's clock wrapper (`__wbg_now`). Below the top tier, the wrapper makes a number object.

In CI's `--middle-tier` step on WebGPU, a build that times every frame's loops reads 7.5 and 10.7 bytes per frame there. The budget is 4.

By the owner's choice, the loops stay untimed until a frame hands out 2,048 or more units of parallel work (`JOB_TIMED_WORK` in `packages/engine/src/sketch/job-growth.ts`). The core counts the work with no clock, through one loop call that takes it (`JobSystem::parallel_for_work` in `crates/null3d-core/src/jobs.rs`). A loop of fixed-size chunks of rows, objects or words gives its items. A loop whose items differ in size gives the work inside them:

| Loop | Unit of work |
| --- | --- |
| The bucket cull and its copy (`culling.rs`), the depth sort's runs (`depth_sort.rs`) | Rows |
| The depth sort's chunks (`depth_sort.rs`) | Keys |
| The batches' row update (`instances.rs`) | Rows |
| The meshes' boxes and their trees' build (`bvh/query.rs`) | Triangles |
| The spatial tree's tasks (`bvh/morton.rs`, `bvh/build.rs`) | Primitives |
| The occlusion bands (`occlusion.rs`) | Pixels |
| The light grid's slices (`light_grid.rs`) | The grid's own work figure, which also decides whether its loop runs in parallel |
| The scene's transform update (`scene.rs`) | 3 rows for each object |
| The skinned-animation update (`animation/system.rs`) | 6 rows for each joint |
| A batch of rays (`bvh/query.rs`) | 370 rows for each ray |
| The occlusion blockers (`occlusion.rs`) | 8 rows for each blocker triangle |

A scene object, a joint, a ray and a blocker triangle each cost more than a row. So these four loops count rows that take the same time. On one thread of a Mac with an Apple GPU, the core's benchmarks (`crates/null3d-core/tests/bench.rs`) give these costs, natively and as WebAssembly:

| Unit | Native | Rows, native | WebAssembly | Rows, WebAssembly | Weight |
| --- | --- | --- | --- | --- | --- |
| A row of the batch update, S1's 100,000 rows | 2.6 ns | 1 | 5.7 ns | 1 | 1 |
| An object of S2's transform update, 5,096 objects in 6 levels | 8.0 ns | 3.3 | 15 ns | 2.9 | 3 |
| A joint of a character of 48 joints that blends two clips | 14 ns | 5.7 | 22 ns | 3.9 | 6 |
| A blocker triangle of the occlusion city, between 64 and 256 buildings | 20 ns | 7.7 | 34 ns | 6.0 | 8 |
| A ray of a batch of 10,000, in a scene of 32,000 objects | 1.08 µs | 423 | 1.18 µs | 208 | 370 |

Each weight is within 15% of its native ratio, and at or above its WebAssembly ratio. So in the engine's WebAssembly, a weighted loop reaches the cut-off no later than a loop of rows that takes as long.

How the data was produced: the benchmarks ran on one thread, twice natively and twice as WebAssembly, one after the other. The object's row came from a second such run with the batch update, whose rows took 2.4 ns natively and 5.4 ns as WebAssembly. The WebAssembly build used the `wasm32-wasip1` target with SIMD (`+simd128`), as the engine's single-thread build does, and ran in Node 22, which has Chrome's script engine. Each figure is the mean of the two runs' medians.

From the next frame on, the sketch thread times every frame, and each window judges 30 timed frames. S1 with the check's 1,000 boxes hands out 1,088 rows a frame, in the batches' row update. So it reads no clock, and CI's middle-tier step finds no allocation at the wrapper on either path.

On a Mac with an Apple GPU, S1 with 100,000 boxes hands out 100,032 rows a frame and times its loops. There the top tier makes no object.

### The cut-off keeps the decisions

On a Mac with an Apple GPU, these runs recorded their windows of 30 frames with every frame timed. They are each benchmark scene, each showcase app, the skinned-character demos and the check's S1 in CI's mode. For each window the record has the most work that one frame handed out. It also has the mean time that a frame spent in its loops, and whether the window asked for job workers.

| Scene | Windows | Most work in one frame | Loop time a frame (µs) | Windows that asked |
| --- | --- | --- | --- | --- |
| S1, 1,000 boxes, CI's mode, WebGPU | 10 | 1,088 | 12 to 137 | 0 |
| S1, 1,000 boxes, CI's mode, WebGL2 | 15 | 1,088 | 12 to 20 | 0 |
| S1, 1,000 boxes, WebGPU | 10 | 0 | 0 | 0 |
| S1, 1,000 boxes, WebGL2 | 10 | 0 | 0 | 0 |
| S1, 100,000 boxes, WebGPU | 10 | 100,032 | 136 to 538 | 2 |
| S1, 100,000 boxes, WebGL2 | 10 | 298,645 to 299,132 | 188 to 762 | 6 |
| S1 with wind, WebGPU | 10 | 100,032 | 146 to 236 | 1 |
| S1-cells, WebGPU | 10 | 0 to 100,032 | 0 to 9 | 0 |
| S1-cells, WebGL2 | 10 | 0 to 100,032 | 0 to 8 | 0 |
| S3, WebGPU | 10 | 780 to 20,812 | 5 to 11 | 0 |
| S3, WebGL2 | 10 | 780 to 20,812 | 5 to 14 | 0 |
| S4, WebGPU | 10 | 15,657 | 16 to 30 | 0 |
| S4, WebGL2 | 10 | 15,657 | 18 to 34 | 0 |
| S5, WebGPU | 14 | 169,512 | 184 to 250 | 12 |
| S5, WebGL2 | 8 | 169,512 | 144 to 221 | 1 |
| S6, WebGPU | 10 | 57,267 | 48 to 83 | 0 |
| S6, WebGL2 | 10 | 113,737 to 114,537 | 115 to 147 | 0 |
| Creek, WebGPU | 12 | 0 to 383,530 | 0 to 2,275 | 1 |
| Creek, WebGL2 | 12 | 0 to 317,798 | 0 to 3,039 | 1 |
| Island, WebGPU | 28 | 159,089 to 680,998 | 332 to 3,022 | 28 |
| Island, WebGL2 | 15 | 96,932 to 812,147 | 422 to 2,022 | 15 |
| Skyway, WebGPU | 13 | 0 to 49,811 | 0 to 397 | 1 |
| Skyway, WebGL2 | 12 | 0 to 43,983 | 0 to 391 | 1 |
| Character, one knight, WebGPU | 8 | 0 | 0 | 0 |
| Character, one knight, WebGL2 | 8 | 0 | 0 | 0 |
| Look-at, seven knights, WebGPU | 8 | 2,142 | 12 to 30 | 0 |
| Look-at, seven knights, WebGL2 | 8 | 2,142 | 14 to 29 | 0 |

How the data was produced: a build counts each frame's handed-out work in the core and times every frame. It logs each window, and each loop call by the place that calls it. Each benchmark scene ran once at its own size, and each example once from the examples build. The runs used an 18-core Mac with an Apple GPU in Chrome for Testing.

The work counts each joint as 6 rows and each scene object as 3. Island's rows come from a second run of that build with these weights.

S3 to S6 and the look-at demo hand out the same joints and objects in every frame. So their work adds the weights to the first run's figures. A second run of S3 to S6 with the weights gave the same work.

The two CI-mode runs used `CI=1 --setters --middle-tier`. A run goes on after every job worker has been asked for. The showcase apps ask for job workers at load. The one knight runs its loop on the sketch thread alone, so it hands out nothing.

- 69 of the 301 windows asked for job workers. Each of them holds a frame with 43,983 units of work or more, on skyway with WebGL2. S5 hands out 169,512 units in every frame: 153,000 for its 25,500 joints and 16,512 for its 5,504 scene objects.
- Any cut-off from 1,089 to 43,983 keeps every recorded decision. The check's 1,088 rows a frame sit below the engine's 2,048, by 1.9 times.
- Every bucket cull sits above the cut-off. The cull hands out its runs only for 8,192 rows or more while the job workers are awake. While they sleep, it needs 16,384 or more. On S6 with WebGL2, its calls of 3 to 5 runs hand out 10,417 to 19,090 rows.
- Skinned characters sit above it once they have 342 joints or more. Island's 12 skinned objects hand out 2,844 joints, which count as 17,064 rows. Crowds of 42 and 400 characters of 48 joints in one instanced batch count as 12,096 and 115,200 rows.
- The seven knights of the look-at demo hand out 357 joints, which count as 2,142 rows. So the demo times its loops, but at 12 to 30 µs a frame it does not ask.

### The limit of a slow device

On a device slower than a Mac, a frame just under the cut-off must stay under the 200 µs that asks for job workers. The engine runs as WebAssembly. There the unit that costs most for each row it counts is the row itself, at 5.7 ns.

A weighted unit costs no more. A scene object's 3 rows take 15 ns, 5.2 ns each, and a joint's 6 rows take 22 ns, 3.7 ns each.

So a frame of 2,047 rows spends about 12 µs on its loops' work, on one thread of a Mac with an Apple GPU. A device about 17 times slower still stays under 200 µs. The 682 objects that fit under the cut-off take about 10 µs, so for them the device can be about 19 times slower. The 341 joints take about 8 µs, about 26 times.

The handing out and waking add their own time, which more job workers do not shorten (see the next sections). The mesh trees' triangles cost more than a row. But a tree builds once, not in each frame.

### Frames that alternate

A scene whose heavy loops run every other frame must be judged on its heavy frames too. So once a frame reaches the cut-off, every later frame is timed, and the window starts on the next frame. The window then always holds 30 consecutive timed frames.

Another rule could count untimed light frames as no work and leave out the untimed heavy frame. When a light frame comes first, it reads 16 light frames for every 14 heavy ones. With heavy frames of 420 µs, that rule reads 196 µs a frame, against the 210 that timing every frame reads. So it does not ask for job workers.

### Loops below the cut-off

A loop with little work can still take time to hand out the work and wake the job workers. On island, the batches' row update handed out 448 rows in 94 µs with WebGL2, and 2,112 rows in 85 µs with WebGPU. The spatial tree's tasks handed out 185 primitives in 189 µs. The check's S1 hands out 1,088 rows of the same row update in 9 to 40 µs.

This time comes from the handing out, so more job workers do not shorten it. Leaving such frames untimed loses nothing.

### Tests

- `asks for the job workers that timing every frame asked for, in the windows recorded on the benchmark scenes` replays each scene's and each example's windows through the frame loop. It stops at the window that asks for the most job workers.
  - It checks that the loop asks for the same job workers, and that the check's frames stay under the cut-off. Runs whose frames stay under it must never time a loop.
  - It holds the cut-off from 1,089 to 43,983. At 1,088 it fails on the check's frames, and at 43,984 on skyway's.
- `times the loops of a static scene whose frames hand out two heavy runs to cull` checks that 2 runs of 4,096 rows start the timing. It fails with the cut-off at 8,193 or more.
  - `times the loops of skinned characters, whose work is 6 rows for each joint` checks the same for island's 2,844 joints, and for crowds of 42 and 400 characters of 48 joints. The 42 characters count 12,096 rows, so it fails with the cut-off at 12,097 or more.
  - Together the tests hold the cut-off from 1,089 to 8,192.
  - The core's test `a_parallel_cull_of_two_runs_hands_out_their_rows_as_its_work` checks the work of such a cull.
  - `a_transform_update_hands_out_each_object_as_3_rows`, `a_frame_step_hands_out_each_joint_as_6_rows`, `a_ray_batch_hands_out_each_ray_as_370_rows` and `the_blockers_hand_out_each_triangle_as_8_rows` check the four row weights. Each fails without its weight.
- `asks for job workers in the same window as timing every frame did, when heavy frames alternate with empty ones` replays heavy frames every other frame. They take 420, 400 and 380 µs, heavy first and empty first, and 400 µs is the threshold's edge. Both rules ask in their first window at 420 and 400 µs, and neither asks at 380.
- `times no parallel loops, and so reads no clock, while each frame hands out too little work` checks that frames under the cut-off never start the timing. The core's test checks that untimed loops read no clock, and that a loop's work counts in place of its items.

## Consequences

- `.github/workflows/ci.yml` has the `allocation` job, and `ci-passed` lets it skip on a documentation-only pull request.
- `bench/allocation.ts` holds `SWIFTSHADER_COUNT`, `SWIFTSHADER_JS_FLAGS`, `SWIFTSHADER_WARMUP_FRAMES` and `SWIFTSHADER_BUDGETS`. The job's time limit is 15 minutes. The benchmark page's `frames` switch publishes the count of frames that S1 steps.
- [Benchmarks](../benchmarks.md#allocation-and-profiling) and [Branches and parallel work](../pull-requests.md#cis-jobs) describe the job.
