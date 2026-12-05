# D-443: `bunx @null3d/cli bench start` times cold starts from the readiness marks, under named profiles

Status: decided and built. `bunx @null3d/cli bench start` times a project's production build, and the frame protocol of `bunx @null3d/cli bench` moved to `bunx @null3d/cli bench frames`.

Summary: Each run loads the page cold, in a new Chrome with an empty profile, under a named profile of a device, a network and a CPU slowdown. The command reads the engine's readiness marks ([D-436](D-436-readiness-marks.md)) from the canvas, and records every request of the page and its workers. A budget file's `start` section limits the medians, which leave out each profile's first run. Probes measured that Chrome slows the page's thread alone, that a page's network limits reach the workers only when each worker carries them as a rule, and that a worker's worker then gets a link of its own.

## Question

A game timed its start with a harness of its own. The harness threw the page's CPU and network down to a phone's, read the game's own loading text, and counted the engine's stored pipelines. Engine 0.1.8 wrote no marks, so the harness also guessed at steps that the engine knew. The engine now marks each step of a start on its canvas. What command times any project's start from those marks, under phone and desktop conditions, and fails a build whose start is too slow?

## Rule

- The command reads the start from the page alone: the readiness marks, the pipeline count, the engine's stored pipeline list, and the network. It needs no hook in the app.
- It records everything that the game's harness records and the engine knows: each mark, the pipeline count and the list's conditions, and each request's bytes over the network and after decompression, its HTTP protocol and its compression.
- A start is cold: no HTTP cache, no stored pipeline list, no compiled script and no stored preset check. The GPU driver's shader cache outside the browser is shared with other tools, so the command reports the first run, which can fill it, apart from the others.
- The build is the one that ships: a production build with the project's own Vite config and no URL switches.
- The profiles are named, with fixed figures, in one table that the repository's startup tools read too.
- The limits live in the budget file of [D-439](D-439-texture-budget-file.md), in a section of their own, not in a second format.
- What a profile does not simulate is measured, and the docs state it.
- `bench:startup` and `bench:staged-load` take the same profiles, and apply them through the same code.

## Data

### What Chrome's limits reach

Three probes in Chrome for Testing 156 on a MacBook Pro ran one fixed loop and one 2 MB download on a page, in a worker that the page started, and in a worker that the worker started. The limits were the CPU 4 times slower, and 20 Mbit/s with 100 ms round trips. The probes and their logs are kept with the task's evidence.

| Setup | Page loop | Worker loop | Nested loop | Page download | Worker download | Nested download |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| No limits | 201 ms | 197 ms | 199 ms | 25 ms | 5 ms | 6 ms |
| Limits on the page's session | 830 ms | 202 ms | 202 ms | 954 ms | 6 ms | 6 ms |
| Plus the Network domain on in each worker | 829 ms | 202 ms | 203 ms | 954 ms | 942 ms | 6 ms |
| Plus the CPU slowdown asked for in each worker | 828 ms | 202 ms | 201 ms | 952 ms | 947 ms | 8 ms |
| Network domain, then 300 ms before the workers run (two loads) | | | | 948 ms | 949, 954 ms | 10, 8 ms |
| Page limits and a rule for every address in each worker (two loads) | | | | 956, 948 ms | 948, 946 ms | 955, 946 ms |

- Chrome refuses the CPU slowdown in a worker's session: "Operation is only supported for pages, not workers". The slowdown acts on the page's thread alone.
- Chrome applies the page's network limits to a worker that the page starts once that worker's Network domain is on. It never applied them to a worker that a worker starts, and a wait did not change that.
- `Network.emulateNetworkConditionsByRule`, with one rule whose empty pattern matches every address, is accepted in each worker, and limits both kinds. The page's worker then took the same time as with the page's limits alone, so the two limits do not add.
- `Network.emulateNetworkConditions` in a worker answers "Not supported", yet the nested worker's download was limited after it. The tools do not rely on a call that reports a failure.

