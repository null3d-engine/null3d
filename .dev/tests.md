# Test memory

The unit tests run in a few processes, one for each group of them, so what each test holds adds to its group's peak. This guide covers that cost, the rules that keep a test small, and the ceiling the unit script sets. It also covers the fuzz harness, which feeds broken files to every reader of a user's files. [AGENTS.md](../AGENTS.md) lists the commands, and [Image tests](image-tests.md) covers the browser tests.

## How the unit run works

- `bun run test` builds the shaders, then runs `bun test` over the tools, the packages, the benchmark scenes and pages, `tests/lib` and the demos.
- That is a group for each package, and one each for the tools, the benchmark's scenes and pages, `tests/lib` and the demos (`tests/unit.ts`).
- The groups go longest first, by the seconds each took in a whole run, which the list carries. A lane takes the next group as soon as the one it holds ends. Long groups first therefore keep both lanes busy to the end. With them last, one lane empties while the other still works (`tests/lib/unit-groups.ts`).
- The demos' group names every top-level folder under `examples/` that holds a test file, at any depth. A demo folder that arrives with a test then joins the run without an edit (`tests/lib/unit-groups.ts`).
- Each group is a `bun test` of its own. One invocation holds everything it finds in one process, so a group's peak is what its files hold together. Two groups that work run at once, so the run's peak is about those two together rather than one group's. The run lasts as long as its groups take, split across the two lanes. The ceiling applies to each group, so a full pair may reach twice it.
- The engine's tests that wait on real time run in a third lane from the start of the run (`ENGINE_WAITS` in `tests/lib/unit-groups.ts`). They wait for minutes and hold little memory, so they cost the two working lanes nearly nothing.
- The generated shader set is the largest thing a test can hold: several gigabytes of JavaScript source on disk. Git does not keep it; the build writes it. A project takes it from the release asset or builds it; `NULL3D_ENGINE_SHADERS` names a folder to use instead, such as a checkout's `packages/engine/src/generated`. CI's package test sets it, and the fresh-project test passes that folder to each of its steps when the caller has not named one. Without the folder it would build the whole set with the single-threaded wasm compiler, which takes longer than any job on a runner.
- A single file that imports the whole set makes the process large on its own. The same file that reads the set's text costs a fraction of that.
- A generated set is not the only thing a test holds for good. The WebAssembly texture transcoder's heap grows when a check feeds it hostile files, and it does not shrink, so a check that does that holds every growth it has made. Changed files of a few kilobytes each took a test that fed them to it to 1.7 GB of memory. So the fuzz harness feeds the transcoder in a process of its own, as [Fuzzing](#fuzzing) says.
- The script leaves out the checks that hold gigabytes, and caps the run. `bun run test:heavy` runs those checks, each in a process of its own under a ceiling of its own (`tests/heavy-checks.ts`). Both read one list of them, `tests/lib/heavy-checks.ts`: a file the unit run left out and no runner named would run nowhere, and the two halves of the list must not drift apart. CI runs them in its `heavy-checks` job.
- The files of a group run in the order that the filesystem hands them over. That order is stable on one machine, and it differs between machines. A test that installs a stand-in for a global, such as `Worker`, cannot rely on being the first to touch it. So the order can hide a fault on one machine and show it on another. A test that changes a state of the thread, such as the stopped flag of the helper workers, puts it back after every test of its file. Otherwise the next file starts with it. A worker starter that keeps the constructor of its first start is such a fault. A test's stand-in installed later goes unused, and its probe talks to a real worker. The fault is in the starter, not in the test. A page that replaces its `Worker` breaks the same way, because the cache holds a constructor that the caller has put aside.
- A test that leaves a timer running passes it to the next files in its group. `TextureLoadProgress` keeps a heartbeat while a texture load waits. It schedules its next report a second later, and it is unref'ed so the process still exits. Tests that make one stop it after each test, as `scene/texture-progress.test.ts` and `scene/residency.test.ts` do. Otherwise a file that records `setTimeout` calls sees the heartbeat's timers (`scene/textures.test.ts`).

## Forcing the order the files run in

A failure that only CI shows, in a check that installs a stand-in for a global, is worth forcing the order for. A preload that starts one worker brings the fault out on any machine. Make a file that calls `spawnWorker(() => ({}) as Worker, error)`, and run it before the one test file:

