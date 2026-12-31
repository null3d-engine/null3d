# D-126: Start the job workers as the work grows

Status: decided and built. Task: memory parity study, set by the owner.

Summary: The engine starts no job workers at first. The sketch thread times the parallel loops that it hands out. It asks for 2 job workers once those loops take 0.2 ms or more per frame over 30 frames. After each such window it asks for twice as many, up to the most that [D-07](D-07-job-workers.md) sets.

Started job workers stay. Each reading of the clock allocates. So after a window with too little work, the sketch thread stops timing its loops for 4.5 seconds of sketch time. It stops for good once it has asked for the most.

The sketch thread starts to time its loops only after a frame with enough parallel work. That is 2,048 or more units, such as rows, keys or triangles. So a scene with less reads no clock ([D-125](D-125-allocation-check-in-ci.md#the-job-systems-clock)).

The render worker runs no copy of the core.

On an 18-core Mac, S1 with 1,000 boxes takes 77 MiB of real memory. With every job worker started at once it takes 128 MiB, and its three.js twin takes 40 to 48 MiB. A scene that needs job workers runs its first quarter second about 0.3 ms per frame slower. Then it runs as fast as with every job worker started at once.

## Question

Can null3D use only as much memory as three.js? A page with a small null3D scene, with every job worker started at once, takes about 80 MiB more memory than its three.js twin. Where does that memory go, and how much of it can go?

## Where the memory went

Measured on a MacBook Pro (18 logical cores), Chrome, production builds of the benchmark pages, 1280 x 720, pixel ratio 1. "Real memory" is the page's renderer process footprint from macOS `footprint`: the RAM the tab takes, without the GPU process. A memory figure varies by about 10 MiB from run to run, so each table compares rows of one run.

| Page | Real memory | Engine's WebAssembly memory | JS isolates |
| --- | --- | --- | --- |
| null3D S1, 1,000 boxes, WebGPU, 16 job workers started at once | 128 MiB | 22.1 MiB | 19 |
| null3D S1, 1,000 boxes, WebGPU, `?jobs=1`, started at once | 76 MiB | 7.0 MiB | 4 |
| null3D S1, 1,000 boxes, WebGPU, job workers as the work grows | 77 MiB | 5.0 MiB | 3 |
| null3D S1, 1 box, WebGPU, job workers as the work grows | 73 MiB | 4.8 MiB | 3 |
| three.js S1, 1,000 boxes, WebGPURenderer | 48 MiB | | 1 |
| three.js S1, 1,000 boxes, WebGLRenderer | 40 MiB | | 1 |

- Each job worker costs about 3.5 MiB of real memory while it waits: a whole browser thread with its own JS isolate (0.6 MiB of heap), its copy of the core's glue code and instance, and a 1 MiB stack in the shared memory. The 16 job workers of a Mac are 52 MiB of the 80 MiB gap.
- Per object, null3D and three.js are close. From 1,000 to 100,000 boxes, null3D's WebAssembly memory grew by about 230 bytes per box, and three.js's renderer process by about 140 to 200 bytes. The gap is the fixed cost.
- The S1 scene with 1,000 boxes never asked for a job worker. In the prototype's run, S1 with 100,000 boxes and S6 started all 16, and the real memory was the same as with every job worker started at once (166 MiB and 171 MiB). In the timing runs below, S1 with 100,000 boxes started 4 to 16 on WebGPU, more when the computer was busy, and all 16 on WebGL2.

## Options

| Option | Saving, S1 with 1,000 boxes on a Mac | Cost |
| --- | --- | --- |
| Start the job workers as the work grows (chosen) | 51 MiB | A scene that needs job workers runs its first frames with fewer of them (see Cost) |
| Fewer job workers by default, such as 4 | about 42 MiB | Large scenes lose speed: in D-07, 8 workers beat 2 by 6% of the sketch worker's frame on a phone |
| Smaller job worker stacks (256 KiB instead of 1 MiB) | 0 MiB of real memory | None, but it saves nothing: the engine's WebAssembly memory fell by 11 MiB, and the real memory did not move (127 and 129 MiB). A stack page that no call reaches is never backed by RAM. Not done |
| The render worker without a copy of the core (chosen) | about 1 MiB: its stack and its instance | None: the render worker only reads the shared memory, as the page does when it draws |

## Rule

- The page starts the sketch worker and the render worker at once, and no job worker. Each job worker gets its port for the loader's tasks when it starts.
- The core adds up the time that the sketch thread spends in each parallel loop that it hands out, from the hand-out to the last chunk's end. A loop that runs inline, because it has one chunk, does not count. Until a job worker joins, the sketch thread runs every chunk, so the time measures the parallel work there is, whoever runs it.
- The core also counts the work of the loops that the sketch thread hands out, in each loop's base unit, which needs no clock. The loops stay untimed until a frame hands out 2,048 or more units (`JOB_TIMED_WORK` in `packages/engine/src/sketch/job-growth.ts`). From the next frame on, the sketch thread times every frame, and each window judges 30 consecutive timed frames. After a window with too little work, the pause runs, and then the loops wait for such a frame again ([D-125](D-125-allocation-check-in-ci.md#the-job-systems-clock)).
- After every 30 frames, the sketch thread reads the mean of that time per frame. At 0.2 ms or more, it asks the page for twice the job workers that it asked for last, and at least 2, up to the most: logical cores minus 2, or `?jobs=`. Below that, it leaves its loops untimed for 4.5 seconds of sketch time ([The pause after a light window is a time](#the-pause-after-a-light-window-is-a-time)).
- The on-demand loader's first task asks for 2 job workers, and runs on the first of them that is ready. Once both run, the tasks go to the second, so the first stays free for the frames. While every job worker that takes tasks has one, the next task asks for twice as many. A job worker holds one task at a time, or two while both are of a kind whose runs in the worker average under 4 ms: the later tasks wait on the sketch thread, and each goes to the first worker with room, a worker that has just started included.
- Work that the core queues between frames runs only on job workers, such as the resampling of a model's animation clips. When the core queues such a task before any job worker has joined, it asks for 2 job workers at once, as the loader's first task does. The job system calls a hook of its host for this, so every future task of this kind asks too. Without this rule, a model with clips never finishes loading in a scene that has started no job worker.
- Job workers never stop before the engine stops. A scene whose work falls keeps the ones it started.
- `engine.mode.jobWorkers` gives the most job workers. The frame figures and the stats overlay count only the job workers that the engine has started.

## Cost

Measured on the same Mac, Chrome 155, production builds of main (2f54175) and of this change.

**Start-up.** A test page ran a busy scene: 64,000 boxes in 16 turning groups, made over the first four frames. The engine test's busy sketch moves the rows of an instance batch instead, which hands out parallel work in every frame on both GPU paths. It measured the frames in windows of 0.25 s for 6 s from the engine's start. Three runs of each build on WebGPU and one on WebGL2, at a load of 2.7 to 6.1:

| Window from the start | Main, mean CPU ms per frame | This change | Job workers running, this change |
| --- | --- | --- | --- |
| 0 to 0.25 s, WebGPU | 1.57 to 1.64 | 1.90 to 1.99 | 0 to 2 |
| 0.25 to 0.5 s, WebGPU | 0.38 to 0.39 | 0.43 to 0.45 | 2 to 4 |
| 0.5 to 0.75 s, WebGPU | 0.38 to 0.39 | 0.38 | 4 to 8 |
| last 3 s, WebGPU | 0.363 to 0.365 | 0.352 to 0.373 | 16 |
| 0 to 0.25 s, WebGL2 | 1.88 | 2.13 | 0 |
| 0.25 to 0.5 s, WebGL2 | 0.45 | 0.53 | 2 |
| last 3 s, WebGL2 | 0.717 | 0.600 | 16 |

- The first quarter second is about 0.3 ms per frame slower, and the next one about 0.06 ms. From half a second on, the frames take as long as on main. All 16 job workers ran 0.75 to 1 s after the start.
- No frame was dropped for it: both builds drew 26 or 27 frames in the first window, and 29 or 30 in each later one, at 120 Hz. The 95th percentile of the first window was 9.6 to 10.1 ms in both, from the scene's first frames.

**Running scenes.** `bun run bench:run --compare` ran main against this change, 10 s measured per run:

| Scene | Page | Busiest thread, main | This change | Change | Noise | Job workers, this change |
| --- | --- | --- | --- | --- | --- | --- |
| S1, 100,000 boxes | WebGPU | 1.695 ms | 1.905 ms | +10.9% | 1.6% | 4 |
| S1 | WebGL2 | 1.770 ms | 2.080 ms | +6.3% | 7.9% | 16 |
| S2 | WebGPU | 0.205 ms | 0.170 ms | -16.2% | 1.7% | 2 to 4 |
| S2 | WebGL2 | 0.255 ms | 0.210 ms | -17.6% | 2.1% | 2 to 4 |
| S5 | WebGPU | 1.810 ms | 1.800 ms | -0.6% | 0.6% | 16 |
| S5 | WebGL2 | 0.985 ms | 0.960 ms | -2.5% | 1.3% | 16 |

- The comparison flags only a slowdown larger than its rule and its noise. That run, of 3 rounds at a load of 7 to 14, flagged S1 on WebGPU. A second run of S1 alone, of 5 rounds, passed: +16.9% with a noise of 16.0% on WebGPU, and -3.4% on WebGL2. Its load rose from 7 to 33 during the run.
- The S1 difference is all in the sketch's update, the benchmark's own JavaScript loop that writes 100,000 poses. This change does not touch that code, and its time moved with a Mac's load: from 1.5 ms to 3.9 ms per frame in the same build. The engine's own work on the sketch thread was the same within noise: 0.190 and 0.195 ms in the first run.
- S2 runs 16 to 18% faster on its busiest thread, with 2 to 4 job workers to wake each frame in place of 16.
- The GPU time did not change in any scene.

## Open

- A small scene still takes 15 to 30 MiB more than three.js. Most of it is the two other threads: each has its own isolate, its own copy of the engine's script source, and the render worker its own GPU client. The engine's WebAssembly memory adds about 5 MiB, and the frame figures' shared buffer 1.9 MiB, with room for every job worker that may start. The study's notes list the next steps.
- `?jobs=` sets the most job workers, so a sweep of counts measures a count only in a scene whose parallel work starts that many. S1 with 100,000 boxes on WebGPU may start fewer than 16. A sweep switch that starts its count at once would make the sweep exact.

## The pause after a light window is a time

After a window with too little work, the sketch thread leaves its loops untimed for 4.5 seconds of sketch time (`JOB_PAUSE_SECONDS` in `packages/engine/src/sketch/runner.ts`). That is 270 frames at 60 frames per second. The sketch time comes from the frames' timestamps, so the pause reads no clock and allocates nothing. It does not run while the sketch is paused or the page is hidden. A scene swap starts the sketch time again from 0, so it also ends the pause and the window. A pause left from the old scene would hold back the new scene's job workers for as long as the old scene played. The window stays 30 frames. A unit test checks that at 9 frames per second the timing starts again after about 40 frames.

A pause counted in frames fails on a slow device: 270 frames are 4.5 seconds at 60 frames per second, but 30 seconds at 9. A page whose first frames hand out little work, and whose heavy work starts after them, then runs with no job worker for up to 300 frames. CI's raycast test on WebGPU fails this way with such a pause (run 38266209211). The page's first frames cast no batch of rays, so the first window falls short. SwiftShader then draws 276 frames in the test's 31 seconds of measurement, so the next window never begins, and neither job worker starts. In 28 passing CI runs of the same test, 3 took 35.2 to 35.4 seconds, so they caught the workers only at the very end. The others took about 8.5 seconds.