The engine's sketch, drawing and job workers start from the page. The sketch worker makes the scene's downloads. The glTF, panorama and task workers start from the sketch worker, and download their own scripts.

The reviewer's probes on the same browser then downloaded 10 MiB on the page, in its worker and in a worker's worker, one thread at a time and all three at once, at 20 Mbit/s with 100 ms round trips:

| Setup | Page | Worker | Worker's worker | All three at once |
| --- | ---: | ---: | ---: | --- |
| The game's harness: Playwright, limits on the page's session, Chromium 159 | 19.2 Mbit/s | 19.5 Mbit/s | not limited | not run |
| The same harness on Chrome for Testing 156 | 19.1 Mbit/s | 19.5 Mbit/s | not limited | not run |
| The Network domain on in each worker, and the limits on the page alone | 19.5 Mbit/s | 19.5 Mbit/s | not limited | page and worker 9.86 Mbit/s each, worker's worker not limited |
| This command: the page's limits, and a rule for every address in each worker | 19.5 Mbit/s | 19.5 Mbit/s | 19.5 Mbit/s | page and worker 9.86 Mbit/s each, worker's worker 19.45 Mbit/s: 29.6 Mbit/s in all |
| The rule on the page too | 19.5 Mbit/s | 19.5 Mbit/s | 19.5 Mbit/s | the same, 29.6 Mbit/s in all |

- Each thread alone gets the profile's rate, with one round trip of 101 to 108 ms per request: no double limit and no halved rate.
- The page and the workers that it starts share one link, as on a phone. A worker's worker gets a second link of its own at the same rate, in every setup tried. On the engine, that link carries only the scripts of the glTF, task and panorama workers. In the examples' production build they are 60.2, 1.2 and 17.2 KB, and 18.4, 0.6 and 6.0 KB after Brotli at its best quality. An app whose workers' workers download files gets more than the profile's rate.
- Playwright turns on the Network domain in each worker that the page starts, so the game's harness limits the sketch worker's downloads too.

A fifth probe looked for a slowdown that reaches every thread, since Chrome slows the page's thread alone. It moved Chrome's renderer processes to macOS's background priority (`taskpolicy -b -p <pid>`), which runs them on the efficiency cores, and timed one fixed loop three times on each thread before and after, in three fresh browsers:

| Trial | Page, normal | Page, background | Worker, normal | Worker, background | Worker's worker, normal | Worker's worker, background | Factor: page, worker, worker's worker |
| ---: | --- | --- | --- | --- | --- | --- | --- |
| 1 | 68, 65, 65 ms | 229, 207, 157 ms | 66, 65, 65 ms | 234, 238, 106 ms | 66, 65, 65 ms | 224, 185, 197 ms | 3.18, 3.62, 3.03 |
| 2 | 69, 67, 66 ms | 153, 200, 232 ms | 68, 67, 66 ms | 212, 164, 172 ms | 67, 67, 69 ms | 237, 228, 187 ms | 3.00, 2.57, 3.40 |
| 3 | 91, 99, 91 ms | 163, 120, 148 ms | 97, 99, 88 ms | 201, 135, 144 ms | 100, 98, 87 ms | 154, 159, 130 ms | 1.62, 1.48, 1.57 |

The background priority slows every thread, but by 1.5 to 3.6 times, and one loop ranged from 106 to 238 ms in one trial. The factor follows the other work on the efficiency cores, so it is not a profile's fixed slowdown. The load average was 11 to 15. The command offers no such option, and the docs send real phone figures to the Android recipe.

### Where a worker's script is reported

A fourth probe loaded a page that starts a worker of 200 KB, which starts a nested worker of 200 KB, with the Network domain on in each session before its worker ran:

- The request of each worker's script reaches the session of the thread that started the worker. Its answer, its data and its end reach the new worker's own session.
- The end reports 111 bytes over the network for each 200 KB script: the answer's headers alone. Its data events sum to the whole script.