```sh
bun test --preload ./start-one-worker.ts --conditions=null3d-source packages/engine/src/page/capabilities.test.ts
```

A folder whose copy of the file that starts the worker is named to run before a copy of the failing test works as well.

## What the run costs when tests hold the set

These figures come from a unit run in which tests imported the generated set, and the bundler builds ran in the shared process.

| Work | Peak memory | Time |
| --- | --- | --- |
| The whole unit run | 12.5 GB | about 15 minutes |
| `tests/lib/runs.test.ts`, which plans every page of a run | 6.4 GB | 57 s |
| `packages/engine/src/gpu/webgl2/programs.test.ts` | 4.3 GB | 83 s |
| `tests/lib/jitter.test.ts`, a small file that imports the checks plan | 4.2 GB | 32 s |
| Importing the checks plan alone | 4.1 GB | 37 s |
| One file that imports all 1,343 generated modules | 3.6 GB | 19 seconds |
| The same program count, read from the modules' text | 69 MB | 1 second |

The last row is the shape to copy. A count, a size or a name is almost always readable from the file's text, and it costs about a hundredth of the memory.

The largest single cause is not a file that reads the set but two that build it. In that run the packages group, in a process of its own, cost 12.3 GB. Most of that was two of its checks: the tree-shaking check at 7.8 GB, and the release check at 5.6 GB. Each built the engine with the bundler, whose bundle held the whole shader set and a copy of it.

Several helper agents that each run such a unit run on one machine push it past 70 GB, and the session has to stop. So a test that holds a generated set in memory is slow, and it can take the machine down with it.

## What the same checks cost under the rules

| Work | Peak memory | Time |
| --- | --- | --- |
| The whole unit run, one group at a time | 2.5 GB | 312 s |
| The whole unit run, two groups at a time, without the third lane | 4.0 GB | 168 s |
| `tests/lib/runs.test.ts` | 422 MB | 4 s |
| `tests/lib/jitter.test.ts` | 291 MB | 9 s |
| Importing the checks plan alone | 267 MB | 5 s |
| Reading the set's text for its counts | 108 MB | 4 s |
| `bun run typecheck`, at most eight projects at once | 3.9 GB, or 2.1 GB with current incremental records | 150 s, or 44 s with current records, on a Mac at a load of 88 to 109; one project after another took 481 s at a load of about 50 |
| `tests/lib/shader-set.test.ts`, in a process of its own | 5.3 GB | 60 s |
| `packages/engine/src/gpu/webgl2/programs.test.ts`, in a process of its own | 4.2 GB | 48 s |
| Each tree-shaking check (`tree-shaking-vec3.test.ts`, `tree-shaking-quat.test.ts`), in a process of its own, without the shader text | about 1.5 GB | not measured |

The checks that hold gigabytes run one process at a time, each under a ceiling set from its own
figure. The release builds cost the most, because the engine's whole shader set is in
the bundle they read and in the bundler's copy of it. What a group of the unit run holds is bounded
by the group, and the run's peak is the two groups that ran together rather than the sum of every
file's memory.

## Rules

