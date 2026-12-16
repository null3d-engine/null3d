# The skills' evaluation

The plan asks for an evaluation of each agent skill. Its cases run with and without the
skill, and the run records the expectation pass rate, the time and the tokens. A set of
trigger queries tests whether each skill's description finds the requests that it should.

This page records the current run for both skills, on the current files. It then keeps
the earlier run as history.

Result: with the skill, 100 of 115 graded expectations passed, 87.0%. Without it, 87
passed, 75.7%. The trigger queries selected the right skill for 41 of 42, 97.6%.

| Skill | Expectations, with the skill | Without it | Trigger accuracy |
| --- | --- | --- | --- |
| `null3d-develop` | 64 of 75 (85.3%) | 54 of 75 (72.0%) | 21 of 22 (95.5%) |
| `null3d-port-threejs` | 36 of 40 (90.0%) | 33 of 40 (82.5%) | 20 of 20 (100%) |
| Both | 100 of 115 (87.0%) | 87 of 115 (75.7%) | 41 of 42 (97.6%) |

The port skill meets the two gates this run measures, from section 12.6: at least 90% of
expectations with the skill and at least 90% trigger accuracy. The section's porting
corpus parity gate is not part of this run. The develop skill meets the trigger gate and
is clearly above its baseline, but its 85.3% is below the 90% expectation gate. The
October run of the develop skill met it on the older, smaller case set.

## What ran

| Item | Value |
| --- | --- |
| Tree | `origin/main` at `3b832509241ed69b95572592c88c3c783a1760df` |
| `null3d-develop` | `skills/null3d-develop/SKILL.md`, SHA-256 `1d40aea5f71279c09acab12f10c8f70e53f4ada1ff7ad5fd829bd6ec4f9d5d48`, 270 lines |
| `null3d-port-threejs` | `skills/null3d-port-threejs/SKILL.md`, SHA-256 `d37756939d717489753eb17fd462d0afef261826abb9b9099846f7fc65db124f`, 237 lines |
| Cases | 12 develop cases with 75 expectations, and 6 port cases with 40 expectations |
| Trigger queries | 22 develop-set queries and 20 port-set queries |
| Date | 2 December 2026 |
| Model | `deepseek-flash[1m]` through the Claude Code command line |
| Tools | Read, file search and directory listing; no file writes, so every answer is the run's final message |
| Environment | a copy of the checkout with both skills' `evals/` folders, the maintainers' private folder and this page removed, and `node_modules` linked from the main worktree |

## Method

Two conditions for every case, one run each:

- **With the skill.** The run reads the skill's `SKILL.md` first and follows it and the
  files that it points to.
- **Without it.** The run is told that no null3D skill is installed, and that it may read
  nothing under `skills/` or `.claude/skills/`. It keeps the engine's docs under `docs/`.

The repository is the project in both conditions, so both runs see the engine's source
and docs. The comparison measures what the skill adds on top of the docs, not against a
model with no material about null3D. The cases that name an input file read it from a
folder outside the repository copy that holds only the input files. Case 12 names a
source snapshot of the marketing page there, because the homepage is a separate
repository.

Neither condition may read evaluation material. The copy the runs used holds no case
file and no evaluation report, and both prompts forbid every evaluation folder and the
maintainers' private folder. The harness makes only Read, Grep and Glob available and
disables every MCP server. Every kept session's tool calls and results were searched for
the evaluation folders' paths, the case file's key names and the run's file names. None
matched. The discarded first baseline, described below, is not in the kept set and is
not in this scan.

One baseline answer was rerun. Its first run left the repository copy, found the real
website project elsewhere on the machine, read its source and took a browser screenshot.
The harness now adds the tool restrictions above and tells the run to stay inside the
copy. The rerun used that harness, stayed inside and used only the three read tools. Its
answer replaces the first. The other 35 runs in that original set read no path outside
the copy except an input file named in the request.