The first command runs took a request's events from the session that reported the request alone, so the engine's worker scripts had no answer and no bytes. On the game, they were 9 of 636 requests.

### The command on the test project

The browser test ran `bench start` on the CLI's test project, one cold start under `phone-20` and one under `desktop`, on this computer's GPU:

| Profile | Engine start | Core | First frame | Pipelines | Stored list | Requests | Bytes over the network |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| `phone-20` | 823.6 ms | 1,207.2 ms | 1,409.1 ms | 4 | 3 render, 1 compute, at Low | 73 | 901 KB |
| `desktop` | 47.7 ms | 71.7 ms | 314.3 ms | 15 | 11 render, 4 compute, at High | 78 | 946 KB |

The page saw a coarse pointer, a 412 by 915 screen, a pixel ratio of 2.625 and 8 processors under the phone profile. Each count from the canvas equals its stored list's pipelines. The marks of the page's performance timeline equal the canvas's to the canvas's tenth of a millisecond. A budget limit of 0.1 ms on the desktop's first frame failed, and the command exited with 1.

### The command on the engine's glTF demo

`bench start` ran the examples' production build with `--page '/?demo=gltf-model' --profile phone-20,desktop --runs 3`, which takes the profiles in turn, on this computer's GPU. This first run came before the engine's fix in #753:

| Profile | Run | Core | Setup end | Pipelines ready | Textures resident | First frame | Canvas count | Stored list | Bytes over the network |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| `phone-20` | 1 | 753.7 ms | 5,817.8 ms | 7,380.0 ms | 7,946.2 ms | 7,971.9 ms | 0 | 11 render, 1 compute, at Low | 11.84 MB |
| `phone-20` | 2 | 742.8 ms | 5,793.4 ms | 5,952.8 ms | 6,502.8 ms | 6,526.0 ms | 0 | 11 render, 1 compute, at Low | 11.83 MB |
| `phone-20` | 3 | 752.4 ms | 5,739.8 ms | 5,912.9 ms | 6,459.9 ms | 6,487.5 ms | 0 | 11 render, 1 compute, at Low | 11.83 MB |
| `desktop` | 1 | 101.7 ms | 458.2 ms | 1,024.4 ms | 1,179.8 ms | 1,067.9 ms | 33 | 29 render, 4 compute, at High | 11.86 MB |
| `desktop` | 2 | 79.3 ms | 232.1 ms | 405.4 ms | 554.4 ms | 441.6 ms | 33 | 29 render, 4 compute, at High | 11.85 MB |
| `desktop` | 3 | 74.4 ms | 223.2 ms | 373.0 ms | 518.3 ms | 415.4 ms | 33 | 29 render, 4 compute, at High | 11.74 MB |