1. Read a count, a size or a name from the generated file's text. Import generated modules only when a test needs their values, and then only the modules it needs.
2. Load one part at a time and drop it before the next. Never hold every part of a set at once, and never merge the parts into one map to learn something a count gives.
3. A check that must compare against the whole set, or that builds the engine with its shaders in it, runs in its own process, through its own script. The unit run is shared, so such a check makes every other test pay for it.
4. Measure a test that touches generated data. Run it alone under `/usr/bin/time -l` and read the `maximum resident set size` line. On Linux, `/usr/bin/time -v` gives the same figure on its `Maximum resident set size` line. Put the figure in the branch notes when the test changes.
5. Keep fixtures small, and read them one file at a time. Tests that need the large sample content use the shared cache that [Sample content](sample-content.md) describes.
6. When a check grows past the ceiling, split it rather than raising the ceiling. The ceiling exists to make a fault visible as a failed test, not to end a run with a dead machine.
7. A check gets the budget the run states (`checkTimeoutMs` in `tests/lib/run-budget.ts`). Bun's default of five seconds is a budget, not a measurement. The checks that map a glow at every canvas take 0.64 and 0.90 seconds idle and 7.0 and 8.7 seconds loaded, about tenfold, so a check that computes is at risk long before it looks slow. So the budget is 30 seconds times the machine's 1-minute load per core when a group starts, rounded up, from 1 to 4. An idle machine, or one loaded at most to its core count, gets 30 seconds, and a load of 71 on 18 cores gets 120. The run's line for a group names a budget above 30 seconds. A check that hangs waits for the budget. A check that waits on the clock rather than the load, such as a runner page or a lock, needs nothing of its own.
8. A check, a setup or teardown hook (`beforeAll`, `beforeEach`, `afterAll`, `afterEach` or `onTestFinished`), or a file that states its own budget writes it as `scaledBudget(ms)`, or as a constant of the same file that holds such a call. The helper multiplies the budget by the run's factor. The run hands that factor to each group's process in the environment, so both budgets grow from one reading. The run counts its own lanes as load, so two lanes give every group at least a factor of two: the lanes share the machine from the first second, while the load average is a minute long and still reads idle. A file that `bun test` runs alone reads the load itself. A stated budget wins over the run's, so a fixed one can be the smaller of the two on a loaded machine. A file that sets 60 seconds can then time out at 60 seconds while the run gives 120. A child process that a check starts takes its time limit from `scaledBudget` too, or it dies before the check's budget ends. The check in `tests/lib/bare-budgets.test.ts` fails on any other form of stated budget, such as a number or a constant that holds one. It reads only calls of the names that the file imports from `bun:test`. A local name that hides one of them, such as a `test` that holds a helper, is no check.
9. A page or a run that proves something by a picture must prove it read the change first. It can miss the change in two ways. Settings that a page puts on a sketch's address are lost if the sketch never sees the query. The sketch then draws its own defaults, and every variant is one picture. Have the sketch post back the values it built, and report them beside the frame. And a dev server answers a sketch address whose query carries a `v=` value with `Cache-Control: max-age=31536000, immutable`. Any other address, with or without a query, answers `no-cache`. A browser may then keep the first module it fetched. The test that settles freshness is a marker: open the page twice with two markers and have the sketch report the one it read. Run it before drawing the frame that decides something, not after.
10. Hand `bun test` each path with `./` in front (`exactTestPath` in `tests/lib/test-paths.ts`). Without it, `bun test` reads the path as a filter. It searches every folder of the checkout for test files, and runs every file whose path contains the text. In a checkout whose `target` folder holds 86 GB, the search takes 2.8 s for one file. Under a load near 88, the build log test then timed out in 10 of 20 runs. With `./` it timed out in 0 of 20, at a load of 72 to 86. The filter also makes the `tools` group run `packages/cli/src/devtools.test.ts` a second time, because its path contains the text. The `./` cures only a single file's run. In the whole `tools` group, the build log test can still stop at 90 s with `./` paths, for a cause not yet found.

11. A local server that a person opens, or that another machine reaches, serves HTTPS by default. A secure origin is what makes WebGPU, and so the High and Ultra presets, available. The browser tests and the other loopback-only harnesses opt out with `NULL3D_HTTPS=0`: the loopback is a secure origin already, and CI has no local certificate. `startServer` serves HTTPS unless its caller passes `false`. `startServerAt` and `startPreview` opt out because their callers reach them over the loopback.

## The ceiling