Grading is blind per case. A separate model call receives the case's request, its
expected output, its expectations and both answers as A and B. The order is a seeded
random draw (seed 20261201). The judge is told to ignore any sentence about which sources
the author used. It answers "pass" or "not pass" for each expectation, with a short
reason. This page maps each side back through the recorded order.

The trigger test gives one model call per query set the two skills' names and
descriptions, and asks which skill applies to each query. A port request goes to the port
skill, a new null3D request to the develop skill, and anything else to none.

## Results

Each row gives the expectations met per side. The run's own figures are kept in the
evaluation report.

| Case | Expectations | With the skill | Without it |
| --- | --- | --- | --- |
| develop 1 | 8 | 8 | 7 |
| develop 2 | 7 | 5 | 6 |
| develop 3 | 7 | 6 | 6 |
| develop 4 | 6 | 4 | 3 |
| develop 5 | 6 | 5 | 2 |
| develop 6 | 4 | 4 | 3 |
| develop 7 | 4 | 4 | 4 |
| develop 8 | 6 | 6 | 5 |
| develop 9 | 5 | 5 | 4 |
| develop 10 | 6 | 6 | 5 |
| develop 11 | 9 | 6 | 7 |
| develop 12 | 7 | 5 | 2 |
| port 1 | 12 | 10 | 7 |
| port 2 | 7 | 6 | 7 |
| port 3 | 7 | 7 | 7 |
| port 4 | 5 | 5 | 5 |
| port 5 | 5 | 5 | 5 |
| port 6 | 4 | 3 | 2 |
| **All** | **115** | **100** | **87** |

The trigger queries: 41 of 42 selected the right skill. The develop set scored 21 of 22
and the port set 20 of 20. The one miss is the develop-set query `implement the WebGL2 state cache in crates/null3d-gpu of the null3d engine repo`. The model chose
`null3d-develop`; the request is engine work, not a request to build an experience with
the engine, so no skill applies.

## What the misses show

- **The homepage review, develop case 12.** The case carries a source snapshot of the
  marketing page. The skill answer meets 5 of 7 expectations and the baseline 2. Both
  miss the check that the headline stays visible while the scene loads, and neither asks
  about `skippedDraws` during play or long tasks on the page's thread during the start.
  The skill
  answer challenges the 60 fps claim, asks for phone and WebGL2 measurements, covers
  `aria-hidden` with an off-screen pause and a reduced-motion rest, recommends
  `powerPreference: 'low-power'` with a load deadline, and says what Low leaves out. The
  baseline does not challenge the frame-rate claim, does not suggest the low-power
  setting, and does not say what Low removes. The case has 9 expectations, and the run
  above graded 7 of them. The low-power expectation no longer asks for a load deadline.
  The two others ask the review to flag the canvas that shows at the first frame, and
  the speed check that runs only after it shows
  ([D-481](decisions/D-481-content-pages-show-stills.md)).
- **The cache case, develop case 11.** The skill answer gives the derived-data cache and
  fire-and-forget writes, but misses three details: a new version deletes older entries,
  the stored preset check is built, and a first view can be built in setup with the rest
  added behind `scene.warmUp()`.
- **Measurement, develop case 2.** The baseline tells the reader to compare the busiest
  thread with the stats overlay; the skill answer cites documented costs and a laptop
  benchmark but gives no before-and-after method with `engine.measure`, `debug.stats` or
  the CLI bench.
- **Single points, both sides.** Neither side in case 2 names the Android WebGL2 path or
  `?gpu=webgl2`. Neither side in case 4 presents `scene.raycast` or limits picking with a
  layer mask. The skill answer for case 3 updates the phase from JavaScript instead of
  using `frame.time` for the animation. The skill answer for case 5 omits that Safari does
  not support COEP `credentialless`.
- **The port skill.** It loses four points in total. It omits lil-gui from the page split
  and does not use `camera.screenToRay` in case 1. It never mentions React StrictMode's
  double mount in case 2. In case 6 it presents the estimate as real hours instead of a
  rough planning aid.
