# D-109: A guard on GPU time: the comparison's GPU rule, a nightly Mac run and a check before landing

Status: decided by the owner, on the coordinator's proposal. Built, with the check in two steps and a shared baseline. Task: M2-J7.

Summary: CI's benchmark job cannot time the GPU, so it passed #389, which made S4 and S6 5 to 33 times slower on a Mac. The build comparison judges GPU time, and fails a page more than 25% and 0.3 ms slower, beyond twice its noise. A Mac runs it on main each night, and a branch that changes how the GPU draws records `bun run bench:gpu-check` in a trailer.

## Question

#389 put a switch in the standard material that picks each map's texture. With 4x MSAA on a Mac's GPU, it makes every textured draw many times slower. No CI check catches such a slowdown: this one stayed on main for 17 hours ([D-89](D-89-webgl2-texture-units.md#the-webgpu-slowdown-from-a-switch-on-the-maps-slot)). How can such a slowdown fail before it reaches main, or soon after?

## Rule

- It must catch a slowdown of the GPU's work as large as #389's, on the GPU that showed it.
- It must not fail comparisons of identical builds, nor fail on a Mac's normal spread between runs.
- It must cost little: no new CI machines, and minutes, not hours, on a Mac.

## Data

What #389 did to the GPU time per frame, in Chrome 155 on a Mac (Apple M5 Max). The medians come from runs of 8 s, in two rounds that alternate the builds ([D-89](D-89-webgl2-texture-units.md#the-webgpu-slowdown-from-a-switch-on-the-maps-slot)):

| Page | With #389, GPU ms | With the fix, GPU ms |
| --- | --- | --- |
| S4, WebGPU, Medium | 30.8, 28.1 | 1.86, 1.97 |
| S4, WebGPU, High | 40.0, 22.9 | 1.82, 1.96 |
| S6, WebGPU, Medium | 28.4, 26.5 | 3.82, 3.93 |
| S6, WebGPU, High | 32.5, 32.0 | 6.17, 6.75 |

What CI's benchmark job saw. Main's run 37644306103 compared 73abc0739 with ef2e6b028, whose commits held #389, on GitHub's Mac machine. It passed:

- None of its 240 runs timed the GPU. Chrome on that virtual machine has no GPU timer.
- S4's CPU times on WebGPU did not change.
- S4 on WebGPU drew a median of 242 frames in a measured run, against the baseline's 267. Its time from a frame's submit to the GPU's finish rose from 27.0 ms to 28.8 ms. The shared GPU holds S4 under 60 frames per second without #389 too, and that time stops growing at about two frames.
- S4 on WebGL2, whose shaders did not change, moved more: from 24.8 ms to 31.9 ms.

The GPU rule was replayed on 14 comparisons that helpers ran on a Mac. 13 of them timed the GPU, on 17 pages in all. Two builds of the same commit, f46c068, differed by 6.5% in S4. One page failed: S4 on WebGPU, 1.27 ms to 1.60 ms, from f46c068 to #309. That was a real cost. #307 found two shadow fixes between those commits, which added 0.11 ms and 0.17 ms to S4's GPU work. Round by round, two builds with the same WebGL2 shaders differed by 2% to 3% in S4 and 3% to 6% in S6. One build's two rounds of S6 at High on WebGPU differed by 9%.

One run of the GPU check compared 061177262, which holds #389, with 0b8b832c3, which holds #434's fix. It ran in Chrome 155 on a Mac and took 14 minutes with both builds. A Mac's 1-minute load was 8.6 at the start and 24 at the end. It printed `GPU-Checked: 061177262..0b8b832c3 passed: s4 medium 6.83 to 2.96 ms (-56.6%); s6 medium 10.24 to 4.93 ms (-55.5%); s4 high 5.15 to 3.92 ms (-24.3%); s6 high 13.57 to 4.59 ms (-66.7%)`. Under that load #389 cost less than in D-89's quiet runs, but every page still showed it. S4 at High counted as "same". Its baseline's rounds ran from 4.46 to 7.71 ms, so the change was less than twice its noise of 13.2%. A check on a loaded Mac can therefore miss a smaller fault. That is why the nightly run waits for the quiet window.

How the data was produced: `bun run bench:run --compare` on a Mac, the records under each worktree's `target/bench/*-compare/runs.json`, judged again with the new rule. CI's figures come from the artifact of run 37644306103.