- The unit script caps the run with `NULL3D_TEST_MEMORY_MIB` and runs `tests/lib/memory-ceiling.ts` as a preload. That watch reads the run's own memory ten times a second. A run that holds more than the ceiling stops with a message that names it, rather than growing until another agent suffers. `bun run test:heavy` sets the same variable for each check's process.
- A run that does not set the variable is not capped, so a developer who runs `bun test` directly keeps their own limits.
- The watch reads memory between turns of the event loop. A burst that one synchronous step holds is caught at that step's next turn.
- Bun's own knobs are not ceilings. `BUN_JSC_forceRAMSize` and `--max-old-space-size` set the size that the JavaScript heap grows towards. A run that allocates fast passes them without failing: a process held 2 GB with `BUN_JSC_forceRAMSize` at 512 MB, and exited 0.
- With the shader set as M2 splits it, one bundler build of the engine holds 5.2 to 9.6 GB, depending on the run. So the checks that build the engine run one build each, in a process of its own: two tree-shaking checks, two release renderer checks and the release runner check. The two release renderer checks' ceilings are 12,288 MiB each, and the release runner's is 4,096. A CI runner holds 16 GB, so the ceiling guards a runaway and not a machine's worth of memory.
- A tree-shaking check builds without the shader text. `tests/lib/tree-shaking-build.ts` points every shader module at an empty module, in the page's build and the workers' builds alike. With the text, the quaternion check held 12,390 MiB and 12,474 MiB in two CI runs, past a ceiling of 12,288 MiB. One build cannot be split. The checks read only the math helpers' code, so they test the same thing without it. Each holds about 1.5 GB, against 15.5 GB with the text on a Mac, and its ceiling is 3,072 MiB.
- The release renderer check builds the production and the development bundle as two checks, one for each build. In one process the two builds reach 12,484 MiB, past the ceiling. The release check proves the markers are absent, and the development check proves they are present, so neither proof depends on the other build having finished.
- A page build of the add-on check reads the engine's 2.8 GB shader set as the files that the shared shader build wrote, linked beside each script that names them, so no shader bytes pass through the bundler. Bundled, the set made CI hold 13,120 MiB. The linked build peaks at 720 to 818 MiB on a Mac and takes 8 s, and its maps carry no source text. CI Linux has read about a quarter higher for this build, near 1,020 MiB. A Mac now reads 1,154 MiB, above that range, for a cause that is not yet known. The check's ceiling is 1,280 MiB, a bound on that growth (`tests/lib/heavy-checks.ts`). [D-225](decisions/D-225-addon-listing-check.md) gives the figures and the reason.
- The masked transmission's permutations grew the generated set by 7.2 per cent, and the checks that read it grew too. The WebGL2 programs check reads every GLSL build, and one process that holds them all reaches 16,839 MiB on a Mac. It runs in four parts, each in a process of its own. A part reads every fourth build and holds about 6,000 MiB. A part that passes its 7,680 MiB ceiling takes one more part. The WebGPU pipelines check reads the WGSL side of a build alone, which is what a pipeline layout comes from. The WGSL modules are 258 MB of the set's 3.3 GB of module text. The check holds 1,599 MiB, against 10,251 MiB for every module of both targets. `tests/lib/shader-builds.ts` reads them. A test beside it checks that every module of builds names its target.
- The ceiling is the smallest figure the measured run fits under, with room for a busy machine. [Branches and parallel work](pull-requests.md) covers why the machine matters: several copies of the repository run at once during parallel work.
- Raise the ceiling only for a measured need, and say in the commit message what needed it. A test that needs more than the ceiling usually needs splitting.
- A check that reaches its ceiling stops with exit status 1. Its message names the ceiling and the variable that set it, and points here. Split the check, or give it a process of its own with a ceiling of its own, as `tests/heavy-checks.ts` does.

## Finding a heavy test

- Run each group on its own and keep the peak figures: `bun test tools`, then `bun test packages`, then `bun test tests/lib`. The heaviest file shows itself.
- `/usr/bin/time -l bun test <file>` prints the peak memory of that one file in bytes.
- Measure a group as well as its files: one invocation holds everything it finds, so its peak shows a cause that no single file shows. `bun test packages` peaked at 12.3 GB, which was two of its files at 7.8 GB and 5.6 GB that each build the engine, and no one file looked like the cause of the run.
- A file whose peak is far above its work is usually importing a generated set, merging parts, or holding a decoded asset. All three have a cheaper shape.

## Fuzzing

`bun run fuzz` feeds changed copies of seed files to every reader that takes the bytes of a file that a user supplies. It fails when a reader crashes, traps, hangs or allocates past what its input allows, instead of refusing the file with an error of its own. Each reader is a target: the TypeScript ones in `tests/lib/fuzz/targets.ts`, and the Rust ones as the tests of the `null3d-fuzz` crate (`crates/null3d-fuzz/tests/targets.rs`).

