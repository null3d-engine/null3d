# D-220: One job builds the production pages of the browser tests

Status: decided and built. Task: none.

Summary: One job, `browser-production`, builds the production pages of the browser tests once, in three parts, and runs their tests. Every other browser job leaves them out, which saves about 4.7 minutes in each of 48 jobs of a full run. In run 39554447893 every browser job built those pages, for 283 s on average, while only 2 of the 40 shards read them.

## Question

In full CI run 39554447893, most browser shards took 15 to 25 minutes. Their model said about 10. Where did the rest go, and did the work belong in every shard?

## Rule

[D-218](D-218-efficient-ci-jobs.md): a job does a piece of work only when no other job does the same work on the same inputs, and only the work that its own checks need.

## Data

| Measure | Result |
| --- | --- |
| The production build before the first test, in each of the 40 browser shards of run 39554447893 | 237 to 353 s, 283 s on average, 184 runner minutes in all |
| The same build in the other browser jobs of that run: the alone tests, the showcase HUD, the city and the skill sketches | 253 to 364 s each |
| Shards that ran a test of the production build projects | 2 of 40, for 366 s and 408 s of test time |
| The production build projects' tests | 120 tests and 12 that run alone, in 8 files; 774 s of test time in that run |
| One page's production build in `target/production-pages` | about 2.5 GB in 6,275 files, since each page bundles the whole shader set |
| The slowest shard with weights untuned since the test list grew, modelled over the test list without the production build | 60.5 minutes of tests |
| The slowest shard with weights from this run | 10.4 minutes of tests |

How the data was produced: the logs of the run's browser jobs, from the line that starts the browser run to the line that starts the first test, and the times of the production build projects' tests in them. The shard model of `bun run test:browser-times`, over run 39554447893 with 40 shards, modelled the shards.

## Decision