## Options

- Judge GPU time in CI. Rejected: GitHub's Mac machine has no GPU timer, and its frames and GPU delay moved within their noise. CI's Linux machines draw with SwiftShader, a software GPU. It does not run Apple's shader compiler, whose handling of the switch caused #389's slowdown.
- Judge frames per run or the GPU delay on CI's Mac. Rejected: the shared GPU already held S4 below the display's rate, and S4 on WebGL2 moved more than WebGPU with no change to its shaders.
- A test per known fault, such as the shader crate's test that fails when a WebGPU build of the standard material holds a switch (#434). Kept, but it only stops that one fault from coming back.
- Device runs on every pull request. Rejected: device sessions cost minutes of a person's time or of BrowserStack's, and the owner keeps cloud runs to manual sittings.
- A comparison of GPU time on a Mac, at two points. It runs each night on main, and before merge on the pull requests that can change the GPU's work. Chosen.

## Decision

- **The GPU rule.** `bench/lib/compare.ts` judges GPU time per frame as a third measure, `gpu-time`. A page has it when both builds' runs timed the GPU, in at least 2 rounds. It fails when the change is more than 25% and more than 0.3 ms, and more than twice its noise. The rule is wide on purpose. The GPU changes its clock with its load, and no comparison of identical builds has measured GPU time yet. The fault to catch made the GPU's work 5 to 33 times slower. It would have failed #389 by far, and in the replay it failed only one page, a real cost. 0.3 ms keeps a page whose GPU work takes about 1 ms from failing on the clock's steps. On CI the rule decides nothing, as no run there times the GPU. A `Bench-Expected:` trailer can name the measure, as `s4/null3d-webgpu/gpu-time`.
- **The GPU check.** `bun run bench:gpu-check` compares a checkout with a baseline. By default that is a prepared build of its merge base with origin/main. Every copy of the repository shares the cache of such builds ([Two steps and a shared baseline](#two-steps-and-a-shared-baseline)). It runs S4 and S6 on WebGPU, at Medium and at High, 3 rounds of 4 s each, in Chrome on the computer's own GPU. These are the pages with the most GPU work: S4's textured materials and S6's city. The check asks for MSAA (`aa=msaa`), which only Ultra draws by itself ([D-556](D-556-fxaa-below-ultra.md)), because the slowdown shows only with it. MSAA leaves FXAA out of the final pass, so one more row runs S4 at High with the mode that High ships, and the line calls it `high as shipped`. It adds one page to four. The check prints one line, the `GPU-Checked:` trailer: the two commits, the status and each page's GPU times. Its status is `passed`, `failed`, `not measured` (a page with too few rounds with GPU time from both builds) or `not judged` (the benchmark pages changed between the commits).
- **Before landing.** A branch that changes `crates/null3d-shaders/src/`, `crates/null3d-shaders/wgsl/`, `crates/null3d-shaders/shaders.toml`, `crates/null3d-render/src/`, or `packages/engine/src/gpu/`, `render/` or `quality/`, less tests, needs a `GPU-Checked:` trailer. The renderer crate counts because it plans the passes and draws of each frame. The trailer check reads it from every commit of the range except merges, so it may go on any of them. One measurement of the branch's build answers for the whole range. So run the check once the code is final. Run it again after a later change to those files, so that the line measures the code that lands. CI cannot run the check, since its machines have no GPU timer. So the trailer is the author's record that the check ran, as `Docs-Checked:` is the record of the docs pass. The trailer check fails a range only when the trailer is missing or says nothing. It cannot check the figures.
- **Each night.** The quiet-window chain on a Mac runs the check on main against the build of the night before, which it keeps. It writes one line per night for the coordinator. A failed night names the two commits, so the pull request that caused it can be found. Each night's main becomes the next night's base whatever the result, as CI's benchmark job does with a failed run.

## Consequences

- `bench/lib/compare.ts` judges `gpu-time`. The comparison's summary lists GPU time as table rows.
- `bench/gpu-check.ts`, `bench/lib/gpu-check.ts` and the `bench:gpu-check` command hold the check. `tools/hooks/check-gpu-ack.ts` holds the paths and the trailer rule, and `tools/hooks/check-trailers.ts` runs it in CI.
- [Benchmarks](../benchmarks.md#the-benchmark-job-in-ci) gives the GPU rule and its replay. [Branches and parallel work](../pull-requests.md#the-gpu-check) says when the check must run and how to record it. AGENTS.md lists the trailer under "Commit gates".
- The nightly run takes a build of main and the check, on a Mac, in each quiet window. The maintainers' script keeps its base and its log out of git.
- A branch that changes shaders costs its author one run of the check on a Mac, after both builds.
- Phones, tablets and Safari are not checked for GPU time on each change. Device sessions cover them.

## Two steps and a shared baseline

Helpers queue each check as a timing run, which holds a Mac alone, so a long check makes the others wait. Checks waited up to 45 minutes for their turn. The coordinator asked for a shorter quiet window per check.

A check in one step spends most of its window on builds. Each of the two presets builds both checkouts' benchmark pages with Vite, about 20 s each, so 4 page builds per check. A new copy of the repository also builds its own worktree of main's merge base beside the checkout, with `bun install` and a full Rust build. Logged windows of such checks took 14.3 minutes, 5.4 of them for the builds. Another took 9 minutes with a new base, and 6.6 minutes with a base that built only the changes. A recheck with nothing to build took 3.7 minutes. 14 such base worktrees sat beside the helpers' checkouts, 1.3 GB each, for 8 distinct commits.

The timing itself cannot get shorter without a looser check. 3 rounds is the fewest that the comparison rules judge, and the run and warm-up times are part of the noise work on S6.

Decision:

- The check has two steps. `--prepare` builds everything with the CPU only: the checkout, its pages and the baseline. `--measure` builds nothing and only times. It fails when a build it needs is missing or older than its sources, and names the step to run. With neither option, the check runs both. Helpers run `--prepare` in the CPU lane and only `--measure` as a timing run.
- The baseline is a prepared build of the merge base's pages, in one cache that every copy of the repository on the computer shares: `~/.cache/null3d/gpu-check-baselines/<commit>`. One builder worktree in the cache builds each new commit of main in turn, so it rebuilds only what changed. A lock lets one check build at a time. The cache keeps the 6 baselines used last, and never removes one used in the last 2 hours.
- A comparison keeps each checkout's build of the pages with a stamp of its sources, and builds it again only when they change. So the two presets build the pages once, and in `--prepare`, before the window.

Results, on a Mac in Chrome 155:

- `--measure` held the quiet window for 3.75 minutes (225 s), at a 1-minute load of 4.2 to 5.3. It built nothing. It printed `GPU-Checked: bdcfa752a..dd17d4afb passed: s4 medium 3.94 to 3.96 ms (+0.7%); s6 medium 4.72 to 4.72 ms (-0.0%); s4 high 3.94 to 3.95 ms (+0.3%); s6 high 4.95 to 4.91 ms (-0.9%)`.
- The check in one step holds the window for 6.6 to 14.3 minutes in the logs above.
- A `--prepare` with an empty cache took 30 minutes in the CPU lane, at background priority and a load of 12 to 14. Its builder worktree installed and built main from nothing. A later check on the same commit of main finds the baseline in the cache and builds only its own checkout and pages. A new commit of main rebuilds only what changed in the builder.
- The cache held 127 MB for the baseline and 1.4 GB for the builder worktree. One builder replaces a 1.3 GB base worktree per copy of the repository.

## The refresh rate of a run

The check came out `not measured` for #783, #788 and #789, and on main's build too. It ran on a Mac (Apple M5 Max) in Chrome 156 on WebGPU, on its own 120 Hz screen. S4 or S6 had fewer than 2 rounds with GPU times from both builds, at one preset or both.

Cause: the comparison dropped every run whose measured refresh rate was not exactly the most common rate of its page (`selectRuns` in `bench/lib/compare.ts`).

- The engine measured the rate from the mean interval of 32 frame callbacks within a fifth of their median. It reports a common display rate only within 3% of a mean. On that screen a late callback's long interval fell out of the window. The shorter ones after it stayed, so the mean came out short.
- During the checks, the readings on the 120 Hz screen ran from 120 to 132 Hz, never lower.
- In one check of 3 rounds, S6's baseline and new runs read 126 and 125, 129 and 131, and 129 and 120 Hz. The rule took 129 Hz as the page's rate. It kept the baseline's last two runs alone, so no round had a run of both builds.
- In the same check, S4's runs read 126 and 120, 129 and 132, and 120 and 120 Hz. One round kept both builds.

The rule guards CPU time per frame, which changes with the display's real rate. Runs at 120 and at 144 Hz differed by about 10% for both engines ([Benchmarks](../benchmarks.md#what-a-report-measures)). A Mac's screen that saves power halves its rate. Neither is a few hertz of jitter on one screen.

Decision: a run counts as on its page's display when its rate lies in the page's refresh group (`refreshGroup`).

- The group is the largest set of the runs' rates that lie between one of them and 10% above it. The page's rate is the group's median. Of two groups as large, the faster one wins, as before.
- 10% holds every reading of the 120 Hz screen. A group spans 10% at most, so a reading between two displays never joins them. A first version took the rates within 10% of one rate, a span of 20%. A review found that 120, 132 and 144 Hz then made one group, at a page rate of 132 Hz.
- The group keeps 60, 90, 100, 120, 144 and 165 Hz apart. It merges 165 and 180 Hz, 48 and 50 Hz, and 72 and 75 Hz, which lie less than 10% apart.

The replay took the 24 comparisons of the GPU check's pages that the checkouts on a Mac with an Apple GPU held. Each ran S4 and S6 on WebGPU, in 3 to 6 rounds, so they hold 360 runs on 48 pages. Each comparison's `runs.json` went through both rules' run selection and `compareBuilds`.

| Rule | Runs dropped | Pages with fewer than 2 rounds of both builds |
| --- | --- | --- |
| The exact most common rate | 66 of 360 | 12 of 48 |
| In the page's refresh group | 0 of 360 | 0 of 48 |

Four runs of the check then timed main's build against itself, two with main's rule and two with the new one. They ran on a Mac with an Apple GPU (M5 Max) in Chrome 156.0.8078.80 on WebGPU, its window parked on its 120 Hz screen. Each run took 3 rounds of 4 s of warm-up and 4 s measured, at Medium and at High: 24 runs. Each held the shared GPU lock and started at a 5-minute load under 18.

| Run | Rule | Commits | Load at start, then end (1 and 5 minutes) | Runs dropped | Result |
| --- | --- | --- | --- | --- | --- |
| 1 | Main's | c733b882b..c733b882b | 11.4 and 14.6, then 74.2 and 42.0 | 3 of 24 | passed |
| 2 | New | 1602e106d..bb704db75 | 5.5 and 11.0, then 3.0 and 6.2 | 0 of 24 | passed |
| 3 | Main's | 1602e106d..1602e106d | 2.7 and 6.0, then 2.6 and 4.2 | 9 of 24 | not measured: S4 and S6 at High |
| 4 | New | 1602e106d..bb704db75 | 3.0 and 4.2, then 57.8 and 24.1 | 0 of 24 | passed |

- c733b882b and 1602e106d differ in tests alone, and bb704db75 adds this change to 1602e106d. The engine and the pages are the same in all four.
- At High in run 3, main's rule took 127 Hz as both pages' rate. It dropped the runs at 120, 126, 128 and 129 Hz. The new rule, given run 3's records, drops none and passes: S4 at High 3.47 to 3.49 ms, S6 at High 4.74 to 4.86 ms.
- Main's rule, given run 2's records, drops 6 runs and leaves S6 at Medium not measured.
- The load rose during runs 1 and 4 as other work started on the computer.

Options rejected:

- **Snap each reading to the nearest common display rate.** 132 Hz lies nearer 144 than 120. A reading of the 120 Hz screen would then count as another display.
- **Pair the rounds by rate.** The two runs of one round read different rates on one screen too, such as 126 and 120 Hz. The round would still drop.
- **Drop the rule.** A run at 60 Hz, from a screen that saved power, would then sit beside runs at 120 Hz.
- **Snap the engine's reading more widely.** 132 Hz lies as near 144 as 120, so a wider snap cannot place it. The meter's bias is the fault, so the meter keeps both sides of the jitter now (below). The comparison still allows for a reading that jitters.

The engine's reading is a fault of its own, beyond the check. The rate that the thread that draws measures feeds these parts:

- `render/loop.ts`: a drawing worker whose reading matches no listed display rate counts as Safari's timer for the engine's life. Its metrics then hold the page's rate, and its frames hold to the page's measured period (`FramePacer.holdToDisplay`) while its readings miss the list. A reading of 124 Hz or more in Chrome set that off. The same reading sets the wake-up timer's delay before the next callback.
- `quality/governor.ts` (`budgetUs`, `followRefresh`) and `sketch/runner.ts` with `sketch/preset-check.ts` (`raiseTarget`): the governor's budget and the preset check's target follow the rate, capped at 60 frames a second by default. Under the cap a 127 Hz reading changes nothing. A page with `targetFps: 'display'`, or a cap above 120, got a budget up to 10% tighter than its screen's.
- `debug/overlay.ts` and `debug/stats-panel.ts` show the rate, and `debug.frameStats()` reports it as `refreshHz`, which the benchmarks record.

So the meter (`render/refresh.ts`) now keeps both sides of the jitter.

- It first averages the intervals within a fifth of the median, as before.
- When the intervals follow each other, as in the thread that draws, it then splits them in order into runs of up to 4 intervals. A run ends when its time lies within 15% of a period of a whole number of periods.
- The meter divides the runs' time by the periods they span, twice: with the average's period, then with the first pass's.
- A late callback's long interval and the shorter ones after it join one run, and their jitter cancels out. An interval of another length joins no run that ends on the period, and drops out.
- The page thread's display meter takes intervals that do not follow each other, so it only averages them.

The unit test of Chrome's pattern read 127 Hz with the old meter and reads 120 with the new one ([Implementation notes](../implementation-notes.md#safaris-frame-path)).

A first version of this fix widened the average to 40% of the median instead. A review simulated the meters on 12,800 intervals per pattern, in sessions of 20 readings (about 5 s). The wide average took in a neighbouring rate's intervals too, and read between two display rates. The table counts the sessions with a reading off the list, which turns a drawing worker timer-driven for the engine's life.

| Pattern | Average of a fifth | Average of 40% | Runs |
| --- | --- | --- | --- |
| 120 Hz, callbacks 0 to 2 ms late | 3 of 20 | 0 of 20 | 0 of 20 |
| 144 Hz, callbacks 0 to 2 ms late | 16 of 20 | 0 of 20 | 3 of 20 |
| 165 Hz, callbacks 0 to 2 ms late | 18 of 20 | 0 of 20 | 9 of 20 |
| 240 Hz, callbacks 0 to 2 ms late | 20 of 20 | 18 of 20 | 20 of 20 |
| 120 Hz, 0 to 2 ms late, 1 refresh in 10 skipped | 10 of 20 | 0 of 20 | 1 of 20 |
| 144 Hz, frames every 2 or 3 refreshes | 0 of 20 | 20 of 20 | 0 of 20 |
| 120 Hz, frames every 4 refreshes, 1 in 5 every 5 | 0 of 20 | 20 of 20 | 0 of 20 |
| A screen that switches between 90 and 60 Hz | 0 of 20 | 16 of 20 | 0 of 20 |
| A screen that switches between 120 and 90 Hz | 0 of 20 | 14 of 20 | 0 of 20 |
| A screen that switches between 60 and 48 Hz | 5 of 20 | 17 of 20 | 5 of 20 |

- The meter of runs trips in no more sessions than the average of a fifth in any display pattern of the simulation. Safari's worker timer still trips in every session, as it should.
- At 240 Hz, 2 ms of lateness is half a period, and every meter trips in most sessions.
- The simulation fed each meter callback times on a display's refreshes, with random lateness, skipped refreshes, slow cadences, rate switches and Safari's timer. The unit tests hold the 144 Hz worker and two screen switches.

A temporary probe counted the drawing worker's pacing on the same Mac in Chrome 156, on its 120 Hz screen. It drew S4 at High on WebGPU from the dev server, with the governor off, in four page loads of 30 s per meter. The loads alternated between the meters, under the GPU lock, at a 5-minute load of 7 to 10.

| Meter | Worker readings off the list | Loads turned timer-driven | Holds started | Frames refused, each a skipped refresh |
| --- | --- | --- | --- | --- |
| Average of a fifth | 25 of 372, at 124 to 131 Hz | 3 of 4 | 30 | 18 of 11,979 |
| Average of 40% | 0 of 372 | 0 of 4 | 0 | 0 of 11,979 |

The probe has not yet run on the meter of runs.

The GPU check of the fix read 120 Hz in all 12 runs of the new build. The baseline read 124 Hz in 2 of its 12 runs: `GPU-Checked: c3cd7940e..19bb1cf82 passed`.