- A case changes a copy of one of its target's seeds one to four times. A change flips bits, sets bytes or writes values at the edges of the integer types. It can also add a little to a word, cut the file, or repeat, remove, fill or splice bytes. Text targets also change their numbers and lines. The glTF target also changes the values of a GLB file's JSON, and bytes of its binary chunk alone.
- A case's changes come from a generator seeded by the run's seed, the target's name and the case's number. A run therefore makes the same inputs on any machine and in any order, and one case runs again alone. The report gives counts only, never times.
- A case passes when the reader reads its input or refuses it with its own error. That is an error class of the reader's own, such as `GltfError`, or a plain `Error` for the readers that throw those, or an `Err` in Rust. A `TypeError`, a `RangeError`, a Rust panic, a trap in a WebAssembly module, a hang and an allocation past the allowance are faults.
- The allowance is the engine's own for a model file (`modelAllowance` in `packages/engine/src/scene/file-limits.ts`). One array may take 64 MiB and 32 bytes for each byte of the input, up to 1 GiB. A case's arrays together may take 8 times that. The image targets, `tga` and `height-maps`, take the larger of that and the format's own expansion. That expansion is 4,096 bytes for each byte of the file, up to the same 1 GiB. Deflate reaches 1,032 to 1, and the deepest PNG turns each 2-byte sample into 4 bytes. A run-length TGA reaches 512, and a JPEG's blocks code at least 28 pixels a byte. So a real image of several megabytes decodes without tripping the harness. The reader's own bound still holds the header to what the file can hold.
- On the TypeScript side, a guard wraps the constructors of `ArrayBuffer` and of every typed array (`tests/lib/fuzz/guard.ts`). An array past the allowance is never made. The fault names the reader's line that asked for it. Arrays that the runtime makes another way do not count against the allowance. Examples are a typed array's `slice`, `Buffer.alloc` and a plain array. The process's resident memory is checked in the case each time the counted arrays pass 64 MiB. It is checked again after the case, past 3 GiB. That stops a case that grows without end. The Rust side counts what the case's thread allocates. Once a case trips its allowance, every later allocation in it is refused. The line names the case or the seed file, so a reader that keeps allocating cannot take the machine's memory.
- Each TypeScript target runs in a process of its own. It writes each case's number before it runs the case. A case that writes nothing for 20 seconds is a hang. The command stops the process, names the case, and goes on from the next case. A Rust case has 60 seconds, since tests build the engine's crates without optimization. A hung seed check is stopped and named by its file too.
- Before its cases, each target reads every one of its seeds. A seed must read, unless its name starts with `refused-`: then it must be refused. The `refused-` seeds are inputs that break a reader without its bound, so every pass checks each bound again.

| Pass | Cases for each target | Where it runs |
| --- | --- | --- |
| Bounded, `bun run fuzz` | 10,000, and fewer for the costly readers | Each pull request. CI's `fuzz` job runs the TypeScript targets with `--only typescript`. The `rust-tests` parts run the Rust targets among the workspace's tests, with the same seed and count |
| Long, `bun run fuzz --long` | 1,000,000 | The Fuzz workflow (`.github/workflows/fuzz.yml`), once a day, with the run's number as its seed, so each run tries new cases. The Rust targets build with the `fuzz` profile, which optimizes and keeps a test build's overflow checks and unwinding |

On this computer, at a load average of 5, the bounded pass took 2.3 s for the TypeScript targets. The Rust targets took 14 s, with their test build cached. The blocker request takes most of that. One of its cases samples the module's default grid, which takes a test build about a quarter of a second, so it runs 40 cases.

### A fault, again

- A fault's report names its target, its case, its seed file and its changes. It keeps the input of the first case of each cause in `target/fuzz-inputs/<target>/`. The long Fuzz workflow uploads that folder when either side fails. On a pull request the Rust targets run in the `rust-tests` parts, which upload nothing; their seed reproduces the case.
- The `again` line of a fault names the run's seed as well as the target and the case, because the daily pass takes its seed from the run's number: the same case number under another seed makes another input. Add `--long` when the report came from the long pass. A Rust case that the allocator refused ends the process, so its run keeps the case's input first.
- The fix of a fault keeps its input as a `refused-` seed of the target. It also adds a unit test beside the reader, which fails without the fix.

### A new target

- A TypeScript reader gets an entry in `tests/lib/fuzz/targets.ts`: its name, the call, the test of its own refusal, and its changes. A Rust reader gets a test in `crates/null3d-fuzz/tests/targets.rs`.
- Its seeds go in `tests/fixtures/fuzz/<name>/`: small files that read, a few kilobytes each. `lamp/refused-tilts.ies` is the exception, at 360 KB: a reader that reads the rest of the file again for each line passes the hang limit only at that size. A writer of the engine or the tools makes some of them, through `tests/lib/fuzz/seeds.ts` or the Rust target's own list. After a format changes, `bun run fuzz --write-seeds` writes those again, and the seed check says when one no longer reads.
- The Rust tests read the seed folder, so CI's key of the Rust tests names it.

