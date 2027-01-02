# Device sessions

This guide covers the checks and benchmarks on phones, tablets and a Mac's browser apps. [AGENTS.md](../AGENTS.md) holds the rules and the commands.

The job queue that serialises heavy work is optional. It is a local tool kept outside the repository, so a fresh clone does not have it. The required build, test and pack commands run directly without it. A timing run that takes the machine for itself sets `NULL3D_QUIET_PASSED=1`.

Window parking is a macOS convenience. Timed runs on other systems open an ordinary window.

## The runner

- The device runner, `tests/real-browsers.ts`, runs a plan of test or benchmark pages in browsers that Playwright cannot drive. Each browser loads the runner page, which opens each page of the plan in a frame and posts its result.
- The plans are `record`, `checks` (the default), `smoke`, `devices`, `parity`, `bench`, `showcase`, `memory`, `depth`, `startup`, `overload`, `skinning`, `skinning-webgpu`, `bloom`, `bloom-sizes`, `antialias`, `antialias-presets`, `ao`, `reflection-motion`, `ao-calls`, `ao-calls-sync`, `ao-prepass-color`, `dof`, `blur`, `subsurface`, `contact`, `fog`, `effects`, `sharpen`, `overlay`, `compute`, `clouds`, `physical-sky`, `fills-cost`, `probe-cost`, `effects-joined`, `environment`, `environment-load`, `grass`, `alpha-mask-cost`, `car-paint-cost`, `car-paint-loop`, `impostor-cost`, `impostor-frame`, `cluster-cost`, `history-cost`, `lod-cost`, `two-step`, `sky`, `demos`, `calibration`, `calibration-visits`, `showroom-shadow`, `showroom-fps`, `skyway`, `skyway-cost`, `skyway-soak`, `skyway-stall`, `splats`, `vegetation`, `wind-field-cost`, `wind-reader-cost`, `vegetation-grass`, `terrain`, `terrain-shadow`, `island-phones`, `small-tablet`, `canvas-cost`, `wind-stress`, `fading-leaves`, `webgpu-stall`, `hdr-cost`, `reflection`, `occlusion`, `gpu-occlusion`, `occlusion-s6`, `jitter`, `shimmer`, `animation`, `tab-memory`, `soak`, `warm-up-time`, `governor`, `texture-cache`, `storage-speed`, `object-growth`, `compare-bench`, `compare-effects` and `scale` (`PLANS` in `tests/lib/plans.ts`, and `scale` in `tests/lib/scale.ts`). `bun run devices` runs the checks in Chrome on the phone and in Safari on the iPad. [Plans without a section](#plans-without-a-section) describes the plans that no other section covers.
- The runner page's top line counts the pages that passed, failed and are left, and names the page that runs. Below it, the runner page shows a grid with one cell per page of the run. A cell is gray while its page waits, yellow while it runs, green when it passes and red when it fails. It is blue-gray when the runner page skips its page, because the device lacks the page's GPU path. Tap or hover a cell to see its page and its error. Under the grid are the failures with their errors, then a line for each result, newest first. Scroll for the older lines.
- The report covers each page's frame in the plans that only check results: `checks`, `parity`, `memory` and `depth`. The frame stays full size and on screen underneath, so its canvas keeps the size that the references expect. Browsers slow or stop the animation frames of a frame that is hidden, tiny or off screen. Without the cover, the screen would flash between the report and each page. In the plans that time pages, each page's frame covers the report, so the browser composites nothing over a measured page. The list of covered plans is `REPORT_ON_TOP_PLANS` in `tests/lib/plans.ts`.
- The runner page fills in its run and its own name where a plan item's address has `{run}` and `{runner}`. The startup, bench and scale plans use them, so each browser loads under addresses of its own.
- `--switches <q>` gives every page of a plan more switches, such as `prepass=on` or `prepass=on&preset=ultra`, without the `?`. A name holds letters and hyphens, such as `display-check`. The checks plan's image tests then compare those pages with the usual references, at the device tolerance.
- Run one runner at a time. All runs share one file, `target/runs/current.json`, which tells waiting runner pages which run to start. A second runner can replace it before a waiting page reads it, and that page then waits forever.
- A runner page that waits on the local network reloads itself before each run after its first. No run then inherits memory that an earlier run kept.
- Open the runner page only after its server answers. A runner builds the pages it serves before it starts a plan, and on a busy Mac that build can take about ten minutes. A page opened during the build connects to nothing and reports no error. It holds its connections open and looks loaded. About twenty minutes later the runner ends with `The operation timed out.` Ask the server's `/__null3d/load-ready` for an answer first, and open the page second.
- A runner page that opens without `&from=` starts at the first page of the plan that has no result. Safari reloads a runner page whose tab crashed, and the reloaded page goes on where the run stopped. The dev server lists a runner's results for it.
- A plan item can mark a page that may end its tab on purpose, as the tab memory page does. The page posts its progress after each step, under a name beside its result. So the dev server keeps its last step when the tab dies. Before such a page, the runner page notes that it started. A runner page that finds such a page started and without a result records its last progress as its result. It then rests for 150 s, so the device frees the dead tab's memory, and goes on with the next page. Safari reloads a crashed page only when the last crash was some time ago. On the iPad, Safari reloads the runner page after a crash 2.3 minutes after the one before. It does not reload it after a crash 1 minute after the one before. It then shows its own error page in the tab, and no later run starts on the iPad until Safari is quit and opened again.
- The runner reports a page that gives no result in time with its last steps. The steps are each worker it started, each step of each worker's start, and the errors it logged. A page that fails reports its steps too. The last step of a page without a result tells how far the page loaded: the state of its document, and the files it loaded. A page whose script or one of its imports never arrived has no other steps.
- When a worker's script or one of its imports does not load, the browser gives no reason. The page's steps then count the workers that run, and say whether a second copy of the worker loads. A copy that loads points to a passing fault of the network or the dev server.
- The runner's `--only <ids>` runs only those items of a fixed plan, with the items whose results their checks compare with.
- The runner's `--rounds <n>` runs the items n times over, one round after another, to catch a fault that comes only now and then. Each later round's results go under ids that end with `-round-<n>`.
- A runner page that stops answering sends no result at all, so it has no steps to report. The runner names the page it was on: the first page of the plan without a result.
- Safari can lose a request that the runner page sends just after it removes a page's frame. The request never reaches the dev server, and it never fails, so CI's Safari runner page stops. This happens when a page fails within 0.2 s and its frame closes while its connection to the dev server's live reload is opening. A later request to the server frees the lost one. So each request from the runner page to the dev server has a time limit of 20 s. A request with no answer by then goes out again, up to three times in all.
- A live page can also call `watchEngine` from `tests/pages/lib/engine-watch.ts`. Its steps then hold the engine's frame counters each second while they change. When they stop, the steps give the newest frame that each thread recorded. The texture arrays page does this, and also notes each of its steps and each frame of its sketch. A failed CI run keeps every page's full list of steps in its `real-browser-runs` artifact.
- Before a run on a phone or tablet, the runner prints a checklist. The display needs a fixed refresh rate and fixed brightness. Low Power Mode and battery saver must be off, and the device must be rested and cool.
- No plan or command runs Brave by default, as [Which device runs a check](#which-device-runs-a-check) says. The runner still runs it where a run names it, such as `--android brave` or `--lan ipad-brave`. It cannot read Brave's Shields there. Run Brave once with Shields on and once with them off for the dev server's site, and pass `--shields on` or `--shields off` to match. The runner records the state in each Brave result and in the run's summary.
- Do not edit engine or benchmark page files, or `vite.config.ts`, during a run. The dev server reloads the pages being measured, and restarts when its config changes.
- The dev server loads the Vite plugin, and the shader compiler that the plugin runs, once when it starts. It never loads a new copy of them while it runs.
- After a pull that changes `packages/vite-plugin` or the Vite config, run `bun run build`, then restart the dev server before a run. Restart it before the browser tests too, because they use a dev server that already answers on their port. The build also brings the engine core that the server serves up to date. A stale server rejects new custom material sketches with "the WGSL has no entry point".
- A page fails with E1402 when its engine core was built from other Rust sources than the checkout holds. A core built before a pull is one example. `bun run build` writes the stamp of the sources that it built from into each core's JavaScript module. The dev server serves the stamp of the sources on disk at each page load, with no restart (`tools/lib/core-sources.ts`). Development builds compare the two before the core starts. Without this check, a stale core fails in ways that look like engine faults. A core older than the TypeScript gives no address for a new field, such as one that holds the rows marked dirty. The check of static batch rows then reads no marks, and S1-cells' held frames fail with E1110 on all 8,192 rows. Merging a helper's commit, a cherry-pick or a pull all leave the core older. So run `bun run build` after any pull or merge that changes Rust, before a device run or a browser run that serves the checkout. A cloud run started minutes after such a merge fails this way, on 191 pages in one case.
- A worktree made fresh has no dev certificate, so its page server dies before any device loads a page. The server reports "no HTTPS certificate in <worktree>/target/dev-cert", and every device of the run then finds no page at `https://localhost:5174/tests/pages/index.html`. Copy the machine's `cert.pem` and `key.pem` from an existing checkout's `target/dev-cert` into the worktree's folder before a device run.
- The dev server watches no file in a `target/` or `test-results/` folder, or in its own root's `.claude/` and `.dev/` folders and the maintainers' private folder (`tools/lib/watch-ignored.ts`). Those three paths start at the server's root. So a dev server in a worktree under `.claude/worktrees/` watches the worktree's own files.
- Do not add or move files in the tree that the dev server watches during a run. A new HTML file anywhere in it reloads every open page, and a page reloaded while it measures reports 0 frames.
- The `devices` plan holds the pages that a device must pass to join [the public list of tested devices](tested-devices.md#the-public-list). It is the smoke plan without the parts that compile every shader, and with the image tests of the features that most games draw with. It fits in one cloud session.
- The `smoke` plan is about a tenth of the checks plan, for a device in a cloud session of limited time. It keeps the capability, isolation, shader, upload, preset, warm-up and stats pages, the restarts of each build, and the main features' image tests. These include M2's features: glTF's extensions, copies and the asset tool's output, the texture budget, and skinning and morph targets. They also include environment light and the sky, the effects chain, and sprites and lines. So do large worlds, custom material textures, software occlusion culling, and S5 and S6. The plan keeps the KTX2 formats page, the skinning pass page and the environment generator page too, because they catch faults on Android phones. It also keeps the starts and stops in frames in the threaded build's first mode. Each image test runs on every GPU tier in its first thread mode, so new tiers and modes join by the same rules. The plan holds 215 items: 130 pages and 85 `shaders-sampled` parts. The shader parts alone take about 80 to 105 minutes on a device, and the other pages another 1 to 2 hours, so a full smoke no longer fits one cloud session of two hours. Run the pages that define a class with `--only`, or split the plan across sessions.
- The runner page detects the browser it runs in, from Brave's object on `navigator`, the client hints and the user agent. It records the browser, the GPU and the page's address in `device.json`. The summary names each runner's browser. When a runner's name names one browser and its page runs in another, the runner warns. A name that names no browser, such as `bspixel10`, suits a device whose browser is chosen in the session.
- After a fixed plan, the runner prints an entry for each browser for [the record of tested devices](tested-devices.md). It gives the run's file and its folder.
- Close the browser tabs that testing opens as soon as each test ends. Old tabs keep pages running, which costs heat and skews later runs.

## Guards on device runs

The runner watches each browser's results while a run goes on. Three guards keep a tired device from wasting a run, or from giving figures that look true but are not.

### A device that does not answer

- When an attached phone or tablet does not answer, run the same plan on the closest cloud device at once. Do not wait for the device or its control helper to recover. The device may not start Safari, its helper may time out, or the runner page may never come up.
- This is the owner's rule. A device's control helper can stop answering in the middle of a run, and the gate and the release must not wait for it.
- Use `bun run devices:cloud --only <runner> --plan <plan>` with the cloud device of the same model. A cloud device of the same model draws with the same engine, so its pictures and its runs stand in. Its heat and refresh rate are still not controlled, as [BrowserStack Live](#browserstack-live) says.
- Record that a run used the cloud stand-in, and why. A later gate can then tell a device's own result from a cloud substitute.

### A page that gets no animation frames

- A browser gives a page no animation frames while it reports the page hidden. Every test page then waits for frames until its time limit. Samsung Internet on BrowserStack's Galaxy S25 can open the runner page hidden. Without a guard, the runner page would wait forever on its first step, the measure of the refresh rate. The runner would end the turn only when the page went quiet.
- So the runner page waits at most 20 seconds for the 61 frames of that measure. A visible page gets them in about a second, and a page that the browser shows within the limit goes on. When the frames do not come, the runner page posts the device's facts with no refresh rate, and whether the browser reported the page hidden. It then posts a `no-frames` record and stops. It does the same before each page of a timed plan.
- The runner ends the turn as soon as it reads the record, as the out-of-memory guard does, and counts one failure. It prints the reason and what to do:

  ```text
  bsgalaxys25-samsung: the browser reports the page hidden, so it gets no animation frames. The session could not bring the page to the front. Run it again with bun run devices:cloud --only bsgalaxys25-samsung for a new session, or test this browser in BrowserStack Live, where a person holds the device
  ```

- On the phone, the iPad or a Mac, the message asks you to bring the runner page to the front and keep the screen on.

### A browser that keeps refusing memory

- After hours of runs, Safari on the iPad can refuse the engine's shared memory on every page. Each page then fails with E1109, or with the browser's own "Out of memory" error.
- A checks run in that state can fail 433 of its 490 pages, and a shorter run 82 of its 116. Only quitting and opening Safari again brings the memory back.
- So the runner ends a browser's turn when 3 of its last 5 pages failed for lack of memory. Three such pages in a row end it too, because they lie among the last 5. The counts are `OOM_STOP_PAGES` and `OOM_WINDOW_PAGES` in `tests/lib/runs.ts`.
- A single page that fails for lack of memory does not end the turn. One page can leak or ask for too much on its own, and the next page then starts fresh.
- Replayed on the results of the run that failed 433 of 490 pages, the guard ends that run after 9 pages.
- Pages that push the memory limit on purpose do not count. These are the memory plan's loads, the shared memory page's counts of its room, and the tab memory plan. A refused memory is what they measure. The list is `MEMORY_LIMIT_CHECKS` in `tests/lib/plans.ts`.
- The other runners keep going. The runner prints a message that names the runner, its browser and its device, and what to do:

  ```text
  ipad-safari: the browser keeps refusing the engine's memory (E1109 on 3 of its last 5 pages). Quit and reopen Safari on the iPad, bring the runner page to the front, then run again with --only <the pages left>
  ```

- The `--only` list holds the pages without a result and the pages that failed for lack of memory. A page of a later round appears under its own id. Give the new run no `--shard`, because the list holds only the pages of the shard that ran.
- To end the turn, the runner first takes the browser out of the run's turn list. A reloaded runner page then does not start the run again. Next, the runner marks the browser's claim on its results as ended.
- The dev server then refuses the runner page's next result, and any new claim, with 410. The runner page stops at the end of the page that runs. A runner page that waits on the local network waits for the next run, and a runner page in a Mac app closes its tab.
- The runner records why the turn ended in `ended-early.json`, in the browser's folder of the run. The record holds the reason, the failed pages, what to do and the `--only` list. The run's `summary.json` holds the same record.
- The browser's line in the summary says that its turn ended early, and counts the pages that never ran. Those pages print no failure lines of their own.
- The guard does not stop the whole run. The other browsers' results stay good, because each device has memory of its own.
- The guard does not pause and try the failed pages again. Safari does not give the memory back until it quits, so a pause only wastes time.
- The guard looks at the last pages, not at the whole run. A long run can see a few unrelated refusals over hours, and those must not end it.

### A display whose refresh rate changes

- Frame rates mean little without the display's refresh rate. The iPad's refresh rate can range from 35 to 65 Hz between runs. A drop from 49 to 35 frames per second can follow the display's rate, yet look like a regression in the code.
- So in the plans that time pages, the runner page measures the refresh rate before each page. These plans are `bench`, `showcase`, `startup`, `governor`, `skinning`, `skinning-webgpu`, `bloom`, `bloom-sizes`, `environment`, `ao`, `dof`, `blur`, `contact`, `effects`, `effects-joined`, `sharpen`, `overlay`, `physical-sky`, `occlusion`, `gpu-occlusion`, `occlusion-s6`, `overload`, `soak`, `texture-cache` and `reflection`, and the scale search. The list is `TIMED_PLANS` in `tests/real-browsers.ts`.
- The runner page measures with no test page loaded, from the middle interval of 60 animation frames. It adds the rate to the page's result as `runnerRefreshHz`. Each runner page also measures it once at its start, in `device.json`.
- While it measures, the runner page changes its report's background by one shade on every frame, and it starts the timing after half a second. A phone lowers its display's rate while the screen barely changes, and a reading on such a screen gives that lower rate. On the Galaxy S24+, a reading on a still screen gives 24 Hz for 2 of 35 pages over two runs. It gives 24 Hz in 5 of 5 tries after a few seconds of a screen that changes 3 times a second. With the changing shade, the display rises to 60 Hz within 330 ms, and two runs gave 60 Hz for 40 of 40 pages.
- After the run, the runner marks a browser's timing figures as unreliable when a reading is below 55 Hz. It marks them too when the readings differ by more than a tenth of the highest one. The device checklist asks for 60 Hz.
- The limits are `EXPECTED_REFRESH_HZ` and `REFRESH_SPREAD` in `tests/real-browsers.ts`, and `LOWEST_RATE_SHARE` in `tests/lib/app-window.ts`, which the timing tools on a Mac share. A display that holds 120 Hz all through the run passes, as on a Mac with a 120 Hz screen.
- The browser's line in the summary then says why its timing figures are unreliable, and `summary.json` keeps the reason. The runner also prints what to check:

  ```text
  ipad-safari: the display ran at 37 Hz (expected 60): the iPad is hot, or Limit Frame Rate is off, or Low Power Mode or Reduce Motion is on; let it cool and check its settings. Its timing figures in this run are unreliable.
  ```

- The guard does not use the refresh rate that the engine's own figures report. The engine reads it on the thread that draws, and under a heavy scene that reading falls with the frame rate.
- For example, the iPad's bench pages can report 57 and 28 Hz in turn, with the scene. The runner page reads 59 Hz at the start of the same run.
- Each reading adds about a second to each page. The plans that only check results do not take it.
- The guard marks the figures and does not end the run. The run's other results still count, and the person decides whether to run it again.

## GPU paths that a device lacks

- A page that forces a GPU path with `?gpu=` cannot run on a device without that path. `--allow-no-webgpu` and `--allow-no-webgl2` let a device lack WebGPU or WebGL2. The runner then counts those pages as skipped, not failed.
- The runner page decides from the capabilities page's report, the first page of the `checks` and `smoke` plans. The report holds the facts that the engine picks its path from. Core WebGPU needs an adapter with core features and limits. Compatibility mode needs any adapter, and WebGL2 needs a context.
- After the report, the runner page skips each page that needs a path that the device lacks and that the run lets it lack. It posts a skip as the page's result and does not open the page.
- `--allow-no-webgpu` covers both WebGPU paths. On a device that offers compatibility mode only, it skips the core WebGPU pages and runs the compatibility mode pages.
- A page's path is the one that its `?gpu=` switch forces. A page without the switch takes its check's path. A WebGPU page without the switch, such as the uploads page, takes any adapter, so it needs compatibility mode only. The plan's file gives each page's path as `gpu`, and the skip flags as `skipMissing`.
- Each browser's line in the run's summary names the paths whose pages it skipped. So does the result in its entry for [the record of tested devices](tested-devices.md).
- TestingBot's Redmi Note 13 in Chrome 138 offers compatibility mode only: its adapter has no core features and limits. The engine refuses each page that forces core WebGPU there with E1301, as it must. Without `--allow-no-webgpu`, a run counts 85 such pages as failures.
- Four pages that force core WebGPU pass on the Redmi: the clear page, two replay pages and the shader library page. They ask for an adapter themselves and do not start the engine. They count as skips there too, because the engine never draws with core WebGPU on that device.
- Each shard of a plan with the capabilities page loads that page first, so each shard skips the missing paths. A shard without that page opens every WebGPU page. On the cloud Galaxy S24, such a shard of the checks plan takes about 40 minutes in place of 17.
- A plan without the capabilities page runs every page. Judging then counts a page as skipped when its error says that the browser lacks the page's path, as E1301 does.
- Judging by the error alone still opens each page, which costs minutes in a cloud session. E1301 can also come from a fault in the engine's choice of path, which a skip would then hide.
- The runner page's own GPU facts in `device.json` do not decide. They come from an adapter asked for without a feature level. Chrome 138 on the Redmi gives the clear page such an adapter, while the engine refuses core WebGPU there.
- Without the flags, the runner skips nothing. A browser that should offer every path, such as Chrome on a Mac, must fail its run when it loses one.

## What the checks plan covers

- The capabilities page loads first and again last. Each extension that the engine asks for by name must get the same answer in both loads. The runner notes whether the browser's list of supported extensions kept its order, because Brave shuffles it (hard rule 13).
- The shared memory test page starts and stops the engine again and again in each thread mode. It counts the room for shared memories only up to 10, since Safari frees what a count held late. A refusal ends a count only when it holds through 4 more asks over less than a second. Where the runner tool opens runner pages, each frame restart page runs in a runner page of its own. Every runner page also hands the run to a new one after 6 pages ([D-92](decisions/D-92-safari-removed-frames.md#every-runner-page-runs-a-few-pages)). In Safari, a page that fails for held memory or a lost context runs once more in a new runner page after the run ([D-92](decisions/D-92-safari-removed-frames.md#a-safari-page-that-fails-for-held-memory-runs-once-more)). Every browser on iOS draws with WebKit, so such a page runs once more there too, whatever the browser is called. The cloud iPhone 17 in Chromium on iOS, for example, failed `restarts-pipelined` this way, and the rerun passed ([its record](tested-devices/iphone-17-chromium-on-ios/20261012-184814-smoke.md)). Held room after `frame-destroyed-restarts-*` is a note ([D-92](decisions/D-92-safari-removed-frames.md)). Safari on CI's Mac grants these memories 36 to 38 places of address space, and a budget of 21 GiB of their bytes. An engine's memory starts at 1.1 MiB, so the address space runs out first. Where the count stays below 10, as on an iPad, the page starts 4 more engines than fit at once. Where it reaches 10, the page starts 43, past the most room Safari on a Mac has had. So memory that engines keep stops a start. The single-threaded build takes no shared memory, so its page starts at most 10. The check fails when a start fails, or when the room does not come back within 91 s after the engines stop. A second round tells lost address space from held memory. With the threaded build, a loss of more than 2 that stays fails too, except in `frame-restarts-*`, where it is a note ([D-92](decisions/D-92-safari-removed-frames.md#frame-restarts-a-fall-that-the-second-round-held)). Safari frees memory late on a slow machine. So a start that Safari refuses waits and tries again, for 30 s in all per page, as [the implementation notes](implementation-notes.md#threads-and-shared-memory) explain.
- The `frame-restarts-*` checks run the same page with `?kinds=frame` in the threaded modes with a sketch worker. Each engine starts in a frame, and the page removes the frame while the engine runs. An app does the same when it removes a page that never called `destroy()`.
- The `same-canvas-*` checks start engines one after another on one canvas, as React's StrictMode does, on each GPU path and in each thread mode. Each check fails when the later engine draws no frames, or when a stopped engine leaves workers behind. On WebGL2 they also show that the browser gives back the context that a stopped engine lost on purpose, as [the implementation notes](implementation-notes.md#failures-on-the-gpu) explain. The browser test `tests/image/failures.spec.ts` judges the same page with the same rules.
- In the modes where a worker draws, a stopped engine leaves that worker with its canvas, for the next engine on the canvas. Two checks cover that worker in each of those modes. The `canvas-kept-restarts-*` checks run the page with `?kinds=canvas-kept`: each engine stops, and its canvas stays in the page, as an app may keep it. The `frame-destroyed-restarts-*` checks run it with `?kinds=frame-destroyed`: each engine starts in a frame and stops, and then the page removes the frame. The runner page does the same with every test page. The smoke plan keeps `frame-destroyed-restarts-pipelined`.
- With `?kinds=`, the shared memory page tests other ways a worker can hold a shared memory. These tests show that Safari never frees the memory of a thread it stops inside a blocking wait, not even after a reload.
- One page draws twice in a row, cold then warm: the terrain at the High preset on WebGL2, at 320 by 180 pixels. The first draw is the page's first use of its programs in that browser session, and the second reuses them. A lost context on the first draw alone lays the loss at that first use, which a cache of the compiled programs can spare. Two losses show a page that loses its context whatever its programs. The run's notes give the reading of the pair, which [D-306](decisions/D-306-safari-webgl2-context-losses-follow-the-preset.md) settles before the data arrives.
- The engine test page runs again on its production build, in each thread mode on WebGL2. The runner builds the page, and the dev server serves it as it serves the startup loads. A production build bundles the engine into shared files, so some faults show only there. Safari, for one, runs a worker's file a second time when another file imports it.
- The shaders page compiles every GLSL program and WGSL module that the engine ships, for all devices. It compiles the GLSL programs 32 at a time. It starts every compile of a batch before it reads a result, so the browser can compile many programs at once. It checks and deletes each batch before the next, and yields between batches. Its time limit grows with the number of GLSL programs, because each new shader variant adds programs. It is 30 s, plus half a second for each program. CI's Safari takes about a third of a second per program when it compiles them one at a time: about 46 s for 147 programs. In Safari on a Mac, cold, the same 147 programs take 1.8 s when they compile at once, against 13 s one at a time.
- A slow device gets more time than that. After each batch, the page works out when it expects to end. That is its time so far, plus its remaining programs at its own pace with half as much again. Then 30 s more for its WGSL modules. The runner page waits until then when that is past the limit, up to half the limit again, plus the time that the page spent loading files. The cloud Galaxy Tab A9 Plus, for example, takes about 65 s to load the page's 206 files through the tunnel. It then takes 0.35 to 0.53 s per program, for 379 programs a part. Each part then needs 205 to 270 s, and 6 of the 9 parts take longer than a fixed limit of 220 s. A part that finishes can still list programs that did not link: 3 parts there listed 430. So the runner page's report counts a finished page that lists failures as failed, as the run's judgment at its end does (`liveOutcome` in `tests/pages/lib/runner-rules.ts`). The figures are `SHADERS_PAGE_SECONDS` in `tests/lib/plans.ts`, and `PACE_MARGIN` and `SLOW_PACE_SHARE` in `tests/pages/lib/runner-rules.ts`. Any page can ask for time this way, with `expectEnd` in `tests/pages/lib/result.ts`.
- Every page also gets the time that it spent loading files on top of its limit, up to three times the limit. The runner page reads it from the page's own timeline, with loads at the same time counted once (`loadingSeconds` in `tests/pages/lib/runner-rules.ts`). Files that the page's workers or inner frames load are not in that timeline. A browser keeps only 250 loads in a timeline by default, so each test page raises that limit when it starts (`tests/pages/lib/result.ts`). Without that, a page that loads thousands of modules reads as one that loaded nothing after its 250th file. On the cloud iPad 10, a model page can spend 24 to 28 s loading files through the tunnel, before its workers are ready. Its limit is 30 s. A page whose own work is slow still fails. A timeout's message gives the limit, the seconds spent loading files, and the page's expected end, if it gave one.
- The restart pages of the shared memory page start an engine in an inner frame again and again. So after each cycle, the page gives its expected end. That is the remaining cycles at its pace, plus the longest wait for the room after them. The cloud Galaxy Tab A9 Plus, for example, takes about 18.5 s per cycle of `frame-destroyed-restarts`. A fixed limit of 600 s would end at about cycle 33.
- The runner tool counts a runner page as stopped once it writes nothing for its page's limit plus 30 s. The runner page writes nothing while a page runs, so the tool would stop pages that the runner page gave more time. The cloud iPad 10's first shaders part, for example, needs about 350 s, because its files take 74 to 86 s through the tunnel. So the runner page rewrites a heartbeat record every 20 s while it waits on a page (`HEARTBEAT_SECONDS` in `tests/pages/lib/runner-rules.ts`). The record carries the number of steps that the page under it has taken, and the tool counts a beat that shows the same step for the page's quiet time as stopped too. A tab that closed, and a page that beat without getting on, then both end within the page's quiet time. A page that works shows its steps: the engine watch notes its counters once a second while they change, and every 10 s while they stand still. The whole plan's time allows each page three times its limit.
- The page compiles in batches for low-memory drivers. On the Galaxy Tab A9 Plus (Adreno 619, 4 GB), a page that starts all 1,113 programs at once never finishes. They come from about 51 MB of GLSL. The driver holds each one's compiled code until the end, and status reads time out. The browser then reloads the tab, and the runner page starts the same page again, since it resumes at the first page without a result. Batches keep the driver's memory to a few dozen programs, and the page answers status reads between them. The same tablet's 16-bit fault in the shader library check is unrelated: it changes values in draws that finish.
- Each uniform block and texture that a program's reflection names must be declared in its GLSL. A driver may remove a declared one that the program never reads, as GLSL allows, and the engine then binds nothing to it. The page lists such names as removed, and the run's notes give them. Adreno 830 removes the spot and point lights' shadow atlas from the shadows debug view, which reads only the sun's shadow map.
- The mip levels page makes the mip levels of one layer of a texture array on WebGL2 in several ways, and reads every level back. It then copies an array into one of twice the layers, as the texture store grows an array. The check fails when the engine's way writes a wrong level, or its copy a wrong layer. The other ways are facts about the driver: plain draws, spare textures, `generateMipmap`, blits, and copies through a buffer. The run's notes say which of them work. [Browser faults](implementation-notes.md#browser-faults) gives the Galaxy S25's results.
- The skinning pass page runs WebGPU's skinning shader on fixed meshes, on WebGPU and in compatibility mode. It lays out the mesh page, the pass's table and the joint texture as the renderer does, then reads back the skinned vertices. A draw then reads each part's vertices from its region of the skinned vertex buffer, as the scene passes do. The CPU skins the same vertices. The cases change one thing at a time. Joints are 8-bit or 16-bit, and weights normalized 8-bit or float. Rigid cubes each follow one joint, as the glTF loader makes of meshes that a clip moves. A column blends two joints, as a character does. The check fails when a case that the renderer makes comes out wrong. Two more cases tell a fault of the table from one of the joint texture: one dispatch per part, and a joint texture written whole. The run's notes say which cases the device gets right. The page first draws the pass that the engine draws before a device's first frame, so the next check's fault does not show here.
- The first-draw page runs on WebGPU and in compatibility mode. On a new device, its first pass draws indexed indirect draws whose arguments the CPU wrote. It draws it once as it is, and once on another new device after the engine's first pass (`gpu/webgpu/first-pass.ts`). The check fails when the draws after the engine's pass come out wrong. The run's notes say whether the bare draws were right, which tells whether the device has the fault ([Driver bug reports](driver-bugs.md)).
- The fading-leaves page runs on WebGPU. It draws a few leaves of the demos' plants, cut out and inside the fade between two levels of detail. It says whether the driver accepted that shader, and gives the driver's words when it refused. The run's notes give the shader's `discard`s, loops, length and SHA-256. Adreno 619 and 642L drivers refused an earlier form of it ([Driver bug reports](driver-bugs.md)).
- The shader library page runs every function of the WGSL shader library on the GPU, on WebGPU and on WebGL2. Each value must match its TypeScript reference within a tolerance that allows for the GPU's rounding. A wrong value names the function, its expected values and the values the GPU gave.
- The checks plan runs every test of the image test manifest, and compares each image with the real-GPU reference at the device tolerance. [Image tests](image-tests.md) covers the tolerance, device references and the review of new images.
- The texture page, one of those tests, replays every texture command of the GPU layer on each tier. Every tier must draw one image.
- The stats page shows the stats overlay and reads the sketch's frame figures on each GPU path. The overlay must sit on the canvas's top-right corner, within one CSS pixel, and show each thread. A screen with a fractional pixel ratio snaps the overlay's edges to its device pixels. The Pixel 10, at 2.625, puts them 0.43 pixels off the corner. The figures must name every thread, with nonzero frame rates. Both load their code on demand, which a worker's dynamic import must allow.
- The KTX2 page loads files of ETC1S and UASTC data on each GPU path. Each file must become the format that the device's WebGPU features or WebGL2 extensions allow, with the GPU bytes of its blocks. The run's notes give the formats. On the iPad and the S24+, expect ETC2 for ETC1S data and ASTC for UASTC data. The KTX2 image tests then draw the same files in BC7, ASTC and RGBA8, where the device has them.
- The quality page starts the engine with every choice left to it. The run's notes give the quality preset it chose, with the GPU path and the device hints it chose from. The check fails when the preset differs from the chooser's answer for those hints. Expect Low on the S24+, Medium on the iPad, and High on a Mac.
- The preset change page starts the engine at Medium, then changes to Low. It names Medium with the engine's `?preset=` switch, because the crash marker can lower a preset that the page's option names. The check fails when the engine started at another preset. A crash note that an earlier start left, for example, makes Chrome on the S24+ start at Low. The change to Low then changes nothing.
- The capture page compares the PNG file of `engine.capture()` with the frame's pixels. Brave's Shields change a few bytes of each image that a canvas encodes, each by one step, to defeat fingerprinting. In Brave, the check allows such changes in up to 1% of the bytes, unless the run passed `--shields off`.
- The image tests read frames through the engine's capture, which does not use the canvas. A frame that never reaches the screen still passes them. After a change to how frames reach the canvas, look at a demo page, and on a phone check `adb logcat` for GL errors.
- The parity plan's pages get `?preset=high`, as the image tests do, so a phone or a tablet draws the desktop's preset. The three.js twin of S4 copies that preset's settings. The parity plan's null3D pages use the engine's hold mode, which steps each scene to its hold time before it draws. On a slow device, that adds the update time of 121 frames to each hold page. A page whose sketch fails reports the error at once, with the sketch time where it happened.

## Benchmark runs

- The bench and scale plans load the production build of the benchmark pages, as the benchmark tools on a Mac do. [Benchmarks](benchmarks.md#production-builds) says why.
- The runner builds the pages into `target/bench-pages` before the run. The dev server serves the build under the load routes, as it serves the startup loads, with one address prefix for each run and runner.
- The phone over USB and the tablet over the local network both reach the main checkout's dev server, so both load the same build.
- A dev server that started before the load routes served the benchmark pages cannot serve these plans. The runner then stops and asks you to restart that server.
- After every benchmark, scale, governor, soak or startup run, archive it: `bun run bench:archive <run>`. Commit the record in `bench/results`, and add the rows that it prints to [Benchmark results](benchmark-results.md). Do the same for runs of `bun run bench:run` and `bun run gate` on a Mac. [Benchmarks](benchmarks.md#the-results-archive) says what a record keeps.
- After its timed runs, the bench plan runs the visual page of each scene on each GPU path, from the dev server. The first timed run of each null3D page captures its frame. The summary prints the shadow figures beside the timings, and the runner saves the frames in the run's folder. [Benchmarks](benchmarks.md#visual-figures-and-captured-frames) says what they show.

## What makes a timing figure citable

- A figure from one page, taken once, is not a measurement. One machine drew the same Skyway page at 90.3 frames a second on its first page. It drew 118.5 on its last, within the hour, with nothing else changed.
- So a timing run brackets its figures. It measures a page whose figure is already known at each end of the run, before the first measurement and after the last. A bracket that disagrees with itself by more than the change claims puts the whole run's figures in doubt.
- Record the load beside every figure. [Benchmarks](benchmarks.md) holds the load that a timing run needs; a figure written without its load cannot be sorted out afterwards.
- Two failure modes look like findings until a bracket is taken. A page that draws fewer frames as the machine loads reads as a cost. A page that draws more as it warms reads as an improvement. Both have been seen, and both were the machine.
- A run that shares a checkout or a worktree with another session is contaminated even when the load reads low. The other session's builds and commits move the files under it.
- A bracket says the machine held. It does not say that no frame ran long, so a citable figure reports its worst frame beside its percentiles. A run whose 99th percentile is 10 ms can still hold one frame of 58 ms. A percentile answers how bad a typical bad frame is, and a maximum answers how bad the worst one is. A clause that no frame may exceed a limit is a maximum clause. A percentile is the wrong instrument for it rather than a weaker one.
- A pass figure is not a share of the frame on a device whose graphics processor overlaps passes. That processor can run a depth pass behind work that takes longer, so its slot reads long while the frame does not move. Two levers on the iPad Pro 13 read that way: a water reflection's depth prepass at 33.8 ms of an Ultra frame that did not change when the pass went, and a tree cap that took a third of the window's triangles for a fiftieth of its frame. Judge a lever by the frame. Use the pass figures to say where the work sits, and not what it costs.
- A row names what its scene held. A frame time without its object, triangle and draw counts cannot be compared with one that has them, because a demo that is still building its plants draws a lighter scene than the one a player holds. The vegetation plan measured five seconds after the first frame. A control on the same page read about 85 ms then and 438 to 658 ms once the scene had settled, and the settled scene held about twice the objects and four times the triangles. A row names its camera, its settle and its scene counts, or it is read alone.
- A switch needs a witness that it acted. The occlusion pair of 16 November carries three: the address, a draw count that falls, and a prepass row that disappears with the effect. A pair without such a witness can compare one setting with itself and read the difference as a finding.

## The showcase plan

- The `showcase` plan runs gate item 1 of M2 on one device. It plays the showcase scenes S4, S5 and S6 for 10 minutes each, and each against its three.js twin.
- First come the sustained runs. Each scene runs on each of null3D's GPU paths for 5 minutes of warm-up and 5 measured, as M1's gate ran S4. It runs as an app does: with the preset that the engine chooses, with that preset's own edge smoothing (`antialias=preset`), and with the quality governor on phones and tablets.
- A sustained run passes when at least 95% of its measured seconds hold the target frame rate. The target is the display's rate, up to 60. A second holds it when it completes at least 95% of the target's frames. `SUSTAINED_HELD_PERCENT` in `tests/lib/plans.ts` holds the share.
- The runner page rests for 5 minutes before each sustained run after the first, so the device starts each one cooler. The runner records the phone's heat over USB, and the refresh guard checks the display's rate before each page.
- Then each scene's null3D pages and its twins on WebGPU and WebGL take turns, 5 runs each. The summary compares their CPU time per frame on the busiest thread. `--runs` changes the count.
- The summary gives each sustained run a row of its own in the trace table. The row gives the seconds that held the target and the lowest rate. It also gives the lowest render scale and the quality steps.
- `--scenes` picks scenes, and `--seconds` changes the warm-up and measured seconds of the sustained runs.
- On a Mac, the same plan runs in Chrome: `bun tests/real-browsers.ts --plan showcase 'Google Chrome'`. Run one scene at a time with `--scenes s4`, `--scenes s5` or `--scenes s6` when the checkout may change, so a stopped run costs one scene.
- On the S24+, which has WebGL2 only, the plan takes about 1 hour 10 minutes: 3 sustained runs, their rests, and 30 comparison runs. On the iPad, with both GPU paths, it takes about 2 hours 15 minutes. A cloud session ends after 2 hours, so split the plan there with `--shard 1/2` and `--shard 2/2`.

## Startup times

Two tools time the start of the engine test page, from navigation to the first frame. Both load its production build, built with relative addresses into `target/startup-pages`.

- `bun run bench:startup --android` times Chrome on the phone through Chrome's debugging socket. It loads every thread mode five times cold and five times warm, on Slow 4G and at full speed. [Benchmarks](benchmarks.md#startup) describes the tool.
- `bun tests/real-browsers.ts --plan startup` times the other browsers through the runner, such as Safari on the iPad. The runner cannot limit a device's network, so these loads run at the speed of the USB cable or the local network.
- The startup plan first loads each thread mode once to fill the cache. Then each of five runs loads every mode cold and then warm. `--runs` changes the number of runs.
- A cold load uses addresses that the browser has never seen. The dev server and `vite preview` serve each load's files under a path prefix of its own, which they strip. No cache holds any file of the load, so every file downloads and the browser compiles the core and the scripts from scratch.
- The server also puts a custom section of its own at the start of each cold load's core. Without it, Chrome can reuse a core with the same bytes that it compiled earlier in the same process, as in the runner's tab.
- A warm load repeats the addresses of its mode's first load, as a repeat visit does. The browser checks the page again and takes the other files from its cache.
- The tools never clear a browser's cache, cookies or storage. Each cold load leaves its files in the cache, under addresses that no later load uses.
- The browser and the GPU driver keep compiled shaders across loads, and the tools cannot clear them. So on a phone or a tablet, even a cold load can draw with shaders that an earlier load compiled.
- In the runner, a warm load repeats the load in the same tab, so it can also hit the browser's memory cache.
- The server sends the files as a host that compresses ahead of time does: Brotli when the browser accepts it, and gzip otherwise. Safari accepts Brotli only over HTTPS. Hashed files are immutable, and the page is checked again on each visit.
- The requests and kilobytes in a report are what the server sent for the load. A warm load usually makes one request, the check of the page, and downloads nothing.
- The report gives the medians of each thread mode and kind of load, with times from navigation start. They mark when the page script ran, the GPU probe finished and the core was ready. They also mark when the engine had started, and when its first frame was submitted and finished.
- A dev server that started before the startup routes existed cannot serve the loads. The runner then stops and asks you to restart that server.

To collect the numbers, rest each device first and close its other tabs:

- Chrome on the phone: `bun run bench:startup --android`.
- Safari on the iPad: open its runner page, then run `bun tests/real-browsers.ts --plan startup --lan ipad-safari`.

## The texture cache plan

The `texture-cache` plan times the [cache of transcoded textures](decisions/D-24-transcode-cache.md), a namespace of the [cache of derived data](decisions/D-311-derived-data-cache.md), on a device. Its page, `tests/pages/texture-cache.html`, comes from the startup build under the same load addresses as the startup plan. It loads the city scene's 120 KTX2 textures at once and reports the time from navigation until every texture is on the GPU.

- The textures are the color, normal and roughness maps of the 40 ambientCG texture sets in the sample content. On first use, the dev server encodes each one with the asset tool's encoder into the shared samples cache. It serves them under `/sample-textures/` (`tools/lib/sample-textures.ts`). The first run on a machine encodes all 120 in about 30 s. Run `bun run samples:fetch` first.
- A first visit (`cold`) deletes the cache of derived data, and loads the engine under addresses of its own. It downloads every texture again under a query of its own. A repeat visit (`warm`) repeats the first warm load's addresses, so the browser's HTTP cache holds every file.
- Each of five runs makes a first visit and a repeat visit. Each visit runs with the cache off (`?derived-cache=off`) and then on. `--runs` changes the number of runs.
- The summary gives the medians of each visit, and says how much sooner a repeat visit is ready with the cache. D-24 keeps the cache when that is at least 10% on the S24+ or the iPad, and never later.
- After the textures are ready, the page waits for the engine's writes to the cache before it stops the engine. The writes column says how long after the textures were ready the last one landed. A visitor who closes the page sooner keeps only the entries written so far.

Run it on the phone and the iPad, rested, with other tabs closed: `bun tests/real-browsers.ts --plan texture-cache --android chrome --lan ipad-safari`. The origin private file system needs a secure context, so the iPad's runner page must be on the HTTPS server.

## The storage speed plan

The `storage-speed` plan measures what a browser offers the [cache of derived data](decisions/D-311-derived-data-cache.md). Its one page, `tests/pages/storage-speed.html`, reports the storage allowance from `navigator.storage.estimate()`, and whether `navigator.storage.persist()` is granted. It then times writes and reads of 1, 10 and 100 MiB blocks from a worker in five stores. These are Cache Storage, IndexedDB with an ArrayBuffer and with a Blob, and the origin private file system. The file system runs once through a sync access handle and once through its asynchronous calls. Last, it writes 120 blocks of 1 MiB at once and reads them back at once, and times two hashes of each block.

- The page deletes each store's blocks after use, and never touches the engine's own entries.
- Firefox answers the request for persistent storage with a prompt. The page waits 3 s for an answer, then records `no answer`.
- The summary gives the allowance, the answers and each store's medians.
- The page needs a secure context. Run it on the HTTPS server for a device on the local network, or through the tunnel for the cloud: `NULL3D_PORT=6351 bun run devices:cloud --only bsiphone17-safari,bsipadpro13-safari,bsgalaxys25-chrome,bsgalaxytaba9plus-chrome --plan storage-speed`.

## The depth plan

- The `depth` plan runs the depth precision tests of the image test manifest. Their scene holds two surfaces 1 cm apart at each of 11 distances from 1 m to 10 km. The plan draws it on each GPU path in the device's own depth mode, then on WebGL2 with `?depth=standard`, `?depth=reversed-gl` and `?depth=reversed`.
- The run's summary gives each page's fighting pixels, where the farther surface shows through: the count over all distances, and the share at each distance.
- The fighting pixels past 40 m never fail a page. The page paints them as the nearer surface, so its image compares with the references as every manifest test's does. The manifest's expectations fail a page that drew another depth mode than it asked for, lost ties, or fought within 40 m. A browser without `EXT_clip_control` draws `?depth=reversed` as `reversed-gl`, which the summary notes.
- The phone and the iPad run it from the main checkout: `bun tests/real-browsers.ts --plan depth --allow-no-webgpu --android chrome --lan ipad-safari`. A Mac's browsers run it with `bun tests/real-browsers.ts --plan depth Safari Firefox "Google Chrome"`.
- Each tile's count depends on how its surfaces' corner depths round, so a farther tile can fight less than a nearer one. Compare the modes by their counts over all distances.

## The overload plan

- The `overload` plan runs the GPU-bound page (`tests/pages/overload.html`) twice on each GPU path. The first run keeps the engine's limit of two frames waiting on the GPU. The second adds `?queue=off`, which leaves the queue to the browser.
- The page draws layers of detailed spheres, about 16,000 triangles each, that never move, so the GPU does nearly all the work. It doubles the spheres at each step and measures each step for a second. At the first step where the lower of the presented and completed rates falls below half the display's rate, it measures 5 seconds and stops.
- The run's summary gives each page's presented and completed rates at that step, and whether they parted by more than 10%. It also gives the time from submit to completion, the frames in flight that it makes, and the GPU time.
- The display's rate comes from the lightest step. Without the engine's limit, Chrome slows the drawing worker's frame callbacks to the GPU's pace. The refresh meter then reads a rate far below the display's.
- [D-11](decisions/D-11-frames-in-flight.md) holds the results. The phone and the iPad run it from the main checkout: `bun tests/real-browsers.ts --plan overload --allow-no-webgpu --android chrome --lan ipad-safari`. A Mac's browsers run it with `bun tests/real-browsers.ts --plan overload Safari Firefox "Google Chrome"`.
- Without the limit, a queue can hold seconds of frames. A page then takes a while to stop, so each page gets 2 minutes.
- `?spheres=<n>` makes the page measure that many spheres alone. Use it to compare switches, such as `?queue=3`, at one load.

## The skinning plan

- The `skinning` plan times two ways to skin characters on WebGL2, for [D-10](decisions/D-10-webgl2-skinning.md). The page (`tests/pages/skinning.html`) draws with WebGL2 calls of its own, and no engine code runs. So it can time the path that the engine does not take. The engine skins in the vertex shader, as D-10 decided.
- The scene is a crowd of generated characters on a ground plane, under a directional light with 1 to 4 shadow cascades. Each character has 2,560 vertices and a chain of 32 joints, with four joint weights per vertex. The page bends each chain every frame and uploads the joint matrices to a float texture.
- The vertex shader path skins each character again in each pass that draws it: each cascade and the main pass. The transform feedback path skins each character that some pass draws once per frame, into a buffer of positions and a buffer of normals. Then the cascades and the main pass draw those buffers as plain vertices.
- Both paths cull the crowd per pass on the CPU, and fit each cascade's box to its slice of the view, as the engine does. The frame is 1280 x 720 pixels on every device, with 2048 x 2048 texels in each cascade.
- Each page first draws one pose both ways and compares the two images. It fails when more than 0.1% of the pixels differ by more than 2 levels.
- Then the page draws each path's frames back to back in batches of about 100 ms. It reads a pixel at the end of each batch, which waits for the GPU. The paths take 12 turns each, so heat slows both alike. The figures are medians per frame: the whole frame, the JavaScript, and the GPU time where the browser has timer queries. Phones and tablets have none.
- The plan runs each crowd of 50, 100, 200 and 500 characters with 1, 2, 3 and 4 cascades: 16 pages. The run's summary gives each page's characters per pass, each path's figures, and the share of the frame time that transform feedback saves.
- Run it on the phone and the iPad from a checkout of the branch that holds the page: `bun tests/real-browsers.ts --plan skinning --android chrome --lan ipad-safari`. Turn on Limit Frame Rate on the iPad first, and start the phone cool.
- The page takes `?characters=`, `?cascades=`, `?rounds=` and `?warmup=` (milliseconds), to time one load by hand.
- The `skinning-webgpu` plan times the same scene on WebGPU, for [D-20](decisions/D-20-webgpu-skinning.md). Its page (`tests/pages/skinning-webgpu.html`) draws with WebGPU calls of its own. Its vertex shader path skins in every pass, as on WebGL2. Its other path skins once per frame in a compute pass, into one buffer of skinned vertices. It writes them as the engine's skinning pass does for the crowd scene's Knight. Positions are floats, normals take 8 bits and texture coordinates take 16 bits, for 20 bytes per vertex. The `?normals=float` switch writes the normals as floats, 28 bytes per vertex. The cascades and the main pass then draw that buffer.
- The WebGPU page uploads the joint matrices to a float texture for its vertex shaders, or to a storage buffer for its compute pass. It submits each frame on its own, and waits for the GPU at the end of each batch. Where the adapter has timestamp queries, it also reports the GPU time from each batch's first pass to its last, per frame. It takes the same switches, and `?gpu=compat` asks for a compatibility mode adapter.
- Run it on the iPad and on a Mac: `bun tests/real-browsers.ts --plan skinning-webgpu --lan ipad-safari "Google Chrome"`. The phone has no WebGPU. The browser tests run both pages with a small crowd (`tests/image/skinning.spec.ts`).

## The effect cost plans

- The `bloom` plan and the `ao` plan measure what bloom and ambient occlusion cost, for [D-21](decisions/D-21-effect-chain.md). Their page (`tests/pages/effect-cost.html`) draws the effect's scene over the whole window, at a fixed render scale with the governor off. Its `effect` switch names the effect: `bloom`, the default, `ao`, `dof`, `blur`, `subsurface`, `contact` or `fog`, the volumetric fog. With `fog`, the `slices` switch sets the quality setting `fogSlices`, and `night` draws the street lamps in place of the low sun.
- The `subsurface` plan measures what the subsurface blur of skin costs, for [D-153](decisions/D-153-subsurface-and-translucency.md). Its page draws the subsurface test's two panels, one of skin, with `effect=subsurface`, and its `taps` switch sets the quality setting `subsurfaceSamples` to 17 and to 25, High's and Ultra's. The difference between the sides holds the skin pass and the blur's two steps.
- The `dof` plan measures what depth of field costs, for [D-119](decisions/D-119-depth-of-field.md). Phones run Low, where depth of field draws nothing. So the plan sets the page's `taps` switch, the quality setting `dofSamples`, to 16 and to 22: the candidates for Low and Medium.
- The `blur` plan measures what motion blur costs, for [D-502](decisions/D-502-motion-blur.md). It sets the quality setting `motionBlurSamples` to 6, 10 and 16, the samples of Low, Medium and High, over a camera that turns and objects that move.
- The `fog` plan measures what the volumetric fog costs, for [D-133](decisions/D-133-volumetric-fog.md). It sets the page's `slices` switch, the quality setting `fogSlices`, to 32, 64 and 96: the grids of Medium, High and Ultra. Phones run Low, where the fog keeps its sun glow, so 32 is also the candidate for Low.
- The `contact` plan measures what the sun's contact shadows cost, for [D-135](decisions/D-135-contact-shadows.md). Its page draws small objects on a ground under a low sun, with `effect=contact`. Its `steps` switch sets the quality setting `contactShadowSteps` to 4 and to 8: Medium's steps on WebGL2 and High's. On WebGPU, contact shadows turn the depth prepass on with them. So the plan also runs each page with the prepass on in both halves, as the `ao` plan does.
- The `effects` plan measures what custom effects cost, for [D-71](decisions/D-71-custom-effects.md). Its page is the same, with `effect=effects`. It draws bloom's scene with bloom off and adds 4 custom effects, each of which reads its own pixel and scales it. A quarter of the difference is the cost of one effect's full-screen pass, so the plan's pages turn joining off with `join=off`. The page's `count` switch sets another number of effects. Its `antialias` switch sets the engine's anti-aliasing mode. Two loads on `gpu=compat` with `count=0` thus give the cost of the move from the 8-bit path to HDR color. One load uses `msaa` and one uses `fxaa`.
- The `clouds` plan measures what the sky's volumetric cloud tier costs against the flat layer, for [D-297](decisions/D-297-volumetric-clouds.md). Its page is the effect cost page with `effect=clouds`: the whole view is sky, drawn with `cloudSteps` at 0 and at 32 or 16 in turns, so the difference is the march. It runs at the render scales of 1 and 0.5 on each GPU path, and the High preset's budget is 16.7 ms of GPU time per frame at 60 frames a second. A third item, `-stress`, draws at 64 steps, the most that `cloudSteps` takes, at the device's own pixel ratio: the march's cost is linear in its steps, so a device without a GPU timer bounds the High tier's cost at half the frame that the stress item holds.

The `physical-sky` plan measures what the physical sky costs, for [D-143](decisions/D-143-physical-sky.md). Its page is the same, with `effect=sky`: a ground of boxes that recede to the horizon under a low sun and clouds, so the sky covers the top of the view and the haze covers the boxes. The off side draws three.js's analytic sky with the same sun, and the page's `base=none` switch draws a plain color there instead. The items that end in `-moving` move the sun in every frame, so the sky view table draws again in each frame. Run it on a Mac with `bun tests/real-browsers.ts --plan physical-sky "Google Chrome"`.
- The `sharpen` plan measures what the sharpening costs, for [D-205](decisions/D-205-sharpening.md). Its page is the same, with `effect=sharpen`: a wall of small boxes in two colors, so edges fill the view at every pixel. The off side draws the one-pass final pass, and the on side the two steps that the sharpening draws at the whole canvas's scale. At a render scale of 0.5 both sides draw the two steps, and the upscale sharpens with GSR 1, so the difference there is what the value adds: nothing. The page's `strength` switch sets the value, 0.6 by default.
- The `overlay` plan measures what an overlay costs at the screen's whole pixel ratio, for [D-594](decisions/D-594-overlays.md). With `effect=overlay`, the page shows and hides 20 see-through panels over half the canvas, with 1,000 letters whose colors and atlas cells change in every frame. The scene under them draws at the canvas's size and at half of it. With `effect=canvas` there is no overlay: the off side halves the canvas's width and height, and the on side keeps the whole canvas with the scene at a render scale of 0.5. Both sides then draw the same pixels of the scene, so the difference is the larger canvas's cost. Each item takes six rounds of two seconds for each side.
- The `compute` plan measures what a compute pass and the vertex reads that show its output cost, for [D-240](decisions/D-240-compute-passes.md). Its page is the same, with `effect=compute`: a field of quads whose vertex offset reads a texture that a compute pass writes in the same frame. That texture is 512 by 512. The off side draws the same field with the standard material and runs no pass. The difference between the sides holds the pass, the vertex reads and the custom material. The page's `compute` part is the frame's own compute pass, which the engine's compute work fills on both sides. So the part does not show the pass's own dispatch.
- The `probe-cost` plan measures what the light probe grid costs, for [D-146](decisions/D-146-light-probe-grid.md). Its page is the same, with `effect=probes`: a room of boxes that fills the view, whose grid the sketch bakes before the first frame. The off side draws with no grid and the on side sets it, so the difference is the grid's four filtered reads at each lit pixel. Its items take five rounds of three seconds each side, so a cost near the GPU timer's step still shows. Run it on a phone with WebGL2 forced: `bun run devices:cloud --plan probe-cost --only bspixel9-chrome -- --only probes-webgl2-100`.
- After 2 seconds of play, the page measures 2 seconds with the effect off and 2 with it on, three times each. Heat then slows both sides alike. The page reports the medians of each side's frame interval and CPU time. Where the browser has a GPU timer, it reports the GPU time per frame too.
- Each plan runs the page on each GPU path at render scales of 1 and 0.5. The difference between the sides is the effect's cost at that scale.
- Ambient occlusion turns the depth prepass on with it. So the `ao` plan also runs each page with the prepass on in both halves, in the items that end in `-prepass`. Their difference is the cost of ambient occlusion's own passes, and the rest is the prepass's.
- The `ao-prepass-color` plan measures what each way of starting a prepass's stand-in color costs on WebGL2, for [D-269](decisions/D-269-the-prepass-stand-in-color.md). Its page is the same, with `effect=ao`, on WebGL2 at render scales 1 and 0.5. Its `prepass-color` switch picks the way. `none` is the engine's default and gives the prepass a depth-only framebuffer. `load` makes the prepass load an unwritten color and then invalidate it, which the engine did before the run. `clear` clears that color first. The three pages draw the same image, so any difference between their pictures is a fault. The rise of each page's own frames with ambient occlusion on is that way's cost.
- The `bloom-sizes` plan runs the bloom page on WebGPU at each base size of bloom's chain, through the page's `size` switch. The sizes are 512, 256, 128 and 64 texels on the shorter side. Each halving drops a level, so the sizes draw 15, 13, 11 and 9 passes. Its results split bloom's cost into a cost per pass and a cost per texel.
- The `ao` plan also draws three.js's `GTAOPass` on the same scene and canvas (`bench/pages/threejs/ao-cost.html`, item `ao-threejs-100`). Its page times each frame with WebGL2's timer queries where the browser has them, and else waits for each frame with `readPixels`.
- The `effects-joined` plan measures what joining effects saves (D-71). It runs the same page with the 4 effects joined and with `join=off`, at render scales of 1 and 0.5 on each GPU path. Joined at a scale of 1, they fold into the final pass. Each page's difference from its own frames without effects is the effects' cost, so a pair gives the saving. WebGL2 has no GPU timer on most phones. So a heavy pair there, `heavy`, draws 8 effects at the display's whole pixel ratio, which makes the GPU the limit. It compares frame intervals. Each joined page also reports how long each joined shader took to build, as `joinBuilds`: the dev server's development build keeps the times. It lists under `failed` the joined shaders that did not build. Under `keptApart` it lists those that a browser without WebGL2 background compiles never built. The page adds its effects during play. So in such a browser, as Chrome on Android, the WebGL2 pages draw their effects in separate passes even when joined.
- Run them on the iPad and the phone: `bun tests/real-browsers.ts --plan bloom --android chrome --lan ipad-safari`, and the same with `--plan ao` and `--plan effects`. Turn on Limit Frame Rate on the iPad first, and start the phone cool. On a device that draws faster than its display, the GPU time tells the cost. The frame interval only shows whether the frames kept the display's rate.

## The environment plan

- The `environment` plan measures what the environment's light costs, for [D-19](decisions/D-19-environment-maps.md). Its page (`tests/pages/environment-cost.html`) draws 8 planes of the standard material over the whole window. Each draws over the last with no depth test. The render scale stays at 1, with the governor off.
- After 2 seconds of play, the page measures 2 seconds without an environment and 2 with the built-in room. It does so three times each, as the bloom plan does. It reports the medians of each side's frame interval and CPU time, and the GPU time per frame where the browser has a GPU timer. The difference between the sides, over the 8 layers, is the lookup's cost for one layer of pixels.
- The plan runs the page on each GPU path: 3 pages. `?layers=` and `?scale=` change the layers and the render scale.
- Run it on the iPad and the phone: `bun tests/real-browsers.ts --plan environment --android chrome --lan ipad-safari`. Turn on Limit Frame Rate on the iPad first, and start the phone cool. The iPad gives GPU time. The phone gives none, so its figure is the frame interval. Raise `?layers=` until the frames miss the display's rate without the room: the GPU then sets the pace.

## The grass plan

- The `grass` plan measures what row values cost, for [D-127](decisions/D-127-row-values.md). Its page (`tests/pages/grass-cost.html`) draws a field of 100,000 grass blades under the sun's shadows. One side draws them still, in the standard material. The other side sways each blade out of step and tints it, from its row's values, with a custom material that casts swaying shadows.
- After 2 seconds of play, the page measures each side for 2 seconds, three times each, as the environment plan does. It reports the medians of each side's frame interval, CPU time and busy time per thread. Where the browser has a GPU timer, it also reports the GPU time per frame. `?count=` changes the number of blades.
- The plan runs the page on each GPU path: 3 pages. Run it on a Mac while it is quiet: `bun tests/real-browsers.ts --plan grass "Google Chrome"`. With the screen off, Chrome reports that runner page hidden and the plan fails. In that case, run the page in Chrome windows that Playwright opens and parks. Run it on the iPad and the phone: `bun tests/real-browsers.ts --plan grass --android chrome --lan ipad-safari`. Turn on Limit Frame Rate on the iPad first, and start the phone cool.

## The alpha-mask plan

- The `alpha-mask-cost` plan measures what an alpha-masked lit fragment costs under MSAA, for [D-226](decisions/D-226-alpha-masked-lit-fragments-under-msaa.md). Its page (`tests/pages/alpha-mask-cost.html`) draws a grid of lit quads that fills the view once. One side draws the masked build of the standard material, and the other the opaque build of the same map.
- The page measures each side for 2 seconds, three times each. Where the browser has a GPU timer, it reports the GPU time per frame. `?aa=msaa` or `?aa=none` sets the antialiasing at the engine's start. A mode that the address or the page names stays fixed while the engine runs. A mode that the preset picks moves with the preset.
- The plan runs the page with each antialiasing mode on each GPU path: 6 pages. Run it on a Mac while it is quiet: `bun tests/real-browsers.ts --plan alpha-mask-cost Safari`.

## The car-paint cost plan

- The `car-paint-cost` plan measures what the car paint costs at each preset, for [D-255](decisions/D-255-car-paint-glints.md). Its page (`tests/pages/car-paint-cost.html`) fills the view with one panel of the paint add-on. It times that panel against the same clear-coated metal without the flakes, the seams and the weave, in turns. The paint's flakes count their facets for each light, so its cost is per pixel.
- The page draws none of the preset's own screen-space passes, so a preset changes the pixel count alone. The page holds its render scale with the governor off, and takes the sides in the opposite order on alternate rounds. It measures each side for 1 second, six rounds each, and reports each round's GPU time and each round's difference. Where the browser has a GPU timer, the difference is the paint's cost; without one, the frame interval gives it.
- The plan runs the page at each preset that a GPU path allows. Core WebGPU and WebGL2 run Low to Ultra. Compatibility mode caps the preset at Medium. The capabilities page comes first, so a device without WebGPU skips those pages.
- Run it on a phone with `bun run devices:cloud --only bsgalaxys25-chrome --plan car-paint-cost`. A Mac times the same page in the pinned Chrome for Testing, in a quiet window: `NULL3D_PAINT_COST=1 bun run test:browser -- car-paint-cost.spec.ts --workers=1`.
- The `car-paint-loop` plan measures the flake count's own steps, apart from the rest of the lobe. Its two pages give the flakes a footprint whose count lands in the exact branch at each buffer the page draws. One catches the light at every flake, so the count takes many steps. The other catches it at none, so the count breaks at its first compare. Each page's difference from its plain side holds what the two share; the difference between those differences is the loop.
- Run it on a phone with `bun run devices:cloud --only bsgalaxys25-chrome --plan car-paint-loop`, and set `NULL3D_PAINT_VARIANT=loop` or `loop-0` for a Mac.

## The canvas cost plan

- The `canvas-cost` plan measures what a canvas texture's refresh costs, for [D-204](decisions/D-204-canvas-textures.md). Its page follows a 1024 x 1024 `OffscreenCanvas` from the sketch and refreshes a 256 x 256 rectangle of it at 30 Hz. It times the refresh in the sketch, then reports the frame's GPU and CPU time with refreshes and without them.
- The plan runs the page on both GPU paths: 2 pages. Run it on an iPad or a phone with `bun run devices:cloud --only bsipadpro13-safari,bsgalaxys24-chrome --plan canvas-cost`. A Mac times the same page in the pinned Chrome for Testing, in a quiet window: `NULL3D_CANVAS_COST=1 bun run test:browser -- canvas-texture.spec.ts --workers=1`.

## The impostor cost plan

- The `impostor-cost` plan measures what a field of impostor cards costs, for [D-274](decisions/D-274-impostors.md). Its page (`tests/pages/impostor-cost.html`) fills the view with 152 cards, and draws the whole batch hidden and shown in turns, so one difference is the card batch's frame cost, and then draws its three nearest views and its nearest view alone, so the other difference is the blend's cost against one view.
- The page measures each side for 2 seconds, three times each, alternating the sides. Where the browser has a GPU timer, it reports the GPU time per frame.
- The plan runs the page on core WebGPU, compatibility mode and WebGL2: 3 pages. A Mac times it in a quiet window: `NULL3D_IMPOSTOR_COST=1 bun run test:browser -- impostor-cost.spec.ts`. Run it on a phone and an iPad with `bun run devices:cloud --only bsgalaxys24-chrome,bsipadpro13-safari --plan impostor-cost`.

## The impostor frame plan

- The `impostor-frame` plan times the impostors demo, for the far-tree task's frame check: the demo that draws the far cards must hold the frame ceiling of [D-241](decisions/D-241-vegetation-foundation.md) at each preset. Its page is `tests/pages/demo-device.html`, which the vegetation and terrain plans also use.
- Each page fixes its GPU path and its preset, and sets the governor's target at 1 frame a second, so the render scale stays at 1 and each preset's own cost shows. The page starts the demo live, waits for its first frame, and measures five seconds.
- Core WebGPU and WebGL2 run Low to Ultra. Compatibility mode caps the preset at Medium, so it runs Low and Medium. The capabilities page comes first, so a device without WebGPU skips those pages.
- A Mac times the plan in its installed Chrome: `bun tests/real-browsers.ts --plan impostor-frame "Google Chrome"`. Run it on a phone with `bun run devices:cloud --only bsgalaxys25-chrome --plan impostor-frame`.

## The environment load plan

- The `environment-load` plan times an environment that a sketch asks for during play, for [D-19](decisions/D-19-environment-maps.md). Its page (`tests/pages/room-light.html`) draws a metal sphere with no light. The sketch then asks for the built-in room, or with `?source=` loads an HDR file, and sets it with a blue background in the same step.
- The page captures frame after frame until 30 frames use the environment. Each must match the steady frame at the end, so no frame draws the sphere without the light.
- It reports `setMs`, the time until the environment resolved: the download, the reading and the shaders. It also reports `lightMs`, the time until the first captured frame that uses it, which includes the map's GPU time.
- The plan runs the room, Venice Sunset's Radiance file and the studio's OpenEXR file on each GPU path: 9 pages.
- Run it on the iPad and the phone: `bun tests/real-browsers.ts --plan environment-load --android chrome --lan ipad-safari`. The browser tests run the same page on a Mac (`tests/image/room-light.spec.ts`).

## The sky plan

- The `sky` plan times the refresh of the sky's environment, for [D-118](decisions/D-118-sky-environment.md). Its first page is the capabilities page, so a device without WebGPU skips the WebGPU pages.
- `tests/pages/sky-map-cost.html` fills a sky map whole, then refreshes it 8 times with a moving sun, one stage at a time. It times each of the 7 stages from its call until the GPU has finished it, on a queue with no other work. WebGL2 adds its timer queries' GPU times where the browser has them. The plan runs it on core WebGPU, compatibility mode and WebGL2.
- `tests/pages/sky-refresh.html` moves the sun and captures frames until the sketch's frame count stops. Each result note gives the frames from the move until both spheres show the new sky's light. It is 6 on a Mac. The plan runs it on the same three paths, with the drawing held to 20 frames a second.
- Run it on a cloud phone and iPad: `bun run devices:cloud --only bsgalaxys24-chrome,bsipad10-safari --plan sky`.

## The demos plan

- The `demos` plan plays the Skyway, Island and Showroom to street showcases live on each GPU path, with the engine's choice of the quality governor: on for a phone or tablet, off for a Mac. Its page starts a demo as a person plays it, waits for the first frame, and measures the frames.
- It reports the preset and thread mode that the engine ran. It gives the frame rate, the display's rate and the frame intervals' median and 95th and 99th percentiles. It also reports the first-frame time, and the bytes that the page downloaded before the first frame and in total.
- Each demo runs twice on each path, once at the preset that the engine chooses and once at High. A showcase's target names the chosen preset, so the chosen reading answers it. The High reading shows what the preset above costs on the device.
- `--only` picks some of the plan's pages, such as `demo-island-webgl2-chosen`.
- It fails when the measure drew no frame. The plan times frames, so the runner page measures the display's refresh rate before each page.
- The `warm-up-time` plan also loads Skyway, for its pipeline wait and its first-frame time with fresh shaders.

## The calibration plan

- The `calibration` plan loads Creek three times on each GPU path: core WebGPU, compatibility mode and WebGL2. Each load is a cold load of the calibration page's production build, with fresh shaders and a fresh calibration, as a first visit is ([D-489](decisions/D-489-calibration-at-first-run.md)).
- Each load reports the first-frame time, when the calibration began and ended after the first frame, and its length on its own clock. It also reports each measured preset with its rates, each switch's time and the pipelines that the switch built, the preset that it chose, and the display's rate.
- Each load then reads the chosen preset for 5 seconds once the scene settled, with the engine's own measure. Four more loads fix Low and Medium by the address on core WebGPU and WebGL2, with the governor off and the render scale at 1. Their plain rates are what the calibration's rounds at those presets should match.
- Run it with `bun run devices:cloud --plan calibration --only <runners>`. A device without core WebGPU needs `--allow-no-webgpu`, and its WebGPU loads skip.
- The `calibration-visits` plan loads Creek on core WebGPU three times as a first visit, each a cold load with fresh shaders and a fresh calibration, and follows each with a repeat visit. The repeat visit loads the same files again from the browser's cache and takes the result that its first visit stored. Each load reports the first frame, the calibration's start and end, and when the scene settled, where a loading overlay leaves.

## The Showroom frame-time split

- The `showroom-fps` plan places the Showroom's frame time on one device in one session, for M3-C2. It runs the page as the device starts it and with the governor off, which draw alike on a Mac. It fixes the render scale at 1, 0.75 and 0.5. It leaves every part of the scene out on one page, and plays a light demo on the same path. One window opens after the scene has settled. The settings share one session because a cloud device's heat and clocks move between sessions.
- Its page is `demo-frames` with `?settle=`. That draws the scene live for the given seconds before the measured window. The page reports the GPU's finish latency beside its pass span, so the time a frame spends outside the engine's passes shows. It also reports the completed frame rate and the page's own animation rate. The render scale that the governor had settled at comes with it. So do the GPU objects made during the window and each whole second's rate.
- The pairs are the point. The same page at a fixed render scale separates the scene's own work from the frame's fixed cost. A scene with every part left out gives the floor that the engine and the device pay without drawing. The run records give the figures.

## The Skyway plan

- The `skyway` plan times Skyway's frame on each GPU path, for its frame target: the Low, Medium
  and High presets, each with the quality governor off and the render scale held at 1, and the
  preset that the engine chooses, with its choice of the governor, which is what a visitor's device draws.
  High answers a Mac's target, the display's rate at DPR 2; a WebGL2 device caps that page at
  Medium and draws that preset.
- Each page starts the demo live, waits for its first frame, and measures 8 seconds from the route's
  opening shot. The demo's address switches do the pinning: `?governor=off` stops the governor's
  steps and `?render-scale=1` fixes the scale, so every figure is the same drawing on every run.
  The scan in the page's overlay names the preset and the scale it drew, such as `webgpu low scale
  1.00`.
- The demo's own cost switches name the parts of the scene that a measurement leaves out:
  `?without=traffic,roamers,rain,ssr,lamps,beams,signs,ground,towers,stains,masks,softlamps,mist`. The runner's `--switches`
  gives them to every page of a plan, so `--switches without=traffic` times the city without the
  lanes. A visitor's address and the picture tests name none, so the demo draws the whole scene.
- The Creek takes `?without=` with any of `plants`, `trees`, `crowns`, `shrubs`, `grass`, `litter`,
  `leaves`, `water`, `state`, `clouds`, `broken-stones`, `cliff`, `rainbow`, `relief`, `bounce`, `ao`,
  `sky-fog`, `exposure` and `vignette`. `state` leaves out the water's kept state alone. Give `?view=` six numbers, the camera's place and the point that it looks at, so
  every page of such a run draws the same view.
- The Island takes `?without=` with any of `ao`, `sky-fog`, `far-shadows`, `shore`, `hex-tiling`,
  `masks` and `lamp-shadows`, one for each effect whose cost a run may need alone, and
  `?harbour-state=off` for its water's kept state.
- The Island takes `?without=` with any of `trees`, `scrub`, `grass`, `town` and `sea`. A part that
  is left out still loads and builds, and its meshes stay hidden, so the GPU's time is what changes.
  Without the sea, nothing of it is made, so its mirror goes too. The land and the sky always draw.
- `?settle=<seconds>` draws the demo for that long after its first frame, so a route can complete
  its circuit before the measure. `?windows=<n>` measures n windows of `?seconds=`, one after
  another, and reports each window's rate as its frames divided by its seconds. A settled page
  gives the demo's own frame time; three windows show whether the rate holds while the device
  warms.
- The page reports the frame rate, the display's rate, the frame intervals' percentiles, the CPU
  time of each thread, the GPU time per frame and per pass, the draw calls, the triangles, the
  uploads, and the bytes that the page downloaded. On WebGL2 most phones offer no timer queries, so
  the GPU times are absent there and only the frame rate answers.
- The windows open once the scene has settled, which the page waits up to 30 s for. The loading
  stretch before that has figures of its own: `loading` holds a window of each second from the
  first frame until the scene settled, with its frame count, its intervals' percentiles and each
  frame slower than 300 ms. `settledMs` is the moment the scene settled on the page's clock, beside
  `firstFrameMs`. A pause while the scene still loads, such as a long compile, shows only there.
- `?slow=<ms>` reports every frame whose interval breaks that many milliseconds, each with its own
  passes rather than an average over frames: the frame's index, the time it presented, the
  intervals before and after it, whether it is the measurement's first frame, and any resize or
  change of the page's visibility that fell within its interval. Add the engine's
  `?gpu-samples=every`, which times every drawn frame instead of one in eleven, so the reported
  passes belong to the long frame itself. Both switches cost the draw: use them to hunt a stall,
  not for a rate.
- The `skyway-cost` plan leaves one part of the scene out per page, all on WebGL2 at the Low preset
  with the same pinning: the base, then the traffic, the rain, the screen reflections, ambient
  occlusion, the towers and the street lamps in turn. A page repeats the base page there, so the
  session shows how much of a later page's figure its own warming explains. Its last page draws the
  whole scene on WebGPU, so a device with both paths says what its default one draws when warm. A
  device's figures move a lot between sessions, and only a difference from a repeated base page
  says what a part costs.
- The cloud Galaxy S24 runs its display at 30 Hz. So no run on it can answer M3-C1's 60 frames a
  second for S24-class phones. That clause needs a device whose display refreshes at 60 Hz or
  faster. The cloud S24 can say only whether the phone holds its own display's rate.
- The `skyway-soak` plan runs Skyway at High with the governor off at the render scale of 1 for an
  hour, in twelve windows of five minutes. Each window carries its frame intervals and the
  engine's memory, and the page reads the overlay's texture and buffer figures after each one, so
  the run shows whether the memory holds rather than asserting it. The item's time limit covers
  the hour and the page's start. Run it on a quiet Mac:
  `bun tests/real-browsers.ts --plan skyway-soak "Google Chrome"`.
- The `skyway-stall` plan hunts a long frame: Skyway at High with the governor off, twelve windows
  of five seconds, the engine timing every drawn frame, and the page reporting each frame over
  20 ms with its own passes, thread times and intervals. The timing costs the draw, so its rates
  are not a device's rate.
- Run them on the cloud devices with
  `bun run devices:cloud --plan skyway --only bsipadpro13-safari,bsgalaxys24-chrome`, or on a Mac
  with `bun tests/real-browsers.ts --plan skyway "Google Chrome"`.

## The splats plan

- The `splats` plan runs the Gaussian splats add-on's streaming check on each GPU path, for M3-F2. It draws a cloud of 400,000 splats, which the add-on cuts into chunks that the draw takes as they arrive. The preset's budget decides how many of them draw.
- The page reports the splats that draw against that budget and the chunks that the cloud holds. It also reports the chunks and bytes that arrived, the frame rate, the first-frame time, and the bytes the page downloaded. The run fails when the draw is over budget. It also fails when a chunk stayed unreachable, when the sketch reported no figures, and when the measure drew no frame.
- The page streams the cloud. It reads a small index from the test server, and the add-on then downloads only the chunk files that the view needs. The server builds the cloud the first time a page asks for a count, and keeps it in memory for the run. Git holds no generated file. `?stream=0` draws the whole file instead, for a comparison.
- The chunk bytes come from the add-on's own figures. Its loader runs in the sketch worker, and a worker's loads are not in the page's timeline. The page's own byte figure holds the engine's code, and the engine's WebAssembly figure comes beside it.
- The plan times frames, so the runner page measures the display's refresh rate before each page. It marks the run's figures unreliable below 55 Hz.
- Read the preset, the frame rate and the budget together. The budget's count differs by GPU path, and the governor can lower the render scale under load.
- Run it one session at a time on a cloud phone and the cloud iPad: `bun run devices:cloud --only bsgalaxys24-chrome --plan splats` and `bun run devices:cloud --only bsipadpro13-safari --plan splats`. The Galaxy S24 has no WebGPU, so the command lets it lack that path and the engine picks WebGL2.

## The vegetation plan

- The `vegetation` plan times Creek and the forest demo at every preset on each GPU path, for the
  vegetation budgets ([D-241](decisions/D-241-vegetation-foundation.md)). Each page fixes
  its path and its preset with `?gpu=` and `?preset=`, so the calibration cannot change either.
- The page starts the demo live and waits for its first frame. It then measures five seconds.
  `engine.measure()` gives the frame interval and the CPU time per frame of each thread and phase.
  It gives the GPU time with its parts, the engine's memory and the JavaScript heap.
- The triangles, the objects and the GPU's texture and buffer bytes come from the stats overlay.
  The page shows the overlay after the measure. The overlay samples one frame in eleven, so its
  sampling costs none of the measured frames. It writes those figures rounded: a count to 1,000 or
  to 10,000, and a byte figure to 0.1 MiB.
- The paths are core WebGPU, compatibility mode and WebGL2, so a device that offers compatibility
  mode only gives its WebGPU figure there. The capabilities page comes first, so a device that
  lacks a path skips those pages.
- After the capabilities page, the plan has 37 pages. 24 fix the preset: 2 demos, 4 presets and 3
  paths. 13 run on core WebGPU with a held camera. Of these, 6 take the display as the governor's
  target and settle for 90 s, and 6 settle as long at the whole render scale. Their control,
  `vegetation-creek-high-still`, settles for no time.
- Split the plan with `--shard 1/2` and `--shard 2/2` when a session may not hold it all. The
  shards balance the pages by their expected time, not by demo.
- Compatibility mode caps the preset at Medium ([the chooser](../packages/engine/src/quality/chooser.ts)).
  A run measures Low and Medium there, and every preset on core WebGPU and WebGL2.
- Each page sets `?target-fps=1`, so the quality governor holds the whole render scale and each
  preset's own cost shows. Without it, a phone's governor lowers the scale under a heavy scene and the
  figures mix the preset with the scale it chose.
- Creek at Low on WebGPU stalls an Apple device's page after its first frame. The plan itself
  leaves no page out. To leave that page out on the iPhone and the iPad, pass the other items to
  the runner's `--only`, after `--`. This command lists them:
  `bun -e "import { vegetationPlan } from './tests/lib/plans'; console.log(vegetationPlan().map((i) => i.id).filter((id) => id !== 'vegetation-creek-low-webgpu').join(','))"`.
  Then run `bun run devices:cloud --only bsiphone17-safari,bsipadpro13-safari --plan vegetation -- --only <ids>`.
- Run the vegetation plan on the cloud iPhone, the iPad, an S24-class phone and a low-end Android tablet:
  `bun run devices:cloud --only bsiphone17-safari,bsipadpro13-safari,bsgalaxys24-chrome,bsgalaxytaba9plus-chrome --plan vegetation`.
- The `splats` plan also runs each GPU path at a quarter of the cloud's splat count, at the same
  pixel count. A pair of rows then shows whether the cost follows the count or the screen's fill.

## The wind field's cost plan

- The `wind-field-cost` plan times the wind add-on's field at the grid shapes and pressure counts
  that the preset rows take: the two flat grids of the Low row, the flat 64 by 64 of Medium, four
  layers of 128 by 128 at High and the volume 64 by 24 by 64 at Ultra. Each page fixes its path and
  its shape with `?gpu=` and `?shape=`, and takes its pressure counts from `?points=`.
- A page plays the field off, the add-on's shipped solver cycle, and a chain of the same work per
  step at each pressure count, with and without the canopy's drag, in turns. A layered or volume
  shape is tiled into one 2D texture, which both paths run the same way.
- WebGPU and compatibility mode time each pass, so the field's own figure is measured. WebGL2 has
  no pass timer, so its rows compare a frame with the field and a frame without it, and a phone's
  rows give the frame interval and the busiest thread.
- A WebGL2 device whose float targets fail the engine's probe keeps no field, and the page reports
  it, because such a device takes the analytic tier ([D-265](decisions/D-265-wind-field-first-stage.md)).
- Run it on the cloud devices with
  `bun run devices:cloud --only bsipadpro13-safari,bsgalaxys25-chrome,bsgalaxytaba9plus-chrome --plan wind-field-cost`.
  Run it on a Mac in the pinned Chrome for Testing, in a quiet window, with
  `NULL3D_WIND_FIELD_COST=1 bun run test:browser -- wind-field-cost.spec.ts --workers=1` and
  `NULL3D_WIND_GPU`, `NULL3D_WIND_SHAPES` and `NULL3D_WIND_POINTS` naming its paths, shapes and
  pressure counts.

## The terrain plan

- The `terrain` plan times the terrain demo at every preset that each GPU path draws, for the
  terrain add-on's cost per preset ([D-152](decisions/D-152-terrain.md)). Each page fixes its path
  and its preset with `?gpu=` and `?preset=`, so the calibration cannot change either.
- The page is the one that the vegetation plan uses. It starts the demo live, waits for its first
  frame, measures five seconds, and then reads the stats overlay for the triangles and the GPU's
  memory. It reports the frame interval, the CPU time per frame, the GPU time per pass and the
  bytes that the page downloaded.
- Compatibility mode caps the preset at Medium ([the chooser](../packages/engine/src/quality/chooser.ts)),
  so it runs Low and Medium, and core WebGPU and WebGL2 run every preset.
- Each page sets `?target-fps=1`, so the quality governor holds the whole render scale and each
  preset's own cost shows. The ground's own detail follows the preset, through its level-of-detail
  threshold, so the triangle counts fall from High to Low.
- The page has 24 items: 8 at each preset and path as above, and beside each one a held-camera pair
  with the morph on and off for the offset's own cost. The capabilities page comes first, so a
  device that lacks a path skips those pages.
- The morph pair holds the camera with `?still` on both sides. The demo's own camera orbits, so a
  moving pair draws a different selection on each side: the first pair on the S25 drew 22% more
  triangles with the morph off only because its measure began at another point of the orbit. Both
  sides carry the same vertex bytes, so the pair isolates the vertex offset's own work.
- Run it on a Mac, the owner's iPad and an S24-class phone. A Mac and the iPad are timing runs,
  so start them through the queue with `QUIET_OK=1` if your machine has one, or with
  `NULL3D_QUIET_PASSED=1`. The iPad loads the runner page over the local
  network and its own WebAssembly build must exist in the worktree:
  `bun tests/real-browsers.ts --plan terrain "Google Chrome"` and
  `bun tests/real-browsers.ts --plan terrain --lan ipad-safari`. Then run the cloud phone:
  `bun run devices:cloud --only bsgalaxys24-chrome --plan terrain -- --only capabilities,terrain-low-webgl2,terrain-medium-webgl2`.
  The Galaxy S24 has no WebGPU, so its command runs the two WebGL2 pages alone. Pick the morph pair
  of a preset and path with `--only`, such as `terrain-low-webgpu-morph-on` and
  `terrain-low-webgpu-morph-off`.

- The `terrain-shadow` plan draws the terrain demo from a still camera at High, for the shadow
  redraw that a morphing caster causes. Its three pages run with the morph on, with it off, and with
  the ground casting no shadow, which shows the same frame over a cascade that stays cached. Each
  page reports the draw calls per frame, the GPU time of each pass and the frame interval, so the
  cascades that draw again name themselves in the GPU time. Run it on a Mac in its installed
  Chrome: `bun tests/real-browsers.ts --plan terrain-shadow "Google Chrome"`.

## The Island phones plan

- The `island-phones` plan times the Island's town view on a phone, part by part. Its page is the
  phones study's page (`bench/research/island-phones`), which holds the camera at the town view and
  labels each object by the part of the scene that made it. The runner builds the page for
  production into `target/island-phones` and serves it under the load route.
- The visits run in this order. The cloud runs' Medium at one pixel per CSS pixel comes first and
  last, so the run brackets itself against the terrain-batching figures. Then the preset and render
  scale that a visitor gets, with the governor on. Then Low at the phone's own pixel ratio, with each
  part hidden in turn and the whole scene between them: the town, the near trees, the far tree cards,
  the grass, the ground, the water's reflection and the shadows. Then Low with each trial change in
  turn: cards drawn from one atlas view, no shadow casting cards, a shadow reach of 300 m and of
  150 m, a reflection every fourth frame, and a level threshold of 4 pixels. Last come Low's
  start-time choices in turns: as it ships, moment transparency off, the depth prepass on, and as it
  ships again.
- Each window lasts five seconds, so a phone at 10 to 20 frames a second still times several frames
  in each. The page reports the GPU time of each window and of each pass, the frame interval, the
  triangles and the draws. A visit can take up to 20 minutes, and the plan takes about an hour on a
  phone of the Galaxy S25's class.
- Run it on cloud phones with `bun run devices:cloud --only bsgalaxys25-chrome,bsiphone17-safari
  --plan island-phones`. Apple GPUs time passes that overlap, so on the iPhone read each window's
  whole GPU time, not its passes. On a Mac, `bench/research/island-phones/scripts/run.ts` runs
  the same page in Chrome for Testing.

## The small tablet plan

- The `small-tablet` plan checks that Creek, the Island and Skyway stay playable on a tablet with
  4 GB of memory. It opens each demo on WebGPU and on WebGL2 as a visitor does, so the engine picks
  the preset and the [lowest quality tier](../docs/concepts/quality-presets.md#the-lowest-quality-tier)
  itself. The page draws for 20 seconds, so the governor has settled, then measures 10.
- A demo fails when it draws fewer frames a second or holds more GPU memory than its row of
  `SMALL_TABLET_LIMITS` in `tests/lib/plans.ts` allows, loses the GPU, or reports an engine failure.
  [D-550](decisions/D-550-small-tablets.md) gives the figures behind the limits.
- Run it before a showcase gets heavier content, and after a change to the tier: `bun run
  devices:cloud --only bsgalaxytaba9plus-chrome --plan small-tablet`.

## The reflection plan

- The `reflection` plan times a reflection pass, for [D-120](decisions/D-120-planar-reflections.md). It plays S1 with water under the swarm, through the benchmark page's `reflection` switch, with the pass at a quarter and at half the render size. It plays S1 without the water too. It runs each on null3D's WebGPU and WebGL2 pages, for 10 seconds of warm-up and 10 measured, in 3 rounds. The sizes take turns in each round, so a device that warms up slows each size alike.
- The bench summary gives a row for each size, such as `null3d-webgpu reflection=half`. Compare the GPU time per frame within one session. On a cloud device, the frame rate says little, as [Where Automate differs from Live](#where-automate-differs-from-live) says.
- Run it with `bun run devices:cloud --only bsgalaxys25-chrome,bspixel9-chrome --plan reflection`. The reflection image tests run in the checks plan: `-- --only` with their `image-reflection-` ids.

## The anti-aliasing plan

- The `antialias` plan times MSAA against FXAA at the Low preset, on null3D's WebGPU and WebGL2 pages. The `antialias-presets` plan does so at Medium and High, for [D-556](decisions/D-556-fxaa-below-ultra.md): it plays S4, whose frames copy no scene, and Creek held still, whose water makes each frame copy its scene. It plays S1, whose many small boxes put edges everywhere, and S4, the phone town. S4 runs at one device pixel per CSS pixel and at Low's own pixel ratio cap.
- The governor is off, so both modes draw the same pixels. The two modes take turns, and swap their order in every second of the 4 rounds. Each page warms up for 10 seconds and measures 10. The plan takes about 25 minutes on a phone.
- Compare the GPU time per frame within one session, for the reason that the reflection plan gives. The first round also saves a picture of each page.
- Run it with `bun run devices:cloud --only bsgalaxys25-chrome,bspixel9-chrome,bspixel10-chrome --plan antialias`, or with `--plan antialias-presets`.

## The Creek cost plan

- The `creek-cost` plan splits Creek's frame on one phone: Creek at Low and Medium on WebGPU and WebGL2, on its still route with the garden grown, once whole and once without each part or with each setting in turn. Without clouds, water or plants, without ambient occlusion, shadows or bloom, at half the render scale, with each anti-aliasing mode, with the depth prepass, and with HDR color off. The differences name the part that costs the most there.
- The `rule-` and `msaa-` loads take turns, three of each: the preset's own anti-aliasing against MSAA forced on. Its last item plays the phone town at Low in the preset's mode, for its GPU time.
- The `live` loads stand the garden after the first frame, as a visitor sees it. A `prod` load fetches the production build cold, from the startup build, and a `trail` load reads 40 windows of 8 seconds with every frame over 3 seconds, for a start that stops drawing.
- Compare the GPU time per frame within one session. Run it with `bun run devices:cloud --only bspixel9-chrome --plan creek-cost -- --only capabilities,creek-cost-low-webgpu-rule-a,creek-cost-low-webgpu-msaa-a`, naming the loads that the question needs.

## The occlusion plan

- The `occlusion` plan measures what software occlusion culling costs and saves on WebGL2, for [D-41](decisions/D-41-software-occlusion.md). Its page is `tests/pages/occlusion-cost.html`.
- The page draws a city over the whole window. It has 64 buildings that block the view, and 3,000 spheres and 20,000 boxes along the streets. A camera flies down one street. The render scale is fixed at 1 and the governor is off.
- After 2 seconds of play, the page measures 2 seconds with the culling off and 2 with it on, three times each. Heat then slows both sides alike.
- It reports the medians of each side's figures. They are the busiest thread's CPU time per frame and all threads' together, and the sketch worker's time with its culling step. Then come the render worker's time, the job workers' time together and the GPU time where the browser has a timer. Last come the frame interval, and the entries that the frame drew and that the culling hid.
- The culling saves when the render worker's time and the GPU's time fall by more than the job workers' and the sketch worker's time grows.
- Run it on the phone and the iPad: `bun tests/real-browsers.ts --plan occlusion --android chrome --lan ipad-safari`. Turn on Limit Frame Rate on the iPad first, and start the phone cool. The page takes `?rounds=` and `?seconds=` to time one load by hand.

## The S6 occlusion plan

- The `occlusion-s6` plan is T-36. It measures what software occlusion culling saves and costs in S6, the city, on WebGL2. It also checks that the culling never hides what shows. [D-22](decisions/D-22-occlusion-presets.md#software-occlusion-culling-on-webgl2) gives the method and the threshold, and holds the results.
- It loads S6's page from the benchmark pages' production build with `?occlusion-turns`. It makes 6 loads: the Low, Medium and High presets, each with the buffer at 256 x 144 and at 384 x 216. Each forces WebGL2 and turns the governor off.
- Each load waits for the whole city. Then it measures the culling off and on in 4 rounds of 10 seconds a side. Then it reads frames back at 24 stops along the route, to find objects wrongly hidden at rest. Last, it reads frames back at 24 points while the camera jumps a short way in every frame, to find objects late in motion. A load takes about 4 to 5 minutes on a phone. `--seconds` changes each side's seconds.
- The runner prints a table per device. It gives the hidden share, the added CPU time and the render worker's and the GPU's saved time. It also gives the frame interval with the culling off and on, and both popping figures. They are the stops wrongly hidden at rest, and the frames late in motion. It saves the frames of stops wrongly hidden at rest and of points late in motion under `frames/occlusion-s6-<preset>-<buffer>` in the run's folder.
- Run it on the phone and the iPad: `bun tests/real-browsers.ts --plan occlusion-s6 --android chrome --lan ipad-safari`, and on the cloud phones with `--cloud bsgalaxys25-chrome,bspixel9-chrome`. Turn on Limit Frame Rate on the iPad first, and start each device cool.

## The GPU occlusion plan

- The `gpu-occlusion` plan measures what GPU occlusion culling saves and costs on WebGPU, for [D-22](decisions/D-22-occlusion-presets.md). Its page (`tests/pages/gpu-occlusion.html`) draws the room scene: a room whose walls, its occluders, hide most of a field of detailed spheres.
- First it turns the camera through six views, a quarter turn or more each, with culling off and then on. It counts the pixels where the frames differ. Every view must match.
- Then the scene fills the window at the High preset, with the render scale fixed at 1 and the governor off. The page measures 4 seconds with culling off and 4 with it on, three times each, each in a new engine. It reports the medians of each side's GPU time, frame interval and CPU time per frame. It also reports the GPU time of each pass and the share of the spheres that the walls hide.
- Run it on the iPad: `bun tests/real-browsers.ts --plan gpu-occlusion --lan ipad-safari`. Turn on Limit Frame Rate first, and start cool. The S24+ has no WebGPU, so it has no figure.

## The jitter plan

- The `jitter` plan runs the large-world jitter check on each GPU path: 2 pages. [Image tests](image-tests.md#large-world-jitter) says what the page measures, and [D-80](decisions/D-80-large-world-jitter.md) records the results by device.
- Each page starts five engines, one after another, and takes a few seconds on a Mac. The runner saves each flight's first and last frames, and the figures, under the run's `frames/jitter-<path>/` folder. Its summary gives a table of each flight's figures.
- Run it on a Mac, the iPad and the phone: `bun tests/real-browsers.ts --plan jitter Safari`, then `bun tests/real-browsers.ts --plan jitter --allow-no-webgpu --android chrome --lan ipad-safari`. It times nothing, so heat and the display's rate do not matter.
- On BrowserStack Automate: `bun run devices:cloud --plan jitter --only <runners>`.

## The shimmer plan

- The `shimmer` plan measures how much the highlights of small shiny shapes flicker as the camera moves, for [D-79](decisions/D-79-lighting-defaults.md). Its page is `tests/pages/specular-shimmer.html`, on each GPU path.
- The plan runs 3 scenes on each GPU path: small low-poly spheres and rings, large smooth spheres, and spheres about 4 pixels across (`?scene=small`, `smooth` and `tiny`). The page moves the camera a quarter of a pixel per frame for 48 frames. It draws the same frames again at 4 times the width and height, averaged down. Those frames flicker far less, because each pixel holds the light of more of its area.
- The page's bump-mapped scene (`?scene=bumps`) stays out of the plan. Specular anti-aliasing never sees a normal map's detail, and at 4 times the size the map's finer level flickers more than the frames it checks.
- It reports the flicker of both rows, their difference (the shimmer) and the mean error against the averaged row, in steps of 1/255. It times nothing, so the refresh rate does not matter.
- To compare the specular anti-aliasing kernel with another, build each variant of the lit template and run the plan on each build. Run it on the phones and the iPad: `bun tests/real-browsers.ts --plan shimmer --allow-no-webgpu --android chrome --lan ipad-safari`, or with `bun run devices:cloud` on the cloud phones.

## The animation plan

- The `animation` plan times the core's animation step on the job workers, for [D-26](decisions/D-26-animation-clips.md). The page (`tests/pages/animation.html`) draws nothing. It runs the core on its own thread, as the sketch worker does, and starts its own job workers.
- The crowd is generated: each character has 48 joints in five chains, and two clips. One clip has keys every thirtieth of a second for one second, the other every 24th for 0.75 s. Each frame, every character blends both clips at its own times, with weights of 0.6 and 0.4.
- Each frame starts in a `requestAnimationFrame` callback and wakes the job workers, as the engine's frame does. After 60 frames of warm-up, the page times 240 frames. It reports the step's median, 90th percentile and mean on its own thread, and the job workers' busy time per frame, added up. It also checks that every skinning matrix is finite and that two characters got different poses.
- The plan runs a crowd of 100 and one of 500 with the default job worker count. The run's summary gives a row for each.
- Run it on the phone and the iPad: `bun tests/real-browsers.ts --plan animation --android chrome --lan ipad-safari`. Start the phone cool. The page takes `?characters=`, `?joints=`, `?jobs=`, `?frames=` and `?warmup=`.
- The browser tests run the page with a small crowd (`tests/image/animation.spec.ts`). The native benchmark of the same step is `bench_animation_crowd` in `crates/null3d-core/tests/bench.rs`.

## The governor plan

- The `governor` plan runs the quality governor's stress test (`tests/pages/governor.html`) in two stages on each GPU path. The browser tests run the same page (`tests/image/governor.spec.ts`).
- The walk forces every live step down and back up. The sketch spins its thread for two frame budgets in each frame, a load that no setting lightens. The governor lowers the render scale from 1 to 0.9 first. Then the far cascades go from every 4th frame to every 8th, and the shadow filter from 5 to 3. After the load stops, it takes each step back up. The page captures a frame after each step and compares it with the first in blocks of 16 pixels. It also measures the frames all along: no frame may stick, and no pipeline may build.
- The hold shows the governor holding a target under stress. A plane in front of the camera runs a loop for each pixel, so the GPU's work follows the render scale. With the governor off, the page grows the loop until the GPU draws under 75% of the target. With the governor on, the render scale must bring the rate back: 70% of the last 15 seconds must hold 90% of the target. One failed step up costs about two seconds, which the share allows.
- Run it on the phone and the iPad: `bun tests/real-browsers.ts --plan governor --allow-no-webgpu --android chrome --lan ipad-safari`. Each stage takes about a minute. `?work=` fixes the hold's load, and the engine's `?fps=30` lowers the target. CI skips both stages: its software GPU takes 300 to 400 ms for some frames of the scene without a load.
- Run it with drawing on the page's thread too, where Safari's frame callbacks slow with the GPU: `bun tests/real-browsers.ts --plan governor --switches render=main --lan ipad-safari`, and `Safari` in place of `--lan ipad-safari` on a Mac. Each measurement's refresh rate must stay at the display's.
- The cost of the page thread's checks of the display: S4 on the warm iPad at Medium with the governor off. The checks are on and off in turn. There the frames run under 90% of the display rate, so the checks run. Warm the iPad first, then run each command twice, in the order A, B, A, B:
  - A: `bun tests/real-browsers.ts --plan bench --lan ipad-safari --scenes s4 --pages null3d-webgpu,null3d-webgl2 --runs 3 --switches 'render=main&preset=medium&governor=off'`
  - B: the same with `--switches 'render=main&preset=medium&governor=off&display-check=off'`
  - Compare the presented frame rates of A and B on each GPU path. Each run's refresh rate must stay at 60 Hz in A. [D-416](decisions/D-416-governor-thresholds.md) gives the expected cost.

## The tab memory plan

- The `tab-memory` plan finds how much memory one tab can use, for [D-12](decisions/D-12-memory-budgets.md). The page (`tests/pages/tab-memory.html`) grows one kind of memory in steps of 32 MiB until something gives. It grows GPU textures or GPU buffers on one GPU path, or a shared WebAssembly memory.
- Each step allocates textures of 2048 x 2048 texels or buffers of 16 MiB. It fills every byte with data that does not compress, and waits until the GPU has taken it. The WebAssembly memory grows and fills its new pages.
- Growth ends when the browser closes the tab, refuses an allocation or takes the GPU away. It also ends when a step gives no answer for a minute. On a desktop it ends at a cap of 8 GiB, and at 4 GiB for WebAssembly memory.
- The plan grows textures, then buffers, on WebGPU, then on WebGL2, then WebAssembly memory. `--runs 2` repeats it. The run's summary gives each growth's last MiB that lived and how it ended, and the lowest point at which each kind failed.
- Each page of the plan may end the tab. On the phone, the runner tool opens a new runner page after each dead tab, so the phone runs it unattended: `bun tests/real-browsers.ts --plan tab-memory --allow-no-webgpu --android chrome`.
- On the iPad, only Safari can reload a runner page that a crash closed, and it stops after crashes close together. So the iPad runs the plan only while someone is at it, never in a queue of unattended runs. The runner tool refuses the plan on `--lan` devices without `--attended`: `bun tests/real-browsers.ts --plan tab-memory --lan ipad-safari --attended`. Start from a Safari that was quit and opened again. When Safari shows its error page instead of the runner page, reload the tab. After the run, quit Safari and open the runner page again, before any other run on the iPad.
- `?step=` and `?most=` change the step and the cap, in MiB, for a run by hand.

## The soak plan

- The `soak` plan closes T-24. First the scene page acts out a GPU loss in each thread mode on each GPU path. The engine must draw the whole scene again on a new device, match the scene's references, and count one loss.
- Then S4 plays for 30 minutes on each GPU path, from the benchmark pages' production build. The `--minutes` option changes the length. The `--scenes` option names other scenes, such as `--scenes s5,s6` for M2's gate. The page measures the engine once a minute, and stops early when the engine fails.
- The run's summary gives each soak's scene and preset. A soak sets no preset, so the device's own check picks it. The summary gives the frame rate of each preset that the check tried. It gives the GPU losses that the engine recovered from, and in which minutes. It also gives the median and lowest frame rate of a minute, and the growth of the WebAssembly memory. A recovered loss is a finding; an engine failure, or a minute with no frames, fails the page.
- The iPad runs it with `bun tests/real-browsers.ts --plan soak --lan ipad-safari`. Turn on Limit Frame Rate, and keep the iPad's screen from locking.
- In run 20261002-173220-soak, Safari 26.6 on the iPad passed all 12 pages. The engine came back from the acted-out loss in each of the ten thread modes and paths. In 30 minutes of S4 on each path, the GPU was never lost, the engine never failed, and the WebAssembly memory did not grow. The preset check chose Low on both paths.
- In that run, WebGPU held 60 frames per second for 3 minutes. Then the GPU time per frame rose from 9.4 ms to about 14 ms. The rate settled at 55.5, likely as the iPad grew warm. WebGL2 held 31.5 frames per second all through.

## The warm-up time plan

- The `warm-up-time` plan closes T-26, for [D-13](decisions/D-13-shader-variants.md) and the loading screens guide. The page (`tests/pages/warm-up-time.html`) starts a sketch on a canvas that fills the window, at the preset that the engine chooses.
- Each load reports its pipeline wait: the warm-up, `load.warmUpMs`, plus the first draw, `load.firstDrawMs`. Where the browser cannot compile WebGL2 programs in the background, the warm-up is about 0 and the first draw waits for the compiles. Each load also reports the time from `createEngine` until the GPU finished the first frame, from the engine's own record, and the time until `createEngine` resolved. On a first visit, `createEngine` waits for the [calibration](../docs/concepts/quality-presets.md#the-calibration), which runs after the first frame. On a repeat visit, and where the scene names later work, it resolves after the setup. The iPad still owes a first-visit run of this timing; D-13's iPad figures are from before it.
- The plan loads each benchmark scene at its own count and each demo, on each GPU path. The first two loads are first visits. They take `?shaders=fresh`, which gives each shader's text a new comment, so the browser cannot reuse programs that it compiled before. They also take `?check=fresh`, so the preset check measures again. Then two loads take the shaders as they ship and the preset check's stored result, as repeat visits do. The last of them reuses what the browser compiled for the first.
- A fresh comment stops the browser's cache of compiled programs, which keys on the shader's text. A GPU driver may still keep compiled code of its own.
- The phone runs it with `bun tests/real-browsers.ts --plan warm-up-time --allow-no-webgpu --android chrome`, and the iPad with `--lan ipad-safari`.
- D-13 holds the plan's results (runs 20261002-183327-warm-up-time and 20261002-183848-warm-up-time). Those runs measured the check before play. On the iPad, the time until `createEngine` resolves is then mostly the preset check, about 1 s for each preset that it measures. The check runs after the first frame, so it does not hold the first frame back. D-13's "Shown" figures give when `createEngine` resolved, so they include the check. The S24+ starts at Low, which skips the check. With [D-17](decisions/D-17-stored-preset-check.md), repeat visits take the check's stored result instead.

## The object growth plan

- The `object-growth` plan times the growths of the scene's object tables on a device, for [D-103](decisions/D-103-growing-object-tables.md). It loads the timing mode of the object growth page, `tests/pages/object-growth.html?timing`, three times on each GPU path, the paths in turns. `--runs` changes the number of loads.
- Each load first measures the engine memory of a scene of one object after its first frame. It does so with the default start of room for 1,023 objects, then with room for 16,383. Then an engine with the default start creates 50,000 groups in two frames and times each create call. The calls that make 1,024, 2,048 and each later power of two objects grow the tables, up to room for 65,535.
- A load fails when the engine failed, or when the growths did not double the room from the default start. It also fails when a growth has no time, or when the default start took no less memory than room for 16,383 objects.
- The summary gives D-103's tables: each growth's lowest to highest time over the loads that passed, and the engine memory of each start. The page also reports each frame's median create call, which the summary leaves out. Browsers round `performance.now()` to 5 µs or more, so the median reads 0. The growths take 0.05 ms or more on a Mac, so the rounding leaves them readable.
- It times create calls on the page's own thread, not frames, so the display's rate does not change its figures. Start the device cool all the same, since a hot device copies memory more slowly.
- On BrowserStack Automate: `bun run devices:cloud --plan object-growth --only <runners>`. In Chrome on a Mac: `bun tests/real-browsers.ts --plan object-growth "Google Chrome"`, with a Mac's load below 8.

## Plans without a section

Each line comes from the comment above the plan's function in `tests/lib/plans.ts`.

- `record`: the recording page records a session with the keyboard, a touch and one long frame, and publishes the file. The test `tests/image/recording-replay.spec.ts` replays the file on the computer and reads the run's result.
- `reflection-motion`: the ocean's pages time the water's reflection while the camera moves, against the same page held still. At Low the reflection draws every second frame at rest and every frame in motion, so the pair prices that draw.
- `ao-calls` and `ao-calls-sync`: the `ao` plan's pages with the call profile of the thread that draws (`gltiming`), and with `gl-timing=sync` as well, for a run that diagnoses the cost.
- `fills-cost`: one more directional light on each GPU path. The page times one fewer fill light and the next one in turns, at counts of 2 to 4. [D-270](decisions/D-270-multiple-directional-lights.md) records the figures.
- `cluster-cost`: a tree of cluster patches. The cluster-cost page's heightfield is timed at three camera distances on one GPU path. The figures show the saving that coarse patches make and the cost of the pass that picks them. [D-213](decisions/D-213-cluster-levels.md) records the results.
- `lod-cost`: what the levels of a dense forest save. The lod-cost page draws 40,000 pines of four levels each, at Low and High. It times every tree at its base mesh and at its own level in turns. The page also reports each side's memory. [D-137](decisions/D-137-lod-groups.md) records the results.
- `two-step`: the sharpening's sketch with `?two-step=report`, a page that logs the two-step pass's answers, the browser and the WebGL2 path's compile state. One page holds the image test's frame, and one plays live. A run names the browsers to compare. It times nothing.
- `history-cost`: a compute pass's history. The compute-state page runs a 256 by 256 pass of 40 steps a frame for three seconds, then three seconds with the pass off.
- `showroom-shadow`: the Showroom at Low four times, twice with Low's two cascades at 1024 and twice with Medium's three at 2048. The pair separates the shadow map's sampling from the rest of Low's frame.
- `wind-reader-cost`: one more texture read for each vertex of a flag and a water surface. Each reader draws with the wind field's read and without it, on every GPU path.
- `wind-stress`: a field of cards that reads the wind, at each preset on core WebGPU. The load is off, then on until the frame-budget governor steps, then off again. The page reports the governor's steps, the wind's settings, whether the cards still move, and the instance limit that its load had to fit. Nothing judges the figures.
- `vegetation-grass`: the grass on one hill at each preset that a GPU path draws, with and without the view cull and the far share. The page reports the GPU time, its passes where the device times them, the CPU time and the draw calls.
- `fading-leaves`: the fading-leaves page of the checks plan alone, for a change of the plants' shader.
- `webgpu-stall`: the pages for the bisect of the Creek stall on Apple WebGPU. Creek runs at Low, Medium and High on core WebGPU, and at Low in compatibility mode. Each page sets `target-fps=1`, `seconds=5` and `grown`. A page's time limit is 240 s, so a page that stalls ends its session sooner than a vegetation page does at 900 s.
- `hdr-cost`: what HDR color with FXAA costs a device in compatibility mode against the 8-bit path with MSAA, at Medium (D-499). Creek, the weighted transparency demo, the Island and the aurora each run three ways: with MSAA as the engine takes it, with MSAA held on the 8-bit path by `hdr=off`, and with FXAA. Each page sets `target-fps=1` and `seconds=8`, and reports the anti-aliasing mode that its frames drew with. The variants take turns in two rounds.
- `compare-bench`: the comparisons with three.js, one engine for each page at a fixed count. Every page runs twice, so the session's first, cold page does not decide a pair.
- `compare-effects`: the Battle scene with its effects off one at a time, to name the pass that costs the most on the device.

## Browser apps on a Mac

This section covers macOS, where the runner parks a browser app's window. On another system the runner opens an ordinary window.

- The runner opens browser apps in the background, so they take no focus from the person at a Mac. In Safari and Firefox, it then parks the runner page's window almost wholly past the main display's left edge. The window is 800 by 600 points. macOS keeps part of the title bar on the screen. So a strip of about 10 by 96 points shows in the bottom left corner. Should an app take focus all the same, the app in front before gets it back. CI opens the apps in front. `--front` does that on any Mac. macOS must let the terminal control each app (Privacy & Security, Automation). Without that, the window stays where the app put it, and the runner says so once.
- Parking is the only place that covers none of the person's work. A new window of an app in the background opens above every app's windows but the front app's. macOS lets no other process push it lower, and bringing the front app forward again does not move it. A small window in a corner of the screen sits on top of the person's other windows.
- Covered windows keep drawing. On a Mac, Safari 26.6 draws 57.5 to 60 frames per second on WebGL2 and WebGPU, its limit. It does so with its window in view, 85% covered or wholly covered by other apps' windows. Firefox 157 draws 120 in each case, the display's rate. Parked, Safari draws 60 and Firefox 120. The pages never report themselves hidden. The smoke plan passes 52 of 52 pages in each browser with the window parked.
- So the runner never hides a browser and never uses a second display. With Safari hidden, its page reports itself hidden and draws no frame. On a second display, a 1280 by 800 screen, Safari draws 30 frames per second, half the rate, which would spoil timed plans. macOS offers no supported way to send another app's window to a different desktop, and a window there would be hidden too.
- Timed plans park the window at its own size, since a page that fills the window draws fewer pixels in a small one. Parking changes no figure. S4 at Low ran 3 times on each GPU path, parked and in the background unparked. Both ways gave 60 frames per second and the same GPU time. The CPU time per frame was 0.22 and 0.24 ms on WebGPU, and 1.12 ms on WebGL2. Safari in front is faster on the CPU, though: 0.16 ms on WebGPU and 0.78 ms on WebGL2 in the same test. So Safari's CPU figures from runs with the app in front compare only with runs that pass `--front`.
- The tools that run Chrome in a window park it the same way: `bench:run`, `bench:allocation`, `bench:profile` and `readme-media`. Each page's window parks at its own size, as Playwright sized it for the page. DevTools moves the window, so macOS asks for no permission. CI leaves the window where Chrome puts it.
- Chrome's switch for a window's place cannot park a window, because Chrome moves each new window wholly onto a display. The tools still pass it, so each new window opens on the main display. Without it, Chrome sometimes opens windows on the second display and cuts them to fit that smaller screen. A window of 1402 by 880 points then becomes 1260 by 750.
- Chrome keeps drawing at full speed when parked. Its switches for covered and background windows stay on, as the browser's command line shows. A parked probe page draws 120.4 frames per second, the display's rate, and never reports itself hidden. The app in front keeps the focus, and the window stays parked.
- Parking changes no Chrome figure. S4 at Low (`preset=low&governor=off`) ran 3 times per GPU path, in view and parked, in turns. On a Mac's own 120 Hz screen, 3 sets in view and 3 parked all drew 120 frames per second. On WebGPU, the GPU time was 4.74 to 4.77 ms in view and 3.62 to 4.65 ms parked. The CPU time per frame was 0.09 to 0.10 ms in view and 0.10 to 0.12 ms parked. Single runs gave 0.08 to 0.13 ms both ways. On WebGL2, it was 0.21 to 0.32 ms in view and 0.22 to 0.27 ms parked. On the external 60 Hz screen alone, one set each way gave 60 frames per second, 0.12 ms on WebGPU and 0.20 ms on WebGL2.
- When the screens change during a run, macOS moves a parked window back onto a screen, as when a Mac's own screen turns off. The next page's window parks again.
- Never start a timing run at background priority. macOS runs a process started with `taskpolicy -b` at background priority, and each child inherits it. No call lifts it again: `taskpolicy -B -p` and `setpriority` report success and change nothing. Chrome started under it draws 5 to 11 frames per second, even in view, and fires its timers about 80 ms late.
- A timing run queued from inside a job at background priority reports the display at 5 to 11 Hz, against its 120. A job queue that runs builds at that priority does the same. The pages do little work, about 4 ms of GPU time and under 1 ms of CPU time per frame. Yet their frames come 100 or 200 ms apart. A WebGPU page that waits on the GPU queue can stop answering for 22 minutes.
- The priority alone causes it. One parked Chrome window draws 120 frames per second at normal priority, 11 under `taskpolicy -b`, and 120 again after. Parking and covering do not. A parked window draws 120 when another app's window covers its strip for 48 seconds, and when it is in view.
- `launchInWindow` in `tests/lib/app-window.ts`, `bench:startup` and `bench:soak` refuse to start at background priority, and say why. So do the tools that use `launchInWindow`: `bench:run`, `bench:gpu-check`, `bench:gpu-passes`, `bench:allocation`, `bench:profile` and `readme-media`. A unit test checks the guard's rule at any load. Three tests start a process at background priority and wait for it to refuse. They skip while the load is over the core count, and say so. Such a process then gets almost no time, and can print nothing in 30 s.
- A page build refuses to take the machine-wide page-build lock at background priority, and says why (`acquirePageBuildLock` in `tools/lib/build-cache.ts`). Its bundler inherits that priority, and every other page build waits for the lock. Such a build can hold the lock for 46 minutes while its bundler uses 38 s of processor time. The job queue runs page builds at normal priority, so the refusal stops only a build started inside a background job.
- To check a shell before a timing run, run `ps -o pri= -p $$` in it. It prints 4 at background priority, and 31 or near it at normal priority. Each timing tool also prints a line for each reading below the display's highest rate.
- A job queue that runs some work at background priority must start browser runs outside that work's process tree. launchd can do this. A job that a background process starts through `launchctl bootstrap`, with `ProcessType` set to `Interactive`, runs Chrome at 120 frames per second, with timers on time. A job queue with the optional dispatcher does this for each browser run that it gets from a background process.
- Keep a Mac's screen unlocked and its display awake during runs. Safari stops running pages while a Mac is locked, and the runner then waits until its deadline. Chrome started by Playwright keeps running. The runner keeps the display awake while it runs browser apps on a Mac, so the screen saver cannot lock the screen. A lock in the middle of a run fails the pages after it, each waiting for a first frame.
- When a page hangs the GPU, macOS resets it after about 15 s ("progress timeout"). That disturbs every app on a Mac, and fails other GPU tests that run at that moment. After each reset, Safari also loses new WebGL2 contexts on the page's site for a few minutes (E1405). So run a page that may hang the GPU, such as a hunt for a Safari GPU fault, only while the owner is away. Safari 26 hangs the GPU with indirect draws from one buffer in one render pass (WebKit bug 321876). The WebGPU backend works around it ([D-85](decisions/D-85-safari-indirect-arguments.md)).
- A runner page in a Mac app that sends nothing for its current page's timeout and 30 more seconds counts as stopped. The runner then prints a Mac's state: the screen lock, the memory pressure and the size of each web content process. It closes the quiet runner page in Safari, and opens a new one at the same page, so that page runs again. That page's result gets a note that says so.
- In CI, the runner cannot close the quiet runner page, because macOS asks for permission to control Safari. A quiet page can also still be running, hidden behind the new one. So each runner page claims its runner's results when it starts. The dev server refuses results from an older runner page, and that page then stops and closes its tab.
- A page where the runner page stops twice fails, and the next runner page starts after it. The runner replaces a runner page at most twice per run, and never on a tablet.
- When a page that may end its tab goes quiet, the runner records its last progress as its result. On the phone, Chrome and Brave then show their crash page in place of the runner page. So the runner opens a new runner page, which goes on with the next page. These new runner pages do not count against the two. On the phone, the runner never replaces a runner page that stopped on another page.
- Close a Safari tab that a test opened with AppleScript: tell Safari to close the tabs whose address holds `localhost:517`.
- CI's Safari runs on GitHub's macOS 26 machines. Safari 27.2 cannot draw the engine's images on their virtual GPU, as [Safari on CI's machines](#safari-on-cis-machines) says.
- Safari gets no WebGPU on GitHub's macOS machines, so the job passes `--allow-no-webgpu`, and the pages for WebGPU and compatibility mode count as skipped.
- CI runs the checks plan in Safari in shards, such as `real-browsers (Safari 1/6)`. CI's `build` job first runs `bun tools/build-wasm.ts --pages-only` on Linux, which builds what the test pages need. That is the two WebAssembly files, and the shader compiler that the dev server runs on the WGSL in test sketches. Each shard downloads them.
- These jobs run on each pull request to main, on a push to main whose files no pull request's run tested, in main's weekly run and in each run started by hand ([D-379](decisions/D-379-one-pull-request-per-piece-of-work.md)). Run `bun run test:real-browsers Safari Firefox` on a Mac before you push a change that Safari or Firefox may treat differently.
- The runner's `--shard <i>/<n>` runs one of n shards of a fixed plan. Each item stays with the items whose results its check compares with. Examples are the capabilities page's second load and an image test's first thread mode. The groups split by each page's expected time in the shard's browser. The longest group goes first, each to the shard with the least time so far. Each page's time comes from `tests/lib/page-seconds.json`, through `expectedSeconds` in `tests/lib/plans.ts`. That table holds Safari's median time of every page that takes 4 seconds or more, and the mean of the other pages. A page that the table does not hold yet takes the rules beside it, which name the slow pages of Safari. So does every page of a browser that the table leaves out. The rules alone model the shards poorly. In run 40046196327 they modeled Safari's shards at 2.0 to 9.4 minutes, where their pages took up to 12.6. With the table, the split models the shards within a few seconds of each other.
- The table's `runs` field names the CI runs that it holds. In run 40053442909, Safari's shards took a median of 492 s of pages against about 430 modeled. The minute between is each shard's dev server start and judging. One shard took 754 s on a slow machine, whose warm-up page alone took 79 s against a median of 7. Refresh the table with `bun tools/real-browser-times.ts --run <id>`, from a full CI run that passed, or several `--run` for their medians. Each real-browser job keeps its page times in its `real-browser-runs-*` artifact (`page-times.json`). Refresh it when the slowest shard on CI runs more than a minute past the others. Refresh it too after a change that moves many pages' times, such as a new shader set.
- A split by item count puts slow pages together. In run 38232767149, such a split gave one Safari shard two parts of the shaders page and the three.js instanced battle comparison. They took 138, 66 and 126 seconds, and the shard's pages took 13.4 minutes, against 8.3 to 9.5 in the other Safari shards. No page hung. So the shards split by expected time.
- Safari compiles a part of the shaders page much faster after another part in the same browser. The same 378 programs take 129 seconds as a shard's first part and 62 to 71 as its second. Third and later parts take 28 to 46. So each shard that holds a part pays for one slow first part. The parts spread over the shards like every other item.
- The checks plan splits the shaders page's builds into sets. The base set holds every build without the coat and sheen bit, and the coat set holds every build with it. The coat sample holds the builds that pair it only with the most common bits. These are shadows, row values, masks, normal maps' tangents, tone mapping, the draw index and half precision. That is 192 programs. Each set splits into parts of at most 350 programs. The default, `--shaders all`, compiles the base, first-use and coat sets. The switch `--shaders sampled` compiles the `sampled` set: the base set with the coat sample and the first-use sample, in one set of parts. The smoke plan uses the sampled set, since cloud devices compile slowly.
- CI's Safari compiles a third choice, `--shaders cover` ([D-523](decisions/D-523-ci-draws-each-fault-once.md)). For each shader and each of its pipelines, it holds every permutation bit, every pair of bits in each way that a build has them (both, one without the other, neither), every three bits that a build has together, and the build with the most bits. That is 529 of the 128,590 programs, in 6 parts that download 18 to 36 MB each. It compiles no WGSL, since Safari has no WebGPU on CI's machines. `coverOf` in `tests/pages/lib/shader-list.ts` makes the choice from the builds' names, so a new shader, variant or bit joins it with no list to edit.
- The runner writes the cover's parts to `target/shader-cover.json`, and the dev server gives each page its own. A page then downloads only the modules that hold its programs. To open one by hand, first run `bun --conditions=null3d-source tests/lib/shader-cover.ts`, which prints the count of parts. Then open `shaders.html?set=cover&part=1&parts=<count>`.
- CI's Safari also draws fewer pictures, by `--pictures cover`: one WebGL2 picture for each scene of the test pages and each set of its switches, 306 in all. `pictureCover` in `tests/lib/images.ts` picks them from the image test manifest. It leaves out later thread modes and tests that borrow a reference, since Chrome proves those, and the demos' and benchmark scenes. A run on a Mac or a device draws every picture and compiles every build unless you pass the two options.
- The sampled set exists because the coat and sheen bit joins every other bit of the lit templates. That bit alone takes the GLSL programs from 3,404 to 5,996 ([D-147](decisions/D-147-clearcoat-and-sheen.md)). A WebKit fault in a rare pair can still slip through until a device sitting runs the whole checks plan in Safari. The next material bit that joins every other bit needs the same choice.
- A Safari shard prints nothing until it opens its first page. So a silent shard may be working, not hung, and its log then holds no page line at all. The job's limit is 20 minutes.
- A browser without `WEBGL_multi_draw` cannot compile the builds that read the draw index, so the shaders page skips every one of them and names the extension in its result. The draw index is one of the device bits, so a module of the shader build holds only builds that need it, and a part of a set can hold nothing else. That part then compiles no program. Firefox lacks the extension. In run 38763683279, its `shaders-coat-11` reported 348 skipped programs, all for the missing extension, and 0 compiled. So the judge in `tests/lib/plans.ts` passes a part that compiled no program where every program it held was skipped for that reason, and notes why. A part that held nothing at all, and a part whose programs the device could compile but the page did not, still fail. The page and the judge read the extension's name and the reason from one place, `tests/pages/lib/shader-list.ts`.
- Retune `expectedSeconds` when a Safari shard's pages take much longer than its model. A failed shard's artifact holds the run's results; the gap between the times of two results is the later page's time.
- CI runs Safari in 6 shards, each with about 5.4 minutes of pages by their usual times. The job stops at 20 minutes. The slowest machine measured took 2.64 times its pages' usual time, which with 1.5 minutes of setup makes about 16 minutes, and leaves room for a runner page that goes quiet ([D-523](decisions/D-523-ci-draws-each-fault-once.md)). The organization's Enterprise plan runs up to 50 macOS jobs at once, so a full run's Safari shards start together ([D-194](decisions/D-194-ci-jobs-in-parallel-on-enterprise.md)). Only Safari's shards and the benchmark workflow's shards use macOS. A unit test in `tests/lib/runs.test.ts` reads the shard count and the limit from the workflow. It fails when a Safari shard would pass the limit on that slowest machine, at about 7 minutes of pages. When that test fails, add a shard to the job's list and to its count, or make Safari's pages faster.
- In run 40056066922, with 36 shards of about 5.6 minutes, the Safari shards took 272 to 533 seconds of tests, around a mean of 394. The machines' speed made most of that spread. In the slowest shards, both shader pages ran 30 to 45% over their measured times, and in the fastest, 15 to 25% under. One page, the frame-destroyed restarts, waited 118 seconds for Safari to free the memory of removed frames. Its whole test usually takes 27 seconds. A better split cannot remove machine speed, but smaller shards cut what it costs. The shards start when the build job ends, about 9 minutes into a full run, and need nothing from the load pages job.
- A runner page that sends nothing for a page's time limit and 30 seconds counts as stopped. The runner tool then opens a new runner page at that page. The runner page writes a heartbeat every 20 seconds, so a stop shows long before that limit ends. Waiting out the limit is slow. In full run 40070413493, a Safari runner page stopped on the shaders page's part 55. The tool waited out the limit of 235 s and opened a new runner page, and the part took 405 s where it takes 85. That made its shard the run's slowest. A limit nearer the heartbeat finds such a stop sooner, but a test page that holds the main thread delays the heartbeat too. So each shard prints its runner pages' longest silence that ended with a write, and the page it fell on. CI passes `--quiet-cap 90`: a runner page that sends nothing for 90 s on a page counts as stopped, whatever the page's limit. A page with a quiet time of its own keeps it, and runs without the switch keep every limit, on phones and tablets among them. In full run 40072668205, the longest silences of Safari's shards had a median of 21 s. The longest was 36 s, on a shaders part. Shaders pages hold the main thread longest, and in Firefox they ran 29 to 32 s. A stop that the cap finds too soon only runs that page again on a new runner page. Raise the cap when a shard's longest silence passes 60 s.
- A runner page that the cap stops three times ends its browser's turn, and every later page reads "no result". In run 46297206692, Firefox shard 24 went quiet on three shader pages in a row: `shaders-61`, `shaders-first-use-35` and `shaders-coat-29`. Each of the first two passed when a new runner page ran it again. They compiled their programs in about 30 s, and the longest silence on a page that finished was 68 s.
- The heartbeat was late on its way to the server. The runner page stamped the last one at 19:01:15, and the dev server wrote it at 19:02:39. A shader page asks for about 700 generated modules at once. A browser sends only a few requests to one server at a time, so the heartbeat waited behind the queued modules.
- The tool counts a page as getting on only when its trail grows, and a shader page noted nothing while it downloaded.
- The modules were also five times their size. The dev server wrote a full source map into each answer of a module that has none, with the whole source inside it. Before shard 11's first engine page, its shader pages took 1,491 MB (trial run 46283984937).
- On a healthy machine, each shader page's 266 to 552 MB arrived in 4 to 7 s. No log of the stopped run times its download. Its first runner page went 90 s without a step. The download is the one phase that notes none, so it most likely took that long.
- The machine was not slow at compiling. It took 29.6 and 31.3 s, and the job's second attempt, which passed, took 60.9 and 79.1 s. The dev server's work on first requests fits better. In shard 11, the first answers of the generated modules took 101 s of server time with the maps, and 32 s without them.
- So the dev server serves the engine's generated modules without a source map (`tools/lib/generated-modules.ts`). A 1.68 MB shader module's answer fell from 8.95 MB to 1.68 MB. A 1.72 MB table of shared paragraphs fell from 9.22 MB to 1.72 MB, and other modules keep their maps. Vite keeps a transform's map only when the transform changed the code, so the plugin adds a final line break.
- The runner page posts its heartbeats and results at high priority, ahead of queued downloads. The shaders page notes every 10 s how many files have arrived, while that count grows (`noteDownloads` in `tests/pages/lib/result.ts`).
- The runner's own server keeps no browser copies ([Image tests](image-tests.md#modules-that-reach-firefox-broken)). So a shader page that a new runner page runs again downloads every module in full again, and the smaller answers keep that rerun short. The stopped run predates that server setting, and the runs with it had no quiet runner page.
- Such a stop is rare. A scan of 18 runs found two, both on shader pages. The other was run 46246991330's Firefox shard 26, quiet on `shaders-coat-43`, whose page passed when a new runner page ran it. Its shard's longest silence was 71.8 s.
- Both stops passed the 60 s mark of the rule above. The cap stays at 90 s, because the delay behind both was most likely the download that this change shrinks.
- In 475 Firefox jobs of other recent runs, no runner page went quiet. Their longest silences had a median of 28.4 s, a 99th percentile of 33.4 s and a maximum of 39.2 s. Nearly all fell on shader pages.
- Main's benchmark run also takes macOS machines, as [Benchmarks](benchmarks.md#the-benchmark-job-in-ci) says. A CI run's Safari shards can then wait for them, which costs the run time but not the jobs' time. With 6 Safari shards in each full run, several runs and the benchmark fit under the cap of 50 macOS jobs.

### CI has no Firefox

CI once ran the checks plan in Firefox on Linux, in 68 jobs that took about 410 of a run's machine minutes. It does not any more ([D-523](decisions/D-523-ci-draws-each-fault-once.md)).

- Every picture that Firefox drew there is a WebGL2 picture that CI's Chrome draws too. Firefox drew it with a software renderer, and Chrome draws it with SwiftShader.
- The one shader fault that a Firefox job reported, in local exposure, showed in Chrome's own WebGL2 pictures as well. Someone had accepted those pictures as references. The check of the stored references compares the software set with the real-GPU set, so it finds a wrong accepted picture with no browser ([Image tests](image-tests.md#references)).
- Unit tests and Chrome tests that act out a fault guard the other Firefox faults: a worker script that does not load, a browser without `Atomics.waitAsync`, and a moved port whose channel nobody keeps.

The engine supports Firefox, and the runner still drives it. A person runs it on a Mac, on a real GPU and with WebGPU, which CI's machines never gave it:

- Before each release, as [Releases](releases.md#making-a-release) says.
- After a change to the workers, their ports and messages, the loading of modules, or the code that makes and keeps a WebGL2 context.

Run `bun run test:real-browsers Firefox`. A page fails there with a real fault or one of the known ones in [Image tests](image-tests.md) and [Driver bug reports](driver-bugs.md). The pictures that name Firefox in the manifest's `without` are reported as skipped.

### Safari on CI's machines

- GitHub's macOS image 20261028 moved Safari from 26.6.1 to 27.2 on every macOS 15 machine. Image 20261102 did the same on a share of the macOS 26 machines. Full run 39064752033 passed every Safari page. On the 27.2 machines, each Safari job then failed 10 to 40 pages.
- Safari 27.2's image buffers fail on these machines' paravirtual GPU. A bare page with no engine code shows it, on the page and in a worker alike (run 41987438779, from a throwaway branch):
  - `OffscreenCanvas.convertToBlob` throws EncodingError, and `canvas.toBlob` gives null.
  - `createImageBitmap` of a canvas throws "Cannot create ImageBitmap from canvas that can't be rendered", and `getImageData` throws InvalidStateError.
  - An ImageBitmap made from a file or from pixels uploads to WebGL2 as 0,0,0,0. Posted to a worker, it arrives as null.
  - A worker's WebGL2 canvas gets 3 frame callbacks in 3 seconds. Safari 26.6.2 on the same machines gets about 100.
- The engine's pages fail the same way. Textures and models draw without their images. E1404 ("image is not an Object") names the null image, and E1405 the failed encode. `engine.capture()` fails with E1414. The pages that count frames time out. The GPU also resets now and then, which loses contexts with E1302. The job's artifact keeps a `gpuRestart` report of each reset.
- The fault is the machines', not Safari 27's. Safari 27.0 on a real iPhone 18 Pro (BrowserStack) passed 11 of these pages. They cover textures, the texture API, canvas textures, spot maps, sprites, capture, the engine page, stats and warm-up. Safari 26.6.2 on the macOS 26 machines passes them too (run 41988388727). No WebKit or runner image report names the fault yet. Runner images issue 14836 reports other Metal faults of the same paravirtual GPU.
- One Safari switch brings the 2D canvas back on those machines: `WebKitPreferences.canvasUsesAcceleratedDrawing`, set to false with `defaults write com.apple.Safari`. Nothing found fixes the ImageBitmap upload, the post or the worker's frames. These switches changed nothing: the GPU process for canvas, for WebGL and for DOM drawing, ANGLE's Metal backend, accelerated compositing and lossless IOSurface compression. Runs 41991558511, 41991981871 and 41992139651 tried them, from a throwaway branch. The engine cannot work around the fault either: every way to an image's pixels in that browser goes through the faulty buffers.
- So CI's Safari runs on the macOS 26 machines, where most machines still have Safari 26.6.2. Its jobs pass `--allow-image-faults`. The capabilities page checks the browser's image buffers in three ways:
  - a 2D canvas must read back one pixel that it drew;
  - WebGL2 must read back a red ImageBitmap as red;
  - an ImageBitmap posted to a worker must arrive whole.
- With the switch, a browser that fails any of them skips every page that draws. The shaders, isolation and capabilities pages still run. The summary line names the faults. In CI, a warning on the run's page also names the shard that skipped its pages.
- Never pass `--allow-image-faults` for a real device. There such a fault is a browser bug that users meet, and its pages must fail.
- Once every macOS 26 machine has Safari 27.2, CI's Safari tests only the shaders, until GitHub or Apple fixes the machines. The warnings on each run's page show it. The capabilities report in each Safari shard's artifact (`imageBufferFaults`) shows whether its machine has the fault.

## Android phone

The team's phone is a Galaxy S24+ (SM-S926B, Exynos 2400, Android 16). It runs only the checks that need its USB cable; cloud phones run the rest, as [Which device runs a check](#which-device-runs-a-check) says.

- Connect it by USB with USB debugging on, and trust a Mac. `bun run android` forwards the dev server's port to the phone. The runner opens each browser's runner page itself.
- For benchmarks, fix the display at 60 Hz: `adb shell settings put secure refresh_rate_mode 0` (Motion smoothness: Standard). A value of 1 gives adaptive rates up to 120 Hz, for the 120 Hz pass. Set brightness to manual, and keep the performance profile at Standard.
- Standard is a ceiling, not a fixed rate. Android still lowers the display to 24 Hz when the screen barely changes, as under the runner's report or on a still page. Every frame callback then comes 41.7 ms apart. A page whose check times frames must stay on screen. [A hidden canvas and the display's rate](implementation-notes.md#a-hidden-canvas-and-the-displays-rate) has the evidence. The runner's own reading of the rate had the same fault, as [A display whose refresh rate changes](#a-display-whose-refresh-rate-changes) says.
- To see the display's rate changes, read SurfaceFlinger's mode history: `adb shell dumpsys SurfaceFlinger | grep -E "ID=(17|20) "`. On the S24+ at full resolution, mode 17 is 60 Hz and mode 20 is 24 Hz. A Perfetto trace with the `android.surfaceflinger.frametimeline` data source and the `gfx` category shows the frames that each layer sent and Android's vote for each layer.
- Heat decides phone results. Within two minutes of S1 at phone scale, Samsung's heat manager reaches throttle level 2 (`adb shell getprop sys.siop.level`). Its fastest cores then run at about half speed. The caps lift after a few minutes of rest.
- Start each browser's run cool: throttle level 0 and a skin temperature of at most about 37 °C (`adb shell dumpsys thermalservice`). The core speed caps are in `/sys/devices/system/cpu/cpu*/cpufreq/scaling_max_freq`. USB charging adds heat.
- During a run, the runner reads the phone's heat every 10 seconds: the temperatures, each core group's speed cap and Samsung's throttle level. Each result records the heat it ran in.
- Do not touch the phone during a run, because a tap can close the runner's tab. A runner page that goes quiet counts as stopped after its current page's timeout and 30 more seconds.
- Close stale pages through Chrome's debugging protocol: `adb forward tcp:5176 localabstract:chrome_devtools_remote` (the main checkout's debugging port: the dev server's port plus 3), then `Target.closeTarget` for each page on `localhost`.
- When Chrome's debugging socket does not answer, the request for its page list (`/json/list` on the forwarded port) hangs. Then stop both browsers, which ends the runner's stale pages: `adb shell am force-stop com.android.chrome` and `adb shell am force-stop com.brave.browser`.
- The `scale` plan finds phone scale: the largest S1 count at which three.js holds 30 frames per second. Run `bun tests/real-browsers.ts --plan scale --allow-no-webgpu --android chrome`. In Chrome 154, it is 300,000 from a cool start and 250,000 on a warm phone.
- `--scenes s5` searches S5's characters instead, and `--scenes s1,s5` searches both, one after the other. S5's search starts at 25 characters and doubles up to 3,200, where S1's starts at 1,000 objects. Each character skins about 5,000 vertices in every pass, so a phone carries far fewer of them than of S1's boxes. The runner then prints the bench plan's command for each scene, such as `--plan bench --scenes s5 --n 400`.

## iPad

The team's tablet is an iPad Pro 11-inch with 8 cores. Safari there reports a Mac user agent.

- The iPad reaches a Mac over HTTPS on the local network. `bun run dev-cert` makes the certificate. Copy its root certificate to the iPad, install the profile, and turn on full trust in Settings > General > About > Certificate Trust Settings.
- A runner page that sits on "starting" with nothing reaching a Mac usually means the iPad does not trust the server's certificate. Install the mkcert root and turn on full trust as above. The dev certificate in the cloud kit's folder is made by the same root, so it needs the same trust.
- `bun run dev` serves HTTPS on port 5174 under the machine's local network name by default. On macOS that name ends in `.local`; on Linux it is the plain host name. Set `NULL3D_LAN_HOST` to name the address that the device reaches when the default is wrong. A secure origin is what makes WebGPU, and so the High and Ultra presets, available. The command `NULL3D_HTTPS=0 bun run dev` opts out to plain HTTP on port 5173 for a loopback-only run. The dev server sends HTTPS over HTTP/1.1, because Safari on an iPad sometimes stops loading a worker's modules over HTTP/2. That failure looks like an engine start that never finishes. With `NULL3D_HTTP2=1`, the dev server serves HTTP/2 instead, for a browser that does not stall on it. Over HTTP/1.1 the browser sends six requests at once, and a dev page asks for 400 to 700 files.
- Each browser opens its own runner page: `https://<lan host>:5174/tests/pages/runner.html?listen&runner=ipad-safari` in Safari. The name must match the browser, or the page waits for another browser's runs. Pass `--lan ipad-safari` to the runner.
- For benchmarks, turn on Settings > Accessibility > Motion > Limit Frame Rate, which holds the display at 60 Hz.
- Safari there holds only a few shared memories at once. It holds 6 with the engine's default maximum of 1 GiB, 18 at 256 MiB and 3 at 4 GiB. A test that stops a worker inside a blocking wait leaks one until Safari quits. After such a test, quit Safari from the app switcher and open the runner page again.
- After a tab crash, Safari on the iPad can stay stuck until it is quit and opened again. It shows its own error page in place of the runner page, and no later run starts, as after the tab memory plan. Quit Safari from the app switcher after any run that crashes a tab, before the next run.
- Safari on the iPad keeps memory from earlier runs until it quits. So it may have run out of room for shared memory before a run begins. The run's first page then fails with "Out of memory", and every later page with E1109. One such checks run failed 433 of its 490 pages, and after a quit and a fresh start the same plan passed 490 of 490. A run that fails from its first page this way says nothing about the code. The runner ends such a run after a few pages, as [Guards on device runs](#guards-on-device-runs) explains.
- The engine ends its job workers' waits when its page goes away, as [the implementation notes](implementation-notes.md#threads-and-shared-memory) explain. So a page that leaves its engine running, such as the stats pages, does not keep its engine's memory once the runner removes its frame. The `frame-restarts-*` checks start more engines in frames than the iPad has room for, and remove each frame while its engine runs.
- Brave with Shields on reports 3 cores, where Safari reports 8, so the engine starts fewer job workers there.
- The iPad's scale at 60 Hz, in Safari 26.6: three.js's WebGPU renderer holds 30 frames per second up to 240,000 objects. Its WebGL renderer holds it up to 140,000.

### What the iPad says about the iPhone

The team has no iPhone, so the iPad stands in for Apple's phones. It proves some things and not others.

- Safari on the iPad and on the iPhone is one engine: WebKit, with the same WebGPU and WebGL2 code on Metal. So correctness and feature support carry over. So do Safari's faults, such as the waits of its WebGL2 path for the GPU and the late release of shared memory.
- Memory does not carry over. iPhones have less RAM, and their tabs die sooner. The iPad's tab dies at 2016 MiB of GPU textures. Safari also limits how many shared memories of 1 GiB a page can hold at once.
- Speed does not carry over. An iPhone has a smaller GPU, and it throttles earlier as it warms.
- The screen differs. An iPhone has a pixel ratio of 3, against the iPad's 2, and Pro models refresh at 120 Hz.
- An iPhone without iOS 26 has no WebGPU, so the engine draws with WebGL2 there.

So the iPad shows that the engine works on an iPhone. It does not show that the engine is fast enough there, or that it stays within the iPhone's memory. That needs an iPhone in the device runs, with a runner page of its own, such as `--lan iphone-safari`.

## Which device runs a check

The owner set these rules. [D-53](decisions/D-53-technique-defaults.md) records them as ruling 10.

Real-phone tests run on BrowserStack Automate's phones wherever they can do the job: `bun run devices:cloud`, one session at a time. The queue behind the session is never left empty while checks remain. As one run releases the slot, the next one starts, so no paid minute sits idle. The owner's Galaxy S24+ serves only the checks that need its USB cable, or a run that the owner asks for. Examples are the runs that log the phone's heat, `bench:startup --android` and `bench:profile --android`. So testing does not wait for someone to connect the phone.

No device tests Brave. It draws with Chrome's engine, so its results repeat Chrome's. `bun run devices` runs Chrome on the phone and Safari on the iPad only. No command example names Brave. The runner still knows Brave and its Shields, for a run that the owner asks for by name. No plan or gate needs it.

The S24+ has no WebGPU adapter, so every check of WebGPU on Android runs on a cloud phone. These go to BrowserStack's Galaxy S25 (Adreno 830) and Pixel 9 (Mali-G715). The Pixel 10 and 11 (PowerVR) join where a check names them. Each runs on WebGPU and with WebGL2 forced:

| Check | Why | Plan or page |
| --- | --- | --- |
| Shadow image tests on WebGPU | three.js turns off hardware shadow comparison on every Android browser, after wrong shadow results on Adreno phones with no error ([three.js PR #32548](https://github.com/mrdoob/three.js/pull/32548)). From Chrome 149, Dawn works around it on Qualcomm GPUs for the 2D and 2D-array depth textures that null3D uses. Run the S25 with Chrome 149 or later, and with an older Chrome if BrowserStack offers one ([D-53](decisions/D-53-technique-defaults.md) ruling 28) | The checks plan's `shadows*` tests |
| GPU occlusion culling, quiet and loaded, with its image check | Bevy blocks it for driver crashes on Adreno 730 and older, Mali drivers before r48, and the Pixel 10 and 11. Unity turns it off on Qualcomm GPUs for missing objects. Add those GPUs where BrowserStack offers them: a Snapdragon Galaxy S22, a Mali phone with a driver before r48 | The `gpu-occlusion` plan |
| Skinning, compute against the vertex shader | [D-20](decisions/D-20-webgpu-skinning.md) needs an Android WebGPU phone and S5 | The `skinning-webgpu` plan, S5 |
| MSAA 4x against FXAA | [D-556](decisions/D-556-fxaa-below-ultra.md) draws FXAA at every preset below Ultra. [D-498](decisions/D-498-msaa-on-low-phones.md) timed both modes at Low on three recent phones. No phone or tablet is timed at Medium and High. Run an older or weaker phone, and one whose WebGL2 has a GPU timer. Record whether Chrome draws WebGL2 through ANGLE on Vulkan, the only backend known to resolve MSAA in tile memory | The `antialias` and `antialias-presets` plans |
| Culling shader counters | Qualcomm, Arm and Apple advise adding per workgroup first; no phone timing is published | `bench:run --compare` pages |
| Driver faults | Mali may crash with MSAA unless all uniforms are in bind group 0. Some Adreno drivers treat `int` as medium precision: the Galaxy Tab A9 Plus (Adreno 619) kept 16 bits of whole numbers declared without `highp`, so the GLSL build declares each one `highp` ([implementation notes](implementation-notes.md#browser-faults)). The same tablet keeps the floats of a struct at half precision on WebGL2, whatever the shader declares, so the sky keeps its values within half precision's range ([Browser faults](implementation-notes.md#browser-faults)). Adreno on WebGL may crash with more than one directional shadow light. Adreno 830 ran a write behind a false check in the skinning shader on WebGPU, which the skinning pass page catches ([Browser faults](implementation-notes.md#browser-faults)). Adreno 830 on WebGL2 leaves the arrays empty in a struct copied out of a uniform block, which the GLSL build refuses ([Browser faults](implementation-notes.md#browser-faults)). On PowerVR, zeroed workgroup memory is unreliable, and mip sizes of depth textures whose size is not a power of two come out wrong | The checks plan with MSAA on; the shader library page's struct probe on WebGL2; S25 WebGL2 shadows with several cascades; the S25's environment image tests on WebGL2; the checks plan's `skin-pass-*` pages |

Compatibility mode on a real OpenGL ES driver runs on BrowserStack's Moto G71 5G (Adreno 619) and Galaxy M32 (Mali-G57), both on Android 11. Their adapters lack the core features, and ANGLE reports OpenGL ES 3.2 there. The Galaxy Tab A9 Plus offers core WebGPU in Chrome 152, so its compatibility mode pages force the mode on its Vulkan adapter, which offers more than an OpenGL ES one: the packed small float format draws there, as it does not on the two Android 11 phones. For the scene format on WebGL2, add a Valhall Mali phone older than the Mali-G710, such as the Pixel 6, if offered.

Four kinds of sitting serve the technique prototypes ([Technique review](technique-review.md#prototypes)). Each runs both sides of every comparison in turns, as the iPad needs.

1. A Mac with a quiet GPU, with no other Chrome running: occlusion culling, culling counters, prefilter cost, AO, bloom and skinning variants.
2. The iPad: AO at High and Medium, bloom, prefilter, upscaling, 16-bit cascades, the cascade blend, occlusion culling and skinning.
3. BrowserStack Automate's Android phones: the checks above, and the WebGL2 phone figures.
4. The S24+ over USB: the checks that need the cable.

A cloud session gives no control of heat or refresh rate. Treat its timings as guides, from comparisons run in turns in one session. Where a gate item needs heat control, such as the 10-minute showcase runs, the owner decides between the S24+ over USB and a cloud phone.

Every run on a device and browser goes into [the record of tested devices](tested-devices.md) as a file of its own. The file gives its date, plan, commit and result.

## M2's gate on devices

Each item of M2's exit gate that needs a phone or a tablet runs with one command. Start each device cool, with its display at 60 Hz. On the iPad, turn on Limit Frame Rate first. The S24+ runs over USB. Its cloud twin, the Galaxy S24, may stand in for it with `--cloud bsgalaxys24-chrome` in place of `--android chrome`, as the gate allows.

| Gate item | What it checks | Command |
| --- | --- | --- |
| 1. Showcase scenes | S4, S5 and S6 hold their target for 10 minutes, and their CPU time against their twins | `bun tests/real-browsers.ts --plan showcase --allow-no-webgpu --android chrome --lan ipad-safari` |
| 2. T-35 | Large-world jitter on each GPU path | `bun tests/real-browsers.ts --plan jitter --allow-no-webgpu --android chrome --lan ipad-safari` |
| 3. T-36 | Software occlusion culling in S6, with WebGL2 forced | `bun tests/real-browsers.ts --plan occlusion-s6 --android chrome --lan ipad-safari` |
| 4. Image tests | The whole checks plan on the iPad and the S24+ | `bun tests/real-browsers.ts --allow-no-webgpu --android chrome --lan ipad-safari` |
| 4. Image tests | The smoke plan, with M2's pages, on the cloud devices of tier A | `bun run devices:cloud --tier A` |
| 6. Soak | S5 and S6 for 30 minutes on each GPU path in Safari on the iPad | `bun tests/real-browsers.ts --plan soak --scenes s5,s6 --lan ipad-safari` |

- The S24+ and the iPad run side by side, each on its own plan. To run one device, leave the other's option out.
- Item 5's parity scenes and a Mac's own items run on a Mac with `bun run gate`. Safari and Firefox on a Mac run item 4 with `bun run test:real-browsers Safari Firefox`.
- Each command prints its run's entries for [the record of tested devices](tested-devices.md). Add them after each run.

## BrowserStack Live

[BrowserStack Live](https://www.browserstack.com/live) lends real phones, tablets and desktop browsers for live sessions. Each device opens the runner page over BrowserStack's tunnel to a Mac. The person picks the browser for each session.

- The team uses BrowserStack rather than TestingBot, whose device screens often do not load and whose sessions drop during runs. TestingBot's devices stay in [the record of tested devices](tested-devices.md).
- BrowserStack is not a lasting subscription. There are no nightly runs and no runs on each merge. Each tier below is a manual sitting, or one command while the team has [BrowserStack Automate](#browserstack-automate).
- The tiers name device models, systems and GPUs. If BrowserStack lapses, another cloud, a borrowed device or a new team device of the same kind stands in.
- The iPad and a Mac stay the timing devices. Phone timings come from BrowserStack Automate's phones where they can, as [Which device runs a check](#which-device-runs-a-check) says. Cloud timings are only a rough guide, because nobody controls the devices' heat or display settings.

### Set up a session

This setup is optional, and these steps cover macOS. BrowserStack Local also ships for Linux and Windows; use its own download page on those systems.

1. Download BrowserStackLocal for macOS from BrowserStack. Check its signature with `codesign -dv --verbose=2 BrowserStackLocal`. It must print `Authority=Developer ID Application: Browserstack Inc (YQ5FZQ855D)`.
2. Keep the access key in `~/.browserstack`, with `chmod 600`. Never paste the key into a chat, a log or a commit. Start the tunnel with `./BrowserStackLocal --key "$(cat ~/.browserstack)"`.
3. Serve HTTPS from a checkout of main: `NULL3D_PORT=3000 bun run dev`. HTTPS is the default and answers on port 3001. `NULL3D_HTTPS=0` would serve plain HTTP on port 3000, which a cloud device cannot use for WebGPU.
4. The certificate must name `bs-local.com`. `bun run dev-cert` makes one that does. The certificate lives in the checkout's `target/dev-cert`, which git does not keep, so a worktree has none of its own: run `bun run dev-cert` there, or copy `cert.pem` and `key.pem` from the main checkout's `target/dev-cert`. Without it the cloud run stops at `error: the server did not answer at https://localhost:<port>/tests/pages/index.html`, and the dev server names the missing folder.
5. In BrowserStack Live, pick the device and the browser. Turn on Self-Signed Certificate in the session's toolbar, so the device accepts the certificate. It does not work together with network throttling, so leave throttling off.
6. On the device, open `https://bs-local.com:3001/tests/pages/runner.html?listen&runner=<name>`. Type `bs-local.com` on every device. BrowserStack changes `localhost` to `bs-local.com` by itself in most browsers, but not in Chrome on iOS.
7. Start the run on a Mac with the same port and name: `NULL3D_PORT=3000 bun tests/real-browsers.ts --plan smoke --lan bsgalaxys25-samsung`.
8. End the session when the run ends, so the device does not keep pages running.

- Name each runner `bs<device>-<browser>`, such as `bsiphone17-safari`, `bsgalaxys25-samsung` or `bswin11-edge`. Write the device as one word. A device word that is also a browser word, as in `bs-moto-edge-50-chrome`, makes the runner expect Edge.
- The browser words are `safari`, `chrome`, `samsung`, `edge` and `firefox`. The runner warns when the page runs in another browser than its name says.
- Pass `--allow-no-webgpu` only where the tier's table expects no core WebGPU. On a device that should have it, a lost path must fail the run, as [GPU paths that a device lacks](#gpu-paths-that-a-device-lacks) explains.
- A session that drops leaves its results in place. Open a new session with the same runner name. The runner page starts at the first page without a result.
- After each run, add the run's file that the runner prints to [the record of tested devices](tested-devices.md). For a new folder, add BrowserStack's device name to the device fact in its README. Fill the GPU fact from the tables below where the browser hides the GPU.
- The runner marks a GPU name such as SwiftShader or Microsoft Basic Render Driver as a software renderer. That machine has no GPU, so its run tests the clear failure, not the GPU paths.

### What BrowserStack offers

These facts come from BrowserStack's [list of browsers and platforms](https://www.browserstack.com/list-of-browsers-and-platforms/live) and its [answer on mobile browsers](https://www.browserstack.com/support/faq/mobile/devices-amp-browsers/can-i-test-different-browsers-on-mobile-devices), read on 3 October 2026. <!-- outside date -->

- Android devices offer Chrome, Edge and Firefox. Samsung devices also offer Samsung Internet. Opera is not tested, by the owner's choice, and the runner records it as Chrome.
- iPhones and iPads offer Safari and Chrome. Every browser on iOS draws with WebKit, so Chrome there is only a check of the runner page.
- The phones run Android 10 to 17 and iOS 13 to 27. The newest are the Pixel 11 on Android 17, and the iPhone 18 Pro on iOS 27.
- The iPads include M-series models on iPadOS 26 and 27. The newest are the iPad Pro 13 2025 and the iPad Pro 11 2025, both with the M5.
- The desktops run Windows XP to 11 and macOS from Snow Leopard to Golden Gate. Windows and macOS offer Chrome, Edge and Firefox, in versions back to the 2010s. Safari comes with each macOS: 27 on Golden Gate, 26.4 on Tahoe and 18.4 on Sequoia.
- BrowserStack does not publish the desktops' GPUs. Its Windows 11 machines have none. Chrome 154 and Edge there name Microsoft Basic Render Driver, Windows' software renderer, and give no WebGPU adapter. Every WebGPU page fails with E1301, and the WebGL2 pages pass in software. Firefox gives no WebGL2 context either, and passes 2 of 51.
- So the device list runs Chrome and Edge on Windows with `--allow-no-webgpu`. Their WebGPU pages skip, and their runs test the WebGL2 path in software. Firefox on Windows is left out of the cloud runs, as it tests nothing there that Chrome's run does not. The cloud cannot test Intel, AMD or NVIDIA GPUs on Windows.

### What each GPU path needs

The tables say which GPU paths each device should offer. These rules come from [GPU tiers and backends](../docs/concepts/backends.md#the-three-tiers) and the browsers' notes.

- Core WebGPU: Chrome, Edge and Samsung Internet on Android 12 and later with Qualcomm Adreno or ARM Mali GPUs. Chrome also allows the Pixel 10's PowerVR GPU, with [known driver faults](https://github.com/playcanvas/engine/issues/8874). Safari 26 and later on iOS, iPadOS and macOS. Chrome and Edge on Windows and macOS with a GPU. Firefox on Windows, and on Apple silicon Macs.
- Compatibility mode only: Chrome on older GPUs whose adapter lacks core WebGPU's features, such as the Adreno 610. Also Chrome 146 and later on Android 10 and 11, where Arm's compiler refuses the engine's lit shaders, and the engine falls back to WebGL2 ([D-488](decisions/D-488-webgl2-after-refused-shader.md)).
- WebGL2 only: Samsung's Xclipse GPUs, older PowerVR GPUs and Firefox on Android. Also iOS 18, and Safari 18 on macOS.
- Not supported: Safari 17 and older ([D-64](decisions/D-64-minimum-browsers.md)). The engine refuses to start there with a clear start error.
- A clear failure: Safari before 16.4, Chrome before 91 and Firefox before 89 lack WebAssembly SIMD, so the engine stops with E1303. A browser without any GPU path stops with E1301.

### Time per device

- The smoke plan holds 215 items: 130 pages and 85 `shaders-sampled` parts. The shader parts take about 70 seconds each on an iPhone, 60 to 90 seconds on an iPad and the Galaxy S25, and about 29 seconds of GLSL compile plus the WGSL modules in Chrome on a Mac. The parts alone take 80 to 105 minutes.
- The other 130 pages take another 1 to 2 hours, because each loads its files through the tunnel. A full smoke therefore no longer fits one Automate session, which ends after two hours.
- Run the pages that define a class with `--only`: the capability, isolation, shader-library, upload, preset, warm-up, stats, KTX2 and restart pages, and a few image tests. Forty to fifty items take 20 to 30 minutes.
- Where only WebGL2 runs, the runner skips the pages for WebGPU and compatibility mode. A clear-failure check takes about 5 minutes.
- Add about 1 minute per session to open it and clear the certificate warning. Another browser on the same device needs a new session too.

### The age of a device

The owner's rule: "We support devices first sold in the last five years. Older devices may work, but we do not test them or promise that they work." So the tiers name no older phone or tablet ([GPU tiers and backends](../docs/concepts/backends.md#the-age-of-devices)).

The aim beside it is to support 90% of the devices first sold in those years, and the choice of the next device follows its share of the market. Decision record D-482, on the branch of the native app, holds the details.

The date that counts is the first sale in any country. Check the dates before each release, and take out a model that has passed the line. `tools/lib/device-models.ts` holds the date and its source for each model in the record of tested devices.

The next models to pass the line are the Galaxy Tab S8 in February 2027, the iPhone SE 2022 in March 2027, and the iPhone 14 in September 2027. <!-- outside date -->

### Tier A: each milestone's gate and each release

Tier A covers the devices with the most users, and the newest GPUs, systems and browsers. It takes about 2 hours 40 minutes.

| Device | System | Browser | GPU | Expected paths | Why | Minutes |
| --- | --- | --- | --- | --- | --- | --- |
| iPhone 17 | iOS 26 | Safari | Apple A19 | WebGPU, compatibility mode, WebGL2 | The most common new iPhone | 15 |
| iPhone 18 Pro | iOS 27 | Safari | Apple | WebGPU, compatibility mode, WebGL2 | The newest iPhone and the newest Safari | 15 |
| iPad Pro 13 2025 | iPadOS 26 | Safari | Apple M5 | WebGPU, compatibility mode, WebGL2 | The newest iPad | 8 |
| iPhone 16 | iOS 18 | Safari | Apple A18 | WebGL2 | The WebGL2 path on iPhones before iOS 26 | 10 |
| Galaxy S25 | Android 15 | Chrome | Adreno 830 | WebGPU, compatibility mode, WebGL2 | Qualcomm's current GPU line | 15 |
| Galaxy S25 | Android 15 | Samsung Internet | Adreno 830 | WebGPU, compatibility mode, WebGL2 | The default browser on Galaxy phones | 12 |
| Pixel 10 | Android 16 | Chrome | PowerVR DXT-48-1536 | WebGPU, compatibility mode, WebGL2 | PowerVR's new driver line, with known WebGPU faults | 15 |
| Pixel 9 | Android 17 | Chrome | Mali-G715 | WebGPU, compatibility mode, WebGL2 | ARM's Mali line on the newest Android | 15 |
| Redmi Note 12 4G | Android 13 | Chrome | Adreno 610 | Compatibility mode, WebGL2 | A mid-range phone with compatibility mode only | 12 |
| Windows 11 | Windows 11 | Chrome, newest | None on BrowserStack | WebGL2 in software; WebGPU with a GPU | The most common desktop | 12 |

- The Redmi Note 12 4G has the same chip and GPU as the Redmi Note 13 that TestingBot lent. Pass `--allow-no-webgpu` there and on the iPhone 16.
- BrowserStack's Windows machines have only a software renderer, as [What BrowserStack offers](#what-browserstack-offers) says. So the Windows row runs with `--allow-no-webgpu`, and its run checks WebGL2 in software and the clear failure of WebGPU pages.

### Tier B: each milestone

Tier B covers low memory, the other browser engines, more GPU lines and desktop Safari without WebGPU. It takes about 3 hours 30 minutes. Split it in two sittings if needed: the Apple devices and desktops, then the Android devices.

| Device | System | Browser | GPU | Expected paths | Why | Minutes |
| --- | --- | --- | --- | --- | --- | --- |
| iPad 10th | iPadOS 27 | Safari | Apple A14, 4 GB | WebGPU, compatibility mode, WebGL2 | WebGPU with little memory | 15 |
| iPhone 14 | iOS 18 | Safari | Apple A15, 6 GB | WebGL2 | The oldest supported Safari on iPhones, on the oldest iPhone that null3D tests. The owner ruled Safari 17 out ([D-64](decisions/D-64-minimum-browsers.md)) | 10 |
| iPhone 15 | iOS 26 | Safari | Apple A16, 6 GB | WebGPU, compatibility mode, WebGL2 | WebGPU on an older iPhone | 15 |
| iPhone 17 | iOS 26 | Chrome | Apple A19 | WebGPU, compatibility mode, WebGL2 | One iOS browser other than Safari, as a check of WebKit | 12 |
| Galaxy S24 | Android 16 | Chrome | Xclipse 940 or Adreno 750, by region | WebGL2 on Xclipse | Samsung's AMD-based GPU on the newest Android | 10 |
| Galaxy S25 | Android 15 | Edge | Adreno 830 | WebGPU, compatibility mode, WebGL2 | Edge on Android | 12 |
| Galaxy S25 | Android 15 | Firefox | Adreno 830 | WebGL2 | Firefox's own engine, Gecko, which has no WebGPU on Android | 10 |
| Galaxy A16 5G | Android 15 | Chrome | Mali-G68 MP2 or Mali-G57 MC2, 4 to 8 GB | WebGPU or compatibility mode | A low-end Mali with little memory | 15 |
| Pixel 7 | Android 13 | Chrome | Mali-G710 | WebGPU, compatibility mode, WebGL2 | The oldest Pixel that null3D tests | 15 |
| Galaxy Tab S11 | Android 16 | Chrome | Immortalis-G925 | WebGPU, compatibility mode, WebGL2 | An Android tablet with ARM's largest GPU | 15 |
| Galaxy Tab S8 | Android 12 | Chrome | Adreno 730 | WebGPU, compatibility mode, WebGL2 | The mid-range Android tablet, the nearest to the Galaxy Tab S9 FE that Automate lacks; the owner accepted mid-range Android tablets at Low, though slow | 12 |
| Pixel 11 | Android 17 | Chrome | PowerVR CXTP-48-1536 | Not known yet | The newest Pixel GPU, which Chrome's WebGPU list does not name | 15 |
| Windows 11 | Windows 11 | Edge, newest | None on BrowserStack | As Chrome in tier A | The default Windows browser | 12 |
| Windows 11 | Windows 11 | Firefox, newest | None on BrowserStack | WebGPU and WebGL2 with a GPU | Firefox's own WebGPU code on Windows. Not on Automate: without a GPU it gives no WebGL2 either | 12 |
| macOS Sequoia | macOS 15 | Safari 18.4 | Not published | WebGL2 | Desktop Safari without WebGPU | 8 |
| macOS Tahoe | macOS 26 | Safari 26.4 | Not published | WebGPU, compatibility mode, WebGL2 | Desktop Safari 26, which CI's Safari on GitHub's Mac ran until its 28 October image moved to Safari 27.2. The memory checks of CI's Safari can be run here without a Mac | 8 |

- The Galaxy S24 ships with Exynos and Xclipse in most regions, and with Snapdragon and Adreno in the US, China and Japan. If its GPU cell names Adreno, run the Galaxy S26 or the Galaxy S22 instead, which split the same way.
- Pass `--allow-no-webgpu` on the iPhone 14, the Galaxy S24, Firefox, the Galaxy A16 5G, the Pixel 11, Edge on Windows, Safari 18.4 and Safari 26.4.
- On the newest iPads, the owner also wants a short bench run at the Medium and High presets. It shows whether newer iPads hold the presets that the team's iPad cannot hold when warm. Run it after the smoke plan passes, and read its timings as a rough guide.

### Tier C: once

Tier C covers the oldest browsers: the WebGL2 path in a Firefox without WebGPU, and the clear failure where the engine cannot run. Run it once, and again when the engine's startup checks change. It takes about 45 minutes.

| Device | System | Browser | GPU | Expected result | Why | Minutes |
| --- | --- | --- | --- | --- | --- | --- |
| iPhone SE 2022 | iOS 15 | Safari | Apple A15 | E1303 | Safari 15 has no WebAssembly SIMD | 5 |
| Windows 11 | Windows 11 | Chrome 90 | Not published | E1303 | Chrome before WebAssembly SIMD | 3 |
| Windows 11 | Windows 11 | Firefox 88 | Not published | E1303 | Firefox before WebAssembly SIMD | 3 |
| Windows 11 | Windows 11 | Firefox 140 | Not published | WebGL2, with threads that wake by messages | Firefox before WebGPU and `Atomics.waitAsync` | 10 |
| macOS Monterey | macOS 12 | Safari 15.6 | Not published | E1303 | Desktop Safari before WebAssembly SIMD | 3 |
| macOS Ventura | macOS 13 | Safari 16.5 | Not published | The start error for Safari before 18 | Desktop Safari with WebAssembly SIMD, below the minimum Safari | 3 |

- Where the engine should draw, run the smoke plan with `--allow-no-webgpu`.
- Where it should fail, run only the pages that start the engine, with no skip flags: `--plan smoke --only capabilities,restarts-pipelined,restarts-single-threaded`. Each page must fail at once with the error in the table, not wait until its time limit.
- An old browser may not run the runner page itself. Then open `https://bs-local.com:3001/tests/pages/engine.html` directly. The page prints its result, with the error, on screen. If the screen stays blank, read the console in BrowserStack's developer tools. Record what you saw by hand.

### Other devices

Swap these in when a device of a tier is busy, or to widen the cover from one milestone to the next.

- Apple: iPad Pro 11 2025 (M5), iPad Air 11 2026, iPhone Air and iPhone 17e. Also the iPhone 15 on iOS 27, and Safari 27 on macOS Golden Gate.
- Adreno: Galaxy S26 Ultra (Adreno 840), Galaxy Z Fold 7 (Adreno 830), Realme P3 (Adreno 810) and OnePlus 13R (Adreno 750). For little memory, the Galaxy Tab A9 Plus (Adreno 619). For compatibility mode, the Oppo A96 (Adreno 610).
- Mali: Redmi Note 14 Pro 5G and Motorola Edge 60 Fusion (Mali-G615) and Galaxy A35 (Mali-G68).
- Xclipse: Galaxy S26 (Xclipse 960 outside the US, China and Japan) and Galaxy S22 (Xclipse 920 in Europe).
- Desktops: Chrome on Windows 10, and Chrome and Firefox on macOS Tahoe.

## BrowserStack Automate

[BrowserStack Automate](https://www.browserstack.com/automate) runs the tiers with nobody at the browser. `bun run devices:cloud` opens a session on each device of a tier, through BrowserStack Local. The device runner then drives the runner page there, as it drives a page on the local network.

- Automate is not a lasting subscription, so nothing in CI or in nightly runs depends on it.
- When it lapses, the command stops at its first check, because BrowserStack refuses the account. The manual steps of [BrowserStack Live](#browserstack-live) still work then, with the same tiers and runner names.
- Cloud timings are only a rough guide, as in Live.
- A run needs no go-ahead from the owner, by the owner's ruling ([D-178](decisions/D-178-process-rulings.md)). Start it when a tier or a check needs it. Runs still happen by hand or on a helper's request, never on a timer.

### Run a tier

1. Keep the username in `~/.browserstack-user` and the access key in `~/.browserstack`. Give both files `chmod 600`. The command sends them only in a request header, and never prints them.
2. Start BrowserStack Local and the HTTPS dev server from a checkout of main, as steps 1 to 4 of [Set up a session](#set-up-a-session) say.
3. From the same checkout, check the account and the devices: `NULL3D_PORT=3000 bun run devices:cloud --tier A --check`.
4. Run the tier: `NULL3D_PORT=3000 bun run devices:cloud --tier A`.
5. Add the run files that the runner prints to [the record of tested devices](tested-devices.md). A new folder's Where fact says BrowserStack Automate.

- `--tier B` or `--tier A,B` picks other tiers. `--only bsiphone17-safari,bspixel10-chrome` picks runners from any tier.
- A fresh worktree holds no built engine package. Its pages then stop with E1406, because the browser cannot download the engine's WebAssembly. Copy the engine's build from a built checkout at the same commit, or run `bun run build` there, before the run.
- `--part 2/3` runs only the second of three parts of the picked devices, in the list's order. Each part is a run of its own, with its own build on the dashboard. With one session at a time, tier A's 10 devices take about 2 hours, so run them as `--part 1/3`, `--part 2/3` and `--part 3/3`. The three parts take about 25, 18 and 47 minutes.
- `--plan` picks the plan, which is `smoke` by default. `--parallel 2` opens at most two sessions at once.
- Options after `--` go to the device runner as they are. For example, `bun run devices:cloud --only bspixel10-chrome -- --only capabilities` runs one page on one device.
- Ctrl-C ends every open session before the command exits. So does a stop sent to the command's own process, such as `pkill -INT -f tests/devices-cloud.ts`.

#### Stop a run

The device runner holds the sessions, and the command passes each stop signal on to it. A stop then ends the open session before the command exits, and no further run starts.

- Send the stop to the command's own process. A stop sent only to a process above it, such as `bun run`, a shell or the load limiter, may not reach it.
- Wait until the session's line has printed before you stop a run. A session that is still opening is not yet the runner's to end. It then holds the plan's only session until Automate's idle limit ends it.
- A stopped command exits with code 130. A queue that runs cloud jobs one after another must count that code as a job to run again. A queue that counts it as finished never runs the job again.

### What the command does

1. It reads the account's plan from BrowserStack's REST API, and opens at most as many sessions at once as the plan has free.
2. It looks for each device in Automate's list of devices and browsers. When one is missing, it stops before any session opens, and names the nearest devices in the list.
3. It splits the devices into two runs of the device runner: first the devices whose core WebGPU must work, then the ones that run with `--allow-no-webgpu`.
4. Each run gives the device runner `--cloud` with the runner names, `--parallel` and the build name. Each runner's turn opens a session, which loads the runner page that waits at `https://bs-local.com:3001`. The page starts the run when its turn comes.
5. Every 30 seconds, the runner reads the page's status line through the session, and prints it when it changes. A session ends after 300 seconds without a command, the longest idle time that Automate allows. So these reads also keep the session open.
6. The session ends with the runner's turn. That happens when the page finishes, or a guard ends its turn: the page got no frames, or the browser keeps refusing memory. It also happens when the page goes quiet, does not start within 3 minutes, or loses its session.
7. After the run, it marks each session passed or failed with the runner's summary line, and prints each session's link on BrowserStack's dashboard. Each session records video and the browser's console. Each session also turns on interactive debugging, so a person can take over the device from the dashboard while it runs. The owner asked for this.

- A command that is killed with no chance to clean up leaves its sessions open. BrowserStack ends them after 5 minutes without a command.
- A session that stopped answering still gets the command that ends it. BrowserStack can time out a session's reads but keep the session open. Such a session holds the plan's only parallel session until someone ends it by hand.
- Automate ends any session after 2 hours. A full smoke plan no longer fits in that time: run the pages that define a class with `--only`, or split the plan with the device runner's `--shard`.
- Each 30-second read of the page's status may wait up to 2 minutes for an answer. Safari on an iPhone can leave one read unanswered while a page compiles its shaders, and the page still finishes its run. So only 3 unanswered reads in a row count the session as lost. A read whose script ran out of time counts as unanswered too. Chrome on the Pixel 9 and the Galaxy Tab A9+ answers the read with BrowserStack's `script timeout` while the shaders page compiles. A runner that took one such answer as a lost session would skip 127 of each device's 129 pages.
- The device runner's `--network-logs`, given after `--`, makes Automate keep each session's network log, with each request's timing. The log comes from BrowserStack's own proxy, which changes how the browser treats the certificate and its cache. Use it to look at timings, not to count what the browser fetched.
- The device runner can open cloud sessions without the command too: `NULL3D_PORT=3000 bun tests/real-browsers.ts --plan smoke --cloud bspixel10-chrome`. It then opens one session at a time.

The code is in these files:

- `tests/devices-cloud.ts`: the command. It picks the devices, checks them and the plan, and starts the device runner.
- `tests/lib/browserstack-devices.ts`: the devices of tiers A and B, with BrowserStack's names. Edit it when Automate's list changes.
- `tests/lib/browserstack.ts`: the credentials, each session's capabilities, and the REST calls.
- `tests/lib/cloud-sessions.ts`: the sessions' lifecycle. `tests/lib/webdriver.ts`: a small client for the W3C WebDriver protocol, so no WebDriver package is needed.

### A native prompt that holds the page

Chrome on Android can ask "bs-local.com:7501 wants to access other apps and services on this device", with Allow and Block. This is Chrome's Local Network Access prompt. It shows on the device's own screen, outside the page, so the page cannot see it or answer it. In Automate nobody else answers it either.

- The prompt can show on the cloud Galaxy Tab A9 Plus after the runner page reloads itself, and stay for over 20 minutes. Pages still run behind it. In one run, the shaders pages after a tap on Allow ran 0.35 s per GLSL program, against about 0.49 s behind the prompt. One run cannot say whether the prompt slowed them.
- So on Android, the runner looks at the device's own screen through Appium's `NATIVE_APP` context. It looks once after the runner page loads, and then with each 30-second status read. When the prompt shows, it taps Allow, says so in its output, and sends its commands to the page again. The session's summary line says how often the prompt held its pages.
- Each command to the device's own screen may take 20 s at most (`SCREEN_COMMAND_TIMEOUT_MS` in `tests/lib/webdriver.ts`), so a slow device cannot hold up the status reads.
- When the prompt has no Allow button, the output says once that the page waits on it. If the runner page then goes quiet or never starts, the output names the prompt as the likely cause. So does the session's summary line.
- The code is `answerPrompt` in `tests/lib/cloud-sessions.ts`. Its unit tests use a fake device that shows the prompt.

### Pages through the tunnel

The dev server compresses its answers to every request that does not come from a Mac's loopback by a loopback name. That covers `bs-local.com`, the name by which every cloud device reaches a Mac through the tunnel, and a phone on the local network or a VPN. Without compression, the smoke plan's texture, material and preset pages run out of their 30 seconds on the Galaxy S25 and the Pixel 10. Their GPU work takes about a second.

- The dev server sends the engine as separate modules. One image page asks for about 115 files in Safari on an iPhone, and 250 to 300 in Chrome on an Android phone. Each engine thread loads its own copies.
- A cloud device's browser accepts the dev server's certificate as an exception. Chrome and Safari 26 keep no file from such a site in their cache, so they fetch every file again on each page. Safari 26 on the iPhone 17 and Chrome on the Galaxy S25 fetch every file in full, and reuse no file from an earlier page. So does Chromium on a Mac when it accepts the certificate as an exception. Safari 18 on the iPhone 16 keeps its copies: in one run, 2,655 of its 4,834 requests were checks that the file had not changed.
- The production examples build through an Automate session differs for Safari. Safari 26 on the iPhone 17 kept the build's files between two visits of one session. Its repeat visit made 6 requests. The page came back as a 304 answer, and the other files came from its cache. Chrome on the Galaxy S25, the Pixel 9 and the Galaxy Tab A9 Plus fetched every file again. In the full baseline, every iPhone 17 session kept the files and its compiled shaders. Its repeat visits drew their first frame in 0.9 to 5.5 s. So treat a Chrome device that accepted the certificate as one with no HTTP cache. Safari 26 kept its cache through Automate, and the Live sessions of the line above did not.
- Through BrowserStack Local, each request waits about 0.3 seconds for its first byte. The dev server speaks HTTP/1.1, so the browser sends at most 6 requests at once, and the rest wait in turn. One 4.4 MB module takes 8 to 14 seconds to arrive.
- The largest modules are shader sources as strings, with their source maps. A WebGL2 page loads a 7.3 MB module, and a custom-surface page a 15 MB one. Text this repetitive shrinks well. Brotli at quality 5 makes them 0.12 MB and 0.05 MB, in less than 20 ms each.
- So for every request from outside a Mac, the dev server compresses scripts, WebAssembly, glTF models, styles, pages and other text. A model whose textures are compressed images compresses no further, so it goes as it is. It uses Brotli at quality 5, or gzip where the browser lacks Brotli. It keeps each result for the next answer with the same bytes. Requests over the loopback by a loopback name stay as they are. Those come from a Mac's own browsers, and from a phone over USB, whose forwarding reaches the loopback. An answer that already carries an encoding, such as the load server's, goes as it is.
- With compression, the 7 texture, material and preset pages pass on both phones. Each takes 10 to 18 seconds on the Galaxy S25 and 11 to 13 seconds on the Pixel 10. The 7 pages move 15 MB in all, where one page alone moves 6 to 18 MB without it.
- The smoke plan's heavier asset pages can still run out of their 30 seconds on the Android phones. They are KTX2, the optimized asset scene, the texture budget, the animated glTF and the meshopt KHR model. In one tier A run, 8 ran out in Chrome and 14 in Samsung Internet on the Galaxy S25, and 5 on the Pixel 10. The thread that draws was ready at 17 to 20 seconds. The job threads then loaded their own copies of the engine, and were still loading at 25 to 30 seconds. No page drew a wrong image.
- The page that starts engines in frames it then removes (`frame-destroyed-restarts-pipelined`) loads the engine again for each start. Through the tunnel, each start takes 18 to 20 seconds on the Galaxy S25, the Pixel 10 and Windows 11. So a fixed limit of 600 seconds holds only 30 to 34 starts there.

These ways were weighed and set aside:

- A longer cache time for tunnel answers. Chrome and Safari 26 keep nothing from the site in their cache, so a cache time changes nothing for them. It would help only Safari 18, which runs the fewest pages, and it would show stale files in a Live session after an edit.
- A production build. The image page loads its sketch by an address in the query, which a production build cannot follow. The smoke plan also checks the development build.
- A longer page limit for cloud devices. It hides the cost, and every page of a run pays it.
- HTTP/2 for the tunnel by default. It would let the browser send every request at once. Safari on an iPad can stall on HTTP/2 while a worker loads its modules, and iOS devices use the tunnel too. A run on other devices can turn it on with `NULL3D_HTTP2=1`.

The code is in `packages/vite-plugin/src/compress.ts`, which also compresses the answers of the preview server. The preview compresses each file when a request first asks for it, at Brotli quality 5. While no request is in flight, it compresses the file again at quality 11, one file at a time, for later visits. On a Mac, quality 11 makes the 2.0 MB core 613 KB in 3.2 s. Quality 5 makes it 717 KB in 32 ms. Compressed files written at build time were set aside. The examples build holds about 1,570 files and 820 MB, so quality 11 on every file would add minutes to each build. Such files would also land in every app's deploy folder, where most hosts ignore them.

### Where Automate differs from Live

These facts come from BrowserStack's Automate docs, read on 3 October 2026: [mobile browsers](https://www.browserstack.com/docs/automate/selenium/deliver-better-mobile-user-exp), [Chromium on iOS](https://www.browserstack.com/docs/automate/selenium/chromium-on-ios), [insecure certificates](https://www.browserstack.com/docs/automate/selenium/accept-insecure-certificates), [capabilities](https://www.browserstack.com/automate/capabilities), [timeouts](https://www.browserstack.com/docs/automate/selenium/timeouts) and the [REST API](https://www.browserstack.com/docs/automate/api-reference/selenium/plan). <!-- outside date -->

- Real Android devices offer Chrome, Samsung Internet, Firefox and Edge. Edge sessions record no video.
- Real Android devices offer one Chrome version, the newest. A session on the Galaxy S25 that asks for an older version, such as "latest-1", 148.0 or 147, opens the newest Chrome. So Samsung Internet stands in for an older Chrome: version 30.0 runs Chromium 143 ([D-76](decisions/D-76-16-bit-cascades.md)).
- iPhones and iPads offer Safari, and Chromium in place of Chrome. Both draw with WebKit. So tier B's Chrome on the iPhone 17 runs as `bsiphone17-chromium`.
- Automate's list lacks these devices of the tiers. In tier A, the Galaxy Tab A9 Plus stands in for the Redmi Note 12 4G. Its Adreno 619 is of the same line, but Chrome 152 gives it core WebGPU, so it does not stand in for the Redmi's compatibility mode only: the Moto G71 5G does that. In tier B, nothing stands in for the Galaxy A16 5G: no phone on the list has a low-end Mali GPU and is young enough. Run that row in Live, or on another cloud.
- No toolbar setting is needed for the dev server's certificate. The capability `acceptInsecureCerts` accepts it in most browsers. In Safari and on iOS, BrowserStack's `acceptSsl` command passes the warning page after each load. Edge on Android ignores the capability, and BrowserStack does not support `acceptSsl` there. Its runner page would then stop at Edge's "Privacy error" page. So after each load there, the runner clicks the warning page's own link on to the page. `certificateScript` in `tests/lib/browserstack.ts` picks the way for each browser.
- Android Chrome can hold the runner page's requests at its first load, behind its local network prompt. The prompt asks whether the page may access other apps and services on the device. The session finds its Allow button and taps it, and its output says so. On the cloud Galaxy S24 the prompt can show no button, and its first page then fails on the blocked requests. That S24 also has no WebGPU, so the Galaxy S25 can run the S24+'s items in its place.
- Samsung Internet on the Galaxy S25 can open the page hidden: 2 of 3 Automate sessions reported the page as hidden right after it loaded. A hidden page gets no animation frames. So the runner page stops at "reading the device", where it measures the display's refresh rate. WebGPU, WebGL2 and the browser's own facts still answer at once. Samsung Internet passes in Live, where a person holds the device.
- So each session asks the page for an animation frame right after it loads the runner page, and waits 3 seconds for it. Without one, it switches to the page's own window, which brings that tab to the front in Chromium's drivers. If the page still gets no frame within 3 seconds, the session loads the page again and waits once more. The output says which way worked, and what the browser reported each time. When neither works, the runner page stops after 20 seconds without frames. The runner then ends the turn with that reason, as [A page that gets no animation frames](#a-page-that-gets-no-animation-frames) says.
- Only a frame counts. After the switch to its window, Samsung Internet on the S25 can report the page visible while the page still gets no frames. So a visible report alone does not stop the session from loading the page again.
- An Android phone's screen can run at 24 to 30 Hz. The pages that limit the time between frames then fail, at 41.7 ms against a limit of 34 ms. The runner also marks every timing figure unreliable. Before you call a frame-rate failure on a cloud device a fault of the engine, read the runner's warning about the refresh rate.
- A still screen gives such a low reading too. A runner page that measures on a still screen gives 24 Hz on the S24+ over USB. So do engine pages that run under the report, as [A hidden canvas and the display's rate](implementation-notes.md#a-hidden-canvas-and-the-displays-rate) says. A record of 24 to 30 Hz from a cloud phone, such as the cloud Galaxy S24, may show such a fault. It is not always the phone's real rate. To check on the Galaxy S25 and S24: `bun run devices:cloud --only bsgalaxys25-chrome,bsgalaxys24-chrome --plan checks -- --only capabilities,engine-webgl2-pipelined,engine-webgl2-low-latency,engine-webgl2-single-threaded --rounds 3`. Then read `refreshRateHz` in each phone's `device.json`, and each engine page's `refreshHz` and median frame interval.
- Cloud frame rates do not compare with real devices. The cloud iPad 10th draws S4 at Low at 22 fps on WebGPU, with its screen at 60 Hz. The page's GPU work takes 12 to 15 ms a frame, yet each frame waits 44 to 60 ms for the GPU. That holds with the session's video on and off. The runs: 20261005-041513-bench with video off, 20261005-041911-bench with video on, and 20261005-042324-bench with WebGL2 forced, at 33 fps. Work outside the page holds the GPU, likely the screen's compositing and the live stream that interactive debugging needs. So a cloud comparison of two commits uses the page's GPU time, measured in turns within one session, and never the frame rate.
- A cloud timing row states the display's rate first. When a frame interval equals the display's own period, the row says the frame figures are the screen's cap, not the scene's cost. The CPU, triangle and memory figures then carry the evidence. The cloud Galaxy S24's 30 Hz display is the case. Its terrain rows sit at 33.33 ms, but their CPU time, triangles and textures still compare.
- iOS does not send `localhost` through the tunnel, so every device opens `bs-local.com`. BrowserStack allows every port for current browsers.
- An iPhone or iPad session names only the major iOS version, such as "iOS 26". Automate cannot ask for a minor version, so each session gets whichever Safari the device runs: on the iPhone 17, Safari 26.2, 26.5 or 26.6. A fault of one Safari release then shows only in the sessions that land on it. Read each session's user agent, and count results by Safari version. The Safari 26.2 shared-memory fault of [D-393](decisions/D-393-thread-memory-size-refresh.md) came up in 3 of 32 iPhone 17 sessions, then in none of 23 more.
- On the cloud iPhone 16 (iOS 18), the memory of an engine in a frame that a live page removed does not come back. It stays held whether the engine ran or stopped, and with no worker kept for its canvas. In run 20261006-010201-checks, `frame-restarts-pipelined` started 5 engines in frames with a room of 6, and Safari refused the 6th for 40 s. The room stayed 0 through 31 s of counts, and the next two pages found it at 0 too. Each removed frame got its `pagehide`, and every job worker had left its loop. So the `frame-restarts-*` and `frame-destroyed-restarts-*` checks fail there.
- Safari opened on a Mac with `open -a` gives that memory back in 12 of 12 frame rounds, and the owner's iPad passes the frame restart checks. Playwright's WebKit keeps it, with or without the engine's canvas reuse. A lead to test: the automation link that Automate and Playwright both drive the browser through keeps removed frames alive. Until that is tested, a frame restart failure on a cloud iPhone says nothing about the engine.
- The same holds on newer Safari under Automate. In run 20261011-121744-smoke and its reruns, the cloud iPhone 18 Pro (Safari 27.0) and iPad Pro 13 (Safari 26.6.1) failed `frame-destroyed-restarts-pipelined` with E1109, twice each. The room fell from 6 to 0 within 4 to 5 starts in frames, in 99 s. The cloud iPhone 16 (Safari 18.6) failed it the same way.
- Outside Automate, the same page passes. In run 20261012-004316-checks ([its record](tested-devices/ipad-pro-11-inch-safari/20261012-004316-checks.md)), the owner's iPad (Safari 26.6.2) ran the 3 restart pages in removed frames and `restarts-pipelined`, 3 rounds over. It passed 12 of 12 pages, and Safari refused no memory. So this failure on a cloud device is a fault of the cloud, not of the engine.

## Faults that stop a device plan

Each of these faults stops a device plan or wastes its time. Follow the steps in order before a device plan.

1. **Start the device runner with no dev server of your own listening.** The runner starts a plain server for the phone, which reaches it over the USB cable, and a secure one for the tablet, which reaches it over the local network. A checkout served by `bun run dev` listens on the secure port only, since HTTPS is the default. The runner then adopts that server, the phone's forwarded plain port answers nothing, and every phone page fails with `ERR_EMPTY_RESPONSE`. If you do start a server first, start one that serves both ports, and check `curl` on each port.
2. **Launch Safari on the tablet; do not just open the URL.** The owner's iPad has Brave as its default browser, so an open-URL call lands in Brave, which measures WebKit through a different shell and is not the browser a run records. Launch Safari, then open the runner page.
3. **Close every other runner tab before a plan.** Two listener pages take a run from each other. The page that loses it says "stopped: a newer runner page took over this run", and the runner sees no frames.
4. **Keep the runner page in front for the whole plan.** A hidden page gets no animation frames. The tablet records "the browser reports the page hidden, so it gets no animation frames" and ends its part early. Do not open Settings to change a setting during a run: change it before, then bring Safari back.
5. **Turn off the tablet's auto-lock before a plan that lasts hours.** A locked screen stops the frames as surely as a hidden page. The owner's iPad has it off.
6. **Watch for the runner's "its turn now" line.** The runner does not wait for a device that is not on its page. Bring the page to the front the moment the line appears, or the part ends early.
7. **A killed build leaves a stale lock, which the next waiter breaks.** The locks are `page-build.lock` and `typecheck.lock`, one for the whole machine each, and one lock for each set of shader sources in `shader-modules.locks/`, all under `~/.cache/null3d/`. Each is a folder that holds the process id of its holder (`acquireLock` in `tools/lib/build-cache.ts`). A waiter breaks a lock whose holder has gone at its next look, every 0.2 s, and a lock that names no process after a minute. Its first line names the holder, what it runs and since when. The type check takes its lock around its projects, so commits' hooks at once run one type check at a time. A waiter whose holder is alive waits for it, and its watch reports the holder every two minutes.
8. **The plain server must answer on the IPv4 loopback.** The phone reaches the plain server through a USB forwarding rule, which points at `127.0.0.1`. A server that binds the name `localhost` takes the IPv6 loopback on a Mac, so the forwarded port answers nothing and every phone page fails with `ERR_EMPTY_RESPONSE`. `vite.config.ts` binds every interface for both servers, and such a server also answers the IPv4 loopback. Check the port with `curl http://127.0.0.1:3000/tests/pages/runner.html` before a phone run: a refused connection means the wrong binding, not a dead device.
9. **Clear the device's tabs before a run.** Close the tablet's runner tabs and force-stop the phone's browser (`adb shell am force-stop com.android.chrome`). An older runner page stays attached to the run it started: it shows that run's count, says "resting", and never takes a page from the new run, which looks exactly like a stalled device. Open the runner page again after the restart, with the runner's exact name.
10. **Never serve two page-building runs at once from different tools.** The device runner and the bench build their pages into the same output, so a bench run that starts while a device plan is going wipes the pages the plan is serving. The plan's pages then answer with HTTP 404. Run one at a time, or give each its own checkout.
11. **A live build can hold a lock while doing nothing.** A build that finished its work, or one whose child died, can sit at no CPU while holding a lock. Every other build and every picture run waits behind it, sometimes for seven to thirteen minutes. Before waiting on a lock, check its holder. If the process is alive but has used no CPU for minutes, stop it, clear the lock, and tell its owner.
12. **A process belongs to a worktree, not to a person.** Two sessions can hold runs in one checkout, and a run that looks like a leftover may be the other session's live work. Stopping it by mistake can hold up the gate's references for forty minutes. Before stopping anything, check the process's parent and its start time, not only its working folder. Agree with the other session which of you runs in that checkout at all.
13. **A picture test can skip the production page build.** The image tests draw from the development pages, so `NULL3D_PRODUCTION_PAGES=skip bun run test:images -g "<name>"` runs them without the production build. When that build stalls, the skip takes it out of the path: six pictures draw in about twenty seconds.
14. **Clearing a deadlocked lane must not stop the work inside it.** Check every wrapper's child before stopping anything: a wrapper at zero CPU may be guarding a job that is doing real work between steps. Stopping such a job loses its measurement, about twenty minutes for a timing run.
15. **A stale wrapper can look like a running job.** A shell from an earlier session keeps its command line forever, so a pattern search for a job's name finds it long after the job ended. A watcher that waits for that name to disappear never fires. Match the program and its own arguments, such as the build script's path, and check the process start time before believing a match is live work.