- `bun run build:test-pages` holds the build, up to four pages at a time. Each page, or the pages that it names, writes into a folder of its own, and the folders merge into the output folder. The Playwright config runs it before the production server, unless `NULL3D_PRODUCTION_PAGES` says otherwise.
- With `NULL3D_PRODUCTION_PAGES=skip`, a run starts no production server and has no production build project. The `browser`, `browser-alone`, `browser-city`, `showcase` and `skill-sketches` jobs set it.
- `browser-production` builds the pages once. Then it runs the production build project, and then that project's tests that run alone, one at a time. Both runs set `NULL3D_PRODUCTION_PAGES=prebuilt`, which serves the built pages and builds none. Playwright runs projects side by side, so the tests that run alone need a run of their own to have the machine to themselves.
- The job runs in three parts. Each part builds only the pages that its test files load, and only the engine test page builds in two of them ([Three parts, and no CDN build](#three-parts-and-no-cdn-build)).
- The 40 shards' weights come from the times of run 39554447893 over the test list without the production build.

## Three parts, and no CDN build

As one job, in full run 39813231961, it took 18 minutes. The build took 314 s, the tests 611 s and the tests that run alone 133 s.

| Measure | Result |
| --- | --- |
| The CDN build, the first step of the build | 52 s, read by no production build test |
| Each page's build, one after another | 29 to 43 s |
| One page's build on a Mac | 44 s, one core, 9.2 GB at its peak (12 GB resident) |
| Shader files that each page's build writes | 6,010, of which 5,574 are the same file under the same name in every page |
| Test time of the files that load the engine test page: engine, glTF, KTX2, CDN and the policy test | 833 s, and 121 s that run alone |
| Test time of the errors, sketch shaders and stats files | 242 s |

- Only `cdn-script-tag.spec.ts` reads the CDN build, and it runs in the `browser` shards, which make the build themselves. So the job does not make it.
- A page's build reads about a gigabyte, so a part's pages build side by side, up to four at once. The job still splits by test file, so each part builds only the pages that its tests load. A test file needs every page whose HTML it names.
- Of the glTF tests, only one check loads the engine test page: a page without glTF files downloads no part of the loader. That check is about the engine test page, so it sits in `engine.spec.ts`, beside the check that such a page downloads no first-use file. The loader's file patterns sit in `tests/lib/gltf-loader-files.ts`, which both files read. Its test file, `gltf.spec.ts`, loads only `gltf-files.html`, so it can run in any part at the cost of that one page.

### The rule that sets the count of parts

The parts keep the browser shards' rule ([Image tests](../image-tests.md#ci)). A part's tests at twice their time, with its page builds and 2.3 minutes of setup, stay under 22 minutes. A slow runner then still ends well inside the job's limit of 25 minutes.

| Part | Pages built | Tests | Page builds | The rule | The whole job |
| --- | --- | --- | --- | --- | --- |
| The engine, readiness marks and glTF tests | 2 | 8.2 minutes | 0.5 minutes | 19.2 minutes | 11.2 minutes |
| The policy, path fallback, KTX2, errors and CDN tests, and the tests that run alone | 5 | 6.6 minutes | 2.1 minutes | 17.6 minutes | 11.3 minutes |
| The sketch shaders, stats, runtime levels, residency, later groups, build-ahead and pipeline parity tests | 7 | 5.1 minutes | 2.6 minutes | 15.1 minutes | 10.0 minutes |

These are the times of run 51941537178, the first of this split. Run 51937948196 came before it, with the errors tests in the third part and path fallback tests that calibrated. Its second and third parts gave 23.9 and 22.3 minutes by the rule. Without the errors tests, the third part's times in that run give about 20.9 minutes.

- Two parts do not meet the rule. The job's tests take 19.9 minutes in all in that run, so each of two even parts takes 10 minutes. By the rule that is over 22 minutes before any page builds.
- Three parts meet it. They build the engine test page twice, which costs one more page build of about half a minute.
- The tests of `engine.spec.ts` that run alone run in the second part, beside the policy test's own. In the first part they would add about 2 minutes to the longest test file. The workflow's `alone` names the files whose tests that run alone a part runs.
- `path-fallback.spec.ts` and `content-security-policy.spec.ts` run their tests in parallel. Each test opens pages of its own. In order, one file holds one worker while the second worker has nothing left to run.

### Pages that name their preset

The KTX2, glTF, errors and sketch shaders pages name the preset Low, and the texture cache and path fallback tests name it in the page's address. A page that leaves the preset to the engine calibrates for up to 6 seconds at each start ([D-489](D-489-calibration-at-first-run.md)). Each test starts with an empty browser profile, so no start finds a stored result. None of these tests reads the calibration.

The cost multiplies in the worker-close checks of `content-security-policy.spec.ts`. Each of the five opens 20 browser contexts, because the fault that they look for comes and goes. The engine test page still leaves the preset to the engine. So the production build's tests cover a start that calibrates, under the strict policy too. The two path fallback tests of the starter project leave it to the engine as well, so they cover a refused shader at such a start. The other 13 tests of that file start the engine up to four times each. On one machine the file's 15 tests took 379 s of worker time without the preset and 131 s with it.

| Test time on CI's runners | Before the calibration (runs 51622859725, 51685257320 and 51749627914) | With it, and no named preset (runs 51833747718, 51847453203, 51911560913 and 51929586048) |
| --- | --- | --- |
| `content-security-policy.spec.ts` | 230 to 408 s | 703 to 930 s |
| `gltf.spec.ts` | 77 to 105 s | 434 to 531 s |
| `errors.spec.ts` | 99 to 110 s | 144 to 184 s |
| `ktx2.spec.ts` | 85 to 106 s | 129 to 183 s |

- The production server waits for its port, not the engine test page, since one part builds no engine test page. A part's run names its test files before `--project`, which takes every name that follows it.

### The builds run side by side

Measured on a Mac at `02528d7dd` with the side-by-side build: one page's build took 9 s and read 1.0 GB at its peak. Four at once took 19 s and read 3.9 GB, and all seven took 22 s in two rounds of four and three. Each build writes into a folder of its own, and the folders merge by rename when the builds finish.

## Consequences

- `tests/playwright.config.ts` reads the switch, whose name `tests/lib/server.ts` holds. `tools/shard-times.ts` lists the tests with the switch at `skip`, as the shards run them.
- `tools/lib/ci-workflow.test.ts` checks that only `browser-production` builds the pages, and that every other job that runs the browser tests sets the switch to `skip`. It also checks that each production build test file runs in one part, that its tests that run alone run in one part, and that the job's steps run each of those lists. Each part must build every page whose HTML its files name, and no other page. `tests/lib/server.ts` holds the lists of pages and test files.
- [Image tests](../image-tests.md#ci) describes the job, and AGENTS.md names the command.