### The readers it covers

| Target | Reader | What it reads |
| --- | --- | --- |
| `gltf` | `readContainer`, `parseGltf` | glTF files in both forms, with meshopt and Draco data, through the shipped decoders |
| `gltf-stages` | `readStage`, `readStageBand` | The stage files of a staged model: levels and cluster bands |
| `ktx2` | `readKtx2Header`, the transcoder's task | KTX2 textures. A file whose header reads goes to the Basis transcoder, which must write the bytes that the header promises, and still work after a failure |
| `environment-map` | `readEnvironmentFile` | The KTX2 cube maps of `assets env` |
| `panorama` | `readPanorama` | Radiance and OpenEXR panoramas, in every compression the engine reads |
| `image-headers` | `imageSize` | The sizes in PNG, JPEG, WebP and AVIF headers, which the decoders read first |
| `lut` | `parseLut` | Color grading tables, `.cube` and `.3dl` |
| `lamp` | `readLampFile` | Lamp makers' photometric files, `.ies` |
| `baked-light` | `readBakedLight`, `readLightMapPayloads`, `metadataWarnings`, `checkLightMapPayloads` | Probe grids and light maps, a light map's payloads at the sizes its metadata gives, and the load's warnings and report, from seeds with unknown and provenance members |
| `cache-entries` | `readEntry` | Entries of the cache of derived data, which the browser's storage hands back |
| `recordings` | `decodeRecording` | Recordings of a sketch's input |
| `impostor-atlas` | `checkImpostorFile` | The JSON of `assets impostor` |
| `spz` | `decodeSpz` | SPZ splat clouds, gzip and zstd forms |
| `splat-stream-index` | `parseStreamIndex` | Splat stream indices |
| `ply`, `stl` | `readPlyData`, `readStl` | PLY and STL files for `assets convert`, text and binary |
| `tga` | `decodeTga` | TGA images for the asset commands |
| `height-maps` | `readHeights` | Height maps in 8-bit and 16-bit PNG and in JPEG, through `decodePngFile` and `decodeImage` |
| `fbx-obj` | `readUfbx` | FBX and OBJ files, through the ufbx reader in WebAssembly |
| `bvh` | `MeshBvh::from_bytes` | The mesh trees that a model file stores. A tree that reads must answer rays as its triangles do |
| `patch-tree` | `PatchTree::new` | The trees of cluster patches that a model file stores |
| `clip-request`, `clip-staging` | `clip_bytes`, `staged_tracks`, `resample`, `bake` | A clip's staging words, as the asset tool bakes them and as the engine resamples them on a skeleton |
| `mesh-bvh-request`, `blocker-request` | `mesh_bvh_bytes`, `blocker_bytes` | A model's mesh in the asset tool's requests to its Rust module |
| `environment-source` | `environment::source_size` | The Radiance and OpenEXR files of `assets env`, through the tool's own readers, with every OpenEXR compression the tool decodes, DWA included |
| `drawlist` | `drawlist::decode` | Draw lists. No file holds one, but the words cross threads, so the decoder is covered |

### The readers it leaves out

- The draw-list replay in `packages/engine/src/gpu/`. It makes the browser's GPU calls, which need a device, and the core writes its words in the same memory. No file reaches it. The harness covers the decoder.
- WGSL that the shader compiler reads. It is the developer's own source, which naga parses at build time, and naga's project fuzzes naga.
- glTF-Transform's reading in `assets optimize` and in the Vite plugin. It runs at build time on the developer's own files, and a fault stops the build with the library's error. The engine's parser, which the harness covers, reads what the tool writes.
- The browser's own decoders: images through `createImageBitmap`, sound through `decodeAudioData`, and video.
- The gapless header of an MP3 file, which the sound add-on reads before the browser decodes it (`mp3Gapless` in `packages/sound/src/bounds.ts`). Every read is clamped, its scan takes at most 4 KB, and the loader catches its errors.
- The notes that the engine keeps for itself in `localStorage`: the preset check, the pipeline list and the start marker. Each reads its JSON inside a `try` and counts any fault as empty storage.
- The files of the developer's own project that the tools read. They are command arguments, the test config, scripts, shader word lists, the compiler's stamp and build artifacts.

