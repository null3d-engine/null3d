# D-96: When the page draws instead of a worker, and how long the probe worker may take

Status: decided and built. Tasks: M2-K1 and M2-R23.

Summary: The probe worker answers in 1.5 to 25 ms. A worker whose script did not load gets a second copy, which the start waits for while the line is slow, and the engine starts of a page share its answer. A probe worker that gives no answer within 5 s gets a second one with a 10 s limit. Firefox can hold a new WebGL2 context for seconds. When the page draws, `engine.mode.renderFallback` and a development warning name the reason, and a failed WebGPU check keeps the worker's WebGL2.

## Question

When a worker is meant to draw, what makes the engine draw on the page's thread instead? How long should the engine wait for the probe worker, which tests whether a worker can draw, before it gives up on worker drawing?

## Rule

Drawing on the page costs the page's thread for the whole session, so a passing stall must not cause it. A probe worker that hangs must still not hold the start for long. When the page draws, the engine and the test records must say why.

## Data

CI's Firefox job on Linux failed one page (run 37580372008). It ran Firefox 156 on llvmpipe, and the page said `image-held-webgl2-pipelined: drew on main, expected render-worker`. The page took 16 s, and the pages around it took about 1.5 s. The same page passed in 16 other runs, one of them on the same code. The engine draws on the page only when its probe says that a worker cannot draw. So the probe worker gave no answer within its 5 s, or answered that it had no WebGL2 context. The record of that run does not say which, because it holds no trail of the page's steps.

The table gives the probe worker's time from its script's start to its answer, over 12 probes in one page. They ran on a Mac (M5 Max), at a load average of 17 to 21 from other work:

| Browser | Answer, median | Answer, slowest (the first) | WebGL2 check, median |
| --- | --- | --- | --- |
| Chrome, real GPU | 6.1 ms | 21.2 ms | 4.1 ms |
| Chrome, real GPU, CPU slowed 6 times | 7.3 ms | 8.8 ms | 5.0 ms |
| Chromium, SwiftShader | 3.7 ms | 5.9 ms | 2.6 ms |
| Chromium, SwiftShader, CPU slowed 6 times | 5.0 ms | 5.7 ms | 3.5 ms |
| Firefox (Playwright's build) | 10.1 ms | 25.0 ms | 10.0 ms |
| WebKit (Playwright's build) | 1.5 ms | 19.2 ms | 0.9 ms |

How the data was produced: a scratch page started a copy of the probe worker that timed each check. It ran in each browser through Playwright, on the dev server.

A failed WebGPU check is a second way to lose worker drawing. An engine that reads it as a failed probe drops the worker's WebGL2 result too. A browser whose WebGPU device request throws in a worker would then draw WebGL2 on the page.

### What delays a probe in Firefox

Firefox makes a new WebGL2 context wait for the WebGL work that other contexts have queued. On a software renderer a shader link takes seconds, so the probe worker can wait past both of its limits. That causes the failure above, and E1301 on a canvas that a worker already holds.

A second CI run failed one Firefox page on Linux (run 37592179592, #384): `same-canvas-webgl2-low-latency-then: E1301`. The page starts an engine, destroys it without a wait and starts two more on the same canvas, as React's StrictMode does. Its record held its steps. The last start's probe worker posted that it had loaded and then gave no answer. The page took 6.7 s, and the pages around it took 2.4 to 2.9 s. CI's Firefox 156 has no WebGPU, so the probe's only GPU call was its WebGL2 context. The canvas already belonged to a worker, so the start could not fall back to the page, and it failed.

The Firefox jobs of 30 CI runs held 46 logs. Two failed this way: the `drew on main` page above (run 37580372008) and this E1301. The same pages passed in the other 44 jobs.

The tests ran stock Firefox 157 for Linux (arm64) in a container on a Mac, under a virtual display. WebGL2 then draws with llvmpipe, as on CI. The test pages came from a Mac's dev server.

| Test | Result |
| --- | --- |
| 400 WebGL2 contexts kept open at once | all made, none lost: Firefox has no low context limit here |
| One worker links a shader of 6,000 terms (2.8 s); a second worker asks for a context 0.3 s later | the context takes 2.5 s and comes 12 ms after the link ends |
| The same with 2,000 terms (0.8 s) | the context takes 0.54 s |
| The same-canvas pages, 500 loads with nothing else running | 0 failures; the probe's context takes 17 ms at the median and 94 ms at most |
| The same-canvas pages, pipelined and low latency, with one link of 14 to 54 s that starts as the second engine's drawing worker stops: a probe per engine start, with the second probe worker | 6 of 6 fail with E1301 |
| The same, with one probe per page | 13 of 13 pass; each page starts one probe worker |

A link that starts while an engine stops delays that engine's stop too. The next start then waits for the stop, and its probe comes after the link. A stall reaches a probe only when the work queued before it outlasts the probe's limits. On CI that work is the shader links of an engine that stopped a moment before, which Firefox still runs. CI's Firefox reports no `KHR_parallel_shader_compile`, so its links block the queue.

How the data was produced: a scratch page ran the same-canvas pages in frames, one after another, as the runner page does. It posted each result and its steps to a small server on a Mac. A worker linked one large shader at a chosen moment. The pages and scripts were not committed.

### What a slow line does

Safari fails a request that got no data for 60 s. On a line of 11 to 15 KB/s, the threaded core (537 KB) takes the bytes that the workers' scripts need. The table gives a page on an iPad 10 with iOS 27, through a cloud service's tunnel. The sizes are after Brotli:

| Step | Time in the page |
| --- | --- |
| The page asks for the sketch worker (100 KB), the render worker (23 KB) and the probe worker (3 KB) | 19.5 s |
| Safari fails all three, and the engine starts second copies | 79.5 s |
| A limit of 10 s for a silent copy ends the start with E1405 | 89.5 s |
| The sketch worker's second copy runs its script | 102.5 s |

In another run on the same iPad the second copies loaded within 6 s. The probe worker had none, so the page drew on its own thread for the whole session.

How the data was produced: `bun run devices:cloud` ran the `scene` test page's production build. The test server listed each request with its time and bytes, and the page's trail gave the workers' steps.

## Decision

1. The first probe worker has 5 s. That is about 200 times the slowest answer measured, so only a stall reaches it. When the first probe worker gives no answer, a second one starts, with a 10 s limit. After a passing stall of up to about 15 s, a worker still draws.
2. The limits stay short of the longest stall. The wait comes from the WebGL work that other contexts queued, which has no bound: one link took 14 to 54 s in the tests. A probe that truly hangs holds a page's first start for 15 s, and the page then draws. Only a GPU call that never returns causes that wait.
3. A worker whose script did not load gets a second copy, the probe worker as the sketch and render workers do. The start waits for that copy as long as it has not failed. The wait ends only when the copy has sent nothing, and 90 s have passed since it started and since the core's last byte. That is longer than Safari's own limit, so the browser's report of a failure comes first.
4. A copy that failed after 10 s or more, while the core's bytes arrived, gets a further copy: the line is slow, and the script is not wrong. A copy that fails sooner was refused, so the start fails with E1405, or the page draws when it was the probe worker's. A probe worker whose script ran and then threw gets no copy. A worker whose script comes from another origin gets no copy either: its bootstrap downloads the script again to find the cause, and the start fails with that cause. A slow line can therefore still end such a start. A start that is cancelled ends the probe worker and its copy, unless another start on the page waits for the same answer.
5. The engine starts of a page share one probe answer for each power preference (`pageWorkerProbe` in `packages/engine/src/page/capabilities.ts`). The page sends the probe worker its power preference, so the worker tests the GPU that the engine draws with. A start that begins while a probe runs waits for that probe. A full answer serves every later start on the same GPU. A worker's abilities hold for the page's life, so a later start never waits behind another engine's shader work. It also saves later starts the probe's 40 to 100 ms.
6. A failed probe is not kept, so the next start tries again after a passing stall. After a probe that hangs, a later start in that page waits 15 s again. A start that reuses a kept answer waits for no probe.
7. A lost GPU drops the kept answer: the page's own loss, or a worker's that the engine reports as E1302. The next start then probes again.
8. `CapabilityReport.worker` is either the worker's answer or a `WorkerProbeFailure`: `no-answer` or `failed-to-start`, with the reason in words. A failed WebGPU check goes in the answer's own `webgpuError` field, and the worker's WebGL2 result still counts.
9. `engine.mode.renderFallback` names why the page draws: `no-answer`, `failed-to-start` or `no-surface`, where a worker has no context of the GPU path. It is null when the thread that draws is the one the options asked for. A development build warns once per page, with the reason.
10. A test page whose engine fell back keeps its trail of steps in its result. The trail shows each probe worker's start and replies. A mode failure in the test runners names the reason too.

## Rejected options

- One wait of 5 s, after which the page draws for the whole session. A passing stall then costs the page's thread for the session, against the rule.
- A limit on the second copy that counts from its start. The line sets how long a download takes, so any limit that is short enough to help a dead copy fails a slow one.
- A probe per engine start. A later start then waits behind the shader links of an engine that stopped a moment before. In the tests, 6 of 6 such pages failed with E1301.

## Consequences

- `probeWorker` in `packages/engine/src/page/capabilities.ts` holds the limits. Its unit tests check the second worker, the failure after both limits, the copy of a script that did not load and the start failure. A unit test of `chooseTier` checks that a WebGPU error keeps the worker's WebGL2.
- Unit tests of the shared probe check three things. Starts at once share one worker. A kept answer serves a later start until a lost GPU drops it. A failure is not kept.
- The engine's browser tests check the reason and the warning where a worker cannot draw. A further test stalls the first probe worker and checks that a worker still draws.
- A browser test for each of the probe, sketch and render workers refuses the first copy and holds the second for 15 s. A worker still draws.
- The browser tests that stand in for the probe worker serve their script with the server's cross-origin isolation headers. Without them the worker never starts, and the page draws for that reason instead of the one the test means. The reason check catches that mix-up.
- `docs/api/engine.md` lists `RenderFallback`, `WorkerProbeFailure` and the mode field.
- A failure like the one in run 37580372008 shows its cause. The page's record holds the probe workers' steps, and the failure line names the reason.
- A stall can still reach a page's first probe when another page's engine has queued work. An example is a frame that a runner page removed a moment before. The second probe worker covers stalls of up to about 15 s there.