- Every run read all 9 marks. The canvas's marks equal the page's performance marks within 0.05 ms. The phone's first frame waits for its textures, and the desktop's comes before its uploads end.
- Every worker took the network rule. The CPU slowdown took in none of the phone's 4 workers, and each run's record holds Chrome's refusal.
- The phone's canvas counted 0 pipelines, and the stored list held 12. The engine's count then held the pipelines that the first frame's own work built, and on the phone the frames that waited for the textures built all 12 before it. The reviewer found that `maxPipelines` passed any scene on that 0.
- Every request had an answer: 52 on the phone and 57 or 58 on the desktop, all over HTTP/1.1. The core and the scripts came with Brotli, and the 10.6 MB model came as it is.
- The first run of each profile spent longer between the setup's end and the pipelines: 1,562 ms on the phone against 159 and 173 ms, and 566 ms on the desktop against 173 and 150 ms. Its downloads in that span were the same files at the same sizes as the later runs'. The cause is the GPU driver's shader cache: Chrome for Testing's GPU process keeps compiled shaders in a Metal cache in the user's cache folder, which a new browser profile does not clear. A command run 20 minutes earlier showed the same pattern, so on this busy computer the cache did not keep all of those shaders from one command to the next. The cache still held other shaders: with it emptied, the step took four times as long ([The driver's shader cache, emptied](#the-drivers-shader-cache-emptied)).
- The preview answered the 2.0 MB core with 726,884 bytes of fast Brotli until the sixth run, which got the 621,933 bytes of the best quality.

A run with a budget file, 8 minutes later, timed three phone starts against a first frame limit of 5,000 ms. The median first frame was 6,791.6 ms, so the command printed `FAIL  maxMs.first-frame under phone-20: 6791.6 ms, at most 5000.0 ms` beside three passed limits, and exited with 1. Its first run's pipeline step took 159 ms, as its later runs' did, so the driver's cache still held the shaders. Its second run downloaded the model in 5.7 s against 4.7 and 4.6 s, and drew its first frame 1.3 s after the others.

After #753 merged into the branch, the same command ran again:

| Profile | Run | Core | Setup end | Pipelines ready | Textures resident | First frame | Canvas count | Stored list | Bytes over the network |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| `phone-20` | 1 | 784.3 ms | 5,956.9 ms | 6,144.2 ms | 6,694.3 ms | 6,713.4 ms | 23 | 14 render, 9 compute, at Low | 11.84 MB |
| `phone-20` | 2 | 774.7 ms | 5,750.9 ms | 5,911.2 ms | 6,458.9 ms | 6,484.9 ms | 23 | 14 render, 9 compute, at Low | 11.84 MB |
| `phone-20` | 3 | 753.9 ms | 5,765.0 ms | 5,936.7 ms | 6,466.5 ms | 6,490.8 ms | 23 | 14 render, 9 compute, at Low | 11.84 MB |
| `desktop` | 1 | 84.8 ms | 265.1 ms | 421.6 ms | 570.7 ms | 459.0 ms | 33 | 29 render, 4 compute, at High | 11.86 MB |
| `desktop` | 2 | 83.3 ms | 234.6 ms | 405.3 ms | 559.1 ms | 447.4 ms | 33 | 29 render, 4 compute, at High | 11.86 MB |
| `desktop` | 3 | 78.9 ms | 233.3 ms | 407.9 ms | 574.7 ms | 452.0 ms | 33 | 29 render, 4 compute, at High | 11.85 MB |

- Each canvas count equals its stored list: 23 and 23 on the phone, and 33 and 33 on the desktop, in each run. The phone's list grew from 12 to 23, since the engine now lists every pipeline that the GPU built up to and including the first frame that draws.
- The first runs' pipeline steps, 187 ms on the phone and 157 ms on the desktop, are within the later runs' 160 to 175 ms. The commands of the hour before had built the same shaders, and the driver's cache still held them.
- The medians leave out each first run. They put the phone's first frame at 6,487.9 ms and the desktop's at 449.7 ms.

A budget run of three phone starts at the same head printed `PASS  maxPipelines under phone-20: 23 (23 on the canvas, 23 in the stored list), at most 40`. Its median first frame of 6,669.5 ms failed the 5,000 ms limit, and the command exited with 1. The docs show its summary.

### The driver's shader cache, emptied

The reviewer then emptied Chrome for Testing's Metal caches by hand on the glTF demo under `desktop`, after checking that no other Chrome for Testing ran, and ran three starts after each emptying:

| Run | The cache | Its size before and after | Setup end to pipelines | First frame |
| ---: | --- | --- | ---: | ---: |
| 1 | Emptied, from 730.6 MB | 0 to 3.2 MB | 2,079.2 ms | 5,438.4 ms |
| 2 | Warm | 3.2 to 3.3 MB | 151.2 ms | 747.2 ms |
| 3 | Warm | 3.3 MB | 173.9 ms | 440.0 ms |
| 4 | Emptied, from 3.3 MB | 0 to 3.2 MB | 2,144.4 ms | 5,261.5 ms |
| 5 | Warm | 3.2 MB | 238.2 ms | 518.9 ms |
| 6 | Warm | 3.2 MB | 164.6 ms | 442.5 ms |

- An emptied cache costs four times the 566 ms of the first desktop run above. That run, and the 1,562 ms phone run beside it, found a cache that held other shaders.
- An emptied cache also loses Chrome's own shaders, which a visitor's Chrome has compiled before. So a first visit's step lies between the emptied cache's figure and a first run's, and this measurement does not say where.

### The game against its own harness

A copy of the game at its commit 4365d47c held this branch's packed engine, plugin and command. One queue job timed its venue, `/?venue=falmouth&pixels=0.5`, with `bench start --profile phone-20 --runs 3`, then with three runs of the game's `tools/load-timing.mjs` at its defaults. A later job repeated `bench start` after the fix for the worker scripts:

| Figure | `bench start`, first job | `bench start`, second job | `load-timing.mjs` |
| --- | --- | --- | --- |
| What the page sees | A phone, 412 by 915 at a pixel ratio of 2.625, with touch | The same | A desktop window, 1280 by 720 at a pixel ratio of 1 |
| Stored list | 63 render, 5 compute, at Low on WebGPU | The same | The same |
| Canvas count | 68 | 68 | Not read |
| Engine's first frame | 136,670, 132,959, 132,673 ms | 135,627, 133,443, 132,522 ms | Not read: its loader showed "Drawing the first frame" from 135,390, 132,439, 132,527 ms |
| Textures resident | 140,736, 137,023, 136,735 ms | 139,681, 137,499, 136,583 ms | Not read |
| The game's scene ready | Not read | Not read | 139,574, 136,625, 136,707 ms |
| Requests | 636 to 640 | 636 to 640 | 636 |
| Bytes over the network | 301.9 to 302.1 MB, worker scripts missing | 302.1 to 302.4 MB | 302.08 MB |
| Compression | Brotli 158, none 466, gzip 2 | Brotli 167, none 466, gzip 2 | Brotli 167, none 467, gzip 2 |
| Protocols | HTTP/1.1 625, HTTP/2 1 | HTTP/1.1 634, HTTP/2 1 | Not read |
| Browser | Chrome for Testing 156.0.8078.80 | The same | Playwright 1.65.1's Chromium 159.0.8154.6 |

Each difference has a cause:

- The harness's first frame is the game's `data-scene-ready`, which the game sets once `engine.firstFrame` and `engine.texturesResident` have both resolved. Here the textures came 4.1 s after the first frame, so the harness's figure is `textures-resident`, not `first-frame`. In the same job, the medians were 137,023 ms for `textures-resident` and 136,707 ms for the game's scene ready. The harness polls once per animation frame on the slowed page thread, which adds up to a frame.
- Both tools limit the engine's downloads. Playwright turns on the Network domain in each worker to report its requests, and the probes found that the page's limits then reach a worker that the page starts. The sketch worker makes the venue's downloads, so in both tools the last model ended near 132 s. 302 MB at 20 Mbit/s takes 121 s alone. The harness's figure is therefore one with worker limits, apart from the scripts of the workers' workers. A figure without worker limits would describe neither tool, so none was taken.
- Both slow the page's thread alone, 4 times. The desktop window and the phone both start at Low here, through the game's `?pixels=0.5`, so both built the same 68 pipelines.
- The bytes differ by Chrome's headers: `bench start` counts the bytes over the network with each answer's headers, and the harness counts the `Content-Length` of each body. Over 332 textures that is 174.81 against 174.69 MB.
- The first job's `bench start` missed the answers to the engine's 9 worker scripts, whose answers reach the workers' own sessions. They carry the 9 Brotli answers that its compression count lacks. The second job reads them.
- The harness counts the failed stylesheet as an answer without compression. The game's stylesheet failed with `net::ERR_TOO_MANY_RETRIES` in all three harness runs, and in two of three runs of each `bench start` job, so the game or its preview causes it, not either tool. Two `bench start` runs that loaded it made 4 more requests for fonts, which makes 640.
- The harness starts a new preview for each run, so each run gets the fast Brotli. `bench start` keeps one preview, so the third run of its second job got the scripts, the styles and the core in 2.22 MB, where each harness run got them in 2.36 MB.
- In both tools, the first run was 2 to 4 s slower than the next two, between the last download and the end of the setup, where the pipelines finish.

## Look

The options look the same: the command reads the page and changes no picture.

## Decision

The data meets the rule. On the test project, the glTF demo and the game, the command read every mark and the pipeline count from the canvas, in an order that the testing guide allows, and the marks agree with the page's timeline. On the game, its figures agree with the game's own harness once the harness's first frame is read as `textures-resident`. The probes found where Chrome's limits stop and where a worker's script is reported, and the command and the docs follow them.

The choices, each with its reason and the options it rejects:

- One command with two subcommands, `bench frames` and `bench start`. Hard rule 45 makes every tool a subcommand of `null3d`, and the API snapshot reads one table of options for each module. A `--start` option on the frame protocol was rejected: the two take different options and write different files.
- Chrome's debugging protocol, as `bun run bench:startup` drives it, not Playwright's page API. Each worker must wait at its start until its limits are set, which Playwright cannot ask for. The command reuses the CLI's build server, its browser launch and its debugging client.
- A new browser with an empty profile for each run. A disabled cache would keep the stored pipeline list, the stored preset check and V8's compiled code, each of which makes a start faster.
- Phone profiles look like a phone to the engine: a 412 by 915 screen at a pixel ratio of 2.625, touch, and 8 processors. The engine then picks a phone's preset and limits, as on a phone. The game's harness forced Low through an engine option instead, which a project without that option cannot do.
- The profiles keep Chrome's own user agent. The engine reads the user agent only to find Apple's WebKit, for its draw path probe and its indirect draw arguments, and never to choose a phone's preset or limits. It reads no `navigator.userAgentData`.
- No profile changes the GPU's texture formats. The engine picks each texture's format from the compressed families that the GPU's adapter offers, so each run records them in `device.textureCompression`.
- The command asks each worker for the CPU slowdown, and records each refusal in the run's JSON. A browser that later takes it then shows in the record, and the browser test fails until the docs change.
- The network limits go into each worker as a rule for every address, so every download of the start is limited. A worker's worker then gets a link of its own beside the page's. No setup tried shares one link across them, and on the engine that link carries only three worker scripts, so the docs state the limit with the probe's figures.
- macOS's background priority on the renderer is not a profile option. It slows every thread, but by a factor that follows the machine's other work.
- The marks in the JSON are the canvas's, with one decimal, since they are what a tool reads. The page's performance marks sit beside them at full precision.
- A request counts as before the first frame when it ended no later than the first frame's mark. A request still running at that moment did not help draw it.
- A request belongs to the session that reports it first, so a request that two sessions report counts once. Its first answer counts from whichever session reports it, and its later events from that session, because the answer to a worker's own script reaches the worker's session. When Chrome's count of bytes over the network is below the answer's `Content-Length`, as for a worker's script, the body's length is added to it.
- The summary prints the stored list's pipelines beside the canvas's count. Since the engine's fix in #753, both count every pipeline that the GPU built up to and including the first frame that draws. A run whose counts differ gets a `FAULT` line, and `pipelinesAgree: false` in the JSON. The fault does not fail the command, since the project's budget did not fail.
- `maxPipelines` judges the larger of the canvas's median and the stored list's, and prints both. Before the engine's fix, the canvas read 0 on a phone whose first frame waited for its textures, which passed any limit.
- The command does not empty the GPU driver's shader cache, because other tools' browsers use it at the same time. Chrome's `--disable-gpu-shader-disk-cache` switch does not reach it. Instead, the medians leave out each profile's first run when a later run drew, the summary prints the first run apart, and each run's `mayReuseShaders` says whether an earlier run under its profile built the same shaders.
- No untimed run warms the preview or the driver first. The first run pays the fast Brotli, and compiles only the shaders that the driver's cache lacks. Any earlier run of the same shaders on the computer, by this command or another tool, fills that cache: after #753, the glTF demo's first runs took 187 and 157 ms from the setup's end to the pipelines, within the later runs' 160 to 175 ms. An emptied cache took 2,079 and 2,144 ms. So the docs give both figures, call the first run's step a lower bound on a first visit's, and say that a false `mayReuseShaders` does not make a run cold.
- Medians of the runs that drew a first frame, for the summary and for the limits. One slow run then does not fail a limit, and a mark that no run reached fails it.
- The limits go in the budget file's `start` section: `maxMs` by mark, `maxPipelines`, `maxFirstFrameBytes`, and `profiles` for the limits of one profile. One file then holds a project's texture and start budgets, and each command reads its own section.
- The networks moved from `bench/startup.ts` and `bench/staged-load.ts` to `packages/cli/src/bench/profiles.js`, beside the profiles. All three tools take `--profile`, and apply it through `applyProfile`, so one name gives the same window, slowdown and network in each. `--network` is gone from both repository tools. The gate's startup step asks for `slow-4g,desktop`, whose networks are the old `slow-4g,full`. Older records name `--network`, and their figures had no window set. On a phone, `bench:startup` applies a profile's network alone.
- A browser that does not answer on its debugging port closes, and a second one starts on another port. In one demo run, another program bound the port on the IPv4 loopback between the tool's check and Chrome's start, so Chrome listened on the IPv6 loopback only. The tool waited on the other program, and the open browser kept the command alive. If the second browser fails too, that run fails and the command goes on.
- The build has no URL switches, as it ships, so a run cannot pick another preset through the address. A page names its own query with `--page`.
- The command accepts the preview's local certificate, as the other commands do. A project that serves HTTPS on its preview, as the game does, then runs.
- The command serves the build with the project's own preview, as `bench frames` does. The null3D plugin's preview answers first at a fast Brotli quality, and compresses each file again at the best quality while no request waits. Each run records each request's bytes, so the records show what each run downloaded.

## Consequences

- `packages/cli/src/bench.js` holds the subcommand table. `packages/cli/src/bench/frames.js` holds the frame protocol, and `start.js`, `start-run.js`, `requests.js`, `marks.js` and `profiles.js` the start.
- `applyProfile` in `packages/cli/src/bench/profiles.js` applies a profile to a page and to each of its workers, through `limitWorkerNetwork` and `prepareWorkers` in `packages/cli/src/devtools.js`. `bench:startup` and `bench:staged-load` use it, so they limit the workers that a worker starts too.
- `packages/cli/src/assets/budget-file.js` reads the `start` section.
- `packages/cli/src/server.js` builds without URL switches on request, and takes a Vite config file.
- [The `null3d` command](../../docs/cli/null3d.md#bench-start) gives the profiles, the output, the JSON file, the limits and what a profile does not simulate. [A fast start](../../docs/guides/start-time.md#measure-a-start) links to it, and gives the steps to time a start on an Android phone. The develop skill names the command.
- [Benchmarks](../benchmarks.md#startup) records the probes. The Android recipe says that `adb reverse` sends the downloads over USB, gives two ways to time a phone network, and says that the phone keeps compiled shaders between starts.
- `tests/image/cli.spec.ts` requires equal pipeline counts, and that the largest download under `phone-20`, and the largest one that a worker made, take at least their bytes at 20 Mbit/s and one round trip of 100 ms.