The glTF target reaches the Draco and meshopt decoders, but the engine catches every error from them, a trap in the WebAssembly module included, and refuses the file with its own E-code. The harness therefore counts such a trap as the engine's refusal, and it cannot report the trap itself. That handling is intended: a broken file fails with the engine's coded error. A fault inside either decoder still shows when the engine's error is not a refusal.

### Faults and their bounds

Each row is a fault that the harness finds in a reader without its bound.

| Reader | The fault without the bound | The bound | Test |
| --- | --- | --- | --- |
| `decodeSpz` | The decompressor throws its own `TypeError` on a damaged gzip or zstd stream. A stream inflates without end before the reader sees its header | E2104 names a stream that does not decompress. A stream inflates only to the bytes that its header needs, and a zstd stream only to its array's size | `spz.test.ts` |
| `readPlyData` | Two elements of one name share a map, so one has no column. A list's count past an array's length throws. An element of 100 billion items and no properties loops without end | Names are checked, an element with items has properties, and each count is checked against the data left | `convert.test.ts` |
| `decodeTga` | A 54-byte file's header makes 315 MB of arrays. A color map past the file is read past its end | Each side at most 16,384, the fewest bytes for the pixels before their arrays, and the color map within the file | `maps.test.ts` |
| `decodePngFile` | A header can ask for 34 GB: 2,147,483,647 pixels a row. fast-png's inflater, fflate, grew its buffer to 537 MB on a cut stream, and a cut file threw a `RangeError` | One header chunk, first. Each side at most 16,384. The image data inflates through zlib, never past the rows' bytes, and must fill them. The rows' filters are undone in place, so the decode makes no array from the header. The decoder's errors name the file | `maps.test.ts` |
| `decodeImage` | jpeg-js throws `TypeError`s on damaged JPEG files. Its decoder makes its arrays from the frame header, so a 1.6 KB file that claims 16,384 x 16,384 pixels makes 537 MB of arrays, and a frame header can hide behind a segment whose length the decoder reads otherwise | Its errors name the file, it decodes at most 16,384 pixels a side, and every frame header before the scan data may claim at most 256 pixels for each byte of the file. The decoder checks that bound at each header before it allocates, and the reader also refuses a file whose frame header cannot be read | `maps.test.ts` |
| `read_exr` | exr 1.74.2's B44 decoder subtracts past zero, which panics in a test build. The B44 decoder sizes a block from the header, and asks 64 GB for a 3 KB file | exr 1.74.3 wraps as OpenEXR's own code does. The header is checked first: sides and blocks at most 16,384, the block table within the file, and at most 4,096 bytes of texels for each byte of the file | `exr.rs` |
| `bake` | A request of the asset tool that names 4 billion joints makes the check of the tracks allocate a byte for each | A count past the engine's joint limit is refused first | `tests/animation.rs` |
| `parseGltf` | An extension that is null, a number, text or a list reaches code that reads it as an object. A null `KHR_materials_anisotropy`, `KHR_materials_diffuse_transmission`, `KHR_materials_volume_scatter` or `KHR_materials_iridescence` throws a `TypeError`, and a null `KHR_materials_unlit`, clear coat or sheen changes the material | Every extension, and the object that holds an object's extensions, passes one check (`extensionOf` in `gltf-json.ts`). A null one reads as missing, as three.js reads it, and the parser's notes name it. Any other value that is not an object is E1416 | `gltf-hostile.test.ts` |
| `parseNeedleLightMaps` | A light map entry's index of 2,147,483,648 makes a list of that many light maps, which takes the reader more than 20 seconds | An index at or past the count of entries is left out, and the parser's notes name the entry, so the list is never longer than the entries | `gltf-hostile.test.ts` |
| `read_exr`, DWA blocks | exr 1.74.3 sizes a DWAA or DWAB block's buffers from the counters at the block's start, so a 5 KB file asks for 520 MB to inflate one section | Each DWA block's counters are checked before the crate decodes a block. The unknown section and the run-length data take at most the block's texel bytes, the run-length tokens twice that, and the AC and DC sections 64 values and one value for each 8 x 8 tile of each channel. No section decodes to more than 4,096 bytes for each of its compressed bytes | `exr.rs` |

The B44 panic needs overflow checks, which a test build has and the tool's release build lacks. Without them the subtraction wraps, as OpenEXR's C code does. exr 1.74.3 wraps on purpose, so both builds read such a block alike.
