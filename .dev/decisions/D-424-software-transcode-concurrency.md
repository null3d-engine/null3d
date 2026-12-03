# D-424: Every job worker takes a software start's texture loads

Status: decided, and built. A software renderer's setup lifts the frame-worker reservation, so every job worker takes its texture loads. A check before play, hold mode and a replay keep the reservation, and the loader restores it when the loads end.

Summary: On a software renderer, the setup lets every job worker take texture loads instead of reserving the first for frames. The engine starts two job workers on a 4-vCPU machine, and the reservation left one taker, so transcodes ran one at a time. The lift gives the software start both workers, and the reservation returns when the loads end.

## Question

On a software renderer, should a setup's texture loads use every job worker, or keep the first one free for frames?

## Rule

A setup's loads use every job worker when the device draws on the CPU and no drawn frame needs a worker. A real GPU keeps the reservation, because its frames always need the job workers. A check before play keeps the reservation while it measures frames. The loader restores the reservation when the loads end.

## Data

### The takers on a 4-vCPU machine

| Measure | Figure | Source |
| --- | --- | --- |
| Job workers on a 4-vCPU machine | 2 | `jobWorkerCount` in `packages/engine/src/page/switches.ts` returns the logical cores less the two that the sketch and render workers keep, and at least one |
| Job workers that take tasks | 1 of 2 | `taskTakers` in `packages/engine/src/shared/task-host.ts` takes the workers below the asked count, less the first while another runs |
| Transcoded files in the measured scene | about 395 KTX2 files | The scene that the software-load work measures |

The engine reserves two logical cores for the sketch worker and the render worker, so a 4-vCPU runner has two job workers. The loader keeps the first job worker in the job loop for frames, so one worker takes every transcode. Each KTX2 file transcodes in its own task, so the setup runs one transcode at a time. A second job worker would run a second file at the same time.

### Why the reservation exists

On a real GPU, a frame's parallel work runs on the job workers. With every worker reserved for tasks, a frame waits behind a transcode. The reservation keeps one worker free, so a frame always finds it.

A software renderer draws no frame during its setup, apart from a check before play and the setup's warm-ups. There the reservation costs speed and buys nothing.

## Look

The options look the same. The lift changes only when the loads run, not what any device draws. No picture reference changes.

## Decision

1. **A host flag.** `JobTaskHost` gains `reserveFrameWorker`. It is true or absent by default, and `taskTakers` slices off the first worker only when it is reserved.
2. **The loader follows the flag.** The loader caches the flag beside the page's word on which workers run, and retakes its runners when either changes. Every place that chooses runners passes the flag.
3. **The runner lifts it for a software start.** `beginLoads()` clears the reservation when the device reports a software renderer and the frames are not held. It leaves the reservation alone when the preset check is `before-play`. `endLoads()` restores it. The setup and the swap setup call them around their texture loads.

The rejected options:

- **Split one file's transcode across workers.** A KTX2 transcode works on one file's mip levels in a single WebAssembly call. Splitting it needs a second path with its own state and a join, and each worker still reads the file's compressed blocks. Two files in parallel save more, with no new path.
- **Raise the job worker count on a software renderer.** The page already leaves two logical cores for the sketch and render workers. More job workers than that share the same cores, so each runs slower, and they take more memory. The count policy stays as it is.

## Consequences

- `packages/engine/src/shared/task-host.ts`, `shared/tasks.ts` and `sketch/runner.ts` hold the change. The loader's retake adds no allocation to a frame: it compares the cached flag with the host's.
- `shared/tasks.test.ts` checks that both workers take tasks while the flag is clear. It also checks that the first worker is reserved again once the flag returns, and that the default reservation still holds.
- The flag is internal to the engine. The public API and its snapshot do not change.
- **Frame latency risk.** While the flag is clear, a frame's parallel work can wait behind a transcode. The lift is limited to a software renderer's setup and swap setup, where no frame draws. A check before play, hold mode and a replay keep the reservation too.

  A transcode still in flight when the loads end holds its worker, so the first frame can wait for its remainder. That cost is below the time that the second worker saves across the setup's files.