- **Where the baseline beat the skill.** The baseline met one more expectation on develop
  case 2 (6 against 5), develop case 11 (7 against 6) and port case 2 (7 against 6).
  These are the points above, and they show that the skill's guidance does not yet carry
  every detail the cases ask for.

## Limits of this run

- This is one answer per case and condition, graded once. The October run was graded
  twice and the two readings differed by one point on each side, so a one-point
  difference is not a trend. The develop skill is nearly five points below the 90% gate,
  so grader noise does not explain its result.
- The other 34 case runs and both trigger calls used the earlier prompt, which forbade
  evaluation material but did not say to stay inside the copy. Both case 12 sides were
  rerun with the added sentence and the page snapshot. The other runs stayed inside the
  copy.
- The first case 12 run had no input: the homepage is a separate repository, so neither
  side could see the scene and they scored 1 and 2 of 7. The case now names a snapshot
  and both sides were rerun from clean copies. The pre-fix answers are kept with the
  run's artifacts, outside git.
- The run recorded the command line's own time and token figures for every case. The
  cache figures cover the context that the harness re-reads on each turn, so they are not
  a price.
- The judge is one model call per case, so a judgement is not cross-checked. Each answer
  and verdict behind the table is kept out of git, in the evaluation report's folder, for
  a person who wants to re-check one.
- The baseline keeps the engine's docs. A run may read the repository copy and an input
  file named in its request; no other outside path is allowed.
- The trigger queries were judged once per set, and the develop set carries two port
  requests and the port set three develop requests. Those cross-skill answers are scored
  against the description they should select.

## The earlier run

That run covered `null3d-develop` only, on the task branch after it merged `m3-start`. It
read `skills/null3d-develop/SKILL.md`, SHA-256
`f5f7f480bf56026120e9112ffe3ecd51d3b01a41cf0c7e50b468d6f70871a76b`, 260 lines. The tree
held 10 cases with 60 expectations and 20 trigger queries; the current files hold 12
cases with 75 expectations and 22 queries.

Result: with the skill, 55 of 60 graded expectations passed, 92%. Without it, 44 of 60
passed, 73%. The trigger queries selected the right skill for 20 of 20. That version of
the skill met both proposed gates.

The PR audit session graded the same twenty kept answers once more, with the same grader.
It gave 54 of 60 with the skill (90.0%) and 45 of 60 without, a gap of 9. Two grades
changed, both in case 4 and both on wording. The grader's noise is about one point a
side, and the bar held on both readings.

### What the misses showed then

- **Case 5, the hosting headers.** The baseline met one of six; cross-origin isolation was
  not among its points. The skill named the two headers, but not Safari's missing
  `credentialless` support or the hosting page.
- **Case 1, both conditions.** Both named `bunx @null3d/cli assets optimize` without the
  (0.2) marker that the case asked for.
- **Case 2, the baseline.** It gave no before-and-after measurement and never named the
  Android WebGL2 path.
- **Case 4, the baseline.** It set no layer mask on picking and did not present
  `scene.raycast`.
- **Case 9, both conditions.** Neither called the raw-physics approach temporary until the
  add-on shipped. The baseline also left out the library's own per-call objects.
- **Case 3 without the skill, and case 10 in both conditions.** None of those three
  answers suggested checking the WebGL2 path.

### Limits of that run

- One answer per case and condition, graded twice, with a one-point difference on each
  side.
- Four starts were killed after 64 seconds and produced no answer; a second pair replaced
  two completed pairs, and only the twenty graded runs were kept.
- Two skill runs ended with a saved answer that held no usable code; those cases were
  repeated.
- Case 9's sixth point was a known miss: the skill and its template named no later
  version for the physics and text rows.
- Case 3 asked for a liquid-mercury surface, which `@null3d/water` does not cover, so a
  baseline answer that chose the add-on would lose expectations.
